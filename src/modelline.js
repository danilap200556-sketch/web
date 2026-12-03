'use strict';
// Линейка модели для фильтра каталога «Модель» (после выбора бренда): Nike → Dunk Low, Air Force 1; Jordan → Jordan 1 Low; New Balance → 9060.
// Из названия модели убираются цвет и пометки выпуска (Retro, SE, OG...): «Dunk Low Retro SE» → «Dunk Low», «Air Force 1 '07» → «Air Force 1».
// После номера модели остаются только Low / Mid / High / Hi и V2: «Chuck 70 Hi», «Yeezy Boost 350 V2», «Air Jordan 1 Low».

const STOP = new Set(['retro', 'se', 'og', 'prm', 'premium', 'qs', 'sp', 'nrg', 'gs', 'ps', 'td', 'pro', 'essential', 'essentials', 'lx', 'sport', 'vintage',
  'next', 'nature', 'special', 'edition', 'limited', 'by', 'for', 'and', '&', 'w', 'wmns', 'womens', 'mens', 'kids']);
const COLORS = new Set(['black', 'white', 'grey', 'gray', 'brown', 'olive', 'sail', 'ivory', 'cream', 'red', 'blue', 'green', 'pink', 'orange', 'yellow', 'purple',
  'beige', 'navy', 'silver', 'gold', 'platinum', 'triple', 'panda', 'light', 'medium', 'dark', 'pure', 'rain', 'glacier', 'onyx', 'bone', 'tan', 'khaki',
  'wolf', 'mint', 'sand', 'coconut', 'milk', 'phantom', 'smoke', 'university', 'royal', 'chicago', 'bred', 'mocha', 'sesame', 'oatmeal', 'stone', 'ice',
  'metallic', 'core', 'cloud', 'off-white', 'multi', 'multicolor', 'neon', 'volt', 'lilac', 'lavender', 'burgundy', 'bordeaux', 'charcoal', 'denim', 'camo',
  'orewood', 'pale', 'summit', 'photon', 'dust', 'sea', 'salt', 'sky', 'forest', 'military', 'chalk', 'eggshell', 'linen', 'taupe', 'wheat', 'clay', 'rose']);
const AFTER_NUMBER = /^(low|mid|high|hi|v\d)$/i;
const hasDigit = (t) => /\d/.test(t);
const isStop = (t) => STOP.has(t.toLowerCase());
const isColor = (t) => t.toLowerCase().split(/[/|-]/).some((p) => COLORS.has(p));
const tidy = (t) => (/^(low|mid|high|hi)$/i.test(t) ? t[0].toUpperCase() + t.slice(1).toLowerCase() : t);

// m: модель каталога (brand, model). Возвращает «Dunk Low» или '' (не определить / электроника)
function modelLine(m) {
  if (!m || m.ext || m.dept === 'electronics') return '';
  let tokens = String(m.model || '').replace(/[«»"“”()]/g, ' ').split(/\s+/).filter(Boolean);
  const jordan = /^jordan$/i.test(m.brand || '');
  // У Jordan «Air Jordan 1 Low» и «Jordan 1 Low» - одна линейка: убираем Nike / Air / Jordan в начале, «Jordan» добавляется ниже
  const lead = jordan ? /^(nike|air|jordan)$/i : /^(originals|nike|adidas)$/i;
  while (tokens.length > 1 && lead.test(tokens[0])) tokens = tokens.slice(1);
  if (jordan && tokens.length === 1 && /^(air|jordan)$/i.test(tokens[0])) tokens = [];
  const out = [];
  let num = false;
  for (const t of tokens) {
    if (out.length >= 4) break;
    if (num) { if (AFTER_NUMBER.test(t)) { out.push(tidy(t)); continue; } break; }
    if (out.length && (isStop(t) || isColor(t))) break;
    if (!out.length && isStop(t)) break;
    if (/^'\d+$/.test(t)) break;              // «'07» - год выпуска, не часть линейки
    out.push(tidy(t));
    if (hasDigit(t)) num = true;
  }
  let line = out.join(' ');
  // Jordan как бренд: «Air Jordan 1 Low» / «1 Low» → «Jordan 1 Low», «4 Retro» → «Jordan 4»
  if (jordan && line) line = `Jordan ${line}`;
  return line;
}

module.exports = { modelLine };
