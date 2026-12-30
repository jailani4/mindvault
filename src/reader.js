// Reads Office files, emails and PDFs on the device and turns them into clean text for the AI.
// Runs in its own worker: a damaged or hostile file can only stop this worker, never the app.
import { unzipSync, strFromU8 } from 'fflate';
import * as XLSX from '@e965/xlsx';
import PostalMime from 'postal-mime';
import MsgReader from '@kenjiuno/msgreader';
import WordOleExtractor from 'word-extractor/lib/word-ole-extractor.js';
import BufferReader from 'word-extractor/lib/buffer-reader.js';
import Core from '../core.js';

const MAX_TEXT = 3000000; // about 45,000 rows
const MAX_UNZIPPED = 150 * 1024 * 1024;
const ext = (name) => (String(name).match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
const fail = (code) => { const e = new Error(code); e.code = code; throw e; };
const day = (d) => { const t = d instanceof Date ? d : new Date(d || NaN); return Number.isNaN(t.getTime()) ? null : `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')}`; };
const clock = (d) => { const t = new Date(d || NaN); return Number.isNaN(t.getTime()) ? null : `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`; };
const tidy = (s) => String(s || '').replace(/\r\n?/g, '\n').replace(/[ \t\u00a0]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

function decode(bytes) {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1256').decode(bytes); }
}

function unzip(bytes, want) {
  let total = 0;
  try {
    return unzipSync(bytes, { filter: (f) => { if (want && !want(f.name)) return false; total += f.originalSize; if (total > MAX_UNZIPPED) fail('BIG'); return true; } });
  } catch (e) { if (e.code === 'BIG') throw e; return fail('DAMAGED'); }
}

// ---- A small reader for the XML inside Office files ----
const ENT = { lt: '<', gt: '>', amp: '&', quot: '"', apos: "'" };
const unesc = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, c) => (c[0] === '#' ? String.fromCodePoint(Number(c[1].toLowerCase() === 'x' ? `0${c.slice(1)}` : c.slice(1)) || 32) : ENT[c] ?? m));
function* xml(src) {
  const re = /<(\/?)([\w:.-]+)((?:\s[^<>]*?)?)(\/?)>|([^<]+)|<[^>]*>/g;
  let m;
  while ((m = re.exec(src))) {
    if (m[5] !== undefined) yield { text: unesc(m[5]) };
    else if (m[2]) yield { tag: m[2], close: Boolean(m[1]), empty: Boolean(m[4]), attrs: m[3] };
  }
}
const attr = (attrs, name) => (attrs.match(new RegExp(`(?:^|\\s)${name}="([^"]*)"`)) || [])[1];

function wordXml(src) {
  const out = [];
  let para = ''; let heading = ''; let list = false; let inText = false;
  let skip = 0; let skipTag = '';
  const tables = []; // nested tables are possible
  const emit = (line) => { const t = tables[tables.length - 1]; if (t && t.cell !== null) t.cell += (t.cell && line ? ' / ' : '') + line; else out.push(line); };
  for (const n of xml(src)) {
    if (n.text !== undefined) { if (inText && !skip) para += n.text; continue; }
    if (skip) { if (n.tag === skipTag && !n.empty) skip += n.close ? -1 : 1; continue; }
    // Deleted (tracked) text and duplicate drawings are not part of the document as it reads now.
    if (!n.close && !n.empty && ['w:del', 'mc:Fallback', 'w:instrText', 'w:moveFrom'].includes(n.tag)) { skip = 1; skipTag = n.tag; continue; }
    switch (n.tag) {
      case 'w:t': inText = !n.close && !n.empty; break;
      case 'w:tab': if (!n.close) para += '\t'; break;
      case 'w:br': case 'w:cr': if (!n.close) para += '\n'; break;
      case 'w:pStyle': if (/^(heading|title)/i.test(attr(n.attrs, 'w:val') || '')) heading = '## '; break;
      case 'w:numPr': if (!n.close) list = true; break;
      case 'w:p':
        if (n.close || n.empty) { const line = para.trim(); if (line) emit(`${heading || (list ? '- ' : '')}${line}`); para = ''; heading = ''; list = false; }
        break;
      case 'w:tbl': if (!n.close) tables.push({ row: [], cell: null }); else { tables.pop(); emit(''); } break;
      case 'w:tr': if (tables.length && n.close) { const t = tables[tables.length - 1]; const row = t.row.join(' | '); t.row = []; if (row.replace(/[|\s]/g, '')) { const hold = t.cell; t.cell = null; if (tables.length > 1) { const up = tables[tables.length - 2]; if (up.cell !== null) up.cell += `${up.cell ? ' / ' : ''}${row}`; else out.push(row); } else out.push(row); t.cell = hold; } } break;
      case 'w:tc': if (tables.length) { const t = tables[tables.length - 1]; if (!n.close) t.cell = ''; else { t.row.push((t.cell || '').trim()); t.cell = null; } } break;
      default:
    }
  }
  return tidy(out.join('\n'));
}

function props(files) {
  const core = files['docProps/core.xml'] ? strFromU8(files['docProps/core.xml']) : '';
  const get = (t) => unesc((core.match(new RegExp(`<${t}[^>]*>([^<]*)</${t}>`)) || [])[1] || '');
  return { saved: day(get('dcterms:modified') || get('dcterms:created')), author: get('cp:lastModifiedBy') || get('dc:creator') };
}

function docx(bytes) {
  const f = unzip(bytes, (n) => /^(word\/(document|footnotes|endnotes|comments|header\d*|footer\d*)\.xml|docProps\/core\.xml)$/.test(n));
  if (!f['word/document.xml']) fail('DAMAGED');
  const part = (re) => Object.keys(f).filter((n) => re.test(n)).sort().map((n) => wordXml(strFromU8(f[n]))).filter(Boolean);
  const extra = [['Page header', /header/], ['Page footer', /footer/], ['Footnotes', /footnotes|endnotes/], ['Comments', /comments/]]
    .map(([label, re]) => [label, [...new Set(part(re))].join('\n')]).filter(([, t]) => t).map(([l, t]) => `[${l}]\n${t}`);
  return { ...props(f), text: tidy([part(/document/).join('\n'), ...extra].join('\n\n')) };
}

function pptx(bytes) {
  const f = unzip(bytes, (n) => /^(ppt\/(slides|notesSlides)\/(_rels\/)?[^/]+\.(xml|rels)|ppt\/presentation\.xml|ppt\/_rels\/presentation\.xml\.rels|docProps\/core\.xml)$/.test(n));
  const read = (n) => (f[n] ? strFromU8(f[n]) : '');
  const text = (src) => {
    const lines = []; let line = ''; let on = false; let row = null;
    for (const n of xml(src)) {
      if (n.text !== undefined) { if (on) line += n.text; continue; }
      if (n.tag === 'a:t') on = !n.close && !n.empty;
      else if (n.tag === 'a:br') line += '\n';
      else if (n.tag === 'a:tr') { if (n.close) { if (row) lines.push(row.join(' | ')); row = null; } else row = []; } else if (n.tag === 'a:tc') { if (n.close && row) { row.push(line.trim()); line = ''; } } else if (n.tag === 'a:p' && (n.close || n.empty)) { if (row) line += ' '; else { if (line.trim()) lines.push(line.trim()); line = ''; } }
    }
    return lines.join('\n');
  };
  const rels = Object.fromEntries([...read('ppt/_rels/presentation.xml.rels').matchAll(/<Relationship\s[^>]*>/g)].map(([r]) => [attr(r.slice(13), 'Id'), attr(r.slice(13), 'Target')]));
  let order = [...read('ppt/presentation.xml').matchAll(/<p:sldId\s[^>]*?r:id="([^"]+)"/g)].map((m) => rels[m[1]]).filter(Boolean).map((t) => `ppt/${t.replace(/^\/?(ppt\/)?/, '')}`);
  if (!order.length) order = Object.keys(f).filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n)).sort((a, b) => a.match(/\d+/)[0] - b.match(/\d+/)[0]);
  if (!order.length) fail('DAMAGED');
  const out = order.map((n, i) => {
    const note = (read(n.replace('slides/', 'slides/_rels/') + '.rels').match(/Target="\.\.\/(notesSlides\/[^"]+)"/) || [])[1];
    const notes = note ? text(read(`ppt/${note}`)).split('\n').filter((l) => !/^\d+$/.test(l)).join('\n') : '';
    return `## Slide ${i + 1}\n${text(read(n))}${notes ? `\n[Speaker notes] ${notes}` : ''}`;
  });
  return { ...props(f), text: tidy(out.join('\n\n')) };
}

// ---- Excel: the text of every row, plus totals worked out here, because an AI is not a calculator ----
const NOT_A_SUM = /(^|[^a-z])(no|nos|number|id|sl|s\.?l|sr|serial|phone|mobile|tel|code|ref|file|case|year|zip|p\.?o|box|ext|trn|iban|account)([^a-z]|$)|رقم/i;
const num = (v) => Core.toNumber(v);
const show = (n) => (Math.round(n * 100) / 100).toLocaleString('en-US', { maximumFractionDigits: 2 });

function cellValue(c) {
  if (!c || c.t === 'z' || c.v === undefined || c.v === null) return '';
  if (c.t === 'e') return c.w || '#ERROR';
  if (c.t === 'b') return c.v ? 'Yes' : 'No';
  if (c.t === 'd') return day(c.v) || String(c.w || '');
  // Dates are written as 2026-12-10, so day and month can never be mixed up.
  if (c.t === 'n' && c.z && XLSX.SSF.is_date(String(c.z))) {
    const p = XLSX.SSF.parse_date_code(c.v);
    if (p) { const two = (x) => String(x).padStart(2, '0'); const t = p.H || p.M ? ` ${two(p.H)}:${two(p.M)}` : ''; return c.v < 1 ? t.trim() : `${p.y}-${two(p.m)}-${two(p.d)}${t}`; }
  }
  if (c.t === 'n') return /%/.test(c.z || '') ? `${show(c.v * 100)}%` : c.v;
  return String(c.v).replace(/\s+/g, ' ').replace(/\|/g, '/').trim();
}

function sheetFacts(rows) {
  let h = -1; let best = 1;
  rows.slice(0, 15).forEach((r, i) => { const words = r.cells.filter((v) => typeof v === 'string' && v && num(v) === null).length; if (words > best) { best = words; h = i; } });
  if (h < 0) return { header: null, lines: [`${rows.length} rows with data.`] };
  const head = rows[h].cells.map((v, i) => String(v || `Column ${XLSX.utils.encode_col(i)}`));
  const body = rows.slice(h + 1).filter((r) => r.cells.some((v) => v !== ''));
  const isTotal = (r) => Core.isTotalRow(r.cells);
  const data = body.filter((r) => !isTotal(r));
  const lines = [`Header row: ${rows[h].n}. Data rows: ${data.length}${body.length - data.length ? ` (plus ${body.length - data.length} total rows, not counted in the sums below)` : ''}. Columns: ${head.filter((x) => x).join(', ')}.`];
  const numeric = []; const groups = [];
  head.forEach((name, i) => {
    const vals = data.map((r) => r.cells[i]).filter((v) => v !== '' && v !== undefined);
    if (!vals.length) return;
    const nums = vals.map(num);
    const good = nums.filter((v) => v !== null);
    if (good.length >= vals.length * 0.8 && good.length) {
      const counter = good.length > 2 && good.every((v, k) => k === 0 || v === good[k - 1] + 1);
      if (!NOT_A_SUM.test(name) && !counter && !vals.some((v) => /%$/.test(v))) { numeric.push({ name, i }); lines.push(`${name}: sum ${show(good.reduce((a, b) => a + b, 0))}, smallest ${show(good.reduce((a, b) => Math.min(a, b)))}, largest ${show(good.reduce((a, b) => Math.max(a, b)))}, ${good.length} values.`); }
      return;
    }
    const dates = vals.filter((v) => /^\d{4}-\d{2}-\d{2}/.test(v)).sort();
    if (dates.length >= vals.length * 0.8) { lines.push(`${name}: from ${dates[0].slice(0, 10)} to ${dates[dates.length - 1].slice(0, 10)}.`); return; }
    const count = new Map(); vals.forEach((v) => count.set(String(v), (count.get(String(v)) || 0) + 1));
    if (data.length >= 4 && count.size <= 15 && count.size < data.length * 0.7) groups.push({ name, i, count });
  });
  groups.slice(0, 5).forEach((g) => {
    lines.push(`${g.name}: ${[...g.count].sort((a, b) => b[1] - a[1]).map(([v, n]) => `${v} = ${n} rows`).join('; ')}.`);
    numeric.slice(0, 4).forEach((c) => {
      const sums = new Map(); data.forEach((r) => { const k = String(r.cells[g.i] ?? ''); const v = num(r.cells[c.i]); if (k && v !== null) sums.set(k, (sums.get(k) || 0) + v); });
      if (sums.size) lines.push(`${c.name} by ${g.name}: ${[...sums].sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} = ${show(v)}`).join('; ')}.`);
    });
  });
  return { header: h, lines };
}

function excel(bytes, name) {
  let wb;
  const e = ext(name);
  try {
    wb = e === 'csv' || e === 'tsv' ? XLSX.read(decode(bytes), { type: 'string', raw: true, FS: e === 'tsv' ? '\t' : undefined })
      : XLSX.read(bytes, { type: 'array', cellNF: true, cellStyles: false, cellHTML: false, bookVBA: false });
  } catch (err) { return fail(/password|ECMA-376 Encrypted/i.test(err.message) ? 'PASSWORD' : 'DAMAGED'); }
  const facts = []; const tables = [];
  wb.SheetNames.forEach((sn, si) => {
    const ws = wb.Sheets[sn];
    if (!ws || !ws['!ref']) return;
    const rng = XLSX.utils.decode_range(ws['!ref']);
    const rows = [];
    const byRow = new Map();
    Object.keys(ws).forEach((a) => { if (a[0] === '!') return; const { r, c } = XLSX.utils.decode_cell(a); const v = cellValue(ws[a]); if (v === '') return; if (!byRow.has(r)) byRow.set(r, []); byRow.get(r)[c - rng.s.c] = v; });
    const width = [...byRow.values()].reduce((m, r) => Math.max(m, r.length), 0);
    [...byRow.keys()].sort((a, b) => a - b).forEach((r) => rows.push({ n: r + 1, cells: Array.from({ length: width }, (_, i) => byRow.get(r)[i] ?? '') }));
    if (!rows.length) return;
    const hidden = (wb.Workbook?.Sheets?.[si]?.Hidden || 0) > 0 ? ' (hidden sheet)' : '';
    const f = sheetFacts(rows);
    facts.push(`Sheet "${sn}"${hidden}\n${f.lines.join('\n')}`);
    tables.push(`## Sheet "${sn}"${hidden}\n${rows.map((r) => `${r.n}: ${r.cells.join(' | ').replace(/( \| )+$/, '')}`).join('\n')}`);
  });
  if (!tables.length) fail('EMPTY');
  return {
    saved: day(wb.Props?.ModifiedDate || wb.Props?.CreatedDate), author: wb.Props?.LastAuthor || wb.Props?.Author || '',
    text: `EXACT FIGURES (calculated by the app from every row)\n${facts.join('\n\n')}\n\nROWS (the number before the colon is the Excel row)\n${tables.join('\n\n')}`
  };
}

// ---- Old Word (.doc), RTF, web pages ----
async function oldWord(bytes) {
  if (strFromU8(bytes.slice(0, 5), true) === '{\\rtf') return { text: rtf(strFromU8(bytes, true)) };
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) return docx(bytes);
  try {
    const reader = new BufferReader(Buffer.from(bytes));
    await reader.open();
    const d = await new WordOleExtractor().extract(reader);
    const extra = [['Page header', d.getHeaders({ includeFooters: false })], ['Footnotes', d.getFootnotes()], ['Comments', d.getAnnotations()], ['Text boxes', d.getTextboxes()]].filter(([, t]) => t && t.trim()).map(([l, t]) => `[${l}]\n${t.trim()}`);
    return { text: tidy([d.getBody().replace(/\t\n/g, '\n').replace(/\u0007/g, ' | '), ...extra].join('\n\n')) };
  } catch (e) { return fail(/encrypt|password/i.test(e.message) ? 'PASSWORD' : 'DAMAGED'); }
}

function rtf(src) {
  const cp = (src.match(/\\ansicpg(\d+)/) || [])[1] || '1252';
  let dec; try { dec = new TextDecoder(`windows-${cp}`); } catch { dec = new TextDecoder('windows-1252'); }
  const SKIP = /^(fonttbl|colortbl|stylesheet|info|pict|object|themedata|datastore|latentstyles|listtable|listoverridetable|rsidtbl|generator|xmlnstbl|fldinst|filetbl|revtbl|deleted)$/;
  const re = /\\u(-?\d+) ?|\\'([0-9a-f]{2})|\\([a-z]+)(-?\d+)? ?|\\([^a-z])|([{}])|[\r\n]+|([^\\{}\r\n]+)/gi;
  const stack = []; let skip = false; let uc = 1; let drop = 0; let out = ''; let raw = []; let m;
  const flush = () => { if (raw.length) { out += dec.decode(new Uint8Array(raw)); raw = []; } };
  while ((m = re.exec(src))) {
    if (m[6] === '{') { stack.push([skip, uc]); continue; }
    if (m[6] === '}') { [skip, uc] = stack.pop() || [false, 1]; continue; }
    if (m[5] === '*') { skip = true; continue; }
    if (m[3] && SKIP.test(m[3])) { skip = true; continue; }
    if (skip) continue;
    if (m[1]) { flush(); out += String.fromCharCode((Number(m[1]) + 65536) % 65536); drop = uc; } else if (m[2]) { if (drop) drop -= 1; else raw.push(parseInt(m[2], 16)); } else if (m[3]) {
      flush();
      if (m[3] === 'uc') uc = Number(m[4] || 1); else if (/^(par|line|sect|page|row)$/.test(m[3])) out += '\n'; else if (m[3] === 'tab') out += '\t'; else if (m[3] === 'cell') out += ' | ';
    } else if (m[5]) { flush(); out += m[5] === '~' ? ' ' : /[\\{}]/.test(m[5]) ? m[5] : ''; } else if (m[7]) { flush(); out += drop ? m[7].slice(drop) : m[7]; drop = 0; }
  }
  flush();
  return tidy(out);
}

function html(src) {
  return tidy(unesc(String(src).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, '').replace(/\s+/g, ' ')
    .replace(/<\/t[dh]\s*>/gi, ' | ').replace(/<(br|\/p|\/div|\/tr|\/li|\/h\d|hr)\b[^>]*>/gi, '\n').replace(/<li\b[^>]*>/gi, '- ').replace(/<[^>]+>/g, '')).replace(/&nbsp;/g, ' ').replace(/ *\n */g, '\n'));
}

// ---- Emails, with the Office files attached to them ----
async function mail(head, body, attachments, sent) {
  const parts = [Object.entries(head).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n'), '', body];
  for (const a of attachments.slice(0, 10)) {
    let inside = '';
    if (READ[ext(a.name)] && !['zip', 'eml', 'msg', 'pdf'].includes(ext(a.name))) { try { inside = (await READ[ext(a.name)](a.bytes, a.name)).text; } catch { inside = '(could not be read)'; } }
    parts.push(`\n[Attached file: ${a.name}]${inside ? `\n${inside}` : ''}`);
  }
  return { text: tidy(parts.join('\n')), saved: day(sent), time: clock(sent), author: head.From || '', sent: true };
}
async function eml(bytes) {
  const m = await PostalMime.parse(bytes);
  const who = (l) => (Array.isArray(l) ? l : l ? [l] : []).map((x) => (x.name && x.name !== x.address ? `${x.name} <${x.address}>` : x.address)).join(', ');
  return mail({ From: who(m.from), To: who(m.to), Cc: who(m.cc), Date: m.date ? `${day(m.date)} ${clock(m.date)}` : '', Subject: m.subject }, m.text || html(m.html || ''),
    (m.attachments || []).filter((a) => a.filename && a.disposition !== 'inline').map((a) => ({ name: a.filename, bytes: new Uint8Array(a.content) })), m.date);
}
async function msg(bytes) {
  const r = new MsgReader(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
  const m = r.getFileData();
  if (!m || m.error) fail('DAMAGED');
  const sent = m.clientSubmitTime || m.messageDeliveryTime || (String(m.headers || '').match(/^Date:\s*(.+)$/mi) || [])[1] || m.creationTime;
  const to = (t) => (m.recipients || []).filter((x) => (x.recipType || 'to') === t).map((x) => `${x.name || ''} <${x.smtpAddress || x.email || ''}>`).join(', ');
  const files = (m.attachments || []).filter((a) => !a.attachmentHidden).map((a) => { try { const f = r.getAttachment(a); return { name: f.fileName || a.fileName || 'file', bytes: f.content }; } catch { return null; } }).filter(Boolean);
  const body = m.body || (m.html ? html(decode(m.html)) : m.bodyHtml ? html(m.bodyHtml) : '');
  return mail({ From: `${m.senderName || ''} <${m.senderSmtpAddress || m.senderEmail || ''}>`, To: to('to'), Cc: to('cc'), Date: sent ? `${day(sent)} ${clock(sent)}` : '', Subject: m.subject }, body, files, sent);
}

async function pdf(bytes) {
  if (!self.MVPdf) importScripts('./reader-pdf.js');
  try { return await self.MVPdf(bytes); } catch (e) { return fail(/password/i.test(e.name + e.message) ? 'PASSWORD' : 'DAMAGED'); }
}

function zip(bytes) {
  // Other zips: 30 files. A WhatsApp chat or a MindVault package has one list and many files that belong to it.
  let whole = false; let size = 0;
  const skip = (name) => /(^|\/)(__MACOSX|\.)|\/$/.test(name);
  try { unzipSync(bytes, { filter: (f) => { if (/(^|\/)(mindvault\.json|_chat\.txt|WhatsApp Chat[^/]*\.txt)$/i.test(f.name)) whole = true; return false; } }); } catch { fail('DAMAGED'); }
  let n = 0; const max = whole ? 3000 : 30;
  let f;
  try {
    f = unzipSync(bytes, { filter: (x) => {
      if (skip(x.name)) return false;
      n += 1;
      if (n > max || (whole && x.originalSize > 60 * 1024 * 1024)) return false;
      size += x.originalSize; if (size > (whole ? 400 : 150) * 1024 * 1024) fail('BIG');
      return true;
    } });
  } catch (e) { if (e.code === 'BIG') throw e; fail('DAMAGED'); }
  const children = Object.entries(f).map(([name, data]) => ({ name: name.split('/').pop(), buffer: data.slice().buffer }));
  if (!children.length) fail('EMPTY');
  return { text: '', children, more: Math.max(0, n - max) };
}

const plain = (b) => ({ text: tidy(decode(b)) });
const READ = {
  xlsx: excel, xlsm: excel, xlsb: excel, xls: excel, xltx: excel, ods: excel, csv: excel, tsv: excel,
  docx, docm: docx, dotx: docx, doc: oldWord, rtf: (b) => ({ text: rtf(strFromU8(b, true)) }),
  pptx, pptm: pptx, ppsx: pptx, eml, msg, pdf, zip,
  odt: (b) => { const f = unzip(b, (n) => n === 'content.xml' || n === 'meta.xml'); return { saved: day((f['meta.xml'] ? strFromU8(f['meta.xml']) : '').match(/<dc:date>([^<]+)/)?.[1]), text: html(strFromU8(f['content.xml'] || new Uint8Array()).replace(/<text:tracked-changes\b[\s\S]*?<\/text:tracked-changes>/g, '').replace(/<table:table-cell\b[^>]*?(\/>|>([\s\S]*?)<\/table:table-cell>)/g, (m, a, inner) => `${(inner || '').replace(/<\/text:(p|h)>\s*(?=<)/g, ' ').replace(/<\/text:(p|h)>/g, '')} | `).replace(/<\/table:table-row>/g, '<br>').replace(/<text:(p|h)\b[^>]*\/>/g, '\n').replace(/<\/text:(p|h)>/g, '<br>').replace(/<text:tab\/>/g, '\t')) }; },
  html: (b) => ({ text: html(decode(b)) }), htm: (b) => ({ text: html(decode(b)) }),
  xml: plain, log: plain, ics: plain, vcf: plain, txt: plain, md: plain, json: plain, ini: plain, conf: plain, yaml: plain, yml: plain
};

self.onmessage = async ({ data: { name, buffer } }) => {
  try {
    const bytes = new Uint8Array(buffer);
    const e = ext(name);
    if (!READ[e]) fail('TYPE');
    // A new Office file with a password is stored in the old container format.
    if (/^(xls[xmb]|doc[xm]|ppt[xm])$/.test(e) && bytes[0] === 0xd0 && bytes[1] === 0xcf) { if (e !== 'xlsb' && !/^xls/.test(e)) fail('PASSWORD'); }
    const r = await READ[e](bytes, name);
    const cut = r.text.length > MAX_TEXT;
    if (!r.children && !r.scanned && !r.text) fail('EMPTY');
    self.postMessage({ mv: true, ok: true, ...r, text: cut ? `${r.text.slice(0, r.text.lastIndexOf('\n', MAX_TEXT) + 1 || MAX_TEXT)}\n${Core.CUT_MARK}` : r.text, cut }, r.children ? r.children.map((c) => c.buffer) : []);
  } catch (err) { self.postMessage({ mv: true, ok: false, code: err.code || 'DAMAGED', message: String(err.message || err) }); }
};
