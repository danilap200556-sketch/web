/* Админка: подсказки на графиках, меню на телефоне, клики по строкам таблиц. Без библиотек. */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));
  const tip = $('#tip');

  // Содержимое подсказки собирается через textContent: названия приходят из базы
  function fillTip(data) {
    tip.replaceChildren();
    const t = document.createElement('div'); t.className = 'tip__t'; t.textContent = data.t; tip.appendChild(t);
    data.rows.forEach((r) => {
      const row = document.createElement('div'); row.className = 'tip__r ' + (r.c || '');
      const key = document.createElement('i'); const k = document.createElement('span'); k.textContent = r.k;
      const v = document.createElement('b'); v.textContent = r.v;
      row.append(key, k, v); tip.appendChild(row);
    });
  }
  function placeTip(x, y) {
    tip.hidden = false;
    const w = tip.offsetWidth; const h = tip.offsetHeight;
    let left = x + 14; let top = y - h - 12;
    if (left + w > window.innerWidth - 8) left = x - w - 14;
    if (top < 8) top = y + 18;
    tip.style.left = Math.max(8, left) + 'px'; tip.style.top = top + 'px';
  }
  const hideTip = () => { tip.hidden = true; };

  // Графики по дням: перекрестие находит ближайший день, одна подсказка со всеми рядами
  $$('svg[data-tips]').forEach((svg) => {
    const tips = JSON.parse(svg.dataset.tips);
    const mode = svg.dataset.mode;
    const x0 = parseFloat(svg.dataset.x0); const slot = parseFloat(svg.dataset.slot); const W = parseFloat(svg.dataset.w);
    const cross = $('.cross', svg);
    const bars = $$('.bar', svg);
    const handle = (e) => {
      const rect = svg.getBoundingClientRect();
      const x = ((e.clientX - rect.left) / rect.width) * W;
      let i = mode === 'bar' ? Math.floor((x - x0) / slot) : Math.round((x - x0) / slot);
      i = Math.max(0, Math.min(tips.length - 1, i));
      if (x < x0 - 4 || x > W) { leave(); return; }
      fillTip(tips[i]);
      if (cross) {
        const cx = mode === 'bar' ? x0 + slot * i + slot / 2 : x0 + slot * i;
        cross.setAttribute('x1', cx); cross.setAttribute('x2', cx); cross.hidden = false;
      }
      bars.forEach((b) => b.classList.toggle('is-dim', Number(b.dataset.i) !== i));
      placeTip(e.clientX, e.clientY);
    };
    const leave = () => { hideTip(); if (cross) cross.hidden = true; bars.forEach((b) => b.classList.remove('is-dim')); };
    svg.addEventListener('pointermove', handle);
    svg.addEventListener('pointerleave', leave);
    svg.addEventListener('pointerdown', handle);
  });

  // Полосы, воронка, сегменты: подсказка на самом элементе
  $$('[data-tip]').forEach((el) => {
    const data = JSON.parse(el.dataset.tip);
    el.addEventListener('pointermove', (e) => { fillTip(data); placeTip(e.clientX, e.clientY); });
    el.addEventListener('pointerleave', hideTip);
  });

  // Меню на телефоне
  const side = $('#side');
  const tg = $('[data-side-toggle]');
  if (side && tg) {
    tg.addEventListener('click', () => side.classList.toggle('is-open'));
    document.addEventListener('click', (e) => { if (side.classList.contains('is-open') && !side.contains(e.target) && !tg.contains(e.target)) side.classList.remove('is-open'); });
  }

  // Строки таблиц открываются по клику (ссылки внутри работают как обычно)
  $$('tr[data-href]').forEach((tr) => tr.addEventListener('click', (e) => { if (!e.target.closest('a, button, input, select, textarea')) location.href = tr.dataset.href; }));

  // Выпадающие списки в фильтрах применяются сразу
  $$('select[data-autosubmit]').forEach((s) => s.addEventListener('change', () => s.form.submit()));

  // Фон первого экрана, логотип, фото своих товаров: файл уходит на сервер целиком (не формой), с полосой загрузки.
  // Если файлов несколько (фото товара), они уходят по очереди.
  $$('form[data-hero-upload]').forEach((form) => {
    const file = $('[data-hero-file]', form);
    const bar = $('[data-hero-progress]', form);
    const msg = $('[data-hero-msg]', form);
    const btn = $('button[type=submit]', form);
    const photos = form.action.indexOf('/own/') >= 0 || form.action.indexOf('/products/item/') >= 0;
    const MAX = Number(form.dataset.max) || (photos ? 12 * 1024 * 1024 : 64 * 1024 * 1024);
    const fail = (text) => { bar.hidden = true; btn.disabled = false; msg.textContent = text; };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const files = Array.from(file.files || []);
      if (!files.length) return;
      const big = files.find((f) => f.size > MAX);
      if (big) { msg.textContent = form.dataset.max ? 'Файл «' + big.name + '» больше ' + Math.round(MAX / 1048576) + ' МБ' : photos ? 'Файл «' + big.name + '» больше 12 МБ: уменьшите фото' : 'Файл больше 64 МБ: сожмите видео (1080p, 10-20 секунд)'; return; }
      // галочки-параметры загрузки (например, «одноцветный логотип») уходят в адресе: тело запроса - сам файл
      const flags = $$('input[data-upload-flag]', form).map((c) => encodeURIComponent(c.name) + '=' + (c.checked ? 1 : 0))
        .concat($$('[data-upload-param]', form).map((c) => encodeURIComponent(c.name) + '=' + encodeURIComponent(c.value)));   // поля-параметры (наценка, округление)
      bar.hidden = false; bar.value = 0; btn.disabled = true;
      const send = (i) => {
        const f = files[i];
        const xhr = new XMLHttpRequest();
        // seq - номер файла в пачке: сервер понимает, что «заменить все фото» относится только к первому файлу
        const q = flags.concat(files.length > 1 || flags.length ? ['seq=' + i] : []);
        xhr.open('POST', form.action + (q.length ? (form.action.indexOf('?') >= 0 ? '&' : '?') + q.join('&') : ''));
        xhr.setRequestHeader('Content-Type', f.type || 'application/octet-stream');
        xhr.setRequestHeader('X-CSRF-Token', form.dataset.csrf);
        xhr.setRequestHeader('Accept', 'application/json');
        xhr.upload.addEventListener('progress', (ev) => { if (ev.lengthComputable) bar.value = Math.round((ev.loaded / ev.total) * 100); });
        xhr.addEventListener('load', () => {
          let r = null;
          try { r = JSON.parse(xhr.responseText); } catch (err) { r = null; }
          // Загрузка таблицы или архива: сервер возвращает отчёт - показываем его, страницу не перезагружаем (отчёт бы пропал)
          if (xhr.status === 200 && r && r.ok && r.reload) { location.reload(); return; }   // отчёт уже на странице (например, сверка с Авито)
          if (xhr.status === 200 && r && r.ok && r.report) { bar.hidden = true; btn.disabled = false; file.value = ''; msg.textContent = r.report + '\n\nОбновите страницу, чтобы увидеть изменения.'; return; }
          if (xhr.status === 200 && r && r.ok) { if (i + 1 < files.length) send(i + 1); else location.reload(); return; }
          fail(((r && r.error) || (xhr.status === 413 ? 'Файл слишком большой' : 'Не удалось загрузить файл. Обновите страницу и попробуйте ещё раз')) + (files.length > 1 ? ' (файл ' + (i + 1) + ' из ' + files.length + ')' : ''));
        });
        xhr.addEventListener('error', () => fail('Нет связи с сервером'));
        msg.textContent = 'Загружаем ' + (files.length > 1 ? (i + 1) + ' из ' + files.length + ': ' : '') + (f.size / 1048576).toFixed(1).replace('.', ',') + ' МБ...';
        if (form.dataset.max) xhr.upload.addEventListener('load', () => { msg.textContent = 'Файл загружен, обрабатываем: фото по ссылкам скачиваются, это может занять несколько минут...'; });
        xhr.send(f);
      };
      send(0);
    });
  });
})();
