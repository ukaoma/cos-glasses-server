/* COS Control Web: the shell around the panes, mirroring Control's Activity window.
   - The rail's story line under each pane name (TodayHome.story, Models.swift 14738-14800).
   - The navigation bar off Today: Home, Back, "COS Control > Section > Detail", Settings.
   - The server line at the foot of the rail: "Server connected" or "Server not reachable".
   Stories read the same server routes Control's helper reads. They load with the shell, then
   every five minutes while the page is visible, and again when it comes back into view. */
(function () {
  'use strict';
  var W = window.COSWeb;
  var $ = W.$, esc = W.esc, api = W.api;

  // ── stories ───────────────────────────────────────────
  var FALLBACK = {
    today: 'Reading',
    messages: 'Questions and answers from your glasses',
    speakers: 'Voices from your meetings',
    meetings: 'Saved meetings by day',
    memories: 'What your COS can recall',
    threads: 'Work that develops over time',
    sessions: 'Claude, Codex and Cursor on this Mac',
    work: 'Your tasks and meeting follow-ups',
    dictation: 'Dictate anywhere on this Mac'
  };

  function setStory(name, text, hot) {
    document.querySelectorAll('[data-story="' + name + '"]').forEach(function (el) {
      el.textContent = text;
      el.classList.toggle('hot', !!hot);
    });
    document.querySelectorAll('.rail-btn[data-pane="' + name + '"]').forEach(function (b) {
      b.classList.toggle('hot', !!hot);
      b.title = (W.titles[name] || name) + ', ' + text;
    });
  }

  function sameDay(a, b) { return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate(); }
  function clock(d) { return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
  function monthDay(d) { return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }); }
  function toDate(v) {
    if (v == null || v === '') return null;
    var n = typeof v === 'number' ? v : (/^\d+$/.test(String(v)) ? Number(v) : NaN);
    var d = !isNaN(n) ? new Date(n > 1e10 ? n : n * 1000) : new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  function clip(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n - 1).trimEnd() + '…' : s; }
  function plural(n, one, many) { return n === 1 ? one : many; }
  // Quiet hours (Control 0.5.361): after 6 PM and on weekends, what needs you can wait until tomorrow.
  function quietNow(now) { var d = now.getDay(); return d === 0 || d === 6 || now.getHours() >= 18; }
  function soft(p) { return p.then(function (d) { return d; }, function () { return null; }); }

  // A meeting the Speakers pane would list as needing names (Control: Meetings to review).
  function needsNames(m) {
    var r = m && (m.voiceReview || m.review);
    return !!(r && Number(r.unattributedVoices) > 0 && !r.humanTouched);
  }
  function meetingDate(m) {
    var d = toDate(m && (m.date && m.time ? m.date + ' ' + m.time : m.date));
    return d;
  }

  var storyTimer = null;
  var storiesAt = 0;
  // The stories share the browser's 6 connections to the Mac with the pane in use, and four of their reads take 8 to
  // 11 s on a busy Mac. They go through this lane, STORY_LANE at a time, so the pane always has connections free.
  // Measured 2026-11-04 at 1440 px: with all 14 sent at once, a meeting opened 4 s after sign-in waited 10 to 14 s for
  // its first read, and /api/health took 6.2 s. The unfolded Duo (about 1000 px) loads the stories the same way.
  var STORY_LANE = 2, storyActive = 0, storyQueue = [];
  function nextStory() { while (storyActive < STORY_LANE && storyQueue.length) storyQueue.shift()(); }
  function storyApi(path, opts) {
    return new Promise(function (resolve, reject) {
      storyQueue.push(function () {
        storyActive++;
        api(path, opts).then(resolve, reject).then(function () { storyActive--; nextStory(); });
      });
      nextStory();
    });
  }
  // About 16 reads: never two runs at once, never more than one a minute, two at a time through storyApi, and never
  // ahead of the pane the person just opened (Safari keeps 6 connections to the Mac over HTTP/1.1).
  // Below 600 px wide (the folded Duo) the rail is hidden and the stories show only inside the section menu, so they
  // load when the menu opens rather than costing the pane its connections on every visit. This is the WIDTH test on
  // purpose, not W.isPhone: from 7.0.2 a short touch screen at any width counts as a phone (the unfolded Duo, 951x539),
  // and it still has the rail, its story lines and hot dots.
  function railHidden() { return !window.matchMedia('(min-width: 600px)').matches; }
  function loadStories(force) {
    if (!force && railHidden()) return;
    if (Date.now() - storiesAt < 60000) return;
    storiesAt = Date.now();
    var now = new Date();
    var quiet = quietNow(now);

    // Sessions and Today share the sessions list and Work's your move.
    Promise.all([
      soft(W.sessionList ? W.sessionList(30000) : storyApi('/api/agent-sessions?limit=80&sort=updated')),
      soft(storyApi('/api/work-board/your-move')),
      soft(storyApi('/api/meetings/live-chunks'))
    ]).then(function (res) {
      var rows = (res[0] && res[0].sessions) || [];
      var moves = (res[1] && res[1].items) || [];
      var live = (res[2] && res[2].sessions) || [];
      // Control's rule (Models.swift isWorking / isWaiting) through the Sessions pane's own state:
      // working is running; waiting is waiting or failed; warm-up sessions never count.
      var real = rows.filter(function (s) { return !(W.isKeepWarm && W.isKeepWarm(s)); });
      var stateOf = W.sessionState || function (s) { return s.running_active || s.agent_state === 'running' ? 'running' : s.agent_state === 'waiting' ? 'waiting' : 'recent'; };
      var working = real.filter(function (s) { return stateOf(s) === 'running'; }).length;
      var waiting = real.filter(function (s) { var st = stateOf(s); return st === 'waiting' || st === 'error'; }).length;
      if (res[0]) {
        if (!waiting && !working) setStory('sessions', 'No agents running', false);
        else setStory('sessions', [waiting ? waiting + ' waiting on you' : '', working ? working + ' working' : ''].filter(Boolean).join(', '), waiting > 0);
      } else setStory('sessions', FALLBACK.sessions, false);

      var needs = waiting + moves.length;
      var folded = quiet ? needs : 0;
      // A fresh file is not proof of a recording: a meeting saved a minute ago still has one.
      // Ask each recent session the way Today does (live-chunks read: not ended, active lately).
      var recent = live.filter(function (s) { return Date.now() - (s.mtimeMs || 0) < 5 * 60000; }).slice(0, 3);
      Promise.all(recent.map(function (f) {
        return soft(storyApi('/api/meetings/live-chunks?sessionId=' + encodeURIComponent(f.sessionId) + '&since=1000000')).then(function (r) {
          var read = r && r.read;
          return !!(read && !read.ended && Date.now() - Number(read.lastActivityAt || 0) < 5 * 60000);
        });
      })).then(function (flags) {
        var recordings = flags.filter(Boolean).length;
        var waitNow = needs - folded;
        var needText = waitNow > 0 ? (waitNow === 1 ? '1 needs you' : waitNow + ' need you')
          : folded > 0 ? folded + ' can wait until tomorrow'
          : (res[0] || res[1]) ? 'Nothing needs you' : "Couldn't read your Mac";
        // Today, once loaded, counts every source it lists (sessions, Work, voices, memories): the rail says its line.
        var todayLine = W.today && W.today.railLine ? W.today.railLine() : null;
        if (recordings > 0) setStory('today', [recordings + ' recording', todayLine ? todayLine.text : waitNow > 0 ? needText : ''].filter(Boolean).join(', '), true);
        else if (todayLine) setStory('today', todayLine.text, todayLine.hot);
        else setStory('today', [needText, working ? working + ' running' : ''].filter(Boolean).join(', '), waitNow > 0);
      });

      // Work: your move (minus the sessions already counted as waiting), and the older-to-sort count.
      Promise.all([soft(storyApi('/api/work-intake')), soft(storyApi('/api/work-board'))]).then(function (w) {
        var items = (w[0] && (w[0].items || w[0].suggestions)) || [];
        // The local day, as Work's Sort uses (toISOString is UTC: after 6 PM Central it is tomorrow).
        var today = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
        var olderIntake = items.filter(function (it) {
          var st = it.status || it.state;
          if (st && ['suggested', 'review', 'ask'].indexOf(st) < 0) return false;
          var day = String((it.meeting && (it.meeting.filename || it.meeting.date)) || it.meetingFile || it.date || '').match(/\d{4}-\d{2}-\d{2}/);
          return !day || day[0] !== today;
        }).length;
        var tasks = (w[1] && (w[1].tasks || w[1].cards)) || [];
        var mentioned = tasks.filter(function (t) {
          if (t.workStage !== 'mentioned' || t.checked) return false;
          var ref = (t.meetingRefs && t.meetingRefs[0]) || (t.meetings && t.meetings[0]) || null;
          var day = String((ref && (ref.filename || ref.date)) || '').match(/\d{4}-\d{2}-\d{2}/);
          return !day || day[0] !== today;
        }).length;
        var older = w[0] || w[1] ? olderIntake + mentioned : null;
        var needsWork = moves.length;
        var foldedWork = quiet ? needsWork : 0;
        var needsNow = Math.max(0, needsWork - foldedWork);
        var bits = [];
        if (needsNow > 0) bits.push(needsNow === 1 ? '1 needs you' : needsNow + ' need you');
        if (foldedWork > 0) bits.push(foldedWork + ' can wait');
        if (older) bits.push(older + ' older to sort');
        if (bits.length) setStory('work', bits.join(', '), needsNow > 0);
        else setStory('work', older == null || !res[1] ? FALLBACK.work : 'Nothing to sort', false);
      });
    });

    // Messages: the morning brief that reached the glasses today, else the last message today.
    Promise.all([soft(storyApi('/api/morning-brief')), soft(storyApi('/api/sessions/today/all-messages?limit=5'))]).then(function (res) {
      var runs = (res[0] && res[0].runs) || [];
      var brief = runs.filter(function (r) { return r.status === 'completed'; })
        .map(function (r) { return toDate(r.firedAt); }).filter(Boolean)
        .sort(function (a, b) { return b - a; })[0];
      if (brief && sameDay(brief, now)) return setStory('messages', 'Morning brief reached the glasses at ' + clock(brief), false);
      var msgs = (res[1] && res[1].messages) || [];
      var last = msgs.map(function (m) { return toDate(m.timestamp); }).filter(Boolean).sort(function (a, b) { return b - a; })[0];
      if (last && sameDay(last, now)) return setStory('messages', 'Last from the glasses at ' + clock(last), false);
      setStory('messages', FALLBACK.messages, false);
    });

    // Speakers (TodayHome.things): each held voice counts one; today's meetings count their
    // unnamed voices (up to three meetings); every other meeting with unnamed voices counts one.
    Promise.all([soft(storyApi('/api/voice/held-groups')), soft(storyApi('/api/meetings?limit=30'))]).then(function (res) {
      if (!res[0] && !res[1]) return setStory('speakers', FALLBACK.speakers, false);
      var groups = (res[0] && res[0].groups) || [];
      var meetings = ((res[1] && res[1].meetings) || []).filter(function (m) { return m.sessionId && needsNames(m); });
      var n = groups.length, todayRows = 0;
      meetings.forEach(function (m) {
        var d = meetingDate(m);
        if (todayRows < 3 && d && sameDay(d, now)) { todayRows += 1; n += Math.max(1, Number((m.voiceReview || m.review).unattributedVoices) || 1); }
        else n += 1;
      });
      setStory('speakers', n > 0 ? (n === 1 ? '1 voice to name' : n + ' voices to name') : 'Every voice has a name', n > 0);
    });

    // Meetings: reviews ready, then the next calendar event (it counts until an hour past its start).
    Promise.all([soft(storyApi('/api/work-reviews')), soft(storyApi('/api/welcome-context'))]).then(function (res) {
      var reviews = (res[0] && (res[0].reviews || res[0].items)) || [];
      var ready = reviews.filter(function (r) { return r.status === 'ready'; }).length;
      var ev = res[1] && res[1].nextEvent;
      var start = ev && toDate(ev.time || ev.start || ev.startDate);
      var bits = [];
      if (ready > 0) bits.push(ready + ' ready to review');
      if (start && Date.now() - start.getTime() < 3600000) bits.push((bits.length ? 'next at ' : 'Next at ') + clock(start));
      setStory('meetings', bits.length ? bits.join(', ') : FALLBACK.meetings, false);
    });

    // Threads: "N active, newest <name>". Newest is the unresolved thread seen most recently.
    Promise.all([soft(storyApi('/api/context/status')), soft(storyApi('/api/threads?limit=50'))]).then(function (res) {
      var t = res[0] && res[0].threads;
      var active = t && t.available ? Number(t.active) || 0 : 0;
      if (!active) return setStory('threads', FALLBACK.threads, false);
      var list = ((res[1] && res[1].threads) || []).filter(function (x) { return !x.is_resolved; });
      list.sort(function (a, b) { return String(b.last_seen || b.created_at || '').localeCompare(String(a.last_seen || a.created_at || '')); });
      setStory('threads', active + ' active' + (list[0] && list[0].name ? ', newest ' + clip(list[0].name, 40) : ''), false);
    });

    // Memories (TodayHome.memoriesStory): n is the needs-review count (capped, from the bridge's
    // status, which runs the same CLI Control's helper runs, judged by memory-review.js); total is
    // every item that needs review by the same predicate, never the To review list's length (that
    // list also holds suggestions and proposals with no decision waiting). "Next n of total" when
    // more need review than are shown, else "n to review".
    soft(storyApi('/api/web-bridge/memories', { method: 'POST', body: { id: 'rail-status', op: 'status', args: {} } })).then(function (r) {
      var d = r && r.details ? r.details : {};
      // Memories C (the build after 7.0.43, F1 and S1): a server with needsYou gives the one number the rail, Today and
      // the Memories page all show (meetings to rate, decisions, the quarantine batch). A null total means a part could
      // not be read, so the rail shows no number at all, never one guessed from the older fields. A server without
      // needsYou keeps the older line below.
      var ny = d.needsYou && typeof d.needsYou === 'object' && !Array.isArray(d.needsYou) ? d.needsYou : null;
      if (ny) {
        var t = typeof ny.total === 'number' && ny.total >= 0 && Math.floor(ny.total) === ny.total ? ny.total : null;
        if (t === null) return setStory('memories', FALLBACK.memories, false);
        return setStory('memories', t === 0 ? 'Nothing needs you' : t === 1 ? '1 needs you' : t + ' need you', t > 0);
      }
      var n = d.learningToReview;
      if (typeof n !== 'number') return setStory('memories', FALLBACK.memories, false);
      if (n <= 0) return setStory('memories', 'Nothing to review', false);
      var total = typeof d.learningToReviewTotal === 'number' ? d.learningToReviewTotal : null;
      setStory('memories', total != null && total > n ? 'Next ' + n + ' of ' + total : n + ' to review', true);
    });
    // Dictation lives on the Mac (its history and suggestions are local files).
    setStory('dictation', FALLBACK.dictation, false);
  }

  // ── server line ───────────────────────────────────────
  function setServer(ok) {
    document.querySelectorAll('[data-host-dot]').forEach(function (d) { d.classList.toggle('ok', ok); d.classList.toggle('bad', !ok); });
    document.querySelectorAll('[data-server-text]').forEach(function (t) { t.textContent = ok ? 'Server connected' : 'Server not reachable'; });
    document.querySelectorAll('[data-server-line]').forEach(function (l) { l.classList.toggle('down', !ok); });
  }
  function checkServer() {
    return api('/api/health').then(function (h) {
      setServer(!!h && h.status !== 'down');
      // 6.99.10: the same read tells the pinned COS chat whether Drop it is on, and refreshes the Messages badge.
      if (W.cosChat) W.cosChat.fromHealth(h);
    }, function () { setServer(false); });
  }

  // ── navigation bar (Home, Back, breadcrumb, Settings) ──
  function paintNavbar(r) {
    var bar = $('navbar');
    if (!bar) return;
    var onToday = r.pane === 'today';
    bar.classList.toggle('hidden', onToday);
    document.body.classList.toggle('has-navbar', !onToday);
    var crumbs = $('crumbs');
    var detail = W.crumb();
    // 7.0.33 A11: the way you came, the phone's trail (app.js trailNow), not where the page lives. Each step goes back
    // that many steps; this page last. With no path (a menu pick, a deep link), this page's name alone.
    var now = W.trailNow ? W.trailNow(r) : { steps: [], here: detail || W.titles[r.pane] || '' };
    // Anand slide 15: with no way you came and no detail, the bar would only name the page its header already names, so
    // it names nothing; with no Back and no actions either it is not drawn (control.css .nav-name-only).
    var nameOnly = !(now.steps && now.steps.length) && !detail;
    // The fourth review: a route whose bar will carry actions keeps the bar from the first paint (app.js navActsDue).
    var due = !!(W.navActsDue && W.navActsDue(r));
    bar.classList.toggle('nav-name-only', nameOnly && !due);
    document.body.classList.toggle('nav-name-only', nameOnly && !due);
    // Round four: a bar kept for actions is drawn at the height it will have once they draw (panes/cos-chat.css).
    bar.classList.toggle('nav-acts-due', due);
    document.body.classList.toggle('nav-acts-due', due);
    var sessionList = r.pane === 'sessions' && (!r.args.length || (r.args[0] === 't' && r.args[1] === 'sessions'));
    crumbs.innerHTML = nameOnly && !sessionList ? '' : (now.steps || []).map(function (s) {
      return '<li class="crumb dim"><a href="' + esc(s.hash) + '" data-trail-back="' + s.back + '">' + esc(s.label) + '</a></li>';
    }).join('') + '<li class="crumb current' + (detail ? ' detail' : '') + '" aria-current="page">' + esc(now.here) + '</li>';
    $('nav-back').disabled = onToday;
    // Below 600 px the section name gets the detail too. On a reader that label is hidden (the section button gives way
    // to Back, which names where it goes), so this shows only on a list that has a detail.
    var label = $('section-name');
    if (label && detail && railHidden()) label.textContent = detail;
  }

  document.addEventListener('click', function (e) {
    if (e.target.closest('#section-btn')) loadStories(true);
    var t = e.target.closest('#nav-back');
    if (!t) return;
    W.goBack();
  });
  document.addEventListener('keydown', function (e) {
    if (!(e.metaKey || e.ctrlKey) || e.altKey) return;
    var tag = (e.target && e.target.tagName) || '';
    if (/^(INPUT|TEXTAREA|SELECT)$/.test(tag)) return;
    // 7.0.94 (audit S1): while a layer is on screen (Start a session, Ask, Sections, Usage Dates, Today's sheet, the
    // image viewer) it owns the keyboard. Its Cancel or Start button having focus is not a reason to change the route.
    if (W.modalLayer && W.modalLayer()) return;
    if (e.target && e.target.closest && e.target.closest('dialog[open],[aria-modal="true"]')) return;
    // ⌘0 Today, ⌘1 to ⌘8 the panes in rail order, ⌘← Back, ⌘⇧H Home (Control's shortcuts).
    var order = ['messages', 'speakers', 'meetings', 'memories', 'threads', 'sessions', 'work', 'dictation'];
    if (e.key === '0') { e.preventDefault(); W.go('today'); }
    else if (/^[1-8]$/.test(e.key)) { e.preventDefault(); W.go(order[Number(e.key) - 1]); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); W.goBack(); }
    else if (e.shiftKey && (e.key === 'h' || e.key === 'H')) { e.preventDefault(); W.go('today'); }
  });

  W.onRoute(paintNavbar);
  // 6.99.30: the server line moves the moment a request fails to reach the Mac or reaches it again (app.js noteServer),
  // not on the five-minute check. Back up, the health read confirms it and refreshes what rides on it.
  if (W.onServer) W.onServer(function (up) { setServer(up); if (up) checkServer(); });
  W.onShell(function () {
    Object.keys(FALLBACK).forEach(function (k) { setStory(k, FALLBACK[k], false); });
    setTimeout(function () { loadStories(); checkServer(); }, 2500);
    clearInterval(storyTimer);
    storyTimer = setInterval(function () { if (!document.hidden) { loadStories(); checkServer(); } }, 5 * 60000);
  });
  document.addEventListener('visibilitychange', function () { if (!document.hidden && document.querySelector('#app-shell:not(.hidden)')) { loadStories(); checkServer(); } });
  W.refreshStories = loadStories;
  W.setStory = setStory;
})();
