'use strict';
// hozyaingorbushki.ru: разбор настоящих страниц (test/fixtures/shops), обход по sitemap, перепроверка цены, фото.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeHozyain, fixture } = require('./fake-shops');
const { startShop, client } = require('./helpers');
const { parseProduct, productPaths } = require('../src/hozyain');

const H = 'https://hozyaingorbushki.ru';
const ESIM = 'product/apple-iphone-17-pro-256gb-cosmic-orange-esim/';

test('Хозяин Горбушки: название, цена, наличие, фото из галереи, раздел из хлебных крошек', () => {
  const d = parseProduct(fixture('hozyain-iphone-17-pro-esim'), H);
  assert.equal(d.title, 'Телефон Apple iPhone 17 Pro 256GB, eSIM (электронная SIM-карта), Цвет: Космический оранжевый');
  assert.equal(d.section, 'Смартфоны и мобильные телефоны > Смартфоны Apple iPhone > iPhone 17 Pro > iPhone 17 Pro eSIM');
  assert.equal(d.price, 100490);
  assert.equal(d.oldPrice, 0);
  assert.equal(d.inStock, true);
  assert.equal(d.brand, 'Apple');
  assert.equal(d.sku, 'HG-19688');
  assert.deepEqual(d.images, [`${H}/upload/iblock/def/m4er3z3vpawsnssfql9496enu1685nfc.jpg`, `${H}/upload/iblock/1da/93kaw6zu8n2m7utqucyfa7j1677nyuv4.jpg`,
    `${H}/upload/iblock/2bd/2kijfsguhqb1uj106z2pg1ll6svjiryi.jpg`, `${H}/upload/iblock/cc0/fkfyf5n552zeiexuesa1ovq3ftef8v67.jpg`]);
  assert.match(d.description, /A19 Pro/);
});

test('Хозяин Горбушки: SIM из раздела дописывается в название; нет в наличии и предзаказ; LEGO - не электроника', () => {
  const sim = parseProduct(fixture('hozyain-iphone-17-sim'), H);
  assert.equal(sim.title, 'Телефон Apple iPhone 17 256GB, Цвет: Туманно-синий (SIM+eSIM)', 'SIM видна только в разделе «iPhone 17 Nano SIM + eSIM»');
  assert.equal(sim.price, 81990);
  const watch = parseProduct(fixture('hozyain-watch-nostock'), H);
  assert.equal(watch.inStock, false);
  assert.equal(watch.price, 0, 'у отсутствующего товара цены нет');
  const pre = parseProduct(fixture('hozyain-galaxy-preorder'), H);
  assert.equal(pre.price, 76490);
  assert.equal(pre.inStock, false, '«По предзаказу» - не в наличии');
  assert.equal(parseProduct(fixture('hozyain-galaxy-s25-ultra'), H).inStock, true);
  assert.equal(parseProduct(fixture('hozyain-lego'), H), null);
  assert.equal(parseProduct('<html><body><h1>Телефоны</h1><div class="catalog-block__item"></div></body></html>', H), null, 'раздел каталога - не товар');
});

test('Хозяин Горбушки: адреса товаров из sitemap', () => {
  const urls = [`${H}/catalog/telefony/`, `${H}/product/a-1/`, `${H}/product/a-1/`, `${H}/product/b-2`, `${H}/blog/x/`, `${H}/product/a/b/`];
  assert.deepEqual(productPaths(urls, H), [{ path: 'product/a-1/', section: '' }, { path: 'product/b-2/', section: '' }]);
});

test.describe('источник hozyaingorbushki.ru: обход, карточки, перепроверка цены', () => {
  let fh, shop, partner, hz;
  const byPath = async (p) => (await shop.db.query("SELECT * FROM webshop.ext_products WHERE source = 'hozyain' AND path = $1", [p])).rows[0];

  test.before(async () => {
    fh = await fakeHozyain();
    shop = await startShop('hozyain', { HOZYAIN_SYNC: 'on', HOZYAIN_AUTOSTART: 'off', HOZYAIN_URL: fh.url, HOZYAIN_DELAY_MS: '0' }, { app: { sleep: async () => {} } });
    partner = shop.services.partner;
    hz = partner.get('hozyain');
  });
  test.after(async () => { await shop.stop(); await fh.close(); });

  test('обход: товары из карты каталога, блог и файлы не берутся', async () => {
    const r = await hz.syncListings();
    assert.equal(r.error, '');
    const paths = (await shop.db.query("SELECT path FROM webshop.ext_products WHERE source = 'hozyain' ORDER BY path")).rows.map((x) => x.path);
    assert.equal(paths.length, 7);
    assert.ok(paths.every((p) => p.startsWith('product/')));
    assert.ok(!fh.st.hits.includes('/sitemap-files.xml'), 'карта файлов не нужна');
  });

  test('карточки: в каталоге только то, что продаётся; фото скачивается; категории', async () => {
    await hz.syncDetails({ limit: 20 });
    assert.equal(Number((await byPath(ESIM)).price), 100490);
    assert.equal((await byPath('product/apple-iphone-15-pro-128gb-white-titanium/')).in_stock, false, '404 - снят с продажи');
    const lego = await byPath('product/konstruktor-lego-ideas-21376-orange-cat/');
    assert.equal(Number(lego.price), 0, 'не электроника - на сайт не попадает');
    shop.services.catalog.invalidate(); await shop.services.catalog.ensure();
    const models = shop.services.catalog.models.filter((m) => m.ext && m.ext.source === 'hozyain');
    const byTitle = Object.fromEntries(models.map((m) => [m.title, m]));
    assert.equal(byTitle['Телефон Apple iPhone 17 256GB, Цвет: Туманно-синий (SIM+eSIM)'].type, 'Смартфоны');
    assert.equal(byTitle['Смарт-часы Apple Watch Hermes Series 11 (2025) 42 мм, ремешок Faubourg Party, цвет: полуночно-синий (Bleu Nuit)'], undefined, 'нет цены - нет на сайте');
    const pre = byTitle['Телефон Samsung Galaxy S25 Ultra 12/256GB, цвет: розово-золотой титан (Titanium Pinkgold)'];
    assert.equal(pre.inStock, false);
    const ip = byTitle['Телефон Apple iPhone 17 Pro 256GB, eSIM (электронная SIM-карта), Цвет: Космический оранжевый'];
    const img = await fetch(`${shop.base}/media/x/${ip.ext.id * 10}/360.jpg`);
    assert.equal(img.status, 200, 'фото с их сайта');
    const page = (await client(shop.base).get(`/p/${ip.slug}`)).text;
    assert.match(page, /100\s490\s₽/);
  });

  test('перед заказом: свежая цена с их страницы; товар пропал - нет в наличии', async () => {
    assert.deepEqual(await partner.verify(ESIM, 'hozyain'), { price: 100490, inStock: true });
    const path = 'product/samsung-galaxy-s25-ultra-12-256gb-titanium-black/';
    fh.st.edit[`/${path}`] = (h) => h.replace(/76490/g, '74990');
    assert.deepEqual(await partner.verify(path, 'hozyain'), { price: 74990, inStock: true });
    assert.equal(Number((await byPath(path)).price), 74990, 'новая цена сразу записана');
    fh.st.gone.add(`/product/apple-iphone-17-256gb-mist-blue/`);
    assert.deepEqual(await partner.verify('product/apple-iphone-17-256gb-mist-blue/', 'hozyain'), { price: 0, inStock: false });
  });
});
