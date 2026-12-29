/* MindVault core rules: dates, latest-version order, merging. No screen code here, so it can be tested alone. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.MVCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  const TIME = /^\d{2}:\d{2}$/;

  function uid(prefix) {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  }

  function localDay(value) {
    const d = value ? new Date(value) : new Date();
    if (Number.isNaN(d.getTime())) return null;
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function validDay(s) {
    if (!DAY.test(s || '')) return false;
    const [y, m, d] = s.split('-').map(Number);
    const t = new Date(y, m - 1, d);
    return y >= 2000 && t.getMonth() === m - 1 && t.getDate() === d;
  }

  // Dates that phones and WhatsApp put in file names: Screenshot_20261210_101500, IMG-20261210-WA0003, 2026-12-10
  function dateFromFileName(name) {
    const m = String(name || '').match(/(?:^|\D)(20\d{2})[-_. ]?(0[1-9]|1[0-2])[-_. ]?(0[1-9]|[12]\d|3[01])(?!\d)/);
    if (!m) return null;
    const day = `${m[1]}-${m[2]}-${m[3]}`;
    return validDay(day) ? day : null;
  }

  /* Decide when a piece of news is from. The app decides, not the AI:
     1 the date you typed, or "new today", 2 a clear date in the content, 3 today for a live recording,
     4 the date in the file name, or the day an Office file was last saved, 5 a guess (you are asked to check),
     6 unknown (you are asked, and it never replaces dated news). A future date is never "when it was said". */
  function resolveDate(o) {
    const today = o.today || localDay();
    const ok = (d) => validDay(d) && d <= today;
    const time = TIME.test(o.aiTime || '') ? o.aiTime : null;
    if (ok(o.manualDate)) return { eventDate: o.manualDate, eventTime: null, dateSource: 'you', needsCheck: false };
    const captured = localDay(o.capturedAt) || today;
    if (o.when === 'today') return { eventDate: captured, eventTime: null, dateSource: 'you', needsCheck: false };
    if (o.aiConfidence === 'exact' && ok(o.aiDate)) return { eventDate: o.aiDate, eventTime: time, dateSource: 'content', needsCheck: false };
    if (ok(o.sentDate)) return { eventDate: o.sentDate, eventTime: TIME.test(o.sentTime || '') ? o.sentTime : null, dateSource: 'content', needsCheck: false };
    if (o.live) return { eventDate: captured, eventTime: null, dateSource: 'recorded', needsCheck: false };
    if (ok(o.fileNameDate)) return { eventDate: o.fileNameDate, eventTime: null, dateSource: 'file', needsCheck: false };
    if (ok(o.savedDate)) return { eventDate: o.savedDate, eventTime: null, dateSource: 'saved-file', needsCheck: false };
    if (o.aiConfidence === 'guess' && ok(o.aiDate)) return { eventDate: o.aiDate, eventTime: null, dateSource: 'guess', needsCheck: true };
    if (ok(o.fileModifiedDate) && o.fileModifiedDate < today) return { eventDate: o.fileModifiedDate, eventTime: null, dateSource: 'guess', needsCheck: true };
    return { eventDate: null, eventTime: null, dateSource: 'unknown', needsCheck: true };
  }

  const RANK = [
    [/quote|draft|idea|request/i, 1], [/pending|wait|submitted|sent/i, 2], [/progress|active|ongoing/i, 3],
    [/approv|confirm|final|signed/i, 4], [/complete|done|closed|paid|cancel|reject/i, 5]
  ];
  function statusRank(s) {
    let r = 0;
    RANK.forEach(([re, n]) => { if (re.test(s || '')) r = Math.max(r, n); });
    return r;
  }

  // Time of day, when we really know it: written in the content, or captured on the same day it happened.
  function clock(e) {
    if (e.eventTime) return e.eventTime;
    if (e.eventDate && localDay(e.capturedAt) === e.eventDate) {
      const d = new Date(e.capturedAt);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    }
    return '';
  }

  // Newest first: day, then time of day, then progress (quote < approved), then when it was added.
  // Undated news always goes last. Different days never depend on upload order.
  function compareNewest(a, b) {
    const keys = [
      [a.eventDate || '', b.eventDate || ''], [clock(a), clock(b)],
      [statusRank(a.status), statusRank(b.status)], [String(a.capturedAt || ''), String(b.capturedAt || '')], [a.id, b.id]
    ];
    for (const [x, y] of keys) if (x !== y) return x < y ? 1 : -1;
    return 0;
  }

  function ranked(topic) {
    return Object.values(topic.entries || {}).filter((e) => e && !e.deleted).sort(compareNewest);
  }

  // "Make latest" is respected until dated news arrives afterwards that beats everything else.
  function latest(topic) {
    const list = ranked(topic);
    const pin = topic.pinnedEntryId && list.find((e) => e.id === topic.pinnedEntryId);
    if (!pin) return list[0] || null;
    const top = list[0];
    if (top.id !== pin.id && top.eventDate && String(top.capturedAt) > String(topic.pinnedAt || '')) return top;
    return pin;
  }

  function older(topic) {
    const cur = latest(topic);
    return ranked(topic).filter((e) => e !== cur);
  }

  function alive(topic) { return !topic.deletedAt && ranked(topic).length > 0; }

  function normTitle(s) { return String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim(); }

  // ---- Merging two copies of the same data (sync and backup import) ----
  const META = ['space', 'categoryId', 'title', 'pinnedEntryId', 'pinnedAt', 'createdAt', 'updatedAt', 'deletedAt'];

  function stable(v) {
    if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
    if (v && typeof v === 'object') {
      return `{${Object.keys(v).filter((k) => v[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`;
    }
    return JSON.stringify(v === undefined ? null : v);
  }

  function pickNewer(a, b) {
    if (!a) return b;
    if (!b) return a;
    const d = (a.updatedAt || 0) - (b.updatedAt || 0);
    if (d) return d > 0 ? a : b;
    return stable(a) >= stable(b) ? a : b; // same moment: every device must pick the same one
  }

  function metaOf(t) {
    const m = {};
    META.forEach((k) => { m[k] = t[k] === undefined ? null : t[k]; });
    return m;
  }

  function mergeTopic(a, b) {
    if (!a) return b;
    if (!b) return a;
    const out = { id: a.id, ...pickNewer(metaOf(a), metaOf(b)), entries: {} };
    new Set([...Object.keys(a.entries || {}), ...Object.keys(b.entries || {})]).forEach((k) => {
      out.entries[k] = pickNewer((a.entries || {})[k], (b.entries || {})[k]);
    });
    if (a.isSample && b.isSample) out.isSample = true;
    return out;
  }

  // What must be sent so that `remote` ends up equal to `local`. Null when nothing changed.
  function diffTopic(local, remote) {
    const patch = {};
    if (!remote || stable(metaOf(local)) !== stable(metaOf(remote))) Object.assign(patch, metaOf(local), { id: local.id });
    const entries = {};
    Object.entries(local.entries || {}).forEach(([k, e]) => {
      if (!remote || stable(e) !== stable((remote.entries || {})[k])) entries[k] = JSON.parse(JSON.stringify(e));
    });
    if (Object.keys(entries).length) patch.entries = entries;
    return Object.keys(patch).length ? patch : null;
  }

  // ---- Converting notes saved by the first version of the app ----
  function hash(s) {
    let h = 5381;
    for (let i = 0; i < s.length; i++) h = ((h * 33) ^ s.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  // Ids come from the content, so the same old note on two devices becomes one note, and different ones are both kept.
  function convertOldTopic(t) {
    const stamp = (src) => Date.parse(src.capturedAt || '') || 1;
    const make = (src, extra) => ({
      id: `${t.id}_${hash(`${src.eventDate}|${src.summary}`)}`, eventDate: validDay(src.eventDate) ? src.eventDate : null, eventTime: null,
      dateSource: 'saved', needsCheck: false,
      capturedAt: src.capturedAt || new Date(stamp(src)).toISOString(), updatedAt: stamp(src),
      source: src.source || 'Note', status: src.status || '', summary: src.summary || '',
      decisions: [], actions: [], audioClipId: src.audioClipId || null, ...extra
    });
    const entries = {};
    const cur = make(t, {
      decisions: (t.decisions || []).filter(Boolean),
      actions: (t.actions || []).filter(Boolean).map((a) => (typeof a === 'string' ? { text: a, done: false } : { text: a.text, done: Boolean(a.done) }))
    });
    entries[cur.id] = cur;
    (t.history || []).forEach((h) => { const e = make(h); if (!entries[e.id]) entries[e.id] = e; });
    const out = {
      id: t.id, space: t.space, categoryId: t.categoryId || '', title: t.title || 'Untitled', createdAt: t.capturedAt || cur.capturedAt,
      updatedAt: stamp(t), deletedAt: null, pinnedEntryId: null, pinnedAt: null, entries
    };
    // The card the person was seeing must stay the latest one after converting.
    if (ranked(out)[0].id !== cur.id) { out.pinnedEntryId = cur.id; out.pinnedAt = new Date(stamp(t)).toISOString(); }
    if (t.isSample) out.isSample = true;
    return out;
  }

  /* The first version sometimes put real notes inside a sample card with a similar subject.
     Take the real notes out into a normal topic, so they sync and are never removed with the samples. */
  const SAMPLE_LINES = ['Selected Vendor B over Vendor A due to faster support SLA', 'Send signed PO to Vendor B', 'Update licence expiry reminder',
    'Send first campaign test batch internally before client release', 'Test mobile form link', 'Share preview with team lead', 'Complete networking lab review'];
  function rescueSamples(topics) {
    const out = [];
    topics.forEach((t) => {
      if (!t.isSample) { out.push(t); return; }
      const real = Object.values(t.entries || {}).filter((e) => e && !e.deleted && !/^Sample:/.test(e.summary || ''));
      if (real.length) {
        const entries = {};
        real.forEach((e) => {
          entries[e.id] = { ...e, decisions: (e.decisions || []).filter((d) => !SAMPLE_LINES.includes(d)), actions: (e.actions || []).filter((a) => !SAMPLE_LINES.includes(a.text)) };
        });
        const pin = entries[t.pinnedEntryId] ? { pinnedEntryId: t.pinnedEntryId, pinnedAt: t.pinnedAt } : { pinnedEntryId: null, pinnedAt: null };
        out.push({ id: `topic_r_${hash(real.map((e) => e.id).sort().join('|'))}`, space: t.space, categoryId: t.categoryId, title: t.title, createdAt: t.createdAt, updatedAt: t.updatedAt || 1, deletedAt: t.deletedAt || null, ...pin, entries });
      }
      if (real.length < Object.values(t.entries || {}).length || !real.length) out.push({ ...t, entries: Object.fromEntries(Object.entries(t.entries || {}).filter(([, e]) => /^Sample:/.test(e.summary || ''))) });
    });
    return out;
  }

  function toTopicList(parsedTopics) {
    return (Array.isArray(parsedTopics) ? parsedTopics : []).filter((t) => t && t.id).map((t) => (t.entries ? t : convertOldTopic(t)));
  }

  // ---- Numbers in sheets. An AI is not a calculator, so sums and filters are done here. ----
  const TOTAL_ROW = /^\s*(grand|sub|net)?[\s-]*(total|sum)s?\b|^\s*(المجموع|الإجمالي|الاجمالي|مجموع)/i;
  function toNumber(v) {
    if (typeof v === 'number') return v;
    if (typeof v !== 'string' || /^\s*0\d/.test(v)) return null;
    if (!/^\s*[(-]?\s*(AED|USD|EUR|INR|\$|€|₹)?\s*-?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?\)?\s*(AED|USD|EUR|INR)?\s*$/i.test(v)) return null;
    const n = Number(v.replace(/[^\d.]/g, ''));
    return /^\s*\(|-/.test(v) ? -n : n;
  }
  const isTotalRow = (cells) => TOTAL_ROW.test(String(cells.find((v) => typeof v === 'string' && v && toNumber(v) === null) || ''));

  // The last line of a text that was too long to keep whole. Sums on such a sheet must say that they are not complete.
  const CUT_MARK = '(The file is longer. The rest is only in the original file.)';

  // Reads the rows back from the text that the file reader made.
  function sheetRows(text, sheet) {
    const facts = {}; let name = null;
    const lines = String(text).split('\n');
    const start = lines.findIndex((l) => l.startsWith('ROWS ('));
    lines.slice(0, Math.max(0, start)).forEach((l) => {
      const s = l.match(/^Sheet "(.*)"/); if (s) name = s[1];
      const h = l.match(/^Header row: (\d+)/); if (h && name !== null) facts[name] = Number(h[1]);
    });
    const names = Object.keys(facts);
    const want = names.find((n) => normTitle(n) === normTitle(sheet)) ?? (names.length === 1 || !sheet ? names[0] : undefined);
    if (want === undefined) return null;
    let on = false; const rows = [];
    lines.slice(start + 1).forEach((l) => {
      const s = l.match(/^## Sheet "(.*)"/); if (s) { on = s[1] === want; return; }
      const r = on && l.match(/^(\d+): (.*)$/); if (r) rows.push({ n: Number(r[1]), cells: r[2].split(' | ') });
    });
    const head = rows.find((r) => r.n === facts[want]);
    return head ? { sheet: want, columns: head.cells, rows: rows.filter((r) => r.n > head.n && !isTotalRow(r.cells)) } : null;
  }

  // c: { sheet, where: [{ column, op, value }], measure: column to sum, by: column to group }
  function calculate(text, c) {
    const t = sheetRows(text, c.sheet);
    if (!t) return { error: 'sheet not found' };
    const col = (name) => { const k = normTitle(name); let i = t.columns.findIndex((x) => normTitle(x) === k); if (i < 0) i = t.columns.findIndex((x) => normTitle(x).includes(k) || (normTitle(x) && k.includes(normTitle(x)))); return i; };
    const tests = (c.where || []).map((w) => ({ i: col(w.column), op: w.op || '=', v: w.value }));
    const m = c.measure ? col(c.measure) : -1; const g = c.by ? col(c.by) : -1;
    if (tests.some((x) => x.i < 0) || (c.measure && m < 0) || (c.by && g < 0)) return { error: 'column not found', columns: t.columns };
    const pass = (cells) => tests.every(({ i, op, v }) => {
      const a = cells[i] ?? ''; const na = toNumber(a); const nb = toNumber(String(v));
      const [x, y] = na !== null && nb !== null ? [na, nb] : [String(a).toLowerCase().trim(), String(v).toLowerCase().trim()];
      if (['>', '<', '>=', '<='].includes(op) && (x === '' || typeof x !== typeof y)) return false;
      switch (op) { case '=': return x === y; case '!=': return x !== y; case 'contains': return String(a).toLowerCase().includes(String(v).toLowerCase().trim()); case '>': return x > y; case '<': return x < y; case '>=': return x >= y; case '<=': return x <= y; default: return false; }
    });
    const hit = t.rows.filter((r) => pass(r.cells));
    const stat = (rows) => { const o = { rows: rows.length }; if (m >= 0) { const n = rows.map((r) => toNumber(r.cells[m] ?? '')).filter((x) => x !== null); const two = (x) => Math.round(x * 100) / 100; if (n.length) Object.assign(o, { sum: two(n.reduce((x, y) => x + y, 0)), smallest: n.reduce((x, y) => Math.min(x, y)), largest: n.reduce((x, y) => Math.max(x, y)), average: two(n.reduce((x, y) => x + y, 0) / n.length) }); } return o; };
    const out = { sheet: t.sheet, ...(String(text).trimEnd().endsWith(CUT_MARK) ? { incomplete: `Only the rows up to Excel row ${t.rows.length ? t.rows[t.rows.length - 1].n : 0} could be used. The file has more. Say this in the answer.` } : {}), ...stat(hit), firstRows: hit.slice(0, 25).map((r) => Object.fromEntries(t.columns.map((k, i) => [k || `Column ${i + 1}`, r.cells[i] ?? '']))) };
    if (g >= 0) { const map = new Map(); hit.forEach((r) => { const k = r.cells[g] || '(empty)'; if (!map.has(k)) map.set(k, []); map.get(k).push(r); }); out.groups = Object.fromEntries([...map].slice(0, 60).map(([k, r]) => [k, stat(r)])); }
    return out;
  }

  // ---- Finding the right parts of long texts ----
  const STOP = new Set('the a an and or of to in on for is are was were be been what when where which who whom whose how why do does did can could should would will with from by at as it its this that these those my our your me we you i there any all about have has had give show tell list please latest last'.split(' '));
  function searchWords(q) {
    return [...new Set(String(q).toLowerCase().split(/[^\p{L}\p{N}./-]+/u).map((w) => w.replace(/^[./-]+|[./-]+$/g, '')).filter((w) => w && !STOP.has(w) && (w.length > 2 || /\d/.test(w))).map((w) => (/^[a-z]{5,}$/.test(w) ? w.replace(/(ing|ed|es|s)$/, '') : w)))];
  }
  function countHits(text, words) { const low = String(text).toLowerCase(); return words.reduce((n, w) => n + (low.includes(w) ? 1 + (/\d/.test(w) ? 2 : 0) : 0), 0); }
  function passages(text, words, room) {
    if (text.length <= room) return { text, whole: true };
    const blocks = []; let cur = ''; let section = '';
    const push = () => { if (cur) blocks.push({ i: blocks.length, section, text: cur }); cur = ''; };
    text.split('\n').forEach((raw) => { for (let k = 0; k < raw.length || k === 0; k += 1500) { const l = raw.slice(k, k + 1500); if (/^(## |\[Page )/.test(l)) { push(); section = l; } if (cur.length + l.length > 1500) push(); cur += `${l}\n`; } });
    push();
    const low = blocks.map((b) => b.text.toLowerCase());
    const weight = words.map((w) => { const df = low.filter((t) => t.includes(w)).length; return df ? Math.log(1 + blocks.length / df) : 0; });
    const score = (i) => words.reduce((n, w, k) => n + (low[i].includes(w) ? weight[k] : 0), 0);
    const take = new Set(); let used = 0;
    for (const b of blocks) { if (used + b.text.length > Math.min(room * 0.3, 8000)) break; take.add(b.i); used += b.text.length; }
    blocks.map((b) => [score(b.i), b]).filter(([s, b]) => s > 0 && !take.has(b.i)).sort((a, b) => b[0] - a[0] || a[1].i - b[1].i).forEach(([, b]) => { if (used + b.text.length + b.section.length + 10 <= room) { take.add(b.i); used += b.text.length + b.section.length + 10; } });
    let out = ''; let prev = -1;
    blocks.filter((b) => take.has(b.i)).forEach((b) => { if (b.i !== prev + 1) out += `...\n${b.text.startsWith(b.section) ? '' : `(in ${b.section})\n`}`; out += b.text; prev = b.i; });
    return { text: out, whole: false };
  }

  return {
    CUT_MARK, toNumber, isTotalRow, sheetRows, calculate, searchWords, countHits, passages,
    uid, clock, localDay, validDay, dateFromFileName, resolveDate, statusRank, compareNewest, ranked, latest, older, alive,
    normTitle, stable, pickNewer, metaOf, mergeTopic, diffTopic, convertOldTopic, rescueSamples, toTopicList
  };
});
