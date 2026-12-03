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

// US / RU / см для размера EU по сетке: точное совпадение, иначе ближайший размер сетки не дальше 0,5 (при равенстве - больший)
function convert(eu, chart) {
  if (!chart || !Number.isFinite(eu)) return null;
  let best = null;
  for (const r of chart.rows) { const d = Math.abs(r.eu - eu); if (d <= 0.5 && (!best || d < best.d - 1e-9 || (Math.abs(d - best.d) < 1e-9 && r.eu > best.r.eu))) best = { r, d }; }
  return best ? { us: best.r.us, ru: best.r.ru || String(Math.floor(eu) - 1), cm: best.r.cm } : null;
}

// Сетка для фильтра «Размер» в каталоге: выбран один бренд с сеткой - его сетка, иначе сетка Nike (самая частая)
function chartForFilter(brands, chartsText) {
  const one = brands.length === 1 ? chartOfModel({ brand: brands[0] }, chartsText) : null;
  return one || chartOfModel({ brand: 'nike' }, chartsText) || parseCharts(chartsText).charts[0] || null;
}

// Можно ли заказать модель «под заказ»: обувь сайта (склад или свой товар, не партнёр), видимая, с ценой
const preorderable = (m, pre) => Boolean(pre && pre.enabled && m.dept === 'shoes' && !m.ext && !m.hidden && m.price > 0);

// Плитки размеров: [{ key, label, us, ru, cm, size: размер в наличии | null, pre: можно под заказ }] по возрастанию.
// Размеры модели - все (в наличии и без остатка), к ним - размеры сетки бренда, которых у модели нет.
function grid(m, { chartsText = '', pre = null } = {}) {
  const chart = chartOfModel(m, chartsText);
  const exact = (eu) => (chart && Number.isFinite(eu) ? chart.rows.find((r) => Math.abs(r.eu - eu) <= 0.01) || null : null);
  // Размер в наличии, которого нет в сетке (например, 39.5 у Nike): US, RU и см ближайшего размера сетки (при равенстве - большего),
  // чтобы на вкладках US / RU / СМ не было подписей «39.5 EU». Дальше 0,5 размера соответствие не подбирается.
  const nearest = (eu) => {
    if (!chart || !Number.isFinite(eu)) return null;
    let best = null;
    for (const r of chart.rows) { const d = Math.abs(r.eu - eu); if (d <= 0.5 && (!best || d < best.d - 1e-9 || (Math.abs(d - best.d) < 1e-9 && r.eu > best.r.eu))) best = { r, d }; }
    return best ? best.r : null;
  };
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
  // Сетка бренда есть: раскупленный размер, которого нет в сетке, не показывается (под заказ его не заказать - такого размера у бренда нет)
  const list = [...tiles.values()].filter((t) => !chart || !Number.isFinite(t.eu) || (t.size && t.size.qty > 0) || exact(t.eu));
  const out = list.map((t) => {
    const inStock = Boolean(t.size && t.size.qty > 0);
    const r = exact(t.eu) || (inStock ? nearest(t.eu) : null);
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

module.exports = { grid, chartOfModel, chartForFilter, convert, preorderable, preSize, PRE_QTY };
