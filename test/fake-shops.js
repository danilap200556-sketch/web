'use strict';
// Поддельные biggeek.ru, hozyaingorbushki.ru и прайс-файл store77.net для тестов. Страницы товаров - настоящие страницы этих магазинов
// (сохранены в test/fixtures/shops, урезаны: без меню, подвала, иконок и лишних скриптов, сжаты gzip).
// st.edit[путь] = (html) => html - подменить страницу (цена изменилась, товар пропал); st.gone - адреса, которые отвечают 404.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const sharp = require('sharp');

const fixture = (name) => zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'shops', `${name}.html.gz`))).toString('utf8');

const BIGGEEK_PAGES = {
  '/products/smartfon-apple-iphone-17-pro-256-gb-kosmiceskij-oranzevyj-cosmic-orange': 'biggeek-iphone-17-pro',
  '/products/fujifilm-instax-mini-12': 'biggeek-instax-mini-12',
  '/products/kozanyj-cehol-dla-iphone-17-magsafe-native-union-active-case': 'biggeek-native-union',
  '/products/smartfon-honor-400-12gb-256gb-desert-gold': 'biggeek-honor-400',
  '/products/igra-dla-ps5-minecraft': 'biggeek-minecraft-ps5',
  '/products/smartfon-samsung-galaxy-s25-ultra-12-gb-256-gb-cernyj-titan-titanium-black': 'biggeek-galaxy-s25-ultra',
};
const HOZYAIN_PAGES = {
  '/product/apple-iphone-17-pro-256gb-cosmic-orange-esim/': 'hozyain-iphone-17-pro-esim',
  '/product/apple-iphone-17-256gb-mist-blue/': 'hozyain-iphone-17-sim',
  '/product/smart-chasy-apple-watch-hermes-series-11-2025-42mm-remeshok-faubourg-party-bleu-nuit/': 'hozyain-watch-nostock',
  '/product/samsung-galaxy-s25-ultra-12-256gb-titanium-pinkgold/': 'hozyain-galaxy-preorder',
  '/product/samsung-galaxy-s25-ultra-12-256gb-titanium-black/': 'hozyain-galaxy-s25-ultra',
  '/product/konstruktor-lego-ideas-21376-orange-cat/': 'hozyain-lego',
};

async function serve(handler) {
  const st = { hits: [], edit: {}, gone: new Set() };
  let url = '';
  const server = http.createServer((req, res) => {
    st.hits.push(req.url);
    const send = (code, type, body) => { res.writeHead(code, { 'content-type': type }); res.end(body); };
    const u = req.url.split('?')[0];
    if (st.gone.has(u)) return send(404, 'text/plain', 'нет такой страницы');
    return handler({ u, send, url, st });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${server.address().port}`;
  return { get url() { return url; }, st, close: () => new Promise((r) => server.close(r)) };
}

const page = (st, u, pages) => { const html = fixture(pages[u]); return st.edit[u] ? st.edit[u](html) : html; };

async function fakeBiggeek() {
  let srv;
  srv = await serve(({ u, send, st }) => {
    const url = srv.url;
    if (u === '/robots.txt') return send(200, 'text/plain', 'User-agent: *\nDisallow: /cart/\nDisallow: /api/\nDisallow: /products/secret-\nSitemap: /sitemap.xml\n');
    if (u === '/sitemap.xml') {
      const locs = [url, `${url}/catalog/apple`, `${url}/catalog/smartfony`, `${url}/brands/apple`, ...Object.keys(BIGGEEK_PAGES).map((p) => url + p),
        `${url}/products/secret-product`, `${url}/products/sold-out-page`, `${url}/products/igra-dla-ps5-minecraft`];
      return send(200, 'application/xml', `<?xml version="1.0"?><urlset>${locs.map((l) => `<url><loc>${l}</loc></url>`).join('\n')}</urlset>`);
    }
    if (BIGGEEK_PAGES[u]) return send(200, 'text/html', page(st, u, BIGGEEK_PAGES));
    return send(404, 'text/plain', 'нет такой страницы');
  });
  return srv;
}

async function fakeHozyain() {
  const img = await sharp({ create: { width: 60, height: 60, channels: 3, background: '#dddddd' } }).jpeg().toBuffer();
  let srv;
  srv = await serve(({ u, send, st }) => {
    const url = srv.url;
    if (u === '/robots.txt') return send(200, 'text/plain', 'User-Agent: *\nDisallow: /*basket\nDisallow: /bitrix\nDisallow: /*filter/\nSitemap: /sitemap.xml\n');
    if (u === '/sitemap.xml') return send(200, 'application/xml', `<?xml version="1.0"?><sitemapindex><sitemap><loc>${url}/sitemap-files.xml</loc></sitemap><sitemap><loc>${url}/sitemap-iblock-11.xml</loc></sitemap><sitemap><loc>${url}/sitemap-iblock-13.xml</loc></sitemap></sitemapindex>`);
    if (u === '/sitemap-files.xml') return send(200, 'application/xml', `<urlset><url><loc>${url}/upload/price.pdf</loc></url></urlset>`);
    if (u === '/sitemap-iblock-13.xml') return send(200, 'application/xml', `<urlset><url><loc>${url}/blog/kak-vybrat-iphone/</loc></url></urlset>`);
    if (u === '/sitemap-iblock-11.xml') {
      const locs = [`${url}/catalog/telefony/`, `${url}/catalog/telefony/iphone/`, ...Object.keys(HOZYAIN_PAGES).map((p) => url + p), `${url}/product/apple-iphone-15-pro-128gb-white-titanium/`];
      return send(200, 'application/xml', `<urlset>${locs.map((l) => `<url><loc>${l}</loc></url>`).join('')}</urlset>`);
    }
    if (HOZYAIN_PAGES[u]) return send(200, 'text/html', page(st, u, HOZYAIN_PAGES));
    if (u.startsWith('/upload/iblock/')) return send(200, 'image/jpeg', img);
    return send(404, 'text/plain', 'нет такой страницы');
  });
  return srv;
}

// Прайс-файл в формате YML (как у Яндекс.Маркета). st.feed - функция (url) => xml, её можно подменить в тесте.
const ymlOffer = ({ id, url, name, price, old = 0, available = true, cat = '3', pics = [], vendor = 'Apple' }) => `<offer id="${id}" available="${available}">
  <url>${url}</url><price>${price}</price>${old ? `<oldprice>${old}</oldprice>` : ''}<currencyId>RUR</currencyId><categoryId>${cat}</categoryId>
  ${pics.map((p) => `<picture>${p}</picture>`).join('')}<vendor>${vendor}</vendor><name>${name}</name><description><![CDATA[<p>Новый, <b>оригинал</b>.</p>]]></description></offer>`;
function storeFeed(base, offers) {
  return `<?xml version="1.0" encoding="UTF-8"?><yml_catalog date="2026-12-05 10:00"><shop><name>Store77</name><url>${base}</url>
  <categories><category id="1">Смартфоны</category><category id="2" parentId="1">Apple iPhone</category><category id="3" parentId="2">iPhone 17 Pro</category><category id="4">Наушники</category></categories>
  <offers>${offers.map(ymlOffer).join('\n')}</offers></shop></yml_catalog>`;
}

async function fakeStore77() {
  let srv;
  srv = await serve(({ u, send, st }) => {
    const url = srv.url;
    // Сам сайт закрыт проверкой «вы не робот» (как настоящий store77.net): страницы отдают заглушку с JS
    if (u === '/feed/yml.xml') {
      if (st.feedFail) return send(500, 'text/plain', 'сбой');
      return send(200, 'application/xml', storeFeed(url, st.offers(url)));
    }
    return send(200, 'text/html', '<html><head><meta name="robots" content="noindex"></head><body><script>function get_jhash(b){}</script></body></html>');
  });
  srv.st.offers = (url) => [
    { id: '101', url: `${url}/apple_iphone_17_pro_256gb_cosmic_orange_esim/`, name: 'Смартфон Apple iPhone 17 Pro 256GB eSIM Cosmic Orange', price: 101990, old: 109990, pics: [`${url}/upload/a/101.jpg`, 'https://cdn.example.org/x.jpg'] },
    { id: '102', url: `${url}/apple_airpods_pro_3/`, name: 'Наушники Apple AirPods Pro 3', price: 21990, cat: '4', pics: [`${url}/upload/a/102.jpg`] },
    { id: '103', url: `${url}/apple_iphone_16e_128gb_black/`, name: 'Смартфон Apple iPhone 16e 128GB Black', price: 49990, available: false },
    { id: '104', url: 'https://other-shop.ru/x/', name: 'Чужой адрес в файле', price: 1000 },
  ];
  return srv;
}

module.exports = { fakeBiggeek, fakeHozyain, fakeStore77, fixture, storeFeed, BIGGEEK_PAGES, HOZYAIN_PAGES };
