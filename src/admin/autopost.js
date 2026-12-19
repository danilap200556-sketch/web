'use strict';
// Раздел «Автовыкладка»: товары с сайта в Telegram-канал по расписанию (src/autopost.js).
const express = require('express');
const sharp = require('sharp');
const { html, raw } = require('../html');
const { DEPARTMENTS } = require('../model');
const { rub, num, clampInt } = require('../util');
const { photoUrl } = require('../shopviews');
const { parseTimes, parseCharts, DEFAULT_CHARTS } = require('../autopost');

const MAX_MARK = 5 * 1024 * 1024;
const HELP = [['{название}', 'название товара (как на карточке, без типа), ссылкой на товар на сайте'], ['{полное_название}', 'название с типом («Кроссовки …»), тоже ссылкой'], ['{тип}', 'тип товара'], ['{артикул}', 'артикул'], ['{бренд}', 'бренд'],
  ['{размеры}', 'размеры в наличии, каждый с новой строки'], ['{цена}', 'цена на сайте (со скидкой, если она есть)'],
  ['{старая_цена}', 'цена без скидки (только если есть скидка)'], ['{скидка}', 'скидка в процентах, например −20%'], ['{ссылка}', 'адрес товара на сайте']];

// opts: второй раздел на том же коде - «Автовыкладка электроники» (свой канал, расписание, шаблон; настройки settings.autopostEl)
module.exports = function mount(ctx, { path = '/autopost', svc = ctx.autopost, settingsKey = 'autopost', nav = 'autopost', title = 'Автовыкладка в Telegram' } = {}) {
  const { db, auth, render, router, settings, catalog, fmt } = ctx;
  const autopost = svc;
  const A = `/admin${path}`;
  const chip = (cls, text) => html`<span class="chip ${cls}">${text}</span>`;
  // Подпись поста в админке: тот же HTML Telegram (a и переносы строк); текст уже экранирован при сборке
  const previewHtml = (text) => raw(String(text).replace(/\n/g, '<br>').replace(/<a href=/g, '<a target="_blank" rel="noopener" href='));
  const checks = (name, entries, chosen) => html`<div class="apchecks">${entries.map(([v, t, n]) => html`<label class="check"><input type="checkbox" name="${name}" value="${v}" ${chosen.map((x) => String(x).toLowerCase()).includes(String(v).toLowerCase()) ? 'checked' : ''}><span>${t}${n !== undefined ? html` <small class="muted">${num(n)}</small>` : ''}</span></label>`)}</div>`;

  router.get(`${path}`, auth.require('autopost'), async (req, res, next) => {
    try {
      const st = await autopost.conf();
      await catalog.ensure();
      const all = await autopost.queue({ limit: 100000 });
      const shown = clampInt(req.query.n, 50, 100000, 50);
      const q = all.slice(0, shown);
      const eta = await autopost.upcoming(q.length);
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
        <p>${!autopost.enabled() ? chip('chip--amber', 'не задан токен бота') : st.enabled && chat ? chip('chip--green', `включено: ${times.length} в день, сегодня выложено ${today}`) : chip('chip--gray', 'выключено')}
          ${autopost.enabled() ? html`<span class="muted">Публикует ${autopost.ownToken === 'electronics' ? 'бот электроники (ELECTRONICS_BOT_TOKEN)' : autopost.ownToken ? 'бот из AUTOPOST_BOT_TOKEN' : 'бот сайта (TELEGRAM_BOT_TOKEN)'}${autopost.viaRelay ? ', через посредника (AUTOPOST_API_URL)' : ''}.</span>` : ''}</p>
        ${!autopost.enabled() ? html`<p class="hint">Чтобы публиковать, на сервере в файле <code>.env</code> нужен токен бота: <code>AUTOPOST_BOT_TOKEN=...</code> (ваш бот автопостинга) или <code>TELEGRAM_BOT_TOKEN</code> (бот сайта). После правки пересоберите сайт.</p>` : ''}
      </section>
      <section class="card card--pad">
        <h2>Очередь постов</h2>
        <p class="muted">Посты, которые выйдут в канал, по порядку и с примерным временем${st.enabled ? '' : ' (время появится, когда включите выкладку по расписанию)'}. Текст товара соберётся в момент публикации из свежих остатков и цен.
          Новые подходящие товары встают в конец сами, проданные уходят из очереди. В очереди: <b>${num(all.length)}</b>.</p>
        ${q.length ? html`<form method="post" action="${A}/queue" class="aq">${req.adminCsrf}<input type="hidden" name="n" value="${shown}">
          <div class="filters aq__bar">
            <button class="btn btn--sm" type="submit" name="do" value="remove-selected">Убрать выбранные</button>
            <button class="btn btn--sm" type="submit" name="do" value="shuffle">🔀 Перемешать</button>
          </div>
          <ol class="aq__list">${q.map((x, i) => {
            const m = x.m;
            const n = Math.min(m.photos.length, st.photos);
            const sizes = m.sizes.filter((z) => z.qty > 0 && z.size).map((z) => z.label);
            const k = m.key;
            return html`<li class="aq__row">
              <input type="checkbox" name="sel" value="${k}" aria-label="Выбрать">
              <div class="aq__ph">${m.photos.slice(0, Math.min(4, n)).map((id) => html`<img src="${photoUrl(id, 360)}" alt="" width="56" height="56" loading="lazy">`)}${n > 4 ? html`<span>+${n - 4}</span>` : ''}</div>
              <div class="aq__info"><small class="muted"><b>${i + 1}.</b> ${[autopost.articleOf(m) ? `арт. ${autopost.articleOf(m)}` : '', sizes.length ? html`размеры сейчас: <b>${sizes.join(', ')}</b>` : '', `${n} фото`].filter(Boolean).map((x, j) => html`${j ? ' · ' : ''}${x}`)}${eta[i] ? html` · 🕐 <b>${eta[i]}</b>` : ''}</small>
                <span>${m.dept === 'shoes' ? '👟 ' : ''}<b>${m.title || m.fullName}</b> <span class="muted">· ${rub(m.price)} · ${x.caption ? 'свой текст' : 'текст по шаблону'}${x.lastAt ? ` · выкладывался ${fmt.date(new Date(x.lastAt))}` : ''}</span></span></div>
              <div class="aq__btns">
                <button class="iconbtn" type="submit" name="do" value="top|${k}" title="В начало очереди">⤒</button>
                <button class="iconbtn" type="submit" name="do" value="up|${k}" title="Выше">↑</button>
                <button class="iconbtn" type="submit" name="do" value="down|${k}" title="Ниже">↓</button>
                <button class="iconbtn" type="submit" name="do" value="bottom|${k}" title="В конец очереди">⤓</button>
                <a class="iconbtn" href="${A}/item?key=${encodeURIComponent(k)}" title="Текст поста">✏️</a>
                <button class="iconbtn" type="submit" name="do" value="post|${k}" title="Опубликовать сейчас" ${autopost.enabled() && chat ? '' : 'disabled'}>🚀</button>
                <button class="iconbtn" type="submit" name="do" value="remove|${k}" title="Убрать из очереди">🗑</button>
              </div></li>`;
          })}</ol>
          ${all.length > q.length ? html`<p><a class="btn btn--ghost btn--sm" href="${A}?n=${shown + 100}">Показать ещё (${num(all.length - q.length)})</a></p>` : ''}
        </form>`
          : html`<p class="empty-note">Очередь пуста: под фильтры не подходит ни один товар в наличии с фото или всё уже выложено недавно.</p>`}
      </section>
      <form method="post" action="${A}" class="card card--pad">${req.adminCsrf}
        <h2>Расписание</h2>
        <div class="mform__grid">
          <label class="check field--wide"><input type="checkbox" name="enabled" ${st.enabled ? 'checked' : ''}><span>Выкладывать по расписанию</span></label>
          <label class="field">Канал<input name="channel" value="${st.channel}" placeholder="@kicksole или -1001234567890" maxlength="100"></label>
          <fieldset class="field--wide apmode"><legend>Когда выкладывать</legend>
            <label class="check"><input type="radio" name="mode" value="even" ${st.mode === 'even' ? 'checked' : ''}><span><b>Равномерно:</b> задать число постов в день, время сайт расставит сам</span></label>
            <div class="apmode__row">
              <label class="field">Постов в день<input name="perDay" value="${st.perDay}" inputmode="numeric" maxlength="2"></label>
              <label class="field">Первый пост в<input type="time" name="from" value="${st.from}"></label>
              <label class="field">Последний пост в<input type="time" name="to" value="${st.to}"></label>
            </div>
            <label class="check"><input type="radio" name="mode" value="times" ${st.mode !== 'even' ? 'checked' : ''}><span><b>Точное время:</b> вписать время каждого поста (сколько времён - столько постов в день)</span></label>
            <div class="apmode__row">
              <label class="field field--wide">Время постов по Москве <span class="muted">(через пробел или запятую)</span>
                <input name="times" value="${(st.times && st.times.length ? st.times : times).join(' ')}" placeholder="09:00 12:00 15:00 18:00 21:00" maxlength="400"></label>
            </div>
          </fieldset>
          <label class="field">Фото в посте, до<input name="photos" value="${st.photos}" inputmode="numeric" maxlength="2"></label>
          <label class="field">Повторять товар не раньше чем через, дней<input name="repeatDays" value="${st.repeatDays}" inputmode="numeric" maxlength="3"></label>
          <p class="muted field--wide">Сейчас: <b>${times.length}</b> ${times.length % 10 === 1 && times.length % 100 !== 11 ? 'пост' : times.length % 10 >= 2 && times.length % 10 <= 4 && (times.length % 100 < 10 || times.length % 100 >= 20) ? 'поста' : 'постов'} в день - ${times.join(', ')}. Сначала выкладываются товары, которые ещё ни разу не выкладывались (новые первыми), потом выложенные давно.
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
            ${autopost.noSizes ? html`<label class="field field--wide">Текст поста: ваше описание и ссылка на сайт <span class="muted">(один для всех товаров; свой текст для отдельного товара - кнопка ✏️ в очереди)</span>
              <textarea name="template" rows="11" maxlength="2000">${st.template}</textarea></label>
            <div class="field--wide muted"><p>Подстановки: ${HELP.map(([k, t], i) => html`${i ? '; ' : ''}<code>${k}</code> - ${t}`)}. Строка с подстановкой, которой у товара нет, убирается целиком.</p></div>` : html`
            <label class="field field--wide">Шаблон поста (товар с размерами)<textarea name="template" rows="11" maxlength="2000">${st.template}</textarea></label>
            <label class="field field--wide">Шаблон для товара без размеров (электроника, аксессуары)<textarea name="templateOne" rows="7" maxlength="2000">${st.templateOne}</textarea></label>
            <label class="field field--wide">Строка размера<input name="sizeLine" value="${st.sizeLine}" maxlength="120"></label>
            <label class="field field--wide">Если размера нет в таблице бренда<input name="sizeFallback" value="${st.sizeFallback}" maxlength="120"></label>
            <label class="field field--wide">Размерная сетка для постов <span class="muted">(${parseCharts(st.charts).charts.map((c) => `${c.name}: ${c.rows.length}`).join(', ')} размеров)</span>
              <textarea name="charts" rows="14" maxlength="30000" spellcheck="false" class="apcharts">${String(st.charts || '').trim() ? st.charts : DEFAULT_CHARTS}</textarea></label>
            <div class="field--wide muted"><p>Каждый бренд: строка <code>[Название: слова для поиска]</code> (бренд подходит, если любое из слов есть в бренде или названии товара), под ней строки <code>EU;US;RU;см</code>, например <code>42;8.5;41;26.5</code>.
              RU можно не писать - тогда возьмётся EU без дробной части минус 1. Строки с <code>#</code> - пояснения. Чтобы вернуть сетки сайта, отметьте:</p>
              <label class="check"><input type="checkbox" name="chartsReset"><span>Вернуть сетку по умолчанию</span></label></div>
            <div class="field--wide muted"><p>Подстановки: ${HELP.map(([k, t], i) => html`${i ? '; ' : ''}<code>${k}</code> - ${t}`)}. В строке размера: <code>{US}</code>, <code>{EU}</code>, <code>{RU}</code>, <code>{CM}</code>
              (US и см - по размерным сеткам сайта: Nike/Jordan, adidas/Yeezy, New Balance). Строка с подстановкой, которой у товара нет (например, артикул у электроники), убирается целиком.</p></div>`}
          </div>
          ${sample ? html`<div class="appreview"><p class="muted">Так выглядит пост (сохранённый шаблон) на товаре «${sample.fullName || sample.title}»:</p>
            <div class="apost"><img src="${A}/preview.jpg?key=${encodeURIComponent(sample.key)}" alt="Первое фото поста со знаком" width="220" height="220"><p>${previewHtml(autopost.captionWith(sample, st))}</p></div></div>` : ''}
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
        <form class="heromedia__form" action="${A}/watermark" method="post" data-hero-upload data-max="${MAX_MARK}" data-csrf="${req.admin.csrf}">${req.adminCsrf}
          <label class="field">Файл знака (.png)<input type="file" name="file" accept="image/png" required data-hero-file></label>
          <button class="btn btn--primary" type="submit">Загрузить</button>
          <progress class="heromedia__progress" max="100" value="0" hidden data-hero-progress></progress>
          <p class="heromedia__msg" role="status" data-hero-msg></p></form>
        <form method="post" action="${A}/watermark/reset">${req.adminCsrf}<button class="btn btn--ghost" type="submit">Вернуть знак по умолчанию</button></form>
      </section>
      <section class="card card--pad">
        <h2>Проверка и ручная публикация</h2>
        <p class="muted">Бот должен быть добавлен в канал администратором с правом публиковать сообщения. Если раньше посты выкладывал бот на reg.ru, выключите там расписание (cron), иначе посты будут идти дважды.</p>
        <div class="filters">
          <form method="post" action="${A}/check">${req.adminCsrf}<button class="btn" type="submit" ${autopost.enabled() ? '' : 'disabled'}>Проверить канал</button></form>
          <form method="post" action="${A}/now">${req.adminCsrf}<button class="btn btn--primary" type="submit" ${autopost.enabled() && chat ? '' : 'disabled'}>Опубликовать следующий сейчас</button></form>
          <span class="muted">Ручной пост не уменьшает число постов по расписанию.</span>
        </div>
      </section>
      <section class="card card--pad">
        <h2>Последние публикации</h2>
        ${recent.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Когда</th><th>Товар</th><th>Итог</th></tr></thead><tbody>
          ${recent.map((r) => { const m = catalog.byKey && catalog.byKey.get(r.model_key); return html`<tr><td>${fmt.dateTime(r.posted_at)}${r.manual ? ' (вручную)' : ''}</td>
            <td>${m ? m.fullName || m.title : r.model_key}</td>
            <td>${r.ok ? (pub && r.message_id ? html`<a href="https://t.me/${pub}/${r.message_id}" target="_blank" rel="noopener">пост в канале</a>` : chip('chip--green', 'опубликован')) : html`<span class="warn">${r.error}</span>`}</td></tr>`; })}</tbody></table></div>`
          : html`<p class="empty-note">Пока ничего не выкладывалось.</p>`}
      </section>`;
      await render(req, res, nav, { title, body, wide: true });
    } catch (e) { next(e); }
  });

  // Первое фото поста со знаком - для предпросмотра в админке
  router.get(`${path}/preview.jpg`, auth.require('autopost'), async (req, res, next) => {
    try {
      await catalog.ensure();
      const m = catalog.byKey && catalog.byKey.get(String(req.query.key || ''));
      const [first] = m ? await autopost.photosOf({ ...m, photos: m.photos.slice(0, 1) }) : [];
      if (!first) return res.status(404).end();
      res.set('Cache-Control', 'no-store').type('image/jpeg').send(await sharp(first).resize({ width: 440 }).jpeg({ quality: 82 }).toBuffer());
    } catch (e) { next(e); }
  });

  const list = (v, max = 200) => [...new Set([].concat(v || []).map((x) => String(x).trim().slice(0, 60)).filter(Boolean))].slice(0, max);
  router.post(`${path}`, auth.require('autopost'), async (req, res, next) => {
    try {
      const b = req.body;
      const int = (v, lo, hi) => { const n = parseInt(String(v ?? '').trim(), 10); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
      const v = {
        repeatDays: int(b.repeatDays, 1, 365), photos: int(b.photos, 1, 10),
        wmSize: int(b.wmSize, 3, 60), wmBottom: int(b.wmBottom, 0, 40), wmOpacity: int(b.wmOpacity, 5, 100),
      };
      const channel = String(b.channel || '').trim().slice(0, 100);
      const template = String(b.template || '').replace(/\r/g, '').trim().slice(0, 2000);
      const templateOne = String(b.templateOne || '').replace(/\r/g, '').trim().slice(0, 2000);
      const mode = b.mode === 'even' ? 'even' : 'times';
      const perDay = (() => { const n = parseInt(String(b.perDay ?? '').trim(), 10); return Number.isInteger(n) && n >= 1 && n <= 48 ? n : null; })();
      const hmOk = (x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(x || ''));
      // В режиме «равномерно» поле точного времени может быть пустым или неверным: тогда оставляем прежнее время
      const tm0 = parseTimes(b.times);
      const tm = mode === 'even' && tm0.error ? { times: (await autopost.conf()).times } : tm0;
      const evenErr = mode !== 'even' ? '' : perDay === null ? 'Постов в день: от 1 до 48'
        : !hmOk(b.from) || !hmOk(b.to) || b.from > b.to ? 'Время: первый пост не позже последнего' : '';
      // Сетка: без изменений (совпадает с сеткой по умолчанию) или «вернуть» - храним пусто, чтобы потом подхватывать сетки сайта
      const chartsRaw = String(b.charts ?? '').replace(/\r/g, '').trim().slice(0, 30000);
      const chartsText = b.chartsReset === 'on' || !chartsRaw || chartsRaw === DEFAULT_CHARTS.trim() ? '' : chartsRaw;
      const ch = parseCharts(chartsText);
      if (chartsText && (ch.errors.length || !ch.charts.length)) {
        res.flash('err', `Размерная сетка не сохранена: ${ch.errors.length ? ch.errors.slice(0, 5).join('; ') : 'нет ни одного бренда'}`);
        return res.redirect(A);
      }
      const err = evenErr || (tm.error ? `Время постов: ${tm.error}` : '') || (v.photos === null ? 'Фото в посте: от 1 до 10'
          : v.repeatDays === null ? 'Повтор: от 1 до 365 дней'
            : v.wmSize === null || v.wmBottom === null || v.wmOpacity === null ? 'Водяной знак: ширина 3-60 %, отступ 0-40 %, непрозрачность 5-100 %'
              : !/\{(полное_)?название\}/.test(template) ? 'В шаблоне поста нужна подстановка {название}'
                : channel && !/^(@[A-Za-z][A-Za-z0-9_]{3,}|-?\d{5,})$/.test(autopost.chatOf(channel)) ? 'Канал: @имя_канала или числовой номер вида -100…' : '');
      if (err) { res.flash('err', err); return res.redirect(A); }
      if (b.enabled === 'on' && !channel) { res.flash('err', 'Укажите канал, чтобы включить выкладку'); return res.redirect(A); }
      const cur = await autopost.conf();
      await settings.set({ [settingsKey]: {
        ...cur,
        enabled: b.enabled === 'on', channel, mode, times: tm.times, perDay: mode === 'even' ? perDay : tm.times.length,
        from: mode === 'even' ? b.from : cur.from, to: mode === 'even' ? b.to : cur.to, repeatDays: v.repeatDays, photos: v.photos,
        depts: list(b.depts).filter((d) => DEPARTMENTS[d]), kinds: list(b.kinds).filter((k) => autopost.KINDS[k]), types: list(b.types), brands: list(b.brands),
        template, templateOne: templateOne || template,
        sizeLine: String(b.sizeLine || '').trim().slice(0, 120) || cur.sizeLine,
        sizeFallback: String(b.sizeFallback || '').trim().slice(0, 120) || cur.sizeFallback,
        charts: chartsText,
        wm: { on: b.wmOn === 'on', size: v.wmSize, bottom: v.wmBottom, opacity: v.wmOpacity },
      } });
      res.flash('ok', 'Сохранено');
      res.redirect(A);
    } catch (e) { next(e); }
  });

  // Свой водяной знак: PNG приходит «как есть» (не формой), как фото товаров; токен csrf - в заголовке
  router.post(`${path}/watermark`,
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

  router.post(`${path}/watermark/reset`, auth.require('autopost'), async (req, res, next) => {
    try {
      await db.query("DELETE FROM webshop.site_assets WHERE name = 'watermark'");
      res.flash('ok', 'Снова знак по умолчанию');
      res.redirect(A);
    } catch (e) { next(e); }
  });

  router.post(`${path}/check`, auth.require('autopost'), async (req, res, next) => {
    try {
      const r = await autopost.check((await autopost.conf()).channel);
      res.flash(r.ok ? 'ok' : 'err', r.ok ? `Всё в порядке: бот @${r.bot} может публиковать в «${r.title}»` : `Не получилось: ${r.error}`);
      res.redirect(A);
    } catch (e) { next(e); }
  });

  // Действия с очередью: ⤒ ↑ ↓ ⤓, опубликовать, убрать, убрать выбранные, перемешать
  router.post(`${path}/queue`, auth.require('autopost'), async (req, res, next) => {
    try {
      const raw = String(req.body.do || '');
      const i = raw.indexOf('|');
      const act = i < 0 ? raw : raw.slice(0, i);
      const key = i < 0 ? '' : raw.slice(i + 1).slice(0, 300);
      const back = `${A}${req.body.n && req.body.n !== '50' ? `?n=${clampInt(req.body.n, 50, 100000, 50)}` : ''}`;
      if (['top', 'up', 'down', 'bottom'].includes(act)) await autopost.move(key, act);
      else if (act === 'remove') { await autopost.remove([key]); res.flash('ok', 'Товар убран из очереди: он вернётся не раньше чем через срок повтора'); }
      else if (act === 'remove-selected') {
        const keys = [].concat(req.body.sel || []).map(String).slice(0, 1000);
        await autopost.remove(keys);
        res.flash(keys.length ? 'ok' : 'err', keys.length ? `Убрано из очереди: ${keys.length}` : 'Отметьте посты галочками');
      } else if (act === 'shuffle') { await autopost.shuffle(); res.flash('ok', 'Очередь перемешана'); }
      else if (act === 'post') {
        const r = await autopost.postKey(key);
        res.flash(r.ok ? 'ok' : 'err', r.ok ? 'Опубликовано в канале' : `Не опубликовано: ${r.error}`);
      }
      res.redirect(back);
    } catch (e) { next(e); }
  });

  // Свой текст поста для одного товара из очереди
  router.get(`${path}/item`, auth.require('autopost'), async (req, res, next) => {
    try {
      const key = String(req.query.key || '').slice(0, 300);
      const st = await autopost.conf();
      const item = (await autopost.queue({ limit: 100000 })).find((x) => x.m.key === key);
      if (!item) { res.flash('err', 'Товара уже нет в очереди'); return res.redirect(A); }
      const m = item.m;
      const tpl = item.caption || (autopost.noSizes || m.sizes.some((z) => z.qty > 0 && z.size) ? st.template : st.templateOne);
      const body = html`<section class="card card--pad">
        <h2>${m.title || m.fullName}</h2>
        <div class="aptpl">
          <form method="post" action="${A}/item" class="mform__grid">${req.adminCsrf}<input type="hidden" name="key" value="${m.key}">
            <label class="field field--wide">Текст поста для этого товара <span class="muted">(подстановки те же, что в шаблоне: {название}, {артикул}, {размеры}, {цена}...)</span>
              <textarea name="caption" rows="12" maxlength="2000">${tpl}</textarea></label>
            <div class="mform__foot">
              <button class="btn btn--ghost" type="submit" name="reset" value="1">Вернуть общий шаблон</button>
              <button class="btn btn--primary" type="submit">Сохранить</button></div>
            <p class="muted field--wide">${item.caption ? 'Сейчас у товара свой текст.' : 'Сейчас у товара общий шаблон; сохраните, чтобы задать свой.'} Размеры и цена подставятся в момент публикации.</p>
          </form>
          <div class="appreview"><div class="apost"><img src="${A}/preview.jpg?key=${encodeURIComponent(m.key)}" alt="" width="220" height="220">
            <p>${previewHtml(autopost.captionWith(m, st, item.caption))}</p></div></div>
        </div></section>`;
      await render(req, res, nav, { title: 'Текст поста', body, wide: true, actions: html`<a class="btn btn--ghost btn--sm" href="${A}">К очереди</a>` });
    } catch (e) { next(e); }
  });

  router.post(`${path}/item`, auth.require('autopost'), async (req, res, next) => {
    try {
      const key = String(req.body.key || '').slice(0, 300);
      const text = req.body.reset === '1' ? '' : String(req.body.caption || '').replace(/\r/g, '').trim();
      if (text && !/\{(полное_)?название\}/.test(text)) { res.flash('err', 'В тексте нужна подстановка {название}: это ссылка на товар'); return res.redirect(`${A}/item?key=${encodeURIComponent(key)}`); }
      await autopost.setCaption(key, text);
      res.flash('ok', text ? 'Свой текст сохранён' : 'Снова общий шаблон');
      res.redirect(`${A}/item?key=${encodeURIComponent(key)}`);
    } catch (e) { next(e); }
  });

  router.post(`${path}/now`, auth.require('autopost'), async (req, res, next) => {
    try {
      const r = await autopost.postNext();
      res.flash(r.ok ? 'ok' : 'err', r.ok ? 'Опубликовано в канале' : `Не опубликовано: ${r.error}`);
      res.redirect(A);
    } catch (e) { next(e); }
  });

};
