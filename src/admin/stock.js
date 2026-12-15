'use strict';
// Раздел «Склады»: по каждому складу приложения «Склад» - какие позиции с остатком выложены на сайт, какие нет и почему,
// без фото, без цены; выгрузка в Excel по тем же условиям (src/stockreport.js).
const { html } = require('../html');
const { rub, num, clampInt } = require('../util');
const { splitSku } = require('../model');
const { writeXlsx } = require('../xlsx');
const { stockRows, buildReport, STATUS, ISSUES } = require('../stockreport');
const { msReport, MS_ISSUES } = require('../moysklad');
const { pager } = require('./layout');
const { can } = require('./auth');

const PAGE = 100;

// Причины скрытия модели на сайте - для отчёта МойСклад
const HIDE = { stop: 'бренд в стоп-листе', manual: 'скрыта вручную', no_photo: 'на сайте нет фото', no_price: 'на сайте нет цены', note_only: 'все размеры с пометками', merged: 'склеен с другим товаром' };

module.exports = function mount({ db, auth, render, router, catalog, moysklad, fmt }) {
  // Вкладки раздела: склады приложения «Склад» и склады МойСклад
  const tabs = (cur) => html`<nav class="filters" aria-label="Источник">
    <a class="btn btn--sm ${cur === 'site' ? 'btn--primary' : 'btn--ghost'}" href="/admin/stock">Приложение «Склад»</a>
    <a class="btn btn--sm ${cur === 'ms' ? 'btn--primary' : 'btn--ghost'}" href="/admin/stock/ms">МойСклад</a></nav>`;
  const chip = (cls, text) => html`<span class="chip ${cls}">${text}</span>`;
  const filters = (qy) => ({ wh: clampInt(qy.wh, 0, 1e9, 0) || '', issue: Object.prototype.hasOwnProperty.call(ISSUES, String(qy.issue || '')) ? String(qy.issue || '') : '', q: String(qy.q || '').slice(0, 100) });
  const qs = (f, extra = {}) => new URLSearchParams(Object.entries({ ...f, ...extra }).filter(([, v]) => v !== '' && v != null)).toString();
  const report = async (f) => { await catalog.ensure(); return buildReport(await stockRows(db), catalog.byKey || new Map(), f); };

  router.get('/stock', auth.require('stock'), async (req, res, next) => {
    try {
      const f = filters(req.query);
      const { summary, list } = await report(f);
      const page = clampInt(req.query.page, 1, 1e6, 1);
      const pages = Math.max(1, Math.ceil(list.length / PAGE));
      const shown = list.slice((page - 1) * PAGE, page * PAGE);
      const link = (extra) => `/admin/stock?${qs(f, { page: '', ...extra })}`;
      const body = html`${tabs('site')}
      <section class="card card--pad">
        <p class="muted">Все позиции с остатком на складах приложения «Склад» и что с ними на сайте. Позиция - артикул с размером.
          Нажмите на цифру, чтобы открыть список; выгрузка в Excel - по выбранным условиям.</p>
        ${summary.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Склад</th><th>Позиций</th><th>Пар/штук</th><th>Моделей</th><th>Выложено</th><th>Не выложено</th><th>Без фото</th><th>Без цены</th></tr></thead><tbody>
          ${summary.map((w) => html`<tr><td><a href="${link({ wh: w.id, issue: '' })}"><b>${w.name}</b></a></td><td>${num(w.positions)}</td><td>${num(w.pairs)}</td>
            <td>${num(w.models)} <span class="muted">(на сайте ${num(w.shownModels)})</span></td>
            <td><a href="${link({ wh: w.id, issue: 'shown' })}">${num(w.shown)}</a></td>
            <td>${w.notShown ? html`<a class="warn" href="${link({ wh: w.id, issue: 'notshown' })}">${num(w.notShown)}</a>` : '0'}</td>
            <td>${w.noPhoto ? html`<a href="${link({ wh: w.id, issue: 'nophoto' })}">${num(w.noPhoto)}</a>` : '0'}</td>
            <td>${w.noPrice ? html`<a href="${link({ wh: w.id, issue: 'noprice' })}">${num(w.noPrice)}</a>` : '0'}</td></tr>`)}
        </tbody></table></div>` : html`<p class="empty-note">На складах нет позиций с остатком.</p>`}
      </section>
      <section class="card card--pad">
        <form method="get" action="/admin/stock" class="filters">
          <select name="wh" data-autosubmit aria-label="Склад"><option value="">Все склады</option>${summary.map((w) => html`<option value="${w.id}" ${Number(f.wh) === w.id ? 'selected' : ''}>${w.name}</option>`)}</select>
          <select name="issue" data-autosubmit aria-label="Что показать">${Object.entries(ISSUES).map(([k, t]) => html`<option value="${k}" ${f.issue === k ? 'selected' : ''}>${t}</option>`)}</select>
          <input type="search" name="q" value="${f.q}" placeholder="Артикул или название" aria-label="Поиск">
          <button class="btn btn--sm" type="submit">Показать</button>
          <a class="btn btn--sm btn--primary" href="/admin/stock.xlsx?${qs(f)}">Выгрузить в Excel (${num(list.length)})</a>
        </form>
        ${shown.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Склад</th><th>Артикул</th><th>Название</th><th>Остаток</th><th>Цена</th><th>Фото</th><th>На сайте</th></tr></thead><tbody>
          ${shown.map((x) => html`<tr><td>${x.warehouse}</td><td><code>${x.sku}</code></td>
            <td>${x.model ? html`<a href="/admin/products/item?key=${encodeURIComponent(x.model.key)}">${x.name || x.model.title}</a>` : x.name || html`<span class="muted">—</span>`}</td>
            <td>${num(x.qty)}</td><td>${x.price > 0 ? rub(x.price) : html`<span class="warn">нет</span>`}</td>
            <td>${x.photo ? 'есть' : html`<span class="warn">нет</span>`}</td>
            <td>${x.status === 'shown' ? html`${chip('chip--green', 'да')} <a class="link" href="/p/${x.model.slug}" target="_blank" rel="noopener">открыть</a>` : chip('chip--gray', STATUS[x.status] || x.status)}</td></tr>`)}
        </tbody></table></div>
        ${pager('/admin/stock?' + qs(f), page, pages)}` : html`<p class="empty-note">По этим условиям позиций нет.</p>`}
      </section>
      ${can(req.admin.user.role, 'products') ? (() => {
        const whName = f.wh ? (summary.find((w) => w.id === Number(f.wh)) || {}).name || '' : '';
        return html`<section class="card card--pad" id="upload">
        <h2>Загрузить исправленный файл${whName ? html` - склад «${whName}»` : ''}</h2>
        <ol class="muted">
          <li>Выберите склад и что исправлять (например, «Без названия» или «Без цены») и нажмите «Выгрузить в Excel».</li>
          <li>В файле впишите <b>Название</b> (полностью: «Кроссовки Nike Air Max 90 Triple White») и/или <b>Цену</b>. Заголовки колонок не меняйте.</li>
          <li>Загрузите файл сюда. ${whName ? html`Применятся только строки склада «${whName}».` : 'Выбран «Все склады» - применятся строки всех складов из файла.'}</li>
        </ol>
        <p class="muted">Название сохраняется на сайте (приложение «Склад» не меняется) и задаётся только моделям, у которых на складе вместо названия артикул.
          Цена - одна на модель, для всех её размеров${can(req.admin.user.role, 'catprices') ? '' : '; менять цены склада может только владелец'}. Товар с названием, ценой и фото сразу появится на сайте.</p>
        <form class="heromedia__form" action="/admin/products/import${whName ? `?wh=${encodeURIComponent(whName)}` : ''}" method="post" data-hero-upload data-max="${20 * 1024 * 1024}" data-csrf="${req.admin.csrf}">${req.adminCsrf}
          <label class="field">Файл из этого раздела (.xlsx)<input type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required data-hero-file></label>
          <input type="checkbox" name="prices" checked hidden data-upload-flag>
          <button class="btn btn--primary" type="submit">Загрузить</button>
          <progress class="heromedia__progress" max="100" value="0" hidden data-hero-progress></progress>
          <p class="heromedia__msg heromedia__msg--report" role="status" data-hero-msg></p></form>
      </section>`;
      })() : ''}`;
      await render(req, res, 'stock', { title: 'Склады', body, wide: true });
    } catch (e) { next(e); }
  });

  router.get('/stock.xlsx', auth.require('stock'), async (req, res, next) => {
    try {
      const f = filters(req.query);
      const { list } = await report(f);
      const rows = [['Склад', 'Артикул', 'Модель (код)', 'Размер', 'Название', 'Остаток', 'Цена', 'Цена на сайте', 'Фото', 'На сайте', 'Ссылка']];
      for (const x of list) {
        const { key, size } = splitSku(x.sku);
        rows.push([x.warehouse, x.sku, key, size || '', x.name, x.qty, x.price || '', x.status === 'shown' ? x.sitePrice : '', x.photo ? 'есть' : 'нет',
          x.status === 'shown' ? 'да' : `нет: ${STATUS[x.status] || x.status}`, x.status === 'shown' && x.model ? `${req.protocol}://${req.get('host')}/p/${x.model.slug}` : '']);
      }
      const day = new Date().toISOString().slice(0, 10);
      const tag = ['sklady', f.wh ? `sklad${f.wh}` : '', f.issue].filter(Boolean).join('-');
      res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${tag}-${day}.xlsx"`, 'Cache-Control': 'no-store' });
      res.send(writeXlsx(rows, { sheet: 'Склады', widths: [18, 22, 18, 8, 48, 9, 11, 12, 7, 34, 40] }));
    } catch (e) { next(e); }
  });

  // ---------- МойСклад ----------
  const msFilters = (qy) => ({ store: /^[0-9a-f-]{36}$/i.test(String(qy.store || '')) ? String(qy.store) : '', issue: Object.prototype.hasOwnProperty.call(MS_ISSUES, String(qy.issue || '')) ? String(qy.issue || '') : '', q: String(qy.q || '').slice(0, 100) });
  const msData = async () => { await catalog.ensure(); return moysklad && moysklad.enabled() ? moysklad.ensure() : null; };

  router.get('/stock/ms', auth.require('stock'), async (req, res, next) => {
    try {
      const f = msFilters(req.query);
      if (!moysklad || !moysklad.enabled()) {
        const body = html`${tabs('ms')}<section class="card card--pad"><h2>МойСклад не подключён</h2>
          <p>Чтобы видеть здесь склады и товары из МойСклад, на сервере в файле <code>.env</code> нужна строка <code>MOYSKLAD_TOKEN=...</code> - токен доступа к API.</p>
          <ol><li>В МойСклад откройте <b>Настройки</b> (шестерёнка) → <b>Токены</b> → <b>Создать токен</b>. Лучше от отдельного сотрудника с правом только на просмотр товаров и складов.</li>
          <li>На сервере: <code>cd web</code>, <code>nano .env</code>, добавьте строку <code>MOYSKLAD_TOKEN=</code> и после знака = вставьте токен; сохраните (Ctrl+O, Enter, Ctrl+X).</li>
          <li>Пересоберите сайт: <code>sudo docker compose up -d --build shop</code>.</li></ol>
          <p class="muted">Сайт только читает МойСклад: ничего там не меняет.</p></section>`;
        return render(req, res, 'stock', { title: 'Склады: МойСклад', body, wide: true });
      }
      const data = await msData();
      const st = moysklad.status();
      if (!data) {
        const body = html`${tabs('ms')}<section class="card card--pad"><h2>МойСклад</h2>
          <p class="warn">${st.error ? `Не удалось получить данные: ${st.error}` : 'Данные ещё загружаются, обновите страницу через минуту.'}</p>
          <form method="post" action="/admin/stock/ms/refresh">${req.adminCsrf}<button class="btn" type="submit">Попробовать снова</button></form></section>`;
        return render(req, res, 'stock', { title: 'Склады: МойСклад', body, wide: true });
      }
      const { summary, list } = msReport(data, catalog.allModels || [], f, HIDE);
      const page = clampInt(req.query.page, 1, 1e6, 1);
      const pages = Math.max(1, Math.ceil(list.length / PAGE));
      const shown = list.slice((page - 1) * PAGE, page * PAGE);
      const link = (extra) => `/admin/stock/ms?${qs(f, { page: '', ...extra })}`;
      const body = html`${tabs('ms')}
      <section class="card card--pad">
        <p class="muted">Товары с остатком на складах МойСклад и есть ли они на сайте. Товар сайта находится по коду или артикулу МойСклад (как артикул на складе сайта), иначе по названию.
          Данные МойСклад обновлены ${fmt.dateTime(new Date(st.at))}${st.running ? ' (сейчас обновляются)' : ''}${st.error ? html`, <span class="warn">последняя попытка: ${st.error}</span>` : ''}.</p>
        <form method="post" action="/admin/stock/ms/refresh" class="filters">${req.adminCsrf}<button class="btn btn--sm" type="submit" ${st.running ? 'disabled' : ''}>Обновить из МойСклад</button></form>
        ${summary.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Склад МойСклад</th><th>Позиций</th><th>Штук</th><th>Выложено</th><th>Не выложено</th><th>Нет на сайте совсем</th><th>Без фото</th><th>Без цены</th></tr></thead><tbody>
          ${summary.map((w) => html`<tr><td><a href="${link({ store: w.id, issue: '' })}"><b>${w.name}</b></a></td><td>${num(w.positions)}</td><td>${num(w.qty)}</td>
            <td><a href="${link({ store: w.id, issue: 'shown' })}">${num(w.shown)}</a></td>
            <td>${w.notShown ? html`<a class="warn" href="${link({ store: w.id, issue: 'notshown' })}">${num(w.notShown)}</a>` : '0'}</td>
            <td>${w.notFound ? html`<a href="${link({ store: w.id, issue: 'notfound' })}">${num(w.notFound)}</a>` : '0'}</td>
            <td>${w.noPhoto ? html`<a href="${link({ store: w.id, issue: 'nophoto' })}">${num(w.noPhoto)}</a>` : '0'}</td>
            <td>${w.noPrice ? html`<a href="${link({ store: w.id, issue: 'noprice' })}">${num(w.noPrice)}</a>` : '0'}</td></tr>`)}
        </tbody></table></div>` : html`<p class="empty-note">На складах МойСклад нет товаров с остатком.</p>`}
      </section>
      <section class="card card--pad">
        <form method="get" action="/admin/stock/ms" class="filters">
          <select name="store" data-autosubmit aria-label="Склад"><option value="">Все склады</option>${summary.map((w) => html`<option value="${w.id}" ${f.store === w.id ? 'selected' : ''}>${w.name}</option>`)}</select>
          <select name="issue" data-autosubmit aria-label="Что показать">${Object.entries(MS_ISSUES).map(([k, t]) => html`<option value="${k}" ${f.issue === k ? 'selected' : ''}>${t}</option>`)}</select>
          <input type="search" name="q" value="${f.q}" placeholder="Название, код или артикул" aria-label="Поиск">
          <button class="btn btn--sm" type="submit">Показать</button>
          <a class="btn btn--sm btn--primary" href="/admin/stock/ms.xlsx?${qs(f)}">Выгрузить в Excel (${num(list.length)})</a>
        </form>
        ${shown.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Склад</th><th>Код / артикул</th><th>Название в МойСклад</th><th>Остаток</th><th>Цена</th><th>Фото</th><th>На сайте</th></tr></thead><tbody>
          ${shown.map((x) => html`<tr><td>${x.store}</td><td><code>${x.code || '—'}</code>${x.article ? html`<br><small class="muted">${x.article}</small>` : ''}</td><td>${x.name}</td>
            <td>${num(x.qty)}</td><td>${x.price > 0 ? rub(x.price) : html`<span class="warn">нет</span>`}</td><td>${x.photos ? num(x.photos) : html`<span class="warn">нет</span>`}</td>
            <td>${x.status === 'shown' ? html`${chip('chip--green', 'да')} <a class="link" href="/p/${x.model.slug}" target="_blank" rel="noopener">открыть</a>` : x.model ? html`${chip('chip--amber', x.why)} <a class="link" href="/admin/products/item?key=${encodeURIComponent(x.model.key)}">товар</a>` : chip('chip--gray', x.why)}</td></tr>`)}
        </tbody></table></div>
        ${pager('/admin/stock/ms?' + qs(f), page, pages)}` : html`<p class="empty-note">По этим условиям позиций нет.</p>`}
      </section>`;
      await render(req, res, 'stock', { title: 'Склады: МойСклад', body, wide: true });
    } catch (e) { next(e); }
  });

  router.post('/stock/ms/refresh', auth.require('stock'), async (req, res, next) => {
    try {
      if (!moysklad || !moysklad.enabled()) { res.flash('err', 'МойСклад не подключён: нет MOYSKLAD_TOKEN'); return res.redirect('/admin/stock/ms'); }
      const r = await Promise.race([moysklad.refresh(), new Promise((ok) => { const t = setTimeout(() => ok(undefined), 20_000); t.unref(); })]);
      const st = moysklad.status();
      res.flash(st.error && r !== undefined && !r ? 'err' : 'ok', r === undefined ? 'Обновление идёт в фоне, обновите страницу через минуту' : st.error && !r ? `Не получилось: ${st.error}` : 'Данные МойСклад обновлены');
      res.redirect('/admin/stock/ms');
    } catch (e) { next(e); }
  });

  router.get('/stock/ms.xlsx', auth.require('stock'), async (req, res, next) => {
    try {
      const f = msFilters(req.query);
      const data = await msData();
      if (!data) { res.flash('err', 'Нет данных МойСклад'); return res.redirect('/admin/stock/ms'); }
      const { list } = msReport(data, catalog.allModels || [], f, HIDE);
      const rows = [['Склад МойСклад', 'Код', 'Артикул', 'Название', 'Остаток', 'Цена МойСклад', 'Фото МойСклад', 'На сайте', 'Найден по', 'Товар на сайте', 'Цена на сайте', 'Ссылка']];
      for (const x of list) {
        rows.push([x.store, x.code, x.article, x.name, x.qty, x.price || '', x.photos || 'нет', x.status === 'shown' ? 'да' : `нет: ${x.why}`, x.by,
          x.model ? x.model.fullName || x.model.title : '', x.model && x.model.price ? x.model.price : '', x.status === 'shown' ? `${req.protocol}://${req.get('host')}/p/${x.model.slug}` : '']);
      }
      const day = new Date().toISOString().slice(0, 10);
      res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="moysklad-${f.issue || 'vse'}-${day}.xlsx"`, 'Cache-Control': 'no-store' });
      res.send(writeXlsx(rows, { sheet: 'МойСклад', widths: [20, 14, 14, 48, 9, 12, 10, 36, 14, 40, 12, 40] }));
    } catch (e) { next(e); }
  });
};
