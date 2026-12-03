'use strict';
// Автовыкладка товаров в Telegram-канал (как прежний бот автопостинга, но прямо с сайта).
// Пост собирается в момент публикации из того, что сейчас на сайте: до N фото (альбомом) с водяным знаком,
// текст по шаблону из админки: название - ссылка на товар на сайте, артикул, размеры в наличии (US / EU / RU / см по размерным сеткам сайта), цена.
// Настройки - в админке «Автовыкладка» (settings.autopost).
//
// Что выкладывается: видимые на сайте модели в наличии, с фото и ценой; можно ограничить отделами, типами товара, брендами и источниками.
// Порядок: сначала те, что ещё ни разу не выкладывались, новые первыми; потом выложенные давно (не раньше чем через repeatDays дней),
// самые давние первыми. Расписание: точное время постов из админки (times, по времени магазина); старые настройки без times -
// perDay постов равномерно между from и to.
// Если сайт был выключен, пропущенные посты не выкладываются пачкой: не чаще одного поста в 10 минут.
const { CHARTS, parseEu } = require('./sizecharts');
const { applyWatermark, markOf } = require('./watermark');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hm = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };
const fmtHm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const numStr = (n) => String(Math.round(Number(n) * 100) / 100);
const MIN_GAP_MS = 10 * 60_000;
const KINDS = { stock: 'Склад', own: 'Свои товары', ext: 'Электроника партнёров' };
const kindOf = (m) => (m.own ? 'own' : m.ext ? 'ext' : 'stock');

// «09:00 12:30, 21:00» -> ['09:00', '12:30', '21:00']: по порядку, без повторов; ошибка -> { error }
function parseTimes(text) {
  const parts = String(text || '').split(/[\s,;]+/).filter(Boolean);
  const out = [];
  for (const p of parts) {
    const m = /^(\d{1,2})[:.](\d{2})$/.exec(p);
    if (!m || +m[1] > 23 || +m[2] > 59) return { error: `«${p}» - не время: пишите ЧЧ:ММ, например 09:00` };
    out.push(`${m[1].padStart(2, '0')}:${m[2]}`);
  }
  const times = [...new Set(out)].sort();
  if (!times.length) return { error: 'укажите хотя бы одно время' };
  if (times.length > 48) return { error: 'не больше 48 постов в день' };
  return { times };
}

// Время публикаций за день (минуты от полуночи): точное время из настроек; если его нет - perDay штук от from до to
// mode 'even' - perDay постов равномерно от from до to; иначе точное время (times)
function slots(st) {
  if (st.mode !== 'even' && Array.isArray(st.times) && st.times.length) {
    const t = [...new Set(st.times.map(hm).filter((x) => x !== null))].sort((a, b) => a - b);
    if (t.length) return t;
  }
  const n = Math.max(1, Math.min(48, Number(st.perDay) || 1));
  const a = hm(st.from) ?? 600;
  const b = Math.max(a, hm(st.to) ?? a);
  if (n === 1) return [a];
  return Array.from({ length: n }, (_, i) => Math.round(a + (i * (b - a)) / (n - 1)));
}

// Строка размера: «5.5 US / 38 EU / 37 RU / 23.3 см» по таблице бренда (Nike/Jordan, adidas/Yeezy, New Balance);
// размер, которого нет в таблице или у бренда без таблицы, - по запасной строке («38 EU / 37 RU»); буквенный (M, XL) - как есть
// Размерная сетка для постов (как в прежнем боте): текст из админки.
//   [Название: слова для поиска в бренде и названии через запятую]
//   EU;US;RU;см     (RU можно оставить пустым - тогда EU без дробной части минус 1)
// Строки с # - пояснения. По умолчанию - сетки сайта (Nike/Jordan, adidas/Yeezy, New Balance), дробные EU adidas округлены до 0,5.
const round5 = (x) => Math.round(x * 2) / 2;
function defaultCharts() {
  const head = '# Размерная сетка для постов. Строка: EU;US;RU;см\n# [Название: слова для поиска в бренде и названии товара через запятую]\n'
    + '# Размеры, которых нет в сетке, и бренды без сетки выводятся по строке «Если размера нет в таблице бренда».\n';
  const kw = { nike: 'nike, jordan', adidas: 'adidas, yeezy', newbalance: 'new balance' };
  const name = { nike: 'Nike / Jordan', adidas: 'adidas / Yeezy', newbalance: 'New Balance' };
  return head + CHARTS.filter((c) => kw[c.key]).map((c) => `\n[${name[c.key]}: ${kw[c.key]}]\n${c.rows.map((r) => {
    const eu = round5(parseEu(r.eu));
    return `${numStr(eu)};${r.usM};${Math.floor(eu) - 1};${r.cm}`;
  }).join('\n')}`).join('\n') + '\n';
}
const DEFAULT_CHARTS = defaultCharts();

// Текст сетки -> { charts: [{ name, kw, rows: [{ eu, us, ru, cm }] }], errors: ['строка N: ...'] }
const chartCache = new Map();
function parseCharts(text) {
  const src = String(text ?? '').trim() ? String(text) : DEFAULT_CHARTS;
  if (chartCache.has(src)) return chartCache.get(src);
  const charts = [];
  const errors = [];
  let cur = null;
  src.replace(/\r/g, '').split('\n').forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith('#')) return;
    const h = /^\[(.+?)(?::(.*))?\]$/.exec(line);
    if (h) {
      const kw = String(h[2] ?? h[1]).split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
      cur = { name: h[1].trim(), kw, rows: [] };
      charts.push(cur);
      return;
    }
    if (!cur) { errors.push(`строка ${i + 1}: сначала заголовок бренда, например [Nike: nike, jordan]`); return; }
    const p = line.split(/[;\t|]/).map((x) => x.trim().replace(',', '.'));
    const eu = parseEu(p[0]);
    if (!Number.isFinite(eu) || p.length < 2) { errors.push(`строка ${i + 1}: нужно EU;US;RU;см, например 42;8.5;41;26.5`); return; }
    cur.rows.push({ eu, us: p[1] || '', ru: p[2] || '', cm: p[3] || '' });
  });
  const out = { charts, errors };
  if (chartCache.size > 20) chartCache.clear();
  chartCache.set(src, out);
  return out;
}

function sizeLine(m, s, st) {
  const eu = parseEu(s.size);
  if (!Number.isFinite(eu)) return s.label || s.size;
  const vals = { '{EU}': numStr(eu), '{RU}': String(Math.floor(eu) - 1), '{US}': '', '{CM}': '' };
  const hay = `${m.brand || ''} ${m.fullName || m.title || ''}`.toLowerCase();
  const chart = parseCharts(st.charts).charts.find((c) => c.kw.some((k) => hay.includes(k)));
  let line = st.sizeFallback || '{EU} EU / {RU} RU';
  if (chart) {
    let best = null;
    for (const r of chart.rows) { const d = Math.abs(r.eu - eu); if (d <= 0.25 && (!best || d < best.d)) best = { r, d }; }
    if (best) {
      vals['{US}'] = best.r.us; vals['{CM}'] = best.r.cm;
      if (best.r.ru) vals['{RU}'] = best.r.ru;
      line = st.sizeLine || '{US} US / {EU} EU / {RU} RU / {CM} см';
    }
  }
  return line.replace(/\{(US|EU|RU|CM)\}/g, (x) => vals[x]);
}

function createAutopost({ db, cfg, settings, catalog, media, fetchImpl = fetch, log = console, now = () => new Date() }) {
  const token = cfg.notify.autopostToken || cfg.notify.telegramToken || '';
  const api = cfg.notify.autopostApi || cfg.notify.telegramApi;
  const viaRelay = Boolean(cfg.notify.autopostApi);
  const tz = cfg.tz || 'Europe/Moscow';
  const ownToken = Boolean(cfg.notify.autopostToken);
  const state = { timer: null, running: false, lastTry: 0 };
  const scrub = (s) => (token ? String(s || '').split(token).join('***') : String(s || ''));
  const base = () => cfg.publicUrl || '';

  async function call(method, body, { form = false } = {}) {
    let res;
    try {
      res = await fetchImpl(`${api}/bot${token}/${method}`, { method: 'POST', signal: AbortSignal.timeout(60_000), ...(form ? { body } : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    } catch (e) {
      // «fetch failed» ничего не объясняет: причина - в e.cause (нет связи, адрес не найден, таймаут)
      const c = e.cause || {};
      const code = c.code || (Array.isArray(c.errors) && c.errors[0] && c.errors[0].code) || (e.name === 'TimeoutError' ? 'таймаут' : '') || '';
      throw new Error(scrub(`нет связи с ${viaRelay ? 'посредником (AUTOPOST_API_URL)' : 'Telegram'}${code ? ` (${code})` : ''}.`
        + (viaRelay ? ' Проверьте адрес посредника и что файл tg-relay.php лежит на хостинге.' : ' Если с этого сервера Telegram недоступен, публикуйте через посредника: AUTOPOST_API_URL (см. раздел «Автовыкладка»).')));
    }
    let j = null;
    try { j = await res.json(); } catch { j = null; }
    if (!res.ok || !j || !j.ok) throw new Error(scrub((j && j.description) || `${viaRelay ? 'Посредник' : 'Telegram'} ответил ${res.status}${viaRelay && res.status === 403 ? ': неверный секрет или бот в адресе посредника' : ''}`));
    return j.result;
  }

  // Сохранённые настройки поверх значений по умолчанию (новые поля появляются и у старых сохранённых настроек)
  const conf = async () => {
    const d = settings.defaults.autopost;
    const s = (await settings.get()).autopost || {};
    return { ...d, ...s, wm: { ...d.wm, ...(s.wm || {}) } };
  };
  // «@kicksole», «-100123...» или ссылка https://t.me/kicksole
  const chatOf = (c) => {
    const t = String(c || '').trim().replace(/^https?:\/\/t\.me\//i, '').replace(/\/+$/, '');
    if (/^-?\d{5,}$/.test(t)) return t;
    return t ? `@${t.replace(/^@/, '')}` : '';
  };

  const linkOf = (m) => `${base()}/p/${m.slug}?utm_source=telegram&utm_medium=channel&utm_campaign=autopost`;
  const articleOf = (m) => (m.own ? m.own.article : m.ext ? '' : m.key);
  const hasSizes = (m) => m.sizes.some((s) => s.qty > 0 && s.size);

  // Текст поста по шаблону (HTML Telegram). Строка с пустой подстановкой убирается целиком.
  // own - свой текст (шаблон) для этого товара из очереди; пусто - общий шаблон
  function caption(m, st, own = '') {
    const sizes = [...new Set(m.sizes.filter((s) => s.qty > 0 && s.size).map((s) => sizeLine(m, s, st)))];
    const vals = {
      '{название}': `<a href="${esc(linkOf(m))}">${esc(m.title || m.fullName)}</a>`,
      '{полное_название}': `<a href="${esc(linkOf(m))}">${esc(m.fullName || m.title)}</a>`,
      '{тип}': esc(m.type || ''),
      '{ссылка}': esc(linkOf(m)),
      '{артикул}': esc(articleOf(m)),
      '{бренд}': esc(m.brand || ''),
      '{размеры}': esc(sizes.join('\n')),
      '{цена}': m.price ? String(Math.round(m.price)) : '',
      '{старая_цена}': m.oldPrice > m.price ? String(Math.round(m.oldPrice)) : '',
      '{скидка}': m.oldPrice > m.price && m.discount ? `−${m.discount}%` : '',
    };
    const tpl = String(own || (hasSizes(m) ? st.template : st.templateOne) || st.template || '{название}');
    const lines = tpl.replace(/\r/g, '').split('\n').filter((line) => !Object.keys(vals).some((k) => line.includes(k) && !vals[k]));
    return lines.join('\n').replace(/\{[а-я_]+\}/g, (k) => (k in vals ? vals[k] : k)).replace(/\n{3,}/g, '\n\n').trim();
  }

  // Подходит ли модель под фильтры выкладки
  function matches(m, st) {
    const has = (list) => Array.isArray(list) && list.length;
    if (has(st.depts) && !st.depts.includes(m.dept)) return false;
    if (has(st.kinds) && !st.kinds.includes(kindOf(m))) return false;
    if (has(st.types) && !st.types.map((t) => t.toLowerCase()).includes(String(m.type || '').toLowerCase())) return false;
    if (has(st.brands) && !st.brands.map((t) => t.toLowerCase()).includes(String(m.brand || '').toLowerCase())) return false;
    return true;
  }

  // Кандидаты в автоматическом порядке: сначала ни разу не выложенные (новые первыми), потом выложенные давно (самые давние первыми)
  async function candidates(st, { anyAge = false } = {}) {
    await catalog.ensure();
    const list = (catalog.models || []).filter((m) => m.inStock && m.photos.length && m.price > 0 && matches(m, st));
    const { rows } = await db.query('SELECT model_key, MAX(posted_at) AS at FROM webshop.autopost_log WHERE ok GROUP BY model_key');
    const last = new Map(rows.map((r) => [r.model_key, new Date(r.at).getTime()]));
    const repeatMs = anyAge ? 0 : Math.max(1, Number(st.repeatDays) || 30) * 86400_000;
    const t = now().getTime();
    const fresh = list.filter((m) => !last.has(m.key)).sort((a, b) => b.createdAt - a.createdAt);
    const again = list.filter((m) => last.has(m.key) && t - last.get(m.key) >= repeatMs).sort((a, b) => last.get(a.key) - last.get(b.key));
    return { list: [...fresh, ...again], last, repeatMs, t };
  }

  // Очередь в базе (webshop.autopost_queue) приводится к каталогу: проданное и не подходящее под фильтры уходит,
  // новое подходящее встаёт в конец; убранное вручную ждёт срока повтора
  async function sync(st) {
    const { list, last, repeatMs, t } = await candidates(st);
    const ok = new Set(list.map((m) => m.key));
    const { rows } = await db.query('SELECT model_key, position, removed_at FROM webshop.autopost_queue');
    const drop = rows.filter((r) => (r.removed_at ? t - new Date(r.removed_at).getTime() >= repeatMs : !ok.has(r.model_key))).map((r) => r.model_key);
    if (drop.length) await db.query('DELETE FROM webshop.autopost_queue WHERE model_key = ANY($1)', [drop]);
    const have = new Set(rows.filter((r) => !drop.includes(r.model_key)).map((r) => r.model_key));
    const add = list.filter((m) => !have.has(m.key));
    if (add.length) {
      let pos = rows.filter((r) => !drop.includes(r.model_key)).reduce((a, r) => Math.max(a, Number(r.position)), 0);
      await db.query(
        `INSERT INTO webshop.autopost_queue (model_key, position) SELECT k, p FROM unnest($1::text[], $2::float8[]) AS x(k, p)
         ON CONFLICT (model_key) DO NOTHING`, [add.map((m) => m.key), add.map(() => ++pos)]);
    }
    return last;
  }

  // Очередь: [{ m, lastAt, caption }] по порядку. anyAge - если очередь пуста, самые давно выложенные (ручная публикация).
  async function queue(st, { limit = 50, anyAge = false } = {}) {
    const last = await sync(st);
    const { rows } = await db.query('SELECT model_key, caption FROM webshop.autopost_queue WHERE removed_at IS NULL ORDER BY position, added_at, model_key');
    const out = [];
    for (const r of rows) {
      const m = catalog.byKey && catalog.byKey.get(r.model_key);
      if (m) out.push({ m, lastAt: last.get(m.key) || 0, caption: r.caption });
      if (out.length >= limit) break;
    }
    if (!out.length && anyAge) return (await candidates(st, { anyAge: true })).list.slice(0, limit).map((m) => ({ m, lastAt: last.get(m.key) || 0, caption: '' }));
    return out;
  }

  // Действия с очередью из админки: top, up, down, bottom, remove, shuffle; caption - свой текст
  async function move(key, act) {
    const { rows } = await db.query('SELECT model_key, position FROM webshop.autopost_queue WHERE removed_at IS NULL ORDER BY position, added_at, model_key');
    const i = rows.findIndex((r) => r.model_key === key);
    if (i < 0) return false;
    const pos = (j) => Number(rows[j].position);
    if (act === 'top') await db.query('UPDATE webshop.autopost_queue SET position = $2 WHERE model_key = $1', [key, pos(0) - 1]);
    else if (act === 'bottom') await db.query('UPDATE webshop.autopost_queue SET position = $2 WHERE model_key = $1', [key, pos(rows.length - 1) + 1]);
    else if (act === 'up' || act === 'down') {
      const j = act === 'up' ? i - 1 : i + 1;
      if (j < 0 || j >= rows.length) return true;
      // соседи меняются местами; одинаковые позиции разводятся
      const a = pos(i); const b = pos(j);
      await db.query('UPDATE webshop.autopost_queue SET position = $2 WHERE model_key = $1', [key, a === b ? b + (act === 'up' ? -0.5 : 0.5) : b]);
      await db.query('UPDATE webshop.autopost_queue SET position = $2 WHERE model_key = $1', [rows[j].model_key, a]);
    } else return false;
    return true;
  }

  // Примерное время ближайших n публикаций по расписанию: ['сейчас' | 'ДД.ММ ЧЧ:ММ', ...]
  async function upcoming(st, n) {
    const out = [];
    if (!st.enabled) return out;
    const sl = slots(st);
    const { day, min } = local(now());
    const owed = sl.filter((x) => x <= min).length - await postedToday();
    if (owed > 0) out.push('сейчас');
    const [y, mo, d] = day.split('-').map(Number);
    for (let k = 0; out.length < n && k < 400; k++) {
      const dt = new Date(Date.UTC(y, mo - 1, d + k));
      const label = `${String(dt.getUTCDate()).padStart(2, '0')}.${String(dt.getUTCMonth() + 1).padStart(2, '0')}`;
      for (const x of sl) { if (out.length >= n) break; if (k === 0 && x <= min) continue; out.push(`${label} ${fmtHm(x)}`); }
    }
    return out;
  }

  // Фото поста: первые N фото модели как на сайте, со знаком (если включён)
  async function photosOf(m, st) {
    const n = Math.max(1, Math.min(10, Number(st.photos) || 5));
    const mark = st.wm.on ? await markOf(db) : null;
    const out = [];
    for (const id of m.photos.slice(0, n)) {
      let buf = null;
      try { buf = media ? await media.jpeg(id, 1280) : null; } catch { buf = null; }
      if (!buf) continue;
      out.push(mark ? await applyWatermark(buf, mark, st.wm) : buf);
    }
    return out;
  }

  // Опубликовать одну модель: одно фото - sendPhoto, несколько - альбом (sendMediaGroup). Подпись длиннее 1024 знаков
  // уходит отдельным сообщением сразу под фото (так делал и прежний бот).
  async function publish(m, st, { manual = false, own = '' } = {}) {
    const chat = chatOf(st.channel);
    const text = caption(m, st, own);
    const long = text.length > 1024;
    let first = null;
    let error = '';
    try {
      const photos = await photosOf(m, st);
      if (!photos.length) throw new Error('не удалось подготовить фото товара');
      const fd = new FormData();
      fd.set('chat_id', chat);
      if (photos.length === 1) {
        if (!long) { fd.set('caption', text); fd.set('parse_mode', 'HTML'); }
        fd.set('photo', new Blob([photos[0]], { type: 'image/jpeg' }), 'photo.jpg');
        first = await call('sendPhoto', fd, { form: true });
      } else {
        fd.set('media', JSON.stringify(photos.map((_, i) => ({ type: 'photo', media: `attach://p${i}`, ...(i === 0 && !long ? { caption: text, parse_mode: 'HTML' } : {}) }))));
        photos.forEach((p, i) => fd.set(`p${i}`, new Blob([p], { type: 'image/jpeg' }), `p${i}.jpg`));
        first = (await call('sendMediaGroup', fd, { form: true }))[0];
      }
      if (long) await call('sendMessage', { chat_id: chat, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    } catch (e) {
      error = scrub(e.message).slice(0, 300);
    }
    await db.query('INSERT INTO webshop.autopost_log (model_key, chat, message_id, ok, manual, error, posted_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [m.key, chat, first ? first.message_id : null, !error, manual, error, now()]);
    if (!error) await db.query('DELETE FROM webshop.autopost_queue WHERE model_key = $1', [m.key]);
    if (error) log.warn(`[autopost] ${m.key}: ${error}`);
    return { ok: !error, error, messageId: first ? first.message_id : null, key: m.key };
  }

  // Дата и минуты «сейчас» по времени магазина
  function local(d) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
  }

  async function postedToday() {
    const { day } = local(now());
    const { rows } = await db.query(
      "SELECT COUNT(*)::int AS n FROM webshop.autopost_log WHERE ok AND NOT manual AND to_char(posted_at AT TIME ZONE $1, 'YYYY-MM-DD') = $2", [tz, day]);
    return rows[0].n;
  }

  // Раз в минуту: пора ли следующий пост по расписанию
  async function tick() {
    if (state.running || !token) return null;
    state.running = true;
    try {
      const st = await conf();
      if (!st.enabled || !chatOf(st.channel)) return null;
      const t = now();
      if (t.getTime() - state.lastTry < MIN_GAP_MS) return null;
      const due = slots(st).filter((x) => x <= local(t).min).length;
      if ((await postedToday()) >= due) return null;
      const [next] = await queue(st, { limit: 1 });
      if (!next) return null;
      state.lastTry = t.getTime();
      return await publish(next.m, st, { own: next.caption });
    } catch (e) {
      log.warn(`[autopost] ${scrub(e.message)}`);
      return null;
    } finally {
      state.running = false;
    }
  }

  return {
    enabled: () => Boolean(token),
    ownToken,
    viaRelay,
    KINDS,
    kindOf,
    conf,
    chatOf,
    slots,
    fmtHm,
    caption: async (m) => caption(m, await conf()),
    captionWith: caption,
    articleOf,
    sizeLine,
    matches,
    photosOf: async (m) => photosOf(m, await conf()),
    queue: async (opts) => queue(await conf(), opts),
    move,
    upcoming: async (n) => upcoming(await conf(), n),
    async shuffle() {
      await db.query('UPDATE webshop.autopost_queue SET position = random() * 1000000 WHERE removed_at IS NULL');
    },
    async remove(keys) {
      if (keys.length) await db.query('UPDATE webshop.autopost_queue SET removed_at = $2 WHERE model_key = ANY($1)', [keys, now()]);
    },
    async setCaption(key, text) {
      await db.query('UPDATE webshop.autopost_queue SET caption = $2 WHERE model_key = $1', [key, String(text || '').slice(0, 2000)]);
    },
    // Опубликовать конкретный товар из очереди прямо сейчас
    async postKey(key) {
      const st = await conf();
      if (!token) return { ok: false, error: 'не задан токен бота' };
      if (!chatOf(st.channel)) return { ok: false, error: 'не указан канал' };
      const item = (await queue(st, { limit: 100000 })).find((x) => x.m.key === key);
      if (!item) return { ok: false, error: 'товара уже нет в очереди: продан или не подходит под фильтры' };
      return publish(item.m, st, { manual: true, own: item.caption });
    },
    tick,
    postedToday,
    // Следующий товар - прямо сейчас (кнопка в админке); в счёт дневного расписания не идёт. Нет новых - самый давно выложенный.
    async postNext() {
      const st = await conf();
      if (!token) return { ok: false, error: 'не задан токен бота' };
      if (!chatOf(st.channel)) return { ok: false, error: 'не указан канал' };
      const first = await queue(st, { limit: 1 });
      const [next] = first.length ? first : await queue(st, { limit: 1, anyAge: true });
      if (!next) return { ok: false, error: 'нет товаров для выкладки: под фильтры не подходит ни один товар в наличии с фото' };
      return publish(next.m, st, { manual: true, own: next.caption });
    },
    // Проверка: бот видит канал и может в нём публиковать
    async check(channel) {
      if (!token) return { ok: false, error: 'не задан токен бота' };
      const chat = chatOf(channel);
      if (!chat) return { ok: false, error: 'не указан канал' };
      try {
        const me = await call('getMe', {});
        const info = await call('getChat', { chat_id: chat });
        const member = await call('getChatMember', { chat_id: chat, user_id: me.id });
        const canPost = member.status === 'creator' || (member.status === 'administrator' && member.can_post_messages !== false);
        return canPost ? { ok: true, bot: me.username, title: info.title || chat }
          : { ok: false, bot: me.username, title: info.title || chat, error: `бот @${me.username} не администратор канала с правом публиковать сообщения` };
      } catch (e) {
        return { ok: false, error: `${scrub(e.message)} (проверьте имя канала и что бот добавлен в канал администратором)` };
      }
    },
    async recent(limit = 20) {
      const { rows } = await db.query('SELECT model_key, chat, message_id, ok, manual, error, posted_at FROM webshop.autopost_log ORDER BY id DESC LIMIT $1', [limit]);
      return rows;
    },
    start({ intervalMs = 60_000 } = {}) {
      if (!token || state.timer) return;
      state.timer = setInterval(() => { tick(); }, intervalMs);
      state.timer.unref();
    },
    stop() { if (state.timer) { clearInterval(state.timer); state.timer = null; } },
  };
}

module.exports = { createAutopost, slots, sizeLine, parseTimes, parseCharts, DEFAULT_CHARTS };
