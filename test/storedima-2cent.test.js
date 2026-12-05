'use strict';
// storedima.ru и 2cent.ru: разбор настоящих страниц (test/fixtures/shops), «Предактив», копии, варианты, обход карты сайта, склейка.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeStoredima, fakeTwocent, fixture } = require('./fake-shops');
const { startShop, adminLogin } = require('./helpers');
const sd = require('../src/storedima');
const tc = require('../src/twocent');
const { buildExtModels } = require('../src/ext');

const typeOf = (d, source) => buildExtModels([{ id: 1, source, path: 'x', section: d.section, title: d.title, brand: d.brand, price: d.price, in_stock: true, images: d.images }])[0].type;

test('storedima: iPhone «Предактив» - пометка в названии, регион убран, SIM как у других магазинов', () => {
  const d = sd.parseProduct(fixture('storedima-iphone-preactive'), 'https://storedima.ru');
  assert.equal(d.title, 'Apple iPhone 17 Pro Max 512 ГБ Orange (SIM+eSIM) Предактив');
  assert.equal(d.section, 'Apple > iPhone > iPhone 17 Pro Max');
  assert.equal(d.brand, 'Apple');
  assert.equal(d.price, 132900);
  assert.equal(d.inStock, true);
  assert.equal(typeOf(d, 'storedima'), 'Смартфоны');
  const n = sd.parseProduct(fixture('storedima-iphone-new'), 'https://storedima.ru');
  assert.equal(n.title, 'Apple iPhone 17 256 ГБ Lavender (eSIM)', 'новый телефон: без «Предактив» и без «Япония»');
  assert.equal(n.price, 75980);
  assert.equal(sd.cleanTitle('iPhone 17 256 ГБ Blue, Физическая SIM + eSIM, Индия, Предактив', { 'Версия SIM': 'Физическая SIM + eSIM', 'Регион поставки': 'Индия', 'Состояние': 'Предактив' }, 'Apple'),
    'Apple iPhone 17 256 ГБ Blue (SIM+eSIM) Предактив');
});

test('storedima: варианты WooCommerce - размер и мощность; «В рассрочку» не берётся; копии и пылесосы - нет', () => {
  const w = sd.parseProduct(fixture('storedima-watch-variants'), 'https://storedima.ru');
  assert.deepEqual(w.variants.map((v) => [v.title, v.price, v.inStock]), [
    ['Apple Watch Ultra 3, 49 мм, Milanese Loop (Размер S)', 73490, true],
    ['Apple Watch Ultra 3, 49 мм, Milanese Loop (Размер M)', 73490, true],
    ['Apple Watch Ultra 3, 49 мм, Milanese Loop (Размер L)', 74990, true],
  ], 'цены «в рассрочку» (82 309 ₽) не попали');
  assert.equal(typeOf(w, 'storedima'), 'Часы и браслеты');
  const a = sd.parseProduct(fixture('storedima-adapter-variants'), 'https://storedima.ru');
  assert.deepEqual(a.variants.map((v) => v.price).sort(), [6900, 6900, 7900]);
  assert.equal(a.description, '', 'служебная фраза про курс доллара - не описание');
  assert.equal(sd.parseProduct(fixture('storedima-copy'), 'https://storedima.ru'), null, 'Чехол … (Копия) - не оригинал, не берём');
  assert.equal(sd.parseProduct(fixture('storedima-vacuum'), 'https://storedima.ru'), null, 'товары для дома - не электроника');
  assert.equal(sd.parseProduct('<html><body><h1>Магазин</h1></body></html>'), null);
});

test('2cent: в наличии, «Предзаказ» - не наличие, раздел из хлебных крошек, фото и бренд', () => {
  const p = tc.parseProduct(fixture('2cent-iphone-instock'), 'https://2cent.ru');
  assert.equal(p.title, 'Смартфон Apple iPhone 18 Pro 256GB eSim Burgundy');
  assert.equal(p.section, 'Смартфоны и планшеты > Смартфоны > Смартфоны Apple > iPhone 18 Pro');
  assert.deepEqual([p.price, p.inStock, p.brand, p.sku], [117490, true, 'Apple', 'TC-46375']);
  assert.ok(p.images.length >= 2 && p.images.every((u) => u.startsWith('https://2cent.ru/storage/photo/')));
  const pre = tc.parseProduct(fixture('2cent-iphone-preorder'), 'https://2cent.ru');
  assert.equal(pre.inStock, false, 'PreOrder с ценой 99 999 ₽ - не в наличии');
  assert.match(pre.description, /Диагональ экрана: 6,1 дюйма; Тип экрана/);
  const pods = tc.parseProduct(fixture('2cent-airpods'), 'https://2cent.ru');
  assert.equal(typeOf(pods, 'twocent'), 'Наушники');
  const cs = tc.parseProduct(fixture('2cent-case'), 'https://2cent.ru');
  assert.equal(typeOf(cs, 'twocent'), 'Аксессуары');
});

test('2cent: из карты сайта - только электроника по адресу товара', () => {
  const B = 'https://2cent.ru';
  const urls = [`${B}/contacts/moskva/`, `${B}/catalog/smartfony-9437/`, `${B}/product/smartfon-apple-iphone-18-pro-256gb-esim-burgundy-46375/`,
    `${B}/product/konstruktor-lego-technic-peugeot/`, `${B}/product/indukcionnaya-varochnaya-panel-siemens/`, `${B}/product/smart-chasy-apple-watch-series-11/`,
    `${B}/product/smartfon-apple-iphone-18-pro-256gb-esim-burgundy-46375/`, `${B}/product/chehol-airity/`, `${B}/product/umnye-ochki-ray-ban/`, 'https://evil.ru/product/smartfon-x/'];
  assert.deepEqual(tc.productPaths(urls, B).map((x) => x.path), ['product/smartfon-apple-iphone-18-pro-256gb-esim-burgundy-46375/', 'product/smart-chasy-apple-watch-series-11/', 'product/chehol-airity/']);
});

test.describe('источники storedima.ru и 2cent.ru: обход, карточки, склейка с другими магазинами', () => {
  let fs1, fs2, shop, partner;
  const rows = async (source) => (await shop.db.query('SELECT * FROM webshop.ext_products WHERE source = $1 ORDER BY path', [source])).rows;

  test.before(async () => {
    fs1 = await fakeStoredima();
    fs2 = await fakeTwocent();
    shop = await startShop('sd2cent', {
      STOREDIMA_SYNC: 'on', STOREDIMA_AUTOSTART: 'off', STOREDIMA_URL: fs1.url, STOREDIMA_DELAY_MS: '0',
      TWOCENT_SYNC: 'on', TWOCENT_AUTOSTART: 'off', TWOCENT_URL: fs2.url, TWOCENT_DELAY_MS: '0',
    }, { app: { sleep: async () => {} } });
    partner = shop.services.partner;
  });
  test.after(async () => { await shop.stop(); await fs1.close(); await fs2.close(); });

  test('storedima: обход карты Yoast, robots.txt соблюдается, варианты - отдельные товары, копия на сайт не попадает', async () => {
    const s = partner.get('storedima');
    const r = await s.syncListings();
    assert.equal(r.error, '');
    const paths = (await rows('storedima')).map((x) => x.path);
    assert.equal(paths.length, 6);
    assert.ok(!paths.some((p) => /secret|uncategorized/.test(p)));
    assert.ok(!fs1.st.hits.some((h) => h.includes('secret')), 'закрытое в robots.txt не запрашивалось');
    await s.syncDetails({ limit: 20 });
    shop.services.catalog.invalidate(); await shop.services.catalog.ensure();
    const titles = shop.services.catalog.models.filter((m) => m.ext && m.ext.source === 'storedima').map((m) => m.title).sort();
    assert.ok(titles.includes('Apple iPhone 17 Pro Max 512 ГБ Orange (SIM+eSIM) Предактив'));
    assert.ok(titles.includes('Apple Watch Ultra 3, 49 мм, Milanese Loop (Размер L)'));
    assert.ok(!titles.some((t) => /Копия|Dyson/i.test(t)), 'копия и пылесос не на сайте');
  });

  test('2cent: из карты - только электроника, предзаказ не в наличии', async () => {
    const t = partner.get('twocent');
    const r = await t.syncListings();
    assert.equal(r.error, '');
    assert.equal((await rows('twocent')).length, 4, 'LEGO, плиты, контакты и разделы не берутся');
    await t.syncDetails({ limit: 20 });
    const list = await rows('twocent');
    const pre = list.find((x) => /iphone-17e/.test(x.path));
    assert.equal(pre.in_stock, false);
    assert.equal(list.find((x) => /iphone-18-pro/.test(x.path)).in_stock, true);
  });

  test('склейка: новый iPhone storedima - с таким же у другого магазина; «Предактив» - отдельно', async () => {
    const add = (title, price) => shop.db.query("INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ('baza', $1, 'Смартфоны', $2, $3, true, '[\"https://x.test/a.jpg\"]'::jsonb)", [`p/${Math.random()}`, title, price]);
    await add('Смартфон Apple iPhone 17 256 ГБ (Lavender) (eSIM)', 77990);
    await add('Смартфон Apple iPhone 17 Pro Max 512 ГБ (Cosmic Orange) (SIM+eSIM)', 139990);
    const cat = shop.services.catalog;
    cat.invalidate(); await cat.ensure();
    const lav = cat.models.filter((m) => /iPhone 17 256 ГБ.*Lavender/i.test(m.title));
    assert.equal(lav.length, 1, 'один товар на сайте');
    assert.equal(lav[0].mergedFrom.length, 2, 'у двух поставщиков');
    const orange = cat.models.filter((m) => /17 Pro Max 512.*Orange/i.test(m.title)).map((m) => m.title).sort();
    assert.deepEqual(orange, ['Apple iPhone 17 Pro Max 512 ГБ Orange (SIM+eSIM) Предактив', 'Смартфон Apple iPhone 17 Pro Max 512 ГБ (Cosmic Orange) (SIM+eSIM)'], 'предактив не склеен с новым');
  });

  test('админка: карточки новых источников', async () => {
    const owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    const page = (await owner.c.get('/admin/electronics')).text;
    assert.match(page, /StoreDima \(storedima\.ru\)/);
    assert.match(page, /2Цента \(2cent\.ru\)/);
  });
});
