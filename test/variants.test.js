'use strict';
// Кнопки выбора памяти, цвета и SIM в карточке электроники: ведут на соседние товары той же модели, на кнопке - цена.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client } = require('./helpers');
const { toneOf } = require('../src/variants');

test('цвет для кнопки - как написан в названии; английский важнее русского', () => {
  assert.deepEqual(toneOf('Смартфон Apple iPhone 17 Pro 256 ГБ («Насыщенный синий» | Deep Blue) (SIM+eSIM)'), { key: 'blue', label: 'Deep Blue' });
  assert.deepEqual(toneOf('Телефон Samsung Galaxy S25 Ultra 12/256 ГБ, : угольно-черный титан (Titanium Jetblack)'), { key: 'jetblack', label: 'Titanium Jetblack' });
  assert.equal(toneOf('Samsung Galaxy S25 Ultra 12 256GB Titanium White Silver (Snapdragon)').key, 'whitesilver');
  assert.deepEqual(toneOf('Беспроводные наушники Apple AirPods Pro 3 (Темно-синий)'), { key: 'blue dark', label: 'Темно-синий' });
  assert.deepEqual(toneOf('Airpods Pro 3 (Барби)'), { key: 'barbie', label: 'Барби' });
  assert.equal(toneOf('Часы Apple Watch Series 11, 42 мм, титан золотого цвета').label, '', 'неудачная подпись - берётся цвет из фильтра');
});

test.describe('выбор памяти, цвета и SIM в карточке', () => {
  let shop; let c;
  const cat = () => shop.services.catalog;
  const add = async (source, title, price, inStock = true) => (await shop.db.query(
    "INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ($1, $2, 'Смартфоны', $3, $4, $5, '[\"https://x.test/a.jpg\"]'::jsonb) RETURNING id",
    [source, `p/${Math.random().toString(36).slice(2)}`, title, price, inStock])).rows[0].id;
  const model = (re) => cat().models.find((m) => re.test(m.title));
  const opts = (rows, field) => (rows.find((r) => r.field === field) || { options: [] }).options;

  test.before(async () => {
    shop = await startShop('variants', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off' });
    await add('biggeek', 'Смартфон Apple iPhone 17 Pro 256 ГБ («Насыщенный синий» | Deep Blue) (SIM+eSIM)', 112990);
    await add('biggeek', 'Смартфон Apple iPhone 17 Pro 256 ГБ («Насыщенный синий» | Deep Blue) (eSIM)', 106990);
    await add('biggeek', 'Смартфон Apple iPhone 17 Pro 512 ГБ («Насыщенный синий» | Deep Blue) (SIM+eSIM)', 132990);
    await add('biggeek', 'Смартфон Apple iPhone 17 Pro 1 ТБ («Насыщенный синий» | Deep Blue) (SIM+eSIM)', 152990, false);
    await add('biggeek', 'Смартфон Apple iPhone 17 Pro 256 ГБ («Космический оранжевый» | Cosmic Orange) (SIM+eSIM)', 105990);
    await add('hozyain', 'Телефон Apple iPhone 17 Pro 512GB, Цвет: Серебристый (SIM+eSIM)', 129990);   // серебристого 256 нет - кнопка ведёт на 512
    await add('baza', 'Смартфон Apple iPhone 17 Pro Max 256 ГБ (Deep Blue) (SIM+eSIM)', 125990);      // другая модель - не в кнопках
    await add('baza', 'Чехол для iPhone 17 Pro MagSafe Benks (Deep Blue)', 2990);                       // аксессуар - не в кнопках
    await add('baza', 'Samsung Galaxy S25 Ultra 12 256GB Titanium Jetblack', 77990);
    await add('baza', 'Samsung Galaxy S25 Ultra 12 256GB Titanium Black', 70990);
    await add('baza', 'Samsung Galaxy S25 Ultra 12 512GB Titanium Black', 80990);
    cat().invalidate(); await cat().ensure();
    c = client(shop.base);
  });
  test.after(async () => { await shop.stop(); });

  test('ряды «Память», «SIM», «Цвет» с ценами; кнопки ведут на тот же цвет и SIM', () => {
    const m = model(/17 Pro 256 ГБ .*Deep Blue.*SIM\+eSIM/);
    const rows = cat().variants(m);
    assert.deepEqual(rows.map((r) => r.title), ['Память', 'SIM', 'Цвет']);
    const mem = opts(rows, 'storage');
    assert.deepEqual(mem.map((o) => [o.value, o.price, o.active, o.inStock]), [['256 ГБ', 112990, true, true], ['512 ГБ', 132990, false, true], ['1 ТБ', 152990, false, false]]);
    assert.equal(mem[1].slug, model(/17 Pro 512 ГБ .*Deep Blue/).slug);
    assert.ok(mem.every((o) => o.exact), 'тот же цвет и SIM у всех вариантов памяти');
    const sim = opts(rows, 'sim');
    assert.deepEqual(sim.map((o) => [o.value, o.price, o.active]), [['eSIM', 106990, false], ['SIM + eSIM', 112990, true]]);
    const tone = opts(rows, 'tone');
    assert.deepEqual(tone.map((o) => o.label).sort(), ['Cosmic Orange', 'Deep Blue', 'Серебристый']);
    const silver = tone.find((o) => o.label === 'Серебристый');
    assert.equal(silver.price, 129990);
    assert.equal(silver.exact, false, 'серебристого 256 ГБ нет - ближайший вариант (512 ГБ) помечен');
    assert.ok(tone.find((o) => o.label === 'Deep Blue').swatch, 'кружок цвета');
    assert.equal(rows.flatMap((r) => r.options).some((o) => /Max|Чехол/.test(cat().bySlug.get(o.slug).title)), false, 'Pro Max и чехлы - не варианты');
  });

  test('Samsung: Jetblack и Black - разные кнопки цвета, память своя', () => {
    const m = model(/S25 Ultra 12 256GB Titanium Black/);
    const rows = cat().variants(m);
    assert.deepEqual(opts(rows, 'tone').map((o) => [o.label, o.active]).sort(), [['Titanium Black', true], ['Titanium Jetblack', false]]);
    assert.deepEqual(opts(rows, 'storage').map((o) => o.value), ['256 ГБ', '512 ГБ']);
  });

  test('сравнение: «Сравнить с iPhone 17 Pro Max» в карточке; страница сравнения выделяет отличия', async () => {
    const m = model(/17 Pro 256 ГБ .*Deep Blue.*SIM\+eSIM/);
    const cmp = cat().compareWith(m);
    assert.deepEqual(cmp.map((x) => x.line), ['iPhone 17 Pro Max']);
    assert.match(cmp[0].model.title, /Pro Max 256/, 'та же память');
    const page = (await c.get(`/p/${m.slug}`)).text;
    assert.match(page, /Сравнить с: <a href="\/compare\?a=/);
    const r = await c.get(`/compare?a=${m.slug}&b=${cmp[0].model.slug}`);
    assert.equal(r.status, 200);
    assert.match(r.text, /iPhone 17 Pro или iPhone 17 Pro Max\?/);
    assert.match(r.text, /<tr class="is-diff"><th>Модель<\/th>/);
    assert.match(r.text, /<tr class=""><th>Память<\/th><td>256 ГБ<\/td><td>256 ГБ<\/td>/);
    assert.match(r.text, /256 ГБ · 512 ГБ · 1 ТБ/, 'варианты памяти модели');
    assert.match(r.text, /noindex/);
    assert.equal((await c.get('/compare?a=nope&b=nope')).status, 404);
  });

  test('плитки моделей вверху раздела: модели с ценой «от», выбор плитки - фильтр по модели', async () => {
    const r = cat().search({ dept: 'elektronika', type: 'Смартфоны' });
    assert.deepEqual(r.tiles.map((t) => [t.line, t.count, t.from]), [['iPhone 17 Pro', 5, 105990], ['Galaxy S25 Ultra', 3, 70990], ['iPhone 17 Pro Max', 1, 125990]]);
    let page = (await c.get('/catalog?dept=elektronika&type=%D0%A1%D0%BC%D0%B0%D1%80%D1%82%D1%84%D0%BE%D0%BD%D1%8B')).text;
    assert.match(page, /class="ltiles"/);
    assert.match(page, /model=iPhone\+17\+Pro\+Max"/);
    page = (await c.get('/catalog?dept=elektronika&type=%D0%A1%D0%BC%D0%B0%D1%80%D1%82%D1%84%D0%BE%D0%BD%D1%8B&model=iPhone+17+Pro&mem=512+%D0%93%D0%91')).text;
    assert.match(page, /class="ltile is-active"/);
    assert.equal(cat().search({ dept: 'elektronika', type: 'Смартфоны', model: 'iPhone 17 Pro', mem: '512 ГБ' }).tiles.length, 3, 'выбор модели и памяти не прячет другие плитки');
    assert.deepEqual(cat().search({ dept: 'elektronika' }).tiles, [], 'без категории или бренда плиток нет');
  });

  test('в карточке на сайте: кнопки-ссылки с ценой, у единственного варианта рядов нет', async () => {
    const m = model(/17 Pro 256 ГБ .*Deep Blue.*SIM\+eSIM/);
    const page = (await c.get(`/p/${m.slug}`)).text;
    assert.match(page, /class="vsel"/);
    assert.match(page, /<b>Память<\/b>/);
    assert.match(page, new RegExp(`href="/p/${model(/17 Pro 512 ГБ .*Deep Blue/).slug}"`));
    assert.match(page, /132\s?990/);
    assert.match(page, /aria-current="true"/);
    const max = model(/Pro Max/);
    assert.doesNotMatch((await c.get(`/p/${max.slug}`)).text, /class="vsel"/);
  });
});
