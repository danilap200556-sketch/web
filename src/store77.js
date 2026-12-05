'use strict';
// Источник электроники: store77.net. Их сайт целиком (даже robots.txt) закрыт проверкой «вы не робот» (JS-защита), и обходить её мы не будем:
// это против воли магазина. Поэтому store77 подключается по прайс-файлу в формате YML (тот же, что магазины отдают Яндекс.Маркету):
// ссылку на файл нужно попросить у store77 и задать в .env (STORE77_FEED_URL). Пока ссылки нет, источник выключен.
// Из файла берём всё сразу: название, цена, старая цена, наличие, фото, раздел, бренд, описание. Перед заказом цена перепроверяется
// по свежему файлу (не старше 15 минут). Общий сервис - partner.js (profile.feed).
const cheerio = require('cheerio');
const { detectBrand } = require('./ext');

const text = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const num = (s) => Math.round(Number(String(s ?? '').replace(',', '.').replace(/[^\d.]/g, '')) || 0);

// Адрес товара на сайте магазина -> путь для нашей базы (без домена). Нет адреса - «offer/<номер>».
function pathOf(url, id, base) {
  try {
    const u = new URL(url, base + '/');
    if (u.hostname.replace(/^www\./, '') === new URL(base).hostname.replace(/^www\./, '')) {
      const p = u.pathname.replace(/^\/+/, '');
      if (p && !p.includes('..')) return p;
    }
  } catch { /* адрес битый */ }
  return `offer/${String(id).replace(/[^\w-]/g, '')}`;
}

// YML: <yml_catalog><shop><categories><category id parentId>..</category></categories><offers><offer id available>...</offer></offers></shop></yml_catalog>
function parseFeed(xml, base) {
  const $ = cheerio.load(String(xml || ''), { xml: true });
  const cats = new Map();
  $('categories > category').each((_, c) => { cats.set($(c).attr('id'), { name: text($(c).text()), parent: $(c).attr('parentId') || $(c).attr('parentid') || '' }); });
  const catPath = (id) => {
    const out = [];
    for (let i = 0, cur = id; cur && cats.has(cur) && i < 10; i++) { out.unshift(cats.get(cur).name); cur = cats.get(cur).parent; }
    return out.join(' > ');
  };
  const items = [];
  const seen = new Set();
  $('offers > offer').each((_, o) => {
    const $o = $(o);
    const id = $o.attr('id') || '';
    const vendor = text($o.children('vendor').text());
    const name = text($o.children('name').text()) || text([$o.children('typePrefix').text(), vendor, $o.children('model').text()].join(' '));
    const price = num($o.children('price').text());
    if (!id || !name) return;
    const path = pathOf(text($o.children('url').text()), id, base);
    if (seen.has(path)) return;
    seen.add(path);
    const old = num($o.children('oldprice').text());
    const avail = ($o.attr('available') || 'true').toLowerCase();
    const images = $o.children('picture').map((__, p) => text($(p).text())).get().filter((u) => /^https?:\/\//i.test(u)).slice(0, 8);
    const desc = cheerio.load(`<div>${$o.children('description').text().replace(/<\/(p|div|li|h\d|tr)>|<br\s*\/?>/gi, ' ')}</div>`)('div').text();
    items.push({
      path,
      title: name,
      section: catPath($o.children('categoryId').first().text().trim()),
      sku: `S77-${id}`,
      brand: detectBrand(vendor) || vendor || detectBrand(name) || '',
      description: text(desc).slice(0, 4000),
      images,
      price,
      oldPrice: old > price && price > 0 ? old : 0,
      inStock: avail !== 'false' && price > 0,
    });
  });
  return items;
}

const STORE77 = {
  source: 'store77', name: 'Store77 (store77.net)', flag: 'STORE77_SYNC', defaultBase: 'https://store77.net',
  conf: (cfg) => cfg.store77, feed: parseFeed, metaKey: 'ext_listing_store77',
};

module.exports = { parseFeed, STORE77 };
