'use strict';
// Выбор памяти, цвета, SIM и других вариантов прямо в карточке электроники (как у BigGeek): «Память: 256 ГБ · 512 ГБ · 1 ТБ»,
// «Цвет: ● Deep Blue ● Silver», «SIM: eSIM · SIM + eSIM». Каждая кнопка - ссылка на соседний товар той же модели (тот же бренд и
// линейка, например «iPhone 17 Pro»), на кнопке - его цена. Характеристики берутся из названия (specs.js), цвет - точнее, чем в
// фильтре: «Jetblack» и «Black» - разные кнопки (как при склейке, extmerge.js).
//
// groupKey(m) - ключ модели («Apple|iPhone|iPhone 17 Pro|Смартфоны») или '' (аксессуары, товары без линейки).
// variantsOf(m, group) - ряды кнопок для карточки: [{ field, title, options: [{ value, label, swatch, slug, price, inStock, active, exact }] }].

const { signatureOf, RU, COLORS, SHADE } = require('./extmerge');
const { numOf } = require('./specs');

// Ряды в карточке по порядку. Ряд показывается, если у модели есть хотя бы два разных значения.
const AXES = [
  { field: 'storage', title: 'Память', sort: 'num' },
  { field: 'ram', title: 'Оперативная память', sort: 'num' },
  { field: 'chip', title: 'Чип' },
  { field: 'screen', title: 'Диагональ', sort: 'num' },
  { field: 'case', title: 'Размер корпуса', sort: 'num' },
  { field: 'net', title: 'Связь' },
  { field: 'sim', title: 'SIM' },
  { field: 'tone', title: 'Цвет' },
];

// Кружок цвета на кнопке - по цвету из фильтра (specs.color); сами цвета - в shop.css (.vopt__dot--N): встроенные стили запрещены политикой безопасности
const SWATCH = ['Чёрный', 'Серый', 'Белый', 'Серебристый', 'Золотой', 'Синий', 'Голубой', 'Зелёный', 'Бирюзовый', 'Красный', 'Розовый', 'Фиолетовый', 'Оранжевый', 'Жёлтый', 'Бежевый', 'Коричневый', 'Бордовый', 'Натуральный титан'];

const groupKey = (m) => {
  const s = m.specs || {};
  if (m.dept !== 'electronics' || m.type === 'Аксессуары' || !s.family) return '';
  return [m.brand || '', s.family, s.line || '', m.type || ''].join('|');
};

// Цвет товара для кнопки: ключ (как при склейке) и подпись так, как она написана в названии («Deep Blue», «Темно-синий», «Titanium Jetblack»)
const toneMemo = new Map();
function toneOf(title) {
  if (toneMemo.has(title)) return toneMemo.get(title);
  const sig = signatureOf(title);
  const key = [sig.colors, ...[...sig.custom].sort()].filter(Boolean).join(' ');
  let label = '';
  if (key) {
    const norm = (p) => { const w = p.toLowerCase().replace(/ё/g, 'е'); return RU[w] || w; };
    const colorish = (w) => w.split('-').some((p) => COLORS.has(norm(p)) || sig.custom.has(norm(p)));
    const shade = (w) => w.split('-').every((p) => SHADE.has(norm(p)) || COLORS.has(norm(p))) && !/^цвет$/i.test(w);
    const words = [...String(title).matchAll(/[\p{L}]+(?:-[\p{L}]+)*/gu)].map((x) => ({ w: x[0], start: x.index, end: x.index + x[0].length }));
    const latin = words.some((x) => /^[a-z]/i.test(x.w) && colorish(x.w));   // английское название цвета важнее русского (как при склейке)
    const runs = [];
    let cur = null;
    for (const x of words) {
      const ok = (colorish(x.w) || shade(x.w)) && (latin ? /^[a-z]/i.test(x.w) : !/^[a-z]/i.test(x.w));
      if (ok && cur && /^\s+$/.test(title.slice(cur.end, x.start))) { cur.end = x.end; cur.has = cur.has || colorish(x.w); continue; }
      if (cur && cur.has) runs.push(cur);
      cur = ok ? { start: x.start, end: x.end, has: colorish(x.w) } : null;
    }
    if (cur && cur.has) runs.push(cur);
    if (runs.length) { const r = runs[0]; label = title.slice(r.start, r.end); label = /[а-я]ого(?![а-я])/i.test(label) ? '' : label[0].toUpperCase() + label.slice(1); }   // «титан золотого цвета» - подпись из фильтра («Золотой»)
  }
  const out = { key, label };
  if (toneMemo.size > 60_000) toneMemo.clear();
  toneMemo.set(title, out);
  return out;
}

// Значения рядов у товара: specs + точный цвет
function axesOf(m) {
  if (m._axes) return m._axes;
  const s = m.specs || {};
  const t = toneOf(m.fullName || m.title);
  const a = {};
  for (const ax of AXES) a[ax.field] = ax.field === 'tone' ? (t.key || (s.color ? s.color.toLowerCase() : '')) : (s[ax.field] || '');
  m._axes = a;
  m._tone = t.label || s.color || '';
  return a;
}

function variantsOf(m, group) {
  if (!group || group.length < 2) return [];
  const mine = axesOf(m);
  const all = group.map((x) => ({ x, a: axesOf(x) }));
  const rows = [];
  for (const ax of AXES) {
    const values = new Map();
    for (const { x, a } of all) if (a[ax.field]) { if (!values.has(a[ax.field])) values.set(a[ax.field], []); values.get(a[ax.field]).push({ x, a }); }
    if (values.size < 2) continue;
    const others = AXES.filter((o) => o !== ax);
    const options = [];
    for (const [value, list] of values) {
      // Куда ведёт кнопка: товар с этим значением, у которого остальное как у открытого (цвет, SIM...), в наличии, дешевле
      const score = ({ x, a }) => others.reduce((n, o, i) => n + (a[o.field] === mine[o.field] ? 100 - i : 0), 0) + (x.inStock ? 50 : 0) + (x === m ? 1000 : 0);
      const best = [...list].sort((p, q) => score(q) - score(p) || p.x.price - q.x.price)[0];
      const exact = others.every((o) => best.a[o.field] === mine[o.field]);
      const t = best.x;
      options.push({
        value, slug: t.slug, price: t.price, inStock: Boolean(t.inStock), active: mine[ax.field] === value, exact,
        label: ax.field === 'tone' ? (t._tone || value) : value,
        swatch: ax.field === 'tone' && SWATCH.includes((t.specs || {}).color) ? `vopt__dot--${SWATCH.indexOf(t.specs.color)}` : '',
      });
    }
    if (ax.sort === 'num') options.sort((p, q) => numOf(p.value) - numOf(q.value));
    else if (ax.field === 'tone') options.sort((p, q) => Number(q.inStock) - Number(p.inStock) || p.label.localeCompare(q.label, 'ru'));
    else options.sort((p, q) => p.label.localeCompare(q.label, 'ru'));
    rows.push({ field: ax.field, title: ax.title, options });
  }
  return rows;
}

module.exports = { groupKey, toneOf, variantsOf, AXES };
