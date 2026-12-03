'use strict';
// Прайс электроники в Telegram-канале: разделы, посты с ценами, оглавление с кнопками, ежедневная правка постов под цены сайта, админка.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { startShop, adminLogin, addAdmin } = require('./helpers');
const { createPricebot, groupsOf, itemName } = require('../src/pricebot');

// Поддельный Telegram: запоминает вызовы, хранит «сообщения канала»
async function fakeTg() {
  const calls = [];
  const msgs = new Map();
  let next = 100;
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const method = req.url.split('/').pop();
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {};
      calls.push({ method, body });
      const json = (obj, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (method === 'getMe') return json({ ok: true, result: { id: 77, username: 'ks_post_bot' } });
      if (method === 'getChat') return json({ ok: true, result: { id: -1009876, title: 'KICKSOLE ELECTRONICS', username: 'kselec' } });
      if (method === 'getChatMember') return json({ ok: true, result: { status: 'administrator', can_post_messages: true, can_edit_messages: true } });
      if (method === 'sendMessage') { const id = ++next; msgs.set(id, body); return json({ ok: true, result: { message_id: id } }); }
      if (method === 'editMessageText') {
        if (!msgs.has(body.message_id)) return json({ ok: false, description: 'Bad Request: message to edit not found' }, 400);
        msgs.set(body.message_id, body); return json({ ok: true, result: { message_id: body.message_id } });
      }
      if (method === 'deleteMessage') { msgs.delete(body.message_id); return json({ ok: true, result: true }); }
      json({ ok: true, result: true });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { calls, msgs, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test('разделы: тип и бренд, малые бренды вместе, порядок типов, названия без типа и бренда', () => {
  const m = (title, brand, type, price, inStock = true) => ({ title, brand, type, price, inStock, dept: 'electronics', slug: 'x' });
  const models = [
    m('Наушники Apple AirPods Pro 3', 'Apple', 'Наушники', 24990),
    m('Смартфон Apple iPhone 17 Pro 256 ГБ', 'Apple', 'Смартфоны', 119990), m('Телефон Apple iPhone 16 128Gb', 'Apple', 'Смартфоны', 79990),
    m('Смартфон Samsung Galaxy S26', 'Samsung', 'Смартфоны', 99990), m('Смартфон Xiaomi 15', 'Xiaomi', 'Смартфоны', 59990),
    m('Смартфон Apple iPhone 15', 'Apple', 'Смартфоны', 59990, false),
    { ...m('Кроссовки Nike', 'Nike', '', 9990), dept: 'shoes' },
  ];
  const st = { groupBy: 'brand', minGroup: 2, onlyInStock: true, types: [], brands: [] };
  const g = groupsOf(models, st);
  assert.deepEqual(g.map((x) => x.title), ['📱 Смартфоны Apple', '📱 Смартфоны: другие бренды', '🎧 Наушники']);
  assert.deepEqual(g[0].items.map((x) => x.name), ['iPhone 16 128Gb', 'iPhone 17 Pro 256 ГБ'], 'без типа и бренда, по номеру модели');
  assert.deepEqual(g[1].items.map((x) => x.name), ['Samsung Galaxy S26', 'Xiaomi 15'], 'в общем разделе - с брендом');
  assert.deepEqual(groupsOf(models, { ...st, groupBy: 'type' }).map((x) => x.title), ['📱 Смартфоны', '🎧 Наушники']);
  assert.equal(groupsOf(models, { ...st, onlyInStock: false })[0].items.length, 3);
  assert.deepEqual(groupsOf(models, { ...st, types: ['наушники'] }).map((x) => x.title), ['🎧 Наушники']);
  assert.equal(itemName({ title: 'Умные часы Apple Watch Series 10', brand: 'Apple' }, true), 'Apple Watch Series 10');
});

test.describe('прайс электроники в канале', () => {
  let shop; let tg; let owner; let manager;
  const pb = () => shop.services.pricebot;
  const setConf = (o = {}) => shop.services.settings.set({ pricebot: { ...shop.services.settings.defaults.pricebot, channel: '@kselec', minGroup: 2, ...o } });
  const add = (title, price, section = 'tekhnika-apple') => shop.db.query(
    "INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ('sergeev', $1, $2, $3, $4, TRUE, '[\"https://x.test/a.jpg\"]'::jsonb) RETURNING id",
    [`p/${Math.random().toString(36).slice(2)}`, section, title, price]);
  const reload = () => { shop.services.catalog.invalidate(); };
  const of = (method) => tg.calls.filter((c) => c.method === method);

  test.before(async () => {
    tg = await fakeTg();
    shop = await startShop('pricebot', { PARTNER_SYNC: 'off', TELEGRAM_BOT_TOKEN: '123456:TEST-token-abcdefghijklmnopqrstuvwxyz0123', TELEGRAM_API_URL: tg.url, PUBLIC_URL: 'https://shop.test' },
      { app: { pricebotGapMs: 0 } });
    await add('Смартфон Apple iPhone 17 Pro 256 ГБ eSIM Silver', 119990);
    await add('Телефон Apple iPhone 16 128Gb SIM+eSIM (Black)', 79990);
    await add('Наушники Apple AirPods Pro 3', 24990);
    await add('Наушники Apple AirPods 4', 14990);
    await add('Смартфон Samsung Galaxy S26 12/256GB Titanium Gray', 99990, 'tekhnika-samsung');
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    await addAdmin(shop.db, 'mgp', 'manager');
    manager = await adminLogin(shop.base, 'mgp', 'pass-12345');
    reload();
  });
  test.after(async () => { await shop.stop(); await tg.close(); });

  test('первый выпуск: посты разделов, затем оглавление с кнопками на посты, закреплено', async () => {
    await setConf();
    const r = await pb().run({ manual: true });
    assert.ok(r.ok, r.error);
    const sends = of('sendMessage');
    assert.equal(sends.length, 4, 'три раздела и оглавление');
    assert.match(sends[0].body.text, /^<b>📱 Смартфоны Apple<\/b>\n<i>Цены на \d\d\.\d\d\.\d{4}<\/i>/);
    assert.match(sends[0].body.text, /<a href="https:\/\/shop\.test\/p\/e\d+-[^"]+utm_campaign=pricelist">iPhone 16 128Gb SIM\+eSIM \(Black\)<\/a> - <b>79\s990\s₽<\/b>/);
    assert.match(sends[0].body.text, /Для покупки - @kicksolemanager$/);
    assert.equal(sends[0].body.parse_mode, 'HTML');
    const index = sends[3].body;
    assert.match(index.text, /^<b>KICKSOLE ELECTRONICS - прайс-лист<\/b>\nЦены обновлены \d\d\.\d\d\.\d{4}/);
    const buttons = index.reply_markup.inline_keyboard.flat();
    assert.deepEqual(buttons.map((b) => b.text), ['📱 Смартфоны Apple', '📱 Смартфоны: другие бренды', '🎧 Наушники Apple']);
    assert.equal(buttons[0].url, 'https://t.me/kselec/101', 'кнопка ведёт на пост раздела');
    assert.equal(of('pinChatMessage').length, 1);
    assert.equal(of('pinChatMessage')[0].body.message_id, 104);
    assert.match(r.summary, /разделов: 3, товаров: 5; новых постов: 4/);
  });

  test('повтор без изменений - ничего не правится; цена изменилась - правится только пост раздела', async () => {
    tg.calls.length = 0;
    let r = await pb().run({ manual: true });
    assert.ok(r.ok);
    assert.equal(of('sendMessage').length + of('editMessageText').length, 0);
    await shop.db.query("UPDATE webshop.ext_products SET price = 74990 WHERE title LIKE '%iPhone 16%'");
    reload();
    r = await pb().run({ manual: true });
    assert.equal(of('sendMessage').length, 0);
    const edits = of('editMessageText');
    assert.equal(edits.length, 1);
    assert.equal(edits[0].body.message_id, 101);
    assert.match(edits[0].body.text, /74\s990\s₽/);
    assert.match(tg.msgs.get(101).text, /74\s990\s₽/);
  });

  test('раздел опустел - пост удаляется и пропадает кнопка; удалённый вручную пост выкладывается снова', async () => {
    tg.calls.length = 0;
    await shop.db.query("UPDATE webshop.ext_products SET in_stock = FALSE WHERE title LIKE '%Samsung%'");
    reload();
    let r = await pb().run({ manual: true });
    assert.ok(r.ok, r.error);
    assert.deepEqual(of('deleteMessage').map((c) => c.body.message_id), [102]);
    const idx = of('editMessageText').find((c) => c.body.message_id === 104);
    assert.deepEqual(idx.body.reply_markup.inline_keyboard.flat().map((b) => b.text), ['📱 Смартфоны Apple', '🎧 Наушники Apple']);
    tg.msgs.delete(103);   // пост «Наушники» удалили в канале руками
    await shop.db.query("UPDATE webshop.ext_products SET price = 13990 WHERE title LIKE '%AirPods 4%'");
    reload();
    tg.calls.length = 0;
    r = await pb().run({ manual: true });
    assert.ok(r.ok, r.error);
    assert.equal(of('sendMessage').length, 1);
    const fresh = of('sendMessage')[0].body;
    assert.match(fresh.text, /Наушники Apple/);
    const newId = Math.max(...tg.msgs.keys());
    assert.equal(tg.msgs.get(104).reply_markup.inline_keyboard.flat()[1].url, `https://t.me/kselec/${newId}`, 'кнопка - на новый пост');
  });

  test('длинный раздел делится на несколько постов; «выложить заново» удаляет прежние', async () => {
    for (let i = 0; i < 90; i++) await add(`Наушники Apple AirPods Max ${i} USB-C (Blue)`, 49990 + i);
    reload();
    tg.calls.length = 0;
    let r = await pb().run({ manual: true });
    assert.ok(r.ok, r.error);
    const parts = [...tg.msgs.values()].filter((m) => /Наушники Apple/.test(m.text || ''));
    assert.equal(parts.length, 2);
    assert.ok(parts.some((m) => /\(продолжение\)/.test(m.text)));
    assert.ok(parts.every((m) => m.text.replace(/<[^>]+>/g, '').length <= 4096));
    const before = tg.msgs.size;
    tg.calls.length = 0;
    r = await pb().run({ manual: true, fresh: true });
    assert.ok(r.ok, r.error);
    assert.equal(of('deleteMessage').length, before);
    assert.equal(tg.msgs.size, before, 'всё выложено заново');
    assert.equal(of('pinChatMessage').length, 1, 'новое оглавление закреплено');
    assert.ok(tg.msgs.get(Math.max(...tg.msgs.keys())).reply_markup, 'оглавление - последний пост');
  });

  test('расписание: обновление в заданное время раз в день; выключено - ничего', async () => {
    await shop.db.query('DELETE FROM webshop.pricebot_log');
    let t = new Date('2026-12-03T06:30:00Z');   // 09:30 по Москве
    const bot = createPricebot({ db: shop.db, cfg: shop.cfg, settings: shop.services.settings, catalog: shop.services.catalog, now: () => t, gapMs: 0 });
    await setConf({ enabled: false, times: ['10:00'] });
    t = new Date('2026-12-03T07:05:00Z');
    assert.equal(await bot.tick(), null, 'выключено');
    await setConf({ enabled: true, times: ['10:00'] });
    t = new Date('2026-12-03T06:30:00Z');
    assert.equal(await bot.tick(), null, 'ещё рано');
    t = new Date('2026-12-03T07:05:00Z');   // 10:05
    const r = await bot.tick();
    assert.ok(r && r.ok, r && r.error);
    t = new Date('2026-12-03T08:00:00Z');
    assert.equal(await bot.tick(), null, 'сегодня уже обновлено');
    t = new Date('2026-12-04T07:01:00Z');
    assert.ok((await bot.tick()).ok, 'на следующий день - снова');
    await setConf({ enabled: false });
  });

  test('админка: доступ, сохранение настроек, предпросмотр, проверка канала, обновление', async () => {
    assert.equal((await manager.c.get('/admin/pricebot')).status, 403);
    let page = (await owner.c.get('/admin/pricebot')).text;
    assert.match(page, /Прайс электроники в Telegram/);
    assert.match(page, /href="\/admin\/pricebot"/);
    let r = await owner.c.post('/admin/pricebot', { _csrf: owner.csrf, channel: 'kselec', times: '25:00', minGroup: '2', indexText: 'x' });
    assert.match((await owner.c.get('/admin/pricebot')).text, /Время обновления/);
    r = await owner.c.post('/admin/pricebot', [['_csrf', owner.csrf], ['enabled', 'on'], ['channel', '@kselec'], ['times', '11:00, 20:00'], ['groupBy', 'type'], ['minGroup', '3'],
      ['onlyInStock', 'on'], ['links', 'on'], ['pin', 'on'], ['indexText', 'Прайс KICKSOLE\nОбновлено {дата}'], ['footer', 'Пишите @kicksolemanager'], ['types', 'Наушники']]);
    assert.equal(r.status, 302);
    const st = await pb().conf();
    assert.deepEqual([st.enabled, st.channel, st.times, st.groupBy, st.minGroup, st.types, st.footer], [true, '@kselec', ['11:00', '20:00'], 'type', 3, ['Наушники'], 'Пишите @kicksolemanager']);
    page = (await owner.c.get('/admin/pricebot')).text;
    assert.match(page, /<b>Прайс KICKSOLE<\/b><br>Обновлено \d\d\.\d\d\.\d{4}/);
    assert.match(page, /<span>🎧 Наушники<\/span>/);
    assert.doesNotMatch(page, /<span>📱 Смартфоны/);
    r = await owner.c.post('/admin/pricebot/check', { _csrf: owner.csrf });
    assert.match((await owner.c.get('/admin/pricebot')).text, /Всё в порядке: бот @ks_post_bot публикует в «KICKSOLE ELECTRONICS»/);
    r = await owner.c.post('/admin/pricebot/run', { _csrf: owner.csrf });
    assert.equal(r.status, 302);
    page = (await owner.c.get('/admin/pricebot')).text;
    assert.match(page, /Прайс обновлён: разделов: 1/);
    assert.match(page, /href="https:\/\/t\.me\/kselec\/\d+"/);
  });

  test('посредник пропускает команды правки и закрепления', () => {
    const php = fs.readFileSync(path.join(__dirname, '..', 'relay', 'tg-relay.php'), 'utf8');
    for (const m of ['editMessageText', 'deleteMessage', 'pinChatMessage']) assert.match(php, new RegExp(`'${m}'`));
  });
});
