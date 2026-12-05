'use strict';
// store77.net: сайт закрыт проверкой «вы не робот», поэтому товары - из прайс-файла YML по ссылке от магазина.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeStore77, storeFeed } = require('./fake-shops');
const { startShop, adminLogin } = require('./helpers');
const { parseFeed } = require('../src/store77');
const { load } = require('../src/config');

test('store77: разбор прайс-файла YML - название, цена, старая цена, наличие, раздел по дереву категорий, фото', () => {
  const base = 'https://store77.net';
  const items = parseFeed(storeFeed(base, [
    { id: '1', url: `${base}/iphone_17_pro/`, name: 'Смартфон Apple iPhone 17 Pro 256GB eSIM Cosmic Orange', price: 101990, old: 109990, pics: [`${base}/upload/1.jpg`] },
    { id: '2', url: '', name: 'Наушники Apple AirPods Pro 3', price: 21990, cat: '4', available: false },
  ]), base);
  assert.equal(items.length, 2);
  assert.deepEqual({ ...items[0], description: '' }, { path: 'iphone_17_pro/', title: 'Смартфон Apple iPhone 17 Pro 256GB eSIM Cosmic Orange', section: 'Смартфоны > Apple iPhone > iPhone 17 Pro',
    sku: 'S77-1', brand: 'Apple', description: '', images: [`${base}/upload/1.jpg`], price: 101990, oldPrice: 109990, inStock: true });
  assert.equal(items[0].description, 'Новый, оригинал.');
  assert.equal(items[1].path, 'offer/2', 'без адреса - по номеру предложения');
  assert.equal(items[1].inStock, false);
  assert.equal(items[1].section, 'Наушники');
});

test('store77: без ссылки на прайс-файл источник выключен даже на боевом сервере', () => {
  const env = { NODE_ENV: 'production', SESSION_SECRET: 'x'.repeat(40) };
  assert.equal(load(env).store77.feedUrl, '');
  assert.equal(load({ ...env, STORE77_FEED_URL: 'https://store77.net/yml.xml' }).store77.feedUrl, 'https://store77.net/yml.xml');
});

test.describe('источник store77.net по прайс-файлу', () => {
  let fs77, shop, partner, s77;
  const byPath = async (p) => (await shop.db.query("SELECT * FROM webshop.ext_products WHERE source = 'store77' AND path = $1", [p])).rows[0];

  test.before(async () => {
    fs77 = await fakeStore77();
    shop = await startShop('store77', { STORE77_SYNC: 'on', STORE77_AUTOSTART: 'off', STORE77_URL: fs77.url, STORE77_FEED_URL: `${fs77.url}/feed/yml.xml`, STORE77_DELAY_MS: '0' }, { app: { sleep: async () => {} } });
    partner = shop.services.partner;
    s77 = partner.get('store77');
  });
  test.after(async () => { await shop.stop(); await fs77.close(); });

  test('обход: весь каталог одним файлом, страницы сайта не запрашиваются', async () => {
    assert.equal(s77.enabled(), true);
    const r = await s77.syncListings();
    assert.equal(r.error, '');
    assert.equal(r.items, 4);
    assert.deepEqual(fs77.st.hits, ['/feed/yml.xml'], 'ни robots.txt, ни страниц: только прайс-файл');
    const ip = await byPath('apple_iphone_17_pro_256gb_cosmic_orange_esim/');
    assert.equal(Number(ip.price), 101990);
    assert.equal(ip.in_stock, true);
    assert.ok(ip.detail_at, 'карточки догружать не нужно');
    assert.equal((await byPath('apple_iphone_16e_128gb_black/')).in_stock, false);
    shop.services.catalog.invalidate(); await shop.services.catalog.ensure();
    const models = shop.services.catalog.models.filter((m) => m.ext && m.ext.source === 'store77');
    assert.equal(models.find((m) => /AirPods/.test(m.title)).type, 'Наушники');
    assert.equal(await partner.imageUrl(ip.id, 0), `${fs77.url}/upload/a/101.jpg`);
    assert.equal(await partner.imageUrl(ip.id, 1), '', 'фото с чужих сайтов не берём');
    assert.deepEqual(await s77.syncDetails(), { skipped: true });
  });

  test('перед заказом цена берётся из свежего файла (не старше 15 минут)', async () => {
    const path = 'apple_iphone_17_pro_256gb_cosmic_orange_esim/';
    assert.deepEqual(await partner.verify(path, 'store77'), { price: 101990, inStock: true });
    const hits = fs77.st.hits.length;
    assert.deepEqual(await partner.verify('apple_airpods_pro_3/', 'store77'), { price: 21990, inStock: true });
    assert.equal(fs77.st.hits.length, hits, 'файл не скачивается заново на каждую проверку');
    assert.deepEqual(await partner.verify('net-takogo/', 'store77'), { price: 0, inStock: false });
  });

  test('товар пропал из файла - после обхода нет в наличии; файл недоступен - ошибка видна, данные не трогаются', async () => {
    const real = fs77.st.offers;
    fs77.st.offers = (url) => real(url).filter((o) => o.id !== '102');
    await s77.syncListings();
    assert.equal((await byPath('apple_airpods_pro_3/')).in_stock, false);
    fs77.st.feedFail = true;
    const r = await s77.syncListings();
    assert.match(r.error, /500|недоступен/);
    assert.equal((await byPath('apple_iphone_17_pro_256gb_cosmic_orange_esim/')).in_stock, true);
    fs77.st.feedFail = false;
    fs77.st.offers = real;
    const owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    const page = (await owner.c.get('/admin/electronics')).text;
    assert.match(page, /Каталог: Store77 \(store77\.net\)/);
    assert.match(page, /ссылка задана/);
  });
});

test('store77 без ссылки на файл: в админке объяснение, что делать', async () => {
  const shop = await startShop('store77off', { STORE77_SYNC: 'on', STORE77_AUTOSTART: 'off' });
  try {
    assert.equal(shop.services.partner.get('store77').enabled(), false);
    const owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    const page = (await owner.c.get('/admin/electronics')).text;
    assert.match(page, /STORE77_FEED_URL/);
    assert.match(page, /вы не робот/);
  } finally { await shop.stop(); }
});
