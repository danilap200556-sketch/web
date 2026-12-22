'use strict';
// «Электроника» → «Авито: сверка цен»: загрузка файла автозагрузки Авито, цены как на сайте и три отчёта (src/avito.js).
const express = require('express');
const { html } = require('../html');
const { num } = require('../util');
const { reconcile, changedXlsx, sameXlsx, missingXlsx } = require('../avito');

const KEEP = 10;   // сколько последних сверок хранить
const FILES = { file: 'avito-novye-ceny', changed: 'ceny-izmeneny', same: 'ne-tronuty', missing: 'net-na-avito' };

module.exports = function mount({ db, auth, render, router, catalog, cfg, fmt }) {
  const baseUrl = (req) => cfg.publicUrl || `${req.protocol}://${req.get('host')}`;

  router.get('/electronics/avito', auth.require('electronics'), async (req, res, next) => {
    try {
      const { rows } = await db.query('SELECT id, created_at, created_by, pct, round_to, stats FROM webshop.avito_reports ORDER BY id DESC LIMIT $1', [KEEP]);
      const dl = (r, k, t, n) => html`<a class="btn btn--sm ${k === 'file' ? 'btn--primary' : 'btn--ghost'}" href="/admin/electronics/avito/${r.id}/${k}.xlsx">${t}${n !== undefined ? ` (${num(n)})` : ''}</a>`;
      const body = html`
      <section class="card card--pad">
        <p class="muted">Скачайте в Авито файл с объявлениями (Авито → «Автозагрузка» → выгрузка объявлений в Excel) и загрузите его сюда. Сайт найдёт для каждого объявления
          такой же товар на сайте - по бренду, модели, памяти, SIM и цвету - и поставит цену как на сайте. Вы получите:</p>
        <ol class="muted">
          <li><b>Файл для Авито с новыми ценами</b> - тот же ваш файл, изменена только колонка «Цена». Загрузите его обратно в автозагрузку Авито.</li>
          <li><b>Цены изменены</b> - какие объявления, старая и новая цена.</li>
          <li><b>Не тронуты</b> - объявления без изменений и почему: цена уже такая, товара нет на сайте, на сайте нет в наличии или несколько похожих товаров.</li>
          <li><b>Нет на Авито</b> - электроника в наличии на сайте, для которой нет объявления, со всеми характеристиками и ценой.</li></ol>
        <form class="heromedia__form mform__grid" action="/admin/electronics/avito" method="post" data-hero-upload data-max="${40 * 1024 * 1024}" data-csrf="${req.admin.csrf}">${req.adminCsrf}
          <label class="field field--wide">Файл Авито (.xlsx)<input type="file" name="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required data-hero-file></label>
          <label class="field">Наценка к цене сайта, %<input name="pct" type="number" step="0.5" min="-90" max="300" value="0" data-upload-param></label>
          <label class="field">Округлять вверх до<select name="round" data-upload-param>${[1, 10, 50, 100, 500, 1000].map((r) => html`<option value="${r}">${r === 1 ? 'без округления' : `${num(r)} ₽`}</option>`)}</select></label>
          <div class="field--wide"><button class="btn btn--primary" type="submit">Загрузить и сверить</button></div>
          <progress class="heromedia__progress" max="100" value="0" hidden data-hero-progress></progress>
          <p class="heromedia__msg heromedia__msg--report field--wide" role="status" data-hero-msg></p></form>
      </section>
      <section class="card card--pad"><h2>Последние сверки</h2>
        ${rows.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Когда</th><th>Итог</th><th>Файлы</th></tr></thead><tbody>
          ${rows.map((r) => { const s = r.stats || {}; return html`<tr><td>${fmt.dateTime(r.created_at)}<br><small class="muted">${r.created_by}${Number(r.pct) ? ` · наценка ${Number(r.pct)}%` : ''}${r.round_to > 1 ? ` · округление до ${r.round_to} ₽` : ''}</small></td>
            <td>объявлений ${num(s.listings || 0)}: изменено <b>${num(s.changed || 0)}</b>, не тронуто ${num(s.same || 0)}; нет на Авито ${num(s.missing || 0)}
              ${s.reasons ? html`<br><small class="muted">${Object.entries(s.reasons).map(([k, v]) => `${k}: ${v}`).join(' · ')}</small>` : ''}</td>
            <td><div class="filters">${dl(r, 'file', 'Файл для Авито с новыми ценами')}${dl(r, 'changed', 'Цены изменены', s.changed)}${dl(r, 'same', 'Не тронуты', s.same)}${dl(r, 'missing', 'Нет на Авито', s.missing)}</div></td></tr>`; })}
        </tbody></table></div>` : html`<p class="empty-note">Сверок ещё не было.</p>`}
      </section>`;
      await render(req, res, 'electronics', { title: 'Авито: сверка цен', body, wide: true, actions: html`<a class="btn btn--ghost btn--sm" href="/admin/electronics">К разделу «Электроника»</a>` });
    } catch (e) { next(e); }
  });

  router.post('/electronics/avito',
    express.raw({ type: () => true, limit: '40mb' }),
    (req, res, nx) => { req.upload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0); req.body = { _csrf: req.get('x-csrf-token') || '' }; nx(); },
    auth.require('electronics'),
    async (req, res, next) => {
      try {
        await catalog.ensure();
        const pct = Math.max(-90, Math.min(300, Number(String(req.query.pct || 0).replace(',', '.')) || 0));
        const round = [1, 10, 50, 100, 500, 1000].includes(Number(req.query.round)) ? Number(req.query.round) : 1;
        const rep = reconcile(req.upload, catalog.models || [], { pct, round, base: baseUrl(req) });
        if (rep.error) return res.status(400).json({ error: rep.error });
        await db.query(`INSERT INTO webshop.avito_reports (created_by, pct, round_to, stats, file, changed, same, missing) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [req.admin.user.name || '', pct, round, rep.stats, rep.file, changedXlsx(rep), sameXlsx(rep), missingXlsx(rep, { pct, round })]);
        await db.query('DELETE FROM webshop.avito_reports WHERE id NOT IN (SELECT id FROM webshop.avito_reports ORDER BY id DESC LIMIT $1)', [KEEP]);
        const s = rep.stats;
        res.json({ ok: true, report: `Объявлений в файле: ${s.listings}. Цены изменены: ${s.changed}. Не тронуты: ${s.same}`
          + `${Object.keys(s.reasons).length ? ` (${Object.entries(s.reasons).map(([k, v]) => `${k} - ${v}`).join('; ')})` : ''}. Нет на Авито: ${s.missing}.\nФайлы для скачивания - в «Последних сверках» ниже.` });
      } catch (e) { next(e); }
    });

  router.get('/electronics/avito/:id/:kind.xlsx', auth.require('electronics'), async (req, res, next) => {
    try {
      const kind = Object.prototype.hasOwnProperty.call(FILES, req.params.kind) ? req.params.kind : '';
      const id = parseInt(req.params.id, 10);
      if (!kind || !Number.isInteger(id)) return res.status(404).type('text').send('Нет такого файла');
      const { rows } = await db.query(`SELECT created_at, ${kind} AS data FROM webshop.avito_reports WHERE id = $1`, [id]);
      if (!rows[0] || !rows[0].data) return res.status(404).type('text').send('Нет такого файла');
      const day = new Date(rows[0].created_at).toISOString().slice(0, 10);
      res.set({ 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${FILES[kind]}-${day}.xlsx"`, 'Cache-Control': 'no-store' });
      res.send(rows[0].data);
    } catch (e) { next(e); }
  });
};
