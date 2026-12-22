'use strict';
// Простые таблицы Excel (.xlsx) без сторонних библиотек: запись одного листа и чтение первого листа.
// Файл .xlsx - это ZIP с XML внутри; упаковка и распаковка - fflate. Нужны только строки и числа: формулы,
// стили ячеек и объединения не поддерживаются (при чтении берётся сохранённое значение формулы).
const { zipSync, unzipSync, strToU8, strFromU8 } = require('fflate');

const esc = (s) => String(s)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f￾￿]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Номер колонки (с 0) -> буквы: 0 -> A, 26 -> AA
function colName(i) {
  let s = '';
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
// Буквы -> номер колонки (с 0)
function colIndex(letters) {
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

// rows - массив строк, строка - массив значений (число -> числовая ячейка, остальное - текст).
// widths - ширины колонок в символах (необязательно). Первая строка - заголовок: жирная и закреплена при прокрутке.
function writeXlsx(rows, { sheet = 'Лист1', widths = [] } = {}) {
  const body = rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => {
    const ref = `${colName(c)}${r + 1}`;
    const style = r === 0 ? ' s="1"' : (typeof v === 'string' && v.includes('\n') ? ' s="2"' : '');
    if (v === null || v === undefined || v === '') return '';
    if (typeof v === 'number' && Number.isFinite(v)) return `<c r="${ref}"${style}><v>${v}</v></c>`;
    return `<c r="${ref}" t="inlineStr"${style}><is><t xml:space="preserve">${esc(v)}</t></is></c>`;
  }).join('')}</row>`).join('');
  const cols = widths.length ? `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols>` : '';
  const sheetXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    + '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
    + '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
    + `${cols}<sheetData>${body}</sheetData>`
    + (rows.length > 1 && rows[0].length ? `<autoFilter ref="A1:${colName(rows[0].length - 1)}${rows.length}"/>` : '')
    + '</worksheet>';
  const files = {
    '[Content_Types].xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'
      + '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>'
      + '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>',
    '_rels/.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    'xl/workbook.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" '
      + 'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">'
      + `<sheets><sheet name="${esc(String(sheet).replace(/[\\/?*[\]:]/g, ' ').slice(0, 31))}" sheetId="1" r:id="rId1"/></sheets>`
      + (rows.length > 1 && rows[0].length ? `<definedNames><definedName name="_xlnm._FilterDatabase" localSheetId="0" hidden="1">'${esc(String(sheet).slice(0, 31))}'!$A$1:$${colName(rows[0].length - 1)}$${rows.length}</definedName></definedNames>` : '')
      + '</workbook>',
    'xl/_rels/workbook.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>'
      + '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
    'xl/worksheets/sheet1.xml': sheetXml,
    'xl/styles.xml': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">'
      + '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>'
      + '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
      + '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>'
      + '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>'
      + '<cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/>'
      + '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment wrapText="1" vertical="top"/></xf></cellXfs>'
      + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>',
  };
  const zip = {};
  for (const [name, text] of Object.entries(files)) zip[name] = strToU8(text);
  return Buffer.from(zipSync(zip, { level: 6 }));
}

const isZip = (buf) => Buffer.isBuffer(buf) && buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;

const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  if (e[0] === '#') { const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10); return Number.isFinite(n) ? String.fromCodePoint(n) : ''; }
  return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[e.toLowerCase()];
});
// Текст из <si> или <is>: все <t> подряд (у текста с разным оформлением их несколько), без фонетических подсказок <rPh>
const textOf = (xml) => unesc((xml.replace(/<rPh\b[\s\S]*?<\/rPh>/g, '').match(/<t\b[^>]*>[\s\S]*?<\/t>|<t\b[^>]*\/>/g) || [])
  .map((t) => (t.endsWith('/>') ? '' : t.replace(/^<t\b[^>]*>/, '').replace(/<\/t>$/, ''))).join(''));

// Первый лист книги -> массив строк (массив текстовых значений ячеек; пустые ячейки - ''). Числа - как текст без лишних знаков.
// null - файл не похож на .xlsx.
// sheet - какой лист: номер по порядку (с 0) или название; по умолчанию первый
// Листы книги по порядку: [{ name, rid }]
function sheetList(wb) {
  return [...String(wb).matchAll(/<sheet\b[^>]*>/g)].map((m) => ({
    name: unesc((/\bname="([^"]*)"/.exec(m[0]) || [])[1] || ''),
    rid: (/\br:id="([^"]+)"/.exec(m[0]) || /\bid="([^"]+)"/.exec(m[0]) || [])[1] || '',
  }));
}
// Названия листов файла .xlsx (null - не .xlsx)
function xlsxSheetNames(buf) {
  if (!isZip(buf)) return null;
  try {
    const f = unzipSync(new Uint8Array(buf), { filter: (x) => x.name === 'xl/workbook.xml' });
    return f['xl/workbook.xml'] ? sheetList(strFromU8(f['xl/workbook.xml'])).map((x) => x.name) : null;
  } catch { return null; }
}

function readXlsx(buf, { maxRows = 20000, maxCols = 60, sheet: want = 0 } = {}) {
  if (!isZip(buf)) return null;
  let files;
  try {
    files = unzipSync(new Uint8Array(buf), { filter: (f) => /^(xl\/(workbook\.xml|_rels\/workbook\.xml\.rels|sharedStrings\.xml|worksheets\/[^/]+\.xml)|\[Content_Types\]\.xml)$/.test(f.name) && f.originalSize < 60 * 1024 * 1024 });
  } catch { return null; }
  const get = (name) => (files[name] ? strFromU8(files[name]) : '');
  const wb = get('xl/workbook.xml');
  if (!wb) return null;
  // Нужный лист по порядку в книге (или по названию): его файл берём из связей книги
  const sheets = sheetList(wb);
  const pick = typeof want === 'string' ? sheets.find((x) => x.name === want) : sheets[want || 0];
  if (typeof want === 'string' && !pick) return null;
  const firstSheet = pick ? [null, pick.rid] : null;
  let path = 'xl/worksheets/sheet1.xml';
  if (firstSheet) {
    const rels = get('xl/_rels/workbook.xml.rels');
    const rel = new RegExp(`<Relationship\\b[^>]*\\bId="${firstSheet[1].replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`).exec(rels);
    const target = rel && /\bTarget="([^"]+)"/.exec(rel[0]);
    if (target) path = target[1].startsWith('/') ? target[1].slice(1) : `xl/${target[1].replace(/^\.\//, '')}`;
  }
  const sheet = get(path) || (want ? '' : get('xl/worksheets/sheet1.xml'));
  if (!sheet) return null;
  const shared = (get('xl/sharedStrings.xml').match(/<si\b[\s\S]*?<\/si>|<si\/>/g) || []).map((si) => (si === '<si/>' ? '' : textOf(si)));
  const out = [];
  const rowRe = /<row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/row>)/g;
  let m;
  let next = 0;
  while ((m = rowRe.exec(sheet)) && out.length < maxRows) {
    const rAttr = /\br="(\d+)"/.exec(m[1]);
    const rn = rAttr ? parseInt(rAttr[1], 10) - 1 : next;
    next = rn + 1;
    const cells = [];
    const cellRe = /<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g;
    let c;
    let ci = 0;
    while ((c = cellRe.exec(m[2] || ''))) {
      const ref = /\br="([A-Z]+)\d+"/.exec(c[1]);
      const col = ref ? colIndex(ref[1]) : ci;
      ci = col + 1;
      if (col >= maxCols) continue;
      const type = (/\bt="([^"]+)"/.exec(c[1]) || [])[1] || 'n';
      const inner = c[2] || '';
      let v = '';
      if (type === 'inlineStr') v = textOf(inner);
      else {
        const vm = /<v>([\s\S]*?)<\/v>/.exec(inner);
        const raw = vm ? unesc(vm[1]) : '';
        if (type === 's') v = shared[parseInt(raw, 10)] ?? '';
        else if (type === 'b') v = raw === '1' ? 'да' : raw === '0' ? 'нет' : raw;
        else if (type === 'n' && raw !== '') {
          const n = Number(raw);
          // Excel хранит 12990 как 12990, а 0,1+0,2 как 0.30000000000000004: округляем до 10 знаков
          v = Number.isFinite(n) ? String(Math.round(n * 1e10) / 1e10) : raw;
        } else v = raw;
      }
      while (cells.length < col) cells.push('');
      cells[col] = v;
    }
    while (out.length < rn && out.length < maxRows) out.push([]);
    if (out.length < maxRows) out.push(cells);
  }
  return out;
}

// Поменять значения ячеек в готовом файле .xlsx, ничего больше не трогая (оформление, другие листы, списки):
// edits - Map(название листа -> Map(«L5» -> число)). Возвращает новый файл; null - не .xlsx.
function patchXlsx(buf, edits) {
  if (!isZip(buf)) return null;
  const files = unzipSync(new Uint8Array(buf));
  const wb = files['xl/workbook.xml'] ? strFromU8(files['xl/workbook.xml']) : '';
  const rels = files['xl/_rels/workbook.xml.rels'] ? strFromU8(files['xl/_rels/workbook.xml.rels']) : '';
  for (const { name, rid } of sheetList(wb)) {
    const cells = edits.get(name);
    if (!cells || !cells.size) continue;
    const rel = new RegExp(`<Relationship\\b[^>]*\\bId="${rid.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`).exec(rels);
    const target = rel && /\bTarget="([^"]+)"/.exec(rel[0]);
    if (!target) continue;
    const path = target[1].startsWith('/') ? target[1].slice(1) : `xl/${target[1].replace(/^\.\//, '')}`;
    if (!files[path]) continue;
    let xml = strFromU8(files[path]);
    for (const [ref, value] of cells) {
      const cell = new RegExp(`<c\\b([^>]*?)\\br="${ref}"([^>]*?)(?:/>|>[\\s\\S]*?</c>)`);
      const fresh = (attrs) => `<c r="${ref}"${(/\bs="\d+"/.exec(attrs) || [''])[0] ? ` ${(/\bs="\d+"/.exec(attrs))[0]}` : ''}><v>${Number(value)}</v></c>`;
      if (cell.test(xml)) { xml = xml.replace(cell, (m, a, b) => fresh(`${a} ${b}`)); continue; }
      // ячейки нет - вставляем в свою строку по порядку колонок
      const rowN = /\d+$/.exec(ref)[0];
      const row = new RegExp(`(<row\\b[^>]*\\br="${rowN}"[^>]*>)([\\s\\S]*?)(</row>)`).exec(xml);
      if (!row) continue;
      const col = colIndex(/^[A-Z]+/.exec(ref)[0]);
      let inner = row[2];
      const after = [...inner.matchAll(/<c\b[^>]*\br="([A-Z]+)\d+"/g)].find((x) => colIndex(x[1]) > col);
      inner = after ? inner.slice(0, after.index) + fresh('') + inner.slice(after.index) : inner + fresh('');
      xml = xml.slice(0, row.index) + row[1] + inner + row[3] + xml.slice(row.index + row[0].length);
    }
    files[path] = strToU8(xml);
  }
  return Buffer.from(zipSync(files, { level: 6 }));
}

// Дата из ячейки: «2026-12-31», «31.12.2026» или число дней Excel (45000) -> «ГГГГ-ММ-ДД»; пусто -> ''; иначе null
function cellDate(v) {
  const t = String(v ?? '').trim();
  if (!t) return '';
  let m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(t);
  if (!m) { const d = /^(\d{1,2})[./](\d{1,2})[./](\d{4})$/.exec(t); if (d) m = [t, d[3], d[2].padStart(2, '0'), d[1].padStart(2, '0')]; }
  if (!m && /^\d{5}(\.\d+)?$/.test(t)) {
    const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(t)) * 86400_000);
    return d.toISOString().slice(0, 10);
  }
  if (!m) return null;
  const iso = `${m[1]}-${m[2]}-${m[3]}`;
  const d = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === iso ? iso : null;
}

module.exports = { writeXlsx, readXlsx, xlsxSheetNames, patchXlsx, cellDate, isZip, colName };
