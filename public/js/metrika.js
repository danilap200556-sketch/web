// Яндекс Метрика. Номер счётчика приходит из YANDEX_METRIKA_ID через атрибут data-ym у этого скрипта.
// Код вынесен в отдельный файл, потому что CSP сайта не пускает inline-скрипты.
// Электронная коммерция (dataLayer): просмотр товара, добавление в корзину, покупка - по ним Яндекс Директ учится находить покупателей.
// Цели (создать в Метрике как «JavaScript-событие» с этими идентификаторами): cart_add, checkout, order, phone, telegram, watch.
(function () {
  'use strict';
  var me = document.currentScript;
  var id = me && Number(me.getAttribute('data-ym'));
  if (!id) return;
  window.dataLayer = window.dataLayer || [];
  window.ym = window.ym || function () { (window.ym.a = window.ym.a || []).push(arguments); };
  window.ym.l = 1 * new Date();
  var src = 'https://mc.yandex.ru/metrika/tag.js?id=' + id;
  var loaded = false;
  for (var i = 0; i < document.scripts.length; i++) { if (document.scripts[i].src === src) loaded = true; }
  if (!loaded) {
    var s = document.createElement('script');
    s.async = true;
    s.src = src;
    (document.head || document.documentElement).appendChild(s);
    window.ym(id, 'init', { ssr: true, webvisor: true, clickmap: true, ecommerce: 'dataLayer', accurateTrackBounce: true, trackLinks: true });
  }

  function goal(name, params) { try { window.ym(id, 'reachGoal', name, params || {}); } catch (e) { /* Метрика недоступна - не мешаем покупке */ } }
  function ecom(data) { var e = { currencyCode: 'RUB' }; for (var k in data) e[k] = data[k]; window.dataLayer.push({ ecommerce: e }); }

  // Для shop.js: товар добавлен в корзину (ответ сервера содержит товар с тем же номером, что в товарном фиде)
  window.shopTrack = function (kind, item) {
    if (kind === 'add' && item) { ecom({ add: { products: [item] } }); goal('cart_add', { order_price: item.price * (item.quantity || 1), currency: 'RUB' }); }
  };

  function onReady() {
    // Просмотр товара и покупка: данные кладёт сервер в <div hidden data-ecom="...">
    var nodes = document.querySelectorAll('[data-ecom]');
    for (var j = 0; j < nodes.length; j++) {
      var data;
      try { data = JSON.parse(nodes[j].getAttribute('data-ecom')); } catch (e) { continue; }
      if (data.purchase) {
        var num = data.purchase.actionField && data.purchase.actionField.id;
        var key = 'ym_order_' + num;
        try { if (localStorage.getItem(key)) continue; localStorage.setItem(key, '1'); } catch (e) { /* без localStorage считаем как есть */ }
        ecom(data);
        goal('order', { order_price: data.purchase.actionField.revenue, currency: 'RUB' });
      } else ecom(data);
    }
    if (document.body && /\bpage-checkout\b/.test(document.body.className)) goal('checkout');
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', onReady); else onReady();

  // Звонок, Telegram, подписка на цену - тоже цели: покупатели электроники часто уточняют наличие перед покупкой
  document.addEventListener('click', function (e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    var h = a.getAttribute('href') || '';
    if (/^tel:/i.test(h)) goal('phone');
    else if (/^https?:\/\/(t\.me|telegram\.me)\//i.test(h)) goal('telegram');
  }, true);
  document.addEventListener('submit', function (e) {
    if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-watch-form')) goal('watch');
  }, true);
})();
