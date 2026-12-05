'use strict';
// Источник электроники: hozyaingorbushki.ru («Хозяин Горбушки», 1С-Битрикс с шаблоном Аспро Lite). Каталог - по sitemap.xml
// (товары - адреса /product/<название>/, разделы - /catalog/...). У товара читаем страницу: название (h1), цена (микроразметка offers,
// запасной вариант - JS-конфиг товара с 'PRICE'), статус «Есть в наличии / По предзаказу / Нет в наличии», фото из галереи, раздел из хлебных крошек.
// Каждый цвет и вариант SIM у них - отдельная страница, поэтому вариантов внутри страницы нет.
// Обход, паузы и перепроверка цены - общий сервис partner.js.
const cheerio = require('cheerio');
const { detectBrand } = require('./ext');

const text = (s) => String(s || '').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
const num = (s) => Math.round(Number(String(s ?? '').replace(/[^\d.]/g, '')) || 0);

function parseProduct(html, base = '') {
  const src = String(html || '');
  const $ = cheerio.load(src);
  const buy = $('[itemprop=offers]').first();
  const h1 = text($('h1').first().text());
  if (!h1 || !buy.length) return null;   // раздел каталога или служебная страница
  let item = {};
  try { item = JSON.parse(buy.attr('data-item') || '{}'); } catch { item = {}; }
  const title = text(cheerio.load(`<i>${item.NAME || ''}</i>`)('i').text()) || h1;
  // Цена: микроразметка; если её нет (товара нет в наличии) - JS-конфиг товара, где цена false
  let price = num(buy.find('[itemprop=price]').attr('content'));
  let old = 0;
  const cfg = /'PRICE':\{'PRICEOLD':'?([^',]*)'?,[^}]*?'PRICE':'?([^',]*)'?,/.exec(src);
  if (cfg) { if (!price) price = num(cfg[2]); old = num(cfg[1]); }
  const status = ($('.js-replace-status').first().attr('class') || '');
  const inStock = /\binstock\b/.test(status) && price > 0;   // «По предзаказу» (pending) и «Нет в наличии» (nostock) - не в наличии
  const crumbs = $('.breadcrumbs__item-name').map((_, e) => text($(e).text())).get();
  const parts = crumbs.filter((x) => !/^(главная|каталог)$/i.test(x));
  if (parts.length && (parts[parts.length - 1] === h1 || parts[parts.length - 1] === title)) parts.pop();
  if (/lego|конструктор/i.test(parts.join(' > '))) return null;   // конструкторы LEGO - не электроника
  const origin = base ? String(base).replace(/\/+$/, '') : '';
  const abs = (p) => (/^https?:\/\//i.test(p) ? p : `${origin}${p.startsWith('/') ? '' : '/'}${p}`);
  const images = [];
  $('.detail-gallery-big__link').each((_, a) => {
    const h = $(a).attr('href') || '';
    if (/^\/upload\/iblock\//.test(h) && !images.includes(abs(h))) images.push(abs(h));
  });
  if (!images.length) { const og = $('meta[property="og:image"]').attr('content'); if (og) images.push(og); }
  const description = text($('[itemprop=description]').first().attr('content') || $('meta[property="og:description"]').attr('content') || '').slice(0, 4000);
  // iPhone с физической SIM у них назван без SIM («iPhone 17 256GB, Цвет: ...»), а SIM видна только в разделе («iPhone 17 Nano SIM + eSIM»).
  // Дописываем её в название: иначе такой телефон склеится с eSIM-версией другого магазина, а это разные товары.
  const simSection = /(nano\s*)?sim\s*\+\s*esim/i.test(parts.join(' ')) ? 'SIM+eSIM' : /\besim\b/i.test(parts[parts.length - 1] || '') ? 'eSIM' : '';
  const fullTitle = simSection && !/sim/i.test(title) ? `${title} (${simSection})` : title;
  return {
    title: fullTitle,
    section: parts.join(' > '),
    sku: item.ID ? `HG-${item.ID}` : '',
    brand: detectBrand(title) || '',
    description,
    images: images.slice(0, 8),
    price,
    oldPrice: old > price && price > 0 ? old : 0,
    inStock,
  };
}

const locs = (xml) => [...String(xml || '').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));

// Из sitemap оставляем товары: /product/<адрес>/. Раздел из адреса не виден - он придёт из карточки (хлебные крошки).
function productPaths(urls, base) {
  const origin = new URL(base).origin;
  const seen = new Set();
  const out = [];
  for (const u of urls) {
    let p;
    try { const x = new URL(u); if (x.origin !== origin) continue; p = x.pathname; } catch { continue; }
    const m = /^\/product\/([^/]+)\/?$/.exec(p);
    if (!m) continue;
    const path = `product/${m[1]}/`;
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, section: '' });
  }
  return out;
}

// sitemap.xml у Битрикса - список файлов карты: sitemap-iblock-11.xml (каталог), -13 (блог), -15 (услуги), sitemap-files.xml (файлы)
async function discoverProducts({ page, base }) {
  const root = await page('sitemap.xml');
  const urls = [];
  let files = 1;
  if (/<sitemapindex/i.test(root)) {
    for (const u of locs(root).slice(0, 20)) {
      let p = '';
      try { p = new URL(u).pathname; } catch { continue; }
      if (!/\.xml$/i.test(p) || p === '/sitemap.xml' || /files/i.test(p)) continue;
      urls.push(...locs(await page(p.replace(/^\//, '')))); files++;
    }
  } else urls.push(...locs(root));
  return { items: productPaths(urls, base), files };
}

const HOZYAIN = {
  source: 'hozyain', name: 'Хозяин Горбушки (hozyaingorbushki.ru)', flag: 'HOZYAIN_SYNC', defaultBase: 'https://hozyaingorbushki.ru',
  conf: (cfg) => cfg.hozyain, parseProduct, discover: discoverProducts, detailEveryMs: 20 * 3600_000, metaKey: 'ext_listing_hozyain',
};

module.exports = { parseProduct, productPaths, discoverProducts, HOZYAIN };
