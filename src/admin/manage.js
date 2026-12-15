'use strict';
// Настройки магазина: доставка и оплата, сотрудники, контакты, свой пароль.
const { html } = require('../html');
const { str, slugify, normalizePhone } = require('../util');
const { SmsError } = require('../sms');
const sec = require('../security');
const { ROLES } = require('./auth');
const { telegramUrl } = require('../shopviews');
const { SOCIALS, socialUrl, BADGES, DEFAULT_BADGES, mapFor } = require('../site');

const KIND = { pickup: 'Самовывоз', courier: 'Курьер', tc: 'Транспортная компания' };
const money = (v) => { const n = parseFloat(String(v ?? '').replace(',', '.').replace(/\s/g, '')); return Number.isFinite(n) && n >= 0 ? Math.min(n, 1e7) : 0; };

module.exports = function mount({ db, auth, render, fmt, router, settings, delivery, notifier, carriers, cfg, payments, sms, mail, bot, catalog, seo, feed }) {
  // ---------- Доставка и оплата ----------
  router.get('/delivery', auth.require('delivery'), async (req, res, next) => {
    try {
      delivery.invalidate();
      const d = await delivery.all();
      const tcs = d.methods.filter((m) => m.kind === 'tc');
      const pre = { ...settings.defaults.preorder, ...((await settings.get()).preorder || {}) };
      const body = html`
      <section class="card card--pad">
        <header class="card__h"><div><h2>Обувь под заказ</h2>
          <p class="muted">На карточке обуви показывается вся размерная сетка бренда (сетка - в «Автовыкладка» → «Размерная сетка для постов»). Размеры, которых нет в наличии, можно заказать
            «под заказ» по той же цене, только с предоплатой. При оформлении покупатель выбирает срок: обычная доставка или экспресс с доплатой.</p></div></header>
        <form method="post" action="/admin/delivery/preorder" class="mform__grid">${req.adminCsrf}
          <label class="check field--wide"><input type="checkbox" name="enabled" ${pre.enabled ? 'checked' : ''}><span>Продавать обувь под заказ</span></label>
          <label class="field">Обычная доставка, срок<input name="normal" value="${pre.normal}" maxlength="40" placeholder="25-35 дней"></label>
          <label class="field">Экспресс, срок<input name="express" value="${pre.express}" maxlength="40" placeholder="7-14 дней"></label>
          <label class="field">Доплата за экспресс, ₽<input name="expressFee" value="${pre.expressFee}" inputmode="numeric" maxlength="7"></label>
          <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button></div>
        </form>
      </section>
      <section class="card card--pad">
        <header class="card__h"><div><h2>Расчёт по API</h2><p class="muted">Транспортные компании могут считать цену и срок доставки онлайн: покупатель выбирает город и пункт выдачи из списка, цену считает сервер. Если API недоступен, действует фиксированная цена из настроек ниже.</p></div></header>
        <ul class="apilist">${tcs.map((m) => html`<li><b>${m.title}</b>
          ${carriers.has(m.code)
            ? html`<span class="chip chip--green">подключён</span>
              <form class="inline" method="post" action="/admin/delivery/check/${m.code}">${req.adminCsrf}<button class="btn btn--sm" type="submit">Проверить подключение</button></form>`
            : html`<span class="chip chip--gray">цена фиксированная</span>${m.code === 'cdek' ? html` <span class="muted">Для расчёта по API задайте на сервере в <code>.env</code> ключи <code>CDEK_ACCOUNT</code>, <code>CDEK_SECURE</code> и город отправления <code>CDEK_FROM_CITY</code> (подробности в README)</span>` : html` <span class="muted">расчёт по API для этой компании пока не подключён</span>`}`}</li>`)}</ul>
      </section>
      <section class="card card--pad">
        <header class="card__h"><div><h2>Способы доставки</h2><p class="muted">Покупатель видит активные способы на странице оформления. Бесплатная доставка включается от указанной суммы заказа. Для транспортных компаний цена - «от»: окончательно её подтверждает менеджер.</p></div></header>
        <div class="mlist">
          ${d.methods.map((m) => html`<form class="mform${m.active ? '' : ' is-hidden'}" method="post" action="/admin/delivery/method/${m.code}">${req.adminCsrf}
            <div class="mform__head"><b>${m.title}</b><span class="chip chip--gray">${KIND[m.kind]}</span><label class="check check--end"><input type="checkbox" name="active" ${m.active ? 'checked' : ''}><span>Включён</span></label></div>
            <div class="mform__grid">
              <label class="field">Название<input name="title" value="${m.title}" maxlength="60" required></label>
              <label class="field">Срок<input name="eta" value="${m.eta}" maxlength="60" placeholder="2-6 дней"></label>
              <label class="field">Стоимость, ₽<input name="price" inputmode="decimal" value="${m.price}"></label>
              <label class="field">${m.kind === 'tc' ? 'Доплата за доставку до двери, ₽' : 'Доплата до двери, ₽'}<input name="door_extra" inputmode="decimal" value="${m.door_extra}"></label>
              <label class="field">Бесплатно от суммы, ₽<input name="free_from" inputmode="decimal" value="${m.free_from ?? ''}" placeholder="не бесплатно"></label>
              <label class="field">Города<input name="cities" value="${m.cities}" maxlength="200" placeholder="пусто - любой город; или: Москва, Санкт-Петербург"></label>
              <label class="field field--wide">Описание<input name="description" value="${m.description}" maxlength="200"></label>
              <label class="field">Порядок<input name="sort" type="number" value="${m.sort}" min="0" max="999"></label>
            </div>
            <div class="mform__foot"><button class="btn btn--primary btn--sm" type="submit">Сохранить</button></div>
          </form>`)}
        </div>
        <form class="inline inline--wrap" method="post" action="/admin/delivery/method">${req.adminCsrf}
          <b>Добавить способ:</b>
          <input name="title" placeholder="Например, Яндекс Доставка" maxlength="60" required>
          <select name="kind" aria-label="Тип"><option value="tc">Транспортная компания</option><option value="courier">Курьер</option><option value="pickup">Самовывоз</option></select>
          <button class="btn btn--sm" type="submit">Добавить</button></form>
      </section>

      <section class="card card--pad">
        <header class="card__h"><div><h2>Пункты самовывоза</h2><p class="muted">Адреса, где покупатель может забрать и примерить заказ</p></div></header>
        <div class="mlist">
          ${d.points.map((p) => html`<form class="mform${p.active ? '' : ' is-hidden'}" method="post" action="/admin/delivery/point/${p.id}">${req.adminCsrf}
            <div class="mform__grid">
              <label class="field">Название<input name="title" value="${p.title}" maxlength="80" required></label>
              <label class="field">Адрес<input name="address" value="${p.address}" maxlength="160" required></label>
              <label class="field">Часы работы<input name="hours" value="${p.hours}" maxlength="80"></label>
              <label class="check check--end"><input type="checkbox" name="active" ${p.active ? 'checked' : ''}><span>Работает</span></label>
            </div>
            <div class="mform__foot"><button class="btn btn--primary btn--sm" type="submit">Сохранить</button></div></form>`)}
        </div>
        <form class="inline inline--wrap" method="post" action="/admin/delivery/point">${req.adminCsrf}
          <b>Добавить пункт:</b><input name="title" placeholder="Название" required maxlength="80"><input name="address" placeholder="Адрес" required maxlength="160">
          <button class="btn btn--sm" type="submit">Добавить</button></form>
      </section>
      <section class="card card--pad"><h2>Оплата</h2>
        <p>Сейчас доступны два способа: <b>онлайн (картой или по СБП)</b> - менеджер присылает ссылку на оплату после подтверждения заказа, и <b>при получении</b> - для самовывоза и курьера. Для транспортных компаний сайт требует предоплату.</p>
        <p class="muted">Автоматическая оплата на сайте (эквайринг) подключается отдельно: нужны договор с банком или платёжным сервисом и ключи доступа.</p></section>`;
      await render(req, res, 'delivery', { title: 'Доставка и оплата', body });
    } catch (e) { next(e); }
  });

  router.post('/delivery/preorder', auth.require('delivery'), async (req, res, next) => {
    try {
      const fee = String(req.body.expressFee ?? '').replace(/[\s ₽]/g, '');
      const normal = String(req.body.normal || '').trim().slice(0, 40);
      const express = String(req.body.express || '').trim().slice(0, 40);
      if (!/^\d{1,6}$/.test(fee)) res.flash('err', 'Доплата за экспресс: целое число рублей, например 3000 (0 - без доплаты)');
      else if (!normal || !express) res.flash('err', 'Укажите сроки обычной доставки и экспресса, например «25-35 дней» и «7-14 дней»');
      else {
        await settings.set({ preorder: { enabled: req.body.enabled === 'on', normal, express, expressFee: Number(fee) } });
        catalog.invalidate();
        res.flash('ok', 'Сохранено');
      }
      res.redirect('/admin/delivery');
    } catch (e) { next(e); }
  });

  router.post('/delivery/method/:code', auth.require('delivery'), async (req, res, next) => {
    try {
      const b = req.body;
      const free = String(b.free_from || '').trim() === '' ? null : money(b.free_from);
      await db.query(
        `UPDATE webshop.delivery_methods SET title = $2, description = $3, price = $4, door_extra = $5, free_from = $6, eta = $7, cities = $8, active = $9, sort = $10 WHERE code = $1`,
        [req.params.code, str(b.title, 60) || 'Доставка', str(b.description, 200), money(b.price), money(b.door_extra), free, str(b.eta, 60), str(b.cities, 200), b.active === 'on', Math.min(999, Math.max(0, parseInt(b.sort, 10) || 0))]);
      delivery.invalidate();
      res.flash('ok', 'Способ доставки сохранён');
      res.redirect('/admin/delivery');
    } catch (e) { next(e); }
  });
  // Проверка подключения к API перевозчика: ключи, город отправления, подсказка города, тестовый тариф, пункты выдачи
  router.post('/delivery/check/:code', auth.require('delivery'), async (req, res, next) => {
    try {
      const carrier = carriers.get(String(req.params.code));
      if (!carrier) { res.flash('err', 'Расчёт по API для этого способа не подключён'); return res.redirect('/admin/delivery'); }
      const steps = await carrier.check();
      const allOk = steps.every((x) => x.ok) && steps.length >= 4;
      const body = html`
      <section class="card card--pad">
        <header class="card__h"><div><h2>Проверка подключения: ${carrier.title}</h2>
          <p class="muted">${allOk ? 'Всё работает: цена и срок считаются по API.' : 'Есть проблема. Исправьте её на сервере в .env и пересоздайте контейнер, затем проверьте снова.'}</p></div></header>
        <ul class="apilist">${steps.map((x) => html`<li><span class="chip ${x.ok ? 'chip--green' : 'chip--red'}">${x.ok ? 'ок' : 'ошибка'}</span> <b>${x.title}</b> <span class="muted">${x.info}</span></li>`)}</ul>
        <p><a class="btn" href="/admin/delivery">Назад к доставке</a></p>
      </section>`;
      await render(req, res, 'delivery', { title: 'Проверка подключения', body });
    } catch (e) { next(e); }
  });

  router.post('/delivery/method', auth.require('delivery'), async (req, res, next) => {
    try {
      const kind = ['pickup', 'courier', 'tc'].includes(req.body.kind) ? req.body.kind : 'tc';
      const title = str(req.body.title, 60);
      let code = slugify(title).replace(/[^a-z0-9-]/g, '') || kind;
      const exists = await db.query('SELECT 1 FROM webshop.delivery_methods WHERE code = $1', [code]);
      if (exists.rowCount) code += '-' + sec.randomId(3).toLowerCase().replace(/[^a-z0-9]/g, 'x');
      const sort = (await db.query('SELECT COALESCE(MAX(sort), 0) + 10 AS n FROM webshop.delivery_methods')).rows[0].n;
      if (title) await db.query('INSERT INTO webshop.delivery_methods (code, kind, title, sort, active) VALUES ($1, $2, $3, $4, FALSE)', [code, kind, title, sort]);
      delivery.invalidate();
      res.flash('ok', 'Способ добавлен, но выключен: заполните стоимость и срок, затем включите');
      res.redirect('/admin/delivery');
    } catch (e) { next(e); }
  });
  router.post('/delivery/point/:id', auth.require('delivery'), async (req, res, next) => {
    try {
      const b = req.body;
      await db.query('UPDATE webshop.pickup_points SET title = $2, address = $3, hours = $4, active = $5 WHERE id = $1',
        [parseInt(req.params.id, 10), str(b.title, 80), str(b.address, 160), str(b.hours, 80), b.active === 'on']);
      delivery.invalidate();
      res.flash('ok', 'Пункт сохранён');
      res.redirect('/admin/delivery');
    } catch (e) { next(e); }
  });
  router.post('/delivery/point', auth.require('delivery'), async (req, res, next) => {
    try {
      if (str(req.body.title, 80) && str(req.body.address, 160)) {
        await db.query('INSERT INTO webshop.pickup_points (title, address, sort) VALUES ($1, $2, (SELECT COALESCE(MAX(sort), 0) + 10 FROM webshop.pickup_points))', [str(req.body.title, 80), str(req.body.address, 160)]);
        delivery.invalidate();
        res.flash('ok', 'Пункт добавлен');
      }
      res.redirect('/admin/delivery');
    } catch (e) { next(e); }
  });

  // ---------- Сотрудники ----------
  router.get('/users', auth.require('users'), async (req, res, next) => {
    try {
      const { rows } = await db.query('SELECT id, username, display_name, role, active, created_at, last_login_at FROM webshop.admin_users ORDER BY id');
      const me = req.admin.user.id;
      const body = html`
      <section class="card card--pad">
        <header class="card__h"><div><h2>Роли</h2></div></header>
        <ul class="plainlist">${Object.entries(ROLES).map(([k, r]) => html`<li><span><b>${r.title}</b> <small class="muted">${r.hint}</small></span></li>`)}</ul>
      </section>
      <section class="card card--pad">
        <header class="card__h"><h2>Сотрудники</h2></header>
        <div class="mlist">
          ${rows.map((u) => html`<form class="mform${u.active ? '' : ' is-hidden'}" method="post" action="/admin/users/${u.id}">${req.adminCsrf}
            <div class="mform__head"><b>${u.display_name || u.username}</b><span class="muted">логин: ${u.username}</span>${u.id === me ? html`<span class="chip chip--blue">это вы</span>` : ''}<span class="muted mform__last">${u.last_login_at ? 'вход: ' + fmt.dateTime(u.last_login_at) : 'ещё не входил'}</span></div>
            <div class="mform__grid">
              <label class="field">Имя<input name="display_name" value="${u.display_name}" maxlength="60"></label>
              <label class="field">Роль<select name="role">${Object.entries(ROLES).map(([k, r]) => html`<option value="${k}" ${u.role === k ? 'selected' : ''}>${r.title}</option>`)}</select></label>
              <label class="field">Новый пароль<input name="password" type="password" autocomplete="new-password" placeholder="оставьте пустым, чтобы не менять"></label>
              <label class="check check--end"><input type="checkbox" name="active" ${u.active ? 'checked' : ''}><span>Может входить</span></label>
            </div>
            <div class="mform__foot"><button class="btn btn--primary btn--sm" type="submit">Сохранить</button></div></form>`)}
        </div>
      </section>
      <section class="card card--pad">
        <header class="card__h"><h2>Новый сотрудник</h2></header>
        <form method="post" action="/admin/users" class="mform__grid mform__grid--create">${req.adminCsrf}
          <label class="field">Логин<input name="username" required maxlength="40" autocomplete="off" placeholder="latin, цифры, точка"></label>
          <label class="field">Имя<input name="display_name" maxlength="60" placeholder="Как показывать в админке"></label>
          <label class="field">Роль<select name="role">${Object.entries(ROLES).map(([k, r]) => html`<option value="${k}" ${k === 'manager' ? 'selected' : ''}>${r.title}</option>`)}</select></label>
          <label class="field">Пароль (от 8 знаков)<input name="password" type="password" required minlength="8" autocomplete="new-password"></label>
          <div class="mform__foot"><button class="btn btn--primary" type="submit">Создать</button></div>
        </form>
      </section>`;
      await render(req, res, 'users', { title: 'Сотрудники', body });
    } catch (e) { next(e); }
  });

  router.post('/users', auth.require('users'), async (req, res, next) => {
    try {
      const username = str(req.body.username, 40).toLowerCase();
      const pwErr = sec.validateNewPassword(String(req.body.password || ''));
      const role = ROLES[req.body.role] ? req.body.role : 'manager';
      if (!/^[a-z0-9._-]{3,40}$/.test(username)) res.flash('err', 'Логин: 3-40 знаков, латиница, цифры, точка, дефис, подчёркивание');
      else if (pwErr) res.flash('err', pwErr);
      else {
        const r = await db.query('INSERT INTO webshop.admin_users (username, display_name, password_hash, role) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING RETURNING id',
          [username, str(req.body.display_name, 60), sec.hashPassword(String(req.body.password)), role]);
        res.flash(r.rowCount ? 'ok' : 'err', r.rowCount ? `Сотрудник ${username} создан` : 'Такой логин уже есть');
      }
      res.redirect('/admin/users');
    } catch (e) { next(e); }
  });

  router.post('/users/:id', auth.require('users'), async (req, res, next) => {
    try {
      const id = parseInt(req.params.id, 10);
      const role = ROLES[req.body.role] ? req.body.role : 'manager';
      const active = req.body.active === 'on';
      const pw = String(req.body.password || '');
      if (pw && sec.validateNewPassword(pw)) { res.flash('err', sec.validateNewPassword(pw)); return res.redirect('/admin/users'); }
      const ok = await db.tx(async (c) => {
        // Нельзя остаться без владельца
        const owners = (await c.query("SELECT id FROM webshop.admin_users WHERE role = 'owner' AND active AND id <> $1", [id])).rows.length;
        if (!owners && (role !== 'owner' || !active)) return false;
        await c.query('UPDATE webshop.admin_users SET display_name = $2, role = $3, active = $4 WHERE id = $1', [id, str(req.body.display_name, 60), role, active]);
        if (pw) await c.query('UPDATE webshop.admin_users SET password_hash = $2 WHERE id = $1', [id, sec.hashPassword(pw)]);
        return true;
      });
      res.flash(ok ? 'ok' : 'err', ok ? 'Сохранено' : 'В админке должен остаться хотя бы один активный владелец');
      res.redirect('/admin/users');
    } catch (e) { next(e); }
  });

  // ---------- Оплата: СБП, реквизиты, эквайринг ----------
  async function payCard(req) {
    const p = (await settings.get()).payment;
    const r = p.requisites || {};
    const methods = await payments.methods();
    const chip = (ok, yes, no) => html`<span class="chip ${ok ? 'chip--green' : 'chip--gray'}">${ok ? yes : no}</span>`;
    return html`<section class="card card--pad"><h2>Оплата</h2>
      <p class="muted">Покупатель выбирает способ при оформлении заказа. СБП и перевод идут на счёт из реквизитов, поступление подтверждает менеджер («Оплачен» в карточке заказа). Карта подтверждается автоматически.</p>
      <p>${chip(methods.includes('sbp'), 'СБП включён', 'СБП выключен')} ${chip(methods.includes('transfer'), 'Перевод по реквизитам включён', 'Перевод выключен')}
        ${chip(payments.cardEnabled(), 'Карта онлайн подключена', 'Карта онлайн не подключена')}</p>
      ${payments.cardEnabled() ? '' : html`<p class="muted">Чтобы принимать карты, подключите интернет-эквайринг в ТБанк Бизнес (деньги придут на расчётный счёт по договору) и впишите на сервере в <code>.env</code> ключи терминала
        <code>TBANK_TERMINAL_KEY</code> и <code>TBANK_PASSWORD</code>, а также адрес сайта <code>PUBLIC_URL</code>. Пока карта не подключена, этого способа на оформлении нет. Подробности в README.</p>`}
      <form method="post" action="/admin/settings/payment" class="mform__grid">${req.adminCsrf}
        <label class="check field--wide"><input type="checkbox" name="sbpEnabled" ${p.sbpEnabled ? 'checked' : ''}><span>Принимать оплату по СБП (QR-код)</span></label>
        <label class="field field--wide">Ссылка СБП (QR НСПК)<input name="sbpUrl" value="${p.sbpUrl}" maxlength="300" placeholder="https://qr.nspk.ru/..."></label>
        <label class="check field--wide"><input type="checkbox" name="transferEnabled" ${p.transferEnabled ? 'checked' : ''}><span>Принимать перевод по реквизитам</span></label>
        <label class="field field--wide">Получатель<input name="name" value="${r.name || ''}" maxlength="200"></label>
        <label class="field">ИНН<input name="inn" value="${r.inn || ''}" inputmode="numeric" maxlength="12"></label>
        <label class="field">Расчётный счёт<input name="account" value="${r.account || ''}" inputmode="numeric" maxlength="20"></label>
        <label class="field">Банк<input name="bank" value="${r.bank || ''}" maxlength="120"></label>
        <label class="field">БИК<input name="bik" value="${r.bik || ''}" inputmode="numeric" maxlength="9"></label>
        <label class="field">Корр. счёт<input name="corr" value="${r.corr || ''}" inputmode="numeric" maxlength="20"></label>
        <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить оплату</button></div>
      </form>
    </section>`;
  }
  router.post('/settings/payment', auth.require('settings'), async (req, res, next) => {
    try {
      const v = payments.validatePayment(req.body);
      if (v.error) res.flash('err', v.error);
      else { await settings.set({ payment: v.value }); res.flash('ok', 'Настройки оплаты сохранены'); }
      res.redirect('/admin/settings');
    } catch (e) { next(e); }
  });

  // ---------- Уведомления о заказах ----------
  async function notifyCard(req) {
    const st = await notifier.status();
    const when = (d) => (d ? fmt.dateTime(d) : 'ещё не было');
    return html`<section class="card card--pad"><h2>Уведомления о новых заказах</h2>
      ${st.enabled
        ? html`<p><span class="chip chip--green">Telegram подключён</span> чатов: <b>${st.chats}</b>. Последнее отправлено: ${when(st.last_sent)}.
            ${st.waiting ? html`В очереди: <b>${st.waiting}</b>.` : ''}</p>
          ${st.failed ? html`<p><span class="chip chip--red">Не доставлено</span> после всех попыток: <b>${st.failed}</b>${st.last_error ? html` (${st.last_error})` : ''}. Проверьте токен бота и чат: бот должен быть добавлен в чат и иметь право писать.</p>` : ''}
          ${!st.failed && st.waiting && st.last_error ? html`<p class="muted">Последняя ошибка: ${st.last_error}. Отправка повторится сама.</p>` : ''}
          <form method="post" action="/admin/notify/test">${req.adminCsrf}<button class="btn" type="submit">Отправить тестовое сообщение</button></form>`
        : html`<p><span class="chip chip--gray">Не настроены</span> Новые заказы можно получать в Telegram: создайте бота у <b>@BotFather</b>, добавьте его в нужный чат и впишите на сервере в файл <code>.env</code> строки
            <code>TELEGRAM_BOT_TOKEN</code> и <code>TELEGRAM_CHAT_ID</code> (несколько чатов через запятую), затем перезапустите магазин. Подробности в README.</p>`}
    </section>`;
  }
  router.post('/notify/test', auth.require('settings'), async (req, res, next) => {
    try {
      if (!notifier.enabled()) res.flash('err', 'Telegram не настроен: задайте TELEGRAM_BOT_TOKEN и TELEGRAM_CHAT_ID в .env');
      else {
        const r = await notifier.test();
        const bad = r.filter((x) => !x.ok);
        res.flash(bad.length ? 'err' : 'ok', bad.length ? `Не отправлено: ${bad.map((x) => `${x.chat}: ${x.error}`).join('; ')}` : `Тестовое сообщение отправлено (чатов: ${r.length})`);
      }
      res.redirect('/admin/settings');
    } catch (e) { next(e); }
  });

  // ---------- Вход покупателей: бот, SMS, почта ----------
  async function loginCard(req) {
    const chip = (ok, yes, no) => html`<span class="chip ${ok ? 'chip--green' : 'chip--gray'}">${ok ? yes : no}</span>`;
    const name = bot.enabled() ? bot.knownName() : '';   // страница настроек не ходит в Telegram: имя видно, когда оно уже известно
    const sent = (await db.query("SELECT COUNT(*)::int AS n FROM webshop.auth_codes WHERE channel = 'sms' AND created_at > NOW() - INTERVAL '1 day'")).rows[0].n;
    return html`<section class="card card--pad"><h2>Вход покупателей</h2>
      <p class="muted">Покупатель входит в личный кабинет по коду из письма, Telegram или SMS. Также можно задать пароль в кабинете. Способы без настройки скрыты, остальные работают.</p>
      <p><b>Telegram-бот:</b> ${chip(bot.enabled(), name ? `подключён, @${name}` : 'подключён', 'не настроен')}
        ${bot.enabled() ? '' : html`<span class="muted">Задайте <code>TELEGRAM_BOT_TOKEN</code> в <code>.env</code> (бот у @BotFather).</span>`}</p>
      <p><b>SMS:</b> ${chip(sms.enabled(), `SMS подключены (${cfg.sms.provider}), за сутки отправлено ${sent} из ${cfg.sms.dailyCap}`, 'SMS не настроены')}
        ${sms.enabled() ? '' : html`<span class="muted">Задайте <code>SMS_PROVIDER=smsru</code> и <code>SMS_API_KEY</code> в <code>.env</code>.</span>`}</p>
      <p><b>Почта:</b> ${chip(mail.enabled(), 'Почта подключена: коды входа, сброс пароля и подтверждение адреса', 'Почта не настроена')}
        ${mail.enabled() ? '' : html`<span class="muted">Задайте <code>SMTP_HOST</code>, <code>SMTP_USER</code>, <code>SMTP_PASS</code>, <code>SMTP_FROM</code> в <code>.env</code>. Пока почты нет, пароль восстанавливается кодом из Telegram или SMS.</span>`}</p>
      ${sms.enabled() ? html`<form method="post" action="/admin/settings/test-sms" class="inline">${req.adminCsrf}
        <label class="field"><span class="sr">Телефон для проверки</span><input name="phone" type="tel" inputmode="tel" placeholder="+7 900 123-45-67" required></label>
        <button class="btn" type="submit">Отправить тестовое SMS</button></form>` : ''}
    </section>`;
  }
  router.post('/settings/test-sms', auth.require('settings'), async (req, res, next) => {
    try {
      const phone = normalizePhone(req.body.phone);
      if (!sms.enabled()) res.flash('err', 'SMS не настроены: задайте SMS_PROVIDER и SMS_API_KEY в .env');
      else if (!phone) res.flash('err', 'Укажите телефон в формате +7 900 123-45-67');
      else {
        try {
          await sms.send(phone, `Проверка SMS: магазин ${(await settings.get()).shopName} подключён.`);
          res.flash('ok', 'Тестовое SMS отправлено');
        } catch (e) {
          if (!(e instanceof SmsError)) throw e;
          res.flash('err', `Не удалось отправить SMS: ${e.message}`);
        }
      }
      res.redirect('/admin/settings');
    } catch (e) { next(e); }
  });

  // ---------- Подвал сайта и карта ----------
  function footerCard(req, s) {
    const so = s.socials || {};
    const mp = s.map || {};
    const on = new Set(Array.isArray(s.badges) ? s.badges : DEFAULT_BADGES);
    const m = mapFor(s);
    return html`<section class="card card--pad">
      <header class="card__h"><div><h2>Подвал сайта и карта</h2>
        <p class="muted">Телефон, почта, Telegram для связи, адрес и часы работы берутся из блока «Магазин и контакты» выше, ИНН и продавец - из реквизитов в «Оплате».
        Здесь - соцсети, значки оплаты и доставки и Яндекс Карта над подвалом.</p></div></header>
      <form method="post" action="/admin/settings/footer" class="mform__grid">${req.adminCsrf}
        <h3 class="mform__sub">Социальные сети</h3>
        <p class="muted field--wide">Полная ссылка на страницу, например https://vk.com/shop. Пустое поле - сети нет в подвале.</p>
        ${SOCIALS.map((x) => html`<label class="field">${x.title}<input name="soc_${x.key}" value="${so[x.key] || ''}" maxlength="200" placeholder="${x.key === 'telegram' ? 'https://t.me/канал' : 'https://' + x.hosts[0] + '/...'}"></label>`)}
        <label class="field">Год открытия магазина<input name="since" value="${(s.legal || {}).since || ''}" inputmode="numeric" maxlength="4" placeholder="2021"></label>

        <h3 class="mform__sub">Значки оплаты и доставки</h3>
        <div class="field--wide badgepick">${BADGES.map((b) => html`<label class="check"><input type="checkbox" name="badges" value="${b.key}" ${on.has(b.key) ? 'checked' : ''}><span>${b.title}</span></label>`)}</div>

        <h3 class="mform__sub">Яндекс Карта</h3>
        <p class="muted field--wide">Впишите адрес, координаты («55.743800, 37.500500» - скопируйте точку на Яндекс Картах), ссылку с Яндекс Карт
          или ссылку/код из <a href="https://yandex.ru/map-constructor/" target="_blank" rel="noopener">конструктора карт</a>. Пусто - на карте адрес магазина.
          ${m ? html`Сейчас: <a href="${m.open}" target="_blank" rel="noopener">открыть точку на Яндекс Картах</a>.` : html`<b>Сейчас карты нет</b>: не указан адрес или показ выключен.`}</p>
        <label class="field field--wide">Где магазин на карте<input name="map_query" value="${mp.query || ''}" maxlength="600" placeholder="${s.address || 'Москва, ул. Примерная, 1'}"></label>
        <label class="field">Заголовок блока<input name="map_title" value="${mp.title || 'Как нас найти'}" maxlength="60"></label>
        <label class="field">Масштаб (3-19)<input name="map_zoom" type="number" min="3" max="19" value="${mp.zoom || 16}"></label>
        <label class="field field--wide">Как добраться (подсказка под адресом)<input name="map_note" value="${mp.note || ''}" maxlength="200" placeholder="5 минут пешком от метро, вход со двора"></label>
        <fieldset class="field--wide radios"><legend>Где показывать карту</legend>
          ${[['all', 'Над подвалом на всех страницах (кроме корзины, оформления и кабинета)'], ['home', 'Только на главной и в «Контактах»'], ['off', 'Нигде']].map(([v, t]) => html`<label class="check"><input type="radio" name="map_show" value="${v}" ${(mp.show || 'all') === v ? 'checked' : ''}><span>${t}</span></label>`)}
        </fieldset>
        <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить подвал и карту</button></div>
      </form>
    </section>`;
  }
  router.post('/settings/footer', auth.require('settings'), async (req, res, next) => {
    try {
      const b = req.body;
      const s = await settings.get();
      const socials = {};
      const bad = [];
      for (const x of SOCIALS) {
        const v = str(b['soc_' + x.key], 200);
        socials[x.key] = v ? socialUrl(x.key, v) : '';
        if (v && !socials[x.key]) bad.push(x.title);
      }
      if (bad.length) { res.flash('err', `Не похоже на ссылку: ${bad.join(', ')}. Нужна ссылка вида https://${SOCIALS.find((x) => x.title === bad[0]).hosts[0]}/...`); return res.redirect('/admin/settings'); }
      const since = str(b.since, 4);
      const yNow = new Date().getFullYear();
      if (since && !(/^\d{4}$/.test(since) && Number(since) >= 1990 && Number(since) <= yNow)) { res.flash('err', `Год открытия: четыре цифры, от 1990 до ${yNow}`); return res.redirect('/admin/settings'); }
      const pick = [].concat(b.badges || []).flatMap((v) => String(v).split(','));
      const badges = BADGES.map((x) => x.key).filter((k) => pick.includes(k));
      const map = {
        query: str(b.map_query, 600),
        title: str(b.map_title, 60) || 'Как нас найти',
        zoom: Math.min(19, Math.max(3, parseInt(b.map_zoom, 10) || 16)),
        note: str(b.map_note, 200),
        show: ['all', 'home', 'off'].includes(b.map_show) ? b.map_show : 'all',
      };
      if (map.query && /^https?:/i.test(map.query) && !mapFor({ map })) { res.flash('err', 'Карта: ссылка не с Яндекс Карт или в ней нет точки. Впишите адрес или координаты'); return res.redirect('/admin/settings'); }
      await settings.set({ socials, badges, map, legal: { ...(s.legal || {}), since } });
      res.flash('ok', 'Подвал и карта сохранены');
      res.redirect('/admin/settings');
    } catch (e) { next(e); }
  });

  // ---------- Настройки магазина ----------
  router.get('/settings', auth.require('settings'), async (req, res, next) => {
    try {
      const s = await settings.get();
      const body = html`
      <section class="card card--pad">
        <header class="card__h"><div><h2>Магазин и контакты</h2><p class="muted">Показываются в шапке, подвале и на странице доставки</p></div></header>
        <form method="post" action="/admin/settings" class="mform__grid">${req.adminCsrf}
          <label class="field">Название магазина<input name="shopName" value="${s.shopName}" maxlength="40" required></label>
          <label class="field">Телефон<input name="phone" value="${s.phone}" maxlength="40"></label>
          <label class="field">Почта<input name="email" type="email" value="${s.email}" maxlength="80"></label>
          <label class="field">Часы работы<input name="hours" value="${s.hours}" maxlength="80"></label>
          <label class="field field--wide">Адрес магазина<input name="address" value="${s.address}" maxlength="160"></label>
          <label class="field field--wide">Telegram (канал или аккаунт для связи)<input name="telegram" value="${s.telegram}" maxlength="80" placeholder="@shop или https://t.me/shop"></label>
          <h3 class="field--wide mform__sub">Юридические данные в подвале сайта</h3>
          <p class="muted field--wide">Плашка внизу каждой страницы: продавец, ИНН, ОГРНИП, адрес. Продавец и ИНН берутся из реквизитов в блоке «Оплата» ниже.
            Сейчас: <b>${(s.payment.requisites || {}).name || 'продавец не указан'}</b>, ИНН ${(s.payment.requisites || {}).inn || 'не указан'}.</p>
          <label class="field">ОГРНИП или ОГРН<input name="ogrnip" value="${(s.legal || {}).ogrnip || ''}" inputmode="numeric" maxlength="15" pattern="\\d{13}|\\d{15}" title="13 цифр (ОГРН) или 15 цифр (ОГРНИП)"></label>
          <label class="field">Юридический адрес<input name="legalAddress" value="${(s.legal || {}).address || ''}" maxlength="200" placeholder="Если отличается от адреса магазина"></label>
          <label class="field field--wide">Строка о магазине<input name="about" value="${(s.legal || {}).about || ''}" maxlength="200" placeholder="${s.shopName} - магазин оригинальной обуви, одежды и аксессуаров"></label>
          <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button></div>
        </form>
      </section>
      ${footerCard(req, s)}
      ${await seoCard(req, s)}
      ${await adsCard()}
      <section class="card card--pad"><h2>Откуда берутся товары</h2>
        <p>Модели, цены, фото и остатки сайт читает из общей базы приложения «Склад» (только чтение) и обновляет раз в полминуты. Размеры одной модели склеиваются по артикулу: <code>DD1391-100_42</code> - модель <code>DD1391-100</code>, размер 42. Заказы с сайта держат товар в резерве, пока их не отправили: после отправки списывайте его в приложении.</p>
        <p class="muted">Цены меняются в приложении. Здесь они не правятся.</p></section>
      ${await payCard(req)}
      ${await notifyCard(req)}
      ${await loginCard(req)}`;
      await render(req, res, 'settings', { title: 'Настройки', body });
    } catch (e) { next(e); }
  });
  router.post('/settings', auth.require('settings'), async (req, res, next) => {
    try {
      const b = req.body;
      const s0 = await settings.get();
      const ogrnip = str(b.ogrnip, 20).replace(/\s+/g, '');
      if (ogrnip && !/^(\d{13}|\d{15})$/.test(ogrnip)) { res.flash('err', 'ОГРН - 13 цифр, ОГРНИП - 15 цифр'); return res.redirect('/admin/settings'); }
      const tg = str(b.telegram, 80);
      if (tg && !telegramUrl(tg)) { res.flash('err', 'Telegram: укажите @имя или ссылку https://t.me/имя'); return res.redirect('/admin/settings'); }
      await settings.set({ shopName: str(b.shopName, 40) || 'Магазин', phone: str(b.phone, 40), email: str(b.email, 80), hours: str(b.hours, 80), address: str(b.address, 160),
        telegram: tg, legal: { ...(s0.legal || {}), ogrnip, address: str(b.legalAddress, 200), about: str(b.about, 200) } });
      res.flash('ok', 'Настройки сохранены');
      res.redirect('/admin/settings');
    } catch (e) { next(e); }
  });

  // ---------- Поисковики: подтверждение сайта в Яндекс.Вебмастере и Google Search Console, IndexNow ----------
  // В поле можно вставить и сам код, и всю строку <meta name="yandex-verification" content="..."> - код из неё достаём сами
  const verCode = (v) => { const t = String(v || '').trim(); const m = t.match(/content\s*=\s*["']([^"']+)["']/i); return (m ? m[1] : t).replace(/[^\w-]/g, '').slice(0, 100); };
  async function seoCard(req, s) {
    const st = seo ? await seo.status() : null;
    const v = s.seo || {};
    const site = cfg.publicUrl || '';
    const chip = (ok, yes, no) => html`<span class="chip ${ok ? 'chip--green' : 'chip--gray'}">${ok ? yes : no}</span>`;
    return html`<section class="card card--pad"><h2>Поисковики: Яндекс и Google</h2>
      <p class="muted">Чтобы магазин находили в поиске: добавьте сайт в <a href="https://webmaster.yandex.ru/" target="_blank" rel="noopener">Яндекс.Вебмастер</a> и <a href="https://search.google.com/search-console" target="_blank" rel="noopener">Google Search Console</a>,
        выберите подтверждение «Метатег», скопируйте код сюда и сохраните. Затем там же нажмите «Проверить» и добавьте карту сайта ${site ? html`<code>${site}/sitemap.xml</code>` : html`<code>/sitemap.xml</code>`}.</p>
      <p>${chip(Boolean(site), `Адрес сайта: ${site}`, 'Адрес сайта не задан (PUBLIC_URL в .env)')}
        ${st ? chip(st.on, 'Новые страницы сразу сообщаются Яндексу (IndexNow)', 'IndexNow выключен') : ''}
        ${st ? html`<span class="chip chip--gray">Страниц моделей и разделов: ${st.pages}</span>` : ''}
        ${st && st.sent ? html`<span class="chip chip--gray">Отправлено в Яндекс: ${st.sent}${st.last ? ` · последний раз ${fmt.dateTime ? fmt.dateTime(st.last) : new Date(st.last).toLocaleString('ru-RU', { timeZone: 'Europe/Moscow' })}` : ''}</span>` : ''}</p>
      ${st && st.error ? html`<p class="flash flash--err" role="alert">Ошибка IndexNow: ${st.error}</p>` : ''}
      ${!site ? html`<p class="muted">Без адреса сайта поисковики получат ссылки с внутренним адресом сервера. Впишите на сервере в файл <code>.env</code> строку <code>PUBLIC_URL=https://ваш-домен.ru</code> и перезапустите сайт.</p>` : ''}
      <h3>Товарные фиды для рекламы и «Товаров» в поиске</h3>
      <p class="muted">Файлы со всеми товарами в наличии (цены, фото, размеры) - сайт обновляет их сам. Вставьте адрес туда, где просят «ссылку на фид» или «YML»:</p>
      <ul class="muted">
        <li><b>Яндекс</b> (Директ - товарная кампания, «Товары» в поиске Яндекса, Яндекс Бизнес): <code>${site || ''}/feed/yandex.yml</code></li>
        <li><b>Google Merchant Center</b> (Google Покупки и реклама): <code>${site || ''}/feed/google.xml</code></li>
      </ul>
      <form method="post" action="/admin/settings/seo" class="mform__grid">${req.adminCsrf}
        <label class="field">Код Яндекс.Вебмастера<input name="yandex" value="${v.yandex || ''}" maxlength="300" placeholder="например 1a2b3c4d5e6f7a8b"></label>
        <label class="field">Код Google Search Console<input name="google" value="${v.google || ''}" maxlength="300" placeholder="например AbCdEf…"></label>
        <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button>
          ${st && st.on ? html`<button class="btn" type="submit" formaction="/admin/settings/seo/ping">Отправить новые страницы в Яндекс сейчас</button>` : ''}</div>
      </form></section>`;
  }
  // Реклама: ссылки на товарный фид и цели Метрики. Сами кампании создаются в кабинетах Яндекс Директа и VK Рекламы (docs/reklama.md)
  const GOALS = [['order', 'Заказ оформлен (главная цель для рекламы)'], ['cart_add', 'Добавил в корзину'], ['checkout', 'Перешёл к оформлению'],
    ['phone', 'Нажал на телефон'], ['telegram', 'Написал в Telegram'], ['watch', 'Подписался на снижение цены']];
  async function adsCard() {
    const site = cfg.publicUrl || '';
    const base = site || 'https://ваш-домен.ru';
    const total = feed ? await feed.count().catch(() => 0) : 0;
    const types = [...new Set((catalog.models || []).filter((m) => m.dept === 'electronics' && m.inStock).map((m) => m.type))].slice(0, 12);
    const link = (q, label) => html`<li><code>${base}/feed/yandex.yml${q}</code> <span class="muted">${label}</span></li>`;
    return html`<section class="card card--pad"><h2>Реклама: Яндекс Директ, Товары, VK</h2>
      <p class="muted">Товарный фид - список всех товаров в наличии с ценой, фото и разделом. Он обновляется сам вместе с каталогом. Вставьте ссылку в Яндекс Директ (Единая перфоманс-кампания или «Товарная кампания» → «Фид»), в Яндекс.Вебмастер (Товары и цены) и в VK Рекламу (Каталоги товаров). Пошаговая инструкция - в файле <code>docs/reklama.md</code>.</p>
      <p><span class="chip ${total ? 'chip--green' : 'chip--gray'}">Товаров в фиде: ${total}</span>
        <span class="chip ${cfg.metrikaId ? 'chip--green' : 'chip--gray'}">${cfg.metrikaId ? `Метрика подключена: ${cfg.metrikaId}` : 'Метрика не подключена (YANDEX_METRIKA_ID в .env)'}</span>
        ${site ? '' : html`<span class="chip chip--gray">Нет адреса сайта (PUBLIC_URL)</span>`}</p>
      <ul class="plain">${link('', 'все товары')}${link('?dept=elektronika', 'только электроника')}${link('?dept=obuv', 'только обувь')}
        ${types.map((t) => link(`?dept=elektronika&type=${encodeURIComponent(t)}`, t))}</ul>
      <h3 class="mform__sub">Цели в Метрике</h3>
      <p class="muted">В Метрике: Настройки → Цели → Добавить цель → «JavaScript-событие», идентификатор - как в списке. Покупки, корзина и просмотры товаров (электронная коммерция) передаются сами: включите в настройках счётчика «Электронная коммерция», контейнер <code>dataLayer</code>.</p>
      <ul class="plain">${GOALS.map(([k, t]) => html`<li><code>${k}</code> - ${t}</li>`)}</ul></section>`;
  }

  router.post('/settings/seo', auth.require('settings'), async (req, res, next) => {
    try {
      const s0 = await settings.get();
      await settings.set({ seo: { ...(s0.seo || {}), yandex: verCode(req.body.yandex), google: verCode(req.body.google) } });
      res.flash('ok', 'Коды сохранены. Теперь нажмите «Проверить» в Вебмастере и Search Console');
      res.redirect('/admin/settings');
    } catch (e) { next(e); }
  });
  router.post('/settings/seo/ping', auth.require('settings'), async (req, res, next) => {
    try {
      const r = seo ? await seo.pingIndexNow({ force: true }) : { skipped: 'off' };
      res.flash(r.error ? 'err' : 'ok', r.error ? `Яндекс не принял: ${r.error}` : r.skipped ? 'IndexNow выключен: нужен адрес сайта PUBLIC_URL' : r.sent ? `Отправлено страниц: ${r.sent}` : 'Новых страниц нет: все уже отправлены');
      res.redirect('/admin/settings');
    } catch (e) { next(e); }
  });

  // ---------- Свой пароль ----------
  router.get('/account', auth.require('account'), async (req, res, next) => {
    try {
      const u = req.admin.user;
      const body = html`
      <section class="card card--pad narrow">
        <h2>${u.name}</h2><p class="muted">Логин: ${u.username} · ${ROLES[u.role].title}</p>
        <form method="post" action="/admin/account" class="form">${req.adminCsrf}
          <label class="field">Текущий пароль<input name="current" type="password" autocomplete="current-password" required></label>
          <label class="field">Новый пароль (от 8 знаков)<input name="password" type="password" autocomplete="new-password" required minlength="8"></label>
          <button class="btn btn--primary" type="submit">Сменить пароль</button>
        </form>
        <p class="muted">После смены пароля вход на других устройствах закроется.</p>
      </section>`;
      await render(req, res, 'account', { title: 'Мой аккаунт', body });
    } catch (e) { next(e); }
  });
  router.post('/account', auth.require('account'), async (req, res, next) => {
    try {
      const u = (await db.query('SELECT id, password_hash FROM webshop.admin_users WHERE id = $1', [req.admin.user.id])).rows[0];
      const err = sec.validateNewPassword(String(req.body.password || ''));
      if (!sec.verifyPassword(String(req.body.current || ''), u.password_hash)) res.flash('err', 'Текущий пароль неверный');
      else if (err) res.flash('err', err);
      else {
        const hash = sec.hashPassword(String(req.body.password));
        await db.query('UPDATE webshop.admin_users SET password_hash = $2 WHERE id = $1', [u.id, hash]);
        auth.startSession(res, { id: u.id, password_hash: hash });
        res.flash('ok', 'Пароль изменён');
      }
      res.redirect('/admin/account');
    } catch (e) { next(e); }
  });
};
