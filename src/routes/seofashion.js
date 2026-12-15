'use strict';
// Страницы обуви, одежды и аксессуаров для поисковиков: /obuv/nike-dunk-low (линейка), /obuv/nike (бренд), /obuv/krossovki (тип).
// Тексты - только из данных каталога: сколько моделей, какие размеры в наличии, цены. Ничего не выдумываем.
const { html } = require('../html');
const { icon } = require('../icons');
const { rub, plural } = require('../util');
const { DEPARTMENTS } = require('../model');
const { card, photoUrl, countLabel } = require('../shopviews');

const SHOW = 24;
const TILES = 24;
const list = (arr, n = 6) => (arr.length > n ? `${arr.slice(0, n).join(', ')} и другие` : arr.join(', '));
const WORD = { shoes: 'Обувь', clothes: 'Одежда', accessories: 'Аксессуары' };

module.exports = function mount(app, { catalog, seo, tracker }, shopCtx, send) {
  if (!seo) return;

  // Плитки: у типа - бренды и популярные линейки, у бренда - его линейки, у линейки - другие линейки бренда
  function tiles(g, F) {
    const all = [...F.bySlug.values()].filter((x) => x !== g && x.dept === g.dept);
    let out;
    if (g.kind === 'type') out = all.filter((x) => x.kind === 'brand' && x.models.some((m) => m.type === g.type));
    else if (g.kind === 'brand') out = all.filter((x) => x.kind === 'line' && x.brand === g.brand);
    else out = all.filter((x) => x.kind === 'line' && x.brand === g.brand);
    return out.map((x) => {
      const live = x.models.filter((m) => m.inStock);
      const pool = live.length ? live : x.models;
      const from = pool.reduce((a, m) => (m.price && (!a || m.price < a) ? m.price : a), 0);
      return { g: x, from, inStock: live.length > 0, n: x.models.length, cover: (pool.find((m) => m.cover) || {}).cover };
    }).sort((a, b) => b.inStock - a.inStock || b.n - a.n).slice(0, TILES);
  }
  const catalogUrl = (g) => {
    const p = new URLSearchParams({ dept: DEPARTMENTS[g.dept].slug });
    if (g.kind === 'type') p.append('type', g.type);
    if (g.brand) p.append('brand', g.brand);
    if (g.kind === 'line') p.append('line', g.lineKey);
    return `/catalog?${p}`;
  };

  for (const d of ['shoes', 'clothes', 'accessories']) {
    const dslug = DEPARTMENTS[d].slug;
    app.get(`/${dslug}/:slug`, shopCtx, async (req, res, next) => {
      try {
        await catalog.ensure();
        const ctx = req.ctx;
        const path = `/${dslug}/${String(req.params.slug).toLowerCase()}`;
        const F = seo.fashion();
        const g = F.bySlug.get(path);
        if (!g) {
          return send(req, res, { title: 'Страница не найдена', noindex: true,
            body: html`<section class="wrap empty"><p class="eyebrow">Нет такой страницы</p><h1>Таких моделей сейчас нет</h1><p>Посмотрите весь раздел в каталоге.</p><p><a class="btn" href="/catalog?dept=${dslug}">В каталог ${icon('arrow-right')}</a></p></section>` }, 404);
        }
        if (`/${dslug}/${req.params.slug}` !== path) return res.redirect(301, g.url);
        ctx.dept = dslug;
        tracker.record(req, res, 'page', { path: g.url });

        const st = ctx.settings || {};
        const s = seo.summarizeFashion(g.models);
        const kids = tiles(g, F);
        const h1 = g.kind === 'brand' ? `${WORD[d]} ${g.name}` : g.name;
        const priceFrom = s.min ? `от ${rub(s.min)}` : '';
        const deliveries = ((ctx.deliveryData || {}).methods || []).filter((x) => x.active).map((x) => x.title);
        const pre = d === 'shoes' && st.preorder && st.preorder.enabled;

        const lead = [];
        lead.push(`${h1} в магазине ${st.shopName}: ${countLabel(s.total)}${s.inStock ? `, в наличии ${s.inStock}` : ', сейчас нет в наличии'}.`);
        if (g.kind === 'type' && s.brands.length) lead.push(`Бренды: ${list(s.brands, 8)}.`);
        if (g.kind === 'brand' && kids.length) lead.push(`Модели: ${list(kids.map((k) => k.g.name), 6)}.`);
        if (s.sizes.length) lead.push(`Размеры в наличии: ${s.range || list(s.sizes, 12)}.`);
        if (s.min) lead.push(s.max > s.min ? `Цены от ${rub(s.min)} до ${rub(s.max)}.` : `Цена ${rub(s.min)}.`);
        lead.push(`Только оригинал, доставка по России${deliveries.some((x) => /самовывоз/i.test(x)) ? ', самовывоз с примеркой' : ''}, обмен и возврат 7 дней.`);

        const faq = [];
        if (s.min) faq.push([`Сколько стоит ${h1}?`, s.max > s.min ? `Цены ${g.kind === 'line' ? `на ${h1}` : `в разделе «${h1}»`} у нас - от ${rub(s.min)} до ${rub(s.max)}.${s.cheapest ? ` Самая доступная модель: ${s.cheapest.title} за ${rub(s.cheapest.price)}.` : ''}` : `${h1} - ${rub(s.min)}.`]);
        if (s.sizes.length) faq.push(['Какие размеры есть в наличии?', `Сейчас в наличии: ${list(s.sizes, 20)}. Точные размеры каждой модели - в карточке товара${d === 'shoes' ? ', там же таблица US / EU / RU / см' : ''}.`]);
        if (pre) faq.push(['Нет моего размера - что делать?', `Размеры, которых нет в наличии, можно заказать: обычная доставка ${st.preorder.normal}${st.preorder.express ? `, экспресс ${st.preorder.express}` : ''}, по той же цене. Выберите размер в карточке товара.`]);
        faq.push(['Это оригинал?', 'Да. Продаём только оригинальные товары и проверяем каждую пару перед отправкой.']);
        if (deliveries.length) faq.push(['Как получить заказ?', `${list(deliveries, 6)}. Стоимость и сроки видно в корзине до оплаты.`]);
        faq.push(['Можно обменять или вернуть?', 'Да, в течение 7 дней - если не подошёл размер или модель. Условия - на странице «Доставка и оплата».']);

        const shown = [...g.models].sort((a, b) => b.inStock - a.inStock || Number(b.featured) - Number(a.featured) || (b.createdAt || 0) - (a.createdAt || 0)).slice(0, SHOW);
        const crumbs = [['Главная', '/'], [DEPARTMENTS[d].title, `/catalog?dept=${dslug}`]];
        if (g.kind === 'line') { const b = F.brand(d, g.brand); if (b) crumbs.push([b.kind === 'brand' ? `${WORD[d]} ${b.name}` : b.name, b.url]); }
        const base = ctx.baseUrl;
        const graph = [
          { '@type': 'BreadcrumbList', itemListElement: [...crumbs, [h1, g.url]].map(([n, u], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item: base + encodeURI(u) })) },
          { '@type': 'FAQPage', mainEntity: faq.map(([q, a]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: a } })) },
        ];
        if (g.kind === 'line' && s.min) {
          graph.push({ '@type': 'ProductGroup', name: h1, brand: { '@type': 'Brand', name: g.brand }, url: base + g.url, productGroupID: g.lineKey,
            image: shown.filter((m) => m.cover).slice(0, 3).map((m) => base + photoUrl(m.cover, 1280)), description: lead.join(' '),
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
            ${s.min ? html`<p class="landing__price">${s.inStock ? html`<b>${priceFrom}</b> <span class="muted">· ${s.inStock} ${plural(s.inStock, 'модель', 'модели', 'моделей')} в наличии</span>` : html`<b>Нет в наличии</b>`}</p>` : ''}
            <p class="landing__lead">${lead.join(' ')}</p>
          </header>
          ${kids.length ? html`<nav class="ltiles" aria-label="Модели">${g.kind === 'line' ? html`<p class="landing__sub">Другие модели ${g.brand}</p>` : ''}<ul class="ltiles__list">${kids.map((k) => html`<li><a class="ltile" href="${k.g.url}">
            <span class="ltile__img">${k.cover ? html`<img src="${photoUrl(k.cover, 360)}" alt="" width="120" height="120" loading="lazy" decoding="async">` : ''}</span>
            <b class="ltile__t">${k.g.name}</b><small class="ltile__p">${k.inStock ? html`от ${rub(k.from)}` : 'нет в наличии'}</small></a></li>`)}</ul></nav>` : ''}
          <h2 class="landing__h2">${g.kind === 'line' ? `Купить ${h1}` : `${h1}: модели`}</h2>
          <div class="grid grid--catalog">${shown.map((m, i) => card(m, { priority: i < 4 }))}</div>
          <p class="landing__more"><a class="btn btn--ghost" href="${catalogUrl(g)}">${g.models.length > SHOW ? `Все ${countLabel(g.models.length)} с фильтрами и размерами` : 'Фильтры и размеры'} ${icon('arrow-right')}</a></p>
          <section class="faq">
            <h2>Частые вопросы</h2>
            ${faq.map(([q, a]) => html`<details class="faq__i"><summary>${q}</summary><p>${a}</p></details>`)}
          </section>
        </section>`;

        const title = g.kind === 'line' ? `${h1} купить - цена ${priceFrom || 'в магазине'}, оригинал` : `${h1} - купить${s.min ? ` ${priceFrom}` : ''}, оригинал`;
        send(req, res, {
          title, body, bodyClass: 'page-landing', canonical: g.url,
          description: `${g.kind === 'line' ? `Купить ${h1}` : h1}${priceFrom ? ` ${priceFrom}` : ''}. ${lead.slice(1, 4).join(' ')} Оригинал, доставка по России.`.replace(/\s+/g, ' ').trim().slice(0, 300),
          og: shown[0] && shown[0].cover ? { image: photoUrl(shown[0].cover, 640) } : null,
          jsonLd: { '@context': 'https://schema.org', '@graph': graph },
        });
      } catch (e) { next(e); }
    });
  }
};
