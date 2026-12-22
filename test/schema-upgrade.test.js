'use strict';
// Обновление рабочей базы: таблицы автовыкладки электроники и сверки с Авито создаются и на базе, где номер схемы уже 81
// (их когда-то вставили в середину списка изменений, и на сервере они не появились).
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop } = require('./helpers');

test('база на версии 81 без новых таблиц: после обновления таблицы есть', async () => {
  const shop = await startShop('schemaup', {});
  try {
    const exists = async (t) => (await shop.db.query('SELECT to_regclass($1) AS r', [`webshop.${t}`])).rows[0].r !== null;
    for (const t of ['avito_reports', 'autopost_el_queue', 'autopost_el_log']) await shop.db.query(`DROP TABLE webshop.${t}`);
    await shop.db.query("UPDATE webshop.meta SET value = '81' WHERE key = 'schema_rev'");
    await shop.db.migrate();
    for (const t of ['avito_reports', 'autopost_el_queue', 'autopost_el_log']) assert.ok(await exists(t), t);
  } finally { await shop.stop(); }
});
