'use strict';
// Размеры обуви на карточке товара (как на Moscow Stock): вся размерная сетка бренда - в наличии и «под заказ», с переключением EU / US / RU / см.
// Сетка берётся из той же размерной сетки, что и в постах (админка «Автовыкладка» → «Размерная сетка для постов»; пусто - сетки сайта).
const { parseCharts } = require('./autopost');
const { parseEu } = require('./sizecharts');
const { sizeOrder } = require('./model');
const { PRE_BASE } = require('./ext');

const PRE_QTY = 10;   // сколько пар одного размера под заказ можно положить в корзину
const numStr = (n) => String(Math.round(Number(n) * 100) / 100);

// Сетка бренда товара по словам поиска (бренд и название); нет подходящей - null
function chartOfModel(m, chartsText) {
  const hay = `${m.brand || ''} ${m.fullName || m.title || ''}`.toLowerCase();
  return parseCharts(chartsText).charts.find((c) => c.kw.some((k) => hay.includes(k))) || null;
}

// Можно ли заказать модель «под заказ»: обувь сайта (склад или свой товар, не партнёр), видимая, с ценой
const preorderable = (m, pre) => Boolean(pre && pre.enabled && m.dept === 'shoes' && !m.ext && !m.hidden && m.price > 0);

// Плитки размеров: [{ key, label, us, ru, cm, size: размер в наличии | null, pre: можно под заказ }] по возрастанию.
// Размеры модели - все (в наличии и без остатка), к ним - размеры сетки бренда, которых у модели нет.
function grid(m, { chartsText = '', pre = null } = {}) {
  const chart = chartOfModel(m, chartsText);
  const rowOf = (eu) => (chart && Number.isFinite(eu) ? chart.rows.find((r) => Math.abs(r.eu - eu) <= 0.01) || null : null);
  const tiles = new Map();
  for (const s of m.sizes) {
    if (!s.size) continue;
    const eu = parseEu(s.size);
    const k = Number.isFinite(eu) ? numStr(eu) : s.label;
    const cur = tiles.get(k);
    if (!cur || (s.qty > 0 && !(cur.size && cur.size.qty > 0))) tiles.set(k, { key: k, eu, label: s.label, size: s });
  }
  const can = preorderable(m, pre);
  if (can && chart) for (const r of chart.rows) { const k = numStr(r.eu); if (!tiles.has(k)) tiles.set(k, { key: k, eu: r.eu, label: k, size: null }); }
  const out = [...tiles.values()].map((t) => {
    const r = rowOf(t.eu);
    const inStock = Boolean(t.size && t.size.qty > 0);
    return {
      ...t,
      us: r ? r.us : '', ru: r ? (r.ru || String(Math.floor(t.eu) - 1)) : (Number.isFinite(t.eu) ? String(Math.floor(t.eu) - 1) : ''), cm: r ? r.cm : '',
      inStock, pre: !inStock && can && Number.isFinite(t.eu),
    };
  });
  return { chart, tiles: out.sort((a, b) => (Number.isFinite(a.eu) && Number.isFinite(b.eu) ? a.eu - b.eu : sizeOrder(a.label) - sizeOrder(b.label))) };
}

// Размер «под заказ» как позиция корзины (номер PRE_BASE + id строки webshop.preorder_sizes)
const preSize = (m, row) => ({
  id: PRE_BASE + row.id, sku: `${m.key}_${row.size}`, size: row.size, note: '', label: row.size,
  qty: PRE_QTY, price: m.price, order: sizeOrder(row.size), preorder: true,
});

module.exports = { grid, chartOfModel, preorderable, preSize, PRE_QTY };
