'use strict';
// Подборки на главной: ленты товаров по популярным линейкам обуви («New Balance 530», «Nike Air Force 1»), одежде («Худи», «Stone Island»)
// и электронике («iPhone 17 Pro», «Galaxy S26 Ultra»). Собираются сами из того, что сейчас в наличии с фото:
// чем больше моделей в линейке, тем выше подборка. Ленты чередуются (обувь, обувь, электроника, одежда...), чтобы при пролистывании было разнообразно.
const { DEPARTMENTS } = require('./model');

const q = (pairs) => pairs.filter(([, v]) => v !== '' && v != null).map(([k, v]) => `${k}=${encodeURIComponent(v)}`).join('&');
// Тип одежды во множественном числе для заголовка подборки: «Куртка» -> «Куртки»
const PLURAL_TYPE = { Футболка: 'Футболки', Куртка: 'Куртки', Свитшот: 'Свитшоты', Толстовка: 'Толстовки', Кепка: 'Кепки', Шапка: 'Шапки', Рубашка: 'Рубашки',
  Жилет: 'Жилеты', Жилетка: 'Жилетки', Пуховик: 'Пуховики', Лонгслив: 'Лонгсливы', Костюм: 'Костюмы', Ветровка: 'Ветровки', Свитер: 'Свитеры', Кофта: 'Кофты',
  Сумка: 'Сумки', Рюкзак: 'Рюкзаки', Панама: 'Панамы', Носки: 'Носки', Штаны: 'Штаны', Брюки: 'Брюки', Шорты: 'Шорты', Джинсы: 'Джинсы', Худи: 'Худи' };
const hasWord = (title, word) => String(title).toLowerCase().includes(String(word).toLowerCase());

// Порядок внутри ленты: закреплённые, потом новые; одна модель - один раз
function pickItems(list, n) {
  return list.slice().sort((a, b) => Number(b.featured) - Number(a.featured) || (b.createdAt || 0) - (a.createdAt || 0) || b.qty - a.qty).slice(0, n);
}

function groups(list, keyOf) {
  const map = new Map();
  for (const m of list) {
    const k = keyOf(m);
    if (!k) continue;
    if (!map.has(k)) map.set(k, []);
    map.get(k).push(m);
  }
  return [...map].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'ru'));
}

// models - видимые модели каталога. Возвращает до max подборок [{ key, kind, title, sub, href, items }]
function buildCollections(models, { max = 20, perRail = 12, minShoes = 6, minClothes = 6, minElec = 4 } = {}) {
  const live = models.filter((m) => m.inStock && m.cover && !m.hidden);
  const shoes = live.filter((m) => m.dept === 'shoes');
  const clothes = live.filter((m) => m.dept === 'clothes');
  const elec = live.filter((m) => m.dept === 'electronics');

  // Обувь: линейки («New Balance|530»)
  const shoeRails = groups(shoes, (m) => m.lineKey).filter(([, l]) => l.length >= minShoes).map(([key, l]) => {
    const [brand, line] = key.split('|');
    return { key: `line:${key}`, kind: 'shoes', title: hasWord(line, brand) ? line : `${brand} ${line}`, sub: `${l.length} ${plural(l.length)} в наличии`,
      href: `/catalog?${q([['dept', DEPARTMENTS.shoes.slug], ['brand', brand], ['line', key]])}`, items: pickItems(l, perRail) };
  });
  // Одежда: по типу (худи, футболки, куртки) и по брендам
  const clothesRails = [
    ...groups(clothes, (m) => m.type).filter(([, l]) => l.length >= minClothes).slice(0, 5).map(([type, l]) => ({
      key: `ctype:${type}`, kind: 'clothes', title: PLURAL_TYPE[type] || type, sub: `${l.length} ${plural(l.length)} в наличии`,
      href: `/catalog?${q([['dept', DEPARTMENTS.clothes.slug], ['type', type]])}`, items: pickItems(l, perRail) })),
    ...groups(clothes, (m) => m.brand).filter(([, l]) => l.length >= minClothes).slice(0, 3).map(([brand, l]) => ({
      key: `cbrand:${brand}`, kind: 'clothes', title: `${brand}: одежда`, sub: `${l.length} ${plural(l.length)} в наличии`,
      href: `/catalog?${q([['dept', DEPARTMENTS.clothes.slug], ['brand', brand]])}`, items: pickItems(l, perRail) })),
  ];
  // Электроника: модели линеек («iPhone 17 Pro», «Galaxy S26 Ultra», «AirPods Pro 3»), без аксессуаров
  const elecRails = groups(elec.filter((m) => m.type !== 'Аксессуары' && m.specs && m.specs.family), (m) => `${m.specs.family}|${m.specs.line || ''}`)
    .filter(([, l]) => l.length >= minElec).map(([key, l]) => {
      const [fam, line] = key.split('|');
      return { key: `elec:${key}`, kind: 'electronics', title: line || fam, sub: `${l.length} ${plural(l.length, 'вариант', 'варианта', 'вариантов')} в наличии`,
        href: `/catalog?${q([['dept', DEPARTMENTS.electronics.slug], ['fam', fam], ['model', line]])}`, items: pickItems(l, perRail) };
    });

  // Чередуем: обувь, обувь, электроника, одежда, ... (чего не хватает - добираем из остальных)
  const queues = { shoes: shoeRails, electronics: elecRails, clothes: clothesRails };
  const pattern = ['shoes', 'shoes', 'electronics', 'clothes'];
  const out = [];
  const seen = new Set();
  let i = 0;
  while (out.length < max && Object.values(queues).some((x) => x.length)) {
    let kind = pattern[i++ % pattern.length];
    if (!queues[kind].length) kind = Object.keys(queues).find((k) => queues[k].length);
    const r = queues[kind].shift();
    if (seen.has(r.key) || r.items.length < 3) continue;
    seen.add(r.key);
    out.push(r);
  }
  return out;
}

function plural(n, one = 'модель', few = 'модели', many = 'моделей') {
  const a = n % 10; const b = n % 100;
  return a === 1 && b !== 11 ? one : a >= 2 && a <= 4 && (b < 10 || b >= 20) ? few : many;
}

module.exports = { buildCollections };
