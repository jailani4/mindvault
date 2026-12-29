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
     4 the date in the file name, 5 a guess (you are asked to check),
     6 unknown (you are asked, and it never replaces dated news). A future date is never "when it was said". */
  function resolveDate(o) {
    const today = o.today || localDay();
    const ok = (d) => validDay(d) && d <= today;
    const time = TIME.test(o.aiTime || '') ? o.aiTime : null;
    if (ok(o.manualDate)) return { eventDate: o.manualDate, eventTime: null, dateSource: 'you', needsCheck: false };
    const captured = localDay(o.capturedAt) || today;
    if (o.when === 'today') return { eventDate: captured, eventTime: null, dateSource: 'you', needsCheck: false };
    if (o.aiConfidence === 'exact' && ok(o.aiDate)) return { eventDate: o.aiDate, eventTime: time, dateSource: 'content', needsCheck: false };
    if (o.live) return { eventDate: captured, eventTime: null, dateSource: 'recorded', needsCheck: false };
    if (ok(o.fileNameDate)) return { eventDate: o.fileNameDate, eventTime: null, dateSource: 'file', needsCheck: false };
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

  return {
    uid, clock, localDay, validDay, dateFromFileName, resolveDate, statusRank, compareNewest, ranked, latest, older, alive,
    normTitle, stable, pickNewer, metaOf, mergeTopic, diffTopic, convertOldTopic, rescueSamples, toTopicList
  };
});
