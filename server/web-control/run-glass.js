/* The companion page's Today mark, drawn inline at the same size as its provider badge.
   app.js mounts this pane lazily and calls wake on scroll, resize, visibility and motion preference changes. */
(function () {
  'use strict';
  var MARK = [
    '<svg class="rg-mark" viewBox="0 0 693 760" aria-hidden="true">',
    '<g fill="currentColor">',
    '<circle cx="348" cy="100" r="100"/>',
    '<circle cx="100" cy="240" r="100"/>',
    '<circle cx="100" cy="520" r="100"/>',
    '<path d="M 29.3 310.7 C 78.3 359.7 78.3 400.3 29.3 449.3 A 100 100 0 1 0 170.7 449.3 C 121.7 400.3 121.7 359.7 170.7 310.7 A 100 100 0 1 0 29.3 310.7 Z"/>',
    '<circle cx="593" cy="240" r="100"/>',
    '<circle cx="348" cy="380" r="100"/>',
    '<path d="M 496.5 213.7 C 478.0 281.6 442.2 302.0 374.3 283.5 A 100 100 0 1 0 444.5 406.3 C 463.0 338.4 498.8 318.0 566.7 336.5 A 100 100 0 1 0 496.5 213.7 Z"/>',
    '<circle cx="593" cy="520" r="100"/>',
    '<circle cx="348" cy="660" r="100"/>',
    '<path d="M 496.5 493.7 C 478.0 561.6 442.2 582.0 374.3 563.5 A 100 100 0 1 0 444.5 686.3 C 463.0 618.4 498.8 598.0 566.7 616.5 A 100 100 0 1 0 496.5 493.7 Z"/>',
    '</g>',
    '</svg>',
  ].join('');

  var panel = null, observer = null, slots = [], working = new Set(), playing = 0;
  var LIVE_MAX = 3, CYCLE_MS = 1800;

  function slotSeen(s) {
    if (!s || s.isConnected === false || typeof s.getBoundingClientRect !== 'function') return false;
    var r = s.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    var top = 0, left = 0, bottom = window.innerHeight > 0 ? window.innerHeight : Infinity, right = window.innerWidth > 0 ? window.innerWidth : Infinity;
    for (var p = s.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      var cs = window.getComputedStyle ? window.getComputedStyle(p) : null;
      if (cs && cs.visibility === 'hidden') return false;
      if (cs && /(auto|scroll|hidden|clip)/.test(cs.overflowX + ' ' + cs.overflowY) && p.getBoundingClientRect) {
        var c = p.getBoundingClientRect();
        top = Math.max(top, c.top); left = Math.max(left, c.left); bottom = Math.min(bottom, c.top + c.height); right = Math.min(right, c.left + c.width);
      }
    }
    return r.top + r.height > top && r.left + r.width > left && r.top < bottom && r.left < right;
  }

  function wake() {
    var canPlay = panel && !document.hidden && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    playing = 0;
    slots.forEach(function (slot) {
      var play = !!(canPlay && playing < LIVE_MAX && working.has(slot.getAttribute('data-rg-key')) && slotSeen(slot));
      if (play) {
        playing++;
        if (!slot.classList.contains('rg-live')) {
          // Today may rebuild a row on refresh. Start a full cycle back so even the last staggered bead is already moving.
          slot.style.setProperty('--rg-phase', -(CYCLE_MS + Date.now() % CYCLE_MS) + 'ms');
        }
      }
      slot.classList.toggle('rg-live', play);
    });
  }

  function sync(rows) {
    if (!panel) return;
    working = new Set(rows.filter(function (row) { return row.state === 'work'; }).map(function (row) { return row.key; }));
    slots = Array.from(panel.querySelectorAll('.rg-slot[data-rg-key]'));
    slots.forEach(function (slot) {
      if (!slot.firstElementChild) slot.innerHTML = MARK;
    });
    wake();
  }

  function unmount() {
    if (observer) observer.disconnect();
    observer = null;
    slots.forEach(function (slot) { slot.classList.remove('rg-live'); });
    slots = [];
    working.clear();
    playing = 0;
    panel = null;
  }

  function mount(next) {
    if (!next) return false;
    if (next !== panel) {
      unmount();
      panel = next;
      if (window.IntersectionObserver) {
        observer = new IntersectionObserver(wake);
        observer.observe(panel);
      }
    }
    return true;
  }

  window.CosRunGlass = {
    mount: mount, sync: sync, wake: wake, unmount: unmount,
    animating: function () { return playing > 0; }
  };
  if (window.COSWeb && typeof window.COSWeb.registerPane === 'function') window.COSWeb.registerPane('runGlass', window.CosRunGlass);
})();
