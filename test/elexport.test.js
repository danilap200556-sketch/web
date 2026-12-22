'use strict';
// Выгрузка электроники для Авито: фильтры по категориям, брендам, наличию; характеристики и цены в таблице; раздел админки и файл Excel.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, adminLogin, addProduct } = require('./helpers');
const { parseFilter, rows, avitoPrice } = require('../src/elexport');
const { readXlsx } = require('../src/xlsx');

test('цена для Авито: наценка и округление вверх', () => {
  assert.equal(avitoPrice(79990, { pct: 0, round: 10 }), 79990);
  assert.equal(avitoPrice(79990, { pct: 5, round: 100 }), 84000);
  assert.equal(avitoPrice(1001, { pct: 0, round: 1 }), 1001);
  const f = parseFilter({ type: ['Смартфоны'], brand: 'Apple|Samsung', pct: '7,5', round: '500', stock: 'all' });
  assert.deepEqual([f.types, f.brands, f.pct, f.round, f.stock], [['Смартфоны'], ['Apple', 'Samsung'], 7.5, 500, 'all']);
  assert.equal(parseFilter({ round: '7', pct: '999' }).round, 10);
  assert.equal(parseFilter({ pct: '999' }).pct, 0);
});

test.describe('выгрузка электроники', () => {
  let shop; let owner;
  test.before(async () => {
    shop = await startShop('elexport', { PUBLIC_URL: 'https://shop.test' });
    await addProduct(shop.db, { sku: 'IP17P-256_1', name: 'Смартфон Apple iPhone 17 Pro 256GB eSIM Cosmic Orange', price: 119990, qty: 2 });
    await addProduct(shop.db, { sku: 'S25U-512_1', name: 'Смартфон Samsung Galaxy S25 Ultra 12/512GB Titanium Black', price: 99990, qty: 1 });
    await addProduct(shop.db, { sku: 'APP2_1', name: 'Наушники Apple AirPods Pro 2', price: 19990, qty: 0 });
    await addProduct(shop.db, { sku: 'JI2003_42', name: 'Кроссовки adidas Samba OG', price: 11990, qty: 1 });
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    shop.services.catalog.invalidate();
    await shop.services.catalog.ensure();
  });
  test.after(async () => { await shop.stop(); });

  test('таблица: только электроника, характеристики, цены, ссылка и фото', async () => {
    const t = rows(shop.services.catalog.models, parseFilter({}), { base: 'https://shop.test' });
    const head = t[0];
    for (const h of ['Категория', 'Бренд', 'Название', 'Память', 'Цвет', 'SIM', 'Цена на сайте, ₽', 'Цена для Авито, ₽', 'Ссылка на сайте', 'Фото']) assert.ok(head.includes(h), h);
    assert.equal(t.length, 3, 'два смартфона в наличии; наушники без наличия и кроссовки не попадают');
    const col = (r, h) => r[head.indexOf(h)];
    const ip = t.find((r) => /iPhone 17 Pro/.test(col(r, 'Название')));
    assert.match(col(ip, 'Категория'), /^Смартфон/);
    assert.equal(col(ip, 'Бренд'), 'Apple');
    assert.equal(col(ip, 'Память'), '256 ГБ');
    assert.match(col(ip, 'Цвет'), /Orange|Оранж/i);
    assert.equal(col(ip, 'Цена на сайте, ₽'), 119990);
    assert.match(col(ip, 'Ссылка на сайте'), /^https:\/\/shop\.test\/p\//);
    assert.match(col(ip, 'Фото'), /^https:\/\/shop\.test\/media\//);
    const onlySamsung = rows(shop.services.catalog.models, parseFilter({ brand: 'Samsung', pct: '10', round: '100' }));
    assert.equal(onlySamsung.length, 2);
    assert.equal(onlySamsung[1][onlySamsung[0].findIndex((h) => h.startsWith('Цена для Авито'))], 110000);
    assert.equal(rows(shop.services.catalog.models, parseFilter({ stock: 'all', type: 'Наушники' })).length, 2, 'с товарами не в наличии');
  });

  test('админка: страница с фильтрами и файл Excel', async () => {
    let t = (await owner.c.get('/admin/electronics')).text;
    assert.match(t, /href="\/admin\/electronics\/export"/);
    t = (await owner.c.get('/admin/electronics/export?brand=Apple')).text;
    assert.match(t, /Выгрузка электроники для Авито/);
    assert.match(t, /Что попадёт в таблицу: 1/);
    assert.match(t, /href="\/admin\/electronics\/export\.xlsx\?brand=Apple"/);
    const r = await fetch(`${shop.base}/admin/electronics/export.xlsx?brand=Apple`, { headers: { cookie: [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-disposition'), /elektronika-\d{4}-\d{2}-\d{2}\.xlsx/);
    const data = readXlsx(Buffer.from(await r.arrayBuffer()));
    assert.equal(data.length, 2);
    assert.match(String(data[1][3]), /iPhone 17 Pro/);
  });
});
