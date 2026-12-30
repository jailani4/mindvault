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
  /* ---- Finding topics on the device, without the AI. ----
     Understands other word endings, small typing mistakes, common other words (bill, invoice) and Urdu/Hindi filler words in English letters. */
  const FILL = new Set([...STOP, ...'status update updates news happened happening happen going know want need find search see check info information details detail question regarding tell told say said ask asked get got when until till not no yes ok hi hello com www http https topic note notes kya hai hain ka ki ke ko kab kaise kaisa kahan kidhar kidher mera meri mere hum aap apna apne ye yeh yah wo woh vah batao bata bolo karo kar hua hui nahi nahin aur se me mai main par pe tha thi bhai sir anything something everything come came coming'.split(' ')]);
  const OPEN_ASK = /\b(open|pending|to-?\s?do|todos?|tasks?|remaining|unfinished|baki|baaki|left to|waiting|not (?:done|finished)|(?:need|have|should) (?:to |i )*(?:do|finish)|what next|next steps?)\b/i;
  const NEW_ASK = /\b(new|newest|recent|recently|today|yesterday|this week|latest news|aaj|kal)\b/i;
  const SAME = [['bill', 'invoice', 'payment', 'paid', 'pay'], ['licence', 'license', 'subscription'], ['renew', 'renewal', 'expire', 'expiry', 'expired', 'end'], ['email', 'mail', 'mailbox', 'outlook'], ['365', 'm365', 'o365', 'office365', 'microsoft'], ['website', 'site', 'webpage'], ['camera', 'cctv', 'dvr', 'nvr'], ['laptop', 'computer', 'pc', 'macbook'], ['phone', 'mobile', 'telephone'], ['firewall', 'sophos'], ['internet', 'network', 'wifi', 'dns', 'router'], ['price', 'cost', 'quote', 'quotation', 'amount'], ['vacation', 'leave', 'holiday'], ['certificate', 'certification', 'exam'], ['screen', 'monitor'], ['server', 'azure', 'cloud'], ['newsletter', 'digest', 'campaign'], ['fake', 'copycat', 'scam'], ['staff', 'employee', 'user'], ['photo', 'picture', 'image']];
  const stem = (w) => { let x = w === 'license' ? 'licence' : w; if (/^[a-z]{4,}$/.test(x)) { const y = x.replace(/(ings?|ed|es)$/, ''); if (y !== x && y.length > (/ed$/.test(x) ? 2 : 3)) x = y; else if (/[^siu]s$/.test(x)) x = x.slice(0, -1); } return x; };
  const FILL_STEM = new Set([...FILL].flatMap((w) => [w, stem(w)]));
  const SAME_OF = new Map(); SAME.forEach((g) => { const list = [...new Set(g.map(stem))]; list.forEach((w) => SAME_OF.set(w, [...new Set([...(SAME_OF.get(w) || []), ...list.filter((x) => x !== w)])])); });
  function terms(text) {
    const low = String(text || '').toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
    const out = low.split(/[^\p{L}\p{N}]+/u).filter((w) => w && (w.length > 1 || /\d/.test(w)));
    (low.match(/[\p{L}\p{N}]+-[\p{L}\p{N}]+/gu) || []).forEach((w) => out.push(w.replace('-', ''))); // Wi-Fi = wifi, AZ-104 = az104
    return out.map(stem);
  }
  // One letter wrong, missing, too much, or two letters changed over.
  function near(a, b, max) {
    if (Math.abs(a.length - b.length) > max) return false;
    let p2 = null; let p = Array.from({ length: b.length + 1 }, (_, i) => i);
    for (let i = 1; i <= a.length; i += 1) {
      const c = [i]; let low = i;
      for (let j = 1; j <= b.length; j += 1) {
        c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        if (p2 && i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) c[j] = Math.min(c[j], p2[j - 2] + 1);
        low = Math.min(low, c[j]);
      }
      if (low > max) return false;
      p2 = p; p = c;
    }
    return p[b.length] <= max;
  }
  const FIELD = { title: 6, now: 3, old: 1.6, text: 0.8 };
  // Words that stand side by side, so "mailing list" is not the same as "mail".
  const pairsOf = (text) => { const w = String(text || '').toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean).map((x) => x.replace(/s$/, '')); return new Set(w.slice(1).map((x, i) => `${w[i]} ${x}`).filter((p) => !p.split(' ').some((x) => (FILL.has(x) && x !== 'list') || x.length < 3))); };
  // One topic for the finder. fields: title, now (latest news), old (older news), text (full texts and file names).
  function finderDoc(id, fields, extra = {}) {
    const w = new Map();
    Object.entries(FIELD).forEach(([f, k]) => { const n = new Map(); terms(fields[f]).forEach((t) => n.set(t, (n.get(t) || 0) + 1)); n.forEach((c, t) => w.set(t, (w.get(t) || 0) + (k * c * 2.2) / (c + 1.2))); });
    return { id, w, titleWords: new Set(terms(fields.title)), pairs: pairsOf(fields.title), ...extra };
  }
  function makeFinder(docs, people = []) {
    const df = new Map(); docs.forEach((d) => d.w.forEach((_, t) => df.set(t, (df.get(t) || 0) + 1)));
    const vocab = [...df.keys()];
    const idf = (t) => Math.log(1 + docs.length / (df.get(t) || docs.length));
    const names = people.map((name) => ({ name, words: nameWords(name) }));
    function understand(q) {
      const raw = terms(q).filter((w) => !FILL_STEM.has(w));
      const who = names.filter((p) => raw.some((w) => w.length > 2 && p.words.some((n) => n === w.replace(/(.)\1+/g, '$1') || (n.length > 4 && near(n, w.replace(/(.)\1+/g, '$1'), 1))))).map((p) => p.name);
      const isName = (w) => names.some((p) => who.includes(p.name) && p.words.some((n) => n === w.replace(/(.)\1+/g, '$1') || (n.length > 4 && near(n, w.replace(/(.)\1+/g, '$1'), 1))));
      const open = OPEN_ASK.test(q); const recent = NEW_ASK.test(q);
      const words = [...new Set(raw)].filter((w) => !isName(w) && !(open && /^(open|pend|pending|todo|task|remain|remaining|baki|baaki|left|wait|waiting|done|finish|finished|unfinish|next|step|do)$/.test(w)) && !(recent && /^(new|newest|recent|recently|today|yesterday|week|this|aaj|kal)$/.test(w)));
      return { words, who, open, recent };
    }
    function expand(w) {
      const out = new Map(); const add = (t, k) => { if (df.has(t) && (out.get(t) || 0) < k) out.set(t, k); };
      add(w, 1);
      if (w.length > 3 && !/^\d+$/.test(w)) vocab.forEach((v) => { if (v !== w && ((v.length > w.length && v.startsWith(w)) || (v.length > 3 && v.length >= w.length - 2 && w.startsWith(v)))) add(v, 0.75); });
      (SAME_OF.get(w) || []).forEach((s) => add(s, 0.55));
      if (![...out.values()].some((k) => k >= 0.75) && /^\p{L}{4,}$/u.test(w)) vocab.forEach((v) => { if (v.length > 3 && near(w, v, w.length > 7 ? 2 : 1)) { add(v, 0.7); (SAME_OF.get(v) || []).forEach((s) => add(s, 0.4)); } });
      return out;
    }
    function find(q, limit = 8) {
      const u = understand(q);
      const list = u.words.map(expand); const pairs = [...pairsOf(q)];
      const scored = docs.map((d) => {
        let sum = 0; let hit = 0; let inTitle = 0;
        list.forEach((e) => { let best = 0; let t1 = 0; e.forEach((k, t) => { const v = d.w.get(t); if (v) best = Math.max(best, k * v * idf(t)); if (d.titleWords.has(t)) t1 = Math.max(t1, k); }); if (best) { sum += best; hit += 1; } inTitle += t1; });
        let score = list.length ? sum * (0.35 + 0.65 * (hit / list.length)) * (1 + 0.5 * (inTitle / list.length)) : 0;
        if (list.length) score *= 1 + 0.4 * Math.min(2, pairs.filter((p) => d.pairs.has(p)).length);
        if (u.who.length) {
          const has = u.who.some((n) => (d.people || []).includes(n));
          const named = names.some((p) => u.who.includes(p.name) && p.words.some((w) => w.length > 3 && d.titleWords.has(w)));
          if (list.length) score *= named ? 2.2 : has ? 1.25 : 1; else score = has ? 1 : 0;
        }
        if (!list.length && !u.who.length && (u.open || u.recent)) score = 1;
        if (u.open && !d.open) score *= list.length ? 0.8 : 0;
        return { id: d.id, score, day: d.day || '' };
      }).filter((x) => x.score > 0);
      const plain = !list.length;
      scored.sort((a, b) => (plain ? 0 : b.score - a.score) || (a.day < b.day ? 1 : a.day > b.day ? -1 : 0) || (a.id < b.id ? -1 : 1));
      const top = scored.length && !plain ? scored[0].score : 0;
      return { ...u, plain, hits: scored.filter((x) => plain || x.score >= top * 0.18).slice(0, limit), words: u.words, groups: u.words.map((word, i) => ({ word, terms: list[i] })), all: [...new Set(list.flatMap((e) => [...e.keys()]))] };
    }
    return { find };
  }
  /* ---- The answer, made on this device. ----
     "now" is the complete current text of a topic. It is written when something new comes in, so asking needs no AI. */
  const HISTORY_ASK = /\b(history|historical|before (?:that|this|it)|previous(?:ly)?|earlier|timeline|in the past|past|old(?:er)?|story|from the (?:beginning|start)|since (?:when|the start)|what happened|pehle|pehele|pahle|pahele|purana|purani)\b/i;
  const MONTH_WORDS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  function nowOf(topic) {
    const e = latest(topic);
    if (!e) return null;
    if (e.now) return { text: e.now, entry: e, before: null };
    const prev = older(topic).find((x) => x.now && compareNewest(e, x) <= 0);
    return { text: e.summary, entry: e, before: prev ? { text: prev.now, entry: prev } : null };
  }
  // The times of the question: a year, a month, or both.
  function askedTime(q) {
    const low = String(q).toLowerCase(); const year = (low.match(/\b(20\d\d)\b/) || [])[1] || '';
    let month = 0;
    MONTH_WORDS.forEach((m, i) => { if (new RegExp(`\\b${m}\\b|\\b${m.slice(0, 3)}\\b`).test(low) && !(m === 'may' && !/\b(in|of|since|until|by|last|this|\d{1,2}) may\b|\bmay (20\d\d|\d{1,2})\b/.test(low))) month = i + 1; });
    return year || month ? { year, month: month ? String(month).padStart(2, '0') : '' } : null;
  }
  const inTime = (day, t) => Boolean(day) && (!t.year || day.startsWith(t.year)) && (!t.month || day.slice(5, 7) === t.month);

  // The lines of a long original text that hold the asked words, with the day they belong to.
  function bestLines(text, groups, need, max = 3) {
    const lines = String(text).split('\n'); const found = []; let day = '';
    lines.forEach((raw, i) => {
      const line = raw.trim();
      if (/^\d{1,2} [A-Z][a-z]+ 20\d\d$/.test(line)) { day = line; return; }
      if (line.length < 4) return;
      const w = new Set(terms(line.slice(0, 1500)));
      let n = 0; groups.forEach((g) => { let b = 0; g.forEach((k, t) => { if (k > b && w.has(t)) b = k; }); n += b; });
      if (n >= need) found.push({ n: n - Math.min(line.length, 900) / 6000 + (/\d/.test(line) ? 0.05 : 0) - (/^\d\d:\d\d |^\[/.test(line) ? 0 : 0.2) - (/https?:/.test(line) ? 0.2 : 0) - (/\?/.test(line) ? 0.3 : 0), i, day, line: line.length > 420 ? `${line.slice(0, 420)}...` : line });
    });
    return found.sort((a, b) => b.n - a.n || b.i - a.i).slice(0, max).sort((a, b) => a.i - b.i);
  }

  /* found = result of finder.find(q). textOf(entry) = full original text or ''.
     Result: the topic, its current text, an older note or original lines if they fit the question better, and the history if it was asked for. */
  function answer(q, found, topicOf, textOf = () => '') {
    const time = askedTime(q); const wantsHistory = HISTORY_ASK.test(q);
    if (!found.hits.length) return { kind: 'none', wantsHistory };
    if (found.plain) return { kind: 'list', ids: found.hits.map((h) => h.id), wantsHistory };
    const topic = topicOf(found.hits[0].id); const now = nowOf(topic);
    const all = ranked(topic); const notes = all.filter((e) => !e.minor || e === now.entry);
    const timeWord = (w) => /^20\d\d$/.test(w) || MONTH_WORDS.some((m) => w === m || w === stem(m) || w === m.slice(0, 3));
    const askWord = new Set(['much', 'many', 'long', 'date', 'day', 'number', 'name', 'first', 'exact', 'exactly', 'total', 'old', 'older', 'history', 'before', 'previou', 'previous', 'earlier', 'past', 'story', 'happen', 'timeline', 'pehle', 'pahle', 'after', 'then', 'they', 'he', 'she', 'him', 'her', 'us', 'just', 'still', 'also', 'only', 'thi', 'that', 'use', 'used', 'using', 'make', 'made']);
    const title = new Set(terms(topic.title));
    const groups = found.groups.filter((g) => !timeWord(g.word) && !askWord.has(g.word));
    const extra = groups.filter((g) => ![...g.terms].some(([t, k]) => k >= 0.75 && title.has(t)));
    const score = (text) => { const w = new Set(terms(text)); return extra.reduce((n, g) => { let b = 0; g.terms.forEach((k, t) => { if (k > b && w.has(t)) b = k; }); return n + b; }, 0); };
    const number = /\b(how (?:much|many)|price|cost|amount|total|number|limit|bill|kitna|kitne|kitni)\b/i.test(q); const oldest = /\b(first|oldest|original|pehla|pahla)\b/i.test(q);
    const hasNumber = (text) => /\d/.test(String(text).replace(/\b\d{1,2} (?:to \d{1,2} )?[A-Z][a-z]+(?: 20\d\d)?|\b[A-Z][a-z]+ 20\d\d|\b20\d\d\b/g, ''));
    const rate = (e) => score(say(e)) + (number && hasNumber(e.summary) ? 0.3 : 0);
    const byTime = (x, y) => (oldest ? -1 : 1) * compareNewest(x, y);
    const say = (e) => `${e.summary} ${(e.decisions || []).join(' ')} ${(e.actions || []).map((a) => a.text).join(' ')}`;
    const nowText = `${now.text} ${now.entry.summary} ${(now.entry.decisions || []).join(' ')} ${(now.entry.actions || []).map((a) => a.text).join(' ')}`;
    const nowScore = score(nowText);
    let detail = null; let lines = null;
    if (!wantsHistory) {
      if (time) {
        const list = notes.filter((e) => inTime(e.eventDate, time)).map((e) => [rate(e), e]).sort((a, b) => b[0] - a[0] || byTime(a[1], b[1]));
        const said = time.year && nowText.includes(time.year) && nowScore >= (list.length ? list[0][0] : 0);
        if (list.length && !(list[0][1] === now.entry && !now.entry.now) && !said) detail = list.slice(0, list.length > 1 && list[1][0] >= list[0][0] && list[0][0] ? 2 : 1).map(([, e]) => e);
      } else if (extra.length) {
        const best = notes.filter((e) => e !== now.entry || now.entry.now).map((e) => [rate(e), e]).sort((a, b) => b[0] - a[0] || byTime(a[1], b[1]))[0];
        if (best && best[0] > nowScore + (number && hasNumber(nowText) ? 0.5 : 0.2)) detail = [best[1]];
      }
      const top = Math.max(nowScore, detail ? score(say(detail[0])) : 0);
      if (extra.length && top < extra.length * 0.7 && !(time && detail)) {
        const hits = [];
        all.forEach((e) => { const x = textOf(e); if (x) bestLines(x.slice(0, 400000), extra.map((g) => g.terms), Math.max(top + (top ? 0.6 : 0.2), 0.7)).forEach((l) => hits.push({ ...l, entry: e })); });
        if (hits.length) { const most = Math.max(...hits.map((h) => h.n)); lines = hits.filter((h) => h.n > most - 0.25).sort((a, b) => compareNewest(a.entry, b.entry) || b.i - a.i).slice(0, 3); }
      }
    }
    const reached = Math.max(nowScore, detail ? score(say(detail[0])) : 0, lines ? Math.max(...lines.map((l) => l.n)) : 0);
    // Only a weak match somewhere in a long text: better to say that nothing was found.
    if (extra.length && extra.length === groups.length && !nowScore && !detail && reached < Math.max(0.95, extra.length * 0.5)) return { kind: 'none', wantsHistory, ids: found.hits.slice(0, 3).map((h) => h.id) };
    return {
      kind: 'topic', id: topic.id, topic, now, detail, lines, wantsHistory, history: notes.filter((e) => e !== now.entry || (now.entry.now && now.entry.now !== now.entry.summary)),
      others: found.hits.slice(1).filter((h) => h.score >= found.hits[0].score * 0.35).map((h) => h.id).slice(0, 4),
      sure: !extra.length || reached >= extra.length * 0.6, marks: [...new Set(groups.flatMap((g) => [...g.terms].filter(([, k]) => k >= 0.7).map(([t]) => t)))]
    };
  }
  // The text without layout, for reading aloud.
  function spoken(text) { return String(text).replace(/https?:\/\/\S+/g, 'a link').replace(/\bAED\s*([\d,.]+)/g, '$1 dirhams').replace(/\s*[•|]\s*/g, ', ').replace(/\s+/g, ' ').trim(); }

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

  // ---- Free AI limits. Google counts per model, and the day starts again at midnight in California. ----
  function nextReset(now = Date.now()) {
    const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/Los_Angeles', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }).formatToParts(new Date(now)).map((x) => [x.type, Number(x.value)]));
    return now + (86400 - (parts.hour * 3600 + parts.minute * 60 + parts.second)) * 1000 + 60000;
  }
  // Reads Google's "too many requests" answer: is it for today, or only for a short moment?
  function quotaRest(body, now = Date.now(), times = 0) {
    let err = null;
    try { err = JSON.parse(body).error; } catch { /* no details */ }
    const details = Array.isArray(err && err.details) ? err.details : [];
    const hit = details.flatMap((d) => d.violations || []);
    if (hit.some((v) => /PerDay/i.test(v.quotaId || '') || String(v.quotaValue) === '0') || /per day|daily limit/i.test((err && err.message) || '')) return { until: nextReset(now), daily: true };
    const sec = parseFloat(details.map((d) => d.retryDelay).find(Boolean));
    return { until: now + (sec > 0 ? Math.min(sec + 1, 3600) : Math.min(60 * 2 ** times, 3600)) * 1000, daily: false };
  }

  // ---- People. "Mr. Sam", "Sam" and "Saam Al X" are one person; two people with the same first name are not. ----
  const nameWords = (s) => normTitle(s).split(' ').filter((w) => w && !/^(mr|mrs|ms|miss|dr|eng|engr|sir|madam|adv|prof|sheikh)$/.test(w)).map((w) => w.replace(/(.)\1+/g, '$1'));
  function peopleGroups(names) {
    const count = new Map();
    names.forEach((n) => { const k = String(n || '').trim(); if (k) count.set(k, (count.get(k) || 0) + 1); });
    const list = [...count].map(([name, n]) => ({ name, n, words: nameWords(name) })).filter((x) => x.words.length).sort((a, b) => b.words.length - a.words.length || b.n - a.n || (a.name < b.name ? -1 : 1));
    const groups = [];
    list.forEach((x) => {
      const fits = groups.filter((g) => x.words[0] === g.words[0] && x.words.every((w) => g.words.includes(w)));
      const same = fits.find((g) => g.words.length === x.words.length) || (fits.length === 1 ? fits[0] : null);
      if (same) { same.all.push(x); same.n += x.n; } else groups.push({ words: x.words, all: [x], n: x.n });
    });
    return groups.map((g) => ({ name: [...g.all].sort((a, b) => b.n - a.n || a.name.length - b.name.length)[0].name, names: g.all.map((x) => x.name), n: g.n })).sort((a, b) => b.n - a.n || (a.name < b.name ? -1 : 1));
  }
  // Do two categories mean the same? They share a real word in the name, or most of the words that belong there.
  const CAT_STOP = new Set(['and', 'the', 'notes', 'general', 'other', 'others', 'office', 'personal', 'work', 'things']);
  function sameCategory(a, b) {
    if (a.id === b.id || normTitle(a.name) === normTitle(b.name)) return true;
    const words = (c) => normTitle(c.name).split(' ').filter((w) => w.length > 3 && !CAT_STOP.has(w)).map((w) => w.replace(/s$/, ''));
    const wb = words(b);
    if (words(a).some((w) => wb.includes(w))) return true;
    const keys = (c) => [...new Set(String(c.keywords || '').split(',').map(normTitle).filter(Boolean))];
    const ka = keys(a); const kb = keys(b); const both = ka.filter((k) => kb.includes(k)).length;
    return both >= 3 && both >= Math.min(ka.length, kb.length) * 0.5;
  }

  // Is something still to be done or answered in this topic?
  function isOpen(topic) {
    const e = latest(topic);
    if (!e) return false;
    const rank = statusRank(e.status);
    return rank < 5 && ((e.actions || []).some((a) => !a.done) || (rank >= 1 && rank <= 3));
  }

  // ---- WhatsApp chats ("Export chat"), from Android and iPhone ----
  const STAMP = '(\\d{1,4})[/.-](\\d{1,2})[/.-](\\d{1,4}),?\\s+(\\d{1,2})[:.](\\d{2})(?:[:.]\\d{2})?\\s*([ap]\\.?\\s?m\\.?)?';
  const ANDROID = new RegExp(`^${STAMP}\\s+[-\u2013]\\s+(.*)$`, 'i');
  const IPHONE = new RegExp(`^\\[${STAMP}\\]\\s*(.*)$`, 'i');
  function parseChat(text) {
    const raw = [];
    String(text).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '').replace(/[\u202f\u00a0]/g, ' ').split(/\r?\n/).forEach((l) => {
      const m = l.match(ANDROID) || l.match(IPHONE);
      if (m) raw.push({ d: [m[1], m[2], m[3]], h: Number(m[4]), min: m[5], ap: (m[6] || '').toLowerCase(), rest: m[7] });
      else if (raw.length) raw[raw.length - 1].rest += `\n${l}`;
    });
    if (!raw.length) return [];
    // 03/04 can be 3 April or 4 March. The whole chat shows which one it is.
    const num = raw.map((r) => r.d.map(Number));
    const make = (order) => num.map((d) => { const [y, m, dd] = order === 'ymd' ? d : order === 'dmy' ? [d[2], d[1], d[0]] : [d[2], d[0], d[1]]; return `${y < 100 ? 2000 + y : y}-${String(m).padStart(2, '0')}-${String(dd).padStart(2, '0')}`; });
    const back = (days) => days.reduce((n, d, i) => n + (i && d < days[i - 1] ? 1 : 0) + (validDay(d) ? 0 : 1000), 0);
    const today = localDay();
    const late = (days) => days.filter((d) => d > today).length;
    let days;
    if (raw[0].d[0].length === 4) days = make('ymd');
    else {
      // Best proof: the date inside a WhatsApp file name. Then the order of the messages. Then the shorter time span, because days change faster than months.
      const names = raw.map((r) => (/WA\d{4}|\d{4}-\d{2}-\d{2}/.test(r.rest.split('\n')[0]) ? dateFromFileName(r.rest.split('\n')[0]) : null));
      const wrong = (list) => list.reduce((n, d, i) => n + (names[i] && Math.abs(Date.parse(names[i]) - Date.parse(d)) > 2 * 864e5 ? 1 : 0), 0);
      const span = (list) => Date.parse(list[list.length - 1]) - Date.parse(list[0]) || 0;
      const a = make('dmy'); const b = make('mdy');
      const better = [[wrong(b), wrong(a)], [back(b) + late(b), back(a) + late(a)], [span(b), span(a)]].find(([x, y]) => x !== y);
      days = better && better[0] < better[1] ? b : a;
    }
    const out = [];
    raw.forEach((r, i) => {
      const s = r.rest.match(/^([^:\n]{1,80}?):\s?([\s\S]*)$/);
      if (!s || !validDay(days[i])) return; // notices such as "X joined"
      let h = r.h; if (/^p/.test(r.ap) && h < 12) h += 12; if (/^a/.test(r.ap) && h === 12) h = 0;
      let body = s[2].trim(); let file = null;
      const at = body.match(/^<(?:attached|attachment):\s*([^>]+)>/i) || body.match(/^([^\n<>]+\.[a-z0-9]{2,5}) \([^)\n]*\)(?=\n|$)/i) || body.match(/<attached:\s*([^>]+)>/i);
      if (at) { file = at[1].trim(); body = body.replace(at[0], '').trim(); }
      if (/^(this message was deleted|you deleted this message|null)\.?$/i.test(body) && !file) return;
      body = body.replace(/^<?(media|image|video|audio|document|sticker|gif)( file)? omitted>?$/i, '[a picture or file that is not in this export]').replace(/\s*<This message was edited>$/i, '');
      if (!body && !file) return;
      out.push({ day: days[i], time: `${String(h).padStart(2, '0')}:${r.min}`, from: s[1].trim(), text: body, file });
    });
    return out;
  }
  const stampOf = (m) => `${m.day} ${m.time}`;
  // Only what came after the last import. `mark` = { at, n }: the last minute, and how many messages of that minute are known.
  function newMessages(list, mark) {
    if (!mark || !mark.at) return list;
    let same = 0;
    return list.filter((m) => { const s = stampOf(m); if (s === mark.at) { same += 1; return same > (mark.n || 0); } return s > mark.at; });
  }
  function chatMark(list) {
    if (!list.length) return null;
    const at = list.reduce((x, m) => (stampOf(m) > x ? stampOf(m) : x), '');
    return { at, n: list.filter((m) => stampOf(m) === at).length };
  }
  // Pieces that are big enough to understand the talk and small enough for one request. Cuts at a pause if possible.
  function chatPieces(list, { chars = 24000, files = 12, bytes = 11e6, sizeOf = () => 0 } = {}) {
    const out = []; let cur = []; let c = 0; let f = 0; let b = 0;
    const cut = () => { if (cur.length) out.push(cur); cur = []; c = 0; f = 0; b = 0; };
    list.forEach((m) => {
      const size = m.file ? sizeOf(m.file) : 0; const len = m.text.length + 40;
      const full = c + len > chars || (size && (f + 1 > files || b + size > bytes));
      const pause = c > chars * 0.75 && cur.length && cur[cur.length - 1].day !== m.day;
      if (cur.length && (full || pause)) cut();
      cur.push(m); c += len; if (size) { f += 1; b += size; }
    });
    cut();
    return out;
  }

  return {
    nextReset, quotaRest, peopleGroups, sameCategory, isOpen, parseChat, newMessages, chatMark, chatPieces,
    CUT_MARK, toNumber, isTotalRow, sheetRows, calculate, searchWords, countHits, passages, finderDoc, makeFinder, nowOf, askedTime, bestLines, answer, spoken, terms,
    uid, clock, localDay, validDay, dateFromFileName, resolveDate, statusRank, compareNewest, ranked, latest, older, alive,
    normTitle, stable, pickNewer, metaOf, mergeTopic, diffTopic, convertOldTopic, rescueSamples, toTopicList
  };
});
