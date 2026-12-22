'use strict';
// Сверка объявлений Авито с электроникой сайта (админка «Электроника» → «Авито: сверка цен»).
// Загружается файл автозагрузки Авито (.xlsx: лист на категорию, строка заголовков «Уникальный идентификатор объявления»,
// «Название объявления», «Цена», «Производитель», «Модель», «Встроенная память», «Цвет»…). Для каждого объявления ищется
// тот же товар на сайте: бренд, линейка и модель, память, оперативная память, SIM, цвет, размер корпуса и связь должны совпасть
// (если указаны с обеих сторон). Итог:
//   - файл Авито с новыми ценами (как на сайте, по желанию с наценкой и округлением) - тот же файл, меняется только «Цена»;
//   - «цены изменены», «не тронуты» (с причиной) и «нет на Авито» - товары сайта в наличии без объявления.
const { readXlsx, xlsxSheetNames, patchXlsx, writeXlsx, colName } = require('./xlsx');
const { parseSpecs, SPEC_FACETS } = require('./specs');
const { photoUrl } = require('./shopviews');

const HINT = /^(обязательн|необязательн|подробнее о параметре|одно значение|одно или несколько|целое число|текст|ссылка)/i;
const ATTRS = ['line', 'storage', 'ram', 'sim', 'color', 'case', 'net', 'chip', 'screen'];
const VARIANT = new Set(['pro', 'max', 'ultra', 'plus', 'mini', 'lite', 'se', 'air', 'fe', 'edge', 'fold', 'flip', 'neo', 'note', 'prime', 'classic', 'slim', 'xl', 'go', 'core', 'mini']);
const low = (s) => String(s ?? '').toLowerCase().replace(/ё/g, 'е');
const tokens = (s) => low(s).replace(/(\d)\s*(gb|гб|tb|тб|mm|мм)(?![a-zа-я])/g, (m, n, u) => `${n}${u === 'мм' ? 'mm' : u}`).split(/[^a-zа-я0-9]+/).filter(Boolean);
const STOP = new Set(['with', 'and', 'for', 'the', 'new', 'для', 'и', 'с', 'c', 'на', 'в', 'новый', 'новая', 'новые', 'оригинал', 'original', 'ростест', 'eac', 'гарантия']);
const colorMemo = new Map();
const isColor = (t) => { if (!colorMemo.has(t)) colorMemo.set(t, Boolean(parseSpecs({ title: t }).color)); return colorMemo.get(t); };
const brandKey = (s) => low(s).replace(/[^a-zа-я0-9]/g, '');
const isMem = (t) => /^\d+(gb|гб|tb|тб)$/.test(t) || /^(32|64|128|256|512|1024|2048)$/.test(t);
// Название без памяти и SIM («8/256 ГБ», «512 ГБ», «2 SIM», «eSIM»): это сверяется отдельно по характеристикам
const plainTitle = (t) => String(t || '').replace(/\d+\s*\/\s*\d+\s*(?:гб|gb|тб|tb)?/gi, ' ').replace(/\d+(?:[.,]\d)?\s*(?:гб|gb|тб|tb)(?![a-zа-я])/gi, ' ')
  .replace(/(?:\d\s*|dual\s*|nano\s*)?(?:e-?)?sim(?:\s*\+\s*e-?sim)?/gi, ' ');
// Слова, которые отличают модели между собой: варианты (Pro, Ultra…) и номера (17, s26, a56), но не память
const distinct = (t) => !isMem(t) && (VARIANT.has(t) || (/\d/.test(t) && t.length <= 8));

// Файл Авито -> { sheets: [{ name, head, cols }], listings: [...] }; null - не .xlsx; error - нет листов с объявлениями
function parseAvito(buf) {
  const names = xlsxSheetNames(buf);
  if (!names) return null;
  const listings = [];
  const sheets = [];
  names.forEach((name, si) => {
    if (/^спр-|^инструкция/i.test(name)) return;
    const t = readXlsx(buf, { sheet: si, maxRows: 50000, maxCols: 200 });
    if (!t) return;
    const hi = t.slice(0, 8).findIndex((r) => r.includes('Цена') && (r.includes('Уникальный идентификатор объявления') || r.includes('Название объявления')));
    if (hi < 0) return;
    const head = t[hi];
    const c = (title) => head.indexOf(title);
    const cols = { id: c('Уникальный идентификатор объявления'), no: c('Номер объявления на Авито'), title: c('Название объявления'), cat: c('Категория'), price: c('Цена'),
      brand: c('Производитель'), model: c('Модель'), mem: c('Встроенная память'), ram: c('Оперативная память'), sim: c('SIM-карты'), color: c('Цвет'), status: c('AvitoStatus'),
      kind: c('Вид товара') >= 0 ? c('Вид товара') : c('Тип телефона') };
    sheets.push({ name, head, cols });
    const get = (r, k) => (cols[k] >= 0 ? String(r[cols[k]] ?? '').trim() : '');
    for (let i = hi + 1; i < t.length; i++) {
      const r = t[i] || [];
      const id = get(r, 'id'); const title = get(r, 'title');
      if ((!id && !title) || HINT.test(id) || HINT.test(title)) continue;
      listings.push({ sheet: name, row: i + 1, ref: `${colName(cols.price)}${i + 1}`, id, no: get(r, 'no'), title, cat: [get(r, 'cat'), get(r, 'kind')].filter(Boolean).join(' / '),
        price: Number(String(get(r, 'price')).replace(/[\s ]/g, '').replace(',', '.')) || 0,
        brand: get(r, 'brand'), model: get(r, 'model'), mem: get(r, 'mem'), ram: get(r, 'ram'), sim: get(r, 'sim'), color: get(r, 'color'), status: get(r, 'status') });
    }
  });
  return { sheets, listings };
}

// Характеристики объявления тем же разбором, что и у товаров сайта
function listingSpecs(l) {
  const sim = /только\s*e-?sim/i.test(l.sim) ? 'eSIM' : l.sim;
  return parseSpecs({ title: [l.brand, l.model, l.title, l.mem, l.ram ? `${l.ram} ram` : '', sim, l.color].join(' , ') });
}

// Индекс товаров сайта по бренду
function indexSite(models) {
  const byBrand = new Map();
  const list = [];
  for (const m of models) {
    if (m.dept !== 'electronics' || !(m.price > 0)) continue;
    const x = { m, sp: m.specs || {}, tok: new Set(tokens(m.fullName || m.title)), bk: brandKey(m.brand) };
    list.push(x);
    if (!byBrand.has(x.bk)) byBrand.set(x.bk, []);
    byBrand.get(x.bk).push(x);
  }
  return { byBrand, list };
}

// Подходит ли товар сайта к объявлению; score - сколько характеристик совпало
function compare(l, ls, lt, x) {
  const sp = x.sp;
  let score = 0;
  for (const a of ATTRS) {
    if (ls[a] && sp[a]) { if (low(ls[a]) !== low(sp[a])) return null; score += a === 'line' ? 3 : 1; }
  }
  if (ls.family && sp.family && ls.family !== sp.family) return null;
  if (!(ls.line && sp.line)) {
    // Без линейки - по словам названия. Отличающие слова (номера моделей, Pro, Ultra, 45mm) должны совпасть в обе стороны,
    // остальные слова объявления (кроме бренда, цвета, памяти) - в основном найтись в названии на сайте
    const own = tokens(plainTitle([l.model, l.title].join(' '))).filter((t) => t !== x.bk && !STOP.has(t) && !isMem(t));
    const dl = own.filter(distinct);
    if (!dl.every((t) => x.tok.has(t))) return null;
    for (const t of x.tok) if (distinct(t) && !lt.has(t)) return null;
    const words = own.filter((t) => !distinct(t) && !isColor(t) && t.length > 1);
    const hit = words.filter((t) => x.tok.has(t)).length;
    if (dl.length + hit === 0 || (words.length && hit / words.length < 0.6)) return null;
    score += dl.length * 2 + hit;
  }
  return score;
}

function findSite(l, idx) {
  const ls = listingSpecs(l);
  const lt = new Set(tokens([l.brand, l.model, l.title, l.mem, l.ram].join(' ')));
  const bk = brandKey(l.brand);
  const pool = bk && idx.byBrand.has(bk) ? idx.byBrand.get(bk) : idx.list.filter((x) => x.bk && lt.has(x.bk));
  const found = [];
  for (const x of pool) {
    const s = compare(l, ls, lt, x);
    if (s !== null) found.push({ x, s });
  }
  if (!found.length) return { reason: 'нет на сайте' };
  found.sort((a, b) => Number(b.x.m.inStock) - Number(a.x.m.inStock) || b.s - a.s);
  const top = found.filter((f) => f.x.m.inStock === found[0].x.m.inStock && f.s === found[0].s);
  const prices = new Set(top.map((f) => Math.round(f.x.m.price)));
  if (prices.size > 1) return { reason: `на сайте несколько похожих товаров с разной ценой: ${top.slice(0, 3).map((f) => f.x.m.fullName || f.x.m.title).join('; ')}`, models: top.map((f) => f.x.m) };
  return { m: found[0].x.m, models: top.map((f) => f.x.m) };
}

const avitoPriceOf = (price, { pct = 0, round = 1 } = {}) => {
  const v = Number(price) * (1 + (Number(pct) || 0) / 100);
  const step = Number(round) > 0 ? Number(round) : 1;
  return Math.ceil(Math.round(v * 100) / 100 / step) * step;
};

// Сверка: { file, changed, same, missing, stats }
function reconcile(buf, models, { pct = 0, round = 1, base = '' } = {}) {
  const parsed = parseAvito(buf);
  if (!parsed) return { error: 'Нужен файл Excel (.xlsx) из автозагрузки Авито' };
  if (!parsed.listings.length) return { error: 'В файле нет объявлений: нужны листы с колонками «Название объявления» и «Цена», как в выгрузке автозагрузки Авито' };
  const idx = indexSite(models);
  const edits = new Map();
  const changed = []; const same = [];
  const used = new Set();
  for (const l of parsed.listings) {
    const r = findSite(l, idx);
    for (const m of r.models || []) used.add(m.key);
    if (!r.m) { same.push({ l, reason: r.reason }); continue; }
    if (!r.m.inStock) { same.push({ l, m: r.m, reason: 'на сайте нет в наличии' }); continue; }
    const price = avitoPriceOf(r.m.price, { pct, round });
    if (price === Math.round(l.price)) { same.push({ l, m: r.m, reason: 'цена уже как на сайте' }); continue; }
    if (!edits.has(l.sheet)) edits.set(l.sheet, new Map());
    edits.get(l.sheet).set(l.ref, price);
    changed.push({ l, m: r.m, price });
  }
  const missing = idx.list.filter((x) => x.m.inStock && !used.has(x.m.key)).map((x) => x.m)
    .sort((a, b) => String(a.type).localeCompare(String(b.type), 'ru') || String(a.brand).localeCompare(String(b.brand), 'ru') || String(a.fullName).localeCompare(String(b.fullName), 'ru'));
  const file = changed.length ? patchXlsx(buf, edits) : buf;
  const reasons = same.reduce((a, x) => { const k = x.reason.startsWith('на сайте несколько') ? 'на сайте несколько похожих товаров' : x.reason; a[k] = (a[k] || 0) + 1; return a; }, {});
  return { file, changed, same, missing, stats: { listings: parsed.listings.length, changed: changed.length, same: same.length, missing: missing.length, reasons }, base };
}

// Файлы отчёта
const link = (base, m) => (m && m.slug ? `${base}/p/${m.slug}` : '');
function changedXlsx(rep) {
  const rows = [['Лист Авито', 'Строка', 'Идентификатор объявления', 'Номер на Авито', 'Название на Авито', 'Старая цена, ₽', 'Новая цена, ₽', 'Разница, ₽', 'Товар на сайте', 'Цена на сайте, ₽', 'Ссылка на сайте', 'Статус на Авито']];
  for (const x of rep.changed) rows.push([x.l.sheet, x.l.row, x.l.id, x.l.no, x.l.title, x.l.price, x.price, x.price - Math.round(x.l.price), x.m.fullName || x.m.title, Math.round(x.m.price), link(rep.base, x.m), x.l.status]);
  return writeXlsx(rows, { sheet: 'Цены изменены', widths: [26, 8, 30, 14, 46, 12, 12, 11, 52, 12, 44, 12] });
}
function sameXlsx(rep) {
  const rows = [['Лист Авито', 'Строка', 'Идентификатор объявления', 'Номер на Авито', 'Название на Авито', 'Цена на Авито, ₽', 'Почему не тронуто', 'Товар на сайте', 'Цена на сайте, ₽', 'Ссылка на сайте', 'Статус на Авито']];
  for (const x of rep.same) rows.push([x.l.sheet, x.l.row, x.l.id, x.l.no, x.l.title, x.l.price, x.reason, x.m ? x.m.fullName || x.m.title : '', x.m ? Math.round(x.m.price) : '', link(rep.base, x.m), x.l.status]);
  return writeXlsx(rows, { sheet: 'Не тронуты', widths: [26, 8, 30, 14, 46, 12, 40, 52, 12, 44, 12] });
}
function missingXlsx(rep, { pct = 0, round = 1 } = {}) {
  const spec = SPEC_FACETS.filter((f) => f.field);
  const rows = [['Код товара', 'Категория', 'Бренд', 'Название', ...spec.map((f) => f.title), 'Цена на сайте, ₽', 'Цена для Авито, ₽', 'Ссылка на сайте', 'Фото']];
  for (const m of rep.missing) {
    const sp = m.specs || {};
    rows.push([m.key, m.type || '', m.brand || '', m.fullName || m.title, ...spec.map((f) => (sp[f.field] ? String(sp[f.field]) : '')), Math.round(m.price), avitoPriceOf(m.price, { pct, round }),
      link(rep.base, m), (m.photos || []).slice(0, 10).map((id) => `${rep.base}${photoUrl(id, 1280)}`).join('\n')]);
  }
  return writeXlsx(rows, { sheet: 'Нет на Авито', widths: [22, 18, 14, 52, ...spec.map(() => 13), 12, 12, 44, 50] });
}

module.exports = { parseAvito, listingSpecs, indexSite, findSite, reconcile, avitoPriceOf, changedXlsx, sameXlsx, missingXlsx };
