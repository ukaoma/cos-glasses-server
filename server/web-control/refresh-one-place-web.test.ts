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
  it('inside the slop it waits; a first downward move is already taken from the browser', () => {
    expect(at(103, 197)).toEqual({ lock: '', dist: 0, ready: false, hold: false })
    expect(at(101, 205)).toEqual({ lock: '', dist: 0, ready: false, hold: true })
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
function page(o: { mq?: boolean; still?: boolean; modal?: string; route?: string; scrolledAt?: number; pageY?: number; disabled?: boolean } = {}) {
  const on: Record<string, Fn[]> = {}, opts: Record<string, any> = {}
  let clicks = 0
  const btn: any = { disabled: !!o.disabled, isConnected: true, getClientRects: () => [1], click: () => { clicks++ } }
  const mk = (cls: string[] = []) => { const s = new Set(cls); return { contains: (c: string) => s.has(c), toggle: (c: string, v?: boolean) => { if (v ?? !s.has(c)) s.add(c); else s.delete(c) }, add: (c: string) => s.add(c), set: s } }
  const pane: any = { classList: mk(), querySelectorAll: (sel: string) => (sel === '.pg-refresh' ? [btn] : []) }
  // A finger on a row inside a list inside the page: the list's scrollTop is o.scrolledAt (0 at its top).
  const root: any = { nodeType: 1, scrollTop: 0, parentElement: null, closest: () => null }
  const list: any = { nodeType: 1, scrollTop: o.scrolledAt || 0, parentElement: root, closest: () => null }
  const row: any = { nodeType: 1, scrollTop: 0, parentElement: list, closest: (sel: string) => (sel.includes('input') && row.isField ? row : null) }
  let ind: any = null
  const doc: any = {
    documentElement: { classList: mk(), scrollTop: 0 }, scrollingElement: { scrollTop: o.pageY || 0 },
    body: { appendChild: (el: any) => { ind = el } },
    addEventListener: (name: string, fn: Fn, opt: any) => { (on[name] ||= []).push(fn); opts[name] = opt },
    removeEventListener: (name: string, fn: Fn) => { on[name] = (on[name] || []).filter(f => f !== fn) },
    createElement: () => ({ classList: mk(), style: {} as Record<string, string>, setAttribute() {}, innerHTML: '' }),
  }
  const win: any = { scrollY: o.pageY || 0, matchMedia: (q: string) => ({ matches: q.includes('reduced-motion') ? !!o.still : o.mq !== false }) }
  const timers: Function[] = []
  const api = new Function('document', 'window', '$', 'parseRoute', 'modalLayer', 'setTimeout', PULL_SRC + '\nreturn { hook: pullHook, PULL: PULL, MQ: PULL_MQ, target: pullTarget, scrolled: pullScrolled };')(
    doc, win, (id: string) => (id === 'pane-' + (o.route || 'work') ? pane : id === 'pull-ind' ? ind : null),
    () => ({ pane: o.route || 'work', args: [] }), () => o.modal || '', (fn: Function) => { timers.push(fn); return timers.length })
  api.hook()
  const fire = (name: string, x: number, y: number, target = row) => {
    const ev: any = { target, touches: [{ clientX: x, clientY: y }], cancelable: true, prevented: false, preventDefault() { this.prevented = true } }
    ;(on[name] || []).forEach(fn => fn(ev))
    return ev
  }
  const pull = (path: Array<[number, number]>, target = row) => {
    fire('touchstart', path[0][0], path[0][1], target)
    const moves = path.slice(1).map(([x, y]) => fire('touchmove', x, y, target))
    ;(on.touchend || []).forEach(fn => fn({ target, touches: [] }))
    return moves
  }
  return { api, on, opts, pull, fire, row, btn, pane, timers, ind: () => ind, clicks: () => clicks }
}
const DOWN: Array<[number, number]> = [[100, 120], [101, 126], [102, 150], [102, 210]]

describe('the pull, wired (sliced from app.js)', () => {
  it('a pull down past the threshold presses the page’s own Refresh, once, and takes the moves from the browser', () => {
    const p = page()
    const moves = p.pull(DOWN)
    expect(p.clicks()).toBe(1)
    expect(moves.every(m => m.prevented)).toBe(true)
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
  it('a list under the finger not at its top, or the page scrolled, is a scroll, never a pull', () => {
    const list = page({ scrolledAt: 40 }); list.pull(DOWN); expect(list.clicks()).toBe(0)
    const pg = page({ pageY: 12 }); pg.pull(DOWN); expect(pg.clicks()).toBe(0)
  })
  it('only on a coarse, narrow, no-hover screen; never over a dialog or sheet, in a field, or in focus mode', () => {
    const desk = page({ mq: false }); desk.pull(DOWN); expect(desk.clicks()).toBe(0)
    const modal = page({ modal: 'ask' }); modal.pull(DOWN); expect(modal.clicks()).toBe(0)
    const field = page(); field.row.isField = true; field.pull(DOWN); expect(field.clicks()).toBe(0)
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
  it('boot hooks it once; the skip list keeps a pull off the rail, fields, dividers, the graph, dialogs and sheets', () => {
    expect(slice(APP, '  function boot() {', '\n  }\n')).toContain("if (typeof pullHook === 'function') pullHook();")
    for (const s of ['input', 'textarea', '.rail', 'dialog', '[aria-modal="true"]', '.sheet-backdrop', '.ta-layer', '.rm-view', '.split-handle', '.sx-handle', '.mm-graph']) expect(PULL_SRC).toContain(s)
  })
})

// ── where the icon is, and where it is not ──────────────────────────────────────────────────────────────────────────
describe('one icon at the header’s end; not drawn where the page is pulled', () => {
  it('the CSS hides it on exactly the screens the pull runs on, keeping it for a screen reader and a keyboard', () => {
    const mq = /var PULL_MQ = '([^']+)'/.exec(APP)![1]
    expect(mq).toBe('(max-width: 599px) and (pointer: coarse) and (hover: none)')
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

// ── Settings: a row for the web app ─────────────────────────────────────────────────────────────────────────────────
describe('Settings: the web app’s own row (slide 19)', () => {
  const SETTINGS = read('panes/settings.js')
  const BLOCK = slice(SETTINGS, '  // ── Anand slide 19: this web app ─', "  W.registerPane('settings', {")
  const kit = (fetcher: (url: string, opts: any) => Promise<any>, health: any = { server_version: '7.0.123' }) => {
    let renders = 0, tried = 0
    const mine: Record<string, string> = { 'boot-scripts': '["/control/app.js?v=aaa"]', 'boot-styles': '["/control/app.css?v=bbb"]', 'amber-style': '"/control/amber.css?v=ccc"' }
    const esc = (s: unknown) => String(s)
    const group = (t: string, _b: string, rows: string) => '<g>' + t + '|' + rows + '</g>'
    const row = (n: string, d: string, c: string) => '<r>' + n + '|' + d + '|' + c + '</r>'
    const calls: string[] = []
    const f = (url: string, opts: any) => { calls.push(url + ' ' + JSON.stringify(opts)); return fetcher(url, opts) }
    const api = new Function('document', 'window', 'fetch', 'S', 'render', 'group', 'row', 'esc', 'location', BLOCK + '\nreturn { check: webAppCheck, group: webAppGroup, reload: webAppReload, of: bootListsOf, W: WEBAPP };')(
      { getElementById: (id: string) => (mine[id] != null ? { textContent: mine[id] } : null) }, { CosLoad: { tryAgain: () => { tried++ } } }, f,
      { data: { health } }, () => { renders++ }, group, row, esc, { reload() {} })
    const html = (lists: Record<string, string>) => '<html>' + Object.keys(lists).map(id => '<script type="application/json" id="' + id + '">' + lists[id] + '</script>').join('\n') + '</html>'
    return { api, mine, html, calls, renders: () => renders, tried: () => tried }
  }
  const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
  it('the same boot lists from the Mac: up to date, with the server’s real version', async () => {
    const k = kit(() => Promise.resolve({ ok: true, text: () => Promise.resolve(k.html(k.mine)) }))
    k.api.check(); expect(k.api.group()).toContain('Checking for an update.'); await flush()
    expect(k.calls).toEqual(['/control/ {"cache":"no-store","credentials":"same-origin"}'])
    expect(k.api.W.state).toBe('current')
    expect(k.api.group()).toBe('<g>This web app|<r>COS Control web app|Version 7.0.123. Up to date.|<button type="button" class="cx-btn quiet" data-set="webapp-check">Check for update</button></r></g>')
  })
  it('different lists: Update ready, and Reload is the one filled button; Reload keeps the route (a fresh address)', async () => {
    const k = kit(() => Promise.resolve({ ok: true, text: () => Promise.resolve(k.html({ ...k.mine, 'boot-scripts': '["/control/app.js?v=zzz"]' })) }))
    k.api.check(); await flush()
    expect(k.api.W.state).toBe('ready')
    expect(k.api.group()).toBe('<g>This web app|<r>Update ready|A new version of COS Control is ready. Reload to start using it.|<button type="button" class="cx-btn primary" data-set="webapp-reload">Reload</button></r></g>')
    k.api.reload(); expect(k.tried()).toBe(1)
  })
  it('a failed read, or a page with no lists (the Mac’s integrity page), says it could not check', async () => {
    const bad = kit(() => Promise.reject(new TypeError('Failed to fetch'))); bad.api.check(); await flush()
    expect(bad.api.group()).toContain('Version 7.0.123. Could not check for an update.')
    const blank = kit(() => Promise.resolve({ ok: true, text: () => Promise.resolve('<p>COS is checking its files</p>') })); blank.api.check(); await flush()
    expect(blank.api.W.state).toBe('failed')
    const http = kit(() => Promise.resolve({ ok: false, status: 503 })); http.api.check(); await flush()
    expect(http.api.W.state).toBe('failed')
  })
  it('sits between Experiments and Sign-in, checks once when Settings opens (a minute apart at most), and is wired', () => {
    const browser = slice(SETTINGS, '  function browserGroup() {', '\n  }\n')
    expect(browser.indexOf("group('Experiments'")).toBeLessThan(browser.indexOf('webAppGroup()'))
    expect(browser.indexOf('webAppGroup()')).toBeLessThan(browser.indexOf("group('Sign-in'"))
    expect(SETTINGS).toContain("if (WEBAPP.state !== 'ready' && Date.now() - WEBAPP.at > 60000) webAppCheck();")
    expect(SETTINGS).toContain("if (act === 'webapp-check') return webAppCheck();")
    expect(SETTINGS).toContain("if (act === 'webapp-reload') return webAppReload();")
  })
})
