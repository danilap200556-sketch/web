'use strict';
// Водяной знак на фото для постов в Telegram (как в прежнем боте автопостинга): знак по центру внизу,
// ширина - size % ширины фото, отступ снизу - bottom % высоты, прозрачность opacity %. Фото на сайте остаются без знака.
const fs = require('node:fs');
const path = require('node:path');
const sharp = require('sharp');

const DEFAULT_MARK = path.join(__dirname, 'assets', 'watermark.png');
let defaultMark = null;
const defaultPng = () => (defaultMark || (defaultMark = fs.readFileSync(DEFAULT_MARK)));

// Свой знак хранится в базе (webshop.site_assets, имя 'watermark'); нет своего - знак по умолчанию (KS)
async function markOf(db) {
  try {
    const { rows } = await db.query("SELECT data FROM webshop.site_assets WHERE name = 'watermark'");
    if (rows[0]) return rows[0].data;
  } catch { /* таблицы нет - знак по умолчанию */ }
  return defaultPng();
}

// buf - готовое фото (JPEG). Возвращает JPEG со знаком; знак не читается - фото без знака.
async function applyWatermark(buf, mark, { size = 15, bottom = 5, opacity = 100 } = {}) {
  const base = await sharp(buf, { failOn: 'none' }).rotate().flatten({ background: '#ffffff' })
    .resize({ width: 1280, height: 1280, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 95 }).toBuffer();
  try {
    const { width: W, height: H } = await sharp(base).metadata();
    const w = Math.max(10, Math.round((W * Math.max(3, Math.min(60, size))) / 100));
    let m = sharp(mark).ensureAlpha().resize({ width: w });
    const k = Math.max(5, Math.min(100, opacity)) / 100;
    if (k < 1) m = sharp(await m.png().toBuffer()).composite([{ input: Buffer.from([255, 255, 255, Math.round(255 * k)]), raw: { width: 1, height: 1, channels: 4 }, tile: true, blend: 'dest-in' }]);
    const mbuf = await m.png().toBuffer();
    const mh = (await sharp(mbuf).metadata()).height;
    const left = Math.max(0, Math.round((W - w) / 2));
    const top = Math.max(0, Math.round(H - mh - (H * Math.max(0, Math.min(40, bottom))) / 100));
    return await sharp(base).composite([{ input: mbuf, left, top }]).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  } catch {
    return base;
  }
}

module.exports = { applyWatermark, markOf, DEFAULT_MARK };
