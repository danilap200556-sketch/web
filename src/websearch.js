'use strict';
// Поиск по всему интернету через Яндекс Поиск API (Yandex Cloud Search API v2, синхронный веб-поиск).
// Нужен для автоподбора фото (src/photoauto.js): по артикулу находим страницы любых сайтов, где продаётся этот товар.
// Ключ задаётся на сервере в .env: YANDEX_SEARCH_API_KEY (API-ключ сервисного аккаунта) и YANDEX_FOLDER_ID (каталог Yandex Cloud).
// Поиск платный (оплата за каждые 1000 запросов в Yandex Cloud), поэтому запросов в сутки - не больше лимита из админки.
// Ответ API - JSON с rawData (XML выдачи в base64); адреса страниц - в <doc><url>.

const DEFAULT_URL = 'https://searchapi.api.cloud.yandex.net/v2/web/search';

const unxml = (s) => String(s || '').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').trim();

// Результаты из XML выдачи Яндекса: [{ url, title }]
function parseResults(xml) {
  const out = [];
  for (const d of String(xml || '').matchAll(/<doc\b[^>]*>([\s\S]*?)<\/doc>/gi)) {
    const u = /<url>([\s\S]*?)<\/url>/i.exec(d[1]);
    if (!u) continue;
    const url = unxml(u[1]);
    if (!/^https?:\/\//i.test(url) || out.some((x) => x.url === url)) continue;
    const t = /<title>([\s\S]*?)<\/title>/i.exec(d[1]);
    out.push({ url, title: t ? unxml(t[1]) : '' });
  }
  return out;
}
// Ошибка из XML выдачи (<error code="15">Искомая комбинация слов нигде не встречается</error>)
function xmlError(xml) {
  const m = /<error\b[^>]*code="(\d+)"[^>]*>([\s\S]*?)<\/error>/i.exec(String(xml || ''));
  return m ? { code: Number(m[1]), text: unxml(m[2]) } : null;
}

const mskDay = (t) => new Date(t + 3 * 3600_000).toISOString().slice(0, 10);

function createWebSearch({ cfg, fetchImpl = fetch, now = () => Date.now() }) {
  const c = (cfg && cfg.yandexSearch) || {};
  const state = { day: '', used: 0, lastError: '' };
  const on = Boolean(c.apiKey && c.folderId);
  const usedToday = () => (state.day === mskDay(now()) ? state.used : 0);

  // Поиск: { results: [{url, title}], error }. limit - сколько запросов в сутки можно сделать
  async function search(query, { limit = 500, count = 10 } = {}) {
    if (!on) return { results: [], error: 'поиск по интернету не подключён: на сервере нет YANDEX_SEARCH_API_KEY и YANDEX_FOLDER_ID' };
    const day = mskDay(now());
    if (state.day !== day) { state.day = day; state.used = 0; }
    if (state.used >= limit) return { results: [], error: `на сегодня исчерпан лимит запросов к поиску (${limit})`, limited: true };
    state.used++;
    const body = {
      query: { searchType: 'SEARCH_TYPE_RU', queryText: query, familyMode: 'FAMILY_MODE_MODERATE', page: '0' },
      groupSpec: { groupMode: 'GROUP_MODE_FLAT', groupsOnPage: String(count), docsInGroup: '1' },
      maxPassages: '1',
      l10N: 'LOCALIZATION_RU',
      folderId: c.folderId,
      responseFormat: 'FORMAT_XML',
    };
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    try {
      const r = await fetchImpl(c.url || DEFAULT_URL, {
        method: 'POST', signal: ctrl.signal,
        headers: { Authorization: `Api-Key ${c.apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const text = await r.text();
      let xml = '';
      let j = null;
      try { j = JSON.parse(text); } catch { /* не JSON - возможно, сразу XML */ }
      if (!r.ok) {
        const msg = (j && (j.message || (j.error && j.error.message))) || text.slice(0, 200);
        state.lastError = `Яндекс Поиск ответил ${r.status}${msg ? `: ${msg}` : ''}`;
        return { results: [], error: state.lastError + (r.status === 401 || r.status === 403 ? ' (проверьте ключ, каталог и роль сервисного аккаунта)' : '') };
      }
      if (j && j.rawData) xml = Buffer.from(j.rawData, 'base64').toString('utf8');
      else if (/<yandexsearch|<doc\b/i.test(text)) xml = text;
      else { state.lastError = 'Яндекс Поиск: непонятный ответ'; return { results: [], error: state.lastError }; }
      const results = parseResults(xml);
      const e = xmlError(xml);
      if (!results.length && e && e.code !== 15) { state.lastError = `Яндекс Поиск: ${e.text || `ошибка ${e.code}`}`; return { results: [], error: state.lastError }; }
      state.lastError = '';
      return { results };
    } catch (e) {
      state.lastError = e.name === 'AbortError' ? 'Яндекс Поиск не ответил за 30 секунд' : `Яндекс Поиск недоступен: ${e.message}`;
      return { results: [], error: state.lastError };
    } finally { clearTimeout(timer); }
  }

  return { on, search, usedToday, lastError: () => state.lastError };
}

module.exports = { createWebSearch, parseResults, xmlError, DEFAULT_URL };
