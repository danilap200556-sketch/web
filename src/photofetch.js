'use strict';
// Скачивание фото по ссылке из таблицы (раздел «Все товары» в админке).
// Только http(s) и только на публичные адреса: ссылка из файла не должна достучаться до базы или других служб внутри сервера.
// Не больше 15 МБ, до 3 переадресаций, 25 секунд на файл. Ссылки «поделиться» Яндекс Диска и Google Диска
// превращаются в прямые ссылки на файл (иначе по ним открывается страница, а не картинка).
const dns = require('node:dns').promises;
const net = require('node:net');

const MAX_BYTES = 15 * 1024 * 1024;
const TIMEOUT_MS = 25_000;

class PhotoFetchError extends Error {}

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)
      || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
  }
  const l = ip.toLowerCase();
  if (l === '::' || l === '::1') return true;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(l);
  if (mapped) return isPrivateIp(mapped[1]);
  return /^(fc|fd|fe[89ab])/.test(l);
}

async function checkHost(u) {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new PhotoFetchError('ссылка должна начинаться с http:// или https://');
  if (u.username || u.password) throw new PhotoFetchError('ссылка с логином и паролем не подходит');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  let addrs;
  if (net.isIP(host)) addrs = [host];
  else {
    try { addrs = (await dns.lookup(host, { all: true })).map((a) => a.address); } catch { throw new PhotoFetchError(`адрес ${host} не найден`); }
  }
  if (!addrs.length || addrs.some(isPrivateIp)) throw new PhotoFetchError('ссылка ведёт во внутреннюю сеть');
}

async function get(url, { signal, accept = 'image/*,*/*;q=0.5' }) {
  let u;
  try { u = new URL(url); } catch { throw new PhotoFetchError('неверная ссылка'); }
  for (let hop = 0; hop < 4; hop++) {
    await checkHost(u);
    const r = await fetch(u, { redirect: 'manual', signal, headers: { 'User-Agent': 'Mozilla/5.0 (compatible; shop-photo-import)', Accept: accept } });
    if (r.status >= 300 && r.status < 400 && r.headers.get('location')) {
      try { await r.body?.cancel(); } catch { /* тело переадресации не нужно */ }
      u = new URL(r.headers.get('location'), u);
      continue;
    }
    if (!r.ok) { try { await r.body?.cancel(); } catch { /* не читаем */ } throw new PhotoFetchError(`сайт ответил ошибкой ${r.status}`); }
    const len = Number(r.headers.get('content-length'));
    if (len > MAX_BYTES) { try { await r.body?.cancel(); } catch { /* не читаем */ } throw new PhotoFetchError('файл больше 15 МБ'); }
    const parts = [];
    let size = 0;
    for await (const chunk of r.body) {
      size += chunk.length;
      if (size > MAX_BYTES) throw new PhotoFetchError('файл больше 15 МБ');
      parts.push(Buffer.from(chunk));
    }
    return { buf: Buffer.concat(parts), type: r.headers.get('content-type') || '' };
  }
  throw new PhotoFetchError('слишком много переадресаций');
}

// Ссылка «поделиться» -> прямая ссылка на файл (если сервис известен)
async function direct(url, signal) {
  let u;
  try { u = new URL(url); } catch { return url; }
  const host = u.hostname.replace(/^www\./, '');
  if (/^(disk\.yandex\.[a-z]+|yadi\.sk|disk\.360\.yandex\.[a-z]+)$/.test(host) && /^\/(i|d)\//.test(u.pathname)) {
    const api = `https://cloud-api.yandex.net/v1/disk/public/resources/download?public_key=${encodeURIComponent(url)}`;
    const r = await get(api, { signal, accept: 'application/json' });
    let href = '';
    try { href = JSON.parse(r.buf.toString('utf8')).href || ''; } catch { /* ниже ошибка */ }
    if (!href) throw new PhotoFetchError('Яндекс Диск не отдал файл: проверьте, что ссылка открыта для всех и ведёт на один файл');
    return href;
  }
  if (host === 'drive.google.com') {
    const id = (/\/file\/d\/([\w-]+)/.exec(u.pathname) || [])[1] || u.searchParams.get('id');
    if (id) return `https://drive.google.com/uc?export=download&id=${encodeURIComponent(id)}`;
  }
  return url;
}

// Скачать картинку по ссылке. Возвращает Buffer или бросает PhotoFetchError с понятной причиной.
async function fetchPhoto(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  try {
    const r = await get(await direct(url, ctrl.signal), { signal: ctrl.signal });
    if (/text\/html/i.test(r.type)) throw new PhotoFetchError('по ссылке страница, а не картинка: нужна прямая ссылка на файл фото');
    return r.buf;
  } catch (e) {
    if (e instanceof PhotoFetchError) throw e;
    if (e.name === 'AbortError' || e.name === 'TimeoutError') throw new PhotoFetchError('сайт не ответил за 25 секунд');
    throw new PhotoFetchError('не удалось скачать');
  } finally {
    clearTimeout(timer);
  }
}

// Страница сайта (HTML) для автоподбора фото: те же проверки адреса, не больше 3 МБ, 20 секунд
async function fetchPage(url, { userAgent = 'Mozilla/5.0 (compatible; shop-photo-finder)' } = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 20_000);
  try {
    let u = new URL(url);
    for (let hop = 0; hop < 4; hop++) {
      await checkHost(u);
      const r = await fetch(u, { redirect: 'manual', signal: ctrl.signal, headers: { 'User-Agent': userAgent, Accept: 'text/html,application/xhtml+xml,*/*;q=0.5', 'Accept-Language': 'ru,en;q=0.8' } });
      if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { try { await r.body?.cancel(); } catch { /* не нужно */ } u = new URL(r.headers.get('location'), u); continue; }
      if (!r.ok) { try { await r.body?.cancel(); } catch { /* не читаем */ } return { status: r.status, url: u.toString(), html: '' }; }
      const parts = []; let size = 0;
      for await (const chunk of r.body) { size += chunk.length; if (size > 3 * 1024 * 1024) break; parts.push(Buffer.from(chunk)); }
      return { status: r.status, url: u.toString(), html: Buffer.concat(parts).toString('utf8') };
    }
    throw new PhotoFetchError('слишком много переадресаций');
  } catch (e) {
    if (e instanceof PhotoFetchError) throw e;
    if (e.name === 'AbortError' || e.name === 'TimeoutError') throw new PhotoFetchError('сайт не ответил за 20 секунд');
    throw new PhotoFetchError('не удалось открыть страницу');
  } finally { clearTimeout(timer); }
}

module.exports = { fetchPhoto, fetchPage, PhotoFetchError, isPrivateIp };
