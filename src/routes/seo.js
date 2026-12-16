'use strict';
// Для поисковиков: постоянные страницы электроники (/elektronika/iphone-17-pro, /elektronika/smartfony, /elektronika/apple),
// карта сайта (/sitemap.xml - индекс, /sitemap-pages.xml, /sitemap-products-N.xml) и файл ключа IndexNow.
// Тексты страниц собираются из настоящих данных каталога: варианты памяти, SIM, цвета, цены и наличие - ничего не выдумываем.
const { html, raw } = require('../html');
const { icon } = require('../icons');
const { rub, plural } = require('../util');
const { DEPARTMENTS } = require('../model');
const { card, photoUrl, countLabel } = require('../shopviews');
const feeds = require('../feeds');

const SHOW = 24;          // товаров на странице модели
const CHILDREN = 24;      // плиток моделей на странице раздела или бренда
const list = (arr, n = 6) => (arr.length > n ? `${arr.slice(0, n).join(', ')} и другие` : arr.join(', '));
const withBrand = (g) => (g.brand && (g.kind === 'line' || g.kind === 'family') && !g.name.toLowerCase().startsWith(g.brand.toLowerCase()) ? `${g.brand} ${g.name}` : g.name);

module.exports = function mount(app, { catalog, cfg, seo, tracker, settings }, shopCtx, send) {
  const E = DEPARTMENTS.electronics;
  const baseOf = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;

  // ---------- Карта сайта ----------
  const xml = (res, body) => res.type('application/xml').set('Cache-Control', 'public, max-age=3600').send(body);
  app.get('/sitemap.xml', async (req, res, next) => {
    try { await catalog.ensure(); xml(res, await seo.sitemapIndex(baseOf(req))); } catch (e) { next(e); }
  });
  app.get('/sitemap-pages.xml', async (req, res, next) => {
    try { await catalog.ensure(); xml(res, await seo.sitemapPages(baseOf(req))); } catch (e) { next(e); }
  });
  app.get(/^\/sitemap-products-(\d{1,4})\.xml$/, async (req, res, next) => {
    try {
      await catalog.ensure();
      const body = await seo.sitemapProducts(baseOf(req), Number(req.params[0]));
      if (!body) return res.status(404).type('text').send('not found');
      xml(res, body);
    } catch (e) { next(e); }
  });
  // ---------- Товарные фиды: Яндекс (YML) и Google Merchant ----------
  // Собираются заново, только когда обновился каталог
  const feedCache = new Map();
  const feed = (kind) => async (req, res, next) => {
    try {
      await catalog.ensure();
      const base = baseOf(req);
      const key = `${kind}|${base}`;
      let c = feedCache.get(key);
      if (!c || c.at !== catalog.loadedAt) {
        const st = settings ? await settings.get() : {};
        const opts = { base, shopName: st.shopName || 'Магазин', company: (st.requisites && st.requisites.name) || st.shopName };
        c = { at: catalog.loadedAt, body: kind === 'yandex' ? feeds.yml(catalog.models || [], opts) : feeds.google(catalog.models || [], opts) };
        feedCache.set(key, c);
      }
      res.type('application/xml').set('Cache-Control', 'public, max-age=1800').send(c.body);
    } catch (e) { next(e); }
  };
  // /feed/yandex.yml отдаёт основной фид src/feed.js (разделы ?dept=, ?type=); здесь - только Google
  app.get('/feed/google.xml', feed('google'));

  // IndexNow: Яндекс проверяет, что ключ принадлежит сайту, скачивая этот файл
  app.get('/indexnow/:key.txt', async (req, res, next) => {
    try {
      const key = await seo.indexnowKey();
      if (req.params.key !== key) return res.status(404).type('text').send('not found');
      res.type('text').send(key);
    } catch (e) { next(e); }
  });

  // ---------- Страницы моделей, линеек, брендов и разделов электроники ----------
  // Плитки для перехода глубже: в разделе - модели, у бренда - модели, у линейки - её модели, у модели - соседние модели линейки
  function childrenOf(g, L) {
    const all = [...L.bySlug.values()];
    const pick = (f) => all.filter((x) => x !== g && f(x));
    let out = [];
    if (g.kind === 'type') {
      out = pick((x) => x.kind === 'line' && x.type === g.type);
      if (out.length < 2) out = pick((x) => x.kind === 'family' && x.type === g.type);
    } else if (g.kind === 'brand') {
      out = pick((x) => x.kind === 'line' && x.brand === g.brand);
      if (out.length < 2) out = pick((x) => x.kind === 'family' && x.brand === g.brand);
    } else {
      out = pick((x) => x.kind === 'line' && x.brand === g.brand && x.family === g.family);
    }
    return out.map((x) => {
      const live = x.models.filter((m) => m.inStock);
      const pool = live.length ? live : x.models;
      const best = pool.reduce((a, m) => (!a || m.price < a.price ? m : a), null);
      return { g: x, from: best ? best.price : 0, inStock: live.length > 0, cover: (pool.find((m) => m.cover) || {}).cover, n: x.models.length };
    }).sort((a, b) => b.inStock - a.inStock || b.n - a.n).slice(0, CHILDREN);
  }

  // Ссылка на каталог с теми же фильтрами (там - сортировка, все фильтры и товары без наличия)
  function catalogUrl(g) {
    const p = new URLSearchParams({ dept: E.slug });
    if (g.type && g.kind !== 'brand') p.append('type', g.type);
    if (g.brand && g.kind !== 'type') p.append('brand', g.brand);
    if (g.kind === 'family') p.append('fam', g.family);
    if (g.kind === 'line') p.append('model', g.line);
    return `/catalog?${p}`;
  }

  app.get('/elektronika/:slug', shopCtx, async (req, res, next) => {
    try {
      await catalog.ensure();
      const ctx = req.ctx;
      const slug = String(req.params.slug).toLowerCase();
      const L = seo.landings();
      const g = L.bySlug.get(slug);
      if (!g) {
        return send(req, res, { title: 'Страница не найдена', noindex: true,
          body: html`<section class="wrap empty"><p class="eyebrow">Нет такой страницы</p><h1>Такой модели сейчас нет</h1><p>Посмотрите всю электронику в каталоге.</p><p><a class="btn" href="/catalog?dept=${E.slug}">В каталог ${icon('arrow-right')}</a></p></section>` }, 404);
      }
      if (req.params.slug !== slug) return res.redirect(301, g.url);
      ctx.dept = E.slug;
      tracker.record(req, res, 'page', { path: g.url });

      const name = withBrand(g);
      const s = seo.summarize(g.models);
      const st = ctx.settings || {};
      const ecfg = st.electronics || {};
      const ret = Number(ecfg.returnDays) > 0 ? Number(ecfg.returnDays) : 7;
      const warranty = String(ecfg.warranty || '').trim();
      const isModel = g.kind === 'line' || g.kind === 'family';
      const kids = childrenOf(g, L);
      const brands = [...new Set(g.models.map((m) => m.brand).filter(Boolean))];
      const deliveries = ((ctx.deliveryData || {}).methods || []).filter((x) => x.active).map((x) => x.title);
      const h1 = g.kind === 'brand' ? `Техника ${g.name}` : name;
      const priceFrom = s.min ? `от ${rub(s.min)}` : '';

      // Короткий текст из данных каталога
      const lead = [];
      if (isModel) {
        lead.push(`${name} в магазине ${st.shopName}: ${s.total} ${plural(s.total, 'вариант', 'варианта', 'вариантов')}${s.inStock ? `, в наличии ${s.inStock}` : ', сейчас нет в наличии'}.`);
        if (s.storages.length) lead.push(`Память: ${s.storages.join(', ')}.`);
        if (s.sims.length) lead.push(`SIM: ${s.sims.join(', ')}.`);
        if (s.colors.length) lead.push(`${s.colors.length} ${plural(s.colors.length, 'цвет', 'цвета', 'цветов')}: ${list(s.colors.map((c) => c.toLowerCase()), 8)}.`);
      } else {
        lead.push(`${g.kind === 'type' ? `${g.name} в магазине ${st.shopName}` : `Техника ${g.name} в магазине ${st.shopName}`}: ${countLabel(s.total)}${s.inStock ? `, в наличии ${s.inStock}` : ''}.`);
        if (g.kind === 'type' && brands.length) lead.push(`Бренды: ${list(brands, 8)}.`);
        if (kids.length) lead.push(`Популярные модели: ${list(kids.map((k) => withBrand(k.g)), 6)}.`);
      }
      if (s.min) lead.push(s.max > s.min ? `Цены от ${rub(s.min)} до ${rub(s.max)}.` : `Цена ${rub(s.min)}.`);
      lead.push(`Только оригинальная техника, доставка по России, возврат ${ret} ${plural(ret, 'день', 'дня', 'дней')}${warranty ? `, гарантия ${warranty}` : ''}.`);

      // Частые вопросы: только факты из каталога и настроек
      const faq = [];
      if (s.min) {
        faq.push([`Сколько стоит ${name}?`, s.max > s.min
          ? `${isModel ? 'Цена' : 'Цены'} ${isModel ? name : `в разделе «${h1}»`} у нас - от ${rub(s.min)} до ${rub(s.max)}${isModel && (s.storages.length > 1 || s.sims.length > 1 || s.colors.length > 1) ? ' в зависимости от памяти, SIM и цвета' : ''}.${s.cheapest ? ` Самый доступный вариант: ${s.cheapest.title} за ${rub(s.cheapest.price)}.` : ''}`
          : `${name} - ${rub(s.min)}.`]);
      }
      if (isModel && (s.storages.length || s.sims.length)) {
        faq.push([`Какие версии ${name} есть?`, [s.storages.length ? `память ${s.storages.join(', ')}` : '', s.sims.length ? `SIM: ${s.sims.join(', ')}` : '', s.colors.length ? `${s.colors.length} ${plural(s.colors.length, 'цвет', 'цвета', 'цветов')}` : '']
          .filter(Boolean).join('; ').replace(/^./, (c) => c.toUpperCase()) + `. ${s.inStock ? `В наличии ${s.inStock} из ${s.total}.` : 'Сейчас всё раскупили - можно подписаться на поступление в карточке товара.'}`]);
      }
      faq.push(['Это оригинал?', 'Да. Продаём только оригинальную технику, к заказу прикладываем чек и документы.']);
      if (deliveries.length) faq.push(['Как получить заказ?', `${list(deliveries, 6)}. Стоимость и сроки видно в корзине до оплаты.`]);
      faq.push(['Можно ли вернуть товар?', `Да, в течение ${ret} ${plural(ret, 'дня', 'дней', 'дней')} - условия на странице «Доставка и оплата».`]);

      const shown = [...g.models].sort((a, b) => b.inStock - a.inStock || a.price - b.price).slice(0, SHOW);
      const crumbs = [['Главная', '/'], [E.title, `/catalog?dept=${E.slug}`]];
      if (g.kind !== 'type' && g.kind !== 'brand') {
        const t = L.type(g.type); if (t) crumbs.push([t.name, t.url]);
        if (g.kind === 'line') { const f = L.family(g.brand, g.family); if (f && f !== g) crumbs.push([withBrand(f), f.url]); }
      }
      const base = ctx.baseUrl;
      const graph = [
        { '@type': 'BreadcrumbList', itemListElement: [...crumbs, [h1, g.url]].map(([n, u], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item: base + encodeURI(u) })) },
        { '@type': 'FAQPage', mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
      ];
      if (isModel && s.min) {
        graph.push({ '@type': 'Product', name, brand: g.brand ? { '@type': 'Brand', name: g.brand } : undefined, url: base + g.url,
          image: shown.filter((m) => m.cover).slice(0, 3).map((m) => base + photoUrl(m.cover, 1280)),
          description: lead.join(' '),
          offers: { '@type': 'AggregateOffer', priceCurrency: 'RUB', lowPrice: String(s.min), highPrice: String(s.max), offerCount: String(s.inStock || s.total),
            availability: s.inStock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock' } });
      } else {
        graph.push({ '@type': 'ItemList', name: h1, itemListElement: shown.map((m, i) => ({ '@type': 'ListItem', position: i + 1, url: `${base}/p/${m.slug}`, name: m.title })) });
      }

      const body = html`
      <section class="wrap landing">
        <nav class="crumbs" aria-label="Путь">${crumbs.map(([n, u]) => html`<a href="${u}">${n}</a>${icon('chevron-right')}`)}<span>${h1}</span></nav>
        <header class="landing__head">
          <h1>${h1}</h1>
          ${s.min ? html`<p class="landing__price">${s.inStock ? html`<b>${priceFrom}</b>` : html`<b>Нет в наличии</b>`}${s.inStock ? html` <span class="muted">· ${s.inStock} ${plural(s.inStock, 'вариант', 'варианта', 'вариантов')} в наличии</span>` : ''}</p>` : ''}
          <p class="landing__lead">${lead.join(' ')}</p>
        </header>
        ${kids.length ? html`<nav class="ltiles" aria-label="${isModel ? 'Другие модели' : 'Модели'}">${isModel ? html`<p class="landing__sub">${g.kind === 'line' ? 'Другие модели' : 'Модели'} ${g.family}</p>` : ''}<ul class="ltiles__list">${kids.map((k) => html`<li><a class="ltile" href="${k.g.url}">
          <span class="ltile__img">${k.cover ? html`<img src="${photoUrl(k.cover, 360)}" alt="" width="120" height="120" loading="lazy" decoding="async">` : ''}</span>
          <b class="ltile__t">${withBrand(k.g)}</b><small class="ltile__p">${k.inStock ? html`от ${rub(k.from)}` : 'нет в наличии'}</small></a></li>`)}</ul></nav>` : ''}
        ${isModel && s.table.length > 1 ? html`<div class="ptable">
          <h2>Цены на ${name}</h2>
          <table><thead><tr>${s.storages.length ? html`<th>Память</th>` : ''}${s.sims.length ? html`<th>SIM</th>` : ''}<th>Цвета</th><th>Цена</th></tr></thead>
          <tbody>${s.table.map((r) => html`<tr>${s.storages.length ? html`<td>${r.storage || '-'}</td>` : ''}${s.sims.length ? html`<td>${r.sim || '-'}</td>` : ''}<td>${r.colors.size || '-'}</td><td><a href="/p/${r.best.slug}">от ${rub(r.min)}</a></td></tr>`)}</tbody></table>
        </div>` : ''}
        <h2 class="landing__h2">${isModel ? `Купить ${name}` : `${h1}: товары`}</h2>
        <div class="grid grid--catalog">${shown.map((m, i) => card(m, { priority: i < 4 }))}</div>
        <p class="landing__more"><a class="btn btn--ghost" href="${catalogUrl(g)}">${g.models.length > SHOW ? `Все ${countLabel(g.models.length)} с фильтрами` : 'Фильтры и сортировка'} ${icon('arrow-right')}</a></p>
        ${!isModel && g.kind === 'type' && brands.length > 1 ? html`<p class="landing__brands">Бренды: ${brands.slice(0, 20).map((b, i) => { const bp = L.brand(b); return html`${i ? ', ' : ''}${bp ? html`<a href="${bp.url}">${b}</a>` : b}`; })}</p>` : ''}
        <section class="faq">
          <h2>Частые вопросы</h2>
          ${faq.map(([q, a]) => html`<details class="faq__i"><summary>${q}</summary><p>${a}</p></details>`)}
        </section>
      </section>`;

      const title = isModel ? `Купить ${name} - цена ${priceFrom || 'в магазине'}` : `${h1} - купить${s.min ? `, цены ${priceFrom}` : ''}`;
      send(req, res, {
        title, body, bodyClass: 'page-landing', canonical: g.url,
        description: `${isModel ? `Купить ${name}` : h1} ${priceFrom ? `${priceFrom}. ` : ''}${lead.slice(1, 4).join(' ')} Оригинал, доставка по России.`.replace(/\s+/g, ' ').trim().slice(0, 300),
        og: shown[0] && shown[0].cover ? { image: photoUrl(shown[0].cover, 640) } : null,
        jsonLd: { '@context': 'https://schema.org', '@graph': graph },
      });
    } catch (e) { next(e); }
  });
};
