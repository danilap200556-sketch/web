'use strict';
// История цен электроники и подписки покупателей «Сообщить, когда подешевеет» / «Сообщить о поступлении».
//
// После каждой сборки каталога (раз в 30 секунд) сравниваем показанные на сайте цену и наличие с прошлыми: изменилось - строка
// в webshop.price_log. Из неё карточка берёт «Цена снизилась: было …». Цена - та, что видит покупатель (с наценкой и склейкой
// поставщиков), поэтому у склеенного товара история общая: ключ - самый старый из склеенных товаров (поставщик сменился - история та же).
//
// Подписки (webshop.watches) проверяются тут же: товар подешевел (дешевле цены на момент подписки) или появился в наличии -
// письмо или сообщение в Telegram (если покупатель вошёл через Telegram), один раз; не получилось - повтор через 10 минут, до 5 раз.

const { rub } = require('./util');

const DROP_DAYS = 30;       // «Цена снизилась» показываем, если снижение было не раньше чем 30 дней назад
const MAX_ATTEMPTS = 5;

function createPriceWatch({ db, cfg, catalog, mail, bot, log = console }) {
  const siteUrl = (cfg && cfg.publicUrl) || '';
  const state = { last: null, running: null, again: false, stopped: false, byKey: new Map(), sent: 0 };

  // Ключ истории: у склеенного товара - самый старый товар группы (по номеру у поставщика), иначе свой
  function historyKey(m) {
    if (!m.mergedFrom || !m.mergedFrom.length) return m.key;
    let best = m.key; let bestId = m.ext ? m.ext.id : Infinity;
    for (const o of m.mergedFrom) {
      const x = catalog.byKey && catalog.byKey.get(o.key);
      const id = x && x.ext ? x.ext.id : Infinity;
      if (id < bestId) { bestId = id; best = o.key; }
    }
    return best;
  }

  async function loadLast() {
    const { rows } = await db.query(`SELECT DISTINCT ON (model_key) model_key, price::float8 AS price, in_stock
                                       FROM webshop.price_log ORDER BY model_key, at DESC, id DESC`);
    state.last = new Map(rows.map((r) => [r.model_key, { price: r.price, inStock: r.in_stock }]));
  }

  // Записать изменения цен и наличия
  async function record() {
    if (!state.last) await loadLast();
    const byKey = new Map();
    const changed = [];
    for (const m of catalog.models || []) {
      if (m.dept !== 'electronics' || !m.price) continue;
      const k = historyKey(m);
      byKey.set(k, m);
      const was = state.last.get(k);
      const now = { price: Math.round(m.price * 100) / 100, inStock: Boolean(m.inStock) };
      if (!was || was.price !== now.price || was.inStock !== now.inStock) changed.push([k, now]);
    }
    state.byKey = byKey;
    for (let i = 0; i < changed.length; i += 1000) {
      const part = changed.slice(i, i + 1000);
      await db.query(`INSERT INTO webshop.price_log (model_key, price, in_stock)
                      SELECT * FROM unnest($1::text[], $2::numeric[], $3::boolean[])`,
      [part.map((c) => c[0]), part.map((c) => c[1].price), part.map((c) => c[1].inStock)]);
      for (const [k, v] of part) state.last.set(k, v);
    }
    return changed.length;
  }

  const textOf = (w, m) => {
    const url = siteUrl ? `${siteUrl}/p/${m.slug}` : `/p/${m.slug}`;
    const head = w.kind === 'price'
      ? `Подешевело: ${m.title}\n${rub(m.price)} (было ${rub(Number(w.price))})`
      : `Снова в наличии: ${m.title}\n${rub(m.price)}`;
    return { head, url, unsub: siteUrl ? `${siteUrl}/watch/off?t=${w.token}` : '' };
  };

  async function send(w, m) {
    const t = textOf(w, m);
    if (w.telegram_id && bot && bot.sendToCustomer) {
      const r = await bot.sendToCustomer(w.telegram_id, `${t.head}\n\n${t.url}`);
      if (r && r.ok) return '';
      if (!w.email) return (r && r.blocked) ? 'покупатель заблокировал бота' : 'Telegram не принял сообщение';
    }
    if (w.email && mail && mail.enabled()) {
      try {
        await mail.send({ to: w.email, subject: w.kind === 'price' ? `Подешевело: ${m.title}` : `Снова в наличии: ${m.title}`,
          text: `${t.head}\n\nКупить: ${t.url}\n\nВы подписались на это уведомление на нашем сайте. Оно приходит один раз.${t.unsub ? `\nОтписаться: ${t.unsub}` : ''}` });
        return '';
      } catch (e) { return e.message; }
    }
    return 'некуда отправить (почта не настроена)';
  }

  // Подписки, условие которых выполнено: подешевело или появилось в наличии
  async function notifyDue() {
    const { rows } = await db.query(`SELECT * FROM webshop.watches WHERE notified_at IS NULL AND attempts < $1 AND next_at <= NOW() ORDER BY id LIMIT 500`, [MAX_ATTEMPTS]);
    let sent = 0;
    for (const w of rows) {
      if (state.stopped) break;
      const m = state.byKey.get(w.model_key);
      if (!m || !m.inStock) continue;
      if (w.kind === 'price' && !(m.price < Number(w.price))) continue;
      const error = await send(w, m);
      if (!error) {
        await db.query("UPDATE webshop.watches SET notified_at = NOW(), error = '' WHERE id = $1", [w.id]);
        sent++;
      } else {
        await db.query("UPDATE webshop.watches SET attempts = attempts + 1, error = $2, next_at = NOW() + INTERVAL '10 minutes' WHERE id = $1", [w.id, String(error).slice(0, 300)]);
        log.warn(`[pricewatch] подписка ${w.id}: не отправлено: ${error}`);
      }
    }
    state.sent += sent;
    return sent;
  }

  // Пока идёт проход, новый вызов не запускает второй, а просит повторить и ждёт его окончания
  function run() {
    if (state.stopped) return Promise.resolve();
    if (state.running) { state.again = true; return state.running; }
    state.running = (async () => {
      try {
        do {
          state.again = false;
          await record();
          await notifyDue();
        } while (state.again && !state.stopped);
      } catch (e) {
        if (!state.stopped) log.warn(`[pricewatch] ${e.message}`);
      } finally { state.running = null; }
    })();
    return state.running;
  }

  function start() {
    state.stopped = false;
    if (catalog.afterLoad && !catalog.afterLoad.includes(run)) catalog.afterLoad.push(run);
  }
  function stop() {
    state.stopped = true;
    if (catalog.afterLoad) catalog.afterLoad = catalog.afterLoad.filter((f) => f !== run);
  }

  // Для карточки: { from, at } - цена снизилась (была from), или null
  async function drop(m) {
    if (!m || m.dept !== 'electronics') return null;
    const { rows } = await db.query(`SELECT price::float8 AS price, in_stock, at FROM webshop.price_log WHERE model_key = $1 ORDER BY at DESC, id DESC LIMIT 30`, [historyKey(m)]);
    if (!rows.length || rows[0].price !== Math.round(m.price * 100) / 100) return null;
    const since = Date.now() - DROP_DAYS * 86400_000;
    // Когда установилась нынешняя цена, и какой она была до этого (пока товар был в наличии)
    let i = 0;
    while (i + 1 < rows.length && rows[i + 1].price === rows[0].price) i++;
    const prev = rows.slice(i + 1).find((r) => r.in_stock);
    if (!prev || prev.price <= rows[0].price || new Date(rows[i].at).getTime() < since) return null;
    return { from: prev.price, at: rows[i].at };
  }

  // Подписаться. who: { email, telegramId, customerId }. Возвращает { ok, error }
  async function subscribe({ kind, m, email = '', telegramId = null, customerId = null, token }) {
    if (!['price', 'stock'].includes(kind) || !m) return { ok: false, error: 'Нет такого товара' };
    const mailTo = String(email || '').trim().toLowerCase().slice(0, 200);
    if (mailTo && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(mailTo)) return { ok: false, error: 'Проверьте адрес почты' };
    if (!mailTo && !telegramId) return { ok: false, error: 'Укажите почту' };
    if (mailTo && !telegramId && !(mail && mail.enabled())) return { ok: false, error: 'Письма пока не отправляются: войдите через Telegram, чтобы получить уведомление там' };
    const key = historyKey(m);
    const dup = await db.query(`SELECT id FROM webshop.watches WHERE kind = $1 AND model_key = $2 AND notified_at IS NULL
                                 AND ((email <> '' AND email = $3) OR (telegram_id IS NOT NULL AND telegram_id = $4)) LIMIT 1`, [kind, key, mailTo, telegramId]);
    if (dup.rows.length) return { ok: true, already: true };
    await db.query(`INSERT INTO webshop.watches (kind, model_key, title, slug, price, email, telegram_id, customer_id, token)
                    VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [kind, key, m.title, m.slug, m.price, mailTo, telegramId, customerId, token]);
    return { ok: true };
  }

  async function unsubscribe(token) {
    const r = await db.query('DELETE FROM webshop.watches WHERE token = $1 RETURNING title', [String(token || '').slice(0, 80)]);
    return r.rows[0] ? r.rows[0].title : null;
  }

  async function stats() {
    const { rows } = await db.query(`SELECT COUNT(*) FILTER (WHERE notified_at IS NULL AND kind = 'price')::int AS price,
        COUNT(*) FILTER (WHERE notified_at IS NULL AND kind = 'stock')::int AS stock,
        COUNT(*) FILTER (WHERE notified_at > NOW() - INTERVAL '7 days')::int AS sent_week,
        COUNT(*) FILTER (WHERE notified_at IS NULL AND attempts >= $1)::int AS failed
        FROM webshop.watches`, [MAX_ATTEMPTS]);
    return rows[0];
  }

  return { start, stop, run, record, notifyDue, drop, subscribe, unsubscribe, stats, historyKey };
}

module.exports = { createPriceWatch };
