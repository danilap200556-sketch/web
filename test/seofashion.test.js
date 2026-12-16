'use strict';
// Поисковики и реклама: страницы обуви и одежды (/obuv/nike-dunk-low, /obuv/nike, /obuv/krossovki), путь в карточке товара,
// карта сайта, ссылки со страницы «Бренды», товарные фиды Яндекса (YML) и Google Merchant.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client, addProduct } = require('./helpers');

test.describe('страницы обуви и одежды, фиды', () => {
  let shop;
  const get = async (p) => client(shop.base).get(p);
  test.before(async () => {
    shop = await startShop('seofashion', { PUBLIC_URL: 'https://shop.test' });
    await addProduct(shop.db, { sku: 'DL-1_42', name: 'Кроссовки Nike Dunk Low Retro «Panda»', price: 11990, qty: 1 });
    await addProduct(shop.db, { sku: 'DL-1_43', name: 'Кроссовки Nike Dunk Low Retro «Panda»', price: 11990, qty: 2 });
    await addProduct(shop.db, { sku: 'DL-2_44', name: 'Кроссовки Nike Dunk Low SE «Triple Black»', price: 13990, qty: 1 });
    await addProduct(shop.db, { sku: 'AF-1_42', name: "Кроссовки Nike Air Force 1 '07 White", price: 10990, qty: 1 });
    await addProduct(shop.db, { sku: 'AF-2_41', name: "Кроссовки Nike Air Force 1 '07 Black", price: 10990, qty: 1 });
    await addProduct(shop.db, { sku: 'NB-1_40', name: 'Кроссовки New Balance 530 White Silver', price: 12990, qty: 1 });
    await addProduct(shop.db, { sku: 'NOPH-1_42', name: 'Кроссовки Nike Dunk Low Grey Fog', price: 12990, qty: 1, photo: false });   // без фото - скрыт
    await addProduct(shop.db, { sku: 'HD-1_M', name: 'Худи Stone Island Logo', price: 25000, qty: 1 });
    await addProduct(shop.db, { sku: 'HD-2_L', name: 'Худи Stone Island Patch', price: 27000, qty: 1 });
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); });

  test('страница линейки: заголовок, цены, размеры, вопросы, разметка', async () => {
    const r = await get('/obuv/nike-dunk-low');
    assert.equal(r.status, 200);
    assert.match(r.text, /<h1>Nike Dunk Low<\/h1>/);
    assert.match(r.text, /<title>Nike Dunk Low купить - цена от 11\s990\s₽, оригинал/);
    assert.match(r.text, /Размеры в наличии: 42–44 EU/);
    assert.match(r.text, /Цены от 11\s990\s₽ до 13\s990\s₽/);
    assert.match(r.text, /<link rel="canonical" href="https:\/\/shop\.test\/obuv\/nike-dunk-low">/);
    assert.match(r.text, /"@type":"ProductGroup"/);
    assert.match(r.text, /"@type":"FAQPage"/);
    assert.match(r.text, /Какие размеры есть в наличии\?/);
    assert.match(r.text, /href="\/obuv\/nike-air-force-1"/, 'другие модели бренда');
    assert.doesNotMatch(r.text, /Grey Fog/, 'скрытая модель не показывается');
    assert.equal((await get('/obuv/net-takoy')).status, 404);
  });

  test('страницы бренда и типа, одежда', async () => {
    let r = await get('/obuv/nike');
    assert.equal(r.status, 200);
    assert.match(r.text, /<h1>Обувь Nike<\/h1>/);
    assert.match(r.text, /href="\/obuv\/nike-dunk-low"[\s\S]*Nike Dunk Low/);
    r = await get('/obuv/krossovki');
    assert.match(r.text, /<h1>Кроссовки<\/h1>/);
    assert.match(r.text, /Бренды: Nike, New Balance/);
    r = await get('/odezhda/stone-island');
    assert.match(r.text, /<h1>Одежда Stone Island<\/h1>/);
  });

  test('карточка товара ведёт на страницы бренда и линейки; «Бренды» - на страницы брендов; карта сайта', async () => {
    const m = shop.services.catalog.byKey.get('DL-1');
    const p = (await get(`/p/${m.slug}`)).text;
    assert.match(p, /<a href="\/obuv\/nike">Обувь Nike<\/a>[\s\S]*<a href="\/obuv\/nike-dunk-low">Nike Dunk Low<\/a>/);
    assert.match((await get('/brands')).text, /href="\/obuv\/nike"/);
    const sm = (await get('/sitemap-pages.xml')).text;
    for (const u of ['/obuv/nike-dunk-low', '/obuv/nike', '/obuv/krossovki', '/odezhda/stone-island']) assert.ok(sm.includes(`https://shop.test${u}<`), u);
  });

  test('фид Яндекса по размерам (src/feeds.js): предложение на каждый размер в наличии, группа модели, цены, фото', async () => {
    // Адрес /feed/yandex.yml отдаёт основной фид src/feed.js (он уже загружен в Яндекс Бизнес); здесь - вариант по размерам
    assert.match((await get('/feed/yandex.yml')).text, /<yml_catalog/);
    await shop.services.catalog.ensure();
    const t = require('../src/feeds').yml(shop.services.catalog.models, { base: 'https://shop.test', shopName: 'Магазин', company: 'Магазин' });
    assert.match(t, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<yml_catalog date="/);
    assert.match(t, /<category id="1">Обувь<\/category>/);
    const offers = t.match(/<offer [\s\S]*?<\/offer>/g);
    const dunk = offers.filter((o) => /Dunk Low Retro/.test(o));
    assert.equal(dunk.length, 2, 'размеры 42 и 43');
    const g = dunk.map((o) => /group_id="(\d+)"/.exec(o)[1]);
    assert.equal(g[0], g[1], 'одна группа у модели');
    assert.match(dunk[0], /<price>11990<\/price>/);
    assert.match(dunk[0], /<picture>https:\/\/shop\.test\/media\/p\/\d+\/1280\.jpg<\/picture>/);
    assert.match(dunk[0], /<vendor>Nike<\/vendor>/);
    assert.match(dunk[0], /<vendorCode>DL-1<\/vendorCode>/);
    assert.match(dunk[0], /<param name="Размер" unit="EU">4[23]<\/param>/);
    assert.match(dunk[0], /<url>https:\/\/shop\.test\/p\/[^<]+utm_source=yandex&amp;utm_medium=feed<\/url>/);
    assert.ok(!t.includes('Grey Fog'), 'без фото - не в фиде');
  });

  test('фид Google Merchant', async () => {
    const t = (await get('/feed/google.xml')).text;
    assert.match(t, /<rss version="2.0" xmlns:g="http:\/\/base.google.com\/ns\/1.0">/);
    const items = t.match(/<item>[\s\S]*?<\/item>/g);
    assert.equal(items.length, 8, '6 пар обуви по размерам + 2 худи');
    const it = items.find((i) => /Triple Black/.test(i));
    assert.match(it, /<g:price>13990.00 RUB<\/g:price>/);
    assert.match(it, /<g:availability>in_stock<\/g:availability>/);
    assert.match(it, /<g:item_group_id>\d+<\/g:item_group_id>/);
    assert.match(it, /<g:size>44<\/g:size>/);
    assert.match(it, /<g:product_type>Обувь &gt; Кроссовки<\/g:product_type>/);
  });
});
