'use strict';
// Фильтр «Модель» в каталоге: после выбора бренда - линейки бренда (Nike → Dunk Low, Air Force 1; Jordan → Air Jordan 1 Low).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client, addProduct } = require('./helpers');
const { modelLine } = require('../src/modelline');
const { parseName } = require('../src/model');

test('линейка из названия: без цвета и пометок выпуска', () => {
  const line = (name) => { const p = parseName(name); return modelLine({ brand: p.brand, model: p.model, dept: 'shoes' }); };
  assert.equal(line('Кроссовки Nike Dunk Low Retro SE «Triple Black»'), 'Dunk Low');
  assert.equal(line("Кроссовки Nike Air Force 1 '07 Triple Black"), 'Air Force 1');
  assert.equal(line('Кроссовки Nike Air Jordan 1 Low SE Medium Olive/Light Orewood Brown/Sail'), 'Air Jordan 1 Low');
  assert.equal(line('Кроссовки New Balance 9060 Rain Cloud Grey'), '9060');
  assert.equal(line('Кроссовки On Cloudtilt Black/Ivory'), 'Cloudtilt');
  assert.equal(line('Кроссовки On Cloud X 4 Ivory'), 'Cloud X 4');
  assert.equal(line('Кроссовки adidas Originals Samba OG Cloud White'), 'Samba');
  assert.equal(line('Кроссовки Jordan 4 Retro Military Black'), 'Jordan 4');
  assert.equal(line('Кеды Converse Chuck 70 Hi Black'), 'Chuck 70 Hi');
  assert.equal(line('Кроссовки adidas Yeezy Boost 350 V2 Onyx'), 'Yeezy Boost 350 V2');
  assert.equal(modelLine({ brand: 'Apple', model: 'iPhone 17', dept: 'electronics' }), '', 'электроника - свои фильтры');
});

test.describe('фильтр «Модель» в каталоге', () => {
  let shop;
  test.before(async () => {
    shop = await startShop('modelline');
    await addProduct(shop.db, { sku: 'DL-1_42', name: 'Кроссовки Nike Dunk Low Retro «Panda»', price: 11990, qty: 1 });
    await addProduct(shop.db, { sku: 'DL-2_43', name: 'Кроссовки Nike Dunk Low SE «Triple Black»', price: 12990, qty: 1 });
    await addProduct(shop.db, { sku: 'AF-1_42', name: "Кроссовки Nike Air Force 1 '07 White", price: 10990, qty: 1 });
    await addProduct(shop.db, { sku: 'SB-1_40', name: 'Кроссовки adidas Samba OG Cloud White', price: 13990, qty: 1 });
    await addProduct(shop.db, { sku: 'GZ-1_40', name: 'Кроссовки adidas Gazelle Indoor Blue', price: 12990, qty: 1 });
    await addProduct(shop.db, { sku: 'AJ-1_42', name: 'Кроссовки Nike Air Jordan 1 Low SE Medium Olive', price: 14990, qty: 1 });
    await addProduct(shop.db, { sku: 'AJ-2_43', name: 'Кроссовки Jordan 1 Low Panda', price: 13990, qty: 1 });
    await addProduct(shop.db, { sku: 'AJ-4_44', name: 'Кроссовки Air Jordan 4 Retro Military Black', price: 21990, qty: 1 });
  });
  test.after(async () => { await shop.stop(); });

  const titles = (html) => [...html.matchAll(/<h3 class="card__title">([^<]+)<\/h3>/g)].map((m) => m[1]).sort();

  test('без бренда блока нет; выбран Nike - линейки Nike с числом моделей', async () => {
    assert.doesNotMatch((await client(shop.base).get('/catalog?dept=obuv')).text, /<summary>Модель/);
    const page = (await client(shop.base).get('/catalog?dept=obuv&brand=Nike')).text;
    assert.match(page, /<summary>Модель Nike<\/summary>/);
    assert.match(page, /value="Nike\|Dunk Low"[^>]*><span>Dunk Low<\/span><i>2<\/i>/);
    assert.match(page, /value="Nike\|Air Force 1"[^>]*><span>Air Force 1<\/span><i>1<\/i>/);
    assert.doesNotMatch(page, /value="adidas\|/);
  });

  test('выбрана линейка: только её модели, заголовок «Nike Dunk Low», метка фильтра; другой бренд без ограничения', async () => {
    const page = (await client(shop.base).get('/catalog?dept=obuv&brand=Nike&line=Nike%7CDunk%20Low')).text;
    assert.equal(titles(page).length, 2);
    assert.ok(titles(page).every((t) => /Dunk Low/.test(t)), titles(page).join());
    assert.match(page, /<h1>Nike Dunk Low<\/h1>/);
    assert.match(page, /class="fchip"[^>]*>Dunk Low/);
    assert.match(page, /value="Nike\|Air Force 1"[^>]*><span>Air Force 1/, 'другие линейки можно добавить');
    const two = (await client(shop.base).get('/catalog?dept=obuv&brand=Nike&brand=adidas&line=Nike%7CDunk%20Low')).text;
    assert.equal(titles(two).length, 4, 'Dunk Low и все adidas');
    assert.match(two, /<span>Samba <small class="muted">adidas<\/small><\/span>/);
  });

  test('Nike со словом Jordan - в бренде Jordan; линейки «Jordan 1 Low», «Jordan 4»', async () => {
    const nike = (await client(shop.base).get('/catalog?dept=obuv&brand=Nike')).text;
    assert.ok(!titles(nike).some((t) => /Jordan/.test(t)), titles(nike).join());
    assert.doesNotMatch(nike, /value="Nike\|Air Jordan/);
    const jordan = (await client(shop.base).get('/catalog?dept=obuv&brand=Jordan')).text;
    assert.equal(titles(jordan).length, 3);
    assert.match(jordan, /value="Jordan\|Jordan 1 Low"[^>]*><span>Jordan 1 Low<\/span><i>2<\/i>/);
    assert.match(jordan, /value="Jordan\|Jordan 4"[^>]*><span>Jordan 4<\/span><i>1<\/i>/);
  });
});
