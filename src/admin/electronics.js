'use strict';
// Раздел «Электроника»: каталоги источников (Sergeev Electronics, bazaplay.ru) - состояние обхода, наценка, ручное обновление.
// Скрыть отдельный товар или закрепить его можно в «Витрина и каталог»: товары партнёра там в общем списке.
const { html } = require('../html');
const { num, rub, str } = require('../util');
const { priceOf, extPhoto, detectBrand, typeOfRow, TYPE_NAMES, TYPE_ICON } = require('../ext');
const express = require('express');
const { writeXlsx, readXlsx } = require('../xlsx');
const { photoUrl } = require('../shopviews');
const { pager } = require('./layout');
const { can } = require('./auth');
const { PICKS } = require('../extmerge');
const { DEFAULT_STOP_BRANDS } = require('../settings');

const PAGE = 50;
const MAX_PRICE = 100_000_000;
const FLT = { all: 'Все', manual: 'С ручными ценами', stock: 'В наличии', out: 'Нет в наличии' };

// Число из поля формы: пусто - не задано (null), «12 345,5» - 12345.5; иначе ошибка
function parseNum(v) {
  const t = String(v ?? '').replace(/[\s ]/g, '').replace(',', '.');
  if (t === '') return { value: null };
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return { error: true };
  return { value: Number(t) };
}
const eq = (a, b) => (a === null || a === undefined ? null : Number(a)) === (b === null || b === undefined ? null : Number(b));
const numCsv = (v) => (v === null || v === undefined || v === '' ? '' : String(Number(v)).replace('.', ','));
const csvCell = (v) => { const t = String(v ?? ''); return /[;"\n\r]/.test(t) ? `"${t.replace(/"/g, '""')}"` : t; };

// Разбор вставки из Excel или файла CSV: разделитель - табуляция, «;» или «,»; кавычки поддерживаются
function parseTable(text) {
  const lines = String(text || '').replace(/^﻿/, '').split(/\r?\n/);
  const head = lines.find((l) => l.trim()) || '';
  const sep = head.includes('\t') ? '\t' : head.includes(';') ? ';' : ',';
  const split = (line) => {
    const out = [];
    let cur = '';
    let q = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (q) { if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (ch === '"') q = false; else cur += ch; }
      else if (ch === '"') q = true;
      else if (ch === sep) { out.push(cur); cur = ''; } else cur += ch;
    }
    out.push(cur);
    return out.map((x) => x.trim());
  };
  return lines.map((l, i) => ({ n: i + 1, cells: l.trim() ? split(l) : null })).filter((r) => r.cells);
}
const norm = (x) => String(x || '').toLowerCase().replace(/[^a-zа-яё0-9]/g, '');

module.exports = function mount({ db, auth, render, fmt, router, settings, partner, catalog, pricewatch }) {
  const globalPct = async () => Number(((await settings.get()).electronics || {}).markupPct) || 0;

  // Тип товара (Смартфоны, Наушники…) - как в каталоге сайта; товара нет в каталоге - по названию и разделу у партнёра
  function typesById() {
    const out = new Map();
    for (const m of catalog.allModels || []) if (m.ext && m.ext.id) out.set(m.ext.id, m.type);
    return out;
  }
  const typeOf = (byId, r) => byId.get(r.id) || typeOfRow(r.title, r.section || '');

  // Условия таблицы цен: поиск, наличие, тип товара. typeCounts - сколько товаров каждого типа при остальных условиях
  async function priceFilter(src) {
    await catalog.ensure();
    const q = str(src.q, 60);
    const flt = FLT[src.flt] ? src.flt : 'all';
    const type = TYPE_NAMES.includes(src.type) ? src.type : '';
    const params = [partner.sources];
    const where = ['e.source = ANY($1::text[])', "e.seen_at > NOW() - INTERVAL '3 days'", '(e.price > 0 OR p.manual_price > 0)'];
    if (q) { params.push(`%${q.replace(/[%_\\]/g, '\\$&')}%`); where.push(`(e.title ILIKE $${params.length} OR e.brand ILIKE $${params.length} OR e.path ILIKE $${params.length})`); }
    if (flt === 'manual') where.push('(p.manual_price IS NOT NULL OR p.buy_price IS NOT NULL OR p.markup_pct IS NOT NULL)');
    if (flt === 'stock') where.push('e.in_stock');
    if (flt === 'out') where.push('NOT e.in_stock');
    const byId = typesById();
    const all = (await db.query(`SELECT e.id, e.title, e.section FROM webshop.ext_products e LEFT JOIN webshop.ext_prices p ON p.ext_id = e.id WHERE ${where.join(' AND ')}`, params)).rows;
    const typeCounts = new Map();
    const ids = [];
    for (const r of all) {
      const t = typeOf(byId, r);
      typeCounts.set(t, (typeCounts.get(t) || 0) + 1);
      if (type && t === type) ids.push(r.id);
    }
    if (type) { params.push(ids); where.push(`e.id = ANY($${params.length}::int[])`); }
    const from = `FROM webshop.ext_products e LEFT JOIN webshop.ext_prices p ON p.ext_id = e.id WHERE ${where.join(' AND ')}`;
    return { q, flt, type, params, from, typeCounts, byId };
  }

  // ---------- Таблица цен ----------
  async function pricesPage(req, res, { posted = null, errors = [], status = 200 } = {}) {
    const src = { ...req.query, ...(req.method === 'POST' ? req.body : {}) };
    const { q, flt, type, params, from, typeCounts } = await priceFilter(src);
    const page = Math.max(1, parseInt(src.page, 10) || 1);
    const [rows, cnt] = await Promise.all([
      db.query(`SELECT e.id, e.source, e.title, e.brand, e.section, e.price, e.in_stock, e.images, p.buy_price, p.markup_pct, p.manual_price ${from} ORDER BY e.brand, e.title, e.id LIMIT ${PAGE} OFFSET ${(page - 1) * PAGE}`, params),
      db.query(`SELECT COUNT(*)::int AS n ${from}`, params),
    ]);
    const g = await globalPct();
    const pages = Math.max(1, Math.ceil(cnt.rows[0].n / PAGE));
    const keep = (o) => { const u = new URLSearchParams(); for (const [k, v] of Object.entries({ q, flt: flt === 'all' ? '' : flt, type, ...o })) if (v) u.set(k, v); return u.toString(); };
    const val = (r, key, field) => (posted ? (posted[`${key}_${r.id}`] ?? '') : (r[field] === null || r[field] === undefined ? '' : Number(r[field])));
    const body = html`
      ${errors.length ? html`<div class="flash flash--err" role="alert"><b>Ничего не сохранено:</b><ul>${errors.slice(0, 12).map((e) => html`<li>${e}</li>`)}</ul></div>` : ''}
      <section class="card card--pad">
        <p class="muted">Цена на сайте = <b>ручная цена</b>, если она задана; иначе <b>закупка</b> (вручную или цена партнёра) плюс <b>наценка</b> товара (если пусто - общая ${g}% из раздела «Электроника»),
          округление вверх до 10 ₽. Пустое поле - значение не задано. Закупочные цены видит только владелец.</p>
        <form class="filters" method="get" action="/admin/electronics/prices">
          <label class="search"><input type="search" name="q" value="${q}" placeholder="Название, бренд или адрес у партнёра"></label>
          <select name="flt" data-autosubmit aria-label="Фильтр">${Object.entries(FLT).map(([k, t]) => html`<option value="${k}" ${flt === k ? 'selected' : ''}>${t}</option>`)}</select>
          ${type ? html`<input type="hidden" name="type" value="${type}">` : ''}
          <button class="btn" type="submit">Найти</button>
          <a class="btn btn--primary" href="/admin/electronics/prices.xlsx?${keep({ page: '' })}">Выгрузить в Excel${type ? ` (${type})` : ''}</a>
          <a class="btn btn--ghost btn--sm" href="/admin/electronics/prices.csv?${keep({ page: '' })}">CSV</a>
        </form>
        <div class="filters" role="group" aria-label="Тип товара">
          <a class="btn btn--sm ${type ? 'btn--ghost' : 'btn--primary'}" href="/admin/electronics/prices?${keep({ type: '', page: '' })}">Все типы</a>
          ${TYPE_NAMES.filter((t) => typeCounts.get(t)).map((t) => html`<a class="btn btn--sm ${type === t ? 'btn--primary' : 'btn--ghost'}" href="/admin/electronics/prices?${keep({ type: t, page: '' })}">${TYPE_ICON[t] || ''} ${t} <small class="muted">${num(typeCounts.get(t))}</small></a>`)}
        </div>
        <p class="muted">Найдено: <b>${num(cnt.rows[0].n)}</b>. Правьте поля и нажмите «Сохранить» внизу: сохраняются все строки этой страницы.</p>
      </section>
      <form method="post" action="/admin/electronics/prices" class="card">${req.adminCsrf}
        <input type="hidden" name="ids" value="${rows.rows.map((r) => r.id).join(',')}">
        <input type="hidden" name="q" value="${q}"><input type="hidden" name="flt" value="${flt === 'all' ? '' : flt}"><input type="hidden" name="type" value="${type}"><input type="hidden" name="page" value="${page}">
        ${rows.rows.length ? html`<div class="tablewrap"><table class="table table--rows"><thead><tr><th>Товар</th><th class="num">Закупка партнёра</th><th>Закупка вручную</th><th>Наценка, %</th><th class="num">Цена на сайте</th><th>Ручная цена</th></tr></thead><tbody>
          ${rows.rows.map((r) => { const brand = r.brand || detectBrand(r.title, r.section); const site = priceOf(r, g); return html`<tr class="${r.in_stock ? '' : 'is-off'}">
            <td><div class="prod">${Array.isArray(r.images) && r.images.length ? html`<img src="${photoUrl(extPhoto(r.id, 0), 360)}" alt="" width="44" height="44" loading="lazy">` : html`<span class="toplist__ph"></span>`}
              <div><b>${r.title}</b><small class="muted">${[brand, `№ ${r.id}`, partner.list.length > 1 ? (partner.get(r.source) || {}).name : '', r.in_stock ? '' : 'нет в наличии'].filter(Boolean).join(' · ')}</small></div></div></td>
            <td class="num">${rub(r.price)}</td>
            <td><input class="pricein" name="buy_${r.id}" value="${val(r, 'buy', 'buy_price')}" inputmode="decimal" placeholder="как у партнёра" aria-label="Закупка вручную"></td>
            <td><input class="pricein pricein--s" name="mk_${r.id}" value="${val(r, 'mk', 'markup_pct')}" inputmode="decimal" placeholder="${g}" aria-label="Наценка, процентов"></td>
            <td class="num"><b>${rub(site)}</b></td>
            <td><input class="pricein" name="man_${r.id}" value="${val(r, 'man', 'manual_price')}" inputmode="decimal" placeholder="авто" aria-label="Ручная цена"></td></tr>`; })}</tbody></table></div>
          ${pager('/admin/electronics/prices?' + keep({ page: '' }), page, pages)}
          <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить цены</button></div>` : html`<p class="empty-note">Товаров по этим условиям нет.</p>`}
      </form>
      <section class="card card--pad"><h2>Загрузить файл Excel</h2>
        <p class="muted">Выгрузите таблицу кнопкой «Выгрузить в Excel», поправьте в файле колонки «Закупка вручную», «Наценка, %» или «Ручная цена» и загрузите файл сюда. Остальные колонки не меняются.</p>
        <form class="heromedia__form" action="/admin/electronics/prices/import.xlsx" method="post" data-hero-upload data-max="${20 * 1024 * 1024}" data-csrf="${req.admin.csrf}">${req.adminCsrf}
          <label class="field">Файл (.xlsx)<input type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required data-hero-file></label>
          <button class="btn btn--primary" type="submit">Загрузить</button>
          <progress class="heromedia__progress" max="100" value="0" hidden data-hero-progress></progress>
          <p class="heromedia__msg heromedia__msg--report" role="status" data-hero-msg></p></form>
      </section>
      <section class="card card--pad"><h2>Вставить из Excel</h2>
        <p class="muted">Выгрузите таблицу (кнопка выше), поправьте колонки «Закупка вручную», «Наценка, %», «Ручная цена» и вставьте сюда выделенные в Excel ячейки (или текст CSV) вместе со строкой заголовка. Нужна колонка <code>id</code>; меняются только колонки, которые есть во вставке; пустая ячейка снимает значение.</p>
        <form method="post" action="/admin/electronics/prices/import">${req.adminCsrf}
          <label class="field field--wide"><span class="sr">Таблица</span><textarea name="data" rows="6" placeholder="id;Ручная цена&#10;123;99990"></textarea></label>
          <button class="btn" type="submit">Загрузить цены</button></form>
      </section>`;
    await render(req, res, 'electronics', { title: 'Таблица цен на электронику', body, wide: true, actions: html`<a class="btn btn--ghost btn--sm" href="/admin/electronics">К разделу «Электроника»</a>` }, status);
  }

  router.get('/electronics/prices', auth.require('eprices'), async (req, res, next) => { try { await pricesPage(req, res); } catch (e) { next(e); } });

  router.post('/electronics/prices', auth.require('eprices'), async (req, res, next) => {
    try {
      const ids = String(req.body.ids || '').split(',').map((x) => parseInt(x, 10)).filter((x) => Number.isInteger(x) && x > 0).slice(0, 200);
      const cur = new Map((await db.query(
        'SELECT e.id, e.title, p.buy_price, p.markup_pct, p.manual_price FROM webshop.ext_products e LEFT JOIN webshop.ext_prices p ON p.ext_id = e.id WHERE e.id = ANY($1) AND e.source = ANY($2::text[])',
        [ids, partner.sources])).rows.map((r) => [r.id, r]));
      const errors = [];
      const changes = [];
      for (const id of ids) {
        const c = cur.get(id);
        if (!c) continue;
        const b = parseNum(req.body[`buy_${id}`]);
        const m = parseNum(req.body[`mk_${id}`]);
        const p = parseNum(req.body[`man_${id}`]);
        const name = String(c.title).slice(0, 48);
        let bad = false;
        if (b.error || (b.value !== null && b.value > MAX_PRICE)) { errors.push(`${name}: Закупка: неверное число`); bad = true; }
        if (m.error || (m.value !== null && m.value > 300)) { errors.push(`${name}: Наценка: число от 0 до 300`); bad = true; }
        if (p.error || (p.value !== null && p.value > MAX_PRICE)) { errors.push(`${name}: Ручная цена: неверное число`); bad = true; }
        if (!bad && !(eq(c.buy_price, b.value) && eq(c.markup_pct, m.value) && eq(c.manual_price, p.value))) changes.push({ id, b: b.value, m: m.value, p: p.value });
      }
      if (errors.length) return pricesPage(req, res, { posted: req.body, errors, status: 422 });
      await applyChanges(changes, req.admin.user.name);
      res.flash('ok', changes.length ? `Сохранено товаров: ${changes.length}` : 'Изменений нет');
      const back = new URLSearchParams();
      for (const k of ['q', 'flt', 'type', 'page']) if (req.body[k]) back.set(k, String(req.body[k]).slice(0, 60));
      res.redirect(`/admin/electronics/prices${back.toString() ? '?' + back : ''}`);
    } catch (e) { next(e); }
  });

  // Все три поля пусты - строка не нужна; иначе вставка или обновление
  async function applyChanges(changes, who) {
    if (!changes.length) return;
    await db.tx(async (c) => {
      for (const x of changes) {
        if (x.b === null && x.m === null && x.p === null) { await c.query('DELETE FROM webshop.ext_prices WHERE ext_id = $1', [x.id]); continue; }
        await c.query(
          `INSERT INTO webshop.ext_prices (ext_id, buy_price, markup_pct, manual_price, updated_by, updated_at) VALUES ($1, $2, $3, $4, $5, NOW())
           ON CONFLICT (ext_id) DO UPDATE SET buy_price = EXCLUDED.buy_price, markup_pct = EXCLUDED.markup_pct, manual_price = EXCLUDED.manual_price, updated_by = EXCLUDED.updated_by, updated_at = NOW()`,
          [x.id, x.b, x.m, x.p, String(who || '').slice(0, 60)]);
      }
    });
    catalog.invalidate();
  }

  // Выгрузка таблицы цен с теми же условиями (поиск, наличие, тип): Excel (.xlsx) или CSV.
  // Колонки те же, что принимает «Загрузить из Excel»: id и цены можно поправить и вставить обратно.
  async function priceTable(req) {
    const g = await globalPct();
    const f = await priceFilter(req.query);
    const { rows } = await db.query(`SELECT e.id, e.title, e.brand, e.section, e.price, e.in_stock, p.buy_price, p.markup_pct, p.manual_price ${f.from} ORDER BY e.brand, e.title, e.id`, f.params);
    const head = ['id', 'Тип', 'Название', 'Бренд', 'Закупка партнёра', 'Закупка вручную', 'Наценка, %', 'Ручная цена', 'Цена на сайте', 'В наличии'];
    const n = (v) => (v === null || v === undefined || v === '' ? '' : Number(v));
    return { f, head, rows: rows.map((r) => [r.id, typeOf(f.byId, r), r.title, r.brand || detectBrand(r.title, r.section), n(r.price), n(r.buy_price), n(r.markup_pct), n(r.manual_price), priceOf(r, g), r.in_stock ? 'да' : 'нет']) };
  }
  const fileTag = (f) => ['elektronika-ceny', f.type ? f.type.toLowerCase().replace(/[^a-zа-яё0-9]+/gi, '-') : ''].filter(Boolean).join('-');

  router.get('/electronics/prices.xlsx', auth.require('eprices'), async (req, res, next) => {
    try {
      const t = await priceTable(req);
      res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileTag(t.f))}.xlsx`, 'Cache-Control': 'no-store' });
      res.send(writeXlsx([t.head, ...t.rows], { sheet: 'Цены', widths: [9, 20, 60, 14, 14, 14, 11, 13, 13, 10] }));
    } catch (e) { next(e); }
  });

  router.get('/electronics/prices.csv', auth.require('eprices'), async (req, res, next) => {
    try {
      const t = await priceTable(req);
      const lines = t.rows.map((r) => r.map((v) => (typeof v === 'number' ? numCsv(v) : v)).map(csvCell).join(';'));
      res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(fileTag(t.f))}.csv`, 'Cache-Control': 'no-store' });
      res.send('\uFEFF' + [t.head.join(';'), ...lines].join('\r\n') + '\r\n');
    } catch (e) { next(e); }
  });

  // Загрузка цен из таблицы: rows - [{ n, cells }], первая строка - заголовки. Нужна колонка id; меняются только колонки, которые есть
  async function importRows(rows, who) {
    if (!rows.length) return { error: 'Вставьте таблицу: первой строкой заголовки, нужна колонка id' };
    const head = rows[0].cells.map(norm);
    const find = (...keys) => head.findIndex((h) => keys.some((k) => h === k || h.startsWith(k)));
    const col = { id: head.findIndex((h) => h === 'id' || h === 'номер'), buy: find('закупкавручную', 'buy'), mk: find('наценка', 'markup'), man: find('ручнаяцена', 'manual') };
    if (col.id < 0) return { error: 'Нужна колонка id (номер товара из выгрузки)' };
    if (col.buy < 0 && col.mk < 0 && col.man < 0) return { error: 'В таблице нет колонок для изменения: «Закупка вручную», «Наценка, %» или «Ручная цена»' };
    const ids = rows.slice(1).map((r) => parseInt(r.cells[col.id], 10)).filter((x) => Number.isInteger(x) && x > 0);
    const cur = new Map((await db.query(
      'SELECT e.id, p.buy_price, p.markup_pct, p.manual_price FROM webshop.ext_products e LEFT JOIN webshop.ext_prices p ON p.ext_id = e.id WHERE e.id = ANY($1) AND e.source = ANY($2::text[])',
      [ids, partner.sources])).rows.map((r) => [r.id, r]));
    const errors = [];
    const changes = [];
    let ok = 0;
    for (const r of rows.slice(1)) {
      const raw = r.cells[col.id];
      const id = /^\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
      if (!Number.isInteger(id)) { errors.push(`строка ${r.n}: неверный номер`); continue; }
      const c = cur.get(id);
      if (!c) { errors.push(`строка ${r.n}: товара с номером ${id} нет`); continue; }
      const keepOld = (v) => ({ value: v === null || v === undefined ? null : Number(v) });
      const b = col.buy >= 0 ? parseNum(r.cells[col.buy]) : keepOld(c.buy_price);
      const m = col.mk >= 0 ? parseNum(r.cells[col.mk]) : keepOld(c.markup_pct);
      const p = col.man >= 0 ? parseNum(r.cells[col.man]) : keepOld(c.manual_price);
      if (b.error || m.error || p.error || (m.value !== null && m.value > 300) || [b.value, p.value].some((v) => v !== null && v > MAX_PRICE)) { errors.push(`строка ${r.n}: неверное число`); continue; }
      ok++;
      if (!(eq(c.buy_price, b.value) && eq(c.markup_pct, m.value) && eq(c.manual_price, p.value))) changes.push({ id, b: b.value, m: m.value, p: p.value });
      c.buy_price = b.value; c.markup_pct = m.value; c.manual_price = p.value;   // номер повторился: последняя строка главнее
    }
    await applyChanges(changes, who);
    return { ok, errors, text: `Обновлено товаров: ${ok}.${errors.length ? ' Не принято: ' + errors.slice(0, 8).join('; ') + (errors.length > 8 ? ` и ещё ${errors.length - 8}` : '') : ''}` };
  }

  router.post('/electronics/prices/import', auth.require('eprices'), async (req, res, next) => {
    try {
      const r = await importRows(parseTable(String(req.body.data || '').slice(0, 2_000_000)), req.admin.user.name);
      res.flash(r.error || r.errors.length ? 'err' : 'ok', r.error || r.text);
      res.redirect('/admin/electronics/prices');
    } catch (e) { next(e); }
  });

  // Тот же файл Excel (.xlsx), что выгружается кнопкой «Выгрузить в Excel», с исправленными ценами
  router.post('/electronics/prices/import.xlsx',
    express.raw({ type: () => true, limit: '20mb' }),
    (req, res, nx) => { req.upload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0); req.body = { _csrf: req.get('x-csrf-token') || '' }; nx(); },
    auth.require('eprices'),
    async (req, res, next) => {
      try {
        const table = readXlsx(req.upload);
        if (!table) return res.status(400).json({ error: 'Нужен файл Excel (.xlsx) из выгрузки таблицы цен' });
        const rows = table.map((cells, i) => ({ n: i + 1, cells: cells.map((v) => (v === null || v === undefined ? '' : String(v).trim())) })).filter((r) => r.cells.some(Boolean));
        const r = await importRows(rows, req.admin.user.name);
        if (r.error) return res.status(400).json({ error: r.error });
        res.json({ ok: true, report: r.text });
      } catch (e) { next(e); }
    });

  // ---------- Один товар у нескольких поставщиков ----------
  const srcTitle = (source) => (partner.get(source) || {}).name || source;
  const mergeCard = (req, e) => {
    const groups = catalog.mergeGroups || [];
    const pick = PICKS[e.pick] ? e.pick : 'max';
    const on = e.merge !== false;
    const hidden = groups.reduce((a, g) => a + g.members.length - 1, 0);
    return html`<section class="card card--pad">
      <h2>Один товар у нескольких поставщиков</h2>
      <p class="muted">Если один и тот же товар (модель, память, цвет, SIM/eSIM, размер ремешка) есть у нескольких поставщиков, на сайте он показывается один раз.
        Какого поставщика показывать - выберите ниже. Учитываются только поставщики, у которых товар сейчас в наличии: пропал у выбранного - сайт сам покажет следующего.
        Цены сверяются при каждом обновлении каталогов поставщиков. Ссылки и корзины покупателей при смене поставщика не ломаются.</p>
      <form method="post" action="/admin/electronics/merge" class="mform__grid">${req.adminCsrf}
        <label class="check field--wide"><input type="checkbox" name="merge" ${on ? 'checked' : ''}><span>Показывать одинаковые товары один раз</span></label>
        <fieldset class="field--wide apmode"><legend>Какую цену показывать</legend>
          ${Object.entries(PICKS).map(([k, t]) => html`<label class="check"><input type="radio" name="pick" value="${k}" ${pick === k ? 'checked' : ''}><span><b>${t[0].toUpperCase() + t.slice(1)}</b>${k === 'max' ? ' - поставщик с самой высокой ценой' : k === 'min' ? ' - поставщик с самой низкой ценой' : ' - средняя цена поставщиков (карточка товара - от поставщика с ценой ближе к средней)'}</span></label>`)}
        </fieldset>
        <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button></div>
      </form>
      ${on ? html`<p>Сейчас одинаковых товаров у разных поставщиков: <b>${num(groups.length)}</b>, скрыто копий: <b>${num(hidden)}</b>.</p>
      ${groups.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Товар на сайте</th><th>Поставщики и цены (с наценкой)</th><th>На сайте</th></tr></thead><tbody>
        ${groups.slice(0, 100).map((g) => html`<tr><td><a href="/p/${g.shown.slug}" target="_blank" rel="noopener">${g.shown.title}</a></td>
          <td>${g.members.map((m, i) => html`${i ? html`<br>` : ''}${m === g.shown ? html`<b>✓ ${srcTitle(m.ext.source)}: ${rub(m.price)}</b>` : html`${srcTitle(m.ext.source)}: ${rub(m.price)}`}${m.inStock ? '' : html` <span class="muted">(нет в наличии)</span>`}`)}</td>
          <td><b>${rub(g.shown.price)}</b></td></tr>`)}
      </tbody></table></div>${groups.length > 100 ? html`<p class="muted">Показаны первые 100 из ${num(groups.length)}.</p>` : ''}` : html`<p class="empty-note">Одинаковых товаров у разных поставщиков сейчас нет.</p>`}` : ''}
    </section>`;
  };

  router.post('/electronics/merge', auth.require('electronics'), async (req, res, next) => {
    try {
      const cur = (await settings.get()).electronics || {};
      const pick = PICKS[req.body.pick] ? req.body.pick : 'max';
      await settings.set({ electronics: { ...cur, merge: req.body.merge === 'on', pick } });
      catalog.invalidate();
      res.flash('ok', req.body.merge === 'on' ? `Сохранено: одинаковые товары - один раз, цена: ${PICKS[pick]}` : 'Сохранено: одинаковые товары показываются у каждого поставщика');
      res.redirect('/admin/electronics');
    } catch (e) { next(e); }
  });

  router.get('/electronics', auth.require('electronics'), async (req, res, next) => {
    try {
      const sts = await Promise.all(partner.list.map((p) => p.status()));
      const s = await settings.get();
      await catalog.ensure();
      const ws = pricewatch ? await pricewatch.stats().catch(() => null) : null;   // подписки покупателей на снижение цены и поступление
      const chip = (cls, text) => html`<span class="chip ${cls}">${text}</span>`;
      const card = (st) => {
        const l = st.listing;
        return html`<section class="card card--pad">
        <header class="card__h"><div><h2>Каталог: ${st.name}</h2>
          <p class="muted">Ассортимент, цены, наличие и фото электроники подтягиваются с сайта поставщика и показываются в разделе «Электроника». Заказы на такие товары приходят вам обычным порядком, а передать их поставщику нужно самим: в заказе они помечены.</p></div></header>
        <p>${st.enabled ? chip('chip--green', 'синхронизация включена') : chip('chip--gray', 'синхронизация выключена')}
          ${st.running === 'listing' ? chip('chip--blue', 'идёт обход каталога') : st.running === 'details' ? chip('chip--blue', 'идёт загрузка карточек') : st.running === 'images' ? chip('chip--blue', 'идёт проверка снимков') : ''}</p>
        <dl class="facts">
          <dt>Товаров в каталоге</dt><dd>${num(st.total)}, в наличии ${num(st.in_stock)}</dd>
          ${st.bySitemap && st.found > st.total ? html`<dt>Найдено адресов на сайте</dt><dd>${num(st.found)} (цены и фото загружаются из карточек порциями: за минуту примерно ${num(st.perMinute)} товаров; часть адресов - разделы и снятые с продажи товары, их на сайте не будет)</dd>` : ''}
          ${st.byFeed ? '' : html`<dt>С описанием и крупными фото</dt><dd>${num(st.with_details)} из ${num(st.total)} (остальные догружаются в фоне)</dd>`}
          ${st.bySitemap ? html`<dt>Цена и наличие проверены за сутки</dt><dd>${num(st.fresh_day)} из ${num(st.total)} (каждая карточка перечитывается раз в ${num(st.detailHours)} ч, перед заказом цена проверяется ещё раз)</dd>` : ''}
          ${st.byFeed ? html`<dt>Прайс-файл</dt><dd>${st.feedSet ? 'ссылка задана, файл перечитывается раз в 6 часов' : html`ссылка не задана: сайт магазина закрыт проверкой «вы не робот», товары можно получать только по прайс-файлу (YML). Попросите у магазина ссылку и впишите её на сервере в <code>.env</code>: <code>STORE77_FEED_URL=ссылка</code>`}</dd>` : ''}
          <dt>Последний обход каталога</dt><dd>${l && l.finishedAt ? html`${fmt.dateTime(l.finishedAt)}: ${st.bySitemap ? `адресов ${num(l.items)}` : st.byFeed ? `товаров в файле ${num(l.items)}` : `страниц ${num(l.pages)}, товаров ${num(l.items)}`}` : 'ещё не было'}</dd>
          ${st.scans ? html`<dt>Снимки с логотипом</dt><dd>${st.photos_hidden ? html`скрыто ${num(st.photos_hidden)} (товаров ${num(st.products_hidden)}); ищется ${st.scans}, проверка идёт в фоне по одному товару в минуту.${st.no_photo ? html` Без единого чистого снимка осталось ${num(st.no_photo)}: на сайте такие товары не показываются.` : ''}` : html`ищется ${st.scans}; проверка идёт в фоне по одному товару в минуту, пока ничего не найдено.`}</dd>` : ''}
          ${l && l.error ? html`<dt>Ошибка обхода</dt><dd class="warn">${l.error}</dd>` : ''}
          <dt>Источник</dt><dd><a href="${st.baseUrl}" target="_blank" rel="noopener">${st.baseUrl}</a></dd>
        </dl>
        ${st.enabled ? html`<form method="post" action="/admin/electronics/sync">${req.adminCsrf}<input type="hidden" name="source" value="${st.source}"><button class="btn" type="submit" ${st.running ? 'disabled' : ''}>Обновить каталог сейчас</button>
          <span class="muted">Сайт поставщика опрашивается с паузами, поэтому полная загрузка занимает от нескольких минут до нескольких часов.</span></form>` : st.byFeed && !st.feedSet ? '' : html`<p class="muted">Включение: на сервере в <code>.env</code> уберите <code>${st.flag}=off</code> (или задайте <code>${st.flag}=on</code>) и пересоздайте контейнер.</p>`}
      </section>`;
      };
      await catalog.ensure().catch(() => {});
      const stopCount = (catalog.allModels || []).filter((m) => m.hideReason === 'stop').length;   // скрыто стоп-листом брендов
      const body = html`
      ${sts.map(card)}
      <section class="card card--pad">
        <h2>Цены</h2>
        <p><a class="btn" href="/admin/electronics/avito">Авито: сверка цен</a> <span class="muted">Загрузите файл автозагрузки Авито: цены станут как на сайте, плюс отчёт - что изменилось, что не тронуто и чего нет на Авито.</span></p>
        <p><a class="btn" href="/admin/electronics/export">Выгрузка для Авито (Excel)</a> <span class="muted">Позиции по категориям и брендам: все характеристики, цвет, цена сайта и цена для Авито.</span></p>
        ${can(req.admin.user.role, 'eprices') ? html`<p><a class="btn btn--primary" href="/admin/electronics/prices">Таблица цен: закупка, наценка, ручная цена</a> <span class="muted">Правьте цены каждого товара вручную, выгружайте и загружайте таблицу из Excel.</span></p>` : ''}
        <p class="muted">Цена на сайте берётся у поставщика. Если вам нужна наценка, задайте её в процентах: она добавляется к цене поставщика и округляется вверх до 10 ₽. Скидка (зачёркнутая цена) тоже пересчитывается. Наценка одна на все источники; для отдельного товара её можно задать в таблице цен.</p>
        <form method="post" action="/admin/electronics/markup" class="mform__grid">${req.adminCsrf}
          <label class="field">Наценка к цене поставщика, %<input name="markupPct" inputmode="decimal" value="${(s.electronics || {}).markupPct || 0}" maxlength="5"></label>
          <label class="field">Гарантия на электронику <small class="muted">(под ценой: «Гарантия …»; пусто - не показывать)</small><input name="warranty" value="${(s.electronics || {}).warranty || ''}" maxlength="40" placeholder="1 год"></label>
          <label class="field">Возврат, дней <small class="muted">(под ценой: «Возврат N дней»)</small><input name="returnDays" inputmode="numeric" value="${(s.electronics || {}).returnDays || 7}" maxlength="3"></label>
          <label class="check field--wide"><input type="checkbox" name="showOldPrice" ${(s.electronics || {}).showOldPrice ? 'checked' : ''}><span>Показывать зачёркнутую цену поставщика как скидку <small class="muted">(у поставщиков зачёркнутая цена стоит почти у каждого товара; включайте, только если уверены, что это настоящая скидка)</small></span></label>
          <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button></div>
        </form>
      </section>
      <section class="card card--pad">
        <h2>Не показывать бренды</h2>
        <p class="muted">Товары этих брендов не появятся на сайте, в Telegram-канале и в карте сайта, даже если поставщик их выложит. Бренд ищется в названии товара целым словом, без учёта регистра. Несколько брендов - через запятую.</p>
        <form method="post" action="/admin/electronics/stop" class="mform__grid">${req.adminCsrf}
          <label class="field field--wide">Бренды<input name="stopBrands" value="${(Array.isArray((s.electronics || {}).stopBrands) ? s.electronics.stopBrands : DEFAULT_STOP_BRANDS).join(', ')}" maxlength="500" placeholder="PITAKA, другой бренд"></label>
          <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button>${stopCount ? html` <span class="muted">Сейчас скрыто товаров: ${num(stopCount)}</span>` : ''}</div>
        </form>
      </section>
      ${mergeCard(req, s.electronics || {})}
      ${ws ? html`<section class="card card--pad"><h2>Подписки покупателей</h2>
        <p class="muted">В карточке товара покупатель может попросить сообщить, когда товар подешевеет или снова появится в наличии. Уведомление приходит один раз: в Telegram (если покупатель вошёл через Telegram) или письмом (нужна настроенная почта SMTP).</p>
        <dl class="facts"><dt>Ждут снижения цены</dt><dd>${num(ws.price)}</dd><dt>Ждут поступления</dt><dd>${num(ws.stock)}</dd><dt>Отправлено за неделю</dt><dd>${num(ws.sent_week)}</dd>
        ${ws.failed ? html`<dt>Не удалось отправить</dt><dd class="warn">${num(ws.failed)} (5 попыток; проверьте настройки почты)</dd>` : ''}</dl></section>` : ''}`;
      await render(req, res, 'electronics', { title: 'Электроника', body });
    } catch (e) { next(e); }
  });

  router.post('/electronics/sync', auth.require('electronics'), async (req, res, next) => {
    try {
      const only = partner.sources.includes(req.body.source) ? req.body.source : '';
      const started = partner.syncNow(only);
      const svc = only ? partner.get(only) : partner;
      res.flash(started ? 'ok' : 'err', started ? 'Обход каталога запущен: товары появляются на сайте по мере загрузки' : svc.enabled() ? 'Обход уже идёт' : 'Синхронизация выключена');
      res.redirect('/admin/electronics');
    } catch (e) { next(e); }
  });

  router.post('/electronics/stop', auth.require('electronics'), async (req, res, next) => {
    try {
      const list = [...new Set(String(req.body.stopBrands || '').split(/[,;\n]/).map((w) => w.trim().replace(/\s+/g, ' ').slice(0, 60)).filter((w) => w.length >= 2))].slice(0, 50);
      await settings.set({ electronics: { ...((await settings.get()).electronics || {}), stopBrands: list } });
      catalog.invalidate();
      res.flash('ok', list.length ? `Не показываем: ${list.join(', ')}` : 'Стоп-лист брендов пуст');
      res.redirect('/admin/electronics');
    } catch (e) { next(e); }
  });

  router.post('/electronics/markup', auth.require('electronics'), async (req, res, next) => {
    try {
      const v = parseFloat(String(req.body.markupPct || '0').replace(',', '.'));
      if (!Number.isFinite(v) || v < 0 || v > 100) res.flash('err', 'Наценка: число от 0 до 100');
      else { await settings.set({ electronics: { ...((await settings.get()).electronics || {}), markupPct: Math.round(v * 100) / 100, showOldPrice: req.body.showOldPrice === 'on', warranty: String(req.body.warranty || '').trim().slice(0, 40), returnDays: Math.min(Math.max(parseInt(req.body.returnDays, 10) || 7, 1), 365) } }); catalog.invalidate(); res.flash('ok', 'Наценка сохранена'); }
      res.redirect('/admin/electronics');
    } catch (e) { next(e); }
  });
};

module.exports.parseTable = parseTable;
