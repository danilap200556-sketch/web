'use strict';
// «С этим покупают»: чехлы, стёкла и зарядки именно для этой модели в карточке смартфона; в карточке аксессуара - «Подходит к».
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client } = require('./helpers');
const { compatList } = require('../src/specs');

test('к каким устройствам подходит аксессуар: несколько моделей через «/», запятую и «и»', () => {
  assert.deepEqual(compatList(' стекло для iphone 17 pro/17 pro max '), ['iPhone 17 Pro', 'iPhone 17 Pro Max']);
  assert.deepEqual(compatList(' чехол для samsung galaxy s25, s25+ '), ['Galaxy S25', 'Galaxy S25 Plus']);
  assert.deepEqual(compatList(' защитное стекло для iphone 16 pro max / 17 pro max (с черной рамкой) '), ['iPhone 16 Pro Max', 'iPhone 17 Pro Max']);
  assert.deepEqual(compatList(' кабель usb-c - lightning для iphone, ipad '), ['iPhone', 'iPad']);
  assert.deepEqual(compatList(' ремешок для apple watch 42 мм sport band '), ['Apple Watch']);
  assert.deepEqual(compatList(' чехол для iphone 17 pro и стилуса '), ['iPhone 17 Pro']);
  assert.deepEqual(compatList(' наушники apple airpods 4 '), []);
});

test.describe('подборка аксессуаров в карточке смартфона', () => {
  let shop; let c;
  const cat = () => shop.services.catalog;
  const add = async (title, price, { inStock = true, section = 'Аксессуары' } = {}) => (await shop.db.query(
    "INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ('baza', $1, $2, $3, $4, $5, '[\"https://x.test/a.jpg\"]'::jsonb) RETURNING id",
    [`p/${Math.random().toString(36).slice(2)}`, section, title, price, inStock])).rows[0].id;
  const model = (re) => cat().models.find((m) => re.test(m.title));

  test.before(async () => {
    shop = await startShop('accs', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off' });
    await add('Смартфон Apple iPhone 17 Pro 256 ГБ (Deep Blue) (SIM+eSIM)', 112990, { section: 'Смартфоны' });
    await add('Смартфон Apple iPhone 17 256 ГБ (Mist Blue) (SIM+eSIM)', 79990, { section: 'Смартфоны' });
    await add('Защитное стекло Benks для iPhone 17 Pro', 1990);
    await add('Защитное стекло Remax для iPhone 17 Pro', 990);
    await add('Защитное стекло для iPhone 17 Pro/17 Pro Max', 1490);
    await add('Чехол Benks MagSafe для iPhone 17 Pro (Black)', 3990);
    await add('Чехол UAG для iPhone 17 Pro', 4990, { inStock: false });            // нет в наличии - не предлагаем
    await add('Чехол Spigen для iPhone 17', 2490);                                  // другая модель
    await add('Сетевое зарядное устройство Apple 20W USB-C для iPhone', 2190);     // для всех iPhone - после точных
    await add('Чехол для Samsung Galaxy S25 Ultra Spigen', 2990);
    cat().invalidate(); await cat().ensure();
    c = client(shop.base);
  });
  test.after(async () => { await shop.stop(); });

  test('для iPhone 17 Pro: стекло, чехол, зарядка по очереди; чужие модели и нет в наличии - не попадают', () => {
    const r = cat().accessoriesFor(model(/iPhone 17 Pro 256/));
    assert.equal(r.line, 'iPhone 17 Pro');
    const titles = r.items.map((x) => x.title);
    assert.match(titles[0], /стекло Remax/, 'сначала стекло, самое дешёвое');
    assert.match(titles[1], /Чехол Benks/);
    assert.match(titles[2], /зарядное/, 'зарядка для всех iPhone - тоже предлагается');
    assert.equal(titles.length, 5);
    assert.ok(!titles.some((t) => /UAG|Spigen|Samsung/.test(t)), titles.join(' | '));
    assert.deepEqual(r.kinds, [['Защитные стёкла и плёнки', 3], ['Чехлы и обложки', 1]]);
    assert.equal(cat().accessoriesFor(model(/стекло Benks/)), null, 'у самого аксессуара подборки нет');
  });

  test('на странице: блок с плитками, кнопкой «В корзину» и ссылками на фильтр; кнопка кладёт в корзину', async () => {
    const ip = model(/iPhone 17 Pro 256/);
    const page = (await c.get(`/p/${ip.slug}`)).text;
    assert.match(page, /Аксессуары для iPhone 17 Pro/);
    assert.match(page, /data-quick-add/);
    assert.match(page, /type=%D0%90%D0%BA%D1%81%D0%B5%D1%81%D1%81%D1%83%D0%B0%D1%80%D1%8B&amp;for=iPhone\+17\+Pro&amp;acc=/);
    const glass = model(/стекло Remax/);
    const r = await c.post('/cart/add', { pid: String(glass.sizes[0].id), back: `/p/${ip.slug}` }, { headers: { 'x-fetch': '1', accept: 'application/json' } });
    assert.equal(r.status, 200);
    assert.equal(JSON.parse(r.text).ok, true);
  });

  test('комплект: смартфон + самое дешёвое стекло + чехол для этой модели; одной кнопкой в корзину', async () => {
    const ip = model(/iPhone 17 Pro 256/);
    const b = cat().bundleFor(ip);
    assert.deepEqual(b.extras.map((x) => x.title), ['Защитное стекло Remax для iPhone 17 Pro', 'Чехол Benks MagSafe для iPhone 17 Pro (Black)']);
    assert.equal(b.total, 112990 + 990 + 3990);
    const page = (await c.get(`/p/${ip.slug}`)).text;
    assert.match(page, /data-bundle/);
    assert.match(page, /Итого: <b data-bundle-total>117\s970\s₽<\/b>/);
    const fresh = client(shop.base);
    const glass = b.extras[0];
    const r = await fresh.post('/cart/add-set', `pid=${ip.sizes[0].id}&pid=${glass.sizes[0].id}`, { headers: { 'x-fetch': '1' } });
    const data = JSON.parse(r.text);
    assert.equal(data.ok, true);
    assert.equal(data.added, 2);
    assert.equal(data.count, 2);
    assert.equal(cat().bundleFor(model(/стекло Remax/)), null, 'у аксессуара комплекта нет');
  });

  test('фильтр «Для устройства» находит стекло «для iPhone 17 Pro/17 Pro Max» и по 17 Pro Max', async () => {
    const res = cat().search({ dept: 'elektronika', type: 'Аксессуары', for: 'iPhone 17 Pro Max' });
    assert.deepEqual(res.items.map((m) => m.title), ['Защитное стекло для iPhone 17 Pro/17 Pro Max']);
    assert.equal(cat().search({ dept: 'elektronika', type: 'Аксессуары', for: 'iPhone 17 Pro' }).total, 4);
  });

  test('в карточке аксессуара - «Подходит к» со ссылкой на модель', async () => {
    const page = (await c.get(`/p/${model(/17 Pro\/17 Pro Max/).slug}`)).text;
    assert.match(page, /Подходит к: <a href="\/catalog\?dept=elektronika&amp;model=iPhone\+17\+Pro">iPhone 17 Pro<\/a>, iPhone 17 Pro Max/);
  });
});
