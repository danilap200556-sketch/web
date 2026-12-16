'use strict';
// Автоподбор фото: моделям без фото сайт сам ищет снимки по артикулу - по всему интернету и в магазинах из списка (админка «Автоподбор фото»).
//  0) По всему интернету: артикул ищется в Яндексе (Яндекс Поиск API, src/websearch.js), проверяются первые сайты из выдачи
//     (кроме соцсетей, видео и маркетплейсов с защитой от роботов). Дальше с каждой страницей - как в шагах 2 и 3.
//     Не подключён ключ или ничего не нашлось - ищем в магазинах из списка.
//  1) Страница поиска магазина по артикулу (шаблон адреса с {article}); если магазин сразу открыл товар - это он.
//     Иначе берутся ссылки на товары из выдачи (сначала те, где в адресе или тексте есть артикул).
//  2) Страница товара подходит, только если на ней написан этот артикул (DD8959-100 = DD8959 100 = dd8959100).
//  3) Фото - из разметки товара (schema.org Product image), иначе og:image. Каждое фото скачивается и проверяется:
//     подходит только снимок на белом фоне (светлые и ровные углы). Нашлось хоть одно - фото сохраняются как свои фото сайта
//     (webshop.model_photos, у своих товаров - own_photos) и модель появляется на сайте.
// Вежливо: соблюдается robots.txt магазина, между запросами к одному магазину пауза (не меньше 3 секунд или Crawl-delay),
// модели обходятся понемногу в фоне. Не нашлось - модель пробуется снова через 7 дней (могли добавить товар).
const sharp = require('sharp');
const { parseRobots } = require('./partner');
const { preparePhoto } = require('./own');

const MAX_PHOTOS = 5;
const RETRY_DAYS = 7;
const BATCH = 12;                 // моделей за один заход
const EVERY_MS = 10 * 60 * 1000;  // заходы раз в 10 минут
const MAX_LINKS = 3;              // сколько товаров из выдачи поиска проверять
const MAX_WEB = 6;                // сколько сайтов из выдачи Яндекса проверять
// Сайты, где фото товара не взять: соцсети, видео, поисковики, маркетплейсы с защитой от роботов, объявления (фото не на белом фоне)
const SKIP_HOSTS = /(^|\.)(youtube\.com|youtu\.be|pinterest\.[a-z.]+|vk\.com|vkvideo\.ru|vk\.ru|instagram\.com|facebook\.com|tiktok\.com|t\.me|telegram\.org|ok\.ru|dzen\.ru|yandex\.[a-z.]+|ya\.ru|google\.[a-z.]+|wikipedia\.org|reddit\.com|avito\.ru|wildberries\.ru|wb\.ru|ozon\.ru|ozon\.com|market\.yandex\.ru|megamarket\.ru|aliexpress\.[a-z.]+|ebay\.[a-z.]+|amazon\.[a-z.]+|stockx\.com|goat\.com|poizon\.com|dewu\.com)$/i;

const DEFAULT_SOURCES = [
  'Street Beat | https://street-beat.ru/search/?q={article}',
  'Kicksmania | https://kicksmania.ru/search/?q={article}',
  'Bebov Store | https://bebovstore.ru/search/?q={article}',
  'KICKS CREW | https://www.kickscrew.com/search?q={article}&type=product',
  'Sneakerbaas | https://www.sneakerbaas.com/search?q={article}&type=product',
].join('\n');

// «Название | адрес с {article}» по строке; # - пояснение
function parseSources(text) {
  const out = [];
  const errors = [];
  for (const [i, raw] of String(text || '').split(/\r?\n/).entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const [a, b] = line.includes('|') ? line.split('|').map((x) => x.trim()) : ['', line];
    let u;
    try { u = new URL(b.replace('{article}', 'X')); } catch { errors.push(`строка ${i + 1}: не адрес`); continue; }
    if (!/^https?:$/.test(u.protocol) || !b.includes('{article}')) { errors.push(`строка ${i + 1}: нужен адрес http(s) с {article}`); continue; }
    out.push({ name: a || u.hostname.replace(/^www\./, ''), template: b, host: u.host });
  }
  return { sources: out, errors };
}

const plain = (s) => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
// Артикул модели для поиска: код модели склада (часть артикула до размера) или артикул своего товара
function articleOf(m) {
  const a = m.own ? (m.own.article || '') : (m.ext ? '' : m.key);
  const p = plain(a);
  // буквы и цифры от 5 знаков (JI2003, DD8959-100) или одни цифры от 6 (1116109): короче - слишком легко совпасть случайно
  const ok = (p.length >= 5 && /\d/.test(p) && /[A-Z]/.test(p)) || (p.length >= 6 && /^\d+$/.test(p));
  return ok ? String(a).trim() : '';
}
// Есть ли артикул на странице (без учёта дефисов, пробелов и регистра; целиком, а не частью другого)
function pageHasArticle(html, article) {
  const want = plain(article);
  if (!want) return false;
  const text = String(html || '').replace(/<script(?![^>]*ld\+json)[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, ' ').toUpperCase();
  const re = new RegExp(`(^|[^A-Z0-9])${want.split('').join('[\\s\\-_./]?')}($|[^A-Z0-9])`);
  return re.test(text);
}

const unesc = (s) => String(s || '').replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>');
const abs = (u, base) => { try { return new URL(unesc(u).trim(), base).toString(); } catch { return ''; } };

// Фото со страницы товара: schema.org Product image, затем og:image
function imagesOf(html, base) {
  const out = [];
  const push = (u) => { const a = abs(u, base); if (a && /^https?:/.test(a) && !out.includes(a)) out.push(a); };
  for (const m of String(html).matchAll(/<script[^>]+application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    let j;
    try { j = JSON.parse(m[1].trim()); } catch { continue; }
    const walk = (x) => {
      if (!x || typeof x !== 'object') return;
      if (Array.isArray(x)) { x.forEach(walk); return; }
      const t = [].concat(x['@type'] || []).join(' ');
      if (/Product/i.test(t) && x.image) for (const im of [].concat(x.image)) push(typeof im === 'string' ? im : im && (im.url || im.contentUrl));
      if (x['@graph']) walk(x['@graph']);
      if (/ProductGroup/i.test(t) && x.hasVariant) walk(x.hasVariant);
    };
    walk(j);
  }
  for (const m of String(html).matchAll(/<meta[^>]+(?:property|name)=["']og:image(?::url)?["'][^>]*>/gi)) {
    const c = /content=["']([^"']+)["']/i.exec(m[0]);
    if (c) push(c[1]);
  }
  return out.slice(0, 12);
}
const isProductPage = (html) => /"@type"\s*:\s*"Product(Group)?"/i.test(html) || /<meta[^>]+og:type["'][^>]+content=["']product/i.test(html);

// Ссылки на товары из выдачи поиска: сначала с артикулом в адресе или тексте ссылки
function productLinks(html, base, article) {
  const want = plain(article);
  const host = (() => { try { return new URL(base).host; } catch { return ''; } })();
  const scored = [];
  const seen = new Set();
  for (const m of String(html).matchAll(/<a\b[^>]*href=["']([^"'#]+)["'][^>]*>([\s\S]*?)<\/a>/gi)) {
    const href = abs(m[1], base);
    if (!href || seen.has(href)) continue;
    let u;
    try { u = new URL(href); } catch { continue; }
    if (u.host !== host || /search|login|cart|basket|account|wishlist|compare|javascript/i.test(u.pathname) || u.pathname.split('/').filter(Boolean).length < 1) continue;
    const hay = plain(u.pathname + ' ' + m[2].replace(/<[^>]+>/g, ' '));
    const looksProduct = /\/(product|products|catalog|p|item|goods|tovar)\b|\.html?$|-\d{2,}/i.test(u.pathname);
    const score = (hay.includes(want) ? 10 : 0) + (looksProduct ? 1 : 0);
    if (!score) continue;
    seen.add(href);
    scored.push({ href, score });
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, MAX_LINKS).map((x) => x.href);
}

// Белый ли фон: углы и края снимка светлые (не темнее 236) и ровные; совсем пустой белый снимок не подходит
async function isWhiteBackground(buf) {
  try {
    const { data, info } = await sharp(buf, { failOn: 'none' }).flatten({ background: '#ffffff' }).resize(120, 120, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    const W = info.width; const H = info.height; const N = 8;
    const px = (x, y) => { const i = (y * W + x) * 3; return [data[i], data[i + 1], data[i + 2]]; };
    const edge = [];
    for (let k = 0; k < W; k += 3) { edge.push(px(k, 0), px(k, H - 1)); }
    for (let k = 0; k < H; k += 3) { edge.push(px(0, k), px(W - 1, k)); }
    for (const [x0, y0] of [[0, 0], [W - N, 0], [0, H - N], [W - N, H - N]]) for (let y = y0; y < y0 + N; y++) for (let x = x0; x < x0 + N; x++) edge.push(px(x, y));
    const light = edge.filter(([r, g, b]) => Math.min(r, g, b) >= 236 && Math.max(r, g, b) - Math.min(r, g, b) <= 14).length / edge.length;
    let dark = 0;
    for (let i = 0; i < data.length; i += 3) if (Math.min(data[i], data[i + 1], data[i + 2]) < 225) dark++;
    return light >= 0.92 && dark / (W * H) >= 0.03;
  } catch { return false; }
}

function createPhotoAuto({ db, cfg, settings, catalog, fetchPage, fetchPhoto, webSearch = null, log = console, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), gapMs = 3000 }) {
  const state = { timer: null, running: null, robots: new Map(), lastHit: new Map(), stats: { at: 0, done: 0, found: 0 } };
  const conf = async () => ({ ...settings.defaults.photoAuto, ...((await settings.get()).photoAuto || {}) });

  async function robotsOf(u) {
    const origin = new URL(u).origin;
    if (state.robots.has(origin)) return state.robots.get(origin);
    let r = parseRobots('');
    try { const p = await fetchPage(`${origin}/robots.txt`); if (p.status === 200) r = parseRobots(p.html); } catch { /* нет robots.txt - можно */ }
    state.robots.set(origin, r);
    return r;
  }
  // Запрос к магазину: robots.txt и пауза между запросами к одному магазину
  async function page(url) {
    const u = new URL(url);
    const rb = await robotsOf(url);
    if (!rb.allows(u.pathname + u.search)) return { blocked: true, status: 0, html: '', url };
    const wait = Math.max(gapMs, (rb.delay || 0) * 1000) - (now() - (state.lastHit.get(u.host) || 0));
    if (wait > 0) await sleep(wait);
    state.lastHit.set(u.host, now());
    return fetchPage(url);
  }

  // Поиск в одном магазине. trace - что происходило (для «Проверить артикул» в админке)
  async function findIn(src, article, trace) {
    const url = src.template.replace('{article}', encodeURIComponent(article));
    const res = await page(url);
    if (res.blocked) { trace.push(`${src.name}: поиск запрещён правилами сайта (robots.txt)`); return null; }
    if (res.status !== 200) { trace.push(`${src.name}: поиск ответил ${res.status}`); return null; }
    const candidates = isProductPage(res.html) && pageHasArticle(res.html, article) ? [{ url: res.url, html: res.html }] : [];
    if (!candidates.length) {
      const links = productLinks(res.html, res.url, article);
      if (!links.length) { trace.push(`${src.name}: в выдаче нет товаров с этим артикулом`); return null; }
      for (const l of links) {
        const p = await page(l);
        if (p.status === 200 && pageHasArticle(p.html, article)) { candidates.push({ url: p.url || l, html: p.html }); break; }
      }
      if (!candidates.length) { trace.push(`${src.name}: на страницах товаров из выдачи нет артикула ${article}`); return null; }
    }
    return takePhotos(src.name, candidates[0], trace);
  }

  // Фото со страницы товара: только на белом фоне, не больше MAX_PHOTOS
  async function takePhotos(name, c, trace) {
    const imgs = imagesOf(c.html, c.url);
    if (!imgs.length) { trace.push(`${name}: товар найден (${c.url}), но фото на странице не нашлось`); return null; }
    const good = [];
    for (const im of imgs) {
      if (good.length >= MAX_PHOTOS) break;
      let buf;
      try { buf = await fetchPhoto(im); } catch { continue; }
      if (!(await isWhiteBackground(buf))) continue;
      const jpg = await preparePhoto(buf);
      if (jpg) good.push(jpg);
    }
    if (!good.length) { trace.push(`${name}: товар найден (${c.url}), но фото не на белом фоне`); return null; }
    trace.push(`${name}: найдено фото на белом фоне: ${good.length} (${c.url})`);
    return { source: name, page: c.url, photos: good };
  }

  // По всему интернету: артикул в Яндексе, затем первые подходящие сайты из выдачи
  const ownHost = (() => { try { return new URL(cfg.publicUrl).host; } catch { return ''; } })();
  async function findWeb(article, st, trace) {
    if (!webSearch || !webSearch.on) { trace.push('Интернет: поиск по всему интернету не подключён (нет ключа Яндекс Поиска на сервере) - ищем только в магазинах из списка'); return null; }
    const r = await webSearch.search(`"${article}"`, { limit: Number(st.webLimit) || 500 });
    if (r.error) { trace.push(`Интернет: ${r.error}`); return null; }
    const urls = [];
    for (const x of r.results) {
      let u;
      try { u = new URL(x.url); } catch { continue; }
      const host = u.host.replace(/^www\./, '');
      if (u.host === ownHost || SKIP_HOSTS.test(u.hostname.replace(/^www\./, '')) || urls.filter((y) => y.host === host).length >= 2) continue;
      urls.push({ url: x.url, host });
      if (urls.length >= MAX_WEB) break;
    }
    if (!urls.length) { trace.push(`Интернет: в Яндексе нет подходящих сайтов с артикулом ${article}`); return null; }
    trace.push(`Интернет: в Яндексе найдено страниц: ${urls.length} (${[...new Set(urls.map((x) => x.host))].join(', ')})`);
    for (const x of urls) {
      try {
        const p = await page(x.url);
        if (p.blocked) { trace.push(`${x.host}: страница закрыта правилами сайта (robots.txt)`); continue; }
        if (p.status !== 200) { trace.push(`${x.host}: страница ответила ${p.status}`); continue; }
        if (!pageHasArticle(p.html, article)) { trace.push(`${x.host}: на странице нет артикула ${article}`); continue; }
        const found = await takePhotos(x.host, { url: p.url || x.url, html: p.html }, trace);
        if (found) return found;
      } catch (e) { trace.push(`${x.host}: ${e.message}`); }
    }
    return null;
  }

  async function save(m, found) {
    await db.tx(async (c) => {
      for (const [i, buf] of found.photos.entries()) {
        if (m.own) await c.query('INSERT INTO webshop.own_photos (product_id, position, data) VALUES ($1, $2, $3)', [m.own.id, i, buf]);
        else await c.query('INSERT INTO webshop.model_photos (model_key, position, data) VALUES ($1, $2, $3)', [m.key, i, buf]);
      }
    });
  }
  async function note(key, status, found, text) {
    await db.query(`INSERT INTO webshop.photo_auto (model_key, status, source, page_url, photos, note, tried_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
      ON CONFLICT (model_key) DO UPDATE SET status = EXCLUDED.status, source = EXCLUDED.source, page_url = EXCLUDED.page_url, photos = EXCLUDED.photos, note = EXCLUDED.note, tried_at = EXCLUDED.tried_at`,
    [key, status, found ? found.source : '', found ? found.page : '', found ? found.photos.length : 0, String(text || '').slice(0, 1000), new Date(now())]);
  }

  // Одна модель: сначала весь интернет (если включено), потом магазины из списка по порядку, до первого найденного
  async function processModel(m, st, { dry = false } = {}) {
    const article = articleOf(m);
    const trace = [];
    if (!article) return { status: 'skip', trace: ['у модели нет артикула, по которому можно искать'] };
    const steps = [];
    if (st.web !== false) steps.push(() => findWeb(article, st, trace));
    for (const src of parseSources(st.sources).sources) steps.push(() => findIn(src, article, trace).catch((e) => { trace.push(`${src.name}: ${e.message}`); return null; }));
    for (const step of steps) {
      let found = null;
      try { found = await step(); } catch (e) { trace.push(e.message); }
      if (found) {
        if (!dry) { await save(m, found); await note(m.key, 'found', found, trace.join('\n')); }
        return { status: 'found', found, trace, article };
      }
    }
    if (!dry) await note(m.key, 'notfound', null, trace.join('\n'));
    return { status: 'notfound', trace, article };
  }

  // Модели без фото, которые ещё не искали или искали давно (не нашли больше RETRY_DAYS назад)
  async function queue(limit = BATCH) {
    await catalog.ensure();
    const { rows } = await db.query('SELECT model_key, status, tried_at FROM webshop.photo_auto');
    const last = new Map(rows.map((r) => [r.model_key, r]));
    const fresh = now() - RETRY_DAYS * 86400_000;
    return (catalog.allModels || []).filter((m) => !m.ext && !(m.photos || []).length && articleOf(m)
      && (!last.has(m.key) || (last.get(m.key).status !== 'found' && new Date(last.get(m.key).tried_at).getTime() < fresh)))
      .sort((a, b) => Number(b.qty > 0) - Number(a.qty > 0) || (b.createdAt || 0) - (a.createdAt || 0)).slice(0, limit);
  }

  async function runBatch() {
    const st = await conf();
    if (!st.enabled) return { done: 0, found: 0 };
    let done = 0; let found = 0;
    for (const m of await queue(BATCH)) {
      const r = await processModel(m, st);
      done++;
      if (r.status === 'found') found++;
    }
    if (found) catalog.invalidate();
    state.stats = { at: now(), done, found };
    return { done, found };
  }
  function run() {
    if (state.running) return state.running;
    state.running = runBatch().catch((e) => { log.warn(`[photoauto] ${e.message}`); return { done: 0, found: 0, error: e.message }; }).finally(() => { state.running = null; });
    return state.running;
  }

  return {
    conf, parseSources, articleOf, queue, run, processModel,
    web: () => ({ on: Boolean(webSearch && webSearch.on), used: webSearch ? webSearch.usedToday() : 0, error: webSearch ? webSearch.lastError() : '' }),
    busy: () => Boolean(state.running),
    lastRun: () => state.stats,
    // Проверка одного артикула в админке: где искали и что нашли, без сохранения
    async test(article) {
      const st = await conf();
      return processModel({ key: `test:${article}`, own: { article }, photos: [] }, st, { dry: true });
    },
    async recent(limit = 30) {
      const { rows } = await db.query('SELECT model_key, status, source, page_url, photos, note, tried_at FROM webshop.photo_auto ORDER BY tried_at DESC LIMIT $1', [limit]);
      return rows;
    },
    // Не найденные - снова в очередь, не дожидаясь RETRY_DAYS
    async retryNotFound() {
      const r = await db.query("DELETE FROM webshop.photo_auto WHERE status <> 'found'");
      return r.rowCount;
    },
    async counts() {
      const { rows } = await db.query("SELECT COUNT(*) FILTER (WHERE status = 'found')::int AS found, COUNT(*) FILTER (WHERE status <> 'found')::int AS notfound FROM webshop.photo_auto");
      return rows[0];
    },
    start() {
      if (!(cfg.photoAuto && cfg.photoAuto.enabled) || state.timer) return;
      state.timer = setInterval(() => { run(); }, EVERY_MS);
      state.timer.unref();
      setTimeout(() => run(), 60_000).unref();
    },
    stop() { if (state.timer) { clearInterval(state.timer); state.timer = null; } },
  };
}

module.exports = { createPhotoAuto, parseSources, articleOf, pageHasArticle, imagesOf, productLinks, isWhiteBackground, DEFAULT_SOURCES };
