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

test('Яндекс Поиск: разбор выдачи, ошибки, лимит в сутки', async () => {
  const { parseResults, xmlError, createWebSearch } = require('../src/websearch');
  const xml = `<yandexsearch><response><results><grouping>
    <group><doc id="1"><url>https://shop.test/p/dd8959-100?a=1&amp;b=2</url><title>Nike <hlword>DD8959-100</hlword></title></doc></group>
    <group><doc id="2"><url>ftp://bad</url></doc></group></grouping></results></response></yandexsearch>`;
  assert.deepEqual(parseResults(xml), [{ url: 'https://shop.test/p/dd8959-100?a=1&b=2', title: 'Nike DD8959-100' }]);
  assert.deepEqual(xmlError('<error code="15">Искомая комбинация слов нигде не встречается</error>'), { code: 15, text: 'Искомая комбинация слов нигде не встречается' });
  const off = createWebSearch({ cfg: {} });
  assert.equal(off.on, false);
  assert.match((await off.search('x')).error, /не подключён/);
  let calls = 0;
  const ws = createWebSearch({ cfg: { yandexSearch: { apiKey: 'k', folderId: 'f' } }, fetchImpl: async () => { calls++; return new Response(JSON.stringify({ rawData: Buffer.from(xml).toString('base64') })); } });
  assert.equal((await ws.search('a', { limit: 2 })).results.length, 1);
  await ws.search('b', { limit: 2 });
  assert.match((await ws.search('c', { limit: 2 })).error, /исчерпан лимит/);
  assert.equal(calls, 2);
  assert.equal(ws.usedToday(), 2);
  const bad = createWebSearch({ cfg: { yandexSearch: { apiKey: 'k', folderId: 'f' } }, fetchImpl: async () => new Response(JSON.stringify({ message: 'Permission denied' }), { status: 403 }) });
  assert.match((await bad.search('x')).error, /ответил 403: Permission denied.*роль/);
});

test.describe('поиск фото по всему интернету (Яндекс Поиск API)', () => {
  let shop; let c; let d; let api; let owner;
  test.before(async () => {
    const white = await shot('#ffffff');
    c = await fakeShop({
      '/robots.txt': '',
      '/catalog/ie3437.html': '<p>Это другой товар</p>',
    });
    d = await fakeShop({
      '/robots.txt': 'User-agent: *\nDisallow: /closed',
      '/closed/ie3437': '<p>IE3437</p>',
      '/item/adidas-samba-ie3437': `<h1>adidas Samba OG</h1><p>Арт. IE3437</p><meta property="og:image" content="/img/s.jpg">`,
      '/img/s.jpg': white,
    });
    const requests = [];
    api = http.createServer((req, res) => {
      let body = '';
      req.on('data', (x) => { body += x; });
      req.on('end', () => {
        const j = JSON.parse(body);
        requests.push({ auth: req.headers.authorization, j });
        const q = j.query.queryText;
        const urls = q.includes('IE3437') ? ['https://www.youtube.com/watch?v=1', `${c.base}/catalog/ie3437.html`, `${d.base}/closed/ie3437`, `${d.base}/item/adidas-samba-ie3437`] : [];
        const xml = urls.length ? `<yandexsearch><response><results><grouping>${urls.map((u) => `<group><doc><url>${u}</url><title>t</title></doc></group>`).join('')}</grouping></results></response></yandexsearch>`
          : '<yandexsearch><response><error code="15">Искомая комбинация слов нигде не встречается</error></response></yandexsearch>';
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ rawData: Buffer.from(xml).toString('base64') }));
      });
    });
    api.requests = requests;
    await new Promise((ok) => api.listen(0, '127.0.0.1', ok));
    const pageFetch = async (url) => { const r = await fetch(url); return { status: r.status, url: r.url, html: r.ok ? await r.text() : '' }; };
    const photoFetch = async (url) => { const r = await fetch(url); if (!r.ok) throw new Error('нет'); return Buffer.from(await r.arrayBuffer()); };
    shop = await startShop('photoweb', { PHOTO_AUTO: 'on', YANDEX_SEARCH_API_KEY: 'test-key', YANDEX_FOLDER_ID: 'b1gfolder', YANDEX_SEARCH_URL: `http://127.0.0.1:${api.address().port}/v2/web/search` },
      { app: { pageFetch, photoFetch, photoAutoGapMs: 0 } });
    shop.services.photoAuto.stop();
    await shop.services.settings.set({ photoAuto: { enabled: true, web: true, webLimit: 50, sources: '' } });
    await addProduct(shop.db, { sku: 'IE3437_42', name: 'Кеды adidas Samba OG', price: 12990, qty: 1, photo: false });
    await addProduct(shop.db, { sku: 'ZZ99999_42', name: 'Кроссовки Неизвестные', price: 5990, qty: 1, photo: false });
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
    shop.services.catalog.invalidate();
  });
  test.after(async () => { await shop.stop(); await c.close(); await d.close(); await new Promise((ok) => api.close(ok)); });

  test('артикул ищется в Яндексе, фото берётся с сайта из выдачи, где есть этот артикул', async () => {
    const r = await shop.services.photoAuto.run();
    assert.deepEqual(r, { done: 2, found: 1 });
    assert.equal(api.requests[0].auth, 'Api-Key test-key');
    assert.equal(api.requests[0].j.folderId, 'b1gfolder');
    assert.ok(api.requests.some((x) => x.j.query.queryText === '"IE3437"'));
    await shop.services.catalog.ensure();
    assert.equal(shop.services.catalog.byKey.get('IE3437').photos.length, 1);
    const log = Object.fromEntries((await shop.services.photoAuto.recent(10)).map((x) => [x.model_key, x]));
    assert.equal(log.IE3437.source, new URL(d.base).host, 'источник - сайт из выдачи');
    assert.match(log.IE3437.page_url, /\/item\/adidas-samba-ie3437$/);
    assert.match(log.IE3437.note, /на странице нет артикула IE3437/, 'страница без артикула пропущена');
    assert.ok(!/youtube/.test(log.IE3437.note), 'видео не открывается');
    assert.ok(!d.hits.includes('/closed/ie3437'), 'robots.txt соблюдается');
    assert.equal(log.ZZ99999.status, 'notfound');
    assert.match(log.ZZ99999.note, /в Яндексе нет подходящих сайтов/);
  });

  test('админка: поиск по интернету подключён, лимит сохраняется', async () => {
    let t = (await owner.c.get('/admin/photoauto')).text;
    assert.match(t, /поиск по интернету подключён · запросов сегодня: 2 из 50/);
    t = (await owner.c.get('/admin/photoauto?test=IE3437')).text;
    assert.match(t, /Проверка «IE3437»: нашлось 1 фото/);
    assert.match(t, /Интернет: в Яндексе найдено страниц/);
    await owner.c.post('/admin/photoauto', { _csrf: owner.csrf, enabled: 'on', webLimit: '300', sources: '' });
    const st = await shop.services.photoAuto.conf();
    assert.equal(st.web, false);
    assert.equal(st.webLimit, 300);
    assert.match((await owner.c.get('/admin/photoauto')).text, /поиск по интернету выключен/);
    await shop.services.photoAuto.processModel(shop.services.catalog.byKey.get('ZZ99999'), await shop.services.photoAuto.conf());
    assert.match((await owner.c.get('/admin/photoauto')).text, /Искать заново не найденные \(1\)/);
    assert.equal((await shop.services.photoAuto.queue(100)).length, 0);
    const r = await owner.c.post('/admin/photoauto/retry', { _csrf: owner.csrf });
    assert.equal(r.status, 302);
    while (shop.services.photoAuto.busy()) await new Promise((ok) => setTimeout(ok, 20));
    assert.equal((await shop.services.photoAuto.counts()).notfound, 1, 'снова поискали');
  });
});
