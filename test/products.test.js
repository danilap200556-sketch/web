'use strict';
// Раздел «Все товары»: общий список, цены, фото, выгрузка и загрузка Excel и ZIP.
const test = require('node:test');
const assert = require('node:assert/strict');
const { zipSync, unzipSync } = require('fflate');
const { startShop, adminLogin, addAdmin, addProduct, jpeg, client } = require('./helpers');
const { writeXlsx, readXlsx, cellDate } = require('../src/xlsx');
const { isPrivateIp, fetchPhoto, PhotoFetchError } = require('../src/photofetch');
const { SITE_PHOTO_BASE, OWN_BASE } = require('../src/ext');

test('xlsx: запись и чтение, числа, переносы строк, спецсимволы; даты в разных видах', () => {
  const buf = writeXlsx([['Код', 'Цена', 'Фото'], ['own:1', 12990, 'https://a/1.jpg\nhttps://a/2.jpg'], ['x & <y> "z"', 0.1 + 0.2, '']], { widths: [10, 10, 40] });
  assert.deepEqual(readXlsx(buf), [['Код', 'Цена', 'Фото'], ['own:1', '12990', 'https://a/1.jpg\nhttps://a/2.jpg'], ['x & <y> "z"', '0.3']]);
  assert.equal(readXlsx(Buffer.from('id;Цена\n1;2')), null, 'CSV - не xlsx');
  assert.equal(cellDate('31.12.2026'), '2026-12-31');
  assert.equal(cellDate('2026-12-31'), '2026-12-31');
  assert.equal(cellDate('46037'), '2026-01-15', 'число дней Excel');
  assert.equal(cellDate(''), '');
  assert.equal(cellDate('2026-02-30'), null);
  assert.equal(cellDate('завтра'), null);
});

test('фото по ссылке: внутренние адреса запрещены', async () => {
  for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.5', '172.20.0.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1', '100.64.0.1']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['8.8.8.8', '77.88.55.88', '2a02:6b8::2:242']) assert.equal(isPrivateIp(ip), false, ip);
  for (const url of ['http://127.0.0.1:5432/', 'http://localhost/x.jpg', 'file:///etc/passwd', 'ftp://example.com/a.jpg', 'http://user:pw@example.com/a.jpg']) {
    await assert.rejects(fetchPhoto(url), PhotoFetchError, url);
  }
});

test.describe('«Все товары» в админке', () => {
  let shop, owner, editor, manager, ext1, ext2, whKey;
  const fetched = [];
  // Поддельное скачивание фото по ссылкам: «good» - картинка, «page» - страница, остальное - ошибка
  const photoFetch = async (url) => {
    fetched.push(url);
    if (/good/.test(url)) return jpeg(/red/.test(url) ? '#ff0000' : '#00ff00');
    if (/page/.test(url)) return Buffer.from('<html></html>');
    throw new PhotoFetchError('сайт ответил ошибкой 404');
  };
  const cookieOf = (a) => [...a.c.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const raw = async (a, path, body, type = 'application/octet-stream') => {
    const res = await fetch(`${shop.base}${path}`, { method: 'POST', headers: { cookie: cookieOf(a), 'content-type': type, 'x-csrf-token': a.csrf, accept: 'application/json' }, body });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const download = async (a, path) => {
    const res = await fetch(`${shop.base}${path}`, { headers: { cookie: cookieOf(a) }, redirect: 'manual' });
    return { status: res.status, type: res.headers.get('content-type') || '', buf: Buffer.from(await res.arrayBuffer()), location: res.headers.get('location') };
  };
  const model = async (key) => { shop.services.catalog.invalidate(); await shop.services.catalog.ensure(); return shop.services.catalog.byKey.get(key); };
  const rows = async (sql, p = []) => (await shop.db.query(sql, p)).rows;

  test.before(async () => {
    shop = await startShop('products', { PARTNER_SYNC: 'on', PARTNER_AUTOSTART: 'off', PUBLIC_URL: 'https://shop.test' }, { app: { photoFetch } });
    await addProduct(shop.db, { sku: 'PRD-1_42', name: 'Кроссовки Puma Speedcat', price: 9990, qty: 3 });
    await addProduct(shop.db, { sku: 'PRD-1_43', name: 'Кроссовки Puma Speedcat', price: 9990, qty: 1, photo: false });
    await addProduct(shop.db, { sku: 'PRD-2_M', name: 'Худи Stone Island', price: 25000, qty: 2 });
    const add = async (path, title, price) => (await shop.db.query(
      "INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ('sergeev', $1, 'tekhnika-apple', $2, $3, true, '[\"https://x.test/a.jpg\"]'::jsonb) RETURNING id", [path, title, price])).rows[0].id;
    ext1 = await add('product/iphone-17', 'Смартфон Apple iPhone 17 256GB', 100000);
    ext2 = await add('product/airpods-4', 'Наушники Apple AirPods 4', 15000);
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    await addAdmin(shop.db, 'edp', 'editor'); await addAdmin(shop.db, 'mgp', 'manager');
    editor = await adminLogin(shop.base, 'edp', 'pass-12345'); manager = await adminLogin(shop.base, 'mgp', 'pass-12345');
    await shop.services.catalog.ensure();
    whKey = shop.services.catalog.allModels.find((m) => !m.own && !m.ext && /Speedcat/.test(m.fullName || m.title)).key;
  });
  test.after(async () => { await shop.stop(); });

  test('доступ и список: склад, электроника, отбор по источнику', async () => {
    assert.equal((await manager.c.get('/admin/products')).status, 403);
    assert.equal((await editor.c.get('/admin/products')).status, 200);
    const page = (await owner.c.get('/admin/products')).text;
    assert.match(page, /Все товары/);
    assert.match(page, /Speedcat/);
    assert.match(page, /iPhone 17/);
    assert.match(page, /Выгрузить в Excel/);
    const only = (await owner.c.get('/admin/products?kind=ext')).text;
    assert.match(only, /iPhone 17/);
    assert.doesNotMatch(only, /Speedcat/);
    assert.doesNotMatch((await owner.c.get('/admin/products?q=airpods')).text, /iPhone 17/);
  });

  test('цены в списке: склад (site_prices), электроника (ручная цена); редактор цены склада не меняет', async () => {
    const page = (await owner.c.get('/admin/products?q=speedcat')).text;
    const keys = JSON.parse(/name="keys" value="([^"]+)"/.exec(page)[1].replace(/&quot;/g, '"'));
    assert.deepEqual(keys, [whKey]);
    let r = await owner.c.post('/admin/products/prices', { _csrf: owner.csrf, keys: JSON.stringify(keys), p_0: '8 990', s_0: '7990', back: '/admin/products' });
    assert.equal(r.status, 302);
    let sp = (await rows('SELECT price::float8 AS p, sale_price::float8 AS s FROM site_prices WHERE model_key = $1', [whKey]))[0];
    assert.deepEqual([sp.p, sp.s], [8990, 7990]);
    assert.equal((await model(whKey)).price, 7990);

    const eKey = (await model(`ext:product/iphone-17`)).key;
    r = await owner.c.post('/admin/products/prices', { _csrf: owner.csrf, keys: JSON.stringify([eKey]), p_0: '99990', back: '/admin/products' });
    assert.equal(r.status, 302);
    assert.equal(Number((await rows('SELECT manual_price FROM webshop.ext_prices WHERE ext_id = $1', [ext1]))[0].manual_price), 99990);
    assert.equal((await model(eKey)).price, 99990);
    r = await owner.c.post('/admin/products/prices', { _csrf: owner.csrf, keys: JSON.stringify([eKey]), p_0: '', back: '/admin/products' });
    assert.equal((await rows('SELECT 1 FROM webshop.ext_prices WHERE ext_id = $1', [ext1])).length, 0, 'пустая ручная цена - строка не нужна');

    assert.doesNotMatch((await editor.c.get('/admin/products?q=speedcat')).text, /name="p_0"/, 'у редактора нет поля цены склада');
    await editor.c.post('/admin/products/prices', { _csrf: editor.csrf, keys: JSON.stringify([whKey]), p_0: '1', back: '/admin/products' });
    sp = (await rows('SELECT price::float8 AS p FROM site_prices WHERE model_key = $1', [whKey]))[0];
    assert.equal(sp.p, 8990, 'редактор не меняет цену склада');
  });

  test('фото товара склада: своё фото заменяет фото склада, главное, удаление, возврат фото склада', async () => {
    const before = await model(whKey);
    assert.equal(before.sitePhotos, false);
    assert.equal(before.photos.length, 1);
    const src = before.photos[0];
    const up = await raw(owner, `/admin/products/item/photos?key=${encodeURIComponent(whKey)}`, await jpeg('#ff0000'), 'image/jpeg');
    assert.equal(up.status, 200, JSON.stringify(up.json));
    let m = await model(whKey);
    assert.equal(m.sitePhotos, true);
    assert.equal(m.photos.length, 2, 'фото склада скопировано, новое добавлено в конец');
    assert.ok(m.photos.every((id) => id >= SITE_PHOTO_BASE));
    assert.deepEqual(m.sourcePhotos, [src]);
    const img = await fetch(`${shop.base}/media/p/${m.photos[1]}/360.jpg`);
    assert.equal(img.status, 200);
    assert.match(img.headers.get('content-type'), /image\//);
    assert.match((await client(shop.base).get(`/p/${m.slug}`)).text, new RegExp(`/media/p/${m.photos[0]}/`), 'на витрине своё фото');

    let r = await owner.c.post('/admin/products/item/photo-cover', { _csrf: owner.csrf, key: whKey, id: String(m.photos[1]) });
    assert.equal(r.status, 302);
    const second = m.photos[1];
    m = await model(whKey);
    assert.equal(m.cover, second, 'второе фото стало главным без копирования');
    r = await owner.c.post('/admin/products/item/photo-delete', { _csrf: owner.csrf, key: whKey, id: String(m.photos[1]) });
    m = await model(whKey);
    assert.deepEqual(m.photos, [second]);

    // «Заменить все»: первый файл пачки (seq=0) убирает старые фото, второй (seq=1) добавляется к нему
    await raw(owner, `/admin/products/item/photos?key=${encodeURIComponent(whKey)}&replace=1&seq=0`, await jpeg('#0000ff'), 'image/jpeg');
    await raw(owner, `/admin/products/item/photos?key=${encodeURIComponent(whKey)}&replace=1&seq=1`, await jpeg('#00ffff'), 'image/jpeg');
    m = await model(whKey);
    assert.equal(m.photos.length, 2);
    assert.ok(!m.photos.includes(second));

    assert.equal((await raw(owner, `/admin/products/item/photos?key=${encodeURIComponent(whKey)}`, Buffer.from('not an image'))).status, 400);
    assert.equal((await raw(manager, `/admin/products/item/photos?key=${encodeURIComponent(whKey)}`, await jpeg())).status, 403);

    r = await owner.c.post('/admin/products/item/photos-reset', { _csrf: owner.csrf, key: whKey });
    m = await model(whKey);
    assert.equal(m.sitePhotos, false);
    assert.deepEqual(m.photos, [src]);
    assert.equal((await rows('SELECT COUNT(*)::int AS n FROM webshop.model_photos WHERE model_key = $1', [whKey]))[0].n, 0);
  });

  test('страница товара: цена и скидка с датами; у электроники только ручная цена; свой товар ведёт в «Свои товары»', async () => {
    const page = (await owner.c.get(`/admin/products/item?key=${encodeURIComponent(whKey)}`)).text;
    assert.match(page, /Цена и скидка/);
    let r = await owner.c.post('/admin/products/item/price', { _csrf: owner.csrf, key: whKey, price: '9500', sale: '9000', from: '2026-01-01', to: '2099-12-31' });
    assert.equal(r.status, 302);
    const sp = (await rows("SELECT price::float8 AS p, sale_price::float8 AS s, to_char(sale_to, 'YYYY-MM-DD') AS t FROM site_prices WHERE model_key = $1", [whKey]))[0];
    assert.deepEqual([sp.p, sp.s, sp.t], [9500, 9000, '2099-12-31']);
    r = await owner.c.post('/admin/products/item/price', { _csrf: owner.csrf, key: whKey, price: '100', sale: '200', from: '', to: '' });
    assert.match(decodeURIComponent(r.headers.get('set-cookie') || ''), /меньше обычной|aflash/);
    const ep = (await owner.c.get('/admin/products/item?key=ext%3Aproduct%2Fairpods-4')).text;
    assert.match(ep, /Ручная цена/);
    assert.doesNotMatch(ep, /name="sale"/);
    assert.equal((await owner.c.get('/admin/products/item?key=nope')).status, 404);
  });

  const exportRows = async (q = '') => {
    const x = await download(owner, `/admin/products.xlsx${q}`);
    assert.equal(x.status, 200);
    assert.match(x.type, /spreadsheetml/);
    return readXlsx(x.buf);
  };

  test('выгрузка в Excel: все колонки, цены, ссылки на фото, имя для архива', async () => {
    const t = await exportRows();
    assert.deepEqual(t[0].slice(0, 7), ['Код', 'Тип', 'Раздел', 'Бренд', 'Название', 'Артикул', 'Цена']);
    const H = (name) => t[0].indexOf(name);
    const wh = t.find((r) => r[0] === whKey);
    assert.ok(wh, 'строка модели склада');
    assert.equal(wh[H('Цена')], '9500');
    assert.equal(wh[H('Цена со скидкой')], '9000');
    assert.equal(wh[H('Скидка по')], '2099-12-31');
    assert.match(wh[H('Фото')], /^https:\/\/shop\.test\/media\/p\/\d+\/1280\.jpg$/);
    assert.equal(wh[H('Имя в архиве фото')], 'PRD-1');
    const e = t.find((r) => r[0] === 'ext:product/iphone-17');
    assert.equal(e[H('Тип')], 'Электроника: Sergeev Electronics');
    assert.match(e[H('Фото')], /\/media\/x\/\d+\/1280\.jpg/);
    assert.ok(!(await exportRows('?kind=stock')).some((r) => r[0] === 'ext:product/iphone-17'), 'выгружается по отбору');
  });

  test('загрузка таблицы: цены, новый товар с размерами и фото, ошибки по строкам; повторная загрузка без изменений', async () => {
    const t = await exportRows();
    const H = (name) => t[0].indexOf(name);
    const wh = t.find((r) => r[0] === whKey);
    wh[H('Цена')] = '9 800'; wh[H('Цена со скидкой')] = ''; wh[H('Скидка с')] = ''; wh[H('Скидка по')] = '';
    const e = t.find((r) => r[0] === 'ext:product/airpods-4');
    e[H('Цена')] = '14990';
    const fresh = [];
    fresh[H('Название')] = 'Кепка New Era 9Forty Yankees'; fresh[H('Раздел')] = 'Аксессуары'; fresh[H('Бренд')] = 'New Era';
    fresh[H('Артикул')] = 'NE-940'; fresh[H('Цена')] = '3490'; fresh[H('Размеры')] = 'S:2; M:3';
    fresh[H('Фото')] = 'https://img.test/good-red.jpg https://img.test/good-green.jpg';
    const broken = []; broken[H('Код')] = 'нет-такого';
    const noDept = []; noDept[H('Название')] = 'Что-то'; noDept[H('Цена')] = '100';
    const badPhoto = [...t.find((r) => r[0] === 'ext:product/iphone-17')]; badPhoto[H('Фото')] = 'https://img.test/missing.jpg';
    const file = writeXlsx([t[0], wh, e, fresh, broken, noDept, badPhoto]);
    const r = await raw(owner, '/admin/products/import', file);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const rep = r.json.report;
    assert.match(rep, /Цены изменены: 2/);
    assert.match(rep, /Новых товаров: 1/);
    assert.match(rep, /Фото обновлены у товаров: 1/);
    assert.match(rep, /строка 5: товара с кодом «нет-такого» нет/);
    assert.match(rep, /строка 6: раздел/);
    assert.match(rep, /строка 7: фото 1: сайт ответил ошибкой 404/);
    assert.equal((await rows('SELECT price::float8 AS p, sale_price FROM site_prices WHERE model_key = $1', [whKey]))[0].p, 9800);
    assert.equal(Number((await rows('SELECT manual_price FROM webshop.ext_prices WHERE ext_id = $1', [ext2]))[0].manual_price), 14990);
    const p = (await rows("SELECT * FROM webshop.own_products WHERE article = 'NE-940'"))[0];
    assert.ok(p);
    assert.equal(p.dept, 'accessories');
    assert.equal(p.vendor, 'New Era');
    assert.deepEqual((await rows('SELECT size, received FROM webshop.own_sizes WHERE product_id = $1 ORDER BY sort', [p.id])).map((x) => [x.size, x.received]), [['S', 2], ['M', 3]]);
    const m = await model(`own:${p.id}`);
    assert.equal(m.photos.length, 2);
    assert.ok(m.photos[0] >= OWN_BASE && m.photos[0] < SITE_PHOTO_BASE);
    assert.equal(m.price, 3490);

    // Та же выгрузка ещё раз: ничего не меняется, фото не скачиваются заново
    const n = fetched.length;
    const again = await raw(owner, '/admin/products/import', writeXlsx(await exportRows()));
    assert.match(again.json.report, /Цены изменены: 0\. Остатки изменены: 0\. Новых товаров: 0\. Фото обновлены у товаров: 0/);
    assert.equal(fetched.length, n);
    assert.equal((await model(`own:${p.id}`)).photos.join(), m.photos.join(), 'фото своего товара те же строки');

    // Новый товар повторно (та же строка без кода): найден по артикулу, второй не создаётся
    const dup = await raw(owner, '/admin/products/import', writeXlsx([t[0], fresh]));
    assert.match(dup.json.report, /Новых товаров: 0 \(ещё 1 найдены по артикулу\)/);
    assert.equal((await rows("SELECT COUNT(*)::int AS n FROM webshop.own_products WHERE article = 'NE-940'"))[0].n, 1);

    // Порядок фото из ссылок этого сайта: второе стало первым, без скачивания (строка выше с внешними ссылками фото скачала заново)
    const m2 = await model(`own:${p.id}`);
    const n2 = fetched.length;
    const t2 = await exportRows();
    const row = t2.find((x) => x[0] === `own:${p.id}`);
    const links = row[H('Фото')].split('\n');
    row[H('Фото')] = [links[1], links[0]].join('\n');
    await raw(owner, '/admin/products/import', writeXlsx([t2[0], row]));
    assert.deepEqual((await model(`own:${p.id}`)).photos, [m2.photos[1], m2.photos[0]], 'те же строки фото, только порядок');
    assert.equal(fetched.length, n2);
  });

  test('фильтры: остаток, цена, бренд, скидка, фото, сортировка', async () => {
    const names = async (q) => {
      const page = (await owner.c.get(`/admin/products?${q}`)).text;
      const titles = [...page.matchAll(/<b><a href="\/admin\/products\/item\?key=[^"]+">([^<]+)<\/a><\/b>/g)].map((x) => x[1]).join('|');
      return ['Speedcat', 'Stone Island', 'iPhone 17', 'AirPods 4', 'New Era'].filter((n) => titles.includes(n));
    };
    assert.deepEqual(await names('stock=2-5'), ['Speedcat', 'Stone Island', 'iPhone 17', 'AirPods 4', 'New Era']);
    assert.deepEqual(await names('qmin=5&qmax=5'), ['iPhone 17', 'AirPods 4', 'New Era']);
    assert.deepEqual(await names('stock=0'), []);
    assert.deepEqual(await names('pmin=10000&pmax=30000'), ['Stone Island', 'AirPods 4']);
    assert.deepEqual(await names('brand=apple'), ['iPhone 17', 'AirPods 4']);
    assert.deepEqual(await names('photo=site'), [], 'своих фото пока нет ни у кого (сброшены выше)');
    assert.ok((await names('photo=source')).includes('Speedcat'), 'фото склада');
    assert.ok(!(await names('photo=source')).includes('New Era'), 'у своего товара фото не «склада»');
    assert.match((await owner.c.get('/admin/products?stock=1')).text, /Ещё фильтры \(заданы\)/);
    const sorted = (await owner.c.get('/admin/products?kind=ext&sort=-price')).text;
    assert.ok(sorted.indexOf('iPhone 17') < sorted.indexOf('AirPods 4'), 'дороже - выше');
    const cheap = (await owner.c.get('/admin/products?kind=ext&sort=price')).text;
    assert.ok(cheap.indexOf('AirPods 4') < cheap.indexOf('iPhone 17'));
    const t = await exportRows('?brand=apple');
    assert.equal(t.length, 3, 'выгрузка по тем же фильтрам');
  });

  test('выгрузка частями: только цены, только остатки, только фото, свой набор', async () => {
    assert.deepEqual((await exportRows('?part=prices'))[0], ['Код', 'Название', 'Цена', 'Цена со скидкой', 'Скидка с', 'Скидка по', 'Цена на сайте']);
    assert.deepEqual((await exportRows('?part=stock'))[0], ['Код', 'Название', 'Остаток', 'Размеры']);
    assert.deepEqual((await exportRows('?part=photos'))[0], ['Код', 'Название', 'Фото', 'Имя в архиве фото']);
    assert.deepEqual((await exportRows('?part=stock&part=info'))[0], ['Код', 'Тип', 'Раздел', 'Бренд', 'Название', 'Артикул', 'Остаток', 'Размеры', 'На сайте']);
    const x = await download(owner, '/admin/products.xlsx?part=prices');
    assert.equal(x.status, 200);
    const page = (await owner.c.get('/admin/products')).text;
    assert.match(page, /Excel: только цены/);
    assert.match(page, /Excel: только остатки/);
  });

  test('загрузка частями: остатки своих товаров; галочки отключают цены и фото; остаток склада не меняется', async () => {
    const own = (await rows("SELECT id FROM webshop.own_products WHERE article = 'NE-940'"))[0].id;
    const key = `own:${own}`;
    const priceBefore = Number((await rows('SELECT price FROM webshop.own_products WHERE id = $1', [own]))[0].price);
    const file = writeXlsx([['Код', 'Цена', 'Размеры', 'Фото'], [key, '1', 'S:0; M:5; L:1', 'https://img.test/good-red.jpg'], [whKey, '', '42:100', '']]);
    const n = fetched.length;
    let r = await raw(owner, '/admin/products/import?prices=0&stock=1&photos=0&create=0', file);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.match(r.json.report, /Остатки изменены: 1\./);
    assert.doesNotMatch(r.json.report, /Цены изменены/);
    assert.match(r.json.report, /Остаток не меняется у 1 товаров склада/);
    assert.match(r.json.report, /галочки сняты\): цены, фото/);
    assert.equal(fetched.length, n, 'фото не скачивались');
    assert.equal(Number((await rows('SELECT price FROM webshop.own_products WHERE id = $1', [own]))[0].price), priceBefore, 'цена не тронута');
    assert.deepEqual((await rows('SELECT size, received FROM webshop.own_sizes WHERE product_id = $1 ORDER BY sort', [own])).map((x) => [x.size, x.received]), [['S', 0], ['M', 5], ['L', 1]]);
    const m = await model(key);
    assert.deepEqual(m.sizes.map((x) => [x.label, x.qty]), [['S', 0], ['M', 5], ['L', 1]]);

    // Остаток товара без размеров - колонкой «Остаток»; размер без числа - ошибка
    const single = (await rows("INSERT INTO webshop.own_products (name, dept, price) VALUES ('Сумка Coach Tabby', 'accessories', 30000) RETURNING id"))[0].id;
    await shop.db.query("INSERT INTO webshop.own_sizes (product_id, size, received) VALUES ($1, '', 2)", [single]);
    r = await raw(owner, '/admin/products/import?stock=1', writeXlsx([['Код', 'Остаток', 'Размеры'], [`own:${single}`, '7', ''], [key, '', 'S']]));
    assert.match(r.json.report, /Остатки изменены: 1\./);
    assert.match(r.json.report, /не указан остаток/);
    assert.equal((await rows('SELECT received FROM webshop.own_sizes WHERE product_id = $1', [single]))[0].received, 7);

    r = await raw(owner, '/admin/products/import?prices=0&stock=0&photos=0&create=0', file);
    assert.equal(r.status, 400);
    r = await raw(owner, '/admin/products/import?prices=1&stock=0&photos=0&create=0', writeXlsx([['Код', 'Размеры'], [key, 'S:3']]));
    assert.equal(r.status, 400, 'отмечены цены, а колонки цены нет');
    r = await raw(owner, '/admin/products/import?create=0', writeXlsx([['Код', 'Название', 'Раздел', 'Цена'], ['', 'Новая кепка', 'Аксессуары', '100']]));
    assert.match(r.json.report, /Строки без кода пропущены \(1\)/);
    assert.equal((await rows("SELECT COUNT(*)::int AS n FROM webshop.own_products WHERE name = 'Новая кепка'"))[0].n, 0);
  });

  test('загрузка таблицы: CSV, старый .xls, нет нужных колонок, редактору нельзя менять цены склада', async () => {
    let r = await raw(owner, '/admin/products/import', Buffer.from(`Код;Цена\n${whKey};9700\n`));
    assert.match(r.json.report, /Цены изменены: 1/);
    r = await raw(owner, '/admin/products/import', Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]));
    assert.equal(r.status, 400);
    assert.match(r.json.error, /\.xls/);
    r = await raw(owner, '/admin/products/import', writeXlsx([['Бренд'], ['x']]));
    assert.equal(r.status, 400);
    r = await raw(editor, '/admin/products/import', writeXlsx([['Код', 'Цена'], [whKey, '1']]));
    assert.match(r.json.report, /цену этого товара меняет владелец/);
    assert.equal((await rows('SELECT price::float8 AS p FROM site_prices WHERE model_key = $1', [whKey]))[0].p, 9700);
  });

  test('фото архивом: выгрузка ZIP по именам из таблицы, загрузка ZIP заменяет фото', async () => {
    const z = await download(owner, '/admin/products/photos.zip?kind=stock');
    assert.equal(z.status, 200);
    const names = Object.keys(unzipSync(new Uint8Array(z.buf)));
    assert.ok(names.includes('PRD-1_1.jpg'), names.join());
    assert.ok(names.includes('PRD-2_1.jpg'), names.join());

    const up = zipSync({ 'фото/PRD-1_2.jpg': new Uint8Array(await jpeg('#ff0000')), 'фото/PRD-1_1.jpg': new Uint8Array(await jpeg('#00ff00')),
      'NE-940.png': new Uint8Array(await jpeg('#0000ff')), 'ghost_1.jpg': new Uint8Array(await jpeg()), '__MACOSX/._PRD-1_1.jpg': new Uint8Array([1, 2]), 'readme.txt': new Uint8Array([65]) });
    const r = await raw(owner, '/admin/products/photos-import', Buffer.from(up));
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.match(r.json.report, /Фото обновлены у товаров: 2/);
    assert.match(r.json.report, /ghost_1\.jpg: товара «ghost» нет/);
    const m = await model(whKey);
    assert.equal(m.sitePhotos, true);
    assert.equal(m.photos.length, 2);
    const own = shop.services.catalog.allModels.find((x) => x.own && x.own.article === 'NE-940');
    assert.equal(own.photos.length, 1, 'по артикулу: фото своего товара заменены');
    assert.equal((await raw(owner, '/admin/products/photos-import', Buffer.from('nope'))).status, 400);
  });
});
