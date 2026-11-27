/* Compare subscription plans in Sessions > Usage. The Usage and Sessions views share the
   server's plan snapshot. Opening the Sessions list uses its passive, cache-only route. */
(function () {
  'use strict';
  var W = window.COSWeb;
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
    if (Number.isFinite(next)) expiryTimer = window.setTimeout(function () {
      if (S.el && S.el.isConnected) paint();
      showCompanion();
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
      else if (t.classList.contains('up-refresh')) read(true);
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
        short: 'Window ended', shortLong: line.provider === 'claude_desktop' ? 'Window ended. Waiting for a Desktop reading.' : 'Window ended. Refresh to read.', long: line.provider === 'claude_desktop' ? 'The previous window ended. A Desktop session records a new reading when it checks its usage.' : 'The billing window ended. Refresh for a current reading.', quiet: line.name + ': window ended' });
    }
    if (line && line.state === 'fresh' && Number.isFinite(line.usedPct) && (lastKnown || nowMs - Date.parse(line.readAt) > FRESH_MS)) {
      var stamp = line.readAt && readWhen(line.readAt, nowMs);
      var asOf = stamp ? 'read ' + stamp : 'at last read';
      var kept = line.usedPct + '% used, ' + asOf;
      return Object.assign({}, line, { state: 'older', estimate: null, gonePct: null, short: kept, shortLong: kept,
        long: kept + (line.provider === 'claude_desktop' ? '. A Desktop session records a new reading when it checks its usage.' : '. Refresh for a current forecast.'), quiet: line.name + ' ' + kept });
    }
    if (!line || !line.until || isNaN(Date.parse(line.until)) || Date.parse(line.until) > nowMs) return line;
    var o = {}; for (var k in line) o[k] = line[k];
    o.state = 'not_read'; o.usedPct = null; o.gonePct = null; o.estimate = null;
    // Q1 07:38: a limit that has lifted says so as a limit, not as a pause.
    var what = line.state === 'limit' ? 'limit' : 'pause';
    o.short = what === 'limit' ? 'Limit over' : 'Pause over'; o.shortLong = o.short + '. Refresh to read';
    o.long = 'The ' + what + ' ended ' + endedWhen(line.until, nowMs) + '. Refresh to read it again.';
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
    else if (!p) lead = '<span class="up-warn">' + esc(S.error || 'Plan use was not read.') + '</span>';
    else {
      var top = current(p.closest && p.lines.filter(function (l) { return l.provider === p.closest; })[0], Date.now());
      lead = (top ? '<span class="up-seg">' + who(top) + ruler(top, false) + '<span class="up-what ' + wordsClass(top) + '"><span class="up-what-l">' + esc(top.shortLong) + '</span><span class="up-what-s">' + esc(top.short) + '</span></span></span>' : '') +
        (others(p) ? '<span class="up-quietw up-others">' + esc(others(p)) + '</span>' : '');
    }
    if (p && p.readAt && !S.loading) fresh = 'Latest reading ' + esc(readWhen(p.readAt, Date.now())) + '. ';
    return '<div class="up-head"><button class="up-toggle" type="button" aria-expanded="' + (S.open ? 'true' : 'false') + '" aria-controls="usage-plan-rows">' +
      '<span class="up-chev" aria-hidden="true">›</span>Compare plans</button>' + '<span class="up-lead">' + lead + '</span>' +
      '<span class="up-fresh">' + fresh + '<button class="up-refresh" type="button"' + (S.loading ? ' disabled' : '') + '>Refresh plans</button></span></div>' +
      (S.error && p && !S.loading ? '<p class="up-status up-warn" role="status">' + esc(S.error) + ' Showing previous readings.</p>' : '');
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
    if (!lines.length) rows = '<p class="up-muted" role="status">' + esc(S.loading ? 'Reading…' : S.error || 'No plan readings yet.') + '</p>';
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
  function showCompanion() {
    var button = document.getElementById && document.getElementById('sessions-plan-companion');
    if (!button) return;
    button.hidden = !companionOn;
    var p = passive, line = p && p.lines.find(function (l) { return l.provider === p.closest; });
    if (line) line = current(line, Date.now());
    button.textContent = line ? line.name + ' · ' + line.shortLong + ' ›' : 'Compare plans ›';
  }
  function companion() {
    showCompanion();
    if (!companionOn || pendingPassive || S.loading || Date.now() - passiveAt < 600000) return;
    pendingPassive = true;
    var prior = passive;
    api('/api/usage/plan?cached=1').then(function (d) {
      if (prior === passive && d && Array.isArray(d.lines)) passive = d;
    }, function () { /* The link still opens Usage. */ }).then(function () {
      pendingPassive = false; passiveAt = Date.now(); showCompanion(); scheduleExpiry();
    });
  }
  // Opening Usage reads only a reading over 10 minutes old (the server's rule); Refresh one over 2.
  function read(refresh) {
    if (S.loading) return Promise.resolve();
    var el = element();
    if (S.open && el.isConnected) el.style.minHeight = el.getBoundingClientRect().height + 'px';
    S.loading = true; paint();
    return api('/api/usage/plan' + (refresh ? '?refresh=1' : ''), { timeoutMs: 40000 }).then(function (d) {
      if (d && Array.isArray(d.lines)) { S.pane = d; S.error = ''; }
      else S.error = 'Plan use was not read.';
    }, function () { S.error = 'Plan use could not be read. Refresh to try again.'; })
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
