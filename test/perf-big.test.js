'use strict';
// Скорость на большом каталоге: 15 000 товаров электроники от пяти поставщиков (как после подключения biggeek, Хозяина Горбушки и store77).
// Сборка каталога идёт в фоне (покупатель её не ждёт), но должна укладываться в секунды; страницы - в доли секунды.
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client } = require('./helpers');

const SOURCES = ['sergeev', 'baza', 'biggeek', 'hozyain', 'store77'];
const COLORS = ['Black', 'White', 'Silver', 'Deep Blue', 'Cosmic Orange', 'Lavender', 'Sage', 'Mist Blue', 'Titanium Gray', 'Midnight', 'Starlight', 'Pink'];
const LINES = [
  (i, c) => `Смартфон Apple iPhone ${15 + (i % 3)}${['', ' Pro', ' Pro Max', ' Plus'][i % 4]} ${[128, 256, 512, 1024][i % 4] >= 1024 ? '1 ТБ' : `${[128, 256, 512][i % 3]} ГБ`} (${c}) ${i % 2 ? '(eSIM)' : '(SIM+eSIM)'}`,
  (i, c) => `Смартфон Samsung Galaxy S2${4 + (i % 3)}${['', ' Ultra', ' Plus', ' FE'][i % 4]}, ${[8, 12][i % 2]} ГБ + ${[256, 512][i % 2]} ГБ (${c})`,
  (i, c) => `Наушники Apple AirPods ${['Pro 3', '4', 'Max', 'Pro 2'][i % 4]} (${c})`,
  (i, c) => `Умные часы Apple Watch Series ${10 + (i % 3)} ${[42, 46][i % 2]} мм (${c})`,
  (i, c) => `Ноутбук Apple MacBook Air ${[13, 15][i % 2]} M${3 + (i % 3)} ${[16, 24][i % 2]}/${[256, 512][i % 2]} ГБ (${c})`,
  (i, c) => `Чехол для iPhone ${15 + (i % 3)} Pro MagSafe ${['Benks', 'UAG', 'Spigen', 'Apple'][i % 4]} (${c})`,
  (i, c) => `Защитное стекло для Samsung Galaxy S2${4 + (i % 3)} ${['Benks', 'Remax'][i % 2]} ${i}`,
  (i) => `Игра ${['Minecraft', 'FC 26', 'GTA V', 'Gran Turismo 7', 'Tekken 8'][i % 5]} для PlayStation 5 (русские субтитры) №${i}`,
  (i, c) => `Планшет Apple iPad ${['Air 11', 'Pro 13', 'mini 8', '11'][i % 4]} M${3 + (i % 3)} ${[128, 256, 512][i % 3]} ГБ Wi-Fi (${c})`,
  (i, c) => `Пылесос Dyson V${10 + (i % 6)} ${['Absolute', 'Detect', 'Slim'][i % 3]} (${c}) ${i}`,
];

test('каталог из 15 000 товаров электроники: сборка в фоне за секунды, страницы - быстро', { timeout: 300_000 }, async () => {
  const shop = await startShop('perfbig', { CATALOG_TTL: '30' });   // как на сервере: каталог обновляется раз в 30 секунд в фоне
  try {
    const N = 15_000;
    const rows = [];
    for (let i = 0; i < N; i++) {
      const src = SOURCES[i % SOURCES.length];
      const k = Math.floor(i / SOURCES.length);             // у пяти поставщиков подряд - одинаковые товары (их надо склеить)
      const title = LINES[k % LINES.length](Math.floor(k / LINES.length), COLORS[k % COLORS.length]);
      rows.push([src, `p/${src}/${i}`, 'Каталог > Раздел', title, 10000 + ((k * 7919) % 150000) + (i % 5) * 300, i % 7 !== 0, JSON.stringify([`https://x.ru/${i}.jpg`])]);
    }
    for (let i = 0; i < rows.length; i += 1000) {
      const part = rows.slice(i, i + 1000);
      await shop.db.query(`INSERT INTO webshop.ext_products (source, path, section, title, price, in_stock, images, seen_at)
        SELECT * , NOW() FROM unnest($1::text[], $2::text[], $3::text[], $4::text[], $5::numeric[], $6::boolean[], $7::jsonb[])`,
      [0, 1, 2, 3, 4, 5, 6].map((c) => part.map((r) => r[c])));
    }
    // Источники в тесте выключены: даём каталогу строки так же, как их даёт сервис источников
    const cat = shop.services.catalog;
    const { rows: ext } = await shop.db.query(`SELECT e.id, e.source, e.path, e.section, e.title, e.brand, e.price, e.old_price, e.in_stock,
      LEAST(jsonb_array_length(e.images), 8)::int AS image_count, e.hidden_images, e.created_at, NULL AS buy_price, NULL AS markup_pct, NULL AS manual_price
      FROM webshop.ext_products e ORDER BY e.id`);
    cat.partner = { ...(cat.partner || {}), rows: async () => ext, bases: {} };

    const loads = [];
    for (let i = 0; i < 3; i++) { const t = Date.now(); cat.invalidate(); await cat.ensure(); loads.push(Date.now() - t); }
    const load = Math.min(...loads);
    const total = cat.allModels.filter((m) => m.ext).length;
    assert.equal(total, N);
    const merged = cat.mergeGroups.length;
    console.log(`сборка каталога 15 000 товаров: ${loads.join(' / ')} мс; склеено групп: ${merged}; видно на сайте: ${cat.models.length}`);
    assert.ok(merged > 1000, `одинаковые товары пяти поставщиков склеиваются (${merged} групп)`);
    assert.ok(load < 8000, `сборка каталога в фоне: ${load} мс`);

    const c = client(shop.base);
    const ip = cat.models.find((m) => /iPhone 16 Pro 256/.test(m.title));
    const urls = ['/catalog?dept=elektronika', '/catalog?dept=elektronika&type=%D0%A1%D0%BC%D0%B0%D1%80%D1%82%D1%84%D0%BE%D0%BD%D1%8B',
      '/catalog?dept=elektronika&brand=Apple&fam=iPhone&mem=256+%D0%93%D0%91&sim=eSIM', '/catalog?dept=elektronika&q=airpods+pro',
      '/catalog?dept=elektronika&sort=price_asc&page=20', `/p/${ip.slug}`, '/api/suggest?q=iphone+16', '/'];
    for (const u of urls) await c.get(u);   // прогрев
    const times = {};
    for (const u of urls) {
      const ts = [];
      for (let i = 0; i < 5; i++) { const t = process.hrtime.bigint(); const r = await c.get(u); ts.push(Number(process.hrtime.bigint() - t) / 1e6); assert.equal(r.status, 200, u); }
      ts.sort((a, b) => a - b);
      times[u] = Math.round(ts[2]);
    }
    console.log('время ответа (медиана из 5), мс:', times);
    for (const [u, ms] of Object.entries(times)) assert.ok(ms < 400, `${u}: ${ms} мс`);
  } finally { await shop.stop(); }
});
