/**
 * Control Web usability audit (7.0.93), items C1 to C5: the Sessions reader's activity block, reply status and queue,
 * and Messages' search and archive Find, run from app.js's and panes/messages.js's own text on a small DOM that parses
 * the HTML they write. Node identity and focus are what is under test: a focused Stop or Edit must be the same element
 * after a repaint, focus on a row that went must land somewhere useful, and the search box must never be replaced
 * under an IME composition. Spoken output is not verified here (that needs VoiceOver or NVDA); the live regions are.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = readFileSync(join(HERE, 'app.js'), 'utf8')
const MSG = readFileSync(join(HERE, 'panes/messages.js'), 'utf8')
function between(src: string, from: string, to: string): string {
  const a = src.indexOf(from), b = src.indexOf(to, a + from.length)
  if (a < 0 || b < 0) throw new Error('marker moved: ' + (a < 0 ? from : to))
  return src.slice(a, b)
}
const flush = async () => { for (let i = 0; i < 24; i++) await Promise.resolve() }
const esc = (s: unknown) => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]!)

// ── a small DOM that parses what the panes write ─────────────────────────────────────────────────────────────────────
const VOID = new Set(['input', 'br', 'img', 'hr', 'meta', 'link', 'source', 'use', 'path', 'circle'])
const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_m, k) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" } as Record<string, string>)[k]!)
type Listener = (e: any) => void
class Node {
  parentNode: El | null = null
  constructor(public doc: Doc, public nodeType: number) {}
  get nextSibling(): Node | null { const p = this.parentNode; if (!p) return null; const i = p.childNodes.indexOf(this); return p.childNodes[i + 1] ?? null }
  get isConnected(): boolean { let n: Node | null = this; while (n) { if (n === this.doc.body) return true; n = n.parentNode } return false }
}
class Text extends Node {
  constructor(doc: Doc, public nodeValue: string) { super(doc, 3) }
  get textContent() { return this.nodeValue }
}
class El extends Node {
  childNodes: Node[] = []
  attributes: Array<{ name: string; value: string }> = []
  listeners: Record<string, Listener[]> = {}
  value = ''
  selectionStart = 0
  selectionEnd = 0
  scrolled = 0
  constructor(doc: Doc, public tagName: string) { super(doc, 1) }
  get firstChild() { return this.childNodes[0] ?? null }
  get firstElementChild() { return (this.childNodes.find(n => n.nodeType === 1) as El) ?? null }
  get id() { return this.getAttribute('id') || '' }
  set id(v: string) { this.setAttribute('id', v) }
  get className() { return this.getAttribute('class') || '' }
  set className(v: string) { this.setAttribute('class', v) }
  get hidden() { return this.hasAttribute('hidden') }
  set hidden(v: boolean) { if (v) this.setAttribute('hidden', ''); else this.removeAttribute('hidden') }
  get disabled() { return this.hasAttribute('disabled') }
  set disabled(v: boolean) { if (v) this.setAttribute('disabled', ''); else this.removeAttribute('disabled') }
  get classList() {
    const get = () => this.className.split(/\s+/).filter(Boolean)
    const put = (l: string[]) => this.setAttribute('class', l.join(' '))
    return {
      contains: (c: string) => get().includes(c),
      add: (c: string) => { if (!get().includes(c)) put([...get(), c]) },
      remove: (c: string) => put(get().filter(x => x !== c)),
      toggle: (c: string, on?: boolean) => { const want = on ?? !get().includes(c); if (want) { if (!get().includes(c)) put([...get(), c]) } else put(get().filter(x => x !== c)); return want },
    }
  }
  getAttribute(k: string) { const a = this.attributes.find(x => x.name === k); return a ? a.value : null }
  hasAttribute(k: string) { return this.attributes.some(x => x.name === k) }
  setAttribute(k: string, v: unknown) { const a = this.attributes.find(x => x.name === k); if (a) a.value = String(v); else this.attributes.push({ name: k, value: String(v) }); if (k === 'value' && this.tagName === 'INPUT' && !this.valueSet) this.value = String(v) }
  valueSet = false
  removeAttribute(k: string) { this.attributes = this.attributes.filter(x => x.name !== k) }
  appendChild(n: Node) { return this.insertBefore(n, null) }
  insertBefore(n: Node, ref: Node | null) {
    if (n.parentNode) n.parentNode.removeChild(n)
    const i = ref ? this.childNodes.indexOf(ref) : -1
    if (i < 0) this.childNodes.push(n); else this.childNodes.splice(i, 0, n)
    n.parentNode = this
    return n
  }
  removeChild(n: Node) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); n.parentNode = null; return n }
  replaceChild(n: Node, old: Node) { this.insertBefore(n, old); this.removeChild(old); return old }
  contains(n: Node | null) { while (n) { if (n === this) return true; n = n.parentNode } return false }
  get textContent(): string { return this.childNodes.map(n => (n as any).textContent).join('') }
  set textContent(v: string) { this.childNodes.forEach(n => { n.parentNode = null }); this.childNodes = []; if (v) this.appendChild(new Text(this.doc, String(v))) }
  get innerHTML(): string { return this.childNodes.map(serialize).join('') }
  set innerHTML(html: string) { this.childNodes.forEach(n => { n.parentNode = null }); this.childNodes = []; parseInto(this, String(html)) }
  querySelectorAll(sel: string): El[] { const out: El[] = []; const walk = (e: El) => e.childNodes.forEach(n => { if (n.nodeType === 1) { if (matches(n as El, sel, this)) out.push(n as El); walk(n as El) } }); walk(this); return out }
  querySelector(sel: string): El | null { return this.querySelectorAll(sel)[0] ?? null }
  closest(sel: string): El | null { let n: El | null = this; while (n) { if (matches(n, sel, null)) return n; n = n.parentNode } return null }
  matches(sel: string) { return matches(this, sel, null) }
  addEventListener(t: string, fn: Listener) { (this.listeners[t] ??= []).push(fn) }
  focus() { if (this.isConnected) this.doc.focused = this }
  blur() { if (this.doc.focused === this) this.doc.focused = null }
  setSelectionRange(a: number, b: number) { this.selectionStart = a; this.selectionEnd = b }
  scrollIntoView() { this.scrolled++ }
}
function serialize(n: Node): string {
  if (n.nodeType === 3) return esc((n as Text).nodeValue)
  const e = n as El, tag = e.tagName.toLowerCase()
  const attrs = e.attributes.map(a => ' ' + a.name + '="' + esc(a.value) + '"').join('')
  return VOID.has(tag) ? '<' + tag + attrs + '>' : '<' + tag + attrs + '>' + e.innerHTML + '</' + tag + '>'
}
function parseInto(parent: El, html: string) {
  const stack: El[] = [parent]
  let i = 0
  while (i < html.length) {
    if (html[i] === '<' && html[i + 1] === '/') {
      const end = html.indexOf('>', i), name = html.slice(i + 2, end).trim().toUpperCase()
      for (let k = stack.length - 1; k > 0; k--) if (stack[k]!.tagName === name) { stack.length = k; break }
      i = end + 1; continue
    }
    const m = html[i] === '<' ? /^<([a-zA-Z][\w-]*)((?:\s+[^\s=>/]+(?:\s*=\s*"[^"]*")?)*)\s*(\/?)>/.exec(html.slice(i)) : null
    if (m) {
      const el = new El(parent.doc, m[1]!.toUpperCase())
      for (const a of m[2]!.matchAll(/([^\s=]+)(?:\s*=\s*"([^"]*)")?/g)) el.setAttribute(a[1]!, decode(a[2] ?? ''))
      stack[stack.length - 1]!.appendChild(el)
      if (!m[3] && !VOID.has(m[1]!.toLowerCase())) stack.push(el)
      i += m[0].length; continue
    }
    const next = html.indexOf('<', i + 1), text = html.slice(i, next < 0 ? html.length : next)
    stack[stack.length - 1]!.appendChild(new Text(parent.doc, decode(text)))
    i = next < 0 ? html.length : next
  }
}
// Selectors: comma lists of compounds (tag, #id, .class, [attr], [attr="v"]) joined by descendant spaces.
function compound(e: El, c: string): boolean {
  const re = /^([a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g
  let m: RegExpExecArray | null, seen = 0
  while ((m = re.exec(c))) {
    if (!m[0]) break
    seen += m[0].length
    if (m[1] && e.tagName !== m[1].toUpperCase()) return false
    if (m[2] && e.id !== m[2]) return false
    if (m[3] && !e.classList.contains(m[3])) return false
    if (m[4] && (m[5] == null ? !e.hasAttribute(m[4]) : e.getAttribute(m[4]) !== m[5])) return false
  }
  if (seen !== c.length) throw new Error('selector not supported here: ' + c)
  return true
}
function matches(e: El, sel: string, scope: El | null): boolean {
  return sel.split(',').some(group => {
    const parts = group.trim().split(/\s+/)
    if (!compound(e, parts[parts.length - 1]!)) return false
    let n: El | null = e.parentNode, k = parts.length - 2
    while (k >= 0 && n && n !== scope) { if (compound(n, parts[k]!)) k--; n = n.parentNode }
    return k < 0
  })
}
class Doc {
  body: El
  focused: El | null = null
  constructor() { this.body = new El(this, 'BODY') }
  get activeElement(): El { return this.focused && this.focused.isConnected ? this.focused : this.body }
  createElement(tag: string) { return new El(this, tag.toUpperCase()) }
  getElementById(id: string) { return this.body.querySelector('#' + id) }
}
/** A browser event, bubbling from target through its parents. */
function fire(target: El, type: string, props: Record<string, unknown> = {}) {
  let stopped = false
  const e: any = { type, target, defaultPrevented: false, preventDefault() { e.defaultPrevented = true }, stopPropagation() { stopped = true }, ...props }
  let n: El | null = target
  while (n && !stopped) { (n.listeners[type] || []).forEach(fn => fn(e)); n = n.parentNode }
  return e
}

// ── app.js: the reader's activity, status and queue ─────────────────────────────────────────────────────────────────
const HELPERS = between(APP, '  // ── Control audit C1/C3: blocks that repaint under a keyboard ──', '  function paintActivity(r) {')
const PAINT = between(APP, '  function paintActivity(r) {', '  // EventSource hides the status of a refused stream')
const QUEUE_WORDS = between(APP, '  function sxReceiptFiles(names) {', '  function loadQueue(provider, id) {')
const LOAD_QUEUE = between(APP, '  function loadQueue(provider, id) {', '  // What the server says about writing into this session')
const STATUS = between(APP, '  function sessionStatus(text, kind, actionHtml) {', '  // 11/07: the files sent with the words')
const STOP = between(APP, '  function stopSession() {', '  function canManageQueued(r, row) {')
const QUEUE_ACTS = between(APP, '  function canManageQueued(r, row) {', '  // Output previews are separate from composer attachments.')
const STOP_ROW = between(APP, '  function sxStopPaint(r) {', '  function sxDockClick(act) {')
// The reader's dock as app.js draws it: the ids these paths write, in the template's own markup.
const DOCK_HTML = between(APP, "        '<div class=\"sx-dock\" id=\"session-dock\">' +", "        // Q1 (23:40): the question cards end the conversation")

function reader(routes: Record<string, (body?: any) => { status: number; body: any }> = {}) {
  const doc = new Doc()
  const calls: Array<{ method: string; path: string; body: any }> = []
  // The dock's markup, with the template's string pieces joined (the svg constants left out).
  const dockSrc = DOCK_HTML.replace(/\/\/[^\n]*\n/g, '\n')
  // eslint-disable-next-line no-new-func
  const dock = new Function('esc', 'provider', 'id', 'SX_BUBBLE_SVG', 'SX_EXPAND_SVG', 'r', 'return ' + dockSrc.trim().replace(/\+\s*$/, '') + ';')(esc, 'claude', 'S1', '', '', { copyHint: 'Copy session context' })
  doc.body.innerHTML = '<main>' + dock + '</main>'
  const state: any = { reading: null, turnPoll: null }
  const timers: Array<() => void> = []
  const deps: Record<string, unknown> = {
    document: doc, state, esc, $: (id: string) => doc.getElementById(id),
    sxPlainLine: (s: unknown) => String(s == null ? '' : s), sxFeedWord: (r: any) => r.word, sxFeedDetail: (f: any) => f.detail || '',
    sxElapsed: (f: any) => f.clock || '', sxToolLine: (t: any) => t.verb + ' ' + t.target, sxFallbackLine: (x: string) => 'Feed: ' + x,
    sxTruth: (r: any) => ({ word: r.word }), sxGateStale: () => false, sxProbeAttach: () => {},
    setInterval: () => 0, clearInterval: () => {}, setTimeout: (fn: () => void) => { timers.push(fn); return timers.length }, Date,
    SX_DOCK: { stopAsk: false },
    sessionPath: (p: string, i: string, tail: string) => '/api/agent-sessions/' + p + '/' + i + (tail || ''),
    notSentRows: (rows: any[]) => rows.filter(t => t.status === 'refused'), noteNotSent: () => {}, notSentLabel: () => 'Not sent', notSentLine: (t: any) => t.reasonCopy || '',
    parkedByMe: () => false, newTurnKey: () => 'k1', refreshTurns: () => {},
    setLive: (p: any) => { const r = state.reading; r.live = { ...(r.live || {}), ...p, working: false }; r.word = 'Idle'; (deps.paintActivity as any)(r) },
    apiAnswer: (path: string, opts: any = {}) => {
      const method = opts.method || 'GET'
      calls.push({ method, path, body: opts.body })
      const route = routes[method + ' ' + path]
      return route ? Promise.resolve(route(opts.body)) : Promise.resolve({ status: 404, body: {} })
    },
  }
  // eslint-disable-next-line no-new-func
  const kit = new Function('deps', 'with (deps) {\n' + HELPERS + PAINT + QUEUE_WORDS + LOAD_QUEUE + STATUS + STOP + QUEUE_ACTS + STOP_ROW +
    '\nreturn { paintActivity: paintActivity, loadQueue: loadQueue, queuedAction: queuedAction, sessionStatus: sessionStatus, stopSession: stopSession,' +
    ' stopPaint: sxStopPaint, stopFocusAsk: sxStopFocusAsk, stopFocusKeep: sxStopFocusKeep };\n}')(deps)
  deps.paintActivity = kit.paintActivity
  const r: any = { provider: 'claude', id: 'S1', word: 'Working', feed: { connected: true, lastSeq: 1, missed: 0, prompt: 'fix the test', tools: [], detail: 'reading', clock: '3s', fallback: null }, live: { working: true }, queued: 0 }
  state.reading = r
  const $ = (id: string) => doc.getElementById(id)!
  return { doc, kit, r, $, calls, timers, state, deps: deps as any }
}

describe('the two files parse whole (the slices below run only parts of app.js)', () => {
  it('app.js and panes/messages.js compile', () => {
    // eslint-disable-next-line no-new-func
    expect(() => new Function(APP)).not.toThrow()
    // eslint-disable-next-line no-new-func
    expect(() => new Function(MSG)).not.toThrow()
  })
})

describe('C1: a stream event keeps the Stop a keyboard is on, and the live region hears the state once', () => {
  it('the dock: the activity block is not itself live; a small status beside it is, and the reply status is a status', () => {
    const p = reader()
    expect(p.$('session-live').getAttribute('aria-live')).toBeNull()
    const said = p.$('session-live-said')
    expect([said.getAttribute('role'), said.getAttribute('aria-live'), said.className]).toEqual(['status', 'polite', 'sr-only'])
    expect(said.closest('.sx-wline'), 'outside the working line, which hides with the keyboard').toBeNull()
    expect([p.$('session-status').getAttribute('role'), p.$('session-status').getAttribute('aria-live')]).toEqual(['status', 'polite'])
  })
  // 7.0.110 audit A3: the working line draws no Stop; the dock's Stop row is the reader's Stop, so these pin it there.
  it('tool lines, prose, the clock and the counters change under a focused Stop: the same button keeps focus', () => {
    const p = reader()
    p.kit.paintActivity(p.r)
    expect(p.$('session-live').querySelector('[data-action="stop-session"]'), 'no one-tap Stop on the working line').toBeNull()
    const stop = p.$('session-stop-row').querySelector('[data-sx="dock-stop"]')!
    stop.focus()
    for (let i = 0; i < 5; i++) {
      p.r.feed.tools.push({ verb: 'Read', target: 'file' + i + '.ts' })
      p.r.feed.clock = (4 + i) + 's'; p.r.feed.detail = 'step ' + i; p.r.queued = i
      p.r.live.prose = 'thinking about step ' + i
      p.kit.paintActivity(p.r)
      expect(p.$('session-stop-row').querySelector('[data-sx="dock-stop"]'), 'event ' + i).toBe(stop)
      expect(p.doc.activeElement, 'event ' + i).toBe(stop)
    }
    expect(p.$('session-live').textContent).toContain('Read file4.ts')
    expect(p.$('session-live').textContent).toContain('4 queued')
  })
  it('the live region says the state only when it changes, never the clock; the first paint is silent', () => {
    const p = reader()
    const said = () => p.$('session-live-said').textContent
    p.kit.paintActivity(p.r)
    expect(said(), 'opening says nothing').toBe('')
    for (let i = 0; i < 3; i++) { p.r.feed.clock = i + 's'; p.kit.paintActivity(p.r) }
    expect(said()).toBe('')
    p.r.word = 'Waiting'; p.kit.paintActivity(p.r)
    expect(said()).toBe('Session waiting.')
    p.r.feed.clock = '9s'; p.kit.paintActivity(p.r)
    expect(said()).toBe('Session waiting.')
    p.r.word = 'Working'; p.kit.paintActivity(p.r)
    expect(said()).toBe('Session working.')
  })
  it('the turn ends under a focused Stop: focus stays on the working line, not the page', () => {
    const p = reader()
    p.kit.paintActivity(p.r)
    p.$('session-stop-row').querySelector('[data-sx="dock-stop"]')!.focus()
    p.r.live.working = false; p.r.word = 'Idle'
    p.kit.paintActivity(p.r)
    expect(p.$('session-stop-row').querySelector('[data-sx="dock-stop"]')).toBeNull()
    expect(p.doc.activeElement).toBe(p.$('session-live'))
    expect(p.$('session-live').getAttribute('tabindex')).toBe('-1')
  })
  it('the dock\'s asked Stop row: Keep working gives focus back to Stop; the turn ending lands on the working line', () => {
    const p = reader()
    p.kit.paintActivity(p.r)                    // the row: one Stop that asks
    const row = p.$('session-stop-row')
    expect(row.querySelector('[data-sx="dock-stop"]')).not.toBeNull()
    // His tap of Stop (sxDockClick's dock-stop): the question, Keep working focused.
    p.deps.SX_DOCK.stopAsk = true; p.kit.stopPaint(p.r); p.kit.stopFocusKeep()
    expect(p.doc.activeElement).toBe(row.querySelector('[data-sx="dock-stop-keep"]'))
    // Keep working (dock-stop-keep): the one Stop again, and it has focus, not the page.
    p.deps.SX_DOCK.stopAsk = false; p.kit.stopPaint(p.r); p.kit.stopFocusAsk()
    expect(p.doc.activeElement).toBe(row.querySelector('[data-sx="dock-stop"]'))
    expect(APP).toContain("if (act === 'dock-stop-keep') { SX_DOCK.stopAsk = false; sxStopPaint(state.reading); return sxStopFocusAsk(); }")
    // Asked again, and the turn ends while Keep working has focus: the row empties, focus stays on the working line.
    p.deps.SX_DOCK.stopAsk = true; p.kit.stopPaint(p.r); p.kit.stopFocusKeep()
    p.r.live.working = false; p.r.word = 'Idle'
    p.kit.paintActivity(p.r)
    expect(row.innerHTML).toBe('')
    expect(p.doc.activeElement).toBe(p.$('session-live'))
  })
  it('Stop: one request at a time; the result is the persistent place focus lands when Stop goes', async () => {
    const p = reader({ 'POST /api/agent-sessions/claude/S1/cancel': () => ({ status: 200, body: { cancelled: true } }) })
    p.kit.paintActivity(p.r)
    p.deps.SX_DOCK.stopAsk = true; p.kit.stopPaint(p.r)   // his first tap asked; this is the Stop that stops
    const stop = p.$('session-stop-row').querySelector('[data-action="stop-session"]')!
    stop.focus()
    p.kit.stopSession(); p.kit.stopSession()
    expect(p.calls.filter(c => c.path.endsWith('/cancel'))).toHaveLength(1)
    expect(p.$('session-status').textContent).toBe('Stopping…')
    await flush()
    expect(p.$('session-status').textContent).toBe('Stopped.')
    expect(stop.isConnected).toBe(false)
    expect([p.$('session-live'), p.$('session-status')]).toContain(p.doc.activeElement)
    p.kit.stopSession()
    expect(p.calls.filter(c => c.path.endsWith('/cancel')), 'free again once answered').toHaveLength(2)
  })
})

describe('C2: the reply status reports a result once', () => {
  it('the same result said again is not rewritten, so it is not re-announced and its action keeps focus', () => {
    const p = reader()
    const el = p.$('session-status')
    p.kit.sessionStatus('COS is still answering. Yours sends as soon as it finishes. ', null, '<button type="button" class="link-btn" data-action="drop-after">Don’t send</button>')
    const btn = el.querySelector('[data-action="drop-after"]')!
    btn.focus()
    const nodes = el.childNodes.slice()
    p.kit.sessionStatus('COS is still answering. Yours sends as soon as it finishes. ', null, '<button type="button" class="link-btn" data-action="drop-after">Don’t send</button>')
    expect(el.childNodes.length === nodes.length && el.childNodes.every((n, i) => n === nodes[i]), 'the same nodes').toBe(true)
    expect(p.doc.activeElement).toBe(btn)
    p.kit.sessionStatus('Sent into the open session.')
    expect(el.textContent).toBe('Sent into the open session.')
    p.kit.sessionStatus('Sent into the open session.', 'error')
    expect(el.className, 'a change of kind is a change').toBe('status-line error')
  })
})

describe('C3: the queue keeps focus through reads, removals and the editor', () => {
  const P = '/api/agent-sessions/claude/S1/queued-turns'
  const row = (k: string, pos: number, extra: Record<string, unknown> = {}) => ({ clientTurnId: k, owner: 'cos', status: 'waiting', position: pos, editable: true, steerable: true, prompt: 'words ' + k, preview: 'words ' + k, ...extra })
  function queuePage(turns: { list: any[] }, more: Record<string, (b?: any) => { status: number; body: any }> = {}) {
    return reader({ ['GET ' + P]: () => ({ status: 200, body: { turns: turns.list } }), ...more })
  }
  const btn = (p: ReturnType<typeof reader>, key: string, act: string) => p.$('session-queue').querySelector('[data-queue-key="' + key + '"] [data-action="' + act + '"]')
  it('a read that changes the words around a focused Edit keeps that very button focused', async () => {
    const turns = { list: [row('ctA', 0), row('ctB', 1)] }
    const p = queuePage(turns)
    p.kit.loadQueue('claude', 'S1'); await flush()
    const edit = btn(p, 'ctB', 'edit-queued')!
    edit.focus()
    turns.list = [row('ctA', 0, { waiting_reason: 'turn_open' }), row('ctB', 1, { preview: 'words ctB, longer now' })]
    p.kit.loadQueue('claude', 'S1'); await flush()
    expect(btn(p, 'ctB', 'edit-queued')).toBe(edit)
    expect(p.doc.activeElement).toBe(edit)
    expect(p.$('session-queue').textContent).toContain('words ctB, longer now')
  })
  it('the row above a focused button leaves: the button stays the same element and keeps focus', async () => {
    const turns = { list: [row('ctA', 0), row('ctB', 1)] }
    const p = queuePage(turns)
    p.kit.loadQueue('claude', 'S1'); await flush()
    const steer = btn(p, 'ctB', 'steer-queued')!
    steer.focus()
    turns.list = [row('ctB', 0)]
    p.kit.loadQueue('claude', 'S1'); await flush()
    expect(p.doc.activeElement).toBe(steer)
    expect(p.$('session-queue').textContent).toContain('Next')
  })
  it('Cancel on a row: it goes, and focus lands on the next row, never on its Cancel', async () => {
    const turns = { list: [row('ctA', 0), row('ctB', 1)] }
    const p = queuePage(turns, { ['DELETE ' + P + '/ctA']: () => { turns.list = [row('ctB', 0)]; return { status: 200, body: { cancelled: true } } } })
    p.kit.loadQueue('claude', 'S1'); await flush()
    const cancel = btn(p, 'ctA', 'unqueue')!
    cancel.focus()
    p.kit.queuedAction('unqueue', 'ctA'); await flush()
    expect(btn(p, 'ctA', 'unqueue')).toBeNull()
    expect(p.doc.activeElement).toBe(btn(p, 'ctB', 'steer-queued'))
    expect(p.$('session-queue-result').textContent).toBe('Cancelled.')
  })
  it('the last row goes: focus lands on the result line that says what happened', async () => {
    const turns = { list: [row('ctA', 0, { steerable: false, editable: false })] }
    const p = queuePage(turns, { ['DELETE ' + P + '/ctA']: () => { turns.list = []; return { status: 200, body: { cancelled: true } } } })
    p.kit.loadQueue('claude', 'S1'); await flush()
    btn(p, 'ctA', 'unqueue')!.focus()
    p.kit.queuedAction('unqueue', 'ctA'); await flush()
    expect(p.$('session-queue').innerHTML).toBe('')
    expect(p.doc.activeElement).toBe(p.$('session-queue-result'))
    expect(p.$('session-queue-result').getAttribute('role')).toBe('status')
  })
  it('a steered row that was delivered: focus moves to the row that is left, and the result says it went in', async () => {
    const turns = { list: [row('ctA', 0), row('ctB', 1)] }
    const p = queuePage(turns, { ['POST ' + P + '/ctB/steer']: () => { turns.list = [row('ctA', 0)]; return { status: 200, body: { status: 'delivered', reason: 'steered' } } } })
    p.kit.loadQueue('claude', 'S1'); await flush()
    btn(p, 'ctB', 'steer-queued')!.focus()
    p.kit.queuedAction('steer-queued', 'ctB'); await flush()
    expect(p.doc.activeElement).toBe(btn(p, 'ctA', 'steer-queued'))
    expect(p.$('session-queue-result').textContent).toBe('Delivered to the running turn.')
  })
  it('the editor: Escape keeps a composition and unsaved words; unchanged, it closes back onto Edit; Save does too', async () => {
    const turns = { list: [row('ctA', 0), row('ctB', 1)] }
    const p = queuePage(turns, { ['PATCH ' + P + '/ctB']: (b: any) => { turns.list = [row('ctA', 0), row('ctB', 1, { prompt: b.prompt, preview: b.prompt })]; return { status: 200, body: { updated: true } } } })
    p.kit.loadQueue('claude', 'S1'); await flush()
    const edit = btn(p, 'ctB', 'edit-queued')!
    edit.focus()
    p.kit.queuedAction('edit-queued', 'ctB')
    const draft = () => p.$('session-queue-draft')
    expect(p.doc.activeElement).toBe(draft())
    // Escape that ends an IME composition is the composition's.
    let e = fire(draft(), 'keydown', { key: 'Escape', isComposing: true })
    expect(e.defaultPrevented).toBe(false)
    expect(p.$('session-queue-editor').hidden).toBe(false)
    // Changed words: the editor stays and says how to keep or drop them; the key goes no further.
    draft().value = 'words ctB, fixed'
    e = fire(draft(), 'keydown', { key: 'Escape' })
    expect(e.defaultPrevented).toBe(true)
    expect(p.$('session-queue-editor').hidden).toBe(false)
    expect(draft().value).toBe('words ctB, fixed')
    expect(p.$('session-queue-result').textContent).toContain('Your edits are not saved.')
    // A queue read meanwhile leaves the editor and its words alone.
    p.kit.loadQueue('claude', 'S1'); await flush()
    expect(draft().value).toBe('words ctB, fixed')
    // Save: the editor closes and focus is back on that row's Edit, after the read that follows too.
    p.$('session-queue-editor').querySelector('[data-action="save-queued"]')!.focus()
    p.kit.queuedAction('save-queued', 'ctB')
    await flush()
    expect(p.$('session-queue-editor').hidden).toBe(true)
    expect(p.doc.activeElement).toBe(btn(p, 'ctB', 'edit-queued'))
    expect(p.$('session-queue-result').textContent).toBe('Edits saved. The message kept its place in line.')
    // Unchanged words: Escape closes it, back onto Edit.
    p.kit.queuedAction('edit-queued', 'ctB')
    expect(p.doc.activeElement).toBe(draft())
    fire(draft(), 'keydown', { key: 'Escape' })
    expect(p.$('session-queue-editor').hidden).toBe(true)
    expect(p.doc.activeElement).toBe(btn(p, 'ctB', 'edit-queued'))
  })
})

// ── panes/messages.js: the search box and the archive Find ───────────────────────────────────────────────────────────
function messages(o: { recent?: any[]; chat?: any[] } = {}) {
  const doc = new Doc()
  doc.body.innerHTML = '<main><div id="workspace"><section id="pane-messages"></section></div></main>'
  const timers: Array<{ fn: () => void; done?: boolean }> = []
  let route: { pane: string; args: string[] } = { pane: 'messages', args: [] }
  let reg: any = null
  const gets: string[] = []
  const recent = o.recent ?? [
    { no: 1, query: 'apple pie', text: 'A recipe for apple pie.', timestamp: Date.now() },
    { no: 2, query: 'banana bread', text: 'Bake it slowly.', timestamp: Date.now() },
  ]
  const W: any = {
    $: (id: string) => doc.getElementById(id), esc, plural: (n: number, a: string, b: string) => (n === 1 ? a : b),
    api: (path: string) => {
      gets.push(path)
      if (path.startsWith('/api/sessions/today/all-messages')) return Promise.resolve({ messages: recent.slice().reverse(), date: '2026-11-27' })
      if (path.startsWith('/api/archive/search')) return Promise.resolve({ hits: [{ date: '2026-11-20', matches: 2, snippets: [] }], scannedDays: 9, elapsedMs: 4 })
      if (/\/chats\/0\/messages$/.test(path)) return Promise.resolve({ messages: o.chat ?? [] })
      if (path === '/api/archive') return Promise.resolve({ archives: [{ date: '2026-11-20', chatCount: 1, exchangeCount: 3 }] })
      return Promise.reject(Object.assign(new Error('nope'), { status: 404 }))
    },
    skeletonRows: () => '<p class="cx-skel"></p>', setCrumb: () => {}, parseRoute: () => route, registerPane: (_n: string, p: any) => { reg = p },
    go: (_p: string, args: string[]) => { route = { pane: 'messages', args: args || [] }; reg.load(route.args) },
    md: (s: string) => esc(s), structureLensAnswer: (s: string) => s, onRoute: () => {}, copyText: () => Promise.resolve(), toast: () => {},
  }
  const window: any = { COSWeb: W }
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', 'setTimeout', 'clearTimeout', 'NodeFilter', MSG)(window, doc,
    (fn: () => void) => { timers.push({ fn }); return timers.length }, (n: number) => { if (timers[n - 1]) timers[n - 1]!.done = true }, { SHOW_TEXT: 4 })
  const run = () => { for (const t of timers) if (!t.done) { t.done = true; t.fn() } }
  const open = async (args: string[]) => { route = { pane: 'messages', args }; reg.load(args); await flush() }
  return { doc, W, open, run, timers, gets, $: (id: string) => doc.getElementById(id)!, pane: () => doc.getElementById('pane-messages')! }
}

describe('C5: the Messages search box is never replaced while it is on screen', () => {
  it('typing narrows the list with the same box, its words, its selection and its focus', async () => {
    const m = await (async () => { const h = messages(); await h.open([]); return h })()
    const box = m.$('msg-q')
    box.focus(); box.value = 'apple'; box.setSelectionRange(1, 4)
    fire(box, 'input')
    m.run(); await flush()
    expect(m.$('msg-q')).toBe(box)
    expect(m.doc.activeElement).toBe(box)
    expect([box.value, box.selectionStart, box.selectionEnd]).toEqual(['apple', 1, 4])
    expect(m.pane().textContent).toContain('apple pie')
    expect(m.pane().textContent).not.toContain('banana bread')
    expect(m.pane().querySelector('[data-msg="clear"]'), 'the rest of the form is drawn new').not.toBeNull()
  })
  it('letters inside an IME composition wait for its end: nothing repaints under the candidates', async () => {
    const m = messages(); await m.open([])
    const box = m.$('msg-q'); box.focus()
    const before = m.pane().querySelector('.cx-list')
    box.value = 'りん'; fire(box, 'input', { isComposing: true })
    expect(m.timers.filter(t => !t.done)).toHaveLength(0)
    m.run()
    expect(m.pane().querySelector('.cx-list')).toBe(before)
    box.value = 'りんご'; fire(box, 'compositionend')
    m.run(); await flush()
    expect(m.$('msg-q')).toBe(box)
    expect(m.pane().textContent).toContain('No recent message contains “りんご”')
  })
  it('the Enter that picks a candidate never searches the archive; a plain Enter does, with the same box', async () => {
    const m = messages(); await m.open([])
    const box = m.$('msg-q'); box.focus(); box.value = 'apple'; fire(box, 'input'); m.run(); await flush()
    const ime = fire(box, 'keydown', { key: 'Enter', keyCode: 229 })
    expect(ime.defaultPrevented).toBe(true)
    expect(m.gets.some(g => g.startsWith('/api/archive/search'))).toBe(false)
    fire(box.closest('form')!, 'submit')
    await flush(); await flush()
    expect(m.gets.some(g => g.startsWith('/api/archive/search?q=apple'))).toBe(true)
    expect(m.$('msg-q'), 'Recent to Archive and the search that landed kept the box').toBe(box)
    expect(m.doc.activeElement).toBe(box)
    // Anand slides 15 and 16: the header names the place (Messages); the Archive switch says which list is on screen.
    expect(m.pane().querySelector('[data-msg="view"][data-view="archive"]')!.getAttribute('aria-pressed')).toBe('true')
  })
  it('Clear empties the box and gives it focus, since the Clear button goes with the words', async () => {
    const m = messages(); await m.open([])
    const box = m.$('msg-q'); box.focus(); box.value = 'apple'; fire(box, 'input'); m.run(); await flush()
    const clear = m.pane().querySelector('[data-msg="clear"]')!
    clear.focus(); fire(clear, 'click')
    expect(m.$('msg-q')).toBe(box)
    expect(box.value).toBe('')
    expect(m.doc.activeElement).toBe(box)
    expect(m.pane().querySelector('[data-msg="clear"]')).toBeNull()
  })
})

describe('C4: the archive chat\'s Find steps with Enter and Shift+Enter and says the settled result', () => {
  const chat = [
    { no: 7, query: 'the apple question', text: 'An answer.' },
    { no: 8, query: 'something else', text: 'Nothing here.' },
    { no: 9, query: 'more', text: 'Another apple.' },
  ]
  async function find() {
    const m = messages({ chat }); await m.open(['day', '2026-11-20', '0'])
    const box = m.$('msg-find'); box.focus()
    return { m, box, count: () => m.$('msg-find-count').textContent, said: () => m.$('msg-find-said').textContent }
  }
  it('the status is a polite live region beside a quiet visible count; the keys are named', async () => {
    const { m, box } = await find()
    expect([m.$('msg-find-said').getAttribute('role'), m.$('msg-find-said').getAttribute('aria-live')]).toEqual(['status', 'polite'])
    expect(m.$('msg-find-count').getAttribute('aria-live')).toBeNull()
    expect(box.getAttribute('aria-keyshortcuts')).toBe('Enter Shift+Enter')
  })
  it('typing shows the count at once and says it only once it settles', async () => {
    const { m, box, count, said } = await find()
    box.value = 'apple'; fire(box, 'input')
    expect(count()).toBe('1 of 2')
    expect(said(), 'not while he types').toBe('')
    m.run()
    expect(said()).toBe('Match 1 of 2')
  })
  it('Enter is the next match, Shift+Enter the one before; each step is said; the box keeps focus', async () => {
    const { m, box, count, said } = await find()
    box.value = 'apple'; fire(box, 'input'); m.run()
    const turns = m.pane().querySelectorAll('.cx-turn')
    let e = fire(box, 'keydown', { key: 'Enter' })
    expect(e.defaultPrevented).toBe(true)
    expect([count(), said()]).toEqual(['2 of 2', 'Match 2 of 2'])
    expect(turns[2]!.scrolled).toBeGreaterThan(0)
    e = fire(box, 'keydown', { key: 'Enter', shiftKey: true })
    expect([count(), said()]).toEqual(['1 of 2', 'Match 1 of 2'])
    fire(box, 'keydown', { key: 'Enter', shiftKey: true })
    expect(count(), 'it wraps').toBe('2 of 2')
    expect(m.doc.activeElement).toBe(box)
    // The Enter that ends a composition is not a step.
    fire(box, 'keydown', { key: 'Enter', isComposing: true })
    expect(count()).toBe('2 of 2')
  })
  it('no match: the arrows are marked unavailable but keep focus, and a press says why instead of nothing', async () => {
    const { m, box, count, said } = await find()
    box.value = 'zebra'; fire(box, 'input'); m.run()
    expect(count()).toBe('no matches')
    expect(said()).toBe('No matches for “zebra”')
    const next = m.pane().querySelector('[data-msg="find-next"]')!
    expect(next.getAttribute('aria-disabled')).toBe('true')
    next.focus(); fire(next, 'click')
    expect(m.doc.activeElement).toBe(next)
    expect(said().trim(), 'said again').toBe('No matches for “zebra”')
    expect(said()).not.toBe('No matches for “zebra”')
    box.value = 'apple'; fire(box, 'input')
    expect(next.getAttribute('aria-disabled')).toBe('false')
  })
  it('a chat opened from an archive search starts on its first match and says it once settled', async () => {
    const m = messages({ chat }); await m.open([])
    const q = m.$('msg-q'); q.value = 'apple'; fire(q, 'input'); m.run(); await flush()
    await m.open(['day', '2026-11-20', '0'])
    expect(m.$('msg-find-count').textContent).toBe('1 of 2')
    m.run()
    expect(m.$('msg-find-said').textContent).toBe('Match 1 of 2')
  })
})
