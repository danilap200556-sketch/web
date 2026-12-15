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
      const body = html`
      <section class="card card--pad">
        <p class="muted">Моделям без фото сайт сам ищет фото по артикулу в магазинах из списка ниже: открывает поиск магазина, находит страницу товара,
          где написан этот же артикул, и берёт фото товара - только снимки на белом фоне. Найденные фото сразу ставятся на сайт (как свои фото, их видно и можно поменять в «Все товары»).
          Сайт ходит в магазины по одному запросу с паузами и соблюдает их правила для роботов (robots.txt); модели обходятся по ${12} каждые 10 минут.</p>
        <p>${on ? chip('chip--green', 'включено') : chip('chip--gray', cfg.photoAuto && cfg.photoAuto.enabled ? 'выключено' : 'выключено на сервере (PHOTO_AUTO=off)')}
          ${photoAuto.busy() ? chip('chip--amber', 'идёт поиск…') : ''}
          ${last.at ? html`<span class="muted">Последний заход ${fmt.dateTime(new Date(last.at))}: проверено ${last.done}, найдено ${last.found}.</span>` : ''}</p>
        <dl class="facts">
          <dt>Моделей без фото</dt><dd><b>${num(noPhoto)}</b> <a class="link" href="/admin/products?miss=nophoto">список</a></dd>
          <dt>Ждут поиска</dt><dd>${num(queue.length)} <span class="muted">(с артикулом; не найденные пробуются снова через 7 дней)</span></dd>
          <dt>Нашлось фото</dt><dd>${num(counts.found)}</dd>
          <dt>Не нашлось</dt><dd>${num(counts.notfound)}</dd>
        </dl>
        <div class="filters">
          <form method="post" action="/admin/photoauto/run">${req.adminCsrf}<button class="btn btn--primary" type="submit" ${on && !photoAuto.busy() ? '' : 'disabled'}>Искать сейчас</button></form>
          <form method="get" action="/admin/photoauto" class="filters">
            <input name="test" value="${tArticle}" placeholder="Артикул, например DD8959-100" maxlength="60" required aria-label="Артикул">
            <button class="btn" type="submit">Проверить артикул</button></form>
        </div>
        ${testR ? html`<div class="card card--pad" style="margin-top:12px"><b>Проверка «${testR.article}»: ${testR.status === 'found' ? `нашлось ${testR.photos} фото` : testR.status === 'skip' ? 'не искали' : 'не нашлось'}</b>
          <pre class="muted" style="white-space:pre-wrap;margin:8px 0 0">${testR.trace.join('\n')}</pre></div>` : ''}
      </section>
      <form method="post" action="/admin/photoauto" class="card card--pad">${req.adminCsrf}
        <h2>Настройки</h2>
        <div class="mform__grid">
          <label class="check field--wide"><input type="checkbox" name="enabled" ${st.enabled ? 'checked' : ''}><span>Искать фото автоматически</span></label>
          <label class="field field--wide">Магазины для поиска, по порядку <span class="muted">(строка: «Название | адрес поиска», вместо артикула - {article}; # - пояснение)</span>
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
      await settings.set({ photoAuto: { ...(await photoAuto.conf()), enabled: req.body.enabled === 'on', sources: text } });
      res.flash('ok', 'Сохранено');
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
