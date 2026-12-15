'use strict';
const { html, raw } = require('../html');
const { icon } = require('../icons');
const { rub, plural, formatPhone, dateFmt, clampInt, str } = require('../util');
const { norm } = require('../catalog');
const { parcelOf, CarrierError } = require('../carriers');
const { card } = require('../shopviews');
const sec = require('../security');
const cartLib = require('../cart');
const { ecomItem } = require('../feed');
const { quote, PAY_METHODS } = require('../delivery');
const { grid } = require('../sizegrid');
const { computeDiscount } = require('../loyalty');
const { OrderError, STATUSES, FLOW, validateCheckout, createOrder, getOrderByToken } = require('../orders');
const { photoUrl } = require('../shopviews');

module.exports = function mount(app, { cfg, db, settings, catalog, carts, tracker, delivery, notifier, carriers, payments, partner }, shopCtx, send) {
  // Срок под заказ для подписей: «обычная доставка 25-35 дней, экспресс 7-14 дней»
  const preText = (ctx) => { const p = (ctx && ctx.settings && ctx.settings.preorder) || {}; return `обычная доставка ${p.normal || '25-35 дней'}, экспресс ${p.express || '7-14 дней'}`; };
  const { cartName, cartCountName, cookieOpts } = app.locals.cookies;
  const fmt = dateFmt(cfg.tz);
  const orderLimiter = new sec.RateLimiter(8, 10 * 60_000);

  const wantsJson = (req) => req.get('x-fetch') === '1' || /json/.test(req.get('accept') || '') && !/html/.test(req.get('accept') || '');
  const setCount = (res, n) => res.cookie(cartCountName, String(n), cookieOpts(60 * 86400_000));
  const token = (req) => (req.cookies[cartName] && req.cookies[cartName].length < 60 ? req.cookies[cartName] : '');

  // Скидка лояльности вошедшего покупателя на позиции корзины: { pct, discount, note, rules }. Гостю и без скидки - нули.
  async function loyaltyFor(req, lines) {
    const c = req.ctx.customer;
    if (!c || !c.status.enabled || c.status.pct <= 0) return { pct: 0, discount: 0, note: '', rules: null };
    const rules = (await settings.get()).loyalty;
    const st = c.status;
    return {
      pct: st.pct, rules, discount: computeDiscount(lines, st.pct, rules).discount,
      note: st.personal >= st.tier.percent ? `Личная скидка ${st.pct}%` : `Скидка «${st.tier.name}» ${st.pct}%`,
    };
  }
  const okLines = (priced) => priced.lines.filter((l) => !l.gone && !l.out && l.qty > 0);
  // Гостю: приглашение войти ради скидки (только если вход настроен и лояльность включена)
  const inviteHint = (ctx) => {
    const rules = ctx.settings.loyalty;
    const top = rules && rules.enabled ? Math.max(0, ...rules.tiers.map((t) => t.percent)) : 0;
    if (ctx.customer || !ctx.loginEnabled || !top) return '';
    return html`<p class="loyalty-hint">${icon('user')} <a class="link" href="/login?next=%2Fcheckout">Войдите</a>: скидка до ${top}% для постоянных покупателей</p>`;
  };

  async function loadCart(req) {
    await catalog.ensure();
    const items = await carts.read(token(req));
    return { items, priced: cartLib.price(catalog, items) };
  }

  // ---------- Корзина ----------
  app.get('/cart', shopCtx, async (req, res, next) => {
    try {
      const ctx = req.ctx;
      tracker.record(req, res, 'page', { path: '/cart' });
      const { items, priced } = await loadCart(req);
      // Приводим корзину в порядок: убираем пропавшее, подрезаем количества
      const tidy = priced.lines.filter((l) => !l.gone).map((l) => ({ pid: l.pid, qty: l.out ? l.requested : Math.max(1, l.qty) }));
      if (tidy.length !== items.length) await carts.write(token(req), tidy);
      setCount(res, priced.count);
      ctx.cartCount = priced.count;
      const free = ctx.freeFrom;
      const left = free ? Math.max(0, free - priced.subtotal) : 0;
      const pct = free ? Math.min(100, Math.round((priced.subtotal / free) * 100)) : 0;
      const lines = priced.lines.filter((l) => !l.gone);
      const payChips = (await payments.methods()).filter((c) => PAY_METHODS[c].needsPrepay);
      const loy = await loyaltyFor(req, okLines(priced));
      const first = lines.find((l) => l.model);
      const recs = [...(first ? catalog.related(first.model, 4) : []), ...catalog.newest(8, (m) => m.cover)]
        .filter((m, i, a) => a.indexOf(m) === i && !lines.some((l) => l.model === m)).slice(0, 4);
      const body = html`
      <section class="wrap cartpage">
        <h1>Корзина ${lines.length ? html`<span class="muted">${priced.count} ${plural(priced.count, 'товар', 'товара', 'товаров')}</span>` : ''}</h1>
        ${lines.length ? html`
        <div class="cartpage__cols">
          <div class="cartlist">
            ${lines.map((l) => html`<article class="cartline${l.out ? ' is-out' : ''}">
              <a class="cartline__img" href="/p/${l.model.slug}">${l.model.cover ? html`<img src="${photoUrl(l.model.cover, 360)}" alt="" width="360" height="360" loading="lazy">` : ''}</a>
              <div class="cartline__info">
                <a class="cartline__title" href="/p/${l.model.slug}">${l.model.title}</a>
                <p class="muted">${[l.model.type, l.model.colorway].filter(Boolean).join(' · ')}</p>
                ${l.size.size ? html`<p class="cartline__size">Размер: <b>${l.size.label}</b>${l.preorder ? html` · <span class="preorder">под заказ, ${preText(ctx)}</span>` : ''}</p>` : ''}
                ${l.out ? html`<p class="warn">Этого товара уже нет в наличии - уберите его из корзины</p>` : l.short ? html`<p class="warn">В наличии только ${l.max} шт.</p>` : ''}
              </div>
              <form class="qty" action="/cart/update" method="post" data-qty-form>
                <input type="hidden" name="pid" value="${l.pid}">
                <button class="qty__b" name="qty" value="${Math.max(0, (l.out ? 1 : l.qty) - 1)}" aria-label="Меньше" ${l.out ? raw('disabled') : ''}>${icon('minus')}</button>
                <output>${l.out ? 0 : l.qty}</output>
                <button class="qty__b" name="qty" value="${l.qty + 1}" aria-label="Больше" ${l.out || l.qty >= l.max ? raw('disabled') : ''}>${icon('plus')}</button>
              </form>
              <div class="cartline__sum"><b>${rub(l.sum)}</b>${l.qty > 1 ? html`<span class="muted">${rub(l.price)} за пару</span>` : ''}</div>
              <form action="/cart/update" method="post"><input type="hidden" name="pid" value="${l.pid}"><button class="iconbtn" name="qty" value="0" aria-label="Убрать">${icon('trash')}</button></form>
            </article>`)}
          </div>
          <aside class="summary">
            <h2>Ваш заказ</h2>
            <dl class="sumrows"><dt>Товары</dt><dd>${rub(priced.subtotal)}</dd>
              ${loy.discount ? html`<dt>Скидка ${loy.pct}%</dt><dd class="sumrows__disc">−${rub(loy.discount)}</dd>` : ''}
              <dt>Доставка</dt><dd class="muted">рассчитаем на следующем шаге</dd></dl>
            ${inviteHint(ctx)}
            ${free ? html`<div class="freebar">
              <p>${left > 0 ? html`До бесплатной доставки осталось <b>${rub(left)}</b>` : html`${icon('check')} Бесплатная доставка включена`}</p>
              <svg viewBox="0 0 100 6" preserveAspectRatio="none" aria-hidden="true"><rect class="freebar__bg" width="100" height="6" rx="3"/><rect class="freebar__fg" width="${pct}" height="6" rx="3"/></svg>
            </div>` : ''}
            <a class="btn btn--lg btn--block${priced.count ? '' : ' is-disabled'}" href="/checkout">Оформить заказ ${icon('arrow-right')}</a>
            <ul class="paystrip" aria-label="Способы оплаты">${payChips.map((c) => html`<li>${PAY_METHODS[c].title.split(':')[0]}</li>`)}<li>При получении</li></ul>
            <a class="link link--center" href="/catalog">Продолжить покупки</a>
          </aside>
        </div>` : html`
        <div class="empty"><p class="eyebrow">Пока пусто</p><h2>В корзине ничего нет</h2><p>Выберите пару в каталоге: размер и цену подскажем на странице модели.</p>
          <p><a class="btn" href="/catalog">Перейти в каталог ${icon('arrow-right')}</a></p></div>`}
        ${recs.length ? html`<section class="cartpage__recs" data-reveal>
          <div class="block__head"><div><p class="eyebrow">Рекомендуем</p><h2>${lines.length ? 'С этим часто берут' : 'Что сейчас в тренде'}</h2></div></div>
          <div class="grid">${recs.map((m) => card(m))}</div>
        </section>` : ''}
      </section>`;
      send(req, res, { title: 'Корзина', body, bodyClass: 'page-cart', noindex: true });
    } catch (e) { next(e); }
  });

  // Корзина для выезжающей панели: строки, суммы и прогресс до бесплатной доставки
  app.get('/api/cart', shopCtx, async (req, res, next) => {
    try {
      res.set('Cache-Control', 'no-store');
      const { priced } = await loadCart(req);
      const lines = priced.lines.filter((l) => !l.gone).map((l) => ({
        pid: l.pid, title: l.model.title, href: `/p/${l.model.slug}`,
        meta: [l.size.size ? `Размер ${l.size.label}${l.preorder ? ' · под заказ' : ''}` : '', l.model.colorway].filter(Boolean).join(' · '),
        qty: l.qty, max: l.max, price: l.price, sum: l.sum, img: l.model.cover ? photoUrl(l.model.cover, 360) : '', out: Boolean(l.out),
      }));
      const ft = req.ctx.freeFrom;
      const loy = await loyaltyFor(req, okLines(priced));
      res.json({
        count: priced.count, subtotal: priced.subtotal, discount: loy.discount, discountPct: loy.discount ? loy.pct : 0, lines,
        free: ft ? { threshold: ft, left: Math.max(0, ft - priced.subtotal), pct: Math.min(100, Math.round((priced.subtotal / ft) * 100)) } : null,
      });
    } catch (e) { next(e); }
  });

  app.post('/cart/add', async (req, res, next) => {
    try {
      await catalog.ensure();
      let pid = parseInt(req.body.pid, 10);
      const json = wantsJson(req);
      // Размер обуви «под заказ»: «pre:42.5» и ключ модели (mk). Размер проверяется по сетке бренда, номер для корзины выдаётся при первом добавлении.
      const raw0 = String(req.body.pid || '');
      if (raw0.startsWith('pre:')) {
        const st = await settings.get();
        const m = catalog.byKey && catalog.byKey.get(String(req.body.mk || '').slice(0, 300));
        const tile = m ? grid(m, { chartsText: (st.autopost || {}).charts, pre: st.preorder }).tiles.find((t) => t.pre && t.key === raw0.slice(4).trim()) : null;
        if (!tile) {
          if (json) return res.status(409).json({ ok: false, error: 'Этот размер сейчас нельзя заказать' });
          return res.redirect(m ? `/p/${m.slug}` : '/cart');
        }
        const row = (await db.query(
          `INSERT INTO webshop.preorder_sizes (model_key, size) VALUES ($1, $2)
           ON CONFLICT (model_key, size) DO UPDATE SET size = EXCLUDED.size RETURNING id, model_key, size`, [m.key, tile.key])).rows[0];
        const sz = catalog.addPre(row);
        if (sz) pid = sz.id;
      }
      const hit = catalog.byProduct.get(pid);
      const back = typeof req.body.back === 'string' && req.body.back.startsWith('/') && !req.body.back.startsWith('//') ? req.body.back : '/cart';
      if (!hit || hit.model.hidden || hit.size.qty <= 0) {
        if (json) return res.status(409).json({ ok: false, error: 'Этого размера уже нет в наличии' });
        return res.redirect(back);
      }
      let t = token(req);
      if (!t) { t = sec.randomId(18); res.cookie(cartName, t, cookieOpts(60 * 86400_000)); }
      const items = await carts.read(t);
      const cur = items.find((i) => i.pid === pid);
      if (cur && cur.qty >= hit.size.qty) {
        const priced0 = cartLib.price(catalog, items);
        if (json) return res.status(409).json({ ok: false, error: hit.size.preorder ? `Под заказ - не больше ${hit.size.qty} пар одного размера` : `В наличии только ${hit.size.qty} шт.`, count: priced0.count });
        return res.redirect('/cart');
      }
      const next_ = cartLib.add(items, pid, clampInt(req.body.qty, 1, cartLib.MAX_QTY, 1));
      await carts.write(t, next_);
      const priced = cartLib.price(catalog, next_);
      setCount(res, priced.count);
      tracker.record(req, res, 'cart_add', { path: `/p/${hit.model.slug}`, model_key: hit.model.key });
      if (json) {
        return res.json({
          ok: true, count: priced.count, subtotal: rub(priced.subtotal),
          item: { title: hit.model.title, size: hit.size.size ? `${hit.size.label}${hit.size.preorder ? ' · под заказ' : ''}` : '', price: rub(hit.size.price), img: hit.model.cover ? photoUrl(hit.model.cover, 360) : '' },
          ecom: { ...ecomItem(hit.model, hit.size.price), quantity: clampInt(req.body.qty, 1, cartLib.MAX_QTY, 1), ...(hit.size.size ? { variant: String(hit.size.label || hit.size.size) } : {}) },
        });
      }
      res.redirect('/cart');
    } catch (e) { next(e); }
  });

  // Комплект: устройство и аксессуары к нему одной кнопкой (карточка смартфона). Чего нет в наличии - пропускается.
  app.post('/cart/add-set', async (req, res, next) => {
    try {
      await catalog.ensure();
      const json = wantsJson(req);
      const pids = [...new Set([].concat(req.body.pid || []).slice(0, 6).map((x) => parseInt(x, 10)).filter(Number.isInteger))];
      const hits = pids.map((p) => [p, catalog.byProduct.get(p)]).filter(([, h]) => h && !h.model.hidden && h.size.qty > 0);
      if (!hits.length) {
        if (json) return res.status(409).json({ ok: false, error: 'Этих товаров уже нет в наличии' });
        return res.redirect('/cart');
      }
      let t = token(req);
      if (!t) { t = sec.randomId(18); res.cookie(cartName, t, cookieOpts(60 * 86400_000)); }
      let items = await carts.read(t);
      let added = 0;
      for (const [pid, hit] of hits) {
        const cur = items.find((i) => i.pid === pid);
        if (cur && cur.qty >= hit.size.qty) continue;
        items = cartLib.add(items, pid, 1);
        added++;
        tracker.record(req, res, 'cart_add', { path: `/p/${hit.model.slug}`, model_key: hit.model.key });
      }
      await carts.write(t, items);
      const priced = cartLib.price(catalog, items);
      setCount(res, priced.count);
      if (json) return res.json({ ok: true, count: priced.count, added, skipped: pids.length - added, subtotal: rub(priced.subtotal) });
      res.redirect('/cart');
    } catch (e) { next(e); }
  });

  app.post('/cart/update', async (req, res, next) => {
    try {
      await catalog.ensure();
      const t = token(req);
      const pid = parseInt(req.body.pid, 10);
      if (t && Number.isInteger(pid)) {
        const items = cartLib.setQty(await carts.read(t), pid, clampInt(req.body.qty, 0, cartLib.MAX_QTY, 1));
        await carts.write(t, items);
        setCount(res, cartLib.price(catalog, items).count);
      }
      if (wantsJson(req)) return res.json({ ok: true });
      res.redirect('/cart');
    } catch (e) { next(e); }
  });

  // ---------- Оформление ----------
  const emptyForm = () => ({ name: '', phone: '', email: '', delivery: '', mode: 'point', city: '', city_code: '', address: '', tcpoint: '', tcpoint_code: '', point: '', pay: '', comment: '', consent: '', pre_speed: 'normal' });

  async function renderCheckout(req, res, { form = emptyForm(), error = '', status = 200 } = {}) {
    const ctx = req.ctx;
    const { priced } = await loadCart(req);
    if (!priced.count) return res.redirect('/cart');
    setCount(res, priced.count);
    const lines = priced.lines.filter((l) => !l.gone && !l.out && l.qty > 0);
    const d = ctx.deliveryData;
    const methods = d.methods.filter((m) => m.active);
    const points = d.points.filter((p) => p.active);
    if (!form.delivery && methods[0]) form.delivery = methods[0].code;
    if (!form.point && points[0]) form.point = String(points[0].id);
    const payCodes = await payments.methods();
    // Под заказ: срок (обычный или экспресс с доплатой) и только предоплата
    const hasPre = lines.some((l) => l.preorder);
    const pre = ctx.settings.preorder || {};
    const preFee = hasPre && form.pre_speed === 'express' ? Number(pre.expressFee) || 0 : 0;
    if (!payCodes.includes(form.pay) || (hasPre && !PAY_METHODS[form.pay].needsPrepay)) form.pay = payCodes.find((c) => !hasPre || PAY_METHODS[c].needsPrepay) || payCodes[0];
    const idem = sec.randomId(12);
    const sel = methods.find((m) => m.code === form.delivery) || methods[0];
    const selDoor = sel && (sel.kind === 'courier' || (sel.kind === 'tc' && form.mode === 'door'));
    const selQ = sel ? quote(sel, priced.subtotal, selDoor) : { price: 0 };
    const loy = await loyaltyFor(req, lines);
    // Вошедшему подставляем контакты из профиля (если форму не вернули с ошибкой и она не пустая)
    if (req.customer && !form.name && !form.phone && !form.email) { form.name = req.customer.name; form.phone = formatPhone(req.customer.phone); form.email = req.customer.email; }
    const kindIcon = { pickup: 'store', courier: 'truck', tc: 'box' };
    const body = html`
    <section class="wrap checkout">
      <nav class="crumbs"><a href="/cart">Корзина</a>${icon('chevron-right')}<span>Оформление</span></nav>
      <h1>Оформление заказа</h1>
      ${error ? html`<div class="alert alert--err" role="alert">${error}</div>` : ''}
      <form class="checkout__cols" action="/checkout" method="post" data-checkout>
        <input type="hidden" name="idem" value="${idem}">
        <input type="text" name="website" class="hp" tabindex="-1" autocomplete="off" aria-hidden="true">
        <div class="checkout__main">
          <fieldset class="step">
            <legend><span class="step__n">1</span> Контакты</legend>
            <div class="fields">
              <label class="field">Имя<input name="name" value="${form.name}" autocomplete="name" required maxlength="80" placeholder="Как к вам обращаться"></label>
              <label class="field">Телефон<input name="phone" value="${form.phone}" type="tel" inputmode="tel" autocomplete="tel" required placeholder="+7 900 123-45-67" data-phone></label>
              <label class="field field--wide">Электронная почта <span class="muted">(необязательно)</span><input name="email" value="${form.email}" type="email" autocomplete="email" placeholder="для чека и уведомлений"></label>
            </div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step__n">2</span> Доставка</legend>
            ${hasPre ? html`<div class="preopt">
              <p><b>В заказе есть товар под заказ</b> (${lines.filter((l) => l.preorder).map((l) => `${l.model.title}, ${l.size.label}`).join('; ')}). Выберите срок поставки:</p>
              <div class="options options--2" role="radiogroup">
                <label class="option"><input type="radio" name="pre_speed" value="normal" data-fee="0" ${form.pre_speed !== 'express' ? raw('checked') : ''}>
                  <span class="option__ic">${icon('truck')}</span><span class="option__t"><b>Обычная доставка: ${pre.normal}</b><small>без доплаты</small></span></label>
                <label class="option"><input type="radio" name="pre_speed" value="express" data-fee="${Number(pre.expressFee) || 0}" ${form.pre_speed === 'express' ? raw('checked') : ''}>
                  <span class="option__ic">${icon('clock')}</span><span class="option__t"><b>Экспресс: ${pre.express}</b><small>${Number(pre.expressFee) ? `доплата ${rub(Number(pre.expressFee))}` : 'без доплаты'}</small></span></label>
              </div>
              <p class="muted">Срок - до отправки вам; ниже выберите, как получить заказ. Товар под заказ оплачивается заранее.</p>
            </div>` : ''}
            <div class="options" role="radiogroup">
              ${methods.map((m) => {
                const q = quote(m, priced.subtotal, m.kind === 'courier');
                return html`<label class="option" data-method data-kind="${m.kind}" data-code="${m.code}" ${m.kind === 'tc' && carriers.has(m.code) ? raw('data-api="1"') : ''} data-price="${m.price}" data-door-extra="${m.door_extra}" data-free-from="${m.free_from ?? ''}" data-cities="${m.cities}">
                  <input type="radio" name="delivery" value="${m.code}" ${form.delivery === m.code ? raw('checked') : ''}>
                  <span class="option__ic">${icon(kindIcon[m.kind])}</span>
                  <span class="option__t"><b>${m.title}</b><small>${m.description}${m.eta ? ' · ' + m.eta : ''}</small></span>
                  <span class="option__p" data-method-price>${q.free || !q.price ? 'Бесплатно' : (m.kind === 'tc' ? 'от ' : '') + rub(q.price)}</span>
                </label>`;
              })}
            </div>

            <div class="deliv deliv--pickup" data-pane="pickup">
              <p class="deliv__label">Пункт самовывоза</p>
              ${points.map((p) => html`<label class="point"><input type="radio" name="point" value="${p.id}" ${String(form.point) === String(p.id) ? raw('checked') : ''}>
                <span><b>${p.title}</b><small>${p.address}${p.hours ? ' · ' + p.hours : ''}</small></span></label>`)}
            </div>
            <div class="deliv deliv--address" data-pane="address">
              <div class="fields">
                <label class="field field--suggest">Город<input name="city" value="${form.city}" autocomplete="address-level2" placeholder="Например, Москва" data-city>
                  <input type="hidden" name="city_code" value="${form.city_code}" data-city-code>
                  <ul class="suggest" data-city-list hidden></ul></label>
                <div class="field" data-tc-mode>
                  <span class="field__l">Куда доставить</span>
                  <div class="seg seg--sm"><label><input type="radio" name="mode" value="point" ${form.mode !== 'door' ? raw('checked') : ''}><span>В пункт выдачи</span></label>
                    <label><input type="radio" name="mode" value="door" ${form.mode === 'door' ? raw('checked') : ''}><span>До двери</span></label></div>
                </div>
                <label class="field field--wide" data-field-address>Адрес доставки<input name="address" value="${form.address}" autocomplete="street-address" placeholder="Улица, дом, квартира, подъезд, этаж"></label>
                <label class="field field--wide" data-field-tcpoint>Пункт выдачи<input name="tcpoint" value="${form.tcpoint}" placeholder="Адрес пункта или его номер: подскажем, если не знаете"></label>
                <div class="field field--wide pvz" data-pvz hidden>
                  <span class="field__l">Пункт выдачи</span>
                  <input type="search" class="pvz__q" data-pvz-q placeholder="Улица, метро или название пункта" autocomplete="off" maxlength="60">
                  <div class="pvz__list" data-pvz-list></div>
                  <input type="hidden" name="tcpoint_code" value="${form.tcpoint_code}" data-pvz-code>
                  <p class="hint" data-pvz-chosen></p>
                </div>
              </div>
              <p class="hint hint--info" data-eta-hint hidden></p>
              <p class="hint" data-city-hint hidden></p>
            </div>
          </fieldset>

          <fieldset class="step">
            <legend><span class="step__n">3</span> Оплата</legend>
            <div class="options options--2">
              ${payCodes.map((code) => { const p = PAY_METHODS[code]; return html`<label class="option${hasPre && !p.needsPrepay ? ' is-off' : ''}" data-pay="${code}" data-prepay="${p.needsPrepay ? 1 : 0}">
                <input type="radio" name="pay" value="${code}" ${form.pay === code ? raw('checked') : ''} ${hasPre && !p.needsPrepay ? raw('disabled') : ''}>
                <span class="option__ic">${icon(p.icon)}</span>
                <span class="option__t"><b>${p.title}</b><small>${p.hint}</small></span></label>`; })}
            </div>
            <p class="hint" data-pay-hint hidden>Для доставки транспортной компанией нужна предоплата: СБП, карта или перевод.</p>
            ${hasPre ? html`<p class="hint">Товар под заказ - только по предоплате: СБП, карта или перевод.</p>` : ''}
          </fieldset>

          <fieldset class="step">
            <legend><span class="step__n">4</span> Комментарий</legend>
            <label class="field field--wide"><textarea name="comment" rows="2" maxlength="500" placeholder="Удобное время, домофон, пожелания (необязательно)">${form.comment}</textarea></label>
            <label class="check check--consent"><input type="checkbox" name="consent" value="1" ${form.consent ? raw('checked') : ''} required>
              <span>Согласен на обработку персональных данных и с условиями <a href="/delivery" target="_blank">доставки и возврата</a></span></label>
          </fieldset>
        </div>

        <aside class="summary summary--sticky">
          <h2>Ваш заказ</h2>
          <ul class="mini">
            ${lines.map((l) => html`<li><img src="${photoUrl(l.model.cover, 360)}" alt="" width="64" height="64" loading="lazy"><div><b>${l.model.title}</b><span>${l.size.size ? 'Размер ' + l.size.label + ' · ' : ''}${l.preorder ? 'под заказ · ' : ''}${l.qty} шт.</span></div><i>${rub(l.sum)}</i></li>`)}
          </ul>
          <dl class="sumrows">
            <dt>Товары</dt><dd data-sum-sub data-value="${priced.subtotal}">${rub(priced.subtotal)}</dd>
            ${loy.discount ? html`<dt>Скидка ${loy.pct}%</dt><dd class="sumrows__disc" data-sum-discount data-value="${loy.discount}">−${rub(loy.discount)}</dd>` : ''}
            <dt>Доставка</dt><dd data-sum-delivery>${selQ.price ? rub(selQ.price) : 'Бесплатно'}</dd>
            ${hasPre && Number(pre.expressFee) ? html`<dt data-sum-pre-row ${preFee ? '' : raw('hidden')}>Экспресс под заказ</dt><dd data-sum-pre ${preFee ? '' : raw('hidden')}>${rub(Number(pre.expressFee))}</dd>` : ''}
            <dt class="sumrows__total">Итого</dt><dd class="sumrows__total" data-sum-total>${rub(priced.subtotal - loy.discount + selQ.price + preFee)}</dd>
          </dl>
          ${inviteHint(ctx)}
          <button class="btn btn--lg btn--block" type="submit" data-submit>Оформить заказ</button>
          <p class="muted summary__note">Менеджер свяжется с вами, чтобы подтвердить заказ.</p>
        </aside>
      </form>
    </section>`;
    send(req, res, { title: 'Оформление заказа', body, bodyClass: 'page-checkout', noindex: true }, status);
  }

  app.get('/checkout', shopCtx, async (req, res, next) => {
    try {
      const { priced } = await loadCart(req);
      if (priced.count) tracker.record(req, res, 'checkout', { path: '/checkout' });
      await renderCheckout(req, res);
    } catch (e) { next(e); }
  });

  // Пересчёт доставки без перезагрузки страницы
  app.get('/api/quote', shopCtx, async (req, res, next) => {
    try {
      const { priced } = await loadCart(req);
      const m = req.ctx.deliveryData.methods.find((x) => x.code === req.query.delivery && x.active);
      if (!m) return res.status(404).json({ error: 'Нет такого способа' });
      const door = m.kind === 'courier' || (m.kind === 'tc' && req.query.mode === 'door');
      const q = quote(m, priced.subtotal, door);
      const loy = await loyaltyFor(req, okLines(priced));
      res.json({ price: q.price, total: priced.subtotal - loy.discount + q.price, free: q.free });
    } catch (e) { next(e); }
  });

  // ---------- Расчёт доставки по API перевозчика ----------
  const apiLimiter = new sec.RateLimiter(300, 10 * 60_000); // защищает наш лимит запросов у перевозчика
  const carrierFor = (req, res) => {
    const m = req.ctx.deliveryData.methods.find((x) => x.code === req.query.method && x.active && x.kind === 'tc');
    const carrier = m && carriers.get(m.code);
    if (!carrier) { res.status(404).json({ error: 'Расчёт по API для этого способа не подключён' }); return null; }
    const ip = req.ip || 'x';
    if (apiLimiter.blocked(ip)) { res.status(429).json({ error: 'Слишком много запросов, попробуйте через минуту' }); return null; }
    apiLimiter.fail(ip);
    return { m, carrier };
  };
  const apiFail = (res, e) => {
    if (e instanceof CarrierError) return res.status(e.transient ? 502 : 422).json({ error: e.message, transient: e.transient });
    throw e;
  };

  app.get('/api/delivery/cities', shopCtx, async (req, res, next) => {
    try {
      const q = str(req.query.q, 40);
      if (q.length < 2) return res.json({ cities: [] });
      const c = carrierFor(req, res); if (!c) return;
      try { res.json({ cities: await c.carrier.suggestCities(q) }); } catch (e) { apiFail(res, e); }
    } catch (e) { next(e); }
  });

  app.get('/api/delivery/points', shopCtx, async (req, res, next) => {
    try {
      const code = String(req.query.city || '');
      if (!/^\d{1,9}$/.test(code)) return res.status(400).json({ error: 'Не выбран город' });
      const c = carrierFor(req, res); if (!c) return;
      try {
        const words = norm(str(req.query.q, 60)).split(' ').filter(Boolean);
        const all = await c.carrier.points(code);
        const list = all.filter((p) => { const t = norm(`${p.name} ${p.address} ${p.code}`); return words.every((w) => t.includes(w)); }).slice(0, 40);
        res.json({ total: all.length, points: list.map((p) => ({ code: p.code, title: p.name, address: p.address, hours: p.hours })) });
      } catch (e) { apiFail(res, e); }
    } catch (e) { next(e); }
  });

  // Расчёт для корзины: цену считает сервер, клиенту отдаётся только результат
  async function carrierQuote(m, carrier, { cityCode, door, lines, subtotal }) {
    const t = await carrier.tariff({ toCode: cityCode, door, packages: parcelOf(lines, carriers.parcel) });
    const free = m.free_from !== null && subtotal >= m.free_from;
    return { ...t, free, price: free ? 0 : t.price };
  }

  app.get('/api/delivery/quote', shopCtx, async (req, res, next) => {
    try {
      const code = String(req.query.city || '');
      if (!/^\d{1,9}$/.test(code)) return res.status(400).json({ error: 'Не выбран город' });
      const c = carrierFor(req, res); if (!c) return;
      const { priced } = await loadCart(req);
      const lines = priced.lines.filter((l) => !l.gone && !l.out && l.qty > 0);
      if (!lines.length) return res.status(409).json({ error: 'Корзина пуста' });
      try {
        const q = await carrierQuote(c.m, c.carrier, { cityCode: code, door: req.query.mode === 'door', lines, subtotal: priced.subtotal });
        res.json({ price: q.price, total: priced.subtotal + q.price, free: q.free, etaMin: q.etaMin, etaMax: q.etaMax, tariff: q.tariffName });
      } catch (e) { apiFail(res, e); }
    } catch (e) { next(e); }
  });

  // При оформлении цену и пункт выдачи проверяет сервер заново. null - расчёт по API недоступен, действуют цены из админки.
  async function carrierExt(m, form, lines, subtotal) {
    if (!m || m.kind !== 'tc' || !carriers.has(m.code) || !/^\d{1,9}$/.test(form.city_code)) return null;
    const carrier = carriers.get(m.code);
    const door = form.mode === 'door';
    const cityName = str(form.city, 80);
    if (!cityName) throw new OrderError('Укажите город доставки');
    let t;
    try {
      t = await carrierQuote(m, carrier, { cityCode: form.city_code, door, lines, subtotal });
    } catch (e) {
      if (!(e instanceof CarrierError)) throw e;
      if (!e.transient) throw new OrderError(`${e.message}. Выберите другой способ доставки или город`);
      console.warn(`[delivery] ${m.code}: расчёт недоступен, берём цену из админки: ${e.message}`);
      return null;
    }
    let pointText = '';
    let pointCode = '';
    if (!door) {
      pointCode = str(form.tcpoint_code, 40);
      let pts;
      try { pts = await carrier.points(form.city_code); } catch (e) {
        if (!(e instanceof CarrierError)) throw e;
        console.warn(`[delivery] ${m.code}: пункты выдачи недоступны: ${e.message}`);
        return null;
      }
      const p = pts.find((x) => x.code === pointCode);
      if (!p) throw new OrderError('Выберите пункт выдачи из списка');
      pointText = `${p.name ? p.name + ', ' : ''}${p.address} (${carrier.title}: ${p.code})`;
    }
    return {
      cityName, door, price: t.price, free: t.free, pointText,
      meta: { carrier: m.code, cityCode: Number(form.city_code), pointCode, tariffCode: t.tariffCode, tariff: t.tariffName, etaMin: t.etaMin, etaMax: t.etaMax, apiPrice: t.price },
    };
  }

  app.post('/checkout', shopCtx, async (req, res, next) => {
    try {
      const form = { ...emptyForm(), ...Object.fromEntries(Object.entries(req.body).filter(([k]) => k in emptyForm())) };
      for (const k of Object.keys(form)) form[k] = String(form[k] ?? '');
      if (req.body.website) return res.redirect('/'); // ловушка для ботов
      const ip = req.ip || 'x';
      if (orderLimiter.blocked(ip)) return renderCheckout(req, res, { form, error: 'Слишком много попыток. Подождите несколько минут.', status: 429 });
      const { priced } = await loadCart(req);
      if (!priced.count) return res.redirect('/cart');
      const d = req.ctx.deliveryData;
      const lines = priced.lines.filter((l) => !l.gone && !l.out && l.qty > 0);
      const subtotal = lines.reduce((a, l) => a + l.sum, 0);
      let data;
      try {
        const ext = await carrierExt(d.methods.find((x) => x.code === form.delivery && x.active), form, lines, subtotal);
        data = validateCheckout(form, d.methods, d.points, subtotal, ext, await payments.methods());
        if (lines.some((l) => l.preorder)) {
          if (!PAY_METHODS[data.pay].needsPrepay) throw new OrderError('Товар под заказ оплачивается заранее: выберите СБП, карту или перевод');
          const pre = req.ctx.settings.preorder || {};
          data.preorder = form.pre_speed === 'express' ? 'express' : 'normal';
          data.preorderFee = data.preorder === 'express' ? Number(pre.expressFee) || 0 : 0;
          data.preorderTitle = data.preorder === 'express' ? `Экспресс: ${pre.express}` : `Обычная доставка: ${pre.normal}`;
        }
      } catch (e) {
        if (!(e instanceof OrderError)) throw e;
        return renderCheckout(req, res, { form, error: e.message, status: 422 });
      }
      orderLimiter.fail(ip);
      const who = tracker.who(req);
      await tracker.flush();
      const src = who.sid ? await db.query("SELECT source FROM webshop.visits WHERE sid = $1 AND source <> '' ORDER BY at LIMIT 1", [who.sid]) : { rows: [] };
      const loy = await loyaltyFor(req, lines);
      const account = req.customer ? { customerId: req.customer.id, pct: loy.pct, note: loy.note, rules: loy.rules } : null;
      let order;
      try {
        order = await createOrder(db, { form: data, priced, catalog, notifier, partner, account, idemKey: String(form.delivery ? req.body.idem || '' : '').slice(0, 40) || null, vid: who.vid, sid: who.sid, source: src.rows[0]?.source || '' });
      } catch (e) {
        if (!(e instanceof OrderError)) throw e;
        return renderCheckout(req, res, { form, error: e.message, status: 409 });
      }
      if (!order.repeated) tracker.record(req, res, 'order', { path: '/checkout' });
      await carts.clear(token(req));
      res.clearCookie(cartName, cookieOpts());
      setCount(res, 0);
      res.redirect(303, `/order/${order.number}?t=${order.token}&new=1`);   // new=1 - страница сразу после заказа: Метрика засчитает покупку (один раз)
    } catch (e) { next(e); }
  });

  // ---------- Страница заказа (ссылка с секретным ключом) ----------
  app.get('/order/:number', shopCtx, async (req, res, next) => {
    try {
      const o = await getOrderByToken(db, req.params.number, String(req.query.t || ''));
      res.set('Cache-Control', 'no-store');
      if (!o) {
        return send(req, res, { title: 'Заказ не найден', noindex: true, body: html`<section class="wrap empty"><p class="eyebrow">Заказ не найден</p><h1>Проверьте ссылку</h1><p>Откройте ссылку из сообщения о заказе целиком: в ней есть секретный ключ.</p><p><a class="btn" href="/">На главную</a></p></section>` }, 404);
      }
      const st = STATUSES[o.status];
      const steps = FLOW.map((k) => ({ k, title: STATUSES[k].title, done: st.step >= STATUSES[k].step && st.step >= 0, now: o.status === k }));
      const closed = o.status === 'cancelled' || o.status === 'returned';
      const body = html`
      <section class="wrap orderpage">
        <div class="orderpage__head">
          <p class="chip chip--ok">${icon('check')} ${closed ? st.title : 'Заказ принят'}</p>
          <h1>Заказ № ${o.number}</h1>
          <p class="muted">от ${fmt.dateTime(o.created_at)}. ${o.status === 'new' ? 'Менеджер свяжется с вами в ближайшее время, чтобы подтвердить заказ.' : ''}</p>
        </div>
        ${closed ? html`<div class="alert alert--err">Статус: ${st.title}</div>` : html`<ol class="steps">${steps.map((s) => html`<li class="${s.done ? 'is-done' : ''}${s.now ? ' is-now' : ''}"><span>${s.done ? icon('check') : ''}</span>${s.title}</li>`)}</ol>`}
        ${o.track_number ? html`<p class="alert alert--ok">Трек-номер: <b>${o.track_number}</b></p>` : ''}
        ${await payments.block(o, req.query)}
        <div class="orderpage__cols">
          <div class="cartlist">
            ${o.items.map((i) => html`<article class="cartline cartline--static">
              <span class="cartline__img">${i.photo_id ? html`<img src="${photoUrl(i.photo_id, 360)}" alt="" width="360" height="360" loading="lazy">` : ''}</span>
              <div class="cartline__info"><span class="cartline__title">${i.title}</span><p class="muted">${i.type}</p><p class="cartline__size">${i.size ? html`Размер: <b>${i.size}</b> · ` : ''}${i.preorder ? html`<span class="preorder">под заказ</span> · ` : ''}${i.qty} шт.</p></div>
              <div class="cartline__sum"><b>${rub(Number(i.price) * i.qty)}</b></div></article>`)}
          </div>
          <aside class="summary">
            <h2>Детали</h2>
            <dl class="sumrows">
              <dt>Товары</dt><dd>${rub(o.subtotal)}</dd>
              ${Number(o.discount) > 0 ? html`<dt>Скидка ${Number(o.discount_pct)}%</dt><dd class="sumrows__disc">−${rub(o.discount)}</dd>` : ''}
              <dt>${o.delivery_title}</dt><dd>${Number(o.delivery_cost) ? rub(o.delivery_cost) : 'Бесплатно'}</dd>
              ${o.preorder ? html`<dt>Под заказ: ${o.preorder}</dt><dd>${Number(o.preorder_fee) ? rub(o.preorder_fee) : 'без доплаты'}</dd>` : ''}
              <dt class="sumrows__total">Итого</dt><dd class="sumrows__total">${rub(o.total)}</dd>
            </dl>
            <dl class="facts">
              <dt>Получатель</dt><dd>${o.name}<br>${formatPhone(o.phone)}</dd>
              <dt>${o.delivery_kind === 'pickup' ? 'Самовывоз' : o.delivery_door ? 'Адрес' : 'Пункт выдачи'}</dt><dd>${[o.delivery_city, o.delivery_address || o.delivery_point].filter(Boolean).join(', ')}</dd>
              <dt>Оплата</dt><dd>${PAY_METHODS[o.pay_method]?.title || o.pay_method}</dd>
              ${o.comment ? html`<dt>Комментарий</dt><dd>${o.comment}</dd>` : ''}
            </dl>
            <a class="btn btn--ghost btn--block" href="/catalog">Продолжить покупки</a>
          </aside>
        </div>
      </section>`;
      // Покупка для Метрики: только сразу после оформления (new=1); повтор при обновлении страницы отсекает сам скрипт по номеру заказа
      const purchase = req.ctx.metrikaId && req.query.new === '1' ? { purchase: { actionField: { id: String(o.number), revenue: Number(o.total) }, products: o.items.map((i) => {
        const mm = catalog.byKey && catalog.byKey.get(i.model_key);
        return { ...(mm ? ecomItem(mm, Number(i.price)) : { id: String(i.model_key || i.title), name: i.title, price: Number(i.price) }), quantity: i.qty, ...(i.size ? { variant: String(i.size) } : {}) };
      }) } } : null;
      send(req, res, { title: `Заказ № ${o.number}`, body: purchase ? html`${body}<div hidden data-ecom="${JSON.stringify(purchase)}"></div>` : body, bodyClass: 'page-order', noindex: true });
    } catch (e) { next(e); }
  });
};
