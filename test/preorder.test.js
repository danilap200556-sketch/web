'use strict';
// Обувь под заказ: вся сетка бренда на карточке (EU / US / RU / см), размеры без остатка можно заказать по той же цене,
// при оформлении - срок (обычная или экспресс с доплатой) и только предоплата; в заказе пары помечены «под заказ».
const test = require('node:test');
const assert = require('node:assert/strict');
const { startShop, client, addProduct, adminLogin } = require('./helpers');
const { PRE_BASE, isPrePid, isOwnPid, OWN_BASE } = require('../src/ext');
const { grid } = require('../src/sizegrid');

test('номера: размеры под заказ не путаются со своими товарами и партнёрами', () => {
  assert.equal(isPrePid(PRE_BASE + 1), true);
  assert.equal(isOwnPid(PRE_BASE + 1), false);
  assert.equal(isOwnPid(OWN_BASE + 1), true);
  assert.ok(PRE_BASE + 100_000_000 < 2_147_483_647);
});

test('сетка размеров: размеры модели и вся сетка бренда, в наличии и под заказ, US / RU / см из сетки', () => {
  const m = { key: 'X', brand: 'adidas', fullName: 'Кроссовки adidas Samba', dept: 'shoes', price: 11990, hidden: false,
    sizes: [{ id: 1, size: '40.5', label: '40.5', qty: 2 }, { id: 2, size: '42', label: '42', qty: 0 }] };
  const pre = { enabled: true };
  const g = grid(m, { chartsText: '', pre });
  const t = (k) => g.tiles.find((x) => x.key === k);
  assert.equal(t('40.5').inStock, true);
  assert.equal(t('40.5').size.id, 1);
  assert.deepEqual([t('40.5').us, t('40.5').ru, t('40.5').cm], ['7.5', '39', '25.1']);
  assert.equal(t('42').inStock, false);
  assert.equal(t('42').pre, true, 'размер без остатка - под заказ');
  assert.equal(t('36').pre, true, 'размер сетки, которого у модели нет, - под заказ');
  assert.deepEqual(g.tiles.map((x) => x.eu), [...g.tiles.map((x) => x.eu)].sort((a, b) => a - b), 'по возрастанию');
  assert.equal(grid(m, { chartsText: '', pre: { enabled: false } }).tiles.length, 2, 'выключено - только размеры модели');
  assert.equal(grid({ ...m, dept: 'clothes' }, { pre }).tiles.some((x) => x.pre), false, 'одежда - не под заказ');
  assert.equal(grid({ ...m, brand: 'Puma', fullName: 'Puma Speedcat' }, { pre }).tiles.length, 2, 'бренд без сетки - только свои размеры');
  assert.equal(grid({ ...m, brand: 'Puma', fullName: 'Puma Speedcat' }, { pre }).tiles.find((x) => x.key === '42').pre, true, 'но раскупленный размер - под заказ');
});

test('сетка размеров: размер не из сетки бренда - без остатка не показывается, в наличии - US / см ближайшего', () => {
  const m = { key: 'AF1', brand: 'Nike', fullName: 'Кроссовки Nike Air Force 1', dept: 'shoes', price: 11990, hidden: false,
    sizes: [{ id: 1, size: '39.5', label: '39.5', qty: 0 }, { id: 2, size: '40.5', label: '40.5', qty: 1 }, { id: 3, size: '43.5', label: '43.5', qty: 2 }] };
  const g = grid(m, { pre: { enabled: true } });
  const t = (k) => g.tiles.find((x) => x.key === k);
  assert.equal(t('39.5'), undefined, 'у Nike нет 39.5: раскупленный - не показывается и не под заказ');
  assert.deepEqual([t('40.5').us, t('40.5').cm], ['7.5', '25.5'], 'размер из сетки');
  assert.deepEqual([t('43.5').us, t('43.5').cm, t('43.5').inStock], ['10', '28', true], '43.5 в наличии: между 43 и 44 - больший');
  assert.ok(g.tiles.every((x) => !x.inStock || x.us), 'у всех размеров в наличии есть US');
});

test.describe('обувь под заказ на сайте', () => {
  let shop, owner, ids;
  const ip = (() => { let n = 0; return () => ({ headers: { 'x-forwarded-for': `10.7.0.${++n}` } }); })();
  const addJson = (c, form) => c.post('/cart/add', form, { headers: { 'x-fetch': '1', accept: 'application/json' } });
  const checkout = async (c, o = {}) => {
    const co = (await c.get('/checkout')).text;
    return c.post('/checkout', { idem: /name="idem" value="([^"]+)"/.exec(co)[1], name: 'Анна', phone: '89160000077', email: '', delivery: 'pickup',
      point: /name="point" value="(\d+)"/.exec(co)[1], pay: 'sbp', consent: '1', comment: '', ...o }, ip());
  };

  test.before(async () => {
    shop = await startShop('preorder', { TRUST_PROXY: '1' });
    ids = {
      s405: await addProduct(shop.db, { sku: 'JI2003_40.5', name: 'Кроссовки adidas Originals Samba OG', price: 11990, qty: 1 }),
      s42: await addProduct(shop.db, { sku: 'JI2003_42', name: 'Кроссовки adidas Originals Samba OG', price: 11990, qty: 0, photo: false }),
      hoodie: await addProduct(shop.db, { sku: 'HD-1_M', name: 'Худи Stone Island', price: 25000, qty: 2 }),
    };
    await shop.services.settings.set({ preorder: { enabled: true, normal: '25-35 дней', express: '7-14 дней', expressFee: 3000 } });
    owner = await adminLogin(shop.base, 'owner1', 'owner-pass-123');
  });
  test.after(async () => { await shop.stop(); });

  test('карточка: вкладки EU / US / RU / СМ, плитки «в наличии» и «под заказ», условия под заказ', async () => {
    const page = (await client(shop.base).get('/p/ji2003')).text;
    for (const t of ['EU', 'US (муж.)', 'RU', 'СМ']) assert.ok(page.includes(`>${t}</button>`), t);
    assert.match(page, new RegExp(`value="${ids.s405}"[^>]*data-size-label="40.5"[^>]*data-pre="0"`));
    assert.match(page, /value="pre:42"[^>]*data-size-label="42"[^>]*data-pre="1"/, 'раскупленный размер под заказ');
    assert.match(page, /value="pre:36"[^>]*data-size-label="36"/, 'размер сетки бренда под заказ');
    assert.match(page, /data-eu="40.5" data-us="7.5" data-ru="39" data-cm="25.1"/);
    assert.match(page, /<small>в наличии<\/small>/);
    assert.match(page, /<small>под заказ<\/small>/);
    assert.match(page, /обычная доставка 25-35 дней или экспресс 7-14 дней \(\+3\s000\s₽\)/);
    assert.match(page, /name="mk" value="JI2003"/);
    assert.doesNotMatch((await client(shop.base).get('/p/hd-1')).text, /pre:/, 'одежда не под заказ');
  });

  test('каталог: фильтр «Размер» - только размеры в наличии, вкладки EU / US / RU / СМ по сетке бренда; при наведении - только наличие', async () => {
    const page = (await client(shop.base).get('/catalog?dept=obuv')).text;
    const filter = page.slice(page.indexOf('data-sizesys-scope'), page.indexOf('Таблица размеров', page.indexOf('data-sizesys-scope')));
    assert.match(filter, />US<\/button>/);
    assert.match(filter, /value="40.5"/);
    assert.doesNotMatch(filter, /value="42"/, 'раскупленный 42 - не в фильтре');
    assert.doesNotMatch(filter, /value="36"/, 'размер «под заказ» - не в фильтре');
    assert.match(filter, /data-eu="40.5" data-us="7.5" data-ru="39" data-cm="25.5"/, 'без выбранного бренда - по сетке Nike');
    const adidas = (await client(shop.base).get('/catalog?dept=obuv&brand=adidas')).text;
    assert.match(adidas, /data-eu="40.5" data-us="7.5" data-ru="39" data-cm="25.1"/, 'выбран adidas - сетка adidas');
    const quick = (page.match(/<span class="card__quick"[^]*?<\/span>/) || [''])[0];
    assert.doesNotMatch(quick, />42</, 'при наведении на карточку - только размеры в наличии');
  });

  test('корзина: размер под заказ кладётся по цене модели и помечен; чужой размер и выключенная настройка - отказ', async () => {
    const c = client(shop.base);
    let r = await addJson(c, { pid: 'pre:42', mk: 'JI2003' });
    assert.equal(r.status, 200, r.text);
    const j = JSON.parse(r.text);
    assert.equal(j.item.size, '42 · под заказ');
    assert.match(j.item.price, /11\s990/);
    const row = (await shop.db.query("SELECT id FROM webshop.preorder_sizes WHERE model_key = 'JI2003' AND size = '42'")).rows[0];
    assert.ok(row);
    await addJson(c, { pid: 'pre:42', mk: 'JI2003' });
    assert.equal((await shop.db.query("SELECT COUNT(*)::int AS n FROM webshop.preorder_sizes")).rows[0].n, 1, 'номер выдаётся один раз');
    const cart = (await c.get('/cart')).text;
    assert.match(cart, /Размер: <b>42<\/b> · <span class="preorder">под заказ, обычная доставка 25-35 дней, экспресс 7-14 дней<\/span>/);
    assert.match(cart, /23\s980/, 'две пары по цене модели');
    assert.equal((await addJson(c, { pid: 'pre:40.5', mk: 'JI2003' })).status, 409, 'размер в наличии - не под заказ');
    assert.equal((await addJson(c, { pid: 'pre:99', mk: 'JI2003' })).status, 409, 'размера нет в сетке');
    assert.equal((await addJson(c, { pid: 'pre:M', mk: 'HD-1' })).status, 409, 'одежда');
    assert.equal((await addJson(c, { pid: 'pre:42', mk: 'нет-такой' })).status, 409);
  });

  test('оформление: срок под заказ, доплата за экспресс, только предоплата; в заказе - пометки и доплата', async () => {
    const c = client(shop.base);
    await addJson(c, { pid: 'pre:44', mk: 'JI2003' });
    await addJson(c, { pid: ids.s405 });
    const co = (await c.get('/checkout')).text;
    assert.match(co, /В заказе есть товар под заказ/);
    assert.match(co, /name="pre_speed" value="express" data-fee="3000"/);
    assert.match(co, /name="pay" value="cod"[^>]*disabled/, 'при получении нельзя');
    let r = await checkout(c, { pay: 'cod', pre_speed: 'express' });
    assert.equal(r.status, 422);
    assert.match(r.text, /оплачивается заранее/);
    r = await checkout(c, { pre_speed: 'express' });
    assert.equal(r.status, 303, r.text.slice(0, 300));
    const number = /\/order\/(\d+)/.exec(r.location)[1];
    const o = (await shop.db.query('SELECT * FROM webshop.orders WHERE number = $1', [number])).rows[0];
    assert.equal(o.preorder, 'Экспресс: 7-14 дней');
    assert.equal(Number(o.preorder_fee), 3000);
    assert.equal(Number(o.total), 11990 * 2 + 3000);
    const items = (await shop.db.query('SELECT product_id, size, preorder FROM webshop.order_items WHERE order_id = $1 ORDER BY id', [o.id])).rows;
    assert.deepEqual(items.map((i) => [i.size, i.preorder]), [['44', true], ['40.5', false]]);
    assert.ok(isPrePid(items[0].product_id));
    const page = (await c.get(r.location)).text;
    assert.match(page, /Под заказ: Экспресс: 7-14 дней<\/dt><dd>3\s000\s₽/);
    assert.match(page, /<span class="preorder">под заказ<\/span>/);
    const admin = (await owner.c.get(`/admin/orders/${o.id}`)).text;
    assert.match(admin, /chip--blue">под заказ/);
    assert.match(admin, /пары под заказ \(Экспресс: 7-14 дней\)/);
    // Пара в наличии ушла в резерв, а пара под заказ остаток склада не трогает: заказ с ней проходит и дальше
    const c2 = client(shop.base);
    await addJson(c2, { pid: 'pre:44', mk: 'JI2003' });
    r = await checkout(c2, { pre_speed: 'normal' });
    assert.equal(r.status, 303);
    const o2 = (await shop.db.query('SELECT preorder, preorder_fee, total FROM webshop.orders WHERE number = $1', [/\/order\/(\d+)/.exec(r.location)[1]])).rows[0];
    assert.deepEqual([o2.preorder, Number(o2.preorder_fee), Number(o2.total)], ['Обычная доставка: 25-35 дней', 0, 11990]);
  });

  test('админка: настройки под заказ в «Доставка и оплата»; выключено - размеров под заказ нет', async () => {
    assert.match((await owner.c.get('/admin/delivery')).text, /Обувь под заказ/);
    let r = await owner.c.post('/admin/delivery/preorder', { _csrf: owner.csrf, enabled: 'on', normal: '20-30 дней', express: '5-10 дней', expressFee: 'abc' });
    assert.equal((await shop.services.settings.get()).preorder.expressFee, 3000, 'неверная доплата не сохраняется');
    r = await owner.c.post('/admin/delivery/preorder', { _csrf: owner.csrf, enabled: 'on', normal: '20-30 дней', express: '5-10 дней', expressFee: '2 500' });
    assert.equal(r.status, 302);
    assert.deepEqual((await shop.services.settings.get()).preorder, { enabled: true, normal: '20-30 дней', express: '5-10 дней', expressFee: 2500 });
    assert.match((await client(shop.base).get('/p/ji2003')).text, /экспресс 5-10 дней \(\+2\s500\s₽\)/);
    await owner.c.post('/admin/delivery/preorder', { _csrf: owner.csrf, normal: '20-30 дней', express: '5-10 дней', expressFee: '2500' });
    shop.services.catalog.invalidate();
    const page = (await client(shop.base).get('/p/ji2003')).text;
    assert.doesNotMatch(page, /pre:/, 'выключено - только размеры в наличии');
    assert.equal((await addJson(client(shop.base), { pid: 'pre:44', mk: 'JI2003' })).status, 409);
  });
});
