/**
 * 7.0.110 item 10 (Miles 2026-11-29, "why don't we just automate that whole process so that we always see the bar"): the
 * Sessions plan-use line keeps itself current. Runs the REAL panes/plan-ruler.js in a vm with a small fake DOM, a fake
 * clock and a fake api. Pinned: a stale reading is read when the list opens and while it stays on screen; a fresh one is
 * not; never two plain reads within the server's 10-minute floor (counting the Usage view's own reads); no reads while
 * the page is hidden or the list is off screen; its own reads ask ?background=1, which never reads Cursor (a Keychain
 * prompt), so it keeps going with Cursor's plan read on (7.0.111); a
 * failed read keeps the last numbers with their clock time and a Read now; Read now asks refresh=1 at most every 2
 * minutes; the line never says "ago"; a repaint keeps a focused Read now focused and in place.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const SOURCE = readFileSync(join(HERE, 'panes', 'plan-ruler.js'), 'utf8')
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }
const MIN = 60_000

class Node {
  children: Node[] = []; parentNode: Node | null = null; id = ''; type = ''; hidden = false; className = ''
  style: Record<string, string> = { cssText: '', minHeight: '' }; attrs: Record<string, string> = {}; listeners: Record<string, Function[]> = {}
  textContent = ''; private html = ''; boxes = 1; isConnected = false
  constructor(private doc: any) {}
  set innerHTML(v: string) { this.html = v; this.textContent = v.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&') }
  get innerHTML() { return this.html }
  classList = { set: new Set<string>(), toggle: (c: string, on: boolean) => { if (on) this.classList.set.add(c); else this.classList.set.delete(c) }, contains: (c: string) => this.classList.set.has(c) }
  getClientRects() { return this.boxes ? [{}] : [] }
  getBoundingClientRect() { return { height: 44 } }
  setAttribute(k: string, v: string) { this.attrs[k] = v }
  getAttribute(k: string) { return this.attrs[k] ?? null }
  addEventListener(t: string, fn: Function) { (this.listeners[t] ??= []).push(fn) }
  focus() { this.doc.activeElement = this }
  contains(x: any) { let n = x; while (n) { if (n === this) return true; n = n.parentNode } return false }
  querySelector() { return null }
  querySelectorAll() { return [] }
  get firstChild() { return this.children[0] ?? null }
  private detach(el: Node) { if (el.parentNode) el.parentNode.children = el.parentNode.children.filter(c => c !== el) }
  insertBefore(el: Node, ref: Node | null) { this.detach(el); const i = ref ? this.children.indexOf(ref) : -1; this.children.splice(i < 0 ? this.children.length : i, 0, el); el.parentNode = this }
  appendChild(el: Node) { this.detach(el); this.children.push(el); el.parentNode = this; return el }
  removeChild(el: Node) { this.detach(el); el.parentNode = null }
  click() { (this.listeners.click ?? []).forEach(fn => fn({ target: this })) }
}

// Sun Nov 29 2026 7:31 AM local; Codex resets Tue Dec 1 4:31 PM local.
const T0 = new Date(2026, 10, 29, 7, 31).getTime()
const RESETS = new Date(2026, 11, 1, 16, 31).toISOString()

function pane(readAtMs: number | null, opts: { used?: number | null; cursor?: string; state?: string; shortLong?: string } = {}) {
  const used = opts.used === undefined ? 81 : opts.used
  const codex = { provider: 'codex', name: 'Codex', state: opts.state ?? (used === null ? 'paused' : 'fresh'), usedPct: used, gonePct: 40, windowStart: null,
    resetsAt: used === null ? null : RESETS, windowWords: '', short: '', shortLong: opts.shortLong ?? (used === null ? 'Paused until 7:51 AM' : `${used}% used, resets Tue 4:31 PM`),
    long: '', quiet: `Codex ${used}% used`, readAt: readAtMs === null ? null : new Date(readAtMs).toISOString(), lastGoodAt: null, reason: null, estimate: null, until: null }
  const cursor = { provider: 'cursor', name: 'Cursor', state: opts.cursor ?? 'no_plan', usedPct: null, gonePct: null, windowStart: null, resetsAt: null, windowWords: '',
    short: 'No plan reading', shortLong: 'No plan reading', long: '', quiet: 'Cursor no plan reading', readAt: null, lastGoodAt: null, reason: null, estimate: null, until: null }
  return { protocolVersion: 1, now: new Date(readAtMs ?? T0).toISOString(), readAt: codex.readAt, closest: used === null ? null : 'codex', others: '', lines: [codex, cursor] }
}

function load(opts: { visible?: boolean; stored?: Record<string, string> } = {}) {
  let now = T0
  const timers: Array<{ id: number; at: number; run: () => void }> = []
  let nextId = 1
  const calls: string[] = []
  const replies: Array<{ ok: (v: unknown) => void; fail: (e: unknown) => void }> = []
  const vis: Function[] = []
  const doc: any = { activeElement: null, visibilityState: opts.visible === false ? 'hidden' : 'visible',
    addEventListener: (t: string, fn: Function) => { if (t === 'visibilitychange') vis.push(fn) } }
  doc.createElement = () => new Node(doc)
  const header = new Node(doc)   // .sx-lhead: a grid, one row per child
  const before = new Node(doc), button = new Node(doc), after = new Node(doc)
  button.id = 'sessions-plan-companion'; button.hidden = true; button.textContent = 'Compare plans ›'
  header.appendChild(before); header.appendChild(button); header.appendChild(after)
  doc.getElementById = (id: string) => id === 'sessions-plan-companion' ? button : null
  const panes: Record<string, any> = {}
  const W = { esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    api: (url: string) => { calls.push(url); return new Promise((ok, fail) => { replies.push({ ok, fail }) }) },
    registerPane: (n: string, d: any) => { panes[n] = d } }
  const store: Record<string, string> = { ...(opts.stored ?? {}) }
  const localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v } }
  class TestDate extends Date { static now() { return now } }
  const win = { COSWeb: W,
    setTimeout: (run: () => void, delay: number) => { const id = nextId++; timers.push({ id, at: now + delay, run }); return id },
    clearTimeout: (id: number) => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1) } }
  vm.runInNewContext(SOURCE, { window: win, document: doc, localStorage, Date: TestDate })
  const p = panes.planRuler
  // Moves the clock, running every timer that comes due on the way, in order.
  const advance = async (ms: number) => {
    const end = now + ms
    for (;;) {
      timers.sort((a, b) => a.at - b.at)
      const t = timers[0]
      if (!t || t.at > end) break
      timers.shift(); now = Math.max(now, t.at); t.run(); await flush()
    }
    now = end; await flush()
  }
  const readNow = () => button.parentNode!.children.find(c => c.id === 'sessions-plan-read-now')
  const shownReadNow = () => { const r = readNow(); return !!r && !r.hidden && r.style.display !== 'none' }
  return {
    p, calls, button, header, doc, advance, readNow, shownReadNow,
    now: () => now, setNow: (v: number) => { now = v },
    reply: async (v: unknown) => { replies.shift()!.ok(v); await flush() },
    fail: async () => { replies.shift()!.fail(new Error('503')); await flush() },
    pending: () => replies.length,
    hide: () => { doc.visibilityState = 'hidden'; vis.forEach(fn => fn()) },
    show: async () => { doc.visibilityState = 'visible'; vis.forEach(fn => fn()); await flush() },
    open: async (cached: unknown) => { p.companion(); await flush(); if (cached !== undefined) await t_reply(cached) },
  }
  async function t_reply(v: unknown) { replies.shift()!.ok(v); await flush() }
}

const PLAIN = '/api/usage/plan', CACHED = '/api/usage/plan?cached=1', REFRESH = '/api/usage/plan?refresh=1'
// 7.0.111 (Codex #5): the line's own reads: the plain route's floor, never Cursor (routes/work-orchestrator.ts).
const BG = '/api/usage/plan?background=1'

describe('7.0.110 item 10: the Sessions plan-use line keeps itself current', () => {
  it('reads on pane open when the shown reading is older than the 10-minute floor', async () => {
    const t = load()
    await t.open(pane(T0 - 15 * MIN))
    expect(t.calls).toEqual([CACHED, BG])
    expect(t.button.textContent).toContain('Codex 81% used at 7:16 AM')   // the last numbers stay while it reads
    await t.reply(pane(T0))
    expect(t.button.textContent).toBe('Codex 81% used at 7:31 AM. Resets Tue 4:31 PM ›')   // Miles's 10A wording
    expect(t.shownReadNow()).toBe(false)
  })

  it('does not read a fresh reading, then reads it once it passes the floor while the list stays on screen', async () => {
    const t = load()
    await t.open(pane(T0 - 3 * MIN))
    expect(t.calls).toEqual([CACHED])
    await t.advance(7 * MIN)                       // 10 minutes old exactly: still inside the floor
    expect(t.calls).toEqual([CACHED])
    await t.advance(1)                             // just over
    expect(t.calls).toEqual([CACHED, BG])
    await t.reply(pane(t.now()))
    await t.advance(9 * MIN)
    expect(t.calls).toEqual([CACHED, BG])
  })

  it('never asks twice within 10 minutes, even when the answer is still old, and counts the Usage view\'s own reads', async () => {
    const t = load()
    await t.open(pane(T0 - 40 * MIN))
    expect(t.calls).toEqual([CACHED, BG])
    t.p.companion()                                // a second open while the read is in flight
    await flush()
    expect(t.calls).toEqual([CACHED, BG])
    await t.reply(pane(T0 - 40 * MIN))             // the server could not read a newer one
    for (let i = 0; i < 5; i++) { t.p.companion(); await t.advance(MIN) }
    await t.advance(5 * MIN - 1)                   // 9:59 after the ask
    expect(t.calls).toEqual([CACHED, BG])
    await t.advance(1)                             // 10:00: one more
    expect(t.calls).toEqual([CACHED, BG, BG])
    await t.reply(pane(t.now()))
    // The Usage view reads the plain route itself; the line does not add one inside its 10 minutes.
    void t.p.open(false); await flush()
    expect(t.calls.slice(-1), 'the Usage view asks the plain route').toEqual([PLAIN])
    expect(t.calls.filter(c => c === PLAIN || c === BG).length).toBe(3)
    await t.reply(pane(t.now() - 30 * MIN))
    await t.advance(9 * MIN)
    expect(t.calls.filter(c => c === PLAIN || c === BG).length).toBe(3)
  })

  it('does not read while the page is hidden; reads when it comes back', async () => {
    const t = load({ visible: false })
    await t.open(pane(T0 - 30 * MIN))
    await t.advance(60 * MIN)
    expect(t.calls).toEqual([CACHED])
    await t.show()
    expect(t.calls).toEqual([CACHED, BG])
  })

  it('stops when the page is hidden or the list is left, and does not read off screen', async () => {
    const t = load()
    await t.open(pane(T0 - 3 * MIN))
    t.hide()
    await t.advance(30 * MIN)
    expect(t.calls).toEqual([CACHED])
    const off = load()
    await off.open(pane(T0 - 3 * MIN))
    off.button.boxes = 0                           // another pane, or the Usage view: the line has no box
    await off.advance(60 * MIN)
    off.p.companion(); await flush()                // the cache-only route is not a read; the plain one never comes
    expect(off.calls.filter(c => c !== CACHED)).toEqual([])
  })

  it('7.0.111 (Codex #5): with Cursor\'s plan read on, the line still keeps Claude and Codex current through the read that never touches Cursor; Read now still works', async () => {
    const t = load()
    await t.open(pane(T0 - 30 * MIN, { cursor: 'fresh' }))
    expect(t.calls, 'never the plain route, which would read Cursor').toEqual([CACHED, BG])
    await t.reply(pane(t.now(), { cursor: 'fresh' }))
    await t.advance(10 * MIN + 1)
    expect(t.calls, 'and again past the floor, never faster').toEqual([CACHED, BG, BG])
    await t.fail()
    expect(t.shownReadNow()).toBe(true)
    t.readNow()!.click(); await flush()
    expect(t.calls).toEqual([CACHED, BG, BG, REFRESH])
    expect(t.calls.filter(c => c === PLAIN), 'the line itself never asks the route that reads Cursor').toEqual([])
  })
  it('7.0.112 (Codex re-review): the line is due by Claude\'s and Codex\'s own reading times, never by a fresh Cursor line shown', async () => {
    const withCursor = (codexAt: number, cursorAt: number) => {
      const p: any = pane(codexAt, { cursor: 'fresh' })
      p.lines = p.lines.map((l: any) => l.provider === 'cursor' ? { ...l, state: 'fresh', usedPct: 95, readAt: new Date(cursorAt).toISOString(), resetsAt: RESETS, shortLong: '95% used' } : l)
      p.closest = 'cursor'
      return p
    }
    const t = load()
    await t.open(withCursor(T0 - 15 * MIN, T0 - MIN))
    expect(t.button.textContent, 'Cursor is the line shown').toContain('Cursor 95% used')
    expect(t.calls, 'Codex is 15 minutes old: read').toEqual([CACHED, BG])
    const f = load()
    await f.open(withCursor(T0 - 3 * MIN, T0 - 40 * MIN))
    expect(f.calls, 'Codex is fresh: nothing, however old Cursor is').toEqual([CACHED])
    await f.advance(7 * MIN + 1)
    expect(f.calls, 'and due once Codex passes the floor').toEqual([CACHED, BG])
    // A provider held after failures waits out its hold: not a reason to read.
    const held: any = pane(T0 - 3 * MIN)
    held.lines.push({ ...held.lines[0], provider: 'claude', name: 'Claude', state: 'paused', usedPct: null, readAt: new Date(T0 - 60 * MIN).toISOString(), reason: 'error' })
    const h = load()
    await h.open(held)
    expect(h.calls).toEqual([CACHED])
  })
  it('7.0.112 (Codex re-review): a failed probe holds its provider (paused with a reason): Read now shows; a hold with no failure, or Cursor sign-in he declined, does not', async () => {
    const only = (state: string, reason: string | null) => ({ ...pane(null, { used: null }), closest: null, lines: pane(null, { used: null }).lines.map((l: any) => l.provider === 'codex' ? { ...l, state, reason, readAt: null } : l) })
    for (const [state, reason, want] of [['paused', 'error', true], ['paused', 'no_limits', true], ['paused', null, false], ['paused', 'keychain_refused', false], ['failed', 'error', true]] as const) {
      const t = load()
      await t.open(only(state, reason))
      if (t.pending()) await t.reply(only(state, reason))   // its own read answers the same
      expect(t.shownReadNow(), state + ' ' + reason).toBe(want)
    }
  })
  it('7.0.113 (Codex delta review): a failed read on any provider offers Read now, even with a fresh or limited Cursor line shown', async () => {
    for (const cursorState of ['fresh', 'limit']) {
      const p: any = pane(T0 - MIN)
      p.lines = p.lines.map((l: any) => l.provider === 'cursor' ? { ...l, state: cursorState, usedPct: cursorState === 'limit' ? 100 : 95, readAt: new Date(T0 - MIN).toISOString(), resetsAt: RESETS, shortLong: '95% used' }
        : { ...l, state: 'paused', usedPct: null, reason: 'error', until: new Date(T0 + 9 * MIN).toISOString() })
      p.closest = 'cursor'
      const t = load()
      await t.open(p)
      expect(t.button.textContent, cursorState + ': Cursor is the line shown').toContain('Cursor')
      expect(t.shownReadNow(), cursorState + ': Codex just failed').toBe(true)
    }
  })
  it('7.0.113 (Codex delta review): when Claude\'s and Codex\'s holds lapse, the line reads again at once, though the cached rows still say paused', async () => {
    const until = T0 + 10 * MIN
    const p: any = pane(T0 - 30 * MIN)
    const codex = p.lines[0]
    p.lines = [{ ...codex, state: 'paused', usedPct: null, reason: 'error', until: new Date(until).toISOString() },
      { ...codex, provider: 'claude', name: 'Claude', state: 'paused', usedPct: null, reason: 'error', until: new Date(until).toISOString() }, p.lines[1]]
    p.closest = null
    const t = load()
    await t.open(p)
    expect(t.calls, 'both held: nothing to read').toEqual([CACHED])
    await t.advance(10 * MIN - 1)
    expect(t.calls, 'still held').toEqual([CACHED])
    await t.advance(1)
    expect(t.calls, 'the holds lapsed: read').toEqual([CACHED, BG])
  })
  it('7.0.112 (Codex re-review): opening Usage or Refresh while the line\'s own read is out waits for it and then goes, never dropped', async () => {
    const t = load()
    await t.open(pane(T0 - 15 * MIN))
    expect(t.calls).toEqual([CACHED, BG])
    let opened = false
    void t.p.open(true); await flush()
    void t.p.open(false).then(() => { opened = true }); await flush()
    expect(t.calls, 'nothing beside the read in flight').toEqual([CACHED, BG])
    await t.reply(pane(T0))
    expect(t.calls, 'then one explicit read, Refresh winning').toEqual([CACHED, BG, REFRESH])
    expect(opened, 'its callers wait for that read').toBe(false)
    await t.reply(pane(T0))
    expect(opened).toBe(true)
    // An explicit read in flight is not queued behind: a second explicit one is dropped, as before.
    const u = load()
    await u.open(pane(T0 - 3 * MIN))
    void u.p.open(false); await flush()
    void u.p.open(true); await flush()
    await u.reply(pane(T0))
    expect(u.calls).toEqual([CACHED, PLAIN])
  })
  it('7.0.111 (Codex #5): a first answer with failed providers and no numbers at all still offers Read now', async () => {
    const failed = (p: any) => ({ ...p, closest: null, lines: p.lines.map((l: any) => l.provider === 'cursor' ? l : { ...l, state: 'failed', usedPct: null, readAt: null, resetsAt: null, shortLong: 'Could not read' }) })
    const t = load()
    await t.open(failed(pane(null)))
    expect(t.shownReadNow(), 'from the provider failure, with no prior reading').toBe(true)
    // A provider merely held or off (no failure) is not a reason.
    const held = load()
    await held.open({ ...pane(null, { used: null }), lines: pane(null, { used: null }).lines.map((l: any) => ({ ...l, readAt: null })) })
    expect(held.shownReadNow()).toBe(false)
  })

  it('a failed read keeps the last numbers with their clock time and shows Read now', async () => {
    const t = load()
    await t.open(pane(T0 - 12 * MIN))
    expect(t.shownReadNow()).toBe(false)
    await t.fail()
    expect(t.button.textContent).toBe('Codex 81% used at 7:19 AM. Resets Tue 4:31 PM ›')
    expect(t.shownReadNow()).toBe(true)
    expect(t.readNow()!.textContent).toBe('Read now')
    // A read the server answers without numbers (the provider is held after its probe failed): the last numbers stay.
    const held = load()
    await held.open(pane(T0 - 12 * MIN))
    await held.reply(pane(T0 - 12 * MIN, { used: null }))
    expect(held.button.textContent).toBe('Codex 81% used at 7:19 AM. Resets Tue 4:31 PM ›')
    expect(held.shownReadNow()).toBe(true)
    // An answer that came back no newer than the floor allows is a failed read too.
    const stale = load()
    await stale.open(pane(T0 - 12 * MIN))
    await stale.reply(pane(T0 - 12 * MIN))
    expect(stale.shownReadNow()).toBe(true)
  })

  it('Read now asks refresh=1, at most once every 2 minutes', async () => {
    const t = load()
    await t.open(pane(T0 - 12 * MIN))
    await t.fail()
    const r = t.readNow()!
    expect(r.getAttribute('aria-disabled')).toBe('false')
    r.click(); await flush()
    expect(t.calls).toEqual([CACHED, BG, REFRESH])
    expect(r.getAttribute('aria-disabled')).toBe('true')
    await t.fail()
    r.click(); await flush()                       // inside 2 minutes: nothing
    await t.advance(2 * MIN - 1)
    r.click(); await flush()
    expect(t.calls).toEqual([CACHED, BG, REFRESH])
    expect(r.getAttribute('aria-disabled')).toBe('true')
    await t.advance(1)                             // the timer unlocks it at 2:00
    expect(r.getAttribute('aria-disabled')).toBe('false')
    r.click(); await flush()
    expect(t.calls).toEqual([CACHED, BG, REFRESH, REFRESH])
    await t.reply(pane(t.now()))
    expect(t.shownReadNow()).toBe(false)
  })

  it('the line says the clock time of the reading, never "ago", whatever the server words say', async () => {
    for (const age of [1, 9, 26, 59, 61, 180, 23 * 60, 26 * 60, 3 * 24 * 60]) {
      const t = load()
      await t.open(pane(T0 - age * MIN, { state: age > 25 ? 'older' : 'fresh', shortLong: `81% used, read ${age} min ago` }))
      if (t.pending()) await t.fail()
      expect(t.button.textContent, String(age)).toMatch(/^Codex 81% used (yesterday |[A-Z][a-z]{2} )?at \d{1,2}:\d{2} [AP]M\. Resets Tue 4:31 PM ›$/)
      expect(t.button.textContent).not.toMatch(/ago/)
      expect(t.button.innerHTML).toContain('<span style="color:var(--sub)">')   // the reading time is grey
    }
  })

  it('one row: the button and Read now share a line that never wraps; a repaint keeps a focused Read now focused and in place', async () => {
    const t = load()
    await t.open(pane(T0 - 12 * MIN))
    const line = t.header.children[1]!
    expect(t.header.children.length).toBe(3)       // the header grid keeps the same number of rows
    expect(line.id).toBe('sessions-plan-line')
    expect(line.children.map(c => c.id)).toEqual(['sessions-plan-companion', 'sessions-plan-read-now'])
    expect(line.style.cssText).toContain('min-height:44px')
    expect(t.button.style.cssText).toContain('white-space:nowrap')
    await t.fail()
    const r = t.readNow()!
    r.focus()
    r.click(); await flush()
    await t.reply(pane(t.now()))                   // the reading is now current: Read now is no longer wanted
    expect(t.doc.activeElement).toBe(r)
    expect(t.shownReadNow()).toBe(true)            // still there while focused
    expect(r.getAttribute('aria-disabled')).toBe('true')
    t.p.companion(); await t.advance(MIN)          // more repaints
    expect(t.doc.activeElement).toBe(r)
    expect(t.readNow()).toBe(r)
    t.doc.activeElement = null; t.p.companion(); await flush()
    expect(t.shownReadNow()).toBe(false)
  })

  it('never asks the plain route while the cache-only read is still in flight', async () => {
    const t = load()
    await t.open(pane(T0))                         // read at 7:31; the plain floor passes at 7:41 and 1 ms
    await t.advance(10 * MIN)
    t.p.companion(); await flush()                 // the list opens again at 7:41: a cache-only read goes out
    expect(t.calls).toEqual([CACHED, CACHED])
    await t.advance(1)                             // the floor passes while that read is out
    expect(t.calls).toEqual([CACHED, CACHED])
    await t.reply(pane(T0))                        // it answers with the same old reading: now the plain read
    expect(t.calls).toEqual([CACHED, CACHED, BG])
  })

  it('a failed Refresh, or one answered without numbers, shows Read now even when the reading is only minutes old', async () => {
    const t = load()
    await t.open(pane(T0 - 5 * MIN))
    expect(t.calls).toEqual([CACHED])
    void t.p.open(true); await flush()             // the Usage view's Refresh
    expect(t.calls).toEqual([CACHED, REFRESH])
    await t.fail()
    expect(t.button.textContent).toBe('Codex 81% used at 7:26 AM. Resets Tue 4:31 PM ›')
    expect(t.shownReadNow()).toBe(true)
    const held = load()
    await held.open(pane(T0 - 5 * MIN))
    void held.p.open(true); await flush()
    await held.reply(pane(T0 - 5 * MIN, { used: null }))   // its probe failed: the provider is held and has no numbers
    expect(held.button.textContent).toBe('Codex 81% used at 7:26 AM. Resets Tue 4:31 PM ›')
    expect(held.shownReadNow()).toBe(true)
  })

  it('the saved "off" preference still hides the line and reads nothing', async () => {
    const t = load({ stored: { 'cos.usage.showInSessions': '0' } })
    t.p.companion(); await t.advance(60 * MIN)
    expect(t.calls).toEqual([])
    expect(t.button.hidden).toBe(true)
  })
})
