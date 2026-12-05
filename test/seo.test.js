'use strict';
// Поисковики: страницы моделей /elektronika/iphone-17-pro, карта сайта, robots.txt, разметка schema.org, коды Вебмастера, IndexNow.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client, adminLogin } = require('./helpers');
const { latinSlug, lineName } = require('../src/seo');

const ldOf = (text) => [...text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((x) => JSON.parse(x[1]));
const graphOf = (text) => ldOf(text).flatMap((x) => x['@graph'] || [x]);

test('адрес страницы - латиницей; у часов полное название', () => {
  assert.equal(latinSlug('iPhone 17 Pro'), 'iphone-17-pro');
  assert.equal(latinSlug('Часы и браслеты'), 'chasy-i-braslety');
  assert.equal(latinSlug('Смартфоны'), 'smartfony');
  assert.equal(latinSlug('Galaxy S25+'), 'galaxy-s25-plus');
  assert.equal(lineName({ family: 'Apple Watch', line: 'Series 11' }), 'Apple Watch Series 11');
  assert.equal(lineName({ family: 'iPhone', line: 'iPhone 17 Pro' }), 'iPhone 17 Pro');
});

test.describe('страницы моделей и карта сайта', () => {
  let shop; let c;
  const sent = [];
  const cat = () => shop.services.catalog;
  const add = async (section, title, price, inStock = true) => shop.db.query(
    "INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images) VALUES ('baza', $1, $2, $3, $4, $5, '[\"https://x.test/a.jpg\"]'::jsonb)",
    [`p/${Math.random().toString(36).slice(2)}`, section, title, price, inStock]);

  test.before(async () => {
    const fetchImpl = async (url, o = {}) => {
      if (String(url).startsWith('https://yandex.com/indexnow')) { sent.push(JSON.parse(o.body)); return new Response('', { status: 202 }); }
      throw new Error(`нет сети в тесте: ${url}`);
    };
    shop = await startShop('seo', { PARTNER_SYNC: 'off', BAZA_SYNC: 'off', PUBLIC_URL: 'https://shop.test', INDEXNOW: 'on' }, { app: { fetchImpl } });
    await add('Смартфоны', 'Смартфон Apple iPhone 17 Pro 256 ГБ (Deep Blue) (SIM+eSIM)', 112990);
    await add('Смартфоны', 'Смартфон Apple iPhone 17 Pro 256 ГБ (Deep Blue) (eSIM)', 106990);
    await add('Смартфоны', 'Смартфон Apple iPhone 17 Pro 512 ГБ (Deep Blue) (SIM+eSIM)', 132990);
    await add('Смартфоны', 'Смартфон Apple iPhone 17 Pro 256 ГБ (Cosmic Orange) (SIM+eSIM)', 105990);
    await add('Смартфоны', 'Смартфон Apple iPhone 17 Pro 1 ТБ (Deep Blue) (SIM+eSIM)', 152990, false);
    await add('Смартфоны', 'Смартфон Apple iPhone 17 Pro Max 256 ГБ (Deep Blue) (SIM+eSIM)', 125990);
    await add('Смартфоны', 'Samsung Galaxy S25 Ultra 12 256GB Titanium Black', 70990);
    await add('Часы и браслеты', 'Часы Apple Watch Series 11, 42 мм, корпус из алюминия (Jet Black)', 39990);
    await add('Аксессуары', 'Чехол Benks MagSafe для iPhone 17 Pro (Black)', 3990);
    cat().invalidate(); await cat().ensure();
    c = client(shop.base);
  });
  test.after(async () => { await shop.stop(); });

  test('страница модели: заголовок, цена «от», текст из каталога, таблица цен, товары, вопросы и разметка', async () => {
    const r = await c.get('/elektronika/iphone-17-pro');
    assert.equal(r.status, 200);
    assert.match(r.text, /<title>Купить Apple iPhone 17 Pro - цена от 105\s990\s₽ - /);
    assert.match(r.text, /<h1>Apple iPhone 17 Pro<\/h1>/);
    assert.match(r.text, /<link rel="canonical" href="https:\/\/shop\.test\/elektronika\/iphone-17-pro">/);
    assert.match(r.text, /Память: 256 ГБ, 512 ГБ\./, 'варианты в наличии - из названий товаров');
    assert.match(r.text, /SIM: SIM \+ eSIM, eSIM\./);
    assert.match(r.text, /Цены от 105\s990\s₽ до 132\s990\s₽/, 'цены - по товарам в наличии');
    assert.match(r.text, /<h2>Цены на Apple iPhone 17 Pro<\/h2>/);
    assert.match(r.text, /href="\/elektronika\/iphone-17-pro-max"/, 'соседняя модель линейки');
    assert.match(r.text, /Сколько стоит Apple iPhone 17 Pro\?/);
    assert.doesNotMatch(r.text, /Pro Max 256 ГБ \(Deep Blue\)<\/span>/);
    assert.match(r.text, /href="\/catalog\?dept=elektronika&amp;type=%D0%A1%D0%BC%D0%B0%D1%80%D1%82%D1%84%D0%BE%D0%BD%D1%8B&amp;brand=Apple&amp;model=iPhone\+17\+Pro"/);
    const g = graphOf(r.text);
    const product = g.find((x) => x['@type'] === 'Product');
    assert.deepEqual([product.offers['@type'], product.offers.lowPrice, product.offers.highPrice, product.offers.offerCount], ['AggregateOffer', '105990', '132990', '4']);
    assert.ok(g.find((x) => x['@type'] === 'FAQPage').mainEntity.length >= 3);
    assert.deepEqual(g.find((x) => x['@type'] === 'BreadcrumbList').itemListElement.map((x) => x.name), ['Главная', 'Электроника', 'Смартфоны', 'Apple iPhone', 'Apple iPhone 17 Pro']);
  });

  test('раздел, бренд, линейка и часы со своими адресами; неизвестный адрес - 404, заглавные буквы - переадресация', async () => {
    const t = await c.get('/elektronika/smartfony');
    assert.equal(t.status, 200);
    assert.match(t.text, /<title>Смартфоны - купить, цены от 70\s990\s₽/);
    assert.match(t.text, /Бренды: Apple, Samsung\./);
    assert.match(t.text, /href="\/elektronika\/galaxy-s25-ultra"/);
    assert.match(t.text, /href="\/elektronika\/apple">Apple<\/a>/);
    assert.ok(graphOf(t.text).some((x) => x['@type'] === 'ItemList'));
    const b = await c.get('/elektronika/apple');
    assert.match(b.text, /<h1>Техника Apple<\/h1>/);
    assert.match(b.text, /href="\/elektronika\/apple-watch-series-11"/);
    assert.equal((await c.get('/elektronika/iphone')).status, 200);
    const w = await c.get('/elektronika/apple-watch-series-11');
    assert.match(w.text, /<h1>Apple Watch Series 11<\/h1>/);
    assert.equal((await c.get('/elektronika/aksessuary')).status, 200);
    assert.equal((await c.get('/elektronika/nokia-3310')).status, 404);
    const up = await c.get('/elektronika/iPhone-17-Pro');
    assert.equal(up.status, 301);
    assert.equal(up.location, '/elektronika/iphone-17-pro');
  });

  test('карточка: путь через страницы раздела и модели, заголовок с ценой, разметка товара и пути', async () => {
    const m = cat().models.find((x) => /17 Pro 256 ГБ \(Deep Blue\) \(SIM/.test(x.title));
    const r = await c.get(`/p/${m.slug}`);
    assert.match(r.text, /<a href="\/elektronika\/smartfony">Смартфоны<\/a>.*<a href="\/elektronika\/iphone">Apple iPhone<\/a>.*<a href="\/elektronika\/iphone-17-pro">Apple iPhone 17 Pro<\/a>/s);
    assert.match(r.text, /<title>[^<]*- купить за 112\s990\s₽ - /);
    const g = graphOf(r.text);
    const p = g.find((x) => x['@type'] === 'Product');
    assert.equal(p.offers.itemCondition, 'https://schema.org/NewCondition');
    assert.equal(p.offers.url, `https://shop.test/p/${m.slug}`);
    assert.equal(g.find((x) => x['@type'] === 'BreadcrumbList').itemListElement.length, 6);
    assert.match(r.text, /<meta property="og:type" content="product">/);
  });

  test('каталог: раздел смартфонов указывает поисковику на постоянную страницу, внизу - ссылки на модели', async () => {
    const r = await c.get('/catalog?dept=elektronika&type=%D0%A1%D0%BC%D0%B0%D1%80%D1%82%D1%84%D0%BE%D0%BD%D1%8B');
    assert.match(r.text, /<link rel="canonical" href="https:\/\/shop\.test\/elektronika\/smartfony">/);
    assert.match(r.text, /class="wrap seolinks"/);
    assert.match(r.text, /<a href="\/elektronika\/iphone-17-pro">Apple iPhone 17 Pro<\/a>/);
    assert.doesNotMatch((await c.get('/catalog?dept=obuv')).text, /seolinks/, 'у обуви блока нет');
  });

  test('главная: магазин и поиск по сайту в разметке', async () => {
    const g = graphOf((await c.get('/')).text);
    assert.ok(g.some((x) => x['@type'] === 'OnlineStore'));
    assert.match(g.find((x) => x['@type'] === 'WebSite').potentialAction.target.urlTemplate, /\/catalog\?q=\{search_term_string\}/);
  });

  test('карта сайта: все видимые товары (и без наличия), страницы моделей и разделов; robots.txt', async () => {
    const sm = await c.get('/sitemap.xml');
    assert.equal(sm.status, 200);
    assert.match(sm.headers.get('content-type'), /xml/);
    for (const u of ['/elektronika/iphone-17-pro', '/elektronika/smartfony', '/elektronika/apple', '/brands', '/catalog?dept=elektronika'.replace('?', '\\?')]) assert.match(sm.text, new RegExp(`<loc>https://shop\\.test${u}</loc>`));
    const out = cat().models.find((x) => /1 ТБ/.test(x.title));
    assert.match(sm.text, new RegExp(`/p/${out.slug}<`), 'товар без наличия тоже в карте');
    assert.equal((sm.text.match(/<url>/g) || []).length, (await c.get('/sitemap-pages.xml')).text.match(/<url>/g).length + (await c.get('/sitemap-products-1.xml')).text.match(/<url>/g).length);
    assert.equal((await c.get('/sitemap-products-9.xml')).status, 404);
    const rb = (await c.get('/robots.txt')).text;
    assert.match(rb, /Sitemap: https:\/\/shop\.test\/sitemap\.xml/);
    assert.match(rb, /User-agent: Yandex[\s\S]*Clean-param: utm_source&utm_medium/);
    assert.match(rb, /Disallow: \/compare/);
  });

  test('IndexNow: новые адреса уходят в Яндекс один раз, файл ключа отдаётся', async () => {
    await shop.services.seo.pingIndexNow({ force: true });
    const urls = sent.flatMap((x) => x.urlList);
    assert.ok(urls.includes('https://shop.test/elektronika/iphone-17-pro'));
    assert.ok(urls.some((u) => u.startsWith('https://shop.test/p/')));
    assert.equal(new Set(urls).size, urls.length, 'без повторов');
    const key = sent[0].key;
    assert.equal(sent[0].host, 'shop.test');
    assert.equal(sent[0].keyLocation, `https://shop.test/indexnow/${key}.txt`);
    const kf = await c.get(`/indexnow/${key}.txt`);
    assert.equal(kf.text, key);
    assert.equal((await c.get('/indexnow/wrong.txt')).status, 404);
    const again = await shop.services.seo.pingIndexNow({ force: true });
    assert.equal(again.sent, 0, 'повторно не отправляется');
    const st = await shop.services.seo.status();
    assert.equal(st.on, true);
    assert.equal(st.sent, urls.length);
  });

  test('админка: коды Яндекс.Вебмастера и Google - в метатегах сайта', async () => {
    const owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    const page = (await owner.c.get('/admin/settings')).text;
    assert.match(page, /Поисковики: Яндекс и Google/);
    assert.match(page, /https:\/\/shop\.test\/sitemap\.xml/);
    const r = await owner.c.post('/admin/settings/seo', { _csrf: owner.csrf, yandex: '<meta name="yandex-verification" content="ab12cd34ef56" />', google: 'Gx_Test-123' });
    assert.equal(r.status, 302);
    const home = (await c.get('/')).text;
    assert.match(home, /<meta name="yandex-verification" content="ab12cd34ef56">/);
    assert.match(home, /<meta name="google-site-verification" content="Gx_Test-123">/);
    const ping = await owner.c.post('/admin/settings/seo/ping', { _csrf: owner.csrf });
    assert.equal(ping.status, 302);
  });
});
