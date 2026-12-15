'use strict';
// «Все товары»: фильтр «Без цены» / «Без фото» в главной строке, быстрые кнопки с числами, выгрузка в Excel по фильтру.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, adminLogin, addProduct } = require('./helpers');
const { readXlsx } = require('../src/xlsx');

test.describe('фильтр без цены и без фото', () => {
  let shop; let owner;
  test.before(async () => {
    shop = await startShop('prodmiss');
    await addProduct(shop.db, { sku: 'FULL-1_42', name: 'Кроссовки Nike Dunk Low Panda', price: 11990, qty: 1 });
    await addProduct(shop.db, { sku: 'NOPR-1_42', name: 'Кроссовки adidas Samba OG', price: 0, qty: 1 });
    await addProduct(shop.db, { sku: 'NOPH-1_42', name: 'Кроссовки New Balance 530', price: 12990, qty: 1, photo: false });
    await addProduct(shop.db, { sku: 'NONE-1_42', name: 'Кеды Converse Chuck 70', price: 0, qty: 1, photo: false });
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); });
  const titles = (t) => ['Dunk Low', 'Samba', '530', 'Chuck 70'].filter((x) => new RegExp(`<b><a href="/admin/products/item[^"]*">[^<]*${x}`).test(t));

  test('быстрые кнопки с числами и фильтр в главной строке', async () => {
    const t = (await owner.c.get('/admin/products')).text;
    assert.match(t, /<select name="miss"/);
    assert.match(t, /Без цены <b>2<\/b>/);
    assert.match(t, /Без фото <b>2<\/b>/);
    assert.match(t, /Без цены и без фото <b>1<\/b>/);
    assert.deepEqual(titles(t).sort(), ['530', 'Chuck 70', 'Dunk Low', 'Samba']);
  });

  test('отбор: без цены, без фото, без того и другого, хотя бы одного', async () => {
    assert.deepEqual(titles((await owner.c.get('/admin/products?miss=noprice')).text).sort(), ['Chuck 70', 'Samba']);
    assert.deepEqual(titles((await owner.c.get('/admin/products?miss=nophoto')).text).sort(), ['530', 'Chuck 70']);
    assert.deepEqual(titles((await owner.c.get('/admin/products?miss=both')).text), ['Chuck 70']);
    assert.deepEqual(titles((await owner.c.get('/admin/products?miss=any')).text).sort(), ['530', 'Chuck 70', 'Samba']);
    const t = (await owner.c.get('/admin/products?miss=noprice')).text;
    assert.match(t, /btn--primary" href="\/admin\/products\?">Без цены/, 'активная кнопка снимает фильтр');
  });

  test('выгрузка в Excel по фильтру', async () => {
    const res = await fetch(`${shop.base}/admin/products.xlsx?miss=nophoto`, { headers: { cookie: [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    assert.equal(res.status, 200);
    const rows = readXlsx(Buffer.from(await res.arrayBuffer()));
    const name = rows[0].indexOf('Название');
    assert.deepEqual(rows.slice(1).map((r) => r[name]).sort(), ['Кеды Converse Chuck 70', 'Кроссовки New Balance 530']);
  });
});
