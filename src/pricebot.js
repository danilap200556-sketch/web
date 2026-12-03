'use strict';
// Прайс электроники в отдельном Telegram-канале (например, KICKSOLE ELECTRONICS).
// В канале - большие посты с ценами по разделам («📱 Смартфоны Apple», «🎧 Наушники Samsung»...) и закреплённый пост «Прайс-лист»
// с кнопками: кнопка открывает пост своего раздела. Цены - с сайта (с наценкой и ручными ценами), название - ссылка на товар.
// Каждый день в заданное время (settings.pricebot.times, по времени магазина) бот правит уже опубликованные посты под текущие цены:
// новые посты не появляются, пока не появится новый раздел; опустевший раздел удаляется из канала и из кнопок.
// Публикует тот же бот, что и автовыкладка (src/tgapi.js), тоже через посредника, если он задан.
const crypto = require('node:crypto');
const { createTg } = require('./tgapi');
const { parseTimes } = require('./autopost');
const { TYPE_NAMES } = require('./ext');
const { rub } = require('./util');

const INDEX = '__index__';           // строка закреплённого поста-оглавления в webshop.pricebot_posts
const MAX_TEXT = 3800;               // видимых символов в посте (предел Telegram - 4096)
const MAX_LINES = 80;                // строк товаров в посте: у каждой ссылка, а ссылок в одном сообщении Telegram учитывает ограниченно
const MIN_GAP_MS = 10 * 60 * 1000;   // после ошибки по расписанию - новая попытка не раньше чем через 10 минут
const EMOJI = {
  Смартфоны: '📱', Планшеты: '📲', 'Компьютеры и ноутбуки': '💻', 'Часы и браслеты': '⌚', Наушники: '🎧', 'Колонки и звук': '🔊',
  'Камеры и дроны': '📷', 'Техника для дома': '🏠', 'Телевизоры и мониторы': '🖥', 'Игровые приставки': '🎮', 'VR-очки': '🥽', Аксессуары: '🔌',
};
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// Сколько символов увидит Telegram (без тегов и сущностей)
const visible = (h) => String(h).replace(/<[^>]+>/g, '').replace(/&(amp|lt|gt|quot);/g, '_').length;
const hash = (s) => crypto.createHash('sha1').update(s).digest('hex');
const typeRank = (t) => { const i = TYPE_NAMES.indexOf(t); return i < 0 ? TYPE_NAMES.length : i; };

// Название в прайсе: без типа впереди («Смартфон Apple iPhone 17» → «Apple iPhone 17»), в разделе бренда - и без бренда
function itemName(m, withBrand) {
  let t = String(m.title || m.fullName || m.model || '').replace(/\s+/g, ' ').trim();
  t = t.replace(/^(?:[а-яё-]+\s+)+(?=[A-Za-z0-9])/i, '') || t;
  const b = String(m.brand || '');
  if (!withBrand && b && t.toLowerCase().startsWith(`${b.toLowerCase()} `)) t = t.slice(b.length + 1);
  return t;
}

// Разделы прайса: [{ key, title, items: [m] }] по порядку типов; внутри типа - бренды с minGroup и больше товаров отдельно, остальные вместе
function groupsOf(models, st) {
  const lower = (a) => (a || []).map((x) => String(x).toLowerCase());
  const types = lower(st.types);
  const brands = lower(st.brands);
  const pool = models.filter((m) => m.dept === 'electronics' && !m.hidden && m.price > 0 && (!st.onlyInStock || m.inStock)
    && (!types.length || types.includes(String(m.type).toLowerCase())) && (!brands.length || brands.includes(String(m.brand).toLowerCase())));
  const byType = new Map();
  for (const m of pool) { const t = m.type || 'Другая электроника'; if (!byType.has(t)) byType.set(t, []); byType.get(t).push(m); }
  const out = [];
  const sortItems = (list, withBrand) => list.map((m) => ({ m, name: itemName(m, withBrand) }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ru', { numeric: true }) || a.m.price - b.m.price);
  for (const t of [...byType.keys()].sort((a, b) => typeRank(a) - typeRank(b) || a.localeCompare(b, 'ru'))) {
    const list = byType.get(t);
    const emoji = EMOJI[t] || '📦';
    if (st.groupBy === 'type') { out.push({ key: t, title: `${emoji} ${t}`, items: sortItems(list, true) }); continue; }
    const byBrand = new Map();
    for (const m of list) { const b = m.brand || ''; if (!byBrand.has(b)) byBrand.set(b, []); byBrand.get(b).push(m); }
    const min = Math.max(1, Number(st.minGroup) || 1);
    const big = [...byBrand].filter(([b, l]) => b && l.length >= min).sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0]));
    const rest = [...byBrand].filter(([b, l]) => !(b && l.length >= min)).flatMap(([, l]) => l);
    for (const [b, l] of big) out.push({ key: `${t}|${b}`, title: `${emoji} ${t} ${b}`, items: sortItems(l, false) });
    if (rest.length) out.push({ key: `${t}|*`, title: big.length ? `${emoji} ${t}: другие бренды` : `${emoji} ${t}`, items: sortItems(rest, true) });
  }
  return out;
}

function createPricebot({ db, cfg, settings, catalog, fetchImpl = fetch, log = console, now = () => new Date(), gapMs = 3100, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) }) {
  const tg = createTg({ cfg, fetchImpl });
  const { token, scrub, chatOf } = tg;
  const tz = cfg.tz || 'Europe/Moscow';
  const state = { timer: null, running: null, lastTry: 0 };

  const conf = async () => ({ ...settings.defaults.pricebot, ...((await settings.get()).pricebot || {}) });
  const dateStr = (d) => new Intl.DateTimeFormat('ru-RU', { timeZone: tz, day: '2-digit', month: '2-digit', year: 'numeric' }).format(d);
  function local(d) {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(d).map((x) => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
  }
  const linkOf = (m) => (cfg.publicUrl ? `${cfg.publicUrl}/p/${m.slug}?utm_source=telegram&utm_medium=channel&utm_campaign=pricelist` : '');

  // Тексты постов раздела: первый - с заголовком и датой, следующие - «(продолжение)»; подпись - в последнем
  function partsOf(g, st, date) {
    const head = (i) => (i ? `<b>${esc(g.title)} (продолжение)</b>\n\n` : `<b>${esc(g.title)}</b>\n<i>Цены на ${date}</i>\n\n`);
    const foot = st.footer ? `\n\n${esc(st.footer)}` : '';
    const lines = g.items.map(({ m, name }) => {
      const url = st.links ? linkOf(m) : '';
      return `▫️ ${url ? `<a href="${esc(url)}">${esc(name)}</a>` : esc(name)} - <b>${esc(rub(m.price))}</b>${!st.onlyInStock && !m.inStock ? ' <i>(нет в наличии)</i>' : ''}`;
    });
    const parts = [];
    let cur = [];
    const text = (i, list, last) => head(i) + list.join('\n') + (last ? foot : '');
    for (const l of lines) {
      if (cur.length && (cur.length >= MAX_LINES || visible(text(parts.length, [...cur, l], true)) > MAX_TEXT)) { parts.push(cur); cur = []; }
      cur.push(l);
    }
    if (cur.length) parts.push(cur);
    return parts.map((list, i) => text(i, list, i === parts.length - 1));
  }

  // Пост-оглавление: текст из админки (первая строка - жирным, {дата} - дата обновления) и кнопки разделов
  function indexText(st, date) {
    const lines = String(st.indexText || '').replace(/\{дата\}/g, date).split('\n');
    return lines.map((l, i) => (i === 0 && l.trim() ? `<b>${esc(l)}</b>` : esc(l))).join('\n');
  }
  const keyboard = (buttons) => {
    const rows = [];
    const two = buttons.length > 12;   // много разделов - по две кнопки в ряд
    for (let i = 0; i < buttons.length; i += two ? 2 : 1) rows.push(buttons.slice(i, i + (two ? 2 : 1)));
    return { inline_keyboard: rows };
  };

  // Что сейчас ушло бы в канал (для предпросмотра в админке)
  async function preview() {
    const st = await conf();
    await catalog.ensure();
    const date = dateStr(now());
    const groups = groupsOf(catalog.models || [], st).map((g) => ({ ...g, parts: partsOf(g, st, date) }));
    return { st, groups, index: indexText(st, date) };
  }

  // Вызов с паузой между записями в канал и повтором при «Too Many Requests» (Telegram просит подождать)
  async function write(method, body) {
    for (let attempt = 0; ; attempt++) {
      try {
        const r = await tg.call(method, body);
        if (gapMs) await sleep(gapMs);
        return r;
      } catch (e) {
        if (e.retryAfter && attempt < 3) { await sleep(Math.min(e.retryAfter, 60) * 1000 + 500); continue; }
        throw e;
      }
    }
  }
  const quiet = async (method, body) => { try { await write(method, body); return true; } catch { return false; } };

  // Сверить канал с сайтом: поправить изменившиеся посты, добавить новые разделы, удалить опустевшие, обновить оглавление.
  // fresh: удалить все прежние посты и выложить прайс заново (оглавление окажется последним постом канала).
  async function sync({ manual = false, fresh = false } = {}) {
    const st = await conf();
    const chat = chatOf(st.channel);
    const done = async (ok, summary) => {
      await db.query('INSERT INTO webshop.pricebot_log (at, ok, manual, summary) VALUES ($1, $2, $3, $4)', [now(), ok, manual, String(summary).slice(0, 1000)]);
      if (!ok) log.warn(`[pricebot] ${summary}`);
      return { ok, summary, error: ok ? '' : summary };
    };
    if (!token) return { ok: false, error: 'не задан токен бота' };
    if (!chat) return { ok: false, error: 'не указан канал' };
    const stats = { sent: 0, edited: 0, same: 0, removed: 0 };
    try {
      const info = await tg.call('getChat', { chat_id: chat });
      const linkBase = info.username ? `https://t.me/${info.username}/` : `https://t.me/c/${String(info.id).replace(/^-100/, '')}/`;
      // Канал сменили - прежние записи не трогаем в Telegram, просто забываем
      await db.query('DELETE FROM webshop.pricebot_posts WHERE chat <> $1', [chat]);
      const { rows } = await db.query('SELECT group_key, part, message_id, hash FROM webshop.pricebot_posts WHERE chat = $1 ORDER BY group_key, part', [chat]);
      const have = new Map();
      for (const r of rows) { if (!have.has(r.group_key)) have.set(r.group_key, []); have.get(r.group_key).push(r); }
      const drop = async (r) => {
        if (!(await quiet('deleteMessage', { chat_id: chat, message_id: Number(r.message_id) }))) await quiet('editMessageText', { chat_id: chat, message_id: Number(r.message_id), text: '—' });
        await db.query('DELETE FROM webshop.pricebot_posts WHERE chat = $1 AND group_key = $2 AND part = $3', [chat, r.group_key, r.part]);
        stats.removed++;
      };
      if (fresh) { for (const list of have.values()) for (const r of list) await drop(r); have.clear(); }

      await catalog.ensure();
      const date = dateStr(now());
      const groups = groupsOf(catalog.models || [], st);
      const save = (key, part, id, h) => db.query(`INSERT INTO webshop.pricebot_posts (chat, group_key, part, message_id, hash, updated_at) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (chat, group_key, part) DO UPDATE SET message_id = EXCLUDED.message_id, hash = EXCLUDED.hash, updated_at = EXCLUDED.updated_at`, [chat, key, part, id, h, now()]);
      // Опубликовать или поправить один пост; удалённый из канала вручную - выложить заново
      const put = async (key, part, old, text, markup) => {
        const h = hash(text + JSON.stringify(markup || null));
        const body = { chat_id: chat, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true }, ...(markup ? { reply_markup: markup } : {}) };
        if (old && old.hash === h) { stats.same++; return Number(old.message_id); }
        if (old) {
          try {
            await write('editMessageText', { ...body, message_id: Number(old.message_id) });
            await save(key, part, old.message_id, h); stats.edited++; return Number(old.message_id);
          } catch (e) {
            if (/not modified/i.test(e.message)) { await save(key, part, old.message_id, h); stats.same++; return Number(old.message_id); }
            if (!/not found|can't be edited|MESSAGE_ID_INVALID/i.test(e.message)) throw e;
          }
        }
        const sent = await write('sendMessage', body);
        await save(key, part, sent.message_id, h); stats.sent++;
        return sent.message_id;
      };

      const buttons = [];
      for (const g of groups) {
        const parts = partsOf(g, st, date);
        const old = have.get(g.key) || [];
        let first = null;
        for (let i = 0; i < parts.length; i++) {
          const id = await put(g.key, i, old.find((r) => r.part === i), parts[i]);
          if (i === 0) first = id;
        }
        for (const r of old.filter((x) => x.part >= parts.length)) await drop(r);
        have.delete(g.key);
        buttons.push({ text: g.title, url: `${linkBase}${first}` });
      }
      const oldIndex = (have.get(INDEX) || [])[0];
      have.delete(INDEX);
      for (const list of have.values()) for (const r of list) await drop(r);   // разделы, в которых не осталось товаров

      const wasIndex = oldIndex && Number(oldIndex.message_id);
      const indexId = await put(INDEX, 0, oldIndex, indexText(st, date), keyboard(buttons));
      if (st.pin && indexId !== wasIndex) await quiet('pinChatMessage', { chat_id: chat, message_id: indexId, disable_notification: true });
      const n = groups.reduce((a, g) => a + g.items.length, 0);
      return done(true, `разделов: ${groups.length}, товаров: ${n}; новых постов: ${stats.sent}, исправлено: ${stats.edited}, без изменений: ${stats.same}, удалено: ${stats.removed}`);
    } catch (e) {
      return done(false, scrub(e.message));
    }
  }

  // Один запуск за раз: повторное нажатие ждёт уже идущее обновление
  function run(opts) {
    if (state.running) return state.running;
    state.running = sync(opts).finally(() => { state.running = null; });
    return state.running;
  }

  async function lastAuto() {
    const { rows } = await db.query('SELECT at FROM webshop.pricebot_log WHERE ok AND NOT manual ORDER BY id DESC LIMIT 1');
    return rows[0] ? rows[0].at : null;
  }

  // Раз в минуту: наступило ли время обновления, а сегодня после него ещё не обновляли
  async function tick() {
    if (state.running || !token) return null;
    try {
      const st = await conf();
      if (!st.enabled || !chatOf(st.channel)) return null;
      const t = now();
      if (t.getTime() - state.lastTry < MIN_GAP_MS) return null;
      const { day, min } = local(t);
      const slot = parseTimes((st.times || []).join(' ')).times.map((x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3))).filter((x) => x <= min).pop();
      if (slot === undefined) return null;
      const last = await lastAuto();
      if (last) { const l = local(new Date(last)); if (l.day === day && l.min >= slot) return null; }
      state.lastTry = t.getTime();
      return await run({ manual: false });
    } catch (e) {
      log.warn(`[pricebot] ${scrub(e.message)}`);
      return null;
    }
  }

  return {
    enabled: () => Boolean(token),
    ownToken: tg.ownToken,
    viaRelay: tg.viaRelay,
    conf,
    chatOf,
    check: tg.check,
    preview,
    run,
    busy: () => Boolean(state.running),
    tick,
    async recent(limit = 15) {
      const { rows } = await db.query('SELECT at, ok, manual, summary FROM webshop.pricebot_log ORDER BY id DESC LIMIT $1', [limit]);
      return rows;
    },
    // Ссылка на пост-оглавление (для админки): только у публичного канала
    async indexLink() {
      const st = await conf();
      const chat = chatOf(st.channel);
      const { rows } = await db.query('SELECT message_id FROM webshop.pricebot_posts WHERE chat = $1 AND group_key = $2', [chat, INDEX]);
      return rows[0] && /^@/.test(chat) ? `https://t.me/${chat.slice(1)}/${rows[0].message_id}` : '';
    },
    start({ intervalMs = 60_000 } = {}) {
      if (!token || state.timer) return;
      state.timer = setInterval(() => { tick(); }, intervalMs);
      state.timer.unref();
    },
    stop() { if (state.timer) { clearInterval(state.timer); state.timer = null; } },
  };
}

module.exports = { createPricebot, groupsOf, itemName };
