'use strict';
// Сверка с Авито: файл автозагрузки, сопоставление объявлений с электроникой сайта, новые цены в том же файле, три отчёта.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, adminLogin, addProduct } = require('./helpers');
const { writeXlsx, readXlsx } = require('../src/xlsx');
const { parseAvito, avitoPriceOf } = require('../src/avito');

const HEAD = ['Уникальный идентификатор объявления', 'Способ размещения', 'Номер объявления на Авито', 'Адрес', 'Название объявления', 'Описание объявления', 'Категория', 'Цена',
  'Производитель', 'Модель', 'Встроенная память', 'SIM-карты', 'Цвет', 'Оперативная память', 'AvitoStatus'];
const row = (id, title, price, brand, model, mem, sim, color, ram = '') => [id, 'Package', `86${id.length}000`, 'Москва', title, 'Описание', 'Телефоны', price, brand, model, mem, sim, color, ram, 'Активно'];
function avitoFile() {
  return writeXlsx([
    ['Электроника - Телефоны - Мобильные телефоны'],
    HEAD,
    HEAD.map(() => 'Обязательный'),
    HEAD.map(() => 'Подробнее о параметре'),
    row('TS-IP17P-256-OR', 'iPhone 17 Pro, 256 ГБ, eSIM', 125000, 'Apple', 'iPhone 17 Pro', '256 ГБ', 'Только eSIM', 'оранжевый'),
    row('TS-IP17P-256-BL', 'iPhone 17 Pro, 256 ГБ, eSIM', 120000, 'Apple', 'iPhone 17 Pro', '256 ГБ', 'Только eSIM', 'синий'),
    row('TS-S25U-512', 'Samsung Galaxy S25 Ultra, 12/512 ГБ, 2 SIM', 99990, 'Samsung', 'Galaxy S25 Ultra', '512 ГБ', '2 SIM', 'черный', '12 ГБ'),
    row('TS-S25-256', 'Samsung Galaxy S25, 12/256 ГБ', 70000, 'Samsung', 'Galaxy S25', '256 ГБ', '', 'черный', '12 ГБ'),
    row('TS-PIX10', 'Google Pixel 10, 128 ГБ', 50000, 'Google', 'Pixel 10', '128 ГБ', '', 'черный'),
  ], { sheet: 'Телефоны-Мобильные телефоны' });
}

test('файл Авито: объявления, ячейка цены, подсказки пропускаются', () => {
  const p = parseAvito(avitoFile());
  assert.equal(p.listings.length, 5);
  assert.deepEqual([p.listings[0].ref, p.listings[0].price, p.listings[0].model], ['H5', 125000, 'iPhone 17 Pro']);
  assert.equal(avitoPriceOf(119990, { pct: 5, round: 100 }), 126000);
  assert.equal(parseAvito(Buffer.from('нет')), null);
});

test.describe('сверка с Авито', () => {
  let shop; let owner;
  const cookie = () => [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  test.before(async () => {
    shop = await startShop('avito', { PUBLIC_URL: 'https://shop.test' });
    await addProduct(shop.db, { sku: 'IP17P-256-OR_1', name: 'Смартфон Apple iPhone 17 Pro 256GB eSIM Cosmic Orange', price: 119990, qty: 2 });
    await addProduct(shop.db, { sku: 'IP17P-256-BL_1', name: 'Смартфон Apple iPhone 17 Pro 256GB eSIM Deep Blue', price: 120000, qty: 1 });
    await addProduct(shop.db, { sku: 'S25U-512_1', name: 'Смартфон Samsung Galaxy S25 Ultra 12/512GB Black', price: 95990, qty: 0 });
    await addProduct(shop.db, { sku: 'APP3_1', name: 'Наушники Apple AirPods Pro 3', price: 24990, qty: 3 });
    await addProduct(shop.db, { sku: 'JI2003_42', name: 'Кроссовки adidas Samba OG', price: 11990, qty: 1 });
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); });

  test('загрузка файла: новые цены и три отчёта', async () => {
    assert.match((await owner.c.get('/admin/electronics')).text, /href="\/admin\/electronics\/avito"/);
    const up = await fetch(`${shop.base}/admin/electronics/avito?pct=0&round=1`, { method: 'POST', headers: { cookie: cookie(), 'x-csrf-token': owner.csrf, accept: 'application/json' }, body: avitoFile() });
    const j = await up.json();
    assert.equal(j.ok, true, JSON.stringify(j));
    assert.equal(j.reload, true, 'страница обновится сама: итог и файлы - в «Последних сверках»');
    const page = (await owner.c.get('/admin/electronics/avito')).text;
    assert.match(page, /объявлений 5: изменено <b>1<\/b>, не тронуто 4; нет на Авито 1/);
    const id = /\/admin\/electronics\/avito\/(\d+)\/file\.xlsx/.exec(page)[1];
    const get = async (k) => readXlsx(Buffer.from(await (await fetch(`${shop.base}/admin/electronics/avito/${id}/${k}.xlsx`, { headers: { cookie: cookie() } })).arrayBuffer()));
    // файл для Авито: тот же, поменялась только цена оранжевого iPhone
    const file = await get('file');
    assert.equal(file.length, 9);
    assert.deepEqual(file.slice(4).map((r) => Number(r[7])), [119990, 120000, 99990, 70000, 50000]);
    assert.equal(file[4][4], 'iPhone 17 Pro, 256 ГБ, eSIM');
    const changed = await get('changed');
    assert.equal(changed.length, 2);
    assert.deepEqual([changed[1][0], changed[1][3], Number(changed[1][6]), Number(changed[1][7])], ['Телефоны', 'TS-IP17P-256-OR', 125000, 119990]);
    const same = Object.fromEntries((await get('same')).slice(1).map((r) => [r[3], r[7]]));
    assert.equal(same['TS-IP17P-256-BL'], 'цена уже как на сайте');
    assert.equal(same['TS-S25U-512'], 'на сайте нет в наличии');
    assert.equal(same['TS-S25-256'], 'нет на сайте', 'S25 - не S25 Ultra');
    assert.equal(same['TS-PIX10'], 'нет на сайте');
    const missing = await get('missing');
    assert.equal(missing.length, 2, 'только AirPods: кроссовки - не электроника');
    assert.match(missing[1][3], /AirPods Pro 3/);
    assert.equal(missing[1][0], 'Наушники');
    // по категориям: файл только с этой категорией
    const cat = readXlsx(Buffer.from(await (await fetch(`${shop.base}/admin/electronics/avito/${id}/missing.xlsx?cat=${encodeURIComponent('Наушники')}`, { headers: { cookie: cookie() } })).arrayBuffer()));
    assert.equal(cat.length, 2);
    const none = readXlsx(Buffer.from(await (await fetch(`${shop.base}/admin/electronics/avito/${id}/same.xlsx?cat=${encodeURIComponent('Нет такой')}`, { headers: { cookie: cookie() } })).arrayBuffer()));
    assert.equal(none.length, 1, 'только заголовок');
  });

  test('несколько похожих товаров с разной ценой: правило «дороже», «дешевле» или не трогать', async () => {
    const { reconcile, indexSite, findSite } = require('../src/avito');
    const { parseSpecs } = require('../src/specs');
    const mk = (key, fullName, price) => ({ key, brand: 'JBL', fullName, title: fullName, price, inStock: true, dept: 'electronics', type: 'Колонки и звук', specs: parseSpecs({ title: fullName }), slug: key });
    const idx = indexSite([mk('a', 'Колонка JBL Charge 6', 15000), mk('b', 'Портативная колонка JBL Charge 6', 16000)]);
    const l = { brand: 'JBL', model: '', title: 'JBL Charge 6', mem: '', ram: '', sim: '', color: '' };
    assert.equal(findSite(l, idx, { pick: 'max' }).price, 16000);
    assert.equal(findSite(l, idx, { pick: 'min' }).price, 15000);
    assert.equal(findSite(l, idx, { pick: 'avg' }).price, 15500);
    assert.match(findSite(l, idx, { pick: '' }).reason, /несколько похожих/);
    assert.match(findSite(l, idx, { pick: 'max' }).note, /взята цена «дороже»/);
    assert.equal(typeof reconcile, 'function');
  });

  test('наценка и округление; не файл Авито - ошибка', async () => {
    const up = await fetch(`${shop.base}/admin/electronics/avito?pct=5&round=100`, { method: 'POST', headers: { cookie: cookie(), 'x-csrf-token': owner.csrf, accept: 'application/json' }, body: avitoFile() });
    assert.equal((await up.json()).ok, true);
    assert.match((await owner.c.get('/admin/electronics/avito')).text, /наценка 5% · округление до 100 ₽<\/small><\/td>\s*<td>объявлений 5: изменено <b>2<\/b>/);
    const bad = await fetch(`${shop.base}/admin/electronics/avito`, { method: 'POST', headers: { cookie: cookie(), 'x-csrf-token': owner.csrf, accept: 'application/json' }, body: writeXlsx([['a', 'b'], ['1', '2']]) });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /нет объявлений/);
  });
});
