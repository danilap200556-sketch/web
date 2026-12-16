'use strict';
// Раздел «Автоподбор фото»: моделям без фото сайт сам ищет снимки на белом фоне по артикулу в других магазинах (src/photoauto.js).
const { html } = require('../html');
const { num, str } = require('../util');

module.exports = function mount({ auth, render, router, settings, catalog, photoAuto, cfg, fmt }) {
  const chip = (cls, text) => html`<span class="chip ${cls}">${text}</span>`;

  router.get('/photoauto', auth.require('photoauto'), async (req, res, next) => {
    try {
      const st = await photoAuto.conf();
      const queue = await photoAuto.queue(100000);
      const counts = await photoAuto.counts();
      const recent = await photoAuto.recent(40);
      const noPhoto = (catalog.allModels || []).filter((m) => !m.ext && !(m.photos || []).length).length;
      const { sources, errors } = photoAuto.parseSources(st.sources);
      const last = photoAuto.lastRun();
      // «Проверить артикул»: поиск по магазинам без сохранения, результат - здесь же
      const tArticle = str(req.query.test, 60);
      const testR = tArticle ? await photoAuto.test(tArticle).then((r) => ({ article: tArticle, status: r.status, photos: r.found ? r.found.photos.length : 0, trace: r.trace })) : null;
      const on = st.enabled && cfg.photoAuto && cfg.photoAuto.enabled;
      const web = photoAuto.web();
      const body = html`
      <section class="card card--pad">
        <p class="muted">Моделям без фото сайт сам ищет фото по артикулу <b>по всему интернету</b>: ищет артикул в Яндексе, открывает первые сайты из выдачи
          (кроме соцсетей, видео и маркетплейсов), находит страницу, где написан этот же артикул, и берёт фото товара - только снимки на белом фоне.
          Не нашлось - ищет в магазинах из списка ниже. Найденные фото сразу ставятся на сайт (как свои фото, их видно и можно поменять в «Все товары»).
          Сайт открывает чужие сайты по одному запросу с паузами и соблюдает их правила для роботов (robots.txt); модели обходятся по ${12} каждые 10 минут.</p>
        <p>${on ? chip('chip--green', 'включено') : chip('chip--gray', cfg.photoAuto && cfg.photoAuto.enabled ? 'выключено' : 'выключено на сервере (PHOTO_AUTO=off)')}
          ${photoAuto.busy() ? chip('chip--amber', 'идёт поиск…') : ''}
          ${st.web === false ? chip('chip--gray', 'поиск по интернету выключен') : web.on ? chip('chip--green', `поиск по интернету подключён · запросов сегодня: ${web.used} из ${st.webLimit}`) : chip('chip--amber', 'поиск по интернету не подключён: нет ключа')}
          ${last.at ? html`<span class="muted">Последний заход ${fmt.dateTime(new Date(last.at))}: проверено ${last.done}, найдено ${last.found}.</span>` : ''}</p>
        <dl class="facts">
          <dt>Моделей без фото</dt><dd><b>${num(noPhoto)}</b> <a class="link" href="/admin/products?miss=nophoto">список</a></dd>
          <dt>Ждут поиска</dt><dd>${num(queue.length)} <span class="muted">(с артикулом; не найденные пробуются снова через 7 дней)</span></dd>
          <dt>Нашлось фото</dt><dd>${num(counts.found)}</dd>
          <dt>Не нашлось</dt><dd>${num(counts.notfound)}</dd>
        </dl>
        <div class="filters">
          <form method="post" action="/admin/photoauto/run">${req.adminCsrf}<button class="btn btn--primary" type="submit" ${on && !photoAuto.busy() ? '' : 'disabled'}>Искать сейчас</button></form>
          ${counts.notfound ? html`<form method="post" action="/admin/photoauto/retry">${req.adminCsrf}<button class="btn" type="submit" ${on && !photoAuto.busy() ? '' : 'disabled'}
            title="Модели, где фото не нашлось, будут искать снова сразу, не дожидаясь 7 дней">Искать заново не найденные (${num(counts.notfound)})</button></form>` : ''}
          <form method="get" action="/admin/photoauto" class="filters">
            <input name="test" value="${tArticle}" placeholder="Артикул, например DD8959-100" maxlength="60" required aria-label="Артикул">
            <button class="btn" type="submit">Проверить артикул</button></form>
        </div>
        ${web.error ? html`<p class="flash flash--err" role="alert">${web.error}</p>` : ''}
        ${!web.on && st.web !== false ? html`<details class="muted"><summary>Как подключить поиск по всему интернету</summary><ol>
          <li>Откройте console.yandex.cloud (тот же аккаунт, где сервер сайта), выберите каталог и скопируйте его идентификатор (ID каталога).</li>
          <li>«Сервисные аккаунты» → «Создать»: имя photo-search, роль <code>search-api.webSearch.user</code>.</li>
          <li>Откройте этот аккаунт → «Создать новый ключ» → «Создать API-ключ», скопируйте ключ (он показывается один раз).</li>
          <li>На сервере в файл <code>.env</code> добавьте строки <code>YANDEX_SEARCH_API_KEY=ключ</code> и <code>YANDEX_FOLDER_ID=ID каталога</code>
            и перезапустите сайт: <code>sudo docker compose up -d shop</code>.</li>
          <li>Проверьте кнопкой «Проверить артикул»: в отчёте появится строка «Интернет: в Яндексе найдено страниц…».</li></ol>
          <p>Поиск Яндекса платный: деньги списываются с баланса Yandex Cloud за каждую 1000 запросов; один артикул - один запрос. Лимит в сутки задаётся ниже.</p></details>` : ''}
        ${testR ? html`<div class="card card--pad" style="margin-top:12px"><b>Проверка «${testR.article}»: ${testR.status === 'found' ? `нашлось ${testR.photos} фото` : testR.status === 'skip' ? 'не искали' : 'не нашлось'}</b>
          <pre class="muted" style="white-space:pre-wrap;margin:8px 0 0">${testR.trace.join('\n')}</pre></div>` : ''}
      </section>
      <form method="post" action="/admin/photoauto" class="card card--pad">${req.adminCsrf}
        <h2>Настройки</h2>
        <div class="mform__grid">
          <label class="check field--wide"><input type="checkbox" name="enabled" ${st.enabled ? 'checked' : ''}><span>Искать фото автоматически</span></label>
          <label class="check field--wide"><input type="checkbox" name="web" ${st.web !== false ? 'checked' : ''}><span>Искать по всему интернету (через Яндекс), потом - в магазинах из списка</span></label>
          <label class="field">Запросов к Яндексу в сутки, не больше<input name="webLimit" type="number" min="1" max="100000" value="${st.webLimit}"></label>
          <label class="field field--wide">Магазины для запасного поиска, по порядку <span class="muted">(строка: «Название | адрес поиска», вместо артикула - {article}; # - пояснение)</span>
            <textarea name="sources" rows="9" maxlength="5000" spellcheck="false">${st.sources}</textarea></label>
          <p class="muted field--wide">Сейчас магазинов: ${sources.length}${errors.length ? html` · <span class="warn">${errors.join('; ')}</span>` : ''}.
            Магазин подходит, если его поиск открывается без входа и страницы товаров отдаются обычной страницей (у StockX и GOAT поиск только через приложение и защиту от роботов - они так не работают).
            Добавили магазин - проверьте его кнопкой «Проверить артикул».</p>
        </div>
        <div class="mform__foot"><button class="btn btn--primary" type="submit">Сохранить</button></div>
      </form>
      <section class="card card--pad">
        <h2>Последние поиски</h2>
        ${recent.length ? html`<div class="tablewrap"><table class="table"><thead><tr><th>Когда</th><th>Модель</th><th>Итог</th></tr></thead><tbody>
          ${recent.map((r) => { const m = catalog.byKey && catalog.byKey.get(r.model_key); return html`<tr><td>${fmt.dateTime(r.tried_at)}</td>
            <td>${m ? html`<a href="/admin/products/item?key=${encodeURIComponent(m.key)}">${m.fullName || m.title}</a>` : r.model_key}</td>
            <td>${r.status === 'found' ? html`${chip('chip--green', `фото: ${r.photos}`)} ${r.source} ${r.page_url ? html`<a class="link" href="${r.page_url}" target="_blank" rel="noopener noreferrer">страница</a>` : ''}`
              : html`<details><summary>${chip('chip--gray', 'не нашлось')}</summary><pre class="muted" style="white-space:pre-wrap">${r.note}</pre></details>`}</td></tr>`; })}
        </tbody></table></div>` : html`<p class="empty-note">Поиска ещё не было.</p>`}
      </section>`;
      await render(req, res, 'photoauto', { title: 'Автоподбор фото', body, wide: true });
    } catch (e) { next(e); }
  });

  router.post('/photoauto', auth.require('photoauto'), async (req, res, next) => {
    try {
      const text = String(req.body.sources || '').replace(/\r/g, '').trim().slice(0, 5000);
      const p = photoAuto.parseSources(text);
      if (p.errors.length) { res.flash('err', `Магазины: ${p.errors.slice(0, 5).join('; ')}`); return res.redirect('/admin/photoauto'); }
      const limit = Math.min(100000, Math.max(1, Math.round(Number(req.body.webLimit)) || 500));
      await settings.set({ photoAuto: { ...(await photoAuto.conf()), enabled: req.body.enabled === 'on', web: req.body.web === 'on', webLimit: limit, sources: text } });
      res.flash('ok', 'Сохранено');
      res.redirect('/admin/photoauto');
    } catch (e) { next(e); }
  });

  // Не найденные - в очередь сразу (например, после подключения поиска по интернету), затем заход в фоне
  router.post('/photoauto/retry', auth.require('photoauto'), async (req, res, next) => {
    try {
      const n = await photoAuto.retryNotFound();
      photoAuto.run();
      res.flash('ok', `Снова в очереди: ${n}. Поиск идёт в фоне - по ${12} моделей каждые 10 минут, обновляйте страницу.`);
      res.redirect('/admin/photoauto');
    } catch (e) { next(e); }
  });

  router.post('/photoauto/run', auth.require('photoauto'), async (req, res, next) => {
    try {
      const r = await Promise.race([photoAuto.run(), new Promise((ok) => { const t = setTimeout(() => ok(null), 20_000); t.unref(); })]);
      res.flash('ok', r ? `Проверено моделей: ${r.done}, нашлось фото: ${r.found}` : 'Поиск идёт в фоне: магазины открываются с паузами. Обновите страницу через несколько минут.');
      res.redirect('/admin/photoauto');
    } catch (e) { next(e); }
  });

};
