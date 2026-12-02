'use strict';
// Раздел «Автовыкладка»: товары с сайта в Telegram-канал по расписанию (src/autopost.js).
const { html, raw } = require('../html');
const { DEPARTMENTS } = require('../model');
const { photoUrl } = require('../shopviews');
const { rub } = require('../util');

module.exports = function mount({ auth, render, router, settings, autopost, catalog, fmt }) {
  const chip = (cls, text) => html`<span class="chip ${cls}">${text}</span>`;
  // Подпись поста в админке: тот же HTML Telegram, только b, s, a и переносы строк
  const previewHtml = (text) => raw(String(text).replace(/\n/g, '<br>').replace(/<a href=/g, '<a target="_blank" rel="noopener" href='));

  router.get('/autopost', auth.require('autopost'), async (req, res, next) => {
    try {
      const st = (await settings.get()).autopost;
      const q = autopost.enabled() ? await autopost.queue({ limit: 10 }) : [];
      const recent = await autopost.recent(15);
      await catalog.ensure();
      const today = await autopost.postedToday();
      const times = autopost.slots(st).map(autopost.fmtHm);
      const chat = autopost.chatOf(st.channel);
      const pub = /^@/.test(chat) ? chat.slice(1) : '';
      const body = html`
      <section class="card card--pad">
        <p class="muted">Сайт сам выкладывает товары в ваш Telegram-канал: главное фото, название - ссылка на товар на сайте, цена (со скидкой - и старая цена), размеры в наличии и кнопка «${st.button || 'Купить на сайте'}».
          Всё берётся с сайта в момент публикации, поэтому цены и размеры в посте всегда как на сайте.</p>
        <p>${!autopost.enabled() ? chip('chip--amber', 'не задан токен бота') : st.enabled && chat ? chip('chip--green', `включено: ${st.perDay} в день, сегодня выложено ${today}`) : chip('chip--gray', 'выключено')}
          ${autopost.enabled() ? html`<span class="muted">Публикует ${autopost.ownToken ? 'бот из AUTOPOST_BOT_TOKEN' : 'бот сайта (TELEGRAM_BOT_TOKEN)'}.</span>` : ''}</p>
        ${!autopost.enabled() ? html`<p class="hint">Чтобы публиковать, на сервере в файле <code>.env</code> нужен токен бота: <code>AUTOPOST_BOT_TOKEN=...</code> (ваш бот автопостинга) или <code>TELEGRAM_BOT_TOKEN</code> (бот сайта). После правки пересоберите сайт.</p>` : ''}
      </section>
      <form method="post" action="/admin/autopost" class="card card--pad">${req.adminCsrf}
        <h2>Настройки</h2>
        <div class="mform__grid">
          <label class="check field--wide"><input type="checkbox" name="enabled" ${st.enabled ? 'checked' : ''}><span>Выкладывать по расписанию</span></label>
          <label class="field">Канал<input name="channel" value="${st.channel}" placeholder="@kicksole или -1001234567890" maxlength="100"></label>
          <label class="field">Постов в день<input name="perDay" value="${st.perDay}" inputmode="numeric" maxlength="2"></label>
          <label class="field">Первый пост в<input type="time" name="from" value="${st.from}"></label>
          <label class="field">Последний пост в<input type="time" name="to" value="${st.to}"></label>
          <label class="field">Повторять товар не раньше чем через, дней<input name="repeatDays" value="${st.repeatDays}" inputmode="numeric" maxlength="3"></label>
          <label class="field">Метка «Новинка», если товар добавлен не раньше, дней<input name="newDays" value="${st.newDays}" inputmode="numeric" maxlength="3"></label>
          <label class="field">Текст кнопки под постом <span class="muted">(пусто - без кнопки)</span><input name="button" value="${st.button}" maxlength="40"></label>
          <fieldset class="field field--wide"><legend>Какие отделы <span class="muted">(ничего не отмечено - все)</span></legend>
            <div class="filters">${Object.entries(DEPARTMENTS).map(([k, d]) => html`<label class="check"><input type="checkbox" name="depts" value="${k}" ${(st.depts || []).includes(k) ? 'checked' : ''}><span>${d.title}</span></label>`)}</div></fieldset>
          <p class="muted field--wide">Время публикаций сегодня (по Москве): ${times.join(', ')}. Выкладываются только товары, которые видны на сайте и есть в наличии, с фото и ценой:
            сначала те, что ещё ни разу не выкладывались (новые первыми), потом выложенные давно. Если сайт был выключен, пропущенные посты не идут пачкой - не чаще одного в 10 минут.</p>
          <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button></div>
        </div>
      </form>
      <section class="card card--pad">
        <h2>Проверка и ручная публикация</h2>
        <p class="muted">Бот должен быть добавлен в канал администратором с правом публиковать сообщения. Если раньше посты выкладывал ваш бот на reg.ru, выключите там расписание, иначе посты будут идти дважды.</p>
        <div class="filters">
          <form method="post" action="/admin/autopost/check">${req.adminCsrf}<button class="btn" type="submit" ${autopost.enabled() ? '' : 'disabled'}>Проверить канал</button></form>
          <form method="post" action="/admin/autopost/now">${req.adminCsrf}<button class="btn btn--primary" type="submit" ${autopost.enabled() && chat ? '' : 'disabled'}>Опубликовать следующий сейчас</button></form>
          <span class="muted">Ручной пост не уменьшает число постов по расписанию.</span>
        </div>
      </section>
      <section class="card card--pad">
        <h2>Следующие в очереди</h2>
        ${q.length ? html`${q[0] ? html`<div class="apost"><img src="${photoUrl(q[0].m.cover, 360)}" alt="" width="120" height="120" loading="lazy"><p>${previewHtml(autopost.caption(q[0].m, q[0]))}</p></div>` : ''}
          <ol class="muted">${q.map((x) => html`<li>${x.m.fullName || x.m.title} · ${rub(x.m.price)} ${x.lastAt ? html`· выкладывался ${fmt.date(new Date(x.lastAt))}` : html`· ещё не выкладывался`}${x.isNew ? ' · новинка' : ''}</li>`)}</ol>`
          : html`<p class="empty-note">${autopost.enabled() ? 'Выкладывать нечего: товары в наличии уже выложены недавно.' : 'Появится, когда будет задан токен бота.'}</p>`}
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

  const hmOk = (v) => /^([01]\d|2[0-3]):[0-5]\d$/.test(String(v || ''));
  router.post('/autopost', auth.require('autopost'), async (req, res, next) => {
    try {
      const b = req.body;
      const int = (v, lo, hi) => { const n = parseInt(String(v || '').trim(), 10); return Number.isInteger(n) && n >= lo && n <= hi ? n : null; };
      const perDay = int(b.perDay, 1, 24);
      const repeatDays = int(b.repeatDays, 1, 365);
      const newDays = int(b.newDays, 0, 365);
      const channel = String(b.channel || '').trim().slice(0, 100);
      const depts = [].concat(b.depts || []).map(String).filter((d) => DEPARTMENTS[d]);
      const err = perDay === null ? 'Постов в день: от 1 до 24' : !hmOk(b.from) || !hmOk(b.to) || b.from > b.to ? 'Время: первый пост не позже последнего'
        : repeatDays === null ? 'Повтор: от 1 до 365 дней' : newDays === null ? 'Новинка: от 0 до 365 дней'
          : channel && !autopost.chatOf(channel).match(/^(@[A-Za-z][A-Za-z0-9_]{3,}|-?\d{5,})$/) ? 'Канал: @имя_канала или числовой номер вида -100…' : '';
      if (err) { res.flash('err', err); return res.redirect('/admin/autopost'); }
      if (b.enabled === 'on' && !channel) { res.flash('err', 'Укажите канал, чтобы включить выкладку'); return res.redirect('/admin/autopost'); }
      await settings.set({ autopost: { enabled: b.enabled === 'on', channel, perDay, from: b.from, to: b.to, depts, repeatDays, newDays, button: String(b.button || '').trim().slice(0, 40) } });
      res.flash('ok', 'Сохранено');
      res.redirect('/admin/autopost');
    } catch (e) { next(e); }
  });

  router.post('/autopost/check', auth.require('autopost'), async (req, res, next) => {
    try {
      const r = await autopost.check((await settings.get()).autopost.channel);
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
