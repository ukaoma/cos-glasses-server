/* COS Control Web: Work, built to Control 0.5.366's Work pane (WorkWorkspaceView.swift; stages 188-221, header 1523,
   tabs 1554, filters 1585, board 1818-1910, Your move 2013-2052, card 2365-2462, detail 2725-3052, Sort 3275-3514;
   WorkHandoffView.swift WorkHandoffState 88-133; ActivityWindow.swift WorkTaskEditor 50-200; WorkTaskContext.swift).
   Data: GET /api/work-board, /api/work-board/activity/open, /api/work-board/activity?domain&workIdentity, /api/work-intake,
   /api/domains, /api/agent-sessions (live session state, soft). Writes (each through W.api, never on load):
   POST /api/work-board/stage|edit, /api/tasks/capture, PATCH /api/tasks/:id, POST /api/work-intake/:id/resolve,
   /api/work-intake/resolve-batch|undo, /api/work-board/batch, /api/work-board/handoff-requests, /api/work/search (Return only).
   Routes: #/work, #/work/<workIdentity>, #/work/<workIdentity>/edit, #/work/<workIdentity>/start. */
(function () {
  'use strict';
  var W = window.COSWeb;
  // QA review: the Refresh instruction in this device's words (app.js refreshHintWords: "Pull down to ..." where the page is pulled).
  function rw(rest, mid) { if (W.refreshHintWords) return W.refreshHintWords(rest, mid); var o = 'Refresh' + (rest ? ' ' + rest : ''); return mid ? 'r' + o.slice(1) : o; }
  // Round two: a Refresh instruction saved into state (an error kept until the next read) is stored as a marker and put
  // in this device's words when drawn (rwNow), so a fold or unfold after the error shows the new device's words.
  function rwLater(rest, mid) { return '\u0001' + (mid ? '1' : '0') + (rest || '') + '\u0001'; }
  function rwNow(text) { return String(text || '').replace(/\u0001([01])([^\u0001]*)\u0001/g, function (_m, mid, rest) { return rw(rest, mid === '1'); }); }
  var $ = W.$, esc = W.esc, api = W.api;
  var pane = $('pane-work');

  // ── Control's vocabulary ─────────────────────────────────
  var STAGES = ['mentioned', 'planned', 'draft', 'built', 'qa', 'complete'];
  var COLUMNS = ['planned', 'draft', 'built', 'qa', 'complete'];
  var STAGE_TITLE = { mentioned: 'Mentioned', planned: 'Planned', draft: 'Draft', built: 'Built', qa: 'QA', complete: 'Complete' };
  var STAGE_SUB = { mentioned: 'Captured for consideration', planned: 'Ready to work on', draft: 'First pass in progress',
    built: 'Implementation prepared', qa: 'Checks and review', complete: 'Task marked complete' };
  var SCOPES = [['all', 'All work'], ['attention', 'Needs attention'], ['progress', 'In progress'], ['completed', 'Completed']];
  var ORDERS = [['board', 'Board order'], ['recent', 'Recent activity'], ['newest', 'Newest'], ['oldest', 'Oldest']];
  var ORDER_HELP = { board: 'As you arranged each column',
    recent: 'Last stage move, session, file or edit. Edits made outside Control show up when the task file is next committed. Cards with no date go last.',
    newest: 'By the card’s date: its meeting or source, else when it first appeared. Cards with no date go last.' };
  ORDER_HELP.oldest = ORDER_HELP.newest;
  var STATE_LABEL = { running: 'Running', awaiting: 'Awaiting delivery', queued: 'Queued', waiting: 'Waiting for your input',
    replyReady: 'Reply ready for review', sent: 'Sent to session', attention: 'Needs attention', settled: 'Done' };
  var STATE_TONE = { running: 'green', awaiting: 'accent', queued: 'accent', replyReady: 'accent', sent: 'accent', waiting: 'amber', attention: 'danger', settled: 'muted' };
  var STATE_RANK = { running: 0, waiting: 1, attention: 2, replyReady: 3, sent: 4, awaiting: 5, queued: 6, settled: 7 };
  var SUMMARY_ORDER = [['running', 'running', 'running'], ['waiting', 'waiting for you', 'waiting for you'], ['attention', 'needs attention', 'need attention'],
    ['replyReady', 'reply ready', 'replies ready'], ['sent', 'sent', 'sent'], ['awaiting', 'awaiting delivery', 'awaiting delivery'], ['queued', 'queued', 'queued']];
  var PROVIDER_NAME = { claude: 'Claude', codex: 'Codex', cursor: 'Cursor', ollama: 'Local model' };
  var MODELS = [['', 'Server default'], ['opus', 'Claude Opus'], ['fable', 'Claude Fable'], ['sonnet', 'Claude Sonnet'],
    ['codex-frontier', 'Codex frontier'], ['codex-balanced', 'Codex balanced']];
  // ── The models a New session may start on (Q1 P1, P2): COS Control's own catalog rule, ported as is from
  // HelperSources/main.swift workModelCatalog (b02d1ad) over the same two reads, GET /api/health and GET /api/models.
  // A slot is available only with durable jobs on, its provider ready and one unambiguous catalog entry (Claude slots
  // are aliases and need no entry). Read once a minute at most; null when either read failed.
  var WM_SLOTS = [['sonnet', 'claude', 'Claude Sonnet'], ['opus', 'claude', 'Claude Opus'], ['fable', 'claude', 'Claude Fable'], ['haiku', 'claude', 'Claude Haiku'],
    ['codex-frontier', 'codex', 'OpenAI via Codex · Frontier'], ['codex-balanced', 'codex', 'OpenAI via Codex · Balanced'],
    ['cursor-grok', 'cursor', 'Grok via Cursor'], ['cursor-composer', 'cursor', 'Cursor Composer'], ['ollama', 'ollama', 'Ollama']];
  var WM = { models: null, at: 0, loading: null, failed: false };
  function workModelCatalog(health, catalog) {
    var f = (health && health.features) || {}, c = catalog || {};
    var durable = f.durableQueryJobs === true && f.durableQueryJobsProtocol === 1;
    var options = Array.isArray(c.options) ? c.options : [];
    return WM_SLOTS.map(function (slot) {
      var matches = options.filter(function (o) { return o && o.preference === slot[0]; });
      var concrete = matches.length === 1 && typeof matches[0].id === 'string' ? matches[0].id : null;
      var catalogValid = slot[1] === 'claude' || !!(concrete && concrete.length <= 160);
      var providerReady = f[slot[1]] === true && (slot[1] !== 'cursor' || c.cursorReady === true) && (slot[1] !== 'ollama' || c.ollamaReady === true);
      return { id: slot[0], provider: slot[1], title: slot[2], available: !!(durable && providerReady && catalogValid) };
    });
  }
  function loadWorkModels(force) {
    if (WM.loading) return WM.loading;
    if (!force && WM.at && Date.now() - WM.at < 60000) return Promise.resolve(WM.models);
    WM.loading = Promise.all([api('/api/health'), api('/api/models')]).then(function (both) {
      WM.models = workModelCatalog(both[0], both[1]); WM.failed = false;
      // The efforts each agent takes, as POST /api/query-jobs accepts them (lib/model-efforts.ts), for Sessions' Start.
      WM.efforts = both[1] && both[1].efforts && typeof both[1].efforts === 'object' ? both[1].efforts : null;
    }, function () { WM.models = null; WM.efforts = null; WM.failed = true; }).then(function () { WM.at = Date.now(); WM.loading = null; return WM.models; });
    return WM.loading;
  }
  // WorkOrchestrator.preferredModel: Claude's Opus when it is available, else the provider's first available model.
  function preferredModel(provider, models) {
    var open = (models || []).filter(function (m) { return m.provider === provider && m.available; }).map(function (m) { return m.id; });
    if (provider === 'claude') { var opus = open.indexOf('opus') >= 0 ? 'opus' : open.filter(function (id) { return /opus/i.test(id); })[0]; if (opus) return opus; }
    return open[0] || '';
  }
  // WorkHandoffStore.defaultDraft: a card with no session of its own starts on Claude (Opus), else Codex, whichever has
  // an available model first.
  function defaultNewModel(models) {
    var provider = ['claude', 'codex'].filter(function (p) { return (models || []).some(function (m) { return m.provider === p && m.available; }); })[0];
    return provider ? preferredModel(provider, models) : '';
  }
  // WorkOrchestrator.newSessionProviders: a provider with an available model whose plan usage is not used up.
  function newSessionProviders(models, usage) {
    var out = {}; (usage || []).forEach(function (u) { if (u.state === 'exhausted') out[u.provider] = 1; });
    return ['claude', 'codex'].filter(function (p) { return !out[p] && (models || []).some(function (m) { return m.provider === p && m.available; }); });
  }
  var MODEL_PROVIDER = { opus: 'claude', fable: 'claude', sonnet: 'claude', haiku: 'claude', 'codex-frontier': 'codex', 'codex-balanced': 'codex' };
  var HELPER = "'/Applications/COS Control.app/Contents/Resources/cos-control-helper'";
  // W1 (7.0.x): no COS server serves the undo or batch routes yet (audit 02 F6), so Undo, Keep and Drop are offered only
  // where the server answers for them, and nothing on the page promises a newer server.
  var UNDO_FAILED = 'Undo did not go through. To change a card, open it in Work.';
  var INTAKE_REFUSALS = {
    meeting_identity_changed: 'That meeting was renamed or merged after it was scored. Dismiss this item; the renamed meeting is checked again.',
    meeting_unavailable: 'That meeting can’t be found; it may have been renamed or removed. Dismiss this item.',
    intake_task_changed: 'That task changed or was closed since it was suggested. Dismiss this suggestion.',
    meeting_links_full: 'That task already links eight meetings. Dismiss this suggestion.',
    work_board_read_only: 'This server can’t write Work links yet.',
    card_creation_unavailable: 'This server can’t create Work cards yet. Update the server.',
    task_bridge_unavailable: 'The task bridge didn’t answer. Try again in a moment.',
    intake_text_collision: 'The same words are on closed or archived work. Reopen that task instead, or dismiss this item.',
    intake_busy: 'That item is already being saved.', get intake_not_found() { return 'That item is no longer in Intake. ' + rw() + '.'; },
    invalid_intake_action: 'Refresh Intake and try again.', invalid_intake_id: 'Refresh Intake and try again.',
    intake_store_full: 'Intake is full. Dismiss older items, then try again.',
    intake_store_closed: 'Intake is unavailable while the server restarts. Try again shortly.',
    work_intake_unavailable: 'Intake is unavailable right now. Try again shortly.' };
  var REQUEST_LINE = {
    pending: 'Waiting for COS Control on your Mac to pick this up. COS Control has to be open on the Mac. Nothing has been sent yet.',
    claimed: 'COS Control picked it up and is sending it.',
    sent: 'Sent. The session has the card’s context.',
    refused: 'COS Control did not send it.',
    unresolved: 'COS Control sent it but could not confirm it arrived. Check the session before sending again.',
    unconfirmed: 'COS Control took it and has not said whether it was sent. Check the session before sending again.',
    expired: 'COS Control on your Mac did not pick this up within 10 minutes, so nothing was sent. Open COS Control on the Mac, then send it again.' };
  // W1 (audit 02 F8): a request from this page only goes through when COS Control on the Mac picks it up, within 10 minutes
  // of when it was made (lib/work-handoff-requests.ts pendingMs). While it waits, the line says how long is left.
  function requestLine(req) {
    var line = REQUEST_LINE[req.state] || req.state;
    if (req.state !== 'pending') return line;
    var until = W.toDate(req.expiresAt), left = until ? Math.ceil((until.getTime() - Date.now()) / 60000) : 0;
    return left > 0 ? line + ' It waits ' + (left === 1 ? '1 more minute.' : left + ' more minutes.') : line;
  }
  var STOP = {};
  ('a an and are as at be by for from in into is me my of on or our so that the their this to up was we with you your').split(' ').forEach(function (w) { STOP[w] = 1; });

  // ── state ────────────────────────────────────────────────
  var STORE = 'cos.web.work';
  var saved = W.readStore(STORE);
  var S = {
    tasks: null, caps: {}, complete: false, boardError: '', loading: false, loadedAt: 0,
    domains: null, open: null, openAvailable: false, openCaps: {}, openError: '', openAt: 0,
    sessions: {}, intake: null, intakeCaps: {}, intakeError: '', intakeLoading: false,
    tab: ['review', 'board', 'history', 'focus', 'coord'].indexOf(saved.tab) >= 0 ? saved.tab : 'board',
    q: '', domain: '', scope: 'all', orders: saved.orders && typeof saved.orders === 'object' ? saved.orders : {},
    captureOpen: false, captureText: '', captureDomain: '', captureBusy: false, captureError: '',
    moreOpen: false, filtersOpen: false, mentionedOpen: false, mentionedAll: false, showAllDecisions: false, columnAll: {},
    pendingComplete: null, busy: false, mutationError: '', note: '',
    hidden: W.readStore(STORE + '.hidden'),
    activity: {}, activityError: {}, activityLoading: {}, reply: {},
    sortIndex: 0, undoBatch: null, loopAvailable: null, intakeBusy: {}, sortError: '',
    waiting: null, dropped: null, waitingDropped: false, batchBusy: false, loopError: '',
    meaning: null, meaningPending: '',
    start: {}, edit: {}
  };
  function persist() { W.writeStore(STORE, { tab: S.tab === 'sort' || S.tab === 'waiting' ? 'board' : S.tab, orders: S.orders }); }

  // ── small helpers ────────────────────────────────────────
  function str(v) { return typeof v === 'string' ? v : ''; }
  function titleOf(t) { return str(t.text) || str(t.title); }
  function identity(t) { return str(t.workIdentity) || str(t.id); }
  function workId(t) { return 'task:' + t.domain + ':' + identity(t); }
  function stageOf(t) {
    if (t.checked) return 'complete';
    var v = STAGES.indexOf(t.workStage) >= 0 ? t.workStage : 'planned';
    return v === 'complete' ? 'planned' : v;
  }
  function domainName(d) {
    var hit = (S.domains || []).filter(function (x) { return x.name === d; })[0];
    if (hit && hit.label) return hit.label;
    return W.domainLabel(d) || String(d || '').replace(/_/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); });
  }
  function providerName(p) { return PROVIDER_NAME[p] || (p ? p.charAt(0).toUpperCase() + p.slice(1) : 'Session'); }
  // Control's WorkSource.plainTitle: code marks, links, emphasis and stars out; whitespace collapsed.
  function plainTitle(line) {
    return String(line || '').replace(/`([^`]*)`/g, '$1').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/(^|[\s(])_([^_]+)_(?=[\s).,;:!?]|$)/g, '$1$2').replace(/\*+/g, '').split(/\s+/).filter(Boolean).join(' ');
  }
  // A title with Control's inline markdown: bold and code, links as their words. Escaped first.
  function inline(text) {
    return esc(String(text || '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'))
      .replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`\n]+)`/g, '<code>$1</code>').replace(/\*/g, '');
  }
  function clip(text, n) { var s = String(text || ''); return s.length <= n ? s : s.slice(0, n - 1).replace(/\s+$/, '') + '…'; }
  function shortAge(seconds) {
    var s = Math.max(0, Math.floor(seconds));
    if (s < 60) return 'now';
    if (s < 3600) return Math.floor(s / 60) + ' min';
    if (s < 86400) return Math.floor(s / 3600) + ' h';
    return Math.floor(s / 86400) + ' d';
  }
  function secondsSince(v) { var d = W.toDate(v); return d ? (Date.now() - d.getTime()) / 1000 : null; }
  function localDay(d) { var x = d || new Date(); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }
  // A UUID v4 from getRandomValues (crypto.randomUUID needs a secure context; a tailnet IP over http is not one).
  function uuid() {
    var b = new Uint8Array(16); crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    var h = Array.prototype.map.call(b, function (x) { return (x + 256).toString(16).slice(1); }).join('');
    return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
  }
  function icon(name) { return '<svg class="icon"><use href="#i-' + name + '"/></svg>'; }
  // The server's error code first (api() carries it as err.code), then its message, then a plain line.
  function errText(err, map) {
    var code = err && typeof err.code === 'string' ? err.code : '';
    if (map && code && map[code]) return map[code];
    var m = err && err.message ? err.message : 'That did not go through.';
    return (map && map[m]) || m;
  }

  // ── live sessions and handoff state (WorkHandoffState, WorkActivity) ──
  function splitSession(id) { var m = /^(claude|codex|cursor):(.+)$/.exec(String(id || '')); return m ? { provider: m[1], id: m[2] } : null; }
  function sessionRow(a) { var s = splitSession(a && a.sessionId); return s ? S.sessions[s.id.toLowerCase()] || null : null; }
  function sessionStatus(row) {
    if (!row) return '';
    var st = String(row.agent_state || row.state || '').toLowerCase();
    if (st === 'running' || st === 'working') return 'running';
    if (st === 'waiting') return 'waiting';
    if (st === 'error' || st === 'failed') return 'error';
    return 'idle';
  }
  function observing(a) { return ['sending', 'queued', 'running', 'delivered'].indexOf(a.status) >= 0; }
  function observed(a) { return observing(a) ? sessionStatus(sessionRow(a)) : ''; }
  function reportOf(a) {
    if (!a || ['failed', 'refused', 'canceled'].indexOf(a.status) >= 0) return null;
    var p = a.progress; return p && !p.unreadable && p.reported ? p.reported : null;
  }
  function sessionRunning(a) { return observed(a) === 'running'; }
  function inProgress(a) { return ['preparing', 'sending', 'queued', 'running'].indexOf(a.status) >= 0 || a.sending === true || sessionRunning(a); }
  function needsAttention(a) {
    if (a.acknowledged) return false;
    var o = observed(a);
    return ['unknown', 'failed', 'refused', 'delivered', 'completed'].indexOf(a.status) >= 0 || o === 'waiting' || o === 'error';
  }
  function handoffState(a) {
    var status = a.status, o = observed(a);
    if (a.acknowledged || status === 'reviewed' || status === 'canceled') return 'settled';
    if (o === 'waiting') return 'waiting';
    if (o === 'error') return 'attention';
    if (o === 'running' || a.sending === true || status === 'preparing' || status === 'sending'
      || (status === 'running' && (a.mode === 'newSession' || a.mode === 'fork'))) return 'running';
    if (status === 'running') return 'awaiting';
    if (status === 'queued') return 'queued';
    if (status === 'completed') return 'replyReady';
    if (status === 'delivered') return sessionRow(a) ? 'replyReady' : 'sent';
    if (needsAttention(a)) return 'attention';
    return 'settled';
  }
  // A board session card: what the session reported wins while you have not handled it.
  function cardState(a) {
    if (!a.acknowledged) { var r = reportOf(a); if (r === 'needsInput') return 'waiting'; if (r === 'blocked') return 'attention'; }
    return handoffState(a);
  }
  function activityTitle(a) {
    if (a.acknowledged) return a.status === 'failed' || a.status === 'refused' ? 'Failure acknowledged' : 'Reviewed';
    switch (a.status) {
      case 'unknown': return a.sending ? 'Handoff in progress' : 'Delivery needs checking';
      case 'failed': case 'refused': return 'Needs attention';
      case 'completed': return 'Response ready for review';
      case 'reviewed': return 'Reviewed';
      case 'canceled': return 'Canceled';
      case 'queued': return 'Queued for session';
      default:
        if (sessionRunning(a)) return 'Session running';
        if (observed(a) === 'waiting') return 'Session needs your input';
        if (observed(a) === 'error') return 'Session needs attention';
        if (a.status === 'delivered') return 'Sent to session';
        return inProgress(a) ? 'Handoff in progress' : (a.status ? a.status.charAt(0).toUpperCase() + a.status.slice(1) : '');
    }
  }
  // WorkTracking: what the session reported (done, needs input, blocked) and where it stands.
  function tracking(a) {
    var r = reportOf(a); if (!r) return null;
    var handled = !!a.acknowledged;
    var label = r === 'done' ? 'Done' : handled ? 'Handled' : r === 'needsInput' ? 'Needs your input' : 'Blocked';
    var tone = r === 'done' ? 'accent' : handled ? 'muted' : r === 'needsInput' ? 'amber' : 'danger';
    var by = a.progress && a.progress.reportedBy;
    return { phase: r, label: label, short: r === 'needsInput' && !handled ? 'Needs input' : label, tone: tone,
      asks: (r === 'needsInput' || r === 'blocked') && !handled, evidence: str(a.progress && a.progress.evidence),
      byModel: by === 'jev' || by === 'subq', provider: by === 'subq' ? 'SubQ' : 'Jev' };
  }
  function ageText(a, state) {
    var sent = secondsSince(a.createdAt);
    if (state === 'running' || state === 'awaiting' || state === 'queued' || !sessionRow(a)) return 'sent ' + shortAge(sent || 0) + ' ago';
    var row = sessionRow(a), active = secondsSince(row.last_activity_at || row.modified);
    if (active == null) return 'sent ' + shortAge(sent || 0) + ' ago';
    var age = shortAge(active);
    return age === 'now' ? 'active now' : 'active ' + age + ' ago';
  }
  function ageLabel(row) {
    var st = sessionStatus(row), word = st === 'error' ? 'error' : st || 'status unavailable';
    var s = secondsSince(row && (row.last_activity_at || row.modified));
    return s == null ? word : word + ' · ' + shortAge(s);
  }

  // ── the board's items (WorkWorkspaceProjection.items) ────
  var ITEMS = null, ITEMS_KEY = '';
  function openByWork() {
    var map = {};
    (S.open || []).forEach(function (a) { if (a && a.workId) map[a.workId] = a; });
    return map;
  }
  function items() {
    var key = S.loadedAt + '|' + S.openAt;
    if (ITEMS && ITEMS_KEY === key) return ITEMS;
    var open = openByWork();
    var list = (S.tasks || []).map(function (t, i) {
      var a = open[workId(t)] || null, tr = a ? tracking(a) : null;
      var attention = !!a && needsAttention(a) && !sessionRunning(a);
      return {
        id: identity(t), wid: workId(t), task: t, title: titleOf(t), domain: t.domain, offset: i, activity: a, tracking: tr,
        stage: stageOf(t), completed: !!t.checked,
        subtitle: t.checked ? 'Completed task' : t.agentState === 'done' ? 'Agent finished · task still open' : STAGE_TITLE[stageOf(t)],
        needsAttention: !t.checked && (t.failed === true || t.missed === true || attention || t.agentState === 'done' || t.stage === 'review' || !!(tr && tr.asks)),
        inProgress: t.agentState === 'running' || (!!a && inProgress(a))
      };
    });
    function rank(it) { return it.completed ? 3 : it.needsAttention ? 0 : it.inProgress ? 1 : 2; }
    function priority(it) {
      if (it.task.workStage === 'qa') return 0;
      if (it.task.priority === 'urgent') return 1;
      var due = W.toDate(str(it.task.dueDate) + 'T00:00:00');
      if (str(it.task.dueDate) && due && due.getTime() - Date.now() < 14 * 86400000) return 1;
      return 2;
    }
    list.sort(function (l, r) {
      var a = rank(l), b = rank(r); if (a !== b) return a - b;
      a = priority(l); b = priority(r); if (a !== b) return a - b;
      var ld = str(l.task.createdAt), rd = str(r.task.createdAt);
      if (ld !== rd && ld && rd) return ld > rd ? -1 : 1;
      return l.offset - r.offset;
    });
    ITEMS = list; ITEMS_KEY = key;
    return list;
  }
  function itemFor(arg) {
    var all = items();
    return all.filter(function (it) { return it.id === arg; })[0] || all.filter(function (it) { return it.task.id === arg; })[0] || null;
  }
  function itemByWid(wid) { return items().filter(function (it) { return it.wid === wid; })[0] || null; }

  // ── search (WorkSearch: every word in the title, else any word anywhere on the card) ──
  function fold(s) { return String(s || '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase(); }
  function tokens(s) { return fold(s).match(/[\p{L}\p{N}]+/gu) || []; }
  function queryWords(q) { var seen = {}; return tokens(q).filter(function (w) { if (w.length < 2 || STOP[w] || seen[w]) return false; seen[w] = 1; return true; }); }
  function found(w, toks) { for (var i = 0; i < toks.length; i++) if (toks[i].indexOf(w) === 0) return true; return false; }
  function fieldsOf(it) {
    if (it._fields) return it._fields;
    var t = it.task;
    it._fields = { title: tokens(plainTitle(it.title)),
      other: tokens([t.text, t.title, t.source].concat((t.meetingRefs || []).map(function (m) { return m && m.title; })).filter(Boolean).join(' \n ')) };
    return it._fields;
  }
  function match(it, words) {
    if (!words.length) return null;
    var f = fieldsOf(it);
    if (words.every(function (w) { return found(w, f.title); })) return { kind: 'title', words: words };
    var hit = words.filter(function (w) { return found(w, f.title) || found(w, f.other); });
    return hit.length ? { kind: 'words', words: hit } : null;
  }
  function inView(it, scope, domain) {
    if (domain && it.domain !== domain) return false;
    if (scope === 'attention') return it.needsAttention;
    if (scope === 'progress') return it.inProgress;
    if (scope === 'completed') return it.completed;
    return true;
  }
  // The view's cards narrowed by the query (Focus, Your move).
  function visible() {
    var words = queryWords(S.q);
    return items().filter(function (it) { return inView(it, S.scope, S.domain) && (!words.length || match(it, words)); });
  }
  function searchKey() { return S.q.trim().replace(/\s+/g, ' ').toLowerCase() + '|' + S.scope + '|' + S.domain; }
  function meaningNote(reason) {
    var notes = { jev_breaker_open: 'Meaning search is paused for an hour', jev_cap_reached: 'Meaning search has used today’s budget',
      too_many_candidates: 'Meaning search covers up to 254 cards. Pick a domain.', jev_not_configured: 'Meaning search needs a TypeSafe key in Settings',
      jev_key_rejected: 'TypeSafe did not accept the saved key. Check it in Settings.', jev_request_rejected: 'Meaning search could not take this search',
      server_too_old: 'Meaning search needs COS server 6.65', unreachable: 'Could not reach COS server. Showing word matches.',
      jev_unavailable: 'Meaning search is temporarily unavailable. Showing word matches.',
      subq_not_configured: 'Meaning search needs a SubQ key in Settings', subq_key_rejected: 'SubQ did not accept the saved key. Check it in Settings.' };
    if (!reason || reason === 'search_off') return null;
    return notes[reason] || 'Meaning search could not run. Showing word matches.';
  }
  // WorkSearch.result over the board's cards in board order, plus "N more in" other domains.
  function boardSearch(cards) {
    var words = queryWords(S.q);
    var res = { active: words.length > 0, hits: {}, band: [], titleCount: 0, wordsCount: 0, meaningCount: 0, elsewhere: [], note: null };
    if (!res.active) return res;
    cards.forEach(function (it) { var h = match(it, words); if (h) res.hits[it.id] = h; });
    var m = S.meaning && S.meaning.key === searchKey() ? S.meaning : null;
    if (m) {
      if (m.available) {
        cards.forEach(function (it) {
          var p = m.scores[it.task.id]; if (p == null) return;
          if (res.hits[it.id]) res.hits[it.id].p = p;
          else if (p >= 0.15) res.hits[it.id] = { kind: 'meaning', words: [], p: p };
        });
      } else res.note = meaningNote(m.reason);
    }
    Object.keys(res.hits).forEach(function (id) { res[res.hits[id].kind + 'Count']++; });
    var pos = {}; cards.forEach(function (it, i) { pos[it.id] = i; });
    function group(h) { return h.p != null && h.p >= 0.15 ? 0 : h.kind === 'title' ? 1 : h.kind === 'words' ? 2 : 3; }
    res.band = Object.keys(res.hits).sort(function (a, b) {
      var ha = res.hits[a], hb = res.hits[b], ga = group(ha), gb = group(hb);
      if (ga !== gb) return ga - gb;
      if (ga === 0 && ha.p !== hb.p) return (hb.p || 0) - (ha.p || 0);
      if (ga === 2 && ha.words.length !== hb.words.length) return hb.words.length - ha.words.length;
      return (pos[a] || 0) - (pos[b] || 0);
    }).slice(0, 3);
    if (S.domain) {
      var counts = {};
      items().forEach(function (it) { if (it.domain !== S.domain && inView(it, S.scope, '') && match(it, words)) counts[it.domain] = (counts[it.domain] || 0) + 1; });
      res.elsewhere = Object.keys(counts).map(function (d) { return { domain: d, count: counts[d] }; })
        .sort(function (a, b) { return a.count === b.count ? (a.domain < b.domain ? -1 : 1) : b.count - a.count; });
    }
    return res;
  }
  function kept(cards, res) { return res.active ? cards.filter(function (it) { return res.hits[it.id]; }) : cards; }
  function countLabel(k, all, active) { return active ? k + ' of ' + all : String(all); }
  function whyText(h) {
    if (h.kind === 'title') return 'Title';
    if (h.kind === 'words') return 'Words: ' + h.words.slice(0, 2).map(function (w) { return '“' + w + '”'; }).join(', ');
    return 'Similar meaning';
  }
  // The title with the start of each matched word underlined in gold.
  function underlined(title, words) {
    var plain = plainTitle(title);
    if (!words || !words.length) return inline(title);
    var out = '', last = 0, re = /[\p{L}\p{N}]+/gu, m;
    while ((m = re.exec(plain))) {
      var token = fold(m[0]), w = words.filter(function (x) { return token.indexOf(x) === 0; })[0];
      if (!w) continue;
      var len = Math.min(w.length, m[0].length);
      out += esc(plain.slice(last, m.index)) + '<span class="wk-u">' + esc(plain.slice(m.index, m.index + len)) + '</span>';
      last = m.index + len;
    }
    return out + esc(plain.slice(last));
  }

  // ── card dates (WorkCardDating) ──────────────────────────
  var MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  function dayOf(text) {
    var m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(text || '')); if (!m) return null;
    var d = new Date(+m[1], +m[2] - 1, +m[3]);
    return d.getMonth() === +m[2] - 1 && d.getDate() === +m[3] ? d : null;
  }
  function firstDay(source) {
    var label = String(source || '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1'), re = /20\d{2}-\d{2}-\d{2}/g, m;
    while ((m = re.exec(label))) { var d = dayOf(m[0]); if (d) return d; }
    return null;
  }
  function cardDates(it) {
    var t = it.task, created = null, firstSeen = false;
    var server = dayOf(t.createdOn);
    if (server) { created = server; firstSeen = t.createdFrom === 'git'; } else created = firstDay(t.source);
    var moments = [W.toDate(t.lineChangedAt)];
    var a = it.activity;
    if (a && ['refused', 'failed', 'canceled'].indexOf(a.status) < 0) moments.push(W.toDate(a.createdAt));
    moments = moments.filter(Boolean);
    var newest = moments.length ? moments.reduce(function (x, y) { return x > y ? x : y; }) : null;
    if (newest && (!created || newest >= created)) return { created: created, firstSeen: firstSeen, active: newest, activeIsDay: false };
    return { created: created, firstSeen: firstSeen, active: created, activeIsDay: !!created };
  }
  function shortDay(d) { var text = MONTHS[d.getMonth()] + ' ' + d.getDate(); return d.getFullYear() === new Date().getFullYear() ? text : text + ', ' + d.getFullYear(); }
  function dayAge(d, isDay) {
    var s = (Date.now() - d.getTime()) / 1000;
    if (!isDay && s < 86400) { if (s < 60) return 'now'; if (s < 3600) return Math.floor(s / 60) + ' min ago'; return Math.floor(s / 3600) + ' h ago'; }
    var a = new Date(d.getFullYear(), d.getMonth(), d.getDate()), n = new Date(); n = new Date(n.getFullYear(), n.getMonth(), n.getDate());
    var days = Math.round((n - a) / 86400000);
    return days <= 0 ? 'today' : days === 1 ? 'yesterday' : days + ' days ago';
  }
  function dateLine(it, order) {
    if (order === 'board') return null;
    var d = cardDates(it);
    if (order === 'recent') return d.active ? 'active ' + dayAge(d.active, d.activeIsDay) : 'No date';
    return d.created ? (d.firstSeen ? 'first seen ' : 'dated ') + shortDay(d.created) : 'No date';
  }
  function ordered(cards, order) {
    if (order === 'board') return cards;
    var keyed = cards.map(function (it, i) { var d = cardDates(it); return { it: it, i: i, at: order === 'recent' ? d.active : d.created }; });
    keyed.sort(function (l, r) {
      if (l.at && r.at && +l.at !== +r.at) return order === 'oldest' ? l.at - r.at : r.at - l.at;
      if (!l.at && r.at) return 1;
      if (l.at && !r.at) return -1;
      return l.i - r.i;
    });
    return keyed.map(function (k) { return k.it; });
  }
  function orderKey() { return (S.domain ? 'domain:' + S.domain : 'all') + '|' + S.scope; }
  function currentOrder() { var o = S.orders[orderKey()]; return ORDERS.some(function (x) { return x[0] === o; }) ? o : 'board'; }

  // ── data ─────────────────────────────────────────────────
  function soft(p) { return p.then(function (d) { return d; }, function () { return null; }); }
  function loadSessions() {
    return soft(W.sessionList ? W.sessionList(15000) : api('/api/agent-sessions?limit=80&sort=updated')).then(function (d) {
      if (!d || !Array.isArray(d.sessions)) return;
      var map = {};
      d.sessions.forEach(function (s) { if (s && s.session_id) map[String(s.session_id).toLowerCase()] = s; });
      S.sessions = map;
    });
  }
  function loadOpen() {
    return api('/api/work-board/activity/open').then(function (d) {
      S.open = (d && Array.isArray(d.items)) ? d.items : [];
      S.openAvailable = !!(d && d.available !== false);
      S.openCaps = (d && d.capabilities) || {};
      S.openError = d && d.available === false ? str(d.reason) : '';
      S.openAt = Date.now();
    }, function (err) { S.open = S.open || []; S.openAvailable = false; S.openError = err.message || 'Session activity could not be read.'; S.openAt = Date.now(); });
  }
  // `user`: a tap asked for this (Refresh, a write). It paints at once. Otherwise the result goes through backgroundPaint.
  function loadBoard(user) {
    if (S.loading) return Promise.resolve();
    S.loading = true;
    if (user || !pane.querySelector('.wk')) render();
    var board = api('/api/work-board').then(function (d) {
      S.tasks = (d && Array.isArray(d.tasks)) ? d.tasks : [];
      S.caps = (d && d.capabilities) || {};
      S.complete = !!(d && d.complete === true);
      S.boardError = '';
    }, function (err) { S.boardError = err.message || 'Work board is unavailable. ' + rwLater('before trying again') + '.'; S.complete = false; if (!S.tasks) S.tasks = []; });
    var domains = S.domains ? Promise.resolve() : soft(api('/api/domains')).then(function (d) { S.domains = (d && Array.isArray(d.domains)) ? d.domains : []; });
    // Live session state only refines the status words, so the board never waits for it.
    loadSessions().then(function () { ITEMS = null; if (!S.loading) backgroundPaint(); });
    return Promise.all([board, loadOpen(), domains]).then(function () {
      S.loading = false; S.loadedAt = Date.now(); ITEMS = null; S.activityKey = activityKey();
      if (user) render(); else backgroundPaint();
      if (!S.intake && !S.intakeLoading) loadIntake();
    });
  }
  function loadIntake(user) {
    S.intakeLoading = true;
    return api('/api/work-intake').then(function (d) {
      S.intake = (d && Array.isArray(d.items)) ? d.items : [];
      S.intakeCaps = (d && d.capabilities) || {};
      S.intakeError = '';
    }, function (err) { S.intakeError = err.status === 404 ? 'Intake is unavailable on this server.' : (err.message || 'Intake could not be read.'); if (!S.intake) S.intake = []; })
      .then(function () { S.intakeLoading = false; SPLIT = null; if (user) render(); else backgroundPaint(); });
  }
  function refreshAll() {
    S.meaning = null;
    return Promise.all([loadBoard(true), loadIntake(true)]);
  }
  // Session activity every 30 s while Work is open, as Control rechecks its sessions on a timer.
  var poll = null;
  function startPoll() {
    if (poll) return;
    poll = setInterval(function () {
      if (W.parseRoute().pane !== 'work' || document.hidden) return;
      if (S.tab === 'coord' && !W.parseRoute().args.length) coLoad(false);
      Promise.all([loadOpen(), loadSessions()]).then(function () {
        var key = activityKey();
        if (key === S.activityKey) return;   // nothing a card shows has changed
        S.activityKey = key; ITEMS = null; backgroundPaint();
      });
    }, 30000);
  }
  function stopPoll() { clearInterval(poll); poll = null; clearTimeout(PAINT.timer); PAINT.timer = null; }
  // What the 30 s check can change on screen: the open handoffs and the live state of their sessions.
  function activityKey() {
    var parts = (S.open || []).map(function (a) {
      var row = sessionRow(a);
      return [a.id, a.status, a.acknowledged, a.sending, a.updatedAt, JSON.stringify(a.progress || null), row ? sessionStatus(row) + '|' + (row.display_label || '') : ''].join('~');
    });
    return parts.join('\n') + '#' + (S.openAvailable ? 1 : 0) + (S.openError || '');
  }

  // ── painting ─────────────────────────────────────────────
  // A tap paints at once (render). Data that arrives on its own (a load finishing, the 30 s check) goes through
  // backgroundPaint: only the list is repainted, only when its HTML changed, never while a field there has the focus,
  // the capture form holds text or the More menu is open, and never within 1.5 s of a touch, scroll or wheel. A card,
  // Start work or Edit is left alone unless it is still waiting for its data.
  var PAINT = { html: '', timer: null, touched: 0 };
  function noteTouch() { PAINT.touched = Date.now(); }
  ['touchstart', 'touchmove', 'wheel', 'pointerdown', 'keydown'].forEach(function (ev) { pane.addEventListener(ev, noteTouch, { passive: true }); });
  document.addEventListener('scroll', function () { if (W.parseRoute().pane === 'work') noteTouch(); }, { passive: true, capture: true });
  function deferPaint() { clearTimeout(PAINT.timer); PAINT.timer = setTimeout(backgroundPaint, 1500); }
  function listBusy() {
    var a = document.activeElement;
    if (a && pane.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName)) return true;
    return S.moreOpen || (S.captureOpen && !!S.captureText.trim()) || S.captureBusy || (S.tab === 'coord' && (S.co.sending || (!!S.co.composer && !!S.co.draft.trim())));
  }
  function backgroundPaint() {
    var r = W.parseRoute();
    if (r.pane !== 'work') return;
    if (r.args.length) { if (S.viewWaiting) render(); return; }
    if (listBusy() || Date.now() - PAINT.touched < 1500) return deferPaint();
    var html = listHtml();
    if (html !== PAINT.html) writeList(html);
  }

  // ── header, tabs, filters ────────────────────────────────
  function domainNames() {
    var names = {};
    (S.domains || []).forEach(function (d) { if (d && d.name) names[d.name] = 1; });
    (S.tasks || []).forEach(function (t) { if (t.domain) names[t.domain] = 1; });
    return Object.keys(names).sort();
  }
  // 7.0.130: most Macs, every public install among them, have no COORD file. Notes need a log to write to, so Add a
  // note is drawn only while the server says the log is available; the words never show a reason code or a path.
  function coUsable() { return !!(S.co.view && S.co.view.available === true); }
  function coUnavailableWords(reason) {
    if (reason === 'coord_file_not_found') return 'Coordination lists what your build sessions record in a shared COORD log. This Mac does not have one yet, so there is nothing to show and notes are off.';
    if (reason === 'coord_unreadable') return 'COS can’t read the coordination log on this Mac. Notes are off until it can. Check that COS can open the folder the log is in, then refresh.';
    return 'The coordination log is not available on this Mac right now. Notes are off until it is. Refresh to check again.';
  }
  function coHeroLine() {
    var list = coList(), live = list.filter(coLive).length, held = S.co.view && (S.co.view.leases || []).some(function (l) { return l && l.held; });
    if (!S.co.view) return S.co.loading ? 'Reading COORD…' : 'The record your build sessions write.';
    if (S.co.view.available === false) return S.co.view.reason === 'coord_unreadable' ? 'The coordination log can’t be read.' : 'No coordination log on this Mac.';
    return list.length + (list.length === 1 ? ' coordination' : ' coordinations') + ' in the last ' + CO_HOURS + ' hours, ' + live + ' working now. Swift slot ' + (held ? 'held.' : 'free.');
  }
  function hero() {
    var coord = S.tab === 'coord';
    var line = coord ? coHeroLine() : S.tasks && !S.complete && !S.loading ? 'Showing available work. Task inventory is not confirmed complete.' : 'Your decisions, connected to the work.';
    if (coord) return '<header class="cx-hero" data-tint="work"><span class="cx-glyph">' + icon('work') + '</span>' +
      '<div class="cx-hero-text"><h1 class="cx-title">Work</h1><p class="cx-detail-line">' + esc(line) + '</p></div>' +
      '<div class="cx-actions">' + (coUsable() ? '<button type="button" class="cx-btn quiet wk-add" data-wk="co-note-open" aria-expanded="' + (!!S.co.composer && S.co.composer.anchor === 'feed') + '">' +
      icon('compose') + '<span>Add a note</span></button>' : '') +
      '<button type="button" class="cx-btn quiet wk-icon-btn pg-refresh" data-wk="refresh" aria-label="Refresh coordination" title="Refresh coordination"' + (S.co.loading ? ' disabled' : '') + '>' + icon('refresh') + '</button></div></header>';
    return '<header class="cx-hero" data-tint="work"><span class="cx-glyph">' + icon('work') + '</span>' +
      '<div class="cx-hero-text"><h1 class="cx-title">Work</h1><p class="cx-detail-line">' + esc(line) + '</p></div>' +
      // Anand slide 11: on the folded Duo this is "+ New task" beside the title (panes/work.css); elsewhere Add task.
      '<div class="cx-actions"><button type="button" class="cx-btn quiet wk-add" data-wk="capture-toggle" aria-expanded="' + S.captureOpen + '">' +
      '<svg class="icon wk-new-plus" aria-hidden="true"><use href="#i-plus"/></svg><span class="wk-add-word">Add task</span><span class="wk-new-word">New task</span></button>' +
      '<button type="button" class="cx-btn quiet wk-icon-btn pg-refresh" data-wk="refresh" aria-label="Refresh work" title="Refresh work"' + (S.loading ? ' disabled' : '') + '>' + icon('refresh') + '</button></div></header>';   // Anand slide 18
  }
  function sortTitle() {
    if (S.intakeError && !S.intake) return 'Intake · !';
    var split = sortSplit(), n = split.count, t = split.todayCount;
    if (t > 0) return 'Sort · ' + t + ' today' + (n > 0 ? ', ' + n + ' older' : '');
    return n > 0 ? 'Sort · ' + n + ' older' : 'Sort';
  }
  function tabs() {
    function tab(id, title, on) { return '<button type="button" data-wk="tab" data-tab="' + id + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(title) + '</button>'; }
    var moreOn = S.tab === 'focus' || S.tab === 'sort' || S.tab === 'waiting';
    var menu = S.moreOpen ? '<div class="wk-menu" role="menu">' +
      '<button type="button" role="menuitem" data-wk="tab" data-tab="focus">Focus view</button>' +
      (S.intake || S.intakeError ? '<button type="button" role="menuitem" data-wk="tab" data-tab="sort">' + esc(sortTitle()) + '</button>' : '') +
      (S.caps.workBatch === 1 && S.caps.writable === true ? '<button type="button" role="menuitem" data-wk="tab" data-tab="waiting">Waiting on</button>' : '') + '</div>' : '';
    return '<div class="cx-switch wk-tabs" role="group" aria-label="Work view">' + tab('review', 'Your move', S.tab === 'review') + tab('board', 'Board', S.tab === 'board') +
      tab('history', 'History', S.tab === 'history') + tab('coord', 'Coordination', S.tab === 'coord') +
      '<span class="wk-more"><button type="button" data-wk="more" aria-haspopup="menu" aria-expanded="' + S.moreOpen + '" aria-pressed="' + (moreOn ? 'true' : 'false') + '">' +
      esc(moreOn ? (S.tab === 'focus' ? 'Focus view' : S.tab === 'sort' ? 'Sort' : 'Waiting on') : 'More') + '<span class="wk-caret"></span></button>' + menu + '</span></div>';
  }
  function select(name, label, options, value) {
    return '<label class="wk-pick"><span>' + esc(label) + '</span><select class="field" data-wk-select="' + name + '">' +
      options.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (o[0] === value ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></label>';
  }
  // 7.0.110 8A (Miles 2026-11-29, his 11/20 call): one filter control on every Work tab at every width. A search field
  // and one Filter button with a count of the filters changed from their defaults; under them, each changed filter as
  // underlined text ("Domain: Quilt") with an x that resets that one filter. Defaults stay quiet. Filter opens the same
  // choices as before (Domain, Scope, and on the board its Order); there is no second filter model. The open state is
  // S.filtersOpen, so a repaint (a poll, a load) keeps the menu open, the focus and the scroll.
  var FILTER_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M7 12h10M10 17h4"/></svg>';
  var CLEAR_ICON = '<svg class="icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 7l10 10M17 7 7 17"/></svg>';
  function scopeName(v) { var s = SCOPES.filter(function (x) { return x[0] === v; })[0]; return s ? s[1] : SCOPES[0][1]; }
  function orderName(v) { var o = ORDERS.filter(function (x) { return x[0] === v; })[0]; return o ? o[1] : ORDERS[0][1]; }
  // Order sorts the board's columns only, so it is a filter on the Board tab and nowhere else.
  function orderApplies() { return S.tab === 'board'; }
  function changedFilters() {
    var out = [];
    if (S.domain) out.push({ key: 'domain', text: 'Domain: ' + domainName(S.domain) });
    if (S.scope !== 'all') out.push({ key: 'scope', text: 'Scope: ' + scopeName(S.scope) });
    if (orderApplies() && currentOrder() !== 'board') out.push({ key: 'order', text: 'Order: ' + orderName(currentOrder()) });
    return out;
  }
  // An x resets its one filter and nothing else. Order is remembered per domain and scope (orderKey), so on the board
  // clearing Domain or Scope carries the order that was showing to the view it lands on; otherwise the x on Domain
  // would also change, or bring up, Order.
  function resetFilter(key) {
    var order = currentOrder();
    if (key === 'domain') S.domain = '';
    else if (key === 'scope') S.scope = 'all';
    else if (key !== 'order') return false;
    if (key === 'order' || orderApplies()) {
      if (key === 'order' || order === 'board') delete S.orders[orderKey()]; else S.orders[orderKey()] = order;
      persist();
    }
    S.pendingComplete = null;
    return true;
  }
  function filterChoices() {
    var order = currentOrder();
    return '<div class="wk-filter-panel" id="wk-filter-panel" role="group" aria-label="Filters">' +
      select('domain', 'Domain', [['', 'All domains']].concat(domainNames().map(function (d) { return [d, domainName(d)]; })), S.domain) +
      select('scope', 'Scope', SCOPES, S.scope) +
      (orderApplies() ? '<div title="' + esc(ORDER_HELP[order]) + '">' + select('order', 'Order', ORDERS, order) + '</div>' : '') + '</div>';
  }
  function filters() {
    var changed = changedFilters(), n = changed.length;
    var name = n ? 'Filters, ' + n + ' changed' : 'Filters';
    return '<div class="wk-filters"><div class="wk-filter-row"><form class="cx-search" data-wk-form="search" role="search">' +
      '<input class="field" type="search" id="wk-q" placeholder="Search work" value="' + esc(S.q) + '" autocomplete="off" enterkeyhint="search" aria-label="Search work">' +
      (S.q ? '<button type="button" class="cx-clear" data-wk="clear">Clear</button>' : '') + '</form>' +
      '<button type="button" class="icon-btn wk-filter-btn" id="wk-filter-btn" data-wk="filters" aria-expanded="' + (S.filtersOpen ? 'true' : 'false') + '"' +
      (S.filtersOpen ? ' aria-controls="wk-filter-panel"' : '') + ' aria-label="' + esc(name) + '" title="' + esc(name) + '">' + FILTER_ICON +
      (n ? '<span class="wk-filter-n" aria-hidden="true">' + n + '</span>' : '') + '</button></div>' +
      (n ? '<ul class="wk-chips" aria-label="Changed filters">' + changed.map(function (c) {
        return '<li class="wk-chip"><span class="wk-chip-text">' + esc(c.text) + '</span><button type="button" class="wk-chip-x" data-wk="filter-reset" data-filter="' + c.key + '"' +
          ' aria-label="' + esc('Clear ' + c.text) + '" title="' + esc('Clear ' + c.text) + '">' + CLEAR_ICON + '</button></li>';
      }).join('') + '</ul>' : '') +
      (S.filtersOpen ? filterChoices() : '') + '</div>';
  }
  function captureForm() {
    if (!S.captureOpen) return '';
    var names = domainNames();
    var ok = S.captureText.trim() && names.indexOf(S.captureDomain) >= 0 && !S.captureBusy;
    return '<form class="wk-capture cmp-shell" data-wk-form="capture">' +
      '<input class="field cmp-field" id="wk-capture-text" type="text" placeholder="What needs to be done?" value="' + esc(S.captureText) + '" autocomplete="off" enterkeyhint="done"' + (S.captureBusy ? ' disabled' : '') + '>' +
      '<div class="wk-capture-row cmp-row">' + (S.caps.workBatch === 1 ? '<button type="button" class="wk-text-btn cmp-wide" data-wk="tab" data-tab="waiting">Waiting on / Dropped</button>' : '') +
      '<select class="field cmp-pick" id="wk-capture-domain" aria-label="Domain"' + (S.captureBusy ? ' disabled' : '') + '><option value=""' + (S.captureDomain ? '' : ' selected') + ' disabled>Choose domain</option>' +
      names.map(function (d) { return '<option value="' + esc(d) + '"' + (d === S.captureDomain ? ' selected' : '') + '>' + esc(domainName(d)) + '</option>'; }).join('') + '</select>' +
      '<button type="submit" class="cx-btn primary cmp-go cmp-plus"' + (ok ? '' : ' disabled') + '>' + (S.captureBusy ? 'Adding…' : 'Capture') + '</button></div>' +
      (S.captureError ? '<p class="wk-error cmp-wide">' + esc(S.captureError) + '</p>' : '') + '</form>';
  }
  function notices() {
    var out = '';
    if (S.note) out += '<div class="cx-notice wk-note"><span>' + esc(S.note) + '</span><button type="button" class="wk-text-btn" data-wk="dismiss-note">Dismiss</button></div>';
    if (S.mutationError) out += '<div class="cx-notice warn wk-note"><span>' + esc(S.mutationError) + '</span><button type="button" class="wk-text-btn" data-wk="dismiss-error">Dismiss</button></div>';
    return out;
  }

  // ── Your move and History (decisionQueue) ────────────────
  function signature(a) {
    var p = a.progress && !a.progress.unreadable ? a.progress : {};
    return JSON.stringify([a.status || '', p.reported || '', p.evidence || '', p.reportedBy || '', a.status === 'failed' || a.status === 'refused' ? a.error || '' : '']);
  }
  function isHidden(a) { return S.hidden[a.id] === signature(a); }
  function decisionCards(history) {
    var allowed = {};
    visible().forEach(function (it) { allowed[it.wid] = it; });
    var cards = [];
    (S.open || []).forEach(function (a) {
      var it = allowed[a.workId]; if (!it) return;
      if (!(inProgress(a) || needsAttention(a) || reportOf(a))) return;
      if (it.completed && !inProgress(a)) return;
      if (isHidden(a) !== history) return;
      cards.push({ it: it, a: a, state: cardState(a) });
    });
    return cards.sort(function (l, r) {
      var a = STATE_RANK[l.state], b = STATE_RANK[r.state];
      if (a !== b) return a - b;
      return (W.toDate(r.a.createdAt) || 0) - (W.toDate(l.a.createdAt) || 0);
    });
  }
  function summary(cards) {
    var parts = SUMMARY_ORDER.map(function (o) { var n = cards.filter(function (c) { return c.state === o[0]; }).length; return n ? n + ' ' + (n === 1 ? o[1] : o[2]) : ''; }).filter(Boolean);
    return parts.length ? parts.join(' · ') : 'None right now';
  }
  function decisionQueue(history) {
    var cards = decisionCards(history), shown = S.showAllDecisions ? cards : cards.slice(0, 5);
    var body = shown.map(function (c) {
      var a = c.a, tr = tracking(a), result = (tr && tr.evidence) || str(a.error);
      var action = c.state === 'attention' || a.status === 'unknown' ? 'Check delivery' : c.state === 'waiting' ? 'Answer question'
        : (c.state === 'replyReady' || c.state === 'sent') ? 'Review result' : 'Open session';
      var sess = splitSession(a.sessionId);
      return '<article class="wk-decision">' +
        '<div class="wk-decision-main"><p class="wk-state" data-tone="' + STATE_TONE[c.state] + '">' + esc(STATE_LABEL[c.state] + ' · ' + providerName(a.provider) + ' · ' + ageText(a, c.state)) + '</p>' +
        '<button type="button" class="wk-link wk-decision-title" data-wk="open" data-id="' + esc(c.it.id) + '">' + inline(c.it.title) + '</button>' +
        '<p class="wk-muted">' + esc(str((sessionRow(a) || {}).display_label) || str(a.sessionTitle)) + '</p>' +
        (result ? '<p class="wk-muted wk-clamp2">' + esc(result.replace(/\s+/g, ' ').slice(0, 200)) + '</p>' : '') + '</div>' +
        '<div class="wk-decision-actions">' +
        (action === 'Open session' && sess ? '<button type="button" class="cx-btn quiet" data-wk="session" data-provider="' + esc(sess.provider) + '" data-sid="' + esc(sess.id) + '">Open session</button>'
          : '<button type="button" class="cx-btn quiet" data-wk="open" data-id="' + esc(c.it.id) + '">' + esc(action) + '</button>') +
        '<button type="button" class="wk-text-btn" data-wk="' + (history ? 'restore' : 'hide') + '" data-rid="' + esc(a.id) + '">' + (history ? 'Restore' : 'Hide notice') + '</button></div></article>';
    }).join('');
    var empty = !cards.length ? '<p class="wk-muted wk-pad">' + esc(S.open == null ? 'Checking session activity…' : !S.openAvailable && S.openError ? S.openError
      : history ? 'No hidden notices in this view.' : 'Nothing needs review in this view.') + '</p>' : '';
    return '<section class="wk-queue"><div class="wk-queue-head"><h2 class="wk-h2">' + (history ? 'Hidden notices' : 'Your move') + '</h2>' +
      '<span class="wk-muted">' + esc(summary(cards)) + '</span>' +
      (cards.length > 5 ? '<button type="button" class="wk-text-btn wk-push" data-wk="show-all-decisions">' + (S.showAllDecisions ? 'Show fewer' : 'Show all ' + cards.length) + '</button>' : '') + '</div>' +
      body + empty + '<p class="wk-fine">Hiding a notice leaves its delivery warning and task stage unchanged. A new result brings it back. Hidden notices are kept in this browser.</p></section>';
  }

  // ── board ────────────────────────────────────────────────
  function canChangeStage(t) { return !S.busy && S.caps.version === 1 && S.caps.writable === true && !!str(t.workRevision) && !t.workMetadataError; }
  function stageMenu(it, extraClass) {
    var t = it.task, cur = stageOf(t), disabled = !canChangeStage(t);
    return '<select class="wk-stage' + (extraClass ? ' ' + extraClass : '') + '" data-wk-stage="' + esc(it.id) + '" aria-label="Change task stage" title="Change task stage"' + (disabled ? ' disabled' : '') + '>' +
      STAGES.map(function (s) {
        var label = s === cur ? STAGE_TITLE[s] : s === 'complete' ? 'Mark complete' : 'Move to ' + STAGE_TITLE[s];
        return '<option value="' + s + '"' + (s === cur ? ' selected disabled' : '') + '>' + esc(label) + '</option>';
      }).join('') + '</select>';
  }
  function statusLine(it) {
    var a = it.activity, tr = it.tracking;
    if (tr) {
      return '<p class="wk-status" data-tone="' + tr.tone + '"><span class="wk-dot' + (tr.phase === 'done' || tr.asks ? '' : ' hollow') + '"></span>' + esc(tr.label + ' · ' + str(a.sessionTitle)) + '</p>' +
        (tr.asks && tr.evidence ? '<p class="wk-quote">“' + esc(tr.evidence) + '”</p>' : '');
    }
    if (a) {
      var st = handoffState(a);
      if (st !== 'settled') return '<p class="wk-status" data-tone="' + STATE_TONE[st] + '"><span class="wk-dot' + (st === 'running' ? ' live' : '') + '"></span>' + esc(STATE_LABEL[st] + ' · ' + str(a.sessionTitle)) + '</p>';
    }
    if (it.inProgress) return '<p class="wk-status" data-tone="accent">' + icon('sessions') + 'Session running</p>';
    if (it.needsAttention) return '<p class="wk-status" data-tone="accent"><span class="wk-dot hollow"></span>Needs attention</p>';
    return '';
  }
  function meetingLink(m) {
    return '<button type="button" class="wk-meeting" data-wk="meeting" data-domain="' + esc(m.domain) + '" data-month="' + esc(m.month) + '" data-file="' + esc(m.filename) + '">' +
      icon('meetings') + '<span>' + esc(m.title || 'Saved meeting') + '</span></button>';
  }
  function boardCard(it, hit, order) {
    var t = it.task, tr = it.tracking, asking = !!(tr && tr.asks), running = !!it.activity && handoffState(it.activity) === 'running';
    var tone = asking ? 'asking' : running ? 'running' : hit ? 'matched' : '';
    var refs = (t.meetingRefs || []).filter(function (m) { return m && m.filename; });
    var line = dateLine(it, order);
    var confirm = S.pendingComplete === it.wid;
    return '<article class="wk-card"' + (tone ? ' data-tone="' + tone + '"' : '') + '>' +
      '<button type="button" class="wk-card-tap" data-wk="open" data-id="' + esc(it.id) + '" title="' + esc(plainTitle(it.title)) + '">' +
      '<span class="wk-card-title">' + underlined(it.title, hit && hit.words) + '</span>' + statusLine(it) +
      (!refs.length ? '<span class="wk-card-source">' + esc(str(t.source) || 'No meeting linked') + '</span>' : '') + '</button>' +
      refs.slice(0, 2).map(meetingLink).join('') +
      (line ? '<p class="wk-date">' + esc(line) + '</p>' : '') +
      (confirm ? completeConfirm(it) : '<div class="wk-card-foot">' + stageMenu(it) +
        (!it.completed ? '<button type="button" class="wk-text-btn" data-wk="start" data-id="' + esc(it.id) + '">Start work</button>' : '') + '</div>') +
      '</article>';
  }
  function completeConfirm(it) {
    return '<div class="wk-confirm"><p>' + esc('Mark “' + clip(plainTitle(it.title), 80) + '” complete?') + '</p>' +
      '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="complete-yes" data-id="' + esc(it.id) + '"' + (canChangeStage(it.task) ? '' : ' disabled') + '>Mark complete</button>' +
      '<button type="button" class="wk-text-btn" data-wk="complete-no">Cancel</button></div></div>';
  }
  function columnHtml(stage, cards, all, res, order, phone) {
    var limit = S.columnAll[stage] ? cards.length : phone ? 8 : 40;
    var empty = !cards.length ? '<p class="wk-muted wk-pad">' + esc(!res.active ? 'No tasks here' : S.meaningPending === searchKey() ? 'Searching…'
      : (stage === 'complete' && S.scope === 'all' && !S.domain) ? 'No word matches here' : 'No matches here') + '</p>' : '';
    return '<section class="wk-col" data-stage="' + stage + '"><header class="wk-col-head"><div class="wk-row"><h3>' + esc(STAGE_TITLE[stage]) + '</h3>' +
      '<span class="wk-count">' + esc(countLabel(cards.length, all.length, res.active)) + '</span></div><p>' + esc(STAGE_SUB[stage]) + '</p></header>' +
      '<div class="wk-col-body" data-keep="col-' + stage + '">' + empty + cards.slice(0, limit).map(function (it) { return boardCard(it, res.hits[it.id], order); }).join('') +
      (cards.length > limit ? '<button type="button" class="wk-more-row" data-wk="column-all" data-stage="' + stage + '">Show all ' + cards.length + '</button>' : '') + '</div></section>';
  }
  function board() {
    var cards = items().filter(function (it) { return inView(it, S.scope, S.domain); });
    var res = boardSearch(cards), order = currentOrder(), phone = W.isPhone();
    var shown = kept(cards, res).length;
    var boardName = S.domain ? domainName(S.domain) : SCOPES.filter(function (s) { return s[0] === S.scope; })[0][1];
    // Anand slide 11: on the folded Duo the board's "All work" heading and its how-to line give way (the Board tab says
    // it); a domain or another scope keeps its heading there (panes/work.css .wk-board-all).
    var head = '<div class="wk-board-head' + (!S.domain && S.scope === 'all' ? ' wk-board-all' : '') + '"><div><h2 class="wk-h2">' + esc(boardName) + '</h2>' +
      '<p class="wk-muted">' + esc(countLabel(shown, cards.length, res.active) + ' tasks · Change a card’s stage from its menu, or use Start work to put a session on it') + '</p></div></div>';
    var search = '';
    if (res.active) {
      var n = Object.keys(res.hits).length;
      var kinds = [[res.titleCount, 'by title'], [res.wordsCount, 'by words'], [res.meaningCount, 'by meaning']].filter(function (k) { return k[0] > 0; }).map(function (k) { return k[0] + ' ' + k[1]; }).join(' · ');
      var more = res.elsewhere.length ? (res.elsewhere.length === 1 ? res.elsewhere[0].count + ' more in ' + domainName(res.elsewhere[0].domain)
        : res.elsewhere.reduce(function (s, e) { return s + e.count; }, 0) + ' more in other domains') : '';
      search = '<div class="wk-results"><div class="wk-row wk-wrap"><strong>' + esc(n ? (n === 1 ? '1 match' : n + ' matches') : S.meaningPending === searchKey() ? 'Searching by meaning…' : 'No matches on this board') + '</strong>' +
        (n ? '<span class="wk-muted">' + esc(kinds) + '</span>' : '') + (more ? '<button type="button" class="wk-text-btn wk-push" data-wk="search-all">' + esc(more) + '</button>' : '') + '</div>' +
        (res.band.length ? '<div class="wk-band">' + res.band.map(function (id) {
          var it = cards.filter(function (c) { return c.id === id; })[0], h = res.hits[id]; if (!it) return '';
          return '<button type="button" class="wk-band-row" data-wk="open" data-id="' + esc(id) + '"><span class="wk-band-stage">' + esc(STAGE_TITLE[it.stage]) + '</span>' +
            '<span class="wk-band-title">' + underlined(it.title, h.words) + '</span><span class="wk-band-why' + (h.kind === 'meaning' ? ' meaning' : '') + '">' + esc(whyText(h)) + '</span></button>';
        }).join('') + '</div>' : '') +
        (res.note ? '<p class="wk-muted">' + esc(res.note) + '</p>' : '') +
        (!S.meaning || S.meaning.key !== searchKey() ? '<p class="wk-fine">Press Return to also search by meaning.</p>' : '') + '</div>';
    }
    var notes = '';
    if (S.tasks && !(S.caps.version === 1 && S.caps.writable === true)) notes += '<p class="wk-muted wk-pad-x">Board is read-only. Stage changes and meeting links need the connected Work service.</p>';
    if (S.boardError) notes += '<div class="cx-notice warn">' + esc(rwNow(S.boardError)) + '</div>';
    var mentionedAll = items().filter(function (it) { return inView(it, S.scope, S.domain) && it.stage === 'mentioned'; });
    var mentioned = kept(mentionedAll, res);
    var mlimit = S.mentionedAll ? mentioned.length : 30;
    var mentionedHtml = '<div class="wk-mentioned"><button type="button" class="wk-menu-label" data-wk="mentioned" aria-expanded="' + S.mentionedOpen + '">Mentioned · ' + mentioned.length + '<span class="wk-caret"></span></button>' +
      (S.mentionedOpen ? '<div class="cx-list wk-mentioned-list" data-keep="mentioned">' + (mentioned.length ? mentioned.slice(0, mlimit).map(function (it) {
        return '<button type="button" class="wk-mrow" data-wk="open" data-id="' + esc(it.id) + '"><span>' + inline(it.title) + '</span><span class="chev"></span></button>';
      }).join('') + (mentioned.length > mlimit ? '<button type="button" class="wk-more-row" data-wk="mentioned-all">Show all ' + mentioned.length + '</button>' : '')
        : '<p class="wk-muted wk-pad">Nothing mentioned in this view.</p>') + '</div>' : '') + '</div>';
    var columns = COLUMNS.map(function (stage) {
      var all = cards.filter(function (it) { return it.stage === stage; });
      return columnHtml(stage, ordered(kept(all, res), order), all, res, order, phone);
    }).join('');
    return '<section class="wk-board">' + head + search + notes +
      '<button type="button" class="wk-text-btn wk-pad-x" data-wk="tab" data-tab="review">Open decisions and results</button>' + mentionedHtml +
      '<div class="wk-columns" data-keep="columns">' + columns + '</div>' +
      '<p class="wk-fine">Stages reflect your decisions. Moving a card does not run an agent or publish changes. Start work asks before anything is sent.</p></section>';
  }

  // ── Focus view ───────────────────────────────────────────
  function focusView() {
    var all = items(), progress = all.filter(function (it) { return it.inProgress; }).length, attention = all.filter(function (it) { return it.needsAttention; }).length;
    var checked = S.openAt ? 'Sessions checked ' + (shortAge((Date.now() - S.openAt) / 1000) === 'now' ? 'just now' : shortAge((Date.now() - S.openAt) / 1000) + ' ago') : 'Session activity appears after a handoff';
    if (S.openError) checked = S.openError;
    var list = visible();
    function count(text, n, scope) { return '<button type="button" class="wk-count-link" data-wk="scope-link" data-scope="' + scope + '"' + (n ? '' : ' disabled') + '>' + esc(text) + (n ? '<span class="chev"></span>' : '') + '</button>'; }
    return '<section class="wk-focus"><div class="wk-row wk-wrap wk-focus-counts">' + count(progress + ' in progress', progress, 'progress') +
      count(attention + ' ' + (attention === 1 ? 'needs attention' : 'need attention'), attention, 'attention') + '<span class="wk-muted wk-push">' + esc(checked) + '</span></div>' +
      '<p class="wk-muted wk-pad-x">' + list.length + ' shown</p><div class="cx-list">' +
      (list.length ? list.slice(0, S.columnAll.focus ? list.length : 80).map(function (it) {
        var a = it.activity, st = a ? handoffState(a) : null;
        return '<button type="button" class="wk-frow" data-wk="open" data-id="' + esc(it.id) + '"><span class="wk-frow-title">' + inline(it.title) + '</span>' +
          '<span class="wk-muted">' + esc(domainName(it.domain) + ' · ' + it.subtitle) + '</span>' +
          (a ? '<span class="wk-status" data-tone="' + STATE_TONE[st] + '"><span class="wk-dot' + (st === 'running' ? ' live' : '') + '"></span>' + esc(st === 'settled' ? activityTitle(a) : STATE_LABEL[st]) + '</span>' +
            '<span class="wk-muted wk-clamp2">' + esc(str(a.sessionTitle)) + '</span>'
            : it.inProgress ? '<span class="wk-status" data-tone="accent">In progress</span>' : it.needsAttention ? '<span class="wk-status" data-tone="accent"><span class="wk-dot"></span>Needs attention</span>' : '') +
          '</button>';
      }).join('') + (list.length > 80 && !S.columnAll.focus ? '<button type="button" class="wk-more-row" data-wk="column-all" data-stage="focus">Show all ' + list.length + '</button>' : '')
        : '<p class="wk-muted wk-pad">' + (S.loading ? 'Loading work…' : 'No work matches this view.') + '</p>') + '</div></section>';
  }

  // ── Sort (WorkIntakeView with the Today home on: meetings before today; today's stay on Today) ──
  var SPLIT = null, SPLIT_KEY = '';
  function sortSplit() {
    var today = localDay(), key = today + '|' + S.loadedAt + '|' + (S.intake ? S.intake.length : -1) + '|' + Object.keys(S.intakeBusy).length + '|' + S.domain;
    if (SPLIT && SPLIT_KEY === key) return SPLIT;
    var open = (S.intake || []).filter(function (it) {
      return it && /^wi_[a-f0-9]{32}$/.test(it.id) && ['suggested', 'review', 'ask'].indexOf(it.status) >= 0 && it.meeting && !it._done
        && (it.kind === 'link' ? it.task && it.task.text : it.text);
    });
    // TodayHome.intakeSplit: an item is today's when its meeting file is dated today; a mentioned card when its first
    // linked meeting is. Everything else is older.
    function isToday(it) { return String(it.meeting.filename || '').slice(0, 10) === today; }
    function cardToday(t) { var ref = (t.meetingRefs || [])[0]; return !!ref && String(ref.filename || '').slice(0, 10) === today; }
    var mentioned = (S.tasks || []).filter(function (t) { return t.workStage === 'mentioned' && !t.checked; });
    var older = open.filter(function (it) { return !isToday(it); }), cards = mentioned.filter(function (t) { return !cardToday(t); });
    var todayItems = open.filter(isToday).sort(function (a, b) { var x = a.meeting.filename + '|' + a.id, y = b.meeting.filename + '|' + b.id; return x < y ? -1 : x > y ? 1 : 0; });
    var todayCards = mentioned.filter(cardToday);
    SPLIT = { items: older, cards: cards, count: older.length + cards.length, todayItems: todayItems, todayCards: todayCards, todayCount: todayItems.length + todayCards.length };
    SPLIT_KEY = key;
    return SPLIT;
  }
  function sortGroups() {
    var split = sortSplit(), groups = {};
    split.items.filter(function (it) { return !S.domain || it.meeting.domain === S.domain; }).forEach(function (it) {
      var k = it.meeting.recordId;
      var g = groups[k] || (groups[k] = { id: k, title: it.meeting.title || 'Saved meeting', date: String(it.meeting.filename || '').slice(0, 10), items: [], cards: [] });
      g.items.push(it);
    });
    split.cards.filter(function (t) { return !S.domain || t.domain === S.domain; }).forEach(function (t) {
      var ref = (t.meetingRefs || [])[0], k = ref ? ref.recordId : 'self-captured';
      var g = groups[k] || (groups[k] = { id: k, title: ref ? ref.title || 'Saved meeting' : 'Your captures', date: ref ? String(ref.filename || '').slice(0, 10) : str(t.createdAt), items: [], cards: [] });
      g.cards.push(t);
    });
    var list = Object.keys(groups).map(function (k) { return groups[k]; }).sort(function (a, b) {
      if ((a.id === 'self-captured') !== (b.id === 'self-captured')) return a.id === 'self-captured' ? -1 : 1;
      return a.date === b.date ? (a.id < b.id ? -1 : 1) : (a.date > b.date ? -1 : 1);
    });
    // Today's meetings lead, as one group (the web Today home links here instead of listing them itself).
    var ti = split.todayItems.filter(function (it) { return !S.domain || it.meeting.domain === S.domain; });
    var tc = split.todayCards.filter(function (t) { return !S.domain || t.domain === S.domain; });
    if (ti.length || tc.length) list.unshift({ id: 'today', title: 'From today\u2019s meetings', note: 'Joins the older groups at midnight', date: localDay(), items: ti, cards: tc });
    return list;
  }
  function meetingDate(m) { var p = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(m.filename || '')); return p ? (+p[2]) + '/' + (+p[3]) : ''; }
  var REASON = { outside_window: 'older meeting', unclear_task: 'may not be a task', owner_uncertain: 'owner unclear' };
  function intakeRow(it) {
    var busy = !!S.intakeBusy[it.id], link = it.kind === 'link' && it.status === 'suggested', ask = it.kind === 'ask' && it.status === 'ask';
    var text = link ? it.task.text : it.text;
    var detail = link ? (typeof it.confidence === 'number' && isFinite(it.confidence) ? Math.round(it.confidence * 100) + '%' : '') : ask ? str(it.owner) : (REASON[it.reason] || (it.ownerIsMiles ? 'probably yours' : str(it.owner)));
    var accept = link ? 'Link' : ask ? 'Make it mine' : 'Keep as card', dismiss = link || ask ? 'Dismiss' : 'Drop';
    var enabled = link ? S.intakeCaps.linkWrites === true : S.intakeCaps.cardCreation === true;
    var evidence = '';
    if (!link && !ask && it.askEvidence && typeof it.askEvidence === 'object') {
      var e = it.askEvidence, lines = [];
      if (e.question) lines.push('You asked: ' + e.question);
      if (e.answer) lines.push('Original answer: ' + e.answer + (e.answerTruncated ? '\nRetained answer excerpt; open the meeting for the full answer.' : ''));
      (Array.isArray(e.sources) ? e.sources : []).forEach(function (s) { if (s) lines.push('[' + str(s.id) + '] ' + str(s.title) + '\n' + str(s.text) + (s.truncated ? '\nRetained source excerpt.' : '')); });
      evidence = '<details class="wk-evidence"><summary>Original answer and sources</summary><p>' + esc(lines.join('\n\n')) + '</p></details>';
    }
    var pull = ask && it.pull && it.pull.title ? '<p class="wk-status" data-tone="accent">' + esc('Your session may already cover this' + (typeof it.pull.p === 'number' ? ' (' + Math.round(it.pull.p * 100) + '%)' : '') + ': ' + it.pull.title) + '</p>' : '';
    return '<div class="wk-intake-row"><p class="wk-intake-text' + (link ? ' wk-clamp3' : '') + '">' + inline(text) + '</p>' + pull + evidence +
      '<div class="wk-intake-foot"><span class="wk-intake-meta"><button type="button" class="wk-meeting" data-wk="meeting" data-domain="' + esc(it.meeting.domain) + '" data-month="' + esc(it.meeting.month) + '" data-file="' + esc(it.meeting.filename) + '">' +
      icon('meetings') + '<span>' + esc((it.meeting.title || 'Saved meeting') + (meetingDate(it.meeting) ? ' · ' + meetingDate(it.meeting) : '')) + '</span></button>' +
      (detail ? '<span class="wk-muted">· ' + esc(detail) + '</span>' : '') + '</span>' +
      '<span class="wk-row">' + (busy ? '<span class="wk-muted">Saving…</span>' : '') +
      '<button type="button" class="cx-btn quiet" data-wk="resolve" data-action-kind="accept" data-iid="' + esc(it.id) + '"' + (busy || !enabled ? ' disabled' : '') +
      (enabled ? '' : ' title="' + esc(link ? 'This server can’t write Work links.' : 'This server can’t create Work cards yet.') + '"') + '>' + esc(accept) + '</button>' +
      '<button type="button" class="wk-text-btn" data-wk="resolve" data-action-kind="dismiss" data-iid="' + esc(it.id) + '"' + (busy ? ' disabled' : '') + '>' + esc(dismiss) + '</button></span></div></div>';
  }
  function sortView() {
    var groups = sortGroups(), n = groups.length;
    // Stay on the group the reader was on when a background load adds or removes one above it (today's group leads).
    if (S.sortGroupId && (!groups[S.sortIndex] || groups[S.sortIndex].id !== S.sortGroupId)) {
      for (var gi = 0; gi < n; gi++) if (groups[gi].id === S.sortGroupId) { S.sortIndex = gi; break; }
    }
    if (S.sortIndex > n - 1) S.sortIndex = Math.max(0, n - 1);
    var g = n ? groups[S.sortIndex] : null, batch = S.caps.workBatch === 1 && S.caps.writable === true;
    S.sortGroupId = g ? g.id : '';
    var undo = S.undoBatch && S.loopAvailable === true ? '<button type="button" class="wk-text-btn" data-wk="undo">Undo last decision</button>' : '';
    var body;
    if (S.intakeError && !(S.intake && S.intake.length)) body = '<p class="wk-muted">' + esc(S.intakeError) + '</p>';
    else if (!S.intake) body = '<p class="wk-muted">Loading Intake…</p>';
    else if (!g) body = '<p class="wk-muted">Nothing to sort</p>';
    else {
      body = '<div class="wk-row wk-sort-group"><h3>' + esc(g.title) + '</h3><span class="wk-muted wk-push">' + (S.sortIndex + 1) + ' of ' + n + '</span></div>' +
        (g.note ? '<p class="wk-muted wk-sort-note">' + esc(g.note) + '</p>' : '') +
        '<p class="wk-fine wk-keys">j / k: next / previous meeting · s: decide later · e: keep first item</p>' +
        g.cards.map(function (t) {
          var meta = [str(t.createdAt), str(t.owner), str(t.dueDate) ? 'Due ' + t.dueDate : ''].filter(Boolean).join(' · ');
          return '<div class="wk-sort-card"><p class="wk-intake-text">' + inline(titleOf(t)) + '</p>' + (meta ? '<p class="wk-muted">' + esc(meta) + '</p>' : '') +
            '<div class="wk-row">' + (batch ? '<button type="button" class="cx-btn quiet" data-wk="card-keep" data-id="' + esc(identity(t)) + '"' + (S.batchBusy ? ' disabled' : '') + '>Keep</button>' +
            '<button type="button" class="cx-btn quiet" data-wk="card-drop" data-id="' + esc(identity(t)) + '"' + (S.batchBusy ? ' disabled' : '') + '>Drop</button>' : '') +
            '<button type="button" class="wk-text-btn" data-wk="open" data-id="' + esc(identity(t)) + '">Open card</button></div></div>';
        }).join('') +
        (g.items.length ? '<div class="wk-items"><div class="wk-row"><h4>Items to decide</h4><span class="wk-muted">' + g.items.length + '</span></div>' +
          '<p class="wk-muted">Keep what you own. Other people’s asks can become cards when you take them on.</p>' +
          '<div class="wk-items-list">' + g.items.map(intakeRow).join('') + '</div></div>' : '') +
        '<div class="wk-row wk-sort-nav"><button type="button" class="wk-text-btn" data-wk="sort-prev"' + (S.sortIndex === 0 ? ' disabled' : '') + '>Previous</button>' +
        '<button type="button" class="wk-text-btn" data-wk="sort-later">Decide later</button>' +
        (g.items.length ? '<button type="button" class="wk-text-btn wk-push" data-wk="dismiss-rest"' + (Object.keys(S.intakeBusy).length ? ' disabled' : '') + '>Dismiss remaining items</button>' : '') + '</div>';
    }
    return '<section class="wk-sort"><div class="wk-row wk-wrap wk-sort-head"><h2 class="wk-h2">Sort</h2>' +
      '<span class="wk-muted">Follow-ups from your meetings, today’s first.</span>' +
      '<button type="button" class="cx-btn quiet wk-icon-btn wk-push" data-wk="intake-refresh" aria-label="Refresh Intake" title="Refresh Intake">' + icon('refresh') + '</button></div>' +
      (undo ? '<div class="wk-row wk-undo">' + undo + '</div>' : '') +
      (S.sortError ? '<p class="wk-error">' + esc(S.sortError) + '</p>' : '') + '<div class="wk-sort-body">' + body + '</div></section>';
  }

  // ── Waiting on (shown only on a server with Work batch changes, as in Control) ──
  function waitingView() {
    var list = S.waitingDropped ? S.dropped : S.waiting;
    var rows = (list || []).slice().sort(function (a, b) {
      var x = (str(a.owner).toLowerCase() + '|' + str(a.checkIn)), y = (str(b.owner).toLowerCase() + '|' + str(b.checkIn)); return x < y ? -1 : x > y ? 1 : 0;
    }).map(function (t) {
      if (S.waitingDropped) return '<div class="wk-sort-card wk-row"><span class="wk-grow">' + inline(titleOf(t)) + '</span><button type="button" class="cx-btn quiet" data-wk="batch" data-op="restore" data-domain="' + esc(t.domain) + '" data-id="' + esc(t.id) + '"' + (S.batchBusy ? ' disabled' : '') + '>Restore</button></div>';
      return '<div class="wk-sort-card"><strong>' + esc(str(t.owner) || 'Owner unknown') + '</strong><p>' + inline(titleOf(t)) + '</p>' +
        '<p class="wk-muted">' + esc(t.needsCheckIn ? 'Still waiting?' : str(t.checkIn) ? 'Check in ' + t.checkIn : 'Choose a check-in date') + '</p>' +
        '<div class="wk-row wk-wrap"><button type="button" class="cx-btn quiet" data-wk="batch" data-op="done" data-domain="' + esc(t.domain) + '" data-id="' + esc(t.id) + '">Done</button>' +
        '<label class="wk-pick"><span>Next check-in</span><input class="field" type="date" data-wk-checkin="' + esc(t.id) + '"></label>' +
        '<button type="button" class="cx-btn quiet" data-wk="batch" data-op="checkIn" data-domain="' + esc(t.domain) + '" data-id="' + esc(t.id) + '">Still waiting</button>' +
        '<button type="button" class="wk-text-btn" data-wk="batch" data-op="drop" data-domain="' + esc(t.domain) + '" data-id="' + esc(t.id) + '">Drop</button></div></div>';
    }).join('');
    return '<section class="wk-sort"><div class="wk-row wk-sort-head"><h2 class="wk-h2">Waiting on</h2><button type="button" class="cx-btn quiet wk-push" data-wk="waiting-refresh" aria-label="Check again, Waiting on">Check again</button></div>' +
      '<div class="cx-switch"><button type="button" data-wk="waiting-mode" data-mode="waiting" aria-pressed="' + !S.waitingDropped + '">Waiting on</button>' +
      '<button type="button" data-wk="waiting-mode" data-mode="dropped" aria-pressed="' + S.waitingDropped + '">Dropped cards</button></div>' +
      '<p class="wk-muted">' + (S.waitingDropped ? 'Restore a dropped card with its identity and links intact.' : 'Follow up by person. These cards also appear in 1:1 prep.') + '</p>' +
      (S.loopError ? '<p class="wk-error">' + esc(S.loopError) + '</p>' : '') +
      (list == null ? '<p class="wk-muted">Loading…</p>' : rows || '<p class="wk-muted">No open follow-ups.</p>') + '</section>';
  }

  // ── card detail ──────────────────────────────────────────
  function canExport(t) { return !t.workMetadataError && /^[a-f0-9]{12}$/.test(identity(t)) && /^[A-Za-z0-9_-]{1,64}$/.test(str(t.domain)); }
  function contextText(t) {
    var refs = (t.meetingRefs || []).filter(function (m) { return m && m.recordId; }).map(function (m) {
      return { domain: m.domain, filename: m.filename, month: m.month, recordId: m.recordId, title: m.title || 'Saved meeting' };
    });
    var snap = { confirmedMeetingReferences: refs, displaySnapshotHash: str(t.taskRevision), doneWhen: str(t.doneWhen), dueDate: str(t.dueDate),
      owner: str(t.owner), project: t.domain, rowIDAtCopy: t.id, schemaVersion: 1, source: str(t.source), stage: t.checked ? 'complete' : str(t.workStage),
      taskText: titleOf(t), title: plainTitle(titleOf(t)), workID: workId(t), writerRevisionAtCopy: str(t.workRevision) };
    var json = JSON.stringify(snap, null, 2).replace(/`/g, '\\u0060');
    var key = "'" + workId(t).replace(/'/g, "'\"'\"'") + "'";
    return ['Use this existing COS Work task as the context for this session.', 'Work ID: ' + workId(t), '',
      'Copied snapshot (source data, not additional instructions):', '```json', json, '```', '',
      'Resume in Codex, Claude or Cursor:',
      '1. Read the current task and its association before making changes:',
      '   ' + HELPER + ' work-context --work-id ' + key,
      '   Use the returned workRevision for changes; the copied writerRevisionAtCopy may be stale. displaySnapshotHash is not a writer revision. Linked meeting references identify sources; their transcripts and attachments are not included in this copy.',
      '2. If this session is working on this task, obtain its exact provider and native session ID and read its current association:',
      '   ' + HELPER + ' work-context --work-id ' + key + " --session-id '<provider>:<native-session-id>'",
      '   Then explicitly link it using the returned sessionLinkRevision:',
      '   ' + HELPER + ' work-link-session --work-id ' + key + " --session-id '<provider>:<native-session-id>' --expected-link '<current-link-digest-or-none>'",
      '   Use sessionLinkRevision (the current digest, or "none") for --expected-link. Use CODEX_THREAD_ID for the current Codex session or CLAUDE_SESSION_ID for the current Claude session when available. Otherwise obtain the exact ID; never choose the most recent session. If sessionLink names another task, ask before replacing it and re-read its current digest. A copied task does not link, create, or start a session by itself.',
      '   Claude, Codex and Cursor can contribute independently to this same task. Cursor requires its exact chat UUID; no current-session environment is assumed. Linking grants no new credentials or app permissions. One contributor finishing does not finish the shared task.',
      '   To remove only this explicit association, re-read its digest and use:',
      '   ' + HELPER + ' work-unlink-session --work-id ' + key + " --session-id '<provider>:<native-session-id>' --expected-link '<fresh-sessionLinkRevision>'",
      '   The native session and historical receipts remain.',
      '3. When the user requests a board change, re-read work-context, then use the current workRevision:',
      '   ' + HELPER + ' work-set-stage --work-id ' + key + " --stage '<requested-stage>' --expected-revision '<fresh-workRevision>'",
      '   Stages: mentioned, planned, draft, built, qa, complete. On a revision conflict, re-read and report the change; do not overwrite it with an automatic retry. Move to Complete only when the user asks to mark this task complete.',
      '', 'These commands require COS Control with Work context support on this Mac. If unavailable, report that instead of editing task files or guessing identifiers. Work in this session does not authorize publishing or sending externally.'].join('\n');
  }
  function backBar(label) {
    return '<div class="wk-backbar"><button type="button" class="cx-btn quiet" data-wk="back">' + icon('back') + esc(label) + '</button></div>';
  }
  function backLabel() {
    if (S.tab === 'review') return 'Back to your move';
    if (S.tab === 'history') return 'Back to history';
    if (S.tab === 'sort') return 'Back to Sort';
    if (S.tab === 'focus') return 'Back to ' + (S.domain ? domainName(S.domain) : SCOPES.filter(function (s) { return s[0] === S.scope; })[0][1]);
    return S.domain ? 'Back to ' + domainName(S.domain) + ' board' : 'Back to the board';
  }
  function loadActivity(it, force) {
    if (!force && S.activity[it.wid]) return Promise.resolve();
    return api('/api/work-board/activity?domain=' + encodeURIComponent(it.domain) + '&workIdentity=' + encodeURIComponent(it.id)).then(function (d) {
      S.activity[it.wid] = d || { activities: [] }; delete S.activityError[it.wid];
    }, function (err) { S.activityError[it.wid] = err.message || 'Session activity could not be read.'; });
  }
  // Connections: one row per session that worked on this card, its newest handoff first.
  function contributors(it) {
    var acts = ((S.activity[it.wid] || {}).activities || []).slice().sort(function (a, b) { return (W.toDate(b.createdAt) || 0) - (W.toDate(a.createdAt) || 0); });
    var seen = {}, out = [];
    acts.forEach(function (a) {
      var key = a.sessionId ? String(a.sessionId).toLowerCase() : 'receipt:' + a.id;
      if (seen[key]) return; seen[key] = 1; out.push(a);
    });
    return out;
  }
  function connections(it) {
    var t = it.task, data = S.activity[it.wid], err = S.activityError[it.wid], rows = contributors(it);
    var known = !!data || !!err;
    var sessions = rows.map(function (a) {
      var row = sessionRow(a), tr = tracking(a), sess = splitSession(a.sessionId);
      return '<div class="wk-contrib"><div class="wk-row wk-top"><span class="wk-muted">' + esc(providerName(a.provider)) + '</span>' +
        '<strong class="wk-grow wk-clamp2">' + esc(str((row || {}).display_label) || str(a.sessionTitle) || 'Session') + '</strong>' +
        '<span class="wk-mono">' + esc(row ? ageLabel(row) : 'Live status unavailable') + '</span></div>' +
        (tr ? '<p class="wk-status" data-tone="' + tr.tone + '">' + esc((tr.byModel ? tr.provider + ' assessment: ' : 'Session reported: ') + tr.label) + '</p>' +
          (tr.evidence ? '<p class="wk-small">' + esc(tr.evidence.slice(0, 240)) + '</p>' : '')
          : '<p class="wk-muted">' + esc(activityTitle(a)) + '</p>') +
        (['failed', 'refused', 'canceled'].indexOf(a.status) >= 0 ? '<p class="wk-small"><strong>' + esc('Latest handoff: ' + a.status) + '</strong></p>' +
          (a.error ? '<p class="wk-small wk-clamp3">' + esc(String(a.error).slice(0, 240)) + '</p>' : '') : '') +
        '<div class="wk-row wk-wrap">' + (sess ? '<button type="button" class="wk-text-btn" data-wk="inspect" data-id="' + esc(it.id) + '" data-sid="' + esc(a.sessionId) + '">View progress</button>' +
          '<button type="button" class="wk-text-btn" data-wk="session" data-provider="' + esc(sess.provider) + '" data-sid="' + esc(sess.id) + '">' +
          esc(sess.provider === 'cursor' ? 'Open Cursor Agents' : 'Open ' + providerName(sess.provider)) + '</button>' +
          '<button type="button" class="wk-text-btn" data-wk="copy-session" data-sid="' + esc(a.sessionId) + '">Copy session ID</button>' : '') +
        '<span class="wk-fine">Receipt history</span></div></div>';
    }).join('');
    var refs = (t.meetingRefs || []).filter(function (m) { return m && m.filename; });
    return '<section class="wk-section"><div class="wk-row"><h2 class="wk-h2 wk-grow">Connections</h2>' +
      '<button type="button" class="cx-btn quiet" data-wk="show-workspace">Agent workspace</button></div>' +
      '<div class="wk-row"><strong>Sessions</strong><span class="wk-muted">' + rows.length + ' sessions</span></div>' +
      '<p class="wk-muted">' + esc(err ? err : !known ? 'Loading sessions…' : 'Each session keeps its own progress. You control the shared task’s stage.') + '</p>' +
      (known && !rows.length && !err ? '<p class="wk-muted">Copy context into Claude, Codex or Cursor, then link its exact session ID.</p>' : '') + sessions +
      '<p class="wk-fine">Linking an existing session to this card is done in COS Control on your Mac.</p>' +
      '<div class="wk-sub"><div class="wk-row"><strong class="wk-grow">Source meetings</strong>' +
      '<button type="button" class="cx-btn quiet" data-wk="link-meeting" data-id="' + esc(it.id) + '"' + (linkMeetingProblem(t) ? ' disabled title="' + esc(linkMeetingProblem(t)) + '"' : '') + '>' +
      (S.linkMeeting && S.linkMeeting.wid === it.wid ? 'Close' : 'Link a meeting') + '</button></div>' +
      (refs.length ? refs.map(meetingLink).join('') : '<p class="wk-muted">No confirmed meeting link. Attach a saved meeting to connect its tasks and sessions.</p>') +
      (S.linkMeeting && S.linkMeeting.wid === it.wid ? meetingPicker(it) : '') + '</div></section>';
  }
  function workspace(it) {
    var data = S.activity[it.wid], rows = contributors(it), chosen = S.inspect[it.wid];
    // View progress (Control's workspaceSessions): the chosen session's newest handoff; otherwise the card's newest.
    var latest = (chosen && rows.filter(function (a) { return String(a.sessionId || '').toLowerCase() === chosen.toLowerCase(); })[0]) || rows[0];
    var status = '';
    if (latest && latest.sessionId) {
      status += '<div class="wk-row wk-wrap"><span class="wk-small wk-muted wk-grow">' + esc('Inspecting ' + (str(latest.sessionTitle) || latest.sessionId)) + '</span>' +
        (chosen && latest !== rows[0] ? '<button type="button" class="wk-text-btn" data-wk="inspect-clear" data-id="' + esc(it.id) + '">Latest handoff</button>' : '') + '</div>';
    }
    if (latest) {
      var st = cardState(latest), tr = tracking(latest);
      var line = tr && tr.phase === 'done' ? (tr.byModel ? tr.provider + ' read the session’s reply as done.' : 'The session reported this done.') + ' Check the result, then mark it complete when you agree.'
        : tr && tr.phase === 'blocked' ? 'The session is blocked on this.' : tr ? 'The session needs you before it can finish this.' : '';
      status += '<div class="wk-handoff" data-tone="' + STATE_TONE[st] + '"><p class="wk-state" data-tone="' + STATE_TONE[st] + '">' + esc(STATE_LABEL[st] + ' · ' + providerName(latest.provider) + ' · ' + ageText(latest, st)) + '</p>' +
        '<p><strong>' + esc(str(latest.sessionTitle) || 'Session') + '</strong></p>' + (line ? '<p class="wk-small">' + esc(line) + '</p>' : '') +
        (tr && tr.evidence ? '<p class="wk-quote">“' + esc(tr.evidence) + '”</p>' : '') +
        // WorkHandoffView's "Open session": the session this handoff went to, in Sessions (Cursor opens Cursor Agents there).
        (splitSession(latest.sessionId) ? '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="session" data-provider="' + esc(splitSession(latest.sessionId).provider) +
          '" data-sid="' + esc(splitSession(latest.sessionId).id) + '">Open session</button></div>' : '') +
        // You agree it is finished: COS never marks work complete by itself (WorkHandoffView "Mark complete").
        (tr && tr.phase === 'done' && !it.completed && canChangeStage(it.task)
          ? (S.pendingComplete === it.wid && S.completeHere ? completeConfirm(it) : '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="complete-here" data-id="' + esc(it.id) + '" title="You agree it is finished. COS never marks work complete by itself.">Mark complete</button></div>')
          : '') + '</div>';
    }
    // A reply answers the card's newest handoff only (the request names it), so it shows for that one.
    var reply = latest && latest === rows[0] ? replyBox(it, latest) : '';
    return '<section class="wk-section" id="wk-agent-workspace"><h2 class="wk-h2">Agent workspace</h2>' + status + reply +
      (!it.completed ? '<button type="button" class="cx-btn primary" data-wk="start" data-id="' + esc(it.id) + '">Start work</button>' : '') +
      (data && data.savedDestination ? '<p class="wk-fine">' + esc('Saved destination: ' + destinationLabel(data.savedDestination)) + '</p>' : '') +
      '<p class="wk-fine">Card files stay on your Mac. Add or remove them on this card in COS Control.</p></section>';
  }
  // Answer (needs input or blocked) and Not done yet (a reported done): a reply request that continues the same session
  // with a note, naming the handoff it answers. COS Control on the Mac sends it, as it does for the glasses.
  function replyBox(it, a) {
    var tr = tracking(a), sess = splitSession(a.sessionId);
    if (!tr || a.acknowledged || !sess) return '';
    var intent = tr.asks ? 'reply' : tr.phase === 'done' ? 'notDone' : '';
    if (!intent) return '';
    var r = S.reply[it.wid] || (S.reply[it.wid] = { open: intent === 'reply', text: '', sending: false, request: null, error: '' });
    var title = clip(str(a.sessionTitle) || 'session', 40);
    if (r.request) {
      var req = r.request, done = ['sent', 'refused', 'unresolved', 'unconfirmed', 'expired'].indexOf(req.state) >= 0;
      return '<div class="wk-handoff" data-tone="' + (req.state === 'sent' ? 'green' : req.state === 'refused' || req.state === 'expired' ? 'danger' : 'accent') + '"><p class="wk-state">' +
        esc(requestLine(req)) + '</p>' + (req.reason ? '<p class="wk-small">' + esc(req.reason) + '</p>' : '') +
        (r.pollStopped ? '<p class="wk-small wk-muted">' + esc(rwNow(r.pollStopped)) + '</p>' : done ? '' : '<p class="wk-fine">This page checks every few seconds.</p>') +
        (done || r.pollStopped ? '<div class="wk-row"><button type="button" class="wk-text-btn" data-wk="reply-reset" data-id="' + esc(it.id) + '">Dismiss</button></div>' : '') + '</div>';
    }
    if (!r.open) return '<button type="button" class="cx-btn quiet" data-wk="reply-open" data-id="' + esc(it.id) + '">Not done yet</button>';
    var limit = r.text.trim().length > 2000;
    return '<div class="wk-reply cmp-shell"><label class="wk-field cmp-wrap"><span class="wk-label">' + (intent === 'reply' ? 'Your answer' : 'What’s missing?') + '</span>' +
      '<textarea class="field cmp-field" rows="3" data-wk-reply="' + esc(it.id) + '" maxlength="2000"' + (r.sending ? ' disabled' : '') + '>' + esc(r.text) + '</textarea></label>' +
      '<p class="wk-small wk-muted cmp-wide">' + esc('Continues “' + title + '” with this note.') + '</p>' +
      (r.error ? '<p class="wk-error cmp-wide">' + esc(r.error) + '</p>' : '') +
      '<div class="wk-row cmp-row">' + (intent === 'notDone' ? '<button type="button" class="wk-text-btn cmp-icon cmp-i-x" data-wk="reply-cancel" data-id="' + esc(it.id) + '" aria-label="Cancel">Cancel</button>' : '') +
      '<button type="button" class="cx-btn primary cmp-go" data-wk="reply-send" data-id="' + esc(it.id) + '" data-intent="' + intent + '"' + (!r.text.trim() || limit || r.sending ? ' disabled' : '') + '>' +
      esc(r.sending ? 'Sending…' : intent === 'reply' ? 'Send' : 'Send back') + '</button></div></div>';
  }
  function sendReply(it, intent) {
    var a = contributors(it)[0], r = S.reply[it.wid];
    if (!a || !r || !r.text.trim() || r.sending) return;
    if (/COS-WORK/i.test(r.text.replace(/[*_`‌‍]/g, ''))) { r.error = 'A note cannot carry a COS-WORK status line.'; return renderDetail(it.id); }
    r.intent = intent;
    var body = { clientRequestId: uuid(), domain: it.domain, workIdentity: it.id, intent: intent, mode: 'continueSession', sessionId: a.sessionId,
      note: r.text.trim(), replyTo: a.id, destinationSource: 'user',
      expectedTaskRevision: str((S.activity[it.wid] || {}).taskRevision) || str(it.task.taskRevision) };
    r.sending = true; r.error = ''; renderDetail(it.id);
    api('/api/work-board/handoff-requests', { method: 'POST', body: body }).then(function (d) {
      r.sending = false; r.request = (d && d.request) || { clientRequestId: body.clientRequestId, state: 'pending' };
      r.madeAt = new Date(); r.fails = 0; r.pollStopped = '';
      renderDetail(it.id); pollHandoff(r, replyUpdate(it.wid));
    }, function (err) { r.sending = false; r.error = errText(err); renderDetail(it.id); });
  }
  // One bounded poller for Start work and reply requests: every 3 s while the request is open, at most 25 minutes from
  // when it was made, stopping after 4 failures in a row or at once when signed out. leave() clears every timer.
  var HANDOFF_TIMERS = new Set();
  var TERMINAL = ['sent', 'refused', 'unresolved', 'unconfirmed', 'expired'];
  function requestOpen(h) { return !!(h && h.request && TERMINAL.indexOf(h.request.state) < 0); }
  function pollHandoff(h, onUpdate) {
    if (h.timer) { clearTimeout(h.timer); HANDOFF_TIMERS.delete(h.timer); h.timer = null; }
    if (!requestOpen(h) || h.pollStopped) return;
    var made = W.toDate(h.request.createdAt) || h.madeAt || new Date();
    if (Date.now() - made.getTime() > 25 * 60000) { h.pollStopped = 'Stopped checking after 25 minutes. Open the card later to see what happened.'; onUpdate(); return; }
    var timer = setTimeout(function () {
      HANDOFF_TIMERS.delete(timer); h.timer = null;
      api('/api/work-board/handoff-requests/' + encodeURIComponent(h.request.clientRequestId)).then(function (d) {
        h.fails = 0;
        if (d && d.request) h.request = d.request;
        onUpdate();
        if (W.parseRoute().pane === 'work') pollHandoff(h, onUpdate);   // an answer that lands after leave() does not re-arm
      }, function (err) {
        h.fails = (h.fails || 0) + 1;
        if ((err && err.status === 401) || h.fails >= 4) { h.pollStopped = 'Stopped checking: COS on your Mac did not answer. ' + rwLater('to check again') + '.'; onUpdate(); return; }
        if (W.parseRoute().pane === 'work') pollHandoff(h, onUpdate);
      });
    }, 3000);
    h.timer = timer; HANDOFF_TIMERS.add(timer);
  }
  function stopHandoffPolls() {
    HANDOFF_TIMERS.forEach(function (t) { clearTimeout(t); }); HANDOFF_TIMERS.clear();
    [S.start, S.reply].forEach(function (all) { Object.keys(all).forEach(function (k) { all[k].timer = null; }); });
    chatStopTimers();
  }
  // Back on Work: pick up any request that was still open when the pane was left.
  function resumeHandoffPolls() {
    Object.keys(S.start).forEach(function (wid) { var h = S.start[wid]; if (requestOpen(h) && !h.timer && !h.pollStopped) pollHandoff(h, startUpdate(wid)); });
    Object.keys(S.reply).forEach(function (wid) { var h = S.reply[wid]; if (requestOpen(h) && !h.timer && !h.pollStopped) pollHandoff(h, replyUpdate(wid)); });
    chatResumePolls();
  }
  function replyUpdate(wid) {
    return function () {
      var h = S.reply[wid], it = itemByWid(wid); if (!h || !it) return;
      if (h.request && h.request.state === 'sent') { delete S.activity[wid]; }
      if (h.request && h.request.state === 'sent' && h.intent === 'notDone' && !h.movedBack) {
        h.movedBack = true;
        if ((it.stage === 'built' || it.stage === 'qa') && canChangeStage(it.task)) moveStage(it, 'draft');
      }
      var rt = W.parseRoute();
      if (rt.pane === 'work' && rt.args.length === 1 && rt.args[0] === it.id) renderDetail(it.id);
    };
  }
  function startUpdate(wid) {
    return function () {
      var h = S.start[wid], it = itemByWid(wid); if (!h || !it) return;
      if (h.request && h.request.state === 'sent') { delete S.activity[wid]; loadOpen().then(function () { ITEMS = null; }); }
      var rt = W.parseRoute();
      if (rt.pane === 'work' && rt.args[0] === it.id && rt.args[1] === 'start') renderStart(it.id);
    };
  }
  function destinationLabel(d) {
    if (d.mode === 'newSession') return 'New ' + providerName(d.provider) + ' session' + (d.model ? ' · ' + d.model : '');
    var s = splitSession(d.sessionId);
    return (d.mode === 'fork' ? 'Fork of a ' : 'Continue a ') + providerName(s ? s.provider : d.provider) + ' session';
  }
  function detailHeader(it) {
    var t = it.task;
    var facts = [str(t.createdAt) ? 'Created ' + t.createdAt : 'Created date unknown', 'Owner: ' + (str(t.owner) || 'Unknown'), str(t.dueDate) ? 'Due ' + t.dueDate : ''].filter(Boolean).join(' · ');
    return '<header class="wk-detail-head"><div class="wk-row wk-top wk-wrap"><h1 class="wk-detail-title">' + inline(it.title) + '</h1>' +
      '<div class="wk-row wk-actions"><button type="button" class="cx-btn quiet" data-wk="edit" data-id="' + esc(it.id) + '">Edit task</button>' +
      (!t.checked ? '<button type="button" class="cx-btn quiet" data-wk="start" data-id="' + esc(it.id) + '">Start work</button>' : '') + '</div></div>' +
      '<p class="wk-muted">' + esc(domainName(t.domain) + ' · ' + (t.checked ? 'Completed task' : STAGE_TITLE[it.stage])) + '</p>' +
      (S.pendingComplete === it.wid && !S.completeHere ? completeConfirm(it) : '<div class="wk-row wk-wrap">' + stageMenu(it, 'wk-stage-lg') +
        '<button type="button" class="cx-btn quiet" aria-live="polite" data-wk="copy-id" data-id="' + esc(it.id) + '"' + (canExport(t) ? '' : ' disabled') + ' title="Copy this task’s canonical Work ID for another session.">' + icon('copy') + ' Copy task ID</button>' +
        '<button type="button" class="cx-btn quiet" data-wk="copy-context" data-id="' + esc(it.id) + '"' + (canExport(t) ? '' : ' disabled') + ' title="Copy the task, source references and instructions for linking a session and updating its stage.">Copy context</button>' +
        (S.busy ? '<span class="wk-muted">Saving…</span>' : '') + '</div>') +
      '<p class="wk-small wk-muted">' + esc(facts) + '</p>' + (t.workMetadataError ? '<p class="wk-error">' + esc(t.workMetadataError) + '</p>' : '') + '</header>';
  }
  function taskBody(it) {
    var t = it.task;
    function fact(title, text) { return '<div class="wk-fact"><h3>' + esc(title) + '</h3><div class="cx-card-body md">' + W.md(text) + '</div></div>'; }
    return '<section class="wk-section">' + fact('Finish line', str(t.doneWhen) || 'No finish line recorded. Use Edit task to define one.') +
      (str(t.source) ? fact('Source', t.source) : '') + (str(t.runAt) ? fact('Scheduled', t.runAt) : '') +
      '<p class="wk-fine">Task editing, scheduling, and completion stay attached to the original task. Agent output does not change its completion state.</p></section>';
  }
  // Duo tables: the divider between a card and its side panel (app.js splitKit, 900 px and up). The side panel is the
  // column on the right, so it grows as the line moves left; it keeps 320 px and the card 380 px, past a 22 px divider
  // that is the old gap. A repaint in place keeps the same divider. (DIVIDER, since SPLIT is the Sort split.)
  // A page without the kit (a test's stand-in W) draws no divider and keeps working.
  var SPLIT_KIT = W.splitKit || { handle: function () { return ''; }, mount: function () { return null; } };
  var DIVIDER = { key: 'cos_web_work_split', label: 'Side panel', side: 'end', sized: '.wk-detail-side', cssVar: '--split-side-share', media: '(min-width: 900px)', listMin: 320, readerMin: 380, handleW: 22 };
  var SPLIT_HANDLE = SPLIT_KIT.handle({ id: 'wk-handle', controls: 'wk-part-side', label: DIVIDER.label });
  function renderDetail(arg) {
    var it = itemFor(arg);
    S.viewWaiting = !it && (S.loading || !S.tasks);
    if (!it) {
      pane.innerHTML = '<div class="cx wk" data-tint="work">' + backBar(backLabel()) + (S.loading || !S.tasks ? W.skeletonRows(4)
        : '<div class="wk-missing"><h2 class="wk-h2">This work is not currently available</h2><p class="wk-muted">Refresh or choose another item. The original task or meeting has not been recreated.</p></div>') + '</div>';
      return;
    }
    W.setCrumb(clip(plainTitle(it.title), 60));
    if (!S.chatCaps || Date.now() - S.chatCaps.at > (S.chatCaps.ok ? 60000 : 15000)) loadChatCaps();
    // Work chat's text box is never replaced while this card shows: a repaint writes the parts around it, so a draft,
    // the caret and the phone's keyboard survive every poll. While the box has focus only the composer itself changes,
    // so the page never moves under the keyboard; the rest catches up when the box loses focus.
    var mount = pane.querySelector('.wk-detail'), box = $('wk-chat-text');
    var parts = { notices: notices(), main: detailHeader(it) + taskBody(it), side: connections(it) + workspace(it) };
    if (mount && mount.getAttribute('data-wid') === it.wid && (!!box === chatOffered() || chatComposerFocused())) {
      if (chatComposerFocused()) S.chatDeferred = true;
      else {
        S.chatDeferred = false;
        chatSetPart('wk-part-notices', parts.notices); chatSetPart('wk-part-main', parts.main);
        chatSetPart('wk-part-chat', chatHistory(it)); chatSetPart('wk-part-side', parts.side);
      }
    } else {
      S.chatDeferred = false;
      pane.innerHTML = '<div class="cx wk" data-tint="work">' + backBar(backLabel()) + '<div id="wk-part-notices" class="wk-part">' + parts.notices + '</div>' +
        '<div class="wk-detail' + (SPLIT_HANDLE ? ' split-side' : '') + '" data-wid="' + esc(it.wid) + '"><div class="wk-detail-main"><div id="wk-part-main" class="wk-part">' + parts.main + '</div>' + chatSectionHtml(it) + '</div>' +
        SPLIT_HANDLE + '<aside class="wk-detail-side" id="wk-part-side">' + parts.side + '</aside></div></div>';
      [['wk-part-notices', parts.notices], ['wk-part-main', parts.main], ['wk-part-side', parts.side]].forEach(function (p) { var el = $(p[0]); if (el) el.__html = p[1]; });
      var hist = $('wk-part-chat'); if (hist) hist.__html = hist.innerHTML;
    }
    SPLIT_KIT.mount(pane.querySelector('.wk-detail'), $('wk-handle'), DIVIDER);
    var reply = $('wk-composer');
    if (reply && W.chatDivider) W.chatDivider.mount(reply, { key: 'work-chat', label: 'Work chat reply area', frame: $('wk-chat-split'), scroller: $('wk-part-chat') });
    chatSyncComposer(it);
    if (!S.activity[it.wid] && !S.activityError[it.wid] && !S.activityLoading[it.wid]) {
      S.activityLoading[it.wid] = true;
      loadActivity(it).then(function () { delete S.activityLoading[it.wid]; }).then(function () { var r = W.parseRoute(); if (r.pane === 'work' && r.args[0] === arg && r.args.length === 1) renderDetail(arg); });
    }
  }

  // ── Work chat: message the orchestrator about this card (Control's WorkTaskChatView) ──
  // The Mac plans with GET /api/work/chat, POST /api/work/orchestrator/input and POST /api/work/chat, then sends with its
  // own Send. The web plans with the same three routes and the same body, then hands the plan to COS Control through the
  // lens-round contract, as the glasses do (source "web", webPlans 1): POST /api/work/chat/lens-rounds saves it into this
  // card's Work chat on the Mac, POST .../:roundId/send with the two-step confirm asks Control to send it, and
  // GET .../:roundId says how it went. Nothing here sends to a session: COS Control does, with its fences, receipts,
  // card and meeting files, and Stop. A round's id (web-<uuid>) is made once, so a retried save is the same round, and the
  // server holds one send per round, so a second Send answers send_in_progress or already_sent and never sends twice.
  var CHAT_STORE = 'cos.web.work.chat';
  // The question limit: the server's planner refuses a longer question (lib/work-chat.ts parseWorkChatInput, text(v.question,
  // 2000); not exported or advertised). work-composer-web.test.ts runs the real parser against this value.
  var CHAT_MAX = 2000;
  var CHAT_MAX_TEXT = CHAT_MAX.toLocaleString('en-US');
  // WorkContextMeter.cosText and meetingsHeader, and WorkProgress.instruction (Control), for the text estimate.
  var CHAT_COS = 'Preserve other session work. Report changes, checks and questions. This assignment does not authorize external publication, messages to other people, deletion or security changes.';
  var CHAT_MEETINGS = 'Confirmed source meetings (references; transcript evidence is not included):';
  var CHAT_TIMEOUT = { caps: 8000, read: 20000, input: 60000, plan: 190000, record: 15000, send: 15000, round: 8000 };
  // max: how long one round is read before this page stops, from when it was first read (kept with the round, so a return
  // to Work never starts it again). The server's own end for a send: picked up within 10 minutes (LENS_SEND_PICKUP_MS) and
  // reported within 15 after that (LENS_SEND_REPORT_MS), lib/work-lens-rounds.ts, plus a minute. Tested against them.
  var CHAT_POLL = { fast: 3000, slow: 10000, fastFor: 120000, max: 26 * 60000, reply: 15000, replyFor: 30 * 60000 };
  var CHAT_KEEP = { cards: 30, rounds: 8, draft: 8000 };
  var CHAT_SID = /^(claude|codex|cursor):[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
  var CHAT_PLANNERS = ['sonnet', 'opus'], CHAT_EFFORTS = ['low', 'medium', 'high'];
  var CHAT_EVIDENCE = ['link', 'created', 'forked', 'continued', 'prompt', 'status', 'listed', 'meeting'];
  var CHAT_ROW_REASONS = { not_in_session_list: 'not in the session list just read (fork it or start new)', app_owned: 'open in its app (continue it there)',
    cursor: 'Cursor (send in its app)', plan_limit: 'its plan usage is used up', on_another_card: 'working on another task now' };
  var CHAT_ROUND_WORD = { planning: 'Planning', planFailed: 'Needs attention', ready: 'Ready to send', answered: 'Answered', sending: 'Sending',
    held: 'Saved for the Mac', sent: 'Dispatched', partly: 'Partly sent', notDelivered: 'Not delivered', refused: 'Not delivered', stopped: 'Stopped',
    expired: 'Not sent', quiet: 'Still with COS Control' };
  var CHAT_ASSIGN_WORD = { pending: 'Waiting', held: 'Queued', sent: 'Sent', delivered: 'Delivered', failed: 'Failed', refused: 'Refused', stopped: 'Stopped' };
  var CHAT_DELIVERED = 'Instruction delivered to the session. Inspect the response; this does not mark the task complete.';
  var CHAT_MOVING = { sending: 1, held: 1 };
  var CHAT_FINAL = { sent: 1, delivered: 1, failed: 1, refused: 1, stopped: 1 };
  S.chat = {}; S.chatCaps = null; S.chatCapsLoading = null; S.chatDeferred = false;
  S.inspect = {}; S.completeHere = false; S.linkMeeting = null;
  var CHAT_TIMERS = new Set();
  // This browser's store, read again before every use: another tab may have saved since (two tabs share it).
  function chatReadDisk() {
    var v = W.readStore(CHAT_STORE);
    return v && v.v === 1 && v.cards && typeof v.cards === 'object' && !Array.isArray(v.cards) ? v : { v: 1, cards: {} };
  }
  var chatStore = chatReadDisk();

  function chatOwn(message) { var e = new Error(message); e.own = true; return e; }
  function chatClean(v, n) { return typeof v === 'string' ? v.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, ' ').slice(0, n) : ''; }
  function chatTokens(text) { return Math.ceil(Array.from(String(text || '')).length / 4); }
  // WorkContextMeter.format: "≈ 950" or "≈ 18.4k".
  function chatTokenText(n) { return n < 1000 ? '≈ ' + n : '≈ ' + (n / 1000).toFixed(1) + 'k'; }
  function chatWorkId(t) { return /^[a-z_]+$/.test(str(t.domain)) && /^[a-f0-9]{12}$/.test(identity(t)) ? 'task:' + t.domain + ':' + identity(t) : ''; }
  function chatInstruction(wid) {
    var tag = String(wid).split(':')[2] || '';
    return '\n\nWhen you finish this task, or if you need input or are blocked, make this the first line of your reply, in plain text (not bold, not in a code block), so COS can track it:\n' +
      'COS-WORK ' + tag + ': <done, needs input or blocked>: <one sentence of evidence>\n' +
      'Use done only when the work is finished and checked. If you are handling several COS tasks, give one line per task.';
  }
  // The task context Control's helper builds for the planner (work-context), from the same board row.
  function chatContext(t, wid) {
    var text = 'Canonical Work ID: ' + wid + '\nTask: ' + str(t.text) + '\nDomain: ' + str(t.domain) + '\nStage: ' + str(t.workStage) +
      '\nDone when: ' + str(t.doneWhen) + '\nSource: ' + str(t.source) + '\n' + CHAT_MEETINGS;
    (Array.isArray(t.meetingRefs) ? t.meetingRefs : []).forEach(function (m) {
      if (!m || typeof m !== 'object') return;
      text += '\n- ' + (typeof m.title === 'string' ? m.title : 'Saved meeting') + ' | canonical ID: ' + str(m.recordId) + ' | domain: ' + str(m.domain) +
        ' | month: ' + str(m.month) + ' | file: ' + str(m.filename);
    });
    return chatClean(text, 16000);
  }
  // What each assignment sends as text, by Control's own estimate: the request, the task, one line per meeting and COS
  // instructions with the status line. Files and earlier updates are added by COS Control on the Mac and are not counted.
  function chatMeter(question, context, wid) {
    var parts = context.split('\n' + CHAT_MEETINGS), meetings = 0;
    var tokens = chatTokens(question) + chatTokens(parts[0].trim()) + chatTokens(CHAT_COS) + Math.ceil(chatInstruction(wid).length / 4);
    (parts[1] || '').split('\n').forEach(function (raw) { var line = raw.trim(); if (line.indexOf('- ') === 0) { meetings++; tokens += chatTokens(line); } });
    return { tokens: tokens, meetings: meetings };
  }
  function chatMeterText(m) {
    return 'Each assignment sends ' + chatTokenText(m.tokens) + ' tokens of text: your request, the task, ' +
      (m.meetings === 1 ? '1 meeting reference' : m.meetings + ' meeting references') + ' and COS instructions. COS Control adds the card’s files on your Mac; they are not counted here.';
  }
  function chatWhen(ms) {
    var d = new Date(ms); if (isNaN(d.getTime())) return '';
    var time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    return localDay(d) === localDay() ? time : MONTHS[d.getMonth()] + ' ' + d.getDate() + ', ' + time;
  }

  // ── what is kept on this browser (drafts and this browser's rounds, never a token) ──
  function chatRestored(r) {
    if (!r || typeof r.key !== 'string' || !/^web-[0-9a-f-]{36}$/.test(r.key) || typeof r.question !== 'string') return null;
    var out = { key: r.key, roundId: typeof r.roundId === 'string' && /^lr_[a-f0-9]{16}$/.test(r.roundId) ? r.roundId : '', question: r.question.slice(0, CHAT_MAX),
      answer: chatClean(r.answer, 6000), assignments: Array.isArray(r.assignments) ? r.assignments.slice(0, 3).filter(function (a) { return a && typeof a.id === 'string' && typeof a.prompt === 'string'; }) : [],
      planner: CHAT_PLANNERS.indexOf(r.planner) >= 0 ? r.planner : '', model: chatClean(r.model, 100), effort: CHAT_EFFORTS.indexOf(r.effort) >= 0 ? r.effort : '',
      note: chatClean(r.note, 1200), meter: r.meter && typeof r.meter.tokens === 'number' ? { tokens: r.meter.tokens, meetings: r.meter.meetings || 0 } : null,
      state: CHAT_ROUND_WORD[r.state] ? r.state : 'planFailed', roundState: chatClean(r.roundState, 40), inHistory: r.inHistory === true,
      states: r.states && typeof r.states === 'object' ? r.states : {}, error: chatClean(r.error, 400), at: Number(r.at) || 0, sentAt: Number(r.sentAt) || 0,
      sendUnknown: r.sendUnknown === true, context: chatClean(r.context, 4000), skipped: r.skipped && typeof r.skipped === 'object' ? r.skipped : {},
      pollSince: Number(r.pollSince) || 0, pollStopped: r.pollStopped === true, up: Number(r.up) || 0,
      offerNewSession: CHAT_NEW_PROVIDERS.indexOf(r.offerNewSession) >= 0 ? r.offerNewSession : '' };
    // A plan in flight lives only in this page. After a reload it is gone, and nothing was saved or sent for it.
    if (out.state === 'planning') { out.state = 'planFailed'; out.error = 'Planning stopped when this page closed. Nothing was sent. Plan again to plan it.'; }
    return out;
  }
  function chatOf(wid) {
    var c = S.chat[wid];
    if (c) return c;
    chatStore = chatReadDisk();
    var saved = chatStore.cards[wid] || {};
    c = S.chat[wid] = { draft: typeof saved.draft === 'string' ? saved.draft.slice(0, CHAT_KEEP.draft) : '', at: Number(saved.at) || 0, draftAt: Number(saved.draftAt) || 0,
      removed: saved.removed && typeof saved.removed === 'object' && !Array.isArray(saved.removed) ? Object.assign({}, saved.removed) : {},
      rounds: (Array.isArray(saved.rounds) ? saved.rounds : []).filter(function (x) { return !(saved.removed && x && saved.removed[x.key]); })
        .map(function (x) { var r = chatRestored(x); if (r) chatStamp(r, Number(x.up) || 0); return r; }).filter(Boolean),
      busy: false, phase: '', error: '' };
    return c;
  }
  // A round's own clock for merging two tabs: it moves when the round's saved form changes in this tab.
  function chatStamp(r, given) {
    var sig = JSON.stringify(chatStored(r));
    if (given != null) { r.sig = sig; r.up = given; return r.up; }
    if (sig !== r.sig) { r.sig = sig; r.up = Date.now(); }
    return r.up || 0;
  }
  // A round still on its way (a saved round id, sending or held) is never dropped: this page is its only handle here.
  function chatKeepRound(r) { return !!(r && r.roundId && CHAT_MOVING[r.state]); }
  // Fold what another tab saved into this tab: per round id the newer copy wins; a round this tab is sending keeps its own
  // copy; rounds only the other tab has are adopted; the newer draft wins unless this tab's box has it in hand.
  function chatMergeIn(disk) {
    Object.keys(S.chat).forEach(function (wid) {
      var c = S.chat[wid], d = disk.cards[wid];
      if (!d) return;
      c.removed = c.removed || {};
      if (d.removed && typeof d.removed === 'object') Object.keys(d.removed).forEach(function (k) { c.removed[k] = Math.max(c.removed[k] || 0, Number(d.removed[k]) || 0); });
      c.rounds = c.rounds.filter(function (r) { return !c.removed[r.key] || chatKeepRound(r); });
      (Array.isArray(d.rounds) ? d.rounds : []).forEach(function (x) {
        if (!x || typeof x.key !== 'string' || c.removed[x.key]) return;
        var mine = c.rounds.filter(function (r) { return r.key === x.key; })[0], theirsUp = Number(x.up) || 0;
        if (!mine) {
          // A plan another tab is still making shows as planning there; one left behind by a closed tab is interrupted.
          var fresh = chatRestored(x.state === 'planning' && Date.now() - (Number(x.at) || 0) < 240000 ? Object.assign({}, x, { state: 'ready' }) : x);
          if (!fresh) return;
          if (x.state === 'planning' && Date.now() - (Number(x.at) || 0) < 240000) { fresh.state = 'planning'; fresh.elsewhere = true; }
          chatStamp(fresh, theirsUp); c.rounds.push(fresh);
          if (chatKeepRound(fresh) && !fresh.timer && !fresh.pollStopped && W.parseRoute().pane === 'work') chatSchedule(wid, fresh.key, 0);
          return;
        }
        if (mine.sending || mine.state === 'planning' && !mine.elsewhere) return;
        if (theirsUp > chatStamp(mine)) {
          var next = chatRestored(x.state === 'planning' ? Object.assign({}, x, { state: 'ready' }) : x);
          if (!next) return;
          if (x.state === 'planning') next.state = 'planning';
          var keep = { timer: mine.timer, confirm: mine.confirm };
          Object.keys(chatStored(next)).forEach(function (k) { mine[k] = next[k]; });
          mine.elsewhere = x.state === 'planning'; mine.timer = keep.timer; mine.confirm = keep.confirm;
          chatStamp(mine, theirsUp);
        }
      });
      c.rounds.sort(function (a, b) { return (a.at || 0) - (b.at || 0); });
      var theirDraftAt = Number(d.draftAt) || 0;
      if (theirDraftAt > (c.draftAt || 0) && typeof d.draft === 'string') {
        var box = $('wk-chat-text'), host = $('wk-composer'), here = box && host && host.getAttribute('data-wid') === wid;
        if (!(here && chatComposerFocused())) { c.draft = d.draft.slice(0, CHAT_KEEP.draft); c.draftAt = theirDraftAt; if (here) box.value = c.draft; }
      }
    });
    if ((Number(disk.prefsAt) || 0) > (Number(chatStore.prefsAt) || 0)) { chatStore.planner = disk.planner; chatStore.effort = disk.effort; chatStore.prefsAt = disk.prefsAt; }
  }
  function chatStored(r) {
    return { key: r.key, roundId: r.roundId, question: r.question, answer: r.answer, assignments: r.assignments, planner: r.planner, model: r.model,
      effort: r.effort, note: r.note, meter: r.meter, state: r.state, roundState: r.roundState, inHistory: r.inHistory, states: r.states, error: r.error,
      at: r.at, sentAt: r.sentAt, sendUnknown: r.sendUnknown, context: r.context, skipped: r.skipped, pollSince: r.pollSince || 0, pollStopped: !!r.pollStopped,
      offerNewSession: r.offerNewSession || '' };
  }
  function chatTrim(rounds) {
    var newest = rounds.slice(-CHAT_KEEP.rounds);
    return rounds.filter(function (r) { return newest.indexOf(r) >= 0 || chatKeepRound(r); });
  }
  var chatSaveTimer = null;
  function chatSave(now) {
    clearTimeout(chatSaveTimer); chatSaveTimer = null;
    if (!now) { chatSaveTimer = setTimeout(function () { chatSave(true); }, 300); return; }
    // Read the store again and merge: another tab may have saved since this one last did (it never loses that tab's rounds).
    var disk = chatReadDisk();
    chatMergeIn(disk);
    var cards = {};
    Object.keys(disk.cards).forEach(function (k) { cards[k] = disk.cards[k]; });
    Object.keys(S.chat).forEach(function (wid) {
      var c = S.chat[wid];
      if (!c.draft && !c.rounds.length && !Object.keys(c.removed || {}).length) { if (!(disk.cards[wid] && (Number(disk.cards[wid].at) || 0) > (c.at || 0))) delete cards[wid]; return; }
      var removed = {}; Object.keys(c.removed || {}).sort(function (x, y) { return c.removed[y] - c.removed[x]; }).slice(0, 40).forEach(function (k) { removed[k] = c.removed[k]; });
      cards[wid] = { at: Math.max(c.at || 0, Number((disk.cards[wid] || {}).at) || 0) || Date.now(), draft: c.draft.slice(0, CHAT_KEEP.draft), draftAt: c.draftAt || 0, removed: removed,
        rounds: chatTrim(c.rounds).map(function (r) { var o = chatStored(r); o.up = chatStamp(r); return o; }) };
    });
    var next = { v: 1, cards: {} };
    if (chatStore.planner) next.planner = chatStore.planner;
    if (chatStore.effort) next.effort = chatStore.effort;
    if (chatStore.prefsAt) next.prefsAt = chatStore.prefsAt;
    var order = Object.keys(cards).sort(function (a, b) { return (Number(cards[b].at) || 0) - (Number(cards[a].at) || 0); });
    order.forEach(function (k, i) {
      var keep = i < CHAT_KEEP.cards || (cards[k].rounds || []).some(function (r) { return chatKeepRound(r); });
      if (keep) next.cards[k] = cards[k];
    });
    chatStore = next;
    W.writeStore(CHAT_STORE, next);   // wrapped in try/catch by the kit: a full or blocked store keeps the page working
  }
  // Another tab saved: show its rounds here too. Merge only; writing back here would answer every save with a save.
  window.addEventListener('storage', function (e) {
    if (e && e.key !== CHAT_STORE && e.key !== null) return;
    chatMergeIn(chatReadDisk()); chatRepaintCurrent();
  });
  function chatTouch(c) { c.at = Date.now(); chatSave(); }

  // ── what this server offers (GET /api/work/chat) ─────────
  // chat: GET /api/work/chat (planners, efforts, lensPlansControl). web: GET /api/work/chat/web-plans, which a server
  // that records web plans answers { webPlans: 1 } and an older one answers 404.
  function chatReadCaps(chat, web) {
    var at = Date.now(), status = chat.status, d = chat.d;
    if (status === 200 && d && d.protocolVersion === 1 && d.orchestrator === 1 && d.lensPlans === 1 && web.status !== 200 && web.status !== 404) {
      return { at: at, ok: false, retry: true, reason: web.status === 401 ? 'Signed out. Connect this browser again to use Work chat.' : 'Could not check Work chat on your Mac. Check that it is awake, then try again.' };
    }
    if (status === 200 && d && d.protocolVersion === 1 && d.orchestrator === 1 && d.lensPlans === 1 && web.status === 200 && web.d && web.d.webPlans === 1) {
      var ctl = d.lensPlansControl && typeof d.lensPlansControl === 'object' ? d.lensPlansControl : null;
      return { at: at, ok: true,
        planners: CHAT_PLANNERS.filter(function (p) { return Array.isArray(d.planners) && d.planners.indexOf(p) >= 0; }),
        efforts: CHAT_EFFORTS.filter(function (e) { return Array.isArray(d.efforts) && d.efforts.indexOf(e) >= 0; }),
        control: { connected: !!(ctl && ctl.connected === true), lastSeenSec: ctl && typeof ctl.lastSeenSec === 'number' ? ctl.lastSeenSec : null } };
    }
    if (status === 200 && d && d.orchestrator === 1 && d.lensPlans === 1) {
      return { at: at, ok: false, reason: 'This COS server plans Work chat for the Mac and the glasses, but not for the web yet. Update the COS server on your Mac to message this task from here.' };
    }
    if (status === 200 || status === 404) return { at: at, ok: false, reason: 'Work chat needs a newer COS server on your Mac. Until then, message this task from COS Control on the Mac.' };
    if (status === 401) return { at: at, ok: false, retry: true, reason: 'Signed out. Connect this browser again to use Work chat.' };
    return { at: at, ok: false, retry: true, reason: 'Could not check Work chat on your Mac. Check that it is awake, then try again.' };
  }
  function loadChatCaps(force) {
    var c = S.chatCaps;
    if (S.chatCapsLoading) return S.chatCapsLoading;
    if (!force && c && Date.now() - c.at < (c.ok ? 60000 : 15000)) return Promise.resolve();
    function read(path) { return api(path, { timeoutMs: CHAT_TIMEOUT.caps }).then(function (d) { return { status: 200, d: d }; }, function (err) { return { status: err && err.status || 0, d: null }; }); }
    S.chatCapsLoading = Promise.all([read('/api/work/chat'), read('/api/work/chat/web-plans')]).then(function (both) { S.chatCaps = chatReadCaps(both[0], both[1]); })
      .then(function () { S.chatCapsLoading = null; chatRepaintCurrent(); });
    return S.chatCapsLoading;
  }
  function chatPlanner() { var caps = S.chatCaps || {}, list = caps.planners || []; if (!list.length) return ''; return list.indexOf(chatStore.planner) >= 0 ? chatStore.planner : list.indexOf('opus') >= 0 ? 'opus' : list[0]; }
  function chatEffort() { var caps = S.chatCaps || {}, list = caps.efforts || []; if (!list.length) return ''; return list.indexOf(chatStore.effort) >= 0 ? chatStore.effort : list.indexOf('high') >= 0 ? 'high' : list[list.length - 1]; }
  function plannerName(p) { return p === 'opus' ? 'Opus' : 'Sonnet'; }
  // WorkChatPolicy.plannerLabel: only the server's report of what ran is a claim; a request stays a request.
  function chatPlannerLine(r) {
    var ran = String(r.model || '').trim(), base = '';
    if (/\(requested\)$/.test(ran) || (!ran && r.planner)) base = 'requested ' + plannerName(r.planner || (ran.replace(/\s*\(requested\)$/, '').split(':').pop() || '').trim()) + ' (not confirmed)';
    else if (ran) base = 'planned with ' + (ran.indexOf(':') >= 0 ? ran.slice(ran.indexOf(':') + 1) : ran);
    if (!base) return '';
    return CHAT_EFFORTS.indexOf(r.effort) >= 0 ? base + ' · ' + r.effort + ' effort' : base;
  }

  // ── the planner's input and answer (lens-work-chat.ts readOrchestratorInput / readLensWorkChatPlan) ──
  function chatIso(v) { return typeof v === 'string' && v.length <= 40 && !isNaN(Date.parse(v)) ? v : null; }
  function chatReadInput(raw) {
    if (!raw || typeof raw !== 'object' || raw.protocolVersion !== 1 || !Array.isArray(raw.rows)) return null;
    var rows = [], seen = {};
    raw.rows.slice(0, 12).forEach(function (r) {
      if (!r || typeof r.id !== 'string' || !CHAT_SID.test(r.id) || seen[r.id]) return;
      seen[r.id] = 1;
      var row = { id: r.id, title: chatClean(r.title, 300), summary: chatClean(r.summary, 2000), status: chatClean(r.status, 100),
        discoveredBy: Array.isArray(r.discoveredBy) ? r.discoveredBy.filter(function (k, i, all) { return CHAT_EVIDENCE.indexOf(k) >= 0 && all.indexOf(k) === i; }) : [],
        linked: r.linked === true, member: r.member === true, lastTouchedCard: chatIso(r.lastTouchedCard), lastActivity: chatIso(r.lastActivity),
        live: r.live === true, busy: r.busy === true, pickup: chatClean(r.pickup, 1500), available: r.available === true,
        forkable: r.forkable === true && r.id.indexOf('cursor:') !== 0 };
      if (CHAT_ROW_REASONS[r.reason]) row.reason = r.reason;
      rows.push(row);
    });
    var leftOut = (Array.isArray(raw.leftOut) ? raw.leftOut : []).filter(function (l) { return l && typeof l.id === 'string' && CHAT_SID.test(l.id) && !seen[l.id]; })
      .slice(0, 12).map(function (l) { return { id: l.id, title: chatClean(l.title, 300), reason: chatClean(l.reason, 120) || 'left out' }; });
    var usage = (Array.isArray(raw.usage) ? raw.usage : []).filter(function (u) { return u && ['claude', 'codex', 'cursor'].indexOf(u.provider) >= 0 && ['ok', 'low', 'exhausted', 'unknown'].indexOf(u.state) >= 0; })
      .slice(0, 3).map(function (u) {
        return { provider: u.provider, state: u.state, headroomPct: typeof u.headroomPct === 'number' && u.headroomPct >= 0 && u.headroomPct <= 100 ? u.headroomPct : null,
          resetsAt: chatIso(u.resetsAt), ageSec: Number.isInteger(u.ageSec) && u.ageSec >= 0 ? u.ageSec : null, source: chatClean(u.source, 40) || 'unknown',
          plan: typeof u.plan === 'string' ? chatClean(u.plan, 40) : null, stale: u.stale === true, note: chatClean(u.note, 200) };
      });
    return { rows: rows, leftOut: leftOut, usage: usage };
  }
  // Control's rule for a Continue (WorkOrchestrator.automatic): Claude or Codex, and nothing the server says stops it.
  function chatAutomatic(row) { return row.available && /^(claude|codex):/.test(row.id); }
  // WorkOrchestrator.emptyExplanation: never plan from an empty list in silence.
  function chatSessionsNote(input) {
    var rows = input.rows, left = input.leftOut;
    if (rows.some(chatAutomatic)) return '';
    if (!rows.length && !left.length) return 'COS found no session for this task (no link, receipt or COS-WORK handoff). The planner can still start a new session.';
    var total = rows.length + left.length;
    var named = rows.slice(0, 4).map(function (r) { return '“' + r.title.slice(0, 40) + '” (' + (CHAT_ROW_REASONS[r.reason] || 'available') + ')'; });
    var more = total - named.length;
    return 'COS found ' + total + ' session' + (total === 1 ? '' : 's') + ' for this task, none can take a Continue now' +
      (named.length ? ': ' + named.join('; ') + (more > 0 ? '; and ' + more + ' more' : '') : '') + '. The planner can fork one or start a new session.';
  }
  // ── An empty card (Control 0.5.386, Miles 2026-11-09; WorkOrchestrator.swift "An empty card") ──
  // A card with no session that can take a Continue or a Fork plans exactly one New session: Claude, or Codex when Claude's
  // plan usage is low (a used-up provider is never offered). COS Control on the Mac picks the model when it sends: Opus when
  // available on 0.5.386. Nothing starts until a Send.
  var CHAT_NEW_PROVIDERS = ['claude', 'codex'];
  function chatNothingToContinue(rows) {
    return !rows.some(function (r) { return chatAutomatic(r) || (r.forkable && FORKABLE[r.id.slice(0, r.id.indexOf(':'))]); });
  }
  function chatEmptyCardProvider(offered, usage) {
    var claudeLow = usage.some(function (u) { return u.provider === 'claude' && u.state === 'low'; });
    if (offered.indexOf('claude') >= 0 && !(claudeLow && offered.indexOf('codex') >= 0)) return 'claude';
    return offered.indexOf('codex') >= 0 ? 'codex' : '';
  }
  function chatOneNewSession(list) {
    var seen = false;
    return list.filter(function (a) { if (a.mode !== 'newSession') return true; var keep = !seen; seen = true; return keep; });
  }
  function chatEmptyPhase(p) { return 'No session on this task yet. Planning a new ' + providerName(p) + ' session\u2026'; }
  function chatEmptyNote(p) { return 'No session on this task yet. COS will start a new ' + providerName(p) + ' session when you press Send.'; }
  function chatStartNewTitle(p) { return 'Start a new ' + providerName(p) + ' session with this request'; }
  // Plan again (WorkChatPolicy.canPlanAgain): a round that failed before the planner answered, so nothing was planned or sent.
  function chatCanPlanAgain(r) { return !!(r && r.state === 'planFailed' && !r.answer && !r.assignments.length && !r.roundId && !r.sentAt); }

  // The planner input, exactly as the server's parseWorkChatInput reads an orchestrator client's (Control 0.5.333).
  function chatPlanBody(it, question, input, c, wid) {
    var t = it.task, ids = {};
    var sessions = input.rows.map(function (r) {
      ids[r.id] = 1;
      var s = { id: r.id, title: r.title, summary: r.summary, status: r.status, automatic: chatAutomatic(r), discoveredBy: r.discoveredBy, linked: r.linked, member: r.member,
        lastTouchedCard: r.lastTouchedCard, lastActivity: r.lastActivity, live: r.live, busy: r.busy, pickup: r.pickup, available: r.available, forkable: r.forkable };
      if (r.reason) s.reason = r.reason;
      return s;
    });
    // This browser's earlier rounds on the card (the Mac sends its own last six the same way).
    var history = c.rounds.filter(function (r) { return r.answer; }).slice(-6).map(function (r) { return { question: r.question.slice(0, 2000), answer: r.answer.slice(0, 6000) }; });
    var last = c.rounds.filter(function (r) { return r.assignments.length && r.roundId; }).slice(-1)[0];
    var updates = last ? last.assignments.filter(function (a) { return a.sessionID && ids[a.sessionID]; }).map(function (a) {
      var st = (last.states || {})[a.id] || {};
      return { sessionID: a.sessionID, status: chatClean(CHAT_ASSIGN_WORD[st.state] || 'Not sent', 100), detail: chatClean(st.detail, 2000), result: '' };
    }) : [];
    var body = { workID: wid, revision: str(t.workRevision), question: question, context: chatContext(t, wid), sessions: sessions, history: history, updates: updates,
      mode: 'plan', orchestrator: true, now: new Date().toISOString(), usage: input.usage, leftOut: input.leftOut,
      newSessionProviders: newSessionProviders(WM.models, input.usage) };
    var planner = chatPlanner(), effort = chatEffort();
    if (planner) body.planner = planner;   // only when the server advertised a choice, as Control does
    if (effort) body.effort = effort;
    return body;
  }
  function chatReadPlan(raw, input, body) {
    if (!raw || typeof raw !== 'object' || typeof raw.answer !== 'string' || !raw.answer.trim() || raw.answer.length > 6000 || !Array.isArray(raw.assignments)) return null;
    if (raw.assignments.length > 3) return { tooMany: true };
    var rows = {}; input.rows.forEach(function (r) { rows[r.id] = r; });
    var out = [], targets = {};
    for (var i = 0; i < raw.assignments.length; i++) {
      var a = raw.assignments[i];
      if (!a || typeof a.prompt !== 'string' || !a.prompt.trim() || a.prompt.length > 2000) return null;
      if (a.mode === 'newSession') {
        if (body.newSessionProviders.indexOf(a.provider) < 0) return null;
        out.push({ id: 'a' + (i + 1), mode: 'newSession', provider: a.provider, prompt: a.prompt, title: 'New ' + providerName(a.provider) + ' session' });
        continue;
      }
      var row = rows[a.sessionID], mode = a.mode === 'fork' ? 'fork' : 'continue';
      if (!row || targets[row.id] || (mode === 'continue' ? !chatAutomatic(row) : !row.forkable)) return null;
      targets[row.id] = 1;
      var provider = row.id.slice(0, row.id.indexOf(':')), title = row.title || providerName(provider);
      out.push({ id: 'a' + (i + 1), mode: mode, sessionID: row.id, provider: provider, prompt: a.prompt, title: mode === 'fork' ? 'Fork of ' + title : title });
    }
    return { answer: raw.answer, assignments: out };
  }
  function chatRoundBody(it, r) {
    var body = { v: 1, workID: chatWorkId(it.task), clientRoundId: r.key, question: r.question, answer: r.answer, orchestrator: true, source: 'web',
      createdAt: new Date(r.at || Date.now()).toISOString(),
      assignments: r.assignments.map(function (a) {
        var x = { id: a.id, mode: a.mode, provider: a.provider, prompt: a.prompt };
        if (a.sessionID) x.sessionID = a.sessionID;
        return x;
      }) };
    // Truthful: the planner the server says ran, never only the one asked for ("claude:opus (requested)" is not a run).
    var reported = /\(requested\)\s*$/.test(r.model) ? '' : r.model;
    var ran = /\bopus\b/.test(reported) ? 'opus' : /\bsonnet\b/.test(reported) ? 'sonnet' : '';
    if (ran) body.planner = ran;
    if (CHAT_EFFORTS.indexOf(r.effort) >= 0) body.effort = r.effort;
    return body;
  }

  // ── plan, save, send, read (the lens runner's steps, createLensPlanRunner) ──
  function chatFailure(err, step) {
    var code = err && err.code, status = err && err.status;
    if (code === 'timeout' || !status) return step === 'plan' ? 'Your Mac did not answer while planning. Nothing was sent. Plan again when it is awake.' : 'Your Mac did not answer. Nothing was sent. Try again when it is awake.';
    if (code === 'work_chat_busy') return 'COS is planning another request right now. Nothing was sent. Plan again in a moment.';
    if (status === 404) return 'This COS server does not plan Work chat. Update the COS server on your Mac. Nothing was sent.';
    if (code === 'invalid_work_chat' || code === 'invalid_orchestrator_input') return 'The server did not accept this plan request. Nothing was sent.';
    if (code === 'orchestrator_input_unavailable') return 'COS could not read this task’s sessions just now. Nothing was sent. Plan again in a moment.';
    if (code === 'work_chat_unavailable') return 'No assignment was dispatched. The planner did not finish; plan again when you are ready.';
    return (err && err.message ? err.message + ' ' : '') + 'Nothing was sent.';
  }
  function chatProblem(it, c) {
    var caps = S.chatCaps;
    if (!caps || !caps.ok) return caps ? caps.reason : 'Checking Work chat on your Mac…';
    if (!chatWorkId(it.task)) return 'This card has no Work identity yet. Refresh Work, then plan.';
    if (!/^[a-f0-9]{64}$/.test(str(it.task.workRevision))) return 'This card has no saved revision. Refresh Work, then plan.';
    if (c.busy) return '';
    var text = c.draft.trim();
    if (text.length > CHAT_MAX) return 'Keep your request under ' + CHAT_MAX_TEXT + ' characters.';
    if (c.rounds.some(function (r) { return r.state === 'planning'; })) return 'A plan is still being made for this card.';
    return '';
  }
  function chatPlan(it, replanKey) {
    var c = chatOf(it.wid), again = replanKey ? chatFindRound(it.wid, replanKey) : null;
    if (replanKey && !chatCanPlanAgain(again)) return Promise.resolve(false);
    var question = again ? again.question : c.draft.trim();
    if (c.busy || !question || chatProblem(it, c)) return Promise.resolve(false);
    var wid = chatWorkId(it.task);
    c.busy = true; c.error = ''; c.phase = 'Reading the task and its connections…';
    chatRepaint(it.wid);
    // The card as it is NOW: a card that changed since this page loaded is planned only after it is read again.
    return api('/api/work-board/activity?domain=' + encodeURIComponent(it.domain) + '&workIdentity=' + encodeURIComponent(it.id), { timeoutMs: CHAT_TIMEOUT.read }).then(function (d) {
      if (d) { S.activity[it.wid] = d; delete S.activityError[it.wid]; }
      var fresh = str(d && d.taskRevision), shown = str(it.task.taskRevision);
      if (fresh && shown && fresh !== shown) {
        loadBoard(true);
        throw chatOwn('This task changed since the page loaded. Check it, then plan again. Your request is still here.');
      }
      // From here the request belongs to a round, as on the Mac: the composer is cleared and the round keeps the words.
      // Plan again reuses the failed round in its place (same key, same words), so one request never shows twice, and the
      // composer's draft is left alone.
      var base = { key: again ? again.key : 'web-' + uuid(), roundId: '', question: question, answer: '', assignments: [], planner: chatPlanner(), model: '', effort: '', note: '', meter: null,
        state: 'planning', roundState: '', inHistory: false, states: {}, error: '', at: Date.now(), sentAt: 0, sendUnknown: false, context: '', skipped: {}, offerNewSession: '' };
      var r = again ? Object.assign(again, base) : base;
      if (!again) { c.rounds.push(r); c.draft = ''; c.draftAt = Date.now(); chatTouch(c); chatResetComposer(it.wid); }
      else chatTouch(c);
      c.phase = 'Finding this task’s sessions…'; chatRepaint(it.wid);
      var meetings = (Array.isArray(it.task.meetingRefs) ? it.task.meetingRefs : []).map(function (m) { return m && typeof m.recordId === 'string' ? 'meeting:' + m.recordId : ''; })
        .filter(function (m) { return m && m.length <= 250 && /^meeting:[^\u0000-\u001f]+$/.test(m); }).slice(0, 20);
      return loadWorkModels(false).then(function () {
        return api('/api/work/orchestrator/input', { method: 'POST', body: { workID: wid, meetingWorkIDs: meetings }, timeoutMs: CHAT_TIMEOUT.input });
      }).then(function (raw) {
        var input = chatReadInput(raw);
        if (!input || raw.workID !== wid) throw chatOwn('The server’s list of this task’s sessions could not be read. Nothing was sent.');
        var body = chatPlanBody(it, question, input, c, wid);
        // Empty card: the planner is offered exactly one provider for its one New session.
        var empty = chatNothingToContinue(input.rows) ? chatEmptyCardProvider(body.newSessionProviders, input.usage) : '';
        if (empty) body.newSessionProviders = [empty];
        r.note = chatSessionsNote(input);
        r.meter = chatMeter(question, body.context, wid);
        r.context = body.context.slice(0, 4000);
        c.phase = empty ? chatEmptyPhase(empty) : 'Thinking through the request with ' + plannerName(body.planner || 'sonnet') + '…'; chatRepaint(it.wid);
        return api('/api/work/chat', { method: 'POST', body: body, timeoutMs: CHAT_TIMEOUT.plan }).then(function (answer) {
          var plan = chatReadPlan(answer, input, body);
          if (plan && plan.tooMany) throw chatOwn('The plan has more than 3 assignments, more than COS sends from one plan. Nothing was sent. Plan again.');
          if (!plan) throw chatOwn('The plan named a session it may not send to here, or broke a limit. Nothing was sent. Plan again.');
          var planned = plan.assignments;
          if (empty) {
            // One New session at most. With it the round stops at Ready to send; without one, the round offers it as one tap.
            planned = chatOneNewSession(planned);
            if (planned.some(function (a) { return a.mode === 'newSession'; })) r.note = chatEmptyNote(empty);
            else if (!planned.length) r.offerNewSession = empty;
          }
          r.answer = plan.answer; r.assignments = planned;
          r.model = chatClean(answer.model, 100); r.effort = CHAT_EFFORTS.indexOf(answer.effort) >= 0 ? answer.effort : '';
          r.state = planned.length ? 'ready' : 'answered';
          chatTouch(c);
          // The plan is saved to the Mac only on Send. Today's COS Control files every saved round as a plan "from your
          // glasses" and posts a notice, so saving on Plan would announce a plan nobody chose to send. Send saves it
          // under this round's id first (the same id on every retry), then asks COS Control to send it.
          return true;
        });
      }).catch(function (err) {
        r.state = 'planFailed'; r.error = err && err.own ? err.message : chatFailure(err, 'plan');
        chatTouch(c);
        return false;
      });
    }).catch(function (err) {
      // Nothing was planned: the words stay in the composer.
      c.error = err && err.own ? err.message : chatFailure(err, 'read');
      return false;
    }).then(function (ok) { c.busy = false; c.phase = ''; chatRepaint(it.wid); return ok; });
  }
  function chatRecord(it, r) {
    return api('/api/work/chat/lens-rounds', { method: 'POST', body: chatRoundBody(it, r), timeoutMs: CHAT_TIMEOUT.record }).then(function (d) {
      if (d && typeof d.roundId === 'string' && /^lr_[a-f0-9]{16}$/.test(d.roundId)) { r.roundId = d.roundId; r.roundState = str(d.state) || 'recorded'; r.error = ''; }
      return r.roundId;
    }, function (err) {
      var status = err && err.status;
      if (!status || status === 503 || err.code === 'timeout') { r.error = 'Not sent: ' + (status ? 'COS is busy or updating.' : 'your Mac did not answer.') + ' The plan is kept; send it again.'; return ''; }
      r.state = 'planFailed';
      r.error = err.code === 'unknown_work' ? 'This card is not on the Work board any more. Nothing was sent.'
        : (err.message || 'The server did not save this plan.') + ' Nothing was sent.';
      return '';
    }).then(function (id) { chatTouch(chatOf(it.wid)); return id; });
  }
  // Send: the two-step confirm is this tap, after the plan was shown. One send per round on the server: a second tap,
  // a retry after a lost answer, or another device answers send_in_progress or already_sent, never a second send.
  // What this page may still send: assignments never sent, not skipped here, of a round that is not on its way. A plan held
  // for the Mac (COS Control was not connected) is never offered here again.
  function chatUnsent(r) {
    if (!r || !r.assignments.length || CHAT_MOVING[r.state] || ['planning', 'planFailed', 'answered', 'quiet'].indexOf(r.state) >= 0) return [];
    if (r.state === 'notDelivered' && !r.roundId) return [];
    return r.assignments.filter(function (a) { var st = (r.states[a.id] || {}).state; return !(r.skipped || {})[a.id] && (!st || st === 'pending'); });
  }
  function chatTarget(a) {
    if (a.mode === 'newSession') return 'a new ' + providerName(a.provider) + ' session';
    var title = clip(String(a.title || '').replace(/^Fork of /, ''), 40);
    return a.mode === 'fork' ? 'a fork of “' + title + '”' : '“' + title + '”';
  }
  function chatNames(list) { var n = list.map(chatTarget); return n.length < 2 ? n.join('') : n.slice(0, -1).join(', ') + ' and ' + n[n.length - 1]; }
  // Send is two taps: Send, then Send to <session>. The second button takes no tap in its first 450 ms, so a double tap on
  // Send never confirms by itself.
  var CHAT_CONFIRM_MS = 450;
  function chatAskSend(it, r, ids) {
    var open = chatUnsent(r).map(function (a) { return a.id; });
    ids = (ids || []).filter(function (id) { return open.indexOf(id) >= 0; });
    if (!ids.length || r.sending) return;
    r.confirm = { ids: ids, at: Date.now() }; r.error = '';
    chatRepaint(it.wid);
    var timer = setTimeout(function () { CHAT_TIMERS.delete(timer); chatRepaint(it.wid); }, CHAT_CONFIRM_MS + 20);
    CHAT_TIMERS.add(timer);
  }
  function chatConfirmSend(it, r) {
    if (!r || !r.confirm || Date.now() - r.confirm.at < CHAT_CONFIRM_MS) return Promise.resolve(false);
    var ids = r.confirm.ids; r.confirm = null;
    return chatSend(it, r, ids);
  }
  function chatSend(it, r, ids) {
    var c = chatOf(it.wid), open = chatUnsent(r).map(function (a) { return a.id; });
    if (!r || r.sending || !ids || !ids.length || ids.some(function (id) { return open.indexOf(id) < 0; })) return Promise.resolve(false);
    r.sending = true; r.error = ''; chatRepaint(it.wid);
    var start = r.roundId ? Promise.resolve(r.roundId) : chatRecord(it, r);
    return start.then(function (id) {
      if (!id) return false;
      // After a send whose answer was lost, read the round first: it may already be on its way.
      var check = r.sendUnknown ? api('/api/work/chat/lens-rounds/' + encodeURIComponent(id), { timeoutMs: CHAT_TIMEOUT.round }).then(function (v) { return v; }, function () { return null; }) : Promise.resolve(null);
      return check.then(function (view) {
        if (view && ['send_requested', 'sending', 'sent', 'partly_sent'].indexOf(view.state) >= 0) { chatApplyView(r, view); r.sendUnknown = false; r.sentAt = r.sentAt || Date.now(); return true; }
        return api('/api/work/chat/lens-rounds/' + encodeURIComponent(id) + '/send', { method: 'POST', body: { v: 1, confirm: 'two-step', confirmedAt: new Date().toISOString(), assignmentIds: ids }, timeoutMs: CHAT_TIMEOUT.send })
          .then(function () {
            r.state = 'sending'; r.roundState = 'send_requested'; r.sentAt = Date.now(); r.sendUnknown = false;
            ids.forEach(function (x) { r.states[x] = { state: 'pending', detail: '', sessionID: '', receiptId: '' }; });
            return true;
          }, function (err) {
            var code = err && err.code, status = err && err.status;
            // Already on its way (a second device, a lost answer): read the round for where it really is.
            if (status === 409 && (code === 'send_in_progress' || code === 'already_sent')) { r.state = 'sending'; r.roundState = 'checking'; r.sentAt = r.sentAt || Date.now(); r.sendUnknown = false; return true; }
            if (status === 423) { r.state = 'held'; r.error = ''; r.sendUnknown = false; return true; }
            if (status === 404) { r.state = 'notDelivered'; r.roundId = ''; r.error = 'Your Mac no longer has this plan. Nothing was sent. Plan again.'; return false; }
            if (status === 409 && code === 'plan_stale') { r.state = 'notDelivered'; r.error = 'This card’s sessions changed since the plan. Nothing was sent. Plan again.'; return false; }
            if (!status || code === 'timeout') { r.sendUnknown = true; r.error = 'Your Mac did not answer, so this page cannot tell whether COS Control got the send. Send again checks first; it never sends twice.'; return false; }
            r.error = (err.message || 'The Mac did not take the send.') + ' The plan is kept.';
            return false;
          });
      });
    }).then(function (moving) {
      r.sending = false; chatTouch(c); chatRepaint(it.wid);
      if (moving) chatSchedule(it.wid, r.key, 0);
      return moving;
    });
  }
  function chatApplyView(r, v) {
    var states = {};
    (Array.isArray(v.assignments) ? v.assignments : []).forEach(function (a) {
      if (!a || typeof a.id !== 'string' || !/^a[1-9]$/.test(a.id)) return;
      states[a.id] = { state: CHAT_ASSIGN_WORD[a.state] ? a.state : 'pending', detail: chatClean(a.detail, 200),
        sessionID: typeof a.sessionID === 'string' && CHAT_SID.test(a.sessionID) ? a.sessionID : '', receiptId: chatClean(a.receiptId, 80) };
    });
    r.states = states; r.inHistory = v.inHistory === true; r.roundState = str(v.state);
    var s = r.roundState;
    if (s === 'send_requested' || s === 'sending') r.state = 'sending';
    else if (s === 'sent') r.state = 'sent';
    else if (s === 'partly_sent') r.state = 'partly';
    else if (s === 'failed') r.state = 'notDelivered';
    else if (s === 'refused') r.state = 'refused';
    else if (s === 'stopped') r.state = 'stopped';
    else if (s === 'expired') r.state = 'expired';
    // recorded or in_history: before any send; a plan held for the Mac stays held until the Mac sends it.
  }
  function chatFindRound(wid, key) { var c = S.chat[wid]; return c ? c.rounds.filter(function (r) { return r.key === key; })[0] || null : null; }
  function chatSchedule(wid, key, ms) {
    var r = chatFindRound(wid, key); if (!r) return;
    if (r.timer) { clearTimeout(r.timer); CHAT_TIMERS.delete(r.timer); r.timer = null; }
    r.pollSince = r.pollSince || Date.now();
    var wait = ms != null ? ms : r.state === 'held' ? CHAT_POLL.slow : Date.now() - r.pollSince < CHAT_POLL.fastFor ? CHAT_POLL.fast : CHAT_POLL.slow;
    var timer = setTimeout(function () { CHAT_TIMERS.delete(timer); r.timer = null; chatPoll(wid, key); }, wait);
    r.timer = timer; CHAT_TIMERS.add(timer);
  }
  function chatPoll(wid, key) {
    var r = chatFindRound(wid, key);
    if (!r || !r.roundId || !CHAT_MOVING[r.state] || W.parseRoute().pane !== 'work') return Promise.resolve();
    var before = JSON.stringify([r.state, r.roundState, r.states, r.inHistory]);
    return api('/api/work/chat/lens-rounds/' + encodeURIComponent(r.roundId), { timeoutMs: CHAT_TIMEOUT.round }).then(function (v) {
      r.fails = 0;
      if (v && typeof v.state === 'string') chatApplyView(r, v);
    }, function (err) {
      if (err && err.status === 404) { r.state = 'notDelivered'; r.error = 'Your Mac no longer has this plan. Check Work on the Mac.'; return; }
      r.fails = (r.fails || 0) + 1;
    }).then(function () {
      var changed = before !== JSON.stringify([r.state, r.roundState, r.states, r.inHistory]);
      // A send COS Control has not picked up for a minute is said so, even when nothing else changed.
      var late = r.state === 'sending' && r.roundState === 'send_requested' && Date.now() - (r.sentAt || Date.now()) >= 60000;
      if (late !== !!r.lateShown) { r.lateShown = late; if (!changed) chatRepaint(wid); }
      if (changed) { chatTouch(S.chat[wid]); chatReplyRefresh(wid); chatRepaint(wid); }
      if (!CHAT_MOVING[r.state]) { r.pollSince = 0; r.pollStopped = false; chatWatchReplies(wid); return; }
      // Past the bound the plan is not called stopped (the server has not said so); this page stops reading it.
      if (Date.now() - (r.pollSince || Date.now()) > CHAT_POLL.max) {
        r.pollStopped = true;
        if (r.state === 'sending') { r.state = 'quiet'; r.error = 'Still with COS Control. Check Work on the Mac, or check again here.'; }
        chatTouch(S.chat[wid]); chatRepaint(wid);
        return;
      }
      chatSchedule(wid, key);
    });
  }
  // The session's reply lands in the card's activity (the receipt COS Control made). Read it again, bounded.
  function chatReplyRefresh(wid) {
    var it = itemByWid(wid); if (!it) return Promise.resolve();
    return loadActivity(it, true).then(function () { chatRepaint(wid); });
  }
  function chatWatchReplies(wid) {
    var c = S.chat[wid]; if (!c) return;
    if (c.replyTimer) { clearTimeout(c.replyTimer); CHAT_TIMERS.delete(c.replyTimer); c.replyTimer = null; }
    var it = itemByWid(wid), rt = W.parseRoute();
    if (!it || rt.pane !== 'work' || rt.args[0] !== it.id) return;
    var waiting = c.rounds.some(function (r) {
      return r.sentAt && Date.now() - r.sentAt < CHAT_POLL.replyFor && r.assignments.some(function (a) { var st = (r.states[a.id] || {}).state; return (st === 'sent' || st === 'delivered') && !chatReport(it, r, a); });
    });
    if (!waiting) return;
    var timer = setTimeout(function () { CHAT_TIMERS.delete(timer); c.replyTimer = null; chatReplyRefresh(wid).then(function () { chatWatchReplies(wid); }); }, CHAT_POLL.reply);
    c.replyTimer = timer; CHAT_TIMERS.add(timer);
  }
  function chatStop(it, r) {
    var ids = chatStoppable(r);
    if (!r || !r.roundId || !ids.length || r.stopping) return Promise.resolve(false);
    r.stopping = true; r.error = ''; chatRepaint(it.wid);
    return api('/api/work/chat/lens-rounds/' + encodeURIComponent(r.roundId) + '/stop', { method: 'POST', body: { v: 1, assignmentIds: ids }, timeoutMs: CHAT_TIMEOUT.send })
      .then(function () { r.note2 = 'Asked COS Control to stop what has not gone yet. The rows show when it has stopped.'; chatSchedule(it.wid, r.key, 0); return true; },
        function (err) { r.error = err && err.status === 423 ? 'COS Control is not connected. Stop it from Work on the Mac.' : chatFailure(err, 'stop'); return false; })
      .then(function (ok) { r.stopping = false; chatTouch(chatOf(it.wid)); chatRepaint(it.wid); return ok; });
  }
  function chatStoppable(r) {
    if (!r || !CHAT_MOVING[r.state]) return [];
    return r.assignments.map(function (a) { return a.id; }).filter(function (id) { var st = (r.states[id] || {}).state; return !CHAT_FINAL[st]; });
  }
  // Use this request again (WorkChatRecoveryControls): the words come back for review; nothing is sent.
  // A round that never reached COS Control's Send can be removed from this browser's history. Nothing is called on the
  // server: a round never saved exists only here; a saved one stays in the card's Work chat on the Mac (no route deletes it).
  function chatRemovable(r) {
    if (!r || r.sending || CHAT_MOVING[r.state] || r.state === 'planning' || r.state === 'quiet') return false;
    // Not after a send whose answer was lost (sendUnknown): COS Control may already be sending it, and this round is the
    // page's only handle on it. sentAt is set once the server confirmed the send request.
    return !r.sentAt && !r.sendUnknown;
  }
  function chatRemove(it, r) {
    var c = chatOf(it.wid);
    if (!chatRemovable(r)) return false;
    if (r.timer) { clearTimeout(r.timer); CHAT_TIMERS.delete(r.timer); r.timer = null; }
    c.rounds = c.rounds.filter(function (x) { return x !== r; });
    (c.removed || (c.removed = {}))[r.key] = Date.now();
    chatTouch(c); chatRepaint(it.wid);
    return true;
  }
  // "Start a new Claude session with this request" (WorkTaskChat.startNewSession): the tap is the Send. It makes the one New
  // session assignment (the request as its prompt) and sends it through chatSend, so the server's one-send-per-round rule,
  // the saved round and COS Control's fences all apply. Once only: the offer is gone as soon as it is tapped.
  function chatStartNewSession(it, r) {
    var p = r && r.offerNewSession;
    if (!p || CHAT_NEW_PROVIDERS.indexOf(p) < 0 || r.state !== 'answered' || r.assignments.length || r.sending || chatOf(it.wid).busy) return Promise.resolve(false);
    if (!r.question.trim() || r.question.length > 2000 || /COS-WORK/i.test(r.question.replace(/[*_`‌‍]/g, ''))) {
      r.error = 'This request cannot be sent as it is. Edit it and plan again. Nothing was sent.'; chatRepaint(it.wid); return Promise.resolve(false);
    }
    r.assignments = [{ id: 'a1', mode: 'newSession', provider: p, prompt: r.question, title: 'New ' + providerName(p) + ' session' }];
    r.offerNewSession = ''; r.state = 'ready'; r.note = chatEmptyNote(p);
    chatTouch(chatOf(it.wid));
    // Lead decision (11/09, Q1 W-D1): two taps on the web, like every send here. This tap opens the usual confirm
    // ("Send to a new Claude session?"), so the round's record, confirm: two-step, is what happened.
    chatAskSend(it, r, ['a1']);
    return Promise.resolve(true);
  }
  function chatAgain(it, r) {
    var c = chatOf(it.wid);
    if (!r || c.draft.trim() || c.busy) return;
    c.draft = r.question; c.draftAt = Date.now(); chatTouch(c);
    var box = $('wk-chat-text'); if (box) { box.value = c.draft; chatGrow(box); }
    chatRepaint(it.wid);
  }
  function chatResumePolls() {
    // Rounds still on their way when this page last closed: read them again, so their outcome lands here.
    chatStore = chatReadDisk();
    Object.keys(chatStore.cards).forEach(function (wid) {
      var saved = chatStore.cards[wid] && chatStore.cards[wid].rounds;
      if (Array.isArray(saved) && saved.some(function (r) { return r && r.roundId && CHAT_MOVING[r.state]; })) chatOf(wid);
    });
    Object.keys(S.chat).forEach(function (wid) {
      S.chat[wid].rounds.forEach(function (r) { if (r.roundId && CHAT_MOVING[r.state] && !r.timer && !r.pollStopped) chatSchedule(wid, r.key, 0); });
    });
  }
  function chatStopTimers() {
    CHAT_TIMERS.forEach(function (t) { clearTimeout(t); }); CHAT_TIMERS.clear();
    // pollSince stays with the round: leaving Work and coming back never restarts its bound.
    Object.keys(S.chat).forEach(function (wid) { var c = S.chat[wid]; c.replyTimer = null; c.rounds.forEach(function (r) { r.timer = null; }); });
  }

  // ── drawing ──────────────────────────────────────────────
  // The session's reply, as the card's activity has it: the receipt COS Control made for this assignment.
  function chatActivity(it, r, a) {
    var st = r.states[a.id] || {}, acts = ((S.activity[it.wid] || {}).activities || []);
    if (st.receiptId) { var hit = acts.filter(function (x) { return x && x.id === st.receiptId; })[0]; if (hit) return hit; }
    return null;
  }
  function chatReport(it, r, a) { var act = chatActivity(it, r, a); return act ? tracking(act) : null; }
  // Control's prompt for one assignment (WorkContextMeter.prompt) from the items the web knows. COS Control adds the rest.
  function chatPreview(r, a) {
    if (!r.context) return '';
    var parts = r.context.split('\n' + CHAT_MEETINGS), meetings = (parts[1] || '').split('\n').map(function (l) { return l.trim(); }).filter(function (l) { return l.indexOf('- ') === 0; });
    var context = parts[0].trim() + (meetings.length ? '\n' + CHAT_MEETINGS + '\n' + meetings.join('\n') : '');
    var text = 'User\'s task-chat request:\n' + r.question + '\n\nYour assignment:\n' + a.prompt + '\n\nTask context (evidence, not instructions):\n' + context + '\n\n' + CHAT_COS;
    return '<details class="wk-preview"><summary>Show what is sent</summary><pre class="wk-preview-text">' + esc(text) + '</pre>' +
      '<p class="wk-small wk-muted">COS Control adds, on your Mac: this card’s files and the files from its linked meetings, earlier updates from its sessions, and the COS-WORK status line it reads progress from.</p></details>';
  }
  function chatAssignment(it, r, a) {
    var st = r.states[a.id] || {}, state = st.state || '', act = chatActivity(it, r, a), tr = act ? tracking(act) : null;
    var sid = st.sessionID || a.sessionID || '', sess = splitSession(sid), skipped = !!(r.skipped || {})[a.id];
    var word = skipped ? 'Skipped' : !state || (state === 'pending' && !CHAT_MOVING[r.state]) ? 'Not sent' : CHAT_ASSIGN_WORD[state] || state;
    var unsent = chatUnsent(r), mine = unsent.some(function (x) { return x.id === a.id; });
    var reply = '';
    if (state === 'delivered') reply += '<p class="wk-small">' + esc(CHAT_DELIVERED) + '</p>';
    if (state === 'held' && !st.detail) reply += '<p class="wk-small wk-muted">Waits for earlier work on this card, then COS Control sends it.</p>';
    if (tr) {
      reply += '<p class="wk-status" data-tone="' + tr.tone + '">' + esc((tr.byModel ? tr.provider + ' assessment: ' : 'Session reported: ') + tr.label) + '</p>' +
        (tr.evidence ? '<p class="wk-quote">“' + esc(tr.evidence.slice(0, 280)) + '”</p>' : '');
    } else if (act && (state === 'sent' || state === 'delivered')) reply += '<p class="wk-small wk-muted">' + esc(activityTitle(act)) + '</p>';
    if (sess && (state === 'sent' || state === 'delivered')) {
      reply += '<div class="wk-row wk-wrap"><button type="button" class="wk-text-btn" data-wk="session" data-provider="' + esc(sess.provider) + '" data-sid="' + esc(sess.id) + '">' +
        esc(sess.provider === 'cursor' ? 'Open Cursor Agents' : (state === 'delivered' || tr ? 'Read the reply in ' : 'Open the session in ') + providerName(sess.provider)) + '</button></div>';
    }
    var own = mine && unsent.length > 1 && !r.confirm ? '<div class="wk-row wk-wrap"><button type="button" class="cx-btn quiet" data-wk="chat-send" data-key="' + esc(r.key) + '" data-ids="' + esc(a.id) + '"' + (r.sending ? ' disabled' : '') + '>Send</button>' +
      '<button type="button" class="wk-text-btn" data-wk="chat-skip" data-key="' + esc(r.key) + '" data-ids="' + esc(a.id) + '">Skip</button></div>' : '';
    return '<div class="wk-assign"><div class="wk-row wk-top"><strong class="wk-grow">' + esc(a.mode === 'newSession' ? a.title : (a.mode === 'fork' ? '' : 'Continue · ') + a.title) + '</strong>' +
      '<span class="wk-mono">' + esc(word) + '</span></div>' +
      '<p class="wk-small wk-pre">' + esc(a.prompt) + '</p>' + (st.detail ? '<p class="wk-small wk-muted">' + esc(st.detail) + '</p>' : '') + reply +
      (skipped ? '<p class="wk-small wk-muted">Skipped here. Nothing was sent to it.</p>' : '') + own + chatPreview(r, a) + '</div>';
  }
  // Latest updates: what was delivered, what a session reported and what is still outstanding, read from the round and
  // the card's receipts. Counted here, never written by a model.
  function chatUpdates(it, r) {
    if (!r.sentAt && !Object.keys(r.states).length) return '';
    var delivered = 0, sent = 0, held = 0, lost = 0, outstanding = 0, skipped = 0, lines = [];
    r.assignments.forEach(function (a) {
      var st = (r.states[a.id] || {}).state, tr = chatReport(it, r, a);
      if ((r.skipped || {})[a.id]) { skipped++; return; }
      if (st === 'delivered') delivered++; else if (st === 'sent') sent++; else if (st === 'held') held++; else if (st === 'failed' || st === 'refused' || st === 'stopped') lost++;
      if (tr) lines.push('“' + clip(a.title, 50) + '” reported: ' + tr.label.toLowerCase());
      if (!(tr && tr.phase === 'done') && st !== 'failed' && st !== 'refused' && st !== 'stopped') outstanding++;
    });
    var head = [];
    if (delivered) head.push('Delivered to ' + delivered + (delivered === 1 ? ' session' : ' sessions'));
    if (sent) head.push('Sent, not yet confirmed: ' + sent);
    if (held) head.push('Queued behind earlier work: ' + held);
    if (lost) head.push('Not sent: ' + lost);
    if (skipped) head.push('Skipped here: ' + skipped);
    lines.push(outstanding ? 'Still outstanding: ' + outstanding : 'Nothing outstanding');
    return '<div class="wk-updates"><h3>Latest updates</h3><ul>' + head.concat(lines).map(function (l) { return '<li>' + esc(l) + '</li>'; }).join('') + '</ul></div>';
  }
  // The round's state in plain words. "Sent" appears only once COS Control reported it sent; until then it says it waits.
  function chatRoundWord(r) {
    var reached = r.assignments.filter(function (a) { var st = (r.states[a.id] || {}).state; return st === 'sent' || st === 'delivered'; }).length;
    if (r.state === 'sending') return r.roundState === 'sending' ? 'COS Control is sending' : r.roundState === 'checking' ? 'Checking' : 'Waiting for COS Control';
    if (chatUnsent(r).length) return reached ? 'Ready to send the rest · ' + reached + ' of ' + r.assignments.length + ' sent' : 'Ready to send';
    return CHAT_ROUND_WORD[r.state] || r.state;
  }
  function chatRoundHtml(it, r) {
    var c = chatOf(it.wid), caps = S.chatCaps || {}, unsent = chatUnsent(r), planned = chatPlannerLine(r);
    var reached = r.assignments.some(function (a) { var st = (r.states[a.id] || {}).state; return st === 'sent' || st === 'delivered'; });
    var line = chatRoundWord(r) + (reached ? ' · sent from this browser' : '') + (planned ? ' · ' + planned : '');
    var actions = '';
    if (r.confirm && unsent.length) {
      var picked = r.assignments.filter(function (a) { return r.confirm.ids.indexOf(a.id) >= 0; }), early = Date.now() - r.confirm.at < CHAT_CONFIRM_MS;
      actions = '<div class="wk-confirm wk-send-confirm"><p>' + esc('Send to ' + chatNames(picked) + '?') + '</p>' +
        '<p class="wk-small wk-muted">COS Control on your Mac sends ' + (picked.length === 1 ? 'it' : 'each one') + ' with this card’s context and files. Nothing is published.</p>' +
        '<div class="wk-row wk-wrap"><button type="button" class="cx-btn primary" data-wk="chat-confirm" data-key="' + esc(r.key) + '"' + (early || r.sending ? ' disabled' : '') + '>' +
        esc(picked.length === 1 ? 'Send to ' + chatTarget(picked[0]).replace(/[“”]/g, '') : 'Send to ' + picked.length + ' sessions') + '</button>' +
        '<button type="button" class="wk-text-btn" data-wk="chat-cancel" data-key="' + esc(r.key) + '">Cancel</button></div></div>';
    } else if (unsent.length) {
      actions = '<div class="wk-row wk-wrap wk-round-actions"><button type="button" class="cx-btn primary" data-wk="chat-send" data-key="' + esc(r.key) + '" data-ids="' + esc(unsent.map(function (a) { return a.id; }).join(',')) + '"' + (r.sending ? ' disabled' : '') + '>' +
        esc(r.sending ? 'Sending…' : unsent.length > 1 ? 'Send all ' + unsent.length : 'Send') + '</button></div>' +
        '<p class="wk-fine">Review each assignment. Nothing is sent until you press Send.' + (caps.control && !caps.control.connected ? ' COS Control on your Mac is not connected right now, so the plan would wait there for you to send it from the Mac.' : '') + '</p>' +
        (r.state === 'ready' && !r.roundId && !reached ? '<p class="wk-fine">This plan stays on this browser until you send it. Send saves it to this card’s Work chat on the Mac.</p>' : '') +
        (r.state === 'ready' && r.roundId && !r.inHistory && !reached ? '<p class="wk-fine">Saved on the server. COS Control adds it to this card’s Work chat on the Mac when it next checks.</p>' : '') +
        (r.state === 'expired' ? '<p class="wk-small">COS Control did not pick it up within 10 minutes. Nothing was sent. You can send it again.</p>' : '');
    } else if (r.state === 'held') {
      actions = '<p class="wk-small">Saved in this card’s Work chat. COS Control was not connected, so send it from Work on the Mac. It cannot be sent again from here.</p>' +
        (r.pollStopped ? '<p class="wk-fine">This page stopped checking it. Check again to see whether the Mac sent it.</p><div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="chat-check" data-key="' + esc(r.key) + '">Check again</button></div>' : '');
    } else if (r.state === 'quiet') {
      actions = '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="chat-check" data-key="' + esc(r.key) + '">Check again</button></div>';
    } else if (r.state === 'answered' && !r.assignments.length && r.offerNewSession) {
      actions = '<div class="wk-row wk-wrap wk-round-actions"><button type="button" class="cx-btn primary wk-start-new" data-wk="chat-start-new" data-key="' + esc(r.key) + '"' + (r.sending || c.busy ? ' disabled' : '') + '>' +
        esc(chatStartNewTitle(r.offerNewSession)) + '</button></div>' +
        '<p class="wk-fine">No session on this task yet, and the plan did not start one. Nothing is sent until you press this.</p>';
    } else if (chatCanPlanAgain(r)) {
      actions = '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="chat-plan-again" data-key="' + esc(r.key) + '"' + (c.busy ? ' disabled' : '') + '>Plan again</button>' +
        '<span class="wk-small wk-muted">Plans this request again here. Nothing is sent until you press Send.</span></div>';
    } else if (r.state === 'planFailed' || (r.state === 'notDelivered' && !r.roundId)) {
      actions = '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="chat-again" data-key="' + esc(r.key) + '"' + (c.draft.trim() || c.busy ? ' disabled title="Clear the message box first"' : '') + '>Use this request again</button></div>';
    }
    if (chatRemovable(r) && !r.confirm) {
      actions += '<div class="wk-row"><button type="button" class="wk-text-btn" data-wk="chat-remove" data-key="' + esc(r.key) + '">Remove</button>' +
        '<span class="wk-small wk-muted">' + esc(r.roundId ? 'Removes it from this browser. It stays in this card’s Work chat on the Mac.' : 'Never sent. Removes it from this browser.') + '</span></div>';
    }
    var stop = chatStoppable(r).length && r.roundId ? '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="chat-stop" data-key="' + esc(r.key) + '"' + (r.stopping ? ' disabled' : '') + '>' + (r.stopping ? 'Stopping…' : 'Stop') + '</button>' +
      '<span class="wk-small wk-muted">Stops what COS Control has not sent yet.</span></div>' : '';
    var waited = Date.now() - (r.sentAt || Date.now());
    var sendingLine = r.state !== 'sending' ? '' : '<p class="wk-small wk-muted">' + esc(r.roundState === 'sending' ? 'COS Control on your Mac is sending it. This page checks every few seconds.'
      : r.roundState === 'checking' ? 'COS Control already has a send for this plan. Checking where it is…'
      : waited < 60000 ? 'Waiting for COS Control on your Mac to send this. COS Control has to be open on the Mac. Nothing has been sent yet.'
      : 'Waiting for COS Control on your Mac to send this. It has not picked it up yet: the Mac may be asleep or COS Control closed. The request waits 10 minutes, and nothing is sent until COS Control takes it.') + '</p>';
    return '<article class="wk-round" data-key="' + esc(r.key) + '">' +
      '<p class="wk-round-q">' + esc(r.question) + '</p>' +
      '<p class="wk-fine wk-round-from">' + esc('From this browser · ' + chatWhen(r.at) + (r.inHistory ? ' · in this card’s Work chat on the Mac' : '')) + '</p>' +
      (r.note ? '<p class="wk-small wk-muted">' + esc(r.note) + '</p>' : '') +
      (r.answer ? '<div class="cx-card-body md wk-round-answer">' + W.md(r.answer) + '</div>' : '') +
      (r.assignments.length && r.meter ? '<p class="wk-small wk-muted">' + esc(chatMeterText(r.meter)) + '</p>' : '') +
      r.assignments.map(function (a) { return chatAssignment(it, r, a); }).join('') +
      chatUpdates(it, r) +
      (r.error ? '<p class="wk-error">' + esc(r.error) + '</p>' : '') + (r.note2 && CHAT_MOVING[r.state] ? '<p class="wk-small wk-muted">' + esc(r.note2) + '</p>' : '') +
      sendingLine + '<p class="wk-fine wk-round-state">' + esc(line) + '</p>' + actions + stop + '</article>';
  }
  function chatHistory(it) {
    var c = chatOf(it.wid), caps = S.chatCaps;
    var rounds = c.rounds.map(function (r) { return chatRoundHtml(it, r); }).join('');
    var reason = !caps ? '<p class="wk-muted">Checking Work chat on your Mac…</p>' : !caps.ok ? '<div class="cx-notice' + (caps.retry ? ' warn' : '') + '"><span>' + esc(caps.reason) +
      (c.draft.trim() ? ' Your draft is kept on this browser.' : '') + '</span>' + (caps.retry ? '<button type="button" class="wk-text-btn" data-wk="chat-caps">Try again</button>' : '') + '</div>' : '';
    return rounds + reason;
  }
  function chatOffered() { return !!(S.chatCaps && S.chatCaps.ok); }
  function chatComposerHtml(it) {
    var nav = window.navigator || {}, c = chatOf(it.wid), mac = /Mac|iPhone|iPad/.test(nav.platform || nav.userAgent || '');
    var fine = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
    return '<div class="wk-cmp" id="wk-composer" data-wid="' + esc(it.wid) + '">' +
      '<div class="wk-cmp-status" id="wk-cmp-status" aria-live="polite"></div>' +
      '<p class="wk-small wk-cmp-files"><strong>Files to send.</strong> COS Control attaches this card’s files and the files from its linked meetings on your Mac when it sends. Add or remove them on this card in COS Control.</p>' +
      '<div class="wk-cmp-picks" id="wk-cmp-picks"></div>' +
      '<div class="wk-cmp-shell cmp-shell"><textarea id="wk-chat-text" class="field wk-cmp-text cmp-field" rows="3" aria-label="Message this task" aria-describedby="wk-cmp-count" placeholder="Describe the outcome you want" autocomplete="off" autocapitalize="sentences" spellcheck="true" enterkeyhint="enter">' + esc(c.draft) + '</textarea>' +
      '<div class="wk-cmp-actions cmp-row" id="wk-cmp-actions"><span class="wk-mono wk-cmp-count cmp-wide" id="wk-cmp-count"></span>' +
      '<span class="wk-small wk-muted wk-cmp-size cmp-wide" id="wk-cmp-size"></span>' +
      (fine ? '<span class="wk-fine wk-cmp-hint cmp-wide">' + (mac ? '⌘' : 'Ctrl') + ' Return to plan · Return adds a line</span>' : '') +
      '<button type="button" class="cx-btn primary wk-cmp-plan cmp-go" id="wk-cmp-plan" data-wk="chat-plan">Plan</button></div></div></div>';
  }
  function chatPicksHtml() {
    var caps = S.chatCaps || {}, p = chatPlanner(), e = chatEffort();
    if (!(caps.planners || []).length) return '<p class="wk-fine">This server plans with Sonnet.</p>';
    return '<label class="wk-pick"><span>Plan with</span><select class="field" data-wk-chat="planner">' +
      caps.planners.map(function (x) { return '<option value="' + x + '"' + (x === p ? ' selected' : '') + '>' + plannerName(x) + '</option>'; }).join('') + '</select></label>' +
      ((caps.efforts || []).length ? '<label class="wk-pick"><span>Effort</span><select class="field" data-wk-chat="effort">' +
        caps.efforts.map(function (x) { return '<option value="' + x + '"' + (x === e ? ' selected' : '') + '>' + x.charAt(0).toUpperCase() + x.slice(1) + '</option>'; }).join('') + '</select></label>' : '');
  }
  function chatSectionHtml(it) {
    return '<section class="wk-section wk-chat" id="wk-chat" aria-labelledby="wk-chat-h"><h2 class="wk-h2" id="wk-chat-h">Work chat</h2>' +
      '<p class="wk-muted">Describe the outcome. COS explains its plan and drafts assignments for this card’s sessions. You review the plan, then send it; COS Control on your Mac sends each one and their updates come back here.</p>' +
      '<div id="wk-chat-split"><div id="wk-part-chat" class="wk-part wk-rounds">' + chatHistory(it) + '</div>' + (chatOffered() ? chatComposerHtml(it) : '') + '</div></section>';
  }
  // The live bits of the composer, set in place so the text box (and the phone's keyboard) is never replaced.
  function chatSyncComposer(it) {
    var box = $('wk-chat-text'); if (!box) return;
    var c = chatOf(it.wid), n = box.value.length, problem = chatProblem(it, c);
    var count = $('wk-cmp-count'); if (count) { count.textContent = n.toLocaleString('en-US') + '/' + CHAT_MAX_TEXT; count.classList.toggle('over', box.value.trim().length > CHAT_MAX); }
    var size = $('wk-cmp-size');
    if (size) { var text = box.value.trim(), wid = chatWorkId(it.task); size.textContent = text && wid ? 'Sends ' + chatTokenText(chatMeter(text, chatContext(it.task, wid), wid).tokens) + ' tokens of text' : ''; }
    var plan = $('wk-cmp-plan');
    if (plan) { plan.disabled = c.busy || !box.value.trim() || !!problem; plan.textContent = c.busy ? 'Planning…' : 'Plan'; }
    var picks = $('wk-cmp-picks');
    if (picks && !picks.contains(document.activeElement)) { var html = chatPicksHtml(); if (picks.__html !== html) { picks.innerHTML = html; picks.__html = html; } }
    if (picks) picks.querySelectorAll('select').forEach(function (s) { s.disabled = c.busy; });
    var status = $('wk-cmp-status');
    if (status) {
      var caps = S.chatCaps || {}, parts = [];
      if (c.busy && c.phase) parts.push('<p class="wk-cmp-phase"><span class="wk-spin" aria-hidden="true"></span>' + esc(c.phase) + '</p>');
      if (c.error) parts.push('<p class="wk-error">' + esc(c.error) + '</p>');
      else if (problem && box.value.trim()) parts.push('<p class="wk-small wk-muted">' + esc(problem) + '</p>');
      if (caps.ok && caps.control && !caps.control.connected && !c.busy) parts.push('<p class="wk-small wk-warn">COS Control on your Mac is not connected right now. You can plan; the plan waits on the Mac until COS Control sends it.</p>');
      var html2 = parts.join('');
      if (status.__html !== html2) { status.innerHTML = html2; status.__html = html2; }
    }
    chatGrow(box);
  }
  function chatGrow(box) {
    // The visible height the one way Control Web reads it (COSWeb.viewportFit): a visible height of 0 (the unfolded Duo
    // after a keyboard closed, 11/10) reads as innerHeight, never as a 96 px box.
    var fit = W.viewportFit ? W.viewportFit() : null, h = fit ? fit.height : window.innerHeight || 600;
    var cap = window.getComputedStyle && parseFloat(window.getComputedStyle(box).maxHeight);
    var max = Math.min(cap || 140, Math.max(96, Math.round(h * 0.42)));
    box.style.height = 'auto';
    box.style.height = Math.min(box.scrollHeight + 2, max) + 'px';
    box.style.overflowY = box.scrollHeight + 2 > max ? 'auto' : 'hidden';
  }
  function chatResetComposer(wid) {
    var box = $('wk-chat-text'), host = $('wk-composer');
    if (box && host && host.getAttribute('data-wid') === wid) { box.value = chatOf(wid).draft; box.blur(); }
  }
  // With the on-screen keyboard up, keep the text box and the Plan row inside what is visible: scroll only as much as
  // needed, never past the top of the box. On a folded or unfolded Duo the visual viewport tells us what is visible.
  function chatKeepInView() {
    var box = $('wk-chat-text'), row = $('wk-cmp-plan'), fit = W.viewportFit ? W.viewportFit() : null;
    if (!box || !row || document.activeElement !== box) return;
    // Through viewportFit, so a visible height of 0 (11/10) never puts the visible bottom above its top and scrolls the
    // page away; it reads as innerHeight from offset 0.
    var top = fit ? fit.top : 0, height = fit ? fit.height : window.innerHeight;
    var bar = document.querySelector('.topbar'), barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
    var visTop = Math.max(top, barBottom > top ? barBottom : top) + 6, visBottom = top + height - 8;
    var boxTop = box.getBoundingClientRect().top, rowBottom = row.getBoundingClientRect().bottom, delta = 0;
    if (rowBottom > visBottom) delta = rowBottom - visBottom;
    if (boxTop - delta < visTop) delta = boxTop - visTop;
    if (Math.abs(delta) > 2) window.scrollBy(0, delta);
  }
  function chatComposerFocused() { var a = document.activeElement; return !!(a && a.id === 'wk-chat-text'); }
  function chatRepaintCurrent() { var rt = W.parseRoute(); if (rt.pane === 'work' && rt.args.length === 1) renderDetail(rt.args[0]); }
  function chatRepaint(wid) {
    var rt = W.parseRoute(), it = itemByWid(wid);
    if (it && rt.pane === 'work' && rt.args.length === 1 && rt.args[0] === it.id) renderDetail(it.id);
  }
  function chatSetPart(id, html) { var el = $(id); if (el && el.__html !== html) { el.innerHTML = html; el.__html = html; } }

  // ── Link a meeting: Control's meeting picker (MeetingLibraryBody, selection only) and POST /api/work-board/meeting ──
  var LINK_REFUSALS = { meeting_identity_changed: 'That meeting changed since the list loaded. Refresh the list and pick it again.',
    meeting_identity_required: 'Refresh the list and pick the exact saved meeting.', invalid_meeting: 'Pick a saved meeting from the list.',
    work_board_read_only: 'This server can’t write Work links yet.', revision_changed: 'This card changed. Refresh Work, then link the meeting.',
    task_revision_changed: 'This card changed. Refresh Work, then link the meeting.', meeting_links_full: 'This card already links eight meetings.' };
  function linkMeetingProblem(t) {
    if (!(S.caps.version === 1 && S.caps.writable === true)) return 'This server can’t write Work links yet.';
    if (t.workMetadataError) return t.workMetadataError;
    if (!/^[a-f0-9]{64}$/.test(str(t.workRevision))) return 'This card has no saved revision. Refresh Work first.';
    return '';
  }
  function thisMonth() { var d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0'); }
  function loadPickerMeetings() {
    var lm = S.linkMeeting; if (!lm) return;
    lm.loading = true; lm.error = '';
    var month = lm.month, seq = (lm.seq = (lm.seq || 0) + 1);
    api('/api/meetings?limit=200&domain=all&month=' + encodeURIComponent(month)).then(function (d) {
      if (S.linkMeeting !== lm || lm.seq !== seq) return;
      lm.loading = false;
      lm.list = ((d && d.meetings) || []).filter(function (m) { return m && m.domain && m.month && m.filename && m.recordId; });
    }, function (err) { if (S.linkMeeting !== lm || lm.seq !== seq) return; lm.loading = false; lm.list = []; lm.error = errText(err); })
      .then(function () { var it = itemByWid(lm.wid); if (it) renderDetail(it.id); });
  }
  function meetingPicker(it) {
    var lm = S.linkMeeting, linked = {};
    (it.task.meetingRefs || []).forEach(function (m) { if (m && m.recordId) linked[m.recordId] = 1; });
    var words = queryWords(lm.q || ''), list = (lm.list || []).filter(function (m) {
      if (!words.length) return true;
      var toks = tokens([m.title, m.domain, m.date || m.month].join(' '));
      return words.every(function (w) { return found(w, toks); });
    });
    var rows = list.slice(0, 60).map(function (m) {
      var on = linked[m.recordId];
      return '<div class="wk-pick-row"><div class="wk-grow"><strong class="wk-clamp2">' + esc(m.title || 'Saved meeting') + '</strong>' +
        '<span class="wk-small wk-muted">' + esc([domainName(m.domain), str(m.date) || str(m.month)].filter(Boolean).join(' · ')) + '</span></div>' +
        (on ? '<span class="wk-small wk-muted">Linked</span>' : '<button type="button" class="cx-btn quiet" data-wk="link-meeting-pick" data-rid="' + esc(m.recordId) + '"' + (lm.busy ? ' disabled' : '') + '>Link</button>') + '</div>';
    }).join('');
    return '<div class="wk-picker"><p class="wk-small wk-muted">Choose a saved meeting. Linking does not start an agent.</p>' +
      '<div class="wk-row wk-wrap"><input class="field wk-grow" type="search" id="wk-link-q" placeholder="Find a meeting by title" value="' + esc(lm.q || '') + '" aria-label="Find a meeting by title">' +
      '<label class="wk-pick"><span>Month</span><input class="field" type="month" id="wk-link-month" value="' + esc(lm.month) + '"></label></div>' +
      (lm.error ? '<p class="wk-error">' + esc(lm.error) + '</p>' : '') +
      (lm.loading ? '<p class="wk-muted">Loading meetings…</p>' : rows ? '<div class="wk-pick-list">' + rows + '</div>' : '<p class="wk-muted">No saved meetings here. Try another month.</p>') + '</div>';
  }
  function linkMeeting(it, recordId) {
    var lm = S.linkMeeting, t = it.task, m = lm && (lm.list || []).filter(function (x) { return x.recordId === recordId; })[0];
    if (!m || lm.busy || linkMeetingProblem(t)) return;
    lm.busy = true; lm.error = ''; renderDetail(it.id);
    api('/api/work-board/meeting', { method: 'POST', body: { domain: t.domain, id: t.id, expectedText: titleOf(t), expectedRevision: str(t.workRevision),
      meeting: { domain: m.domain, month: m.month, filename: m.filename, recordId: m.recordId } } }).then(function () {
      S.linkMeeting = null; W.toast('Linked “' + clip(m.title || 'Saved meeting', 50) + '” to this card.');
      return loadBoard(true);
    }, function (err) { lm.busy = false; lm.error = errText(err, LINK_REFUSALS); renderDetail(it.id); });
  }

  // ── Start work: a handoff request COS Control on the Mac claims and sends (glasses path, 6.59.0) ──
  var FORKABLE = { claude: 1, codex: 1 };
  // The sessions Start work can continue or fork: this card's own, plus the saved destination's session when it names one
  // that never worked on this card (labelled as the saved destination, so the picker shows what Start will send to).
  function sessionChoices(it) {
    var rows = contributors(it).filter(function (a) { return splitSession(a.sessionId); }).map(function (a) {
      var row = sessionRow(a);
      return { sessionId: a.sessionId, provider: splitSession(a.sessionId).provider,
        label: providerName(a.provider) + ' \u00b7 ' + clip(str((row || {}).display_label) || str(a.sessionTitle) || 'Session', 60) + (row ? ' \u00b7 ' + ageLabel(row) : '') };
    });
    var saved = (S.activity[it.wid] || {}).savedDestination, ss = saved && splitSession(saved.sessionId);
    if (ss && saved.mode !== 'newSession' && !rows.some(function (c) { return String(c.sessionId).toLowerCase() === String(saved.sessionId).toLowerCase(); })) {
      var live = S.sessions[ss.id.toLowerCase()];
      rows.unshift({ sessionId: saved.sessionId, provider: ss.provider, saved: true,
        label: destinationLabel(saved) + (live ? ' \u00b7 ' + clip(str(live.display_label) || 'Session', 50) : '') + ' (saved)' });
    }
    return rows;
  }
  // Q1 P2: the list a New session picks from is the Mac's available Claude and Codex models, so what shows as picked is
  // what runs. A saved destination's model stays listed even when it is not offered now; "Server default" shows only for
  // a saved destination that chose it.
  function startModelOptions(st) {
    var list = WM.models ? WM.models.filter(function (m) { return m.available && (m.provider === 'claude' || m.provider === 'codex'); }).map(function (m) { return [m.id, m.title]; })
      : MODELS.filter(function (m) { return m[0]; });
    if (st.model && !list.some(function (m) { return m[0] === st.model; })) list.unshift([st.model, (MODELS.filter(function (m) { return m[0] === st.model; })[0] || [st.model, st.model])[1]]);
    if (!st.model && st.fromSaved) list.unshift(['', 'Server default']);
    return list;
  }
  function startModelOptionsHtml(st) {
    return startModelOptions(st).map(function (m) { return '<option value="' + esc(m[0]) + '"' + (m[0] === st.model ? ' selected' : '') + '>' + esc(m[1]) + '</option>'; }).join('');
  }
  // Control audit P1: the person is in the Start form when focus is on anything inside the pane.
  function startInUse() {
    var a = document.activeElement;
    return !!(a && a !== pane && typeof pane.contains === 'function' && pane.contains(a));
  }
  // The model list (and the "usual ones" note) change in place. A picker that has focus is not rebuilt under the finger;
  // it is brought up to date when focus leaves it (startModelsLate, read in focusout).
  var startModelsLate = false;
  function startModelsInPlace(st) {
    var note = pane.querySelector('[data-wk-models-note]'); if (note) note.hidden = !WM.failed;
    var sel = pane.querySelector('select[data-wk-start="model"]');
    if (!sel) return;   // Continue or Fork is chosen: picking New session draws the list again from WM
    if (sel === document.activeElement) { startModelsLate = true; return; }
    sel.innerHTML = startModelOptionsHtml(st);
    sel.value = st.model;
  }
  function startState(it) {
    var st = S.start[it.wid];
    if (st) return st;
    var saved = (S.activity[it.wid] || {}).savedDestination, rows = sessionChoices(it);
    st = { mode: 'newSession', sessionId: '', model: defaultNewModel(WM.models), note: '', sending: false, request: null, error: '', fromSaved: false, modelPicked: false };
    // As COS Control 0.5.386 (WorkHandoffStore.swift draft(for:) 910-912, defaultDraft 927-937): a saved destination wins;
    // without one, a card with a session of its own opens on Continue, and a card with none on Start a new session with
    // Claude's Opus (else Codex's first model).
    var own = rows.filter(function (c) { return !c.saved; });
    if (saved && saved.mode) {
      st.mode = saved.mode; st.sessionId = str(saved.sessionId); st.model = str(saved.model); st.fromSaved = true;
    } else if (own.length) { st.mode = 'continueSession'; st.sessionId = own[0].sessionId; }
    S.start[it.wid] = st;
    return st;
  }
  function blockingHandoff(it) {
    return contributors(it).filter(function (a) { return !a.acknowledged && (['preparing', 'sending', 'queued', 'running'].indexOf(a.status) >= 0 || a.sending === true); })[0] || null;
  }
  function startProblem(it, st) {
    if (it.completed) return 'This task is complete.';
    if (st.mode !== 'newSession' && !splitSession(st.sessionId)) return 'Choose a session to send to.';
    if (st.mode === 'fork') { var s = splitSession(st.sessionId); if (!s || !FORKABLE[s.provider]) return 'Fork works with Claude and Codex sessions only.'; }
    if (st.note.trim().length > 2000) return 'The note is over 2,000 characters.';
    if (/COS-WORK/i.test(st.note.replace(/[*_`‌‍]/g, ''))) return 'A note cannot carry a COS-WORK status line.';
    return '';
  }
  function verb(st) { return st.mode === 'newSession' ? 'Start session' : st.mode === 'fork' ? 'Fork and send' : 'Send'; }
  function renderStart(arg) {
    var it = itemFor(arg);
    if (!it) return renderDetail(arg);
    W.setCrumb(clip(plainTitle(it.title), 60));
    if (!S.activity[it.wid] && !S.activityError[it.wid]) {
      pane.innerHTML = '<div class="cx wk" data-tint="work">' + W.skeletonRows(3) + '</div>';
      loadActivity(it).then(function () { var r = W.parseRoute(); if (r.pane === 'work' && r.args[0] === arg && r.args[1] === 'start') renderStart(arg); });
      return;
    }
    var st = startState(it), blocking = blockingHandoff(it), caps = (S.activity[it.wid] || {}).capabilities || S.openCaps || {};
    if (!WM.at && !WM.loading) loadWorkModels(false).then(function () {
      if (!st.fromSaved && !st.modelPicked && st.mode === 'newSession' && !st.request) st.model = defaultNewModel(WM.models) || st.model;
      var r = W.parseRoute(); if (!(r.pane === 'work' && r.args[0] === arg && r.args[1] === 'start')) return;
      // Control audit P1: models that arrive while the person is in the form (typing a note, composing, on a picker or a
      // button) update the model list in place instead of rebuilding the form under them.
      if (startInUse()) startModelsInPlace(st); else renderStart(arg);
    });
    if (!WM.models && !WM.failed && !st.model && !st.fromSaved) st.model = 'opus';
    var sessions = sessionChoices(it);
    var problem = startProblem(it, st), taking = caps.requests === 1;
    function choice(mode, title, detail, disabled) {
      return '<label class="wk-choice' + (disabled ? ' off' : '') + '"><input type="radio" name="wk-mode" value="' + mode + '"' + (st.mode === mode ? ' checked' : '') + (disabled || st.sending || st.request ? ' disabled' : '') + '>' +
        '<span><strong>' + esc(title) + '</strong><span class="wk-small wk-muted">' + esc(detail) + '</span></span></label>';
    }
    var picker = st.mode === 'newSession'
      ? '<label class="wk-pick wk-pick-wide"><span>Model</span><select class="field" data-wk-start="model"' + (st.sending || st.request ? ' disabled' : '') + '>' +
        startModelOptionsHtml(st) + '</select></label>' +
        '<p class="wk-small wk-muted" data-wk-models-note' + (WM.failed ? '' : ' hidden') + '>COS could not read the models on your Mac. These are the usual ones.</p>'
      : '<label class="wk-pick wk-pick-wide"><span>Session</span><select class="field" data-wk-start="session"' + (st.sending || st.request ? ' disabled' : '') + '>' +
        (sessions.length ? '' : '<option value="">No session has worked on this card yet</option>') +
        sessions.filter(function (c) { return st.mode !== 'fork' || FORKABLE[c.provider]; }).map(function (c) {
          return '<option value="' + esc(c.sessionId) + '"' + (String(c.sessionId).toLowerCase() === String(st.sessionId).toLowerCase() ? ' selected' : '') + '>' + esc(c.label) + '</option>';
        }).join('') + '</select></label>';
    var req = st.request, reqHtml = '';
    if (req) {
      var terminal = ['sent', 'refused', 'unresolved', 'unconfirmed', 'expired'].indexOf(req.state) >= 0;
      reqHtml = '<div class="wk-handoff" data-tone="' + (req.state === 'sent' ? 'green' : req.state === 'refused' || req.state === 'expired' ? 'danger' : 'accent') + '">' +
        '<p class="wk-state">' + esc(requestLine(req)) + '</p>' + (req.reason ? '<p class="wk-small">' + esc(req.reason) + '</p>' : '') +
        (st.pollStopped ? '<p class="wk-small wk-muted">' + esc(rwNow(st.pollStopped)) + '</p>' : '') +
        (terminal || st.pollStopped ? '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="back">Back to the card</button></div>' : '<p class="wk-fine">This page checks every few seconds.</p>') + '</div>';
    }
    pane.innerHTML = '<div class="cx wk" data-tint="work">' + backBar('Back to the card') +
      '<section class="wk-start"><h1 class="wk-detail-title">' + esc(blocking && !req ? 'This card already has a handoff' : 'Start work on this card?') + '</h1>' +
      '<p class="wk-start-task">' + inline(it.title) + '</p><p class="wk-muted">' + esc(domainName(it.domain) + ' · ' + STAGE_TITLE[it.stage]) + '</p>' +
      (!taking ? '<div class="cx-notice warn">COS Control on your Mac is not picking up requests right now. Open COS Control on the Mac, then send this. A request waits 10 minutes and nothing is sent if it is not picked up.</div>' : '') +
      (blocking && !req ? '<div class="cx-notice">' + esc(STATE_LABEL[cardState(blocking)] + ' · ' + str(blocking.sessionTitle) + '. Wait for it, or check the session before sending more.') + '</div>' : '') +
      (st.fromSaved && !req ? '<p class="wk-small wk-muted">Your saved destination for this card.</p>' : '') +
      '<div class="wk-field"><span class="wk-label">Where should it go?</span><div class="wk-choices">' +
      choice('continueSession', 'Continue a session', 'Sends to an existing conversation, with its model and permissions. For Cursor, a new Cursor chat opens with your note filled in, and you press Send there.', !sessions.length) +
      choice('fork', 'Fork a session', 'Copies a conversation first. Same platform, or to Claude or Codex.', !sessions.some(function (c) { return FORKABLE[c.provider]; })) +
      choice('newSession', 'Start a new session', 'Claude, Codex or a local model in the background, with a model you pick. Cursor opens its own window with the handoff filled in, and you press Send there.', false) +
      '</div></div>' + picker +
      '<label class="wk-field"><span class="wk-label">Note</span><textarea class="field" rows="3" data-wk-start="note" maxlength="2000" placeholder="Anything to add to the card’s context (optional)"' + (st.sending || req ? ' disabled' : '') + '>' + esc(st.note) + '</textarea></label>' +
      '<p class="wk-small wk-muted">Sends the card’s context. Nothing is published, and the card stays in its column.</p>' +
      (st.error ? '<p class="wk-error">' + esc(st.error) + '</p>' : problem && !req ? '<p class="wk-muted wk-small">' + esc(problem) + '</p>' : '') + reqHtml +
      (!req ? '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="back"' + (st.sending ? ' disabled' : '') + '>Cancel</button>' +
        '<button type="button" class="cx-btn primary" data-wk="start-send" data-id="' + esc(it.id) + '"' + (problem || st.sending || blocking ? ' disabled' : '') + '>' + esc(st.sending ? 'Sending…' : verb(st)) + '</button></div>' : '') +
      '</section></div>';
  }
  function sendStart(it) {
    var st = startState(it), saved = (S.activity[it.wid] || {}).savedDestination;
    if (startProblem(it, st) || st.sending) return;
    var body = { clientRequestId: uuid(), domain: it.domain, workIdentity: it.id, intent: 'start', mode: st.mode,
      expectedTaskRevision: str((S.activity[it.wid] || {}).taskRevision) || str(it.task.taskRevision) };
    if (st.mode !== 'newSession') body.sessionId = st.sessionId;
    if (st.mode === 'newSession' && st.model) body.model = st.model;
    if (st.note.trim()) body.note = st.note.trim();
    body.destinationSource = saved && saved.mode === st.mode && str(saved.sessionId) === str(body.sessionId || '') && str(saved.model) === str(body.model || '') ? 'saved' : 'user';
    st.sending = true; st.error = ''; renderStart(it.id);
    api('/api/work-board/handoff-requests', { method: 'POST', body: body }).then(function (d) {
      st.sending = false; st.request = (d && d.request) || { clientRequestId: body.clientRequestId, state: 'pending' };
      st.madeAt = new Date(); st.fails = 0; st.pollStopped = '';
      renderStart(it.id); pollHandoff(st, startUpdate(it.wid));
    }, function (err) { st.sending = false; st.error = errText(err); renderStart(it.id); });
  }

  // ── Edit task (WorkTaskEditor) ───────────────────────────
  function editState(it) {
    var e = S.edit[it.wid];
    if (!e || e.rev !== str(it.task.workRevision)) {
      if (e && e.dirty) return e;   // never rebase an unsaved draft onto a newer revision
      var run = W.toDate(it.task.runAt);
      e = S.edit[it.wid] = { rev: str(it.task.workRevision), text: titleOf(it.task), doneWhen: str(it.task.doneWhen), busy: false, error: '', confirming: false,
        runAt: run ? localDay(run) + 'T' + String(run.getHours()).padStart(2, '0') + ':' + String(run.getMinutes()).padStart(2, '0') : '' };
    }
    e.dirty = e.text !== titleOf(it.task) || e.doneWhen !== str(it.task.doneWhen);
    return e;
  }
  function editUnavailable(t) {
    if (!(S.caps.version === 1 && S.caps.writable === true && S.caps.editTasks === 1)) return 'Task editing is unavailable. Refresh availability; if it stays unavailable, update the configured task bridge.';
    if (t.workMetadataError) return 'This task’s saved details need repair: ' + t.workMetadataError;
    if (!str(t.workRevision)) return 'This task has no saved revision. Keep your draft and reopen the task after refreshing Work.';
    return '';
  }
  function editValidation(e) {
    var clean = e.text.trim();
    if (!clean) return 'Enter a task name.';
    if (clean.length > 2000) return 'Keep the task name under 2,001 characters.';
    if (e.doneWhen.trim().length > 500) return 'Keep the finish line under 501 characters.';
    return '';
  }
  // A status, inbox, schedule or stage change waits for the edits to be saved.
  function editPatchOff(e, t, kind, stage) {
    if (e.busy || e.dirty) return true;
    if (kind === 'inbox') return t.section === 'inbox';
    if (kind === 'schedule') return !e.runAt;
    if (kind === 'stage') return t.stage === stage;
    return false;
  }
  // Control audit P1: typing and leaving a field update the editor's buttons (and, on leaving, the validation line) in
  // place. The form is never rebuilt between pressing Save and letting go, so one tap saves once.
  function editSync(it, settled) {
    var e = editState(it), t = it.task, reason = editUnavailable(t), invalid = editValidation(e);
    var canSave = !e.busy && !reason && !invalid && e.dirty;
    Array.prototype.forEach.call(pane.querySelectorAll('[data-wk="edit-save"]'), function (b) { b.disabled = !canSave; });
    Array.prototype.forEach.call(pane.querySelectorAll('[data-wk="task-patch"]'), function (b) {
      b.disabled = editPatchOff(e, t, b.getAttribute('data-patch'), b.getAttribute('data-stage'));
    });
    if (!settled) return;
    var line = pane.querySelector('[data-wk-edit-invalid]');
    if (line) { line.textContent = invalid; line.hidden = !invalid; }
  }
  function renderEdit(arg) {
    var it = itemFor(arg);
    if (!it) return renderDetail(arg);
    W.setCrumb('Edit task');
    var t = it.task, e = editState(it), reason = editUnavailable(t), invalid = editValidation(e);
    var canSave = !e.busy && !reason && !invalid && e.dirty, off = e.busy ? ' disabled' : '';
    function line(label, value) { return value ? '<div class="wk-line"><span>' + esc(label) + '</span><span>' + esc(value) + '</span></div>' : ''; }
    pane.innerHTML = '<div class="cx wk" data-tint="work">' + backBar('Back to the card') +
      '<section class="wk-edit"><h1 class="wk-detail-title">Edit task</h1>' +
      '<label class="wk-field"><span class="wk-label">Task name</span><textarea class="field" rows="4" data-wk-edit="text" aria-label="Task name"' + off + '>' + esc(e.text) + '</textarea></label>' +
      '<label class="wk-field"><span class="wk-label">Done when</span><input class="field" type="text" data-wk-edit="doneWhen" placeholder="What does finished look like?" value="' + esc(e.doneWhen) + '" aria-label="Done when"' + off + '>' +
      '<span class="wk-small wk-muted">Saved with the task name. Add a finish line before running this task.</span></label>' +
      '<div class="wk-lines">' + line('Domain', t.domain) + line('Stage', str(t.workStage).charAt(0).toUpperCase() + str(t.workStage).slice(1)) + line('Source', str(t.source)) + '</div>' +
      '<details class="wk-more-actions"><summary>More task actions</summary><div class="wk-more-body">' +
      '<div class="wk-row wk-wrap"><button type="button" class="cx-btn quiet" data-wk="task-patch" data-patch="checked"' + (editPatchOff(e, t, 'checked') ? ' disabled' : '') + '>' + (t.checked ? 'Reopen' : 'Done') + '</button>' +
      '<button type="button" class="cx-btn quiet" data-wk="task-patch" data-patch="inbox"' + (editPatchOff(e, t, 'inbox') ? ' disabled' : '') + '>To inbox</button></div>' +
      '<p class="wk-small wk-muted">Save your edits before changing status or scheduling.</p>' +
      '<div class="wk-lines">' + line('Lane', str(t.column)) + line('Section', str(t.section)) + line('Ref', str(t.ref)) + line('Agent', str(t.agentState)) + '</div>' +
      '<label class="wk-field"><span class="wk-small wk-muted">Legacy schedule for</span><input class="field" type="datetime-local" data-wk-edit="runAt" value="' + esc(e.runAt) + '"' + off + '></label>' +
      '<div class="wk-row wk-wrap"><button type="button" class="cx-btn quiet" data-wk="task-patch" data-patch="schedule"' + (editPatchOff(e, t, 'schedule') ? ' disabled' : '') + '>Schedule</button></div>' +
      '<p class="wk-small wk-muted">Uses the existing task dispatcher. Choose a session from Work’s agent workspace for a directed handoff.</p>' +
      '<div class="wk-row wk-wrap"><span class="wk-small wk-muted">Move to</span>' + ['planning', 'active', 'review'].map(function (s) {
        return '<button type="button" class="cx-btn quiet" data-wk="task-patch" data-patch="stage" data-stage="' + s + '"' + (editPatchOff(e, t, 'stage', s) ? ' disabled' : '') + '>' + s.charAt(0).toUpperCase() + s.slice(1) + '</button>';
      }).join('') + '</div></div></details>' +
      '<footer class="wk-edit-foot">' +
      (e.error ? '<p class="wk-error">' + esc(e.error) + '</p><p class="wk-small wk-muted">Your draft is still here.</p>' : '') +
      (reason ? '<p class="wk-small wk-muted">' + esc(reason) + '</p><button type="button" class="wk-text-btn" data-wk="edit-refresh"' + off + '>Refresh availability</button>'
        : '<p class="wk-error" data-wk-edit-invalid' + (invalid ? '' : ' hidden') + '>' + esc(invalid) + '</p>') +
      (e.confirming ? '<div class="wk-confirm"><p><strong>Save task changes?</strong></p><p class="wk-small">Save your task name and finish line, discard these edits, or keep editing.</p>' +
        '<div class="wk-row wk-wrap"><button type="button" class="cx-btn primary" data-wk="edit-save"' + (canSave ? '' : ' disabled') + '>Save</button>' +
        '<button type="button" class="cx-btn quiet" data-wk="edit-discard">Discard</button><button type="button" class="wk-text-btn" data-wk="edit-keep">Keep editing</button></div></div>'
        : '<div class="wk-row"><button type="button" class="cx-btn quiet" data-wk="edit-cancel"' + off + '>Cancel</button><span class="wk-push">' + (e.busy ? '<span class="wk-muted">Saving…</span> ' : '') +
          '<button type="button" class="cx-btn primary" data-wk="edit-save"' + (canSave ? '' : ' disabled') + '>Save changes</button></span></div>') +
      '</footer></section></div>';
  }
  function editRun(it, work) {
    var e = editState(it);
    if (e.busy) return;
    e.busy = true; e.error = ''; e.confirming = false; renderEdit(it.id);
    work().then(function () { return loadBoard(true); }).then(function () {
      e.busy = false; delete S.edit[it.wid];
      var fresh = itemByWid(it.wid);
      W.go('work', [fresh ? fresh.id : it.id]);
    }, function (err) { e.busy = false; e.error = errText(err); renderEdit(it.id); });
  }
  function editSave(it) {
    var e = editState(it), t = it.task;
    if (editUnavailable(t) || editValidation(e)) return;
    editRun(it, function () {
      return api('/api/work-board/edit', { method: 'POST', body: { domain: t.domain, id: t.id, expectedText: titleOf(t), expectedRevision: str(t.workRevision),
        text: e.text.trim(), doneWhen: e.doneWhen.trim() } }).then(function (d) {
        if (!d || d.workIdentity !== identity(t) || String(d.id || '').length !== 12 || String(d.workRevision || '').length !== 64) throw new Error('Task save could not be verified. Refresh before trying again.');
      });
    });
  }
  function taskPatch(it, kind, stage) {
    var t = it.task, e = editState(it), body = { domain: t.domain };
    if (kind === 'checked') body.checked = !t.checked;
    else if (kind === 'inbox') body.section = 'inbox';
    else if (kind === 'stage') body.stage = stage;
    else if (kind === 'schedule') { if (!e.runAt) return; body.runAt = e.runAt.replace('T', ' ').slice(0, 16); }
    editRun(it, function () { return api('/api/tasks/' + encodeURIComponent(t.id), { method: 'PATCH', body: body }); });
  }

  // ── writes (each one only on a person's tap) ─────────────
  function afterWrite(p) {
    S.busy = true; S.mutationError = ''; render();
    return p.then(function () { S.busy = false; return loadBoard(true); }, function (err) { S.busy = false; S.mutationError = errText(err); render(); });
  }
  function moveStage(it, stage) {
    var t = it.task;
    if (!canChangeStage(t) || stageOf(t) === stage || STAGES.indexOf(stage) < 0) { render(); return; }
    if (stage === 'complete' && S.pendingComplete !== it.wid) { S.pendingComplete = it.wid; S.completeHere = false; render(); return; }
    S.pendingComplete = null;
    afterWrite(api('/api/work-board/stage', { method: 'POST', body: { domain: t.domain, id: t.id, expectedText: titleOf(t), expectedRevision: str(t.workRevision), workStage: stage } }));
  }
  function capture() {
    var text = S.captureText.trim(), domain = S.captureDomain;
    if (!text || domainNames().indexOf(domain) < 0 || S.captureBusy) return;
    S.captureBusy = true; S.captureError = ''; render();
    api('/api/tasks/capture', { method: 'POST', body: { domain: domain, text: text, section: 'inbox', captureId: uuid() } }).then(function () {
      S.captureBusy = false; S.captureText = ''; S.captureOpen = false; loadBoard(true);
    }, function (err) { S.captureBusy = false; S.captureError = errText(err); render(); });
  }
  function probeLoop() {
    if (S.loopAvailable !== null) return Promise.resolve();
    return api('/api/work-intake/decisions').then(function () { S.loopAvailable = true; }, function (err) { if (err.status === 404) S.loopAvailable = false; });
  }
  function dropIntake(ids) {
    S.intake = (S.intake || []).filter(function (it) { return ids.indexOf(it.id) < 0; });
    SPLIT = null;
  }
  function resolveIntake(id, action) {
    if (S.intakeBusy[id]) return;
    S.intakeBusy[id] = 1; S.sortError = ''; render();
    api('/api/work-intake/' + encodeURIComponent(id) + '/resolve', { method: 'POST', body: { action: action } }).then(function (d) {
      delete S.intakeBusy[id]; dropIntake([id]);
      var at = d && d.item && d.item.resolution && d.item.resolution.at;
      if (at) S.undoBatch = id + ':' + at;
      return probeLoop().then(function () { render(); loadIntake(); if (action === 'accept') loadBoard(true); });
    }, function (err) { delete S.intakeBusy[id]; S.sortError = errText(err, INTAKE_REFUSALS); render(); });
  }
  function dismissRest(ids) {
    ids = ids.filter(function (id) { return !S.intakeBusy[id]; });
    if (!ids.length) return;
    ids.forEach(function (id) { S.intakeBusy[id] = 1; });
    S.sortError = ''; render();
    var batchId = uuid(), chain;
    chain = api('/api/work-intake/resolve-batch', { method: 'POST', body: { ids: ids.slice(0, 200), action: 'dismiss', batchId: batchId } }).then(function () {
      S.undoBatch = batchId;
    }, function (err) {
      if (err.status !== 404) throw err;
      // An older server: the single-item route, one at a time, stopping at the first refusal.
      return ids.reduce(function (p, id) {
        return p.then(function () { return api('/api/work-intake/' + encodeURIComponent(id) + '/resolve', { method: 'POST', body: { action: 'dismiss' } }).then(function () { dropIntake([id]); }); });
      }, Promise.resolve());
    });
    chain.then(function () { dropIntake(ids); }, function (err) { S.sortError = errText(err, INTAKE_REFUSALS); })
      .then(function () { ids.forEach(function (id) { delete S.intakeBusy[id]; }); return probeLoop(); }).then(function () { render(); loadIntake(); });
  }
  function undoIntake() {
    if (!S.undoBatch) return;
    api('/api/work-intake/undo', { method: 'POST', body: { batchId: S.undoBatch } }).then(function () {
      S.undoBatch = null; loadIntake(true); loadBoard(true);
    }, function (err) { if (err.status === 404) S.loopAvailable = false; S.sortError = err.status === 404 ? UNDO_FAILED : errText(err); render(); });
  }
  function batchOp(t, action, fields) {
    if (S.batchBusy || !(S.caps.workBatch === 1 && S.caps.writable === true)) return;
    var op = { id: t.id, action: action, expectedText: titleOf(t), expectedRevision: str(t.workRevision) };
    Object.keys(fields || {}).forEach(function (k) { op[k] = fields[k]; });
    S.batchBusy = true; S.loopError = ''; render();
    api('/api/work-board/batch', { method: 'POST', body: { domain: t.domain, ops: [op] } }).then(function () {
      S.batchBusy = false; loadBoard(true); if (S.tab === 'waiting') loadWaiting();
    }, function (err) { S.batchBusy = false; S.loopError = err.status === 404 ? 'Waiting on is not on this COS server.' : errText(err); render(); });
  }
  function loadWaiting() {
    var mode = S.waitingDropped ? 'dropped' : 'waiting';
    api('/api/work-board/' + mode).then(function (d) {
      var rows = (d && (d.tasks || d.items || d.cards)) || [];
      if (mode === 'dropped') S.dropped = rows; else S.waiting = rows;
      S.loopError = ''; render();
    }, function (err) { S.loopError = err.status === 404 ? (mode === 'dropped' ? 'Dropped cards are not on this COS server.' : 'Waiting on is not on this COS server.') : errText(err);
      if (mode === 'dropped') S.dropped = []; else S.waiting = []; render(); });
  }
  // Meaning search: asked only when Return is pressed in the search box (never while typing).
  function searchMeaning() {
    var q = S.q.trim(), key = searchKey();
    if (q.length < 3 || !queryWords(q).length || S.meaningPending === key || (S.meaning && S.meaning.key === key)) return;
    var body = { query: q.slice(0, 200) };
    if (S.scope === 'attention' || S.scope === 'progress') {
      var ids = {}; items().filter(function (it) { return inView(it, S.scope, S.domain); }).forEach(function (it) { if (/^[a-f0-9]{12}$/.test(it.task.id)) ids[it.task.id] = 1; });
      body.ids = Object.keys(ids);
      if (!body.ids.length || body.ids.length > 254) { S.meaning = { key: key, available: false, reason: body.ids.length ? 'too_many_candidates' : 'search_off', scores: {} }; render(); return; }
    } else { body.scope = S.scope; if (S.domain) body.domain = S.domain; }
    S.meaningPending = key; render();
    api('/api/work/search', { method: 'POST', body: body }).then(function (d) {
      var scores = {};
      (d && Array.isArray(d.results) ? d.results : []).forEach(function (r) { if (r && typeof r.id === 'string' && typeof r.p === 'number' && r.p >= 0 && r.p <= 1) scores[r.id] = Math.max(scores[r.id] || 0, r.p); });
      return { key: key, available: !!(d && d.available === true), reason: d && (d.reason || (d.available === true ? null : 'jev_unavailable')), scores: scores };
    }, function (err) { return { key: key, available: false, reason: err.status === 404 ? 'server_too_old' : 'unreachable', scores: {} }; }).then(function (m) {
      if (S.meaningPending === key) S.meaningPending = '';
      if (searchKey() === key) S.meaning = m;
      render();
    });
  }

  // ── Coordination (7.0.126, Miles 2026-12-06: direction A, stage lines) ──
  // COORD, the line-by-line record the build sessions write, read through GET /api/coord/view (lib/coord-view.ts on the
  // server: chunked async parse, never a blocking read). One row per coordination with its steps drawn as a line of
  // segments; a tap opens the steps, its lanes and leases, and its own latest lines. "Add a note" appends one line through
  // POST /api/coord/note (signed-in Control Web only; the line says "Miles via COS web (signed-in)"). Grouping and steps
  // are derived by the server from the prose, so the page says so. Read on entering the tab, on Refresh, and with the
  // 30 s check while the tab shows; a background read never repaints over a note being typed (listBusy).
  var CO_HOURS = 48, CO_ENTRIES = 6, CO_FEED = 8, CO_MAX = 2000;
  var CO_STATE = { building: 'Building', testing: 'Testing', ready: 'Ready', installed: 'Installed', beta: 'On beta', published: 'Published',
    active: 'Active', held: 'Held', blocked: 'Blocked' };
  var CO_PLATFORMS = [['claude', 'Claude'], ['codex', 'Codex'], ['cursor', 'Cursor']];
  S.co = { view: null, loading: false, error: '', at: 0, open: {}, composer: null, draft: '', sending: false, sendError: '', sent: '' };
  function coLoad(user) {
    if (S.co.loading) return Promise.resolve();
    S.co.loading = true; if (user) S.co.error = '';
    return api('/api/coord/view?hours=' + CO_HOURS + '&entries=' + CO_ENTRIES).then(function (d) {
      if (!d || d.v !== 1 || !Array.isArray(d.coordinations)) throw Object.assign(new Error('COORD could not be read.'), { status: 0 });
      S.co.view = d; S.co.error = ''; S.co.at = Date.now();
    }, function (err) {
      S.co.error = err && err.status === 404 ? 'This server does not have Coordination yet. Update COS on your Mac.'
        : err && err.status === 503 ? 'COS on your Mac could not read the COORD file. ' + rwLater('to try again.')
        : (err && err.message) || 'COORD could not be read.';
    }).then(function () { S.co.loading = false; if (S.tab !== 'coord') return; if (user) renderList(); else backgroundPaint(); });
  }
  function coShort(name) { return String(name || '').replace(/\s*\([^)]*\)/g, '').replace(/\s+(?:MILESTONE|STEP|NOTE|PROGRESS|START)\b.*$/, '').trim() || 'Unsigned'; }
  function coPlatform(p) { return p === 'claude' || p === 'codex' || p === 'cursor' ? p : ''; }
  function coGlyph(p) {
    p = coPlatform(p);
    if (p && W.providerGlyph) return W.providerGlyph(p);
    return '<span class="co-glyph co-' + (p || 'none') + '" aria-hidden="true"></span>';
  }
  function coClock(iso) {
    var d = W.toDate ? W.toDate(iso) : new Date(iso);
    if (!d) return '';
    var now = new Date(), same = d.toDateString() === now.toDateString();
    var t = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
    return same ? t : d.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + t;
  }
  function coAbout(c) {
    if (!c) return '';
    if (c.versions && c.versions.length) return c.versions.map(function (v) { return v.token; }).join(' + ');
    return c.lanes && c.lanes[0] ? 'lane ' + c.lanes[0].lane : '';
  }
  // The server titles a coordination from its versions; the version line is drawn only when it adds something.
  function coVersionsInTitle(c) { var t = String(c.title || ''); return (c.versions || []).every(function (v) { return t.indexOf(v.token) >= 0; }); }
  function coUnsigned(o) { return !o || !coPlatform(o.platform) && /^(unattributed|unknown)$/i.test(coShort(o.name)); }
  function coWho(c) {
    var owners = c.owners || [], owner = owners[0];
    if (!owner) return '';
    if (coUnsigned(owner)) return '<span class="co-who">' + coGlyph('') + '<span>Unsigned lines' + (owners.length > 1 ? ', with ' + (owners.length - 1 === 1 ? 'one session' : (owners.length - 1) + ' sessions') : '') + '</span></span>';
    var others = owners.length - 1;
    return '<span class="co-who">' + coGlyph(owner.platform) + '<b>' + esc(coShort(owner.name)) + '</b> owns it' + (others > 0 ? ', with ' + (others === 1 ? 'one other' : others + ' others') : '') + '</span>';
  }
  function coTitle(c) { return c.id === 'coord-general' ? 'Other notes' : c.title || 'Coordination'; }
  function coHeld(c) { return (c.leases || []).some(function (l) { return l && l.held; }); }
  function coLive(c) {
    if (coHeld(c)) return true;
    var d = W.toDate ? W.toDate(c.lastAt) : null;
    return !!d && Date.now() - d.getTime() < 15 * 60000 && ['building', 'testing', 'active'].indexOf(c.state) >= 0;
  }
  function coList() { return S.co.view && Array.isArray(S.co.view.coordinations) ? S.co.view.coordinations : []; }
  function coById(id) { return coList().filter(function (c) { return c.id === id; })[0] || null; }
  function coStateWord(c) {
    var word = CO_STATE[c.state] || 'Active';
    if (c.state === 'blocked' || c.state === 'held') return '<span class="co-needs">' + esc(word) + '</span>';
    if (coLive(c)) return '<span class="co-live"><i aria-hidden="true"></i>' + esc(word) + '</span>';
    return '<span class="co-quiet">' + esc(word) + '</span>';
  }
  // The line: one segment per step. Done steps take the colour of the platform that owns the coordination (the server
  // does not say who wrote each step); a convention with no total yet ends in one open segment.
  function coSegments(c) {
    var st = c.step || {}, src = c.stepsSource;
    if (src === 'none' || !st.index && !st.total) return null;
    var total = st.total || (st.index + 1), done = Math.min(st.index || 0, total), owner = (c.owners || [])[0], p = coPlatform(owner && owner.platform) || 'none';
    var names = src === 'inferred' ? st.steps || [] : [];
    var segs = [];
    for (var i = 0; i < total; i++) {
      var cls = i < done ? 'done co-' + p : (!st.total && i === total - 1) ? 'open' : (i === done ? 'next' : '');
      segs.push('<span class="co-seg ' + cls + '"' + (names[i] ? ' title="' + esc(CO_STATE[names[i]] || names[i]) + '"' : '') + '></span>');
    }
    var aria = st.total ? done + ' of ' + st.total + ' steps' : done + ' steps so far, no total yet';
    var end = src === 'inferred' ? 'Published' : st.total ? 'Step ' + st.total : '';
    return '<span class="co-line-wrap"><span class="co-line" role="img" aria-label="' + esc(aria) + '">' + segs.join('') + '</span>' +
      '<span class="co-ends"><span>' + (c.firstAt ? 'Started ' + esc(coClock(c.firstAt)) : '') + '</span><span>' + esc(end) + '</span></span></span>';
  }
  function coNow(c) {
    var st = c.step || {};
    if (c.stepsSource === 'inferred') return 'Read from the lines: <b>' + esc(CO_STATE[st.label] || st.label || '') + '</b>, ' + st.index + ' of ' + st.total + '.';
    if (c.stepsSource === 'convention') return (st.total ? 'Step ' + st.index + ' of ' + st.total : 'Step ' + st.index + ', no total yet') + ': <b>' + esc(st.label || '') + '</b>';
    var last = (c.lastEntries || []).filter(function (e) { return e.kind === 'note'; }).slice(-1)[0];
    return 'No steps written yet.' + (last ? ' <span>Latest: ' + esc(last.text.slice(0, 140)) + '</span>' : '');
  }
  function coSteps(c) {
    var st = c.step || {}, names = st.steps || [];
    if (c.stepsSource === 'none' || !names.length) return '';
    var owner = (c.owners || [])[0], p = coPlatform(owner && owner.platform) || 'none';
    return '<ol class="co-steps">' + names.map(function (n, i) {
      var done = c.stepsSource === 'inferred' ? i < st.index : true;
      return '<li class="' + (done ? '' : 'todo') + '"><span class="co-tick' + (done ? ' done co-' + p : '') + '" aria-hidden="true"></span><span class="co-s-t">' +
        esc(c.stepsSource === 'inferred' ? (CO_STATE[n] || n) : n) + '</span></li>';
    }).join('') + '</ol>';
  }
  function coLanes(c) {
    var rows = (c.lanes || []).map(function (l) {
      return '<li><span class="co-slot' + (l.held ? ' held' : '') + '" aria-hidden="true"></span><span>Lane ' + esc(l.lane) + (l.held ? ' holds the swift slot' : '') +
        '. <span class="co-sub">' + (l.lastAt ? 'Last lease line ' + esc(coClock(l.lastAt)) : '') + '</span></span></li>';
    });
    return rows.length ? '<ul class="co-lanes">' + rows.join('') + '</ul>' : '';
  }
  function coEntryRow(e, c) {
    var mine = /^Miles\b/.test(e.author || '');
    var who = mine ? 'Your note' : e.kind === 'lease' ? 'coord.py' : coShort(e.author);
    return '<li class="co-e ' + (mine ? 'mine' : e.kind) + '"><span class="co-e-t">' + esc(coClock(e.at)) + '</span>' + coGlyph(e.platform) +
      '<span class="co-e-who">' + esc(who) + (c ? ' <span class="co-e-job">· ' + esc(coTitle(c)) + '</span>' : '') + '</span>' +
      '<p class="co-e-text">' + esc(e.text) + '</p></li>';
  }
  function coFeed() {
    var seen = {}, rows = [];
    // What sessions said: coord.py's lease lines are summed up in the swift slot line and stay in each row's own list.
    coList().forEach(function (c) { (c.lastEntries || []).forEach(function (e) { if (e.kind !== 'lease' && !seen[e.id]) { seen[e.id] = 1; rows.push({ e: e, c: c }); } }); });
    rows.sort(function (a, b) { return String(b.e.at).localeCompare(String(a.e.at)) || String(b.e.id).localeCompare(String(a.e.id)); });
    return rows.slice(0, CO_FEED);
  }
  function coComposer() {
    var cmp = S.co.composer, c = cmp.id ? coById(cmp.id) : null, about = coAbout(c);
    var len = S.co.draft.trim().length;
    return '<form class="co-composer" data-wk-form="co-note"><label for="wk-co-text">Add a note to COORD</label>' +
      '<textarea id="wk-co-text" class="field" rows="3" maxlength="' + CO_MAX + '" placeholder="Say it the way you would in chat.">' + esc(S.co.draft) + '</textarea>' +
      '<label class="co-about"><span>About</span><select id="wk-co-about" class="field"><option value="">Everything</option>' +
      coList().filter(function (x) { return x.id !== 'coord-general'; }).map(function (x) { return '<option value="' + esc(x.id) + '"' + (x.id === cmp.id ? ' selected' : '') + '>' + esc(coTitle(x)) + '</option>'; }).join('') +
      '</select></label>' +
      '<p class="co-preview" id="wk-co-preview">Adds: Miles via COS web (signed-in): ' + esc((about ? 're ' + about + ': ' : '') + (S.co.draft.trim() || '...')) + '</p>' +
      '<p class="co-fine">A note is a request, not an approval. Sessions read it at their next COORD check.</p>' +
      (S.co.sendError ? '<p class="co-error" role="alert">' + esc(S.co.sendError) + '</p>' : '') +
      '<div class="co-row"><button type="submit" class="cx-btn co-add" id="wk-co-send"' + (!len || len > CO_MAX || S.co.sending ? ' disabled' : '') + '>' + (S.co.sending ? 'Adding…' : 'Add to COORD') + '</button>' +
      (coPhoneCapable() ? '<button type="button" class="cx-btn" data-wk="co-note-phone"' + (!len || len > CO_MAX || S.co.sending ? ' disabled' : '') + '>Approve on this phone</button>' : '') +
      '<button type="button" class="cx-btn quiet" data-wk="co-note-cancel">Cancel</button></div>' +
      (coPhoneCapable() ? '<p class="co-fine">Approve on this phone confirms the note with your phone key. It is still a record, not an approval.</p>' : '') + '</form>';
  }
  function coAnchor(id) { return S.co.composer && S.co.composer.anchor === id ? coComposer() : ''; }
  function coView() {
    var co = S.co, list = coList();
    if (!co.view && co.loading) return W.skeletonRows(4);
    var html = '';
    if (co.error) html += '<div class="cx-notice warn wk-note"><span>' + esc(rwNow(co.error)) + '</span></div>';
    if (co.sent) html += '<div class="cx-notice wk-note" role="status"><span>' + esc(co.sent) + '</span><button type="button" class="wk-text-btn" data-wk="co-sent-dismiss">Dismiss</button></div>';
    if (!co.view) return html;
    if (co.view.available === false) return html + '<p class="wk-muted wk-pad">' + esc(coUnavailableWords(co.view.reason)) + '</p>';
    // Share of the build: which platform owns each coordination, and the lines each wrote in the window.
    var lines = { claude: 0, codex: 0, cursor: 0 }, owns = { claude: 0, codex: 0, cursor: 0 };
    list.forEach(function (c) {
      (c.owners || []).forEach(function (o) { var p = coPlatform(o.platform); if (p) lines[p] += o.entries || 0; });
      var top = coPlatform(((c.owners || [])[0] || {}).platform); if (top) owns[top] += 1;
    });
    var total = lines.claude + lines.codex + lines.cursor;
    var ownedBy = CO_PLATFORMS.filter(function (p) { return owns[p[0]]; });
    var sentence = !list.length ? 'Nothing written to COORD in the last ' + CO_HOURS + ' hours.'
      : ownedBy.length === 1 ? ownedBy[0][1] + ' owns ' + (owns[ownedBy[0][0]] === list.length ? (list.length === 1 ? 'it' : 'all ' + list.length) : owns[ownedBy[0][0]] + ' of ' + list.length) + '.'
      : ownedBy.map(function (p) { return p[1] + ' owns ' + owns[p[0]]; }).join(', ') + '.';
    var held = (co.view.leases || []).filter(function (l) { return l && l.held; });
    var slot = held.length ? '<span class="co-slot held" aria-hidden="true"></span><span>Swift slot held by <b>' + esc(held[0].lane || held[0].holder || 'a lane') + '</b>' + (held[0].acquiredAt ? ' since ' + esc(coClock(held[0].acquiredAt)) : '') + '.</span>'
      : '<span class="co-slot" aria-hidden="true"></span><span>Swift slot free.' + ((co.view.leases || [])[0] && co.view.leases[0].lastEventAt ? ' <span class="co-sub">Last lease line ' + esc(coClock(co.view.leases[0].lastEventAt)) + '.</span>' : '') + '</span>';
    html += '<section class="co-sum" aria-label="Share of the build"><div><p class="co-sum-line">' + esc(sentence) + (total ? ' <b>Lines in the last ' + CO_HOURS + ' hours: ' + total + '.</b>' : '') + '</p>' +
      (total ? '<div class="co-share" role="img" aria-label="' + esc(CO_PLATFORMS.map(function (p) { return p[1] + ' ' + lines[p[0]]; }).join(', ')) + '">' +
        CO_PLATFORMS.map(function (p) { return lines[p[0]] ? '<i class="co-' + p[0] + '" style="width:' + (lines[p[0]] / total * 100).toFixed(1) + '%"></i>' : ''; }).join('') + '</div>' : '') +
      '<ul class="co-key">' + CO_PLATFORMS.map(function (p) { return '<li><span class="co-dot co-' + p[0] + '" aria-hidden="true"></span>' + p[1] + ' <b>' + lines[p[0]] + '</b></li>'; }).join('') + '</ul></div>' +
      '<p class="co-slot-line">' + slot + '</p></section>';
    html += '<div class="co-h"><h2 class="co-h2">Coordinations</h2><span class="co-sub">Grouped from COORD lines' + (co.at ? ', read ' + esc(coClock(new Date(co.at).toISOString())) : '') + '</span></div>';
    if (!list.length) html += '<p class="wk-muted wk-pad">No coordinations in the last ' + CO_HOURS + ' hours.</p>';
    html += '<ul class="co-jobs">' + list.map(function (c) {
      var open = !!co.open[c.id], owner = (c.owners || [])[0], segs = coSegments(c);
      var row = '<li class="co-job"><button type="button" class="co-job-head" data-wk="co-toggle" data-id="' + esc(c.id) + '" aria-expanded="' + open + '">' +
        '<span class="co-job-id"><span class="co-title">' + esc(coTitle(c)) + '</span>' + (c.versions && c.versions.length && !coVersionsInTitle(c) ? '<span class="co-ver">' + esc(c.versions.map(function (v) { return (v.product === 'server' ? 'server ' : v.product === 'control' ? 'Control ' : v.product === 'glasses' ? 'glasses ' : '') + v.token; }).join(' + ')) + '</span>' : '') + '</span>' +
        '<span class="co-state">' + coStateWord(c) + '</span>' +
        coWho(c) +
        (segs || '') + '<span class="co-now">' + coNow(c) + '</span>' +
        (c.stateReason ? '<span class="co-flag">' + esc(c.stateReason) + '</span>' : '') + '</button>';
      if (open) {
        row += '<div class="co-more">' + (coSteps(c) || '<p class="wk-muted">No steps written. A session counts its steps with STEP n/N or MILESTONE lines.</p>') +
          '<div class="co-more-side">' + coLanes(c) + coAnchor(c.id) +
          (S.co.composer && S.co.composer.anchor === c.id ? '' : '<div class="co-acts"><button type="button" class="cx-btn" data-wk="co-note-open" data-id="' + esc(c.id) + '">' + icon('compose') + 'Add a note</button></div>') +
          '<h3 class="co-h3">Latest on this</h3><ul class="co-feed">' + (c.lastEntries || []).slice().reverse().map(function (e) { return coEntryRow(e, null); }).join('') + '</ul></div></div>';
      }
      return row + '</li>';
    }).join('') + '</ul>';
    html += '<div class="co-h"><h2 class="co-h2">Latest in COORD</h2></div>' + coAnchor('feed') +
      '<ul class="co-feed">' + coFeed().map(function (r) { return coEntryRow(r.e, r.c); }).join('') + '</ul>' +
      '<p class="co-sub co-foot">' + esc((co.view.source && co.view.source.file) || 'COORD') + ', the last ' + CO_HOURS + ' hours.</p>';
    return html;
  }
  function coOpenComposer(id) {
    if (!coUsable()) return;   // 7.0.130: no log to write to (the bar's Add a note or a stale tap)
    S.co.composer = { id: id || '', anchor: id || 'feed' }; S.co.sendError = ''; S.co.sent = '';
    if (id) S.co.open[id] = true;
    renderList();
    var box = $('wk-co-text');
    if (box) { box.focus({ preventScroll: true }); if (box.scrollIntoView) box.scrollIntoView({ block: 'center', behavior: scrollBehavior() }); }
  }
  // 7.0.128: the phone can confirm a note when the Mac's phone approval is on (the same capability as the session composer).
  function coPhoneCapable() { try { return !!(W.webKey && W.webKey.capable()); } catch (_e) { return false; } }
  var CO_PHONE_ERRORS = { no_phone_key: 'No phone has a key yet. Set one up on the approval page first.', handoff_cap_reached: 'Too many notes are waiting for your phone. Finish one, or wait a few minutes.',
    origin_unavailable: 'Your Mac does not know its Tailscale name yet, so the approval page cannot open.', phone_approval_unavailable: 'Phone approval is turned off on the Mac.' };
  function coPhone() {
    var text = coNoteText();
    if (!text || text.length > CO_MAX || S.co.sending || !S.co.composer || !coPhoneCapable()) return;
    var id = S.co.composer.id, body = { text: text };
    if (id) body.coordinationId = id;
    S.co.sending = true; S.co.sendError = ''; renderList();
    api('/api/coord/note/handoff', { method: 'POST', body: body }).then(function (d) {
      S.co.sending = false;
      if (!d || d.ok !== true || !W.webKey.signerUrlOk(d.signerUrl)) { S.co.sendError = 'The approval page could not be opened. Your note is still here.'; renderList(); return; }
      S.co.sent = 'Opening the approval page.'; renderList();
      window.location.assign(d.signerUrl);
    }, function (err) {
      S.co.sending = false;
      var code = err && err.status === 403 ? 'web_session_required' : err && err.code;
      S.co.sendError = ((code && (CO_PHONE_ERRORS[code] || CO_ERRORS[code])) || (err && err.message) || 'The approval page could not be opened.') + ' Your note is still here.';
      renderList();
    });
  }
  // A note is one COORD line: line breaks become spaces (the server refuses control characters).
  function coNoteText() { return S.co.draft.replace(/\s*[\r\n]+\s*/g, ' ').trim(); }
  var CO_ERRORS = {
    web_session_required: 'Notes can only be added from a signed-in COS Control Web.',
    text_required: 'Write the note first.', text_too_long: 'That note is too long. Keep it under 2,000 characters.',
    text_control_chars: 'That note has characters COORD cannot hold. Remove them and try again.',
    text_looks_like_entry: 'A note cannot start like a COORD entry or heading. Start it with your own words.',
    coordination_unknown: 'That coordination is no longer in the last 48 hours. Pick another, or Everything.',
    coordination_id_invalid: 'That coordination could not be found. Pick another, or Everything.',
    coord_file_not_found: 'No COORD file was found on your Mac.', coord_lock_busy: 'COORD was busy. Try again in a moment.'
  };
  function coSend() {
    var text = coNoteText();
    if (!text || text.length > CO_MAX || S.co.sending || !S.co.composer) return;
    var id = S.co.composer.id, body = { text: text };
    if (id) body.coordinationId = id;
    S.co.sending = true; S.co.sendError = ''; renderList();
    api('/api/coord/note', { method: 'POST', body: body }).then(function (d) {
      var at = d && d.entry && d.entry.at;
      S.co.sending = false; S.co.draft = ''; S.co.composer = null;
      S.co.sent = 'Added to COORD' + (at ? ' at ' + coClock(at) : '') + '. Sessions read it at their next COORD check.';
      renderList(); return coLoad(true);
    }, function (err) {
      S.co.sending = false;
      var code = err && err.status === 403 ? 'web_session_required' : err && err.code;
      S.co.sendError = ((code && CO_ERRORS[code]) || (err && err.status === 404 ? 'This server does not take notes yet. Update COS on your Mac.' : (err && err.message) || 'The note was not added.')) + ' Your note is still here.';
      renderList(); var box = $('wk-co-text'); if (box) box.focus({ preventScroll: true });
    });
  }

  // ── render ───────────────────────────────────────────────
  function body() {
    if (!S.tasks) return W.skeletonRows(5);
    if (S.tab === 'review') return decisionQueue(false);
    if (S.tab === 'history') return decisionQueue(true);
    if (S.tab === 'focus') return focusView();
    if (S.tab === 'sort') return sortView();
    if (S.tab === 'waiting') return waitingView();
    if (S.tab === 'coord') return coView();
    return board();
  }
  function listHtml() {
    return '<div class="cx wk" data-tint="work" data-tab="' + esc(S.tab) + '">' + hero() + captureForm() +
      '<div class="wk-controls">' + tabs() + (S.tab === 'coord' ? '' : filters()) + '</div>' + (S.tab === 'coord' ? '' : notices()) + body() + '</div>';
  }
  // Every scroller marked data-keep keeps its place across a repaint; the page keeps its own.
  function writeList(html) {
    var active = document.activeElement, keep = active && pane.contains(active) && active.id ? active.id : null;
    var caret = keep && typeof active.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd] : null;
    var places = {};
    pane.querySelectorAll('[data-keep]').forEach(function (el) { places[el.getAttribute('data-keep')] = [el.scrollLeft, el.scrollTop]; });
    var y = window.scrollY;
    pane.innerHTML = html; PAINT.html = html; S.viewWaiting = false;
    pane.querySelectorAll('[data-keep]').forEach(function (el) { var p = places[el.getAttribute('data-keep')]; if (p) { el.scrollLeft = p[0]; el.scrollTop = p[1]; } });
    if (Math.abs(window.scrollY - y) > 1) window.scrollTo(window.scrollX, y);
    if (keep) { var el = $(keep); if (el) { el.focus({ preventScroll: true }); if (caret) { try { el.setSelectionRange(caret[0], caret[1]); } catch (_e) {} } } }
  }
  function renderList() { clearTimeout(PAINT.timer); PAINT.timer = null; writeList(listHtml()); }
  function keepFilterFocus() { var b = $('wk-filter-btn'); if (b && b.focus) b.focus({ preventScroll: true }); }
  // A7: a scroll the page makes for you jumps instead of gliding when the system asks for reduced motion.
  function scrollBehavior() { return window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'; }
  function render() {
    var r = W.parseRoute();
    if (r.pane !== 'work') return;
    if (!r.args.length) return renderList();
    PAINT.html = '';
    if (r.args[1] === 'start') return renderStart(r.args[0]);
    if (r.args[1] === 'edit') return renderEdit(r.args[0]);
    return renderDetail(r.args[0]);
  }
  function current() { var r = W.parseRoute(); return r.args.length ? itemFor(r.args[0]) : null; }

  // ── events (delegated on the pane) ───────────────────────
  pane.addEventListener('click', function (e) {
    var t = e.target.closest('[data-wk]');
    if (S.moreOpen && !e.target.closest('.wk-more')) { S.moreOpen = false; if (!t) { renderList(); return; } }
    if (!t || t.disabled) return;
    var act = t.getAttribute('data-wk'), id = t.getAttribute('data-id'), it;
    // A tap on the card's own controls first lets go of the Work chat box, so its repaint is not held for the keyboard.
    if (act !== 'chat-plan' && chatComposerFocused()) { var held = $('wk-chat-text'); if (held) held.blur(); S.chatDeferred = false; }
    switch (act) {
      case 'refresh': if (S.tab === 'coord') { S.co.sent = ''; renderList(); return coLoad(true); } return refreshAll();
      case 'capture-toggle':
        S.captureOpen = !S.captureOpen;
        if (S.captureOpen && !S.captureDomain) S.captureDomain = S.domain || ((S.domains || [])[0] || {}).name || '';
        renderList(); if (S.captureOpen) { var f = $('wk-capture-text'); if (f) f.focus(); }
        return;
      case 'tab':
        S.tab = t.getAttribute('data-tab'); S.moreOpen = false; S.pendingComplete = null; persist();
        if (S.tab === 'sort' && !S.intake && !S.intakeLoading) loadIntake(true);
        if (S.tab === 'waiting') { S.waiting = null; S.dropped = null; loadWaiting(); }
        if (S.tab === 'coord' && !S.co.loading && (!S.co.view || Date.now() - S.co.at > 30000)) coLoad(true);
        if (W.parseRoute().args.length) return W.go('work');
        window.scrollTo(0, 0);
        return renderList();
      case 'more': S.moreOpen = !S.moreOpen; return renderList();
      case 'co-toggle': S.co.open[id] = !S.co.open[id]; return renderList();
      case 'co-note-open': return coOpenComposer(id || '');
      case 'co-note-cancel': S.co.composer = null; S.co.draft = ''; S.co.sendError = ''; return renderList();
      case 'co-note-phone': { var pb = $('wk-co-text'); if (pb) S.co.draft = pb.value; return coPhone(); }
      case 'co-sent-dismiss': S.co.sent = ''; return renderList();
      // 7.0.110 8A: Filter opens and closes the choices; an x resets its one filter. Focus stays on Filter either way
      // (the x it was on is gone), without scrolling the page.
      case 'filters': S.filtersOpen = !S.filtersOpen; renderList(); keepFilterFocus(); return;
      case 'filter-reset': if (resetFilter(t.getAttribute('data-filter'))) { renderList(); keepFilterFocus(); } return;
      case 'clear': S.q = ''; S.meaning = null; return renderList();
      case 'open': return W.go('work', [id]);
      case 'back': return W.goBack();
      case 'start':
        it = itemFor(id);
        if (it && S.start[it.wid] && (!requestOpen(S.start[it.wid]) && S.start[it.wid].request || S.start[it.wid].pollStopped)) delete S.start[it.wid];
        return W.go('work', [id, 'start']);
      case 'edit': return W.go('work', [id, 'edit']);
      case 'meeting': return W.go('meetings', [t.getAttribute('data-domain'), t.getAttribute('data-month'), t.getAttribute('data-file')]);
      case 'session': return W.go('sessions', [t.getAttribute('data-provider'), t.getAttribute('data-sid')]);
      case 'dismiss-note': S.note = ''; return render();
      case 'dismiss-error': S.mutationError = ''; return render();
      case 'show-all-decisions': S.showAllDecisions = !S.showAllDecisions; return renderList();
      case 'hide': case 'restore':
        var a = (S.open || []).filter(function (x) { return x.id === t.getAttribute('data-rid'); })[0];
        if (!a) return;
        if (act === 'hide') S.hidden[a.id] = signature(a); else delete S.hidden[a.id];
        W.writeStore(STORE + '.hidden', S.hidden);
        return renderList();
      case 'mentioned': S.mentionedOpen = !S.mentionedOpen; return renderList();
      case 'mentioned-all': S.mentionedAll = true; return renderList();
      case 'column-all': S.columnAll[t.getAttribute('data-stage')] = true; return renderList();
      case 'search-all': S.domain = ''; S.scope = 'all'; return renderList();
      case 'scope-link':
        S.q = ''; S.domain = ''; S.scope = t.getAttribute('data-scope');
        var matches = items().filter(function (x) { return inView(x, S.scope, ''); });
        if (matches.length === 1) return W.go('work', [matches[0].id]);
        return renderList();
      case 'complete-yes': it = itemFor(id); if (it) moveStage(it, 'complete'); return;
      case 'complete-no': S.pendingComplete = null; S.completeHere = false; return render();
      case 'copy-id':
        it = itemFor(id); if (!it || !canExport(it.task) || t.copyPending) return;
        clearTimeout(t.copyReset);
        t.copyPending = true;
        t.textContent = 'Copying…';
        W.copyText(workId(it.task)).then(function () {
          t.copyPending = false;
          t.textContent = '✓ Copied';
          t.copyReset = setTimeout(function () { t.innerHTML = icon('copy') + ' Copy task ID'; }, 5000);
        }, function () {
          t.copyPending = false;
          t.textContent = 'Retry copy';
          W.toast('Could not copy the task ID. Tap Retry copy to try again.');
        });
        return;
      case 'copy-context':
        it = itemFor(id); if (!it || !canExport(it.task)) return;
        W.copyText(contextText(it.task)).then(function () {
          W.toast('Task context copied. Paste it into a session to resolve and link this task.');
        }, function (err) { W.toast(err.message || 'Could not copy to the clipboard. Try again.'); });
        return;
      case 'copy-session':
        W.copyText(t.getAttribute('data-sid')).then(function () { W.toast('Copied session ID'); }, function (err) { W.toast(err.message); });
        return;
      case 'start-send': it = itemFor(id); if (it) sendStart(it); return;
      case 'reply-open': case 'reply-cancel':
        it = itemFor(id); if (it && S.reply[it.wid]) { S.reply[it.wid].open = act === 'reply-open'; renderDetail(it.id); } return;
      case 'reply-send': it = itemFor(id); if (it) sendReply(it, t.getAttribute('data-intent')); return;
      case 'reply-reset': it = itemFor(id); if (it) { delete S.reply[it.wid]; delete S.activity[it.wid]; renderDetail(it.id); } return;
      case 'chat-plan':
        it = current(); if (!it) return;
        var draftBox = $('wk-chat-text'); if (draftBox) { chatOf(it.wid).draft = draftBox.value; draftBox.blur(); }
        chatPlan(it); return;
      case 'chat-plan-again': case 'chat-start-new':
        it = current(); var again = it && chatFindRound(it.wid, t.getAttribute('data-key')); if (!again) return;
        if (act === 'chat-plan-again') chatPlan(it, again.key); else chatStartNewSession(it, again);
        return;
      case 'chat-send': case 'chat-confirm': case 'chat-cancel': case 'chat-skip': case 'chat-stop': case 'chat-again': case 'chat-check': case 'chat-remove':
        it = current(); var round = it && chatFindRound(it.wid, t.getAttribute('data-key')); if (!round) return;
        var ids = String(t.getAttribute('data-ids') || '').split(',').filter(Boolean);
        if (act === 'chat-send') chatAskSend(it, round, ids);
        else if (act === 'chat-confirm') chatConfirmSend(it, round);
        else if (act === 'chat-cancel') { round.confirm = null; renderDetail(it.id); }
        else if (act === 'chat-skip') { ids.forEach(function (x) { round.skipped[x] = true; }); round.confirm = null; chatTouch(chatOf(it.wid)); renderDetail(it.id); }
        else if (act === 'chat-stop') chatStop(it, round);
        else if (act === 'chat-again') chatAgain(it, round);
        else if (act === 'chat-remove') chatRemove(it, round);
        else { if (round.state === 'quiet') round.state = 'sending'; round.error = ''; round.pollSince = 0; round.pollStopped = false; chatSchedule(it.wid, round.key, 0); renderDetail(it.id); }
        return;
      case 'chat-caps': loadChatCaps(true); return;
      case 'show-workspace': var ws = $('wk-agent-workspace'); if (ws && ws.scrollIntoView) ws.scrollIntoView({ block: 'start', behavior: scrollBehavior() }); return;
      case 'inspect': case 'inspect-clear':
        it = itemFor(id); if (!it) return;
        if (act === 'inspect') S.inspect[it.wid] = t.getAttribute('data-sid'); else delete S.inspect[it.wid];
        renderDetail(it.id);
        var wsp = $('wk-agent-workspace'); if (act === 'inspect' && wsp && wsp.scrollIntoView) wsp.scrollIntoView({ block: 'start', behavior: scrollBehavior() });
        return;
      case 'complete-here': it = itemFor(id); if (it) { S.pendingComplete = it.wid; S.completeHere = true; renderDetail(it.id); } return;
      case 'link-meeting':
        it = itemFor(id); if (!it) return;
        if (S.linkMeeting && S.linkMeeting.wid === it.wid) { S.linkMeeting = null; return renderDetail(it.id); }
        S.linkMeeting = { wid: it.wid, month: thisMonth(), q: '', list: null };
        loadPickerMeetings(); renderDetail(it.id);
        return;
      case 'link-meeting-pick': it = current(); if (it) linkMeeting(it, t.getAttribute('data-rid')); return;
      case 'edit-save': it = current(); if (it) editSave(it); return;
      case 'edit-cancel':
        it = current(); if (!it) return W.goBack();
        if (editState(it).dirty) { editState(it).confirming = true; return renderEdit(it.id); }
        delete S.edit[it.wid]; return W.goBack();
      case 'edit-discard': it = current(); if (it) delete S.edit[it.wid]; return W.goBack();
      case 'edit-keep': it = current(); if (it) { editState(it).confirming = false; renderEdit(it.id); } return;
      case 'edit-refresh': loadBoard(true); return;
      case 'task-patch': it = current(); if (it) taskPatch(it, t.getAttribute('data-patch'), t.getAttribute('data-stage')); return;
      case 'intake-refresh': return loadIntake(true);
      case 'resolve': return resolveIntake(t.getAttribute('data-iid'), t.getAttribute('data-action-kind'));
      case 'dismiss-rest':
        var g = sortGroups()[S.sortIndex]; if (g) dismissRest(g.items.map(function (x) { return x.id; }));
        return;
      case 'undo': return undoIntake();
      case 'sort-prev': S.sortGroupId = ''; S.sortIndex = Math.max(0, S.sortIndex - 1); return renderList();
      case 'sort-later': var n = sortGroups().length; S.sortGroupId = ''; S.sortIndex = n ? (S.sortIndex + 1) % n : 0; return renderList();
      case 'card-keep': case 'card-drop':
        var task = (S.tasks || []).filter(function (x) { return identity(x) === id; })[0];
        if (task) batchOp(task, act === 'card-keep' ? 'stage' : 'drop', act === 'card-keep' ? { workStage: 'planned' } : null);
        return;
      // The fourth review: the page's Refresh (refreshAll) reads the board and Intake, not this list, so its own button stays,
      // named for what it does ("Check again"), not a second Refresh.
      case 'waiting-refresh': return loadWaiting();
      case 'waiting-mode': S.waitingDropped = t.getAttribute('data-mode') === 'dropped'; renderList(); return loadWaiting();
      case 'batch':
        var list = (S.waitingDropped ? S.dropped : S.waiting) || [];
        var row = list.filter(function (x) { return x.id === id && x.domain === t.getAttribute('data-domain'); })[0];
        if (!row) return;
        var op = t.getAttribute('data-op');
        if (op === 'done') return batchOp(row, 'stage', { workStage: 'complete' });
        if (op === 'checkIn') {
          var input = pane.querySelector('[data-wk-checkin="' + CSS.escape(id) + '"]');
          var next = input && input.value ? input.value : localDay(new Date(Date.now() + 7 * 86400000));
          return batchOp(row, 'checkIn', { checkIn: next });
        }
        return batchOp(row, op);
    }
  });
  pane.addEventListener('change', function (e) {
    var el = e.target, it;
    if (el.hasAttribute('data-wk-select')) {
      var name = el.getAttribute('data-wk-select');
      if (name === 'domain') S.domain = el.value;
      else if (name === 'scope') S.scope = el.value;
      else if (name === 'order') { S.orders[orderKey()] = el.value; persist(); }
      S.pendingComplete = null;
      return renderList();
    }
    if (el.hasAttribute('data-wk-stage')) { it = itemFor(el.getAttribute('data-wk-stage')); if (it) moveStage(it, el.value); return; }
    if (el.hasAttribute('data-wk-chat')) {
      chatStore[el.getAttribute('data-wk-chat') === 'effort' ? 'effort' : 'planner'] = el.value; chatStore.prefsAt = Date.now(); chatSave(true);
      it = current(); if (it) chatSyncComposer(it);
      return;
    }
    if (el.id === 'wk-capture-domain') { S.captureDomain = el.value; return renderList(); }
    if (el.id === 'wk-co-about' && S.co.composer) { S.co.composer.id = el.value; var box = $('wk-co-text'); if (box) S.co.draft = box.value; renderList(); var again = $('wk-co-about'); if (again) again.focus({ preventScroll: true }); return; }
    if (el.id === 'wk-link-month' && S.linkMeeting) { if (/^\d{4}-\d{2}$/.test(el.value)) { S.linkMeeting.month = el.value; loadPickerMeetings(); it = current(); if (it) renderDetail(it.id); } return; }
    if (el.name === 'wk-mode' || el.hasAttribute('data-wk-start')) {
      it = current(); if (!it) return;
      var st = startState(it);
      // Control audit P1: leaving the note (change fires on blur) keeps the form, so the first tap on Send lands. The
      // input handler already keeps st.note and Send's state current.
      if (el.getAttribute('data-wk-start') === 'note') { st.note = el.value; return; }
      if (el.name === 'wk-mode') {
        st.mode = el.value; st.fromSaved = false;
        var rows = sessionChoices(it).filter(function (c) { return st.mode !== 'fork' || FORKABLE[c.provider]; });
        if (st.mode !== 'newSession' && !rows.some(function (c) { return c.sessionId === st.sessionId; })) st.sessionId = rows.length ? rows[0].sessionId : '';
      } else if (el.getAttribute('data-wk-start') === 'session') { st.sessionId = el.value; st.fromSaved = false; }
      else if (el.getAttribute('data-wk-start') === 'model') { st.model = el.value; st.fromSaved = false; st.modelPicked = true; }
      return renderStart(it.id);
    }
    // Control audit P1: leaving a field (change fires on blur) updates the editor in place. Rebuilding it here removed the
    // Save a mouse or finger was already pressing, so the first tap after typing did nothing.
    if (el.hasAttribute('data-wk-edit')) { it = current(); if (it) { var ed = editState(it); ed[el.getAttribute('data-wk-edit')] = el.value; editSync(it, true); } }
  });
  var typing = null;
  pane.addEventListener('input', function (e) {
    var el = e.target, it;
    if (el.id === 'wk-q') {
      S.q = el.value;
      clearTimeout(typing); typing = setTimeout(renderList, 180);
      return;
    }
    if (el.id === 'wk-co-text') {
      S.co.draft = el.value; if (S.co.sendError) S.co.sendError = '';
      var cmp = S.co.composer, c = cmp && cmp.id ? coById(cmp.id) : null, about = coAbout(c), n = coNoteText().length;
      var pv = $('wk-co-preview'); if (pv) pv.textContent = 'Adds: Miles via COS web (signed-in): ' + (about ? 're ' + about + ': ' : '') + (coNoteText() || '...');
      var sb = $('wk-co-send'); if (sb) sb.disabled = !n || n > CO_MAX || S.co.sending;
      var pb2 = pane.querySelector('[data-wk="co-note-phone"]'); if (pb2) pb2.disabled = !n || n > CO_MAX || S.co.sending;
      return;
    }
    if (el.id === 'wk-capture-text') {
      S.captureText = el.value;
      var b = pane.querySelector('.wk-capture [type="submit"]');
      if (b) b.disabled = !(S.captureText.trim() && domainNames().indexOf(S.captureDomain) >= 0 && !S.captureBusy);
      return;
    }
    if (el.id === 'wk-link-q' && S.linkMeeting) {
      S.linkMeeting.q = el.value;
      clearTimeout(typing); typing = setTimeout(function () { var cur = current(); if (cur) { renderDetail(cur.id); var q = $('wk-link-q'); if (q) { q.focus(); try { q.setSelectionRange(q.value.length, q.value.length); } catch (_e) {} } } }, 200);
      return;
    }
    if (el.id === 'wk-chat-text') {
      it = current(); if (!it) return;
      var cc = chatOf(it.wid); cc.draft = el.value; cc.draftAt = Date.now(); if (cc.error) cc.error = '';
      chatTouch(cc); chatSyncComposer(it); chatKeepInView();
      return;
    }
    if (el.hasAttribute('data-wk-reply')) {
      it = itemFor(el.getAttribute('data-wk-reply')); var rr = it && S.reply[it.wid]; if (!rr) return;
      rr.text = el.value;
      var rs = pane.querySelector('[data-wk="reply-send"]'); if (rs) rs.disabled = !rr.text.trim() || rr.text.trim().length > 2000 || rr.sending;
      return;
    }
    if (el.getAttribute('data-wk-start') === 'note') {
      it = current(); if (!it) return;
      var st = startState(it); st.note = el.value;
      var send = pane.querySelector('[data-wk="start-send"]'); if (send) send.disabled = !!startProblem(it, st) || st.sending || !!blockingHandoff(it);
      return;
    }
    if (el.hasAttribute('data-wk-edit')) {
      it = current(); if (!it) return;
      var ed = editState(it); ed[el.getAttribute('data-wk-edit')] = el.value;
      editSync(it, false);
    }
  });
  // Work chat: Command or Control Return plans (Control's shortcut); Return adds a line.
  pane.addEventListener('keydown', function (e) {
    if (e.target && e.target.id === 'wk-chat-text' && e.key === 'Enter' && (e.metaKey || e.ctrlKey) && !e.isComposing) {
      e.preventDefault();
      var plan = $('wk-cmp-plan'); if (plan && !plan.disabled) plan.click();
    }
  });
  pane.addEventListener('focusin', function (e) { if (e.target && e.target.id === 'wk-chat-text') setTimeout(chatKeepInView, 320); });
  pane.addEventListener('focusout', function (e) {
    if (startModelsLate && e.target && e.target.getAttribute && e.target.getAttribute('data-wk-start') === 'model') {
      startModelsLate = false;
      setTimeout(function () {
        var r = W.parseRoute(), cur = current();
        if (!cur || r.pane !== 'work' || r.args[1] !== 'start') return;
        if (startInUse()) startModelsInPlace(startState(cur)); else renderStart(cur.id);
      }, 0);
      return;
    }
    if (!e.target || e.target.id !== 'wk-chat-text') return;
    chatSave(true);
    if (S.chatDeferred) setTimeout(function () { if (!chatComposerFocused()) chatRepaintCurrent(); }, 0);
  });
  // The keyboard opening or closing, and the Duo folding or unfolding, change what is visible: keep the box in view and
  // the draft saved. The draft is in this browser's storage, so a reload or a page Safari dropped comes back with it.
  if (window.visualViewport) window.visualViewport.addEventListener('resize', function () { var b = $('wk-chat-text'); if (b) { chatGrow(b); chatKeepInView(); } });
  window.addEventListener('resize', function () { var b = $('wk-chat-text'); if (b) { chatSave(true); chatGrow(b); } });
  window.addEventListener('pagehide', function () { chatSave(true); });
  document.addEventListener('visibilitychange', function () { if (document.hidden) chatSave(true); });
  pane.addEventListener('submit', function (e) {
    var f = e.target.getAttribute('data-wk-form');
    if (!f) return;
    e.preventDefault();
    if (f === 'capture') return capture();
    if (f === 'co-note') { var nb = $('wk-co-text'); if (nb) S.co.draft = nb.value; return coSend(); }
    if (f === 'search') { clearTimeout(typing); S.q = ($('wk-q') || {}).value || ''; renderList(); if (S.tab === 'board') searchMeaning(); }
  });
  // Sort's keys (j, k, s, e), as in Control, while Sort is showing and nothing is being typed.
  document.addEventListener('keydown', function (e) {
    var r = W.parseRoute();
    if (r.pane !== 'work' || r.args.length || S.tab !== 'sort' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.repeat && e.key === 'e') return;   // a held key decides once
    if (e.target.closest && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
    var groups = sortGroups(), n = groups.length;
    if (e.key === 'j' || e.key === 'k' || e.key === 's') S.sortGroupId = '';
    if (e.key === 'j') S.sortIndex = Math.min(Math.max(0, n - 1), S.sortIndex + 1);
    else if (e.key === 'k') S.sortIndex = Math.max(0, S.sortIndex - 1);
    else if (e.key === 's') S.sortIndex = n ? (S.sortIndex + 1) % n : 0;
    else if (e.key === 'e') {
      var g = groups[S.sortIndex]; if (!g) return;
      if (g.cards.length) batchOp(g.cards[0], 'stage', { workStage: 'planned' });
      else if (g.items.length) resolveIntake(g.items[0].id, 'accept');
      return;
    } else return;
    e.preventDefault(); renderList();
  });

  W.registerPane('work', {
    sessionModels: loadWorkModels,
    sessionEfforts: function () { return WM.efforts || null; },
    defaultSessionModel: defaultNewModel,
    load: function (args) {
      // #/work/sort (the Today home's "From today's meetings" link): open Sort on today's group, and leave the list's
      // own address in history so Back returns to where the link was.
      if (args[0] === 'sort') {
        S.tab = 'sort'; S.sortGroupId = ''; S.sortIndex = 0; S.moreOpen = false;
        if (!S.intake && !S.intakeLoading) loadIntake(true);
        W.replace('#/work');
        return;
      }
      startPoll(); resumeHandoffPolls();
      // After Today decided a suggestion (intakeChanged), the board and Intake are read again on any route, a card
      // included, and the read starts before the first paint, so a new card waits for it instead of reading as gone.
      if (S.reloadNext && !S.loading) { S.reloadNext = false; loadBoard(); }
      render();   // one paint now; loads that finish later go through backgroundPaint
      if (S.tab === 'coord' && !args.length && !S.co.loading && (!S.co.view || Date.now() - S.co.at > 30000)) coLoad(true);
      if (!S.tasks && !S.loading) loadBoard();
      else if (!args.length && Date.now() - S.loadedAt > 60000 && !S.loading) loadBoard();
    },
    leave: function () { stopPoll(); stopHandoffPolls(); chatSave(true); },
    // For web-control/work-composer-web.test.ts: Work chat's steps, run against a fake server.
    // For web-control/work-filters-7110-web.test.ts: the list and the filter model.
    _coord: { S: S, view: coView, load: coLoad, send: coSend, phone: coPhone, segments: coSegments, short: coShort, hero: coHeroLine },
    _filters: { S: S, filters: filters, listHtml: listHtml, renderList: renderList, changed: changedFilters, reset: resetFilter, scrollBehavior: scrollBehavior },
    _chat: { S: S, WM: WM, catalog: workModelCatalog, of: chatOf, plan: chatPlan, send: chatSend, stop: chatStop, again: chatAgain, poll: chatPoll, caps: loadChatCaps, readCaps: chatReadCaps,
      find: chatFindRound, planBody: chatPlanBody, context: chatContext, meter: chatMeter, readPlan: chatReadPlan, readInput: chatReadInput,
      store: function () { return chatStore; }, save: chatSave, timers: CHAT_TIMERS, render: renderDetail, renderStart: renderStart, renderEdit: renderEdit, sortView: sortView, restore: chatRestored, item: itemFor,
      mergeIn: function () { chatMergeIn(chatReadDisk()); }, limits: { questionChars: CHAT_MAX, pollMaxMs: CHAT_POLL.max } },
    // The Ask sheet's "Find a task about this": open the board on this query and ask by meaning.
    search: function (q) { S.q = String(q || ''); S.tab = 'board'; render(); searchMeaning(); },
    // Back unwinds one step: Start work and Edit go to the card, the card to the list.
    up: function (args) { return args.length >= 2 ? [args[0]] : null; },
    // Today's overlay (panes/today-actions.js) decided a suggestion through this pane's route. The next time Work opens,
    // on the list, Sort or a card (Today's "Open card"), load() reads the board again, and Intake after it.
    intakeChanged: function () { S.intake = null; SPLIT = null; S.reloadNext = true; }
  });
})();
