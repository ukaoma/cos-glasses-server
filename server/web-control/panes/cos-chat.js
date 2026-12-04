/* COS Control Web: the pinned COS chat (Drop it plan sections 1 and 12, server 6.99.10) and, from 6.99.12, Ask COS.
   Lives inside Messages: the pinned row is the first row of Recent (#/messages), the chat is #/messages/cos, and from
   860 px the two sit side by side.
   - Drop it on (capabilities.dropIt.enabled): the pinned COS chat, as in 6.99.10.
   - Drop it off, durable query jobs on (6.99.12): the same row and chat as "Ask COS", with Ask only. No inbox read.
   - Both off: Messages renders exactly as before and this module draws nothing.

   The composer has visible buttons, so a phone with no keyboard needs no key combination and no long press:
   - Ask (filled): POST /api/query-jobs with source 'web', the glasses' own route. The server picks the conversation and
     mints the message number, so the answer is a normal Messages turn (Recent on the Mac and here, and the lens list).
     Steer and Cancel are the existing query-job routes. The Model and Effort menus come from /api/models (6.99.12).
   - Drop (outlined, Drop it on only): POST /api/drops, then the receipt with Undo and Move. A drop the server reads as a
     question runs the Ask the same way and is linked back (POST /api/drops/:id/ask), as COS Control does.
     6.99.13: Drop takes the composer's files too (up to capabilities.dropIt.attachments, 5), as attachmentIds. The
     server keeps them with the drop; the receipt lists each one with Open, and Undo removes them. A drop read as a
     question sends its files with the Ask. An older server without that field keeps the words-only note.
   - The clip (6.99.12) attaches photos, PDF, TXT, MD, CSV, JSON, XLSX, MP4 and MOV, as the Even app does: photos are
     resized to a 1024 px JPEG and posted to /api/media, other files go raw to /api/media/file, and the Ask carries up to
     five attachmentIds. Paste and drag-drop add files too. Drop sends them too where the server says it takes them.
   With a keyboard, Return asks and Option-Return drops; Shift-Return is a new line.

   The same composer answers in the message reader (6.99.12): Reply sends that turn's sessionId, so the answer continues
   that conversation when it is still live (lib/web-ask-admission.ts).

   6.99.16, the COS thread (capabilities.dropIt.thread, routes/cos-thread.ts): each Ask from the chat's own composer
   reads GET /api/cos-thread first. `continue` sends that sessionId; `fresh` sends none and carries the server's digest
   as the Ask's `reference` (the query-jobs field for quoted context, so the Messages row shows only the question).
   While an Ask in the thread is still answering, the next one continues its conversation without asking. When an Ask
   finishes, POST /api/cos-thread/turn once with its answer. "New thread" in the header posts /api/cos-thread/new.
   Without the capability, the old rule stands: one conversation per day, kept in this browser.

   7.0.39 candidate 2 (S1's docs/cos-thread.md "Thread-only chats"): when /api/health says features.cosThreadOnly and the
   history routes exist, an Ask from the thread's composer carries `cosThread: true`. It takes no message number and stays
   out of Messages and off the lens; the server records its turn and whole answer, so no /cos-thread/turn is posted. The
   thread is read with ?threadOnly=1. The page's own card stands until the history has the chat. A failed or stopped one
   is asked again as the next generation of the same clientJobId (one entry). A running chat this page did not send is
   followed through /api/query-jobs/by-client. The header reads "One running thread. What you ask here stays here."

   The rail badge on Messages (7.0.9, Miles 11/08: "notifications would just be for net new messages") is a number for
   `unread` only: what COS sent since the chat was last open on any device (the server keeps readAt, and the first
   7.0.9 open marked everything older as read). A dot, with no number, says something in the chat waits on your reply
   (`asked`). Work's Your move is not counted here: it has its own count on Today and in Work. It is read with the
   shell's existing status read (shell.js checkServer), never on a timer of its own, and painting it touches only the
   badge, never the pane. */
(function () {
  'use strict';
  var W = window.COSWeb;
  var $ = W.$, esc = W.esc, api = W.api;
  var STORE = 'cos.web.cosChat';
  var DRAFTS = 'cos.web.cosDrafts';

  var C = {
    archive: null,          // 7.0.9: the older questions (GET /api/inbox/archive) once opened, newest first
    archiveOpen: false,
    caps: null,             // null until /api/health is read: { dropIt, jobs, steer }
    capsLoading: null,
    summary: null,          // { unread, waiting, lastLine, lastAt }
    items: null,            // the chat, oldest first
    feedState: 'idle',      // idle | loading | ready | error
    feedError: '',
    markingAllRead: false,
    asks: [],               // web Asks from this page: { cid, jobId, query, at, status, partial, response, no, sessionId, error, dropId, steering, atts, replyKey }
    moving: '',             // the feed item whose Move list is open
    sendAs: 'ask',          // Anand slide 4: what the chat's round button does, Ask or Drop (the line under the box)
    models: null,           // [{ value, label, available }]
    host: null,
    onChange: null,         // messages.js: re-render when Drop it or Ask turns on or off
    onAnswered: null,       // messages.js: re-read Recent when a web Ask lands
    thread: null,           // 6.99.16: the last GET /api/cos-thread answer
    // 7.0.39 (thread candidate 1): the thread's history, oldest first, from GET /api/cos-thread/history (S1).
    hist: { entries: [], older: null, newest: '', state: 'idle', olderState: 'idle', newerBusy: false, full: {}, fullState: {},
      // 7.0.39 candidate 2, by clientJobId: a running chat's reattach ('trying', 'on', 'ended', 'gone'), a Retry being
      // admitted, and why one did not go through.
      attach: {}, retrying: {}, retryErr: {} },
    threadCarried: '',      // the thread's newest session started fresh: 'summary' (it carried a digest) or 'plain'
    threadBusy: false,
    threadSession: '',      // 7.0.2: the session the COS thread's next Ask continues ('' when it starts fresh)
    defaultGen: 0,          // 7.0.2: the newest /api/models read for the Default label; older answers are dropped
    // 7.0.52 (Anand): Ask mode's earlier asks in today's web conversation, read once a page from GET
    // /api/sessions/:id/messages, in the history's entry shape. sid: the conversation read; state idle | loading | ready | error.
    back: { sid: '', state: 'idle', entries: [] }
  };
  var saved = W.readStore(STORE);
  C.model = typeof saved.model === 'string' ? saved.model : '';
  C.effort = typeof saved.effort === 'string' ? saved.effort : '';

  // ── small helpers ─────────────────────────────────────
  function uuid() {
    // crypto.randomUUID needs a secure context; a plain-http tailnet page is not one.
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x + 0x100).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function save() { W.writeStore(STORE, { model: C.model, effort: C.effort, session: C.session || null }); }
  function today() { var d = new Date(); return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate(); }
  // A web Ask continues the conversation it started today; a new day starts a new one.
  C.session = saved.session && saved.session.day === today() ? saved.session : null;
  function wide() { return window.matchMedia('(min-width: 860px)').matches; }
  function keyboardFirst() { return window.matchMedia('(hover: hover) and (pointer: fine)').matches; }
  function timeLabel(v) {
    var d = W.toDate(v); if (!d) return '';
    var now = new Date();
    var same = d.toDateString() === now.toDateString();
    var t = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return same ? t : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ', ' + t;
  }
  function clip(s, n) { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; }
  var SOURCE = { web: 'Typed on the web', mac: 'Typed on the Mac', g2: 'Said on the glasses', telegram: 'From Telegram' };
  var MARK = '<svg class="icon" aria-hidden="true"><use href="#i-mark"/></svg>';

  // ── capabilities and the rail badge ───────────────────
  // Drop it on: the pinned COS chat. Ask on (durable query jobs): the composer, with or without Drop it.
  function dropOn() { return !!(C.caps && C.caps.dropIt); }
  function dropFiles() { return C.caps && C.caps.dropIt && C.caps.dropFiles > 0 ? C.caps.dropFiles : 0; }
  function askOn() { return !!(C.caps && C.caps.jobs); }
  function on() { return dropOn() || askOn(); }
  // 6.99.16: the COS thread, advertised inside dropIt while Drop it is on.
  function threadOn() { return !!(C.caps && C.caps.dropIt && C.caps.thread); }
  function setCaps(h) {
    var caps = (h && h.capabilities) || {};
    var drop = caps.dropIt;
    var next = {
      dropIt: !!(drop && drop.enabled === true),
      // 6.99.13: how many files a drop takes. 0 (an older server): Drop is words only and says so.
      dropFiles: drop && drop.enabled === true && Number.isInteger(drop.attachments) && drop.attachments > 0 ? Math.min(drop.attachments, MAX_ATTS) : 0,
      // 6.99.16: /api/health carries it at features.durableQueryJobs (a boolean); /api/models at capabilities.durableQueryJobs.enabled.
      jobs: caps.durableQueryJobs === true || h && h.durableQueryJobs === true || !!(caps.durableQueryJobs && caps.durableQueryJobs.enabled) ||
        !!(h && h.features && h.features.durableQueryJobs === true),
      steer: !!(C.caps && C.caps.steer),
      thread: !!(drop && drop.enabled === true && drop.thread && drop.thread.protocol === 1),
      // 7.0.39: the thread's history routes (S1, docs/cos-thread.md). Protocol stays 1; history >= 1 says they exist.
      history: !!(drop && drop.enabled === true && drop.thread && drop.thread.protocol === 1 && Number(drop.thread.history) >= 1),
      // 7.0.39 candidate 2 (S1, docs/cos-thread.md "Thread-only chats"): only /api/health's features.cosThreadOnly says the
      // server keeps a cosThread Ask in the thread. Absent (an older server): the Ask stays an ordinary numbered one.
      threadOnly: !!(h && h.features && h.features.cosThreadOnly === true),
      // 7.0.41 candidate 3 (S1, docs/cos-thread.md "Timeline"): notes in the flow at timeline >= 1 (timelineOn also needs
      // the history).
      timeline: !!(drop && drop.enabled === true && drop.thread && drop.thread.protocol === 1 && Number(drop.thread.timeline) >= 1),
      // 6.99.19: Prep (capabilities.prep, protocol 1). Absent on an older server: "Prep me" stays a plain Ask.
      prep: prepCapsOf(caps.prep),
      // 11/07: how many files a session turn takes (threadTurnAttachments). 0 (an older server): words only, and Today's
      // reply box shows no clip, so a file can never be dropped from a turn in silence.
      turnFiles: h && Number.isInteger(h.threadTurnAttachments) && h.threadTurnAttachments > 0 ? Math.min(h.threadTurnAttachments, MAX_ATTS) : 0,
      // 6.99.27: any file for a session turn, up to this many bytes (threadTurnFileBytes). 0: the chat's list only.
      turnFileBytes: h && Number.isInteger(h.threadTurnFileBytes) && h.threadTurnFileBytes > 0 ? Math.min(h.threadTurnFileBytes, MAX_DOC) : 0,
      // 6.99.31: the Mac runs the phone key signer (webKeySigner 1, only with COS_WEB_KEY_AUTHORITY on). Absent: 0, nothing offered.
      webKeySigner: h && h.webKeySigner === 1 ? 1 : 0
    };
    if (next.prep && next.prep.serverInstanceId) PREP_INST = next.prep.serverInstanceId;
    var changed = !C.caps || C.caps.dropIt !== next.dropIt || C.caps.jobs !== next.jobs || C.caps.thread !== next.thread || C.caps.threadOnly !== next.threadOnly;
    var filesChanged = !!C.caps && C.caps.dropFiles !== next.dropFiles;
    // The timeline answers with its own cursors (a chats-only one is refused there), so the history starts again when
    // the timeline turns on or off; an answer still in flight from the other mode is dropped (histReset's generation).
    var tlFlip = !!C.caps && !!C.caps.timeline !== next.timeline;
    C.caps = next;
    if (tlFlip) { histReset(); changed = true; }
    if (!next.dropIt) { clearRail(); C.summary = null; }
    if (changed && C.onChange) C.onChange();
    else if (filesChanged) paintButtons(CHAT);
    if (next.dropIt) refreshSummary();
  }
  function prepCapsOf(p) {
    if (!p || typeof p !== 'object' || !(Number(p.protocol) >= 1)) return null;
    var files = Number.isInteger(p.maxFiles) && p.maxFiles > 0 ? Math.min(p.maxFiles, 10) : 10;
    var chars = Number.isInteger(p.steerChars) && p.steerChars > 0 ? Math.min(p.steerChars, 4000) : 4000;
    return { protocol: Number(p.protocol), maxFiles: files, steerChars: chars, bind: p.bind === true, suggest: p.suggest === true,
      serverInstanceId: typeof p.serverInstanceId === 'string' ? p.serverInstanceId : '' };
  }
  // The shell's status read (shell.js checkServer) hands its /api/health answer here.
  function fromHealth(h) { setCaps(h); if (C.asks.some(relayPending)) loadRelayRows(15000); }
  function ensureCaps() {
    if (C.caps) return Promise.resolve(C.caps);
    if (!C.capsLoading) C.capsLoading = api('/api/health').then(function (h) { setCaps(h); return C.caps; }, function () { C.capsLoading = null; return null; });
    return C.capsLoading;
  }
  // A feed update can land while a summary or another read receipt is in flight.
  // Compare only overlapping requests so reloading an older backup can establish a new baseline.
  function acceptSummary(start, result) {
    return dropOn() && !(start !== C.summary && C.summary && result.version < C.summary.version);
  }
  function refreshSummary() {
    if (!dropOn()) return Promise.resolve(null);
    var start = C.summary;
    return api('/api/inbox/summary').then(function (s) {
      if (!acceptSummary(start, s)) return C.summary;
      C.summary = s; paintRail(); paintPin(); return s;
    }, function (err) {
      // Drop it turned off since the last health read: the route answers drop_it_off.
      if (err && err.code === 'drop_it_off') { C.caps.dropIt = false; clearRail(); if (C.onChange) C.onChange(); }
      return null;
    });
  }
  // `asked` is the chat's own part of `waiting` (7.0.9). An older server without it: the chat's part cannot be told
  // apart from Work's, so nothing is claimed as waiting on a reply here.
  function waitingOf(s) { var n = s && Number(s.asked); return Number.isInteger(n) && n > 0 ? n : 0; }
  function unreadOf(s) { var n = s && Number(s.unread); return Number.isInteger(n) && n > 0 ? n : 0; }
  // A number for what is new, a dot for a reply the chat waits on. Created on first paint, so with Drop it off the
  // rail's DOM is untouched.
  function paintRail() {
    var waiting = waitingOf(C.summary), unread = unreadOf(C.summary);
    document.querySelectorAll('.rail-btn[data-pane="messages"], #section-menu [data-goto="messages"]').forEach(function (b) {
      var count = b.querySelector('[data-inbox-count]');
      if (!count) {
        count = document.createElement('span'); count.className = 'inbox-count hidden'; count.setAttribute('data-inbox-count', '');
        var dot = document.createElement('span'); dot.className = 'inbox-dot hidden'; dot.setAttribute('data-inbox-dot', '');
        b.appendChild(count); b.appendChild(dot);
      }
      count.textContent = unread > 99 ? '99+' : String(unread);
      count.classList.toggle('hidden', !unread);
      b.querySelector('[data-inbox-dot]').classList.toggle('hidden', !(waiting && !unread));
      var label = [unread ? unread + ' new in COS' : '', waiting ? waiting + ' waiting on your reply' : ''].filter(Boolean).join(', ');
      b.setAttribute('aria-label', 'Messages' + (label ? ', ' + label : ''));
    });
  }
  function clearRail() {
    document.querySelectorAll('[data-inbox-count],[data-inbox-dot]').forEach(function (el) { el.classList.add('hidden'); });
    document.querySelectorAll('.rail-btn[data-pane="messages"], #section-menu [data-goto="messages"]').forEach(function (b) {
      if (b.querySelector('[data-inbox-count]')) b.setAttribute('aria-label', 'Messages');
    });
  }

  // ── the pinned row (first in Recent) ──────────────────
  function pinStatus() {
    var s = C.summary, w = waitingOf(s), u = unreadOf(s);
    return [u ? u + ' new' : '', w ? w + ' waiting on your reply' : ''].filter(Boolean).join(' · ');
  }
  function pinnedRowHtml(selected) {
    var s = dropOn() ? C.summary : null;
    var line = s && s.lastLine ? s.lastLine : dropOn() ? 'Text it anything: a thought, an ask, a reminder. It texts back.'
      : 'Ask anything, with photos or files. The answer lands in Messages with its number.';
    var status = dropOn() ? pinStatus() : '';
    return '<button type="button" class="cx-row cc-pin" data-msg="cos"' + (selected ? ' aria-current="true"' : '') + '>' +
      '<span class="cx-row-glyph cc-pin-glyph">' + MARK + '</span>' +
      '<span class="cx-row-body"><span class="cx-meta"><span class="cx-num">' + (dropOn() ? 'COS' : 'Ask COS') + '</span>' +
        '<span class="cc-pinned">Pinned</span>' +
        '<span class="cx-time" data-cos-pin-time>' + esc(s && s.lastAt ? timeLabel(s.lastAt) : '') + '</span>' +
        '<span class="cc-pin-status' + (waitingOf(s) ? ' hot' : '') + '" data-cos-pin-status>' + esc(status) + '</span></span>' +
        '<span class="cx-row-title" data-cos-pin-line>' + esc(line) + '</span></span><span class="chev"></span></button>';
  }
  // Updates the row's words in place: the list around it is never rebuilt for a badge.
  function paintPin() {
    var s = C.summary;
    document.querySelectorAll('[data-cos-pin-status]').forEach(function (el) { el.textContent = pinStatus(); el.classList.toggle('hot', !!waitingOf(s)); });
    document.querySelectorAll('[data-cos-pin-time]').forEach(function (el) { el.textContent = s && s.lastAt ? timeLabel(s.lastAt) : ''; });
    if (s && s.lastLine) document.querySelectorAll('[data-cos-pin-line]').forEach(function (el) { el.textContent = s.lastLine; });
  }

  // ── models and effort (6.99.12: /api/models, as the Even app offers them) ──
  // Claude's tiers are always offered (the server resolves each to its newest model); Codex, Cursor and Ollama come from
  // the Mac's live catalogs, and Cursor and Ollama only when the Mac says they are ready.
  var CLAUDE_MENU = [['opus', 'Claude Opus'], ['fable', 'Claude Fable'], ['sonnet', 'Claude Sonnet']];
  var ENGINE = { 'codex-frontier': 'Codex', 'codex-balanced': 'Codex', 'cursor-grok': 'Cursor', 'cursor-composer': 'Cursor', ollama: 'Ollama' };
  var FALLBACK = { 'codex-frontier': 'Frontier', 'codex-balanced': 'Balanced', 'cursor-grok': 'Grok', 'cursor-composer': 'Composer', ollama: '' };
  var EFFORTS = [['high', 'High'], ['xhigh', 'Extra high'], ['max', 'Max'], ['ultracode', 'Ultracode']];
  function modelsFrom(m) {
    var out = CLAUDE_MENU.map(function (c) { return { value: c[0], label: c[1], available: true }; });
    var seen = { opus: 1, fable: 1, sonnet: 1 };
    ((m && m.options) || []).forEach(function (o) {
      var pref = o && o.preference;
      if (!pref || seen[pref] || !ENGINE[pref]) return;
      if (/^cursor-/.test(pref) && m.cursorReady !== true) return;
      if (pref === 'ollama' && m.ollamaReady !== true) return;
      seen[pref] = 1;
      var name = String(o.displayName || o.id || FALLBACK[pref] || '').trim();
      out.push({ value: pref, label: (ENGINE[pref] + (name ? ' ' + name : '')).slice(0, 48), available: true });
    });
    return out;
  }
  // 7.0.2 (A7): what "Default" resolves to on this Mac (/api/models defaultModel: the session's preference, then
  // COS_G2_DEFAULT_MODEL, then the built-in default), named in the menu: "Default (Codex Frontier)". On 11/07 Default
  // was Codex while Codex was out of usage, and nothing on the page said so. An older server sends no field: plain Default.
  // A session bound to a key profile reads "Default (key profile)".
  function defaultLabel(d) {
    if (d && d.source === 'profile') return 'key profile';
    var pref = d && typeof d.preference === 'string' ? d.preference : '';
    if (!pref) return '';
    for (var i = 0; i < CLAUDE_MENU.length; i++) if (CLAUDE_MENU[i][0] === pref) return CLAUDE_MENU[i][1];
    if (pref === 'haiku') return 'Claude Haiku';
    return ENGINE[pref] ? (ENGINE[pref] + (FALLBACK[pref] ? ' ' + FALLBACK[pref] : '')) : '';
  }
  // The session an Ask from the chat continues, whose preference "Default" follows: the COS thread's newest session in
  // thread mode, else the chat's own (C.session).
  function defaultSession() { return threadOn() ? String(C.threadSession || '') : C.session && C.session.id ? String(C.session.id) : ''; }
  // Each read is stamped with a generation and the session it asked about. An answer is used for the label only while
  // it is still the newest read and the chat still continues that session, so a slow answer for an older session never
  // overwrites a newer label (skeptic, 7.0.2).
  function modelsRead() {
    var sid = defaultSession();
    return { gen: ++C.defaultGen, sid: sid, path: '/api/models' + (sid ? '?sessionId=' + encodeURIComponent(sid) : '') };
  }
  function currentRead(r) { return r.gen === C.defaultGen && r.sid === defaultSession(); }
  // QA W5: the label is read again after each Ask finishes and whenever that session changes, so it never goes stale.
  function refreshDefault() {
    if (!C.models) return null;
    var r = modelsRead();
    return api(r.path).then(function (m) {
      if (!currentRead(r)) return;
      var label = defaultLabel(m && m.defaultModel);
      if (label !== C.defaultLabel) { C.defaultLabel = label; paintModelMenu(); }
    }, function () {});
  }
  function loadModels() {
    if (C.models) return;
    C.models = [];
    var r = modelsRead();
    api(r.path).then(function (m) {
      C.models = modelsFrom(m);
      if (currentRead(r)) C.defaultLabel = defaultLabel(m && m.defaultModel);
      if (C.model && !C.models.some(function (o) { return o.value === C.model; })) { C.model = ''; save(); }
      // Steer exists only where the server says so (/api/models capabilities.durableQueryJobs.steer).
      var j = m && m.capabilities && m.capabilities.durableQueryJobs;
      if (C.caps) C.caps.steer = !!(j && j.steer);
      paintModelMenu();
    }, function () { C.models = []; paintModelMenu(); });
  }
  function modelMenuHtml() {
    var list = C.models || [];
    var opts = ['<option value="">' + esc(C.defaultLabel ? 'Default (' + C.defaultLabel + ')' : 'Default') + '</option>'].concat(list.map(function (m) {
      return '<option value="' + esc(m.value) + '"' + (m.value === C.model ? ' selected' : '') + (m.available ? '' : ' disabled') + '>' + esc(m.label + (m.available ? '' : ' (not available)')) + '</option>';
    }));
    var efforts = ['<option value="">Default</option>'].concat(EFFORTS.map(function (e) {
      return '<option value="' + e[0] + '"' + (e[0] === C.effort ? ' selected' : '') + '>' + e[1] + '</option>';
    }));
    // Anand slides 5 and 6: one line under the box, "Claude Sonnet · Default effort", each half the native picker over
    // its own words (invisible, so a tap opens the phone's own list), so no sheet opens to choose.
    var picks = pickWords();
    return '<span class="cc-pick"><span class="cc-pick-text" data-cos-pick="model" aria-hidden="true">' + pickHtml(picks.model) + '</span>' +
        '<select class="cc-pick-sel" data-cos-model aria-label="Model for Ask">' + opts.join('') + '</select></span>' +
      '<span class="cc-pick-dot" aria-hidden="true">·</span>' +
      // QA review 8: the chevron sits inside the effort's picker, so a tap on it opens the effort list.
      '<span class="cc-pick"><span class="cc-pick-text" data-cos-pick="effort" aria-hidden="true">' + esc(picks.effort) + '</span>' +
        '<svg class="icon cc-pick-chev" aria-hidden="true"><use href="#i-chev"/></svg>' +
        '<select class="cc-pick-sel" data-cos-effort aria-label="Effort for Ask">' + efforts.join('') + '</select></span>';
  }
  // 382 with the rail (FIELD WIDTHS, chatSkeleton): the line is about 300 px, so the model says its name without
  // "Claude " (composer.css .cc-pick-brand) and Ask | Drop, the model and the effort stay one row.
  function pickHtml(text) { var m = /^(Claude )(.+)$/.exec(String(text)); return m ? '<span class="cc-pick-brand">' + esc(m[1]) + '</span>' + esc(m[2]) : esc(text); }
  // The line's words: the model chosen (or the one Default runs, when the Mac says), then the effort.
  function pickWords() {
    var m = C.model ? (C.models || []).filter(function (x) { return x.value === C.model; })[0] : null;
    var e = C.effort ? EFFORTS.filter(function (x) { return x[0] === C.effort; })[0] : null;
    return { model: m ? m.label : C.model ? C.model : C.defaultLabel || 'Default model', effort: e ? e[1] + ' effort' : 'Default effort' };
  }
  // 7.0.53 focus mode: what the folded line says. "default" for both unset; else each choice, the unset one as default.
  // Slide 5: the line under the box's name for a pointer's hover.
  function meLabel() {
    var m = C.model ? (C.models || []).filter(function (x) { return x.value === C.model; })[0] : null;
    var e = C.effort ? EFFORTS.filter(function (x) { return x[0] === C.effort; })[0] : null;
    if (!C.model && !C.effort) return 'Model and effort: default';
    return 'Model and effort: ' + (m ? m.label : C.model ? C.model : 'default') + ', ' + (e ? e[1].toLowerCase() : 'default');
  }
  function paintMe() {
    var picks = pickWords();
    document.querySelectorAll('[data-cos-model-slot]').forEach(function (slot) { if (slot.setAttribute) slot.setAttribute('title', meLabel()); });
    document.querySelectorAll('[data-cos-pick]').forEach(function (el) {
      var h = pickHtml(picks[el.getAttribute('data-cos-pick')] || ''); if (el.innerHTML !== h) el.innerHTML = h;
    });
  }
  function paintModelMenu() {
    document.querySelectorAll('[data-cos-model-slot]').forEach(function (slot) {
      // An open menu is never rebuilt under the finger (it would close the iOS picker).
      if (document.activeElement && slot.contains(document.activeElement)) return;
      slot.innerHTML = modelMenuHtml();
    });
    paintMe();
  }

  // ── composers: the chat's and the reader's Reply ──────
  // One composer per place, so a half-written reply never leaks into the chat. Words survive a reload (localStorage,
  // per composer); files survive a sign-in in this tab but not a reload.
  var drafts = W.readStore(DRAFTS);
  var K = {};
  function composer(name) {
    if (!K[name]) K[name] = { name: name, inputId: name === 'chat' ? 'cos-input' : 'cos-in-' + name.replace(/[^A-Za-z0-9_-]/g, '_'), draft: typeof drafts[name] === 'string' ? drafts[name] : '', atts: [], busy: '', note: '', sessionId: '', no: null };
    return K[name];
  }
  var CHAT = composer('chat');
  function saveDraft(k) {
    var all = W.readStore(DRAFTS);
    if (k.draft) all[k.name] = k.draft; else delete all[k.name];
    // Keep the newest few: a reader opened on every turn would otherwise fill the store.
    var keys = Object.keys(all); if (keys.length > 12) delete all[keys[0]];
    W.writeStore(DRAFTS, all);
  }
  function formOf(k) { return document.querySelector('[data-cos-form="' + k.name + '"]'); }
  function inputOf(k) { return document.getElementById(k.inputId); }
  function kOf(el) { var f = el && el.closest && el.closest('[data-cos-form]'); return f ? composer(f.getAttribute('data-cos-form')) : CHAT; }
  var ACCEPT = 'image/*,.heic,.heif,application/pdf,.pdf,text/plain,.txt,text/markdown,.md,text/csv,.csv,application/json,.json,' +
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,.xlsx,video/mp4,.mp4,video/quicktime,.mov';
  function composerHtml(k, o) {
    var drop = !!o.drop;
    var hint = keyboardFirst() ? (drop ? 'Return sends. Option-Return drops. Shift-Return starts a new line.' : 'Return asks. Shift-Return starts a new line.') : '';
    return '<form class="cc-composer cmp-shell" data-cos-form="' + esc(k.name) + '" autocomplete="off">' +
      '<div class="cc-chips hidden" data-cos-chips></div>' +
      '<textarea class="field cc-input cmp-field" id="' + esc(k.inputId) + '" rows="1" maxlength="2000" placeholder="' + esc(o.placeholder) + '" aria-label="' + esc(o.label) + '"' +
        (o.hints ? ' data-hints="' + esc([o.placeholder].concat(o.hints).join('|')) + '"' : '') +
        (o.dropHints ? ' data-hints-drop="' + esc(o.dropHints.join('|')) + '"' : '') + '></textarea>' +
      // Anand slide 5: only the clip (its menu holds the camera, slide 3) and the one round send stay in the box. Ask |
      // Drop and Model and Effort are the line under it (lineHtml), so the words keep the row; no tune icon and no sheet.
      // There is no mic: iOS's own keyboard dictation is the one Miles uses (Dec 2 call), and a page cannot start it.
      // Option-Return still drops from a keyboard. Every drop and ask path is unchanged.
      '<div class="cc-buttons cmp-row">' +
        clipHtml('data-cos-file', { label: 'Attach photos, videos or files' }) +
        '<button type="button" class="cx-btn primary cc-ask cmp-go" data-cos="ask">Ask</button>' + '</div>' +
      // The keyboard help, shown with the reply expanded (composer.css).
      '<div class="cc-foot">' + (hint ? '<span class="cc-hint">' + esc(hint) + '</span>' : '') + '</div>' +
      '<p class="cc-note hidden" data-cos-note role="status"></p>' +
      // The line under the box: the COS thread's Ask | Drop and Model and Effort; a numbered Reply's Model and Effort
      // (the lead's regression check: base drew them in every Reply's foot). Ask | Drop is the thread's alone.
      '</form>' + lineHtml(k === CHAT && drop);
  }
  // Anand slide 4 (Miles on the Dec 2 call: Ask versus Drop in words, liked): the chat's line under the box, outside it,
  // so the field keeps the row. Ask | Drop picks what the one round button and Return do; Option-Return still drops.
  // Drop is for one message: a sent drop (doDrop) or any route that leaves the COS thread (the route listener below)
  // puts it back on Ask, also on the open Duo and the desk, where the chat stays mounted beside the list.
  function sendAsDrop() { return dropOn() && C.sendAs === 'drop'; }
  function lineHtml(drop) {
    var as = sendAsDrop() ? 'drop' : 'ask';
    // Its own class: .cc-line is every message line in the thread (QA review).
    return '<div class="cc-sendline" data-cos-line>' +
      (drop ? '<span class="cc-mode" role="group" aria-label="Send as">' +
        '<button type="button" class="cc-mode-btn" data-cos="send-as" data-as="ask" aria-pressed="' + (as === 'ask') + '">Ask</button>' +
        '<button type="button" class="cc-mode-btn" data-cos="send-as" data-as="drop" aria-pressed="' + (as === 'drop') + '" title="Drop a thought. It is not sent to anyone.">Drop</button></span>' : '') +
      // Slide 5: Model and Effort at the line's end, always there (Default until the Mac's list is read).
      '<span class="cc-picks" data-cos-model-slot title="' + esc(meLabel()) + '">' + modelMenuHtml() + '</span>' +
      '</div>';
  }
  function setSendAs(as) {
    C.sendAs = as === 'drop' ? 'drop' : 'ask';
    document.querySelectorAll('[data-cos="send-as"]').forEach(function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-as') === C.sendAs)); });
    paintButtons(CHAT);
    fitHint();
  }
  // QA review 4: leaving the COS thread (Today, a numbered message, any pane) puts the line back on Ask, so Return after
  // coming back asks; a route inside the thread (a card's link) keeps Drop. Round two: only a change from in the thread
  // to out of it counts. route() runs again on the same route (a reconnect), and at #/messages on the desk and the open
  // Duo the chat is on screen beside the list, so that is in the thread too.
  function inThread(r) { return !!(r && r.pane === 'messages' && r.args && (r.args.length === 0 || r.args[0] === 'cos')); }
  var ROUTE_SEEN = { inThread: true, key: null };
  if (W.onRoute) W.onRoute(function (r) {
    var now = inThread(r), was = ROUTE_SEEN.inThread, key = r ? r.pane + '/' + (r.args || []).join('/') : '';
    ROUTE_SEEN.inThread = now;
    if (was && !now && C.sendAs !== 'ask') setSendAs('ask');
    // Round two 2: a shortcut or a link that changes the route closes an open clip menu, so it never goes stale.
    if (ROUTE_SEEN.key !== null && key !== ROUTE_SEEN.key && CLIP.open) clipClose(false);
    ROUTE_SEEN.key = key;
  });
  // The round button and Return: the chat sends as the line says; every other box asks (a reply has no Drop).
  function sendNow(k) { return k === CHAT && sendAsDrop() ? doDrop() : doAsk(k); }
  // 382 with the rail (FIELD WIDTHS, chatSkeleton): the field's 180 px of room is short of the whole hint's 201. Where a
  // form does not fit on one line, the box says the next one (the house rule, app.js sxPlaceholderFit), measured with
  // the field's own font and width, again when the width changes and once the fonts are in.
  var FIT = { ctx: null };
  function hintFits(field, text) {
    var room = 0, size = 0;
    try {
      var cs = window.getComputedStyle(field);
      room = field.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
      size = parseFloat(cs.fontSize) || 0;
      if (!(room > 0)) return null;   // not laid out yet (a hidden pane): decided when it is
      var c = FIT.ctx || (FIT.ctx = document.createElement('canvas').getContext('2d'));
      if (!c) { crumbOnce('hint-fit-fail', { why: 1, room: room, size: size }); return null; }
      c.font = [cs.fontStyle, cs.fontWeight, cs.fontSize, cs.fontFamily].join(' ');
      return c.measureText(text).width + 2 <= room;
    } catch (_e) { crumbOnce('hint-fit-fail', { why: 2, room: room, size: size }); return null; }
  }
  // QA review 11: a failure here leaves no trace on the screen (the long hint stays in a short field, or a clip tap opens
  // nothing), so each kind reports once a page load on the app's layout channel (W.layoutCrumb, POST /api/diag/client):
  // a fixed label and numbers only, never his words.
  var CRUMBED = {};
  function crumbOnce(what, nums) {
    if (CRUMBED[what] || !W.layoutCrumb) return;
    CRUMBED[what] = true;
    try { W.layoutCrumb(what, nums); } catch (_e) { /* a report never stops the page */ }
  }
  // The forms step down, whole, short, shortest (at his 0.85 Safari zoom the field's words are 18.8 px, and the short form
  // needs 191 px of 172): the first that fits is the one shown, measured, never cut. Then an empty box takes its height
  // again, so a box measured for a two-line hint (56 px) is back to one line (44 px), centred with the clip and send.
  // With Drop chosen the hint is what a drop is (QA review 3: "A drop never sends anything to anyone" was only a tooltip,
  // which touch never shows), from the same step-down, so it never adds a row under the box.
  function fitHint() {
    var f = inputOf(CHAT); if (!f || !f.getAttribute) return;
    var forms = String(f.getAttribute(sendAsDrop() && f.getAttribute('data-hints-drop') ? 'data-hints-drop' : 'data-hints') || '').split('|').filter(Boolean);
    if (forms.length < 2) return;
    var ph = forms[forms.length - 1], cur = f.getAttribute('placeholder');
    for (var i = 0; i < forms.length; i++) {
      var fits = hintFits(f, forms[i]);
      // Not measurable (a hidden pane): keep the hint if it is this mode's, else this mode's first.
      if (fits === null) { ph = forms.indexOf(cur) >= 0 ? cur : forms[0]; break; }
      if (fits) { ph = forms[i]; break; }
    }
    if (f.getAttribute('placeholder') === ph) return;
    f.setAttribute('placeholder', ph);
    if (!f.value && W.autoGrow) W.autoGrow(f);
  }
  if (window.addEventListener) window.addEventListener('resize', fitHint);
  if (document.fonts && document.fonts.ready && document.fonts.ready.then) document.fonts.ready.then(fitHint, function () {});
  // After the HTML is in the page: the words, the chips and the buttons as the composer holds them.
  function hydrate(k) {
    var input = inputOf(k);
    if (input) { input.value = k.draft; W.autoGrow(input); }
    paintChips(k); paintButtons(k); setNote(k, k.note);
  }

  // ── the chat ──────────────────────────────────────────
  function chatMode() { return dropOn() ? (threadOn() ? (historyOn() ? (threadOnlyOn() ? 'drop-thread-only' : 'drop-thread-history') : 'drop-thread') : 'drop') : 'ask'; }
  function chatSkeleton() {
    var drop = dropOn(), only = threadOnlyOn();
    return '<section class="cc" data-cos-chat data-mode="' + chatMode() + '" data-tint="messages" aria-label="' + (drop ? 'COS chat' : 'Ask COS') + '">' +
      '<header class="cc-head"><span class="cc-avatar big">' + MARK + '</span><div class="cc-head-text"><h2 class="cc-title">' + (drop ? 'COS' : 'Ask COS') + '</h2>' +
        // 7.0.39 candidate 2: the mock's words (thread A). A chat sent here stays here, so there is no thread line to show.
        '<p class="cc-sub">' + (only ? 'One running thread. What you ask here stays here.' : drop ? 'Text it anything: a thought, an ask, a reminder. It texts back.' : 'Ask anything, with photos or files. Each answer lands in Messages with its number, here and on the glasses.') + '</p></div>' +
        '<div class="cc-head-acts"><button type="button" class="link-btn cc-all" data-cos="all">All messages</button>' +
        (drop ? '<button type="button" class="link-btn" data-cos="read-all"' + (C.markingAllRead ? ' disabled>Marking…' : '>Mark all read') + '</button>' : '') +
        // 7.0.39 (Miles 11/13, his pick): one thread, always. New thread goes once the history reads.
        (threadOn() && !historyOn() ? '<button type="button" class="link-btn" data-cos="new-thread">New thread</button>' : '') + '</div>' +
        (threadOn() && !only ? '<p class="cc-thread" data-cos-thread role="status">' + esc(threadLine()) + '</p>' : '') + '</header>' +
      '<div class="cc-feed' + (historyOn() ? ' cc-history' : '') + '" data-cos-feed aria-live="polite"></div>' +
      '<div class="cc-reply-dock"><div class="cc-latest-row"><button type="button" class="link-btn cc-latest" data-cos="latest">Jump to latest</button></div>' +
      // FIELD WIDTHS, the one statement of them (every other comment and test points here). The side rail is on when the
      // screen's short side is under 600 px and its long side under 1.6 times it (theme.js): the folded Duo has it; a
      // phone held upright and a desktop window (Comet at 382x557 on a Mac) do not. The dock is the window less 32 px of
      // gutters, less 50 px more with the rail; the field is the dock less 104 px (the box's 12, the clip and send at
      // 44 each, their gaps), and its words get 16 px less. So the field is, without the rail and with it: 382 wide,
      // 246 and 196; 390, 254 and 204; 449 or 450, 313 or 314 and 264. The whole hint (201 px at 16 px) fits without
      // the rail at every one of these; with it, fitHint steps down to a shorter form.
      composerHtml(CHAT, { drop: drop, placeholder: drop ? 'Ask COS or drop a thought' : 'Ask COS', hints: drop ? ['Ask or drop a thought', 'Ask or drop'] : null,
        // QA review 3: what a drop is, said where touch can see it, while Drop is chosen (fitHint picks the form). Round
        // two 3: every form names the action, the first is the Drop word's tooltip too, and the last ("Drop, not sent.",
        // 129 px at his 0.85 zoom's 18.8 px type) fits the 172 px field.
        dropHints: drop ? ['Drop a thought. It is not sent to anyone.', 'Drop a thought. Not sent to anyone.', 'Drop. Not sent to anyone.', 'Drop, not sent.'] : null,
        label: 'Message to COS' }) + '</div>' +
      '</section>';
  }
  function mount(host, visible) {
    if (!host) return;
    C.host = host;
    rtShown(visible);   // Anand slide 7 review: the routines' one timer lives only while the thread is shown
    var el = host.querySelector('[data-cos-chat]');
    // Drop it turned on or off: the chat's buttons differ, so it is drawn again (the words are kept).
    if (!el || el.getAttribute('data-mode') !== chatMode()) {
      host.innerHTML = chatSkeleton();
      hydrate(CHAT);
      if (P) paintPrep(true);
    }
    // Leaving the thread puts the line back on Ask (a drop is chosen for one message, never left on).
    if (!visible) { stopFollowing(); if (C.sendAs !== 'ask') setSendAs('ask'); return; }
    fitHint();
    var feed = host.querySelector('[data-cos-feed]');
    if (W.chatDivider) W.chatDivider.mount(formOf(CHAT), {
      key: 'messages', label: 'Message reply area',
      scroller: function () { return scrollerOf(feed); },
      frame: function () { return wide() ? host : null; }
    });
    var route = W.parseRoute(), routeItem = route.args[0] === 'cos' ? route.args[1] || '' : '';
    // 7.0.52: back from a reader Open result opened, the chat goes to where he tapped. It never scrolls to the newest
    // line on the way, not even for a moment: the tapped card is put back where it was by showFocusItem.
    var back = takeReturn(route) || takePhoneReturn(route);
    if (!TAIL || TAIL.feed !== feed || !TAIL.active) { watchTail(feed); if (back) { TAIL.active = true; TAIL.following = false; } else followLatest(); }
    if (back) TAIL.routeItem = routeItem;
    else if (TAIL && TAIL.routeItem !== routeItem) {
      TAIL.routeItem = routeItem;
      // Notification links name a feed card, never HTML or a selector. The normal feed/archive reads resolve it.
      if (/^[A-Za-z0-9_.:-]{1,160}$/.test(routeItem)) { C.focusItem = routeItem; TAIL.following = false; }
      else { C.focusItem = ''; followLatest(); }
    }
    loadModels();
    if (threadOn()) loadThread();
    if (historyOn() && C.hist.state !== 'ready') loadHistory();
    // Ask only: no inbox to read; the chat holds this page's Asks. Inbox lines from a Drop it session are not shown.
    // 7.0.52: the chat's own memory ends with the page, so a reload reads back today's earlier asks once (loadBack).
    if (!dropOn()) { if (C.feedMode !== 'ask') { C.items = []; C.feedState = 'ready'; C.feedMode = 'ask'; } loadBack(); paintFeed(false); return; }
    if (C.items === null || C.feedState === 'error' || C.feedMode !== 'drop') loadFeed(); else paintFeed(false);
  }
  function chatVisible() { var el = C.host && C.host.querySelector('[data-cos-chat]'); return !!(el && el.offsetParent !== null); }

  // ── 7.0.52: Ask mode's earlier asks after a reload (Anand; lead 09:5x, option 1) ──
  // C.asks lives in page memory, so a reload showed "Ask COS anything." over today's asks. Today's web conversation
  // (C.session, kept per day in the page's store) is read once a page with GET /api/sessions/:id/messages, the paired
  // questions and answers. 404 is a conversation the Mac no longer holds or that is empty: nothing to show. Any other
  // failure is one quiet line with Try again (asks-retry). Earlier days are not here (option 2, a server route).
  function loadBack() {
    var s = C.session;
    if (!s || typeof s.id !== 'string' || !s.id || s.day !== today()) return;
    if (C.back.sid === s.id && C.back.state !== 'idle') return;
    // Each read fills its own box: one that Try again replaced is no longer C.back, so its late answer is never drawn.
    var mine = C.back = { sid: s.id, state: 'loading', entries: [] };
    api('/api/sessions/' + encodeURIComponent(s.id) + '/messages').then(function (d) {
      histMerge(backEntries(d && d.messages), 'newer', mine);
      mine.state = 'ready'; paintFeed(false);
    }, function (err) {
      mine.state = err && err.status === 404 ? 'ready' : 'error'; paintFeed(false);
    });
  }
  /** The route's pairs as history chats (histHtml): a pair without its answer or a time is left out here, and one
   *  without its question by histMerge (histValid), so none is half drawn. */
  function backEntries(list) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (m, i) {
      if (!m || typeof m.text !== 'string' || typeof m.timestamp !== 'number') return;
      var at = new Date(m.timestamp);
      if (isNaN(at.getTime())) return;
      var no = Number.isInteger(m.no) && m.no > 0 ? m.no : 0;
      out.push({ id: 't:web:' + (no ? 'n' + no : 'i' + i), kind: 'chat', at: at.toISOString(), question: m.query, answer: m.text,
        status: 'completed', full: true, messageNo: no || undefined });
    });
    return out;
  }
  /** The earlier asks to draw: one whose number an Ask on this page already shows is that Ask's card. */
  function backShown() {
    var shown = {};
    C.asks.forEach(function (a) { if (a.no) shown[a.no] = 1; });
    return C.back.entries.filter(function (e) { return !(e.messageNo && shown[e.messageNo]); });
  }
  function backTopLine() {
    return C.back.state === 'error' ? '<p class="tl-start" data-asks-top>Couldn’t load your earlier asks. <button type="button" class="link-btn" data-cos="asks-retry">Try again</button></p>' : '';
  }

  function loadFeed() {
    if (C.feedState === 'loading') return;
    C.feedState = 'loading';
    C.feedMode = 'drop';
    if (C.items === null) paintFeed(false);
    api('/api/inbox/feed?limit=100').then(function (d) {
      C.items = (d && d.items) || [];
      C.feedState = 'ready';
      paintFeed(false);
      markReadIfShown();
    }, function (err) {
      C.feedState = 'error';
      C.feedError = err && err.code === 'drop_it_off' ? 'Drop it is off on this Mac.' : 'The chat could not be read. Check that the Mac is awake, then try again.';
      paintFeed(false);
    });
  }
  function mergeItems(list) {
    if (!Array.isArray(list)) return;
    if (!C.items) C.items = [];
    list.forEach(function (it) {
      var i = -1;
      for (var k = 0; k < C.items.length; k++) if (C.items[k].id === it.id) { i = k; break; }
      if (i >= 0) C.items[i] = it; else C.items.push(it);
    });
    C.items.sort(function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)); });
  }
  // ── older questions (7.0.9, Miles 11/08: "Expire after 7 days") ──
  // What still asks for a reply but was asked 7 days ago or more stops counting as waiting (server rule
  // WAITING_EXPIRY_DAYS, drop-service.ts) and shows here, closed until opened. Each still answers as in the chat, and
  // answering it takes it off this list. The count and the days come from the server, so no rule is kept here.
  function archivedOf(s) { var n = s && Number(s.archived); return Number.isInteger(n) && n > 0 ? n : 0; }
  function archiveHtml() {
    var n = C.archive ? C.archive.length : archivedOf(C.summary);
    if (!n) return '';
    var days = (C.summary && Number(C.summary.waitingExpiryDays)) || 7;
    var body = !C.archiveOpen ? '' : C.archive === null ? '<p class="cc-fine">Reading older questions.</p>'
      : C.archive.map(itemHtml).join('');
    return '<details class="cc-archive" data-cos-archive' + (C.archiveOpen ? ' open' : '') + '><summary data-cos="archive">' +
      n + (n === 1 ? ' older question' : ' older questions') + '</summary>' +
      '<p class="cc-fine">Asked more than ' + days + ' days ago, so ' + (n === 1 ? 'it no longer counts' : 'they no longer count') + ' as waiting on you. You can still answer here.</p>' +
      body + '</details>';
  }
  function loadArchive() {
    return api('/api/inbox/archive').then(function (d) {
      C.archive = (d && Array.isArray(d.items)) ? d.items : [];
      paintFeed(false);
    }, function () { if (C.archive === null) C.archive = []; paintFeed(false); });
  }
  function toggleArchive() {
    C.archiveOpen = !C.archiveOpen;
    if (C.archiveOpen) { C.archive = null; loadArchive(); }
    else paintFeed(false);
  }
  function postRead(body, timeoutMs) {
    var start = C.summary;
    return api('/api/inbox/read', { method: 'POST', body: body, timeoutMs: timeoutMs }).then(function (r) {
      if (!r || !Number.isInteger(r.unread) || r.unread < 0) throw new Error('Missing read receipt');
      if (acceptSummary(start, r)) {
        C.summary = Object.assign({}, C.summary, r);
        paintRail(); paintPin();
      }
    });
  }
  function markReadIfShown() {
    if (!dropOn() || !chatVisible() || !C.items || !C.items.length || (C.summary && !unreadOf(C.summary))) return;
    postRead({ through: C.items[C.items.length - 1].id }).catch(function () {});
  }
  function setMarkingAllRead(busy) {
    C.markingAllRead = busy;
    var button = C.host && C.host.querySelector('[data-cos="read-all"]');
    if (button) { button.disabled = busy; button.textContent = busy ? 'Marking…' : 'Mark all read'; }
  }
  function markAllRead() {
    if (!dropOn() || C.markingAllRead) return;
    setMarkingAllRead(true);
    return postRead({ all: true }, 20000).then(function () {
      W.toast(unreadOf(C.summary) ? 'Marked as read. New messages have arrived.' : 'All messages marked as read.');
    }, function () {
      W.toast('Couldn’t confirm messages were marked as read. Refresh or try again.');
    }).finally(function () { setMarkingAllRead(false); });
  }

  // One feed item as a chat line: Miles's words on the right, COS on the left.
  var PRIMARY = { open_card: 1, open_thread: 1, open_memory: 1, open_session: 1, open_messages: 1 };
  function actionsHtml(item) {
    if (item.state !== 'live') return '';
    var acts = (item.actions || []).filter(function (a) { return a.id !== 'send_to_session'; });
    var choices = acts.filter(function (a) { return /^choose:/.test(a.id); });
    var html = '';
    if (choices.length) {
      html += '<ol class="cc-choices">' + choices.map(function (a, i) {
        return '<li><button type="button" class="cc-choice" data-cos="act" data-item="' + esc(item.id) + '" data-act="' + esc(a.id) + '"><span class="cc-choice-n">' + (i + 1) + '</span>' + esc(a.label) + '</button></li>';
      }).join('') + '</ol>';
    }
    var rest = acts.filter(function (a) { return !/^choose:/.test(a.id); });
    // A P2 follow-up already carries its own Dismiss (6.99.11); add one only to an item that does not (6.99.15: it showed twice).
    if (item.needsReply && !rest.some(function (a) { return a.id === 'dismiss'; })) rest.push({ id: 'dismiss', label: 'Dismiss' });
    if (rest.length) {
      html += '<div class="cc-acts">' + rest.map(function (a) {
        var cls = PRIMARY[a.id] ? 'cx-btn primary' : 'link-btn cc-text-btn';
        return '<button type="button" class="' + cls + '" data-cos="act" data-item="' + esc(item.id) + '" data-act="' + esc(a.id) + '">' + esc(a.label) + '</button>';
      }).join('') + '</div>';
    }
    if ((item.actions || []).some(function (a) { return a.id === 'send_to_session'; })) html += '<p class="cc-fine">Send it to the session from COS Control on your Mac.</p>';
    if (C.moving === item.id) html += moveHtml(item);
    return html;
  }
  function dropOf(item) {
    for (var i = 0; i < (C.items || []).length; i++) if (C.items[i].threadId === item.threadId && C.items[i].kind === 'drop') return C.items[i];
    return null;
  }
  function moveHtml(item) {
    var opts = [{ dest: 'note', label: 'Just a note' }, { dest: 'memory', label: 'A memory' }, { dest: 'reminder', label: 'A reminder' }];
    (item.links || []).forEach(function (l) { if (l.kind === 'card' && l.domain) opts.unshift({ dest: 'new_card', label: 'A new card in ' + l.domain, domain: l.domain }); });
    return '<div class="cc-move" role="group" aria-label="Move it to"><p class="cc-fine">Move it to</p>' + opts.map(function (o) {
      return '<button type="button" class="cc-choice" data-cos="move-to" data-item="' + esc(item.id) + '" data-dest="' + o.dest + '"' + (o.domain ? ' data-domain="' + esc(o.domain) + '"' : '') + '>' + esc(o.label) + '</button>';
    }).join('') + '<button type="button" class="link-btn cc-text-btn" data-cos="move-cancel">Keep it where it is</button></div>';
  }
  // 6.99.13: a drop's files, each opening from the media store in a new tab. Under your words they are what you sent;
  // on a receipt each says Open. Undo takes the links away with the files. The classes are cc-dfile*, never cc-file:
  // .cc-file is the clip's invisible file input (opacity 0, absolute), and a link wearing it does not show.
  function fileLinksHtml(item, mine) {
    var files = (item.links || []).filter(function (l) { return l.kind === 'file' && MEDIA_ID.test(String(l.id)); });
    if (!files.length) return '';
    return '<div class="cc-dfiles' + (mine ? ' mine' : '') + '">' + files.map(function (f) {
      var url = '/api/media/' + encodeURIComponent(f.id) + '/content';
      var photo = /\.(jpe?g|png|gif|webp|heic|heif)$/i.test(String(f.label)) || f.label === 'Photo';
      return '<a class="cc-dfile" href="' + esc(url + '?variant=phone') + '" target="_blank" rel="noopener" aria-label="Open ' + esc(f.label) + '">' +
        '<span class="cc-dfile-thumb">' + (photo ? '<img src="' + esc(url + '?variant=thumb') + '" alt="" loading="lazy">' : '<svg class="icon" aria-hidden="true"><use href="#i-doc"/></svg>') + '</span>' +
        '<span class="cc-dfile-name">' + esc(f.label) + '</span>' + (mine ? '' : '<span class="cc-dfile-open">Open</span>') + '</a>';
    }).join('') + '</div>';
  }
  // 7.0.52 (Miles 14:49): "Open result" opens the reader of the session that replied, #/sessions/<provider>/<id>, not
  // the Sessions list. The session link names its provider. An item stored before 7.0.52 has none: then the provider
  // word in the server's own fixed line stands in, only on a COS agent item whose key names that session. Anything else
  // keeps the old tap (the list). Never a guessed provider: a wrong one opens the wrong session or none.
  var RESULT_PROVIDERS = { claude: 'claude', codex: 'codex', cursor: 'cursor' };
  // A Reply ready item falls back only on its exact sentence; any other agent item only on "finished" or "stopped on"
  // (D4 15:2x: the Mac's rule is the same, so the two can never open different sessions for one item).
  var RESULT_READY = /^(Claude|Codex|Cursor) has a reply ready\.$/, RESULT_DONE = /^(Claude|Codex|Cursor) (?:finished |stopped on )/;
  function resultSession(item, link) {
    if (!link || typeof link.id !== 'string' || !link.id) return null;
    if (link.provider !== undefined) return Object.prototype.hasOwnProperty.call(RESULT_PROVIDERS, link.provider) ? [RESULT_PROVIDERS[link.provider], link.id] : null;
    if (item.source !== 'cos' || String(item.key || '').indexOf('agent:' + link.id + ':') !== 0) return null;
    var m = (item.title === 'Reply ready' ? RESULT_READY : RESULT_DONE).exec(String(item.line || ''));
    return m ? [m[1].toLowerCase(), link.id] : null;
  }
  // 7.0.52 (Miles 14:52): Back from a reader that Open result opened returns to this chat where he tapped, not to the
  // newest line (the chat follows the newest line whenever it is opened). Page memory for that one trip: the tapped
  // card and its distance from the top of the view. It is used by the next opening of this chat at this same address,
  // and dropped when he goes anywhere but that reader first, or after 30 minutes. Any other way into a reader is as
  // before.
  var RETURN_MS = 30 * 60000, RETURN_LISTENED = false;
  function routeKey(r) { return r ? r.pane + '/' + (r.args || []).join('/') : ''; }
  function rememberReturn(item, reader) {
    var el = C.host && C.host.querySelector('[data-item-id="' + String(item.id).replace(/["\\]/g, '') + '"]');
    var top = el && el.getBoundingClientRect ? el.getBoundingClientRect().top : null;
    C.returnTo = { key: routeKey(W.parseRoute()), reader: routeKey({ pane: 'sessions', args: reader }), item: item.id,
      top: typeof top === 'number' && isFinite(top) ? top : null, at: Date.now() };
    if (W.onRoute && !RETURN_LISTENED) {
      RETURN_LISTENED = true;
      W.onRoute(function (r) { var R = C.returnTo, k = routeKey(r); if (R && k !== R.key && k !== R.reader) C.returnTo = null; });
    }
  }
  // The placement is pending until one of these, whichever comes first: the card is put back (showFocusItem); the card
  // is gone (paintFeed: the newest line, quietly); the chat is asked for another card; his own scroll, touch or key
  // (watchTail intent: his scroll always wins); or RETURN_PLACE_MS without the card drawn. The last three drop the whole
  // return, so nothing moves the page later by itself.
  var RETURN_PLACE_MS = 10000;
  function dropReturn() { C.focusTop = null; if (C.focusQuiet) { C.focusItem = ''; C.focusQuiet = false; } }
  function returnPending() {
    var f = C.focusTop;
    // Asked for another card: only the return's own state goes; that card stays asked for.
    if (f && f.item !== C.focusItem) { C.focusTop = null; C.focusQuiet = false; f = null; }
    else if (f && Date.now() - f.at > RETURN_PLACE_MS) { dropReturn(); f = null; }
    return !!f;
  }
  function takeReturn(route) {
    var R = C.returnTo;
    C.returnTo = null;
    if (!R || routeKey(route) !== R.key || Date.now() - R.at > RETURN_MS) return false;
    C.focusItem = R.item; C.focusTop = typeof R.top === 'number' ? { item: R.item, top: R.top, at: Date.now() } : null; C.focusQuiet = true;
    return true;
  }
  // 7.0.52 (Miles 14:52): a Reply ready card is headed by its session's name, the provider staying in the line under it
  // ("Claude has a reply ready."). The name is read on this page from the session list the shell already keeps
  // (W.sessionList, the same rows the Sessions pane shows), the session found by the provider and id Open result opens.
  // The stored item keeps "Reply ready": the name never enters the feed journal or the timeline COS reads. Plain text.
  // No name known (not in the list, or the list not read yet): the card says "Reply ready" as before.
  var REPLY_READY = 'Reply ready';
  function replySessionName(item) {
    if (item.title !== REPLY_READY || !Array.isArray(C.sessionRows)) return '';
    var at = resultSession(item, (item.links || []).filter(function (l) { return l && l.kind === 'session'; })[0]);
    if (!at) return '';
    for (var i = 0; i < C.sessionRows.length; i++) {
      var r = C.sessionRows[i] || {}, id = String(r.session_id || r.id || '').replace(/^(claude|codex|cursor):/, '').toLowerCase();
      // The Sessions list's own title rule (app.js sxTitle): a COS rename, else the agent's label, else its custom title.
      if (r.provider === at[0] && id === at[1].toLowerCase()) return clip(String(r.title_override || r.display_label || r.custom_title || '').replace(/\*\*|`/g, ''), 80);
    }
    return '';
  }
  // One read of the list when a Reply ready card is in the chat, at most once a minute (a cached list is reused).
  var namesReadAt = 0;
  function wantReplyNames() {
    if (!W.sessionList || Date.now() - namesReadAt < 60000) return;
    if (!(C.items || []).some(function (it) { return it && it.title === REPLY_READY; })) return;
    namesReadAt = Date.now();
    W.sessionList(60000).then(function (d) {
      if (!d || !Array.isArray(d.sessions)) return;
      C.sessionRows = d.sessions;
      paintFeed(false);
    }, function () {});
  }
  // ── Reply ready, one row per session (7.0.53 Part A: Miles 20:52 on F1's partR "a1" frames, the lead's build order) ──
  // The session speaks: its name (a link to it), provider, short id, how many replies and when; then its reply in plain
  // words, three lines until he opens it. One row per session, the newest reply shown and the rest under "N earlier
  // replies", opened in place. A row on the thread's hairline, no card. The server's newer items carry the words
  // (excerpt), the time the turn ended (turnAt) and, grouped, a count and earlier replies; an item from before carries
  // none, so the page groups those itself and says the words are in the session. Nothing about the stored item changes:
  // its title, line, banners, lens and what COS reads stay "Reply ready". Plain text throughout: no Markdown, no links.
  var RR_WHO = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor' };
  var RR_EARLIER_MAX = 5, RR_OLD = 'This reply came before COS kept reply text. Open the session to read it.';
  // A newer item with no words (Cursor's observer keeps none, S1 21:0x): not "before", just not here.
  var RR_NOTEXT = 'Open the session to read the reply.';
  var RR_APPROVAL = 'It asked for approval. Approve it in Sessions, where the request card is.';
  function rrSession(item) {
    var l = (item.links || []).filter(function (x) { return x && x.kind === 'session'; })[0];
    var at = resultSession(item, l);
    return at ? { provider: at[0], id: at[1], link: l } : null;
  }
  // Reply ready items that name their session, grouped by provider and id, oldest first in each group; the order of the
  // groups is the order their newest reply came in.
  function rrGroups(items) {
    var by = {}, out = [];
    (items || []).forEach(function (it) {
      if (!it || it.archived || it.title !== REPLY_READY || it.source !== 'cos') return;
      var s = rrSession(it);
      if (!s) return;
      var k = s.provider + '|' + String(s.id).toLowerCase();
      if (!by[k]) { by[k] = { key: k, provider: s.provider, id: s.id, items: [] }; out.push(by[k]); }
      by[k].items.push(it);
    });
    out.forEach(function (g) {
      g.items.sort(function (a, b) { return String(a.createdAt).localeCompare(String(b.createdAt)); });
      g.newest = g.items[g.items.length - 1];
    });
    return out;
  }
  function rrText(v) { return typeof v === 'string' ? v.replace(/\r\n?/g, '\n').trim() : ''; }
  function rrWhen(it) { return it.turnAt || it.createdAt; }
  function rrTitle(g) {
    var l = rrSession(g.newest).link, lab = l && typeof l.label === 'string' ? l.label.replace(/\*\*|`/g, '').replace(/\s+/g, ' ').trim() : '';
    return lab && lab !== 'Session' ? clip(lab, 80) : replySessionName(g.newest) || REPLY_READY;
  }
  function rrCount(g) { var n = Number(g.newest.count); return Math.max(Number.isInteger(n) && n > 0 ? n : 0, g.items.length); }
  // Earlier replies, newest first: the server's own list on the newest item, then any older items of the group.
  function rrEarlier(g) {
    var list = [], seen = {};
    (Array.isArray(g.newest.earlier) ? g.newest.earlier : []).forEach(function (e) {
      if (!e || typeof e !== 'object') return;
      var at = typeof e.at === 'string' ? e.at : '';
      if (at && seen[at]) return;
      if (at) seen[at] = 1;
      list.push({ at: at, text: rrText(e.excerpt) });
    });
    g.items.slice(0, -1).reverse().forEach(function (it) {
      var at = String(rrWhen(it) || '');
      if (at && seen[at]) return;
      if (at) seen[at] = 1;
      list.push({ at: at, text: rrText(it.excerpt) });
    });
    return list;
  }
  function rrParas(text) {
    return text.split(/\n{2,}/).map(function (p) { return '<p>' + esc(p.trim()) + '</p>'; }).join('');
  }
  // The session row on the shell's list, when it is there: whether it waits on an approval now.
  function rrRow(g) {
    if (!Array.isArray(C.sessionRows)) return null;
    for (var i = 0; i < C.sessionRows.length; i++) {
      var r = C.sessionRows[i] || {}, id = String(r.session_id || r.id || '').replace(/^(claude|codex|cursor):/, '').toLowerCase();
      if (r.provider === g.provider && id === String(g.id).toLowerCase()) return r;
    }
    return null;
  }
  // X1 01:0x: a list row's `state` is running or recent; waiting is in agent_state (routes/agent-sessions.ts toEntry,
  // lib/session-state-derive.ts derivedRowFields). The tests build their rows from derivedRowFields for that reason.
  function rrNeedsApproval(g) { var r = rrRow(g); return !!(r && r.agent_state === 'waiting' && (r.waiting_kind === 'permission' || r.waiting_kind === 'plan')); }
  function rrHtml(g) {
    var it = g.newest, n = rrCount(g), open = !!(C.rrOpen && C.rrOpen[g.key]);
    var short = String(g.id).slice(0, 8), when = aboutAgo(rrWhen(it));
    var meta = esc(RR_WHO[g.provider]) + ', <span class="rr-id">' + esc(short) + '</span>' + (n > 1 ? ', ' + n + ' replies' : '') + (when ? ', ' + esc(when) : '');
    var said = rrText(it.excerpt);
    // Closed: the whole reply as one block clamped to three lines, its paragraphs kept as line breaks (Codex 3712d0a4 P2:
    // a clamp per paragraph let a long reply fill the screen). Open: its paragraphs.
    var saidHtml = said ? '<div class="rr-said' + (open ? '' : ' clip') + '" data-cos="rr-more" data-rr="' + esc(g.key) + '" role="button" tabindex="0" aria-expanded="' + (open ? 'true' : 'false') + '">' + (open ? rrParas(said) : '<p>' + esc(said.replace(/\n{2,}/g, '\n')) + '</p>') + '</div>'
      : '<div class="rr-said"><p class="rr-tert">' + esc(it.turnAt ? RR_NOTEXT : RR_OLD) + '</p></div>';
    var earlier = '';
    if (open && n > 1) {
      var list = rrEarlier(g), shown = list.slice(0, RR_EARLIER_MAX), more = n - 1 - shown.length;
      earlier = '<div class="rr-earlier">' + shown.map(function (e) {
        return '<div class="rr-e"><span class="rr-e-when">' + esc(aboutAgo(e.at) || '') + '</span><span class="rr-e-said">' + (e.text ? esc(clip(e.text, 240)) : '<span class="rr-tert">' + esc(RR_OLD) + '</span>') + '</span></div>';
      }).join('') + (more > 0 ? '<div class="rr-e"><span class="rr-e-when"></span><span class="rr-tert">' + more + ' more in the session</span></div>' : '') + '</div>';
    }
    var approval = rrNeedsApproval(g);
    var foot = '<div class="rr-foot">' +
      '<button type="button" class="' + (approval ? 'cx-btn primary' : 'link-btn rr-go') + '" data-cos="rr-open" data-rr="' + esc(g.key) + '">Open the session</button>' +
      (n > 1 ? '<button type="button" class="link-btn rr-count" data-cos="rr-more" data-rr="' + esc(g.key) + '" aria-expanded="' + (open ? 'true' : 'false') + '">' + (open ? 'Hide earlier replies' : (n - 1) + ' earlier ' + (n - 1 === 1 ? 'reply' : 'replies')) + '</button>' : '') +
      // 7.0.53: Answer, only where it works (the shared gates are on this page) and never while the session waits on an
      // approval (X1: no approve or deny from the thread; the line above says where).
      (rrAnswerOn() && !approval ? '<button type="button" class="link-btn rr-answer-go" data-cos="rr-answer" data-rr="' + esc(g.key) + '" aria-expanded="' + (C.ans.key === g.key ? 'true' : 'false') + '">Answer</button>' : '') +
      '</div>' + (rrAnswerOn() && !approval && C.ans.key === g.key ? '<div class="rr-answer-slot" data-rr-answer-slot="' + esc(g.key) + '"></div>' : '');
    return '<div class="rr" data-rr-row="' + esc(g.key) + '" data-item-id="' + esc(it.id) + '">' +
      '<span class="rr-glyph" aria-hidden="true"><svg class="icon"><use href="#i-sessions"/></svg></span><div class="rr-main">' +
      '<div class="rr-who"><button type="button" class="rr-name" data-cos="rr-open" data-rr="' + esc(g.key) + '">' + esc(rrTitle(g)) + '</button><span class="rr-meta">' + meta + '</span></div>' +
      saidHtml + earlier + (approval ? '<p class="rr-status">' + esc(RR_APPROVAL) + '</p>' : '') + foot + '</div></div>';
  }
  function rrFind(key) { return rrGroups(C.items).filter(function (g) { return g.key === key; })[0] || null; }
  // Open the session from its row: the reader of that session, and Back returns here (as Open result does).
  function rrOpen(key) {
    var g = rrFind(key);
    if (!g) return;
    var at = [g.provider, g.id];
    rememberReturn(g.newest, at);
    W.go('sessions', at);
  }
  // `which` is the control he used: 'words' (the reply itself) or 'count' ("N earlier replies"). The feed is drawn again,
  // so focus goes back to that control in the new row, without scrolling (Codex 3712d0a4 P2: Space then scrolled the page).
  function rrToggle(key, which) {
    if (!rrFind(key)) return;
    C.rrOpen = C.rrOpen || {};
    if (C.rrOpen[key]) delete C.rrOpen[key]; else C.rrOpen[key] = 1;
    paintFeed(false);
    if (!which || !C.host) return;
    var row = C.host.querySelector('[data-rr-row="' + String(key).replace(/["\\]/g, '') + '"]');
    var el = row && row.querySelector(which === 'count' ? '.rr-count' : '.rr-said[data-cos="rr-more"]');
    if (el && el.focus) { try { el.focus({ preventScroll: true }); } catch (_e) { el.focus(); } }
  }
  // ── the Answer box (7.0.53; the lead's 23:5x: the smaller box first; X1_thread_reply_authority.md) ──
  // Answer on a Reply ready row opens an EMPTY box under that row, addressed to that one session ("To <name>, Claude,
  // <short id>"). Its Send is the reader's message-only send, through the shared gates (sessionKit.gates, written once
  // from the reader's): the same act as the Sessions composer, by the same route, to the session the row names. The COS
  // model never sees it, and nothing from the reply's text goes with it: no prefill, no chips, plain words as he wrote
  // them. One box at a time; the words of a closed box stay for that session while the page is open. The box is one
  // element kept across the feed's repaints (moved into the row's new slot, never rebuilt), so his words, caret and the
  // gates' state never jump, and the feed is not drawn again while he types in it.
  var RR_SEND = 'Send as message only';
  var RR_PLACEHOLDER = 'Message this session';
  var RR_HOLD = 'COS is still answering in this session. Send again when it finishes; it will not post twice. Or open the session, where it sends on its own.';
  var RR_UNCHECKED = 'COS could not check whether this session is waiting on an approval. Your words are still here; send again in a moment.';
  C.ans = { key: '', node: null };
  C.ansS = {};
  C.ansDraft = {};
  function rrKit() { var k = W.sessionKit; return k && k.gates && typeof k.gates.send === 'function' && typeof k.session === 'function' ? k : null; }
  function rrAnswerOn() { return !!rrKit(); }
  function rrAnswerEl(r) { return r && C.ans.key && C.ans.key === r.rrKey ? C.ans.node : null; }
  function rrSafeKey(key) { return String(key).replace(/["\\]/g, ''); }
  // His own tap (Answer on another row, Close) draws the feed even with focus in the box: the never-under-the-finger
  // rule is for the feed's own repaints.
  // And it never moves him (Q1): rrAnswer stops "following the newest line" before it paints, so paintFeed takes its own
  // keepPlace path (the first card he can see is held) and never scrolls to the end for a box opening or closing.
  function rrPaintNow() { C.paintTap = true; try { paintFeed(false); } finally { C.paintTap = false; } }
  var RR_VIEW = {
    status: function (r, text, kind) { r.note = { text: text || '', kind: kind || '' }; rrAnswerPaint(r); },
    // Sent, or waiting in line: the status line set right after says which, in the gates' own words.
    pending: function () {},
    clear: function (r, text) {
      var said = String(text).trim(), n = rrAnswerEl(r), box = n && n.querySelector('[data-cos-rr-input]');
      if (box && box.value.trim() === said) { box.value = ''; if (W.autoGrow) W.autoGrow(box); }
      if (String(C.ansDraft[r.rrKey] || '').trim() === said) delete C.ansDraft[r.rrKey];
      // The next message is another draft, with a key of its own.
      if (r.draft && String(r.draft.text).trim() === said) r.draft = null;
    },
    verdict: function (r) { rrAnswerPaint(r); },
    stateChanged: function (r) { rrAnswerPaint(r); },
    // The thread does not hold a message for later (the reader does): it says so, and the words stay in the box.
    hold: function (r) { RR_VIEW.status(r, RR_HOLD, 'error'); },
    watch: function (r, bindingId, key) { var K = rrKit(); if (K) K.gates.watch(r, bindingId, key); },
    queue: function () {},
    // The watch lives while the box is open (Q1): Close stops it.
    live: function (r) { return C.ans.key === r.rrKey && C.ansS[r.rrKey] === r; },
    sending: function (r, on) {
      var n = rrAnswerEl(r); if (!n) return;
      Array.prototype.forEach.call(n.querySelectorAll('button'), function (b) { b.disabled = !!on; });
      var box = n.querySelector('[data-cos-rr-input]'); if (box) box.readOnly = !!on;
    }
  };
  function rrSessionFor(g) {
    var K = rrKit();
    if (!C.ansS[g.key]) { C.ansS[g.key] = K.session(g.provider, g.id, RR_VIEW); C.ansS[g.key].rrKey = g.key; }
    return C.ansS[g.key];
  }
  function rrAnswerNode(g) {
    var id = 'rr-a-' + rrSafeKey(g.key).replace(/[^a-z0-9]/gi, '-');
    var f = document.createElement('form');
    f.className = 'rr-answer cmp-shell';   // 7.0.115: one pill row, no Hide keyboard
    // One box at a time, so these ids are unique: the phone composer finds the box by them (prefix 'rr').
    f.id = 'rr-form';
    f.setAttribute('data-cos-rr-answer', g.key);
    f.innerHTML = '<p class="rr-to cmp-wide" id="' + id + '-to">To <strong><bdi>' + esc(rrTitle(g)) + '</bdi></strong>, ' + esc(RR_WHO[g.provider]) + ', <span class="rr-id">' + esc(String(g.id).slice(0, 8)) + '</span></p>' +
      '<textarea class="rr-input cmp-field" id="rr-input" rows="2" data-cos-rr-input="' + esc(g.key) + '" aria-labelledby="' + id + '-to" placeholder="' + esc(RR_PLACEHOLDER) + '"></textarea>' +
      '<p class="rr-caution hidden cmp-wide" data-rr-caution></p>' +
      '<div class="rr-verdict cmp-wide" data-rr-verdict></div>' +
      '<p class="rr-note cmp-wide" data-rr-note role="status" aria-live="polite"></p>' +
      '<div class="rr-answer-actions cmp-row"><button type="button" class="link-btn cmp-icon cmp-i-x" data-cos="rr-answer-close" data-rr="' + esc(g.key) + '" aria-label="Close">Close</button>' +
      '<button type="submit" class="cx-btn cmp-go" id="rr-send" data-rr-send>' + esc(RR_SEND) + '</button></div>';
    if (W.sendActSync) W.sendActSync(f.querySelector('[data-rr-send]'));
    var box = f.querySelector('[data-cos-rr-input]');
    if (box) box.value = C.ansDraft[g.key] || '';
    return f;
  }
  function rrAnswerPaint(r) {
    var K = rrKit(), n = rrAnswerEl(r); if (!K || !n) return;
    var key = r.rrKey, note = n.querySelector('[data-rr-note]'), slot = n.querySelector('[data-rr-verdict]'), caution = n.querySelector('[data-rr-caution]');
    // Where the reader offers Fork, the thread offers the session itself (a fork is the reader's).
    var open = '<button type="button" class="cx-btn quiet" data-cos="rr-open" data-rr="' + esc(key) + '">Open the session</button>';
    var html = K.gates.verdictHtml(r, open, ' data-cos="rr-gate" data-rr="' + esc(key) + '"');
    if (slot && slot.getAttribute('data-html') !== html) { slot.innerHTML = html; slot.setAttribute('data-html', html); }
    var line = K.gates.caution(r);
    if (caution) { caution.textContent = line; caution.classList.toggle('hidden', !line); }
    if (note) { note.textContent = (r.note && r.note.text) || ''; note.classList.toggle('error', !!(r.note && r.note.kind === 'error')); }
  }
  // ── the phone key from the box (7.0.53, the second piece): the reader's own phone path (sessionKit.phoneOffer and
  // approvePhone) with this box as its composer. With an enrolled key on the Mac's ts.net name, the box's primary is
  // Send with the key mark, and "Send as message only" stays the plain send. The trip record says it came from the
  // thread, with this row's newest item and its height on screen, so the way back is this row at that height with this
  // box (phoneReturn below). The words wait on the Mac, never in a URL; "Sent from your phone" only from the Mac's turn.
  function rrPhoneOpts(r) {
    return { r: r, prefix: 'rr', from: 'thread',
      live: function () { return C.ans.key === r.rrKey && !!C.ans.node; },
      askCaution: function () { r.cautionAsk = true; r.cautionVia = 'phone'; rrAnswerPaint(r); },
      status: function (text, kind) { RR_VIEW.status(r, text, kind); },
      files: function () { return 'none'; },
      // X1's must-fix: the approval check is fresh at the moment he sends, not the row as it was drawn.
      precheck: function () { return rrFresh(r).then(function (st) { return rrFreshSays(r, st); }); },
      thread: function () {
        var g = rrFind(r.rrKey), row = C.host && C.host.querySelector('[data-rr-row="' + rrSafeKey(r.rrKey) + '"]');
        var top = row && row.getBoundingClientRect ? row.getBoundingClientRect().top : null;
        return g ? { item: g.newest.id, top: top } : null;
      } };
  }
  // ── X1's must-fix (the lead 00:5x): no Answer while the session waits on an approval, checked FRESH at Send. The row's
  // own check is as of when it was drawn; the feed is not drawn again while he types and the session rows are kept up to
  // 60 s, so a permission or plan request that arrived with the box open would leave Send live, and his "yes, go ahead"
  // would park and land after the request settled. So Send (and the key's Send) first reads that one session from the
  // Mac. Waiting on an approval: the row's own line, his words kept, nothing posted. No answer: nothing posted either.
  function rrFresh(r) {
    var K = rrKit();
    if (!K || typeof K.answer !== 'function' || typeof K.path !== 'function') return Promise.resolve('unknown');
    return K.answer(K.path(r.provider, r.id, '?turns=1'), { timeoutMs: 15000 }).then(function (a) {
      var d = a && a.status === 200 && a.body && typeof a.body === 'object' ? a.body : null;
      if (!d) return 'unknown';
      return d.agent_state === 'waiting' && (d.waiting_kind === 'permission' || d.waiting_kind === 'plan') ? 'approval' : 'ok';
    }, function () { return 'unknown'; });
  }
  function rrFreshSays(r, st) {
    if (st === 'approval') { RR_VIEW.status(r, RR_APPROVAL, 'error'); return false; }
    if (st !== 'ok') { RR_VIEW.status(r, RR_UNCHECKED, 'error'); return false; }
    return true;
  }
  function rrPhoneOffer(r) { var K = rrKit(); if (K && typeof K.phoneOffer === 'function' && rrAnswerEl(r)) K.phoneOffer(r, rrPhoneOpts(r)); }
  function rrPhone(key) {
    var K = rrKit(), r = C.ansS[key];
    if (!K || !r || !key || C.ans.key !== key || typeof K.approvePhone !== 'function') return Promise.resolve('');
    return K.approvePhone(rrPhoneOpts(r));
  }
  // A load back from the approval page for a message sent from this thread: the row he left goes back to its height
  // (the 7.0.52 Back placement), and its box opens with his words, through the reader's own restore. Taken once.
  function takePhoneReturn(route) {
    var K = rrKit(), p = !C.phoneBackTaken && K && typeof K.phoneReturn === 'function' && route.args[0] === 'cos' && !route.args[1] ? K.phoneReturn() : null;
    if (!p) return false;
    C.phoneBackTaken = true;
    C.focusItem = p.item; C.focusTop = typeof p.top === 'number' ? { item: p.item, top: p.top, at: Date.now() } : null; C.focusQuiet = true;
    C.phoneBack = { key: p.provider + '|' + String(p.id).toLowerCase() };
    return true;
  }
  // In paintFeed, once the chat is read: the box for that row, before the rows are drawn (so its slot is there).
  function phoneBackOpen() {
    if (!C.phoneBack || C.items === null || C.feedState !== 'ready') return null;
    var g = rrFind(C.phoneBack.key);
    C.phoneBack = null;
    if (!g || !rrKit()) return null;
    var r = rrSessionFor(g);
    C.ans = { key: g.key, node: rrAnswerNode(g) };
    C.phoneBackR = r;
    return r;
  }
  // Where the chat was scrolled (the page below 860 px, the column from 860 px), to put it back on Close.
  function rrScrollNow() {
    var feed = C.host && typeof C.host.querySelector === 'function' ? C.host.querySelector('[data-cos-feed]') : null;
    var sc = innerScroller(feed);
    return sc ? sc.scrollTop : Math.round(window.scrollY || window.pageYOffset || 0);
  }
  function rrAnswer(key) {
    var g = rrFind(key), K = rrKit();
    if (!g || !K) return;
    // A second tap on the same row's Answer keeps the open box and his words (Q1): only focus goes back into it.
    if (C.ans.key !== key) {
      rrAnswerKeep();
      // He is answering this row now, not following the newest line: a later quiet repaint must not scroll to the end.
      if (TAIL) TAIL.following = false;
      var r = rrSessionFor(g);
      // F1 02:3x: the scroll before the box opened; Close puts it back unless he scrolled himself in between.
      var before = rrScrollNow();
      C.ans = { key: key, node: rrAnswerNode(g), before: before, after: before };
      rrPaintNow();
      rrAnswerPaint(r);
      rrPhoneOffer(r);
      // What the session takes right now (the caution, or why it cannot): the reader's own probe, painted here.
      if (!r.probing) K.probe(r);
    }
    var box = C.ans.node && C.ans.node.querySelector('[data-cos-rr-input]');
    if (box && box.focus) { try { box.focus({ preventScroll: true }); } catch (_e) { box.focus(); } }
  }
  // His words in the open box, kept for that session when it closes or another opens.
  function rrAnswerKeep() {
    var box = C.ans.node && C.ans.node.querySelector('[data-cos-rr-input]');
    if (C.ans.key && box) { if (box.value.trim()) C.ansDraft[C.ans.key] = box.value; else delete C.ansDraft[C.ans.key]; }
  }
  function rrAnswerClose(key) {
    if (!key || C.ans.key !== key) return;
    rrAnswerKeep();
    // Close stops the watch now (Q1), not on its next tick.
    var r = C.ansS[key], kit = rrKit(); if (r && kit && typeof kit.gates.stop === 'function') kit.gates.stop(r);
    var was = C.ans, moved = Math.abs(rrScrollNow() - was.after) > 2;
    C.ans = { key: '', node: null };
    rrPaintNow();
    // F1 02:3x (and the last row at 951x539, where the column's scroll clamped 200 px): back to exactly where it was
    // before the box opened, unless he scrolled himself while it was open (then the paint has held his place).
    if (!moved && typeof was.before === 'number') {
      var feed = C.host && C.host.querySelector('[data-cos-feed]');
      var sc = innerScroller(feed);
      if (sc) sc.scrollTop = was.before; else if (Math.round(window.scrollY || 0) !== was.before) window.scrollTo(0, was.before);
    }
    var row = C.host && C.host.querySelector('[data-rr-row="' + rrSafeKey(key) + '"]'), go = row && row.querySelector('.rr-answer-go');
    if (go && go.focus) { try { go.focus({ preventScroll: true }); } catch (_e) { go.focus(); } }
  }
  function rrAnswerSend(key, extra) {
    var K = rrKit(), r = C.ansS[key], n = key && C.ans.key === key ? C.ans.node : null;
    if (!K || !r || !n) return Promise.resolve('');
    var box = n.querySelector('[data-cos-rr-input]'), text = box ? box.value : '';
    // No words: the gates say so, with no read of the Mac.
    if (!String(text).trim()) return K.gates.send(r, text, extra || {});
    if (r.checking || r.sending) return Promise.resolve('busy');
    r.checking = true; RR_VIEW.sending(r, true);
    return rrFresh(r).then(function (st) {
      r.checking = false; RR_VIEW.sending(r, false);
      if (!rrFreshSays(r, st)) return st === 'approval' ? 'approval' : 'unchecked';
      return K.gates.send(r, text, extra || {});
    });
  }
  function rrGate(key, act) {
    var K = rrKit(), r = C.ansS[key];
    if (!K || !r || !key || C.ans.key !== key) return Promise.resolve('');
    // The caution asked on the way to the phone: its Send anyway continues there, as the reader's does.
    if (act === 'caution-send' && r.cautionVia === 'phone') { r.cautionAck = true; r.cautionAsk = false; r.cautionVia = null; rrAnswerPaint(r); return rrPhone(key); }
    if (act === 'caution-cancel') r.cautionVia = null;
    return K.gates.action(r, act, function (extra) { return rrAnswerSend(key, extra); });
  }
  // After the feed is drawn again: the open box goes into its row's new slot, as the same element. No slot (the row
  // went, or its session now waits on an approval): the box closes and keeps his words.
  function rrAnswerPlace(feed, focused) {
    if (!C.ans.key) return;
    var slot = feed.querySelector('[data-rr-answer-slot="' + rrSafeKey(C.ans.key) + '"]');
    if (!slot || !C.ans.node) { rrAnswerKeep(); C.ans = { key: '', node: null }; return; }
    slot.appendChild(C.ans.node);
    if (focused && C.ans.node.contains(focused) && focused.focus) { try { focused.focus({ preventScroll: true }); } catch (_e) { focused.focus(); } }
  }
  function itemHtml(item) {
    if (item.kind === 'drop' || item.kind === 'answer') {
      return '<div class="cc-line you' + (item.kind === 'answer' ? ' answer' : '') + '"' + (item.kind === 'drop' ? ' data-drop-thread="' + esc(item.threadId) + '"' : '') + '><div class="cc-bubble">' + esc(item.line) + '</div>' +
        (item.kind === 'drop' ? fileLinksHtml(item, true) + '<div class="cc-src">' + esc(SOURCE[item.source] || '') + '</div>' : '') + '</div>';
    }
    var quote = item.kind === 'followup' ? (function () { var d = dropOf(item); return d ? '<button type="button" class="cc-quote" data-cos="quote" data-thread="' + esc(item.threadId) + '">Re: ' + esc(clip(d.line, 70)) + '</button>' : ''; })() : '';
    return '<div class="cc-line cos' + (item.state !== 'live' ? ' done' : '') + (item.needsReply && item.state === 'live' ? ' waits' : '') + '" data-item-id="' + esc(item.id) + '">' +
      '<span class="cc-avatar">' + MARK + '</span><div class="cc-card">' + quote +
      (item.title ? '<p class="cc-card-title">' + esc(replySessionName(item) || item.title) + '</p>' : '') +
      '<p class="cc-card-line">' + esc(item.line) + '</p>' + fileLinksHtml(item, false) + actionsHtml(item) + '</div></div>';
  }
  // The finished answer as Markdown, its lens-plain inline lists on their own lines first (structureLensAnswer); while it
  // streams, plain words, so a half-written "**bold" never shows its stars.
  function answerHtml(a) {
    if (a.response) return W.md(W.structureLensAnswer(a.response), true);
    if (!a.partial) return '';
    return '<p>' + esc(a.partial.replace(/\*\*|__|`|^#+\s*/gm, '')).replace(/\n{2,}/g, '</p><p>').replace(/\n/g, '<br>') + '</p>';
  }
  // What was attached to an Ask, as it was sent: the photo itself, or the file's kind and name.
  function sentAttachment(t) {
    var ref = { name: t.name, kind: t.kind, thumb: t.thumb };
    if (t.kind === 'photo' || t.kind === 'video') ref.mediaId = t.mediaId;
    return ref;
  }
  function sentAttsHtml(list) {
    if (!list || !list.length) return '';
    return '<div class="cc-sent-atts">' + list.map(function (t) {
      var preview = W.uploadPreview && W.uploadPreview(t);
      if (preview) return W.mediaCard(preview);
      return '<span class="cc-sent-att" title="' + esc(t.name) + '">' + (t.thumb ? '<img src="' + esc(t.thumb) + '" alt="' + esc(t.name) + '">' : '<svg class="icon" aria-hidden="true"><use href="#i-' + (t.kind === 'video' ? 'video' : 'doc') + '"/></svg>') +
        (t.thumb ? '' : '<span class="cc-sent-name">' + esc(clip(t.name, 22)) + '</span>') + '</span>';
    }).join('') + '</div>';
  }
  function askState(a) {
    return a.status === 'completed' ? 'Answered' : a.status === 'canceled' ? 'Canceled' : a.status === 'failed' || a.status === 'interrupted' ? 'Did not finish' : a.status === 'sending' ? 'Sending' : 'Answering';
  }
  // ── what a running answer is doing, and where a relayed message went (7.0.9) ──
  // Miles 11/08: "It's hard to see when a session is making progress, whereas when you're wearing it on the glasses, we
  // can see the whole audit trail." The steps are the job's own trail (GET /api/query-jobs/:id?trail=1, the lens's
  // data, redacted for secrets on the Mac at the journal), read by the poll this card already runs. While it runs: the
  // newest few, newest last. Once it ends: a quiet "N steps" that opens.
  var TERMINAL = { completed: 1, failed: 1, canceled: 1, interrupted: 1 };
  function askRunning(a) { return !TERMINAL[a.status]; }
  function hasText(a) { return !!(a.response || a.partial); }
  var STEP_VERBS = { read: 'Read', edit: 'Edited', write: 'Edited', bash: 'Ran', search: 'Searched', task: 'Delegated', other: 'Used' };
  var LIVE_STEPS = 6, DONE_STEPS = 40;
  // A path on the Mac shows as its last part only. Paths are not secrets on the Mac, but the web never shows one.
  var MAC_PATH = /(?:~|\/(?:Users|home|private|var|tmp|opt|Volumes|Library|System|Applications|etc))(?:\/[^\s'"`()<>\[\]{},;|]+)+\/?/g;
  function scrubPaths(text) {
    return String(text || '').replace(MAC_PATH, function (p) { var parts = p.replace(/\/+$/, '').split('/'); return parts[parts.length - 1] || 'a file'; });
  }
  function stepText(e) {
    if (!e || typeof e !== 'object') return null;
    if (e.kind === 'tool') {
      var target = clip(scrubPaths(e.target), 90), detail = clip(scrubPaths(e.detail), 60);
      if (target === 'SendMessage') return { kind: 'tool', text: 'Sent a message' + (detail ? ' ' + detail : '') };
      var verb = STEP_VERBS[e.verb] || 'Used';
      return { kind: 'tool', text: (target ? verb + ' ' + target : verb) + (detail ? ' (' + detail + ')' : '') };
    }
    if (e.kind === 'status' && (e.detail || e.needs_action)) return { kind: 'note', text: clip(scrubPaths(e.detail || e.needs_action), 140) };
    if (e.kind === 'prose' && e.text) return { kind: 'prose', text: clip(scrubPaths(e.text), 160) };
    return null;
  }
  function stepsOf(a) {
    var out = [];
    (a.trail || []).forEach(function (e) { var t = stepText(e); if (t && t.text) out.push(t); });
    return out;
  }
  function stepLi(t) { return '<li class="cc-step ' + t.kind + '">' + esc(t.text) + '</li>'; }
  function earlierLi(n) { return n > 0 ? '<li class="cc-step more">' + n + ' earlier ' + (n === 1 ? 'step' : 'steps') + '</li>' : ''; }
  function stepsHtml(a) {
    var steps = stepsOf(a);
    if (!steps.length) return '';
    if (askRunning(a)) {
      var live = steps.slice(-LIVE_STEPS);
      return '<ol class="cc-steps live" aria-label="What COS is doing">' + earlierLi(steps.length - live.length) + live.map(stepLi).join('') + '</ol>';
    }
    var kept = steps.slice(-DONE_STEPS);
    return '<details class="cc-steps-done"' + (a.stepsOpen ? ' open' : '') + '><summary data-cos="steps" data-cid="' + esc(a.cid) + '">' +
      steps.length + (steps.length === 1 ? ' step' : ' steps') + '</summary><ol class="cc-steps">' + earlierLi(steps.length - kept.length) + kept.map(stepLi).join('') + '</ol></details>';
  }

  // Issue 4 (Miles 11/08, Message #465 "Why aren't you responding to the other session?"): an answer that sent a message
  // to another session (SendMessage in its trail) gets that session's reply in that session, never here. The card says
  // where it went, opens that session, and shows its newest reply once the session has answered. Read from the session
  // list the shell already keeps (W.sessionList, cached), refreshed by the live stream and the shell's status read.
  function relaysOf(a) {
    var out = [];
    (a.trail || []).forEach(function (e) {
      if (!e || e.kind !== 'tool' || String(e.target) !== 'SendMessage') return;
      var m = /^to (.+)$/.exec(String(e.detail || '').trim());
      var name = m && m[1] !== 'another session' && m[1] !== 'every session' ? m[1].trim() : '';
      if (out.indexOf(name) < 0) out.push(name);
    });
    return out.slice(-2);
  }
  function rowTitle(r) { return String(r.display_label || r.custom_title || r.title || '').replace(/\s+/g, ' ').trim(); }
  function relayRow(name) {
    if (!name || !Array.isArray(C.sessionRows)) return null;
    var want = name.toLowerCase(), sid = /^session ([0-9a-f]{8})$/i.exec(name);
    for (var i = 0; i < C.sessionRows.length; i++) {
      var r = C.sessionRows[i], id = String(r.session_id || r.id || '').replace(/^(claude|codex|cursor):/, '');
      if (sid ? id.toLowerCase().indexOf(sid[1].toLowerCase()) === 0 : rowTitle(r).toLowerCase() === want || id.toLowerCase() === want) return r;
    }
    return null;
  }
  function msOf(v) { var d = W.toDate(v); return d ? d.getTime() : 0; }
  // The session's newest reply, only once it came after this Ask started.
  function relayReply(r, a) {
    var text = r && String(r.last_reply || '').trim();
    if (!text) return '';
    var at = msOf(r.state_since) || msOf(r.last_activity_at);
    return at && at > (a.at || 0) ? text : '';
  }
  function relayHtml(a) {
    var names = relaysOf(a);
    if (!names.length) return '';
    return '<div class="cc-relays" data-ask-relay>' + names.map(function (name) {
      var r = relayRow(name), title = r ? rowTitle(r) || name : name, reply = relayReply(r, a);
      var id = r ? String(r.session_id || r.id || '').replace(/^(claude|codex|cursor):/, '') : '';
      var where = title ? 'Sent to ' + title + '.' : 'Sent to another session.';
      return '<div class="cc-relay"><p class="cc-relay-line">' + esc(where) + ' Its answer shows in that session, not here.</p>' +
        (reply ? '<p class="cc-relay-reply"><span class="cc-relay-who">' + esc(title || 'The session') + ' replied</span>' + esc(clip(scrubPaths(reply), 400)) + '</p>' :
          askRunning(a) ? '' : '<p class="cc-fine">Its reply shows here when it answers.</p>') +
        '<div class="cc-acts">' + (r ? '<button type="button" class="cx-btn" data-cos="open-session" data-provider="' + esc(r.provider || 'claude') + '" data-sid="' + esc(id) + '">Open session</button>'
          : '<button type="button" class="cx-btn quiet" data-cos="open-sessions">Open Sessions</button>') + '</div></div>';
    }).join('') + '</div>';
  }
  function relayPending(a) {
    if (!relaysOf(a).length || Date.now() - (a.at || 0) > 2 * 3600000) return false;
    return relaysOf(a).some(function (n) { var r = relayRow(n); return !relayReply(r, a); });
  }
  var relayHooked = false;
  function loadRelayRows(maxAgeMs) {
    if (!W.sessionList) return;
    W.sessionList(maxAgeMs).then(function (d) {
      if (!d || !Array.isArray(d.sessions)) return;
      C.sessionRows = d.sessions;
      C.asks.forEach(function (x) { if (relaysOf(x).length) paintRelay(x); });
    }, function () {});
  }
  // No loop of its own: the first read when a relay shows up, then the live stream's frames and the shell's status read.
  function watchRelays(a) {
    if (!relaysOf(a).length || a.relayWatched) return;
    a.relayWatched = true;
    loadRelayRows(15000);
    if (!relayHooked && W.live && typeof W.live.on === 'function') {
      relayHooked = true;
      W.live.on(function () { if (C.asks.some(relayPending)) loadRelayRows(15000); });
    }
  }
  function paintRelay(a) {
    var el = document.querySelector('[data-ask="' + a.cid + '"]');
    var box = el && el.querySelector('[data-ask-relay-slot]');
    if (!box) return;
    var html = relayHtml(a);
    if (box.getAttribute('data-html') !== html) { box.innerHTML = html; box.setAttribute('data-html', html); }
  }
  // Issue 2 (Message #463 said "Answered" over "COS is answering"): a finished Ask with no words. The card used to read
  // "no words yet" as "still answering". Now it reads the turn from Messages once (the answer may have reached Messages
  // after this card's last read), and if Messages has no words either, says so, with its steps and where it sent things.
  function emptyAnswerHtml(a) {
    if (a.recovering) return '<span class="cc-wait">Reading the answer from Messages.</span>';
    if (relaysOf(a).length) return '';
    return '<span class="cc-wait">COS finished without a written answer.' + (stepsOf(a).length ? ' What it did is under steps.' : '') + '</span>';
  }
  var REPLY_SOURCE_PREVIEWS = new Map();
  function replySourceKey(e) {
    if (!e || e.status !== 'completed' || e.kind !== 'chat' || typeof e.clientJobId !== 'string' ||
        e.id !== 't:' + e.clientJobId || !Number.isInteger(e.generation) || e.generation < 1 ||
        !Array.isArray(e.sources) || !e.sources.some(function (s) { return s && s.kind === 'file'; })) return '';
    return e.id + '|' + e.generation;
  }
  function pinnedReplyExtras(t, entry, answerText) {
    var whole = entry && Object.prototype.hasOwnProperty.call(C.hist.full, entry.id);
    var text = answerText || (whole ? C.hist.full[entry.id] : entry && entry.answer) || '';
    var truncated = !answerText && !whole && entry && entry.full !== true && !!text && (entry.answerChars == null || entry.answerChars > text.length);
    var key = replySourceKey(entry), saved = key && REPLY_SOURCE_PREVIEWS.get(key);
    if (!saved || !saved.owner || t.previewsOff === true) return W.replyExtrasHtml(t, { inspect: !!key, answerText: text, truncated: truncated });
    var other = (Array.isArray(t.sources) ? t.sources : []).filter(function (s) { return s && s.kind !== 'file'; }).slice(0, 7);
    var sources = saved.sources.slice(0, 8 - other.length).concat(other);
    return W.replyExtrasHtml({ sources: sources, resultCard: t.resultCard }, { owner: saved.owner, inspect: true, answerText: text, truncated: truncated });
  }
  function askReplyExtras(a) {
    if (a.status !== 'completed' || !W.replyExtrasHtml) return '';
    var extras = a.replyExtras || {};
    // The finished Ask stays in this feed while its saved history entry is hidden. Only its own job generation can
    // supply the history evidence, including when the user has just retried an older generation of the same chat.
    var entry = a.threadOnly && a.cid && Number.isInteger(a.gen) && C.hist.entries.find(function (e) {
      return e.id === 't:' + a.cid && e.kind === 'chat' && e.status === 'completed' && e.clientJobId === a.cid && e.generation === a.gen;
    });
    return pinnedReplyExtras(entry ? {
      sources: extras.sources || entry.sources, resultCard: extras.resultCard || entry.resultCard,
      previewsOff: extras.previewsOff === true || entry.previewsOff === true
    } : extras, entry, a.response);
  }
  function recoverAnswer(a) {
    if (a.recovered || a.recovering) return Promise.resolve();
    a.recovered = true;
    if (!a.no) return Promise.resolve();
    a.recovering = true;
    paintAsk(a);
    return api('/api/sessions/today/all-messages?limit=100').then(function (d) {
      var list = (d && d.messages) || [];
      for (var i = list.length - 1; i >= 0; i--) {
        var t = list[i], no = t.no != null ? t.no : t.globalMsgNum;
        if (Number(no) === Number(a.no) && (!a.sessionId || !t.sessionId || t.sessionId === a.sessionId)) {
          if (typeof t.text === 'string' && t.text.trim()) {
            a.response = t.text;
            if (a.sessionId && a.sessionId === t.sessionId) takeReplyExtras(a, t);
          }
          break;
        }
      }
    }, function () {}).then(function () { a.recovering = false; paintAsk(a, true); });
  }
  // 7.0.39 candidate 2: a thread-only chat has no number, and its card reads as the thread's own (COS, his time).
  function askTitle(a) { return a.threadOnly ? 'COS' : a.no ? 'Message #' + a.no : 'Asking COS'; }
  function askHtml(a, linked) {
    var running = a.status === 'sending' || a.status === 'queued' || a.status === 'running';
    var title = askTitle(a);
    var body = answerHtml(a);
    // "COS is answering" only while it is; a finished Ask with no words says so (issue 2).
    if (!body) body = a.status === 'completed' ? emptyAnswerHtml(a) : askRunning(a) ? '<span class="cc-wait">' + (a.threadOnly ? 'COS is answering.' : 'COS is answering. It also lands in Messages on the glasses.') + '</span>' : '';
    var acts = '';
    if (running && a.jobId) {
      acts = (C.caps && C.caps.steer && a.steerable !== false ? '<button type="button" class="link-btn cc-text-btn" data-cos="steer" data-cid="' + a.cid + '">Steer</button>' : '') +
        '<button type="button" class="link-btn cc-text-btn" data-cos="cancel" data-cid="' + a.cid + '">Cancel</button>';
    } else if (a.status === 'completed' && a.no) {
      acts = '<button type="button" class="cx-btn primary" data-cos="open-msg" data-no="' + a.no + '">Open in Messages</button>';
    } else if ((a.status === 'failed' || a.status === 'interrupted') && a.jobId && !a.retried && !a.prepDraftId) {
      acts = a.againBlocked
        ? '<button type="button" class="cx-btn" disabled aria-disabled="true">Ask again</button><span class="cc-fine">' + esc(a.againBlocked) + '</span>'
        : '<button type="button" class="cx-btn primary" data-cos="again" data-cid="' + a.cid + '">Ask again</button>';
    }
    // A drop that became a question already shows its words as the drop: only the answer card is added.
    return (linked ? '' : '<div class="cc-line you"><div class="cc-bubble">' + esc(a.query) + '</div>' + sentAttsHtml(a.atts) + '<div class="cc-src">' + (a.threadOnly ? esc(clockOnly(new Date(a.at).toISOString())) : a.replyKey ? 'Replied on the web' : 'Asked on the web') + '</div></div>') +
      '<div class="cc-line cos" data-ask="' + a.cid + '" data-reply-generation="' + (a.gen || 1) + '"><span class="cc-avatar">' + MARK + '</span><div class="cc-card">' +
      '<p class="cc-card-title"><span data-ask-title>' + esc(title) + '</span><span class="cx-time" data-ask-state>' + esc(askState(a)) + '</span></p>' +
      '<div class="cc-answer md" data-ask-body>' + body + '</div>' +
      '<div data-ask-extras>' + askReplyExtras(a) + '</div>' +
      '<div class="cc-steps-slot" data-ask-steps>' + stepsHtml(a) + '</div>' +
      '<div data-ask-relay-slot>' + relayHtml(a) + '</div>' +
      (a.error ? '<p class="cc-fine warn">' + esc(a.error) + '</p>' : '') +
      (a.againError ? '<p class="cc-fine warn">' + esc(a.againError) + '</p>' : '') +
      '<div class="cc-acts" data-ask-acts>' + acts + '</div>' +
      (a.steering ? '<form class="cc-steer cmp-shell" data-cos-steer="' + a.cid + '"><input class="field cmp-field" type="text" maxlength="2000" placeholder="Steer the answer" aria-label="Steer the answer"><button type="submit" class="cx-btn cmp-go">Send</button></form>' : '') +
      '</div></div>';
  }
  function paintFeed(stick) {
    var feed = C.host && C.host.querySelector('[data-cos-feed]');
    if (!feed) return;
    wantReplyNames();
    // Never rebuild under the finger: a focused steer box or an open Move list keeps the lines as they are. 7.0.53: the
    // Answer box's words too (a TEXTAREA).
    if (!C.paintTap && document.activeElement && feed.contains(document.activeElement) && /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) return;
    var html;
    if (C.items === null && C.feedState !== 'error') html = W.skeletonRows(3);
    else if (C.feedState === 'error' && C.items === null) html = '<div class="cx-notice warn"><span>' + esc(C.feedError) + '</span></div><button type="button" class="cx-btn quiet" data-cos="retry">Try again</button>';
    else {
      // 7.0.9: a question asked 7 days ago or more (the server marks it `archived`) lives under older questions.
      // 7.0.53 Part A: Reply ready items are one row per session, at its newest reply; every item of a group counts as
      // drawn, so the history never adds a note for one folded into its row.
      phoneBackOpen();
      var groups = rrGroups(C.items), inRow = {};
      groups.forEach(function (g) { g.items.forEach(function (it) { inRow[it.id] = 1; }); });
      var rows = (C.items || []).filter(function (it) { return !it.archived && !inRow[it.id]; }).map(function (it) { return { at: it.createdAt, html: itemHtml(it) }; });
      groups.forEach(function (g) { rows.push({ at: g.newest.createdAt, html: rrHtml(g) }); });
      C.asks.forEach(function (a) { if (!a.replyKey) rows.push({ at: new Date(a.at + (a.dropId ? 1 : 0)).toISOString(), html: askHtml(a, !!a.dropId) }); });
      // 7.0.39: the thread's history, its chats in time with the rest; one this page is still showing as an Ask is drawn once.
      var hist = historyOn();
      if (hist) {
        var live = {}; C.asks.forEach(function (a) { live['t:' + a.cid] = 1; });
        // 7.0.41 candidate 3: a notification whose own card is in this chat (or in the open older questions) is that card;
        // its note would say it twice.
        var cards = {};
        (C.items || []).forEach(function (it) { if (!it.archived) cards[it.id] = 1; });
        if (C.archiveOpen && C.archive) C.archive.forEach(function (it) { cards[it.id] = 1; });
        C.hist.entries.forEach(function (e) {
          if (live[e.id]) return;
          if (/^b:/.test(e.id)) { if (!(e.kind === 'notification' && e.ref && cards[e.ref.id])) rows.push({ at: e.at, html: noteHtml(e) }); return; }
          rows.push({ at: e.at, html: histHtml(e) });
        });
        rtGapRows().forEach(function (g) { rows.push(g); });
      }
      // 7.0.52: Ask mode's earlier asks from today's web conversation, as history cards; a number an Ask on this page
      // shows is that Ask. With any drawn, the chat takes the history's day lines.
      var back = !hist && !dropOn() ? backShown() : [];
      back.forEach(function (e) { rows.push({ at: e.at, html: histHtml(e) }); });
      var backTop = !hist && !dropOn() ? backTopLine() : '', days = hist || back.length > 0;
      rows.sort(function (a, b) { return String(a.at).localeCompare(String(b.at)); });
      var older = archiveHtml();
      html = rows.length || older || backTop || (hist && (C.hist.older || C.hist.state === 'error')) ? (hist ? histTopHtml() : backTop) + older + (days ? withDays(rows) : rows.map(function (r) { return r.html; }).join(''))
        : dropOn() ? '<p class="cc-empty">Nothing here yet. Ask COS something, or drop a thought and COS files it.</p>'
          : '<p class="cc-empty">Ask COS anything. Attach photos or files with the clip.</p>';
    }
    var scroller = scrollerOf(feed);
    var atBottom = scroller ? scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 80 : true;
    // A poll can replace an earlier answer with a longer one. Hold the visible card, just as older pagination does.
    // Not while Back from Open result is putting the tapped card back (C.focusTop): keepPlace would hold whatever card
    // was first on screen and scroll the restore straight back out (F1 16:3x, WebKit: folded Duo 742 px to 0). Only for
    // that one placement of that one card: showFocusItem clears C.focusTop when it places it, and the offset names its
    // card, so if the chat is asked for another card first, neither the skip nor the offset applies (Q1 16:4x).
    if (!stick && (TAIL ? !TAIL.following : !atBottom) && !PLACING && !returnPending()) {
      keepPlace(function () { paintFeed(false); }, true);
      return;
    }
    var focused = C.ans.node && document.activeElement && C.ans.node.contains(document.activeElement) ? document.activeElement : null;
    replaceChatReplies(feed, '<div data-cos-content>' + html + '</div>');
    rrAnswerPlace(feed, focused);
    // The box opened for the way back from the phone, once it is in the page (a held paint may have drawn it first).
    var backR = C.phoneBackR;
    if (backR && rrAnswerEl(backR)) { C.phoneBackR = null; rrAnswerPaint(backR); rrPhoneOffer(backR); var bkit = rrKit(); if (bkit && !backR.probing) bkit.probe(backR); }
    if (historyOn()) paintTrim(feed);
    watchTail(feed);
    if (stick) followLatest();
    else if (TAIL && TAIL.following && !PLACING) { scrollToEnd(feed); queueTail(); }
    observeTail();
    // A note's link asked for a notification card that was filed under the older questions: once they are read, go to it.
    if (C.focusItem && !showFocusItem() && C.focusItem && C.feedState === 'ready') {
      if (C.focusQuiet) { C.focusItem = ''; C.focusTop = null; C.focusQuiet = false; followLatest(); }
      else if (!C.archiveOpen) toggleArchive();
      else if (C.archive !== null) { C.focusItem = ''; W.toast('That notification is no longer kept in this chat.'); followLatest(); }
    }
  }
  // On the folded Duo and in phone focus mode, the workspace owns transcript scrolling.
  function innerScroller(feed) {
    if (wide()) return feed;
    return W.messagesWorkspaceFrame && W.messagesWorkspaceFrame() ? document.getElementById('workspace') : null;
  }
  function scrollerOf(feed) { return innerScroller(feed) || document.scrollingElement; }
  function scrollToEnd(feed) {
    var sc = innerScroller(feed);
    if (sc) sc.scrollTop = sc.scrollHeight;
    else if (W.parseRoute().args[0] === 'cos') window.scrollTo(0, document.body.scrollHeight);
  }
  // Follow the newest line until he chooses to read back. Intrinsic content and dock sizes can settle after paint
  // (fonts, images, streaming, split resizing); a synchronous scroll alone loses the end at each of those changes.
  var TAIL = null, PLACING = false, TAIL_ROUTE_LISTENED = false;
  function stopFollowing() { if (TAIL) { TAIL.following = false; TAIL.active = false; TAIL.routeItem = null; } }
  function tailShown(t) { return TAIL === t && t.active && chatVisible() && W.parseRoute().pane === 'messages'; }
  function queueTail() {
    var t = TAIL;
    if (!t || t.frame || !t.following || !tailShown(t) || !window.requestAnimationFrame) return;
    t.frame = window.requestAnimationFrame(function () { t.frame = 0; if (tailShown(t) && t.following) scrollToEnd(t.feed); });
  }
  function followLatest() {
    if (!TAIL) return;
    TAIL.following = true; TAIL.active = true;
    if (tailShown(TAIL)) scrollToEnd(TAIL.feed);
    queueTail();
  }
  function observeTail() {
    var t = TAIL;
    if (!t || !t.ro) return;
    t.ro.disconnect();
    // The feed itself is fixed height on desktop; observe its intrinsic content too.
    [t.feed, t.feed.querySelector && t.feed.querySelector('[data-cos-content]'), C.host.querySelector('[data-cos-form="chat"]')].forEach(function (el) { if (el) t.ro.observe(el); });
  }
  // A malformed Safari viewport can leave the page panned beyond the layout viewport. Its sticky bottom then
  // crosses the history being read. Use the question footer's safe fallback until a valid reading returns.
  function fitComposerViewport() {
    var form = C.host && C.host.querySelector('[data-cos-form="chat"]');
    if (!form || !form.classList) return;
    var v = W.viewportFit ? W.viewportFit() : null;
    form.classList.toggle('cc-vv-lost', !!(v && v.bad && !wide()));
  }
  function watchTail(feed) {
    if (!feed) return;
    fitComposerViewport();
    if (TAIL && TAIL.feed === feed) return;
    if (TAIL) { if (TAIL.ro) TAIL.ro.disconnect(); TAIL.clean.forEach(function (fn) { fn(); }); }
    var t = TAIL = { feed: feed, active: true, following: false, frame: 0, clean: [], ro: null };
    function listen(el, name, fn, capture) {
      if (!el || !el.addEventListener) return;
      var opts = { passive: true, capture: !!capture };
      el.addEventListener(name, fn, opts);
      t.clean.push(function () { if (el.removeEventListener) el.removeEventListener(name, fn, opts); });
    }
    function intent(e) {
      if (!tailShown(t)) return;
      var sourceEnter = e.key === 'Enter' && e.target && e.target.closest && e.target.closest('.reply-sources > summary');
      if (e.type === 'keydown' && !sourceEnter && (!/^(ArrowUp|ArrowDown|PageUp|PageDown|Home|End| )$/.test(e.key) || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target && e.target.tagName))) return;
      t.following = false;
      if (C.focusTop) dropReturn();   // 7.0.52: a pending Back placement never moves him after he has moved himself
    }
    function scrolled() {
      if (!tailShown(t)) return;
      if (t.following) queueTail();
      // A pending programmatic scroll can arrive after touchstart but before the finger moves. Being at the bottom
      // is not renewed consent to follow: that would undo the gesture and pin every later resize back to the end.
      // Read-back intent keeps ownership until Jump to latest (or reopening the chat) explicitly follows again.
    }
    ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (name) {
      listen(feed, name, intent);
      // On a narrow phone the page is the scroller, including gestures on the dock or page gutter.
      listen(window, name, function (e) { if (!wide()) intent(e); });
    });
    listen(feed, 'scroll', scrolled); listen(window, 'scroll', function () { if (!wide()) scrolled(); });
    listen(feed, 'load', queueTail, true); listen(feed, 'loadedmetadata', queueTail, true);
    function viewportChanged() { fitComposerViewport(); queueTail(); }
    listen(window, 'resize', viewportChanged); listen(window, 'pageshow', viewportChanged);
    listen(window.visualViewport, 'resize', viewportChanged); listen(window.visualViewport, 'scroll', viewportChanged);
    listen(document.fonts, 'loadingdone', queueTail);
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(function () { if (TAIL === t) queueTail(); });
    if (typeof ResizeObserver === 'function') t.ro = new ResizeObserver(queueTail);
    if (W.onRoute && !TAIL_ROUTE_LISTENED) {
      TAIL_ROUTE_LISTENED = true;
      W.onRoute(function (r) { if (r && r.pane !== 'messages') stopFollowing(); });
    }
  }
  // A running Ask updates its own card in place, so a poll never rebuilds the chat (or the reader).
  // `inPlace`: repaint this card only, never the chat around it (a late answer from recoverAnswer).
  function paintAsk(a, inPlace) {
    var el = document.querySelector('[data-ask="' + a.cid + '"]');
    if (!el) return a.replyKey ? paintReplyFeed(a.replyKey) : paintFeed(false);
    var running = a.status === 'sending' || a.status === 'queued' || a.status === 'running';
    var title = el.querySelector('[data-ask-title]'); if (title) title.textContent = askTitle(a);
    var st = el.querySelector('[data-ask-state]'); if (st) st.textContent = askState(a);
    var body = el.querySelector('[data-ask-body]'); var text = a.response || a.partial;
    if (body && text && body.getAttribute('data-len') !== String(text.length) + (a.response ? 'r' : '')) { body.innerHTML = answerHtml(a); body.setAttribute('data-len', String(text.length) + (a.response ? 'r' : '')); }
    // No words and no longer running: never leave "COS is answering" under a finished card (issue 2).
    else if (body && !text && !askRunning(a)) { var none = a.status === 'completed' ? emptyAnswerHtml(a) : ''; if (body.getAttribute('data-none') !== none) { body.innerHTML = none; body.setAttribute('data-none', none); body.removeAttribute('data-len'); } }
    if (W.paintReplyExtras) W.paintReplyExtras(el.querySelector('[data-ask-extras]'), askReplyExtras(a));
    var steps = el.querySelector('[data-ask-steps]');
    if (steps) { var sig = (a.trail ? a.trail.length + ':' + (a.trail.length ? a.trail[a.trail.length - 1].trailSeq : 0) : '0') + (askRunning(a) ? 'r' : 'd'); if (steps.getAttribute('data-sig') !== sig) { steps.innerHTML = stepsHtml(a); steps.setAttribute('data-sig', sig); } }
    paintRelay(a);
    if (!running && !inPlace) { if (a.replyKey) paintReplyFeed(a.replyKey); else paintFeed(false); }
  }

  function uploadsPending(k) { return k.atts.some(function (t) { return t.state === 'reading' || t.state === 'uploading'; }); }
  function uploadsFailed(k) { return k.atts.some(function (t) { return t.state === 'failed'; }); }
  function paintButtons(k) {
    k = k || CHAT;
    var form = formOf(k); if (!form) return;
    var input = inputOf(k); var text = input ? input.value.trim() : '';
    var ask = form.querySelector('[data-cos="ask"]'), drop = k === CHAT && dropOn();
    var jobs = !C.caps || C.caps.jobs;
    var waiting = uploadsPending(k), failed = uploadsFailed(k);
    if (ask && k === CHAT && sendAsDrop()) {
      // Slide 4: Drop chosen on the line, the round button drops. 6.99.13: with files on a server that takes them, it
      // waits for the uploads as Ask does. Files with no words keep it tappable so the tap can say what is missing.
      var withFiles = k.atts.length > 0 && dropFiles();
      ask.disabled = !!k.busy || (!text && !withFiles) || (withFiles && (waiting || failed));
      ask.textContent = k.busy === 'drop' ? 'Dropping…' : withFiles && waiting ? 'Uploading…' : 'Drop';
    } else if (ask) { ask.disabled = !text || !!k.busy || !jobs || waiting || failed; ask.textContent = k.busy === 'ask' ? 'Asking…' : waiting ? 'Uploading…' : (k.name === 'chat' ? 'Ask' : 'Reply'); }
    // Slide 3: the clip is a button over three inputs (clipHtml); all of them, and the clip with them, close together.
    var attach = form.querySelector('.cc-attach'), shut = k.atts.length >= MAX_ATTS || !!k.busy;
    if (attach) { attach.classList.toggle('full', k.atts.length >= MAX_ATTS); attach.disabled = shut; }
    Array.prototype.forEach.call(form.querySelectorAll('[data-cos-file]'), function (picker) { picker.disabled = shut; });
    if (!jobs) setNote(k, 'Ask needs the durable query jobs switch on your Mac.' + (drop ? ' Drop still works.' : ''));
    else if (failed && !k.note) setNote(k, 'A file did not upload. Retry it or remove it, then Ask.');
  }
  function setNote(k, text) {
    k.note = text || '';
    var form = formOf(k);
    var el = form && form.querySelector('[data-cos-note]');
    if (!el) return;
    el.innerHTML = esc(k.note) + (k.signedOut ? ' <button type="button" class="link-btn cc-text-btn" data-cos="sign-in">Sign in again</button>' : '');
    el.classList.toggle('hidden', !k.note);
  }

  // ── attachments (6.99.12, the Even app's composer) ────
  var MAX_ATTS = 5;                       // MAX_ATTACHMENTS_PER_PROMPT
  var MEDIA_ID = /^m_[a-f0-9]{24}$/;      // shared/media-attachment.ts MEDIA_ID_RE
  var MAX_PHOTO = 2 * 1024 * 1024;        // MAX_IMAGE_BYTES, after the resize
  var MAX_DOC = 64 * 1024 * 1024;         // MAX_OTHER_MEDIA_BYTES
  var MAX_VIDEO = 100 * 1024 * 1024;      // MAX_VIDEO_MEDIA_BYTES
  var PHOTO_EDGE = 1024, PHOTO_QUALITY = 0.85;
  var DOC_EXT = { pdf: 'application/pdf', txt: 'text/plain', md: 'text/markdown', csv: 'text/csv', json: 'application/json', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
  var VIDEO_EXT = { mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4' };
  var PHOTO_EXT = { jpg: 1, jpeg: 1, png: 1, gif: 1, webp: 1, heic: 1, heif: 1 };
  function extOf(name) { var m = /\.([A-Za-z0-9]+)$/.exec(String(name || '')); return m ? m[1].toLowerCase() : ''; }
  function mb(bytes) { var n = bytes / 1048576; return (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + ' MB'; }
  function sizeLabel(bytes) { return bytes >= 1048576 ? mb(bytes) : Math.max(1, Math.round(bytes / 1024)) + ' KB'; }
  function isSafari() {
    var ua = (window.navigator && window.navigator.userAgent) || '';
    return /safari/i.test(ua) && !/chrome|chromium|crios|fxios|edg|android|opr/i.test(ua);
  }
  // QA 6.99.27 (User 3): every browser on an iPhone or iPad is WebKit and decodes HEIC, including the Home Screen web
  // app, whose user agent has no "Safari" in it. iPadOS asks for the desktop site by default, so it reads as a Mac
  // with a touch screen.
  function appleMobile() {
    var nav = window.navigator || {}, ua = nav.userAgent || '';
    return /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && Number(nav.maxTouchPoints) > 1);
  }
  function heicReadable() { return isSafari() || appleMobile(); }
  /** What a file is to COS: 'photo', 'doc' or 'video', with a refusal sentence when it cannot be attached. */
  function classify(file) {
    var type = String(file.type || '').toLowerCase(), ext = extOf(file.name);
    var heic = /^image\/hei[cf]/.test(type) || ext === 'heic' || ext === 'heif';
    if (heic && !heicReadable()) return { refuse: file.name + ' is a HEIC photo, which only Safari can read here. Attach it from Safari, or save it as a JPEG first.' };
    if (/^image\//.test(type) || PHOTO_EXT[ext]) return { kind: 'photo' };
    if (/^video\//.test(type) || VIDEO_EXT[ext]) {
      if (!VIDEO_EXT[ext] && type !== 'video/mp4' && type !== 'video/quicktime') return { refuse: file.name + ' is a video COS cannot read. Use MP4 or MOV.' };
      if (file.size > MAX_VIDEO) return { refuse: file.name + ' is ' + mb(file.size) + '. The largest video COS takes is 100 MB.' };
      return { kind: 'video', mime: type || VIDEO_EXT[ext] };
    }
    if (DOC_EXT[ext] || type === 'application/pdf' || type === 'text/plain' || type === 'text/csv' || type === 'text/markdown' || type === 'application/json') {
      if (file.size > MAX_DOC) return { refuse: file.name + ' is ' + mb(file.size) + '. The largest file COS takes is 64 MB.' };
      return { kind: 'doc', mime: type && type !== 'application/octet-stream' ? type : DOC_EXT[ext] || type };
    }
    return { refuse: file.name + ' cannot be attached. COS takes photos, PDF, TXT, MD, CSV, JSON, XLSX, MP4 and MOV.' };
  }
  // ── the attach kit (11/07: "attach files and images from the dashboard view as well") ──
  // The clip, the chips, the limits and the upload above, for any place that sends files with words: the chat's own
  // composers, Today's reply and note boxes (panes/today-actions.js) and the Ask sheet (app.js). One copy, used by all.
  // A box is { atts: [], signedOut: false, ui } (W.cosChat.attach.box): ui.changed(box) repaints after any change, ui.removed(box) runs after a
  // Remove, ui.signedOut(box) says the browser was signed out mid-upload. Progress moves only the chip's own bar
  // (paintProgress, by the chip's id). Nothing here sends: each caller sends the ready ids its own way, and only once
  // pending() and failed() are both false.
  // opts.any (a session turn): no accept list, so any file, and the label says the limits.
  // Anand slide 3 (Miles on the Dec 2 call: "take a photo, choose a photo, choose a file"): the camera lives inside the
  // clip at every width. The clip is a button; a tap opens a small menu right above it (clipToggle, below) with the three
  // ways in. Each item is a label over its own file input, which keeps the caller's attribute, so every composer's change,
  // disable and full paths read all three as they read the clip and the camera before.
  var PHOTO_ACCEPT = 'image/*,.heic,.heif,video/mp4,.mp4,video/quicktime,.mov', CLIP_SEQ = 0;
  function clipItem(icon, words, attrs, fileAttr) {
    return '<label class="cc-clip-item"><svg class="icon" aria-hidden="true"><use href="#i-' + icon + '"/></svg><span>' + esc(words) + '</span>' +
      '<input type="file" class="cc-file" ' + attrs + ' ' + fileAttr + ' aria-label="' + esc(words) + '"></label>';
  }
  function clipHtml(fileAttr, opts) {
    var any = !!(opts && opts.any);
    var label = any ? 'Attach photos or files, up to 5, ' + mb(opts.any) + ' each' : (opts && opts.label) || 'Attach photos or files';
    var id = 'cc-clip-menu-' + (++CLIP_SEQ);   // QA review 3: the clip names the menu it opens
    return '<span class="cc-clip"><button type="button" class="cx-btn cc-attach" data-clip-open aria-haspopup="true" aria-controls="' + id + '" aria-expanded="false" title="' + esc(label) + '">' +
      '<svg class="icon" aria-hidden="true"><use href="#i-clip"/></svg><span class="sr-only">' + esc(label) + '</span></button>' +
      '<span class="cc-clip-menu" id="' + id + '" data-clip-menu role="group" aria-label="' + esc(label) + '" hidden>' +
        // 6.99.27: Take a photo only where `capture` opens a camera (a phone or tablet): a desktop browser ignores it and
        // would open a second file picker under that name.
        (cameraOn() ? clipItem('camera', 'Take a photo', 'accept="image/*" capture="environment"', fileAttr) : '') +
        clipItem('photo', 'Choose a photo', 'multiple accept="' + PHOTO_ACCEPT + '"', fileAttr) +
        clipItem('doc', 'Choose a file', 'multiple' + (any ? '' : ' accept="' + ACCEPT + '"'), fileAttr) +
      '</span></span>';
  }
  function cameraOn() { return !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches); }
  // Slide 3: no camera beside the clip at any width; it is the clip menu's Take a photo. Kept for its callers.
  function cameraHtml() { return ''; }
  // The clip's menu: one open at a time, fixed to the screen so a scrolling reply box cannot clip it, right above its
  // clip (below it when there is no room above). A tap outside, Escape, or a choice closes it; the picker a choice
  // opens is the browser's own. A clip whose inputs are all disabled (full, or sending) opens nothing.
  var CLIP = { open: null };
  function clipClose(focusBack) {
    var o = CLIP.open; if (!o) return;
    CLIP.open = null;
    if (o.vv) { o.vv.removeEventListener('resize', clipPlace); o.vv.removeEventListener('scroll', clipPlace); }
    o.menu.hidden = true; o.btn.setAttribute('aria-expanded', 'false');
    if (focusBack && o.btn.focus) o.btn.focus();
  }
  function clipPlace() {
    var o = CLIP.open; if (!o) return;
    if (!o.btn.isConnected || !o.btn.getClientRects().length) { clipClose(false); return 2; }
    // The visible box is the visual viewport where there is one (Codex, WebKit: with the keyboard up it ended at 549 px
    // while the window said 760, and the menu was placed under the keyboard), else the window.
    var vv = window.visualViewport, r = o.btn.getBoundingClientRect(), m = o.menu;
    var vt = vv && vv.height > 0 ? vv.offsetTop || 0 : 0, vl = vv && vv.width > 0 ? vv.offsetLeft || 0 : 0;
    var vh = vv && vv.height > 0 ? vv.height : window.innerHeight || 0, vw = vv && vv.width > 0 ? vv.width : window.innerWidth || 0;
    // The clip wholly out of sight (under the keyboard, panned away): the menu closes rather than float without it.
    if (r.bottom <= vt || r.top >= vt + vh || r.right <= vl || r.left >= vl + vw) { clipClose(false); return 3; }
    m.style.left = '0px'; m.style.top = '0px';
    // Where 0,0 lands (a transformed sheet moves a fixed box), then the box's own size. The whole menu stays in sight:
    // above the clip, else below it, else as low as the visible box allows.
    var at = m.getBoundingClientRect(), w = at.width, h = at.height;
    var top = r.top - h - 6 >= vt + 8 ? r.top - h - 6 : Math.max(vt + 8, Math.min(r.bottom + 6, vt + vh - h - 8));
    var left = Math.max(vl + 8, Math.min(r.left, vl + vw - w - 8));
    m.style.left = Math.round(left - at.left) + 'px'; m.style.top = Math.round(top - at.top) + 'px';
  }
  function clipToggle(btn) {
    var wrap = btn.closest('.cc-clip'), menu = wrap && wrap.querySelector('[data-clip-menu]');
    var same = !!(CLIP.open && CLIP.open.menu === menu);
    clipClose(false);
    if (!menu) { crumbOnce('clip-menu-fail', { why: 1 }); return false; }
    if (same) return false;
    var live = Array.prototype.some.call(menu.querySelectorAll('input[type="file"]'), function (i) { return !i.disabled; });
    if (!live) return false;
    menu.hidden = false; btn.setAttribute('aria-expanded', 'true');
    CLIP.open = { btn: btn, menu: menu, vv: null };
    // QA review 5: on iOS the tap on the clip blurs the field, so the keyboard goes down after the menu is placed and only
    // the visual viewport moves (no window resize): the menu follows it while open, and lets go when it closes.
    var vv = window.visualViewport;
    if (vv && vv.addEventListener) { vv.addEventListener('resize', clipPlace); vv.addEventListener('scroll', clipPlace); CLIP.open.vv = vv; }
    // The tap should have opened it: a clip with no box, or out of sight, is a failure worth one report.
    var lost = clipPlace();
    if (lost) {
      var b = btn.getBoundingClientRect ? btn.getBoundingClientRect() : {};
      crumbOnce('clip-menu-fail', { why: lost, bw: b.width || 0, bh: b.height || 0, bt: b.top || 0 });
      return false;
    }
    return true;
  }
  document.addEventListener('click', function (e) {
    var t = e.target, btn = t && t.closest ? t.closest('[data-clip-open]') : null;
    if (btn) {
      // From a key (detail 0), the first choice takes focus, so the arrow and Tab keys read the menu.
      if (clipToggle(btn) && e.detail === 0) { var first = CLIP.open.menu.querySelector('input:not([disabled])'); if (first) first.focus(); }
      return;
    }
    // QA review 13: the picker is the default action of this tap on the input, and iOS can lose it if the item is hidden
    // first, so the menu stays rendered until the input says how it went (change, or cancel). Then it closes and focus
    // is back on the clip (QA review 3), never on an input in a hidden menu. A tap outside and Escape still close at once.
    if (CLIP.open && t && t.closest && t.closest('[data-clip-menu]') === CLIP.open.menu && t.addEventListener && t.type === 'file') {
      var o = CLIP.open;
      var done = function () { t.removeEventListener('change', done); t.removeEventListener('cancel', done); if (CLIP.open === o) clipClose(true); };
      t.addEventListener('change', done); t.addEventListener('cancel', done);
    }
  }, true);
  document.addEventListener('pointerdown', function (e) {
    var o = CLIP.open, t = e.target; if (!o) return;
    if (t && t.closest && (t.closest('[data-clip-menu]') === o.menu || t.closest('[data-clip-open]') === o.btn)) return;
    clipClose(false);
  }, true);
  // QA review 6: Escape closes the menu and nothing under it. The Ask sheet (app.js) and Today's sheet (today-actions.js)
  // also close on Escape, Today's on this same document in the capture phase, registered after this one: so it stops here.
  document.addEventListener('keydown', function (e) {
    if (!CLIP.open || e.key !== 'Escape') return;
    // Round two 2: only a menu that is open and in the page takes the key; a stale one lets it go on.
    if (CLIP.open.menu.hidden || CLIP.open.menu.isConnected === false) { CLIP.open = null; return; }
    e.preventDefault(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); else if (e.stopPropagation) e.stopPropagation();
    clipClose(true);
  }, true);
  // Tab past the last choice leaves the menu: it closes behind the keyboard, as a tap outside does.
  document.addEventListener('focusin', function (e) {
    var o = CLIP.open, t = e.target; if (!o || !t || !t.closest) return;
    if (t.closest('[data-clip-menu]') !== o.menu && t.closest('[data-clip-open]') !== o.btn) clipClose(false);
  }, true);
  document.addEventListener('scroll', function () { if (CLIP.open) clipPlace(); }, { capture: true, passive: true });
  if (window.addEventListener) window.addEventListener('resize', function () { if (CLIP.open) clipPlace(); });
  // The limits in plain words, under the chips of a session turn.
  function limitLine(box) {
    return box && box.anyBytes ? 'Up to 5 files, ' + mb(box.anyBytes) + ' each (videos up to ' + mb(MAX_VIDEO) + '). The session gets where each one is on your Mac.' : 'Up to 5 photos or files.';
  }
  // A composer here has no ui of its own (it is made before COMPOSER_UI below exists): it is the chat's.
  function uiOf(box) { return box.ui || COMPOSER_UI; }
  function boxChanged(box) { var ui = uiOf(box); if (ui.changed) ui.changed(box); }
  /**
   * 6.99.27: what a SESSION turn takes, which is more than the chat does. The agent gets each file's place on the Mac and
   * opens it with its own tools, so any type goes, up to `maxBytes` (the Mac's threadTurnFileBytes, 64 MB) and up to
   * 100 MB for an MP4 or MOV (the media store's video cap). Photos go as taken: kind 'photo' only for the chip.
   * QA 6.99.27 (Skeptic W3): the 100 MB is only for a file whose type is video/mp4 or video/quicktime (or, with no type,
   * whose name says so). Any other video (WebM, MKV) is a turn file on the Mac, whose cap is 64 MB, so it is refused
   * here before the upload rather than after it.
   */
  function classifyForSession(file, maxBytes) {
    var type = String(file.type || '').toLowerCase(), ext = extOf(file.name);
    var kindOf = type || VIDEO_EXT[ext] || '';
    var video = kindOf === 'video/mp4' || kindOf === 'video/quicktime';
    var cap = video ? MAX_VIDEO : maxBytes;
    if (file.size > cap) return { refuse: file.name + ' is ' + mb(file.size) + '. A session takes ' + (video ? 'a video' : 'a file') + ' up to ' + mb(cap) + '.' };
    if (!file.size) return { refuse: file.name + ' is empty.' };
    if (/^image\//.test(type) || PHOTO_EXT[ext]) {
      var heic = /^image\/hei[cf]/.test(type) || ext === 'heic' || ext === 'heif';
      return { kind: 'photo', mime: type || 'application/octet-stream', showable: !heic || heicReadable() };
    }
    if (video) return { kind: 'video', mime: kindOf };
    return { kind: DOC_EXT[ext] ? 'doc' : 'file', mime: type && type !== 'application/octet-stream' ? type : DOC_EXT[ext] || 'application/octet-stream' };
  }
  function dropThumb(t) { if (t.localThumb) URL.revokeObjectURL(t.localThumb); if (t.raw && /^blob:/.test(t.thumb || '')) { try { URL.revokeObjectURL(t.thumb); } catch (_e) {} } }
  function objectUrl(file) { try { return URL.createObjectURL(file); } catch (_e) { return ''; } }
  function boxAdd(box, files) {
    var list = Array.prototype.slice.call(files || []);
    var refusals = [];
    list.forEach(function (file) {
      if (box.atts.length >= MAX_ATTS) { refusals.push('Up to 5 attachments per message. ' + file.name + ' was not added.'); return; }
      var c = box.anyBytes ? classifyForSession(file, box.anyBytes) : classify(file);
      if (c.refuse) { refusals.push(c.refuse); return; }
      var t = { id: uuid(), file: file, name: file.name || (c.kind === 'photo' ? 'Photo' : 'File'), size: file.size, kind: c.kind, mime: c.mime || '', state: 'reading', progress: 0, mediaId: '', thumb: '', error: '' };
      // 6.99.27, a session turn: the file as it is, never resized or converted (the agent reads the original), and the
      // upload says so, so the Mac keeps a format the media store does not read (lib/turn-file-store.ts).
      if (box.anyBytes) { t.raw = true; t.purpose = 'session-turn'; if (c.kind === 'photo' && c.showable) t.thumb = objectUrl(file); }
      if (!t.raw && t.kind === 'photo') t.localThumb = objectUrl(file);
      box.atts.push(t);
      startUpload(box, t);
    });
    if (list.length) box.signedOut = false;
    return refusals;
  }
  function addFiles(k, files) {
    if (!files || !files.length) return;
    var refusals = boxAdd(k, files);
    setNote(k, refusals.join(' '));
    paintChips(k); paintButtons(k);
  }
  function chipMeta(t) {
    if (t.state === 'reading') return t.kind === 'photo' ? 'Resizing' : 'Preparing';
    if (t.state === 'uploading') return 'Uploading ' + Math.round(t.progress * 100) + '%';
    if (t.state === 'failed') return t.error || 'Did not upload';
    return sizeLabel(t.size);
  }
  // attr: the click attribute the box's own handler reads ('data-cos' here, 'data-ta' on Today, 'data-action' in the
  // Ask sheet), so a chip's Remove never reaches another box's handler.
  function chipHtml(t, attr) {
    attr = attr || 'data-cos';
    var preview = W.uploadPreview && W.uploadPreview(t);
    var clip = preview && preview.kind === 'video';
    var thumb = t.thumb || t.localThumb || (clip && preview.poster);
    var remote = clip ? preview.url : !thumb && t.kind === 'photo' && MEDIA_ID.test(t.mediaId) ? '/api/media/' + t.mediaId + '/content?variant=draft-image' : '';
    var icon = thumb ? '<img src="' + esc(thumb) + '" alt="">' : '<svg class="icon" aria-hidden="true"><use href="#i-' + (t.kind === 'video' ? 'video' : t.kind === 'photo' ? 'photo' : 'doc') + '"/></svg>';
    var contents = '<span class="cc-chip-thumb">' + icon + '</span>' +
      '<span class="cc-chip-text"><span class="cc-chip-name">' + esc(t.name) + '</span><span class="cc-chip-meta" data-chip-meta>' + esc(chipMeta(t)) + '</span></span>';
    if (thumb || remote) contents = '<button type="button" class="cc-image-trigger" data-image-preview="' + esc(remote) + '"' + (clip ? ' data-preview-kind="video"' : '') + ' data-image-name="' + esc(t.name) + '" aria-label="Preview ' + esc(t.name) + '">' + contents + '</button>';
    return '<div class="cc-chip ' + t.state + '" data-chip="' + t.id + '">' + contents +
      (t.state === 'failed' ? '<button type="button" class="link-btn cc-chip-retry" ' + attr + '="att-retry" data-att="' + t.id + '">Retry</button>' : '') +
      '<button type="button" class="cc-chip-x" ' + attr + '="att-remove" data-att="' + t.id + '" aria-label="Remove ' + esc(t.name) + '"><span aria-hidden="true">×</span></button>' +
      (t.state === 'uploading' || t.state === 'reading' ? '<span class="cc-chip-bar" data-chip-bar style="width:' + Math.round(t.progress * 100) + '%"></span>' : '') + '</div>';
  }
  // A native modal also opens above the Start session dialog. Opening it never changes the attachment box.
  function wireImagePreview(dialog) {
    var img = $('attachment-image-full'), title = $('attachment-image-title'), status = $('attachment-image-status');
    var nav = $('attachment-image-nav'), previous = $('attachment-image-prev'), next = $('attachment-image-next');
    var video = $('attachment-video-full');
    var stage = $('attachment-image-stage'), count = $('attachment-image-count'), strip = $('attachment-image-strip');
    var opener, chipId, items = [], index = 0, start = null;
    // 7.0.113 (Miles 14:59, reply-box-preview.html): Back closes the viewer and stays where he was. Opening pushes one
    // history entry on the same address (no hashchange); Back pops it and closes the viewer; closing any other way takes
    // it back off quietly, and that popstate is ours (the wait lapses after POP_WAIT_MS so a later real Back is never
    // eaten). The page's other popstate listeners (Ask's, Today's sheet) ask imageDialogPop first, as with reader-media.
    var hist = { pushed: false, own: 0 }, POP_WAIT_MS = 700;
    function popMark(e) { try { if (e) e.__cosImagePop = true; } catch (_e) { /* a frozen event: the counters still say */ } }
    // 7.0.114 (Codex): an entry of the viewer's with no viewer open (Forward after it closed, or Back onto one left behind)
    // is stale: it is skipped, one more step back, and that pop is the viewer's too, so no sheet or route acts on it.
    function stale(e) { return !dialog.open && !!(e && e.state && (e.state.cosImageDialog || e.state.cosClosedViewer === 'cosImageDialog')); }
    // 7.0.115 (Codex): skip a stale entry in the direction of travel. The entry the viewer pushed copies the one under it
    // (plus cosImageDialog), so landing on it from that entry is a Forward (go on forward); from anywhere else, a Back.
    function baseOf(st) { var o = Object.assign({}, st || {}); delete o.cosImageDialog; delete o.cosClosedViewer; return JSON.stringify(o); }
    hist.prev = (function () { try { return history.state; } catch (_e) { return null; } })();
    function seen() { try { hist.prev = history.state; } catch (_e) { /* keep the last */ } }
    function duplicateBack(e) {
      var from = hist.prev;
      return from && from.cosClosedViewer === 'cosImageDialog' && e && !(e.state && e.state.cosClosedViewer) &&
          baseOf(from) === baseOf(e.state) && (from.cosNav && from.cosNav.back || from.cosTodayOverlay);
    }
    window.addEventListener('hashchange', seen);
    window.addEventListener('popstate', function (e) {
      var from = hist.prev;
      if (duplicateBack(e)) {
        popMark(e); seen(); history.back(); return;
      }
      if (hist.own > 0) { hist.own--; popMark(e); seen(); return; }
      if (dialog.open && hist.pushed) { hist.pushed = false; popMark(e); dialog.close(); seen(); return; }
      if (stale(e)) {
        var forward = !!from && !from.cosImageDialog && baseOf(from) === baseOf(e.state);
        popMark(e);
        if (forward) {
          var base = Object.assign({}, e.state, { cosClosedViewer: 'cosImageDialog' });
          delete base.cosImageDialog; history.replaceState(base, ''); seen();
          history.forward(); return;
        }
        hist.own++; setTimeout(function () { if (hist.own > 0) hist.own--; }, POP_WAIT_MS);
        try { history.back(); } catch (_e) { hist.own--; }
        return;
      }
      seen();
    });
    W.imageDialogPop = function (e) { return !!(e && e.__cosImagePop) || hist.own > 0 || (dialog.open && hist.pushed) || duplicateBack(e) || stale(e); };
    W.imageDialogOpen = function () { return !!dialog.open; };
    // The thumbnail strip: one small button per image of the group, the one showing marked current.
    function stripPaint() {
      if (!strip) return;
      strip.hidden = items.length < 2;
      if (strip.hidden) { strip.innerHTML = ''; return; }
      strip.innerHTML = items.map(function (it, i) {
        return '<button type="button" class="ai-thumb" data-ai-at="' + i + '" aria-label="' + esc(it.name + ', ' + (i + 1) + ' of ' + items.length) + '">' +
          (it.poster ? '<img src="' + esc(it.poster) + '" alt="">' : '<span aria-hidden="true">' + (i + 1) + '</span>') + '</button>';
      }).join('');
    }
    if (strip) strip.addEventListener('click', function (e) { var b = e.target.closest && e.target.closest('[data-ai-at]'); if (b) show(Number(b.getAttribute('data-ai-at'))); });

    function stopVideo() {
      if (!video || !video.hasAttribute('src')) return;
      video.onloadeddata = video.onerror = null;
      video.pause(); video.removeAttribute('src'); video.removeAttribute('poster'); video.load(); video.hidden = true;
    }
    function show(at) {
      if (at < 0 || at >= items.length) return;
      stopVideo();
      index = at;
      var item = items[index];
      title.textContent = img.alt = item.name;
      nav.hidden = items.length < 2;
      count.textContent = nav.hidden ? '' : (index + 1) + ' of ' + items.length;
      previous.disabled = index === 0;
      next.disabled = index === items.length - 1;
      if (strip) Array.prototype.forEach.call(strip.querySelectorAll('[data-ai-at]'), function (b) { if (Number(b.getAttribute('data-ai-at')) === index) b.setAttribute('aria-current', 'true'); else b.removeAttribute('aria-current'); });
      if (!nav.hidden && document.activeElement && document.activeElement.disabled) (previous.disabled ? next : previous).focus();
      if (item.video && video) {
        img.onload = img.onerror = null; img.removeAttribute('src'); img.hidden = true;
        status.textContent = ''; video.hidden = false;
        video.setAttribute('aria-label', item.name);
        if (item.poster) video.poster = item.poster;
        video.onerror = function () { status.textContent = 'This video could not be played.'; };
        video.src = item.src;
        var playing = video.play();
        if (playing) playing.catch(function () { /* Native controls remain available if playback needs a second tap. */ });
        return;
      }
      status.textContent = 'Loading image…'; img.hidden = true;
      img.onload = function () { status.textContent = ''; img.hidden = false; };
      img.onerror = function () { status.textContent = 'This image preview is unavailable.'; img.hidden = true; };
      img.src = item.src;
    }

    document.addEventListener('click', function (e) {
      var button = e.target.closest && e.target.closest('[data-image-preview]');
      if (!button || dialog.open) return;
      var chip = button.closest('[data-chip]');
      var group = chip ? chip.parentElement : button.parentElement;
      var buttons = Array.from(group.querySelectorAll('[data-image-preview]'));
      items = buttons.map(function (b) {
        var thumbnail = b.querySelector('img');
        return { video: b.getAttribute('data-preview-kind') === 'video', poster: thumbnail && thumbnail.src, name: b.getAttribute('data-image-name') || 'Image', src: b.getAttribute('data-image-preview') || (thumbnail && thumbnail.src) };
      });
      opener = button;
      chipId = chip && chip.getAttribute('data-chip');
      dialog.showModal(); stripPaint(); show(buttons.indexOf(button));
      try { history.pushState(Object.assign({}, history.state || {}, { cosImageDialog: 1 }), ''); hist.pushed = true; seen(); } catch (_e) { hist.pushed = false; }
    });
    previous.onclick = function () { show(index - 1); };
    next.onclick = function () { show(index + 1); };
    dialog.addEventListener('keydown', function (e) {
      if (e.target === video || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
      e.preventDefault(); e.stopPropagation(); show(index + (e.key === 'ArrowRight' ? 1 : -1));
    });
    stage.addEventListener('touchstart', function (e) {
      start = e.touches.length === 1 ? e.touches[0] : null;
    }, { passive: true });
    stage.addEventListener('touchcancel', function () { start = null; }, { passive: true });
    stage.addEventListener('touchend', function (e) {
      var from = start; start = null;
      if (!from || e.touches.length || !e.changedTouches.length || (window.visualViewport && window.visualViewport.scale > 1.01)) return;
      var end = e.changedTouches[0], dx = end.clientX - from.clientX, dy = end.clientY - from.clientY;
      if (Math.abs(dx) >= 40 && Math.abs(dx) > 1.5 * Math.abs(dy)) show(index + (dx < 0 ? 1 : -1));
    }, { passive: true });
    $('attachment-image-close').onclick = function () { dialog.close(); };
    // 7.0.110 audit A6: a tap on the dark area around the image closes it (app.js backdropClose; a swipe never does).
    if (window.COSWeb && window.COSWeb.backdropClose) window.COSWeb.backdropClose(dialog);
    dialog.addEventListener('close', function () {
      // Closed by Close, the dark area or Escape: take its history entry back off, quietly.
      if (hist.pushed) { hist.pushed = false; hist.own++; setTimeout(function () { if (hist.own > 0) hist.own--; }, POP_WAIT_MS); try { history.back(); } catch (_e) { hist.own--; } }
      if (strip) { strip.innerHTML = ''; strip.hidden = true; }
      stopVideo();
      img.onload = img.onerror = null; img.removeAttribute('src');
      var target = opener;
      if (target && !target.isConnected && chipId) {
        var chip = document.querySelector('[data-chip="' + CSS.escape(chipId) + '"]');
        target = chip && chip.querySelector('[data-image-preview]');
      }
      if (target && target.isConnected) target.focus({ preventScroll: true });
      opener = chipId = start = null; items = [];
    });
    // The page went somewhere else: close, and leave history as the navigation made it.
    window.addEventListener('hashchange', function () { if (dialog.open) { hist.pushed = false; dialog.close(); } });
  }
  var imageDialog = $('attachment-image-dialog');
  if (imageDialog && typeof imageDialog.showModal === 'function') wireImagePreview(imageDialog);
  function paintChips(k) {
    var form = formOf(k), box = form && form.querySelector('[data-cos-chips]');
    if (!box) return;
    box.innerHTML = k.atts.map(function (t) { return chipHtml(t); }).join('');
    box.classList.toggle('hidden', !k.atts.length);
  }
  // Progress moves the bar and the words only, never the chip row (a tap on Remove must not miss).
  function paintProgress(k, t) {
    var chip = document.querySelector('[data-chip="' + t.id + '"]');
    if (!chip) return;
    var meta = chip.querySelector('[data-chip-meta]'); if (meta) meta.textContent = chipMeta(t);
    var bar = chip.querySelector('[data-chip-bar]'); if (bar) bar.style.width = Math.round(t.progress * 100) + '%';
  }
  function findAtt(k, id) { for (var i = 0; i < k.atts.length; i++) if (k.atts[i].id === id) return k.atts[i]; return null; }
  function boxRemove(box, id) {
    box.atts = box.atts.filter(function (t) { if (t.id === id) { if (t.xhr) { try { t.xhr.abort(); } catch (_e) {} } dropThumb(t); } return t.id !== id; });
    var ui = uiOf(box); if (ui.removed) ui.removed(box);
    boxChanged(box);
  }
  function removeAtt(k, id) { boxRemove(k, id); }
  function boxRetry(box, id) {
    var t = findAtt(box, id);
    if (!t) return false;
    box.signedOut = false;
    startUpload(box, t);
    boxChanged(box);
    return true;
  }
  // QA 6.99.27: the files that went with a message leave the box. That is not a Remove, so ui.removed is not told (the
  // reader's clears the status line, which may be telling the person about the message that just took them). Answers
  // what left, enough to put each back as a kept chip (boxRestore) if the message does not go after all.
  function boxTake(box, ids) {
    var went = [];
    box.atts = box.atts.filter(function (t) {
      if (!t.mediaId || ids.indexOf(t.mediaId) < 0) return true;
      went.push({ mediaId: t.mediaId, name: t.name, size: t.size, kind: t.kind, mime: t.mime, keptAt: t.keptAt || 0 });
      dropThumb(t);
      return false;
    });
    if (went.length) boxChanged(box);
    return went;
  }
  // Files the Mac already keeps, back on the box as ready chips (no upload), at most five in all. Answers how many are
  // on the box afterwards out of those asked for.
  function boxRestore(box, files) {
    var back = 0;
    (files || []).forEach(function (f) {
      if (!f || !f.mediaId) return;
      if (box.atts.some(function (t) { return t.mediaId === f.mediaId; })) { back++; return; }
      if (box.atts.length >= MAX_ATTS) return;
      box.atts.push({ id: uuid(), file: null, name: f.name || 'File', size: f.size || 0, kind: f.kind || 'file', mime: f.mime || '', state: 'ready', progress: 1, mediaId: f.mediaId, thumb: '', error: '', keptAt: f.keptAt || 0 });
      back++;
    });
    if (back) boxChanged(box);
    return back;
  }
  // Everything goes, an upload still running included (its request is stopped, and its late answer finds no record).
  function boxClear(box) {
    box.atts.forEach(function (t) { if (t.xhr) { try { t.xhr.abort(); } catch (_e) {} } dropThumb(t); });
    box.atts = [];
    boxChanged(box);
  }
  // The chat's composers, as boxes.
  var COMPOSER_UI = {
    changed: function (k) { paintChips(k); paintButtons(k); },
    removed: function (k) { if (!uploadsFailed(k) && /did not upload/i.test(k.note)) setNote(k, ''); },
    signedOut: function (k) { setNote(k, 'This browser was signed out. Your message and files are kept. Sign in, then tap Retry on each file.'); }
  };
  /** A photo, drawn into a canvas at most 1024 px on its longest edge, as a JPEG at quality 0.85. */
  function resizePhoto(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
        var s = Math.min(1, PHOTO_EDGE / Math.max(w0, h0, 1));
        var w = Math.max(1, Math.round(w0 * s)), h = Math.max(1, Math.round(h0 * s));
        var canvas = document.createElement('canvas'); canvas.width = w; canvas.height = h;
        var g = canvas.getContext('2d');
        g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);   // a transparent PNG gets white, not black, as a JPEG
        g.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', PHOTO_QUALITY));
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('This browser could not open that photo.')); };
      img.src = url;
    });
  }
  /**
   * One upload with its progress. XMLHttpRequest, not fetch: fetch reports no upload progress. Same request as fetch
   * with credentials 'same-origin' (the cookie goes with any same-origin XHR) plus X-COS-Web: 1, which a cookie write
   * needs. A 401 here never opens the sign-in screen: the chip says so and the message stays (see uploadError).
   */
  // extra: more headers (6.99.27: X-COS-Purpose for a session turn's file).
  // QA 6.99.27 (User 8): an upload that makes no progress for a minute stops and says so, and one that stopped while
  // the page was hidden (the phone locked, the browser in the background) says that, never that the Mac did not answer.
  var UPLOAD_STALL_MS = 60000;
  function uploadRequest(path, body, headers, onProgress, t, extra) {
    return new Promise(function (resolve, reject) {
      var xhr = new XMLHttpRequest();
      t.xhr = xhr;
      var stall = null, stalled = false, wasHidden = !!document.hidden;
      var onVisibility = function () { if (document.hidden) wasHidden = true; };
      var watch = function () { clearTimeout(stall); stall = setTimeout(function () { stalled = true; try { xhr.abort(); } catch (_e) {} }, UPLOAD_STALL_MS); };
      var settle = function () {
        clearTimeout(stall); stall = null; t.xhr = null;
        if (document.removeEventListener) document.removeEventListener('visibilitychange', onVisibility);
      };
      // The bytes are all sent: the Mac is reading the file, which is not a stall.
      var sent = function () { clearTimeout(stall); stall = null; };
      var stopped = function () {
        var err = wasHidden || document.hidden ? new Error('The upload stopped while the phone was locked. Retry it.') : new Error('The upload stopped. Nothing moved for a minute. Retry it.');
        err.code = wasHidden || document.hidden ? 'upload_locked' : 'upload_stalled';
        return err;
      };
      if (document.addEventListener) document.addEventListener('visibilitychange', onVisibility);
      xhr.open('POST', path, true);
      xhr.setRequestHeader('X-COS-Web', '1');
      Object.keys(headers).forEach(function (h) { xhr.setRequestHeader(h, headers[h]); });
      if (extra) Object.keys(extra).forEach(function (h) { xhr.setRequestHeader(h, extra[h]); });
      if (xhr.upload) {
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable && e.total) { onProgress(e.loaded / e.total); if (e.loaded >= e.total) { sent(); return; } }
          watch();
        };
        xhr.upload.onload = sent;
      }
      xhr.onload = function () {
        settle();
        var data = {}; try { data = JSON.parse(xhr.responseText || '{}'); } catch (_e) { data = {}; }
        if (xhr.status >= 200 && xhr.status < 300) return resolve(data);
        var err = new Error('The Mac answered ' + xhr.status + '.'); err.status = xhr.status;
        err.code = data && (typeof data.error === 'string' ? data.error : data.error && data.error.code) || '';
        reject(err);
      };
      xhr.onerror = function () {
        settle();
        if (wasHidden || document.hidden) return reject(stopped());
        var err = new Error('The Mac did not answer.'); err.code = 'network'; reject(err);
      };
      xhr.onabort = function () {
        settle();
        if (stalled) return reject(stopped());
        var err = new Error('Removed.'); err.code = 'aborted'; reject(err);
      };
      xhr.send(body);
      watch();
    });
  }
  var UPLOAD_COPY = {
    batch_too_large: 'Too large for one upload.', too_many_images: 'Up to 5 attachments per message.',
    media_processing_unavailable: 'The Mac cannot read photos right now.', unsupported_kind: 'COS cannot read this kind of file.',
    unsupported_media_type: 'COS cannot read this kind of file.', file_too_large: 'Too large for COS.', attachment_too_large: 'Too large for COS.',
    server_maintenance: 'The Mac is updating. Retry in a minute.', network: 'The Mac did not answer. Retry when it is awake.',
    upload_locked: 'The upload stopped while the phone was locked. Retry it.', upload_stalled: 'The upload stopped. Nothing moved for a minute. Retry it.'
  };
  function uploadError(box, t, err) {
    if (err && err.code === 'aborted') return;
    t.state = 'failed';
    if (err && err.status === 401) {
      // Signed out mid-message (the browser session expired or every browser was signed out). Nothing is thrown away:
      // the words and the files stay, and Sign in again opens the sign-in screen on purpose, not by surprise.
      t.error = 'Signed out';
      box.signedOut = true;
      var ui = uiOf(box); if (ui.signedOut) ui.signedOut(box);
    } else {
      t.error = uploadErrorText(err);
    }
    boxChanged(box);
  }
  /**
   * One file to the media store, the way every web upload goes: a photo resized to a 1024 px JPEG and posted to /api/media,
   * any other file raw to /api/media/file. Resolves with the media ref ({ id }). `t` is the upload's record ({ file, name,
   * kind, mime }); it gets `xhr` while sending (Remove aborts it) and `thumb` for a photo. hooks.uploading() runs once the
   * bytes start, hooks.progress(0..1) as they go. 6.99.14: the live meeting view's Add file uses this too.
   */
  function uploadMedia(t, hooks) {
    var at = new Date(t.file.lastModified || Date.now()).toISOString();
    if (t.kind === 'photo' && !t.raw) {
      return resizePhoto(t.file).then(function (dataUrl) {
        var data = dataUrl.slice(dataUrl.indexOf(',') + 1);
        var bytes = Math.floor(data.length * 3 / 4);
        if (bytes > MAX_PHOTO) { var big = new Error('Over 2 MB even after resizing.'); big.code = 'photo_too_large'; throw big; }
        t.thumb = dataUrl; hooks.uploading();
        var body = JSON.stringify({ images: [{ data: data, label: t.name.slice(0, 120), capturedAt: at }], kind: 'user_photo' });
        return uploadRequest('/api/media', body, { 'Content-Type': 'application/json' }, function (p) { hooks.progress(p); }, t);
      }).then(function (d) { return d && d.attachments && d.attachments[0]; });
    }
    hooks.uploading();
    return uploadRequest('/api/media/file', t.file, {
      'Content-Type': t.mime || 'application/octet-stream',
      'X-COS-Filename': encodeURIComponent(t.name),
      'X-COS-Captured-At': at
    }, function (p) { hooks.progress(p); }, t, t.purpose ? { 'X-COS-Purpose': t.purpose } : null).then(function (d) { return d && d.attachment; });
  }
  /** The chip's words for a failed upload (never the sign-in case, which each caller says its own way). */
  function uploadErrorText(err) {
    if (err && err.code === 'photo_too_large') return 'Over 2 MB even after resizing';
    if (err && !err.status && !err.code) return err.message || 'Did not upload';
    return UPLOAD_COPY[err && err.code] || (err && err.status === 413 ? 'Too large for COS.' : 'Did not upload');
  }
  function startUpload(box, t) {
    t.state = 'reading'; t.progress = 0; t.error = ''; t.mediaId = '';
    var step = uploadMedia(t, {
      uploading: function () { t.state = 'uploading'; boxChanged(box); },
      progress: function (p) { t.progress = p; paintProgress(box, t); }
    });
    step.then(function (ref) {
      if (!findAtt(box, t.id)) return;
      if (!ref || !ref.id) { var e = new Error('The Mac did not keep the file.'); e.code = ''; throw e; }
      t.mediaId = ref.id; t.state = 'ready'; t.progress = 1; t.keptAt = Date.now();
      boxChanged(box);
    }).catch(function (err) {
      if (!findAtt(box, t.id)) return;
      if (err && err.code === 'photo_too_large') { t.state = 'failed'; t.error = uploadErrorText(err); boxChanged(box); return; }
      if (err && !err.status && !err.code) { t.state = 'failed'; t.error = uploadErrorText(err); boxChanged(box); return; }
      uploadError(box, t, err);
    });
  }
  function readyAtts(k) { return k.atts.filter(function (t) { return t.state === 'ready' && t.mediaId; }); }
  function clearAtts(k) { k.atts = []; paintChips(k); }

  // ── Drop ──────────────────────────────────────────────
  function doDrop() {
    var k = CHAT;
    var input = inputOf(k); var text = input ? input.value.trim() : '';
    if (k.busy) return;
    // An older server files words only (no capabilities.dropIt.attachments): say so, and send nothing.
    if (k.atts.length && !dropFiles()) { setNote(k, 'Drop takes words only on this Mac. Ask sends the files with your words, or remove them to drop.'); return; }
    if (!text) { if (k.atts.length) setNote(k, 'Add a few words with the files so COS knows where they go.'); return; }
    if (uploadsPending(k)) return;
    if (uploadsFailed(k)) { setNote(k, 'A file did not upload. Retry it or remove it, then Drop.'); return; }
    // What is shown as sent is exactly what is sent: never more than the server takes.
    var ready = readyAtts(k).slice(0, dropFiles() || 0);
    var dropId = uuid();
    var body = { dropId: dropId, text: text, source: 'web' };
    if (ready.length) body.attachmentIds = ready.map(function (t) { return t.mediaId; });
    k.busy = 'drop'; setNote(k, ''); paintButtons(k);
    var send = function (retry) {
      return api('/api/drops', { method: 'POST', body: body, timeoutMs: 30000 }).catch(function (err) {
        // The same dropId is safe to send again: the server answers the first result.
        if (retry && err && err.code === 'timeout') return send(false);
        throw err;
      });
    };
    send(true).then(function (ans) {
      k.busy = ''; k.draft = ''; saveDraft(k);
      var box = inputOf(k); if (box) { box.value = ''; W.autoGrow(box); }
      // The lead: Drop is one shot, as "Drop it instead" was. Left on Drop, the next question would be filed as a thought.
      setSendAs('ask');
      if (ready.length) clearAtts(k);
      mergeItems(ans.items);
      paintFeed(true); paintButtons(k);
      if (ans.next && ans.next.kind === 'ask' && C.caps && C.caps.jobs) submitAsk(ans.next.prompt, ans.drop.id, null, askFilesOf(ans.next));
      refreshSummary();
    }, function (err) {
      k.busy = ''; paintButtons(k);
      // The words and the files stay in the box until the server has them.
      var kept = ready.length ? ' Your words and files are still here.' : ' Your words are still here.';
      // A refused file says why in the server's own words (attachment_expired, too_many_attachments, words_needed...).
      setNote(k, err && err.code === 'drop_it_off' ? 'Drop it is off on this Mac.' : 'Not dropped: ' + ((err && err.message) || 'the Mac did not answer.') + kept);
    });
  }

  // A drop read as a question runs the Ask with the drop's files (the server names them in next.attachmentIds).
  function askFilesOf(next) {
    var ids = next && Array.isArray(next.attachmentIds) ? next.attachmentIds.filter(function (id) { return MEDIA_ID.test(String(id)); }).slice(0, MAX_ATTS) : [];
    return ids.length ? { attachmentIds: ids } : undefined;
  }

  // ── the thread's history (7.0.39, candidate 1; S1's GET /api/cos-thread/history, docs/cos-thread.md) ──
  // The pinned chat opens on its latest stretch and loads older entries as he scrolls up. Nothing here moves him: an
  // older page is added above with the scroll taking up its height, and a newer one below sticks only when he is already
  // at the end (paintFeed).
  function historyOn() { return threadOn() && !!(C.caps && C.caps.history); }
  // 7.0.39 candidate 2: an Ask from the thread's composer carries cosThread only when the server says it keeps it, and
  // only where the history can show it again (a thread-only chat is in no other list).
  function threadOnlyOn() { return historyOn() && !!(C.caps && C.caps.threadOnly); }
  // 7.0.41 candidate 3: the notes in the flow (breadcrumbs) beside the chats, from the same history route with timeline=1.
  function timelineOn() { return historyOn() && !!(C.caps && C.caps.timeline); }
  var HIST_PAGE = 40, HIST_POLL_MS = 30000, HIST_FILL_PAGES = 5, HIST_NEWER_PAGES = 5;
  var NOTE_KINDS = { notification: 1, session_question: 1, meeting: 1, message: 1 };
  function histValid(e) {
    if (!e || typeof e.id !== 'string' || typeof e.at !== 'string' || !W.toDate(e.at)) return false;
    if (/^t:/.test(e.id)) return e.kind === 'chat' && typeof e.question === 'string';
    // A note: only in timeline mode, only a kind this page knows how to say, with its line and a reference to its source.
    return timelineOn() && /^b:/.test(e.id) && NOTE_KINDS[e.kind] === 1 && typeof e.line === 'string' && !!e.ref && typeof e.ref === 'object';
  }
  /** The history starts again (the timeline turned on or off): nothing held, and any answer in flight is dropped. */
  function histReset() {
    var h = C.hist;
    C.hist = { entries: [], older: null, newest: '', state: 'idle', olderState: 'idle', newerBusy: false, full: {}, fullState: {},
      attach: h.attach, retrying: h.retrying, retryErr: h.retryErr, listening: h.listening, trim: 0 };
  }
  /** Entries into the list, by id: 'older' before, 'newer' after; one already held is replaced where it is. `box` is the
   *  thread's history (C.hist) unless named: 7.0.52's Ask-mode earlier asks (C.back) use the same merge. */
  function histMerge(list, where, box) {
    box = box || C.hist;
    var have = {}, cur = box.entries;
    cur.forEach(function (e, i) { have[e.id] = i; });
    var fresh = [];
    (Array.isArray(list) ? list : []).filter(histValid).forEach(function (e) {
      if (Object.prototype.hasOwnProperty.call(have, e.id)) cur[have[e.id]] = e; else { have[e.id] = -1; fresh.push(e); }
    });
    box.entries = where === 'older' ? fresh.concat(cur) : cur.concat(fresh);
  }
  function histUrl(q) { return '/api/cos-thread/history?limit=' + HIST_PAGE + (timelineOn() ? '&timeline=1' : '') + (q || ''); }
  // Installed once, the first time the history is read (a server without it never gets these): the newer entries every
  // 30 s while the chat is on screen and on focus, and the older ones as he scrolls up (the column, or the page).
  function histListen() {
    if (C.hist.listening) return;
    C.hist.listening = true;
    setInterval(function () { if (!document.hidden && historyOn() && chatVisible()) loadNewer(); }, HIST_POLL_MS);
    window.addEventListener('focus', function () { if (historyOn() && chatVisible()) loadNewer(); });
    window.addEventListener('scroll', onHistScroll, { passive: true });
    document.addEventListener('scroll', function (e) { if (e.target && e.target.hasAttribute && (e.target.hasAttribute('data-cos-feed') || (e.target.id === 'workspace' && W.messagesWorkspaceFrame && W.messagesWorkspaceFrame()))) onHistScroll(); }, { capture: true, passive: true });
  }
  function loadHistory() {
    if (!historyOn() || C.hist.state === 'loading') return;
    if (!TAIL) { watchTail(C.host && C.host.querySelector('[data-cos-feed]')); followLatest(); }
    histListen();
    if (timelineOn()) loadEra();
    if (timelineOn()) loadRoutines();
    C.hist.state = 'loading';
    var H = C.hist;   // an answer for a history that was reset since (the timeline turned on or off) is dropped
    api(histUrl('')).then(function (d) {
      if (H !== C.hist) return;
      C.hist.entries = []; histMerge(d && d.entries, 'newer');
      C.hist.older = d && typeof d.older === 'string' && d.older ? d.older : null;
      C.hist.newest = d && typeof d.newest === 'string' ? d.newest : '';
      C.hist.state = 'ready';
      paintFeed(false);
      fillUp(0);
      reattach();
    }, function () { if (H !== C.hist) return; C.hist.state = 'error'; paintFeed(false); });
  }
  // A short history does not fill the column, so no scroll can ask for more: read older pages until it does (bounded).
  function fillUp(n) {
    var feed = C.host && C.host.querySelector('[data-cos-feed]');
    if (!feed || !C.hist.older || n >= HIST_FILL_PAGES) return;
    var sc = scrollerOf(feed);
    if (sc && sc.scrollHeight > sc.clientHeight + 40) return;
    loadOlder().then(function (ok) { if (ok) fillUp(n + 1); });
  }
  function loadOlder() {
    if (!historyOn() || !C.hist.older || C.hist.olderState === 'loading') return Promise.resolve(false);
    C.hist.olderState = 'loading'; paintHistTop();
    var H = C.hist;
    return api(histUrl('&before=' + encodeURIComponent(C.hist.older))).then(function (d) {
      if (H !== C.hist) return false;
      C.hist.olderState = 'idle';
      keepPlace(function () {
        histMerge(d && d.entries, 'older');
        C.hist.older = d && typeof d.older === 'string' && d.older ? d.older : null;
        paintFeed(false);
      });
      return true;
    }, function () { if (H !== C.hist) return false; C.hist.olderState = 'error'; paintHistTop(); return false; });
  }
  // What arrived since the newest cursor (his own chats from another tab, and later the timeline), page by page.
  // Q1 10:08: the busy mark belongs to one run of pages, and every way out of that run clears it (the page cap included),
  // or the poll and focus reads would stop for good until a reload.
  function loadNewer(n) {
    n = n || 0;
    if (!n && C.hist.newerBusy) return;
    var done = function () { C.hist.newerBusy = false; };
    if (!historyOn() || C.hist.state !== 'ready' || !C.hist.newest || n >= HIST_NEWER_PAGES) { if (n) done(); return; }
    C.hist.newerBusy = true;
    var H = C.hist;
    api(histUrl('&after=' + encodeURIComponent(C.hist.newest))).then(function (d) {
      if (H !== C.hist) return;
      var got = d && Array.isArray(d.entries) ? d.entries : [];
      if (d && typeof d.newest === 'string' && d.newest) C.hist.newest = d.newest;
      if (got.length || (d && Array.isArray(d.updated) && d.updated.length)) { histMerge(got.concat(d.updated || []), 'newer'); rtSaw(got); paintFeed(false); reattach(); }
      // S1 5632c3fb: when the byte cap cuts `updated`, `more` is true with no new chats, so a page of ends alone also
      // reads on (bounded by HIST_NEWER_PAGES; `newest` moves with each page).
      if (d && d.more === true && (got.length || (Array.isArray(d.updated) && d.updated.length))) return loadNewer(n + 1);
      done();
    }, done);
  }
  /** Run a repaint that adds entries ABOVE what he is reading, then put the entry he was looking at back where it was, to
   *  the fraction of a pixel (WebKit measured 0.5 px off when only the total height was compared). With no entry to hold
   *  (an empty column), the total height is taken up instead. */
  function keepPlace(paint, polling) {
    var feed = C.host && C.host.querySelector('[data-cos-feed]');
    if (!feed) { paint(); return; }
    var sc = scrollerOf(feed);
    if (TAIL && sc && sc.scrollHeight - sc.scrollTop - sc.clientHeight >= 80) TAIL.following = false;
    var inner = innerScroller(feed), top0 = inner && inner.getBoundingClientRect ? inner.getBoundingClientRect().top : 0;
    var held = null, attr = '', at = 0;
    var cards = feed.querySelectorAll ? feed.querySelectorAll('[data-hist],[data-item-id],[data-ask]') : [];
    for (var i = 0; i < cards.length; i++) {
      var r = cards[i].getBoundingClientRect();
      if (r.bottom > top0) {
        // 7.0.53 (Codex 3712d0a4 P2): a Reply ready row is held by its session (data-rr-row), which stays the same when a
        // newer reply changes its newest item and moves it; its data-item-id does not.
        attr = cards[i].hasAttribute('data-rr-row') ? 'data-rr-row' : cards[i].hasAttribute('data-hist') ? 'data-hist' : cards[i].hasAttribute('data-item-id') ? 'data-item-id' : 'data-ask';
        held = cards[i].getAttribute(attr); at = r.top; break;
      }
    }
    var h0 = feed.scrollHeight;
    var wasPlacing = PLACING; PLACING = true;
    try { paint(); } finally { PLACING = wasPlacing; }
    var el = held ? feed.querySelector('[' + attr + '="' + held.replace(/["\\]/g, '') + '"]') : null;
    var d = el ? el.getBoundingClientRect().top - at : polling ? 0 : feed.scrollHeight - h0;
    if (!d) return;
    // WebKit keeps a scroll position in whole CSS pixels, and the added height is fractional: a spacer above the history
    // takes the fraction (0 to 1 px), so the scroll is a whole number and nothing on screen moves at all.
    var old = C.hist.trim || 0, trim = ((old - d) % 1 + 1) % 1;
    C.hist.trim = trim; paintTrim(feed);
    var by = Math.round(d + trim - old);
    if (by) { if (inner) inner.scrollTop += by; else window.scrollBy(0, by); }
  }
  function paintTrim(feed) { var sp = feed && feed.querySelector ? feed.querySelector('[data-hist-trim]') : null; if (sp && sp.style) sp.style.height = (C.hist.trim || 0) + 'px'; }
  function histTopHtml() { return '<div class="cc-hist-trim" data-hist-trim aria-hidden="true"></div>' + histTopLine(); }
  function histTopLine() {
    var s = C.hist;
    if (s.state === 'error') return '<p class="tl-start" data-hist-top>Couldn’t load the thread’s history. <button type="button" class="link-btn" data-cos="hist-retry">Try again</button></p>';
    // Lead 10:09: the true start says so, once, so a reader never takes a failed load for the beginning (or the reverse).
    if (!s.older) return s.state === 'ready' ? '<p class="tl-start" data-hist-top>This is the start of your COS thread.</p>' : '';
    if (s.olderState === 'error') return '<p class="tl-start" data-hist-top>Couldn’t load earlier entries. <button type="button" class="link-btn" data-cos="hist-older">Try again</button></p>';
    return '<p class="tl-start" data-hist-top>' + (s.olderState === 'loading' ? 'Loading earlier entries.' : 'Earlier entries load as you scroll up.') + '</p>';
  }
  // The top line changes in place (its height is one line either way), so a load never rebuilds the chat under him.
  function paintHistTop() {
    var el = C.host && C.host.querySelector('[data-hist-top]');
    if (el) el.outerHTML = histTopLine() || '<p class="tl-start" data-hist-top></p>';
  }
  function dayLabel(d) {
    var now = new Date();
    var o = { weekday: 'long', month: 'long', day: 'numeric' };
    if (d.getFullYear() !== now.getFullYear()) o.year = 'numeric';
    var s = d.toLocaleDateString(undefined, o);
    return d.toDateString() === now.toDateString() ? 'Today, ' + s : s;
  }
  function clockOnly(v) { var d = W.toDate(v); return d ? d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) : ''; }
  /** The rows with a day line wherever the local day changes (mock A: "Thursday, November 12", "Today, Friday, November 13"). */
  function withDays(rows) {
    var last = '', out = '';
    rows.forEach(function (r) {
      var d = W.toDate(r.at), k = d ? d.toDateString() : '';
      if (k && k !== last) { out += '<div class="tl-day">' + esc(dayLabel(d)) + '</div>'; last = k; }
      out += r.html;
    });
    return out;
  }
  // 7.0.57 (S1 ef1de8c9): a failed chat's history entry may carry the job's own reason ("Cursor stopped after 3 minutes
  // with no progress ... Ask again."). It is shown as text in place of the fixed words, one line, at most
  // COS_REASON_CHARS: the server's REASON_CHARS (cos-thread.ts), which already cuts it there; this is the page's own cap.
  var COS_REASON_CHARS = 300, COS_FAILED_WORDS = 'This ask did not finish.';
  function failedWords(e) {
    var r = typeof e.reason === 'string' ? e.reason.replace(/\s+/g, ' ').trim() : '';
    if (!r) return COS_FAILED_WORDS;
    return esc(r.length > COS_REASON_CHARS ? r.slice(0, COS_REASON_CHARS - 1) + '\u2026' : r);
  }
  /** One chat from the history: his words with their time, and COS's answer (its preview, or all of it once read). */
  function histHtml(e) {
    var whole = Object.prototype.hasOwnProperty.call(C.hist.full, e.id);
    var text = whole ? C.hist.full[e.id] : String(e.answer || '');
    var fs = C.hist.fullState[e.id] || '';
    // 7.0.39 candidate 2: a chat whose job did not finish keeps only the start of its partial answer; there is no rest.
    var ended = !e.status || e.status === 'completed';
    var clipped = !whole && e.full !== true && !!text && (e.answerChars == null || Number(e.answerChars) > text.length);
    var more = ended && fs !== 'gone' && clipped;
    var t = clockOnly(e.at);
    // Lead 10:09: one persistent thread, so no numbered titles. The answer says who spoke, COS, and when; a message number
    // the chat had is quiet text beside the time ("#12"), so he can match it to Recent. None is drawn when there is none.
    var no = Number.isInteger(e.messageNo) && e.messageNo > 0 ? '<span class="cc-hist-no">#' + e.messageNo + '</span> ' : '';
    var body = text ? W.md(W.structureLensAnswer(text), clipped ? 'preview' : true)
      : '<span class="cc-wait">' + (e.status === 'running' ? 'COS is answering.' : e.status === 'failed' ? failedWords(e)
        : e.status === 'interrupted' ? 'This ask was stopped before it finished.' : 'This answer was not kept.') + '</span>';
    var acts = fs === 'gone' ? '<span class="cc-fine">Only the start of this answer was kept.</span>' : more ? '<button type="button" class="link-btn cc-text-btn" data-cos="hist-full" data-id="' + esc(e.id) + '"' + (fs === 'loading' ? ' disabled' : '') + '>' +
      (fs === 'loading' ? 'Loading the rest…' : 'Show all of it') + '</button>' + (fs === 'error' ? '<span class="cc-fine warn">Couldn’t load the rest.</span>' : '') : '';
    // A failed or stopped chat shows what came through, says it did not finish, and (from its job) offers Ask again: the
    // next generation of the same chat, so it stays one entry (S1's contract).
    if (e.status === 'failed' || e.status === 'interrupted') {
      if (text) acts = '<span class="cc-fine">' + (e.status === 'failed' ? failedWords(e) : 'This ask was stopped before it finished.') + '</span>' + acts;
      if (retryableEntry(e)) {
        var busy = !!C.hist.retrying[e.clientJobId], why = C.hist.retryErr[e.clientJobId];
        acts += '<button type="button" class="cx-btn primary" data-cos="hist-again" data-id="' + esc(e.id) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Asking again…' : 'Ask again') + '</button>' +
          (why ? '<span class="cc-fine warn">' + esc(why) + '</span>' : '');
      }
    }
    return '<div class="cc-line you"><div class="cc-bubble">' + esc(e.question) + '</div>' + (e.sentMedia && e.sentMedia.length ? sentAttsHtml(e.sentMedia) : '') + '<div class="cc-src">' + esc(t) + '</div></div>' +
      '<div class="cc-line cos" data-hist="' + esc(e.id) + '" data-reply-generation="' + esc(e.generation || '') + '"><span class="cc-avatar">' + MARK + '</span><div class="cc-card">' +
      '<p class="cc-card-title"><span>COS</span><span class="cx-time">' + no + esc(t) + '</span></p>' +
      '<div class="cc-answer md">' + body + '</div>' +
      (ended && W.replyExtrasHtml ? '<div data-ask-extras>' + pinnedReplyExtras(e, e) + '</div>' : '') +
      (acts ? '<div class="cc-acts">' + acts + '</div>' : '') + '</div></div>';
  }
  // ── notes in the flow (7.0.41 candidate 3; mock A, thread_A; S1's timeline, docs/cos-thread.md) ──
  // One quiet line in the answer column, its time at the right like a chat's: no box, no mark, no label or chip. Each says
  // what happened in plain words and links to its source. The server gives facts (a kind, a line, a reference, what he
  // did); the words are the page's.
  var NOTE_DONE = { replied: 'You replied.', acted: 'You acted on it.', dismissed: 'You dismissed it.', closed: 'It was closed.', seen: 'You saw it.' };
  var QUESTION_DONE = { moved_on: 'The session moved on before an answer.', session_ended: 'The session ended before an answer.', aged_out: 'It went unanswered.' };
  // A real link (WebKit draws a <button> as one box that cannot wrap, so a long title broke the line). Its href is the same
  // address W.go makes; the click still goes through W.go (onClick), which marks the step for Back, so the link's own
  // default lands on the address already set and adds nothing.
  function hashOf(pane, args) { return '#/' + [pane].concat(args).map(function (x) { return encodeURIComponent(String(x)); }).join('/'); }
  function noteLink(label, attrs, quiet, href) {
    return '<a class="cc-note-link' + (quiet ? ' quiet' : '') + '" href="' + esc(href) + '" data-cos="tl-open" ' + attrs + '>' + label + '</a>';
  }
  // 7.0.109 (screenshot 17): a note's words without the agent harness's wrapper text (W.harnessStrip); display only.
  var HARNESS_KINDS = { session_question: 1, notification: 1 };
  function noteWords(v) { return typeof v === 'string' && W.harnessStrip ? W.harnessStrip(v) : (v == null ? '' : String(v)); }
  function noteHtml(e) {
    var r = e.ref || {}, s = '';
    // Anand slide 7: a routine's message reads as the routine (rtNoteHtml, routine titles below).
    if (e.kind === 'message') { var run = rtRunOf(e); if (run) return rtNoteHtml(e, run); }
    // 7.0.111 (Codex 7.0.110 #4): only words an agent or COS wrote are cleaned. His own are shown as he wrote them: his
    // answer to a session's question, and the question he asked in Messages or on the glasses (a message note's line).
    // 7.0.113 (Codex delta review): and a meeting's title, which he can write himself. Only these two lines are an
    // agent's or COS's: a session's question and a notification COS sent.
    if (HARNESS_KINDS[e.kind]) e = Object.assign({}, e, { line: noteWords(e.line) });
    if (e.kind === 'notification') {
      var q = e.line ? '“' + esc(e.line) + '”' : 'a notification';
      s = 'COS sent ' + (r.id ? noteLink(q, 'data-kind="notification" data-id="' + esc(r.id) + '"', false, hashOf('messages', ['cos'])) : q) + '.' + (NOTE_DONE[e.outcome] ? ' ' + NOTE_DONE[e.outcome] : '');
    } else if (e.kind === 'session_question') {
      var prov = r.provider || 'claude';
      s = 'A ' + (r.type === 'session' && r.id ? noteLink('session', 'data-kind="session" data-provider="' + esc(prov) + '" data-sid="' + esc(r.id) + '"', false, hashOf('sessions', [prov, r.id])) : 'session') +
        (e.line ? ' asked “' + esc(e.line) + '”.' : ' asked you a question.');
      if (e.outcome === 'answered') s += typeof e.answer === 'string' && e.answer ? ' You answered “' + esc(e.answer) + '”.' : ' You answered.';
      else if (QUESTION_DONE[e.outcome]) s += ' ' + QUESTION_DONE[e.outcome];
    } else if (e.kind === 'meeting') {
      s = 'Meeting recorded: ' + (r.domain && r.month && r.filename
        ? noteLink(esc(e.line), 'data-kind="meeting" data-domain="' + esc(r.domain) + '" data-month="' + esc(r.month) + '" data-file="' + esc(r.filename) + '"', false, hashOf('meetings', [r.domain, r.month, r.filename])) : esc(e.line));
    } else if (e.kind === 'message') {
      // Lead 11:5x: "Asked on glasses" only when the row says so; never a device the row does not carry. The number links
      // to the message only in the era the Mac is on now (an older era's number names another message there).
      var no = Number.isInteger(r.no) && r.no > 0 ? r.no : 0;
      var num = !no ? '' : C.msgEra && r.era === C.msgEra ? noteLink('#' + no, 'data-kind="message" data-no="' + no + '"', true, hashOf('messages', ['m', no])) : '<span class="cc-note-no">#' + no + '</span>';
      s = (e.surface === 'glasses' ? 'Asked on glasses' : 'Asked in Messages') + (e.line ? ': “' + esc(e.line) + '”' : '') + (num ? ' ' + num : '');
    }
    return '<p class="cc-note" data-hist="' + esc(e.id) + '"><span></span><span class="cc-note-text">' + s + '</span><span class="cc-note-t">' + esc(clockOnly(e.at)) + '</span></p>';
  }
  /** A note's link. A notification opens its own card in this chat (the older questions are opened if it is filed there). */
  function openNote(t) {
    var k = t.getAttribute('data-kind');
    if (k === 'session') return W.go('sessions', [t.getAttribute('data-provider') || 'claude', t.getAttribute('data-sid')]);
    if (k === 'meeting') return W.go('meetings', [t.getAttribute('data-domain'), t.getAttribute('data-month'), t.getAttribute('data-file')]);
    if (k === 'message') return W.go('messages', ['m', t.getAttribute('data-no')]);
    if (k === 'notification') {
      C.focusItem = t.getAttribute('data-id') || '';
      if (!showFocusItem() && !C.archiveOpen) toggleArchive();
      else if (C.focusItem) { C.focusItem = ''; W.toast('That notification is no longer kept in this chat.'); }
    }
  }
  // ── BEGIN routine titles (Anand slide 7, 2026-12-04) ──
  // A routine's message was drawn as its whole request: Asked in Messages: “Morning brief for Anand. Friday, November
  // 27, 2026, 07:00 A…” #7, three lines that repeat the date the day line above it already shows. It now reads as the
  // routine's name, what the run found, its time and Open; a run that failed says so, with Run it now on today's.
  // Messages' Recent rows take the same name and line (panes/messages.js, W.routineTitles.view). Display only, from what
  // the Mac already keeps: the routines' own run records (GET /api/routines and their runs: status, times, the start of
  // the answer), matched to a message by its era and number. No model is called and no stored row is rewritten, so old
  // rows read the same way. A server without these routes, or a message no run names, is drawn as before.
  var RT = { state: 'idle', at: 0, names: {}, enabled: {}, until: {}, nextRuns: [], runs: [], byKey: {}, running: {}, polls: 0, late: false, timer: null, timerAt: 0, sawAt: 0, shown: false, owed: false, owedAt: 0, loading: false, briefRuns: [], skillRuns: [], retries: 0, retryAt: 0, dueReads: {} };
  var RT_RUNS = 30, RT_LINE_MAX = 120, RT_NAME_MAX = 60, RT_PREVIEW_CHARS = 120, RT_POLL_MS = 60000, RT_POLLS = 30;
  // A read older than RT_STALE_MS is made again when the thread is shown or the page is visible again; a routine's
  // scheduled run is read RT_AFTER_RUN_MS after its time (a brief takes minutes); a new note is read RT_SAW_MS on.
  var RT_STALE_MS = 10 * 60000, RT_AFTER_RUN_MS = 5 * 60000, RT_SAW_MS = 30000;
  // A run still going after RT_POLLS reads a minute apart (a provider run can take 21 minutes and more waiting to start)
  // gets one more read RT_LATE_MS after the last. After that the poll never resumes for it while `late` is set; a run
  // that finishes later is picked up by the next read of any other kind: the next scheduled run's read, the thread shown
  // or the page visible again with the last read over RT_STALE_MS old or owed (rtWake), a new message note no run names
  // (rtSaw), or Run it now. The read that finds no run going clears `late` and the poll count.
  var RT_LATE_MS = 30 * 60000;
  var RT_FAILED = { failed: 1, interrupted: 1, submit_failed: 1 };
  var RT_ENDED = { completed: 1, failed: 1, interrupted: 1, canceled: 1, submit_failed: 1, unknown: 1 };
  var RT_MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  var RT_DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  // The morning brief's own section labels (lib/morning-brief-prompt.ts). In the start of an answer whose line breaks
  // were folded away (a run's preview) they run into the words: one at the start is dropped, and the next one ends it.
  var RT_LABELS = 'CALENDAR|FROM RECENT MEETINGS|DUE|WAITING ON YOU|MOVING|CARRY THIS|BODY|OPENING|PULSE|ALSO|SKILL \\/[\\w:.-]+';
  var RT_LEAD = new RegExp('^(?:' + RT_LABELS + ')(?::|\\s|$)\\s*'), RT_NEXT = new RegExp('\\s(?:' + RT_LABELS + ')(?=:|\\s|$)');
  function rtBound(s, n) {
    s = String(s || '').replace(/\s+/g, ' ').trim();
    if (s.length <= n) return s;
    var cut = s.slice(0, n - 1), sp = cut.lastIndexOf(' ');
    return (sp > n / 2 ? cut.slice(0, sp) : cut).replace(/[\s,;:.]+$/, '') + '\u2026';
  }
  function rtTrimLead(s) { return s.replace(/^[\s,.;:|\u00b7\u2013\u2014-]+/, ''); }
  // One line as it reads: no Markdown marks, no link targets, one space between words.
  function rtClean(s) {
    return String(s).replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
      .replace(/^\s*(?:#{1,6}|>|[-*+\u2022]|\d{1,3}[.)])\s+/, '').replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
  }
  // A section label on its own line: no small letters ("CALENDAR", "DUE"), or a few words ending in a colon ("Calendar:").
  function rtLabelLine(s) { return (s.length <= 40 && !/[a-z]/.test(s) && /[A-Z]{2}/.test(s)) || (/:$/.test(s) && s.split(' ').length <= 4); }
  // The day the row's day line shows, where a line opens with it: "Friday, November 27, 2026, 07:00 America/Chicago",
  // "Fri Nov 27", "November 27th", "2026-11-27", "11/27". Only at the start of a line, never inside a sentence.
  function rtDateRe(d) {
    var wd = RT_DAYS[d.getDay()], mo = RT_MONTHS[d.getMonth()], day = d.getDate(), y = d.getFullYear(), m = d.getMonth() + 1;
    var md = '(?:' + mo + '|' + mo.slice(0, 3) + ')\\.?\\s+' + day + '(?:st|nd|rd|th)?(?:,?\\s+' + y + ')?';
    var iso = y + '-' + ('0' + m).slice(-2) + '-' + ('0' + day).slice(-2), us = m + '\\/' + day + '(?:\\/' + y + ')?';
    var clock = '(?:,?\\s+(?:at\\s+)?\\d{1,2}:\\d{2}(?:\\s*[ap]\\.?m\\.?(?![a-z]))?(?:\\s+[A-Za-z]+\\/[A-Za-z_]+)?)?';
    return new RegExp('^(?:(?:' + wd + '|' + wd.slice(0, 3) + ')\\.?,?\\s+)?(?:' + md + '|' + iso + '|' + us + ')(?!\\d)' + clock, 'i');
  }
  /** What a routine's answer found, in one bounded line: its first line that is not a label, its own heading only when
   *  that says more than the routine's name and the day, and never an "unavailable" line while a real one follows. */
  function routineFinding(text, name, when) {
    var d = when && W.toDate ? W.toDate(when) : null, date = d ? rtDateRe(d) : null;
    var named = name ? new RegExp('^' + String(name).replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w])', 'i') : null;
    var lines = String(text == null ? '' : text).split(/\r?\n/), spare = '';
    for (var i = 0; i < lines.length; i++) {
      var s = rtClean(lines[i]);
      if (!s || rtLabelLine(s)) continue;
      if (named && named.test(s)) s = rtTrimLead(rtTrimLead(s.replace(named, '')).replace(/^for\s+[^,.:;]{1,40}[,.:;]\s*/i, ''));
      if (date) s = rtTrimLead(s.replace(date, ''));
      s = rtTrimLead(s.replace(RT_LEAD, ''));
      var cut = RT_NEXT.exec(s);
      if (cut) s = s.slice(0, cut.index).trim();
      if (!s || rtLabelLine(s)) continue;
      if (/^[^:]{1,40}:\s*unavailable\b/i.test(s)) { spare = spare || s; continue; }
      return rtBound(s, RT_LINE_MAX);
    }
    return spare ? rtBound(spare, RT_LINE_MAX) : '';
  }
  /** The routine's name: its own (GET /api/routines), the morning brief's, or the one its request was written with. */
  function routineName(id, query) {
    var n = (id && RT.names[id]) || (id === 'morning-brief' ? 'Morning brief' : '');
    if (!n) { var m = /^Scheduled COS routine "([^"\n]{1,80})"/.exec(String(query || '')); n = m ? m[1] : ''; }
    return rtBound(n, RT_NAME_MAX) || 'Routine';
  }
  /** A Recent row's title and line (panes/messages.js): null for a row no routine made. */
  function routineView(t) {
    if (!t || t.origin !== 'routine') return null;
    var name = routineName(t.originId, t.query);
    if (!String(t.text || '').trim()) return { title: name, line: 'This run came back empty.', empty: true };
    return { title: name, line: routineFinding(t.text, name, t.queryTimestamp || t.timestamp) };
  }
  function rtKey(era, no) { return String(era || 'legacy') + ':' + no; }
  /** The run that made this message note, or null. */
  function rtRunOf(e) {
    var r = e && e.ref;
    return r && r.type === 'message' && Number.isInteger(r.no) && Object.prototype.hasOwnProperty.call(RT.byKey, rtKey(r.era, r.no)) ? RT.byKey[rtKey(r.era, r.no)] : null;
  }
  function rtDay(v) { var d = W.toDate(v); return d ? d.toDateString() : ''; }
  /** A later run of the same routine on the same day that finished or is still going: the day was not left without one. */
  function rtLater(run) {
    var t = Date.parse(run.firedAt);
    return RT.runs.some(function (o) {
      return o !== run && o.routineId === run.routineId && o.day === run.day && Date.parse(o.firedAt) > t && (o.status === 'completed' || !RT_ENDED[o.status]);
    });
  }
  /** What the run found, from the start of its answer the Mac keeps (null: it finished with no answer; '': not kept). */
  function rtFound(run, name, at) {
    var src = typeof run.preview === 'string' ? run.preview : '';
    if (!src.trim()) return run.status === 'completed' && run.completedAt ? null : '';
    var line = routineFinding(src, name, at);
    // The preview stops at RT_PREVIEW_CHARS: a line that runs to its end was cut there.
    var tail = src.replace(/\s+/g, ' ').trim();
    if (line && src.length >= RT_PREVIEW_CHARS && !/\u2026$/.test(line) && tail.slice(-line.length) === line) {
      var sp = line.lastIndexOf(' ');
      line = (sp > 0 ? line.slice(0, sp) : line).replace(/[\s,;:.]+$/, '') + '\u2026';
    }
    return line;
  }
  /** A routine's note in the thread (e: its message note, or null for a failed run no note names). */
  function rtNoteHtml(e, run) {
    var name = routineName(run.routineId, ''), st = String(run.status || ''), at = e ? e.at : run.firedAt;
    var fired = clockOnly(run.firedAt || at), title = name, line = '', acts = '', time = at;
    var r = (e && e.ref) || {}, no = Number.isInteger(r.no) && r.no > 0 ? r.no : 0;
    var open = !no ? '' : C.msgEra && r.era === C.msgEra ? noteLink('Open #' + no, 'data-kind="message" data-no="' + no + '"', true, hashOf('messages', ['m', no])) : '<span class="cc-note-no">#' + no + '</span>';
    if (RT_FAILED[st] || st === 'canceled') {
      var stopped = st === 'canceled', today = rtDay(run.firedAt || at) === new Date().toDateString(), later = rtLater(run);
      var what = run.routineId === 'morning-brief' ? 'brief' : 'result';
      title = name + (stopped ? ' was stopped' : ' didn\u2019t run');
      line = 'The ' + fired + ' run ' + (stopped ? 'was stopped before it finished' : 'failed') + (later || stopped ? '.' : ', so there is no ' + what + (today ? ' today.' : ' for that day.'));
      if (!stopped && today && !later && RT.names[run.routineId] && RT.enabled[run.routineId] !== false) {
        var busy = !!RT.running[run.routineId];
        acts = '<button type="button" class="cx-btn quiet cc-rt-run" data-cos="rt-run" data-id="' + esc(run.routineId) + '"' + (busy ? ' disabled' : '') + '>' + (busy ? 'Starting\u2026' : 'Run it now') + '</button>';
      }
      time = run.firedAt || at;
    } else if (st === 'completed') {
      var found = rtFound(run, name, at);
      if (found === null) { title = name + ' came back empty'; line = 'The ' + fired + ' run finished with no answer.'; }
      else line = found;
      acts = open;
      time = run.completedAt || at;
    } else if (RT_ENDED[st]) acts = open;   // ended, and what it found is no longer kept
    else line = 'Running now.';
    return '<p class="cc-note cc-rt" data-hist="' + esc(e ? e.id : 'rt:' + run.id) + '"><span></span><span class="cc-note-text"><span class="cc-rt-name">' + esc(title) + '</span>' +
      (line ? '<span class="cc-rt-line">' + esc(line) + '</span>' : '') + (acts ? '<span class="cc-rt-acts">' + acts + '</span>' : '') +
      '</span><span class="cc-note-t">' + esc(clockOnly(time)) + '</span></p>';
  }
  /** Failed runs that no message note names get rows of their own, inside the stretch shown. A run refused before it
   *  was admitted never had a message; one that failed after it has its turn removed when it ends, so it has a note
   *  only if the timeline's sweep caught the turn while it ran (that note is drawn by rtNoteHtml, not here). */
  function rtGapRows() {
    if (!timelineOn() || RT.state !== 'ready' || C.hist.state !== 'ready') return [];
    var have = {}, oldest = '';
    C.hist.entries.forEach(function (e) {
      if (e.kind === 'message' && e.ref) have[rtKey(e.ref.era, e.ref.no)] = 1;
      if (!oldest || String(e.at) < oldest) oldest = String(e.at);
    });
    // One row a day per routine: the scheduler's retries of a failed admission are each a run (runs come newest first).
    var said = {};
    return RT.runs.filter(function (r) {
      var t = Date.parse(r.firedAt);
      if (!RT_FAILED[r.status] || !isFinite(t) || (Number.isInteger(r.globalMsgNum) && have[rtKey(r.messageEra, r.globalMsgNum)]) || rtLater(r)) return false;
      if (said[r.routineId + '|' + r.day]) return false;
      said[r.routineId + '|' + r.day] = 1;
      return !C.hist.older || (!!oldest && new Date(t).toISOString() >= oldest);
    }).map(function (r) { return { at: new Date(Date.parse(r.firedAt)).toISOString(), html: rtNoteHtml(null, r) }; });
  }
  // Breadcrumbs (W.layoutCrumb, POST /api/diag/client): a routine read that failed and a Run it now that was refused,
  // so a server that never answers does not just look quiet. Fixed labels and numbers only (an HTTP status, "network",
  // "timeout", a refusal code), never words; one of each kind a page load (RT.crumbs), at most three tries each.
  function rtWhy(err) {
    if (err && typeof err.status === 'number' && isFinite(err.status)) return err.status;
    return err && err.code === 'timeout' ? 'timeout' : 'network';
  }
  function rtCrumb(kind, data) {
    RT.crumbs = RT.crumbs || {};
    var c = RT.crumbs[kind] = RT.crumbs[kind] || { sent: false, tries: 0 };
    if (c.sent || c.tries >= 3 || !W.layoutCrumb) return;
    c.tries++;
    try { c.sent = !!W.layoutCrumb('routine-' + kind, data); } catch (_e) { /* a breadcrumb never breaks the chat */ }
  }
  /** The routines and their recent runs. Read when the thread's history first loads; after that only on the one timer
   *  (rtNext: a run still going, a routine's next scheduled run plus RT_AFTER_RUN_MS, a new note no run names), when
   *  the thread is shown or the page is visible again with the last read over RT_STALE_MS old or owed (rtWake), after
   *  a read that failed (rtRetry), and after Run it now (answered, or not answered in time). */
  function loadRoutines(force) {
    if (RT.loading || (!force && RT.state !== 'idle')) return;
    RT.loading = true;   // RT.state stays as it was: rows and notes keep drawing from the last good read meanwhile
    var why = ['ok', 'ok', 'ok'];
    var soft = function (p, i) { return p.then(function (d) { return d; }, function (err) { why[i] = rtWhy(err); return null; }); };
    Promise.all([soft(api('/api/routines'), 0), soft(api('/api/routines/morning-brief/runs?limit=' + RT_RUNS), 1), soft(api('/api/routines/runs?limit=' + RT_RUNS), 2)]).then(function (r) {
      RT.loading = false;
      RT.at = Date.now();
      var failed = why.some(function (w) { return w !== 'ok'; });
      if (failed) rtCrumb('reads', { rl: why[0], br: why[1], sr: why[2], n: why.filter(function (w) { return w !== 'ok'; }).length });
      // Round two (review): a read that failed never erases what the last good one showed. Only the lists that answered
      // are replaced; with none, everything stays as it was (an older server, or the Mac out of reach, before any good
      // read: drawn as before).
      if (r[0]) {
        var names = {}, enabled = {}, nextRuns = [], until = {};
        (Array.isArray(r[0].routines) ? r[0].routines : []).forEach(function (x) {
          if (x && typeof x.id === 'string' && typeof x.name === 'string' && x.name.trim()) { names[x.id] = x.name; enabled[x.id] = x.enabled !== false; }
          var next = x && typeof x.nextRunAt === 'string' ? Date.parse(x.nextRunAt) : NaN;
          var open = x && x.breakerState && typeof x.breakerState.openUntil === 'string' ? Date.parse(x.breakerState.openUntil) : NaN;
          if (x && typeof x.id === 'string' && isFinite(open)) until[x.id] = open;
          if (isFinite(next)) nextRuns.push(next);
        });
        RT.names = names; RT.enabled = enabled; RT.until = until; RT.nextRuns = nextRuns;
        // A next run time the Mac still reports after it passed on this page's clock (a clock ahead of the Mac's): one
        // more read is counted against it (rtDue).
        var dueReads = {}, now = Date.now();
        nextRuns.forEach(function (t) { dueReads[t] = (RT.dueReads[t] || 0) + (t <= now ? 1 : 0); });
        RT.dueReads = dueReads;
      } else RT.nextRuns.forEach(function (t) { if (t <= Date.now()) RT.dueReads[t] = (RT.dueReads[t] || 0) + 1; });   // the list failed: the read still counts (round three)
      if (r[1]) RT.briefRuns = rtRunsFrom(r[1], 'morning-brief');
      if (r[2]) RT.skillRuns = rtRunsFrom(r[2], '');
      if (r[0] || r[1] || r[2]) {
        var byKey = {};
        RT.runs = (RT.briefRuns || []).concat(RT.skillRuns || []);
        RT.runs.forEach(function (run) { if (Number.isInteger(run.globalMsgNum) && !byKey[rtKey(run.messageEra, run.globalMsgNum)]) byKey[rtKey(run.messageEra, run.globalMsgNum)] = run; });
        RT.byKey = byKey; RT.state = 'ready';
      }
      if (!failed) RT.retries = 0;
      if (RT.state === 'ready' && !RT.runs.some(rtGoing)) { RT.polls = 0; RT.late = false; }
      rtNext();
      if (failed) rtRetry();
      if (timelineOn() && C.hist.state === 'ready') paintFeed(false);
    });
  }
  function rtRunsFrom(d, id) {
    var out = [];
    (d && Array.isArray(d.runs) ? d.runs : []).forEach(function (x) {
      if (!x || typeof x !== 'object' || typeof x.firedAt !== 'string') return;
      var run = Object.assign({}, x, { routineId: id || (typeof x.routineId === 'string' ? x.routineId : '') });
      if (run.routineId) out.push(run);
    });
    return out;
  }
  // A read that failed (all of it or part) is tried again once on the one timer, RT_RETRY_MS[n] on: a minute, then five,
  // then no more. After that the read is owed, and made at the next shown or visible wake or the next scheduled read.
  // A full read resets the count. Hidden, the timer reads nothing (rtFire), as for every read.
  var RT_RETRY_MS = [60000, 5 * 60000];
  function rtRetry() {
    var n = RT.retries || 0;
    if (n >= RT_RETRY_MS.length || !RT.shown) { RT.owed = true; return; }
    RT.retries = n + 1;
    RT.retryAt = Date.now() + RT_RETRY_MS[n];
    rtSet(RT.retryAt);
  }
  // ── the one timer (review fix, 2026-12-04) ──
  // Every later read of the runs goes through ONE timer, RT.timer, set for the earliest of: a minute on while a run is
  // still going (at most RT_POLLS such reads in a row, then one more RT_LATE_MS on, then none for that run until a
  // read finds no run going), the earliest next run a routine reports (nextRunAt from GET /api/routines) plus
  // RT_AFTER_RUN_MS, and RT_SAW_MS after a new message note no run names. So a brief that fails at
  // 07:00 while the page has been open since 06:30 gets its row at about 07:05 with no reload.
  // How it stops: setting a timer first clears the one alive, so there is never more than one. It is cleared when the
  // thread leaves the screen (mount(host, false), or any route that is not the COS thread while its chat is not on
  // screen: another pane, a numbered message, an archive day), and the read it would have made is owed from its time:
  // shown again after that time, the read is made at once; before it, the timer is set again. It reads at most once when it fires; on a hidden page it reads nothing and owes the read,
  // which is made when the page is visible again (and then sets the next one). A read that fails sets one retry, a
  // minute on, then five (rtRetry), then none: the read is owed to the next wake. With no run going, no routine
  // scheduled and no retry left, none is set. Shown again, or visible again, with the last read more than
  // RT_STALE_MS old, one read is made.
  function rtGoing(x) { return !RT_ENDED[x.status] && Date.parse(x.firedAt) > Date.now() - 12 * 3600000; }
  function rtClear() { if (RT.timer) clearTimeout(RT.timer); RT.timer = null; RT.timerAt = 0; }
  /** The one timer, at `at` (ms), unless the one alive is sooner. */
  function rtSet(at) {
    if (!isFinite(at) || !RT.shown) return;
    if (RT.timer && RT.timerAt <= at) return;
    rtClear();
    RT.timerAt = at;
    RT.timer = setTimeout(rtFire, Math.min(Math.max(0, at - Date.now()), 0x7fffffff));
  }
  function rtFire() {
    var going = RT.runs.some(rtGoing);
    RT.timer = null; RT.timerAt = 0; RT.sawAt = 0;
    if (RT.retryAt && RT.retryAt <= Date.now()) RT.retryAt = 0;
    if (!RT.shown || !timelineOn()) return;
    if (document.hidden) { RT.owed = true; return; }
    if (going && RT.polls >= RT_POLLS) RT.late = true;   // this is the one late read
    else if (going) RT.polls++;
    loadRoutines(true);
  }
  // A run time the last good read reported as next (RT.nextRuns: the Mac's own times, each still to come on the Mac
  // when it was read) that has passed since: read at once on show or wake, and soon after any read. /api/routines sends
  // no "now" of the Mac's, so the other end is this page's clock (app.js keeps the Mac's offset for Sessions,
  // sxServerTime, but does not hand it to panes). A page clock ahead of the Mac's reads early: the Mac then still reports
  // the same time, and it is read again a minute later, at most RT_DUE_READS times for one time.
  var RT_DUE_READS = 15;
  function rtDueOk(t) { return (RT.dueReads[t] || 0) < RT_DUE_READS; }
  function rtDue() { var now = Date.now(); return RT.nextRuns.some(function (t) { return t <= now && rtDueOk(t); }); }
  /** After a read: the next time to read, if any. */
  function rtNext() {
    if (RT.state !== 'ready') return;
    var now = Date.now(), at = Infinity;
    if (RT.runs.some(rtGoing)) at = RT.polls < RT_POLLS ? now + RT_POLL_MS : RT.late ? Infinity : now + RT_LATE_MS;
    RT.nextRuns.forEach(function (t) {
      if (t + RT_AFTER_RUN_MS > now) at = Math.min(at, t + RT_AFTER_RUN_MS);
      else if (rtDueOk(t)) at = Math.min(at, now + RT_POLL_MS);   // passed with no read after it: soon, never dropped
    });
    if (RT.sawAt) at = Math.min(at, RT.sawAt);
    if (RT.retryAt > now) at = Math.min(at, RT.retryAt);
    rtSet(at);
  }
  /** The thread is on screen (mount) or not. Off clears the timer; the read it would have made is owed from its time
   *  (RT.owedAt), so shown again after that time it is made at once, and before it the timer is simply set again. */
  function rtShown(on) {
    var was = RT.shown;
    RT.shown = !!on;
    if (!RT.shown) { if (RT.timer) RT.owedAt = RT.owedAt ? Math.min(RT.owedAt, RT.timerAt) : RT.timerAt; rtClear(); return; }
    if (!was) rtWake();
  }
  /** Shown again, or the page visible again: a read if one is owed, a run time passed since the last read (rtDue), or
   *  the last read is stale; else the next timer. */
  function rtWake() {
    if (!RT.shown || document.hidden || !timelineOn() || RT.loading) return;
    var owed = RT.owed || (RT.owedAt && RT.owedAt <= Date.now());
    RT.owedAt = 0;
    if (owed || rtDue() || (RT.at && Date.now() - RT.at > RT_STALE_MS)) { RT.owed = false; loadRoutines(true); return; }
    rtNext();
  }
  document.addEventListener('visibilitychange', function () { if (!document.hidden) rtWake(); });
  // Left the COS thread: the reply box's own test for it (setSendAs above), unless its chat is still on screen beside the
  // list (a desk at #/messages). A numbered message or an archive day replaces the pane without mount(host, false).
  if (W.onRoute) W.onRoute(function (r) { if (!(r && r.pane === 'messages' && r.args && r.args[0] === 'cos') && !chatVisible()) rtShown(false); });
  // New message notes that no run names yet (a routine that fired while the chat was open): the runs are read again,
  // RT_SAW_MS after the last read at the soonest, on the same timer.
  function rtSaw(list) {
    if (RT.state !== 'ready') return;
    if (!(list || []).some(function (e) { return e && e.kind === 'message' && /^b:/.test(String(e.id)) && !rtRunOf(e); })) return;
    RT.sawAt = Math.max(Date.now(), RT.at + RT_SAW_MS);
    rtSet(RT.sawAt);
  }
  // Run now waits at most RT_RUN_WAIT_MS (the wait every job admission on this page uses), so Starting never sticks; a
  // run that did start in the meantime shows on the read made after it.
  var RT_RUN_WAIT_MS = 30000;
  /** When a paused routine may run again, in local words ("3:40 PM", or "Fri 3:40 PM" on another day), or ''. From the
   *  routine list's breakerState, else the time in the refusal itself; never the stamp as the server wrote it. */
  function rtUntil(id, err) {
    var t = RT.until && isFinite(RT.until[id]) ? RT.until[id] : NaN;
    if (!isFinite(t)) { var m = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})/.exec(String((err && err.message) || '')); t = m ? Date.parse(m[0]) : NaN; }
    if (!isFinite(t)) return '';
    var d = new Date(t), clock = d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    return d.toDateString() === new Date().toDateString() ? clock : d.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + clock;
  }
  /** Run now refused or not answered: one plain line that says what to do, by the refusal's code (lib/morning-brief-
   *  scheduler.ts runNowInner, lib/routines-scheduler.ts runNow, routes/routines.ts). Never the server's own text, which
   *  names an environment setting and writes the breaker's time as a stamp. */
  function rtRefusal(id, err) {
    var code = err && err.code ? String(err.code) : '';
    // COS_ROUTINES has no switch in COS Control (read 2026-12-04), so the line says where it is: COS on your Mac.
    if (code === 'routines_off') return 'Routines are off for COS on your Mac, so this one can\u2019t run. Turn routines back on for COS on your Mac, then try again.';
    if (code === 'durable_jobs_off') return 'Background jobs are off for COS on your Mac. Turn them on in COS Control, then try again.';
    if (code === 'admissions_closed') return 'COS on your Mac is in maintenance. Try again in a moment.';
    if (code === 'breaker_open') { var t = rtUntil(id, err); return 'Paused after repeated failures. ' + (t ? 'Try again after ' + t + '.' : 'Try again later.'); }
    if (code === 'brief_in_progress' || code === 'routine_in_progress') return 'It\u2019s already running. It shows here when it\u2019s done.';
    if (code === 'manual_runs_exhausted' || code === 'daily_cap_reached' || code === 'global_cap_reached') return 'It can\u2019t run again today. It runs again at its next scheduled time.';
    if (code === 'skill_missing') return 'Its skill isn\u2019t in this COS workspace anymore. Change the routine in COS Control on your Mac.';
    if (code === 'routine_not_found') return 'This routine doesn\u2019t exist on your Mac anymore.';
    if (code === 'timeout') return 'Your Mac didn\u2019t answer in time. Try again in a moment.';
    if (code === 'unreachable') return 'Your Mac can\u2019t be reached. Check that it\u2019s awake, then try again.';
    return 'It didn\u2019t start. Try again in a moment.';
  }
  /** Run it now, on today's failed run (POST /api/routines/:id/run, the routine's own Run now and its limits). */
  function rtRun(id) {
    if (!id || RT.running[id]) return;
    RT.running[id] = true; paintFeed(false);
    api('/api/routines/' + encodeURIComponent(id) + '/run', { method: 'POST', body: {}, timeoutMs: RT_RUN_WAIT_MS }).then(function () {
      RT.running[id] = false; RT.polls = 0; RT.late = false; RT.owed = false;
      W.toast(routineName(id, '') + ' started. It shows here when it\u2019s done.');
      loadRoutines(true);
    }, function (err) {
      RT.running[id] = false;
      var code = err && typeof err.code === 'string' && /^[a-z0-9_]{1,24}$/.test(err.code) ? err.code : err && err.code ? 'other' : 'none';
      rtCrumb('run', { code: code, status: err && typeof err.status === 'number' ? err.status : 0 });
      W.toast(rtRefusal(id, err));
      paintFeed(false);
      // No answer in time: it may have started anyway, and the next read shows it.
      if (err && (err.code === 'timeout' || err.code === 'unreachable')) loadRoutines(true);
    });
  }
  W.routineTitles = { view: routineView, finding: routineFinding, name: routineName, _state: function () { return RT; }, _shown: rtShown };
  // ── END routine titles ──
  /** Scroll to the card C.focusItem names, if it is drawn (his tap asked for it). True when it was. */
  function showFocusItem() {
    // First: an expired or overtaken Back placement is dropped (returnPending), so C.focusTop is only ever this card's,
    // still in time.
    returnPending();
    var id = C.focusItem;
    var el = id && C.host && C.host.querySelector('[data-item-id="' + String(id).replace(/["\\]/g, '') + '"]');
    // 7.0.53: an earlier Reply ready folded into its session's row is shown as that row (a notification or phone link
    // can name it).
    if (!el && id) { var grp = rrGroups(C.items).filter(function (g) { return g.items.some(function (x) { return x.id === id; }); })[0]; if (grp) el = C.host.querySelector('[data-rr-row="' + String(grp.key).replace(/["\\]/g, '') + '"]'); }
    if (!el) return false;
    var ft = C.focusTop;
    C.focusItem = '';
    if (TAIL) TAIL.following = false;
    // Back from Open result: the card goes back to the same distance from the top of the view it had when he tapped.
    C.focusTop = null; C.focusQuiet = false;
    if (ft && el.getBoundingClientRect) {
      var by = el.getBoundingClientRect().top - ft.top;
      var sc = innerScroller(C.host.querySelector('[data-cos-feed]'));
      if (sc) sc.scrollTop += by;
      else window.scrollBy(0, by);
      return true;
    }
    if (el.scrollIntoView) el.scrollIntoView({ block: 'center' });
    return true;
  }
  // The era the Mac's message numbers are in now (GET /api/message-counter), read once with the timeline.
  function loadEra() {
    if (C.msgEraLoading) return;
    C.msgEraLoading = true;
    api('/api/message-counter').then(function (d) {
      C.msgEra = d && typeof d.era === 'string' && d.era ? d.era : '';
      if (timelineOn()) paintFeed(false);
    }, function () { C.msgEraLoading = false; });
  }
  // "Show all of it": the whole answer (S1's GET /api/cos-thread/entry/:id), drawn in place in its own card.
  function loadFull(id) {
    if (!id || C.hist.fullState[id] === 'loading') return;
    C.hist.fullState[id] = 'loading'; paintHistCard(id);
    api('/api/cos-thread/entry/' + encodeURIComponent(id)).then(function (d) {
      var e = d && d.entry;
      // Only an answer the server says is whole replaces the preview; otherwise the rest was not kept, and the card says so.
      if (e && typeof e.answer === 'string' && e.full === true) { C.hist.full[id] = e.answer; delete C.hist.fullState[id]; }
      else if (e && typeof e.answer === 'string') C.hist.fullState[id] = 'gone';
      else C.hist.fullState[id] = 'error';
      paintHistCard(id);
    }, function () { C.hist.fullState[id] = 'error'; paintHistCard(id); });
  }
  function paintHistCard(id) {
    var el = C.host && C.host.querySelector('[data-hist="' + id.replace(/["\\]/g, '') + '"]');
    var e = C.hist.entries.filter(function (x) { return x.id === id; })[0];
    if (!el || !e) return;
    var box = document.createElement('div'); box.innerHTML = histHtml(e);
    var card = box.querySelector('[data-hist]');
    if (card) {
      var open = el.querySelector('.reply-sources[open]');
      var sources = open && card.querySelector('.reply-sources');
      if (sources) sources.open = true;
      el.replaceWith(card);
    }
  }
  // Near the top of the history: read the page before it. The chat column scrolls on its own from 860 px, the page below.
  function onHistScroll() {
    if (!historyOn() || !C.hist.older || C.hist.olderState !== 'idle' || !chatVisible()) return;
    var feed = C.host && C.host.querySelector('[data-cos-feed]');
    if (!feed) return;
    var sc = innerScroller(feed);
    var near = sc ? sc.scrollTop < 300 : feed.getBoundingClientRect().top > -300;
    if (near) loadOlder();
  }

  // ── thread-only chats (7.0.39, candidate 2; S1's docs/cos-thread.md "Thread-only chats") ──
  // A chat still running that this page did not send (another tab, or before a reload): find its job by its client id and
  // follow it as a live card, once per page. A job already ended, or gone, stays the history's card; the next read of the
  // newer entries brings its end.
  function jobGen(e) { return Number.isInteger(e && e.generation) && e.generation >= 1 ? e.generation : 1; }
  function reattach() {
    if (!historyOn() || !askOn()) return;
    var live = {}; C.asks.forEach(function (a) { live[a.cid] = 1; });
    C.hist.entries.forEach(function (e) {
      var cid = e.clientJobId;
      if (e.status !== 'running' || typeof cid !== 'string' || !cid || live[cid] || C.hist.attach[cid]) return;
      var gen = jobGen(e);
      C.hist.attach[cid] = 'trying';
      api('/api/query-jobs/by-client/' + encodeURIComponent(cid) + '?generation=' + gen).then(function (d) {
        var job = d && d.job;
        if (!job || C.asks.some(function (x) { return x.cid === cid; })) { C.hist.attach[cid] = 'gone'; return; }
        var a = threadAsk(cid, gen, e.question, Date.parse(e.at), e.threadId, [], []);
        a.status = 'running';
        take(a, job);
        if (!askRunning(a)) { C.hist.attach[cid] = 'ended'; loadNewer(); return; }
        C.hist.attach[cid] = 'on';
        C.asks.push(a);
        paintFeed(false);
        poll(a);
      }, function () { C.hist.attach[cid] = 'gone'; });
    });
  }
  /** A thread-only Ask as this page tracks it (one of its own, a reattached one, or a Retry). */
  function threadAsk(cid, gen, query, at, threadId, attachmentIds, atts) {
    return { cid: cid, gen: gen, query: query, at: at, status: 'sending', partial: '', dropId: '', atts: atts || [], replyKey: '',
      threaded: true, threadOnly: true, conv: { kind: 'thread', threadId: threadId || '' },
      again: { attachmentIds: (attachmentIds || []).slice(0, MAX_ATTS), atts: (atts || []).slice(0, MAX_ATTS), sessionId: '', replyKey: '', context: '', contextRef: '' } };
  }
  function retryableEntry(e) {
    return threadOnlyOn() && askOn() && (e.status === 'failed' || e.status === 'interrupted') && typeof e.clientJobId === 'string' && !!e.clientJobId &&
      Number.isInteger(e.generation) && e.generation >= 1;
  }
  // POST /api/query-jobs, and on a lost answer the job by its client id and generation before anything is called failed.
  // Named `attempt`, not `admit`: two server canaries (drop-canary-11, web-parity-canary-12) read submitAsk's request out
  // of this file from submitAsk's start to its own admit line, so no line above submitAsk may define (or quote) it.
  function admitJob(a, body) {
    var attempt = function (retry) {
      return api('/api/query-jobs', { method: 'POST', body: body, timeoutMs: 30000 }).catch(function (err) {
        if (err && err.code === 'timeout') {
          return api('/api/query-jobs/by-client/' + a.cid + '?generation=' + (a.gen || 1)).catch(function () { if (retry) return attempt(false); throw err; });
        }
        throw err;
      });
    };
    return attempt(true);
  }
  // The two refusals a thread-only Ask can meet (S1's contract), in words; '' for any other.
  // thread_session_web_only (409): an Ask without the thread mark named the thread's conversation. This page's read of the
  // Mac was out of date, so it reads /api/health again; the next Ask carries the mark.
  // invalid_cos_thread (400): the mark was not exactly true. This page never sends that, so it is an older copy of it.
  function threadOnlyError(err, fromBox) {
    var code = err && err.code, tail = fromBox ? ' Your words are still in the box.' : '';
    if (code === 'thread_session_web_only' || code === 'cos_thread_off') {
      C.capsLoading = null;
      api('/api/health').then(fromHealth, function () {});
      // S1 5632c3fb: cos_thread_off (409) is Drop it turned off on the Mac since this page last read it.
      return (code === 'cos_thread_off' ? 'Not sent. Drop it is off on your Mac now, so this page checked again. Ask again.'
        : 'Not sent. This page asked outside your COS thread, so it checked your Mac again. Ask again.') + tail;
    }
    if (code === 'invalid_cos_thread') return 'Not sent. Your Mac did not take this page’s thread mark (invalid_cos_thread). Reload the page, then ask again.' + tail;
    return '';
  }
  /** Ask again for a thread-only chat: the next generation of the same clientJobId, so the thread keeps one entry. Its first
   *  try's conversation is the server's to keep (no sessionId is sent). `old`: this page's own failed card, put back with
   *  why when the Retry is not taken; without one (a history card), the why is drawn on that card. */
  function retryJob(src) {
    var R = C.hist;
    // Not sent: this page's own card keeps its Ask again (Q1 12:58: `retried` stayed set on an early return).
    if (!askOn() || R.retrying[src.cid]) { if (src.old) src.old.retried = false; return Promise.resolve(null); }
    R.retrying[src.cid] = true; delete R.retryErr[src.cid];
    var a = threadAsk(src.cid, src.gen + 1, src.query, src.at, src.threadId, src.attachmentIds, src.atts);
    C.asks = C.asks.filter(function (x) { return x.cid !== src.cid; });
    C.asks.push(a);
    paintFeed(false);
    var body = { clientJobId: a.cid, generation: a.gen, query: a.query, source: 'web', cosThread: true, activityToolMode: 'status' };
    if (C.model) body.model = C.model;
    if (C.effort) body.effort = C.effort;
    if (a.again.attachmentIds.length) body.attachmentIds = a.again.attachmentIds.slice();
    if (C.caps && C.caps.steer) body.steerable = true;
    return admitJob(a, body).then(function (d) {
      var job = d && d.job; if (!job) throw new Error('The Mac did not take the question.');
      delete R.retrying[src.cid];
      take(a, job); paintAsk(a); poll(a);
      return a;
    }, function (err) {
      delete R.retrying[src.cid];
      C.asks = C.asks.filter(function (x) { return x !== a; });
      var why = threadOnlyError(err, false) || 'Ask again did not go through: ' + ((err && err.message) || 'the Mac did not answer');
      if (src.old) { src.old.retried = false; src.old.againError = why; C.asks.push(src.old); }
      else R.retryErr[src.cid] = why;
      paintFeed(false);
      return null;
    });
  }
  function retryEntry(id) {
    var e = C.hist.entries.filter(function (x) { return x.id === id; })[0];
    if (!e || !retryableEntry(e)) return Promise.resolve(null);
    return retryJob({ cid: e.clientJobId, gen: e.generation, query: e.question, at: Date.parse(e.at), threadId: e.threadId, attachmentIds: [], atts: [] });
  }

  // ── the COS thread (6.99.16) ──────────────────────────
  var THREAD_REF = 'Summary carried over from earlier in this COS thread';
  function threadLine() {
    var t = C.thread && C.thread.thread, n = C.thread && C.thread.next;
    var carried = C.threadCarried || (n && n.reason === 'manual' ? (n.digest ? 'summary' : 'plain') : '');
    if (carried) return carried === 'summary' ? 'New thread. It carries a short summary of the last one.' : 'New thread.';
    var asks = t && Number(t.asks) > 0 ? Number(t.asks) : 0;
    return asks ? 'Continues your COS thread · ' + asks + (asks === 1 ? ' ask' : ' asks') : '';
  }
  function paintThread() {
    var line = threadLine();
    document.querySelectorAll('[data-cos-thread]').forEach(function (el) { el.textContent = line; });
  }
  // Every thread answer (read, a turn recorded, New thread) also says which session the next Ask continues, so the
  // Default label follows the thread's own session (skeptic, 7.0.2). A fresh start continues none.
  function threadIdOf(t) { return t && t.thread && typeof t.thread.id === 'string' ? t.thread.id : ''; }
  function setThread(t) {
    C.thread = t;
    var n = t && t.next;
    var sid = n ? (n.mode === 'continue' && typeof n.sessionId === 'string' ? n.sessionId : '') : (t && t.thread && typeof t.thread.sessionId === 'string' ? t.thread.sessionId : '');
    if (sid !== C.threadSession) { C.threadSession = sid; if (threadOn()) refreshDefault(); }
    paintThread();
  }
  function loadThread() {
    // 7.0.39 candidate 2: a page that sends cosThread reads ?threadOnly=1, so a conversation from before the update (one
    // numbered, in Messages) is not continued: the next Ask starts fresh with the digest (reason 'thread_only').
    return api('/api/cos-thread' + (threadOnlyOn() ? '?threadOnly=1' : '')).then(function (t) { setThread(t); return t; }, function () { return null; });
  }
  // What the next Ask in the thread sends: a sessionId to continue, or none and the digest to carry.
  function threadPlan() {
    // An Ask in the thread still answering: the next one continues its conversation (its turn is not recorded yet).
    var live = C.asks.filter(function (x) { return x.threaded && x.sessionId && x.turnState !== 'done' && Date.now() - x.at < 20 * 60000; });
    if (live.length) return Promise.resolve({ sessionId: live[live.length - 1].sessionId, digest: null });
    return loadThread().then(function (t) {
      var n = t && t.next;
      if (n && n.mode === 'continue' && n.sessionId) return { sessionId: n.sessionId, digest: null };
      if (n && n.mode === 'fresh') return { sessionId: '', digest: typeof n.digest === 'string' && n.digest ? n.digest : null };
      // The thread could not be read: continue the session it last named, if any.
      var last = C.thread && C.thread.thread && C.thread.thread.sessionId;
      return { sessionId: last || '', digest: null };
    });
  }
  // Once per Ask, when it has finished: the thread records it, with the answer when there is one.
  function postTurn(a) {
    // A thread-only chat's turn and whole answer are written by the server itself (S1), so nothing is posted for it.
    if (!a.threaded || a.threadOnly || !a.sessionId || a.turnState) return;
    a.turnState = 'posting';
    var body = { clientId: a.cid, sessionId: a.sessionId, query: String(a.query).slice(0, 20000) };
    if (a.status === 'completed' && typeof a.response === 'string' && a.response) body.answer = a.response.slice(0, 40000);
    if (Number.isInteger(a.no) && a.no > 0) body.messageNo = a.no;
    api('/api/cos-thread/turn', { method: 'POST', body: body }).then(function (t) {
      a.turnState = 'done';
      if (t && t.thread) setThread(t);
    }, function () { a.turnState = 'done'; });
  }
  function newThread() {
    if (C.threadBusy) return;
    C.threadBusy = true;
    api('/api/cos-thread/new', { method: 'POST', body: {} }).then(function (t) {
      C.threadBusy = false;
      C.threadCarried = '';
      setThread(t);
    }, function (err) {
      C.threadBusy = false;
      W.toast((err && err.message) || 'New thread did not go through.');
    });
  }

  // ── Ask ───────────────────────────────────────────────
  function doAsk(k) {
    k = k || CHAT;
    var input = inputOf(k); var text = input ? input.value.trim() : '';
    if (!text || k.busy || uploadsPending(k) || uploadsFailed(k)) return;
    // What is shown as sent is exactly what is sent: never more than the server's five per prompt.
    var ready = readyAtts(k).slice(0, MAX_ATTS);
    k.busy = 'ask'; setNote(k, ''); paintButtons(k);
    var opts = { attachmentIds: ready.map(function (t) { return t.mediaId; }), atts: ready.map(function (t) { return sentAttachment(t); }) };
    if (k.name !== 'chat') { opts.sessionId = k.sessionId; opts.replyKey = k.name; }
    submitAsk(text, null, function (ok) {
      k.busy = '';
      if (ok) { k.draft = ''; saveDraft(k); clearAtts(k); var box = inputOf(k); if (box) { box.value = ''; W.autoGrow(box); } }
      paintButtons(k);
    }, opts);
  }
  function submitAsk(text, dropId, done, opts) {
    opts = opts || {};
    var a = { cid: uuid(), query: text, at: Date.now(), status: 'sending', partial: '', dropId: dropId || '', atts: opts.atts || [], replyKey: opts.replyKey || '' };
    // 7.0.2 (A6): what Ask again sends: the same words, files and conversation.
    a.again = { attachmentIds: (opts.attachmentIds || []).slice(0, MAX_ATTS), atts: (opts.atts || []).slice(0, MAX_ATTS), sessionId: opts.sessionId || '', replyKey: opts.replyKey || '', context: opts.context || '', contextRef: opts.contextRef || '' };
    // 7.0.39 candidate 2: kept in the thread, with no message number, when the server says it does that. Known before the
    // first paint, so the pending card already reads as the thread's.
    a.gen = 1;
    a.threadOnly = threadOn() && !opts.replyKey && threadOnlyOn();
    C.asks.push(a);
    if (a.replyKey) paintReplyFeed(a.replyKey); else paintFeed(true);
    var body = { clientJobId: a.cid, generation: 1, query: text, source: 'web', activityToolMode: 'status' };
    if (C.model) body.model = C.model;
    if (C.effort) body.effort = C.effort;
    // 6.99.16: an Ask from the chat's own composer belongs to the COS thread (a Reply keeps its turn's conversation).
    // An Ask again only reaches here once askAgain has confirmed the conversation is still this one (skeptic, 7.0.2).
    a.threaded = threadOn() && !opts.replyKey;
    if (a.threadOnly) body.cosThread = true;
    // A Reply never takes the chat's session: with no session of its own it starts a conversation, as its card says.
    if (!a.threaded && !opts.replyKey && C.session && C.session.id) body.sessionId = C.session.id;
    // A reply continues the turn's own conversation (kept when it is still live; else the server starts a new one).
    if (opts.sessionId) body.sessionId = opts.sessionId;
    // 7.0.2: which conversation this Ask is for, as Ask again needs it: the replied-to turn's session, the COS thread
    // (its id, read when the plan is made), or the chat's own session ('' for a new one).
    a.conv = a.replyKey ? { kind: 'reply', sessionId: opts.sessionId || '' } : a.threaded ? { kind: 'thread', threadId: '' } : { kind: 'chat', sessionId: body.sessionId || '' };
    if (opts.attachmentIds && opts.attachmentIds.length) body.attachmentIds = opts.attachmentIds.slice(0, MAX_ATTS);
    if (C.caps && C.caps.steer) body.steerable = true;
    // A lost answer: the job may exist. admitJob asks for it by its client id before saying anything failed.
    var admit = function () { return admitJob(a, body); };
    var prepare = (a.threaded ? threadPlan().then(function (plan) {
      a.conv.threadId = threadIdOf(C.thread);
      if (plan.sessionId) { body.sessionId = plan.sessionId; C.threadSession = plan.sessionId; }
      else if (plan.digest) body.reference = { query: THREAD_REF, response: plan.digest };
      a.carried = plan.sessionId ? '' : plan.digest ? 'summary' : 'plain';
    }) : Promise.resolve()).then(function () {
      // An Ask again: the conversation its first try was for must still be the one this send resolved to, checked here,
      // after the plan, immediately before admission (root review, 7.0.2: the thread can change between askAgain's check
      // and this send's own thread read, and a retry carries old files and context).
      if (opts.expect && !sameConversation(opts.expect, a)) throw Object.assign(new Error(MOVED_ON), { code: 'conversation_moved' });
      withContext(body, opts.context, opts.contextRef);
    });
    prepare.then(admit).then(function (d) {
      var job = d && d.job; if (!job) throw new Error('The Mac did not take the question.');
      take(a, job);
      var before = defaultSession();
      if (a.threaded) { C.threadCarried = a.carried; if (job.sessionId) C.threadSession = job.sessionId; paintThread(); }
      else if (job.sessionId && !a.replyKey) { C.session = { id: job.sessionId, day: today() }; save(); }
      if (defaultSession() !== before) refreshDefault();
      if (dropId) api('/api/drops/' + encodeURIComponent(dropId) + '/ask', { method: 'POST', body: { clientJobId: a.cid, generation: 1 } }).catch(function () {});
      if (done) done(true);
      poll(a);
    }, function (err) {
      if (err && err.code === 'conversation_moved' && opts.retryOf) {
        // Nothing was sent: this try leaves the chat, and the failed card it came from says why, its button disabled.
        C.asks = C.asks.filter(function (x) { return x !== a; });
        opts.retryOf.retried = false; opts.retryOf.againBlocked = MOVED_ON;
        if (a.replyKey) paintReplyFeed(a.replyKey); else paintFeed(false);
        if (done) done(false);
        return;
      }
      a.status = 'failed';
      a.error = threadOnlyError(err, !opts.reask) || (err && err.code === 'durable_query_jobs_disabled' ? 'Ask needs the durable query jobs switch on your Mac.'
        : err && /attachment/.test(String(err.code || '')) ? 'An attachment could not be read: ' + ((err && err.message) || err.code) +
          // An Ask again never came from the box (QA): say what to do instead of pointing at it.
          (opts.reask ? ' Attach the file again in the box and ask again.' : ' Your words and files are still in the box.')
          : 'Not sent: ' + ((err && err.message) || 'the Mac did not answer'));
      if (a.replyKey) paintReplyFeed(a.replyKey); else paintFeed(false);
      if (done) done(false);
    });
    return a;
  }
  // An Ask from Today carries what Today shows (app.js askCos, panes/today-actions.js summary) as the quoted reference,
  // after a carried thread summary when there is one. Bounded, and only on the Ask it was given to.
  // Today round 2: "Ask about this" names its own reference (ABOUT_REF).
  var TODAY_REF = 'What Today in COS Control shows right now', CONTEXT_MAX = 6000;
  function withContext(body, context, ref) {
    var text = typeof context === 'string' ? context.trim().slice(0, CONTEXT_MAX) : '';
    if (!text) return;
    var name = typeof ref === 'string' && ref ? ref : TODAY_REF;
    if (body.reference) body.reference = { query: body.reference.query + ', then ' + name.charAt(0).toLowerCase() + name.slice(1), response: body.reference.response + '\n\n' + text };
    else body.reference = { query: name, response: text };
  }

  // ── Ask about this (Today round 2, Miles 11/09) ───────
  // Today's box under the model summary (app.js sendTodayAsk) asks here. The typed words are the question; the summary,
  // when it was written and the sessions it read go as the Ask's reference, which the server quotes as untrusted data
  // (lib/prompt-reference-boundary.ts), so nothing in them can act as an instruction. Each session is named by the title
  // its Sessions row shows, so COS can pass an instruction to it with its own relay (SendMessage to that title; the
  // answer card then says "Sent to <title>", relayHtml). Never transcript text: only the last message into each session,
  // as the summary already read it. The same lines as desktop Control 0.5.384's ```today-context block.
  var ABOUT_REF = 'The Today summary and the sessions it read', ABOUT_ROWS = 12;
  function aboutClock(v) { var d = W.toDate(v); return d ? W.clock(d) : ''; }
  function aboutAgo(v) {
    var d = W.toDate(v); if (!d) return '';
    var m = Math.max(0, Math.round((Date.now() - d.getTime()) / 60000));
    if (m < 1) return 'just now';
    if (m < 60) return m + ' min ago';
    var h = Math.floor(m / 60);
    return h < 48 ? h + ' h ago' : Math.round(h / 24) + ' days ago';
  }
  // A fence cannot be closed from inside: three backticks become three single quotes; one line per field.
  function aboutText(v, n) { return clip(String(v == null ? '' : v).replace(/```/g, "'''"), n); }
  function aboutContextText(ctx) {
    if (!ctx || typeof ctx !== 'object') return '';
    var summary = aboutText(ctx.summary, 1200);
    var rows = Array.isArray(ctx.sessions) ? ctx.sessions.filter(function (r) { return r && r.title; }) : [];
    if (!summary && !rows.length) return '';
    var when = aboutClock(ctx.at);
    var lines = [];
    if (summary) lines.push('Today summary' + (when ? ', written ' + when : '') + ':', summary, '');
    lines.push('Sessions Today read (' + rows.length + '):');
    rows.slice(0, ABOUT_ROWS).forEach(function (r) {
      var moved = aboutAgo(r.movedAt);
      lines.push('- ' + [aboutText(r.title, 120), aboutText(r.provider || 'claude', 12), aboutText(r.state, 12)].join(' | ') +
        (moved ? ' | last activity ' + moved : '') + (r.lastAsk ? ' | last ask: "' + aboutText(r.lastAsk, 160).replace(/"/g, "'") + '"' : ''));
    });
    if (rows.length > ABOUT_ROWS) lines.push('and ' + (rows.length - ABOUT_ROWS) + ' more');
    return lines.join('\n').slice(0, CONTEXT_MAX);
  }
  function askAbout(text, ctx) {
    return ensureCaps().then(function (caps) {
      if (!caps || !caps.jobs) { var off = new Error('Ask needs the durable query jobs switch on your Mac.'); off.code = 'durable_query_jobs_disabled'; throw off; }
      var q = String(text || '').trim();
      if (!q) throw new Error('Type what to ask first.');
      var body = aboutContextText(ctx);
      return new Promise(function (resolve, reject) {
        submitAsk(q, null, function (ok) { if (ok) resolve(['cos']); else reject(new Error('Not sent. Your words are still in the box on Today.')); },
          body ? { context: body, contextRef: ABOUT_REF } : undefined);
      });
    });
  }
  function takeReplyExtras(a, t) {
    if (t.sources || t.resultCard || t.previewsOff === true) {
      a.replyExtras = { sources: t.sources, resultCard: t.resultCard, previewsOff: t.previewsOff };
    }
  }
  function take(a, job) {
    a.jobId = job.jobId; a.status = job.status || a.status;
    if (job.globalMsgNum) a.no = job.globalMsgNum;
    if (job.sessionId) a.sessionId = job.sessionId;
    if (typeof job.partialText === 'string') a.partial = job.partialText;
    if (typeof job.response === 'string') a.response = job.response;
    if (a.status === 'completed') takeReplyExtras(a, job);
    // 7.0.9: the steps, as the lens reads them (bounded on the Mac to 200 entries and 32,000 characters).
    if (Array.isArray(job.trail)) { a.trail = job.trail; watchRelays(a); }
    if (job.steerable === false) a.steerable = false;
    if (job.error && (a.status === 'failed' || a.status === 'interrupted')) a.error = errorLine(job);
  }
  // 7.0.2 (A6, the Duo audit): the line on a failed card says why and what to do, by the server's error.code. On 11/07
  // Codex was out of usage until Nov 13 and the card said only "COS could not finish this answer". The reset time comes
  // from the provider's own words in error.message when they carry one, else from retryAfterMs, else it is left out.
  var GENERIC_FAIL = 'COS could not finish this answer. Ask again when you are ready.';
  var PROVIDER_NAME = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', ollama: 'Ollama' };
  function providerName(job) {
    if (job && PROVIDER_NAME[job.provider]) return PROVIDER_NAME[job.provider];
    var m = String((job && (job.resolvedModel || job.requestedModel)) || '');
    if (/^codex/.test(m)) return 'Codex';
    if (/^cursor/.test(m)) return 'Cursor';
    if (/^ollama/.test(m)) return 'Ollama';
    if (/^(opus|fable|sonnet|haiku)/.test(m)) return 'Claude';
    return '';
  }
  // "until <when>" or "for <how long>" from the provider's words or retryAfterMs; '' when neither says. A machine time
  // (ISO 8601, or one that names UTC or GMT) is shown in this browser's own time zone.
  var RESET_ISO = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?/;
  function localWhen(d) {
    try { return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }); } catch (_e) { return ''; }
  }
  function resetTime(err) {
    var msg = String((err && err.message) || '').slice(0, 2000);
    var m = /\b(?:try again|available again|resets?)\s+(at|on|after|in)?\s*([^.!\n·(]{2,48})/i.exec(msg), prep = m ? String(m[1] || '').toLowerCase() : '';
    if (!m) { m = /\buntil\s+()([^.!\n·(]{2,48})/i.exec(msg); prep = ''; }
    if (m) {
      var iso = RESET_ISO.exec(msg.slice(m.index));
      var when = iso && iso.index < 24 ? new Date(iso[0].replace(' ', 'T')) : /\b(?:UTC|GMT)\b/.test(m[2]) ? new Date(m[2].trim()) : null;
      if (when && !isNaN(when.getTime())) { var local = localWhen(when); if (local) return 'until ' + local; }
      var t = m[2].replace(/[\s,;:]+$/, '').trim();
      if (/\d/.test(t)) return (prep === 'in' ? 'for ' : 'until ') + t;
    }
    var ms = err && Number(err.retryAfterMs);
    if (ms > 0 && isFinite(ms)) { var later = localWhen(new Date(Date.now() + ms)); return later ? 'until ' + later : ''; }
    return '';
  }
  function errorLine(job) {
    var err = (job && job.error) || {}, code = String(err.code || ''), who = providerName(job);
    if (code === 'provider_limit') {
      var until = resetTime(err);
      return (who || 'This model') + ' is out of usage ' + (until || 'for now') + '. Pick another model under Model and ask again.';
    }
    if (code === 'provider_auth') return (who || 'This model') + ' is not signed in on your Mac. Sign in there, or pick another model under Model and ask again.';
    if (code === 'provider_context_too_long') return 'This conversation is too long for ' + (who || 'this model') + '. Start a new chat, or pick a model with a larger context under Model.';
    if (code === 'provider_timeout') return 'The model took longer than the time limit, so COS stopped waiting. Ask again, or pick a lower Effort for a faster answer.';
    if (code === 'interrupted' || (job && job.status === 'interrupted' && !code)) {
      if (err.cause === 'server_shutdown') return 'COS on your Mac shut down before this answer finished. When it is back, ask again.';
      if (err.cause === 'crash_loop_parked') return 'COS on your Mac stopped after crashing several times, so it set this question aside. Open COS Control on the Mac, then ask again.';
      return 'COS on your Mac restarted before this answer finished. Ask again when you are ready.';
    }
    return GENERIC_FAIL;
  }
  // Ask again: the same words and files as a new Ask (a new client job id), with the model and effort picked now, to the
  // SAME conversation as the first try. If that conversation has moved on (New thread, another thread now current, the
  // chat on another session, thread mode switched), nothing is sent: the button stays, disabled, with why (skeptic,
  // 7.0.2). A Reply goes to its turn's session as before. The failed card keeps its line and, once resent, loses the
  // button. Resolves to the new Ask, or null.
  var MOVED_ON = 'This conversation has moved on. Copy your words into a new Ask.';
  // Whether the Ask `a` (being sent now) resolved to the conversation `c`: the same thread, the chat's same session, or
  // the same Reply session. Read after the send's own plan, so it sees the thread that send will really use.
  function sameConversation(c, a) {
    if (!c || !a.conv || c.kind !== a.conv.kind) return false;
    if (c.kind === 'thread') return threadOn() && !!c.threadId && a.conv.threadId === c.threadId;
    return a.conv.sessionId === c.sessionId;
  }
  function conversationGone(a) {
    var c = a.conv;
    if (!c || c.kind === 'reply') return Promise.resolve('');
    if (c.kind === 'chat') {
      var now = C.session && C.session.id ? String(C.session.id) : '';
      return Promise.resolve(threadOn() || now !== c.sessionId ? MOVED_ON : '');
    }
    if (!threadOn() || !c.threadId) return Promise.resolve(MOVED_ON);
    return loadThread().then(function (t) { return threadIdOf(t) === c.threadId ? '' : MOVED_ON; });
  }
  function askAgain(cid) {
    var a = C.asks.filter(function (x) { return x.cid === cid; })[0];
    // A Prep card is never resent as a plain Ask (QA W4): Prep has its own Run.
    if (!a || a.retried || a.checking || a.againBlocked || a.prepDraftId || !(a.status === 'failed' || a.status === 'interrupted') || !a.jobId) return Promise.resolve(null);
    // 7.0.39 candidate 2: a thread-only chat is asked again as its next generation; there is one thread, so it cannot have
    // moved on, and the server keeps the first try's conversation.
    if (a.threadOnly) {
      a.retried = true; a.againError = '';
      var t = a.again || {};
      return retryJob({ cid: a.cid, gen: a.gen || 1, query: a.query, at: a.at, threadId: a.conv && a.conv.threadId, attachmentIds: t.attachmentIds || [], atts: t.atts || [], old: a });
    }
    a.checking = true;
    return conversationGone(a).then(function (why) {
      a.checking = false;
      if (why) { a.againBlocked = why; if (a.replyKey) paintReplyFeed(a.replyKey); else paintFeed(false); return null; }
      a.retried = true;
      var g = a.again || {}, o = {};
      if (g.attachmentIds && g.attachmentIds.length) { o.attachmentIds = g.attachmentIds.slice(0, MAX_ATTS); o.atts = (g.atts || []).slice(0, MAX_ATTS); }
      if (g.replyKey) { o.replyKey = g.replyKey; o.sessionId = g.sessionId; }
      if (g.context) o.context = g.context;
      if (g.contextRef) o.contextRef = g.contextRef;
      o.reask = true;
      if (a.conv) { o.expect = a.conv; o.retryOf = a; }
      return submitAsk(a.query, null, null, o);
    });
  }
  function poll(a) {
    var started = Date.now();
    var tick = function () {
      if (!a.jobId) return;
      api('/api/query-jobs/' + a.jobId + '?generation=' + (a.gen || 1) + '&trail=1').then(function (d) {
        if (d && d.job) take(a, d.job);
        paintAsk(a);
        if (['completed', 'failed', 'canceled', 'interrupted'].indexOf(a.status) >= 0) return finished(a);
        if (Date.now() - started < 20 * 60000) setTimeout(tick, document.hidden ? 4000 : 1000);
      }, function () { if (Date.now() - started < 20 * 60000) setTimeout(tick, 3000); });
    };
    setTimeout(tick, 600);
  }
  function finished(a) {
    if (a.status === 'completed' && !hasText(a)) recoverAnswer(a);
    postTurn(a);
    refreshDefault();
    if (a.replyKey) paintReplyFeed(a.replyKey); else paintFeed(false);
    if (a.threadOnly && a.status === 'completed') loadNewer();
    if (C.onAnswered) C.onAnswered();
    // A drop that became a question gets its answer as a follow-up: read the chat again.
    if (a.dropId) { C.asks = C.asks.filter(function (x) { return x !== a; }); setTimeout(function () { loadFeedQuietly(); }, 300); }
    refreshSummary();
  }
  function loadFeedQuietly() {
    if (!dropOn()) return;
    api('/api/inbox/feed?limit=100').then(function (d) { C.items = (d && d.items) || []; paintFeed(false); markReadIfShown(); }, function () {});
  }
  // The Ask sheet (app.js askCos) hands its words here, so the answer streams in the chat instead of vanishing.
  function askFromSheet(text, extra) {
    return ensureCaps().then(function (caps) {
      if (!caps || !caps.jobs) { var off = new Error('Ask needs the durable query jobs switch on your Mac.'); off.code = 'durable_query_jobs_disabled'; throw off; }
      return new Promise(function (resolve, reject) {
        // 11/07: files attached in the Ask sheet go with the question, as from the chat's own clip (ready ids only:
        // the sheet never asks while one is uploading or failed).
        var o = {};
        if (extra && extra.context) o.context = extra.context;
        if (extra && Array.isArray(extra.attachmentIds) && extra.attachmentIds.length) { o.attachmentIds = extra.attachmentIds.slice(0, MAX_ATTS); o.atts = Array.isArray(extra.atts) ? extra.atts.slice(0, MAX_ATTS) : []; }
        submitAsk(String(text || '').trim(), null, function (ok) { if (ok) resolve(['cos']); else reject(new Error('Not sent. The question is in Ask COS; try again there.')); },
          o.context || o.attachmentIds ? o : undefined);
      });
    });
  }

  // ── Reply in the message reader (6.99.12) ─────────────
  function replyName(key) { return 'reply-' + String(key); }
  function replyHtml(key, turn) {
    if (!askOn()) return '';
    var k = composer(replyName(key));
    k.sessionId = turn && typeof turn.sessionId === 'string' ? turn.sessionId : '';
    k.no = turn ? (turn.no != null ? turn.no : turn.globalMsgNum) : null;
    var label = k.no != null ? 'Reply to Message #' + k.no : 'Reply';
    return '<section class="cc cx-reply" data-reply-host="' + esc(key) + '" aria-label="' + esc(label) + '">' +
      '<h3 class="cx-reply-title">Reply</h3>' +
      '<p class="cx-reply-sub">' + esc(k.sessionId ? 'Continues this conversation. The answer lands in Messages with its own number.' : 'Starts a conversation. The answer lands in Messages with its own number.') + '</p>' +
      '<div class="cc-feed cx-reply-feed" data-reply-feed="' + esc(key) + '" aria-live="polite">' + replyFeedHtml(key) + '</div>' + '</section>' +
      // 7.0.30 item 2 (Anand: "the reply box stays at the bottom"): the box sits OUTSIDE the section, as a child of the
      // reader's column, so the composer's own sticky rule keeps it at the bottom of the screen while he reads the
      // message above (a sticky box cannot leave its parent, and the section is only at the end of the page).
      // The box and its line stick to the bottom together (cos-chat.css .cx-reply-dock).
      '<div class="cx-reply-dock">' + composerHtml(k, { drop: false, placeholder: label, label: label }).replace('class="cc-composer cmp-shell"', 'class="cc-composer cmp-shell cx-reply-form"') + '</div>';
  }
  function replyFeedHtml(key) {
    return C.asks.filter(function (a) { return a.replyKey === replyName(key); }).map(function (a) { return askHtml(a, false); }).join('');
  }
  function hydrateReplySources(disclosure) {
    if (!disclosure.open || !disclosure.isConnected || !disclosure.hasAttribute('data-load-reply-sources') ||
        !W.replyPreviewOwner || !W.replyPreviewDto || W.parseRoute().args[0] !== 'cos') return;
    var row = disclosure.closest('[data-hist],[data-ask]');
    if (!row) return;
    var id = row.getAttribute('data-hist') || 't:' + row.getAttribute('data-ask');
    var generation = Number(row.getAttribute('data-reply-generation'));
    var key = id + '|' + generation;
    function currentEntry() { return C.hist.entries.find(function (e) { return replySourceKey(e) === key; }); }
    if (!currentEntry()) return;
    function paint() {
      var e = currentEntry();
      if (!e || !C.host || W.parseRoute().args[0] !== 'cos') return;
      C.host.querySelectorAll('[data-hist],[data-ask]').forEach(function (card) {
        var shown = card.getAttribute('data-hist') || 't:' + card.getAttribute('data-ask');
        if (shown !== id || Number(card.getAttribute('data-reply-generation')) !== generation ||
            !card.querySelector('.reply-sources[open]')) return;
        var ask = C.asks.find(function (a) { return 't:' + a.cid === id && a.gen === generation; });
        W.paintReplyExtras(card.querySelector('[data-ask-extras]'), ask ? askReplyExtras(ask) : pinnedReplyExtras(e, e));
      });
    }
    var cached = REPLY_SOURCE_PREVIEWS.get(key);
    if (cached) { if (cached.owner) paint(); return; }
    var pending = {};
    REPLY_SOURCE_PREVIEWS.set(key, pending);
    if (REPLY_SOURCE_PREVIEWS.size > 80) REPLY_SOURCE_PREVIEWS.delete(REPLY_SOURCE_PREVIEWS.keys().next().value);
    api('/api/cos-thread/entry/' + encodeURIComponent(id) + '/sources?generation=' + generation).then(function (answer) {
      if (REPLY_SOURCE_PREVIEWS.get(key) !== pending) return;
      var owner = W.replyPreviewOwner(answer);
      var sources = Array.isArray(answer && answer.sources) ? answer.sources.slice(0, 8).filter(function (s) {
        return s && s.kind === 'file' && W.replyPreviewDto(s.preview);
      }) : [];
      if (!(owner && sources.length)) return;
      REPLY_SOURCE_PREVIEWS.set(key, { owner: owner, sources: sources });
      paint();
    }, function () { if (REPLY_SOURCE_PREVIEWS.get(key) === pending) REPLY_SOURCE_PREVIEWS.delete(key); });
  }
  document.addEventListener('toggle', function (e) {
    if (!e.target || e.target.tagName !== 'DETAILS') return;
    if (e.target.open && e.target.isConnected && e.target.hasAttribute('data-sources-full')) {
      var card = e.target.closest('[data-hist]'), id = card && card.getAttribute('data-hist');
      if (id && !C.hist.fullState[id] && !Object.prototype.hasOwnProperty.call(C.hist.full, id)) loadFull(id);
    }
    hydrateReplySources(e.target);
  }, true);
  function replaceChatReplies(feed, html) {
    var open = new Set();
    function key(el) {
      var card = el.closest('[data-hist],[data-ask]');
      if (!card) return '';
      var id = card.getAttribute('data-hist') || 't:' + card.getAttribute('data-ask');
      var filename = el.querySelector('.reply-result-filename');
      return id + '|' + card.getAttribute('data-reply-generation') + '|' + (filename ? filename.textContent : '');
    }
    if (feed.querySelectorAll) feed.querySelectorAll('.reply-sources[open],.reply-result[open]').forEach(function (el) { open.add(key(el)); });
    feed.innerHTML = html;
    if (open.size) feed.querySelectorAll('.reply-sources,.reply-result').forEach(function (el) { if (open.has(key(el))) el.open = true; });
  }
  function paintReplyFeed(name) {
    var key = String(name).replace(/^reply-/, '');
    var feed = document.querySelector('[data-reply-feed="' + key + '"]');
    if (!feed) return;
    if (document.activeElement && feed.contains(document.activeElement) && document.activeElement.tagName === 'INPUT') return;
    replaceChatReplies(feed, replyFeedHtml(key));
  }
  // messages.js calls this once the reader's HTML is in the page.
  function mountReply(key) {
    var k = composer(replyName(key));
    hydrate(k);
    if (W.chatDivider) W.chatDivider.mount(formOf(k), {
      key: 'messages', label: 'Message reply area',
      scroller: function () {
        return (document.documentElement.classList.contains('rd-frame') || (W.messagesWorkspaceFrame && W.messagesWorkspaceFrame())) ? document.querySelector('.workspace') : document.scrollingElement;
      }
    });
    loadModels();
  }

  // ── actions on a line ─────────────────────────────────
  function act(itemId, action) {
    var item = (C.items || []).filter(function (i) { return i.id === itemId; })[0];
    // 7.0.9: an older question answers from its list exactly as from the chat.
    var fromArchive = !item || !!item.archived;
    if (!item) item = (C.archive || []).filter(function (i) { return i.id === itemId; })[0];
    if (!item) return;
    if (action === 'move') { C.moving = C.moving === itemId ? '' : itemId; return paintFeed(false); }
    if (action === 'open_card') return W.go('work');
    if (action === 'open_thread') return W.go('threads');
    if (action === 'open_memory') return W.go('memories');
    if (action === 'open_session') return W.go('sessions');
    if (action === 'open_messages') return W.go('messages');
    // P2 (6.99.11): pings and follow-ups. Opens go where the item's link lives; Prep asks COS; Reply starts a reminder.
    var linkOf = function (kind) { return (item.links || []).filter(function (l) { return l.kind === kind; })[0]; };
    if (action === 'open_result') {
      var reader = resultSession(item, linkOf('session'));
      if (reader) { rememberReturn(item, reader); return W.go('sessions', reader); }
      return W.go(linkOf('session') ? 'sessions' : linkOf('card') ? 'work' : 'messages');
    }
    if (action === 'open') { if (linkOf('thread')) return W.go('threads'); if (linkOf('meeting')) return W.go('meetings'); return; }
    if (action === 'review') return W.go('work');
    // 6.99.19: with Prep on the Mac, Prep me opens the Prep composer (notes and files first); without it, the plain Ask.
    if (action === 'prep') { if (prepOn()) return openPrep(item); if (C.caps && C.caps.jobs) submitAsk('Prep me for ' + (item.title || 'my next meeting'), ''); return; }
    if (action === 'reply') {
      var box = document.getElementById('cos-input');
      if (box) {
        if (W.chatDivider) W.chatDivider.revealFor(box);
        if (!box.value) {
          box.value = 'remind me ';
          box.dispatchEvent(new Event('input', { bubbles: true }));
        }
        box.focus();
      }
      return;
    }
    var P2_POST = { reminder_done: 1, snooze_1h: 1, snooze_tomorrow: 1 };
    var body = action === 'undo' || action === 'dismiss' || /^choose:/.test(action) || /^when:/.test(action) || P2_POST[action] ? { itemId: itemId, action: action } : null;
    if (!body) return;
    api('/api/inbox/action', { method: 'POST', body: body }).then(function (ans) {
      if (ans && ans.items) mergeItems(ans.items);
      if (ans && ans.item) mergeItems([ans.item]);
      // A reminder action answers the finished item itself (merged above); dismiss answers counts only.
      if (action === 'dismiss') item.state = 'done';
      if (ans && ans.next && ans.next.kind === 'ask' && C.caps && C.caps.jobs) submitAsk(ans.next.prompt, ans.drop.id, null, askFilesOf(ans.next));
      // Answered: it is no longer an older question, wherever it was.
      if (fromArchive) { delete item.archived; (C.items || []).forEach(function (i) { if (i.id === itemId) delete i.archived; }); if (C.archive) C.archive = C.archive.filter(function (i) { return i.id !== itemId; }); if (C.archiveOpen) loadArchive(); }
      paintFeed(false); refreshSummary();
    }, function (err) { W.toast((err && err.message) || 'That did not go through.'); });
  }
  function moveTo(itemId, dest, domain) {
    var item = (C.items || []).filter(function (i) { return i.id === itemId; })[0];
    if (!item) return;
    var body = { dest: dest };
    if (dest === 'new_card' && domain) body.target = { id: domain, label: domain, domain: domain };
    api('/api/drops/' + encodeURIComponent(item.threadId) + '/move', { method: 'POST', body: body }).then(function (ans) {
      C.moving = '';
      mergeItems(ans.items); loadFeedQuietly(); refreshSummary();
    }, function (err) { W.toast((err && err.message) || 'That could not be moved.'); });
  }
  function steer(cid, text) {
    var a = C.asks.filter(function (x) { return x.cid === cid; })[0];
    if (!a || !a.jobId || !text.trim()) return;
    a.steering = false;
    api('/api/query-jobs/' + a.jobId + '/steer', { method: 'POST', body: { generation: a.gen || 1, steerId: uuid(), text: text.trim() } }).then(function (r) {
      W.toast(r && r.state === 'accepted' ? 'COS has it.' : 'Too late to steer this one.');
    }, function (err) { W.toast((err && err.message) || 'The steer did not go through.'); });
    if (a.replyKey) paintReplyFeed(a.replyKey); else paintFeed(false);
  }
  function cancel(cid) {
    var a = C.asks.filter(function (x) { return x.cid === cid; })[0];
    if (!a || !a.jobId) return;
    api('/api/query-jobs/' + a.jobId + '/cancel', { method: 'POST', body: { generation: a.gen || 1 } }).then(function (d) { if (d && d.job) take(a, d.job); paintAsk(a); }, function (err) { W.toast((err && err.message) || 'Cancel did not go through.'); });
  }

  // ── Prep (6.99.19, PREP_CONTRACT_v1) ──────────────────
  // With capabilities.prep on the Mac, "Prep me" on a prep card opens this composer above the chat's own: what the prep
  // should focus on, and files, the way the live meeting view takes them. It is a server draft (POST /api/prep/drafts,
  // the clientDraftId kept in this browser, so opening it again resumes it through GET). Every write sends the draft's
  // revision; a 409 revision_conflict hands back the newer draft, which is shown, with one line saying so. Prep me
  // posts .../run, and the job it returns is drawn and polled in the chat exactly like an Ask (take, poll, and the
  // by-client lookup when the answer to the run was lost). Files reach a meeting only from that meeting's live view.
  var PREP_STORE = 'cos.web.prepDrafts';
  var PREP_ACCEPT = 'image/*,.heic,.heif,application/pdf,.pdf,text/plain,.txt,text/markdown,.md,text/csv,.csv,application/json,.json,.xlsx';
  var PREP_SAVE_MS = 700;
  var PREP_FILE_STATE = { unsupported: 'No readable text', failed: 'Could not be read', 'secret-held': 'Held: it appears to contain credentials' };
  // Amendment 19: every Prep write names the server it expects (X-COS-Expected-Server-Instance), the id last read from
  // capabilities.prep or the most recent Prep answer (every one carries it). The id survives restarts; a different id
  // means a different COS server answered (409 server_instance_mismatch).
  var PREP_INST = '';
  var P = null;   // the open composer: { key, title, startsAt, draft, steer, dirty, ups, note, warn, running, runId, chain, timer, conflicts }
  function prepCaps() { return C.caps && C.caps.prep ? C.caps.prep : null; }
  function prepOn() { return !!prepCaps(); }
  function prepMax() { var c = prepCaps(); return c ? c.maxFiles : 10; }
  function prepChars() { var c = prepCaps(); return c ? c.steerChars : 4000; }
  function prepRec(key) { var r = W.readStore(PREP_STORE)[key]; return r && typeof r === 'object' && typeof r.cd === 'string' ? r : null; }
  function savePrepRec(key, rec) {
    var all = W.readStore(PREP_STORE);
    all[key] = rec;
    // The newest twenty: a prep card a week old has no reason to be found again here.
    var keys = Object.keys(all).sort(function (a, b) { return (Number(all[a] && all[a].at) || 0) - (Number(all[b] && all[b].at) || 0); });
    while (keys.length > 20) delete all[keys.shift()];
    W.writeStore(PREP_STORE, all);
  }
  function forgetPrepRec(key) { var all = W.readStore(PREP_STORE); delete all[key]; W.writeStore(PREP_STORE, all); }
  // The run in flight, kept with the draft in this browser (closing the composer or reloading the page does not lose it):
  // its clientRequestId and its own model, effort and continue, so a retry is the same request and the server re-drives it.
  function setPendingRun(p, run) {
    p.pending = run;
    var rec = prepRec(p.key); if (!rec) return;
    if (run) rec.run = run; else delete rec.run;
    savePrepRec(p.key, rec);
  }
  /** A Prep route, answered as { status, body } (a 409 carries the newer draft). Never rejects: no answer is status 0. */
  function prepCall(path, opts) {
    var o = opts || {}, method = o.method || 'GET';
    var headers = { 'X-COS-Web': '1' };
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET' && PREP_INST) headers['X-COS-Expected-Server-Instance'] = PREP_INST;
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, o.timeoutMs || (method === 'GET' ? 20000 : 30000)) : null;
    return fetch(path, { method: method, headers: headers, credentials: 'same-origin', body: o.body !== undefined ? JSON.stringify(o.body) : undefined, signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        return res.text().then(function (t) {
          clearTimeout(timer); var b = {}; try { b = t ? JSON.parse(t) : {}; } catch (_e) { b = {}; }
          b = b || {};
          var inst = typeof b.serverInstanceId === 'string' && b.serverInstanceId ? b.serverInstanceId : b.draft && typeof b.draft.serverInstanceId === 'string' ? b.draft.serverInstanceId : '';
          // The server's id as it answers now: from a read, a write it took, or the refusal that says it changed.
          if (inst && (res.status < 300 || (res.status === 409 && prepCode({ body: b }) === 'server_instance_mismatch'))) PREP_INST = inst;
          if (res.status === 428 && typeof console !== 'undefined') console.error('[prep] a write went without X-COS-Expected-Server-Instance', method, path);
          return { status: res.status, body: b };
        });
      })
      .catch(function () { clearTimeout(timer); return { status: 0, body: {} }; });
  }
  // sha256 of the bytes this browser uploaded (amendment 20). crypto.subtle needs a secure context, and a plain-http
  // tailnet page is not one, so a small FIPS 180-4 implementation stands in there.
  function sha256Hex(bytes) {
    var subtle = typeof crypto !== 'undefined' && crypto.subtle && (typeof window === 'undefined' || window.isSecureContext !== false) ? crypto.subtle : null;
    if (subtle) return subtle.digest('SHA-256', bytes).then(function (h) { return hex(new Uint8Array(h)); }, function () { return sha256Js(bytes); });
    return Promise.resolve(sha256Js(bytes));
  }
  function hex(a) { return Array.prototype.map.call(a, function (x) { return (x + 0x100).toString(16).slice(1); }).join(''); }
  var SHA_K = [0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];
  function sha256Js(bytes) {
    var len = bytes.length, total = ((len + 9 + 63) >> 6) << 6, m = new Uint8Array(total);
    m.set(bytes); m[len] = 0x80;
    var bits = len * 8, dv = new DataView(m.buffer);
    dv.setUint32(total - 8, Math.floor(bits / 0x100000000)); dv.setUint32(total - 4, bits >>> 0);
    var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19], w = new Array(64);
    var rotr = function (x, n) { return (x >>> n) | (x << (32 - n)); };
    for (var off = 0; off < total; off += 64) {
      for (var i = 0; i < 16; i++) w[i] = dv.getUint32(off + i * 4);
      for (i = 16; i < 64; i++) {
        var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3), s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
        w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
      }
      var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], k = h[7];
      for (i = 0; i < 64; i++) {
        var t1 = (k + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + SHA_K[i] + w[i]) | 0;
        var t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        k = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0; h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + k) | 0;
    }
    return h.map(function (x) { return ('00000000' + (x >>> 0).toString(16)).slice(-8); }).join('');
  }
  /** The exact bytes the media upload sent: the resized JPEG for a photo (uploadMedia keeps it as t.thumb), else the file. */
  function uploadedBytes(t) {
    if (t.kind === 'photo' && /^data:/.test(t.thumb || '')) {
      var bin = atob(t.thumb.slice(t.thumb.indexOf(',') + 1)), out = new Uint8Array(bin.length);
      for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return Promise.resolve(out);
    }
    if (t.file && typeof t.file.arrayBuffer === 'function') return t.file.arrayBuffer().then(function (b) { return new Uint8Array(b); });
    return Promise.reject(new Error('This browser could not read the file again to check it. Remove it and add it again.'));
  }
  function prepCode(r) { var b = (r && r.body) || {}; return typeof b.error === 'string' ? b.error : (b.error && b.error.code) || b.code || b.reason || ''; }
  var PREP_CONFLICT = 'This prep changed on another device. It now shows the newest notes and files. Check them, then try again.';
  function prepErrorText(r) {
    var code = prepCode(r);
    if (r.status === 0) return 'COS on your Mac did not answer. Check that it is awake, then try again.';
    if (r.status === 401) return 'This browser was signed out. Your words are kept here. Sign in, then try again.';
    if (code === 'server_instance_mismatch') return 'The COS server on your Mac changed. Close this prep and tap Prep me on the card again.';
    if (r.status === 428) return 'This page did not name the Mac\u2019s COS server, so nothing was changed. Reload the page, then try again.';
    if (code === 'media_hash_mismatch') return 'The file your Mac kept does not match what this browser sent. Retry to send it again.';
    if (code === 'maintenance' || r.status === 503) return 'COS is updating. Try again in a minute.';
    if (code === 'prep_file_limit' || r.status === 413) return 'This prep holds ' + prepMax() + ' files. Remove one, then retry.';
    if (code === 'prep_draft_limit') return 'COS already keeps as many preps as it can. Open an old prep card, tap Archive this prep, then try again.';
    if (r.status === 507) return 'COS is out of room for prep files. Remove some files from older preps, then retry.';
    if (code === 'durable_query_jobs_disabled') return 'Prep me needs the durable query jobs switch on your Mac. Your notes and files are saved.';
    if (/^media_/.test(code)) return 'The upload expired before COS kept it. Retry.';
    if (r.status === 404) return 'This prep is no longer on your Mac. Close it and tap Prep me on the card again.';
    var msg = r.body && typeof r.body.message === 'string' ? r.body.message : '';
    return msg ? msg : 'COS did not take that (HTTP ' + r.status + '). Try again.';
  }
  function prepQueue(p, fn) { var next = p.chain.then(fn); p.chain = next.catch(function () {}); return next; }
  function prepPath(p) { return '/api/prep/drafts/' + encodeURIComponent(p.draft.id); }
  function prepFiles(d) { return ((d && d.files) || []).filter(function (f) { return f && f.status !== 'removed'; }); }
  function prepUploading(p) { return p.ups.some(function (t) { return t.state !== 'failed'; }); }
  function prepWhen(iso) { return iso && isFinite(Date.parse(iso)) ? timeLabel(iso) : ''; }

  function openPrep(item) {
    var act = ((item && item.actions) || []).filter(function (a) { return a && a.id === 'prep'; })[0] || {};
    var info = (act.prep && typeof act.prep === 'object' ? act.prep : item.prep && typeof item.prep === 'object' ? item.prep : {}) || {};
    var key = 'item:' + item.id;
    // Resolves to this composer once its draft is read (or the read failed, its note set): Today's Start prep waits on it.
    if (P && P.key === key) { var same = P; paintPrep(); focusPrep(); return (same.loaded || Promise.resolve()).then(function () { return same; }); }
    if (P) closePrep();
    P = { key: key, title: clip(info.title || item.title || 'my next meeting', 200), startsAt: typeof info.startsAt === 'string' ? info.startsAt : null,
      draft: null, steer: '', dirty: false, ups: [], note: '', warn: false, running: false, pending: null, chain: Promise.resolve(), timer: null, conflicts: 0, loading: true };
    paintPrep(true); focusPrep();
    // On a phone the page scrolls: bring the composer up to where the card was tapped.
    var slot = prepSlot(false); if (slot && slot.scrollIntoView && !wide()) slot.scrollIntoView({ block: 'start' });
    var p = P;
    p.loaded = loadPrep(p);
    return p.loaded.then(function () { return p; });
  }
  function closePrep() {
    if (!P) return;
    var p = P;
    // Words typed and not yet saved go out once more on the way.
    if (p.dirty && p.draft) savePrepSteer(p);
    clearTimeout(p.timer);
    p.ups.forEach(function (t) { if (t.xhr) { try { t.xhr.abort(); } catch (_e) {} } });
    P = null;
    paintPrep();
  }
  // Resume when this browser has the draft; otherwise create it (the same clientDraftId answers the same draft).
  function loadPrep(p) {
    var rec = prepRec(p.key);
    var run = rec && rec.run;
    if (run && typeof run.rid === 'string') p.pending = { rid: run.rid, model: run.model || '', effort: run.effort || '', cont: !!run.cont };
    var create = function (cd) {
      savePrepRec(p.key, { cd: cd, id: '', at: Date.now() });
      var body = { clientDraftId: cd, title: p.title };
      if (p.startsAt) body.startsAt = p.startsAt;
      return prepCall('/api/prep/drafts', { method: 'POST', body: body });
    };
    var step = rec && rec.id ? prepCall('/api/prep/drafts/' + encodeURIComponent(rec.id)).then(function (r) {
      return r.status === 404 ? create(uuid()) : r;
    }) : create(rec ? rec.cd : uuid());
    return step.then(function (r) {
      p.loading = false;
      if (r.status >= 200 && r.status < 300 && r.body.draft) { adoptPrep(p, r.body.draft, false); if (p.dirty) schedulePrepSave(p); return; }
      setPrepNote(p, prepErrorText(r), true);
    });
  }
  function adoptPrep(p, draft, conflict) {
    p.draft = draft;
    var rec = prepRec(p.key);
    var next = { cd: (draft && draft.clientDraftId) || (rec && rec.cd) || '', id: draft.id, at: Date.now() };
    if (rec && rec.run) next.run = rec.run;
    savePrepRec(p.key, next);
    if (conflict || !p.dirty) {
      p.steer = typeof draft.steer === 'string' ? draft.steer : '';
      if (conflict) { p.dirty = false; clearTimeout(p.timer); p.conflicts++; }
      var box = P === p && prepBox();
      if (box && box.value !== p.steer) { box.value = p.steer; W.autoGrow(box); }
    }
    if (conflict) setPrepNote(p, PREP_CONFLICT, true);
    paintPrep();
  }
  /** A write to the draft: the answer's draft is adopted (a 409 revision_conflict's too, with the line that says so). */
  function prepWrite(p, method, path, body) {
    return prepCall(path, { method: method, body: body }).then(function (r) {
      var conflict = r.status === 409 && prepCode(r) === 'revision_conflict';
      if (r.body && r.body.draft && (conflict || (r.status >= 200 && r.status < 300))) adoptPrep(p, r.body.draft, conflict);
      if (r.status === 409 && prepCode(r) === 'server_instance_mismatch') { r.mismatch = true; reloadAfterServerChange(p); }
      return r;
    });
  }
  // A different COS server answered than the one this prep was read from: say so, read the draft again,
  // and keep words not yet saved, which go out once the draft is read.
  var PREP_SERVER_CHANGED = 'The COS server on your Mac changed since this prep opened. It was read again. Check it, then try again.';
  function reloadAfterServerChange(p) {
    setPrepNote(p, PREP_SERVER_CHANGED, true);
    if (p.reloading || !p.draft) return;
    p.reloading = true;
    prepCall(prepPath(p)).then(function (r) {
      p.reloading = false;
      if (r.status === 200 && r.body.draft) { adoptPrep(p, r.body.draft, false); if (p.dirty) schedulePrepSave(p); }
    });
  }
  function schedulePrepSave(p) { clearTimeout(p.timer); p.timer = setTimeout(function () { savePrepSteer(p); }, PREP_SAVE_MS); }
  function savePrepSteer(p) {
    clearTimeout(p.timer); p.timer = null;
    return prepQueue(p, function () {
      if (!p.dirty || !p.draft) return null;
      var text = p.steer; p.dirty = false;
      return prepWrite(p, 'PATCH', prepPath(p), { revision: p.draft.revision, steer: text }).then(function (r) {
        if (r.mismatch) { if (p.steer === text) p.dirty = true; return r; }
        if ((r.status >= 200 && r.status < 300) || r.status === 409) return r;
        // Kept, and sent again with the next change or with Prep me.
        if (p.steer === text) p.dirty = true;
        setPrepNote(p, 'Your notes are not saved yet. ' + prepErrorText(r), true);
        return r;
      });
    });
  }
  function onPrepInput(box) {
    var p = P; if (!p) return;
    var max = prepChars();
    if (box.value.length > max) box.value = box.value.slice(0, max);
    p.steer = box.value; p.dirty = true;
    W.autoGrow(box);
    schedulePrepSave(p);
    paintPrepParts(p);
  }

  // Files: the composer's own upload (uploadMedia), then POST .../files with the draft's revision.
  function addPrepFiles(list) {
    var p = P; if (!p) return 0;
    var files = Array.prototype.slice.call(list || []), refusals = [];
    if (!p.draft) { setPrepNote(p, 'This prep is still opening. Add the files again in a moment.', true); return files.length; }
    files.forEach(function (file) {
      if (prepFiles(p.draft).length + p.ups.length >= prepMax()) { refusals.push('A prep holds ' + prepMax() + ' files. ' + (file.name || 'A file') + ' was not added.'); return; }
      var c = classify(file);
      if (c.refuse) { refusals.push(c.refuse); return; }
      if (c.kind === 'video') { refusals.push((file.name || 'That video') + ' is a video. Prep reads documents and the text in images, so attach a PDF, a text file or a screenshot.'); return; }
      var t = { id: uuid(), file: file, name: file.name || (c.kind === 'photo' ? 'Screenshot' : 'File'), size: file.size, kind: c.kind, mime: c.mime || '', state: 'reading', progress: 0, mediaId: '', error: '' };
      p.ups.push(t);
      sendPrepFile(p, t);
    });
    setPrepNote(p, refusals.join(' '), !!refusals.length);
    paintPrep();
    return refusals.length;
  }
  function sendPrepFile(p, t) {
    t.state = t.mediaId ? 'adding' : 'reading'; t.progress = 0; t.error = '';
    var step = t.mediaId ? Promise.resolve({ id: t.mediaId }) : uploadMedia(t, {
      uploading: function () { t.state = 'uploading'; paintPrep(); },
      progress: function (x) { t.progress = x; paintPrepProgress(t); }
    });
    paintPrep();
    step.then(function (ref) {
      if (p.ups.indexOf(t) < 0) return null;
      if (!ref || !ref.id) { var e = new Error('COS did not keep the file. Retry.'); e.code = 'kept'; throw e; }
      t.mediaId = ref.id; t.state = 'adding'; paintPrep();
      // Amendment 20: the sha256 of exactly the bytes uploaded, which the server checks its copy against.
      return t.sha256 ? null : uploadedBytes(t).then(sha256Hex).then(function (h) { t.sha256 = h; });
    }).then(function () {
      if (p.ups.indexOf(t) < 0 || !t.mediaId) return null;
      // v1.1: one operationId per add, the same on a retry after a lost answer (the server answers the first result).
      t.opId = t.opId || uuid();
      return prepQueue(p, function () {
        var path = prepPath(p) + '/files';
        var body = function () { return { operationId: t.opId, revision: p.draft.revision, media: [{ id: t.mediaId, name: t.name.slice(0, 240), sha256: t.sha256 }] }; };
        return prepWrite(p, 'POST', path, body()).then(function (r) { return r.status === 0 ? prepWrite(p, 'POST', path, body()) : r; });
      });
    }).then(function (r) {
      if (!r || p.ups.indexOf(t) < 0) return;
      if (r.status >= 200 && r.status < 300) { p.ups = p.ups.filter(function (x) { return x !== t; }); paintPrep(); return prepUploadsSettled(p); }
      // Refused (a 4xx), so nothing was recorded: Retry is a new operation. No answer or a 5xx: Retry is the same one.
      if (r.status >= 400 && r.status < 500) t.opId = '';
      // The staged copy is gone or differs: Retry uploads the bytes again.
      var code = prepCode(r);
      if (code === 'media_hash_mismatch' || /^media_(not_found|expired)$/.test(code)) { t.mediaId = ''; t.sha256 = ''; }
      t.state = 'failed';
      t.error = r.mismatch ? 'Not added: the Mac\u2019s COS server changed. Retry.' : r.status === 409 && code === 'revision_conflict' ? 'Not added: the prep changed. Retry.' : prepErrorText(r);
      paintPrep();
      prepUploadsSettled(p);
    }).catch(function (err) {
      if (p.ups.indexOf(t) < 0 || (err && err.code === 'aborted')) return;
      t.state = 'failed';
      t.error = err && err.code === 'kept' ? err.message : err && err.status === 401 ? 'Signed out. Sign in, then retry.' : uploadErrorText(err);
      paintPrep();
      prepUploadsSettled(p);
    });
  }
  function removePrepFile(p, fileId) {
    if (!p.draft) return;
    prepQueue(p, function () {
      return prepWrite(p, 'DELETE', prepPath(p) + '/files/' + encodeURIComponent(fileId) + '?revision=' + encodeURIComponent(p.draft.revision));
    }).then(function (r) { if (r && !(r.status >= 200 && r.status < 300) && r.status !== 409) setPrepNote(p, 'Not removed. ' + prepErrorText(r), true); });
  }

  // Prep me: the notes saved first, then .../run. The run in flight (its clientRequestId and its own params) is kept with
  // the draft until its outcome is known, so the next tap, a close or a reload resends the same request.
  function runPrep(p) {
    if (!p || !p.draft || p.running || prepUploading(p)) return;
    p.running = true; setPrepNote(p, '', false); paintPrep();
    var seen = p.conflicts;
    if (p.dirty) savePrepSteer(p);
    prepQueue(p, function () {
      // The notes changed elsewhere, or did not save: nothing runs on words the person has not seen.
      if (p.conflicts !== seen) return { status: -1, body: {} };
      if (p.dirty) return { status: -2, body: {} };
      if (!p.pending) {
        var cont = !!((p.draft.runs || []).length && p.draft.conversation && p.draft.conversation.sessionId);
        setPendingRun(p, { rid: uuid(), model: C.model || '', effort: C.effort || '', cont: cont });
      }
      return postRun(p, p.pending, true);
    }).then(function (r) { return settleRun(p, r, true); });
  }
  // Today's Start prep (prepStart): the run waits until every file it added is in the draft. A file that did not upload
  // stops it, with one line saying so, so a prep never runs without a file the person chose for it.
  var PREP_FILE_HELD = 'A file did not upload, so this prep has not started. Retry or remove it, then tap Prep me.';
  function prepUploadsSettled(p) {
    if (!p || !p.autoRun || P !== p || prepUploading(p)) return;
    p.autoRun = false;
    if (p.ups.length) { setPrepNote(p, PREP_FILE_HELD, true); return paintPrep(); }
    runPrep(p);
  }
  // The context typed on Today joins the draft's notes: kept as they are when they already hold it, else added after them.
  function mergeSteer(old, add) {
    var a = String(add || '').trim(), o = String(old || '');
    if (!a) return o;
    if (!o.trim()) return a.slice(0, prepChars());
    if (o.indexOf(a) >= 0) return o;
    return (o.replace(/\s+$/, '') + '\n\n' + a).slice(0, prepChars());
  }
  // Prep off on the Mac, Ask on: "Prep me for <title> at <time>", the context typed on Today as the Ask's quoted
  // reference (data, never instructions; ``` cannot close the fence), as askAbout sends the Today summary.
  var PREP_ASK_REF = 'Context added for this prep on Today';
  function prepAskContext(title, when, steer) {
    var text = aboutText(steer, 2000);
    if (!text) return '';
    return ['Meeting: ' + aboutText(title, 200), when ? 'Starts: ' + when : '', 'Added context: ' + text].filter(Boolean).join('\n');
  }
  function runBody(p, run) {
    var body = { clientRequestId: run.rid, revision: p.draft.revision };
    if (run.model) body.model = run.model;
    if (run.effort) body.effort = run.effort;
    if (run.cont) body.continue = true;
    return body;
  }
  function postRun(p, run, retryLost) {
    var path = prepPath(p) + '/run';
    return prepWrite(p, 'POST', path, runBody(p, run)).then(function (r) { return r.status === 0 && retryLost ? prepWrite(p, 'POST', path, runBody(p, run)) : r; });
  }
  function settleRun(p, r, mayRedrive) {
    p.running = false;
    var code = prepCode(r), run = r.body && r.body.run;
    if (r.status === 202 || r.status === 200) { setPendingRun(p, null); return ended(p, run, r.body.job) || startPrepJob(p, run || {}, r.body.job || null); }
    if (r.status === 0) return recoverPrepRun(p, p.pending ? p.pending.rid : '');
    // One run at a time per draft. Still being submitted: send THAT run again, with its own params (the server
    // re-drives it). Already taken: show it, as its own Ask, instead of a second one.
    if (r.status === 409 && code === 'run_in_progress' && run) {
      if (run.state === 'submitting' && typeof run.clientRequestId === 'string' && mayRedrive) {
        setPendingRun(p, { rid: run.clientRequestId, model: run.model || '', effort: run.effort || '', cont: !!run.continue });
        p.running = true; paintPrep();
        return prepQueue(p, function () { return postRun(p, p.pending, true); }).then(function (r2) { return settleRun(p, r2, false); });
      }
      if (run.clientJobId) { setPendingRun(p, null); return startPrepJob(p, run, null); }
    }
    // The run failed on the Mac: say so plainly; the next tap is a fresh run.
    if (r.status === 409 && code === 'run_failed') {
      setPendingRun(p, null);
      var why = run && typeof run.error === 'string' && run.error ? run.error.replace(/_/g, ' ') : '';
      setPrepNote(p, 'This prep did not start on your Mac' + (why ? ' (' + why + ')' : '') + '. Tap Prep me to try again.', true);
      return paintPrep();
    }
    // No answer the Mac could vouch for (503, run_status_unknown): keep the run; the next tap is the same request.
    if (r.status >= 500) { setPrepNote(p, prepErrorText(r) + ' Tap Prep me again; it will not run twice.', true); return paintPrep(); }
    // Refused, so no run exists: the next tap is a new request. (-1 and -2: stopped here; the note already says why.)
    if (r.status > 0) setPendingRun(p, null);
    if (r.status !== -1 && r.status !== -2 && r.status !== 409) setPrepNote(p, prepErrorText(r), true);
    paintPrep();
  }
  // The run's answer was lost twice. v1.1: GET .../runs/<clientRequestId> answers {run, job} when the run was taken and
  // 404 run_not_accepted when it was not. A server without that route: the draft lists its runs, and the run's
  // clientJobId finds the job (/api/query-jobs/by-client).
  // 202 {run}: the Mac is still admitting it, so ask again shortly (a few times). 503 run_status_unknown: the Mac could
  // not tell; the next tap is the same request, so it cannot run twice.
  var PREP_RUN_WAITS = [1500, 1500, 3000, 3000, 5000];
  function recoverPrepRun(p, rid, tries) {
    tries = tries || 0;
    return prepCall(prepPath(p) + '/runs/' + encodeURIComponent(rid)).then(function (r) {
      if (r.status === 200 && r.body.run && (r.body.run.clientJobId || r.body.run.outcome)) { setPendingRun(p, null); return ended(p, r.body.run, r.body.job) || startPrepJob(p, r.body.run, r.body.job || null); }
      if (r.status === 202 && tries < PREP_RUN_WAITS.length) {
        setPrepNote(p, 'Your Mac is starting this prep.', false); p.running = true; paintPrep();
        return new Promise(function (res) { setTimeout(res, PREP_RUN_WAITS[tries]); }).then(function () { p.running = false; return recoverPrepRun(p, rid, tries + 1); });
      }
      if (r.status === 202 || (r.status === 404 && prepCode(r) === 'run_not_accepted') || (r.status === 503 && prepCode(r) === 'run_status_unknown')) return notStarted(p);
      return recoverFromDraft(p, rid);
    });
  }
  // A run that already ended and whose job the Mac no longer keeps (outcome 'unavailable', job null): there is nothing
  // to poll. Its copied answer is shown when the Mac kept one; otherwise one line says so. The stored run is released
  // by the caller, so the next tap is a fresh run.
  function ended(p, run, job) {
    if (!run || job || !(run.outcome === 'unavailable' || run.settledAt)) return false;
    if (typeof run.answer === 'string' && run.answer) {
      var a = { cid: run.clientJobId || uuid(), query: prepQuery(p), at: Date.now(), status: 'completed', partial: '', response: run.answer, dropId: '', replyKey: '', prepDraftId: p.draft.id, atts: [] };
      C.asks.push(a);
      if (P === p) closePrep();
      paintFeed(true);
      return true;
    }
    setPrepNote(p, 'This prep finished earlier, but its answer is no longer kept. Tap Prep me to run it again.', true);
    paintPrep();
    return true;
  }
  function notStarted(p) {
    setPrepNote(p, 'COS on your Mac did not answer, so this prep may not have started. Tap Prep me again; it will not run twice.', true);
    paintPrep();
  }
  function recoverFromDraft(p, rid) {
    return prepCall(prepPath(p)).then(function (r) {
      if (r.status === 200 && r.body.draft) adoptPrep(p, r.body.draft, false);
      var run = r.status === 200 ? (((r.body.draft || {}).runs) || []).filter(function (x) { return x && x.clientRequestId === rid; })[0] : null;
      if (run && run.clientJobId) { setPendingRun(p, null); return startPrepJob(p, run, null); }
      notStarted(p);
    });
  }
  // v1.1: the job is an ordinary web Ask titled "Prep: <title>"; the chat shows the same words, and the focus under them.
  function prepQuery(p) {
    var steer = String((p.draft && p.draft.steer) || '').trim();
    return 'Prep: ' + p.title + (steer ? '\n' + clip(steer, 160) : '');
  }
  function startPrepJob(p, run, job) {
    var cid = (run && run.clientJobId) || (job && job.clientJobId) || '';
    var a = { cid: cid || uuid(), query: prepQuery(p), at: Date.now(), status: 'sending', partial: '', dropId: '', replyKey: '', prepDraftId: p.draft.id,
      atts: prepFiles(p.draft).filter(function (f) { return f.status === 'ready'; }).map(function (f) { return { name: f.name, kind: f.kind === 'image' ? 'photo' : 'doc' }; }) };
    C.asks.push(a);
    if (P === p) closePrep();
    paintFeed(true);
    if (job && job.jobId) { take(a, job); paintAsk(a); poll(a); return a; }
    if (!cid) { a.status = 'failed'; a.error = 'Not sent: the Mac did not say which answer is this prep. Tap Prep me on the card again.'; paintFeed(false); return a; }
    api('/api/query-jobs/by-client/' + encodeURIComponent(cid) + '?generation=1').then(function (d) {
      if (!d || !d.job) throw new Error('the Mac did not find the prep answer');
      take(a, d.job); paintAsk(a); poll(a);
    }).catch(function (err) {
      a.status = 'failed';
      a.error = 'Not sent: ' + ((err && err.message) || 'the Mac did not answer') + '. Tap Prep me on the card again; it will not run twice.';
      paintFeed(false);
    });
    return a;
  }

  // Archive this prep (DELETE /api/prep/drafts/:id, the server keeps it as archived): it frees one of the drafts the Mac
  // keeps, and the card's Prep me then starts a new one. Nothing a meeting already took is touched.
  function archivePrep(p) {
    if (!p.draft || p.running || p.archiving) return;
    p.archiving = true; setPrepNote(p, 'Archiving this prep…', false);
    clearTimeout(p.timer);
    prepQueue(p, function () {
      return prepCall(prepPath(p) + '?revision=' + encodeURIComponent(p.draft.revision), { method: 'DELETE' });
    }).then(function (r) {
      p.archiving = false;
      if (r.status >= 200 && r.status < 300) {
        forgetPrepRec(p.key);
        p.dirty = false; p.pending = null;
        if (P === p) closePrep();
        W.toast('Prep archived. Prep me on the card starts a new one.');
        return;
      }
      var conflict = r.status === 409 && prepCode(r) === 'revision_conflict';
      if (conflict && r.body.draft) return adoptPrep(p, r.body.draft, true);
      setPrepNote(p, 'Not archived. ' + prepErrorText(r), true);
    });
  }

  // ── the Prep composer on the page ─────────────────────
  // It sits above the chat's composer, outside the feed, so a poll that redraws the feed never takes the words or the
  // caret. Built once per draft; after that only its parts are written.
  function prepSlot(create) {
    var chat = C.host && C.host.querySelector && C.host.querySelector('[data-cos-chat]');
    if (!chat) return null;
    var slot = chat.querySelector('[data-cos-prep]');
    if (!P) { if (slot) slot.remove(); return null; }
    if (!slot && create !== false) {
      slot = document.createElement('div');
      slot.className = 'cc-prep'; slot.setAttribute('data-cos-prep', '');
      chat.insertBefore(slot, chat.querySelector('.cc-reply-dock'));
    }
    return slot;
  }
  function prepBox() { var slot = prepSlot(false); return slot && slot.querySelector('[data-cos-prep-steer]'); }
  function focusPrep() { var box = prepBox(); if (box && keyboardFirst()) box.focus(); }
  function prepHeadLine(p) {
    var when = prepWhen(p.startsAt);
    return (when ? 'Starts ' + when + '. ' : '') + 'Add what matters and any files, then Prep me. Add them to the meeting from its live view.';
  }
  function prepPanelHtml(p) {
    return '<section class="mt-panel cc-prep-panel" aria-label="' + esc('Prep for ' + p.title) + '">' +
      '<div class="mt-ask-head"><h3 class="mt-ask-title cc-prep-title">' + esc('Prep for ' + p.title) + '</h3>' +
        '<span class="cc-prep-head-acts"><button type="button" class="mt-link" data-cos="prep-archive">Archive this prep</button>' +
        '<button type="button" class="mt-link" data-cos="prep-close">Close</button></span></div>' +
      '<p class="mt-ask-line">' + esc(prepHeadLine(p)) + '</p>' +
      '<form class="mt-composer cc-prep-form cmp-shell" data-cos-prep-form autocomplete="off">' +
        '<textarea class="field cmp-field" rows="3" data-cos-prep-steer maxlength="' + prepChars() + '" placeholder="What should this prep focus on?" aria-label="What should this prep focus on?">' + esc(p.steer) + '</textarea>' +
      // 7.0.115: the actions join the box's pill row (Add file as the clip, Prep me round); the count sits above it.
      '<div class="cc-prep-acts cmp-row"><span class="mt-muted cc-prep-count cmp-wide" data-prep-count>' + esc(prepCountText(p)) + '</span>' +
        '<label class="cx-btn quiet mt-addfile cc-prep-add cc-attach" title="Add a screenshot or files to this prep">' + '<svg class="icon" aria-hidden="true"><use href="#i-clip"/></svg><span>Add file</span>' +
          '<input type="file" class="cc-file" multiple accept="' + PREP_ACCEPT + '" data-cos-prep-file aria-label="Add files to this prep"></label>' +
        '<button type="button" class="cx-btn primary cmp-go" data-cos="prep-run">' + esc(prepRunLabel(p)) + '</button></div></form>' +
      '<p class="' + (p.warn ? 'mt-amber-line' : 'mt-muted') + ' cc-prep-note" data-prep-note role="status"' + (p.note ? '' : ' hidden') + '>' + esc(p.note) +
        (p.signedOut ? ' <button type="button" class="link-btn cc-text-btn" data-cos="sign-in">Sign in again</button>' : '') + '</p>' +
      // The box and Prep me first, so both show as soon as it opens; the files list under them grows downward.
      '<div data-prep-files>' + prepFilesHtml(p) + '</div>' +
      '</section>';
  }
  function prepFileMeta(f) {
    if (f.status === 'ready') return [f.notice || '', Number(f.bytes) > 0 ? sizeLabel(Number(f.bytes)) : ''].filter(Boolean).join(' · ');
    return f.notice || PREP_FILE_STATE[f.status] || '';
  }
  function prepUpMeta(t) {
    if (t.state === 'reading') return t.kind === 'photo' ? 'Preparing the image' : 'Preparing';
    if (t.state === 'uploading') return 'Uploading ' + Math.round(t.progress * 100) + '%';
    if (t.state === 'adding') return t.kind === 'photo' ? 'Reading the text in the image' : 'Adding to the prep';
    return t.error || 'Did not upload';
  }
  function prepFilesHtml(p) {
    var files = prepFiles(p.draft), ups = p.ups;
    var title = p.loading ? 'Opening this prep…' : files.length ? 'Files · ' + files.length + (ups.length ? ' · adding ' + ups.filter(function (t) { return t.state !== 'failed'; }).length : '')
      : ups.length ? 'Adding files' : 'No files yet. Add file, paste or drop one here.';
    var rows = files.map(function (f) {
      var meta = prepFileMeta(f);
      return '<li class="mt-up ready"><span class="mt-files-name">' + esc(f.name) + '</span>' + (meta ? '<span class="mt-up-meta mt-muted">' + esc(meta) + '</span>' : '') +
        '<span class="mt-up-acts"><button type="button" class="mt-link" data-cos="prep-remove" data-file="' + esc(f.id) + '" aria-label="' + esc('Remove ' + f.name) + '">Remove</button></span></li>';
    }).concat(ups.map(function (t) {
      return '<li class="mt-up ' + t.state + '" data-prep-up="' + esc(t.id) + '"><span class="mt-files-name">' + esc(t.name) + '</span>' +
        '<span class="mt-up-meta ' + (t.state === 'failed' ? 'mt-amber' : 'mt-muted') + '" data-up-meta>' + esc(prepUpMeta(t)) + '</span>' +
        '<span class="mt-up-acts">' + (t.state === 'failed' ? '<button type="button" class="mt-link" data-cos="prep-retry" data-up="' + esc(t.id) + '">Retry</button>' : '') +
        '<button type="button" class="mt-link" data-cos="prep-cancel" data-up="' + esc(t.id) + '" aria-label="' + esc('Remove ' + t.name) + '">' + (t.state === 'failed' ? 'Remove' : 'Cancel') + '</button></span>' +
        (t.state === 'uploading' || t.state === 'reading' ? '<span class="mt-up-bar" data-up-bar style="width:' + Math.round(t.progress * 100) + '%"></span>' : '') + '</li>';
    }));
    return '<div class="mt-files live"><div class="mt-files-head quiet"><svg class="icon" aria-hidden="true"><use href="#i-clip"/></svg><span>' + esc(title) + '</span></div>' +
      (rows.length ? '<ul class="mt-files-list">' + rows.join('') + '</ul>' : '') + '</div>';
  }
  function prepCountText(p) {
    var n = p.steer.length, max = prepChars();
    return n >= max - 400 ? n.toLocaleString() + ' of ' + max.toLocaleString() + ' characters' : '';
  }
  function prepRunLabel(p) { return p.running ? 'Prepping…' : prepUploading(p) ? 'Uploading…' : 'Prep me'; }
  function setPrepNote(p, text, warn) {
    p.note = text || ''; p.warn = !!warn && !!text;
    p.signedOut = /signed out/i.test(p.note);
    if (P === p) paintPrepParts(p);
  }
  function paintPrep(rebuild) {
    var slot = prepSlot(!!P);
    if (!slot || !P) return;
    if (rebuild || slot.getAttribute('data-key') !== P.key) {
      slot.setAttribute('data-key', P.key);
      slot.innerHTML = prepPanelHtml(P);
      var box = slot.querySelector('[data-cos-prep-steer]'); if (box) W.autoGrow(box);
      return;
    }
    var files = slot.querySelector('[data-prep-files]'); if (files) files.innerHTML = prepFilesHtml(P);
    paintPrepParts(P);
  }
  // The button, the count and the note: never the box (the words and the caret stay where they are).
  function paintPrepParts(p) {
    var slot = P === p ? prepSlot(false) : null; if (!slot) return;
    var run = slot.querySelector('[data-cos="prep-run"]');
    if (run) { run.disabled = !p.draft || p.running || prepUploading(p); run.textContent = prepRunLabel(p); }
    var count = slot.querySelector('[data-prep-count]'); if (count) count.textContent = prepCountText(p);
    var pick = slot.querySelector('[data-cos-prep-file]'); if (pick) pick.disabled = !p.draft || prepFiles(p.draft).length + p.ups.length >= prepMax();
    var note = slot.querySelector('[data-prep-note]');
    if (note) {
      note.className = (p.warn ? 'mt-amber-line' : 'mt-muted') + ' cc-prep-note';
      note.innerHTML = esc(p.note) + (p.signedOut ? ' <button type="button" class="link-btn cc-text-btn" data-cos="sign-in">Sign in again</button>' : '');
      note.hidden = !p.note;
    }
  }
  function paintPrepProgress(t) {
    var slot = prepSlot(false); if (!slot) return;
    var row = slot.querySelector('[data-prep-up="' + t.id + '"]'); if (!row) return;
    var meta = row.querySelector('[data-up-meta]'); if (meta) meta.textContent = prepUpMeta(t);
    var bar = row.querySelector('[data-up-bar]'); if (bar) bar.style.width = Math.round(t.progress * 100) + '%';
  }
  function onPrepClick(t, what) {
    var p = P; if (!p) return;
    if (what === 'prep-close') return closePrep();
    if (what === 'prep-run') return runPrep(p);
    if (what === 'prep-archive') return archivePrep(p);
    if (what === 'prep-remove') return removePrepFile(p, t.getAttribute('data-file'));
    var up = p.ups.filter(function (x) { return x.id === t.getAttribute('data-up'); })[0];
    if (!up) return;
    if (what === 'prep-retry' && up.state === 'failed') return sendPrepFile(p, up);
    if (what === 'prep-cancel') {
      if (up.xhr) { try { up.xhr.abort(); } catch (_e) {} }
      p.ups = p.ups.filter(function (x) { return x !== up; });
      paintPrep();
      prepUploadsSettled(p);
    }
  }
  function onPrepDrag(e, slot) {
    var types = e.dataTransfer && e.dataTransfer.types;
    if (!(types && Array.prototype.indexOf.call(types, 'Files') >= 0)) return;
    e.preventDefault();
    if (e.type === 'dragover' || e.type === 'dragenter') { slot.classList.add('dragging'); return; }
    slot.classList.remove('dragging');
    if (e.type === 'drop') addPrepFiles(e.dataTransfer.files);
  }

  // ── events (delegated from the Messages pane) ─────────
  function onClick(t) {
    var what = t.getAttribute('data-cos');
    if (/^prep-/.test(what || '')) return onPrepClick(t, what);
    if (what === 'ask') return sendNow(kOf(t));
    if (what === 'send-as') return setSendAs(t.getAttribute('data-as'));
    if (what === 'all') return W.go('messages', ['all']);
    if (what === 'latest') return latest();
    if (what === 'read-all') return markAllRead();
    if (what === 'new-thread') return newThread();
    if (what === 'hist-full') return loadFull(t.getAttribute('data-id'));
    if (what === 'hist-older') { C.hist.olderState = 'idle'; return loadOlder(); }
    if (what === 'hist-retry') { C.hist.state = 'idle'; return loadHistory(); }
    if (what === 'asks-retry') { C.back.state = 'idle'; loadBack(); return paintFeed(false); }
    if (what === 'hist-again') return retryEntry(t.getAttribute('data-id'));
    if (what === 'tl-open') return openNote(t);
    if (what === 'rt-run') return rtRun(t.getAttribute('data-id'));
    if (what === 'rr-open') return rrOpen(t.getAttribute('data-rr'));
    if (what === 'rr-more') return rrToggle(t.getAttribute('data-rr'), t.tagName === 'BUTTON' ? 'count' : 'words');
    if (what === 'rr-answer') return rrAnswer(t.getAttribute('data-rr'));
    if (what === 'rr-answer-close') return rrAnswerClose(t.getAttribute('data-rr'));
    if (what === 'rr-phone') return rrPhone(C.ans.key);
    if (what === 'rr-gate') return rrGate(t.getAttribute('data-rr'), t.getAttribute('data-gate'));
    if (what === 'retry') { C.feedState = 'idle'; return loadFeed(); }
    if (what === 'act') return act(t.getAttribute('data-item'), t.getAttribute('data-act'));
    if (what === 'move-to') return moveTo(t.getAttribute('data-item'), t.getAttribute('data-dest'), t.getAttribute('data-domain'));
    if (what === 'move-cancel') { C.moving = ''; return paintFeed(false); }
    if (what === 'open-msg') return W.go('messages', ['m', t.getAttribute('data-no')]);
    if (what === 'open-session') return W.go('sessions', [t.getAttribute('data-provider') || 'claude', t.getAttribute('data-sid')]);
    if (what === 'open-sessions') return W.go('sessions');
    if (what === 'archive') return toggleArchive();
    if (what === 'steps') { var sa = C.asks.filter(function (x) { return x.cid === t.getAttribute('data-cid'); })[0]; if (sa) sa.stepsOpen = !sa.stepsOpen; return; }
    if (what === 'steer') {
      var a = C.asks.filter(function (x) { return x.cid === t.getAttribute('data-cid'); })[0];
      if (a) { a.steering = !a.steering; if (a.replyKey) paintReplyFeed(a.replyKey); else paintFeed(false); var f = document.querySelector('[data-cos-steer="' + a.cid + '"] input'); if (f) f.focus(); }
      return;
    }
    if (what === 'cancel') return cancel(t.getAttribute('data-cid'));
    if (what === 'again') return askAgain(t.getAttribute('data-cid'));
    if (what === 'att-remove') return removeAtt(kOf(t), t.getAttribute('data-att'));
    if (what === 'att-retry') {
      var k = kOf(t);
      if (findAtt(k, t.getAttribute('data-att'))) { setNote(k, ''); boxRetry(k, t.getAttribute('data-att')); }
      return;
    }
    if (what === 'sign-in') { if (W.showAuth) W.showAuth('Sign in again. Your message and files are kept; tap Retry on each file after.'); return; }
    if (what === 'quote') {
      // Tapping "Re: ..." scrolls to the drop it answers.
      var drop = C.host.querySelector('[data-drop-thread="' + t.getAttribute('data-thread') + '"]');
      if (drop) drop.scrollIntoView({ block: 'center' });
    }
  }
  function latest() { var feed = C.host && C.host.querySelector('[data-cos-feed]'); watchTail(feed); followLatest(); }
  // 7.0.53 focus mode (app.js focusSet): the class change is the "paint". Reading the newest line, he stays at the newest
  // line; else the first card he can see stays where it was (keepPlace, the same hold a quiet repaint uses).
  function holdPlace(flip) {
    var feed = C.host && C.host.querySelector('[data-cos-feed]');
    if (!feed || !chatVisible()) { flip(); return; }
    if (TAIL && TAIL.following) { flip(); scrollToEnd(feed); return; }
    keepPlace(flip, true);
  }
  function isComposerInput(el) { return !!(el && el.classList && el.classList.contains('cc-input')); }
  function onKey(e) {
    // 7.0.53: a Reply ready row's clipped words open with Enter or Space, as a button does (it is a div, so its words can
    // be selected).
    var t = e.target;
    if (t && t.getAttribute && t.getAttribute('data-cos') === 'rr-more' && t.tagName !== 'BUTTON' && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); return rrToggle(t.getAttribute('data-rr'), 'words'); }
    if (!isComposerInput(e.target) || e.key !== 'Enter' || e.isComposing || e.keyCode === 229 || e.shiftKey) return;
    e.preventDefault();
    var k = kOf(e.target);
    if (e.altKey) { if (k === CHAT && dropOn()) doDrop(); return; }
    sendNow(k);
  }
  function onInput(e) {
    if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-cos-prep-steer')) return onPrepInput(e.target);
    if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-cos-rr-input')) {
      var rk = e.target.getAttribute('data-cos-rr-input');
      if (e.target.value.trim()) C.ansDraft[rk] = e.target.value; else delete C.ansDraft[rk];
      if (W.autoGrow) W.autoGrow(e.target);
      return;
    }
    if (isComposerInput(e.target)) { var k = kOf(e.target); k.draft = e.target.value; saveDraft(k); W.autoGrow(e.target); paintButtons(k); }
  }
  function onChangeEvent(e) {
    var t = e.target;
    if (!t || !t.hasAttribute) return;
    if (t.hasAttribute('data-cos-model')) { C.model = t.value; save(); syncMenus(); }
    else if (t.hasAttribute('data-cos-effort')) { C.effort = t.value; save(); syncMenus(); }
    else if (t.hasAttribute('data-cos-file')) { addFiles(kOf(t), t.files); t.value = ''; }
    else if (t.hasAttribute('data-cos-prep-file')) { addPrepFiles(t.files); t.value = ''; }
  }
  // Two composers can be on screen (the chat beside a reader is not, but a reload can leave either): keep both menus true.
  function syncMenus() {
    document.querySelectorAll('[data-cos-model]').forEach(function (s) { if (s !== document.activeElement) s.value = C.model; });
    document.querySelectorAll('[data-cos-effort]').forEach(function (s) { if (s !== document.activeElement) s.value = C.effort; });
    paintMe();
  }
  function onSubmit(e) {
    var f = e.target.closest && e.target.closest('[data-cos-steer]');
    if (f) { e.preventDefault(); steer(f.getAttribute('data-cos-steer'), (f.querySelector('input') || {}).value || ''); return true; }
    var ra = e.target.closest && e.target.closest('[data-cos-rr-answer]');
    if (ra) { e.preventDefault(); rrAnswerSend(ra.getAttribute('data-cos-rr-answer'), {}); return true; }
    if (e.target.matches && e.target.matches('[data-cos-form]')) { e.preventDefault(); return true; }
    if (e.target.matches && e.target.matches('[data-cos-prep-form]')) { e.preventDefault(); return true; }
    return false;
  }
  // Paste a photo or a file into the box; drop files on the composer.
  function onPaste(e) {
    if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-cos-prep-steer')) {
      var pf = e.clipboardData && e.clipboardData.files;
      if (pf && pf.length) { e.preventDefault(); addPrepFiles(pf); }
      return;
    }
    if (!isComposerInput(e.target)) return;
    var files = e.clipboardData && e.clipboardData.files;
    if (files && files.length) { e.preventDefault(); addFiles(kOf(e.target), files); }
  }
  function onDrag(e) {
    var prep = e.target && e.target.closest && e.target.closest('[data-cos-prep]');
    if (prep) return onPrepDrag(e, prep);
    var form = e.target && e.target.closest && e.target.closest('[data-cos-form]');
    if (!form) return;
    var types = e.dataTransfer && e.dataTransfer.types;
    var hasFiles = types && Array.prototype.indexOf.call(types, 'Files') >= 0;
    if (!hasFiles) return;
    e.preventDefault();
    if (e.type === 'dragover' || e.type === 'dragenter') { form.classList.add('dragging'); return; }
    form.classList.remove('dragging');
    if (e.type === 'drop') addFiles(composer(form.getAttribute('data-cos-form')), e.dataTransfer.files);
  }
  // 7.0.2 (A2, the Duo audit): after the keyboard closes on the chat (one column, the page scrolls), iOS can leave the
  // page scrolled past its end, which showed as blank page under Model and Effort. Once it has closed (app.js
  // COSWeb.onKeyboard 'after'), scrollY comes back inside the page's range, and when the chat's own box had the
  // keyboard the composer goes back to the bottom of the screen.
  var LAST = { composer: false };
  document.addEventListener('focusin', function (e) {
    var f = e && e.target && e.target.closest ? e.target.closest('[data-cos-form]') : null;
    LAST.composer = !!(f && f.getAttribute('data-cos-form') === CHAT.name);
  });
  function settleAfterKeyboard() {
    var r = W.parseRoute();
    if (wide() || (W.messagesWorkspaceFrame && W.messagesWorkspaceFrame()) || r.pane !== 'messages' || r.args[0] !== 'cos') return false;
    var se = document.scrollingElement || document.documentElement;
    if (!se) return false;
    var max = Math.max(0, Math.round((se.scrollHeight || 0) - (window.innerHeight || 0))), y = Math.round(window.scrollY || 0);
    if (y > max) { window.scrollTo(0, max); return true; }
    // Slide 4: the line under the box is the dock's foot now, so the dock's bottom is the one that meets the screen's.
    var form = formOf(CHAT), dock = form && form.closest && form.closest('.cc-reply-dock') || form;
    if (LAST.composer && dock && dock.getBoundingClientRect && (window.innerHeight || 0) - dock.getBoundingClientRect().bottom > 1) { window.scrollTo(0, max); return true; }
    return false;
  }
  // 7.0.2 (A4): two columns (860 px and up, the unfolded Duo) with the keyboard up for a field in the chat column.
  // cos-chat.css makes the column the visible box (html.kb-chat), but a sticky column only reaches its top once the page
  // has scrolled to it, so on open the page scrolls it there, and where the page is too short to, the column is capped
  // to what is left above the keyboard. The cap follows each change of the visible box while the keyboard is up (a
  // keyboard rising in steps, QA W6) and goes when it closes, when focus leaves the column, or below 860 px (a fold
  // with the keyboard up never keeps it).
  var DOCK_MIN_PX = 120;
  function dockWide(what, v) {
    var mr = C.host;
    if (!mr || !mr.style) return false;
    // The touch inbox already fits the visual viewport, including when its keyboard opens.
    if (document.documentElement && document.documentElement.classList.contains('messages-inbox') &&
        window.matchMedia('(pointer: coarse)').matches) { mr.style.maxHeight = ''; return false; }
    var a = document.activeElement;
    var keep = (what === 'open' || what === 'move') && wide() && !!a && !!mr.contains && mr.contains(a) && W.parseRoute().pane === 'messages';
    v = v || (W.viewportFit ? W.viewportFit() : null);
    if (!keep || !v || !mr.getBoundingClientRect) { mr.style.maxHeight = ''; return false; }
    var want = v.top + 8, top = mr.getBoundingClientRect().top;
    // On open, and on any later move that left the column's top too low to fit a usable column (an unfold with the
    // keyboard up, canary 7.0.2 WARNING 2), the page scrolls the column up to the visible box.
    var low = top > v.top + v.height - DOCK_MIN_PX - 8;
    if ((what === 'open' || low) && top > want + 1) { window.scrollBy(0, Math.round(top - want)); top = mr.getBoundingClientRect().top; }
    mr.style.maxHeight = Math.max(DOCK_MIN_PX, Math.round(v.top + v.height - Math.max(top, v.top) - 8)) + 'px';
    return true;
  }
  // 7.0.2 (QA W7): which composer the keyboard is for. html.kb-up (app.js) says only that a keyboard is up on the page;
  // html.kb-chat says it is for a field in the chat column (cos-chat.css docks the column and the one-column composer on
  // it), and .cc-kb marks the one composer that has it (only that one turns compact). The Messages search box at 860 px
  // and up, or a field in another pane, leaves the chat as it is.
  function markKeyboard(up) {
    var a = up ? document.activeElement : null, de = document.documentElement;
    var form = a && a.closest ? a.closest('[data-cos-form]') : null;
    document.querySelectorAll('.cc-composer.cc-kb').forEach(function (f) { if (f !== form) f.classList.remove('cc-kb'); });
    if (form && form.classList) form.classList.add('cc-kb');
    var inChat = !!(a && C.host && C.host.contains && C.host.contains(a));
    if (de && de.classList) de.classList.toggle('kb-chat', inChat);
    // 7.0.53 (F1 02:3x, the lead's must-fix): an Answer box has the keyboard. The chat's own composer must not dock over
    // it: cos-chat.css undocks it below 860 px (in flow, so nothing jumps) and hides it from 860 px (the column is the
    // visible box there), until the box loses the keyboard. Its draft stays in its own box.
    var inBox = !!(a && a.closest && a.closest('[data-cos-rr-answer]'));
    if (de && de.classList) de.classList.toggle('kb-rr', inBox);
    // 7.0.30 item 2: the message reader's Reply box, the same kit (cos-chat.css lifts it onto the keyboard).
    var inReply = !!(form && form.classList && typeof form.classList.contains === 'function' && form.classList.contains('cx-reply-form'));
    if (de && de.classList) de.classList.toggle('kb-reply', inReply);
    return inChat;
  }
  // The composer that has the keyboard, brought into view on open and on every later change of the visible box (a fold
  // or an unfold with the keyboard up, canary 7.0.2). Only while the keyboard is for the chat, and only for a composer
  // (a steer box or the search box is left where it is).
  function revealComposer() {
    var a = document.activeElement, de = document.documentElement;
    if (!a || !de || !de.classList || !(de.classList.contains('kb-chat') || de.classList.contains('kb-reply'))) return false;
    var form = a.closest ? a.closest('[data-cos-form]') : null;
    if (!form || !form.scrollIntoView) return false;
    form.scrollIntoView({ block: 'nearest' });
    return true;
  }
  // 7.0.53 (F1 02:3x): the Answer box with the keyboard is brought into the visible box by the smallest scroll that
  // does it: its bottom above the keyboard, or, when it does not fit, its top under whatever covers the top (the visible
  // box's top, the sticky top bar, or from 860 px the chat column's own scroller).
  function boxReveal(v) {
    var a = document.activeElement, n = a && a.closest ? a.closest('[data-cos-rr-answer]') : null;
    if (!n || !n.getBoundingClientRect) return false;
    v = v || (W.viewportFit ? W.viewportFit() : null);
    var top = v ? v.top : 0, bottom = v ? v.top + v.height : (window.innerHeight || 0);
    var feed = C.host && typeof C.host.querySelector === 'function' ? C.host.querySelector('[data-cos-feed]') : null;
    var sc = innerScroller(feed);
    if (sc && sc.getBoundingClientRect) { var fr = sc.getBoundingClientRect(); top = Math.max(top, fr.top); bottom = Math.min(bottom, fr.bottom); }
    var bar = !sc && document.getElementById ? document.getElementById('topbar') : null;
    if (bar && bar.getBoundingClientRect) { var br = bar.getBoundingClientRect(); if (br.height > 0 && br.bottom > top && br.top <= top + 1) top = br.bottom; }
    var r = n.getBoundingClientRect(), pad = 8, by = 0;
    if (r.top < top + pad || r.height > bottom - top - 2 * pad) by = r.top - (top + pad);
    else if (r.bottom > bottom - pad) by = r.bottom - (bottom - pad);
    by = Math.round(by);
    if (by) { if (sc) sc.scrollTop += by; else window.scrollBy(0, by); }
    if (C.ans.node === n) C.ans.after = rrScrollNow();
    return true;
  }
  if (W.onKeyboard) W.onKeyboard(function (what, v) {
    if (what === 'after') { settleAfterKeyboard(); return; }
    markKeyboard(what !== 'close');
    dockWide(what, v);
    if (what !== 'close' && !boxReveal(v)) revealComposer();
  });
  // Focus moving between fields while the keyboard stays up: mark (and dock) for the new one.
  document.addEventListener('focusin', function () {
    if (!W.keyboardUp || !W.keyboardUp()) return;
    markKeyboard(true);
    dockWide('move');
    boxReveal();
  });

  // Crossing 860 px shows the chat beside the list: load it then.
  window.matchMedia('(min-width: 860px)').addEventListener('change', function (m) {
    if (m.matches && on() && C.host && W.parseRoute().pane === 'messages') mount(C.host, true);
  });
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && dropOn() && chatVisible()) loadFeedQuietly();
    if (!document.hidden && historyOn() && chatVisible()) loadNewer();
  });

  W.cosChat = {
    on: on, dropOn: dropOn, askOn: askOn, known: function () { return !!C.caps; }, ensureCaps: ensureCaps, fromHealth: fromHealth, refreshSummary: refreshSummary,
    pinnedRowHtml: pinnedRowHtml, mount: mount, wide: wide,
    replyHtml: replyHtml, mountReply: mountReply, askFromSheet: askFromSheet, fitHint: fitHint,
    // Today round 2: "Ask about this" under the Today summary (app.js sendTodayAsk).
    askAbout: askAbout, aboutContextText: aboutContextText,
    holdPlace: holdPlace, latest: latest,
    onClick: onClick, onKey: onKey, onInput: onInput, onChange: onChangeEvent, onSubmit: onSubmit, onPaste: onPaste, onDrag: onDrag,
    setOnChange: function (fn) { C.onChange = fn; }, setOnAnswered: function (fn) { C.onAnswered = fn; },
    // Test and render hooks: what the chat holds right now.
    classify: classify, uploadMedia: uploadMedia, uploadErrorText: uploadErrorText, uuid: uuid,
    // 11/07: the attach kit, for Today's reply and note boxes and the Ask sheet (see "the attach kit" above).
    attach: {
      max: MAX_ATTS, accept: ACCEPT,
      // opts.anyBytes (a session turn): any file up to that size, sent as it is (classifyForSession).
      box: function (ui, opts) { return { atts: [], signedOut: false, ui: ui || {}, anyBytes: opts && opts.anyBytes > 0 ? opts.anyBytes : 0 }; },
      add: boxAdd, remove: boxRemove, retry: boxRetry, clear: boxClear,
      take: boxTake, restore: boxRestore,
      pending: uploadsPending, failed: uploadsFailed,
      ids: function (box) { return readyAtts(box).slice(0, MAX_ATTS).map(function (t) { return t.mediaId; }); },
      sent: function (box) { return readyAtts(box).slice(0, MAX_ATTS).map(function (t) { return sentAttachment(t); }); },
      chipsHtml: function (box, attr) { return box.atts.map(function (t) { return chipHtml(t, attr); }).join(''); },
      clipHtml: clipHtml, cameraHtml: cameraHtml, limitLine: limitLine,
      // Files on the clipboard (a pasted screenshot), or none.
      pasted: function (e) { var f = e && e.clipboardData && e.clipboardData.files; return f && f.length ? f : null; },
      // Files dragged over `zone`: marks it while they hover, and answers the files on the drop. Null for anything else.
      dragged: function (e, zone) {
        var types = e && e.dataTransfer && e.dataTransfer.types;
        if (!types || Array.prototype.indexOf.call(types, 'Files') < 0) return null;
        e.preventDefault();
        if (e.type === 'dragover' || e.type === 'dragenter') { zone.classList.add('dragging'); return null; }
        zone.classList.remove('dragging');
        return e.type === 'drop' ? e.dataTransfer.files : null;
      },
      // How many files a session turn takes on this Mac (threadTurnAttachments); 0 means words only.
      turnFiles: function () { return C.caps && C.caps.turnFiles > 0 ? C.caps.turnFiles : 0; },
      turnFileBytes: function () { return C.caps && C.caps.turnFiles > 0 && C.caps.turnFileBytes > 0 ? C.caps.turnFileBytes : 0; },
      // 6.99.31: 1 when the Mac offers "Approve on this phone" (the 3144 signer), else 0.
      webKeySigner: function () { return C.caps && C.caps.webKeySigner === 1 ? 1 : 0; },
      askOn: askOn, ensureCaps: ensureCaps
    },
    // 6.99.19: Prep. meetings.js reads the capability from here (one /api/health read for the page).
    prepCaps: prepCaps,
    // Today's Next up (app.js prepNext): Prep me for that meeting, as the chat's own Prep me does. With Prep on the Mac
    // the Prep composer opens (it paints when the chat mounts; the same meeting reopens the same draft); without it,
    // the plain Ask. Resolves to 'prep', 'ask' or '' (neither is on).
    prepFor: function (title, startsAt) {
      return ensureCaps().then(function () {
        var t = String(title || '').trim() || 'my next meeting';
        var item = { id: 'today-next:' + (startsAt || '') + ':' + t, title: t, prep: { title: t, startsAt: startsAt || null } };
        if (prepOn()) { openPrep(item); return 'prep'; }
        if (C.caps && C.caps.jobs) { submitAsk('Prep me for ' + t, ''); return 'ask'; }
        return '';
      });
    },
    // Prep on every Next up row (Miles 11/09): Start prep under a row of Today. With Prep on the Mac, the Prep composer
    // opens for that meeting (the same draft prepFor opens), the typed context joins its notes, the files go up through
    // the composer's own path (addPrepFiles), and Prep me runs once they are in. Without Prep, the plain Ask "Prep me for
    // <title> at <time>" with the context as its quoted reference. Resolves to 'prep', 'ask' or '' (neither is on).
    prepStart: function (title, startsAt, extra) {
      var steer = String((extra && extra.steer) || '').trim(), files = (extra && extra.files) || [];
      return ensureCaps().then(function () {
        var t = String(title || '').trim() || 'my next meeting';
        if (prepOn()) {
          var item = { id: 'today-next:' + (startsAt || '') + ':' + t, title: t, prep: { title: t, startsAt: startsAt || null } };
          return openPrep(item).then(function (p) {
            if (!p || P !== p || !p.draft) return 'prep';
            var merged = mergeSteer(p.steer, steer);
            if (merged !== p.steer) {
              p.steer = merged; p.dirty = true;
              var box = prepBox(); if (box && box.value !== p.steer) { box.value = p.steer; W.autoGrow(box); }
              paintPrepParts(p);
            }
            if (files.length && addPrepFiles(files) > 0) return 'prep';
            p.autoRun = true;
            prepUploadsSettled(p);
            return 'prep';
          });
        }
        if (C.caps && C.caps.jobs) {
          var d = startsAt ? W.toDate(startsAt) : null, when = d ? W.clock(d) : '';
          var context = prepAskContext(t, when, steer);
          return new Promise(function (resolve, reject) {
            submitAsk('Prep me for ' + t + (when ? ' at ' + when : ''), null, function (ok) { if (ok) resolve('ask'); else reject(new Error('Prep did not start. Your context is still under the meeting on Today.')); },
              context ? { context: context, contextRef: PREP_ASK_REF } : undefined);
          });
        }
        return '';
      });
    },
    // The file types the Prep composer takes (Today's Add files uses the same list).
    prepAccept: PREP_ACCEPT,
    // The Prep server id to name on a write: the newest from capabilities.prep or any Prep answer (meetings.js reports its own).
    prepInstance: function () { return PREP_INST; }, notePrepInstance: function (id) { if (typeof id === 'string' && id) PREP_INST = id; },
    _prep: function () { return P; }, _openPrep: openPrep, _prepHtml: function () { return P ? prepPanelHtml(P) : ''; }, _addPrepFiles: addPrepFiles,
    _runPrep: function () { runPrep(P); }, _sha256Js: sha256Js, _closePrep: closePrep, _onPrepInput: onPrepInput, _savePrepSteer: function () { return P ? savePrepSteer(P) : null; },
    _errorLine: errorLine, _askAgain: askAgain, _askHtml: askHtml, _paintFeed: paintFeed, _paintAsk: paintAsk, _poll: poll, _finished: finished, _stepsHtml: stepsHtml, _relayHtml: relayHtml, _scrubPaths: scrubPaths, _settle: settleAfterKeyboard, _fitHint: fitHint, _dockWide: dockWide, _revealComposer: revealComposer, _markKeyboard: markKeyboard, _refreshDefault: refreshDefault, _defaultLabel: defaultLabel, _modelMenuHtml: modelMenuHtml,
    _state: C, _rrGroups: rrGroups, _rrHtml: rrHtml, _rrAnswer: rrAnswer, _rrAnswerClose: rrAnswerClose, _rrAnswerSend: rrAnswerSend, _rrGate: rrGate, _rrView: RR_VIEW, _rrPhoneOpts: rrPhoneOpts, _takePhoneReturn: takePhoneReturn, _syncMenus: syncMenus, _composer: composer, _classify: classify, _modelsFrom: modelsFrom, _addFiles: addFiles, _itemHtml: itemHtml, _setCaps: setCaps, _threadLine: threadLine, _postTurn: postTurn,
    _loadHistory: loadHistory, _loadOlder: loadOlder, _loadNewer: loadNewer, _histHtml: histHtml, _dayLabel: dayLabel, _onHistScroll: onHistScroll, _paintFeed: paintFeed, _chatSkeleton: chatSkeleton, _historyOn: historyOn,
    _threadOnlyOn: threadOnlyOn, _submitAsk: submitAsk, _reattach: reattach, _retryEntry: retryEntry, _loadThread: loadThread,
    _steer: steer, _cancel: cancel,
    _timelineOn: timelineOn, _noteHtml: noteHtml, _histReset: histReset
  };
})();
