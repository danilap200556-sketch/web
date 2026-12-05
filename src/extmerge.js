'use strict';
// Один товар у нескольких поставщиков электроники (BAZA, Sergeev и другие): на сайте он показывается один раз.
// Одинаковыми считаются товары разных поставщиков с той же моделью, памятью, цветом, SIM/eSIM, размером ремешка
// («Смартфон Apple iPhone 17 Pro 256 ГБ (Silver) (SIM+eSIM)» = «iPhone 17 Pro 256GB Silver Sim-eSim»).
// Из одинаковых показывается один - по правилу из админки (settings.electronics.pick):
//   max - поставщик с самой высокой ценой, min - с самой низкой, avg - средняя цена (карточка - поставщика с ценой ближе к средней).
// Выбираются только те, что в наличии; пропал товар у выбранного - на сайте сам остаётся следующий поставщик, у которого товар есть.
// Остальные копии скрыты (hideReason 'merged'), их ссылки и номера в корзинах ведут на показанный товар (catalog.js).

const { memo } = require('./util');

const RU = {
  черный: 'black', белый: 'white', белая: 'white', серый: 'gray', серебристый: 'silver', фиолетовый: 'purple', зеленый: 'green', бежевый: 'beige',
  красный: 'red', розовый: 'pink', голубой: 'blue', синий: 'blue', камуфляжный: 'camouflage', вулканический: 'volcanic', оранжевый: 'orange',
  желтый: 'yellow', лавандовый: 'lavender', золотой: 'gold', графитовый: 'graphite',
  // те же цвета в других родах и названия «фирменных» цветов, которые магазины пишут по-русски
  черная: 'black', черное: 'black', белое: 'white', серая: 'gray', серое: 'gray', серебристая: 'silver', серебряный: 'silver', фиолетовая: 'purple',
  зеленая: 'green', бежевая: 'beige', красная: 'red', розовая: 'pink', голубая: 'blue', синяя: 'blue', оранжевая: 'orange', желтая: 'yellow',
  золотая: 'gold', золотистый: 'gold', золото: 'gold', розовое: 'rose', графит: 'graphite', графитовая: 'graphite', лавандовая: 'lavender',
  шампань: 'champagne', фуксия: 'fuchsia', бордо: 'burgundy', бордовый: 'burgundy', бордовая: 'burgundy', ультрамарин: 'ultramarine',
  натуральный: 'natural', песочный: 'sand', песок: 'sand', барби: 'barbie', тиффани: 'tiffany', лимон: 'lemon', лимонный: 'lemon',
  черного: 'black', белого: 'white', серого: 'gray', серебристого: 'silver', золотого: 'gold', синего: 'blue', зеленого: 'green', розового: 'pink',
  темно: 'dark', темный: 'dark', темная: 'dark', светло: 'light', светлый: 'light', светлая: 'light',
  салатовый: 'salad', альпийский: 'alpine', тихоокеанский: 'pacific', небесно: 'sky', мятный: 'mint', коричневый: 'brown', бирюзовый: 'teal',
  дисководом: 'disk', дисковод: 'disk', disc: 'disk', геймпад: 'controller', grey: 'gray', standart: 'standard', chrome: 'chroma', мм: 'mm',
};
const COLORS = new Set(`black white gray silver purple violet green beige red pink blue camouflage volcanic orange yellow lavender cream brown gold rose teal mint
  navy midnight starlight sage sky mist burgundy glacier ultramarine desert graphite cobalt lilac icyblue charcoal olive lightgrey pistachio blueberry coral
  emerald obsidian sandstone fog indigo pearl sterling bronze jet frost hibiscus canyon shadow fuchsia nickel copper prussian topaz patina amber plum
  strawberry blush vinca apricot onyx anthrazit brass lime citrus
  jetblack silverblue whitesilver jadegreen pinkgold icyblue champagne natural sand barbie tiffany lemon salad alpine pacific dark light`.split(/\s+/).filter(Boolean));
// Слова, которые отличают разные товары одной линейки: Pro, Max, Ultra, eSIM, Cellular, Lite...
const MODIFIERS = new Set(`pro max plus ultra mini air fe lite edge se oled slim digital classic anc cellular esim simesim nano disk portal creator vlog
  adventure duo стрит миди лайт макс мини дуо дропс про часами
  левый правый oem предактив`.split(/\s+/).filter(Boolean));
const STOP = new Set(`apple sony playstation samsung google valve wireless with для с c и the русские субтитры русская версия английская edition aluminum case
  смартфон телефон планшет ноутбук моноблок компьютер умная колонка умные часы беспроводные наушники игровая приставка портативная консоль экшн камера
  очки виртуальной реальности система`.split(/\s+/).filter(Boolean));
const ACCESSORY = new Set('защитное защитные стекло стекла чехол аквабокс кабель обложка держатель креплений комплект пленка переходник адаптер евровилка карта док ремешок кейс футляр'.split(' '));
const SIZES = new Set(['s', 'm', 'l', 'sm', 'ml']);

// Слова названия в общем виде: цвета по-английски, память числом (256 ГБ = 256GB = 256, 1 ТБ = 1024), «S11» = «Series 11»
function tokens(title, { ru = true } = {}) {
  let t = String(title || '')
    .replace(/\((?=[^)]*\d)[A-Z0-9][A-Z0-9\-/ ]{2,}\)/g, ' ')   // коды модели в скобках: (MHWP4), (SM-A576B/DS), (L55MB-APRU)
    .toLowerCase().replace(/[⁠​­]/g, '').replace(/ё/g, 'е');
  t = t.replace(/\(?\d+-я ревизия\)?/g, ' ')
    .replace(/(?:электронная\s+)?sim-?карт[аыу]?/g, ' ')                   // «eSIM (электронная SIM-карта)» - это не карта памяти
    .replace(/\be[\s-]+sim\b/g, 'esim')                                   // «e SIM» = eSIM
    .replace(/(?:nano[\s-]*)?sim\s*[+-]\s*esim/g, ' simesim ').replace(/esim\s+only/g, ' esim ')
    .replace(/угольно[\s-]*черн\S*/g, ' jetblack ').replace(/\b(jet|silver|white|jade|pink|icy)\s+(black|blue|silver|green|gold)\b/g, '$1$2')
    .replace(/\b(\d{1,2})\/1(?![\d.,])(?!\s*(?:tb|тб))/g, '$1 1 тб')       // «12/1» у Samsung - 12 ГБ + 1 ТБ
    .replace(/\bs\/m\b/g, ' sm ').replace(/\bm\/l\b/g, ' ml ')
    .replace(/obsidian\s+black/g, 'obsidian').replace(/\bmajor v\b/g, 'major 5').replace(/\bgta v\b/g, 'gta 5')
    .replace(/([a-z0-9])\+/g, '$1 plus ').replace(/wi-?fi/g, ' wifi ')
    .replace(/(\d)\s+(tx|rx)\b/g, '$1$2')
    .replace(/\b(watch|fold|flip|ultra|hero|vr)(\d+)\b/g, '$1 $2')
    .replace(/\bs(1[0-2])\b/g, 'series $1').replace(/\bse\s?(\d)\b/g, 'se $1').replace(/\b(\d)p\b/g, '$1 pro')
    .replace(/(\d+)\s*(?:gb|гб)(?![a-zа-я])/g, ' $1 ')
    .replace(/(\d+)\s*(?:tb|тб)(?![a-zа-я])/g, (x, n) => ` ${Number(n) * 1024} `)
    .replace(/(\d+)\s*(?:mm|мм)(?![a-zа-я])/g, ' $1mm ');
  return (t.match(/[\p{L}\p{N}]+/gu) || []).map((w) => (ru || /^[a-z]/.test(w) ? RU[w] || w : w)).filter((w) => !STOP.has(w));
}

// Подпись товара для сравнения: block - модель/память/вариант (у одинаковых товаров совпадает), colors, rest - остальные слова
// Цвет: если в названии есть английское название цвета, берём его («бело-серебристый титан (Titanium Whitesilver)» - whitesilver, а не silver),
// иначе - русское. Незнакомое слово одно в скобках («AirPods Pro 3 (Тиффани)») - тоже цвет (custom): склеиваем, только если оно есть в обоих названиях.
const NOT_COLOR = new Set(`snapdragon exynos global oem esim simesim ростест рст eac new новый новая оригинал original официальный dualsense
  русский русская англ международная европейская китайская cn eu us uk jp hk ru`.split(/\s+/).filter(Boolean));
// Слова при цвете («Глубокий синий» = «Насыщенный синий» = «Deep Blue»): сам цвет сравнивается отдельно, эти слова не мешают склейке
const SHADE = new Set('цвет deep cosmic космический глубокий насыщенный titanium титан титановый space космос'.split(' '));
function signature(title) {
  const tok = tokens(title);
  const crit = [...new Set(tok.filter((w) => /\d/.test(w) || MODIFIERS.has(w) || SIZES.has(w)))].sort();
  const latin = tokens(title, { ru: false }).filter((w) => COLORS.has(w));
  const colors = [...new Set(latin.length ? latin : tok.filter((w) => COLORS.has(w)))].sort();
  const custom = new Set();
  for (const [, inner] of String(title || '').toLowerCase().replace(/ё/g, 'е').matchAll(/\(([^()]*)\)/g)) {
    const w = inner.trim();
    if (!/^\p{L}{3,}$/u.test(w)) continue;
    const m = RU[w] || w;
    if (!COLORS.has(m) && !NOT_COLOR.has(m) && !STOP.has(m) && !MODIFIERS.has(m) && !SIZES.has(m)) custom.add(m);
  }
  const rest = new Set(tok.filter((w) => !crit.includes(w) && !COLORS.has(w) && !SHADE.has(w)));
  return { block: crit.join(' '), colors: colors.join(' '), custom, rest, acc: tok.some((w) => ACCESSORY.has(w)) };
}

// Один ли это товар (подписи из одной группы block): тот же цвет, оба аксессуары или оба нет, а слова названия в основном общие
function same(a, b) {
  if (a.colors !== b.colors || a.acc !== b.acc) return false;
  for (const w of a.custom || []) if (!b.rest.has(w)) return false;
  for (const w of b.custom || []) if (!a.rest.has(w)) return false;
  if (!a.rest.size || !b.rest.size) return a.rest.size === b.rest.size;
  let common = 0;
  for (const w of a.rest) if (b.rest.has(w)) common++;
  return common / Math.min(a.rest.size, b.rest.size) >= 0.5;
}

const signatureMemo = memo(signature);   // подпись не меняется, пока не изменилось название: при пересборке каталога не считаем заново

const PICKS = { max: 'дороже', min: 'дешевле', avg: 'средняя цена' };
const round10 = (x) => Math.round(x / 10) * 10;

// models: товары поставщиков (m.ext), видимые. Возвращает группы одинаковых товаров [{ shown, members }] (только группы из 2+ поставщиков),
// у скрытых копий ставит hideReason = 'merged' и mergedInto; у показанного - mergedFrom (все предложения поставщиков).
function mergeExt(models, { pick = 'max' } = {}) {
  const blocks = new Map();
  for (const m of models) {
    if (!m.ext || m.hidden) continue;
    const s = signatureMemo(m.fullName || m.title);
    if (!s.block) continue;   // без модели, памяти и т.п. сравнивать ненадёжно
    const key = s.block;
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push({ m, s });
  }
  const groups = [];
  for (const list of blocks.values()) {
    if (list.length < 2) continue;
    const clusters = [];
    for (const x of list) {
      // в одну группу - по одному товару от поставщика: два разных товара одного магазина не склеиваем
      const c = clusters.find((g) => !g.some((y) => y.m.ext.source === x.m.ext.source) && g.every((y) => same(x.s, y.s)));
      if (c) c.push(x); else clusters.push([x]);
    }
    for (const c of clusters) if (c.length > 1) groups.push(c.map((x) => x.m));
  }
  const out = [];
  for (const members of groups) {
    const live = members.filter((m) => m.inStock);
    const pool = live.length ? live : members;
    const avg = pool.reduce((a, m) => a + m.price, 0) / pool.length;
    const by = pick === 'min' ? (a, b) => a.price - b.price
      : pick === 'avg' ? (a, b) => Math.abs(a.price - avg) - Math.abs(b.price - avg) || b.price - a.price
        : (a, b) => b.price - a.price;
    const shown = [...pool].sort((a, b) => by(a, b) || a.ext.id - b.ext.id)[0];
    shown.mergedFrom = members.map((m) => ({ key: m.key, source: m.ext.source, price: m.price, inStock: m.inStock, title: m.title, url: m.ext.url }));
    if (pick === 'avg' && pool.length > 1) {
      const p = round10(avg);
      shown.price = p; shown.priceMax = p; shown.oldPrice = 0; shown.discount = 0;
      for (const s of shown.sizes) s.price = p;
    }
    for (const m of members) if (m !== shown) { m.hideReason = 'merged'; m.hidden = true; m.mergedInto = shown.key; }
    out.push({ shown, members });
  }
  return out;
}

module.exports = { mergeExt, signature, signatureOf: signatureMemo, tokens, same, PICKS, RU, COLORS, SHADE };
