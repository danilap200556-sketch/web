'use strict';
// МойСклад (moysklad.ru, JSON API 1.2): склады, остатки по складам, товары с ценами и фото - для раздела админки «Склады».
// Только чтение. Токен - MOYSKLAD_TOKEN в .env на сервере (в МойСклад: Настройки → Токены, «Создать токен»; лучше от пользователя с правом только на чтение).
// Данные забираются целиком в фоне (склады, краткий отчёт об остатках, ассортимент постранично по 1000) и держатся в памяти:
// страница админки открывается сразу, а не ждёт МойСклад. Обновление - раз в 30 минут и кнопкой в админке.
// Лимиты МойСклад: не больше 45 запросов за 3 секунды - запросы идут по одному с паузой.
const { splitSku } = require('./model');

const REFRESH_MS = 30 * 60 * 1000;
const PAGE = 1000;
const MAX_PAGES = 100;            // до 100 000 товаров
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]+/g, ' ').trim();
const idOf = (href) => { const m = /\/([0-9a-f-]{36})(?:\?|$)/i.exec(String(href || '')); return m ? m[1] : ''; };

function createMoysklad({ cfg, fetchImpl = fetch, log = console, now = () => Date.now(), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), gapMs = 120 }) {
  const token = (cfg.moysklad && cfg.moysklad.token) || '';
  const api = ((cfg.moysklad && cfg.moysklad.apiUrl) || 'https://api.moysklad.ru/api/remap/1.2').replace(/\/+$/, '');
  const state = { data: null, at: 0, error: '', running: null, timer: null };

  async function get(path) {
    let res;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await fetchImpl(`${api}${path}`, { headers: { Authorization: `Bearer ${token}`, 'Accept-Encoding': 'gzip', Accept: 'application/json;charset=utf-8' }, signal: AbortSignal.timeout(60_000) });
      } catch (e) {
        const c = e.cause || {};
        throw new Error(`нет связи с МойСклад${c.code ? ` (${c.code})` : ''}`);
      }
      if (res.status === 429 && attempt < 4) { await sleep(Number(res.headers.get('x-lognex-retry-timeinterval')) || 3000); continue; }
      break;
    }
    let j = null;
    try { j = await res.json(); } catch { j = null; }
    if (res.status === 401) throw new Error('МойСклад не принял токен (MOYSKLAD_TOKEN): проверьте, что он скопирован целиком и не отозван');
    if (res.status === 403) throw new Error('у пользователя токена нет прав на чтение складов или товаров в МойСклад');
    if (!res.ok) throw new Error(`МойСклад ответил ${res.status}${j && j.errors && j.errors[0] ? `: ${j.errors[0].error}` : ''}`);
    if (gapMs) await sleep(gapMs);
    return j;
  }

  // Всё сразу: склады, остатки по складам, ассортимент (товары, модификации) с ценой продажи и числом фото
  async function fetchAll() {
    const stores = ((await get('/entity/store?limit=1000')).rows || []).filter((s) => !s.archived).map((s) => ({ id: s.id, name: s.name }));
    const stock = await get('/report/stock/bystore/current?stockType=stock');
    const assortment = new Map();
    for (let p = 0; p < MAX_PAGES; p++) {
      const j = await get(`/entity/assortment?limit=${PAGE}&offset=${p * PAGE}`);
      const rows = j.rows || [];
      for (const r of rows) {
        const prices = (r.salePrices || []).map((x) => Number(x.value) / 100).filter((v) => v > 0);
        assortment.set(r.id, {
          id: r.id, type: r.meta && r.meta.type, name: r.name || '', code: r.code || '', article: r.article || '', archived: Boolean(r.archived),
          price: prices.length ? prices[0] : 0, photos: Number(r.images && r.images.meta && r.images.meta.size) || 0,
          productId: r.product ? idOf(r.product.meta && r.product.meta.href) : '',
        });
      }
      if (rows.length < PAGE) break;
    }
    // У модификации нет своего артикула и фото - берём у товара
    for (const a of assortment.values()) {
      const parent = a.productId && assortment.get(a.productId);
      if (!parent) continue;
      if (!a.article) a.article = parent.article;
      if (!a.photos) a.photos = parent.photos;
      if (!a.price) a.price = parent.price;
    }
    const lines = (Array.isArray(stock) ? stock : stock.rows || []).filter((s) => Number(s.stock) > 0)
      .map((s) => ({ storeId: s.storeId, assortmentId: s.assortmentId, qty: Number(s.stock) }));
    return { stores, assortment, lines };
  }

  function refresh() {
    if (!token) return Promise.resolve(null);
    if (state.running) return state.running;
    state.running = fetchAll().then((d) => { state.data = d; state.at = now(); state.error = ''; return d; })
      .catch((e) => { state.error = e.message; log.warn(`[moysklad] ${e.message}`); return null; })
      .finally(() => { state.running = null; });
    return state.running;
  }

  return {
    enabled: () => Boolean(token),
    status: () => ({ at: state.at, error: state.error, running: Boolean(state.running), loaded: Boolean(state.data) }),
    data: () => state.data,
    refresh,
    // Данные есть и не старше получаса - сразу; нет - ждём загрузку (первый раз), устарели - обновляем в фоне
    async ensure() {
      if (!token) return null;
      if (!state.data) await refresh();
      else if (now() - state.at > REFRESH_MS) refresh();
      return state.data;
    },
    start() {
      if (!token || state.timer) return;
      refresh();
      state.timer = setInterval(() => refresh(), REFRESH_MS);
      state.timer.unref();
    },
    stop() { if (state.timer) { clearInterval(state.timer); state.timer = null; } },
  };
}

// Сопоставление товара МойСклад с сайтом: код или артикул = артикул размера на складе сайта, иначе = код модели, иначе то же название
function siteIndex(models) {
  const bySku = new Map(); const byKey = new Map(); const byName = new Map();
  for (const m of models) {
    if (m.ext || m.own) continue;
    byKey.set(m.key.toLowerCase(), m);
    if (m.fullName) byName.set(norm(m.fullName), m);
    for (const s of m.sizes) if (s.sku) bySku.set(String(s.sku).toLowerCase(), { m, s });
  }
  return { bySku, byKey, byName };
}
function matchSite(a, idx) {
  for (const v of [a.code, a.article].filter(Boolean).map((x) => String(x).toLowerCase())) {
    const hit = idx.bySku.get(v);
    if (hit) return { model: hit.m, size: hit.s, by: 'артикул' };
    const m = idx.byKey.get(v) || idx.byKey.get(splitSku(v).key.toLowerCase());
    if (m) return { model: m, size: null, by: 'артикул модели' };
  }
  const n = norm(String(a.name).replace(/\s*\([^)]*\)\s*$/, ''));   // «Кроссовки Nike Dunk (42)» - модификация с размером
  const m = n && idx.byName.get(n);
  return m ? { model: m, size: null, by: 'название' } : { model: null, size: null, by: '' };
}

const MS_ISSUES = { '': 'Все позиции', shown: 'Выложены на сайт', notshown: 'Не выложены', notfound: 'Нет на сайте совсем', nophoto: 'Без фото в МойСклад', noprice: 'Без цены в МойСклад' };
const MS_REASON = { notfound: 'нет на сайте (не найден по артикулу или названию)', hidden: 'скрыт на сайте' };

// Отчёт по складам МойСклад. data - из createMoysklad().data(), models - все модели сайта, reasons - названия причин скрытия сайта
function msReport(data, models, f = {}, reasons = {}) {
  const idx = siteIndex(models);
  const store = new Map(data.stores.map((s) => [s.id, s.name]));
  const all = [];
  for (const l of data.lines) {
    const a = data.assortment.get(l.assortmentId);
    if (!a || !store.has(l.storeId)) continue;
    const hit = matchSite(a, idx);
    const m = hit.model;
    const shown = Boolean(m && !m.hidden && m.inStock);
    all.push({ storeId: l.storeId, store: store.get(l.storeId), qty: l.qty, ...a, model: m, by: hit.by,
      status: !m ? 'notfound' : shown ? 'shown' : 'hidden', why: !m ? MS_REASON.notfound : shown ? 'на сайте' : (reasons[m.hideReason] || (m.inStock ? MS_REASON.hidden : 'на сайте нет в наличии')) });
  }
  const summary = data.stores.map((s) => {
    const list = all.filter((x) => x.storeId === s.id);
    return { id: s.id, name: s.name, positions: list.length, qty: list.reduce((n, x) => n + x.qty, 0), shown: list.filter((x) => x.status === 'shown').length,
      notShown: list.filter((x) => x.status !== 'shown').length, notFound: list.filter((x) => x.status === 'notfound').length,
      noPhoto: list.filter((x) => !x.photos).length, noPrice: list.filter((x) => !x.price).length };
  }).filter((s) => s.positions > 0);
  const q = norm(f.q);
  const pick = { shown: (x) => x.status === 'shown', notshown: (x) => x.status !== 'shown', notfound: (x) => x.status === 'notfound', nophoto: (x) => !x.photos, noprice: (x) => !x.price }[f.issue] || (() => true);
  const list = all.filter((x) => (!f.store || x.storeId === f.store) && pick(x) && (!q || norm(`${x.name} ${x.code} ${x.article}`).includes(q)))
    .sort((a, b) => a.store.localeCompare(b.store, 'ru') || a.name.localeCompare(b.name, 'ru', { numeric: true }));
  return { summary, list };
}

module.exports = { createMoysklad, msReport, matchSite, siteIndex, MS_ISSUES };
