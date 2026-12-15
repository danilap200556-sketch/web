'use strict';
// Раздел «Все товары»: все позиции сайта в одном списке - обувь и одежда со склада, свои товары, электроника партнёров.
// Здесь же: цены (в списке и на странице товара), фото (загрузка, главное, удаление), выгрузка в Excel и архивом ZIP,
// загрузка таблицы Excel (цены, фото по ссылкам, новые товары) и архива ZIP с фото.
//
// Где что хранится (сайт не меняет таблицы склада, кроме общей site_prices, которую ведёт и приложение «Склад»):
//  - цена модели склада: site_prices (как в «Витрине и каталоге»), фото: своё фото сайта в webshop.model_photos вместо фото склада;
//  - свой товар: webshop.own_products и own_photos (как в «Свои товары»);
//  - электроника партнёра: ручная цена в webshop.ext_prices (как в таблице цен электроники), фото: webshop.model_photos вместо фото партнёра.
const express = require('express');
const crypto = require('node:crypto');
const { Zip, ZipPassThrough, unzipSync } = require('fflate');
const { html } = require('../html');
const { rub, num, str, clampInt } = require('../util');
const { OWN_BASE, SITE_PHOTO_BASE } = require('../ext');
const { DEPARTMENTS, splitSku } = require('../model');
const { photoUrl } = require('../shopviews');
const { norm } = require('../catalog');
const { MAX_PHOTOS, preparePhoto, soldMap } = require('../own');
const { writeXlsx, readXlsx, cellDate, isZip } = require('../xlsx');
const { PhotoFetchError } = require('../photofetch');
const { pager } = require('./layout');
const { can } = require('./auth');
const { parseTable } = require('./electronics');

const PAGE = 40;
const MAX_PRICE = 100_000_000;
const MAX_ZIP_MODELS = 300;          // фото архивом: товары партнёров скачиваются с их сайтов, поэтому не больше 300 товаров за раз
const MAX_DOWNLOADS = 400;           // фото по ссылкам за одну загрузку таблицы
const TABLE_LIMIT = 20 * 1024 * 1024;
const ZIP_LIMIT = 150 * 1024 * 1024;     // у сервера 2 ГБ памяти: архив и распакованные фото держатся в ней целиком

const KINDS = { stock: 'Склад', own: 'Свой товар', ext: 'Электроника партнёра' };
const kindOf = (m) => (m.own ? 'own' : m.ext ? 'ext' : 'stock');
const SHOW = { '': 'Показ: любой', visible: 'На сайте', hidden: 'Скрытые', noprice: 'Скрытые: нет цены', nophoto: 'Скрытые: нет фото' };
const STOCK = { '': 'Остаток: любой', in: 'Остаток: есть', 0: 'Остаток: 0 (нет в наличии)', 1: 'Остаток: 1', '2-5': 'Остаток: 2-5', '6-10': 'Остаток: 6-10', '11+': 'Остаток: 11 и больше' };
const PHOTO = { '': 'Фото: любые', none: 'Без фото', one: 'Одно фото', many: '2 фото и больше', site: 'Свои фото (загружены здесь)', source: 'Фото склада или партнёра' };
// Чего не хватает товару: цены, фото (фильтр в главной строке и быстрые кнопки над списком)
const MISS = { '': 'Всё заполнено и нет', noprice: 'Без цены', nophoto: 'Без фото', both: 'Без цены и без фото', any: 'Без цены или без фото' };
const noPrice = (m) => !(m.price > 0);
const noPhoto = (m) => !(m.photos && m.photos.length);
const SALE = { '': 'Скидка: любая', yes: 'Со скидкой', no: 'Без скидки' };
const SORT = { '': 'Сначала на сайте, по бренду', price: 'Цена: дешевле', '-price': 'Цена: дороже', qty: 'Остаток: меньше', '-qty': 'Остаток: больше', new: 'Сначала новые' };
// Части таблицы Excel: код и название есть всегда, остальное - по выбору (выгрузка и загрузка только цен, только остатков...)
const PARTS = { info: 'Описание товара (тип, раздел, бренд, артикул, показ)', prices: 'Цены и скидки', stock: 'Остатки и размеры', photos: 'Фото (ссылки и имена для архива)' };
const PART_FILE = { prices: 'ceny', stock: 'ostatki', photos: 'foto', info: 'opisanie' };
const REASON = { stop: 'бренд в стоп-листе', merged: 'склеен: показан у другого поставщика', manual: 'скрыта вручную', own_off: 'скрыт в «Свои товары»', no_photo: 'нет фото', no_price: 'нет цены', note_only: 'только размеры с пометками' };

// «12 990», «12990,50» -> число; пусто -> null; мусор -> { error }
function parsePrice(v) {
  const t = String(v ?? '').replace(/[\s ₽]/g, '').replace(',', '.');
  if (t === '') return { value: null };
  if (!/^\d+(\.\d{1,2})?$/.test(t) || Number(t) > MAX_PRICE) return { error: true };
  return { value: Number(t) };
}
const sameNum = (a, b) => (a === null || a === undefined ? null : Number(a)) === (b === null || b === undefined ? null : Number(b));
const hname = (x) => String(x || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-zа-я0-9]/g, '');

// Размер как его увидит покупатель (как в «Свои товары»): «42,5» -> «42.5», «xl» -> «XL»
function normSize(v) {
  let s = str(v, 20).replace(/\s+/g, ' ');
  if (/^\d+,\d$/.test(s)) s = s.replace(',', '.');
  if (/^[a-zA-Z]{1,4}$/.test(s)) s = s.toUpperCase();
  return s;
}
// «40:2; 41:1» (или «40, 41» - по одной штуке) -> [{ size, qty }]; ошибка -> { error }
function parseSizes(text, { needQty = false } = {}) {
  const out = [];
  const seen = new Set();
  for (const part of String(text || '').split(/[;\n]+|,\s+/).map((x) => x.trim()).filter(Boolean)) {
    const m = /^(.*?)(?:\s*[:=]\s*(\d{1,4}))?$/.exec(part);
    const size = normSize(m[1] === '-' ? '' : m[1]);
    if (needQty && m[2] === undefined) return { error: `у размера «${size || 'без размера'}» не указан остаток: пишите «40:2»` };
    if (seen.has(size.toLowerCase())) return { error: `размер «${size}» указан дважды` };
    seen.add(size.toLowerCase());
    out.push({ size, qty: m[2] === undefined ? 1 : Number(m[2]) });
  }
  return { sizes: out };
}
const sizesText = (m) => (m.sizes.length === 1 && !m.sizes[0].size ? '' : m.sizes.map((s) => `${s.size || '-'}:${s.qty}`).join('; '));

// Имя файлов товара в архиве фото: только латиница, цифры, точка и дефис (символ «_» отделяет номер фото: «own-12_1.jpg»)
function zipName(m) {
  if (m.own) return `own-${m.own.id}`;
  if (m.ext) return `e${m.ext.id}`;
  const s = String(m.key).replace(/[^A-Za-z0-9.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '');
  return s && /^[\x20-\x7e]+$/.test(m.key) ? s.slice(0, 80) : `m-${crypto.createHash('sha1').update(String(m.key)).digest('hex').slice(0, 10)}`;
}
const imgExt = (buf) => (buf[0] === 0xff && buf[1] === 0xd8 ? 'jpg' : buf.toString('latin1', 1, 4) === 'PNG' ? 'png' : buf.toString('latin1', 8, 12) === 'WEBP' ? 'webp' : 'jpg');

module.exports = function mount({ db, cfg, auth, render, router, catalog, media, partner, photoFetch }) {
  const who = (req) => String(req.admin.user.name || '').slice(0, 50);
  // Цену модели склада меняет только владелец (catprices), ручную цену электроники - тоже (eprices), свой товар - все, кому доступен раздел «Свои товары»
  const canPrice = (role, m) => can(role, m.own ? 'own' : m.ext ? 'eprices' : 'catprices');
  const srcName = (m) => (m.ext ? `Электроника: ${(partner && partner.get && partner.get(m.ext.source) || {}).name || m.ext.source}` : KINDS[kindOf(m)]);
  const siteBase = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;

  // ---------- Отбор товаров по фильтрам (список, выгрузки) ----------
  const oneOf = (map, v) => (Object.prototype.hasOwnProperty.call(map, String(v ?? '')) ? String(v ?? '') : '');
  const numOrEmpty = (v) => { const t = String(v ?? '').replace(/[\s ₽]/g, '').replace(',', '.'); return /^\d{1,9}(\.\d+)?$/.test(t) ? t : ''; };
  function readFilters(src) {
    return {
      q: str(src.q, 60),
      dept: DEPARTMENTS[src.dept] ? src.dept : '',
      kind: KINDS[src.kind] ? src.kind : '',
      brand: str(src.brand, 60),
      show: oneOf(SHOW, src.show),
      miss: oneOf(MISS, src.miss),
      stock: oneOf(STOCK, src.stock),
      qmin: numOrEmpty(src.qmin),
      qmax: numOrEmpty(src.qmax),
      pmin: numOrEmpty(src.pmin),
      pmax: numOrEmpty(src.pmax),
      sale: oneOf(SALE, src.sale),
      photo: oneOf(PHOTO, src.photo),
      sort: oneOf(SORT, src.sort),
    };
  }
  const moreSet = (f) => Boolean(f.show || f.stock || f.qmin || f.qmax || f.pmin || f.pmax || f.sale || f.photo || f.sort);
  // Быстрые кнопки «Без цены (N) · Без фото (N)»: числа - по остальным выбранным условиям, нажатие включает, повторное снимает
  const missBar = (f, c = {}) => {
    const btn = (k) => html`<a class="btn btn--sm ${f.miss === k ? 'btn--primary' : 'btn--ghost'}" href="/admin/products?${filterQs(f, { miss: f.miss === k ? '' : k })}">${MISS[k]} <b>${num(c[k] || 0)}</b></a>`;
    return html`<div class="filters pfilters__miss">${['noprice', 'nophoto', 'both'].map(btn)}</div>`;
  };
  const filterQs = (f, extra = {}) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries({ ...f, ...extra })) if (v) u.set(k, v); return u.toString(); };
  async function pick(f) {
    await catalog.ensure();
    const tokens = norm(f.q).split(' ').filter(Boolean);
    let list = (catalog.allModels || []).filter((m) => tokens.every((t) => m.search.includes(t)));
    if (f.dept) list = list.filter((m) => m.dept === f.dept);
    if (f.kind) list = list.filter((m) => kindOf(m) === f.kind);
    if (f.brand) { const b = f.brand.toLowerCase(); list = list.filter((m) => (m.brand || '').toLowerCase() === b); }
    if (f.miss === 'noprice') list = list.filter(noPrice);
    if (f.miss === 'nophoto') list = list.filter(noPhoto);
    if (f.miss === 'both') list = list.filter((m) => noPrice(m) && noPhoto(m));
    if (f.miss === 'any') list = list.filter((m) => noPrice(m) || noPhoto(m));
    if (f.show === 'visible') list = list.filter((m) => !m.hidden);
    if (f.show === 'hidden') list = list.filter((m) => m.hidden);
    if (f.show === 'noprice') list = list.filter((m) => m.hideReason === 'no_price');
    if (f.show === 'nophoto') list = list.filter((m) => m.hideReason === 'no_photo');
    const range = { in: [1, Infinity], 0: [0, 0], 1: [1, 1], '2-5': [2, 5], '6-10': [6, 10], '11+': [11, Infinity] }[f.stock];
    if (range) list = list.filter((m) => m.qty >= range[0] && m.qty <= range[1]);
    if (f.qmin) list = list.filter((m) => m.qty >= Number(f.qmin));
    if (f.qmax) list = list.filter((m) => m.qty <= Number(f.qmax));
    if (f.pmin) list = list.filter((m) => m.price >= Number(f.pmin));
    if (f.pmax) list = list.filter((m) => m.price > 0 && m.price <= Number(f.pmax));
    if (f.sale === 'yes') list = list.filter((m) => m.oldPrice > 0);
    if (f.sale === 'no') list = list.filter((m) => !(m.oldPrice > 0));
    if (f.photo === 'none') list = list.filter((m) => !m.photos.length);
    if (f.photo === 'one') list = list.filter((m) => m.photos.length === 1);
    if (f.photo === 'many') list = list.filter((m) => m.photos.length >= 2);
    if (f.photo === 'site') list = list.filter((m) => m.sitePhotos);
    if (f.photo === 'source') list = list.filter((m) => !m.own && !m.sitePhotos && m.photos.length);
    const byName = (a, b) => (a.brand || '').localeCompare(b.brand || '', 'ru') || a.title.localeCompare(b.title, 'ru');
    const cmp = {
      price: (a, b) => (a.price || Infinity) - (b.price || Infinity) || byName(a, b),
      '-price': (a, b) => b.price - a.price || byName(a, b),
      qty: (a, b) => a.qty - b.qty || byName(a, b),
      '-qty': (a, b) => b.qty - a.qty || byName(a, b),
      new: (a, b) => b.createdAt - a.createdAt || byName(a, b),
    }[f.sort] || ((a, b) => Number(a.hidden) - Number(b.hidden) || byName(a, b));
    return list.sort(cmp);
  }

  // ---------- Цены ----------
  // Заданные цены моделей: Map(ключ модели -> { price, sale, from, to }). Пусто (null) - цена не задана: склад, авто у партнёра.
  async function currentPrices(models) {
    const out = new Map();
    const stock = models.filter((m) => !m.own && !m.ext).map((m) => m.key);
    const own = models.filter((m) => m.own).map((m) => m.own.id);
    const extKey = new Map(models.filter((m) => m.ext).map((m) => [m.ext.id, m.key]));
    if (stock.length) {
      try {
        const r = await db.query(`SELECT model_key, price::float8 AS price, sale_price::float8 AS sale, to_char(sale_from, 'YYYY-MM-DD') AS f, to_char(sale_to, 'YYYY-MM-DD') AS t
                                    FROM site_prices WHERE model_key = ANY($1)`, [stock]);
        for (const x of r.rows) out.set(x.model_key, { price: x.price, sale: x.sale, from: x.f || '', to: x.t || '' });
      } catch { /* таблицы site_prices нет или нет права: цены склада, поля пустые */ }
    }
    if (own.length) {
      const r = await db.query(`SELECT id, price::float8 AS price, sale_price::float8 AS sale, to_char(sale_from, 'YYYY-MM-DD') AS f, to_char(sale_to, 'YYYY-MM-DD') AS t
                                  FROM webshop.own_products WHERE id = ANY($1)`, [own]);
      for (const x of r.rows) out.set(`own:${x.id}`, { price: x.price, sale: x.sale, from: x.f || '', to: x.t || '' });
    }
    if (extKey.size) {
      const r = await db.query('SELECT ext_id, manual_price::float8 AS price FROM webshop.ext_prices WHERE ext_id = ANY($1) AND manual_price IS NOT NULL', [[...extKey.keys()]]);
      for (const x of r.rows) out.set(extKey.get(x.ext_id), { price: x.price, sale: null, from: '', to: '' });
    }
    return out;
  }
  const blank = { price: null, sale: null, from: '', to: '' };

  // Проверка новой цены модели. v: { price, sale, from, to }. Возвращает текст ошибки или ''.
  function checkPrice(m, v) {
    if (m.ext && v.sale !== null) return 'у электроники партнёра своей скидки нет: задайте ручную цену';
    if (m.own && !(v.price > 0)) return 'у своего товара цена обязательна';
    if (v.sale !== null && v.price === null) return 'укажите цену, к которой относится скидка';
    if (v.sale !== null && !(v.sale < v.price)) return 'цена со скидкой должна быть меньше обычной';
    if (v.sale === null && (v.from || v.to)) return 'даты скидки без цены со скидкой';
    if (v.from && v.to && v.from > v.to) return 'дата «скидка с» позже «скидка по»';
    return '';
  }
  // Сохранить цену модели (уже проверенную). Возвращает текст ошибки базы или ''.
  async function savePrice(m, v, name) {
    if (m.own) {
      await db.query('UPDATE webshop.own_products SET price = $2, sale_price = $3, sale_from = $4, sale_to = $5, updated_at = NOW() WHERE id = $1',
        [m.own.id, v.price, v.sale, v.sale === null ? null : (v.from || null), v.sale === null ? null : (v.to || null)]);
      return '';
    }
    if (m.ext) {
      await db.query(
        `INSERT INTO webshop.ext_prices (ext_id, manual_price, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
         ON CONFLICT (ext_id) DO UPDATE SET manual_price = EXCLUDED.manual_price, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [m.ext.id, v.price, name]);
      await db.query('DELETE FROM webshop.ext_prices WHERE ext_id = $1 AND buy_price IS NULL AND markup_pct IS NULL AND manual_price IS NULL', [m.ext.id]);
      return '';
    }
    try {
      if (v.price === null) await db.query('DELETE FROM site_prices WHERE model_key = $1', [m.key]);
      else {
        await db.query(
          `INSERT INTO site_prices (model_key, price, sale_price, sale_from, sale_to, updated_by, updated_at) VALUES ($1, $2, $3, $4, $5, $6, NOW())
           ON CONFLICT (model_key) DO UPDATE SET price = EXCLUDED.price, sale_price = EXCLUDED.sale_price, sale_from = EXCLUDED.sale_from, sale_to = EXCLUDED.sale_to,
             updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
          [m.key, v.price, v.sale, v.sale === null ? null : (v.from || null), v.sale === null ? null : (v.to || null), `сайт: ${name}`]);
      }
      return '';
    } catch (e) {
      if (e.code === '42P01') return 'таблицы site_prices нет: запустите новую версию приложения «Склад» один раз';
      if (e.code === '42501') return 'у пользователя сайта нет права записи в site_prices (см. grants.sql)';
      throw e;
    }
  }
  const samePrice = (a, b) => sameNum(a.price, b.price) && sameNum(a.sale, b.sale) && (a.sale === null || ((a.from || '') === (b.from || '') && (a.to || '') === (b.to || '')));

  // ---------- Остатки своих товаров ----------
  // sizes - [{ size, qty }], qty - «осталось сейчас» (как в форме «Свои товары»): поступило = осталось + продано по заказам.
  // Размеры, которых нет в списке, не меняются; новые размеры добавляются.
  async function saveOwnStock(m, sizes) {
    await db.tx(async (c) => {
      const cur = (await c.query('SELECT id, size, sort FROM webshop.own_sizes WHERE product_id = $1 FOR UPDATE', [m.own.id])).rows;
      const sold = await soldMap(c, cur.map((x) => OWN_BASE + x.id));
      let sort = cur.reduce((a, x) => Math.max(a, x.sort + 1), 0);
      for (const x of sizes) {
        const ex = cur.find((y) => y.size.toLowerCase() === x.size.toLowerCase());
        if (ex) await c.query('UPDATE webshop.own_sizes SET received = $2 WHERE id = $1', [ex.id, x.qty + (sold.get(OWN_BASE + ex.id) || 0)]);
        else await c.query('INSERT INTO webshop.own_sizes (product_id, size, received, sort) VALUES ($1, $2, $3, $4)', [m.own.id, x.size, x.qty, sort++]);
      }
    });
  }

  // ---------- Фото ----------
  // Новый набор фото модели: items - по порядку { id } (уже есть: своё, склада, партнёра) или { buf } (новый JPEG после preparePhoto).
  // Свои фото этой модели остаются как есть (меняется только порядок), фото склада и партнёра копируются в свои.
  // У модели склада и партнёра пустой набор возвращает фото источника. Возвращает { count, missing }.
  async function applyPhotos(m, items) {
    const own = Boolean(m.own);
    const base = own ? OWN_BASE : SITE_PHOTO_BASE;
    const mine = (id) => (own ? id >= OWN_BASE && id < SITE_PHOTO_BASE : id >= SITE_PHOTO_BASE);
    const list = [];
    let missing = 0;
    for (const it of items) {
      if (list.length >= MAX_PHOTOS) break;
      if (it.buf) { list.push({ buf: it.buf }); continue; }
      if (mine(it.id)) { list.push({ keep: it.id - base }); continue; }
      let jpg = null;
      try { const raw = await media.original(it.id); jpg = raw ? await preparePhoto(raw) : null; } catch { jpg = null; }
      if (jpg) list.push({ buf: jpg }); else missing++;
    }
    const keep = list.filter((x) => x.keep).map((x) => x.keep);
    await db.tx(async (c) => {
      if (own) await c.query('DELETE FROM webshop.own_photos WHERE product_id = $1 AND id <> ALL($2::int[])', [m.own.id, keep]);
      else await c.query('DELETE FROM webshop.model_photos WHERE model_key = $1 AND id <> ALL($2::int[])', [m.key, keep]);
      for (const [i, x] of list.entries()) {
        if (x.keep) {
          if (own) await c.query('UPDATE webshop.own_photos SET position = $3 WHERE id = $2 AND product_id = $1', [m.own.id, x.keep, i]);
          else await c.query('UPDATE webshop.model_photos SET position = $3 WHERE id = $2 AND model_key = $1', [m.key, x.keep, i]);
        } else if (own) await c.query('INSERT INTO webshop.own_photos (product_id, position, data) VALUES ($1, $2, $3)', [m.own.id, i, x.buf]);
        else await c.query('INSERT INTO webshop.model_photos (model_key, position, data) VALUES ($1, $2, $3)', [m.key, i, x.buf]);
      }
    });
    catalog.invalidate();
    return { count: list.length, missing };
  }

  // Ссылки на фото модели для таблицы: полные адреса крупных снимков на этом сайте
  const photoLinks = (req, m) => m.photos.map((id) => `${siteBase(req)}${photoUrl(id, 1280).replace(/\?.*$/, '')}`);
  // Ссылка из таблицы: фото этого сайта -> { id } (без скачивания), иначе { url }
  function linkRef(req, link) {
    let u;
    try { u = new URL(link, siteBase(req)); } catch { return { url: link }; }
    const hosts = new Set([req.get('host'), cfg.publicUrl ? new URL(cfg.publicUrl).host : ''].filter(Boolean));
    const mm = /^\/media\/(p|x)\/(\d+)\/\d+\.jpg$/.exec(u.pathname);
    if (mm && hosts.has(u.host)) return { id: mm[1] === 'x' ? -Number(mm[2]) : Number(mm[2]) };
    return { url: u.toString() };
  }
  const splitLinks = (text) => String(text || '').match(/https?:\/\/[^\s;,"'<>]+|\/media\/[px]\/\d+\/\d+\.jpg/g) || [];

  // ---------- Список ----------
  router.get('/products', auth.require('products'), async (req, res, next) => {
    try {
      const f = readFilters(req.query);
      const missBase = await pick({ ...f, miss: '' });
      const missC = { noprice: missBase.filter(noPrice).length, nophoto: missBase.filter(noPhoto).length, both: missBase.filter((m) => noPrice(m) && noPhoto(m)).length };
      const list = await pick(f);
      const page = clampInt(req.query.page, 1, 100000, 1);
      const pages = Math.max(1, Math.ceil(list.length / PAGE));
      const shown = list.slice((page - 1) * PAGE, page * PAGE);
      const prices = await currentPrices(shown);
      const role = req.admin.user.role;
      const editable = shown.filter((m) => canPrice(role, m));
      const counts = { stock: 0, own: 0, ext: 0 };
      const brandSet = new Map();
      for (const m of catalog.allModels || []) { counts[kindOf(m)]++; if (m.brand) brandSet.set(m.brand.toLowerCase(), m.brand); }
      const brands = [...brandSet.values()].sort((a, b) => a.localeCompare(b, 'ru'));
      const back = `/admin/products?${filterQs(f, { page: page > 1 ? page : '' })}`;
      const val = (v) => (v === null || v === undefined ? '' : v);
      const body = html`
      <section class="card card--pad">
        <p class="muted">Все позиции сайта: со склада ${num(counts.stock)}, свои товары ${num(counts.own)}, электроника партнёров ${num(counts.ext)}.
          Цены можно править прямо в таблице, фото - на странице товара (кнопка «Фото и цена»). Всё это можно сделать и файлом: выгрузите таблицу Excel, поправьте и загрузите обратно (внизу страницы).</p>
        <form class="pfilters" method="get" action="/admin/products">
          <div class="filters">
            <label class="search"><input type="search" name="q" value="${f.q}" placeholder="Название, бренд, артикул"></label>
            <select name="dept" data-autosubmit aria-label="Раздел"><option value="">Все разделы</option>${Object.entries(DEPARTMENTS).map(([k, d]) => html`<option value="${k}" ${f.dept === k ? 'selected' : ''}>${d.title}</option>`)}</select>
            <select name="kind" data-autosubmit aria-label="Откуда"><option value="">Все источники</option>${Object.entries(KINDS).map(([k, t]) => html`<option value="${k}" ${f.kind === k ? 'selected' : ''}>${t}</option>`)}</select>
            <select name="brand" data-autosubmit aria-label="Бренд"><option value="">Все бренды</option>${brands.map((b) => html`<option value="${b}" ${f.brand.toLowerCase() === b.toLowerCase() ? 'selected' : ''}>${b}</option>`)}</select>
            <select name="miss" data-autosubmit aria-label="Цена и фото">${Object.entries(MISS).map(([k, t]) => html`<option value="${k}" ${f.miss === k ? 'selected' : ''}>${k ? t : 'Цена и фото: любые'}</option>`)}</select>
            <button class="btn" type="submit">Найти</button>
          </div>
          ${missBar(f, missC)}
          <details class="pfilters__more" ${moreSet(f) ? 'open' : ''}><summary>Ещё фильтры${moreSet(f) ? ' (заданы)' : ''}</summary>
            <div class="filters">
              <select name="stock" data-autosubmit aria-label="Остаток">${Object.entries(STOCK).map(([k, t]) => html`<option value="${k}" ${f.stock === k ? 'selected' : ''}>${t}</option>`)}</select>
              <span class="pfilters__range">Остаток от <input class="pricein pricein--s" name="qmin" value="${f.qmin}" inputmode="numeric" aria-label="Остаток от"> до <input class="pricein pricein--s" name="qmax" value="${f.qmax}" inputmode="numeric" aria-label="Остаток до"></span>
              <span class="pfilters__range">Цена от <input class="pricein" name="pmin" value="${f.pmin}" inputmode="decimal" aria-label="Цена от"> до <input class="pricein" name="pmax" value="${f.pmax}" inputmode="decimal" aria-label="Цена до"> ₽</span>
            </div>
            <div class="filters">
              <select name="sale" data-autosubmit aria-label="Скидка">${Object.entries(SALE).map(([k, t]) => html`<option value="${k}" ${f.sale === k ? 'selected' : ''}>${t}</option>`)}</select>
              <select name="photo" data-autosubmit aria-label="Фото">${Object.entries(PHOTO).map(([k, t]) => html`<option value="${k}" ${f.photo === k ? 'selected' : ''}>${t}</option>`)}</select>
              <select name="show" data-autosubmit aria-label="Показ">${Object.entries(SHOW).map(([k, t]) => html`<option value="${k}" ${f.show === k ? 'selected' : ''}>${t}</option>`)}</select>
              <select name="sort" data-autosubmit aria-label="Порядок">${Object.entries(SORT).map(([k, t]) => html`<option value="${k}" ${f.sort === k ? 'selected' : ''}>${t}</option>`)}</select>
              <button class="btn" type="submit">Применить</button>
              <a class="btn btn--ghost" href="/admin/products">Сбросить все</a>
            </div>
          </details>
        </form>
      </section>
      <section class="card card--pad">
        <h2>Выгрузить</h2>
        <p class="muted">Выгружаются товары по текущему отбору: найдено <b>${num(list.length)}</b>. Код и название в таблице есть всегда, остальные колонки - по выбору.</p>
        <p class="filters">
          ${can(role, 'own') ? html`<a class="btn btn--primary" href="/admin/own/new">Добавить товар</a>` : ''}
          <a class="btn" href="/admin/products.xlsx?${filterQs(f)}">Excel: всё</a>
          <a class="btn" href="/admin/products.xlsx?${filterQs(f, { part: 'prices' })}">Excel: только цены</a>
          <a class="btn" href="/admin/products.xlsx?${filterQs(f, { part: 'stock' })}">Excel: только остатки</a>
          <a class="btn" href="/admin/products.xlsx?${filterQs(f, { part: 'photos' })}">Excel: только фото</a>
          <a class="btn" href="/admin/products/photos.zip?${filterQs(f)}">Фото архивом (ZIP)</a>
        </p>
        <details><summary>Выбрать колонки самому</summary>
          <form class="filters" method="get" action="/admin/products.xlsx">
            ${Object.entries(f).filter(([, v]) => v).map(([k, v]) => html`<input type="hidden" name="${k}" value="${v}">`)}
            ${Object.entries(PARTS).map(([k, t]) => html`<label class="check"><input type="checkbox" name="part" value="${k}" checked><span>${t}</span></label>`)}
            <button class="btn" type="submit">Выгрузить выбранное</button>
          </form>
        </details>
      </section>
      <form method="post" action="/admin/products/prices" class="card">${req.adminCsrf}
        <input type="hidden" name="back" value="${back}">
        <input type="hidden" name="keys" value="${JSON.stringify(editable.map((m) => m.key))}">
        ${shown.length ? html`<div class="tablewrap"><table class="table table--rows"><thead><tr><th>Товар</th><th class="num">Цена на сайте</th><th>Цена</th><th>Цена со скидкой</th><th class="num">Остаток</th><th></th></tr></thead><tbody>
          ${shown.map((m) => {
            const cur = prices.get(m.key) || blank;
            const i = editable.indexOf(m);
            const ph = m.own ? '' : m.ext ? 'авто' : 'как на складе';
            return html`<tr class="${m.hidden ? 'is-off' : ''}">
              <td><div class="prod">${m.cover ? html`<img src="${photoUrl(m.cover, 360)}" alt="" width="44" height="44" loading="lazy">` : html`<span class="toplist__ph"></span>`}
                <div><b><a href="/admin/products/item?key=${encodeURIComponent(m.key)}">${m.fullName || m.title}</a></b>
                <small class="muted">${[srcName(m), DEPARTMENTS[m.dept] ? DEPARTMENTS[m.dept].title : '', m.own ? m.own.article : (m.ext ? `№ ${m.ext.id}` : m.key)].filter(Boolean).join(' · ')}</small>
                ${m.hidden ? html`<span class="chip chip--gray">${REASON[m.hideReason] || 'скрыта'}</span>` : ''}${m.photos.length || m.hideReason === 'no_photo' ? '' : html`<span class="chip chip--amber">нет фото</span>`}${m.sitePhotos ? html`<span class="chip chip--blue">свои фото</span>` : ''}</div></div></td>
              <td class="num"><b>${m.price ? rub(m.price) : '—'}</b>${m.oldPrice ? html`<br><small class="muted"><s>${rub(m.oldPrice)}</s></small>` : ''}</td>
              ${i >= 0 ? html`<td><input class="pricein" name="p_${i}" value="${val(cur.price)}" inputmode="decimal" placeholder="${ph}" aria-label="Цена"></td>
                <td>${m.ext ? html`<span class="muted">—</span>` : html`<input class="pricein" name="s_${i}" value="${val(cur.sale)}" inputmode="decimal" placeholder="нет" aria-label="Цена со скидкой">`}</td>`
                : html`<td class="muted">${cur.price === null ? ph : rub(cur.price)}</td><td class="muted">${cur.sale ? rub(cur.sale) : ''}</td>`}
              <td class="num">${num(m.qty)}</td>
              <td><a class="btn btn--sm btn--ghost" href="/admin/products/item?key=${encodeURIComponent(m.key)}">Фото и цена</a></td></tr>`;
          })}</tbody></table></div>
          ${pager(`/admin/products?${filterQs(f)}`, page, pages)}
          ${editable.length ? html`<div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить цены</button>
            <span class="muted">Сохраняются все строки этой страницы. Пустая цена: у товара склада - цена склада, у электроники - автоматическая (закупка плюс наценка). Даты скидки - на странице товара.</span></div>` : ''}`
          : html`<p class="empty-note">Товаров по этим условиям нет.</p>`}
      </form>
      ${importBlock(req)}`;
      await render(req, res, 'products', { title: 'Все товары', body, wide: true });
    } catch (e) { next(e); }
  });

  function importBlock(req) {
    return html`<section class="card card--pad"><h2>Загрузить файлом</h2>
      <div class="importbox"><h3>Таблица Excel: цены, остатки, фото по ссылкам, новые товары</h3>
      <p class="muted">Файл .xlsx (подойдёт и .csv): выгрузите таблицу кнопкой «Выгрузить в Excel», поправьте и загрузите сюда. Строки находятся по колонке «Код».
        Меняются только колонки, которые есть в файле (например, таблица «только цены» меняет только цены), и только то, что отмечено галочками у кнопки загрузки.</p>
      <ul class="muted">
        <li><b>Цена, Цена со скидкой, Скидка с, Скидка по</b> - пустая цена у товара склада возвращает цену склада, у электроники - автоматическую. Даты - ГГГГ-ММ-ДД или ДД.ММ.ГГГГ.</li>
        <li><b>Фото</b> - ссылки на фото через пробел или с новой строки, первое - главное. Ссылки на фото этого сайта из выгрузки можно переставлять и удалять;
          новые фото скачиваются по ссылкам (подойдут прямые ссылки на картинки и ссылки «поделиться» Яндекс Диска и Google Диска). Пустая ячейка фото не меняет.</li>
        <li><b>Новый товар</b> - строка без кода: нужны Название, Раздел (Обувь, Одежда, Аксессуары или Электроника) и Цена; Размеры - «40:2; 41:1» (размер:сколько штук),
          без размеров - один товар с «Остаток» штук. Товар появится в «Свои товары». Если указан Артикул, а свой товар с таким артикулом уже есть, обновится он.</li>
        <li><b>Остаток, Размеры</b> - сколько штук осталось сейчас, у своих товаров: без размеров - число в «Остаток», с размерами - «40:2; 41:0» в «Размеры»
          (новый размер добавится, размеры, которых нет в ячейке, не меняются). Остатки товаров склада и электроники приходят из приложения «Склад» и от партнёров, файлом они не меняются.</li>
        <li>Колонки «Тип», «Цена на сайте», «На сайте» только для справки и не загружаются.</li>
      </ul>
      <form class="heromedia__form" action="/admin/products/import" method="post" data-hero-upload data-max="${TABLE_LIMIT}" data-csrf="${req.admin.csrf}">${req.adminCsrf}
        <label class="field">Таблица (.xlsx или .csv)<input type="file" name="file" accept=".xlsx,.csv,.txt,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,text/csv" required data-hero-file></label>
        <div class="importbox__parts"><span class="muted">Загрузить из файла:</span>
          <label class="check"><input type="checkbox" name="prices" checked data-upload-flag><span>цены</span></label>
          <label class="check"><input type="checkbox" name="stock" checked data-upload-flag><span>остатки</span></label>
          <label class="check"><input type="checkbox" name="photos" checked data-upload-flag><span>фото</span></label>
          <label class="check"><input type="checkbox" name="create" checked data-upload-flag><span>новые товары</span></label></div>
        <button class="btn btn--primary" type="submit">Загрузить таблицу</button>
        <progress class="heromedia__progress" max="100" value="0" hidden data-hero-progress></progress>
        <p class="heromedia__msg heromedia__msg--report" role="status" data-hero-msg></p></form></div>
      <div class="importbox"><h3>Архив ZIP с фото</h3>
      <p class="muted">Файлы в архиве называются по колонке «Имя в архиве фото» (или по артикулу) с номером фото через «_»: <code>own-12_1.jpg</code>, <code>own-12_2.jpg</code>.
        Номер задаёт порядок, первое - главное. Фото товара из архива заменяют все его фото. Так же устроен архив из кнопки «Выгрузить фото (ZIP)». До ${MAX_PHOTOS} фото на товар, архив до 150 МБ (больше - разбейте на части).</p>
      <form class="heromedia__form" action="/admin/products/photos-import" method="post" data-hero-upload data-max="${ZIP_LIMIT}" data-csrf="${req.admin.csrf}">${req.adminCsrf}
        <label class="field">Архив с фото (.zip)<input type="file" name="file" accept=".zip,application/zip" required data-hero-file></label>
        <button class="btn btn--primary" type="submit">Загрузить архив</button>
        <progress class="heromedia__progress" max="100" value="0" hidden data-hero-progress></progress>
        <p class="heromedia__msg heromedia__msg--report" role="status" data-hero-msg></p></form></div>
    </section>`;
  }

  // Цены со страницы списка
  router.post('/products/prices', auth.require('products'), async (req, res, next) => {
    try {
      const back = String(req.body.back || '').startsWith('/admin/products') ? String(req.body.back) : '/admin/products';
      let keys = [];
      try { keys = JSON.parse(String(req.body.keys || '[]')); } catch { keys = []; }
      keys = Array.isArray(keys) ? keys.slice(0, 200).map(String) : [];
      await catalog.ensure();
      const models = keys.map((k) => catalog.byKey.get(k)).filter(Boolean);
      const cur = await currentPrices(models);
      const errors = [];
      let saved = 0;
      for (const [i, k] of keys.entries()) {
        const m = catalog.byKey.get(k);
        if (!m || !canPrice(req.admin.user.role, m) || req.body[`p_${i}`] === undefined) continue;
        const was = cur.get(m.key) || blank;
        const p = parsePrice(req.body[`p_${i}`]);
        const s = m.ext ? { value: null } : parsePrice(req.body[`s_${i}`]);
        const name = String(m.fullName || m.title).slice(0, 48);
        if (p.error || s.error) { errors.push(`${name}: неверное число`); continue; }
        const v = { price: p.value, sale: s.value, from: s.value === null ? '' : was.from, to: s.value === null ? '' : was.to };
        if (samePrice(v, was)) continue;
        const bad = checkPrice(m, v);
        if (bad) { errors.push(`${name}: ${bad}`); continue; }
        const dbErr = await savePrice(m, v, who(req));
        if (dbErr) { errors.push(`${name}: ${dbErr}`); continue; }
        saved++;
      }
      if (saved) catalog.invalidate();
      res.flash(errors.length ? 'err' : 'ok', `${saved ? `Сохранено цен: ${saved}` : 'Изменений нет'}${errors.length ? `. Не сохранено: ${errors.slice(0, 6).join('; ')}${errors.length > 6 ? ` и ещё ${errors.length - 6}` : ''}` : ''}`);
      res.redirect(back);
    } catch (e) { next(e); }
  });

  // ---------- Страница товара: фото и цена ----------
  async function modelOf(req, res) {
    await catalog.ensure();
    const key = String(req.query.key || req.body.key || '').slice(0, 300);
    const m = catalog.byKey && catalog.byKey.get(key);
    if (!m) {
      await render(req, res, 'products', { title: 'Товар не найден', body: html`<div class="card card--pad"><h2>Товар не найден</h2><p>Возможно, его уже нет на складе или у партнёра.</p><p><a class="btn" href="/admin/products">К списку</a></p></div>` }, 404);
      return null;
    }
    return m;
  }
  const itemUrl = (m) => `/admin/products/item?key=${encodeURIComponent(m.key)}`;

  router.get('/products/item', auth.require('products'), async (req, res, next) => {
    try {
      const m = await modelOf(req, res);
      if (!m) return;
      if (m.own) return res.redirect(`/admin/own/${m.own.id}`);
      const role = req.admin.user.role;
      const cur = (await currentPrices([m])).get(m.key) || blank;
      const src = m.ext ? 'партнёра' : 'склада';
      const hidden = html`<input type="hidden" name="key" value="${m.key}">`;
      const body = html`
      <section class="card card--pad">
        <h2>${m.fullName || m.title}</h2>
        <dl class="facts">
          <dt>Источник</dt><dd>${srcName(m)}${m.ext && m.ext.url ? html` · <a href="${m.ext.url}" target="_blank" rel="noopener">карточка у партнёра</a>` : ''}</dd>
          <dt>Раздел</dt><dd>${DEPARTMENTS[m.dept] ? DEPARTMENTS[m.dept].title : '—'}</dd>
          <dt>Код</dt><dd><code>${m.key}</code></dd>
          <dt>Цена на сайте</dt><dd><b>${m.price ? rub(m.price) : '—'}</b>${m.oldPrice ? html` <s class="muted">${rub(m.oldPrice)}</s>` : ''}</dd>
          <dt>Остаток</dt><dd>${num(m.qty)}${m.sizes.length > 1 || (m.sizes[0] && m.sizes[0].size) ? html` <span class="muted">(${sizesText(m)})</span>` : ''}</dd>
          <dt>На сайте</dt><dd>${m.hideReason === 'merged' ? html`<span class="chip chip--gray">${REASON.merged}</span> ${(() => { const to = catalog.byKey && catalog.byKey.get(m.mergedInto); return to ? html`<a class="link" href="/admin/products/item?key=${encodeURIComponent(to.key)}">показанный товар</a>` : ''; })()}`
            : m.hidden ? html`<span class="chip chip--gray">${REASON[m.hideReason] || 'скрыта'}</span> <a class="link" href="/admin/showcase?q=${encodeURIComponent(m.title)}">показ - в «Витрина и каталог»</a>` : html`<a href="/p/${m.slug}" target="_blank" rel="noopener">открыть на сайте</a>`}</dd>
          ${m.mergedFrom ? html`<dt>У поставщиков</dt><dd>${m.mergedFrom.map((o, i) => html`${i ? html`<br>` : ''}${o.key === m.key ? html`<b>✓ ` : ''}${(partner && partner.get && partner.get(o.source) || {}).name || o.source}: ${rub(o.price)}${o.inStock ? '' : ' (нет в наличии)'}${o.key === m.key ? html`</b>` : ''}`)}
            <br><span class="muted">Какого поставщика показывать - в «Электроника» → «Один товар у нескольких поставщиков».</span></dd>` : ''}
        </dl>
      </section>
      <section class="card card--pad"><h2>Фото</h2>
        <p class="muted">${m.sitePhotos ? html`Сейчас на сайте <b>свои фото</b>, загруженные здесь; фото ${src} не показываются.` : html`Сейчас на сайте <b>фото ${src}</b>. Загрузите свои, удалите лишнее или поменяйте главное: после первого изменения у товара будет свой набор фото, а фото ${src} больше не подменят его.`}
          Первое фото - главное. JPEG, PNG или WebP до 12 МБ, не больше ${MAX_PHOTOS} штук.</p>
        ${m.photos.length ? html`<div class="ownphotos">${m.photos.map((id, i) => html`<figure class="ownphoto">
          <img src="${photoUrl(id, 360)}" alt="Фото ${i + 1}" width="160" height="160" loading="lazy">
          <figcaption>${i === 0 ? html`<span class="chip chip--green">главное</span>` : html`<form method="post" action="/admin/products/item/photo-cover">${req.adminCsrf}${hidden}<input type="hidden" name="id" value="${id}"><button class="btn btn--sm" type="submit">Сделать главным</button></form>`}
            <form method="post" action="/admin/products/item/photo-delete">${req.adminCsrf}${hidden}<input type="hidden" name="id" value="${id}"><button class="btn btn--sm btn--ghost" type="submit">Удалить</button></form></figcaption></figure>`)}</div>`
          : html`<p class="empty-note">Фото нет.</p>`}
        <form class="heromedia__form" action="/admin/products/item/photos?key=${encodeURIComponent(m.key)}" method="post" data-hero-upload data-csrf="${req.admin.csrf}">${req.adminCsrf}
          <label class="field">Добавить фото<input type="file" name="file" accept="image/jpeg,image/png,image/webp" multiple required data-hero-file></label>
          <label class="check"><input type="checkbox" name="replace" data-upload-flag><span>Заменить все текущие фото</span></label>
          <button class="btn btn--primary" type="submit">Загрузить</button>
          <progress class="heromedia__progress" max="100" value="0" hidden data-hero-progress></progress>
          <p class="heromedia__msg" role="status" data-hero-msg></p></form>
        ${m.sitePhotos ? html`<form method="post" action="/admin/products/item/photos-reset">${req.adminCsrf}${hidden}<button class="btn btn--ghost" type="submit">Вернуть фото ${src}</button>
          <span class="muted">Свои фото этого товара удалятся, на сайте снова будут фото ${src}.</span></form>` : ''}
      </section>
      ${canPrice(role, m) ? html`<section class="card card--pad"><h2>${m.ext ? 'Ручная цена' : 'Цена и скидка'}</h2>
        <form method="post" action="/admin/products/item/price" class="mform__grid">${req.adminCsrf}${hidden}
          <label class="field">${m.ext ? 'Ручная цена, ₽' : 'Цена сайта, ₽'}<input name="price" value="${cur.price ?? ''}" inputmode="decimal" placeholder="${m.ext ? 'авто: закупка + наценка' : 'как на складе'}"></label>
          ${m.ext ? '' : html`<label class="field">Цена со скидкой, ₽<input name="sale" value="${cur.sale ?? ''}" inputmode="decimal" placeholder="нет акции"></label>
          <label class="field">Скидка с<input type="date" name="from" value="${cur.from}"></label>
          <label class="field">Скидка по<input type="date" name="to" value="${cur.to}"></label>`}
          <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить цену</button>
            <span class="muted">${m.ext ? html`Пусто - цена партнёра с наценкой. Закупка и наценка товара - в <a class="link" href="/admin/electronics/prices?q=${encodeURIComponent(m.title)}">таблице цен электроники</a>.` : 'Пустые цена и скидка возвращают цену склада. Цены видны и во вкладке «Цены сайта» в приложении «Склад».'}</span></div>
        </form></section>` : ''}`;
      await render(req, res, 'products', { title: 'Товар', body, wide: true, actions: html`<a class="btn btn--ghost btn--sm" href="/admin/products">К списку</a>` });
    } catch (e) { next(e); }
  });

  router.post('/products/item/price', auth.require('products'), async (req, res, next) => {
    try {
      const m = await modelOf(req, res);
      if (!m) return;
      const done = (type, text) => { res.flash(type, text); res.redirect(itemUrl(m)); };
      if (!canPrice(req.admin.user.role, m)) return done('err', 'Цену этого товара меняет владелец');
      const p = parsePrice(req.body.price);
      const s = m.ext ? { value: null } : parsePrice(req.body.sale);
      const from = cellDate(req.body.from);
      const to = cellDate(req.body.to);
      if (p.error || s.error) return done('err', 'Цена: неверное число');
      if (from === null || to === null) return done('err', 'Даты скидки: формат ГГГГ-ММ-ДД');
      const v = { price: p.value, sale: s.value, from: s.value === null ? '' : from, to: s.value === null ? '' : to };
      const bad = checkPrice(m, v);
      if (bad) return done('err', `Не сохранено: ${bad}`);
      const dbErr = await savePrice(m, v, who(req));
      if (dbErr) return done('err', `Не сохранено: ${dbErr}`);
      catalog.invalidate();
      done('ok', 'Цена сохранена');
    } catch (e) { next(e); }
  });

  // Фото приходит «как есть» (не формой), как в «Свои товары»: токен csrf в заголовке, ключ модели - в адресе.
  // ?replace=1&seq=0 - первый файл пачки с галочкой «Заменить все»: старые фото уходят, остальные файлы пачки добавляются.
  router.post('/products/item/photos',
    express.raw({ type: () => true, limit: '13mb' }),
    (req, res, next) => { req.upload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0); req.body = { _csrf: req.get('x-csrf-token') || '' }; next(); },
    auth.require('products'),
    async (req, res, next) => {
      try {
        await catalog.ensure();
        const m = catalog.byKey && catalog.byKey.get(String(req.query.key || ''));
        if (!m) return res.status(404).json({ error: 'Товар не найден' });
        if (m.own) return res.status(400).json({ error: 'Фото своего товара - в разделе «Свои товары»' });
        const jpg = await preparePhoto(req.upload);
        if (!jpg) return res.status(400).json({ error: 'Это не картинка: нужен JPEG, PNG или WebP' });
        const fresh = req.query.replace === '1' && req.query.seq === '0';
        const keep = fresh ? [] : m.photos.map((id) => ({ id }));
        if (keep.length >= MAX_PHOTOS) return res.status(400).json({ error: `Не больше ${MAX_PHOTOS} фото на товар: удалите лишние` });
        await applyPhotos(m, [...keep, { buf: jpg }]);
        await catalog.ensure();    // следующий файл пачки должен видеть это фото
        res.json({ ok: true });
      } catch (e) { next(e); }
    });

  async function reorder(req, res, next, fn, okText) {
    try {
      const m = await modelOf(req, res);
      if (!m) return;
      if (m.own) return res.redirect(`/admin/own/${m.own.id}`);
      const id = Number(req.body.id);
      if (!m.photos.includes(id)) { res.flash('err', 'Фото не найдено: обновите страницу'); return res.redirect(itemUrl(m)); }
      const r = await applyPhotos(m, fn(m.photos, id).map((x) => ({ id: x })));
      res.flash(r.missing ? 'err' : 'ok', r.missing ? `${okText}, но ${r.missing} фото источника не удалось скопировать` : okText);
      res.redirect(itemUrl(m));
    } catch (e) { next(e); }
  }
  router.post('/products/item/photo-cover', auth.require('products'), (req, res, next) => reorder(req, res, next, (list, id) => [id, ...list.filter((x) => x !== id)], 'Главное фото выбрано'));
  router.post('/products/item/photo-delete', auth.require('products'), (req, res, next) => reorder(req, res, next, (list, id) => list.filter((x) => x !== id), 'Фото удалено'));

  router.post('/products/item/photos-reset', auth.require('products'), async (req, res, next) => {
    try {
      const m = await modelOf(req, res);
      if (!m) return;
      if (!m.own) await db.query('DELETE FROM webshop.model_photos WHERE model_key = $1', [m.key]);
      catalog.invalidate();
      res.flash('ok', `Снова фото ${m.ext ? 'партнёра' : 'склада'}`);
      res.redirect(itemUrl(m));
    } catch (e) { next(e); }
  });

  // ---------- Выгрузка в Excel ----------
  // Колонки по частям: часть «base» (код и название) есть всегда. Колонки с одинаковыми заголовками понимает загрузка.
  const COLUMNS = [
    { part: 'base', head: 'Код', w: 22, get: (m) => m.key },
    { part: 'info', head: 'Тип', w: 16, get: (m) => srcName(m) },
    { part: 'info', head: 'Раздел', w: 12, get: (m) => (DEPARTMENTS[m.dept] ? DEPARTMENTS[m.dept].title : '') },
    { part: 'info', head: 'Бренд', w: 14, get: (m) => m.brand || '' },
    { part: 'base', head: 'Название', w: 48, get: (m) => m.fullName || m.title },
    { part: 'info', head: 'Артикул', w: 16, get: (m) => (m.own ? m.own.article : (m.ext ? '' : m.key)) },
    { part: 'prices', head: 'Цена', w: 11, get: (m, cur) => cur.price ?? '' },
    { part: 'prices', head: 'Цена со скидкой', w: 11, get: (m, cur) => cur.sale ?? '' },
    { part: 'prices', head: 'Скидка с', w: 11, get: (m, cur) => (cur.sale ? cur.from : '') },
    { part: 'prices', head: 'Скидка по', w: 11, get: (m, cur) => (cur.sale ? cur.to : '') },
    { part: 'prices', head: 'Цена на сайте', w: 11, get: (m) => m.price || '' },
    { part: 'stock', head: 'Остаток', w: 9, get: (m) => m.qty },
    { part: 'stock', head: 'Размеры', w: 24, get: (m) => sizesText(m) },
    { part: 'info', head: 'На сайте', w: 18, get: (m) => (m.hidden ? `нет: ${REASON[m.hideReason] || 'скрыта'}` : 'да') },
    { part: 'photos', head: 'Фото', w: 60, get: (m, cur, req) => photoLinks(req, m).join('\n') },
    { part: 'photos', head: 'Имя в архиве фото', w: 22, get: (m) => zipName(m) },
  ];
  const readParts = (v) => { const want = [].concat(v || []).map(String).filter((x) => PARTS[x]); return want.length ? want : Object.keys(PARTS); };

  router.get('/products.xlsx', auth.require('products'), async (req, res, next) => {
    try {
      const f = readFilters(req.query);
      const parts = readParts(req.query.part);
      const cols = COLUMNS.filter((c) => c.part === 'base' || parts.includes(c.part));
      const list = await pick(f);
      const prices = parts.includes('prices') ? await currentPrices(list) : new Map();
      const rows = [cols.map((c) => c.head)];
      for (const m of list) {
        const cur = prices.get(m.key) || blank;
        rows.push(cols.map((c) => c.get(m, cur, req)));
      }
      const day = new Date().toISOString().slice(0, 10);
      const tag = parts.length === Object.keys(PARTS).length ? 'tovary' : `tovary-${parts.map((x) => PART_FILE[x]).join('-')}`;
      res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${tag}-${day}.xlsx"`, 'Cache-Control': 'no-store' });
      res.send(writeXlsx(rows, { sheet: 'Товары', widths: cols.map((c) => c.w) }));
    } catch (e) { next(e); }
  });

  // ---------- Выгрузка фото архивом ----------
  router.get('/products/photos.zip', auth.require('products'), async (req, res, next) => {
    try {
      const f = readFilters(req.query);
      const list = (await pick(f)).filter((m) => m.photos.length);
      if (!list.length) { res.flash('err', 'У отобранных товаров нет фото'); return res.redirect(`/admin/products?${filterQs(f)}`); }
      if (list.length > MAX_ZIP_MODELS) {
        res.flash('err', `Отобрано ${num(list.length)} товаров с фото, а в архив за раз можно не больше ${MAX_ZIP_MODELS}: сузьте отбор (раздел, источник или поиск)`);
        return res.redirect(`/admin/products?${filterQs(f)}`);
      }
      res.set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="foto-${new Date().toISOString().slice(0, 10)}.zip"`, 'Cache-Control': 'no-store' });
      const zip = new Zip((err, chunk, final) => {
        if (err) { res.destroy(err); return; }
        res.write(Buffer.from(chunk));
        if (final) res.end();
      });
      let closed = false;
      res.on('close', () => { closed = true; });
      for (const m of list) {
        const name = zipName(m);
        for (const [i, id] of m.photos.entries()) {
          if (closed) return;
          let raw = null;
          try { raw = await media.original(id); } catch { raw = null; }
          if (!raw) continue;
          const file = new ZipPassThrough(`${name}_${i + 1}.${imgExt(raw)}`);
          zip.add(file);
          file.push(new Uint8Array(raw), true);
        }
      }
      zip.end();
    } catch (e) {
      if (res.headersSent) { res.destroy(e); return; }
      next(e);
    }
  });

  // ---------- Загрузка таблицы ----------
  const rawUpload = (limit) => [
    express.raw({ type: () => true, limit }),
    (req, res, next) => { req.upload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0); req.body = { _csrf: req.get('x-csrf-token') || '' }; next(); },
  ];
  const report = (res, lines, errors) => res.json({ ok: true, report: [...lines, ...(errors.length ? [`Не принято (${errors.length}):`, ...errors.slice(0, 40), ...(errors.length > 40 ? [`... и ещё ${errors.length - 40}`] : [])] : [])].join('\n') });

  // Скачивание фото для строк таблицы: по 4 одновременно
  async function resolvePhotos(req, jobs) {
    let n = 0;
    const queue = jobs.flatMap((j) => j.refs.map((r, i) => ({ j, r, i })));
    const worker = async () => {
      while (n < queue.length) {
        const { j, r, i } = queue[n++];
        if (!r.url) { j.items[i] = { id: r.id }; continue; }
        try {
          const jpg = await preparePhoto(await photoFetch(r.url));
          if (jpg) j.items[i] = { buf: jpg };
          else j.errors.push(`фото ${i + 1}: по ссылке не картинка (нужен JPEG, PNG или WebP)`);
        } catch (e) {
          j.errors.push(`фото ${i + 1}: ${e instanceof PhotoFetchError ? e.message : 'не удалось скачать'}`);
        }
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
  }

  router.post('/products/import', ...rawUpload(`${TABLE_LIMIT / 1048576}mb`), auth.require('products'), async (req, res, next) => {
    try {
      const role = req.admin.user.role;
      const buf = req.upload;
      if (!buf.length) return res.status(400).json({ error: 'Файл пустой' });
      let rows = readXlsx(buf);
      if (!rows) {
        if (isZip(buf)) return res.status(400).json({ error: 'Файл не похож на таблицу Excel: сохраните его как «Книга Excel (.xlsx)»' });
        if (buf.subarray(0, 8).toString('latin1') === '\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1') return res.status(400).json({ error: 'Это старый формат .xls: в Excel выберите «Сохранить как» → «Книга Excel (.xlsx)»' });
        rows = parseTable(buf.toString('utf8')).map((r) => r.cells);
      }
      const head = (rows[0] || []).map(hname);
      const col = (...names) => head.findIndex((h) => names.includes(h));
      const C = {
        key: col('код', 'key', 'моделькод'), dept: col('раздел', 'отдел'), brand: col('бренд', 'производитель'), name: col('название', 'наименование'), article: col('артикул'),
        price: col('цена'), sale: col('ценасоскидкой', 'скидочнаяцена'), from: col('скидкас'), to: col('скидкапо'),
        sizes: col('размеры', 'размерыиостатки'), qty: col('остаток', 'количество'), photos: col('фото', 'фотографии', 'ссылкинафото'),
      };
      if (C.key < 0 && C.name < 0) return res.status(400).json({ error: 'В первой строке нужны заголовки колонок: «Код» (для правки товаров) или «Название» (для новых товаров). Проще всего начать с выгрузки' });
      // Что применять из файла (галочки у формы загрузки; без параметра - всё)
      const only = Object.fromEntries(['prices', 'stock', 'photos', 'create'].map((k) => [k, req.query[k] !== '0']));
      if (!Object.values(only).some(Boolean)) return res.status(400).json({ error: 'Отметьте, что загрузить из файла: цены, остатки, фото или новые товары' });
      // Файл из раздела «Склады» (колонки «Склад» и «Модель (код)»): строка на размер, «Фото» - «есть/нет», «Остаток» - склада.
      // Из него берутся только цены; модель с несколькими размерами получает одну цену (см. ниже)
      const stockFile = head.includes('склад') && head.includes('моделькод');
      // Загрузка из раздела «Склады» с выбранным складом: только строки этого склада
      const onlyWh = stockFile ? String(req.query.wh || '').trim().slice(0, 200) : '';
      let otherWh = 0;
      if (onlyWh) {
        const W = head.indexOf('склад');
        const keep = rows.slice(1).filter((r) => String(r[W] ?? '').trim() === onlyWh);
        otherWh = rows.length - 1 - keep.length;
        rows = [rows[0], ...keep];
      }
      const hasPrice = only.prices && [C.price, C.sale, C.from, C.to].some((i) => i >= 0);
      const hasStock = !stockFile && only.stock && (C.qty >= 0 || C.sizes >= 0);
      const hasPhotos = !stockFile && only.photos && C.photos >= 0;
      const canCreate = !stockFile && only.create && C.name >= 0;
      if (stockFile && !hasPrice && C.name < 0) return res.status(400).json({ error: 'Из файла раздела «Склады» загружаются цены и названия: отметьте «Цены» или оставьте колонку «Название»' });
      if (!stockFile && !hasPrice && !hasStock && !hasPhotos && !canCreate) {
        const want = [only.prices && '«Цена»', only.stock && '«Остаток» или «Размеры»', only.photos && '«Фото»', only.create && '«Название» (новые товары)'].filter(Boolean).join(', ');
        return res.status(400).json({ error: `В таблице нет колонок для того, что отмечено: нужна хотя бы одна из колонок ${want}` });
      }
      await catalog.ensure();
      const cell = (r, i) => (i >= 0 ? String(r[i] ?? '').trim() : '');
      // Файл «Склады»: названия для моделей, у которых на складе вместо названия артикул. Сохраняются как названия сайта
      // (webshop.model_names: приложение «Склад» не меняется), после этого модели появляются в каталоге и им ставятся цены
      let named = 0;
      const nameErrors = [];
      if (stockFile && C.name >= 0) {
        const want = new Map();
        for (const [n, r] of rows.entries()) {
          const key = n ? cell(r, C.key) : '';
          if (!key || (catalog.byKey && catalog.byKey.has(key)) || want.has(key)) continue;   // уже на сайте: название меняется в приложении «Склад»
          const name = cell(r, C.name).replace(/\s+/g, ' ');
          const sku = cell(r, C.article);
          if (!name || name === sku || name === key) continue;
          if (name.length < 3 || name.length > 160) { nameErrors.push(`строка ${n + 1}: название от 3 до 160 символов`); continue; }
          want.set(key, name);
        }
        if (want.size) {
          // только модели, которые есть на складе (по артикулам размеров из файла)
          const skus = rows.slice(1).map((r) => cell(r, C.article)).filter(Boolean);
          const real = new Set((await db.query('SELECT sku FROM products WHERE sku = ANY($1)', [skus])).rows.map((x) => splitSku(x.sku).key));
          for (const [key, name] of want) {
            if (!real.has(key)) { nameErrors.push(`«${key.slice(0, 60)}»: такой модели нет на складе`); continue; }
            await db.query(`INSERT INTO webshop.model_names (model_key, name, updated_by, updated_at) VALUES ($1, $2, $3, NOW())
                            ON CONFLICT (model_key) DO UPDATE SET name = EXCLUDED.name, updated_by = EXCLUDED.updated_by, updated_at = NOW()`, [key, name, who(req)]);
            named++;
          }
          if (named) { catalog.invalidate(); await catalog.ensure(); }
        }
      }
      const byKey = catalog.byKey || new Map();
      const deptOf = (t) => { const h = hname(t); return Object.keys(DEPARTMENTS).find((k) => k === t.trim().toLowerCase() || hname(DEPARTMENTS[k].title) === h) || ''; };
      const ownByArticle = new Map();
      for (const m of catalog.allModels || []) if (m.own && m.own.article) ownByArticle.set(m.own.article.toLowerCase(), m);

      const errors = [...nameErrors];
      const jobs = [];
      let priced = 0;
      let stocked = 0;
      let stockForeign = 0;
      let skippedNew = 0;
      let created = 0;
      let foundByArticle = 0;
      const allModels = [...byKey.values()];
      const wanted = new Set(rows.slice(1).map((r) => cell(r, C.key)).filter(Boolean));
      const prices = hasPrice ? await currentPrices(allModels.filter((m) => wanted.has(m.key))) : new Map();
      // Файл «Склады»: у модели строка на каждый размер. Цена одна на модель: все строки одинаковые - она;
      // разные - берётся та, что отличается от нынешней (её и поправили); несколько разных новых - ошибка
      const stockPrice = new Map();
      const stockDone = new Set();
      if (stockFile && hasPrice && C.price >= 0) {
        const vals = new Map();
        for (const [n, r] of rows.entries()) {
          const k = n ? cell(r, C.key) : '';
          if (!k) continue;
          if (!vals.has(k)) vals.set(k, []);
          vals.get(k).push({ n: n + 1, v: cell(r, C.price) });
        }
        for (const [k, list] of vals) {
          const uniq = [...new Set(list.map((x) => parsePrice(x.v).value ?? ''))];
          if (uniq.length <= 1) { stockPrice.set(k, list[0].v); continue; }
          const cur = (prices.get(k) || {}).price;
          const changed = uniq.filter((v) => v !== '' && v !== cur);
          if (changed.length === 1) stockPrice.set(k, String(changed[0]));
          else stockPrice.set(k, { error: `модель «${k.slice(0, 60)}» (строки ${list.map((x) => x.n).join(', ')}): у размеров разные новые цены - цена на сайте одна на модель, укажите одну` });
        }
      }
      for (let [n, r] of rows.entries()) {
        if (n === 0 || !r.some((x) => String(x ?? '').trim())) continue;
        const line = `строка ${n + 1}`;
        let m = null;
        const key = cell(r, C.key);
        if (key) {
          m = byKey.get(key);
          if (!m) {
            if (!(stockFile && stockDone.has(key))) errors.push(stockFile ? `${line}: «${key.slice(0, 60)}» - на сайте этой модели нет (нет названия в приложении «Склад»), цену задайте там` : `${line}: товара с кодом «${key.slice(0, 60)}» нет`);
            if (stockFile) stockDone.add(key);
            continue;
          }
        } else {
          const article = cell(r, C.article);
          const found = article && ownByArticle.get(article.toLowerCase());
          if (found) { m = found; foundByArticle++; } else {
            // Новый свой товар
            if (!canCreate) { skippedNew++; continue; }
            if (!can(role, 'own')) { errors.push(`${line}: добавлять товары может владелец или контент-менеджер`); continue; }
            const name = str(cell(r, C.name), 160);
            const dept = deptOf(cell(r, C.dept));
            const p = parsePrice(cell(r, C.price));
            const s = parsePrice(cell(r, C.sale));
            const from = cellDate(cell(r, C.from));
            const to = cellDate(cell(r, C.to));
            const sz = parseSizes(cell(r, C.sizes));
            const qtyRaw = cell(r, C.qty);
            const bad = name.length < 3 ? 'нет кода и названия (у нового товара название от 3 символов)'
              : !dept ? 'раздел: Обувь, Одежда, Аксессуары или Электроника'
                : p.error || !(p.value > 0) ? 'цена: укажите число больше нуля'
                  : s.error ? 'цена со скидкой: неверное число'
                    : s.value !== null && !(s.value < p.value) ? 'цена со скидкой должна быть меньше обычной'
                      : from === null || to === null ? 'даты скидки: ГГГГ-ММ-ДД или ДД.ММ.ГГГГ'
                        : sz.error ? `размеры: ${sz.error}`
                          : qtyRaw && !/^\d{1,4}$/.test(qtyRaw) ? 'остаток: целое число от 0 до 9999' : '';
            if (bad) { errors.push(`${line}: ${bad}`); continue; }
            const sizes = sz.sizes.length ? sz.sizes : [{ size: '', qty: qtyRaw === '' ? 1 : Number(qtyRaw) }];
            const article2 = str(cell(r, C.article), 60);
            const id = await db.tx(async (c) => {
              const ins = await c.query(
                `INSERT INTO webshop.own_products (name, vendor, type, dept, article, description, price, sale_price, sale_from, sale_to, created_by)
                 VALUES ($1, $2, '', $3, $4, '', $5, $6, $7, $8, $9) RETURNING id`,
                [name, str(cell(r, C.brand), 60), dept, article2, p.value, s.value, s.value === null ? null : (from || null), s.value === null ? null : (to || null), who(req)]);
              for (const [i, x] of sizes.entries()) await c.query('INSERT INTO webshop.own_sizes (product_id, size, received, sort) VALUES ($1, $2, $3, $4)', [ins.rows[0].id, x.size, x.qty, i]);
              return ins.rows[0].id;
            });
            created++;
            const stub = { key: `own:${id}`, own: { id }, photos: [], fullName: name };
            if (article2) ownByArticle.set(article2.toLowerCase(), stub);
            const links = hasPhotos || only.create ? splitLinks(cell(r, C.photos)) : [];
            if (links.length) jobs.push({ m: stub, line, refs: links.slice(0, MAX_PHOTOS).map((l) => linkRef(req, l)), items: [], errors: [] });
            continue;
          }
        }
        // Файл «Склады»: модель - один раз, с выбранной ценой
        if (stockFile) {
          if (stockDone.has(m.key)) continue;
          stockDone.add(m.key);
          const sp = stockPrice.get(m.key);
          if (sp && typeof sp === 'object') { errors.push(sp.error); continue; }
          if (sp !== undefined && C.price >= 0) r = Object.assign([...r], { [C.price]: sp });
        }
        // Правка существующего товара: цена
        if (hasPrice) {
          const was = prices.get(m.key) || (await currentPrices([m])).get(m.key) || blank;
          const pick2 = (i, cur, parse) => (i >= 0 ? parse(cell(r, i)) : { value: cur });
          const p = pick2(C.price, was.price, parsePrice);
          const s = pick2(C.sale, was.sale, parsePrice);
          const from = C.from >= 0 ? cellDate(cell(r, C.from)) : was.from;
          const to = C.to >= 0 ? cellDate(cell(r, C.to)) : was.to;
          if (p.error || s.error) { errors.push(`${line}: неверное число в цене`); }
          else if (from === null || to === null) errors.push(`${line}: даты скидки: ГГГГ-ММ-ДД или ДД.ММ.ГГГГ`);
          else {
            const v = { price: p.value, sale: m.ext && C.sale < 0 ? null : s.value, from: s.value === null ? '' : from, to: s.value === null ? '' : to };
            if (!samePrice(v, was)) {
              const bad = !canPrice(role, m) ? 'цену этого товара меняет владелец' : checkPrice(m, v);
              const dbErr = bad ? '' : await savePrice(m, v, who(req));
              if (bad || dbErr) errors.push(`${line}: ${bad || dbErr}`);
              else { priced++; prices.set(m.key, v); }
            }
          }
        }
        // Остатки: у своих товаров - «осталось сейчас»; у склада и партнёра остаток не наш (считаем, сколько таких строк отличалось)
        if (hasStock && m.sizes) {
          const szCell = C.sizes >= 0 ? cell(r, C.sizes) : '';
          const qCell = C.qty >= 0 ? cell(r, C.qty) : '';
          if (!m.own) {
            if ((szCell && szCell !== sizesText(m)) || (qCell && Number(qCell) !== m.qty)) stockForeign++;
          } else {
            const single = m.sizes.length <= 1 && !(m.sizes[0] && m.sizes[0].size);
            let want = null;
            let bad = '';
            if (szCell) { const ps = parseSizes(szCell, { needQty: true }); if (ps.error) bad = `размеры: ${ps.error}`; else want = ps.sizes; }
            else if (qCell) {
              if (!/^\d{1,4}$/.test(qCell)) bad = 'остаток: целое число от 0 до 9999';
              else if (single) want = [{ size: m.sizes[0] ? m.sizes[0].size : '', qty: Number(qCell) }];
              else if (Number(qCell) !== m.qty) bad = 'у товара с размерами остаток задаётся по размерам в колонке «Размеры»: «40:2; 41:1»';
            }
            if (bad) errors.push(`${line}: ${bad}`);
            else if (want) {
              const now = new Map(m.sizes.map((x) => [x.size.toLowerCase(), x.qty]));
              if (want.some((x) => now.get(x.size.toLowerCase()) !== x.qty)) {
                if (!can(role, 'own')) errors.push(`${line}: остатки своих товаров меняет владелец или контент-менеджер`);
                else { await saveOwnStock(m, want); stocked++; }
              }
            }
          }
        }
        // Фото: новый набор, если ссылки отличаются от текущих
        const links = hasPhotos ? splitLinks(cell(r, C.photos)) : [];
        if (links.length) {
          const refs = links.slice(0, MAX_PHOTOS).map((l) => linkRef(req, l));
          const same = refs.length === m.photos.length && refs.every((x, i) => x.id === m.photos[i]);
          if (!same) jobs.push({ m, line, refs, items: [], errors: [] });
        }
      }
      if (priced || created || stocked) catalog.invalidate();
      const downloads = jobs.reduce((a, j) => a + j.refs.filter((x) => x.url).length, 0);
      let photoModels = 0;
      if (downloads > MAX_DOWNLOADS) errors.push(`фото не загружены: в файле ${downloads} новых ссылок, а за раз можно не больше ${MAX_DOWNLOADS}. Разбейте таблицу на части`);
      else if (jobs.length) {
        await resolvePhotos(req, jobs);
        for (const j of jobs) {
          for (const e of j.errors) errors.push(`${j.line}: ${e}`);
          const items = j.items.filter(Boolean);
          if (!items.length) continue;
          await applyPhotos(j.m, items);
          photoModels++;
        }
      }
      report(res, [
        `Таблица обработана: строк ${rows.length - 1}.`,
        ...(onlyWh ? [`Склад «${onlyWh}»: строк этого склада ${rows.length - 1}${otherWh ? `, строки других складов пропущены (${otherWh})` : ''}.`] : []),
        ...(stockFile && C.name >= 0 ? [`Названия заданы у моделей без названия: ${named}.`] : []),
        [hasPrice && `Цены изменены: ${priced}.`, hasStock && `Остатки изменены: ${stocked}.`,
          only.create && `Новых товаров: ${created}${foundByArticle ? ` (ещё ${foundByArticle} найдены по артикулу)` : ''}.`, hasPhotos && `Фото обновлены у товаров: ${photoModels}.`].filter(Boolean).join(' '),
        ...(skippedNew ? [`Строки без кода пропущены (${skippedNew}): новые товары не отмечены.`] : []),
        ...(stockForeign ? [`Остаток не меняется у ${stockForeign} товаров склада и электроники: он приходит из приложения «Склад» и от партнёров. Файлом меняются остатки своих товаров.`] : []),
        ...(['prices', 'stock', 'photos'].filter((k) => !only[k]).length ? [`Не загружалось (галочки сняты): ${[!only.prices && 'цены', !only.stock && 'остатки', !only.photos && 'фото'].filter(Boolean).join(', ')}.`] : []),
      ], errors);
    } catch (e) { next(e); }
  });

  // ---------- Загрузка архива с фото ----------
  router.post('/products/photos-import', ...rawUpload(`${ZIP_LIMIT / 1048576}mb`), auth.require('products'), async (req, res, next) => {
    try {
      const buf = req.upload;
      if (!isZip(buf)) return res.status(400).json({ error: 'Нужен архив .zip' });
      let files;
      try {
        files = unzipSync(new Uint8Array(buf), { filter: (f) => /\.(jpe?g|png|webp)$/i.test(f.name) && !/(^|\/)(__MACOSX\/|\.)/.test(f.name) && f.originalSize <= 20 * 1024 * 1024 });
      } catch { return res.status(400).json({ error: 'Архив не читается: соберите его заново (ZIP без пароля)' }); }
      await catalog.ensure();
      // Имя -> модель: «Имя в архиве фото» и артикул
      const byName = new Map();
      const add = (name, m) => { const k = name.toLowerCase(); if (!k) return; const cur = byName.get(k); byName.set(k, cur && cur !== m ? 'ambiguous' : m); };
      for (const m of catalog.allModels || []) add(zipName(m), m);
      for (const m of catalog.allModels || []) if (m.own && m.own.article && !byName.has(m.own.article.toLowerCase())) add(m.own.article, m);
      const groups = new Map();
      const errors = [];
      for (const [path, data] of Object.entries(files)) {
        const file = path.split('/').pop();
        const base = file.replace(/\.[^.]+$/, '');
        const mm = /^(.+?)(?:_(\d{1,2}))?$/.exec(base);
        const m = byName.get(mm[1].toLowerCase());
        if (!m) { errors.push(`${file}: товара «${mm[1]}» нет`); continue; }
        if (m === 'ambiguous') { errors.push(`${file}: имени «${mm[1]}» подходят несколько товаров, используйте имя из колонки «Имя в архиве фото»`); continue; }
        if (!groups.has(m.key)) groups.set(m.key, { m, list: [] });
        groups.get(m.key).list.push({ n: mm[2] === undefined ? 0 : Number(mm[2]), file, data: Buffer.from(data) });
      }
      if (!can(req.admin.user.role, 'own')) for (const [k, g] of groups) if (g.m.own) { errors.push(`${g.list[0].file}: фото своих товаров меняет владелец или контент-менеджер`); groups.delete(k); }
      let done = 0;
      for (const g of groups.values()) {
        g.list.sort((a, b) => a.n - b.n || a.file.localeCompare(b.file));
        if (g.list.length > MAX_PHOTOS) errors.push(`${g.list[0].file.replace(/_\d+\.[^.]+$/, '')}: больше ${MAX_PHOTOS} фото, лишние пропущены`);
        const items = [];
        for (const x of g.list.slice(0, MAX_PHOTOS)) {
          const jpg = await preparePhoto(x.data);
          if (jpg) items.push({ buf: jpg }); else errors.push(`${x.file}: не картинка (нужен JPEG, PNG или WebP)`);
        }
        if (!items.length) continue;
        await applyPhotos(g.m, items);
        done++;
      }
      report(res, [`Архив обработан: файлов с фото ${Object.keys(files).length}. Фото обновлены у товаров: ${done}.`], errors);
    } catch (e) { next(e); }
  });
};
