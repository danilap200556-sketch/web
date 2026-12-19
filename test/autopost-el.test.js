'use strict';
// Автовыкладка электроники в свой канал: отдельные настройки, очередь и журнал; только электроника; знак на фото;
// свой бот ELECTRONICS_BOT_TOKEN; раздел админки «Автовыкладка электроники».
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { startShop, adminLogin, addProduct } = require('./helpers');

// Поддельный Telegram: запоминает вызовы (JSON и multipart с файлами); getChatMember отвечает «администратор»
async function fakeTg() {
  const calls = [];
  const mode = { member: 'administrator', fail: false };
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', async () => {
      const buf = Buffer.concat(chunks);
      const method = req.url.split('/').pop();
      let body = {};
      const files = [];
      if (/multipart/.test(req.headers['content-type'] || '')) {
        const fd = await new Request('http://x', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: buf }).formData();
        for (const [k, v] of fd) { if (typeof v === 'string') body[k] = v; else files.push({ name: k, buf: Buffer.from(await v.arrayBuffer()) }); }
        if (body.media) body.media = JSON.parse(body.media);
      } else if (buf.length) body = JSON.parse(buf.toString());
      calls.push({ method, body, files });
      const json = (obj, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
      if (mode.fail) return json({ ok: false, description: 'Bad Request: chat not found' }, 400);
      if (method === 'getMe') return json({ ok: true, result: { id: 77, username: 'ks_post_bot' } });
      if (method === 'getChat') return json({ ok: true, result: { id: -100123, title: 'KICKSOLE' } });
      if (method === 'getChatMember') return json({ ok: true, result: { status: mode.member, can_post_messages: true } });
      if (method === 'sendMediaGroup') return json({ ok: true, result: files.map((f, i) => ({ message_id: 600 + calls.length * 10 + i })) });
      json({ ok: true, result: { message_id: 500 + calls.length } });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { calls, mode, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => server.close(r)) };
}

test.describe('автовыкладка электроники', () => {
  let shop; let tg; let owner;
  const SITE_TOKEN = '123456:SITE-token-abcdefghijklmnopqrstuvwxyz0123';
  const EL_TOKEN = '654321:ELEC-token-abcdefghijklmnopqrstuvwxyz0123';
  const posts = () => tg.calls.filter((c) => c.method === 'sendPhoto' || c.method === 'sendMediaGroup');

  test.before(async () => {
    tg = await fakeTg();
    shop = await startShop('autopostel', { TELEGRAM_BOT_TOKEN: SITE_TOKEN, ELECTRONICS_BOT_TOKEN: EL_TOKEN, TELEGRAM_API_URL: tg.url, PUBLIC_URL: 'https://shop.test' });
    await addProduct(shop.db, { sku: 'IP16-128_1', name: 'Смартфон Apple iPhone 16 128GB Black', price: 79990, qty: 2, created: '2026-12-01' });
    await addProduct(shop.db, { sku: 'JI2003_42', name: 'Кроссовки adidas Samba OG', price: 11990, qty: 1, created: '2026-12-02' });
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); await tg.close(); });

  test('в очереди только электроника; обувной канал не трогается', async () => {
    const el = shop.services.autopostEl;
    await shop.services.settings.set({ autopostEl: { ...shop.services.settings.defaults.autopostEl, enabled: true, channel: '@ks_electronics' } });
    assert.deepEqual((await el.queue()).map((x) => x.m.key), ['IP16-128_1']);
    assert.ok((await shop.services.autopost.queue()).some((x) => x.m.key === 'JI2003'), 'у обувной выкладки своя очередь');
  });

  test('пост: своё описание, ссылка на сайт, фото со знаком, бот электроники', async () => {
    const el = shop.services.autopostEl;
    await shop.services.settings.set({ autopostEl: { ...(await el.conf()), template: '{полное_название}\n\nОригинал, гарантия 1 год. Доставка по России.\n\nЦена: {цена} ₽\n\nПодробнее: {ссылка}' } });
    const r = await el.postNext();
    assert.equal(r.ok, true, r.error);
    const [p] = posts();
    assert.match(tg.calls.find((c) => c.method === p.method).body.chat_id || '', /@ks_electronics/);
    const text = p.body.caption || p.body.media[0].caption;
    assert.match(text, /Оригинал, гарантия 1 год/);
    assert.match(text, /Цена: 79990 ₽/);
    assert.match(text, /Подробнее: https:\/\/shop\.test\/p\/[^ ]+utm_campaign=autopost_el/);
    assert.ok(p.files.length >= 1, 'фото отправлено');
    const calls = await new Promise((ok) => ok(tg.calls));
    assert.ok(calls.length);
    // журнал - свой: в обувном журнале пусто
    assert.equal((await el.recent(5)).length, 1);
    assert.equal((await shop.services.autopost.recent(5)).length, 0);
    assert.deepEqual((await el.queue()).map((x) => x.m.key), [], 'выложенный ушёл из очереди');
  });

  test('бот электроники - свой токен', async () => {
    assert.equal(shop.services.autopostEl.ownToken, 'electronics');
    assert.ok(!shop.services.autopost.ownToken);
  });

  test('админка: свой раздел, настройки сохраняются отдельно', async () => {
    let t = (await owner.c.get('/admin/autopost-el')).text;
    assert.match(t, /Автовыкладка электроники в Telegram/);
    assert.match(t, /бот электроники \(ELECTRONICS_BOT_TOKEN\)/);
    assert.match(t, /href="\/admin\/autopost-el" class|class="side__link is-active" href="\/admin\/autopost-el"/);
    assert.match(t, /action="\/admin\/autopost-el"/);
    const before = (await shop.services.autopost.conf()).channel;
    const r = await owner.c.post('/admin/autopost-el', { _csrf: owner.csrf, enabled: 'on', channel: '@ks_elec2', mode: 'times', times: '10:00, 20:00', repeatDays: '30', photos: '3', depts: 'electronics',
      template: '{полное_название}\n\nМоё описание\n\n{ссылка}', templateOne: '{полное_название}\n\nМоё описание\n\n{ссылка}', sizeLine: '{EU} EU', sizeFallback: '{EU} EU', charts: '', wmSize: '15', wmBottom: '5', wmOpacity: '100', wmOn: 'on' });
    assert.equal(r.status, 302);
    const st = await shop.services.autopostEl.conf();
    assert.equal(st.channel, '@ks_elec2');
    assert.deepEqual(st.times, ['10:00', '20:00']);
    assert.match(st.template, /Моё описание/);
    assert.equal((await shop.services.autopost.conf()).channel, before, 'обувные настройки не тронуты');
    t = (await owner.c.get('/admin/autopost')).text;
    assert.match(t, /Автовыкладка электроники/, 'пункт меню');
  });
});
