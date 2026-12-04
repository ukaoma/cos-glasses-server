/* Compare subscription plans in Sessions > Usage. The Usage and Sessions views share the
   server's plan snapshot. Opening the Sessions list reads the cache-only route first; while the list is on screen and
   its reading is older than the server's 10-minute floor, it asks the plain route (7.0.110 item 10). */
(function () {
  'use strict';
  var W = window.COSWeb;
  // QA review: the Refresh instruction in this device's words (app.js refreshHintWords: "Pull down to ..." where the page is pulled).
  function rw(rest, mid) { if (W.refreshHintWords) return W.refreshHintWords(rest, mid); var o = 'Refresh' + (rest ? ' ' + rest : ''); return mid ? 'r' + o.slice(1) : o; }
  // Round two: a Refresh instruction saved into state (an error kept until the next read) is stored as a marker and put
  // in this device's words when drawn (rwNow), so a fold or unfold after the error shows the new device's words.
  function rwLater(rest, mid) { return '\u0001' + (mid ? '1' : '0') + (rest || '') + '\u0001'; }
  function rwNow(text) { return String(text || '').replace(/\u0001([01])([^\u0001]*)\u0001/g, function (_m, mid, rest) { return rw(rest, mid === '1'); }); }
  var esc = W.esc, api = W.api;
  var KEY = 'cos.usage.planOpen';
  var COMPANION_KEY = 'cos.usage.showInSessions';
  var S = { pane: null, loading: false, error: '', open: enabled(KEY), el: null };

  function enabled(key) {
    try { return localStorage.getItem(key) !== '0'; } catch (err) { return true; }
  }
  function save(key, on) {
    try { localStorage.setItem(key, on ? '1' : '0'); } catch (err) { /* in-memory choice still applies */ }
  }
  var companionOn = enabled(COMPANION_KEY), passive = null, passiveAt = 0, pendingPassive = false;
  var selected = null, expiryTimer;
  // Matches USAGE_STALE_MS in the usage monitor.
  var FRESH_MS = 25 * 60000;
  // 7.0.110 item 10 (Miles 2026-11-29, "so that we always see the bar"): the Sessions line keeps itself current. The
  // server's own floors (usage.ts): the plain route re-reads a reading over USAGE_CACHE_MS (10 min) old, refresh=1 one over
  // USAGE_FRESH_MS (2 min); a failed read holds that provider 10 minutes and three in a row pause it an hour. So the line
  // asks the plain route at most once every 10 minutes (counting the Usage view's own reads), and Read now at most once
  // every 2.
  var AUTO_MS = 10 * 60000, REFRESH_MS = 2 * 60000;
  var askedAt = 0, refreshedAt = 0, kept = null, lineEl = null, readNowEl = null, watching = false;
  // 7.0.112 (Codex re-review): the read in flight is the line's own background one (inflightBg); an explicit read asked
  // meanwhile (opening Usage, Refresh) waits for it and then goes, never dropped (queued: refresh wins, and its callers).
  var inflightBg = false, queued = null;
  function scheduleExpiry() {
    if (!window.setTimeout) return;
    window.clearTimeout(expiryTimer);
    var now = Date.now(), next = Infinity;
    [S.pane, passive].forEach(function (pane) {
      if (!pane) return;
      pane.lines.forEach(function (l) {
        [l.state === 'fresh' ? Date.parse(l.readAt) + FRESH_MS + 1 : NaN, Date.parse(l.until), Date.parse(l.resetsAt)].forEach(function (ms) {
          if (ms > now && ms < next) next = ms;
        });
      });
    });
    // While the line is on screen: when the next plain read is allowed, when Read now appears, when it unlocks.
    autoTimes(now).forEach(function (ms) { if (ms > now && ms < next) next = ms; });
    if (Number.isFinite(next)) expiryTimer = window.setTimeout(function () {
      if (S.el && S.el.isConnected) paint();
      showCompanion();
      autoRead();
      scheduleExpiry();
    }, Math.min(2147483647, next - now));
  }

  function element() {
    if (S.el) return S.el;
    var el = document.createElement('section');
    el.className = 'up'; el.id = 'usage-plan'; el.setAttribute('aria-label', 'Plan use');
    el.addEventListener('click', function (ev) {
      var t = ev.target && ev.target.closest ? ev.target.closest('button') : null;
      if (!t || !el.contains(t)) return;
      if (t.classList.contains('up-toggle')) { S.open = !S.open; save(KEY, S.open); selected = null; paint(true); }
      else if (t.classList.contains('up-choice')) {
        selected = t.getAttribute('data-plan-provider'); paint();
        var back = el.querySelector('.up-back');
        if (back) back.focus();
      } else if (t.classList.contains('up-back')) {
        var last = selected; selected = null; paint();
        var row = Array.from(el.querySelectorAll('[data-plan-provider]')).find(function (b) { return b.getAttribute('data-plan-provider') === last; });
        if (row) row.focus();
      }
    });
    el.addEventListener('change', function (ev) {
      if (!ev.target.classList.contains('up-pref')) return;
      companionOn = ev.target.checked; save(COMPANION_KEY, companionOn); showCompanion();
    });
    S.el = el;
    return el;
  }

  function clock(iso) { var d = new Date(iso); return isNaN(d) ? '' : d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }); }
  // 7.0.54: a read time names its day when it is not today ("Read yesterday 10:50 PM"), so an old pane cannot pass as new.
  function readWhen(iso, nowMs) {
    var d = new Date(iso); if (isNaN(d)) return '';
    var n = new Date(nowMs), key = function (x) { return x.getFullYear() * 10000 + x.getMonth() * 100 + x.getDate(); };
    var days = Math.round((new Date(n.getFullYear(), n.getMonth(), n.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
    if (key(d) === key(n)) return clock(iso);
    if (days === 1) return 'yesterday ' + clock(iso);
    return d.toLocaleDateString('en-US', days < 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' }) + ' ' + clock(iso);
  }
  // 7.0.54 (the lead 09:0x): when a pause or limit ended, in spoken order: "at 2:02 AM" today, "yesterday at 11:50 PM",
  // "Mon at 11:50 PM", "Nov 12 at 11:50 PM" (never "at yesterday 11:50 PM").
  function endedWhen(iso, nowMs) {
    var w = readWhen(iso, nowMs), t = clock(iso);
    if (!w) return '';
    if (w === t) return 'at ' + t;
    return w.slice(0, w.length - t.length).replace(/\s+$/, '') + ' at ' + t;
  }
  // 7.0.54: a line whose pause or limit has ended since the pane was read is not shown as current (Control showed
  // "Paused until 11:50 PM" at 6:55 the next morning). Its words say the pause is over; Refresh reads it again.
  function current(line, nowMs, lastKnown) {
    if (line && (line.state === 'fresh' || line.state === 'older') && Date.parse(line.resetsAt) <= nowMs) {
      return Object.assign({}, line, { state: 'not_read', usedPct: null, gonePct: null, estimate: null, windowWords: '',
        short: 'Window ended', shortLong: line.provider === 'claude_desktop' ? 'Window ended. Waiting for a Desktop reading.' : 'Window ended. ' + rw('to read') + '.', long: line.provider === 'claude_desktop' ? 'The previous window ended. A Desktop session records a new reading when it checks its usage.' : 'The billing window ended. Refresh for a current reading.', quiet: line.name + ': window ended' });
    }
    if (line && line.state === 'fresh' && Number.isFinite(line.usedPct) && (lastKnown || nowMs - Date.parse(line.readAt) > FRESH_MS)) {
      var stamp = line.readAt && readWhen(line.readAt, nowMs);
      var asOf = stamp ? 'read ' + stamp : 'at last read';
      var kept = line.usedPct + '% used, ' + asOf;
      return Object.assign({}, line, { state: 'older', estimate: null, gonePct: null, short: kept, shortLong: kept,
        long: kept + (line.provider === 'claude_desktop' ? '. A Desktop session records a new reading when it checks its usage.' : '. ' + rw('for a current forecast') + '.'), quiet: line.name + ' ' + kept });
    }
    if (!line || !line.until || isNaN(Date.parse(line.until)) || Date.parse(line.until) > nowMs) return line;
    var o = {}; for (var k in line) o[k] = line[k];
    o.state = 'not_read'; o.usedPct = null; o.gonePct = null; o.estimate = null;
    // Q1 07:38: a limit that has lifted says so as a limit, not as a pause.
    var what = line.state === 'limit' ? 'limit' : 'pause';
    o.short = what === 'limit' ? 'Limit over' : 'Pause over'; o.shortLong = o.short + '. ' + rw('to read');
    o.long = 'The ' + what + ' ended ' + endedWhen(line.until, nowMs) + '. ' + rw('to read it again') + '.';
    o.quiet = line.name + ': ' + what + ' over';
    return o;
  }
  // The closed row's quiet words, rebuilt from the guarded lines when one of them has expired (else the server's words).
  function others(p) {
    var now = Date.now(), lines = p.lines || [];
    if (!lines.some(function (l) { return current(l, now) !== l; })) return p.others;
    var rest = lines.filter(function (l) { return l.provider !== p.closest; }).map(function (l) { return current(l, now).quiet; });
    return rest.length ? rest.join('. ') + '.' : '';
  }
  // 7.0.55 (Miles 11:25): both Claude rows in one Claude orange (sessions.css --up-claude, light and dark, both looks).
  var COLOR = { claude: 'var(--up-claude)', claude_desktop: 'var(--up-claude)', codex: 'var(--u-codex)', cursor: 'var(--u-cursor)' };
  var CLAUDE = { claude: true, claude_desktop: true };
  // The lead 11:3x: a limit keeps the warning colour and adds a diagonal stripe, so it differs from a Claude bar by shape
  // too (the warning colour and Claude orange are close); an older Claude reading stays orange, faded to 55%.
  var LIMIT_STRIPE = 'repeating-linear-gradient(135deg, transparent 0 3px, color-mix(in srgb, var(--panel) 55%, transparent) 3px 5px)';
  var OLDER_CLAUDE_OPACITY = 0.55;
  function colorOf(provider) { return COLOR[provider] || 'var(--sub)'; } // an unknown row is drawn, never colourless

  // The short ruler in the closed row and the long one in an open row. No ruler at all when usedPct is null.
  function ruler(line, long) {
    if (line.usedPct === null || line.usedPct === undefined) return '';
    // A limit: the warning colour with a stripe. An older reading: grey, except a Claude row's, which stays Claude orange at
    // 55% (Miles 11:25: the Claude Desktop bar was grey beside its chip; the lead 11:3x: a kept number never looks current).
    // Its words still say how old it is.
    var fill, extra = '';
    if (line.state === 'limit') { fill = 'var(--up-warn)'; extra = ';background-image:' + LIMIT_STRIPE; }
    else if (line.state === 'older') { fill = CLAUDE[line.provider] ? colorOf(line.provider) : 'var(--sub)'; if (CLAUDE[line.provider]) extra = ';opacity:' + OLDER_CLAUDE_OPACITY; }
    else fill = colorOf(line.provider);
    var now = long || line.gonePct === null || line.gonePct === undefined ? '' : '<span class="up-now" style="left:' + Number(line.gonePct) + '%"></span>';
    return '<span class="' + (long ? 'up-track' : 'up-mini') + '" aria-hidden="true"><span class="up-rail"></span><span class="up-fill" style="width:' +
      Math.max(0, Math.min(100, Number(line.usedPct))) + '%;background:' + fill + extra + '"></span>' + hatch(line, long) + now + '</span>';
  }
  function who(line) { return '<span class="up-who"><i class="up-dot" style="background:' + colorOf(line.provider) + '"></i>' + esc(line.name) + '</span>'; }
  function wordsClass(line) { return line.state === 'failed' || line.state === 'not_read' || line.state === 'limit' ? 'up-warn' : line.state === 'fresh' ? '' : 'up-quietw'; }

  function headHtml() {
    var p = S.pane, lead = '', fresh = '';
    if (S.loading) lead = '<span class="up-quietw">Reading…</span>';
    else if (!p) lead = '<span class="up-warn">' + esc(rwNow(S.error) || 'Plan use was not read.') + '</span>';
    else {
      var top = current(p.closest && p.lines.filter(function (l) { return l.provider === p.closest; })[0], Date.now());
      lead = (top ? '<span class="up-seg">' + who(top) + ruler(top, false) + '<span class="up-what ' + wordsClass(top) + '"><span class="up-what-l">' + esc(top.shortLong) + '</span><span class="up-what-s">' + esc(top.short) + '</span></span></span>' : '') +
        (others(p) ? '<span class="up-quietw up-others">' + esc(others(p)) + '</span>' : '');
    }
    if (p && p.readAt && !S.loading) fresh = 'Latest reading ' + esc(readWhen(p.readAt, Date.now())) + '. ';
    return '<div class="up-head"><button class="up-toggle" type="button" aria-expanded="' + (S.open ? 'true' : 'false') + '" aria-controls="usage-plan-rows">' +
      '<span class="up-chev" aria-hidden="true">›</span>Compare plans</button>' + '<span class="up-lead">' + lead + '</span>' +
      // Anand slide 18: no Refresh of its own; the Usage header's one icon (or a pull) reads usage and plans (read(true)).
      '<span class="up-fresh">' + fresh + '</span></div>' +
      (S.error && p && !S.loading ? '<p class="up-status up-warn" role="status">' + esc(rwNow(S.error)) + ' Showing previous readings.</p>' : '');
  }
  function projected(line) {
    var f = line.state === 'fresh' && line.estimate && line.estimate.forecast;
    return f && Number.isFinite(line.usedPct) && Date.parse(line.resetsAt) > Date.parse(line.windowStart) && Number.isFinite(f.elapsedPct) && f.elapsedPct > 0 && f.elapsedPct < 100 &&
      Number.isFinite(f.projectedUsedPct) && f.projectedUsedPct >= Math.max(0, line.usedPct - 0.5) &&
      (f.limitAt === null || Number.isFinite(Date.parse(f.limitAt))) ? f : null;
  }
  function hatch(line, long) {
    var f = long && projected(line);
    if (!f) return '';
    return '<span class="up-projected" style="left:' + line.usedPct + '%;width:' +
      Math.max(0, Math.min(100, f.projectedUsedPct) - line.usedPct) + '%;color:' + colorOf(line.provider) + '"></span>';
  }
  function atTime(iso) {
    return new Date(iso).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  }
  function room(f) {
    var left = Math.max(0, 100 - f.projectedUsedPct);
    if (left === 0) return 'Est. limit at reset';
    return left > 0 && left < 1 ? 'Under 1% left at reset' : 'About ' + Math.round(left) + '% left at reset';
  }
  function forecastLabel(f) { return f.limitAt ? 'Est. limit ' + (f.limitLabel || atTime(f.limitAt)) : room(f); }
  function plot(line, f) {
    var start = Date.parse(line.windowStart), reset = Date.parse(line.resetsAt);
    if (!(reset > start)) return '';
    var used = line.usedPct, left = 40, right = 284, top = 18, bottom = 108;
    var x = function (fraction) { return left + (right - left) * fraction; };
    var y = function (pct) { return bottom - (bottom - top) * pct / 100; };
    var at = x(f.elapsedPct / 100), end = f.limitAt ? x(Math.min(1, Math.max(0, (Date.parse(f.limitAt) - start) / (reset - start)))) : right;
    var finalY = y(Math.min(100, f.projectedUsedPct));
    var hatchX = f.limitAt ? end : at, hatchHeight = f.limitAt ? bottom - top : finalY - top;
    function dateLabel(ms) { return new Date(ms).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); }
    return '<svg class="up-plot" role="img" aria-label="' + esc(line.name + ', ' + used + '% used. ' + forecastLabel(f)) + '" viewBox="0 0 296 133">' +
      '<defs><pattern id="plan-forecast-hatch" width="6" height="6" patternUnits="userSpaceOnUse"><path d="M-1 1l2 -2 M0 6l6 -6 M5 7l2 -2" stroke="currentColor" opacity=".45"/></pattern></defs>' +
      [0, 50, 100].map(function (n) { return '<text x="35" y="' + (y(n) + 4) + '" text-anchor="end">' + n + '%</text><path class="up-grid" d="M40 ' + y(n) + 'H284"/>'; }).join('') +
      '<rect x="' + hatchX + '" y="' + top + '" width="' + (right - hatchX) + '" height="' + hatchHeight + '" fill="url(#plan-forecast-hatch)"/>' +
      '<path d="M40 108L' + at + ' ' + y(used) + '" fill="none" stroke="currentColor" opacity=".55" stroke-width="2"/>' +
      '<path d="M' + at + ' ' + y(used) + 'L' + end + ' ' + finalY + '" fill="none" stroke="currentColor" stroke-width="2.5" stroke-dasharray="5 3"/>' +
      '<circle cx="' + at + '" cy="' + y(used) + '" r="4" fill="currentColor"/><text x="' + at + '" y="' + (y(used) - 8) + '" text-anchor="' + (f.elapsedPct > 50 ? 'end' : 'start') + '">Read ' + used + '%</text>' +
      '<text x="40" y="129">' + esc(dateLabel(start)) + '</text><text x="284" y="129" text-anchor="end">' + esc(dateLabel(reset)) + '</text></svg>';
  }
  function detailHtml(l) {
    var f = projected(l), words = l.long || l.shortLong;
    return '<section class="up-detail" id="up-plan-detail" aria-label="Plan forecast"><button type="button" class="up-back">‹ Compare plans</button>' +
      '<h3>' + esc(l.name) + '</h3>' +
      (Number.isFinite(l.usedPct) ? '<p><b>' + l.usedPct + '% used</b> · ' + (100 - Math.min(100, l.usedPct)) + '% left' + (l.state === 'older' ? ' at last read' : '') + '</p>' : '') +
      (f ? '<p><b>' + esc(forecastLabel(f)) + '</b></p>' : '') +
      (l.readAt && readWhen(l.readAt, Date.now()) ? '<p class="up-muted">Reading from ' + esc(readWhen(l.readAt, Date.now())) + '</p>' : '') +
      (l.windowWords ? '<p class="up-muted">' + esc(l.windowWords) + '</p>' : '') +
      (f ? '<div class="up-chart" style="color:' + colorOf(l.provider) + '">' + plot(l, f) + '</div><p class="up-muted">Hatched area · ' +
        (f.limitAt ? 'time at the limit before reset' : 'estimated room at reset') + '</p>' : '') +
      '<p>' + esc(words) + '</p>' +
      (l.state === 'fresh' && l.estimate ? '<p><b>Estimate:</b> ' + esc(l.estimate.text) + ' ' + esc(l.estimate.arithmetic) + '</p>' : '') +
      (l.state === 'fresh' && !l.estimate ? '<p class="up-muted">' +
        (l.usedPct === 100 ? 'No forecast needed at the limit.' :
         l.usedPct === 0 ? 'A forecast needs some measured use.' :
         !l.windowStart || !l.resetsAt ? 'No forecast until the billing window is known.' :
         'A forecast needs a reading at least 12 hours into the billing window.') + '</p>' : '') +
      (f ? '<p class="up-muted">Solid line: average pace to the reading. Dashed line: projected pace.</p>' : '') + '</section>';
  }
  function rowsHtml() {
    var p = S.pane;
    var lines = p ? p.lines.map(function (l) { return current(l, Date.now()); }) : [];
    var chosen = lines.find(function (l) { return l.provider === selected; });
    if (!chosen && !S.loading) selected = null;
    var rows = lines.map(function (l) {
      var f = projected(l), status = f ? 'Forecast · ' + forecastLabel(f) : l.state === 'older' ? l.shortLong : l.usedPct == null ? l.long : l.shortLong;
      return '<div class="up-lane"><button type="button" class="up-choice" data-plan-provider="' + esc(l.provider) + '" aria-expanded="' + (!!chosen && l.provider === selected) +
        '"' + (S.loading ? ' disabled' : '') + '><span class="up-choice-head">' + who(l) + '<span>' +
        (S.loading || !Number.isFinite(l.usedPct) ? '' : l.usedPct + '% used ') + '›</span></span>' +
        (S.loading ? '' : ruler(l, true)) + '<span class="up-status">' + (S.loading ? 'Reading…' : esc(status)) + '</span></button></div>';
    }).join('');
    if (!lines.length) rows = '<p class="up-muted" role="status">' + esc(S.loading ? 'Reading…' : rwNow(S.error) || 'No plan readings yet.') + '</p>';
    return '<div class="up-rows' + (chosen ? ' up-selected' : '') + '" id="usage-plan-rows"><div class="up-plans">' + rows +
      '<div class="up-est">' + (lines.some(function (l) { return projected(l); }) && !S.loading ?
        '<span class="up-key"></span> Used · <span class="up-key striped"></span> Expected use · Unfilled: room at reset' : '') + '</div></div>' +
      (chosen ? S.loading ? '<section class="up-detail" aria-busy="true">Reading…</section>' : detailHtml(chosen) : '') + '</div>' +
      '<label class="up-pref-label"><input type="checkbox" class="up-pref"' + (companionOn ? ' checked' : '') + '> Show plan use in Sessions</label>';
  }
  function paint(keepFocus) {
    var el = element(), active = document.activeElement;
    var focused = active && el.contains(active) ? active : null;
    el.classList.toggle('up-open', S.open);
    el.innerHTML = headHtml() + (S.open ? rowsHtml() : '');
    var provider = focused && focused.getAttribute && focused.getAttribute('data-plan-provider');
    var selector = keepFocus === true ? '.up-toggle' : focused && '.' + String(focused.className).split(' ')[0];
    if (selector && selector !== '.') {
      var button = provider ? Array.from(el.querySelectorAll('[data-plan-provider]')).find(function (b) { return b.getAttribute('data-plan-provider') === provider; }) : el.querySelector(selector);
      if (button && button.focus) button.focus({ preventScroll: true });
    }
  }
  function companionButton() { return document.getElementById ? document.getElementById('sessions-plan-companion') : null; }
  // On screen means positive evidence: the page is visible and the button has a box (a hidden pane or the Usage view
  // gives it none). Without that evidence nothing reads on its own.
  // (The saved "off" choice needs no term here: showCompanion sets the button hidden from it before any timer runs.)
  function onScreen() {
    var b = companionButton();
    if (!b || b.hidden || document.visibilityState !== 'visible') return false;
    return typeof b.getClientRects === 'function' && b.getClientRects().length > 0;
  }
  // 7.0.111 (Codex 7.0.110 #5): the line's own reads ask ?background=1, the plain route's 10-minute floor without
  // Cursor (routes/work-orchestrator.ts). Cursor's read is a Keychain prompt that only opening Usage or Refresh may raise
  // (cursor-plan.ts), so with Cursor's plan read on, Claude and Codex still keep themselves current and Cursor shows its
  // last reading.
  var BACKGROUND = '?background=1';
  // A provider whose read failed is a reason to offer Read now, even before any reading has numbers. 7.0.112 (Codex
  // re-review): a failed probe holds its provider at once (plan-pane.ts: state 'paused' with the failure in `reason`), so
  // that counts as failed too; a hold with no failure (the breaker's own wait) and Cursor's sign-in he declined do not.
  function failedLine(l) {
    if (!l) return false;
    if (l.state === 'failed') return true;
    return l.state === 'paused' && !!l.reason && l.reason !== 'keychain_refused';
  }
  function providerFailed(p) {
    return !!(p && Array.isArray(p.lines) && p.lines.some(failedLine));
  }
  // 7.0.112 (Codex re-review): the line's own read refreshes Claude and Codex, so it is due by THEIR reading times, the
  // oldest of them, never by the line shown (a fresh Cursor reading there must not hold back a stale Codex one). A
  // provider held (paused) or off (no_plan) waits out its hold. Null: nothing it could read is due; 0: one was never read.
  var BG_PROVIDERS = ['claude', 'codex'];
  // 7.0.113 (Codex delta review): a hold counts only while it lasts (its `until`); once it lapses the cached row still
  // says paused, and the provider is due again (scheduleExpiry wakes the line at `until`).
  function heldNow(l, nowMs) { return l.state === 'paused' && !(Date.parse(l.until) <= nowMs); }
  function bgOldest(nowMs) {
    if (!passive || !Array.isArray(passive.lines)) return 0;
    var at = null;
    passive.lines.forEach(function (l) {
      if (!l || BG_PROVIDERS.indexOf(l.provider) < 0 || heldNow(l, nowMs) || l.state === 'no_plan') return;
      var t = Date.parse(l.readAt); t = t > 0 ? t : 0;
      if (at === null || t < at) at = t;
    });
    return at;
  }
  function numeric(l) { return !!l && (l.state === 'fresh' || l.state === 'older') && Number.isFinite(l.usedPct); }
  // The line it shows: the closest to its limit. When no row has numbers (a failed read holds the provider and its row
  // loses them), the last numbers it showed, with their own reading time.
  function shown(nowMs) {
    var p = passive, line = p && p.closest && p.lines.filter(function (l) { return l.provider === p.closest; })[0];
    if (line && Number.isFinite(line.usedPct)) { if (numeric(line)) kept = line; return { line: current(line, nowMs), kept: false }; }
    if (kept && !(p && p.lines.some(function (l) { return Number.isFinite(l.usedPct); }))) return { line: current(kept, nowMs), kept: true };
    return { line: line ? current(line, nowMs) : null, kept: false };
  }
  function ageOf(l, nowMs) { var at = l && Date.parse(l.readAt); return at > 0 ? nowMs - at : Infinity; }
  // A read failed: the last ask errored, or it came back without a newer reading than the server's floor allows.
  function failedRead(s, nowMs) {
    if (S.loading || !askedAt) return false;
    if (S.error || s.kept) return true;
    return numeric(s.line) && Date.parse(s.line.readAt) < askedAt - AUTO_MS;
  }
  function readNowWanted(s, nowMs) {
    var l = s.line;
    // 7.0.113 (Codex delta review): a failed read on ANY provider offers Read now, whatever line is shown (a fresh or
    // limited Cursor line must not hide a Codex read that just failed).
    if (providerFailed(passive)) return true;
    if (!l) return failedRead(s, nowMs);
    if (l.state === 'paused') return failedLine(l);   // a hold is current, unless a failed read put it there
    if (l.state === 'limit' || l.state === 'no_plan') return false;   // a limit is current
    return failedRead(s, nowMs) || l.state === 'not_read' || l.state === 'failed' || (numeric(l) && ageOf(l, nowMs) > FRESH_MS);
  }
  function readNowLocked(nowMs) { return S.loading || pendingPassive || nowMs - refreshedAt < REFRESH_MS; }
  // Never beside another read: read() returns while one is in flight, and the cache-only read is waited for here.
  function autoDue(nowMs) {
    if (!onScreen() || pendingPassive || nowMs - askedAt < AUTO_MS) return false;
    var oldest = bgOldest(nowMs);
    return oldest !== null && nowMs - oldest > AUTO_MS;
  }
  function autoTimes(nowMs) {
    if (!onScreen()) return [];
    var s = shown(nowMs), at = Date.parse(s.line && s.line.readAt), out = [refreshedAt + REFRESH_MS], oldest = bgOldest(nowMs);
    if (oldest !== null) out.push(Math.max(askedAt + AUTO_MS, oldest > 0 ? oldest + AUTO_MS + 1 : 0));
    if (at > 0) out.push(at + FRESH_MS + 1);
    return out;
  }
  function autoRead() {
    if (!autoDue(Date.now())) return;
    read(false, true);
  }
  // "Codex 81% used at 7:31 AM. Resets Tue 4:31 PM": the reading's clock time in grey, never "2 h ago" (Miles, 10A).
  function resetWords(iso, nowMs) {
    var d = new Date(iso); if (isNaN(d)) return '';
    var n = new Date(nowMs), t = clock(iso);
    var days = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(n.getFullYear(), n.getMonth(), n.getDate())) / 86400000);
    if (days === 0) return (d.getHours() >= 17 ? 'tonight ' : 'today ') + t;
    if (days === 1) return 'tomorrow ' + t;
    if (days > 1 && days < 7) return d.toLocaleDateString('en-US', { weekday: 'short' }) + ' ' + t;
    return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) + ' ' + t;
  }
  function lineHtml(l, nowMs) {
    if (!l) return 'Compare plans ›';
    if (!numeric(l)) return esc(l.name + ' · ' + l.shortLong) + ' ›';
    var when = l.readAt ? endedWhen(l.readAt, nowMs) : '';
    var resets = Date.parse(l.resetsAt) > nowMs ? resetWords(l.resetsAt, nowMs) : '';
    return esc(l.name + ' ' + l.usedPct + '% used') + (when ? ' <span style="color:var(--sub)">' + esc(when) + (resets ? '.' : '') + '</span>' : '') +
      (resets ? ' Resets ' + esc(resets) : '') + ' ›';
  }
  // One row: the line and its Read now, built once beside the existing button (index.html keeps the button alone). The
  // line never wraps, so its height stays one row whatever it says; Read now is never disabled or hidden while focused,
  // so a repaint keeps its focus.
  function wire(button) {
    if (lineEl || !button.parentNode || !document.createElement) return;
    var hadFocus = document.activeElement === button;
    lineEl = document.createElement('div'); lineEl.id = 'sessions-plan-line';
    lineEl.style.cssText = 'display:flex;align-items:center;gap:12px;min-width:0;min-height:44px';
    button.parentNode.insertBefore(lineEl, button); lineEl.appendChild(button);
    button.style.cssText = 'flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
    readNowEl = document.createElement('button'); readNowEl.type = 'button'; readNowEl.id = 'sessions-plan-read-now'; readNowEl.textContent = 'Read now';
    readNowEl.style.cssText = 'flex:none;appearance:none;background:transparent;border:0;color:var(--accent);font:inherit;font-size:13px;min-height:44px;padding:3px 0;cursor:pointer;white-space:nowrap';
    readNowEl.addEventListener('click', readNow);
    lineEl.appendChild(readNowEl);
    if (hadFocus && button.focus) button.focus({ preventScroll: true });
    if (!watching && document.addEventListener) {
      watching = true;
      document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible') { showCompanion(); autoRead(); scheduleExpiry(); } });
    }
  }
  function showCompanion() {
    var button = companionButton();
    if (!button) return;
    wire(button);
    button.hidden = !companionOn;
    if (lineEl) lineEl.style.display = companionOn ? 'flex' : 'none';
    var now = Date.now(), s = shown(now);
    button.innerHTML = lineHtml(s.line, now);
    if (button.setAttribute) button.setAttribute('title', String(button.textContent || '').replace(/\s+›$/, ''));
    if (!readNowEl) return;
    var focused = document.activeElement === readNowEl, want = companionOn && (readNowWanted(s, now) || focused);
    readNowEl.hidden = !want; readNowEl.style.display = want ? '' : 'none';
    var locked = readNowLocked(now);
    readNowEl.setAttribute('aria-disabled', locked ? 'true' : 'false');
    readNowEl.style.opacity = locked ? '0.5' : '';
  }
  function readNow() {
    if (readNowLocked(Date.now())) return;
    read(true);
  }
  function companion() {
    showCompanion();
    if (!companionOn || pendingPassive || S.loading) return;
    if (Date.now() - passiveAt < 600000) { autoRead(); scheduleExpiry(); return; }
    pendingPassive = true;
    var prior = passive;
    api('/api/usage/plan?cached=1').then(function (d) {
      if (prior === passive && d && Array.isArray(d.lines)) passive = d;
    }, function () { /* The link still opens Usage. */ }).then(function () {
      pendingPassive = false; passiveAt = Date.now(); showCompanion(); autoRead(); scheduleExpiry();
    });
  }
  // Opening Usage reads only a reading over 10 minutes old (the server's rule); Refresh one over 2.
  // background: the line's own read (never Cursor); the Usage view's open and Refresh read every provider.
  function read(refresh, background) {
    if (S.loading) {
      if (!inflightBg || background) return Promise.resolve();
      if (!queued) queued = { refresh: false, waiters: [] };
      queued.refresh = queued.refresh || !!refresh;
      return new Promise(function (done) { queued.waiters.push(done); });
    }
    inflightBg = !!background;
    var el = element();
    if (S.open && el.isConnected) el.style.minHeight = el.getBoundingClientRect().height + 'px';
    askedAt = Date.now(); if (refresh) refreshedAt = askedAt;
    S.loading = true; paint(); showCompanion();
    return api('/api/usage/plan' + (refresh ? '?refresh=1' : background ? BACKGROUND : ''), { timeoutMs: 40000 }).then(function (d) {
      if (d && Array.isArray(d.lines)) { S.pane = d; S.error = ''; }
      else S.error = 'Plan use was not read.';
    }, function () { S.error = 'Plan use could not be read. ' + rwLater('to try again') + '.'; })
      .then(function () {
        S.loading = false;
        if (S.error && (S.pane || passive)) {
          var prior = S.pane || passive;
          var kept = prior.lines.map(function (line) { return current(line, Date.now(), true); });
          S.pane = Object.assign({}, prior, { lines: kept, others: kept.filter(function (line) {
            return line.provider !== prior.closest;
          }).map(function (line) { return line.quiet; }).join('. ') });
        }
        passive = S.pane; passiveAt = S.error ? 0 : Date.now();
        if (el.style) el.style.minHeight = '';
        paint(); showCompanion(); scheduleExpiry();
        if (queued) { var q = queued; queued = null; read(q.refresh, false).then(function () { q.waiters.forEach(function (done) { done(); }); }); }
      });
  }
  // The Usage view's box repaints its own content; the ruler is kept as one element and put back at its top.
  function mount(box, visible) {
    var el = element();
    if (!visible) { if (el.parentNode) el.parentNode.removeChild(el); return; }
    if (box.firstChild !== el) box.insertBefore(el, box.firstChild);
    if (!el.innerHTML) paint();
  }

  function overview(expand) {
    selected = null;
    if (expand) { S.open = true; save(KEY, true); }
  }
  W.registerPane('planRuler', { overview: overview, open: read, mount: mount, companion: companion, _state: S, _paint: paint });
})();
