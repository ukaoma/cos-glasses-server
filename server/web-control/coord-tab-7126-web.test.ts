/**
 * 7.0.126 (Miles 2026-12-06, direction A "stage lines"): Work > Coordination. One row per coordination from
 * GET /api/coord/view, its steps a line of segments; a tap opens steps, lanes and its own latest lines; "Add a note"
 * appends one COORD line through POST /api/coord/note.
 *
 * Runs the REAL panes/work.js in a vm with a fake COSWeb and the small fake DOM of work-filters-7110-web.test.ts. A source
 * test cannot see layout: the folded and open Duo, the phone and the desk are for the browser check.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const SOURCE = readFileSync(join(HERE, 'panes', 'work.js'), 'utf8')
const WORK_CSS = readFileSync(join(HERE, 'panes', 'work.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)) }
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

const NOW = Date.now()
const iso = (minAgo: number) => new Date(NOW - minAgo * 60000).toISOString()
const entry = (id: string, minAgo: number, author: string, platform: string, text: string, kind = 'note') =>
  ({ id, at: iso(minAgo), timeInferred: false, kind, author, platform, markers: [], to: null, text })
const VIEW = {
  v: 1, updatedAt: iso(0), available: true, source: { file: 'COORD_x.md' },
  coordinations: [
    { id: 'coord-v-7.0.126', title: 'Server 7.0.126', versions: [{ token: '7.0.126', product: 'server' }], state: 'building', stateReason: null,
      stepsSource: 'convention', step: { index: 2, total: 5, label: 'routes wired', steps: ['parser written', 'routes wired'] },
      owners: [{ name: 'Claude coord-view owner (side session of lead 8a3945bb)', platform: 'claude', entries: 4, share: 0.8 }, { name: 'Codex lane', platform: 'codex', entries: 1, share: 0.2 }],
      lanes: [{ lane: 'coord-view', held: true, lastAt: iso(3), leaseEvents: 2 }],
      leases: [{ resource: 'swift-slot', held: true, lane: 'coord-view', acquiredAt: iso(3) }], entryCount: 5, firstAt: iso(90), lastAt: iso(2),
      lastEntries: [entry('e10', 30, 'Claude coord-view owner', 'claude', 'STEP 1/5 parser written'), entry('e20', 2, 'Claude coord-view owner', 'claude', 'STEP 2/5 routes wired <script>x</script>')] },
    { id: 'coord-v-0.5.460', title: 'Control 0.5.460', versions: [{ token: '0.5.460', product: 'control' }], state: 'testing', stateReason: null,
      stepsSource: 'convention', step: { index: 3, total: null, label: 'notarized', steps: ['start', 'signed', 'notarized'] },
      owners: [{ name: 'Codex lane (bbbb2222)', platform: 'codex', entries: 3, share: 1 }], lanes: [], leases: [], entryCount: 3, firstAt: iso(200), lastAt: iso(120),
      lastEntries: [entry('e5', 120, 'Codex lane', 'codex', 'MILESTONE notarized'), entry('e6', 1, 'coord.py', 'tool', 'lease RELEASED swift-slot', 'lease')] },
    { id: 'coord-v-6.12.692', title: 'COS Glasses 6.12.692', versions: [{ token: '6.12.692', product: 'glasses' }], state: 'blocked', stateReason: 'FAIL after BUILT',
      stepsSource: 'inferred', step: { index: 3, total: 6, label: 'ready', steps: ['building', 'testing', 'ready', 'installed', 'beta', 'published'] },
      owners: [{ name: 'Claude lead (8a3945bb)', platform: 'claude', entries: 2, share: 1 }], lanes: [], leases: [], entryCount: 2, firstAt: iso(300), lastAt: iso(60),
      lastEntries: [entry('e30', 60, 'Miles via COS web (signed-in)', 'human', 're 6.12.692: hold the beta'), entry('e20', 2, 'Claude coord-view owner', 'claude', 'dup of e20')] },
    { id: 'coord-general', title: 'General', versions: [], state: 'active', stateReason: null, stepsSource: 'none', step: { index: 0, total: null, label: null, steps: [] },
      owners: [{ name: 'unattributed', platform: 'unknown', entries: 1, share: 1 }], lanes: [], leases: [], entryCount: 1, firstAt: iso(400), lastAt: iso(400),
      lastEntries: [entry('e1', 400, 'unattributed', 'unknown', 'looking at logs')] },
  ],
  leases: [{ resource: 'swift-slot', held: true, lane: 'coord-view', acquiredAt: iso(3) }],
}

class El {
  value = ''; disabled = false
  constructor(readonly dom: Dom, readonly tag: string, readonly attrs: Record<string, string>) { this.disabled = 'disabled' in attrs }
  get id() { return this.attrs.id || '' }
  get tagName() { return this.tag.toUpperCase() }
  getAttribute(n: string) { return n in this.attrs ? this.attrs[n]! : null }
  hasAttribute(n: string) { return n in this.attrs }
  closest(sel: string) { return sel === '[data-wk]' && 'data-wk' in this.attrs ? this : null }
  focus() { this.dom.active = this }
  blur() { if (this.dom.active === this) this.dom.active = null }
  scrollIntoView() {}
  set textContent(v: string) { this.attrs.__text = v }
  get textContent() { return this.attrs.__text ?? '' }
}
class Dom {
  els: El[] = []; active: El | null = null; writes = 0; html = ''
  listeners: Record<string, Array<(e: any) => void>> = {}
  pane: any
  constructor() {
    const dom = this
    this.pane = {
      get innerHTML() { return dom.html }, set innerHTML(v: string) { dom.write(v) },
      addEventListener: (t: string, fn: (e: any) => void) => { (dom.listeners[t] ??= []).push(fn) },
      querySelector: (sel: string) => dom.els.find(e => dom.match(e, sel)) ?? null,
      querySelectorAll: (sel: string) => dom.els.filter(e => dom.match(e, sel)),
      contains: (x: unknown) => dom.els.includes(x as El),
      classList: { contains: () => false, toggle() {}, add() {}, remove() {} },
    }
  }
  write(v: string) {
    this.writes++; this.html = v
    if (this.active && this.els.includes(this.active)) this.active = null
    this.els = []
    for (const m of v.matchAll(/<(button|input|select|textarea|span|div|ul|li|form|label|p)\b([^>]*)>/g)) {
      const attrs: Record<string, string> = {}
      for (const a of m[2]!.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]!] = a[2] === undefined ? '' : unesc(a[2])
      const el = new El(this, m[1]!, attrs)
      if (m[1] === 'textarea') el.value = unesc(v.slice(m.index! + m[0].length, v.indexOf('</textarea>', m.index)))
      if (m[1] === 'select') { const sel = /<option value="([^"]*)" selected>/.exec(v.slice(m.index! + m[0].length, v.indexOf('</select>', m.index))); el.value = sel ? unesc(sel[1]!) : '' }
      this.els.push(el)
    }
  }
  match(e: El, sel: string) {
    const m = /^(\w+)?((?:\[[\w-]+(?:="[^"]*")?\])+)$/.exec(sel)
    if (m) return (!m[1] || e.tag === m[1]) && [...m[2]!.matchAll(/\[([\w-]+)(?:="([^"]*)")?\]/g)].every(a => a[1]! in e.attrs && (a[2] === undefined || e.attrs[a[1]!] === a[2]))
    const id = /^#([\w-]+)$/.exec(sel); if (id) return e.id === id[1]
    return false
  }
  fire(type: string, target: unknown) { for (const fn of this.listeners[type] ?? []) fn({ target, preventDefault() {} }) }
}

type Call = { path: string; opts?: any }
function load(opts: { stored?: Record<string, unknown>; api?: (path: string, o?: any) => Promise<any>; phone?: boolean } = {}) {
  const dom = new Dom()
  const defs: Record<string, any> = {}
  const storage: Record<string, string> = { 'cos.web.work': JSON.stringify(opts.stored ?? {}) }
  const calls: Call[] = []
  const assigned: string[] = []
  const api = opts.api ?? ((path: string) => Promise.resolve(path.startsWith('/api/coord/view') ? JSON.parse(JSON.stringify(VIEW)) : {}))
  const W: Record<string, unknown> = {
    $: (id: string) => (id === 'pane-work' ? dom.pane : dom.els.find(e => e.id === id) ?? null), esc, md: (s: unknown) => esc(s), plain: (s: unknown) => String(s),
    toast: () => {}, skeletonRows: () => '<div class="skel"></div>', isPhone: () => false,
    toDate: (v: unknown) => { if (!v) return null; const d = new Date(v as string); return Number.isNaN(d.getTime()) ? null : d },
    readStore: (k: string) => { try { const v = JSON.parse(storage[k] ?? '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} } },
    writeStore: (k: string, v: unknown) => { storage[k] = JSON.stringify(v) },
    registerPane: (name: string, def: unknown) => { defs[name] = def }, parseRoute: () => ({ pane: 'work', args: [] }), go: () => {}, goBack: () => {},
    replace: () => {}, setCrumb: () => {}, copyText: () => Promise.resolve(), domainLabel: () => '', sessionList: () => Promise.resolve({ sessions: [] }),
    providerGlyph: (p: string) => '<span class="sx-glyph ' + p + '"></span>',
    webKey: { capable: () => !!opts.phone, status: () => Promise.resolve({ activeKeys: 1 }), signerUrlOk: (u: string) => /^https:\/\/mac\.tail0000\.ts\.net:3144\/#h=[A-Za-z0-9_-]{16,64}$/.test(u) },
    api: (path: string, o?: any) => { calls.push({ path, opts: o }); return api(path, o) },
  }
  const document = { addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [], get activeElement() { return dom.active }, hidden: false }
  const window: Record<string, unknown> = { COSWeb: W, scrollTo: () => {}, scrollBy: () => {}, scrollY: 0, scrollX: 0, innerHeight: 800, innerWidth: 1280,
    addEventListener: () => {}, navigator: { platform: 'MacIntel', userAgent: 'test' }, location: { assign: (u: string) => { assigned.push(u) } }, matchMedia: (q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {} }) }
  const ctx = vm.createContext({ window, document, navigator: window.navigator, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    console, Date, JSON, Math, Promise, Array, Object, String, Number, Set, Map, Error, RegExp, isNaN, encodeURIComponent, decodeURIComponent, crypto: globalThis.crypto, CSS: { escape: (s: string) => s } })
  vm.runInContext(SOURCE, ctx)
  const f = defs.work._filters, co = defs.work._coord, S = f.S
  S.tasks = []; S.domains = []; S.complete = true; S.loadedAt = Date.now(); S.open = []; S.openAvailable = true; S.caps = { version: 1, writable: true }; S.intake = []
  const paint = () => { f.renderList(); return dom.html }
  const click = (el: El | null) => { expect(el, 'the control is on screen').toBeTruthy(); dom.fire('click', { closest: (s: string) => el!.closest(s) }) }
  const q = (sel: string) => dom.pane.querySelector(sel) as El | null
  return { f, co, S, dom, calls, storage, paint, click, q, defs, assigned }
}
async function onTab(h: ReturnType<typeof load>) {
  h.paint(); h.click(h.q('button[data-tab="coord"]')); await flush(); return h.dom.html
}
// Each row runs from its own <li class="co-job"> to the next one (or the Latest in COORD heading); opened rows hold lists.
const rows = (html: string) => { const body = html.slice(0, html.lastIndexOf('<h2 class="co-h2">Latest in COORD')); return body.split('<li class="co-job">').slice(1) }

describe('Work > Coordination: the tab', () => {
  it('sits in Work\'s own switch after History, uses the same button as the others, and is remembered', async () => {
    const h = load()
    const html = h.paint()
    const order = [...html.matchAll(/data-wk="tab" data-tab="(\w+)"/g)].map(m => m[1])
    expect(order.slice(0, 4)).toEqual(['review', 'board', 'history', 'coord'])
    expect(html).toContain('<button type="button" data-wk="tab" data-tab="coord" aria-pressed="false">Coordination</button>')
    await onTab(h)
    expect(h.dom.html).toContain('data-tab="coord" aria-pressed="true">Coordination</button>')
    expect(JSON.parse(h.storage['cos.web.work']!).tab).toBe('coord')
    expect(load({ stored: { tab: 'coord' } }).S.tab).toBe('coord')
  })
  it('reads GET /api/coord/view once on entering, and Refresh reads it again', async () => {
    const h = load()
    await onTab(h)
    expect(h.calls.filter(c => c.path.startsWith('/api/coord/view')).map(c => c.path)).toEqual(['/api/coord/view?hours=48&entries=6'])
    h.click(h.q('button[data-wk="refresh"]')); await flush()
    expect(h.calls.filter(c => c.path.startsWith('/api/coord/view'))).toHaveLength(2)
  })
  it('the header carries Add a note and Refresh; the board\'s Add task, the filter row and the notices are not drawn', async () => {
    const html = await onTab(load())
    expect(html).toContain('data-wk="co-note-open"')
    expect(html).not.toContain('data-wk="capture-toggle"')
    expect(html).not.toContain('id="wk-filter-btn"')
    expect(html).toContain('4 coordinations in the last 48 hours, 1 working now. Swift slot held.')
  })
})

describe('Work > Coordination: rows', () => {
  it('one row per coordination, General named "Other notes", with state words in their own colours', async () => {
    const html = await onTab(load())
    const r = rows(html)
    expect(r).toHaveLength(4)
    expect(r.map(x => /<span class="co-title">([^<]*)</.exec(x)![1])).toEqual(['Server 7.0.126', 'Control 0.5.460', 'COS Glasses 6.12.692', 'Other notes'])
    expect(r[0]).toContain('<span class="co-live"><i aria-hidden="true"></i>Building</span>')   // a held lease is the live light
    expect(r[1]).toContain('<span class="co-quiet">Testing</span>')                                 // quiet for two hours: no green
    expect(r[2]).toContain('<span class="co-needs">Blocked</span>')
    expect(r[2]).toContain('<span class="co-flag">FAIL after BUILT</span>')
  })
  it('the line: convention with a total, convention with no total (an open last segment), inferred stages, and none', async () => {
    const r = rows(await onTab(load()))
    const segs = (x: string) => [...x.matchAll(/<span class="co-seg ([^"]*)"/g)].map(m => m[1]!.trim())
    expect(segs(r[0]!)).toEqual(['done co-claude', 'done co-claude', 'next', '', ''])
    expect(r[0]).toContain('aria-label="2 of 5 steps"')
    expect(r[0]).toContain('Step 2 of 5: <b>routes wired</b>')
    expect(segs(r[1]!)).toEqual(['done co-codex', 'done co-codex', 'done co-codex', 'open'])
    expect(r[1]).toContain('Step 3, no total yet')
    expect(segs(r[2]!)).toEqual(['done co-claude', 'done co-claude', 'done co-claude', 'next', '', ''])
    expect(r[2]).toContain('Read from the lines: <b>Ready</b>, 3 of 6.')
    expect(segs(r[3]!)).toEqual([])
    expect(r[3]).toContain('No steps written yet.')
  })
  it('owners are named without session ids or a swallowed marker word', async () => {
    const h = load()
    expect(h.co.short('Claude coord-view owner (side session of lead 8a3945bb)')).toBe('Claude coord-view owner')
    expect(h.co.short('Claude coord-view owner MILESTONE')).toBe('Claude coord-view owner')
    expect(h.co.short('Claude windu-s1-polish (local_b1da6fe6)')).toBe('Claude windu-s1-polish')
    const r = rows(await onTab(h))
    expect(r[0]).toContain('<b>Claude coord-view owner</b> owns it, with one other')
    expect(r[0]).not.toContain('8a3945bb')
  })
  it('the version line shows only when the title does not already name the versions; unsigned lines are not an owner', async () => {
    const h = load({ api: () => { const v = JSON.parse(JSON.stringify(VIEW)); v.coordinations[1].title = 'Lane codex-pack'; return Promise.resolve(v) } })
    const r = rows(await onTab(h))
    expect(r[0]).not.toContain('<span class="co-ver">')                    // "Server 7.0.126" already says 7.0.126
    expect(r[1]).toContain('<span class="co-ver">Control 0.5.460</span>')    // "Lane codex-pack" does not
    expect(r[3]).toContain('<span>Unsigned lines</span>')
    expect(r[3]).not.toContain('owns it')
  })
  it('a tap opens the row: its steps, its lanes, Add a note, and its own latest lines newest first', async () => {
    const h = load()
    await onTab(h)
    h.click(h.q('button[data-wk="co-toggle"][data-id="coord-v-7.0.126"]'))
    const r = rows(h.dom.html)[0]!
    expect(r).toContain('aria-expanded="true"')
    expect(r).toContain('<ol class="co-steps">')
    expect(r).toContain('Lane coord-view holds the swift slot')
    expect(r).toContain('data-wk="co-note-open" data-id="coord-v-7.0.126"')
    const own = r.slice(r.indexOf('Latest on this'))
    expect(own.indexOf('routes wired')).toBeLessThan(own.indexOf('parser written'))
  })
})

describe('Work > Coordination: latest in COORD', () => {
  it('merges every coordination\'s lines once each, newest first, your notes marked, text escaped', async () => {
    const html = await onTab(load())
    const feed = html.slice(html.lastIndexOf('Latest in COORD'))
    const ids = [...feed.matchAll(/<p class="co-e-text">([^<]*)/g)].map(m => unesc(m[1]!))
    expect(ids[0]).toBe('STEP 2/5 routes wired <script>x</script>')
    expect(ids.filter(t => t === 'dup of e20')).toHaveLength(0)   // same entry id: drawn once
    expect(ids).toHaveLength(5)
    expect(ids).not.toContain('lease RELEASED swift-slot')   // lease lines stay in their row, not the global feed
    expect(feed).not.toContain('<script>')
    expect(feed).toContain('<li class="co-e mine">')
    expect(feed).toContain('Your note')
  })
})

describe('Work > Coordination: Add a note', () => {
  function noteHarness(answer: (body: any) => Promise<any>) {
    const sent: any[] = []
    const h = load({ api: (path, o) => {
      if (path === '/api/coord/note') { sent.push(o); return answer(o.body) }
      return Promise.resolve(JSON.parse(JSON.stringify(VIEW)))
    } })
    return { h, sent }
  }
  async function type(h: ReturnType<typeof load>, text: string) {
    const box = h.q('textarea[id="wk-co-text"]') ?? h.q('#wk-co-text')!
    box.value = text; h.dom.fire('input', box)
  }
  it('opens in the row it was asked from, previews the exact line, and sends one line with the coordination', async () => {
    const { h, sent } = noteHarness(() => Promise.resolve({ ok: true, entry: { at: new Date(NOW).toISOString() } }))
    await onTab(h)
    h.click(h.q('button[data-wk="co-toggle"][data-id="coord-v-7.0.126"]'))
    h.click(h.q('button[data-wk="co-note-open"][data-id="coord-v-7.0.126"]'))
    expect(h.dom.html).toContain('<form class="co-composer" data-wk-form="co-note">')
    expect(h.dom.html).toContain('A note is a request, not an approval.')
    expect(h.q('#wk-co-send')!.disabled).toBe(true)
    await type(h, 'please hold\nthe install')
    expect(h.q('#wk-co-preview')!.textContent).toBe('Adds: Miles via COS web (signed-in): re 7.0.126: please hold the install')
    expect(h.q('#wk-co-send')!.disabled).toBe(false)
    h.dom.fire('submit', { getAttribute: (n: string) => (n === 'data-wk-form' ? 'co-note' : null) })
    await flush()
    expect(sent).toEqual([{ method: 'POST', body: { text: 'please hold the install', coordinationId: 'coord-v-7.0.126' } }])
    expect(h.dom.html).not.toContain('data-wk-form="co-note"')
    expect(h.dom.html).toContain('Added to COORD at')
    expect(h.calls.filter(c => c.path.startsWith('/api/coord/view')).length).toBe(2)   // read again after the write
  })
  it('from the header it is about everything: no coordinationId is sent', async () => {
    const { h, sent } = noteHarness(() => Promise.resolve({ ok: true, entry: {} }))
    await onTab(h)
    h.click(h.q('button[data-wk="co-note-open"]'))
    await type(h, 'status please')
    h.dom.fire('submit', { getAttribute: () => 'co-note' }); await flush()
    expect(sent[0].body).toEqual({ text: 'status please' })
  })
  it('a refusal keeps the words and says why; the API token\'s 403 reads as signed-in web only', async () => {
    const { h } = noteHarness(() => Promise.reject(Object.assign(new Error('x'), { status: 403, code: 'some reason' })))
    await onTab(h)
    h.click(h.q('button[data-wk="co-note-open"]'))
    await type(h, 'keep me')
    h.dom.fire('submit', { getAttribute: () => 'co-note' }); await flush()
    expect(h.dom.html).toContain('Notes can only be added from a signed-in COS Control Web. Your note is still here.')
    expect(h.q('#wk-co-text')!.value).toBe('keep me')
    const t = noteHarness(() => Promise.reject(Object.assign(new Error('x'), { status: 409, code: 'coordination_unknown' }))).h
    await onTab(t); t.click(t.q('button[data-wk="co-note-open"]')); await type(t, 'x')
    t.dom.fire('submit', { getAttribute: () => 'co-note' }); await flush()
    expect(t.dom.html).toContain('That coordination is no longer in the last 48 hours.')
  })
  it('a background read never repaints over a note being typed', async () => {
    const { h } = noteHarness(() => Promise.resolve({}))
    await onTab(h)
    h.click(h.q('button[data-wk="co-note-open"]'))
    await type(h, 'half a thought')
    h.dom.active = null   // he tapped elsewhere: the box has lost focus, its words have not
    const before = h.dom.writes
    await h.co.load(false); await flush()
    expect(h.dom.writes).toBe(before)
  })
})

describe('Work > Coordination: the read failing', () => {
  it('an older server (404) says to update; a COORD read failure (503) says so', async () => {
    const old = load({ api: () => Promise.reject(Object.assign(new Error('nope'), { status: 404 })) })
    expect(await onTab(old)).toContain('This server does not have Coordination yet. Update COS on your Mac.')
    const bad = load({ api: () => Promise.reject(Object.assign(new Error('nope'), { status: 503 })) })
    expect(await onTab(bad)).toContain('COS on your Mac could not read the COORD file.')
  })
})

describe('Work > Coordination: house rules in the CSS', () => {
  it('44 px targets on the row and the buttons; green only for the live light; the composer is not fixed to the screen', () => {
    expect(WORK_CSS).toMatch(/\.co-job-head \{[^}]*min-height: 44px/)
    expect(WORK_CSS).toMatch(/\.co-acts \.cx-btn, \.co-composer \.cx-btn \{ min-height: 44px; \}/)
    expect(WORK_CSS).toMatch(/\.co-about select\.field \{[^}]*min-height: 44px/)
    const green = [...WORK_CSS.matchAll(/([^{}]+)\{[^{}]*var\(--run-green(?:-text)?\)[^{}]*\}/g)].map(m => m[1]!.trim())
    for (const sel of green) expect(sel, sel).toMatch(/co-live|co-slot\.held|\.wk\[data-tab='coord'\]/)
    expect(WORK_CSS).not.toMatch(/\.co-composer \{[^}]*position: (fixed|sticky)/)
    expect(WORK_CSS).not.toMatch(/\.co-[\w-]+[^{]*\{[^}]*text-transform: uppercase/)
    // Five words in the switch: on the folded Duo at 85% (rail beside the page) a 14 px gap put More on a second line.
    expect(WORK_CSS).toMatch(/@media \(max-width: 599px\) \{ \.wk-tabs \{ column-gap: 10px; \} \}/)
  })
})

describe('Work > Coordination: Approve on this phone (7.0.128)', () => {
  function phoneHarness(answer: (body: any) => Promise<any>, phone = true) {
    const sent: any[] = []
    const h = load({ phone, api: (path, o) => {
      if (path === '/api/coord/note/handoff') { sent.push(o); return answer(o.body) }
      return Promise.resolve(JSON.parse(JSON.stringify(VIEW)))
    } })
    return { h, sent }
  }
  async function compose(h: ReturnType<typeof load>, text: string) {
    await onTab(h); h.click(h.q('button[data-wk="co-note-open"]'))
    const box = h.q('#wk-co-text')!; box.value = text; h.dom.fire('input', box)
  }
  it('is drawn only where the Mac offers phone approval, and says the note is still a record', async () => {
    const off = phoneHarness(() => Promise.resolve({}), false).h
    await compose(off, 'x')
    expect(off.dom.html).not.toContain('data-wk="co-note-phone"')
    const on = phoneHarness(() => Promise.resolve({})).h
    await compose(on, 'x')
    expect(on.dom.html).toContain('data-wk="co-note-phone"')
    expect(on.dom.html).toContain('It is still a record, not an approval.')
  })
  it('asks the Mac for a handoff with the note and opens only a genuine signer link', async () => {
    const { h, sent } = phoneHarness(() => Promise.resolve({ ok: true, signerUrl: 'https://mac.tail0000.ts.net:3144/#h=' + 'A'.repeat(24) }))
    await compose(h, 'please hold\nthe install')
    h.click(h.q('button[data-wk="co-note-phone"]')); await flush()
    expect(sent).toEqual([{ method: 'POST', body: { text: 'please hold the install' } }])
    expect(h.assigned).toEqual(['https://mac.tail0000.ts.net:3144/#h=' + 'A'.repeat(24)])
  })
  it('a link that is not the signer is never opened, and the words stay', async () => {
    const { h } = phoneHarness(() => Promise.resolve({ ok: true, signerUrl: 'https://evil.example/#h=' + 'A'.repeat(24) }))
    await compose(h, 'keep me')
    h.click(h.q('button[data-wk="co-note-phone"]')); await flush()
    expect(h.assigned).toEqual([])
    expect(h.dom.html).toContain('The approval page could not be opened. Your note is still here.')
    expect(h.q('#wk-co-text')!.value).toBe('keep me')
  })
  it('a refusal says why in plain words and keeps the note', async () => {
    const { h } = phoneHarness(() => Promise.reject(Object.assign(new Error('x'), { status: 409, code: 'no_phone_key' })))
    await compose(h, 'keep me')
    h.click(h.q('button[data-wk="co-note-phone"]')); await flush()
    expect(h.assigned).toEqual([])
    expect(h.dom.html).toContain('No phone has a key yet. Set one up on the approval page first. Your note is still here.')
  })
})

// 7.0.130: public installs have no COORD file. The tab says so in plain words, offers no note it cannot write, and
// shows no Swift slot, reason code or path. Refresh stays, so a file added later shows up.
describe('Work > Coordination: a Mac without a COORD file (7.0.130)', () => {
  const unavailable = (reason: string) => () => Promise.resolve({ v: 1, updatedAt: iso(0), available: false, reason, coordinations: [], leases: [] })
  const calm = (html: string) => {
    expect(html).not.toContain('data-wk="co-note-open"')          // no Add a note, in the header or anywhere else
    expect(html).not.toContain('id="wk-co-text"')                 // and no composer
    expect(html).not.toContain('Swift slot')
    expect(html).not.toContain('cx-notice warn')                  // a calm state, not an error banner
    expect(html).not.toMatch(/coord_|\/Users\/|\/home\/|COORD_[\w-]*\.md/)
    expect(html).toContain('data-wk="refresh"')
  }
  it('no COORD file: one plain line in the header and a short explanation, with notes off', async () => {
    const h = load({ api: unavailable('coord_file_not_found') })
    const html = await onTab(h)
    calm(html)
    expect(html).toContain('No coordination log on this Mac.')
    expect(html).toContain('Coordination lists what your build sessions record in a shared COORD log. This Mac does not have one yet, so there is nothing to show and notes are off.')
  })
  it('an unreadable COORD file: says COS cannot read it and what to check, with notes off', async () => {
    const html = await onTab(load({ api: unavailable('coord_unreadable') }))
    calm(html)
    expect(html).toContain('COS can’t read the coordination log on this Mac.')
    expect(html).toContain('Notes are off until it can. Check that COS can open the folder the log is in, then refresh.')
  })
  it('any other reason reads as unavailable, never as the code', async () => {
    const html = await onTab(load({ api: unavailable('something_new') }))
    calm(html)
    expect(html).toContain('The coordination log is not available on this Mac right now.')
  })
  it('an older server’s 503 keeps its message but draws no Add a note it could not send', async () => {
    const html = await onTab(load({ api: () => Promise.reject(Object.assign(new Error('nope'), { status: 503 })) }))
    expect(html).toContain('COS on your Mac could not read the COORD file.')
    expect(html).not.toContain('data-wk="co-note-open"')
  })
  it('a stray open-composer action (the bar, a stale tap) opens nothing while the log is unavailable', async () => {
    const h = load({ api: unavailable('coord_file_not_found') })
    await onTab(h)
    h.dom.fire('click', { closest: (s: string) => (s === '[data-wk]' ? new El(h.dom, 'button', { 'data-wk': 'co-note-open' }) : null) })
    await flush()
    expect(h.S.co.composer).toBeFalsy()
    expect(h.dom.html).not.toContain('id="wk-co-text"')
  })
  it('an empty COORD file is a real log: Add a note stays, and the empty line is plain', async () => {
    const html = await onTab(load({ api: () => Promise.resolve({ v: 1, updatedAt: iso(0), available: true, source: { file: 'COORD_x.md' }, coordinations: [], leases: [] }) }))
    expect(html).toContain('data-wk="co-note-open"')
    expect(html).toContain('No coordinations in the last 48 hours.')
  })
})
