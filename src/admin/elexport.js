'use strict';
// «Электроника» → «Выгрузка для Авито»: позиции электроники с сайта в Excel по категориям, брендам, источникам и наличию,
// со всеми характеристиками, ценой сайта и ценой для Авито (src/elexport.js).
const { html } = require('../html');
const { num, rub } = require('../util');
const { writeXlsx } = require('../xlsx');
const { parseFilter, pick, rows, counts, avitoPrice, SPEC_COLS } = require('../elexport');

module.exports = function mount({ auth, render, router, catalog, cfg }) {
  // Адрес выгрузки с теми же фильтрами
  const qs = (f) => {
    const p = new URLSearchParams();
    for (const t of f.types) p.append('type', t);
    for (const b of f.brands) p.append('brand', b);
    for (const s of f.sources) p.append('src', s);
    if (f.stock === 'all') p.set('stock', 'all');
    if (f.q) p.set('q', f.q);
    if (f.pct) p.set('pct', String(f.pct));
    if (f.round !== 10) p.set('round', String(f.round));
    return p.toString();
  };
  const checks = (name, entries, chosen) => html`<div class="apchecks">${entries.map(([v, n]) => html`<label class="check"><input type="checkbox" name="${name}" value="${v}" ${chosen.map((x) => x.toLowerCase()).includes(String(v).toLowerCase()) ? 'checked' : ''}><span>${v} <small class="muted">${num(n)}</small></span></label>`)}</div>`;
  const baseUrl = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;

  router.get('/electronics/export', auth.require('electronics'), async (req, res, next) => {
    try {
      await catalog.ensure();
      const f = parseFilter(req.query);
      const models = catalog.models || [];
      const list = pick(models, f);
      const c = counts(models, f);
      const sample = list.slice(0, 30);
      const body = html`
      <section class="card card--pad">
        <p class="muted">Выгрузка позиций электроники с сайта в Excel - например, чтобы обновить цены на Авито. В таблице: категория, бренд, название,
          все характеристики (${SPEC_COLS.map((x) => x.title.toLowerCase()).join(', ')}), цена на сайте, цена для Авито, наличие, ссылка на товар и фото.
          Отметьте нужное и нажмите «Выгрузить». Ничего не отмечено - выгружается всё.</p>
        <form method="get" action="/admin/electronics/export" class="mform__grid">
          <fieldset class="field--wide"><legend>Категории</legend>${checks('type', c.types, f.types)}</fieldset>
          <fieldset class="field--wide"><legend>Бренды</legend>${checks('brand', c.brands, f.brands)}</fieldset>
          <fieldset><legend>Откуда товар</legend>${checks('src', c.sources, f.sources)}</fieldset>
          <fieldset><legend>Наличие</legend>
            <label class="check"><input type="radio" name="stock" value="in" ${f.stock === 'in' ? 'checked' : ''}><span>Только в наличии</span></label>
            <label class="check"><input type="radio" name="stock" value="all" ${f.stock === 'all' ? 'checked' : ''}><span>Все, и нет в наличии</span></label></fieldset>
          <label class="field">Поиск по названию<input name="q" value="${f.q}" maxlength="80" placeholder="например, iPhone 17 Pro"></label>
          <label class="field">Наценка для Авито, %<input name="pct" type="number" step="0.5" min="-90" max="300" value="${f.pct || ''}" placeholder="0 - как на сайте"></label>
          <label class="field">Округлять цену Авито вверх до<select name="round">${[1, 10, 50, 100, 500, 1000].map((r) => html`<option value="${r}" ${f.round === r ? 'selected' : ''}>${r === 1 ? 'без округления' : `${num(r)} ₽`}</option>`)}</select></label>
          <div class="mform__foot field--wide"><button class="btn" type="submit">Показать</button>
            <a class="btn btn--primary" href="/admin/electronics/export.xlsx?${qs(f)}">Выгрузить в Excel (${num(list.length)})</a>
            <a class="btn btn--ghost" href="/admin/electronics/export">Сбросить</a></div>
        </form>
      </section>
      <section class="card card--pad"><h2>Что попадёт в таблицу: ${num(list.length)}</h2>
        ${sample.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Категория</th><th>Бренд</th><th>Название</th><th>Характеристики</th><th class="num">Сайт</th><th class="num">Авито</th></tr></thead><tbody>
          ${sample.map((m) => html`<tr><td>${m.type}</td><td>${m.brand}</td><td>${m.fullName || m.title}${m.inStock ? '' : html` <span class="chip chip--gray">нет в наличии</span>`}</td>
            <td class="muted">${SPEC_COLS.map((x) => (m.specs || {})[x.field]).filter(Boolean).join(' · ')}</td><td class="num">${rub(m.price)}</td><td class="num">${rub(avitoPrice(m.price, f))}</td></tr>`)}
        </tbody></table></div>${list.length > sample.length ? html`<p class="muted">Показаны первые ${sample.length}, в файле - все ${num(list.length)}.</p>` : ''}`
        : html`<p class="empty-note">Под эти условия товаров нет.</p>`}
      </section>`;
      await render(req, res, 'electronics', { title: 'Выгрузка электроники для Авито', body, wide: true, actions: html`<a class="btn btn--ghost btn--sm" href="/admin/electronics">К разделу «Электроника»</a>` });
    } catch (e) { next(e); }
  });

  router.get('/electronics/export.xlsx', auth.require('electronics'), async (req, res, next) => {
    try {
      await catalog.ensure();
      const f = parseFilter(req.query);
      const table = rows(catalog.models || [], f, { base: baseUrl(req) });
      const day = new Date().toISOString().slice(0, 10);
      res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="elektronika-${day}.xlsx"`, 'Cache-Control': 'no-store' });
      res.send(writeXlsx(table, { sheet: 'Электроника', widths: [22, 18, 14, 52, ...SPEC_COLS.map(() => 14), 12, 12, 9, 14, 10, 44, 50, 60, 14] }));
    } catch (e) { next(e); }
  });
};
