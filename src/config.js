'use strict';
const crypto = require('crypto');

function intEnv(v, def) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : def;
}

function load(env = process.env) {
  const prod = env.NODE_ENV === 'production';
  let secret = env.SESSION_SECRET;
  if (!secret) {
    if (prod) throw new Error('SESSION_SECRET не задан (нужна случайная строка от 32 символов)');
    secret = crypto.randomBytes(32).toString('hex');
  }
  if (secret.length < 32) throw new Error('SESSION_SECRET слишком короткий (нужно от 32 символов)');

  const ssl = (env.DB_SSL || 'require').toLowerCase();
  if (!['require', 'verify', 'disable'].includes(ssl)) throw new Error('DB_SSL должен быть require, verify или disable');

  const smsProvider = (env.SMS_PROVIDER || '').trim().toLowerCase();
  if (!['', 'smsru', 'console'].includes(smsProvider)) throw new Error('SMS_PROVIDER должен быть пустым, smsru или console');
  if (prod && smsProvider === 'console') throw new Error('SMS_PROVIDER=console только для разработки: коды попадают в журнал. На боевом сервере задайте smsru');

  return {
    prod,
    port: intEnv(env.PORT, 3000),
    host: env.HOST || '0.0.0.0',
    secret,
    // Cookie только по HTTPS. На проде по умолчанию включено; для проверки по http: COOKIE_SECURE=false.
    secureCookies: env.COOKIE_SECURE ? env.COOKIE_SECURE !== 'false' : prod,
    // Сколько прокси стоит перед сайтом (в docker-compose это Caddy - 1).
    trustProxy: intEnv(env.TRUST_PROXY, 0),
    sessionHours: intEnv(env.SESSION_HOURS, 12),
    // Публичный адрес сайта (для sitemap и ссылок в письмах), без слэша на конце.
    publicUrl: (env.PUBLIC_URL || '').replace(/\/+$/, ''),
    indexnow: env.INDEXNOW ? env.INDEXNOW !== 'off' : prod,   // сообщать Яндексу о новых страницах (нужен PUBLIC_URL)
    // Название магазина по умолчанию; потом меняется в админке («Настройки»).
    shopName: env.SHOP_NAME || 'SOLEHOUSE',
    tz: env.DISPLAY_TZ || 'Europe/Moscow',
    // Номер счётчика Яндекс Метрики (только цифры). Пусто - счётчика на сайте нет и CSP не пускает сторонние скрипты.
    metrikaId: /^\d{4,12}$/.test(String(env.YANDEX_METRIKA_ID || '').trim()) ? String(env.YANDEX_METRIKA_ID).trim() : '',
    // Первый владелец админки создаётся при запуске, если админов ещё нет.
    bootstrapAdmin: env.ADMIN_USER && env.ADMIN_PASSWORD ? { username: env.ADMIN_USER, password: env.ADMIN_PASSWORD } : null,
    // Как долго держать кэш каталога в памяти (сек): товары и остатки правятся в приложении, сайт подхватывает сам.
    catalogTtl: intEnv(env.CATALOG_TTL, 30),
    // Уведомления о новых заказах в Telegram: токен бота (@BotFather) и один или несколько чатов через запятую (число или @канал).
    // Расчёт доставки по API. СДЭК: ключи интеграции из личного кабинета (Интеграция -> Ключи API), откуда отправляем и как.
    // Размеры и вес одной коробки с парой - для расчёта тарифа (в посылке они складываются по числу пар).
    carriers: {
      cdek: {
        account: (env.CDEK_ACCOUNT || '').trim(),
        secret: (env.CDEK_SECURE || '').trim(),
        baseUrl: (env.CDEK_API_URL || 'https://api.cdek.ru').replace(/\/+$/, ''),
        fromCode: intEnv(env.CDEK_FROM_CODE, 0),
        fromCity: (env.CDEK_FROM_CITY || '').trim(),
        fromMode: env.CDEK_FROM_MODE === 'door' ? 'door' : 'office',
      },
      parcel: {
        weightG: intEnv(env.PARCEL_WEIGHT_G, 1500),
        length: intEnv(env.PARCEL_LENGTH_CM, 34),
        width: intEnv(env.PARCEL_WIDTH_CM, 22),
        height: intEnv(env.PARCEL_HEIGHT_CM, 14),
      },
    },
    // Единый вид фото (квадрат, белый фон, товар по центру). PHOTO_STUDIO=off отдаёт фото как есть.
    photoStudio: env.PHOTO_STUDIO !== 'off',
    // Кэш готовых фото на диске: после обновления сайта фото не обрабатываются заново. Папка (в docker это отдельный том) и размер, МБ.
    mediaCache: { dir: (env.MEDIA_CACHE_DIR || '').trim(), maxMb: intEnv(env.MEDIA_CACHE_MAX_MB, 1024) },
    // Каталог электроники партнёра (Sergeev Electronics). По умолчанию включён на боевом сервере, в разработке и тестах выключен.
    // PARTNER_SYNC=off выключает; PARTNER_SECTIONS - список разделов партнёра через запятую; PARTNER_DELAY_MS - пауза между запросами к их сайту.
    partner: {
      enabled: env.PARTNER_SYNC ? env.PARTNER_SYNC !== 'off' : prod,
      autostart: env.PARTNER_AUTOSTART !== 'off', // фоновый обход по таймеру (в тестах выключают и запускают вручную)
      baseUrl: (env.PARTNER_URL || 'https://sergeev-electronics.ru').replace(/\/+$/, ''),
      sections: (env.PARTNER_SECTIONS || '').split(/[\s,;]+/).filter(Boolean),
      delayMs: intEnv(env.PARTNER_DELAY_MS, 3000),
    },
    // Автоподбор фото для моделей без фото (src/photoauto.js): на боевом сервере включён, PHOTO_AUTO=off выключает
    photoAuto: { enabled: env.PHOTO_AUTO ? env.PHOTO_AUTO !== 'off' : prod },
    // Яндекс Поиск API (Yandex Cloud): поиск фото по артикулу по всему интернету. API-ключ сервисного аккаунта и ID каталога
    yandexSearch: { apiKey: (env.YANDEX_SEARCH_API_KEY || '').trim(), folderId: (env.YANDEX_FOLDER_ID || '').trim(), url: (env.YANDEX_SEARCH_URL || '').trim() },
    // МойСклад (moysklad.ru): токен для раздела админки «Склады» - что из складов МойСклад выложено на сайт (только чтение)
    moysklad: { token: (env.MOYSKLAD_TOKEN || '').trim(), apiUrl: (env.MOYSKLAD_API_URL || '').trim() },
    // Второй источник электроники: магазин BAZA (bazaplay.ru). Адреса товаров берутся из их sitemap.xml, цены и фото - из карточек.
    // BAZA_SYNC=off выключает; BAZA_URL - адрес сайта; BAZA_DELAY_MS - пауза между запросами к их сайту.
    baza: {
      enabled: env.BAZA_SYNC ? env.BAZA_SYNC !== 'off' : prod,
      autostart: env.BAZA_AUTOSTART !== 'off',
      baseUrl: (env.BAZA_URL || 'https://bazaplay.ru').replace(/\/+$/, ''),
      delayMs: intEnv(env.BAZA_DELAY_MS, 3000),
    },
    // Ещё источники электроники (как BAZA): включены по умолчанию на боевом сервере. *_SYNC=off выключает, *_URL - адрес сайта,
    // *_DELAY_MS - пауза между запросами к их сайту. Карточки перечитываются не реже раза в сутки, перед заказом цена перепроверяется.
    // biggeek.ru (BigGeek): адреса товаров - из sitemap.xml, цены, варианты (цвет, SIM) и фото - из карточек.
    biggeek: {
      enabled: env.BIGGEEK_SYNC ? env.BIGGEEK_SYNC !== 'off' : prod,
      autostart: env.BIGGEEK_AUTOSTART !== 'off',
      baseUrl: (env.BIGGEEK_URL || 'https://biggeek.ru').replace(/\/+$/, ''),
      delayMs: intEnv(env.BIGGEEK_DELAY_MS, 3000),
    },
    // hozyaingorbushki.ru («Хозяин Горбушки»): адреса - из sitemap.xml, цены, наличие и фото - из карточек.
    hozyain: {
      enabled: env.HOZYAIN_SYNC ? env.HOZYAIN_SYNC !== 'off' : prod,
      autostart: env.HOZYAIN_AUTOSTART !== 'off',
      baseUrl: (env.HOZYAIN_URL || 'https://hozyaingorbushki.ru').replace(/\/+$/, ''),
      delayMs: intEnv(env.HOZYAIN_DELAY_MS, 3000),
    },
    // storedima.ru (StoreDima, WooCommerce): адреса - из sitemap_index.xml, цены, наличие, варианты и фото - из карточек.
    // «Предактив» (активированные продавцом телефоны) - с пометкой в названии, копии и уценка - не берутся.
    storedima: {
      enabled: env.STOREDIMA_SYNC ? env.STOREDIMA_SYNC !== 'off' : prod,
      autostart: env.STOREDIMA_AUTOSTART !== 'off',
      baseUrl: (env.STOREDIMA_URL || 'https://storedima.ru').replace(/\/+$/, ''),
      delayMs: intEnv(env.STOREDIMA_DELAY_MS, 3000),
    },
    // 2cent.ru («2Цента»): из ~17 000 товаров сайта берём только электронику (~11 000) по адресу товара; «Предзаказ» - не наличие.
    twocent: {
      enabled: env.TWOCENT_SYNC ? env.TWOCENT_SYNC !== 'off' : prod,
      autostart: env.TWOCENT_AUTOSTART !== 'off',
      baseUrl: (env.TWOCENT_URL || 'https://2cent.ru').replace(/\/+$/, ''),
      delayMs: intEnv(env.TWOCENT_DELAY_MS, 3000),
    },
    // store77.net: сайт закрыт проверкой «вы не робот», поэтому только по прайс-файлу (YML), ссылку на который даёт сам магазин:
    // STORE77_FEED_URL=https://... Без ссылки источник выключен. Файл перечитывается раз в 6 часов.
    store77: {
      enabled: env.STORE77_SYNC ? env.STORE77_SYNC !== 'off' : prod,
      autostart: env.STORE77_AUTOSTART !== 'off',
      baseUrl: (env.STORE77_URL || 'https://store77.net').replace(/\/+$/, ''),
      feedUrl: (env.STORE77_FEED_URL || '').trim(),
      delayMs: intEnv(env.STORE77_DELAY_MS, 3000),
    },
    // Эквайринг ТБанк (карта онлайн): ключи терминала из личного кабинета. Деньги приходят на расчётный счёт по договору эквайринга.
    // TBANK_TAXATION (например usn_income) включает чек в запросе платежа, если у терминала подключена облачная касса.
    acquiring: {
      terminalKey: (env.TBANK_TERMINAL_KEY || '').trim(),
      password: (env.TBANK_PASSWORD || '').trim(),
      apiUrl: (env.TBANK_API_URL || 'https://securepay.tinkoff.ru/v2').replace(/\/+$/, ''),
      taxation: (env.TBANK_TAXATION || '').trim(),
      tax: (env.TBANK_TAX || 'none').trim(),
    },
    // Личный кабинет покупателей: сессии, SMS-коды входа и письма (сброс пароля, подтверждение почты).
    // LOGIN_SMS=1 и LOGIN_TELEGRAM=1 включают вход по SMS и через Telegram-бота. По умолчанию выключены:
    // остаются код на почту и вход по почте и паролю. Уведомления в Telegram от этого не зависят.
    customer: {
      sessionDays: intEnv(env.CUSTOMER_SESSION_DAYS, 30),
      loginSms: /^(1|true|yes|on)$/i.test(String(env.LOGIN_SMS || '').trim()),
      loginTelegram: /^(1|true|yes|on)$/i.test(String(env.LOGIN_TELEGRAM || '').trim()),
    },
    sms: {
      provider: smsProvider,
      apiKey: (env.SMS_API_KEY || '').trim(),
      sender: (env.SMS_SENDER || '').trim(),
      apiUrl: (env.SMS_API_URL || 'https://sms.ru').replace(/\/+$/, ''),
      dailyCap: intEnv(env.SMS_DAILY_CAP, 300), // не больше стольких SMS за сутки: защита кошелька от перебора номеров
    },
    smtp: {
      host: (env.SMTP_HOST || '').trim(),
      port: intEnv(env.SMTP_PORT, 587),
      secure: env.SMTP_SECURE === 'true',
      user: (env.SMTP_USER || '').trim(),
      pass: env.SMTP_PASS || '',
      from: (env.SMTP_FROM || '').trim(),
    },
    notify: {
      // Бот сам опрашивает Telegram (вход покупателей, команды). По умолчанию включён на боевом сервере; TELEGRAM_POLLING=off выключает.
      botPolling: env.TELEGRAM_POLLING ? env.TELEGRAM_POLLING !== 'off' : prod,
      telegramBotUsername: (env.TELEGRAM_BOT_USERNAME || '').trim().replace(/^@/, ''),
      telegramToken: (env.TELEGRAM_BOT_TOKEN || '').trim(),
      telegramChatIds: (env.TELEGRAM_CHAT_ID || '').split(/[\s,;]+/).filter(Boolean),
      telegramApi: (env.TELEGRAM_API_URL || 'https://api.telegram.org').replace(/\/+$/, ''),
      // Автовыкладка в канал: свой бот (например, прежний бот автопостинга). Пусто - публикует бот сайта (TELEGRAM_BOT_TOKEN).
      // Этот токен сайт не опрашивает (только публикует), поэтому его можно взять у бота, который работает где-то ещё.
      autopostToken: (env.AUTOPOST_BOT_TOKEN || '').trim(),
      // Отдельный бот для канала электроники (автовыкладка электроники и прайс); пусто - тот же бот, что и для обуви
      electronicsToken: (env.ELECTRONICS_BOT_TOKEN || '').trim(),
      // Адрес посредника для Telegram (файл tg-relay.php на другом хостинге), если с этого сервера Telegram недоступен:
      // https://домен/путь/tg-relay.php/СЕКРЕТ. Пусто - напрямую (TELEGRAM_API_URL или api.telegram.org).
      autopostApi: (env.AUTOPOST_API_URL || '').trim().replace(/\/+$/, ''),
    },
    db: {
      host: env.DB_HOST || 'localhost',
      port: intEnv(env.DB_PORT, 5432),
      database: env.DB_NAME || 'postgres',
      user: env.DB_USER || 'postgres',
      password: env.DB_PASSWORD || '',
      ssl,
      sslCaFile: env.DB_SSL_CA || '',
      poolSize: intEnv(env.DB_POOL, 8),
    },
  };
}

module.exports = { load };
