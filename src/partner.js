'use strict';
// Каталог электроники партнёра (Sergeev Electronics, https://sergeev-electronics.ru): ассортимент, цены, наличие и фото
// подтягиваются с их сайта в webshop.ext_products и показываются в разделе «Электроника». Сайт партнёра на OpenCart.
//
// Ходим вежливо: соблюдаем robots.txt (в том числе Crawl-delay), делаем паузы между запросами (по умолчанию 3 секунды),
// при ошибках сервера и обрывах соединения ждём и повторяем, при 429 замедляемся. Разбор страниц категорий - раз в 6 часов,
// карточки товаров (описание, фото, точная цена) подтягиваются порциями в промежутках. Перед оформлением заказа цена и
// наличие конкретного товара перепроверяются прямо на их странице.
const cheerio = require('cheerio');

const SECTIONS = ['tekhnika-apple', 'tekhnika-samsung', 'tekhnika-dyson', 'tekhnika-xiaomi', 'tekhnika-dji', 'garmin', 'tekhnika-gopro', 'aksessuary'];
const LISTING_EVERY_MS = 6 * 3600_000;
const DETAIL_EVERY_MS = 7 * 86400_000;
const MAX_PAGES = 120;
const sleepReal = (ms) => new Promise((r) => setTimeout(r, ms));

class PartnerError extends Error {
  constructor(message, { transient = false, status = 0 } = {}) { super(message); this.transient = transient; this.status = status; }
}

// ---------- robots.txt ----------
function patternToRegex(p) {
  const anchored = p.endsWith('$');
  const body = (anchored ? p.slice(0, -1) : p).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp('^' + body + (anchored ? '$' : ''));
}

function parseRobots(text) {
  const rules = [];
  let delay = 0;
  let applies = false;
  let seenAgent = false;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = /^([A-Za-z-]+)\s*:\s*(.*)$/.exec(line);
    if (!m) continue;
    const k = m[1].toLowerCase();
    const v = m[2].trim();
    if (k === 'user-agent') { if (!seenAgent) applies = false; seenAgent = true; if (v === '*') applies = true; continue; }
    seenAgent = false;
    if (!applies) continue;
    if (k === 'crawl-delay') delay = Math.max(delay, parseFloat(v) || 0);
    if ((k === 'disallow' || k === 'allow') && v) rules.push({ allow: k === 'allow', len: v.length, re: patternToRegex(v) });
  }
  return {
    delay,
    allows(pathWithQuery) {
      let best = null;
      for (const r of rules) if (r.re.test(pathWithQuery) && (!best || r.len > best.len || (r.len === best.len && r.allow))) best = r;
      return !best || best.allow;
    },
  };
}

// ---------- разбор страниц ----------
const parsePrice = (text) => {
  const m = /(\d[\d\s ]*)(?:[.,]\d+)?\s*₽/.exec(String(text || ''));
  return m ? Number(m[1].replace(/[\s ]/g, '')) : 0;
};

function pathOf(href, base) {
  try {
    const u = new URL(href, base + '/');
    if (u.origin !== new URL(base).origin) return '';
    const p = u.pathname.replace(/^\/+|\/+$/g, '');
    return p && !p.includes('..') ? p : '';
  } catch { return ''; }
}

function parseListing(html, base) {
  const $ = cheerio.load(html);
  const items = [];
  $('.products__item').each((_, el) => {
    const $el = $(el);
    const a = $el.find('a.products__item-title').first();
    const path = pathOf(a.attr('href') || '', base);
    const title = a.text().replace(/\s+/g, ' ').trim();
    if (!path || !title) return;
    const priceEl = $el.find('.products__item-price').first();
    const price = parsePrice(priceEl.find('ins').first().text()) || parsePrice(priceEl.text());
    const oldPrice = parsePrice(priceEl.find('del').first().text());
    let image = '';
    $el.find('.products__item-image img').each((__, img) => {
      const src = $(img).attr('src') || '';
      const data = $(img).attr('data-src') || '';
      const pick = /^https?:/.test(src) ? src : data;
      if (!image && /^https?:/.test(pick)) image = pick;
    });
    items.push({ path, title, price, oldPrice: oldPrice > price ? oldPrice : 0, inStock: $el.find('.products__item-status--true').length > 0, image });
  });
  const pages = [...html.matchAll(/[?&]page=(\d+)/g)].map((m) => parseInt(m[1], 10)).filter((n) => n > 0 && n <= MAX_PAGES);
  return { items, maxPage: pages.length ? Math.max(...pages) : 1 };
}

// Картинки одной карточки приходят в нескольких размерах (100, 500, 1000): оставляем самый большой каждой
function bestImages(urls) {
  const best = new Map();
  for (const u of urls) {
    const m = /^(.*)-(\d+)x(\d+)(\.\w+)$/.exec(u);
    const key = m ? m[1] + m[4] : u;
    const w = m ? parseInt(m[2], 10) : 0;
    if (!best.has(key) || w > best.get(key).w) best.set(key, { u, w });
  }
  return [...best.values()].filter((x) => x.w === 0 || x.w >= 300).map((x) => x.u);
}

function parseProduct(html, base) {
  const $ = cheerio.load(html);
  let prod = null;
  $('script[type="application/ld+json"]').each((_, s) => {
    try {
      const j = JSON.parse($(s).contents().text());
      for (const x of Array.isArray(j) ? j : [j]) if (x && x['@type'] === 'Product') prod = x;
    } catch { /* битая разметка на странице: пропускаем блок */ }
  });
  if (!prod) return null;
  const offers = Array.isArray(prod.offers) ? prod.offers[0] : prod.offers || {};
  const imgs = (Array.isArray(prod.image) ? prod.image : [prod.image]).filter((u) => typeof u === 'string').map((u) => { try { return new URL(u, base + '/').toString(); } catch { return ''; } }).filter((u) => u && new URL(u).origin === new URL(base).origin);
  const desc = cheerio.load(`<div>${String(prod.description || '').replace(/<\/(p|div|li|h\d|tr)>|<br\s*\/?>/gi, ' ')}</div>`)('div').text().replace(/\s+/g, ' ').trim().slice(0, 4000);
  return {
    sku: String(prod.sku || ''),
    brand: typeof prod.brand === 'string' ? prod.brand : (prod.brand && prod.brand.name) || '',
    description: desc,
    images: bestImages(imgs).slice(0, 8),
    price: Number(String(offers.price || '').replace(/[^\d.]/g, '')) || 0,
    inStock: /InStock/i.test(String(offers.availability || '')),
  };
}

// ---------- источники ----------
// Профиль источника: чем сервис обхода отличается для разных сайтов. Sergeev Electronics (OpenCart) читается по страницам категорий,
// bazaplay.ru (Битрикс, см. baza.js) - по sitemap.xml. Обход, паузы, robots.txt, проверка цены и фото у всех общие.
const SERGEEV = {
  source: 'sergeev', name: 'Sergeev Electronics', flag: 'PARTNER_SYNC', defaultBase: 'https://sergeev-electronics.ru',
  conf: (cfg) => cfg.partner, parseProduct, detailEveryMs: DETAIL_EVERY_MS, metaKey: 'ext_listing',
};

// Адрес страницы без номера варианта («products/x#v123» -> «products/x»)
const pageOf = (path) => String(path).split('#')[0];

const titleFromPath = (path) => {
  const t = pageOf(path).replace(/\/+$/, '').split('/').pop().replace(/[-_]+/g, ' ').trim();
  return (t.charAt(0).toUpperCase() + t.slice(1)) || 'Товар';
};

// ---------- сервис ----------
function createPartner({ db, cfg, fetchImpl = fetch, sleep = sleepReal, log = console }, profile = SERGEEV) {
  const c = profile.conf(cfg) || {};
  const base = String(c.baseUrl || profile.defaultBase).replace(/\/+$/, '');
  const source = profile.source;
  const parseCard = profile.parseProduct;
  const detailEvery = profile.detailEveryMs || DETAIL_EVERY_MS;
  const tag = source === 'sergeev' ? '[partner]' : `[${source}]`;
  // Откуда можно брать фото: сайт источника и его отдельные серверы картинок (у biggeek.ru фото на images.biggeek.ru)
  const imageOrigins = new Set([new URL(base).origin, ...(profile.imageHosts || []).map((h) => { try { return new URL(h).origin; } catch { return ''; } }).filter(Boolean)]);
  // ... и поддомены самого магазина (cdn.store77.net). Другие адреса не качаем: фото берутся только у магазина.
  const shopHost = new URL(base).hostname.replace(/^www\./, '');
  const imageOk = (u) => { try { const x = new URL(u); return imageOrigins.has(x.origin) || (x.protocol === 'https:' && x.hostname.endsWith(`.${shopHost}`)); } catch { return false; } };
  // Перепроверка карточек: не реже раза в сутки (detailEveryMs профиля). За один проход (раз в минуту) берём столько страниц, сколько успеем за ~55 секунд.
  const detailBatch = () => Math.max(12, Math.min(40, Math.floor(55_000 / Math.max(gapMs(), 1))));
  // Заголовки HTTP - только латиница: кириллица в User-Agent роняет запрос
  const ua = `SolehouseCatalogSync/1.0 (partner catalog sync for an online store${cfg.publicUrl ? '; ' + cfg.publicUrl : ''})`.replace(/[^\x20-\x7e]/g, '?');
  const state = { running: '', timer: null, first: null, missingSizes: new Set(), touched: new Map(), robots: null, robotsAt: 0, last: 0, slow: 0, verifyCache: new Map(), imgSem: 0 };
  const enabled = () => Boolean(c.enabled) && (!profile.feed || Boolean(c.feedUrl));   // источник по прайс-файлу без ссылки на файл не работает
  const gapMs = () => Math.max(Number(c.delayMs ?? 3000), state.robots ? state.robots.delay * 1000 : 0) + state.slow;

  async function throttle() {
    const wait = state.last + gapMs() - Date.now();
    if (wait > 0) await sleep(wait);
    state.last = Date.now();
  }

  async function http(path, { retries = 3, timeoutMs = 25_000, accept = 'text/html,application/xhtml+xml' } = {}) {
    for (let attempt = 0; ; attempt++) {
      await throttle();
      try {
        const res = await fetchImpl(base + path, { headers: { 'user-agent': ua, accept, 'accept-language': 'ru' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
        if (res.status === 429 || res.status >= 500) {
          if (res.status === 429) state.slow = Math.min(state.slow + 2000, 20_000); // нас просят реже: замедляемся и дальше
          throw new PartnerError(`HTTP ${res.status}`, { transient: true, status: res.status });
        }
        if (!res.ok) throw new PartnerError(`HTTP ${res.status}`, { status: res.status });
        return res;
      } catch (e) {
        const transient = e instanceof PartnerError ? e.transient : true; // обрыв, таймаут, DNS
        if (!transient || attempt >= retries) throw e instanceof PartnerError ? e : new PartnerError(`сайт партнёра недоступен: ${e.cause && e.cause.code ? e.cause.code : e.message}`, { transient: true });
        await sleep(15_000 * (attempt + 1));
      }
    }
  }

  async function ensureRobots() {
    if (state.robots && Date.now() - state.robotsAt < 3600_000) return;
    try {
      const res = await http('/robots.txt', { retries: 1 });
      state.robots = parseRobots(await res.text());
    } catch (e) {
      if (e instanceof PartnerError && e.status === 404) state.robots = parseRobots(''); // файла нет - ограничений нет
      else if (!state.robots) throw e; // не смогли узнать правила - не ходим
    }
    state.robotsAt = Date.now();
  }

  async function page(path, opts) {
    await ensureRobots();
    const p = '/' + pageOf(path).replace(/^\/+/, '');
    if (!state.robots.allows(p)) throw new PartnerError(`robots.txt партнёра не разрешает ${path}`);
    return (await http(p, opts)).text();
  }

  const meta = async (key) => { const { rows } = await db.query('SELECT value FROM webshop.meta WHERE key = $1', [key]); try { return rows[0] ? JSON.parse(rows[0].value) : null; } catch { return null; } };
  const setMeta = (key, v) => db.query(`INSERT INTO webshop.meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`, [key, JSON.stringify(v)]);

  async function upsertListing(items, section) {
    for (const it of items) {
      if (!(it.price > 0)) continue;
      await db.query(
        `INSERT INTO webshop.ext_products (source, path, section, title, price, old_price, in_stock, images, seen_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, NOW())
         ON CONFLICT (source, path) DO UPDATE SET
           title = EXCLUDED.title, section = EXCLUDED.section, price = EXCLUDED.price, old_price = EXCLUDED.old_price,
           in_stock = EXCLUDED.in_stock, seen_at = NOW(),
           images = CASE WHEN webshop.ext_products.detail_at IS NULL THEN EXCLUDED.images ELSE webshop.ext_products.images END`,
        [source, it.path, section, it.title, it.price, it.oldPrice || null, it.inStock, JSON.stringify(it.image ? [it.image] : [])]);
    }
  }

  // Источник без списков товаров по страницам (bazaplay.ru): адреса берём из sitemap.xml. Цены, названия и фото узнаём позже, из карточек.
  // Закрытое в robots.txt пропускаем. Пока карточка не загружена, товар без цены и в каталоге не показывается.
  async function crawlSitemap(result) {
    const { items, files } = await profile.discover({ page, base });
    await ensureRobots();
    const allowed = items.filter((x) => state.robots.allows('/' + x.path));
    if (!allowed.length) throw new PartnerError('в sitemap нет ни одного товара');
    for (let i = 0; i < allowed.length; i += 500) {
      const part = allowed.slice(i, i + 500);
      await db.query(
        `INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images, seen_at)
         SELECT $1, x.path, x.section, x.title, 0, FALSE, '[]'::jsonb, NOW() FROM unnest($2::text[], $3::text[], $4::text[]) AS x(path, section, title)
         ON CONFLICT (source, path) DO UPDATE SET seen_at = NOW(),
           section = CASE WHEN webshop.ext_products.detail_at IS NULL THEN EXCLUDED.section ELSE webshop.ext_products.section END`,
        [source, part.map((x) => x.path), part.map((x) => x.section || ''), part.map((x) => titleFromPath(x.path))]);
      // Варианты товара (цвета, SIM на одной странице: «адрес#v123») живут, пока на сайте есть сама страница
      await db.query(`UPDATE webshop.ext_products SET seen_at = NOW() WHERE source = $1 AND path LIKE '%#%' AND split_part(path, '#', 1) = ANY($2::text[])`, [source, part.map((x) => x.path)]);
    }
    result.pages = files; result.items = allowed.length; result.sections = 1;
  }

  // Источник с прайс-файлом (YML, profile.feed): файл по прямой ссылке от магазина (c.feedUrl). Ссылку дал сам магазин, поэтому robots.txt
  // к ней не применяется; паузы и повторы - те же. Разобранный файл держим 15 минут: им же перепроверяется цена перед заказом.
  async function loadFeed({ maxAgeMs = 0, retries = 3, timeoutMs = 120_000 } = {}) {
    if (maxAgeMs && state.feed && Date.now() - state.feed.at < maxAgeMs) return state.feed.items;
    if (!c.feedUrl) throw new PartnerError('не задана ссылка на прайс-файл');
    for (let attempt = 0; ; attempt++) {
      await throttle();
      try {
        const res = await fetchImpl(c.feedUrl, { headers: { 'user-agent': ua, accept: 'application/xml,text/xml,*/*' }, redirect: 'follow', signal: AbortSignal.timeout(timeoutMs) });
        if (!res.ok) throw new PartnerError(`прайс-файл: HTTP ${res.status}`, { transient: res.status === 429 || res.status >= 500, status: res.status });
        const items = profile.feed(await res.text(), base);
        if (!items.length) throw new PartnerError('в прайс-файле нет ни одного товара');
        state.feed = { at: Date.now(), items, byPath: new Map(items.map((x) => [x.path, x])) };
        return items;
      } catch (e) {
        const transient = e instanceof PartnerError ? e.transient : true;
        if (!transient || attempt >= retries) throw e instanceof PartnerError ? e : new PartnerError(`прайс-файл недоступен: ${e.cause && e.cause.code ? e.cause.code : e.message}`, { transient: true });
        await sleep(15_000 * (attempt + 1));
      }
    }
  }

  async function crawlFeed(result) {
    const items = await loadFeed();
    for (let i = 0; i < items.length; i += 500) {
      const part = items.slice(i, i + 500);
      await db.query(
        `INSERT INTO webshop.ext_products (source, path, section, title, price, old_price, in_stock, images, brand, sku, description, seen_at, detail_at)
         SELECT $1, x.path, x.section, x.title, x.price, NULLIF(x.old, 0), x.stock, x.images::jsonb, x.brand, x.sku, x.descr, NOW(), NOW()
           FROM unnest($2::text[], $3::text[], $4::text[], $5::numeric[], $6::numeric[], $7::boolean[], $8::text[], $9::text[], $10::text[], $11::text[])
                AS x(path, section, title, price, old, stock, images, brand, sku, descr)
         ON CONFLICT (source, path) DO UPDATE SET section = EXCLUDED.section, title = EXCLUDED.title, price = EXCLUDED.price, old_price = EXCLUDED.old_price,
           in_stock = EXCLUDED.in_stock, images = EXCLUDED.images, brand = EXCLUDED.brand, sku = EXCLUDED.sku, description = EXCLUDED.description, seen_at = NOW(), detail_at = NOW()`,
        [source, part.map((x) => x.path), part.map((x) => x.section || ''), part.map((x) => x.title), part.map((x) => x.price || 0), part.map((x) => x.oldPrice || 0),
          part.map((x) => Boolean(x.inStock)), part.map((x) => JSON.stringify(x.images || [])), part.map((x) => x.brand || ''), part.map((x) => x.sku || ''), part.map((x) => x.description || '')]);
    }
    result.pages = 1; result.items = items.length; result.sections = 1;
  }

  // Разбор категорий: страница за страницей. Что не встретилось за весь удачный обход, считаем снятым с продажи.
  async function syncListings() {
    if (state.running) return { skipped: true };
    state.running = 'listing';
    const started = new Date();
    const result = { at: started.toISOString(), pages: 0, items: 0, sections: 0, error: '' };
    try {
      if (profile.feed) await crawlFeed(result);
      else if (profile.discover) await crawlSitemap(result);
      else {
        const sections = (c.sections && c.sections.length ? c.sections : SECTIONS);
        for (const section of sections) {
          let maxPage = 1;
          for (let p = 1; p <= maxPage && p <= MAX_PAGES; p++) {
            const html = await page(`${section}${p > 1 ? `?page=${p}` : ''}`);
            const parsed = parseListing(html, base);
            if (p === 1) maxPage = parsed.maxPage;
            if (!parsed.items.length) break;
            await upsertListing(parsed.items, section);
            result.pages++; result.items += parsed.items.length;
            if (c.onProgress) c.onProgress(result);
          }
          result.sections++;
        }
      }
      await db.query("UPDATE webshop.ext_products SET in_stock = FALSE WHERE source = $1 AND seen_at < $2 AND in_stock", [source, started]);
    } catch (e) {
      result.error = e.message;
      log.warn(`${tag} обход каталога прерван: ${e.message}`);
    } finally {
      result.finishedAt = new Date().toISOString();
      state.running = '';
      await setMeta(profile.metaKey, result).catch(() => {});
    }
    return result;
  }

  async function saveDetail(row, d) {
    await db.query(
      `UPDATE webshop.ext_products SET description = $2, images = CASE WHEN $3::jsonb = '[]'::jsonb THEN images ELSE $3::jsonb END,
              brand = CASE WHEN brand = '' THEN $4 ELSE brand END, sku = $5, price = CASE WHEN $6 > 0 THEN $6 ELSE price END,
              in_stock = $7, detail_at = NOW(),
              title = CASE WHEN $8 <> '' THEN $8 ELSE title END, section = CASE WHEN $9 <> '' THEN $9 ELSE section END,
              old_price = CASE WHEN $10::boolean THEN NULLIF($11::numeric, 0) ELSE old_price END
        WHERE id = $1`,
      [row.id, d.description || '', JSON.stringify(d.images || []), d.brand || '', d.sku || '', d.price, d.inStock, d.title || '', d.section || '', 'oldPrice' in d, d.oldPrice || 0]);
  }

  // Карточка разобрана: записываем товар. Если на странице несколько вариантов (цвета, SIM; d.variants), каждый вариант - отдельный товар
  // с адресом «страница#v<номер варианта>», а строка самой страницы остаётся служебной (без цены, на сайте не видна).
  // Пропавшие со страницы варианты - «нет в наличии». Возвращает строки вариантов (для перепроверки цены одного из них).
  const dropVariants = (basePath, keep) => db.query(
    `UPDATE webshop.ext_products SET in_stock = FALSE, detail_at = NOW() WHERE source = $1 AND path LIKE '%#%' AND split_part(path, '#', 1) = $2 AND NOT (path = ANY($3::text[]))`,
    [source, pageOf(basePath), keep]);
  async function applyCard(basePath, d) {
    const own = await db.query('SELECT id FROM webshop.ext_products WHERE source = $1 AND path = $2', [source, basePath]);
    if (!(d.variants && d.variants.length > 1)) {
      if (own.rows[0]) await saveDetail(own.rows[0], d);
      await dropVariants(basePath, []);   // вариантов на странице больше нет: прежние варианты сняты с продажи
      return null;
    }
    if (own.rows[0]) {
      await db.query(`UPDATE webshop.ext_products SET price = 0, old_price = NULL, in_stock = FALSE, detail_at = NOW(), title = $2, section = CASE WHEN $3 <> '' THEN $3 ELSE section END,
                             description = $4, brand = CASE WHEN brand = '' THEN $5 ELSE brand END, sku = $6 WHERE id = $1`,
      [own.rows[0].id, d.title || titleFromPath(basePath), d.section || '', d.description || '', d.brand || '', d.sku || '']);
    }
    const paths = [];
    for (const v of d.variants) {
      const path = `${pageOf(basePath)}#v${v.key}`;
      paths.push(path);
      const { rows } = await db.query(
        `INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images, seen_at)
         VALUES ($1, $2, $3, $4, 0, FALSE, '[]'::jsonb, NOW())
         ON CONFLICT (source, path) DO UPDATE SET seen_at = NOW() RETURNING id`, [source, path, d.section || '', v.title || d.title || '']);
      await saveDetail(rows[0], { ...d, ...v, variants: undefined, images: v.images && v.images.length ? v.images : d.images });
    }
    await dropVariants(basePath, paths);
    return d.variants.map((v, i) => ({ path: paths[i], v }));
  }

  // Карточки товаров порциями: описание, большие фото, точная цена. Варианты одной страницы (адрес#v...) загружаются вместе с ней, страница читается один раз.
  async function syncDetails({ limit = detailBatch() } = {}) {
    if (state.running || profile.feed) return { skipped: true };   // у прайс-файла всё приходит сразу, карточки не нужны
    state.running = 'details';
    let done = 0;
    try {
      const { rows } = await db.query(
        `SELECT id, path FROM webshop.ext_products WHERE source = $1 AND seen_at > NOW() - INTERVAL '3 days'
            AND (detail_at IS NULL OR detail_at < NOW() - make_interval(secs => $2))
          ORDER BY (detail_at IS NULL) DESC, detail_at, in_stock DESC, id LIMIT $3`, [source, detailEvery / 1000, limit * 3]);
      // Самые давно проверенные - первыми (иначе при большом каталоге часть товаров ждала бы дольше суток)
      const seen = new Set();
      const todo = rows.filter((r) => { const p = pageOf(r.path); if (seen.has(p)) return false; seen.add(p); return true; }).slice(0, limit);
      for (const row of todo) {
        const basePath = pageOf(row.path);
        try {
          const d = parseCard(await page(basePath), base);
          if (d) { await applyCard(basePath, d); done++; }
          // не товар (раздел, служебная страница): повторно спросим не скоро
          else await db.query(`UPDATE webshop.ext_products SET detail_at = NOW() WHERE source = $1 AND split_part(path, '#', 1) = $2`, [source, basePath]);
        } catch (e) {
          if (e instanceof PartnerError && e.status === 404) await db.query(`UPDATE webshop.ext_products SET in_stock = FALSE, detail_at = NOW() WHERE source = $1 AND split_part(path, '#', 1) = $2`, [source, basePath]);
          else if (e instanceof PartnerError && e.transient) throw e; // сайт недоступен: остановимся, продолжим на следующем проходе
          else log.warn(`${tag} ${row.path}: ${e.message}`);
        }
      }
    } catch (e) {
      log.warn(`${tag} карточки: ${e.message}`);
    } finally {
      state.running = '';
    }
    return { done };
  }

  // Товар открыли на нашем сайте: в фоне подгружаем его карточку у партнёра (описание, крупные фото, цена), не чаще раза в 10 минут
  async function refreshDetail(id) {
    if (!enabled()) return;
    const last = state.touched.get(id);
    if (last && Date.now() - last < 600_000) return;
    state.touched.set(id, Date.now());
    if (state.touched.size > 2000) state.touched.delete(state.touched.keys().next().value);
    const { rows } = await db.query('SELECT id, path, detail_at FROM webshop.ext_products WHERE id = $1 AND source = $2', [id, source]);
    const row = rows[0];
    if (profile.feed || !row || (row.detail_at && Date.now() - new Date(row.detail_at).getTime() < detailEvery)) return;
    try {
      const d = parseCard(await page(row.path), base);
      if (d) await applyCard(pageOf(row.path), d);
    } catch (e) { log.warn(`${tag} ${row.path}: ${e.message}`); }
  }

  // Свежие цена и наличие товара перед оформлением заказа. null - узнать не удалось (сайт партнёра недоступен).
  async function verify(path) {
    const hit = state.verifyCache.get(path);
    if (hit && Date.now() - hit.at < 60_000) return hit.v;
    if (profile.feed) {
      try {
        await loadFeed({ maxAgeMs: 15 * 60_000, retries: 0, timeoutMs: 20_000 });
        const d = state.feed.byPath.get(path);
        const v = d ? { price: d.price > 0 ? d.price : 0, inStock: d.price > 0 && d.inStock } : { price: 0, inStock: false };
        await db.query('UPDATE webshop.ext_products SET price = CASE WHEN $3 > 0 THEN $3 ELSE price END, in_stock = $4 WHERE source = $1 AND path = $2', [source, path, v.price, v.inStock]);
        return v;
      } catch (e) { log.warn(`${tag} проверка ${path}: ${e.message}`); return null; }
    }
    try {
      const card = parseCard(await page(path, { retries: 0, timeoutMs: 8000 }), base);
      if (!card) return null;
      const variants = await applyCard(pageOf(path), card);
      // Вариант страницы (адрес#v123): цена и наличие именно этого варианта; варианта больше нет - товара нет
      const d = variants ? (variants.find((x) => x.path === path) || { v: { price: 0, inStock: false } }).v : card;
      // страница разделилась на варианты или варианты пропали: прежний товар в таком виде больше не продаётся
      if (Boolean(variants) !== path.includes('#')) return { price: 0, inStock: false };
      if (!(d.price > 0) && d.inStock) return null;   // цены нет, а товар «в наличии»: разметка непонятна, ответить нечем
      const v = { price: d.price > 0 ? d.price : 0, inStock: d.price > 0 && d.inStock };
      state.verifyCache.set(path, { at: Date.now(), v });
      if (state.verifyCache.size > 300) state.verifyCache.delete(state.verifyCache.keys().next().value);
      return v;
    } catch (e) {
      if (e instanceof PartnerError && e.status === 404) return { price: 0, inStock: false };
      log.warn(`${tag} проверка ${path}: ${e.message}`);
      return null;
    }
  }

  // Адрес картинки товара (только с сайта партнёра): по нему кэш фото на диске понимает, что картинка не менялась
  async function imageUrl(id, idx) {
    const { rows } = await db.query('SELECT images FROM webshop.ext_products WHERE id = $1 AND source = $2', [id, source]);
    const url = rows[0] && Array.isArray(rows[0].images) ? rows[0].images[idx] : '';
    return url && imageOk(url) ? String(url) : '';
  }

  // Фото: только с сайта партнёра (другие адреса не качаем), через простую очередь на 3 одновременных загрузки
  async function fetchImage(id, idx) {
    const { rows } = await db.query('SELECT images FROM webshop.ext_products WHERE id = $1 AND source = $2', [id, source]);
    const url = rows[0] && Array.isArray(rows[0].images) ? rows[0].images[idx] : '';
    if (!url) return null;
    let u;
    try { u = new URL(url); } catch { return null; }
    if (!imageOk(u.href)) return null;
    while (state.imgSem >= 3) await sleepReal(40);
    state.imgSem++;
    // В выдаче категории у товара только миниатюра 260 px: пробуем крупные размеры (их сайт создаёт при просмотре карточки),
    // если такого файла нет - берём то, что есть. Отсутствующие размеры запоминаем, чтобы не спрашивать снова.
    const m = /^(.*)-(\d+)x(\d+)(\.\w+)$/.exec(u.pathname);
    const candidates = m && Number(m[2]) < 500 ? [1000, 500].map((w) => new URL(`${u.origin}${m[1]}-${w}x${w}${m[4]}`)) : [];
    candidates.push(u);
    try {
      for (const cand of candidates) {
        const last = cand === u;
        if (!last && state.missingSizes.has(cand.href)) continue;
        try {
          const res = await fetchImpl(cand, { headers: { 'user-agent': ua, accept: 'image/*' }, redirect: 'follow', signal: AbortSignal.timeout(15_000) });
          if (!res.ok || !/^image\//.test(res.headers.get('content-type') || '')) { if (!last) { state.missingSizes.add(cand.href); if (state.missingSizes.size > 5000) state.missingSizes.clear(); } continue; }
          const buf = Buffer.from(await res.arrayBuffer());
          if (buf.length && buf.length < 8 * 1024 * 1024) return { buf, url: cand.href };
        } catch { /* пробуем следующий размер */ }
      }
      return null;
    } finally { state.imgSem--; }
  }

  async function rows() {
    const r = await db.query(
      `SELECT e.id, e.source, e.path, e.section, e.title, e.brand, e.price, e.old_price, e.in_stock, LEAST(jsonb_array_length(e.images), 8)::int AS image_count, e.hidden_images, e.created_at,
              p.buy_price, p.markup_pct, p.manual_price
         FROM webshop.ext_products e LEFT JOIN webshop.ext_prices p ON p.ext_id = e.id
        WHERE e.source = $1 AND e.seen_at > NOW() - INTERVAL '3 days' AND (e.price > 0 OR p.manual_price > 0) ORDER BY e.id`, [source]);
    return r.rows;
  }
  async function description(id) {
    const r = await db.query('SELECT description FROM webshop.ext_products WHERE id = $1', [id]);
    return r.rows[0] ? r.rows[0].description : '';
  }

  // Проверка снимков на логотип чужого магазина (profile.scan: where - какие товары проверять, detect - детектор логотипа).
  // Скачиваем снимки товара (только с сайта источника, с теми же паузами) и запоминаем, какие из них с логотипом: каталог их не показывает.
  // Сменился список снимков (md5) - проверка повторяется сразу; не удалось скачать - images_scan_at = момент сбоя, повтор не раньше чем через 30 минут
  // (после удачной проверки images_scan_at сбрасывается, чтобы новые снимки не ждали).
  async function scanDownload(url) {
    let u;
    try { u = new URL(url); } catch { return { ok: true, buf: null }; }
    if (!imageOk(u.href)) return { ok: true, buf: null };          // чужие адреса не качаем и не проверяем
    await throttle();
    try {
      const res = await fetchImpl(u, { headers: { 'user-agent': ua, accept: 'image/*' }, redirect: 'follow', signal: AbortSignal.timeout(20_000) });
      if (res.status >= 500 || res.status === 429) return { ok: false };
      if (!res.ok || !/^image\//.test(res.headers.get('content-type') || '')) return { ok: true, buf: null };   // снимка нет: проверять нечего
      const buf = Buffer.from(await res.arrayBuffer());
      return { ok: true, buf: buf.length && buf.length < 12 * 1024 * 1024 ? buf : null };
    } catch { return { ok: false }; }
  }

  async function syncImageScan({ limit = 1 } = {}) {
    if (!profile.scan || state.running) return { skipped: true, scanned: 0, hidden: 0 };
    state.running = 'images';
    let scanned = 0;
    let hidden = 0;
    try {
      const { rows } = await db.query(
        `SELECT e.id, e.images FROM webshop.ext_products e
          WHERE e.source = $1 AND e.seen_at > NOW() - INTERVAL '3 days' AND (${profile.scan.where})
            AND e.images_scan <> md5(e.images::text) AND (e.images_scan_at IS NULL OR e.images_scan_at < NOW() - INTERVAL '30 minutes')
          ORDER BY e.images_scan_at NULLS FIRST, e.id LIMIT $2`, [source, limit]);
      for (const row of rows) {
        const urls = (Array.isArray(row.images) ? row.images : []).slice(0, 8);
        const bad = [];
        let failed = false;
        for (let i = 0; i < urls.length; i++) {
          const r = await scanDownload(urls[i]);
          if (!r.ok) { failed = true; break; }
          if (r.buf && await profile.scan.detect(r.buf)) bad.push(i);
        }
        if (failed) await db.query('UPDATE webshop.ext_products SET images_scan_at = NOW() WHERE id = $1', [row.id]);
        else {
          // список снимков мог измениться, пока мы качали: тогда результат не записываем, проверка повторится
          const r = await db.query(
            `UPDATE webshop.ext_products SET hidden_images = $2::int[], images_scan = md5(images::text), images_scan_at = NULL
              WHERE id = $1 AND images = $3::jsonb`, [row.id, bad, JSON.stringify(row.images)]);
          if (r.rowCount) { scanned++; hidden += bad.length; }
        }
      }
    } catch (e) {
      log.warn(`${tag} проверка снимков: ${e.message}`);
    } finally {
      state.running = '';
    }
    return { scanned, hidden };
  }

  async function status() {
    const [l, cnt] = await Promise.all([meta(profile.metaKey), db.query(
      `SELECT COUNT(*) FILTER (WHERE price > 0)::int AS total, COUNT(*) FILTER (WHERE in_stock AND price > 0)::int AS in_stock, COUNT(*) FILTER (WHERE detail_at IS NOT NULL AND price > 0)::int AS with_details,
              COUNT(*) FILTER (WHERE price > 0 AND detail_at > NOW() - INTERVAL '24 hours')::int AS fresh_day,
              COUNT(*)::int AS found,
              COALESCE(SUM(cardinality(hidden_images)), 0)::int AS photos_hidden,
              COUNT(*) FILTER (WHERE cardinality(hidden_images) > 0)::int AS products_hidden,
              COUNT(*) FILTER (WHERE price > 0 AND cardinality(hidden_images) > 0 AND cardinality(hidden_images) >= jsonb_array_length(images))::int AS no_photo
         FROM webshop.ext_products WHERE source = $1 AND seen_at > NOW() - INTERVAL '3 days'`, [source])]);
    return { enabled: enabled(), running: state.running, listing: l, ...cnt.rows[0], baseUrl: base, source, name: profile.name, flag: profile.flag, bySitemap: Boolean(profile.discover), byFeed: Boolean(profile.feed), feedSet: Boolean(c.feedUrl), detailHours: Math.round(detailEvery / 3600_000), perMinute: detailBatch(), scans: profile.scan ? profile.scan.label : '' };
  }

  async function tick() {
    if (!enabled() || state.running) return;
    try {
      const l = await meta(profile.metaKey);
      const stale = !l || !l.finishedAt || Date.now() - new Date(l.finishedAt).getTime() > LISTING_EVERY_MS || (l.error && Date.now() - new Date(l.finishedAt).getTime() > 600_000);
      if (stale) await syncListings(); else { await syncDetails(); await syncImageScan({ limit: 1 }); }
    } catch (e) { log.warn(`${tag} ${e.message}`); }
  }

  return {
    enabled, source, name: profile.name, rows, description, status, verify, fetchImage, imageUrl, refreshDetail, syncListings, syncDetails, syncImageScan, tick, base,
    syncNow() { if (enabled() && !state.running) { syncListings(); return true; } return false; },
    start({ intervalMs = 60_000, firstMs = 20_000 } = {}) {
      if (!enabled() || c.autostart === false || state.timer) return;
      state.timer = setInterval(() => { tick(); }, intervalMs);
      state.timer.unref();
      state.first = setTimeout(() => { tick(); }, firstMs);
      state.first.unref();
    },
    async stop() { if (state.timer) { clearInterval(state.timer); state.timer = null; } if (state.first) { clearTimeout(state.first); state.first = null; } for (let i = 0; i < 100 && state.running; i++) await sleepReal(50); },
  };
}

module.exports = { createPartner, pageOf, parseRobots, parseListing, parseProduct, parsePrice, bestImages, PartnerError, SECTIONS, SERGEEV, titleFromPath };
