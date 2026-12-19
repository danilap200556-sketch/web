'use strict';
// Вызовы Telegram Bot API для публикации в каналы (автовыкладка и прайс электроники): тот же бот и тот же посредник.
// Токен: AUTOPOST_BOT_TOKEN, иначе бот сайта (TELEGRAM_BOT_TOKEN). Адрес: AUTOPOST_API_URL (посредник tg-relay.php на хостинге), иначе Telegram.
// Токен не попадает в тексты ошибок (scrub).
// token - свой бот для этого канала (ELECTRONICS_BOT_TOKEN у канала электроники), иначе общий
function createTg({ cfg, fetchImpl = fetch, token: own = '' }) {
  const token = own || cfg.notify.autopostToken || cfg.notify.telegramToken || '';
  const api = cfg.notify.autopostApi || cfg.notify.telegramApi;
  const viaRelay = Boolean(cfg.notify.autopostApi);
  const ownToken = own ? 'electronics' : Boolean(cfg.notify.autopostToken);
  const scrub = (s) => (token ? String(s || '').split(token).join('***') : String(s || ''));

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
    if (!res.ok || !j || !j.ok) {
      const err = new Error(scrub((j && j.description) || `${viaRelay ? 'Посредник' : 'Telegram'} ответил ${res.status}${viaRelay && res.status === 403 ? ': неверный секрет или бот в адресе посредника' : ''}`));
      err.retryAfter = j && j.parameters && Number(j.parameters.retry_after) > 0 ? Number(j.parameters.retry_after) : 0;
      throw err;
    }
    return j.result;
  }

  // «@kicksole», «-100123...» или ссылка https://t.me/kicksole
  const chatOf = (c) => {
    const t = String(c || '').trim().replace(/^https?:\/\/t\.me\//i, '').replace(/\/+$/, '');
    if (/^-?\d{5,}$/.test(t)) return t;
    return t ? `@${t.replace(/^@/, '')}` : '';
  };

  // Проверка: бот видит канал и может в нём публиковать
  async function check(channel) {
    if (!token) return { ok: false, error: 'не задан токен бота' };
    const chat = chatOf(channel);
    if (!chat) return { ok: false, error: 'не указан канал' };
    try {
      const me = await call('getMe', {});
      const info = await call('getChat', { chat_id: chat });
      const member = await call('getChatMember', { chat_id: chat, user_id: me.id });
      const canPost = member.status === 'creator' || (member.status === 'administrator' && member.can_post_messages !== false);
      return canPost ? { ok: true, bot: me.username, title: info.title || chat, member }
        : { ok: false, bot: me.username, title: info.title || chat, error: `бот @${me.username} не администратор канала с правом публиковать сообщения` };
    } catch (e) {
      return { ok: false, error: `${scrub(e.message)} (проверьте имя канала и что бот добавлен в канал администратором)` };
    }
  }

  return { token, api, viaRelay, ownToken, scrub, call, chatOf, check };
}

module.exports = { createTg };
