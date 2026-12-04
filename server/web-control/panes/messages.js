/* COS Control Web: Messages, the same pane as Control's (ActivityWindow.swift messagesList 3205-3317,
   archiveBody 3091-3203, messageDetail 5827, day 5469, chat 5611).
   Recent is the server's rolling window of the newest turns (GET /api/sessions/today/all-messages),
   newest first. Archive is the day list, its search, a day's chats and one chat's transcript.
   Routes: #/messages, #/messages/all, #/messages/all/archive, #/messages/archive, #/messages/m/<no>, #/messages/m/<no>/a/<attachment>,
   #/messages/day/<date>, #/messages/day/<date>/<chat index>, and with Drop it on (6.99.10) or durable query jobs on
   (6.99.12) #/messages/cos, the pinned COS chat or Ask COS (panes/cos-chat.js). Then the list and the chat share a split:
   the list on the left and the chat on the right from 860 px, one at a time below it. The list rebuilds in its own
   column, so the chat's composer is never rebuilt while it is in use. 6.99.12: the message reader ends with Reply, the
   same composer, sending that turn's sessionId. */
(function () {
  'use strict';
  var W = window.COSWeb;
  // QA review: the Refresh instruction in this device's words (app.js refreshHintWords: "Pull down to ..." where the page is pulled).
  function rw(rest, mid) { if (W.refreshHintWords) return W.refreshHintWords(rest, mid); var o = 'Refresh' + (rest ? ' ' + rest : ''); return mid ? 'r' + o.slice(1) : o; }
  var $ = W.$, esc = W.esc, api = W.api;
  var pane = $('pane-messages');
  var cos = W.cosChat;
  function cosOn() { return !!(cos && cos.on()); }

  var S = {
    view: 'recent',          // recent | archive
    q: '',                   // the shared search text
    recent: null,            // turns, newest first
    recentDate: '',
    recentState: 'idle',     // idle | loading | ready | error
    recentError: '',
    days: null,              // archive index rows
    daysState: 'idle',
    archiveRan: '',          // the query the archive search last ran for
    archiveHits: null,
    archiveMeta: '',
    archiveBusy: false,
    dayCache: {},            // date -> full day
    onlyMatches: true
  };

  // ── helpers ───────────────────────────────────────────
  function toDate(v) {
    if (v == null || v === '') return null;
    var n = typeof v === 'number' ? v : (/^\d+$/.test(String(v)) ? Number(v) : NaN);
    var d = !isNaN(n) ? new Date(n > 1e10 ? n : n * 1000) : new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function shortTime(d) { return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
  // Control's row time: "Today 7:15 PM", "Yesterday 7:03 AM", "Oct 30, 7:03 AM", "Oct 30, 2025, 7:03 AM".
  function timeLabel(v) {
    var d = toDate(v);
    if (!d) return '';
    var now = new Date();
    var y = new Date(now); y.setDate(now.getDate() - 1);
    if (sameDay(d, now)) return 'Today ' + shortTime(d);
    if (sameDay(d, y)) return 'Yesterday ' + shortTime(d);
    var opts = { month: 'short', day: 'numeric' };
    if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
    return d.toLocaleDateString(undefined, opts) + ', ' + shortTime(d);
  }
  function stripMd(text) {
    return String(text || '').replace(/```[\s\S]*?```/g, ' ').replace(/`([^`]*)`/g, '$1').replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^#{1,6}\s+/gm, '').replace(/^\s*[-*+]\s+/gm, '').replace(/^\s*\d+\.\s+/gm, '')
      .replace(/\*\*|__|\*|_/g, '').replace(/\s+/g, ' ').trim();
  }
  function headline(q) {
    var s = String(q || '').replace(/\s+/g, ' ').trim();
    if (!s) return '(empty query)';
    return s.length > 240 ? s.slice(0, 239) + '…' : s;
  }
  // 7.0.110 (Miles's pick 9A, 2026-11-29): a row is titled with the name of the session that answered it when the
  // server knows one (sessionName: his rename in COS first, then the name COS gave the session), and the agent's line
  // stays the preview under it. The ask of a turn COS Control started is the harness talking about him ("The user
  // clicked Consolidate meetings ..."); the session's name is the one he already knows. No name keeps the ask as the
  // title, as before. A raw id is never a title.
  var ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8,})$/i;
  function sessionNameOf(t) {
    var s = String((t && t.sessionName) || '').replace(/\s+/g, ' ').trim();
    return s && !ID_LIKE.test(s) ? s : '';
  }
  // Anand slide 7 (2026-12-04): a routine's row is the routine's name ("Morning brief") with what the run found as the
  // line under it, not its whole request and the date the row already shows (W.routineTitles, panes/cos-chat.js).
  function routineOf(t) { return t && t.origin === 'routine' && W.routineTitles ? W.routineTitles.view(t) : null; }
  function rowTitle(t) { var rt = routineOf(t); return rt ? rt.title : sessionNameOf(t) || headline(t.query); }
  function modelOf(t) { var m = String(t.modelPreference || ''); return /^[A-Za-z0-9._:-]{1,64}$/.test(m) ? m : ''; }
  // 6.99.15: the row says "Opus", not "opus"; a model id it does not know stays as the server wrote it.
  var MODEL_NAMES = { opus: 'Opus', sonnet: 'Sonnet', fable: 'Fable', haiku: 'Haiku' };
  function modelName(m) { return MODEL_NAMES[m] || m; }
  // A preview of an answer whose progress lines were joined with no space ("now.Reading the tax"): one space after a
  // sentence's end when the next sentence starts at once. Previews only; the reader shows the answer as written.
  function previewText(text) { return stripMd(text).replace(/([a-z0-9)][.!?])([A-Z][a-z])/g, '$1 $2'); }
  function originTag(t) { return t.origin === 'routine' ? 'Routine' : t.origin === 'task' ? 'Task' : ''; }
  function originTitle(t) {
    var id = t.originId ? ' (' + t.originId + ')' : '';
    return t.origin === 'routine' ? 'Produced by a scheduled routine on your Mac' + id : t.origin === 'task' ? 'Produced by an agent working a task on your Mac' + id : '';
  }
  function numOf(t) { return t.no != null ? t.no : t.globalMsgNum; }
  function keyOf(t, i) { var n = numOf(t); return n != null ? String(n) : 'i' + i; }
  function atts(t) { return Array.isArray(t.attachments) ? t.attachments.slice(0, 10) : []; }
  function attKind(a) {
    var m = String(a.mime || '');
    if (/^image\//.test(m)) return 'image';
    if (/^video\//.test(m)) return 'video';
    return 'file';
  }
  function attIcon(kinds) {
    var uniq = kinds.filter(function (k, i) { return kinds.indexOf(k) === i; });
    if (uniq.length > 1) return 'clip';
    return uniq[0] === 'image' ? 'photo' : uniq[0] === 'video' ? 'video' : 'doc';
  }
  function attTitle(list) {
    var kinds = list.map(attKind);
    var uniq = kinds.filter(function (k, i) { return kinds.indexOf(k) === i; });
    var n = list.length;
    if (uniq.length > 1) return n + ' attachments';
    return n + ' ' + (uniq[0] === 'image' ? W.plural(n, 'image', 'images') : uniq[0] === 'video' ? W.plural(n, 'video', 'videos') : W.plural(n, 'file', 'files'));
  }
  function isUserAtt(a) { return /^user_/.test(String(a.kind || '')); }
  function stripLabel(list, user) {
    var kinds = list.map(attKind);
    var allImages = kinds.every(function (k) { return k === 'image'; });
    if (user) return allImages ? (list.length === 1 ? 'YOUR IMAGE' : 'YOUR IMAGES') : 'YOUR ATTACHMENTS';
    return allImages ? (list.length === 1 ? 'ANSWER IMAGE' : 'ANSWER IMAGES') : 'FROM COS';
  }
  function mediaUrl(a, variant) { return '/api/media/' + encodeURIComponent(a.id) + '/content?variant=' + variant; }
  function sizeLabel(bytes) {
    var b = Number(bytes) || 0;
    if (!b) return '';
    return b >= 1048576 ? (b / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB';
  }
  function durLabel(ms) {
    var s = Math.round((Number(ms) || 0) / 1000);
    if (!s) return '';
    return s >= 60 ? Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0') : s + 's';
  }
  function matches(t, q) {
    var n = q.toLowerCase();
    return String(t.query || '').toLowerCase().indexOf(n) >= 0 || String(t.text || '').toLowerCase().indexOf(n) >= 0 ||
      sessionNameOf(t).toLowerCase().indexOf(n) >= 0 || (routineOf(t) || { title: '' }).title.toLowerCase().indexOf(n) >= 0;
  }
  // Highlight a search term in text already in the DOM (after Markdown), never in the HTML string.
  function highlightIn(el, q) {
    if (!el || !q || q.length < 2) return;
    var needle = q.toLowerCase();
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    var nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);
    nodes.forEach(function (node) {
      var text = node.nodeValue, lower = text.toLowerCase(), at = lower.indexOf(needle);
      if (at < 0) return;
      var frag = document.createDocumentFragment(), from = 0;
      while (at >= 0) {
        frag.appendChild(document.createTextNode(text.slice(from, at)));
        var mark = document.createElement('mark'); mark.className = 'cx-mark'; mark.textContent = text.slice(at, at + needle.length);
        frag.appendChild(mark);
        from = at + needle.length; at = lower.indexOf(needle, from);
      }
      frag.appendChild(document.createTextNode(text.slice(from)));
      node.parentNode.replaceChild(frag, node);
    });
  }

  // ── archive topic and matches (helper archiveChatTopic / archiveChatMatches) ──
  var STOP = ('alright okay right well hey please thanks yeah yes no want need like just going gonna let lets make made give given take look looking looked know think thing things that this these those there here then than with from into onto over about after before through have has had been was were are is am be being and but for the you your yours our ours their can could would should will shall may might must what when where which who whom why how all any some one two get got put run ran see saw say said tell told ask asked come came back also very really quick quickly actually basically kind sort little bit more most much many now today tomorrow yesterday still even only out off down again because does did doing done not dont cant wont its his her him she they them were weve ive ill lot way able undefined inside against recently using around something anything everything someone another however though while since until during without within across between maybe perhaps probably definitely essentially literally obviously honestly sure fine nice great better best worse worst first last next other others same different whole full part instead rather already always never sometimes often').split(' ');
  var STOPSET = {}; STOP.forEach(function (w) { STOPSET[w] = 1; });
  function chatTopic(exchanges) {
    var counts = {}, order = {}, seen = 0;
    exchanges.forEach(function (ex) {
      if (ex.role !== 'user' || typeof ex.content !== 'string') return;
      ex.content.toLowerCase().split(/[^\p{L}-]+/u).forEach(function (raw) {
        var w = raw.replace(/^-+|-+$/g, '');
        if (w.length < 4 || STOPSET[w]) return;
        counts[w] = (counts[w] || 0) + 1;
        if (order[w] == null) order[w] = seen++;
      });
    });
    return Object.keys(counts).sort(function (a, b) { return counts[a] !== counts[b] ? counts[b] - counts[a] : order[a] - order[b]; }).slice(0, 4).join(' · ');
  }
  function editDistance(a, b, limit) {
    if (!a.length) return b.length;
    if (!b.length) return a.length;
    var prev = [], cur = [], i, j;
    for (j = 0; j <= b.length; j++) prev[j] = j;
    for (i = 1; i <= a.length; i++) {
      cur[0] = i; var best = cur[0];
      for (j = 1; j <= b.length; j++) {
        cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        best = Math.min(best, cur[j]);
      }
      if (best > limit) return limit + 1;
      prev = cur.slice();
    }
    return prev[b.length];
  }
  function fuzzy(hay, needle) {
    if (hay.indexOf(needle) >= 0) return true;
    if (needle.length < 5) return false;
    var allowed = needle.length >= 8 ? 2 : 1;
    var words = hay.split(/[^\p{L}]+/u);
    for (var i = 0; i < words.length; i++) {
      var w = words[i];
      if (Math.abs(w.length - needle.length) > allowed) continue;
      if (editDistance(w, needle, allowed) <= allowed) return true;
    }
    return false;
  }
  function chatMatches(exchanges, q) {
    var needle = q.toLowerCase(), count = 0, snippet = '', fuzzyOnly = false;
    if (!needle) return { count: 0, snippet: '' };
    exchanges.forEach(function (ex) {
      if (typeof ex.content !== 'string') return;
      var content = ex.content, hay = content.toLowerCase();
      if (hay.indexOf(needle) < 0 && fuzzy(hay, needle)) {
        fuzzyOnly = true; count += 1;
        if (!snippet) snippet = content.slice(0, 150);
        return;
      }
      var at = hay.indexOf(needle);
      while (at >= 0) {
        count += 1;
        if (!snippet) {
          var lo = Math.max(0, at - 60), hi = Math.min(hay.length, at + needle.length + 90);
          snippet = (lo > 0 ? '…' : '') + content.slice(lo, hi).trim() + (hi < hay.length ? '…' : '');
        }
        at = hay.indexOf(needle, at + needle.length);
      }
    });
    return { count: count, snippet: snippet };
  }
  function cleanSnippet(raw) {
    var text = String(raw || '');
    var marker = text.lastIndexOf('"content": "');
    if (marker >= 0) text = text.slice(marker + 12);
    ['"sessionId":', '"exchanges":', '"role":', '"user",', '"assistant",', '"timestamp":', '"content":', '[ {', '} ]', '{', '}', '[', ']'].forEach(function (junk) { text = text.split(junk).join(' '); });
    text = text.split('\\n').join(' ').replace(/ {2,}/g, ' ');
    return text.replace(/^[ "',:]+|[ "',:]+$/g, '');
  }

  // ── data ──────────────────────────────────────────────
  function loadRecent(force) {
    if (S.recentState === 'loading') return;
    if (S.recent && !force) return;
    S.recentState = 'loading';
    render();
    api('/api/sessions/today/all-messages?limit=30').then(function (d) {
      var list = (d && d.messages) || [];
      S.recentAt = Date.now();
      S.recent = list.slice().reverse();
      S.recentDate = (d && d.date) || '';
      S.recentState = 'ready';
      render();
    }, function (err) {
      S.recentState = 'error';
      S.recentError = err && err.status === 401 ? 'signed-out' : 'failed';
      render();
    });
  }
  function loadDays(force) {
    if (S.daysState === 'loading' || (S.days && !force)) return;
    S.daysState = 'loading';
    render();
    api('/api/archive').then(function (d) {
      S.days = (d && d.archives) || [];
      S.daysState = 'ready';
      render();
    }, function (err) {
      S.daysState = err && err.status === 404 ? 'absent' : 'error';
      render();
    });
  }
  function runArchiveSearch() {
    var q = S.q.trim();
    if (q.length < 2) return;
    S.archiveBusy = true;
    render();
    api('/api/archive/search?q=' + encodeURIComponent(q)).then(function (d) {
      S.archiveBusy = false;
      S.archiveRan = q;
      var hits = (d && d.hits) || [];
      S.archiveHits = hits;
      var scanned = Number(d && d.scannedDays) || 0;
      S.archiveMeta = hits.length
        ? hits.length + ' ' + W.plural(hits.length, 'day', 'days') + (d.truncated ? '+' : '') + ' · scanned ' + scanned + ' · ' + (Number(d.elapsedMs) || 0) + ' ms'
        : 'No matches in ' + scanned + ' ' + W.plural(scanned, 'day', 'days') + '.';
      render();
    }, function (err) {
      S.archiveBusy = false;
      S.archiveRan = q;
      S.archiveHits = [];
      S.archiveMeta = err && err.status === 404 ? 'Update the COS server to browse the archive.' : (err.message || 'The archive search failed.');
      render();
    });
  }
  var dayLoading = {};
  function loadDay(date) {
    if (S.dayCache[date]) return Promise.resolve(S.dayCache[date]);
    if (dayLoading[date]) return dayLoading[date];
    dayLoading[date] = api('/api/archive/' + encodeURIComponent(date)).then(function (d) {
      // A day can be megabytes: keep the three most recent opened days only.
      S.dayCache[date] = d;
      var keys = Object.keys(S.dayCache); if (keys.length > 3) delete S.dayCache[keys[0]];
      return d;
    })
      .finally(function () { delete dayLoading[date]; });
    return dayLoading[date];
  }

  // ── list view ─────────────────────────────────────────
  function heroHtml() {
    var archive = S.view === 'archive', detail;
    if (archive) {
      // Loading, errors and the empty archive already have their own row below the search field.
      detail = S.daysState === 'ready' && S.days && S.days.length
        ? S.days.length + ' archived ' + W.plural(S.days.length, 'day', 'days') : '';
    } else if (S.recentState === 'loading' && !S.recent) detail = 'Loading…';
    else if (S.recentState === 'error') detail = S.recentError === 'signed-out' ? 'Signed out' : 'Could not load messages';
    else if (S.recent && S.recent.length) detail = S.recent.length + ' ' + W.plural(S.recent.length, 'message', 'messages') + ', newest first';
    else if (S.recent) detail = 'No messages today';
    else detail = rw('to load');
    return '<header class="cx-hero" data-tint="messages">' +
      '<span class="cx-glyph"><svg class="icon"><use href="#i-messages"/></svg></span>' +
      // Anand slides 15 and 16: the header names the place; Recent and Archive say which list it is.
      '<div class="cx-hero-text"><h1 class="cx-title">Messages</h1>' +
      (detail ? '<p class="cx-detail-line">' + esc(detail) + '</p>' : '') + '</div>' +
      '<div class="cx-actions">' +
        (archive ? '' : '<button type="button" class="cx-btn quiet" data-msg="handoff"' + (S.recent && S.recent.length ? '' : ' disabled') + '>Copy handoff</button>') +
        '<button type="button" class="cx-btn quiet pg-refresh" data-msg="refresh" aria-label="Refresh" title="Refresh"><svg class="icon" aria-hidden="true"><use href="#i-refresh"/></svg></button>' +   // Anand slide 18
      '</div></header>';
  }
  function controlsHtml() {
    return '<div class="cx-controls">' +
      '<div class="cx-switch" role="group" aria-label="Message view">' +
        '<button type="button" data-msg="view" data-view="recent" aria-pressed="' + (S.view === 'recent') + '">Recent</button>' +
        '<button type="button" data-msg="view" data-view="archive" aria-pressed="' + (S.view === 'archive') + '">Archive</button>' +
      '</div>' +
      '<form class="cx-search" data-msg-form="search" role="search">' +
        '<input class="field" type="search" id="msg-q" placeholder="Search recent and archive" value="' + esc(S.q) + '" enterkeyhint="search" autocomplete="off" aria-label="Search recent and archive">' +
        (S.archiveBusy ? '<span class="cx-time">…</span>' : '') +
        (S.q ? '<button type="button" class="cx-clear" data-msg="clear">Clear</button>' : '') +
      '</form></div>';
  }
  function crossingHtml() {
    var q = S.q.trim();
    if (q.length < 2) return '';
    var recentN = (S.recent || []).filter(function (t) { return matches(t, q); }).length;
    var arch = S.archiveBusy ? '…' : S.archiveRan !== q ? 'press return' : (S.archiveHits.length === 1 ? '1 day' : S.archiveHits.length + ' days');
    var recentSide = 'Recent ' + recentN, archSide = 'Archive ' + arch;
    return '<p class="cx-cross">' + (S.view === 'recent'
      ? '<span>' + esc(recentSide) + '</span><span>·</span><button type="button" class="door" data-msg="view" data-view="archive">' + esc(archSide) + '<svg class="icon" aria-hidden="true"><use href="#i-chev"/></svg></button>'
      : '<button type="button" class="door" data-msg="view" data-view="recent">' + esc(recentSide) + '<svg class="icon" aria-hidden="true"><use href="#i-chev"/></svg></button><span>·</span><span>' + esc(archSide) + '</span>') + '</p>';
  }
  // 6.99.15: one row is the ask as its title with the time beside it, the answer under it, and one quiet line of
  // facts (number, Routine or Task, model, attachments). No glyph per row: every row was the same bubble.
  function recentRowHtml(t, i) {
    var a = atts(t);
    var kinds = a.map(attKind);
    var n = numOf(t);
    var tag = originTag(t);
    var model = modelOf(t);
    var facts = [];
    if (n != null) facts.push('<span class="cx-num">#' + esc(n) + '</span>');
    if (tag) facts.push('<span class="cx-tag" title="' + esc(originTitle(t)) + '">' + tag + '</span>');
    if (model) facts.push('<span class="cx-model">' + esc(modelName(model)) + '</span>');
    if (a.length) facts.push('<span class="cx-att" title="' + esc(attTitle(a)) + '"><svg class="icon"><use href="#i-' + attIcon(kinds) + '"/></svg>' + esc(attTitle(a)) + '</span>');
    var rt = routineOf(t), sub = rt ? rt.line : previewText(t.text);
    return '<button type="button" class="cx-row cx-msgrow" data-msg="open" data-key="' + esc(keyOf(t, i)) + '">' +
      '<span class="cx-row-body">' +
        '<span class="cx-msg-top"><span class="cx-row-title">' + esc(rowTitle(t)) + '</span>' +
          '<span class="cx-time">' + esc(timeLabel(t.timestamp)) + '</span></span>' +
        (sub ? '<span class="cx-row-sub">' + esc(sub) + '</span>' : '') +
        (facts.length ? '<span class="cx-meta cx-facts">' + facts.join('') + '</span>' : '') +
      '</span><span class="chev"></span></button>';
  }
  // The pinned COS chat, first in Recent (Drop it on only, and not while a search narrows the list).
  function pinHtml() { return cosOn() && S.q.trim().length < 2 ? cos.pinnedRowHtml(current[0] === 'cos') : ''; }
  function recentBody() {
    var pin = pinHtml();
    if (pin) return recentBodyInner().replace('<div class="cx-list">', '<div class="cx-list">' + pin);
    return recentBodyInner();
  }
  function recentBodyInner() {
    if (S.recentState === 'loading' && !S.recent) return '<div class="cx-list">' + W.skeletonRows(5) + '</div>';
    if (S.recentState === 'error') {
      return '<div class="cx-list"><p class="cx-empty">' + (S.recentError === 'signed-out'
        ? 'This browser is signed out. Connect it again.'
        : 'Messages could not be loaded. Check that the Mac is awake, then ' + rw('', true) + '.') + '</p></div>';
    }
    var list = S.recent || [];
    var q = S.q.trim();
    var shown = q.length >= 2 ? list.filter(function (t) { return matches(t, q); }) : list;
    if (!list.length) return '<div class="cx-list"><p class="cx-empty">No glasses messages have landed today.</p></div>';
    if (!shown.length) {
      var days = S.archiveRan === q && S.archiveHits ? S.archiveHits.length : 0;
      return '<div class="cx-list"><p class="cx-empty">No recent message contains “' + esc(q) + '”' +
        (days ? ', but ' + days + ' archived ' + W.plural(days, 'day', 'days') + ' ' + (days === 1 ? 'does' : 'do') + '.' : '. The archive goes back further.') + '</p></div>';
    }
    return '<div class="cx-list">' + shown.map(function (t) { return recentRowHtml(t, list.indexOf(t)); }).join('') + '</div>';
  }
  function archiveBody() {
    var q = S.q.trim();
    if (S.daysState === 'absent') return '<div class="cx-notice"><svg class="icon"><use href="#i-refresh"/></svg><span>Update the COS server to browse the archive.</span></div>';
    if (S.daysState === 'error') return '<div class="cx-notice warn"><span>The archive could not be read. ' + esc(rw('to try again')) + '.</span></div>';
    if (S.archiveBusy) return '<p class="cx-note">Reading the archive…</p>';
    if (q.length >= 2 && S.archiveRan === q) {
      var hits = S.archiveHits || [];
      var meta = '<p class="cx-note" style="margin:0 2px 10px">' + esc(S.archiveMeta) + '</p>';
      if (!hits.length) return meta + '<div class="cx-list"><p class="cx-empty">No archived day matched that search.</p></div>';
      return meta + '<div class="cx-list">' + hits.map(function (h) {
        var snips = (h.snippets || []).slice(0, 2).map(cleanSnippet).filter(Boolean);
        return '<button type="button" class="cx-row" data-msg="day" data-date="' + esc(h.date) + '">' +
          '<span class="cx-row-glyph"><svg class="icon"><use href="#i-meetings"/></svg></span><span class="cx-row-body">' +
          '<span class="cx-meta"><span class="cx-num">' + esc(h.date) + '</span><span class="cx-time">' + esc(h.matches + ' ' + W.plural(Number(h.matches), 'match', 'matches')) + '</span></span>' +
          snips.map(function (s) { return '<span class="cx-row-sub three">' + esc(s) + '</span>'; }).join('') +
          '</span><span class="chev"></span></button>';
      }).join('') + '</div>';
    }
    if (!S.days) return '<div class="cx-list">' + W.skeletonRows(5) + '</div>';
    if (!S.days.length) return '<div class="cx-list"><p class="cx-empty">Nothing is archived yet. Conversations move here at the end of each day.</p></div>';
    return (q.length >= 2 ? '<p class="cx-note" style="margin:0 2px 10px">Press return to search the archive.</p>' : '') +
      '<div class="cx-list">' + S.days.map(function (d) {
        return '<button type="button" class="cx-row" data-msg="day" data-date="' + esc(d.date) + '">' +
          '<span class="cx-row-glyph"><svg class="icon"><use href="#i-meetings"/></svg></span><span class="cx-row-body">' +
          '<span class="cx-meta"><span class="cx-num">' + esc(d.date) + '</span><span class="cx-time">' + esc((d.chatCount || 0) + ' ' + W.plural(d.chatCount, 'chat', 'chats') + ' · ' + (d.exchangeCount || 0) + ' ' + W.plural(d.exchangeCount, 'message', 'messages')) + '</span></span>' +
          (d.summary ? '<span class="cx-row-sub">' + esc(d.summary) + '</span>' : '') +
          '</span><span class="chev"></span></button>';
      }).join('') + '</div>';
  }
  // Drop it on: the list column and the chat column. Built once; each column then paints only itself.
  // Duo tables: the divider between the two columns from 860 px (app.js splitKit), with its own remembered width. Its
  // The composer wraps its actions below the field, so it can stay usable at 320 px.
  // A page without the kit (a test's stand-in W) draws no divider and keeps working.
  var SPLIT_KIT = W.splitKit || { handle: function () { return ''; }, mount: function () { return null; } };
  var SPLIT = { key: 'cos_web_messages_split', label: 'Message list', controls: 'msg-left', sized: '.msg-left', media: '(min-width: 860px)', listMin: 240, readerMin: 320, handleW: 24 };
  function splitHost() {
    var split = pane.querySelector('.msg-split');
    if (!split) {
      pane.innerHTML = '<div class="msg-split"><div class="msg-left" id="msg-left"></div>' +
        SPLIT_KIT.handle({ id: 'msg-handle', controls: SPLIT.controls, label: SPLIT.label }) + '<div class="msg-right" id="msg-right"></div></div>';
      split = pane.querySelector('.msg-split');
    }
    SPLIT_KIT.mount(split, $('msg-handle'), SPLIT);
    split.setAttribute('data-show', current[0] === 'cos' ? 'chat' : current[0] === 'all' ? 'all' : 'list');
    chatRoute(current[0] === 'cos');
    return split;
  }
  // 7.0.2 (A2, the Duo audit): the workspace's bottom padding (app.css, +96 px folded and +40 px from 600 px) is room for
  // a bottom bar that no longer exists. Under the chat's sticky composer it was blank page: focusing the box scrolled to
  // it, and after the keyboard closed it stayed as a band under Model and Effort. On the COS chat route the workspace
  // carries ws-chat, and app.css drops that padding. Any other route takes the class off.
  function chatRoute(on) {
    var ws = $('workspace');
    if (ws && ws.classList) ws.classList.toggle('ws-chat', !!on);
  }
  if (W.onRoute) W.onRoute(function (r) { if (!r || r.pane !== 'messages' || r.args[0] !== 'cos') chatRoute(false); });
  function renderList() {
    var focus = document.activeElement && document.activeElement.id === 'msg-q';
    var caret = focus ? document.activeElement.selectionStart : null;
    var html = '<div class="cx" data-tint="messages">' + heroHtml() + controlsHtml() + crossingHtml() +
      (S.view === 'recent' ? recentBody() : archiveBody()) + '</div>';
    var kept;
    if (cosOn()) {
      splitHost();
      kept = paintList($('msg-left'), html);
      var chatShown = current[0] === 'cos' || (current[0] !== 'all' && cos.wide());
      cos.mount($('msg-right'), chatShown);
      if (W.focus) W.focus.sync();
      if (current[0] === 'cos') W.setCrumb('COS');
    } else kept = paintList(pane, html);
    // A box drawn new (none was on screen to keep) takes focus back where it was.
    if (focus && !kept) { var input = $('msg-q'); if (input) { input.focus(); try { input.setSelectionRange(caret, caret); } catch (_e) {} } }
  }
  // Control audit C5: a repaint while the search box is on screen (a typed letter, a search that landed, Recent to
  // Archive) keeps that very box, so his words, his selection and an IME composition with its candidates survive;
  // everything around it is drawn new. Returns false when there was no box to keep, and the host is written whole.
  function chainUp(node, root) {
    var chain = [node];
    while (node && node !== root) { node = node.parentNode; chain.push(node); }
    return node === root ? chain : null;
  }
  function keepAround(oldP, keep, newP, keepNew) {
    Array.prototype.slice.call(oldP.childNodes).forEach(function (n) { if (n !== keep) oldP.removeChild(n); });
    var before = true;
    Array.prototype.slice.call(newP.childNodes).forEach(function (n) {
      if (n === keepNew) { before = false; return; }
      if (before) oldP.insertBefore(n, keep); else oldP.appendChild(n);
    });
    Array.prototype.slice.call(newP.attributes || []).forEach(function (a) { if (oldP.getAttribute(a.name) !== a.value) oldP.setAttribute(a.name, a.value); });
  }
  function paintList(host, html) {
    if (!host) return false;
    var input = $('msg-q'), root = host.firstElementChild;
    if (!input || !root || typeof root.contains !== 'function' || !root.contains(input) || typeof document.createElement !== 'function') { host.innerHTML = html; return false; }
    var tpl = document.createElement('div'); tpl.innerHTML = html;
    var nextRoot = tpl.firstElementChild, nextInput = nextRoot && nextRoot.querySelector ? nextRoot.querySelector('#msg-q') : null;
    var was = chainUp(input, root), now = nextInput ? chainUp(nextInput, nextRoot) : null;
    var same = !!was && !!now && was.length === now.length && was.every(function (n, i) { return n.tagName === now[i].tagName; });
    if (!same) { host.innerHTML = html; return false; }
    for (var i = 1; i < was.length; i++) keepAround(was[i], was[i - 1], now[i], now[i - 1]);
    // Clear (or a route) changed the words while the box was not in use: the box shows them. In use, it is his.
    if (document.activeElement !== input && input.value !== S.q) input.value = S.q;
    return true;
  }

  // ── detail: one recent message ────────────────────────
  function findRecent(key) {
    var list = S.recent || [];
    for (var i = 0; i < list.length; i++) if (keyOf(list[i], i) === key) return list[i];
    return null;
  }
  function stripHtml(list, user, msgKey) {
    if (!list.length) return '';
    return '<p class="cx-strip-label">' + stripLabel(list, user) + '</p><div class="cx-strip">' + list.map(function (a) {
      var kind = attKind(a);
      if (kind === 'video' || (user && kind === 'image')) {
        var preview = W.uploadPreview && W.uploadPreview({ kind: kind === 'video' ? 'video' : 'photo', mediaId: a.id, name: a.label || (kind === 'video' ? 'Video' : 'Image') });
        if (preview) return W.mediaCard(preview);
      }
      var badge = kind === 'video' ? durLabel(a.durationMs) : sizeLabel(a.bytes || a.size);
      var inner = kind === 'image'
        ? '<img src="' + esc(mediaUrl(a, 'thumb')) + '" alt="' + esc(a.label || 'Image') + '" loading="lazy">'
        : kind === 'video'
          ? '<span class="cx-play"><svg class="icon"><use href="#i-video"/></svg></span>'
          : '<svg class="icon"><use href="#i-doc"/></svg>';
      var open = kind === 'image'
        ? 'data-msg="att" data-key="' + esc(msgKey) + '" data-att="' + esc(a.id) + '"'
        : 'data-msg="att-open" data-href="' + esc(mediaUrl(a, 'phone')) + '"';
      return '<button type="button" class="cx-thumb" ' + open + ' title="' + esc(a.label || '') + '">' + inner +
        (badge ? '<span class="cx-thumb-badge">' + esc(badge) + '</span>' : '') + '</button>';
    }).join('') + '</div>';
  }
  function turnCards(t, msgKey) {
    // 7.0.33 A2 (Anand round 2, slide 10): a small time under each message, when he asked and when COS answered. The clock
    // alone when it is the answer's day (the header has the date); the date too when the question was on an earlier one.
    // A server before 7.0.33 sends no question time: then only the answer has one.
    function saidTimes(t) {
      var asked = t.queryTimestamp != null ? toDate(t.queryTimestamp) : null, answered = t.timestamp != null ? toDate(t.timestamp) : null;
      var tag = function (d, text) { return '<time datetime="' + esc(d.toISOString()) + '">' + esc(text) + '</time>'; };
      return {
        asked: asked ? tag(asked, answered && sameDay(asked, answered) ? shortTime(asked) : timeLabel(asked)) : '',
        answered: answered ? tag(answered, shortTime(answered)) : ''
      };
    }
    var a = atts(t), when = saidTimes(t), extras = turnCards.replyExtras(t);
    // 7.0.30, Miles's pick A: who said what by side, in the COS chat's own shapes. His words on the right in the chat's
    // gold bubble with "You" under it; COS on the left beside its mark, on the page. A screen reader hears "You said"
    // and "COS said" first, since the side and the mark are visual only.
    return '<div class="cx-said you"><span class="sr-only">You said</span><div class="cx-said-bubble cx-card-body" data-hl>' + esc(String(t.query || '').trim() || '(empty query)').replace(/\n/g, '<br>') + '</div>' +
      (when.asked ? '<span class="cx-said-who"><span aria-hidden="true">You · </span>' + when.asked + '</span>' : '<span class="cx-said-who" aria-hidden="true">You</span>') + '</div>' +
      stripHtml(a.filter(isUserAtt), true, msgKey) +
      '<div class="cx-said cos"><span class="cc-avatar" aria-hidden="true"><svg class="icon"><use href="#i-mark"/></svg></span><div class="cx-said-text"><span class="sr-only">COS said</span>' +
      '<div class="cx-card-body md" data-hl>' + W.md(W.structureLensAnswer(String(t.text || '')), true) + '</div>' +
      (extras ? '<div data-reply-extras>' + extras + '</div>' : '') +
      (when.answered ? '<span class="cx-said-who cx-said-when">' + when.answered + '</span>' : '') + '</div></div>' +
      stripHtml(a.filter(function (x) { return !isUserAtt(x); }), false, msgKey);
  }
  turnCards.replyExtras = function (t) {
    return W.replyExtrasHtml ? W.replyExtrasHtml(t, { answerText: t.text, attachment: function (ref) {
      if (!ref || typeof ref.id !== 'string' || !/^m_[a-f0-9]{24}$/.test(ref.id)) return '';
      var same = atts(t).find(function (a) { return a.id === ref.id; });
      return same ? mediaUrl(same, 'phone') : '';
    } }) : '';
  };
  function copyTurnText(t) {
    var label = numOf(t) != null ? 'Msg ' + numOf(t) : 'Msg';
    return '[' + label + '] User: ' + (t.query || '') + '\n[' + label + '] COS: ' + (t.text || '');
  }
  function renderMessage(key, attId) {
    var t = findRecent(key);
    if (!t) {
      // Opened cold (reload, deep link, iOS reloading the tab): load the recent window, and
      // render() comes back here when it lands, or shows the failure with Retry.
      if (S.recentState === 'error') { pane.innerHTML = retryBox('Messages could not be loaded. Check that the Mac is awake, then try again.'); return; }
      if (S.recentState !== 'ready') { loadRecent(false); pane.innerHTML = '<div class="cx">' + W.skeletonRows(4) + '</div>'; return; }
      pane.innerHTML = '<div class="cx"><p class="cx-empty">That message is no longer in the recent window. Look for it in the Archive.</p></div>';
      return;
    }
    var n = numOf(t);
    var title = n != null ? 'Message #' + n : 'Message';
    if (attId) {
      var a = atts(t).filter(function (x) { return x.id === attId; })[0];
      if (a) {
        W.setCrumb(title + ' · ' + (a.label || 'Image'));
        pane.innerHTML = '<div class="cx"><div class="cx-detail-head"><div><h2 class="cx-detail-title">' + esc(a.label || 'Image') + '</h2>' +
          '<p class="cx-detail-meta">' + esc((a.width && a.height ? a.width + ' × ' + a.height : '') + (a.width && a.height ? ' · ' : '') + title) + '</p></div>' +
          '<div class="cx-actions"><a class="cx-btn quiet" href="' + esc(mediaUrl(a, 'phone')) + '" target="_blank" rel="noopener">Open full size</a></div></div>' +
          '<figure class="cx-figure"><img src="' + esc(mediaUrl(a, 'phone')) + '" alt="' + esc(a.label || 'Image') + '"></figure></div>';
        return;
      }
    }
    // A refresh of Recent (a web Ask landed) must not rebuild the reader under a half-written reply.
    var sig = String(t.text || '').length + ':' + atts(t).length + ':' + (cos && cos.askOn() ? 1 : 0);
    var shown = pane.querySelector('[data-reader-key]');
    if (shown && shown.getAttribute('data-reader-key') === key && shown.getAttribute('data-sig') === sig) {
      if (W.paintReplyExtras) {
        var extra = turnCards.replyExtras(t), slot = shown.querySelector('[data-reply-extras]');
        if (slot) W.paintReplyExtras(slot, extra);
        else if (extra) shown.querySelector('.cx-said-text .cx-card-body').insertAdjacentHTML('afterend', '<div data-reply-extras>' + extra + '</div>');
      }
      W.setCrumb(title); return;
    }
    W.setCrumb(title);
    var source = t.source === 'live' ? 'live' : t.source === 'archive' ? 'archive' : 'COS Glasses';
    var meta = [timeLabel(t.timestamp), source, modelOf(t), t.origin || ''].filter(Boolean).join(' · ');
    var reply = cos ? cos.replyHtml(key, t) : '';
    pane.innerHTML = '<div class="cx" data-tint="messages" data-reader-key="' + esc(key) + '" data-sig="' + esc(sig) + '"><div class="cx-detail-head"><div><h2 class="cx-detail-title">' + esc(title) + '</h2>' +
      '<p class="cx-detail-meta">' + esc(meta) + '</p></div>' +
      '<div class="cx-actions"><button type="button" class="cx-btn quiet" data-msg="copy-turn" data-key="' + esc(key) + '">Copy turn</button></div></div>' +
      turnCards(t, key) + reply + '</div>';
    pane.querySelectorAll('[data-hl]').forEach(function (el) { highlightIn(el, S.q.trim()); });
    if (reply) cos.mountReply(key);
  }

  // ── archive day and chat ──────────────────────────────
  function renderDay(date) {
    W.setCrumb(date);
    pane.innerHTML = '<div class="cx">' + W.skeletonRows(4) + '</div>';
    loadDay(date).then(function (d) {
      if (!here(['day', date])) return;
      var chats = (d && d.chats) || [];
      var q = S.q.trim();
      var msgs = chats.reduce(function (n, c) { return n + (Number(c.exchangeCount) || 0); }, 0);
      var rows = chats.map(function (c, i) {
        var ex = c.exchanges || [];
        var m = q.length >= 2 ? chatMatches(ex, q) : { count: 0, snippet: '' };
        return { c: c, i: c.id != null ? c.id : i, topic: chatTopic(ex), m: m };
      });
      var hits = rows.filter(function (r) { return r.m.count > 0; }).length;
      var filtering = q.length >= 2 && hits > 0 && S.onlyMatches;
      var shown = filtering ? rows.filter(function (r) { return r.m.count > 0; }) : rows;
      var bar = q.length >= 2
        ? '<div class="cx-controls"><span class="cx-detail-meta">“' + esc(q) + '” · ' + hits + ' of ' + chats.length + ' ' + W.plural(chats.length, 'chat', 'chats') + '</span>' +
          (hits ? '<label class="cx-check"><input type="checkbox" data-msg="only"' + (S.onlyMatches ? ' checked' : '') + '> Only matches</label>' : '') + '</div>'
        : '';
      var body = !chats.length ? '<p class="cx-empty">No conversations were archived on ' + esc(date) + '.</p>'
        : !shown.length ? '<p class="cx-empty">No chat on this day contains “' + esc(q) + '”.</p>'
        : shown.map(function (r) {
          var started = toDate(r.c.startedAt);
          var line = 'Chat ' + (Number(r.i) + 1) + (started ? ' · ' + shortTime(started) : '') + ' · ' + (r.c.exchangeCount || (r.c.exchanges || []).length) + ' messages';
          return '<button type="button" class="cx-row" data-msg="chat" data-date="' + esc(date) + '" data-index="' + esc(r.i) + '">' +
            '<span class="cx-row-glyph"><svg class="icon"><use href="#i-messages"/></svg></span><span class="cx-row-body">' +
            '<span class="cx-row-title strong">' + esc(r.topic || r.c.summary || 'Untitled chat') + '</span>' +
            '<span class="cx-meta" style="margin-top:4px">' + (r.m.count ? '<span class="cx-cap ok">' + r.m.count + ' ' + W.plural(r.m.count, 'match', 'matches') + '</span>' : '') +
              '<span class="cx-time">' + esc(line) + '</span></span>' +
            (r.m.snippet ? '<span class="cx-row-sub three">' + esc(r.m.snippet) + '</span>' : r.c.summary ? '<span class="cx-row-sub">' + esc(r.c.summary) + '</span>' : '') +
            '</span><span class="chev"></span></button>';
        }).join('');
      pane.innerHTML = '<div class="cx" data-tint="messages"><div class="cx-detail-head"><div><h2 class="cx-detail-title">' + esc(date) + '</h2>' +
        '<p class="cx-detail-meta">' + esc(chats.length + ' ' + W.plural(chats.length, 'chat', 'chats') + ' · ' + msgs + ' ' + W.plural(msgs, 'message', 'messages')) + '</p></div></div>' +
        bar + '<div class="cx-list">' + body + '</div></div>';
    }, function (err) {
      if (!here(['day', date])) return;
      pane.innerHTML = err && err.status === 404 ? '<div class="cx"><div class="cx-notice warn">That day is no longer in the archive.</div></div>'
        : retryBox(err && err.message ? err.message : 'The day could not be read.');
    });
  }
  var find = { q: '', hits: [], at: 0 };
  function renderChat(date, index) {
    W.setCrumb(date + ' · chat ' + (Number(index) + 1));
    pane.innerHTML = '<div class="cx">' + W.skeletonRows(4) + '</div>';
    api('/api/archive/' + encodeURIComponent(date) + '/chats/' + encodeURIComponent(index) + '/messages').then(function (d) {
      if (!here(['day', date, String(index)])) return;
      var msgs = (d && d.messages) || [];
      find.q = S.q.trim();
      pane.innerHTML = '<div class="cx" data-tint="messages">' +
        // Control audit C4: Enter and Shift+Enter in the field step through the matches; the settled result is heard once
        // from the status beside the count, which itself stays quiet while he types.
        '<div class="cx-find"><input class="field" type="search" id="msg-find" placeholder="Find in this chat" value="' + esc(find.q) + '" autocomplete="off" enterkeyhint="search" aria-label="Find in this chat" aria-describedby="msg-find-count" aria-keyshortcuts="Enter Shift+Enter">' +
        '<span class="cx-find-count" id="msg-find-count"></span><span class="sr-only" id="msg-find-said" role="status" aria-live="polite" aria-atomic="true"></span>' +
        '<button type="button" data-msg="find-prev" aria-label="Previous match" aria-keyshortcuts="Shift+Enter"><svg class="icon"><use href="#i-back"/></svg></button>' +
        '<button type="button" data-msg="find-next" aria-label="Next match" aria-keyshortcuts="Enter"><svg class="icon"><use href="#i-chev"/></svg></button></div>' +
        '<div class="cx-detail-head"><div><h2 class="cx-detail-title">Chat ' + (Number(index) + 1) + '</h2>' +
        '<p class="cx-detail-meta">' + esc(date + ' · ' + msgs.length + ' ' + W.plural(msgs.length, 'message', 'messages')) + '</p></div></div>' +
        (msgs.length ? msgs.map(function (t, i) {
          var n = numOf(t);
          return '<section class="cx-turn" data-turn="' + i + '"><div class="cx-meta" style="margin:0 2px 8px"><span class="cx-num">' + (n != null ? 'Message #' + esc(n) : 'Message') + '</span>' +
            '<span class="cx-time">' + esc(timeLabel(t.timestamp)) + '</span><span class="cx-cap ok hidden" data-match-tag>match</span>' +
            '<button type="button" class="link-btn" style="min-height:0;font-size:13px;margin-left:auto" data-msg="copy-chat-turn" data-i="' + i + '">Copy turn</button></div>' +
            turnCards(t, 'chat-' + i) + '</section>';
        }).join('') : '<p class="cx-empty">That chat holds no messages.</p>') + '</div>';
      pane._chat = msgs;
      find.at = 0;
      applyFind(true);
      if (find.q.length >= 2) findSay(findLine(), FIND_SETTLE_MS);
    }, function (err) {
      if (!here(['day', date, String(index)])) return;
      pane.innerHTML = err && err.status === 404 ? '<div class="cx"><p class="cx-empty">That chat is no longer in the archive.</p></div>'
        : retryBox(err && err.message ? err.message : 'The chat could not be read.');
    });
  }
  function applyFind(scroll) {
    var q = find.q.toLowerCase();
    var turns = Array.prototype.slice.call(pane.querySelectorAll('.cx-turn'));
    find.hits = [];
    turns.forEach(function (el, i) {
      var t = (pane._chat || [])[i] || {};
      var hit = q.length >= 2 && (String(t.query || '').toLowerCase().indexOf(q) >= 0 || String(t.text || '').toLowerCase().indexOf(q) >= 0);
      el.classList.toggle('match', hit);
      var tag = el.querySelector('[data-match-tag]'); if (tag) tag.classList.toggle('hidden', !hit);
      if (hit) find.hits.push(el);
    });
    find.at = find.hits.length ? Math.min(Math.max(find.at, 0), find.hits.length - 1) : 0;
    var count = $('msg-find-count');
    if (count) count.textContent = q.length < 2 ? '' : find.hits.length ? (find.at + 1) + ' of ' + find.hits.length : 'no matches';
    // No match to move to: the arrows say so (aria-disabled, so a focused one keeps focus) and a press says why.
    Array.prototype.forEach.call(pane.querySelectorAll('[data-msg="find-prev"], [data-msg="find-next"]'), function (b) {
      b.setAttribute('aria-disabled', find.hits.length ? 'false' : 'true');
    });
    if (scroll && find.hits.length) find.hits[find.at].scrollIntoView({ block: 'center' });
  }
  // What the status says once the result settles: the match he is on, or that there is none.
  var FIND_SETTLE_MS = 600;
  function findLine() {
    if (find.q.length < 2) return '';
    return find.hits.length ? 'Match ' + (find.at + 1) + ' of ' + find.hits.length : 'No matches for “' + find.q + '”';
  }
  /** Say it after `wait` ms of quiet (typing), or at once (a step). The same line said again is still heard. */
  function findSay(text, wait) {
    clearTimeout(find.sayT);
    var go = function () {
      var el = $('msg-find-said'); if (!el) return;
      // A trailing no-break space makes a repeat ("Match 1 of 1" twice) a change the region reports.
      el.textContent = el.textContent === text ? text + ' ' : text;
    };
    if (wait) find.sayT = setTimeout(go, wait); else go();
  }
  /** One step through the matches (Enter, Shift+Enter, or an arrow). With none, it says so instead of nothing. */
  function stepFind(dir) {
    if (!find.hits.length) { findSay(find.q.length < 2 ? 'Type at least two letters to find.' : 'No matches for “' + find.q + '”', 0); return; }
    find.at = (find.at + dir + find.hits.length) % find.hits.length;
    applyFind(true);
    findSay(findLine(), 0);
  }
  function findTyped(value) {
    find.q = String(value || '').trim(); find.at = 0;
    applyFind(true);
    findSay(findLine(), FIND_SETTLE_MS);
  }

  // ── render and route ──────────────────────────────────
  var current = [];
  // Whether Messages is still showing these arguments: a late answer never paints over
  // another pane, or over a different message, day or chat.
  function here(args) {
    var r = W.parseRoute();
    return r.pane === 'messages' && r.args.join('/') === (args || []).join('/');
  }
  function retryBox(text) {
    return '<div class="cx"><div class="cx-notice warn"><span>' + esc(text) + '</span></div><button type="button" class="cx-btn quiet" data-msg="retry">Try again</button></div>';
  }
  function render() {
    var a = current;
    if (W.parseRoute().pane !== 'messages') return;
    if (!a.length || a[0] === 'all' || a[0] === 'archive' || a[0] === 'cos') return renderList();
    if (a[0] === 'm') return renderMessage(a[1], a[2] === 'a' ? a[3] : null);
  }
  function load(args) {
    current = args || [];
    if (current[0] === 'cos') {
      // The chat route before /api/health has answered: ask once, then come back. Drop it off sends the list.
      if (!cos || (!cos.known() && !cosOn())) {
        pane.innerHTML = '<div class="cx">' + W.skeletonRows(4) + '</div>';
        if (cos) cos.ensureCaps().then(function () { if (here(['cos'])) load(['cos']); });
        return;
      }
      if (!cosOn()) return W.go('messages');
      S.view = 'recent';
      loadRecent(!!S.recent && Date.now() - (S.recentAt || 0) > 60000);
      renderList();
      cos.refreshSummary();
      return;
    }
    if (cos && !cos.known()) cos.ensureCaps();
    if (cosOn()) cos.refreshSummary();
    if (!current.length || current[0] === 'all' || current[0] === 'archive') {
      S.view = current[0] === 'archive' || current[1] === 'archive' ? 'archive' : 'recent';
      // Older than a minute: refetch quietly, with the rows still on screen (the rail's "Last
      // from the glasses" line refreshes too, and the two must not disagree).
      loadRecent(!!S.recent && Date.now() - (S.recentAt || 0) > 60000);
      if (S.view === 'archive') loadDays(false);
      renderList();
    } else if (current[0] === 'm') renderMessage(current[1], current[2] === 'a' ? current[3] : null);
    else if (current[0] === 'day' && current.length === 2) renderDay(current[1]);
    else if (current[0] === 'day' && current.length >= 3) renderChat(current[1], current[2]);
    else renderList();
  }

  function goToList(view) {
    var args = current[0] === 'all' ? ['all'] : [];
    if (view === 'archive') args.push('archive');
    W.go('messages', args);
  }
  function refreshList() {
    if (cosOn()) cos.refreshSummary();
    S.recentState = 'idle'; loadRecent(true);
    if (S.view === 'archive') { S.daysState = 'idle'; loadDays(true); }
  }
  pane.addEventListener('click', function (e) {
    var c = cos && e.target.closest('[data-cos]');
    if (c && !c.disabled) { cos.onClick(c); return; }
    var t = e.target.closest('[data-msg]');
    if (!t || t.tagName === 'INPUT') return;
    var act = t.getAttribute('data-msg');
    if (act === 'view') return goToList(t.getAttribute('data-view'));
    if (act === 'cos') return W.go('messages', ['cos']);
    if (act === 'refresh') return refreshList();
    // The Clear button goes with the words: the search box takes focus, so it is not lost to the page.
    if (act === 'clear') { S.q = ''; S.archiveRan = ''; S.archiveHits = null; renderList(); var box = $('msg-q'); if (box) box.focus(); return; }
    if (act === 'open') return W.go('messages', ['m', t.getAttribute('data-key')]);
    if (act === 'day') return W.go('messages', ['day', t.getAttribute('data-date')]);
    if (act === 'chat') return W.go('messages', ['day', t.getAttribute('data-date'), t.getAttribute('data-index')]);
    if (act === 'att') return W.go('messages', ['m', t.getAttribute('data-key'), 'a', t.getAttribute('data-att')]);
    if (act === 'att-open') { window.open(t.getAttribute('data-href'), '_blank', 'noopener'); return; }
    if (act === 'retry') { if (S.recentState === 'error') { S.recentState = 'idle'; S.recent = null; } return load(current); }
    if (act === 'handoff') {
      var list = (S.recent || []).slice().reverse();
      var nd = new Date(), day = S.recentDate || (nd.getFullYear() + '-' + String(nd.getMonth() + 1).padStart(2, '0') + '-' + String(nd.getDate()).padStart(2, '0'));
      var lines = ['COS Glasses handoff · ' + day + ' · last ' + list.length + ' turns', 'Continue from this context. Global msg numbers refer to glasses history.', ''];
      list.forEach(function (turn) { lines.push(copyTurnText(turn)); lines.push(''); });
      W.copyText(lines.join('\n')).then(function () { W.toast('Copied'); }, function (err) { W.toast(err.message); });
      return;
    }
    if (act === 'copy-turn') { var turn = findRecent(t.getAttribute('data-key')); if (turn) W.copyText(copyTurnText(turn)).then(function () { W.toast('Copied'); }, function (err) { W.toast(err.message); }); return; }
    if (act === 'copy-chat-turn') { var ct = (pane._chat || [])[Number(t.getAttribute('data-i'))]; if (ct) W.copyText(copyTurnText(ct)).then(function () { W.toast('Copied'); }, function (err) { W.toast(err.message); }); return; }
    if (act === 'find-next' || act === 'find-prev') stepFind(act === 'find-next' ? 1 : -1);
  });
  pane.addEventListener('change', function (e) {
    if (cos) cos.onChange(e);
    if (e.target.matches('[data-msg="only"]')) { S.onlyMatches = e.target.checked; renderDay(current[1]); }
  });
  pane.addEventListener('keydown', function (e) {
    var id = e.target && e.target.id;
    if (e.key === 'Enter' && (id === 'msg-q' || id === 'msg-find')) {
      // The Enter that picks an IME candidate is the composition's, never a search or a step (Safari sends it after
      // compositionend, with keyCode 229).
      if (e.isComposing || e.keyCode === 229) { e.preventDefault(); return; }
      // Control audit C4: Enter is the next match, Shift+Enter the one before, only in this chat's Find.
      if (id === 'msg-find') { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); return; }
    }
    if (cos) cos.onKey(e);
  });
  // Control audit C5: letters typed during a composition wait for its end; then the list and Find catch up once.
  pane.addEventListener('compositionend', function (e) {
    if (!e.target) return;
    if (e.target.id === 'msg-q') { S.q = e.target.value; clearTimeout(pane._t); pane._t = setTimeout(renderList, 120); }
    else if (e.target.id === 'msg-find') findTyped(e.target.value);
  });
  // 6.99.12: paste a photo or file into a composer, or drop files on it.
  pane.addEventListener('paste', function (e) { if (cos) cos.onPaste(e); });
  ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(function (type) { pane.addEventListener(type, function (e) { if (cos) cos.onDrag(e); }); });
  pane.addEventListener('input', function (e) {
    if (cos) cos.onInput(e);
    if (e.target.id === 'msg-q') {
      S.q = e.target.value;
      clearTimeout(pane._t);
      if (e.isComposing) return;
      pane._t = setTimeout(renderList, 120);
    } else if (e.target.id === 'msg-find') {
      if (e.isComposing) return;
      findTyped(e.target.value);
    }
  });
  pane.addEventListener('submit', function (e) {
    if (cos && cos.onSubmit(e)) return;
    if (!e.target.matches('[data-msg-form="search"]')) return;
    e.preventDefault();
    S.q = ($('msg-q') || {}).value || S.q;
    if (S.q.trim().length >= 2) {
      if (S.view !== 'archive') goToList('archive');
      runArchiveSearch();
    }
  });

  if (cos) {
    // Drop it or Ask turned on or off (a health read): Messages redraws as it now should.
    cos.setOnChange(function () { if (W.parseRoute().pane === 'messages') load(current); });
    // A web Ask landed: its turn is now in Recent.
    cos.setOnAnswered(function () { loadRecent(true); });
  }

  W.registerPane('messages', {
    load: load,
    // Keeps the rows on screen while the new window loads (emptying it moved the page).
    refresh: refreshList,
    // Back unwinds one step: a chat goes to its day, a day to the archive list, an image to its message.
    up: function (args) {
      if (args[0] === 'day' && args.length >= 3) return ['day', args[1]];
      if (args[0] === 'day') return ['archive'];
      if (args[0] === 'm' && args[2] === 'a') return ['m', args[1]];
      return null;
    }
  });
})();
