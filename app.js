/* MindVault V1 — Always-Current Voice, Meeting & Screenshot Memory PWA */
(() => {
  'use strict';

  const STORAGE_KEY = 'mindvault_state_v1';
  const AUDIO_DB_NAME = 'mindvault_audio_v1';
  const AUDIO_STORE = 'clips';

  // Clean generic starter categories (safe for public GitHub Pages hosting).
  // Rename, add, or import your own private category preset anytime in Settings.
  const DEFAULT_CATEGORIES = {
    office: [
      { id: 'it', name: 'IT & Systems', keywords: 'firewall, wi-fi, wifi, server, backup, nas, m365, microsoft 365, azure, phone, recording, cctv, inventory, laptop, email, mailbox, network' },
      { id: 'tools', name: 'Apps & Tools', keywords: 'crm, campaigns, sign, forms, kyc, implementation, automation, software, workflow' },
      { id: 'website', name: 'Website & Brand', keywords: 'website, domain, hosting, logo, letterhead, email signature, signature, newsletter, marketing, branding' },
      { id: 'legal', name: 'Legal & Cases', keywords: 'arbitration, submission, exhibit, bundle, authority, case, retainer, legal, agreement, contract, court' },
      { id: 'staff', name: 'Staff & Admin', keywords: 'attendance, daily report, leave, holiday, extension, user list, staff, general task, hr' },
      { id: 'vendors', name: 'Vendors & Management', keywords: 'quotation, invoice, renewal, licence, license, management, budget, approval, vendor' }
    ],
    personal: [
      { id: 'main', name: 'Personal', keywords: 'job, cv, certification, certificate, id, car, home task, software, gmail, folder' },
      { id: 'family', name: 'Family', keywords: 'family, home, school, studies, documents, errands, plants, travel' },
      { id: 'finance', name: 'Finance', keywords: 'finance, bank, statement, rent, account, tracker, salary, expense, bill' },
      { id: 'ideas', name: 'Ideas & Notes', keywords: 'idea, note, app, mindvault, learning, research, video, youtube' }
    ]
  };

  function todayISO() {
    const d = new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function createSeedTopics() {
    return [
      {
        id: 'sample-renewal',
        space: 'office',
        categoryId: 'it',
        title: 'Firewall Renewal',
        version: 2,
        eventDate: '2026-12-24',
        capturedAt: '2026-12-24T10:15:00Z',
        source: 'Voice Note',
        status: 'Approved',
        isSample: true,
        summary: 'Sample: Renewal approved with Vendor B at 10,500/year (final). Pending invoice and licence key activation before expiry.',
        decisions: ['Selected Vendor B over Vendor A due to faster support SLA'],
        actions: [
          { text: 'Send signed PO to Vendor B', done: false },
          { text: 'Update licence expiry reminder', done: false }
        ],
        history: [
          {
            version: 1,
            eventDate: '2026-12-10',
            capturedAt: '2026-12-10T09:00:00Z',
            source: 'Outlook Email',
            status: 'Quote',
            summary: 'Sample: Initial renewal quote received from Vendor A at 12,000/year. Management asked for one comparison quote.'
          }
        ]
      },
      {
        id: 'sample-crm',
        space: 'office',
        categoryId: 'tools',
        title: 'CRM & Campaigns Rollout',
        version: 1,
        eventDate: '2026-12-20',
        capturedAt: '2026-12-20T14:30:00Z',
        source: 'Meeting',
        status: 'In Progress',
        isSample: true,
        summary: 'Sample: Email list cleanup finished for client updates. Next step is final sign-off on the digital form template.',
        decisions: ['Send first campaign test batch internally before client release'],
        actions: [
          { text: 'Test mobile form link', done: true },
          { text: 'Share preview with team lead', done: false }
        ],
        history: []
      },
      {
        id: 'sample-study',
        space: 'personal',
        categoryId: 'main',
        title: 'Cloud Certification Plan',
        version: 1,
        eventDate: '2026-12-22',
        capturedAt: '2026-12-22T19:00:00Z',
        source: 'Voice Note',
        status: 'Active',
        isSample: true,
        summary: 'Sample: Focusing 45 minutes daily on networking and identity labs before booking the exam.',
        decisions: [],
        actions: [
          { text: 'Complete networking lab review', done: false }
        ],
        history: []
      }
    ];
  }

  function defaultState() {
    return {
      settings: {
        geminiApiKey: '',
        geminiModel: 'gemini-helium',
        language: 'English (auto-detect mixed)',
        theme: 'light',
        lock: {
          enabled: false,
          salt: '',
          hash: '',
          bioCredId: '',
          autoLock: true
        }
      },
      categories: JSON.parse(JSON.stringify(DEFAULT_CATEGORIES)),
      topics: createSeedTopics()
    };
  }

  function loadState() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return defaultState();
      const parsed = JSON.parse(raw);
      const def = defaultState();
      return {
        settings: {
          ...def.settings,
          ...(parsed.settings || {}),
          lock: { ...def.settings.lock, ...((parsed.settings && parsed.settings.lock) || {}) }
        },
        categories: parsed.categories && parsed.categories.office && parsed.categories.personal
          ? parsed.categories
          : JSON.parse(JSON.stringify(DEFAULT_CATEGORIES)),
        topics: Array.isArray(parsed.topics) ? parsed.topics : createSeedTopics()
      };
    } catch {
      return defaultState();
    }
  }

  let state = loadState();
  let ui = {
    space: 'office',
    categoryId: 'all',
    filter: '',
    mode: 'thought',
    openHistories: {},
    recording: false,
    mediaRecorder: null,
    chunks: [],
    recordStart: 0,
    timerId: null
  };

  function saveState() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      showBanner('Browser storage is full. Please export a JSON backup in Settings.', 'warn');
    }
  }

  // IndexedDB Audio Clip Storage
  function openAudioDB() {
    return new Promise((resolve, reject) => {
      if (!window.indexedDB) return resolve(null);
      const req = indexedDB.open(AUDIO_DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(AUDIO_STORE)) {
          db.createObjectStore(AUDIO_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function saveAudioClip(id, blob) {
    try {
      const db = await openAudioDB();
      if (!db) return;
      await new Promise((resolve, reject) => {
        const tx = db.transaction(AUDIO_STORE, 'readwrite');
        tx.objectStore(AUDIO_STORE).put(blob, id);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch { /* Non-fatal if IndexedDB unavailable */ }
  }

  async function getAudioClipUrl(id) {
    try {
      const db = await openAudioDB();
      if (!db) return null;
      const blob = await new Promise((resolve) => {
        const tx = db.transaction(AUDIO_STORE, 'readonly');
        const req = tx.objectStore(AUDIO_STORE).get(id);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => resolve(null);
      });
      return blob ? URL.createObjectURL(blob) : null;
    } catch {
      return null;
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function uid(prefix = 't') {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function formatDate(iso) {
    if (!iso) return 'Unknown date';
    const d = new Date(iso + (iso.length === 10 ? 'T12:00:00' : ''));
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function showBanner(text, type = 'info') {
    const el = document.getElementById('status-banner');
    const txt = document.getElementById('status-banner-text');
    el.className = `banner ${type}`;
    txt.textContent = text;
    el.classList.remove('hidden');
  }

  function hideBanner() {
    document.getElementById('status-banner').classList.add('hidden');
  }

  function applyTheme() {
    const dark = state.settings.theme === 'dark';
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    document.getElementById('theme-icon').textContent = dark ? '☀' : '☾';
  }

  function updateStatusBadge() {
    const hasKey = Boolean(state.settings.geminiApiKey && state.settings.geminiApiKey.trim());
    const dot = document.getElementById('ai-status-dot');
    const txt = document.getElementById('ai-status-text');
    if (hasKey) {
      dot.classList.add('connected');
      txt.textContent = `AI Ready • ${state.settings.geminiModel}`;
    } else {
      dot.classList.remove('connected');
      txt.textContent = 'Local Mode (Add free Gemini key in Settings)';
    }
  }

  function getCategoryName(space, categoryId) {
    if (space === 'to_sort') return 'To Sort';
    const list = state.categories[space] || [];
    const found = list.find((c) => c.id === categoryId);
    return found ? found.name : 'General';
  }

  // Render entire workspace
  function render() {
    applyTheme();
    updateStatusBadge();

    // Update space counts
    ['office', 'personal', 'to_sort'].forEach((sp) => {
      const count = state.topics.filter((t) => t.space === sp).length;
      document.getElementById(`count-${sp}`).textContent = count;
    });

    // Update space buttons
    document.querySelectorAll('.space-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.space === ui.space);
    });

    // Categories sidebar
    const catPanel = document.getElementById('categories-panel');
    const catList = document.getElementById('cat-list');
    if (ui.space === 'to_sort') {
      catPanel.classList.add('hidden');
    } else {
      catPanel.classList.remove('hidden');
      document.getElementById('cat-panel-label').textContent =
        ui.space === 'office' ? 'Office Categories' : 'Personal Categories';
      const cats = state.categories[ui.space] || [];
      const spaceTopics = state.topics.filter((t) => t.space === ui.space);
      catList.innerHTML = [
        `<button class="cat-item ${ui.categoryId === 'all' ? 'active' : ''}" data-cat="all">
          <span>All</span><span class="cat-count">${spaceTopics.length}</span>
        </button>`,
        ...cats.map((c) => {
          const cnt = spaceTopics.filter((t) => t.categoryId === c.id).length;
          return `<button class="cat-item ${ui.categoryId === c.id ? 'active' : ''}" data-cat="${escapeHtml(c.id)}">
            <span>${escapeHtml(c.name)}</span><span class="cat-count">${cnt}</span>
          </button>`;
        })
      ].join('');
    }

    // Brief title
    const spaceLabel = ui.space === 'office' ? 'Office' : ui.space === 'personal' ? 'Personal' : 'To Sort';
    const catLabel = ui.space === 'to_sort'
      ? 'Inbox'
      : (ui.categoryId === 'all' ? 'All Topics' : getCategoryName(ui.space, ui.categoryId));
    document.getElementById('brief-title').textContent = `${spaceLabel} • ${catLabel}`;

    // Filter topics
    const q = ui.filter.trim().toLowerCase();
    const visible = state.topics
      .filter((t) => t.space === ui.space)
      .filter((t) => ui.space === 'to_sort' || ui.categoryId === 'all' || t.categoryId === ui.categoryId)
      .filter((t) => {
        if (!q) return true;
        const blob = [
          t.title, t.summary, t.status, t.source,
          ...(t.decisions || []),
          ...(t.actions || []).map((a) => a.text)
        ].join(' ').toLowerCase();
        return blob.includes(q);
      })
      .sort((a, b) => String(b.eventDate || '').localeCompare(String(a.eventDate || '')));

    const listEl = document.getElementById('cards-list');
    if (!visible.length) {
      listEl.innerHTML = `
        <div class="empty-state">
          <h3>No active items here yet</h3>
          <p>Tap Record, Paste Text, or Upload a screenshot / audio file to add something. MindVault will summarize it and keep the latest version up front.</p>
        </div>
      `;
      return;
    }

    const moveOptions = buildMoveOptions();

    listEl.innerHTML = visible.map((t) => {
      const showHist = Boolean(ui.openHistories[t.id]);
      const hist = Array.isArray(t.history) ? t.history : [];
      const catBadge = ui.space !== 'to_sort' ? `<span>• ${escapeHtml(getCategoryName(t.space, t.categoryId))}</span>` : '';
      return `
        <article class="topic-card" data-id="${escapeHtml(t.id)}">
          <div class="card-top">
            <div>
              <h3 class="card-title">${escapeHtml(t.title)}</h3>
              <div class="card-meta">
                <span>${escapeHtml(formatDate(t.eventDate))}</span>
                <span>• ${escapeHtml(t.source || 'Note')}</span>
                ${catBadge}
              </div>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;justify-content:flex-end;">
              ${t.isSample ? '<span class="badge badge-sample">Sample</span>' : ''}
              ${t.status ? `<span class="badge badge-status">${escapeHtml(t.status)}</span>` : ''}
              <span class="badge badge-current">v${t.version || 1} Current</span>
            </div>
          </div>

          <p class="card-summary">${escapeHtml(t.summary)}</p>

          ${t.audioClipId ? `<div id="audio-slot-${escapeHtml(t.id)}"><button class="ghost-btn" data-play-audio="${escapeHtml(t.audioClipId)}" data-slot="${escapeHtml(t.id)}">▶ Play original recording</button></div>` : ''}

          ${t.decisions && t.decisions.length ? `
            <div class="decisions-list">
              <div class="sub-heading">Key Decisions</div>
              ${t.decisions.map((d) => `<div class="decision-item">${escapeHtml(d)}</div>`).join('')}
            </div>
          ` : ''}

          ${t.actions && t.actions.length ? `
            <div class="actions-list">
              <div class="sub-heading">Action Items</div>
              ${t.actions.map((a, idx) => `
                <label class="action-row ${a.done ? 'done' : ''}">
                  <input type="checkbox" ${a.done ? 'checked' : ''} data-toggle-action="${escapeHtml(t.id)}" data-idx="${idx}" />
                  <span>${escapeHtml(a.text)}</span>
                </label>
              `).join('')}
            </div>
          ` : ''}

          <div class="card-footer">
            <div class="card-actions">
              ${hist.length
                ? `<button class="text-link" data-toggle-history="${escapeHtml(t.id)}">${showHist ? 'Hide' : 'View'} History (${hist.length} older)</button>`
                : `<span style="color:var(--ink-faint);">No older versions yet</span>`}
            </div>
            <div class="card-actions">
              <select class="move-select" data-move-topic="${escapeHtml(t.id)}" aria-label="Move topic">
                <option value="">Move to...</option>
                ${moveOptions}
              </select>
              <button class="ghost-btn" data-copy-topic="${escapeHtml(t.id)}">Copy</button>
              <button class="ghost-btn danger" data-delete-topic="${escapeHtml(t.id)}">Delete</button>
            </div>
          </div>

          ${showHist && hist.length ? `
            <div class="history-drawer">
              <div class="sub-heading">Older Versions (Newest First — Not Current)</div>
              ${hist.map((h, hIdx) => `
                <div class="history-entry">
                  <div class="history-head">
                    <span><strong>v${h.version}</strong> • ${escapeHtml(formatDate(h.eventDate))} • ${escapeHtml(h.source || 'Note')} ${h.status ? `(${escapeHtml(h.status)})` : ''}</span>
                    <button class="text-link" data-promote="${escapeHtml(t.id)}" data-hidx="${hIdx}">Make Current</button>
                  </div>
                  <p class="history-text">${escapeHtml(h.summary)}</p>
                </div>
              `).join('')}
            </div>
          ` : ''}
        </article>
      `;
    }).join('');
  }

  function buildMoveOptions() {
    const opts = [];
    (state.categories.office || []).forEach((c) => {
      opts.push(`<option value="office|${escapeHtml(c.id)}">Office: ${escapeHtml(c.name)}</option>`);
    });
    (state.categories.personal || []).forEach((c) => {
      opts.push(`<option value="personal|${escapeHtml(c.id)}">Personal: ${escapeHtml(c.name)}</option>`);
    });
    opts.push(`<option value="to_sort|">To Sort (Inbox)</option>`);
    return opts.join('');
  }

  // ---- Smart Chronological Merge (Core Feature!) ----
  function applyAIItem(item, audioClipId = null) {
    // Normalize space/category
    const validSpace = ['office', 'personal', 'to_sort'].includes(item.space) ? item.space : 'to_sort';
    let validCatId = item.categoryId || '';
    if (validSpace !== 'to_sort') {
      const list = state.categories[validSpace] || [];
      if (!list.find((c) => c.id === validCatId)) {
        validCatId = list[0] ? list[0].id : '';
      }
    }

    const incomingDate = /^\d{4}-\d{2}-\d{2}$/.test(item.eventDate || '') ? item.eventDate : todayISO();
    const existing = item.existingTopicId
      ? state.topics.find((t) => t.id === item.existingTopicId)
      : null;

    if (!existing) {
      const created = {
        id: uid('topic'),
        space: validSpace,
        categoryId: validCatId,
        title: item.title || 'Untitled Note',
        version: 1,
        eventDate: incomingDate,
        capturedAt: new Date().toISOString(),
        source: item.source || 'Note',
        status: item.status || 'Active',
        summary: item.summary || '',
        decisions: Array.isArray(item.decisions) ? item.decisions.filter(Boolean) : [],
        actions: Array.isArray(item.actions)
          ? item.actions.filter(Boolean).map((a) => typeof a === 'string' ? { text: a, done: false } : a)
          : [],
        audioClipId: audioClipId || undefined,
        history: []
      };
      state.topics.unshift(created);
      return { action: 'created', topic: created };
    }

    // Decide whether incoming update is NEWER or OLDER than existing Current!
    const currentDate = existing.eventDate || '1970-01-01';
    let isOlder = false;
    if (item.relation === 'older_context') {
      isOlder = true;
    } else if (item.relation === 'newer_update') {
      isOlder = false;
    } else {
      isOlder = incomingDate < currentDate;
    }

    if (!Array.isArray(existing.history)) existing.history = [];

    if (isOlder) {
      // Keep Current untouched — tuck this older info into History safely!
      const olderEntry = {
        version: 0,
        eventDate: incomingDate,
        capturedAt: new Date().toISOString(),
        source: item.source || 'Note',
        status: item.status || 'Older',
        summary: item.summary || '',
        audioClipId: audioClipId || undefined
      };
      existing.history.push(olderEntry);
      renumberVersions(existing);
      return { action: 'archived_older', topic: existing, incomingDate };
    }

    // Incoming is NEWER — push old Current into History and promote incoming!
    existing.history.unshift({
      version: existing.version || 1,
      eventDate: existing.eventDate,
      capturedAt: existing.capturedAt,
      source: existing.source,
      status: existing.status,
      summary: existing.summary,
      audioClipId: existing.audioClipId
    });
    existing.eventDate = incomingDate;
    existing.capturedAt = new Date().toISOString();
    existing.source = item.source || existing.source;
    existing.status = item.status || existing.status;
    existing.summary = item.summary || existing.summary;
    if (item.title && item.title.length >= 3) existing.title = item.title;
    if (audioClipId) existing.audioClipId = audioClipId;
    if (Array.isArray(item.decisions) && item.decisions.length) {
      existing.decisions = [...new Set([...(existing.decisions || []), ...item.decisions])];
    }
    if (Array.isArray(item.actions) && item.actions.length) {
      const existingTexts = new Set((existing.actions || []).map((a) => a.text.toLowerCase()));
      item.actions.forEach((a) => {
        const txt = typeof a === 'string' ? a : a.text;
        if (txt && !existingTexts.has(txt.toLowerCase())) {
          existing.actions.push({ text: txt, done: false });
        }
      });
    }
    renumberVersions(existing);
    return { action: 'updated_current', topic: existing, incomingDate };
  }

  function renumberVersions(topic) {
    // Keep history sorted newest -> oldest by eventDate
    topic.history.sort((a, b) => String(b.eventDate || '').localeCompare(String(a.eventDate || '')));
    const total = topic.history.length + 1;
    topic.version = total;
    topic.history.forEach((h, i) => {
      h.version = total - 1 - i;
    });
  }

  // Build Gemini prompt with full existing category & topic context
  function buildOrganizerPrompt(sourceLabel, mode, manualDate) {
    const catCatalog = {
      office: state.categories.office.map((c) => ({ id: c.id, name: c.name, keywords: c.keywords })),
      personal: state.categories.personal.map((c) => ({ id: c.id, name: c.name, keywords: c.keywords }))
    };
    const existingTopics = state.topics.slice(0, 60).map((t) => ({
      id: t.id,
      space: t.space,
      categoryId: t.categoryId,
      title: t.title,
      currentEventDate: t.eventDate,
      currentStatus: t.status,
      currentSummary: t.summary
    }));

    return `You are MindVault, an intelligent personal & office memory organizer.
Today's date is ${todayISO()}.
Preferred language(s): ${state.settings.language}.
Capture mode: ${mode === 'meeting' ? 'Meeting (produce crisp summary, key decisions, and action items)' : 'Quick Thought / Note (SPLIT separate distinct thoughts into separate array items instead of merging them into one)'}.
Source label: ${sourceLabel}.
${manualDate ? `User explicitly set eventDate to: ${manualDate}.` : 'Extract the actual eventDate mentioned inside the content/screenshot/chat (YYYY-MM-DD). If no date is mentioned, use today.'}

ALLOWED CATEGORIES (DO NOT INVENT NEW CATEGORIES):
${JSON.stringify(catCatalog, null, 2)}
If genuinely ambiguous, use space: "to_sort" and categoryId: "".

EXISTING ACTIVE TOPICS (for smart context & version matching):
${JSON.stringify(existingTopics, null, 2)}

CRITICAL RULES FOR NEWEST VS OLDEST CONTEXT:
1. If the input clearly discusses the SAME subject/project as an existing topic above, set "existingTopicId" to that topic's id.
2. Compare the input's ACTUAL date AND status progression (Draft/Quote -> Requested -> Pending -> In Progress -> Approved/Final/Completed) against the existing topic:
   - If the input is OLDER than currentEventDate (for example, an old screenshot/chat uploaded later!), set "relation": "older_context".
   - If the input is NEWER or supersedes the current status/facts, set "relation": "newer_update".
   - Otherwise set "relation": "new_topic" and "existingTopicId": null.
3. For meetings, keep ONE cohesive item with summary, decisions, and action items. For quick voice dumps covering multiple unrelated subjects, split them into multiple items.

Return ONLY valid JSON matching this schema (no markdown fences):
{
  "items": [
    {
      "space": "office" | "personal" | "to_sort",
      "categoryId": "matching id from ALLOWED CATEGORIES or empty string",
      "existingTopicId": "id from EXISTING ACTIVE TOPICS or null",
      "relation": "new_topic" | "newer_update" | "older_context",
      "title": "Short clear topic title",
      "eventDate": "YYYY-MM-DD",
      "status": "e.g. Quote | Pending | In Progress | Approved | Final | Active | Note",
      "summary": "Clear, concise 1-3 sentence summary with exact numbers, names, and dates.",
      "decisions": ["Key decision if any"],
      "actions": ["Clear next action if any"]
    }
  ]
}`;
  }

  async function callGemini(parts, jsonMode = true) {
    const key = (state.settings.geminiApiKey || '').trim();
    if (!key) throw new Error('NO_KEY');
    const model = state.settings.geminiModel || 'gemini-helium';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(key)}`;
    const body = {
      contents: [{ parts }],
      generationConfig: jsonMode
        ? { temperature: 0.15, responseMimeType: 'application/json' }
        : { temperature: 0.2 }
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });
    if (!res.ok) {
      const errTxt = await res.text();
      throw new Error(`Gemini API ${res.status}: ${errTxt.slice(0, 220)}`);
    }
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('') || '';
    return text.trim();
  }

  function extractJson(raw) {
    const cleaned = raw.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    return JSON.parse(cleaned);
  }

  // Offline / No-API-Key fallback parser so the app is immediately testable!
  function localFallbackParse(text, sourceLabel, manualDate) {
    const clean = text.trim();
    const lower = clean.toLowerCase();

    // Try extracting a date like 2026-12-10 or Dec 10 / 10 Dec
    let eventDate = manualDate || todayISO();
    const isoMatch = clean.match(/\b(20\d{2}-\d{2}-\d{2})\b/);
    if (!manualDate && isoMatch) {
      eventDate = isoMatch[1];
    } else if (!manualDate) {
      const monthMap = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' };
      const m1 = clean.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\s+(\d{1,2})(?:,?\s*(20\d{2}))?\b/i);
      const m2 = clean.match(/\b(\d{1,2})\s+(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s+(20\d{2}))?\b/i);
      if (m1) {
        const y = m1[3] || new Date().getFullYear();
        eventDate = `${y}-${monthMap[m1[1].toLowerCase().slice(0, 3)]}-${String(m1[2]).padStart(2, '0')}`;
      } else if (m2) {
        const y = m2[3] || new Date().getFullYear();
        eventDate = `${y}-${monthMap[m2[2].toLowerCase().slice(0, 3)]}-${String(m2[1]).padStart(2, '0')}`;
      } else if (/\byesterday\b/i.test(clean)) {
        const d = new Date(); d.setDate(d.getDate() - 1);
        eventDate = d.toISOString().slice(0, 10);
      }
    }

    // Score categories by keyword match
    let bestSpace = 'to_sort';
    let bestCatId = '';
    let bestScore = 0;
    ['office', 'personal'].forEach((sp) => {
      (state.categories[sp] || []).forEach((c) => {
        const kws = (c.keywords || '').split(',').map((k) => k.trim().toLowerCase()).filter(Boolean);
        let score = 0;
        kws.forEach((kw) => { if (lower.includes(kw)) score += 2; });
        if (lower.includes(c.name.toLowerCase())) score += 2;
        if (score > bestScore) { bestScore = score; bestSpace = sp; bestCatId = c.id; }
      });
    });

    // Check if matches existing topic by meaningful word overlap
    let matchedTopic = null;
    let bestOverlap = 0;
    state.topics.forEach((t) => {
      const words = t.title.toLowerCase().split(/\W+/).filter((w) => w.length >= 4);
      const overlap = words.filter((w) => lower.includes(w)).length;
      if (overlap > bestOverlap) { bestOverlap = overlap; matchedTopic = t; }
    });

    const title = matchedTopic
      ? matchedTopic.title
      : clean.split(/[.!?\n]/)[0].slice(0, 56).trim() || 'Captured Note';

    const status = /approv|final|confirmed|signed/i.test(clean)
      ? 'Approved'
      : /quote|draft/i.test(clean)
        ? 'Quote'
        : /pending|waiting/i.test(clean)
          ? 'Pending'
          : 'Active';

    const relation = matchedTopic
      ? (eventDate < (matchedTopic.eventDate || '1970-01-01') ? 'older_context' : 'newer_update')
      : 'new_topic';

    return {
      items: [{
        space: matchedTopic ? matchedTopic.space : bestSpace,
        categoryId: matchedTopic ? matchedTopic.categoryId : bestCatId,
        existingTopicId: matchedTopic ? matchedTopic.id : null,
        relation,
        title,
        eventDate,
        status,
        summary: clean.slice(0, 420),
        decisions: [],
        actions: []
      }]
    };
  }

  function summarizeOutcomes(outcomes) {
    if (!outcomes.length) return 'Done — nothing new to add.';
    const parts = outcomes.map((o) => {
      if (o.action === 'archived_older') {
        return `Recognized older info (${formatDate(o.incomingDate)}) for "${o.topic.title}" → tucked safely into History so your current v${o.topic.version} stays accurate.`;
      }
      if (o.action === 'updated_current') {
        return `Updated "${o.topic.title}" to v${o.topic.version} Current (old version saved in History).`;
      }
      return `Saved "${o.topic.title}" under ${o.topic.space === 'to_sort' ? 'To Sort' : getCategoryName(o.topic.space, o.topic.categoryId)}.`;
    });
    return parts.join(' ');
  }

  async function processInput({ text, filePart, sourceLabel, manualDate = '', audioClipId = null }) {
    showBanner(`Analyzing ${sourceLabel}... checking categories and comparing dates against existing topics.`, 'info');
    try {
      let parsed;
      if ((state.settings.geminiApiKey || '').trim()) {
        const parts = [{ text: buildOrganizerPrompt(sourceLabel, ui.mode, manualDate) }];
        if (text) parts.push({ text: `INPUT TEXT:\n${text}` });
        if (filePart) parts.push(filePart);
        const raw = await callGemini(parts, true);
        parsed = extractJson(raw);
      } else if (text) {
        parsed = localFallbackParse(text, sourceLabel, manualDate);
      } else {
        showBanner('Add your free Google AI Studio (Gemini) API key in Settings to transcribe audio and read screenshots automatically.', 'warn');
        return;
      }

      const items = Array.isArray(parsed?.items) ? parsed.items : [];
      const outcomes = items.map((it) => applyAIItem({ ...it, source: sourceLabel }, audioClipId));
      saveState();

      // Jump view to the first processed item so the user sees it right away
      if (outcomes[0]) {
        ui.space = outcomes[0].topic.space;
        ui.categoryId = outcomes[0].topic.space === 'to_sort' ? 'all' : outcomes[0].topic.categoryId;
        if (outcomes[0].action === 'archived_older') {
          ui.openHistories[outcomes[0].topic.id] = true;
        }
      }
      render();
      const hasOlder = outcomes.some((o) => o.action === 'archived_older');
      showBanner(summarizeOutcomes(outcomes), hasOlder ? 'warn' : 'ok');
    } catch (err) {
      showBanner(`Could not process right now: ${err.message}`, 'warn');
    }
  }

  // ---- Voice Recording (MediaRecorder) ----
  async function toggleRecording() {
    const btn = document.getElementById('record-btn');
    const lbl = document.getElementById('record-label');
    if (ui.recording && ui.mediaRecorder) {
      ui.mediaRecorder.stop();
      ui.recording = false;
      clearInterval(ui.timerId);
      btn.classList.remove('recording');
      lbl.textContent = ui.mode === 'meeting' ? 'Start Meeting Summary' : 'Tap to Record Thought';
      return;
    }

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      showBanner('Microphone recording requires HTTPS (like GitHub Pages) or localhost. Use Paste Text or Upload Audio right now.', 'warn');
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeTypes = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg'];
      const chosen = mimeTypes.find((m) => window.MediaRecorder && MediaRecorder.isTypeSupported(m)) || '';
      const recorder = chosen ? new MediaRecorder(stream, { mimeType: chosen }) : new MediaRecorder(stream);

      ui.chunks = [];
      ui.mediaRecorder = recorder;
      ui.recording = true;
      ui.recordStart = Date.now();

      recorder.ondataavailable = (e) => { if (e.data && e.data.size > 0) ui.chunks.push(e.data); };
      recorder.onstop = async () => {
        stream.getTracks().forEach((tr) => tr.stop());
        const blob = new Blob(ui.chunks, { type: recorder.mimeType || 'audio/webm' });
        const clipId = uid('aud');
        await saveAudioClip(clipId, blob);

        if (!(state.settings.geminiApiKey || '').trim()) {
          // Still save clip so user can play it back!
          const note = {
            id: uid('topic'),
            space: 'to_sort',
            categoryId: '',
            title: ui.mode === 'meeting' ? 'Recorded Meeting (Needs AI Key)' : 'Voice Note (Needs AI Key)',
            version: 1,
            eventDate: todayISO(),
            capturedAt: new Date().toISOString(),
            source: ui.mode === 'meeting' ? 'Meeting' : 'Voice Note',
            status: 'Audio Saved',
            summary: 'Audio recorded and saved on this device. Add your free Gemini API key in Settings to automatically transcribe, summarize, and categorize future recordings.',
            decisions: [],
            actions: [],
            audioClipId: clipId,
            history: []
          };
          state.topics.unshift(note);
          saveState();
          ui.space = 'to_sort';
          render();
          showBanner('Recording saved locally! Add a free Gemini key in Settings for automatic AI transcription & sorting.', 'warn');
          return;
        }

        const base64 = await blobToBase64(blob);
        await processInput({
          filePart: { inlineData: { mimeType: (recorder.mimeType || 'audio/webm').split(';')[0], data: base64 } },
          sourceLabel: ui.mode === 'meeting' ? 'Meeting Recording' : 'Voice Note',
          audioClipId: clipId
        });
      };

      recorder.start();
      btn.classList.add('recording');
      ui.timerId = setInterval(() => {
        const secs = Math.floor((Date.now() - ui.recordStart) / 1000);
        const mm = String(Math.floor(secs / 60)).padStart(2, '0');
        const ss = String(secs % 60).padStart(2, '0');
        lbl.textContent = `Stop • ${mm}:${ss}`;
      }, 400);
    } catch (err) {
      showBanner(`Microphone access denied or unavailable: ${err.message}`, 'warn');
    }
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => {
        const res = String(reader.result || '');
        resolve(res.includes(',') ? res.split(',')[1] : res);
      };
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }

  async function handleFileUpload(file) {
    if (!file) return;
    const lower = file.name.toLowerCase();
    if (/\.(txt|md|csv|json)$/.test(lower)) {
      const text = await file.text();
      await processInput({ text, sourceLabel: `File: ${file.name}` });
      return;
    }
    const base64 = await blobToBase64(file);
    const mime = file.type || (lower.endsWith('.pdf') ? 'application/pdf' : 'image/png');
    const isAudio = mime.startsWith('audio/');
    const clipId = isAudio ? uid('aud') : null;
    if (clipId) await saveAudioClip(clipId, file);
    const label = mime.startsWith('image/')
      ? `Screenshot: ${file.name}`
      : isAudio
        ? `Audio: ${file.name}`
        : `Document: ${file.name}`;
    await processInput({
      filePart: { inlineData: { mimeType: mime, data: base64 } },
      sourceLabel: label,
      audioClipId: clipId
    });
  }

  // ---- Ask My Memory (Current First!) ----
  async function runAsk() {
    const q = document.getElementById('ask-input').value.trim();
    if (!q) return;
    const box = document.getElementById('ask-result');
    const body = document.getElementById('ask-result-body');
    const title = document.getElementById('ask-result-title');
    box.classList.remove('hidden');

    const wantsHistory = /\b(old|older|previous|history|changed|before|past|compare)\b/i.test(q);
    const context = state.topics.map((t) => ({
      space: t.space,
      category: getCategoryName(t.space, t.categoryId),
      title: t.title,
      currentVersion: `v${t.version}`,
      currentDate: t.eventDate,
      currentStatus: t.status,
      currentSummary: t.summary,
      decisions: t.decisions,
      openActions: (t.actions || []).filter((a) => !a.done).map((a) => a.text),
      ...(wantsHistory ? { olderHistory: t.history } : {})
    }));

    if ((state.settings.geminiApiKey || '').trim()) {
      title.textContent = wantsHistory ? 'Answer (Current vs Older History)' : 'Answer (Current Memory Only)';
      body.textContent = 'Searching your memory...';
      try {
        const prompt = `Answer the user's question strictly using the MindVault memory JSON below.
Always treat currentSummary (currentDate, currentVersion) as the LATEST truth.
Never present olderHistory items as current; label them clearly as OLDER if mentioned.
Be brief, crisp, and mention the date/version of your source.

QUESTION: ${q}

MEMORY:
${JSON.stringify(context)}`;
        const ans = await callGemini([{ text: prompt }], false);
        body.textContent = ans;
      } catch (err) {
        body.textContent = `Error: ${err.message}`;
      }
      return;
    }

    // Local keyword search fallback
    title.textContent = 'Local Search (Current Memory Only)';
    const terms = q.toLowerCase().split(/\W+/).filter((w) => w.length >= 2);
    const hits = state.topics.filter((t) => {
      const hay = `${t.title} ${t.summary} ${(t.decisions || []).join(' ')}`.toLowerCase();
      return terms.some((term) => hay.includes(term));
    });
    if (!hits.length) {
      body.textContent = `No current topic matched "${q}". Add a free Gemini API key in Settings for smarter AI answers.`;
      return;
    }
    body.textContent = hits.map((h) =>
      `• ${h.title} (v${h.version} Current • ${formatDate(h.eventDate)}): ${h.summary}`
    ).join('\n\n');
  }

  // ---- Flexible Category Editor ----
  let draftCats = [];
  function openCatsModal() {
    const sel = document.getElementById('cats-space-select');
    sel.value = ui.space === 'personal' ? 'personal' : 'office';
    loadDraftCats(sel.value);
    document.getElementById('cats-modal').classList.remove('hidden');
  }

  function loadDraftCats(space) {
    draftCats = JSON.parse(JSON.stringify(state.categories[space] || []));
    renderCatEditor();
  }

  function renderCatEditor() {
    const el = document.getElementById('cats-editor-list');
    el.innerHTML = draftCats.map((c, idx) => `
      <div class="cat-editor-row">
        <input type="text" value="${escapeHtml(c.name)}" placeholder="Category name" data-cat-name="${idx}" />
        <input type="text" value="${escapeHtml(c.keywords || '')}" placeholder="AI keywords (comma separated)" data-cat-kw="${idx}" />
        <button class="ghost-btn danger" data-remove-cat="${idx}" title="Remove">✕</button>
      </div>
    `).join('');
  }

  // ---- App Lock (Salted SHA-256 PIN/Password + WebAuthn Fingerprint/Biometrics) ----
  let bioSupported = false;
  let hiddenAt = 0;

  async function detectBiometrics() {
    try {
      if (window.PublicKeyCredential && PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable) {
        bioSupported = await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
      }
    } catch {
      bioSupported = false;
    }
  }

  function bytesToB64(bytes) {
    let bin = '';
    bytes.forEach((b) => { bin += String.fromCharCode(b); });
    return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function b64ToBytes(b64) {
    const pad = b64.replace(/-/g, '+').replace(/_/g, '/');
    const bin = atob(pad + '='.repeat((4 - (pad.length % 4)) % 4));
    const arr = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
    return arr;
  }

  async function hashPin(pin, salt) {
    const data = new TextEncoder().encode(`${salt}:${pin}`);
    const digest = await crypto.subtle.digest('SHA-256', data);
    return bytesToB64(new Uint8Array(digest));
  }

  function setLockedUI(locked) {
    const lockScreen = document.getElementById('lock-screen');
    const header = document.getElementById('app-header');
    const shell = document.getElementById('app-shell');
    const lockNowBtn = document.getElementById('lock-now-btn');
    const bioBtn = document.getElementById('bio-unlock-btn');
    const divider = document.getElementById('lock-divider');
    const errEl = document.getElementById('lock-error');

    const lockEnabled = Boolean(state.settings.lock && state.settings.lock.enabled && state.settings.lock.hash);
    lockNowBtn.classList.toggle('hidden', !lockEnabled);

    if (locked && lockEnabled) {
      header.classList.add('hidden');
      shell.classList.add('hidden');
      lockScreen.classList.remove('hidden');
      errEl.classList.add('hidden');
      document.getElementById('lock-pin-input').value = '';
      const hasBio = Boolean(bioSupported && state.settings.lock.bioCredId);
      bioBtn.classList.toggle('hidden', !hasBio);
      divider.classList.toggle('hidden', !hasBio);
    } else {
      lockScreen.classList.add('hidden');
      header.classList.remove('hidden');
      shell.classList.remove('hidden');
    }
  }

  function updateLockSettingsUI() {
    const lk = state.settings.lock || {};
    const status = document.getElementById('lock-status-label');
    const bioBtn = document.getElementById('enable-bio-btn');
    const rmBtn = document.getElementById('remove-lock-btn');
    const autoCb = document.getElementById('autolock-checkbox');
    if (lk.enabled && lk.hash) {
      status.textContent = lk.bioCredId
        ? 'Protected: PIN / Password + Fingerprint / Biometrics active on this device.'
        : 'Protected: PIN / Password lock active on this device.';
      rmBtn.classList.remove('hidden');
      bioBtn.classList.toggle('hidden', !bioSupported);
      bioBtn.textContent = lk.bioCredId ? 'Re-register Fingerprint / Biometrics' : 'Enable Fingerprint / Biometrics';
    } else {
      status.textContent = 'Currently unlocked (no PIN set). Set a PIN or password to protect MindVault on this device — on your Fold 7 you can also enable Fingerprint unlock.';
      rmBtn.classList.add('hidden');
      bioBtn.classList.add('hidden');
    }
    autoCb.checked = lk.autoLock !== false;
  }

  async function registerBiometric() {
    if (!bioSupported || !navigator.credentials) {
      showBanner('Fingerprint / biometric unlock is not supported on this browser.', 'warn');
      return;
    }
    try {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const userId = crypto.getRandomValues(new Uint8Array(16));
      const cred = await navigator.credentials.create({
        publicKey: {
          challenge,
          rp: { name: 'MindVault' },
          user: { id: userId, name: 'owner@mindvault.local', displayName: 'MindVault Owner' },
          pubKeyCredParams: [{ alg: -7, type: 'public-key' }, { alg: -257, type: 'public-key' }],
          authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required' },
          timeout: 60000
        }
      });
      if (cred && cred.rawId) {
        state.settings.lock.bioCredId = bytesToB64(new Uint8Array(cred.rawId));
        saveState();
        updateLockSettingsUI();
        showBanner('Fingerprint / biometric unlock enabled on this device!', 'ok');
      }
    } catch (err) {
      showBanner(`Biometric setup cancelled or unavailable: ${err.message}`, 'warn');
    }
  }

  async function unlockWithBiometric() {
    const errEl = document.getElementById('lock-error');
    const credId = state.settings.lock?.bioCredId;
    if (!credId) return;
    try {
      const challenge = crypto.getRandomValues(new Uint8Array(32));
      const assertion = await navigator.credentials.get({
        publicKey: {
          challenge,
          allowCredentials: [{ type: 'public-key', id: b64ToBytes(credId) }],
          userVerification: 'required',
          timeout: 60000
        }
      });
      if (assertion) {
        setLockedUI(false);
      }
    } catch {
      errEl.textContent = 'Biometric unlock cancelled or failed. You can use your PIN / password instead.';
      errEl.classList.remove('hidden');
    }
  }

  // ---- Settings & Backup ----
  function openSettings() {
    document.getElementById('gemini-key-input').value = state.settings.geminiApiKey || '';
    document.getElementById('gemini-model-select').value = state.settings.geminiModel || 'gemini-helium';
    document.getElementById('default-lang-input').value = state.settings.language || '';
    document.getElementById('new-pin-input').value = '';
    updateLockSettingsUI();
    document.getElementById('settings-modal').classList.remove('hidden');
  }

  function downloadFile(name, content, type) {
    const blob = new Blob([content], { type });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    URL.revokeObjectURL(url);
  }

  function exportMarkdown() {
    const lines = ['# MindVault — Current Memory Brief', `Exported: ${todayISO()}`, ''];
    ['office', 'personal', 'to_sort'].forEach((sp) => {
      const items = state.topics.filter((t) => t.space === sp);
      if (!items.length) return;
      lines.push(`## ${sp === 'office' ? 'Office' : sp === 'personal' ? 'Personal' : 'To Sort'}`);
      items.forEach((t) => {
        lines.push(`### ${t.title} (v${t.version} Current — ${t.eventDate})`);
        lines.push(`Category: ${getCategoryName(t.space, t.categoryId)} | Status: ${t.status || 'Active'}`);
        lines.push(t.summary);
        if (t.actions?.length) {
          lines.push('Actions:');
          t.actions.forEach((a) => lines.push(`- [${a.done ? 'x' : ' '}] ${a.text}`));
        }
        lines.push('');
      });
    });
    downloadFile(`mindvault-brief-${todayISO()}.md`, lines.join('\n'), 'text/markdown');
  }

  // ---- Wire Events ----
  function bindEvents() {
    // Space switching
    document.querySelectorAll('.space-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.space = btn.dataset.space;
        ui.categoryId = 'all';
        render();
      });
    });

    // Recording mode toggle
    document.querySelectorAll('.mode-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        ui.mode = btn.dataset.mode;
        document.querySelectorAll('.mode-btn').forEach((b) => b.classList.toggle('active', b === btn));
        if (!ui.recording) {
          document.getElementById('record-label').textContent =
            ui.mode === 'meeting' ? 'Start Meeting Summary' : 'Tap to Record Thought';
        }
        document.getElementById('consent-note').classList.toggle('hidden', ui.mode !== 'meeting');
      });
    });

    document.getElementById('record-btn').addEventListener('click', toggleRecording);

    document.getElementById('paste-open-btn').addEventListener('click', () => {
      document.getElementById('paste-text').value = '';
      document.getElementById('paste-date').value = '';
      document.getElementById('paste-modal').classList.remove('hidden');
    });

    document.getElementById('paste-submit-btn').addEventListener('click', async () => {
      const text = document.getElementById('paste-text').value.trim();
      const source = document.getElementById('paste-source').value;
      const date = document.getElementById('paste-date').value;
      if (!text) return;
      document.getElementById('paste-modal').classList.add('hidden');
      await processInput({ text, sourceLabel: source, manualDate: date });
    });

    document.getElementById('upload-trigger-btn').addEventListener('click', () => {
      document.getElementById('file-input').click();
    });
    document.getElementById('file-input').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      await handleFileUpload(file);
    });

    // Category filter click
    document.getElementById('cat-list').addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat]');
      if (!btn) return;
      ui.categoryId = btn.dataset.cat;
      render();
    });

    // Filter input
    document.getElementById('filter-input').addEventListener('input', (e) => {
      ui.filter = e.target.value;
      render();
    });

    // Ask bar
    document.getElementById('ask-btn').addEventListener('click', runAsk);
    document.getElementById('ask-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter') runAsk();
    });
    document.getElementById('ask-close-btn').addEventListener('click', () => {
      document.getElementById('ask-result').classList.add('hidden');
    });

    document.getElementById('status-banner-close').addEventListener('click', hideBanner);

    // Card delegated actions
    document.getElementById('cards-list').addEventListener('click', async (e) => {
      const histBtn = e.target.closest('[data-toggle-history]');
      if (histBtn) {
        const id = histBtn.dataset.toggleHistory;
        ui.openHistories[id] = !ui.openHistories[id];
        render();
        return;
      }

      const playBtn = e.target.closest('[data-play-audio]');
      if (playBtn) {
        const clipUrl = await getAudioClipUrl(playBtn.dataset.playAudio);
        const slot = document.getElementById(`audio-slot-${playBtn.dataset.slot}`);
        if (clipUrl && slot) {
          slot.innerHTML = `<audio class="audio-mini" controls src="${clipUrl}" autoplay></audio>`;
        } else {
          showBanner('Audio clip was not found on this device.', 'warn');
        }
        return;
      }

      const copyBtn = e.target.closest('[data-copy-topic]');
      if (copyBtn) {
        const t = state.topics.find((x) => x.id === copyBtn.dataset.copyTopic);
        if (t) {
          const txt = `${t.title} (v${t.version} Current • ${formatDate(t.eventDate)})\n${t.summary}`;
          await navigator.clipboard?.writeText(txt).catch(() => {});
          showBanner(`Copied latest summary for "${t.title}".`, 'ok');
        }
        return;
      }

      const delBtn = e.target.closest('[data-delete-topic]');
      if (delBtn) {
        const id = delBtn.dataset.deleteTopic;
        state.topics = state.topics.filter((t) => t.id !== id);
        saveState();
        render();
        return;
      }

      const promoteBtn = e.target.closest('[data-promote]');
      if (promoteBtn) {
        const t = state.topics.find((x) => x.id === promoteBtn.dataset.promote);
        const idx = Number(promoteBtn.dataset.hidx);
        if (t && t.history && t.history[idx]) {
          const chosen = t.history.splice(idx, 1)[0];
          t.history.push({
            version: t.version,
            eventDate: t.eventDate,
            capturedAt: t.capturedAt,
            source: t.source,
            status: t.status,
            summary: t.summary,
            audioClipId: t.audioClipId
          });
          t.eventDate = chosen.eventDate;
          t.source = chosen.source;
          t.status = chosen.status;
          t.summary = chosen.summary;
          t.audioClipId = chosen.audioClipId;
          renumberVersions(t);
          saveState();
          render();
          showBanner(`Swapped "${t.title}" Current view to the selected version.`, 'ok');
        }
      }
    });

    document.getElementById('cards-list').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-toggle-action]');
      if (cb) {
        const t = state.topics.find((x) => x.id === cb.dataset.toggleAction);
        const idx = Number(cb.dataset.idx);
        if (t && t.actions && t.actions[idx]) {
          t.actions[idx].done = cb.checked;
          saveState();
          render();
        }
        return;
      }
      const mv = e.target.closest('[data-move-topic]');
      if (mv && mv.value) {
        const [newSpace, newCat] = mv.value.split('|');
        const t = state.topics.find((x) => x.id === mv.dataset.moveTopic);
        if (t) {
          t.space = newSpace;
          t.categoryId = newCat || '';
          saveState();
          render();
          showBanner(`Moved "${t.title}" to ${newSpace === 'to_sort' ? 'To Sort' : getCategoryName(newSpace, newCat)}.`, 'ok');
        }
      }
    });

    // Category editor modal
    document.getElementById('edit-cats-btn').addEventListener('click', openCatsModal);
    document.getElementById('cats-space-select').addEventListener('change', (e) => {
      loadDraftCats(e.target.value);
    });
    document.getElementById('add-cat-row-btn').addEventListener('click', () => {
      draftCats.push({ id: uid('cat'), name: '', keywords: '' });
      renderCatEditor();
    });
    document.getElementById('cats-editor-list').addEventListener('input', (e) => {
      if (e.target.dataset.catName !== undefined) {
        draftCats[Number(e.target.dataset.catName)].name = e.target.value;
      }
      if (e.target.dataset.catKw !== undefined) {
        draftCats[Number(e.target.dataset.catKw)].keywords = e.target.value;
      }
    });
    document.getElementById('cats-editor-list').addEventListener('click', (e) => {
      const rm = e.target.closest('[data-remove-cat]');
      if (!rm) return;
      draftCats.splice(Number(rm.dataset.removeCat), 1);
      renderCatEditor();
    });
    document.getElementById('save-cats-btn').addEventListener('click', () => {
      const sp = document.getElementById('cats-space-select').value;
      state.categories[sp] = draftCats
        .map((c) => ({ ...c, name: c.name.trim(), keywords: c.keywords.trim() }))
        .filter((c) => c.name);
      if (ui.space === sp && !state.categories[sp].find((c) => c.id === ui.categoryId)) {
        ui.categoryId = 'all';
      }
      saveState();
      document.getElementById('cats-modal').classList.add('hidden');
      render();
      showBanner('Categories updated! Future AI notes will use your new structure.', 'ok');
    });

    // Settings modal & App Lock events
    document.getElementById('settings-btn').addEventListener('click', openSettings);
    document.getElementById('lock-now-btn').addEventListener('click', () => setLockedUI(true));
    document.getElementById('bio-unlock-btn').addEventListener('click', unlockWithBiometric);

    document.getElementById('lock-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const pin = document.getElementById('lock-pin-input').value;
      const errEl = document.getElementById('lock-error');
      const lk = state.settings.lock || {};
      if (!pin || !lk.salt || !lk.hash) return;
      const candidate = await hashPin(pin, lk.salt);
      if (candidate === lk.hash) {
        setLockedUI(false);
      } else {
        errEl.textContent = 'Incorrect PIN or password. Please try again.';
        errEl.classList.remove('hidden');
      }
    });

    document.getElementById('set-pin-btn').addEventListener('click', async () => {
      const pin = document.getElementById('new-pin-input').value;
      if (!pin || pin.length < 4) {
        showBanner('Please enter a PIN or password of at least 4 characters.', 'warn');
        return;
      }
      if (!window.crypto || !crypto.subtle) {
        showBanner('Secure hashing requires HTTPS (works on the live GitHub Pages link).', 'warn');
        return;
      }
      const salt = bytesToB64(crypto.getRandomValues(new Uint8Array(16)));
      const hash = await hashPin(pin, salt);
      state.settings.lock = {
        ...(state.settings.lock || {}),
        enabled: true,
        salt,
        hash,
        autoLock: document.getElementById('autolock-checkbox').checked
      };
      saveState();
      document.getElementById('new-pin-input').value = '';
      updateLockSettingsUI();
      setLockedUI(false);
      showBanner('App Lock enabled! You can also enable Fingerprint unlock on supported devices.', 'ok');
    });

    document.getElementById('enable-bio-btn').addEventListener('click', registerBiometric);

    document.getElementById('remove-lock-btn').addEventListener('click', () => {
      state.settings.lock = { enabled: false, salt: '', hash: '', bioCredId: '', autoLock: true };
      saveState();
      updateLockSettingsUI();
      setLockedUI(false);
      showBanner('App Lock disabled on this device.', 'ok');
    });

    document.getElementById('autolock-checkbox').addEventListener('change', (e) => {
      state.settings.lock.autoLock = e.target.checked;
      saveState();
    });

    document.addEventListener('visibilitychange', () => {
      const lk = state.settings.lock || {};
      if (!lk.enabled || lk.autoLock === false) return;
      if (document.hidden) {
        hiddenAt = Date.now();
      } else if (hiddenAt && Date.now() - hiddenAt > 5 * 60 * 1000) {
        setLockedUI(true);
      }
    });

    document.getElementById('save-settings-btn').addEventListener('click', () => {
      state.settings.geminiApiKey = document.getElementById('gemini-key-input').value.trim();
      state.settings.geminiModel = document.getElementById('gemini-model-select').value;
      state.settings.language = document.getElementById('default-lang-input').value.trim() || 'English (auto-detect mixed)';
      saveState();
      document.getElementById('settings-modal').classList.add('hidden');
      render();
      showBanner(state.settings.geminiApiKey ? 'Gemini API key saved — voice, screenshots, and smart versioning are active!' : 'Settings saved.', 'ok');
    });

    // Theme toggle
    document.getElementById('theme-toggle-btn').addEventListener('click', () => {
      state.settings.theme = state.settings.theme === 'dark' ? 'light' : 'dark';
      saveState();
      applyTheme();
    });

    // Backup / Restore / Clear samples
    document.getElementById('export-json-btn').addEventListener('click', () => {
      const safeClone = {
        categories: state.categories,
        topics: state.topics,
        exportedAt: new Date().toISOString()
      };
      downloadFile(`mindvault-backup-${todayISO()}.json`, JSON.stringify(safeClone, null, 2), 'application/json');
    });
    document.getElementById('import-json-trigger-btn').addEventListener('click', () => {
      document.getElementById('import-json-input').click();
    });
    document.getElementById('import-json-input').addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      e.target.value = '';
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (parsed.categories) state.categories = parsed.categories;
        if (Array.isArray(parsed.topics)) state.topics = parsed.topics;
        saveState();
        document.getElementById('settings-modal').classList.add('hidden');
        render();
        showBanner('Backup restored successfully!', 'ok');
      } catch {
        showBanner('Could not read that JSON backup file.', 'warn');
      }
    });
    document.getElementById('export-md-btn').addEventListener('click', exportMarkdown);
    document.getElementById('clear-samples-btn').addEventListener('click', () => {
      state.topics = state.topics.filter((t) => !t.isSample);
      saveState();
      document.getElementById('settings-modal').classList.add('hidden');
      render();
      showBanner('Sample cards removed. Your workspace is clean!', 'ok');
    });

    // Modal close buttons
    document.querySelectorAll('[data-close]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.getElementById(btn.dataset.close).classList.add('hidden');
      });
    });
    document.querySelectorAll('.modal-backdrop').forEach((bg) => {
      bg.addEventListener('click', (e) => {
        if (e.target === bg) bg.classList.add('hidden');
      });
    });

    // Register service worker for PWA install on Samsung Fold 7
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  async function init() {
    bindEvents();
    render();
    await detectBiometrics();
    if (state.settings.lock && state.settings.lock.enabled && state.settings.lock.hash) {
      setLockedUI(true);
    } else {
      setLockedUI(false);
    }
  }

  init();
})();
