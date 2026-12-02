'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client } = require('./helpers');

test.describe('Яндекс Метрика', () => {
  test('без YANDEX_METRIKA_ID счётчика нет, CSP и запрет фреймов прежние', async () => {
    const shop = await startShop('metrika_off');
    try {
      const r = await client(shop.base).get('/');
      assert.doesNotMatch(r.text, /metrika\.js|mc\.yandex/);
      const csp = r.headers.get('content-security-policy');
      assert.match(csp, /script-src 'self';/);
      assert.match(csp, /frame-ancestors 'none'/);
      assert.equal(r.headers.get('x-frame-options'), 'DENY');
    } finally { await shop.stop(); }
  });

  test('с номером счётчика: скрипт на витрине, адреса Метрики в CSP, в админке счётчика нет', async () => {
    const shop = await startShop('metrika_on', { YANDEX_METRIKA_ID: '114835113' });
    try {
      const r = await client(shop.base).get('/');
      assert.match(r.text, /<script src="\/static\/js\/metrika\.js\?v=[^"]+" data-ym="114835113" async><\/script>/);
      assert.match(r.text, /<noscript><div><img src="https:\/\/mc\.yandex\.ru\/watch\/114835113"/);
      const csp = r.headers.get('content-security-policy');
      assert.match(csp, /script-src 'self' https:\/\/mc\.yandex\.ru/);
      assert.match(csp, /img-src 'self' data: https:\/\/mc\.yandex\.ru/);
      assert.match(csp, /connect-src 'self' https:\/\/mc\.yandex\.ru/);
      assert.match(csp, /frame-ancestors https:\/\/metrika\.yandex\.ru/);
      assert.doesNotMatch(csp, /unsafe-inline/);
      assert.equal(r.headers.get('x-frame-options'), null);
      const js = await client(shop.base).get('/static/js/metrika.js');
      assert.equal(js.status, 200);
      const admin = await client(shop.base).get('/admin/login');
      assert.doesNotMatch(admin.text, /metrika\.js/);
    } finally { await shop.stop(); }
  });

  test('мусор вместо номера счётчика не попадает на страницу', async () => {
    const shop = await startShop('metrika_bad', { YANDEX_METRIKA_ID: '12"><script>' });
    try {
      const r = await client(shop.base).get('/');
      assert.doesNotMatch(r.text, /metrika\.js/);
    } finally { await shop.stop(); }
  });
});
