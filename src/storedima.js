'use strict';
// Источник электроники: storedima.ru (StoreDima, WordPress + WooCommerce). Каталог - по sitemap_index.xml (товары - адреса /shop/...),
// у каждого товара читаем страницу: JSON-LD (название, цена, наличие, бренд, свойства «Память / Версия SIM / Регион поставки / Состояние»),
// хлебные крошки (раздел) и JSON вариантов WooCommerce (data-product_variations): размер ремешка, мощность адаптера и т.п.
// У iPhone каждый вариант - отдельная страница. Регион поставки («Сингапур») в название не пишем - это тот же телефон;
// «Предактив» (телефон активирован продавцом, гарантия уже идёт) пишем в название: такие телефоны не склеиваются с новыми (src/extmerge.js).
// Варианты «В рассрочку» - тот же товар дороже, не берём. Копии («Чехол … (Копия)»), уценку и товары для дома не берём. Обход, паузы и перепроверка цены - общий сервис partner.js.
const cheerio = require('cheerio');
const { detectBrand } = require('./ext');

const text = (s) => cheerio.load(`<i>${String(s || '')}</i>`)('i').text().replace(/\s+/g, ' ').trim();
const num = (v) => Math.round(Number(String(v ?? '').replace(/[^\d.]/g, '')) || 0);
function readJson(t) { try { return JSON.parse(t); } catch { return null; } }

// «Физическая SIM + eSIM» -> «SIM+eSIM», «eSIM» -> «eSIM», «2 SIM» -> «2 SIM»: как у других магазинов, чтобы одинаковые телефоны склеивались
function simLabel(v) {
  const s = String(v || '').toLowerCase();
  const esim = /esim/.test(s);
  const phys = /(физическ|nano|sim\s*\+|\+\s*sim|dual|2\s*sim)/.test(s.replace(/esim/g, ''));
  if (esim && phys) return 'SIM+eSIM';
  if (esim) return 'eSIM';
  if (/2\s*sim|dual/.test(s)) return '2 SIM';
  return phys ? 'SIM' : '';
}

// Состояние телефона: «Предактив» и любые «активирован», «вскрыт», «open box» - не новый; в название, чтобы не склеивать с новыми
function stateLabel(v) {
  const s = String(v || '').trim();
  if (!s || /^нов/i.test(s)) return '';
  return /предактив|activ|актив/i.test(s) ? 'Предактив' : s;
}

// Название без региона и состояния, SIM - в скобках: «iPhone 17 Pro Max 512 ГБ Orange, Физическая SIM + eSIM, Сингапур, Предактив»
// -> «Apple iPhone 17 Pro Max 512 ГБ Orange (SIM+eSIM) Предактив»
function cleanTitle(name, props, brand) {
  const region = String(props['Регион поставки'] || '').trim().toLowerCase();
  const stateRaw = String(props['Состояние'] || '').trim().toLowerCase();
  const simRaw = String(props['Версия SIM'] || '').trim().toLowerCase();
  const parts = String(name).split(/\s*,\s*/);
  const keep = [];
  let sim = simLabel(props['Версия SIM']);
  for (const [i, p] of parts.entries()) {
    const l = p.toLowerCase();
    if (i > 0 && region && l === region) continue;
    if (i > 0 && stateRaw && l === stateRaw) continue;
    if (i > 0 && (l === simRaw || /^(физическая\s+)?(nano[\s-]*)?sim(\s*\+\s*esim)?$|^esim$|^2\s*sim/i.test(p))) { sim = sim || simLabel(p); continue; }
    keep.push(p);
  }
  let t = keep.join(', ');
  if (brand && !t.toLowerCase().includes(brand.toLowerCase())) t = `${brand} ${t}`;
  if (sim && !/sim/i.test(t)) t += ` (${sim})`;
  const state = stateLabel(props['Состояние']);
  if (state) t += ` ${state}`;
  return t;
}

// Страница товара. null - не товар или разметка не узнана.
function parseProduct(html, base = '') {
  const $ = cheerio.load(String(html || ''));
  let prod = null;
  $('script[type="application/ld+json"]').each((_, s) => {
    const j = readJson($(s).contents().text());
    for (const x of j && j['@graph'] ? j['@graph'] : Array.isArray(j) ? j : [j]) if (x && x['@type'] === 'Product' && x.name) prod = x;
  });
  const h1 = text($('h1.product_title, h1').first().text());
  if (!prod && !h1) return null;
  if (!prod && !$('form.cart, .variations_form').length) return null;   // не карточка товара
  prod = prod || { name: h1 };
  const props = {};
  for (const p of Array.isArray(prod.additionalProperty) ? prod.additionalProperty : []) if (p && p.name) props[text(p.name)] = text(p.value);
  const ldBrand = text(typeof prod.brand === 'string' ? prod.brand : prod.brand && prod.brand.name).slice(0, 40);
  const name = text(prod.name) || h1;
  const brand = detectBrand(ldBrand) || ldBrand || detectBrand(name) || '';
  const title = cleanTitle(name, props, /^(apple|samsung|xiaomi|huawei|google)$/i.test(brand) && /^(iphone|ipad|macbook|imac|mac|airpods|watch|galaxy|redmi|pixel)/i.test(name) ? brand : '');

  // Раздел: хлебные крошки без «Главная», «Магазин» и самого товара
  const crumbs = $('.woocommerce-breadcrumb a').map((_, a) => text($(a).text())).get().filter((x) => x && !/^(главная|магазин)$/i.test(x));
  const section = crumbs.join(' > ');
  if (/uncategorized|без категории|товары для дома|красот|здоров|кухн|одежд|игрушк/i.test(section)) return null;   // не электроника
  if (/(^|[\s(«"])(копия|реплика|replica|copy|aaa)([\s)»",.]|$)|уценк|б\/у/i.test(name)) return null;     // копии и уценку не продаём: только новые оригиналы

  const offersAll = Array.isArray(prod.offers) ? prod.offers : prod.offers ? [prod.offers] : [];
  const offer = offersAll[0] || {};
  const price = num(offer.price || offer.lowPrice);
  const images = [];
  for (const u of [].concat(prod.image || []).map((x) => (typeof x === 'string' ? x : x && x.url))) if (u && !images.includes(u)) images.push(u);
  $('.woocommerce-product-gallery__image a').each((_, a) => { const h = $(a).attr('href'); if (h && /\/wp-content\/uploads\//.test(h) && !images.includes(h)) images.push(h); });
  const desc = text(prod.description || $('meta[property="og:description"]').attr('content') || '');
  const card = {
    title,
    section,
    sku: prod.sku ? `SD-${String(prod.sku).replace(/^SD-/, '')}` : '',
    brand,
    description: /нестабильност\S* курса|запрашивать точную стоимость/i.test(desc) ? '' : desc.slice(0, 4000),
    images: images.slice(0, 8),
    price,
    oldPrice: 0,
    inStock: /InStock/i.test(String(offer.availability || '')) && price > 0,
  };

  // Варианты WooCommerce: подписи значений - из списков выбора на странице («small» -> «S»), «В рассрочку» не берём
  const raw = $('form.variations_form').attr('data-product_variations');
  const list = raw && raw !== 'false' ? readJson(raw) : null;
  if (Array.isArray(list) && list.length) {
    const names = new Map();   // attribute_pa_size -> { label: 'Размер', values: Map(small -> 'S') }
    $('select[name^="attribute_"]').each((_, s) => {
      const attr = $(s).attr('name');
      const id = $(s).attr('id') || '';
      const label = text($(`label[for="${id}"]`).first().text());
      const values = new Map();
      $(s).find('option').each((__, o) => { const v = $(o).attr('value'); if (v) values.set(v, text($(o).text())); });
      names.set(attr, { label, values });
    });
    const shownOf = (attr, v) => ((names.get(attr) || { values: new Map() }).values.get(v) || v);
    const isTarif = (attr) => /tarif/i.test(attr);                                                  // «В наличии» / «В рассрочку» - способ оплаты, не вариант товара
    const isCredit = (attr, v) => /rassroch|credit|kredit/i.test(v) || /рассроч|кредит/i.test(shownOf(attr, v));
    const variants = [];
    for (const v of list) {
      const attrs = Object.entries(v.attributes || {});
      if (attrs.some(([a, val]) => val && isCredit(a, val))) continue;
      const labels = attrs.filter(([a, val]) => val && !isTarif(a)).map(([a, val]) => {
        const shown = shownOf(a, val);
        const label = (names.get(a) || {}).label || '';
        return shown.length <= 3 && label ? `${label} ${shown}` : shown;
      });
      const p = num(v.display_price);
      const o = num(v.display_regular_price);
      const img = v.image && (v.image.full_src || v.image.src);
      variants.push({
        key: String(v.variation_id),
        title: labels.length ? `${title} (${labels.join(', ')})` : title,
        price: p,
        oldPrice: o > p && p > 0 ? o : 0,
        inStock: Boolean(v.is_in_stock) && v.is_purchasable !== false && p > 0,
        images: img ? [img, ...card.images.filter((x) => x !== img)].slice(0, 8) : card.images,
        sku: v.sku ? `SD-${v.sku}` : `SD-${prod.sku || ''}-${v.variation_id}`,
      });
    }
    // Одинаковые подписи (например, разные только тарифом) - оставляем самый дешёвый вариант
    const byTitle = new Map();
    for (const v of variants) { const was = byTitle.get(v.title); if (!was || (v.inStock && !was.inStock) || (v.inStock === was.inStock && v.price < was.price)) byTitle.set(v.title, v); }
    const uniq = [...byTitle.values()];
    if (uniq.length > 1) card.variants = uniq;
    else if (uniq.length === 1) Object.assign(card, { price: uniq[0].price, oldPrice: uniq[0].oldPrice, inStock: uniq[0].inStock, images: uniq[0].images });
    else card.inStock = false;   // только «в рассрочку» - не продаём
  }
  void base;
  return card.title ? card : null;
}

const locs = (xml) => [...String(xml || '').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));

// Из sitemap оставляем страницы товаров: /shop/<раздел>/.../<товар>/
function productPaths(urls, base) {
  const origin = new URL(base).origin;
  const seen = new Set();
  const out = [];
  for (const u of urls) {
    let p;
    try { const x = new URL(u); if (x.origin !== origin) continue; p = x.pathname; } catch { continue; }
    if (!/^\/shop\/[^?#]+\/$/.test(p) || /^\/shop\/uncategorized\//.test(p)) continue;
    const path = p.replace(/^\//, '');
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, section: '' });
  }
  return out;
}

// sitemap_index.xml (Yoast): товары в product-sitemap.xml, product-sitemap2.xml...; разделы, записи и страницы не нужны
async function discoverProducts({ page, base }) {
  const root = await page('sitemap_index.xml');
  const urls = [];
  let files = 1;
  if (/<sitemapindex/i.test(root)) {
    for (const u of locs(root).slice(0, 30)) {
      let p = '';
      try { p = new URL(u).pathname; } catch { continue; }
      if (!/^\/product-sitemap\d*\.xml$/i.test(p)) continue;
      urls.push(...locs(await page(p.replace(/^\//, '')))); files++;
    }
  } else urls.push(...locs(root));
  return { items: productPaths(urls, base), files };
}

const STOREDIMA = {
  source: 'storedima', name: 'StoreDima (storedima.ru)', flag: 'STOREDIMA_SYNC', defaultBase: 'https://storedima.ru',
  conf: (cfg) => cfg.storedima, parseProduct, discover: discoverProducts, detailEveryMs: 20 * 3600_000, metaKey: 'ext_listing_storedima',
};

module.exports = { parseProduct, productPaths, discoverProducts, cleanTitle, simLabel, STOREDIMA };
