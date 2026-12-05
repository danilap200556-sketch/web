'use strict';
// Источник электроники: 2cent.ru («2Цента», сеть магазинов в Москве и области). Каталог - по sitemap-1.xml: в нём ~17 000 товаров
// всех видов (LEGO, варочные панели, пылесосы...), поэтому берём только электронику по первому слову адреса товара
// (/product/smartfon-apple-iphone-17-...). Страница товара: JSON-LD (название, цена, наличие, бренд, фото) и хлебные крошки (раздел).
// «Предзаказ» (PreOrder) у них стоит на большей части товаров - это не наличие. Наличие - по Москве (так сайт показывает по умолчанию).
// Обход, паузы и перепроверка цены - общий сервис partner.js.
const cheerio = require('cheerio');
const { detectBrand } = require('./ext');

const text = (s) => cheerio.load(`<i>${String(s || '')}</i>`)('i').text().replace(/\s+/g, ' ').trim();
const num = (v) => Math.round(Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0);
function readJson(t) { try { return JSON.parse(t); } catch { return null; } }

// Первые слова адреса товара, которые берём: смартфоны, планшеты, ноутбуки, часы, наушники, колонки, приставки и аксессуары к ним
const TAKE = [
  'smartfon', 'planshet', 'noutbuk', 'monoblok', 'kompyuter', 'smart-chasy', 'umnye-chasy', 'fitnes-braslet', 'fitnes-treker', 'naushniki', 'naushnik',
  'portativnaya-kolonka', 'portativnaya-akustika', 'umnaya-kolonka', 'besprovodnaya-akustika', 'besprovodnaya-garnitura', 'igrovaya-pristavka',
  'chehol', 'zaschitnoe-steklo', 'remeshok', 'setevoe-zaryadnoe', 'besprovodnoe-zaryadnoe', 'avtomobilnoe-zaryadnoe', 'kabel', 'stilus', 'nakladka',
  'silikonovyy-chehol', 'kozhanyy-chehol', 'vneshniy-akkumulyator', 'elektronnaya-kniga', 'umnoe-kolco',
];
const TAKE_RE = new RegExp(`^(${TAKE.join('|')})(-|$)`);

// Не электроника по разделу (на случай, если адрес совпал: «чехол для чемодана»)
const NOT_ELECTRONICS = /бытов|для дома|кухн|красот|здоров|конструктор|lego|игрушк|спорт|туризм|авто(?!мобильн\S* заряд)|инструмент/i;

function parseProduct(html, base = '') {
  const $ = cheerio.load(String(html || ''));
  let prod = null;
  let crumbs = [];
  $('script[type="application/ld+json"]').each((_, s) => {
    const j = readJson($(s).contents().text());
    for (const x of j && j['@graph'] ? j['@graph'] : Array.isArray(j) ? j : [j]) {
      if (x && x['@type'] === 'Product' && x.name) prod = x;
      if (x && x['@type'] === 'BreadcrumbList' && Array.isArray(x.itemListElement)) crumbs = x.itemListElement.map((i) => text(i.name || (i.item && i.item.name))).filter(Boolean);
    }
  });
  if (!prod) return null;
  const title = text(prod.name);
  const parts = crumbs.filter((x) => !/^главная$/i.test(x));
  if (parts.length && parts[parts.length - 1] === title) parts.pop();
  const section = parts.join(' > ');
  if (NOT_ELECTRONICS.test(section)) return null;
  if (/(^|[\s(«"])(копия|реплика|replica)([\s)»",.]|$)|уценк|б\/у|восстановлен/i.test(title)) return null;   // только новые оригиналы
  const offer = (Array.isArray(prod.offers) ? prod.offers[0] : prod.offers) || {};
  const price = num(offer.price);
  const origin = base ? String(base).replace(/\/+$/, '') : '';
  const abs = (u) => (/^https?:\/\//i.test(u) ? u : `${origin}${String(u).startsWith('/') ? '' : '/'}${u}`);
  const images = [...new Set([].concat(prod.image || []).map((x) => (typeof x === 'string' ? x : x && x.url)).filter(Boolean).map(abs))].slice(0, 8);
  const ldBrand = text(typeof prod.brand === 'string' ? prod.brand : prod.brand && prod.brand.name).slice(0, 40);
  return {
    title,
    section,
    sku: prod.sku ? `TC-${prod.sku}` : '',
    brand: detectBrand(ldBrand) || ldBrand || detectBrand(title) || '',
    description: text(String(prod.description || '').replace(/\r?\n/g, '; ')).replace(/(;\s*)+/g, '; ').replace(/^;\s*|;\s*$/g, '').slice(0, 4000),
    images,
    price,
    oldPrice: 0,
    // «Предзаказ» и «Нет в наличии» - не в наличии (цена у предзаказа бывает условной: 99 999 ₽)
    inStock: /InStock/i.test(String(offer.availability || '')) && price > 0,
  };
}

const locs = (xml) => [...String(xml || '').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));

// Из sitemap: только /product/<адрес>/ с электроникой по первым словам адреса
function productPaths(urls, base) {
  const origin = new URL(base).origin;
  const seen = new Set();
  const out = [];
  for (const u of urls) {
    let p;
    try { const x = new URL(u); if (x.origin !== origin) continue; p = x.pathname; } catch { continue; }
    const m = /^\/product\/([a-z0-9-]+)\/?$/.exec(p);
    if (!m || !TAKE_RE.test(m[1])) continue;
    const path = `product/${m[1]}/`;
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, section: '' });
  }
  return out;
}

// robots.txt указывает sitemap-1.xml; если когда-нибудь появится индекс карт - читаем все его файлы
async function discoverProducts({ page, base }) {
  let root = '';
  try { root = await page('sitemap-1.xml'); } catch { root = await page('sitemap.xml'); }
  const urls = [];
  let files = 1;
  if (/<sitemapindex/i.test(root)) {
    for (const u of locs(root).slice(0, 30)) {
      let p = '';
      try { p = new URL(u).pathname; } catch { continue; }
      if (!/\.xml$/i.test(p)) continue;
      urls.push(...locs(await page(p.replace(/^\//, '')))); files++;
    }
  } else urls.push(...locs(root));
  return { items: productPaths(urls, base), files };
}

const TWOCENT = {
  source: 'twocent', name: '2Цента (2cent.ru)', flag: 'TWOCENT_SYNC', defaultBase: 'https://2cent.ru',
  conf: (cfg) => cfg.twocent, parseProduct, discover: discoverProducts, detailEveryMs: 22 * 3600_000, metaKey: 'ext_listing_twocent',
};

module.exports = { parseProduct, productPaths, discoverProducts, TAKE, TWOCENT };
