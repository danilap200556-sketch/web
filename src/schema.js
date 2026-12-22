'use strict';
// Таблицы магазина (схема `webshop`). Список только дополняется: номер ревизии - число операторов,
// на каждом запуске выполняются лишь новые. Изменить уже выпущенный оператор нельзя - добавьте следующий.
const SCHEMA = [
  // --- Настройки магазина (название, контакты, режим сезонной витрины...) ---
  `CREATE TABLE IF NOT EXISTS webshop.settings (
     key TEXT PRIMARY KEY,
     value JSONB NOT NULL DEFAULT '{}',
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // --- Администраторы сайта: свои учётные записи, не связаны с пользователями приложения «Склад» ---
  `CREATE TABLE IF NOT EXISTS webshop.admin_users (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     username TEXT NOT NULL UNIQUE,
     display_name TEXT NOT NULL DEFAULT '',
     password_hash TEXT NOT NULL,
     role TEXT NOT NULL DEFAULT 'manager' CHECK (role IN ('owner', 'manager', 'editor')),
     active BOOLEAN NOT NULL DEFAULT TRUE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     last_login_at TIMESTAMPTZ
   )`,
  // --- Покупатели: одна запись на телефон ---
  `CREATE TABLE IF NOT EXISTS webshop.customers (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     phone TEXT NOT NULL UNIQUE,
     name TEXT NOT NULL DEFAULT '',
     email TEXT NOT NULL DEFAULT '',
     note TEXT NOT NULL DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // --- Способы доставки: самовывоз, курьер, транспортные компании ---
  `CREATE TABLE IF NOT EXISTS webshop.delivery_methods (
     code TEXT PRIMARY KEY,
     kind TEXT NOT NULL CHECK (kind IN ('pickup', 'courier', 'tc')),
     title TEXT NOT NULL,
     description TEXT NOT NULL DEFAULT '',
     price NUMERIC(10,2) NOT NULL DEFAULT 0,
     door_extra NUMERIC(10,2) NOT NULL DEFAULT 0,
     free_from NUMERIC(12,2),
     eta TEXT NOT NULL DEFAULT '',
     cities TEXT NOT NULL DEFAULT '',
     active BOOLEAN NOT NULL DEFAULT TRUE,
     sort INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE TABLE IF NOT EXISTS webshop.pickup_points (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     title TEXT NOT NULL,
     address TEXT NOT NULL DEFAULT '',
     hours TEXT NOT NULL DEFAULT '',
     phone TEXT NOT NULL DEFAULT '',
     active BOOLEAN NOT NULL DEFAULT TRUE,
     sort INTEGER NOT NULL DEFAULT 0
   )`,
  `CREATE SEQUENCE IF NOT EXISTS webshop.order_number_seq START 10001`,
  // --- Заказы ---
  `CREATE TABLE IF NOT EXISTS webshop.orders (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     number TEXT NOT NULL UNIQUE,
     token TEXT NOT NULL,
     idem_key TEXT UNIQUE,
     customer_id INTEGER REFERENCES webshop.customers(id),
     status TEXT NOT NULL DEFAULT 'new',
     name TEXT NOT NULL,
     phone TEXT NOT NULL,
     email TEXT NOT NULL DEFAULT '',
     delivery_code TEXT NOT NULL,
     delivery_title TEXT NOT NULL,
     delivery_kind TEXT NOT NULL,
     delivery_city TEXT NOT NULL DEFAULT '',
     delivery_address TEXT NOT NULL DEFAULT '',
     delivery_point TEXT NOT NULL DEFAULT '',
     delivery_door BOOLEAN NOT NULL DEFAULT FALSE,
     delivery_cost NUMERIC(10,2) NOT NULL DEFAULT 0,
     pay_method TEXT NOT NULL,
     subtotal NUMERIC(12,2) NOT NULL,
     total NUMERIC(12,2) NOT NULL,
     comment TEXT NOT NULL DEFAULT '',
     track_number TEXT NOT NULL DEFAULT '',
     vid TEXT NOT NULL DEFAULT '',
     sid TEXT NOT NULL DEFAULT '',
     source TEXT NOT NULL DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS orders_created_idx ON webshop.orders (created_at DESC)`,
  `CREATE INDEX IF NOT EXISTS orders_status_idx ON webshop.orders (status)`,
  `CREATE INDEX IF NOT EXISTS orders_customer_idx ON webshop.orders (customer_id)`,
  `CREATE TABLE IF NOT EXISTS webshop.order_items (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     order_id INTEGER NOT NULL REFERENCES webshop.orders(id) ON DELETE CASCADE,
     product_id INTEGER,
     sku TEXT NOT NULL,
     model_key TEXT NOT NULL DEFAULT '',
     title TEXT NOT NULL,
     type TEXT NOT NULL DEFAULT '',
     size TEXT NOT NULL DEFAULT '',
     photo_id INTEGER,
     price NUMERIC(12,2) NOT NULL,
     qty INTEGER NOT NULL CHECK (qty > 0)
   )`,
  `CREATE INDEX IF NOT EXISTS order_items_order_idx ON webshop.order_items (order_id)`,
  `CREATE INDEX IF NOT EXISTS order_items_product_idx ON webshop.order_items (product_id)`,
  // История заказа: смены статуса, заметки менеджера
  `CREATE TABLE IF NOT EXISTS webshop.order_events (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     order_id INTEGER NOT NULL REFERENCES webshop.orders(id) ON DELETE CASCADE,
     at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     admin_name TEXT NOT NULL DEFAULT '',
     kind TEXT NOT NULL DEFAULT 'note',
     text TEXT NOT NULL DEFAULT ''
   )`,
  `CREATE INDEX IF NOT EXISTS order_events_order_idx ON webshop.order_events (order_id, at)`,
  // Корзины хранятся на сервере, в браузере - только случайный ключ
  `CREATE TABLE IF NOT EXISTS webshop.carts (
     token TEXT PRIMARY KEY,
     items JSONB NOT NULL DEFAULT '[]',
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Посещения и действия: page - просмотр страницы, product - карточка модели, cart_add - в корзину,
  // checkout - открыто оформление, order - заказ оформлен. vid - посетитель (cookie на год),
  // sid - визит (cookie на 30 минут без активности).
  `CREATE TABLE IF NOT EXISTS webshop.visits (
     id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     kind TEXT NOT NULL DEFAULT 'page',
     vid TEXT NOT NULL,
     sid TEXT NOT NULL,
     path TEXT NOT NULL DEFAULT '',
     model_key TEXT NOT NULL DEFAULT '',
     ref_host TEXT NOT NULL DEFAULT '',
     source TEXT NOT NULL DEFAULT '',
     device TEXT NOT NULL DEFAULT ''
   )`,
  `CREATE INDEX IF NOT EXISTS visits_at_idx ON webshop.visits (at)`,
  `CREATE INDEX IF NOT EXISTS visits_kind_at_idx ON webshop.visits (kind, at)`,
  // Пометки моделей: скрыть с сайта, показать первыми, свой ярлык («Хит», «Новинка»)
  `CREATE TABLE IF NOT EXISTS webshop.model_flags (
     model_key TEXT PRIMARY KEY,
     hidden BOOLEAN NOT NULL DEFAULT FALSE,
     featured BOOLEAN NOT NULL DEFAULT FALSE,
     badge TEXT NOT NULL DEFAULT '',
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Очередь уведомлений (Telegram): строку кладёт заказ в своей транзакции, отправляет фоновый процесс с повторами
  `CREATE TABLE IF NOT EXISTS webshop.outbox (
     id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     kind TEXT NOT NULL,
     order_id INTEGER,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     next_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     attempts INTEGER NOT NULL DEFAULT 0,
     sent_at TIMESTAMPTZ,
     error TEXT NOT NULL DEFAULT ''
   )`,
  `CREATE INDEX IF NOT EXISTS outbox_due_idx ON webshop.outbox (next_at) WHERE sent_at IS NULL`,
  // Данные расчёта доставки по API (перевозчик, код города и пункта выдачи, тариф, срок): пригодятся при оформлении отправки
  `ALTER TABLE webshop.orders ADD COLUMN IF NOT EXISTS delivery_meta JSONB`,
  // Платежи через эквайринг (карта онлайн): одна запись на попытку оплаты, статус приходит уведомлением банка
  `CREATE TABLE IF NOT EXISTS webshop.payments (
     id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     order_id INTEGER NOT NULL,
     provider TEXT NOT NULL,
     provider_order_id TEXT NOT NULL,
     provider_payment_id TEXT NOT NULL DEFAULT '',
     amount NUMERIC(12,2) NOT NULL,
     status TEXT NOT NULL DEFAULT 'new',
     url TEXT NOT NULL DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Каталог электроники партнёра (Sergeev Electronics): ассортимент, цены, наличие и фото подтягивает фоновая синхронизация
  `CREATE TABLE IF NOT EXISTS webshop.ext_products (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     source TEXT NOT NULL,
     path TEXT NOT NULL,
     section TEXT NOT NULL DEFAULT '',
     title TEXT NOT NULL,
     brand TEXT NOT NULL DEFAULT '',
     sku TEXT NOT NULL DEFAULT '',
     price NUMERIC(12,2) NOT NULL DEFAULT 0,
     old_price NUMERIC(12,2),
     in_stock BOOLEAN NOT NULL DEFAULT TRUE,
     images JSONB NOT NULL DEFAULT '[]'::jsonb,
     description TEXT NOT NULL DEFAULT '',
     detail_at TIMESTAMPTZ,
     seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     UNIQUE (source, path)
   )`,
  `CREATE INDEX IF NOT EXISTS payments_order_idx ON webshop.payments (order_id)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS payments_provider_uq ON webshop.payments (provider, provider_payment_id) WHERE provider_payment_id <> ''`,
  // --- Фон первого экрана главной: своё видео или фото из админки (хранится одна запись - текущий фон) ---
  `CREATE TABLE IF NOT EXISTS webshop.hero_media (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     kind TEXT NOT NULL CHECK (kind IN ('video', 'image')),
     mime TEXT NOT NULL,
     data BYTEA NOT NULL,
     size INTEGER NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // --- Личный кабинет покупателя: подтверждённый телефон как идентичность, пароль, Telegram, личная скидка ---
  `ALTER TABLE webshop.customers
     ADD COLUMN IF NOT EXISTS password_hash TEXT,
     ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS email_verified_at TIMESTAMPTZ,
     ADD COLUMN IF NOT EXISTS telegram_id BIGINT,
     ADD COLUMN IF NOT EXISTS tg_notify BOOLEAN NOT NULL DEFAULT TRUE,
     ADD COLUMN IF NOT EXISTS personal_discount NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (personal_discount BETWEEN 0 AND 100),
     ADD COLUMN IF NOT EXISTS last_login_at TIMESTAMPTZ`,
  `CREATE UNIQUE INDEX IF NOT EXISTS customers_tg_uq ON webshop.customers (telegram_id) WHERE telegram_id IS NOT NULL`,
  // Почта как логин уникальна только среди аккаунтов с паролем (у остальных это просто контакт из заказа)
  `CREATE UNIQUE INDEX IF NOT EXISTS customers_email_login_uq ON webshop.customers (lower(email)) WHERE password_hash IS NOT NULL AND email <> ''`,
  // Сессии покупателей: в cookie случайный токен, здесь только его sha256
  `CREATE TABLE IF NOT EXISTS webshop.customer_sessions (
     id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     customer_id INTEGER NOT NULL REFERENCES webshop.customers(id) ON DELETE CASCADE,
     token_hash TEXT NOT NULL UNIQUE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     expires_at TIMESTAMPTZ NOT NULL,
     fresh_until TIMESTAMPTZ,
     ip TEXT NOT NULL DEFAULT '',
     ua TEXT NOT NULL DEFAULT ''
   )`,
  `CREATE INDEX IF NOT EXISTS customer_sessions_customer_idx ON webshop.customer_sessions (customer_id)`,
  // Одноразовые коды и токены (SMS, Telegram, ссылки из писем): хранится только HMAC
  `CREATE TABLE IF NOT EXISTS webshop.auth_codes (
     id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     purpose TEXT NOT NULL,
     channel TEXT NOT NULL,
     target TEXT NOT NULL,
     code_hash TEXT NOT NULL,
     attempts INTEGER NOT NULL DEFAULT 0,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     expires_at TIMESTAMPTZ NOT NULL,
     used_at TIMESTAMPTZ,
     ip TEXT NOT NULL DEFAULT ''
   )`,
  `CREATE INDEX IF NOT EXISTS auth_codes_target_idx ON webshop.auth_codes (purpose, target, created_at)`,
  `CREATE INDEX IF NOT EXISTS auth_codes_channel_idx ON webshop.auth_codes (channel, created_at)`,
  // Вход и привязка через Telegram-бота: ссылка-токен, затем телефон и telegram_id из контакта
  `CREATE TABLE IF NOT EXISTS webshop.tg_login (
     token TEXT PRIMARY KEY,
     purpose TEXT NOT NULL,
     customer_id INTEGER,
     phone TEXT,
     telegram_id BIGINT,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     expires_at TIMESTAMPTZ NOT NULL,
     consumed_at TIMESTAMPTZ
   )`,
  // Сообщения покупателям (статус заказа) несут данные в payload; скидка лояльности хранится в заказе
  `ALTER TABLE webshop.outbox ADD COLUMN IF NOT EXISTS payload TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE webshop.orders
     ADD COLUMN IF NOT EXISTS discount NUMERIC(12,2) NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS discount_pct NUMERIC(5,2) NOT NULL DEFAULT 0,
     ADD COLUMN IF NOT EXISTS discount_note TEXT NOT NULL DEFAULT ''`,
  // --- Логотип сайта из админки: исходник и готовые варианты (для светлого и тёмного фона, значок вкладки); хранится одна запись ---
  `CREATE TABLE IF NOT EXISTS webshop.site_logo (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     mono BOOLEAN NOT NULL,
     original BYTEA NOT NULL,
     dark BYTEA NOT NULL,
     light BYTEA NOT NULL,
     icon BYTEA NOT NULL,
     width INTEGER NOT NULL,
     height INTEGER NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // --- Текстовые страницы из админки («О нас», соглашение, политика, FAQ): ссылки в подвале, колонка «Информация» ---
  `CREATE TABLE IF NOT EXISTS webshop.pages (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     slug TEXT NOT NULL UNIQUE,
     title TEXT NOT NULL,
     body TEXT NOT NULL DEFAULT '',
     published BOOLEAN NOT NULL DEFAULT FALSE,
     in_footer BOOLEAN NOT NULL DEFAULT TRUE,
     sort INTEGER NOT NULL DEFAULT 100,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Ручные цены на электронику: закупка вручную, наценка товара и цена на сайте задаются в админке («Электроника» -> «Таблица цен»)
  `CREATE TABLE IF NOT EXISTS webshop.ext_prices (
     ext_id INTEGER PRIMARY KEY REFERENCES webshop.ext_products(id) ON DELETE CASCADE,
     buy_price NUMERIC(12,2) CHECK (buy_price IS NULL OR buy_price >= 0),
     markup_pct NUMERIC(6,2) CHECK (markup_pct IS NULL OR markup_pct BETWEEN 0 AND 300),
     manual_price NUMERIC(12,2) CHECK (manual_price IS NULL OR manual_price >= 0),
     updated_by TEXT NOT NULL DEFAULT '',
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Своё описание модели из админки («Витрина и каталог»): пусто - описание из склада
  `ALTER TABLE webshop.model_flags ADD COLUMN IF NOT EXISTS description TEXT NOT NULL DEFAULT ''`,
  // Свои товары: добавляются вручную в админке («Свои товары»). Остаток размера = поступило (received) минус проданное в заказах,
  // которые не отменены и не возвращены: так отмена и возврат сами возвращают остаток, а склад приложения «Склад» не задействован.
  `CREATE TABLE IF NOT EXISTS webshop.own_products (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     article TEXT NOT NULL DEFAULT '',
     name TEXT NOT NULL,
     vendor TEXT NOT NULL DEFAULT '',
     type TEXT NOT NULL DEFAULT '',
     dept TEXT NOT NULL CHECK (dept IN ('shoes', 'clothes', 'accessories', 'electronics')),
     description TEXT NOT NULL DEFAULT '',
     price NUMERIC(12,2) NOT NULL CHECK (price > 0),
     sale_price NUMERIC(12,2) CHECK (sale_price IS NULL OR sale_price > 0),
     sale_from DATE,
     sale_to DATE,
     active BOOLEAN NOT NULL DEFAULT TRUE,
     created_by TEXT NOT NULL DEFAULT '',
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS webshop.own_sizes (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     product_id INTEGER NOT NULL REFERENCES webshop.own_products(id) ON DELETE CASCADE,
     size TEXT NOT NULL DEFAULT '',
     received INTEGER NOT NULL DEFAULT 0 CHECK (received >= 0),
     sort INTEGER NOT NULL DEFAULT 0,
     UNIQUE (product_id, size)
   )`,
  `CREATE TABLE IF NOT EXISTS webshop.own_photos (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     product_id INTEGER NOT NULL REFERENCES webshop.own_products(id) ON DELETE CASCADE,
     position INTEGER NOT NULL DEFAULT 0,
     data BYTEA NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS own_sizes_product_idx ON webshop.own_sizes (product_id)`,
  `CREATE INDEX IF NOT EXISTS own_photos_product_idx ON webshop.own_photos (product_id, position, id)`,
  // ВАЖНО: база запоминает, сколько команд списка уже выполнено, поэтому новые команды ставятся только В КОНЕЦ списка, никогда в середину.
  // Три команды ниже повторены дважды нарочно: первый раз их по ошибке вставили в середину списка, и на уже работающей базе они не выполнились
  // (колонок не было, каталог электроники не загружался). Второй экземпляр исправляет такие базы; на остальных повтор безвреден (IF NOT EXISTS).
  // Снимки товаров партнёров с логотипом чужого магазина не показываются: номера скрытых снимков (по порядку в images), проверенный набор
  // снимков (md5 списка: сменился список - проверка повторяется) и время последней попытки проверки
  `ALTER TABLE webshop.ext_products ADD COLUMN IF NOT EXISTS hidden_images INTEGER[] NOT NULL DEFAULT '{}'`,
  `ALTER TABLE webshop.ext_products ADD COLUMN IF NOT EXISTS images_scan TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE webshop.ext_products ADD COLUMN IF NOT EXISTS images_scan_at TIMESTAMPTZ`,
  // Снимки товаров партнёров с логотипом чужого магазина не показываются: номера скрытых снимков (по порядку в images), проверенный набор
  // снимков (md5 списка: сменился список - проверка повторяется) и время последней попытки проверки
  `ALTER TABLE webshop.ext_products ADD COLUMN IF NOT EXISTS hidden_images INTEGER[] NOT NULL DEFAULT '{}'`,
  `ALTER TABLE webshop.ext_products ADD COLUMN IF NOT EXISTS images_scan TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE webshop.ext_products ADD COLUMN IF NOT EXISTS images_scan_at TIMESTAMPTZ`,
  // Регистрация по почте. До этой версии у каждого клиента был телефон, а почта гостя служила контактом для заказа.
  `ALTER TABLE webshop.customers ALTER COLUMN phone DROP NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS customers_primary_email_uq ON webshop.customers (lower(email))
     WHERE (phone IS NULL OR password_hash IS NOT NULL) AND email <> ''`,
  `DROP INDEX IF EXISTS webshop.customers_email_login_uq`,
  // Свои фото моделей склада и товаров партнёров (раздел «Все товары»): если у модели они есть, сайт показывает их вместо фото источника.
  // Номер фото на сайте = SITE_PHOTO_BASE + id строки (src/ext.js). Таблицы склада сайт не меняет.
  `CREATE TABLE IF NOT EXISTS webshop.model_photos (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     model_key TEXT NOT NULL,
     position INTEGER NOT NULL DEFAULT 0,
     data BYTEA NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS model_photos_key_idx ON webshop.model_photos (model_key, position, id)`,
  // Автовыкладка в Telegram-канал: что и когда опубликовано (ok = false - попытка с ошибкой). По ней выбирается следующий товар и считаются посты за день.
  `CREATE TABLE IF NOT EXISTS webshop.autopost_log (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     model_key TEXT NOT NULL,
     chat TEXT NOT NULL DEFAULT '',
     message_id BIGINT,
     ok BOOLEAN NOT NULL DEFAULT TRUE,
     manual BOOLEAN NOT NULL DEFAULT FALSE,
     error TEXT NOT NULL DEFAULT '',
     posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS autopost_log_key_idx ON webshop.autopost_log (model_key, posted_at)`,
  `CREATE INDEX IF NOT EXISTS autopost_log_at_idx ON webshop.autopost_log (posted_at)`,
  // Файлы настроек сайта (сейчас - свой водяной знак для постов в Telegram, PNG)
  `CREATE TABLE IF NOT EXISTS webshop.site_assets (
     name TEXT PRIMARY KEY,
     data BYTEA NOT NULL,
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,  // Очередь автовыкладки: порядок можно менять в админке (⤒ ↑ ↓ ⤓, перемешать), свой текст поста (caption - шаблон только для этого товара),
  // убранный из очереди товар (removed_at) не возвращается до срока повтора. Новые подходящие товары встают в конец сами.
  `CREATE TABLE IF NOT EXISTS webshop.autopost_queue (
     model_key TEXT PRIMARY KEY,
     position DOUBLE PRECISION NOT NULL,
     caption TEXT NOT NULL DEFAULT '',
     removed_at TIMESTAMPTZ,
     added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Сверка с Авито (раздел «Электроника» → «Авито: сверка цен»): загруженный файл автозагрузки, файл с новыми ценами и три отчёта
  `CREATE TABLE IF NOT EXISTS webshop.avito_reports (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     created_by TEXT NOT NULL DEFAULT '',
     pct NUMERIC NOT NULL DEFAULT 0,
     round_to INTEGER NOT NULL DEFAULT 1,
     stats JSONB NOT NULL DEFAULT '{}'::jsonb,
     file BYTEA,
     changed BYTEA,
     same BYTEA,
     missing BYTEA
   )`,
  // Автовыкладка электроники в свой канал: такие же журнал и очередь, отдельно от обуви и одежды
  `CREATE TABLE IF NOT EXISTS webshop.autopost_el_log (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     model_key TEXT NOT NULL,
     chat TEXT NOT NULL DEFAULT '',
     message_id BIGINT,
     ok BOOLEAN NOT NULL DEFAULT TRUE,
     manual BOOLEAN NOT NULL DEFAULT FALSE,
     error TEXT NOT NULL DEFAULT '',
     posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS autopost_el_log_key_idx ON webshop.autopost_el_log (model_key, posted_at)`,
  `CREATE TABLE IF NOT EXISTS webshop.autopost_el_queue (
     model_key TEXT PRIMARY KEY,
     position DOUBLE PRECISION NOT NULL,
     caption TEXT NOT NULL DEFAULT '',
     removed_at TIMESTAMPTZ,
     added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Обувь под заказ: размер, которого нет в наличии (номер в корзине = PRE_BASE + id, src/ext.js), и срок с доплатой в заказе
  `CREATE TABLE IF NOT EXISTS webshop.preorder_sizes (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     model_key TEXT NOT NULL,
     size TEXT NOT NULL,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     UNIQUE (model_key, size)
   )`,
  `ALTER TABLE webshop.order_items ADD COLUMN IF NOT EXISTS preorder BOOLEAN NOT NULL DEFAULT FALSE`,
  `ALTER TABLE webshop.orders ADD COLUMN IF NOT EXISTS preorder TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE webshop.orders ADD COLUMN IF NOT EXISTS preorder_fee NUMERIC(10,2) NOT NULL DEFAULT 0`,
  // Прайс электроники в Telegram-канале (src/pricebot.js): какие посты опубликованы (раздел, часть, номер сообщения) и их текст (hash) - чтобы править, а не выкладывать заново
  `CREATE TABLE IF NOT EXISTS webshop.pricebot_posts (
     chat TEXT NOT NULL,
     group_key TEXT NOT NULL,
     part INTEGER NOT NULL,
     message_id BIGINT NOT NULL,
     hash TEXT NOT NULL DEFAULT '',
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     PRIMARY KEY (chat, group_key, part)
   )`,
  `CREATE TABLE IF NOT EXISTS webshop.pricebot_log (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     ok BOOLEAN NOT NULL,
     manual BOOLEAN NOT NULL DEFAULT FALSE,
     summary TEXT NOT NULL DEFAULT ''
   )`,
  // История цен электроники на сайте (src/pricewatch.js): строка - когда показанная цена или наличие изменились. Для «Цена снизилась» в карточке
  `CREATE TABLE IF NOT EXISTS webshop.price_log (
     id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     model_key TEXT NOT NULL,
     price NUMERIC(12,2) NOT NULL,
     in_stock BOOLEAN NOT NULL,
     at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS price_log_key_idx ON webshop.price_log (model_key, at DESC)`,
  // Подписки покупателей: kind price - «сообщить, когда подешевеет» (дешевле price), stock - «сообщить о поступлении». Почта или Telegram
  `CREATE TABLE IF NOT EXISTS webshop.watches (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     kind TEXT NOT NULL,
     model_key TEXT NOT NULL,
     title TEXT NOT NULL DEFAULT '',
     slug TEXT NOT NULL DEFAULT '',
     price NUMERIC(12,2) NOT NULL DEFAULT 0,
     email TEXT NOT NULL DEFAULT '',
     telegram_id BIGINT,
     customer_id INTEGER,
     token TEXT NOT NULL UNIQUE,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     notified_at TIMESTAMPTZ,
     attempts INTEGER NOT NULL DEFAULT 0,
     next_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     error TEXT NOT NULL DEFAULT ''
   )`,
  `CREATE INDEX IF NOT EXISTS watches_open_idx ON webshop.watches (model_key) WHERE notified_at IS NULL`,
  // Адреса, о которых уже сообщили Яндексу через IndexNow (src/seo.js): каждый отправляется один раз
  `CREATE TABLE IF NOT EXISTS webshop.seo_sent (
     url TEXT PRIMARY KEY,
     sent_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Названия сайта для моделей склада без названия (в приложении «Склад» в названии стоит артикул): задаются загрузкой файла «Склады»
  `CREATE TABLE IF NOT EXISTS webshop.model_names (
     model_key TEXT PRIMARY KEY,
     name TEXT NOT NULL,
     updated_by TEXT NOT NULL DEFAULT '',
     updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Автоподбор фото (src/photoauto.js): что и где искали для моделей без фото, чтобы не искать каждый раз заново
  `CREATE TABLE IF NOT EXISTS webshop.photo_auto (
     model_key TEXT PRIMARY KEY,
     status TEXT NOT NULL,
     source TEXT NOT NULL DEFAULT '',
     page_url TEXT NOT NULL DEFAULT '',
     photos INTEGER NOT NULL DEFAULT 0,
     note TEXT NOT NULL DEFAULT '',
     tried_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  // Те же таблицы автовыкладки электроники и сверки с Авито ещё раз в конце: выше они попали в середину списка,
  // а сервер выполняет только новые строки в конце (по номеру), поэтому на рабочей базе их не было. Повтор безопасен (IF NOT EXISTS).
  // Новые изменения базы - только в конец списка.
  `CREATE TABLE IF NOT EXISTS webshop.autopost_el_log (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     model_key TEXT NOT NULL,
     chat TEXT NOT NULL DEFAULT '',
     message_id BIGINT,
     ok BOOLEAN NOT NULL DEFAULT TRUE,
     manual BOOLEAN NOT NULL DEFAULT FALSE,
     error TEXT NOT NULL DEFAULT '',
     posted_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE INDEX IF NOT EXISTS autopost_el_log_key_idx ON webshop.autopost_el_log (model_key, posted_at)`,
  `CREATE TABLE IF NOT EXISTS webshop.autopost_el_queue (
     model_key TEXT PRIMARY KEY,
     position DOUBLE PRECISION NOT NULL,
     caption TEXT NOT NULL DEFAULT '',
     removed_at TIMESTAMPTZ,
     added_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
   )`,
  `CREATE TABLE IF NOT EXISTS webshop.avito_reports (
     id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
     created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
     created_by TEXT NOT NULL DEFAULT '',
     pct NUMERIC NOT NULL DEFAULT 0,
     round_to INTEGER NOT NULL DEFAULT 1,
     stats JSONB NOT NULL DEFAULT '{}'::jsonb,
     file BYTEA,
     changed BYTEA,
     same BYTEA,
     missing BYTEA
   )`,
  // Сверка с Авито: таблицы отчёта (по ним отчёт скачивается целиком или по категориям)
  'ALTER TABLE webshop.avito_reports ADD COLUMN IF NOT EXISTS tables JSONB',
];

module.exports = { SCHEMA };
