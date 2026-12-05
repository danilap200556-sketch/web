'use strict';
// Стоп-лист брендов: товары PITAKA (и других брендов из списка) не попадают на сайт, в поиск, карту сайта и подборки.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client, adminLogin } = require('./helpers');

test.describe('стоп-лист брендов', () => {
  let shop; let c;
  const cat = () => shop.services.catalog;
  const add = (section, title, price) => shop.db.query(
    "INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ('baza', $1, $2, $3, $4, true, '[\"https://x.test/a.jpg\"]'::jsonb)",
    [`p/${Math.random().toString(36).slice(2)}`, section, title, price]);

  test.before(async () => {
    shop = await startShop('stopbrands', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off' });
    await add('Смартфоны', 'Смартфон Apple iPhone 17 Pro 256 ГБ (Deep Blue) (SIM+eSIM)', 112990);
    await add('Аксессуары', 'Чехол PITAKA MagEZ Case 6 для iPhone 17 Pro (Black/Grey)', 6990);
    await add('Аксессуары', 'Чехол-накладка Pitaka Ultra-Slim для iPhone 17 Pro', 5990);
    await add('Аксессуары', 'Чехол Benks MagSafe для iPhone 17 Pro (Black)', 3990);
    await add('Аксессуары', 'Подставка Apitakam для часов', 990);
    await add('Аксессуары', 'Чехол Питака для iPhone 17 Pro', 4990);   // другое слово - не скрывается
    cat().invalidate(); await cat().ensure();
    c = client(shop.base);
  });
  test.after(async () => { await shop.stop(); });

  test('PITAKA по умолчанию скрыта везде: каталог, поиск, карточка, подборка к смартфону, карта сайта', async () => {
    assert.equal(cat().models.some((m) => /\bpitaka\b/i.test(m.title)), false);
    assert.deepEqual(cat().allModels.filter((m) => m.hideReason === 'stop').length, 3);
    assert.ok(cat().models.some((m) => /Apitakam/.test(m.title)), 'слово целиком: Apitakam остаётся');
    assert.ok(cat().models.some((m) => /Benks/.test(m.title)));
    assert.doesNotMatch((await c.get('/catalog?q=pitaka')).text, /MagEZ/);
    const hidden = cat().allModels.find((m) => /MagEZ/.test(m.title));
    assert.equal((await c.get(`/p/${hidden.slug}`)).status, 404);
    const phone = cat().models.find((m) => /iPhone 17 Pro 256/.test(m.title));
    const page = (await c.get(`/p/${phone.slug}`)).text;
    assert.doesNotMatch(page, /PITAKA|Pitaka/);
    assert.match(page, /Benks/);
    assert.doesNotMatch((await c.get('/sitemap.xml')).text, new RegExp(hidden.slug));
  });

  test('админка: список брендов меняется, товары показываются и скрываются сразу', async () => {
    const owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    const page = (await owner.c.get('/admin/electronics')).text;
    assert.match(page, /Не показывать бренды/);
    assert.match(page, /name="stopBrands" value="PITAKA, Питака"/);
    assert.match(page, /Сейчас скрыто товаров: 3/);
    await owner.c.post('/admin/electronics/stop', { _csrf: owner.csrf, stopBrands: 'Pitaka, Benks' });
    await cat().ensure();
    assert.equal(cat().models.some((m) => /Benks|Pitaka|PITAKA/.test(m.title)), false);
    await owner.c.post('/admin/electronics/stop', { _csrf: owner.csrf, stopBrands: '' });
    await cat().ensure();
    assert.equal(cat().models.filter((m) => /\bpitaka\b/i.test(m.title)).length, 2, 'пустой список - ничего не скрыто');
    await owner.c.post('/admin/electronics/stop', { _csrf: owner.csrf, stopBrands: 'PITAKA' });
    await cat().ensure();
    assert.equal(cat().models.some((m) => /\bpitaka\b/i.test(m.title)), false);
  });
});
