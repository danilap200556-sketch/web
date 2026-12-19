'use strict';
// Настройки магазина: каждая лежит строкой в webshop.settings (JSON). Читаются с кэшем на 10 секунд.
const { DEFAULT_LOYALTY } = require('./loyalty');
const TTL = 10_000;

// Бренды, которые не показываются на сайте никогда (админка «Электроника» → «Не показывать бренды»)
const DEFAULT_STOP_BRANDS = ['PITAKA', 'Питака'];

function defaults(cfg) {
  return {
    shopName: cfg.shopName,
    phone: '+7 (495) 000-00-00',
    email: 'hello@example.ru',
    address: 'Москва, ул. Примерная, 1',
    hours: 'Ежедневно 11:00-21:00',
    telegram: '',
    seasonMode: 'auto',           // auto | winter | spring | summer | autumn
    heroOverrides: {},            // { autumn: { eyebrow, title, text } }
    heroMedia: null,
    logo: null,                   // свой логотип: { id, mono, w, h } (webshop.site_logo), иначе логотип по умолчанию из public/img
    logoText: false,              // писать название магазина рядом с логотипом
    // Юридические данные продавца для плашки в подвале (как требует закон о защите прав потребителей). Имя и ИНН - из реквизитов оплаты.
    legal: { ogrnip: '', address: '', about: '', since: '' },
    // Подвал: соцсети (полные ссылки), значки оплаты и доставки, Яндекс Карта над подвалом
    socials: { vk: '', telegram: '', youtube: '', rutube: '', dzen: '', whatsapp: '' },
    badges: ['mir', 'visa', 'mastercard', 'sbp', 'pochta', 'cdek', 'boxberry'],
    // map.query: адрес, координаты «широта, долгота», ссылка Яндекс Карт или код конструктора; пусто - адрес магазина.
    // show: all - над подвалом на всех страницах (кроме корзины, оформления и кабинета), home - на главной и в «Контактах», off - нигде
    map: { query: '', zoom: 16, show: 'all', title: 'Как нас найти', note: '' },              // фон первого экрана: { id, kind: 'video' | 'image', mime, size } (webshop.hero_media), иначе живой фон
    showNoteSizes: false,         // продавать ли размеры с пометками в артикуле (без коробки, один кроссовок, брак) как обычные
    requirePhoto: true,           // не показывать модели без фото
    electronicsTeaser: true,      // плашка «скоро электроника» на главной
    freeShippingNote: true,       // показывать порог бесплатной доставки в шапке
    notifyEmail: '',
    loyalty: DEFAULT_LOYALTY,     // уровни и правила накопительной скидки покупателей (админка «Лояльность»)
    // наценка к ценам партнёра, % (0 - цена как у партнёра); merge - один товар у нескольких поставщиков показывать один раз,
    // pick - какого поставщика показывать: max - дороже, min - дешевле, avg - средняя цена (src/extmerge.js)
    seo: { yandex: '', google: '', indexnowKey: '' },   // коды подтверждения Яндекс.Вебмастера и Google Search Console
    electronics: { markupPct: 0, showOldPrice: false, merge: true, pick: 'max', warranty: '', returnDays: 7, stopBrands: DEFAULT_STOP_BRANDS },
    // Оплата. Ссылка СБП (QR НСПК) и реквизиты правятся в админке («Настройки»). Нужны для QR-кода, перевода по реквизитам и платёжки.
    payment: {
      sbpEnabled: true,
      sbpUrl: 'https://qr.nspk.ru/BS2A000N8IUJJRAH8FSP651VRVGNQ4G1',
      transferEnabled: true,
      requisites: {
        name: 'ИНДИВИДУАЛЬНЫЙ ПРЕДПРИНИМАТЕЛЬ УСАТОВ ЕГОР НИКОЛАЕВИЧ',
        inn: '616614137900',
        account: '40802810500009344859',
        bank: 'АО «ТБанк»',
        bik: '044525974',
        corr: '30101810145250000974',
      },
    },
    // Обувь под заказ: размеры из размерной сетки бренда, которых нет в наличии, можно заказать по той же цене (только предоплата).
    // Срок: обычная доставка или экспресс с фиксированной доплатой expressFee (₽ к заказу).
    preorder: { enabled: true, normal: '25-35 дней', express: '7-14 дней', expressFee: 0 },
    // Автовыкладка товаров в Telegram-канал (раздел админки «Автовыкладка», src/autopost.js)
    autopost: {
      // times - точное время постов по Москве (сколько времён - столько постов в день); perDay, from и to - прежние настройки, если times пусто
      // mode: 'times' - точное время (times), 'even' - perDay постов равномерно от from до to
      enabled: false, channel: '', mode: 'times', times: ['09:00', '12:00', '15:00', '18:00', '21:00'], perDay: 5, from: '09:00', to: '21:00', repeatDays: 30, photos: 5,
      // Что выкладывать: пусто - всё (отделы, типы товара, бренды, источники: stock - склад, own - свои, ext - электроника партнёров)
      depts: [], types: [], brands: [], kinds: [],
      // Шаблон поста (как в прежнем боте): {название} - ссылка на товар на сайте, {артикул}, {бренд}, {размеры}, {цена}, {старая_цена}, {скидка}, {ссылка}.
      // Строка с подстановкой, которой нет у товара (например, артикул), убирается целиком.
      template: '{название}\n\nАртикул: {артикул}\n\nДоступны в размерах:\n\n{размеры}\n\nЦена: {цена}\n\nДля покупки - @kicksolemanager',
      templateOne: '{название}\n\nАртикул: {артикул}\n\nЦена: {цена}\n\nДля покупки - @kicksolemanager',
      sizeLine: '{US} US / {EU} EU / {RU} RU / {CM} см',
      sizeFallback: '{EU} EU / {RU} RU',
      charts: '',   // размерная сетка для постов (src/autopost.js, parseCharts); пусто - сетки сайта
      wm: { on: true, size: 15, bottom: 5, opacity: 100 },
    },
    // Автовыкладка электроники в отдельный канал (раздел «Автовыкладка электроники»): те же поля, что у autopost;
    // по умолчанию - только отдел электроники, 3 поста в день, текст поста - ваше описание и ссылка на сайт
    autopostEl: {
      enabled: false, channel: '', mode: 'times', times: ['11:00', '15:00', '19:00'], perDay: 3, from: '11:00', to: '19:00', repeatDays: 30, photos: 5,
      depts: ['electronics'], types: [], brands: [], kinds: [],
      template: '{полное_название}\n\nЦена: {цена} ₽\n\n{ссылка}\n\nДля покупки - @kicksolemanager',
      templateOne: '{полное_название}\n\nЦена: {цена} ₽\n\n{ссылка}\n\nДля покупки - @kicksolemanager',
      sizeLine: '{US} US / {EU} EU / {RU} RU / {CM} см', sizeFallback: '{EU} EU / {RU} RU', charts: '',
      wm: { on: true, size: 15, bottom: 5, opacity: 100 },
    },
    // Автоподбор фото: магазины для поиска по артикулу («Название | адрес с {article}»), включить/выключить - в админке
    // web - сначала искать по всему интернету (Яндекс Поиск API), webLimit - не больше запросов к поиску в сутки
    photoAuto: { enabled: true, web: true, webLimit: 500, sources: require('./photoauto').DEFAULT_SOURCES },
    // Прайс электроники в отдельном Telegram-канале (раздел админки «Прайс электроники», src/pricebot.js):
    // посты с ценами по разделам и закреплённое оглавление с кнопками; times - когда обновлять цены (по Москве)
    pricebot: {
      enabled: false, channel: '', times: ['10:00'],
      groupBy: 'brand',   // 'brand' - раздел на тип и бренд («Смартфоны Apple»), 'type' - только тип («Смартфоны»)
      minGroup: 3,        // бренды, у которых в типе меньше товаров, - вместе в «другие бренды»
      onlyInStock: true, links: true, pin: true, types: [], brands: [],
      indexText: 'KICKSOLE ELECTRONICS - прайс-лист\nЦены обновлены {дата}\n\nНажмите на раздел - откроется пост с ценами 👇\n\nДля покупки - @kicksolemanager',
      footer: 'Для покупки - @kicksolemanager',
    },
  };
}

function createSettings(db, cfg) {
  let cache = null;
  let at = 0;
  const base = defaults(cfg);

  async function get() {
    if (cache && Date.now() - at < TTL) return cache;
    const { rows } = await db.query('SELECT key, value FROM webshop.settings');
    const out = { ...base };
    for (const r of rows) if (r.key in base) out[r.key] = r.value;
    cache = out;
    at = Date.now();
    return out;
  }

  async function set(patch) {
    for (const [k, v] of Object.entries(patch)) {
      if (!(k in base)) continue;
      await db.query(
        `INSERT INTO webshop.settings (key, value, updated_at) VALUES ($1, $2::jsonb, NOW())
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`, [k, JSON.stringify(v)]);
    }
    cache = null;
    if (api.onChange) api.onChange();   // настройки влияют на каталог (наценка, сезон, «только с фото»): он перечитается до следующего ответа
  }

  const api = { get, set, defaults: base, invalidate: () => { cache = null; }, onChange: null };
  return api;
}

module.exports = { DEFAULT_STOP_BRANDS, createSettings };
