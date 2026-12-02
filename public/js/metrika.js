// Яндекс Метрика. Номер счётчика приходит из YANDEX_METRIKA_ID через атрибут data-ym у этого скрипта.
// Код вынесен в отдельный файл, потому что CSP сайта не пускает inline-скрипты.
(function () {
  'use strict';
  var me = document.currentScript;
  var id = me && Number(me.getAttribute('data-ym'));
  if (!id) return;
  window.dataLayer = window.dataLayer || [];
  window.ym = window.ym || function () { (window.ym.a = window.ym.a || []).push(arguments); };
  window.ym.l = 1 * new Date();
  var src = 'https://mc.yandex.ru/metrika/tag.js?id=' + id;
  for (var i = 0; i < document.scripts.length; i++) { if (document.scripts[i].src === src) return; }
  var s = document.createElement('script');
  s.async = true;
  s.src = src;
  (document.head || document.documentElement).appendChild(s);
  window.ym(id, 'init', { ssr: true, webvisor: true, clickmap: true, ecommerce: 'dataLayer', accurateTrackBounce: true, trackLinks: true });
})();
