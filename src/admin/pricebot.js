'use strict';
// Раздел «Прайс электроники»: посты с ценами в отдельном Telegram-канале и закреплённое оглавление с кнопками (src/pricebot.js).
const { html, raw } = require('../html');
const { num } = require('../util');
const { parseTimes } = require('../autopost');

module.exports = function mount({ auth, render, router, settings, pricebot, catalog, fmt }) {
  const chip = (cls, text) => html`<span class="chip ${cls}">${text}</span>`;
  // Текст поста Telegram (b, i, a и переносы) - для предпросмотра; текст уже экранирован при сборке
  const tgHtml = (text) => raw(String(text).replace(/\n/g, '<br>').replace(/<a href=/g, '<a target="_blank" rel="noopener" href='));
  const checks = (name, entries, chosen) => html`<div class="apchecks">${entries.map(([v, n]) => html`<label class="check"><input type="checkbox" name="${name}" value="${v}" ${chosen.map((x) => String(x).toLowerCase()).includes(String(v).toLowerCase()) ? 'checked' : ''}><span>${v} <small class="muted">${num(n)}</small></span></label>`)}</div>`;

  router.get('/pricebot', auth.require('pricebot'), async (req, res, next) => {
    try {
      const { st, groups, index } = await pricebot.preview();
      const chat = pricebot.chatOf(st.channel);
      const recent = await pricebot.recent(15);
      const link = await pricebot.indexLink();
      const pool = (catalog.models || []).filter((m) => m.dept === 'electronics' && !m.hidden && m.price > 0 && (!st.onlyInStock || m.inStock));
      const count = (pick) => { const c = new Map(); for (const m of pool) { const k = pick(m); if (k) c.set(k, (c.get(k) || 0) + 1); } return [...c].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ru')); };
      const items = groups.reduce((a, g) => a + g.items.length, 0);
      const posts = groups.reduce((a, g) => a + g.parts.length, 0);
      const ready = pricebot.enabled() && chat;
      const body = html`
      <section class="card card--pad">
        <p class="muted">Сайт ведёт прайс-лист электроники в отдельном Telegram-канале (например, KICKSOLE ELECTRONICS): большие посты с ценами по разделам
          и закреплённый пост «Прайс-лист» с кнопками - кнопка открывает пост своего раздела. Цены берутся с сайта; каждый день в заданное время бот
          сам правит эти же посты под текущие цены (новые посты не появляются, пока не появится новый раздел).</p>
        <p>${!pricebot.enabled() ? chip('chip--amber', 'не задан токен бота') : st.enabled && chat ? chip('chip--green', `включено: обновление в ${st.times.join(', ')}`) : chip('chip--gray', 'обновление по расписанию выключено')}
          ${pricebot.enabled() ? html`<span class="muted">Публикует тот же бот, что и «Автовыкладка»${pricebot.viaRelay ? ', через посредника (AUTOPOST_API_URL)' : ''}.</span>` : ''}
          ${link ? html` <a href="${link}" target="_blank" rel="noopener">Пост-оглавление в канале</a>` : ''}
          ${pricebot.busy() ? chip('chip--amber', 'идёт обновление…') : ''}</p>
        ${!pricebot.enabled() ? html`<p class="hint">Нужен токен бота в файле <code>.env</code> на сервере - тот же, что для «Автовыкладки».</p>` : ''}
        <p class="muted">Сейчас в прайс попадёт <b>${num(items)}</b> ${items % 10 === 1 && items % 100 !== 11 ? 'товар' : 'товаров'}: разделов <b>${groups.length}</b>, постов <b>${posts}</b> (длинный раздел делится на несколько постов).</p>
        <div class="filters">
          <form method="post" action="/admin/pricebot/check">${req.adminCsrf}<button class="btn" type="submit" ${pricebot.enabled() ? '' : 'disabled'}>Проверить канал</button></form>
          <form method="post" action="/admin/pricebot/run">${req.adminCsrf}<button class="btn btn--primary" type="submit" ${ready ? '' : 'disabled'}>Обновить прайс сейчас</button></form>
          <form method="post" action="/admin/pricebot/run" class="filters">${req.adminCsrf}<label class="check"><input type="checkbox" name="fresh" value="1" required><span>удалить прежние посты</span></label><button class="btn btn--ghost" type="submit" ${ready ? '' : 'disabled'}>Выложить заново</button></form>
        </div>
        <p class="muted">«Обновить» правит посты, которые уже в канале (первый раз - выкладывает). «Выложить заново» удаляет прежние посты прайса и публикует всё снова: оглавление окажется последним постом канала.
          Telegram разрешает около 20 сообщений в минуту, поэтому первый выпуск большого прайса идёт несколько минут.</p>
      </section>

      <form method="post" action="/admin/pricebot" class="card card--pad">${req.adminCsrf}
        <h2>Канал и расписание</h2>
        <div class="mform__grid">
          <label class="check field--wide"><input type="checkbox" name="enabled" ${st.enabled ? 'checked' : ''}><span>Обновлять цены в канале каждый день</span></label>
          <label class="field">Канал<input name="channel" value="${st.channel}" placeholder="@kicksole_electronics или -1001234567890" maxlength="100"></label>
          <label class="field">Время обновления по Москве <span class="muted">(можно несколько)</span><input name="times" value="${st.times.join(' ')}" placeholder="10:00" maxlength="200"></label>
          <label class="check field--wide"><input type="checkbox" name="onlyInStock" ${st.onlyInStock ? 'checked' : ''}><span>Только товары в наличии</span></label>
          <label class="check field--wide"><input type="checkbox" name="links" ${st.links ? 'checked' : ''}><span>Название товара - ссылка на товар на сайте</span></label>
          <label class="check field--wide"><input type="checkbox" name="pin" ${st.pin ? 'checked' : ''}><span>Закрепить пост-оглавление в канале</span></label>
        </div>
        <h2>Разделы</h2>
        <div class="mform__grid">
          <fieldset class="field--wide apmode"><legend>Как делить на разделы</legend>
            <label class="check"><input type="radio" name="groupBy" value="brand" ${st.groupBy !== 'type' ? 'checked' : ''}><span><b>Тип и бренд:</b> «Смартфоны Apple», «Смартфоны Samsung», «Наушники Apple»…</span></label>
            <label class="check"><input type="radio" name="groupBy" value="type" ${st.groupBy === 'type' ? 'checked' : ''}><span><b>Только тип:</b> «Смартфоны», «Наушники»…</span></label>
          </fieldset>
          <label class="field">Отдельный раздел бренда - от скольких товаров<input name="minGroup" value="${st.minGroup}" inputmode="numeric" maxlength="3"></label>
          <p class="muted field--wide">Бренды, у которых товаров меньше, собираются в раздел «другие бренды» своего типа.</p>
        </div>
        <p class="muted">Что включать в прайс. Ничего не отмечено в группе - подходит всё.</p>
        <div class="apfilters">
          <fieldset><legend>Тип товара</legend>${checks('types', count((m) => m.type), st.types)}</fieldset>
          <fieldset><legend>Бренды</legend>${checks('brands', count((m) => m.brand), st.brands)}</fieldset>
        </div>
        <h2>Тексты</h2>
        <div class="mform__grid">
          <label class="field field--wide">Пост-оглавление <span class="muted">(первая строка - жирным; <code>{дата}</code> - дата обновления; под текстом - кнопки разделов)</span>
            <textarea name="indexText" rows="7" maxlength="1500">${st.indexText}</textarea></label>
          <label class="field field--wide">Подпись в конце поста с ценами<input name="footer" value="${st.footer}" maxlength="300"></label>
        </div>
        <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button></div>
      </form>

      <section class="card card--pad">
        <h2>Как это будет выглядеть</h2>
        <div class="pbprev">
          <div class="apost"><p>${tgHtml(index)}</p>
            <div class="pbbtns">${groups.length ? groups.map((g) => html`<span>${g.title}</span>`) : html`<span class="muted">нет разделов</span>`}</div></div>
          ${groups.slice(0, 3).map((g) => html`<div class="apost"><p>${tgHtml(g.parts[0])}</p>${g.parts.length > 1 ? html`<p class="muted">… и ещё ${g.parts.length - 1} ${g.parts.length - 1 === 1 ? 'пост' : 'поста'} этого раздела</p>` : ''}</div>`)}
        </div>
        ${groups.length > 3 ? html`<p class="muted">Все разделы: ${groups.map((g, i) => html`${i ? ', ' : ''}${g.title} (${g.items.length})`)}</p>` : ''}
      </section>

      <section class="card card--pad">
        <h2>Последние обновления</h2>
        ${recent.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Когда</th><th>Итог</th></tr></thead><tbody>
          ${recent.map((r) => html`<tr><td>${fmt.dateTime(r.at)}${r.manual ? ' (вручную)' : ''}</td><td>${r.ok ? r.summary : html`<span class="warn">${r.summary}</span>`}</td></tr>`)}</tbody></table></div>`
          : html`<p class="empty-note">Прайс ещё не публиковался.</p>`}
      </section>`;
      await render(req, res, 'pricebot', { title: 'Прайс электроники в Telegram', body, wide: true });
    } catch (e) { next(e); }
  });

  const list = (v) => [...new Set([].concat(v || []).map((x) => String(x).trim().slice(0, 60)).filter(Boolean))].slice(0, 200);
  router.post('/pricebot', auth.require('pricebot'), async (req, res, next) => {
    try {
      const b = req.body;
      const channel = String(b.channel || '').trim().slice(0, 100);
      const tm = parseTimes(b.times);
      const minGroup = parseInt(String(b.minGroup ?? '').trim(), 10);
      const indexText = String(b.indexText || '').replace(/\r/g, '').trim().slice(0, 1500);
      const err = tm.error ? `Время обновления: ${tm.error}` : !(minGroup >= 1 && minGroup <= 999) ? 'Отдельный раздел бренда: от 1 до 999 товаров'
        : !indexText ? 'Напишите текст поста-оглавления'
          : channel && !/^(@[A-Za-z][A-Za-z0-9_]{3,}|-?\d{5,})$/.test(pricebot.chatOf(channel)) ? 'Канал: @имя_канала или числовой номер вида -100…'
            : b.enabled === 'on' && !channel ? 'Укажите канал, чтобы включить обновление' : '';
      if (err) { res.flash('err', err); return res.redirect('/admin/pricebot'); }
      const cur = await pricebot.conf();
      await settings.set({ pricebot: {
        ...cur, enabled: b.enabled === 'on', channel, times: tm.times, groupBy: b.groupBy === 'type' ? 'type' : 'brand', minGroup,
        onlyInStock: b.onlyInStock === 'on', links: b.links === 'on', pin: b.pin === 'on', types: list(b.types), brands: list(b.brands),
        indexText, footer: String(b.footer || '').trim().slice(0, 300),
      } });
      res.flash('ok', 'Сохранено');
      res.redirect('/admin/pricebot');
    } catch (e) { next(e); }
  });

  router.post('/pricebot/check', auth.require('pricebot'), async (req, res, next) => {
    try {
      const r = await pricebot.check((await pricebot.conf()).channel);
      res.flash(r.ok ? 'ok' : 'err', r.ok ? `Всё в порядке: бот @${r.bot} публикует в «${r.title}»${r.member && r.member.can_edit_messages === false ? ', но не может редактировать сообщения - дайте ему это право' : ''}` : `Проблема: ${r.error}`);
      res.redirect('/admin/pricebot');
    } catch (e) { next(e); }
  });

  // Обновить (или выложить заново): ждём до 20 секунд, дальше обновление идёт в фоне
  router.post('/pricebot/run', auth.require('pricebot'), async (req, res, next) => {
    try {
      const job = pricebot.run({ manual: true, fresh: req.body.fresh === '1' });
      const r = await Promise.race([job, new Promise((ok) => { const t = setTimeout(() => ok(null), 20_000); t.unref(); })]);
      if (!r) res.flash('ok', 'Обновление идёт в фоне: Telegram принимает около 20 сообщений в минуту. Обновите страницу через пару минут.');
      else res.flash(r.ok ? 'ok' : 'err', r.ok ? `Прайс обновлён: ${r.summary}` : `Не получилось: ${r.error}`);
      res.redirect('/admin/pricebot');
    } catch (e) { next(e); }
  });
};
