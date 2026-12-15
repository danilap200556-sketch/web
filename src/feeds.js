'use strict';
// Товарные фиды для рекламы и поиска: YML для Яндекса (Директ - товарная кампания, «Товары» в поиске Яндекса, Яндекс Бизнес)
// и XML для Google Merchant Center. Адреса: /feed/yandex.yml и /feed/google.xml.
// В фиде - всё, что сейчас можно купить на сайте: видимые модели с ценой и фото; у обуви и одежды - отдельное предложение на каждый размер
// в наличии (с общим group_id / item_group_id модели), у остального - одно предложение. Пересобирается вместе с каталогом.
const crypto = require('node:crypto');
const { DEPARTMENTS } = require('./model');
const { photoUrl } = require('./shopviews');

const SIZED = new Set(['shoes', 'clothes']);
const x = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const groupId = (key) => crypto.createHash('md5').update(String(key)).digest().readUInt32BE(0) % 900000000 + 100000000;   // 9 цифр, у модели всегда один
const pics = (base, m) => (m.photos || []).slice(0, 10).map((id) => base + photoUrl(id, 1280).replace(/\?.*$/, ''));
const articleOf = (m) => (m.own ? (m.own.article || '') : m.ext ? '' : m.key);
const clean = (s, n = 3000) => String(s || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n);

// Что продаём: [{ m, size | null }]
function offersOf(models) {
  const out = [];
  for (const m of models) {
    if (m.hidden || !(m.price > 0) || !(m.photos || []).length) continue;
    const sized = SIZED.has(m.dept) && m.sizes.some((s) => s.size);
    if (sized) { for (const s of m.sizes) if (s.qty > 0 && s.size && !s.preorder && s.price > 0) out.push({ m, size: s }); }
    else if (m.inStock) out.push({ m, size: null });
  }
  return out;
}

// Разделы фида: отдел -> тип (номера постоянные для одних и тех же названий)
function categoriesOf(offers) {
  const depts = Object.keys(DEPARTMENTS);
  const cats = new Map();
  for (const { m } of offers) {
    const top = depts.indexOf(m.dept) + 1;
    if (!cats.has(`d:${m.dept}`)) cats.set(`d:${m.dept}`, { id: top, name: DEPARTMENTS[m.dept].title });
    if (m.type && !cats.has(`t:${m.dept}:${m.type}`)) cats.set(`t:${m.dept}:${m.type}`, { id: top * 1000 + (groupId(m.type) % 997), name: m.type, parent: top });
  }
  return cats;
}
const catOf = (cats, m) => (cats.get(`t:${m.dept}:${m.type}`) || cats.get(`d:${m.dept}`)).id;

function yml(models, { base, shopName, company }) {
  const offers = offersOf(models);
  const cats = categoriesOf(offers);
  const date = new Date().toISOString().slice(0, 16).replace('T', ' ');
  const lines = [`<?xml version="1.0" encoding="UTF-8"?>`, `<yml_catalog date="${date}">`, '<shop>',
    `<name>${x(shopName)}</name>`, `<company>${x(company || shopName)}</company>`, `<url>${x(base)}</url>`,
    '<currencies><currency id="RUB" rate="1"/></currencies>', '<categories>',
    ...[...cats.values()].map((c) => `<category id="${c.id}"${c.parent ? ` parentId="${c.parent}"` : ''}>${x(c.name)}</category>`), '</categories>', '<offers>'];
  for (const { m, size } of offers) {
    const id = size ? size.id : m.sizes[0] ? m.sizes[0].id : groupId(m.key);
    const price = size ? size.price : m.price;
    const old = m.oldPrice > price ? m.oldPrice : 0;
    lines.push(`<offer id="${id}" available="true"${size ? ` group_id="${groupId(m.key)}"` : ''}>`,
      `<url>${x(`${base}/p/${m.slug}?utm_source=yandex&utm_medium=feed`)}</url>`, `<price>${Math.round(price)}</price>`, ...(old ? [`<oldprice>${Math.round(old)}</oldprice>`] : []),
      '<currencyId>RUB</currencyId>', `<categoryId>${catOf(cats, m)}</categoryId>`, ...pics(base, m).map((p) => `<picture>${x(p)}</picture>`),
      `<name>${x(m.fullName || m.title)}</name>`, ...(m.brand ? [`<vendor>${x(m.brand)}</vendor>`] : []), ...(articleOf(m) ? [`<vendorCode>${x(articleOf(m))}</vendorCode>`] : []),
      ...(clean(m.description) ? [`<description>${x(clean(m.description))}</description>`] : []),
      ...(size ? [`<param name="Размер"${m.dept === 'shoes' ? ' unit="EU"' : ''}>${x(size.label || size.size)}</param>`] : []),
      ...(m.colorway ? [`<param name="Цвет">${x(m.colorway)}</param>`] : []),
      '</offer>');
  }
  lines.push('</offers>', '</shop>', '</yml_catalog>');
  return lines.join('\n');
}

function google(models, { base, shopName }) {
  const offers = offersOf(models);
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', '<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0">', '<channel>',
    `<title>${x(shopName)}</title>`, `<link>${x(base)}</link>`, `<description>${x(`Товары ${shopName}`)}</description>`];
  for (const { m, size } of offers) {
    const id = size ? size.id : m.sizes[0] ? m.sizes[0].id : groupId(m.key);
    const price = size ? size.price : m.price;
    const old = m.oldPrice > price ? m.oldPrice : 0;
    const p = pics(base, m);
    lines.push('<item>', `<g:id>${id}</g:id>`, `<title>${x((m.fullName || m.title).slice(0, 150))}</title>`,
      `<description>${x(clean(m.description, 4900) || `${m.fullName || m.title}. Оригинал, доставка по России.`)}</description>`,
      `<link>${x(`${base}/p/${m.slug}?utm_source=google&utm_medium=feed`)}</link>`, `<g:image_link>${x(p[0])}</g:image_link>`,
      ...p.slice(1).map((u) => `<g:additional_image_link>${x(u)}</g:additional_image_link>`),
      '<g:availability>in_stock</g:availability>', '<g:condition>new</g:condition>',
      old ? `<g:price>${Math.round(old)}.00 RUB</g:price>` : `<g:price>${Math.round(price)}.00 RUB</g:price>`, ...(old ? [`<g:sale_price>${Math.round(price)}.00 RUB</g:sale_price>`] : []),
      ...(m.brand ? [`<g:brand>${x(m.brand)}</g:brand>`] : []), ...(articleOf(m) ? [`<g:mpn>${x(articleOf(m))}</g:mpn>`] : []), '<g:identifier_exists>no</g:identifier_exists>',
      `<g:product_type>${x([DEPARTMENTS[m.dept].title, m.type].filter(Boolean).join(' > '))}</g:product_type>`,
      ...(size ? [`<g:item_group_id>${groupId(m.key)}</g:item_group_id>`, `<g:size>${x(size.label || size.size)}</g:size>`] : []),
      ...(m.colorway ? [`<g:color>${x(m.colorway.slice(0, 100))}</g:color>`] : []),
      '</item>');
  }
  lines.push('</channel>', '</rss>');
  return lines.join('\n');
}

module.exports = { yml, google, offersOf };
