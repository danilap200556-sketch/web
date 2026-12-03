'use strict';
// Автовыкладка в Telegram-канал: выбор товаров, шаблон поста, размеры, альбом до N фото с водяным знаком, расписание, раздел админки.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const sharp = require('sharp');
const { startShop, adminLogin, addAdmin, addProduct, addSitePrice } = require('./helpers');
const { createAutopost, slots } = require('../src/autopost');
const { applyWatermark } = require('../src/watermark');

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

test('расписание: постов в день равномерно между первым и последним временем', () => {
  assert.deepEqual(slots({ perDay: 5, from: '10:00', to: '21:00' }), [600, 765, 930, 1095, 1260]);
  assert.deepEqual(slots({ perDay: 1, from: '12:30', to: '21:00' }), [750]);
  assert.deepEqual(slots({ perDay: 3, from: '09:00', to: '09:00' }), [540, 540, 540]);
});

test('водяной знак: по центру внизу, фото до 1280 px', async () => {
  const photo = await sharp({ create: { width: 1600, height: 1600, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();
  const mark = await sharp({ create: { width: 100, height: 50, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();
  const out = await applyWatermark(photo, mark, { size: 20, bottom: 5, opacity: 100 });
  const meta = await sharp(out).metadata();
  assert.deepEqual([meta.width, meta.height], [1280, 1280]);
  const px = async (x, y) => (await sharp(out).extract({ left: x, top: y, width: 1, height: 1 }).raw().toBuffer())[0];
  // знак 256 x 128, низ на 1280 - 64 = 1216: середина знака тёмная, углы фото белые
  assert.ok(await px(640, 1150) < 60, 'знак внизу по центру');
  assert.ok(await px(100, 1150) > 240, 'сбоку от знака фото не тронуто');
  assert.ok(await px(640, 300) > 240, 'над знаком фото не тронуто');
  const faint = await applyWatermark(photo, mark, { size: 20, bottom: 5, opacity: 50 });
  const v = (await sharp(faint).extract({ left: 640, top: 1150, width: 1, height: 1 }).raw().toBuffer())[0];
  assert.ok(v > 100 && v < 160, `полупрозрачный знак: ${v}`);
});

test.describe('автовыкладка', () => {
  let shop, tg, owner, editor, manager;
  const at = (iso) => () => new Date(iso);
  const make = (now) => createAutopost({ ...shop.services, now, log: { warn() {} } });
  const posts = () => tg.calls.filter((c) => c.method === 'sendPhoto' || c.method === 'sendMediaGroup');
  const setConf = async (o) => shop.services.settings.set({ autopost: { ...shop.services.settings.defaults.autopost, enabled: true, channel: '@kstest', perDay: 2, from: '10:00', to: '12:00', ...o } });

  test.before(async () => {
    tg = await fakeTg();
    shop = await startShop('autopost', { TELEGRAM_BOT_TOKEN: '123456:TEST-token-abcdefghijklmnopqrstuvwxyz0123', TELEGRAM_API_URL: tg.url, PUBLIC_URL: 'https://shop.test' });
    for (const s of ['38', '38.5', '39.5', '40.5']) await addProduct(shop.db, { sku: `JI2003_${s}`, name: 'Кроссовки adidas Originals Samba OG Cloud White', price: 11990, qty: 1, created: '2026-11-01' });
    await addProduct(shop.db, { sku: 'JI2003_42', name: 'Кроссовки adidas Originals Samba OG Cloud White', price: 11990, qty: 0, photo: false, created: '2026-11-01' });
    await addProduct(shop.db, { sku: 'AP-2_M', name: 'Худи Stone Island', price: 25000, qty: 1, created: '2026-11-20' });
    await addProduct(shop.db, { sku: 'AP-3_40', name: 'Кеды Vans Old Skool', price: 7990, qty: 0, created: '2026-11-25' });
    await addProduct(shop.db, { sku: 'AP-4_40', name: 'Кеды Converse Chuck 70', price: 8990, qty: 3, photo: false, created: '2026-11-26' });
    // ещё одно фото у первого размера Samba: в посте будет альбом из двух фото
    const pid = (await shop.db.query("SELECT id FROM products WHERE sku = 'JI2003_38'")).rows[0].id;
    await shop.db.query('INSERT INTO product_photos (product_id, position, data, thumb) SELECT product_id, 2, data, thumb FROM product_photos WHERE product_id = $1', [pid]);
    await addSitePrice(shop.db, 'AP-2', { price: 30000, sale: 25000 });
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    await addAdmin(shop.db, 'eda', 'editor'); await addAdmin(shop.db, 'mga', 'manager');
    editor = await adminLogin(shop.base, 'eda', 'pass-12345'); manager = await adminLogin(shop.base, 'mga', 'pass-12345');
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); await tg.close(); });

  test('пост по шаблону: как в прежнем боте, название - ссылка, размеры US / EU / RU / см', async () => {
    await setConf({});
    const ap = make(at('2026-12-02T08:00:00Z'));
    const samba = (await ap.queue()).find((x) => x.m.key === 'JI2003').m;
    const text = await ap.caption(samba);
    assert.equal(text.replace(/<a href="[^"]+">/, '<a>'), [
      '<a>adidas Originals Samba OG Cloud White</a>', '', 'Артикул: JI2003', '', 'Доступны в размерах:', '',
      '5.5 US / 38 EU / 37 RU / 23.3 см', '6 US / 38.5 EU / 37 RU / 23.8 см', '6.5 US / 39.5 EU / 38 RU / 24.2 см', '7.5 US / 40.5 EU / 39 RU / 25.1 см', '',
      'Цена: 11990', '', 'Для покупки - @kicksolemanager'].join('\n'));
    assert.match(text, /^<a href="https:\/\/shop\.test\/p\/[^"?]+\?utm_source=telegram&amp;utm_medium=channel&amp;utm_campaign=autopost">/);
    const hoodie = (await ap.queue()).find((x) => x.m.key === 'AP-2').m;
    assert.match(await ap.caption(hoodie), /Доступны в размерах:\n\nM\n\nЦена: 25000/, 'буквенный размер как есть, цена со скидкой');
    // Свой шаблон: строки с пустыми подстановками уходят
    await setConf({ template: '{название}\nЦена: {цена} ₽ (было {старая_цена}) {скидка}\nАртикул: {артикул}\n{размеры}', sizeLine: '{EU} EU' });
    assert.equal((await make(at('2026-12-02T08:00:00Z')).caption(hoodie)).split('\n').slice(1).join('|'), 'Цена: 25000 ₽ (было 30000) −17%|Артикул: AP-2|M');
    assert.equal((await make(at('2026-12-02T08:00:00Z')).caption(samba)).split('\n')[1], 'Артикул: JI2003', 'без скидки строки цены нет');
  });

  test('фильтры: отделы, типы, бренды, источники; без наличия и фото не выкладывается', async () => {
    await setConf({});
    const keys = async (o) => { await setConf(o); return (await make(at('2026-12-02T08:00:00Z')).queue()).map((x) => x.m.key); };
    assert.deepEqual(await keys({}), ['AP-2', 'JI2003'], 'новее - раньше; Vans без наличия, Converse без фото');
    assert.deepEqual(await keys({ depts: ['clothes'] }), ['AP-2']);
    assert.deepEqual(await keys({ types: ['кроссовки'] }), ['JI2003']);
    assert.deepEqual(await keys({ brands: ['Adidas'] }), ['JI2003']);
    assert.deepEqual(await keys({ kinds: ['ext'] }), []);
    assert.deepEqual(await keys({ kinds: ['stock'], depts: ['shoes', 'clothes'] }), ['AP-2', 'JI2003']);
  });

  test('публикация: альбом до N фото со знаком, подпись на первом фото; одно фото - sendPhoto', async () => {
    await setConf({ photos: 5, brands: ['adidas'] });
    const ap = make(at('2026-12-02T08:00:00Z'));
    const samba = (await ap.queue()).find((x) => x.m.key === 'JI2003').m;
    assert.equal(samba.photos.length, 2);
    const n = tg.calls.length;
    const r = await ap.postNext();
    assert.equal(r.ok, true, r.error);
    const group = tg.calls.slice(n).find((c) => c.method === 'sendMediaGroup');
    assert.ok(group, 'два фото - альбом');
    assert.equal(group.body.chat_id, '@kstest');
    assert.equal(group.files.length, 2);
    assert.equal(group.body.media[0].parse_mode, 'HTML');
    assert.match(group.body.media[0].caption, /Артикул: JI2003/);
    assert.equal(group.body.media[1].caption, undefined);
    assert.equal(r.messageId, Number((await shop.db.query('SELECT message_id FROM webshop.autopost_log ORDER BY id DESC LIMIT 1')).rows[0].message_id));
    await setConf({ photos: 1, brands: ['adidas'] });
    const k = tg.calls.length;
    await make(at('2026-12-02T08:00:00Z')).postNext();
    assert.ok(tg.calls.slice(k).some((c) => c.method === 'sendPhoto'), 'одно фото в посте - sendPhoto');
    // Худи: одно фото, sendPhoto; фото с водяным знаком - JPEG
    await setConf({ photos: 5, brands: ['stone island'] });
    const m = tg.calls.length;
    await make(at('2026-12-02T08:00:00Z')).postNext();
    const one = tg.calls.slice(m).find((c) => c.method === 'sendPhoto');
    assert.ok(one);
    assert.equal(one.files.length, 1);
    const meta = await sharp(one.files[0].buf).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.match(one.body.caption, /<a href="https:\/\/shop\.test\/p\//);
    await shop.db.query('DELETE FROM webshop.autopost_log');
  });

  test('расписание: пост приходит, когда наступило время; не чаще раза в 10 минут; не больше постов в день, чем задано', async () => {
    await setConf({});
    assert.equal(await make(at('2026-12-02T06:59:00Z')).tick(), null, 'до 10:00 по Москве - рано');
    const r1 = await make(at('2026-12-02T07:05:00Z')).tick();
    assert.equal(r1.ok, true);
    assert.equal(r1.key, 'AP-2');
    assert.equal(await make(at('2026-12-02T08:30:00Z')).tick(), null, 'второе время (12:00 по Москве) ещё не наступило');
    const late = make(at('2026-12-02T09:05:00Z'));
    const r3 = await late.tick();
    assert.equal(r3.key, 'JI2003', 'в 12:05 - следующий');
    await shop.db.query("DELETE FROM webshop.autopost_log WHERE model_key = 'JI2003'");
    assert.equal(await late.tick(), null, 'тот же процесс: не чаще одного поста в 10 минут');
    assert.equal((await make(at('2026-12-02T15:00:00Z')).tick()).key, 'JI2003', 'после перезапуска недостающий пост дня выкладывается');
    assert.equal(await make(at('2026-12-02T15:30:00Z')).tick(), null, 'два поста за день уже есть');
    assert.equal(await make(at('2026-12-03T09:30:00Z')).tick(), null, 'на следующий день выложено всё, повтор не раньше чем через 30 дней');
    const back = await make(at('2027-01-05T07:30:00Z')).queue();
    assert.deepEqual(back.map((x) => x.m.key), ['AP-2', 'JI2003'], 'через 30 дней - снова, давно выложенные первыми');
  });

  test('выключено или без канала - ничего не выкладывается', async () => {
    const n = posts().length;
    await setConf({ enabled: false });
    assert.equal(await make(at('2027-01-05T09:30:00Z')).tick(), null);
    await setConf({ channel: '' });
    assert.equal(await make(at('2027-01-05T09:30:00Z')).tick(), null);
    assert.equal(posts().length, n);
  });

  test('админка: доступ, настройки и фильтры, предпросмотр, свой знак, проверка канала, ручная публикация', async () => {
    assert.equal((await manager.c.get('/admin/autopost')).status, 403);
    assert.equal((await editor.c.get('/admin/autopost')).status, 200);
    const form = (o = {}) => ({ _csrf: owner.csrf, enabled: 'on', channel: 'https://t.me/kstest', perDay: '5', from: '10:00', to: '21:00', repeatDays: '30', photos: '5',
      template: '{название}\n\nЦена: {цена}', templateOne: '', sizeLine: '{US} US / {EU} EU', sizeFallback: '{EU} EU', wmOn: 'on', wmSize: '15', wmBottom: '5', wmOpacity: '100', ...o });
    let r = await owner.c.post('/admin/autopost', [...Object.entries(form()), ['types', 'Кроссовки'], ['brands', 'adidas'], ['depts', 'shoes']]);
    assert.equal(r.status, 302);
    const st = (await shop.services.settings.get()).autopost;
    assert.equal(st.enabled, true);
    assert.equal(st.perDay, 5);
    assert.deepEqual([st.types, st.brands, st.depts], [['Кроссовки'], ['adidas'], ['shoes']]);
    assert.equal(st.template, '{название}\n\nЦена: {цена}');
    assert.equal(st.templateOne, st.template, 'пустой шаблон без размеров - как основной');
    const page = (await owner.c.get('/admin/autopost')).text;
    assert.match(page, /10:00, 12:45, 15:30, 18:15, 21:00/);
    assert.match(page, /под фильтры подходит <b>1<\/b> из 2/);
    assert.match(page, /value="Кроссовки" checked/);
    const img = page.match(/src="(\/admin\/autopost\/preview\.jpg\?key=[^"]+)"/)[1].replace(/&amp;/g, '&');
    const pv = await fetch(shop.base + img, { headers: { cookie: [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    assert.equal(pv.status, 200);
    assert.match(pv.headers.get('content-type'), /image\/jpeg/);

    r = await owner.c.post('/admin/autopost', form({ perDay: '50' }));
    assert.equal((await shop.services.settings.get()).autopost.perDay, 5, 'неверное число не сохраняется');
    r = await owner.c.post('/admin/autopost', form({ template: 'без названия' }));
    assert.equal((await shop.services.settings.get()).autopost.template, '{название}\n\nЦена: {цена}', 'шаблон без {название} не сохраняется');

    // Свой знак: только PNG
    const upload = async (buf) => (await fetch(`${shop.base}/admin/autopost/watermark`, { method: 'POST', headers: { cookie: [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; '), 'x-csrf-token': owner.csrf, 'content-type': 'image/png', accept: 'application/json' }, body: buf })).status;
    assert.equal(await upload(await sharp({ create: { width: 40, height: 20, channels: 4, background: '#000' } }).png().toBuffer()), 200);
    assert.equal((await shop.db.query("SELECT COUNT(*)::int AS n FROM webshop.site_assets WHERE name = 'watermark'")).rows[0].n, 1);
    assert.equal(await upload(Buffer.from('not png')), 400);
    await owner.c.post('/admin/autopost/watermark/reset', { _csrf: owner.csrf });
    assert.equal((await shop.db.query("SELECT COUNT(*)::int AS n FROM webshop.site_assets")).rows[0].n, 0);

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
    const last = (await shop.db.query('SELECT manual, ok, chat, model_key FROM webshop.autopost_log ORDER BY id DESC LIMIT 1')).rows[0];
    assert.deepEqual([last.manual, last.ok, last.chat, last.model_key], [true, true, '@kstest', 'JI2003']);
    assert.match((await owner.c.get('/admin/autopost')).text, /https:\/\/t\.me\/kstest\/\d+/, 'ссылка на пост в журнале');

    tg.mode.fail = true;
    const fail = await shop.services.autopost.postNext();
    tg.mode.fail = false;
    assert.equal(fail.ok, false);
    assert.match(fail.error, /chat not found/);
    assert.doesNotMatch(fail.error, /TEST-token/, 'токен не попадает в ошибки');
  });
});
