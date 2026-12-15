'use strict';
// Поисковики: страницы моделей электроники (/elektronika/iphone-17-pro), карта сайта, отправка новых адресов в Яндекс (IndexNow).
//
// Страницы строятся из каталога сами: категория (/elektronika/smartfony), бренд (/elektronika/apple), линейка (/elektronika/iphone),
// модель (/elektronika/iphone-17-pro). На каждой - заголовок «купить, цена от …», короткий текст из настоящих данных (варианты памяти,
// SIM, цвета, цены), таблица цен, товары, ответы на частые вопросы и разметка schema.org. Пересобираются вместе с каталогом.

const crypto = require('node:crypto');
const { numOf } = require('./specs');
const { buildFashion, summarizeFashion } = require('./seofashion');

const TR = { а: 'a', б: 'b', в: 'v', г: 'g', д: 'd', е: 'e', ё: 'e', ж: 'zh', з: 'z', и: 'i', й: 'y', к: 'k', л: 'l', м: 'm', н: 'n', о: 'o', п: 'p', р: 'r',
  с: 's', т: 't', у: 'u', ф: 'f', х: 'h', ц: 'ts', ч: 'ch', ш: 'sh', щ: 'sch', ъ: '', ы: 'y', ь: '', э: 'e', ю: 'yu', я: 'ya' };
// «Часы и браслеты» -> chasy-i-braslety, «iPhone 17 Pro» -> iphone-17-pro
const latinSlug = (s) => String(s || '').toLowerCase().replace(/[а-яё]/g, (c) => TR[c] ?? '').replace(/\+/g, ' plus')
  .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);

// Полное название модели: у часов линейка без семейства («Series 11» -> «Apple Watch Series 11»)
function lineName(sp) {
  if (!sp.line) return '';
  const first = String(sp.family || '').toLowerCase().split(' ')[0];
  return sp.line.toLowerCase().startsWith(first) ? sp.line : `${sp.family} ${sp.line}`;
}

const PAGE_KIND = { line: 0, family: 1, brand: 2, type: 3 };

// Страницы электроники по каталогу: Map slug -> page и обратные ссылки (по категории, бренду, линейке, модели)
function buildLandings(models) {
  const groups = new Map();   // ключ -> { kind, name, ... models }
  const put = (key, init, m) => { let g = groups.get(key); if (!g) { g = { ...init, models: [] }; groups.set(key, g); } g.models.push(m); };
  for (const m of models) {
    if (m.dept !== 'electronics' || m.hidden) continue;
    const sp = m.specs || {};
    put(`type:${m.type}`, { kind: 'type', name: m.type, type: m.type }, m);
    if (m.brand) put(`brand:${m.brand}`, { kind: 'brand', name: m.brand, brand: m.brand }, m);
    if (m.type === 'Аксессуары' || !sp.family) continue;
    put(`family:${m.brand}|${sp.family}`, { kind: 'family', name: sp.family, brand: m.brand, family: sp.family, type: m.type }, m);
    const ln = lineName(sp);
    if (ln && ln !== sp.family) put(`line:${m.brand}|${ln}`, { kind: 'line', name: ln, brand: m.brand, family: sp.family, line: sp.line, type: m.type }, m);
  }
  const bySlug = new Map();
  const byKey = new Map();
  const list = [...groups].sort((a, b) => PAGE_KIND[a[1].kind] - PAGE_KIND[b[1].kind] || b[1].models.length - a[1].models.length);
  for (const [key, g] of list) {
    let slug = latinSlug(g.name);
    if (!slug) continue;
    if (bySlug.has(slug)) slug = `${slug}-${g.kind === 'brand' ? 'brand' : g.kind === 'type' ? 'razdel' : latinSlug(g.brand || 'x')}`;
    if (bySlug.has(slug)) continue;
    g.slug = slug;
    g.url = `/elektronika/${slug}`;
    // У линейки и модели тип берём самый частый (у AirPods - «Наушники», хотя кейс может оказаться в другом разделе)
    if (g.kind === 'family' || g.kind === 'line') {
      const cnt = new Map();
      for (const m of g.models) cnt.set(m.type, (cnt.get(m.type) || 0) + 1);
      g.type = [...cnt].sort((a, b) => b[1] - a[1])[0][0];
    }
    bySlug.set(slug, g);
    byKey.set(key, g);
  }
  return {
    bySlug, byKey,
    type: (t) => byKey.get(`type:${t}`) || null,
    brand: (b) => byKey.get(`brand:${b}`) || null,
    family: (b, f) => byKey.get(`family:${b}|${f}`) || null,
    line: (b, sp) => byKey.get(`line:${b}|${lineName(sp)}`) || null,
    // Цепочка страниц для товара: категория -> линейка -> модель
    chain(m) {
      if (m.dept !== 'electronics') return [];
      const sp = m.specs || {};
      return [this.type(m.type), m.type !== 'Аксессуары' && sp.family ? this.family(m.brand, sp.family) : null,
        m.type !== 'Аксессуары' && sp.line ? this.line(m.brand, sp) : null].filter(Boolean);
    },
  };
}

// Сводка по товарам страницы: цены, память, SIM, цвета, таблица «память + SIM -> цена от»
function summarize(models) {
  const live = models.filter((m) => m.inStock);
  const pool = live.length ? live : models;
  const prices = pool.map((m) => m.price).filter(Boolean);
  const uniq = (f) => [...new Set(pool.map((m) => (m.specs || {})[f]).filter(Boolean))];
  const storages = uniq('storage').sort((a, b) => numOf(a) - numOf(b));
  const sims = uniq('sim').sort();
  const colors = uniq('color');
  const rows = new Map();
  for (const m of pool) {
    const sp = m.specs || {};
    if (!sp.storage && !sp.sim) continue;
    const k = `${sp.storage || ''}|${sp.sim || ''}`;
    const r = rows.get(k) || { storage: sp.storage || '', sim: sp.sim || '', min: Infinity, best: null, colors: new Set(), count: 0 };
    r.count++;
    if (sp.color) r.colors.add(sp.color);
    if (m.price < r.min) { r.min = m.price; r.best = m; }
    rows.set(k, r);
  }
  const table = [...rows.values()].sort((a, b) => numOf(a.storage || '0') - numOf(b.storage || '0') || a.sim.localeCompare(b.sim));
  const cheapest = [...pool].sort((a, b) => a.price - b.price)[0] || null;
  return { total: models.length, inStock: live.length, min: prices.length ? Math.min(...prices) : 0, max: prices.length ? Math.max(...prices) : 0, storages, sims, colors, table, cheapest };
}

// Страницы, которые знает поисковик (для карты сайта и IndexNow)
function siteUrls({ catalog, landings, fashion, infoPages = [] }) {
  const main = ['/', '/catalog', '/brands', '/contacts', '/delivery', '/razmery', '/catalog?dept=obuv', '/catalog?dept=odezhda', '/catalog?dept=aksessuary', '/catalog?dept=elektronika',
    ...infoPages.map((p) => `/info/${p.slug}`), ...[...landings.bySlug.values()].map((g) => g.url), ...(fashion ? [...fashion.bySlug.keys()] : [])];
  const products = (catalog.models || []).map((m) => `/p/${m.slug}`);
  return { main, products };
}

const xmlEsc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const locOf = (base, u) => xmlEsc(base + encodeURI(u).replace(/%25([0-9A-F]{2})/g, '%$1'));
function urlset(base, urls) {
  return '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
    urls.map((u) => `<url><loc>${locOf(base, u)}</loc></url>`).join('\n') + '\n</urlset>\n';
}

const PRODUCTS_PER_FILE = 10_000;
const INDEXNOW_BATCH = 10_000;
const INDEXNOW_EVERY_MS = 30 * 60_000;

function createSeo({ db, cfg, catalog, settings, pages, fetchImpl = globalThis.fetch, log = console }) {
  let cache = { at: -1, landings: null, fashion: null };
  const fresh = () => { if (cache.at !== catalog.loadedAt || !cache.landings) cache = { at: catalog.loadedAt, landings: buildLandings(catalog.models || []), fashion: buildFashion(catalog.models || []) }; };
  // Страницы обуви, одежды и аксессуаров: /obuv/nike-dunk-low, /obuv/nike, /obuv/krossovki (src/seofashion.js)
  const fashion = () => { fresh(); return cache.fashion; };
  const landings = () => {
    fresh();
    return cache.landings;
  };

  // ---------- IndexNow: новые адреса сразу сообщаем Яндексу (он сам придёт и проиндексирует) ----------
  const state = { running: null, lastAt: 0, lastError: '', lastSent: 0 };
  const indexnowOn = () => Boolean(cfg.indexnow && cfg.publicUrl);

  async function indexnowKey() {
    const s = await settings.get();
    const seo = s.seo || {};
    if (seo.indexnowKey) return seo.indexnowKey;
    const key = crypto.randomBytes(16).toString('hex');
    await settings.set({ seo: { ...seo, indexnowKey: key } });
    return key;
  }

  async function pingIndexNow({ force = false } = {}) {
    if (!indexnowOn()) return { skipped: 'off' };
    if (!force && Date.now() - state.lastAt < INDEXNOW_EVERY_MS) return { skipped: 'wait' };
    if (state.running) return state.running;
    state.running = (async () => {
      state.lastAt = Date.now();
      try {
        const key = await indexnowKey();
        const { main, products } = siteUrls({ catalog, landings: landings(), fashion: fashion(), infoPages: (await pages.all()).filter((p) => p.published && p.body.trim()) });
        const all = [...main, ...products];
        const { rows } = await db.query('SELECT url FROM webshop.seo_sent WHERE url = ANY($1)', [all]);
        const sent = new Set(rows.map((r) => r.url));
        const fresh = all.filter((u) => !sent.has(u)).slice(0, INDEXNOW_BATCH);
        if (!fresh.length) { state.lastError = ''; return { sent: 0 }; }
        const host = new URL(cfg.publicUrl).host;
        const r = await fetchImpl('https://yandex.com/indexnow', {
          method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ host, key, keyLocation: `${cfg.publicUrl}/indexnow/${key}.txt`, urlList: fresh.map((u) => cfg.publicUrl + encodeURI(u)) }),
          signal: AbortSignal.timeout(30_000),
        });
        if (r.status !== 200 && r.status !== 202) throw new Error(`Яндекс ответил ${r.status}`);
        await db.query('INSERT INTO webshop.seo_sent (url) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [fresh]);
        state.lastError = '';
        state.lastSent = fresh.length;
        return { sent: fresh.length };
      } catch (e) {
        state.lastError = e.message;
        log.warn(`[seo] IndexNow: ${e.message}`);
        return { error: e.message };
      } finally { state.running = null; }
    })();
    return state.running;
  }

  const tick = () => { pingIndexNow().catch(() => {}); };
  function start() { if (catalog.afterLoad && !catalog.afterLoad.includes(tick)) catalog.afterLoad.push(tick); }
  function stop() { if (catalog.afterLoad) catalog.afterLoad = catalog.afterLoad.filter((f) => f !== tick); }

  async function status() {
    const { rows } = await db.query('SELECT COUNT(*)::int AS n, MAX(sent_at) AS last FROM webshop.seo_sent').catch(() => ({ rows: [{ n: 0, last: null }] }));
    return { on: indexnowOn(), sent: rows[0].n, last: rows[0].last, error: state.lastError, pages: landings().bySlug.size };
  }

  // ---------- Карта сайта: индекс и части (страницы, товары по 10 000) ----------
  let smCache = { at: -1, main: null, products: null };
  async function sitemapParts() {
    if (smCache.at === catalog.loadedAt && smCache.main) return smCache;
    const info = (await pages.all()).filter((p) => p.published && p.body.trim());
    const { main, products } = siteUrls({ catalog, landings: landings(), fashion: fashion(), infoPages: info });
    smCache = { at: catalog.loadedAt, main, products };
    return smCache;
  }
  // Небольшой сайт - один файл со всеми адресами; больше 40 000 - индекс из частей (у поисковиков предел 50 000 адресов в файле)
  async function sitemapIndex(base) {
    const { main, products } = await sitemapParts();
    if (main.length + products.length <= 40_000) return urlset(base, [...main, ...products]);
    const n = Math.max(1, Math.ceil(products.length / PRODUCTS_PER_FILE));
    const files = ['/sitemap-pages.xml', ...Array.from({ length: n }, (_, i) => `/sitemap-products-${i + 1}.xml`)];
    return '<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' +
      files.map((f) => `<sitemap><loc>${xmlEsc(base + f)}</loc></sitemap>`).join('\n') + '\n</sitemapindex>\n';
  }
  async function sitemapPages(base) { return urlset(base, (await sitemapParts()).main); }
  async function sitemapProducts(base, n) {
    const { products } = await sitemapParts();
    const part = products.slice((n - 1) * PRODUCTS_PER_FILE, n * PRODUCTS_PER_FILE);
    return n >= 1 && (part.length || n === 1) ? urlset(base, part) : null;
  }

  return { landings, fashion, summarizeFashion, summarize, lineName, latinSlug, indexnowKey, pingIndexNow, start, stop, status, sitemapIndex, sitemapPages, sitemapProducts };
}

module.exports = { createSeo, buildLandings, summarize, latinSlug, lineName };
