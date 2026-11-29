/**
 * 7.0.110 8A (Miles 2026-11-29, his 11/20 call): Work's filters are one control on every Work tab at every width. A
 * search field and one Filter button (an icon, with a count of the filters changed from their defaults); under them each
 * changed filter as underlined text ("Domain: Quilt") with an x that resets that one filter. Defaults stay quiet. Filter
 * opens the same choices as before (Domain, Scope, and on the board its Order). Also A7: a scroll the page makes jumps
 * instead of gliding under reduced motion.
 *
 * Runs the REAL panes/work.js in a vm with a fake COSWeb and a small fake DOM (the shape of work-edit-first-tap-web), and
 * reads work.css, app.css and speakers.js as text. A source test cannot see layout: whether the row fits beside the rail on
 * the open Duo and how the dashed stitch reads are for the browser check.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const SOURCE = readFileSync(join(HERE, 'panes', 'work.js'), 'utf8')
const SPEAKERS = readFileSync(join(HERE, 'panes', 'speakers.js'), 'utf8')
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
const WORK_CSS = strip(readFileSync(join(HERE, 'panes', 'work.css'), 'utf8'))
const APP_CSS = strip(readFileSync(join(HERE, 'app.css'), 'utf8'))
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)) }
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

const TASKS = [
  { id: 'a1b2c3d4e5f6', workIdentity: 'a1b2c3d4e5f6', domain: 'quilt', text: 'Ship the pricing page fix', workStage: 'draft', workRevision: 'f'.repeat(64), createdAt: '2026-11-05' },
  { id: 'b1b2c3d4e5f6', workIdentity: 'b1b2c3d4e5f6', domain: 'personal', text: 'Book the dentist', workStage: 'planned', workRevision: 'e'.repeat(64), createdAt: '2026-11-07' },
]
const DOMAINS = [{ name: 'quilt', label: 'Quilt' }, { name: 'personal', label: 'Personal' }]
const TABS = ['review', 'board', 'history', 'focus', 'sort', 'waiting'] as const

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
}
class Dom {
  els: El[] = []
  active: El | null = null
  writes = 0
  html = ''
  listeners: Record<string, Array<(e: any) => void>> = {}
  pane: any
  constructor() {
    const dom = this
    this.pane = {
      get innerHTML() { return dom.html },
      set innerHTML(v: string) { dom.write(v) },
      addEventListener: (t: string, fn: (e: any) => void) => { (dom.listeners[t] ??= []).push(fn) },
      querySelector: (sel: string) => dom.els.find(e => dom.match(e, sel)) ?? null,
      querySelectorAll: (sel: string) => dom.els.filter(e => dom.match(e, sel)),
      contains: (x: unknown) => dom.els.includes(x as El),
      classList: { contains: () => false, toggle() {}, add() {}, remove() {} },
    }
  }
  write(v: string) {
    this.writes++; this.html = v
    if (this.active && this.els.includes(this.active)) this.active = null   // a replaced node loses focus
    this.els = []
    for (const m of v.matchAll(/<(button|input|select|span|div|ul|li|form|label)\b([^>]*)>/g)) {
      const attrs: Record<string, string> = {}
      for (const a of m[2]!.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]!] = a[2] === undefined ? '' : unesc(a[2])
      const el = new El(this, m[1]!, attrs)
      if (m[1] === 'select') { const sel = /<option value="([^"]*)" selected>/.exec(v.slice(m.index! + m[0].length, v.indexOf('</select>', m.index))); el.value = sel ? unesc(sel[1]!) : '' }
      this.els.push(el)
    }
  }
  match(e: El, sel: string) {
    const m = /^(\w+)?\[([\w-]+)(?:="([^"]*)")?\]$/.exec(sel)
    if (m) return (!m[1] || e.tag === m[1]) && m[2]! in e.attrs && (m[3] === undefined || e.attrs[m[2]!] === m[3])
    const id = /^#([\w-]+)$/.exec(sel); if (id) return e.id === id[1]
    return false
  }
  fire(type: string, target: unknown) { for (const fn of this.listeners[type] ?? []) fn({ target, preventDefault() {} }) }
}

/** The real pane. `media` answers each matchMedia query (unknown queries do not match); `phone` is W.isPhone. */
function load(opts: { media?: Record<string, boolean> | null; phone?: boolean; tab?: string } = {}) {
  const dom = new Dom()
  const defs: Record<string, any> = {}
  const storage: Record<string, string> = {}
  const W: Record<string, unknown> = {
    $: (id: string) => (id === 'pane-work' ? dom.pane : dom.els.find(e => e.id === id) ?? null), esc, md: (s: unknown) => esc(s), plain: (s: unknown) => String(s),
    toast: () => {}, skeletonRows: () => '<div class="skel"></div>', isPhone: () => !!opts.phone,
    toDate: (v: unknown) => { if (!v) return null; const d = new Date(v as string); return Number.isNaN(d.getTime()) ? null : d },
    readStore: (k: string) => { try { const v = JSON.parse(storage[k] ?? '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} } },
    writeStore: (k: string, v: unknown) => { storage[k] = JSON.stringify(v) },
    registerPane: (name: string, def: unknown) => { defs[name] = def }, parseRoute: () => ({ pane: 'work', args: [] }), go: () => {}, goBack: () => {},
    replace: () => {}, setCrumb: () => {}, copyText: () => Promise.resolve(), domainLabel: () => '', sessionList: () => Promise.resolve({ sessions: [] }),
    api: () => Promise.resolve({}),
  }
  const document = { addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [], get activeElement() { return dom.active }, hidden: false }
  const media = opts.media === undefined ? {} : opts.media
  const window: Record<string, unknown> = { COSWeb: W, scrollTo: () => {}, scrollBy: () => {}, scrollY: 0, scrollX: 0, innerHeight: 800, innerWidth: 1280,
    addEventListener: () => {}, navigator: { platform: 'MacIntel', userAgent: 'test' } }
  if (media) window.matchMedia = (q: string) => ({ matches: !!media[q], media: q, addEventListener() {}, removeEventListener() {} })
  const ctx = vm.createContext({ window, document, navigator: window.navigator, setTimeout: () => 0, clearTimeout: () => {}, setInterval: () => 0, clearInterval: () => {},
    console, Date, JSON, Math, Promise, Array, Object, String, Number, Set, Map, Error, RegExp, isNaN, encodeURIComponent, decodeURIComponent, crypto: globalThis.crypto, CSS: { escape: (s: string) => s } })
  vm.runInContext(SOURCE, ctx)
  const f = defs.work._filters
  const S = f.S
  S.tasks = JSON.parse(JSON.stringify(TASKS)); S.domains = DOMAINS; S.complete = true; S.loadedAt = Date.now(); S.open = []; S.openAvailable = true
  S.caps = { version: 1, writable: true }; S.intake = []
  if (opts.tab) S.tab = opts.tab
  const paint = () => { f.renderList(); return dom.html }
  const click = (el: El | null) => { expect(el, 'the control is on screen').toBeTruthy(); dom.fire('click', { closest: (s: string) => el!.closest(s) }) }
  const change = (el: El, value: string) => { el.value = value; dom.fire('change', el) }
  const q = (sel: string) => dom.pane.querySelector(sel) as El | null
  const qa = (sel: string) => dom.pane.querySelectorAll(sel) as El[]
  return { f, S, dom, storage, paint, click, change, q, qa }
}
const chips = (html: string) => [...html.matchAll(/<li class="wk-chip"><span class="wk-chip-text">([^<]*)<\/span><button type="button" class="wk-chip-x" data-wk="filter-reset" data-filter="(\w+)"/g)].map(m => ({ text: unesc(m[1]!), key: m[2]! }))
const badge = (html: string) => { const m = /<span class="wk-filter-n" aria-hidden="true">(\d+)<\/span>/.exec(html); return m ? Number(m[1]) : 0 }
const WIDE = { '(min-width: 600px)': true, '(min-width: 900px)': true, '(pointer: fine)': true, '(hover: hover)': true }
const NARROW = { '(max-width: 599px)': true, '(pointer: coarse)': true, '(any-pointer: coarse)': true }

describe('8A: one filter control on every Work tab, every width', () => {
  for (const tab of TABS) {
    it(`${tab}: the search field and the Filter button, the same at desktop, the open Duo and the folded Duo`, () => {
      const desk = load({ media: WIDE, phone: false, tab }).paint()
      const duo = load({ media: { ...WIDE, '(pointer: coarse)': true, '(any-pointer: coarse)': true }, phone: true, tab }).paint()
      const fold = load({ media: NARROW, phone: true, tab }).paint()
      for (const html of [desk, duo, fold]) {
        expect(html.split('id="wk-filter-btn"').length - 1, 'one Filter button').toBe(1)
        expect(html.split('id="wk-q"').length - 1, 'one search field').toBe(1)
        expect(html).toContain('<div class="wk-filters"><div class="wk-filter-row"><form class="cx-search" data-wk-form="search" role="search">')
        // The old wide block is gone: no select stands beside the search before Filter opens.
        expect(html).not.toContain('data-wk-select=')
      }
      const block = (html: string) => html.slice(html.indexOf('<div class="wk-filters">'))
      const own = load({ media: WIDE, phone: false, tab }).f.filters()
      expect(block(desk).startsWith(own), 'the paint carries filters() as built').toBe(true)
      expect(load({ media: NARROW, phone: true, tab }).f.filters()).toBe(own)
      expect(load({ media: { ...WIDE, '(pointer: coarse)': true, '(any-pointer: coarse)': true }, phone: true, tab }).f.filters()).toBe(own)
      expect(block(duo).startsWith(own) && block(fold).startsWith(own)).toBe(true)
    })
  }
  it('no width hides the control: no rule in work.css takes it away, and the phone rule no longer pushes Filter under the search', () => {
    for (const sel of ['.wk-filters', '.wk-filter-row', '.wk-filter-btn', '.wk-chips', '.wk-chip']) {
      for (const m of WORK_CSS.matchAll(new RegExp('[^{}]*' + sel.replace('.', '\\.') + '[^{}\\w-]*\\{([^}]*)\\}', 'g'))) {
        expect(m[1], sel).not.toMatch(/display:\s*none|visibility:\s*hidden/)
      }
    }
    expect(WORK_CSS).not.toMatch(/\.wk-filters \.cx-search \{[^}]*flex-basis:\s*100%/)
    // control.css's phone rule (.cx-search: flex-basis 100%, order 3) would put Filter on its own line; the row wins it back.
    expect(WORK_CSS).toMatch(/\.wk-filter-row \.cx-search \{[^}]*flex: 1 1 auto;[^}]*order: 0;/)
  })
})

describe('8A: only filters that differ from their defaults are listed, with the count', () => {
  it('defaults stay quiet: no list, no count, the button says Filters', () => {
    const html = load({ tab: 'board' }).paint()
    expect(chips(html)).toEqual([])
    expect(html).not.toContain('wk-chips')
    expect(badge(html)).toBe(0)
    expect(html).toContain('aria-label="Filters" title="Filters"')
  })
  it('each changed filter is one line of text: Domain, Scope and, on the board, Order', () => {
    const h = load({ tab: 'board' })
    h.S.domain = 'quilt'
    expect(chips(h.paint())).toEqual([{ text: 'Domain: Quilt', key: 'domain' }])
    h.S.scope = 'progress'
    expect(chips(h.paint())).toEqual([{ text: 'Domain: Quilt', key: 'domain' }, { text: 'Scope: In progress', key: 'scope' }])
    h.S.orders['domain:quilt|progress'] = 'newest'
    const html = h.paint()
    expect(chips(html).map(c => c.text)).toEqual(['Domain: Quilt', 'Scope: In progress', 'Order: Newest'])
    expect(badge(html)).toBe(3)
    expect(html).toContain('aria-label="Filters, 3 changed"')
    expect(html).toContain('aria-label="Clear Domain: Quilt"')
  })
  it('the count is always the number of listed filters, over every combination and tab', () => {
    for (const tab of TABS) for (const domain of ['', 'quilt']) for (const scope of ['all', 'attention', 'completed']) for (const order of ['board', 'recent', 'oldest']) {
      const h = load({ tab })
      h.S.domain = domain; h.S.scope = scope; h.S.orders[(domain ? 'domain:' + domain : 'all') + '|' + scope] = order
      const html = h.paint(), listed = chips(html)
      const want = (domain ? 1 : 0) + (scope !== 'all' ? 1 : 0) + (tab === 'board' && order !== 'board' ? 1 : 0)
      expect(listed.length, `${tab} ${domain} ${scope} ${order}`).toBe(want)
      expect(badge(html), `${tab} ${domain} ${scope} ${order}`).toBe(want)
    }
  })
  it('Order sorts only the board: off the board it is neither listed nor counted nor offered', () => {
    const h = load({ tab: 'review' })
    h.S.orders['all|all'] = 'newest'; h.S.filtersOpen = true
    const html = h.paint()
    expect(chips(html)).toEqual([])
    expect(html).not.toContain('data-wk-select="order"')
    h.S.tab = 'board'
    const board = h.paint()
    expect(chips(board)).toEqual([{ text: 'Order: Newest', key: 'order' }])
    // On the board the Order choice lives in the Filter choices now, not in the board's heading.
    expect(board.indexOf('data-wk-select="order"')).toBeGreaterThan(board.indexOf('id="wk-filter-panel"'))
    expect(board.slice(board.indexOf('<div class="wk-board-head">'))).not.toContain('data-wk-select')
  })
})

describe('8A: Filter opens the same choices; each x resets exactly its filter', () => {
  it('Filter opens Domain and Scope (and Order on the board) and closes them; focus stays on Filter', () => {
    const h = load({ tab: 'board' })
    h.paint()
    expect(h.q('#wk-filter-panel')).toBeNull()
    h.click(h.q('#wk-filter-btn'))
    expect(h.S.filtersOpen).toBe(true)
    expect(h.q('#wk-filter-btn')!.getAttribute('aria-expanded')).toBe('true')
    expect(h.q('#wk-filter-btn')!.getAttribute('aria-controls')).toBe('wk-filter-panel')
    expect(h.qa('[data-wk-select]').map(e => e.getAttribute('data-wk-select'))).toEqual(['domain', 'scope', 'order'])
    expect(h.dom.active?.id).toBe('wk-filter-btn')
    // A choice made in it goes through the pane's one change handler and shows up under the search.
    h.change(h.q('select[data-wk-select="domain"]')!, 'personal')
    expect(h.S.domain).toBe('personal')
    expect(chips(h.dom.html)).toEqual([{ text: 'Domain: Personal', key: 'domain' }])
    expect(h.q('#wk-filter-panel'), 'the choices stay open after a choice').toBeTruthy()
    h.click(h.q('#wk-filter-btn'))
    expect(h.S.filtersOpen).toBe(false)
    expect(h.q('#wk-filter-panel')).toBeNull()
    expect(h.q('#wk-filter-btn')!.getAttribute('aria-expanded')).toBe('false')
  })
  for (const key of ['domain', 'scope', 'order'] as const) {
    it(`the x on ${key} resets ${key} and leaves the other two as they were`, () => {
      const h = load({ tab: 'board' })
      h.S.domain = 'quilt'; h.S.scope = 'attention'; h.S.orders['domain:quilt|attention'] = 'recent'
      h.paint()
      const x = h.qa('[data-wk="filter-reset"]').filter(e => e.getAttribute('data-filter') === key)
      expect(x).toHaveLength(1)
      h.click(x[0]!)
      const left = chips(h.dom.html).map(c => c.key)
      expect(left).toEqual(['domain', 'scope', 'order'].filter(k => k !== key))
      expect(h.S.domain).toBe(key === 'domain' ? '' : 'quilt')
      expect(h.S.scope).toBe(key === 'scope' ? 'all' : 'attention')
      expect(h.f.changed().some((c: { key: string }) => c.key === 'order')).toBe(key !== 'order')
      expect(badge(h.dom.html)).toBe(2)
      expect(h.dom.active?.id, 'focus goes to Filter, not lost with the removed x').toBe('wk-filter-btn')
    })
  }
  it('clearing Domain on the board when Order was the default does not bring an Order up from another view', () => {
    const h = load({ tab: 'board' })
    h.S.orders['all|all'] = 'oldest'; h.S.domain = 'quilt'
    h.paint()
    expect(chips(h.dom.html).map(c => c.key)).toEqual(['domain'])
    h.click(h.qa('[data-wk="filter-reset"]')[0]!)
    expect(chips(h.dom.html)).toEqual([])
    // Board order is the default, so it is saved as no entry at all, not as an explicit 'board'.
    expect(JSON.parse(h.storage['cos.web.work']!).orders).toEqual({})
  })
  it('the order reset is saved (the board remembers it), an unknown key changes nothing', () => {
    const h = load({ tab: 'board' })
    h.S.orders['all|all'] = 'newest'
    expect(h.f.reset('order')).toBe(true)
    expect(JSON.parse(h.storage['cos.web.work']!).orders).toEqual({})
    expect(h.f.reset('nope')).toBe(false)
  })
  it('a repaint with the same data (the 30 s check) keeps the choices open and the page the same', () => {
    const h = load({ tab: 'board' })
    h.S.domain = 'quilt'
    h.paint(); h.click(h.q('#wk-filter-btn'))
    const before = h.dom.html
    expect(h.f.listHtml()).toBe(before)
    h.paint()
    expect(h.dom.html).toBe(before)
    expect(h.q('#wk-filter-panel')).toBeTruthy()
  })
})

describe('8A: the filters are underlined text, never pills; every target is 44 px on touch', () => {
  const rules = (sel: string) => [...WORK_CSS.matchAll(new RegExp('(^|[}\\s,])' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g'))].map(m => m[2]!)
  it('no rule rounds or fills the filter text, its list or its x', () => {
    for (const sel of ['.wk-chips', '.wk-chip', '.wk-chip-text', '.wk-chip-x']) {
      const decls = rules(sel)
      expect(decls.length, sel).toBeGreaterThan(0)
      for (const d of decls) {
        for (const r of d.matchAll(/border-radius:\s*([^;]+)/g)) expect(r[1]!.trim(), sel).toBe('0')
        expect(d, sel).not.toMatch(/background/)
        expect(d, sel).not.toMatch(/border(?:-(?:top|left|right))?:\s*\d/)
      }
    }
    expect(rules('.wk-chip-text').join(';')).toMatch(/border-bottom:\s*1\.5px dashed var\(--accent\)/)
    expect(SOURCE).not.toMatch(/class="[^"]*pill/)
    expect(WORK_CSS).not.toMatch(/\.wk-[\w-]*pill/)
  })
  it('the Filter button is the 44 px icon button; the x is 44 px on any touch screen', () => {
    expect(load().paint()).toContain('class="icon-btn wk-filter-btn"')
    expect(APP_CSS).toMatch(/\.icon-btn \{[^}]*width: 44px; height: 44px;/)
    expect(WORK_CSS).toContain('@media (any-pointer: coarse) { .wk-chip-x { min-width: 44px; min-height: 44px; } }')
  })
  it('no em dash or arrow in what the control says', () => {
    const h = load({ tab: 'board' })
    h.S.domain = 'quilt'; h.S.scope = 'completed'; h.S.orders['domain:quilt|completed'] = 'recent'; h.S.filtersOpen = true
    h.paint()
    const text = h.f.filters().replace(/<[^>]*>/g, ' ') + ' ' + [...h.dom.html.matchAll(/(?:aria-label|title)="([^"]*)"/g)].map(m => m[1]).join(' ')
    expect(text).not.toMatch(/[—–→←⇒]|->|=>/)
  })
})

describe('A7: a scroll the page makes jumps under reduced motion', () => {
  it('work.js: auto under reduce, smooth otherwise, smooth when matchMedia is missing', () => {
    expect(load({ media: { '(prefers-reduced-motion: reduce)': true } }).f.scrollBehavior()).toBe('auto')
    expect(load({ media: {} }).f.scrollBehavior()).toBe('smooth')
    expect(load({ media: null }).f.scrollBehavior()).toBe('smooth')
  })
  it('both of Work’s scrolls (Show workspace, Inspect) use it, and no smooth scroll is left in work.js', () => {
    expect(SOURCE.split("scrollIntoView({ block: 'start', behavior: scrollBehavior() })").length - 1).toBe(2)
    expect(SOURCE).not.toContain("behavior: 'smooth'")
  })
  it('speakers.js scrollZone: the same choice, guarded for a missing matchMedia', () => {
    const m = /z\.scrollIntoView\(\{ block: 'nearest', behavior: (window\.matchMedia && window\.matchMedia\('\(prefers-reduced-motion: reduce\)'\)\.matches \? 'auto' : 'smooth') \}\)/.exec(SPEAKERS)
    expect(m).toBeTruthy()
    const pick = (window: unknown) => new Function('window', 'return ' + m![1])(window)
    expect(pick({ matchMedia: (q: string) => ({ matches: q === '(prefers-reduced-motion: reduce)' }) })).toBe('auto')
    expect(pick({ matchMedia: () => ({ matches: false }) })).toBe('smooth')
    expect(pick({})).toBe('smooth')
    expect(SPEAKERS).not.toContain("behavior: 'smooth'")
  })
})
