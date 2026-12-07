/* COS Control Web. One script, no framework, no inline handlers (the page CSP is script-src 'self').
   Auth is the HttpOnly cos_web_session cookie only: this page never holds the pairing token.
   Every server string reaches the DOM through esc(). Routes live in location.hash so the
   phone's back gesture and the browser's back button both work. */
(function () {
  'use strict';

  // ── utilities ───────────────────────────────────────────
  var $ = function (id) { return document.getElementById(id); };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  // Agent turns and task text are markdown. Escape first, then style a small subset, so the
  // result can never contain markup the server sent.
  // 7.0.55 COS route links (server lib/cos-route-links.ts; Miles 08:29, X1): a COS answer points at a COS page with
  // [words](cos-route:meetings/live/<id>), never a URL. Here it opens that page in the same tab: same origin, same
  // sign-in, only on his tap. The href is built from the checked parts, never copied from the text, and the words are
  // fixed (the model's are never shown). A route off the allowlist is just its words. Never inside `code` or a fence.
  // MD_COS_ROUTE and MD_COS_ROUTE_LABEL are the server's COS_ROUTE_RE and COS_ROUTE_LABEL (cos-route-link-web.test.ts).
  var MD_COS_ROUTE = /^meetings\/live\/(meeting_[A-Za-z0-9_-]{1,89})$/, MD_COS_ROUTE_LABEL = 'Open the live meeting';
  var MD_COS_ROUTE_TOKEN = /\[([^\]\n]+)\]\(cos-route:([^\s)]+)\)/g;
  function mdRoutes(l) {
    return l.split(/(<code>[^<]*<\/code>)/).map(function (part, i) {
      if (i % 2) return part;
      return part.replace(MD_COS_ROUTE_TOKEN, function (_m, words, route) {
        var r = MD_COS_ROUTE.exec(route);
        return r ? '<a class="cos-route" href="#/' + ['meetings', 'live', r[1]].map(encodeURIComponent).join('/') + '" data-cos-route="live-meeting">' + MD_COS_ROUTE_LABEL + '</a>' : words;
      });
    }).join('');
  }
  // Extract links from the answer itself. Code examples and image syntax are literal.
  // Protect the link tokens while the existing Markdown formatter escapes/styles the prose.
  function answerCitations(text, truncated) {
    var raw = String(text || ''), links = [], slots = [], fence = '';
    var prefix = '\uE000ref0:';
    for (var n = 1; raw.indexOf(prefix) >= 0; n++) prefix = '\uE000ref' + n + ':';
    var lines = raw.split('\n');
    var content = lines.map(function (line, index) {
      var boundary = /^\s*(`{3,}|~{3,})/.exec(line);
      if (boundary && (!fence || boundary[1][0] === fence[0] && boundary[1].length >= fence.length)) {
        fence = fence ? '' : boundary[1]; return line;
      }
      if (fence) return line;
      return line.replace(/(`+)[^`]*?\1|!?\[([^\]\n]+)\][ \t]*\((https?:\/\/(?:[^()\s<>]|\([^()\s<>]*\))+)\)|(https?:\/\/[^\s<>"'`]+)/gi,
        function (token, code, title, dest, bare, offset) {
          if (code || token[0] === '!') return token;
          if (bare && truncated && index === lines.length - 1 && offset + token.length === line.length) return token;
          var href = dest || bare, tail = '';
          if (bare) {
            href = href.replace(/[.,;:!?\]}]+$/, '');
            var opens = (href.match(/\(/g) || []).length, closes = (href.match(/\)/g) || []).length;
            while (closes > opens && href.endsWith(')')) { href = href.slice(0, -1); closes--; }
            tail = token.slice(href.length);
          }
          if (/[\u0000-\u0020\u007f\\"<>\u202a-\u202e\u2066-\u2069]/.test(href)) return token;
          var url;
          try { url = new URL(href); } catch (_e) { return token; }
          if (!/^https?:$/.test(url.protocol) || !url.hostname || url.username || url.password) return token;
          var link = { href: url.href, label: title || href, host: url.host };
          links.push(link);
          slots.push('<a class="cc-citation" href="' + esc(link.href) + '" target="_blank" rel="noopener noreferrer">' + esc(link.label) + '</a>');
          return prefix + (slots.length - 1) + '\uE001' + tail;
        });
    }).join('\n');
    return { links: links, html: function (render) {
      return (render || md)(content).replace(new RegExp(prefix + '(\\d+)\uE001', 'g'), function (_m, n) { return slots[Number(n)]; });
    } };
  }
  function md(text, answerLinks) {
    if (answerLinks) return answerCitations(text, answerLinks === 'preview').html();
    var fence = false;
    return esc(text).split('\n').map(function (line) {
      // A fence line opens or closes a block whose lines keep any route token as written.
      var fenceLine = /^\s*(```|~~~)/.test(line);
      if (fenceLine) fence = !fence;
      var l = line
        .replace(/`([^`\n]+)`/g, '<code>$1</code>')
        .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
      if (!fence && !fenceLine) l = mdRoutes(l);
      if (/^#{1,4}\s+/.test(l)) return '<strong>' + l.replace(/^#{1,4}\s+/, '') + '</strong>';
      if (/^&gt;\s?/.test(l)) return '<span class="quote">' + l.replace(/^&gt;\s?/, '') + '</span>';
      if (/^\s*[-*]\s+/.test(l)) return l.replace(/^(\s*)[-*]\s+/, '$1• ');
      return l;
    }).join('\n');
  }
  // 7.0.113 (compact reply box): the round send button's icon follows its word, which every writer keeps setting as
  // before (Send, Queue, Queue message, Queue with files, Uploading...): data-act 'queue' when the word starts with
  // Queue, else 'send'. Read now and on every change of the word, so no writer has to know about it.
  function sendActOf(btn) { return /^\s*queue/i.test(String(btn && btn.textContent || '')) ? 'queue' : 'send'; }
  function sendActSync(btn) {
    if (!btn || !btn.setAttribute) return;
    var put = function () { var a = sendActOf(btn); if (btn.getAttribute('data-act') !== a) btn.setAttribute('data-act', a); };
    put();
    if (btn.__actWatch || typeof MutationObserver !== 'function') return;
    btn.__actWatch = new MutationObserver(put);
    btn.__actWatch.observe(btn, { childList: true, characterData: true, subtree: true });
  }
  function plain(text) { return String(text == null ? '' : text).replace(/\*\*|`/g, '').replace(/^#{1,4}\s+/, ''); }
  // ── BEGIN harness text strip (7.0.109) ──
  // Duo review 2026-11-29, screenshot 17: a COS thread note read 'A session asked "<system-reminder> Linked sessions now
  // (status, not an instruction): d4-control-..."': text the agent's harness wraps around a turn, cut at the note's 160
  // characters before its closing tag. For display only (the stored record keeps every word): whole blocks go; an
  // opening tag whose close was cut off takes the rest of the line with it; a line that starts inside a block (a tag
  // cut at the start, such as 'reminder>') loses everything up to that block's close, or all of it; stray tags and a tag
  // cut at the very end go. Never the person's own words in a user_query.
  var HARNESS_TAGS = 'system-reminder|relevant-memories|task-notification|cache-health|daily-bulletin|cos-alarms|device-handoff|memory-stored|local-command-stdout|local-command-stderr|command-name|command-message|command-args';
  // 7.0.111 (Codex 7.0.110 #4) and 7.0.112 (Codex re-review): blocks are matched by their own tag, nested or not, and a
  // note clipped anywhere never shows words from inside a block. Two rules, both on the side of hiding:
  // - A close that matches no opening tag in the line means the line began inside that block (it was clipped there), so
  //   everything before the LAST such close goes. So does a line that starts with the end of a tag's name ('eminder>',
  //   'on>', '</command-name>'): it began inside a block; with no unmatched close after it, all of it goes.
  // - After that, one pass with a stack of open tags: words show only outside every block, a close ends the innermost
  //   open block of its own tag, and a block still open at the end (its close clipped off) takes the rest with it.
  // A line clipped inside a block that shows no tag at all cannot be told from ordinary words, and is shown.
  var HARNESS_TAG = new RegExp('<(\\/?)(' + HARNESS_TAGS + ')\\b[^>]*>', 'gi');
  var HARNESS_TAG_LIST = HARNESS_TAGS.split('|');
  var HARNESS_LEAD = /^\s*(<\/?)?([a-z_-]*)>/i;
  /** The length of a leading tag fragment (the end of a harness tag's name and its '>'), or 0. A whole opening tag is not one. */
  function harnessLead(t) {
    var m = HARNESS_LEAD.exec(t);
    if (!m) return 0;
    var name = m[2].toLowerCase();
    if (m[1] === '<') return 0;   // a whole opening tag ('<system-reminder>'), or not a harness tag at all
    if (m[1] === '</') return HARNESS_TAG_LIST.indexOf(name) >= 0 ? m[0].length : 0;
    return name && HARNESS_TAG_LIST.some(function (tag) { return tag.slice(-name.length) === name; }) ? m[0].length : 0;
  }
  function harnessStrip(text) {
    var t = String(text == null ? '' : text);
    if (t.indexOf('>') < 0 && t.indexOf('<') < 0) return t;
    var lead = harnessLead(t), from = lead, stack = [], m;
    // Rule one: the clipped prefix, through the last close that matches nothing opened in the line.
    HARNESS_TAG.lastIndex = lead;
    while ((m = HARNESS_TAG.exec(t))) {
      var tag = m[2].toLowerCase();
      if (!m[1]) { stack.push(tag); continue; }
      var j = stack.lastIndexOf(tag);
      if (j >= 0) stack.length = j; else { from = m.index + m[0].length; stack.length = 0; }
    }
    if (lead && from === lead) return '';   // began inside a block that never closes in the line
    // A close cut off at the very end ('... words </system-re…') with nothing open before it closes a block that began
    // before the line: it is the last unmatched close, so all of it goes.
    var cutClose = /<\/([a-z][a-z_-]*)?…?\s*$/i.exec(t);
    if (cutClose && cutClose.index >= from && !stack.length && (!cutClose[1] || HARNESS_TAG_LIST.some(function (tg) { return tg.indexOf(cutClose[1].toLowerCase()) === 0; }))) return '';
    // Rule two: the rest, block by block.
    var open = [], out = '', at = from;
    HARNESS_TAG.lastIndex = from;
    while ((m = HARNESS_TAG.exec(t))) {
      if (!open.length) out += t.slice(at, m.index);
      at = m.index + m[0].length;
      var name = m[2].toLowerCase();
      if (!m[1]) { if (!open.length) out += ' '; open.push(name); continue; }
      var i = open.lastIndexOf(name);
      if (i >= 0) open.length = i;   // its block ends, with any block opened inside it
      out += ' ';
    }
    if (!open.length) out += t.slice(at);
    t = out;
    // A tag cut at the very end ('... <system-remi…', '... <…'): only when what is left starts one of these tags.
    var tail = /<\/?([a-z][a-z_-]*)?…?\s*$/i.exec(t);
    if (tail && (!tail[1] || HARNESS_TAG_LIST.some(function (tg) { return tg.indexOf(tail[1].toLowerCase()) === 0; }))) t = t.slice(0, tail.index);
    return t.replace(/\s+/g, ' ').trim();
  }
  // ── END harness text strip ──
  // 7.0.5: a COS answer is written for the G2 lens as plain text, so a numbered list arrives inline ("...for me: 1. Prep
  // before each meeting. 2. Catching conflicts early. 3. ..."), one long paragraph on the phone. Before md() draws a COS
  // answer (the chat card, the Messages reader), each run of inline items 1, 2, 3 in order goes on its own line under
  // its lead-in. Only whitespace changes: every character of the answer stays. The lens and the stored text never see it.
  // Conservative: text with any Markdown structure is left alone; a marker counts only after a sentence end (". " ": "
  // "? " "! ") and never inside a code, bold or italic span; fewer than two items, or numbers out of order, are not a list;
  // words after the last item stay in it, except a short "Label:" sentence followed by a new 1, which starts the next list.
  // 7.0.7 (final QA W1): a new line never starts with what a renderer reads as a block. A "Label:" that starts with one
  // stays on the line before it, and a list whose item starts with one is left as it is (never half a list).
  var LA_STRUCTURED = /^[ \t]*(?:[-*+][ \t]|\d{1,3}[.)][ \t]|#|>|\|)|\n[ \t]*\n|```|~~~/m;
  var LA_MARK = /([.:?!]["'”’)]?)([ \t]+)([1-9]\d?)\.(?=[ \t]+\S)/g;
  var LA_END = /[.?!]["'”’)]?([ \t]+)/g;
  // Spans no cut may enter. Each kind is found on its own, as its renderer finds it, and a cut is refused inside any of
  // them: md()'s own `code` and **bold** (never empty, no star inside bold), and for the Mac's inline Markdown *italic*,
  // __bold__ and _italic_, each opening on a non-space and closing after one, on one line ("2 * 3" and a lone "*" are
  // not spans). A word's own underscores (max_tokens, top_p) are matched first, so they never open a span. A link holds
  // no whitespace, and only whitespace is ever replaced, so a link is never cut.
  var LA_GUARD = /`[^`\n]+`/g;
  var LA_BOLD = /\*\*[^*\n]+\*\*/g;
  var LA_STAR = /\*(?!\*)\S(?:[^*\n]*(?!\*)\S)?\*/g;
  var LA_UNDER = /[A-Za-z0-9]_+|__(?!_)\S(?:[^_\n]*(?!_)\S)?__(?![A-Za-z0-9])|_(?!_)\S(?:[^_\n]*(?!_)\S)?_(?![A-Za-z0-9])/g;
  var LA_SPANS = [LA_GUARD, LA_BOLD, LA_STAR, LA_UNDER];
  // What a line may not start with when a cut makes it start (md() here; the Mac's COSMarkdownParser also reads
  // "[Speaker]:" lines and "<details>"): a heading, quote, bullet or table row, a "[" or "<", or a number list marker.
  var LA_BLOCK_START = /[ \t]*(?:[\-#>*+|<\[]|\d+[.)])/y;
  // What an item's own words may not start with: a heading, a quote, or a Mac task box ("1. [x] done").
  var LA_ITEM_START = /[ \t]*(?:[#>]|\[[ xX]\])/y;
  var LA_LABEL_MAX = 100;
  // Does `re` (sticky) match at `at` in `line`?
  function laAt(re, line, at) { re.lastIndex = at; return re.test(line); }
  function structureLensAnswer(text) {
    var s = text == null ? '' : String(text);
    if (s.indexOf('. ') < 0 || LA_STRUCTURED.test(s)) return s;
    var lines = s.split('\n'), out = [], changed = false;
    for (var i = 0; i < lines.length; i++) {
      var r = laLine(lines[i]);
      if (r !== lines[i]) changed = true;
      // A line that became a list ends with a blank line before whatever follows it.
      out.push(r !== lines[i] && i < lines.length - 1 ? r + '\n' : r);
    }
    return changed ? out.join('\n') : s;
  }
  function laLine(line) {
    var kinds = [], m;
    for (var g = 0; g < LA_SPANS.length; g++) {
      var re = LA_SPANS[g], starts = [], ends = [];
      re.lastIndex = 0;
      while ((m = re.exec(line))) { starts.push(m.index); ends.push(m.index + m[0].length); }
      if (starts.length) kinds.push([starts, ends]);
    }
    // Inside a span of any kind? One kind's spans are in order and never overlap: binary search each.
    var guarded = function (at) {
      for (var k = 0; k < kinds.length; k++) {
        var st = kinds[k][0], en = kinds[k][1], lo = 0, hi = st.length - 1;
        while (lo <= hi) { var mid = (lo + hi) >> 1; if (st[mid] > at) hi = mid - 1; else if (en[mid] <= at) lo = mid + 1; else return true; }
      }
      return false;
    };
    var marks = [];
    LA_MARK.lastIndex = 0;
    while ((m = LA_MARK.exec(line))) {
      var ws = m.index + m[1].length, at = ws + m[2].length;
      if (guarded(m.index) || guarded(at)) continue;
      marks.push({ colon: m[1].charAt(0) === ':', ws: ws, at: at, body: at + m[3].length + 1, n: Number(m[3]) });
    }
    // Runs of 1, 2, 3 in order; two items or more make a list.
    var runs = [], cur = [];
    for (var k = 0; k < marks.length; k++) {
      var c = marks[k];
      if (cur.length && c.n === cur[cur.length - 1].n + 1) { cur.push(c); continue; }
      if (cur.length >= 2) runs.push(cur);
      cur = c.n === 1 ? [c] : [];
    }
    if (cur.length >= 2) runs.push(cur);
    var cuts = [], prevEnd = 0, lists = 0;
    for (var q = 0; q < runs.length; q++) {
      var run = runs[q], first = run[0];
      // After a list, only a "Label:" lead-in starts another; anything else stays in the last item.
      if (lists && !first.colon) continue;
      // An item whose words start a block leaves its whole list as it is; it still counts as a list, so the words after
      // it stay in its last item.
      var clean = true;
      for (var j = 0; j < run.length; j++) if (laAt(LA_ITEM_START, line, run[j].body)) { clean = false; break; }
      if (clean) {
        if (first.colon) {
          // The lead-in is the "Label:" sentence: it gets its own line when it is short and does not start a block.
          var from = -1, to = -1, e;
          LA_END.lastIndex = prevEnd;
          while ((e = LA_END.exec(line)) && e.index + e[0].length < first.ws) {
            if (!guarded(e.index)) { to = e.index + e[0].length; from = to - e[1].length; }
          }
          if (from >= 0 && first.ws - to <= LA_LABEL_MAX && !laAt(LA_BLOCK_START, line, to)) cuts.push([from, to, '\n\n']);
        }
        cuts.push([first.ws, first.at, '\n\n']);
        for (var r2 = 1; r2 < run.length; r2++) cuts.push([run[r2].ws, run[r2].at, '\n']);
      }
      prevEnd = run[run.length - 1].body;   // after the last item's own "5.", which is not a sentence end
      lists++;
    }
    if (!cuts.length) return line;
    var res = '', pos = 0;
    for (var x = 0; x < cuts.length; x++) { res += line.slice(pos, cuts[x][0]) + cuts[x][2]; pos = cuts[x][1]; }
    return res + line.slice(pos);
  }
  // Markdown pipe tables (Duo tables). Every pane that draws one asks tableFit how far each column may shrink. Cells
  // wrap only at spaces (CSS: overflow-wrap break-word, so a column is never narrower than its longest word), a column
  // whose text is longer than TF_MIN_CH keeps at least that many characters, a first column of short labels stays on
  // one line, and a long first column gets a fixed width and wraps at words. Only a token of TF_LONG or more characters
  // (a URL, a hash) may break inside. A table wider than its box scrolls inside it (CSS .tf-wrap), first column sticky.
  var TF_LONG = 25, TF_MIN_CH = 10, TF_KEY_WORDS = 3, TF_KEY_CHARS = 28, TF_FIRST_MIN = 14, TF_FIRST_MAX = 26;
  var TF_LONG_RE = new RegExp('[^\\s<>]{' + TF_LONG + ',}', 'g');
  function tfText(cell) {
    return String(cell == null ? '' : cell).replace(/<[^>]*>/g, '').replace(/&(?:amp|lt|gt|quot|#39);/g, '_')
      .replace(/\[([^\]\n]*)\]\([^)\s]*\)/g, '$1').replace(/\*\*|__|~~|`/g, '').replace(/\s+/g, ' ').trim();
  }
  function tfLong(html) {
    return String(html).split(/(<[^>]*>)/).map(function (part) {
      return part.charAt(0) === '<' ? part : part.replace(TF_LONG_RE, function (t) { return '<span class="tf-long">' + t + '</span>'; });
    }).join('');
  }
  // rows: every row of raw cell text, the header row first when there is one.
  function tableFit(rows) {
    rows = (rows || []).filter(Array.isArray);
    var n = rows.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
    var key = n > 1 && rows.length > 0 && rows.every(function (r) {
      var t = tfText(r[0]);
      return t.length <= TF_KEY_CHARS && (t ? t.split(' ').length : 0) <= TF_KEY_WORDS;
    });
    var cols = [];
    for (var k = 0; k < n; k++) {
      var len = rows.reduce(function (m, r) { return Math.max(m, tfText(r[k]).length); }, 0);
      if (k === 0 && key) cols.push({ min: 0, width: 0 });
      else if (k === 0 && n > 1) cols.push({ min: Math.min(len, TF_FIRST_MIN), width: Math.min(len, TF_FIRST_MAX) });
      else cols.push({ min: Math.min(len, TF_MIN_CH), width: 0 });
    }
    return {
      key: key, cols: cols,
      tableClass: 'tf' + (key ? ' tf-key' : ''),
      // The first row's cells carry each column's floor (an inner block's min-width counts in every engine's table
      // sizing) and the first column's width; later rows only get their long tokens marked.
      width: function (k, first) { var c = cols[k]; return first && c && c.width ? 'width:' + c.width + 'ch' : ''; },
      cell: function (k, html, first) {
        var c = cols[k], body = tfLong(html);
        return first && c && c.min >= 3 ? '<span class="tf-min" style="min-width:' + c.min + 'ch">' + body + '</span>' : body;
      }
    };
  }
  var WORDS = ['No', 'One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven', 'Eight', 'Nine', 'Ten'];
  function countWord(n, lower) { var w = n >= 0 && n <= 10 ? WORDS[n] : String(n); return lower ? w.toLowerCase() : w; }
  function plural(n, one, many) { return n === 1 ? one : many; }
  function toDate(v) {
    if (v == null || v === '') return null;
    var d = typeof v === 'number' || /^\d{10,}$/.test(String(v)) ? new Date(Number(v)) : new Date(v);
    return isNaN(d.getTime()) ? null : d;
  }
  function ago(v) {
    var d = toDate(v); if (!d) return '';
    var s = Math.max(0, (Date.now() - d.getTime()) / 1000);
    if (s < 60) return 'now';
    if (s < 3600) return Math.round(s / 60) + ' min';
    if (s < 86400) return Math.round(s / 3600) + ' h';
    if (s < 172800) return 'Yesterday';
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }
  function span(v) {
    var d = toDate(v); if (!d) return '';
    var m = Math.max(1, Math.round((Date.now() - d.getTime()) / 60000));
    if (m < 60) return m + ' min';
    var h = Math.floor(m / 60);
    return h < 48 ? h + ' h' : Math.round(h / 24) + ' days';
  }
  function clock(d) { return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }); }
  function dayWord(d) {
    var today = new Date(); var t0 = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
    var diff = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime() - t0) / 86400000);
    if (diff === 0) return 'today';
    if (diff === 1) return 'tomorrow';
    return d.toLocaleDateString(undefined, { weekday: 'long' });
  }
  // 6.99.30 (design QA): a day in a row, in plain words: "Today", else "Nov 7" ("Nov 7, 2025" in another year). Takes
  // a YYYY-MM-DD (a meeting's date, read as that calendar day, never shifted by time zone) or a Date. Anything else comes
  // back as it was.
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function plainDay(v, now) {
    var y, m, d;
    if (v instanceof Date && isFinite(v.getTime())) { y = v.getFullYear(); m = v.getMonth(); d = v.getDate(); }
    else { var p = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v == null ? '' : v)); if (!p) return v == null ? '' : String(v); y = +p[1]; m = +p[2] - 1; d = +p[3]; }
    if (m < 0 || m > 11 || d < 1 || d > 31) return String(v);
    var n = now || new Date();
    if (y === n.getFullYear() && m === n.getMonth() && d === n.getDate()) return 'Today';
    return MONTHS[m] + ' ' + d + (y === n.getFullYear() ? '' : ', ' + y);
  }
  var PROVIDERS = { claude: 'Claude Code', codex: 'Codex', cursor: 'Cursor', glasses: 'Glasses', cos: 'COS' };
  function providerLabel(p) { return PROVIDERS[p] || (p ? p.charAt(0).toUpperCase() + p.slice(1) : 'Session'); }
  function badge(p) { var cls = PROVIDERS[p] ? (p === 'cos' ? 'glasses' : p) : 'work'; return '<span class="badge ' + esc(cls) + '">' + esc(providerLabel(p)) + '</span>'; }
  var DOMAINS = { quilt: 'Quilt', sprocket_rocket: 'Sprocket Rocket', hermit_crabs: 'Hermit Crabs', personal: 'Personal' };
  function domainLabel(d) { return DOMAINS[d] || d || ''; }
  function sessionTitle(s) {
    var t = s.display_label || s.custom_title || s.title || s.first_prompt || '';
    t = plain(t).replace(/\s+/g, ' ').trim();
    return t || 'Untitled session';
  }
  function splitSessionId(provider, id) {
    var raw = String(id || '');
    var m = /^(claude|codex|cursor):(.+)$/.exec(raw);
    return m ? { provider: m[1], id: m[2] } : { provider: provider || 'claude', id: raw };
  }
  function skeletonRows(n) {
    var out = '';
    for (var i = 0; i < n; i++) out += '<div class="skel-row"><div class="skeleton" style="width:' + (62 + (i * 13) % 30) + '%"></div><div class="skeleton" style="width:' + (30 + (i * 7) % 25) + '%"></div></div>';
    return '<div class="list">' + out + '</div>';
  }
  function emptyBox(title, body) { return '<div class="list"><p class="empty"><strong>' + esc(title) + '</strong>' + esc(body || '') + '</p></div>'; }
  var toastTimer = null;
  function toast(text) {
    var el = $('toast'); el.textContent = text; el.classList.remove('hidden');
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { el.classList.add('hidden'); }, 3200);
  }
  function setStatus(el, text, isError) { if (!el) return; el.textContent = text || ''; el.classList.toggle('error', !!isError); }
  // 7.0.29 (lead F2): an empty session reply box is as tall as its placeholder, so a placeholder that wraps (the rail's
  // width at 382 px wraps "Message this session (not an answer)") is never cut off. Only #session-input; where the
  // placeholder fits on one line the height is the same as before.
  // 7.0.110 audit A10: where the browser sizes a text box to its content (field-sizing, Safari 26.2), a box with words in
  // it grows in CSS with no per-key 'auto' then scrollHeight then height pass, which twitched a line as it collapsed and
  // came back. An empty box still takes its placeholder's height here: whether WebKit counts a placeholder in that size
  // is not verified, and the 7.0.29 two-line placeholder depends on it. The caps stay the CSS max-heights.
  var FIELD_SIZING = (function () { try { return !!(window.CSS && CSS.supports && CSS.supports('field-sizing', 'content')); } catch (_e) { return false; } })();
  function autoGrow(ta) {
    if (FIELD_SIZING && ta.value && ta.classList) { ta.classList.add('fs-content'); if (ta.style.height) ta.style.height = ''; return; }
    if (ta.classList) ta.classList.remove('fs-content');
    ta.style.height = 'auto';
    var h = ta.scrollHeight;
    if (!ta.value && ta.id === 'session-input' && ta.placeholder) h = Math.max(h, placeholderHeight(ta, ta.placeholder));
    ta.style.height = Math.min(h, 140) + 'px';
  }
  // 7.0.29 (lead F2): with the rail at 382 px, "Message this session (not an answer)" wraps; with the keyboard up the box
  // is capped under two lines, so the second line would be cut. Where the long words would wrap in the box's width, the
  // box says the short form instead; checked again when the width changes (railSync). Elsewhere the words are as before.
  function sxPlaceholderFit(box) {
    if (!box || !box.setAttribute || !box.phLong) return;
    var ph = box.phLong;
    if (box.phShort) { var one = placeholderHeight(box, 'M'), two = placeholderHeight(box, box.phLong); if (one > 0 && two > one + 2) ph = box.phShort; }
    if (!box.getAttribute || box.getAttribute('placeholder') !== ph) box.setAttribute('placeholder', ph);
    if (!box.value && box.style) autoGrow(box);
  }
  // The placeholder's height in a hidden copy of the box: same width, font, padding and line height. The box's own value
  // is never touched (setting it would drop its undo history and move the caret).
  var PH_PROBE = null;
  function placeholderHeight(ta, text) {
    try {
      if (typeof getComputedStyle !== 'function' || !document.body || !ta.getBoundingClientRect) return 0;
      var cs = getComputedStyle(ta), w = ta.getBoundingClientRect().width;
      if (!(w > 0)) return 0;
      var c = PH_PROBE;
      if (!c) { c = PH_PROBE = document.createElement('textarea'); c.setAttribute('aria-hidden', 'true'); c.tabIndex = -1; c.rows = 1; }
      c.style.cssText = 'position:absolute;left:-9999px;top:0;visibility:hidden;height:auto;min-height:0;max-height:none;overflow:hidden;resize:none;border:0;' +
        'box-sizing:' + cs.boxSizing + ';width:' + w + 'px;padding:' + cs.paddingTop + ' ' + cs.paddingRight + ' ' + cs.paddingBottom + ' ' + cs.paddingLeft + ';' +
        'font:' + cs.font + ';letter-spacing:' + cs.letterSpacing + ';line-height:' + cs.lineHeight + ';white-space:' + cs.whiteSpace + ';word-break:' + cs.wordBreak + ';';
      c.value = text;
      if (c.parentNode !== document.body) document.body.appendChild(c);
      return c.scrollHeight;
    } catch (_e) { return 0; }
  }

  // ── API ─────────────────────────────────────────────────
  // 7.0.29 R1 (Q1 FIX 1): a write on its way to the Mac (a send, a save). theme.js's restyle check asks window.CosBusy
  // before it reloads the page, so a reload never lands on a message in flight.
  var WRITES = { n: 0 };
  function writeStart(method) {
    if (!method || method === 'GET') return function () {};
    WRITES.n++;
    var once = false;
    return function () { if (!once) { once = true; WRITES.n = Math.max(0, WRITES.n - 1); } };
  }
  if (typeof window === 'object' && window) window.CosBusy = function () { return WRITES.n > 0 || !!(typeof state === 'object' && state && state.reading && state.reading.sending); };
  // 7.0.33 A8 (Anand round 2, slide 19): an answer that is only a machine code ("cos_pipeline_not_configured") is never
  // put on screen as is. Known codes get plain words that say what to do; any other bare code gets one plain sentence.
  // err.code keeps the code, so a pane can still tell them apart.
  var NOT_SET_UP = 'This part of COS is not set up on this Mac, so there is nothing to show here. Nothing is broken.';
  // When trying again does not help, the next step: COS Control's menu restarts the server.
  var STILL = ' If it keeps happening, restart COS from the COS Control menu on your Mac.';
  var PLAIN_CODES = {
    cos_pipeline_not_configured: NOT_SET_UP, pipeline_missing: NOT_SET_UP,
    // Q1: a scripts folder is set (COS_SCRIPTS_DIR) but COS cannot run it: a broken setup, not a missing feature.
    bridge_missing: 'COS on your Mac is set to use a scripts folder it cannot run, so this cannot be read. Check the COS_SCRIPTS_DIR setting on your Mac, then restart COS from the COS Control menu.',
    task_runtime_unavailable: 'Work is not set up on this Mac yet. Open COS Control on your Mac to finish setting it up.',
    unknown_command: 'COS on your Mac is older than this page. Update it from COS Control on your Mac.',
    bridge_error: 'COS on your Mac could not read this just now. Try again in a moment.' + STILL
  };
  function plainMessage(msg) {
    var m = String(msg || '').trim();
    if (!/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(m)) return msg;
    return PLAIN_CODES[m] || 'COS on your Mac could not do that just now. Try again in a moment.' + STILL;
  }
  function notSetUp(code) { return code === 'cos_pipeline_not_configured' || code === 'pipeline_missing'; }
  function api(path, opts) {
    var o = opts || {};
    var headers = { 'X-COS-Web': '1' };
    var body;
    if (o.body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(o.body); }
    // Reads give up after 20 s (a sleeping or busy Mac must not leave a reader on its skeleton
    // forever); a caller can pass timeoutMs. Writes wait unless they ask, so a slow save is not
    // reported as failed while it may still land.
    var method = o.method || 'GET';
    var limit = o.timeoutMs != null ? o.timeoutMs : (method === 'GET' ? API_READ_TIMEOUT_MS : 0);
    var ctrl = limit && window.AbortController ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, limit) : null;
    var sentAt = Date.now(), writeDone = typeof writeStart === 'function' ? writeStart(method) : function () {};
    return fetch(path, { method: method, headers: headers, credentials: 'same-origin', body: body, signal: ctrl ? ctrl.signal : undefined }).then(function (res) {
      // Blob bodies keep their deadline after headers: a stalled download must release its queue slot.
      if (timer && o.responseType !== 'blob') clearTimeout(timer);
      sxNoteClock(res, sentAt);
      noteServer(true);
      // A request that renewed this browser's sign-in says so (lib/api-auth.ts): `<new expiry> <30-day cap>`.
      var renewedTo = res.headers && typeof res.headers.get === 'function' ? res.headers.get('X-COS-Web-Session') : null;
      if (renewedTo && typeof signinRemember === 'function') { var rt = String(renewedTo).split(' '); signinRemember({ expiresAt: rt[0], renewUntil: rt[1] }); }
      if (res.status === 401 && path.indexOf('/api/web-session/') !== 0) {
        // 7.0.108: a 401 is not a sign-out until the sign-in itself says so (webSignedOut, below).
        return (typeof webSignedOut === 'function' ? webSignedOut() : Promise.resolve(true)).then(function (out) {
          if (!out) throw stillSignedInError(path);
          showAuth(typeof signinLapsedCopy === 'function' && signedInOnce() ? signinLapsedCopy() : undefined); var gone = new Error('Signed out. Connect this browser again.'); gone.status = 401; throw gone;
        });
      }
      if (o.responseType === 'blob' && res.ok) return res.blob();
      return res.text().then(function (text) {
        var data = {};
        try { data = text ? JSON.parse(text) : {}; } catch (_e) { data = {}; }
        if (!res.ok) {
          var msg = (data && (data.message || (data.error && data.error.message) || data.error)) || ('The server answered ' + res.status + '.');
          var err = new Error((typeof plainMessage === 'function' ? plainMessage : String)(typeof msg === 'string' ? msg : 'The server answered ' + res.status + '.'));
          err.status = res.status;
          // The machine-readable reason, so a pane can say the right thing for a refusal whose
          // body carries a code and no sentence (for example work-intake's {error: {code}}).
          var code = data && ((data.error && typeof data.error === 'object' && data.error.code) || data.code || data.reason || (typeof data.error === 'string' ? data.error : ''));
          if (code) err.code = String(code);
          throw err;
        }
        return data;
      });
    }).then(function (value) {
      if (timer) clearTimeout(timer);
      writeDone();
      return value;
    }, function (err) {
      if (timer) clearTimeout(timer);
      writeDone();
      if (err && err.name === 'AbortError' && ctrl && ctrl.signal.aborted) {
        // 6.99.32 (QA 6.99.30 canary W1): a read the Mac never answered in time means it is not answering. A write has
        // no deadline unless its caller set one, and a slow save is not a Mac that went away, so only reads say so.
        if (method === 'GET' && !(SERVER.lastUpAt >= sentAt)) noteServer(false);
        var late = new Error('Your Mac did not answer in ' + Math.round(limit / 1000) + ' seconds. Check that it is awake, then try again.');
        late.code = 'timeout'; throw late;
      }
      // 6.99.30: the browser's own words for a request that never reached the Mac ("Failed to fetch" in Chrome and
      // Comet, "Load failed" in Safari, "NetworkError..." in Firefox) never reach the page. Anything with no status
      // that is not a timeout or an abort the caller asked for is the Mac out of reach, said once, here.
      if (err && err.status == null && !err.code && err.name !== 'AbortError') { noteServer(false); throw unreachableError(err); }
      throw err;
    });
  }
  var API_READ_TIMEOUT_MS = 20000;
  // ── BEGIN sign-in recheck (7.0.108) ──
  // One check for every 401 from a route other than the sign-in's own (api() and apiAnswer()). A refusal is not always a
  // sign-out: a browser on this Mac (Safari, the iOS Simulator) is signed in, yet the phone-approval routes refuse it.
  // So ask the sign-in itself. Only "not signed in", a status read that fails, or one that does not parse signs the page
  // out, exactly as before. 401s that arrive together share one read.
  var SIGNIN_RECHECK = { p: null, at: 0, ms: 2000 };
  function webSignedOut() {
    var now = Date.now();
    if (SIGNIN_RECHECK.p && now - SIGNIN_RECHECK.at >= 0 && now - SIGNIN_RECHECK.at < SIGNIN_RECHECK.ms) return SIGNIN_RECHECK.p;
    SIGNIN_RECHECK.at = now;
    SIGNIN_RECHECK.p = fetch('/api/web-session/status', { method: 'GET', headers: { 'X-COS-Web': '1' }, credentials: 'same-origin', cache: 'no-store' })
      .then(function (res) { return res && res.ok ? res.json() : null; })
      .then(function (st) { return !(st && st.authenticated === true); }, function () { return true; });
    return SIGNIN_RECHECK.p;
  }
  var STILL_SIGNED_IN_COPY = 'COS on your Mac did not allow that from this browser. You are still signed in.';
  var APPROVALS_HERE_COPY = 'Phone approvals are not available in a browser on this Mac. Use your phone.';
  // The one call fails, quietly and honestly; the page stays. Status 403 so panes that stop on 401 keep going.
  function stillSignedInError(path) {
    var err = new Error(String(path || '').indexOf('/api/web-key/') === 0 ? APPROVALS_HERE_COPY : STILL_SIGNED_IN_COPY);
    err.status = 403; err.code = 'refused_signed_in'; err.signedIn = true;
    return err;
  }
  // ── END sign-in recheck ──

  // ── what every request learns about the Mac (6.99.30) ──
  // api() above and apiAnswer() (the Sessions reader's transport) share these; they sit here, between api() and the
  // state, so a test that loads api() alone has them.
  // 6.99.30: the one sentence for a request that never reached the Mac (api() and apiAnswer() below, and the panes with
  // their own fetch: COSWeb.unreachableCopy). Never the browser's own "Failed to fetch" or "Load failed".
  var UNREACHABLE_COPY = 'Could not reach COS on your Mac. Check that it is awake and on Tailscale, then try again.';
  function unreachableError(cause) { var e = new Error(UNREACHABLE_COPY); e.code = 'unreachable'; e.cause = cause; return e; }

  // 6.99.30 (QA: clock skew): the Mac's clock, as this page's offset from it. The session card's one state (sxTruth)
  // weighs the Mac's own times (state_since, a row's activity) against moments this page stamped with its own clock (a
  // gate answer, a Stop). A phone a minute behind made every Mac time look a minute newer, so a stale Idle beat a
  // Working the page had just been told about. Each answer's Date header (whole seconds, read at the midpoint of the
  // request) gives the offset; the answer with the shortest round trip in the last ten minutes wins, so one slow answer
  // never moves it. Zero until the first answer. A missing or unreadable header changes nothing.
  var SX_CLOCK = { skew: 0, rtt: Infinity, at: 0 };
  var SX_CLOCK_KEEP_MS = 600000;
  function sxNoteClock(res, sentAt) {
    var got = Date.now(), h = null;
    try { h = res && res.headers && typeof res.headers.get === 'function' ? res.headers.get('date') : null; } catch (_e) { h = null; }
    var server = h ? Date.parse(h) : NaN;
    if (!isFinite(server) || typeof sentAt !== 'number') return;
    var rtt = Math.max(0, got - sentAt);
    // The header drops the milliseconds: on average the Mac's moment is half a second after the stamped second.
    var skew = Math.round(server + 500 - (sentAt + rtt / 2));
    if (rtt <= SX_CLOCK.rtt || got - SX_CLOCK.at > SX_CLOCK_KEEP_MS) { SX_CLOCK.skew = skew; SX_CLOCK.rtt = rtt; SX_CLOCK.at = got; }
  }
  // 6.99.30 (QA: "Server connected" stayed green for five minutes after the Mac went away): every request says whether
  // the Mac answered. A request that never reached it marks it down; any HTTP answer, whatever its status, marks it up.
  // QA 6.99.30 (Skeptic): never a 502. Nothing sits in front of the Mac (direct HTTPS over Tailscale) and COS sends its
  // own 502s (an unsupported Memories workspace, a bad Meetings Ask answer), so a 502 flapped the rail, the question
  // cards and an open sheet down and up again. The rail's server line, Today's sheet and the question cards hear each change at once
  // (COSWeb.onServer). null until the first answer.
  // lastUpAt (6.99.32, QA Skeptic W-2): when the Mac last answered anything, on this page's clock. A read that timed out
  // marks it down only if nothing has answered since that read went out (a slow image whose headers already came, a busy
  // Mac whose question poll keeps answering), so a slow but alive Mac never flaps.
  var SERVER = { up: null, hooks: [], lastUpAt: 0 };
  function noteServer(up) {
    up = !!up;
    if (up) SERVER.lastUpAt = Date.now();
    if (SERVER.up === up) return;
    SERVER.up = up;
    SERVER.hooks.slice().forEach(function (fn) { try { fn(up); } catch (err) { console.error(err); } });
  }

  /** This page's moment `t` (its own Date.now()) on the Mac's clock. */
  function sxServerTime(t) { return t == null ? t : t + SX_CLOCK.skew; }

  // ── state ───────────────────────────────────────────────
  var state = {
    pane: 'today', serverName: '', tailnetUrl: '',
    sessions: [], sessionsMode: 'words', workTasks: [], workOpenStages: { complete: false },
    stream: null, lastLoad: {}, livePoll: null
  };
  // ── Mac reachability and sign-in lifetime (W1, 7.0.x): audit 02 F2, F3, F23 ──
  // F3: with no offline shell (that needs a service worker, so HTTPS), an open page says plainly when the Mac stops answering,
  // when it last heard from it, and offers Retry, instead of spinners. Retry asks GET /api/health (public, no state) and then
  // reloads the pane on screen. While the Mac is down it asks again every 30 s, only while the page is visible.
  // F2: a sign-in lasts 7 days and, since 7.0.x, renews while in use up to 30 days (lib/web-session-auth.ts). Status and the
  // login answer carry this browser's own expiresAt; within a day of it the page says when it ends and how to sign in again.
  // Sign-in (7.0.x, Miles 2026-11-09 "Renew while in use, 30-day cap"): `ends` is this cookie's expiry, `cap` the latest a
  // renewal can reach (30 days from the first sign-in). A server without renewal sends no cap: then the cookie's end is the end.
  var CONN = { timer: null, retrying: false, signin: null, hideFor: 0, lapsed: false };
  var CONN_RETRY_MS = 30000, SIGNIN_WARN_MS = 24 * 3600000, SIGNIN_STORE = 'cos.web.signinEnds';
  // The build after 7.0.43 (folded reader item 3, F1's scope): on a folded phone's session reader the conversation area is
  // about 110 px, so the sign-in line (56 px plus its gap) shows there only in the last 2 hours before the end; Today and
  // the other panes keep the 24-hour notice. The Mac-not-answering line is not affected: Submit waits on it.
  // 7.0.51 (lead 07:3x, Miles 07:08 "usable on unfolded duo"): any window under 620 px tall too, so the open Duo's reader
  // (951 x 539, conversation about 59 px) gets those 58 px back. A media list: either condition.
  var SIGNIN_WARN_READER_MS = 2 * 3600000, SIGNIN_FOLDED_MQ = '(max-width: 599px), (max-height: 619px)';
  function signinWarnMs() {
    try {
      var r = typeof parseRoute === 'function' ? parseRoute() : null;
      var reader = !!(r && r.pane === 'sessions' && r.args && r.args.length === 2);
      var folded = typeof matchMedia === 'function' && matchMedia(SIGNIN_FOLDED_MQ).matches;
      return reader && folded ? SIGNIN_WARN_READER_MS : SIGNIN_WARN_MS;
    } catch (_e) { return SIGNIN_WARN_MS; }
  }
  // Names the row, never the Settings page: that page was renamed in COS Control 0.5.387, and a phone may pair with either build.
  var SIGNIN_HOW = 'On your Mac, open COS Control Settings and choose Open COS on your phone. Or get a code from another signed-in browser, or from the COS Glasses app.';
  function connWhen(ms) {
    if (!ms) return '';
    var d = new Date(ms), same = new Date().toDateString() === d.toDateString();
    return same ? clock(d) : d.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + clock(d);
  }
  function signinRemember(info) {
    var ends = info && info.expiresAt ? Date.parse(info.expiresAt) : NaN, cap = info && info.renewUntil ? Date.parse(info.renewUntil) : NaN;
    // Q1: a signed-in answer with no expiry (the token, or an older server) leaves nothing to warn about.
    if (info && info.authenticated === true && !info.expiresAt) {
      CONN.signin = null;
      try { localStorage.removeItem(SIGNIN_STORE); } catch (e) { /* nothing kept */ }
      return;
    }
    if (!isFinite(ends) || ends <= 0) return;
    CONN.signin = { ends: ends, cap: isFinite(cap) && cap >= ends ? cap : 0 };
    try { localStorage.setItem(SIGNIN_STORE, JSON.stringify(CONN.signin)); } catch (e) { /* the notice still works for this page */ }
    if (typeof connPaint === 'function') connPaint();
  }
  function signinKnown() {
    if (CONN.signin) return CONN.signin;
    try {
      var raw = localStorage.getItem(SIGNIN_STORE), v = raw ? JSON.parse(raw) : null;
      if (typeof v === 'number' && v > 0) return { ends: v, cap: 0 };   // the earlier page kept the expiry alone
      if (v && typeof v.ends === 'number' && v.ends > 0) return { ends: v.ends, cap: typeof v.cap === 'number' ? v.cap : 0 };
    } catch (e) { /* nothing known */ }
    return null;
  }
  // When this sign-in really ends while it is in use: the 30-day cap where the server renews, else the cookie's own end.
  function signinEndsAt() { var k = signinKnown(); return k ? (k.cap || k.ends) : 0; }
  // Why the sign-in gate opened after this page had been signed in: the 30 days, no use in the cookie's last 2 days (its
  // only renewal window, so a browser used on day 4 still ends on day 7), or a sign-out. Q1 R-3.
  function signinLapsedCopy() {
    var k = signinKnown(), soon = Date.now() + 60000;
    if (k && k.cap && k.cap <= soon) return 'Your sign-in on this browser reached its 30 days. ' + SIGNIN_HOW;
    if (k && k.cap && k.ends <= soon) return 'Your sign-in on this browser ended because COS was not used here in its last 2 days. ' + SIGNIN_HOW;
    if (k && !k.cap && k.ends <= soon) return 'Your sign-in on this browser ended. Sign-ins last 7 days. ' + SIGNIN_HOW;
    return 'This browser is signed out. ' + SIGNIN_HOW;
  }
  // Q1 M1: a request that never got an answer cannot tell a sleeping Mac from this device being offline or off
  // Tailscale, so the line names both. Only the browser's own "offline" is certain enough to say alone.
  function connOffline() { return typeof navigator !== 'undefined' && navigator && navigator.onLine === false; }
  function connTitle() { return connOffline() ? 'This device is offline.' : 'COS on your Mac is not answering.'; }
  function connWhy() {
    return connOffline() ? 'Connect to the internet and Tailscale, then try again.'
      : 'Your Mac may be asleep, or this device may be offline or off Tailscale.';
  }
  function connHtml() {
    var html = '';
    if (SERVER.up === false) {
      html += '<div class="conn-line" role="status"><strong>' + esc(connTitle()) + '</strong><span class="conn-sub">' +
        esc((SERVER.lastUpAt ? 'Last updated ' + connWhen(SERVER.lastUpAt) + '. ' : '') + 'What is on screen may be out of date. ' + connWhy()) + '</span>' +
        '<button type="button" class="btn small" data-action="conn-retry"' + (CONN.retrying ? ' disabled' : '') + '>' + (CONN.retrying ? 'Checking' : 'Retry') + '</button></div>';
    }
    var ends = signinEndsAt(), left = ends - Date.now();
    if (ends && left > 0 && left <= signinWarnMs() && CONN.hideFor !== ends) {
      html += '<div class="conn-line" role="status"><strong>Sign-in here ends ' + esc(connWhen(ends)) + '.</strong><span class="conn-sub">' +
        esc('Sign in again before then from COS Control Settings on your Mac: Open COS on your phone.') + '</span>' +
        '<button type="button" class="btn small" data-action="conn-hide-signin">Hide</button></div>';
    }
    return html;
  }
  function connPaint() {
    var box = $('conn-notice'); if (!box) return;
    var html = connHtml();
    if (box.innerHTML !== html) box.innerHTML = html;
    box.hidden = !html;
  }
  function connSchedule() {
    if (CONN.timer) { clearTimeout(CONN.timer); CONN.timer = null; }
    if (SERVER.up !== false) return;
    CONN.timer = setTimeout(function () { CONN.timer = null; if (!document.hidden) connRetry(false); else connSchedule(); }, CONN_RETRY_MS);
  }
  function connRetry(byHand) {
    if (CONN.retrying) return Promise.resolve(false);
    CONN.retrying = true; connPaint();
    return api('/api/health', { timeoutMs: 10000 }).then(function () { return true; }, function () { return false; }).then(function (up) {
      CONN.retrying = false;
      if (up) { connPaint(); if (typeof route === 'function') route(); }
      else { if (byHand) noteServer(false); connPaint(); connSchedule(); }
      return up;
    });
  }
  SERVER.hooks.push(function () { connPaint(); connSchedule(); });
  // ── end Mac reachability and sign-in lifetime

  // Control's order (ActivitySection.visibleSections): Today, then Messages to Dictation. Usage is a
  // view inside Sessions on the Mac; its route stays so old links work, and the rail marks Sessions.
  var ROOT_PANES = ['today', 'messages', 'speakers', 'meetings', 'memories', 'threads', 'sessions', 'work', 'dictation', 'usage', 'settings'];
  var TITLES = { today: 'Today', messages: 'Messages', speakers: 'Speakers', meetings: 'Meetings', memories: 'Memories', threads: 'Threads', sessions: 'Sessions', work: 'Work', dictation: 'Dictation', usage: 'Usage', settings: 'Settings' };
  // Pane modules (panes/*.js) register here: { load(args, ctx), leave(), up(args) }. A registered
  // pane owns its section; route() only shows it and hands it the hash arguments.
  var PANES = {};
  // Heavy panes load when first opened, then the rest load quietly once the page is idle.
  // index.html lists them in #lazy-panes so the server can version each URL (?v=<hash>).
  // Read on first use, not at parse time: #lazy-panes sits after this script in index.html.
  var lazyList = null;
  function LAZY() {
    if (lazyList) return lazyList;
    var el = document.getElementById('lazy-panes');
    if (!el) return {};
    try { lazyList = JSON.parse(el.textContent || '{}'); } catch (_e) { lazyList = {}; }
    return lazyList;
  }
  var lazyLoads = {};
  // ensurePane(name, waitMs): the pane's script, loaded once. With waitMs, this caller stops waiting after that
  // long (the load itself carries on, and a later call reuses it), so a stalled download can never hang a tap.
  function ensurePane(name, waitMs) {
    var load = loadPane(name);
    if (!waitMs) return load;
    return new Promise(function (resolve, reject) {
      var timer = setTimeout(function () {
        var late = new Error('The ' + (TITLES[name] || name) + ' section is taking too long to load. Check the connection to your Mac.');
        late.code = 'pane_timeout'; reject(late);
      }, waitMs);
      load.then(function (v) { clearTimeout(timer); resolve(v); }, function (e) { clearTimeout(timer); reject(e); });
    });
  }
  function loadPane(name) {
    if (PANES[name] || !LAZY()[name]) return Promise.resolve(PANES[name] || null);
    if (lazyLoads[name]) return lazyLoads[name];
    lazyLoads[name] = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = LAZY()[name];
      s.async = true;
      s.onload = function () { if (PANES[name]) resolve(PANES[name]); else { delete lazyLoads[name]; reject(new Error('The ' + (TITLES[name] || name) + ' section did not start.')); } };
      s.onerror = function () { delete lazyLoads[name]; s.remove(); reject(new Error('Could not load the ' + (TITLES[name] || name) + ' section. Check the connection to your Mac.')); };
      document.body.appendChild(s);
    });
    return lazyLoads[name];
  }
  function prefetchPanes() {
    var names = Object.keys(LAZY()).filter(function (n) { return !PANES[n]; });
    var idle = window.requestIdleCallback || function (fn) { return setTimeout(fn, 200); };
    (function next() {
      var n = names.shift();
      if (!n) return;
      idle(function () { ensurePane(n).then(next, next); });
    })();
  }
  var routeHooks = [];
  var shellHooks = [];
  var crumbDetail = '';

  // ── routing ─────────────────────────────────────────────
  function parseRoute() {
    var parts = (location.hash || '').replace(/^#\/?/, '').split('/').map(function (p) { try { return decodeURIComponent(p); } catch (_e) { return p; } });
    var pane = ROOT_PANES.indexOf(parts[0]) >= 0 ? parts[0] : 'today';
    return { pane: pane, args: parts.slice(1).filter(function (p) { return p !== ''; }) };
  }
  function go(pane, args) {
    var hash = '#/' + [pane].concat(args || []).map(encodeURIComponent).join('/');
    if (location.hash === hash) route(); else location.hash = hash;
  }
  // ── Back by path (7.0.30, item 1: Anand on the 11-12 HC call, Miles's pick) ──
  // Back goes where the person came from. Each address this page makes is marked in its own history entry
  // (history.state.cosNav): this page load's id, the entry's position, and the address it came from. Back is then the
  // browser's own Back (history.back), so the system Back and ours agree and Back adds no entry. With no mark (a deep
  // link, a reload, the first page, or an entry an overlay took over), Back keeps the parent chain it always had, and it
  // REPLACES the entry rather than adding one, so the two can never bounce between each other. The image viewer and
  // Today's sheet push entries of their own (cosImageViewer, cosTodayOverlay): those are never marked, never stepped into,
  // and an address made while one of them still sat behind gets no mark, because the entry behind it is not an address
  // (its position is not the last address's position plus one).
  var NAV = { doc: Math.random().toString(36).slice(2, 10), last: null, replace: null };
  function navState() { try { return history.state; } catch (_e) { return null; } }
  function navOverlay(st) { return !!(st && (st.cosImageViewer || st.cosImageDialog || st.cosTodayOverlay)); }
  function navStamp() {
    if (typeof history === 'undefined' || !history || typeof location === 'undefined') return;   // a page without them: the parent chain
    var hash = location.hash || '', st = navState(), pos;
    if (navOverlay(st)) { NAV.last = null; NAV.replace = null; return; }
    if (st && st.cosNav && st.cosNav.doc === NAV.doc) { NAV.last = { hash: hash, pos: st.cosNav.pos, back: st.cosNav.back, trail: st.cosNav.trail || null, label: st.cosNav.label || '' }; NAV.replace = null; return; }
    if (st && st.cosNav) {
      // Marked by an earlier load of this page (a reload): what lies behind it belongs to that load, so no path.
      pos = st.cosNav.pos;
    } else if (st) { NAV.last = null; NAV.replace = null; return; }   // someone else's state: leave it alone
    else pos = NAV.replace ? NAV.replace.pos : history.length - 1;
    var back = null;
    if (!st && !NAV.replace && NAV.last && typeof NAV.last.pos === 'number' && pos === NAV.last.pos + 1) back = NAV.last.hash;
    // 7.0.33 A11 (Anand round 2, slides 5 and 28): a place picked from the menu (the rail, the pane menu, Ask's Go to)
    // starts a new trail. That page has no path behind it, so Back goes up from it, as after a deep link.
    if (NAV.fresh && Date.now() - NAV.fresh < 2000) back = null;
    NAV.fresh = 0;
    NAV.replace = null;
    // 7.0.30, Miles's pick B: the steps before this one ride in the same mark, the last of them being where Back goes.
    var trail = back ? (NAV.last.trail || []).concat([{ h: NAV.last.hash, t: NAV.last.label || '' }]).slice(-NAV_TRAIL_MAX) : null;
    var mark = { doc: NAV.doc, pos: pos, back: back };
    if (trail) mark.trail = trail;
    try { history.replaceState(Object.assign({}, st || {}, { cosNav: mark }), ''); } catch (_e) { /* no history API: the parent chain */ }
    NAV.last = { hash: hash, pos: pos, back: back, trail: trail, label: '' };
  }
  var NAV_TRAIL_MAX = 12;
  // The page's own name, kept in its mark, so the next page's trail can name it. setCrumb calls this.
  function navLabel(text) {
    var st = navState();
    if (navOverlay(st) || !st || !st.cosNav || st.cosNav.doc !== NAV.doc || (st.cosNav.label || '') === text) return;
    try { history.replaceState(Object.assign({}, st, { cosNav: Object.assign({}, st.cosNav, { label: text }) }), ''); } catch (_e) { return; }
    if (NAV.last && NAV.last.pos === st.cosNav.pos) NAV.last.label = text;
  }
  // The way he came, oldest first, from this entry's mark: [{ label, hash, back }], back being how many steps back that
  // one is. Null when Back has no path (a deep link, a reload, the first page, an overlay).
  function navTrail() {
    var st = navState();
    if (navOverlay(st) || !st || !st.cosNav || !st.cosNav.back || !st.cosNav.trail || !st.cosNav.trail.length) return null;
    var t = st.cosNav.trail;
    var steps = t.map(function (s, i) { return { label: trailName(s.h, s.t), hash: s.h, back: t.length - i }; });
    var r = parseRoute();
    if (r.pane === 'sessions' && r.args.length && !isTabRoute(r.args)) {
      // Choosing neighboring sessions changes the reader, not its parent. Keep the most recent list
      // and its real history offset, so selecting a crumb and pressing browser Back both land correctly.
      var start = steps.length, list = null;
      while (start > 0 && /^#\/sessions(?:\/|$)/.test(steps[start - 1].hash)) {
        var entry = steps[--start];
        if (!list && /^#\/sessions(?:\/t\/sessions)?\/?$/.test(entry.hash)) list = entry;
      }
      steps = steps.slice(0, start);
      if (list) steps.push(list);
    }
    return steps.length ? steps : null;
  }
  // 7.0.33 A11: a step is named by what it shows, its title (a meeting's, a session's, "Message #2", a day's date), cut
  // to TRAIL_NAME_MAX characters with an ellipsis; a list is its pane. Only while the title is not loaded does the kind
  // stand in ("Meeting", "Session", "Naming voices"). The same rule as COS Control's trail on the Mac (D4, 0.5.394).
  var TRAIL_NAME_MAX = 28;
  function trailCap(text) { var t = String(text || '').replace(/\s+/g, ' ').trim(); return t.length > TRAIL_NAME_MAX ? t.slice(0, TRAIL_NAME_MAX - 1).replace(/\s+$/, '') + '\u2026' : t; }
  function trailName(hash, crumb) {
    var a = String(hash || '').replace(/^#\/?/, '').split('/').filter(function (x) { return x !== ''; }), p = ROOT_PANES.indexOf(a[0]) >= 0 ? a[0] : 'today';
    if (a.length < 2 || isTabRoute(a.slice(1))) return TITLES[p] || 'Today';
    // Naming voices is a page of its own about a meeting; its crumb is the meeting's title, so by title it read the same
    // as the meeting after it ("Speakers / Pricing review / Pricing review"). It keeps its name.
    if (p === 'speakers' && a[1] === 'review') return 'Naming voices';
    if (crumb) return trailCap(crumb);
    if (p === 'meetings') return 'Meeting';
    if (p === 'sessions') return 'Session';
    if (p === 'speakers' && a[1] === 'review') return 'Naming voices';
    return TITLES[p] || 'Today';
  }
  // One line that never wraps. When it is too wide, steps leave from the middle (the one after the first, then the next),
  // never the first, the one before this page, or this page; "…" stands where they were. widths: each step's, then this
  // page's; more: the width "…" adds. Returns the indexes to leave out.
  function trailCut(widths, more, avail) {
    var n = widths.length - 1, total = widths.reduce(function (a, b) { return a + b; }, 0), cut = [];
    if (total <= avail) return cut;
    total += more;
    for (var i = 1; i < n - 1 && total > avail; i++) { cut.push(i); total -= widths[i]; }
    return cut;
  }
  // The row under the top bar, on a phone (below 600 px; wider screens have the navigation bar's crumbs). Only on a page
  // you opened (a reader, a meeting, a session), and only when there is a path.
  function paintTrail(r) {
    var el = typeof document !== 'undefined' && document.getElementById('nav-trail');
    if (!el) return;
    r = r || parseRoute();
    var steps = r.args.length && !isTabRoute(r.args) ? navTrail() : null;
    if (!steps) { el.hidden = true; el.innerHTML = ''; return; }
    var here = trailName(location.hash, crumbDetail);
    el.innerHTML = '<ol>' + steps.map(function (s, i) {
      return '<li class="trail-step"><a href="' + esc(s.hash) + '" data-trail-back="' + s.back + '">' + esc(s.label) + '</a></li>' +
        (i === 0 ? '<li class="trail-more" aria-hidden="true" hidden>…</li>' : '');
    }).join('') + '<li class="trail-here" aria-current="page"><span>' + esc(here) + '</span></li></ol>';
    el.hidden = false;
    var items = Array.prototype.slice.call(el.querySelectorAll('.trail-step,.trail-here')), more = el.querySelector('.trail-more');
    if (!more || !el.clientWidth) return;
    el.classList.add('trail-fit');   // each step at its full width, to measure
    more.hidden = false;
    var moreW = more.offsetWidth, widths = items.map(function (li) { return li.offsetWidth; });
    more.hidden = true;
    el.classList.remove('trail-fit');
    var cut = trailCut(widths, moreW, el.clientWidth);
    // A left-out step stays for a screen reader but takes no keyboard focus (Q1 L1): it is not on screen.
    cut.forEach(function (i) { items[i].classList.add('trail-cut'); var a = items[i].querySelector('a'); if (a) a.setAttribute('tabindex', '-1'); });
    more.hidden = !cut.length;
  }
  // Where Back goes from here: { pane, path } (path true: the way he came; false: the parent chain).
  function navBackTo() {
    var st = navState();
    // navStamp has run on this entry (every landing routes), so its mark is this load's: an earlier load's was re-marked
    // with no path there.
    if (!navOverlay(st) && st && st.cosNav && st.cosNav.back) {
      var p = String(st.cosNav.back).replace(/^#\/?/, '').split('/')[0];
      return { pane: ROOT_PANES.indexOf(p) >= 0 ? p : 'today', path: true };
    }
    var r = parseRoute(), up = PANES[r.pane] && PANES[r.pane].up ? PANES[r.pane].up(r.args) : null;
    return { pane: up || (r.args.length && !isTabRoute(r.args)) ? r.pane : 'today', path: false };
  }
  // The one way this page replaces an address (W.replace for the panes; Q1 7.0.30 H1). It tells navStamp the entry was
  // replaced, never pushed, so a replaced entry never gets a path: a pane switching a tab with location.replace after a
  // Back (a forward entry left) was stamped as a push at history.length - 1, and Back then called history.back() from
  // the first entry, out of the app. Its position is this entry's mark, or one above the last mark when an overlay's
  // entry (Today's sheet, the image viewer) is the one replaced. Returns false, doing nothing, when the address is the
  // same (location.replace would not route, and the flag would wrongly mark the next address).
  function navReplace(hash) {
    if (location.hash === hash) return false;
    var st = navState(), pos;
    if (navOverlay(st)) pos = NAV.last && typeof NAV.last.pos === 'number' ? NAV.last.pos + 1 : history.length - 1;
    else pos = st && st.cosNav && typeof st.cosNav.pos === 'number' ? st.cosNav.pos : history.length - 1;
    NAV.replace = { pos: pos };
    try { location.replace(location.pathname + location.search + hash); } catch (_e) { NAV.replace = null; location.hash = hash; }
    return true;
  }
  // The parent chain, replacing this entry (never adding one).
  function goReplace(pane, args) {
    var hash = '#/' + [pane].concat(args || []).map(encodeURIComponent).join('/');
    if (!navReplace(hash)) route();
  }
  // ── end back by path
  // 7.0.2 (A8): a phone is under 600 px wide, or a short touch screen at any width (the unfolded Duo is 951x539 in
  // Comet): height is its scarce axis, so it gets the phone Ask sheet and the 44 px tap floor (app.css), as folded does.
  var SHORT_TOUCH_MQ = '(pointer: coarse) and (max-height: 720px)';
  function isPhone() { return !window.matchMedia('(min-width: 600px)').matches || window.matchMedia(SHORT_TOUCH_MQ).matches; }
  // ── 7.0.110: the shared transition from a Sessions row into its reader (audit B1, approved by Miles 10:05/10:15) ──
  // The tapped row and the reader share one view-transition-name, so the row's box grows into the reader (about 220 ms,
  // app.css). Guards: no View Transitions support, Reduce Motion, or a hidden page: the plain swap, today's behaviour. A
  // second tap on the same row while it opens is the same open, not a second navigation; a tap on another row starts its
  // own (the browser skips the first). During the transition the snapshot layer lets taps through (pointer-events: none
  // in app.css), so none is lost. The names are cleared when it ends, so no later paint is ever animated by them.
  // 7.0.111 (Codex 7.0.110 #3): each transition has an owner. A tap on another row (or any way this opens without one)
  // supersedes it: its navigation is cancelled if it has not run yet, and its names, its hashchange listener, its timer
  // and the transition itself end together, before the new one names its row. A navigation made meanwhile by anything
  // else (Back, a link) is never overridden: the update runs only while the address is still the one it was tapped at.
  var SX_VT = { key: '', owner: null };
  /** End the transition in flight, if any: names, listener, timer, and the browser's transition. */
  function sxVtCancel() {
    var own = SX_VT.owner;
    if (!own) return;
    own.end();
    try { if (own.vt && typeof own.vt.skipTransition === 'function') own.vt.skipTransition(); } catch (_e) { /* already over */ }
  }
  function sxOpenTransition(row, key, args) {
    var hash = '#/' + ['sessions'].concat(args).map(encodeURIComponent).join('/');
    if (SX_VT.key === key) return;   // this row is already opening (its address may already be the reader's)
    var can = typeof document.startViewTransition === 'function' && !(typeof mkReduced === 'function' && mkReduced()) && !document.hidden && location.hash !== hash;
    sxVtCancel();
    if (!can || !row || !row.style) return go('sessions', args);
    var from = location.hash;
    var own = { key: key, vt: null, done: false, timer: 0, landed: null, resolve: null };
    // The one cleanup, run once: whichever comes first of the end, a newer tap, or a failure. 7.0.112 (Codex re-review):
    // an update already running is resolved here too, without naming the reader, so a superseded transition never
    // leaves the browser waiting on it.
    own.end = function () {
      if (own.done) return;
      own.done = true;
      if (own.landed) window.removeEventListener('hashchange', own.landed);
      if (own.timer) clearTimeout(own.timer);
      if (own.resolve) { var done = own.resolve; own.resolve = null; done(); }
      if (row.style) row.style.viewTransitionName = '';
      // The first end() always runs while this is the owner (a newer tap ends it before taking over), so the reader's
      // name, if it was set, is this transition's.
      SX_VT.owner = null; SX_VT.key = ''; var rd = $('session-reader'); if (rd && rd.style) rd.style.viewTransitionName = '';
    };
    SX_VT.owner = own; SX_VT.key = key;
    row.style.viewTransitionName = 'sx-open';
    try {
      own.vt = document.startViewTransition(function () {
        return new Promise(function (resolve) {
          // Superseded, or the page went elsewhere before the browser ran this: nothing to open.
          if (own.done || location.hash !== from) { own.end(); resolve(); return; }
          own.resolve = resolve;
          // end() removes the listener and the timer, so neither runs for a transition already ended. The reader takes
          // the name only when its own address is the one now showing; a hashchange to any other address is not it
          // landing, and the 400 ms timer then ends the update unnamed.
          var settle = function (timedOut) {
            var here = location.hash === hash;
            if (!here && !timedOut) return;
            window.removeEventListener('hashchange', own.landed); if (own.timer) { clearTimeout(own.timer); own.timer = 0; }
            row.style.viewTransitionName = '';
            var rd = $('session-reader'); if (here && rd && rd.style) rd.style.viewTransitionName = 'sx-open';
            resolve();   // end() may call it again later: a settled promise ignores that
          };
          own.landed = function () { settle(false); };
          // route() listens to hashchange first (registered at boot), so by the time this runs the reader is drawn.
          window.addEventListener('hashchange', own.landed);
          own.timer = setTimeout(function () { settle(true); }, 400);
          go('sessions', args);
        });
      });
    } catch (_e) { own.end(); return go('sessions', args); }
    if (own.vt && own.vt.finished && own.vt.finished.then) own.vt.finished.then(own.end, own.end); else own.end();
  }
  function railShow(id, on) { var el = $(id); if (el && el.hidden === !!on) el.hidden = !on; }
  // ── 7.0.115: the open pane's own actions, one table (Miles's 360 review: the side-rail treatment on every pane) ──
  // Folded, at thumb height in the rail; from 600 px, in the pane's bar (#nav-pane-actions). Each entry only activates the
  // pane's OWN control (go: a click on it; field: focus on it; focus: the focus mode's own handler), so nothing a pane
  // does changes. Messages' bar already carries Jump to latest and Full screen (#nav-chat-actions), so only Attach is
  // added there.
  // Anand slide 11 (folded Duo, "the same buttons twice"): each button once, where it is on every other screen. The
  // COS thread's Jump to latest and Full screen are its top bar's (focusSync), Attach is the reply box's, Work's Add task
  // ("New task") and Filters are its page's, so neither has a copy at the rail's foot (rail: false); the open Duo's bar
  // keeps Attach, Add task and Filters.
  var RAIL_TABLE = {
    messages: { when: function (r) { return r.args[0] === 'cos'; }, acts: [
      { label: 'Attach a file', icon: 'clip', go: '#pane-messages .cc-composer [data-clip-open]', bar: true, rail: false }] },   // slide 3: opens the clip's menu
    // Anand slide 18: Refresh is the header's own icon (or a pull), so no copy of it here.
    work: { acts: [
      { label: 'Add task', icon: 'plus', go: '[data-wk="capture-toggle"]', bar: true, rail: false },
      { label: 'Filters', icon: 'filter', go: '#wk-filter-btn', bar: true, rail: false },
      // 7.0.126: Coordination's Add a note (drawn only on that tab, so the bar shows it only there).
      { label: 'Add a note', icon: 'compose', go: '[data-wk="co-note-open"]', bar: true, rail: false }] },
    meetings: { when: function (r) { return r.args.length > 0; }, acts: [
      { label: 'Ask about this meeting', icon: 'ask', field: '.mt-ask-input', bar: true }] },
    // due (navActsDue only): the route on which the action is sure to draw. Ask the graph is drawn in the Knowledge
    // graph reader (#/memories/k, #/memories/k/graph), not on the index, so the bare index keeps no empty bar.
    memories: { acts: [{ label: 'Ask the graph', icon: 'ask', field: '#mm-ask-q', bar: true, due: function (r) { return r.args[0] === 'k' && r.args[1] !== 'sources' && r.args[1] !== 'setup'; } }] }
  };
  function railPaneKey(r) {
    var t = Object.prototype.hasOwnProperty.call(RAIL_TABLE, r.pane) && r.pane !== 'usage' ? RAIL_TABLE[r.pane] : null;
    return t && (!t.when || t.when(r)) ? r.pane : '';
  }
  /** The fourth review: whether this route's bar will carry actions (from RAIL_TABLE and the route, never from drawn
   *  buttons), so from 600 px the bar is there from the first paint of #/work or #/memories, before the pane's own
   *  script has drawn the controls its buttons press, and the page does not drop when they arrive. Messages' list beside
   *  its chat on a wide touch screen carries Jump to latest and Full screen the same way (focusSync). */
  function navActsDue(r) {
    r = r || parseRoute();
    var key = railPaneKey(r), acts = key ? RAIL_TABLE[key].acts : [];
    for (var i = 0; i < acts.length; i++) if (acts[i].bar && (!acts[i].due || acts[i].due(r))) return true;
    // Messages' list: beside a COS chat. Round three: until /api/health answers the chat is not known yet, and it keeps
    // the bar (no 26 to 40 px drop on his open Duo when it answers); only a chat known to be off loses it.
    var chat = typeof window !== 'undefined' && window.COSWeb ? window.COSWeb.cosChat : null;
    return r.pane === 'messages' && !r.args.length && typeof openChatFits === 'function' && openChatFits() &&
      !!(chat && (!(chat.known && chat.known()) || (chat.on && chat.on())));
  }
  function railPaneButton(cls, words, key) {
    return function (a, i) {
      return '<button type="button" class="' + cls + '"' + (a.focus ? ' data-focus="' + a.focus + '"' : ' data-rail-pane="' + esc(key + ':' + i) + '"') +
        ' aria-label="' + esc(a.label) + '" title="' + esc(a.label) + '"><svg class="icon" aria-hidden="true"><use href="#i-' + a.icon + '"/></svg>' + (words ? '<span>' + esc(a.label) + '</span>' : '') + '</button>';
    };
  }
  function railPaneTarget(a) {
    var nodes = document.querySelectorAll(a.go || a.field);
    for (var i = 0; i < nodes.length; i++) {
      var el = nodes[i], surface = el.closest && el.closest('.cc-attach') || el;   // the clip button itself (slide 3)
      if (!el.disabled && surface.getClientRects().length) return el;
    }
    return null;
  }
  function railPanePaint(r) {
    var key = railPaneKey(r), acts = key ? RAIL_TABLE[key].acts : [];
    function paint(id, bar) {
      var slot = $(id);
      if (!slot) return;
      var buttons = acts.map(function (a, index) {
        if ((bar && !a.bar) || (!bar && a.rail === false) || !(a.focus ? focusWhere(r) : railPaneTarget(a))) return '';
        return railPaneButton(bar ? 'nav-btn' : 'rail-act', bar, key)(a, index);
      }).join('');
      if (slot.__railButtons !== buttons) {
        slot.__railButtons = buttons; slot.innerHTML = buttons; slot.hidden = !buttons;
      }
    }
    paint('rail-pane-acts', false); paint('nav-pane-actions', true);
    // Pane content arrives asynchronously. Watch only the active pane, outside the two action bars.
    var pane = key && $('pane-' + r.pane);
    if (railPanePaint.pane !== pane && typeof MutationObserver === 'function') {
      if (railPanePaint.observer) railPanePaint.observer.disconnect();
      railPanePaint.pane = pane;
      if (pane) {
        railPanePaint.observer = new MutationObserver(function () {
          if (railPanePaint.pending) return;
          railPanePaint.pending = requestAnimationFrame(function () {
            railPanePaint.pending = 0; railPanePaint(parseRoute());
          });
        });
        railPanePaint.observer.observe(pane, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden', 'class', 'disabled'] });
      }
    }
  }
  // A toolbar tap may first need to reveal a collapsed composer. Open its native picker in that same gesture.
  function attachOpen(clip, unfold) {
    if (!clip || clip.disabled) return false;
    if (!clip.getClientRects().length) unfold(clip);
    var wrap = clip.closest('.cc-clip'), picker = wrap && wrap.querySelector('input[type="file"]');
    if (!picker || picker.disabled) return false;
    picker.click();
    return true;
  }
  function chatUnfold(clip) {
    var dock = clip && clip.closest ? clip.closest('.chat-divider-dock') : null;
    if (dock && dock.__chatDivider && dock.getAttribute('data-chat-size') === 'focus') { dock.__chatDivider.reveal(); return true; }
    return false;
  }
  function railPaneGo(ref) {
    var at = String(ref || '').lastIndexOf(':'), key = ref.slice(0, at), a = RAIL_TABLE[key] && RAIL_TABLE[key].acts[Number(ref.slice(at + 1))];
    if (!a || a.focus) return false;
    if (/\[data-clip-open\]/.test(a.go || '')) return attachOpen(railPaneTarget(a) || document.querySelector(a.go), chatUnfold);
    var el = railPaneTarget(a);
    if (!el) return false;
    if (a.field) { if (el.scrollIntoView) el.scrollIntoView({ block: 'center' }); el.focus(); return true; }
    el.click(); return true;
  }
  function railActsSync(r) {
    r = r || parseRoute();
    if (typeof railPanePaint === 'function') railPanePaint(r);
    var reader = r.pane === 'sessions' && r.args.length === 2 && !isTabRoute(r.args);
    var list = r.pane === 'sessions' && (isTabRoute(r.args) ? r.args[1] === 'sessions' :
      r.args.length === 0 && (typeof SX !== 'object' || SX.view === 'sessions'));
    var files = reader && typeof readerFilesOn === 'function' && readerFilesOn();
    railShow('nav-session-create', list);
    railShow('rail-start', list); railShow('rail-latest', reader); railShow('rail-attach', files);
    railShow('rail-counts', r.pane === 'today');
    var bar = $('nav-session-actions');
    if (bar) { if (bar.hidden === reader) bar.hidden = !reader; var att = bar.querySelector ? bar.querySelector('[data-rail-act="attach"]') : null; if (att && att.hidden === !!files) att.hidden = !files; }
    if (r.pane === 'today') railCountsPaint();
    navBackSync(r);
  }
  /** Today's two numbers in the rail: sessions working now (Today's own running list) and what needs you (its needs model). */
  function railCountsPaint() {
    var run = (state.sessions || []).filter(function (s) { return s && s.running_active; }).length;
    var need = typeof TODAY === 'object' && TODAY.model && TODAY.model.now ? TODAY.model.now.length : 0;
    var a = $('rail-run-n'), b = $('rail-need-n'), box = $('rail-counts');
    if (a && a.textContent !== String(run)) a.textContent = String(run);
    if (b && b.textContent !== String(need)) b.textContent = String(need);
    if (box && box.setAttribute) box.setAttribute('aria-label', run + ' running, ' + need + ' need you');
    if (box && box.classList) box.classList.toggle('needs', need > 0);
  }
  /** Item 7B: on a list (Work, Messages, Sessions) there is nowhere to go back to, and on a reader whose list shows beside
   *  it (the open Duo's split) the list is the way back: no Back in either. It shows on a reader that fills the pane. */
  function navBackSync(r) {
    r = r || parseRoute();
    var de = document.documentElement, reading = r.args.length > 0 && !isTabRoute(r.args), off = !reading;
    if (reading) {
      var paneEl = $('pane-' + r.pane), split = paneEl && paneEl.querySelector ? paneEl.querySelector('.split.reading') : null;
      var col = split && split.querySelector ? split.querySelector('.split-list') : null;
      var shown = false;
      try { shown = !!(col && window.getComputedStyle && window.getComputedStyle(col).display !== 'none' && col.getBoundingClientRect().width > 0); } catch (_e) { shown = false; }
      off = shown;
    }
    if (de && de.classList && de.classList.contains('nav-back-off') !== off) de.classList.toggle('nav-back-off', off);
  }
  // The split's list column appears and goes with a fold, a resize and Hide list, so Back is decided again then.
  try {
    window.addEventListener('resize', function () { navBackSync(); });
    document.addEventListener('click', function (e) {
      if (e.target && e.target.closest && e.target.closest('[data-sx="full"],[data-split-full]')) setTimeout(function () { navBackSync(); }, 0);
    });
  } catch (_e) { /* a harness without a page */ }
  function railAct(act) {
    if (act === 'start') { if (typeof openSessionStart === 'function' && openSessionStart) openSessionStart(); return; }
    if (act === 'latest') { if (typeof sxToNewest === 'function') sxToNewest(); return; }
    if (act === 'attach') {
      // Slide 3: the clip opens its menu (Take a photo, Choose a photo, Choose a file), as a tap on it does. QA review 12:
      // a reply box folded to its smallest (data-dock focus hides the form) unfolds first.
      attachOpen(document.querySelector('#session-clip [data-clip-open]'), function () {
        if (typeof sxDockHeight === 'function' && sxDockHeight() === 'focus' && typeof sxDockSet === 'function') { sxDockSet('middle'); return true; }
        return false;
      });
    }
  }
  // 7.0.29: the folded Duo's side rail (app.css "the folded Duo's side rail"). theme.js decides from the screen's shape
  // (html.short-screen); this media query is app.css's own, so the two never disagree. When it is on, the rail is the one
  // way to switch panes: the top bar's section button keeps the name and loses its menu (inert), and its Back moves to
  // the rail's foot (#rail-back, the same goBack).
  var SIDE_RAIL_MQ = '(max-width: 599px) and (pointer: coarse)';
  function sideRail() {
    var de = document.documentElement;
    return !!(de && de.classList && de.classList.contains('short-screen') && window.matchMedia && window.matchMedia(SIDE_RAIL_MQ).matches);
  }
  // 44 points on the phone. Safari's Page Zoom lays the page out wider and draws it at visualViewport.scale (his Duo: 449 px
  // at 0.85), so 44 px would be 37 points: the rail's buttons are ceil(44 / scale) px: 44 at 100 percent, 52 at 85, 88 at 50 (the lowest Page Zoom). Read at boot and when the
  // layout width changes (rotation), never on a pinch: a pinch must not resize the rail.
  var RAIL = { hit: 0, cw: -1, hooked: false, on: null };
  function railHitSync() {
    var de = document.documentElement, cw = de ? de.clientWidth : 0;
    if (RAIL.hit && cw === RAIL.cw) return RAIL.hit;
    var vv = window.visualViewport, s = vv && typeof vv.scale === 'number' ? vv.scale : 1;
    if (!(s >= 0.5 && s <= 1)) s = 1;
    RAIL.hit = Math.ceil(44 / s - 0.01);   // s is 0.5 to 1 here, so 44 to 88
    RAIL.cw = cw;
    if (de && de.style) de.style.setProperty('--rail-hit', RAIL.hit + 'px');
    return RAIL.hit;
  }
  // 7.0.55 (the lead 11:2x; F1_findings_1120): the folded strip broke on his Duo beside Running, and his phone's rail
  // records said the strip was on at 1019 wide and off at 449 (48 of 145), with the visual viewport at height 0. No fix
  // until the mechanism is seen: each rail record now carries what the strip was drawn against, and a SETTLED record follows
  // 600 ms after the last resize, fold or media change, numbered, so his phone shows whether the page stays stuck or was
  // caught mid-change. Numbers and fixed labels only (layoutCrumb keeps them so): never text, ids or a title.
  // At most RAIL_REC_PER_MIN in any minute and RAIL_REC_MAX a page load, so a desktop window dragged about can never use up
  // layoutCrumb's page budget (80) that the keyboard and frame reports share.
  var RAIL_REC = { n: 0, minute: [], timer: null, vv: '', vvHooked: false, must: false }, RAIL_SETTLE_MS = 600, RAIL_REC_PER_MIN = 6, RAIL_REC_MAX = 24;
  function railVv() { var v = window.visualViewport; return v ? [Math.round(v.width), Math.round(v.height), Math.round(v.offsetTop)].join(',') : ''; }
  function railRecord(at, on) {
    try {
      if (typeof layoutCrumb !== 'function') return false;
      var now = Date.now();
      RAIL_REC.minute = RAIL_REC.minute.filter(function (t) { return now - t < 60000; });
      if (RAIL_REC.minute.length >= RAIL_REC_PER_MIN || RAIL_REC.n >= RAIL_REC_MAX) return false;
      var de = document.documentElement, sc = window.screen || {}, mm = function (q) { try { return !!window.matchMedia(q).matches; } catch (_e) { return null; } };
      var strip = document.querySelector ? document.querySelector('.rail') : null, sb = strip && strip.getBoundingClientRect ? strip.getBoundingClientRect() : null;
      var pos = strip && window.getComputedStyle ? String(window.getComputedStyle(strip).position || '') : '';
      var shell = typeof $ === 'function' ? $('app-shell') : null, ab = shell && shell.getBoundingClientRect ? shell.getBoundingClientRect() : null;
      var ok = layoutCrumb('rail', { n: RAIL_REC.n + 1, at: at === 'settled' ? 'settled' : 'change', sw: sc.width, sh: sc.height, rail: !!on, railHit: RAIL.hit,
        dvh: typeof lrProbe === 'function' ? lrProbe('height:100dvh', 'h') : null,
        mqRail: mm(SIDE_RAIL_MQ), mqNarrow: mm('(max-width: 599px)'), short: !!(de && de.classList && de.classList.contains('short-screen')),
        cw: de ? de.clientWidth : null, sy: window.scrollY || 0,
        stripTop: sb ? sb.top : null, stripH: sb ? sb.height : null, stripPos: /^(static|relative|absolute|fixed|sticky)$/.test(pos) ? pos : 'other',
        shellH: ab ? ab.height : null });
      if (ok) { RAIL_REC.n++; RAIL_REC.minute.push(now); RAIL_REC.vv = railVv(); }
      return ok;
    } catch (_e) { return false; }
  }
  /** A resize, a fold or the strip's media test changed: sync now, and report how it settled 600 ms after the last one. */
  function railMoved() {
    railSync();
    railSettle(false);
  }
  /** One settled record 600 ms after the last change. From the visual viewport (the lead 11:4x, Codex: his fault shows it
   *  stranded at height 0, and a recovery may arrive only as a viewport resize or scroll) it reports only when the
   *  viewport's width, height or top moved since the last record, and it never calls railSync: reporting, not behaviour. */
  function railSettle(fromVv) {
    clearTimeout(RAIL_REC.timer);
    if (!fromVv) RAIL_REC.must = true;   // a resize, fold or media change in the burst always reports
    RAIL_REC.timer = setTimeout(function () {
      var must = RAIL_REC.must;
      RAIL_REC.timer = null; RAIL_REC.must = false;
      if (!must && railVv() === RAIL_REC.vv) return;
      railRecord('settled', sideRail());
    }, RAIL_SETTLE_MS);
  }
  function railVvHook() {
    var v = window.visualViewport;
    if (RAIL_REC.vvHooked || !v || typeof v.addEventListener !== 'function') return;
    RAIL_REC.vvHooked = true;
    var on = function () { railSettle(true); };
    v.addEventListener('resize', on);
    v.addEventListener('scroll', on);
  }
  function railSync() {
    var on = false;
    try {
      // theme.js's one screen test first (its own resize listener ran too; this keeps the order certain), then the page.
      if (typeof window.CosShortScreen === 'function') window.CosShortScreen();
      on = sideRail();
      var btn = typeof $ === 'function' ? $('section-btn') : null;
      if (btn) {
        btn.inert = on;
        if (on) btn.removeAttribute('aria-haspopup'); else btn.setAttribute('aria-haspopup', 'dialog');
      }
      if (typeof sectionSwitchSync === 'function') sectionSwitchSync();   // 7.0.110 3A: the Sessions list's bar title stays live
      // The Messages header uses the same zoom measurement with the Duo open or folded.
      if (on || (window.matchMedia && window.matchMedia('(any-pointer: coarse)').matches)) railHitSync();
      // S4: an open picker closes when it stops fitting, the side rail or a width of 600 px or more (390 to 900 never
      // turns the side rail on), and focus lands on the visible rail rather than a hidden top bar.
      if (on || (typeof menuFits === 'function' && !menuFits())) closeMenu('route');
      // The rail changes the reply box's width: an empty box re-fits its placeholder (autoGrow, F2).
      var si = typeof $ === 'function' ? $('session-input') : null; if (si && typeof sxPlaceholderFit === 'function' && si.phLong) sxPlaceholderFit(si); else if (si && !si.value && typeof autoGrow === 'function') autoGrow(si);
      // A change after boot (a fold, a rotation, a new screen) is reported once, with the screen's own numbers.
      if (RAIL.on !== null && RAIL.on !== on) railRecord('change', on);
      RAIL.on = on;
      // Screen shape is current before the page-frame breakpoint is checked (fold/unfold).
      if (typeof pgFrameSync === 'function') pgFrameSync();
      if (!RAIL.hooked && typeof window.matchMedia === 'function' && typeof window.addEventListener === 'function') {
        RAIL.hooked = true;
        var mq = window.matchMedia(SIDE_RAIL_MQ);
        if (mq && mq.addEventListener) mq.addEventListener('change', railMoved); else if (mq && mq.addListener) mq.addListener(railMoved);
        window.addEventListener('resize', railMoved);
        window.addEventListener('orientationchange', railMoved);
        railVvHook();
      }
    } catch (_e) { /* a harness without a page: no rail */ }
    return on;
  }
  // ── 7.0.110 item 1B (Miles 11/29, "I love this rail ... see other places that we can use it"): the rail carries the
  // open pane's own actions at thumb height, under a rule below the panes, on the folded Duo (app.css html.short-screen):
  // the session reader has Jump to latest, Attach and Back; the Sessions list has Start a session; Today shows how many
  // run and how many need you (the pet on Today stays as it is). From 600 px the reader's two actions sit in its own bar
  // (#nav-session-actions) and the rail is the wide one. What each shows is decided here from the route only, so a poll
  // never adds or removes one under a thumb; the counts change their numbers in place. Item 7B: the navigation bar's
  // Back is drawn only where it goes somewhere the screen does not already show (navBackSync).
  // 7.0.110 audit A6: a native <dialog> closes on a tap on its backdrop. A click there reports the dialog itself as its
  // target, so the point is checked against the dialog's own box (its padding counts as inside), and the press must be a
  // tap: it began on the backdrop and moved under 10 px, so a swipe across an image never closes it. iOS 27.2 has no
  // closedby="any". ok() may refuse (a typed message).
  function backdropClose(dialog, ok) {
    if (!dialog || !dialog.addEventListener || dialog.__backdrop) return;
    dialog.__backdrop = true;
    var down = null;
    var outside = function (e) {
      if (e.target !== dialog || !dialog.getBoundingClientRect) return false;
      var b = dialog.getBoundingClientRect();
      return e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom;
    };
    dialog.addEventListener('pointerdown', function (e) { down = outside(e) ? { x: e.clientX, y: e.clientY } : null; });
    dialog.addEventListener('click', function (e) {
      var d = down; down = null;
      if (!d || !dialog.open || !outside(e) || Math.abs(e.clientX - d.x) >= 10 || Math.abs(e.clientY - d.y) >= 10) return;
      if (ok && !ok()) return;
      dialog.close();
    });
  }
  /** A keyboard and a fine pointer are the way in (a Mac, a PC): Return sends. Touch screens type a new line. */
  function keyboardFirst() { return !!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches); }
  // Return in a text box sends only where a keyboard and a pointer are the way in (cos-chat.js keyboardFirst): never on
  // a touch screen, whatever its width (6.99.30: the unfolded Duo's on-screen keyboard sent on Return), and never
  // mid-composition (an IME's Return picks the word; keyCode 229 is Safari's composing key). Shift-Return is a new line.
  // QA 6.99.30 (Skeptic): Cmd-Return or Ctrl-Return sends on every device, so a Bluetooth keyboard on the Duo or an iPad
  // (a coarse pointer, so plain Return is a new line there) still has a send key.
  // 7.0.110 audit A4: the keyboard's Return key says what Return does here. A box that sends on Return (a keyboard and a
  // fine pointer) shows "send"; on a touch screen Return types a new line, so the key says "enter" (the iOS keyboard on
  // the Duo showed a blue send key that typed a second line). Read from keyboardFirst, the same test returnSends uses,
  // on render (enterHint) and again when the pointer changes (enterHintSync on every textarea[data-enter-send]).
  function enterHint() { return keyboardFirst() ? 'send' : 'enter'; }
  function enterHintSync() {
    if (typeof document === 'undefined' || !document.querySelectorAll) return;
    var want = enterHint();
    Array.prototype.forEach.call(document.querySelectorAll('textarea[data-enter-send]'), function (t) { if (t.getAttribute('enterkeyhint') !== want) t.setAttribute('enterkeyhint', want); });
  }
  try {
    var enterMq = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)');
    if (enterMq && enterMq.addEventListener) enterMq.addEventListener('change', enterHintSync);
    else if (enterMq && enterMq.addListener) enterMq.addListener(enterHintSync);
  } catch (_e) { /* no media queries: the render-time hint stays */ }
  function returnSends(e) {
    if (!e || e.key !== 'Enter' || e.shiftKey || e.isComposing || e.keyCode === 229 || !e.target || e.target.tagName !== 'TEXTAREA') return false;
    return !!(e.metaKey || e.ctrlKey || keyboardFirst());
  }
  function route(forceChanged) {
    if (typeof navStamp === 'function') navStamp();
    var r = parseRoute();
    // Folded reader item 3: the sign-in line's window depends on the route (a session reader, folded).
    if (typeof connPaint === 'function') connPaint();
    var changedPane = forceChanged === true || r.pane !== state.pane || !document.querySelector('#pane-' + r.pane + ':not(.hidden)');
    if (state.pane !== r.pane && PANES[state.pane] && PANES[state.pane].leave) { try { PANES[state.pane].leave(); } catch (err) { console.error(err); } }
    state.pane = r.pane;
    if (r.pane === 'settings' && changedPane) loadTailnetUrl();
    crumbDetail = '';
    document.querySelectorAll('.pane').forEach(function (sec) { sec.classList.toggle('hidden', sec.id !== 'pane-' + r.pane); });
    if (typeof mkSoon === 'function') mkSoon();   // 7.0.54: the pane on screen changed, so may the mark that plays
    document.querySelectorAll('#section-menu [data-goto]').forEach(function (b) { if (b.getAttribute('data-goto') === r.pane) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    var railPane = r.pane === 'usage' ? 'sessions' : r.pane;
    document.querySelectorAll('.rail-btn,.rail-settings').forEach(function (b) { if (b.getAttribute('data-pane') === railPane) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
    var sessionReader = r.pane === 'sessions' && r.args.length === 2 && !isTabRoute(r.args);
    if (state.stream && !sessionReader) { state.stream.close(); state.stream = null; }
    if (!sessionReader) {
      readerImagesStop($('session-turns'));
      clearInterval(state.turnPoll);
      if (state.reading) { clearInterval(state.reading.heldTimer); clearInterval(state.reading.feedTimer); }
      state.reading = null;
      document.documentElement.classList.remove('sx-reader-fullscreen');
      // An index route has no active session. Keeping the previous reader here leaves stale actions beside the list.
      var oldReader = $('session-reader');
      if (r.pane === 'sessions' && oldReader && oldReader.querySelector('.sx-reader-head')) {
        oldReader.innerHTML = '<p class="reader-placeholder">Pick a session to read it and send it a turn.</p>';
      }
    }
    if (r.pane !== 'meetings' && state.livePoll) { clearInterval(state.livePoll); state.livePoll = null; }

    var reading = r.args.length > 0 && !isTabRoute(r.args);
    if (typeof sxFrameSync === 'function') sxFrameSync();
    if (typeof rdFrameSync === 'function') rdFrameSync(r);
    if (typeof pgFrameSync === 'function') pgFrameSync(r);
    var paneEl = $('pane-' + r.pane);
    if (paneEl) paneEl.classList.toggle('reading', reading);
    var split = paneEl && paneEl.querySelector('.split');
    if (split) split.classList.toggle('reading', reading);

    // Top bar (phone): the section switcher at a list, a back button on a reader.
    $('topbar-back').classList.toggle('hidden', !reading);
    var railBack = $('rail-back');
    if (railBack) railBack.hidden = !reading;
    $('section-btn').classList.toggle('hidden', reading);
    // 7.0.30: Back names where it goes, the way he came or the parent (navBackTo).
    var backTo = typeof navBackTo === 'function' ? navBackTo() : { pane: r.pane };
    $('topbar-back-label').textContent = TITLES[backTo.pane] || 'Back';
    var topBack = $('topbar-back');
    if (topBack && topBack.setAttribute) topBack.setAttribute('aria-label', 'Back to ' + (TITLES[backTo.pane] || 'the list'));
    if (railBack && railBack.setAttribute) railBack.setAttribute('aria-label', 'Back to ' + (TITLES[backTo.pane] || 'the list'));
    // From 600 px Back is the navigation bar's (shell.js): its word stays "Back", as on the Mac's bar, and its name and
    // tooltip say where it goes, as the rail's do (7.0.30 counted run, items_check B1 and B2 at the open Duo).
    var navBack = $('nav-back');
    if (navBack && navBack.setAttribute) { navBack.setAttribute('aria-label', 'Back to ' + (TITLES[backTo.pane] || 'the list')); navBack.setAttribute('title', 'Back to ' + (TITLES[backTo.pane] || 'the list')); }
    $('section-name').textContent = TITLES[r.pane] || 'Today';
    if (typeof sectionSwitchSync === 'function') sectionSwitchSync();
    if (typeof paintTrail === 'function') paintTrail(r);
    if (typeof railActsSync === 'function') railActsSync(r);
    closeMenu();
    // F1: a framed pane scrolls the workspace, not the page, so a new pane starts at the workspace's top too.
    if (changedPane) { window.scrollTo(0, 0); var wsTop = $('workspace'), deTop = document.documentElement; if (wsTop && deTop && deTop.classList && deTop.classList.contains('pg-frame')) wsTop.scrollTop = 0; }
    // 7.0.33 A12 (Q1): through barShow, so a bar sliding back after a page change catches its first tap too.
    barShow($('topbar'));
    onScroll();
    // 7.0.33 A13: the pet in the top bar stays on every page; its card closes when the page changes.
    if (typeof petCardClose === 'function') petCardClose();
    if (typeof petInBar === 'function' && petInBar() && state.sessions) { placePet(); if (changedPane && $('today-pet').classList.contains('hidden')) renderPet(state.sessions); }

    if (!PANES[r.pane] && LAZY()[r.pane]) {
      var lazyPane = r.pane, lazyEl = $('pane-' + lazyPane), wasEmpty = lazyEl && !lazyEl.getAttribute('data-lazy-ready');
      if (wasEmpty && lazyEl && !lazyEl.querySelector('.lazy-wait')) lazyEl.insertAdjacentHTML('afterbegin', '<div class="lazy-wait">' + skeletonRows(4) + '</div>');
      ensurePane(lazyPane, 15000).then(function () {
        if (lazyEl) { lazyEl.setAttribute('data-lazy-ready', '1'); lazyEl.querySelectorAll('.lazy-wait').forEach(function (n) { n.remove(); }); }
        // Pass changed=true, the value this pane got on its first open when it loaded at boot. Headless Chrome
        // probes on 11/06 rendered Work, Meetings, Settings and Speakers with either value; this keeps the old contract.
        if (state.pane === lazyPane) route(true);
      }, function (err) {
        if (!lazyEl) return;
        lazyEl.querySelectorAll('.lazy-wait').forEach(function (n) { n.remove(); });
        lazyEl.insertAdjacentHTML('afterbegin', '<div class="lazy-wait"><div class="list"><p class="empty"><strong>' + esc(err.message) + '</strong></p><button type="button" class="btn" data-lazy-retry="' + esc(lazyPane) + '">Try again</button></div></div>');
        // Only the wait ran out: if the load still finishes, the card clears itself and the pane shows.
        if (err && err.code === 'pane_timeout') loadPane(lazyPane).then(function () {
          lazyEl.querySelectorAll('.lazy-wait').forEach(function (n) { n.remove(); });
          lazyEl.setAttribute('data-lazy-ready', '1');
          if (state.pane === lazyPane) route(true);
        }, function () {});
      });
      runHooks(routeHooks, r);
      return;
    }
    if (PANES[r.pane]) { try { PANES[r.pane].load(r.args, { changed: changedPane }); } catch (err) { console.error(err); } }
    else if (r.pane === 'today') loadToday();
    else if (r.pane === 'sessions') { if (!reading || !state.sessions.length || changedPane) loadSessions(); if (reading) openSession(r.args[0], r.args[1]); }
    else if (r.pane === 'usage') loadUsage(false);
    state.lastLoad[r.pane] = Date.now();
    runHooks(routeHooks, r);
  }
  function runHooks(list, arg) { list.forEach(function (fn) { try { fn(arg); } catch (err) { console.error(err); } }); }
  // Back (7.0.30): the way he came, when this page made the entry behind (navBackTo). Otherwise one step up, the way
  // Control's Back does: a pane module may name the step above a nested reader (an archive chat goes back to its day,
  // not to the list), replacing this entry.
  function goBack() {
    if (typeof navBackTo === 'function' && navBackTo().path) { history.back(); return; }
    var r = parseRoute();
    var up = PANES[r.pane] && PANES[r.pane].up ? PANES[r.pane].up(r.args) : null;
    var step = typeof goReplace === 'function' ? goReplace : go;
    if (up) step(r.pane, up);
    else if (r.args.length && !isTabRoute(r.args)) step(r.pane);
    else step('today');
  }
  // '#/<pane>/t/<tab>' is the pane's list on one of its tabs, not a reader: the phone keeps the section switcher and Back
  // leaves the pane. Memories keeps its tab in the address this way, so a reload or a new browser lands on the same tab.
  function isTabRoute(args) { return args.length === 2 && args[0] === 't'; }
  // On a phone every vertical pixel counts: the top bar slides away while you scroll down a list and comes back the
  // moment you scroll up. 7.0.30 (item 1): never on a reader, where the top bar holds Back, so Back stays in reach on a
  // tall phone however far down he reads.
  var lastY = 0;
  function onScroll() {
    var y = Math.max(0, window.scrollY || 0);
    // Today/Settings in their own workspace: the top bar never tucks with document scroll.
    if (typeof pgFrameApplies === 'function' && pgFrameApplies()) { var heldBar = $('topbar'); barShow(heldBar); heldBar.classList.remove('scrolled'); lastY = 0; return; }
    // On a reader the bar stays (its Back is there). 7.0.33 A12: on the folded Duo too, where the bar now shows a named
    // Back (app.css); before, the bar tucked there and a tap meant for it landed on the page.
    var bar = $('topbar'), back = $('topbar-back'), onReader = !!(back && !back.classList.contains('hidden'));
    bar.classList.toggle('scrolled', y > 8);
    if (y < 60 || y < lastY - 4 || onReader) barShow(bar);
    else if (y > lastY + 4 && isPhone()) bar.classList.add('tucked');
    lastY = y;
  }
  function openMenu() {
    if (!menuFits()) return;
    var menu = $('section-menu');
    if (!menu.classList.contains('hidden')) return;
    var a = document.activeElement;
    MENU.opener = a && a !== document.body && !menu.contains(a) ? a : $('section-btn');
    menu.classList.remove('hidden');
    shellHold('menu');
    var btn = $('section-btn'); if (btn) btn.setAttribute('aria-expanded', 'true');
    var cur = document.querySelector('#section-menu [aria-current="page"]') || document.querySelector('#section-menu [data-goto]');
    if (cur) cur.focus();
  }
  // how: 'restore' (Escape, the backdrop) returns to the opener; 'route' (a pick, a route change, a breakpoint) leaves
  // focus to the route. Closing a closed picker does nothing, so route()'s own call never moves focus.
  function closeMenu(how) {
    var menu = $('section-menu');
    if (!menu || menu.classList.contains('hidden')) return;
    var had = menu.contains(document.activeElement), opener = MENU.opener;
    MENU.opener = null;
    menu.classList.add('hidden');
    shellFree('menu');
    var btn = $('section-btn'); if (btn) btn.setAttribute('aria-expanded', 'false');
    if (how === 'restore') focusBack(opener);
    else if (had || focusLost()) focusAfterRoute();
  }
  /** Up, Down, Home and End move between the picker's rows; Tab stays inside it. */
  function menuKey(e) {
    var menu = $('section-menu');
    if (trapTab(e, menu)) return true;
    var keys = { ArrowDown: 1, ArrowUp: -1, Home: 'first', End: 'last' }, k = keys[e.key];
    if (!k || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return false;
    var rows = focusablesIn(menu).filter(function (b) { return b.hasAttribute('data-goto'); });
    if (!rows.length) return false;
    var at = rows.indexOf(document.activeElement);
    var next = k === 'first' ? 0 : k === 'last' ? rows.length - 1 : at < 0 ? (k > 0 ? 0 : rows.length - 1) : (at + k + rows.length) % rows.length;
    e.preventDefault();
    rows[next].focus();
    return true;
  }
  // The section picker is a phone control: under 600 px wide, and never while the folded Duo's side rail shows (S4).
  function menuFits() { return !sideRail() && !window.matchMedia('(min-width: 600px)').matches; }
  var MENU = { opener: null };
  // ── modal layers (7.0.94 control usability audit S1-S4) ──
  // One answer to "is something modal on screen?" for the global shortcuts (Cmd/Ctrl+K here, Cmd/Ctrl+0-8 in shell.js):
  // a layer owns the keyboard while it shows, so a shortcut never changes the route or opens Ask behind it. The order is
  // top-most first: the image viewer, a native dialog (Start a session), Ask, the section picker, the Usage Dates sheet,
  // then Today's action sheet.
  function modalLayer() {
    if (window.COSWeb && window.COSWeb.readerMedia && window.COSWeb.readerMedia.isOpen()) return 'media';
    var dlg = document.querySelector('dialog[open]'); if (dlg) return 'dialog';
    // Ask and the picker open only over the page, so when one shows it is the top (Today's sheet defers Escape to Ask).
    var ask = $('ask-sheet'); if (ask && !ask.classList.contains('hidden')) return 'ask';
    var menu = $('section-menu'); if (menu && !menu.classList.contains('hidden')) return 'menu';
    var dates = $('u-range-back'); if (dates && !dates.classList.contains('hidden')) return 'dates';
    if (document.documentElement.classList.contains('ta-open')) return 'today-sheet';
    return '';
  }
  /** On screen and reachable: laid out, not under a hidden or inert ancestor. */
  function shownEl(el) {
    return !!(el && el.isConnected && el.getClientRects && el.getClientRects().length && !el.closest('[inert],[hidden],.hidden'));
  }
  function focusablesIn(root) {
    if (!root) return [];
    return Array.prototype.filter.call(root.querySelectorAll('a[href],button,input,select,textarea,summary,[tabindex]'), function (el) {
      return !el.disabled && el.getAttribute('tabindex') !== '-1' && !(el.tagName === 'INPUT' && el.type === 'hidden') && shownEl(el);
    });
  }
  /** Tab and Shift+Tab wrap inside root. Returns true when it moved focus itself. */
  function trapTab(e, root) {
    if (!e || e.key !== 'Tab' || e.altKey || e.metaKey || e.ctrlKey || !root) return false;
    var list = focusablesIn(root);
    if (!list.length) { e.preventDefault(); return true; }
    // Native date inputs have keyboard stops inside each field (month, day and year).
    if (document.activeElement && document.activeElement.type === 'date' && root.contains(document.activeElement)) return false;
    // Safari's default keyboard navigation may skip buttons entirely. Own the cycle while the sheet is open.
    var at = list.indexOf(document.activeElement);
    var next = at < 0 ? (e.shiftKey ? list.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + list.length) % list.length;
    e.preventDefault();
    list[next].focus();
    return true;
  }
  // The page behind a layer is inert while it shows (Today's sheet does the same, panes/today-actions.js). A layer only
  // frees what it held: the shell stays inert if something else had already made it so.
  var SHELL_HOLD = { by: '' };
  function shellHold(by) {
    var shell = $('app-shell');
    if (!shell || SHELL_HOLD.by || shell.hasAttribute('inert')) return;
    shell.setAttribute('inert', ''); SHELL_HOLD.by = by;
  }
  function shellFree(by) {
    var shell = $('app-shell');
    if (!shell || SHELL_HOLD.by !== by) return;
    SHELL_HOLD.by = '';
    if (!document.documentElement.classList.contains('ta-open')) shell.removeAttribute('inert');
  }
  /** Focus has nowhere visible to be: the body, a removed node, or a node that just hid. */
  function focusLost() {
    var a = document.activeElement;
    return !a || a === document.body || a === document.documentElement || !shownEl(a);
  }
  // The visible way to say "you are here" after a layer closes onto a route (S2): a reader's Back, the section picker's
  // button (it names the section), the rail's current pane when the rail shows (unfolded, or the folded Duo's strip).
  var ROUTE_FOCUS = ['#topbar-back', '#section-btn', '.rail-btn[aria-current="page"]', '.rail-settings[aria-current="page"]', '#nav-back', '[data-open-ask]'];
  function focusRouteTarget() {
    for (var i = 0; i < ROUTE_FOCUS.length; i++) {
      var els = document.querySelectorAll(ROUTE_FOCUS[i]);
      for (var j = 0; j < els.length; j++) if (shownEl(els[j])) { els[j].focus({ preventScroll: true }); return els[j]; }
    }
    return null;
  }
  // A layer closed by a navigation leaves focus to the destination: a pane that focuses its own field keeps it, and only
  // a lost focus lands on the route's visible target, once the new route has painted.
  var ROUTE_FOCUS_PENDING = { until: 0 };
  function focusAfterRoute() {
    ROUTE_FOCUS_PENDING.until = Date.now() + 2000;
    if (focusLost()) focusRouteTarget();
  }
  routeHooks.push(function () {
    if (!ROUTE_FOCUS_PENDING.until) return;
    var live = Date.now() < ROUTE_FOCUS_PENDING.until;
    ROUTE_FOCUS_PENDING.until = 0;
    if (live) setTimeout(function () { if (!modalLayer() && focusLost()) focusRouteTarget(); }, 0);
  });
  /** Put focus back where a layer was opened from, else on the route's visible target. */
  function focusBack(opener) {
    if (opener && shownEl(opener) && opener.focus) { opener.focus({ preventScroll: true }); return opener; }
    return focusRouteTarget();
  }
  // 7.0.33 A12 (Anand round 2, slide 27): no tap falls through a hidden top bar. Once the bar has slid away its band shows
  // the page, and a tap meant for the bar (Ask, Back) landed on whatever was there; on Settings that armed, then fired,
  // "Sign out every browser". Now, while the bar is away or still sliding back, the first tap in its band only brings
  // the bar back. Every page and size: the class is the test, so wherever the bar tucks, its band catches.
  var barBackAt = 0, barCatch = null;
  function barShow(bar) { if (bar.classList.contains('tucked')) { bar.classList.remove('tucked'); barBackAt = Date.now(); } }
  // Inside the bar's own band only: its height, and its own left and right (Q1: on the folded Duo the rail's top icon
  // sits beside the bar, and a tap on it while the bar was away was swallowed). The bar only moves up and down, so its
  // left and right hold while it is away.
  function barCatches(x, y) {
    var bar = $('topbar');
    if (!bar || !(y >= 0) || y >= bar.offsetHeight) return false;
    var r = bar.getBoundingClientRect ? bar.getBoundingClientRect() : null;
    if (r && !(x >= r.left && x < r.right)) return false;
    return bar.classList.contains('tucked') || Date.now() - barBackAt < BAR_SLIDE_MS;
  }
  var BAR_SLIDE_MS = 320;   // app.css: the bar's transform takes 220 ms; a little more for the finger
  document.addEventListener('pointerdown', function (e) {
    barCatch = null;
    if (!barCatches(e.clientX, e.clientY)) return;
    barCatch = { y: e.clientY, until: Date.now() + 1500 };
    barShow($('topbar')); lastY = Math.max(0, window.scrollY || 0);
  }, true);
  document.addEventListener('click', function (e) {
    var c = barCatch; barCatch = null;
    if (!c || Date.now() > c.until || Math.abs(e.clientY - c.y) > 24) return;
    e.preventDefault(); e.stopPropagation();
  }, true);

  // ── auth ────────────────────────────────────────────────
  // 7.0.19: the first paint (index.html #first-paint) ends the moment the sign-in card or the app shows, whichever
  // comes first, once. One layout report says how long it took, in the phone's own numbers: ms from navigation start to
  // the browser's first contentful paint (-1 when none was recorded before this point) and to this moment.
  var FIRST_PAINT = { done: false };
  function firstPaintDone(via) {
    if (FIRST_PAINT.done) return false;
    FIRST_PAINT.done = true;
    document.documentElement.classList.remove('fp-wait');
    // 7.0.35 (Q1 22:30): the page showed, so theme.js drops its slow-load deadline and takes the card away if it is up.
    try { if (window.CosLoad && typeof window.CosLoad.shown === 'function') window.CosLoad.shown(); } catch (_e) { /* the app shows anyway */ }
    try {
      var perf = window.performance, fcp = perf && perf.getEntriesByName ? perf.getEntriesByName('first-contentful-paint')[0] : null;
      var shown = perf && perf.now ? Math.round(perf.now()) : -1;
      // dcl: the browser's DOMContentLoaded; boot: when every script had run and boot started; rtt: the sign-in check's
      // round trip (-1 for a sign-in link, which checks with a login instead).
      var nav = perf && perf.getEntriesByType ? perf.getEntriesByType('navigation')[0] : null;
      var dcl = nav && typeof nav.domContentLoadedEventStart === 'number' ? Math.round(nav.domContentLoadedEventStart) : -1;
      if (typeof layoutCrumb === 'function') layoutCrumb('open-time', { fcp: fcp ? Math.round(fcp.startTime) : -1, shown: shown, via: via,
        dcl: dcl, boot: FIRST_PAINT.boot == null ? -1 : FIRST_PAINT.boot, rtt: FIRST_PAINT.rtt == null ? -1 : FIRST_PAINT.rtt });
    } catch (_e) { /* timing is a report only */ }
    // 7.0.35 A (W1_blank_open_scope.md): this open showed, so it is not lost. Opens before it that never showed (theme.js
    // counted them) are reported once, numbers only: how many, how long ago the last began, and how far it got.
    try {
      var lost = window.CosOpen && typeof window.CosOpen.done === 'function' ? window.CosOpen.done() : null;
      if (lost && Number(lost.n) > 0 && typeof layoutCrumb === 'function') {
        layoutCrumb('open-lost', { lost: Number(lost.n), ago: typeof lost.t === 'number' ? Math.max(0, Date.now() - lost.t) : -1, stage: String(lost.stage || '').slice(0, 8) });
      }
    } catch (_e) { /* a report only */ }
    return true;
  }
  function showAuth(message) {
    if (typeof firstPaintDone === 'function') firstPaintDone('auth');   // harnesses that run this alone have none
    readerImagesStop($('session-turns')); readerImagesStop($('ta-last'));
    if (typeof liveHide === 'function') { liveHide(); liveStopWatch(); LIVE.mode = 'idle'; }
    var alreadyOpen = !$('auth-gate').classList.contains('hidden');
    if (typeof CONN === 'object' && !$('app-shell').classList.contains('hidden')) CONN.lapsed = true;
    if (typeof authOffline === 'function') authOffline(false);
    $('app-shell').classList.add('hidden');
    $('auth-gate').classList.remove('hidden');
    // 7.0.23 regression (lapse_check, 08:2x): a frame class left on keeps html and body at one screen with overflow
    // hidden, so the gate could not scroll and Connect sat below a keyboard-height screen. The gate is a normal page;
    // showShell's route() puts the frame back (sxFrameSync) when the shell returns.
    document.documentElement.classList.remove('sx-frame');
    document.documentElement.classList.remove('sx-usage-page');
    document.documentElement.classList.remove('rd-frame');
    document.documentElement.classList.remove('messages-inbox');
    document.documentElement.classList.remove('messages-reading');
    document.documentElement.classList.remove('pg-frame');
    if (typeof pgPlaceDrop === 'function') pgPlaceDrop();
    // A later 401 from a pane still polling (W.api passes no message) must not blank what the gate already says:
    // the reason it opened, or "That code did not match" while the person retypes.
    if (!message && alreadyOpen) return;
    if (typeof authErrorPlace === 'function') authErrorPlace();
    setStatus($('auth-error'), message || '', true);
    $('auth-error').classList.toggle('hidden', !message);
    if (message && typeof authErrorReveal === 'function') authErrorReveal();
  }
  // ── BEGIN sign-in error placement (7.0.109) ──
  // Duo review 2026-11-29, screenshot 02: "That code did not match or has expired" sat under the two help lines, so on
  // the folded Duo it was under the keyboard's accessory bar. The line now sits right under the field being typed in
  // (the code, or the token's Show button), and if the keyboard still covers it, the page scrolls it up into the part of
  // the screen the keyboard leaves (visualViewport), with a 12 px margin. Once now and once after the keyboard settles.
  function authErrorPlace() {
    var err = $('auth-error'), tokenBlock = $('auth-token-block');
    if (!err || !tokenBlock) return;
    var anchor = tokenBlock.classList.contains('hidden') ? $('auth-code') : $('auth-token-show');
    if (!anchor || !anchor.parentNode || anchor.nextSibling === err) return;
    anchor.parentNode.insertBefore(err, anchor.nextSibling);
  }
  function authErrorReveal() {
    var nudge = function () {
      var err = $('auth-error'), vv = typeof window !== 'undefined' ? window.visualViewport : null;
      if (!err || err.classList.contains('hidden') || !vv || typeof err.getBoundingClientRect !== 'function') return;
      var r = err.getBoundingClientRect(), top = vv.offsetTop, bottom = vv.offsetTop + vv.height;
      var below = r.bottom + 12 - bottom;
      if (below > 0) window.scrollBy(0, Math.ceil(below));
      else if (r.top - 12 < top) window.scrollBy(0, Math.floor(r.top - 12 - top));
    };
    nudge();
    setTimeout(nudge, 300);
  }
  // ── END sign-in error placement ──
  function signedInOnce() { var shell = typeof $ === 'function' ? $('app-shell') : null; return !!(shell && !shell.classList.contains('hidden')) || CONN.lapsed; }
  function showShell(info) {
    if (typeof firstPaintDone === 'function') firstPaintDone('shell');   // harnesses that run this alone have none
    if (typeof signinRemember === 'function') signinRemember(info);
    if (typeof authOffline === 'function') authOffline(false);
    $('auth-gate').classList.add('hidden');
    $('app-shell').classList.remove('hidden');
    state.serverName = (info && info.serverName) || 'Your Mac';
    $('host-name').textContent = state.serverName.replace(/-/g, ' ');
    loadTailnetUrl();
    runHooks(shellHooks, info);
    if (typeof connPaint === 'function') connPaint();
    // 7.0.115 (Codex): a reload over a viewer's entry steps back over it BEFORE routing, so route() and the Back trail
    // read the entry the page really shows (the viewer is never reopened by a reload).
    var top = history.state, afterLand = function () { route(); if (typeof liveStart === 'function') liveStart(); restoreHeld(); setTimeout(prefetchPanes, 1500); };
    if (top && (top.cosImageDialog || top.cosImageViewer)) {
      var complete = false, timer = setTimeout(landed, 700);
      function landed() {
        if (complete) return;
        complete = true; clearTimeout(timer); window.removeEventListener('popstate', landed);
        var current = history.state;
        if (current && (current.cosImageDialog || current.cosImageViewer)) {
          var base = Object.assign({}, current); delete base.cosImageDialog; delete base.cosImageViewer;
          history.replaceState(base, '');
        }
        afterLand();
      }
      window.addEventListener('popstate', landed);
      try { history.back(); } catch (_e) { landed(); }
      return;
    }
    route();
    if (typeof liveStart === 'function') liveStart();   // 7.0.1: the one live stream for this page (a no-op if it is already open)
    // Reloaded with Today's overlay open: its history entry is still current. The overlay opens the same thing again
    // (panes/today-actions.js restore), so Back closes it; if it cannot load, the entry is unmarked.
    // 7.0.114 (Codex): a viewer is never reopened by a reload, so an entry of one (reader-media's cosImageViewer, the draft
    // photos' cosImageDialog) left current is first stepped back over; what was under it is restored at its own depth.
    function restoreHeld() {   // a declaration: the reload path above calls it before this line runs
      var held = history.state;
      if (held && held.cosTodayOverlay) {
        ensurePane('todayActions', 4000).then(function (m) { if (m && m.restore) m.restore(held); },
          function () { try { history.replaceState(null, ''); } catch (_e) {} });
      }
    }
    restoreHeld();
    setTimeout(prefetchPanes, 1500);
  }
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('[data-lazy-retry]');
    if (!b) return;
    var el = $('pane-' + b.getAttribute('data-lazy-retry'));
    if (el) el.querySelectorAll('.lazy-wait').forEach(function (n) { n.remove(); });
    route(true);
  });

  // ── one session list for every pane ────────────────────
  // /api/agent-sessions walks every session folder and runs a 2-3 s lock probe on the Mac (measured
  // 11/06 in the browser: 5.1 s on Sessions, 2.1 s on Work). Today, Sessions, Work and the section
  // stories all asked for it separately. Now there is one copy: a request younger than maxAgeMs is
  // answered from it, a request already on the wire is shared, and panes can paint the last copy at
  // once while a fresh one loads (sessionListCached).
  var SL = { data: null, at: 0, inflight: null, waiting: null, failed: false };
  function sessionList(maxAgeMs) {
    if (SL.data && Date.now() - SL.at < (maxAgeMs || 0)) return Promise.resolve(SL.data);
    if (SL.inflight) return SL.inflight;
    // kept=1 (server 7.0.25, lead 10:29): only a client that asks gets the kept rows (COS pins, folders, COS-started
    // sessions past the cap); the Mac app and the lens, which do not ask, get 7.0.18's list unchanged.
    SL.inflight = api('/api/agent-sessions?limit=80&sort=updated&kept=1').then(function (d) {
      // 7.0.5: a sessions read (Sessions pane or Today) that follows a failed one is a reconnect: Today's next summary
      // ask says so (requestBrief), once.
      if (SL.failed) { SL.failed = false; if (typeof BRIEF === 'object' && BRIEF) BRIEF.reconnect = true; }
      SL.data = d; SL.at = Date.now(); SL.inflight = null;
      // 7.0.1: a fresh list is corrected by the live model at once, so it never paints a state the stream already moved.
      // Only while a stream is open and live (review W1): reconnecting, busy or hidden, the list is the newest truth.
      if (typeof liveCanOverlay === 'function' && d && Array.isArray(d.sessions)) {
        if (liveCanOverlay()) liveOverlay(d.sessions, { placeholders: true, unknown: true });
        else if (liveOn()) LIVE.freshAt = SL.at;
      }
      noteWaiting(d);
      return d;
    }, function (err) { SL.inflight = null; SL.failed = true; throw err; });
    // 7.0.54: a read that lands or fails may start or stop the mark (mkSync). A branch of its own: callers still get the
    // read's own answer or failure.
    if (typeof mkSoon === 'function') SL.inflight.then(mkSoon, mkSoon);
    return SL.inflight;
  }
  function sessionListCached() { return SL.data ? { data: SL.data, at: SL.at } : null; }

  // ── 7.0.54: the COS mark at work (F1's final files, 23:05; the lead's 06:57 scope) ──
  // Three places: the rail's mark; where the rail's mark is hidden (a phone, the open Duo's short screen), the top bar's
  // mark, which takes its role (the lead, 07:40); and the mark on each Running row on Today. Each is one box the size
  // the flat SVG had (marks/: the glass still for rest, a 24-frame strip for work). A mark at work holds frame 03; at
  // most ONE on the whole page plays (2 s, steps(24), a transform), chosen here: the rail's mark if it is on screen,
  // else the top bar's mark if it is, else the first working Running row on screen. Waiting holds frame 00. Nothing plays while the page is hidden, under reduced
  // motion (CSS holds 03), or on a list that is not fresh: the rail and the rows say Working only from a list read in
  // the last 90 s and not failed since, or kept current by the live stream. COS jobs and the Ask box are their own
  // sources and never start the mark.
  var MK = { live: null, timer: null, soon: null, wired: false };
  var MK_MS = 2000, MK_FRESH_MS = 90000, MK_CHECK_MS = 15000;
  function mkRow(st) {
    if (!st) return '';
    return '<span class="mk mk-row" data-mk="' + st + '"' + (st === 'work' ? ' aria-label="working"' : ' aria-hidden="true"') + '><span class="mk-w"><span class="mk-s"></span></span></span>';
  }
  function mkReduced() { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_e) { return false; } }
  function mkFresh() {
    if (!SL.data || SL.failed) return false;
    return Date.now() - SL.at < MK_FRESH_MS || (typeof liveCanOverlay === 'function' && liveCanOverlay());
  }
  /** A session is working now: the Running card's own test (running_active, not waiting) on a fresh list. The rows are
   *  the shared list's own (SL.data.sessions): the copy whose age mkFresh measures, which every pane's read replaces and
   *  every live frame writes (liveLists). state.sessions can be an older array a pane still holds (Codex, 07:3x). */
  function mkWorking() {
    if (typeof liveSignedIn === 'function' && !liveSignedIn()) return false;
    if (!mkFresh()) return false;
    var rows = (SL.data && SL.data.sessions) || [];
    for (var i = 0; i < rows.length; i++) { var s = rows[i]; if (s && s.running_active && sxState(s) !== 'waiting') return true; }
    return false;
  }
  /** On screen: laid out, inside the window, and not clipped away by a scrolling box around it. */
  function mkOnScreen(el) {
    if (!el || !el.isConnected || typeof el.getBoundingClientRect !== 'function') return false;
    var r = el.getBoundingClientRect();
    if (!(r.width > 0 && r.height > 0)) return false;
    var top = 0, left = 0, bottom = window.innerHeight || 0, right = window.innerWidth || 0;
    for (var p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      // A top bar sliding away (tucked: 220 ms) is gone already; its own class change brings the mark back (mkWire).
      if (p.classList && p.classList.contains('tucked')) return false;
      var cs = window.getComputedStyle ? window.getComputedStyle(p) : null;
      if (cs && cs.visibility === 'hidden') return false;
      if (cs && /(auto|scroll|hidden|clip)/.test(cs.overflowX + ' ' + cs.overflowY)) {
        var pr = p.getBoundingClientRect();
        top = Math.max(top, pr.top); left = Math.max(left, pr.left); bottom = Math.min(bottom, pr.bottom); right = Math.min(right, pr.right);
      }
    }
    return r.bottom > top && r.top < bottom && r.right > left && r.left < right;
  }
  function mkSync() {
    MK.soon = null;
    var rail = document.querySelector('.rail-head .mk'), bar = document.querySelector('#section-btn .mk');
    var working = mkWorking();
    // 7.0.55 (the lead 09:32): live glass rows on screen take the motion; the rail and top-bar marks then rest (the still)
    // and no strip plays. Else the rail, else the top bar, else (the glass off or failed) the first working strip row.
    var glass = rgAnimating();
    var says = working && !glass ? 'work' : 'rest';
    [rail, bar].forEach(function (m) { if (m && m.getAttribute('data-mk') !== says) m.setAttribute('data-mk', says); });
    var pick = null;
    if (working && !glass && !document.hidden && !mkReduced()) {
      if (mkOnScreen(rail)) pick = rail;
      else if (mkOnScreen(bar)) pick = bar;
      else {
        var rows = document.querySelectorAll('#run-list .mk[data-mk="work"]');
        for (var i = 0; i < rows.length && !pick; i++) if (mkOnScreen(rows[i])) pick = rows[i];
      }
    }
    // Let go of the former winner, even if a redraw took it off the page (only mkSync ever sets the class, and only on it).
    if (MK.live && MK.live !== pick && MK.live.classList) MK.live.classList.remove('mk-live');
    if (pick && !pick.classList.contains('mk-live')) {
      // Every mark keeps one clock: a row redrawn under a live mark picks the loop up where it was, never at frame 00.
      pick.style.setProperty('--mk-delay', -(Date.now() % MK_MS) + 'ms');
      pick.classList.add('mk-live');
    }
    MK.live = pick;
    // A list goes stale without an event: look again every 15 s while anything says Working, never while hidden.
    if (working && !document.hidden) { if (!MK.timer) MK.timer = setInterval(mkSoon, MK_CHECK_MS); }
    else if (MK.timer) { clearInterval(MK.timer); MK.timer = null; }
  }
  function mkSoon() {
    if (typeof document === 'undefined' || !document) return;
    if (!MK.wired) mkWire();
    rgWake();
    if (document.hidden) { clearTimeout(MK.soon); mkSync(); return; }   // hidden: stop at once, no timer
    if (MK.soon) return;
    MK.soon = setTimeout(mkSync, 50);
  }
  function mkWire() {
    MK.wired = true;
    document.addEventListener('visibilitychange', mkSoon);
    window.addEventListener('pageshow', mkSoon);
    window.addEventListener('resize', mkSoon);
    document.addEventListener('scroll', mkSoon, { capture: true, passive: true });
    try {
      var mq = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
      if (mq && mq.addEventListener) mq.addEventListener('change', mkSoon); else if (mq && mq.addListener) mq.addListener(mkSoon);
    } catch (_e) {}
    // Focus mode, the short screen and the look are classes on <html>: the rail can come and go with them.
    // The top bar tucks and comes back on scroll: a class on #topbar.
    try {
      if (window.MutationObserver) {
        var mo = new MutationObserver(mkSoon);
        mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
        var tb = document.getElementById && document.getElementById('topbar');
        if (tb) mo.observe(tb, { attributes: true, attributeFilter: ['class'] });
      }
    } catch (_e) {}
  }
  // Today's lazy Running mark uses the same amber SVG and staggered pulse as the Mac companion page.
  // Until it mounts, the standard row mark stays in the badge line.
  var RG = { failed: false, panel: null, loading: false, list: null, rows: [] };
  function rgSlot(st, key) { return st ? '<span class="rg-slot" data-rg-key="' + esc(key) + '"></span>' : ''; }
  function rgRow(s, activeNow) {
    var k = splitSessionId(s.provider, s.session_id), st = sxState(s) === 'waiting' ? 'wait' : activeNow ? 'work' : '';
    if (!st) return null;
    return { key: k.provider + '|' + k.id, state: st };
  }
  function rgGlass() { var G = typeof window !== 'undefined' ? window.CosRunGlass : null; return G && typeof G.sync === 'function' ? G : null; }
  function rgFail() {
    RG.failed = true; RG.panel = null;
    document.querySelectorAll('.run-panel.rg-on').forEach(function (p) { p.classList.remove('rg-on'); });
    mkSoon();
  }
  /** After the Running rows are drawn: mount once on their panel, then tell the glass what the rows say. */
  function rgRender(list, rows) {
    RG.list = list; RG.rows = (rows || []).filter(Boolean);
    if (RG.failed) return;
    var panel = list && list.closest ? list.closest('.run-panel') : null, G = rgGlass();
    if (!panel) return;
    if (!G) {
      if (!RG.rows.length || RG.loading || typeof ensurePane !== 'function') return;
      RG.loading = true;
      ensurePane('runGlass').then(function () { RG.loading = false; if (rgGlass()) rgRender(RG.list, RG.rows); else rgFail(); },
        function () { RG.loading = false; rgFail(); });
      return;
    }
    if (RG.panel !== panel) {
      if (!G.mount(panel, { onFail: rgFail })) { rgFail(); return; }
      RG.panel = panel; panel.classList.add('rg-on');
    }
    G.sync(RG.rows);
    // Who plays may have changed (Codex 11:4x): on the lazy path the glass mounts after renderRunning's own look ran, so the
    // rail or top-bar mark would keep playing beside it until the next scroll or the 15 s look.
    mkSoon();
  }
  function rgWake() { var G = RG.panel ? rgGlass() : null; if (G && typeof G.wake === 'function') { try { G.wake(); } catch (_e) {} } }
  function rgAnimating() { var G = RG.panel && !RG.failed ? rgGlass() : null; try { return !!(G && typeof G.animating === 'function' && G.animating()); } catch (_e) { return false; } }
  // 6.99.27 (Miles 11/07 09:29, "a big delay to see the questions"): a session that has just gone to waiting may have
  // parked a question for this page. The question poll (panes/questions.js) reads at once rather than at its next turn.
  function questionsNudge() {
    var q = window.COSWeb && window.COSWeb.sessionQuestions;
    if (q && typeof q.nudge === 'function') { try { q.nudge(); } catch (_e) {} }
  }
  function noteWaiting(d) {
    var now = {}, fresh = false;
    ((d && d.sessions) || []).forEach(function (s) {
      if (!s || sxState(s) !== 'waiting') return;
      var k = splitSessionId(s.provider, s.session_id || s.id), key = k.provider + '|' + String(k.id).toLowerCase();
      now[key] = 1;
      if (!SL.waiting || !SL.waiting[key]) fresh = true;
    });
    SL.waiting = now;
    if (fresh) questionsNudge();
  }

  // ── live state (7.0.1) ──────────────────────────────────
  // Miles 11/07: the pet, the session rows, Today's counts and the running clocks showed the last fetch, not now. One
  // EventSource('/api/events') per page (docs/live-events-contract.md) tells the page when the server's own session
  // state moves: ids, states, counts and times only. The list (/api/agent-sessions) still carries every word; the
  // stream corrects its rows in place and asks for a fresh list when a session appears, leaves or replies.
  //   mode  'idle'         not started (signed out)
  //         'connecting'   a stream is opening; nothing painted differently yet
  //         'live'         a frame arrived inside the last 30 s: counts are live
  //         'reconnecting' the stream dropped or went quiet: "Reconnecting", the list read every 5 s until it is back
  //         'busy'         the server has no room for another stream (503): retried in 30 s, no fast polling
  //         'absent'       no /api/events (an older server, or COS_WEB_LIVE_EVENTS=0): exactly what 7.0.0 did
  // A hidden page holds no stream and runs no timer; coming back re-reads the list at once and resumes from the last
  // id (`?after=<epoch>.<seq>`, the contract's manual resume, since new EventSource cannot set Last-Event-ID).
  var LIVE_SILENT_MS = 30000, LIVE_POLL_MS = 5000, LIVE_WATCH_MS = 5000, LIVE_RETRY_MS = 3000, LIVE_RETRY_MAX_MS = 30000;
  var LIVE_BUSY_MS = 30000, LIVE_ABSENT_RECHECK_MS = 10 * 60000, LIVE_LIST_DEBOUNCE_MS = 1000, LIVE_STALE_MS = 30000, LIVE_REPLY_LIST_GAP_MS = 12000;
  var LIVE = {
    mode: 'idle', es: null, lastId: '', epoch: null, seq: -1, frameAt: 0, skew: 0, gotFrame: false,
    sessions: {},        // key (provider:sessionid, lowercase) -> LiveSession
    questions: null, queue: null, degraded: {},
    freshAt: 0,          // when the counts on screen were last confirmed: a frame on a live stream, or a list read
    retryMs: LIVE_RETRY_MS, retry: null, poll: null, watch: null, listTimer: null, paintTimer: null,
    absentAt: 0, hooks: [], gen: 0, pendingRows: [], pendingStructural: false, listAt: 0, listDue: 0, noteSaid: null
  };
  function liveOnMode(m) { return m === 'live' || m === 'reconnecting' || m === 'busy'; }
  function liveOn() { return liveOnMode(LIVE.mode); }
  /** The live model corrects list rows only while a stream is open and live. Reconnecting, busy or hidden, the list
   *  read is newer than the model (review W1). The model is kept only as the base a resume applies to. */
  function liveCanOverlay() { return LIVE.mode === 'live' && !!LIVE.es && LIVE.gotFrame; }
  function liveKey(provider, id) { return String(provider || 'claude').toLowerCase() + ':' + String(id || '').toLowerCase(); }
  function liveRowKey(s) { var k = splitSessionId(s.provider, s.session_id || s.id); return liveKey(k.provider, k.id); }
  // The contract's join (review B1): the full id, lowercase. The 8-character prefix joins only when one side is
  // exactly 8 characters (the list may carry a Claude tab under the registry's short id until it finds the
  // transcript) and only one candidate matches, the rule countFor uses on the server. Codex ids are UUIDv7: their
  // first 8 characters are a timestamp and stay the same for about 65 s, so a prefix alone joins parallel sessions.
  function liveSame(a, b) {
    if (a === b) return true;
    var ia = a.slice(a.indexOf(':') + 1), ib = b.slice(b.indexOf(':') + 1);
    if (a.slice(0, a.length - ia.length) !== b.slice(0, b.length - ib.length)) return false;
    // One side must BE the other's first 8 characters, so it is exactly 8 long: two full ids never join here.
    return ia.length === 8 ? ib.slice(0, 8) === ia : ia.slice(0, 8) === ib;
  }
  /** The one key in `keys` this key joins, or '' (none, or more than one by prefix). */
  function liveMatch(key, keys) {
    if (keys.indexOf(key) >= 0) return key;
    var hits = keys.filter(function (k) { return liveSame(key, k); });
    return hits.length === 1 ? hits[0] : '';
  }
  function liveIso(ms) { return typeof ms === 'number' && isFinite(ms) ? new Date(ms).toISOString() : null; }
  /** The list arrays on this page (usually one array, shared): every row a live frame must correct. */
  function liveLists() {
    var out = [];
    [SL.data && SL.data.sessions, state.sessions, typeof SX !== 'undefined' && SX ? SX.rows : null].forEach(function (a) { if (Array.isArray(a) && out.indexOf(a) < 0) out.push(a); });
    return out;
  }
  /** Write one LiveSession onto a list row, in the list's own fields (sxState, running_active, running). */
  // Claude: the registry and the hooks know whether the tab is open, so the stream decides open or closed too. Codex
  // and Cursor (review W2): the stream's "open" is only a 30-minute hook window, while the list reads the process
  // itself, so the list decides open or closed and alive; the stream moves working, waiting or idle and the times.
  function liveOwnsOpen(provider) { return String(provider || 'claude').toLowerCase() === 'claude'; }
  function liveWrite(row, ls) {
    var st = ls.state;
    if (!Object.prototype.hasOwnProperty.call(row, '_statusListActivityAt')) row._statusListActivityAt = row.last_activity_at;
    // The live feed carries state and clocks, not the description of a wait. Keep
    // list detail for the same wait, but don't put it on a newly observed one.
    if (st === 'waiting' && (row.agent_state !== 'waiting' || (row._liveTurnAt != null && ls.turnStartedAt != null && row._liveTurnAt !== ls.turnStartedAt))) row._statusWaitChanged = true;
    if (st === 'working') row.last_turn_ended = false;
    row._live = true;
    row._liveTurnAt = (st === 'working' || st === 'waiting') && typeof ls.turnStartedAt === 'number' ? ls.turnStartedAt : null;
    row.state_source = ls.source === 'registry' ? 'registry' : 'hook';
    row.running_active = st === 'working';
    if (liveOwnsOpen(ls.provider)) {
      row.running = st !== 'ended';
      row.alive = st !== 'ended';
      row.agent_state = st === 'working' ? 'running' : st === 'waiting' ? 'waiting' : st === 'ended' ? 'ended' : ls.failed ? 'failed' : 'idle';
    } else if (st === 'working' || st === 'waiting') {
      row.agent_state = st === 'working' ? 'running' : 'waiting';
    } else if (row.agent_state === 'running' || row.agent_state === 'waiting' || row.agent_state === 'idle' || row.agent_state === 'failed' || !row.agent_state) {
      row.agent_state = row.running === false ? 'ended' : ls.failed && st !== 'ended' ? 'failed' : 'idle';
    }
    if (row._liveTurnAt != null) row.state_since = liveIso(row._liveTurnAt);
    else if (typeof ls.updatedAt === 'number' && row._liveState !== st) row.state_since = liveIso(ls.updatedAt);
    if (typeof ls.updatedAt === 'number') row.last_activity_at = liveIso(ls.updatedAt);
    if (typeof ls.queued === 'number') row.queued_turns = ls.queued;
    row._liveState = st;
  }
  /** A session the stream says left the live model: no longer working or open (it may stay in the list as recent). */
  function liveForget(row) {
    row._live = false; row._liveTurnAt = null; row._liveState = '';
    row.running_active = false;
    if (!liveOwnsOpen(splitSessionId(row.provider, row.session_id || row.id).provider)) {
      // Codex and Cursor: still open or closed as the list says; only no longer working or waiting.
      if (row.agent_state === 'running' || row.agent_state === 'waiting') row.agent_state = row.running === false ? 'ended' : 'idle';
      return;
    }
    row.running = false;
    if (row.agent_state === 'running' || row.agent_state === 'waiting' || row.agent_state === 'idle') row.agent_state = 'ended';
  }
  /** Overlay the live model on the list rows. Returns what moved: { changed: [rows], added: n, unknown: n }. */
  function liveOverlay(rows, opts) {
    var o = opts || {}, out = { changed: [], added: 0, unknown: [] }, byJoin = {};
    Object.keys(LIVE.sessions).forEach(function (k) { var ls = LIVE.sessions[k]; byJoin[liveKey(ls.provider, ls.sessionId)] = ls; });
    var keys = Object.keys(byJoin), seen = {};
    (rows || []).forEach(function (row) {
      if (!row) return;
      var j = liveMatch(liveRowKey(row), keys), ls = j ? byJoin[j] : null;
      if (ls) {
        seen[j] = 1;
        var before = [row._liveState, row._liveTurnAt, row.queued_turns, row.agent_state].join('|');
        liveWrite(row, ls);
        if (before !== [row._liveState, row._liveTurnAt, row.queued_turns, row.agent_state].join('|')) out.changed.push(row);
      }
      // A row this page corrected before, now missing from a whole snapshot: it left. Never a row the stream never
      // spoke for (a Codex or Cursor session whose hooks never reach the server stays as the list says), and never
      // while the server says it could not read its registry (degraded: absence is not "nothing running").
      else if (o.whole && row._live && !LIVE.degraded.registry) { liveForget(row); out.changed.push(row); }
    });
    // A session the list has not caught up with yet: a placeholder row while it works or waits, so the pet and the
    // Running count move now, and a fresh list (debounced) brings its title.
    if (o.placeholders || o.unknown) {
      Object.keys(byJoin).forEach(function (j) {
        if (seen[j]) return;
        var ls = byJoin[j];
        out.unknown.push(j);
        if (!o.placeholders || (ls.state !== 'working' && ls.state !== 'waiting')) return;
        var row = { provider: ls.provider, session_id: ls.sessionId, id: ls.sessionId, title: 'New ' + providerLabel(ls.provider) + ' session', _placeholder: true, running: true, alive: true };
        liveWrite(row, ls);
        rows.unshift(row); out.added++; out.changed.push(row);
      });
    }
    return out;
  }
  /** Apply the live model to every list on the page, then repaint what shows. */
  function liveApply(whole) {
    if (!liveCanOverlay()) return { changed: 0, added: 0, unknown: 0 };
    var lists = liveLists(), changed = [], added = 0, unknown = [];
    lists.forEach(function (rows, i) {
      var r = liveOverlay(rows, { whole: whole, placeholders: i === 0, unknown: i === 0 });
      changed = changed.concat(r.changed); added += r.added; if (i === 0) unknown = r.unknown;
    });
    // A session the list has not shown yet: the snapshot and each new session already ask for one fresh list
    // (liveListSoon in liveFrame), so nothing more here.
    if (changed.length || added) livePaint(changed, added > 0);
    return { changed: changed.length, added: added, unknown: unknown.length };
  }
  function liveRunHooks(ev) { LIVE.hooks.slice().forEach(function (fn) { try { fn(ev); } catch (err) { console.error(err); } }); }
  // One frame. Returns false when the stream must be reopened (a gap or a server restart).
  function liveFrame(f) {
    if (!f || typeof f !== 'object' || typeof f.kind !== 'string') return true;
    var now = Date.now(), couldOverlay = liveCanOverlay();
    LIVE.frameAt = now;
    if (typeof f.at === 'number' && isFinite(f.at)) LIVE.skew = now - f.at;
    var stateFrame = f.kind === 'snapshot' || f.kind === 'session' || f.kind === 'session.removed' || f.kind === 'questions' || f.kind === 'queue';
    if (f.kind === 'snapshot') {
      LIVE.epoch = f.epoch; LIVE.seq = typeof f.seq === 'number' ? f.seq : -1;
      LIVE.sessions = {};
      (Array.isArray(f.sessions) ? f.sessions : []).forEach(function (ls) { if (ls && ls.sessionId) LIVE.sessions[liveKey(ls.provider, ls.sessionId)] = ls; });
      LIVE.questions = f.questions || null; LIVE.queue = f.queue || null;
      LIVE.degraded = f.degraded && typeof f.degraded === 'object' ? f.degraded : {};
    } else if (typeof f.seq === 'number') {
      if (LIVE.epoch !== null && f.epoch != null && f.epoch !== LIVE.epoch) return false;   // a new server life
      if (stateFrame ? f.seq > LIVE.seq + 1 : f.seq > LIVE.seq) return false;              // missed a frame
      if (stateFrame && f.seq <= LIVE.seq) return true;                                     // already applied
    }
    if (stateFrame && typeof f.seq === 'number') { LIVE.seq = f.seq; if (f.epoch != null) LIVE.epoch = f.epoch; LIVE.lastId = LIVE.epoch + '.' + LIVE.seq; }
    if (!LIVE.gotFrame) { LIVE.gotFrame = true; LIVE.retryMs = LIVE_RETRY_MS; }
    var wasMode = LIVE.mode;
    LIVE.mode = 'live';
    if (!LIVE.degraded.registry) LIVE.freshAt = now;
    liveStopPoll();
    // The first frame on a (re)opened stream, after a list read won (Reconnecting, busy, or hidden and back): the
    // resumed model corrects the rows again, including a resume that replayed nothing.
    if (!couldOverlay && f.kind !== 'snapshot') liveApply(false);
    if (f.kind === 'snapshot') {
      liveApply(true);
      liveListSoon();
      questionsNudge();
      liveRunHooks({ kind: 'snapshot' });
    } else if (f.kind === 'session' && f.session && f.session.sessionId) {
      var k = liveKey(f.session.provider, f.session.sessionId), was = LIVE.sessions[k];
      LIVE.sessions[k] = f.session;
      var r = liveApply(false);
      // The list carries the words and detail for this state. Coalesce state
      // changes and replies into the existing bounded refresh.
      var movedState = was && f.session.state !== was.state;
      if (f.change === 'added' || !was) liveListSoon();
      else if (movedState || (typeof f.session.replies === 'number' && f.session.replies > (was.replies || 0))) liveListSoon(LIVE_REPLY_LIST_GAP_MS);
      if (f.session.state === 'waiting' && (!was || movedState)) questionsNudge();
      liveRunHooks({ kind: 'session', key: k, session: f.session, previous: was || null, moved: r.changed });
    } else if (f.kind === 'session.removed') {
      var j = liveKey(f.provider, f.sessionId), gone = [];
      delete LIVE.sessions[j];
      var others = Object.keys(LIVE.sessions).map(function (k) { return liveKey(LIVE.sessions[k].provider, LIVE.sessions[k].sessionId); });
      liveLists().forEach(function (rows) {
        for (var i = rows.length - 1; i >= 0; i--) {
          var row = rows[i]; if (!row) continue;
          var rk = liveRowKey(row);
          // This row is the removed session's (by the same join), and no remaining live session claims it.
          if (liveMatch(rk, others.concat([j])) !== j) continue;
          if (row._placeholder) { rows.splice(i, 1); gone.push(row); } else if (row._live) { liveForget(row); gone.push(row); }
        }
      });
      if (gone.length) livePaint(gone, true);
      liveListSoon();
      liveRunHooks({ kind: 'session.removed', key: liveKey(f.provider, f.sessionId) });
    } else if (f.kind === 'questions') {
      LIVE.questions = { total: f.total, approvals: f.approvals, bySession: f.bySession };
      questionsNudge();   // the cards come from /api/session-questions (questions.js keeps its own poll as the fallback)
      liveRunHooks({ kind: 'questions' });
    } else if (f.kind === 'queue') {
      LIVE.queue = { total: f.total, bySession: f.bySession };
      liveRunHooks({ kind: 'queue' });
    }
    if (wasMode !== 'live') livePaint([], true);
    return true;
  }
  function liveUrl() { return '/api/events' + (LIVE.lastId ? '?after=' + encodeURIComponent(LIVE.lastId) : ''); }
  function liveVisible() { return !document.hidden; }
  function liveSignedIn() { var sh = $('app-shell'); return !!(sh && !sh.classList.contains('hidden')); }
  /** Open the one stream (never a second while one is open). */
  function liveOpen() {
    clearTimeout(LIVE.retry); LIVE.retry = null;
    if (LIVE.es || !liveVisible() || !liveSignedIn()) return;
    if (typeof EventSource !== 'function') { liveSetMode('absent'); return; }
    var es, gen = ++LIVE.gen;
    try { es = new EventSource(liveUrl()); } catch (_e) { liveSetMode('absent'); return; }
    LIVE.es = es; LIVE.gotFrame = false;
    if (LIVE.mode !== 'live' && LIVE.mode !== 'reconnecting' && LIVE.mode !== 'busy') LIVE.mode = 'connecting';
    LIVE.frameAt = Date.now();
    es.onmessage = function (ev) {
      if (LIVE.es !== es || gen !== LIVE.gen) return;
      var f; try { f = JSON.parse(ev.data); } catch (_e) { return; }
      if (liveFrame(f) === false) {
        // A gap or a new server life: reopen. A gap resumes from the last applied id; a new life starts fresh.
        if (f && f.epoch != null && LIVE.epoch !== null && f.epoch !== LIVE.epoch) { LIVE.lastId = ''; LIVE.epoch = null; LIVE.seq = -1; }
        liveClose(); liveOpen();
      }
    };
    es.onerror = function () {
      if (LIVE.es !== es || gen !== LIVE.gen) return;
      if (!LIVE.gotFrame) {
        // Never got a frame: EventSource hides the status, so one GET reads it (the readers' fallback-status pattern).
        liveClose();
        liveProbe(gen);
        return;
      }
      // The stream had been live. The browser reconnects on its own with Last-Event-ID while readyState is 0; a closed
      // stream (2) is reopened here with ?after. Either way the page says so and reads the list until a frame lands.
      LIVE.gotFrame = false;
      if (es.readyState === 2) { liveClose(); liveReconnect(); }
      else liveSetMode('reconnecting');
    };
    liveStartWatch();
  }
  function liveClose() {
    if (LIVE.es) { try { LIVE.es.close(); } catch (_e) {} }
    LIVE.es = null; LIVE.gen++;
  }
  // What the route answered, read once without signing the page out: 404 (no route, or the switch off) and 401 or 403
  // mean no live stream here, so the page does exactly what 7.0.0 did. 503 is a full server. Anything else (a
  // network failure, a 200 that dropped) is a stream to reopen.
  function liveProbe(gen) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, 10000) : null;
    fetch(liveUrl(), { headers: { 'X-COS-Web': '1', Accept: 'text/event-stream' }, credentials: 'same-origin', signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        var code = res.status, type = '';
        try { type = String((res.headers && res.headers.get && res.headers.get('content-type')) || ''); } catch (_e) { type = ''; }
        if (ctrl) ctrl.abort();
        return { code: code, stream: type.indexOf('text/event-stream') === 0 };
      }, function () { return { code: 0, stream: false }; })
      .then(function (r) {
        if (timer) clearTimeout(timer);
        if (LIVE.es || LIVE.mode === 'idle') return;
        if (r.code === 503) { liveSetMode('busy'); LIVE.retry = setTimeout(liveOpen, LIVE_BUSY_MS); return; }
        if (r.code === 0 || (r.code === 200 && r.stream)) { liveReconnect(); return; }
        // 404, 401, 403, any other status, or a 200 that is not a stream: polling as today.
        liveSetMode('absent');
      });
  }
  function liveReconnect() {
    liveSetMode('reconnecting');
    clearTimeout(LIVE.retry);
    var wait = LIVE.retryMs;
    LIVE.retryMs = Math.min(LIVE.retryMs * 2, LIVE_RETRY_MAX_MS);
    LIVE.retry = setTimeout(liveOpen, wait);
  }
  function liveSetMode(m) {
    var was = LIVE.mode;
    LIVE.mode = m;
    if (m === 'absent') {
      // Exactly 7.0.0: no stream, no extra timer, no label. Rows this page corrected keep their last values until the
      // next list read replaces them, as 7.0.0's rows did.
      liveClose(); liveStopPoll(); liveStopWatch(); clearTimeout(LIVE.retry); LIVE.retry = null;
      LIVE.absentAt = Date.now(); LIVE.sessions = {};
    }
    if (m === 'reconnecting') liveStartPoll(); else if (m !== 'live') liveStopPoll();
    if (was === 'live' && m !== 'live') liveLetGo();
    if (was !== m && (liveOnMode(was) || liveOnMode(m))) livePaint([], true);
  }
  /** Leaving live (review W1): placeholder rows go, and no row keeps a live mark the next list read would not
   *  replace. The model stays only as the base a resume applies to; nothing overlays it until a frame lands. */
  function liveLetGo() {
    liveLists().forEach(function (rows) {
      for (var i = rows.length - 1; i >= 0; i--) {
        var row = rows[i]; if (!row) continue;
        if (row._placeholder) rows.splice(i, 1); else if (row._live) { row._live = false; row._liveTurnAt = null; row._liveState = ''; }
      }
    });
  }
  // ── the fallbacks: a watchdog for a quiet stream, and the 5 s list read while reconnecting ──
  function liveStartWatch() {
    if (LIVE.watch) return;
    LIVE.watch = setInterval(function () {
      if (!liveVisible()) return;
      if ((LIVE.mode === 'live' || LIVE.mode === 'connecting' || LIVE.mode === 'reconnecting') && LIVE.es && Date.now() - LIVE.frameAt > LIVE_SILENT_MS) {
        // No frame of any kind for 30 s (the heartbeat is every 15 s): the stream is dead whatever readyState says.
        liveClose(); liveReconnect();
      }
      if (liveOn() || LIVE.mode === 'connecting') liveNoteTick();
    }, LIVE_WATCH_MS);
  }
  function liveStopWatch() { clearInterval(LIVE.watch); LIVE.watch = null; }
  function liveStartPoll() {
    if (LIVE.poll) return;
    LIVE.poll = setInterval(function () { if (liveVisible() && LIVE.mode === 'reconnecting') livePollOnce(); }, LIVE_POLL_MS);
  }
  function liveStopPoll() { clearInterval(LIVE.poll); LIVE.poll = null; }
  /** Read the list now, and swap it in on every pane that shows it. Resolves when it landed (or failed). */
  function livePollOnce() {
    var before = SL.data && SL.data.sessions;
    LIVE.listAt = Date.now();
    var keysOf = function (a) { return (a || []).map(function (s) { return s ? liveRowKey(s) : ''; }).join(','); };
    return sessionList(0).then(function (d) {
      var rows = (d && d.sessions) || [];
      var moved = keysOf(before) !== keysOf(rows);
      if (state.sessions === before || !state.sessions || !state.sessions.length) state.sessions = rows;
      if (typeof SX !== 'undefined' && SX && SX.rows === before) {
        SX.rows = rows; SX.loadedAt = Date.now();
        if (SX.error) { SX.error = ''; moved = true; }
      }
      LIVE.freshAt = Date.now();
      if (liveOn()) livePaint(rows, moved);
      return true;
    }, function () { if (liveOn()) livePaint([], false); return false; });
  }
  /** A fresh list soon (debounced), for the words of a session that appeared, left or replied. With `gapMs` (a reply),
   *  no sooner than gapMs after the last list read, and never later than a read already due. */
  function liveListSoon(gapMs) {
    var now = Date.now(), due = now + LIVE_LIST_DEBOUNCE_MS;
    if (gapMs) {
      if (LIVE.listTimer) return;   // a read is already due; it brings this reply's words too
      due = Math.max(due, (LIVE.listAt || 0) + gapMs);
    }
    clearTimeout(LIVE.listTimer);
    LIVE.listDue = due;
    LIVE.listTimer = setTimeout(function () { LIVE.listTimer = null; if (liveVisible()) livePollOnce(); }, due - now);
  }
  // ── coming back: visible, back from the back-forward cache, back online ──
  function liveResume() {
    if (!liveSignedIn()) return;
    var wasOn = liveOn();
    if (LIVE.mode === 'absent') {
      // 7.0.0 behaviour; look again only after a long while (a server updated or switched on since). That look is one
      // stream attempt, nothing else: the panes read what 7.0.0 read.
      if (Date.now() - LIVE.absentAt < LIVE_ABSENT_RECHECK_MS) return;
      LIVE.mode = 'connecting';
    }
    if (LIVE.mode === 'idle') return;
    if (wasOn) livePollOnce();
    if (!LIVE.es) { clearTimeout(LIVE.retry); LIVE.retry = null; LIVE.retryMs = LIVE_RETRY_MS; liveOpen(); }
    liveStartWatch();
    liveTickStart();   // stops itself at once when nothing on screen ticks
    liveNoteTick();
  }
  function liveHide() {
    // A hidden page holds no stream (a locked phone drops it anyway) and runs no live timer: not the stream, the list
    // read, the retry, the watchdog or the 1 s clock (ghost note 1).
    liveClose(); liveStopPoll(); liveStopWatch(); liveTickStop(); clearTimeout(LIVE.retry); LIVE.retry = null; clearTimeout(LIVE.listTimer); LIVE.listTimer = null;
  }
  function liveStart() {
    if (LIVE.mode !== 'idle') return;
    LIVE.mode = 'connecting';
    liveOpen();
  }
  // ── honesty: how old the counts on screen are ──
  /** "As of 2 min ago" when the counts are older than 30 s and the page is not live; '' when live, or with no stream
   *  at all (7.0.0 showed none). */
  function liveAge(now) {
    if (LIVE.mode === 'idle' || LIVE.mode === 'absent' || LIVE.mode === 'connecting') return '';
    var at = Math.max(LIVE.freshAt || 0, LIVE.mode === 'live' && !LIVE.degraded.registry ? LIVE.frameAt : 0);
    if (!at) return '';
    var s = Math.max(0, ((now || Date.now()) - at) / 1000);
    if (s * 1000 < LIVE_STALE_MS) return '';
    if (s < 60) return 'As of ' + Math.floor(s) + ' s ago';
    if (s < 3600) return 'As of ' + Math.floor(s / 60) + ' min ago';
    return 'As of ' + Math.floor(s / 3600) + ' h ago';
  }
  /** The running clock: "12s", "4m 12s", "1h 5m". */
  function liveClock(sec) {
    var s = Math.max(0, Math.floor(sec));
    if (s < 60) return s + 's';
    if (s < 3600) return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
    return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
  }
  /** Seconds a working row has run: from the stream's turnStartedAt (skew from the frame's `at`), else the row's own
   *  state_since on the Mac's clock. */
  function liveElapsed(row, now) {
    var t = now || Date.now();
    if (row && typeof row._liveTurnAt === 'number') return (t - LIVE.skew - row._liveTurnAt) / 1000;
    var d = row ? toDate(row.state_since || row.last_activity_at) : null;
    return d ? (sxServerTime(t) - d.getTime()) / 1000 : 0;
  }
  /** Server ms a row's clock counts from, for the data attribute the 1 s tick reads. */
  function liveSince(row) {
    if (row && typeof row._liveTurnAt === 'number') return row._liveTurnAt;
    var d = row ? toDate(row.state_since || row.last_activity_at) : null;
    return d ? d.getTime() - SX_CLOCK.skew - LIVE.skew : null;
  }
  // ── the 1 s tick: every running clock on screen, never on a hidden page ──
  var LIVE_TICK = { timer: null };
  function liveTickStart() {
    if (LIVE_TICK.timer) return;
    LIVE_TICK.timer = setInterval(liveTickOnce, 1000);
  }
  function liveTickStop() { clearInterval(LIVE_TICK.timer); LIVE_TICK.timer = null; }
  function liveTickOnce() {
    if (document.hidden) return;   // paused while hidden; visible again paints at once (liveResume, liveNoteTick)
    var els = document.querySelectorAll('[data-live-since]'), now = Date.now();
    if (!els.length && !liveNoteBusy()) { liveTickStop(); return; }
    for (var i = 0; i < els.length; i++) {
      var since = Number(els[i].getAttribute('data-live-since'));
      if (isFinite(since)) els[i].textContent = liveClock((now - LIVE.skew - since) / 1000);
    }
    liveNoteTick();
  }
  // Repaints are batched: a burst of frames paints once.
  function livePaint(rows, structural) {
    LIVE.pendingRows = (LIVE.pendingRows || []).concat(rows || []);
    LIVE.pendingStructural = LIVE.pendingStructural || !!structural;
    if (LIVE.paintTimer) return;
    LIVE.paintTimer = setTimeout(function () {
      var r = LIVE.pendingRows || [], st = LIVE.pendingStructural;
      LIVE.paintTimer = null; LIVE.pendingRows = []; LIVE.pendingStructural = false;
      try { liveRepaint(r, st); } catch (err) { console.error(err); }
    }, 30);
  }
  // ── the session pet (Today) ─────────────────────────────
  // Same pet and the same pose rule as COS Control (PetSpritePose.resolve): waiting with nothing running
  // is "waiting", then one, two, three, four or more sessions in play are working, duel, trio, swarm, an open
  // quiet session is "patrol", none is "idle". Strips come from /api/web-pet, resized and cut for a phone.
  var PET = { manifest: null, fetchedAt: 0, pose: null, timer: null, frame: 0, token: 0 };
  // This browser's pet settings (Settings > Pet): which pet, and whether Today shows it. Per browser, like the theme.
  var PET_KEY = 'cos-web-pet';
  function petPrefs() {
    var p = readStore(PET_KEY);
    var pet = typeof p.pet === 'string' && /^(mac|(shipped|gallery):[a-z0-9][a-z0-9-]{0,80})$/.test(p.pet) ? p.pet : 'mac';
    // 7.0.33 A13 (Anand round 2, slide 9): where it shows. 'today' as before, or 'bar': small in the top bar on a phone.
    return { pet: pet, show: p.show !== false, place: p.place === 'bar' ? 'bar' : 'today' };
  }
  function setPetPrefs(next) {
    var cur = petPrefs();
    var merged = { pet: next.pet != null ? next.pet : cur.pet, show: next.show != null ? !!next.show : cur.show, place: next.place != null ? (next.place === 'bar' ? 'bar' : 'today') : cur.place };
    writeStore(PET_KEY, merged);
    // Forget the old pet's manifest and loop; Today repaints with the new choice next time it shows.
    PET.manifest = null; PET.fetchedAt = 0; PET.pose = null; PET.token++; petStop();
    var box = $('today-pet');
    if (box) { box.innerHTML = ''; box.classList.add('hidden'); }
    placePet();
    if ((state.pane === 'today' || petInBar()) && state.sessions) renderPet(state.sessions);
    return merged;
  }
  var PET_HEIGHT = 140;
  var PET_INSET = 1; // display px trimmed from each side of a frame (Session 1 polish, 2026-12-06)
  // 6.99.27 (Miles 11/07 09:29, "there wasn't an option for the pet to interact with the questions"): the questions
  // this page holds (panes/questions.js), the ones that can be answered here. One key per session, as Needs you keys
  // them.
  function petQuestions() {
    var q = window.COSWeb && window.COSWeb.sessionQuestions;
    var items = q && typeof q.itemsFor === 'function' ? q.itemsFor('') : [];
    return (items || []).filter(function (it) { return it && it.sessionId; });
  }
  function petQKey(it) { var k = splitSessionId(it.provider, it.sessionId); return k.provider + '|' + k.id; }
  function petPose(sessions, questions) {
    var working = 0, waiting = 0, alive = 0, asked = {};
    var qs = questions || [];
    qs.forEach(function (it) { asked[petQKey(it).toLowerCase()] = 1; });
    sessions.forEach(function (s) {
      var st = sxState(s);
      // Working is the Running card's own test (running_active), so the caption under the pet never
      // disagrees with the Running count beside it (11/06: the pet said 3 while the card said 2).
      if (s.running_active) working++;
      // A session whose question the caption already leads with is not counted again as waiting on you.
      else if (st === 'waiting' && !asked[petKey(s).toLowerCase()]) waiting++;
      if (s.running || s.running_active) alive++;
    });
    var pose;
    // COS Control's rule (PetSpritePose.resolve): attention outranks every count pose. A question waiting here is the
    // web's attention: it needs you, and this page can answer it.
    if (qs.length) pose = 'attention';
    else if (waiting > 0 && working === 0) pose = 'waiting';
    else if (working + waiting >= 4) pose = 'swarm';
    else if (working + waiting === 3) pose = 'trio';
    else if (working + waiting === 2) pose = 'duel';
    else if (working + waiting === 1) pose = 'working';
    else pose = alive > 0 ? 'patrol' : 'idle';
    // QA 6.99.27 (User 6): a permission request is an approval, counted apart from the questions.
    var approvals = qs.filter(function (it) { return it.kind === 'approval'; }).length;
    return { pose: pose, working: working, waiting: waiting, questions: qs.length - approvals, approvals: approvals };
  }
  // COS Control's fallbacks (PetSpritePose.fallbackPoses) for a pet that has no strip for the pose.
  var PET_FALLBACK = { attention: ['error', 'waiting', 'idle'], patrol: ['idle'], duel: ['swarm', 'working', 'idle'], trio: ['swarm', 'duel', 'working', 'idle'],
    swarm: ['duel', 'trio', 'working', 'idle'], working: ['idle'], waiting: ['idle'] };
  function petPoseIn(poses, want) {
    if (poses[want]) return want;
    var chain = PET_FALLBACK[want] || [];
    for (var i = 0; i < chain.length; i++) if (poses[chain[i]]) return chain[i];
    return poses.idle ? 'idle' : Object.keys(poses)[0];
  }
  // 6.99.26 (Miles 11/07, "Open what matters"): the sessions behind the pet's caption, by the same test petPose
  // counts with, so a tap opens what the caption says. In play: waiting on you, then running. Done today rides along in
  // the list, never in the count.
  function petPlay(sessions) {
    var waiting = [], running = [], done = [], today = new Date().toDateString();
    (sessions || []).forEach(function (s) {
      var st = sxState(s);
      if (s.running_active) running.push(s);
      else if (st === 'waiting') waiting.push(s);
      else if ((st === 'recent' || st === 'stale') && !sxKeepWarm(s)) {
        var d = toDate(s.last_activity_at || s.state_since);
        if (d && d.toDateString() === today) done.push(s);
      }
    });
    return { waiting: waiting, running: running, done: done };
  }
  function petKey(s) { var k = splitSessionId(s.provider, s.session_id || s.id); return k.provider + '|' + k.id; }
  // One session in play opens its own sheet (waiting: the question card or reply box; else the Running peek); several
  // open the short list; none does nothing.
  function petTap(t) {
    // A question waiting here comes first: one session's question opens its card in the overlay; questions from
    // several sessions open the list, question rows first.
    var qs = petQuestions(), qkeys = {};
    qs.forEach(function (it) { qkeys[petQKey(it)] = 1; });
    var qk = Object.keys(qkeys);
    if (qk.length === 1) return openTodayAction(t, 'wait', qk[0]);
    if (qk.length > 1) return openTodayAction(t, 'pet', '');
    var p = petPlay(state.sessions || []), n = p.waiting.length + p.running.length;
    if (!n) return;
    if (n > 1) return openTodayAction(t, 'pet', '');
    var s = p.waiting[0] || p.running[0];
    openTodayAction(t, sxState(s) === 'waiting' ? 'wait' : 'run', petKey(s));
  }
  function petButtonState(box, c, label) {
    var btn = box.querySelector('.pet-btn');
    if (!btn) return;
    var any = c.working + c.waiting + (c.questions || 0) + (c.approvals || 0) > 0;
    btn.setAttribute('aria-label', any ? label + '. Open' : label);
    btn.setAttribute('aria-disabled', any ? 'false' : 'true');
  }
  function petCaption(c) {
    var parts = [];
    // A question or an approval waiting here leads (6.99.27): "1 question for you", "1 approval for you", or
    // "1 question and 1 approval for you" (QA 6.99.27, User 6: approvals were counted as questions).
    var asks = [];
    if (c.questions) asks.push(c.questions === 1 ? '1 question' : c.questions + ' questions');
    if (c.approvals) asks.push(c.approvals === 1 ? '1 approval' : c.approvals + ' approvals');
    if (asks.length) parts.push(asks.join(' and ') + ' for you');
    if (c.working) parts.push(c.working + ' running');
    if (c.waiting) parts.push(c.waiting + ' waiting on you');
    return parts.length ? parts.join(', ') : 'Nothing running';
  }
  function petStop() { clearTimeout(PET.timer); PET.timer = null; }
  function petPaint(el, spec, frame, scale) {
    var chunk = Math.floor(frame / spec.perChunk), inChunk = frame % spec.perChunk;
    var count = Math.min(spec.perChunk, spec.frames - chunk * spec.perChunk);
    el.style.backgroundImage = 'url("' + spec.chunks[chunk] + '")';
    // Each frame's offset comes from the drawn sheet's own cell width, and the window shows the cell less
    // PET_INSET px per side, so a rounded offset or a fractional page zoom never samples a neighbouring cell.
    var sheetWidth = Math.round(count * spec.frameWidth * scale);
    el.style.backgroundSize = sheetWidth + 'px ' + PET_HEIGHT + 'px';
    el.style.backgroundPosition = '-' + (Math.round(inChunk * sheetWidth / count) + PET_INSET) + 'px 0';
  }
  function petLoadImages(spec) {
    return Promise.all(spec.chunks.map(function (url) {
      return new Promise(function (resolve, reject) { var im = new Image(); im.onload = function () { resolve(im); }; im.onerror = reject; im.src = url; });
    }));
  }
  // A shuffled bag visits each opponent once and never repeats across a bag boundary.
  function petOpponentBag(count) {
    var bag = [], previous = -1;
    return function () {
      if (!bag.length) {
        for (var i = 0; i < count; i++) bag.push(i);
        for (var j = count - 1; j > 0; j--) {
          var k = Math.floor(Math.random() * (j + 1)), item = bag[j]; bag[j] = bag[k]; bag[k] = item;
        }
        if (bag[0] === previous) {
          var other = 1 + Math.floor(Math.random() * (count - 1)); bag[0] = bag[other]; bag[other] = previous;
        }
      }
      previous = bag.shift(); return previous;
    };
  }
  function playPetOpponents(box, el, spec, scale, token) {
    var sheets = spec.opponents.map(function (chunks) { return Object.assign({}, spec, { chunks: chunks }); });
    var pick = petOpponentBag(sheets.length), current = pick(), cycle = 0;
    var started = performance.now(), interval = spec.interval * 1000;
    var step = function () {
      if (token !== PET.token) return;
      if (document.hidden || (state.pane !== 'today' && !petInBar())) { PET.timer = null; return; }
      var now = performance.now(), tick = Math.floor((now - started) / interval);
      var nextCycle = Math.floor(tick / spec.frames);
      if (nextCycle > cycle) { current = pick(); cycle = nextCycle; }
      PET.frame = tick % spec.frames;
      petPaint(el, sheets[current], PET.frame, scale);
      var card = box.querySelector('.pet-card .pet-sprite');
      if (card) petPaint(card, sheets[current], PET.frame, scale);
      PET.timer = setTimeout(step, Math.max(1, started + (tick + 1) * interval - performance.now()));
    };
    step();
  }
  // Folded (one column) the pet sits above the story. Unfolded (two columns, the same 760px line as
  // .today-cols in app.css) it moves to the top of the right-hand column, above Needs you (Miles 11/06).
  var PET_WIDE = window.matchMedia ? window.matchMedia('(min-width: 760px)') : null;
  // 7.0.33 A13 (Anand round 2, slide 9; Miles 12:43, the three choices and Anand's top bar mock): "In the top bar" puts the
  // same pet, small and round, in a phone's top bar left of Ask, on every page; a tap opens a card under it (the pet, its
  // line, Change pet and Hide). The folded and the open Duo have the rail instead of that bar: there it stays on Today
  // until its place there is chosen (render sent to the lead). The default stays On Today.
  var PET_BAR_MQ = window.matchMedia ? window.matchMedia('(min-width: 600px)') : null;
  function petInBar() { var p = petPrefs(); return p.show && p.place === 'bar' && !(PET_BAR_MQ && PET_BAR_MQ.matches) && !(typeof sideRail === 'function' && sideRail()); }
  function placePet() {
    var box = $('today-pet'), side = document.querySelector('#pane-today .today-side'), rec = $('today-rec');
    if (!box || !side || !rec) return;
    var bar = $('topbar'), ask = bar && bar.querySelector('[data-open-ask]');
    if (petInBar() && ask) { if (ask.previousElementSibling !== box) bar.insertBefore(box, ask); box.classList.add('in-bar'); return; }
    box.classList.remove('in-bar'); petCardClose();
    if (PET_WIDE && PET_WIDE.matches) { if (side.firstElementChild !== box) side.insertBefore(box, side.firstElementChild); }
    else if (rec.previousElementSibling !== box) rec.parentNode.insertBefore(box, rec);
  }
  function petReplace() { placePet(); if (petInBar() && state.sessions) renderPet(state.sessions); }
  [PET_WIDE, PET_BAR_MQ].forEach(function (mq) { if (mq) { if (mq.addEventListener) mq.addEventListener('change', petReplace); else if (mq.addListener) mq.addListener(petReplace); } });
  // The card under the small pet, as in Anand's mock: the pet, its line (petCaption, the words Today shows under it), one
  // more line when nothing runs, then Change pet and Hide. With something to open, the pet and its line open it, as the
  // pet on Today does (petTap). Hide turns the pet off and says where it comes back.
  var PET_IDLE_LINE = 'I\u2019ll wave when an agent starts.';
  function petCardToggle() {
    var box = $('today-pet'); if (!box) return;
    if (box.querySelector('.pet-card')) return petCardClose();
    var cap = box.querySelector('.pet-caption'), txt = cap ? cap.textContent : '', btn = box.querySelector('.pet-btn');
    var live = btn && btn.getAttribute('aria-disabled') === 'false';
    box.insertAdjacentHTML('beforeend', '<div class="pet-card" role="dialog" aria-label="Your pet">' +
      '<button type="button" class="pet-card-head" data-today="pet-open"' + (live ? '' : ' aria-disabled="true"') + '><span class="pet-card-pet" aria-hidden="true"></span>' +
      '<span class="pet-card-text"><span class="pet-card-title"></span>' + (txt === 'Nothing running' ? '<span class="pet-card-sub">' + esc(PET_IDLE_LINE) + '</span>' : '') + '</span></button>' +
      '<div class="pet-card-acts"><button type="button" class="cx-btn quiet" data-goto="settings/pet">Change pet</button><button type="button" class="cx-btn quiet" data-action="pet-hide">Hide</button></div></div>');
    box.querySelector('.pet-card-title').textContent = txt;
    var art = box.querySelector('.pet-btn .pet-still, .pet-btn .pet-sprite');
    if (art) box.querySelector('.pet-card-pet').appendChild(art.cloneNode(true));
    if (btn) btn.setAttribute('aria-expanded', 'true');
    petCardPlace(box.querySelector('.pet-card'));
  }
  // The card hangs under the pet, but never over a banner's own buttons (the sign-in notice's Hide, the question banner's
  // Answer, lead 12:5x): if it would cover one, it sits just below the lowest such banner instead.
  function petCardPlace(card) {
    if (!card || !card.getBoundingClientRect) return;
    var c = card.getBoundingClientRect(), drop = 0;
    document.querySelectorAll('#conn-notice:not([hidden]) button, #sq-host:not([hidden]) button, #sq-host:not([hidden]) a, .rec-banner').forEach(function (b) {
      var r = b.getBoundingClientRect();
      if (r.width && r.height && r.left < c.right && r.right > c.left && r.top < c.bottom && r.bottom > c.top) {
        var host = b.closest('#conn-notice, #sq-host'), h = host ? host.getBoundingClientRect() : r;   // the recording banner is its own button
        drop = Math.max(drop, h.bottom + 8 - c.top);
      }
    });
    if (drop > 0) card.style.top = 'calc(100% + 8px + ' + Math.ceil(drop) + 'px)';
  }
  function petHide() {
    petCardClose(); setPetPrefs({ show: false });
    toast('Pet hidden. Turn it back on in Settings, Pet.');
  }
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('click', function (e) {
      var box = $('today-pet');
      if (box && box.querySelector('.pet-card') && !box.contains(e.target)) petCardClose();
    }, true);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape') petCardClose(); });
  }
  function petCardClose() {
    var box = $('today-pet'), card = box && box.querySelector('.pet-card');
    if (card) card.remove();
    var btn = box && box.querySelector('.pet-btn'); if (btn) btn.removeAttribute('aria-expanded');
  }
  var PET_CHANGE = '<button type="button" class="pet-change" data-goto="settings/pet">Change pet</button>';
  // A still pet (a gallery pick, Cloud Puff, or a single image on the Mac): one picture for every state.
  function renderPetStill(box, m, sessions) {
    var c = petPose(sessions, petQuestions()), label = petCaption(c);
    petStop(); PET.pose = 'still:' + m.still;
    var img = box.querySelector('.pet-still');
    if (!img || img.getAttribute('src') !== m.still) {
      box.innerHTML = '<button type="button" class="pet-btn" data-today="pet"><img class="pet-still" alt="" src="' + esc(m.still) + '"><span class="pet-caption"></span></button>' + PET_CHANGE;
      img = box.querySelector('.pet-still');
      img.addEventListener('error', function () { box.classList.add('hidden'); });
      img.addEventListener('load', function () { img.classList.toggle('pixel', img.naturalHeight > 0 && img.naturalHeight < 140); });
    }
    box.querySelector('.pet-caption').textContent = label;
    petButtonState(box, c, label);
    box.classList.remove('hidden');
  }
  function renderPet(sessions) {
    var box = $('today-pet');
    if (!box) return;
    placePet();
    var prefs = petPrefs();
    if (!prefs.show) { box.classList.add('hidden'); box.innerHTML = ''; petStop(); PET.pose = null; return; }
    // The session list could not be read: the pet would say "Nothing running" about sessions nobody saw. Hide it.
    if (state.sessionsUnread) { box.classList.add('hidden'); petStop(); PET.pose = null; return; }
    var fresh = PET.manifest && PET.manifest.pet === prefs.pet && Date.now() - PET.fetchedAt < 10 * 60000;
    (fresh ? Promise.resolve(PET.manifest) : api('/api/web-pet?pet=' + encodeURIComponent(prefs.pet)).then(function (m) { PET.manifest = m; PET.fetchedAt = Date.now(); return m; }))
      .catch(function () { return PET.manifest && PET.manifest.pet === prefs.pet ? PET.manifest : null; })
      .then(function (m) {
        // A slow answer for a pet that is no longer chosen (or a pet now switched off) paints nothing.
        var now = petPrefs();
        if (!now.show || now.pet !== prefs.pet) return;
        if (!m || !m.available) { box.classList.add('hidden'); petStop(); return; }
        if (m.kind === 'still') { renderPetStill(box, m, sessions); return; }
        var c = petPose(sessions, petQuestions());
        var pose = petPoseIn(m.poses, c.pose);
        var spec = m.poses[pose];
        var label = petCaption(c);
        box.classList.remove('hidden');
        var cap = box.querySelector('.pet-caption');
        if (cap) cap.textContent = label;
        petButtonState(box, c, label);
        var artKey = spec.opponents ? JSON.stringify(spec.opponents) : spec.chunks[0];
        if (PET.artKey === artKey && PET.pose === pose && PET.timer && !PET.loadingKey) return;
        if (PET.loadingKey === artKey && PET.loadingToken === PET.token) return;
        var token = ++PET.token;
        var still = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
        PET.loadingKey = artKey; PET.loadingToken = token;
        var loaded = petLoadImages(spec);
        if (spec.opponents && !still) {
          // Load the first strip once. If another cast fails to load, play the available strip.
          loaded = loaded.then(function () {
            return Promise.all(spec.opponents.slice(1).map(function (chunks) { return petLoadImages({ chunks: chunks }); }))
              .then(function () { return true; }, function () { return false; });
          });
        }
        loaded.then(function (rotate) {
          if (token !== PET.token) return;
          PET.loadingKey = null; PET.artKey = artKey;
          petStop();
          PET.pose = pose; PET.frame = 0;
          if (!box.querySelector('.pet-sprite')) {
            box.innerHTML = '<button type="button" class="pet-btn" data-today="pet"><span class="pet-sprite" aria-hidden="true"></span><span class="pet-caption"></span></button>' + PET_CHANGE;
          }
          box.querySelector('.pet-caption').textContent = label;
          petButtonState(box, c, label);
          var el = box.querySelector('.pet-sprite'), scale = PET_HEIGHT / spec.height;
          el.style.width = (Math.floor(spec.frameWidth * scale) - 2 * PET_INSET) + 'px';
          petPaint(el, spec, 0, scale);
          if (still || spec.frames < 2) return;
          if (rotate === true) { playPetOpponents(box, el, spec, scale, token); return; }
          var step = function () {
            // Runs only while Today is on screen: leaving the pane or hiding the page stops the loop.
            if (token !== PET.token || document.hidden || (state.pane !== 'today' && !petInBar())) { PET.timer = null; return; }
            PET.frame = (PET.frame + 1) % spec.frames;
            petPaint(el, spec, PET.frame, scale);
            // 7.0.33 A13: the card's copy of the pet moves with it.
            var cardArt = box.querySelector('.pet-card .pet-sprite'); if (cardArt) petPaint(cardArt, spec, PET.frame, scale);
            PET.timer = setTimeout(step, Math.max(20, spec.interval * 1000));
          };
          PET.timer = setTimeout(step, Math.max(20, spec.interval * 1000));
        }, function () {
          if (token === PET.token) PET.loadingKey = null;
          if (token === PET.token && !box.querySelector('.pet-sprite')) box.classList.add('hidden');
        });
      });
  }

  // ── Today ───────────────────────────────────────────────
  // force (7.0.1, Today's Refresh): every source read again now, none from a cache. Resolves when the sessions, Work,
  // welcome and recording reads have painted.
  function loadToday(force) {
    var now = new Date();
    $('today-date').textContent = now.toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }) + ', ' + clock(now);
    var gen = ++TODAY.gen;
    // Voices and memories answer on their own time (the memories status runs a CLI on the Mac): Today paints what it
    // has and says it is still reading, then repaints as each one lands.
    var extras = [];
    // A status that answered without a whole Needs you number (memories.partial) is not re-read at once: it waits the
    // same minute as an answer, so a part that stays unreadable does not start the Mac's CLI on every paint.
    if (force === true || Date.now() - TODAY.extraAt > 60000 || TODAY.voices.state === 'failed' || (TODAY.memories.state === 'failed' && !TODAY.memories.partial)) {
      TODAY.extraAt = Date.now();
      TODAY.voices = { state: 'pending', groups: [] }; TODAY.memories = { state: 'pending', n: 0 };
      extras.push(api('/api/voice/held-groups').then(function (d) {
        TODAY.voices = { state: 'answered', groups: (d && Array.isArray(d.groups)) ? d.groups : [] };
      }, function () { TODAY.voices = { state: 'failed', groups: [] }; }).then(function () { paintNeeds(); }));
      extras.push(api('/api/web-bridge/memories', { method: 'POST', body: { id: 'today-status', op: 'status', args: {} } }).then(function (d) {
        // Memories C (the build after 7.0.43): with needsYou, Today shows its one total and its parts, the number the rail
        // and the Memories page show. A null total (a part could not be read) shows no number: Today says it could not
        // read Memories, never a count guessed from the older field. A server without needsYou keeps learningToReview.
        var dd = d && d.details ? d.details : null;
        var ny = dd && dd.needsYou && typeof dd.needsYou === 'object' && !Array.isArray(dd.needsYou) ? dd.needsYou : null;
        if (ny) {
          var whole = function (x) { return typeof x === 'number' && x >= 0 && Math.floor(x) === x; };
          TODAY.memories = whole(ny.total) ? { state: 'answered', n: ny.total, ny: ny } : { state: 'failed', n: 0, partial: true };
          return;
        }
        var n = d && d.details ? d.details.learningToReview : null;
        TODAY.memories = typeof n === 'number' ? { state: 'answered', n: Math.max(0, n) } : { state: 'failed', n: 0 };
      }, function () { TODAY.memories = { state: 'failed', n: 0 }; }).then(function () { paintNeeds(); }));
    }
    var main = Promise.all([
      sessionList(force === true ? 0 : 15000).catch(function () { return null; }),
      api('/api/work-board/your-move').catch(function () { return null; }),
      api('/api/welcome-context').catch(function () { return null; }),
      api('/api/meetings/live-chunks').catch(function () { return null; }),
      loadRunJobs()
    ]).then(function (res) {
      if (gen !== TODAY.gen) return;
      var sessions = (res[0] && res[0].sessions) || [];
      state.sessions = sessions;
      var needs = (res[1] && res[1].items) || [];
      var welcome = res[2] || {};
      var live = (res[3] && res[3].sessions) || [];
      var working = sessions.filter(function (s) { return s.running_active; });
      var open = sessions.filter(function (s) { return s.running && !s.running_active; });
      var recent = live.filter(function (s) { return Date.now() - (s.mtimeMs || 0) < LIVE_FRESH_MS; });
      var offline = !res[0] && !res[1];
      // 7.0.5: the sessions or Today read recovered from a failed one, so the next summary ask says "reconnect" (the
      // server lets that one start skip its 10-minute spacing, at most once per 10 minutes).
      if ((TODAY.sessionsState === 'failed' || TODAY.offline === true) && res[0] && !offline) BRIEF.reconnect = true;
      TODAY.needs = needs; TODAY.working = working; TODAY.open = open; TODAY.welcome = welcome; TODAY.offline = offline; TODAY.at = Date.now();
      // your-move answers {available:false} when the board cannot be read: that is a failed read, not "nothing".
      TODAY.sessionsState = res[0] ? 'answered' : 'failed';
      state.sessionsUnread = !res[0];   // the pet reads this (renderPet)
      TODAY.workState = res[1] && res[1].available !== false ? 'answered' : 'failed';
      TODAY.recording = false;

      renderRunning(working, open);
      runJobsSchedule();
      if (!offline) renderPet(sessions);
      paintNeeds();
      renderWeather(welcome);
      renderNext(welcome);
      // PH plan P1: the rest of today under Next up. Kept out of renderNext so that stays a pure render.
      var nx = welcome && welcome.nextEvent;
      loadCalendarLater(nx, nx && toDate(nx.time));
      loadTodayIntake();
      setBadge('sessions', working.length > 0);
      return liveSession(recent).then(function (rec) {
        if (gen !== TODAY.gen) return;
        renderRecording(rec);
        setBadge('meetings', !!rec);
        if (rec) { TODAY.recording = true; paintNeeds(); }
      });
    });
    // A forced read waits for the voices and memories too, so the summary it asks for sees every source.
    return force === true ? Promise.all([main].concat(extras)) : main;
  }
  // A capture counts as live only while it is still being written: an abandoned
  // active-sessions file must never read as "Recording now".
  var LIVE_FRESH_MS = 5 * 60000;
  var SOURCES = { mac: 'Mac recording', phone: 'iPhone recording', meeting: 'Glasses recording' };
  function liveSession(list) {
    if (!list || !list.length) return Promise.resolve(null);
    var top = list[0];
    return api('/api/meetings/live-chunks?sessionId=' + encodeURIComponent(top.sessionId) + '&since=1000000').then(function (r) {
      var read = r && r.read;
      if (!read || read.ended || Date.now() - Number(read.lastActivityAt || 0) > LIVE_FRESH_MS) return null;
      var prefix = String(top.sessionId).split('_')[0];
      return { sessionId: top.sessionId, source: SOURCES[prefix] || 'Recording', startTime: read.startTime, lines: (read.maxIndex || 0) + 1 };
    }).catch(function () { return null; });
  }
  function renderRecording(rec) {
    var box = $('today-rec');
    if (!rec) { box.innerHTML = ''; return; }
    box.innerHTML = '<button type="button" class="rec-banner" data-goto="meetings"><span class="rec-dot"></span>' +
      '<span class="rec-copy"><strong>Recording now</strong><span>' + esc(rec.source + (rec.startTime ? ', ' + span(rec.startTime) + ' so far' : '') + (rec.source === SOURCES.mac ? '. Stop it in COS Control on your Mac.' : '')) + '</span></span>' +
      '<span class="btn small">Live view</span></button>';
  }
  // ── The Today summary (6.99.26 candidate) ───────────────
  // "The orchestrator's eyes" (Miles, 11/07): two or three sentences on what the sessions add up to, written by Sonnet on
  // the server (lib/today-brief.ts). Today sends what it already read: session titles, states, how long, each session's
  // latest line and what needs you. The server decides whether a new one is written (off unless switched on, only when
  // the inputs changed, 10 minutes apart, the Summaries per day cap, a breaker). Today never waits for it: the counts line paints at once
  // and the summary replaces it when one arrives. T1 spec (lead 23:04, same rule as Control 0.5.388): today's summary
  // stays through a pending or failed session read (its age line already says what could not be read), the block keeps
  // its tallest height so nothing under it moves while Miles reads, and unchanged text is never written again.
  var BRIEF = { view: null, inflight: false, sentKey: '', sentAt: 0, reconnect: false, heldPx: 0, heldDay: '', heldWidth: -1, shownKind: '', shownText: '', shownEl: null };
  // 6.99.26 QA: the same rows are asked about again only after five minutes (a Today that sits open still learns what
  // the server reads itself: sub-agents and Work cards); changed rows are asked about at once, one ask at a time.
  var BRIEF_RESEND_MS = 5 * 60000, BRIEF_OFF_RECHECK_MS = 5 * 60000, BRIEF_TICK_MS = 60000, BRIEF_LIVE_GAP_MS = 60000;
  function briefMinutes(v) { var d = toDate(v); return d ? Math.max(0, Math.round((Date.now() - d.getTime()) / 60000)) : 0; }
  function briefInputs(m) {
    var sessions = [];
    (state.sessions || []).forEach(function (s) {
      if (sxKeepWarm(s)) return;
      var kind = sxState(s) === 'waiting' ? 'waiting' : s.running_active ? 'working' : s.running ? 'open' : '';
      if (!kind) return;   // only what Today counts: waiting, working and open
      var k = splitSessionId(s.provider, s.session_id || s.id);
      sessions.push({ title: sessionTitle(s), provider: k.provider, state: kind,
        minutes: briefMinutes(kind === 'open' ? (s.last_activity_at || s.state_since) : (s.state_since || s.last_activity_at)),
        line: String(s.discussion_summary || '').slice(0, 400), waiting: kind === 'waiting' ? askedWhy(s) : '',
        // Only so the server can read this session's sub-agents (names, tasks, status); it never reaches the model.
        key: k.provider + '|' + k.id,
        agents: s.subagent_activity ? { active: s.subagent_activity.active, completed: s.subagent_activity.completed, total: s.subagent_activity.total } : undefined });
    });
    var needs = m.rows.filter(function (r) { return r.kind !== 'session'; }).slice(0, 12).map(function (r) {
      if (r.kind === 'work') return { title: r.item.sessionTitle || r.item.title || 'Handoff', why: needWhy(r.item) };
      return { title: r.title, why: r.why || '' };
    });
    // Today folds all but waiting sessions under "can wait until tomorrow" in quiet hours; the summary says the same.
    var later = m.later.filter(function (r) { return r.kind !== 'session'; }).length;
    return { sessions: sessions.slice(0, 40), needs: needs, later: Math.min(later, needs.length), sessionsRead: TODAY.sessionsState === 'answered', needsComplete: !!m.settled,
      unread: m.failed.slice(), recording: !!TODAY.recording };
  }
  // Asked once every source answered or failed: at once when what Today read changed, else at most every five minutes
  // (the server gates the spend; this only saves requests). When the switch is off, every five minutes.
  function requestBrief(m) {
    if (BRIEF.inflight || state.pane !== 'today') return;   // renderStory already answered an offline Today
    if (Object.keys(m.states).some(function (k) { return m.states[k] === 'pending'; })) return;
    var body = briefInputs(m);
    var key = JSON.stringify([body.sessions.map(function (s) { return [s.title, s.state, s.line, s.waiting, s.agents]; }), body.needs, body.later, body.sessionsRead, body.needsComplete, body.unread, body.recording]);
    var since = Date.now() - BRIEF.sentAt;
    // 7.0.5: right after a read recovered, ask at once (the server still holds its own gates).
    var reconnect = BRIEF.reconnect && !(BRIEF.view && BRIEF.view.state === 'off');
    if (!reconnect) {
      if (BRIEF.view && BRIEF.view.state === 'off' ? since < BRIEF_OFF_RECHECK_MS : key === BRIEF.sentKey && since < BRIEF_RESEND_MS) return;
      // 7.0.1: with the live stream Today repaints on every session move, so a changed Today asks at most once a minute
      // (Refresh asks at once). Without it, 7.0.0's rule above is the only one.
      if (typeof liveOn === 'function' && liveOn() && since < BRIEF_LIVE_GAP_MS) return;
    }
    BRIEF.reconnect = false;
    if (reconnect) body.reason = 'reconnect';
    BRIEF.inflight = true; BRIEF.sentKey = key; BRIEF.sentAt = Date.now();
    var ask = function (b) { return api('/api/today/brief', { method: 'POST', body: b, timeoutMs: 45000 }); };
    ask(body).catch(function (err) {
      // A server before 7.0.5 refuses the unknown `reason` (400 invalid_today_brief): ask it the ordinary way.
      if (!(reconnect && err && err.status === 400 && err.code === 'invalid_today_brief')) throw err;
      var again = {};
      Object.keys(body).forEach(function (k) { if (k !== 'reason') again[k] = body[k]; });
      return ask(again);
    }).then(function (v) {
      BRIEF.view = v && typeof v === 'object' ? v : null;
    }, function () { /* keep what was shown: the counts line or the last summary */ }).then(function () {
      BRIEF.inflight = false;
      if (TODAY.model && state.pane === 'today') renderStory(TODAY.model);
    });
  }
  /** The summary to show, or null: only with text, fresh or stale, and written today. T1 spec 0: a session read that is
   *  pending or failed no longer swaps it for the counts line (an offline Today still hides it, in renderStory). */
  function briefShown() {
    var v = BRIEF.view;
    if (!v || !v.text || (v.state !== 'fresh' && v.state !== 'stale')) return null;
    var at = toDate(v.at);
    if (!at || at.toDateString() !== new Date().toDateString()) return null;
    return v;
  }
  // Forget the summary (Settings turned it on or off): the next Today paint asks at once, and the block may shrink.
  function resetBrief() { BRIEF.view = null; BRIEF.sentKey = ''; BRIEF.sentAt = 0; BRIEF.heldPx = 0; }
  // T1 spec 1 and 2: #today-story keeps the tallest height it has had, so a shorter rewrite, or the fall back to the
  // counts line, never pulls the page up under Miles. It may shrink on a new local day, when its width changes (resize,
  // Duo fold or unfold, rotation reflow the text anyway), after Refresh lands and after resetBrief; never on a rewrite.
  function storyHold(el) {
    if (!el || !el.style || typeof el.getBoundingClientRect !== 'function') return;
    var day = new Date().toDateString(), w = el.clientWidth || 0;
    if (BRIEF.heldDay !== day || Math.abs(w - BRIEF.heldWidth) >= 1) { BRIEF.heldPx = 0; BRIEF.heldDay = day; BRIEF.heldWidth = w; }
    el.style.minHeight = '';
    var h = Math.ceil(el.getBoundingClientRect().height || 0);
    if (h > BRIEF.heldPx) BRIEF.heldPx = h;
    el.style.minHeight = BRIEF.heldPx ? BRIEF.heldPx + 'px' : '';
  }
  // Keep the same plain text for Ask and for older cached briefs. Only the visual
  // reading order changes. Quoted titles, version numbers and clock times stay intact.
  function briefSentences(text) {
    var sentences = typeof Intl.Segmenter === 'function'
      ? Array.from(new Intl.Segmenter('en', { granularity: 'sentence' }).segment(text), function (s) { return s.segment; })
      : text.match(/[\s\S]+?(?:[.!?]+[”’"')]*(?=\s|$)|$)/g) || [text];
    var parts = [];
    sentences.forEach(function (part) {
      part = part.trim();
      if (!part) return;
      var last = parts[parts.length - 1] || '';
      if (/\b(?:Mr|Mrs|Ms|Dr|Prof|St|vs|e\.g|i\.e)\.$/i.test(last) ||
          (/(?:^|\s)(?:[A-Z]\.)+$/.test(last) && !/\b[AP]\.M\.$/.test(last)) ||
          (/\b[ap]\.m\.$/i.test(last) && /^[a-z]/.test(part))) {
        parts[parts.length - 1] += ' ' + part;
      } else parts.push(part);
    });
    return parts;
  }
  function storyMarkup(parts, when) {
    function emphasis(line) {
      // Emphasise a time, deadline or counted item in place, escaping every text fragment.
      var facts = /\b(?:\d{1,2}:\d{2}(?:\s?[ap]\.?m)?|(?:Mon|Tues|Wednes|Thurs|Fri|Satur|Sun)day|tomorrow|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}\b|(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten)\s+(?:sessions?|agents?|replies|items?|hours?|minutes?|days?|things?|tests?|meetings?|cards?)\b|\d+(?:\.\d+)?%)/gi;
      var out = '', end = 0;
      line.replace(facts, function (match, at) {
        out += esc(line.slice(end, at)) + '<strong>' + esc(match) + '</strong>';
        end = at + match.length;
        return match;
      });
      return out + esc(line.slice(end));
    }
    var lead = '<p class="story-lead">' + emphasis(parts[0] || '') + '</p>';
    var list = parts.length > 1 ? '<ul class="story-points">' + parts.slice(1).map(function (part) {
      return '<li>' + emphasis(part) + '</li>';
    }).join('') + '</ul>' : '';
    return lead + list + (when ? '<span class="story-when">' + esc(when) + '</span>' : '');
  }
  // T1 spec 3: Today repaints on every session move; the same words are not written again (no reflow, no aria-live
  // re-announcement). Only the age line under a summary moves on.
  function storyWrite(el, kind, text, when) {
    var contentKey = kind === 'counts' ? JSON.stringify(text) : text;
    if (BRIEF.shownEl !== el || BRIEF.shownKind !== kind || BRIEF.shownText !== contentKey) {
      if (kind === 'brief') el.innerHTML = storyMarkup(briefSentences(text), when);
      else if (kind === 'counts') el.innerHTML = storyMarkup(text);
      else el.textContent = text;
      BRIEF.shownEl = el; BRIEF.shownKind = kind; BRIEF.shownText = contentKey;
    } else if (kind === 'brief') {
      var w = typeof document !== 'undefined' && document.querySelector ? document.querySelector('#today-story .story-when') : null;
      if (w) { if (w.textContent !== when) w.textContent = when; }
      else el.innerHTML = storyMarkup(briefSentences(text), when);
    }
    var action = $('today-brief-action');
    if (action) {
      var active = TODAY.working || [];
      // A review link must come from the actual session. A list summary can end halfway through a URL.
      var line = active.length === 1 ? String(active[0].discussion_summary || '') : '';
      var preview = /https?:\/\//i.test(line) && answerCitations(line, line.endsWith('…')).links.find(function (link) {
        return /\.html?$/i.test(new URL(link.href).pathname);
      });
      var show = kind === 'brief' && TODAY.sessionsState === 'answered' && active.length > 0;
      action.hidden = !show;
      if (show) {
        var key = active.length === 1 && splitSessionId(active[0].provider, active[0].session_id || active[0].id);
        action.href = preview ? preview.href : key && key.id ? '#/sessions/' + encodeURIComponent(key.provider) + '/' + encodeURIComponent(key.id) : '#/sessions';
        action.target = preview ? '_blank' : '_self';
        action.rel = preview ? 'noopener noreferrer' : '';
        action.textContent = preview ? 'Open HTML preview' : key && key.id ? 'Open ' + sessionTitle(active[0]) : 'View active sessions';
      }
    }
    storyHold(el);
  }
  // Every minute while Today is on screen: "Updated N min ago" moves on, and an unchanged Today asks again once its
  // five minutes are up (requestBrief's own throttle). Hidden or another pane: nothing.
  setInterval(function () {
    if (document.hidden || state.pane !== 'today' || !TODAY.model || TODAY.offline) return;
    requestBrief(TODAY.model);
    var v = briefShown(), when = document.querySelector('#today-story .story-when');
    if (v && when) when.textContent = briefWhen(v, TODAY.model);
  }, BRIEF_TICK_MS);
  function briefWhen(v, m) {
    var mins = briefMinutes(v.at);
    var out = 'Brief updated ' + (mins < 1 ? 'just now' : span(v.at) + ' ago');
    // Stale says so once it is five minutes old: a summary from a minute ago over one new reply is still the picture.
    if (v.state === 'stale' && mins >= 5) out += '. Things have moved since';
    if (m.failed.length) out += '. Couldn’t read ' + listWords(m.failed) + ', so this may not be everything';
    return out + '.';
  }

  // The headline: COS Control's brief (Models.swift TodayHome.brief) over the same rows Needs you lists.
  function renderStory(m) {
    var el = $('today-story');
    el.className = 'story';
    // Today round 2: "Ask about this" shows under a model summary only (paintTodayAsk, below the Today block). The test
    // harnesses that run this block alone do not have it, so it is looked up, never assumed.
    var askBox = typeof paintTodayAsk === 'function' ? paintTodayAsk : function () {};
    // The harnesses that run this block alone have no storyWrite either: a plain write there.
    var write = typeof storyWrite === 'function' ? storyWrite : function (e, kind, text, when) {
      if (kind === 'brief') e.innerHTML = esc(text) + '<span class="story-when">' + esc(when) + '</span>'; else e.textContent = kind === 'counts' ? text.join(' ') : text;
    };
    // 7.0.33 A6 (Anand round 2, slide 20): what the sentence says, Needs you and Running do not say again. TODAY.storySaid
    // is the list of failures this sentence named ('offline' when it says the Mac is not answering); renderNeeds reads it.
    var said = function (v, brief) { var was = JSON.stringify([TODAY.storySaid, TODAY.storyBrief]); TODAY.storySaid = v; TODAY.storyBrief = !!brief; if (was !== JSON.stringify([v, !!brief]) && typeof renderNeeds === 'function' && $('needs-list')) renderNeeds(m); };
    if (TODAY.offline) { askBox(null); write(el, 'offline', 'COS on ' + state.serverName + ' is not answering right now. Today fills in when it does.'); said('offline'); return; }
    // The model's summary when there is one (it never blocks: the counts line below shows until it lands). The test
    // harnesses that run this block alone have no requestBrief, so it is looked up, never assumed.
    askBox(null);
    if (typeof requestBrief === 'function') {
      requestBrief(m);
      var brief = briefShown();
      askBox(brief);
      if (brief) { write(el, 'brief', brief.text, briefWhen(brief, m)); said([], true); return; }
    }
    var first = '';
    if (m.sessionsWaiting > 0) first = countWord(m.sessionsWaiting) + ' ' + plural(m.sessionsWaiting, 'session is', 'sessions are') + ' waiting on you';
    else if (m.now.length > 0) first = countWord(m.now.length) + ' ' + plural(m.now.length, 'thing needs', 'things need') + ' you' + (m.settled ? '' : ' so far');
    else if (m.later.length > 0) first = countWord(m.later.length) + ' ' + plural(m.later.length, 'thing', 'things') + ' can wait until tomorrow' + (m.settled ? '' : ' so far');
    else if (m.settled) first = 'Nothing is waiting on you';
    var facts = first ? [first + '.'] : [];
    var next = TODAY.welcome && TODAY.welcome.nextEvent, nd = next && toDate(next.time);
    if (nd && next.title && (nd.getTime() - Date.now()) < 18 * 3600000 && nd.getTime() > Date.now() - 600000) {
      var dw = dayWord(nd), words = next.title + ' is at ' + clock(nd) + (dw === 'today' ? '' : ' ' + dw);
      facts.push(words + '.');
    }
    var working = TODAY.working.length, open = TODAY.open.length, second;
    var unread = TODAY.sessionsState === 'failed';
    // The sessions sentence speaks only about a list that was read (W3-r2: "No agents are running" while two worked).
    if (unread) second = 'Couldn\u2019t read your sessions';
    else if (working > 0) second = countWord(working) + ' ' + plural(working, 'agent is', 'agents are') + ' working' + (open > 0 ? ', with ' + countWord(open, true) + ' more ' + plural(open, 'session', 'sessions') + ' open' : '');
    else if (open > 0) second = countWord(open) + ' ' + plural(open, 'session is', 'sessions are') + ' open and quiet';
    else second = 'No agents are running';
    // When most sources failed, report that once instead of presenting incomplete session counts.
    if (m.failed.length > 2) {
      facts.push('Your Mac is not answering, so this may not be everything.');
      said(m.failed.slice()); write(el, 'counts', facts); return;
    }
    facts.push(second + '.');
    if (TODAY.recording) facts.push('COS is recording a meeting.');
    var others = m.failed.filter(function (n) { return n !== 'sessions'; }), named = unread ? ['sessions'] : [];
    if (!m.settled && !m.now.length && !m.later.length) {
      var missing = unread ? others : m.failed;
      named = named.concat(missing);
      if (missing.length) facts.push('Couldn’t read ' + listWords(missing) + ', so this may not be everything.');
      else facts.push(unread ? 'This may not be everything that needs you.' : 'Still reading what needs you.');
    } else if (unread) facts.push('This may not be everything that needs you.');
    said(named);
    write(el, 'counts', facts);
  }
  function listWords(names) { return names.length < 2 ? names.join('') : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1]; }
  // The shared row status uses existing observations. Tool labels are deliberately
  // fixed words: a tool name, command, argument, path or reply never becomes status copy.
  function sessionStatusLine(s, st) {
    if (st === 'waiting') {
      var kind = s._statusWaitChanged ? '' : s.waiting_kind;
      if (kind === 'plan') return 'Waiting for plan approval';
      if (kind === 'permission') return 'Waiting for permission';
      if (kind === 'mcp_input') return 'Waiting for input';
      return 'Waiting for your reply';
    }
    if (st === 'error') return 'Failed';
    if (s.running_active === true) {
      var started = s._liveTurnAt || Date.parse(s.state_since);
      var current = function (at) { return Number.isFinite(at) && (!Number.isFinite(started) || at >= started); };
      var compaction = s.compaction;
      if (compaction && compaction.state === 'compacting' && current(compaction.started_at)) return 'Compacting context';
      var agents = s.subagent_activity;
      if (agents && Number.isInteger(agents.active) && agents.active > 0 && current(agents.checked_at)) {
        return agents.active === 1 ? '1 sub-agent working' : agents.active + ' sub-agents working';
      }
      var activityAt = Date.parse(Object.prototype.hasOwnProperty.call(s, '_statusListActivityAt') ? s._statusListActivityAt : s.last_activity_at);
      if (Number.isFinite(activityAt) && current(activityAt)) {
        switch (s.last_tool) {
          case 'Bash': case 'exec_command': case 'local_shell': case 'shell_command': case 'terminal.exec':
            return 'Requested a command';
          case 'Read': case 'read_file':
            return 'Requested a file read';
          case 'Edit': case 'Write': case 'MultiEdit': case 'apply_patch': case 'write_file':
            return 'Requested a file change';
          case 'Grep': case 'Glob': case 'LS': case 'rg':
            return 'Requested a file search';
          case 'WebSearch': case 'web_search_call':
            return 'Requested a web search';
        }
      }
      return 'Working';
    }
    if (s.last_turn_ended === true) return 'Last turn ended';
    if (s.agent_state === 'ended' && (s.state_source === 'hook' || s.state_source === 'registry')) return 'Session closed';
    return '';
  }
  function runRow(s, activeNow) {
    var key = splitSessionId(s.provider, s.session_id);
    var mkSt = typeof mkRow === 'function' || typeof rgSlot === 'function' ? (sxState(s) === 'waiting' ? 'wait' : activeNow ? 'work' : '') : '';
    // 7.0.1: with the live stream, a working row's clock ticks every second from the turn's start (liveTickOnce).
    // Without it (an older server, the switch off), the minute line 7.0.0 showed.
    var since = activeNow && typeof liveOn === 'function' && liveOn() ? liveSince(s) : null;
    var status = typeof sessionStatusLine === 'function' ? sessionStatusLine(s, s.agent_state === 'waiting' ? 'waiting' : s.agent_state === 'failed' ? 'error' : '') : '';
    var meta = activeNow
      ? 'Working for ' + (since != null ? '\u0000' : span(s.state_since || s.last_activity_at))
      : status || 'Open, quiet for ' + span(s.last_activity_at || s.state_since);
    if (activeNow && status && status !== 'Working') meta += ' · ' + status;
    if (s.project && s.project !== usualProject()) meta += ', in ' + String(s.project).replace(/^-Users-[^-]+-/, '');
    var metaHtml = since != null
      ? esc(meta).replace('\u0000', '<span class="run-clock" data-live-since="' + esc(String(since)) + '">' + esc(liveClock(liveElapsed(s))) + '</span>')
      : esc(meta);
    // A tap opens the peek on Today (panes/today-actions.js); it falls back to the reader if the peek cannot load.
    return '<button type="button" class="run-row" data-today="run" data-key="' + esc(key.provider) + '|' + esc(key.id) + '">' +
      '<span class="run-who">' + badge(key.provider) + (typeof rgSlot === 'function' ? rgSlot(mkSt, key.provider + '|' + key.id) : '') + (typeof mkRow === 'function' ? mkRow(mkSt) : '') + '</span>' +
      '<span class="run-title">' + esc(sessionTitle(s)) + '</span>' +
      '<span class="run-meta">' + metaHtml + '</span></button>';
  }
  function renderRunning(working, open) {
    // W1: COS's own jobs (questions it is answering, routines, Work runs) count as running too, as on the Mac.
    var jobs = typeof runJobsHtml === 'function' ? runJobsHtml() : { html: '', n: 0 };
    $('run-count').textContent = working.length + jobs.n ? String(working.length + jobs.n) : '';
    var list = $('run-list');
    // Never "Nothing running" about a list that was not read.
    // 7.0.33 A6: when nothing runs, the sentence ("No agents are running", or that sessions could not be read) is all
    // Today says about it; the panel shows again the moment a session or a COS job runs.
    var panel = list.closest ? list.closest('.run-panel') : null;
    if (panel && panel.classList) panel.classList.toggle('hidden', !jobs.n && (TODAY.sessionsState === 'failed' || (TODAY.sessionsState === 'answered' && !working.length && !open.length)));
    if (TODAY.sessionsState === 'failed') { list.innerHTML = jobs.html + '<button type="button" class="run-more run-failed" data-today-needs="retry">Couldn\u2019t read sessions. Try again</button>'; if (typeof rgRender === 'function') rgRender(list, []); if (typeof mkSoon === 'function') mkSoon(); return; }
    var shown = working.slice(0, 3);
    var html = jobs.html + shown.map(function (s) { return runRow(s, true); }).join('');
    if (!shown.length) {
      html = jobs.html + open.slice(0, 2).map(function (s) { return runRow(s, false); }).join('');
      if (!html) html = '<div class="run-empty">Nothing running. Start a session on your Mac and it shows here.</div>';
    }
    var more = (working.length - shown.length) + (shown.length ? open.length : Math.max(0, open.length - 2));
    if (more > 0) html += '<button type="button" class="run-more" data-goto="sessions">' + countWord(more) + ' more open. All sessions</button>';
    list.innerHTML = html;
    if (typeof rgRender === 'function') rgRender(list, shown.length ? shown.map(function (s) { return rgRow(s, true); }) : open.slice(0, 2).map(function (s) { return rgRow(s, false); }));
    if (typeof mkSoon === 'function') mkSoon();
    if (typeof liveTickStart === 'function' && list.querySelector && list.querySelector('[data-live-since]')) liveTickStart();
  }
  // ── Running beyond sessions (W1, 7.0.x): audit 02 F10, Q1 M6. The same job rows COS Control 0.5.386 draws
  // (Models.swift TodayHome running rows, b02d1ad 14185-14207), from the same server list, GET /api/query-jobs/active
  // (titles only, never a prompt or an answer):
  //   person   "A question to COS" row, "COS is answering, N min", Open in Messages
  //   routine  "Routine" row, "running since 7:30 PM", Open in Messages
  //   task     "A captured task" row, "a captured task, on the server, N min", In Sessions
  //   other    never a row: it is a Control Work session or a meeting review, already shown as the row it is
  // No Stop on any of them, as on the Mac: Control's only Stop is on a Work run it started itself, which lives in the Mac's
  // own handoff store and is not visible to this page.
  var RUN_JOB_ROW = {
    person: { word: 'Question', title: 'A question to COS', open: 'messages', label: 'Open in Messages' },
    routine: { word: 'Routine', title: 'Routine', open: 'messages', label: 'Open in Messages' },
    task: { word: 'Work', title: 'A captured task', open: 'sessions', label: 'In Sessions' },
  };
  var RUN_JOBS = { items: null, timer: null };
  var RUN_JOBS_POLL_MS = 15000;
  function runJobValid(j) { return j && typeof j.jobId === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(j.jobId) && RUN_JOB_ROW[j.origin]; }
  function loadRunJobs() {
    return api('/api/query-jobs/active').then(function (d) {
      // An older server answers 400 or no protocol: no jobs row, never an error line (Control keys off the field, not the status).
      RUN_JOBS.items = d && d.protocolVersion === 1 && d.enabled !== false && Array.isArray(d.items) ? d.items.filter(runJobValid).slice(0, 8) : [];
    }, function () { RUN_JOBS.items = null; });
  }
  function runJobsSchedule() {
    if (RUN_JOBS.timer) { clearTimeout(RUN_JOBS.timer); RUN_JOBS.timer = null; }
    if (!RUN_JOBS.items || !RUN_JOBS.items.length) return;
    RUN_JOBS.timer = setTimeout(function () {
      RUN_JOBS.timer = null;
      // Only while Today is in front: a hidden page reads nothing (it reads again when Today comes back).
      if (state.pane !== 'today' || document.hidden) return;
      loadRunJobs().then(function () { renderRunning(TODAY.working || [], TODAY.open || []); runJobsSchedule(); });
    }, RUN_JOBS_POLL_MS);
  }
  function runJobMinutes(j) { return Math.max(0, Math.round((Number(j.elapsedMs) || 0) / 60000)); }
  function runJobRow(j) {
    var kind = RUN_JOB_ROW[j.origin], mins = runJobMinutes(j);
    var started = new Date(Date.now() - (Number(j.elapsedMs) || 0));
    var meta = j.origin === 'routine' ? 'running since ' + clock(started)
      : j.origin === 'person' ? 'COS is answering, ' + mins + ' min'
      : 'a captured task, on the server, ' + mins + ' min';
    return '<div class="run-row run-job"><span class="run-who"><span class="badge work">' + esc(kind.word) + '</span></span>' +
      '<span class="run-title">' + esc(plain(j.title || '').trim() || kind.title) + '</span>' +
      '<span class="run-meta">' + esc(meta) + '</span>' +
      '<span class="row-actions"><button type="button" class="link-btn" data-goto="' + kind.open + '">' + esc(kind.label) + '</button></span></div>';
  }
  function runJobsHtml() {
    var items = RUN_JOBS.items || [];
    return { html: items.map(runJobRow).join(''), n: items.length };
  }
  // ── end running beyond sessions

  // ── live state on screen (7.0.1): Today's counts and rows, the pet, the Sessions rows, the header line ──
  // The live model (above) calls this, batched, after a frame or a list read moved something.
  function liveRepaint(rows, structural) {
    if (typeof mkSoon === 'function') mkSoon();
    if (!liveSignedIn()) return;
    if (state.pane === 'today' && TODAY.at && !TODAY.offline && TODAY.sessionsState === 'answered') {
      var sessions = state.sessions || [];
      TODAY.working = sessions.filter(function (s) { return s.running_active; });
      TODAY.open = sessions.filter(function (s) { return s.running && !s.running_active; });
      renderRunning(TODAY.working, TODAY.open);
      renderPet(sessions);
      paintNeeds();
      setBadge('sessions', TODAY.working.length > 0);
    }
    if (state.pane === 'sessions' && SX.rows && SX.view === 'sessions') liveSessionRows(rows, structural);
    liveNoteTick();
  }
  // 7.0.111 (Codex 7.0.110 #6): the Working dots breathe in step (one 2 s cycle on the wall clock). The phase is set on
  // each dot after it is drawn, never written into the row's HTML: that HTML is what a live update compares, so a time in
  // it made every update look like a change and replaced an unchanged row (and the button under his finger). A dot that
  // already has its phase keeps it; its animation simply runs on.
  var SX_ST_CYCLE_MS = 2000;
  function sxStPhase(root) {
    var dots = root && root.querySelectorAll ? root.querySelectorAll('.sx-st.run') : [];
    for (var i = 0; i < dots.length; i++) if (dots[i].style && !dots[i].style.animationDelay) dots[i].style.animationDelay = '-' + (Date.now() % SX_ST_CYCLE_MS) + 'ms';
  }
  // Sessions: a row whose state moved is redrawn where it stands (the list never jumps under a finger); a session that
  // appeared or left redraws the list. A search on screen keeps its hits; only the hero's counts move.
  function liveSessionRows(rows, structural) {
    var list = $('sessions-list');
    if (!list) return;
    if (sxQueryActive()) { paintSessionsHero(); return; }
    if (structural) { renderSessionGroups(); return; }
    var amb = sxAmbiguous(sxVisible()), moved = false;
    (rows || []).forEach(function (s) {
      if (!s || sxKeepWarm(s)) return;
      // Checked before the row is looked for: a row in a folded group is not drawn, and its move still counts.
      var live = sxLiveRow(s, amb);
      if (live.moved) moved = true;
      var k = splitSessionId(s.provider, s.session_id || s.id), want = k.provider + '|' + k.id;
      var els = list.querySelectorAll('[data-session]');
      for (var i = 0; i < els.length; i++) {
        if (els[i].getAttribute('data-session') !== want) continue;
        var html = live.html;
        if (els[i].__liveHtml !== html) {
          var tmp = document.createElement('div'); tmp.innerHTML = html;
          var next = tmp.firstElementChild || tmp.firstChild;
          if (next) { next.__liveHtml = html; els[i].parentNode.replaceChild(next, els[i]); if (typeof sxStPhase === 'function') sxStPhase(next); }
        }
        break;
      }
    });
    if (moved) sxRegroupLater();
    paintSessionsHero();
  }
  // ── Today's header line and Refresh ──
  // Refresh (Miles 11/07: "a 'refresh' button to the home 'today' tab that allows the user to get the latest state and
  // to update the summary"): every Today source read again now, then a new summary asked for with force (the server
  // still holds its switch, its one-per-30-s refresh limit and its daily cap, and says which in `reason`).
  var TR = { busy: false, doneAt: 0, msg: '', retryAt: 0 };
  var TR_REASONS = {
    daily_cap: 'Daily summary limit reached',
    recording: 'No new summary while a meeting records',
    maintenance: 'No new summary while COS updates',
    paused: 'The summary is paused for now. Try again later',
    failed: 'The summary did not update',
    interval: 'The summary updated recently. Try again in a few minutes'
  };
  /** The words for a refresh answer, or '' when the summary updated (or is switched off). */
  function refreshWords(v) {
    if (!v || typeof v !== 'object') return '';
    if (typeof v.message === 'string' && v.message.trim()) return v.message.trim();
    if (v.state === 'off') return '';
    if (v.reason === 'refresh_throttled') return '';
    return v.state === 'fresh' && !v.reason ? '' : (TR_REASONS[v.reason] || '');
  }
  function todayRefresh() {
    if (TR.busy) return Promise.resolve(false);
    TR.busy = true; TR.msg = ''; TR.retryAt = 0;
    var btn = $('today-refresh'); if (btn) btn.disabled = true;
    liveNoteTick();
    var done = function (msg) {
      TR.busy = false; TR.doneAt = Date.now(); TR.msg = msg || '';
      var b = $('today-refresh'); if (b) b.disabled = false;
      liveNoteTick(); liveTickStart();
      return true;
    };
    return Promise.resolve(loadToday(true)).then(function () {
      if (typeof liveOn === 'function' && liveOn()) LIVE.freshAt = Date.now();
      if (!TODAY.model || TODAY.offline) return done('');
      // The summary switched off: the state only.
      if (BRIEF.view && (BRIEF.view.state === 'off' || BRIEF.view.enabled === false)) return done('');
      var body = briefInputs(TODAY.model);
      body.force = true;
      BRIEF.inflight = true;
      // A 7.0.0 server refuses the unknown `force` (400 invalid_today_brief): ask it the ordinary way instead.
      var ask = function (b) { return api('/api/today/brief', { method: 'POST', body: b, timeoutMs: 45000 }); };
      return ask(body).catch(function (err) {
        if (!(err && err.status === 400 && err.code === 'invalid_today_brief')) throw err;
        delete body.force;
        return ask(body);
      }).then(function (v) {
        BRIEF.inflight = false;
        if (v && typeof v === 'object') { BRIEF.view = v; BRIEF.sentAt = Date.now(); }
        if (v && v.reason === 'refresh_throttled') TR.retryAt = Date.now() + Math.max(1000, Number(v.retryAfterMs) || 30000);
        // T1 spec 2: Refresh re-fits the block to what it now holds.
        BRIEF.heldPx = 0;
        if (TODAY.model && state.pane === 'today') renderStory(TODAY.model);
        return done(refreshWords(v));
      }, function (err) {
        BRIEF.inflight = false;
        return done(err && err.code === 'unreachable' ? err.message : 'The summary did not update');
      });
    }, function () { return done('Could not read everything. Try again'); });
  }
  function liveNoteBusy() {
    var now = Date.now();
    return TR.busy || TR.retryAt > now || (TR.doneAt && now - TR.doneAt < 10 * 60000) || !!liveAge(now) || LIVE.mode === 'reconnecting';
  }
  /** The line beside Refresh: Updating, Reconnecting, the counts' age, when Today was refreshed, the server's limit. */
  function liveNoteText(now) {
    now = now || Date.now();
    if (TR.busy) return 'Updating';
    var parts = [];
    if (LIVE.mode === 'reconnecting') parts.push('Reconnecting');
    var age = liveAge(now);
    if (age) parts.push(age);
    if (TR.doneAt && !age) {
      var m = Math.floor((now - TR.doneAt) / 60000);
      if (m < 10) parts.push(m < 1 ? 'Updated just now' : 'Updated ' + m + ' min ago');
    }
    if (TR.retryAt > now) parts.push('Try again in ' + Math.ceil((TR.retryAt - now) / 1000) + ' s');
    else if (TR.msg && TR.doneAt && now - TR.doneAt < 10 * 60000) parts.push(TR.msg);
    return parts.join('. ');
  }
  /** What the line says, without its numbers: the polite status line speaks only when this changes (review N10). */
  function liveNoteState(now) {
    now = now || Date.now();
    var age = liveAge(now);
    return [TR.busy ? 'busy' : '', LIVE.mode === 'reconnecting' ? 'reconnecting' : '', age ? 'age' : '',
      TR.doneAt && !age && now - TR.doneAt < 10 * 60000 ? 'done' : '', TR.retryAt > now ? 'retry' : '',
      TR.msg && TR.doneAt && now - TR.doneAt < 10 * 60000 ? TR.msg : ''].join('|');
  }
  function liveNoteTick() {
    var el = $('today-live-note'), t = liveNoteText();
    if (el) { if (el.textContent !== t) el.textContent = t; el.classList.toggle('warn', LIVE.mode === 'reconnecting'); }
    var said = $('today-live-status'), key = liveNoteState();
    if (said && LIVE.noteSaid !== key) { LIVE.noteSaid = key; said.textContent = t; }
    var sx = document.querySelector('#sessions-hero .sx-live-note');
    if (sx) { var n = liveSessionsNote(); sx.textContent = n ? ' · ' + n : ''; }
  }
  /** The Sessions hero's honesty suffix: "Reconnecting" and the counts' age, or ''. */
  function liveSessionsNote() {
    var bits = [];
    if (LIVE.mode === 'reconnecting') bits.push('Reconnecting');
    var age = liveAge();
    if (age) bits.push(age.charAt(0).toLowerCase() + age.slice(1));
    return bits.join(' · ');
  }
  function needWhy(item) {
    var p = item.progress || {};
    if (p.reported === 'needsInput' || item.waitingInApp) return 'Waiting for your reply';
    if (p.reported === 'blocked') return 'Blocked';
    if (item.status === 'delivered') return 'Handed to you';
    return 'Needs a look';
  }
  // ── Needs you (COS Control's TodayHome.things, sourceStates and fold; Models.swift 14291, 14512, 14474) ──
  // Every source Control's Today reads that the web can: sessions waiting on you (the session list), Work handoffs
  // (your-move), voices to name (/api/voice/held-groups) and memories to review (the memories bridge's status). One row
  // per thing. The card's count, the headline and the rail say the same number, from the same rows. "Nothing is
  // waiting on you" only once every source answered; a source that failed is named instead. Under quiet hours (after
  // 6 PM, before 6 AM, weekends) everything but a waiting session folds under "can wait until tomorrow".
  var NEEDS_SHOWN = 6;
  var NEED_NAMES = { sessions: 'sessions', work: 'Work', voices: 'voices', memories: 'memories' };
  function quietNowToday(d) { var h = d.getHours(), day = d.getDay(); return day === 0 || day === 6 || h >= 18 || h < 6; }
  // Control's askedTitle and askedWhy for a session waiting on you.
  // Control's TodayHome: guarded(title) ?? "A session". Never the workspace path or the session id: this line is shown
  // on Today and goes into the Today summary sent to the model, which carries no ids.
  // ── A turn that ended asking you (7.0.18, X1 contract v1; Miles 2026-11-10 07:14) ──
  // A Claude session ended its turn with the app's next-step box: a question and reply buttons. The server marks the row
  // (waiting_source 'turn_end', waiting_choices: 0 to 2 labels) only while COS_TURN_END_ASKS is on. Unlike a question at
  // the Mac's prompt, a reply IS the answer here, so Today and the reader offer the choices and the reply box. What is
  // sent is the contract's exact text: it never reads as typed at the desk, and the session may ask him to confirm.
  var TURN_END_PREFIX = 'Answer sent from COS Control Web through COS, not typed in this session: ';
  var TURN_END_LINE = 'A choice or a reply here reaches the session as a message from COS, not typed in the session, and the session may ask you to confirm.';
  /** The turn-end ask on a session row, or null: any other row, an older server, or the switch off. */
  function turnEndOf(s) {
    if (!s || s.waiting_source !== 'turn_end' || s.agent_state !== 'waiting') return null;
    var clean = function (v, n) { return String(v == null ? '' : v).replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n); };
    var choices = Array.isArray(s.waiting_choices) ? s.waiting_choices.filter(function (c) { return typeof c === 'string' && clean(c, 40); }).map(function (c) { return clean(c, 40); }).slice(0, 2) : [];
    // 7.0.36 (X1): the ask's own id, so an answer is addressed to this question. An older server sends none: ''.
    var id = typeof s.waiting_ask_id === 'string' && /^turn_end:\d{1,16}$/.test(s.waiting_ask_id) ? s.waiting_ask_id : '';
    return { ask: clean(s.waiting_detail, 160), choices: choices, id: id };
  }
  // 7.0.36 (lead 00:03, X1): the words for an answer the session moved past. One source, used here and on Today's panel.
  var TURN_END_QUOTE = {
    // (4) the one button, (5) what it sends: the contract words first and unchanged, then the question it answers.
    button: function (label) { return 'Send \u201c' + label + '\u201d anyway'; },
    text: function (label, ask) { return turnEndPrompt(label) + '. This answers your earlier question' + (ask ? ' \u201c' + ask + '\u201d' : '') + '. You have taken a turn since asking it.'; },
    // (2) a newer ask, (3) no new ask, (6) answered first elsewhere.
    moved: function (label, ask, now) {
      var yours = ask ? 'Your answer to \u201c' + ask + '\u201d was not sent.' : 'Your answer \u201c' + label + '\u201d was not sent.';
      return now && now.ask ? 'The session asked something new: \u201c' + now.ask + '\u201d. ' + yours : 'The session took another turn. ' + yours;
    },
    answered: function (label) { return 'Already answered on another screen. \u201c' + label + '\u201d was not sent.'; },
    // Lead 00:54: an earlier answer to this ask went out and its delivery is unknown. Not "already answered", no button.
    unconfirmed: function () { return 'An answer was just sent and COS could not confirm it arrived. Look at the session before answering again.'; },
    // 7.0.38 (lead 07:20): an answer the session was too busy to take now. It is never queued or held, and no button:
    // a bare busy refusal does not say whether the question was answered, so a button here could send a duplicate.
    busy: function (label) { return 'The session is working. \u201c' + label + '\u201d was not sent.'; },
    // 7.0.38 (Q1 07:50 FIX FIRST; lead 08:13 ruling on the words): an answer a 7.0.37 page held behind COS's own turn,
    // found on reopening or by the timer. It is never sent late (no ask id would go with it). His words go back to the
    // box only if it is empty.
    late: function (label) { return '\u201c' + label + '\u201d was not sent. An answer is never sent later. Answer again if the question is still open.'; },
    /** The words of an answer, without the contract words in front, clipped for a status line. */
    bare: function (text) { var w = String(text || ''); return (w.indexOf(TURN_END_PREFIX) === 0 ? w.slice(TURN_END_PREFIX.length) : w).trim(); },
    label: function (text) { var w = TURN_END_QUOTE.bare(text); return w.length > 60 ? w.slice(0, 59).trim() + '\u2026' : w; }
  };
  /** An answer to a turn-end question (the contract words in front): never queued (but Send anyway) and never held. */
  function isTurnEndAnswer(text) { return String(text || '').indexOf(TURN_END_PREFIX) === 0; }
  /** The exact words a choice or a reply sends (contract v1): attributed to COS Control Web, never to the desk. */
  function turnEndPrompt(text) { return TURN_END_PREFIX + turnEndBare(text); }
  /** The words as he wrote them: a message that came back to the box already carries the prefix, never twice. */
  function turnEndBare(text) { var t = String(text || '').trim(); return t.indexOf(TURN_END_PREFIX) === 0 ? t.slice(TURN_END_PREFIX.length).trim() : t; }
  function askedTitle(s) {
    var t = plain(s.display_label || s.custom_title || '').replace(/\s+/g, ' ').trim() || 'A session';
    // The harnesses that run this block alone have no turnEndOf: looked up, never assumed.
    var te = typeof turnEndOf === 'function' ? turnEndOf(s) : null;
    if (te) return te.ask ? t + ' asked: ' + te.ask : t + ' asked you something';
    if (sxProvider(s.provider) !== 'claude') return t + ' is waiting for your reply';
    if (s.waiting_kind === 'plan') return t + ' has a plan for you to approve';
    if (s.waiting_kind === 'permission') return t + ' wants your permission';
    if (s.waiting_kind === 'mcp_input') return t + ' needs your input';
    return t + ' asked you a question';
  }
  // Control never shows a bare tool name (TodayHome.toolNames): "AskUserQuestion" says nothing to a person.
  var TOOL_NAMES = ['AskUserQuestion', 'ExitPlanMode', 'Bash', 'BashOutput', 'KillShell', 'Edit', 'Write', 'Read', 'Grep', 'Glob', 'LS', 'Task', 'Agent',
    'WebFetch', 'WebSearch', 'TodoWrite', 'NotebookEdit', 'MultiEdit', 'SlashCommand', 'Skill', 'ToolSearch'];
  function askedWhy(s) {
    var te = typeof turnEndOf === 'function' ? turnEndOf(s) : null;
    if (te) return te.choices.length ? 'Tap a choice or reply here' : 'Reply here';
    if (s.waiting_kind === 'plan') return 'Has a plan for you to approve';
    var d = String(s.waiting_detail || '').trim();
    if (TOOL_NAMES.indexOf(d) >= 0) d = '';
    // 7.0.4 W5: the server shows the home folder in this command as "[home]" (lib/local-path-redact.ts COMMAND_KEYS), so
    // the line is a display, labelled as one. The exact command is on the approval card, which is not redacted.
    if (s.waiting_kind === 'permission' && d) {
      var shown = d.length > 80 ? d.slice(0, 79) + '…' : d;
      return d.indexOf('[home]') >= 0 ? 'Wants to run (home folder hidden) ' + shown : 'Wants to run ' + shown;
    }
    if (s.waiting_kind === 'question' && d) return d.length > 160 ? d.slice(0, 159) + '…' : d;
    // W1 A5: a Claude session waits on its own prompt; the card under it says where, once.
    return sxProvider(s.provider) === 'claude' ? 'Waiting for your answer' : 'Waiting for you';
  }
  // 6.99.26: where a waiting session's question can be answered. 'here': this page holds it (panes/questions.js), as
  // cards in its waiting sheet. 'mac': a Claude session's own prompt (or a held one that went back to the Mac), which
  // only the Mac can answer, in person or through Screens. 'answered': answered on some screen in the last two minutes,
  // the list not caught up yet. '': a reply answers it (a Codex or Cursor session).
  function sessionQs() { var q = window.COSWeb && window.COSWeb.sessionQuestions; return q && q.itemsFor ? q : null; }
  function askedHere(items) {
    var it = items[0];
    if (!it) return '';
    if (it.kind === 'approval') return it.approval && it.approval.summary ? 'Wants to run ' + clipWords(it.approval.summary, 80) : '';
    var q = (it.questions || [])[0];
    return q && q.question ? clipWords(q.question, 160) : '';
  }
  function clipWords(text, n) { var t = String(text || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1) + '…' : t; }
  function whereFor(provider, id, row) {
    var q = sessionQs();
    var held = q ? q.itemsFor(id) : [], mac = q && q.atMacFor ? q.atMacFor(id) : [];
    if (held.length) return { where: 'here', ask: askedHere(held) };
    // 7.0.18: a turn that ended asking him is answered by a reply, here or anywhere: never "at the Mac".
    var te = row && typeof turnEndOf === 'function' ? turnEndOf(row) : null;
    if (te) return { where: 'turnend', ask: te.ask, choices: te.choices, askId: te.id };
    if (q && q.answeredFor && q.answeredFor(id)) return { where: 'answered', ask: '' };
    // X1 contract: a card built from the server's `waiting` list carries its own words; a held one gone back to the Mac
    // has the words this page saw while it was held.
    var first = mac[0];
    var words = first && first.fromWaiting ? { questions: (first.questions || []).map(function (x) { return x.question; }), summary: '' }
      : first && q.wordsOf ? q.wordsOf(first.id) : null;
    var ask = words ? clipWords(words.questions[0] || (words.summary ? 'Wants to run ' + words.summary : ''), 160) : '';
    if (mac.length) return { where: 'mac', ask: ask };
    // DESIGN.md step 4 #5: the Mac line only for a Claude row that waits on a question or an approval, never for any
    // waiting Claude session. A row the page has not read says nothing about it, so it keeps the Mac line as before.
    var kind = row ? String(row.waiting_kind || '') : '';
    if (sxProvider(provider) === 'claude' && (!row || kind === 'question' || kind === 'permission')) return { where: 'mac', ask: ask };
    return { where: '', ask: '' };
  }
  // ── At the Mac's prompt, in the session reader (W1 A5) ──
  // Miles 11/09: "when I actually navigate to the session, there is no ability to answer the question." The reader cannot
  // answer a question that waits on the Mac's own prompt either, so it says so at the top, with the words when this page
  // has them (a held question it saw, or the server's waiting line) and plainly when it does not. Nothing here sends.
  var MAC_Q = { line: "Answer this at your Mac's prompt. A message sent from here does not answer it; it waits until the question is answered at the Mac.", none: "COS cannot read this question's words from here. They show at the Mac's prompt." };
  /** 7.0.18: the reader's card for a turn that ended asking him: the question, a button per choice, the honest line. */
  function readerTurnEndHtml(r, row) {
    var te = turnEndOf(row);
    if (!te) return '';
    var title = plain((row && (row.display_label || row.custom_title)) || '').replace(/\s+/g, ' ').trim() || 'This session';
    var busy = !!(r && r.teSending);
    return '<p class="sx-mac-q-title"><strong>' + esc(te.ask ? title + ' asked:' : title + ' asked you something') + '</strong></p>' +
      (te.ask ? '<blockquote class="ta-quote sx-te-ask">' + esc(te.ask) + '</blockquote>' : '') +
      (te.choices.length ? '<div class="sx-te-choices">' + te.choices.map(function (c, i) {
        return '<button type="button" class="cx-btn' + (i === 0 ? ' primary' : '') + '" data-sx="turnend" data-i="' + i + '"' + (busy ? ' disabled' : '') + '>' + esc(c) + '</button>';
      }).join('') + '</div>' : '') +
      '<p class="sx-note sx-te-line">' + esc(TURN_END_LINE) + '</p>';
  }
  function readerMacHtml(provider, id, row) {
    var w = whereFor(provider, id, row);
    if (w.where !== 'mac') return '';
    // X1 contract: when the server listed this question (`waiting`), the shared card list mounted above draws it, with
    // its options. This block is only for a question it did not list (an older server, or asked before a restart).
    var qs0 = sessionQs();
    if (qs0 && qs0.atMacFor && qs0.atMacFor(id).length) return '';
    var q = sessionQs();
    var why = row ? askedWhy(row) : '';
    var words = w.ask || (why && !/^Waiting for (you|your answer)/.test(why) ? why : '');
    return '<p class="sx-mac-q-title"><strong>Waiting for your answer at the Mac</strong></p>' +
      (words ? '<blockquote class="ta-quote sx-mac-q-words">' + esc(words) + '</blockquote>' : '<p class="sx-note sx-mac-q-none">' + esc((q && q.macNoWords) || MAC_Q.none) + '</p>') +
      '<p class="sx-note sx-mac-q-line">' + esc((q && q.macLine) || MAC_Q.line) + '</p>';
  }
  function readerRowOf(r) {
    return (state.sessions || []).filter(function (s) { var k = splitSessionId(s.provider, s.session_id || s.id); return k.provider === r.provider && String(k.id).toLowerCase() === String(r.id).toLowerCase(); })[0] || null;
  }
  // 7.0.18: a tap on a choice sends the contract's exact text through the reader's own Continue (continueSession), so the
  // queue, the held reply and the turn watch behave as for any message. The outcome is said in the status line.
  var TURN_END_SENT = function (label) { return 'Sent \u201c' + label + '\u201d. It reaches the session as a message from COS; it may ask you to confirm.'; };
  var TURN_END_GONE = 'Already answered on another screen, or the session moved on. Nothing was sent.';
  function sendTurnEndChoice(r, i) {
    if (!r || r.sending) return;
    // 7.0.38 (b), lead 07:16: the choice he tapped is on the card this reader last drew. When that card named its ask,
    // the server decides: it delivers only while that ask is open, else says answered, moved or what it asks now (an
    // answer is never queued or held, continueSession). Without an id (an older server) the row read still decides.
    var drawn = r.turnEnd && r.turnEnd.id ? r.turnEnd : null;
    var te = drawn || turnEndOf(readerRowOf(r));
    if (!te) { sessionStatus(TURN_END_GONE); readerMacPaint(r, r.waitingNow); return; }
    var label = te.choices[i];
    if (!label) return;
    r.teQuote = null;
    // 7.0.36 (X1): the answer names its ask. The server delivers it past the head the asking turn itself moved, while
    // that ask is still the session's open one; an older server ignores the id.
    return turnEndSend(r, turnEndPrompt(label), te.id ? { turnEndAskId: te.id } : {}, label, te.ask);
  }
  // His tap on Send anyway: the quoted words, with the refusal's revision and NO ask id, so the server takes it as an
  // ordinary Continue anyway (X1 00:06). Only a tap sends it, once per tap.
  function sendTurnEndQuoted(r) {
    var q = r && r.teQuote;
    if (!q || r.sending) return;
    r.teQuote = null;
    return turnEndSend(r, TURN_END_QUOTE.text(q.label, q.ask), { acknowledgedRevision: q.revision, turnEndSendAnyway: true }, q.label, q.ask);
  }
  function turnEndSend(r, text, opts, label, ask) {
    r.sending = true; r.teSending = true; readerMacPaint(r, r.waitingNow);
    var done = function () { r.sending = false; r.teSending = false; if (state.reading === r) readerMacPaint(r, r.waitingNow); };
    return continueSession(r, text, opts).then(function (how) {
      done();
      if (state.reading === r) turnEndOutcome(r, how, label, ask);
      return how;
    }, function (err) {
      done();
      if (state.reading !== r) return;
      var why = err && err.name === 'AbortError' ? 'No answer from your Mac yet. It may still land; tapping again is safe, it will not post twice.' : (err && err.message) || 'Could not reach your Mac.';
      sessionStatus('Not sent: ' + why, 'error');
    });
  }
  // What a turn-end answer's outcome says. An answer the session moved past keeps ONE way to send it: the button.
  function turnEndOutcome(r, how, label, ask) {
    if (how === 'sent') return sessionStatus(TURN_END_SENT(label));
    if (how === 'answered') { r.teRefusal = null; return sessionStatus(TURN_END_QUOTE.answered(label), 'error'); }
    if (how === 'unconfirmed') { r.teRefusal = null; return sessionStatus(TURN_END_QUOTE.unconfirmed(), 'error'); }
    if (how === 'busy') return sessionStatus(TURN_END_QUOTE.busy(label), 'error');
    if (how === 'moved' || how === 'changed') {
      // 'changed' is an older server or a Codex session: the moved head's refusal, its revision in sendAnyway.
      var rev = how === 'moved' ? r.teRefusal && r.teRefusal.revision : r.sendAnyway;
      var now = how === 'moved' && r.teRefusal ? r.teRefusal.askNow : null;
      // The box under it would offer Continue anyway for the composer's words, not this choice: the button replaces it.
      r.refusal = null; r.sendAnyway = null; r.teRefusal = null; renderVerdict(r);
      if (now) showAskNow(r, now);
      r.teQuote = rev ? { label: label, ask: ask, revision: rev } : null;
      return sessionStatus(TURN_END_QUOTE.moved(label, ask, now), 'error',
        r.teQuote ? ' <button type="button" class="link-btn" data-action="te-quote">' + esc(TURN_END_QUOTE.button(label)) + '</button>' : '');
    }
    if (how === 'refused') sessionStatus('The session did not take “' + label + '”. Try again, or answer it on your Mac.', 'error');
  }
  // What the session asks now, from the refusal itself, drawn at once in place of the old ask (the next session read
  // replaces the row with the server's own).
  function showAskNow(r, now) {
    var row = readerRowOf(r);
    if (!row || !now || typeof now.id !== 'string') return;
    row.waiting_source = 'turn_end'; row.agent_state = 'waiting'; row.waiting_ask_id = now.id;
    row.waiting_detail = typeof now.ask === 'string' ? now.ask : '';
    row.waiting_choices = Array.isArray(now.choices) ? now.choices.slice() : [];
    readerMacPaint(r, r.waitingNow);
  }
  function readerMacPaint(r, waiting) {
    var el = $('session-mac-q');
    if (!el || !r) return;
    r.waitingNow = !!waiting;
    var row = readerRowOf(r);
    // 7.0.18: a turn that ended asking him gets its card whether or not the reader thinks it waits (the row is the truth).
    var te = typeof turnEndOf === 'function' ? turnEndOf(row) : null;
    r.turnEnd = te;
    var html = te ? readerTurnEndHtml(r, row) : waiting ? readerMacHtml(r.provider, r.id, row) : '';
    if (el.innerHTML !== html) el.innerHTML = html;
    el.hidden = !html;
    // Q1 M3: the Send box under it says plainly that a message is not the answer, whichever block shows the question
    // (this one, a Mac card or a held card above).
    var qs1 = sessionQs(), open = (!!html && !te) || !!(qs1 && ((qs1.itemsFor && qs1.itemsFor(r.id).length) || (qs1.atMacFor && qs1.atMacFor(r.id).length)));
    var box = $('session-input');
    // 7.0.18: here a reply IS the answer (sent with the contract's attribution), so the box says so.
    if (box && box.setAttribute) {
      box.phLong = te ? 'Or write your own answer' : open ? 'Message this session (not an answer)' : 'Continue this session…';
      box.phShort = open && !te ? 'Message (not an answer)' : '';
      // 7.0.51 (F1 08:0x): with a release request waiting, an empty box sends the standard approval words, so it says so.
      var phNote = typeof phoneBoxPlaceholder === 'function' ? phoneBoxPlaceholder() : '';
      if (phNote) { box.phLong = phNote; box.phShort = ''; }
      if (typeof sxPlaceholderFit === 'function') sxPlaceholderFit(box); else box.setAttribute('placeholder', box.phLong);
    }
  }
  // ── end at the Mac's prompt

  function needsModel() {
    var states = { sessions: TODAY.sessionsState, work: TODAY.workState, voices: TODAY.voices.state, memories: TODAY.memories.state };
    var rows = [], seen = {};
    (state.sessions || []).forEach(function (s) {
      if (sxKeepWarm(s) || sxState(s) !== 'waiting') return;
      var k = splitSessionId(s.provider, s.session_id || s.id);
      seen[k.provider + '|' + String(k.id).toLowerCase()] = 1;
      var status = sessionStatusLine(s, 'waiting');
      var w = whereFor(k.provider, k.id, s._statusWaitChanged ? {} : s);
      var title = s._statusWaitChanged ? sessionTitle(s) : askedTitle(s);
      var why = s._statusWaitChanged ? status : askedWhy(s);
      rows.push({ kind: 'session', tier: 1, title: title, why: why, statusLine: status, since: s.state_since || s.last_activity_at, key: k.provider + '|' + k.id, where: w.where, ask: w.ask, choices: w.choices || [], askId: w.askId || '' });
    });
    // A question this page holds for a session the list has not shown waiting yet: its own row, so every held
    // question is in front of you (two at once each get one).
    var qs = sessionQs();
    (qs ? qs.itemsFor('') : []).forEach(function (it) {
      var k = splitSessionId(it.provider, it.sessionId), sk = k.provider + '|' + String(k.id).toLowerCase();
      if (!k.id || seen[sk]) return;
      seen[sk] = 1;
      var s = (state.sessions || []).filter(function (x) { var xk = splitSessionId(x.provider, x.session_id || x.id); return xk.provider === k.provider && String(xk.id).toLowerCase() === String(k.id).toLowerCase(); })[0];
      var title = s ? askedTitle(s) : it.kind === 'approval' ? 'A session wants your permission' : 'A session asked you a question';
      rows.push({ kind: 'session', tier: 1, title: title, why: 'Waiting for you. Paused until you answer.', since: it.createdAt, key: k.provider + '|' + k.id, where: 'here', ask: askedHere([it]) });
    });
    (TODAY.needs || []).forEach(function (it) {
      var k = splitSessionId(it.provider, it.sessionId);
      if (k.id && seen[k.provider + '|' + String(k.id).toLowerCase()]) return;   // Control: a Work row for a waiting session is the session's row
      // 7.0.1 (Miles 11/07): the server saw you start a turn in the session after its needs-input or blocked report
      // (work-activity.ts supersededBy). That report is history, not something waiting on you. Only the item that
      // regrouped to running leaves: a superseded completed handoff regroups to "Needs a look", which the Messages
      // badge counts, so it stays here too (review N6).
      if (it.supersededAt && it.group === 'running') return;
      rows.push({ kind: 'work', tier: 3, item: it, key: k.id ? k.provider + '|' + k.id : '' });
    });
    var groups = TODAY.voices.groups || [];
    if (groups.length) {
      var named = groups.filter(function (g) { return g && g.suggestion && g.suggestion.name; })[0];
      rows.push({ kind: 'voices', tier: 2, title: groups.length === 1 ? 'Name a held voice' : 'Name ' + groups.length + ' held voices',
        why: named ? 'One sounds like ' + named.suggestion.name + '.' : 'Held from your recordings until they have a name.' });
    }
    if (TODAY.memories.n > 0) {
      var n = TODAY.memories.n, ny = TODAY.memories.ny;
      if (ny) rows.push({ kind: 'memories', tier: 4, title: n === 1 ? 'One thing in Memories needs you' : n + ' things in Memories need you', why: memoriesWhy(ny) });
      else rows.push({ kind: 'memories', tier: 4, title: n === 1 ? 'Review a memory' : 'Review ' + n + ' memories', why: 'Learned from your meetings and sessions, waiting for a yes or no.' });
    }
    var quiet = quietNowToday(new Date());
    var nowRows = rows.filter(function (r) { return !quiet || r.tier === 1; }), later = rows.filter(function (r) { return quiet && r.tier !== 1; });
    var failed = Object.keys(states).filter(function (k) { return states[k] === 'failed'; }).map(function (k) { return NEED_NAMES[k]; });
    var settled = Object.keys(states).every(function (k) { return states[k] === 'answered'; });
    return { rows: rows, now: nowRows, later: later, failed: failed, settled: settled, states: states,
      sessionsWaiting: rows.filter(function (r) { return r.kind === 'session'; }).length };
  }
  function paintNeeds() {
    if (!TODAY.at) return;
    var m = TODAY.model = needsModel();
    renderStory(m);
    renderNeeds(m);
    // 7.0.38 (lead 07:09): an open Today panel redraws its question from this read (a gone one closes, a new one draws).
    if (PANES.todayActions && PANES.todayActions.needsChanged) PANES.todayActions.needsChanged();
    setBadge('today', m.now.length > 0);
    if (typeof railCountsPaint === 'function') railCountsPaint();
    if (window.COSWeb && window.COSWeb.setStory) window.COSWeb.setStory('today', todayRailLine(m), m.now.length > 0);
    if (typeof todayHeadPaint === 'function') todayHeadPaint(m);
  }
  // Memories C: the parts of the one Needs you number, in the words the Memories page uses (F1's pane).
  function memoriesWhy(ny) {
    var parts = [];
    if (ny.meetings > 0) parts.push(ny.meetings === 1 ? '1 meeting to rate' : ny.meetings + ' meetings to rate');
    if (ny.decisions > 0) parts.push(ny.decisions === 1 ? '1 memory to decide' : ny.decisions + ' memories to decide');
    if (ny.quarantineBatch > 0) parts.push('a batch ready to quarantine');
    if (!parts.length) return 'Waiting for you in Memories.';
    return (parts.length < 2 ? parts[0] : parts.slice(0, -1).join(', ') + ' and ' + parts[parts.length - 1]) + '.';
  }
  // The rail's Today line, from the same rows (shell.js keeps its own count off Today).
  function todayRailLine(m) {
    var n = m.now.length, bits = [];
    if (n > 0) bits.push(n === 1 ? '1 needs you' : n + ' need you');
    else if (m.later.length) bits.push(m.later.length + ' can wait until tomorrow');
    else if (m.settled) bits.push('Nothing needs you');
    else if (m.failed.length) bits.push('Couldn’t read ' + listWords(m.failed));
    else bits.push('Reading');
    if (TODAY.working.length) bits.push(TODAY.working.length + ' running');
    return bits.join(', ');
  }
  // Anand slides 15 and 16: Today's header line is the date, then the rail's own summary once Today has read what it
  // lists (settled, or something already found). While it is still reading, or the Mac is not answering, the date alone.
  function todayHeadPaint(m) {
    var el = $('today-sum'); if (!el) return;
    var known = !!(m && !TODAY.offline && (m.settled || m.now.length || m.later.length || m.failed.length));
    var text = known ? todayRailLine(m) : '';
    if (el.textContent !== text) el.textContent = text;
  }
  function needRowHtml(r, i) {
    // A Work row is dated by when it started waiting (7.0.1), not by the card's newest event.
    var age = r.since ? ago(r.since) : r.item ? ago(r.item.waitingSince || r.item.updatedAt || r.item.createdAt) : '';
    var top = function (title) { return '<span class="need-top"><span class="need-title">' + esc(title) + '</span>' + (age ? '<span class="need-age">' + esc(age) + '</span>' : '') + '</span>'; };
    if (r.kind === 'work') {
      var it = r.item, k = splitSessionId(it.provider, it.sessionId);
      var why = needWhy(it) + (it.domain ? ' in ' + domainLabel(it.domain) : '');
      // The row opens it in an overlay on Today (panes/today-actions.js); Open session still goes to the reader.
      return '<div class="need-row">' +
        '<button type="button" class="need-open" data-today="need" data-key="' + esc(it.id) + '"' + (k.id ? ' data-session-key="' + esc(k.provider) + '|' + esc(k.id) + '"' : '') + '>' +
        top(it.sessionTitle || it.title || 'Handoff') + '<span class="need-foot">' + esc(why) + '</span></button>' +
        (k.id ? '<div class="need-actions"><button type="button" class="btn small' + (i === 0 ? ' primary' : '') + '" data-session="' + esc(k.provider) + '|' + esc(k.id) + '">Open session</button></div>' : '') + '</div>';
    }
    if (r.kind === 'session') {
      // The session's question shows in the overlay's peek, with its cards to answer. Under it, where it can be answered.
      var q = sessionQs(), whereLine = r.where === 'here' ? 'Answer it here.' : r.where === 'mac' ? (q && q.macLine) || '' : r.where === 'answered' ? (q && q.answeredLine) || '' : '';
      var foot = r.why;
      if (r.where !== 'turnend') {
        if (r.ask) foot = r.ask;
        else if (r.statusLine && /^Waiting for (?:you|your answer)$/.test(foot)) foot = r.statusLine;
      }
      if (foot && !r.ask && foot === r.statusLine && r.title.toLowerCase().endsWith(foot.toLowerCase())) foot = '';
      return '<div class="need-row">' +
        // 7.0.18: a turn-end row's title already says the question, so its foot says how to answer.
        '<button type="button" class="need-open" data-today="wait" data-key="' + esc(r.key) + '">' + top(r.title) +
        (foot ? '<span class="need-foot">' + esc(foot) + '</span>' : '') +
        (whereLine ? '<span class="need-foot need-where" data-where="' + esc(r.where) + '">' + esc(whereLine) + '</span>' : '') + '</button>' +
        '<div class="need-actions"><button type="button" class="btn small' + (i === 0 ? ' primary' : '') + '" data-session="' + esc(r.key) + '">Open session</button></div></div>';
    }
    // Memories C (F1): Review lands on the Memories index, which opens on Needs you (meetings to rate, decisions and the
    // quarantine batch). The old memories/view/review address still works and lands on "Who said it is unclear".
    var go2 = r.kind === 'voices' ? 'speakers' : 'memories', label = r.kind === 'voices' ? 'Name' : 'Review';
    return '<div class="need-row">' +
      '<button type="button" class="need-open" data-goto="' + go2 + '">' + top(r.title) + '<span class="need-foot">' + esc(r.why) + '</span></button>' +
      '<div class="need-actions"><button type="button" class="btn small' + (i === 0 ? ' primary' : '') + '" data-goto="' + go2 + '">' + label + '</button></div></div>';
  }
  function renderNeeds(m) {
    var shown = TODAY.showLater ? m.now.concat(m.later) : m.now;
    $('needs-count').textContent = m.now.length ? String(m.now.length) : '';
    var list = $('needs-list');
    var visible = TODAY.showAllNeeds ? shown : shown.slice(0, NEEDS_SHOWN);
    var html = visible.map(needRowHtml).join('');
    if (shown.length > visible.length) html += '<button type="button" class="need-more" data-today-needs="all">Show ' + (shown.length - visible.length) + ' more</button>';
    if (m.later.length && !TODAY.showLater) html += '<button type="button" class="need-more" data-today-needs="later">' + esc(m.later.length + (m.later.length === 1 ? ' thing can' : ' things can') + ' wait until tomorrow. Show') + '</button>';
    // 6.99.30 (design QA): no empty line above a failed read (it left a 45 px gap), and one retry row, never one per
    // source: with the Mac not answering (sessions and Work both unread, or more than two sources) it says so once.
    // 7.0.33 A6: a failure the sentence above already names is not said again here (Refresh at the top tries again), and
    // with nothing to show (nothing waiting, which the sentence says, or only what it said) the card steps aside.
    var said = TODAY.storySaid || [], left = said === 'offline' ? [] : m.failed.filter(function (n) { return said.indexOf(n) < 0; });
    // A model summary does not say "Nothing is waiting on you", so under one the card still does.
    if (!m.rows.length) html = m.failed.length || (m.settled && !TODAY.storyBrief) ? '' : '<p class="card-empty">' + esc(m.settled ? 'Nothing is waiting on you.' : 'Reading sessions, Work, voices and memories.') + '</p>';
    if (left.length) {
      var silent = TODAY.offline || left.length > 2;
      html += '<button type="button" class="need-more need-failed" data-today-needs="retry">' + esc(silent ? 'Your Mac is not answering. Try again.' : 'Couldn’t read ' + listWords(left) + '. Try again') + '</button>';
    }
    list.innerHTML = html;
    var card = list.closest ? list.closest('.card') : null;
    if (card && card.classList) card.classList.toggle('hidden', !html);
  }
  // Weather sits under the date at the top left (Miles, 11/07), where the eye starts, not inside Next up.
  // It shows whether or not a meeting is next.
  function renderWeather(w) {
    var el = $('today-weather'); if (!el) return;
    var x = w && w.weather;
    if (!x || !x.temp) { el.classList.add('hidden'); el.textContent = ''; return; }
    var desc = String(x.desc || '').toLowerCase(), place = x.location ? String(x.location).split(',')[0] : '';
    el.textContent = x.temp + (desc ? ' and ' + desc : '') + (place ? ' in ' + place : '');
    el.classList.remove('hidden');
  }
  function renderNext(w) {
    var card = $('next-card');
    var n = w && w.nextEvent; var d = n && toDate(n.time);
    if (!d || !n.title) { card.classList.add('hidden'); return; }
    var dw = dayWord(d);
    $('next-body').innerHTML = '<span class="when">' + esc(clock(d)) + '</span><span><span class="what">' + esc(n.title) + '</span>' +
      '<span class="sub" style="display:block">' + esc(dw.charAt(0).toUpperCase() + dw.slice(1)) + '</span></span>';
    // Control's Next up (todayPrepButtons): Prep me opens the Prep composer in the COS chat (panes/cos-chat.js prepFor),
    // Open meeting opens Meetings. Without a server to answer, Prep me is not offered.
    var prep = !TODAY.offline && window.COSWeb && window.COSWeb.cosChat && window.COSWeb.cosChat.prepFor;
    // Prep on every row (Miles 11/09): "Add context" opens the same inline panel the later rows' Prep opens, for this
    // meeting. Not on a hold (the server's nextEvent.hold), and not while neither Prep nor Ask is on the Mac.
    var key = nextPrepKey(n.title, d), ctx = !n.hold && nextPrepMode();
    if (ctx) NEXT_PREP.rows[key] = { title: n.title, start: d.toISOString() };
    $('next-actions').innerHTML = (prep ? '<button type="button" class="btn small primary" data-today-next="prep">Prep me</button>' : '') +
      (ctx ? '<button type="button" class="link-btn next-prep-open" data-next-prep="' + esc(key) + '" aria-expanded="' + (NEXT_PREP.open === key) + '">Add context</button>' : '') +
      '<button type="button" class="link-btn" data-goto="meetings">Open meeting</button>';
    NEXT_PREP.firstKey = ctx ? key : '';
    paintNextPrepSlot($('next-first-prep'), ctx && NEXT_PREP.open === key ? key : '');
    card.classList.remove('hidden');
  }
  // PH plan P1: the rest of today from GET /api/calendar/today (selected calendars), under Next up.
  // An aging snapshot says when it was read. Not connected or nothing more: the block stays hidden.
  // Today round 2 (Miles 11/09): Next up is 5 rows in all, the event above plus up to 4 more, then "+N more today"
  // (opens Meetings) when the calendar has more meetings left today than are shown. Desktop Control 0.5.384 matches.
  function loadCalendarLater(n, d) {
    var LATER_ROWS = 4;
    var box = $('next-later'); if (!box) return;
    if (!n || !n.title || !d) { box.calendarRequest = (box.calendarRequest || 0) + 1; NEXT_PREP.later = null; clearLater(box); return; }
    var gen = TODAY.gen, request = (box.calendarRequest || 0) + 1;
    box.calendarRequest = request;
    var first = n.title + '|' + d.toISOString();
    api('/api/calendar/today').then(function (c) {
      if (gen !== TODAY.gen || request !== box.calendarRequest) return;
      if (!c || !c.connected) { NEXT_PREP.later = null; clearLater(box); return; }
      var same = function (r) { var rd = toDate(r.start); return r.title === n.title && rd && d && Math.abs(rd.getTime() - d.getTime()) < 60000; };
      var list = c.next || [];
      var rows = list.filter(function (r) { return !r.allDay && !same(r); }).slice(0, LATER_ROWS);
      // What is left today past the rows on screen (the event above counts when it is one of today's).
      var shown = rows.length + (list.some(same) ? 1 : 0), more = (Number(c.remainingCount) || 0) - shown;
      NEXT_PREP.later = { first: first, rows: rows, more: more, asOf: c.stale && c.asOf ? toDate(c.asOf) : null };
      paintCalendarLater();
    }, function () {
      if (gen !== TODAY.gen || request !== box.calendarRequest) return;
      var previous = NEXT_PREP.later;
      if (previous && previous.first === first && (previous.rows.length || previous.more)) {
        previous.readFailed = true;
        paintCalendarLater();
      } else { NEXT_PREP.later = null; clearLater(box); }
    });
  }
  // Emptied, and its last write forgotten, so the next read that has rows writes them again (writeKeepingPrep skips a
  // write that matches the last one).
  function clearLater(box) { box.classList.add('hidden'); box.innerHTML = ''; box.cosPrepHtml = ''; }
  // The later rows from the last calendar read. Each meeting that is not a hold (the server's `hold`) gets a quiet
  // Prep, and the open row's panel sits under it. Written only when the markup changed, so a poll never takes the words
  // or the caret from the panel; when it is written, the words, the focus and the caret are put back.
  function paintCalendarLater() {
    var box = $('next-later'), L = NEXT_PREP.later; if (!box || !L) return;
    var mode = nextPrepMode(), openKey = '';
    var html = L.rows.map(function (r) {
      var rd = toDate(r.start), key = rd ? nextPrepKey(r.title, rd) : '', can = !!(mode && key && r.hold !== true);
      if (can) { NEXT_PREP.rows[key] = { title: r.title, start: rd.toISOString() }; if (NEXT_PREP.open === key) openKey = key; }
      return '<div class="later-row"><span class="later-when">' + esc(rd ? clock(rd) : '') + '</span><span class="later-what">' + esc(r.title) + '</span>' +
        (can ? '<button type="button" class="link-btn later-prep" data-next-prep="' + esc(key) + '" aria-expanded="' + (NEXT_PREP.open === key) + '">Prep</button>' : '') + '</div>' +
        (can && NEXT_PREP.open === key ? nextPrepPanelHtml(key, mode) : '');
    }).join('');
    if (L.more > 0) html += '<button type="button" class="link-btn later-more" data-goto="meetings">' + esc('+' + L.more + ' more today') + '</button>';
    if (L.readFailed) html += '<div class="later-asof">Showing the previous calendar reading. <button type="button" class="link-btn" data-today-next="calendar-retry">Retry calendar</button></div>';
    if (L.asOf) html += '<div class="later-asof">' + esc('Calendar as of ' + clock(L.asOf)) + '</div>';
    // Shown before it is written: autoGrow measures the box, and a hidden one measures 0.
    box.classList.toggle('hidden', !html);
    writeKeepingPrep(box, html, openKey);
  }

  // ── Prep on every Next up row (Miles typed 2026-11-09 13:00 CST) ─────────
  // "Inline options to prep for a given meeting which starts the gotCOS ask and gives us the ability to add in more
  // context for the prep." Prep on a later row (or Add context beside the first row's Prep me) opens a small panel
  // under that row: the context box, Add files, Start prep and Cancel. One panel at a time; Escape closes it. The words
  // and files are kept per meeting (title plus start) while the page polls. Start prep goes to Messages, then COS, and
  // hands them to cos-chat.js prepStart: the Prep composer for that meeting (the context joins its notes, the files go
  // up through its own path, then Prep me runs), or, with Prep off on the Mac and Ask on, the plain Ask with the context
  // as its quoted reference. Neither on (or the Mac not answering): no Prep on any row.
  var NEXT_PREP = { open: '', rows: {}, drafts: {}, later: null, firstKey: '', busy: false, capsAsked: false };
  function nextPrepKey(title, d) { return String(title || '') + '|' + (d ? d.toISOString() : ''); }
  function nextPrepChat() { return typeof window !== 'undefined' && window.COSWeb && window.COSWeb.cosChat || null; }
  /** 'prep' (Prep on the Mac), 'ask' (Ask only), or '' (neither, the Mac not answering, or not known yet). */
  function nextPrepMode() {
    var chat = nextPrepChat();
    if (TODAY.offline || !chat || !chat.prepStart) return '';
    if (chat.known && !chat.known()) {
      // The chat reads /api/health once per page; paint the rows again when it lands.
      if (!NEXT_PREP.capsAsked && chat.ensureCaps) {
        NEXT_PREP.capsAsked = true;
        chat.ensureCaps().then(function () { if (TODAY.welcome) renderNext(TODAY.welcome); paintCalendarLater(); }, function () {});
      }
      return '';
    }
    if (chat.prepCaps && chat.prepCaps()) return 'prep';
    return chat.askOn && chat.askOn() ? 'ask' : '';
  }
  function nextPrepDraft(key) { return NEXT_PREP.drafts[key] || (NEXT_PREP.drafts[key] = { text: '', files: [] }); }
  function nextPrepMax() { var chat = nextPrepChat(), c = chat && chat.prepCaps && chat.prepCaps(); return c || { maxFiles: 10, steerChars: 4000 }; }
  function nextPrepPanelHtml(key, mode) {
    var row = NEXT_PREP.rows[key] || { title: '' }, dr = nextPrepDraft(key), chat = nextPrepChat();
    var label = 'Add context for this prep (goals, people, what you want out of it)';
    var files = mode === 'prep' && dr.files.length ? '<ul class="next-prep-files">' + dr.files.map(function (f, i) {
      return '<li><span class="next-prep-file">' + esc(f.name || 'File') + '</span><button type="button" class="link-btn" data-next-prep-remove="' + i + '" aria-label="' + esc('Remove ' + (f.name || 'file')) + '">Remove</button></li>';
    }).join('') + '</ul>' : '';
    var add = mode === 'prep' ? '<label class="cx-btn quiet next-prep-add cc-attach" title="Add files to this prep"><svg class="icon" aria-hidden="true"><use href="#i-clip"/></svg><span>Add files</span>' +
      '<input type="file" class="cc-file" multiple accept="' + esc((chat && chat.prepAccept) || '') + '" data-next-prep-file aria-label="' + esc('Add files to the prep for ' + row.title) + '"></label>' : '';
    return '<form class="next-prep cmp-shell" data-next-prep-form data-key="' + esc(key) + '" autocomplete="off" aria-label="' + esc('Prep for ' + row.title) + '">' +
      '<textarea class="field next-prep-input cmp-field" rows="2" maxlength="' + (mode === 'prep' ? nextPrepMax().steerChars : 2000) + '" data-next-prep-steer placeholder="' + esc(label) + '" aria-label="' + esc(label) + '"></textarea>' +
      files +
      '<div class="next-prep-acts cmp-row">' + add + '<span class="next-prep-gap cmp-gap"></span>' +
        '<button type="button" class="link-btn next-prep-cancel cmp-icon cmp-i-x" data-next-prep-cancel aria-label="Cancel">Cancel</button>' +
        '<button type="submit" class="cx-btn primary next-prep-start cmp-go"' + (NEXT_PREP.busy ? ' disabled' : '') + '>Start prep</button></div>' +
      '</form>';
  }
  // The first row's panel, in its own slot under Prep me and Open meeting.
  function paintNextPrepSlot(slot, key) {
    if (!slot) return;
    var mode = key ? nextPrepMode() : '';
    // Shown before it is written: autoGrow measures the box, and a hidden one measures 0.
    slot.classList.toggle('hidden', !(key && mode));
    writeKeepingPrep(slot, key && mode ? nextPrepPanelHtml(key, mode) : '', key);
  }
  /** Writes `html` into `el` unless it is already there, then puts the open panel's words back (and the focus and caret). */
  function writeKeepingPrep(el, html, key) {
    if (el.cosPrepHtml === html) return;
    var doc = typeof document !== 'undefined' ? document : null, active = doc && doc.activeElement;
    var had = !!(active && el.contains && el.contains(active) && active.hasAttribute && active.hasAttribute('data-next-prep-steer'));
    var a = had ? active.selectionStart : 0, b = had ? active.selectionEnd : 0;
    el.innerHTML = html;
    el.cosPrepHtml = html;
    var box = key && el.querySelector ? el.querySelector('[data-next-prep-steer]') : null;
    if (!box) return;
    box.value = nextPrepDraft(key).text;
    autoGrow(box);
    if (had) { box.focus(); try { box.setSelectionRange(a, b); } catch (_e) {} }
  }
  function repaintNextPrep() {
    if (TODAY.welcome && TODAY.welcome.nextEvent) renderNext(TODAY.welcome);
    paintCalendarLater();
  }
  function toggleNextPrep(key) {
    NEXT_PREP.open = NEXT_PREP.open === key ? '' : key;
    repaintNextPrep();
    if (!NEXT_PREP.open || typeof document === 'undefined') return;
    var box = document.querySelector('[data-next-prep-form] [data-next-prep-steer]');
    if (box) { box.focus(); if (box.scrollIntoView) box.scrollIntoView({ block: 'nearest' }); }
  }
  // Escape closes the panel and keeps the words (they come back when it opens again); Cancel closes it and drops them.
  function closeNextPrep(drop) {
    var key = NEXT_PREP.open; if (!key) return false;
    if (drop) delete NEXT_PREP.drafts[key];
    NEXT_PREP.open = '';
    repaintNextPrep();
    var opener = typeof document !== 'undefined' && typeof CSS !== 'undefined' && CSS.escape ? document.querySelector('[data-next-prep="' + CSS.escape(key) + '"]') : null;
    if (opener && opener.focus) opener.focus();
    return true;
  }
  function nextPrepInput(box) { var key = NEXT_PREP.open; if (key) nextPrepDraft(key).text = box.value; }
  function addNextPrepFiles(list) {
    var key = NEXT_PREP.open; if (!key) return;
    var dr = nextPrepDraft(key), max = nextPrepMax().maxFiles, chat = nextPrepChat(), refused = [];
    Array.prototype.slice.call(list || []).forEach(function (f) {
      if (dr.files.length >= max) { refused.push('A prep holds ' + max + ' files. ' + (f.name || 'A file') + ' was not added.'); return; }
      var c = chat && chat.classify ? chat.classify(f) : {};
      if (c && c.refuse) { refused.push(c.refuse); return; }
      if (c && c.kind === 'video') { refused.push((f.name || 'That video') + ' is a video. Prep reads documents and the text in images.'); return; }
      dr.files.push(f);
    });
    if (refused.length) toast(refused.join(' '));
    repaintNextPrep();
  }
  function removeNextPrepFile(i) {
    var key = NEXT_PREP.open; if (!key) return;
    nextPrepDraft(key).files.splice(Number(i), 1);
    repaintNextPrep();
  }
  function startNextPrep() {
    var key = NEXT_PREP.open, row = key && NEXT_PREP.rows[key], chat = nextPrepChat();
    if (!row || NEXT_PREP.busy || !chat || !chat.prepStart) return;
    var mode = nextPrepMode(); if (!mode) return;
    var dr = nextPrepDraft(key);
    var extra = { steer: dr.text.trim(), files: mode === 'prep' ? dr.files.slice() : [] };
    NEXT_PREP.busy = true; NEXT_PREP.open = '';
    repaintNextPrep();
    go('messages', ['cos']);
    // The words and files stay with the meeting until the prep (or the Ask) is on its way; a failure keeps them.
    chat.prepStart(row.title, row.start, extra).then(function (how) {
      if (how) delete NEXT_PREP.drafts[key];
      else toast('Prep is not on for this Mac.');
    }, function (err) {
      toast((err && err.message) || 'Prep did not start. Your context is still under the meeting on Today.');
    }).then(function () { NEXT_PREP.busy = false; });
  }
  function prepNext() {
    var n = TODAY.welcome && TODAY.welcome.nextEvent, d = n && toDate(n.time), chat = window.COSWeb && window.COSWeb.cosChat;
    if (!n || !n.title || !chat || !chat.prepFor) return;
    go('messages', ['cos']);
    chat.prepFor(n.title, d ? d.toISOString() : null).catch(function (err) { toast((err && err.message) || 'Prep me did not start.'); });
  }
  // ── Ask about this (Today round 2, Miles 11/09) ─────────
  // "Ask COS from this page about the summary and take action coming off of that summary": one box under the model's
  // summary. Send goes to Messages, then COS, and submits an Ask (panes/cos-chat.js askAbout) that carries the summary,
  // when it was written and the sessions it read, as the Ask's quoted reference (data, never instructions; no transcript
  // text, only the last message into each session). COS can then answer, or pass an instruction to a session by its
  // title through the Ask's own relay ("Sent to <title>" on the answer card). Hidden without a model summary, without
  // Ask on the Mac (capabilities: durable query jobs) or while the Mac does not answer.
  function paintTodayAsk(brief) {
    var form = $('today-ask'); if (!form) return;
    var chat = window.COSWeb && window.COSWeb.cosChat;
    // Ask's capability is read once per page (the chat's /api/health read); paint again when it lands.
    if (brief && chat && chat.known && !chat.known() && chat.ensureCaps && !TODAY.askCaps) {
      TODAY.askCaps = true;
      chat.ensureCaps().then(function () { if (TODAY.model && state.pane === 'today') renderStory(TODAY.model); }, function () {});
    }
    // T1 spec 0: the box stays while a session read is pending or failed; briefShown decides whether there is a summary.
    var on = !!(brief && !TODAY.offline && chat && chat.askAbout && chat.askOn && chat.askOn());
    form.classList.toggle('hidden', !on);
  }
  // The sessions the summary read: the server's own list with the summary (7.0.10+ round 2 `sessions`: title, provider,
  // state, when it last moved, the last message into it), else what this page holds for the same rows.
  function todayAskContext(b) {
    var rows = [];
    if (Array.isArray(b.sessions) && b.sessions.length) {
      b.sessions.forEach(function (r) { if (r && r.title) rows.push({ title: String(r.title), provider: String(r.provider || 'claude'), state: String(r.state || ''), movedAt: r.movedAt || null, lastAsk: r.lastAsk ? String(r.lastAsk) : '' }); });
    } else {
      (state.sessions || []).forEach(function (s) {
        if (sxKeepWarm(s)) return;
        var kind = sxState(s) === 'waiting' ? 'waiting' : s.running_active ? 'working' : s.running ? 'open' : '';
        if (!kind) return;
        var k = splitSessionId(s.provider, s.session_id || s.id);
        rows.push({ title: sessionTitle(s), provider: k.provider, state: kind, movedAt: kind === 'open' ? (s.last_activity_at || s.state_since) : (s.state_since || s.last_activity_at), lastAsk: '' });
      });
    }
    return { summary: String(b.text || ''), at: b.at || null, sessions: rows };
  }
  function sendTodayAsk() {
    var input = $('today-ask-input'), text = input ? input.value.trim() : '';
    var chat = window.COSWeb && window.COSWeb.cosChat, b = briefShown();
    if (!text || TODAY.askBusy || !b || !chat || !chat.askAbout) return;
    TODAY.askBusy = true;
    var ctx = todayAskContext(b);
    go('messages', ['cos']);
    chat.askAbout(text, ctx).then(function () { input.value = ''; autoGrow(input); }, function (err) {
      toast((err && err.message) || 'Ask did not send. Your words are still in the box on Today.');
    }).then(function () { TODAY.askBusy = false; });
  }
  // From today's meetings: Work's suggestions from meetings held today. They stay here until
  // midnight, then join Sort in Work; Review opens them in Work's Sort.
  function localDay(d) { return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  function loadTodayIntake() {
    var card = $('intake-card'); if (!card) return Promise.resolve();
    return api('/api/work-intake').then(function (d) {
      var today = localDay(new Date());
      var items = ((d && d.items) || []).filter(function (it) {
        if (['suggested', 'review', 'ask'].indexOf(it.status) < 0) return false;
        var day = String((it.meeting && (it.meeting.filename || it.meeting.date)) || '').match(/\d{4}-\d{2}-\d{2}/);
        return day && day[0] === today;
      });
      TODAY.intake = items; TODAY.intakeCaps = (d && d.capabilities) || {};
      // A decision made on Today hides its row at once; a read that no longer lists it ends the hiding.
      Object.keys(TODAY.gone).forEach(function (id) { if (!items.some(function (it) { return it.id === id; })) delete TODAY.gone[id]; });
      paintTodayIntake();
    }, function () { card.classList.add('hidden'); });
  }
  // Today's overlay (panes/today-actions.js) reads what the cards show from here and repaints the intake card after a
  // decision, so the counts move the moment Work takes it.
  var TODAY = { needs: [], working: [], open: [], welcome: {}, offline: false, at: 0, intake: null, intakeCaps: {}, gone: {},
    gen: 0, sessionsState: 'pending', workState: 'pending', voices: { state: 'pending', groups: [] }, memories: { state: 'pending', n: 0 }, extraAt: 0,
    recording: false, model: null, showAllNeeds: false, showLater: false };
  function todayIntakeOpen() { return (TODAY.intake || []).filter(function (it) { return !TODAY.gone[it.id]; }); }
  function paintTodayIntake() {
    var card = $('intake-card'); if (!card) return;
    var items = todayIntakeOpen();
    if (!items.length) { card.classList.add('hidden'); return; }
    var meetings = {};
    items.forEach(function (it) { var t = (it.meeting && it.meeting.title) || 'A meeting'; meetings[t] = (meetings[t] || 0) + 1; });
    $('intake-count').textContent = String(items.length);
    $('intake-body').innerHTML = Object.keys(meetings).slice(0, 4).map(function (t) {
      return '<button type="button" class="intake-row" data-today="meeting" data-key="' + esc(t) + '"><span class="intake-meeting">' + esc(t) + '</span><span class="intake-n">' + meetings[t] + '</span></button>';
    }).join('') + '<p class="intake-foot">Moves to Work at midnight.</p>';
    card.classList.remove('hidden');
  }
  function openTodayAction(t, kindIn, keyIn) {
    var kind = kindIn || t.getAttribute('data-today'), key = keyIn != null ? keyIn : t.getAttribute('data-key') || '';
    ensurePane('todayActions', 4000).then(function (m) {
      if (!m || !m.open) throw new Error('The Today overlay did not start.');
      m.open(kind, key, t);
    }).catch(function (err) {
      // Without the overlay, the tap goes where it went before: the session reader, or Sort in Work. Web has no client
      // log route, so the failure is said on screen and in the console first. An overlay that half opened leaves its
      // history entry, which the fallback replaces, so Back from there still lands on Today.
      var s = String(kind === 'run' || kind === 'wait' ? key : t.getAttribute('data-session-key') || '').split('|');
      var session = (kind === 'run' || kind === 'wait' || kind === 'need') && !!s[1];
      var dest = session ? ['sessions', s[0], s.slice(1).join('|')] : kind === 'pet' ? ['sessions'] : ['work'].concat(kind === 'need' ? [] : ['sort']);
      console.error('[today] the overlay did not open (' + kind + '); opening ' + dest.join('/') + ' instead.', err);
      toast(session ? 'Could not open that here. Opening the session.' : kind === 'pet' ? 'Could not open that here. Opening Sessions.' : 'Could not open that here. Opening it in Work.');
      if (history.state && history.state.cosTodayOverlay) navReplace('#/' + dest.map(encodeURIComponent).join('/'));
      else go(dest[0], dest.slice(1));
    });
  }
  function setBadge(name, on) { document.querySelectorAll('[data-badge="' + name + '"]').forEach(function (b) { b.classList.toggle('hidden', !on); }); }

  // ── Sessions ────────────────────────────────────────────
  // Control's Sessions pane (ActivityWindow.swift sessionsList 2288-2366, sessionRow 2773-2865,
  // sessionsStatus 2911-2933; Models.swift ClaudeSession 1762-2150): one flat list on a clock
  // (Updated, Opened, Pinned), the ON DISK / WAITING / PINNED strip, and per row the provider
  // badge, PINNED, the state chip, "Updated <time>" and, for twins, "Opened <date>". The pane holds
  // three views, Sessions | Usage | COS cost, as on the Mac. Data: GET /api/agent-sessions and
  // /api/agent-sessions/search. The Mac's own enrichment (Desktop titles, scheduled jobs, the
  // jobs-today list) has no server route, so it is not here.
  var SX_PREFS = 'cos_web_sessions';
  function sxPref(key, fallback, allowed) { var v = readStore(SX_PREFS)[key]; return allowed.indexOf(v) >= 0 ? v : fallback; }
  // Usage's own choices ride along once they have been read, so an early save never writes defaults over them.
  function sxSave() {
    var v = readStore(SX_PREFS);
    v.clock = SX.clock; v.view = SX.view; v.recency = SX.recency;
    if (SX.uPrefsLoaded) { v.uPeriod = SX.uPeriod; v.uFrom = SX.uFrom; v.uTo = SX.uTo; v.uMeasure = SX.uMeasure; v.uSeries = SX.uSeries; v.uScale = SX.uScale; v.uLines = SX.uLines; }
    writeStore(SX_PREFS, v);
  }
  var SX = {
    rows: null, dropped: null, enabled: true, loading: false, error: '', loadedAt: 0,
    // 7.0.23 step 2b: Pinned is a group now, not a clock; a saved 'pinned' reads as Updated.
    clock: sxPref('clock', 'updated', ['updated', 'opened']),
    view: sxPref('view', 'sessions', ['sessions', 'usage', 'cost']),
    recency: sxPref('recency', 'newest', ['newest', 'oldest', 'match']),
    q: '', instant: [], remote: [], searching: false, searchError: '', ranFor: '', semantic: null, semanticReason: '', searchSeq: 0, searchTimer: null,
    hooks: null, hooksAt: 0, hooksOffer: false, offerPutAway: false,
    usage: null, usageAt: 0, usageLoading: false, usageError: '',
    uPeriod: 'Last 30 days', uTool: 'All tools', uModel: 'All models',
    // Usage on a wide screen (uWideModel): the custom range, the chart sentence, the chosen bar, the table's order.
    uFrom: '', uTo: '', uMeasure: 'all', uSeries: 'tool', uScale: '', uScaleBeforeHistory: '', uDayJump: false, uLines: false,
    uInspect: null, uPinned: null, uSort: 'tokens', uSortAsc: false, uOpen: {}, uCols: null, uToolBefore: null, uM: null
  };
  var SX_VIEWS = { sessions: 'Sessions', usage: 'Usage', cost: 'COS cost' };

  function sxProvider(p) { return p === 'codex' || p === 'cursor' ? p : 'claude'; }
  function sxProviderLabel(p) { p = sxProvider(p); return p === 'codex' ? 'Codex' : p === 'cursor' ? 'Cursor' : 'Claude'; }
  // Each platform's own mark, the same SVGs COS Control draws (Resources/mark-claude.svg, mark-codex.svg,
  // mark-cursor.svg): Claude, OpenAI and Cursor. One filled path each, tinted by the tile's provider color.
  var SX_GLYPHS = {
    claude: '<path d="M4.709 15.955l4.72-2.647.08-.23-.08-.128H9.2l-.79-.048-2.698-.073-2.339-.097-2.266-.122-.571-.121L0 11.784l.055-.352.48-.321.686.06 1.52.103 2.278.158 1.652.097 2.449.255h.389l.055-.157-.134-.098-.103-.097-2.358-1.596-2.552-1.688-1.336-.972-.724-.491-.364-.462-.158-1.008.656-.722.881.06.225.061.893.686 1.908 1.476 2.491 1.833.365.304.145-.103.019-.073-.164-.274-1.355-2.446-1.446-2.49-.644-1.032-.17-.619a2.97 2.97 0 01-.104-.729L6.283.134 6.696 0l.996.134.42.364.62 1.414 1.002 2.229 1.555 3.03.456.898.243.832.091.255h.158V9.01l.128-1.706.237-2.095.23-2.695.08-.76.376-.91.747-.492.584.28.48.685-.067.444-.286 1.851-.559 2.903-.364 1.942h.212l.243-.242.985-1.306 1.652-2.064.73-.82.85-.904.547-.431h1.033l.76 1.129-.34 1.166-1.064 1.347-.881 1.142-1.264 1.7-.79 1.36.073.11.188-.02 2.856-.606 1.543-.28 1.841-.315.833.388.091.395-.328.807-1.969.486-2.309.462-3.439.813-.042.03.049.061 1.549.146.662.036h1.622l3.02.225.79.522.474.638-.079.485-1.215.62-1.64-.389-3.829-.91-1.312-.329h-.182v.11l1.093 1.068 2.006 1.81 2.509 2.33.127.578-.322.455-.34-.049-2.205-1.657-.851-.747-1.926-1.62h-.128v.17l.444.649 2.345 3.521.122 1.08-.17.353-.608.213-.668-.122-1.374-1.925-1.415-2.167-1.143-1.943-.14.08-.674 7.254-.316.37-.729.28-.607-.461-.322-.747.322-1.476.389-1.924.315-1.53.286-1.9.17-.632-.012-.042-.14.018-1.434 1.967-2.18 2.945-1.726 1.845-.414.164-.717-.37.067-.662.401-.589 2.388-3.036 1.44-1.882.93-1.086-.006-.158h-.055L4.132 18.56l-1.13.146-.487-.456.061-.746.231-.243 1.908-1.312-.006.006z"/>',
    codex: '<path d="M9.205 8.658v-2.26c0-.19.072-.333.238-.428l4.543-2.616c.619-.357 1.356-.523 2.117-.523 2.854 0 4.662 2.212 4.662 4.566 0 .167 0 .357-.024.547l-4.71-2.759a.797.797 0 00-.856 0l-5.97 3.473zm10.609 8.8V12.06c0-.333-.143-.57-.429-.737l-5.97-3.473 1.95-1.118a.433.433 0 01.476 0l4.543 2.617c1.309.76 2.189 2.378 2.189 3.948 0 1.808-1.07 3.473-2.76 4.163zM7.802 12.703l-1.95-1.142c-.167-.095-.239-.238-.239-.428V5.899c0-2.545 1.95-4.472 4.591-4.472 1 0 1.927.333 2.712.928L8.23 5.067c-.285.166-.428.404-.428.737v6.898zM12 15.128l-2.795-1.57v-3.33L12 8.658l2.795 1.57v3.33L12 15.128zm1.796 7.23c-1 0-1.927-.332-2.712-.927l4.686-2.712c.285-.166.428-.404.428-.737v-6.898l1.974 1.142c.167.095.238.238.238.428v5.233c0 2.545-1.974 4.472-4.614 4.472zm-5.637-5.303l-4.544-2.617c-1.308-.761-2.188-2.378-2.188-3.948A4.482 4.482 0 014.21 6.327v5.423c0 .333.143.571.428.738l5.947 3.449-1.95 1.118a.432.432 0 01-.476 0zm-.262 3.9c-2.688 0-4.662-2.021-4.662-4.519 0-.19.024-.38.047-.57l4.686 2.71c.286.167.571.167.856 0l5.97-3.448v2.26c0 .19-.07.333-.237.428l-4.543 2.616c-.619.357-1.356.523-2.117.523zm5.899 2.83a5.947 5.947 0 005.827-4.756C22.287 18.339 24 15.84 24 13.296c0-1.665-.713-3.282-1.998-4.448.119-.5.19-.999.19-1.498 0-3.401-2.759-5.947-5.946-5.947-.642 0-1.26.095-1.88.31A5.962 5.962 0 0010.205 0a5.947 5.947 0 00-5.827 4.757C1.713 5.447 0 7.945 0 10.49c0 1.666.713 3.283 1.998 4.448-.119.5-.19 1-.19 1.499 0 3.401 2.759 5.946 5.946 5.946.642 0 1.26-.095 1.88-.309a5.96 5.96 0 004.162 1.713z"/>',
    cursor: '<path d="M22.106 5.68L12.5.135a.998.998 0 00-.998 0L1.893 5.68a.84.84 0 00-.419.726v11.186c0 .3.16.577.42.727l9.607 5.547a.999.999 0 00.998 0l9.608-5.547a.84.84 0 00.42-.727V6.407a.84.84 0 00-.42-.726zm-.603 1.176L12.228 22.92c-.063.108-.228.064-.228-.061V12.34a.59.59 0 00-.295-.51l-9.11-5.26c-.107-.062-.063-.228.062-.228h18.55c.264 0 .428.286.296.514z"/>'
  };
  function sxGlyph(p) {
    p = sxProvider(p);
    return '<span class="sx-glyph ' + p + '" role="img" aria-label="' + (p === 'codex' ? 'ChatGPT' : sxProviderLabel(p)) + '"><svg viewBox="0 0 24 24" aria-hidden="true">' + SX_GLYPHS[p] + '</svg></span>';
  }
  function sxBadge(p) { p = sxProvider(p); return '<span class="sx-badge ' + p + '">' + sxProviderLabel(p).toUpperCase() + '</span>'; }

  // ClaudeSession.title: the job label, else the name, else the workspace, else the id.
  function sxTitle(s) {
    // 7.0.23 step 2b-2: a title renamed in COS (S1's title_override) is the title everywhere; the agent's own stays
    // in display_label, shown under it in the list and still searchable.
    var t = plain(s.title_override || s.display_label || s.custom_title || '').replace(/\s+/g, ' ').trim();
    return t || String(s.project || '').trim() || sxUntitled(s);
  }
  // 7.0.109 (Duo review 2026-11-29, screenshot 12): a row with no title and no project showed its raw id
  // ("e324b941-6fcb-..."). Those were Cursor turns the live stream reported before any list row named them: the stream
  // carries ids and times only. Never the id now: the provider's name, "chat", and when it started (a time today, a
  // date before).
  function sxUntitled(s) {
    var d = toDate(s.created || s.state_since || s.last_activity_at || s.modified);
    return sxProviderLabel(s.provider) + ' chat' + (d ? ' ' + sxShortDate(d) : '');
  }
  function sxWarmWords(t) { t = String(t || '').trim().toLowerCase(); return t === 'ready' || t.indexOf('this is an automated local readiness check') === 0; }
  // A warm-up is known by its first prompt, never by a title someone gave it (Models.swift isKeepWarm).
  function sxKeepWarm(s) { return sxWarmWords(s.display_label) && (!s.first_prompt || sxWarmWords(s.first_prompt)); }
  function sxTime(v) { var d = toDate(v); return d ? d.getTime() : 0; }
  function sxShortDate(d) {
    if (d.toDateString() === new Date().toDateString()) return clock(d);
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  }

  // The row's state in Control's words (HelperSources/main.swift sessionStateFromServer and
  // claudePeerState): the server's derivation when the hooks or the registry back it; otherwise a
  // Claude row with no live process is stale, and the rest read from the server's own state.
  var SX_FROM_SERVER = { running: 'running', waiting: 'waiting', idle: 'recent', ended: 'stale', failed: 'error' };
  function sxState(s) {
    var a = s.agent_state || '', src = s.state_source || '';
    if ((src === 'hook' || src === 'registry') && SX_FROM_SERVER[a]) return SX_FROM_SERVER[a];
    if (sxProvider(s.provider) === 'claude' && !s.alive) return 'stale';
    if (a === 'waiting') return 'waiting';
    if (a === 'failed') return 'error';
    return s.running_active || a === 'running' ? 'running' : 'recent';
  }
  function sxNeedsPerson(s) { var st = sxState(s); return st === 'waiting' || st === 'error'; }
  // "Permission: Bash git push", "Question", "Plan approval", "Input".
  function sxWaitingKind(kind, detail) {
    detail = String(detail || '').trim();
    if (kind === 'permission') return detail ? 'Permission: ' + detail : 'Permission';
    if (kind === 'question') return 'Question';
    if (kind === 'plan') return 'Plan approval';
    if (kind === 'mcp_input') return 'Input';
    if (!kind) return detail;
    var cap = String(kind).charAt(0).toUpperCase() + String(kind).slice(1);
    return detail ? cap + ': ' + detail : cap;
  }
  function sxStateLabel(s, st) {
    var base = '';
    if (st === 'waiting') { var k = sxWaitingKind(s.waiting_kind, s.waiting_detail); base = k ? 'Waiting · ' + k : 'Waiting'; }
    else if (st === 'stale') base = 'Stale';
    else if (st === 'running') base = 'Running';
    else if (st === 'error') base = s.failure ? 'Failed · ' + String(s.failure).replace(/_/g, ' ') : 'Failed';
    var queued = Number(s.queued_turns) || 0;
    if (queued > 0) return base ? base + ' · ' + queued + ' queued' : queued + ' queued';
    return base;
  }

  function sxReal() { return (SX.rows || []).filter(function (s) { return !sxKeepWarm(s); }); }
  function byUpdated(a, b) { return sxTime(b.modified) - sxTime(a.modified); }
  // visibleSessions: Updated is every row by its last update; Opened is what is alive or was opened
  // in the last 7 days, newest first; Pinned is the pins.
  function sxVisible() {
    var real = sxReal();
    if (SX.clock === 'opened') {
      var week = Date.now() - 7 * 86400000;
      return real.filter(function (s) { if (s.alive) return true; var t = sxTime(s.created) || sxTime(s.modified); return t > 0 && t >= week; })
        .sort(function (a, b) { return sxTime(b.created) - sxTime(a.created); });
    }
    if (SX.clock === 'pinned') return real.filter(function (s) { return !!s.pinned; }).sort(byUpdated);
    return real.slice().sort(byUpdated);
  }
  // Two rows with one name are almost always a fork and its parent: those rows say when each opened.
  function sxAmbiguous(rows) {
    var seen = {}, dupes = {};
    rows.forEach(function (s) { var k = sxTitle(s); if (seen[k]) dupes[k] = true; else seen[k] = true; });
    return dupes;
  }
  function sxDropped() {
    var d = SX.dropped || {}, parts = [];
    var age = Math.max(0, Number(d.age) || 0), cap = Math.max(0, Number(d.limit) || 0), big = Math.max(0, Number(d.oversized) || 0);
    if (age) parts.push(age + ' older than 7 days');
    if (cap) parts.push(cap + ' over the cap');
    if (big) parts.push(big + ' too large');
    return { age: age, summary: parts.length ? parts.join(' · ') + ' not shown' : '' };
  }
  function sxQueryActive() { return SX.q.trim().length >= 2; }

  function sxDetailLine(vis) {
    if (sxQueryActive()) return SX.searching ? 'Looking up…' : 'Lookup across Claude, Codex, and Cursor';
    if (SX.loading) return vis.length ? 'Refreshing…' : 'Claude · Codex · Cursor · reading the last 7 days…';
    if (SX.error) return SX.error;
    if (!vis.length) return 'No sessions';
    if (SX.clock === 'opened') return 'Claude · Codex · Cursor · opened in last 7 days';
    if (SX.clock === 'pinned') return 'Claude · Codex · Cursor · pinned';
    var dropped = sxDropped().summary;
    return dropped ? 'Last 7 days · ' + dropped : 'Claude · Codex · Cursor · updated in last 7 days';
  }
  function sxStats(vis) {
    if (!vis.length && SX.loading && !sxQueryActive()) return [['–', 'ON DISK'], ['–', 'WAITING'], ['–', 'PINNED']];
    if (!vis.length) return [];
    return [[vis.length, 'ON DISK'], [vis.filter(sxNeedsPerson).length, 'WAITING'], [vis.filter(function (s) { return !!s.pinned; }).length, 'PINNED']];
  }
  function sxEmptyCopy() {
    if (SX.clock === 'opened') return 'No sessions opened in the last 7 days. Pins are under Pinned.';
    if (SX.clock === 'pinned') return 'No pinned sessions. Star Claude Desktop chats, pin Cursor chats, or pin Codex/ChatGPT threads to see them here.';
    var d = sxDropped();
    if (d.summary && d.age > 0) return 'No sessions updated on this Mac in the last 7 days. ' + d.summary.replace(/ not shown$/, '') + '. Search to find them.';
    return 'No Claude, Codex, or Cursor sessions updated on this Mac in the last 7 days.';
  }
  function sxEmpty(text) { return '<div class="cx-list"><p class="cx-empty">' + esc(text) + '</p></div>'; }

  // The hero, the view switch and the clock: painted on every change so the counts never lag the list.
  function paintSessionsHero() {
    var hero = $('sessions-hero'), views = $('sessions-views');
    if (!hero || !views) return;
    var view = SX.view, vis = SX.rows ? sxVisible() : [];
    var detail = view === 'cost' ? 'What COS itself used, on top of your sessions' : view === 'usage' ? 'Token usage and estimated API value' : sxDetailLine(vis);
    var stats = view === 'sessions' ? sxStats(vis) : [];
    var busy = view === 'sessions' ? SX.loading : SX.usageLoading;
    hero.innerHTML = '<span class="cx-glyph"><svg class="icon"><use href="#i-sessions"/></svg></span>' +
      // 7.0.33 A5: the heading names the view the top bar names (Usage, COS cost), not the place, so the page has one name.
      '<div class="cx-hero-text"><h1 class="cx-title">' + esc(SX_VIEWS[view] || 'Sessions') + '</h1><p class="cx-detail-line">' + esc(detail) + liveHeroNote(view) + '</p></div>' +
      // Anand slide 18: the header's one Refresh icon (control.css .pg-refresh). On Usage it reads usage and plans.
      '<div class="cx-actions"><button type="button" class="cx-btn quiet pg-refresh" data-sx="refresh" aria-label="' + (view === 'usage' ? 'Refresh usage and plans' : 'Refresh') + '" title="' + (view === 'usage' ? 'Refresh usage and plans' : 'Refresh') + '"' + (busy ? ' disabled' : '') + '><svg class="icon" aria-hidden="true"><use href="#i-refresh"/></svg></button></div>' +
      (stats.length ? '<div class="cx-stats">' + stats.map(function (s) { return '<span class="cx-stat"><b>' + esc(typeof s[0] === 'number' ? s[0].toLocaleString() : s[0]) + '</b><span>' + s[1] + '</span></span>'; }).join('') + '</div>' : '');
    var split = $('sessions-split'), usage = $('sessions-usage');
    if (split) split.classList.toggle('hidden', view !== 'sessions');
    if (usage) usage.classList.toggle('hidden', view === 'sessions');
    hero.classList.toggle('sx-hero-list', view === 'sessions');   // Anand slides 15 and 16 (panes/sessions.css)
    sxPlaceViewPicker();
    sxFrameSync();
  }
  // 7.0.23 (step 1 of the chat-style Sessions, DESIGN_PLAN v2 "The frame"): while Sessions shows its list and reader,
  // html.sx-frame makes the page one screen, never taller: the app shell is the visible box (--vv-top, --vv-h from
  // viewportFit, the same kit kb-chat uses), and the rail, the list and the reader's body each scroll by themselves, with
  // the reply area fixed at the bottom of the reader (panes/sessions.css). Usage shares the touch workspace scroller.
  // Layout, not a proven fix for the 20:16 report: the frame reports where the rail, the list and the reply box sit
  // against the visible area (sxFrameCrumb).
  function sxFrameSync() {
    // Never while the sign-in gate shows (the shell is hidden): the gate must scroll like a page.
    var de = document.documentElement, shell = $('app-shell'), on = state.pane === 'sessions' && SX.view === 'sessions' && !(shell && shell.classList.contains('hidden'));
    if (de && de.classList) {
      de.classList.toggle('sx-frame', on);
      de.classList.toggle('sx-usage-page', state.pane === 'sessions' && SX.view === 'usage');
    }
    if (on) {
      sxFrameHook();
      // A deep link into a reader can switch away from Usage after the route first paints.
      if (de && de.classList.contains('pg-frame')) pgFrameSync();
    }
    return on;
  }
  // 7.0.31 hotfix (Miles 17:25, the open Duo): the message reader in its own frame from 600 px. html.rd-frame makes the
  // page one screen, as Sessions' frame does (panes/cos-chat.css): the app shell is the visible box (--vv-top, --vv-h
  // from viewportFit, which falls back to innerHeight when the visual viewport reads 0 or less), and the reader scrolls
  // in the workspace under the navigation bar, with Reply pinned to its bottom. Before, the reader was the document: its Reply stuck to the
  // document's scrollport and the rail was 100dvh, so when Safari's viewport went stale after folds (his Duo reported
  // visual viewport heights of 0 and -33554432 from 17:17 to 17:24) both ended mid-screen and the message drew below
  // them. Below 600 px (phones, the folded Duo's side rail) the reader is unchanged; the CSS is gated the same way, so a
  // class left on across a fold does nothing there. A message's image (#/messages/m/<no>/a/<id>) has no Reply: no frame.
  function rdFrameOn(r) {
    var shell = $('app-shell'), wide = !!(window.matchMedia && window.matchMedia('(min-width: 600px)').matches);
    return !!(r && r.pane === 'messages' && r.args && r.args[0] === 'm' && r.args.length === 2 && wide && !(shell && shell.classList.contains('hidden')));
  }
  // F1 (Miles 2026-11-14 07:14, the open Duo: "our setting rail when opened [has] the same scrolling beyond the container
  // height issue"): Settings in the reader's frame. His rows: the keyboard closed on Today at 13:07:41Z and the visual
  // viewport read height 0 from then on (Safari's stranded view). Settings scrolls the page and the rail is sticky to
  // the layout viewport, which that view has left, so the rail ended a quarter of the way down with its last items at
  // the top. html.pg-frame makes the page one screen (app.css): the app shell is the visible box (--vv-top, --vv-h from
  // viewportFit, which falls back to innerHeight when the reading is bad), Settings scrolls in the workspace and the
  // rail is a static column, as on Sessions and the message reader. The 7.0.55 candidate below also frames Today
  // and the folded short-screen rail; tall phones and fine pointers keep the page. Panes are own keys only.
  // 7.0.55 candidate: bounded migration. Today has no page-scroll restoration; Settings already used this frame.
  // COS thread/Focus, the session reader, COS cost and message readers keep their own ownership. Work/Meetings/Speakers still
  // restore window scroll explicitly; no blanket pane opt-in. These exact viewport gates are paired with app.css.
  var PG_FRAME_PANES = { today: 1, settings: 1 };
  var PG_FRAME_WIDE = '(min-width: 600px) and (pointer: coarse)';
  // auto: the last scroll was ours (a restore) or the browser's clamp of it, so nothing re-captures until he moves again
  // (a touch, wheel, key or pointer). touching / lastTouchEnd / lastScroll: a fold with a finger down or during a fling
  // skips the restore, so it never fights his own motion (F1 12:48; Codex 12:5x).
  var PG_PLACE = { key: '', width: 0, a: null, seq: 0, pending: false, hooked: false, auto: false, touching: false, flinging: false, lastFling: 0 };
  // A fling: from the finger lifting, a chain of his scrolls with no gap of PG_SCROLLING_MS or more (Codex 12:5x: no cap
  // on its length; a long fling is still his). It ends at the first gap, so a scroll the browser makes for a later fold is
  // never taken for one. Our restore's scrolls (auto) never extend it.
  var PG_SCROLLING_MS = 150;
  function pgFrameViewport() { return !!(window.matchMedia && (window.matchMedia(PG_FRAME_WIDE).matches || (typeof sideRail === 'function' && sideRail()))); }
  // The route allowlist excludes COS/Focus. Do not test a stale focus class: focusSync clears it after route() frames Today.
  function pgScrollPane(r) {
    return Object.prototype.hasOwnProperty.call(PG_FRAME_PANES, r.pane) ||
      (r.pane === 'sessions' && document.documentElement.classList.contains('sx-usage-page'));
  }
  function pgFrameOn(r) {
    var shell = $('app-shell'), de = document.documentElement;
    return !!(r && pgScrollPane(r) && pgFrameViewport() &&
      !(shell && shell.classList && shell.classList.contains('hidden')) &&
      !(de && de.classList && (de.classList.contains('sx-frame') || de.classList.contains('rd-frame'))));
  }
  function pgPlaceKey(r) { return r ? r.pane + '|' + (r.args || []).join('|') : ''; }
  function pgPlaceDrop() { PG_PLACE.seq++; PG_PLACE.pending = false; PG_PLACE.a = null; PG_PLACE.key = ''; PG_PLACE.auto = false; }
  function pgPlaceTop(framed) {
    var ws = $('workspace');
    if (framed && ws && ws.getBoundingClientRect) return ws.getBoundingClientRect().top;
    var top = 0;
    ['.topbar', '.navbar'].forEach(function (sel) {
      var e = document.querySelector(sel), cs = e && getComputedStyle(e), b = e && e.getBoundingClientRect();
      if (b && cs.display !== 'none' && (cs.position === 'sticky' || cs.position === 'fixed')) top = Math.max(top, b.bottom);
    });
    return top;
  }
  function pgPlaceRect(a) {
    if (!a || !a.node || a.node.isConnected === false) return null;
    if (a.text && typeof rdPosRect === 'function') return rdPosRect(a.node, a.offset);
    return a.node.getBoundingClientRect ? a.node.getBoundingClientRect() : null;
  }
  // Remember a live text/element anchor while he scrolls, BEFORE a width change reflows it. Never persist raw offsets
  // across panes. A replaced/disconnected anchor is discarded rather than restoring an old page position or bottom.
  // W1 (F1 12:48: at 1019 the anchor came from Today's right column, which stacks BELOW Running at 449, so the fold back
  // clamped to the bottom): the main column first (the left point down the whole band, then the centre); a probe takes
  // the element actually there (elementFromPoint), and a caret only when its text is inside that element and its
  // character crosses the probe line; never a container taller than half the visible box (the columns, the pane).
  function pgPlaceCapture(r, framed) {
    var ws = $('workspace'), pane = $('pane-' + r.pane), top = pgPlaceTop(framed);
    if (!ws || !pane || !pane.getBoundingClientRect) return null;
    if ((framed ? ws.scrollTop : window.scrollY || 0) <= 2) return { key: pgPlaceKey(r), atTop: true };
    var b = pane.getBoundingClientRect(), xs = [b.left + 12, b.left + b.width / 2];
    var visH = framed && ws.getBoundingClientRect ? ws.getBoundingClientRect().height : (window.innerHeight || 0) - top;
    for (var i = 0; i < xs.length; i++) {
      for (var dy = 4; dy <= 64; dy += 12) {
        var y = top + dy, h = document.elementFromPoint ? document.elementFromPoint(xs[i], y) : null;
        if (!h || h === pane || !pane.contains(h)) continue;
        if (h.closest && h.closest('input,textarea,[contenteditable]')) continue;
        var a = null, hit = document.caretRangeFromPoint ? document.caretRangeFromPoint(xs[i], y) : null, n = hit && hit.startContainer;
        if (n && n.nodeType === 3 && h.contains(n)) {
          var t = { key: pgPlaceKey(r), node: n, text: true, offset: hit.startOffset }, tr = pgPlaceRect(t);
          if (tr && tr.height > 0 && tr.top <= y && tr.top + tr.height >= y - 2) a = t;
        }
        if (!a) { var hr = h.getBoundingClientRect ? h.getBoundingClientRect() : null; if (hr && hr.height > 0 && !(visH > 0 && hr.height > visH / 2)) a = { key: pgPlaceKey(r), node: h }; }
        var rect = pgPlaceRect(a);
        if (rect && rect.height > 0) { a.dy = rect.top - top; return a; }
      }
    }
    return { key: pgPlaceKey(r), node: pane, dy: b.top - top };
  }
  function pgPlaceApply(a, framed) {
    var r = parseRoute(), ws = $('workspace'), de = document.documentElement, shell = $('app-shell');
    if (shell && shell.classList && shell.classList.contains('hidden')) return false;
    if (de && de.classList && (de.classList.contains('sx-frame') || de.classList.contains('rd-frame'))) return false;
    if (!a || !ws || a.key !== pgPlaceKey(r) || !pgScrollPane(r)) return false;
    if (a.atTop) { if (framed) ws.scrollTop = 0; else window.scrollTo(0, 0); return true; }
    var rect = pgPlaceRect(a); if (!rect) return false;
    var delta = Math.round(rect.top - pgPlaceTop(framed) - a.dy);
    if (framed) ws.scrollTop += delta; else window.scrollBy(0, delta);
    return true;
  }
  function pgPlaceRemember() {
    if (PG_PLACE.pending || PG_PLACE.auto) return;   // our restore, or the browser clamping it, is not his place
    var r = parseRoute();
    if (r && pgScrollPane(r) && PG_PLACE.key === pgPlaceKey(r)) PG_PLACE.a = pgPlaceCapture(r, pgFrameApplies());
  }
  function pgPlaceHook() {
    if (PG_PLACE.hooked || !window.addEventListener || !document.addEventListener) return;
    PG_PLACE.hooked = true;
    document.addEventListener('scroll', function () {
      if (PG_PLACE.flinging) { var t = Date.now(); if (PG_PLACE.auto || t - PG_PLACE.lastFling >= PG_SCROLLING_MS) PG_PLACE.flinging = false; else PG_PLACE.lastFling = t; }
      pgPlaceRemember();
    }, { capture: true, passive: true });
    // A new deliberate gesture supersedes a queued fold restoration. Its next scroll becomes the fresh anchor.
    ['touchstart', 'wheel', 'keydown', 'pointerdown'].forEach(function (name) { document.addEventListener(name, function () {
      PG_PLACE.auto = false;
      if (name === 'touchstart') PG_PLACE.touching = true;
      if (PG_PLACE.pending) { PG_PLACE.seq++; PG_PLACE.pending = false; PG_PLACE.a = null; }
    }, { capture: true, passive: true }); });
    // Lifting one of two fingers leaves him touching (Codex 13:0x): only the last lift ends the touch and starts a fling.
    ['touchend', 'touchcancel'].forEach(function (name) { document.addEventListener(name, function (e) {
      var left = e && e.touches && typeof e.touches.length === 'number' ? e.touches.length : 0;
      PG_PLACE.touching = left > 0;
      if (!left) { PG_PLACE.flinging = true; PG_PLACE.lastFling = Date.now(); }
    }, { capture: true, passive: true }); });
    window.addEventListener('resize', function () { pgFrameSync(); });
    window.addEventListener('orientationchange', function () { pgFrameSync(); });
    window.addEventListener('pageshow', function () { pgFrameSync(); });
  }
  function pgFrameSync(r) {
    r = r || parseRoute();
    var de = document.documentElement, on = pgFrameOn(r), was = !!(de && de.classList && de.classList.contains('pg-frame'));
    var key = pgPlaceKey(r), same = key === PG_PLACE.key, width = window.innerWidth || (de && de.clientWidth) || 0;
    var moving = same && (on || was) && (on !== was || width !== PG_PLACE.width);
    // A finger down, or a fling still moving the page (a scroll in the last 150 ms within a second of lifting it): his own
    // motion owns the place, so no restore is queued (it would fight him).
    var inMotion = PG_PLACE.touching || (PG_PLACE.flinging && Date.now() - PG_PLACE.lastFling < PG_SCROLLING_MS);
    var anchor = moving && !inMotion ? PG_PLACE.a || pgPlaceCapture(r, was) : null;
    if (moving && inMotion) { PG_PLACE.seq++; PG_PLACE.pending = false; PG_PLACE.a = null; moving = false; }
    if (anchor) PG_PLACE.a = anchor;   // kept across the round trip: a clamped restore must not replace it
    if (!same) { pgPlaceDrop(); PG_PLACE.key = key; }
    PG_PLACE.width = width;
    if (de && de.classList) de.classList.toggle('pg-frame', on);
    pgPlaceHook();
    if (on) { pgFrameHook(); if (!was) pgFrameCrumb('open'); }
    if (on && typeof lrFit === 'function') lrFit(); // existing viewportFit rejects height 0 and resets stranded top to 0
    if (on && typeof barShow === 'function') { barShow($('topbar')); lastY = 0; }
    if (moving) {
      var seq = ++PG_PLACE.seq; PG_PLACE.pending = true;
      if (on) window.scrollTo(0, 0);
      requestAnimationFrame(function () {
        if (seq !== PG_PLACE.seq) return;
        PG_PLACE.pending = false;
        if (key !== pgPlaceKey(parseRoute()) || pgFrameOn(parseRoute()) !== on) return;
        // Ours, and the browser's clamp of it, are not his place: the anchor stays until he moves (auto, cleared by a gesture).
        if (pgPlaceApply(anchor, on)) PG_PLACE.auto = true;
      });
    } else pgPlaceRemember();
    return on;
  }
  // One numbers-only web.layout row (pg-frame) when the frame comes on and after the keyboard closes (the trigger at
  // 13:07:41Z), at most 8 a page: whether the frame applied (the rail static), the reading (fb: bad), the rail's and the
  // shell's edges, the page's height and scroll (one screen and 0 when framed) and the workspace's. On his phone it tells
  // whether the one-screen page was in force when a rail is reported mid-screen.
  var PG_FRAME_LOG = { n: 0, hooked: false }, PG_FRAME_MAX = 8;
  function pgFrameCrumb(why) {
    if (PG_FRAME_LOG.n >= PG_FRAME_MAX || !document.documentElement.classList.contains('pg-frame') || typeof layoutCrumb !== 'function') return false;
    try {
      var v = viewportFit(), rail = document.querySelector('.rail'), ws = $('workspace'), shell = $('app-shell'), se = document.scrollingElement || document.documentElement;
      var rr = rail && rail.getBoundingClientRect ? rail.getBoundingClientRect() : null, sr = shell && shell.getBoundingClientRect ? shell.getBoundingClientRect() : null;
      var out = { why: String(why || '').slice(0, 24), fb: !!v.bad, framed: !!(rail && window.getComputedStyle && getComputedStyle(rail).position === 'static'),
        boxT: v.top, boxB: v.top + v.height, railT: rr ? rr.top : -1, railB: rr ? rr.bottom : -1, shellT: sr ? sr.top : -1, shellB: sr ? sr.bottom : -1,
        docH: se ? se.scrollHeight : -1, pageY: window.scrollY || 0, wsY: ws ? ws.scrollTop : -1, wsH: ws ? ws.scrollHeight : -1 };
      if (layoutCrumb('pg-frame', out)) { PG_FRAME_LOG.n++; return true; }
    } catch (_e) { /* a report never stops the page */ }
    return false;
  }
  // The frame applies on wide touch screens and the folded short-screen rail only. Tall phones and fine pointers
  // keep page scrolling; this predicate and both CSS gates use width/screen shape, never keyboard-sensitive height.
  function pgFrameApplies() {
    var de = document.documentElement;
    return !!(de && de.classList && de.classList.contains('pg-frame') && pgFrameViewport());
  }
  function pgFrameHook() {
    if (PG_FRAME_LOG.hooked || !window.COSWeb || typeof window.COSWeb.onKeyboard !== 'function') return;
    PG_FRAME_LOG.hooked = true;
    window.COSWeb.onKeyboard(function (what) {
      if (what === 'after') pgFrameCrumb('kb-after');
      // The keyboard up in a framed pane: the field he tapped is brought into the workspace's view, 'nearest', so a field
      // already in view moves nothing. Safari's own pan moves the visual viewport, not a scroller inside the page.
      if ((what === 'open' || what === 'move') && pgFrameApplies()) {
        var f = document.activeElement, ws = $('workspace');
        if (f && ws && f !== document.body && ws.contains(f) && f.scrollIntoView) requestAnimationFrame(function () { if (document.activeElement === f) f.scrollIntoView({ block: 'nearest' }); });
      }
    });
  }
  var RD_FRAME = { hooked: false, n: 0 };
  function rdFrameSync(r) {
    var route = r || parseRoute(), de = document.documentElement, on = rdFrameOn(route);
    if (de && de.classList) {
      de.classList.toggle('rd-frame', on);
      var shell = $('app-shell');
      var section = route && route.args && route.args[0];
      var splitChat = section === 'cos' && window.matchMedia && window.matchMedia('(min-width: 860px)').matches;
      de.classList.toggle('messages-inbox', !!(shell && !shell.classList.contains('hidden') && route && route.pane === 'messages' &&
        (!section || section === 'all' || section === 'archive' || splitChat)));
      de.classList.toggle('messages-reading', !!(route && route.pane === 'messages' && route.args &&
        (route.args[0] === 'cos' || (route.args[0] === 'm' && route.args.length === 2)) && shell && !shell.classList.contains('hidden')));
    }
    if (!RD_FRAME.hooked && window.matchMedia) {
      RD_FRAME.hooked = true;
      ['(min-width: 600px)', '(min-width: 860px)'].forEach(function (query) {
        var mq = window.matchMedia(query);
        var sync = function () { rdFrameSync(); };
        if (mq && mq.addEventListener) mq.addEventListener('change', sync); else if (mq && mq.addListener) mq.addListener(sync);
      });
    }
    rdPosHook();
    // A different message just opened: its place is its top until he scrolls. (This also runs when the width crosses
    // 600 px; the same message then keeps its anchor and its pending restore.)
    if (window.requestAnimationFrame) window.requestAnimationFrame(function () {
      var cx = rdPosReader(), key = cx ? cx.getAttribute('data-reader-key') : '';
      if (!RD_POS.a || RD_POS.a.key !== key) { RD_POS.pending = false; rdPosCapture(); }
    });
    if (route && route.pane === 'messages' && route.args && route.args[0] === 'm' && route.args.length === 2 && window.requestAnimationFrame) window.requestAnimationFrame(function () { rdFrameCrumb('open'); });
    return on;
  }
  // One report per message reader opened, at any width, at most 8 a page load (numbers only; lead 17:48): whether the frame
  // is on, the visible box viewportFit uses, the reader's box (top, bottom, height), the workspace's height and content height (the frame's scroller), Reply's top
  // and bottom, the document's height and scroll, and 100dvh. layoutCrumb adds innerWidth and innerHeight and the visual
  // viewport's height, top and scale, so a pan like 17:25's (top about 409) shows in the same row. The 17:25 frame could
  // not be measured; the next one will be.
  function rdFrameCrumb(why) {
    if (RD_FRAME.n >= 8 || typeof layoutCrumb !== 'function') return false;
    try {
      var v = viewportFit(), f = document.querySelector('#pane-messages .cx-reply-form'), cx = document.querySelector('#pane-messages > .cx'), ws = $('workspace');
      var fr = f && f.getBoundingClientRect ? f.getBoundingClientRect() : null, cr = cx && cx.getBoundingClientRect ? cx.getBoundingClientRect() : null;
      var se = document.scrollingElement || document.documentElement;
      var out = { why: String(why || '').slice(0, 24), frame: !!(document.documentElement.classList && document.documentElement.classList.contains('rd-frame')), fb: !!v.bad,
        boxT: v.top, boxB: v.top + v.height, rdT: cr ? cr.top : -1, rdB: cr ? cr.bottom : -1, rdH: cx ? cx.clientHeight : -1, wsH: ws ? ws.clientHeight : -1, wsSH: ws ? ws.scrollHeight : -1,
        replyT: fr ? fr.top : -1, replyB: fr ? fr.bottom : -1, docH: se ? se.scrollHeight : -1, sy: window.scrollY || 0, dvh: typeof lrProbe === 'function' ? lrProbe('height:100dvh', 'h') : null };
      if (layoutCrumb('reader', out)) { RD_FRAME.n++; return true; }
    } catch (_e) { /* a report never stops the page */ }
    return false;
  }
  // 7.0.31 (Q1 FIX FIRST, lead 20:41): ONE job. A fold or an unfold that crosses 600 px switches the message between the
  // page's scroll (under 600) and the frame's workspace (600 and up), and the new scroller would open at the top. So the
  // page keeps an anchor, the character at the top of the reading area, read as he scrolls, and applies it ONCE after a
  // switch: when no finger is down and the scroll has been still for RD_POS_STILL_MS. If he scrolls on purpose first (a
  // touch that moves, the wheel, a key), his scroll wins and the anchor is dropped. Nothing else moves the text: no
  // other resize, no keyboard, no card or notice. Under 600 px with no switch, the reader is 7.0.30's.
  var RD_POS_STILL_MS = 300, RD_POS_MOVE_PX = 10;
  var RD_POS = { a: null, mode: '', pending: false, timer: 0, touching: false, ty: 0, moved: false, scrollAt: 0, queued: false, hooked: false };
  function rdPosReader() {
    var r = parseRoute();
    return r && r.pane === 'messages' && r.args && r.args[0] === 'm' && r.args.length === 2 ? document.querySelector('#pane-messages > .cx[data-reader-key]') : null;
  }
  function rdPosMode() { var ws = $('workspace'); return ws && getComputedStyle(ws).overflowY === 'auto' ? 'frame' : 'page'; }
  // The top of the reading area: the workspace's top in the frame; on the page, below the pinned top bar.
  function rdPosTop(mode) {
    if (mode === 'frame') return $('workspace').getBoundingClientRect().top;
    var t = 0;
    ['.topbar', '.navbar'].forEach(function (sel) {
      var e = document.querySelector(sel), st = e && getComputedStyle(e), r = e && e.getBoundingClientRect();
      if (e && st.display !== 'none' && r.height > 0 && r.bottom > 0 && (st.position === 'sticky' || st.position === 'fixed')) t = Math.max(t, r.bottom);
    });
    return t;
  }
  // One character's line box (a collapsed range has none in every engine).
  function rdPosRect(node, offset) {
    var len = node && node.nodeValue ? node.nodeValue.length : 0;
    if (!len) return null;
    var rg = document.createRange(), at = Math.min(offset, len - 1);
    rg.setStart(node, at); rg.setEnd(node, at + 1);
    var r = rg.getBoundingClientRect();
    return r.height || r.width ? r : null;
  }
  function rdPosCapture() {
    var cx = rdPosReader();
    if (!cx) { RD_POS.a = null; RD_POS.mode = ''; return null; }
    var mode = rdPosMode(), top = rdPosTop(mode), key = cx.getAttribute('data-reader-key');
    RD_POS.mode = mode;
    if ((mode === 'frame' ? $('workspace').scrollTop : window.scrollY || 0) <= 2) return (RD_POS.a = { key: key, atTop: true });
    var c = cx.getBoundingClientRect(), body = cx.querySelector('.cx-said.cos .cx-card-body'), xs = [c.left + 8, c.left + c.width / 2];
    if (body) xs.unshift(body.getBoundingClientRect().left + 6);
    for (var dy = 2; dy <= 62; dy += 12) {
      for (var i = 0; i < xs.length; i++) {
        var hit = document.caretRangeFromPoint ? document.caretRangeFromPoint(xs[i], top + dy) : null, n = hit && hit.startContainer;
        if (!n || n.nodeType !== 3 || !cx.contains(n) || n.parentElement.closest('.cx-reply-form, .cx-reply-dock')) continue;
        var r = rdPosRect(n, hit.startOffset);
        if (r) return (RD_POS.a = { key: key, node: n, offset: hit.startOffset, dy: r.top - top });
      }
    }
    return null;
  }
  function rdPosApply() {
    var cx = rdPosReader(), a = RD_POS.a, mode = rdPosMode(), ws = $('workspace');
    RD_POS.mode = mode;
    if (!cx || !a || a.key !== cx.getAttribute('data-reader-key')) return false;
    if (a.atTop) { if (mode === 'frame') ws.scrollTop = 0; else window.scrollTo(0, 0); return true; }
    var r = a.node.isConnected ? rdPosRect(a.node, a.offset) : null;
    if (!r) return false;
    var want = Math.round(r.top - rdPosTop(mode) - a.dy);
    if (mode === 'frame') ws.scrollTop += want; else window.scrollBy(0, want);
    return true;
  }
  // The scroller changed under him: wait for no finger and a still scroll, then apply once; his own scroll drops it.
  function rdPosTick() {
    RD_POS.timer = 0;
    if (!RD_POS.pending) return;
    if (RD_POS.moved) { RD_POS.pending = false; rdPosCapture(); return; }
    if (RD_POS.touching || Date.now() - RD_POS.scrollAt < RD_POS_STILL_MS) { RD_POS.timer = setTimeout(rdPosTick, 80); return; }
    RD_POS.pending = false;
    rdPosApply();
  }
  function rdPosCheck() {
    var mode = rdPosReader() ? rdPosMode() : '';
    if (!mode || !RD_POS.mode || mode === RD_POS.mode || RD_POS.pending) return;
    RD_POS.pending = true; RD_POS.moved = false;
    if (!RD_POS.timer) RD_POS.timer = setTimeout(rdPosTick, 80);
  }
  function rdPosHook() {
    if (RD_POS.hooked || !document.addEventListener) return;
    RD_POS.hooked = true;
    var o = { capture: true, passive: true };
    document.addEventListener('scroll', function () {
      RD_POS.scrollAt = Date.now();
      if (!rdPosReader()) return;
      rdPosCheck();
      if (RD_POS.pending || RD_POS.queued) return;
      RD_POS.queued = true;
      requestAnimationFrame(function () { RD_POS.queued = false; rdPosCheck(); if (!RD_POS.pending) rdPosCapture(); });
    }, o);
    window.addEventListener('resize', rdPosCheck);
    document.addEventListener('touchstart', function (e) { RD_POS.touching = true; RD_POS.ty = e.touches && e.touches[0] ? e.touches[0].clientY : 0; }, o);
    document.addEventListener('touchmove', function (e) { var y = e.touches && e.touches[0] ? e.touches[0].clientY : RD_POS.ty; if (RD_POS.pending && Math.abs(y - RD_POS.ty) > RD_POS_MOVE_PX) RD_POS.moved = true; }, o);
    ['touchend', 'touchcancel'].forEach(function (t) { document.addEventListener(t, function () { RD_POS.touching = false; }, o); });
    ['wheel', 'keydown'].forEach(function (t) { document.addEventListener(t, function () { if (RD_POS.pending) RD_POS.moved = true; }, o); });
  }
  // Where the frame's parts sit against the VISIBLE area (step 1's position report, lead 23:00): on a reader's open, and
  // KB_AFTER_MS after an on-screen keyboard closes while the frame is on. The visible area is viewportFit's box (a
  // visible height under 80 px is no reading, so it is innerHeight from 0, and fb says so) and, across, visualViewport's
  // offsetLeft and width. For the rail, the list, the reader and the reply box: their top, bottom, left and right in
  // the same coordinates, and whether each lies inside the visible area (railIn, listIn, replyIn: within 1 px on every
  // side; a part that is not shown reads -1 and false). Numbers and fixed labels only, at most SX_FRAME_MAX a page load.
  var SX_FRAME_MAX = 8, SX_FRAME = { n: 0, hooked: false };
  function sxFrameCrumb(why) {
    if (SX_FRAME.n >= SX_FRAME_MAX || !document.documentElement.classList.contains('sx-frame') || typeof layoutCrumb !== 'function') return false;
    try {
      var v = viewportFit(), vv = window.visualViewport, iw = window.innerWidth || 0;
      var left = vv && !v.bad && typeof vv.offsetLeft === 'number' ? vv.offsetLeft : 0;
      var width = vv && !v.bad && vv.width > 0 ? vv.width : iw;
      var box = { t: v.top, b: v.top + v.height, l: left, r: left + width };
      var out = { why: String(why || '').slice(0, 24), fb: !!v.bad, boxT: box.t, boxB: box.b, boxL: box.l, boxR: box.r };
      var part = function (name, el) {
        var r = el && el.getBoundingClientRect && el.offsetParent !== null ? el.getBoundingClientRect() : null;
        var shown = !!(r && r.width > 0 && r.height > 0);
        out[name + 'T'] = shown ? r.top : -1; out[name + 'B'] = shown ? r.bottom : -1; out[name + 'L'] = shown ? r.left : -1; out[name + 'R'] = shown ? r.right : -1;
        out[name + 'In'] = shown && r.top >= box.t - 1 && r.bottom <= box.b + 1 && r.left >= box.l - 1 && r.right <= box.r + 1;
      };
      part('rail', document.querySelector('.rail'));
      part('list', $('sessions-list-col'));
      part('rd', $('session-reader'));
      part('reply', $('session-form'));
      if (layoutCrumb('sx-frame', out)) { SX_FRAME.n++; return true; }
    } catch (_e) { /* a report never stops the page */ }
    return false;
  }
  // The keyboard's after-close moment (app.js lrAfter, KB_AFTER_MS), heard once, reported while the frame is on.
  function sxFrameHook() {
    if (SX_FRAME.hooked || !window.COSWeb || typeof window.COSWeb.onKeyboard !== 'function') return;
    SX_FRAME.hooked = true;
    window.COSWeb.onKeyboard(function (what) { if (what === 'after') sxFrameCrumb('kb-after'); });
  }
  // "Go to the question" (Q1 23:40): shown in the dock while the session's question cards have something and the end of
  // the conversation, where they are, is out of view (the person scrolled up). Read on the body's scroll, its size
  // changes and the cards' redraws.
  function sxGoQuestionPaint() {
    if (typeof sxDockApply === 'function') sxDockApply();   // a question card came or went
    var line = $('session-goq'), body = $('session-body'), q = $('session-questions');
    if (!line) return false;
    var has = !!(q && q.children && q.children.length && String(q.textContent || '').trim());
    var hidden = false;
    if (has && body && body.getBoundingClientRect && q.getBoundingClientRect) hidden = q.getBoundingClientRect().top >= body.getBoundingClientRect().bottom - 8;
    var show = has && hidden && document.documentElement.classList.contains('sx-frame');
    // Its place: just above the dock, whatever the dock's height is now (the reader holds it in --sx-dock-h).
    var dock = $('session-dock'), rd = line.parentElement;
    if (show && dock && rd && rd.style && dock.getBoundingClientRect) rd.style.setProperty('--sx-dock-h', Math.round(dock.getBoundingClientRect().height) + 'px');
    line.hidden = !show;
    return show;
  }
  // The reader's own scroll (#session-body); the window's only where the frame is off.
  // What mounts after the first paint (the session's question cards, the queue, the activity, image previews) changes
  // the body's height and would leave it short of the end. So the body stays at the newest turn while its size or its
  // content changes, until the person scrolls it themself: a wheel, touch, pointer or key on the body within the last
  // SX_PIN_USER_MS, then a scroll that leaves the end by more than 4 px. A scroll the browser makes on its own (scroll
  // anchoring while turns and previews land) never counts. Two more passes (250 and 900 ms) cover a browser without
  // ResizeObserver.
  //
  // The build after 7.0.43 (folded reader item 4, lead 17:35, F1's scope): the pin has a second mode. 'question' holds
  // the top of this session's question card (#session-questions) at the top of the body, so he reads the question and its
  // first options instead of the card's end (the card is taller than the body at every size: 110 px folded, 265 to 270
  // px wider, against about 356 px). It is set only when the reader opens on a waiting question (openSession) or by Go to
  // the question; it holds through what mounts above the card until his own scroll, like 'newest'. A card that is gone
  // (answered) falls back to the newest line.
  var SX_NEWEST_AGAIN_MS = [250, 900], SX_PIN_USER_MS = 1000, SX_Q_GAP = 8, SX_OPEN_Q_MS = 4000;
  var SX_PIN = { body: null, ro: null, put: -1, userAt: 0, mode: 'newest' };
  function sxUnpin() { if (SX_PIN.ro) { try { SX_PIN.ro.disconnect(); } catch (_e) {} } SX_PIN.ro = null; SX_PIN.body = null; SX_PIN.mode = 'newest'; }
  // Where the question card's top sits in the body's scroll, or null when there is no card to show.
  function sxQuestionTop(body) {
    var q = $('session-questions');
    if (!q || !q.children || !q.children.length || !String(q.textContent || '').trim() || !q.getBoundingClientRect || !body.getBoundingClientRect) return null;
    return Math.max(0, Math.round(body.scrollTop + q.getBoundingClientRect().top - body.getBoundingClientRect().top - SX_Q_GAP));
  }
  // Put the body where the pin's mode says (the browser clamps to the end when the card fits).
  function sxPinApply(body) {
    var t = SX_PIN.mode === 'question' ? sxQuestionTop(body) : null;
    if (t === null) { SX_PIN.mode = 'newest'; t = body.scrollHeight; }
    body.scrollTop = t; SX_PIN.put = body.scrollTop;
  }
  // At open only (openSession): the card's first draw with a question in it, within SX_OPEN_Q_MS of opening and before
  // any touch of his on the body, lands on the card's top. Anything later says 'done' and moves nothing. true: it moved.
  function sxOpenOnQuestion(r, n) {
    if (!r || state.reading !== r || r.openQ !== 'pending') return false;
    if (Date.now() - r.openAt > SX_OPEN_Q_MS || SX_PIN.userAt >= r.openAt) { r.openQ = 'done'; return false; }
    if (n > 0) { r.openQ = 'done'; sxToQuestion(); return true; }
    return false;
  }
  function sxToNewest() { sxPinTo('newest'); }
  function sxToQuestion() { sxPinTo('question'); }
  function sxPinTo(mode) {
    var body = $('session-body');
    if (!(body && document.documentElement.classList.contains('sx-frame'))) { window.scrollTo(0, document.documentElement.scrollHeight); return; }
    var bottom = function () { sxPinApply(body); };
    if (SX_PIN.body !== body) {
      sxUnpin();
      SX_PIN.body = body;
      var touched = function () { SX_PIN.userAt = Date.now(); };
      ['wheel', 'touchstart', 'pointerdown', 'keydown'].forEach(function (t) { body.addEventListener(t, touched, { passive: true }); });
      body.addEventListener('scroll', sxGoQuestionPaint, { passive: true });
      // 7.0.29 ADD 3: reaching the end shows him what is there.
      body.addEventListener('scroll', function () { if (typeof sxMarkShown === 'function' && state.reading) sxMarkShown(state.reading); }, { passive: true });
      body.addEventListener('scroll', function () {
        if (SX_PIN.body !== body || Date.now() - SX_PIN.userAt > SX_PIN_USER_MS) return;
        // Held on the card: any scroll of his own of more than 4 px lets go, the end included. Held on the newest line:
        // a scroll of his own that leaves the end.
        if (Math.abs(body.scrollTop - SX_PIN.put) > 4 && (SX_PIN.mode === 'question' || body.scrollTop < body.scrollHeight - body.clientHeight - 4)) sxUnpin();
      }, { passive: true });
      if (typeof ResizeObserver === 'function') {
        // The body and everything in it (the note, the turns, Copy session, its note): any of them can grow.
        SX_PIN.ro = new ResizeObserver(function () { if (SX_PIN.body === body && body.isConnected) bottom(); sxGoQuestionPaint(); });
        SX_PIN.ro.observe(body);
        [].forEach.call(body.children, function (c) { SX_PIN.ro.observe(c); });
        // The dock too: files added to the reply box change its height, and Go to the question sits just above it.
        if ($('session-dock')) SX_PIN.ro.observe($('session-dock'));
      }
    }
    // The mode is set after a first pin's sxUnpin (which resets it), then applied at once.
    SX_PIN.mode = mode === 'question' ? 'question' : 'newest';
    bottom();
    SX_NEWEST_AGAIN_MS.forEach(function (ms) {
      setTimeout(function () { if (body.isConnected && SX_PIN.body === body) bottom(); }, ms);
    });
  }

  // 7.0.1: the hero's counts say when they are not live ("Reconnecting", "as of 2 min ago"); nothing without a stream.
  function liveHeroNote(view) {
    if (view !== 'sessions' || typeof liveSessionsNote !== 'function') return '';
    var n = liveSessionsNote();
    return '<span class="sx-live-note">' + (n ? ' · ' + esc(n) : '') + '</span>';
  }
  function loadSessions(force) {
    var r = parseRoute();
    var reading = r.pane === 'sessions' && r.args.length === 2;
    if (reading) SX.view = 'sessions';
    else if (r.pane === 'sessions') window.COSWeb.setCrumb(SX.view === 'sessions' ? '' : SX_VIEWS[SX.view]);
    paintSessionsHero();
    if (SX.view !== 'sessions') { renderUsageView(force === true); return Promise.resolve(); }
    if ((!reading || isTabRoute(r.args)) && $('sessions-plan-companion')) ensurePane('planRuler').then(function (p) {
      if (p && p.companion && SX.view === 'sessions' && state.pane === 'sessions' && !state.reading) p.companion();
    }, function () { /* The existing Usage tab also opens the plan comparison. */ });
    loadSessionHooks();
    if (force !== true && SX.rows && Date.now() - SX.loadedAt < 15000) { renderSessionGroups(); return Promise.resolve(); }
    // Paint the shared copy at once (Today usually fetched it) and refresh in place behind it.
    var cached = !SX.rows && sessionListCached();
    if (cached && cached.data && Array.isArray(cached.data.sessions)) {
      SX.rows = cached.data.sessions; SX.dropped = cached.data.dropped || null; SX.enabled = cached.data.enabled !== false;
      SX.loadedAt = cached.at;
      if (sxQueryActive()) SX.instant = sxInstant(SX.q);
      var fresh = force !== true && Date.now() - cached.at < 15000;
      SX.loading = !fresh;   // rows stay on screen; the header reads "Refreshing…" until the new list lands
      renderSessionGroups();
      if (fresh) return Promise.resolve();
    } else {
      SX.loading = true;
      renderSessionGroups();
    }
    return sessionList(force === true ? 0 : 15000).then(function (d) {
      SX.rows = (d && d.sessions) || [];
      SX.dropped = (d && d.dropped) || null;
      SX.enabled = !(d && d.enabled === false);
      SX.loading = false; SX.error = ''; SX.loadedAt = Date.now();
      state.sessions = SX.rows;
      if (sxQueryActive()) SX.instant = sxInstant(SX.q);
      renderSessionGroups();
      sxLoadOlder(force === true);
      if (typeof sxLoadFolders === 'function') sxLoadFolders(force === true);
    }).catch(function (err) {
      SX.loading = false;
      SX.error = (err && err.message) || 'Sessions did not load';
      renderSessionGroups();
    });
  }
  // The project most sessions share says nothing; name it only when a session differs (Today's rows).
  function usualProject() {
    var counts = {}, best = '', n = 0;
    state.sessions.forEach(function (s) { if (!s.project) return; counts[s.project] = (counts[s.project] || 0) + 1; if (counts[s.project] > n) { n = counts[s.project]; best = s.project; } });
    return best;
  }
  // The Ask sheet's compact row (⌘K recents and hits).
  function sessionRow(s, sub) {
    var key = splitSessionId(s.provider, s.session_id || s.id);
    var r = parseRoute();
    var selected = r.pane === 'sessions' && r.args[0] === key.provider && r.args[1] === key.id;
    var project = s.project && s.project !== usualProject() ? String(s.project).replace(/^-Users-[^-]+-/, '') : '';
    return '<button type="button" class="row" data-session="' + esc(key.provider) + '|' + esc(key.id) + '"' + (selected ? ' aria-selected="true"' : '') + '>' +
      '<span class="row-title">' + esc(sessionTitle(s)) + '</span>' +
      '<span class="row-side">' + esc(ago(s.last_activity_at || s.modified || s.created)) + '</span>' +
      '<span class="row-sub">' + badge(key.provider) + '<span class="clip">' + esc(sub || project) + '</span></span></button>';
  }
  // Control's row: glyph, title, a snippet on search hits, then badge · PINNED · state · Updated ·
  // Opened (twins only, amber) · workspace; a match chip and a chevron on the right.
  // ── the grouped list (7.0.23, step 2b-1 of the chat-style Sessions; DESIGN_PLAN v2 "The list", the 23:33 mock) ──
  // A row, full or compact. sxRow stays the one renderer: live updates (liveSessionRows) replace a row's root, the
  // element with data-session, with this; search draws its hits with it (a snippet and the Keyword or Meaning tag).
  // Line two is the session's observed status, then the project, in plain words with commas, alongside
  // "2 queued", Not sent, "Pinned in Claude" for an agent's own pin, and "Opened
  // Nov 9" when two rows on screen share a title. The left edge is green running, accent waiting, red failed, and the
  // state is always in the words too. A compact row (days 8 to 30, the short form from /older) is the title and date.
  function sxRowWords(s, st, key) {
    var w = [], status = sessionStatusLine(s, st);
    if (st === 'error') w.push(s.failure ? status + ', ' + String(s.failure).replace(/_/g, ' ') : status);
    else if (status) w.push(status);
    else if (st === 'running') w.push('Running');
    else if (st === 'stale') w.push('Stale');
    var queued = Number(s.queued_turns) || 0;
    if (queued > 0) w.push(queued + ' queued');
    var ns = notSentFor(key.provider, key.id);
    if (ns) w.push(ns.label || 'Not sent');
    if (s.pinned) w.push('Pinned in ' + sxProviderLabel(key.provider));
    return w;
  }
  /** Item 4: a row's tone, from its observed state only: run (a turn is live), need (it waits on you), fail, idle. */
  function sxRowTone(st) { return st === 'running' ? 'run' : st === 'waiting' ? 'need' : st === 'error' ? 'fail' : 'idle'; }
  // 7.0.112 (Codex re-review): a full render records the HTML each row was drawn from (sxDrawn while sxDrawStart is
  // on), and sxDrawSeed stamps it on the row as __liveHtml, the same mark liveSessionRows compares. So the first live
  // update after a render that changes nothing (a reconnect poll) keeps the row node, and his press or focus on it.
  var SXD = null;
  function sxDrawn(key, html) { if (SXD) SXD[key] = html; return html; }
  function sxDrawStart() { SXD = {}; return true; }
  function sxDrawSeed(list) {
    var drawn = SXD; SXD = null;
    if (!drawn || !list || !list.querySelectorAll) return;
    var els = list.querySelectorAll('[data-session]'), seen = {};
    for (var i = 0; i < els.length; i++) {
      var k = els[i].getAttribute('data-session');
      if (seen[k]) continue;   // the row, not the button inside it (liveSessionRows takes the first too)
      seen[k] = true;
      if (Object.prototype.hasOwnProperty.call(drawn, k)) els[i].__liveHtml = drawn[k];
    }
  }
  function sxRow(s, hit, ambiguous, compact) {
    var key = splitSessionId(s.provider, s.session_id || s.id);
    var r = parseRoute();
    var selected = r.pane === 'sessions' && r.args[0] === key.provider && r.args[1] === key.id;
    var short = s.form === 'short', st = short ? '' : sxState(s), title = sxTitle(s);
    var when = toDate(SX.clock === 'opened' ? (s.created || s.modified) : s.modified);
    var edge = st === 'running' ? ' running' : st === 'waiting' ? ' waiting' : st === 'error' ? ' failed' : '';
    var id = esc(key.provider) + '|' + esc(key.id), rowKey = key.provider + '|' + key.id;
    var org = typeof SXF === 'object' && SXF.ok === true;
    if (org && SXF.renaming && SXF.renaming.toLowerCase() === rowKey.toLowerCase()) {
      // data-edit, not data-session, while the form is open: a form's Save (or Enter, which the browser turns into a
      // click on Save) must not reach the page's row handler and open the session.
      return '<div class="sx-r editing" data-edit="' + id + '">' + sxInlineHtml('rename', rowKey, 'Rename this session', s.title_override || title,
        s.title_override ? 'The agent\u2019s own title stays underneath and in search.' : '') + '</div>';
    }
    var agent = s.title_override && s.display_label && String(s.display_label).trim() !== title ? plain(String(s.display_label)).replace(/\s+/g, ' ').trim() : '';
    // 7.0.110 item 5A (Miles 11/29: "break it into the two lines so that we're able to see more of what the title is and
    // then having the timestamp below"): a full row's title takes the row's width on up to two lines and its time joins
    // line two. A compact row (days 8 to 30) keeps its one line with the date at the end.
    var full = !(compact || short);
    var head = '<span class="sx-r-title">' + esc(title) + '</span>' + (when && !full ? '<span class="sx-r-time">' + esc(sxShortDate(when)) + '</span>' : '') +
      (agent ? '<span class="sx-r-orig">' + esc(agent) + '</span>' : '');
    var more = org && !short && !compact ? '<button type="button" class="sx-r-more" data-sx="row-menu" data-key="' + id + '" aria-haspopup="menu" aria-expanded="false" aria-label="' + esc('More for ' + title) + '"><span aria-hidden="true">\u2026</span></button>' : '';
    if (compact || short) {
      return sxDrawn(rowKey, '<div class="sx-r compact' + edge + '" data-session="' + id + '"' + (selected ? ' aria-selected="true"' : '') + '>' +
        '<button type="button" class="sx-r-open" data-session="' + id + '"' + (selected ? ' aria-selected="true"' : '') + '>' + head + '</button></div>');
    }
    var words = sxRowWords(s, st, key);
    var opened = toDate(s.created);
    if (ambiguous && ambiguous[title] && opened) words.push('Opened ' + sxShortDate(opened));
    var proj = s.project && String(s.project) !== title ? String(s.project) : '';
    // Item 4 (Miles 11/29: the stripe made it "really easy to kind of like skim and spot what's currently active versus
    // what's waiting on us ... we want it to be explicit in the same way that the side rail is"): no left-edge stripe.
    // Every full row starts its second line with its state, a shape and a word in the rail's colours: a filled green
    // dot that breathes and "Working" while a turn runs, a filled accent dot and the waiting words when it waits on
    // you (red for a failure), a hollow ring and "Idle" otherwise. Shape and word both carry it, so it never rests on
    // colour alone, and the dot sits at the line's start, where the eye runs down the list.
    var tone = sxRowTone(st), stateWord = words.length ? words[0] : tone === 'idle' ? 'Idle' : '';
    var rest = words.length ? words.slice(1) : [];
    var whenWord = when ? sxShortDate(when) : '';
    var line = (stateWord ? [stateWord] : []).concat(rest, whenWord ? [whenWord] : [], proj ? [proj] : []).join(', ');
    var lineHtml = stateWord ? '<b class="sx-st-w ' + tone + '">' + esc(stateWord) + '</b>' + esc(line.slice(stateWord.length)) : esc(line);
    var match = hit ? (hit.match === 'both' ? 'Keyword and meaning' : hit.match === 'semantic' ? 'Meaning' : 'Keyword') : '';
    // An instant title hit's snippet is the title itself; it says nothing twice.
    var snippet = hit && hit.snippet ? plain(hit.snippet).replace(/\s+/g, ' ').trim() : '';
    return sxDrawn(rowKey, '<div class="sx-r full' + edge + '" data-session="' + id + '" data-tone="' + tone + '"' + (selected ? ' aria-selected="true"' : '') + '>' +
      '<button type="button" class="sx-r-open" data-session="' + id + '"' + (selected ? ' aria-selected="true"' : '') + '>' + head +
        '<span class="sx-r-sub"><span class="sx-st ' + tone + '" aria-hidden="true"></span>' + sxGlyph(key.provider) + (line ? '<span class="t">' + lineHtml + '</span>' : '') + (match ? '<span class="sx-tag">' + match + '</span>' : '') + '</span>' +
        (snippet && snippet !== title ? '<span class="sx-r-snip">' + esc(snippet) + '</span>' : '') +
      '</button>' + more + '</div>');
  }

  // Groups, top to bottom; a session shows once. Needs you is what Today's needsModel counts for a session: waiting, or
  // a question this page holds for it; plus failed (DESIGN_PLAN v2). Working now is running. Pinned is an agent's own
  // pin or a COS pin. Then by day of the sort's time: Today, Yesterday, Earlier this week as full rows; Last week and
  // Earlier this month as compact rows, folded shut with a count. Days are counted back from today (2 to 6 days ago is
  // Earlier this week, 7 to 13 Last week, 14 to 30 Earlier this month), so no group is empty only because of the
  // calendar.
  var SX_GROUPS = [['needs', 'Needs you', 'state'], ['working', 'Working now', 'state'], ['pinned', 'Pinned', 'pinned'], ['today', 'Today', ''],
    ['yesterday', 'Yesterday', ''], ['week', 'Earlier this week', ''], ['lastweek', 'Last week', 'compact'], ['month', 'Earlier this month', 'compact']];
  var SX_DAY_MS = 86400000, SX_REST_MS = 2000, SX_EMPTY_HOLD_MS = 5000;
  // place: each row's group as last drawn at rest; seen: when Needs you and Working now last had rows; open: unfolded
  // compact groups; older: /older's short rows (olderOk false: an older server, 404).
  var SXL = { place: null, down: false, touchAt: 0, scrollAt: 0, timer: 0, seen: {}, open: {}, older: [], olderN: null, olderOk: null, olderNext: null, olderAt: 0, olderBusy: false };
  // 7.0.29 ADD 1 (Miles 23:53: thirteen pinned rows sat between Working now and Today): Pinned folds like a folder, with
  // its count, and this browser remembers the choice (localStorage). Open by default, so no list changes until he folds
  // it. Placement is unchanged: sxGroupFor tests state before pin, so a pinned session that is running is drawn in
  // Working now, one that waits or failed in Needs you, folded or not, and it goes back under Pinned when idle.
  var SX_PIN_FOLD_KEY = 'cos_sx_pinned_folded';
  function sxPinnedOpen() {
    if (typeof SXL.pinOpen !== 'boolean') { var v = null; try { v = typeof localStorage === 'object' && localStorage ? localStorage.getItem(SX_PIN_FOLD_KEY) : null; } catch (_e) { v = null; } SXL.pinOpen = v !== '1'; }
    return SXL.pinOpen;
  }
  function sxPinnedSet(open) {
    SXL.pinOpen = !!open;
    try { if (typeof localStorage === 'object' && localStorage) { if (open) localStorage.removeItem(SX_PIN_FOLD_KEY); else localStorage.setItem(SX_PIN_FOLD_KEY, '1'); } } catch (_e) { /* storage off: this visit only */ }
  }
  function sxRowKey(s) { var k = splitSessionId(s.provider, s.session_id || s.id); return k.provider + '|' + String(k.id).toLowerCase(); }
  function sxDayStart(t) { var d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
  function sxSortTime(s) { return SX.clock === 'opened' ? (sxTime(s.created) || sxTime(s.modified)) : sxTime(s.modified); }
  function sxHeldKeys() {
    var qs = typeof sessionQs === 'function' ? sessionQs() : null, out = {};
    (qs && qs.itemsFor ? qs.itemsFor('') : []).forEach(function (it) { var k = splitSessionId(it.provider, it.sessionId); if (k.id) out[k.provider + '|' + String(k.id).toLowerCase()] = 1; });
    return out;
  }
  function sxGroupFor(s, now, held) {
    if (s.form !== 'short') {
      var st = sxState(s);
      if (st === 'waiting' || st === 'error' || held[sxRowKey(s)]) return 'needs';
      if (st === 'running') return 'working';
    }
    if (s.pinned || s.cos_pinned) return 'pinned';
    if (s.folder_id && typeof SXF === 'object' && SXF.byId[s.folder_id]) return 'f:' + s.folder_id;
    var t = sxSortTime(s), today = sxDayStart(now);
    if (t >= today) return 'today';
    if (t >= today - SX_DAY_MS) return 'yesterday';
    if (t >= today - 6 * SX_DAY_MS) return 'week';
    if (t >= today - 13 * SX_DAY_MS) return 'lastweek';
    return 'month';
  }
  // The main list's rows, then /older's short rows it does not have (the main row wins on a repeat).
  function sxAllRows() {
    var main = sxReal(), have = {};
    main.forEach(function (s) { have[sxRowKey(s)] = 1; });
    return main.concat((SXL.older || []).filter(function (s) { return !sxKeepWarm(s) && !have[sxRowKey(s)]; }));
  }
  // At rest: nothing pressed, no touch or scroll in the last SX_REST_MS, and no row holding keyboard focus.
  function sxListAtRest() {
    if (SXL.down) return false;
    var now = Date.now();
    if (now - SXL.touchAt < SX_REST_MS || now - SXL.scrollAt < SX_REST_MS) return false;
    var a = document.activeElement;
    return !(a && a.closest && a.closest('#sessions-list [data-session]'));
  }
  function sxRegroupLater(ms) {
    if (SXL.timer) return;
    SXL.timer = setTimeout(function () {
      SXL.timer = 0;
      if (state.pane !== 'sessions' || SX.view !== 'sessions' || sxQueryActive()) return;
      if (sxListAtRest()) renderSessionGroups(); else sxRegroupLater();
    }, ms || SX_REST_MS + 50);
  }
  // A group's row form: compact in Last week and Earlier this month, full under Needs you and Working now, and elsewhere
  // short when the row is one of /older's short rows (the same rule sxListHtml draws with).
  function sxGroupCompact(g, s) {
    for (var i = 0; i < SX_GROUPS.length; i++) if (SX_GROUPS[i][0] === g) return SX_GROUPS[i][2] === 'compact' ? true : SX_GROUPS[i][2] === 'state' ? false : s.form === 'short';
    return s.form === 'short';
  }
  // A live state change (liveSessionRows' paint without a structural change, Q1 07:22 FIX 1): the row is redrawn where
  // it was placed, in that group's form, and when its group would now differ (Working now to Needs you, say) the list
  // asks for a regroup, which the rest rule applies (at once at rest, held while the list is pressed, scrolled or focused).
  function sxLiveRow(s, amb) {
    var k = sxRowKey(s), placed = SXL.place ? SXL.place[k] : null, want = sxGroupFor(s, Date.now(), sxHeldKeys());
    return { html: sxRow(s, null, amb, sxGroupCompact(placed || want, s)), moved: !!placed && placed !== want };
  }
  function sxListHtml() {
    if (!SX.rows) return SX.error ? sxEmpty(SX.error) : skeletonRows(6);
    if (!SX.enabled && !SX.rows.length) return sxEmpty('AI sessions are off. Turn on Show AI sessions in Settings, Work and agents.');
    var all = sxAllRows();
    if (!all.length) return sxEmpty(SX.error || sxEmptyCopy());
    var now = Date.now(), held = sxHeldKeys(), want = {}, by = {}, moves = 0;
    all.forEach(function (s) { want[sxRowKey(s)] = sxGroupFor(s, now, held); });
    // A row changes group only at rest; held moves apply together on the next rest (sxRegroupLater).
    if (!SXL.place || sxListAtRest()) SXL.place = want;
    else Object.keys(want).forEach(function (k) { if (!(k in SXL.place)) SXL.place[k] = want[k]; else if (SXL.place[k] !== want[k]) moves++; });
    if (moves) sxRegroupLater();
    all.forEach(function (s) { var k = sxRowKey(s), g = SXL.place[k] || want[k]; (by[g] = by[g] || []).push(s); });
    var amb = sxAmbiguous(all.filter(function (s) { return s.form !== 'short'; }));
    var html = '', holdUntil = 0;
    // Folders sit after Pinned, each a heading that folds (open by default), with its own menu; New folder's field
    // opens at the top of this area.
    var groups = [];
    SX_GROUPS.forEach(function (g) {
      groups.push(g);
      if (g[0] === 'pinned' && typeof SXF === 'object' && SXF.ok) {
        if (SXF.newOpen) groups.push(['newfolder', '', 'form']);
        SXF.folders.forEach(function (f) { groups.push(['f:' + f.id, f.name, 'folder']); });
      }
    });
    groups.forEach(function (g) {
      if (g[2] === 'form') { html += '<section class="sx-g sx-g-form">' + sxInlineHtml('new-folder', '', 'New folder', '', '') + '</section>'; return; }
      if (g[2] === 'folder') {
        var fid = g[0].slice(2), frows = (by[g[0]] || []).sort(function (a, b) { return sxSortTime(b) - sxSortTime(a); }), fopen = SXL.open[g[0]] !== false;
        if (SXF.folderRenaming === fid) { html += '<section class="sx-g" data-g="' + esc(g[0]) + '">' + sxInlineHtml('folder-rename', fid, 'Rename folder', g[1], '') + '</section>'; return; }
        html += '<section class="sx-g sx-folder" data-g="' + esc(g[0]) + '"><div class="sx-gh-row"><button type="button" class="sx-gh" data-sx="fold" data-g="' + esc(g[0]) + '" aria-expanded="' + fopen + '">' +
          '<span class="fold"><span class="chev" aria-hidden="true"></span><span class="nm">' + esc(g[1]) + '</span></span><span class="n">' + frows.length + '</span></button>' +
          '<button type="button" class="sx-r-more" data-sx="folder-menu" data-id="' + esc(fid) + '" aria-haspopup="menu" aria-expanded="false" aria-label="' + esc('Folder menu for ' + g[1]) + '"><span aria-hidden="true">\u2026</span></button></div>' +
          (fopen ? (frows.length ? '<div class="sx-rows">' + frows.map(function (s) { return sxRow(s, null, amb, s.form === 'short'); }).join('') + '</div>'
            : '<p class="sx-empty-folder">Nothing here yet. Move a session in from its menu.</p>') : '') + '</section>';
        return;
      }
      var id = g[0], rows = (by[id] || []).sort(function (a, b) { return sxSortTime(b) - sxSortTime(a); }), n = rows.length;
      if (g[2] === 'state') {
        if (n) SXL.seen[id] = now;
        else if (SXL.seen[id] && now - SXL.seen[id] < SX_EMPTY_HOLD_MS) holdUntil = Math.max(holdUntil, SXL.seen[id] + SX_EMPTY_HOLD_MS);
        else return;
        html += '<section class="sx-g" data-g="' + id + '"><h3 class="sx-gh state ' + id + '"><span>' + g[1] + '</span><span class="n">' + n + '</span></h3>' +
          '<div class="sx-rows">' + rows.map(function (s) { return sxRow(s, null, amb); }).join('') + '</div></section>';
        return;
      }
      if (!n) return;
      if (g[2] === 'pinned') {
        var popen = sxPinnedOpen();
        html += '<section class="sx-g" data-g="pinned"><button type="button" class="sx-gh" data-sx="fold" data-g="pinned" aria-expanded="' + popen + '">' +
          '<span class="fold"><span class="chev" aria-hidden="true"></span>' + g[1] + '</span><span class="n">' + n + '</span></button>' +
          (popen ? '<div class="sx-rows">' + rows.map(function (s) { return sxRow(s, null, amb, s.form === 'short'); }).join('') + '</div>' : '') + '</section>';
        return;
      }
      if (g[2] === 'compact') {
        var open = !!SXL.open[id];
        html += '<section class="sx-g" data-g="' + id + '"><button type="button" class="sx-gh" data-sx="fold" data-g="' + id + '" aria-expanded="' + open + '">' +
          '<span class="fold"><span class="chev" aria-hidden="true"></span>' + g[1] + '</span><span class="n">' + n + '</span></button>' +
          (open ? '<div class="sx-rows">' + rows.map(function (s) { return sxRow(s, null, amb, true); }).join('') + '</div>' +
            (id === 'month' && SXL.olderNext ? '<p class="sx-more-older"><button type="button" class="cx-btn quiet" data-sx="older-more">Show older</button></p>' : '') : '') + '</section>';
        return;
      }
      html += '<section class="sx-g" data-g="' + id + '"><h3 class="sx-gh"><span>' + g[1] + '</span><span class="n">' + n + '</span></h3>' +
        '<div class="sx-rows">' + rows.map(function (s) { return sxRow(s, null, amb, s.form === 'short'); }).join('') + '</div></section>';
    });
    // A Needs you or Working now heading at 0 stays for SX_EMPTY_HOLD_MS, then the list draws again without it.
    if (holdUntil) sxRegroupLater(holdUntil - now + 20);
    return '<div class="sx-list sx-groups">' + html + '</div>';
  }
  // The list keeps its place across a redraw: the top visible row stays where it was in the list's own scroll.
  function sxAnchor(col) {
    if (!col || !col.getBoundingClientRect) return null;
    var top = col.getBoundingClientRect().top, rows = col.querySelectorAll('.sx-r[data-session]');
    for (var i = 0; i < rows.length; i++) { var b = rows[i].getBoundingClientRect(); if (b.bottom > top) return { key: rows[i].getAttribute('data-session'), top: b.top }; }
    return null;
  }
  function sxRestoreAnchor(col, a) {
    if (!col || !a) return;
    var rows = col.querySelectorAll('.sx-r[data-session]');
    for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute('data-session') === a.key) { col.scrollTop += rows[i].getBoundingClientRect().top - a.top; return; }
  }
  // GET /api/agent-sessions/older (server step 2a): the short rows for days 8 to 30 and the kept ones, newest first,
  // paged; read when the list loads (at most once a minute) and for Show older, never on the poll. An older server
  // answers 404: the list stays at 7 days and says so.
  var SX_OLDER_MS = 60000;
  function sxLoadOlder(force, more) {
    if (SXL.olderBusy || SXL.olderOk === false) return Promise.resolve();
    if (!more && !force && SXL.olderAt && Date.now() - SXL.olderAt < SX_OLDER_MS) return Promise.resolve();
    SXL.olderBusy = true;
    var q = '?days=30&limit=200' + (more && SXL.olderNext ? '&before=' + encodeURIComponent(SXL.olderNext) : '');
    return api('/api/agent-sessions/older' + q).then(function (d) {
      var rows = (d && Array.isArray(d.sessions) ? d.sessions : []).map(function (x) { return Object.assign({}, x, { form: 'short' }); });
      SXL.older = more ? (SXL.older || []).concat(rows) : rows;
      if (!more && typeof d.older_than_window === 'number') SXL.olderN = d.older_than_window;
      SXL.olderNext = d && d.next_before ? d.next_before : null;
      SXL.olderOk = true; SXL.olderAt = Date.now();
    }, function (err) {
      if (err && (err.status === 404 || err.code === 'not_found')) SXL.olderOk = false;
    }).then(function () { SXL.olderBusy = false; if (state.pane === 'sessions' && SX.view === 'sessions' && !sxQueryActive()) renderSessionGroups(); });
  }
  // The one quiet line at the top of the list: how far back it reaches and how many more are found by search.
  function sxQuietLine() {
    if (SX.error && SX.rows && SX.rows.length) return 'Couldn’t refresh sessions. Showing the last list.';
    if (SXL.olderOk) return 'Last 30 days. ' + (SXL.olderN ? SXL.olderN + ' older through search.' : 'Older ones through search.');
    var age = sxDropped().age;
    return 'Last 7 days. ' + (age ? age + ' older through search.' : 'Older ones through search.');
  }
  // The sort menu: Updated or Opened; while searching, Best match or Updated.
  function sxPaintSort() {
    var sel = $('sessions-sort'); if (!sel) return;
    var searching = sxQueryActive();
    var opts = searching ? [['match', 'Best match'], ['newest', 'Updated']] : [['updated', 'Updated'], ['opened', 'Opened']];
    var cur = searching ? (SX.recency === 'match' ? 'match' : 'newest') : (SX.clock === 'opened' ? 'opened' : 'updated');
    var html = opts.map(function (o) { return '<option value="' + o[0] + '">' + o[1] + '</option>'; }).join('');
    if (sel.__html !== html) { sel.innerHTML = html; sel.__html = html; }
    sel.value = cur;
  }
  function sxPaintListHead() {
    var nf = $('sessions-new-folder'); if (nf) nf.classList.toggle('hidden', !(typeof SXF === 'object' && SXF.ok === true));
    var on = $('sessions-org-note'); if (on) { var nt = typeof SXF === 'object' ? SXF.note : ''; on.textContent = nt; on.classList.toggle('hidden', !nt); }
    // 7.0.110 item 2B: a refresh that failed stays in the head, where it is seen; the reach note ("Last 7 days. 1851
    // older through search.") is said once at the list's foot, with New folder, so the first row starts higher.
    var line = $('sessions-quiet'), reach = $('sessions-reach');
    var t = sxQueryActive() ? '' : sxQuietLine(), failed = !!(SX.error && SX.rows && SX.rows.length);
    if (line) { var head = failed ? t : ''; if (line.textContent !== head) line.textContent = head; line.classList.toggle('hidden', !head); }
    if (reach) { var foot = failed ? '' : t; if (reach.textContent !== foot) reach.textContent = foot; reach.hidden = !foot; }
    sxHeadPlace();
    sxPaintSort();
  }
  // 7.0.110 item 2B (Miles 11/29: "I generally agree with pretty much all"): Search stays in view, the sort sits inside
  // the search field, and New folder moves to the list's foot. Each node is moved once and only when it is elsewhere,
  // keeping focus, so a repaint never moves anything under a finger.
  function sxHeadPlace() {
    var form = $('sessions-search-form'), sort = $('sessions-sort'), foot = $('sessions-lfoot'), nf = $('sessions-new-folder');
    var keep = function (el, host) { if (!el || !host || el.parentElement === host) return; var f = document.activeElement === el; host.appendChild(el); if (f && el.focus) el.focus({ preventScroll: true }); };
    keep(sort, form); keep(nf, foot);
    if (form && form.classList) form.classList.add('sx-sort-in');
  }
  // Item 3A: on a phone (under 600 px, where the top bar shows) the bar's title is the Sessions menu: one "Sessions",
  // in the bar, and it opens Sessions, Usage, COS cost and Refresh. On a tall phone, where the bar's title was the way to
  // the other sections, the menu ends with Other sections. From 600 px the list's own head keeps the menu, as before.
  function sxBarSwitch() {
    var r = parseRoute();
    return r.pane === 'sessions' && !(r.args.length > 0 && !isTabRoute(r.args)) && !!(window.matchMedia && !window.matchMedia('(min-width: 600px)').matches);
  }
  function sectionSwitchSync() {
    var btn = $('section-btn'); if (!btn || !btn.classList) return;
    var on = sxBarSwitch();
    btn.classList.toggle('is-switch', on);
    if (on) { btn.inert = false; btn.setAttribute('aria-haspopup', 'menu'); btn.setAttribute('aria-controls', 'sessions-view-menu'); }
    else {
      btn.setAttribute('aria-controls', 'section-menu');
      var rail = typeof sideRail === 'function' && sideRail();
      btn.inert = rail;
      if (rail) btn.removeAttribute('aria-haspopup'); else btn.setAttribute('aria-haspopup', 'dialog');
    }
    var other = $('sessions-other-sections'); if (other) other.hidden = !(on && typeof menuFits === 'function' && menuFits());
    if (on && typeof SX === 'object' && SX_VIEWS && SX_VIEWS[SX.view]) { var nm = $('section-name'); if (nm && nm.textContent !== SX_VIEWS[SX.view]) nm.textContent = SX_VIEWS[SX.view]; }
  }
  // Keep one picker so an async usage refresh never replaces an open menu or its focused item.
  function sxPlaceViewPicker() {
    var picker = $('sessions-view-picker'), views = $('sessions-views'), button = $('sessions-view-btn');
    var inList = SX.view === 'sessions' && window.matchMedia('(min-width: 600px)').matches;
    var host = inList ? $('sessions-lhead').querySelector('.sx-lh-top') : views;
    var focused = document.activeElement;
    if (picker.parentElement !== host) {
      host.prepend(picker);
      if (picker.contains(focused)) focused.focus({ preventScroll: true });
    }
    views.classList.toggle('hidden', inList);
    button.firstElementChild.textContent = SX_VIEWS[SX.view];
    sectionSwitchSync();
    picker.querySelectorAll('[data-view]').forEach(function (item) {
      if (item.getAttribute('data-view') === SX.view) item.setAttribute('aria-current', 'page');
      else item.removeAttribute('aria-current');
    });
  }
  // The Sessions menu: Sessions, Usage, COS cost, and Refresh.
  function sxViewMenu(open) {
    var btn = $('sessions-view-btn'), menu = $('sessions-view-menu');
    if (!btn || !menu) return;
    if (open == null) open = menu.classList.contains('hidden');
    if (open && SXF.pop) sxPopClose();
    // 7.0.110 item 3A: opened from the bar's title on a phone, it goes back there.
    var bar = $('section-btn'), fromBar = !!(bar && bar.classList && bar.classList.contains('is-switch'));
    if (!open && menu.contains(document.activeElement)) (fromBar ? bar : btn).focus({ preventScroll: true });
    menu.inert = !open;
    menu.classList.toggle('hidden', !open);
    menu.classList.toggle('from-bar', fromBar);
    btn.setAttribute('aria-expanded', String(open));
    if (bar && bar.setAttribute) bar.setAttribute('aria-expanded', String(open && fromBar));
    if (open) { var first = menu.querySelector('[role="menuitem"]'); if (first) first.focus({ preventScroll: true }); }
  }
  function sxListWatch() {
    var col = $('sessions-list-col');
    if (!col || col.__sxWatch) return;
    col.__sxWatch = true;
    var down = function () { SXL.down = true; SXL.touchAt = Date.now(); };
    var up = function () { SXL.down = false; SXL.touchAt = Date.now(); sxRegroupLater(); };
    var moved = function () { SXL.scrollAt = Date.now(); };
    col.addEventListener('pointerdown', down, { passive: true });
    col.addEventListener('touchstart', down, { passive: true });
    ['pointerup', 'pointercancel', 'touchend', 'touchcancel'].forEach(function (t) { col.addEventListener(t, up, { passive: true }); });
    col.addEventListener('scroll', moved, { passive: true });
    col.addEventListener('wheel', moved, { passive: true });
    document.addEventListener('click', function (e) {
      var menu = $('sessions-view-menu');
      if (menu && !menu.classList.contains('hidden') && !e.target.closest('#sessions-view-menu') && !e.target.closest('#sessions-view-btn') && !e.target.closest('#section-btn.is-switch')) sxViewMenu(false);
    });
    // The row and folder menu lives on <body> (outside this pane): its items are handled here; a tap outside closes it.
    document.addEventListener('click', function (e) {
      var item = e.target.closest && e.target.closest('#sessions-pop [data-sx]');
      if (item) { e.stopPropagation(); if (SXF.pop) sxOrgClick(item.getAttribute('data-sx'), item); return; }
      if (SXF.pop && !(e.target.closest && (e.target.closest('#sessions-pop') || e.target.closest('[data-sx="row-menu"],[data-sx="folder-menu"]')))) sxPopClose();
    }, true);
    document.addEventListener('keydown', function (e) {
      var menu = SXF.pop ? $('sessions-pop') : $('sessions-view-menu');
      if (!menu || menu.classList.contains('hidden') || e.defaultPrevented) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        if (SXF.pop) sxPopClose(); else sxViewMenu(false);
        return;
      }
      if (!menu.contains(e.target) || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
      var items = Array.from(menu.querySelectorAll('button[role^="menuitem"]:not(:disabled)'));
      if (!items.length) return;
      e.preventDefault();
      var index = items.indexOf(e.target);
      if (e.key === 'Home') index = 0;
      else if (e.key === 'End') index = items.length - 1;
      else index = (index + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[index].focus({ preventScroll: true });
    });
  }
  // ── folders, COS pins and rename (7.0.23, step 2b-2; S1's organizer, contract at 469a334) ──
  // One store on the Mac (GET/POST/PATCH/DELETE /api/session-folders, PATCH /api/agent-sessions/:p/:id/organizer),
  // shared by the phone and the Mac app. Every change is one small request; after it the folders and the list are
  // read again. Folder names and renamed titles are untrusted text: drawn with esc() only, never as markup, never in a
  // URL (S1 rule 6). An older server answers 404 to GET /api/session-folders: no More button and no New folder, and
  // the list is as before.
  var SXF = { ok: null, folders: [], byId: {}, at: 0, busy: false, note: '', newOpen: false, renaming: '', folderRenaming: '', armDelete: '', pop: null };
  var SXF_REASONS = {
    folder_name_taken: 'A folder already has that name.', invalid_name: 'A folder name is 1 to 60 characters.', too_many_folders: 'That is the most folders this Mac keeps (200).',
    invalid_title: 'A title is 1 to 120 characters.', alias_conflict: 'Claude is still settling which session this is. Try again in a moment.',
    session_not_found: 'This session is no longer on the Mac.', folder_not_found: 'That folder is gone. The list has been read again.',
    too_many_entries: 'This Mac keeps folders, pins and titles for 5,000 sessions at most.', organizer_unavailable: 'Folders, pins and titles are not available on the Mac right now.'
  };
  function sxOrgWords(err) { var c = err && (err.code || ''); return SXF_REASONS[c] || 'That did not save. Check that the Mac is awake, then try again.'; }
  function sxLoadFolders(force) {
    if (SXF.ok === false || SXF.busy) return Promise.resolve();
    if (!force && SXF.at && Date.now() - SXF.at < SX_OLDER_MS) return Promise.resolve();
    SXF.busy = true;
    return api('/api/session-folders').then(function (d) {
      SXF.folders = (d && Array.isArray(d.folders) ? d.folders : []).filter(function (f) { return f && typeof f.id === 'string'; });
      SXF.byId = {}; SXF.folders.forEach(function (f) { SXF.byId[f.id] = f; });
      SXF.ok = true; SXF.at = Date.now();
    }, function (err) { if (err && err.status === 404) SXF.ok = false; }).then(function () {
      SXF.busy = false;
      if (state.pane === 'sessions' && SX.view === 'sessions' && !sxQueryActive()) renderSessionGroups();
    });
  }
  // A move the person asked for (pin, folder, rename, a deleted folder) applies at once, like a sort change: the rest
  // rule holds only moves the person did not make.
  function sxOrgDone(note) {
    SXF.note = note || ''; SXF.at = 0; SXL.place = null;
    // A list read already in flight started before this change: wait for it, then read again, so the list shows it.
    var settled = function () { return SL.inflight ? SL.inflight.then(function () {}, function () {}) : Promise.resolve(); };
    // The placement is reset once the new list is in (a redraw in between, with the old rows, would use it up).
    return sxLoadFolders(true).then(settled).then(function () { return loadSessions(true); }).then(function () { SXL.place = null; renderSessionGroups(); });
  }
  function sxOrgFail(err) { SXF.note = sxOrgWords(err); sxPaintListHead(); }
  // A text field inside the list keeps the list from redrawing over what is being typed.
  function sxEditing() { var a = document.activeElement; return !!(a && a.closest && a.closest('#sessions-list form.sx-inline')); }
  function sxRowByKey(key) { return sxAllRows().filter(function (s) { return sxRowKey(s) === String(key).toLowerCase(); })[0] || null; }
  function sxOrgPatch(key, body) {
    var s = sxRowByKey(key); if (!s) return Promise.resolve();
    var k = splitSessionId(s.provider, s.session_id || s.id);
    return api('/api/agent-sessions/' + encodeURIComponent(k.provider) + '/' + encodeURIComponent(k.id) + '/organizer', { method: 'PATCH', body: body });
  }
  function sxInlineHtml(kind, id, label, value, hint) {
    return '<form class="sx-inline" data-sx-form="' + kind + '" data-id="' + esc(id) + '"><label class="sx-inline-label" for="sx-inline-' + kind + '">' + esc(label) + '</label>' +
      '<input class="field" id="sx-inline-' + kind + '" maxlength="' + (kind === 'rename' ? 120 : 60) + '" autocomplete="off" enterkeyhint="done" value="' + esc(value || '') + '">' +
      (hint ? '<p class="sx-inline-hint">' + esc(hint) + '</p>' : '') +
      '<div class="sx-inline-acts"><button type="submit" class="cx-btn primary">' + (kind === 'new-folder' ? 'Create' : 'Save') + '</button>' +
      (kind === 'rename' && value ? '<button type="button" class="cx-btn quiet" data-sx="rename-clear" data-id="' + esc(id) + '">Use the agent’s title</button>' : '') +
      '<button type="button" class="cx-btn quiet" data-sx="inline-cancel">Cancel</button></div></form>';
  }
  // The row's menu: Pin or Unpin (a COS pin); an agent's own pin is said and has no Unpin; Move to folder; Rename.
  function sxRowMenuHtml(s, key, moving) {
    var k = splitSessionId(s.provider, s.session_id || s.id);
    if (moving) {
      var cur = s.folder_id || '';
      return (SXF.folders.length ? SXF.folders.map(function (f) {
        return '<button type="button" role="menuitemradio" aria-checked="' + (cur === f.id) + '" data-sx="org-move" data-key="' + esc(key) + '" data-folder="' + esc(f.id) + '">' + esc(f.name) + '</button>';
      }).join('') : '<p class="sx-pop-note">No folders yet. Make one with New folder at the top of the list.</p>') +
        '<button type="button" role="menuitemradio" aria-checked="' + (!cur) + '" data-sx="org-move" data-key="' + esc(key) + '" data-folder="">No folder</button>';
    }
    // An agent's own pin is not COS's to undo; a COS pin under it still is (Q1 07:22 a).
    return (s.pinned ? '<p class="sx-pop-note">Pinned in ' + sxProviderLabel(k.provider) + '</p>' +
        (s.cos_pinned ? '<button type="button" role="menuitem" data-sx="org-pin" data-key="' + esc(key) + '">Unpin in COS</button>' : '')
        : '<button type="button" role="menuitem" data-sx="org-pin" data-key="' + esc(key) + '">' + (s.cos_pinned ? 'Unpin' : 'Pin') + '</button>') +
      '<button type="button" role="menuitem" data-sx="org-move-menu" data-key="' + esc(key) + '">Move to folder</button>' +
      // 7.0.29 ADD 2 (Miles 23:53: he could not find how to take a session out of a folder; "No folder" sat at the foot
      // of Move to folder): a row in a folder gets Remove from folder, the same write as No folder (folder_id null).
      (s.folder_id && SXF.byId[s.folder_id] ? '<button type="button" role="menuitem" data-sx="org-move" data-key="' + esc(key) + '" data-folder="">Remove from folder</button>' : '') +
      '<button type="button" role="menuitem" data-sx="org-rename" data-key="' + esc(key) + '">Rename</button>';
  }
  function sxFolderMenuHtml(id) {
    return '<button type="button" role="menuitem" data-sx="folder-rename" data-id="' + esc(id) + '">Rename</button>' +
      '<button type="button" role="menuitem" data-sx="folder-delete" data-id="' + esc(id) + '">' + (SXF.armDelete === id ? 'Tap again to delete the folder. Its sessions go back to their day group.' : 'Delete folder') + '</button>';
  }
  // One small menu at a time, under its button, inside the visible frame; Escape or a tap outside closes it.
  function sxPopClose() {
    var pop = $('sessions-pop'), btn = SXF.pop;
    if (btn) {
      btn.setAttribute('aria-expanded', 'false');
      if (pop && pop.contains(document.activeElement)) btn.focus({ preventScroll: true });
    }
    SXF.pop = null;
    // Keep the painted items for the CSS exit; inert drops their focus and hit targets immediately.
    if (pop) { pop.inert = true; pop.classList.add('hidden'); }
  }
  function sxPopOpen(btn, html, label) {
    var viewMenu = $('sessions-view-menu');
    if (viewMenu && !viewMenu.classList.contains('hidden')) sxViewMenu(false);
    var pop = $('sessions-pop');
    if (!pop) { pop = document.createElement('div'); pop.id = 'sessions-pop'; pop.className = 'sx-menu sx-pop hidden'; pop.setAttribute('role', 'menu'); document.body.appendChild(pop); }
    if (SXF.pop && SXF.pop !== btn && SXF.pop.setAttribute) SXF.pop.setAttribute('aria-expanded', 'false');
    pop.setAttribute('aria-label', label || 'Menu');
    pop.inert = false;
    pop.innerHTML = html; pop.classList.remove('hidden');
    SXF.pop = btn; btn.setAttribute('aria-expanded', 'true');
    var r = btn.getBoundingClientRect(), w = pop.offsetWidth || 220, h = pop.offsetHeight || 160, vw = window.innerWidth || 0, vh = window.innerHeight || 0;
    pop.style.left = Math.max(8, Math.min(r.right - w, vw - w - 8)) + 'px';
    pop.style.top = (r.bottom + 4 + h > vh - 8 ? Math.max(8, r.top - 4 - h) : r.bottom + 4) + 'px';
    var first = pop.querySelector('[role^="menuitem"]'); if (first) first.focus({ preventScroll: true });
    sxPopWatch();
  }
  // 7.0.110 audit A5: the menu is placed once beside its button, so anything that moves the button closes it rather than
  // leave it floating over another row: a scroll of whatever holds the button (the list scrolls inside the frame), a
  // window resize (a fold or unfold) and the visible viewport resizing (the keyboard). A scroll inside the menu does not.
  function sxPopWatch() {
    if (SXF.popWatch) return;
    SXF.popWatch = true;
    try {
      document.addEventListener('scroll', function (e) {
        var b = SXF.pop, t = e && e.target;
        if (!b || !t) return;
        // The menu lives on <body>, never inside what holds its button, so a scroll inside it never matches below.
        if (t === document || t === document.documentElement || (t.contains && t.contains(b))) sxPopClose();
      }, true);
      var shut = function () { if (SXF.pop) sxPopClose(); };
      window.addEventListener('resize', shut);
      if (window.visualViewport && window.visualViewport.addEventListener) window.visualViewport.addEventListener('resize', shut);
    } catch (_e) { /* no page: nothing to follow */ }
  }
  function sxOrgClick(act, t) {
    var key = t.getAttribute('data-key') || '', id = t.getAttribute('data-id') || '', s = key ? sxRowByKey(key) : null;
    if (act === 'row-menu') { if (SXF.pop === t) return sxPopClose(); return s ? sxPopOpen(t, sxRowMenuHtml(s, key, false), 'Session menu') : null; }
    if (act === 'org-move-menu') { var b = SXF.pop; return s && b ? sxPopOpen(b, sxRowMenuHtml(s, key, true), 'Move to folder') : null; }
    if (act === 'folder-menu') { SXF.armDelete = ''; if (SXF.pop === t) return sxPopClose(); return sxPopOpen(t, sxFolderMenuHtml(id), 'Folder menu'); }
    if (act === 'org-pin' && s) { sxPopClose(); return sxOrgPatch(key, { cos_pinned: !s.cos_pinned }).then(function () { return sxOrgDone(); }, sxOrgFail); }
    if (act === 'org-move' && s) { sxPopClose(); var f = t.getAttribute('data-folder') || null; return sxOrgPatch(key, { folder_id: f }).then(function () { return sxOrgDone(); }, sxOrgFail); }
    if (act === 'org-rename') { sxPopClose(); SXF.renaming = key; SXF.note = ''; renderSessionGroups(); var i = $('sx-inline-rename'); if (i) { i.focus(); i.select && i.select(); } return; }
    if (act === 'rename-clear') { SXF.renaming = ''; return sxOrgPatch(id, { title: null }).then(function () { return sxOrgDone(); }, sxOrgFail); }
    if (act === 'new-folder') { SXF.newOpen = true; SXF.note = ''; renderSessionGroups(); var n = $('sx-inline-new-folder'); if (n) n.focus(); return; }
    if (act === 'folder-rename') { sxPopClose(); SXF.folderRenaming = id; SXF.note = ''; renderSessionGroups(); var fr = $('sx-inline-folder-rename'); if (fr) { fr.focus(); fr.select && fr.select(); } return; }
    if (act === 'folder-delete') {
      if (SXF.armDelete !== id) { SXF.armDelete = id; if (SXF.pop) sxPopOpen(SXF.pop, sxFolderMenuHtml(id), 'Folder menu'); return; }
      SXF.armDelete = ''; sxPopClose();
      return api('/api/session-folders/' + encodeURIComponent(id), { method: 'DELETE' }).then(function () { return sxOrgDone(); }, sxOrgFail);
    }
    if (act === 'inline-cancel') { SXF.newOpen = false; SXF.renaming = ''; SXF.folderRenaming = ''; var a = document.activeElement; if (a && a.blur) a.blur(); return renderSessionGroups(); }
  }
  function sxOrgSubmit(form) {
    var kind = form.getAttribute('data-sx-form'), id = form.getAttribute('data-id') || '', input = form.querySelector('input');
    var v = input ? String(input.value || '').trim() : '';
    if (kind === 'new-folder') {
      if (!v) { SXF.note = SXF_REASONS.invalid_name; return sxPaintListHead(); }
      return api('/api/session-folders', { method: 'POST', body: { name: v } }).then(function () { SXF.newOpen = false; if (input) input.blur(); return sxOrgDone(); }, sxOrgFail);
    }
    if (kind === 'folder-rename') {
      if (!v) { SXF.note = SXF_REASONS.invalid_name; return sxPaintListHead(); }
      return api('/api/session-folders/' + encodeURIComponent(id), { method: 'PATCH', body: { name: v } }).then(function () { SXF.folderRenaming = ''; if (input) input.blur(); return sxOrgDone(); }, sxOrgFail);
    }
    if (kind === 'rename') {
      return sxOrgPatch(id, { title: v || null }).then(function () { SXF.renaming = ''; if (input) input.blur(); return sxOrgDone(); }, sxOrgFail);
    }
  }
  // The list, under the hero. The name stays: the shared input handler calls it when the search clears.
  function renderSessionGroups() {
    var input = $('sessions-q');
    var q = input ? input.value.trim() : '';
    if (q.length < 2 && SX.q) { SX.q = ''; SX.instant = []; SX.remote = []; SX.ranFor = ''; SX.searchError = ''; SX.semantic = null; SX.searching = false; }
    paintSessionsHero();
    paintHooks();
    var clear = $('sessions-clear'); if (clear) clear.classList.toggle('hidden', !(input && input.value));
    var hint = $('sessions-hint');
    if (hint) {
      var note = sxQueryActive() && SX.ranFor === SX.q && SX.semantic === false ? sxSemanticHint(SX.semanticReason) : '';
      hint.textContent = note; hint.classList.toggle('hidden', !note);
    }
    sxListWatch();
    sxPaintListHead();
    var list = $('sessions-list'); if (!list) return;
    // A field in the list being typed in (New folder, a rename) is never drawn over; the list waits for it.
    if (!sxQueryActive() && typeof sxEditing === 'function' && sxEditing()) { sxRegroupLater(); return; }
    var col = $('sessions-list-col'), at = sxQueryActive() ? null : sxAnchor(col);
    var seed = typeof sxDrawStart === 'function' && sxDrawStart();
    list.innerHTML = sxQueryActive() ? sxSearchHtml() : sxListHtml();
    if (seed) sxDrawSeed(list);
    if (typeof sxStPhase === 'function') sxStPhase(list);
    sxRestoreAnchor(col, at);
  }

  // Search (ActivityWindow.swift sessionsSearchBar 2652-2712, ControllerModel scheduleSessionSearch):
  // instant title hits from the loaded list, then the server's keyword and meaning hits, one row
  // per session, ordered by the Recency choice.
  var SX_STOP = ['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'for', 'on', 'at', 'by', 'with', 'from', 'vs', 'is', 'it', 'be', 'as', 'we', 'our'];
  function sxTokens(q) {
    var seen = {}, out = [];
    String(q).toLowerCase().split(/[^\p{L}\p{N}]+/u).forEach(function (t) { if (t.length >= 2 && SX_STOP.indexOf(t) < 0 && !seen[t]) { seen[t] = true; out.push(t); } });
    return out;
  }
  function sxScore(tokens, title, hay) {
    if (!tokens.length) return 0;
    var tl = title.toLowerCase(), hl = hay.toLowerCase(), hits = 0, inTitle = 0;
    tokens.forEach(function (t) { var a = tl.indexOf(t) >= 0, b = hl.indexOf(t) >= 0; if (!a && !b) return; hits += 1; if (a) inTitle += 1; });
    if (!hits) return 0;
    var coverage = hits / tokens.length;
    if (coverage < 0.5 && !inTitle) return 0;
    return Math.min(1, coverage * 0.65 + (inTitle / tokens.length) * 0.35);
  }
  function sxInstant(q) {
    var tokens = sxTokens(q);
    if (!tokens.length) return [];
    return sxReal().map(function (s) {
      var t = sxTitle(s), v = sxScore(tokens, t, [s.display_label || '', s.project || '', t].join('\n'));
      return v > 0 ? { s: s, snippet: t, match: 'keyword', score: v } : null;
    }).filter(Boolean).sort(function (a, b) { return b.score - a.score; }).slice(0, 20);
  }
  function sxKey(s) { var k = splitSessionId(s.provider, s.session_id || s.id); return k.provider + ':' + k.id.toLowerCase(); }
  // One session whether the id is whole or the list's 8-character prefix (ClaudeSession.sameSession).
  function sxSame(a, b) {
    if (a === b) return true;
    var x = a.split(':'), y = b.split(':');
    if (x[0] !== y[0] || !x[1] || !y[1]) return false;
    var short = x[1].length <= y[1].length ? x[1] : y[1], long = short === x[1] ? y[1] : x[1];
    return short.length >= 8 && long.indexOf(short) === 0;
  }
  function sxHits() {
    var out = [];
    SX.instant.concat(SX.remote).forEach(function (h) {
      var k = sxKey(h.s);
      for (var i = 0; i < out.length; i++) if (sxSame(sxKey(out[i].s), k)) { if (out[i].score < h.score) out[i] = h; return; }
      out.push(h);
    });
    var date = function (h) { return sxTime(h.s.modified) || sxTime(h.s.created); };
    return out.sort(function (a, b) {
      if (SX.recency === 'match') return (b.score - a.score) || (date(b) - date(a));
      if (SX.recency === 'oldest') return ((date(a) || Infinity) - (date(b) || Infinity)) || (b.score - a.score);
      return (date(b) - date(a)) || (b.score - a.score);
    });
  }
  // A hit names the session as the search found it; the list's own row carries the live state.
  function sxListed(s) {
    var k = sxKey(s);
    var row = (SX.rows || []).filter(function (x) { return sxSame(sxKey(x), k); })[0];
    return row || s;
  }
  function sxSearchHtml() {
    var hits = sxHits();
    if (!hits.length) {
      if (SX.searching) return '<p class="cx-note sx-looking">Looking up…</p>';
      if (SX.searchError) return sxEmpty(SX.searchError);
      return sxEmpty('No sessions match that lookup.');
    }
    var rows = hits.map(function (h) { return { s: sxListed(h.s), h: h }; });
    var amb = sxAmbiguous(sxVisible().concat(rows.map(function (x) { return x.s; })));
    return '<div class="cx-list sx-list">' + rows.map(function (x) { return sxRow(x.s, x.h, amb); }).join('') + '</div>';
  }
  // The words Control shows when meaning search is not available (em dashes made periods).
  function sxSemanticHint(reason) {
    reason = String(reason || '');
    if (reason.indexOf('server_error_') === 0) return 'Keyword only. The server returned ' + reason.slice('server_error_'.length);
    if (reason === 'server_too_old') return 'Keyword only. Meaning search needs a server update';
    if (reason === 'server_unreachable') return 'Keyword only. The server did not answer in time';
    if (reason === 'no_server_token') return 'Keyword only. No server token available';
    if (reason === 'no_session_embeddings' || reason === 'embeddings_unreachable') return 'Keyword only. Meaning search needs an OpenAI key';
    return 'Keyword only. Meaning search is unavailable';
  }
  function searchSessions() {
    var input = $('sessions-q');
    var q = input ? input.value.trim() : '';
    clearTimeout(SX.searchTimer);
    SX.q = q;
    if (q.length < 2) { renderSessionGroups(); return; }
    if (q !== SX.ranFor) SX.remote = [];
    SX.instant = sxInstant(q);
    SX.searchError = '';
    SX.searching = true;
    var mine = ++SX.searchSeq;
    renderSessionGroups();
    api('/api/agent-sessions/search?q=' + encodeURIComponent(q) + '&limit=20').then(function (d) {
      if (mine !== SX.searchSeq) return;
      SX.remote = ((d && d.hits) || []).map(function (h) {
        return { s: h, snippet: h.snippet || '', match: h.match || 'keyword', score: Number(h.score) || Math.max(Number(h.keywordScore) || 0, Number(h.semanticScore) || 0) };
      });
      SX.semantic = !!(d && d.semanticAvailable === true);
      SX.semanticReason = (d && d.semanticReason) || '';
      SX.searching = false; SX.ranFor = q;
      renderSessionGroups();
    }, function (err) {
      if (mine !== SX.searchSeq) return;
      SX.searching = false; SX.ranFor = q; SX.remote = [];
      if (!SX.instant.length) SX.searchError = (err && err.message) || 'The lookup failed.';
      renderSessionGroups();
    });
  }
  // ── Meaning search (W1, 7.0.x): "Find a session about this", as COS Control's command panel does it
  // (SetupAssistant.swift 1476-1900). POST /api/agent-sessions/find takes exactly { query, consentedProvider, stage }
  // (routes/session-find.ts:45-51). Nothing is sent before the person says yes for the decision model that decides search
  // now. A yes for Jev is no yes for SubQ. The yes is kept in this browser only (the Mac keeps its own).
  var MEANING_STORE = 'cos.web.meaningConsent';
  var MEANING_NAME = { jev: 'Jev', subq: 'SubQ' };
  var MEANING_TITLE = { consent_required: 'Meaning search needs your okay', provider_changed: 'The decision model changed',
    decision_not_configured: 'Meaning search needs a key', jev_not_configured: 'Meaning search needs a key', sessions_off: 'Sessions are off',
    find_off: 'Meaning search is off', cap_reached: 'Meaning search is used up for today', breaker_open: 'Meaning search is paused',
    query_too_short: 'Type a few more words', failed: 'Meaning search did not answer' };
  var MEANING_STRENGTH = { strong: 'Strong match', likely: 'Likely match', possible: 'Possible match' };
  var MEANING = { view: null, at: 0 };
  function meaningChoices() {
    try { var v = JSON.parse(localStorage.getItem(MEANING_STORE) || '{}'); return v && typeof v === 'object' && !Array.isArray(v) ? v : {}; } catch (e) { return {}; }
  }
  function meaningChoose(provider, choice) {
    if (!MEANING_NAME[provider]) return;
    var c = meaningChoices();
    if (choice === 'on' || choice === 'never') c[provider] = choice; else delete c[provider];
    try { localStorage.setItem(MEANING_STORE, JSON.stringify(c)); } catch (e) { /* private mode: the question comes back next time */ }
  }
  // GET /api/decision-provider: the model that decides search now, whether its key is saved, and whether this server can
  // find sessions by meaning at all (capabilities.sessionFind). Read again after a minute, or after a refusal.
  function meaningSettings(force) {
    if (!force && MEANING.view && Date.now() - MEANING.at < 60000) return Promise.resolve(MEANING.view);
    return api('/api/decision-provider').then(function (d) {
      var p = d && d.effective ? d.effective.search : null;
      p = MEANING_NAME[p] ? p : null;
      MEANING.view = { provider: p, keyed: !!(p && d.configured && d.configured[p] === true), capable: !!(d && d.capabilities && d.capabilities.sessionFind === true) };
      MEANING.at = Date.now();
      return MEANING.view;
    });
  }
  function meaningConsentText(provider) {
    return 'Each search sends the words you type here, plus the title and first 150 characters of the first prompt from up to 508 recent sessions, to ' +
      MEANING_NAME[provider] + '. Emails, links, home-folder paths and key-shaped text are removed first. Names and other details are not.' +
      (provider === 'subq' ? ' SubQ keeps what it is sent.' : '');
  }
  function meaningConsentHtml(provider) {
    // Lead decision (11/09): the choice is kept in this browser only, and the card says so.
    return '<div class="list meaning-consent"><p class="empty"><strong>Find sessions by meaning with ' + esc(MEANING_NAME[provider]) + '?</strong>' + esc(meaningConsentText(provider)) +
      ' ' + esc('Your choice applies to this browser only.') + '</p>' +
      '<div class="row-actions"><button type="button" class="btn small primary" data-action="meaning-consent" data-provider="' + esc(provider) + '" data-choice="on">Turn on</button>' +
      '<button type="button" class="btn small" data-action="meaning-consent" data-provider="' + esc(provider) + '" data-choice="never">Never</button></div></div>';
  }
  function meaningRows(q, d) {
    var rows = (d && Array.isArray(d.rows)) ? d.rows : [];
    return '<h2 class="group-title"><span>About \u201c' + esc(q) + '\u201d</span><span>' + rows.length + '</span></h2><div class="list">' + rows.map(function (r) {
      var s = { provider: r.provider, session_id: r.session_id, display_label: r.display_label, custom_title: r.custom_title, first_prompt: r.first_prompt, project: r.project,
        modified: r.modified, last_activity_at: r.last_activity_at, alive: r.alive, pinned: r.pinned, slug: r.slug };
      return sessionRow(s, MEANING_STRENGTH[r.strength] || MEANING_STRENGTH.possible);
    }).join('') + '</div>';
  }
  function meaningRun(q, provider, stage) {
    return api('/api/agent-sessions/find', { method: 'POST', body: { query: q, consentedProvider: provider, stage: stage }, timeoutMs: 90000 }).then(function (d) {
      if (d && d.available === false) {
        if (d.reason === 'provider_changed') MEANING.view = null;
        return emptyBox(MEANING_TITLE[d.reason] || 'Meaning search did not run', d.message || '');
      }
      var rows = (d && Array.isArray(d.rows)) ? d.rows : [];
      // The first stage reads the newest 254 sessions; with nothing there, look once further back (Control's "Looking further back").
      if (!rows.length && stage === 'first') return meaningRun(q, provider, 'full');
      if (!rows.length) return emptyBox('Nothing close by meaning', 'Checked ' + (Number(d && d.asked) || 0) + ' sessions. Try other words, or search by words.');
      return meaningRows(q, d);
    });
  }
  function findByMeaning(q) {
    return meaningSettings(false).then(function (m) {
      if (!m.capable) return emptyBox('Meaning search is not on here', 'This COS server cannot find sessions by meaning. Search by words instead.');
      if (!m.provider || !m.keyed) return emptyBox('Meaning search needs a decision model', 'Choose Jev or SubQ in Settings, then save its key in COS Control on your Mac: search Settings there for Jev key or SubQ key.');
      var choice = meaningChoices()[m.provider];
      if (choice === 'never') return emptyBox('Meaning search is off in this browser', 'You chose Never for ' + MEANING_NAME[m.provider] + '.') +
        '<div class="row-actions"><button type="button" class="btn small" data-action="meaning-consent" data-provider="' + esc(m.provider) + '" data-choice="ask">Ask me again</button></div>';
      if (choice !== 'on') return meaningConsentHtml(m.provider);
      return meaningRun(q, m.provider, 'first');
    }).catch(function (err) { return emptyBox('Meaning search did not run', (err && err.message) || ''); });
  }
  // ── end meaning search

  // The hooks banner (ActivityWindow.swift 2867-2905). Installing hooks writes to the Mac's Claude
  // settings, which stays a Mac action, so the web names where to do it.
  function loadSessionHooks() {
    if (Date.now() - SX.hooksAt < 60000) { paintHooks(); return; }
    SX.hooksAt = Date.now();
    api('/api/session-hooks/status').then(function (d) {
      SX.hooks = (d && d.sessionHooks && d.sessionHooks.state) || null;
      // 7.0.34 (X1): the 8 hour question wait is on by default and offered until this Mac reinstalls its hooks.
      SX.hooksOffer = !!(d && d.sessionHooks && d.sessionHooks.questionWait && d.sessionHooks.questionWait.offered === true);
      paintHooks();
    }, function (err) { SX.hooks = err && err.status === 404 ? 'route_absent' : null; SX.hooksOffer = false; paintHooks(); });
  }
  // 7.0.34 (X1): "Not now" puts the 8 hour offer away in THIS browser only. A store that cannot be read or written
  // just means the line shows again; a hooks-problem line is never hidden by it.
  var SX_OFFER_HIDE_KEY = 'cos.sx.questionWaitOfferHidden';
  function offerHidden() {
    try { return typeof localStorage === 'object' && !!localStorage && localStorage.getItem(SX_OFFER_HIDE_KEY) === '1'; } catch (_e) { return false; }
  }
  function hideOffer() {
    try { if (typeof localStorage === 'object' && localStorage) localStorage.setItem(SX_OFFER_HIDE_KEY, '1'); } catch (_e) { /* not kept: it shows next visit */ }
  }
  function paintHooks() {
    var el = $('sessions-hooks'); if (!el) return;
    var st = SX.hooks;
    if (['missing', 'drift', 'script_outdated', 'route_absent'].indexOf(st) < 0) {
      // 7.0.34 (X1): read-only, no dot. A hooks problem above already says Reinstall hooks, so this shows only
      // when there is none (A8: each thing once). Installing hooks stays a Mac action.
      var offer = st === 'installed' && SX.hooksOffer && !SX.offerPutAway && !offerHidden();
      el.innerHTML = offer
        ? '<div class="sx-hooks"><span>' + esc('Questions can now wait up to 8 hours.') + ' <span class="sx-hooks-where">' + esc('In COS Control on your Mac, choose Reinstall hooks.') + '</span> <button type="button" class="sx-link" data-sx-offer="hide">' + esc('Not now') + '</button></span></div>'
        : '';
      var notNow = offer && el.querySelector ? el.querySelector('[data-sx-offer="hide"]') : null;
      if (notNow) notNow.onclick = function () { SX.offerPutAway = true; hideOffer(); paintHooks(); };
      return;
    }
    // 7.0.33 A8: plain words, then what to do.
    var text = st === 'route_absent' ? 'Whether a session is working or waiting needs a newer COS on your Mac.'
      : st === 'missing' ? 'COS cannot yet tell when a Claude Code session is working or waiting on you.'
      : 'COS\u2019s link to Claude Code needs a refresh, so working and waiting may be out of date.';
    var where = st === 'route_absent' ? 'Update it from COS Control on your Mac.' : 'In COS Control on your Mac, choose ' + (st === 'missing' ? 'Install hooks' : 'Reinstall hooks') + '.';
    el.innerHTML = '<div class="sx-hooks"><span class="sx-hooks-dot" aria-hidden="true"></span><span>' + esc(text) + ' <span class="sx-hooks-where">' + esc(where) + '</span></span></div>';
  }

  // The view switch: Sessions | Usage | COS cost. A reader belongs to Sessions, so another view
  // closes it; the route repaints the pane and names the view in the breadcrumb.
  function setSessionsView(v, fromCompanion) {
    if (!SX_VIEWS[v] || v === SX.view) return;
    if (v === 'usage' && PANES.planRuler) PANES.planRuler.overview(fromCompanion === true);
    SX.view = v; sxSave();
    go('sessions');
  }

  // Start's first turn (the approved Start preview): the assistant, a reasoning effort, one skill, and photos or files.
  // Only what the agent genuinely runs is offered. Efforts: the ones /api/models says that agent takes
  // (lib/model-efforts.ts), out of the preview's Medium, High and Extra high; the server takes no Medium today, so it is
  // not shown. A skill: Claude takes any catalog skill; Codex only the canonical `.agents/skills` ones (/api/skills says
  // `codex: true` with the workspace-relative SKILL.md path), never a Claude-only command. Claude's bridge runs a leading
  // /skill, so a Claude start with words and text files only sends `/skill words`. A photo, video or PDF puts the
  // bridge's own words ahead of the prompt (claude-bridge.ts fullQuery), and Codex runs no slash commands, so those
  // starts send an ordinary request naming the skill (and its SKILL.md path when canonical), with the files still in
  // that same first turn. That request never begins with "/", whatever the words are. Files:
  // the COS chat's attach kit, as the Ask sheet sends them to the same route, where durable jobs take them (askOn).
  // A retry sends the same admission again (clientJobId, words, effort, skill, file ids), which the server replays
  // rather than runs twice. After a try whose answer never came, a changed draft is sent only once the earlier try is
  // known not to have reached the Mac; if it did, that session is the one shown.
  var START_EFFORTS = { medium: 'Medium', high: 'High', xhigh: 'Extra high' };
  var START_SKILL_TEXT = ['text/plain', 'text/markdown', 'text/csv', 'application/json'];
  var START_SKILL_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/;
  // Only a workspace-relative canonical path, with no hop out of `.agents/skills`.
  var START_SKILL_PATH_RE = /^\.agents\/skills\/(?:[A-Za-z0-9_][A-Za-z0-9_.-]*\/){1,8}SKILL\.md$/;
  function startSkillPath(p) { return typeof p === 'string' && p.length <= 240 && START_SKILL_PATH_RE.test(p) && p.split('/').indexOf('..') < 0 ? p : ''; }
  // The first-turn query for a chosen skill. `slash`: Claude with nothing but text files.
  function startSkillQuery(s, words, slash) {
    if (!s) return words;
    if (slash) return '/' + s.name + ' ' + words;
    var lead = s.path
      ? 'Use the "' + s.name + '" skill for this request: read ' + s.path + ' and follow it.'
      : 'Use the "' + s.name + '" skill for this request.';
    return lead + '\n\n' + words;
  }
  function wireSessionStart(form) {
    var dialog = $('session-start-dialog'), model = $('session-start-model'), prompt = $('session-start-prompt');
    var submit = $('session-start-submit'), cancel = $('session-start-cancel'), status = $('session-start-status');
    var receipt = $('session-start-receipt'), sending = false, attempt = null, lastJob = '', opens = 0;
    var effortBox = $('session-start-effort'), effortList = $('session-start-efforts'), clip = $('session-start-clip');
    var skillsToggle = $('session-start-skills-toggle'), skillsPanel = $('session-start-skills'), skillFind = $('session-start-skill-find');
    var skillList = $('session-start-skill-list'), picks = $('session-start-picks'), filesBox = $('session-start-files');
    var providers = {}, efforts = null, effortChosen = '', skills = null, skillsAt = 0, skill = '', files = null, hinted = '';
    function kit() { var c = window.COSWeb && window.COSWeb.cosChat; return c && c.attach ? c.attach : null; }
    function filesOn() { var k = kit(); return !!(k && k.askOn()); }
    function box() {
      var k = kit(); if (!k) return null;
      if (!files) files = k.box({
        changed: paintFiles,
        removed: function () { paint(); },
        signedOut: function () { status.textContent = 'This browser was signed out. Your message and files are kept. Sign in, then tap Retry on each file.'; }
      });
      return files;
    }
    function filesState() {
      var k = kit(); if (!k || !files || !files.atts.length) return 'none';
      return k.pending(files) ? 'waiting' : k.failed(files) ? 'failed' : 'ready';
    }
    function providerOf(id) { return providers[id] || ''; }
    function effortValues() {
      var by = efforts && efforts.byAgent && efforts.byAgent[providerOf(model.value)];
      return (Array.isArray(by) ? by : []).map(function (c) { return c && c.value; }).filter(function (v) { return START_EFFORTS[v]; });
    }
    function chosenEffort() {
      var list = effortValues(); if (!list.length) return '';
      if (list.indexOf(effortChosen) >= 0) return effortChosen;
      return list.indexOf(efforts.default) >= 0 ? efforts.default : list.indexOf('high') >= 0 ? 'high' : list[0];
    }
    // The skills this assistant can run: Claude, the whole catalog; Codex, only canonical `.agents` ones.
    function skillsFor() {
      var p = providerOf(model.value);
      if (p === 'claude') return skills || [];
      if (p === 'codex') return (skills || []).filter(function (s) { return s.codex; });
      return [];
    }
    function skillOn() { return skillsFor().length > 0; }
    // The chosen skill while it can go: this assistant takes it, and it is still in this Mac's catalog.
    function namedSkill() {
      if (!skill) return null;
      return skillsFor().filter(function (s) { return s.name === skill; })[0] || null;
    }
    // Claude runs a leading /skill only when nothing but text files go with it.
    function slashSkill() {
      return providerOf(model.value) === 'claude' && !(files && files.atts.some(function (t) { return START_SKILL_TEXT.indexOf(String(t.mime || '').toLowerCase()) < 0; }));
    }
    function hint() {
      var st = filesState();
      if (st === 'waiting') return 'Uploading. Start session waits for it.';
      if (st === 'failed') return 'A file did not upload. Retry it or remove it, then start the session.';
      return '';
    }
    function paint() {
      var st = filesState();
      submit.disabled = sending || !model.value || !prompt.value.trim() || st === 'waiting' || st === 'failed';
      cancel.disabled = sending;
      prompt.readOnly = sending;
      model.disabled = sending || !model.options.length;
      skillsToggle.disabled = sending;
      [effortList, picks, filesBox, clip].forEach(function (el) {
        Array.prototype.forEach.call(el.querySelectorAll('input, button'), function (c) { c.disabled = sending || (c.type === 'file' && !!files && files.atts.length >= kit().max); });
      });
      // The line under the form says what holds Start back; a refusal from the server stays until something changes.
      var h = sending ? '' : hint();
      if (h || (hinted && status.textContent === hinted)) status.textContent = h;
      hinted = h;
    }
    function paintEfforts() {
      var list = effortValues(), cur = chosenEffort();
      effortBox.hidden = !list.length;
      // Rebuilt only when the set changes, so a focused choice keeps its node.
      if (effortList.getAttribute('data-set') !== list.join(',')) {
        effortList.setAttribute('data-set', list.join(','));
        effortList.replaceChildren();
        list.forEach(function (v) {
          var label = document.createElement('label'), radio = document.createElement('input'), name = document.createElement('span');
          radio.type = 'radio'; radio.name = 'session-start-effort'; radio.value = v;
          name.textContent = START_EFFORTS[v];
          label.appendChild(radio); label.appendChild(name); effortList.appendChild(label);
        });
      }
      Array.prototype.forEach.call(effortList.querySelectorAll('input'), function (r) { r.checked = r.value === cur; });
    }
    // Claude's skills read as its slash commands; Codex runs none, so its skills show by name.
    function skillLabel(name) { return (providerOf(model.value) === 'claude' ? '/' : '') + name; }
    function paintSkills() {
      var named = namedSkill();
      skillsToggle.hidden = !skillOn();
      if (!skillOn() && !skillsPanel.hidden) pickSkills(false);
      picks.replaceChildren();
      if (named) {
        var chip = document.createElement('button');
        chip.type = 'button'; chip.setAttribute('data-start-unskill', '1'); chip.setAttribute('aria-label', 'Remove skill ' + skillLabel(named.name));
        chip.textContent = skillLabel(named.name) + ' ×';
        picks.appendChild(chip);
      }
      picks.hidden = !named;
      if (!skillsPanel.hidden) listSkills();
      paint();
    }
    function listSkills() {
      var q = skillFind.value.trim().toLowerCase(), shown = 0;
      skillList.replaceChildren();
      skillsFor().forEach(function (s) {
        if (shown >= 50 || s.name === skill || (q && (s.name + ' ' + s.description).toLowerCase().indexOf(q) < 0)) return;
        var b = document.createElement('button'), about = document.createElement('small');
        b.type = 'button'; b.setAttribute('data-start-skill', s.name);
        b.textContent = skillLabel(s.name);
        if (s.description) { about.textContent = s.description; b.appendChild(about); }
        skillList.appendChild(b); shown++;
      });
      if (!shown) skillList.textContent = 'No matching skills';
    }
    function pickSkills(on) {
      skillsPanel.hidden = !on;
      skillsToggle.setAttribute('aria-expanded', on ? 'true' : 'false');
      if (on) { skillFind.value = ''; listSkills(); skillFind.focus(); }
    }
    function loadSkills() {
      if (skills && Date.now() - skillsAt < 60000) return paintSkills();
      api('/api/skills').then(function (d) {
        skills = (d && Array.isArray(d.skills) ? d.skills : []).filter(function (s) { return s && typeof s.name === 'string' && START_SKILL_RE.test(s.name); })
          .map(function (s) {
            // Codex gets a skill only when the server says so and names its canonical SKILL.md; an older server says
            // neither, so Codex is offered none.
            var path = startSkillPath(s.canonicalPath);
            return { name: s.name, description: typeof s.description === 'string' ? s.description : '', codex: s.codex === true && !!path, path: path };
          });
        skillsAt = Date.now(); paintSkills();
      }, function () { skills = skills || []; paintSkills(); });
    }
    function paintClip() {
      var k = kit();
      if (!filesOn()) { clip.innerHTML = ''; return; }
      if (!clip.querySelector('[data-start-file]')) clip.innerHTML = k.cameraHtml('data-start-file') + k.clipHtml('data-start-file');
    }
    function paintFiles() {
      var k = kit(), st = filesState();
      filesBox.innerHTML = st === 'none' ? '' : k.chipsHtml(files, 'data-start-act');
      filesBox.hidden = st === 'none';
      paintClip(); paint();
    }
    function addFiles(list) {
      var k = kit(), b = box(); if (!k || !b || !filesOn() || sending || !list || !list.length) return;
      var refusals = k.add(b, list);
      paintFiles();
      if (refusals.length) status.textContent = refusals.join(' ');
    }
    var retryModels = $('session-start-retry-models');
    function loadStartModels() {
      var generation = ++opens, chosen = model.value;
      retryModels.hidden = true;
      model.replaceChildren();
      providers = {};
      status.textContent = 'Checking available assistants…'; hinted = '';
      pickSkills(false);
      paintEfforts(); paintSkills(); paintFiles();
      var k = kit(); if (k && !k.askOn()) k.ensureCaps().then(function () { if (generation === opens) paintFiles(); }, function () {});
      ensurePane('work', 10000).then(function (work) {
        return work.sessionModels(true).then(function (models) {
          if (!dialog.open || generation !== opens) return;
          if (!models) throw new Error('Could not read the assistants on this Mac.');
          models.filter(function (m) { return m.available && (m.provider === 'claude' || m.provider === 'codex'); })
            .forEach(function (m) { providers[m.id] = m.provider; model.add(new Option(m.title, m.id)); });
          efforts = work.sessionEfforts ? work.sessionEfforts() : null;
          model.value = Array.from(model.options).some(function (o) { return o.value === chosen; }) ? chosen : work.defaultSessionModel(models);
          status.textContent = model.value ? '' : 'No Claude or Codex model is available on this Mac.';
          paintEfforts(); loadSkills(); paint();
        });
      }).catch(function (err) {
        if (!dialog.open || generation !== opens) return;
        status.textContent = err.message;
        retryModels.hidden = false;
      });
    }
    retryModels.onclick = loadStartModels;
    function open() {
      if (dialog.open) return;
      dialog.showModal();
      loadStartModels();
    }
    // 7.0.110 audit A6: a tap on the dark area around the dialog closes it, as every other sheet here does, but only
    // while nothing is typed: the first message is his and is never thrown away by a stray tap.
    if (typeof backdropClose === 'function') backdropClose(dialog, function () { return !String(prompt && prompt.value || '').trim(); });
    function showJob(job, id, pass) {
      if (lastJob !== id || !job || job.clientJobId !== id || job.generation !== 1) return;
      var native = job.provider === 'claude' ? job.cliSessionId : job.provider === 'codex' ? job.codexThreadId : '';
      if (native && job.providerOwnershipConfirmedAt && ['running', 'answer_ready', 'completed'].includes(job.status)) {
        var link = document.createElement('a');
        link.href = '#/sessions/' + encodeURIComponent(job.provider) + '/' + encodeURIComponent(native);
        link.textContent = 'Open session';
        receipt.replaceChildren(link);
        return;
      }
      if (['failed', 'interrupted', 'canceled'].includes(job.status)) {
        receipt.textContent = job.error && job.error.message || 'The session ended before it could open.';
        return;
      }
      receipt.textContent = job.status === 'completed' ? 'Session finished.' : 'Session requested. Waiting for the assistant…';
      if (job.status === 'completed') return;
      if (pass >= 8) { receipt.textContent = 'Session requested. ' + (pullOn() ? 'Pull down to check its progress' : 'Refresh the list to check its progress') + '.'; return; }
      setTimeout(function () {
        if (lastJob !== id) return;
        api('/api/query-jobs/by-client/' + id + '?generation=1').then(function (data) {
          showJob(data.job, id, pass + 1);
        }, function () { if (lastJob === id) receipt.textContent = 'Session requested. ' + (pullOn() ? 'Pull down to check its progress' : 'Refresh the list to check its progress') + '.'; });
      }, Math.min(1000 * (pass + 1), 5000));
    }
    // What Start would send now. The key is the admission's identity: the same key re-sends the same clientJobId.
    function draft() {
      var k = kit(), words = prompt.value.trim(), picked = model.value, effort = chosenEffort();
      var named = namedSkill();
      var ids = k && files && filesState() === 'ready' ? k.ids(files) : [];
      var query = startSkillQuery(named, words, slashSkill());
      return { words: words, model: picked, effort: effort, query: query, ids: ids, key: JSON.stringify([words, picked, effort, query, ids]) };
    }
    function admission(d) {
      var body = { clientJobId: webJobId(), generation: 1, query: d.query, model: d.model };
      if (d.effort) body.effort = d.effort;
      if (d.ids.length) body.attachmentIds = d.ids.slice();
      if (providerOf(d.model) !== 'codex') body.sessionName = d.words.split(/\r?\n/)[0].slice(0, 70);
      return { key: d.key, ids: d.ids.slice(), body: body, unsure: false };
    }
    // A refusal the server gave (other than a timeout) means nothing was admitted. Anything else may have landed.
    function refused(err) { return !!err && err.status >= 400 && err.status < 500 && err.status !== 408; }
    function earlierJob(id) {
      return api('/api/query-jobs/by-client/' + id + '?generation=1').then(function (d) {
        if (d && d.job && d.job.clientJobId === id && d.job.generation === 1) return d.job;
        throw new Error('Could not verify the previous session. Your draft is saved here. Try again.');
      }, function (err) {
        if (err && err.status === 404) return null;
        throw new Error('Could not check whether your last try reached your Mac, so nothing was sent. Try again.');
      });
    }
    function started(job, a) {
      lastJob = a.body.clientJobId;
      receipt.hidden = false; showJob(job, lastJob, 0);
      // The files that went leave the box; any added while it sent stay for the next Start.
      var k = kit(); if (k && files && a.ids.length) k.take(files, a.ids);
      attempt = null; prompt.value = ''; skill = ''; paintSkills(); paintFiles();
      dialog.close(); loadSessions(true);
    }
    cancel.onclick = function () { dialog.close(); };
    dialog.addEventListener('cancel', function (e) {
      if (sending) { e.preventDefault(); return; }
      // Escape in the skill list closes the list, not the form.
      if (!skillsPanel.hidden) { e.preventDefault(); pickSkills(false); skillsToggle.focus(); }
    });
    dialog.addEventListener('close', function () { pickSkills(false); });
    form.addEventListener('input', function (e) { if (e.target === skillFind) listSkills(); else paint(); });
    form.addEventListener('change', function (e) {
      var t = e.target;
      // A skill the new assistant cannot run (a Claude-only one, on Codex) is let go rather than kept unseen.
      if (t === model) { if (!namedSkill()) skill = ''; paintEfforts(); paintSkills(); return; }
      if (t.name === 'session-start-effort' && t.checked) { effortChosen = t.value; return; }
      if (t.hasAttribute && t.hasAttribute('data-start-file')) { var list = Array.prototype.slice.call(t.files || []); t.value = ''; addFiles(list); }
    });
    prompt.addEventListener('paste', function (e) {
      var k = kit(), list = k && filesOn() ? k.pasted(e) : null;
      if (list) { e.preventDefault(); addFiles(list); }
    });
    form.addEventListener('click', function (e) {
      var t = e.target && e.target.closest ? e.target.closest('button') : null;
      if (!t || sending || !form.contains(t)) return;
      var k = kit();
      if (t === skillsToggle) return pickSkills(skillsPanel.hidden);
      if (t.hasAttribute('data-start-skill')) {
        skill = t.getAttribute('data-start-skill'); pickSkills(false); paintSkills(); skillsToggle.focus(); return;
      }
      if (t.hasAttribute('data-start-unskill')) { skill = ''; paintSkills(); (skillsToggle.hidden ? prompt : skillsToggle).focus(); return; }
      var act = t.getAttribute('data-start-act'), id = t.getAttribute('data-att');
      if (!k || !files || !id) return;
      if (act === 'att-remove') { k.remove(files, id); prompt.focus(); }
      else if (act === 'att-retry') k.retry(files, id);
    });
    form.addEventListener('submit', async function (e) {
      e.preventDefault();
      var d = draft();
      if (sending || submit.disabled || !d.words || !d.model) return;
      sending = true; paint(); status.textContent = 'Starting session…';
      try {
        // A changed draft, or a new message era, after a try that may have landed: look for that try first, so one
        // Start never makes two sessions.
        if (attempt && attempt.unsure && (attempt.key !== d.key || !attempt.body.messageEra)) {
          var earlier = await earlierJob(attempt.body.clientJobId);
          if (earlier) {
            if (attempt.key === d.key) { started(earlier, attempt); return; }
            lastJob = attempt.body.clientJobId;
            receipt.hidden = false; showJob(earlier, lastJob, 0);
            attempt = null;
            status.textContent = 'Your previous session started. Your edited draft is here. Start session again to send it as a new session.';
            return;
          }
          if (attempt.key !== d.key) attempt = null; else attempt.unsure = false;
        }
        if (!attempt || attempt.key !== d.key) attempt = admission(d);
        // Like Mac work-new, leave the conversation ID to the server. Reuse the admission ID on a retry.
        if (!attempt.body.messageEra) {
          var counter = await api('/api/message-counter');
          if (!counter.era) throw new Error('Could not read the current message counter. Try again.');
          attempt.body.messageEra = counter.era;
        }
        var data, a = attempt;
        try { data = await api('/api/query-jobs', { method: 'POST', body: a.body, timeoutMs: 30000 }); }
        catch (err) { if (!refused(err)) a.unsure = true; throw err; }
        if (!data || !data.job || data.job.clientJobId !== a.body.clientJobId || data.job.generation !== 1) {
          a.unsure = true;
          throw new Error('Could not confirm the session. Retry to check the same request.');
        }
        started(data.job, a);
      } catch (err) {
        if (err.code === 'message_era_mismatch' && attempt) delete attempt.body.messageEra;
        status.textContent = err.message || 'Could not confirm the session. Try again.';
        hinted = '';
      } finally { sending = false; paint(); }
    });
    return open;
  }
  var startSessionForm = $('session-start-form');
  var openSessionStart = startSessionForm && wireSessionStart(startSessionForm);

  // Pane-level events for this pane's own controls (data-sx). Sends, Stop, Fork and the queue
  // keep their data-action names, which the shared listener handles.
  function wireSessionLauncher(pane) {
    var button = pane.querySelector('.sx-start-session');
    var heading = pane.querySelector('.sx-lh-top');
    var search = $('sessions-search-form'), input = $('sessions-q');
    if (!button || !heading || !search || !input) return;
    var folded = window.matchMedia('(max-width: 599px)');
    function place() {
      var row = folded.matches ? search.parentElement : heading;
      if (button.parentElement !== row) {
        var focused = document.activeElement === button;
        row.appendChild(button);
        if (focused) button.focus({ preventScroll: true });
      }
      input.placeholder = folded.matches ? 'Search sessions' : 'Search titles and transcripts';
    }
    place();
    folded.addEventListener('change', place);
  }
  var sxPane = $('pane-sessions');
  if (sxPane) {
    wireSessionLauncher(sxPane);
    sxListWatch();
    window.matchMedia('(min-width: 600px)').addEventListener('change', sxPlaceViewPicker);
    sxPaintSort();
    sxPane.addEventListener('click', function (e) {
      var t = e.target.closest('[data-sx]');
      if (!t || !sxPane.contains(t)) return;
      var act = t.getAttribute('data-sx'), rd = state.reading;
      if (act === 'start-session' && openSessionStart) return openSessionStart();
      if (act === 'view') { sxViewMenu(false); return setSessionsView(t.getAttribute('data-view'), t.id === 'sessions-plan-companion'); }
      if (act === 'view-menu') return sxViewMenu();
      if (act === 'sections') { sxViewMenu(false); return openMenu(); }
      // The build after 7.0.43: Go to the question lands on the card's top (its question first), not the card's end.
      if (act === 'goto-question') { sxToQuestion(); sxGoQuestionPaint(); var gq = $('session-questions'), first = gq && gq.querySelector('button, input, [tabindex]'); if (first && first.focus) first.focus({ preventScroll: true }); return; }
      if (act === 'fold' && t.getAttribute('data-g') === 'pinned') { sxPinnedSet(!sxPinnedOpen()); return renderSessionGroups(); }
      if (act === 'fold') { var g = t.getAttribute('data-g'), isF = g.indexOf('f:') === 0; SXL.open[g] = isF ? SXL.open[g] === false : !SXL.open[g]; return renderSessionGroups(); }
      if (/^(row-menu|org-|folder-|new-folder|rename-clear|inline-cancel)/.test(act)) { e.stopPropagation(); return sxOrgClick(act, t); }
      if (act === 'older-more') return sxLoadOlder(false, true);
      if (act === 'clock') { SX.clock = t.getAttribute('data-clock'); sxSave(); return renderSessionGroups(); }
      if (act === 'refresh') {
        sxViewMenu(false);
        if (SX.view !== 'sessions') return renderUsageView(true);
        sxLoadOlder(true);
        SX.hooksAt = 0;
        loadSessions(true);
        if (sxQueryActive()) searchSessions();
        return;
      }
      if (act === 'clear') { var input = $('sessions-q'); input.value = ''; searchSessions(); input.focus(); return; }
      if (act === 'share-checklist') return shareChecklist(t);
      if (act === 'copy-session') return copySessionBrief();
      if (act === 'check-delivery' && rd) return sxCheckDelivery(rd);
      if (/^dock-/.test(act)) return sxDockClick(act);
      if (act === 'full') { if (SX_SPLIT) SX_SPLIT.toggleFull(); return; }
      if (act === 'reader-fullscreen' && rd) return sxReaderFullscreen(t);
      if (act === 'retry' && rd) { rd.refusal = null; renderVerdict(rd); return sendSessionTurn(!!rd.retryFork); }
      if (act === 'caution-send' && rd) { rd.cautionAck = true; rd.cautionAsk = false; renderVerdict(rd); if (rd.cautionVia === 'phone') { rd.cautionVia = null; return approveOnPhone(); } return sendSessionTurn(false); }
      if (act === 'caution-cancel' && rd) { rd.cautionAsk = false; rd.cautionVia = null; renderVerdict(rd); return; }
      if (act === 'turnend' && rd) return sendTurnEndChoice(rd, Number(t.getAttribute('data-i')));
      if (act === 'usage-clear') { SX.uTool = 'All tools'; SX.uModel = 'All models'; SX.uToolBefore = null; uSliceChanged(); return paintUsage(); }
      if (act === 'usage-range') return uOpenRange(t, true);
    });
    document.addEventListener('keydown', function (e) {
      if (e.key !== 'Escape' || e.defaultPrevented || !document.documentElement.classList.contains('sx-reader-fullscreen') ||
          document.querySelector('dialog[open], [aria-modal="true"]:not([hidden]):not(.hidden)')) return;
      var button = sxPane.querySelector('[data-sx="reader-fullscreen"]');
      if (button) { sxReaderFullscreen(button); button.focus({ preventScroll: true }); }
    });
    sxPane.addEventListener('keydown', sxDockKey);
    sxPane.addEventListener('pointerdown', sxDockDown);
    sxPane.addEventListener('input', function (e) {
      if (e.target.id !== 'sessions-q') return;
      clearTimeout(SX.searchTimer);
      if (e.target.value.trim().length < 2) { searchSessions(); return; }
      // The last answer belonged to other words: until this one lands, the instant title hits stand alone.
      SX.q = e.target.value.trim();
      if (SX.q !== SX.ranFor) { SX.remote = []; SX.searching = true; }
      SX.instant = sxInstant(SX.q);
      renderSessionGroups();
      SX.searchTimer = setTimeout(searchSessions, 350);
    });
    // 7.0.23 step 2b-2: New folder and the renames are inline forms in the list.
    sxPane.addEventListener('submit', function (e) {
      var f = e.target;
      if (!f || !f.matches || !f.matches('form.sx-inline')) return;
      e.preventDefault();
      sxOrgSubmit(f);
    });
    sxPane.addEventListener('change', function (e) {
      if (e.target.hasAttribute && e.target.hasAttribute('data-checklist-item')) return toggleChecklistItem(e.target);
      var id = e.target.id;
      // 7.0.23 step 2b: one sort menu. Updated or Opened orders the groups (the rows move together: the list redraws
      // at once, not on rest, because the person chose it); while searching it is Best match or Updated.
      if (id === 'sessions-sort') {
        var v = e.target.value;
        if (sxQueryActive()) SX.recency = v === 'match' ? 'match' : 'newest';
        else { SX.clock = v === 'opened' ? 'opened' : 'updated'; SXL.place = null; }
        sxSave(); return renderSessionGroups();
      }
      // Custom dates opens the date sheet; the menu goes back to the range in force if it is cancelled.
      if (id === 'usage-period') { if (e.target.value === U_CUSTOM) return uOpenRange(e.target, true); SX.uPeriod = e.target.value; uPeriodChanged(); return paintUsage(); }
      if (id === 'usage-tool') { SX.uTool = e.target.value; SX.uModel = 'All models'; SX.uToolBefore = null; uSliceChanged(); return paintUsage(); }
      if (id === 'usage-model') { SX.uModel = e.target.value; SX.uToolBefore = null; uSliceChanged(); return paintUsage(); }
    });
  }

  // Duo tables: the divider between two columns, where both show side by side. One kit (splitKit) for every pane that
  // has them: a list beside its reader in Sessions (760 px and up), Memories (760 px and up) and Messages with the COS
  // chat (860 px and up), and a reader beside its side panel in a meeting (Ask, 860 px and up) and a Work card (900 px).
  // Drag it with a finger, mouse or pen (pointer events, captured, so a table's own sideways scroll and text selection
  // in the panes never start a drag), or focus it and use the arrow keys (Shift for bigger steps, Home and End).
  // A double tap or double click goes back to the default width. The width is a share of the split (CSS clamps it so the
  // list keeps 240 px and the reader 380 px, also after the screen turns) and is remembered on this device, one key per
  // pane; "Full width" in the reader hides the list and "Show list" brings it back. Storage that throws (a private
  // window) only means the choice lasts this visit. Below a pane's own breakpoint the divider is hidden by CSS and the
  // kit does nothing (o.media), so a phone's layout never changes.
  var SX_SPLIT_KEY = 'cos_web_sessions_split', SX_LIST_MIN = 240, SX_READER_MIN = 380, SX_HANDLE_W = 18, SX_KEY_STEP = 16, SX_DOUBLE_MS = 350;
  // 11/10 (lead 20:39): Miles squeezes the reader on his Duo's Home Screen web app and the page breaks; WebKit at scale 1
  // does not (cw = scw, reader floor 380). One layout report when a drag ends, so his phone says what the page did:
  // the split, list and reader widths, the share, clientWidth and scrollWidth, visualViewport.pageTop, pageLeft and
  // offsetLeft, scrollX, and the top, left and right of the rail, the list and the other column (layoutCrumb adds the
  // scale and offsetTop itself). Numbers only, at most SPLIT_DRAG_MAX a page load.
  var SPLIT_DRAG = { n: 0 }, SPLIT_DRAG_MAX = 6;
  // o: key (storage), prefix (class names: <prefix>-sized, -full and -dragging), cssVar (the share, default
  // --<prefix>-list-share), label (what the divider sizes, for screen readers), sized (the column the share sizes,
  // default the list), side ('end' when that column is on the right: a side panel grows as the line moves left),
  // fullSel (the Full width buttons), media (where the divider shows), listMin (the sized column's minimum), readerMin
  // (the other column's), handleW (px, the same numbers as the pane's CSS clamp), memo (this visit's choice, kept across
  // a pane's repaint when storage is off).
  function splitKit(split, handle, storage, o) {
    var KEY = o.key, PRE = o.prefix || 'split', LIST_MIN = o.listMin || SX_LIST_MIN, READER_MIN = o.readerMin || SX_READER_MIN,
      HANDLE_W = o.handleW || SX_HANDLE_W, LIST_SEL = o.sized || '.split-list', FULL_SEL = o.fullSel || '[data-split-full="' + KEY + '"]', memo = o.memo || null,
      VAR = o.cssVar || '--' + PRE + '-list-share', END = o.side === 'end';
    var saved = {};
    try { var raw = JSON.parse(storage.getItem(KEY) || 'null'); if (raw && typeof raw === 'object') saved = raw; } catch (_e) { saved = {}; }
    if (memo && memo.at) saved = memo;
    var share = typeof saved.share === 'number' && saved.share > 0 && saved.share < 100 ? saved.share : null, full = saved.full === true, lastTap = 0;
    function save() {
      if (memo) { memo.share = share; memo.full = full; memo.at = Date.now(); }
      try { storage.setItem(KEY, JSON.stringify({ share: share, full: full })); } catch (_e) { /* this visit only */ }
    }
    // Narrow (a phone, the folded Duo): the divider is not shown, and nothing here may move the layout.
    function narrow() { return !!o.media && typeof matchMedia === 'function' && !matchMedia(o.media).matches; }
    function total() { return split.getBoundingClientRect().width; }
    function listWidth() { var l = split.querySelector(LIST_SEL); return l ? l.getBoundingClientRect().width : 0; }
    function bounds(t) { return { min: LIST_MIN, max: Math.max(LIST_MIN, t - HANDLE_W - READER_MIN) }; }
    function aria() {
      var t = total(); if (!(t > 0)) return;
      var b = bounds(t), pct = function (px) { return Math.round(px / t * 100); }, now = pct(listWidth());
      handle.setAttribute('aria-valuemin', String(pct(b.min)));
      handle.setAttribute('aria-valuemax', String(pct(b.max)));
      handle.setAttribute('aria-valuenow', String(now));
      handle.setAttribute('aria-valuetext', (o.label || 'List') + ' ' + now + '% of the width');
    }
    function paint() {
      split.classList.toggle(PRE + '-sized', share != null);
      if (share != null) split.style.setProperty(VAR, share.toFixed(2) + '%'); else split.style.removeProperty(VAR);
      split.classList.toggle(PRE + '-full', full);
      document.querySelectorAll(FULL_SEL).forEach(function (b) { b.setAttribute('aria-pressed', String(full)); b.textContent = full ? 'Show list' : (o.hideText || 'Full width'); });
      aria();
    }
    // px: the sized column's width asked for; kept inside both columns' minimums for the split's width now.
    function setWidth(px, persist) {
      if (narrow()) return;
      var t = total(); if (!(t > 0)) return;
      var b = bounds(t);
      share = Math.min(b.max, Math.max(b.min, px)) / t * 100;
      paint();
      if (persist) save();
    }
    function reset() { share = null; paint(); save(); }
    function dragReport() {
      if (SPLIT_DRAG.n >= SPLIT_DRAG_MAX || typeof layoutCrumb !== 'function') return;
      try {
        var de = document.documentElement, vv = window.visualViewport, t = total(), lw = listWidth(),
          hw = handle.getBoundingClientRect ? handle.getBoundingClientRect().width : HANDLE_W,
          rail = document.querySelector('.rail'), list = split.querySelector(LIST_SEL), other = null;
        // The other column: the split's child that is neither the sized column nor the divider.
        for (var c = split.firstElementChild; c; c = c.nextElementSibling) if (c !== list && c !== handle) other = c;
        var vn = function (k) { return vv && typeof vv[k] === 'number' ? vv[k] : -1; };
        var rr = rail ? rail.getBoundingClientRect() : null, lr = list ? list.getBoundingClientRect() : null, or = other ? other.getBoundingClientRect() : null;
        // Up and down (pt, the tops) and sideways (pl, ol, sx, the left and right edges): a rail or list that left the
        // screen to the side shows here too (Q1 20:44).
        if (layoutCrumb('split-drag', { key: String(KEY).slice(0, 24), t: t, sz: lw, rw: t - lw - hw, share: share == null ? -1 : share,
          cw: de.clientWidth, scw: de.scrollWidth, pt: vn('pageTop'), pl: vn('pageLeft'), ol: vn('offsetLeft'),
          sx: typeof window.scrollX === 'number' ? window.scrollX : -1,
          railTop: rr ? rr.top : -1, railL: rr ? rr.left : -1, railR: rr ? rr.right : -1,
          listTop: lr ? lr.top : -1, listL: lr ? lr.left : -1, listR: lr ? lr.right : -1,
          rdL: or ? or.left : -1, rdR: or ? or.right : -1 })) SPLIT_DRAG.n++;
      } catch (_e) { /* a report never stops a drag */ }
    }
    handle.addEventListener('pointerdown', function (e) {
      if (e.isPrimary === false || (e.pointerType === 'mouse' && e.button !== 0)) return;
      if (narrow()) return;
      e.preventDefault();
      var x0 = e.clientX, start = listWidth(), moved = false, id = e.pointerId;
      var dragTarget = handle;
      try { handle.setPointerCapture(id); } catch (_e) { dragTarget = window; }
      split.classList.add(PRE + '-dragging');
      // A column on the right grows as the pointer moves left.
      function dx(ev) { return END ? x0 - ev.clientX : ev.clientX - x0; }
      function move(ev) {
        if (ev.pointerId !== id) return;
        if (!moved && Math.abs(ev.clientX - x0) < 4) return;
        moved = true;
        setWidth(start + dx(ev), false);
      }
      function end(ev) {
        if (ev.pointerId !== id) return;
        dragTarget.removeEventListener('pointermove', move);
        dragTarget.removeEventListener('pointerup', end);
        dragTarget.removeEventListener('pointercancel', end);
        handle.removeEventListener('lostpointercapture', end);
        split.classList.remove(PRE + '-dragging');
        // The lift's own position counts: a browser may fold the last moves into it.
        if (moved || (ev.type === 'pointerup' && Math.abs(dx(ev)) >= 4)) {
          if (ev.type === 'pointerup') setWidth(start + dx(ev), false);
          save(); lastTap = 0; dragReport();
          return;
        }
        if (ev.type !== 'pointerup') return;
        var now = Date.now();
        if (now - lastTap < SX_DOUBLE_MS) { lastTap = 0; reset(); } else lastTap = now;
      }
      dragTarget.addEventListener('pointermove', move);
      dragTarget.addEventListener('pointerup', end);
      dragTarget.addEventListener('pointercancel', end);
      handle.addEventListener('lostpointercapture', end);
    });
    handle.addEventListener('dblclick', function (e) { if (narrow()) return; e.preventDefault(); reset(); });
    handle.addEventListener('keydown', function (e) {
      if (narrow()) return;
      var t = total(), b = bounds(t), w = listWidth(), step = e.shiftKey ? SX_KEY_STEP * 4 : SX_KEY_STEP;
      // The arrows move the line the way they point; Home and End take it to the left and right limits.
      var left = END ? 1 : -1;
      var to = e.key === 'ArrowLeft' ? w + left * step : e.key === 'ArrowRight' ? w - left * step : e.key === 'Home' ? (END ? b.max : b.min) : e.key === 'End' ? (END ? b.min : b.max) : null;
      if (to == null) return;
      e.preventDefault();
      setWidth(to, true);
    });
    paint();
    return {
      setWidth: setWidth, reset: reset, paint: paint,
      toggleFull: function () { full = !full; paint(); save(); },
      state: function () { return { share: share, full: full }; }
    };
  }
  // Sessions: the first pane with the divider, unchanged (its markup is in index.html, its CSS in panes/sessions.css).
  // 7.0.23: in Sessions the button says what it does, Hide list (DESIGN_PLAN v2); Memories and Messages keep Full width.
  var SX_SPLIT_OPTS = { key: SX_SPLIT_KEY, prefix: 'sx', label: 'Session list', fullSel: '[data-sx="full"]', media: '(min-width: 760px)', hideText: 'Hide list',
    listMin: SX_LIST_MIN, readerMin: SX_READER_MIN, handleW: SX_HANDLE_W };
  function sxSplitKit(split, handle, storage) { return splitKit(split, handle, storage, SX_SPLIT_OPTS); }
  // The other panes (W.splitKit): the divider's markup, a Full width button, and mount, which binds the kit to a split
  // the pane just drew. One live kit per key; a pane that draws its split again gets a fresh kit with this visit's choice.
  var SPLITS = {}, SPLIT_MEMO = {}, SPLIT_NO_STORE = { getItem: function () { return null; }, setItem: function () {} };
  function splitStorage() { try { return window.localStorage || null; } catch (_e) { return null; } }
  function splitHandleHtml(o) {
    return '<div class="split-handle" role="separator" aria-orientation="vertical" aria-controls="' + esc(o.controls) + '" aria-label="' + esc(o.label + ' width') +
      '" tabindex="0" title="Drag to resize. Double-tap or double-click to reset."' + (o.id ? ' id="' + esc(o.id) + '"' : '') + '></div>';
  }
  function splitFullButton(key, controls) {
    var live = SPLITS[key], full = !!(live && live.kit.state().full);
    return '<button type="button" class="cx-btn quiet split-full-btn" data-split-full="' + esc(key) + '" aria-controls="' + esc(controls || '') + '" aria-pressed="' + full + '">' + (full ? 'Show list' : 'Full width') + '</button>';
  }
  function mountSplit(split, handle, o) {
    if (!split || !handle || !o || !o.key) return null;
    var live = SPLITS[o.key];
    if (live && live.split === split && live.handle === handle) return live.kit;
    var memo = SPLIT_MEMO[o.key] || (SPLIT_MEMO[o.key] = {});
    var kit = splitKit(split, handle, splitStorage() || SPLIT_NO_STORE, Object.assign({}, o, { memo: memo }));
    SPLITS[o.key] = { kit: kit, split: split, handle: handle };
    return kit;
  }
  var SX_SPLIT = null;
  (function () {
    var split = $('sessions-split'), handle = $('sessions-handle');
    if (!split || !handle) return;
    var store = splitStorage();
    SX_SPLIT = sxSplitKit(split, handle, store || SPLIT_NO_STORE);
  })();
  // A turned screen or a fold changes the split's width: every divider on the page repaints its limits.
  window.addEventListener('resize', function () {
    if (SX_SPLIT) SX_SPLIT.paint();
    Object.keys(SPLITS).forEach(function (k) { var s = SPLITS[k]; if (s.split.isConnected) s.kit.paint(); });
  });
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest ? e.target.closest('[data-split-full]') : null;
    var live = b ? SPLITS[b.getAttribute('data-split-full')] : null;
    if (live) live.kit.toggleFull();
  });

  // ── Sessions: read, send, queue, fork, stop (the glasses' Continue, from a browser) ──
  // The server owns every safety rule (agent-session-bindings.ts): COS writes into a desktop
  // thread only through a binding, attaches only when no live process owns the thread, and
  // re-checks before delivery. This page follows the same order the glasses do:
  //   attach (or reuse this tab's binding) -> send the turn under ONE key per draft ->
  //   if the session is busy, park it in the session's queue -> watch the live stream.
  // A refusal is an answer with the server's own words, never an error to retry blindly. The
  // draft key is reused on a resend, so a retry after a lost answer can never post twice.
  // One id for the life of the page, read once. Without storage (a private window) the old code made
  // a new id on every call, so one page sent different ids to /attach, /queued-turns and /fork.
  var WEB_SESSION_KEY = 'cos_web_sid';
  var webSessionId = null;
  function cosSessionId() {
    if (webSessionId) return webSessionId;
    var stored = null;
    try { stored = localStorage.getItem(WEB_SESSION_KEY); } catch (_e) { stored = null; }
    if (stored && /^web-[a-z0-9]{8,24}$/.test(stored)) return (webSessionId = stored);
    webSessionId = 'web-' + Math.random().toString(36).slice(2, 12) + Date.now().toString(36).slice(-4);
    try { localStorage.setItem(WEB_SESSION_KEY, webSessionId); } catch (_e) {}
    return webSessionId;
  }
  function newTurnKey() { return 'ct' + Date.now().toString(36) + Math.random().toString(36).slice(2, 10).padEnd(8, '0'); }
  function targetKey(provider, id) { return provider.length + ':' + provider + ':' + id.length + ':' + id; }
  var BINDING_REUSE_MS = 25 * 60000; // the server keeps a binding 30 min
  var PARKABLE_REFUSALS = /^(native_thread_working|native_target_busy|target_busy)$/;
  var BINDING_LOST = 'COS lost its link to this session. Send again. Your message is still in the box.';
  var BINDING_LOST_HELD = 'COS lost its link to this session. Send again.';
  // A binding is kept per browser, across reloads: the server allows one live binding per
  // thread, so a reload that forgot it would read its own binding as "target busy".
  var BINDINGS_KEY = 'cos_web_bindings';
  function readBindings() {
    try { var all = JSON.parse(localStorage.getItem(BINDINGS_KEY) || '{}'); return all && typeof all === 'object' ? all : {}; } catch (_e) { return {}; }
  }
  function bindingFor(provider, id) {
    var b = readBindings()[provider + '|' + id];
    return b && typeof b.bindingId === 'string' && typeof b.epoch === 'number' && Date.now() - b.at < BINDING_REUSE_MS ? b : null;
  }
  function rememberBinding(provider, id, b) {
    var all = readBindings(), now = Date.now();
    Object.keys(all).forEach(function (k) { if (!all[k] || now - all[k].at >= BINDING_REUSE_MS) delete all[k]; });
    if (b) all[provider + '|' + id] = b; else delete all[provider + '|' + id];
    try { localStorage.setItem(BINDINGS_KEY, JSON.stringify(all)); } catch (_e) {}
  }
  function sessionPath(provider, id, tail) { return '/api/agent-sessions/' + encodeURIComponent(provider) + '/' + encodeURIComponent(id) + (tail || ''); }

  // 6.99.30 (QA, held from Codex for .30): a queued message the server refused or let expire is said where the person
  // looks, not only in the Sessions reader: a "Not sent" line in Today's sheet for that session and a chip on its row in
  // the Sessions list. What the server's queue said last, per session, in this browser for a day; each read of the
  // queue replaces it, so a row the server drops clears the mark.
  var NOT_SENT_KEY = 'cos_web_not_sent', NOT_SENT_KEEP_MS = 86400000;
  function notSentRows(rows) { return (rows || []).filter(function (t) { return t && (t.status === 'refused' || t.status === 'expired'); }); }
  // A row COS cannot tell went in or not (deliveryState unknown, e.g. a steer it could not confirm) is not "Not sent":
  // it may be in the session already, so it has its own label and its own line, never a "Not sent:" prefix.
  function maybeSent(t) { return !!(t && t.deliveryState === 'unknown'); }
  function notSentLabel(t) { return maybeSent(t) ? 'May have been sent' : 'Not sent'; }
  function notSentLine(t) {
    if (maybeSent(t)) return String(t.reasonCopy || 'May not have been sent. Read it, then say it again.').trim();
    var why = String((t && t.reasonCopy) || (t && t.status === 'expired' ? 'the thread stayed busy too long.' : 'the session refused it.')).trim();
    return /^not sent\b/i.test(why) ? why : 'Not sent: ' + why.charAt(0).toLowerCase() + why.slice(1);
  }
  function noteNotSent(provider, id, rows) {
    var all = readStore(NOT_SENT_KEY), k = provider + '|' + id, now = Date.now(), list = notSentRows(rows);
    Object.keys(all).forEach(function (x) { if (!all[x] || now - (Number(all[x].at) || 0) > NOT_SENT_KEEP_MS) delete all[x]; });
    if (list.length) all[k] = { n: list.length, line: notSentLine(list[list.length - 1]).slice(0, 240), label: notSentLabel(list[list.length - 1]), at: now }; else delete all[k];
    writeStore(NOT_SENT_KEY, all);
  }
  function notSentFor(provider, id) {
    var v = readStore(NOT_SENT_KEY)[provider + '|' + id];
    return v && Date.now() - (Number(v.at) || 0) <= NOT_SENT_KEEP_MS ? v : null;
  }

  // Like api(), but a 4xx refusal comes back as { status, body } instead of throwing, because
  // these routes answer "busy", "changed" or "not now" with a body the person should read.
  // A timeout here stays the caller's (an abort: "may have saved", a probe that gives up), never a down mark; api()
  // reads and the question poll are what say a hung Mac is not answering (6.99.32).
  function apiAnswer(path, opts) {
    var o = opts || {};
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    var timer = ctrl && o.timeoutMs ? setTimeout(function () { ctrl.abort(); }, o.timeoutMs) : null;
    var headers = { 'X-COS-Web': '1' };
    if (o.body !== undefined) headers['Content-Type'] = 'application/json';
    var sentAt = Date.now(), writeDone = typeof writeStart === 'function' ? writeStart(o.method || 'GET') : function () {};
    return fetch(path, { method: o.method || 'GET', headers: headers, credentials: 'same-origin', body: o.body !== undefined ? JSON.stringify(o.body) : undefined, signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) {
        sxNoteClock(res, sentAt);
        noteServer(true);
        var read = function () { return res.text().then(function (t) { var b = {}; try { b = t ? JSON.parse(t) : {}; } catch (_e) { b = {}; } return b || {}; }); };
        if (res.status === 401) {
          // 7.0.108: signed out only when the sign-in says so. Still signed in: a 403 refusal the caller reads (a phone
          // approval route hides its offer), and the page stays.
          return (typeof webSignedOut === 'function' && path.indexOf('/api/web-session/') !== 0 ? webSignedOut() : Promise.resolve(true)).then(function (out) {
            if (out) { showAuth(); throw new Error('Signed out. Connect this browser again.'); }
            return read().then(function (b) { return { status: 403, httpStatus: 401, signedIn: true, body: b }; });
          });
        }
        return read().then(function (b) { return { status: res.status, body: b }; });
      }, function (err) {
        // A timeout this call asked for stays an abort (its callers say "may have saved"); the rest never reached the Mac.
        if (err && err.name === 'AbortError') throw err;
        noteServer(false);
        throw unreachableError(err);
      })
      .finally(function () { if (timer) clearTimeout(timer); writeDone(); });
  }

  // Per-browser memory for one session: messages held until a reply ends, and the queue keys
  // this browser parked (so Remove is offered only on its own rows). Both survive a reload.
  var HELD_KEY = 'cos_web_held', PARKED_KEY = 'cos_web_parked';
  function readStore(key) { try { var v = JSON.parse(localStorage.getItem(key) || '{}'); return v && typeof v === 'object' ? v : {}; } catch (_e) { return {}; } }
  function writeStore(key, v) { try { localStorage.setItem(key, JSON.stringify(v)); } catch (_e) {} }
  function saveHeld(r) {
    var all = readStore(HELD_KEY), k = r.provider + '|' + r.id;
    var keep = r.held.filter(function (h) { return !h.cancelled; }).map(function (h) {
      var o = { text: h.text, key: h.key, since: h.since };
      if (h.ids && h.ids.length) { o.ids = h.ids; if (h.files && h.files.length) o.files = h.files; }
      return o;
    });
    if (keep.length) all[k] = keep; else delete all[k];
    writeStore(HELD_KEY, all);
  }
  function rememberParked(r, key) {
    var all = readStore(PARKED_KEY), k = r.provider + '|' + r.id;
    all[k] = (all[k] || []).concat(key).slice(-50);
    writeStore(PARKED_KEY, all);
  }
  function parkedByMe(r, key) { return (readStore(PARKED_KEY)[r.provider + '|' + r.id] || []).indexOf(key) >= 0; }

  // The server serves at most 40 turns (lib/agent-session-turns.ts SESSION_TURNS_MAX), each
  // shaped to 4,000 characters. Control reads up to 120 from the Mac's own files.
  var SX_TURNS = 40;
  // Control's detail subtitle (Models.swift ClaudeSessionDetail.subtitle).
  function sxSubtitle(d, provider, turns, more) {
    var parts = [sxProviderLabel(d.provider || provider)];
    if (d.project) parts.push(String(d.project).replace(/^-Users-[^-]+-/, ''));
    if (d.git_branch && d.git_branch !== 'unknown') parts.push(String(d.git_branch));
    var total = Number(d.message_count) || 0;
    if (more) parts.push(total > turns.length && !d.truncated ? 'last ' + turns.length + ' of ' + total + ' turns' : 'last ' + turns.length + ' turns');
    else parts.push(turns.length + (turns.length === 1 ? ' turn' : ' turns'));
    if (Number(d.omitted_tools) > 0) parts.push('tools omitted');
    if (d.truncated) parts.push('large session · earlier turns skipped');
    return parts.join(' · ');
  }
  function sxTruncNote(d, turns, more) {
    if (!more) return '';
    var total = Number(d.message_count) || 0;
    return 'Showing the last ' + turns.length + (total > turns.length && !d.truncated ? ' of ' + total : '') + ' turns. Copy session keeps the original request plus the newest context.';
  }

  // Wide layouts: give the reader the whole width, or bring the list back (sxSplitKit). Hidden under 760 px by CSS.
  function sxListButton() {
    var full = !!(SX_SPLIT && SX_SPLIT.state().full);
    return '<button type="button" class="cx-btn quiet sx-full-btn" data-sx="full" aria-controls="sessions-list-col" aria-pressed="' + full + '">' + (full ? 'Show list' : 'Hide list') + '</button>';
  }
  function sxReaderFullscreen(button) {
    var on = document.documentElement.classList.toggle('sx-reader-fullscreen');
    var label = on ? 'Exit full screen' : 'Full screen';
    button.setAttribute('aria-label', label);
    button.title = label;
    button.setAttribute('aria-pressed', String(on));
    button.querySelector('use').setAttribute('href', on ? '#i-collapse' : '#i-expand');
  }
  function sxFullButton() {
    var on = document.documentElement.classList.contains('sx-reader-fullscreen'), label = on ? 'Exit full screen' : 'Full screen';
    return sxListButton() + '<button type="button" class="cx-btn quiet sx-reader-start" data-sx="start-session" aria-label="New session" title="New session"><svg class="icon" aria-hidden="true"><use href="#i-plus"/></svg></button>' +
      '<button type="button" class="cx-btn quiet sx-screen-btn" data-sx="reader-fullscreen" aria-label="' + label + '" title="' + label + '" aria-pressed="' + on + '"><svg class="icon" aria-hidden="true"><use href="' + (on ? '#i-collapse' : '#i-expand') + '"/></svg></button>';
  }
  function openSession(provider, id) {
    var reader = $('session-reader');
    if (!provider || !id) return;
    readerImagesStop($('session-turns'));
    if (state.stream) { state.stream.close(); state.stream = null; }
    clearInterval(state.turnPoll);
    if (state.reading) { clearInterval(state.reading.heldTimer); clearInterval(state.reading.feedTimer); }
    var held = (readStore(HELD_KEY)[provider + '|' + id] || []).filter(function (h) { return h && typeof h.text === 'string' && typeof h.key === 'string'; });
    var r = state.reading = { provider: provider, id: id, draft: null, live: null, held: held, flushing: null, feed: newFeed(), verdict: null, cautionAck: false, cautionAsk: false, refusal: null, detail: null, turns: [], more: false, queued: 0 };
    if (SX.view !== 'sessions') { SX.view = 'sessions'; sxSave(); paintSessionsHero(); }
    document.querySelectorAll('#sessions-list [data-session]').forEach(function (b) { b.setAttribute('aria-selected', String(b.getAttribute('data-session') === provider + '|' + id)); });
    var listed = (SX.rows || []).filter(function (s) { return sxSame(sxKey(s), provider + ':' + String(id).toLowerCase()); })[0];
    if (listed) window.COSWeb.setCrumb(sxTitle(listed));
    reader.innerHTML = '<div class="sx-reader-head"><div class="skeleton" style="height:26px;width:70%;margin:6px 0 10px"></div><div class="skeleton" style="width:45%"></div></div>' + skeletonRows(3);
    api(sessionPath(provider, id, sessionTurnsQuery())).then(function (d) {
      if (state.reading !== r) return;
      var turns = Array.isArray(d && d.recent_turns) ? d.recent_turns : ((d && d.recent_turns && d.recent_turns.turns) || (d && d.turns) || []);
      r.detail = d; r.turns = turns; r.more = d.recent_turns_more === true;
      r.queued = Number(d.queued_turns) || 0;
      var title = sxTitle(d);
      window.COSWeb.setCrumb(title);
      var trunc = sxTruncNote(d, turns, r.more);
      r.copyHint = 'Kickstart brief for another agent. Not a Claude Code resume.';
      reader.innerHTML =
        '<div class="sx-reader-head"><div class="sx-head-line">' + sxBadge(provider) + '<h2 class="sx-reader-title">' + esc(title) + '</h2>' + sxFullButton() + '</div>' +
          '<p class="sx-subtitle">' + esc(sxSubtitle(d, provider, turns, r.more)) + '</p></div>' +
        // 7.0.23 frame: the conversation scrolls by itself between the header and the dock.
        '<div class="sx-body" id="session-body">' +
          (trunc ? '<p class="sx-note">' + esc(trunc) + '</p>' : '') +
          '<div class="turns sx-turns" id="session-turns">' + renderTurns(turns, d) + '</div>' +
          '<div class="sx-foot"><button type="button" class="cx-btn quiet" data-sx="copy-session" title="A kickstart brief for another agent, built from the turns COS serves. Not a Claude Code resume: it does not reopen this session.">Copy session</button>' +
            '<span class="sx-foot-note" id="session-copy-note" data-copy-note role="status">' + r.copyHint + '</span></div>' +
          // DESIGN.md step 4 #3: this session's question cards (held and answerable, or at the Mac with its words), the
          // same component Today's sheet mounts. 7.0.23: at the end of the conversation, the newest thing in it, right
          // above the reply box: a card is too tall for the dock on the Duo (it hid the choices or the reply box), and
          // here it opens in view with the reader and scrolls with it.
          '<div class="sx-questions" id="session-questions"></div>' +
        '</div>' +
        // The dock, fixed at the bottom of the reader: what it is doing now (with Stop), the Mac's question, then the
        // verdict, the reply box, its status and the queue, all as before.
        // 7.0.56 (Direction 2): on a phone or the Duo (.sx-docked) the dock opens with the handle and the working line,
        // whose two buttons change its height; everywhere else these three are not drawn (CSS).
        '<div class="sx-dock" id="session-dock">' +
        '<button type="button" class="sx-dock-handle" id="session-handle" data-sx="dock-handle" aria-valuetext="middle"><span aria-hidden="true"></span></button>' +
        '<div class="sx-wline"><div class="sx-activity" id="session-live"></div>' +
          '<span class="sx-dock-acts"><button type="button" class="sx-dock-btn" data-sx="dock-full" aria-pressed="false" aria-label="Show all actions">' + SX_BUBBLE_SVG + '</button>' +
          '<button type="button" class="sx-dock-btn" data-sx="dock-focus" aria-label="Expand the thread">' + SX_EXPAND_SVG + '</button></span></div>' +
        // Control audit C1: the activity block repaints on every stream event, so it is not itself live; the state's word
        // goes to this small region once per change (sxActSay). Outside the working line, which hides with the keyboard.
        '<p class="sr-only" id="session-live-said" role="status" aria-live="polite" aria-atomic="true"></p>' +
        '<p class="sx-dock-why" id="session-dock-why" role="status" hidden></p>' +
        '<div class="sx-mac-q" id="session-mac-q" role="status" hidden></div>' +
        '<div class="sx-chat">' +
          '<div id="session-verdict"></div>' +
          '<form class="composer att-composer" id="session-form" data-provider="' + esc(provider) + '" data-id="' + esc(id) + '">' +
            '<div class="cc-chips att-files hidden" id="session-files"></div>' +
            '<textarea id="session-input" rows="1" placeholder="Continue this session…" enterkeyhint="' + (typeof enterHint === 'function' ? enterHint() : 'enter') + '" data-enter-send aria-label="Continue this session"></textarea>' +
            '<div class="composer-actions"><span id="session-clip" class="att-clip"></span><button type="button" class="btn small sx-fork-small" data-action="fork-session" title="Copy this session and send the message to the copy">Fork</button>' +
            '<button type="submit" class="btn primary small" id="session-send">Send</button></div>' +
            // 7.0.56: full only (.sx-docked): one Fork (the same fork-session), Copy session with its note, and Stop.
            '<div class="sx-x2"><button type="button" class="cx-btn quiet" data-action="fork-session" title="Runs your message in a copy of this thread. The original is untouched.">Fork with this message</button>' +
              '<button type="button" class="cx-btn quiet" data-sx="copy-session" title="A kickstart brief for another agent, built from the turns COS serves. Not a Claude Code resume: it does not reopen this session.">Copy session</button></div>' +
            '<p class="sx-x2-note" data-copy-note role="status">' + r.copyHint + '</p>' +
            '<div class="sx-stop-row" id="session-stop-row"></div>' +
          '</form><div class="status-line" id="session-status" role="status" aria-live="polite" aria-atomic="true"></div>' +
          // Control audit C2 (the line above): the reply's delivery result and its failures are heard once, from one
          // stable region (sessionStatus does not rewrite a result said again).
          '<p class="sx-caution hidden" id="session-caution"></p>' +
          '<div id="session-queue"></div><div id="session-queue-editor" hidden></div><p id="session-queue-result" class="sx-queue-reason" role="status" hidden></p>' +
        '</div></div>' +
        // Q1 (23:40): the question cards end the conversation; scrolled up away from them, a button over the dock's top
        // edge says one waits. It sits in the reader, not the dock, because the dock scrolls by itself as a last resort.
        '<p class="sx-goq" id="session-goq" hidden><span>A question is waiting at the end.</span><button type="button" class="cx-btn quiet" data-sx="goto-question">Go to the question</button></p>';
      readerImagesMount($('session-turns'), r);
      if (typeof unsentRestore === 'function') unsentRestore(r);
      var si0 = $('session-input'); if (si0 && !si0.value && typeof autoGrow === 'function') autoGrow(si0);
      if (typeof sendActSync === 'function') sendActSync($('session-send'));   // 7.0.113: the round button's icon
      SX_DOCK.stopAsk = false; sxDockHook(); sxDockPaint();
      sxNoteList(r, d);
      setLive({});
      if (typeof readerMacPaint === 'function') readerMacPaint(r, sxState(d) === 'waiting');
      var qk = window.COSWeb.sessionQuestions, qhost = $('session-questions');
      // The build after 7.0.43 (folded reader item 4): a reader that opens on a waiting question lands on the card's top.
      // Only at open: the card's first draw within SX_OPEN_Q_MS of opening, before any touch of his. A question that
      // arrives later, a live line, a refresh or the question changing never moves him.
      r.openAt = Date.now(); r.openQ = 'pending';
      var openOnQuestion = function (n) { return sxOpenOnQuestion(r, n); };
      if (qk && qk.mount && qhost) r.qMount = qk.mount(qhost, id, function (n) { if (state.reading === r && typeof readerMacPaint === 'function') readerMacPaint(r, r.waitingNow); openOnQuestion(Number(n) || 0); if (typeof sxGoQuestionPaint === 'function') sxGoQuestionPaint(); });
      paintReaderFiles();
      paintWebKeyOffer(r);
      // The Mac's answer about files may not be in yet: ask once, then draw the clip.
      var kitR = readerKit(); if (kitR && !kitR.turnFiles()) kitR.ensureCaps().then(function () { paintReaderFiles(); paintWebKeyOffer(r); }, function () {});
      // 7.0.38 (Q1 07:50 FIX FIRST): a 7.0.37 page held answers behind COS's own turn, and the store outlives the update.
      // On reopening, each comes back to the box with a not-sent line; none is drawn as waiting or sent by the timer.
      state.reading.held.filter(function (h) { return isTurnEndAnswer(h.text); }).forEach(function (h) { settleLateAnswer(state.reading, h); });
      renderHeld(state.reading);
      loadQueue(provider, id);
      sxProbeAttach(r);
      if (state.reading.held.length) {
        sessionStatus('Waiting for the current reply. ' + (state.reading.held.length > 1 ? state.reading.held.length + ' messages send' : 'Yours sends') + ' as soon as it finishes. ', null, '<button type="button" class="link-btn" data-action="drop-after">Don’t send</button>');
        startHeldTimer(state.reading);
      }
      requestAnimationFrame(function () {
        if (state.reading !== r) return;
        if (r.openQ === 'done' && SX_PIN.mode === 'question') return sxToQuestion();
        var n = r.qMount && r.qMount.count ? r.qMount.count() : 0;
        if (n > 0 && openOnQuestion(n)) return;
        if (turns.length) { if (typeof sxToNewest === 'function') sxToNewest(); else window.scrollTo(0, document.documentElement.scrollHeight); }
      });
      // 7.0.29 ADD 3: the newest turns he was just taken to count as shown (this frame runs after the one above).
      if (turns.length) requestAnimationFrame(function () { if (typeof sxMarkShown === 'function') sxMarkShown(r); });
      requestAnimationFrame(function () { if (typeof sxFrameCrumb === 'function') sxFrameCrumb('open'); });
      watchSession(provider, id);
    }).catch(function (err) {
      if (state.reading !== r) return;
      reader.innerHTML = sxEmpty((err && err.message) || 'This session did not open.') + '<p class="sx-retry"><button type="button" class="cx-btn quiet" data-session="' + esc(provider) + '|' + esc(id) + '">Retry</button></p>';
    });
  }

  // ACTIVITY (ActivityWindow.swift SessionActivityFeed 6800-6890, SessionLiveFeed.swift): the state
  // word with its clock, the current prompt, the last eight tool lines, and the honest counters.
  // The reducer follows SessionLiveFeed.applying: a reseed (seq 1 after anything) starts over.
  function newFeed() { return { transport: 'idle', transportSeenAt: null, agentState: null, stateSince: null, stateSeenAt: null, seenMemo: null, statusAt: null, waitingKind: null, waitingDetail: null, failure: null, lastReply: null, prompt: '', tools: [], lastSeq: 0, lastEventAt: null, missed: 0, connected: false, fallback: null }; }
  function applyFeed(r, e) {
    if (typeof e.seq !== 'number') return;
    var f = r.feed;
    if (e.seq === 1 && f.lastSeq > 0) { var keep = f.connected, seenMemo = f.seenMemo; f = r.feed = newFeed(); f.connected = keep; f.seenMemo = seenMemo; }
    else if (f.lastSeq > 0 && e.seq > f.lastSeq + 1) f.missed += e.seq - f.lastSeq - 1;
    f.lastSeq = e.seq;
    f.lastEventAt = typeof e.at === 'number' ? new Date(e.at) : new Date();
    f.connected = true;
    if (f.fallback === 'reconnecting') f.fallback = null;
    if (e.kind === 'status') {
      f.statusAt = f.lastEventAt;
      // When this page first saw each state (its own clock): the Stop's echo window is measured by it. The
      // memo outlives a reseed, so a reconnect that repeats a state seen before a Stop is not news.
      var memo = f.seenMemo || (f.seenMemo = {});
      if (e.state) {
        if (!memo.stream || memo.stream.key !== e.state) memo.stream = { key: e.state, seen: Date.now() };
        f.transport = e.state; f.transportSeenAt = memo.stream.seen;
      }
      if (e.agent_state) {
        var since = toDate(e.state_since), hookKey = e.agent_state + '|' + sxMs(since);
        if (!memo.hook || memo.hook.key !== hookKey) memo.hook = { key: hookKey, seen: Date.now() };
        f.stateSeenAt = memo.hook.seen;
        f.agentState = e.agent_state; f.stateSince = since;
        f.waitingKind = e.waiting_kind || null; f.waitingDetail = e.waiting_detail || null; f.failure = e.failure || null;
        if (e.last_reply) f.lastReply = e.last_reply;
      }
    } else if (e.kind === 'prompt') {
      f.prompt = String(e.text || ''); f.tools = [];
    } else if (e.kind === 'tool') {
      f.tools.push({ seq: e.seq, verb: e.verb || 'tool', target: e.target || '' });
      if (f.tools.length > 8) f.tools.splice(0, f.tools.length - 8);
    }
  }
  // `other` is the stream's verb for every tool it has no verb for; its target names the tool ("Used SendMessage").
  var SX_VERBS = { read: 'Read', edit: 'Edited', write: 'Edited', bash: 'Ran', run: 'Ran', search: 'Searched', grep: 'Searched', glob: 'Searched', fetch: 'Fetched', web: 'Fetched', agent: 'Delegated', task: 'Delegated', other: 'Used' };
  function sxToolLine(t) { var v = String(t.verb || 'tool'); var w = SX_VERBS[v] || v.charAt(0).toUpperCase() + v.slice(1); return t.target ? w + ' ' + t.target : w; }
  // ONE STATE FOR THE SESSION CARD (6.99.29). Miles, 11/07 11:01: Today's session overlay showed
  // "Idle 40s" over "Working on: Yes install and proceed", beside "Working right now" and "The
  // session is busy" while the session ran its turn. Each piece read its own source: the badge the
  // hooks' derived state (which a turn delivered through the peer inbox does not move), the composer
  // the server's write gate, the send note the park answer, and a delivered live turn was read as a
  // finished one. Now every piece of the card (the badge word and clock, the prompt line's label,
  // Stop, the composer's park note and the reader's state line) reads sxTruth, and each signal says
  // what it saw and WHEN that became true; the freshest wins:
  //   hook   the stream's derived agent_state, since its state_since
  //   stream the stream's own state, when no derived state rides it, as of that status line
  //   list   the session row or detail: running_active as of its last activity, else since state_since
  //   gate   the server's write gate: native_thread_working on the attachability probe, a refused
  //          turn or a parked send, or a turn delivered live into the open session, as of the answer;
  //          a later free answer, or a COS child's turn that finished, clears it
  //   stop   this page's Stop (and a finished COS child turn): idle as of then, and no working signal
  //          that ARRIVED in the next SX_STOP_ECHO_MS counts (the stream's status trails a Stop). The
  //          window is the page's own clock (`seen`, when this page observed each signal), never the
  //          signal's server time, and a turn this page sends ends it (continueSession clears stoppedAt).
  // Waiting, failed and ended, from the hook or the session row, are the session's own words and stay:
  // a gate or stream that sees a busy file does not unseat a question (QA 6.99.29: the row and the
  // hook carry the same state_since, so the row's Waiting must hold as the hook's does). Signals with
  // the same time are ordered gate, stream, list, hook, stop: the hook's word wins a tie. Idle yields
  // only to working seen more than SX_IDLE_GRACE_MS after it, the server's rule for the flush that
  // trails a Stop (TRANSCRIPT_AFTER_IDLE_GRACE_MS).
  var SX_IDLE_GRACE_MS = 5000, SX_STOP_ECHO_MS = 8000, SX_GATE_RECHECK_MS = 20000, SX_PROBE_TIMEOUT_MS = 15000;
  var SX_TIE_RANK = { gate: 0, stream: 1, list: 2, hook: 3, stop: 4 };
  function sxMs(v) {
    var t = v instanceof Date ? v.getTime() : typeof v === 'number' ? v : typeof v === 'string' && v ? Date.parse(v) : NaN;
    return isFinite(t) ? t : null;
  }
  var SX_HOOK_WORD = { running: 'Working', waiting: 'Waiting', failed: 'Failed', ended: 'Done', idle: 'Idle' };
  function sxSignals(r) {
    var f = r.feed || {}, out = [];
    // `seen`: when this page observed the signal (its own clock), for the Stop's echo window.
    if (f.agentState && SX_HOOK_WORD[f.agentState]) out.push({ word: SX_HOOK_WORD[f.agentState], at: sxMs(f.stateSince) || sxMs(f.statusAt) || 0, src: 'hook', seen: sxMs(f.stateSeenAt) });
    else if (f.statusAt) out.push({ word: f.transport === 'working' ? 'Working' : f.transport === 'done' ? 'Done' : 'Idle', at: sxMs(f.statusAt), src: 'stream', seen: sxMs(f.transportSeenAt) });
    if (r.list && r.list.at != null) out.push({ word: r.list.word, at: r.list.at, src: 'list', seen: sxMs(r.list.seen) });
    // A gate answer and a Stop are this page's own moments: ranked on the Mac's clock (sxServerTime) against the Mac's
    // own times, and kept on this page's clock as `seen` for the echo window (6.99.30, QA: clock skew).
    if (r.gate && r.gate.busy && r.gate.at != null) out.push({ word: 'Working', at: sxServerTime(r.gate.at), src: 'gate', seen: r.gate.at });
    var stop = sxMs(r.stoppedAt);
    if (stop !== null) out.push({ word: 'Idle', at: sxServerTime(stop), src: 'stop', seen: stop });
    return out;
  }
  /** { word, at, src }: the one state the whole card shows. Null before any signal. */
  function sxTruth(r) {
    var stop = sxMs(r.stoppedAt);
    var all = sxSignals(r).sort(function (a, b) { return a.at - b.at || SX_TIE_RANK[a.src] - SX_TIE_RANK[b.src]; });
    var best = null;
    all.forEach(function (c) {
      if (!best) { best = c; return; }
      if (c.word === 'Working') {
        // The Stop's echo, judged by when this page saw the signal (a signal with no arrival time: by its own).
        var seen = c.seen != null ? c.seen : c.at;
        if (stop !== null && seen >= stop && seen - stop < SX_STOP_ECHO_MS) return;
        if (stop !== null && seen < stop) return;
        if ((best.src === 'hook' || best.src === 'list') && (c.src === 'gate' || c.src === 'stream') && /^(Waiting|Failed|Done)$/.test(best.word)) return;
        if (best.word === 'Idle' && best.src !== 'stop' && c.src !== best.src && c.at <= best.at + SX_IDLE_GRACE_MS) return;
      }
      best = c;
    });
    return best;
  }
  /** Settle the page's working flag from the one state; true when it changed. */
  function sxSettle(r) {
    var t = sxTruth(r), working = !!(t && t.word === 'Working');
    r.live = r.live || {};
    var was = !!r.live.working;
    r.live.working = working;
    r.live.waiting = !!(t && t.word === 'Waiting');
    if (!working) { r.live.step = null; r.live.prose = null; }
    if (was !== working && typeof phoneBusyPaint === 'function') phoneBusyPaint(r);   // 7.0.51: the phone action waits while working
    return was !== working;
  }
  /** What the server's write gate said, and when. A free answer clears an earlier busy one. */
  function sxNoteGate(r, busy) { r.gate = { busy: !!busy, at: Date.now() }; }
  /** The list or detail row's view, timed by its own evidence. */
  function sxNoteList(r, row) {
    if (!row) return;
    var waiting = sxState(row) === 'waiting', working = !!row.running_active && !waiting;
    var at = working ? (sxMs(row.last_activity_at) || sxMs(row.state_since)) : (sxMs(row.state_since) || sxMs(row.last_activity_at));
    // A row with no time of its own is the oldest word: the live feed outranks it the moment it speaks.
    var word = working ? 'Working' : waiting ? 'Waiting' : 'Idle', was = r.list;
    // Arrival is the first time this page saw THIS word at THIS time: a re-read of the same row is not news.
    r.list = { word: word, at: at != null ? at : 0, seen: was && was.word === word && was.at === (at != null ? at : 0) && was.seen != null ? was.seen : Date.now() };
  }
  /** A gate busy answer that decides the card is re-asked while the card shows it: 20 s after the last attempt, and
   *  each failed attempt doubles the wait, up to 16 times (QA 6.99.29: a failing probe was re-asked every second).
   *  Every attempt is stamped (gate.triedAt) and ends within SX_PROBE_TIMEOUT_MS (6.99.30: before that a probe that
   *  never answered left r.probing set, and the gate was never asked again). So a busy gate stands only while the
   *  server keeps answering busy, or keeps not answering, and a fresher signal (a Stop, the hook going idle more than
   *  the grace after it) still outranks it. `at` stays the time of the last ANSWER: a failure is no evidence of busy. */
  function sxGateStale(r) {
    var t = sxTruth(r);
    if (!(t && t.src === 'gate' && r.gate) || r.probing) return false;
    var last = Math.max(r.gate.at || 0, r.gate.triedAt || 0), fails = r.gate.failures || 0;
    return Date.now() - last > SX_GATE_RECHECK_MS * Math.min(Math.pow(2, fails), 16);
  }
  function sxFeedWord(r) {
    var t = sxTruth(r);
    return t ? t.word : 'Idle';
  }
  /** The prompt line: what the session works on, or what it was last asked. */
  function sxPromptLine(r, text) {
    return (sxFeedWord(r) === 'Working' ? 'Working on: ' : 'Last asked: ') + text;
  }
  function sxFeedDetail(f, word) {
    if (word === 'Waiting' && f.agentState === 'waiting') {
      var d = String(f.waitingDetail || '').trim();
      if (f.waitingKind === 'permission') return d ? 'Permission: ' + d : 'Permission';
      if (f.waitingKind === 'question') return 'Question';
      if (f.waitingKind === 'plan') return 'Plan approval';
      if (f.waitingKind === 'mcp_input') return 'Input';
      return d;
    }
    if (word === 'Failed' && f.agentState === 'failed') return String(f.failure || '').replace(/_/g, ' ');
    if (word === 'Idle' && f.agentState === 'idle') { var reply = String(f.lastReply || '').trim(); return reply ? 'last reply: ' + reply : ''; }
    return '';
  }
  function sxElapsed(f, r) {
    var t = r ? sxTruth(r) : null;
    var since = t && t.at ? new Date(t.at) : f.stateSince || f.lastEventAt;
    if (!since) return '';
    // QA 6.99.30 (Skeptic): every moment here is on the Mac's clock (the truth's own time, or the Mac's state_since), so
    // now is too; a phone a minute behind read "0s" for a minute.
    var s = Math.max(0, Math.floor((sxServerTime(Date.now()) - since.getTime()) / 1000));
    if (s < 60) return s + 's';
    if (s < 3600) return Math.floor(s / 60) + 'm ' + (s % 60) + 's';
    return Math.floor(s / 3600) + 'h ' + Math.floor((s % 3600) / 60) + 'm';
  }
  function sxFallbackLine(reason) {
    if (reason === 'http_404') return 'No live feed for this session (no transcript to follow); showing the stored turns.';
    if (reason === 'http_503') return 'The server has no room for another live feed right now; showing the stored turns.';
    if (reason === 'reconnecting') return 'Reconnecting to the live feed…';
    if (reason === 'stream_lost') return 'The live feed stopped answering; showing the stored turns. Reopen the session to try again.';
    if (reason === 'unreachable') return 'Your Mac is not answering. This is the last state it sent.';
    return 'Live feed unavailable (' + reason + '); showing the stored turns.';
  }
  // The block keeps one size whatever it holds (/qa: the turns below moved while Miles read, as tool
  // lines and prose came and went): a label row with the counters, a state row with the clock and
  // Stop, one prompt line, and a tail of the newest tool lines and reply text, fixed in height and
  // anchored to its bottom, so the newest line shows and older lines slide out of view above it.
  // ── 7.0.56: the Sessions dock, Direction 2 (A1's mock, wk47_2026/sessions_dock_mocks; Miles 18:3x "yup this design
  // is it."; the lead's OK on W1's plan, 18:5x) ──
  // Where: 7.0.58 (Miles 12:27: "That drag functionality should be EVERYWHERE including the desktop and larger window
  // sizes"): the reader at every viewport and every pointer. There is no size or pointer gate; .sx-docked is set on every
  // reader. (7.0.56/7.0.57 had gated it to a coarse pointer under 600 px wide or at most 720 px tall, so the open Duo at
  // 1119x787 and the desk kept the old reply area with a one-tap Stop.) The keyboard-up rules follow html.kb-up, which
  // comes only from the visual viewport (a soft keyboard up while a field has focus), never from a short window.
  // What: the dock takes one of three heights, kept per device: focus (the thread and the working line), middle (plus
  // the reply row), full (everything). The ONLY writers of the height are his own: the handle (a drag snaps to the
  // nearest height, a tap steps to the next, the arrow keys), the chat bubble and expand. No render, live frame, send,
  // verdict, keyboard or route changes it.
  var SX_DOCK_KEY = 'cos.sxDock', SX_DOCK_HEIGHTS = ['focus', 'middle', 'full'];
  // The mock's arithmetic (README, Measurements): focus 68 px, middle 126; full leaves 48 px of thread, never under 126.
  // keep is the thread floor at every height and in every state (F1 07:17: extras had pushed the thread to 8 px).
  var SX_DOCK_PX = { focus: 68, middle: 126, keep: 48 }, SX_DOCK_DRAG_PX = 6;
  var SX_DOCK = { h: null, drag: null, dragged: false, stopAsk: false, hooked: false };
  var SX_BUBBLE_SVG = '<svg class="sx-dock-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 6.5A2.5 2.5 0 0 1 7.5 4h9A2.5 2.5 0 0 1 19 6.5v6a2.5 2.5 0 0 1-2.5 2.5H11l-4 3.5V15h0.5" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>';
  var SX_EXPAND_SVG = '<svg class="sx-dock-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M4 4h16v16H4zM4 15h16M9 9l3 3 3-3" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>';
  var SX_DOCK_WORDS = { focus: 'the thread', middle: 'the thread and the reply box', full: 'every action' };
  function sxDockRead() {
    try { var v = window.localStorage ? window.localStorage.getItem(SX_DOCK_KEY) : null; return SX_DOCK_HEIGHTS.indexOf(v) >= 0 ? v : 'middle'; }
    catch (_e) { return 'middle'; }
  }
  function sxDockHeight() { if (!SX_DOCK.h) SX_DOCK.h = sxDockRead(); return SX_DOCK.h; }
  /** The dock is the reader's at every size and pointer (7.0.58): no media query, no width, height or pointer test. */
  function sxDockApplies() { return true; }
  /** His choice, from the handle, the bubble or expand: the one writer of the height. */
  function sxDockSet(h) {
    if (SX_DOCK_HEIGHTS.indexOf(h) < 0) return;
    SX_DOCK.h = h; SX_DOCK.stopAsk = false;
    try { if (window.localStorage) window.localStorage.setItem(SX_DOCK_KEY, h); } catch (_e) { /* this page still keeps it */ }
    sxDockPaint();
  }
  /** The next height for a tap on the handle: focus, middle, full, then focus again. */
  function sxDockNext(h) { return SX_DOCK_HEIGHTS[(SX_DOCK_HEIGHTS.indexOf(h) + 1) % SX_DOCK_HEIGHTS.length]; }
  /** One arrow step: up is a taller dock (less thread), down a shorter one; it stops at the ends. */
  function sxDockStep(h, up) { var i = SX_DOCK_HEIGHTS.indexOf(h) + (up ? 1 : -1); return SX_DOCK_HEIGHTS[Math.max(0, Math.min(SX_DOCK_HEIGHTS.length - 1, i))]; }
  /** Where a drag lets go: the nearest of the three heights (fullPx is this reader's full height). */
  // 7.0.58 (F1 probe 9, the lead 13:2x): a release lands on the NEAREST of the three heights as they are drawn at that
  // moment (sxDockMeasure, at the drag's start), never on a height written here: the step sizes had Middle drawn at 165
  // (188 at 382x557) past their own Middle to Full line, so a 12 px nudge either way went to Full. And it never lands
  // further the other way than the finger went: a move up never ends lower than it began, a move down never higher. That
  // holds by construction: the height it began at (h0, heights[start]) is a candidate at the move's own distance, and any
  // height on the other side of h0 is farther, so the strict "nearer" never picks it. A tie keeps the height it began at.
  // (Under SX_DOCK_DRAG_PX it is a tap, which steps; sxDockClick.)
  function sxDockSnap(px, h0, heights, start) {
    var best = start, d = Math.abs(px - h0);
    SX_DOCK_HEIGHTS.forEach(function (k) {
      var v = heights[k];
      if (!(v > 0)) return;
      var x = Math.abs(px - v); if (x < d) { d = x; best = k; }
    });
    return best;
  }
  /** The dock's height at each of the three, as drawn now: each is set in turn and read within one synchronous layout,
   *  so nothing is painted, then the drawn height and the thread's scroll are put back. Null without a reader. */
  function sxDockMeasure() {
    var rd = $('session-reader'), dock = $('session-dock'), body = $('session-body');
    if (!rd || !dock || !dock.getBoundingClientRect || !rd.setAttribute) return null;
    var was = rd.getAttribute('data-dock'), top = body ? body.scrollTop : 0, out = {};
    SX_DOCK_HEIGHTS.forEach(function (k) { rd.setAttribute('data-dock', k); out[k] = dock.getBoundingClientRect().height; });
    if (was == null) rd.removeAttribute('data-dock'); else rd.setAttribute('data-dock', was);
    if (body && body.scrollTop !== top) body.scrollTop = top;
    return out;
  }
  function sxDockFullPx() {
    var rd = $('session-reader'), head = rd && rd.querySelector ? rd.querySelector('.sx-reader-head') : null;
    return rd ? Math.max(SX_DOCK_PX.middle, (rd.clientHeight || 0) - (head ? head.offsetHeight || 0 : 0) - SX_DOCK_PX.keep) : SX_DOCK_PX.middle;
  }
  // 7.0.57 (F1 probe 6, the lead 09:3x and 09:4x): docked, Full is drawn as Middle while a card he must read before he
  // acts on it is up, in both of its mounts: a request card whose Approve can be tapped, or this session's question
  // card while the session is not working. In Full the thread is a 48 px strip, so the card's title sat out of view while
  // Approve was whole (951x539, list hidden). While the session works Approve is disabled (phoneBusyApply) and Full
  // stays, so Stop is reachable. The stored height is untouched: Full comes back the moment the card goes or the session
  // starts working, and the working line says why meanwhile.
  var SX_DOCK_HOLD_WORDS = { request: 'Answer the request to open the full view.', question: 'Answer the question to open the full view.' };
  function sxDockHold() {
    var r = state.reading, form = $('session-form');
    var go = form && form.querySelector ? form.querySelector('[data-phone-offer]') : null;
    if (form && form.__paCard && go && !go.disabled) return 'request';
    var q = $('session-questions'), working = !!(r && r.live && r.live.working);
    if (!working && q && q.children && q.children.length && String(q.textContent || '').trim()) return 'question';
    return '';
  }
  /** The height drawn: the stored one, except Full while a card holds it (Middle then). */
  function sxDockShown(h, hold) { return h === 'full' && hold ? 'middle' : h; }
  /** The reader's dock state, the buttons' words and the hold's reason line, from the stored height and the cards. */
  function sxDockApply() {
    var rd = $('session-reader'); if (!rd || !rd.classList) return;
    var on = sxDockApplies(), h = sxDockHeight(), hold = on ? sxDockHold() : '', shown = sxDockShown(h, hold);
    rd.classList.toggle('sx-docked', on);
    if (on) { if (rd.getAttribute('data-dock') !== shown) rd.setAttribute('data-dock', shown); } else rd.removeAttribute('data-dock');
    var why = $('session-dock-why'), words = on && h === 'full' && hold ? SX_DOCK_HOLD_WORDS[hold] : '';
    if (why) { if (why.textContent !== words) why.textContent = words; why.hidden = !words; }
    var handle = $('session-handle');
    if (handle) { handle.setAttribute('aria-valuetext', h); handle.setAttribute('aria-label', 'Showing ' + SX_DOCK_WORDS[h] + '. Drag, tap or use the arrow keys to change what the dock shows'); }
    var full = rd.querySelector ? rd.querySelector('[data-sx="dock-full"]') : null, focus = rd.querySelector ? rd.querySelector('[data-sx="dock-focus"]') : null;
    if (full) { full.setAttribute('aria-pressed', shown === 'full' ? 'true' : 'false'); full.setAttribute('aria-label', shown === 'full' ? 'Show fewer actions' : 'Show all actions'); }
    if (focus) focus.setAttribute('aria-label', h === 'focus' ? 'Show the reply box' : 'Expand the thread');
  }
  /** Draw the stored height on the reader. It never chooses one. */
  function sxDockPaint() {
    var rd = $('session-reader'); if (!rd || !rd.classList) return;
    sxDockApply();
    // The thread floor (F1 07:17): sessions.css keeps the thread at least this tall at every height and in every state.
    if (rd.style && rd.style.setProperty) rd.style.setProperty('--sx-floor', SX_DOCK_PX.keep + 'px');
    sxStopPaint(state.reading);
    // The field's width changes with the dock, so its placeholder is fitted again (two lines when its words need them).
    var box = $('session-input'); if (box && box.phLong && typeof sxPlaceholderFit === 'function') sxPlaceholderFit(box);
  }
  /** Stop, in full only, and only while it works. The first tap asks; Keep working is the filled, focused answer, where
   *  Stop was, so a second stray tap keeps the session going. No hold gesture. */
  // Q1 07:15: paintActivity runs on every stream event and sxDockPaint on every resize, so the row is rebuilt only when
  // its state (none, ask, asked) changes: the buttons are never swapped under his thumb, and focus never moves here.
  function sxStopPaint(r) {
    var row = $('session-stop-row'); if (!row) return;
    var working = !!(r && state.reading === r && r.live && r.live.working);
    if (!working) SX_DOCK.stopAsk = false;
    var want = !working ? 'none' : SX_DOCK.stopAsk ? 'asked' : 'ask';
    if (row.getAttribute && row.getAttribute('data-stop') === want) return;
    if (row.setAttribute) row.setAttribute('data-stop', want);
    // Control audit C1: the turn ended under a keyboard on Stop or Keep working: focus stays on the working line.
    var had = typeof document !== 'undefined' ? document.activeElement : null;
    var held = want === 'none' && !!had && had !== row && !!row.contains && row.contains(had);
    row.innerHTML = want === 'none' ? '' : want === 'asked'
      ? '<p class="sx-stop-q" id="session-stop-q">Stop this session?</p>' +
        '<button type="button" class="cx-btn primary sx-stop-keep" data-sx="dock-stop-keep" aria-describedby="session-stop-q">Keep working</button>' +
        '<button type="button" class="cx-btn danger sx-stop-go" data-action="stop-session">Stop</button>'
      : '<button type="button" class="cx-btn quiet sx-stop-ask" data-sx="dock-stop">Stop</button>';
    if (held && typeof sxFocusFirst === 'function') sxFocusFirst(['session-live']);
  }
  /** Keep working takes focus once, on his tap of Stop (it is where Stop was). */
  function sxStopFocusKeep() {
    var row = $('session-stop-row'), keep = row && row.querySelector ? row.querySelector('[data-sx="dock-stop-keep"]') : null;
    if (keep && keep.focus) { try { keep.focus({ preventScroll: true }); } catch (_e) { keep.focus(); } }
  }
  /** Control audit C1: Keep working gives focus back to the one Stop, where it was, not to the page. */
  function sxStopFocusAsk() {
    var row = $('session-stop-row'), ask = row && row.querySelector ? row.querySelector('[data-sx="dock-stop"]') : null;
    if (ask && ask.focus) { try { ask.focus({ preventScroll: true }); } catch (_e) { ask.focus(); } }
  }
  function sxDockClick(act) {
    var h = sxDockHeight();
    if (act === 'dock-handle') { if (SX_DOCK.dragged) { SX_DOCK.dragged = false; return; } return sxDockSet(sxDockNext(h)); }
    // The bubble acts on what is drawn: with a card holding Full it asks for Full again, and the working line says why.
    if (act === 'dock-full') return sxDockSet(sxDockShown(h, sxDockApplies() ? sxDockHold() : '') === 'full' ? 'middle' : 'full');
    if (act === 'dock-focus') return sxDockSet(h === 'focus' ? 'middle' : 'focus');
    if (act === 'dock-stop') { SX_DOCK.stopAsk = true; sxStopPaint(state.reading); return sxStopFocusKeep(); }
    if (act === 'dock-stop-keep') { SX_DOCK.stopAsk = false; sxStopPaint(state.reading); return sxStopFocusAsk(); }
  }
  function sxDockKey(e) {
    if (!e || !e.target || e.target.id !== 'session-handle' || (e.key !== 'ArrowUp' && e.key !== 'ArrowDown')) return;
    if (e.preventDefault) e.preventDefault();
    sxDockSet(sxDockStep(sxDockHeight(), e.key === 'ArrowUp'));
  }
  // No pointer capture: a touch pointer is captured to the handle by the browser, and the moves are read on window
  // (sxDockHook). splitKit keeps the one drag implementation (split-panes-web).
  // 7.0.110 (Miles 10:05, 10:15; his 11/18 rule "drag functionality should be EVERYWHERE"): other docks share THIS drag,
  // never a second one. A target says which handle it answers to and supplies its element, its three drawn heights, its
  // tallest, the height drawn now, and its own one writer (set). The Today sheet's grip is the first (today-actions.js).
  var SX_DRAG_TARGETS = [];
  function sxDragTargetFor(e) {
    var el = e && e.target && e.target.closest ? e.target : null;
    if (!el) return null;
    for (var i = 0; i < SX_DRAG_TARGETS.length; i++) if (el.closest(SX_DRAG_TARGETS[i].handle)) return SX_DRAG_TARGETS[i];
    return null;
  }
  function sxDragRegister(t) {
    if (!t || !t.handle || typeof t.el !== 'function' || typeof t.set !== 'function') return false;
    SX_DRAG_TARGETS.push(t); sxDockHook();
    if (t.root && t.root.addEventListener) t.root.addEventListener('pointerdown', sxDockDown);
    return true;
  }
  /** A tap on a target's handle after a drag is the drag's end, not a tap (as sxDockClick does for the reader's). */
  function sxDragTook() { if (!SX_DOCK.dragged) return false; SX_DOCK.dragged = false; return true; }
  function sxDockDown(e) {
    var tg = null, handle = e && e.target && e.target.closest ? e.target.closest('#session-handle') : null, dock = $('session-dock');
    if (!handle) { tg = sxDragTargetFor(e); if (tg) { handle = true; dock = tg.el(); } }
    if (!handle || !dock || !dock.getBoundingClientRect) return;
    // One drag at a time (Codex 13:4x): another finger pressing the handle mid-drag neither takes it over nor restarts
    // it. The same pointer pressing again (its release was lost) starts afresh.
    if (SX_DOCK.drag && SX_DOCK.drag.id != null && e.pointerId != null && e.pointerId !== SX_DOCK.drag.id) return;
    // The three heights as drawn now; the preview stays between Focus's and Full's (never past the reader less the floor).
    var rd = $('session-reader'), start = tg ? tg.current() : (rd && rd.getAttribute && rd.getAttribute('data-dock')) || sxDockHeight();
    var h0 = dock.getBoundingClientRect().height, heights = (tg ? tg.measure() : sxDockMeasure()) || {};
    heights[start] = h0;
    SX_DOCK.drag = { y: e.clientY, h0: h0, heights: heights, start: start, min: Math.min(h0, heights.focus || h0),
      full: Math.max(h0, Math.min(tg ? tg.fullPx() : sxDockFullPx(), heights.full || Infinity)), id: e.pointerId, mouse: e.pointerType === 'mouse', t: tg };
    SX_DOCK.dragged = false;
    if (tg && tg.begin) tg.begin();
  }
  function sxDockMove(e) {
    var d = SX_DOCK.drag, dock = d && d.t ? d.t.el() : $('session-dock'); if (!d || !dock || !dock.style) return;
    // One pointer drags: a second finger moves nothing. A mouse moving with no button down missed its release: done.
    if (d.id != null && e.pointerId != null && e.pointerId !== d.id) return;
    if (d.mouse && e.buttons === 0) return sxDockCancel();
    var dy = d.y - e.clientY;
    if (Math.abs(dy) >= SX_DOCK_DRAG_PX) SX_DOCK.dragged = true;
    if (SX_DOCK.dragged) dock.style.height = Math.round(Math.max(d.min, Math.min(d.full, d.h0 + dy))) + 'px';
  }
  function sxDockUp(e) {
    var d = SX_DOCK.drag; if (!d) return;
    var dock = d.t ? d.t.el() : $('session-dock');
    if (d.id != null && e && e.pointerId != null && e.pointerId !== d.id) return;   // another finger lifting
    SX_DOCK.drag = null;
    if (dock && dock.style) dock.style.height = '';
    if (d.t && d.t.end) d.t.end();
    var to = SX_DOCK.dragged ? sxDockSnap(Math.max(d.min, Math.min(d.full, d.h0 + (d.y - e.clientY))), d.h0, d.heights, d.start) : null;
    if (to) { if (d.t) d.t.set(to); else sxDockSet(to); }
  }
  /** A drag that cannot finish (pointercancel, the window losing focus): the dock goes back to his stored height. A
   *  pointercancel from another finger anywhere in the window is not this drag's (Codex 13:4x). */
  function sxDockCancel(e) {
    var dd = SX_DOCK.drag;
    if (e && e.type === 'pointercancel' && dd && dd.id != null && e.pointerId != null && e.pointerId !== dd.id) return;
    var dock = dd && dd.t ? dd.t.el() : $('session-dock'); SX_DOCK.drag = null; SX_DOCK.dragged = false;
    if (dock && dock.style) dock.style.height = '';
    if (dd && dd.t && dd.t.end) dd.t.end();
  }
  function sxDockHook() {
    if (SX_DOCK.hooked) return;
    SX_DOCK.hooked = true;
    if (window.addEventListener) {
      window.addEventListener('resize', sxDockPaint);
      window.addEventListener('pointermove', sxDockMove, { passive: true });
      window.addEventListener('pointerup', sxDockUp);
      window.addEventListener('pointercancel', sxDockCancel);
      // A backstop: if the window loses focus mid-drag, the drag ends where it began (a mouse released outside the window
      // can miss its pointerup; sxDockMove also ends a mouse drag that moves with no button down).
      window.addEventListener('blur', sxDockCancel);
    }
  }
  // 7.0.58 (Miles 12:27, "**What is on your Mac right now:**" in the working line): the working line and the activity
  // excerpt are plain text. Markdown markers (bold, code, headings, bullets, quotes, link brackets) are taken out and the
  // words kept, on one line; the caller escapes the result.
  function sxPlainLine(s) {
    // A single star is kept unless it wraps words (*so*), so a path like src/*.ts keeps its star (Q1 12:59).
    return plain(String(s == null ? '' : s)).replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/`/g, '')
      .replace(/(^|\n)\s*(?:#{1,6}|>|[-+*]|\d+[.)])\s+/g, '$1').replace(/\*(?=\S)([^*\n]*?\S)\*/g, '$1').replace(/\s+/g, ' ').trim();
  }
  // ── Control audit C1/C3: blocks that repaint under a keyboard ──
  // A node keeps its identity across a repaint when its tag, class, id and action stay the same; its words and
  // attributes are brought up to date in place. So the Stop or Edit a keyboard sits on is the same button after a
  // stream event or a queue read changed the words around it. A page without a real DOM (a test's stand-in) is written
  // whole, as before.
  function sxNodeKey(n) {
    if (n.nodeType !== 1) return '#' + n.nodeType;
    var g = function (k) { return n.getAttribute(k) || ''; };
    return n.tagName + '|' + g('class') + '|' + g('id') + '|' + g('data-action') + '|' + g('data-sx') + '|' + g('data-turn-key') + '|' + g('data-queue-key');
  }
  // A node that is not where it was is looked for further on: the nodes before it went (a removed queue row), so they
  // are dropped and it is kept, never moved (a moved node loses focus). A node not there at all is new and inserted.
  function sxMorphKids(from, to) {
    var a = from.firstChild, b = to.firstChild;
    while (b) {
      var nextB = b.nextSibling;
      if (!a) { from.appendChild(b); b = nextB; continue; }
      var kb = sxNodeKey(b);
      if (sxNodeKey(a) !== kb) {
        var hit = a.nextSibling;
        while (hit && sxNodeKey(hit) !== kb) hit = hit.nextSibling;
        if (!hit) { from.insertBefore(b, a); b = nextB; continue; }
        while (a !== hit) { var drop = a; a = a.nextSibling; from.removeChild(drop); }
      }
      var nextA = a.nextSibling;
      if (a.nodeType !== 1) { if (a.nodeValue !== b.nodeValue) a.nodeValue = b.nodeValue; }
      else {
        var i, at;
        for (i = a.attributes.length - 1; i >= 0; i--) { at = a.attributes[i].name; if (!b.hasAttribute(at)) a.removeAttribute(at); }
        for (i = 0; i < b.attributes.length; i++) { at = b.attributes[i]; if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value); }
        if ('disabled' in b) a.disabled = b.disabled;
        sxMorphKids(a, b);
      }
      a = nextA; b = nextB;
    }
    while (a) { var gone = a; a = a.nextSibling; from.removeChild(gone); }
  }
  /** Focus the first of these that can take it (an id or an element). A plain block is given tabindex -1 first. */
  function sxFocusFirst(list) {
    for (var i = 0; i < list.length; i++) {
      var el = typeof list[i] === 'string' ? $(list[i]) : list[i];
      if (!el || !el.focus || el.hidden || el.disabled || el.isConnected === false) continue;
      if (el.getAttribute && el.setAttribute && el.getAttribute('tabindex') == null && !/^(BUTTON|INPUT|TEXTAREA|SELECT|A)$/.test(el.tagName || '')) el.setAttribute('tabindex', '-1');
      try { el.focus({ preventScroll: true }); } catch (_e) { el.focus(); }
      if (document.activeElement === el) return el;
    }
    return null;
  }
  /** Write html into box keeping what did not change. Focus inside a node that went lands on the first of `after` (a
   *  list, or a function that makes one from the new content). */
  function sxPatch(box, html, after) {
    if (box.__sxHtml === html && box.firstChild) return;
    var live = box.firstChild !== undefined && typeof document.createElement === 'function' && typeof box.contains === 'function';
    var tpl = live ? document.createElement('div') : null;
    if (!tpl || !('firstChild' in tpl)) { box.innerHTML = html; box.__sxHtml = html; return; }
    tpl.innerHTML = html;
    var had = document.activeElement, inside = !!had && had !== box && box.contains(had);
    sxMorphKids(box, tpl);
    box.__sxHtml = html;
    if (inside && !box.contains(had) && after) sxFocusFirst(typeof after === 'function' ? after() : after);
  }
  /** The activity block: Stop's own focus survives; when Stop goes (the turn ended), focus stays on the block. */
  function sxActApply(box, html) { sxPatch(box, html, [box]); }
  /** The live region hears the state's word once per change, never the ticking clock. The first paint is silent. */
  function sxActSay(r, text) {
    if (!r) return;
    if (r.actSaid === undefined) { r.actSaid = text; return; }
    if (text === r.actSaid) return;
    r.actSaid = text;
    var el = $('session-live-said'); if (el) el.textContent = text;
  }
  function paintActivity(r) {
    var box = $('session-live');
    if (!box || state.reading !== r) return;
    var f = r.feed, live = r.live || {};
    var on = f.connected || f.lastSeq > 0 || live.working;
    var bits = [];
    if (on && f.missed > 0) bits.push('<span class="warn">missed ' + f.missed + '</span>');
    if (on && r.queued > 0) bits.push('<span class="accent">' + (r.queued === 1 ? '1 queued' : r.queued + ' queued') + '</span>');
    if (on && f.fallback === 'reconnecting') bits.push('<span>reconnecting…</span>');
    var html = '<div class="sx-act-label"><span>ACTIVITY</span>' + (bits.length ? '<span class="sx-act-bits">' + bits.join('') + '</span>' : '') + '</div>';
    if (on) {
      var word = sxFeedWord(r), detail = sxFeedDetail(f, word);
      html += '<div class="sx-act-state"><span class="sx-dot ' + word.toLowerCase() + '" aria-hidden="true"></span><strong>' + word + '</strong>' +
        '<span class="sx-act-detail">' + esc(sxPlainLine(detail)) + '</span>' +
        '<span class="sx-act-clock" id="session-elapsed">' + esc(sxElapsed(f, r)) + '</span>' +
        // 7.0.110 audit A3: no Stop on this line at all. Hidden only by CSS before, so a late or failed sessions.css
        // left a one-tap Stop; the dock's two-step Stop (sxStopPaint) is the one way to stop from the reader.
        '</div>' +
        '<p class="sx-act-prompt">' + esc(f.prompt) + '</p>' +
        '<div class="sx-act-tail">' + f.tools.map(function (t) { return '<div class="sx-act-tool">' + esc(sxToolLine(t)) + '</div>'; }).join('') +
          (live.working && live.prose ? '<div class="sx-act-prose">' + esc(sxPlainLine(String(live.prose).slice(-600))) + '</div>' : '') + '</div>';
    } else {
      html += '<p class="sx-act-fallback">' + esc(f.fallback ? sxFallbackLine(f.fallback) : 'Connecting to the live feed…') + '</p>';
    }
    // Control audit C1: a stream event patches the block in place, so the Stop a keyboard sits on stays the same button
    // and keeps focus. Only the state's word goes to the small live region, once per change; the clock stays quiet.
    sxActApply(box, html);
    sxActSay(r, on ? 'Session ' + sxFeedWord(r).toLowerCase() + '.' : f.fallback ? sxFallbackLine(f.fallback) : '');
    if (typeof sxStopPaint === 'function') sxStopPaint(r);
    if (typeof sxDockApply === 'function') sxDockApply();   // the working flag decides whether a card holds Full
    // The clock ticks only while the session works or waits (Control 0.5.337). A Working that only the write gate
    // says is re-asked even with no live feed (QA 6.99.29), so it cannot stand forever once the feed is lost.
    clearInterval(r.feedTimer); r.feedTimer = null;
    var t = sxTruth(r), w = t ? t.word : 'Idle';
    if (((f.connected || f.lastSeq > 0) && (w === 'Working' || w === 'Waiting')) || (t && t.src === 'gate' && w === 'Working')) {
      r.feedTimer = setInterval(function () {
        if (state.reading !== r) { clearInterval(r.feedTimer); return; }
        var el = $('session-elapsed'); if (el) el.textContent = sxElapsed(r.feed, r);
        if (sxGateStale(r)) sxProbeAttach(r);
      }, 1000);
    }
  }
  // EventSource hides the status of a refused stream, so one GET reads it for the fallback line.
  function sxProbeStream(provider, id, r) {
    var ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    fetch(sessionPath(provider, id, '/stream?seed=turn'), { headers: { 'X-COS-Web': '1' }, credentials: 'same-origin', signal: ctrl ? ctrl.signal : undefined })
      .then(function (res) { var code = res.status; if (ctrl) ctrl.abort(); return code; }, function () { return 0; })
      .then(function (code) {
        if (state.reading !== r || r.feed.lastSeq > 0) return;
        r.feed.fallback = code === 200 ? 'stream_lost' : code ? 'http_' + code : 'unreachable';
        paintActivity(r);
      });
  }

  // The live stream: one JSON object per data line, `kind` = status | prompt | tool | prose | heartbeat.
  function watchSession(provider, id) {
    var r0 = state.reading;
    if (typeof EventSource !== 'function') { if (r0) { r0.feed.fallback = 'unsupported'; paintActivity(r0); } return; }
    var es;
    try { es = new EventSource(sessionPath(provider, id, '/stream?seed=turn')); } catch (_e) { if (r0) { r0.feed.fallback = 'unsupported'; paintActivity(r0); } return; }
    state.stream = es;
    var wasWorking = false, wasWaiting = false;
    es.onerror = function () {
      var r = state.reading;
      if (!r || r.id !== id || state.stream !== es) return;
      if (es.readyState === 2) {
        if (r.feed.lastSeq > 0) { r.feed.connected = false; r.feed.fallback = 'stream_lost'; paintActivity(r); }
        else sxProbeStream(provider, id, r);
      } else { r.feed.fallback = 'reconnecting'; paintActivity(r); }
    };
    es.onmessage = function (ev) {
      var e; try { e = JSON.parse(ev.data); } catch (_e) { return; }
      var r = state.reading;
      if (!r || r.id !== id) return;
      applyFeed(r, e);
      if (e.kind === 'status') {
        // 6.99.29: the one state (sxTruth), never this line's own reading of itself.
        setLive({});
        var working = !!(r.live && r.live.working);
        var waiting = !working && (e.state === 'waiting' || e.state === 'needs_input' || e.agent_state === 'waiting');
        var el = $('session-state');
        if (el) el.textContent = working ? 'Working now' : waiting ? 'Waiting for you' : 'Open';
        if (typeof readerMacPaint === 'function') readerMacPaint(r, waiting);
        if (wasWorking && !working) { refreshTurns(provider, id); replyEnded(r); }
        wasWorking = working;
        // Gone to waiting: its question may be parked for this page now (6.99.27).
        if (waiting && !working && !wasWaiting) questionsNudge();
        wasWaiting = waiting && !working;
      } else if (e.kind === 'tool') {
        setLive({ step: [e.verb, e.target].filter(Boolean).join(' ') });
      } else if (e.kind === 'prose' && e.text) {
        setLive({ prose: String(e.text) });
      } else if (e.kind === 'prompt') {
        paintActivity(r);
      }
    };
  }
  function setLive(patch) {
    var r = state.reading; if (!r) return;
    // The working flag is never set here: it is the one state's (sxSettle).
    var p = Object.assign({}, patch); delete p.working;
    r.live = Object.assign(r.live || {}, p);
    var moved = sxSettle(r);
    paintActivity(r);
    if (moved) renderVerdict(r);
  }
  // ── 7.0.29 ADD 3 (Miles 00:01 "we have to hit continue to steer the session"; 00:03 "Refresh doesn't seem to do
  // anything"; the lead's ruling 00:02 and A1 to A3 00:47): the changed-thread stop. The server guard is unchanged; the
  // page does the acknowledging. Shown, not just drawn (A1): a turn counts as shown only while the reader is at the
  // newest turn (following it, or scrolled to the end since). Read from the reader's own pin and scroll, no observer per
  // turn. Only turns with words count; tool steps are not turns here.
  function sxTextTurns(turns) { return (turns || []).filter(function (t) { return t && String(t.text || t.content || '').trim(); }); }
  function sxAtEnd() {
    try {
      var body = $('session-body');
      // Held on the question card is not the end: the turns above it are not in view.
      if (body && document.documentElement.classList.contains('sx-frame')) return (SX_PIN.body === body && SX_PIN.mode !== 'question') || body.scrollTop >= body.scrollHeight - body.clientHeight - 4;
      var de = document.documentElement;
      return (window.scrollY || 0) + window.innerHeight >= de.scrollHeight - 4;
    } catch (_e) { return false; }   // a page without these (a test harness): nothing counts as shown, so nothing resends
  }
  function sxMarkShown(r) {
    if (!r || state.reading !== r || !sxAtEnd()) return;
    r.shown = r.shown || {};
    sxTextTurns(r.turns).forEach(function (t) { r.shown[sxTurnSig(t)] = 1; });
  }
  // At Send: what he had been shown, and whether the session was already waiting on him.
  function sxPressSeen(r) {
    sxMarkShown(r);
    return { shown: Object.assign({}, r.shown || {}), waiting: !!r.waitingNow };
  }
  // After a changed-thread refusal: fetch the turns (the refreshTurns request), draw them, and say what is new since Send:
  // turns with words he had not been shown, or a question or permission now waiting that was not (A2). null: the fetch
  // failed, so nothing can be said and the box shows.
  function sxChangedLook(r, seen) {
    return api(sessionPath(r.provider, r.id, sessionTurnsQuery())).then(function (d) {
      if (state.reading !== r) return null;
      var turns = Array.isArray(d && d.recent_turns) ? d.recent_turns : [];
      var box = $('session-turns'); if (box) { sxMergeTurns(box, r.turns || [], turns, d); readerImagesMount(box, r); }
      r.detail = d; r.turns = turns; r.more = d.recent_turns_more === true;
      var fresh = sxTextTurns(turns).filter(function (t) { return !seen.shown[sxTurnSig(t)]; });
      // Waiting by the reader's own rule, or by the detail's own word (a session read as stale may still say it waits):
      // either way stopping is the safe side.
      return { fresh: fresh, newWait: (sxState(d) === 'waiting' || (d && d.agent_state === 'waiting')) && !seen.waiting };
    }, function () { return null; });
  }
  // Take him to the first new turn: it is drawn, and the stop is about it.
  function sxShowFresh(fresh) {
    if (!fresh || !fresh.length) return;
    var sig = sxTurnSig(fresh[0]), el = null;
    document.querySelectorAll('#session-turns .turn[data-sig]').forEach(function (n) { if (!el && n.getAttribute('data-sig') === sig) el = n; });
    sxUnpin();
    if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' }); else sxToNewest();
  }
  function refreshTurns(provider, id) {
    var reading = state.reading;
    return api(sessionPath(provider, id, sessionTurnsQuery())).then(function (d) {
      var r = state.reading;
      if (!r || r !== reading || r.id !== id || r.provider !== provider || !Array.isArray(d && d.recent_turns)) return false;
      var turns = d.recent_turns;
      var box = $('session-turns'); if (box) { sxMergeTurns(box, r.turns || [], turns, d); readerImagesMount(box, r); }
      // The header keeps the subtitle it opened with: a rewrap above the turns would move them.
      r.detail = d; r.turns = turns; r.more = d.recent_turns_more === true;
      sxMarkShown(r);
      renderHeld(r);
      loadQueue(provider, id);
      sxProbeAttach(r);
      return true;
    }).catch(function () { return false; });
  }
  function sxCheckDelivery(r) {
    sessionStatus('Checking the latest messages…');
    return refreshTurns(r.provider, r.id).then(function (fresh) {
      if (state.reading !== r) return;
      if (!fresh) { sessionStatus('Could not refresh this chat. Keep your draft here and try the check again.', 'error'); return; }
      sxToNewest();
      sessionStatus('Chat refreshed. Look for the earlier message before sending again.');
    });
  }
  // Control's queue line for a parked turn (Models.swift 1655): Next, 2nd in line, 3rd in line.
  function sxReceiptFiles(names) {
    return Array.isArray(names) ? names.join(' · ') : '';
  }
  function receiptLabel(label, names, previews) {
    var shown = (previews || []).map(function (p) { return p.name; });
    var others = (names || []).filter(function (name) {
      var i = shown.indexOf(name);
      if (i < 0) return true;
      shown.splice(i, 1); return false;
    });
    return others.length ? label + ' · ' + sxReceiptFiles(others) : label;
  }
  function sxQueueLine(t) {
    var p = Number(t.position);
    if (!(p >= 0)) return 'Waiting';
    if (p === 0) return 'Next';
    if (p === 1) return '2nd in line';
    if (p === 2) return '3rd in line';
    return (p + 1) + 'th in line';
  }
  // Why a waiting follow-up is held (server 7.0.25, S1: waiting_reason on the row, a short code the drain decided).
  // Plain words for the codes we know; any other well-formed code reads as a plain wait; a malformed value is not shown.
  var SX_HOLD_WORDS = {
    files_wait_for_turn_end: 'It has files, so it waits for the current turn to end.',
    turn_open: 'Waiting for the current turn to end.', turn_not_ended: 'Waiting for the current turn to end.',
    native_thread_working: 'Waiting for the current turn to end.',
    live_desktop_process: 'Waiting while another app has this session open.',
    native_target_busy: 'Waiting: another COS turn holds this session.',
    native_target_fenced: 'Waiting for this session to be released.',
    cancel_hold: 'Held for 2 minutes after a stop.'
  };
  function sxQueueWhy(t) {
    var c = t && t.waiting_reason;
    if (typeof c !== 'string' || !/^[a-z0-9_]{1,48}$/.test(c)) return '';
    return Object.prototype.hasOwnProperty.call(SX_HOLD_WORDS, c) ? SX_HOLD_WORDS[c] : 'Waiting for this session to be free.';
  }
  function mediaCard(p) {
    var video = p.kind === 'video';
    return '<button type="button" class="sx-photo-card" data-image-preview="' + esc(p.url) + '" data-image-name="' + esc(p.name) + '"' +
      (video ? ' data-preview-kind="video"' : '') + ' aria-label="' + (video ? 'Play ' : 'Preview ') + esc(p.name) + '">' +
      '<img loading="lazy" decoding="async" alt="" src="' + esc(p.poster || p.url) + '">' +
      (video ? '<span class="sx-video-play" aria-hidden="true">▶</span>' : '') + '<span>' + esc(p.name) + '</span></button>';
  }
  function sessionPhotosHtml(photos) {
    return photos && photos.length ? '<span class="sx-photo-strip">' + photos.map(mediaCard).join('') + '</span>' : '';
  }
  function uploadPreview(f) {
    if (!f || !/^m_[a-f0-9]{24}$/.test(f.mediaId) || (f.kind && f.kind !== 'photo' && f.kind !== 'video')) return null;
    var url = '/api/media/' + f.mediaId + '/content?variant=';
    return f.kind === 'video' ? { kind: 'video', name: f.name, url: url + 'phone', poster: url + 'thumb' }
      : { name: f.name, url: url + 'draft-image' };
  }
  function uploadedPhotosHtml(files) {
    return sessionPhotosHtml((files || []).map(uploadPreview).filter(Boolean));
  }
  function queuedPreview(row, slot, provider, id) {
    var url = queuePhotoUrl(provider, id, row.clientTurnId, slot);
    if ((row.videoSlots || []).includes(slot)) return { name: row.attachmentNames[slot], kind: 'video', url: url + '?variant=video', poster: url + '?variant=poster' };
    return (row.imageSlots || []).includes(slot) ? { name: row.attachmentNames[slot], url: url } : null;
  }
  function queuePhotoUrl(provider, id, key, slot) {
    return sessionPath(provider, id, '/queued-turns/' + encodeURIComponent(key) + '/images/' + slot);
  }
  function loadQueue(provider, id) {
    var r = state.reading;
    if (!r || r.id !== id || r.provider !== provider) return;
    var request = r.queueRequest = (r.queueRequest || 0) + 1;
    apiAnswer(sessionPath(provider, id, '/queued-turns')).then(function (q) {
      var box = $('session-queue');
      if (!box || state.reading !== r || r.queueRequest !== request || q.status !== 200) return;
      var rows = (q.status === 200 && q.body && q.body.turns) || [];
      var waiting = rows.filter(function (t) { return t.status === 'waiting' || t.status === 'queued' || t.status === 'pending'; });
      // QA 6.99.29: a queued message the server refused (or let expire) stays in view with the server's reason,
      // instead of vanishing from the line.
      var notSent = notSentRows(rows);
      if (q.status === 200) noteNotSent(provider, id, rows);
      if (q.status === 200 && r.queued !== waiting.length) { r.queued = waiting.length; paintActivity(r); }
      r.queueRows = waiting;
      if (r.queueEdit && !waiting.some(function (t) { return t.clientTurnId === r.queueEdit.clientTurnId; })) {
        // The editor remains available to copy the draft or discard it after delivery.
        var save = $('session-queue-editor') && $('session-queue-editor').querySelector('[data-action="save-queued"]');
        if (save) save.disabled = true;
        if (!r.queueEditGone) queueNotice('This message left the queue. You can still copy your edits.');
        r.queueEditGone = true;
      }
      if (!waiting.length && !notSent.length) { sxQueuePaint(box, ''); return; }
      var html = '<div class="sx-queue">' + (waiting.length ? '<p class="sx-queue-head">' + (waiting.length === 1 ? '1 queued follow-up' : waiting.length + ' queued follow-ups') + '</p>' : '') +
        waiting.map(function (t) {
          var manageable = canManageQueued(r, t);
          var why = sxQueueWhy(t);
          if (!t.attachmentNames && t.attachments && !why) why = t.attachments === 1 ? '1 file attached.' : t.attachments + ' files attached.';
          function action(name, label) {
            return '<button type="button" class="cx-btn quiet" data-action="' + name + '" data-turn-key="' + esc(t.clientTurnId) + '">' + label + '</button>';
          }
          if (t.owner === 'codex') why = 'Use Codex on your Mac to steer this message.';
          var filenames = sxReceiptFiles(t.attachmentNames);
          var photos = (t.attachmentNames || []).map(function (_, i) { return queuedPreview(t, i, provider, id); }).filter(Boolean);
          var actions = manageable ? (t.steerable ? action('steer-queued', 'Steer') : '') +
            (t.editable && typeof t.prompt === 'string' ? action('edit-queued', 'Edit') : '') + action('unqueue', 'Cancel') : '';
          return '<div class="sx-queue-row" data-queue-key="' + esc(t.clientTurnId) + '"><span class="sx-queue-state">' + esc(sxQueueLine(t)) + '</span><span class="sx-queue-text">' + esc(t.preview || t.prompt || 'Message') +
            (filenames ? '<span class="sx-queue-reason">' + esc(filenames) + '</span>' : '') + (photos.length ? sessionPhotosHtml(photos) : '') +
            (why ? '<span class="sx-queue-reason">' + esc(why) + '</span>' : '') + '</span>' +
            (actions ? '<span class="sx-queue-actions">' + actions + '</span>' : '') + '</div>';
        }).join('') +
        notSent.map(function (t) {
          return '<div class="sx-queue-row sx-queue-refused"><span class="sx-queue-state">' + esc(notSentLabel(t)) + '</span><span class="sx-queue-text">' + esc(t.preview || t.prompt || 'Message') +
            '<span class="sx-queue-reason">' + esc(notSentLine(t)) + '</span></span></div>';
        }).join('') + '</div>';
      sxQueuePaint(box, html);
    }).catch(function () {});
  }
  // Control audit C3: the queue repaints under a keyboard (every read, a reorder, a row that left). Rows are keyed by
  // their turn, so a row that stays keeps its buttons and their focus. Focus on a row that went lands on that row's
  // neighbour (never its Cancel, so a second Enter cannot cancel the next message), then the result line, then the box.
  function sxQueueRowOf(box, key) {
    var rows = box && key && box.querySelectorAll ? box.querySelectorAll('[data-queue-key]') : [];
    for (var i = 0; i < rows.length; i++) if (rows[i].getAttribute('data-queue-key') === key) return rows[i];
    return null;
  }
  function sxQueueButton(box, key, act, notAct) {
    var row = sxQueueRowOf(box, key); if (!row || !row.querySelectorAll) return null;
    var btns = row.querySelectorAll('button[data-action]');
    for (var i = 0; i < btns.length; i++) {
      var a = btns[i].getAttribute('data-action');
      if (act ? a === act : a !== notAct) return btns[i];
    }
    return null;
  }
  function sxQueueAfter(box, key, act, keys) {
    var at = keys.indexOf(key), list = [sxQueueButton(box, key, act), sxQueueButton(box, key, '', '')], i;
    for (i = at + 1; i < keys.length; i++) list.push(sxQueueButton(box, keys[i], '', 'unqueue'));
    for (i = at - 1; i >= 0; i--) list.push(sxQueueButton(box, keys[i], '', 'unqueue'));
    return list.concat(['session-queue-result', 'session-input']);
  }
  function sxQueuePaint(box, html) {
    var had = document.activeElement;
    var row = had && had !== box && box.contains && box.contains(had) && had.closest ? had.closest('[data-queue-key]') : null;
    var key = row ? row.getAttribute('data-queue-key') : '', act = row && had.getAttribute ? had.getAttribute('data-action') || '' : '';
    var keys = row ? Array.prototype.map.call(box.querySelectorAll('[data-queue-key]'), function (n) { return n.getAttribute('data-queue-key'); }) : [];
    sxPatch(box, html, row ? function () { return sxQueueAfter(box, key, act, keys); } : ['session-queue-result', 'session-input']);
  }

  // What the server says about writing into this session before anything is sent (Control's
  // probeChatAttachability): a busy thread parks a send, another app holding it idle asks first,
  // and anything else is the server's refusal, word for word.
  function sxProbeAttach(r) {
    // Today's overlay probes its own session object (r.view): the same verdict, painted by its view.
    r.probing = true;
    // Every attempt is stamped; a failed one backs the next off (sxGateStale). A gate answer resets both.
    if (r.gate) r.gate.triedAt = Date.now();
    var failed = function () { if (r.gate) r.gate.failures = (r.gate.failures || 0) + 1; };
    return apiAnswer(sessionPath(r.provider, r.id, '/attachability'), { timeoutMs: SX_PROBE_TIMEOUT_MS }).then(function (a) {
      if (state.reading !== r && !r.view) return;
      if (a.status === 404) { failed(); r.verdict = { attachable: false, reason: 'route_absent', reasonCopy: 'Update the COS server to continue a thread from here.', ownerCount: 0 }; viewOf(r).verdict(r); return; }
      var b = a.body || {};
      if (a.status !== 200 || typeof b.attachable !== 'boolean') { failed(); return; }
      var owners = Number(b.ownerCount) || 0;
      var codexQueue = r.provider === 'codex' && b.attachable === true && b.delivery === 'codex_queue';
      r.verdict = { attachable: b.attachable, reason: String(b.reason || ''), reasonCopy: String(b.reasonCopy || ''), ownerCount: owners, caution: b.attachable === true && owners > 0 && !codexQueue,
        // Steer mid-turn: the server says whether a message sent now goes into the running turn.
        midTurn: !!(b.midTurn && b.midTurn.available === true) };
      // 6.99.29: the gate's answer is a signal of the one state, as of now.
      sxNoteGate(r, codexQueue || (b.attachable === false && b.reason === 'native_thread_working'));
      sxRepaint(r);
    }).catch(failed).finally(function () { r.probing = false; });
  }
  var SX_PARK = {
    cursor: 'Working right now. A message you send goes into this Cursor chat when its turn ends.',
    codex: 'Working right now. A message you send joins the Codex app’s queue for this thread.',
    claude: 'Working right now. A message you send waits and lands when this turn ends.'
  };
  // Steer mid-turn: only when the server says this session takes a message inside its running turn.
  var SX_PARK_MIDTURN = 'Working right now. Your message lands at its next step.';
  // QA 7.0.0: a message with files never goes in mid-turn (the drain steers words only; a row with files waits for the
  // turn end, and the park answer says landsAt turn_end). With files in the box the note says so.
  var SX_PARK_FILES = 'Working right now. A message with files waits and lands when this turn ends.';
  // 7.0.56 (Direction 2, README "The working note"): ONE note while working, replacing today's two (the park line and
  // the passkey's "Send opens when it stops"). Its middle is sxParkLine's own form: at its next step only where the
  // session takes a message mid-turn, else waits for the turn end (with files too), or the Codex and Cursor forms. The
  // passkey sentence only where the passkey button exists (passkey true).
  /** This session's passkey composer is on somewhere it is shown (the reader, the Answer box or Today's sheet). */
  function sxPaOn(r) {
    return !!(r && typeof WEB_KEY === 'object' && WEB_KEY && (WEB_KEY.views || []).some(function (e) {
      return e && e.r === r && e.view && e.view.form && e.view.form.classList && e.view.form.classList.contains('pa-on');
    }));
  }
  function sxWorkNote(r, passkey, hasFiles) {
    var line = sxParkLine(r, hasFiles), mid = line === SX_PARK_MIDTURN ? 'Queue message lands at its next step.' : line.replace(/^Working right now\. /, '');
    return phoneEngine(r) + ' is working. ' + mid + (passkey ? ' You can also queue with your passkey.' : '');
  }
  // `hasFiles`: a view (Today's sheet) says whether its own box holds files; the reader's box is read here.
  function sxParkLine(r, hasFiles) {
    if (!(r.verdict && r.verdict.midTurn === true)) return SX_PARK[sxProvider(r.provider)];
    if (hasFiles === undefined) hasFiles = sxReaderHasFiles(r);
    return hasFiles ? SX_PARK_FILES : SX_PARK_MIDTURN;
  }
  /** The composer's "Working right now" note: a busy gate verdict, and the one state agrees. */
  function sxParkNoteShows(r) {
    var v = r.verdict;
    if (!v || v.attachable !== false || !/^(native_thread_working|native_target_busy)$/.test(v.reason)) return false;
    return sxFeedWord(r) === 'Working' || v.reason === 'native_target_busy';
  }
  var SX_FENCE_PAUSED = 'Sending is paused here because COS could not confirm an earlier message.';
  function sxFencedAttempt(r, opts, bound) {
    // An attach refusal happened before a turn POST. With a binding, the server marks delivery unknown.
    var copy = bound ? 'COS could not confirm delivery. Your draft is still here.' : 'This send was blocked before submission. Your draft is still here.';
    if (opts.held) settleHeld(r, opts.held, 'refused', copy);
    else {
      var view = viewOf(r);
      r.refusal = { fenced: true, copy: copy, supplement: sxSupplement('native_target_fenced') };
      view.status(r, '');
      view.verdict(r);
    }
    return 'refused';
  }
  function sxSupplement(reason) {
    if (reason === 'native_target_busy') return 'It frees itself within 30 minutes. Detaching is not available in Control yet.';
    if (reason === 'native_target_fenced') return 'Check the latest messages for the earlier send. If delivery is still unclear, inspect the original chat on your Mac.';
    return '';
  }
  function renderVerdict(r) {
    var box = $('session-verdict'), line = $('session-caution');
    if (!box || state.reading !== r) return;
    var v = r.verdict, html = '';
    var checkDelivery = '<button type="button" class="cx-btn quiet" data-sx="check-delivery">Check latest messages</button>';
    var forkBtn = '<button type="button" class="cx-btn quiet" data-action="fork-session" title="Runs your message in a copy of this thread. The original is untouched.">Fork with this message</button>';
    function refusalBox(copy, supplement, buttons) {
      return '<div class="sx-box refusal" role="status"><p>' + esc(copy) + '</p>' + (supplement ? '<p class="sx-box-sub">' + esc(supplement) + '</p>' : '') +
        (buttons ? '<div class="sx-box-actions">' + buttons + '</div>' : '') + '</div>';
    }
    if (r.cautionAsk) {
      html = '<div class="sx-box confirm" role="alertdialog" aria-labelledby="sx-caution-title" aria-describedby="sx-caution-body"><strong id="sx-caution-title">Send into an open session?</strong>' +
        '<p id="sx-caution-body">Another app on this Mac has this session open. It looks idle right now, but a reply will run with that session’s own permissions.</p>' +
        '<div class="sx-box-actions"><button type="button" class="cx-btn danger" data-sx="caution-send">Send anyway</button><button type="button" class="cx-btn quiet" data-sx="caution-cancel">Cancel</button></div></div>';
    } else if (r.phoneReview) {
      html = '<div class="sx-box confirm" role="alertdialog" aria-labelledby="sx-phone-review-title"><strong id="sx-phone-review-title">This session changed on your Mac</strong>' +
        '<p>Review the latest conversation before signing your message.</p><div class="sx-box-actions">' +
        '<button type="button" class="cx-btn" data-action="review-phone-message">Review and sign</button>' +
        '<button type="button" class="cx-btn quiet" data-action="cancel-phone-review">Back to draft</button></div></div>';
    } else if (r.refusal) {
      var f = r.refusal;
      html = refusalBox(f.copy, f.supplement,
        // 7.0.29 ADD 3: a changed thread says what each button does. The page has already refreshed, so no Refresh.
        (f.fenced ? checkDelivery : '') +
        (f.changed ? '<button type="button" class="cx-btn quiet" data-action="send-anyway">Send it anyway</button>' : '') +
        (f.retry ? '<button type="button" class="cx-btn quiet" data-sx="retry">Retry</button>' : '') +
        (f.fork ? (f.changed ? '<button type="button" class="cx-btn quiet" data-action="fork-session" title="Runs your message in a copy of this thread. The original is untouched.">Send to a copy</button>' : forkBtn) : ''));
    } else if (v && v.attachable === false && /^(native_thread_working|native_target_busy)$/.test(v.reason)) {
      // 6.99.29: "Working right now" only while the one state says so.
      // 7.0.56: the one note. Where the passkey button is drawn its note carries it (phoneBusyApply), so this one is not.
      // Off the ts.net name (no passkey composer) the note keeps today's words: its Send says Send while working.
      var paOn = sxPaOn(r);
      if (sxParkNoteShows(r) && !paOn) html = '<div class="sx-park"><p>' + esc(sxParkLine(r)) + '</p>' + (/fork/i.test(v.reasonCopy) ? '<div class="sx-box-actions">' + forkBtn + '</div>' : '') + '</div>';
      else if (sxParkNoteShows(r) && /fork/i.test(v.reasonCopy)) html = '<div class="sx-park"><div class="sx-box-actions">' + forkBtn + '</div></div>';
    } else if (v && v.attachable === false && v.reasonCopy) {
      html = v.reason === 'native_target_fenced'
        ? refusalBox(SX_FENCE_PAUSED, sxSupplement(v.reason), checkDelivery)
        : refusalBox(v.reasonCopy, sxSupplement(v.reason), /fork/i.test(v.reasonCopy) ? forkBtn : '');
      // An initial availability check can offer a fork before anyone has tried to send. Keep
      // the explanation and its action together, without filling the idle reader with a refusal.
      if (v.reason !== 'native_target_fenced' && /fork/i.test(v.reasonCopy))
        html = '<details class="sx-availability"><summary>Reply unavailable · Fork options</summary>' + html + '</details>';
    }
    // Activity refreshes must leave an open confirmation and its focused button in place.
    if (box.__verdictHtml !== html) {
      box.innerHTML = html;
      box.__verdictHtml = html;
      if (r.cautionAsk && box.querySelector) {
        var cancel = box.querySelector('[data-sx="caution-cancel"]');
        if (cancel && cancel.focus) cancel.focus({ preventScroll: true });
      }
    }
    if (line) {
      var caution = v && v.caution && !r.cautionAck && !r.cautionAsk ? (sxProvider(r.provider) === 'codex'
        ? 'The Codex app has this thread open. COS will ask before the first send, then hands your message to the app’s own queue, where it shows.'
        : 'Another app on this Mac has this session open. COS will ask before the first send. The reply lands in the transcript; the open desk tab will not show it until you resume.') : '';
      line.textContent = caution; line.classList.toggle('hidden', !caution);
    }
  }

  /** Repaint whichever card shows this session after its one state moved (the reader or a view). */
  function sxRepaint(r) {
    sxSettle(r);
    if (r.view) { if (typeof r.view.stateChanged === 'function') r.view.stateChanged(r); else r.view.verdict(r); return; }
    if (state.reading === r) { paintActivity(r); renderVerdict(r); if (typeof paintSessionFileAction === 'function') paintSessionFileAction(r); }
  }
  function sessionStatus(text, kind, actionHtml) {
    var el = $('session-status'); if (!el) return;
    var cls = 'status-line' + (kind === 'error' ? ' error' : ''), html = esc(text || '') + (actionHtml || '');
    // Control audit C2: the same result said again (a poll, a repaint) is not rewritten, so the live region reports it
    // once and a focused action in it (Try again) stays the same button.
    if (el.__said === html && el.className === cls) return;
    el.className = cls;
    el.__said = html;
    el.innerHTML = html;
  }
  // 11/07: the files sent with the words (media ids) are part of the draft: other files are another message, with a
  // key of its own, so the server never answers a new message with an old one's replay.
  function draftFor(text, r, ids) {
    r = r || state.reading;
    var files = Array.isArray(ids) ? ids.slice() : [];
    if (!r.draft || r.draft.text !== text || (r.draft.ids || []).join(',') !== files.join(',')) r.draft = { text: text, key: newTurnKey(), ids: files };
    return r.draft;
  }
  // 7.0.29 (lead F3: the rail's Back sits level with Send, so a mis-tap is likely): words typed in a session's reply
  // box and not sent come back when that session opens again in this tab, after Back, the rail or another pane. Kept in
  // memory, per session, as he types; dropped when the box is empty or when those words are sent.
  var SX_UNSENT = {};
  function unsentKey(provider, id) { return String(provider || '') + '|' + String(id || '').toLowerCase(); }
  function unsentSave() {
    var r = state.reading, input = $('session-input');
    if (!r || !input) return;
    var k = unsentKey(r.provider, r.id);
    if (typeof saveSessionFileDraft === 'function' && READER_FILES) saveSessionFileDraft(r, READER_FILES[r.provider + '|' + r.id]);
    if (input.value.trim()) SX_UNSENT[k] = input.value; else delete SX_UNSENT[k];
  }
  function unsentRestore(r) {
    var input = $('session-input'), v = r ? SX_UNSENT[unsentKey(r.provider, r.id)] : '';
    if (input && v && !input.value) { input.value = v; autoGrow(input); }
  }
  // 7.0.29 R4 (Q1 Note 1): the saved words of the session the message was sent FROM only, never another session's
  // words that happen to match. No session named, nothing is dropped.
  function unsentDrop(text, r) {
    if (!r || !r.provider || !r.id) return;
    var k = unsentKey(r.provider, r.id), v = SX_UNSENT[k];
    if (v == null) return;
    var t = String(text).trim(), bare = typeof turnEndBare === 'function' ? turnEndBare(text) : t;
    v = String(v).trim();
    if (v === t || v === bare) delete SX_UNSENT[k];
  }
  // The box is cleared only of the very words that were sent; anything typed since stays. `r` is the session they were
  // sent from: another session's box is never touched (R4).
  function clearBoxOf(text, r) {
    if (typeof unsentDrop === 'function') unsentDrop(text, r || state.reading);
    if (r && state.reading !== r) return;
    var input = $('session-input');
    // 7.0.18: an answer to a turn-end ask was sent with the attribution in front; the box holds his words without it.
    if (input && (input.value.trim() === String(text).trim() || input.value.trim() === turnEndBare(text))) { input.value = ''; autoGrow(input); }
    if (state.reading && state.reading.draft && state.reading.draft.text === text) state.reading.draft = null;
  }
  // Words go back in the box only if the box is empty; otherwise the status line keeps them. `files` says what became
  // of the message's files (heldFilesBack). 7.0.29 R4: when `r`, the session they came from, is not the one open, they
  // go to that session's saved words (back in its box when it opens), never into the open session's box.
  function returnToBox(text, why, files, r) {
    if (r && r.provider && r.id && state.reading !== r) {
      if (typeof unsentKey === 'function') { var k = unsentKey(r.provider, r.id), had = SX_UNSENT[k]; SX_UNSENT[k] = had && String(had).trim() ? had + '\n\n' + text : text; }
      return;
    }
    var input = $('session-input');
    if (input && !input.value.trim()) { input.value = text; autoGrow(input); if (typeof unsentSave === 'function') unsentSave(); sessionStatus(why + ' Your message is back in the box.' + (files || ''), 'error'); }
    else sessionStatus(why + ' Not sent: “' + String(text).slice(0, 80) + (text.length > 80 ? '…' : '') + '”' + (files || ''), 'error');
  }
  // Your words show in the conversation the moment the Mac accepts them; the next refresh of
  // the transcript replaces the bubble with the real turn.
  function showPendingTurn(text, note, heldKey, files) {
    var box = $('session-turns'); if (!box) return;
    var ph = box.querySelector('.reader-placeholder'); if (ph) ph.remove();
    var el = document.createElement('div');
    el.className = 'turn user pending';
    if (heldKey) el.setAttribute('data-held-key', heldKey);
    el.innerHTML = '<span class="who">You, ' + esc(note) + '</span>' + md(text) + (files && files.length ? uploadedPhotosHtml(files) : '');
    box.appendChild(el);
    requestAnimationFrame(function () { if (typeof sxToNewest === 'function') sxToNewest(); else window.scrollTo(0, document.documentElement.scrollHeight); });
  }
  function heldBubble(key) { return document.querySelector('#session-turns .turn.pending[data-held-key="' + key.replace(/[^A-Za-z0-9_-]/g, '') + '"]'); }
  function renderHeld(r) {
    r.held.forEach(function (h) { if (!h.cancelled && !heldBubble(h.key)) showPendingTurn(h.text, h.files && h.files.length ? receiptLabel('queued', h.files.map(function (f) { return f.name; }), h.files.map(uploadPreview).filter(Boolean)) : 'sends after this reply', h.key, h.files); });
  }

  // Where the send path below reports: the reader's own page by default. Today's overlay (panes/today-actions.js)
  // hands continueSession a session object with its own view, so a reply or a steer from Today runs this same attach,
  // turn and queue path (one binding store, one key per draft, the same refusals). The overlay keeps its own copies of
  // the gates around it (sendSessionTurn), the turn watch (watchTurn) and the refusal box (renderVerdict).
  var READER_VIEW = {
    status: function (r, text, kind, actionHtml) { sessionStatus(text, kind, actionHtml); },
    pending: function (r, text, note, files) { showPendingTurn(text, note, null, files); },
    clear: function (r, text) { clearBoxOf(text, r); },
    verdict: function (r) { renderVerdict(r); },
    hold: function (r, draft) { holdUntilReplyEnds(r, draft); },
    watch: function (r, bindingId, key) { watchTurn(bindingId, key, r.provider, r.id); },
    queue: function (r) { loadQueue(r.provider, r.id); }
  };
  function viewOf(r) { return (r && r.view) || READER_VIEW; }

  // ── files with a message to a session (6.99.27, Miles: "We still don't have the ability to take picture, or add photo
  // or files from the web") ──
  // The COS chat's attach kit (panes/cos-chat.js, W.cosChat.attach), as on Today's reply box: Take photo and the clip,
  // any file the Mac takes on a turn (threadTurnFileBytes, 64 MB; a video 100 MB), up to the advertised limit, sent as it is. The ids go
  // with the words; the server writes where each file is on the Mac under them. One box per session, kept in this tab.
  var READER_FILES = {};
  function readerKit() { var c = window.COSWeb && window.COSWeb.cosChat; return c && c.attach ? c.attach : null; }
  function readerFilesOn() { var k = readerKit(); return !!(k && k.turnFiles() > 0 && state.reading); }
  // Save only references to completed uploads in this tab. The stable turn key makes
  // a retry after a reload the same submission, even if the response was lost.
  function saveSessionFileDraft(r, box) {
    var input = $('session-input');
    if (!box) return;
    var key = 'cos.session.file-draft.' + unsentKey(r.provider, r.id);
    try {
      if (!box.atts.length || box.atts.some(function (f) { return f.state !== 'ready'; })) { sessionStorage.removeItem(key); return; }
      if (!input || state.reading !== r) return;
      var refs = box.atts.map(function (f) { return { mediaId: f.mediaId, name: f.name, size: f.size, kind: f.kind, mime: f.mime, keptAt: f.keptAt }; });
      var draft = draftFor(input.value.trim(), r, refs.map(function (f) { return f.mediaId; }));
      sessionStorage.setItem(key, JSON.stringify({ text: input.value, turnKey: draft.key, files: refs }));
    } catch (_e) { /* The in-memory draft still works when tab storage is unavailable. */ }
  }
  function restoreSessionFileDraft(r, kit, box) {
    var key = 'cos.session.file-draft.' + unsentKey(r.provider, r.id), input = $('session-input');
    if (!input || state.reading !== r) return;
    try {
      var saved = JSON.parse(sessionStorage.getItem(key) || 'null');
      if (!saved || typeof saved.text !== 'string' || !Array.isArray(saved.files) || saved.files.length > kit.max) return;
      if (input.value && input.value !== saved.text) return;
      if (!input.value) { input.value = saved.text; autoGrow(input); }
      if (!saved.files.every(function (f) { return f && f.mediaId && f.keptAt > Date.now() - HELD_FILE_KEEP_MS; })) {
        sessionStorage.removeItem(key); sessionStatus('Your draft is back. Attach the expired files again.', 'error'); return;
      }
      r.draft = { key: saved.turnKey, text: saved.text.trim(), ids: saved.files.map(function (f) { return f.mediaId; }) };
      kit.restore(box, saved.files);
    } catch (_e) { /* Tab restoration is best effort. */ }
  }
  function readerBox(r) {
    var kit = readerKit(); if (!kit || !r) return null;
    var key = r.provider + '|' + r.id;
    if (!READER_FILES[key]) {
      READER_FILES[key] = kit.box({
        changed: function (box) {
          var active = state.reading;
          var visible = active && READER_FILES[active.provider + '|' + active.id] === box;
          saveSessionFileDraft(visible ? active : r, box);
          if (visible) paintReaderFiles();
        },
        removed: function () { sessionStatus(''); },
        signedOut: function () { sessionStatus('This browser was signed out. Your message and files are kept. Sign in, then tap Retry on each file.', 'error'); }
      }, { anyBytes: kit.turnFileBytes() });
      restoreSessionFileDraft(r, kit, READER_FILES[key]);
    }
    if (!READER_FILES[key].anyBytes && !READER_FILES[key].atts.length && kit.turnFileBytes()) READER_FILES[key].anyBytes = kit.turnFileBytes();
    return READER_FILES[key];
  }
  // Whether the reader's own box holds a file for this session (any state: a file still uploading goes with the message).
  function sxReaderHasFiles(r) {
    if (!r || r.view || state.reading !== r || !readerFilesOn()) return false;
    var box = readerBox(r);
    return !!(box && box.atts.length);
  }
  function readerFilesState(box) {
    var kit = readerKit();
    if (!kit || !box || !box.atts.length) return 'none';
    return kit.pending(box) ? 'waiting' : kit.failed(box) ? 'failed' : 'ready';
  }
  function paintSessionFileAction(r) {
    var form = $('session-form'), send = $('session-send'), box = READER_FILES[r.provider + '|' + r.id];
    if (!form || !send || state.reading !== r) return;
    var st = readerFilesState(box), files = st !== 'none';
    var busy = !!((r.live && r.live.working) || (r.gate && r.gate.busy) || (r.verdict && r.verdict.reason === 'native_target_busy'));
    form.classList.toggle('has-turn-files', files);
    var timing = $('session-file-timing');
    if (timing) timing.hidden = !(files && busy);
    if (files) {
      var suffix = box.atts.length === 1 ? ' with file' : ' with files';
      send.textContent = st === 'waiting' ? 'Uploading' : (busy ? 'Queue' : 'Send') + suffix;
      if (!r.sending) send.disabled = st === 'waiting';
    }
  }
  function paintReaderFiles() {
    var kit = readerKit(), r = state.reading, slot = $('session-clip'), list = $('session-files');
    if (typeof railActsSync === 'function') railActsSync();   // 7.0.110 1B: the rail's Attach follows the reader's files
    if (!slot || !list) return;
    if (!readerFilesOn()) { slot.innerHTML = ''; list.innerHTML = ''; list.classList.add('hidden'); return; }
    var box = readerBox(r), full = box.atts.length >= kit.max, mode = String(box.anyBytes || 0);
    if (slot.getAttribute('data-mode') !== mode) { slot.innerHTML = kit.cameraHtml('data-sx-file') + kit.clipHtml('data-sx-file', { any: box.anyBytes }); slot.setAttribute('data-mode', mode); }
    Array.prototype.forEach.call(slot.querySelectorAll('.cc-attach'), function (l) { l.classList.toggle('full', full); });
    Array.prototype.forEach.call(slot.querySelectorAll('[data-sx-file]'), function (i) { i.disabled = full || !!r.sending; });
    list.innerHTML = (box.atts.length ? '<p id="session-file-timing" hidden>Delivers when the current turn ends.</p>' : '') + kit.chipsHtml(box, 'data-action') + (box.atts.length ? '<p class="att-limit">' + esc(kit.limitLine(box)) + '</p>' : '');
    list.classList.toggle('hidden', !box.atts.length);
    // QA 7.0.0: the "Working right now" note depends on whether files go with the message (sxParkLine).
    if (r && r.verdict) renderVerdict(r);
    // Send and Fork wait while a file uploads. A failed file never greys them out (QA 6.99.27): a tap says why.
    var st = readerFilesState(box), form = $('session-form');
    if (!form || r.sending) return;
    var send = $('session-send'), forkBtn = form.querySelector('[data-action="fork-session"]');
    if (send) { send.disabled = st === 'waiting'; send.textContent = st === 'waiting' ? 'Uploading' : 'Send'; }
    if (forkBtn) forkBtn.disabled = st === 'waiting';
    // Removing the last chip restores the eligible text-only passkey action.
    if (st === 'none' && form.classList.contains('has-turn-files')) phoneBusyPaint(r);
    paintSessionFileAction(r);
  }
  function addReaderFiles(list) {
    var kit = readerKit(), r = state.reading; if (!kit || !r || !readerFilesOn() || !list || !list.length) return;
    var refusals = kit.add(readerBox(r), list);
    if (refusals.length) sessionStatus(refusals.join(' '), 'error');
    paintReaderFiles();
  }
  // The files that went with a message leave the box; any added since stay. Taken, not removed: the status line stays
  // (a held message's Don't send is on it). Answers what went, for a held message to keep.
  function readerFilesSent(box, ids) {
    var kit = readerKit(); if (!kit || !box || !ids || !ids.length) return [];
    return kit.take(box, ids);
  }
  // QA 6.99.27: a held message keeps what its files were, so if it does not go, it comes back whole (heldFilesBack).
  function keepHeldFiles(r, text, ids, went) {
    if (!went || !went.length) return;
    r.held.forEach(function (h) { if (!h.files && h.text === text && (h.ids || []).join(',') === ids.join(',')) h.files = went; });
    saveHeld(r);
    var entry = r.held.find(function (h) { return h.text === text && (h.ids || []).join(',') === ids.join(','); });
    var bubble = entry && heldBubble(entry.key);
    if (bubble) {
      bubble.querySelector('.who').textContent = receiptLabel('You, queued', went.map(function (f) { return f.name; }), went.map(uploadPreview).filter(Boolean));
      var photos = uploadedPhotosHtml(went);
      if (photos && !bubble.querySelector('.sx-photo-strip')) bubble.insertAdjacentHTML('beforeend', photos);
    }
  }
  // The Mac keeps a file no turn took for 4 hours (lib/turn-file-store.ts, and the media store's own rule); this
  // trusts a file for 5 minutes less. Past that it says the file has gone rather than offer one the send would refuse.
  var HELD_FILE_KEEP_MS = 4 * 60 * 60000 - 5 * 60000;
  function heldFilesBack(r, h) {
    var ids = h.ids || []; if (!ids.length) return '';
    var kit = readerKit(), box = readerFilesOn() ? readerBox(r) : null, now = Date.now();
    var known = (h.files || []).filter(function (f) { return f && ids.indexOf(f.mediaId) >= 0; });
    var kept = known.filter(function (f) { return f.keptAt > 0 && now - f.keptAt < HELD_FILE_KEEP_MS; });
    var back = box && kept.length ? kit.restore(box, kept) : 0;
    var lost = ids.length - back, expired = known.length - kept.length;
    var said = !back ? '' : back === ids.length ? (back === 1 ? ' Its file is attached again.' : ' Its ' + back + ' files are attached again.')
      : ' ' + back + ' of its files ' + (back === 1 ? 'is' : 'are') + ' attached again.';
    if (!lost) return said;
    var gone = lost === expired
      ? (lost === 1 ? ' The file it carried was kept for 4 hours and has gone.' : ' The ' + lost + ' files it carried were kept for 4 hours and have gone.')
      : (lost === 1 ? ' A file it carried did not come back.' : ' ' + lost + ' files it carried did not come back.');
    return said + gone + ' Attach ' + (lost === 1 ? 'it' : 'them') + ' again.';
  }

  function sendSessionTurn(fork, opts) {
    var r = state.reading; var form = $('session-form');
    if (!r || !form) return;
    var input = $('session-input'), text = input.value.trim();
    if (!text) { sessionStatus(fork ? 'Write what the copy should do first.' : 'Write a message first.', 'error'); return; }
    // 6.99.27: files. Never before every upload has finished, never with one that failed. A fork carries them too: its
    // first turn is this message, so the copy gets the same files (the fork route writes their paths as a turn does).
    var fb = readerFilesOn() ? readerBox(r) : null, fst = readerFilesState(fb);
    if (fst === 'waiting') { sessionStatus('A file is still uploading. ' + (fork ? 'Fork' : 'Send') + ' when it finishes.'); return; }
    if (fst === 'failed') { sessionStatus('A file did not upload. Retry it or remove it.', 'error'); return; }
    var fileIds = fst === 'ready' ? readerKit().ids(fb) : [];
    if (fileIds.length && !fork) opts = Object.assign({}, opts || {}, {
      attachmentIds: fileIds, fileNames: fb.atts.filter(function (f) { return fileIds.indexOf(f.mediaId) >= 0; }).map(function (f) { return f.name; }),
      photos: fb.atts.filter(function (f) { return (f.kind === 'photo' || f.kind === 'video') && fileIds.indexOf(f.mediaId) >= 0; }).map(function (f) { return { name: f.name, mediaId: f.mediaId, kind: f.kind }; })
    });
    // Control's caution (SessionChatVerdict.caution): another app holds this session and looks
    // idle, so the first send asks before it writes. A fork writes to a copy and never asks.
    if (!fork && r.verdict && r.verdict.caution && !r.cautionAck) { r.cautionAsk = true; r.cautionVia = 'plain'; renderVerdict(r); return; }
    // One send at a time: Enter submits the form even while Send is disabled, and a second send
    // during the first attach could park the same text in the queue while the first lands.
    if (r.sending) return;
    if (r.refusal || r.cautionAsk) { r.refusal = null; r.cautionAsk = false; renderVerdict(r); }
    // 7.0.18: while a turn-end ask is open, the box's words are his own answer ('Other' in the contract): sent with the
    // same attribution as a choice. A fork goes to a copy and is not an answer, so it is sent as written.
    var answering = !!(!fork && r.turnEnd && turnEndOf(readerRowOf(r)));
    if (answering) text = turnEndPrompt(text);
    // 7.0.29 ADD 3: what he had been shown when he pressed Send. A turn-end answer never resends by itself; R6 (Q1's nit):
    // the same test as the answer's prefix (r.turnEnd AND the ask still open), so a message after a closed ask is a message.
    if (!fork && typeof sxPressSeen === 'function') opts = Object.assign({}, opts || {}, { seen: answering ? null : sxPressSeen(r) });
    r.sending = true;
    var btns = form.querySelectorAll('button'); btns.forEach(function (b) { b.disabled = true; });
    var done = function () { r.sending = false; btns.forEach(function (b) { b.disabled = false; }); paintReaderFiles(); };
    (fork ? forkSession(r, text, fileIds) : continueSession(r, text, opts || {}).then(function (how) {
      // The Mac took the message (sent, waiting in line, or held until the reply ends): its files went with it.
      if (/^(sent|parked|held)$/.test(how)) { var went = readerFilesSent(fb, fileIds); if (how === 'held') keepHeldFiles(r, text, fileIds, went); }
      return how;
    })).then(done, function (err) {
      done();
      if (state.reading !== r) return;
      var why = err && err.name === 'AbortError'
        ? (fork ? 'No answer from your Mac yet. The copy may still be made; tapping Fork again is safe, it will not make a second one.' : 'No answer from your Mac yet. It may still land. Sending again is safe; it will not post twice.')
        : (err && err.message) || 'Could not reach your Mac.';
      sessionStatus('');
      r.retryFork = !!fork;
      r.refusal = { copy: why, retry: true, fork: !fork };
      renderVerdict(r);
    });
  }

  // One attempt to deliver `text`. `opts.held` is a message waiting for a reply to end: its
  // attempts never touch the box or the status line unless they settle it.
  // Resolves to 'sent' | 'parked' | 'held' | 'refused' | 'changed' | 'busy' (an answer the session was too busy to take).
  function continueSession(r, text, opts) {
    var provider = r.provider, id = r.id;
    var draft = opts.held ? { text: opts.held.text, key: opts.held.key, ids: opts.held.ids || [] } : draftFor(text, r, opts.attachmentIds), view = viewOf(r);
    // Files go only to a server that said it takes them (threadTurnAttachments); the caller shows no clip otherwise.
    var files = draft.ids && draft.ids.length ? { attachmentIds: draft.ids } : {};
    if (!opts.held) view.status(r, 'Sending');
    // 7.0.38 (lead 07:16 and 07:20, X1 07:12): an answer to a turn-end question is never held, and never queued except
    // Send anyway. It lands now or it is not sent: a queued or held answer went later with no ask id, whatever happened
    // to the question. A tapped choice, the box's own answer and Send anyway all carry the contract words in front.
    // Send anyway (his deliberate tap; its words say the session has moved on) may wait in line, marked so the server's
    // queue takes it; never behind COS's own turn, which only a timer would send.
    var answer = !opts.held && isTurnEndAnswer(draft.text);
    var busy = function () { view.status(r, TURN_END_QUOTE.busy(TURN_END_QUOTE.label(draft.text)), 'error'); return 'busy'; };
    var parkable = !answer || !!opts.turnEndSendAnyway;
    var bound = bindingFor(provider, id);
    var attach = bound ? Promise.resolve({ ok: true, binding: bound }) : apiAnswer(sessionPath(provider, id, '/attach'), { method: 'POST', body: { cosSessionId: cosSessionId() }, timeoutMs: 20000 }).then(function (a) {
      // 201 Created on success; any 2xx that says attached counts.
      if (a.status >= 200 && a.status < 300 && a.body.attached === true && a.body.bindingId && typeof a.body.epoch === 'number') {
        var b = { bindingId: a.body.bindingId, epoch: a.body.epoch, at: Date.now() };
        rememberBinding(provider, id, b);
        return { ok: true, binding: b };
      }
      return { ok: false, refusal: a.body };
    });
    return attach.then(function (at) {
      // Busy right now (the Mac is writing to it, or another binding holds it): park the
      // message in the session's own queue; the server delivers it when the session is free.
      // Any other refusal is permanent for this thread, and a parked message would never go.
      if (!at.ok) {
        var why = (at.refusal && at.refusal.reason) || '';
        if (why === 'native_target_fenced') return sxFencedAttempt(r, opts, false);
        if (PARKABLE_REFUSALS.test(why)) return parkable ? parkTurn(r, draft, at.refusal, opts) : busy();
        var copy = ((at.refusal && at.refusal.reasonCopy) || 'COS cannot write to this session right now.') + ' Fork sends your message to a copy instead.';
        if (opts.held) settleHeld(r, opts.held, 'refused', copy);
        else {
          // Control's refusal box: the server's words, then Fork with this message.
          view.status(r, '');
          r.refusal = { copy: (at.refusal && at.refusal.reasonCopy) || 'COS cannot write to this session right now.', supplement: sxSupplement(why), fork: true };
          view.verdict(r);
        }
        return 'refused';
      }
      // QA 6.99.29: a turn this page sends starts new work, so the last Stop (or finished COS turn) no longer
      // mutes the working signals that follow (a held follow-up goes 800 ms after the end, inside the echo window).
      r.stoppedAt = null;
      return apiAnswer('/api/agent-sessions/bindings/' + encodeURIComponent(at.binding.bindingId) + '/turns', {
        method: 'POST', timeoutMs: 25000,
        body: Object.assign({ prompt: draft.text, epoch: at.binding.epoch, targetKey: targetKey(provider, id), clientTurnId: draft.key }, files, opts.acknowledgedRevision ? { acknowledgedRevision: opts.acknowledgedRevision } : {}, opts.turnEndAskId ? { turnEndAskId: opts.turnEndAskId } : {}, opts.turnEndSendAnyway ? { turnEndSendAnyway: true } : {}),
      }).then(function (t) {
        var b = t.body || {};
        if (t.status >= 200 && t.status < 300 && (b.outcome === 'queued' || b.outcome === 'completed')) {
          if (opts.held) settleHeld(r, opts.held, 'sent');
          else { view.pending(r, draft.text, !r.view && draft.ids && draft.ids.length ? receiptLabel('queued for the session', opts.fileNames, opts.photos) : b.replayed ? 'already sent' : 'sent', opts.photos); view.clear(r, draft.text); }
          // 7.0.38 (lead 08:0x): whether it is in the session now (completed) or only accepted (queued), for "Answered".
          r.lastTurn = { key: draft.key, outcome: b.outcome, via: b.via || '', files: !!(draft.ids && draft.ids.length) };
          view.status(r, !r.view && draft.ids && draft.ids.length ? 'Submitted with files. Waiting for the session to confirm.' : b.replayed ? 'Already sent. Watching for the reply.' : 'Sent. Watching for the reply.');
          view.watch(r, at.binding.bindingId, draft.key);
          // 6.99.29: a turn that went live is in the open session, which now works on it.
          if (b.outcome === 'completed' && b.via === 'live') { sxNoteGate(r, true); try { sxRepaint(r); } catch (_e) {} }
          return 'sent';
        }
        var reason = b.reason || '';
        if (reason === 'native_target_fenced') return sxFencedAttempt(r, opts, true);
        if (reason === 'native_thread_working') return parkable ? parkTurn(r, draft, b, opts) : busy();
        // COS's own reply is still running on this thread. The server's queue counts that
        // thread as free (the running child is COS's), so it cannot park this; the page holds
        // it under the same key and sends it the moment the reply ends.
        if (reason === 'native_turn_in_progress') { if (answer) return busy(); if (!opts.held) view.hold(r, draft); return 'held'; }
        // 7.0.36 (X1): an answer named its ask and the session has moved past it, or answered it first elsewhere. Only
        // a turn-end answer names an ask, so only its caller reads this; nothing is sent again from here.
        if (reason === 'turn_end_ask_moved') {
          view.status(r, '');
          r.teRefusal = { revision: b.revision || null, askNow: b.askNow && typeof b.askNow === 'object' ? b.askNow : null };
          // Strict: answered is true, or the string 'unconfirmed' (X1 01:00); a truthy check would read both as answered.
          return b.answered === true ? 'answered' : b.answered === 'unconfirmed' ? 'unconfirmed' : 'moved';
        }
        if (reason === 'native_thread_changed' && b.revision) {
          // The box. Send it anyway always carries the revision of THIS refusal, the newest (A3).
          var changedBox = function (copy) { r.sendAnyway = b.revision; view.status(r, ''); r.refusal = { copy: copy, changed: true, fork: true }; view.verdict(r); };
          if (opts.held) { settleHeld(r, opts.held, 'refused', 'This session changed on your Mac while your message waited.'); return 'changed'; }
          // 7.0.29 ADD 3, the session reader only (opts.seen; Today's panel keeps its own path): never for a held or
          // queued message, a turn-end answer (seen is null), or a send that already carries a revision, which the one
          // automatic resend always does. So at most one resend, and a second refusal shows the box.
          if (opts.seen && !opts.acknowledgedRevision && state.reading === r) {
            return sxChangedLook(r, opts.seen).then(function (look) {
              if (look && !look.fresh.length && !look.newWait && state.reading === r) return continueSession(r, text, Object.assign({}, opts, { acknowledgedRevision: b.revision }));
              changedBox(!look ? 'This session changed on your Mac, and COS could not load what changed. Your message is not sent yet.'
                : look.fresh.length ? 'A new reply arrived while you were writing. Your message is not sent yet.'
                : 'The session is now waiting on a question. Your message is not sent yet.');
              if (look) sxShowFresh(look.fresh);
              return 'changed';
            });
          }
          changedBox(opts.seen === undefined ? (b.reasonCopy || 'This session changed on your Mac since you opened it.')
            : opts.seen === null ? 'This session changed on your Mac. Your answer is not sent yet.'
            : 'This session changed on your Mac again. Your message is not sent yet.');
          return 'changed';
        }
        // 7.0.38 (Miles 11/14 07:14): binding_detached too. Every attach per send (the queue drain, the lens, the Mac)
        // takes the target from an idle binding past 90 s (registry IDLE_LEASE_YIELD_MS), and the page kept sending on
        // the one it remembered (localStorage, 25 min, so a reload did not help). Once per send, like the others.
        if (/^(stale_epoch|binding_expired|binding_not_active|binding_unusable|unknown_binding|binding_detached)$/.test(reason)) {
          // Forgotten in localStorage too (rememberBinding), also after the one retry, so the next tap starts clean.
          rememberBinding(provider, id, null);
          if (!opts.reattached) return continueSession(r, text, Object.assign({}, opts, { reattached: true }));
          // Lead (P1 accepted, 11/14): the fresh binding was taken too. The server's "Attach again" names a control this page does not
          // have; say what to do here instead (matched by the reason code, never the server's sentence).
          if (reason === 'binding_detached') {
            if (opts.held) settleHeld(r, opts.held, 'refused', BINDING_LOST_HELD);   // returnToBox says where the words are
            else view.status(r, BINDING_LOST, 'error');
            return 'refused';
          }
        }
        var refusedCopy = b.reasonCopy || 'The session did not take that message.';
        if (opts.held) settleHeld(r, opts.held, 'refused', refusedCopy);
        else view.status(r, refusedCopy + ' It is still in the box.', 'error');
        return 'refused';
      });
    });
  }

  // ── BEGIN web-key handoff (6.99.31, Phase 3, review W2) ──
  // With the Mac's webKeySigner capability (only with COS_WEB_KEY_AUTHORITY on) and an enrolled phone key, the session
  // composer offers "Approve on this phone". That is a TOP-LEVEL navigation to the signer page on port 3144 carrying a
  // one-use handoff id in the fragment. The words stay on the Mac until the signer claims them; they are never in a URL.
  // Without the capability nothing here runs: no request, no button, the composer exactly as before.
  var WEB_KEY = { status: null, statusAt: 0, loading: null, generation: 0, views: [], refreshing: null, navigation: null };
  var WEB_KEY_COPY = {
    native_head_unavailable: 'Could not check the latest session on your Mac. Your draft is here. Try again.',
    no_phone_key: 'No phone has a key yet. Set one up on the approval page first.',
    attachments_not_signable: 'Files cannot be approved on the phone yet. Remove them, or use Send.',
    words_too_long: 'That message is too long to approve on the phone. Shorten it, or use Send.',
    handoff_cap_reached: 'Too many approvals are waiting. Finish one, or wait two minutes.',
    origin_unavailable: 'Your Mac does not know its Tailscale name yet, so the approval page cannot open.',
    web_key_authority_off: 'Phone approval is turned off on the Mac.'
  };
  function webKeyCapable() { var k = readerKit(); return !!(k && typeof k.webKeySigner === 'function' && k.webKeySigner() === 1); }
  function webKeyStatus() {
    var age = Date.now() - WEB_KEY.statusAt;
    if (WEB_KEY.status && age >= 0 && age < 30000) return Promise.resolve(WEB_KEY.status);
    if (!WEB_KEY.loading) {
      var generation = WEB_KEY.generation;
      WEB_KEY.loading = apiAnswer('/api/web-key/status', { timeoutMs: 15000 }).then(function (a) {
        if (generation !== WEB_KEY.generation) return null;
        WEB_KEY.loading = null;
        WEB_KEY.status = a.status === 200 && a.body && a.body.ok === true && Number.isSafeInteger(a.body.activeKeys) && a.body.activeKeys >= 0 ? { activeKeys: a.body.activeKeys } : null;
        WEB_KEY.statusAt = Date.now();
        return WEB_KEY.status;
      }, function () { if (generation === WEB_KEY.generation) { WEB_KEY.loading = null; WEB_KEY.status = null; } return null; });
    }
    return WEB_KEY.loading;
  }
  function webKeySetupUrl() {
    var host = location.hostname;
    // The passkey belongs to this Mac's full MagicDNS host, never an IP, local alias or public suffix.
    if (typeof host !== 'string' || host.length > 253 || !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net$/.test(host)) return null;
    return 'https://' + host + ':3144/';
  }
  function phoneApprovalView(r, opts) {
    opts = opts || {};
    var prefix = opts.prefix || 'session';
    return { prefix: prefix, form: $(prefix + '-form'), send: $(prefix + '-send'), input: $(prefix + '-input'),
      live: opts.live || function () { return state.reading === r; },
      status: opts.status || sessionStatus, files: opts.files || function () { return readerFilesState(readerFilesOn() ? readerBox(r) : null); } };
  }
  function phoneApprovalViewLive(view) {
    return view.live() && view.form && view.send && view.form === $(view.prefix + '-form') && view.send === $(view.prefix + '-send');
  }
  function clearPhoneOffer(r, view) {
    var form = view.form, offer = form.querySelector('[data-phone-offer]'), packets = form.querySelector('[data-phone-packets]');
    if (offer && offer.parentNode) offer.parentNode.removeChild(offer);
    if (packets && packets.parentNode) packets.parentNode.removeChild(packets);
    // 7.0.51: the verified composer and its request card go too, and the form is 7.0.50's again.
    var card = form.__paCard || $(view.prefix + '-phone-card'), busy = form.querySelector('[data-phone-busy]');
    if (card && card.parentNode) card.parentNode.removeChild(card);
    if (busy && busy.parentNode) busy.parentNode.removeChild(busy);
    if (form.classList && form.classList.contains('pa-on')) {
      form.classList.remove('pa-on');
      if (form.__paSendText != null) view.send.textContent = form.__paSendText;
      if (view.input && form.__paPlaceholder != null) { view.input.setAttribute('placeholder', form.__paPlaceholder); if (view.input.phLong === 'Add a note') view.input.phLong = form.__paPlaceholder; }
    }
    var reader = view.prefix === 'session' ? $('session-reader') : null;
    if (reader && reader.classList) reader.classList.remove('pa-beside');
    form.__paCard = null;
    phoneSendHome(view);
    if (view.prefix === 'session' && typeof sxDockApply === 'function') sxDockApply();   // the card is gone: Full comes back
    r.phonePackets = {}; r.phonePacketSha256 = '';
  }
  function refreshWebKeyOffers() {
    if (!webKeyCapable() || WEB_KEY.refreshing) return;
    WEB_KEY.status = null; WEB_KEY.statusAt = 0; WEB_KEY.loading = null; WEB_KEY.generation += 1;
    WEB_KEY.views = WEB_KEY.views.filter(function (entry) { return phoneApprovalViewLive(entry.view); });
    if (!WEB_KEY.views.length) return;
    var views = WEB_KEY.views.slice();
    views.forEach(function (entry) { clearPhoneOffer(entry.r, entry.view); });
    var fresh = webKeyStatus(); WEB_KEY.refreshing = fresh;
    fresh.then(function () { if (WEB_KEY.refreshing === fresh) WEB_KEY.refreshing = null; });
    views.forEach(function (entry) { paintWebKeyOffer(entry.r, entry.opts); });
  }
  // Safari can restore this exact DOM after enrollment or revocation on the separate signer origin.
  // Refetch once per persisted return; closed/replaced readers are pruned and no timer is installed.
  // (Guarded: it runs at load, and a host without window events, the web-control vm harnesses, must still load.)
  if (window.addEventListener) window.addEventListener('pageshow', function (e) {
    if (!e || !e.persisted) return;
    var nav = WEB_KEY.navigation; WEB_KEY.navigation = null;
    if (nav && nav.token.completed) phoneTripDrop();   // this page handles its own trip; a fresh-load record is not needed
    if (nav && nav.token.completed && nav.r.phoneNavigation === nav.token) {
      if (nav.r.sending === nav.token) nav.r.sending = false;
      nav.r.phoneNavigation = null;
    }
    refreshWebKeyOffers();
    if (nav && nav.token.completed && nav.trip) { phoneCrumb('bfcache', nav); phoneLanded(nav.r, nav.trip); }
  });
  // 7.0.51 item 6 (W1, lead 06:5x): a Home Screen app may open the approval page OUTSIDE itself, so this page never
  // leaves and no pageshow ever releases the send. One bounded check: if no pagehide came within PHONE_STAY_MS of the
  // navigation, release this trip's own busy state (never a newer owner), send one numbers-only row, and read the
  // turn when the page is next visible. A page that did leave (pagehide, then BFCache or a fresh load) is not touched.
  var PHONE_STAY_MS = 4000;
  function phoneCrumb(kind, nav) {
    if (typeof layoutCrumb !== 'function') return;
    var standalone = false;
    try { standalone = (typeof navigator === 'object' && !!navigator && navigator.standalone === true) || !!(window.matchMedia && window.matchMedia('(display-mode: standalone)').matches); } catch (_e) { standalone = false; }
    layoutCrumb('phone-trip', { case: kind, standalone: standalone, ms: Math.max(0, Date.now() - nav.at), vis: document.visibilityState === 'visible' ? 'v' : 'h' });
  }
  function phoneTripWatch(nav) {
    var left = false;
    var onHide = function () { left = true; };
    if (window.addEventListener) window.addEventListener('pagehide', onHide);
    setTimeout(function () {
      if (window.removeEventListener) window.removeEventListener('pagehide', onHide);
      if (left || WEB_KEY.navigation !== nav) return;
      WEB_KEY.navigation = null;
      // The record is NOT dropped here (lead 08:3x): a Home Screen app may be reloaded or evicted before he returns.
      if (nav.r.phoneNavigation === nav.token) { if (nav.r.sending === nav.token) nav.r.sending = false; nav.r.phoneNavigation = null; }
      phoneCrumb('stayed', nav);
      var back = function () {
        if (document.visibilityState !== 'visible') return;
        document.removeEventListener('visibilitychange', back);
        phoneLanded(nav.r, nav.trip);
      };
      if (document.addEventListener) document.addEventListener('visibilitychange', back);
    }, PHONE_STAY_MS);
  }
  // 7.0.51 (W1, lead 06:5x): back from the approval page, ask the Mac whether that turn landed, by its key.
  // Landed: its words leave the box (only those words, as a plain Send does). Anything else: the words stay, and
  // sending again is safe because the phone and Send share one turn key (draftFor), so the Mac takes it once.
  // The words follow what the turn ledger KNOWS (lead 08:4x). It stores only completed, ambiguous and a post-202
  // refused. A 404 also covers a turn admitted and still running, so it never reads as "did not take". Only a
  // recorded refusal does, and those words get a FRESH key: a resend under the refused key would only replay the
  // refusal. Ambiguous keeps its key (a resend replays, never posts twice). Any other answer: "could not check".
  var PHONE_LANDED = {
    landed: 'Sent from your phone.',
    unknown: 'The Mac has no record of that message yet. Your words are still here; sending again will not post twice.',
    pending: 'Your message from the phone is still on its way. Your words are still here; sending again will not post twice.',
    refused: 'The Mac did not take the message from your phone. Your words are still here to send again.',
    ambiguous: 'COS cannot tell whether your message from the phone reached the session. Your words are still here; look at the session before sending them again.',
    unread: 'COS could not check whether your phone sent it. Your words are still here; sending again will not post twice.'
  };
  function phoneLanded(r, trip) {
    var say = trip.view.status;
    var queuedTrip = trip.bindingId === null;
    var path = queuedTrip ? sessionPath(r.provider, r.id, '/queued-turns') : '/api/agent-sessions/bindings/' + encodeURIComponent(trip.bindingId) + '/turns/' + encodeURIComponent(trip.key);
    return apiAnswer(path, { timeoutMs: 15000 }).then(function (a) {
      var out = a.body && a.body.outcome;
      if (queuedTrip && a.status === 200) {
        var row = (a.body.turns || []).find(function (t) { return t.requirePasskey && t.clientTurnId === trip.key && t.prompt === trip.text; });
        if (!row) { say(PHONE_LANDED.unknown); return 'unknown'; }
        if (row.deliveryState === 'unknown') out = 'ambiguous';
        else if (row.status === 'delivered') out = 'completed';
        else if (row.status === 'waiting' || row.status === 'delivering') { out = 'queued'; rememberParked(r, trip.key); }
        else if (row.status === 'cancelled' || row.status === 'expired' || row.status === 'refused') out = 'refused';
        else out = 'pending';
      }
      if (a.status === 200 && (out === 'queued' || out === 'completed')) {
        if (trip.view.prefix === 'session') clearBoxOf(trip.text, r);
        else {
          var box = trip.view.input;
          if (box && box.value.trim() === trip.text) box.value = '';
          if (r.draft && r.draft.text === trip.text) r.draft = null;
        }
        phoneTripDrop();
        say(out === 'queued' ? 'Queued for this session.' : PHONE_LANDED.landed); return 'landed';
      }
      if (a.status === 404) { say(PHONE_LANDED.unknown); return 'unknown'; }
      if (a.status === 200 && out === 'pending') { say(PHONE_LANDED.pending); return 'pending'; }
      if (a.status === 200 && out === 'refused') {
        if (r.draft && r.draft.key === trip.key) r.draft = null;   // the next Send keys these words afresh (draftFor)
        say(row && row.reason === 'passkey_required' ? 'Your approval ended before delivery. Confirm with your phone again to send this message.' : PHONE_LANDED.refused, 'error'); return 'refused';
      }
      if (a.status === 200 && out === 'ambiguous') { say(PHONE_LANDED.ambiguous, 'error'); return 'ambiguous'; }
      say(PHONE_LANDED.unread, 'error'); return 'unread';
    }, function () { say(PHONE_LANDED.unread, 'error'); return 'unread'; });
  }
  function paintWebKeyOffer(r, opts) {
    var view = phoneApprovalView(r, opts);
    if (!phoneApprovalViewLive(view)) return;
    // Before the capability check: his words come back even if phone approval was turned off while he was away.
    phoneTripRestore(r, opts);
    if (!webKeyCapable()) return;
    // 7.0.51 (W1, lead 06:5x): the host is decided before anything is asked or painted. The approval page and its
    // passkey live only on the Mac's full ts.net name (webKeySetupUrl); anywhere else (a LAN address, 3141, a local
    // name) there is no phone action at all, and Send is the composer exactly as before.
    if (!webKeySetupUrl()) return;
    WEB_KEY.views = WEB_KEY.views.filter(function (entry) { return phoneApprovalViewLive(entry.view) && entry.view.form !== view.form; });
    WEB_KEY.views.push({ r: r, opts: opts, view: view });
    var generation = WEB_KEY.generation;
    webKeyStatus().then(function (st) {
      if (generation !== WEB_KEY.generation || !phoneApprovalViewLive(view)) return;
      if (!st) { clearPhoneOffer(r, view); return; }
      var offer = view.form.querySelector('[data-phone-offer]');
      if (offer && !!view.form.querySelector('[data-phone-setup]') === (st.activeKeys === 0)) return;
      if (offer || st.activeKeys === 0) clearPhoneOffer(r, view);
      if (st.activeKeys === 0) {
        var setupUrl = webKeySetupUrl(); if (!setupUrl) return;
        var setup = document.createElement('a');
        setup.className = 'btn small'; setup.setAttribute('data-phone-offer', '1');
        setup.setAttribute('data-phone-setup', '1'); setup.setAttribute('href', setupUrl); setup.setAttribute('target', '_top');
        setup.textContent = 'Set up phone approvals';
        view.send.parentNode.insertBefore(setup, view.send);
        return;
      }
      var go = phoneComposerOn(r, view, opts);
      phoneBusyApply(r, view);
      // 7.0.53 (X1's must-fix 01:0x): the COS thread's box sends a message only. It never reads, shows or carries an
      // install or publish request: approving anything stays in Sessions, where the request card is.
      if (opts && opts.from === 'thread') return;
      return apiAnswer('/api/web-key/packets?provider=' + encodeURIComponent(r.provider) + '&sessionId=' + encodeURIComponent(r.id)).then(function (a) {
        if (generation !== WEB_KEY.generation || !phoneApprovalViewLive(view) || view.form.querySelector('[data-phone-offer]') !== go) return;
        var rows = a.status === 200 && a.body && a.body.ok === true && Array.isArray(a.body.packets) ? a.body.packets : [];
        rows = rows.filter(function (row) { var p = row && row.packet; return p && p.provider === r.provider && p.sessionId === r.id &&
          (p.action === 'install' || p.action === 'publish') && Number.isSafeInteger(p.exp) && p.exp >= Date.now() && /^[0-9a-f]{64}$/.test(row.packetSha256 || ''); });
        r.phonePackets = {}; rows.forEach(function (row) { r.phonePackets[row.packetSha256] = row.packet; });
        if (!rows.length) return;
        // The newest request is the one shown, in full, and the one Approve carries. It is still only a request: the
        // approval page shows it exactly and nothing is approved until the phone's passkey confirms it there.
        rows.sort(function (x, y) { return (Number(y.packet.createdAt) || 0) - (Number(x.packet.createdAt) || 0); });
        // Lead 08:0x: the request Approve carries is the one shown, chosen when it is first shown in this opening of the
        // session (r lives for one opening). A newer arrival only adds to the count; the carried one changes on his own
        // reopen or reload, or when it expires (it is then gone from these rows).
        var carried = r.phoneCarried && r.phonePackets[r.phoneCarried] ? r.phoneCarried : rows[0].packetSha256;
        r.phoneCarried = carried; r.phonePacketSha256 = carried;
        var newest = rows[0].packetSha256 === carried;
        var card = phoneRequestCard(view, r.phonePackets[carried], rows.length, newest, phoneEngine(r));
        view.form.__paCard = card; phoneCardPlace(view, card); phoneFitTitle(card);
        phoneGoLabel(go, true);
        if (view.input) { view.input.setAttribute('placeholder', 'Add a note'); if (view.prefix === 'session') { view.input.phLong = 'Add a note'; view.input.phShort = ''; } }
        phoneBusyApply(r, view);
      }, function () { /* No request is shown, and none is carried, when this read fails. */ });
    });
  }
  // 7.0.51 item 4 (W1, lead 06:5x): the trip, kept per tab (sessionStorage: gone with the tab, never shared with
  // another tab) so a FRESH load back from the approval page still has it. One record: the session, the turn key,
  // the binding and the words. Restored only into that same session (paintWebKeyOffer), never another; dropped
  // once used, when the BFCache return or the stayed bound handles the trip itself, or past PHONE_TRIP_MAX_MS.
  var PHONE_TRIP_STORE = 'cos.phoneTrip', PHONE_TRIP_MAX_MS = 30 * 60000;
  function phoneTripSave(t) { try { sessionStorage.setItem(PHONE_TRIP_STORE, JSON.stringify(t)); } catch (_e) { /* no storage: the BFCache return still works */ } }
  function phoneTripDrop() { try { sessionStorage.removeItem(PHONE_TRIP_STORE); } catch (_e) { /* nothing kept */ } }
  function phoneTripThread(opts) {
    var t = opts && opts.from === 'thread' && typeof opts.thread === 'function' ? opts.thread() : null;
    if (!t || !/^[A-Za-z0-9_.:-]{1,160}$/.test(String(t.item || ''))) return {};
    return { from: 'thread', item: String(t.item), top: typeof t.top === 'number' && isFinite(t.top) ? Math.round(t.top) : null };
  }
  function phoneTripRead() {
    var raw = null, t = null;
    try { raw = sessionStorage.getItem(PHONE_TRIP_STORE); } catch (_e) { return null; }
    if (raw == null) return null;
    try { t = JSON.parse(raw); } catch (_e) { t = null; }
    var age = t && typeof t.at === 'number' ? Date.now() - t.at : -1;
    if (!t || t.v !== 1 || typeof t.provider !== 'string' || typeof t.id !== 'string' || typeof t.key !== 'string' || (t.bindingId !== null && typeof t.bindingId !== 'string')
      || typeof t.text !== 'string' || !t.text || !(age >= 0 && age <= PHONE_TRIP_MAX_MS)
      // 7.0.53: a thread record names its row's item; anything else under `from` is not a record this page wrote.
      || (t.from !== undefined && (t.from !== 'thread' || typeof t.item !== 'string' || !/^[A-Za-z0-9_.:-]{1,160}$/.test(t.item) || !(t.top === null || (typeof t.top === 'number' && isFinite(t.top)))))) { phoneTripDrop(); return null; }
    return t;
  }
  // A legacy return uses this tab’s trip. A targeted return can open the same session even
  // in a new iOS browsing context; only an exact trip match may restore any composer state.
  var phoneReturnHash = typeof location === 'object' && location ? location.hash : '';
  var phoneTarget = /^#\/phone-return\/(claude|codex|cursor)\/([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12})\/([a-f0-9]{24})$/.exec(phoneReturnHash);
  var PHONE_RETURN_LOAD = phoneReturnHash === '#/phone-return' || !!phoneTarget;
  function matchingPhoneTrip() {
    var trip = phoneTripRead();
    if (phoneTarget && (!trip || trip.provider !== phoneTarget[1] || trip.id !== phoneTarget[2] || trip.returnTag !== phoneTarget[3])) return null;
    return trip;
  }
  if (PHONE_RETURN_LOAD) {
    var phoneBack = matchingPhoneTrip();
    var destination = phoneBack || (phoneTarget && { provider: phoneTarget[1], id: phoneTarget[2] });
    var routeBack = destination ? (destination.from === 'thread' ? '#/messages/cos' : '#/' + ['sessions', destination.provider, destination.id].map(encodeURIComponent).join('/')) : '#/today';
    try { history.replaceState(history.state, '', location.pathname + location.search + routeBack); } catch (_e) { /* location retained */ }
  }
  function phoneTripRestore(r, opts) {
    if (!PHONE_RETURN_LOAD) return;
    var t = matchingPhoneTrip();
    if (!t || t.provider !== r.provider || t.id !== r.id) return;
    // A record from the thread goes back into the thread's box only, and the reader's into the reader's (7.0.53).
    if ((t.from === 'thread') !== !!(opts && opts.from === 'thread')) return;
    PHONE_RETURN_LOAD = false;
    phoneTripDrop();
    var view = phoneApprovalView(r, opts);
    if (!view.input) return;
    if (!view.input.value.trim()) view.input.value = t.text;
    if (!r.draft || r.draft.text !== t.text) r.draft = { text: t.text, key: t.key, ids: [] };
    phoneCrumb('fresh', t);
    phoneLanded(r, { key: t.key, bindingId: t.bindingId, text: t.text, view: view });
  }
  // ── 7.0.51 composer (W1; Miles's go 07:08 on F1's pictures; the lead's choices 07:09) ──
  // With an enrolled phone key, on the Mac's ts.net name: ONE primary action beside the words, confirmed with the
  // phone's passkey ("Send" with the key mark; with a request waiting "Approve", "Approve and send" from 600 px), and
  // the form's own Send becomes the quiet "Send as message only" (the unsigned send: 7.0.50's own path, unchanged).
  // Enter takes the primary. No key, approvals off or another host: nothing here runs and the composer is 7.0.50's.
  var PHONE_KEY_SVG = '<svg class="pa-key" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><circle cx="5" cy="8" r="3.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M8.2 8h6.3M12.5 8v2.6M14.5 8v1.8" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>';
  // The approval page's own fixed line per channel: a copy of web-signer/signer-proof.js CHANNEL_EFFECT, never built
  // from packet text (web-key-handoff-web.test.ts pins the two copies equal).
  var PHONE_CHANNEL_EFFECT = { 'mac-local': 'Installs on this Mac. No git push.', 'npm-next': 'Publishes to npm under the next tag, from the tested package. No git push.', 'npm-latest': 'Publishes to npm under the latest tag, from the tested package. No git push.', 'control-appcast': 'Pushes ukaoma/cos-starter main (control/appcast.json): the COS Control update feed on gotcos.com.', 'hub-alias': 'Pushes ukaoma/evenhub-g2-cos main: moves the Even Hub alias to this package.', 'gotcos-site': 'Pushes ukaoma/cos-starter main: republishes www.gotcos.com.', 'control-downloads': 'Creates a GitHub Release on ukaoma/cos-starter (a tag, no branch push) with the ZIP and its SHA-256 file.', 'release-docs': 'Pushes ukaoma/cos-starter main (docs/): republishes the public COS docs.' };
  var PHONE_BESIDE_MIN = 560;
  function phoneChannelEffect(c) { return typeof c === 'string' && Object.prototype.hasOwnProperty.call(PHONE_CHANNEL_EFFECT, c) ? PHONE_CHANNEL_EFFECT[c] : ''; }
  function phoneStandardWords(p) { return 'Approve ' + p.action + ' ' + p.artifact + ' ' + p.version + ' on ' + p.channel + '.'; }
  function phoneEngine(r) { return r.provider === 'codex' ? 'Codex' : r.provider === 'cursor' ? 'Cursor' : 'Claude'; }
  // Freeform words can wait in the server queue. A request card or revision acknowledgment belongs to the current session state.
  function sessionDeliveryBusy(r) { return !!(r && ((r.live && r.live.working) || (r.gate && r.gate.busy))); }
  function phoneBusyWhy(r, view) {
    var req = !!view.form.__paCard, what = req ? 'Approve' : 'Send with passkey';
    var localWait = r.held && r.held.some(function (h) { return h && !h.cancelled; });
    var busy = sessionDeliveryBusy(r);
    if (localWait) return { copy: 'A message is waiting to go after this reply. ' + what + ' opens once it has gone.', queue: busy };
    if (busy) {
      if (req || r.sendAnyway) return { copy: phoneEngine(r) + ' is working. ' + what + ' opens when it stops, so your passkey is not spent on a refusal.', queue: true };
      if (view.files && view.files() !== 'none') return { copy: WEB_KEY_COPY.attachments_not_signable, queue: true };
      return { copy: typeof sxWorkNote === 'function' ? sxWorkNote(r, true) : phoneEngine(r) + ' is working. You can queue with your passkey.', queue: true, signQueue: true };
    }
    return null;
  }
  function phoneBusyApply(r, view) {
    var go = view.form.querySelector('[data-phone-offer]'); if (!go || !go.classList || !go.classList.contains('pa-go')) return;
    var why = phoneBusyWhy(r, view), note = view.form.querySelector('[data-phone-busy]');
    go.disabled = !!why && !why.signQueue;
    phoneGoLabel(go, !!view.form.__paCard, why && why.signQueue);
    if (why) {
      if (!note) {
        note = document.createElement('p'); note.className = 'pa-note'; note.id = view.prefix + '-phone-busy';
        note.setAttribute('data-phone-busy', '1'); note.setAttribute('role', 'status');
        view.form.insertBefore(note, view.form.firstChild);
      }
      note.textContent = why.copy; go.setAttribute('aria-describedby', note.id);
    } else {
      if (note && note.parentNode) note.parentNode.removeChild(note);
      go.removeAttribute('aria-describedby');
    }
    if (view.form.__paCard) view.send.textContent = why && why.queue ? 'Queue as message only' : 'Send as message only';
    else view.send.textContent = why && why.queue ? 'Queue message' : 'Send';
    phoneArrange(view);
    if (view.prefix === 'session' && typeof paintSessionFileAction === 'function') paintSessionFileAction(r);
    if (view.prefix === 'session' && typeof sxDockApply === 'function') sxDockApply();   // Approve enabled or not decides the hold
    // The reader's park note gives way to this one (renderVerdict reads sxPaOn), drawn again now the composer is on.
    if (view.prefix === 'session' && state.reading === r && typeof renderVerdict === 'function') renderVerdict(r);
  }
  // 7.0.56 (Miles 18:3x "Yes, same everywhere"): the plain send is the filled primary, where the passkey send was (beside
  // the words), and the passkey send is the secondary, where the plain send was. A request card (permission or plan)
  // keeps today's order and weight: a plain message does not answer it, so Approve and send stays the primary there.
  // The Answer box has no beside-the-words place: its two stay in its actions row, the plain one first.
  function phoneArrange(view) {
    var form = view.form, go = form.querySelector('[data-phone-offer]'), send = view.send, input = view.input;
    if (!go || !go.classList || !go.classList.contains('pa-go') || !send) return;
    var req = !!form.__paCard;
    if (form.classList) form.classList.toggle('pa-req', req);
    if (!form.__paSendHome) form.__paSendHome = { parent: send.parentNode, next: send.nextSibling };
    var home = form.__paSendHome;
    if (view.prefix === 'rr') {
      if (req) { if (input && input.parentNode === form && input.nextSibling !== go) form.insertBefore(go, input.nextSibling); }
      else if (send.parentNode && send.nextSibling !== go) send.parentNode.insertBefore(go, send.nextSibling);
      return;
    }
    if (req) {
      if (send.parentNode !== home.parent) home.parent.insertBefore(send, home.next && home.next.parentNode === home.parent ? home.next : null);
      if (input && input.parentNode === form && input.nextSibling !== go) form.insertBefore(go, input.nextSibling);
    } else {
      if (input && input.parentNode === form && input.nextSibling !== send) form.insertBefore(send, input.nextSibling);
      if (go.parentNode !== home.parent) home.parent.insertBefore(go, home.next && home.next.parentNode === home.parent ? home.next : null);
    }
  }
  /** The plain send back in its own place (clearPhoneOffer: the form is 7.0.50's again). */
  function phoneSendHome(view) {
    var form = view.form, home = form.__paSendHome, send = view.send;
    if (home && send && send.parentNode !== home.parent) home.parent.insertBefore(send, home.next && home.next.parentNode === home.parent ? home.next : null);
    form.__paSendHome = null; if (form.classList) form.classList.remove('pa-req');
  }
  /** Called when a session's working flag changes (sxSettle): repaint its phone action wherever it is shown. */
  function phoneBusyPaint(r) {
    WEB_KEY.views.forEach(function (e) { if (e.r === r && phoneApprovalViewLive(e.view) && e.view.form.classList && e.view.form.classList.contains('pa-on')) phoneBusyApply(r, e.view); });
  }
  function phoneGoLabel(go, withReq, queued) {
    var label = queued ? 'Queue with passkey' : 'Send with passkey';
    var description = withReq ? 'Approve the request and send, confirmed with this phone' : label + ', confirmed with this phone';
    // A poll can land between touch-down and click. Keep the tapped label node alive.
    if (go.getAttribute('aria-label') === description) return;
    go.innerHTML = PHONE_KEY_SVG + (withReq ? '<span class="pa-short">Approve</span><span class="pa-long">Approve and send</span>' : '<span>' + label + '</span>');
    go.setAttribute('aria-label', description);
  }
  function phoneComposerOn(r, view, opts) {
    var form = view.form;
    if (form.__paSendText == null) { form.__paSendText = view.send.textContent; form.__paPlaceholder = view.input ? view.input.getAttribute('placeholder') : null; }
    form.classList.add('pa-on');
    var go = document.createElement('button');
    go.type = 'button'; go.className = 'pa-go'; go.setAttribute('data-phone-offer', '1');
    // Each composer's own delegate routes the tap: Today's sheet (data-ta), the COS thread's Answer box (data-cos, 7.0.53),
    // else the reader (data-action).
    var goAttr = { ta: ['data-ta', 'approve-phone'], rr: ['data-cos', 'rr-phone'] }[view.prefix] || ['data-action', 'approve-on-phone'];
    go.setAttribute(goAttr[0], goAttr[1]);
    phoneGoLabel(go, false);
    if (view.input && view.input.parentNode === form) form.insertBefore(go, view.input.nextSibling); else form.appendChild(go);
    form.__paEntry = { r: r, opts: opts };   // the quiet label and the reason come from phoneBusyApply, called right after
    if (!form.__paSubmit) {
      // 7.0.56: Enter (requestSubmit with no submitter) takes the plain send, the form's own submit (Miles 18:3x). Only
      // with a request card up does it still take the primary, Approve and send, as today (the lead 18:5x).
      form.__paSubmit = function (e) {
        if (!form.classList.contains('pa-on') || !form.__paCard) return;
        // Enter approves only what he can see (the lead 08:3x, X1 08:3x; the 7.0.56 known issue): the card AND its Approve
        // must both be drawn. Docked with the soft keyboard up the dock hides them; a submit is then the plain send, a
        // message and not an answer. (Zero client rects: display none on it or an ancestor, or not in the page.)
        // An element with no getClientRects counts as drawn, failing toward today's behaviour; every browser COS supports has it.
        var drawn = function (el) { return !!el && (!el.getClientRects || el.getClientRects().length > 0); };
        if (!drawn(form.__paCard) || !drawn(form.querySelector('[data-phone-offer]'))) return;
        if (e.submitter && e.submitter.id === view.prefix + '-send') return;
        e.preventDefault(); if (e.stopImmediatePropagation) e.stopImmediatePropagation();
        var cur = form.__paEntry; if (cur) approveOnPhone(Object.assign({}, cur.opts || {}, { r: cur.r }));
      };
      form.addEventListener('submit', form.__paSubmit);
    }
    return go;
  }
  /** The reader box's placeholder while a request card is up ("Add a note"), else '' (the reader's own words). */
  function phoneBoxPlaceholder() {
    var f = $('session-form');
    return f && f.__paCard && f.classList && f.classList.contains('pa-on') ? 'Add a note' : '';
  }
  function phoneSpan(cls, text) { var e = document.createElement('span'); e.className = cls; e.textContent = text; return e; }
  // F1's final numbers (07:3x, Miles 07:14 "Build it"): one card, three forms chosen by CSS (cos-chat.css):
  //   phone:  the title on one line; the channel line; "mac-local, expires 7:12 AM" (no "asked by").
  //   docked (600 px up, the reader under 560): the title with "expires 7:12 AM" at the right; "channel line · mac-local".
  //   beside (the reader 560 px up): the title may wrap; the channel line; "mac-local · asked by this Claude session · expires 7:12 AM".
  function phoneRequestCard(view, p, count, newest, engine) {
    var card = document.createElement('section'), l1 = document.createElement('div'), title = document.createElement('h3'), does = document.createElement('p'), facts = document.createElement('p');
    card.className = 'pa-card'; card.id = view.prefix + '-phone-card'; card.setAttribute('data-phone-card', '1');
    card.setAttribute('aria-label', 'Release request waiting for your approval');
    var when = '';
    try { when = new Date(p.exp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); } catch (_e) { when = ''; }
    l1.className = 'pa-l1'; title.className = 'pa-title';
    title.appendChild(phoneSpan('pa-act', p.action.charAt(0).toUpperCase() + p.action.slice(1)));
    title.appendChild(phoneSpan('pa-mono pa-art', p.artifact));
    title.appendChild(phoneSpan('pa-mono pa-ver', p.version));
    l1.appendChild(title);
    if (when) l1.appendChild(phoneSpan('pa-exp-r', 'expires ' + when));
    does.className = 'pa-does';
    does.appendChild(phoneSpan('pa-does-t', phoneChannelEffect(p.channel) || 'Channel ' + p.channel + '.'));
    does.appendChild(phoneSpan('pa-ch-in', ' · ' + p.channel));
    facts.className = 'pa-facts';
    facts.appendChild(phoneSpan('pa-ch', p.channel));
    if (when) facts.appendChild(phoneSpan('pa-phone', ', expires ' + when));
    facts.appendChild(phoneSpan('pa-wide', ' · asked by this ' + engine + ' session' + (when ? ' · expires ' + when : '')));
    card.appendChild(l1); card.appendChild(does); card.appendChild(facts);
    if (count > 1) {
      var m = document.createElement('p'); m.className = 'pa-more';
      m.textContent = newest ? '1 of ' + count + ' requests, newest shown.' : '1 of ' + count + ' requests. A newer one arrived; reopen this session to see it.';
      card.appendChild(m);
    }
    return card;
  }
  // The phone title stays on ONE line: the mono steps down 0.5 px at a time from 12.5 to 10.5, then only the artifact
  // takes an ellipsis (CSS), never the version. A layout read, at paint and when the reader's width changes.
  function phoneFitTitle(card) {
    var t = card && card.querySelector ? card.querySelector('.pa-title') : null;
    if (!t || !t.style || typeof t.scrollWidth !== 'number') return;
    t.style.removeProperty('--pa-mono');
    for (var fs = 12.5; fs >= 10.5 && t.scrollWidth > t.clientWidth + 0.5; fs -= 0.5) t.style.setProperty('--pa-mono', fs + 'px');
  }
  // Phones and narrow readers: above the words, in the dock, always in view. A reader at least PHONE_BESIDE_MIN wide
  // (desktop, the open Duo with the list hidden): beside the conversation, and the words keep the full width.
  // The page never hides the list by itself.
  function phoneCardPlace(view, card) {
    if (view.prefix !== 'session') { if (view.form.parentNode && card.parentNode !== view.form.parentNode) view.form.parentNode.insertBefore(card, view.form); return; }
    var reader = $('session-reader'), body = $('session-body'), chat = view.form.parentNode;
    var wide = !!(reader && body && reader.clientWidth >= PHONE_BESIDE_MIN);
    if (reader && reader.classList) reader.classList.toggle('pa-beside', wide);
    if (wide) { if (card.parentNode !== body) body.insertBefore(card, body.firstChild); }
    else if (chat && card.parentNode !== chat) chat.insertBefore(card, chat.firstChild);
    if (reader && !reader.__paRo && typeof ResizeObserver === 'function') {
      // Fold, unfold, Hide list: the reader's own width decides again. No timer; the observer lives with the reader.
      reader.__paRo = new ResizeObserver(function () {
        var c = $('session-phone-card'), f = $('session-form');
        if (c && f && f.classList.contains('pa-on')) { phoneCardPlace({ prefix: 'session', form: f }, c); phoneFitTitle(c); }
      });
      reader.__paRo.observe(reader);
    }
  }
  // Only the signer on this same host, port 3144, path /, with nothing but the handoff id in the fragment.
  function webKeySignerUrlOk(u) {
    try {
      var x = new URL(u);
      return x.protocol === 'https:' && x.hostname === location.hostname && x.port === '3144' && x.pathname === '/' && !x.search && /^#h=[A-Za-z0-9_-]{16,64}$/.test(x.hash);
    } catch (_e) { return false; }
  }
  function approveOnPhone(opts) {
    opts = opts || {};
    var r = opts.r || state.reading; if (!r) return Promise.resolve('busy');
    var view = phoneApprovalView(r, opts), say = view.status;
    if (r.sending) { if (view.live()) say('A send is already on its way. Wait for it to land, then try again.'); return Promise.resolve('busy'); }
    // 7.0.51: no attach and no server handoff off the Mac's ts.net name (the button is not painted there either).
    if (!webKeySetupUrl()) { say('Approval on the phone works only when Control is open at your Mac’s Tailscale name. Send still works here.', 'error'); return Promise.resolve('host'); }
    if (!view.live()) return Promise.resolve('stale');
    var input = view.input, text = input ? input.value.trim() : '';
    // 7.0.53 (X1): never a request from the thread, even if one was loaded for this session elsewhere.
    var provider = r.provider, id = r.id, packetSha = opts.from === 'thread' ? '' : r.phonePacketSha256 || '';
    var packet = packetSha && r.phonePackets && r.phonePackets[packetSha];
    if (packetSha && (!packet || packet.exp < Date.now() || packet.provider !== provider || packet.sessionId !== id)) { say('That release request expired or changed. Reopen this session to load its current request.', 'error'); return Promise.resolve('packet'); }
    // 7.0.51 (lead 07:09, choice 2): with a request, an empty box sends the standard words, which the approval page
    // shows exactly before he signs; anything he types is his own note instead.
    if (!text && packet) text = phoneStandardWords(packet);
    if (!text) { say('Write a message first.', 'error'); return Promise.resolve('empty'); }
    if (view.files() !== 'none') { say(WEB_KEY_COPY.attachments_not_signable, 'error'); return Promise.resolve('files'); }
    // 7.0.51 item 3: decided before he leaves; nothing is attached, opened or spent.
    var why = view.form ? phoneBusyWhy(r, view) : null;
    var queueWithPhone = why && why.signQueue && !packetSha;
    if (why && !queueWithPhone) { say(why.copy, 'error'); if (view.form.querySelector) phoneBusyApply(r, view); return Promise.resolve('waits'); }
    // The caution (another app holds this session and looks idle) is ASKED first, exactly as Send asks it; its own
    // Send anyway then continues here (cautionVia), and Cancel sends nothing.
    if (r.verdict && r.verdict.caution && !r.cautionAck) {
      if (typeof opts.askCaution === 'function') opts.askCaution();
      else { r.cautionAsk = true; r.cautionVia = 'phone'; if (typeof renderVerdict === 'function') renderVerdict(r); }
      return Promise.resolve('caution');
    }
    // 7.0.53 (X1's must-fix): a caller may ask the Mac something fresh before the trip (the COS thread's box asks whether
    // the session now waits on an approval); its no stops here, nothing attached or opened, and it says why itself.
    if (typeof opts.precheck === 'function' && !opts.prechecked) {
      return Promise.resolve(opts.precheck()).then(function (ok) { return ok ? approveOnPhone(Object.assign({}, opts, { r: r, prechecked: true })) : 'checked'; }, function () { return 'checked'; });
    }
    // 7.0.51 (W1): the SAME draft and turn key a plain Send of these words uses (no files: the phone path refuses
    // them above). A phone-only key let a verified message and a Send of the same words both land.
    var draft = draftFor(text, r, []);
    var bound = bindingFor(provider, id);
    // Other senders assign boolean true. This unique truthy owner lets late callbacks and a BFCache return
    // release only this phone operation, never a newer ordinary send or another phone operation.
    var operation = { completed: false };
    r.phoneNavigation = operation; r.sending = operation;
    var ownsSending = function () { return r.sending === operation && r.phoneNavigation === operation; };
    var releaseSending = function () { if (ownsSending()) { r.sending = false; r.phoneNavigation = null; } };
    say('Opening the approval page.');
    var attach = queueWithPhone ? Promise.resolve(null) : bound ? Promise.resolve(bound) : apiAnswer(sessionPath(provider, id, '/attach'), { method: 'POST', body: { cosSessionId: cosSessionId() }, timeoutMs: 20000 }).then(function (a) {
      if (a.status >= 200 && a.status < 300 && a.body.attached === true && a.body.bindingId && typeof a.body.epoch === 'number') {
        var b = { bindingId: a.body.bindingId, epoch: a.body.epoch, at: Date.now() };
        rememberBinding(provider, id, b);
        return b;
      }
      return null;
    });
    return attach.then(function (b) {
      if (!ownsSending() || !phoneApprovalViewLive(view)) return 'stale';
      if (!b && !queueWithPhone) { say('COS cannot write to this session right now.', 'error'); return 'refused'; }
      var request = queueWithPhone
        ? { delivery: 'queue', provider: provider, sessionId: id, cosSessionId: cosSessionId(), clientTurnId: draft.key, prompt: draft.text }
        : { bindingId: b.bindingId, epoch: b.epoch, targetKey: targetKey(provider, id), clientTurnId: draft.key, prompt: draft.text };
      if (view.prefix === 'session' && !queueWithPhone && !packetSha) request.checkRevision = true;
      if (opts.review && (opts.review.key !== draft.key || !b || opts.review.bindingId !== b.bindingId || !request.checkRevision)) {
        say('The draft or destination changed. Review the message and tap Send with passkey again.');
        return 'changed';
      }
      if (packetSha) request.packetSha256 = packetSha;
      // A changed session's box is up: approving now is his Send anyway, so its revision goes with it (lead 07:3x).
      if (r.sendAnyway) request.acknowledgedRevision = r.sendAnyway;
      if (opts.review) request.acknowledgedRevision = opts.review.revision;
      return apiAnswer('/api/web-key/handoff', { method: 'POST', timeoutMs: 15000, body: request }).then(function (h) {
        if (!ownsSending() || !phoneApprovalViewLive(view)) return 'stale';
        var body = h.body || {};
        if (h.status === 201 && body.ok === true && webKeySignerUrlOk(body.signerUrl)) {
          say('Opening the approval page.');
          location.assign(body.signerUrl);
          // After the call: a navigation that throws keeps no record. Script runs on after assign, so this lands first.
          // 7.0.53 (X1): from the COS thread's Answer box, the record says so, with the row's newest item and its height on
          // screen, so the way back is that row at that height with this box (phoneTripThread). Others are as before.
          phoneTripSave(Object.assign({ v: 1, provider: provider, id: id, key: draft.key, bindingId: b ? b.bindingId : null, text: draft.text, at: Date.now(), returnTag: body.returnTag }, phoneTripThread(opts)));
          operation.completed = true;
          WEB_KEY.navigation = { r: r, token: operation, at: Date.now(), trip: { key: draft.key, bindingId: b ? b.bindingId : null, text: draft.text, view: view } };
          phoneTripWatch(WEB_KEY.navigation);
          return 'opened';
        }
        if (request.checkRevision && h.status === 409 && body.error === 'native_thread_changed' && /^[0-9a-f]{32}$/.test(body.revision)) {
          var review = { key: draft.key, bindingId: b.bindingId, revision: body.revision };
          return sxChangedLook(r, sxPressSeen(r)).then(function (look) {
            if (!ownsSending() || !phoneApprovalViewLive(view)) return 'stale';
            if (!look) { say('Could not load the latest conversation. Your draft is here. Try again.', 'error'); return 'changed'; }
            sxShowFresh(look.fresh);
            r.phoneReview = review;
            say('');
            renderVerdict(r);
            return 'changed';
          });
        }
        if (h.status === 201) { say('Open Control from your Mac’s Tailscale name to approve on this phone.', 'error'); return 'refused'; }
        if (/^(binding_changed|unknown_binding)$/.test(body.error || '') && !opts.reattached) {
          rememberBinding(provider, id, null);
          releaseSending();
          return approveOnPhone(Object.assign({}, opts, { r: r, reattached: true }));
        }
        say(WEB_KEY_COPY[body.error] || 'The Mac did not open an approval for that message.', 'error');
        return 'refused';
      });
    }).then(function (how) { if (how !== 'opened') releaseSending(); return how; }, function () {
      if (ownsSending()) { releaseSending(); say('Could not reach your Mac.', 'error'); }
      return 'failed';
    });
  }
  // ── END web-key handoff ──

  var HELD_MAX_MS = 5 * 60000, HELD_RETRY_MS = 8000;
  function holdUntilReplyEnds(r, draft) {
    if (!r.held.some(function (h) { return h.key === draft.key; })) {
      r.held.push({ text: draft.text, key: draft.key, since: Date.now(), ids: draft.ids || [] });
      showPendingTurn(draft.text, 'sends after this reply', draft.key);
      saveHeld(r);
    }
    clearBoxOf(draft.text, r);
    sessionStatus('COS is still answering. ' + (r.held.length > 1 ? r.held.length + ' messages send' : 'Yours sends') + ' as soon as it finishes. ', null, '<button type="button" class="link-btn" data-action="drop-after">Don’t send</button>');
    startHeldTimer(r);
  }
  function startHeldTimer(r) {
    clearInterval(r.heldTimer);
    r.heldTimer = setInterval(function () { flushHeld(r); }, HELD_RETRY_MS);
  }
  function replyEnded(r) { if (r && r.held && r.held.length) setTimeout(function () { flushHeld(r); }, 800); }
  // Tries the oldest held message once. A "still answering" answer changes nothing on screen.
  function flushHeld(r) {
    if (state.reading !== r) { clearInterval(r.heldTimer); return; }
    var next = r.held.filter(function (h) { return !h.cancelled; })[0];
    if (!next) { clearInterval(r.heldTimer); return; }
    if (r.flushing) return;
    if (Date.now() - next.since > HELD_MAX_MS) { settleHeld(r, next, 'timeout', 'The session stayed busy for five minutes.'); return; }
    // 7.0.38 (Q1 07:50): a held answer, from any source, is never sent by this timer.
    if (isTurnEndAnswer(next.text)) { settleLateAnswer(r, next); return; }
    r.flushing = next;
    continueSession(r, next.text, { held: next }).then(function () {}, function () { /* no answer: keep it, retry */ })
      .finally(function () { r.flushing = null; if (next.cancelled && r.held.indexOf(next) >= 0) settleHeld(r, next, 'cancelled'); });
  }
  // 7.0.38 (Q1 07:50, lead 08:0x): a held answer never goes. It leaves the held store; his own words (not the contract
  // sentence) go back to the box only when the box is empty, never over what he has typed; one line says so either way.
  function settleLateAnswer(r, h) {
    r.held = r.held.filter(function (x) { return x !== h; });
    saveHeld(r);
    var bubble = heldBubble(h.key); if (bubble) bubble.remove();
    if (!r.held.some(function (x) { return !x.cancelled; })) clearInterval(r.heldTimer);
    var input = $('session-input'), words = TURN_END_QUOTE.bare(h.text);
    if (input && !input.value.trim()) { input.value = words; autoGrow(input); if (typeof unsentSave === 'function') unsentSave(); }
    sessionStatus(TURN_END_QUOTE.late(TURN_END_QUOTE.label(h.text)), 'error');
  }
  // Ends one held message: sent, refused, timed out or cancelled.
  function settleHeld(r, h, how, copy) {
    r.held = r.held.filter(function (x) { return x !== h; });
    saveHeld(r);
    var bubble = heldBubble(h.key);
    if (how === 'sent') {
      if (bubble) { bubble.removeAttribute('data-held-key'); bubble.querySelector('.who').textContent = h.ids && h.ids.length ? 'You, submitted with files' : 'You, sent'; }
      if (h.cancelled) sessionStatus('Too late to stop it: that message had already gone.');
    } else if (how === 'parked') {
      if (bubble) { bubble.removeAttribute('data-held-key'); bubble.querySelector('.who').textContent = 'You, waiting in line'; }
    } else {
      if (bubble) bubble.remove();
      // The whole message comes back: its words, and its files where the Mac still keeps them.
      returnToBox(h.text, how === 'cancelled' ? 'Not sent.' : copy || 'Not sent.', heldFilesBack(r, h), r);
    }
    if (!r.held.some(function (x) { return !x.cancelled; })) clearInterval(r.heldTimer);
  }
  function dropHeld() {
    var r = state.reading; if (!r || !r.held.length) return;
    r.held.slice().forEach(function (h) {
      h.cancelled = true;
      if (r.flushing !== h) settleHeld(r, h, 'cancelled');
    });
    saveHeld(r);
  }

  function parkTurn(r, draft, refusal, opts) {
    var view = viewOf(r);
    return apiAnswer(sessionPath(r.provider, r.id, '/queued-turns'), {
      method: 'POST', timeoutMs: 15000,
      body: Object.assign({ cosSessionId: cosSessionId(), clientTurnId: draft.key, prompt: draft.text }, draft.ids && draft.ids.length ? { attachmentIds: draft.ids } : {},
        // 7.0.38: only Send anyway's tap marks an answer the queue may take (X1's guard refuses any other).
        opts && opts.turnEndSendAnyway ? { turnEndSendAnyway: true } : {}),
    }).then(function (q) {
      var b = q.body || {};
      if (b.queued === true || b.error === 'duplicate_turn') {
        rememberParked(r, draft.key);
        if (opts.held) settleHeld(r, opts.held, 'parked');
        else { view.pending(r, draft.text, opts.fileNames && opts.fileNames.length ? receiptLabel('queued', opts.fileNames, opts.photos) : 'waiting in line', opts.photos); view.clear(r, draft.text); }
        view.status(r, b.error === 'duplicate_turn' ? 'Already waiting to send.' : (b.landsAt === 'next_step' ? 'The session is busy. Yours lands at its next step.' : b.position ? 'The session is busy. Yours is #' + (b.position + 1) + ' in line and sends on its own.' : 'The session is busy. Yours sends next, on its own.'));
        view.queue(r);
        // 6.99.29: "The session is busy" is the gate's word as of now; the card shows the same. Last, and
        // never allowed to cost the parked message its settlement.
        if (b.queued === true && refusal && refusal.reason === 'native_thread_working') { sxNoteGate(r, true); try { sxRepaint(r); } catch (_e) {} }
        return 'parked';
      }
      if (b.error === 'thread_free' && !opts.freeRetry) return continueSession(r, draft.text, Object.assign({}, opts, { freeRetry: true }));
      // 11/07: a file that could not be kept refuses the park with its own words, which say which step to take.
      var copy = (b.attachmentError && b.reasonCopy) || (refusal && refusal.reasonCopy) || (b.error === 'queue_full' ? 'That session already has a full line of waiting messages.' : 'COS could not send or queue that.');
      if (opts.held) settleHeld(r, opts.held, 'refused', copy); else view.status(r, copy + ' It is still in the box.', 'error');
      return 'refused';
    });
  }

  // Follow one sent turn to its end (completed, refused, or ambiguous) for up to 3 minutes.
  function watchTurn(bindingId, key, provider, id) {
    clearInterval(state.turnPoll);
    var started = Date.now();
    state.turnPoll = setInterval(function () {
      var r = state.reading;
      if (!r || r.id !== id || Date.now() - started > 180000) { clearInterval(state.turnPoll); return; }
      apiAnswer('/api/agent-sessions/bindings/' + encodeURIComponent(bindingId) + '/turns/' + encodeURIComponent(key)).then(function (s) {
        var o = s.body && s.body.outcome;
        if (o === 'completed') {
          clearInterval(state.turnPoll); refreshTurns(provider, id);
          // 6.99.29: a turn delivered LIVE is in the open session, which is now working on it; only a
          // COS child's finished turn is the end of the work. Either way the one state settles it.
          if (s.body.via === 'live') { sxNoteGate(r, true); sessionStatus(provider === 'codex' && r.lastTurn && r.lastTurn.files ? 'Accepted by Codex. Waiting for the message to appear in the thread.' : 'Sent into the open session.'); }
          else { r.stoppedAt = Date.now(); sessionStatus('Done.'); }
          setLive({}); var st = $('session-state'); if (st) st.textContent = r.live && r.live.working ? 'Working now' : 'Open';
          if (s.body.via !== 'live') replyEnded(r);
        } else if (o === 'refused') { clearInterval(state.turnPoll); sessionStatus(s.body.reasonCopy || 'The session refused that message.', 'error'); replyEnded(r); }
        else if (o === 'ambiguous') { clearInterval(state.turnPoll); sessionStatus(s.body.reasonCopy || 'COS cannot tell whether that landed. Look at the session before sending it again.', 'error'); }
      }).catch(function () {});
    }, 3000);
  }

  // ── the send gates, written once (7.0.53, the lead's ruling (c), 21:0x; W1) ──
  // The reader's own gates (sendSessionTurn, watchTurn, renderVerdict), for a composer that is not the reader. The COS
  // thread's Answer box is the only caller in 7.0.53: the reader and Today's sheet keep their own code, and
  // answer-box-web.test.ts (its parity part) pins these words and this order to the reader's, and records where Today's copy
  // differs, so drift in any of the three fails a test until the follow-up moves both onto this. In order:
  //   no words; a file still uploading or failed; the caution (another app holds the session and looks idle: asked
  //   before the first send); one send at a time; then continueSession (attach or reuse the binding, one key per
  //   draft, park on a busy refusal, the server's refusals word for word); a lost answer becomes Retry; the 3-minute
  //   watch of the sent turn. Two rulings differ from the reader on purpose:
  //   - the watch pauses while the page is hidden (Today's newer rule, 6.99.30);
  //   - no turn-end answer and no automatic resend: this is a plain message (X1's message scope), sent as he wrote it,
  //     and a changed session always shows the box (Send it anyway carries that refusal's revision).
  var GATE_COPY = {
    empty: 'Write a message first.',
    uploading: 'A file is still uploading. Send when it finishes.',
    fileFailed: 'A file did not upload. Retry it or remove it.',
    lost: 'No answer from your Mac yet. It may still land. Sending again is safe; it will not post twice.',
    unreachable: 'Could not reach your Mac.',
    cautionTitle: 'Send into an open session?',
    cautionBody: 'Another app on this Mac has this session open. It looks idle right now, but a reply will run with that session’s own permissions.',
    cautionSend: 'Send anyway', cautionCancel: 'Cancel', retry: 'Retry', sendAnyway: 'Send it anyway',
    cautionCodex: 'The Codex app has this thread open. COS will ask before the first send, then hands your message to the app’s own queue, where it shows.',
    cautionOther: 'Another app on this Mac has this session open. COS will ask before the first send. The reply lands in the transcript; the open desk tab will not show it until you resume.',
    live: 'Sent into the open session.', done: 'Done.',
    refused: 'The session refused that message.',
    ambiguous: 'COS cannot tell whether that landed. Look at the session before sending it again.'
  };
  var GATE_WATCH_MS = 180000, GATE_WATCH_EVERY = 3000;
  /**
   * One message through the gates. `opts.files` is the caller's box, or none: { state: 'none'|'waiting'|'failed'|'ready',
   * ids: [...] }. `opts.sendAnyway`: his tap on Send it anyway, carrying that refusal's revision. Resolves to the gate
   * that stopped it ('empty', 'uploading', 'file-failed', 'caution', 'busy') or continueSession's outcome ('sent',
   * 'parked', 'held', 'refused', 'changed'), or 'lost' (no answer: the box says Retry).
   */
  function gateSend(r, text, opts) {
    opts = opts || {};
    var view = viewOf(r);
    text = String(text == null ? '' : text).trim();
    if (!text) { view.status(r, GATE_COPY.empty, 'error'); return Promise.resolve('empty'); }
    var files = opts.files || { state: 'none' }, ids = files.state === 'ready' && Array.isArray(files.ids) ? files.ids.slice() : [];
    if (files.state === 'waiting') { view.status(r, GATE_COPY.uploading); return Promise.resolve('uploading'); }
    if (files.state === 'failed') { view.status(r, GATE_COPY.fileFailed, 'error'); return Promise.resolve('file-failed'); }
    if (r.verdict && r.verdict.caution && !r.cautionAck) { r.cautionAsk = true; view.verdict(r); return Promise.resolve('caution'); }
    if (r.sending) return Promise.resolve('busy');
    if (r.refusal || r.cautionAsk) { r.refusal = null; r.cautionAsk = false; view.verdict(r); }
    var rev = opts.sendAnyway ? r.sendAnyway : null; r.sendAnyway = null;
    var send = Object.assign({}, ids.length ? { attachmentIds: ids } : {}, rev ? { acknowledgedRevision: rev } : {});
    r.sending = true; if (view.sending) view.sending(r, true);
    var done = function () { r.sending = false; if (view.sending) view.sending(r, false); };
    return continueSession(r, text, send).then(function (how) { done(); return how; }, function (err) {
      done();
      view.status(r, '');
      r.refusal = { copy: err && err.name === 'AbortError' ? GATE_COPY.lost : (err && err.message) || GATE_COPY.unreachable, retry: true };
      view.verdict(r);
      return 'lost';
    });
  }
  /** Follow one sent turn to its end for up to 3 minutes of the page in view; `view.live(r)` false stops it. */
  function gateWatch(r, bindingId, key) {
    var view = viewOf(r);
    clearInterval(r.watchTimer);
    var started = Date.now();
    r.watchTimer = setInterval(function () {
      if (document.hidden) { started += GATE_WATCH_EVERY; return; }
      if ((view.live && !view.live(r)) || Date.now() - started > GATE_WATCH_MS) { clearInterval(r.watchTimer); return; }
      apiAnswer('/api/agent-sessions/bindings/' + encodeURIComponent(bindingId) + '/turns/' + encodeURIComponent(key)).then(function (s) {
        if (view.live && !view.live(r)) return;
        var b = s.body || {}, o = b.outcome;
        if (o === 'completed') {
          clearInterval(r.watchTimer);
          if (b.via === 'live') { sxNoteGate(r, true); view.status(r, GATE_COPY.live); }
          else { r.stoppedAt = Date.now(); view.status(r, GATE_COPY.done); }
          sxRepaint(r);
        } else if (o === 'refused') { clearInterval(r.watchTimer); view.status(r, b.reasonCopy || GATE_COPY.refused, 'error'); }
        else if (o === 'ambiguous') { clearInterval(r.watchTimer); view.status(r, b.reasonCopy || GATE_COPY.ambiguous, 'error'); }
      }).catch(function () {});
    }, GATE_WATCH_EVERY);
  }
  /**
   * The verdict slot, as the reader draws it: the caution's confirm, a refusal box (Send it anyway, Retry), the
   * working note, or the session's own refusal. `openHtml` is the caller's way into the session where the reader
   * offers Fork (a fork is the reader's; the thread box never makes one). `tag` is added to each gate button, so the
   * caller's own delegate can route the tap (gateAction reads data-gate).
   */
  function gateVerdictHtml(r, openHtml, tag) {
    var v = r.verdict, f = r.refusal, open = openHtml || '', at = tag || '';
    var box = function (copy, supplement, buttons) {
      return '<div class="sx-box refusal" role="status"><p>' + esc(copy) + '</p>' + (supplement ? '<p class="sx-box-sub">' + esc(supplement) + '</p>' : '') +
        (buttons ? '<div class="sx-box-actions">' + buttons + '</div>' : '') + '</div>';
    };
    if (r.cautionAsk) {
      return '<div class="sx-box confirm" role="alertdialog"><strong>' + esc(GATE_COPY.cautionTitle) + '</strong><p>' + esc(GATE_COPY.cautionBody) + '</p>' +
        '<div class="sx-box-actions"><button type="button" class="cx-btn danger" data-gate="caution-send"' + at + '>' + esc(GATE_COPY.cautionSend) + '</button><button type="button" class="cx-btn quiet" data-gate="caution-cancel"' + at + '>' + esc(GATE_COPY.cautionCancel) + '</button></div></div>';
    }
    if (f) {
      return box(f.copy, f.supplement, (f.changed ? '<button type="button" class="cx-btn quiet" data-gate="send-anyway"' + at + '>' + esc(GATE_COPY.sendAnyway) + '</button>' : '') +
        (f.retry ? '<button type="button" class="cx-btn quiet" data-gate="retry"' + at + '>' + esc(GATE_COPY.retry) + '</button>' : '') + (f.fork || f.fenced ? open : ''));
    }
    // 7.0.56: where the passkey composer is on, its note is the one note (phoneBusyApply), so this one is not drawn.
    if (v && v.attachable === false && /^(native_thread_working|native_target_busy)$/.test(v.reason)) return sxParkNoteShows(r) && !sxPaOn(r) ? '<div class="sx-park"><p>' + esc(sxParkLine(r, false)) + '</p></div>' : '';
    if (v && v.attachable === false && v.reason === 'native_target_fenced') return box(SX_FENCE_PAUSED, sxSupplement(v.reason), open);
    if (v && v.attachable === false && v.reasonCopy) return box(v.reasonCopy, sxSupplement(v.reason), /fork/i.test(v.reasonCopy) ? open : '');
    return '';
  }
  function gateCaution(r) { var v = r.verdict; return v && v.caution ? (sxProvider(r.provider) === 'codex' ? GATE_COPY.cautionCodex : GATE_COPY.cautionOther) : ''; }
  /** Stop the watch of this session's sent turn now (its box closed). */
  function gateStop(r) { if (r && r.watchTimer) { clearInterval(r.watchTimer); r.watchTimer = null; } }
  /** A tap inside the verdict slot ([data-gate]). `resend(opts)` sends the box's words again through gateSend. */
  function gateAction(r, act, resend) {
    var view = viewOf(r);
    if (act === 'caution-send') { r.cautionAck = true; r.cautionAsk = false; view.verdict(r); return resend({}); }
    if (act === 'caution-cancel') { r.cautionAsk = false; view.verdict(r); return Promise.resolve('cancelled'); }
    if (act === 'retry') { r.refusal = null; view.verdict(r); return resend({}); }
    if (act === 'send-anyway') { r.refusal = null; view.verdict(r); return resend({ sendAnyway: true }); }
    return Promise.resolve('');
  }
  // Fork copies the session and runs the message there. One key per draft, so a second tap or
  // a resend after a timeout finds the same job instead of making a second copy.
  function forkSession(r, text, ids) {
    ids = Array.isArray(ids) ? ids : [];
    // Other files are another fork, with its own key.
    if (!r.forkDraft || r.forkDraft.text !== text || (r.forkDraft.ids || []).join(',') !== ids.join(',')) r.forkDraft = { text: text, key: 'fk' + newTurnKey().slice(2), ids: ids.slice() };
    var forkId = r.forkDraft.key;
    sessionStatus('Copying the session. This can take up to a minute.');
    var settle = function (b) {
      if (b.forked === true) {
        r.forkDraft = null; clearBoxOf(text, r); readerFilesSent(readerFilesOn() ? readerBox(r) : null, ids);
        sessionStatus('Forked. The copy has your message and shows in Sessions in a moment.');
        setTimeout(function () { if (state.pane === 'sessions') loadSessions(true); }, 4000);
        return true;
      }
      if (b.forked === false || b.state === 'failed' || b.state === 'refused') { sessionStatus((b.reasonCopy || 'COS could not copy that session.'), 'error'); return true; }
      return false;
    };
    return apiAnswer(sessionPath(r.provider, r.id, '/fork'), { method: 'POST', timeoutMs: 65000, body: Object.assign({ prompt: text, cosSessionId: cosSessionId(), clientForkId: forkId }, ids.length ? { attachmentIds: ids } : {}) }).then(function (f) {
      if (settle(f.body || {})) return;
      if (f.status !== 202) { sessionStatus('COS could not copy that session.', 'error'); return; }
      // 202: running in the background. Follow its job for up to three minutes.
      var started = Date.now();
      return new Promise(function (resolve) {
        var poll = setInterval(function () {
          if (state.reading !== r || Date.now() - started > 180000) { clearInterval(poll); resolve(); return; }
          apiAnswer('/api/agent-session-forks/' + encodeURIComponent(forkId)).then(function (j) {
            if (settle(j.body || {})) { clearInterval(poll); resolve(); }
          }).catch(function () {});
        }, 3000);
      });
    });
  }

  function stopSession() {
    var r = state.reading; if (!r) return;
    // Control audit C1: one stop at a time; a second press while it is asked is the same request.
    if (r.stopping) return;
    r.stopping = true;
    // The Stop he pressed goes when the turn ends: focus then lands on the result, which says what happened.
    var pressed = typeof document !== 'undefined' ? document.activeElement : null;
    var landed = function () {
      if (state.reading !== r || !pressed || pressed.isConnected !== false) return;
      var now = document.activeElement;
      if (!now || now === document.body || now === pressed) sxFocusFirst(['session-status', 'session-live']);
    };
    sessionStatus('Stopping…');
    apiAnswer(sessionPath(r.provider, r.id, '/cancel'), { method: 'POST', timeoutMs: 15000, body: { clientCancelId: newTurnKey() } }).then(function (c) {
      var b = c.body || {};
      sessionStatus(b.reasonCopy || (b.cancelled ? 'Stopped.' : 'COS could not stop it.'), b.cancelled ? null : 'error');
      if (b.cancelled) {
        r.stoppedAt = Date.now();
        clearInterval(state.turnPoll);
        setLive({}); var st = $('session-state'); if (st) st.textContent = 'Open';
        setTimeout(function () { if (state.reading === r) refreshTurns(r.provider, r.id); }, 1500);
      }
      landed();
    }).catch(function (err) { sessionStatus(err.message, 'error'); landed(); })
      .finally(function () { r.stopping = false; });
  }

  function canManageQueued(r, row) {
    // The authenticated queue API describes managed rows across paired clients. Older servers
    // can still show the Cancel control for messages parked by this browser.
    return row.owner === 'codex' || (row.owner === 'cos' && typeof row.editable === 'boolean') || parkedByMe(r, row.clientTurnId);
  }

  function queueNotice(message) {
    var line = $('session-queue-result');
    if (line) { line.textContent = message; line.hidden = !message; }
  }

  // Control audit C3: closing the editor (Save, Discard edits, Escape) takes focus back to the row's Edit when the
  // keyboard was in the editor, or to its neighbour or the result line when the row has gone.
  function closeQueueEdit(r) {
    var key = r.queueEdit && r.queueEdit.clientTurnId;
    r.queueEdit = null; r.queueEditGone = false;
    var box = $('session-queue-editor');
    var had = typeof document !== 'undefined' ? document.activeElement : null;
    var inside = !!(box && had && box.contains && box.contains(had));
    if (box) { box.hidden = true; box.innerHTML = ''; }
    if (inside) {
      var queue = $('session-queue'), keys = queue && queue.querySelectorAll ? Array.prototype.map.call(queue.querySelectorAll('[data-queue-key]'), function (n) { return n.getAttribute('data-queue-key'); }) : [];
      sxFocusFirst(keys.indexOf(key) >= 0 ? sxQueueAfter(queue, key, 'edit-queued', keys) : ['session-queue-result', 'session-input']);
    }
  }
  // Escape in the editor: an IME composition keeps it (the key ends the composition); unchanged words close the editor;
  // changed words stay, and the result line says how to keep or drop them. The key goes no further (Focus mode, Ask).
  function queueEditKey(e) {
    var r = state.reading;
    if (!e || e.key !== 'Escape' || !e.target || e.target.id !== 'session-queue-draft' || !r || !r.queueEdit) return;
    if (e.isComposing || e.keyCode === 229) return;
    if (e.preventDefault) e.preventDefault();
    if (e.stopPropagation) e.stopPropagation();
    if (r.queueBusy) return;
    if (e.target.value === r.queueEdit.prompt) { closeQueueEdit(r); queueNotice(''); return; }
    queueNotice('Your edits are not saved. Choose Save, or Discard edits to drop them.');
  }

  function queuedAction(action, key) {
    var r = state.reading;
    if (!r || r.queueBusy) return;
    var row = (r.queueRows || []).find(function (t) { return t.clientTurnId === key; });
    if (!row || !canManageQueued(r, row)) return;
    if (action === 'edit-queued') {
      if (!row.editable || typeof row.prompt !== 'string') return;
      if (r.queueEdit) {
        if (r.queueEdit.clientTurnId !== key) queueNotice('Save or discard the open edit first.');
        return;
      }
      var box = $('session-queue-editor'); if (!box) return;
      r.queueEdit = row;
      var files = (row.attachmentNames || []).map(function (name, index) {
        var preview = queuedPreview(row, index, r.provider, r.id);
        return preview ? mediaCard(preview) : '<span>' + esc(name) + '</span>';
      }).join('');
      // 7.0.115: the queued message's editor is the same pill row (Discard edits as an x, Save round).
      if (box.classList) box.classList.add('cmp-shell');
      box.innerHTML = '<label for="session-queue-draft" class="cmp-wide">Edit queued message</label><textarea id="session-queue-draft" class="cmp-field" rows="3"></textarea>' +
        (files ? '<div class="cc-queue-files cmp-wide">' + files + '</div>' : '') +
        '<div class="sx-queue-actions cmp-row"><button class="cx-btn quiet cmp-icon cmp-i-x" type="button" data-action="discard-queued" aria-label="Discard edits">Discard edits</button>' +
        '<button class="cx-btn cmp-go" type="button" data-action="save-queued" data-turn-key="' + esc(key) + '">Save</button></div>';
      box.hidden = false;
      if (!box.__queueKeyHooked && box.addEventListener) { box.addEventListener('keydown', queueEditKey); box.__queueKeyHooked = true; }
      var draft = $('session-queue-draft'); draft.value = row.prompt; draft.focus();
      queueNotice('');
      return;
    }
    var opts, suffix = '';
    if (action === 'save-queued') {
      if (!r.queueEdit || r.queueEdit.clientTurnId !== key || !$('session-queue-draft')) return;
      var words = $('session-queue-draft').value;
      if (!words.trim()) { queueNotice('Enter a message to save.'); return; }
      opts = { method: 'PATCH', body: { prompt: words, expectedPrompt: r.queueEdit.prompt, ...(row.owner === 'codex' && row.attachmentNames ? { keepFiles: true } : {}) } };
    } else if (action === 'steer-queued') {
      if (!row.steerable) return;
      if (r.queueEdit && r.queueEdit.clientTurnId === key) { queueNotice('Save or discard your edits before steering.'); return; }
      suffix = '/steer'; opts = { method: 'POST', body: { expectedPrompt: row.prompt } };
    } else if (action === 'unqueue') opts = { method: 'DELETE' };
    else return;
    r.queueBusy = true;
    queueNotice(action === 'steer-queued' ? 'Checking delivery…' : '');
    apiAnswer(sessionPath(r.provider, r.id, '/queued-turns/' + encodeURIComponent(key) + suffix), opts).then(function (d) {
      if (state.reading !== r) return;
      var data = d.body || {};
      if (d.status !== 200) {
        queueNotice(data.reasonCopy || (data.error === 'queue_changed' ? 'The message changed elsewhere. Copy your edits before reopening it.' : 'The queue changed. Check the message below.'));
      } else {
        if (r.queueEdit && r.queueEdit.clientTurnId === key) closeQueueEdit(r);
        if (data.updated) queueNotice('Edits saved. The message kept its place in line.');
        else if (data.cancelled) queueNotice('Cancelled.');
        else if (data.status === 'delivered') queueNotice(data.reason === 'steered' ? 'Delivered to the running turn.' : 'Already delivered.');
        else if (data.reason === 'steer_unverified' || data.deliveryState === 'unknown') queueNotice('Delivery is unconfirmed. Check the thread before sending again.');
        else if (data.status === 'waiting') queueNotice('Still queued. The running turn could not take it.');
        else if (data.status === 'delivering') queueNotice('Delivery is already in progress.');
        else queueNotice(data.reasonCopy || 'The message is no longer queued.');
      }
    }).catch(function () { if (state.reading === r) queueNotice('Could not confirm the change. Check the queue before trying again.'); })
      .finally(function () { r.queueBusy = false; if (state.reading === r) loadQueue(r.provider, r.id); });
  }

  // Output previews are separate from composer attachments. Only the DTO fields reach the lazy viewer.
  // opts.part (sxTurnHtml): 'before' is only the step that came before a reply's words, drawn above them; 'after' is
  // everything else, drawn below; 'user' is a YOU turn's attached images and never a reply's outputs. No opts: all of it.
  function readerImagesHtml(turn) {
    var opts = arguments[1], part = opts && opts.part;
    // 6.99.35: "Show files and images your sessions make" is off (Settings, Privacy). The server sent no names, only this mark.
    if (turn && turn.previewsOff === true) return part === 'before' ? '' : '<p class="rm-status rm-off">Previews are off. Turn them on in Settings, Privacy.</p>';
    if (part === 'before') return readerToolsHtml(turn, true);
    if (part === 'user') return ((turn.receivedMedia || turn.receivedPhotos || []).length ? uploadedPhotosHtml(turn.receivedMedia || turn.receivedPhotos) : '') + readerToolsHtml(turn, false);
    var head = part === 'after' ? '' : readerToolsHtml(turn, true);
    var images = turn && Array.isArray(turn.outputImages) ? turn.outputImages.filter(function (x) {
      return x && /^ai_[a-f0-9]{64}$/.test(x.id || '') && (x.state === 'available' || x.state === 'unavailable');
    }).map(function (x) { return { id: x.id, label: String(x.label || 'Output image').slice(0, 180), state: x.state, reason: x.reason }; }) : [];
    return head + (images.length ? '<div data-reader-images="' + esc(JSON.stringify(images)) + '"><p class="rm-status" role="status">Loading image previews…</p></div>' : '') + readerFilesHtml(turn) + readerToolsHtml(turn, false);
  }
  // 11/08: images the session looked at (a Read of a PNG, a screenshot) and a prompt's attached images, as the Claude
  // app shows them under a step: "Read", "1 of 2". Only the checked DTO fields travel; the viewer loads them lazily by
  // opaque id. `before`: the step came before the turn's words. The count of more rides on the last strip shown.
  var READER_TOOLS = ['Read', 'Screenshot', 'Image', 'Attached'];
  function readerToolsHtml(turn, before) {
    var all = turn && Array.isArray(turn.toolImages) ? turn.toolImages.filter(function (x) {
      return x && /^ti_[a-f0-9]{64}$/.test(x.id || '') && (x.state === 'available' || x.state === 'unavailable');
    }).slice(0, 12) : [];
    var mine = all.filter(function (x) { return (x.before === true) === before; }).map(function (x) {
      return { id: x.id, tool: READER_TOOLS.indexOf(x.tool) >= 0 ? x.tool : 'Image', index: Math.floor(Number(x.index)) || 1, total: Math.floor(Number(x.total)) || 1, state: x.state,
        reason: ['outside_workspace', 'unavailable', 'too_large', 'missing', 'secret_file'].indexOf(x.reason) >= 0 ? x.reason : undefined };
    });
    var hasAfter = all.some(function (x) { return x.before !== true; });
    var more = Math.max(0, Math.min(9999, Math.floor(Number(turn && turn.toolImagesMore)) || 0));
    var hasBefore = all.some(function (x) { return x.before === true; });
    var mineMore = more && (before ? hasBefore && !hasAfter : !(hasBefore && !hasAfter)) ? more : 0;
    if (!mine.length && !mineMore) return '';
    return '<div data-reader-tools="' + esc(JSON.stringify({ items: mine, more: mineMore, before: before })) + '"><p class="rm-status" role="status">Loading images…</p></div>';
  }
  // 6.99.35: files a Claude session sent with SendUserFile that are not images. Names, types and sizes only; the
  // lazy viewer opens them through the authenticated output-files route by opaque id.
  var READER_FILE_KINDS = ['pdf', 'text', 'html', 'image', 'file'];
  function readerFilesHtml(turn) {
    var files = turn && Array.isArray(turn.outputFiles) ? turn.outputFiles.filter(function (x) {
      return x && /^af_[a-f0-9]{64}$/.test(x.id || '') && (x.state === 'available' || x.state === 'unavailable');
    }).map(function (x) {
      return { id: x.id, name: String(x.name || 'File').slice(0, 120), kind: READER_FILE_KINDS.indexOf(x.kind) >= 0 ? x.kind : 'file',
        type: String(x.type || 'File').slice(0, 40), size: typeof x.size === 'number' && x.size >= 0 ? x.size : null, state: x.state, reason: x.reason };
    }) : [];
    return files.length ? '<div data-reader-files="' + esc(JSON.stringify(files)) + '"><p class="rm-status" role="status">Loading files…</p></div>' : '';
  }
  function readerImagesStop(host) {
    if (!host) return;
    host.__cosImageOwner = null;
    if (window.COSWeb.readerMedia) window.COSWeb.readerMedia.unmount(host);
  }
  function readerImagesMount(host, r) {
    if (!host || !r) return;
    if (!host.querySelectorAll('[data-reader-images]').length && !host.querySelectorAll('[data-reader-files]').length && !host.querySelectorAll('[data-reader-tools]').length && !host.querySelectorAll('[data-reader-links]').length) { readerImagesStop(host); return; }
    var owner = host.__cosImageOwner = {};
    // Preview engine phase 1: the shared viewer loads first, so link cards and sent files open in it. If it cannot load,
    // links stay their words and sent files keep the 6.99.35 viewer.
    ensurePane('preview', 4000).catch(function () { return null; }).then(function () { return ensurePane('readerMedia', 4000); }).then(function (kit) {
      if (host.__cosImageOwner !== owner || host.isConnected === false) return;
      if (!kit) throw new Error('Image previews could not load.');
      kit.mount(host, r.provider, r.id);
    }).catch(function () {
      if (host.__cosImageOwner !== owner || host.isConnected === false) return;
      Array.prototype.slice.call(host.querySelectorAll('[data-reader-images]')).concat(Array.prototype.slice.call(host.querySelectorAll('[data-reader-files]')), Array.prototype.slice.call(host.querySelectorAll('[data-reader-tools]'))).forEach(function (slot) {
        slot.textContent = 'Image previews could not load. ';
        var retry = document.createElement('button'); retry.type = 'button'; retry.className = 'link-btn'; retry.textContent = 'Retry images';
        retry.addEventListener('click', function () { readerImagesMount(host, r); }); slot.appendChild(retry);
      });
    });
  }

  // Copy session (Control's Kickstart brief, HelperSources/main.swift claudeKickstartCopy). Control
  // builds it from the Mac's transcript; the web builds it from the turns the server serves and
  // the session's first prompt, so it keeps the original request and the newest context.
  function sxKickstart(r) {
    var d = r.detail || {}, p = sxProvider(r.provider);
    var name = p === 'codex' ? 'Codex' : p === 'cursor' ? 'Cursor' : 'Claude Code';
    var title = sxTitle(d);
    var branch = d.git_branch && d.git_branch !== 'unknown' ? d.git_branch : '(unknown)';
    var out = '# Kickstart: ' + (title || name + ' session') + '\n\n' +
      'Read-only export of a ' + name + ' session. Continue this work here. Do not look for ' + name + ' jsonl or session IDs to resume.\n\n' +
      '- Workspace: ' + (d.project || '(unknown)') + '\n- Branch: ' + branch + '\n- Session: ' + (d.session_id || r.id) +
      (Number(d.omitted_tools) > 0 ? '\n- Tool calls omitted: ' + d.omitted_tools : '') + '\n\n';
    var turns = (r.turns || []).filter(function (t) { return String(t.text || '').trim(); });
    var firstUser = turns.filter(function (t) { return t.role === 'user'; })[0];
    var original = String(d.first_prompt || '').trim() || (firstUser ? String(firstUser.text).trim() : '');
    out += original ? '## Original request\n\n' + original + '\n\n## Conversation\n\n' : '## Conversation\n\n';
    if (r.more) out += '[Older turns omitted. COS serves the newest ' + turns.length + '. Original request kept.]\n\n';
    turns.forEach(function (t) {
      var text = String(t.text).trim().replace(/\[([^\]\n]*)\]\(cos-file:\d{1,2}\)/g, '$1');
      if (original && t.role === 'user' && text === original) return;
      out += '**' + (t.role === 'user' ? 'You' : 'Assistant') + '**\n\n' + text + '\n\n';
    });
    return out.length > 100000 ? out.slice(0, 100000) + '\n[truncated]\n' : out;
  }
  function copySessionBrief() {
    var r = state.reading, reader = $('session-reader');
    if (!r || !r.detail || !reader || r.copyPending) return;
    clearTimeout(r.copyReset);
    function feedback(label, message, status) {
      if (state.reading !== r) return;
      reader.querySelectorAll('[data-sx="copy-session"]').forEach(function (button) {
        button.textContent = label;
        if (status) button.setAttribute('data-copy-state', status);
        else button.removeAttribute('data-copy-state');
        button.setAttribute('aria-disabled', String(status === 'pending'));
      });
      reader.querySelectorAll('[data-copy-note]').forEach(function (note) { note.textContent = message; });
    }
    var text = sxKickstart(r);
    if (!text.trim()) { feedback('Copy session', 'There is no session context to copy yet.', ''); return; }
    r.copyPending = true;
    feedback('Copying…', 'Copying session context…', 'pending');
    return copyText(text).then(function () {
      r.copyPending = false;
      if (state.reading !== r) return;
      feedback('✓ Copied', 'Session context copied to clipboard.', 'copied');
      r.copyReset = setTimeout(function () { feedback('Copy session', r.copyHint, ''); }, 5000);
    }, function () {
      r.copyPending = false;
      feedback('Retry copy', 'Clipboard write failed. Tap Retry copy to try again.', 'failed');
    });
  }

  // Markdown for an assistant turn (Control renders replies with COSMarkdownView): headings, lists,
  // code, quotes, tables, rules, links. Everything is escaped first, so a reply can never add
  // markup of its own; a link keeps only an http(s) address.
  // Preview engine phase 1: the server turns a reply's local link into `[words](cos-file:N)`, N its card in the turn's
  // outputLinks. While a turn with cards renders (sxInline.links), that becomes a slot panes/reader-media.js fills with the
  // card; anywhere else (a file shown in the viewer, previews off, an older turn) it is just the words.
  function sxInline(s) {
    var links = sxInline.links;
    var codes = [];
    s = s.replace(/`([^`\n]+)`/g, function (_m, c) { codes.push(c); return '\u0000' + (codes.length - 1) + '\u0000'; });
    s = s.replace(/\[([^\]\n]*)\]\(cos-file:(\d{1,2})\)/g, function (_m, words, n) {
      return links && Number(n) < links ? '<span class="rm-link-slot" data-reader-link="' + Number(n) + '">' + words + '</span>' : words;
    });
    s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
    s = s.replace(/(^|[^*\w])\*([^*\s][^*\n]*?)\*(?!\w)/g, '$1<em>$2</em>');
    s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
    return s.replace(/\u0000(\d+)\u0000/g, function (_m, i) { return '<code>' + codes[Number(i)] + '</code>'; });
  }
  var SX_LIST = /^(\s*)([-*+]|\d{1,3}[.)])\s+(.*)$/;
  var SX_RULE = /^\s*([-*_])(\s*\1){2,}\s*$/;
  var SX_TABLE_SEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;
  function sxCells(row) { return row.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(function (c) { return c.trim(); }); }
  function sxMd(text, links) {
    // links: the turn's card list. Only a real list turns markers into slots (the count bounds the indexes).
    var held = sxInline.links;
    sxInline.links = Array.isArray(links) && links.length ? Math.min(20, links.length) : null;
    try {
      // Parse links before escaping or styling. Punctuation stays in the sentence and URL characters stay in the href.
      if (/https?:\/\//i.test(text)) return answerCitations(text, false).html(sxMdBody);
      return sxMdBody(text);
    } finally { sxInline.links = held; }
  }
  function sxMdBody(text) {
    var lines = esc(String(text || '')).replace(/\r\n?/g, '\n').split('\n');
    var out = [], para = [], i = 0;
    function flush() { if (para.length) { out.push('<p>' + para.map(sxInline).join('<br>') + '</p>'); para = []; } }
    while (i < lines.length) {
      var line = lines[i];
      if (/^\s*(```|~~~)/.test(line)) {
        flush();
        var code = [];
        i += 1;
        while (i < lines.length && !/^\s*(```|~~~)/.test(lines[i])) { code.push(lines[i]); i += 1; }
        i += 1;
        out.push('<pre><code>' + code.join('\n') + '</code></pre>');
        continue;
      }
      if (!line.trim()) { flush(); i += 1; continue; }
      var h = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
      if (h) { flush(); var lvl = Math.min(6, h[1].length + 2); out.push('<h' + lvl + '>' + sxInline(h[2]) + '</h' + lvl + '>'); i += 1; continue; }
      if (SX_RULE.test(line)) { flush(); out.push('<hr>'); i += 1; continue; }
      if (line.indexOf('|') >= 0 && i + 1 < lines.length && SX_TABLE_SEP.test(lines[i + 1])) {
        flush();
        var head = sxCells(line), aligns = sxCells(lines[i + 1]).map(function (a) { return /^:-+:$/.test(a) ? 'center' : /-:$/.test(a) ? 'right' : ''; });
        i += 2;
        var body = [];
        while (i < lines.length && lines[i].indexOf('|') >= 0 && lines[i].trim()) { body.push(sxCells(lines[i])); i += 1; }
        var fit = tableFit([head].concat(body));
        var cell = function (tag, c, k, first) {
          var st = [aligns[k] ? 'text-align:' + aligns[k] : '', fit.width(k, first)].filter(Boolean).join(';');
          return '<' + tag + (st ? ' style="' + st + '"' : '') + '>' + fit.cell(k, sxInline(c), first) + '</' + tag + '>';
        };
        out.push('<div class="sx-table tf-wrap"><table class="' + fit.tableClass + ' tf-grid"><thead><tr>' + head.map(function (c, k) { return cell('th', c, k, true); }).join('') + '</tr></thead><tbody>' +
          body.map(function (row) { return '<tr>' + head.map(function (_c, k) { return cell('td', row[k] || '', k, false); }).join('') + '</tr>'; }).join('') + '</tbody></table></div>');
        continue;
      }
      if (/^\s*&gt;/.test(line)) {
        flush();
        var quote = [];
        while (i < lines.length && /^\s*&gt;/.test(lines[i])) { quote.push(lines[i].replace(/^\s*&gt;\s?/, '')); i += 1; }
        out.push('<blockquote>' + sxMd.unescaped(quote) + '</blockquote>');
        continue;
      }
      if (SX_LIST.test(line)) { flush(); var list = sxListBlock(lines, i); out.push(list.html); i = list.next; continue; }
      para.push(line.trim());
      i += 1;
    }
    flush();
    return out.join('');
  }
  // A quote's lines are already escaped: paragraphs and line breaks only, inline styles kept.
  sxMd.unescaped = function (lines) {
    return lines.join('\n').split(/\n\s*\n/).map(function (p) { return '<p>' + p.split('\n').map(sxInline).join('<br>') + '</p>'; }).join('');
  };
  // The card list a turn's Markdown box carries for panes/reader-media.js, checked here: ids and words only.
  sxMd.linksAttr = function (turn) {
    var list = turn && Array.isArray(turn.outputLinks) ? turn.outputLinks.slice(0, 20).map(function (x) {
      return x && /^al_[a-f0-9]{64}$/.test(x.id || '') && (x.state === 'available' || x.state === 'unavailable') ? {
        id: x.id, name: String(x.name || 'File').slice(0, 120), label: String(x.label || '').slice(0, 120), kind: String(x.kind || 'file').slice(0, 20),
        type: String(x.type || 'File').slice(0, 40), size: typeof x.size === 'number' && x.size >= 0 ? x.size : undefined,
        line: typeof x.line === 'number' && x.line > 0 ? Math.floor(x.line) : undefined, state: x.state, reason: typeof x.reason === 'string' ? x.reason.slice(0, 30) : undefined
      } : { id: '', state: 'invalid' };
    }) : [];
    return list.length ? ' data-reader-links="' + esc(JSON.stringify(list)) + '"' : '';
  };
  // Nested lists by indent: a deeper item opens a list inside the open item, a shallower one closes back.
  function sxListBlock(lines, i) {
    var html = '', stack = [];
    while (i < lines.length) {
      var m = SX_LIST.exec(lines[i]);
      if (!m) {
        if (!lines[i].trim() && i + 1 < lines.length && SX_LIST.test(lines[i + 1])) { i += 1; continue; }
        if (stack.length && /^\s{2,}\S/.test(lines[i])) { html += '<br>' + sxInline(lines[i].trim()); i += 1; continue; }
        break;
      }
      var indent = m[1].replace(/\t/g, '    ').length, tag = /\d/.test(m[2]) ? 'ol' : 'ul';
      var start = tag === 'ol' ? parseInt(m[2], 10) : 1;
      var open = '<' + tag + (tag === 'ol' && start > 1 ? ' start="' + start + '"' : '') + '>';
      if (!stack.length || indent > stack[stack.length - 1].indent) { html += open; stack.push({ indent: indent, tag: tag }); }
      else {
        while (stack.length > 1 && indent < stack[stack.length - 1].indent) html += '</li></' + stack.pop().tag + '>';
        html += '</li>';
        if (stack[stack.length - 1].tag !== tag) { html += '</' + stack.pop().tag + '>' + open; stack.push({ indent: indent, tag: tag }); }
      }
      html += '<li>' + sxInline(m[3]);
      i += 1;
    }
    while (stack.length) html += '</li></' + stack.pop().tag + '>';
    return { html: html, next: i };
  }

  // YOU and ASSISTANT cards, shown whole (Control: "a reply is Markdown; what you typed is shown as
  // you typed it"). The server shapes each turn to 4,000 characters with a visible ellipsis.
  function renderTurns(turns, d) {
    if (!turns.length) return '<p class="reader-placeholder">This session has no user or assistant prose stored.</p>';
    return turns.map(sxTurnHtml).join('');
  }
  function sessionTurnsQuery() { return '?turns=' + SX_TURNS + '&cards=1' + (replyResultCardsOn() ? '&checklists=1' : ''); }
  function replyResultCardsOn() { return readStore('cos_web_reply_result_cards').enabled === true; }
  function setReplyResultCards(on) {
    writeStore('cos_web_reply_result_cards', { enabled: on === true });
    return replyResultCardsOn() === on;
  }
  function validTurnChecklist(turn, list) {
    if (!turn || turn.role !== 'assistant' || !list || typeof turn.text !== 'string' || typeof list.id !== 'string' || !/^cl_[a-f0-9]{64}$/.test(list.id) ||
        !Number.isSafeInteger(list.revision) || list.revision < 0 || !Array.isArray(list.items) ||
        !list.items.length || list.items.length > 24 || !Number.isSafeInteger(list.startLine) || list.startLine < 0 ||
        list.endLine !== list.startLine + list.items.length) return false;
    var lines = String(turn.text || '').replace(/\r\n?/g, '\n').split('\n'), ids = new Set();
    return list.endLine <= lines.length && list.items.every(function (item, n) {
      var line = /^ {0,3}[-+*] +\[[ xX]\] +(.+)$/.exec(lines[list.startLine + n]);
      if (!line || !item || typeof item.id !== 'string' || !/^i_[a-f0-9]{16}$/.test(item.id) || ids.has(item.id) ||
          typeof item.checked !== 'boolean' || item.label !== line[1].trim() || !item.label.length || item.label.length > 240 || /\]\s*\(/.test(item.label)) return false;
      ids.add(item.id);
      return true;
    });
  }
  function checklistCount(list) {
    return list.items.filter(function (i) { return i.checked; }).length + ' of ' + list.items.length + ' done';
  }
  function checklistMarkdown(turn, fallbackText) {
    var list = turn.checklist;
    if (!replyResultCardsOn() || !validTurnChecklist(turn, list)) return sxMd(fallbackText, turn.outputLinks);
    var lines = turn.text.replace(/\r\n?/g, '\n').split('\n');
    function prose(part) { return sxMd(part.join('\n').trim(), turn.outputLinks); }
    return prose(lines.slice(0, list.startLine)) + '<fieldset class="reply-checklist" data-checklist="' + list.id + '">' +
      '<legend>Checklist</legend><div class="reply-checklist-items">' + list.items.map(function (item) {
        return '<label><input type="checkbox" data-checklist-item="' + item.id + '"' + (item.checked ? ' checked' : '') +
          '><span>' + esc(item.label) + '</span></label>';
      }).join('') + '</div><div class="reply-checklist-footer"><span data-checklist-count>' + checklistCount(list) +
      '</span><button type="button" class="cx-btn quiet" data-sx="share-checklist">Share progress</button></div>' +
      '<span class="reply-checklist-status" role="status"></span></fieldset>' + prose(lines.slice(list.endLine));
  }
  function replyLabel(v) {
    return typeof v === 'string' && v.length <= 160 && !/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/.test(v) ? v.trim() : '';
  }
  function replyFilename(v) {
    var name = replyLabel(v);
    return name && name !== '.' && name !== '..' && !/[\/:\\]/.test(name) ? name : '';
  }
  function replyPreviewOwner(owner) {
    return owner && ['claude', 'codex', 'cursor'].indexOf(owner.provider) >= 0 &&
      typeof owner.sessionId === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(owner.sessionId)
      ? { provider: owner.provider, sessionId: owner.sessionId } : null;
  }
  function replyPreviewDto(p) {
    var name = p && replyFilename(p.name);
    if (!name || typeof p.id !== 'string' || !/^al_[a-f0-9]{64}$/.test(p.id) || p.state !== 'available' ||
        ['image', 'pdf', 'html', 'markdown', 'text', 'code', 'table', 'document', 'slides', 'sheet', 'audio', 'video', 'archive', 'file'].indexOf(p.kind) < 0) return null;
    return {
      id: p.id, name: name, kind: p.kind, type: replyLabel(p.type) || 'File',
      size: typeof p.size === 'number' && Number.isFinite(p.size) && p.size >= 0 ? p.size : null, state: 'available'
    };
  }
  function replyExtrasHtml(t, options) {
    if (!t || (t.role != null && t.role !== 'assistant')) return '';
    options = options || {};
    var owner = replyPreviewOwner(options.owner);
    var kinds = ['file', 'web', 'search', 'meeting'];
    var seen = new Set(), chips = [];
    var pictures = new Set();
    var cited = new Set();
    var artifact = '';
    function artifactContent(title, type) {
      return '<svg class="icon" aria-hidden="true"><use href="#i-doc"/></svg><span><strong>' +
        esc(title) + '</strong><small>' + esc(type) + '</small></span>';
    }
    if (options.answerText) answerCitations(options.answerText, options.truncated).links.forEach(function (link) {
      if (cited.has(link.href)) return;
      cited.add(link.href);
      var path = new URL(link.href).pathname;
      if (!artifact && t.previewsOff !== true && /\.html?$/i.test(path)) {
        var title = link.label === link.href ? path.split('/').pop() : link.label;
        artifact = '<a class="reply-artifact" href="' + esc(link.href) + '" target="_blank" rel="noopener noreferrer">' +
          artifactContent(title, 'HTML preview · ' + link.host) + '</a>';
      }
      chips.push('<li class="reply-source-linked"><a class="reply-source-preview" href="' + esc(link.href) +
        '" target="_blank" rel="noopener noreferrer"><span>' + esc(link.label === link.href ? link.host : link.label + ' · ' + link.host) + '</span></a></li>');
    });
    if (Array.isArray(t.sources)) t.sources.slice(0, 8).forEach(function (s) {
      if (!s || kinds.indexOf(s.kind) < 0 || (s.kind === 'file' && t.previewsOff === true)) return;
      if (cited.size && s.kind === 'search' && s.label === 'Search completed') return;
      var label = s.kind === 'file' ? replyFilename(s.label) : replyLabel(s.label);
      var preview = s.kind === 'file' && (options.session || owner) && replyPreviewDto(s.preview);
      if (!preview && label && options.session && s.kind === 'file' && Array.isArray(s.imageIds)) {
        s.imageIds.slice(0, 6).forEach(function (id) { if (typeof id === 'string' && /^ti_[a-f0-9]{64}$/.test(id)) pictures.add(id); });
      }
      var attachment = !preview && s.kind === 'file' && options.attachment && options.attachment(s.attachment);
      var key = s.kind + '|' + label + (preview ? '|' + preview.id : attachment ? '|' + attachment : '');
      if (!label || seen.has(key)) return;
      seen.add(key);
      if (!preview && !attachment) { chips.push('<li>' + esc(label) + '</li>'); return; }
      var action = preview ? 'data-action="open-reply-source" data-reply-preview="' + esc(JSON.stringify({ preview: preview, owner: owner })) + '"' :
        'data-msg="att-open" data-href="' + esc(attachment) + '"';
      if (!artifact && !options.session && preview && preview.kind === 'html') {
        artifact = '<button type="button" class="reply-artifact" ' + action + '>' + artifactContent(label, 'HTML preview') + '</button>';
      }
      chips.push('<li class="reply-source-linked"><button type="button" class="reply-source-preview" ' + action + ' aria-label="' + esc('Open ' + label) + '">' +
        '<svg class="icon" aria-hidden="true"><use href="#i-doc"/></svg><span>' + esc(label) + '</span></button></li>');
    });
    var images = Array.from(pictures).map(function (id, index) {
      return { id: id, tool: 'Image', index: index + 1, total: pictures.size, state: 'available' };
    });
    var gallery = images.length ? readerToolsHtml({ toolImages: images }, false) : '';
    var html = chips.length ? artifact + '<details class="reply-sources"' + (options.truncated ? ' data-sources-full' : '') + (options.inspect && t.previewsOff !== true ? ' data-load-reply-sources' : '') +
      '><summary>Sources</summary><ul class="reply-source-list" role="list" aria-label="Reply sources">' + chips.join('') + '</ul>' + gallery + '</details>' : '';
    var card = t.previewsOff !== true && t.resultCard;
    if (card && card.kind === 'file') {
      var title = replyLabel(card.title), name = replyFilename(card.label);
      if (title && name && replyResultCardsOn()) html += '<details class="reply-result"><summary>' + esc(title) +
        ' <span class="reply-result-filename">' + esc(name) + '</span></summary><div class="reply-result-body">' +
        '<button type="button" class="cx-btn quiet" data-action="copy-result-filename">Copy filename</button></div></details>';
    }
    return html;
  }
  function paintReplyExtras(slot, html) {
    if (!slot || slot.__cosReplyExtras === html) return;
    slot.__cosReplyExtras = html;
    if (slot.innerHTML === html) return;
    var sourcesOpen = slot.querySelector('.reply-sources[open]');
    var active = document.activeElement;
    var sourceFocused = sourcesOpen && sourcesOpen.contains(active);
    var focusedPacket = sourceFocused && active.getAttribute('data-reply-preview');
    var openName = slot.querySelector('.reply-result[open] .reply-result-filename');
    slot.innerHTML = html;
    var sources = sourcesOpen && slot.querySelector('.reply-sources');
    if (sources) {
      sources.open = true;
      if (sourceFocused) {
        var focus = focusedPacket && Array.prototype.find.call(sources.querySelectorAll('button[data-reply-preview]'), function (b) {
          return b.getAttribute('data-reply-preview') === focusedPacket;
        });
        (focus || sources.querySelector('summary')).focus({ preventScroll: true });
      }
    }
    var file = openName && slot.querySelector('.reply-result');
    if (file && file.querySelector('.reply-result-filename').textContent === openName.textContent) file.open = true;
  }
  function openReplySource(button) {
    var payload;
    try { payload = JSON.parse(button.getAttribute('data-reply-preview') || '{}'); } catch (_e) { return; }
    var preview = replyPreviewDto(payload && payload.preview), owner;
    var session = button.closest('#session-turns');
    if (session && state.reading) owner = replyPreviewOwner({ provider: state.reading.provider, sessionId: state.reading.id });
    else if (button.closest('#pane-messages')) owner = replyPreviewOwner(payload && payload.owner);
    if (!preview || !owner) return;
    var route = location.hash;
    var card = button.closest('.sx-turn,[data-ask],[data-hist],[data-reader-key],[data-turn]');
    var area = session || $('pane-messages'), keys = ['data-sig', 'data-ask', 'data-hist', 'data-reader-key', 'data-turn'];
    var identity = keys.filter(function (key) { return card && card.hasAttribute(key); })[0];
    var value = identity && card.getAttribute(identity), generation = card && card.getAttribute('data-reply-generation');
    var packet = button.getAttribute('data-reply-preview');
    function findOpener() {
      if (!(area && value && identity) || location.hash !== route) return null;
      var matches = [];
      area.querySelectorAll('[' + identity + ']').forEach(function (entry) {
        if (entry.getAttribute(identity) !== value || entry.getAttribute('data-reply-generation') !== generation) return;
        entry.querySelectorAll('.reply-sources[open] button[data-reply-preview]').forEach(function (candidate) {
          if (candidate.getAttribute('data-reply-preview') === packet) matches.push(candidate);
        });
      });
      return matches.length === 1 ? matches[0] : null;
    }
    function open(kit) {
      var opener = button.isConnected ? button : findOpener();
      if (!opener || location.hash !== route) return;
      if (!kit || !kit.openSourcePreview) return toast('File preview could not load. Try again.');
      kit.openSourcePreview({ provider: owner.provider, id: owner.sessionId, alive: true }, preview, opener, findOpener);
    }
    var kit = window.COSWeb.readerMedia;
    if (kit && window.COSWeb.preview) return open(kit);
    Promise.all([ensurePane('preview', 4000), ensurePane('readerMedia', 4000)]).then(function (kits) { open(kits[1]); }, function () {
      if (location.hash === route) toast('File preview could not load. Try again.');
    });
  }
  // One turn's identity, for telling which turns a refresh brought that the page already shows.
  function sxTurnSig(t) {
    var text = String(t.text || t.content || '').trim();
    return (String(t.role || '').toLowerCase() === 'user' ? 'u' : 'a') + '|' + (t.at || '') + '|' + text.length + '|' + text.slice(0, 48) + '|' + (t.receivedFiles || []).join('|') + '|' + (t.receivedMedia || t.receivedPhotos || []).map(function (p) { return p.mediaId; }).join('|') + '|' + readerImagesHtml(t) + (sxMd.linksAttr ? sxMd.linksAttr(t) : '');
  }
  function sxTurnHtml(t) {
    var role = String(t.role || '').toLowerCase() === 'user' ? 'user' : 'assistant';
    var text = String(t.text || t.content || '').trim();
    var at = toDate(t.at);
    var when = at ? clock(at) : '';
    if (at && at.toDateString() !== new Date().toDateString()) {
      when = at.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: at.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined }) + ', ' + when;
    }
    return '<div class="turn ' + role + ' sx-turn" data-sig="' + esc(sxTurnSig(t)) + '"><span class="who"><span>' + (role === 'user' ? 'YOU' : 'ASSISTANT') + '</span>' +
      (at ? '<time class="sx-turn-when" datetime="' + at.toISOString() + '" title="' + esc(at.toLocaleString()) + '">' + esc(when) + '</time>' : role === 'assistant' ? '<span class="sx-turn-when">Time unavailable</span>' : '') + '</span>' +
      // A YOU turn shows only its attached images (and the previews-off mark); never a reply's outputs.
      (role === 'user' ? '<div class="sx-plain">' + esc(text) + '</div>' + (t.receivedFiles && t.receivedFiles.length ? '<div class="sx-queue-reason">' + esc(receiptLabel('Delivered', t.receivedFiles, t.receivedMedia || t.receivedPhotos)) + '</div>' : '') + readerImagesHtml(t, { part: 'user' })
        : readerImagesHtml(t, { part: 'before' }) + '<div class="sx-md"' + (sxMd.linksAttr ? sxMd.linksAttr(t) : '') + '>' + (t.checklist ? checklistMarkdown(t, text) : sxMd(text, t.outputLinks)) + '</div>' +
          '<div data-reply-extras>' + replyExtrasHtml(t, { session: true }) + '</div>' + readerImagesHtml(t, { part: 'after' })) + '</div>';
  }
  // A refresh never rebuilds what you are reading (Miles, /qa: "start to scroll and then it reloads
  // the section"). The server's window slides as a session grows, so the turns the page already
  // shows are found at the start of the new list and only what follows them is appended; older
  // cards stay. Your sent and waiting bubbles give way to the real turns only when new turns land.
  // When the lists share nothing, the card you are reading is kept where it was on screen.
  function sxMergeTurns(box, old, next, d) {
    if (!old.length && !next.length) return;
    var oldSigs = old.map(sxTurnSig), nextSigs = next.map(sxTurnSig), fresh = null, kept = 0;
    for (var j = 0; j < oldSigs.length && fresh === null; j++) {
      var tail = oldSigs.slice(j);
      if (tail.length > nextSigs.length) continue;
      if (tail.every(function (s, k) { return s === nextSigs[k]; })) { kept = tail.length; fresh = next.slice(kept); }
    }
    if (fresh) {
      // Source metadata can arrive after the prose. Keep the reply, its position and any open file card in place.
      var keptCards;
      for (var k = 0; k < kept; k++) {
        var prior = old[old.length - kept + k], current = next[k];
        if (prior.checklist || current.checklist) {
          if (!keptCards) keptCards = box.querySelectorAll('.sx-turn[data-sig]');
          mergeChecklistTurn(keptCards[keptCards.length - kept + k], prior, current);
        }
        var extra = replyExtrasHtml(next[k], { session: true });
        if (extra === replyExtrasHtml(old[old.length - kept + k], { session: true })) continue;
        if (!keptCards) keptCards = box.querySelectorAll('.sx-turn[data-sig]');
        var card = keptCards[keptCards.length - kept + k];
        paintReplyExtras(card && card.querySelector('[data-reply-extras]'), extra);
      }
      if (!fresh.length) return;
      box.querySelectorAll('.turn.pending, .reader-placeholder').forEach(function (el) { el.remove(); });
      box.insertAdjacentHTML('beforeend', fresh.map(sxTurnHtml).join(''));
      return;
    }
    // In the frame the conversation scrolls inside #session-body: the card kept is the first one showing in it, and the
    // body (not the window) moves back by what the redraw moved it.
    var body = document.documentElement.classList.contains('sx-frame') ? $('session-body') : null;
    var edge = body && body.getBoundingClientRect ? body.getBoundingClientRect().top : 0;
    var anchor = null, top = 0, cards = box.querySelectorAll('.turn[data-sig]');
    for (var i = 0; i < cards.length; i++) {
      var rect = cards[i].getBoundingClientRect();
      if (rect.bottom > edge) { anchor = cards[i].getAttribute('data-sig'); top = rect.top; break; }
    }
    box.innerHTML = renderTurns(next, d);
    // Still held since it opened (the reader's pin): stay where the pin holds (the newest turn, or the question card's
    // top), rather than keep a card in place.
    if (body && typeof SX_PIN === 'object' && SX_PIN.body === body) { sxPinApply(body); return; }
    if (!anchor) return;
    var same = [].filter.call(box.querySelectorAll('.turn[data-sig]'), function (el) { return el.getAttribute('data-sig') === anchor; })[0];
    if (!same) return;
    if (body) body.scrollTop += same.getBoundingClientRect().top - top;
    else window.scrollBy(0, same.getBoundingClientRect().top - top);
  }

  function mergeChecklistTurn(card, old, next) {
    if (!card) return;
    var previous = old.checklist, list = next.checklist;
    var field = card.querySelector('[data-checklist]');
    if (previous && list && previous.id === list.id && previous.revision > list.revision) list = next.checklist = previous;
    if (field && list && field.getAttribute('data-checklist') === list.id && replyResultCardsOn() && validTurnChecklist(next, list)) {
      if (!field.hasAttribute('aria-busy')) paintChecklistState(field, list);
      return;
    }
    if (field || (list && replyResultCardsOn() && validTurnChecklist(next, list))) {
      var prose = card.querySelector('.sx-md');
      prose.innerHTML = list ? checklistMarkdown(next, String(next.text || '').trim()) : sxMd(next.text, next.outputLinks);
    }
  }
  // Only the session reader that supplied this reply owns its checkboxes.
  function checklistContext(control) {
    var r = state.reading, field = control.closest('fieldset[data-checklist]'), box = $('session-turns');
    if (!r || !field || !box || !box.contains(field) || !replyResultCardsOn()) return null;
    var id = field.getAttribute('data-checklist');
    var turn = r.turns.find(function (t) { return t.checklist && t.checklist.id === id; });
    if (!turn || !validTurnChecklist(turn, turn.checklist)) return null;
    return { reader: r, field: field, turn: turn, list: turn.checklist };
  }
  function paintChecklistState(field, list, saving) {
    field.querySelectorAll('[data-checklist-item]').forEach(function (input) {
      var item = list.items.find(function (i) { return i.id === input.getAttribute('data-checklist-item'); });
      if (item) input.checked = saving && item.id === saving.itemId ? saving.checked : item.checked;
    });
    field.querySelector('[data-checklist-count]').textContent = checklistCount(list);
  }
  function toggleChecklistItem(input) {
    var ctx = checklistContext(input);
    if (!ctx) { input.checked = !input.checked; return; }
    var r = ctx.reader, list = ctx.list, field = ctx.field, itemId = input.getAttribute('data-checklist-item');
    var item = list.items.find(function (i) { return i.id === itemId; }), desired = input.checked;
    var pending = r.checklistWrites || (r.checklistWrites = new Map());
    if (!item || pending.has(list.id)) { paintChecklistState(field, list, pending.get(list.id)); return; }
    pending.set(list.id, { itemId: itemId, checked: desired });
    field.setAttribute('aria-busy', 'true');
    field.querySelector('[role="status"]').textContent = 'Saving…';
    function finish(listFromMac, message, unavailable) {
      pending.delete(list.id);
      if (state.reading !== r) {
        if (state.reading && state.reading.provider === r.provider && state.reading.id === r.id) refreshTurns(r.provider, r.id);
        return;
      }
      var box = $('session-turns'), currentField = box && box.querySelector('[data-checklist="' + list.id + '"]');
      var current = r.turns.find(function (t) { return t.checklist && t.checklist.id === list.id; });
      if (!currentField || !current) return;
      if (listFromMac && listFromMac.id === list.id && validTurnChecklist(current, listFromMac) &&
          listFromMac.revision >= current.checklist.revision) current.checklist = listFromMac;
      paintChecklistState(currentField, current.checklist);
      currentField.removeAttribute('aria-busy');
      currentField.disabled = unavailable === true;
      currentField.querySelector('[role="status"]').textContent = message;
    }
    return apiAnswer(sessionPath(r.provider, r.id, '/checklists/' + list.id), {
      method: 'POST', body: { itemId: itemId, checked: desired, expectedRevision: list.revision }, timeoutMs: 15000
    }).then(function (a) {
      var latest = a.body && a.body.checklist;
      if (a.status === 200 && latest && latest.id === list.id && validTurnChecklist(ctx.turn, latest) &&
          latest.items.some(function (i) { return i.id === itemId && i.checked === desired; })) {
        finish(latest, 'Saved.');
      } else if (a.status === 409 && latest && latest.id === list.id && validTurnChecklist(ctx.turn, latest)) {
        finish(latest, 'Updated on another device. Check the latest state.');
      } else if (a.status === 404) {
        finish(null, 'This checklist is no longer available.', true);
      } else finish(null, 'Couldn’t save. Try again.');
    }, function () {
      finish(null, 'Couldn’t confirm the change. Check again.');
      if (state.reading === r) refreshTurns(r.provider, r.id);
    });
  }
  function shareChecklist(button) {
    var ctx = checklistContext(button), input = $('session-input');
    if (!ctx || !input || input.disabled || (ctx.reader.checklistWrites && ctx.reader.checklistWrites.has(ctx.list.id))) return;
    var progress = 'Checklist progress (' + checklistCount(ctx.list) + ')\n' + ctx.list.items.map(function (item) {
      return '- [' + (item.checked ? 'x' : ' ') + '] ' + item.label;
    }).join('\n');
    if (sxDockHeight() === 'focus') sxDockClick('dock-focus');
    var prior = ctx.reader.checklistDraft;
    if (prior && prior.id === ctx.list.id && input.value.endsWith(prior.text)) {
      input.value = input.value.slice(0, -prior.text.length) + progress;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    } else if (!input.value.endsWith(progress)) {
      input.value += (input.value ? '\n\n' : '') + progress;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    ctx.reader.checklistDraft = { id: ctx.list.id, text: progress };
    input.focus();
    sessionStatus('Checklist progress is in your draft. Review it and tap Send.');
  }

  // ── Ask COS (the Ask sheet's first row) ─────────────────
  // 6.99.10: the same request as the COS chat's Ask (panes/cos-chat.js submitAsk). Before, this sent `prompt` with a
  // `web_<time>` id and no generation or era, so the server refused every one (409 message_era_mismatch on a Mac with
  // a message era, else invalid_client_job_id) and a small status line was the only sign.
  function webJobId() {
    // crypto.randomUUID needs a secure context; a plain-http tailnet page is not one.
    var b = new Uint8Array(16);
    crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x + 0x100).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  var TODAY_REFERENCE = 'What Today in COS Control shows right now';
  // files: { attachmentIds, atts } from the Ask sheet's clip (askSheetFiles), or nothing.
  function askCos(prompt, statusEl, files) {
    // 6.99.12: "it shows Sent but never shows up" (Miles, 11/04). With Ask COS in Messages, the sheet hands its words to
    // that composer (panes/cos-chat.js submitAsk), so the answer streams on screen and lands as a numbered turn. The
    // request below is the fallback for a page without it; it resolves to the Messages route to open.
    var chat = window.COSWeb && window.COSWeb.cosChat;
    // Asked from Today: COS gets a short summary of what Today shows (panes/today-actions.js summary), as the Ask's
    // quoted reference, the query-jobs field for context. Asked from any other pane, nothing extra is sent.
    var context = state.pane === 'today' ? ensurePane('todayActions', 1500).then(function (m) {
      // A broken summary never costs the Ask: it goes without it, and the console says why.
      var ctx;
      try { ctx = m && m.summary ? m.summary() : ''; } catch (err) { console.error('[today] the Today summary failed; asking without it.', err); return ''; }
      // The model's summary of the sessions leads it when there is one, inside the same cap; past the cap it is left out.
      var b = typeof briefShown === 'function' ? briefShown() : null;
      var lead = b ? 'Summary of the sessions, written by a model ' + (briefMinutes(b.at) < 1 ? 'just now' : span(b.at) + ' ago') + (b.state === 'stale' ? ' (things have moved since)' : '') + ': ' + b.text : '';
      return ctx && lead && lead.length + 1 + ctx.length <= ((m && m.summaryMax) || 4000) ? lead + '\n' + ctx : ctx;
    }, function () { return ''; }) : Promise.resolve('');
    if (chat && chat.askFromSheet) {
      setStatus(statusEl, 'Sending…');
      return context.then(function (ctx) {
        var extra = files ? { attachmentIds: files.attachmentIds, atts: files.atts } : {};
        if (ctx) extra.context = ctx;
        return chat.askFromSheet(prompt, ctx || files ? extra : undefined);
      }).then(function (where) { setStatus(statusEl, ''); return where; }, function (err) {
        setStatus(statusEl, err.message, true);
        throw err;
      });
    }
    setStatus(statusEl, 'Sent. COS is answering.');
    var body = { clientJobId: webJobId(), generation: 1, query: prompt, source: 'web', activityToolMode: 'status' };
    if (files && files.attachmentIds && files.attachmentIds.length) body.attachmentIds = files.attachmentIds;
    return context.then(function (ctx) {
      if (ctx) body.reference = { query: TODAY_REFERENCE, response: ctx };
      return api('/api/query-jobs', { method: 'POST', body: body, timeoutMs: 30000 });
    }).then(function () {
      // The answer lands in Messages; refresh it there if it is open.
      var again = function () { if (state.pane === 'messages' && PANES.messages && PANES.messages.refresh) PANES.messages.refresh(); };
      setTimeout(again, 4000);
      setTimeout(function () { again(); setStatus(statusEl, ''); }, 15000);
    }).catch(function (err) {
      setStatus(statusEl, err.message, true);
      toast('Ask COS did not send: ' + err.message);
      throw err;
    });
  }
  // ── Usage ───────────────────────────────────────────────
  // Usage and COS cost are views inside Sessions, as on the Mac (ActivityWindow.swift 2306-2325);
  // an old #/usage link opens the Usage view there. Data: GET /api/usage/summary, the helper's
  // read-only session-usage and cos-usage reports (web-usage-bridge.ts). The figures follow
  // SessionUsageCore.swift: COS cost counts measured dollars (measuredUSD) and never adds
  // estimates into them, and its rows keep Control's category titles.
  function loadUsage() {
    SX.view = 'usage'; sxSave();
    navReplace('#/sessions');
  }
  function renderUsageView(force) {
    var box = $('sessions-usage'); if (!box) return;
    uLoadPrefs(); uWire();
    // 7.0.41 (U1): the plan ruler at the top of Usage (panes/plan-ruler.js). Opening reads a plan reading only when it
    // is over 10 minutes old (the server's rule); the view's Refresh asks for one over 2 minutes old.
    if (SX.view === 'usage') ensurePane('planRuler').then(function (p) { if (p) { p.open(force === true); mountPlanRuler(); } }, function () { /* Usage works without it */ });
    var stale = !SX.usage || Date.now() - SX.usageAt > 5 * 60000;
    if (SX.usage) paintUsage(true);
    else box.innerHTML = '<p class="cx-note sx-reading">' + (SX.view === 'cost' ? 'Reading what COS used.' : 'Reading local usage…') + '</p>';
    if ((!force && !stale) || SX.usageLoading) return;
    SX.usageLoading = true; paintSessionsHero();
    // The server runs the two Mac helpers side by side, each capped at 15 s (web-usage-bridge.ts), so a
    // cold read can pass the 20 s default for reads once the network is added; 30 s covers it.
    api('/api/usage/summary' + (force ? '?refresh=1' : ''), { timeoutMs: 30000 }).then(function (d) {
      SX.usage = d || {}; SX.usageAt = Date.now(); SX.usageError = ''; SX.usageLoading = false;
      paintSessionsHero(); paintUsage(true);
    }, function (err) {
      SX.usageLoading = false; SX.usageError = (err && err.message) || 'Usage did not load.';
      paintSessionsHero(); paintUsage(true);
    });
  }
  // background: a refresh or a breakpoint change, which waits while someone is using the page (uHeld). What a person
  // chose paints at once. From 860 px Usage takes the Mac's desktop layout; under it the vertical view is unchanged.
  function paintUsage(background) {
    var box = $('sessions-usage'); if (!box || SX.view === 'sessions') return;
    if (background === true && SX.view === 'usage' && uHeld()) { SX.uDeferred = true; return; }
    SX.uDeferred = false; SX.uRedraw = false;
    var wide = SX.view === 'usage' && !!SX.usage && uWide();
    SX.uWideShown = wide;
    box.classList.toggle('u-wide', wide);
    if (!wide) SX.uM = null;
    if (!SX.usage) { box.innerHTML = SX.usageError ? '<div class="cx-notice warn">' + esc(SX.usageError) + '</div>' : ''; mountPlanRuler(); return; }
    box.innerHTML = (SX.usageError ? '<div class="cx-notice warn">' + esc(SX.usageError) + '</div>' : '') +
      (SX.view === 'cost' ? cosCostHtml(SX.usage) : wide ? sessionUsageWideHtml(SX.usage) : sessionUsageHtml(SX.usage));
    if (wide) uDrawWide();
    mountPlanRuler();
  }
  // The plan ruler keeps its own element (its open state, focus and height) and is put back at the top after each paint.
  function mountPlanRuler() { var box = $('sessions-usage'); if (box && PANES.planRuler) PANES.planRuler.mount(box, SX.view === 'usage'); }

  // Numbers the way Control writes them (SessionUsagePresentation, CosCostPresentation).
  function uCurrency(v, digits) { return (Number(v) || 0).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: digits, maximumFractionDigits: digits }); }
  function uMoney(v) { v = Number(v) || 0; return v > 0 && v < 0.01 ? 'under 1¢' : uCurrency(v, v < 10 ? 2 : 0); }
  function uAtLeast(v) { return v < 0.01 ? 'at least a fraction of 1¢' : 'at least ' + uMoney(v); }
  function uDollars(v) { v = Number(v) || 0; return v > 0 && v < 1 ? '<$1' : uCurrency(v, 0); }
  function uNum(n) { return (Number(n) || 0).toLocaleString('en-US'); }
  function uShort(n) {
    n = Number(n) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(2) + 'B';
    if (n >= 1e8) return (n / 1e6).toFixed(0) + 'M';
    if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M';
    if (n >= 1e5) return (n / 1e3).toFixed(0) + 'K';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + 'K';
    return String(n);
  }
  function uShare(part, whole) { if (!(whole > 0)) return 'Unavailable'; var p = 100 * part / whole; return p > 0 && p < 0.1 ? '<0.1%' : p.toFixed(1) + '%'; }
  var U_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  function uDayWords(key) { var p = String(key || '').split('-').map(Number); return p.length === 3 && p[1] ? U_MONTHS[p[1] - 1] + ' ' + p[2] + ', ' + p[0] : String(key || ''); }

  // SessionUsagePricing.tokens, for the chart's hover card: "2.82B", "48.30M", "12.5K".
  function uTok2(n) { n = Number(n) || 0; return n >= 1e9 ? (n / 1e9).toFixed(2) + 'B' : n >= 1e6 ? (n / 1e6).toFixed(2) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'K' : String(n); }
  // spokenTokens: "78.0 billion", for the summary card's headline.
  function uSpoken(n) {
    n = Number(n) || 0;
    if (n >= 1e9) return (n / 1e9).toFixed(1) + ' billion';
    if (n >= 1e6) return (n >= 1e8 ? (n / 1e6).toFixed(0) : (n / 1e6).toFixed(1)) + ' million';
    if (n >= 1e3) return (n / 1e3).toFixed(1) + ' thousand';
    return uNum(n);
  }
  // deltaPercent: "+48.1%", "-3.2%", "0.0%"; no prior is Unavailable, never a made-up change.
  function uDelta(cur, prior) {
    if (!(prior > 0)) return 'Unavailable';
    var p = 100 * (cur - prior) / prior;
    if (Math.abs(p) < 0.05) return '0.0%';
    return (p > 0 ? '+' : '') + p.toFixed(1) + '%';
  }

  // ── Usage range math (pure: no page, no SX; server/lib/web-usage-range.test.ts runs this block) ──
  // Dates are ledger day keys (yyyy-MM-dd) in the report's time zone. A day key is a civil date, so the arithmetic
  // runs on UTC midnights and never meets a daylight-saving gap (SessionUsageDay in SessionUsageCore.swift).
  var U_CUSTOM = 'Custom dates';
  var U_PRESETS = ['Last 7 days', 'Last 30 days', 'Last 90 days', 'This month', 'Last month', 'This quarter', 'Year to date', 'Last weekend', 'All history'];
  var U_LAST = { 'Last 7 days': 7, 'Last 30 days': 30, 'Last 90 days': 90 };
  var U_MONTH_RE = /^\d{4}-\d{2}$/, U_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
  var U_WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
  // Today's date where the report was written. A zone the browser does not know falls back to the browser's own day.
  function uDayKey(tz, now) {
    var d = now || new Date();
    try {
      var parts = {};
      new Intl.DateTimeFormat('en-US', { timeZone: tz || undefined, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d)
        .forEach(function (p) { parts[p.type] = p.value; });
      if (parts.year && parts.month && parts.day) return parts.year + '-' + parts.month + '-' + parts.day;
    } catch (_e) { /* an unknown zone */ }
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
  }
  function uSerial(key) { var p = String(key).split('-').map(Number); return Math.round(Date.UTC(p[0], p[1] - 1, p[2]) / 86400000); }
  function uFromSerial(n) { return new Date(n * 86400000).toISOString().slice(0, 10); }
  function uAddDays(key, n) { return uFromSerial(uSerial(key) + n); }
  // 0 is Monday. 1970-01-01 was a Thursday.
  function uWeekday(key) { return ((uSerial(key) + 3) % 7 + 7) % 7; }
  function uValidDay(key) { return U_DAY_RE.test(String(key || '')) && uFromSerial(uSerial(key)) === key; }
  function uMonthAdd(month, n) { var p = month.split('-').map(Number), m = p[0] * 12 + (p[1] - 1) + n; return Math.floor(m / 12) + '-' + String(m % 12 + 1).padStart(2, '0'); }
  function uMonthEnd(month) { return uAddDays(uMonthAdd(month, 1) + '-01', -1); }
  function uKnownPeriod(p) { return U_PRESETS.indexOf(p) >= 0 || U_MONTH_RE.test(String(p || '')) || p === U_CUSTOM; }
  function uMonthShaped(p) { return p === 'This month' || p === 'Last month' || U_MONTH_RE.test(String(p || '')); }
  function uMonthOf(p, today) { return p === 'This month' ? today.slice(0, 7) : p === 'Last month' ? uMonthAdd(today.slice(0, 7), -1) : p; }
  // The words Control uses when a custom range is not one.
  function uCustomError(from, to) {
    if (!uValidDay(from) || !uValidDay(to)) return 'Choose a start and an end date.';
    return from > to ? 'Choose an end date on or after the start.' : '';
  }
  // The dates a period covers, [first, last]. Null is All history; false is a custom range that is not one. A month or
  // quarter covers all its dates, as Control's selectionBounds does; the calendar and the comparison stop at today.
  function uRange(period, today, from, to) {
    if (period === 'All history') return null;
    if (U_LAST[period]) return [uAddDays(today, 1 - U_LAST[period]), today];
    if (period === 'Last weekend') { var monday = uAddDays(today, -uWeekday(today)); return [uAddDays(monday, -2), uAddDays(monday, -1)]; }
    if (uMonthShaped(period)) { var m = uMonthOf(period, today); return [m + '-01', uMonthEnd(m)]; }
    if (period === 'This quarter') {
      var q = today.slice(0, 4) + '-' + String(Math.floor((Number(today.slice(5, 7)) - 1) / 3) * 3 + 1).padStart(2, '0');
      return [q + '-01', uMonthEnd(uMonthAdd(q, 2))];
    }
    if (period === 'Year to date') return [today.slice(0, 4) + '-01-01', today];
    if (period === U_CUSTOM) return uCustomError(from, to) ? false : [from, to];
    return false;
  }
  // Like-for-like windows (SessionUsageCore comparisonWindows): a month in progress against the same dates of the month
  // before, clamped to its length; a finished month against the whole month before; anything else against the same
  // number of dates just before it, counting only the dates that have happened. All history has nothing before it.
  function uCompare(period, today, from, to) {
    if (period === 'All history') return null;
    var shifted = function (a, b, span) { var n = span || (uSerial(b) - uSerial(a) + 1); return { current: [a, b], prior: [uAddDays(a, -n), uAddDays(b, -n)] }; };
    if (period === 'Last weekend') { var w = uRange(period, today); return shifted(w[0], w[1], 7); }
    if (uMonthShaped(period)) {
      var month = uMonthOf(period, today), first = month + '-01', prev = uMonthAdd(month, -1);
      if (month === today.slice(0, 7)) {
        var same = uAddDays(prev + '-01', uSerial(today) - uSerial(first)), end = uMonthEnd(prev);
        return { current: [first, today], prior: [prev + '-01', same < end ? same : end] };
      }
      return { current: [first, uMonthEnd(month)], prior: [prev + '-01', uMonthEnd(prev)] };
    }
    var r = uRange(period, today, from, to);
    if (!r || r[0] > today) return null;
    return shifted(r[0], r[1] < today ? r[1] : today);
  }
  // ‹ › on the summary card: the same length earlier or later. A month steps a month and a calendar quarter steps a
  // quarter; anything else moves by its number of days, and a step that lands on the last 7, 30 or 90 days says so.
  // Nothing steps past today, or earlier than the first day of history.
  function uStep(period, today, from, to, delta, firstDay) {
    if (period === 'All history') return null;
    var nb, next;
    if (uMonthShaped(period)) {
      var m = uMonthAdd(uMonthOf(period, today), delta);
      nb = [m + '-01', uMonthEnd(m)]; next = { period: m, from: '', to: '' };
    } else {
      var r = uRange(period, today, from, to);
      if (!r) return null;
      var quarter = /-(01|04|07|10)-01$/.test(r[0]) && r[1] === uMonthEnd(uMonthAdd(r[0].slice(0, 7), 2));
      if (quarter) { var qs = uMonthAdd(r[0].slice(0, 7), 3 * delta); nb = [qs + '-01', uMonthEnd(uMonthAdd(qs, 2))]; }
      else { var n = uSerial(r[1]) - uSerial(r[0]) + 1; nb = [uAddDays(r[0], delta * n), uAddDays(r[1], delta * n)]; }
      next = { period: U_CUSTOM, from: nb[0], to: nb[1] };
      Object.keys(U_LAST).forEach(function (p) { if (nb[1] === today && nb[0] === uAddDays(today, 1 - U_LAST[p])) next = { period: p, from: '', to: '' }; });
    }
    if (nb[0] > today) return null;
    if (delta < 0 && firstDay && nb[1] < firstDay) return null;
    return next;
  }
  // The scale a period opens on until someone picks one, so bars stay few enough to read (defaultScale, extended to the
  // ranges the web adds: a quarter by week, a long custom range or year by week or month).
  function uDefaultScale(period, today, from, to) {
    if (period === 'All history') return 'monthly';
    if (period === 'Last 90 days' || period === 'This quarter') return 'weekly';
    if (period === 'Year to date' || period === U_CUSTOM) {
      var r = uRange(period, today, from, to);
      if (!r) return 'daily';
      var n = uSerial(r[1] < today ? r[1] : today) - uSerial(r[0]) + 1;
      return n > 200 ? 'monthly' : n > 62 ? 'weekly' : 'daily';
    }
    return 'daily';
  }
  function uPeriodKey(day, scale) { return scale === 'monthly' ? day.slice(0, 7) : scale === 'weekly' ? uAddDays(day.slice(0, 10), -uWeekday(day.slice(0, 10))) : day.slice(0, 10); }
  function uPeriodStart(key) { return key.length === 7 ? key + '-01' : key; }
  function uShortDay(key) { var p = key.split('-').map(Number); return U_MONTHS[p[1] - 1].slice(0, 3) + ' ' + p[2]; }
  // dateRangeTitle: "Sep 6 – Oct 5, 2026", "Dec 29, 2025 – Jan 4, 2026", "Oct 19, 2026".
  function uDateRangeTitle(b) {
    var a = b[0], z = b[1];
    if (a === z) return uShortDay(a) + ', ' + a.slice(0, 4);
    return a.slice(0, 4) === z.slice(0, 4) ? uShortDay(a) + ' – ' + uShortDay(z) + ', ' + z.slice(0, 4) : uShortDay(a) + ', ' + a.slice(0, 4) + ' – ' + uShortDay(z) + ', ' + z.slice(0, 4);
  }
  // periodTitle: a bar's name, clamped to the selection, so a boundary week or month says which of its dates are in it.
  function uPeriodTitle(key, scale, bounds) {
    var first = uPeriodStart(key);
    var clamp = function (a, z) { return [bounds && bounds[0] > a ? bounds[0] : a, bounds && bounds[1] < z ? bounds[1] : z]; };
    if (scale === 'monthly') {
      var name = U_MONTHS[Number(first.slice(5, 7)) - 1] + ' ' + first.slice(0, 4), end = uMonthEnd(first.slice(0, 7)), c = clamp(first, end);
      return (c[0] === first && c[1] === end) || c[0] > c[1] ? name : name + ' (' + uShortDay(c[0]) + ' – ' + uShortDay(c[1]) + ')';
    }
    if (scale === 'weekly') {
      var sunday = uAddDays(first, 6), w = clamp(first, sunday);
      return (w[0] === first && w[1] === sunday) || w[0] > w[1] ? 'Week of ' + uDateRangeTitle([first, sunday]) : uDateRangeTitle(w) + ' (partial week)';
    }
    return U_WEEKDAYS[uWeekday(first)] + ', ' + uShortDay(first) + ', ' + first.slice(0, 4);
  }
  // The label on the period button: the preset's words, "October 2026", or a custom range's dates.
  function uRangeTitle(period, from, to) {
    if (period === U_CUSTOM) return uCustomError(from, to) ? 'Custom dates' : uDateRangeTitle([from, to]);
    if (U_MONTH_RE.test(period)) return U_MONTHS[Number(period.slice(5)) - 1] + ' ' + period.slice(0, 4);
    return period;
  }
  // partialPeriods: the first and last week or month that the selection or today cuts short.
  function uPartialPeriods(keys, scale, firstDay, lastDay) {
    var out = {};
    if (scale === 'daily' || !firstDay) return out;
    keys.forEach(function (k) {
      var s = uPeriodStart(k), e = scale === 'weekly' ? uAddDays(s, 6) : uMonthEnd(s.slice(0, 7));
      if (s < firstDay || e > lastDay) out[k] = true;
    });
    return out;
  }
  // axisKeys: at most about seven labels, from the first period, never the last (it would run off the edge).
  function uAxisKeys(keys) {
    if (keys.length <= 7) return keys.slice();
    var step = Math.ceil(keys.length / 7), out = [];
    for (var i = 0; i < keys.length - 1; i += step) out.push(keys[i]);
    return out;
  }
  function uAxisLabel(key) {
    var s = uPeriodStart(key), m = U_MONTHS[Number(s.slice(5, 7)) - 1].slice(0, 3);
    return key.length === 7 ? (s.slice(5, 7) === '01' ? m + ' ' + s.slice(0, 4) : m) : m + ' ' + Number(s.slice(8, 10));
  }
  // niceAxisTop: four even steps that land on round numbers.
  function uNiceTop(peak) {
    if (!(peak > 0) || !isFinite(peak)) return 1;
    var target = peak * 1.04, mag = Math.pow(10, Math.floor(Math.log10(target)));
    var steps = [1, 1.2, 1.6, 2, 2.4, 3.2, 4, 6, 8, 10];
    for (var i = 0; i < steps.length; i++) if (steps[i] * mag >= target) return steps[i] * mag;
    return 10 * mag;
  }
  // ── end of usage range math ──

  // ── Usage view (SessionUsageView.swift 329-445) ──
  var U_PERIODS = ['Last 7 days', 'Last 30 days', 'Last 90 days', 'Last weekend', 'All history'];
  function uToolName(p) { return p === 'Anthropic' ? 'Claude Code' : p === 'OpenAI' ? 'Codex' : p === 'Cursor' ? 'Cursor' : 'Codex (' + p + ')'; }
  // "claude-opus-5-5" reads "Opus 5.5"; an unknown id stays recognizable.
  function uModelName(id) {
    var name = String(id || '').replace(/-\d{8}$/, '');
    if (name.indexOf('cursor-') === 0) name = name.slice(7);
    var parts = name.split('-');
    if (parts.length < 2) return name;
    var isVersion = function (s) { return /^[\d.]+$/.test(s); };
    var cap = function (s) { return s ? s.charAt(0).toUpperCase() + s.slice(1) : s; };
    if (parts[0] === 'claude') {
      parts.shift();
      if (parts.length > 1 && isVersion(parts[0])) { var t = parts[0]; parts[0] = parts[1]; parts[1] = t; }
      var family = parts.shift(), version = [];
      while (parts.length && isVersion(parts[0])) version.push(parts.shift());
      return [cap(family)].concat(version.length ? [version.join('.')] : []).concat(parts).join(' ');
    }
    if (parts[0] === 'gpt') return ['GPT-' + parts[1]].concat(parts.slice(2).map(function (p, i) { return i === 0 ? cap(p) : p; })).join(' ');
    return [cap(parts[0])].concat(parts.slice(1)).join(' ');
  }
  function uTotals(rows) {
    var t = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, events: 0, priced: 0, usd: 0 };
    rows.forEach(function (b) {
      var c = b.counts || {};
      t.input += Number(c.input) || 0; t.output += Number(c.output) || 0; t.cacheRead += Number(c.cacheRead) || 0; t.cacheWrite += Number(c.cacheWrite) || 0;
      t.events += Number(b.events) || 0; t.priced += Number(b.pricedEvents) || 0; t.usd += Number(b.estimatedUSD) || 0;
    });
    t.fresh = t.input + t.output + t.cacheWrite;
    t.all = t.fresh + t.cacheRead;
    return t;
  }
  function uCostCell(t) { return t.priced > 0 ? uDollars(t.usd) + (t.priced < t.events ? '+' : '') : 'No price'; }
  function uGroup(rows, keyFn) {
    var by = {}, order = [];
    rows.forEach(function (b) { var k = keyFn(b); if (!by[k]) { by[k] = []; order.push(k); } by[k].push(b); });
    return order.map(function (k) { return { key: k, rows: by[k], t: uTotals(by[k]) }; });
  }
  function uHistoryTime(date) {
    return date.toDateString() === new Date().toDateString() ? clock(date) :
      date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' · ' + clock(date);
  }
  function uSelect(id, label, value, options) {
    return '<select id="' + id + '" class="field sx-select" aria-label="' + label + '">' + options.map(function (o) {
      return '<option value="' + esc(o[0]) + '"' + (o[0] === value ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
    }).join('') + '</select>';
  }
  function sessionUsageHtml(d) {
    var su = d.sessionUsage;
    var how = '<details class="sx-how"><summary>How this is counted</summary>' + uHowLines(su).map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') + '</details>';
    if (!su) return '<div class="sx-uempty">' + esc('Usage has not been read yet. Refresh reads Claude Code and Codex logs on this Mac.') + '</div>' + how;
    var tz = su.timeZone || '';
    var buckets = (Array.isArray(su.buckets) ? su.buckets : []).filter(function (b) { return b && typeof b.day === 'string'; });
    var pending = [];
    if (Number(su.pendingFiles) > 0) pending.push('Reading older history: ' + su.pendingFiles + ' files remaining. Totals will grow until it finishes.');
    if (su.cursorFeed && su.cursorFeed.pending === true && su.cursorFeed.message) pending.push(su.cursorFeed.message + ' Totals will grow until it finishes.');
    var pendingHtml = pending.map(function (n) { return '<p class="cx-note sx-unote">' + esc(n) + '</p>'; }).join('');
    if (!buckets.length) return '<div class="sx-uempty">' + esc('No usage recorded yet. Claude Code and Codex sessions on this Mac appear here once their logs are read. A missing tool is not zero usage.') + pendingHtml + '</div>' + how;

    var months = []; buckets.forEach(function (b) { var m = b.day.slice(0, 7); if (months.indexOf(m) < 0) months.push(m); });
    months.sort().reverse();
    var periods = U_PERIODS.concat(months.slice(0, 12));
    // A range picked on the wide layout (This quarter, a custom range) stays when the phone folds; Custom dates sits
    // before All history, as on the Mac.
    if (!uKnownPeriod(SX.uPeriod) || (SX.uPeriod === U_CUSTOM && uCustomError(SX.uFrom, SX.uTo))) SX.uPeriod = 'Last 30 days';
    if (SX.uPeriod !== U_CUSTOM && periods.indexOf(SX.uPeriod) < 0) periods.splice(4, 0, SX.uPeriod);
    periods.splice(periods.indexOf('All history'), 0, U_CUSTOM);
    var bounds = uRange(SX.uPeriod, uDayKey(tz), SX.uFrom, SX.uTo);
    var inPeriod = bounds === null ? buckets : bounds ? buckets.filter(function (b) { return b.day >= bounds[0] && b.day <= bounds[1]; }) : [];
    var tools = uGroup(buckets, function (b) { return b.provider; }).sort(function (a, b) { return b.t.all - a.t.all; }).map(function (g) { return g.key; });
    if (SX.uTool !== 'All tools' && tools.indexOf(SX.uTool) < 0) SX.uTool = 'All tools';
    var forTool = buckets.filter(function (b) { return SX.uTool === 'All tools' || b.provider === SX.uTool; });
    var models = uGroup(forTool, function (b) { return b.model; }).sort(function (a, b) { return b.t.all - a.t.all; }).map(function (g) { return g.key; });
    if (SX.uModel !== 'All models' && models.indexOf(SX.uModel) < 0) SX.uModel = 'All models';
    var selected = inPeriod.filter(function (b) { return (SX.uTool === 'All tools' || b.provider === SX.uTool) && (SX.uModel === 'All models' || b.model === SX.uModel); });
    var hasFilter = SX.uTool !== 'All tools' || SX.uModel !== 'All models';
    var updated = toDate(su.updatedAt);

    var html = '<div class="sx-ufilters">' +
      uSelect('usage-period', 'Period', SX.uPeriod, periods.map(function (p) { return [p, p === U_CUSTOM ? (SX.uPeriod === U_CUSTOM ? uRangeTitle(p, SX.uFrom, SX.uTo) : p) : /^\d{4}-\d{2}$/.test(p) ? U_MONTHS[Number(p.slice(5)) - 1] + ' ' + p.slice(0, 4) : p]; })) +
      (SX.uPeriod === U_CUSTOM ? '<button type="button" class="sx-link" data-sx="usage-range">Change dates</button>' : '') +
      uSelect('usage-tool', 'Tool', SX.uTool, [['All tools', 'All tools']].concat(tools.map(function (p) { return [p, uToolName(p)]; }))) +
      uSelect('usage-model', 'Model', SX.uModel, [['All models', 'All models']].concat(models.map(function (m) { return [m, uModelName(m)]; }))) +
      (hasFilter ? '<button type="button" class="sx-link" data-sx="usage-clear">Clear filters</button>' : '') +
      (updated ? '<span class="sx-fresh">History updated ' + esc(uHistoryTime(updated)) + '</span>' : '') +
      '</div>' + pendingHtml;
    if (!selected.length) return html + '<div class="sx-uempty">No recorded usage for this selection. A missing tool is not zero usage.</div>' + uFooter(su, selected) + how;

    var t = uTotals(selected);
    var days = uGroup(selected, function (b) { return b.day; });
    var pricedDays = days.filter(function (g) { return g.t.priced > 0; });
    var perDay = pricedDays.length ? uDollars(pricedDays.reduce(function (s, g) { return s + g.t.usd; }, 0) / pricedDays.length) + (pricedDays.some(function (g) { return g.t.priced < g.t.events; }) ? '+' : '') : 'No price';
    var figures = [
      ['API value', uCostCell(t), '', 'What these tokens would cost at standard API rates. Not your subscription bill.'],
      ['New tokens', uShort(t.fresh), '', 'Input, output and cache writes.'],
      ['All tokens', uShort(t.all), uShare(t.cacheRead, t.all) + ' read again from cache', 'New tokens plus context read again from cache.'],
      ['API value a day', perDay, days.length + ' ' + (days.length === 1 ? 'day' : 'days') + ' with usage', 'Average across days with a price. Days without logs or a price are left out, not counted as zero.']
    ];
    html += '<div class="sx-figures">' + figures.map(function (f, i) {
      return '<div class="sx-figure' + (i === 0 ? ' lead' : '') + '" title="' + esc(f[3]) + '"><b>' + esc(f[1]) + '</b><span class="sx-figure-title">' + esc(f[0]) + '</span>' + (f[2] ? '<span class="sx-figure-note">' + esc(f[2]) + '</span>' : '') + '</div>';
    }).join('') + '</div>';

    // By tool and model, largest first.
    var byModel = uGroup(selected, function (b) { return b.provider + '|' + b.model; }).sort(function (a, b) { return b.t.all - a.t.all; });
    html += '<h3 class="sx-uhead">By tool and model</h3><div class="sx-table sx-utable"><table><thead><tr><th>Model</th><th>Tool</th><th class="num hp">New tokens</th><th class="num">All tokens</th><th class="num">API value</th></tr></thead><tbody>' +
      byModel.map(function (g) {
        var b = g.rows[0];
        return '<tr><td title="' + esc(b.model) + '">' + esc(uModelName(b.model)) + '</td><td>' + esc(uToolName(b.provider)) + '</td><td class="num hp">' + uShort(g.t.fresh) + '</td><td class="num">' + uShort(g.t.all) + '</td><td class="num">' + esc(uCostCell(g.t)) + '</td></tr>';
      }).join('') + '</tbody></table></div>';

    // Day by day, newest first, with a bar for the day's new tokens.
    var dayRows = days.slice().sort(function (a, b) { return a.key < b.key ? 1 : -1; }).slice(0, 45);
    var peak = dayRows.reduce(function (m, g) { return Math.max(m, g.t.fresh); }, 0) || 1;
    html += '<h3 class="sx-uhead">Day by day</h3><div class="cx-list sx-days">' + dayRows.map(function (g) {
      var p = g.key.split('-').map(Number);
      var label = new Date(Date.UTC(p[0], p[1] - 1, p[2])).toLocaleDateString('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
      return '<div class="sx-day"><span class="sx-day-date">' + esc(label) + '</span><span class="sx-day-bar" aria-hidden="true"><span style="width:' + Math.max(1, Math.round(100 * g.t.fresh / peak)) + '%"></span></span>' +
        '<span class="sx-day-tok">' + uShort(g.t.fresh) + '</span><span class="sx-day-usd">' + esc(uCostCell(g.t)) + '</span></div>';
    }).join('') + '</div>' + (days.length > dayRows.length ? '<p class="cx-note">The newest ' + dayRows.length + ' of ' + days.length + ' days.</p>' : '');
    return html + uFooter(su, selected) + how;
  }
  function uFooter(su, selected) {
    var bits = ['Read from ' + uNum(su.filesIndexed) + ' log files on this Mac.'];
    if (Number(su.unreadableFiles) > 0) bits.push(uNum(su.unreadableFiles) + ' could not be read.');
    var missing = {}, unpriced = 0;
    selected.forEach(function (b) { var gap = (Number(b.events) || 0) - (Number(b.pricedEvents) || 0); if (gap > 0) { unpriced += gap; var n = uModelName(b.model); missing[n] = (missing[n] || 0) + gap; } });
    if (unpriced > 0) {
      var names = Object.keys(missing).sort(function (a, b) { return missing[b] - missing[a] || (a < b ? -1 : 1); });
      bits.push('A + means a figure leaves out ' + uNum(unpriced) + ' records with no verified price: ' + names.slice(0, 2).join(' and ') + (names.length > 2 ? ' and ' + (names.length - 2) + ' more' : '') + '.');
    }
    return '<p class="sx-ufoot">' + bits.map(esc).join(' ') + '</p>';
  }
  function uHowLines(su) {
    var lines = ['While COS Control is running it refreshes every five minutes. Pausing keeps existing history. Only counts, dates, model names and file checkpoints are stored. Local logs are never uploaded.'];
    if (su) {
      (su.coverage || []).forEach(function (c) { if (typeof c === 'string') lines.push(c); });
      var gaps = (Number(su.unreadableFiles) || 0) + (Number(su.malformedRows) || 0) + (Number(su.missingBaselineEvents) || 0);
      if (gaps > 0) lines.push('Gaps: ' + (su.unreadableFiles || 0) + ' unreadable files or oversized rows, ' + (su.malformedRows || 0) + ' malformed rows, ' + (su.missingBaselineEvents || 0) + ' missing usage baselines. Totals reflect what could be read.');
      lines.push('Calendar dates in ' + (su.timeZone || 'this Mac’s time zone') + '. Days without logs are missing, not zero. Weeks run Monday to Sunday, and the first and last week or month of a period can be partial.');
    }
    lines.push('New tokens are input, output and cache writes. Output includes reasoning. Cache reads are repeated context, not cache savings.');
    var checked = su && /^\d{4}-\d{2}-\d{2}/.test(String(su.pricingVersion || '')) ? uDayWords(String(su.pricingVersion).slice(0, 10)) : 'October 25, 2026';
    lines.push('API value is the standard API rate, checked ' + checked + ' and applied to all dates. It leaves out discounts, speed tiers, tools and taxes, and it is not your subscription bill. Cursor’s value is the per-request cost Cursor reports.');
    lines.push('Token share is not your plan allowance. It compares recorded tokens in this selection; providers calculate subscription limits separately.');
    return lines;
  }


  // ── Usage, wide (860 px and up): the Mac's desktop layout (SessionUsageView body, SessionUsageSplitLayout) ──
  // Figures, then the chart beside the summary card, then the day-by-day calendar, the Tool and model table and the
  // daily breakdown. Under 860 px the vertical view above stays as it was. The chart and calendar draw after the HTML
  // lands, at the width they get, and redraw only on their own: a hover, a tap or a refresh never rebuilds a control
  // under a finger (uHeld).
  var U_WIDE_MQ = '(min-width: 860px)';
  function uWide() { try { return !!(window.matchMedia && window.matchMedia(U_WIDE_MQ).matches); } catch (_e) { return false; } }
  var U_MEASURES = [['all', 'All tokens'], ['new', 'New tokens'], ['value', 'API value']];
  var U_SERIES = [['tool', 'tool'], ['model', 'model'], ['type', 'token type']];
  var U_SCALES = [['daily', 'day'], ['weekly', 'week'], ['monthly', 'month']];
  var U_COLUMNS = [
    ['records', 'Records', 'Usage records, about one for each model response.'],
    ['cacheReads', 'Cache reads', 'How much of all tokens was context read again from cache.'],
    ['perMillion', 'Per 1M new', 'API value for each million new tokens, counting only rows where every record has a price.'],
    ['lastUsed', 'Last used', 'The last day with a record in this selection.']
  ];
  var U_COLS_KEY = 'cos_web_usage_columns';
  // SessionUsageChart.seriesColor and rankedColors. The values live in sessions.css as --u-* tokens.
  var U_RANKED = ['var(--u-gold)', 'var(--u-codex)', 'var(--u-output)', 'var(--u-input)', 'var(--u-purple)', 'var(--u-brown)'];
  var U_HASHED = ['var(--u-blue)', 'var(--u-green)', 'var(--u-pink)', 'var(--u-indigo)', 'var(--u-tan)'];
  function uSeriesColor(name) {
    switch (name) {
      case 'Claude Code': return 'var(--u-gold)';
      case 'Codex': return 'var(--u-codex)';
      case 'Cursor': return 'var(--u-cursor)';
      case 'Codex (Ollama)': return 'var(--u-purple)';
      case 'Input': return 'var(--u-input)';
      case 'Output': return 'var(--u-output)';
      case 'Read from cache': return 'var(--u-read)';
      case 'Written to cache': return 'var(--u-purple)';
      case 'Other models': return 'var(--u-gray)';
    }
    var h = 0, bytes = new TextEncoder().encode(String(name));
    for (var i = 0; i < bytes.length; i++) h = (h * 31 + bytes[i]) % U_HASHED.length;
    return U_HASHED[h];
  }

  // SessionUsagePricing.rate and categoryUSD (SessionUsageCore.swift 98-170, rates checked 2026-10-25): the stored
  // value of a fully priced row split across its token types, reconciling to it. Partly priced rows and Cursor are not
  // split, and the card says so instead of inventing the difference.
  var U_RATES_ANTHROPIC = {
    'claude-opus-5-5': [4, 20, 0.2], 'claude-sonnet-5-5': [2, 10, 0.1],
    'claude-fable-5-1': [10, 50, 0.25], 'claude-mythos-5-1': [10, 50, 0.25], 'claude-fable-5': [10, 50, 1], 'claude-mythos-5': [10, 50, 1],
    'claude-opus-5': [5, 25, 0.5], 'claude-opus-4-8': [5, 25, 0.5], 'claude-opus-4-7': [5, 25, 0.5], 'claude-opus-4-6': [5, 25, 0.5], 'claude-opus-4-5': [5, 25, 0.5],
    'claude-opus-4-1': [15, 75, 1.5], 'claude-opus-4': [15, 75, 1.5], 'claude-sonnet-5': [2, 10, 0.2],
    'claude-sonnet-4-6': [3, 15, 0.3], 'claude-sonnet-4-5': [3, 15, 0.3], 'claude-sonnet-4': [3, 15, 0.3],
    'claude-haiku-4-5': [1, 5, 0.1], 'claude-3-5-haiku': [0.8, 4, 0.08]
  };
  var U_RATES_OPENAI = { 'gpt-6.1-sol': [2, 10, 0.1, 2.5, 5], 'gpt-6-astra': [10, 50, 1, 12.5, 25], 'gpt-6-luna': [0.1, 0.5, 0.01, 0.125, 0.25], 'gpt-5.3-codex': [1.75, 14, 0.175, 0, 0] };
  function uRate(provider, model, prompt) {
    var name = String(model || '').replace(/-\d{8}$/, ''), t;
    if (provider === 'Anthropic') {
      t = name === 'claude-haiku-5-5' ? (prompt > 100000 ? [0.5, 2.5, 0.05] : [0.1, 0.5, 0.01]) : U_RATES_ANTHROPIC[name];
      return t ? { input: t[0], output: t[1], read: t[2], write5: t[0] * 1.25, write1h: t[0] * 2 } : null;
    }
    t = provider === 'OpenAI' ? U_RATES_OPENAI[name] : null;
    return t ? { input: t[0], output: t[1], read: t[2], write5: t[3], write1h: t[4] } : null;
  }
  function uCategoryUSD(b) {
    var c = b.counts || {}, events = Number(b.events) || 0, usd = Number(b.estimatedUSD) || 0;
    if (!(events > 0) || Number(b.pricedEvents) !== events || !(usd > 0)) return null;
    var r = uRate(b.provider, b.model, 0);
    if (!r) return null;
    var write = Number(c.cacheWrite) || 0;
    var inU = (Number(c.input) || 0) * r.input / 1e6, outU = (Number(c.output) || 0) * r.output / 1e6, readU = (Number(c.cacheRead) || 0) * r.read / 1e6;
    var w5 = write * r.write5 / 1e6, nonWrite = inU + outU + readU;
    // One-hour cache writes raise only cacheWrite, never past every write at the one-hour rate.
    if (b.provider === 'Anthropic' && write > 0 && String(b.model).indexOf('claude-haiku-5-5') !== 0) {
      var rem = usd - nonWrite, cap = write * r.write1h / 1e6;
      if (rem >= w5 * 0.999 && rem <= cap * 1.001) return { input: inU, output: outU, cacheRead: readU, cacheWrite: Math.max(0, rem) };
    }
    var base = nonWrite + w5;
    if (!(base > 0)) return null;
    var s = usd / base;
    return { input: inU * s, output: outU * s, cacheRead: readU * s, cacheWrite: Math.max(0, usd - inU * s - outU * s - readU * s) };
  }
  function uCostSplit(rows) {
    var sp = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, priced: 0, unsplit: 0 };
    rows.forEach(function (b) {
      if (!(Number(b.pricedEvents) > 0)) return;
      sp.priced += Number(b.estimatedUSD) || 0;
      var c = uCategoryUSD(b);
      if (!c) { sp.unsplit += Number(b.events) || 0; return; }
      sp.input += c.input; sp.output += c.output; sp.cacheRead += c.cacheRead; sp.cacheWrite += c.cacheWrite;
    });
    sp.split = sp.input + sp.output + sp.cacheRead + sp.cacheWrite;
    return sp;
  }
  // tokenMix: always the four disjoint types, so the strips, the card's rows and the chart describe the same set.
  function uTokenMix(t, excl, rows) {
    var c = uCostSplit(rows);
    return [
      { id: 'Input', count: t.input, usd: c.input },
      { id: 'Output', count: t.output, usd: c.output },
      { id: 'Read from cache', count: t.cacheRead, usd: c.cacheRead, excluded: excl },
      { id: 'Written to cache', count: t.cacheWrite, usd: c.cacheWrite }
    ];
  }
  function uMeasured(t, excl) { return excl ? t.fresh : t.all; }
  // summarize: one total per key, largest first by the measured tokens, ties by name.
  function uSummaries(rows, keyFn, excl) {
    return uGroup(rows, keyFn).sort(function (a, b) { var x = uMeasured(a.t, excl), y = uMeasured(b.t, excl); return x === y ? (a.key < b.key ? -1 : 1) : y - x; });
  }
  function uCostLabel2(t) { return t.priced > 0 ? uCurrency(t.usd, 2) + (t.priced < t.events ? '+' : '') : 'No price'; }
  function uSumCost(t) { return t.priced > 0 ? uDollars(t.usd) + (t.priced < t.events ? '+' : '') : 'No price'; }
  // peakDay: the highest day by the chart's measure; API value ranks only days with a price. Ties go to the earlier date.
  function uPeakDay(rows, cost, excl) {
    var best = null;
    uGroup(rows, function (b) { return b.day; }).forEach(function (g) {
      if (cost && !(g.t.priced > 0)) return;
      var v = cost ? g.t.usd : uMeasured(g.t, excl);
      if (!best || v > best.v || (v === best.v && g.key < best.g.key)) best = { g: g, v: v };
    });
    return best && best.g;
  }
  // comparePeriod: the selection against the window before it, for the same tool and model.
  function uComparePeriod(M, cost, excl) {
    var t = uTotals(M.selected), out = { peak: uPeakDay(M.selected, cost, excl), prior: null, has: false, partialPrior: false, costPartial: false, tok: 'Unavailable', usd: 'Unavailable' };
    var w = uCompare(M.period, M.today, SX.uFrom, SX.uTo);
    if (!w) return out;
    out.prior = w.prior;
    var priorRows = M.matching.filter(function (b) { return b.day >= w.prior[0] && b.day <= w.prior[1]; });
    // Each tool in view must reach back that far, or a mostly empty window would read as a real baseline.
    var provs = {}; M.selected.forEach(function (b) { provs[b.provider] = true; });
    var names = Object.keys(provs);
    out.partialPrior = !names.length || names.some(function (p) { var first = M.firstByProvider[p]; return !first || first > w.prior[0]; });
    var pt = uTotals(priorRows);
    out.has = priorRows.length > 0;
    out.tok = out.has ? uDelta(uMeasured(t, excl), uMeasured(pt, excl)) : 'Unavailable';
    out.usd = out.has && t.priced > 0 && pt.priced > 0 ? uDelta(t.usd, pt.usd) : 'Unavailable';
    out.costPartial = t.priced < t.events || pt.priced < pt.events;
    return out;
  }
  function uPriorNote(delta, c, pricedOnly) {
    if (!c.has || c.partialPrior || delta === 'Unavailable') return '';
    return delta + ' on the period before' + (pricedOnly ? ', priced records' : '');
  }
  // The selection the wide view draws. Built once per paint; a hover or a tap reads it and never rebuilds it.
  function uWideModel(d) {
    var su = d.sessionUsage, tz = su.timeZone || '', today = uDayKey(tz);
    var buckets = (Array.isArray(su.buckets) ? su.buckets : []).filter(function (b) { return b && typeof b.day === 'string' && uValidDay(b.day.slice(0, 10)); });
    var M = { su: su, tz: tz, today: today, buckets: buckets, firstByProvider: {} };
    if (!buckets.length) return M;
    buckets.forEach(function (b) { var f = M.firstByProvider[b.provider]; if (!f || b.day < f) M.firstByProvider[b.provider] = b.day; if (!M.firstDay || b.day < M.firstDay) M.firstDay = b.day; });
    var months = []; buckets.forEach(function (b) { var m = b.day.slice(0, 7); if (months.indexOf(m) < 0) months.push(m); });
    M.months = months.sort().reverse();
    if (!uKnownPeriod(SX.uPeriod) || (SX.uPeriod === U_CUSTOM && uCustomError(SX.uFrom, SX.uTo))) SX.uPeriod = 'Last 30 days';
    M.period = SX.uPeriod;
    M.bounds = uRange(M.period, today, SX.uFrom, SX.uTo);
    var inPeriod = M.bounds ? buckets.filter(function (b) { return b.day >= M.bounds[0] && b.day <= M.bounds[1]; }) : buckets;
    M.tools = uGroup(buckets, function (b) { return b.provider; }).sort(function (a, b) { return b.t.all - a.t.all; }).map(function (g) { return g.key; });
    if (SX.uTool !== 'All tools' && M.tools.indexOf(SX.uTool) < 0) SX.uTool = 'All tools';
    var forTool = buckets.filter(function (b) { return SX.uTool === 'All tools' || b.provider === SX.uTool; });
    M.models = uGroup(forTool, function (b) { return b.model; }).sort(function (a, b) { return b.t.all - a.t.all; }).map(function (g) { return g.key; });
    if (SX.uModel !== 'All models' && M.models.indexOf(SX.uModel) < 0) SX.uModel = 'All models';
    var inSlice = function (b) { return (SX.uTool === 'All tools' || b.provider === SX.uTool) && (SX.uModel === 'All models' || b.model === SX.uModel); };
    M.matching = buckets.filter(inSlice);
    M.selected = inPeriod.filter(inSlice);
    M.hasFilter = SX.uTool !== 'All tools' || SX.uModel !== 'All models';
    M.cost = SX.uMeasure === 'value'; M.excl = SX.uMeasure === 'new';
    M.series = SX.uSeries;
    M.scale = uScale(M);
    if (!M.selected.length) return M;

    // Bars: one per period with records. Slots run continuously from the first to the last, so a gap shows as a gap.
    M.keyOf = {}; M.keySet = {};
    M.selected.forEach(function (b) { if (!M.keyOf[b.day]) { M.keyOf[b.day] = uPeriodKey(b.day, M.scale); M.keySet[M.keyOf[b.day]] = true; } });
    M.keys = Object.keys(M.keySet).sort();
    M.slots = [];
    for (var k = M.keys[0]; k <= M.keys[M.keys.length - 1];) {
      M.slots.push(k);
      k = M.scale === 'monthly' ? uMonthAdd(k, 1) : uAddDays(k, M.scale === 'weekly' ? 7 : 1);
    }
    var firstSel = M.selected.reduce(function (m, b) { return !m || b.day < m ? b.day : m; }, '');
    var lo = M.bounds && M.bounds[0] > firstSel ? M.bounds[0] : firstSel, hi = M.bounds && M.bounds[1] < today ? M.bounds[1] : today;
    M.partial = uPartialPeriods(M.keys, M.scale, lo, hi);
    M.inspect = uInspected(M);

    // The six largest models by the measured tokens. The chart and the card name the same six.
    var top = {}, rank = {};
    uSummaries(M.selected, function (b) { return b.model; }, M.excl).slice(0, 6).forEach(function (g, i) { top[g.key] = true; rank[uModelName(g.key)] = U_RANKED[i]; });
    M.rankColor = rank;
    var groups = {};
    M.selected.forEach(function (b) { var key = M.keyOf[b.day]; (groups[key] = groups[key] || []).push(b); });
    M.points = [];
    Object.keys(groups).forEach(function (key) {
      var g = groups[key];
      if (M.series === 'type') {
        var gt = uTotals(g);
        uTokenMix(gt, M.excl, g).forEach(function (c) { if (M.cost || !c.excluded) M.points.push({ key: key, series: c.id, tokens: c.count, usd: c.usd, priced: gt.priced, events: gt.events }); });
        return;
      }
      var by = {};
      g.forEach(function (b) { var s = M.series === 'tool' ? uToolName(b.provider) : top[b.model] ? uModelName(b.model) : 'Other models'; (by[s] = by[s] || []).push(b); });
      Object.keys(by).forEach(function (s) { var st = uTotals(by[s]); M.points.push({ key: key, series: s, tokens: uMeasured(st, M.excl), usd: st.usd, priced: st.priced, events: st.events }); });
    });
    // The largest series sits at the bottom of every stack, and the legend and colours read the same order.
    var totals = {};
    M.points.forEach(function (p) { totals[p.series] = (totals[p.series] || 0) + (M.cost ? p.usd : p.tokens); });
    M.order = Object.keys(totals).sort(function (a, b) { return totals[a] === totals[b] ? (a < b ? -1 : 1) : totals[b] - totals[a]; });
    M.color = function (name) { return M.series === 'model' ? (rank[name] || 'var(--u-gray)') : uSeriesColor(name); };
    M.plotted = function (p) { return M.cost ? p.usd : p.tokens / 1e6; };
    M.figure = function (p) { return !M.cost || p.priced > 0; };
    M.average = uChartAverage(M);
    if (M.cost && M.selected.every(function (b) { return !(Number(b.pricedEvents) > 0); })) M.noChart = 'No verified prices for this selection.';
    else if (M.cost && M.series === 'type' && !(uCostSplit(M.selected).split > 0)) M.noChart = 'This cost cannot be split by token type. Cursor reports one cost per request.';
    M.compare = uComparePeriod(M, M.cost, M.excl);
    M.weeks = uCalendarWeeks(M);
    return M;
  }
  // The scale in use: a day jump (Busiest day, a calendar square) shows days until the whole period comes back.
  function uScale(M) { return SX.uDayJump ? 'daily' : SX.uScale || uDefaultScale(M.period, M.today, SX.uFrom, SX.uTo); }
  function uInspected(M) { return SX.uInspect && SX.uInspect.scale === M.scale && M.keySet && M.keySet[SX.uInspect.key] ? SX.uInspect.key : null; }
  // chartAverage: the typical bar, leaving out partial ones and, for value, bars with no price. Lines draw none, and
  // under four full periods an average says nothing a glance does not.
  function uChartAverage(M) {
    if (SX.uLines) return null;
    var totals = {};
    M.points.forEach(function (p) { if (M.figure(p)) totals[p.key] = (totals[p.key] || 0) + M.plotted(p); });
    var full = Object.keys(totals).filter(function (k) { return !M.partial[k]; }).map(function (k) { return totals[k]; });
    return full.length >= 4 ? full.reduce(function (s, v) { return s + v; }, 0) / full.length : null;
  }
  function uDayValue(M, t) { return M.cost ? t.usd : uMeasured(t, M.excl); }
  function uDayFigure(M, v) { return M.cost ? uDollars(v) : uShort(v); }
  // calendarWeeks: Monday-to-Sunday columns over the selection, through today. A day outside it stays blank; a day in
  // it with no records has no logs, which is not zero.
  function uCalendarWeeks(M) {
    var lower = M.bounds ? M.bounds[0] : M.firstDay, upper = M.bounds && M.bounds[1] < M.today ? M.bounds[1] : M.today;
    if (!lower || lower > upper) return [];
    var days = {}; uGroup(M.selected, function (b) { return b.day; }).forEach(function (g) { days[g.key] = g; });
    var weeks = [], spans = uSerial(upper) - uSerial(lower) > 366;
    for (var monday = uAddDays(lower, -uWeekday(lower)); monday <= upper; monday = uAddDays(monday, 7)) {
      var first = monday < lower ? lower : monday;
      var label = U_MONTHS[Number(first.slice(5, 7)) - 1].slice(0, 3) + (spans && (!weeks.length || first.slice(5, 7) === '01') ? ' ' + first.slice(0, 4) : '');
      var prev = weeks.length ? weeks[weeks.length - 1].days.filter(function (x) { return x.inRange; })[0] : null;
      var cells = [];
      for (var i = 0; i < 7; i++) { var day = uAddDays(monday, i); cells.push({ id: day, inRange: day >= lower && day <= upper, sum: days[day] || null }); }
      weeks.push({ id: monday, label: prev && prev.id.slice(5, 7) === first.slice(5, 7) ? null : label, days: cells });
    }
    // A stub first column would run its label into the next month's.
    if (weeks.length > 1 && weeks[1].label && weeks[0].days.filter(function (x) { return x.inRange; }).length < 4) weeks[0].label = null;
    return weeks;
  }
  // calendarFit: the most recent weeks that fit at 4 px a square or more, with month labels that do not touch.
  function uCalendarFit(all, width) {
    var spacing = all.length > 52 ? 1 : 3;
    if (!(width > 0) || !all.length) return { weeks: all, spacing: spacing, numbers: false };
    var fits = Math.max(1, Math.floor((width + spacing) / (4 + spacing)));
    var weeks = all.slice(-fits).map(function (w) { return { id: w.id, label: w.label, days: w.days }; });
    if (weeks.length < all.length) {
      var f = weeks[0].days.filter(function (x) { return x.inRange; })[0];
      if (f) weeks[0].label = U_MONTHS[Number(f.id.slice(5, 7)) - 1].slice(0, 3) + ' ' + f.id.slice(0, 4);
    }
    var pitch = (width + spacing) / weeks.length, kept = [], labels = {};
    var labelled = weeks.map(function (w, i) { return [i, w.label]; }).filter(function (x) { return x[1]; });
    labelled.filter(function (x) { return x[1].indexOf(' ') >= 0; }).concat(labelled.filter(function (x) { return x[1].indexOf(' ') < 0; })).forEach(function (x) {
      var start = x[0] * pitch, end = start + x[1].length * 6.5 + 2;
      if (kept.some(function (r) { return start < r[1] + 4 && r[0] < end + 4; }) || end > width + 8) return;
      kept.push([start, end]); labels[x[0]] = x[1];
    });
    weeks.forEach(function (w, i) { w.label = labels[i] || null; });
    return { weeks: weeks, spacing: spacing, numbers: width / weeks.length - spacing >= 44 };
  }
  var U_CHEV = '<svg class="u-chev" viewBox="0 0 10 6" aria-hidden="true"><path d="M1 1l4 4 4-4"/></svg>';
  // One word of the chart sentence: the word shows, and a real select over it opens the platform's own picker.
  function uWord(id, label, value, options) {
    var shown = (options.filter(function (o) { return o[0] === value; })[0] || options[0])[1];
    return '<label class="u-word"><span class="u-word-text">' + esc(shown) + '</span>' + U_CHEV +
      '<select id="' + id + '" aria-label="' + esc(label) + '">' + options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === value ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>';
  }
  function uWholeTitle(M) {
    var parts = [M.period === U_CUSTOM ? uDateRangeTitle([SX.uFrom, SX.uTo]) : uRangeTitle(M.period)];
    if (SX.uTool !== 'All tools') parts.push(uToolName(SX.uTool));
    if (SX.uModel !== 'All models') parts.push(uModelName(SX.uModel));
    return parts.join(', ');
  }
  function uMeasureWords() { return SX.uMeasure === 'value' ? 'API value' : SX.uMeasure === 'new' ? 'New tokens' : 'All tokens'; }
  function uSwatch(color) { return color ? '<span class="u-sw" style="background:' + color + '" aria-hidden="true"></span>' : ''; }

  // The answers people open the page for (figures, SessionUsageView 702-750), with the change on the period before.
  function uFiguresHtml(M) {
    var all = uComparePeriod(M, false, false), nw = uComparePeriod(M, false, true), t = uTotals(M.selected);
    var days = uGroup(M.selected, function (b) { return b.day; }), priced = days.filter(function (g) { return g.t.priced > 0; });
    var perDay = priced.length ? uDollars(priced.reduce(function (s, g) { return s + g.t.usd; }, 0) / priced.length) + (priced.some(function (g) { return g.t.priced < g.t.events; }) ? '+' : '') : 'No price';
    var list = [
      ['API value', uCostCell(t), uPriorNote(all.usd, all, all.costPartial), 'What these tokens would cost at standard API rates. Not your subscription bill.'],
      ['New tokens', uShort(t.fresh), uPriorNote(nw.tok, nw), 'Input, output and cache writes.'],
      ['All tokens', uShort(t.all), uShare(t.cacheRead, t.all) + ' read again from cache', 'New tokens plus context read again from cache.'],
      ['API value a day', perDay, days.length + ' ' + (days.length === 1 ? 'day' : 'days') + ' with usage', 'Average across days with a price. Days without logs or a price are left out, not counted as zero.']
    ];
    // monthPace: this calendar month for the tool and model in view, whatever period is selected.
    var month = M.today.slice(0, 7), mt = uTotals(M.matching.filter(function (b) { return b.day.slice(0, 7) === month; }));
    if (mt.priced > 0) {
      var todayN = Number(M.today.slice(8)), last = uMonthEnd(month), total = Number(last.slice(8));
      var start = M.matching.filter(function (b) { return b.day.slice(0, 7) === month; }).reduce(function (m, b) { return Math.min(m, Number(b.day.slice(8, 10))); }, todayN);
      var elapsed = todayN - start + 1, projected = elapsed >= 3 && todayN < total ? mt.usd + mt.usd / elapsed * (total - todayN) : null;
      list.push([U_MONTHS[Number(month.slice(5)) - 1] + ' so far', uDollars(mt.usd) + (mt.priced < mt.events ? '+' : ''), projected === null ? '' : 'About ' + uDollars(projected) + ' by ' + uShortDay(last),
        'This calendar month for the tool and model in view, whatever period is selected. The estimate is a straight line from the days so far.']);
    }
    return '<div class="sx-figures u-figs' + (list.length > 4 ? ' five' : '') + '">' + list.map(function (f, i) {
      return '<div class="sx-figure' + (i === 0 ? ' lead' : '') + '" title="' + esc(f[3]) + '"><b>' + esc(f[1]) + '</b><span class="sx-figure-title">' + esc(f[0]) + '</span>' + (f[2] ? '<span class="sx-figure-note">' + esc(f[2]) + '</span>' : '') + '</div>';
    }).join('') + '</div>';
  }

  function uChartSectionHtml(M) {
    var sentence = '<div class="u-sentence">' + uWord('u-measure', 'Measure', SX.uMeasure, U_MEASURES) + '<span>by</span>' + uWord('u-series', 'Stack by', SX.uSeries, U_SERIES) +
      '<span>per</span>' + uWord('u-scale', 'Time scale', M.scale, U_SCALES) + '<span class="u-grow"></span>' +
      '<button type="button" class="u-style" data-u="lines" data-on="0" aria-pressed="' + !SX.uLines + '" aria-label="Stacked bars" title="Stacked bars"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 14h12M4 12V7M8 12V3M12 12V8"/></svg></button>' +
      '<button type="button" class="u-style" data-u="lines" data-on="1" aria-pressed="' + !!SX.uLines + '" aria-label="Lines" title="Lines"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M2 14h12M2.5 11l3.5-4 3 2.5L13.5 4"/></svg></button></div>';
    var legend = M.order.map(function (n) { return '<span class="u-key">' + uSwatch(M.color(n)) + esc(n) + '</span>'; }).join('');
    var scaleWord = M.scale === 'weekly' ? 'week' : M.scale === 'monthly' ? 'month' : 'day';
    if (!SX.uLines && Object.keys(M.partial).length) legend += '<span class="u-key">Lighter bars cover part of a ' + scaleWord + (M.average !== null ? ' and are left out of the average.' : '.') + '</span>';
    return '<section class="u-chartcol">' + sentence +
      '<div class="u-chart" id="u-chart" tabindex="0" role="group" aria-label="' + esc(uMeasureWords() + ' by ' + (SX.uSeries === 'type' ? 'token type' : SX.uSeries) + ' per ' + scaleWord + '. Arrow keys step through the bars.') + '">' +
      '<div class="u-tip hidden" id="u-tip" aria-hidden="true"></div></div>' +
      '<div class="u-legend">' + legend + '</div></section>';
  }

  // The summary card (SessionUsageInspector): the whole period until a bar is chosen, then that bar.
  function uCardHtml(M) {
    var key = M.inspect, rows = key ? M.selected.filter(function (b) { return M.keyOf[b.day] === key; }) : M.selected;
    var t = uTotals(rows), measured = uMeasured(t, M.excl);
    var title = key ? uPeriodTitle(key, M.scale, M.bounds) : uWholeTitle(M), earlier, later;
    if (key) { var i = M.keys.indexOf(key); earlier = i > 0; later = i < M.keys.length - 1; }
    else { earlier = !!uStep(M.period, M.today, SX.uFrom, SX.uTo, -1, M.firstDay); later = !!uStep(M.period, M.today, SX.uFrom, SX.uTo, 1, M.firstDay); }
    var step = function (d, on) {
      return '<button type="button" class="u-step" data-u="step" data-d="' + d + '"' + (on ? '' : ' disabled') + ' aria-label="' + (d < 0 ? 'Earlier period' : 'Later period') + '" title="' + (d < 0 ? 'Earlier period' : 'Later period') + '">' +
        '<svg viewBox="0 0 10 10" aria-hidden="true"><path d="' + (d < 0 ? 'M6.5 1.5L3 5l3.5 3.5' : 'M3.5 1.5L7 5 3.5 8.5') + '"/></svg></button>';
    };
    var h = '<div class="u-card-top">' + (key ? '<p class="u-card-title">' + esc(title) + '</p>'
      : '<button type="button" class="u-card-title u-rangelink" data-u="range" aria-haspopup="dialog" title="Choose the dates">' + esc(title) + U_CHEV + '</button>') + step(-1, earlier) + step(1, later) + '</div>';
    if (key) {
      h += '<p class="u-card-head">' + esc(M.cost ? uCostCell(t) : uSpoken(measured) + (M.excl ? ' new tokens' : ' tokens')) + '</p>' +
        '<p class="u-card-sub">' + esc(M.cost ? uSpoken(t.all) + ' tokens' : t.priced > 0 ? uDollars(t.usd) + ' at API rates' + (t.priced < t.events ? ', plus unpriced records' : '') : 'No verified price') + '</p>';
    }
    var mix = uTokenMix(t, false, rows).sort(function (a, b) { return b.count - a.count; }), split = uCostSplit(rows);
    var strip = function (label, parts) {
      var sum = parts.reduce(function (s, p) { return s + Math.max(0, p[1]); }, 0);
      return '<div class="u-mix"><span>' + label + '</span><div class="u-strip" aria-hidden="true">' + parts.filter(function (p) { return p[1] > 0 && sum > 0; }).map(function (p) {
        return '<i style="flex-grow:' + (p[1] / sum).toFixed(5) + ';background:' + uSeriesColor(p[0]) + '"></i>';
      }).join('') + '</div></div>';
    };
    h += '<div class="u-mixes">' + strip('Share of tokens', mix.map(function (c) { return [c.id, c.count]; })) +
      (split.split > 0 ? strip('Share of API value', mix.map(function (c) { return [c.id, c.usd]; })) : '') + '</div>';
    var row = function (color, name, a, b, help) {
      return '<div class="u-crow">' + uSwatch(color) + '<span class="u-cname" title="' + esc(help || name) + '">' + esc(name) + '</span><span class="u-cnum">' + esc(a) + '</span><span class="u-cval">' + esc(b) + '</span></div>';
    };
    var tools = uSummaries(rows, function (b) { return b.provider; }, M.excl);
    if (tools.length > 1) h += '<h4 class="u-ch">Tools</h4>' + tools.map(function (g) { return row(uSeriesColor(uToolName(g.key)), uToolName(g.key), uShort(uMeasured(g.t, M.excl)), uSumCost(g.t)); }).join('');
    if (key) {
      var models = uSummaries(rows, function (b) { return b.provider + '|' + b.model; }, M.excl);
      h += '<h4 class="u-ch">Models</h4>' + models.slice(0, 5).map(function (g) {
        var id = g.rows[0].model, name = uModelName(id);
        return row(M.series === 'model' ? M.rankColor[name] : '', name, uShort(uMeasured(g.t, M.excl)), uSumCost(g.t), id);
      }).join('') + (models.length > 5 ? '<p class="u-cnote">' + (models.length - 5) + ' more not listed here</p>' : '');
    }
    h += '<h4 class="u-ch">Token types</h4>' + uTokenMix(t, M.excl, rows).sort(function (a, b) { return b.count - a.count; }).map(function (c) {
      return row(uSeriesColor(c.id), c.id, c.excluded ? 'Not counted' : uShort(c.count), split.split > 0 ? uDollars(c.usd) : '');
    }).join('');
    if (split.unsplit > 0 && split.split > 0) {
      h += '<p class="u-cnote">Values by type cover ' + esc(uDollars(split.split)) + ' of ' + esc(uDollars(split.priced)) + '. ' +
        (rows.some(function (b) { return b.provider === 'Cursor'; }) ? 'Cursor and partly priced records are' : 'Partly priced records are') + ' not split.</p>';
    }
    h += '<hr class="u-rule-h">';
    if (key) h += '<p class="u-cline">' + esc(uSpoken(t.fresh) + ' were new. ' + uShare(t.cacheRead, t.all) + ' was context read again from cache.') + '</p>';
    if (!key) {
      var c = M.compare;
      if (c.peak) h += '<button type="button" class="u-peak" data-u="peak" data-day="' + esc(c.peak.key) + '" title="Show this day">Busiest day: ' + esc(uPeriodTitle(c.peak.key, 'daily') + ', ' + (M.cost ? uDollars(c.peak.t.usd) : uShort(uMeasured(c.peak.t, M.excl)))) + '</button>';
      if (c.prior && (!c.has || c.partialPrior)) h += '<p class="u-cline">' + (c.partialPrior ? 'History does not reach back a full period, so there is no comparison.' : 'No usage in the period before.') + '</p>';
      if (c.prior && c.has && !c.partialPrior) h += '<p class="u-cline">' + esc('Compared with ' + uDateRangeTitle(c.prior) + ': tokens ' + c.tok + ', API value ' + c.usd + (c.costPartial ? ' (priced records only)' : '') + '.') + '</p>';
    }
    if (key) h += '<button type="button" class="sx-link u-whole" data-u="whole">Show the whole period</button>';
    return h;
  }

  function uCols() {
    if (!SX.uCols) {
      var saved = null;
      try { saved = JSON.parse(localStorage.getItem(U_COLS_KEY) || 'null'); } catch (_e) { saved = null; }
      SX.uCols = Array.isArray(saved) ? U_COLUMNS.map(function (c) { return c[0]; }).filter(function (c) { return saved.indexOf(c) >= 0; }) : ['records', 'lastUsed'];
    }
    return SX.uCols;
  }
  // sortModels: unpriced rows sort last on API value in both directions; ties break on provider and model.
  function uSortRows(groups, sort, asc) {
    return groups.slice().sort(function (a, b) {
      if (sort === 'cost' && (a.t.priced > 0) !== (b.t.priced > 0)) return a.t.priced > 0 ? -1 : 1;
      var x, y;
      if (sort === 'model') { x = String(a.rows[0].model).toLowerCase(); y = String(b.rows[0].model).toLowerCase(); if (x !== y) return (x < y) === asc ? -1 : 1; return a.key < b.key ? -1 : 1; }
      x = sort === 'newTokens' ? a.t.fresh : sort === 'cost' ? a.t.usd : a.t.all;
      y = sort === 'newTokens' ? b.t.fresh : sort === 'cost' ? b.t.usd : b.t.all;
      if (x === y) return a.key < b.key ? -1 : 1;
      return asc ? x - y : y - x;
    });
  }
  // The Tool and model table (SessionUsageView usageTable): tools, each with its models, in the chosen order.
  function uTableHtml(M) {
    var cols = uCols(), whole = uTotals(M.selected), wholeV = M.cost ? whole.usd : uMeasured(whole, M.excl), last = {};
    M.selected.forEach(function (b) { var k = b.provider + '|' + b.model; if (!last[k] || b.day > last[k]) last[k] = b.day; });
    var year = M.today.slice(0, 4);
    var share = function (t) {
      var part = M.cost ? t.usd : uMeasured(t, M.excl);
      var text = M.cost ? (t.priced > 0 ? uShare(t.usd, whole.usd) : '') : uShare(part, wholeV);
      if (text === 'Unavailable') text = '';
      var f = wholeV > 0 ? part / wholeV : 0;
      return { text: text, f: f };
    };
    var extra = function (rows, t) {
      return cols.map(function (c) {
        if (c === 'records') return '<td class="num">' + uNum(t.events) + '</td>';
        if (c === 'cacheReads') return '<td class="num">' + esc(uShare(t.cacheRead, t.all)) + '</td>';
        if (c === 'perMillion') {
          var full = rows.filter(function (b) { return Number(b.events) > 0 && Number(b.pricedEvents) === Number(b.events); }), ft = uTotals(full);
          return '<td class="num">' + (ft.fresh > 0 ? esc(uCurrency(ft.usd / ft.fresh * 1e6, 2)) : 'No price') + '</td>';
        }
        var day = rows.map(function (b) { return last[b.provider + '|' + b.model] || ''; }).reduce(function (m, d) { return d > m ? d : m; }, '');
        return '<td class="num">' + (day ? esc(uShortDay(day) + (day.slice(0, 4) === year ? '' : ', ' + day.slice(0, 4))) : '') + '</td>';
      }).join('');
    };
    var cells = function (rows, t, color) {
      var s = share(t);
      return '<td class="num">' + uShort(t.all) + '</td><td class="num">' + uShort(t.fresh) + '</td>' + extra(rows, t) +
        '<td class="num u-sharecell"><span class="u-sharebar" aria-hidden="true"' + (s.text ? '' : ' data-empty') + '><i style="width:' + (s.f > 0 ? Math.max(2, Math.round(56 * s.f)) : 0) + 'px;background:' + color + '"></i></span>' + esc(s.text) + '</td>' +
        '<td class="num">' + esc(uSumCost(t)) + '</td>';
    };
    var sortTh = function (label, sort, help, lead) {
      var on = SX.uSort === sort;
      return '<th class="' + (lead ? 'name' : 'num') + '"' + (on ? ' aria-sort="' + (SX.uSortAsc ? 'ascending' : 'descending') + '"' : '') + '><button type="button" class="u-sort' + (on ? ' on' : '') + '" data-u="sort" data-sort="' + sort + '" title="' + esc(help) + '">' + label +
        (on ? '<svg class="u-dir" viewBox="0 0 10 6" aria-hidden="true"><path d="' + (SX.uSortAsc ? 'M1 5l4-4 4 4' : 'M1 1l4 4 4-4') + '"/></svg>' : '') + '</button></th>';
    };
    var head = '<tr>' + sortTh('Name', 'model', 'Sort models by name', true) + sortTh('All tokens', 'tokens', 'Sort by all tokens') + sortTh('New tokens', 'newTokens', 'Sort by input, output and cache writes') +
      cols.map(function (c) { var d = U_COLUMNS.filter(function (x) { return x[0] === c; })[0]; return '<th class="num" title="' + esc(d[2]) + '">' + d[1] + '</th>'; }).join('') +
      '<th class="num" title="Share of the selected ' + (M.cost ? 'API value' : 'tokens') + '. Never your subscription allowance.">Share</th>' + sortTh('API value', 'cost', 'Sort by API value; unpriced models stay last') + '</tr>';
    var span = 5 + cols.length, body = '';
    uSummaries(M.selected, function (b) { return b.provider; }, false).forEach(function (g) {
      var tool = uToolName(g.key), color = uSeriesColor(tool), on = SX.uTool === g.key;
      body += '<tr class="u-tool"><td><button type="button" class="u-namebtn" data-u="tool" data-p="' + esc(g.key) + '" title="' + (on ? 'Show all tools' : 'Show only ' + esc(tool)) + '">' + uSwatch(color) + esc(tool) + '</button></td>' + cells(g.rows, g.t, color) + '</tr>';
      var models = uSortRows(uGroup(g.rows, function (b) { return b.model; }), SX.uSort, SX.uSortAsc);
      var open = SX.uOpen[g.key] || SX.uModel !== 'All models', shown = open ? models : models.slice(0, 5);
      shown.forEach(function (m) {
        var mine = SX.uModel === m.key && SX.uTool === g.key;
        body += '<tr class="u-model"><td><button type="button" class="u-namebtn' + (mine ? ' on' : '') + '" data-u="model" data-p="' + esc(g.key) + '" data-m="' + esc(m.key) + '" title="' + esc(m.key) + '">' + esc(uModelName(m.key)) + '</button></td>' + cells(m.rows, m.t, color) + '</tr>';
      });
      if (models.length > shown.length) {
        var hidden = models.slice(shown.length), hr = [], n = hidden.length;
        hidden.forEach(function (m) { hr = hr.concat(m.rows); });
        body += '<tr class="u-model"><td><button type="button" class="u-namebtn u-more" data-u="more" data-p="' + esc(g.key) + '">' + n + ' more ' + (n === 1 ? 'model' : 'models') + '</button></td>' + cells(hr, uTotals(hr), 'var(--sub)') + '</tr>';
      } else if (models.length > 5 && SX.uModel === 'All models') {
        body += '<tr class="u-model"><td colspan="' + span + '"><button type="button" class="u-namebtn u-more" data-u="fewer" data-p="' + esc(g.key) + '">Show fewer</button></td></tr>';
      }
    });
    var menu = '<details class="u-cols"' + (SX.uColsOpen ? ' open' : '') + '><summary>Columns' + U_CHEV + '</summary><div class="u-cols-menu" role="group" aria-label="Table columns">' +
      U_COLUMNS.map(function (c) { return '<label class="u-colopt" title="' + esc(c[2]) + '"><input type="checkbox" data-ucol="' + c[0] + '"' + (cols.indexOf(c[0]) >= 0 ? ' checked' : '') + '>' + c[1] + '</label>'; }).join('') + '</div></details>';
    return '<section class="u-tablesec"><div class="u-thead"><h3 class="sx-uhead u-h" id="u-table-title">' + esc(M.inspect ? 'Tool and model, ' + uWholeTitle(M) : 'Tool and model') + '</h3>' + menu + '</div>' +
      '<div class="u-tablewrap"><table class="u-table"><thead>' + head + '</thead><tbody>' + body + '</tbody></table></div></section>';
  }
  function uBreakdownHtml(M) {
    var days = uGroup(M.selected, function (b) { return b.day; }).sort(function (a, b) { return a.key < b.key ? 1 : -1; });
    var whole = uMeasured(uTotals(M.selected), M.excl), year = M.today.slice(0, 4);
    return '<details class="u-breakdown"' + (SX.uBreakOpen ? ' open' : '') + '><summary>Daily breakdown, ' + uNum(days.length) + ' recorded ' + (days.length === 1 ? 'day' : 'days') + U_CHEV + '</summary>' +
      '<div class="u-brow u-bhead"><span>Date</span><span>Tokens</span><span>Share</span><span>Records</span><span>API value</span></div>' +
      days.map(function (g) {
        var v = uMeasured(g.t, M.excl);
        return '<button type="button" class="u-brow' + (M.scale === 'daily' && M.inspect === g.key ? ' on' : '') + '" data-u="day" data-day="' + g.key + '" title="' + g.key + '"><span>' + esc(U_WEEKDAYS[uWeekday(g.key)].slice(0, 3) + ', ' + uShortDay(g.key) + (g.key.slice(0, 4) === year ? '' : ', ' + g.key.slice(0, 4))) + '</span>' +
          '<span>' + uShort(v) + '</span><span>' + esc(uShare(v, whole)) + '</span><span>' + uNum(g.t.events) + '</span><span>' + esc(uCostLabel2(g.t)) + '</span></button>';
      }).join('') + '</details>';
  }
  function sessionUsageWideHtml(d) {
    var su = d.sessionUsage;
    var how = '<details class="sx-how"><summary>How this is counted</summary>' + uHowLines(su).map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') + '</details>';
    SX.uM = null;
    if (!su) return '<div class="sx-uempty">' + esc('Usage has not been read yet. Refresh reads Claude Code and Codex logs on this Mac.') + '</div>' + how;
    var M = uWideModel(d);
    var pending = [];
    if (Number(su.pendingFiles) > 0) pending.push('Reading older history: ' + su.pendingFiles + ' files remaining. Totals will grow until it finishes.');
    if (su.cursorFeed && su.cursorFeed.pending === true && su.cursorFeed.message) pending.push(su.cursorFeed.message + ' Totals will grow until it finishes.');
    var pendingHtml = pending.map(function (n) { return '<p class="cx-note sx-unote">' + esc(n) + '</p>'; }).join('');
    if (!M.buckets.length) return '<div class="sx-uempty">' + esc('No usage recorded yet. Claude Code and Codex sessions on this Mac appear here once their logs are read. A missing tool is not zero usage.') + pendingHtml + '</div>' + how;
    var updated = toDate(su.updatedAt);
    var html = '<div class="sx-ufilters u-filters">' +
      '<button type="button" class="field sx-select u-rangebtn" data-u="range" aria-haspopup="dialog" aria-label="Period: ' + esc(uRangeTitle(M.period, SX.uFrom, SX.uTo)) + '">' + esc(uRangeTitle(M.period, SX.uFrom, SX.uTo)) + '</button>' +
      uSelect('usage-tool', 'Tool', SX.uTool, [['All tools', 'All tools']].concat(M.tools.map(function (p) { return [p, uToolName(p)]; }))) +
      uSelect('usage-model', 'Model', SX.uModel, [['All models', 'All models']].concat(M.models.map(function (m) { return [m, uModelName(m)]; }))) +
      (M.hasFilter ? '<button type="button" class="sx-link" data-sx="usage-clear">Clear filters</button>' : '') +
      (updated ? '<span class="sx-fresh">History updated ' + esc(uHistoryTime(updated)) + '</span>' : '') + '</div>' + pendingHtml;
    if (!M.selected.length) return html + '<div class="sx-uempty">No recorded usage for this selection. A missing tool is not zero usage.</div>' + uFooter(su, M.selected) + how;
    SX.uM = M;
    html += uFiguresHtml(M) +
      '<div class="u-split">' + uChartSectionHtml(M) + '<aside class="u-card" id="u-card" aria-label="Summary" aria-live="polite">' + uCardHtml(M) + '</aside></div>';
    // Under three columns the bars above already say all of this.
    if (M.weeks.length >= 3) html += '<section class="u-daysec"><h3 class="sx-uhead u-h">' + esc(uMeasureWords()) + ' day by day</h3><div class="u-heat" id="u-heat"></div></section>';
    return html + uTableHtml(M) + uBreakdownHtml(M) + uFooter(su, M.selected) + how;
  }

  // ── Drawing: the chart (SessionUsageChart) and the calendar (SessionUsageCalendar), at the width they get ──
  var U_CHART_H = 300;
  function uAxisValue(M, v, top) {
    if (!(v > 0)) return '0';
    if (M.cost) return uCurrency(v, top < 10 ? 2 : 0);
    if (v >= 1000) return Math.round(v / 100) / 10 + 'B';
    if (v >= 1) return Math.round(v * 10) / 10 + 'M';
    return Math.round(v * 10000) / 10 + 'K';
  }
  function uDim(M, key) {
    var partial = M.partial[key] ? 0.42 : 1;
    if (!M.inspect) return partial;
    return key === M.inspect ? 1 : 0.32 * partial;
  }
  function uDrawChart() {
    var M = SX.uM, host = $('u-chart');
    if (!M || !host) return;
    var old = host.querySelector('svg, .u-chart-empty');
    if (old) old.remove();
    uBindChart(host);
    if (M.noChart) { host.insertAdjacentHTML('afterbegin', '<p class="u-chart-empty">' + esc(M.noChart) + '</p>'); SX.uGeom = null; return; }
    // The chart takes the card's height, so the two columns end together (SessionUsageSplitLayout).
    var W = Math.max(240, host.clientWidth), H = Math.max(U_CHART_H, Math.floor(host.clientHeight)), padL = 48, padR = 6, padT = 20, padB = 24, pw = W - padL - padR, ph = H - padT - padB;
    var slots = M.slots, n = slots.length, slot = pw / n, byKey = {};
    M.points.forEach(function (p) { (byKey[p.key] = byKey[p.key] || []).push(p); });
    var peak = 0;
    if (SX.uLines) M.points.forEach(function (p) { if (M.figure(p)) peak = Math.max(peak, M.plotted(p)); });
    else Object.keys(byKey).forEach(function (k) { peak = Math.max(peak, byKey[k].reduce(function (s, p) { return s + M.plotted(p); }, 0)); });
    var top = uNiceTop(peak), y = function (v) { return padT + ph - v / top * ph; }, f1 = function (v) { return Math.round(v * 10) / 10; };
    var s = ['<svg class="u-svg" width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" aria-hidden="true">'];
    [0, 0.25, 0.5, 0.75, 1].forEach(function (fr) {
      var yy = f1(y(top * fr));
      s.push('<line class="u-grid" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + yy + '" y2="' + yy + '"/><text class="u-ylab" x="' + (padL - 7) + '" y="' + f1(yy + 3.5) + '" text-anchor="end">' + esc(uAxisValue(M, top * fr, top)) + '</text>');
    });
    var order = {}; M.order.forEach(function (name, i) { order[name] = i; });
    if (!SX.uLines) {
      var bw = Math.max(1, Math.min(slot * 0.72, 44));
      slots.forEach(function (k, i) {
        var pts = (byKey[k] || []).filter(M.figure).sort(function (a, b) { return order[a.series] - order[b.series]; });
        if (!pts.length) return;
        var x = f1(padL + i * slot + (slot - bw) / 2), base = 0;
        s.push('<g class="u-col" data-key="' + k + '" opacity="' + uDim(M, k) + '">');
        pts.forEach(function (p) {
          var v = M.plotted(p);
          if (!(v > 0)) return;
          var y1 = y(base + v), y0 = y(base);
          s.push('<rect x="' + x + '" y="' + f1(y1) + '" width="' + f1(bw) + '" height="' + f1(Math.max(0.5, y0 - y1)) + '" style="fill:' + M.color(p.series) + '"/>');
          base += v;
        });
        s.push('</g>');
      });
    } else {
      M.order.forEach(function (name) {
        var d = '', dots = '', pen = false;
        slots.forEach(function (k, i) {
          var p = (byKey[k] || []).filter(function (q) { return q.series === name && M.figure(q); })[0];
          if (!p) { pen = false; return; }
          var x = f1(padL + (i + 0.5) * slot), yy = f1(y(M.plotted(p)));
          d += (pen ? 'L' : 'M') + x + ' ' + yy; pen = true;
          if (n <= 62) dots += '<circle cx="' + x + '" cy="' + yy + '" r="2.4" style="fill:' + M.color(name) + '"/>';
        });
        s.push('<path class="u-line" d="' + d + '" style="stroke:' + M.color(name) + '"/>' + dots);
      });
    }
    if (M.average !== null) {
      var ay = f1(y(M.average));
      s.push('<line class="u-avg" x1="' + padL + '" x2="' + (W - padR) + '" y1="' + ay + '" y2="' + ay + '"/><text class="u-avglab" x="' + (W - padR - 2) + '" y="' + f1(ay - 5) + '" text-anchor="end">Average ' + esc(uAxisValue(M, M.average, top)) + '</text>');
    }
    uAxisKeys(slots).forEach(function (k) {
      var i = slots.indexOf(k), mid = M.scale === 'daily' && i > 0;
      s.push('<text class="u-xlab" x="' + f1(mid ? padL + (i + 0.5) * slot : padL + i * slot) + '" y="' + (H - 6) + '" text-anchor="' + (mid ? 'middle' : 'start') + '">' + esc(uAxisLabel(k)) + '</text>');
    });
    s.push('<line class="u-hover hidden" id="u-hover" x1="0" x2="0" y1="' + padT + '" y2="' + (padT + ph) + '"/>');
    s.push('<rect class="u-hit" x="' + padL + '" y="0" width="' + f1(pw) + '" height="' + (padT + ph) + '"/></svg>');
    host.insertAdjacentHTML('afterbegin', s.join(''));
    SX.uGeom = { padL: padL, slot: slot, n: n, W: W };
    if (SX.uPinned && M.keySet[SX.uPinned]) uTipShow(SX.uPinned, padL + (slots.indexOf(SX.uPinned) + 0.5) * slot);
    else uTipHide();
  }
  function uKeyAt(host, clientX) {
    var g = SX.uGeom, M = SX.uM;
    if (!g || !M) return null;
    var x = clientX - host.getBoundingClientRect().left, i = Math.floor((x - g.padL) / g.slot);
    if (i < 0 || i >= g.n) return null;
    var k = M.slots[i];
    return M.keySet[k] ? { key: k, x: x } : null;
  }
  // The hover card: the bar's period and figure, then each series in it, largest first.
  function uTipShow(key, px) {
    var M = SX.uM, tip = $('u-tip'), host = $('u-chart'), g = SX.uGeom;
    if (!M || !tip || !host || !g) return;
    var rows = M.selected.filter(function (b) { return M.keyOf[b.day] === key; }), t = uTotals(rows);
    var line = uPeriodTitle(key, M.scale, M.bounds) + (M.partial[key] ? ' (part of a ' + (M.scale === 'weekly' ? 'week' : 'month') + ')' : '') + ': ' +
      (M.cost ? uCostLabel2(t) : uTok2(uMeasured(t, M.excl)) + ' tokens');
    var members = M.points.filter(function (p) { return p.key === key; });
    var list = members.length > 1 ? M.order.map(function (name) {
      var p = members.filter(function (q) { return q.series === name; })[0];
      if (!p) return '';
      return '<div class="u-tiprow">' + uSwatch(M.color(name)) + '<span>' + esc(name) + '</span><b>' + esc(M.cost ? (p.priced > 0 ? uDollars(p.usd) : 'No price') : uShort(p.tokens)) + '</b></div>';
    }).join('') : '';
    tip.innerHTML = '<p>' + esc(line) + '</p>' + list;
    var cw = Math.min(320, host.clientWidth - 16), right = px + 18, left = px - 18 - cw, x;
    if (right + cw <= host.clientWidth - 8 && (left < 8 || px <= host.clientWidth / 2)) x = right;
    else if (left >= 8) x = left;
    else x = px > host.clientWidth / 2 ? 8 : Math.max(8, host.clientWidth - 8 - cw);
    tip.style.width = cw + 'px';
    tip.style.transform = 'translateX(' + Math.round(x) + 'px)';
    tip.classList.remove('hidden');
    var hover = $('u-hover'), cx = Math.round((g.padL + (M.slots.indexOf(key) + 0.5) * g.slot) * 10) / 10;
    if (hover) { hover.setAttribute('x1', cx); hover.setAttribute('x2', cx); hover.classList.remove('hidden'); }
  }
  function uTipHide() {
    var tip = $('u-tip'), hover = $('u-hover');
    if (tip) tip.classList.add('hidden');
    if (hover) hover.classList.add('hidden');
  }
  // Mouse: hover shows the card, a click chooses the bar. Touch has no hover, so a finger scrubs: the card follows it
  // across the bars, and lifting it chooses that bar. A vertical drag still scrolls the page (touch-action: pan-y).
  function uBindChart(host) {
    if (host.__uBound) return;
    host.__uBound = true;
    host.addEventListener('pointermove', function (e) {
      if (e.pointerType !== 'mouse' && !SX.uScrub) return;
      var h = uKeyAt(host, e.clientX);
      if (h) uTipShow(h.key, h.x); else if (!SX.uPinned) uTipHide();
    });
    host.addEventListener('pointerleave', function (e) { if (e.pointerType === 'mouse' && !SX.uPinned) uTipHide(); });
    host.addEventListener('pointerdown', function (e) {
      if (e.pointerType === 'mouse') return;
      SX.uScrub = true;
      var h = uKeyAt(host, e.clientX);
      if (h) uTipShow(h.key, h.x);
    });
    host.addEventListener('pointerup', function (e) {
      if (e.pointerType === 'mouse' && e.button !== 0) return;
      var h = uKeyAt(host, e.clientX);
      SX.uScrub = false;
      if (!h) { if (e.pointerType !== 'mouse') { SX.uPinned = null; uTipHide(); } return; }
      SX.uPinned = e.pointerType === 'mouse' ? null : h.key;
      uInspectKey(h.key, true);
    });
    host.addEventListener('pointercancel', function () { SX.uScrub = false; if (!SX.uPinned) uTipHide(); });
    host.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); uMoveInspect(e.key === 'ArrowLeft' ? -1 : 1); }
      else if (e.key === 'Escape' && SX.uInspect) { e.preventDefault(); uShowWhole(); }
    });
  }
  function uDrawHeat() {
    var M = SX.uM, host = $('u-heat');
    if (!M || !host || !M.weeks || M.weeks.length < 3) return;
    var fit = uCalendarFit(M.weeks, Math.max(0, host.clientWidth - 26 - 150 - 16)), long = M.weeks.length > 26;
    var counted = function (sum) { return sum && (!M.cost || sum.t.priced > 0); };
    var top = 0;
    fit.weeks.forEach(function (w) { w.days.forEach(function (x) { if (counted(x.sum)) top = Math.max(top, uDayValue(M, x.sum.t)); }); });
    var sums = [0, 0, 0, 0, 0, 0, 0], cnt = [0, 0, 0, 0, 0, 0, 0];
    uGroup(M.selected, function (b) { return b.day; }).forEach(function (g) { if (!counted(g)) return; var i = uWeekday(g.key); sums[i] += uDayValue(M, g.t); cnt[i] += 1; });
    var avg = sums.map(function (v, i) { return cnt[i] ? v / cnt[i] : 0; }), topAvg = Math.max.apply(null, avg);
    var cols = 'grid-template-columns:repeat(' + fit.weeks.length + ',minmax(0,1fr));column-gap:' + fit.spacing + 'px';
    var inspected = M.scale === 'daily' ? M.inspect : null, empty = M.hasFilter ? 'no records for this selection' : 'no logs';
    var h = '<div class="u-cal' + (fit.numbers ? ' numbers' : '') + '"' + (long ? ' role="img" aria-label="Calendar of ' + M.weeks.length + ' weeks. Daily breakdown lists each day."' : '') + '>' +
      '<div class="u-cal-row u-cal-months"><span class="u-cal-lab"></span><div class="u-cal-weeks" style="' + cols + '">' +
      fit.weeks.map(function (w) { return '<span class="u-cal-month">' + (w.label ? esc(w.label) : '') + '</span>'; }).join('') + '</div><span class="u-cal-avg">Daily average</span></div>';
    for (var wd = 0; wd < 7; wd++) {
      h += '<div class="u-cal-row"><span class="u-cal-lab">' + U_WEEKDAYS[wd].slice(0, 3) + '</span><div class="u-cal-weeks" style="' + cols + '">';
      fit.weeks.forEach(function (w) {
        var x = w.days[wd];
        if (!x.inRange) { h += '<span class="u-cell out"></span>'; return; }
        if (counted(x.sum)) {
          var v = uDayValue(M, x.sum.t), level = top > 0 ? Math.sqrt(v / top) : 0, t = x.sum.t;
          var detail = uPeriodTitle(x.id, 'daily') + ': ' + uCostLabel2(t) + ', ' + uShort(t.all) + ' tokens, ' + uShort(t.fresh) + ' new, ' + uNum(t.events) + ' records';
          h += '<button type="button" class="u-cell day' + (level > 0.65 ? ' deep' : '') + (inspected === x.id ? ' on' : '') + '" data-u="day" data-day="' + x.id + '"' + (long ? ' tabindex="-1"' : '') +
            ' style="background:color-mix(in srgb, var(--u-gold) ' + Math.round((0.12 + 0.82 * level) * 100) + '%, transparent)" title="' + esc(detail) + '" aria-label="' + esc(detail) + '"' + (inspected === x.id ? ' aria-pressed="true"' : '') + '>' +
            (fit.numbers ? esc(uDayFigure(M, v) + (M.cost && t.priced < t.events ? '+' : '')) : '') + '</button>';
        } else {
          var why = uPeriodTitle(x.id, 'daily') + ': ' + (x.sum ? 'no price' : empty);
          h += '<span class="u-cell ' + (long ? 'faint' : 'none') + '" title="' + esc(why) + '"' + (long ? '' : ' role="img" aria-label="' + esc(why) + '"') + '></span>';
        }
      });
      h += '</div><span class="u-cal-avg"><span class="u-avgbar"><i style="width:' + (topAvg > 0 ? (avg[wd] > 0 ? Math.max(2, Math.round(88 * avg[wd] / topAvg)) : 0) : 0) + 'px"></i></span>' +
        '<span class="u-avgnum">' + (avg[wd] > 0 ? esc(uDayFigure(M, avg[wd])) : '') + '</span></span></div>';
    }
    if (fit.weeks.length < M.weeks.length) h += '<p class="u-cnote">Showing the most recent ' + fit.weeks.length + ' of ' + M.weeks.length + ' weeks. The daily averages cover all of them, and Daily breakdown lists every day.</p>';
    host.innerHTML = h + '</div>';
  }
  function uDrawWide() { uDrawChart(); uDrawHeat(); }

  // ── Wide interactions ──
  // A chosen bar repaints the card, the bars and the calendar's outline, never the controls around them.
  function uRepaintInspect() {
    var M = SX.uM;
    if (!M) return;
    M.inspect = uInspected(M);
    var card = $('u-card'), title = $('u-table-title');
    if (card) card.innerHTML = uCardHtml(M);
    if (title) title.textContent = M.inspect ? 'Tool and model, ' + uWholeTitle(M) : 'Tool and model';
    document.querySelectorAll('#sessions-usage .u-brow.on').forEach(function (b) { b.classList.remove('on'); });
    if (M.inspect && M.scale === 'daily') { var row = document.querySelector('#sessions-usage .u-brow[data-day="' + M.inspect + '"]'); if (row) row.classList.add('on'); }
    uDrawWide();
  }
  function uInspectKey(key, toggle) {
    var M = SX.uM;
    if (!M) return;
    if (toggle && M.inspect === key) { SX.uPinned = null; return uShowWhole(); }
    SX.uInspect = { key: key, scale: M.scale };
    uRepaintInspect();
  }
  // moveInspection: with nothing chosen, left starts at the last bar and right at the first.
  function uMoveInspect(delta) {
    var M = SX.uM;
    if (!M || !M.keys || !M.keys.length) return;
    var i = M.inspect ? M.keys.indexOf(M.inspect) + delta : delta < 0 ? M.keys.length - 1 : 0;
    if (i < 0 || i >= M.keys.length) return;
    SX.uPinned = null;
    SX.uInspect = { key: M.keys[i], scale: M.scale };
    uRepaintInspect();
  }
  // Show the whole period: back from a chosen bar, and from a day jump to the scale it left.
  function uShowWhole() {
    SX.uInspect = null; SX.uPinned = null;
    if (SX.uDayJump) { SX.uDayJump = false; return paintUsage(); }
    uRepaintInspect();
  }
  function uInspectDay(day) {
    var M = SX.uM;
    if (M && M.scale === 'daily' && M.inspect === day) return uShowWhole();
    if (M && M.scale !== 'daily') SX.uDayJump = true;
    SX.uInspect = { key: day, scale: 'daily' }; SX.uPinned = null;
    paintUsage();
  }
  // A new period starts on the whole of it. All history opens on months and gives back a picked scale on the way out.
  function uPeriodChanged() {
    SX.uInspect = null; SX.uPinned = null; SX.uDayJump = false;
    if (SX.uScale) {
      if (SX.uPeriod === 'All history') { if (SX.uScale !== 'monthly') { SX.uScaleBeforeHistory = SX.uScale; SX.uScale = 'monthly'; } }
      else if (SX.uScaleBeforeHistory) { SX.uScale = SX.uScaleBeforeHistory; SX.uScaleBeforeHistory = ''; }
    }
    sxSave();
  }
  function uSliceChanged() { SX.uInspect = null; SX.uPinned = null; SX.uDayJump = false; }
  function uStepRange(delta) {
    var M = SX.uM;
    if (!M) return;
    if (M.inspect) return uMoveInspect(delta);
    var next = uStep(M.period, M.today, SX.uFrom, SX.uTo, delta, M.firstDay);
    if (!next) return;
    SX.uPeriod = next.period;
    if (next.period === U_CUSTOM) { SX.uFrom = next.from; SX.uTo = next.to; }
    uPeriodChanged();
    paintUsage();
    var again = document.querySelector('#u-card [data-u="step"][data-d="' + delta + '"]:not([disabled])') || document.querySelector('#u-card [data-u="step"]:not([disabled])');
    if (again) again.focus();
  }
  // A refresh, a breakpoint change or a resize waits while a finger is down, a menu is open or the dates are being picked.
  function uHeld() {
    var box = $('sessions-usage'), a = document.activeElement;
    return !!(SX.uPointer || SX.uSheet || (box && box.querySelector('.u-cols[open]')) || (box && a && box.contains(a) && a.tagName === 'SELECT'));
  }
  function uFlush() {
    if (uHeld()) return;
    if (SX.uDeferred) paintUsage();
    else if (SX.uRedraw) uDrawWide();
    SX.uRedraw = false;
  }
  function uUsageAction(t) {
    var act = t.getAttribute('data-u');
    if (act === 'range') return uOpenRange(t);
    if (act === 'step') return uStepRange(Number(t.getAttribute('data-d')));
    if (act === 'whole') return uShowWhole();
    if (act === 'peak' || act === 'day') return uInspectDay(t.getAttribute('data-day'));
    if (act === 'lines') { SX.uLines = t.getAttribute('data-on') === '1'; sxSave(); return paintUsage(); }
    if (act === 'sort') {
      var sort = t.getAttribute('data-sort');
      if (SX.uSort === sort) SX.uSortAsc = !SX.uSortAsc; else { SX.uSort = sort; SX.uSortAsc = sort === 'model'; }
      return paintUsage();
    }
    if (act === 'tool') { var p = t.getAttribute('data-p'); SX.uTool = SX.uTool === p ? 'All tools' : p; SX.uModel = 'All models'; SX.uToolBefore = null; uSliceChanged(); return paintUsage(); }
    if (act === 'model') {
      var tp = t.getAttribute('data-p'), m = t.getAttribute('data-m');
      if (SX.uModel === m && SX.uTool === tp) { SX.uModel = 'All models'; SX.uTool = SX.uToolBefore || SX.uTool; SX.uToolBefore = null; }
      else { if (SX.uToolBefore === null || SX.uToolBefore === undefined) SX.uToolBefore = SX.uTool; SX.uTool = tp; SX.uModel = m; }
      uSliceChanged();
      return paintUsage();
    }
    if (act === 'more') { SX.uOpen[t.getAttribute('data-p')] = true; return paintUsage(); }
    if (act === 'fewer') { delete SX.uOpen[t.getAttribute('data-p')]; return paintUsage(); }
  }
  function uUsageChange(e) {
    var id = e.target.id;
    if (id === 'u-measure') { SX.uMeasure = e.target.value; sxSave(); return paintUsage(); }
    if (id === 'u-series') { SX.uSeries = e.target.value; sxSave(); return paintUsage(); }
    if (id === 'u-scale') {
      var M = SX.uM, scale = e.target.value;
      // A day carries into the week or month that holds it; anything else would mislabel the period.
      if (SX.uInspect && SX.uInspect.scale === 'daily' && scale !== 'daily') SX.uInspect = { key: uPeriodKey(SX.uInspect.key, scale), scale: scale };
      else if (!M || !M.inspect) SX.uInspect = null;
      SX.uScale = scale; SX.uDayJump = false; SX.uScaleBeforeHistory = '';
      sxSave();
      return paintUsage();
    }
    var col = e.target.getAttribute && e.target.getAttribute('data-ucol');
    if (col) {
      var cols = uCols().slice(), i = cols.indexOf(col);
      if (i >= 0) cols.splice(i, 1); else cols.push(col);
      SX.uCols = U_COLUMNS.map(function (c) { return c[0]; }).filter(function (c) { return cols.indexOf(c) >= 0; });
      try { localStorage.setItem(U_COLS_KEY, JSON.stringify(SX.uCols)); } catch (_e) { /* storage off: the choice lasts this visit */ }
      // The menu stays open while columns are chosen, so the next box is one tap away.
      SX.uColsOpen = true;
      paintUsage();
      var cb = document.querySelector('#sessions-usage [data-ucol="' + col + '"]');
      if (cb) cb.focus();
    }
  }

  // ── The date range sheet: presets, a month, or Custom From and To. A popover beside its button when wide, a bottom
  // sheet on a phone. Nothing applies until Apply; Cancel, Escape and a tap outside leave the range as it was. ──
  function uRangeContext() {
    var su = SX.usage && SX.usage.sessionUsage, tz = (su && su.timeZone) || '', today = uDayKey(tz), first = '', months = [];
    ((su && su.buckets) || []).forEach(function (b) {
      if (!b || typeof b.day !== 'string') return;
      if (!first || b.day < first) first = b.day;
      var m = b.day.slice(0, 7); if (months.indexOf(m) < 0) months.push(m);
    });
    return { today: today, first: first, months: months.sort().reverse() };
  }
  function uSheetDates(period, ctx) {
    if (period === 'All history') return ctx.first ? [ctx.first.slice(0, 10), ctx.today] : [uAddDays(ctx.today, -29), ctx.today];
    var r = uRange(period, ctx.today, SX.uFrom, SX.uTo);
    if (!r) return [uAddDays(ctx.today, -29), ctx.today];
    return [r[0], r[1] > ctx.today ? ctx.today : r[1]];
  }
  function uOpenRange(anchor, custom) {
    var ctx = uRangeContext(), period = custom ? U_CUSTOM : SX.uPeriod;
    var dates = SX.uPeriod === U_CUSTOM && !uCustomError(SX.uFrom, SX.uTo) ? [SX.uFrom, SX.uTo] : uSheetDates(SX.uPeriod, ctx);
    var wide = uWide();
    SX.uSheet = { period: period, from: dates[0], to: dates[1], anchor: anchor, wide: wide, ctx: ctx };
    var back = $('u-range-back');
    if (!back) {
      back = document.createElement('div');
      back.id = 'u-range-back';
      back.className = 'u-range-back hidden';
      document.body.appendChild(back);
      back.addEventListener('click', function (e) {
        if (e.target === back) return uCloseRange(false);
        var t = e.target.closest('[data-us]');
        if (!t) return;
        var act = t.getAttribute('data-us');
        if (act === 'cancel') return uCloseRange(false);
        if (act === 'apply') return uSheetApply();
        if (act === 'pick') return uSheetPick(t.getAttribute('data-period'));
      });
      back.addEventListener('input', uSheetInput);
      back.addEventListener('change', uSheetInput);
      back.addEventListener('keydown', function (e) {
        if (e.key === 'Escape') { e.preventDefault(); uCloseRange(false); return; }
        if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); uSheetApply(); return; }
        // Audit: aria-modal means Tab stays inside the sheet, and the ranges are one radio group (arrows choose).
        if (trapTab(e, back.querySelector('.u-range'))) return;
        uPresetKey(e);
      });
    }
    var S = SX.uSheet, presets = U_PRESETS.map(function (p) {
      var d = uSheetDates(p, ctx), words = p === 'All history' ? (ctx.first ? 'Since ' + uDateRangeTitle([ctx.first.slice(0, 10), ctx.first.slice(0, 10)]) : '') : uDateRangeTitle(d);
      return '<button type="button" class="u-preset" role="radio" aria-checked="' + (S.period === p) + '" data-us="pick" data-period="' + esc(p) + '"><span>' + esc(p) + '</span><span class="u-preset-dates">' + esc(words) + '</span></button>';
    }).join('');
    clearTimeout(SX.uLeaveT); if (back.removeAttribute) back.removeAttribute('inert');
    back.className = 'u-range-back' + (wide ? ' pop' : ' bottom');
    back.innerHTML = '<div class="u-range" role="dialog" aria-modal="true" aria-labelledby="u-range-title">' +
      '<h2 class="u-range-title" id="u-range-title">Dates</h2>' +
      '<div class="u-presets" role="radiogroup" aria-label="Ranges">' + presets + '</div>' +
      '<label class="u-range-field"><span>A month</span><select id="u-range-month" class="field"><option value="">Choose a month</option>' +
      ctx.months.map(function (m) { return '<option value="' + m + '"' + (S.period === m ? ' selected' : '') + '>' + esc(uRangeTitle(m)) + '</option>'; }).join('') + '</select></label>' +
      '<div class="u-custom' + (S.period === U_CUSTOM ? ' on' : '') + '" id="u-custom"><p class="u-custom-title">Custom dates</p><div class="u-dates">' +
      '<label class="u-range-field"><span>From</span><input type="date" class="field" id="u-from" value="' + S.from + '" max="' + ctx.today + '"></label>' +
      '<label class="u-range-field"><span>To</span><input type="date" class="field" id="u-to" value="' + S.to + '" max="' + ctx.today + '"></label></div>' +
      '<p class="u-range-err" id="u-range-err" role="alert"></p></div>' +
      '<p class="u-range-note">' + esc((ctx.first ? 'History on this Mac starts ' + uDateRangeTitle([ctx.first.slice(0, 10), ctx.first.slice(0, 10)]) + '. ' : '') + 'Days without logs are missing, not zero.') + '</p>' +
      '<div class="u-range-actions"><button type="button" class="cx-btn quiet" data-us="cancel">Cancel</button><button type="button" class="cx-btn primary" data-us="apply" id="u-range-apply">Apply</button></div></div>';
    uSheetPlace();
    uSheetCheck();
    shellHold('dates');
    var focus = S.period === U_CUSTOM ? $('u-from') : back.querySelector('.u-preset[aria-checked="true"]') || $('u-range-month');
    if (focus) focus.focus();
  }
  /** The ranges as a radio group: Up/Left and Down/Right move and choose (wrapping), Home and End go to the ends. */
  function uPresetKey(e) {
    var t = e.target;
    if (!t || !t.classList || !t.classList.contains('u-preset') || e.altKey || e.metaKey || e.ctrlKey) return false;
    var step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1, Home: 'first', End: 'last' }[e.key];
    if (!step) return false;
    var list = Array.prototype.slice.call(document.querySelectorAll('#u-range-back .u-preset'));
    var at = list.indexOf(t), n = list.length;
    if (at < 0 || !n) return false;
    var next = list[step === 'first' ? 0 : step === 'last' ? n - 1 : (at + step + n) % n];
    e.preventDefault();
    uSheetPick(next.getAttribute('data-period'));
    next.focus();
    return true;
  }
  function uSheetPlace() {
    var S = SX.uSheet, panel = document.querySelector('#u-range-back .u-range');
    if (!S || !panel) return;
    panel.style.top = panel.style.left = '';
    if (!S.wide || !S.anchor || !S.anchor.getBoundingClientRect) return;
    var r = S.anchor.getBoundingClientRect(), w = Math.min(380, innerWidth - 32), left = Math.min(Math.max(16, r.right - w), innerWidth - 16 - w);
    var top = r.bottom + 8, room = innerHeight - top - 16;
    if (room < 420 && r.top > room) top = Math.max(16, r.top - 8 - Math.min(panel.scrollHeight, innerHeight - 32));
    panel.style.left = Math.round(left) + 'px';
    panel.style.top = Math.round(top) + 'px';
    panel.style.maxHeight = Math.round(innerHeight - top - 16) + 'px';
  }
  // In place, never rebuilt: the radios, the month and the two dates follow the choice.
  function uSheetPick(period) {
    var S = SX.uSheet;
    if (!S) return;
    S.period = period;
    var d = uSheetDates(period, S.ctx);
    S.from = d[0]; S.to = d[1];
    $('u-from').value = S.from; $('u-to').value = S.to;
    $('u-range-month').value = U_MONTH_RE.test(period) ? period : '';
    uSheetCheck();
  }
  function uSheetInput(e) {
    var S = SX.uSheet;
    if (!S) return;
    if (e.target.id === 'u-range-month') { if (e.target.value) uSheetPick(e.target.value); return; }
    if (e.target.id !== 'u-from' && e.target.id !== 'u-to') return;
    S.period = U_CUSTOM; S.from = $('u-from').value; S.to = $('u-to').value;
    $('u-range-month').value = '';
    uSheetCheck();
  }
  function uSheetCheck() {
    var S = SX.uSheet;
    if (!S) return;
    // One Tab stop for the group: the checked range, or the first one while a month or custom dates are in force.
    var presets = document.querySelectorAll('#u-range-back .u-preset'), anyOn = false;
    presets.forEach(function (b) { var on = b.getAttribute('data-period') === S.period; anyOn = anyOn || on; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
    if (!anyOn && presets.length) presets[0].tabIndex = 0;
    var err = S.period === U_CUSTOM ? uCustomError(S.from, S.to) : '';
    $('u-custom').classList.toggle('on', S.period === U_CUSTOM);
    $('u-range-err').textContent = err;
    $('u-range-apply').disabled = !!err;
    return err;
  }
  function uSheetApply() {
    var S = SX.uSheet;
    if (!S || uSheetCheck()) return;
    SX.uPeriod = S.period;
    if (S.period === U_CUSTOM) { SX.uFrom = S.from; SX.uTo = S.to; }
    uCloseRange(true);
    uPeriodChanged();
    paintUsage();
    uRefocus(S);
  }
  function uCloseRange(applied) {
    var S = SX.uSheet, back = $('u-range-back');
    SX.uSheet = null;
    // 7.0.110 audit A1: the Dates sheet fades out over 150 ms (u-leaving), its content kept until the fade is done, and
    // takes no taps meanwhile. Opening again first (uOpenRange sets the class) cancels the clean-up.
    if (back) {
      back.classList.add('u-leaving'); back.setAttribute('inert', '');
      clearTimeout(SX.uLeaveT);
      SX.uLeaveT = setTimeout(function () { if (SX.uSheet || !back.classList.contains('u-leaving')) return; back.className = 'u-range-back hidden'; back.innerHTML = ''; back.removeAttribute('inert'); }, 160);
    }
    shellFree('dates');
    if (applied) return;
    // A narrow Period menu left on Custom dates goes back to the range in force.
    if (S && !S.wide) paintUsage(); else if (SX.uDeferred) paintUsage();
    uRefocus(S);
  }
  function uRefocus(S) {
    if (!S || !S.anchor) return;
    var a = S.anchor;
    if (!document.body.contains(a)) {
      var sel = a.id ? '#' + a.id : a.getAttribute('data-sx') ? '[data-sx="' + a.getAttribute('data-sx') + '"]' : a.classList.contains('u-rangelink') ? '#u-card [data-u="range"]' : '.u-rangebtn';
      a = document.querySelector('#sessions-usage ' + sel) || document.querySelector('#sessions-usage #usage-period');
    }
    // A page that moved on (Back under the sheet, a repaint without the button) still lands focus somewhere visible.
    if (a && a.focus && shownEl(a)) a.focus(); else focusAfterRoute();
  }

  // Wired once, the first time Usage shows: the breakpoint, resizes, and the finger that holds a repaint back.
  function uWire() {
    if (SX.uWired) return;
    var box = $('sessions-usage');
    if (!box) return;
    SX.uWired = true;
    box.addEventListener('click', function (e) { var t = e.target.closest('[data-u]'); if (t && box.contains(t)) uUsageAction(t); });
    box.addEventListener('change', uUsageChange);
    box.addEventListener('toggle', function (e) {
      if (e.target.classList.contains('u-breakdown')) SX.uBreakOpen = e.target.open;
      if (e.target.classList.contains('u-cols')) { SX.uColsOpen = e.target.open; if (!e.target.open) setTimeout(uFlush, 0); }
    }, true);
    box.addEventListener('pointerdown', function () { SX.uPointer = true; }, true);
    var release = function () { if (!SX.uPointer) return; SX.uPointer = false; if (SX.uDeferred || SX.uRedraw) setTimeout(uFlush, 400); };
    document.addEventListener('pointerup', release, true);
    document.addEventListener('pointercancel', release, true);
    document.addEventListener('pointerdown', function (e) {
      if (SX.uPinned && !e.target.closest('#u-chart')) { SX.uPinned = null; uTipHide(); }
      var cols = box.querySelector('.u-cols[open]');
      if (cols && !cols.contains(e.target)) cols.removeAttribute('open');
    });
    box.addEventListener('focusout', function () { setTimeout(function () { if (SX.uDeferred || SX.uRedraw) uFlush(); }, 0); });
    try {
      var mq = window.matchMedia(U_WIDE_MQ), onMq = function () { if (SX.view === 'usage' && SX.usage) paintUsage(true); };
      if (mq.addEventListener) mq.addEventListener('change', onMq); else if (mq.addListener) mq.addListener(onMq);
    } catch (_e) { /* no media queries: the vertical layout stays */ }
    var timer = null;
    window.addEventListener('resize', function () {
      clearTimeout(timer);
      timer = setTimeout(function () {
        if (SX.uSheet) uSheetPlace();
        if (!SX.uWideShown || SX.view !== 'usage') return;
        if (uHeld()) SX.uRedraw = true; else uDrawWide();
      }, 150);
    });
  }
  // The viewer's last range, scale and chart choices, checked before use (the stored words could be from an older page).
  function uLoadPrefs() {
    if (SX.uPrefsLoaded) return;
    SX.uPrefsLoaded = true;
    var p = readStore(SX_PREFS);
    if (uKnownPeriod(p.uPeriod) && (p.uPeriod !== U_CUSTOM || !uCustomError(p.uFrom, p.uTo))) { SX.uPeriod = p.uPeriod; SX.uFrom = p.uFrom || ''; SX.uTo = p.uTo || ''; }
    if (['all', 'new', 'value'].indexOf(p.uMeasure) >= 0) SX.uMeasure = p.uMeasure;
    if (['tool', 'model', 'type'].indexOf(p.uSeries) >= 0) SX.uSeries = p.uSeries;
    if (['daily', 'weekly', 'monthly'].indexOf(p.uScale) >= 0) SX.uScale = p.uScale;
    SX.uLines = p.uLines === true;
  }

  // ── COS cost view (SessionUsageView.swift CosCostView 1773-2009, CosCostPresentation) ──
  var COS_CATS = {
    dictation: ['Dictation', 'dictation', 'dictations'],
    transcription: ['Transcription cleanup', 'cleanup', 'cleanups'],
    dictationBeforeSplit: ['Dictation and transcripts, before Oct 20', 'cleanup', 'cleanups'],
    meetingNotes: ['Meeting notes', 'note or summary', 'notes and summaries'],
    answers: ['Answers', 'answer', 'answers'],
    liveAndUpkeep: ['Live help and upkeep', 'check', 'checks'],
    memoryIndexing: ['Memory indexing', 'indexing call', 'indexing calls'],
    other: ['Other', 'other call', 'other calls'],
    work: ['Work', 'background call', 'background calls'],
    sessionFinding: ['Finding sessions', 'search', 'searches']
  };
  var COS_FIELDS = ['calls', 'measuredCalls', 'measuredUSD', 'measuredTokens', 'unpricedMeasuredCalls', 'unpricedLedgerTokens', 'estimatedCalls', 'estimatedUSD', 'estimatedPricedCalls', 'estimatedTokens', 'addsToTotalUSD', 'addsUnlessCursorFeedUSD', 'approximateMatches'];
  function cosCount(cat, n) { var c = COS_CATS[cat] || COS_CATS.other; return uNum(n) + ' ' + (n === 1 ? c[1] : c[2]); }
  // A category this page does not know joins Other, so every row keeps one of Control's titles.
  function cosRows(report) {
    var by = {};
    (report.rows || []).forEach(function (row) {
      var cat = COS_CATS[row.category] ? row.category : 'other';
      var acc = by[cat] || (by[cat] = { category: cat });
      COS_FIELDS.forEach(function (k) { acc[k] = (acc[k] || 0) + (Number(row[k]) || 0); });
    });
    return Object.keys(by).map(function (k) { return by[k]; });
  }
  function cosSum(rows, k) { return rows.reduce(function (s, r) { return s + (Number(r[k]) || 0); }, 0); }
  function cosUsageState(su) {
    if (!su) return 'unavailable';
    if (Number(su.pendingFiles) > 0 || (su.cursorFeed && su.cursorFeed.pending === true)) return 'importing';
    return 'ready';
  }
  function cosCostHtml(d) {
    var report = d.cosCost, su = d.sessionUsage;
    if (!report) return '<div class="sx-uempty">Reading what COS used.</div>';
    var rows = cosRows(report), overhead = rows.filter(function (r) { return r.category !== 'work'; });
    var workRow = rows.filter(function (r) { return r.category === 'work'; })[0] || null;
    var work = report.work || {}, sessions = report.sessions || {};
    var reading = (Number(sessions.stillReading) || 0) > 0 || sessions.busy === true;
    var us = cosUsageState(su);
    // The total the person ran: Usage's API value in the window, plus COS spend Usage cannot see.
    var lo = report.windowStart || '', hi = report.windowEnd || '';
    var buckets = (su && su.buckets) || [];
    var inWin = function (b) { return (!lo || b.day >= lo) && (!hi || b.day <= hi); };
    var cursorHeld = !!(su && su.cursorFeed && su.cursorFeed.lastSuccessAt) || buckets.some(function (b) { return b.provider === 'Cursor' && inWin(b); });
    var ran = buckets.filter(inWin).reduce(function (s, b) { return s + (Number(b.estimatedUSD) || 0); }, 0) +
      rows.reduce(function (s, r) { return s + (Number(r.addsToTotalUSD) || 0) + (cursorHeld ? 0 : (Number(r.addsUnlessCursorFeedUSD) || 0)); }, 0) +
      (Number(work.addsToTotalUSD) || 0);
    var ranPartial = us !== 'unavailable' && buckets.some(function (b) { return inWin(b) && (Number(b.pricedEvents) || 0) < (Number(b.events) || 0); });
    var total = cosSum(overhead, 'calls'), measured = cosSum(overhead, 'measuredCalls'), estimated = cosSum(overhead, 'estimatedCalls');
    var usd = cosSum(overhead, 'measuredUSD');
    var measuredPartial = overhead.some(function (r) { return r.unpricedMeasuredCalls > 0 || r.unpricedLedgerTokens > 0; });
    var workUSD = (Number(work.measuredUSD) || 0) + (workRow ? workRow.measuredUSD : 0);
    var workTokens = (Number(work.measuredTokens) || 0) + (workRow ? workRow.measuredTokens : 0);
    var callWord = total === 1 ? 'call' : 'calls';

    // The headline: the answer, then what it leaves out (headlineParts).
    var answer, caveat = '';
    if (!report.auditFound && total === 0) { answer = 'COS has no record of its calls on this Mac yet.'; caveat = ' The record starts with its first one.'; }
    else if (total === 0) {
      var withoutCalls = overhead.some(function (r) { return r.measuredTokens > 0; }) || workTokens > 0 || (Number(work.widerTokens) || 0) > 0;
      answer = withoutCalls ? 'COS made no counted calls in the last 30 days.' : 'COS made no calls in the last 30 days.';
      caveat = withoutCalls ? ' Its Work and background usage is below.' : '';
    } else if (measured <= 0) {
      answer = 'COS made ' + uNum(total) + ' ' + callWord + ' in the last 30 days.';
      caveat = reading ? ' Still reading the session logs that could hold their cost.'
        : sessions.failed ? ' COS could not read the usage history, so the session logs that could hold their cost are missing from this pass.'
        : ' This server doesn’t measure their cost yet.';
    } else {
      var lead = reading || sessions.failed ? 'Measured so far: COS used ' : 'Measured: COS used ';
      var usdText = uMoney(usd) + (measuredPartial ? '+' : ''), ranText = uMoney(ran) + (ranPartial ? '+' : '');
      if (usd <= 0) answer = 'COS made ' + uNum(total) + ' ' + callWord + ' in the last 30 days. ' + uNum(measured) + ' were measured, on models with no verified price.';
      else if (us === 'unavailable' || ran <= 0 || usd > ran) answer = lead + usdText + ' in the last 30 days.';
      else if (us === 'importing') answer = lead + usdText + ' of the ' + ranText + ' read so far in the last 30 days.';
      else answer = lead + usdText + ' of the ' + ranText + ' you ran in the last 30 days.';
      if (estimated > 0 && usd > 0) caveat = ' ' + uNum(estimated) + ' more ' + (estimated === 1 ? 'call has' : 'calls have') + ' only character counts, so the real figure is higher.';
    }
    if (report.auditUnreadable) {
      if (total === 0) { answer = 'COS could not read its record of calls, so there is no count to show.'; caveat = ''; }
      else caveat += ' COS could not read its record of calls, so some are missing here.';
    }
    var html = '<h2 class="sx-cost-head">' + esc(answer) + (caveat ? '<span>' + esc(caveat) + '</span>' : '') + '</h2>';
    var showsDollars = rows.some(function (r) { return r.measuredUSD > 0 || r.estimatedUSD > 0; }) || (Number(work.widerUSD) || 0) > 0;
    if (showsDollars) html += '<p class="sx-cost-api">These are API values: what the same calls would cost at standard API rates. They aren’t your bill.</p>';

    var status = [];
    if (reading) { var n = Number(sessions.stillReading) || 0; status.push(['', n > 0 ? 'Still reading ' + uNum(n) + ' ' + (n === 1 ? 'session' : 'sessions') + '. These figures will grow until it finishes.' : 'Still reading. The usage history was busy, so these figures may grow.']); }
    if (us === 'importing') {
      var files = Number(su.pendingFiles) || 0;
      status.push(['warn', files > 0 ? 'Usage is still reading ' + uNum(files) + ' log ' + (files === 1 ? 'file' : 'files') + ', so the total will grow and the share will settle.' : 'Usage is still reading your Cursor usage, so the total will grow and the share will settle.']);
    } else if (us === 'unavailable') status.push(['warn', 'Usage has not been read yet, so there is no total to compare this with.']);
    if (status.length) html += '<div class="sx-cost-status">' + status.map(function (s) { return '<p class="' + s[0] + '">' + esc(s[1]) + '</p>'; }).join('') + '</div>';

    // Category rows (rowLines): measured first, largest first; then estimated; then tokens with no
    // price; then empty rows. Dictation and Transcription cleanup always show.
    if (total > 0 || overhead.some(function (r) { return r.measuredTokens > 0; })) {
      var list = overhead.slice();
      ['dictation', 'transcription'].forEach(function (c) { if (!list.some(function (r) { return r.category === c; })) { var e = { category: c }; COS_FIELDS.forEach(function (k) { e[k] = 0; }); list.push(e); } });
      var rank = function (r) { return r.measuredUSD > 0 ? 0 : r.estimatedUSD > 0 ? 1 : (r.calls > 0 || r.measuredTokens > 0 ? 2 : 3); };
      var size = function (r) { return r.measuredUSD > 0 ? r.measuredUSD : r.estimatedUSD > 0 ? r.estimatedUSD : r.calls; };
      list.sort(function (a, b) { return (rank(a) - rank(b)) || (size(b) - size(a)) || (a.category < b.category ? -1 : 1); });
      var peak = list.reduce(function (m, r) { return Math.max(m, r.measuredUSD + r.estimatedUSD); }, 0);
      html += '<div class="sx-cost-rows">' + list.map(function (r) { return cosRowHtml(r, peak); }).join('') + '</div>';
    }

    // Work: what a person chose, under the figure rather than inside it.
    var workCount = !work.handoffsFound ? 'This Mac has no record of Work runs.' : !(Number(work.runs) > 0) ? 'No Work runs in the last 30 days' : uNum(work.runs) + ' ' + (Number(work.runs) === 1 ? 'run' : 'runs') + ' you started';
    var workPartial = (Number(work.unpricedEvents) || 0) > 0 || (workRow ? workRow.unpricedMeasuredCalls > 0 : false);
    var workFigure = workUSD > 0 ? uMoney(workUSD) + (workPartial ? '+' : '') : workTokens > 0 ? 'No price' : '';
    var wider = (Number(work.widerUSD) || 0) + (workRow ? workRow.measuredUSD : 0);
    var widerPartial = (Number(work.widerUnpricedEvents) || 0) > 0 || (workRow ? workRow.unpricedMeasuredCalls > 0 : false);
    var workLines = [];
    if (wider - workUSD >= 0.01) workLines.push(['strong', uMoney(wider) + (widerPartial ? '+' : '') + ' if you count what you did later in those sessions.']);
    if (work.handoffsFound && Number(work.runs) > 0) workLines.push(['', 'From each run’s session log, from its start until you next typed in that session or its last turn finished. Not part of the figure above.']);
    if (workRow && workRow.estimatedCalls > 0) workLines.push(['', 'Plus ' + cosCount('work', workRow.estimatedCalls) + (workRow.estimatedUSD > 0 ? ', ' + uAtLeast(workRow.estimatedUSD) + ' estimated' : ', no verified price') + '.']);
    var unproven = Number(work.unprovenRuns) || 0;
    if (unproven > 0) workLines.push(['', uNum(unproven) + ' ' + (unproven === 1 ? 'run has' : 'runs have') + ' no provable end, so ' + (unproven === 1 ? 'it is' : 'they are') + ' only in the wider figure.']);
    var noLogs = Number(work.runsWithoutLogs) || 0;
    if (noLogs > 0) workLines.push(['', uNum(noLogs) + ' ' + (noLogs === 1 ? 'run' : 'runs') + ' left no log COS can read, so ' + (noLogs === 1 ? 'it isn’t' : 'they aren’t') + ' counted.']);
    html += '<div class="sx-work"><div class="sx-work-top"><div><b class="sx-work-title">Work</b><span class="sx-work-count">' + esc(workCount) + '</span></div>' +
      '<div class="sx-work-fig">' + (workFigure ? '<b>' + esc(workFigure) + '</b>' : '') + (workTokens > 0 ? '<span>' + uShort(workTokens) + ' tokens, measured</span>' : '') + '</div></div>' +
      workLines.map(function (l) { return '<p class="' + l[0] + '">' + esc(l[1]) + '</p>'; }).join('') + '</div>';

    // Footer: the notes, then how this is counted.
    var notes = [];
    if (ranPartial) {
      var short = measuredPartial || estimated > 0 || (Number(sessions.compressed) || 0) > 0 || (Number(sessions.noLogs) || 0) > 0 || reading;
      notes.push(short ? 'Some of your own sessions use models with no verified price, and COS’s own figure leaves some calls out too. Neither side is complete, so the share can be higher or lower.'
        : 'Some of your own sessions use models with no verified price. They aren’t in the total you ran, so it is higher than shown and COS’s share of it is lower.');
    }
    var compressed = Number(sessions.compressed) || 0, gone = Number(sessions.noLogs) || 0;
    if (compressed > 0) notes.push(uNum(compressed) + ' ' + (compressed === 1 ? 'session is' : 'sessions are') + ' compressed and could not be read, so their cost is not in these figures.');
    if (gone > 0) notes.push(uNum(gone) + ' ' + (gone === 1 ? 'session has' : 'sessions have') + ' no log left on this Mac, so their cost is not in these figures.');
    if (sessions.busy) notes.push('The usage history was busy, so this pass read nothing new. COS tries again soon.');
    if (sessions.failed) notes.push('COS could not read the usage history, so this pass read nothing new. It tries again in 5 minutes.');
    if (!report.runLedgersFound && overhead.some(function (r) { return r.category === 'answers' && r.calls > 0; })) notes.push('This server has no run records, so answers stay estimated.');
    var undated = Number(report.undatedCalls) || 0, unreadable = Number(report.unreadableRows) || 0;
    if (undated > 0) notes.push(uNum(undated) + ' ' + (undated === 1 ? 'call has' : 'calls have') + ' no readable date, so ' + (undated === 1 ? 'it isn’t' : 'they aren’t') + ' in these 30 days.');
    if (unreadable > 0) notes.push(uNum(unreadable) + ' ' + (unreadable === 1 ? 'line' : 'lines') + ' could not be read at all.');
    var approximate = cosSum(rows, 'approximateMatches');
    var method = [
      'Measured means the provider reported the tokens, in a session log or a record COS keeps. Estimated means COS only has the length of the text, so it divides characters by four and uses the model’s plain rate. Cache reads and system prompts aren’t in that, which is why an estimate says at least.',
      'Estimated figures stay out of every measured total. Rates are standard API rates, checked ' + (report.ratesCheckedOn ? uDayWords(report.ratesCheckedOn) : 'recently') + '. A model with no verified rate shows tokens and No price, never $0. A dollar figure that leaves out some calls with no rate ends in a +.',
      'The total you ran is what Usage counted in these 30 days, plus COS calls Usage can’t see because they keep no session log.',
      'A Work run counts from its start until you next typed in that session, another session messaged it, or its last turn finished. COS tells a typed turn from a tool result by the row’s type and never reads the words. Background work the run started counts as the run. With none of those endings in the log, a run has no provable end and stays in the wider figure only. The wider figure is everything in those sessions from the first run’s start, and it stays out of every share.'
    ];
    if (approximate > 0) method.push(uNum(approximate) + ' ' + (approximate === 1 ? 'call was' : 'calls were') + ' matched to ' + (approximate === 1 ? 'its run' : 'their runs') + ' by time and model, because older servers write no id. Newer rows carry one.');
    method.push('Only counts, dates and model names are read from these logs.');
    html += '<div class="sx-cost-foot">' + notes.map(function (n) { return '<p>' + esc(n) + '</p>'; }).join('') +
      '<details class="sx-how"><summary>How this is counted</summary>' + method.map(function (l) { return '<p>' + esc(l) + '</p>'; }).join('') + '</details></div>';
    return html;
  }
  // One category (rowLine): what a person got, a bar (measured solid, an estimated floor paler
  // after it), and the dollars or the word for what the row has instead.
  function cosRowHtml(r, peak) {
    var title = (COS_CATS[r.category] || COS_CATS.other)[0];
    var tokens = uShort(r.measuredTokens + (r.measuredCalls === 0 ? r.estimatedTokens : 0)) + ' tokens';
    var count = r.calls > 0 ? cosCount(r.category, r.calls) : r.measuredTokens > 0 ? 'Counted by the day' : 'None in the last 30 days';
    var figure = '', detail = '', evidence = 'none', mix = [];
    if (r.calls > 0 || r.measuredTokens > 0) {
      if (r.measuredCalls > 0 && r.estimatedCalls > 0) {
        var rest = r.estimatedPricedCalls > 0 && r.estimatedPricedCalls < r.estimatedCalls ? uNum(r.estimatedPricedCalls) + ' of the ' + uNum(r.estimatedCalls) + ' others' : 'the rest';
        mix.push(uNum(r.measuredCalls) + ' measured' + (r.estimatedUSD > 0 ? ', ' + uAtLeast(r.estimatedUSD) + ' estimated for ' + rest : ', no verified price for the rest') + '.');
      }
      var partial = r.measuredUSD > 0 && (r.unpricedMeasuredCalls > 0 || r.unpricedLedgerTokens > 0);
      if (r.measuredUSD > 0 && r.unpricedMeasuredCalls > 0) mix.push(uNum(r.unpricedMeasuredCalls) + ' measured ' + (r.unpricedMeasuredCalls === 1 ? 'call has' : 'calls have') + ' no verified price, so the dollars are a floor.');
      if (r.measuredUSD > 0 && r.unpricedLedgerTokens > 0) mix.push(uShort(r.unpricedLedgerTokens) + ' tokens counted by the day have no verified price, so the dollars are a floor.');
      if (r.measuredUSD > 0) { evidence = 'measured'; figure = uMoney(r.measuredUSD) + (partial ? '+' : ''); detail = tokens + ', measured'; }
      else if (r.measuredTokens > 0 && r.estimatedCalls === 0) { evidence = 'noprice'; figure = 'No price'; detail = tokens; }
      else if (r.estimatedUSD > 0) { evidence = 'estimated'; figure = 'Estimated'; detail = uAtLeast(r.estimatedUSD); }
      else { evidence = 'noprice'; figure = 'No price'; detail = tokens; }
    }
    var m = peak > 0 ? Math.min(1, r.measuredUSD / peak) : 0, e = peak > 0 ? Math.min(1 - m, r.estimatedUSD / peak) : 0;
    return '<div class="sx-cost-row"><div class="sx-cost-name"><b>' + esc(title) + '</b><span>' + esc(count) + '</span>' + (mix.length ? '<span class="mix">' + esc(mix.join(' ')) + '</span>' : '') + '</div>' +
      '<div class="sx-cost-bar" aria-hidden="true">' + (m > 0 ? '<span class="m" style="width:' + (m * 100).toFixed(2) + '%"></span>' : '') + (e > 0 ? '<span class="e" style="width:' + (e * 100).toFixed(2) + '%"></span>' : '') + '</div>' +
      '<div class="sx-cost-fig ' + evidence + '">' + (figure ? '<b>' + esc(figure) + '</b>' : '') + (detail ? '<span>' + esc(detail) + '</span>' : '') + '</div></div>';
  }

  // ── Settings ────────────────────────────────────────────
  function paintAppearance() {
    var choice = window.CosTheme ? window.CosTheme.choice() : 'system';
    document.querySelectorAll('[data-theme-choice]').forEach(function (b) {
      var on = b.getAttribute('data-theme-choice') === choice;
      b.setAttribute('aria-pressed', String(on));
      b.querySelector('.value').innerHTML = on ? '<span class="check">✓</span>' : '';
    });
  }
  // 7.0.53: the look rows (Settings), as the theme rows.
  function paintLook() {
    var choice = window.CosLook ? window.CosLook.choice() : 'amber';
    document.querySelectorAll('[data-look-choice]').forEach(function (b) {
      var on = b.getAttribute('data-look-choice') === choice;
      b.setAttribute('aria-pressed', String(on));
      b.querySelector('.value').innerHTML = on ? '<span class="check">✓</span>' : '';
    });
  }
  // F1: the summary size rows (Settings). A new size may shrink the summary, so the held height (storyHold) starts over.
  function paintStorySize() {
    var choice = window.CosStorySize ? window.CosStorySize.choice() : 'auto';
    document.querySelectorAll('[data-story-choice]').forEach(function (b) {
      var on = b.getAttribute('data-story-choice') === choice;
      b.setAttribute('aria-pressed', String(on));
      b.querySelector('.value').innerHTML = on ? '<span class="check">✓</span>' : '';
    });
    BRIEF.heldPx = 0;
    var s = $('today-story'); if (s && s.style) s.style.minHeight = '';
  }
  var codeTimer = null;
  var PHONE_LINK = { generation: 0, pending: null };
  var DEVICE_CODE = { generation: 0, current: null };
  // A QR as inline SVG from vendor/qrcode-encoder.js (window.COSQR). Only numbers reach the
  // markup; the text is encoded, never inserted. Empty when the encoder did not load.
  function qrSvg(text) {
    if (!window.COSQR || !window.COSQR.matrix) return '';
    var m; try { m = window.COSQR.matrix(text); } catch (_e) { return ''; }
    var n = m.size, q = 4, d = '';
    for (var y = 0; y < n; y++) for (var x = 0; x < n; x++) if (m.data[y * n + x]) d += 'M' + (x + q) + ' ' + (y + q) + 'h1v1h-1z';
    var w = n + q * 2;
    return '<svg class="qr" viewBox="0 0 ' + w + ' ' + w + '" role="img" aria-label="Sign-in QR code" shape-rendering="crispEdges"><rect width="' + w + '" height="' + w + '" fill="#fff"/><path d="' + d + '" fill="#000"/></svg>';
  }
  function showDeviceCode() {
    var panel = $('device-code-panel');
    if (!panel) return;
    var generation = ++DEVICE_CODE.generation;
    DEVICE_CODE.current = null;
    clearInterval(codeTimer); codeTimer = null;
    panel.classList.remove('hidden');
    panel.innerHTML = '<p>Getting a code</p>';
    // Wait for the address too: a quick code must never paint a local/HTTP QR while the trusted link is loading.
    return Promise.all([loadTailnetUrl(true), api('/api/web-session/device-code', { method: 'POST', body: {} })]).then(function (answers) {
      if (generation !== DEVICE_CODE.generation || $('device-code-panel') !== panel) return;
      var d = answers[1];
      DEVICE_CODE.current = { panel: panel, code: d.code, expires: toDate(d.expiresAt), painted: '' };
      paintDeviceCode();
      if (DEVICE_CODE.current) codeTimer = setInterval(paintDeviceCode, 1000);
    }).catch(function (err) {
      if (generation === DEVICE_CODE.generation && $('device-code-panel') === panel) panel.innerHTML = '<p class="status-line error">' + esc(err.message) + '</p>';
    });
  }
  function phoneLinkUrl() { return state.tailnetUrl || (location.origin + '/control'); }
  function paintDeviceCode() {
    var c = DEVICE_CODE.current;
    if (!c) return;
    if ($('device-code-panel') !== c.panel) { clearInterval(codeTimer); codeTimer = null; DEVICE_CODE.current = null; return; }
    var left = c.expires ? Math.ceil((c.expires.getTime() - Date.now()) / 1000) : 0;
    if (left <= 0) {
      clearInterval(codeTimer); codeTimer = null; DEVICE_CODE.current = null;
      c.panel.innerHTML = '<p>That code expired. Choose Use COS on another phone or browser for a new one.</p>';
      return;
    }
    var url = phoneLinkUrl(), key = url + '\n' + c.code;
    if (c.painted !== key) {
      // Same one-use code and deadline when the address changes; only the destination changes.
      var link = url + (url.indexOf('?') >= 0 ? '&' : '?') + 'code=' + encodeURIComponent(c.code);
      c.panel.innerHTML = qrSvg(link) +
        '<p class="qr-hint">Scan with your phone\'s camera to sign it in.</p>' +
        '<p>Or open <span class="url">' + esc(url) + '</span> on the phone and type this code:</p>' +
        '<span class="code">' + esc(c.code) + '</span><p id="device-code-left"></p>';
      c.painted = key;
    }
    var el = $('device-code-left');
    if (el) el.textContent = 'Works once, for ' + (left >= 60 ? Math.ceil(left / 60) + ' more min' : left + ' more sec') + '.';
  }
  function recommendedPhoneUrl(d) {
    // New servers check the certificate AND the running listener. Older servers keep their HTTP-first contract.
    var url = d.phoneUrl || d.magicDnsUrl || d.ipv4Url || d.magicDnsHttpsUrl || '';
    // Already using HTTPS on that same host: an older server must not send this browser back to HTTP.
    try { if (location.protocol === 'https:' && new URL(url).hostname === location.hostname && new URL(url).protocol === 'http:') return location.origin + '/control'; } catch (_e) {}
    return url;
  }
  function loadTailnetUrl(force) {
    if (PHONE_LINK.pending && !force) return PHONE_LINK.pending;
    var generation = ++PHONE_LINK.generation;
    var read = api('/api/tailscale/web-url').then(function (d) {
      if (generation !== PHONE_LINK.generation) return PHONE_LINK.pending || phoneLinkUrl();
      state.tailnetUrl = recommendedPhoneUrl(d);
      var el = $('tailnet-url'); if (el) el.textContent = state.tailnetUrl || 'Tailscale is not running on the Mac';
      paintDeviceCode();
      return phoneLinkUrl();
    }, function () {
      if (generation !== PHONE_LINK.generation) return PHONE_LINK.pending || phoneLinkUrl();
      // An unavailable refresh does not revoke the last usable address or downgrade its QR.
      var el = $('tailnet-url'); if (el) el.textContent = state.tailnetUrl || 'Tailscale address unavailable';
      return phoneLinkUrl();
    });
    PHONE_LINK.pending = read.then(function (url) { if (generation === PHONE_LINK.generation) PHONE_LINK.pending = null; return url; });
    return PHONE_LINK.pending;
  }
  function copyPhoneLink() {
    var fresh = loadTailnetUrl(true);
    // Start the clipboard write in the tap itself. Safari may lose its user gesture after a network await;
    // a promised ClipboardItem lets the bytes wait for the canonical address without copying an older HTTP link.
    if (navigator.clipboard && navigator.clipboard.write && window.ClipboardItem && window.Blob) {
      try {
        var item = new window.ClipboardItem({ 'text/plain': fresh.then(function (link) { return new window.Blob([link], { type: 'text/plain' }); }) });
        return navigator.clipboard.write([item]).then(function () { toast('Link copied'); }, function () { return fresh.then(function (link) { toast(link); }); });
      } catch (_e) { /* an older clipboard implementation: use the existing selected-text fallback below */ }
    }
    return fresh.then(function (link) { return copyText(link).then(function () { toast('Link copied'); }, function () { toast(link); }); });
  }

  // Use the existing Settings refresh/resume lifecycle; no polling while the page sits idle.
  document.addEventListener('click', function (e) {
    if (state.pane === 'settings' && e.target && e.target.closest && e.target.closest('[data-set="refresh"]')) loadTailnetUrl(true);
  });

  // ── Ask sheet (⌘K) ──────────────────────────────────────
  var JUMPS = [
    ['today', 'Today'], ['messages', 'Messages'], ['speakers', 'Speakers'], ['meetings', 'Meetings'], ['memories', 'Memories'],
    ['threads', 'Threads'], ['sessions', 'Sessions'], ['work', 'Work'], ['dictation', 'Dictation'], ['usage', 'Usage'], ['settings', 'Settings']
  ];
  // ⌘K's File to Work inbox (Control's todaySubmitAsk, ActivityWindow.swift 8810): the words become a task in the Work
  // inbox, in Control's taskDomain (quilt when the server has it, else the first domain it lists: reconcileTaskDomain),
  // through POST /api/tasks/capture,
  // the route Work's Add task uses. One captureId per text: a second tap, or a retry after a lost answer, files it once.
  var ASK_FILE = { text: '', id: '', busy: false, domains: null, note: null };
  // The result shows on the row itself, so it is in view wherever the sheet is (W5-r2: a status line under the sheet
  // at 1000x703 hid a refusal), and a toast says it too.
  function fileNoteHtml(q) {
    var n = ASK_FILE.note && ASK_FILE.note.text === q ? ASK_FILE.note : null;
    if (n) return '<span class="note' + (n.error ? ' file-error' : '') + '" role="' + (n.error ? 'alert' : 'status') + '">' + esc(n.line) + '</span>';
    return '<span class="note">' + esc('As a task in ' + fileDomainLabel()) + '</span>';
  }
  function fileDomainEntry() {
    var d = ASK_FILE.domains || [];
    return d.filter(function (x) { return x && x.name === 'quilt'; })[0] || d.filter(function (x) { return x && x.name; })[0] || null;
  }
  function fileDomain() { var e = fileDomainEntry(); return e ? e.name : 'quilt'; }
  function fileDomainLabel() { var e = fileDomainEntry(); return (e && e.label) || domainLabel(fileDomain()); }
  function loadFileDomains() {
    if (ASK_FILE.domains) return Promise.resolve();
    return api('/api/domains').then(function (d) { ASK_FILE.domains = (d && Array.isArray(d.domains)) ? d.domains : []; }, function () { ASK_FILE.domains = null; });
  }
  function fileToInbox(text) {
    if (ASK_FILE.busy || !text) return;
    if (ASK_FILE.text !== text) { ASK_FILE.text = text; ASK_FILE.id = webJobId(); }
    ASK_FILE.busy = true; ASK_FILE.note = null; renderAskFile();
    loadFileDomains().then(function () {
      return api('/api/tasks/capture', { method: 'POST', body: { domain: fileDomain(), text: text, section: 'inbox', captureId: ASK_FILE.id }, timeoutMs: 20000 });
    }).then(function () {
      ASK_FILE.busy = false; ASK_FILE.text = ''; ASK_FILE.note = null;
      var box = $('ask-q'); if (box && box.value.trim() === text) { box.value = ''; renderAsk(); }
      renderAskFile();
      toast('Filed to the Work inbox.');
      if (PANES.work && PANES.work.intakeChanged) PANES.work.intakeChanged();   // Work reads its board again when it opens
    }, function (err) {
      ASK_FILE.busy = false;
      var line = 'Not filed: ' + ((err && err.message) || 'your Mac did not answer') + ' Filing again is safe.';
      ASK_FILE.note = { text: text, line: line, error: true };
      renderAskFile();
      toast(line);
    });
  }
  function renderAskFile() {
    var b = document.querySelector('#ask-results [data-action="ask-file"]'); if (!b) return;
    b.disabled = ASK_FILE.busy;
    var g = b.querySelector('.grow'); if (!g) return;
    var q = ($('ask-q') && $('ask-q').value.trim()) || '';
    g.innerHTML = esc(ASK_FILE.busy ? 'Filing\u2026' : 'File to Work inbox') + fileNoteHtml(q);
  }
  // ── files with Ask COS (11/07, Miles: "Sometimes I need to pass context via a screenshot, photo or file") ──
  // The COS chat's own clip, chips, limits and upload (panes/cos-chat.js, W.cosChat.attach): photos, PDF, TXT, MD, CSV,
  // JSON, XLSX, MP4 and MOV, within the per-message limit, pasted, dropped or picked. They go with Ask COS only; the sheet's other rows take
  // words. Ask COS waits for every upload, and a file that failed has to be retried or removed first. Closing the sheet
  // keeps them for the next Ask in this tab.
  var ASK_FILES = null, ASK_SENDING = false;
  function askKit() { var c = window.COSWeb && window.COSWeb.cosChat; return c && c.attach ? c.attach : null; }
  function askFiles() {
    var kit = askKit(); if (!kit) return null;
    if (!ASK_FILES) ASK_FILES = kit.box({
      changed: paintAskFiles,
      removed: function () { setStatus($('ask-status'), ''); },
      signedOut: function () { setStatus($('ask-status'), 'This browser was signed out. Your files are kept. Sign in, then tap Retry on each file.', true); }
    });
    return ASK_FILES;
  }
  function askFilesState() {
    var kit = askKit(), b = ASK_FILES;
    if (!kit || !b || !b.atts.length) return 'none';
    return kit.pending(b) ? 'waiting' : kit.failed(b) ? 'failed' : 'ready';
  }
  function paintAskClip() {
    var slot = $('ask-clip'), kit = askKit(); if (!slot) return;
    var on = !!(kit && kit.askOn());
    if (!on) { slot.innerHTML = ''; return; }
    // 6.99.27: Take photo beside the clip (a phone or tablet only; kit.cameraHtml).
    if (!slot.querySelector('[data-ask-file]')) slot.innerHTML = kit.cameraHtml('data-ask-file') + kit.clipHtml('data-ask-file');
    var full = !!(ASK_FILES && ASK_FILES.atts.length >= kit.max);
    Array.prototype.forEach.call(slot.querySelectorAll ? slot.querySelectorAll('.cc-attach') : [], function (l) { l.classList.toggle('full', full); });
    Array.prototype.forEach.call(slot.querySelectorAll ? slot.querySelectorAll('[data-ask-file]') : [], function (i) { i.disabled = full || ASK_SENDING; });
  }
  function paintAskFiles() {
    var kit = askKit(), box = $('ask-files'), b = ASK_FILES; if (!box || !kit) return;
    var st = askFilesState();
    box.innerHTML = st === 'none' ? '' : kit.chipsHtml(b, 'data-action') + '<p class="ask-files-note">' + esc(
      st === 'waiting' ? 'Uploading. Ask COS waits for it.' : st === 'failed' ? 'A file did not upload. Retry it or remove it, then Ask COS.'
        : (b.atts.length === 1 ? 'This file goes' : 'These files go') + ' with Ask COS. Write the question above.') + '</p>';
    box.classList.toggle('hidden', st === 'none');
    paintAskClip(); paintAskRow();
  }
  function addAskFiles(list) {
    var kit = askKit(), b = askFiles(); if (!kit || !b || !list || !list.length) return;
    var refusals = kit.add(b, list);
    setStatus($('ask-status'), refusals.join(' '), !!refusals.length);
    paintAskFiles();
  }
  // The Ask COS row says what it sends, and waits while a file uploads.
  function askRowNote(q) {
    var n = ASK_FILES ? ASK_FILES.atts.length : 0;
    // The files first: on the folded phone the line is cut, and they are what changed.
    return '“' + q + '”' + (n ? ' with ' + (n === 1 ? '1 file' : n + ' files') : '') + (state.pane === 'today' ? (n ? ' and' : ' with') + ' what Today shows' : '');
  }
  function paintAskRow() {
    var row = document.querySelector('#ask-results [data-action="ask-cos"]'); if (!row) return;
    var st = askFilesState();
    row.disabled = ASK_SENDING || st === 'waiting' || st === 'failed';
    var note = row.querySelector('.note'), q = ($('ask-q') && $('ask-q').value.trim()) || '';
    if (note) note.textContent = ASK_SENDING ? 'Sending…' : st === 'waiting' ? 'Waiting for the upload' : askRowNote(q);
  }
  function askSheetSend(q) {
    if (ASK_SENDING) return;
    var kit = askKit(), b = ASK_FILES, st = askFilesState();
    if (st === 'waiting') { setStatus($('ask-status'), 'A file is still uploading. Ask COS when it finishes.'); return; }
    if (st === 'failed') { setStatus($('ask-status'), 'A file did not upload. Retry it or remove it, then Ask COS.', true); return; }
    var files = st === 'ready' ? { attachmentIds: kit.ids(b), atts: kit.sent(b) } : null;
    ASK_SENDING = true; paintAskRow(); paintAskClip();
    var done = function () { ASK_SENDING = false; paintAskRow(); paintAskClip(); };
    askCos(q, $('ask-status'), files).then(function (where) {
      done();
      // Sent: these files went with it. Anything added while it was sending stays for the next Ask.
      if (files && b) b.atts.filter(function (t) { return files.attachmentIds.indexOf(t.mediaId) >= 0; }).forEach(function (t) { kit.remove(b, t.id); });
      closeAsk(); go('messages', Array.isArray(where) ? where : []);
    }).catch(done);
  }
  function openAsk(prefill, opener) {
    loadFileDomains().then(function () { if (!$('ask-sheet').classList.contains('hidden') && $('ask-q').value.trim()) renderAsk(); });
    // S3: Ask remembers where it was opened from, and the page behind it is inert until it closes.
    var sheet = $('ask-sheet'), was = opener || document.activeElement;
    if (sheet.classList.contains('hidden')) ASK_OPENER = was && was !== document.body && !sheet.contains(was) ? was : null;
    sheet.classList.remove('hidden');
    shellHold('ask');
    document.body.style.overflow = 'hidden';
    var input = $('ask-q'); input.value = prefill || '';
    renderAsk(); paintAskFiles(); paintAskClip();
    var kit = askKit(); if (kit && !kit.askOn()) kit.ensureCaps().then(paintAskClip, function () {});
    setTimeout(function () { input.focus(); }, 30);
  }
  // how: 'restore' (Cancel, Escape, the backdrop) puts focus back on the opener; anything else is a navigation to a
  // result, which keeps whatever focus the destination takes (focusAfterRoute). Closing a closed sheet does nothing.
  var ASK_OPENER = null;
  function closeAsk(how) {
    var sheet = $('ask-sheet');
    if (sheet.classList.contains('hidden')) return;
    var opener = ASK_OPENER, had = sheet.contains(document.activeElement);
    ASK_OPENER = null;
    sheet.classList.add('hidden'); document.body.style.overflow = '';
    shellFree('ask');
    if (how === 'restore') focusBack(opener);
    else if (had || focusLost()) focusAfterRoute();
  }
  function renderAsk() {
    var q = $('ask-q').value.trim();
    var out = $('ask-results');
    if (!q) {
      var recent = state.sessions.slice(0, 5);
      out.innerHTML = '<h2 class="group-title">Go to</h2><div class="list">' + JUMPS.map(function (j) {
        return '<button type="button" class="nav-row" data-goto="' + j[0] + '"><svg class="icon"><use href="#i-' + j[0] + '"/></svg><span class="grow">' + esc(j[1]) + '</span><span class="chev"></span></button>';
      }).join('') + '</div>' +
        (recent.length ? '<h2 class="group-title">Recent sessions</h2><div class="list">' + recent.map(function (s) { return sessionRow(s); }).join('') + '</div>' : '');
      return;
    }
    // 7.0.33 A7 (Anand round 2, slide 20): typing "usage" put Go to Usage last, under four Ask rows. When the words name a
    // place (its whole name, or its first three letters or more, "go to" allowed in front), Go to comes first.
    var ql = q.toLowerCase().replace(/^go to\s+/, '');
    var jumps = JUMPS.filter(function (j) { return j[1].toLowerCase().indexOf(ql) === 0; });
    var placeFirst = jumps.length > 0 && (ql.length >= 3 || jumps.some(function (j) { return j[1].toLowerCase() === ql; }));
    var jumpRows = jumps.map(function (j) { return '<button type="button" class="nav-row" data-goto="' + j[0] + '"><svg class="icon"><use href="#i-' + j[0] + '"/></svg><span class="grow">Go to ' + esc(j[1]) + '</span><span class="chev"></span></button>'; }).join('');
    out.innerHTML = '<div class="list" style="margin-top:14px">' + (placeFirst ? jumpRows : '') +
      '<button type="button" class="nav-row" data-action="ask-cos"><svg class="icon"><use href="#i-ask"/></svg><span class="grow">Ask COS<span class="note">' + esc(askRowNote(q)) + '</span></span></button>' +
      '<button type="button" class="nav-row" data-action="ask-file"' + (ASK_FILE.busy ? ' disabled' : '') + '><svg class="icon"><use href="#i-work"/></svg><span class="grow">' + (ASK_FILE.busy ? 'Filing\u2026' : 'File to Work inbox') + fileNoteHtml(q) + '</span></button>' +
      '<button type="button" class="nav-row" data-action="ask-meaning"><svg class="icon"><use href="#i-sessions"/></svg><span class="grow">Find a session about this<span class="note">Ranks every session by meaning</span></span></button>' +
      '<button type="button" class="nav-row" data-action="ask-work"><svg class="icon"><use href="#i-work"/></svg><span class="grow">Find a task about this<span class="note">Searches Work by meaning</span></span></button>' +
      (placeFirst ? '' : jumpRows) +
      '</div><div id="ask-hits"></div><p class="status-line" id="ask-status"></p>';
    paintAskRow();
    clearTimeout(renderAsk.t);
    if (q.length >= 2) renderAsk.t = setTimeout(function () {
      api('/api/agent-sessions/search?q=' + encodeURIComponent(q) + '&limit=6').then(function (d) {
        var hits = (d && d.hits) || [];
        var el = $('ask-hits'); if (!el || $('ask-q').value.trim() !== q) return;
        el.innerHTML = hits.length ? '<h2 class="group-title"><span>Sessions with “' + esc(q) + '”</span><span>' + hits.length + '</span></h2><div class="list">' + hits.map(function (s) { return sessionRow(s, s.snippet); }).join('') + '</div>' : '';
      }).catch(function () {});
    }, 220);
  }

  // ── events (one delegated listener) ─────────────────────
  document.addEventListener('click', function (e) {
    // Opening details is a reading action. Let the disclosure grow in place instead of pinning the reader to the new end.
    if (e.target.closest('#session-turns .reply-sources > summary, #session-turns .reply-result > summary')) sxUnpin();
    var t = e.target.closest('[data-today-next],[data-next-prep],[data-next-prep-cancel],[data-next-prep-remove],[data-today-needs],[data-today],[data-goto],[data-pane],[data-session],[data-meeting],[data-speakers],[data-action],[data-open-ask],[data-theme-choice],[data-look-choice],[data-trail-back],[data-rail-act],[data-rail-pane],#topbar-back,#rail-back,#section-btn,[data-open-message-composer],#sign-out,#copy-link,#ask-close,#auth-switch,#auth-token-show,#auth-retry,#device-code-btn');
    if (!t) { if (e.target.id === 'ask-sheet') closeAsk('restore'); if (e.target.id === 'section-menu') closeMenu('restore'); return; }
    var inSheet = !!t.closest('#ask-sheet');
    if (t.id === 'topbar-back') return goBack();
    if (t.id === 'rail-back') return goBack();
    if (t.hasAttribute('data-rail-act')) return railAct(t.getAttribute('data-rail-act'));
    if (t.hasAttribute('data-rail-pane')) return railPaneGo(t.getAttribute('data-rail-pane'));
    if (t.hasAttribute('data-open-message-composer')) {
      var field = document.querySelector('#pane-messages:not(.hidden) .chat-divider-dock[data-chat-size="focus"] textarea');
      if (field) { revealChatDivider(field); field.focus({ preventScroll: true }); }
      return;
    }
    // 7.0.30 (pick B): a trail step is the browser's own Back, that many steps.
    if (t.hasAttribute('data-trail-back')) { e.preventDefault(); history.go(-Number(t.getAttribute('data-trail-back'))); return; }
    if (t.id === 'section-btn') return t.classList.contains('is-switch') ? sxViewMenu() : openMenu();
    if (t.id === 'auth-retry') { t.disabled = true; t.textContent = 'Checking'; bootStatus().then(function () { t.disabled = false; t.textContent = 'Try again'; }); return; }
    if (t.id === 'auth-switch') {
      var toToken = $('auth-token-block').classList.contains('hidden');
      $('auth-token-block').classList.toggle('hidden', !toToken);
      $('auth-code-block').classList.toggle('hidden', toToken);
      t.textContent = toToken ? 'Use a sign-in code instead' : 'Use the pairing token instead';
      authErrorPlace();   // 7.0.109: the error line follows the field that shows
      (toToken ? $('auth-token') : $('auth-code')).focus();
      return;
    }
    if (t.id === 'auth-token-show') {
      // A stale or partial paste is invisible in a password field; let the person look.
      var shown = $('auth-token').type === 'text';
      $('auth-token').type = shown ? 'password' : 'text';
      t.textContent = shown ? 'Show token' : 'Hide token';
      t.setAttribute('aria-pressed', shown ? 'false' : 'true');
      return;
    }
    if (t.id === 'device-code-btn') return showDeviceCode();
    if (t.id === 'ask-close') return closeAsk('restore');
    if (t.id === 'sign-out') { api('/api/web-session/logout', { method: 'POST' }).finally(function () { showAuth(); }); return; }
    if (t.id === 'copy-link') {
      return copyPhoneLink();
    }
    if (t.hasAttribute('data-open-ask')) return openAsk('', t);
    if (t.hasAttribute('data-today')) {
      var dt = t.getAttribute('data-today');
      if (dt === 'pet-open') { if (t.getAttribute('aria-disabled') !== 'true') { petCardClose(); petTap($('today-pet').querySelector('.pet-btn')); } return; }
      return dt === 'pet' ? (petInBar() ? petCardToggle() : petTap(t)) : openTodayAction(t);
    }
    if (t.getAttribute('data-action') === 'pet-hide') return petHide();
    if (t.getAttribute('data-today-next') === 'calendar-retry') {
      var next = TODAY.welcome && TODAY.welcome.nextEvent;
      return loadCalendarLater(next, next && toDate(next.time));
    }
    if (t.hasAttribute('data-today-next')) return prepNext();
    if (t.hasAttribute('data-next-prep')) return toggleNextPrep(t.getAttribute('data-next-prep'));
    if (t.hasAttribute('data-next-prep-cancel')) return closeNextPrep(true);
    if (t.hasAttribute('data-next-prep-remove')) return removeNextPrepFile(t.getAttribute('data-next-prep-remove'));
    if (t.hasAttribute('data-today-needs')) {
      var which = t.getAttribute('data-today-needs');
      if (which === 'all') TODAY.showAllNeeds = true;
      else if (which === 'later') TODAY.showLater = true;
      else { TODAY.extraAt = 0; return loadToday(); }
      return paintNeeds();
    }
    if (t.hasAttribute('data-theme-choice')) { window.CosTheme.set(t.getAttribute('data-theme-choice')); paintAppearance(); return; }
    if (t.hasAttribute('data-look-choice') && window.CosLook) { window.CosLook.set(t.getAttribute('data-look-choice')); paintLook(); return; }
    if (t.hasAttribute('data-story-choice') && window.CosStorySize) { window.CosStorySize.set(t.getAttribute('data-story-choice')); paintStorySize(); return; }
    if (t.hasAttribute('data-goto') || t.hasAttribute('data-pane')) {
      // 7.0.33 A11: a pick from the menu (the rail, the pane menu, Ask's Go to) starts a new trail (navStamp).
      if (t.closest('.rail, #section-menu, #ask-results')) NAV.fresh = Date.now();
      if (inSheet) closeAsk(); closeMenu();
      // "work/sort" is a pane and its arguments, not one name.
      var dest = String(t.getAttribute('data-goto') || t.getAttribute('data-pane')).split('/');
      return go(dest[0], dest.slice(1));
    }
    if (t.hasAttribute('data-session')) {
      if (inSheet) closeAsk();
      var p = t.getAttribute('data-session').split('|'), sargs = [p[0], p.slice(1).join('|')];
      // 7.0.110 (Miles 10:05 and 10:15, "I agree on the shared transition"): his tap on a Sessions row carries the row into
      // the reader (sxOpenTransition). Only this tap: a poll, a fold, a restore and every other way in swap as before.
      if (t.closest && t.closest('#sessions-list') && typeof sxOpenTransition === 'function') return sxOpenTransition(t.closest('.sx-r') || t, t.getAttribute('data-session'), sargs);
      return go('sessions', sargs);
    }
    if (t.hasAttribute('data-meeting')) { var m = t.getAttribute('data-meeting').split('|'); return go('meetings', m); }
    if (t.hasAttribute('data-speakers')) return go('speakers', [t.getAttribute('data-speakers')]);
    var action = t.getAttribute('data-action');
    if (action === 'open-reply-source') return openReplySource(t);
    if (action === 'copy-result-filename') {
      var result = t.closest('.reply-result'), filename = result && result.querySelector('.reply-result-filename');
      var name = filename && replyFilename(filename.textContent);
      if (name) return copyText(name).then(function () { toast('Filename copied'); }, function () { toast('Could not copy the filename. Select it to copy.'); });
      return;
    }
    if (action === 'fork-session') return sendSessionTurn(true);
    if (action === 'conn-retry') return connRetry(true);
    if (action === 'conn-hide-signin') { CONN.hideFor = signinEndsAt(); return connPaint(); }
    if (action === 'approve-on-phone') return approveOnPhone();
    if (action === 'review-phone-message' || action === 'cancel-phone-review') {
      var reader = state.reading, review = reader && reader.phoneReview;
      if (!review) return;
      reader.phoneReview = null;
      renderVerdict(reader);
      if (action === 'review-phone-message') return approveOnPhone({ r: reader, review: review });
      return;
    }
    if (action === 'send-anyway') { var rev = state.reading && state.reading.sendAnyway; if (state.reading) state.reading.sendAnyway = null; return sendSessionTurn(false, { acknowledgedRevision: rev }); }
    if (action === 'stop-session') return stopSession();
    if (action === 'drop-after') return dropHeld();
    if (action === 'te-quote') return sendTurnEndQuoted(state.reading);
    if (action === 'discard-queued' && state.reading && !state.reading.queueBusy) return closeQueueEdit(state.reading);
    if (['edit-queued', 'save-queued', 'steer-queued', 'unqueue'].indexOf(action) >= 0) return queuedAction(action, t.getAttribute('data-turn-key'));
    if (action === 'revoke-all') {
      if (!window.COSWeb.armTap(t, t.querySelector('.grow').firstChild, 'Tap again to sign out every browser')) return;
      api('/api/web-session/revoke-all', { method: 'POST', body: {} }).then(function () { showAuth('Every browser is signed out, this one too.'); }).catch(function (err) { setStatus($('settings-status'), err.message, true); });
      return;
    }
    if (action === 'expand-turn') { var tr = document.querySelector('.turn[data-turn="' + t.getAttribute('data-turn') + '"]'); if (tr) tr.classList.remove('clamped'); t.remove(); return; }
    var q = $('ask-q').value.trim();
    if ((action === 'att-remove' || action === 'att-retry') && t.closest('#session-form') && state.reading) {
      var kitR = readerKit(), boxR = kitR && readerBox(state.reading); if (!boxR) return;
      sessionStatus('');
      if (action === 'att-remove') kitR.remove(boxR, t.getAttribute('data-att')); else kitR.retry(boxR, t.getAttribute('data-att'));
      return;
    }
    if (inSheet && (action === 'att-remove' || action === 'att-retry') && ASK_FILES) {
      var kitA = askKit(); setStatus($('ask-status'), '');
      if (action === 'att-remove') kitA.remove(ASK_FILES, t.getAttribute('data-att')); else kitA.retry(ASK_FILES, t.getAttribute('data-att'));
      return;
    }
    if (action === 'ask-cos' && q) return askSheetSend(q);
    if (action === 'ask-file' && q) return fileToInbox(q);
    if (action === 'ask-meaning' && q) { $('ask-hits').innerHTML = skeletonRows(3); findByMeaning(q).then(function (html) { var el = $('ask-hits'); if (el) el.innerHTML = html; }); return; }
    if (action === 'meaning-consent') { meaningChoose(t.getAttribute('data-provider'), t.getAttribute('data-choice')); if (q) { $('ask-hits').innerHTML = skeletonRows(3); findByMeaning(q).then(function (html) { var el = $('ask-hits'); if (el) el.innerHTML = html; }); } return; }
    if (action === 'ask-work' && q) {
      closeAsk(); go('work');
      // The Work pane (panes/work.js) owns its search box; hand it the query.
      ensurePane('work').then(function () { if (PANES.work && PANES.work.search) PANES.work.search(q); }, function () {});
    }
  });

  document.addEventListener('submit', function (e) {
    var f = e.target;
    e.preventDefault();
    if (f.id === 'auth-form') {
      var usingToken = !$('auth-token-block').classList.contains('hidden');
      var value = (usingToken ? $('auth-token') : $('auth-code')).value.trim();
      if (!value) return;
      var body = usingToken ? { token: value } : { code: value };
      api('/api/web-session/login', { method: 'POST', body: body }).then(function (d) { $('auth-token').value = ''; $('auth-code').value = ''; showShell(d); })
        .catch(function (err) {
          // The server names what failed (wrong token, wrong code, the glasses code, lockout).
          // No status means the request never reached COS (the browser's own "Load failed").
          showAuth(err && err.status ? err.message : UNREACHABLE_COPY);
        });
    } else if (f.id === 'session-form') sendSessionTurn(false);
    else if (f.id === 'today-ask') sendTodayAsk();
    else if (f.hasAttribute && f.hasAttribute('data-next-prep-form')) startNextPrep();
    else if (f.id === 'sessions-search-form') { $('sessions-q').blur(); searchSessions(); }
    else if (f.id === 'ask-form') {
      var hits = $('ask-hits'); if (hits && $('ask-q').value.trim().length >= 2) renderAsk();
    }
  });

  // The Ask sheet's clip, a pasted screenshot in its box, and files dropped on it (askFiles above).
  document.addEventListener('change', function (e) {
    if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-ask-file')) { addAskFiles(e.target.files); e.target.value = ''; }
    if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-sx-file')) { addReaderFiles(e.target.files); e.target.value = ''; }
    if (e.target && e.target.hasAttribute && e.target.hasAttribute('data-next-prep-file')) { addNextPrepFiles(e.target.files); e.target.value = ''; }
  });
  // The Sessions reader's box: a pasted screenshot, and files dropped on it.
  document.addEventListener('paste', function (e) {
    if (!e.target || e.target.id !== 'session-input') return;
    var kit = readerKit(), files = kit && readerFilesOn() ? kit.pasted(e) : null;
    if (files) { e.preventDefault(); addReaderFiles(files); }
  });
  ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(function (type) {
    document.addEventListener(type, function (e) {
      var form = e.target && e.target.closest ? e.target.closest('#session-form') : null, kit = readerKit();
      if (!form || !kit || !readerFilesOn()) return;
      var files = kit.dragged(e, form); if (files) addReaderFiles(files);
    });
  });
  document.addEventListener('paste', function (e) {
    if (!e.target || e.target.id !== 'ask-q') return;
    var kit = askKit(), files = kit && kit.askOn() ? kit.pasted(e) : null;
    if (files) { e.preventDefault(); addAskFiles(files); }
  });
  ['dragenter', 'dragover', 'dragleave', 'drop'].forEach(function (type) {
    var sheet = $('ask-sheet'); if (!sheet) return;
    sheet.addEventListener(type, function (e) {
      var kit = askKit(), zone = sheet.querySelector('.sheet'); if (!kit || !zone || !kit.askOn()) return;
      var files = kit.dragged(e, zone); if (files) addAskFiles(files);
    });
  });
  // ── BEGIN sign-in code field (7.0.108) ──
  // The code box shapes what is typed or pasted into the code as shown, XXXX-XXXX: capitals, a hyphen after every four
  // characters, nothing else. With or without the hyphen, any case, with spaces: the same code (the server also reads it
  // that way, normalizeDeviceCode). Never a trailing hyphen, so Backspace always deletes. 14 characters at most, so the
  // glasses code still reaches the server whole and gets its own answer. The caret stays after the same character.
  var SIGNIN_CODE_MAX = 14;
  function signInCodeFormat(raw) {
    var clean = String(raw == null ? '' : raw).toUpperCase().replace(/[^0-9A-Z]/g, '').slice(0, SIGNIN_CODE_MAX);
    return clean.replace(/(.{4})(?=.)/g, '$1-');
  }
  function signInCodeInput(box) {
    if (!box || typeof box.value !== 'string') return;
    var raw = box.value, next = signInCodeFormat(raw);
    if (next === raw) return;
    var at = typeof box.selectionStart === 'number' ? box.selectionStart : raw.length;
    var before = signInCodeFormat(raw.slice(0, at)).replace(/-/g, '').length, pos = 0;
    if (before > 0) { pos = next.length; for (var i = 0, seen = 0; i < next.length; i++) { if (next.charAt(i) !== '-' && ++seen === before) { pos = i + 1; break; } } }
    box.value = next;
    try { if (typeof box.setSelectionRange === 'function' && box === document.activeElement) box.setSelectionRange(pos, pos); } catch (_e) { /* a box that cannot hold a caret */ }
  }
  // ── END sign-in code field ──
  document.addEventListener('input', function (e) {
    if (e.target.id === 'auth-code' && !e.isComposing) signInCodeInput(e.target);
    if (e.target.tagName === 'TEXTAREA') autoGrow(e.target);
    if (e.target.id === 'session-input' && typeof unsentSave === 'function') unsentSave();
    if (e.target.id === 'ask-q') renderAsk();
    if (e.target.hasAttribute && e.target.hasAttribute('data-next-prep-steer')) nextPrepInput(e.target);
    if (e.target.id === 'sessions-q' && !e.target.value.trim()) renderSessionGroups(state.sessions);
  });
  document.addEventListener('keydown', function (e) {
    if (window.COSWeb.readerMedia && window.COSWeb.readerMedia.isOpen()) return;
    // S1: the layer on screen owns the keyboard. Cmd/Ctrl+K opens Ask only over the page (inside Ask it keeps the box);
    // over Start a session, Usage Dates or Today's sheet it does nothing, and the browser's own binding is held back.
    var layer = modalLayer();
    if ((e.metaKey || e.ctrlKey) && !e.altKey && String(e.key || '').toLowerCase() === 'k') {
      e.preventDefault();
      if (!layer) openAsk();
      else if (layer === 'ask') { var askBox = $('ask-q'); if (askBox) { askBox.focus(); askBox.select(); } }
      return;
    }
    if (layer === 'ask') {
      if (e.key === 'Escape' && !e.isComposing) { e.preventDefault(); closeAsk('restore'); return; }
      if (trapTab(e, $('ask-sheet').querySelector('.sheet'))) return;
    } else if (layer === 'menu') {
      if (e.key === 'Escape') { e.preventDefault(); closeMenu('restore'); return; }
      if (menuKey(e)) return;
    } else if (layer) {
      // A native dialog, Usage Dates and Today's sheet handle their own Escape and Tab; only a send key in the focused
      // field's own form still runs (it acts on that field, never on the page behind).
      if (returnSends(e)) { e.preventDefault(); var dForm = e.target.closest('form'); if (dForm) dForm.requestSubmit(); }
      return;
    }
    if (e.key === 'Escape' && NEXT_PREP.open && closeNextPrep(false)) { e.preventDefault(); return; }
    if (returnSends(e)) { e.preventDefault(); var form = e.target.closest('form'); if (form) form.requestSubmit(); }
  });
  document.querySelectorAll('[data-mode]').forEach(function (b) {
    b.addEventListener('click', function () {
      state.sessionsMode = b.getAttribute('data-mode');
      document.querySelectorAll('[data-mode]').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      if ($('sessions-q').value.trim().length >= 2) searchSessions();
    });
  });
  window.addEventListener('hashchange', route);
  // Browser Back or Forward under Ask or Usage Dates takes the layer down with the page it covered (the section picker
  // closes in route itself), so an inert page never sits under a sheet for a route it no longer belongs to.
  window.addEventListener('popstate', function (e) {
    // 7.0.113: Back from the image viewer over Ask closes the viewer only (panes/cos-chat.js imageDialogPop).
    var CW = window.COSWeb; if (CW && CW.imageDialogPop && CW.imageDialogPop(e)) return;
    var ask = $('ask-sheet');
    if (ask && !ask.classList.contains('hidden')) closeAsk();
    if (SX.uSheet) uCloseRange(false);
  });
  // Folded reader item 3: folding or unfolding changes the sign-in line's window on a session reader.
  window.addEventListener('resize', function () { if (typeof connPaint === 'function') connPaint(); });
  window.addEventListener('scroll', onScroll, { passive: true });
  // ── BEGIN sign-in gate back check (7.0.109) ──
  // Duo review 2026-11-29 (warning 1, screenshot 06): after signing in, Safari's Back or a back swipe can land on an
  // earlier copy of this page that the browser kept as it was, still showing "Connect this browser", while this browser
  // is signed in. Back from that cache, a page showing the sign-in card asks the Mac once (bootStatus): signed in opens
  // the app, signed out keeps the card. The "not answering" card has its own checks and is left alone.
  function authGateBackCheck() {
    var gate = $('auth-gate'), offline = $('auth-offline');
    if (!gate || gate.classList.contains('hidden')) return false;
    if (offline && !offline.classList.contains('hidden')) return false;
    bootStatus();
    return true;
  }
  // ── END sign-in gate back check ──
  // 6.99.30: back from the browser's back-forward cache (a swipe back, the app switcher) the open reader's live stream
  // is closed and the page's last reading is however old the visit was. Open the stream again and read the turns.
  window.addEventListener('pageshow', function (e) {
    if (!e || !e.persisted) return;
    if (authGateBackCheck()) return;
    liveResume();   // 7.0.1: re-read the list now, then resume the live stream from its last id
    if (state.pane === 'settings') loadTailnetUrl(true);
    var r = state.reading;
    if (r && r.provider && r.id) {
      if (state.stream) { try { state.stream.close(); } catch (_e) {} state.stream = null; }
      watchSession(r.provider, r.id); refreshTurns(r.provider, r.id);
    }
    if (state.pane === 'today' && !$('app-shell').classList.contains('hidden')) loadToday();
  });
  document.addEventListener('visibilitychange', function () {
    if (document.hidden) { liveHide(); return; }
    if ($('app-shell').classList.contains('hidden')) return;
    if (state.pane === 'settings') loadTailnetUrl(true);
    liveResume();   // 7.0.1: re-read the list now, then resume the live stream from its last id
    // Coming back to the page refreshes Today in place. Other panes keep what is on screen:
    // rebuilding them here moved the page under Miles's finger ("it reloads the section").
    if (state.pane === 'today' && Date.now() - (state.lastLoad.today || 0) > 60000) { state.lastLoad.today = Date.now(); loadToday(); }
    // Back within the minute: Today keeps its data, but the pet's loop stopped while hidden, so restart it.
    else if (state.pane === 'today' && PET.pose && !PET.timer) renderPet(state.sessions || []);
  });
  // 7.0.1: back on the network, the same as coming back to the page.
  window.addEventListener('online', function () { if (!document.hidden) liveResume(); });
  // 7.0.1: Today's Refresh (todayRefresh).
  document.addEventListener('click', function (e) {
    var b = e.target && e.target.closest && e.target.closest('[data-today-refresh]');
    if (!b) return;
    e.preventDefault();
    todayRefresh();
  });
  window.addEventListener('message', function (e) {
    if (e.origin !== location.origin) return;
    var d = e.data;
    if (d && d.type === 'cos-control-nav' && d.op === 'open.section' && d.args && d.args.section) {
      var target = String(d.args.section).toLowerCase();
      if (ROOT_PANES.indexOf(target) >= 0) go(target);
    }
  });

  // ── boot ────────────────────────────────────────────────
  // Copy that tells the truth: a plain-http tailnet page is not a secure context, so
  // navigator.clipboard is missing there. Fall back to a selected textarea, and reject when both
  // fail so no toast claims a copy that did not happen.
  function copyText(text) {
    return new Promise(function (resolve, reject) {
      function fallback() {
        var ta = document.createElement('textarea');
        ta.value = String(text == null ? '' : text);
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed'; ta.style.top = '-1000px'; ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select(); ta.setSelectionRange(0, ta.value.length);
        var ok = false;
        try { ok = document.execCommand('copy'); } catch (_e) { ok = false; }
        document.body.removeChild(ta);
        if (ok) resolve(); else reject(new Error('This browser would not copy. Select the text and copy it yourself.'));
      }
      if (navigator.clipboard && navigator.clipboard.writeText && window.isSecureContext) navigator.clipboard.writeText(String(text)).then(resolve, fallback);
      else fallback();
    });
  }

  // ── the visible viewport, read one way (6.99.30) ──────
  // Today's session sheet (panes/today-actions.js) and the question card's footer on Today (panes/questions.js) both
  // place things above whatever covers the bottom of the page: an on-screen keyboard, a hardware keyboard's strip, or a
  // browser's own bottom bar (Comet, Chrome, Safari's, whichever: nothing here knows any browser's bar). Only what the
  // browser reports is used: window.visualViewport's height, offsetTop and scale against the layout viewport.
  //   layoutH  the layout viewport's height. Read whenever the page is not pinch-zoomed (then innerHeight is the layout
  //            viewport everywhere) and kept while it is, since some browsers report the zoomed size there.
  //   inset    what covers the bottom, in unzoomed CSS px: layoutH less the visible height times the zoom. A pinch
  //            zoom alone is no inset (half the height at 2x is all of the page).
  //   top, height  the box to fill, in layout px. Unzoomed it is the visible viewport itself (offsetTop is where a
  //            browser panned the page to keep a focused field in view). Zoomed it is the layout viewport less the
  //            inset, so a pinch zoom magnifies the sheet instead of shrinking its layout into the zoomed window.
  //   below    what of the layout viewport lies under that box: the backdrop alone reaches down over it.
  // No visualViewport (old browsers): the whole layout viewport, nothing covered.
  // 7.0.2 (A3, the Duo audit): some web views shrink innerHeight itself while the keyboard is up (WKWebView in Comet or
  // Chrome on iOS may), and re-reading it then measured a covered area of 0, so no keyboard was ever seen. So on a touch
  // screen, while a field that types has focus, layoutH is the tallest unzoomed innerHeight seen at this width (so this
  // orientation): the keyboard is the same inset whether the browser shrinks visualViewport only or the whole web view.
  //   - It never goes past the last height read with no field focused (free) plus VP_SLACK_PX, so a browser bar that
  //     comes back while typing is never an 80 px keyboard (QA W1). It never goes under innerHeight itself.
  //   - It starts, on focus, from free: the full height, never a height read while a keyboard was still closing. For
  //     VP_SETTLE_MS after a blur, free only grows (QA W2).
  //   - With no field focused, or on a fine pointer (a Mac window resized or DevTools docked while typing, QA N3), it
  //     follows innerHeight exactly as before 7.0.2. A select is not typing: its picker never counts as a keyboard.
  //   - A new width (a turn) starts over. Pinch zoom keeps the height read before the zoom.
  //   dock     the CURRENT layout viewport under the visible box (innerHeight less top and height): what a sticky or
  //            fixed composer clears to sit above the keyboard. 0 when the web view itself shrank.
  var VP = { layoutH: 0 };
  VP.maxH = 0; VP.w = -1; VP.free = 0; VP.typing = false; VP.blurAt = 0;
  // 7.0.23 (lead 23:02, from Miles's phone rows 11/10): on the unfolded Duo, after a keyboard closed, visualViewport
  // reported a height of 0 (with an offset anywhere from 0 to 787) for minutes at a time, while innerHeight was back at
  // 787 within 0.3 s. A visible height under VV_MIN_PX is never a real reading, whatever causes it: it is treated as no
  // reading, the box is innerHeight from offset 0, and it is counted (VP.badN runs of it, VP.badReads reads), which every
  // layout report carries as vz and vzr. Why 80: the smallest real visible height in his 99 rows that day is 359.98
  // (folded, keyboard up), a phone on its side with the keyboard up still shows more than 80, and under 80 nothing fits
  // a reply box and a header anyway. Without a keyboard innerHeight is the visible height, so the fallback costs nothing.
  var VV_MIN_PX = 80;
  VP.bad = false; VP.badN = 0; VP.badReads = 0;
  var VP_SLACK_PX = 20, VP_SETTLE_MS = 1000;
  function vpTyping() {
    var a = document.activeElement;
    if (!a || !a.tagName) return false;
    var tag = String(a.tagName).toUpperCase();
    if (tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') return !/^(checkbox|radio|button|submit|reset|range|color|file|image|hidden)$/i.test(String(a.type || 'text'));
    return !!a.isContentEditable;
  }
  function viewportFit() {
    var vv = window.visualViewport, de = document.documentElement;
    var inner = window.innerHeight || (de && de.clientHeight) || 0;
    var scale = vv && vv.scale > 0 ? vv.scale : 1, zoomed = scale > 1.01;
    // A turn always changes the width. The orientation type is not read: an engine that derives it from the viewport's
    // aspect flips it when the keyboard shrinks a web view wider than it is then tall (WebKit, 382x266), which would
    // throw away the very height the keyboard is measured against.
    // The root stays 1119 CSS px wide when iOS pans to the caret and innerWidth drops to 951.
    var w = (de && de.clientWidth) || window.innerWidth || 0;
    if (w !== VP.w) { VP.w = w; VP.maxH = 0; VP.free = 0; }
    if (!zoomed) {
      var coarse = !window.matchMedia || !!window.matchMedia('(any-pointer: coarse)').matches;
      var typing = coarse && vpTyping(), now = Date.now();
      if (!typing) {
        if (VP.typing) VP.blurAt = now;
        VP.free = VP.free && now - VP.blurAt < VP_SETTLE_MS ? Math.max(VP.free, inner) : inner;
        VP.maxH = inner;
        VP.layoutH = inner;
      } else {
        if (!VP.free) VP.free = inner;
        VP.maxH = Math.max(VP.typing ? VP.maxH : VP.free, inner);
        VP.layoutH = Math.max(inner, Math.min(VP.maxH, VP.free + VP_SLACK_PX));
        // During focus, the root can still be full height even on the first sample after a
        // width change. A real visual viewport at a positive offset proves this much is in use.
        if (vv && vv.offsetTop > 0 && de && de.clientHeight) {
          var visibleH = vv.height >= VV_MIN_PX ? vv.height : inner;
          VP.layoutH = Math.max(VP.layoutH, Math.min(de.clientHeight, Math.round(vv.offsetTop + visibleH)));
        }
      }
      VP.typing = typing;
    }
    else if (!VP.layoutH) VP.layoutH = Math.max(inner, (de && de.clientHeight) || 0);
    var H = VP.layoutH;
    if (!vv) return { layoutH: H, top: 0, height: H, inset: 0, below: 0, dock: 0, scale: 1, zoomed: false, vv: false };
    if (!(vv.height >= VV_MIN_PX)) {
      VP.badReads++;
      if (!VP.bad) { VP.bad = true; VP.badN++; }
      // iOS can briefly report zero height while still panned to a focused field.
      // Keep the visible origin only to the extent that the layout actually has room for it.
      var fallbackH = Math.round(inner) || H;
      var fallbackTop = VP.typing && !zoomed ? Math.min(Math.max(0, Math.round(vv.offsetTop || 0)), Math.max(0, H - fallbackH)) : 0;
      return { layoutH: H, top: fallbackTop, height: fallbackH, inset: fallbackTop, below: 0, dock: 0, scale: 1, zoomed: false, vv: false, bad: true };
    }
    VP.bad = false;
    var inset = Math.max(0, Math.round(H - vv.height * (zoomed ? scale : 1)));
    var top, height;
    if (!zoomed) { top = Math.max(0, Math.round(vv.offsetTop || 0)); height = Math.min(Math.round(vv.height), H); }
    else { height = H - inset; top = Math.min(Math.max(0, Math.round(vv.offsetTop || 0)), inset); }
    if (top + height > H) top = Math.max(0, H - height);
    var below = Math.max(0, H - top - height);
    return { layoutH: H, top: top, height: height, inset: inset, below: below, dock: zoomed ? below : Math.max(0, Math.round(inner) - top - height), scale: scale, zoomed: zoomed, vv: true };
  }

  // ── layout breadcrumbs (6.99.30) ──────────────────────
  // When a sheet lands wrong on a phone nobody here holds, the numbers have to come back on their own. A breadcrumb
  // goes to the server's existing client diagnostics log (POST /api/diag/client, routes/diag.ts: 10 MB with one
  // rotation, 30 lines per 10 s per client) when an overlay opens and each time its keyboard state changes. Numbers and
  // a browser family only: no address, no text, no ids, never the user agent string itself. At most one identical
  // line per 2 s and LAYOUT_CRUMB_MAX a page load, fire and forget.
  // 7.0.2 (A1): every pane reports now (focus, keyboard open and close, the gap after it closes), so the cap is 80 a
  // page load, in two budgets: focus lines have LAYOUT_FOCUS_MAX of them, everything else the rest, so a page of typing
  // never starves the keyboard reports (QA W3). At most LAYOUT_CRUMB_RATE leave in any 10 s, under the server's 30
  // (routes/diag.ts), and a focus line only while that window is under half full.
  var LAYOUT_CRUMB_MAX = 80, LAYOUT_FOCUS_MAX = 20, LAYOUT_CRUMB_GAP_MS = 2000, LAYOUT_CRUMB_RATE = 20, LAYOUT_CRUMB_WINDOW_MS = 10000;
  var crumbs = { sent: 0, focus: 0, last: '', lastAt: 0, recent: [] };
  /** The browser family, from the UA string, for the breadcrumb. Comet first: it says Chrome or Safari too. */
  function uaClass(ua) {
    ua = String(ua == null ? (navigator && navigator.userAgent) || '' : ua);
    var ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && typeof navigator !== 'undefined' && navigator.maxTouchPoints > 1);
    var android = /Android/.test(ua);
    var os = ios ? 'ios' : android ? 'android' : /Mac OS X|Macintosh/.test(ua) ? 'mac' : /Windows/.test(ua) ? 'windows' : /Linux|CrOS/.test(ua) ? 'linux' : 'other';
    var hints = typeof navigator !== 'undefined' && navigator.userAgentData && navigator.userAgentData.brands ? navigator.userAgentData.brands.map(function (b) { return b && b.brand; }).join(' ') : '';
    var brand = /Comet\//i.test(ua) || /\bComet\b/i.test(ua) || /\bComet\b/i.test(hints) ? 'comet'
      : /CriOS\//.test(ua) ? 'crios' : /FxiOS\//.test(ua) ? 'firefox' : /EdgiOS\/|Edg\//.test(ua) ? 'edge'
      : /Firefox\//.test(ua) ? 'firefox' : /Chrome\/|Chromium\//.test(ua) ? 'chrome'
      : /Safari\//.test(ua) ? 'safari' : 'other';
    return { os: os, brand: brand };
  }
  /** One breadcrumb: `event` (open, kb), the viewport as the browser reports it, and the overlay's own state. */
  function layoutCrumb(event, extra) {
    try {
      var vv = window.visualViewport, de = document.documentElement, ua = uaClass();
      var r = function (n) { return typeof n === 'number' && isFinite(n) ? Math.round(n * 100) / 100 : null; };
      var o = (screen && screen.orientation && screen.orientation.type) || (typeof window.orientation === 'number' ? 'deg' + window.orientation : '');
      var data = { what: String(event || ''), ua: ua.brand, os: ua.os, iw: r(window.innerWidth), ih: r(window.innerHeight), ch: r(de && de.clientHeight),
        vvh: vv ? r(vv.height) : null, vvw: vv ? r(vv.width) : null, vvt: vv ? r(vv.offsetTop) : null, vvs: vv ? r(vv.scale) : null,
        orient: String(o).slice(0, 24), coarse: !!(window.matchMedia && window.matchMedia('(pointer: coarse)').matches),
        vz: VP.badN, vzr: VP.badReads };
      var x = extra || {};
      Object.keys(x).forEach(function (k) { var v = x[k]; if (/^[a-z][a-zA-Z0-9]{0,15}$/.test(k) && (typeof v === 'number' || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 24))) data[k] = typeof v === 'number' ? r(v) : v; });
      var key = JSON.stringify(data), now = Date.now();
      var focusLine = data.what === 'focus';
      if (focusLine ? crumbs.focus >= LAYOUT_FOCUS_MAX : crumbs.sent - crumbs.focus >= LAYOUT_CRUMB_MAX - LAYOUT_FOCUS_MAX) return false;
      if (key === crumbs.last && now - crumbs.lastAt < LAYOUT_CRUMB_GAP_MS) return false;
      crumbs.recent = crumbs.recent.filter(function (t) { return now - t < LAYOUT_CRUMB_WINDOW_MS; });
      if (crumbs.recent.length >= (focusLine ? LAYOUT_CRUMB_RATE / 2 : LAYOUT_CRUMB_RATE)) return false;
      crumbs.sent++; if (focusLine) crumbs.focus++;
      crumbs.last = key; crumbs.lastAt = now; crumbs.recent.push(now);
      api('/api/diag/client', { method: 'POST', body: { ts: now, level: 'info', event: 'web.layout', data: data }, timeoutMs: 5000 }).catch(function () {});
      return true;
    } catch (_e) { return false; }
  }

  // Page errors (lead 08:31, 11/11): Control Web reported none, so "no errors in his rows" proved nothing. A script error
  // or an unhandled rejection becomes one bounded row, event web.error: what kind it was, the error's class (TypeError),
  // its code and HTTP status when it has them, the script file's own name, line and column, and the pane. Never the
  // message, a stack or any text: those can carry what a person typed. At most WEB_ERR_MAX rows a page load, one per
  // kind, class, code and place.
  var WEB_ERR_MAX = 10, WEB_ERR = { n: 0, seen: {} };
  function webErrorRow(kind, err, file, line, col) {
    try {
      var name = err && typeof err.name === 'string' ? err.name : '';
      var cls = /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(name) ? name : (err === null || err === undefined ? 'none' : typeof err === 'object' ? 'object' : typeof err);
      var code = err && (typeof err.code === 'string' || typeof err.code === 'number') && /^[A-Za-z0-9_.-]{1,40}$/.test(String(err.code)) ? String(err.code) : '';
      var status = err && typeof err.status === 'number' && isFinite(err.status) ? err.status : null;
      var src = String(file || '').split(/[?#]/)[0].split('/').pop();
      src = /^[A-Za-z0-9_.-]{1,40}$/.test(src) ? src : '';
      var ln = Number(line) > 0 ? Math.floor(Number(line)) : 0, cn = Number(col) > 0 ? Math.floor(Number(col)) : 0;
      var key = [kind, cls, code, status, src, ln].join('|');
      if (WEB_ERR.seen[key] || WEB_ERR.n >= WEB_ERR_MAX) return false;
      WEB_ERR.seen[key] = 1; WEB_ERR.n++;
      var pane = typeof state === 'object' && state && typeof state.pane === 'string' && /^[a-z-]{1,24}$/.test(state.pane) ? state.pane : '';
      api('/api/diag/client', { method: 'POST', body: { ts: Date.now(), level: 'error', event: 'web.error',
        data: { kind: kind, cls: cls, code: code, status: status, src: src, line: ln, col: cn, pane: pane, n: WEB_ERR.n } }, timeoutMs: 5000 }).catch(function () {});
      return true;
    } catch (_e) { return false; }
  }
  if (window.addEventListener) {
    // Only script errors: a failed image or file load fires 'error' on its element, which does not reach the window.
    window.addEventListener('error', function (e) { if (e && (e.error || e.filename)) webErrorRow('error', e.error || null, e.filename, e.lineno, e.colno); });
    window.addEventListener('unhandledrejection', function (e) { webErrorRow('rejection', e ? e.reason : null, '', 0, 0); });
  }

  // 7.0.28: when theme.js had to bring back a stylesheet or a script (the page opened before it could reach the Mac), one
  // numbers-only row says so: how ('sheets', 'reload' or 'gave-up'), how many sheets and scripts had failed, how many
  // checks it took and how long. A reload's report comes back from sessionStorage once.
  (function restyleRow() {
    var R = window.CosRestyle;
    if (!R) return;
    var row = function (d) { if (d && typeof d === 'object') layoutCrumb('restyle', { how: String(d.how || '').slice(0, 24), sheets: +d.sheets || 0, scripts: +d.scripts || 0, tries: +d.tries || 0, ms: +d.ms || 0 }); };
    row(R.takeSaved && R.takeSaved());
    window.addEventListener('cos-restyle', function (e) { row(e && e.detail); });
  })();

  // ── the shared kit for pane modules (panes/*.js) ───────
  // Only call from an explicit writing action. Quiet refreshes and focus restoration keep the user's chosen size.
  function revealChatDivider(field) {
    var dock = field && field.closest && field.closest('.chat-divider-dock');
    if (dock && dock.__chatDivider) dock.__chatDivider.reveal();
  }

  // A horizontal grip for chat composers. The host keeps its own form, transcript and send wiring.
  // Only the user's tap, key or completed drag changes the saved size. Resizing the viewport only limits its height.
  var chatDividerSizes = Object.create(null);
  var chatDividerViewportBound = false;
  function mountChatDivider(dock, options) {
    if (!dock || dock.nodeType !== 1 || !options || !options.key) return;
    var key = 'cos.chatDock.' + options.key;
    if (dock.__chatDivider) { dock.__chatDivider.refresh(); return; }
    var handle = document.createElement('button');
    handle.type = 'button';
    handle.setAttribute('data-chat-divider', '');
    handle.setAttribute('role', 'separator');
    handle.setAttribute('aria-orientation', 'horizontal');
    handle.setAttribute('aria-label', options.label || 'Reply area');
    handle.setAttribute('aria-valuemin', '1');
    handle.setAttribute('aria-valuemax', '3');
    handle.title = 'Drag or tap to resize. Use the up and down arrow keys.';
    if (dock.id) handle.setAttribute('aria-controls', dock.id);
    dock.classList.add('chat-divider-dock');
    dock.insertBefore(handle, dock.firstChild);
    var drag = null, suppressClick = false;
    if (!chatDividerSizes[key]) {
      try { chatDividerSizes[key] = window.localStorage.getItem(key); } catch (_e) { /* device storage is optional */ }
      if (SX_DOCK_HEIGHTS.indexOf(chatDividerSizes[key]) < 0) chatDividerSizes[key] = 'middle';
    }

    function element(option) { return typeof option === 'function' ? option() : option; }
    function refresh() {
      var vp = window.visualViewport;
      var height = vp && vp.height > 0 ? vp.height : window.innerHeight;
      var frame = element(options.frame);
      var frameHeight = frame && frame.getBoundingClientRect().height;
      var room = frameHeight > 0 ? Math.min(frameHeight, height) : height;
      // A quarter of the available chat stays readable even on the folded display with its keyboard up.
      var limit = Math.round(Math.max(44, Math.min(room - SX_DOCK_PX.keep, room * 0.75)));
      dock.style.setProperty('--chat-dock-limit', limit + 'px');
      var size = chatDividerSizes[key];
      dock.setAttribute('data-chat-size', size);
      handle.setAttribute('aria-valuenow', String(SX_DOCK_HEIGHTS.indexOf(size) + 1));
      handle.setAttribute('aria-valuetext', {focus:'Conversation only', middle:'Conversation and reply', full:'Expanded reply'}[size]);
    }
    dock.__chatDivider = { key: key, refresh: refresh, reveal: function () {
      if (chatDividerSizes[key] === 'focus') setSize('middle');
    } };
    function setSize(size) {
      chatDividerSizes[key] = size;
      try { window.localStorage.setItem(key, size); } catch (_e) { /* retain the choice for this page */ }
      document.querySelectorAll('.chat-divider-dock').forEach(function (other) {
        if (other.__chatDivider && other.__chatDivider.key === key) other.__chatDivider.refresh();
      });
    }
    function cancel() {
      if (!drag) return;
      drag = null;
      dock.style.removeProperty('--chat-dock-drag');
      dock.removeAttribute('data-chat-drag');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', abortPointer);
      window.removeEventListener('blur', cancel);
    }
    function abortPointer(e) { if (drag && drag.id === e.pointerId) cancel(); }
    function move(e) {
      if (!drag || drag.id !== e.pointerId) return;
      if (!dock.isConnected || (e.pointerType === 'mouse' && e.buttons === 0)) { cancel(); return; }
      var delta = drag.y - e.clientY;
      if (Math.abs(delta) >= SX_DOCK_DRAG_PX) drag.moved = true;
      if (drag.moved) {
        dock.setAttribute('data-chat-drag', '');
        dock.style.setProperty('--chat-dock-drag', Math.round(Math.min(drag.heights.full, Math.max(drag.heights.focus, drag.height + delta))) + 'px');
      }
    }
    function up(e) {
      if (!drag || drag.id !== e.pointerId) return;
      var end = drag;
      cancel();
      if (end.moved) {
        suppressClick = true;
        setSize(sxDockSnap(end.height + end.y - e.clientY, end.height, end.heights, end.size));
      }
    }
    handle.addEventListener('pointerdown', function (e) {
      if (!e.isPrimary || e.button !== 0 || drag) return;
      suppressClick = false;
      refresh();
      var size = chatDividerSizes[key], height = dock.getBoundingClientRect().height;
      var scroller = element(options.scroller);
      var top = scroller ? scroller.scrollTop : 0, heights = {};
      SX_DOCK_HEIGHTS.forEach(function (h) { dock.setAttribute('data-chat-size', h); heights[h] = dock.getBoundingClientRect().height; });
      dock.setAttribute('data-chat-size', size);
      if (scroller && scroller.scrollTop !== top) scroller.scrollTop = top;
      heights[size] = height;
      drag = {size:size, height:height, y:e.clientY, id:e.pointerId, heights:heights, moved:false};
      window.addEventListener('pointermove', move, {passive:true});
      window.addEventListener('pointerup', up);
      window.addEventListener('pointercancel', abortPointer);
      window.addEventListener('blur', cancel);
    });
    handle.addEventListener('click', function (e) {
      if (suppressClick && e.detail !== 0) { suppressClick = false; return; }
      setSize(sxDockNext(chatDividerSizes[key]));
    });
    handle.addEventListener('keydown', function (e) {
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown' && e.key !== 'Home' && e.key !== 'End') return;
      e.preventDefault();
      setSize(e.key === 'Home' ? 'focus' : e.key === 'End' ? 'full' : sxDockStep(chatDividerSizes[key], e.key === 'ArrowUp'));
    });
    refresh();
    if (!chatDividerViewportBound) {
      chatDividerViewportBound = true;
      var onResize = function () {
        document.querySelectorAll('.chat-divider-dock').forEach(function (d) { if (d.__chatDivider) d.__chatDivider.refresh(); });
      };
      window.addEventListener('resize', onResize);
      if (window.visualViewport) window.visualViewport.addEventListener('resize', onResize);
    }
  }

  window.COSWeb = {
    uploadPreview: uploadPreview, mediaCard: mediaCard,
    $: $, esc: esc, md: md, plain: plain, structureLensAnswer: structureLensAnswer, harnessStrip: harnessStrip, sendActSync: sendActSync, tableFit: tableFit, api: api, toast: toast, ago: ago, clock: clock, toDate: toDate,
    plural: plural, countWord: countWord, dayWord: dayWord, plainDay: plainDay, providerLabel: providerLabel, domainLabel: domainLabel,
    skeletonRows: skeletonRows, emptyBox: emptyBox, setStatus: setStatus, autoGrow: autoGrow,
    readStore: readStore, writeStore: writeStore, copyText: copyText, isPhone: isPhone,
    replyExtrasHtml: replyExtrasHtml, paintReplyExtras: paintReplyExtras, replyPreviewOwner: replyPreviewOwner, replyPreviewDto: replyPreviewDto,
    replyResultCardsOn: replyResultCardsOn, setReplyResultCards: setReplyResultCards,
    state: state, titles: TITLES, go: go, replace: navReplace, parseRoute: parseRoute, goBack: goBack,
    registerPane: function (name, def) { PANES[name] = def; },
    sessionList: sessionList,
    petPrefs: petPrefs,
    setPetPrefs: setPetPrefs,
    resetTodayBrief: resetBrief,
    onRoute: function (fn) { routeHooks.push(fn); },
    onShell: function (fn) { shellHooks.push(fn); },
    // The detail title after "COS Control > Section" (Control's breadcrumb). Pane modules set it
    // once a detail has loaded; route() clears it on every navigation.
    setCrumb: function (text) { crumbDetail = String(text || ''); navLabel(crumbDetail); paintTrail(); runHooks(routeHooks, parseRoute()); },
    crumb: function () { return crumbDetail; },
    // 7.0.33 A11: the trail for the navigation bar from 600 px (shell.js paintNavbar): the same steps and names as the
    // phone's row, and this page's name.
    trailNow: function (r) { r = r || parseRoute(); var steps = r.args.length && !isTabRoute(r.args) ? navTrail() : null; return { steps: steps || [], here: steps || r.args.length ? trailName(location.hash, crumbDetail) : (crumbDetail || TITLES[r.pane] || 'Today') }; },
    // Panes that read with their own fetch call this on a 401 so the sign-in screen shows.
    showAuth: function (message) { showAuth(message); },
    // Control's session state (the Sessions pane's sxState) and warm-up test, so the rail's
    // "N waiting on you, N working" counts exactly what the pane lists.
    sessionState: function (s) { return sxState(s); },
    isKeepWarm: function (s) { return sxKeepWarm(s); },
    // 6.99.30: the visible viewport read one way, layout breadcrumbs, the one unreachable sentence, Return-sends.
    viewportFit: viewportFit, backdropClose: backdropClose, dockDrag: { register: sxDragRegister, took: sxDragTook, snap: sxDockSnap, heights: SX_DOCK_HEIGHTS }, layoutCrumb: layoutCrumb, uaClass: uaClass, unreachableCopy: UNREACHABLE_COPY, keyboardFirst: keyboardFirst, enterHint: enterHint,
    serverUp: function () { return SERVER.up; },
    // Panes with their own fetch (the questions poll) say whether the Mac answered, so a "down" mark never outlives it.
    noteServer: function (up) { noteServer(up); },
    onServer: function (fn) { SERVER.hooks.push(fn); },
    // Duo tables: the resizable divider between a list and its reader (splitKit above), for panes/*.js.
    messagesWorkspaceFrame: function () {
      var classes = document.documentElement.classList;
      return classes.contains('messages-reading') && window.matchMedia(SIDE_RAIL_MQ).matches &&
        (classes.contains('short-screen') || classes.contains('focus'));
    },
    chatDivider: { mount: mountChatDivider, revealFor: revealChatDivider },
    splitKit: { mount: mountSplit, handle: splitHandleHtml, fullButton: splitFullButton },
    // 7.0.1: the one live stream (docs/live-events-contract.md). mode(): idle, connecting, live, reconnecting, busy or
    // absent. on(fn) hears each applied frame ({ kind, key, session, previous }). session(provider, id): the live
    // record, or null. age(): "As of 2 min ago" when the counts are not live, else ''.
    live: {
      mode: function () { return LIVE.mode; },
      on: function (fn) { if (typeof fn === 'function') LIVE.hooks.push(fn); },
      session: function (provider, id) {
        if (!liveCanOverlay()) return null;   // outside live the list is the truth (review W1)
        var byKey = {};
        Object.keys(LIVE.sessions).forEach(function (k) { var ls = LIVE.sessions[k]; byKey[liveKey(ls.provider, ls.sessionId)] = ls; });
        var j = liveMatch(liveKey(provider, id), Object.keys(byKey));
        return j ? byKey[j] : null;
      },
      age: function () { return liveAge(); },
      clock: liveClock
    }
  };
  // Today as a place to act (panes/today-actions.js, Miles 11/06): what the Today cards show, a repaint after a
  // decision, and the Sessions reader's own pieces, so the overlay sends and reads through the reader's code.
  window.COSWeb.pane = function (name) { return PANES[name] || null; };
  window.COSWeb.providerGlyph = sxGlyph;
  // 7.0.128: Work's Coordination asks whether the phone can confirm a COORD note, and checks the signer link it gets back.
  window.COSWeb.webKey = { capable: function () { return webKeyCapable(); }, status: function () { return webKeyStatus(); }, signerUrlOk: function (u) { return webKeySignerUrlOk(u); } };   // 7.0.126: Work's Coordination draws each platform's own mark
  // S1: shell.js's pane shortcuts ask the same question Cmd/Ctrl+K does: is a layer on screen?
  window.COSWeb.modalLayer = modalLayer;
  window.COSWeb.apiReadTimeoutMs = API_READ_TIMEOUT_MS;   // a pane's own read gives up when api()'s reads do (settings.js)
  window.COSWeb.navActsDue = navActsDue;   // shell.js paintNavbar: the bar shows from the first paint where it will act
  window.COSWeb.plainMessage = plainMessage; window.COSWeb.notSetUp = notSetUp;
  // Tap, then tap again (Today's Dismiss, Stop and Send anyway; a question card's Allow, Deny and Send): the second tap
  // counts only once the first has been on screen ARM_CONFIRM_MS, so a double tap or a finger bounce arms and never
  // confirms (W2-r2). The one rule both panes/today-actions.js and panes/questions.js read.
  var ARM_CONFIRM_MS = 400;
  window.COSWeb.armConfirmMs = ARM_CONFIRM_MS;
  window.COSWeb.confirmReady = function (armedAt) { return typeof armedAt === 'number' && Date.now() - armedAt >= ARM_CONFIRM_MS; };
  // 7.0.33 A12: the same rule for a button armed in place (Sign out every browser, Settings' Release), which until now
  // stayed armed with no time limit, so a stray tap minutes later confirmed it. armTap(button, label, armedText) returns
  // true on a confirming tap; otherwise it arms (label says armedText) for ARM_EXPIRE_MS and puts the words back after.
  var ARM_EXPIRE_MS = 5000;
  window.COSWeb.armExpireMs = ARM_EXPIRE_MS;
  window.COSWeb.armTap = function (el, label, armedText) {
    var now = Date.now(), at = Number(el.getAttribute('data-armed-at')) || 0;
    if (el.getAttribute('data-armed') === '1' && now - at < ARM_EXPIRE_MS) return now - at >= ARM_CONFIRM_MS;
    if (el.getAttribute('data-armed') !== '1') el.setAttribute('data-idle-text', label.textContent);
    el.setAttribute('data-armed', '1'); el.setAttribute('data-armed-at', String(now)); label.textContent = armedText;
    setTimeout(function () {
      if (el.getAttribute('data-armed-at') !== String(now)) return;
      el.removeAttribute('data-armed'); el.removeAttribute('data-armed-at'); label.textContent = el.getAttribute('data-idle-text') || label.textContent;
    }, ARM_EXPIRE_MS);
    return false;
  };
  window.COSWeb.today = {
    data: function () {
      return { needs: TODAY.needs, working: TODAY.working, open: TODAY.open, welcome: TODAY.welcome, offline: TODAY.offline, at: TODAY.at,
        sessions: state.sessions || [], intake: todayIntakeOpen(), intakeCaps: TODAY.intakeCaps, intakeLoaded: TODAY.intake !== null };
    },
    needWhy: needWhy, sessionTitle: sessionTitle, badge: badge, span: span, splitSessionId: splitSessionId,
    // Needs you as Today lists it (all four sources), for the overlay's summary and the rail.
    needs: function () { return TODAY.model; },
    railLine: function () { return TODAY.model ? { text: todayRailLine(TODAY.model), hot: TODAY.model.now.length > 0 } : null; },
    markGone: function (id, gone) { if (gone) TODAY.gone[id] = 1; else delete TODAY.gone[id]; paintTodayIntake(); },
    reloadIntake: function () { return loadTodayIntake(); },
    refresh: function () { if (state.pane === 'today') loadToday(); },
    // 6.99.26: the pet's sessions (petPlay), and a repaint of Needs you when the held questions change.
    petPlay: function () { return petPlay(state.sessions || []); },
    // 6.99.27: the pet's caption and pose follow the held questions too.
    questionsChanged: function () { if (TODAY.at) { paintNeeds(); if (state.pane === 'today' && !TODAY.offline) renderPet(state.sessions || []); } }
  };
  window.COSWeb.sessionKit = {
    // A design review lives in the originating assistant turn. Use its ordinary reply box,
    // so draft recovery, attachments and passkey confirmation still go through the reader.
    artifactReviewDraft: function (scope, opener) {
      var reader = state.reading, turns = $('session-turns');
      if (!replyResultCardsOn() || state.pane !== 'sessions' || !reader || reader.id !== scope.id ||
          reader.provider !== scope.provider || !turns || !turns.contains(opener)) return null;
      var turn = opener.closest('.sx-turn.assistant');
      if (!turn) return null;
      return {
        turn: turn,
        add: function (name, note) {
          var input = $('session-input');
          if (state.reading !== reader || state.pane !== 'sessions' || !turn.isConnected ||
              !replyResultCardsOn() || !input || input.disabled || input.readOnly) return false;
          var text = (input.value ? input.value + '\n\n' : '') + 'Review of ' + name + ': ' + note;
          if (input.maxLength > 0 && text.length > input.maxLength) return false;
          if (sxDockHeight() === 'focus') sxDockClick('dock-focus');
          input.value = text;
          input.dispatchEvent(new Event('input', { bubbles: true }));
          return true;
        }
      };
    },
    phoneOffer: paintWebKeyOffer, approvePhone: approveOnPhone, phoneBusy: function (r) { phoneBusyPaint(r); },
    deliveryBusy: sessionDeliveryBusy,
    // 7.0.53: on a load back from the approval page for a message sent from the COS thread, which row to put back.
    phoneReturn: function () { var t = PHONE_RETURN_LOAD ? matchingPhoneTrip() : null; return t && t.from === 'thread' ? { provider: t.provider, id: t.id, item: t.item, top: t.top } : null; },
    // A session object for continueSession, with the overlay's own view (READER_VIEW's methods).
    session: function (provider, id, view) {
      return { provider: provider, id: id, draft: null, held: [], view: view, verdict: null, refusal: null, cautionAck: false, feed: newFeed(), live: null, queued: 0 };
    },
    send: function (r, text, opts) { return continueSession(r, text, opts || {}); },
    turnEndQuote: TURN_END_QUOTE,
    newKey: newTurnKey,
    probe: function (r) { return sxProbeAttach(r); },
    path: sessionPath, answer: apiAnswer,
    notSent: { rows: notSentRows, line: notSentLine, label: notSentLabel, note: noteNotSent, get: notSentFor },
    imageHtml: readerImagesHtml, imagesMount: readerImagesMount, imagesStop: readerImagesStop, linksAttr: function (t) { return sxMd.linksAttr(t); },
    feed: { fresh: newFeed, apply: applyFeed, word: sxFeedWord, detail: sxFeedDetail, tool: sxToolLine, elapsed: sxElapsed, fallback: sxFallbackLine,
      truth: sxTruth, settle: sxSettle, noteList: sxNoteList, noteGate: sxNoteGate, gateStale: sxGateStale, promptLine: sxPromptLine, parkNoteShows: sxParkNoteShows },
    title: sxTitle, stateOf: sxState, stateLabel: function (s) { return sxStateLabel(s, sxState(s)); },
    gates: { send: gateSend, watch: gateWatch, stop: gateStop, verdictHtml: gateVerdictHtml, caution: gateCaution, action: gateAction, copy: GATE_COPY, watchMs: GATE_WATCH_MS },
    parkCopy: function (p, r, hasFiles) { return r ? sxParkLine(r, hasFiles) : SX_PARK[sxProvider(p)]; }, paOn: sxPaOn, providerLabel: sxProviderLabel, markdown: sxMd
  };

  // ── focus mode (7.0.53; Miles 11/16 13:19; F1's direction A, the lead's 23:5x: A on the folded Duo and the phone) ──
  // The COS thread fills the screen: the top bar, the way-you-came line and the chat's own header go, the folded Duo's
  // strip keeps its width but holds only the round controls (leave, the newest line), and the composer folds Model and
  // Effort into one line. It is a class on <html>, never a route change: nothing reloads, the draft stays in its box,
  // and the first card he can see stays where it was (cos-chat.js holdPlace). On a split touch screen the navbar keeps Latest and the full-screen toggle within reach. One tap
  // leaves (the stack's first control, or Escape). Kept for this tab only.
  var FOCUS = { on: false };
  var FOCUS_MQ = '(max-width: 599px)';
  var OPEN_CHAT_MQ = '(min-width: 860px) and (any-pointer: coarse)';
  function openChatFits() { return !!(window.matchMedia && window.matchMedia(OPEN_CHAT_MQ).matches); }
  function focusWhere(r) {
    r = r || parseRoute();
    return r.pane === 'messages' && ((r.args[0] === 'cos' && !r.args[1]) || (!r.args.length && openChatFits() && !!$('msg-right')));
  }
  function focusFits() { try { return !!(window.matchMedia && window.matchMedia(FOCUS_MQ).matches); } catch (_e) { return false; } }
  function focusSync() {
    var here = focusWhere(), folded = here && focusFits(), open = here && openChatFits();
    var on = FOCUS.on && (folded || open);
    var de = document.documentElement;
    if (de.classList.contains('focus') !== on) de.classList.toggle('focus', on);
    var enter = $('focus-enter'), stack = $('focus-stack');
    var latest = $('topbar-latest');
    if (latest) latest.classList.toggle('hidden', !folded || on);
    if (enter) enter.classList.toggle('hidden', !folded || on);
    if (stack) stack.hidden = !(folded && on);
    var actions = $('nav-chat-actions'), toggle = $('nav-chat-focus');
    if (actions) actions.hidden = !open;
    if (toggle && open) {
      var label = on ? 'Exit full screen' : 'Full screen';
      toggle.setAttribute('aria-label', label);
      toggle.querySelector('span').textContent = label;
      toggle.querySelector('use').setAttribute('href', on ? '#i-collapse' : '#i-expand');
    }
    return on;
  }
  function focusSet(on) {
    on = !!on;
    if (FOCUS.on === on) return;
    var chat = window.COSWeb.cosChat;
    var flip = function () { FOCUS.on = on; focusSync(); };
    if (chat && typeof chat.holdPlace === 'function') chat.holdPlace(flip); else flip();
    try { if (on) sessionStorage.setItem('cos.focus', '1'); else sessionStorage.removeItem('cos.focus'); } catch (_e) { /* this tab only, best effort */ }
    // Focus follows the control he used: entering puts it on Leave, leaving puts it back on the enter control.
    var to = $(openChatFits() ? 'nav-chat-focus' : on ? 'focus-leave' : 'focus-enter');
    if (to && to.focus && (!to.classList || !to.classList.contains('hidden'))) { try { to.focus({ preventScroll: true }); } catch (_e) { to.focus(); } }
  }
  try { FOCUS.on = sessionStorage.getItem('cos.focus') === '1'; } catch (_e) { FOCUS.on = false; }
  window.COSWeb.onRoute(function () { focusSync(); });
  // Fold and unfold: the class follows the width, and the first card he can see is held across that flip too.
  function focusResync() { var chat = window.COSWeb.cosChat; if (chat && typeof chat.holdPlace === 'function') chat.holdPlace(focusSync); else focusSync(); }
  try { [FOCUS_MQ, OPEN_CHAT_MQ].forEach(function (query) {
    var mq = window.matchMedia(query); if (mq.addEventListener) mq.addEventListener('change', focusResync);
  }); } catch (_e) { /* no matchMedia: never shown */ }
  document.addEventListener('click', function (e) {
    var t = e.target && e.target.closest ? e.target.closest('[data-focus]') : null;
    if (!t) return;
    var act = t.getAttribute('data-focus');
    if (act !== 'leave' && !focusWhere()) return;
    if (act === 'enter') focusSet(true);
    else if (act === 'leave') focusSet(false);
    else if (act === 'toggle') focusSet(!FOCUS.on);
    else if (act === 'newest') { var chat = window.COSWeb.cosChat; if (chat && typeof chat.latest === 'function') chat.latest(); }
  });
  document.addEventListener('keydown', function (e) {
    // Escape leaves focus, unless a sheet over the page takes it first.
    var sheet = $('ask-sheet');
    if (e.key === 'Escape' && FOCUS.on && document.documentElement.classList.contains('focus') && (!sheet || sheet.classList.contains('hidden'))) focusSet(false);
  });
  window.COSWeb.focus = { set: focusSet, on: function () { return FOCUS.on; }, sync: focusSync };

  // ── layout reports and the visible box, every pane (7.0.2) ──
  // The Duo audit (11/07): only Today's session sheet ever sent a layout report, and only when its classes flipped, so
  // the COS chat composer, the front screen Miles types on most, never sent one, and a keyboard the code failed to see
  // sent nothing at all. Now, through layoutCrumb (numbers and fixed labels only, never text or ids):
  //   device     once per page load, after sign-in: the screen, the pixel ratio, safe areas, pointer kind
  //   focus      a field that types gets focus, on any pane, on a touch screen: its computed font size, the scroll
  //              position and range, and innerWidth against scrollWidth, as scw (zoom vs pan vs a wider page)
  //   kb-open, kb-close  EVERY keyboard open and close, numbered, so a repeat is never dropped as a duplicate; with
  //              innerHeight against the layout height (shrank: the web view itself got shorter)
  //   kb-after   KB_AFTER_MS after a close: the gap below the composer that had the keyboard, scrollY against its
  //              range, and 100dvh, 100svh and 100lvh in px; measured before and after the panes settle
  // The same pass publishes the visible box for CSS on <html>: --vv-top, --vv-h, --vv-below (the layout viewport under
  // the visible box, viewportFit's dock) and html.kb-up while an on-screen keyboard is up (KB_UP_PX or more covered
  // with a typing field focused). Panes hear open, close, move (the visible box changed while it is up) and after
  // through COSWeb.onKeyboard; COSWeb.keyboardUp says whether it is up now. Which composer the keyboard is for is the
  // pane's to mark (panes/cos-chat.js sets html.kb-chat and .cc-kb).
  var KB_UP_PX = 120, KB_AFTER_MS = 300;
  var LR = { up: false, frame: 0, after: 0, cycle: 0, focusN: 0, device: false, field: null, hooks: [], box: '', zoomed: false, touchAt: 0 };
  function lrPane() { var r = parseRoute(); return String(r.pane + (r.args[0] === 'cos' ? '.cos' : '')).slice(0, 24); }
  function lrKind(a) {
    var tag = String((a && a.tagName) || '').toLowerCase();
    return (tag === 'input' ? 'input.' + String(a.type || 'text').toLowerCase() : tag || 'other').slice(0, 24);
  }
  function lrScroll() {
    var se = document.scrollingElement || document.documentElement;
    var sy = Math.round(window.scrollY || window.pageYOffset || 0);
    var smax = se ? Math.max(0, Math.round((se.scrollHeight || 0) - (window.innerHeight || se.clientHeight || 0))) : 0;
    return { sy: sy, smax: smax, sw: se ? Math.round(se.scrollWidth || 0) : 0 };
  }
  // One hidden element, measured and removed: its height (h) or a computed padding in px. Null where it cannot be read.
  function lrProbe(css, prop) {
    var b = document.body;
    if (!b || !document.createElement) return null;
    var el = document.createElement('div'), v = null;
    el.setAttribute('aria-hidden', 'true');
    el.style.cssText = 'position:fixed;left:0;top:0;width:1px;visibility:hidden;pointer-events:none;' + css;
    b.appendChild(el);
    try { v = prop === 'h' ? el.offsetHeight : parseFloat(getComputedStyle(el)[prop]); } catch (_e) { v = null; }
    b.removeChild(el);
    return typeof v === 'number' && isFinite(v) ? v : null;
  }
  function lrMatch(q) { try { return !!window.matchMedia(q).matches; } catch (_e) { return false; } }
  // The page wider than the screen (the Duo, 11/10: scale 0.85, scroll width 449 for a 382 screen). Two causes look the
  // same from outside; these numbers narrow it: cw, the layout viewport; dw, the width this device shows at scale 1;
  // scw, the document's scroll width. cw = scw, both above dw, says only that the layout viewport itself is wider: a
  // browser or phone setting, or iOS widening the layout to fit content (Q1 15:27); nothing is named or scanned then, so
  // '' is not proof of a setting. Our page overflowing a layout that stayed at the device width shows as scw above cw
  // (the Duo's 11/10 rows: scroll width 449 while the width was 382 at scale 1): then `wide` names the
  // element that sticks out, the first in page order whose right edge passes cw. Page order puts a parent before its
  // children, so that element's parent ends within cw: it is the one that sticks out of its container, never a
  // stretched container (those end at cw; Q1 15:20). One scan per layout (cached by cw and scw), at most 4000 elements.
  var LR_WIDE = { key: '', out: null };
  function lrWide() {
    var num = function (v) { return typeof v === 'number' && isFinite(v) ? Math.round(v) : null; };
    var de = document.documentElement, vv = window.visualViewport, out = { cw: num(de && de.clientWidth), dw: null, scw: null, wide: '' };
    try {
      var se = document.scrollingElement || de;
      out.scw = num(se && se.scrollWidth);
      out.dw = vv ? num(vv.width * vv.scale) : num(window.innerWidth);
      if (!(out.cw && out.scw && out.scw > out.cw + 1)) return out;
      var key = out.cw + 'x' + out.scw;
      if (LR_WIDE.key === key && LR_WIDE.out) { out.wide = LR_WIDE.out.wide; return out; }
      var all = document.body ? document.body.getElementsByTagName('*') : [], edge = out.cw + 1, sx = window.scrollX || 0;
      for (var i = 0; i < all.length && i < 4000; i++) {
        var el = all[i], r = el.getBoundingClientRect();
        if (!(r.width > 0 && r.right + sx > edge)) continue;
        out.wide = (el.tagName.toLowerCase() + (el.id ? '#' + el.id : (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\s+/)[0] : ''))).slice(0, 24);
        break;
      }
      LR_WIDE.key = key; LR_WIDE.out = { wide: out.wide };
    } catch (_e) { /* a report only */ }
    return out;
  }
  function lrDevice() {
    if (LR.device) return;
    LR.device = true;
    var sc = window.screen || {}, w = lrWide();
    layoutCrumb('device', { sw: sc.width, sh: sc.height, sah: sc.availHeight, oh: window.outerHeight, ow: window.outerWidth, dpr: window.devicePixelRatio,
      sat: lrProbe('padding-top:env(safe-area-inset-top)', 'paddingTop'), sab: lrProbe('padding-bottom:env(safe-area-inset-bottom)', 'paddingBottom'),
      anyCoarse: lrMatch('(any-pointer: coarse)'), shortTouch: lrMatch(SHORT_TOUCH_MQ), rail: typeof sideRail === 'function' ? sideRail() : false, railHit: typeof RAIL === 'object' ? RAIL.hit : 0, phone: isPhone(), cw: w.cw, dw: w.dw, scw: w.scw, wide: w.wide });
  }
  // 7.0.38 (lead 07:49, Miles 07:47 "I just need the pings as well"): what this browser could do for notifications, so
  // nobody designs iPhone pings from a guess. Once per open, booleans and short fixed labels only: never the host, the
  // address or any other part of the URL but its scheme, no token, no permission prompt, nothing registered. Reading
  // Notification.permission does not ask; nothing here calls requestPermission, register or subscribe.
  function lrCaps() {
    if (LR.caps) return;
    LR.caps = true;
    var n = window.Notification, nav = window.navigator || {}, proto = String((window.location && window.location.protocol) || '');
    // The kind of host only, never the host: an IP address (v4 or v6), a Tailscale name (*.ts.net), or anything else.
    var host = String((window.location && window.location.hostname) || '').toLowerCase();
    var hostKind = /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || /^\[?[0-9a-f:]+\]?$/.test(host) && host.indexOf(':') >= 0 ? 'ip' : /\.ts\.net$/.test(host) ? 'ts.net' : 'other';
    var perm = n && typeof n.permission === 'string' && /^(default|granted|denied)$/.test(n.permission) ? n.permission : n ? 'other' : 'none';
    layoutCrumb('caps', {
      secure: window.isSecureContext === true,
      proto: /^(https|http|file):$/.test(proto) ? proto.slice(0, -1) : 'other',
      hostKind: hostKind,
      standalone: lrMatch('(display-mode: standalone)'),
      iosStandalone: nav.standalone === true,
      swApi: 'serviceWorker' in nav,
      pushApi: 'PushManager' in window,
      // iOS 18.4+: window.pushManager allows a push with no service worker (Declarative Web Push). Its own field.
      pushMgr: 'pushManager' in window,
      notifApi: 'Notification' in window,
      notifPerm: perm
    });
  }
  // The focus line is for touch screens only (QA W3): on a Mac it would only spend the budget.
  function lrFocus() {
    if (!vpTyping()) return;
    var a = document.activeElement, fs = null;
    LR.field = a;
    if (!lrMatch('(pointer: coarse)')) return;
    try { fs = parseFloat(getComputedStyle(a).fontSize); } catch (_e) { fs = null; }
    var s = lrScroll();
    // The width numbers only when this focus line will be sent (its own budget), so a capped page never scans.
    var w = typeof crumbs === 'object' && crumbs && crumbs.focus >= LAYOUT_FOCUS_MAX ? { cw: null, dw: null, wide: '' } : lrWide();
    layoutCrumb('focus', { pane: lrPane(), field: lrKind(a), fs: fs, sy: s.sy, smax: s.smax, scw: s.sw, kb: LR.up, n: ++LR.focusN, cw: w.cw, dw: w.dw, wide: w.wide });
  }
  function lrHooks(what, v) { LR.hooks.forEach(function (fn) { try { fn(what, v); } catch (err) { console.error(err); } }); }
  function lrGap(v) {
    var f = LR.field, box = f && f.closest ? (f.closest('form') || f) : f;
    if (!box || box.isConnected === false || !box.getBoundingClientRect) return null;
    return Math.round(v.top + v.height - box.getBoundingClientRect().bottom);
  }
  function lrAfter() {
    LR.after = 0;
    if (LR.up) return;
    var v = viewportFit(), s = lrScroll(), gap = lrGap(v);
    lrHooks('after', v);
    var s2 = lrScroll();
    layoutCrumb('kb-after', { pane: lrPane(), n: LR.cycle, gap: gap, sy: s.sy, smax: s.smax, over: s.sy > s.smax, gapNow: lrGap(viewportFit()), syNow: s2.sy,
      dvh: lrProbe('height:100dvh', 'h'), svh: lrProbe('height:100svh', 'h'), lvh: lrProbe('height:100lvh', 'h'), lh: v.layoutH });
  }
  // 7.0.17: when the page's zoom crosses 1.01 either way, one breadcrumb (inside layoutCrumb's caps): the scale, the
  // pane, the focused element's tag (never its text or value) and how long since the last touch. A double-tap zoom
  // reads as a few hundred ms after a touch with no field focused; a focus zoom as an INPUT or TEXTAREA. Read only:
  // nothing here changes the zoom.
  function zoomCrumb(v) {
    var zoomed = !!(v && v.zoomed);
    if (zoomed === LR.zoomed) return false;
    LR.zoomed = zoomed;
    var a = document.activeElement, tag = a && a !== document.body && a.tagName ? String(a.tagName).toLowerCase().slice(0, 24) : 'none';
    return layoutCrumb(zoomed ? 'zoom-in' : 'zoom-out', { pane: lrPane(), scale: v.scale, tag: tag, sinceTouch: LR.touchAt ? Date.now() - LR.touchAt : -1 });
  }
  function lrApply() {
    LR.frame = 0;
    var v = viewportFit(), de = document.documentElement;
    zoomCrumb(v);
    // At 85% page scale a 16 CSS px field is only 13.6 px on screen. Set the
    // resting size before focus and hold it through keyboard animations.
    var vv = window.visualViewport;
    if (vv && vv.scale > 0 && !vpTyping() && de && de.style && lrMatch('(any-pointer: coarse)')) {
      var font = Math.ceil(16 / Math.min(1, Math.max(0.5, vv.scale)));
      if (font !== LR.fieldFont) {
        LR.fieldFont = font;
        de.style.setProperty('--composer-field-size', font + 'px');
        // The Messages hint is fitted to the field's own type: a new size picks its form again (cos-chat.js fitHint).
        var cc = window.COSWeb && window.COSWeb.cosChat; if (cc && cc.fitHint) cc.fitHint();
      }
    }
    // Written only when they change: a pinch or pan fires this every frame, and each write restyles the page.
    var box = v.top + '|' + v.height + '|' + v.dock, moved = box !== LR.box;
    if (moved && de && de.style && de.style.setProperty) {
      LR.box = box;
      de.style.setProperty('--vv-top', v.top + 'px'); de.style.setProperty('--vv-h', v.height + 'px'); de.style.setProperty('--vv-below', v.dock + 'px');
    }
    var up = !!((v.vv || (v.bad && v.top > 0)) && v.inset >= KB_UP_PX && vpTyping());
    if (de && de.classList) {
      de.classList.toggle('kb-up', up);
      // Standalone WebKit can keep its smaller viewport after a fold. Let CSS use the full
      // screen only while the view is at rest; editing, panning and zoom use the visible box.
      var standalone = window.navigator && window.navigator.standalone === true || lrMatch('(display-mode: standalone)');
      de.classList.toggle('standalone-at-rest', standalone && !v.zoomed && !v.top && !vpTyping());
    }
    if (up === LR.up) { if (up && moved) lrHooks('move', v); return v; }
    LR.up = up; LR.cycle++;
    layoutCrumb(up ? 'kb-open' : 'kb-close', { pane: lrPane(), n: LR.cycle, inset: v.inset, below: v.below, dock: v.dock, lh: v.layoutH, top: v.top, h: v.height,
      zoomed: v.zoomed, shrank: Math.round(window.innerHeight || 0) < v.layoutH });
    if (LR.after) { clearTimeout(LR.after); LR.after = 0; }
    if (!up) LR.after = setTimeout(lrAfter, KB_AFTER_MS);
    lrHooks(up ? 'open' : 'close', v);
    return v;
  }
  function lrFit() {
    if (LR.frame) return;
    if (!window.requestAnimationFrame) { lrApply(); return; }
    LR.frame = window.requestAnimationFrame(lrApply);
  }
  // Touch UAs can defer :active until a click. Paint contact without capturing the pointer,
  // cancelling native gestures, or handling the action here.
  (function composerPressFeedback() {
    var held = null;
    var passive = { capture: true, passive: true };
    function clear() {
      if (held) held.control.removeAttribute('data-contact');
      held = null;
    }
    function finish(e) {
      if (held && e.pointerId === held.id) clear();
    }
    document.addEventListener('pointerdown', function (e) {
      if (e.pointerType !== 'touch' && e.pointerType !== 'pen') return;
      clear();
      if (!e.isPrimary || e.button !== 0 || !e.target.closest) return;
      var control = e.target.closest('#session-send, .pa-go, .cc-ask, .cc-drop, #rr-send, .cc-attach');
      if (!control || !control.closest('#session-form, #pane-messages form') ||
          !control.matches('button:enabled, label:not(.full):has(input:enabled)')) return;
      held = { control: control, id: e.pointerId, x: e.clientX, y: e.clientY };
      control.setAttribute('data-contact', '');
    }, passive);
    document.addEventListener('pointermove', function (e) {
      if (!held || held.id !== e.pointerId) return;
      if (Math.hypot(e.clientX - held.x, e.clientY - held.y) > 10 ||
          !held.control.contains(document.elementFromPoint(e.clientX, e.clientY))) clear();
    }, passive);
    document.addEventListener('pointerup', finish, passive);
    document.addEventListener('pointercancel', finish, passive);
    document.addEventListener('lostpointercapture', finish, passive);
    document.addEventListener('scroll', clear, passive);
    document.addEventListener('visibilitychange', function () { if (document.hidden) clear(); });
    window.addEventListener('blur', clear);
    window.addEventListener('pagehide', clear);
  })();

  // iOS can blur the textarea on mousedown and remove a keyboard-only control
  // before its click. Keep focus until the button receives the actual activation.
  function keyboardAction(e) {
    if (!document.documentElement.classList.contains('kb-up') || !e.target.closest) return null;
    var button = e.target.closest('[data-hide-keyboard], .pa-go');
    var field = document.activeElement;
    if (!button || !field || field.tagName !== 'TEXTAREA' || !field.form || field.form !== button.form) return null;
    return field;
  }
  document.addEventListener('mousedown', function (e) {
    if (keyboardAction(e)) e.preventDefault();
  }, true);
  document.addEventListener('click', function (e) {
    var field = keyboardAction(e);
    if (field) field.blur();
  }, true);
  // On iOS an app switch may send visibilitychange alone; the first measurement back can
  // still belong to the app switcher. Keep one foreground cycle, independent of route or draft.
  function wireViewportResume() {
    if (!(window.navigator && window.navigator.standalone || lrMatch('(display-mode: standalone)')) || uaClass().os !== 'ios') return;
    var timers = [], sleeping = false, baseline = null, first = null, undo = null, postureTimer = null, observedWidth = window.innerWidth;
    var observedOrientation = window.screen.orientation && window.screen.orientation.type || window.orientation;
    function later(fn, ms) { timers.push(setTimeout(fn, ms)); }
    function cancel() {
      clearTimeout(postureTimer); postureTimer = null;
      timers.forEach(clearTimeout); timers = [];
      if (undo) undo();
    }
    function measure() {
      var vv = window.visualViewport, de = document.documentElement, screen = window.screen;
      if (!vv || !screen || editingOrModal() || vv.scale <= 0 || vv.scale > 1.01 ||
          Math.abs(vv.offsetTop) > 1 || Math.abs(vv.offsetLeft) > 1) return null;
      var w = Math.round(vv.width), h = Math.round(vv.height);
      // On the unfolded handset WebKit sometimes reports minus the lost strip as vv.height
      // (-96.37), even while innerHeight and clientHeight agree on a usable 690px window.
      // Accept only a plausible strip on a landscape handset or an unfolded portrait panel. Zero and WebKit's large negative
      // transition sentinels cannot describe this state.
      var gap = -h;
      var invalidVisual = gap >= 32 && gap <= window.innerHeight * .3 && (window.innerWidth > window.innerHeight || unfoldedPanel()) && handset();
      if (invalidVisual) h = Math.round(window.innerHeight);
      if (h < VV_MIN_PX || Math.abs(w - de.clientWidth) > 2 || Math.abs(h - de.clientHeight) > 2 ||
          Math.abs(w - window.innerWidth) > 2 || Math.abs(h - window.innerHeight) > 2) return null;
      var large = lrProbe('height:100lvh', 'h');
      if (!large) return null;
      var orientation = screen.orientation && screen.orientation.type || window.orientation;
      var posture = [w, vv.scale, screen.width, screen.height, orientation].join('/');
      var missing = large - h;
      // On the Duo after an app switch the three positive window heights can all be
      // 691 while 100lvh stays 787. Its screen still describes the folded panel.
      var unfoldedGap = !invalidVisual && missing >= 32 && missing <= large * .25 &&
        vv.scale < 1 && unfoldedPanel() &&
        lrProbe('padding-top:env(safe-area-inset-top)', 'paddingTop') === 0;
      return { posture: posture, orientation: orientation, scale: vv.scale, width: w, landscape: w > h, h: h, large: large,
        invalidVisual: invalidVisual, unfoldedGap: unfoldedGap };
    }
    function remember(m) { if (m && !m.invalidVisual && Math.abs(m.large - m.h) <= 2) baseline = m; }
    function record(stage, m) {
      layoutCrumb('resume-fit', { stage: stage, pane: lrPane(), lvh: m && m.large, fitH: m && m.h,
        sat: lrProbe('padding-top:env(safe-area-inset-top)', 'paddingTop'), typing: vpTyping() });
    }
    function shortAgain(m) {
      return m && baseline && m.posture === baseline.posture && Math.abs(m.large - baseline.h) <= 2 && m.large - m.h >= 32;
    }
    function unfoldedPanel() {
      var screen = window.screen, vv = window.visualViewport;
      var longSide = Math.max(screen.width, screen.height);
      if (window.innerWidth > window.innerHeight) return vv.width * vv.scale > longSide + 2;
      // In portrait neither width alone exceeds the reported panel's long side.
      // At the actual display scale BOTH axes of the unfolded window exceed it
      // on their corresponding sides. A folded handset or iPad split view fits.
      return vv.width * vv.scale > Math.min(screen.width, screen.height) + 2 &&
        window.innerHeight * vv.scale > longSide + 2;
    }
    function handset() {
      if (/iPhone/.test(navigator.userAgent)) return true;
      return unfoldedPanel() && (window.innerWidth < window.innerHeight ||
        (window.CosShortScreen && window.CosShortScreen()));
    }
    // A fit reset can restore all 97 lost pixels while leaving the *document*
    // in negative overscroll. Only correct the matching host displacement;
    // Sessions and Messages keep their real scroll positions inside the shell.
    function restoreOrigin(before) {
      var vv = window.visualViewport, de = document.documentElement;
      if (document.hidden || editingOrModal() || !vv || vv.height !== 0 || vv.scale > 1 || vv.scale <= 0 ||
          Math.abs(vv.offsetLeft) > 1 || Math.abs(vv.scale - before.scale) > .01 ||
          Math.abs(window.innerWidth - before.width) > 2 || Math.abs(window.innerHeight - before.large) > 2 ||
          Math.abs(de.clientHeight - before.large) > 2 || Math.abs(vv.width - window.innerWidth) > 2) return;
      var expected = before.large - before.h, shell = document.querySelector('.app-shell');
      if (expected < 32 || !shell || Math.abs(window.scrollY + expected) > 2 ||
          Math.abs(vv.offsetTop + expected) > 2 || Math.abs(shell.getBoundingClientRect().top - expected) > 2) return;
      window.scrollTo({ left: window.scrollX, top: 0, behavior: 'instant' });
      lrFit();
      record('reset-negative-origin', null);
      later(function () {
        var aligned = Math.abs(window.scrollY) <= 2 && Math.abs(shell.getBoundingClientRect().top) <= 2;
        record(aligned ? 'origin-aligned' : 'origin-displaced', measure());
      }, 180);
    }
    function editingOrModal() {
      return vpTyping() || modalLayer() ||
        (document.activeElement && document.activeElement.tagName === 'IFRAME');
    }
    function restoreFit() {
      // Certain landscape Home Screen windows keep the smaller viewport even after settling.
      // Ask WebKit to renegotiate only the fit policy. Never change scale, move scroll, or
      // push a footer into the region the OS still owns. The next task or interaction restores it.
      var meta = document.querySelector('meta[name="viewport"]');
      if (!meta) return;
      var before = meta.getAttribute('content') || '';
      var during = before.replace(/(\bviewport-fit\s*=\s*)cover\b/i, '$1contain');
      if (during === before) return;
      undo = function () {
        if (meta.getAttribute('content') === during) meta.setAttribute('content', before);
        undo = null;
      };
      meta.setAttribute('content', during);
      // Give WebKit a painted frame with the intermediate policy, even when the
      // switcher throttles rendering. Timers and interaction still bound its lifetime.
      var release = undo;
      function finish() { if (undo === release) { release(); lrFit(); } }
      document.documentElement.getBoundingClientRect();
      if (window.requestAnimationFrame) {
        window.requestAnimationFrame(function () { if (undo === release) window.requestAnimationFrame(finish); });
        later(finish, 250);
      } else later(finish, 32);
      return true;
    }
    function sleep() {
      if (sleeping) return;
      if (!undo) remember(measure());
      sleeping = true; cancel();
    }
    function wake() {
      if (document.hidden || !sleeping) return;
      sleeping = false; cancel();
      // Discard a requestAnimationFrame parked before suspension. Re-read synchronously
      // now and after animation, even if WebKit never fires another resize.
      if (LR.frame) window.cancelAnimationFrame(LR.frame);
      LR.frame = 0; lrApply(); railSync();
      first = null;
      var attempted = false;
      function check() {
        lrFit();
        var m = measure();
        var unfolded = first && m && first.unfoldedGap && m.unfoldedGap && Math.abs(first.large - m.large) <= 2 &&
          (!baseline || baseline.landscape !== m.landscape || baseline.orientation === m.orientation);
        if (!attempted && first && m && first.posture === m.posture && Math.abs(m.h - first.h) <= 2 &&
            (unfolded || first.invalidVisual || m.invalidVisual || (shortAgain(first) && shortAgain(m))) && handset()) {
          attempted = true;
          if (restoreFit()) {
            record(first.invalidVisual || m.invalidVisual ? 'invalid-height' : unfolded ? 'unfolded-gap' : 'retry', m);
            later(function () {
              restoreOrigin(m);
              var after = measure();
              var outcome = !after || after.posture !== m.posture ? 'unmeasurable' :
                after.h >= m.h + 32 && !after.invalidVisual ? 'regained-height' : 'no-height-gain';
              record(outcome, after);
            }, 600);
          }
        }
        // Keep the previous healthy reference until we've compared both reads. A short,
        // positive reading can follow the impossible one before WebKit returns to normal.
        if (m && !attempted && !m.invalidVisual) remember(m);
        first = m;
        return m;
      }
      later(check, 160);
      later(check, 460);
      later(function () { record('settled', check()); }, 960);
    }
    var initial = measure();
    remember(initial);
    if (initial && initial.unfoldedGap && !document.hidden) { sleeping = true; wake(); }
    document.addEventListener('visibilitychange', function () { if (document.hidden) sleep(); else wake(); });
    window.addEventListener('pagehide', sleep);
    window.addEventListener('pageshow', function (e) { if (e.persisted) wake(); });
    function postureChange() {
      var previousWidth = observedWidth, previousOrientation = observedOrientation;
      observedWidth = window.innerWidth;
      cancel();
      if (sleeping || document.hidden || editingOrModal()) return;
      // The viewport can still be reporting the previous posture at orientationchange.
      // Sample after the transition, then use the same two-read checks as a foreground return.
      postureTimer = setTimeout(function () {
        postureTimer = null;
        var m = measure();
        if (document.hidden || !m) return;
        observedOrientation = m.orientation;
        if (Math.abs(m.width - previousWidth) <= 2 && m.orientation === previousOrientation) return;
        if (m.unfoldedGap || m.invalidVisual) { sleeping = true; wake(); }
        else remember(m);
      }, 400);
    }
    window.addEventListener('orientationchange', postureChange);
    window.addEventListener('resize', function () {
      if (Math.abs(window.innerWidth - observedWidth) > 2) postureChange();
    });
    document.addEventListener('pointerdown', cancel, { capture: true, passive: true });
    document.addEventListener('touchstart', cancel, { capture: true, passive: true });
    document.addEventListener('focusin', cancel, true);
    document.addEventListener('keydown', cancel, true);
  }
  (function lrListen() {
    wireViewportResume();
    var vv = window.visualViewport;
    if (vv && vv.addEventListener) { vv.addEventListener('resize', lrFit); vv.addEventListener('scroll', lrFit); }
    window.addEventListener('resize', lrFit); window.addEventListener('orientationchange', lrFit); window.addEventListener('pageshow', lrFit);
    document.addEventListener('focusin', function () { lrFocus(); lrFit(); });
    // 7.0.17: when the last touch landed, for the zoom breadcrumb only. Passive: it never blocks a gesture.
    document.addEventListener('touchstart', function () { LR.touchAt = Date.now(); }, { capture: true, passive: true });
    document.addEventListener('focusout', function () { setTimeout(lrFit, 0); });
    shellHooks.push(function () { lrDevice(); lrCaps(); lrFit(); });
  })();
  // 7.0.17 (Miles 2026-11-10, the Duo web app zooming in and out around the keyboard): on iOS only, the viewport is
  // capped at maximum-scale=1, once, as the page loads. Other platforms keep the viewport exactly as it is. Never while
  // the page is already zoomed (a reload mid-zoom), so the zoom is never changed under the person's fingers; nothing
  // calls this again after load.
  function viewportCap(meta, ua, vv) {
    if (!meta || ua.os !== 'ios') return false;
    if (vv && vv.scale > 1.01) return false;
    var content = String(meta.getAttribute('content') || '');
    if (/maximum-scale\s*=/.test(content)) return false;
    meta.setAttribute('content', content + (content ? ', ' : '') + 'maximum-scale=1');
    return true;
  }
  try { viewportCap(document.querySelector('meta[name="viewport"]'), uaClass(), window.visualViewport); } catch (_e) { /* the viewport stays as it is */ }
  window.COSWeb.keyboardUp = function () { return LR.up; };
  window.COSWeb.onKeyboard = function (fn) { if (typeof fn === 'function') LR.hooks.push(fn); };
  // ── end layout reports

  // ── Anand slides 18 and 19: Refresh is one way, in one place ──
  // Miles (Dec 2 call): pull down is fine on a phone, "you wouldn't expect that on desktop". So where the pointer is coarse,
  // the screen narrow and nothing hovers (the phone, the folded Duo) a page is pulled down to read it again; everywhere
  // else its header ends in one Refresh icon (control.css .pg-refresh, the same query), a narrow window with a mouse too.
  // A pull only presses that same icon, so each pane's own handler runs unchanged, and it works only on a page that has
  // one on screen: the COS thread, a session or message reader and every pushed page have none and keep their own scroll.
  // It never starts in a field, the rail, a divider, the graph, a dialog or a sheet, or while one is open (modalLayer), or
  // while any scroller under the finger, or the page, is scrolled down. Sideways or upward, it is a swipe or a scroll.
  // A touch-only screen: with any fine pointer (a mouse, a trackpad) the icon is drawn and there is no pull (second review).
  var PULL_MQ = '(max-width: 599px) and (pointer: coarse) and (hover: none) and (not (any-pointer: fine))';
  var PULL = { slop: 10, threshold: 72, hooked: false, g: null, running: false };
  var PULL_EDIT = 'input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, select, [contenteditable]:not([contenteditable="false"])';
  var PULL_SKIP = 'input, textarea, select, [contenteditable]:not([contenteditable="false"]), .rail, dialog, [aria-modal="true"], .sheet-backdrop, .mm-backdrop, .ta-layer, .rm-view, .split-handle, .sx-handle, .mm-graph, canvas';
  /** One pull, from where it started to where the finger is now. Pure. p: { x0, y0, x, y, scrolled (a scroller under the
   *  finger, or the page, was scrolled down when it started), lock ('' undecided, 'pull', 'off'), slop, threshold }.
   *  Returns { lock, dist, ready, hold }: hold is "take this move from the browser" (its overscroll and its own pull),
   *  only once it is a pull. While undecided (inside the slop) nothing is cancelled: on iOS a cancelled first move can
   *  block a sideways scroll for the whole gesture (the second review: a tab strip's first sample, dx 3, dy 4). */
  function pullDecide(p) {
    var off = { lock: 'off', dist: 0, ready: false, hold: false };
    if (!p || p.lock === 'off' || p.scrolled) return off;
    var dx = p.x - p.x0, dy = p.y - p.y0, lock = p.lock || '';
    if (!lock) {
      if (Math.abs(dx) < p.slop && Math.abs(dy) < p.slop) return { lock: '', dist: 0, ready: false, hold: false };
      if (dy <= 0 || Math.abs(dx) > dy) return off;
      lock = 'pull';
    }
    var dist = Math.max(0, dy);
    return { lock: 'pull', dist: dist, ready: dist >= p.threshold, hold: true };
  }
  function pullOn() { try { return !!(window.matchMedia && window.matchMedia(PULL_MQ).matches); } catch (_e) { return false; } }
  /** QA review: the words for Refresh on this device. Where the page is pulled (the icon is not drawn) they say so:
   *  refreshHintWords() "Pull down to refresh", refreshHintWords('to try again') "Pull down to try again",
   *  refreshHintWords('Work') "Pull down to refresh Work"; elsewhere the header's Refresh: "Refresh", "Refresh to try
   *  again", "Refresh Work". mid: lower case first, for the middle of a sentence. Read each time it is drawn, so a fold
   *  changes it. Not refreshWords: that is Today's summary-answer helper above (round two blocker, 12/04). */
  function refreshHintWords(rest, mid) {
    var r = rest ? String(rest) : '', out;
    if (!pullOn()) out = 'Refresh' + (r ? ' ' + r : '');
    else out = /^(to|for) /.test(r) ? 'Pull down ' + r : 'Pull down to refresh' + (r ? ' ' + r : '');
    return mid ? out.charAt(0).toLowerCase() + out.slice(1) : out;
  }
  if (typeof window !== 'undefined' && window.COSWeb) window.COSWeb.refreshHintWords = refreshHintWords;
  // QA review: the hidden icon tells a sighted touch user nothing, so Today says it once, quietly, under its header, until
  // the first pull that refreshes on this device (remembered in this browser, never shown again). The slide draws only
  // the arrow while pulling; this one muted line is the first-open cue.
  var PULL_LEARNED_KEY = 'cos.pull.learned';
  function pullLearned() { try { return window.localStorage && window.localStorage.getItem(PULL_LEARNED_KEY) === '1'; } catch (_e) { return true; } }
  function pullCueSync() {
    var el = $('today-pull-cue'); if (!el) return;
    var show = pullOn() && !pullLearned();
    if (el.hidden === show) el.hidden = !show;
  }
  /** The open page's own Refresh, if it has one on screen (the phone keeps it for a screen reader: a 1 px box). */
  function pullTarget() {
    var pane = $('pane-' + parseRoute().pane);
    if (!pane || (pane.classList && pane.classList.contains('hidden')) || !pane.querySelectorAll) return null;
    var list = pane.querySelectorAll('.pg-refresh');
    for (var i = 0; i < list.length; i++) if (!list[i].disabled && list[i].getClientRects && list[i].getClientRects().length) return list[i];
    return null;
  }
  function pullScrolled(node) {
    for (var el = node; el && el.nodeType === 1; el = el.parentElement) if (el.scrollTop > 0) return true;
    var se = document.scrollingElement || document.documentElement;
    return !!(se && se.scrollTop > 0) || (window.scrollY || 0) > 0;
  }
  /** The finger is on something that scrolls sideways (a tab strip, a row of chips): its swipe is never a pull. Round two:
   *  exactly a sideways scroller: overflow-x auto or scroll and at least 16 px wider than its box, and not a vertical
   *  scroller. A vertical scroller (Sessions' list, the folded Duo's framed workspace; overflow-y auto makes overflow-x
   *  compute to auto) must never count, or the page could not be pulled at all. "Not a vertical scroller" reads its
   *  height too, not overflow-y alone: a strip that sets only overflow-x: auto has overflow-y computed to auto as well
   *  (CSS turns the other axis's visible into auto), so overflow-y alone would never let a tab strip count. */
  function pullSideways(node) {
    for (var el = node; el && el.nodeType === 1; el = el.parentElement) {
      if (!(el.scrollWidth - el.clientWidth >= 16)) continue;
      var cs = null; try { cs = window.getComputedStyle(el); } catch (_e) { cs = null; }
      var ox = cs ? String(cs.overflowX || '') : '', oy = cs ? String(cs.overflowY || '') : '';
      if (ox !== 'auto' && ox !== 'scroll') continue;
      // It scrolls up and down: the same 16 px as sideways (round three: Speakers' strip has 7 px of vertical overflow from
      // its tabs' 46 px tap layer, and must still count as a strip).
      if ((oy === 'auto' || oy === 'scroll') && el.scrollHeight - el.clientHeight >= 16) continue;
      return true;
    }
    return false;
  }
  function pullStill() { try { return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (_e) { return false; } }
  /** The round arrow: follows the finger and turns (still under Reduce Motion), and turns after the pull (pullRun). */
  function pullShow(dist, ready, busy) {
    var el = $('pull-ind');
    if (!el) {
      if (!dist && !busy) return;
      el = document.createElement('div'); el.id = 'pull-ind'; el.className = 'pull-ind'; el.setAttribute('aria-hidden', 'true');
      el.innerHTML = '<svg class="icon"><use href="#i-refresh"/></svg>';
      document.body.appendChild(el);
    }
    var still = pullStill(), y = busy || still ? 0 : Math.round(Math.min(dist, PULL.threshold * 1.5) * 0.6);
    el.classList.toggle('on', dist > 0 || !!busy); el.classList.toggle('ready', !!ready); el.classList.toggle('busy', !!busy);
    el.style.transform = 'translateY(' + y + 'px)' + (busy || still ? '' : ' rotate(' + Math.round(dist * 3) + 'deg)');
  }
  /** Press the page's own Refresh; the arrow turns at least 600 ms, and longer only while that control stays disabled
   *  (8 s at most). Only Today, Work, Meetings, Speakers and Sessions' header (not its list head's icon) disable theirs
   *  while reading; on the other pages the arrow stops at 600 ms whether or not the read has finished: there is no
   *  shared "still reading" signal to wait on. */
  function pullRun(btn) {
    var started = Date.now();
    PULL.running = true;
    try { if (window.localStorage) window.localStorage.setItem(PULL_LEARNED_KEY, '1'); } catch (_e) { /* the cue may show again */ }
    pullCueSync();
    pullShow(0, false, true);
    btn.click();
    var check = function () {
      var waited = Date.now() - started, live = btn.isConnected ? btn : pullTarget();
      if (waited < 600 || (live && live.disabled && waited < 8000)) { setTimeout(check, 150); return; }
      PULL.running = false;
      pullShow(0, false, false);
    };
    setTimeout(check, 150);
  }
  function pullIdle() { if (!PULL.running) pullShow(0); }
  // Third review: breadcrumbs through the app's own channel (layoutCrumb, POST /api/diag/client): a pull that fired, and a
  // gesture that would have been one (down past the threshold) but was refused, with why: scrolled, sideways, field,
  // modal, skip (a field, the rail, a divider, a dialog...). Fixed labels and numbers only, never text. At most
  // PULL_CRUMB_MAX rows a page load, and PULL_CRUMB_KIND of any one kind.
  var PULL_CRUMB_MAX = 6, PULL_CRUMB_KIND = 2, PULL_CRUMBS = { n: 0, by: {} };
  function pullCrumb(what, why, dist) {
    var key = what + ':' + (why || '');
    if (PULL_CRUMBS.n >= PULL_CRUMB_MAX || (PULL_CRUMBS.by[key] || 0) >= PULL_CRUMB_KIND || typeof layoutCrumb !== 'function') return false;
    PULL_CRUMBS.n++; PULL_CRUMBS.by[key] = (PULL_CRUMBS.by[key] || 0) + 1;
    var data = { pane: String(parseRoute().pane || '').slice(0, 24), dist: Math.round(dist || 0) };
    if (why) data.why = why;
    return layoutCrumb(what, data);
  }
  function pullHook() {
    if (PULL.hooked || typeof document === 'undefined' || !document.addEventListener) return;
    PULL.hooked = true;
    if (window.addEventListener) window.addEventListener('resize', pullCueSync);   // a fold changes whether the page pulls
    // The move listener cannot be passive (a pull takes its moves from the browser), so it is attached only while a pull
    // could be starting and taken off again: every other scroll on the page stays on passive listeners.
    var clear = function () { PULL.g = null; if (document.removeEventListener) document.removeEventListener('touchmove', move, { passive: false }); };
    var move = function (e) {
      var g = PULL.g; if (!g || !e.touches || e.touches.length !== 1) { clear(); pullIdle(); return; }
      var d = pullDecide({ x0: g.x0, y0: g.y0, x: e.touches[0].clientX, y: e.touches[0].clientY, scrolled: g.scrolled, lock: g.lock, slop: PULL.slop, threshold: PULL.threshold });
      g.lock = d.lock; g.ready = d.ready; g.dist = d.dist;
      if (d.lock === 'off') { clear(); pullIdle(); return; }
      if (d.hold && e.cancelable) e.preventDefault();
      if (d.lock === 'pull') pullShow(d.dist, d.ready, false);
    };
    document.addEventListener('touchstart', function (e) {
      clear(); PULL.no = null;
      if (PULL.running || !e.touches || e.touches.length !== 1 || !pullOn()) return;
      var t = e.target, no = function (why) { PULL.no = { why: why, x0: e.touches[0].clientX, y0: e.touches[0].clientY }; };
      if (modalLayer()) return no('modal');
      if (t && t.closest && t.closest(PULL_SKIP)) return no('skip');
      if (document.documentElement.classList.contains('focus')) return;
      if (pullScrolled(t)) return no('scrolled');
      if (pullSideways(t)) return no('sideways');
      // Never while something is being typed (a field has focus, the keyboard is up): a refresh could redraw under it.
      // Round two: only a field on screen in this page counts: WebKit can keep focus on a field in a pane a route hid.
      var ae = document.activeElement, cur = $('pane-' + parseRoute().pane);
      if (ae && ae.matches && ae.matches(PULL_EDIT) && ae.getClientRects && ae.getClientRects().length && (!cur || !cur.contains || cur.contains(ae) || !(ae.closest && ae.closest('.pane')))) return no('field');
      var btn = pullTarget(); if (!btn) return;
      PULL.g = { x0: e.touches[0].clientX, y0: e.touches[0].clientY, lock: '', scrolled: false, btn: btn, ready: false };
      document.addEventListener('touchmove', move, { passive: false });
    }, { passive: true });
    document.addEventListener('touchend', function (e) {
      var g = PULL.g, no = PULL.no; clear(); PULL.no = null;
      if (no) {
        var c = e && e.changedTouches && e.changedTouches[0], dy = c ? c.clientY - no.y0 : 0, dx = c ? c.clientX - no.x0 : 0;
        if (dy >= PULL.threshold && Math.abs(dx) < dy) pullCrumb('pull-no', no.why, dy);   // it would have been a pull
        return;
      }
      if (!g) return;
      // Panes are hidden, not removed: a route change during the pull leaves its button in the page, so it must still be
      // the page's own Refresh on screen now (the second review).
      if (g.lock === 'pull' && g.ready && !g.btn.disabled && g.btn.isConnected && g.btn === pullTarget()) { pullCrumb('pull', '', g.dist); pullRun(g.btn); } else pullIdle();
    }, { passive: true });
    document.addEventListener('touchcancel', function () { var g = PULL.g; clear(); if (g) pullIdle(); }, { passive: true });
  }

  // Every pane module is a plain script after this one; boot waits for all of them.
  function boot() {
    if (typeof railSync === 'function') railSync();   // 7.0.29: before the shell shows, so the rail never moves the page
    if (typeof pullHook === 'function') pullHook();   // Anand slides 18 and 19: pull down to refresh on a phone
    if (typeof pullCueSync === 'function') pullCueSync();
    // The open-time report's clock (ms since navigation start, -1 where there is none) and the two numbers boot gives it:
    // when boot started (every script had run) and the sign-in check's round trip. Kept inside boot, and FIRST_PAINT
    // looked up, never assumed, because the harnesses that run boot alone have neither.
    var openClock = function () { try { return typeof performance === 'object' && performance && performance.now ? performance.now() : -1; } catch (_e) { return -1; } };
    var openTimes = typeof FIRST_PAINT === 'object' && FIRST_PAINT ? FIRST_PAINT : null;
    var openRtt = function (asked) { if (openTimes && asked >= 0 && openTimes.rtt == null) openTimes.rtt = Math.round(openClock() - asked); };
    if (openTimes && openTimes.boot == null) openTimes.boot = Math.round(openClock());
    var params = new URLSearchParams(location.search);
    var linkCode = params.get('code');
    if (linkCode && !params.get('handoff')) {
      history.replaceState({}, document.title, location.pathname + location.hash);
      api('/api/web-session/login', { method: 'POST', body: { code: linkCode } }).then(showShell)
        .catch(function (err) {
          if (!(err && err.status)) { showAuth(UNREACHABLE_COPY); var box0 = $('auth-code'); if (box0) box0.value = linkCode; return; }
          return linkFailed(err.message, function () { var box = $('auth-code'); if (box) box.value = linkCode; });
        });
      return;
    }
    var handoff = params.get('handoff');
    if (handoff) {
      history.replaceState({}, document.title, location.pathname + location.hash);
      api('/api/web-session/login', { method: 'POST', body: { handoff: handoff } }).then(showShell)
        .catch(function (err) {
          if (!(err && err.status)) return showAuth('That sign-in link did not work. Get a new one from COS Control on your Mac or the COS Glasses app, or use a code or the token.');
          return linkFailed(err.message);
        });
      return;
    }
    // The status read stays here in boot() itself (routes/web-phone-link.test.ts runs boot alone and pins it).
    // The open-time report carries its round trip (firstPaintDone).
    var asked = openClock();
    api('/api/web-session/status').then(function (st) { openRtt(asked); return bootAnswer(st); }, function (err) { openRtt(asked); return bootFail(err); });
  }
  // S1 item 7 (lead go, 20:11): a link or code the server refused may be old while this browser is still signed in (an
  // old QR, a reopened tab). Ask status first: signed in opens the app and says the link was old; signed out shows the
  // refusal as before, with nothing else changed. A status read that fails also shows the refusal.
  var OLD_LINK_COPY = 'That sign-in link was old or already used. This browser is still signed in.';
  function linkFailed(message, after) {
    return api('/api/web-session/status').then(function (st) {
      if (st && st.authenticated) { showShell(st); toast(OLD_LINK_COPY); return; }
      showAuth(message); if (after) after();
    }, function () { showAuth(message); if (after) after(); });
  }
  // The same read on every retry of the not-answering card.
  function bootStatus() {
    return api('/api/web-session/status').then(function (st) { return bootAnswer(st); }, function (err) { return bootFail(err); });
  }
  function bootAnswer(st) {
    AUTH_RETRY.n = 0;   // the Mac answered: a later not-answering card starts its quick checks again
    if (st && st.authenticated) return showShell(st);
    // Q1 S2: a browser that was signed in before learns why it is not now (the 30 days, no use in its last 2 days, a sign-out).
    showAuth(typeof signinKnown === 'function' && signinKnown() ? signinLapsedCopy() : undefined);
  }
  function bootFail(err) {
    // F23: a Mac that did not answer is not a sign-in problem. Say so, offer Try again, keep the form out of the way.
    // showAuth turns the card off first (authOffline(false)); that must not restart the 1, 2, 4, 8 s steps, so only a Mac
    // that answered (bootAnswer, or an error with a status here) resets them.
    if (err && err.status) { AUTH_RETRY.n = 0; showAuth(err.message); } else { showAuth(); authOffline(true); }
  }
  // Q1 M2: the not-answering card checks again while the page is in front, and stops while it is hidden. 7.0.28 (Miles
  // 19:28): the first checks come after 1, 2, 4 and 8 s, because a phone that opened the page before its tunnel was up
  // usually reaches the Mac within seconds; then every 30 s. The steps start over once the Mac has answered.
  var AUTH_RETRY = { timer: null, ms: 30000, steps: [1000, 2000, 4000, 8000], n: 0 };
  function authRetrySchedule(on) {
    if (AUTH_RETRY.timer) { clearTimeout(AUTH_RETRY.timer); AUTH_RETRY.timer = null; }
    if (!on || document.hidden) return;
    var ms = AUTH_RETRY.n < AUTH_RETRY.steps.length ? AUTH_RETRY.steps[AUTH_RETRY.n] : AUTH_RETRY.ms;
    AUTH_RETRY.n++;
    AUTH_RETRY.timer = setTimeout(function () { AUTH_RETRY.timer = null; if (!document.hidden) bootStatus(); }, ms);
  }
  document.addEventListener('visibilitychange', function () {
    var box = $('auth-offline');
    var showing = !!(box && !box.classList.contains('hidden'));
    if (!showing) return;
    if (document.hidden) authRetrySchedule(false); else bootStatus();
  });
  // The sign-in card's "Your Mac is not answering" state (boot only): the form hides until the Mac answers.
  function authOffline(on) {
    var box = $('auth-offline'), form = $('auth-form');
    if (!box || !form) return;
    box.classList.toggle('hidden', !on); form.classList.toggle('hidden', !!on);
    var title = $('auth-title'), intro = $('auth-intro');
    var offline = typeof connOffline === 'function' && connOffline();
    if (title) title.textContent = on ? (offline ? 'This device is offline' : 'COS on your Mac is not answering') : 'Connect this browser';
    if (intro) intro.classList.toggle('hidden', !!on);
    var text = $('auth-offline-text');
    if (text && on) text.textContent = offline ? 'Connect to the internet and Tailscale. This page checks again in a few seconds, then every 30 seconds.'
      : 'Your Mac may be asleep, or this device may be offline or off Tailscale. This page checks again in a few seconds, then every 30 seconds.';
    authRetrySchedule(!!on);
    if (on) { var err = $('auth-error'); if (err) { setStatus(err, '', true); err.classList.add('hidden'); } }
  }
  if (document.readyState === 'loading' && !cosBootAfter()) document.addEventListener('DOMContentLoaded', boot);
  else if (cosBootAfter()) cosBootAfter()(boot);
  else boot();
  // The scripts come from theme.js's loader (index.html #boot-scripts), which runs boot once every one of them has run
  // (window.CosBoot.after). Without it (a page from before the loader), as before.
  function cosBootAfter() { return window.CosBoot && typeof window.CosBoot.after === 'function' ? window.CosBoot.after : null; }
})();
