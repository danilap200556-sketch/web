'use strict';
// Автовыкладка товаров в Telegram-канал. Пост собирается из того, что сейчас на сайте: главное фото, название-ссылка на карточку,
// цена (со скидкой - и зачёркнутая), размеры в наличии. Настройки - в админке «Автовыкладка» (settings.autopost).
//
// Что выкладывается: только видимые на сайте модели в наличии, с фото и ценой (и, если выбраны, только из нужных отделов).
// Порядок: сначала те, что ещё ни разу не выкладывались, новые первыми; потом выложенные давно (не раньше чем через repeatDays дней),
// самые давние первыми. Расписание: perDay постов в день, равномерно между from и to по времени магазина.
// Если сайт был выключен, пропущенные посты не выкладываются пачкой: не чаще одного поста в 10 минут.
const { rub } = require('./util');

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hm = (t) => { const m = /^(\d{1,2}):(\d{2})$/.exec(String(t || '')); return m && +m[1] < 24 && +m[2] < 60 ? +m[1] * 60 + +m[2] : null; };
const fmtHm = (min) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
const tag = (s) => String(s || '').replace(/[^\p{L}\p{N}]+/gu, '');
const MIN_GAP_MS = 10 * 60_000;

// Время публикаций за день (минуты от полуночи): perDay штук от from до to
function slots(st) {
  const n = Math.max(1, Math.min(24, Number(st.perDay) || 1));
  const a = hm(st.from) ?? 600;
  const b = Math.max(a, hm(st.to) ?? a);
  if (n === 1) return [a];
  return Array.from({ length: n }, (_, i) => Math.round(a + (i * (b - a)) / (n - 1)));
}

function createAutopost({ db, cfg, settings, catalog, media, fetchImpl = fetch, log = console, now = () => new Date() }) {
  const token = cfg.notify.autopostToken || cfg.notify.telegramToken || '';
  const api = cfg.notify.telegramApi;
  const tz = cfg.tz || 'Europe/Moscow';
  const ownToken = Boolean(cfg.notify.autopostToken);
  const state = { timer: null, running: false, lastTry: 0 };
  const scrub = (s) => (token ? String(s || '').split(token).join('***') : String(s || ''));
  const base = () => cfg.publicUrl || '';

  async function call(method, body, { form = false } = {}) {
    const res = await fetchImpl(`${api}/bot${token}/${method}`, form ? { method: 'POST', body } : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let j = null;
    try { j = await res.json(); } catch { j = null; }
    if (!res.ok || !j || !j.ok) throw new Error(scrub((j && j.description) || `Telegram ответил ${res.status}`));
    return j.result;
  }

  const conf = async () => ({ ...(await settings.get()).autopost });
  // «@kicksole» или «-100123...»; ссылка на канал «kicksole» тоже понимается
  const chatOf = (c) => {
    const t = String(c || '').trim().replace(/^https?:\/\/t\.me\//i, '').replace(/\/+$/, '');
    if (/^-?\d{5,}$/.test(t)) return t;
    return t ? `@${t.replace(/^@/, '')}` : '';
  };

  const linkOf = (m) => `${base()}/p/${m.slug}?utm_source=telegram&utm_medium=channel&utm_campaign=autopost`;

  // Текст поста (HTML Telegram): не длиннее 1024 знаков подписи к фото
  function caption(m, { isNew = false } = {}) {
    const lines = [`<b><a href="${esc(linkOf(m))}">${esc(m.fullName || m.title)}</a></b>`];
    if (isNew) lines.push('🆕 Новинка');
    lines.push(m.oldPrice > m.price ? `💰 <b>${esc(rub(m.price))}</b>  <s>${esc(rub(m.oldPrice))}</s>${m.discount ? ` −${m.discount}%` : ''}` : `💰 <b>${esc(rub(m.price))}</b>`);
    const sizes = m.sizes.filter((s) => s.qty > 0 && s.size).map((s) => s.label);
    if (sizes.length) lines.push(`📏 Размеры в наличии: ${esc(sizes.join(', '))}`);
    else lines.push('✅ В наличии');
    const tags = [m.brand && `#${tag(m.brand)}`, m.type && `#${tag(m.type)}`].filter((x) => x && x.length > 1);
    if (tags.length) lines.push(esc(tags.join(' ')));
    let text = lines.join('\n');
    if (text.length > 1024) text = text.slice(0, 1020) + '…';
    return text;
  }

  // Очередь: модели, которые можно выложить, в порядке выкладки. Возвращает [{ m, lastAt, isNew }].
  // anyAge - без ограничения «повторять не раньше чем через»: для ручной публикации, когда новых нет
  async function queue(st, { limit = 50, anyAge = false } = {}) {
    await catalog.ensure();
    const depts = Array.isArray(st.depts) ? st.depts.filter(Boolean) : [];
    const list = (catalog.models || []).filter((m) => m.inStock && m.photos.length && m.price > 0 && (!depts.length || depts.includes(m.dept)));
    const { rows } = await db.query('SELECT model_key, MAX(posted_at) AS at FROM webshop.autopost_log WHERE ok GROUP BY model_key');
    const last = new Map(rows.map((r) => [r.model_key, new Date(r.at).getTime()]));
    const repeatMs = anyAge ? 0 : Math.max(1, Number(st.repeatDays) || 30) * 86400_000;
    const newMs = Math.max(0, Number(st.newDays) || 0) * 86400_000;
    const t = now().getTime();
    const fresh = list.filter((m) => !last.has(m.key)).sort((a, b) => b.createdAt - a.createdAt);
    const again = list.filter((m) => last.has(m.key) && t - last.get(m.key) >= repeatMs).sort((a, b) => last.get(a.key) - last.get(b.key));
    return [...fresh, ...again].slice(0, limit).map((m) => ({ m, lastAt: last.get(m.key) || 0, isNew: !last.has(m.key) && newMs > 0 && m.createdAt > 0 && t - m.createdAt <= newMs }));
  }

  // Опубликовать одну модель. Фото: сначала ссылкой на фото сайта (Telegram скачает сам), не вышло - файлом.
  async function publish(item, st, { manual = false } = {}) {
    const chat = chatOf(st.channel);
    const { m } = item;
    const text = caption(m, item);
    const markup = st.button ? { inline_keyboard: [[{ text: String(st.button).slice(0, 40), url: linkOf(m) }]] } : undefined;
    let msg = null;
    let error = '';
    try {
      const photo = `${base()}/media/${m.cover < 0 ? `x/${-m.cover}` : `p/${m.cover}`}/1280.jpg`;
      try {
        if (!base()) throw new Error('нет PUBLIC_URL');
        msg = await call('sendPhoto', { chat_id: chat, photo, caption: text, parse_mode: 'HTML', ...(markup ? { reply_markup: markup } : {}) });
      } catch (e) {
        const raw = media ? await media.original(m.cover) : null;
        if (!raw) throw e;
        const fd = new FormData();
        fd.set('chat_id', chat);
        fd.set('caption', text);
        fd.set('parse_mode', 'HTML');
        if (markup) fd.set('reply_markup', JSON.stringify(markup));
        fd.set('photo', new Blob([raw], { type: 'image/jpeg' }), 'photo.jpg');
        msg = await call('sendPhoto', fd, { form: true });
      }
    } catch (e) {
      error = scrub(e.message).slice(0, 300);
    }
    await db.query('INSERT INTO webshop.autopost_log (model_key, chat, message_id, ok, manual, error, posted_at) VALUES ($1, $2, $3, $4, $5, $6, $7)',
      [m.key, chat, msg ? msg.message_id : null, !error, manual, error, now()]);
    if (error) log.warn(`[autopost] ${m.key}: ${error}`);
    return { ok: !error, error, messageId: msg ? msg.message_id : null, key: m.key };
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
      return await publish(next, st);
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
    chatOf,
    slots,
    fmtHm,
    caption,
    linkOf,
    queue: async (opts) => queue(await conf(), opts),
    tick,
    postedToday,
    // Следующий товар из очереди - прямо сейчас (кнопка в админке); в счёт дневного расписания не идёт
    async postNext() {
      const st = await conf();
      if (!token) return { ok: false, error: 'не задан токен бота' };
      if (!chatOf(st.channel)) return { ok: false, error: 'не указан канал' };
      const first = await queue(st, { limit: 1 });
      const [next] = first.length ? first : await queue(st, { limit: 1, anyAge: true });
      if (!next) return { ok: false, error: 'нет товаров для выкладки: на сайте нет видимых товаров в наличии с фото' };
      return publish(next, st, { manual: true });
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

module.exports = { createAutopost, slots };
