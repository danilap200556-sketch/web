'use strict';
// История цен («Цена снизилась») и подписки «Сообщить, когда подешевеет» / «Сообщить о поступлении».
const test = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const { startShop, client } = require('./helpers');

const mailbox = [];
const mailReal = nodemailer.createTransport({ jsonTransport: true });
const mailTransport = { sendMail: async (m) => { const info = await mailReal.sendMail(m); mailbox.push(JSON.parse(info.message)); return info; } };

test.describe('история цен и подписки', () => {
  let shop; let c; let pw; let ip; let pods;
  const cat = () => shop.services.catalog;
  const add = async (title, price, inStock = true) => (await shop.db.query(
    "INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ('baza', $1, 'Смартфоны', $2, $3, $4, '[\"https://x.test/a.jpg\"]'::jsonb) RETURNING id",
    [`p/${Math.random().toString(36).slice(2)}`, title, price, inStock])).rows[0].id;
  const setExt = (id, price, inStock = true) => shop.db.query('UPDATE webshop.ext_products SET price = $2, in_stock = $3 WHERE id = $1', [id, price, inStock]);
  // Пересобрать каталог и дождаться записи истории и рассылки
  const tick = async () => { cat().invalidate(); await cat().ensure(); await pw.run(); };
  const model = (re) => cat().models.find((m) => re.test(m.title));

  test.before(async () => {
    shop = await startShop('pricewatch', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off', SMTP_HOST: 'smtp.test', SMTP_USER: 'u', SMTP_PASS: 'p', SMTP_FROM: 'Shop <shop@test.ru>', PUBLIC_URL: 'https://shop.test' },
      { app: { mailTransport } });
    pw = shop.services.pricewatch;
    c = client(shop.base);
    ip = await add('Смартфон Apple iPhone 17 Pro 256 ГБ (Deep Blue) (SIM+eSIM)', 119990);
    pods = await add('Наушники Apple AirPods Pro 3', 24990, false);
    await tick();
  });
  test.after(async () => { await shop.stop(); });

  test('цена снизилась - в карточке «было … стало»; выросла - надписи нет', async () => {
    const m0 = model(/iPhone 17 Pro/);
    assert.equal(await pw.drop(m0), null, 'одна цена - снижения нет');
    await setExt(ip, 112990); await tick();
    const m = model(/iPhone 17 Pro/);
    const d = await pw.drop(m);
    assert.equal(d.from, 119990);
    const page = (await c.get(`/p/${m.slug}`)).text;
    assert.match(page, /Цена снизилась на <b>7\s000\s₽<\/b>/);
    await setExt(ip, 115990); await tick();
    assert.equal(await pw.drop(model(/iPhone 17 Pro/)), null, 'после снижения цена выросла - не пишем');
    await setExt(ip, 112990); await tick();
    assert.equal((await pw.drop(model(/iPhone 17 Pro/))).from, 115990);
  });

  test('«Сообщить, когда подешевеет»: подписка, письмо один раз при снижении, отписка по ссылке', async () => {
    const m = model(/iPhone 17 Pro/);
    let page = (await c.get(`/p/${m.slug}`)).text;
    assert.match(page, /Сообщить, когда подешевеет/);
    let r = await c.post('/watch', { slug: m.slug, kind: 'price', email: 'buyer@test.ru' }, { headers: { 'x-fetch': '1' } });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.text).ok, true);
    r = await c.post('/watch', { slug: m.slug, kind: 'price', email: 'Buyer@test.ru' }, { headers: { 'x-fetch': '1' } });
    assert.equal(JSON.parse(r.text).code, 'already');
    r = await c.post('/watch', { slug: m.slug, kind: 'price', email: 'не почта' });
    assert.equal(r.status, 303);
    assert.match(r.location, /watch=email#watch$/);
    page = (await c.get(r.location.replace('#watch', ''))).text;
    assert.match(page, /Проверьте адрес почты/);

    await setExt(ip, 113990); await tick();
    assert.equal(mailbox.length, 0, 'подорожало - не пишем');
    await setExt(ip, 109990); await tick();
    assert.equal(mailbox.length, 1);
    assert.equal(mailbox[0].to[0].address, 'buyer@test.ru');
    assert.match(mailbox[0].subject, /Подешевело: .*iPhone 17 Pro/);
    assert.match(mailbox[0].text, /109\s990\s₽ \(было 112\s990\s₽\)/);
    assert.match(mailbox[0].text, new RegExp(`https://shop\\.test/p/${m.slug}`));
    await setExt(ip, 99990); await tick();
    assert.equal(mailbox.length, 1, 'уведомление приходит один раз');

    const w = (await shop.db.query("INSERT INTO webshop.watches (kind, model_key, title, price, email, token) VALUES ('price', 'x', 'Тест', 1, 'a@b.ru', 'tok123') RETURNING id")).rows[0];
    assert.ok(w.id);
    page = (await c.get('/watch/off?t=tok123')).text;
    assert.match(page, /Вы отписались/);
    assert.equal((await shop.db.query("SELECT COUNT(*)::int AS n FROM webshop.watches WHERE token = 'tok123'")).rows[0].n, 0);
  });

  test('«Сообщить о поступлении» у товара не в наличии; письмо, когда появился; в админке счётчики', async () => {
    let m = model(/AirPods Pro 3/);
    const page = (await c.get(`/p/${m.slug}`)).text;
    assert.match(page, /Сообщить о поступлении/);
    const r = await c.post('/watch', { slug: m.slug, kind: 'stock', email: 'wait@test.ru' }, { headers: { 'x-fetch': '1' } });
    assert.equal(JSON.parse(r.text).ok, true);
    const before = mailbox.length;
    await tick();
    assert.equal(mailbox.length, before, 'пока нет в наличии - не пишем');
    await setExt(pods, 23990, true); await tick();
    assert.equal(mailbox.length, before + 1);
    assert.match(mailbox.at(-1).subject, /Снова в наличии: .*AirPods Pro 3/);
    m = model(/AirPods Pro 3/);
    assert.doesNotMatch((await c.get(`/p/${m.slug}`)).text, /Сообщить о поступлении/, 'в наличии - предлагаем подписку на цену');
    const st = await pw.stats();
    assert.equal(st.sent_week, 2);
  });
});
