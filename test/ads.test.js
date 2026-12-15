'use strict';
// Реклама: товарный фид YML (Яндекс Директ, «Товары» Яндекса, VK Реклама) и электронная коммерция Метрики с теми же номерами товаров.
const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const { startShop, client, addProduct, placeOrder, adminLogin } = require('./helpers');
const { offerId } = require('../src/feed');

const ecomOf = (text) => [...text.matchAll(/data-ecom="([^"]+)"/g)].map((m) => JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&#39;/g, "'")));

test.describe('товарный фид и Метрика', () => {
  let shop; let c; let pid;
  const cat = () => shop.services.catalog;
  const add = (section, title, price, inStock = true, images = '["https://x.test/a.jpg"]') => shop.db.query(
    'INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)',
    ['baza', `p/${Math.random().toString(36).slice(2)}`, section, title, price, inStock, images]);

  test.before(async () => {
    shop = await startShop('ads', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off', PUBLIC_URL: 'https://shop.test', YANDEX_METRIKA_ID: '12345678' });
    pid = await addProduct(shop.db, { sku: 'DD1391-100_42', name: 'Кроссовки Nike Dunk Low Panda', price: 12990, qty: 3, vendor: 'Nike', category: 'Кроссовки' });
    await add('Смартфоны', 'Смартфон Apple iPhone 17 Pro 256 ГБ (Deep Blue) (SIM+eSIM)', 112990);
    await add('Наушники', 'Наушники Apple AirPods Pro 3', 24990);
    await add('Смартфоны', 'Смартфон Apple iPhone 17 Pro 1 ТБ (Deep Blue) (SIM+eSIM)', 152990, false);   // нет в наличии - не в фиде
    await add('Смартфоны', 'Смартфон Apple iPhone Air 256 ГБ (Sky Blue) (eSIM)', 99990, true, '[]');      // без фото - не в фиде
    cat().invalidate(); await cat().ensure();
    c = client(shop.base);
  });
  test.after(async () => { await shop.stop(); });

  test('фид YML: товары в наличии с фото, цена, раздел, бренд, адрес; части по отделу и типу; сжатие', async () => {
    const r = await c.get('/feed/yandex.yml');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('content-type'), /xml/);
    const x = r.text;
    assert.match(x, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<yml_catalog date="\d{4}-\d\d-\d\dT\d\d:\d\d\+03:00"><shop><name>/);
    assert.equal((x.match(/<offer /g) || []).length, 3, 'кроссовки, iPhone 17 Pro 256, AirPods; без наличия и без фото - нет');
    const ip = cat().models.find((m) => /17 Pro 256/.test(m.title));
    assert.match(x, new RegExp(`<offer id="${offerId(ip)}" available="true"><url>https://shop\\.test/p/${ip.slug}</url><price>112990</price>`));
    assert.match(x, /<vendor>Apple<\/vendor>/);
    assert.match(x, /<category id="(\d+)">Электроника<\/category><category id="\d+" parentId="\1">Смартфоны<\/category>|<category id="\d+" parentId="\d+">Смартфоны<\/category>/);
    assert.match(x, /<picture>https:\/\/shop\.test\/media\//);
    assert.match(x, /<param name="Размер">42[^<]*<\/param>/, 'у обуви - размеры в наличии');
    assert.doesNotMatch(x, /1 ТБ|iPhone Air/);
    const el = (await c.get('/feed/yandex.yml?dept=elektronika&type=%D0%A1%D0%BC%D0%B0%D1%80%D1%82%D1%84%D0%BE%D0%BD%D1%8B')).text;
    assert.equal((el.match(/<offer /g) || []).length, 1);
    const gz = await fetch(`${shop.base}/feed/yandex.yml`, { headers: { 'accept-encoding': 'gzip' } });
    assert.equal(gz.headers.get('content-encoding'), 'gzip');
    assert.equal(gz.headers.get('x-robots-tag'), 'noindex');
    assert.match(await gz.text(), /<offers>/);
    void zlib;
  });

  test('Метрика: просмотр товара и корзина с тем же номером, что в фиде; покупка - один раз после оформления', async () => {
    const ip = cat().models.find((m) => /17 Pro 256/.test(m.title));
    const pdp = (await c.get(`/p/${ip.slug}`)).text;
    assert.match(pdp, /<script src="\/static\/js\/metrika\.js\?v=[^"]+" data-ym="12345678" async><\/script>/);
    const [detail] = ecomOf(pdp);
    assert.deepEqual(detail.detail.products[0], { id: offerId(ip), name: ip.title, price: 112990, brand: 'Apple', category: 'Электроника/Смартфоны' });
    const r = await c.post('/cart/add', { pid: String(ip.sizes[0].id) }, { headers: { 'x-fetch': '1', accept: 'application/json' } });
    const j = JSON.parse(r.text);
    assert.equal(j.ecom.id, offerId(ip));
    assert.equal(j.ecom.quantity, 1);
    const shoe = cat().models.find((m) => /Dunk/.test(m.title));
    const o = await placeOrder(shop, pid);
    assert.match(o.location, /&new=1$/);
    const page = (await o.c.get(o.location)).text;
    const [buy] = ecomOf(page);
    assert.equal(buy.purchase.actionField.id, o.number);
    assert.equal(buy.purchase.actionField.revenue, 12990);
    assert.deepEqual(buy.purchase.products.map((p) => [p.id, p.price, p.quantity, p.variant]), [[offerId(shoe), 12990, 1, '42']]);
    const again = (await o.c.get(o.location.replace('&new=1', ''))).text;
    assert.equal(ecomOf(again).length, 0, 'открыл заказ позже по ссылке - покупка не засчитывается повторно');
  });

  test('без счётчика Метрики данных для неё на страницах нет', async () => {
    const plain = await startShop('ads_nometrika', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off' });
    try {
      await addProduct(plain.db, { sku: 'AA1111-001_41', name: 'Кроссовки Nike Air Max 90', price: 9990, qty: 1, vendor: 'Nike' });
      plain.services.catalog.invalidate(); await plain.services.catalog.ensure();
      const m = plain.services.catalog.models[0];
      const t = (await client(plain.base).get(`/p/${m.slug}`)).text;
      assert.doesNotMatch(t, /data-ecom|metrika\.js/);
    } finally { await plain.stop(); }
  });

  test('админка: карточка «Реклама» со ссылками на фид и целями', async () => {
    const owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    const page = (await owner.c.get('/admin/settings')).text;
    assert.match(page, /Реклама: Яндекс Директ, Товары, VK/);
    assert.match(page, /https:\/\/shop\.test\/feed\/yandex\.yml/);
    assert.match(page, /Товаров в фиде: 3/);
    assert.match(page, /Метрика подключена: 12345678/);
    assert.match(page, /<code>order<\/code>/);
  });
});
