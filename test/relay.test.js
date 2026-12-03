'use strict';
// Посредник relay/tg-relay.php (на хостинге, где Telegram доступен): сайт публикует через него, как напрямую.
// Нужен установленный php (php -S); без него тест пропускается.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { startShop, addProduct } = require('./helpers');

const hasPhp = spawnSync('php', ['-m'], { encoding: 'utf8' }).stdout?.includes('curl');
const SECRET = 'test-secret-abcdefghijklmnop';
const TOKEN = '123456:TEST-token-abcdefghijklmnopqrstuvwxyz0123';

test('посредник tg-relay.php: пост проходит до Telegram, чужой секрет и чужой бот - отказ', { skip: !hasPhp && 'php с модулем curl не установлен' }, async () => {
  // Поддельный Telegram: запоминает команду, поля и число файлов
  const calls = [];
  const tg = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', async () => {
      const buf = Buffer.concat(chunks);
      const entry = { url: req.url, fields: {}, files: 0 };
      if (/multipart/.test(req.headers['content-type'] || '')) {
        const fd = await new Request('http://x', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: buf }).formData();
        for (const [k, v] of fd) { if (typeof v === 'string') entry.fields[k] = v; else entry.files++; }
      } else if (buf.length) entry.fields = JSON.parse(buf.toString());
      calls.push(entry);
      res.writeHead(200, { 'content-type': 'application/json' });
      const method = req.url.split('/').pop();
      res.end(JSON.stringify({ ok: true, result: method === 'sendMediaGroup' ? [{ message_id: 901 }, { message_id: 902 }] : { message_id: 900 } }));
    });
  });
  await new Promise((r) => tg.listen(0, '127.0.0.1', r));

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'relay-'));
  const src = fs.readFileSync(path.join(__dirname, '..', 'relay', 'tg-relay.php'), 'utf8')
    .replace("const SECRET = 'ЗАМЕНИТЕ_НА_СЛУЧАЙНУЮ_СТРОКУ';", `const SECRET = '${SECRET}';`)
    .replace("const BOT_ID = '0000000000';", "const BOT_ID = '123456';");
  fs.writeFileSync(path.join(dir, 'tg-relay.php'), src);
  const port = 20000 + Math.floor(Math.random() * 20000);
  const php = spawn('php', ['-S', `127.0.0.1:${port}`, '-t', dir], { env: { ...process.env, TG_RELAY_UPSTREAM: `http://127.0.0.1:${tg.address().port}` }, stdio: 'ignore' });
  for (let i = 0; i < 50; i++) { try { await fetch(`http://127.0.0.1:${port}/tg-relay.php`); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }

  const relay = `http://127.0.0.1:${port}/tg-relay.php/${SECRET}`;
  const shop = await startShop('relay', { AUTOPOST_BOT_TOKEN: TOKEN, AUTOPOST_API_URL: relay, PUBLIC_URL: 'https://shop.test' });
  try {
    await addProduct(shop.db, { sku: 'RL-1_42', name: 'Кроссовки Nike Air Force 1', price: 12990, qty: 2 });
    await shop.services.settings.set({ autopost: { ...shop.services.settings.defaults.autopost, channel: '@kstest' } });
    shop.services.catalog.invalidate();
    const ap = shop.services.autopost;
    assert.equal(ap.viaRelay, true);

    const r = await ap.postNext();
    assert.equal(r.ok, true, r.error);
    const sent = calls.find((c) => /\/sendPhoto$/.test(c.url));
    assert.ok(sent, 'фото дошло до Telegram через посредника');
    assert.equal(sent.url, `/bot${TOKEN}/sendPhoto`);
    assert.equal(sent.fields.chat_id, '@kstest');
    assert.match(sent.fields.caption, /Nike Air Force 1/);
    assert.equal(sent.files, 1);

    const ok = await ap.check('@kstest');
    assert.ok(calls.some((c) => /\/getMe$/.test(c.url)), 'JSON-команды тоже проходят');
    void ok;

    // Чужой секрет и чужой бот - посредник отказывает, Telegram ничего не получает
    const n = calls.length;
    const bad = await fetch(`http://127.0.0.1:${port}/tg-relay.php/wrong-secret-abcdefghijkl/bot${TOKEN}/sendMessage`, { method: 'POST', body: '{}' });
    assert.equal(bad.status, 403);
    const other = await fetch(`${relay}/bot999:TEST-token-abcdefghijklmnopqrstuvwxyz0123/sendMessage`, { method: 'POST', body: '{}' });
    assert.equal(other.status, 403);
    const method = await fetch(`${relay}/bot${TOKEN}/deleteMessage`, { method: 'POST', body: '{}' });
    assert.equal(method.status, 403, 'только команды публикации');
    assert.equal(calls.length, n);
  } finally {
    await shop.stop();
    php.kill();
    await new Promise((r) => tg.close(r));
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('нет связи с посредником - понятная ошибка вместо «fetch failed», токен не виден', async () => {
  const shop = await startShop('relay_down', { AUTOPOST_BOT_TOKEN: TOKEN, AUTOPOST_API_URL: 'http://127.0.0.1:59999/tg-relay.php/x', PUBLIC_URL: 'https://shop.test' });
  try {
    await addProduct(shop.db, { sku: 'RL-2_42', name: 'Кроссовки Nike Dunk Low', price: 9990, qty: 1 });
    await shop.services.settings.set({ autopost: { ...shop.services.settings.defaults.autopost, channel: '@kstest' } });
    shop.services.catalog.invalidate();
    const r = await shop.services.autopost.postNext();
    assert.equal(r.ok, false);
    assert.match(r.error, /нет связи с посредником \(AUTOPOST_API_URL\) \(ECONNREFUSED\)/);
    assert.doesNotMatch(r.error, /TEST-token/);
  } finally { await shop.stop(); }
});
