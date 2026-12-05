'use strict';
// Подборки на главной: линейки обуви, одежда, электроника - сами из наличия; «Подбор пары» считает только обувь.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client, addProduct } = require('./helpers');
const { buildCollections } = require('../src/homecollections');

const shoe = (i, line, brand, extra = {}) => ({ key: `${line}-${i}`, slug: `s${line}${i}`, dept: 'shoes', brand, lineKey: `${brand}|${line}`, inStock: true, cover: 1, qty: 1, price: 10000, createdAt: i, ...extra });
const cloth = (i, type, brand) => ({ key: `c${type}${i}`, slug: `c${i}`, dept: 'clothes', type, brand, inStock: true, cover: 1, qty: 1, price: 5000, createdAt: i });
const gadget = (i, family, line) => ({ key: `e${line}${i}`, slug: `e${i}`, dept: 'electronics', type: 'Смартфоны', brand: 'Apple', specs: { family, line }, inStock: true, cover: 1, qty: 5, price: 90000, createdAt: i });
const range = (n, f) => Array.from({ length: n }, (_, i) => f(i));

test('подборки: популярные линейки выше, чередование обуви, электроники и одежды, не больше max', () => {
  const models = [
    ...range(9, (i) => shoe(i, '530', 'New Balance')), ...range(7, (i) => shoe(i, 'Air Force 1', 'Nike')), ...range(6, (i) => shoe(i, 'Samba', 'adidas')),
    ...range(3, (i) => shoe(i, 'Gazelle', 'adidas')),                                             // мало моделей - нет подборки
    ...range(6, (i) => shoe(i, 'Jordan 1 Low', 'Jordan')),
    ...range(8, (i) => cloth(i, 'Худи', 'Stone Island')),
    ...range(5, (i) => gadget(i, 'iPhone', 'iPhone 17 Pro')),
    ...range(4, (i) => ({ ...gadget(i, 'iPhone', 'iPhone 17'), type: 'Аксессуары' })),             // аксессуары - не подборка
    ...range(6, (i) => shoe(i, 'Dunk Low', 'Nike', { inStock: false })),                          // нет в наличии
  ];
  const c = buildCollections(models, { perRail: 4 });
  assert.deepEqual(c.map((x) => x.title), ['New Balance 530', 'Nike Air Force 1', 'iPhone 17 Pro', 'Худи', 'adidas Samba', 'Jordan 1 Low', 'Stone Island: одежда']);
  assert.equal(c[0].items.length, 4);
  assert.equal(c[0].href, '/catalog?dept=obuv&brand=New%20Balance&line=New%20Balance%7C530');
  assert.equal(c[2].href, '/catalog?dept=elektronika&fam=iPhone&model=iPhone%2017%20Pro');
  assert.equal(c[3].href, '/catalog?dept=odezhda&type=%D0%A5%D1%83%D0%B4%D0%B8');
  assert.match(c[0].sub, /9 моделей в наличии/);
  assert.equal(buildCollections(models, { max: 3 }).length, 3);
});

test.describe('главная', () => {
  let shop;
  test.before(async () => {
    shop = await startShop('homecoll', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off' });
    const colors = ['White Silver', 'Grey Matter', 'Sea Salt', 'Black', 'Beige', 'Navy', 'Green'];
    for (let i = 0; i < 7; i++) await addProduct(shop.db, { sku: `NB530-${i}_42`, name: `Кроссовки New Balance 530 ${colors[i]}`, price: 12990, qty: 1 });
    for (let i = 0; i < 3; i++) await addProduct(shop.db, { sku: `HD-${i}_M`, name: `Худи Stone Island Logo ${colors[i]}`, price: 25000, qty: 1 });
    for (let i = 0; i < 4; i++) {
      await shop.db.query("INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ('baza', $1, '', $2, 99000, TRUE, '[\"https://x.test/a.jpg\"]'::jsonb)",
        [`p/x${i}`, `Смартфон Apple iPhone 17 Pro 256 ГБ (${colors[i]}) (SIM+eSIM)`]);
    }
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); });

  test('подборки на главной: лента линейки и ссылка «Смотреть все»; электроника', async () => {
    const t = (await client(shop.base).get('/')).text;
    assert.match(t, /<h2>Подборки<\/h2>/);
    assert.match(t, /<h2>New Balance 530<\/h2>/);
    assert.match(t, /href="\/catalog\?dept=obuv&amp;brand=New%20Balance&amp;line=New%20Balance%7C530"/);
    assert.match(t, /<h2>iPhone 17 Pro<\/h2>/);
    assert.doesNotMatch(t, /<h2>Худи<\/h2>/, 'мало моделей - подборки нет');
  });

  test('«Подбор пары» считает только обувь и бренды обуви, ищет в обуви', async () => {
    const t = (await client(shop.base).get('/')).text;
    const finder = /<section class="block block--finder"[\s\S]*?<\/section>/.exec(t)[0];
    assert.match(finder, /data-count="7">7<\/dt><dd>моделей обуви в наличии/);
    assert.match(finder, /<dt>1<\/dt><dd>бренд обуви/);
    assert.match(finder, /<input type="hidden" name="dept" value="obuv"/);
    assert.match(finder, /<option value="New Balance">New Balance \(7\)<\/option>/);
    assert.doesNotMatch(finder, /Stone Island|Apple/);
  });
});
