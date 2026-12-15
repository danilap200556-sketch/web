'use strict';
// Товарный фид YML (формат Яндекса): список товаров в наличии с ценой, фото, брендом и разделом.
// По нему работают: Яндекс Директ (товарные и смарт-кампании, «Единая перфоманс-кампания»), бесплатный раздел «Товары» в поиске Яндекса
// (Яндекс.Вебмастер → «Товары и цены»), VK Реклама (каталог товаров). Адрес: /feed/yandex.yml, части: ?dept=elektronika, ?type=Смартфоны.
// Номер товара в фиде (offerId) совпадает с номером в электронной коммерции Метрики: Директ видит, какие товары покупают, и показывает их чаще.
const crypto = require('node:crypto');
const zlib = require('node:zlib');
const { DEPARTMENTS } = require('./model');
const { photoUrl } = require('./shopviews');

const offerId = (m) => crypto.createHash('sha1').update(String(m.key)).digest('hex').slice(0, 16);
const catId = (name) => (parseInt(crypto.createHash('sha1').update(name).digest('hex').slice(0, 7), 16) % 99_999_999) + 1;
const esc = (s) => String(s ?? '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const DEPT_BY_SLUG = Object.fromEntries(Object.entries(DEPARTMENTS).map(([k, v]) => [v.slug, k]));

// Товары для фида: в наличии, с ценой и фото. dept - адрес отдела (elektronika), type - тип («Смартфоны»)
// Товар для электронной коммерции Метрики: тот же номер, что в фиде
function ecomItem(m, price = m.price) {
  return { id: offerId(m), name: String(m.title + (m.colorway ? ` «${m.colorway}»` : '')).slice(0, 200), price: Math.round(Number(price) || 0),
    ...(m.brand ? { brand: m.brand } : {}), category: [(DEPARTMENTS[m.dept] || {}).title, m.type].filter(Boolean).join('/') };
}

function feedModels(models, { dept = '', type = '' } = {}) {
  const d = DEPT_BY_SLUG[dept] || '';
  return (models || []).filter((m) => m.inStock && m.price > 0 && m.cover && !m.hidden && (!d || m.dept === d) && (!type || m.type === type));
}

function buildYml({ models, shop, base, date = new Date() }) {
  const cats = new Map();   // id -> { name, parent }
  const catOf = (m) => {
    const dName = (DEPARTMENTS[m.dept] || {}).title || 'Товары';
    const dId = catId(dName);
    if (!cats.has(dId)) cats.set(dId, { name: dName, parent: 0 });
    if (!m.type) return dId;
    const tId = catId(`${dName}/${m.type}`);
    if (!cats.has(tId)) cats.set(tId, { name: m.type, parent: dId });
    return tId;
  };
  const offers = models.map((m) => {
    const pics = (m.photos || []).slice(0, 10).map((p) => `<picture>${esc(base + photoUrl(p, 1280))}</picture>`).join('');
    const desc = String(m.description || m.fullName || m.title).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 2900);
    const sizes = m.ext ? [] : [...new Set((m.sizes || []).filter((s) => s.qty > 0 && s.size).map((s) => s.label || s.size))];
    return `<offer id="${offerId(m)}" available="true"><url>${esc(base + '/p/' + encodeURIComponent(m.slug))}</url><price>${Math.round(m.price)}</price>` +
      `${m.oldPrice > m.price ? `<oldprice>${Math.round(m.oldPrice)}</oldprice>` : ''}<currencyId>RUR</currencyId><categoryId>${catOf(m)}</categoryId>${pics}` +
      `<name>${esc(m.title + (m.colorway ? ` «${m.colorway}»` : ''))}</name>${m.brand ? `<vendor>${esc(m.brand)}</vendor>` : ''}` +
      `<description>${esc(desc)}</description>` +
      `<delivery>true</delivery><pickup>true</pickup><store>true</store><manufacturer_warranty>true</manufacturer_warranty>` +
      `${sizes.length ? `<param name="Размер">${esc(sizes.join(', '))}</param>` : ''}</offer>`;
  });
  const pad = (n) => String(n).padStart(2, '0');
  const msk = new Date(date.getTime() + 3 * 3600_000);   // время в фиде - московское
  const stamp = `${msk.getUTCFullYear()}-${pad(msk.getUTCMonth() + 1)}-${pad(msk.getUTCDate())}T${pad(msk.getUTCHours())}:${pad(msk.getUTCMinutes())}+03:00`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<yml_catalog date="${stamp}"><shop><name>${esc(shop.name)}</name><company>${esc(shop.company || shop.name)}</company>` +
    `<url>${esc(base + '/')}</url><currencies><currency id="RUR" rate="1"/></currencies><categories>` +
    [...cats].map(([id, c]) => `<category id="${id}"${c.parent ? ` parentId="${c.parent}"` : ''}>${esc(c.name)}</category>`).join('') +
    `</categories><offers>\n${offers.join('\n')}\n</offers></shop></yml_catalog>\n`;
}

// Фид собирается один раз на версию каталога и хранится сжатым: у поставщиков электроники десятки тысяч товаров
function createFeed({ catalog, settings, cfg }) {
  const cache = new Map();   // ключ (dept|type|base) -> { at, gz, raw, count }
  async function get({ dept = '', type = '', base }) {
    await catalog.ensure();
    const key = `${dept}|${type}|${base}`;
    const hit = cache.get(key);
    if (hit && hit.at === catalog.loadedAt) return hit;
    const s = await settings.get();
    const models = feedModels(catalog.models, { dept, type });
    const raw = Buffer.from(buildYml({ models, base, shop: { name: s.shopName, company: ((s.payment || {}).requisites || {}).name || s.shopName } }));
    const out = { at: catalog.loadedAt, raw, gz: zlib.gzipSync(raw, { level: 6 }), count: models.length };
    if (cache.size > 30) cache.clear();
    cache.set(key, out);
    return out;
  }
  const baseOf = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;
  function mount(app) {
    app.get('/feed/yandex.yml', async (req, res, next) => {
      try {
        const f = await get({ dept: String(req.query.dept || '').slice(0, 20), type: String(req.query.type || '').slice(0, 60), base: baseOf(req) });
        res.set({ 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=900', 'X-Robots-Tag': 'noindex', Vary: 'Accept-Encoding' });
        if (/\bgzip\b/.test(req.get('accept-encoding') || '')) return res.set('Content-Encoding', 'gzip').send(f.gz);
        res.send(f.raw);
      } catch (e) { next(e); }
    });
  }
  return { get, mount, count: async () => (await catalog.ensure(), feedModels(catalog.models).length) };
}

module.exports = { createFeed, buildYml, feedModels, offerId, ecomItem };
