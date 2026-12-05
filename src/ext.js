'use strict';
// Товары партнёров (раздел «Электроника»: Sergeev Electronics и bazaplay.ru) как модели витрины. Лежат в webshop.ext_products,
// в каталоге выглядят как обычные модели с одним «размером»: так работают поиск, фильтры, корзина и заказ.
//
// Сквозные номера: у товара склада product_id - обычный номер (меньше EXT_BASE), у товара партнёра номер = EXT_BASE + id строки.
// Фото партнёра - отрицательные номера -(id * 10 + номер фото): так их отличают все места, где есть номер фото.
const { slugify, memo } = require('./util');

const EXT_BASE = 1_000_000_000;
const EXT_STOCK = 5; // сколько штук можно положить в корзину: у партнёра известно только «есть» или «нет»

// Свои товары (добавлены вручную в админке) начинаются с OWN_BASE: и номер размера, и номер фото = OWN_BASE + номер строки.
// Всё влезает в целое число базы (до 2,1 млрд): партнёрам остаётся полмиллиарда строк, своим - больше полумиллиарда.
const OWN_BASE = 1_500_000_000;
// Свои фото моделей склада и партнёров (webshop.model_photos, раздел «Все товары»): номер фото = SITE_PHOTO_BASE + id строки.
// Это только номера фото (в корзину и заказ они не попадают как товар), до предела целого числа базы остаётся 147 млн.
const SITE_PHOTO_BASE = 2_000_000_000;
// Размеры «под заказ» (обувь, которой нет в наличии): номер размера в корзине и заказе = PRE_BASE + id строки webshop.preorder_sizes.
// Это номера товаров, а не фото, поэтому совпадение диапазона с SITE_PHOTO_BASE не мешает. Со склада такие пары не списываются.
const PRE_BASE = 2_000_000_000;
const extPid = (id) => EXT_BASE + id;
const isExtPid = (pid) => Number(pid) >= EXT_BASE && Number(pid) < OWN_BASE;
const isOwnPid = (pid) => Number(pid) >= OWN_BASE && Number(pid) < PRE_BASE;
const isPrePid = (pid) => Number(pid) >= PRE_BASE;
const extPhoto = (id, i) => -(id * 10 + i);
const parseExtPhoto = (photoId) => { const n = -Number(photoId); return { id: Math.floor(n / 10), idx: n % 10 }; };

// Бренд: по названию (в том числе по названию линейки), затем по разделу партнёра
const BRANDS = ['Apple', 'Samsung', 'Dyson', 'Xiaomi', 'DJI', 'Garmin', 'GoPro', 'JBL', 'Realme', 'Sony', 'Marshall', 'Bose', 'Huawei', 'Honor',
  'Nothing', 'Google', 'Asus', 'Lenovo', 'Insta360', 'Anker', 'Beats', 'Oppo', 'Vivo', 'OnePlus', 'Sonos', 'Nintendo', 'Microsoft', 'Canon',
  'Nikon', 'Fujifilm', 'Harman Kardon', 'Bang & Olufsen', 'Meta', 'Oura', 'Steam', 'Valve', 'Logitech', 'Razer', 'HyperX', 'Tecno', 'Infinix', 'Poco'];
const ALIASES = [[/\b(iphone|ipad|macbook|imac|airpods|airtag|apple watch|magsafe|homepod|vision pro|mac mini|mac studio)\b/i, 'Apple'],
  [/\b(galaxy|odyssey)\b/i, 'Samsung'], [/\b(redmi|poco|mi band|xiaomi)\b/i, 'Xiaomi'], [/\b(osmo|mavic|mini 4|mini 5|avata|dji)\b/i, 'DJI'],
  [/\b(supersonic|airwrap|airstrait|corrale|purifier|v8|v10|v11|v12|v15|gen5)\b/i, 'Dyson'], [/\b(hero\d*|max \d)\b/i, 'GoPro'],
  [/(dualsense|playstation|\bps5\b|\bps4\b)/i, 'Sony'], [/\bxbox\b/i, 'Microsoft'], [/(?:nintendo|\bns2\b|switch\s*2)/i, 'Nintendo'], [/яндекс/i, 'Яндекс'],
  [/(oculus|\bquest\s*\d)/i, 'Meta'], [/\bwhoop\b/i, 'WHOOP'], [/\bplaud\b/i, 'Plaud'], [/\binstax\b/i, 'Fujifilm'], [/\bremax\b/i, 'Remax'], [/\bbenks\b/i, 'Benks']];
const SECTION_BRAND = { 'tekhnika-apple': 'Apple', 'tekhnika-samsung': 'Samsung', 'tekhnika-dyson': 'Dyson', 'tekhnika-xiaomi': 'Xiaomi', 'tekhnika-dji': 'DJI', garmin: 'Garmin', 'tekhnika-gopro': 'GoPro' };

function detectBrand(title, section = '') {
  const t = String(title || '');
  for (const b of BRANDS) if (new RegExp(`(^|[^\\p{L}\\p{N}])${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^\\p{L}\\p{N}])`, 'iu').test(t)) return b === 'Poco' ? 'Xiaomi' : b;
  for (const [re, b] of ALIASES) if (re.test(t)) return b;
  return SECTION_BRAND[section] || '';
}

// Тип для фильтра «Тип»: по ключевым словам названия
// Порядок проверки важен: игры и геймпады раньше приставок («Геймпад Xbox» - геймпад), смартфоны по линейкам без слова «смартфон»
const TYPES = [
  ['VR-очки', /(\bvr\b|vr-|виртуальн|quest\b|vision pro|oculus)/i],
  ['Игры', /(\((?:ps[45]|nintendo switch[^)]*|xbox[^)]*)[,)]|^(?:диск|картридж)\s+(?:ps|ns|nintendo|xbox)|^(?:видео)?игр[аы]\s+(?!(?:приставк|консол))|субтитр|русская версия|английская версия|на русском языке|аккаунт ea|ps plus|game pass)/i],
  ['Геймпады и рули', /(^(?:геймпад|джойстик|руль)|dualsense|(?<![a-z])controller(?![a-z])|logitech g\s?\d{2,3}|driving force)/i],
  ['Смартфоны', /(смартфон|телефон|iphone|galaxy\s*(?:[asm]\d|z\s*f)|pixel\s*\d|oneplus\s*\d|xiaomi\s*\d|redmi(?!\s*(?:pad|buds|watch|band))|(?<![a-z])poco(?![a-z])|honor\s*\d|nothing phone)/i], ['Планшеты', /(планшет|ipad|tab\b|(?:redmi|xiaomi|honor|huawei)\s*pad)/i], ['Компьютеры и ноутбуки', /(ноутбук|macbook|компьютер|моноблок|imac|mac mini|mac studio)/i],
  ['Часы и браслеты', /(часы|браслет|watch|band\b|fitbit|whoop|(?<![a-z])oura(?![a-z])|smart ring|умное кольцо)/i], ['Наушники', /(наушник|airpods|гарнитур|buds|pulse explore)/i], ['Колонки и звук', /(колонк|акустик|саундбар|homepod|микрофон)/i],
  ['Камеры и дроны', /(камер|дрон|квадрокоптер|osmo|gopro|hero|стабилизатор|insta360|instax|фотоаппарат|powershot)/i], ['Техника для дома', /(пылесос|фен|стайлер|выпрямител|очистител|увлажнител|робот|мультистайлер|завивк)/i],
  ['Телевизоры и мониторы', /(телевизор|монитор|проектор)/i], ['Игровые приставки', /(playstation|xbox|nintendo|приставк|steam deck|джойстик|геймпад)/i],
  ['Аксессуары', /(аксессуар|кабель|адаптер|зарядк|чехол|стилус|pencil|клавиатур|мышь|метка|airtag|держател|штатив|пленк|стекло|переходник|блок питания|ремешок|powerbank|павербанк|аккумулятор)/i],
];
// Порядок категорий для покупателя (кнопки в каталоге, прайс в Telegram) и значки к ним
const TYPE_NAMES = ['Смартфоны', 'Планшеты', 'Компьютеры и ноутбуки', 'Часы и браслеты', 'Наушники', 'Колонки и звук', 'Игровые приставки', 'Геймпады и рули', 'Игры',
  'VR-очки', 'Камеры и дроны', 'Телевизоры и мониторы', 'Техника для дома', 'Аксессуары', 'Другая электроника'];
const TYPE_ICON = {
  Смартфоны: '📱', Планшеты: '📲', 'Компьютеры и ноутбуки': '💻', 'Часы и браслеты': '⌚', Наушники: '🎧', 'Колонки и звук': '🔊', 'Игровые приставки': '🕹️',
  'Геймпады и рули': '🎮', Игры: '💿', 'VR-очки': '🥽', 'Камеры и дроны': '📷', 'Телевизоры и мониторы': '🖥️', 'Техника для дома': '🏠', Аксессуары: '🔌', 'Другая электроника': '📦',
};
const typeRank = (t) => { const i = TYPE_NAMES.indexOf(t); return i < 0 ? TYPE_NAMES.length : i; };
const typeOfTitle = (title) => { for (const [t, re] of TYPES) if (re.test(title)) return t; return 'Другая электроника'; };
// Тип товара: по названию; если название ничего не говорит («Series 12 46mm»), по разделу сайта (идём от самого вложенного)
// Аксессуар определяется раньше типа по ключевым словам: «Чехол для iPhone 16» - это чехол, а не смартфон.
const ACCESSORY_NOUN = /^(?:\S+\s+)?(?:keyboard|чех[ол]|ремеш|защитн|стекл|пл[её]нк|кабел|держател|подставк|клавиатур|зар[яю]дн|адаптер|переходник|бампер|накладк|кейс|футляр|наклейк|брелок|стилус|док-станц|сетев|автомобильн|евровилк|аквабокс|комплект креплен|карта памяти|картридж\S*\s+instax|сзу\b|кожан|кевлар|пластиков|прозрачн|глянцев)/i;
// Разделы поставщика, записанные латиницей (берутся из адреса страницы)
const SECTION_TRANSLIT = [['Компьютеры и ноутбуки', /kompyuter|noutbuk|rabochie_stantsii/i], ['Смартфоны', /smartfon|telefon/i], ['Планшеты', /planshet/i],
  ['Часы и браслеты', /chasy|treker|braslet/i], ['Наушники', /naushnik/i], ['Колонки и звук', /kolonk|stantsi|akustik/i], ['Игры', /igry/i],
  ['Игровые приставки', /pristavk|konsol/i], ['Телевизоры и мониторы', /televizor|monitor/i], ['Камеры и дроны', /kamer|kvadrokopter/i], ['VR-очки', /(^|_)vr/i]];
// Название начинается с вида техники («Игровая приставка Sony PlayStation Portal») - это сама техника, даже если поставщик положил её к аксессуарам
const DEVICE_NOUN = /^(?:\S+\s+)?(?:игров\S*\s+(?:приставк|консол)|портативн\S*\s+(?:игров|консол)|смартфон|телефон|планшет|ноутбук|наушник|умн\S*\s+(?:часы|колонк)|очки|телевизор|монитор|геймпад|джойстик|игровой руль)/i;
const typeOfRow = (title, section = '') => {
  const last = String(section).split('>').pop() || '';
  const name = String(title).trim();
  if (ACCESSORY_NOUN.test(name)) return 'Аксессуары';
  if (DEVICE_NOUN.test(name)) { const d = typeOfTitle(name); if (d !== 'Другая электроника') return d; }
  // Игра по названию («Astro Bot (PS5)») - игра, даже если магазин держит диски в разделе «Аксессуары и услуги»
  if (/аксессуар|aksessuar/i.test(last)) return typeOfTitle(name) === 'Игры' ? 'Игры' : 'Аксессуары';
  const t = typeOfTitle(title);
  if (t !== 'Другая электроника') return t;
  for (const part of String(section).split('>').reverse()) {
    const x = typeOfTitle(part);
    if (x !== 'Другая электроника') return x;
    for (const [tt, re] of SECTION_TRANSLIT) if (re.test(part)) return tt;   // раздел из адреса латиницей: kompyutery/igrovye_kompyutery
  }
  return t;
};

// То же с запоминанием по «название\nраздел»: каталог пересобирается часто, а разбор названий - самая долгая часть сборки
const typeOfRowMemo = memo((k) => { const i = k.indexOf('\n'); return typeOfRow(k.slice(0, i), k.slice(i + 1)); });
const brandOfRow = memo((k) => { const i = k.indexOf('\n'); const t = k.slice(0, i); const sec = k.slice(i + 1); return detectBrand(t, sec) || detectBrand(sec); });

// Наценка в процентах, округление вверх до 10 ₽. Считаем в «сотых рубля» с округлением, чтобы 100 000 ₽ + 10% не давали 110 010 из-за дробной ошибки.
const markup = (price, pct) => {
  if (!(pct > 0)) return Math.round(Number(price));
  const x = Math.round(Number(price) * (100 + Number(pct)) * 100) / 100;   // цена в рублях, умноженная на 100
  return Math.ceil(x / 1000 - 1e-9) * 10;
};

const has = (v) => v !== null && v !== undefined && v !== '';
// Цена на сайте: ручная цена главнее всего; иначе закупка (вручную или цена партнёра) плюс наценка товара (иначе общая).
// Поля buy_price, markup_pct, manual_price приходят из webshop.ext_prices (строки или числа; пусто - не задано).
function priceOf(r, globalPct = 0) {
  if (Number(r.manual_price) > 0) return Math.round(Number(r.manual_price));
  const base = has(r.buy_price) ? Number(r.buy_price) : Number(r.price);
  const pct = has(r.markup_pct) ? Number(r.markup_pct) : Number(globalPct) || 0;
  return markup(base, pct);
}

// rows: строки webshop.ext_products (с полями ручных цен из webshop.ext_prices). opts.markupPct - наценка к цене партнёра в процентах (0 - цена как у партнёра),
// opts.showOldPrice - показывать ли зачёркнутую цену партнёра как скидку.
function buildExtModels(rows, { markupPct = 0, baseUrl = '', showOldPrice = false } = {}) {
  // baseUrl: один адрес (источник один) или { источник: адрес }
  const baseOf = (source) => (typeof baseUrl === 'string' ? baseUrl : (baseUrl && baseUrl[source]) || '');
  const out = [];
  for (const r of rows) {
    const price = priceOf(r, markupPct);
    if (!(price > 0)) continue;
    const pct = has(r.markup_pct) ? Number(r.markup_pct) : markupPct;
    const ownPrice = Number(r.manual_price) > 0 || has(r.buy_price);   // цена задана вручную: зачёркнутую цену партнёра к ней не подбираем
    // Зачёркнутая цена партнёра показывается как скидка только если владелец это включил в админке: настоящая ли это скидка, мы не знаем
    const oldPrice = showOldPrice && !ownPrice && r.old_price && Number(r.old_price) > Number(r.price) ? markup(r.old_price, pct) : 0;
    const discount = oldPrice ? Math.max(1, Math.min(99, Math.round((1 - price / oldPrice) * 100))) : 0;
    // Каталогу нужно только число фото (сами адреса не нужны): из базы приходит image_count, а целый список images - необязательно
    const count = Number.isInteger(r.image_count) ? r.image_count : (Array.isArray(r.images) ? Math.min(r.images.length, 8) : 0);
    // Снимки, на которых нашли логотип чужого магазина (hidden_images), не показываем; номер снимка в адресе остаётся прежним
    const hiddenIdx = new Set(Array.isArray(r.hidden_images) ? r.hidden_images : []);
    const photos = Array.from({ length: count }, (_, i) => i).filter((i) => !hiddenIdx.has(i)).map((i) => extPhoto(r.id, i));
    const brand = r.brand || brandOfRow(`${r.title}\n${r.section || ''}`);
    const model = brand && String(r.title).toLowerCase().includes(brand.toLowerCase()) ? String(r.title).replace(new RegExp(brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), '').replace(/\s+/g, ' ').trim() : String(r.title);
    const inStock = Boolean(r.in_stock);
    const slug = `e${r.id}-${slugify(r.path.split('/').pop())}`.slice(0, 90);
    out.push({
      key: `ext:${r.path}`,
      slug,
      type: typeOfRowMemo(`${r.title}\n${r.section || ''}`),
      brand,
      model: model || r.title,
      colorway: '',
      title: r.title, // как у партнёра («Смартфон Apple iPhone 18 Pro 256 Gb (Black)»); бренд на карточке отдельной меткой
      fullName: r.title,
      description: r.description || '',
      dept: 'electronics',
      sizes: [{ id: extPid(r.id), sku: `${r.source}:${r.path}`, size: '', note: '', label: 'В наличии', qty: inStock ? EXT_STOCK : 0, price, order: 0 }],
      photos,
      cover: photos[0] || 0,
      price,
      priceMax: price,
      oldPrice,
      discount,
      saleTo: '',
      priceSource: 'partner',
      qty: inStock ? EXT_STOCK : 0,
      inStock,
      createdAt: r.created_at ? new Date(r.created_at).getTime() : 0,
      search: '',
      ext: { id: r.id, source: r.source, path: r.path, url: baseOf(r.source) ? `${baseOf(r.source)}/${r.path}` : '', apiPrice: Number(r.price) },
    });
  }
  return out;
}

module.exports = { TYPE_NAMES, TYPE_ICON, typeRank, EXT_BASE, OWN_BASE, SITE_PHOTO_BASE, PRE_BASE, isPrePid, EXT_STOCK, extPid, isExtPid, isOwnPid, extPhoto, parseExtPhoto, detectBrand, typeOfTitle, typeOfRow, buildExtModels, markup, priceOf };
