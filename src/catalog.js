'use strict';
const { DEFAULT_STOP_BRANDS } = require('./settings');
// Каталог в памяти. Товары, фото и остатки читаются из таблиц приложения «Склад» (только чтение),
// склеиваются в модели (см. model.js) и обновляются раз в `catalogTtl` секунд или по сигналу
// (заказ оформлен, админ скрыл модель).
const { buildModels, DEPARTMENTS, splitSku } = require('./model');
const { buildExtModels, SITE_PHOTO_BASE } = require('./ext');
const { loadOwn, buildOwnModels } = require('./own');
const { parseSpecs, kindOfTitle, SPEC_FACETS, SPEC_PARAMS, numOf } = require('./specs');
const { groupKey, variantsOf } = require('./variants');
const { memo } = require('./util');
// Характеристики из названия («тип\nназвание» -> specs): запоминаются, пересборка каталога каждые 30 секунд их не пересчитывает. Объект общий - не менять.
const specsMemo = memo((k) => { const i = k.indexOf('\n'); return Object.freeze(parseSpecs({ title: k.slice(i + 1), type: k.slice(0, i) })); });
const KIND_TYPE = { phone: 'Смартфоны', tablet: 'Планшеты', watch: 'Часы и браслеты', mac: 'Компьютеры и ноутбуки' };
const { preorderable, preSize } = require('./sizegrid');
const { modelLine } = require('./modelline');
const { mergeExt } = require('./extmerge');

const PAGE_SIZE = 24;
// Заказы в этих статусах держат товар в резерве: из остатка склада вычитаем, пока склад не списал его сам
const RESERVING = ['new', 'confirmed', 'paid', 'packed'];

// Заказ, который сотрудник уже списал в приложении «Склад» (очередь order_writeoffs), резервом быть перестаёт: его пары
// уже вычтены из остатка склада, второй раз вычитать нельзя. ok - доступна ли таблица очереди (иначе условия нет).
const queueFilter = (ok) => (ok
  ? `AND NOT EXISTS (SELECT 1 FROM order_writeoffs w WHERE w.source = 'site' AND w.account_id = 0 AND w.order_ref = o.number
                      AND w.state IN ('writing', 'written_off', 'cancel_requested', 'returning'))`
  : '');

// ---- Поиск ----
const norm = (s) => String(s || '').toLowerCase().replace(/ё/g, 'е').replace(/[^a-z0-9а-я]+/g, ' ').trim();

const EN = "qwertyuiop[]asdfghjkl;'zxcvbnm,.`";
const RU = 'йцукенгшщзхъфывапролджэячсмитьбюё';
const toRu = (s) => [...s].map((c) => { const i = EN.indexOf(c); return i < 0 ? c : RU[i]; }).join('');
const toEn = (s) => [...s].map((c) => { const i = RU.indexOf(c); return i < 0 ? c : EN[i]; }).join('');

// Как покупатели пишут по-русски то, что в каталоге написано латиницей
const ALIASES = {
  найк: 'nike', найки: 'nike', адидас: 'adidas', джордан: 'jordan', джорданы: 'jordan', асикс: 'asics', ванс: 'vans',
  угг: 'ugg', угги: 'ugg', пума: 'puma', тимберленд: 'timberland', карха: 'carhartt', кроксы: 'crocs', крокс: 'crocs',
  самба: 'samba', газель: 'gazelle', данк: 'dunk', данки: 'dunk', аир: 'air', эир: 'air', форс: 'force', макс: 'max',
  нью: 'new', баланс: 'balance', беланс: 'balance', ньюбаланс: 'new balance', изи: 'yeezy', йизи: 'yeezy', бутс: 'boost',
  хоку: 'hoka', хока: 'hoka', салломон: 'salomon', соломон: 'salomon', конверс: 'converse', рибок: 'reebok',
};

function altTokens(tok) {
  const out = new Set([tok]);
  if (ALIASES[tok]) for (const w of ALIASES[tok].split(' ')) out.add(w);
  // забыли переключить раскладку: "тшлу" -> nike, "ydlnhsdl" -> ...
  const ru = toRu(tok);
  const en = toEn(tok);
  if (/^[a-z0-9]+$/.test(tok) && ru !== tok) { out.add(ru); if (ALIASES[ru]) out.add(ALIASES[ru]); }
  if (/^[а-я]+$/.test(tok) && en !== tok) out.add(en);
  return [...out];
}

function indexModel(m) {
  const text = norm([m.brand, m.model, m.colorway, m.type, m.key, m.fullName].join(' '));
  m.search = text;
  m.words = [...new Set(text.split(' '))];
}

// Баллы совпадения модели с запросом; 0 - не подходит
function matchScore(m, tokens) {
  let total = 0;
  for (const alts of tokens) {
    let best = 0;
    for (const t of alts) {
      for (const w of m.words) {
        if (w === t) best = Math.max(best, 4);
        else if (w.startsWith(t)) best = Math.max(best, 3);
        else if (t.length >= 3 && /\d/.test(t) && w.includes(t)) best = Math.max(best, 2);
      }
      if (!best && t.length >= 4 && m.search.includes(t)) best = 1;
    }
    if (!best) return 0;
    total += best;
  }
  return total;
}

const parseQuery = (q) => norm(q).split(' ').filter(Boolean).slice(0, 8).map(altTokens);

// ---- Отбор по условиям ----
function arr(v) { return v === undefined || v === null || v === '' ? [] : Array.isArray(v) ? v : [v]; }

// В адресе отдел - slug (obuv, odezhda), у модели - ключ (shoes, clothes): сравнивать нужно по ключу.
const DEPT_BY_SLUG = Object.fromEntries(Object.entries(DEPARTMENTS).map(([k, v]) => [v.slug, k]));

// except - имя группы (или список имён), которую не проверяем: так считаются счётчики фильтров без собственного выбора группы
const skip = (except, name) => (Array.isArray(except) ? except.includes(name) : except === name);
function passes(m, c, except) {
  if (c.dept && !skip(except, 'dept') && m.dept !== DEPT_BY_SLUG[c.dept]) return false;
  if (c.types.length && !skip(except, 'type') && !c.types.includes(m.type)) return false;
  if (c.brands.length && !skip(except, 'brand') && !c.brands.includes(m.brand)) return false;
  // Модель (линейка) - внутри бренда: выбраны линейки Nike - у Nike только они, остальные бренды без ограничения
  if (c.lines.length && !skip(except, 'line')) {
    const mine = c.lines.filter((l) => l.startsWith(`${m.brand}|`));
    if (mine.length && !mine.includes(m.lineKey)) return false;
  }
  if (c.sizes.length && !skip(except, 'size') && !m.sizes.some((s) => s.qty > 0 && c.sizes.includes(s.size))) return false;
  if (c.min && !skip(except, 'price') && m.price < c.min) return false;
  if (c.max && !skip(except, 'price') && m.price > c.max) return false;
  if (c.inStock && !m.inStock) return false;
  if (c.sale && !m.oldPrice) return false;
  if (c.keys && !c.keys.has(m.key)) return false;
  // Характеристики электроники (линейка, память, SIM...): внутри одной - «или», между разными - «и»
  for (const f of SPEC_FACETS) {
    const want = c[f.crit];
    if (want.length && !skip(except, f.param) && !specValues(m, f).some((v) => want.includes(v))) return false;
  }
  return true;
}

// Значения характеристики у товара: обычно одно; «Для устройства» у аксессуара - все устройства, к которым он подходит
const specValues = (m, f) => { const sp = m.specs || {}; return f.field === 'for' && sp.fits ? sp.fits : [sp[f.field]]; };

// Характеристики, которые зависят от модели (при выборе плитки модели не учитываются): память, SIM, цвет…
const CHILD_SPEC_PARAMS = ['mem', 'ram', 'sim', 'net', 'chip', 'screen', 'case', 'color'];

function countBy(list, pick) {
  const map = new Map();
  for (const m of list) for (const v of pick(m)) if (v) map.set(v, (map.get(v) || 0) + 1);
  return map;
}

function normalizeCriteria(raw = {}) {
  const num = (v) => { const n = parseInt(v, 10); return Number.isFinite(n) && n > 0 ? n : 0; };
  return {
    q: String(raw.q || '').trim().slice(0, 80),
    dept: raw.dept && Object.values(DEPARTMENTS).some((d) => d.slug === raw.dept) ? raw.dept : '',
    types: arr(raw.type).map(String).slice(0, 20),
    brands: arr(raw.brand).map(String).slice(0, 20),
    lines: arr(raw.line).map((v) => String(v).slice(0, 120)).slice(0, 40),
    sizes: arr(raw.size).map(String).slice(0, 40),
    min: num(raw.min),
    max: num(raw.max),
    inStock: raw.all === '1' ? false : true,
    sale: raw.sale === '1',
    ...Object.fromEntries(SPEC_FACETS.map((f) => [f.crit, arr(raw[f.param]).map((v) => String(v).slice(0, 40)).slice(0, 20)])),
    sort: ['new', 'price_asc', 'price_desc', 'discount', 'popular'].includes(raw.sort) ? raw.sort : 'popular',
    page: Math.max(1, num(raw.page) || 1),
    keys: raw.keys instanceof Set ? raw.keys : null,
  };
}

// Стоп-лист брендов: слово целиком в бренде или названии, без учёта регистра («PITAKA», «Pitaka MagEZ Case»). Нет списка в настройках - список по умолчанию
function stopBrandsRe(list) {
  const words = (Array.isArray(list) ? list : DEFAULT_STOP_BRANDS).map((w) => String(w).trim()).filter(Boolean);
  if (!words.length) return null;
  return new RegExp(`(^|[^\\p{L}\\p{N}])(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')).join('|')})(?=$|[^\\p{L}\\p{N}])`, 'iu');
}

class Catalog {
  constructor(db, cfg, settings) {
    this.db = db;
    this.ttl = cfg.catalogTtl * 1000;
    this.settings = settings;
    this.tz = cfg.tz;
    this.sitePricesState = null;
    this.queueOk = null; // null - ещё не проверяли; false - очереди списания нет
    this.models = [];
    this.afterLoad = [];
    this.bySlug = new Map();
    this.byProduct = new Map();
    this.loadedAt = 0;
    this.pending = null;
    this.dirty = false;   // после правки (заказ, цена в админке) данные надо перечитать до ответа
    this.gen = 0;         // номер правки: загрузка, начатая до неё, данные «после правки» не обеспечивает
    this.retryAt = 0;     // после неудачного фонового обновления следующая попытка не раньше этого времени
    this.deptSlugs = new Map(Object.entries(DEPARTMENTS).map(([k, v]) => [v.slug, k]));
  }

  invalidate() { this.dirty = true; this.gen++; }

  // Данные для страниц. Устарели только по времени (TTL) - отдаём прежний каталог сразу, а перечитываем в фоне: иначе раз в TTL один из
  // посетителей (и все, кто пришёл следом) ждал бы полной загрузки каталога из базы. После правки (invalidate) или при первой загрузке
  // запрос дожидается свежих данных.
  startRefresh() {
    const gen = this.gen;
    const p = this.load().then(() => { if (gen === this.gen) this.dirty = false; });
    this.pending = p;
    const clear = () => { if (this.pending === p) this.pending = null; };
    p.then(clear, clear);
    return p;
  }

  async ensure() {
    for (;;) {
      const have = this.loadedAt > 0;
      if (have && !this.dirty && Date.now() - this.loadedAt < this.ttl) return;
      if (have && !this.dirty && this.ttl > 0) {      // устарел только по времени (при нулевом сроке, как в тестах, всегда ждём свежих данных)
        if (!this.pending && Date.now() >= this.retryAt) {
          this.startRefresh().catch((e) => { this.retryAt = Date.now() + 5000; console.warn(`[catalog] фоновое обновление каталога не удалось, пока показываем прежний: ${e.message}`); });
        }
        return;
      }
      await (this.pending || this.startRefresh());
      if (!this.dirty) return;                         // пока ждали, мог прийти invalidate(): тогда ещё круг
    }
  }

  async load() {
    const { db } = this;
    const [prod, photos, reserved, flags, cfg, sitePrices, extRows, ownRows, modelPhotos, preRows, siteNames] = await Promise.all([
      db.query(`SELECT p.id, p.sku, p.name, p.description, p.price::float8 AS price, COALESCE(p.market_vendor, '') AS vendor,
                       COALESCE(p.market_category_name, '') AS category, p.created_at, GREATEST(COALESCE(st.q, 0), 0)::int AS qty
                  FROM products p
                  LEFT JOIN (SELECT product_id, SUM(quantity)::int AS q FROM stock GROUP BY product_id) st ON st.product_id = p.id`),
      db.query('SELECT product_id, id FROM product_photos ORDER BY product_id, position, id'),
      this.loadReserved(),
      db.query('SELECT model_key, hidden, featured, badge, description FROM webshop.model_flags'),
      this.settings.get(),
      this.loadSitePrices(),
      this.partner ? this.partner.rows().catch((e) => { console.warn(`[partner] каталог электроники недоступен: ${e.message}`); return []; }) : [],
      loadOwn(this.db).catch((e) => { console.warn(`[own] свои товары недоступны: ${e.message}`); return []; }),
      // Свои фото моделей склада и партнёров (раздел «Все товары»); таблицы ещё нет (старая база в тестах) - без них
      db.query('SELECT model_key, id FROM webshop.model_photos ORDER BY model_key, position, id').then((r) => r.rows).catch(() => []),
      // Размеры обуви «под заказ», которые уже клали в корзину (src/sizegrid.js)
      db.query('SELECT id, model_key, size FROM webshop.preorder_sizes').then((r) => r.rows).catch(() => []),
      // Названия сайта для моделей склада без названия (раздел «Склады» → загрузка в «Все товары»)
      db.query('SELECT model_key, name FROM webshop.model_names').then((r) => r.rows).catch(() => []),
    ]);
    const sitePhotos = new Map();
    for (const r of modelPhotos) {
      if (!sitePhotos.has(r.model_key)) sitePhotos.set(r.model_key, []);
      sitePhotos.get(r.model_key).push(SITE_PHOTO_BASE + r.id);
    }
    const photoMap = new Map();
    for (const r of photos.rows) {
      if (!photoMap.has(r.product_id)) photoMap.set(r.product_id, []);
      photoMap.get(r.product_id).push(r.id);
    }
    const nameMap = new Map(siteNames.map((r) => [r.model_key, r.name]));
    // Нет названия на складе (пусто или артикул) - название сайта, если задано
    const noName = (r) => !r.name || !String(r.name).trim() || String(r.name).trim() === String(r.sku).trim();
    const rows = prod.rows.map((r) => ({ ...r, photos: photoMap.get(r.id) || [], ...(noName(r) && nameMap.has(splitSku(r.sku).key) ? { name: nameMap.get(splitSku(r.sku).key) } : {}) }));
    const resMap = new Map(reserved.map((r) => [r.product_id, r.q]));
    const flagMap = new Map(flags.rows.map((f) => [f.model_key, f]));

    const today = new Intl.DateTimeFormat('en-CA', { timeZone: this.tz }).format(new Date()); // YYYY-MM-DD в часовом поясе магазина
    const all = [...buildModels(rows, { reserved: resMap, sitePrices, today, showNoteSizes: Boolean(cfg.showNoteSizes) }),
      ...buildOwnModels(ownRows, { today }),
      ...buildExtModels(extRows, { markupPct: Number((cfg.electronics || {}).markupPct) || 0, showOldPrice: Boolean((cfg.electronics || {}).showOldPrice), baseUrl: this.partner ? this.partner.bases : '' })];
    const stopRe = stopBrandsRe((cfg.electronics || {}).stopBrands);
    const models = [];
    for (const m of all) {
      const f = flagMap.get(m.key);
      // Свои фото из «Все товары» заменяют фото склада или партнёра; фото источника остаются для админки (sourcePhotos)
      const own = !m.own && sitePhotos.get(m.key);
      m.sourcePhotos = m.photos;
      m.sitePhotos = Boolean(own);
      if (own) { m.photos = own; m.cover = own[0]; }
      m.hideReason = f && f.hidden ? 'manual' : (m.hiddenOwn ? 'own_off' : '');
      m.featured = !!(f && f.featured);
      m.badge = (f && f.badge) || '';
      m.descriptionOverride = (f && f.description) || '';
      if (m.descriptionOverride) m.description = m.descriptionOverride;
      if (!m.hideReason && stopRe && stopRe.test(`${m.brand || ''} ${m.fullName || ''} ${m.title || ''}`)) m.hideReason = 'stop';   // бренд из стоп-листа (PITAKA) - не на сайте
      if (!m.hideReason && cfg.requirePhoto && !m.photos.length) m.hideReason = 'no_photo';
      if (!m.hideReason && m.noteOnly) m.hideReason = 'note_only'; // все размеры с пометками в артикуле (без коробки, один кроссовок...)
      if (!m.hideReason && !m.price) m.hideReason = 'no_price'; // без цены продавать нельзя
      m.hidden = !!m.hideReason;
      // Электроника без понятной категории по названию и разделу поставщика: категория по линейке («Galaxy S26» - смартфон, «Mac mini» - компьютер)
      if (m.dept === 'electronics' && m.type === 'Другая электроника') m.type = KIND_TYPE[kindOfTitle(m.fullName || m.title)] || m.type;
      m.specs = m.dept === 'electronics' ? specsMemo(`${m.type}\n${m.fullName || m.title}`) : {};
      // Jordan - отдельный бренд: всё из Nike со словом «Jordan» в названии (Air Jordan 1, Jordan 4, одежда Jordan)
      if (!m.ext && /^nike$/i.test(m.brand || '') && /\bjordan\b/i.test(`${m.model || ''} ${m.fullName || m.title || ''}`)) m.brand = 'Jordan';
      // Линейка для фильтра «Модель»: «Nike|Dunk Low» (бренд|линейка)
      m.line = modelLine(m);
      m.lineKey = m.line ? `${m.brand}|${m.line}` : '';
      indexModel(m);
      models.push(m);
    }
    // Один товар у нескольких поставщиков электроники - на сайте один раз, по правилу из админки (дороже / дешевле / средняя)
    const ecfg = cfg.electronics || {};
    this.mergeGroups = ecfg.merge === false ? [] : mergeExt(models, { pick: ecfg.pick || 'max' });
    this.allModels = models; // с учётом скрытых - для админки
    this.models = models.filter((m) => !m.hidden);
    this.bySlug = new Map(this.models.map((m) => [m.slug, m]));
    this.byKey = new Map(models.map((m) => [m.key, m]));
    // Аксессуары по устройствам: «iPhone 17 Pro» -> чехлы, стёкла, зарядки для него (подборка в карточке смартфона)
    this.accByFit = new Map();
    for (const m of this.models) {
      const sp = m.specs || {};
      if (m.type !== 'Аксессуары' || !sp.for) continue;
      for (const fit of sp.fits || [sp.for]) {
        if (!this.accByFit.has(fit)) this.accByFit.set(fit, []);
        this.accByFit.get(fit).push(m);
      }
    }
    // Соседние варианты электроники (память, цвет, SIM той же модели) - для кнопок выбора в карточке
    this.variantGroups = new Map();
    this.deviceLines = new Set();
    this.byFamily = new Map();      // бренд|линейка|тип -> устройства: «Сравнить с iPhone 17 Pro Max» в карточке   // линейки и модели устройств на сайте: ссылки «Подходит к: iPhone 17 Pro» в карточке аксессуара
    for (const m of this.models) {
      if (m.type !== 'Аксессуары' && m.specs && m.specs.family) {
        this.deviceLines.add(m.specs.family);
        if (m.specs.line) this.deviceLines.add(m.specs.line);
        const fk = `${m.brand}|${m.specs.family}|${m.type}`;
        if (m.specs.line) { if (!this.byFamily.has(fk)) this.byFamily.set(fk, []); this.byFamily.get(fk).push(m); }
      }
      const k = groupKey(m);
      if (!k) continue;
      if (!this.variantGroups.has(k)) this.variantGroups.set(k, []);
      this.variantGroups.get(k).push(m);
    }
    this.byProduct = new Map();
    for (const m of models) for (const s of m.sizes) this.byProduct.set(s.id, { model: m, size: s });
    // Скрытая копия склеенного товара: её ссылка и номер в корзине ведут на показанный товар (поставщик сменился - у покупателя ничего не пропадает)
    for (const m of models) {
      const to = m.mergedInto && this.byKey.get(m.mergedInto);
      if (!to || to.hidden) continue;
      if (!this.bySlug.has(m.slug)) this.bySlug.set(m.slug, to);
      for (const s of m.sizes) this.byProduct.set(s.id, { model: to, size: to.sizes[0] });
    }
    // Под заказ: номер размера ведёт к модели и цене модели; заказать можно, пока модель обувная и видима, а «под заказ» включён
    this.preorderCfg = cfg.preorder || null;
    for (const r of preRows) this.addPre(r);
    this.loadedAt = Date.now();
    for (const f of this.afterLoad) Promise.resolve().then(f).catch(() => {});   // история цен и подписки (src/pricewatch.js) - в фоне
  }

  // Сколько пар держат в резерве незавершённые заказы. Нет очереди списания (таблицы нет или прав) - считаем без неё.
  async loadReserved() {
    const sql = (ok) => `SELECT oi.product_id, SUM(oi.qty)::int AS q
                           FROM webshop.order_items oi JOIN webshop.orders o ON o.id = oi.order_id
                          WHERE o.status = ANY($1) AND oi.product_id IS NOT NULL ${queueFilter(ok)} GROUP BY oi.product_id`;
    try {
      const r = await this.db.query(sql(this.queueOk !== false), [RESERVING]);
      return r.rows;
    } catch (e) {
      if (this.queueOk === false || (e.code !== '42P01' && e.code !== '42501')) throw e;
      this.queueOk = false; // без очереди списания: резерв по всем незавершённым заказам
      return (await this.db.query(sql(false), [RESERVING])).rows;
    }
  }

  // Цены и скидки сайта из таблицы site_prices (её ведёт приложение «Склад», вкладка «Цены сайта»).
  // Нет таблицы или прав - сайт работает на ценах склада, а причина видна в админке (this.sitePricesState).
  async loadSitePrices() {
    try {
      const { rows } = await this.db.query(
        `SELECT model_key, price::float8 AS price, sale_price::float8 AS sale_price,
                to_char(sale_from, 'YYYY-MM-DD') AS sale_from, to_char(sale_to, 'YYYY-MM-DD') AS sale_to
           FROM site_prices`);
      this.sitePricesState = { status: 'ok', count: rows.length };
      return new Map(rows.map((r) => [r.model_key, { price: r.price, salePrice: r.sale_price, from: r.sale_from || '', to: r.sale_to || '' }]));
    } catch (e) {
      const status = e.code === '42P01' ? 'missing' : e.code === '42501' ? 'denied' : 'error';
      if (!this.sitePricesState || this.sitePricesState.status !== status) console.warn(`[prices] цены сайта недоступны (${status}): ${e.message}. Используются цены склада.`);
      this.sitePricesState = { status, count: 0 };
      return new Map();
    }
  }

  // Поиск + отбор + сортировка + страница. Возвращает и счётчики для фильтров.
  search(raw = {}, { pageSize = PAGE_SIZE } = {}) {
    const c = normalizeCriteria(raw);
    const tokens = c.q ? parseQuery(c.q) : null;
    const scores = new Map();
    let base = this.models;
    if (tokens) {
      base = [];
      for (const m of this.models) {
        const s = matchScore(m, tokens);
        if (s) { scores.set(m, s); base.push(m); }
      }
    }
    const matched = base.filter((m) => passes(m, c));
    const sorted = matched.slice();
    const stockFirst = (a, b) => Number(b.inStock) - Number(a.inStock);
    const byNew = (a, b) => b.createdAt - a.createdAt;
    if (c.sort === 'price_asc') sorted.sort((a, b) => stockFirst(a, b) || a.price - b.price);
    else if (c.sort === 'price_desc') sorted.sort((a, b) => stockFirst(a, b) || b.price - a.price);
    else if (c.sort === 'new') sorted.sort((a, b) => stockFirst(a, b) || byNew(a, b));
    else if (c.sort === 'discount') sorted.sort((a, b) => stockFirst(a, b) || b.discount - a.discount || a.price - b.price);
    else {
      sorted.sort((a, b) => stockFirst(a, b) || Number(b.featured) - Number(a.featured) ||
        ((scores.get(b) || 0) - (scores.get(a) || 0)) || b.qty - a.qty || byNew(a, b));
    }
    const total = sorted.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(c.page, pages);
    const items = sorted.slice((page - 1) * pageSize, page * pageSize);

    // Счётчики для фильтров считаем без самого фильтра, чтобы можно было расширить выбор
    // Бренд и тип - «родители» линейки и характеристик: их счётчики не зависят от выбранных характеристик (при смене родителя они сбрасываются)
    const forBrand = base.filter((m) => passes(m, c, ['brand', 'line', ...SPEC_PARAMS]));
    // Линейки - только у выбранных брендов, считаются без собственного выбора (чтобы можно было отметить ещё одну)
    const forLine = c.brands.length ? base.filter((m) => passes(m, c, ['line', ...SPEC_PARAMS]) && c.brands.includes(m.brand)) : [];
    const lines = [...countBy(forLine, (m) => [m.lineKey])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const forType = base.filter((m) => passes(m, c, ['type', ...SPEC_PARAMS]));
    const forSize = base.filter((m) => passes(m, c, 'size'));
    const forPrice = base.filter((m) => passes(m, c, 'price'));
    // Плитки моделей вверху раздела электроники (iPhone 17 Pro, iPhone 17, AirPods 4…): с фото и ценой «от», без учёта выбранной
    // модели и её характеристик (память, цвет - у разных моделей свои)
    let tiles = [];
    if (c.dept === 'elektronika' && (c.types.length || c.brands.length || c.fams.length || tokens)) {
      const byLine = new Map();
      for (const m of base) {
        const sp = m.specs || {};
        if (m.dept !== 'electronics' || m.type === 'Аксессуары' || !sp.line || !passes(m, c, ['model', ...CHILD_SPEC_PARAMS])) continue;
        if (!byLine.has(sp.line)) byLine.set(sp.line, []);
        byLine.get(sp.line).push(m);
      }
      tiles = [...byLine].map(([line, xs]) => {
        const live = xs.filter((x) => x.inStock);
        const pool = live.length ? live : xs;
        const pic = [...pool].filter((x) => x.cover).sort((a, b) => a.price - b.price)[0];
        return { line, count: xs.length, inStock: live.length, from: Math.min(...pool.map((x) => x.price)), cover: pic ? pic.cover : null };
      }).sort((a, b) => b.count - a.count || a.line.localeCompare(b.line, 'ru')).slice(0, 16);
      if (tiles.length < 2) tiles = [];
    }
    const brands = [...countBy(forBrand, (m) => [m.brand])].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
    const types = [...countBy(forType, (m) => [m.type])].sort((a, b) => b[1] - a[1]);
    const sizeCounts = countBy(forSize, (m) => m.sizes.filter((s) => s.qty > 0 && s.size).map((s) => s.size));
    const sizes = [...sizeCounts].sort((a, b) => sizeOrderOf(a[0]) - sizeOrderOf(b[0]));
    const prices = forPrice.map((m) => m.price).filter(Boolean);
    // Характеристики: для каждой считаем без её собственного условия, чтобы выбор можно было расширить. Числовые (128 ГБ, 11″) - по возрастанию.
    const specs = {};
    for (const f of SPEC_FACETS) {
      // линейка - «родитель» остальных характеристик: её счётчики не зависят от них, иначе после выбора eSIM другие линейки пропали бы из списка
      const counts = [...countBy(base.filter((m) => passes(m, c, f.param === 'fam' ? SPEC_PARAMS : f.param)), (m) => specValues(m, f))];
      counts.sort(f.sort === 'num' ? (a, b) => numOf(a[0]) - numOf(b[0]) : (a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0]), 'ru'));
      specs[f.param] = counts;
    }
    return {
      criteria: c, items, total, page, pages, pageSize,
      tiles,
      facets: { brands, types, lines, sizes, specs, priceMin: prices.length ? Math.min(...prices) : 0, priceMax: prices.length ? Math.max(...prices) : 0 },
    };
  }

  suggest(q, limit = 6) {
    const tokens = parseQuery(q);
    if (!tokens.length) return { items: [], brands: [] };
    const scored = [];
    for (const m of this.models) {
      const s = matchScore(m, tokens);
      if (s) scored.push([m, s + (m.inStock ? 2 : 0) + (m.featured ? 1 : 0)]);
    }
    scored.sort((a, b) => b[1] - a[1] || b[0].createdAt - a[0].createdAt);
    const brandCount = new Map();
    for (const [m] of scored) if (m.brand) brandCount.set(m.brand, (brandCount.get(m.brand) || 0) + 1);
    return {
      total: scored.length,
      items: scored.slice(0, limit).map(([m]) => m),
      brands: [...brandCount].sort((a, b) => b[1] - a[1]).slice(0, 3),
    };
  }

  // Кнопки выбора памяти, цвета, SIM в карточке электроники (src/variants.js)
  variants(m) {
    const k = groupKey(m);
    return k ? variantsOf(m, (this.variantGroups || new Map()).get(k)) : [];
  }

  // Подборка аксессуаров к устройству: сначала именно для этой модели (iPhone 17 Pro), потом для всей линейки (iPhone);
  // по очереди из каждого вида (стекло, чехол, зарядка...), в наличии и с фото, внутри вида - дешевле.
  // Возвращает { line, items, kinds: [[вид, сколько для этой модели]] } или null.
  accessoriesFor(m, n = 8) {
    const sp = m.specs || {};
    if (m.dept !== 'electronics' || m.type === 'Аксессуары' || !sp.family || !this.accByFit) return null;
    const line = sp.line || sp.family;
    const exact = (this.accByFit.get(line) || []).filter((x) => x.inStock);
    const wide = line !== sp.family ? (this.accByFit.get(sp.family) || []).filter((x) => x.inStock && !exact.includes(x)) : [];
    if (!exact.length && !wide.length) return null;
    const ORDER = ['Защитные стёкла и плёнки', 'Чехлы и обложки', 'Зарядки и кабели', 'Ремешки'];
    const rank = (k) => { const i = ORDER.indexOf(k); return i < 0 ? ORDER.length : i; };
    const byKind = new Map();
    const better = (a, b) => Number(Boolean(b.cover)) - Number(Boolean(a.cover)) || a.price - b.price;
    for (const [list, tier] of [[exact, 0], [wide, 1]]) {
      for (const x of [...list].sort(better)) {
        const k = (x.specs || {}).acc || 'Другие аксессуары';
        if (!byKind.has(k)) byKind.set(k, [[], []]);
        byKind.get(k)[tier].push(x);
      }
    }
    const kinds = [...byKind.keys()].sort((a, b) => rank(a) - rank(b) || byKind.get(b)[0].length - byKind.get(a)[0].length);
    const queues = kinds.map((k) => [...byKind.get(k)[0], ...byKind.get(k)[1]]);
    const items = [];
    const seen = new Set();
    for (let round = 0; items.length < n && queues.some((q) => q.length); round++) {
      for (const q of queues) {
        while (q.length && seen.has(q[0].key)) q.shift();
        if (q.length && items.length < n) { const x = q.shift(); seen.add(x.key); items.push(x); }
      }
    }
    return { line, items, kinds: kinds.map((k) => [k, byKind.get(k)[0].length]).filter(([, c]) => c > 0) };
  }

  // Комплект к устройству в наличии: самое дешёвое стекло и чехол именно для этой модели (в наличии, с фото). null - собрать не из чего
  bundleFor(m) {
    const sp = m.specs || {};
    if (!m.inStock || m.dept !== 'electronics' || m.type === 'Аксессуары' || !sp.line || !this.accByFit) return null;
    const list = (this.accByFit.get(sp.line) || []).filter((x) => x.inStock && x.cover && x.sizes[0] && x.sizes[0].qty > 0);
    const pick = (kind) => list.filter((x) => (x.specs || {}).acc === kind).sort((a, b) => a.price - b.price)[0];
    const extras = [pick('Защитные стёкла и плёнки'), pick('Чехлы и обложки')].filter(Boolean);
    return extras.length ? { device: m, extras, total: m.price + extras.reduce((a, x) => a + x.price, 0) } : null;
  }

  // С чем сравнить устройство: соседние модели той же линейки (iPhone 17 Pro -> 17 Pro Max, 17, Air). От каждой - вариант
  // с той же памятью и SIM, если есть, в наличии и подешевле. [{ line, model }], сначала модели, у которых больше товаров
  compareWith(m, n = 4) {
    const sp = m.specs || {};
    if (!sp.line || !this.byFamily) return [];
    const list = this.byFamily.get(`${m.brand}|${sp.family}|${m.type}`) || [];
    const byLine = new Map();
    for (const x of list) if (x.specs.line !== sp.line) { if (!byLine.has(x.specs.line)) byLine.set(x.specs.line, []); byLine.get(x.specs.line).push(x); }
    const score = (x) => (x.specs.storage === sp.storage ? 4 : 0) + (x.specs.sim === sp.sim ? 2 : 0) + (x.inStock ? 1 : 0);
    return [...byLine].sort((a, b) => b[1].length - a[1].length || a[0].localeCompare(b[0], 'ru')).slice(0, n)
      .map(([line, xs]) => ({ line, model: [...xs].sort((a, b) => score(b) - score(a) || a.price - b.price)[0] }));
  }

  // Что ещё есть у модели (для сравнения): память и цвета соседних вариантов, цены от и до
  variantSummary(m) {
    const k = groupKey(m);
    const group = (k && this.variantGroups && this.variantGroups.get(k)) || [m];
    const prices = group.map((x) => x.price).filter(Boolean);
    const storages = [...new Set(group.map((x) => (x.specs || {}).storage).filter(Boolean))].sort((a, b) => numOf(a) - numOf(b));
    const colors = [...new Set(group.map((x) => (x.specs || {}).color).filter(Boolean))];
    return { count: group.length, min: Math.min(...prices), max: Math.max(...prices), storages, colors };
  }

  // Похожие: тот же тип, сначала тот же бренд
  related(m, n = 8) {
    return this.models
      .filter((x) => x.key !== m.key && x.inStock && x.type === m.type)
      .map((x) => [x, (x.brand === m.brand ? 2 : 0) + (x.featured ? 1 : 0) + Math.abs(Math.sin(hash(x.key + m.key))) ])
      .sort((a, b) => b[1] - a[1])
      .slice(0, n)
      .map((x) => x[0]);
  }

  onSale(n = 8) {
    return this.models.filter((m) => m.inStock && m.oldPrice && m.cover).sort((a, b) => b.discount - a.discount || b.qty - a.qty).slice(0, n);
  }

  newest(n = 8, filter = () => true) {
    return this.models.filter((m) => m.inStock && filter(m)).sort((a, b) => b.createdAt - a.createdAt).slice(0, n);
  }

  // Зарегистрировать размер под заказ (строка webshop.preorder_sizes) в номерах корзины. false - модель сейчас под заказ не продаётся.
  addPre(row) {
    const m = this.byKey && this.byKey.get(row.model_key);
    if (!m || !preorderable(m, this.preorderCfg)) return false;
    const size = preSize(m, row);
    this.byProduct.set(size.id, { model: m, size });
    return size;
  }

  deptKey(slug) { return this.deptSlugs.get(slug) || ''; }

  stats() {
    const visible = this.models;
    return {
      models: visible.length,
      inStock: visible.filter((m) => m.inStock).length,
      hidden: (this.allModels || []).length - visible.length,
      onSale: visible.filter((m) => m.inStock && m.oldPrice).length,
      brands: new Set(visible.map((m) => m.brand).filter(Boolean)).size,
    };
  }
}

function hash(s) {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return h;
}
const { sizeOrder: sizeOrderOf } = require('./model');

module.exports = { Catalog, PAGE_SIZE, RESERVING, queueFilter, norm, hash, normalizeCriteria };
