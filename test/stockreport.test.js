'use strict';
// «Склады»: по каждому складу - выложено ли на сайт и почему нет; фильтры, выгрузка в Excel, доступ.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, adminLogin, addAdmin, addProduct } = require('./helpers');
const { readXlsx, writeXlsx } = require('../src/xlsx');

test.describe('отчёт по складам', () => {
  let shop; let owner; let manager; let editor;
  test.before(async () => {
    shop = await startShop('stockrep');
    await shop.db.query("INSERT INTO warehouses (name) VALUES ('Шоурум')");
    await addProduct(shop.db, { sku: 'OK-1_42', name: 'Кроссовки Nike Dunk Low Panda', price: 11990, qty: 2 });
    await addProduct(shop.db, { sku: 'NOPH-1_42', name: 'Кроссовки adidas Samba OG', price: 12990, qty: 1, photo: false });
    await addProduct(shop.db, { sku: 'NOPR-1_43', name: 'Кроссовки New Balance 530', price: 0, qty: 1 });
    await addProduct(shop.db, { sku: 'NONAME-1_40', name: 'NONAME-1_40', price: 9000, qty: 1 });
    await addProduct(shop.db, { sku: 'OK-1_43 б/к', name: 'Кроссовки Nike Dunk Low Panda', price: 9990, qty: 1 });      // пометка «без коробки»
    const id = (await addProductRet(shop.db, { sku: 'SHOW-1_44', name: 'Кроссовки Nike Air Force 1', price: 10990, qty: 0 }));
    await shop.db.query('INSERT INTO stock (product_id, warehouse_id, quantity) VALUES ($1, 2, 3)', [id]);         // только в шоуруме
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    await addAdmin(shop.db, 'mgs', 'manager'); await addAdmin(shop.db, 'eds', 'editor');
    manager = await adminLogin(shop.base, 'mgs', 'pass-12345');
    editor = await adminLogin(shop.base, 'eds', 'pass-12345');
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); });
  async function addProductRet(db, p) { await addProduct(db, p); return (await db.query('SELECT id FROM products WHERE sku = $1', [p.sku])).rows[0].id; }

  test('сводка по складам и причины, почему не выложено', async () => {
    const t = (await owner.c.get('/admin/stock')).text;
    assert.match(t, /<b>Основной<\/b><\/a><\/td><td>5<\/td><td>6<\/td>/, 'Основной: 5 позиций, 6 пар');
    assert.match(t, /<b>Шоурум<\/b><\/a><\/td><td>1<\/td><td>3<\/td>/);
    const row = (sku) => new RegExp(`<code>${sku.replace(/[/]/g, '\\/')}</code>[\\s\\S]*?</tr>`).exec(t)[0];
    assert.match(row('OK-1_42'), /chip--green">да/);
    assert.match(row('NOPH-1_42'), /нет фото/);
    assert.match(row('NOPR-1_43'), /нет цены/);
    assert.match(row('NONAME-1_40'), /нет названия/);
    assert.match(row('OK-1_43 б/к'), /размер с пометкой/);
    assert.match(row('SHOW-1_44'), /chip--green">да/);
    assert.match(t, /<td>Шоурум<\/td><td><code>SHOW-1_44<\/code>/);
  });

  test('фильтры: склад и «не выложены»; выгрузка в Excel по тем же условиям', async () => {
    let t = (await owner.c.get('/admin/stock?wh=2')).text;
    assert.match(t, /SHOW-1_44/); assert.doesNotMatch(t, /<code>OK-1_42/);
    t = (await owner.c.get('/admin/stock?issue=notshown')).text;
    assert.doesNotMatch(t, /<code>OK-1_42</); assert.match(t, /<code>NOPH-1_42</);
    t = (await owner.c.get('/admin/stock?issue=nophoto')).text;
    assert.match(t, /<code>NOPH-1_42</); assert.doesNotMatch(t, /<code>NOPR-1_43</);
    const res = await fetch(`${shop.base}/admin/stock.xlsx?wh=1&issue=notshown`, { headers: { cookie: [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /sklady-sklad1-notshown-/);
    const rows = readXlsx(Buffer.from(await res.arrayBuffer()));
    assert.deepEqual(rows[0].slice(0, 4), ['Склад', 'Артикул', 'Модель (код)', 'Размер']);
    const skus = rows.slice(1).map((r) => r[1]).sort();
    assert.deepEqual(skus, ['NONAME-1_40', 'NOPH-1_42', 'NOPR-1_43', 'OK-1_43 б/к']);
    assert.ok(rows.slice(1).every((r) => /^нет: /.test(r[9])));
  });

  test('файл «Склады» с исправленными ценами загружается в «Все товары»: только цены, одна цена на модель', async () => {
    await addProduct(shop.db, { sku: 'NOPR-1_44', name: 'Кроссовки New Balance 530', price: 0, qty: 1 });   // второй размер той же модели
    shop.services.catalog.invalidate();
    const cookie = [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(`${shop.base}/admin/stock.xlsx?issue=notshown`, { headers: { cookie } });
    const rows = readXlsx(Buffer.from(await res.arrayBuffer()));
    const P = rows[0].indexOf('Цена');
    for (const r of rows.slice(1)) if (r[1] === 'NOPR-1_43') r[P] = 13490;            // поправили цену только у одного размера
    const up = await fetch(`${shop.base}/admin/products/import`, { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream', 'x-csrf-token': owner.csrf, accept: 'application/json' }, body: writeXlsx(rows) });
    const j = await up.json();
    assert.equal(up.status, 200, JSON.stringify(j));
    await shop.services.catalog.ensure();
    const m = shop.services.catalog.byKey.get('NOPR-1');
    assert.equal(m.price, 13490, 'новая цена у всей модели');
    assert.ok(!m.hidden, 'теперь на сайте');
    assert.equal((await shop.db.query("SELECT COUNT(*)::int AS n FROM webshop.own_products")).rows[0].n, 0, 'своих товаров не создано');
    assert.ok(JSON.stringify(j).includes('NONAME-1'), 'про модель без названия - понятная ошибка');
  });

  test('файл «Склады» с названиями для моделей без названия: название сайта, затем цена; склад не меняется', async () => {
    const cookie = [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(`${shop.base}/admin/stock.xlsx?issue=noname`, { headers: { cookie } });
    const rows = readXlsx(Buffer.from(await res.arrayBuffer()));
    assert.deepEqual(rows.slice(1).map((r) => r[1]), ['NONAME-1_40']);
    const N = rows[0].indexOf('Название'); const P = rows[0].indexOf('Цена');
    rows[1][N] = 'Кроссовки Nike Air Max 90 Triple White'; rows[1][P] = 14990;
    const up = await fetch(`${shop.base}/admin/products/import`, { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream', 'x-csrf-token': owner.csrf, accept: 'application/json' }, body: writeXlsx(rows) });
    const j = await up.json();
    assert.equal(up.status, 200, JSON.stringify(j));
    assert.match(j.report, /Названия заданы у моделей без названия: 1/);
    await shop.services.catalog.ensure();
    const m = shop.services.catalog.byKey.get('NONAME-1');
    assert.ok(m, 'модель появилась в каталоге');
    assert.equal(m.fullName, 'Кроссовки Nike Air Max 90 Triple White');
    assert.equal(m.brand, 'Nike');
    assert.equal(m.price, 14990);
    assert.ok(!m.hidden);
    assert.equal((await shop.db.query("SELECT name FROM products WHERE sku = 'NONAME-1_40'")).rows[0].name, 'NONAME-1_40', 'таблица склада не меняется');
    const t = (await owner.c.get('/admin/stock')).text;
    assert.match(/<code>NONAME-1_40<\/code>[\s\S]*?<\/tr>/.exec(t)[0], /chip--green">да/);
  });

  test('загрузка в «Склады» по выбранному складу: применяются только строки этого склада', async () => {
    const page = (await owner.c.get('/admin/stock?wh=2')).text;
    assert.match(page, /Загрузить исправленный файл - склад «Шоурум»/);
    assert.match(page, /action="\/admin\/products\/import\?wh=%D0%A8%D0%BE%D1%83%D1%80%D1%83%D0%BC"/);
    assert.doesNotMatch((await manager.c.get('/admin/stock')).text, /Загрузить исправленный файл/, 'менеджер загружать не может');
    const cookie = [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const rows = readXlsx(Buffer.from(await (await fetch(`${shop.base}/admin/stock.xlsx`, { headers: { cookie } })).arrayBuffer()));
    const P = rows[0].indexOf('Цена');
    for (const r of rows.slice(1)) { if (r[1] === 'SHOW-1_44') r[P] = 15990; if (r[1] === 'OK-1_42') r[P] = 1990; }
    const up = await fetch(`${shop.base}/admin/products/import?wh=${encodeURIComponent('Шоурум')}&prices=1`, { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream', 'x-csrf-token': owner.csrf, accept: 'application/json' }, body: writeXlsx(rows) });
    const j = await up.json();
    assert.equal(up.status, 200, JSON.stringify(j));
    assert.match(j.report, /Склад «Шоурум»: строк этого склада 1, строки других складов пропущены/);
    await shop.services.catalog.ensure();
    assert.equal(shop.services.catalog.byKey.get('SHOW-1').price, 15990);
    assert.equal(shop.services.catalog.byKey.get('OK-1').price, 11990, 'другой склад не тронут');
  });

  test('доступ: владелец, менеджер и контент-менеджер', async () => {
    assert.equal((await manager.c.get('/admin/stock')).status, 200);
    assert.equal((await editor.c.get('/admin/stock')).status, 200);
    assert.match((await owner.c.get('/admin')).text, /href="\/admin\/stock"/);
  });
});
