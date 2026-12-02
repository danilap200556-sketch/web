'use strict';
// Автовыкладка в Telegram-канал: выбор товаров, текст поста, расписание, раздел админки.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startShop, adminLogin, addAdmin, addProduct, addSitePrice } = require('./helpers');
const { createAutopost, slots } = require('../src/autopost');

// Поддельный Telegram: запоминает вызовы; getChatMember отвечает «администратор»
async function fakeTg() {
  const calls = [];
  const mode = { member: 'administrator', fail: false };
  const server = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      let body = {};
      try { body = JSON.parse(raw); } catch { body = { multipart: true }; }
      const method = req.url.split('/').pop();
      calls.push({ method, body });
      const json = (obj, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (mode.fail) return json({ ok: false, description: 'Bad Request: chat not found' }, 400);
      if (method === 'getMe') return json({ ok: true, result: { id: 77, username: 'ks_post_bot' } });
      if (method === 'getChat') return json({ ok: true, result: { id: -100123, title: 'KICKSOLE' } });
      if (method === 'getChatMember') return json({ ok: true, result: { status: mode.member, can_post_messages: true } });
      json({ ok: true, result: { message_id: 500 + calls.length } });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { calls, mode, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test('расписание: постов в день равномерно между первым и последним временем', () => {
  assert.deepEqual(slots({ perDay: 5, from: '10:00', to: '21:00' }), [600, 765, 930, 1095, 1260]);
  assert.deepEqual(slots({ perDay: 1, from: '12:30', to: '21:00' }), [750]);
  assert.deepEqual(slots({ perDay: 3, from: '09:00', to: '09:00' }), [540, 540, 540]);
});

test.describe('автовыкладка', () => {
  let shop, tg, owner, editor, manager;
  const at = (iso) => () => new Date(iso);
  const make = (now) => createAutopost({ ...shop.services, now, log: { warn() {} } });
  const posts = () => tg.calls.filter((c) => c.method === 'sendPhoto');
  const setConf = (o) => shop.services.settings.set({ autopost: { enabled: true, channel: '@kstest', perDay: 2, from: '10:00', to: '12:00', depts: [], repeatDays: 30, newDays: 14, button: 'Купить на сайте', ...o } });

  test.before(async () => {
    tg = await fakeTg();
    shop = await startShop('autopost', { TELEGRAM_BOT_TOKEN: '123456:TEST-token-abcdefghijklmnopqrstuvwxyz0123', TELEGRAM_API_URL: tg.url, PUBLIC_URL: 'https://shop.test' });
    await addProduct(shop.db, { sku: 'AP-1_41', name: 'Кроссовки Nike Air Max 90', price: 12990, qty: 2, created: '2026-11-01' });
    await addProduct(shop.db, { sku: 'AP-1_42', name: 'Кроссовки Nike Air Max 90', price: 12990, qty: 0, photo: false, created: '2026-11-01' });
    await addProduct(shop.db, { sku: 'AP-2_M', name: 'Худи Stone Island', price: 25000, qty: 1, created: '2026-11-20' });
    await addProduct(shop.db, { sku: 'AP-3_40', name: 'Кеды Vans Old Skool', price: 7990, qty: 0, created: '2026-11-25' });
    await addProduct(shop.db, { sku: 'AP-4_40', name: 'Кеды Converse Chuck 70', price: 8990, qty: 3, photo: false, created: '2026-11-26' });
    await addSitePrice(shop.db, 'AP-1', { price: 15990, sale: 12990 });
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    await addAdmin(shop.db, 'eda', 'editor'); await addAdmin(shop.db, 'mga', 'manager');
    editor = await adminLogin(shop.base, 'eda', 'pass-12345'); manager = await adminLogin(shop.base, 'mga', 'pass-12345');
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); await tg.close(); });

  test('очередь: только в наличии, с фото и ценой; новые первыми', async () => {
    await setConf({});
    const q = await make(at('2026-12-02T08:00:00Z')).queue();
    assert.deepEqual(q.map((x) => x.m.key), ['AP-2', 'AP-1'], 'нет в наличии и без фото не выкладываются; новее - раньше');
    assert.equal(q[0].isNew, true);
    await setConf({ depts: ['clothes'] });
    assert.deepEqual((await make(at('2026-12-02T08:00:00Z')).queue()).map((x) => x.m.key), ['AP-2'], 'только выбранные отделы');
  });

  test('пост: название - ссылка на товар, цена со скидкой, размеры в наличии, кнопка', async () => {
    await setConf({});
    const ap = make(at('2026-12-02T08:00:00Z'));
    const [, nike] = await ap.queue();
    const text = ap.caption(nike.m, nike);
    assert.match(text, /^<b><a href="https:\/\/shop\.test\/p\/[^"?]+\?utm_source=telegram&amp;utm_medium=channel&amp;utm_campaign=autopost">Кроссовки Nike Air Max 90<\/a><\/b>/);
    assert.match(text, /💰 <b>12\s990\s₽<\/b>\s+<s>15\s990\s₽<\/s> −19%/);
    assert.match(text, /📏 Размеры в наличии: 41$/m, 'размера 42 нет в наличии');
    assert.match(text, /#Nike/);
  });

  test('расписание: пост приходит, когда наступило время; не чаще раза в 10 минут; не больше постов в день, чем задано', async () => {
    await setConf({});
    assert.equal(await make(at('2026-12-02T06:59:00Z')).tick(), null, 'до 10:00 по Москве - рано');
    const r1 = await make(at('2026-12-02T07:05:00Z')).tick();
    assert.equal(r1.ok, true);
    assert.equal(r1.key, 'AP-2');
    const p = posts().at(-1).body;
    assert.equal(p.chat_id, '@kstest');
    assert.equal(p.parse_mode, 'HTML');
    assert.match(p.photo, /^https:\/\/shop\.test\/media\/p\/\d+\/1280\.jpg$/);
    assert.equal(p.reply_markup.inline_keyboard[0][0].text, 'Купить на сайте');
    assert.match(p.reply_markup.inline_keyboard[0][0].url, /^https:\/\/shop\.test\/p\//);
    assert.equal(await make(at('2026-12-02T08:30:00Z')).tick(), null, 'второе время (12:00 по Москве) ещё не наступило');
    const late = make(at('2026-12-02T09:05:00Z'));
    const r3 = await late.tick();
    assert.equal(r3.key, 'AP-1', 'в 12:05 - следующий');
    await shop.db.query("DELETE FROM webshop.autopost_log WHERE model_key = 'AP-1'");
    assert.equal(await late.tick(), null, 'тот же процесс: не чаще одного поста в 10 минут, даже если пост «недовыложен»');
    assert.equal((await make(at('2026-12-02T15:00:00Z')).tick()).key, 'AP-1', 'после перезапуска недостающий пост дня выкладывается');
    assert.equal(await make(at('2026-12-02T15:30:00Z')).tick(), null, 'два поста за день уже есть');
    assert.equal(await make(at('2026-12-03T09:30:00Z')).tick(), null, 'на следующий день выложено всё, повтор не раньше чем через 30 дней');
    const back = await make(at('2027-01-05T07:30:00Z')).queue();
    assert.deepEqual(back.map((x) => x.m.key), ['AP-2', 'AP-1'], 'через 30 дней - снова, давно выложенные первыми');
  });

  test('выключено или без канала - ничего не выкладывается', async () => {
    const n = posts().length;
    await setConf({ enabled: false });
    assert.equal(await make(at('2027-01-05T09:30:00Z')).tick(), null);
    await setConf({ channel: '' });
    assert.equal(await make(at('2027-01-05T09:30:00Z')).tick(), null);
    assert.equal(posts().length, n);
  });

  test('админка: доступ, настройки, проверка канала, ручная публикация', async () => {
    assert.equal((await manager.c.get('/admin/autopost')).status, 403);
    assert.equal((await editor.c.get('/admin/autopost')).status, 200);
    let r = await owner.c.post('/admin/autopost', { _csrf: owner.csrf, enabled: 'on', channel: 'https://t.me/kstest', perDay: '5', from: '10:00', to: '21:00', repeatDays: '30', newDays: '14', button: 'Купить' });
    assert.equal(r.status, 302);
    const st = (await shop.services.settings.get()).autopost;
    assert.equal(st.enabled, true);
    assert.equal(st.perDay, 5);
    assert.equal(st.channel, 'https://t.me/kstest');
    const page = (await owner.c.get('/admin/autopost')).text;
    assert.match(page, /10:00, 12:45, 15:30, 18:15, 21:00/);
    assert.match(page, /Следующие в очереди/);
    r = await owner.c.post('/admin/autopost', { _csrf: owner.csrf, perDay: '50', from: '10:00', to: '21:00', repeatDays: '30', newDays: '14', channel: '@kstest' });
    assert.equal((await shop.services.settings.get()).autopost.perDay, 5, 'неверное число не сохраняется');

    await owner.c.post('/admin/autopost/check', { _csrf: owner.csrf });
    assert.ok(tg.calls.some((c) => c.method === 'getChatMember' && c.body.chat_id === '@kstest' && c.body.user_id === 77));
    tg.mode.member = 'member';
    const bad = await shop.services.autopost.check('@kstest');
    assert.equal(bad.ok, false);
    assert.match(bad.error, /не администратор/);
    tg.mode.member = 'administrator';

    const n = posts().length;
    r = await owner.c.post('/admin/autopost/now', { _csrf: owner.csrf });
    assert.equal(r.status, 302);
    assert.equal(posts().length, n + 1);
    const last = (await shop.db.query('SELECT manual, ok, chat FROM webshop.autopost_log ORDER BY id DESC LIMIT 1')).rows[0];
    assert.deepEqual([last.manual, last.ok, last.chat], [true, true, '@kstest']);
    assert.match((await owner.c.get('/admin/autopost')).text, /https:\/\/t\.me\/kstest\/\d+/, 'ссылка на пост в журнале');

    tg.mode.fail = true;
    const fail = await shop.services.autopost.postNext();
    tg.mode.fail = false;
    assert.equal(fail.ok, false);
    assert.match(fail.error, /chat not found/);
    assert.doesNotMatch(fail.error, /TEST-token/, 'токен не попадает в ошибки');
  });
});
