/**
 * Anand slides 18 and 19 (2026-12-04 priority fixes) with Miles's Dec 2 words: Refresh is one way, in one place. Where the
 * pointer is coarse, the screen narrow and nothing hovers (the phone, the folded Duo) the page is pulled down; everywhere
 * else (the open Duo, a desk, a narrow window with a mouse) the header ends in one Refresh icon. The orange word on Today,
 * the buttons with words, Work's rail copy, Usage's two and the one in the Sessions menu all became that one pattern.
 * Settings gets a row for the web app itself. The gesture's pure rule, its wiring (sliced from app.js and run against a
 * fake page), the panes' markup and the Settings row. No browser: the feel of the pull needs a phone.
 */
import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(HERE, p), 'utf8')
const APP = read('app.js'), INDEX = read('index.html'), CONTROL_CSS = read('control.css'), APP_CSS = read('app.css')
function slice(src: string, from: string, to: string) {
  const a = src.indexOf(from), b = src.indexOf(to, a + from.length)
  if (a < 0 || b < 0) throw new Error('marker moved: ' + (a < 0 ? from : to))
  return src.slice(a, b)
}
const PULL_SRC = slice(APP, '  // ── Anand slides 18 and 19: Refresh is one way, in one place ──', '  // Every pane module is a plain script after this one')

// ── the pure rule ───────────────────────────────────────────────────────────────────────────────────────────────────
const decide = new Function(PULL_SRC + '\nreturn pullDecide;')() as (p: Record<string, unknown>) => { lock: string; dist: number; ready: boolean; hold: boolean }
const at = (x: number, y: number, more: Record<string, unknown> = {}) => decide({ x0: 100, y0: 200, x, y, scrolled: false, lock: '', slop: 10, threshold: 72, ...more })

describe('the pull rule (pure)', () => {
  it('a scroller under the finger, or the page, already scrolled down: never a pull, whatever the move', () => {
    expect(at(100, 400, { scrolled: true })).toEqual({ lock: 'off', dist: 0, ready: false, hold: false })
  })
  it('inside the slop it waits and cancels nothing, whichever way it leans (second review: a strip’s dx 3, dy 4)', () => {
    // It used to take a first downward-leaning move from the browser before deciding; on iOS that can block a sideways
    // scroll for the whole gesture. Now only a decided pull holds its moves.
    expect(at(103, 197)).toEqual({ lock: '', dist: 0, ready: false, hold: false })
    expect(at(101, 205)).toEqual({ lock: '', dist: 0, ready: false, hold: false })
    expect(at(103, 204)).toEqual({ lock: '', dist: 0, ready: false, hold: false })
  })
  it('down past the slop is a pull; it is ready from the threshold on', () => {
    expect(at(104, 240)).toEqual({ lock: 'pull', dist: 40, ready: false, hold: true })
    expect(at(104, 272)).toEqual({ lock: 'pull', dist: 72, ready: true, hold: true })
  })
  it('sideways (an image swipe, a tab row) or upward (a scroll) is not a pull, and stays not one', () => {
    expect(at(140, 220).lock).toBe('off')
    expect(at(100, 150).lock).toBe('off')
    expect(at(100, 400, { lock: 'off' }).lock).toBe('off')
  })
  it('once a pull, moving back up only shortens it: under the threshold it is not ready', () => {
    expect(at(100, 230, { lock: 'pull' })).toEqual({ lock: 'pull', dist: 30, ready: false, hold: true })
    expect(at(100, 150, { lock: 'pull' })).toEqual({ lock: 'pull', dist: 0, ready: false, hold: true })
  })
})

// ── the wiring, against a fake page ─────────────────────────────────────────────────────────────────────────────────
type Fn = (e: any) => void
function page(o: { mq?: boolean; still?: boolean; modal?: string; route?: string; scrolledAt?: number; pageY?: number; disabled?: boolean; strip?: boolean; vlist?: number } = {}) {
  const on: Record<string, Fn[]> = {}, opts: Record<string, any> = {}
  let clicks = 0
  const btn: any = { disabled: !!o.disabled, isConnected: true, getClientRects: () => [1], click: () => { clicks++ } }
  const mk = (cls: string[] = []) => { const s = new Set(cls); return { contains: (c: string) => s.has(c), toggle: (c: string, v?: boolean) => { if (v ?? !s.has(c)) s.add(c); else s.delete(c) }, add: (c: string) => s.add(c), set: s } }
  const pane: any = { classList: mk(), querySelectorAll: (sel: string) => (sel === '.pg-refresh' ? [btn] : []) }
  // A finger on a row inside a list inside the page: the list's scrollTop is o.scrolledAt (0 at its top).
  const root: any = { nodeType: 1, scrollTop: 0, parentElement: null, closest: () => null }
  // o.strip: the list scrolls sideways (a tab strip under 600 px): wider than its box, overflow-x auto.
  // o.vlist: the list is a vertical scroller (Sessions' list, the folded framed workspace): overflow-y auto, which makes
  // overflow-x compute to auto, with o.vlist px of stray horizontal overflow.
  // Computed as a browser does: a strip that sets only overflow-x: auto has overflow-y auto too, with no height to scroll.
  const list: any = { nodeType: 1, scrollTop: o.scrolledAt || 0, parentElement: root, closest: () => null,
    // Round three, the real numbers: Speakers' strip is 32 px tall with 7 px of vertical overflow from its 46 px tap layer.
    scrollWidth: o.strip ? 640 : 300 + (o.vlist || 0), clientWidth: 300, scrollHeight: o.vlist != null ? 2400 : o.strip ? 39 : 48, clientHeight: o.vlist != null ? 600 : o.strip ? 32 : 48,
    overflowX: o.strip || o.vlist != null ? 'auto' : 'visible', overflowY: o.strip || o.vlist != null ? 'auto' : 'visible' }
  const row: any = { nodeType: 1, scrollTop: 0, parentElement: list, closest: (sel: string) => (sel.includes('input') && row.isField ? row : null) }
  let ind: any = null
  const doc: any = {
    documentElement: { classList: mk(), scrollTop: 0 }, scrollingElement: { scrollTop: o.pageY || 0 },
    body: { appendChild: (el: any) => { ind = el } },
    addEventListener: (name: string, fn: Fn, opt: any) => { (on[name] ||= []).push(fn); opts[name] = opt },
    removeEventListener: (name: string, fn: Fn) => { on[name] = (on[name] || []).filter(f => f !== fn) },
    createElement: () => ({ classList: mk(), style: {} as Record<string, string>, setAttribute() {}, innerHTML: '' }),
  }
  const win: any = { scrollY: o.pageY || 0, matchMedia: (q: string) => ({ matches: q.includes('reduced-motion') ? !!o.still : o.mq !== false }),
    getComputedStyle: (el: any) => ({ overflowX: el.overflowX || 'visible', overflowY: el.overflowY || 'visible' }) }
  const timers: Function[] = [], crumbs: Array<[string, Record<string, unknown>]> = []
  const api = new Function('document', 'window', '$', 'parseRoute', 'modalLayer', 'setTimeout', 'layoutCrumb', PULL_SRC + '\nreturn { hook: pullHook, PULL: PULL, MQ: PULL_MQ, target: pullTarget, scrolled: pullScrolled, crumb: pullCrumb };')(
    doc, win, (id: string) => (id === 'pane-' + (o.route || 'work') ? pane : id === 'pull-ind' ? ind : null),
    () => ({ pane: o.route || 'work', args: [] }), () => o.modal || '', (fn: Function) => { timers.push(fn); return timers.length },
    (what: string, data: Record<string, unknown>) => { crumbs.push([what, data]); return true })
  api.hook()
  const fire = (name: string, x: number, y: number, target = row) => {
    const ev: any = { target, touches: [{ clientX: x, clientY: y }], cancelable: true, prevented: false, preventDefault() { this.prevented = true } }
    ;(on[name] || []).forEach(fn => fn(ev))
    return ev
  }
  const pull = (path: Array<[number, number]>, target = row) => {
    fire('touchstart', path[0][0], path[0][1], target)
    const moves = path.slice(1).map(([x, y]) => fire('touchmove', x, y, target))
    const [lx, ly] = path[path.length - 1]
    ;(on.touchend || []).forEach(fn => fn({ target, touches: [], changedTouches: [{ clientX: lx, clientY: ly }] }))
    return moves
  }
  return { api, on, opts, pull, fire, row, btn, pane, doc, timers, crumbs, ind: () => ind, clicks: () => clicks }
}
const DOWN: Array<[number, number]> = [[100, 120], [101, 126], [102, 150], [102, 210]]

describe('the pull, wired (sliced from app.js)', () => {
  it('a pull down past the threshold presses the page’s own Refresh, once, and takes the moves from the browser', () => {
    const p = page()
    const moves = p.pull(DOWN)
    expect(p.clicks()).toBe(1)
    // The first move is inside the slop (undecided): the browser keeps it. Every move after the pull is decided is held.
    expect(moves.map(m => m.prevented)).toEqual([false, true, true])
    expect(p.opts.touchmove).toEqual({ passive: false })
    expect(p.opts.touchstart).toEqual({ passive: true })
    // The non-passive move listener is on only while a pull could be starting; after the finger lifts it is off.
    expect(p.on.touchmove).toEqual([])
    const flat = page({ mq: false }); flat.fire('touchstart', 100, 120)
    expect(flat.on.touchmove || []).toEqual([])
  })
  it('short of the threshold, sideways, or upward: nothing is pressed and the browser keeps the move', () => {
    const short = page(); short.pull([[100, 120], [100, 150]]); expect(short.clicks()).toBe(0)
    const side = page(); const m = side.pull([[100, 120], [150, 130], [220, 140]]); expect(side.clicks()).toBe(0); expect(m.some(x => x.prevented)).toBe(false)
    const up = page(); up.pull([[100, 300], [100, 250], [100, 120]]); expect(up.clicks()).toBe(0)
  })
  it('a sideways strip (Speakers’ tabs under 600 px): its first sample dx 3, dy 4 is not cancelled, and it is never a pull', () => {
    const strip = page({ strip: true })
    const moves = strip.pull([[100, 120], [103, 124], [140, 128], [200, 200]])
    expect(moves.map(m => m.prevented)).toEqual([false, false, false])
    expect(strip.clicks()).toBe(0)
    // Even a straight pull down that starts on the strip is left to the strip: no pull is armed there at all.
    const down = page({ strip: true }); const dm = down.pull(DOWN)
    expect([down.clicks(), dm.some(m => m.prevented), (down.on.touchmove || []).length]).toEqual([0, false, 0])
    // Without the strip the same first sample is not cancelled either (undecided), then a downward pull is held.
    const plain = page(); const m2 = plain.pull([[100, 120], [103, 124], [104, 200]])
    expect(m2.map(m => m.prevented)).toEqual([false, true])
    expect(plain.clicks()).toBe(1)
  })
  it('a vertical scroller with stray sideways width (Sessions’ list, the framed workspace) never switches the pull off (round two)', () => {
    for (const stray of [2, 15, 40]) { const p = page({ vlist: stray }); p.pull(DOWN); expect(p.clicks(), stray + ' px').toBe(1) }
    // A list with 40 px or more of vertical overflow is a vertical scroller even when 16 px or more wider than its box.
    const tall = page({ vlist: 40 }); Object.assign((tall as any).row.parentElement, { scrollHeight: 340, clientHeight: 300 })
    tall.pull(DOWN); expect(tall.clicks()).toBe(1)
    // A real sideways strip still blocks; one only 15 px wider than its box does not count as one.
    const strip = page({ strip: true }); strip.pull(DOWN); expect(strip.clicks()).toBe(0)
    const thin = page(); Object.assign((thin as any).row.parentElement, { scrollWidth: 315, overflowX: 'auto', overflowY: 'auto' })
    thin.pull(DOWN); expect(thin.clicks()).toBe(1)
  })
  it('a list under the finger not at its top, or the page scrolled, is a scroll, never a pull', () => {
    const list = page({ scrolledAt: 40 }); list.pull(DOWN); expect(list.clicks()).toBe(0)
    const pg = page({ pageY: 12 }); pg.pull(DOWN); expect(pg.clicks()).toBe(0)
  })
  it('only on a coarse, narrow, no-hover screen; never over a dialog or sheet, in a field, or in focus mode', () => {
    const desk = page({ mq: false }); desk.pull(DOWN); expect(desk.clicks()).toBe(0)
    const modal = page({ modal: 'ask' }); modal.pull(DOWN); expect(modal.clicks()).toBe(0)
    const field = page(); field.row.isField = true; field.pull(DOWN); expect(field.clicks()).toBe(0)
  })
  it('never while something is being typed: a focused field anywhere on the page (the keyboard is up)', () => {
    const typing = page(); typing.doc.activeElement = { matches: (sel: string) => sel.includes('textarea'), getClientRects: () => [1], closest: () => null }
    typing.pull(DOWN); expect(typing.clicks()).toBe(0)
    const button = page(); button.doc.activeElement = { matches: () => false }
    button.pull(DOWN); expect(button.clicks()).toBe(1)
  })
  it('only a field on screen in this page refuses it: a focus WebKit kept in a pane a route hid does not (round two)', () => {
    const field = (o: { rects: boolean; mine: boolean; inPane?: boolean }) => ({ matches: () => true, getClientRects: () => (o.rects ? [1] : []),
      closest: (s: string) => (s === '.pane' && o.inPane !== false ? {} : null), mine: o.mine })
    const here = page(); here.pane.contains = (el: any) => !!el.mine; here.doc.activeElement = field({ rects: true, mine: true })
    here.pull(DOWN); expect(here.clicks()).toBe(0)
    const hidden = page(); hidden.pane.contains = (el: any) => !!el.mine; hidden.doc.activeElement = field({ rects: false, mine: false })
    hidden.pull(DOWN); expect(hidden.clicks()).toBe(1)
    const other = page(); other.pane.contains = (el: any) => !!el.mine; other.doc.activeElement = field({ rects: true, mine: false })
    other.pull(DOWN); expect(other.clicks()).toBe(1)
    // A field outside every pane (a sheet's, the top bar's) on screen still counts.
    const loose = page(); loose.pane.contains = () => false; loose.doc.activeElement = field({ rects: true, mine: false, inPane: false })
    loose.pull(DOWN); expect(loose.clicks()).toBe(0)
  })
  it('a route change during the pull (the pane hidden, its button still in the page) presses nothing', () => {
    const p = page()
    p.fire('touchstart', 100, 120); p.fire('touchmove', 101, 140); p.fire('touchmove', 101, 220)
    p.btn.getClientRects = () => []                    // its pane is hidden now: another page is on screen
    ;(p.on.touchend || []).forEach(fn => fn({ touches: [] }))
    expect(p.clicks()).toBe(0)
    const q = page()
    q.fire('touchstart', 100, 120); q.fire('touchmove', 101, 140); q.fire('touchmove', 101, 220)
    q.pane.querySelectorAll = () => [{ disabled: false, isConnected: true, getClientRects: () => [1], click() {} }]   // the new page's own Refresh
    ;(q.on.touchend || []).forEach(fn => fn({ touches: [] }))
    expect(q.clicks()).toBe(0)
  })
  it('a page with no Refresh of its own (the COS thread, a reader) or a disabled one is never pulled', () => {
    const none = page(); none.pane.querySelectorAll = () => []; none.pull(DOWN); expect(none.clicks()).toBe(0)
    const busy = page({ disabled: true }); busy.pull(DOWN); expect(busy.clicks()).toBe(0)
  })
  it('a second pull while one runs does nothing; the arrow turns at least 600 ms, then goes', () => {
    vi.useFakeTimers()
    try {
      const p = page()
      p.pull(DOWN)
      expect(p.api.PULL.running).toBe(true)
      p.pull(DOWN)
      expect(p.clicks()).toBe(1)
      expect(p.ind().classList.set.has('busy')).toBe(true)
    } finally { vi.useRealTimers() }
  })
  it('under Reduce Motion the arrow only appears: it neither follows the finger nor turns', () => {
    const still = page({ still: true })
    still.fire('touchstart', 100, 120); still.fire('touchmove', 101, 126); still.fire('touchmove', 101, 190)
    expect(still.ind().style.transform).toBe('translateY(0px)')
    const moving = page()
    moving.fire('touchstart', 100, 120); moving.fire('touchmove', 101, 126); moving.fire('touchmove', 101, 190)
    expect(moving.ind().style.transform).toMatch(/^translateY\(\d+px\) rotate\(\d+deg\)$/)
    expect(APP_CSS).toContain('@media (prefers-reduced-motion: reduce) { .pull-ind { transition: none; } .pull-ind.busy .icon { animation: none; } }')
  })
  it('breadcrumbs: a pull that fired, and a would-be pull refused with why; fixed labels and numbers, at most 6 a page load and 2 of a kind', () => {
    const fired = page(); fired.pull(DOWN)
    expect(fired.crumbs).toEqual([['pull', { pane: 'work', dist: 90 }]])
    const cases: Array<[string, ReturnType<typeof page>]> = [['scrolled', page({ scrolledAt: 40 })], ['sideways', page({ strip: true })], ['modal', page({ modal: 'ask' })]]
    const field = page(); field.doc.activeElement = { matches: () => true, getClientRects: () => [1], closest: () => null }; cases.push(['field', field])
    const skip = page(); skip.row.isField = true; cases.push(['skip', skip])
    for (const [why, p] of cases) { p.pull(DOWN); expect(p.crumbs, why).toEqual([['pull-no', { pane: 'work', dist: 90, why }]]) }
    // A short or sideways refused gesture (an ordinary scroll) leaves nothing.
    const scroll = page({ scrolledAt: 40 }); scroll.pull([[100, 300], [100, 250], [100, 120]]); scroll.pull([[100, 120], [180, 130]])
    expect(scroll.crumbs).toEqual([])
    // The caps: 2 of a kind, 6 in all, a page load.
    const many = page({ scrolledAt: 40 }); for (let i = 0; i < 5; i++) many.pull(DOWN)
    expect(many.crumbs).toHaveLength(2)
    many.doc.activeElement = { matches: () => true, getClientRects: () => [1], closest: () => null }; (many as any).row.parentElement.scrollTop = 0
    for (let i = 0; i < 5; i++) many.pull(DOWN)
    many.doc.activeElement = null
    for (let i = 0; i < 5; i++) many.pull(DOWN)
    expect(many.crumbs.length).toBeLessThanOrEqual(6)
    expect(many.crumbs.map(c => c[0] + ':' + (c[1].why || ''))).toEqual(['pull-no:scrolled', 'pull-no:scrolled', 'pull-no:field', 'pull-no:field', 'pull:'])
    for (const [, d] of many.crumbs) for (const v of Object.values(d)) expect(['number', 'string']).toContain(typeof v)
    // The page-load cap, straight: five kinds, three tries each, gives 2 of each until 6 in all.
    const cap = page()
    for (const why of ['scrolled', 'sideways', 'field', 'modal', 'skip']) for (let i = 0; i < 3; i++) cap.api.crumb('pull-no', why, 80)
    expect(cap.crumbs.map(c => c[1].why)).toEqual(['scrolled', 'scrolled', 'sideways', 'sideways', 'field', 'field'])
    expect(APP).toContain('var PULL_CRUMB_MAX = 6, PULL_CRUMB_KIND = 2')
  })
  it('boot hooks it once; the skip list keeps a pull off the rail, fields, dividers, the graph, dialogs and sheets', () => {
    expect(slice(APP, '  function boot() {', '\n  }\n')).toContain("if (typeof pullHook === 'function') pullHook();")
    for (const s of ['input', 'textarea', '.rail', 'dialog', '[aria-modal="true"]', '.sheet-backdrop', '.ta-layer', '.rm-view', '.split-handle', '.sx-handle', '.mm-graph']) expect(PULL_SRC).toContain(s)
    // Third review: no hook that nothing sets. Nothing in the web app sets data-no-pull, so the skip list does not name it.
    expect(PULL_SRC).not.toContain('data-no-pull')
    // And the arrow's comments say what it does: it waits only on a disabled Refresh (no shared "still reading" signal).
    expect(APP_CSS).not.toContain('It turns while the page reads.')
    expect(APP_CSS).toContain('so there it stops at\n   600 ms whether or not the read has finished (app.js pullRun).')
    // Round two: only Sessions' header button disables while it reads; the list head's icon from 600 px never does.
    expect(APP_CSS).toContain("and Sessions only its header's (the list under 600 px, Usage, COS cost; the list head's icon\n   from 600 px never is)")
    expect(INDEX).not.toMatch(/sx-list-refresh"[^>]*disabled/)
  })
})

// ── where the icon is, and where it is not ──────────────────────────────────────────────────────────────────────────
describe('one icon at the header’s end; not drawn where the page is pulled', () => {
  it('the CSS hides it on exactly the screens the pull runs on, keeping it for a screen reader and a keyboard', () => {
    const mq = /var PULL_MQ = '([^']+)'/.exec(APP)![1]
    // Second review: any fine pointer keeps the icon (an Android phone with a mouse, an iPad with a trackpad).
    expect(mq).toBe('(max-width: 599px) and (pointer: coarse) and (hover: none) and (not (any-pointer: fine))')
    const block = slice(CONTROL_CSS, '@media ' + mq + ' {', '\n}\n')
    expect(block).toContain('.pg-refresh:not(.pg-said):not(:focus-visible) { position: absolute; width: 1px; height: 1px;')
    expect(block).not.toContain('display: none')
    expect(CONTROL_CSS).toContain('.cx-btn.pg-refresh { width: 36px; justify-content: center; padding: 0; flex: none; }')
  })
  const panes: Array<[string, string]> = [
    ['panes/meetings.js', 'data-mt="refresh" aria-label="Refresh"'], ['panes/messages.js', 'data-msg="refresh" aria-label="Refresh"'],
    ['panes/threads.js', 'data-th="refresh" aria-label="Refresh"'], ['panes/dictation.js', 'data-dict="refresh" aria-label="Refresh"'],
    ['panes/settings.js', 'data-set="refresh" aria-label="Refresh"'], ['panes/memories.js', 'pg-refresh" data-mm="refresh"'],
    ['panes/work.js', 'pg-refresh" data-wk="refresh"'], ['app.js', 'pg-refresh" data-sx="refresh"'],
  ]
  it('every page’s header Refresh is the icon, with no word beside it', () => {
    for (const [file, mark] of panes) {
      const src = read(file)
      expect(src, file).toContain(mark)
      expect(src, file).not.toMatch(/i-refresh"\/><\/svg>Refresh</)
      expect(src, file).not.toMatch(/icon\('refresh'\) \+ 'Refresh</)
    }
    expect(read('panes/speakers.js')).toContain("'<div class=\"cx-actions\"><button type=\"button\" class=\"cx-btn pg-refresh ' + (prominent ? 'primary pg-said' : 'quiet') + '\"")
  })
  it('Today: the orange word is gone; the icon ends the header and the live note stays', () => {
    const today = slice(INDEX, '<section id="pane-today"', '<div id="today-pet"')
    expect(today).not.toContain('link-btn today-refresh')
    expect(today).toContain('<div class="cx-actions"><button type="button" id="today-refresh" class="cx-btn quiet pg-refresh today-refresh" data-today-refresh aria-label="Refresh" title="Refresh">')
    expect(today).toContain('<div class="today-live"><span id="today-live-note"')
  })
  it('Sessions: not in the menu; the list head ends in it from 600 px; its header carries it under 600 px', () => {
    const menu = slice(INDEX, 'id="sessions-view-menu"', '</div>')
    expect(menu).not.toContain('refresh')
    expect(INDEX).toContain('<button type="button" class="cx-btn quiet pg-refresh sx-list-refresh" data-sx="refresh" aria-label="Refresh" title="Refresh">')
    expect(read('panes/sessions.css')).toContain('  .sx-lhead .sx-lh-top { display: none; }')   // under 600 px
  })
  it('Usage: one, not two; the card keeps its reading time; no rail or bar copy of a Refresh anywhere', () => {
    const ruler = read('panes/plan-ruler.js')
    expect(ruler).not.toContain('up-refresh')
    expect(ruler).toContain("'<span class=\"up-fresh\">' + fresh + '</span></div>'")
    const table = slice(APP, '  var RAIL_TABLE = {', '  function railPaneKey(')
    expect(table).not.toContain("icon: 'refresh'")
  })
  it('Speakers: new recordings still say so in words, on every screen', () => {
    const sp = read('panes/speakers.js')
    expect(sp).toContain("b.classList.toggle('pg-said', !!S.refreshNeeded);")
    expect(sp).toContain("b.innerHTML = icon('refresh') + (S.refreshNeeded ? esc(refreshTitle()) : '');")
  })
})

// ── where the icon sits: the title row's trailing end ───────────────────────────────────────────────────────────────
describe('the icon is the last thing at the trailing end of the header’s title row, wherever it is drawn', () => {
  const block = (css: string, query: string) => slice(css, '@media ' + query + ' {', '\n}\n')
  it('under 600 px with a mouse: Work’s icon leaves the second row beside Add task for the title row’s end (Codex, x111 at 450 px)', () => {
    const narrow = block(CONTROL_CSS, '(max-width: 599px) and (hover: hover), (max-width: 599px) and (pointer: fine), (max-width: 599px) and (any-pointer: fine)')
    expect(narrow).toContain('.cx-hero:has(> .cx-actions > .pg-refresh:not(.pg-said)) { grid-template-columns: auto minmax(0, 1fr) auto; }')
    expect(narrow).toContain('.cx-actions:has(> .pg-refresh:not(.pg-said)) { display: contents; }')
    expect(narrow).toContain('.cx-actions > .pg-refresh:not(.pg-said) { grid-row: 1; grid-column: -2 / -1; align-self: center; justify-self: end; }')
    expect(narrow).toContain('.cx-actions:has(> .pg-refresh:not(.pg-said)) > :not(.pg-refresh) { grid-column: 1 / -1; justify-self: start; }')
    // Work's header is exactly that case: its own button first, then the icon, in one actions box.
    expect(read('panes/work.js')).toMatch(/'<div class="cx-actions"><button type="button" class="cx-btn quiet wk-add" data-wk="capture-toggle"[\s\S]*?<\/button>' \+\n\s*'<button type="button" class="cx-btn quiet wk-icon-btn pg-refresh" data-wk="refresh"/)
    // The old rule moved the icon up only when it was alone, so Add task, Copy handoff, Memory settings and Dictionary
    // headers kept it on the second row.
    expect(CONTROL_CSS).not.toContain('.pg-refresh:only-child:not(.pg-said)) { grid-template-columns')
  })
  it('a narrow touch screen with any fine pointer draws the icon and has no pull; a touch-only one pulls (both queries, one device each)', () => {
    // A tiny evaluator for these two queries over a device's features, so the two sides are checked against each other.
    type Dev = { w: number; pointer: string; hover: string; anyFine: boolean }
    const feat = (d: Dev, f: string): boolean => {
      const m = /^\((not )?\(?([a-z-]+): ([a-z0-9]+)\)?\)$/.exec(f.trim())!
      const v = m[2] === 'max-width' ? d.w <= parseInt(m[3]!, 10) : m[2] === 'pointer' ? d.pointer === m[3] : m[2] === 'hover' ? d.hover === m[3] : m[2] === 'any-pointer' ? (m[3] === 'fine' ? d.anyFine : true) : false
      return m[1] ? !v : v
    }
    const matches = (q: string, d: Dev) => q.split(', ').some(one => one.split(' and ').every(f => feat(d, f)))
    const pull = /var PULL_MQ = '([^']+)'/.exec(APP)![1]!
    const drawn = '(max-width: 599px) and (hover: hover), (max-width: 599px) and (pointer: fine), (max-width: 599px) and (any-pointer: fine)'
    const devices: Array<[string, Dev, boolean]> = [
      ['touch-only phone 390', { w: 390, pointer: 'coarse', hover: 'none', anyFine: false }, true],
      ['folded Duo 450', { w: 450, pointer: 'coarse', hover: 'none', anyFine: false }, true],
      ['Android phone with a mouse', { w: 390, pointer: 'coarse', hover: 'none', anyFine: true }, false],
      ['iPad Slide Over with a trackpad', { w: 375, pointer: 'coarse', hover: 'none', anyFine: true }, false],
      ['narrow desk window', { w: 450, pointer: 'fine', hover: 'hover', anyFine: true }, false],
    ]
    for (const [name, d, pulls] of devices) {
      expect(matches(pull, d), name + ' pulls').toBe(pulls)
      expect(matches(drawn, d), name + ' draws the icon').toBe(!pulls)
    }
    expect(CONTROL_CSS).toContain('@media ' + pull + ' {')
    expect(CONTROL_CSS).toContain('@media ' + drawn + ' {')
  })
  it('the narrow placement is for exactly the screens that draw the icon (not the pull’s), and the folded Duo keeps New task beside the title', () => {
    const pull = /var PULL_MQ = '([^']+)'/.exec(APP)![1]
    expect(pull).toBe('(max-width: 599px) and (pointer: coarse) and (hover: none) and (not (any-pointer: fine))')
    expect(block(CONTROL_CSS, pull)).not.toContain('grid-column')
    expect(read('panes/work.css')).toContain('html.short-screen #pane-work .cx-hero > .cx-actions { grid-column: auto; align-self: start; }')
  })
  it('Messages’ list column from 860 px (its actions go under the title there) keeps the icon at the title row’s end too', () => {
    const chat = read('panes/cos-chat.css')
    expect(chat).toContain('.msg-left .cx-hero .cx-actions:has(> .pg-refresh) { display: contents; }')
    expect(chat).toContain('.msg-left .cx-hero .cx-actions > .pg-refresh { grid-row: 1; grid-column: -2 / -1; align-self: center; justify-self: end; }')
    expect(chat).toContain('.msg-left .cx-hero:has(> .cx-actions > .pg-refresh) { grid-template-columns: minmax(0, 1fr) max-content; }')
  })
  it('Speakers’ worded Refresh keeps its own row, at its trailing end; the Sessions list head ends in the icon on every line', () => {
    expect(block(CONTROL_CSS, '(max-width: 599px)')).toContain('.cx-actions:has(> .pg-refresh.pg-said) { justify-content: flex-end; }')
    const sx = read('panes/sessions.css')
    expect(sx).toContain('.sx-lh-top { position: relative; display: flex; align-items: center; justify-content: flex-end; gap: 8px; min-width: 0; }')
    expect(sx).toContain('.sx-lh-top > .sx-view-picker { margin-right: auto; }')
    expect(sx).not.toContain('.sx-lh-top .sx-start-session { margin-left: auto; }')
    const head = slice(INDEX, '<div class="sx-lh-top">', '<div class="sx-tools">')
    expect(head.lastIndexOf('<button')).toBe(head.indexOf('<button type="button" class="cx-btn quiet pg-refresh sx-list-refresh"'))
  })
})

// ── Settings: a row for the web app ─────────────────────────────────────────────────────────────────────────────────
describe('Settings: the web app’s own row (slide 19)', () => {
  const SETTINGS = read('panes/settings.js')
  const BLOCK = slice(SETTINGS, '  // ── Anand slide 19: this web app ─', "  W.registerPane('settings', {")
  const THEME_TRY = slice(read('theme.js'), '  function tryAgain() {', '\n  }\n') + '\n  }\n'
  // A page as the Mac serves it: every /control/ reference carries ?v=<hash> (lib/web-control-static.ts).
  const LISTS: Record<string, string> = {
    'amber-style': '"/control/amber.css?v=a1"',
    'boot-styles': '["/control/app.css?v=b1", "/control/control.css?v=b2"]',
    'boot-scripts': '["/control/app.js?v=c1", "/control/shell.js?v=c2"]',
    'lazy-panes': '{ "work": "/control/panes/work.js?v=d1", "settings": "/control/panes/settings.js?v=d2" }',
    'memories-graph-assets': '{ "d3": "/control/memories/d3.min.js?v=e1" }',
  }
  const TAGS = '<script src="/control/theme.js?v=f1"></script><link rel="manifest" href="/control/manifest.json?v=f2">' +
    '<noscript><link rel="stylesheet" href="/control/app.css?v=b1"></noscript>'
  const html = (lists: Record<string, string | null> = LISTS, tags = TAGS) => '<html><head>' + tags + '</head><body>' +
    Object.keys(lists).filter(id => lists[id] != null).map(id => '<script type="application/json" id="' + id + '">' + lists[id] + '</script>').join('') + '</body></html>'
  /** A document from that HTML (the test's own small parser: JSON lists, script and link tags, noscript). */
  function doc(src: string) {
    const ids: Record<string, { textContent: string }> = {}
    for (const m of src.matchAll(/<script type="application\/json" id="([^"]+)">([\s\S]*?)<\/script>/g)) ids[m[1]] = { textContent: m[2] }
    const noscript = [...src.matchAll(/<noscript>([\s\S]*?)<\/noscript>/g)].map(m => m[1]).join('')
    const els: any[] = []
    for (const m of src.matchAll(/<(script) src="([^"]+)"|<(link)[^>]*href="([^"]+)"/g)) {
      const tag = (m[1] || m[3]).toUpperCase(), url = m[2] || m[4], inNo = noscript.includes(url) && tag === 'LINK' && noscript.includes('href="' + url + '"')
      els.push({ tagName: tag, getAttribute: () => url, closest: (s: string) => (s === 'noscript' && inNo ? {} : null) })
    }
    const meta = /<meta name="cos-document-revision" content="([^"]*)">/.exec(src)
    return { getElementById: (id: string) => ids[id] ?? null, querySelectorAll: () => els,
      querySelector: (sel: string) => (sel === 'meta[name="cos-document-revision"]' && meta ? { getAttribute: (k: string) => (k === 'content' ? meta[1] : null) } : null) }
  }
  const kit = (theirs: string | Error | { ok: false }, mine = html(), health: any = { server_version: '7.0.123' }) => {
    let renders = 0
    const replaced: string[] = []
    const esc = (s: unknown) => String(s)
    const group = (t: string, _b: string, rows: string) => '<g>' + t + '|' + rows + '</g>'
    const row = (n: string, d: string, c: string) => '<r>' + n + '|' + d + '|' + c + '</r>'
    const calls: string[] = []
    const fetcher = (url: string, opts: any) => {
      calls.push(url + ' ' + JSON.stringify(opts))
      if (theirs instanceof Error) return Promise.reject(theirs)
      if (typeof theirs !== 'string') return Promise.resolve(theirs)
      return Promise.resolve({ ok: true, text: () => Promise.resolve(theirs) })
    }
    class FakeParser { parseFromString(src: string) { return doc(src) } }
    const loc = { href: 'https://mac.tail.ts.net:3143/control/#/settings', hash: '#/settings', replace: (u: string) => { replaced.push(u) }, reload() {} }
    // theme.js's own tryAgain, run as it is written, against this address.
    const tryAgain = new Function('location', 'URL', THEME_TRY + '\nreturn tryAgain;')(loc, URL)
    // The row's own box on screen: the check redraws it, never the pane (webAppPaint).
    const box = { innerHTML: '', writes: 0, contains: () => false, querySelector: () => null }
    const said = { textContent: '', said: [] as string[] }
    const saidProxy = new Proxy(said, { set: (o: any, k, v) => { if (k === 'textContent' && v) o.said.push(v); o[k] = v; return true } })
    const paneEl = { querySelector: (sel: string) => (sel === '#set-webapp' ? new Proxy(box, { set: (o: any, k, v) => { if (k === 'innerHTML') o.writes++; o[k] = v; return true } }) : sel === '#set-webapp-said' ? saidProxy : null) }
    const signals: any[] = []
    const f2 = (url: string, opts: any) => { signals.push(opts && opts.signal); return fetcher(url, { cache: opts.cache, credentials: opts.credentials }) }
    const crumbs: Array<[string, Record<string, unknown>]> = []
    const api = new Function('document', 'window', 'fetch', 'DOMParser', 'S', 'render', 'group', 'row', 'esc', 'location', 'pane', 'W', BLOCK + '\nreturn { check: webAppCheck, group: webAppRows, wrap: webAppGroup, reload: webAppReload, files: webAppFiles, W: WEBAPP };')(
      { ...doc(mine), activeElement: null }, { CosLoad: { tryAgain } }, f2, FakeParser, { data: { health } }, () => { renders++ }, group, row, esc, loc, paneEl,
      { apiReadTimeoutMs: 20000, layoutCrumb: (w: string, d: Record<string, unknown>) => { crumbs.push([w, d]); return true } })
    return { api, calls, loc, replaced, box, signals, crumbs, said, renders: () => renders }
  }
  const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve() }
  it('the same files from the Mac: up to date, with the server’s real version; it asks for a fresh copy of the page', async () => {
    const k = kit(html())
    k.api.check(); expect(k.api.group()).toContain('Checking for an update.'); expect(k.box.innerHTML).toContain('Checking for an update.'); await flush()
    expect(k.calls).toEqual(['/control/ {"cache":"no-store","credentials":"same-origin"}'])
    // The row redraws itself at the start and at the answer; the pane is never re-rendered (a field being typed keeps).
    expect([k.box.writes, k.renders()]).toEqual([2, 0])
    expect(k.box.innerHTML).toContain('Up to date.')
    expect(k.api.wrap()).toBe('<div id="set-webapp">' + k.api.group() + '</div><p id="set-webapp-said" class="sr-only" role="status" aria-live="polite"></p>')
    expect(k.api.W.state).toBe('current')
    expect(k.api.group()).toBe('<g>This web app|<r>COS Control web app|Version 7.0.123. Up to date.|<button type="button" class="cx-btn quiet" data-set="webapp-check">Check for update</button></r></g>')
  })
  it('a release that changes only a lazily loaded pane (work.js) is an update; so is a boot file, a graph file or theme.js', async () => {
    const lazy = kit(html({ ...LISTS, 'lazy-panes': LISTS['lazy-panes'].replace('work.js?v=d1', 'work.js?v=d9') }))
    lazy.api.check(); await flush()
    expect(lazy.api.W.state).toBe('ready')
    expect(lazy.api.group()).toBe('<g>This web app|<r>Update ready|A new version of COS Control is ready. Reload to start using it.|<button type="button" class="cx-btn primary" data-set="webapp-reload">Reload</button></r></g>')
    for (const changed of [html({ ...LISTS, 'boot-scripts': LISTS['boot-scripts'].replace('c1', 'c9') }), html({ ...LISTS, 'memories-graph-assets': '{ "d3": "/control/memories/d3.min.js?v=e9" }' }),
      html(LISTS, TAGS.replace('theme.js?v=f1', 'theme.js?v=f9'))]) {
      const k = kit(changed); k.api.check(); await flush(); expect(k.api.W.state).toBe('ready')
    }
  })
  it('missing or malformed lists, on either page, or a listed file with no hash: unavailable, never up to date', async () => {
    const cases = [
      kit(html({ ...LISTS, 'lazy-panes': null })),                        // the Mac's page has no lazy-panes
      kit(html({ ...LISTS, 'boot-styles': '["/control/app.css?v=b1",' })), // not JSON
      kit(html({ ...LISTS, 'lazy-panes': '{ "work": "/control/panes/work.js" }' })), // a file with no hash
      kit(html({ ...LISTS, 'memories-graph-assets': '{}' })),             // an empty list
      kit('<p>COS is checking its files</p>'),                            // the Mac's integrity page
      kit(html(), html({ ...LISTS, 'boot-scripts': null })),              // this page's own lists missing
    ]
    for (const k of cases) { k.api.check(); await flush(); expect(k.api.W.state).toBe('unavailable'); expect(k.api.group()).toContain('Version 7.0.123. The update check is unavailable here.'); expect(k.api.group()).not.toContain('Up to date') }
  })
  it('a page’s noscript copies and unversioned tags do not count; the same files in another order are the same', () => {
    const k = kit(html())
    const files = k.api.files(doc(html())).split('\n')
    expect(files).toContain('/control/panes/work.js?v=d1')
    expect(files).toContain('/control/theme.js?v=f1')
    expect(files).toEqual([...files].sort())
    expect(k.api.files(doc(html(LISTS, TAGS + '<link rel="icon" href="/control/plain.svg">')))).toBe(files.join('\n'))
    expect(k.api.files(doc(html(LISTS, TAGS + '<noscript><link rel="stylesheet" href="/control/only-here.css?v=ab12"></noscript>')))).toBe(files.join('\n'))
  })
  it('a page that never answers (a Mac asleep, a stalled link) gives up at the app’s read timeout: failed, button enabled, read aborted', async () => {
    vi.useFakeTimers()
    try {
      const hang = new Promise<never>(() => {})   // a fetch that never settles
      const stuck = kit(html()); (stuck as any).api = new Function('document', 'window', 'fetch', 'DOMParser', 'S', 'render', 'group', 'row', 'esc', 'location', 'pane', 'W', BLOCK + '\nreturn { check: webAppCheck, group: webAppRows, W: WEBAPP };')(
        { ...doc(html()), activeElement: null }, {}, (_u: string, o: any) => { stuck.signals.push(o.signal); return hang }, class { parseFromString(s: string) { return doc(s) } }, { data: { health: { server_version: '7.0.123' } } }, () => {}, (t: string, _b: string, r: string) => t + '|' + r,
        (n: string, d: string, c: string) => n + '|' + d + '|' + c, (s: unknown) => String(s), {}, { querySelector: () => null },
        { apiReadTimeoutMs: 20000, layoutCrumb: (w: string, d: Record<string, unknown>) => { stuck.crumbs.push([w, d]); return true } })
      stuck.api.check()
      expect(stuck.api.W.state).toBe('checking')
      expect(stuck.api.group()).toContain('disabled')
      await vi.advanceTimersByTimeAsync(19999)
      expect(stuck.api.W.state).toBe('checking')
      await vi.advanceTimersByTimeAsync(1)
      expect(stuck.api.W.state).toBe('failed')
      expect(stuck.api.group()).toContain('Could not check for an update.')
      expect(stuck.api.group()).not.toContain('disabled')
      expect(stuck.signals[0] && stuck.signals[0].aborted).toBe(true)
      expect(stuck.crumbs).toEqual([['webapp-check', { result: 'timeout', ms: 20000 }]])   // third review: the timeout is its own kind
    } finally { vi.useRealTimers() }
    // The number is api()'s own (app.js API_READ_TIMEOUT_MS), handed to the panes, not a second copy.
    expect(APP).toContain('  window.COSWeb.apiReadTimeoutMs = API_READ_TIMEOUT_MS;')
    expect(BLOCK).not.toMatch(/\b20000\b/)
  })
  // Codex b0cc03dc: the server stamps the page's own revision, so a markup-only release is seen too.
  const stamped = (rev: string, lists = LISTS) => html(lists, '<meta name="cos-document-revision" content="' + rev + '">' + TAGS)
  it('the page’s own revision differs while every file hash is equal: Update ready (a markup-only release)', async () => {
    const k = kit(stamped('0123456789abcdef'), stamped('fedcba9876543210')); k.api.check(); await flush()
    expect(k.api.W.state).toBe('ready')
    const same = kit(stamped('0123456789abcdef'), stamped('0123456789abcdef')); same.api.check(); await flush()
    expect(same.api.W.state).toBe('current')
    // The same revision, a changed file: the file comparison still sees it.
    const file = kit(stamped('0123456789abcdef', { ...LISTS, 'lazy-panes': LISTS['lazy-panes'].replace('work.js?v=d1', 'work.js?v=d9') }), stamped('0123456789abcdef')); file.api.check(); await flush()
    expect(file.api.W.state).toBe('ready')
  })
  it('one side with no revision (an older server, a raw fixture) falls back to the file comparison, never unavailable for that alone', async () => {
    for (const [theirs, mine] of [[stamped('0123456789abcdef'), html()], [html(), stamped('0123456789abcdef')]]) {
      const k = kit(theirs, mine); k.api.check(); await flush()
      expect(k.api.W.state).toBe('current')
    }
    const changed = kit(html({ ...LISTS, 'boot-scripts': LISTS['boot-scripts'].replace('c1', 'c9') }), stamped('0123456789abcdef')); changed.api.check(); await flush()
    expect(changed.api.W.state).toBe('ready')
  })
  it('the unreplaced placeholder, an empty value or anything but 16 lowercase hex digits counts as no revision', async () => {
    for (const bad of ['__COS_DOCUMENT_REVISION__', '', '0123456789ABCDEF', '0123456789abcde', '0123456789abcdef0']) {
      const k = kit(stamped(bad), stamped('fedcba9876543210')); k.api.check(); await flush()
      expect(k.api.W.state, JSON.stringify(bad)).toBe('current')
    }
    expect(read('index.html')).toContain('<meta name="cos-document-revision" content="__COS_DOCUMENT_REVISION__">')
  })
  it('breadcrumbs: failed and unavailable leave one row each a page load (a fixed label and how long it took); up to date and ready none', async () => {
    const bad = kit(new TypeError('Failed to fetch'))
    bad.api.check(); await flush(); bad.api.check(); await flush()
    expect(bad.crumbs.map(c => c[0] + ':' + c[1].result)).toEqual(['webapp-check:failed'])
    expect(typeof bad.crumbs[0]![1].ms).toBe('number')
    const odd = kit(html({ ...LISTS, 'lazy-panes': null })); odd.api.check(); await flush()
    expect(odd.crumbs.map(c => c[1].result)).toEqual(['unavailable'])
    const fine = kit(html()); fine.api.check(); await flush()
    const ready = kit(html({ ...LISTS, 'boot-scripts': LISTS['boot-scripts'].replace('c1', 'c9') })); ready.api.check(); await flush()
    expect([fine.crumbs, ready.crumbs]).toEqual([[], []])
  })
  it('the result is said in a polite live region beside the row when the check ends; Checking is not said; focus stays', async () => {
    const k = kit(html())
    expect(k.api.wrap()).toContain('</div><p id="set-webapp-said" class="sr-only" role="status" aria-live="polite"></p>')
    k.api.check(true)   // the person pressed Check for update
    expect(k.said.said).toEqual([])
    await flush()
    expect(k.said.said).toEqual(['Up to date.'])
    for (const [theirs, words] of [[html({ ...LISTS, 'boot-scripts': LISTS['boot-scripts'].replace('c1', 'c9') }), 'Update ready. Reload to start using the new version.'],
      [html({ ...LISTS, 'lazy-panes': null }), 'The update check is unavailable here.'], [new TypeError('x'), 'Could not check for an update.']] as const) {
      const r = kit(theirs as any); r.api.check(true); await flush()
      expect(r.said.said).toEqual([words])
    }
    // Round two: the automatic check on open says only an update or a failure, never "Up to date" on every visit.
    for (const [theirs, words] of [[html(), []], [html({ ...LISTS, 'lazy-panes': null }), []],
      [html({ ...LISTS, 'boot-scripts': LISTS['boot-scripts'].replace('c1', 'c9') }), ['Update ready. Reload to start using the new version.']], [new TypeError('x'), ['Could not check for an update.']]] as const) {
      const r = kit(theirs as any); r.api.check(); await flush()
      expect(r.said.said).toEqual(words)
    }
    expect(SETTINGS).toContain("if (act === 'webapp-check') return webAppCheck(true);")
    expect(BLOCK).not.toMatch(/set-webapp-said[^\n]*focus\(/)
  })
  it('a failed read says it could not check; a 503 too', async () => {
    const bad = kit(new TypeError('Failed to fetch')); bad.api.check(); await flush()
    expect(bad.api.group()).toContain('Version 7.0.123. Could not check for an update.')
    const http = kit({ ok: false }); http.api.check(); await flush()
    expect(http.api.W.state).toBe('failed')
  })
  it('Reload loads a fresh address (theme.js’s) and keeps the person on #/settings; no pane replaces the address itself', () => {
    const k = kit(html())
    k.api.reload()
    expect(k.replaced).toHaveLength(1)
    expect(k.replaced[0]).toMatch(/^\/control\/\?r=\d+#\/settings$/)
    expect(BLOCK).not.toMatch(/location\.replace\(/)
  })
  it('reads exactly the page’s own file lists: every JSON list in index.html that names a /control/ file, and no other (third review)', () => {
    const inPage = [...INDEX.matchAll(/<script type="application\/json" id="([^"]+)">([\s\S]*?)<\/script>/g)].filter(m => m[2]!.includes('/control/')).map(m => m[1]).sort()
    const read = JSON.parse(/var WEBAPP_LISTS = (\[[^\]]*\]);/.exec(SETTINGS)![1]!.replace(/'/g, '"')).sort()
    expect(read).toEqual(inPage)
    expect(inPage.length).toBeGreaterThanOrEqual(5)
  })
  it('sits between Experiments and Sign-in, checks once when Settings opens (a minute apart at most), and is wired', () => {
    const browser = slice(SETTINGS, '  function browserGroup() {', '\n  }\n')
    expect(browser.indexOf("group('Experiments'")).toBeLessThan(browser.indexOf('webAppGroup()'))
    expect(browser.indexOf('webAppGroup()')).toBeLessThan(browser.indexOf("group('Sign-in'"))
    expect(SETTINGS).toContain("if (WEBAPP.state !== 'ready' && Date.now() - WEBAPP.at > 60000) webAppCheck();")
    expect(SETTINGS).toContain("if (act === 'webapp-check') return webAppCheck(true);")
    expect(SETTINGS).toContain("if (act === 'webapp-reload') return webAppReload();")
  })
})
