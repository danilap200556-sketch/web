'use strict';
// Страницы для поисковиков по обуви, одежде и аксессуарам: линейка («Nike Dunk Low» - /obuv/nike-dunk-low), бренд («Обувь Nike» - /obuv/nike)
// и тип («Кроссовки» - /obuv/krossovki). Как у электроники (src/seo.js): строятся из каталога сами, пересобираются вместе с ним.
// Люди ищут «nike dunk low купить», «new balance 530 цена» - на такие запросы и нужна отдельная страница со своим заголовком.
const { DEPARTMENTS, sizeOrder } = require('./model');
const { parseEu } = require('./sizecharts');

const DEPTS = ['shoes', 'clothes', 'accessories'];
const MIN = { line: 2, brand: 2, type: 3 };
const hasWord = (title, w) => String(title).toLowerCase().includes(String(w).toLowerCase());

function buildFashion(models) {
  const { latinSlug } = require('./seo');   // здесь, а не наверху: seo.js сам подключает этот файл
  const groups = new Map();
  const put = (key, init, m) => { let g = groups.get(key); if (!g) { g = { ...init, models: [] }; groups.set(key, g); } g.models.push(m); };
  for (const m of models) {
    if (!DEPTS.includes(m.dept) || m.hidden) continue;
    const d = m.dept;
    if (m.type) put(`type:${d}:${m.type}`, { kind: 'type', dept: d, name: m.type, type: m.type }, m);
    if (m.brand) put(`brand:${d}:${m.brand}`, { kind: 'brand', dept: d, name: m.brand, brand: m.brand }, m);
    if (m.brand && m.lineKey) {
      const line = m.lineKey.split('|')[1];
      put(`line:${d}:${m.lineKey}`, { kind: 'line', dept: d, name: hasWord(line, m.brand) ? line : `${m.brand} ${line}`, brand: m.brand, lineKey: m.lineKey }, m);
    }
  }
  const bySlug = new Map();   // «/obuv/nike-dunk-low» -> страница
  const byKey = new Map();
  // сначала линейки и бренды: их адреса важнее (по ним ищут), тип при совпадении адреса получает приставку
  const order = [...groups.entries()].sort((a, b) => ({ line: 0, brand: 1, type: 2 }[a[1].kind] - { line: 0, brand: 1, type: 2 }[b[1].kind]) || b[1].models.length - a[1].models.length);
  for (const [key, g] of order) {
    if (g.models.length < MIN[g.kind]) continue;
    const base = `/${DEPARTMENTS[g.dept].slug}/`;
    let slug = latinSlug(g.kind === 'type' ? g.name : g.name);
    if (!slug) continue;
    if (bySlug.has(base + slug)) slug = `${slug}-${g.kind}`;
    if (bySlug.has(base + slug)) continue;
    g.url = base + slug;
    bySlug.set(g.url, g);
    byKey.set(key, g);
  }
  return {
    bySlug, byKey,
    brand: (d, b) => byKey.get(`brand:${d}:${b}`) || null,
    type: (d, t) => byKey.get(`type:${d}:${t}`) || null,
    line: (d, k) => byKey.get(`line:${d}:${k}`) || null,
    // Цепочка для карточки товара: бренд -> линейка (или тип, если страницы бренда нет)
    chain(m) {
      if (!DEPTS.includes(m.dept)) return [];
      const b = m.brand ? this.brand(m.dept, m.brand) : null;
      const l = m.lineKey ? this.line(m.dept, m.lineKey) : null;
      const t = m.type ? this.type(m.dept, m.type) : null;
      return [b || t, l].filter(Boolean);
    },
  };
}

// Сводка страницы: наличие, размеры в наличии, цены
function summarizeFashion(models) {
  const live = models.filter((m) => m.inStock);
  const pool = live.length ? live : models;
  const prices = pool.map((m) => m.price).filter(Boolean);
  const sizes = new Map();
  for (const m of live) for (const s of m.sizes) if (s.qty > 0 && s.size && !s.preorder) sizes.set(s.size, s.label || s.size);
  const list = [...sizes.keys()].sort((a, b) => sizeOrder(a) - sizeOrder(b));
  const eu = list.map(parseEu).filter(Number.isFinite);
  const range = eu.length >= 2 && eu.length === list.length ? `${Math.min(...eu)}–${Math.max(...eu)} EU` : '';
  const cheapest = pool.filter((m) => m.price).sort((a, b) => a.price - b.price)[0] || null;
  return { total: models.length, inStock: live.length, min: prices.length ? Math.min(...prices) : 0, max: prices.length ? Math.max(...prices) : 0, sizes: list, range, cheapest,
    brands: [...new Set(models.map((m) => m.brand).filter(Boolean))] };
}

module.exports = { buildFashion, summarizeFashion };
