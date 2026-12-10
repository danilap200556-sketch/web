'use strict';
// Отчёт «Склады»: что лежит на каждом складе приложения «Склад» и выложено ли это на сайт, а если нет - почему.
// Строка отчёта - позиция склада (артикул с размером) с остатком на конкретном складе. Статус берётся из каталога сайта:
// модель видна и размер продаётся - «на сайте»; иначе причина (нет названия, нет фото, нет цены, пометка в артикуле, всё в резерве...).
// Таблицы склада только читаются.
const { splitSku } = require('./model');

const STATUS = {
  shown: 'на сайте',
  no_name: 'нет названия (в названии артикул)',
  no_photo: 'нет фото',
  no_price: 'нет цены',
  note: 'размер с пометкой в артикуле (без коробки, брак...)',
  note_only: 'все размеры с пометками',
  reserved: 'весь остаток в резерве (заказы)',
  manual: 'скрыта вручную',
  stop: 'бренд в стоп-листе',
  hidden: 'скрыта',
};
// Фильтр «Проблема»: отдельно от статуса - фото и цена смотрятся и у выложенных (если на сайте разрешены товары без фото)
const ISSUES = { '': 'Все позиции', shown: 'Выложены на сайт', notshown: 'Не выложены', nophoto: 'Без фото', noprice: 'Без цены', noname: 'Без названия', note: 'С пометкой в артикуле', reserved: 'Всё в резерве' };

// Позиции со складов: [{ warehouseId, warehouse, productId, sku, name, qty, price, photos }]
async function stockRows(db) {
  const [st, wh, ph] = await Promise.all([
    db.query(`SELECT s.warehouse_id, s.product_id, SUM(s.quantity)::int AS qty, p.sku, p.name, p.price::float8 AS price
                FROM stock s JOIN products p ON p.id = s.product_id
               GROUP BY s.warehouse_id, s.product_id, p.sku, p.name, p.price HAVING SUM(s.quantity) > 0`),
    db.query('SELECT id, name FROM warehouses ORDER BY id'),
    db.query('SELECT product_id, COUNT(*)::int AS n FROM product_photos GROUP BY product_id'),
  ]);
  const whName = new Map(wh.rows.map((w) => [w.id, w.name]));
  const photos = new Map(ph.rows.map((r) => [r.product_id, r.n]));
  return {
    warehouses: wh.rows.map((w) => ({ id: w.id, name: w.name })),
    rows: st.rows.map((r) => ({ warehouseId: r.warehouse_id, warehouse: whName.get(r.warehouse_id) || `Склад ${r.warehouse_id}`, productId: r.product_id, sku: r.sku,
      name: r.name || '', qty: r.qty, price: Number(r.price) || 0, photos: photos.get(r.product_id) || 0 })),
  };
}

// Статус позиции по каталогу сайта. byKey - все модели (и скрытые), из catalog.byKey.
function statusOf(r, byKey) {
  const key = splitSku(r.sku).key;
  const m = byKey.get(key);
  if (!m) return { status: 'no_name', model: null };
  const size = m.sizes.find((s) => s.id === r.productId);
  const photo = (m.photos || []).length > 0;
  const price = size ? size.price : 0;
  let status;
  if (m.hidden) status = STATUS[m.hideReason] ? m.hideReason : 'hidden';
  else if (!size) status = 'note';
  else if (!(size.qty > 0)) status = 'reserved';
  else if (!(price > 0)) status = 'no_price';
  else status = 'shown';
  return { status, model: m, photo, price, sitePrice: m.price || 0 };
}

// Отчёт: строки со статусом и сводка по складам. f: { wh, issue, q }
function buildReport({ warehouses, rows }, byKey, f = {}) {
  const all = rows.map((r) => ({ ...r, ...statusOf(r, byKey) }));
  for (const x of all) { x.noPhoto = !x.photo; x.noPrice = !(x.price > 0); }
  const summary = warehouses.map((w) => {
    const list = all.filter((x) => x.warehouseId === w.id);
    const models = new Set(list.map((x) => splitSku(x.sku).key));
    const shownModels = new Set(list.filter((x) => x.status === 'shown').map((x) => splitSku(x.sku).key));
    return { ...w, positions: list.length, pairs: list.reduce((a, x) => a + x.qty, 0), models: models.size, shownModels: shownModels.size,
      shown: list.filter((x) => x.status === 'shown').length, notShown: list.filter((x) => x.status !== 'shown').length,
      noPhoto: list.filter((x) => x.noPhoto).length, noPrice: list.filter((x) => x.noPrice).length };
  }).filter((w) => w.positions > 0);
  const q = String(f.q || '').trim().toLowerCase();
  const pick = {
    shown: (x) => x.status === 'shown', notshown: (x) => x.status !== 'shown', nophoto: (x) => x.noPhoto, noprice: (x) => x.noPrice,
    noname: (x) => x.status === 'no_name', note: (x) => x.status === 'note' || x.status === 'note_only', reserved: (x) => x.status === 'reserved',
  }[f.issue] || (() => true);
  const list = all.filter((x) => (!f.wh || x.warehouseId === Number(f.wh)) && pick(x) && (!q || `${x.sku} ${x.name}`.toLowerCase().includes(q)))
    .sort((a, b) => a.warehouse.localeCompare(b.warehouse, 'ru') || a.sku.localeCompare(b.sku, 'ru', { numeric: true }));
  return { summary, list };
}

module.exports = { stockRows, buildReport, statusOf, STATUS, ISSUES };
