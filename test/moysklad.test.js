'use strict';
// МойСклад: склады, остатки, товары (поддельный API МойСклад) и отчёт «что выложено на сайт» в разделе «Склады».
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const zlib = require('node:zlib');
const { startShop, adminLogin, addProduct } = require('./helpers');
const { readXlsx } = require('../src/xlsx');

const S1 = '11111111-1111-1111-1111-111111111111';
const S2 = '22222222-2222-2222-2222-222222222222';
const id = (n) => `aaaaaaaa-aaaa-aaaa-aaaa-${String(n).padStart(12, '0')}`;
const href = (type, x) => `https://api.moysklad.ru/api/remap/1.2/entity/${type}/${x}`;

async function fakeMs() {
  const calls = [];
  const assortment = [
    { meta: { type: 'product', href: href('product', id(1)) }, id: id(1), name: 'Кроссовки Nike Dunk Low Panda', code: 'DL-1_42', article: 'DL-1', salePrices: [{ value: 1199000 }], images: { meta: { size: 2 } } },
    { meta: { type: 'product', href: href('product', id(2)) }, id: id(2), name: 'Кроссовки adidas Samba OG', code: '00002', article: 'SB-1', salePrices: [{ value: 0 }], images: { meta: { size: 0 } } },
    { meta: { type: 'product', href: href('product', id(3)) }, id: id(3), name: 'Кеды Converse Chuck 70', code: '00003', article: '', salePrices: [{ value: 899000 }], images: { meta: { size: 1 } } },
    { meta: { type: 'product', href: href('product', id(4)) }, id: id(4), name: 'Худи Stone Island Logo', code: '00004', article: 'HD-1', salePrices: [{ value: 2500000 }], images: { meta: { size: 1 } } },
    { meta: { type: 'variant', href: href('variant', id(5)) }, id: id(5), name: 'Кроссовки New Balance 530 White (43)', code: '00005', product: { meta: { href: href('product', id(6)) } }, salePrices: [], images: { meta: { size: 0 } } },
    { meta: { type: 'product', href: href('product', id(6)) }, id: id(6), name: 'Кроссовки New Balance 530 White', code: '00006', article: 'NB-1', salePrices: [{ value: 1299000 }], images: { meta: { size: 3 } } },
  ];
  const stock = [
    { assortmentId: id(1), storeId: S1, stock: 2 }, { assortmentId: id(2), storeId: S1, stock: 1 }, { assortmentId: id(3), storeId: S1, stock: 4 },
    { assortmentId: id(4), storeId: S2, stock: 1 }, { assortmentId: id(5), storeId: S2, stock: 1 }, { assortmentId: id(1), storeId: S2, stock: 0 },
  ];
  const mode = { token: 'ms-test-token' };
  const server = http.createServer((req, res) => {
    calls.push({ url: req.url, auth: req.headers.authorization, enc: req.headers['accept-encoding'] });
    const send = (status, obj) => { const body = zlib.gzipSync(JSON.stringify(obj)); res.writeHead(status, { 'content-type': 'application/json', 'content-encoding': 'gzip' }); res.end(body); };
    if (req.headers.authorization !== `Bearer ${mode.token}`) return send(401, { errors: [{ error: 'Ошибка аутентификации' }] });
    const u = new URL(req.url, 'http://x');
    if (u.pathname.endsWith('/entity/store')) return send(200, { rows: [{ id: S1, name: 'Основной склад' }, { id: S2, name: 'Шоурум' }, { id: id(99), name: 'Архив', archived: true }] });
    if (u.pathname.endsWith('/report/stock/bystore/current')) return send(200, stock);
    if (u.pathname.endsWith('/entity/assortment')) {
      const off = Number(u.searchParams.get('offset')); const lim = Number(u.searchParams.get('limit'));
      return send(200, { rows: assortment.slice(off, off + lim) });
    }
    send(404, { errors: [{ error: 'нет' }] });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { calls, mode, url: `http://127.0.0.1:${server.address().port}/api/remap/1.2`, close: () => new Promise((r) => server.close(r)) };
}

test.describe('МойСклад в разделе «Склады»', () => {
  let shop; let ms; let owner;
  test.before(async () => {
    ms = await fakeMs();
    shop = await startShop('moysklad', { MOYSKLAD_TOKEN: 'ms-test-token', MOYSKLAD_API_URL: ms.url }, { app: { moyskladGapMs: 0 } });
    await addProduct(shop.db, { sku: 'DL-1_42', name: 'Кроссовки Nike Dunk Low Panda', price: 11990, qty: 1 });          // по коду = артикул размера
    await addProduct(shop.db, { sku: 'SB-1_40', name: 'Кроссовки adidas Samba OG', price: 12990, qty: 0 });              // по артикулу модели, на сайте нет в наличии
    await addProduct(shop.db, { sku: 'HD-1_M', name: 'Худи Stone Island Logo', price: 25000, qty: 1, photo: false });    // скрыт: нет фото
    await addProduct(shop.db, { sku: 'NB530-W_43', name: 'Кроссовки New Balance 530 White', price: 12990, qty: 1 });      // по названию (модификация с размером)
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); await ms.close(); });

  test('запросы к МойСклад: токен, gzip, ассортимент постранично', async () => {
    await shop.services.moysklad.refresh();
    const st = shop.services.moysklad.status();
    assert.equal(st.error, '');
    assert.ok(ms.calls.every((c) => c.auth === 'Bearer ms-test-token' && /gzip/.test(c.enc)));
    assert.ok(ms.calls.some((c) => /entity\/assortment\?limit=1000&offset=0/.test(c.url)));
    const d = shop.services.moysklad.data();
    assert.deepEqual(d.stores.map((s) => s.name), ['Основной склад', 'Шоурум'], 'архивный склад не нужен');
    assert.equal(d.assortment.get(id(5)).article, 'NB-1', 'у модификации артикул товара');
    assert.equal(d.assortment.get(id(5)).photos, 3);
    assert.equal(d.assortment.get(id(1)).price, 11990);
  });

  test('сводка по складам МойСклад и статус на сайте', async () => {
    const t = (await owner.c.get('/admin/stock/ms')).text;
    assert.match(t, /<b>Основной склад<\/b><\/a><\/td><td>3<\/td><td>7<\/td>/);
    assert.match(t, /<b>Шоурум<\/b><\/a><\/td><td>2<\/td><td>2<\/td>/);
    const row = (name) => new RegExp(`<td>${name}</td>[\\s\\S]*?</tr>`).exec(t)[0];
    assert.match(row('Кроссовки Nike Dunk Low Panda'), /chip--green">да/);
    assert.match(row('Кроссовки adidas Samba OG'), /на сайте нет в наличии/);
    assert.match(row('Кроссовки adidas Samba OG'), /<span class="warn">нет<\/span><\/td><td><span class="warn">нет/, 'нет цены и фото в МойСклад');
    assert.match(row('Кеды Converse Chuck 70'), /нет на сайте \(не найден/);
    assert.match(row('Худи Stone Island Logo'), /на сайте нет фото/);
    assert.match(row('Кроссовки New Balance 530 White \\(43\\)'), /chip--green">да/, 'модификация найдена по названию');
  });

  test('фильтры и выгрузка в Excel', async () => {
    let t = (await owner.c.get(`/admin/stock/ms?store=${S2}`)).text;
    assert.match(t, /Худи Stone Island/); assert.doesNotMatch(t, /<td>Кеды Converse/);
    t = (await owner.c.get('/admin/stock/ms?issue=notfound')).text;
    assert.match(t, /<td>Кеды Converse Chuck 70<\/td>/); assert.doesNotMatch(t, /<td>Кроссовки Nike Dunk/);
    const res = await fetch(`${shop.base}/admin/stock/ms.xlsx?issue=noprice`, { headers: { cookie: [...owner.c.jar].map(([k, v]) => `${k}=${v}`).join('; ') } });
    assert.equal(res.status, 200);
    const rows = readXlsx(Buffer.from(await res.arrayBuffer()));
    assert.equal(rows[0][0], 'Склад МойСклад');
    assert.deepEqual(rows.slice(1).map((r) => r[3]), ['Кроссовки adidas Samba OG']);
  });

  test('неверный токен - понятная ошибка; без токена - инструкция', async () => {
    ms.mode.token = 'other';
    await shop.services.moysklad.refresh();
    assert.match(shop.services.moysklad.status().error, /не принял токен/);
    ms.mode.token = 'ms-test-token';
    const plain = await startShop('moysklad2');
    try {
      const o = await adminLogin(plain.base, 'owner1', 'owner-pass-123');
      assert.match((await o.c.get('/admin/stock/ms')).text, /МойСклад не подключён[\s\S]*MOYSKLAD_TOKEN/);
    } finally { await plain.stop(); }
  });
});
