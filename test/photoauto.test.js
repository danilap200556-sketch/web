'use strict';
// Автоподбор фото: поиск по артикулу в магазинах (поддельные магазины), только страница с тем же артикулом, только белый фон,
// robots.txt, сохранение фото и появление модели на сайте, админка.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const sharp = require('sharp');
const { startShop, adminLogin, addProduct } = require('./helpers');
const { pageHasArticle, imagesOf, articleOf, isWhiteBackground, parseSources } = require('../src/photoauto');

const shot = (bg) => sharp({ create: { width: 400, height: 400, channels: 3, background: bg } })
  .composite([{ input: { create: { width: 200, height: 120, channels: 3, background: '#203040' } }, left: 100, top: 140 }]).jpeg().toBuffer();

async function fakeShop(routes) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    const r = routes[req.url.split('#')[0]];
    if (!r) { res.writeHead(404); return res.end('нет'); }
    res.writeHead(200, { 'content-type': Buffer.isBuffer(r) ? 'image/jpeg' : 'text/html; charset=utf-8' });
    res.end(r);
  });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  return { hits, base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((ok) => server.close(ok)) };
}

test('артикул на странице, фото из разметки, белый фон', async () => {
  assert.ok(pageHasArticle('<p>Артикул: DD8959-100</p>', 'DD8959-100'));
  assert.ok(pageHasArticle('<p>Арт. dd8959 100</p>', 'DD8959-100'));
  assert.ok(!pageHasArticle('<p>DD8959-1001</p>', 'DD8959-100'), 'часть другого артикула - не он');
  const html = `<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","image":["/a.jpg",{"url":"https://cdn.x/b.jpg"}]}</script>
    <meta property="og:image" content="/c.jpg">`;
  assert.deepEqual(imagesOf(html, 'https://shop.test/p/1'), ['https://shop.test/a.jpg', 'https://cdn.x/b.jpg', 'https://shop.test/c.jpg']);
  assert.equal(await isWhiteBackground(await shot('#ffffff')), true);
  assert.equal(await isWhiteBackground(await shot('#d8d8d8')), false, 'серый фон');
  assert.equal(await isWhiteBackground(await sharp({ create: { width: 100, height: 100, channels: 3, background: '#fff' } }).jpeg().toBuffer()), false, 'пустой снимок');
  assert.equal(articleOf({ key: 'DD8959-100' }), 'DD8959-100');
  assert.equal(articleOf({ key: '530' }), '', 'слишком короткий');
  assert.equal(articleOf({ key: 'ext:x', ext: {} }), '', 'электроника не ищется');
  assert.equal(parseSources('Магазин | https://a.test/s?q={article}\n# пояснение\nплохо').errors.length, 1);
});

test.describe('поиск фото для моделей без фото', () => {
  let shop; let a; let b; let blocked; let owner;
  test.before(async () => {
    const white = await shot('#ffffff'); const grey = await shot('#cfcfcf');
    a = await fakeShop({
      '/robots.txt': 'User-agent: *\nDisallow: /private',
      '/search/?q=DD8959-100': '<a href="/product/nike-air-force-1-dd8959-100.html">Nike Air Force 1 DD8959-100</a><a href="/cart">Корзина</a>',
      '/product/nike-air-force-1-dd8959-100.html': `<h1>Nike Air Force 1</h1><p>Артикул: DD8959-100</p>
        <script type="application/ld+json">{"@type":"Product","image":["/img/af-white.jpg","/img/af-grey.jpg","/img/af-white2.jpg"]}</script>`,
      '/img/af-white.jpg': white, '/img/af-grey.jpg': grey, '/img/af-white2.jpg': white,
      '/search/?q=GR0684': '<a href="/product/other-123.html">Совсем другой товар</a>',
      '/product/other-123.html': '<p>Артикул: XX0000</p>',
    });
    b = await fakeShop({
      '/robots.txt': '',
      '/find?q=GR0684': '<meta property="og:type" content="product"><meta property="og:image" content="/i/gr.jpg"><p>GR0684</p>',
      '/i/gr.jpg': white,
    });
    blocked = await fakeShop({ '/robots.txt': 'User-agent: *\nDisallow: /' });
    const sources = [`Закрытый | ${blocked.base}/s?q={article}`, `Магазин A | ${a.base}/search/?q={article}`, `Магазин B | ${b.base}/find?q={article}`].join('\n');
    const pageFetch = async (url) => { const r = await fetch(url); return { status: r.status, url: r.url, html: r.ok ? await r.text() : '' }; };
    const photoFetch = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error('нет'); return Buffer.from(await r.arrayBuffer()); };
    shop = await startShop('photoauto', { PHOTO_AUTO: 'on' }, { app: { pageFetch, photoFetch, photoAutoGapMs: 0 } });
    shop.services.photoAuto.stop();
    await shop.services.settings.set({ photoAuto: { enabled: true, sources } });
    await addProduct(shop.db, { sku: 'DD8959-100_42', name: 'Кроссовки Nike Air Force 1 07 White', price: 11990, qty: 1, photo: false });
    await addProduct(shop.db, { sku: 'GR0684_M', name: 'Олимпийка adidas FC Bayern Track Top', price: 21000, qty: 1, photo: false });
    await addProduct(shop.db, { sku: 'NONE-77777_42', name: 'Кроссовки Puma Speedcat', price: 9990, qty: 1, photo: false });
    await addProduct(shop.db, { sku: 'HASPH-1_42', name: 'Кроссовки adidas Samba', price: 12990, qty: 1 });
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); await a.close(); await b.close(); await blocked.close(); });

  test('в очереди только модели без фото с артикулом', async () => {
    const q = (await shop.services.photoAuto.queue(100)).map((m) => m.key).sort();
    assert.deepEqual(q, ['DD8959-100', 'GR0684', 'NONE-77777']);
  });

  test('заход: фото на белом фоне сохранены, модели на сайте; где не нашлось - отмечено', async () => {
    const r = await shop.services.photoAuto.run();
    assert.deepEqual(r, { done: 3, found: 2 });
    await shop.services.catalog.ensure();
    const af = shop.services.catalog.byKey.get('DD8959-100');
    assert.equal(af.photos.length, 2, 'два белых, серое пропущено');
    assert.ok(!af.hidden, 'модель на сайте');
    const gr = shop.services.catalog.byKey.get('GR0684');
    assert.equal(gr.photos.length, 1, 'нашлось во втором магазине: в первом страница без этого артикула');
    const log = await shop.services.photoAuto.recent(10);
    const byKey = Object.fromEntries(log.map((x) => [x.model_key, x]));
    assert.equal(byKey['DD8959-100'].source, 'Магазин A');
    assert.equal(byKey.GR0684.source, 'Магазин B');
    assert.equal(byKey['NONE-77777'].status, 'notfound');
    assert.match(byKey['NONE-77777'].note, /Закрытый: поиск запрещён правилами сайта/);
    assert.ok(!blocked.hits.some((u) => u.startsWith('/s?')), 'robots.txt соблюдается');
    assert.deepEqual((await shop.services.photoAuto.queue(100)).map((m) => m.key), [], 'не найденные - не раньше чем через 7 дней');
  });

  test('админка: настройки, проверка артикула, журнал', async () => {
    let t = (await owner.c.get('/admin/photoauto')).text;
    assert.match(t, /Автоподбор фото/);
    assert.match(t, /chip--green">включено/);
    assert.match(t, /Магазин A/);
    t = (await owner.c.get('/admin/photoauto?test=DD8959-100')).text;
    assert.match(t, /Проверка «DD8959-100»: нашлось 2 фото/);
    assert.match(t, /Магазин A: найдено фото на белом фоне: 2/);
    const r = await owner.c.post('/admin/photoauto', { _csrf: owner.csrf, sources: 'плохая строка' });
    assert.equal(r.status, 302);
    assert.equal((await shop.services.photoAuto.conf()).sources.includes('Магазин A'), true, 'с ошибкой не сохраняется');
    await owner.c.post('/admin/photoauto', { _csrf: owner.csrf, sources: `Один | ${a.base}/search/?q={article}` });
    const st = await shop.services.photoAuto.conf();
    assert.equal(st.enabled, false, 'галочка снята - выключено');
    assert.equal(st.sources, `Один | ${a.base}/search/?q={article}`);
  });
});
