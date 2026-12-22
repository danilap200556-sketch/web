'use strict';
// Выгрузка электроники в Excel (админка «Электроника» → «Выгрузка для Авито»): позиции с сайта по категориям, брендам,
// источникам и наличию; в таблице - все характеристики (линейка, модель, память, ОЗУ, SIM, связь, чип, диагональ, корпус, цвет…),
// цена сайта и цена для Авито (с наценкой и округлением), ссылка на товар и фото.
const { SPEC_FACETS } = require('./specs');
const { photoUrl } = require('./shopviews');

const SPEC_COLS = SPEC_FACETS.filter((f) => f.field);
const sourceOf = (m) => (m.ext ? m.ext.source : m.own ? 'свои товары' : 'склад');
const low = (s) => String(s || '').toLowerCase();

// Фильтры из запроса: types, brands, sources - списки; stock: 'in' (в наличии) | 'all'; q - поиск по названию
function parseFilter(q = {}) {
  const list = (v) => [].concat(v || []).flatMap((x) => String(x).split('|')).map((x) => x.trim()).filter(Boolean).slice(0, 200);
  const pct = Number(String(q.pct ?? '').replace(',', '.'));
  const round = Number(q.round);
  return {
    types: list(q.type), brands: list(q.brand), sources: list(q.src),
    stock: q.stock === 'all' ? 'all' : 'in',
    q: String(q.q || '').trim().slice(0, 80),
    pct: Number.isFinite(pct) && pct >= -90 && pct <= 300 ? pct : 0,
    round: [1, 10, 50, 100, 500, 1000].includes(round) ? round : 10,
  };
}

function pick(models, f) {
  const words = low(f.q).split(/\s+/).filter(Boolean);
  const types = new Set(f.types.map(low)); const brands = new Set(f.brands.map(low)); const sources = new Set(f.sources);
  return models.filter((m) => m.dept === 'electronics' && m.price > 0
    && (f.stock === 'all' || m.inStock)
    && (!types.size || types.has(low(m.type)))
    && (!brands.size || brands.has(low(m.brand)))
    && (!sources.size || sources.has(sourceOf(m)))
    && (!words.length || words.every((w) => low(`${m.fullName || m.title} ${m.brand}`).includes(w))))
    .sort((a, b) => String(a.type).localeCompare(String(b.type), 'ru') || String(a.brand).localeCompare(String(b.brand), 'ru')
      || String((a.specs || {}).line || '').localeCompare(String((b.specs || {}).line || ''), 'ru') || String(a.fullName || a.title).localeCompare(String(b.fullName || b.title), 'ru'));
}

// Цена для Авито: цена сайта + наценка, округлённая вверх до шага
const avitoPrice = (price, f) => {
  const v = Number(price) * (1 + (f.pct || 0) / 100);
  const step = f.round || 1;
  return Math.max(0, Math.ceil(v / step) * step);
};

// Строки таблицы: заголовок + по строке на товар
function rows(models, f, { base = '' } = {}) {
  const head = ['Код товара', 'Категория', 'Бренд', 'Название', ...SPEC_COLS.map((c) => c.title), 'Цена на сайте, ₽', 'Старая цена, ₽', 'Скидка, %',
    `Цена для Авито, ₽${f.pct ? ` (+${f.pct}%)` : ''}`, 'В наличии', 'Ссылка на сайте', 'Фото', 'Описание', 'Источник'];
  const out = [head];
  for (const m of pick(models, f)) {
    const sp = m.specs || {};
    out.push([
      m.key, m.type || '', m.brand || '', m.fullName || m.title || '',
      ...SPEC_COLS.map((c) => (sp[c.field] == null ? '' : String(sp[c.field]))),
      Math.round(m.price), m.oldPrice > m.price ? Math.round(m.oldPrice) : '', m.oldPrice > m.price && m.discount ? m.discount : '',
      avitoPrice(m.price, f), m.inStock ? 'да' : 'нет',
      m.slug ? `${base}/p/${m.slug}` : '',
      (m.photos || []).slice(0, 10).map((id) => `${base}${photoUrl(id, 1280)}`).join('\n'),
      String(m.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 3000),
      sourceOf(m),
    ]);
  }
  return out;
}

// Сколько товаров в каждом значении фильтра (для галочек), с учётом наличия
function counts(models, f) {
  const base = models.filter((m) => m.dept === 'electronics' && m.price > 0 && (f.stock === 'all' || m.inStock));
  const tally = (fn) => [...base.reduce((a, m) => { const k = fn(m); if (k) a.set(k, (a.get(k) || 0) + 1); return a; }, new Map())].sort((a, b) => b[1] - a[1]);
  return { types: tally((m) => m.type), brands: tally((m) => m.brand), sources: tally(sourceOf) };
}

module.exports = { parseFilter, pick, rows, counts, avitoPrice, SPEC_COLS, sourceOf };
