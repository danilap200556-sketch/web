'use strict';
// Категории электроники для покупателя: смартфоны без слова «смартфон», игры и геймпады отдельно, порядок категорий,
// аксессуары с фильтрами «Вид» и «Для устройства», бренды у товаров без бренда в названии.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client } = require('./helpers');
const { typeOfRow, detectBrand, TYPE_NAMES } = require('../src/ext');
const { parseSpecs } = require('../src/specs');

test('категория по названию: смартфоны по линейке, игры, геймпады, приставки, аксессуары', () => {
  const t = (x) => typeOfRow(x, '');
  assert.equal(t('Samsung Galaxy S26 12 256GB Black (Exynos)'), 'Смартфоны');
  assert.equal(t('Google Pixel 11 Pro 12/256GB Obsidian'), 'Смартфоны');
  assert.equal(t('OnePlus 15 16/512GB Sand Storm'), 'Смартфоны');
  assert.equal(t('Xiaomi 18 Pro 12/256GB Black'), 'Смартфоны');
  assert.equal(t('Samsung Galaxy Z Fold 8 12/256GB Cream'), 'Смартфоны');
  assert.equal(t('Xiaomi Redmi Pad SE'), 'Планшеты');
  assert.equal(t('Samsung Galaxy Watch 8 44mm'), 'Часы и браслеты');
  assert.equal(t('Samsung Galaxy Buds 4 Pro Black'), 'Наушники');
  assert.equal(t('Astro Bot (PS5)'), 'Игры');
  assert.equal(t('Диск PS5 EA FC 26'), 'Игры');
  assert.equal(t('Donkey Kong Bananza (Nintendo Switch 2, русские субтитры)'), 'Игры');
  assert.equal(t('Геймпад Dualsense Белый'), 'Геймпады и рули');
  assert.equal(t('Геймпад Xbox Carbon Black'), 'Геймпады и рули');
  assert.equal(t('Logitech G923'), 'Геймпады и рули');
  assert.equal(t('Портативная игровая консоль Nintendo Switch 2'), 'Игровые приставки');
  assert.equal(t('Комплект Sony PlayStation 5 Pro + геймпад + зарядная станция'), 'Игровые приставки');
  assert.equal(t('Евровилка для MacBook'), 'Аксессуары');
  assert.equal(t('Картриджи Instax Mini Glossy Films 10 Shots'), 'Аксессуары');
  assert.equal(t('Instax Mini 12 Blue'), 'Камеры и дроны');
  assert.equal(t('Чехол Protect для iPhone 16 Pro Magsafe Clear Case'), 'Аксессуары');
  // поставщик положил технику к аксессуарам - категория по названию
  assert.equal(typeOfRow('Игровая приставка Sony PlayStation Portal (Black)', 'Игровые консоли>Аксессуары к приставкам'), 'Игровые приставки');
  assert.equal(typeOfRow('Геймпад Dualsense Белый', 'Аксессуары к приставкам'), 'Геймпады и рули');
  assert.equal(typeOfRow('Magic Keyboard for iPad Pro 11-inch Black', 'Аксессуары для iPad'), 'Аксессуары');
  assert.equal(typeOfRow('Стилус Apple Pencil Pro', 'Аксессуары для iPad'), 'Аксессуары');
  assert.equal(t('Фитнес-браслет WHOOP Peak 5.0 Черный с годовой подпиской'), 'Часы и браслеты');
  assert.equal(t('Google Fitbit Air Obsidian Black'), 'Часы и браслеты');
});

test('бренд у товаров без бренда в названии', () => {
  assert.equal(detectBrand('Геймпад Dualsense Белый'), 'Sony');
  assert.equal(detectBrand('Геймпад Xbox Robot White'), 'Microsoft');
  assert.equal(detectBrand('Умная колонка Яндекс Станция 3 (Черный)'), 'Яндекс');
  assert.equal(detectBrand('Очки виртуальной реальности Oculus Quest 3S 128Gb'), 'Meta');
  assert.equal(detectBrand('Картридж NS2 Animal Crossing'), 'Nintendo');
});

test('аксессуары: вид и устройство', () => {
  const a = (x) => { const s = parseSpecs({ title: x, type: 'Аксессуары' }); return [s.acc, s.for || '']; };
  assert.deepEqual(a('Защитное стекло Remax 9Н для iPhone 17 Pro (С черной рамкой)'), ['Защитные стёкла и плёнки', 'iPhone 17 Pro']);
  assert.deepEqual(a('Кевларовый чехол MagSafe Benks ArmorTint для iPhone 17 Pro Max (DawnLight Gold)'), ['Чехлы и обложки', 'iPhone 17 Pro Max']);
  assert.deepEqual(a('Защитное стекло Remax для Samsung Galaxy S25 Ultra (Антишпион)'), ['Защитные стёкла и плёнки', 'Galaxy S25 Ultra']);
  assert.deepEqual(a('Сетевое зарядное устройство Samsung мощностью 45 Вт (USB-C)'), ['Зарядки и кабели', '']);
  assert.deepEqual(a('Карта памяти Samsung microSDXC 256Gb Evo Plus'), ['Карты памяти', '']);
  assert.deepEqual(a('Аквабокс для GoPro 13, 12, 11 Telesin'), ['Чехлы и обложки', 'GoPro 13']);
  const phone = parseSpecs({ title: 'Смартфон Apple iPhone 17 Pro 256 ГБ (Silver)', type: 'Смартфоны' });
  assert.equal(phone.acc, undefined, 'у техники нет вида аксессуара');
  assert.equal(phone.family, 'iPhone');
});

test('порядок категорий для покупателя', () => {
  assert.deepEqual(TYPE_NAMES.slice(0, 5), ['Смартфоны', 'Планшеты', 'Компьютеры и ноутбуки', 'Часы и браслеты', 'Наушники']);
  assert.equal(TYPE_NAMES[TYPE_NAMES.length - 1], 'Другая электроника');
});

test.describe('категории в каталоге', () => {
  let shop;
  const page = async (qs = '') => (await client(shop.base).get(`/catalog?dept=elektronika${qs}`)).text;
  const bar = (t) => /<nav class="quickbar"[\s\S]*?<\/nav>/.exec(t)[0];
  test.before(async () => {
    shop = await startShop('elcats', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off' });
    const add = (title, price, section = '') => shop.db.query(
      "INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ('baza', $1, $2, $3, $4, TRUE, '[\"https://x.test/a.jpg\"]'::jsonb)",
      [`p/${Math.random().toString(36).slice(2)}`, section, title, price]);
    for (const [t, p] of [['Samsung Galaxy S26 12 256GB Black (Exynos)', 62390], ['Смартфон Apple iPhone 17 256 ГБ (Black) (SIM+eSIM)', 77490],
      ['Защитное стекло Remax 9Н для iPhone 17 (С черной рамкой)', 1200], ['Защитное стекло Remax 9Н для iPhone 17 Pro (С черной рамкой)', 1200],
      ['Кевларовый чехол MagSafe Benks ArmorAir для iPhone 17 Pro', 4300], ['Кабель Apple USB-C - USB-C Cable 1m (Белый)', 2000],
      ['Геймпад Dualsense Белый', 7600], ['Astro Bot (PS5)', 4400], ['Mac mini M6 16GB 256GB Silver', 76500]]) await add(t, p);
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); });

  test('Samsung без слова «смартфон» - в смартфонах; Mac mini - в компьютерах; игры и геймпады отдельно', async () => {
    const b = bar(await page());
    assert.match(b, /📱<\/span>Смартфоны <i>2<\/i>/);
    assert.match(b, /💻<\/span>Компьютеры и ноутбуки <i>1<\/i>/);
    assert.match(b, /🎮<\/span>Геймпады и рули <i>1<\/i>/);
    assert.match(b, /💿<\/span>Игры <i>1<\/i>/);
    assert.ok(b.indexOf('Смартфоны') < b.indexOf('Компьютеры') && b.indexOf('Игры') < b.indexOf('Аксессуары'));
    assert.doesNotMatch(b, /Другая электроника/);
  });

  test('аксессуары: строки «Вид» и «Для устройства», выбор сужает товары', async () => {
    const acc = encodeURIComponent('Аксессуары');
    let t = await page(`&type=${acc}`);
    let b = bar(t);
    assert.match(b, /<span class="quickbar__t">Вид<\/span>/);
    assert.match(b, />Защитные стёкла и плёнки <i>2<\/i></);
    assert.match(b, />Чехлы и обложки <i>1<\/i></);
    assert.match(b, /<span class="quickbar__t">Для устройства<\/span>/);
    assert.match(b, />iPhone 17 Pro <i>2<\/i></);
    assert.doesNotMatch(b, /quickbar__t">Линейка/);
    t = await page(`&type=${acc}&for=${encodeURIComponent('iPhone 17 Pro')}`);
    assert.match(t, /для iPhone 17 Pro \(С черной рамкой\)/);
    assert.match(t, /ArmorAir для iPhone 17 Pro/);
    assert.doesNotMatch(t, /для iPhone 17 \(С черной рамкой\)/);
  });
});
