/**
 * 7.0.94 control usability audit (astra.md, S1 to S4 and Usage Dates): every layer over the page owns the keyboard and
 * gives focus back. These run app.js's and shell.js's own code against a small DOM fake that keeps the two rules a
 * browser enforces: focus() does nothing on a node that is not laid out, hidden or under [inert], and Tab order skips
 * tabindex="-1".
 *   S1  Cmd/Ctrl+K and Cmd/Ctrl+0-8 do nothing while Start a session (or any layer) is open, even with its Cancel focused.
 *   S2  a pick in the section picker lands focus on a visible target for the new route (Back on a reader, the section
 *       button on a list, the rail's current pane when the rail shows), unless the destination took focus itself.
 *   S3  Ask keeps its opener, holds Tab inside, makes the page inert, and Escape/Cancel return to the opener.
 *   S4  an open picker closes at the 600 px breakpoint (390 to 900), and focus lands on the visible rail.
 *   Usage Dates: Tab stays in the sheet, the ranges are one radio group (one Tab stop, arrows choose), the page is inert.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'

const APP = readFileSync(new URL('./app.js', import.meta.url), 'utf8')
const SHELL = readFileSync(new URL('./shell.js', import.meta.url), 'utf8')
function cutFrom(src: string, from: string, to: string) {
  const a = src.indexOf(from), b = src.indexOf(to, a + from.length)
  if (a < 0 || b < 0) throw Error('Production region missing: ' + from)
  return src.slice(a, b)
}
const cut = (from: string, to: string) => cutFrom(APP, from, to)

// ── a small DOM ─────────────────────────────────────────
type Doc = ReturnType<typeof makeDoc>
class El {
  tagName: string; parent: El | null = null; children: El[] = []; attrs = new Map<string, string>(); cls = new Set<string>()
  disabled = false; type = ''; value = ''; laidOut = true; style: Record<string, string> = {}; doc!: Doc
  constructor(tag: string, props: Record<string, any> = {}) {
    this.tagName = tag.toUpperCase()
    for (const [k, v] of Object.entries(props)) {
      if (k === 'class') String(v).split(/\s+/).filter(Boolean).forEach(c => this.cls.add(c))
      else if (k === 'disabled' || k === 'type' || k === 'laidOut') (this as any)[k] = v
      else this.attrs.set(k, String(v))
    }
  }
  get id() { return this.attrs.get('id') || '' }
  get classList() {
    const s = this.cls
    return { add: (c: string) => s.add(c), remove: (c: string) => s.delete(c), contains: (c: string) => s.has(c), toggle: (c: string, on?: boolean) => { const v = on === undefined ? !s.has(c) : on; if (v) s.add(c); else s.delete(c); return v } }
  }
  get hidden() { return this.attrs.has('hidden') }
  set hidden(v: boolean) { if (v) this.attrs.set('hidden', ''); else this.attrs.delete('hidden') }
  get tabIndex() { return this.attrs.has('tabindex') ? Number(this.attrs.get('tabindex')) : 0 }
  set tabIndex(v: number) { this.attrs.set('tabindex', String(v)) }
  getAttribute(k: string) { return this.attrs.has(k) ? this.attrs.get(k)! : null }
  setAttribute(k: string, v: string) { this.attrs.set(k, String(v)) }
  removeAttribute(k: string) { this.attrs.delete(k) }
  hasAttribute(k: string) { return this.attrs.has(k) }
  append(...kids: El[]) { kids.forEach(k => { k.parent = this; this.children.push(k) }); return this }
  remove() { if (this.parent) { this.parent.children = this.parent.children.filter(c => c !== this); this.parent = null } }
  get isConnected() { let n: El | null = this; while (n.parent) n = n.parent; return n === this.doc.documentElement }
  contains(n: any) { for (let x = n; x; x = x.parent) if (x === this) return true; return false }
  matches(sel: string) { return sel.split(',').some(s => matchComplex(this, s.trim().split(/\s+/))) }
  closest(sel: string) { for (let x: El | null = this; x; x = x.parent) if (x.matches(sel)) return x; return null }
  querySelectorAll(sel: string): El[] { const out: El[] = []; const walk = (n: El) => n.children.forEach(c => { if (c.matches(sel)) out.push(c); walk(c) }); walk(this); return out }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] || null }
  getClientRects() { for (let x: El | null = this; x; x = x.parent) if (!x.laidOut || x.cls.has('hidden') || (x.tagName === 'DIALOG' && !x.attrs.has('open'))) return []; return [{}] }
  focus() { if (this.getClientRects().length && !this.closest('[inert]')) this.doc.activeElement = this }
  select() { this.selected = true }
  selected = false
}
function matchCompound(el: El, c: string) {
  const re = /([a-z]+)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/gi
  let m: RegExpExecArray | null, any = false
  while ((m = re.exec(c))) {
    any = true
    if (m[1] && el.tagName !== m[1].toUpperCase()) return false
    if (m[2] && el.id !== m[2]) return false
    if (m[3] && !el.cls.has(m[3])) return false
    if (m[4]) { if (!el.attrs.has(m[4])) return false; if (m[5] !== undefined && el.attrs.get(m[4]) !== m[5]) return false }
  }
  return any
}
function matchComplex(el: El, parts: string[]): boolean {
  if (!matchCompound(el, parts[parts.length - 1]!)) return false
  let rest = parts.slice(0, -1), x = el.parent
  while (rest.length && x) { if (matchCompound(x, rest[rest.length - 1]!)) rest = rest.slice(0, -1); x = x.parent }
  return rest.length === 0
}
function makeDoc() {
  const doc: any = { activeElement: null, listeners: {} as Record<string, Array<(e: any) => void>> }
  const html = new El('html'), body = new El('body')
  doc.documentElement = html; doc.body = body
  const own = (n: El) => { n.doc = doc; n.children.forEach(own) }
  doc.adopt = (n: El) => own(n)
  doc.getElementById = (id: string) => html.querySelector('#' + id)
  doc.querySelector = (s: string) => html.querySelector(s)
  doc.querySelectorAll = (s: string) => html.querySelectorAll(s)
  doc.addEventListener = (t: string, fn: (e: any) => void) => { (doc.listeners[t] ??= []).push(fn) }
  html.doc = doc; body.doc = doc; html.append(body)
  doc.activeElement = body
  return doc
}
const h = (tag: string, props: Record<string, any> = {}, ...kids: El[]) => new El(tag, props).append(...kids)

// ── the page: the shell, the picker, Ask and Start a session, as index.html lays them out ──
const PANES = ['today', 'messages', 'speakers', 'sessions', 'work', 'settings']
function page(o: { wide?: boolean; sideRail?: boolean; pane?: string } = {}) {
  const env = { wide: !!o.wide, sideRail: !!o.sideRail }
  const doc = makeDoc()
  const pane = o.pane || 'sessions'
  const topbar = h('header', { id: 'topbar', class: 'topbar' },
    h('button', { id: 'topbar-back', class: 'topbar-back hidden' }),
    h('button', { id: 'section-btn', 'aria-haspopup': 'dialog', 'aria-expanded': 'false' }),
    h('button', { id: 'ask-btn', 'data-open-ask': '' }))
  const rail = h('nav', { class: 'rail' }, ...PANES.map(p => h('button', { class: 'rail-btn', 'data-pane': p, ...(p === pane ? { 'aria-current': 'page' } : {}) })))
  const shell = h('div', { id: 'app-shell', class: 'app-shell' }, topbar, rail,
    h('main', { id: 'workspace' }, h('button', { id: 'in-page' }), h('input', { id: 'page-field' })))
  const menu = h('div', { id: 'section-menu', class: 'sheet-backdrop hidden', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'sheet' }, h('p', { class: 'menu-host' }), h('div', { class: 'list' },
      ...PANES.map(p => h('button', { class: 'nav-row', 'data-goto': p, ...(p === pane ? { 'aria-current': 'page' } : {}) })))))
  const ask = h('div', { id: 'ask-sheet', class: 'sheet-backdrop hidden', role: 'dialog', 'aria-modal': 'true' },
    h('div', { class: 'sheet' },
      h('form', { id: 'ask-form' }, h('input', { id: 'ask-q', type: 'search' }), h('input', { id: 'ask-file', type: 'file', class: 'hidden' }), h('button', { id: 'ask-close' })),
      h('div', { id: 'ask-results' }, h('button', { id: 'ask-go-messages', 'data-goto': 'messages' }), h('button', { id: 'ask-go-work', 'data-goto': 'work', disabled: true }))))
  const dialog = h('dialog', { id: 'session-start-dialog' }, h('form', { id: 'session-start-form' },
    h('select', { id: 'session-start-model' }), h('textarea', { id: 'session-start-prompt' }), h('button', { id: 'session-start-cancel' }), h('button', { id: 'session-start-submit' })))
  doc.body.append(shell, dialog, menu, ask)
  doc.adopt(doc.documentElement)
  const layout = () => { topbar.laidOut = !env.wide; rail.laidOut = env.wide || env.sideRail }
  layout()

  const timers: Array<() => void> = []
  const routeHooks: Array<(r: unknown) => void> = []
  const went: string[] = [], backs: number[] = []
  const window: any = { COSWeb: {}, matchMedia: (q: string) => ({ matches: q === '(min-width: 600px)' ? env.wide : false }) }
  const $ = (id: string) => doc.getElementById(id)
  const stubs = {
    window, document: doc, $, routeHooks, setTimeout: (fn: () => void) => { timers.push(fn) },
    sideRail: () => env.sideRail,
    loadFileDomains: () => ({ then: () => {} }), renderAsk: () => {}, paintAskFiles: () => {}, paintAskClip: () => {}, askKit: () => null,
    returnSends: (e: any) => !!(e.key === 'Enter' && (e.metaKey || e.ctrlKey) && e.target && e.target.tagName === 'TEXTAREA'),
    NEXT_PREP: { open: false }, closeNextPrep: () => false,
  }
  const src = [
    cut('  function openMenu() {', '  // 7.0.33 A12 (Anand round 2, slide 27)'),
    cut('  function openAsk(prefill, opener) {', '  function renderAsk() {'),
    cut("  document.addEventListener('keydown', function (e) {\n    if (window.COSWeb.readerMedia", "  document.querySelectorAll('[data-mode]')"),
  ].join('\n')
  // eslint-disable-next-line no-new-func
  const fns = new Function(...Object.keys(stubs), `${src}\nreturn { openMenu, closeMenu, menuKey, menuFits, modalLayer, trapTab, openAsk, closeAsk, focusRouteTarget, focusablesIn, shownEl };`)(...Object.values(stubs))
  window.COSWeb.modalLayer = fns.modalLayer

  // shell.js's pane shortcuts, against the same page.
  const W = { go: (p: string) => went.push(p), goBack: () => backs.push(1), modalLayer: fns.modalLayer }
  const shellKeys = cutFrom(SHELL, "  document.addEventListener('keydown', function (e) {", '  W.onRoute(paintNavbar);')
  // eslint-disable-next-line no-new-func
  new Function('W', 'document', shellKeys)(W, doc)

  const flush = () => { while (timers.length) timers.shift()!() }
  const key = (k: string, mods: Record<string, boolean> = {}) => {
    const e: any = { key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, isComposing: false, ...mods, target: doc.activeElement || doc.body, defaultPrevented: false, preventDefault() { this.defaultPrevented = true } }
    ;(doc.listeners.keydown || []).forEach((fn: (e: any) => void) => fn(e))
    return e
  }
  const route = (r: { reader?: boolean } = {}) => {
    $('topbar-back').classList.toggle('hidden', !r.reader)
    $('section-btn').classList.toggle('hidden', !!r.reader)
    routeHooks.forEach(fn => fn({}))
    flush()
  }
  const active = () => doc.activeElement as El
  return { doc, env, window, fns, $, flush, key, route, layout, active, went, backs, shell, menu, ask, dialog }
}

describe('S2/S4: the section picker', () => {
  it('opens on the current row with the page inert, keeps Tab inside, moves with the arrows, and Escape returns to its button', () => {
    const p = page()
    p.$('section-btn').focus()
    p.fns.openMenu()
    expect(p.active().getAttribute('data-goto')).toBe('sessions')
    expect(p.shell.hasAttribute('inert')).toBe(true)
    expect(p.$('section-btn').getAttribute('aria-expanded')).toBe('true')
    expect(p.fns.modalLayer()).toBe('menu')

    p.key('ArrowDown'); expect(p.active().getAttribute('data-goto')).toBe('work')
    p.key('ArrowUp'); p.key('ArrowUp'); expect(p.active().getAttribute('data-goto')).toBe('speakers')
    p.key('End'); expect(p.active().getAttribute('data-goto')).toBe('settings')
    p.key('ArrowDown'); expect(p.active().getAttribute('data-goto'), 'Down wraps to the top').toBe('today')
    p.key('Home'); expect(p.active().getAttribute('data-goto')).toBe('today')
    const back = p.key('Tab', { shiftKey: true })
    expect(back.defaultPrevented).toBe(true)
    expect(p.active().getAttribute('data-goto'), 'Shift+Tab from the first row wraps to the last').toBe('settings')
    const fwd = p.key('Tab')
    expect(fwd.defaultPrevented).toBe(true)
    expect(p.active().getAttribute('data-goto'), 'Tab from the last row wraps to the first').toBe('today')

    const esc = p.key('Escape')
    expect(esc.defaultPrevented).toBe(true)
    expect(p.menu.classList.contains('hidden')).toBe(true)
    expect(p.shell.hasAttribute('inert')).toBe(false)
    expect(p.$('section-btn').getAttribute('aria-expanded')).toBe('false')
    expect(p.active().id).toBe('section-btn')
  })

  it('a tap on the backdrop returns to the button too', () => {
    const p = page()
    p.$('section-btn').focus()
    p.fns.openMenu()
    p.fns.closeMenu('restore')
    expect(p.active().id).toBe('section-btn')
  })

  it('a pick that opens a reader lands focus on its Back; a list keeps the section button', () => {
    const p = page()
    p.$('section-btn').focus(); p.fns.openMenu()
    p.fns.closeMenu()
    p.route({ reader: true })
    expect(p.active().id, 'the section button hid with the reader: Back is the visible target').toBe('topbar-back')

    const q = page()
    q.$('section-btn').focus(); q.fns.openMenu()
    q.fns.closeMenu()
    q.route()
    expect(q.active().id).toBe('section-btn')
  })

  it('a destination that focuses its own field keeps it', () => {
    const p = page()
    p.$('section-btn').focus(); p.fns.openMenu()
    p.fns.closeMenu()
    p.$('page-field').focus()
    p.route({ reader: true })
    expect(p.active().id).toBe('page-field')
  })

  it("route()'s own closeMenu on a closed picker never moves focus", () => {
    const p = page()
    p.$('in-page').focus()
    p.fns.closeMenu(); p.route()
    expect(p.active().id).toBe('in-page')
  })

  it('S4: the picker is a phone control: it does not open at 600 px or more, nor beside the folded side rail', () => {
    expect(page({ wide: true }).fns.menuFits()).toBe(false)
    expect(page({ sideRail: true }).fns.menuFits()).toBe(false)
    const p = page({ wide: true })
    p.fns.openMenu()
    expect(p.menu.classList.contains('hidden')).toBe(true)
    expect(p.shell.hasAttribute('inert')).toBe(false)
  })

  it('S4: an open picker at 390 px widened to 900 closes, and focus lands on the visible rail, not the hidden top bar', () => {
    const p = page()
    p.$('section-btn').focus(); p.fns.openMenu()
    p.env.wide = true; p.layout()
    expect(p.fns.menuFits()).toBe(false)
    // railSync (every resize, fold and media change) closes it when it stops fitting.
    p.fns.closeMenu('route')
    p.flush()
    expect(p.menu.classList.contains('hidden')).toBe(true)
    expect(p.shell.hasAttribute('inert')).toBe(false)
    expect(p.active().getAttribute('data-pane')).toBe('sessions')
    expect(p.active().classList.contains('rail-btn')).toBe(true)
  })

  it('railSync closes it whenever it stops fitting, not only when the side rail comes on', () => {
    const rs = cut('  function railSync() {', '  /** A keyboard and a fine pointer')
    expect(rs).toContain("if (on || (typeof menuFits === 'function' && !menuFits())) closeMenu('route');")
    expect(rs).toContain("window.addEventListener('resize', railMoved);")
  })
})

describe('S3: Ask', () => {
  it('keeps its opener, makes the page inert, holds Tab inside, and Escape returns to the opener', () => {
    const p = page()
    p.$('in-page').focus()
    p.fns.openAsk()
    p.flush()
    expect(p.active().id).toBe('ask-q')
    expect(p.shell.hasAttribute('inert')).toBe(true)
    expect(p.fns.modalLayer()).toBe('ask')
    // The hidden file input and the disabled row are not Tab stops: the last stop is the Messages row.
    expect(p.fns.focusablesIn(p.ask.querySelector('.sheet')).map((e: El) => e.id)).toEqual(['ask-q', 'ask-close', 'ask-go-messages'])
    p.$('ask-go-messages').focus()
    expect(p.key('Tab').defaultPrevented).toBe(true)
    expect(p.active().id, 'Tab from the last stop wraps to the box').toBe('ask-q')
    expect(p.key('Tab', { shiftKey: true }).defaultPrevented).toBe(true)
    expect(p.active().id, 'Shift+Tab from the box wraps to the last stop').toBe('ask-go-messages')
    p.$('ask-q').focus()
    expect(p.key('Tab').defaultPrevented).toBe(true)
    expect(p.active().id).toBe('ask-close')

    p.key('Escape')
    expect(p.ask.classList.contains('hidden')).toBe(true)
    expect(p.shell.hasAttribute('inert')).toBe(false)
    expect(p.active().id).toBe('in-page')
  })

  it('Cancel returns to the opener; an opener that went away returns to the visible route target', () => {
    const p = page()
    p.$('ask-btn').focus()
    p.fns.openAsk(); p.flush()
    p.fns.closeAsk('restore')
    expect(p.active().id).toBe('ask-btn')

    const q = page()
    q.$('in-page').focus()
    q.fns.openAsk(); q.flush()
    q.$('in-page').remove()
    q.fns.closeAsk('restore')
    expect(q.active().id).toBe('section-btn')
  })

  it('Cmd/Ctrl+K inside Ask keeps the sheet and its opener, and puts the cursor back in the box', () => {
    const p = page()
    p.$('in-page').focus()
    p.key('k', { metaKey: true }); p.flush()
    expect(p.fns.modalLayer()).toBe('ask')
    p.$('ask-close').focus()
    const again = p.key('k', { ctrlKey: true })
    expect(again.defaultPrevented).toBe(true)
    expect(p.active().id).toBe('ask-q')
    p.key('Escape')
    expect(p.active().id, 'still the first opener').toBe('in-page')
  })

  it('Escape mid-composition does not close Ask', () => {
    const p = page()
    p.fns.openAsk(); p.flush()
    p.key('Escape', { isComposing: true })
    expect(p.ask.classList.contains('hidden')).toBe(false)
  })

  it('a result that navigates leaves focus to the destination, and only a lost focus lands on the route target', () => {
    const p = page()
    p.$('in-page').focus()
    p.fns.openAsk(); p.flush()
    p.$('ask-go-messages').focus()
    p.fns.closeAsk()
    p.route({ reader: true })
    expect(p.active().id, 'not the opener: the person went somewhere').toBe('topbar-back')
    expect(p.shell.hasAttribute('inert')).toBe(false)
  })

  it('Cancel, the backdrop and Escape restore; navigation paths do not', () => {
    const click = cut("  document.addEventListener('click', function (e) {\n    // Opening details", "  document.addEventListener('submit'")
    expect(click).toContain("if (!t) { if (e.target.id === 'ask-sheet') closeAsk('restore'); if (e.target.id === 'section-menu') closeMenu('restore'); return; }")
    expect(click).toContain("if (t.id === 'ask-close') return closeAsk('restore');")
    expect(click).toContain('if (inSheet) closeAsk(); closeMenu();')
  })
})

describe('S1: global shortcuts while a layer is open', () => {
  it('Start a session open with Cancel focused: Cmd/Ctrl+K opens nothing and Cmd/Ctrl+0-8, Back and Home change no route', () => {
    const p = page()
    p.dialog.setAttribute('open', '')
    p.$('session-start-cancel').focus()
    expect(p.fns.modalLayer()).toBe('dialog')
    for (const mods of [{ metaKey: true, ctrlKey: false }, { ctrlKey: true, metaKey: false }]) {
      const e = p.key('k', mods)
      expect(e.defaultPrevented, 'the browser binding is held back too').toBe(true)
      expect(p.ask.classList.contains('hidden')).toBe(true)
      p.key('1', mods); p.key('0', mods); p.key('ArrowLeft', mods); p.key('H', { ...mods, shiftKey: true })
    }
    expect(p.went).toEqual([])
    expect(p.backs).toEqual([])
    p.$('session-start-submit').focus()
    p.key('6', { metaKey: true })
    expect(p.went, 'Start focused: same').toEqual([])
  })

  it('a send key in the dialog\'s own field still submits its own form, and Escape is left to the dialog', () => {
    const p = page()
    p.dialog.setAttribute('open', '')
    const form = p.$('session-start-form') as any
    let submitted = 0
    form.requestSubmit = () => { submitted++ }
    p.$('session-start-prompt').focus()
    p.key('Enter', { metaKey: true })
    expect(submitted).toBe(1)
    expect(p.key('Escape').defaultPrevented, 'the native dialog cancels itself').toBe(false)
  })

  it('with nothing open the shortcuts work as before, once each', () => {
    const p = page()
    p.$('in-page').focus()
    p.key('2', { metaKey: true })
    expect(p.went).toEqual(['speakers'])
    p.key('k', { metaKey: true })
    expect(p.fns.modalLayer()).toBe('ask')
  })

  it('Ask, the picker, Usage Dates and Today\'s sheet each hold the pane shortcuts, even off a text field', () => {
    const p = page()
    p.fns.openAsk(); p.flush()
    p.$('ask-go-messages').focus()
    p.key('3', { metaKey: true })
    expect(p.went).toEqual([])
    p.fns.closeAsk('restore')

    p.$('section-btn').focus(); p.fns.openMenu()
    p.key('1', { ctrlKey: true })
    expect(p.went).toEqual([])
    expect(p.menu.classList.contains('hidden')).toBe(false)
    p.fns.closeMenu('restore')

    const dates = h('div', { id: 'u-range-back', class: 'u-range-back pop' }, h('div', { class: 'u-range', role: 'dialog', 'aria-modal': 'true' }, h('button', { id: 'u-apply' })))
    p.doc.body.append(dates); p.doc.adopt(dates)
    p.$('u-apply').focus()
    expect(p.fns.modalLayer()).toBe('dates')
    p.key('k', { metaKey: true }); p.key('4', { metaKey: true })
    expect(p.ask.classList.contains('hidden')).toBe(true)
    expect(p.went).toEqual([])
    dates.classList.add('hidden')

    p.doc.documentElement.classList.add('ta-open')
    expect(p.fns.modalLayer()).toBe('today-sheet')
    p.$('in-page').focus()
    p.key('k', { metaKey: true }); p.key('5', { metaKey: true })
    expect(p.ask.classList.contains('hidden')).toBe(true)
    expect(p.went).toEqual([])
  })

  it('the image viewer outranks everything and keeps its own keys', () => {
    const p = page()
    p.dialog.setAttribute('open', '')
    p.window.COSWeb.readerMedia = { isOpen: () => true }
    expect(p.fns.modalLayer()).toBe('media')
    p.$('in-page').focus()
    p.key('k', { metaKey: true }); p.key('1', { metaKey: true })
    expect(p.ask.classList.contains('hidden')).toBe(true)
    expect(p.went).toEqual([])
  })

  it('shell.js asks app.js, and app.js exports the question', () => {
    expect(SHELL).toContain('if (W.modalLayer && W.modalLayer()) return;')
    expect(APP).toContain('window.COSWeb.modalLayer = modalLayer;')
  })
})

describe('Usage Dates: a modal sheet with a real radio group', () => {
  function presets(checked: string | null) {
    const doc = makeDoc()
    const names = ['Last 7 days', 'Last 30 days', 'This month', 'All history']
    const group = h('div', { class: 'u-presets', role: 'radiogroup' }, ...names.map(n => h('button', { class: 'u-preset', role: 'radio', 'data-period': n, 'aria-checked': String(n === checked) })))
    const back = h('div', { id: 'u-range-back', class: 'u-range-back pop' }, h('div', { class: 'u-range' }, group,
      h('div', { id: 'u-custom' }), h('p', { id: 'u-range-err' }), h('button', { id: 'u-range-apply' })))
    doc.body.append(back); doc.adopt(doc.documentElement)
    return { doc, back, list: group.children }
  }
  it('Up/Left and Down/Right move and choose, wrapping; Home and End go to the ends', () => {
    const { doc, list } = presets('Last 7 days')
    const picks: string[] = []
    const src = cut('  function uPresetKey(e) {', '  function uSheetPlace() {')
    // eslint-disable-next-line no-new-func
    const uPresetKey = new Function('document', 'uSheetPick', `${src}\nreturn uPresetKey;`)(doc, (p: string) => picks.push(p))
    const press = (k: string) => { const e: any = { key: k, target: doc.activeElement, preventDefault() { this.prevented = true } }; uPresetKey(e); return e }
    list[0]!.focus()
    expect(press('ArrowDown').prevented).toBe(true)
    expect(doc.activeElement).toBe(list[1])
    press('ArrowRight'); expect(doc.activeElement).toBe(list[2])
    press('End'); expect(doc.activeElement).toBe(list[3])
    press('ArrowDown'); expect(doc.activeElement, 'wraps').toBe(list[0])
    press('ArrowLeft'); expect(doc.activeElement, 'wraps back').toBe(list[3])
    press('Home'); expect(doc.activeElement).toBe(list[0])
    expect(picks).toEqual(['Last 30 days', 'This month', 'All history', 'Last 7 days', 'All history', 'Last 7 days'])
    expect(press('Tab').prevented, 'Tab is the sheet\'s, not the group\'s').toBeUndefined()
  })

  it('the group is one Tab stop: the checked range, or the first while a month or custom dates are in force', () => {
    const run = (period: string) => {
      const { doc, list } = presets(null)
      const SX = { uSheet: { period, from: '2026-11-01', to: '2026-11-27' } }
      const src = cut('  function uSheetCheck() {', '  function uSheetApply() {')
      // eslint-disable-next-line no-new-func
      const check = new Function('document', '$', 'SX', 'U_CUSTOM', 'uCustomError', `${src}\nreturn uSheetCheck;`)(doc, (id: string) => doc.getElementById(id), SX, 'Custom dates', () => '')
      check()
      return list.map((b: El) => [b.getAttribute('aria-checked'), b.getAttribute('tabindex')])
    }
    expect(run('This month')).toEqual([['false', '-1'], ['false', '-1'], ['true', '0'], ['false', '-1']])
    expect(run('Custom dates')).toEqual([['false', '0'], ['false', '-1'], ['false', '-1'], ['false', '-1']])
  })

  it('opening makes the page inert and holds Tab in the sheet; closing frees the page before focus goes back', () => {
    const open = cut('  function uOpenRange(anchor, custom) {', '  function uPresetKey(e) {')
    expect(open).toContain("if (trapTab(e, back.querySelector('.u-range'))) return;")
    expect(open).toContain('uPresetKey(e);')
    expect(open.indexOf("shellHold('dates');")).toBeGreaterThan(open.indexOf('uSheetCheck();'))
    const close = cut('  function uCloseRange(applied) {', '  function uRefocus(S) {')
    expect(close.indexOf("shellFree('dates');")).toBeGreaterThan(-1)
    expect(close.indexOf("shellFree('dates');"), 'Apply returns early: the page is freed first').toBeLessThan(close.indexOf('if (applied) return;'))
  })

  it('a Dates button that is gone after the sheet closes still lands focus on a visible target', () => {
    const src = cut('  function uRefocus(S) {', '\n  }\n') + '\n  }'
    let after = 0
    const doc = makeDoc()
    const gone = h('button', { id: 'usage-dates' }); gone.doc = doc
    // eslint-disable-next-line no-new-func
    const uRefocus = new Function('document', 'shownEl', 'focusAfterRoute', `${src}\nreturn uRefocus;`)(doc, (el: El) => !!(el && el.getClientRects().length), () => { after++ })
    uRefocus({ anchor: gone })
    expect(after).toBe(1)
  })

  it('browser Back under Ask or Dates takes the layer down', () => {
    // 7.0.113: the image viewer's own Back is skipped first (compact-reply-7113-web.test.ts).
    const pop = cut("  window.addEventListener('popstate', function (e) {\n    // 7.0.113: Back from the image viewer", '  });')
    expect(pop).toContain("if (ask && !ask.classList.contains('hidden')) closeAsk();")
    expect(pop).toContain('if (SX.uSheet) uCloseRange(false);')
  })
})

describe('index.html', () => {
  const HTML = readFileSync(new URL('./index.html', import.meta.url), 'utf8')
  it('the section button says whether its picker is open, and the Ask box has a name', () => {
    expect(HTML).toMatch(/id="section-btn"[^>]*aria-controls="section-menu" aria-expanded="false"/)
    expect(HTML).toMatch(/id="ask-q"[^>]*aria-label="Ask COS or find a session"/)
  })
  it('the layers sit outside the shell, so making the shell inert never reaches them', () => {
    const shellEnd = HTML.indexOf('<dialog id="session-start-dialog"')
    expect(HTML.indexOf('<div id="section-menu"')).toBeGreaterThan(shellEnd)
    expect(HTML.indexOf('<div id="ask-sheet"')).toBeGreaterThan(shellEnd)
  })
})
