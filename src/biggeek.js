'use strict';
// Источник электроники: biggeek.ru (магазин BigGeek, своя CMS на основе Simpla). Каталог - по sitemap.xml (товары - адреса /products/...),
// у каждого товара читаем страницу: JSON-LD (название, цена, наличие, бренд), хлебные крошки (раздел) и JSON вариантов
// (#product-properties-json): у biggeek на одной странице бывает несколько вариантов - цвета («Instax mini 12»: 5 цветов с разными ценами)
// или SIM («iPhone 17 Pro»: eSIM и nano-SIM + eSIM). Каждый вариант становится отдельным товаром нашего сайта (см. applyCard в partner.js).
// Фото лежат на отдельном сервере images.biggeek.ru. Обход, паузы и перепроверка цены - общий сервис partner.js.
const cheerio = require('cheerio');
const { detectBrand } = require('./ext');

const IMG_SIZE = 870;   // размер фото biggeek: 100, 136, 424, 870, 1200, 1600 (крупные - только webp); 870 - исходный формат, хватает для карточки

const NOT_ELECTRONICS = /одежд|обув|мерч|услуг|уцен|сертификат|настольн/i;
const text = (s) => String(s || '').replace(/\s+/g, ' ').trim();

// //images.biggeek.ru/1/136/fef7/33954-635photo@2x.png(.webp) -> https://images.biggeek.ru/1/870/fef7/33954-635photo@2x.png
function bigImage(src) {
  let u = String(src || '').trim().split(/\s+/)[0];
  if (!u) return '';
  if (u.startsWith('//')) u = `https:${u}`;
  const m = /^(https?:\/\/images\.biggeek\.ru\/\d+\/)\d+(\/.+?)(?:\.webp)?$/.exec(u);
  return m ? `${m[1]}${IMG_SIZE}${m[2]}` : (/^https?:\/\//.test(u) ? u : '');
}

// Подпись варианта для названия. SIM пишем так же, как другие магазины («(eSIM)», «(SIM+eSIM)»), чтобы одинаковые товары склеивались.
function variantLabel(group, value) {
  const v = text(value).replace(/[«»]/g, '');
  if (/sim/i.test(group) || /sim/i.test(v)) {
    const esim = /esim/i.test(v);
    const phys = /(nano|micro)[\s-]*sim|(?<!e)sim/i.test(v.replace(/esim/gi, ''));
    const two = /(^|\D)2\s*nano|nano-sim\s+и\s+nano/i.test(v);
    if (esim && !phys) return 'eSIM';
    if (esim && phys) return two ? '2 SIM+eSIM' : 'SIM+eSIM';
    if (two) return '2 SIM';
  }
  return v;
}

function readJson(text) { try { return JSON.parse(text); } catch { return null; } }

// Страница товара. null - не товар (раздел, ошибка) или разметка не узнана.
function parseProduct(html, base = '') {
  const $ = cheerio.load(String(html || ''));
  let prod = null;
  $('script[type="application/ld+json"]').each((_, s) => {
    const j = readJson($(s).contents().text());
    for (const x of Array.isArray(j) ? j : [j]) if (x && x['@type'] === 'Product') prod = x;
  });
  if (!prod || !prod.name) return null;
  const offers = Array.isArray(prod.offers) ? prod.offers[0] || {} : prod.offers || {};
  const title = text(prod.name);
  const crumbs = $('.breadcrumbs__list [itemprop=name]').map((_, e) => text($(e).text())).get().filter((x) => x && !/^главная$/i.test(x));
  if (crumbs.length && crumbs[crumbs.length - 1] === title) crumbs.pop();
  // Не электроника (одежда, мерч, услуги, сертификаты, настольные игры) и уценённые товары (их нельзя склеивать с новыми): не берём
  if (NOT_ELECTRONICS.test(crumbs.join(' > ')) || /^(подарочн\S*\s+сертификат|уцен)/i.test(title)) return null;
  const props = readJson($('#product-properties-json').first().contents().text()) || {};

  // Фото: превью галереи (у каждого - номер варианта, к которому оно относится); без превью - фото из JSON-LD
  const byVariant = new Map();
  const all = [];
  $('.sl-prewiew-thumbs__item-img').each((_, e) => {
    const img = $(e).find('img').first();
    const u = bigImage(img.attr('src') || img.attr('data-src') || '');
    if (!u) return;
    const vid = String($(e).attr('data-variation-id') || '');
    if (!byVariant.has(vid)) byVariant.set(vid, []);
    if (!byVariant.get(vid).includes(u)) byVariant.get(vid).push(u);
    if (!all.includes(u)) all.push(u);
  });
  const ldImg = bigImage(Array.isArray(prod.image) ? prod.image[0] : prod.image);
  const common = byVariant.get('') || [];
  const imagesOf = (vid) => {
    const own = byVariant.get(String(vid)) || [];
    const list = [...own, ...common];
    return (list.length ? list : (all.length ? all : [ldImg].filter(Boolean))).slice(0, 8);
  };

  // Характеристики - в описание (по ним покупатель сверяет товар; фильтры строятся по названию)
  const feats = [];
  for (const list of Object.values(props.featureGroups || {})) {
    for (const f of Array.isArray(list) ? list : []) if (f && f.name && f.value && !/^артикул$/i.test(f.name)) feats.push(`${text(f.name)}: ${text(f.value)}`);
    if (feats.length > 60) break;
  }
  const description = [text(prod.description) === title ? '' : text(prod.description), feats.join('; ')].filter(Boolean).join('. ').slice(0, 4000);

  const ldBrand = text(typeof prod.brand === 'string' ? prod.brand : prod.brand && prod.brand.name).slice(0, 40);
  const picker = props.variantCharacteristicPicker || {};
  const matrix = Array.isArray(picker.variantsMatrix) ? picker.variantsMatrix : [];
  const chars = Array.isArray(picker.characteristics) ? picker.characteristics : [];
  const defId = props.defaultVariantId || picker.selectedVariantId || (matrix[0] && matrix[0].id);
  const def = matrix.find((v) => v.id === defId) || matrix[0];
  const price = Math.round(Number(offers.price) || (def && def.price) || 0);
  const old = def ? Math.round(Number(def.comparePrice) || 0) : 0;
  const card = {
    title,
    section: crumbs.join(' > '),
    sku: prod.sku ? `BG-${prod.sku}` : '',
    // Бренд из разметки магазина точнее названия: «Чехол Benks для iPhone 17» - это Benks, а не Apple. PlayStation -> Sony (как у других источников)
    brand: detectBrand(ldBrand) || ldBrand || detectBrand(title) || '',
    description,
    images: imagesOf(defId),
    price,
    oldPrice: old > price && price > 0 ? old : 0,
    inStock: /InStock/i.test(String(offers.availability || '')) && price > 0,
  };
  // Несколько вариантов: у каждого своя цена, наличие и фото; в название добавляем то, чем вариант отличается.
  // Варианты, которых нет в выборе на странице (без подписи), магазин не предлагает - их не берём.
  if (matrix.length > 1) {
    const valueName = new Map();
    for (const c of chars) for (const v of c.values || []) valueName.set(`${c.id}:${v.id}`, { group: c.name, name: v.name || v.label });
    const variants = matrix.map((v) => {
      const labels = Object.entries(v.valueIds || {}).map(([cid, vid]) => valueName.get(`${cid}:${vid}`)).filter(Boolean).map((x) => variantLabel(x.group, x.name)).filter(Boolean);
      if (!labels.length) return null;
      const p = Math.round(Number(v.price) || 0);
      const o = Math.round(Number(v.comparePrice) || 0);
      return {
        key: String(v.id),
        title: `${title} (${labels.join(', ')})`,
        price: p,
        oldPrice: o > p && p > 0 ? o : 0,
        inStock: Boolean(v.isAvailable) && !v.isNoOrder && p > 0 && props.visibleStatus !== 0,
        images: imagesOf(v.id),
        sku: `BG-${prod.sku || props.productId || ''}-${v.id}`,
      };
    }).filter(Boolean);
    if (variants.length > 1) card.variants = variants;
    else if (variants.length === 1) Object.assign(card, { price: variants[0].price, oldPrice: variants[0].oldPrice, inStock: variants[0].inStock, images: variants[0].images });
  }
  void base;
  return card;
}

const locs = (xml) => [...String(xml || '').matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => m[1].replace(/&amp;/g, '&'));

// Из sitemap оставляем страницы товаров: /products/<адрес>. Разделы (/catalog/...), бренды, подборки - не товары.
function productPaths(urls, base) {
  const origin = new URL(base).origin;
  const seen = new Set();
  const out = [];
  for (const u of urls) {
    let p;
    try { const x = new URL(u); if (x.origin !== origin) continue; p = x.pathname; } catch { continue; }
    const m = /^\/products\/([^/]+)\/?$/.exec(p);
    if (!m) continue;
    const path = `products/${m[1]}`;
    if (seen.has(path)) continue;
    seen.add(path);
    out.push({ path, section: '' });
  }
  return out;
}

async function discoverProducts({ page, base }) {
  const root = await page('sitemap.xml');
  const urls = [];
  let files = 1;
  if (/<sitemapindex/i.test(root)) {
    for (const u of locs(root).slice(0, 20)) {
      let p = '';
      try { p = new URL(u).pathname; } catch { continue; }
      if (!/\.xml$/i.test(p) || p === '/sitemap.xml') continue;
      urls.push(...locs(await page(p.replace(/^\//, '')))); files++;
    }
  } else urls.push(...locs(root));
  return { items: productPaths(urls, base), files };
}

const BIGGEEK = {
  source: 'biggeek', name: 'BigGeek (biggeek.ru)', flag: 'BIGGEEK_SYNC', defaultBase: 'https://biggeek.ru',
  conf: (cfg) => cfg.biggeek, parseProduct, discover: discoverProducts, detailEveryMs: 20 * 3600_000, metaKey: 'ext_listing_biggeek',
  imageHosts: ['https://images.biggeek.ru'],
};

module.exports = { parseProduct, productPaths, discoverProducts, bigImage, variantLabel, BIGGEEK };
