'use strict';
// Раздел «Автовыкладка»: товары с сайта в Telegram-канал по расписанию (src/autopost.js).
const express = require('express');
const sharp = require('sharp');
const { html, raw } = require('../html');
const { DEPARTMENTS } = require('../model');
const { rub, num } = require('../util');

const MAX_MARK = 5 * 1024 * 1024;
const HELP = [['{название}', 'название товара (как на карточке, без типа), ссылкой на товар на сайте'], ['{полное_название}', 'название с типом («Кроссовки …»), тоже ссылкой'], ['{тип}', 'тип товара'], ['{артикул}', 'артикул'], ['{бренд}', 'бренд'],
  ['{размеры}', 'размеры в наличии, каждый с новой строки'], ['{цена}', 'цена на сайте (со скидкой, если она есть)'],
  ['{старая_цена}', 'цена без скидки (только если есть скидка)'], ['{скидка}', 'скидка в процентах, например −20%'], ['{ссылка}', 'адрес товара на сайте']];

module.exports = function mount({ db, auth, render, router, settings, autopost, catalog, fmt }) {
  const chip = (cls, text) => html`<span class="chip ${cls}">${text}</span>`;
  // Подпись поста в админке: тот же HTML Telegram (a и переносы строк); текст уже экранирован при сборке
  const previewHtml = (text) => raw(String(text).replace(/\n/g, '<br>').replace(/<a href=/g, '<a target="_blank" rel="noopener" href='));
  const checks = (name, entries, chosen) => html`<div class="apchecks">${entries.map(([v, t, n]) => html`<label class="check"><input type="checkbox" name="${name}" value="${v}" ${chosen.map((x) => String(x).toLowerCase()).includes(String(v).toLowerCase()) ? 'checked' : ''}><span>${t}${n !== undefined ? html` <small class="muted">${num(n)}</small>` : ''}</span></label>`)}</div>`;

  router.get('/autopost', auth.require('autopost'), async (req, res, next) => {
    try {
      const st = await autopost.conf();
      await catalog.ensure();
      const q = autopost.enabled() ? await autopost.queue({ limit: 10 }) : [];
      const recent = await autopost.recent(15);
      const today = await autopost.postedToday();
      const times = autopost.slots(st).map(autopost.fmtHm);
      const chat = autopost.chatOf(st.channel);
      const pub = /^@/.test(chat) ? chat.slice(1) : '';
      // Списки для фильтров: что есть на сайте в наличии с фото (с числом товаров)
      const pool = (catalog.models || []).filter((m) => m.inStock && m.photos.length && m.price > 0);
      const count = (pick) => { const c = new Map(); for (const m of pool) { const k = pick(m); if (k) c.set(k, (c.get(k) || 0) + 1); } return c; };
      const types = [...count((m) => m.type).entries()].sort((a, b) => b[1] - a[1]);
      const brands = [...count((m) => m.brand).entries()].sort((a, b) => a[0].localeCompare(b[0], 'ru'));
      const deptN = count((m) => m.dept);
      const kindN = count((m) => autopost.kindOf(m));
      const fits = pool.filter((m) => autopost.matches(m, st)).length;
      const sample = q[0] ? q[0].m : pool.find((m) => m.sizes.some((s) => s.size && s.qty > 0)) || pool[0];
      const body = html`
      <section class="card card--pad">
        <p class="muted">Сайт сам выкладывает товары в ваш Telegram-канал по расписанию: до ${st.photos} фото альбомом с водяным знаком и текст по вашему шаблону.
          Название в посте - ссылка на товар на сайте; цена и размеры берутся с сайта в момент публикации, проданные размеры в пост не попадают.</p>
        <p>${!autopost.enabled() ? chip('chip--amber', 'не задан токен бота') : st.enabled && chat ? chip('chip--green', `включено: ${st.perDay} в день, сегодня выложено ${today}`) : chip('chip--gray', 'выключено')}
          ${autopost.enabled() ? html`<span class="muted">Публикует ${autopost.ownToken ? 'бот из AUTOPOST_BOT_TOKEN' : 'бот сайта (TELEGRAM_BOT_TOKEN)'}${autopost.viaRelay ? ', через посредника (AUTOPOST_API_URL)' : ''}.</span>` : ''}</p>
        ${!autopost.enabled() ? html`<p class="hint">Чтобы публиковать, на сервере в файле <code>.env</code> нужен токен бота: <code>AUTOPOST_BOT_TOKEN=...</code> (ваш бот автопостинга) или <code>TELEGRAM_BOT_TOKEN</code> (бот сайта). После правки пересоберите сайт.</p>` : ''}
      </section>
      <form method="post" action="/admin/autopost" class="card card--pad">${req.adminCsrf}
        <h2>Расписание</h2>
        <div class="mform__grid">
          <label class="check field--wide"><input type="checkbox" name="enabled" ${st.enabled ? 'checked' : ''}><span>Выкладывать по расписанию</span></label>
          <label class="field">Канал<input name="channel" value="${st.channel}" placeholder="@kicksole или -1001234567890" maxlength="100"></label>
          <label class="field">Постов в день<input name="perDay" value="${st.perDay}" inputmode="numeric" maxlength="2"></label>
          <label class="field">Первый пост в<input type="time" name="from" value="${st.from}"></label>
          <label class="field">Последний пост в<input type="time" name="to" value="${st.to}"></label>
          <label class="field">Фото в посте, до<input name="photos" value="${st.photos}" inputmode="numeric" maxlength="2"></label>
          <label class="field">Повторять товар не раньше чем через, дней<input name="repeatDays" value="${st.repeatDays}" inputmode="numeric" maxlength="3"></label>
          <p class="muted field--wide">Время публикаций (по Москве): ${times.join(', ')}. Сначала выкладываются товары, которые ещё ни разу не выкладывались (новые первыми), потом выложенные давно.
            Если сайт был выключен, пропущенные посты не идут пачкой - не чаще одного в 10 минут.</p>
        </div>

        <h2>Что выкладывать</h2>
        <p class="muted">Ничего не отмечено в группе - подходит всё. Сейчас под фильтры подходит <b>${num(fits)}</b> из ${num(pool.length)} товаров в наличии с фото.</p>
        <div class="apfilters">
          <fieldset><legend>Отделы</legend>${checks('depts', Object.entries(DEPARTMENTS).map(([k, d]) => [k, d.title, deptN.get(k) || 0]), st.depts)}</fieldset>
          <fieldset><legend>Откуда товар</legend>${checks('kinds', Object.entries(autopost.KINDS).map(([k, t]) => [k, t, kindN.get(k) || 0]), st.kinds)}</fieldset>
          <fieldset><legend>Тип товара</legend>${types.length ? checks('types', types.map(([t, n]) => [t, t, n]), st.types) : html`<p class="muted">Нет товаров</p>`}</fieldset>
          <fieldset><legend>Бренды</legend>${brands.length ? checks('brands', brands.map(([t, n]) => [t, t, n]), st.brands) : html`<p class="muted">Нет товаров</p>`}</fieldset>
        </div>

        <h2>Формат поста</h2>
        <div class="aptpl">
          <div class="mform__grid">
            <label class="field field--wide">Шаблон поста (товар с размерами)<textarea name="template" rows="11" maxlength="2000">${st.template}</textarea></label>
            <label class="field field--wide">Шаблон для товара без размеров (электроника, аксессуары)<textarea name="templateOne" rows="7" maxlength="2000">${st.templateOne}</textarea></label>
            <label class="field field--wide">Строка размера<input name="sizeLine" value="${st.sizeLine}" maxlength="120"></label>
            <label class="field field--wide">Если размера нет в таблице бренда<input name="sizeFallback" value="${st.sizeFallback}" maxlength="120"></label>
            <div class="field--wide muted"><p>Подстановки: ${HELP.map(([k, t], i) => html`${i ? '; ' : ''}<code>${k}</code> - ${t}`)}. В строке размера: <code>{US}</code>, <code>{EU}</code>, <code>{RU}</code>, <code>{CM}</code>
              (US и см - по размерным сеткам сайта: Nike/Jordan, adidas/Yeezy, New Balance). Строка с подстановкой, которой у товара нет (например, артикул у электроники), убирается целиком.</p></div>
          </div>
          ${sample ? html`<div class="appreview"><p class="muted">Так выглядит пост (сохранённый шаблон) на товаре «${sample.fullName || sample.title}»:</p>
            <div class="apost"><img src="/admin/autopost/preview.jpg?key=${encodeURIComponent(sample.key)}" alt="Первое фото поста со знаком" width="220" height="220"><p>${previewHtml(autopost.captionWith(sample, st))}</p></div></div>` : ''}
        </div>

        <h2>Водяной знак</h2>
        <div class="mform__grid">
          <label class="check field--wide"><input type="checkbox" name="wmOn" ${st.wm.on ? 'checked' : ''}><span>Ставить водяной знак на фото в постах (фото на сайте остаются без знака)</span></label>
          <label class="field">Ширина знака, % ширины фото<input name="wmSize" value="${st.wm.size}" inputmode="numeric" maxlength="2"></label>
          <label class="field">Отступ снизу, % высоты фото<input name="wmBottom" value="${st.wm.bottom}" inputmode="numeric" maxlength="2"></label>
          <label class="field">Непрозрачность, %<input name="wmOpacity" value="${st.wm.opacity}" inputmode="numeric" maxlength="3"></label>
        </div>
        <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button></div>
      </form>
      <section class="card card--pad">
        <h2>Свой водяной знак</h2>
        <p class="muted">PNG с прозрачным фоном (например, логотип KICKSOLE), до 5 МБ. Без своего знака ставится знак KS по умолчанию.</p>
        <form class="heromedia__form" action="/admin/autopost/watermark" method="post" data-hero-upload data-max="${MAX_MARK}" data-csrf="${req.admin.csrf}">${req.adminCsrf}
          <label class="field">Файл знака (.png)<input type="file" name="file" accept="image/png" required data-hero-file></label>
          <button class="btn btn--primary" type="submit">Загрузить</button>
          <progress class="heromedia__progress" max="100" value="0" hidden data-hero-progress></progress>
          <p class="heromedia__msg" role="status" data-hero-msg></p></form>
        <form method="post" action="/admin/autopost/watermark/reset">${req.adminCsrf}<button class="btn btn--ghost" type="submit">Вернуть знак по умолчанию</button></form>
      </section>
      <section class="card card--pad">
        <h2>Проверка и ручная публикация</h2>
        <p class="muted">Бот должен быть добавлен в канал администратором с правом публиковать сообщения. Если раньше посты выкладывал бот на reg.ru, выключите там расписание (cron), иначе посты будут идти дважды.</p>
        <div class="filters">
          <form method="post" action="/admin/autopost/check">${req.adminCsrf}<button class="btn" type="submit" ${autopost.enabled() ? '' : 'disabled'}>Проверить канал</button></form>
          <form method="post" action="/admin/autopost/now">${req.adminCsrf}<button class="btn btn--primary" type="submit" ${autopost.enabled() && chat ? '' : 'disabled'}>Опубликовать следующий сейчас</button></form>
          <span class="muted">Ручной пост не уменьшает число постов по расписанию.</span>
        </div>
      </section>
      <section class="card card--pad">
        <h2>Следующие в очереди</h2>
        ${q.length ? html`<ol class="muted">${q.map((x) => html`<li>${x.m.fullName || x.m.title} · ${rub(x.m.price)} ${x.lastAt ? html`· выкладывался ${fmt.date(new Date(x.lastAt))}` : html`· ещё не выкладывался`}</li>`)}</ol>`
          : html`<p class="empty-note">${autopost.enabled() ? 'Выкладывать нечего: под фильтры не подходит ни один товар или всё уже выложено недавно.' : 'Появится, когда будет задан токен бота.'}</p>`}
      </section>
      <section class="card card--pad">
        <h2>Последние публикации</h2>
        ${recent.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Когда</th><th>Товар</th><th>Итог</th></tr></thead><tbody>
          ${recent.map((r) => { const m = catalog.byKey && catalog.byKey.get(r.model_key); return html`<tr><td>${fmt.dateTime(r.posted_at)}${r.manual ? ' (вручную)' : ''}</td>
            <td>${m ? m.fullName || m.title : r.model_key}</td>
            <td>${r.ok ? (pub && r.message_id ? html`<a href="https://t.me/${pub}/${r.message_id}" target="_blank" rel="noopener">пост в канале</a>` : chip('chip--green', 'опубликован')) : html`<span class="warn">${r.error}</span>`}</td></tr>`; })}</tbody></table></div>`
          : html`<p class="empty-note">Пока ничего не выкладывалось.</p>`}
      </section>`;
      await render(req, res, 'autopost', { title: 'Автовыкладка в Telegram', body, wide: true });
    } catch (e) { next(e); }
  });

  // Первое фото поста со знаком - для предпросмотра в админке
  router.get('/autopost/preview.jpg', auth.require('autopost'), async (req, res, next) => {
    try {
      await catalog.ensure();
      const m = catalog.byKey && catalog.byKey.get(String(req.query.key || ''));
      const [first] = m ? await autopost.photosOf({ ...m, photos: m.photos.slice(0, 1) }) : [];
      if (!first) return res.status(404).end();
      res.set('Cache-Control', 'no-store').type('image/jpeg').send(await sharp(first).resize({ width: 440 }).jpeg({ quality: 82 }).toBuffer());
    } catch (e) { next(e); }
  });

  const hmOk = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ''));
  const list = (v, max = 200) => [...new Set([].concat(v || []).map((x) => String(x).trim().slice(0, 60)).filter(Boolean))].slice(0, max);
  router.post('/autopost', auth.require('autopost'), async (req, res, next) => {
    try {
      const b = req.body;
      const int = (v, lo, hi) => { const n = parseInt(String(v ?? '').trim(), 10); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
      const v = {
        perDay: int(b.perDay, 1, 24), repeatDays: int(b.repeatDays, 1, 365), photos: int(b.photos, 1, 10),
        wmSize: int(b.wmSize, 3, 60), wmBottom: int(b.wmBottom, 0, 40), wmOpacity: int(b.wmOpacity, 5, 100),
      };
      const channel = String(b.channel || '').trim().slice(0, 100);
      const template = String(b.template || '').replace(/\r/g, '').trim().slice(0, 2000);
      const templateOne = String(b.templateOne || '').replace(/\r/g, '').trim().slice(0, 2000);
      const err = v.perDay === null ? 'Постов в день: от 1 до 24' : v.photos === null ? 'Фото в посте: от 1 до 10'
        : !hmOk(b.from) || !hmOk(b.to) || b.from > b.to ? 'Время: первый пост не позже последнего'
          : v.repeatDays === null ? 'Повтор: от 1 до 365 дней'
            : v.wmSize === null || v.wmBottom === null || v.wmOpacity === null ? 'Водяной знак: ширина 3-60 %, отступ 0-40 %, непрозрачность 5-100 %'
              : !/\{(полное_)?название\}/.test(template) ? 'В шаблоне поста нужна подстановка {название}'
                : channel && !/^(@[A-Za-z][A-Za-z0-9_]{3,}|-?\d{5,})$/.test(autopost.chatOf(channel)) ? 'Канал: @имя_канала или числовой номер вида -100…' : '';
      if (err) { res.flash('err', err); return res.redirect('/admin/autopost'); }
      if (b.enabled === 'on' && !channel) { res.flash('err', 'Укажите канал, чтобы включить выкладку'); return res.redirect('/admin/autopost'); }
      const cur = await autopost.conf();
      await settings.set({ autopost: {
        ...cur,
        enabled: b.enabled === 'on', channel, perDay: v.perDay, from: b.from, to: b.to, repeatDays: v.repeatDays, photos: v.photos,
        depts: list(b.depts).filter((d) => DEPARTMENTS[d]), kinds: list(b.kinds).filter((k) => autopost.KINDS[k]), types: list(b.types), brands: list(b.brands),
        template, templateOne: templateOne || template,
        sizeLine: String(b.sizeLine || '').trim().slice(0, 120) || cur.sizeLine,
        sizeFallback: String(b.sizeFallback || '').trim().slice(0, 120) || cur.sizeFallback,
        wm: { on: b.wmOn === 'on', size: v.wmSize, bottom: v.wmBottom, opacity: v.wmOpacity },
      } });
      res.flash('ok', 'Сохранено');
      res.redirect('/admin/autopost');
    } catch (e) { next(e); }
  });

  // Свой водяной знак: PNG приходит «как есть» (не формой), как фото товаров; токен csrf - в заголовке
  router.post('/autopost/watermark',
    express.raw({ type: () => true, limit: '6mb' }),
    (req, res, nx) => { req.upload = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0); req.body = { _csrf: req.get('x-csrf-token') || '' }; nx(); },
    auth.require('autopost'),
    async (req, res, next) => {
      try {
        const buf = req.upload;
        if (buf.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n') return res.status(400).json({ error: 'Нужен файл PNG (лучше с прозрачным фоном)' });
        let png;
        try { png = await sharp(buf, { limitInputPixels: 40_000_000 }).ensureAlpha().resize({ width: 1200, height: 1200, fit: 'inside', withoutEnlargement: true }).png().toBuffer(); } catch { return res.status(400).json({ error: 'Файл не читается как картинка' }); }
        await db.query(`INSERT INTO webshop.site_assets (name, data, updated_at) VALUES ('watermark', $1, NOW())
                        ON CONFLICT (name) DO UPDATE SET data = EXCLUDED.data, updated_at = NOW()`, [png]);
        res.json({ ok: true });
      } catch (e) { next(e); }
    });

  router.post('/autopost/watermark/reset', auth.require('autopost'), async (req, res, next) => {
    try {
      await db.query("DELETE FROM webshop.site_assets WHERE name = 'watermark'");
      res.flash('ok', 'Снова знак по умолчанию');
      res.redirect('/admin/autopost');
    } catch (e) { next(e); }
  });

  router.post('/autopost/check', auth.require('autopost'), async (req, res, next) => {
    try {
      const r = await autopost.check((await autopost.conf()).channel);
      res.flash(r.ok ? 'ok' : 'err', r.ok ? `Всё в порядке: бот @${r.bot} может публиковать в «${r.title}»` : `Не получилось: ${r.error}`);
      res.redirect('/admin/autopost');
    } catch (e) { next(e); }
  });

  router.post('/autopost/now', auth.require('autopost'), async (req, res, next) => {
    try {
      const r = await autopost.postNext();
      res.flash(r.ok ? 'ok' : 'err', r.ok ? 'Опубликовано в канале' : `Не опубликовано: ${r.error}`);
      res.redirect('/admin/autopost');
    } catch (e) { next(e); }
  });

};
