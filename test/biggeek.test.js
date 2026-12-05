'use strict';
// biggeek.ru: разбор настоящих страниц (сохранены в test/fixtures/shops), варианты на одной странице, обход, перепроверка цены.
const test = require('node:test');
const assert = require('node:assert/strict');
const { fakeBiggeek, fixture } = require('./fake-shops');
const { startShop, adminLogin } = require('./helpers');
const { parseProduct, productPaths, variantLabel, bigImage } = require('../src/biggeek');
const { buildExtModels } = require('../src/ext');

const B = 'https://biggeek.ru';
const IPHONE = 'products/smartfon-apple-iphone-17-pro-256-gb-kosmiceskij-oranzevyj-cosmic-orange';

test('biggeek: iPhone 17 Pro - два варианта SIM на одной странице, у каждого своя цена и старая цена', () => {
  const d = parseProduct(fixture('biggeek-iphone-17-pro'), B);
  assert.equal(d.title, 'Смартфон Apple iPhone 17 Pro 256 ГБ («Космический оранжевый» | Cosmic Orange)');
  assert.equal(d.section, 'Apple > Смартфоны Apple iPhone > iPhone 17-я серия > iPhone 17 Pro');
  assert.equal(d.brand, 'Apple');
  assert.equal(d.sku, 'BG-34750');
  assert.equal(d.price, 103990);
  assert.equal(d.oldPrice, 115990);
  assert.equal(d.inStock, true);
  assert.match(d.description, /Страна производства/, 'характеристики - в описании');
  assert.deepEqual(d.variants.map((v) => [v.title, v.price, v.oldPrice, v.inStock]), [
    ['Смартфон Apple iPhone 17 Pro 256 ГБ («Космический оранжевый» | Cosmic Orange) (eSIM)', 103990, 115990, true],
    ['Смартфон Apple iPhone 17 Pro 256 ГБ («Космический оранжевый» | Cosmic Orange) (SIM+eSIM)', 105990, 121990, true],
  ]);
  for (const u of d.images) assert.match(u, /^https:\/\/images\.biggeek\.ru\/1\/870\//, 'фото - крупные, с их сервера картинок');
});

test('biggeek: Instax mini 12 - пять цветов с разными ценами и своими фото', () => {
  const d = parseProduct(fixture('biggeek-instax-mini-12'), B);
  assert.equal(d.variants.length, 5);
  assert.deepEqual(d.variants.map((v) => v.price), [7990, 8690, 9990, 9990, 9990]);
  assert.equal(d.variants[1].title, 'Фотоаппарат моментальной печати FUJIFILM instax mini 12 (Цветущий розовый | Blossom Pink)');
  assert.notEqual(d.variants[0].images[0], d.variants[1].images[0], 'у каждого цвета свои снимки');
  assert.equal(d.brand, 'Fujifilm');
});

test('biggeek: варианты без подписи (их нет в выборе на сайте) не берутся; один оставшийся - обычный товар', () => {
  const d = parseProduct(fixture('biggeek-native-union'), B);
  assert.equal(d.variants, undefined);
  assert.equal(d.price, 6490);
  assert.equal(d.inStock, true);
  assert.equal(d.brand, 'Native Union', 'бренд из разметки магазина, а не Apple из слова iPhone');
});

test('biggeek: одиночный вариант SIM не дописывается; игра - бренд Sony, категория «Игры»; нет в наличии и не электроника', () => {
  const honor = parseProduct(fixture('biggeek-honor-400'), B);
  assert.equal(honor.variants, undefined);
  assert.equal(honor.title, 'Смартфон HONOR 400, 12 ГБ + 256 ГБ («Пустынный золотой» | Desert Gold) (версия Global)');
  assert.equal(honor.images.length, 8);
  const game = parseProduct(fixture('biggeek-minecraft-ps5'), B);
  assert.equal(game.brand, 'Sony');
  const [m] = buildExtModels([{ id: 1, source: 'biggeek', path: 'products/igra', section: game.section, title: game.title, brand: game.brand, price: game.price, in_stock: true, images: game.images }]);
  assert.equal(m.type, 'Игры');
  const out = fixture('biggeek-honor-400').replace('"availability":"https:\\/\\/schema.org\\/InStock"', '"availability":"https:\\/\\/schema.org\\/OutOfStock"');
  assert.equal(parseProduct(out, B).inStock, false);
  const merch = fixture('biggeek-honor-400').replace('Смартфоны на Android</span>', 'Одежда и обувь</span>');
  assert.equal(parseProduct(merch, B), null, 'одежда, мерч, услуги, уценка - не берём');
  assert.equal(parseProduct('<html><body><h1>Раздел</h1></body></html>', B), null);
});

test('biggeek: подписи SIM как у других магазинов, адреса фото, адреса товаров из sitemap', () => {
  assert.equal(variantLabel('SIM-карта', 'eSIM'), 'eSIM');
  assert.equal(variantLabel('SIM-карта', 'nano-SIM и eSIM'), 'SIM+eSIM');
  assert.equal(variantLabel('SIM-карта', '2 nano-SIM и eSIM'), '2 SIM+eSIM');
  assert.equal(variantLabel('SIM-карта', 'nano-SIM и nano-SIM/microSD'), '2 SIM');
  assert.equal(variantLabel('Цвет', '«Белая глина» | Clay White'), 'Белая глина | Clay White');
  assert.equal(bigImage('//images.biggeek.ru/1/136/fef7/33954-635x@2x.png.webp'), 'https://images.biggeek.ru/1/870/fef7/33954-635x@2x.png');
  const urls = [`${B}`, `${B}/catalog/apple`, `${B}/products/a-1`, `${B}/products/a-1`, `${B}/products/b-2/`, `${B}/brands/apple`, 'https://evil.ru/products/x'];
  assert.deepEqual(productPaths(urls, B), [{ path: 'products/a-1', section: '' }, { path: 'products/b-2', section: '' }]);
});

test.describe('источник biggeek.ru: обход, варианты, перепроверка цены', () => {
  let fb, shop, partner, bg;
  const byPath = async (p) => (await shop.db.query("SELECT * FROM webshop.ext_products WHERE source = 'biggeek' AND path = $1", [p])).rows[0];

  test.before(async () => {
    fb = await fakeBiggeek();
    shop = await startShop('biggeek', { BIGGEEK_SYNC: 'on', BIGGEEK_AUTOSTART: 'off', BIGGEEK_URL: fb.url, BIGGEEK_DELAY_MS: '0' }, { app: { sleep: async () => {} } });
    partner = shop.services.partner;
    bg = partner.get('biggeek');
  });
  test.after(async () => { await shop.stop(); await fb.close(); });

  test('обход sitemap: только товары, закрытое в robots.txt пропускается', async () => {
    const r = await bg.syncListings();
    assert.equal(r.error, '');
    const paths = (await shop.db.query("SELECT path FROM webshop.ext_products WHERE source = 'biggeek' ORDER BY path")).rows.map((x) => x.path);
    assert.equal(paths.length, 7);
    assert.ok(!paths.some((p) => p.includes('secret')), 'robots.txt закрывает /products/secret-');
    assert.ok(!fb.st.hits.some((h) => h.includes('secret')));
    assert.ok(paths.every((p) => p.startsWith('products/')));
  });

  test('карточки: варианты становятся отдельными товарами, страница - служебной; в каталоге - варианты', async () => {
    await bg.syncDetails({ limit: 20 });
    const page = await byPath(IPHONE);
    assert.equal(Number(page.price), 0, 'сама страница с вариантами на сайте не показывается');
    const vars = (await shop.db.query("SELECT * FROM webshop.ext_products WHERE source = 'biggeek' AND path LIKE $1 ORDER BY price", [`${IPHONE}#%`])).rows;
    assert.deepEqual(vars.map((v) => [v.path.split('#')[1], Number(v.price), v.in_stock]), [['v69291', 103990, true], ['v69289', 105990, true]]);
    assert.match(vars[0].title, /\(eSIM\)$/);
    assert.equal(vars[0].section, 'Apple > Смартфоны Apple iPhone > iPhone 17-я серия > iPhone 17 Pro');
    assert.equal((await byPath('products/sold-out-page')).in_stock, false, '404 - снят с продажи');
    shop.services.catalog.invalidate(); await shop.services.catalog.ensure();
    const models = shop.services.catalog.models.filter((m) => m.ext && m.ext.source === 'biggeek');
    const titles = models.map((m) => m.title);
    assert.ok(titles.includes('Смартфон Apple iPhone 17 Pro 256 ГБ («Космический оранжевый» | Cosmic Orange) (SIM+eSIM)'));
    assert.equal(titles.filter((t) => /instax/.test(t)).length, 5);
    assert.ok(!titles.includes('Смартфон Apple iPhone 17 Pro 256 ГБ («Космический оранжевый» | Cosmic Orange)'));
    const ip = models.find((m) => /\(eSIM\)$/.test(m.title));
    assert.equal(ip.type, 'Смартфоны');
    assert.equal(ip.ext.url, `${fb.url}/${IPHONE}#v69291`);
    assert.match(await partner.imageUrl(ip.ext.id, 0), /^https:\/\/images\.biggeek\.ru\/1\/870\//, 'фото с их сервера картинок разрешены');
  });

  test('перед заказом цена проверяется у варианта; изменилась цена - видно; вариант пропал - нет в наличии', async () => {
    assert.deepEqual(await partner.verify(`${IPHONE}#v69289`, 'biggeek'), { price: 105990, inStock: true });
    fb.st.edit[`/${IPHONE}`] = (h) => h.replace(/"price":105990/g, '"price":107990').replace(/data-price="105990"/g, 'data-price="107990"');
    const sim = `${IPHONE}#v69291`;
    assert.deepEqual(await partner.verify(sim, 'biggeek'), { price: 103990, inStock: true });
    // кэш проверки - минута; проверяем другой вариант той же страницы: страница перечитана, цена второго варианта обновилась в базе
    assert.equal(Number((await byPath(`${IPHONE}#v69289`)).price), 107990);
    fb.st.edit[`/${IPHONE}`] = (h) => h.replace(/\{"id":69289,[^}]*?"valueIds":\{[^}]*\}\},?/, '');
    await bg.refreshDetail((await byPath(`${IPHONE}#v69289`)).id).catch(() => {});
    await shop.db.query("UPDATE webshop.ext_products SET detail_at = NULL WHERE source = 'biggeek' AND path LIKE $1", [`${IPHONE}%`]);
    await bg.syncDetails({ limit: 20 });
    const gone = await byPath(`${IPHONE}#v69289`);
    assert.equal(gone.in_stock, false, 'вариант исчез со страницы - снят с продажи');
    delete fb.st.edit[`/${IPHONE}`];
  });

  test('админка: карточка BigGeek, проверено за сутки', async () => {
    const owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    const page = (await owner.c.get('/admin/electronics')).text;
    assert.match(page, /Каталог: BigGeek \(biggeek\.ru\)/);
    assert.match(page, /Цена и наличие проверены за сутки/);
    assert.match(page, /раз в 20 ч/);
    const st = await bg.status();
    assert.ok(st.fresh_day >= 8, `проверено за сутки: ${st.fresh_day}`);
  });
});
