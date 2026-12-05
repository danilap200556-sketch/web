'use strict';
// Один товар у нескольких поставщиков электроники: на сайте один раз, по правилу «дороже / дешевле / средняя»; ссылки и корзины не ломаются.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client, adminLogin, addAdmin } = require('./helpers');
const { signature, same } = require('../src/extmerge');
const { extPid } = require('../src/ext');

const twin = (a, b) => { const x = signature(a); const y = signature(b); return x.block === y.block && same(x, y); };

test('одинаковые товары узнаются при разной записи названия', () => {
  assert.ok(twin('Смартфон Apple iPhone 17 Pro 256 ГБ (Silver) (SIM+eSIM)', 'iPhone 17 Pro 256GB Silver Sim-eSim'));
  assert.ok(twin('Apple Watch S11 42 mm Silver Aluminum (Purple Fog Sport Band S/M)', 'Apple Watch Series 11 42mm Silver with Purple Fog Sport Band S/M'));
  assert.ok(twin('Samsung Galaxy A57 8/128GB Awesome Gray (SM-A576B/DS)', 'Samsung Galaxy A57 8/128 Awesome Gray'));
  assert.ok(twin('Умная колонка Яндекс Станция 3 (Черный)', 'Яндекс Станция 3 Black'));
  assert.ok(twin('Игровая приставка Sony PlayStation 5 Pro 2TB (2-я ревизия)', 'Sony PlayStation 5 Pro 2TB'));
  assert.ok(twin('Apple AirPods Max 2 Purple USB-C (MHWP4)', 'AirPods Max 2 Purple'));
});

test('разные товары не склеиваются: eSIM и SIM+eSIM, Pro и Pro Max, память, цвет, ремешок, аксессуар', () => {
  assert.ok(!twin('iPhone 17 Pro 256GB Silver Sim-eSim', 'iPhone 17 Pro 256GB Silver eSim'));
  assert.ok(!twin('iPhone 17 Pro 256GB Silver Sim-eSim', 'iPhone 17 Pro Max 256GB Silver Sim-eSim'));
  assert.ok(!twin('iPhone 17 Pro 256GB Silver Sim-eSim', 'iPhone 17 Pro 512GB Silver Sim-eSim'));
  assert.ok(!twin('iPhone 17 Pro 256GB Silver Sim-eSim', 'iPhone 17 Pro 256GB Deep Blue Sim-eSim'));
  assert.ok(!twin('Apple Watch Series 11 42mm Silver Sport Band S/M', 'Apple Watch Series 11 42mm Silver Sport Band M/L'));
  assert.ok(!twin('AirPods 4', 'AirPods 4 ANC'));
  assert.ok(!twin('Защитное стекло Remax для iPhone 17', 'Чехол Benks для iPhone 17'));
  assert.ok(!twin('Яндекс Станция Макс Black', 'Яндекс Станция Дуо Макс Black'));
});

// Настоящие названия из biggeek.ru, hozyaingorbushki.ru, BAZA и Sergeev (декабрь 2026): как магазины пишут один и тот же товар по-разному
test('реальные названия четырёх магазинов: одинаковые склеиваются', () => {
  const pairs = [
    ['Смартфон Apple iPhone 17 Pro 256 ГБ («Насыщенный синий» | Deep Blue) (SIM+eSIM)', 'Телефон Apple iPhone 17 Pro 256GB, Цвет: Глубокий синий (SIM+eSIM)'],
    ['Смартфон Apple iPhone 17 Pro 256Gb (Deep Blue) Nano SIM + e SIM', 'Смартфон Apple iPhone 17 Pro 256 ГБ («Насыщенный синий» | Deep Blue) (SIM+eSIM)'],
    ['Смартфон Apple iPhone 17 Pro 1TB (Deep Blue) e SIM', 'Смартфон Apple iPhone 17 Pro 1 ТБ (Deep Blue) (eSIM only)'],
    ['Телефон Apple iPhone 17 Pro 256GB, eSIM (электронная SIM-карта), Цвет: Космический оранжевый', 'Смартфон Apple iPhone 17 Pro 256 ГБ («Космический оранжевый» | Cosmic Orange) (eSIM)'],
    ['Телефон Samsung Galaxy S25 Ultra 12/256 ГБ, : бело-серебристый титан (Titanium Whitesilver)', 'Samsung Galaxy S25 Ultra 12 256GB Titanium White Silver (Snapdragon)'],
    ['Телефон Samsung Galaxy S25 Ultra 12/256 ГБ, : угольно-черный титан (Titanium Jetblack)', 'Смартфон Samsung Galaxy S25 Ultra, 12 ГБ + 256 ГБ («Угольно-чёрный титан» | Titanium Jetblack) (Snapdragon)'],
    ['Телефон Samsung Galaxy S25 Ultra 12/1 (Titanium Jetblack)', 'Samsung Galaxy S25 Ultra 12 1TB Titanium Jetblack'],
    ['Беспроводные наушники Apple AirPods Pro 3 (Бордовый)', 'Airpods Pro 3 (Бордо)'],
    ['Беспроводные наушники Apple AirPods Pro 3 (Графитовый)', 'Airpods Pro 3 (Графит)'],
    ['Беспроводные наушники Apple AirPods Pro 3 (Темно-зеленый)', 'Наушники Apple AirPods Pro 3 Темно зеленый'],
    ['Беспроводные наушники Apple AirPods Pro 3 (Тиффани)', 'Наушники Apple AirPods Pro 3 Тиффани'],
  ];
  for (const [a, b] of pairs) assert.ok(twin(a, b), `${a} = ${b}`);
});

test('реальные названия: разные товары не склеиваются (цвета по-русски, «фирменные» цвета, левый наушник, чехол)', () => {
  const pairs = [
    ['Беспроводные наушники Apple AirPods Pro 3 (Шампань)', 'Беспроводные наушники Apple AirPods Pro 3 (Фуксия)'],
    ['Airpods Pro 3 (Барби)', 'Беспроводные наушники Apple AirPods Pro 3 (Тиффани)'],
    ['Беспроводные наушники Apple AirPods Pro 3 (Салатовый)', 'Беспроводные наушники Apple AirPods Pro 3 (Лимон)'],
    ['Беспроводные наушники Apple AirPods Pro 3 (Зеленый)', 'Беспроводные наушники Apple AirPods Pro 3 (Темно-зеленый)'],
    ['Беспроводные наушники Apple AirPods Pro 3 (Альпийский зеленый)', 'Беспроводные наушники Apple AirPods Pro 3 (Зеленый)'],
    ['Беспроводные наушники Apple AirPods Pro 3 (Тиффани)', 'Наушники Apple AirPods Pro 3'],
    ['Левый наушник Apple AirPods Pro 3 (2025) (OEM)', 'Беспроводные наушники Apple AirPods Pro 3 (2025)'],
    ['Левый наушник Apple AirPods Pro 3 (2025) (OEM)', 'Правый наушник Apple AirPods Pro 3 (2025) (OEM)'],
    ['Кейс для Apple AirPods Pro 3', 'Наушники Apple AirPods Pro 3'],
    ['Телефон Samsung Galaxy S25 Ultra 12/256 ГБ, : угольно-черный титан (Titanium Jetblack)', 'Samsung Galaxy S25 Ultra 12 256GB Titanium Black (Snapdragon)'],
    ['Телефон Samsung Galaxy S25 Ultra 12/256 ГБ, : бело-серебристый титан (Titanium Whitesilver)', 'Телефон Samsung Galaxy S25 Ultra 12/256 ГБ, : серебристо-голубой титан (Titanium Silverblue)'],
    ['Телефон Samsung Galaxy S25 Ultra 12/1 (Titanium Jetblack)', 'Телефон Samsung Galaxy S25 Ultra 12/256 ГБ (Titanium Jetblack)'],
    ['Телефон Apple iPhone 17 Pro 256GB, eSIM (электронная SIM-карта), Цвет: Серебристый', 'Телефон Apple iPhone 17 Pro 256GB, Цвет: Серебристый (SIM+eSIM)'],
  ];
  for (const [a, b] of pairs) assert.ok(!twin(a, b), `${a} ≠ ${b}`);
});

test.describe('склейка в каталоге', () => {
  let shop; let owner; let editor;
  const cat = () => shop.services.catalog;
  const add = async (source, title, price, inStock = true) => (await shop.db.query(
    "INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ($1, $2, 'tekhnika-apple', $3, $4, $5, '[\"https://x.test/a.jpg\"]'::jsonb) RETURNING id",
    [source, `p/${Math.random().toString(36).slice(2)}`, title, price, inStock])).rows[0].id;
  const setPick = async (o) => { await shop.services.settings.set({ electronics: { ...shop.services.settings.defaults.electronics, ...o } }); cat().invalidate(); await cat().ensure(); };
  const shown = (re) => cat().models.filter((m) => re.test(m.title));
  let a; let b; let c;

  test.before(async () => {
    shop = await startShop('extmerge', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off' });
    a = await add('sergeev', 'Смартфон Apple iPhone 17 Pro 256 ГБ (Silver) (SIM+eSIM)', 100000);
    b = await add('baza', 'iPhone 17 Pro 256GB Silver Sim-eSim', 104000);
    c = await add('baza', 'iPhone 17 Pro 256GB Silver eSim', 95000);              // другой вариант - отдельно
    await add('sergeev', 'Apple AirPods 4', 9000);
    await add('sergeev', 'Apple AirPods 4 без активного шумоподавления', 9100);    // тот же магазин - не склеиваем
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    await addAdmin(shop.db, 'edm', 'editor');
    editor = await adminLogin(shop.base, 'edm', 'pass-12345');
    cat().invalidate(); await cat().ensure();
  });
  test.after(async () => { await shop.stop(); });

  test('по умолчанию - один раз, у поставщика дороже; другой вариант и товары одного магазина не склеиваются', async () => {
    const list = shown(/iPhone 17 Pro/);
    assert.equal(list.length, 2, list.map((m) => m.title).join(' | '));
    const sim = list.find((m) => /Sim-eSim|SIM\+eSIM/.test(m.title));
    assert.equal(sim.ext.id, b);
    assert.equal(sim.price, 104000);
    assert.deepEqual(sim.mergedFrom.map((o) => o.price).sort(), [100000, 104000]);
    const copy = cat().byKey.get(cat().allModels.find((m) => m.ext && m.ext.id === a).key);
    assert.equal(copy.hideReason, 'merged');
    assert.equal(shown(/AirPods 4/).length, 2);
    assert.equal(cat().models.filter((m) => m.ext && m.ext.id === c).length, 1);
  });

  test('дешевле и средняя цена', async () => {
    await setPick({ pick: 'min' });
    let sim = shown(/iPhone 17 Pro/).find((m) => m.mergedFrom);
    assert.equal(sim.ext.id, a); assert.equal(sim.price, 100000);
    await setPick({ pick: 'avg' });
    sim = shown(/iPhone 17 Pro/).find((m) => m.mergedFrom);
    assert.equal(sim.price, 102000);
    assert.equal(sim.sizes[0].price, 102000, 'в корзине та же цена');
    await setPick({ pick: 'max' });
  });

  test('у выбранного поставщика товар закончился - показывается другой; вернулся - снова дороже', async () => {
    await shop.db.query('UPDATE webshop.ext_products SET in_stock = FALSE WHERE id = $1', [b]);
    cat().invalidate(); await cat().ensure();
    let sim = shown(/iPhone 17 Pro/).find((m) => m.mergedFrom);
    assert.equal(sim.ext.id, a); assert.ok(sim.inStock);
    await shop.db.query('UPDATE webshop.ext_products SET in_stock = TRUE WHERE id = $1', [b]);
    cat().invalidate(); await cat().ensure();
    sim = shown(/iPhone 17 Pro/).find((m) => m.mergedFrom);
    assert.equal(sim.ext.id, b);
  });

  test('ссылка на скрытую копию переадресует на показанный товар; корзина с номером копии работает', async () => {
    const copy = cat().allModels.find((m) => m.ext && m.ext.id === a);
    const main = cat().byKey.get(copy.mergedInto);
    const r = await client(shop.base).get(`/p/${copy.slug}?utm_source=tg`);
    assert.equal(r.status, 301);
    assert.equal(r.location, `/p/${main.slug}?utm_source=tg`);
    const hit = cat().byProduct.get(extPid(a));
    assert.equal(hit.model.key, main.key);
    assert.equal(hit.size.price, 104000);
    const cl = client(shop.base);
    await cl.get('/');
    const page = await cl.get(`/p/${main.slug}`);
    const csrf = (/name="_csrf" value="([^"]+)"/.exec(page.text) || [])[1];
    const add = await cl.post('/cart/add', { _csrf: csrf, pid: String(extPid(a)), qty: '1' });
    assert.equal(add.status, 302);
    const cart = (await cl.get('/cart')).text;
    assert.match(cart, /iPhone 17 Pro 256GB Silver Sim-eSim/);
    assert.match(cart, /104\s000/);
  });

  test('админка: переключатель, список склеенных; выключено - товары у каждого поставщика', async () => {
    let page = (await owner.c.get('/admin/electronics')).text;
    assert.match(page, /Один товар у нескольких поставщиков/);
    assert.match(page, /name="pick" value="max" checked/);
    assert.match(page, /<b>✓ BAZA \(bazaplay\.ru\): 104\s000/);
    let r = await editor.c.post('/admin/electronics/merge', { _csrf: editor.csrf, merge: 'on', pick: 'min' });
    assert.equal(r.status, 302);
    assert.equal((await shop.services.settings.get()).electronics.pick, 'min');
    await cat().ensure();
    assert.equal(shown(/iPhone 17 Pro/).find((m) => m.mergedFrom).ext.id, a);
    // наценка сохраняется, не сбрасывая правило
    await owner.c.post('/admin/electronics/markup', { _csrf: owner.csrf, markupPct: '5' });
    assert.equal((await shop.services.settings.get()).electronics.pick, 'min');
    await owner.c.post('/admin/electronics/markup', { _csrf: owner.csrf, markupPct: '0' });
    r = await owner.c.post('/admin/electronics/merge', { _csrf: owner.csrf, pick: 'max' });
    await cat().ensure();
    assert.equal(shown(/iPhone 17 Pro/).length, 3, 'склейка выключена');
    page = (await owner.c.get('/admin/products/item?key=' + encodeURIComponent(cat().allModels.find((m) => m.ext && m.ext.id === b).key))).text;
    assert.doesNotMatch(page, /У поставщиков/);
    await owner.c.post('/admin/electronics/merge', { _csrf: owner.csrf, merge: 'on', pick: 'max' });
    await cat().ensure();
    page = (await owner.c.get('/admin/products/item?key=' + encodeURIComponent(cat().allModels.find((m) => m.ext && m.ext.id === b).key))).text;
    assert.match(page, /У поставщиков/);
    page = (await owner.c.get('/admin/products/item?key=' + encodeURIComponent(cat().allModels.find((m) => m.ext && m.ext.id === a).key))).text;
    assert.match(page, /склеен: показан у другого поставщика/);
  });
});
