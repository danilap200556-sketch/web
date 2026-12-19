'use strict';
const path = require('path');
const express = require('express');
const { html } = require('./html');
const sec = require('./security');
const { Catalog } = require('./catalog');
const { createSettings } = require('./settings');
const { createDelivery } = require('./delivery');
const { createCarts } = require('./cart');
const { createTracker } = require('./track');
const { createWriteoff } = require('./writeoff');
const { createNotifier } = require('./notify');
const { createCarriers } = require('./carriers');
const { createPayments } = require('./payments');
const { createPartners } = require('./partners');
const { createDiskCache } = require('./mediacache');
const { createAccounts } = require('./accounts');
const { createSessions } = require('./customer-sessions');
const { createCodes } = require('./auth-codes');
const { createSms } = require('./sms');
const { createMail } = require('./mail');
const { createPriceWatch } = require('./pricewatch');
const { createSeo } = require('./seo');
const { createFeed } = require('./feed');
const { createBot } = require('./tgbot');
const { createLoyalty } = require('./loyalty');
const { currentSeason, SEASONS } = require('./seasons');
const { DEPARTMENTS } = require('./model');
const { createMedia } = require('./media');
const { fetchPhoto } = require('./photofetch');
const { createAutopost } = require('./autopost');
const { createPricebot } = require('./pricebot');
const { createMoysklad } = require('./moysklad');
const { createPhotoAuto } = require('./photoauto');
const { createWebSearch } = require('./websearch');
const { fetchPage } = require('./photofetch');
const { createHeroMedia } = require('./heromedia');
const { createLogo } = require('./logo');
const { createPages } = require('./pages');
const { shopPage, favSlugs } = require('./shopviews');
const { icon } = require('./icons');

const ASSET_V = Date.now().toString(36);

function createApp(cfg, db, opts = {}) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', cfg.trustProxy);

  const settings = createSettings(db, cfg);
  const partner = createPartners({ db, cfg, fetchImpl: opts.fetchImpl, sleep: opts.sleep });
  const catalog = new Catalog(db, cfg, settings);
  catalog.partner = partner;
  settings.onChange = () => catalog.invalidate();
  const delivery = createDelivery(db);
  const carts = createCarts(db);
  const tracker = createTracker(db, cfg);
  const mediaDisk = createDiskCache({ dir: cfg.mediaCache.dir, maxBytes: cfg.mediaCache.maxMb * 1024 * 1024 });
  mediaDisk.start();
  const media = createMedia(db, { partner, studio: cfg.photoStudio, disk: mediaDisk });
  const heroMedia = createHeroMedia({ db, settings });
  const logo = createLogo({ db, settings });
  const pages = createPages(db);
  const writeoff = createWriteoff(db);
  // Личный кабинет: аккаунты, сессии, одноразовые коды, каналы доставки кодов (SMS, Telegram, почта), лояльность
  const accounts = createAccounts({ db });
  const sessions = createSessions({ db, cfg });
  const codes = createCodes({ db, cfg });
  const sms = createSms(cfg.sms, { fetchImpl: opts.fetchImpl });
  const mail = createMail(cfg.smtp, { transport: opts.mailTransport });
  const bot = createBot({ db, cfg, accounts, codes, fetchImpl: opts.fetchImpl });
  const loyalty = createLoyalty({ db, settings });
  const notifier = createNotifier({ db, cfg, bot });
  const carriers = createCarriers(cfg, { fetchImpl: opts.fetchImpl });
  const payments = createPayments({ db, cfg, settings, notifier, fetchImpl: opts.fetchImpl });
  const services = { cfg, db, settings, catalog, delivery, carts, tracker, media, heroMedia, logo, pages, writeoff, notifier, carriers, payments, partner, accounts, sessions, codes, sms, mail, bot, loyalty,
    photoFetch: opts.photoFetch || fetchPhoto };
  services.autopost = createAutopost({ db, cfg, settings, catalog, media, fetchImpl: opts.fetchImpl });
  // Вторая выкладка - электроника в свой канал: свои настройки, очередь и журнал; бот - ELECTRONICS_BOT_TOKEN или общий
  services.autopostEl = createAutopost({ db, cfg, settings, catalog, media, fetchImpl: opts.fetchImpl, settingsKey: 'autopostEl', table: 'autopost_el', token: cfg.notify.electronicsToken, campaign: 'autopost_el', noSizes: true });   // автовыкладка в Telegram-канал   // фото по ссылкам из таблицы «Все товары» (в тестах - поддельное)
  services.pricebot = createPricebot({ db, cfg, settings, catalog, fetchImpl: opts.fetchImpl, ...(opts.pricebotGapMs !== undefined ? { gapMs: opts.pricebotGapMs } : {}) });   // прайс электроники в Telegram-канале
  services.pricewatch = createPriceWatch({ db, cfg, catalog, mail, bot });   // история цен, «сообщить, когда подешевеет / о поступлении»
  services.feed = createFeed({ catalog, settings, cfg });   // товарный фид для Яндекс Директа, «Товаров» Яндекса и VK Рекламы
  services.seo = createSeo({ db, cfg, catalog, settings, pages, fetchImpl: opts.fetchImpl });   // страницы моделей, карта сайта, IndexNow
  services.moysklad = createMoysklad({ cfg, fetchImpl: opts.fetchImpl, ...(opts.moyskladGapMs !== undefined ? { gapMs: opts.moyskladGapMs } : {}) });   // МойСклад: склады и остатки для админки
  // автоподбор фото для моделей без фото: поиск по артикулу в других магазинах
  services.webSearch = createWebSearch({ cfg, ...(opts.searchFetch ? { fetchImpl: opts.searchFetch } : {}) });
  services.photoAuto = createPhotoAuto({ db, cfg, settings, catalog, fetchPage: opts.pageFetch || fetchPage, fetchPhoto: services.photoFetch, webSearch: services.webSearch, ...(opts.photoAutoGapMs !== undefined ? { gapMs: opts.photoAutoGapMs } : {}) });
  app.locals.services = services;

  // --- Заголовки безопасности. Скрипты и стили - только свои файлы (без inline).
  // С Яндекс Метрикой (YANDEX_METRIKA_ID) дополнительно разрешены её адреса из справки Метрики
  // (yandex.ru/support/metrica/ru/code/install-counter-csp), а показывать сайт во фрейме можно только Метрике (Вебвизор).
  const ym = cfg.metrikaId ? {
    script: ' https://mc.yandex.ru https://mc.yandex.com https://yastatic.net',
    img: ' https://mc.yandex.ru https://mc.yandex.com',
    connect: ' https://mc.yandex.ru https://mc.yandex.com wss://mc.yandex.ru wss://mc.yandex.com https://mc.webvisor.com https://mc.webvisor.org wss://mc.webvisor.com wss://mc.webvisor.org',
    frame: ' blob: https://mc.yandex.ru https://mc.yandex.com',
    child: '; child-src blob: https://mc.yandex.ru https://mc.yandex.com',
    ancestors: 'https://metrika.yandex.ru https://metrika.yandex.com https://metrica.yandex.com',
  } : { script: '', img: '', connect: '', frame: '', child: '', ancestors: "'none'" };
  const csp = `default-src 'none'; script-src 'self'${ym.script}; style-src 'self'; img-src 'self' data:${ym.img}; font-src 'self'; media-src 'self'; ` +
    `frame-src https://yandex.ru${ym.frame}${ym.child}; connect-src 'self'${ym.connect}; form-action 'self'; base-uri 'none'; frame-ancestors ${ym.ancestors}`;
  app.use((req, res, next) => {
    res.set({
      'Content-Security-Policy': csp,
      'X-Content-Type-Options': 'nosniff',
      // С Метрикой фреймы ограничивает frame-ancestors (только адреса Метрики), иначе - полный запрет
      ...(cfg.metrikaId ? {} : { 'X-Frame-Options': 'DENY' }),
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
    });
    if (cfg.secureCookies) res.set('Strict-Transport-Security', 'max-age=31536000');
    next();
  });

  app.get('/healthz', (req, res) => res.type('text').send('ok'));
  // Адреса скриптов и стилей содержат версию (?v=), она меняется при каждом обновлении сайта, поэтому их можно кэшировать надолго без перепроверки
  app.use('/static', express.static(path.join(__dirname, '..', 'public'), { maxAge: cfg.prod ? '7d' : 0, immutable: cfg.prod, index: false }));
  media.mount(app);
  heroMedia.mount(app);
  logo.mount(app);
  app.get('/favicon.ico', async (req, res, next) => {
    try { const s = await settings.get(); res.redirect(302, s.logo && s.logo.id ? `/media/logo/${s.logo.id}/icon.png` : '/static/favicon.svg'); } catch (e) { next(e); }
  });
  // Подсказки поисковикам: служебные страницы не индексировать, метки рекламы (utm, yclid) - не отдельные страницы, карта сайта - всегда
  app.get('/robots.txt', (req, res) => {
    const base = cfg.publicUrl || `${req.protocol}://${req.get('host')}`;
    const hide = ['/admin', '/cart', '/checkout', '/favorites', '/order', '/account', '/login', '/api', '/compare', '/watch', '/pay'].map((p) => `Disallow: ${p}`).join('\n');
    res.type('text').send(`User-agent: *\n${hide}\n\nUser-agent: Yandex\n${hide}\nClean-param: utm_source&utm_medium&utm_campaign&utm_content&utm_term&yclid&gclid&fbclid&watch\n\nSitemap: ${base}/sitemap.xml\n`);
  });

  app.use(express.urlencoded({ extended: false, limit: '256kb', parameterLimit: 400 }));
  app.use((req, res, next) => { req.body ??= {}; next(); });

  // Защита от межсайтовых POST: браузер сам сообщает, откуда пришёл запрос.
  app.use((req, res, next) => {
    if (req.method === 'GET' || req.method === 'HEAD') return next();
    const site = req.get('sec-fetch-site');
    let ok = true;
    if (site) ok = site === 'same-origin' || site === 'none';
    else if (req.get('origin')) {
      try { ok = new URL(req.get('origin')).host === req.get('host'); } catch { ok = false; }
    }
    if (!ok) return res.status(403).type('text').send('Запрос отклонён (межсайтовый запрос)');
    next();
  });

  // Cookie разбираем один раз; дальше они нужны и витрине, и админке.
  app.use((req, res, next) => { req.cookies = sec.parseCookies(req.headers.cookie); next(); });

  // Покупатель, вошедший в личный кабинет: по cookie сессии (запрос в базу только если cookie есть)
  app.use(async (req, res, next) => {
    req.customer = null;
    req.customerSession = null;
    try {
      const t = req.cookies[sessions.cookieName];
      const sess = t ? await sessions.resolve(t) : null;
      if (sess) { req.customer = sess.customer; req.customerSession = { token: t, id: sess.sessionId, fresh: sess.fresh }; }
      next();
    } catch (e) { next(e); }
  });

  // Контекст страницы витрины: настройки, сезон, отделы, число товаров в корзине.
  const cartName = cfg.secureCookies ? '__Host-cart' : 'cart';
  const cartCountName = cfg.secureCookies ? '__Host-cc' : 'cc';
  const cookieOpts = (maxAge) => ({ httpOnly: true, sameSite: 'lax', secure: cfg.secureCookies, path: '/', ...(maxAge ? { maxAge } : {}) });
  app.locals.cookies = { cartName, cartCountName, cookieOpts };

  const shopCtx = async (req, res, next) => {
    try {
      await catalog.ensure();
      const s = await settings.get();
      const d = await delivery.all();
      const baseUrl = cfg.publicUrl || `${req.protocol}://${req.get('host')}`;
      const deptCounts = {};
      for (const dd of Object.values(DEPARTMENTS)) deptCounts[dd.slug] = 0;
      let saleCount = 0;
      for (const m of catalog.models) if (m.inStock) { deptCounts[DEPARTMENTS[m.dept].slug]++; if (m.oldPrice) saleCount++; }
      const frees = d.methods.filter((m) => m.active && m.free_from !== null).map((m) => m.free_from);
      req.ctx = {
        settings: s,
        // Администратор может посмотреть другой сезон: /?preview_season=winter
        season: SEASONS[req.query.preview_season] && app.locals.adminPeek && app.locals.adminPeek(req) ? req.query.preview_season : currentSeason(s, new Date(), cfg.tz),
        deptCounts,
        saleCount,
        dept: String(req.query.dept || ''),
        cartCount: Math.max(0, Math.min(99, parseInt(req.cookies[cartCountName], 10) || 0)),
        favCount: favSlugs(req).filter((x) => catalog.bySlug.has(x)).length,
        navActive: req.query.sale ? 'sale' : req.query.sort === 'new' && !req.query.dept ? 'new' : '',
        freeFrom: frees.length ? Math.min(...frees) : 0,
        baseUrl,
        assetV: ASSET_V,
        metrikaId: cfg.metrikaId,
        deliveryData: d,
        path: req.path,
        footerPages: await pages.footer(),
        loginEnabled: mail.enabled() || (cfg.customer.loginSms && sms.enabled()) || (cfg.customer.loginTelegram && bot.enabled()),
        customer: req.customer ? { id: req.customer.id, name: req.customer.name, phone: req.customer.phone, status: await loyalty.statusOf(req.customer) } : null,
      };
      res.locals.ctx = req.ctx;
      next();
    } catch (e) { next(e); }
  };
  app.locals.shopCtx = shopCtx;

  const send = (req, res, view, status = 200) => {
    res.status(status).type('html').send(shopPage(req.ctx, view).toString());
  };
  app.locals.send = send;

  services.feed.mount(app);
  require('./routes/shop')(app, services, shopCtx, send);
  require('./routes/seo')(app, services, shopCtx, send);
  require('./routes/seofashion')(app, services, shopCtx, send);   // /obuv/nike-dunk-low, /obuv/nike, /obuv/krossovki
  require('./routes/cart')(app, services, shopCtx, send);
  require('./routes/pay')(app, services);
  require('./routes/account')(app, services, shopCtx, send);
  require('./admin/routes')(app, services);

  // 404 и ошибки: оформленные страницы витрины
  app.use(async (req, res, next) => {
    if (req.path.startsWith('/admin') || req.path.startsWith('/api') || req.path.startsWith('/media')) return res.status(404).type('text').send('Не найдено');
    shopCtx(req, res, (err) => {
      if (err) return next(err);
      send(req, res, {
        title: 'Страница не найдена', noindex: true, bodyClass: 'page-plain',
        body: html`<section class="wrap empty"><p class="eyebrow">404</p><h1>Такой страницы нет</h1><p>Возможно, модель уже раскупили или ссылка устарела.</p>
          <p><a class="btn" href="/catalog">В каталог ${icon('arrow-right')}</a></p></section>`,
      }, 404);
    });
  });
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    console.error('[error]', req.method, req.originalUrl, err);
    if (res.headersSent) return;
    if (req.path.startsWith('/api')) return res.status(500).json({ error: 'Ошибка сервера' });
    res.status(500).type('text').send('Что-то пошло не так. Попробуйте ещё раз через минуту.');
  });

  app.locals.shutdown = async () => { services.autopost.stop(); services.autopostEl.stop(); services.pricebot.stop(); services.moysklad.stop(); services.photoAuto.stop(); services.pricewatch.stop(); services.seo.stop(); mediaDisk.stop(); writeoff.stop(); await notifier.stop(); await bot.stop(); await partner.stop(); await tracker.flush(); };
  return app;
}

module.exports = { createApp };
