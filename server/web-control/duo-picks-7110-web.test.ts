/**
 * 7.0.110: Miles's Duo design picks (operations/personal/wk48_2026/control_web_duo_design_calls_2026-11-29/BUILD_SPEC_7.0.110.md)
 * and the clear fixes of the interaction audit (control_web_duo_sim_review_2026-11-29/INTERACTION_AUDIT.md, group a),
 * plus the shared row-to-reader transition he approved at 10:05. These run app.js's own blocks against fakes and read the
 * stylesheets. They cannot see WebKit itself: how the transition looks, where iOS paints its strip, and how a field sizes
 * itself are for the renders in build-7110/ and the device.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const APP = read('app.js'), HTML = read('index.html'), CSS = read('app.css'), SX_CSS = read('panes/sessions.css')
const CONTROL_CSS = read('control.css'), TA_CSS = read('panes/today-actions.css'), MM = read('panes/memories.js'), MM_CSS = read('panes/memories.css')
const CHAT = read('panes/cos-chat.js')

/** One function (or a var line plus functions) of app.js, from its first line to the matching close brace. */
function fn(name: string): string {
  const head = '  function ' + name + '('
  const a = APP.indexOf(head)
  expect(a, name).toBeGreaterThan(-1)
  let i = APP.indexOf('{', a), depth = 0
  for (; i < APP.length; i++) { const c = APP[i]; if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) break } }
  return APP.slice(a, i + 1)
}
function run<T>(src: string, names: string[], deps: Record<string, unknown>): T {
  // eslint-disable-next-line no-new-func
  return new Function(...Object.keys(deps), src + '\nreturn {' + names.join(',') + '};')(...Object.values(deps)) as T
}

class El {
  hidden = false; attrs: Record<string, string> = {}; cls = new Set<string>(); style: Record<string, string> = {}; textContent = ''; inert = false
  constructor(public id = '') {}
  classList = { add: (c: string) => this.cls.add(c), remove: (c: string) => this.cls.delete(c), contains: (c: string) => this.cls.has(c),
    toggle: (c: string, on?: boolean) => { const v = on ?? !this.cls.has(c); if (v) this.cls.add(c); else this.cls.delete(c); return v } }
  setAttribute(k: string, v: string) { this.attrs[k] = String(v) }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k]! : null }
  removeAttribute(k: string) { delete this.attrs[k] }
  hasAttribute(k: string) { return k in this.attrs }
  kids: Record<string, El | null> = {}
  querySelector(sel: string) { return this.kids[sel] ?? null }
}

// ── B1: the shared transition from a row into its reader ─────────────────────────────────────────────────────────
describe('B1: the tapped Sessions row grows into its reader (approved 10:05, 10:15)', () => {
  const SRC = APP.slice(APP.indexOf("  var SX_VT = { key: '', owner: null };"), APP.indexOf('  function sxOpenTransition(')) + fn('sxOpenTransition')
  function kit(o: { vt?: boolean; reduced?: boolean; hidden?: boolean; hash?: string } = {}) {
    const listeners: Record<string, Array<() => void>> = {}, timers: Array<() => void> = [], gos: unknown[] = [], cleared: number[] = [], vts: Array<{ cb: () => Promise<void>; done: () => void; skipped: number }> = []
    const reader = new El('session-reader')
    const document: any = { hidden: !!o.hidden }
    // Like the browser: skipTransition() resolves finished (the update callback still runs if it has not).
    if (o.vt !== false) document.startViewTransition = (cb: () => Promise<void>) => { let done!: () => void; const finished = new Promise<void>(r => { done = r }); const v = { cb, done, skipped: 0 }; vts.push(v); return { finished, skipTransition: () => { v.skipped++; done() } } }
    const window = { addEventListener: (t: string, f: () => void) => { (listeners[t] ||= []).push(f) }, removeEventListener: (t: string, f: () => void) => { listeners[t] = (listeners[t] || []).filter(x => x !== f) } }
    const location = { hash: o.hash ?? '#/sessions' }
    const api = run<{ sxOpenTransition: (row: El, key: string, args: string[]) => void }>(SRC, ['sxOpenTransition'], {
      document, window, location, setTimeout: (f: () => void) => { timers.push(f); return timers.length }, clearTimeout: (n: number) => { cleared.push(n); if (timers[n - 1]) timers[n - 1] = () => {} },
      go: (...a: unknown[]) => { gos.push(a); location.hash = '#/sessions/' + (a[1] as string[]).join('/') },
      mkReduced: () => !!o.reduced, $: (id: string) => (id === 'session-reader' ? reader : null),
    })
    const hashchange = () => (listeners.hashchange || []).slice().forEach(f => f())
    return { api, gos, vts, reader, timers, hashchange, listeners, location, cleared }
  }
  it('no View Transitions, Reduce Motion or a hidden page: the plain navigation, once, and no names set', () => {
    for (const o of [{ vt: false }, { reduced: true }, { hidden: true }]) {
      const k = kit(o), row = new El('row')
      k.api.sxOpenTransition(row, 'claude|a', ['claude', 'a'])
      expect(k.gos, JSON.stringify(o)).toHaveLength(1)
      expect(k.vts).toHaveLength(0)
      expect(row.style.viewTransitionName ?? '').toBe('')
    }
  })
  it('the row holds the name until the reader is drawn, then the reader holds it; both are cleared when it ends', async () => {
    const k = kit(), row = new El('row')
    k.api.sxOpenTransition(row, 'claude|a', ['claude', 'a'])
    expect(k.vts).toHaveLength(1)
    expect(row.style.viewTransitionName).toBe('sx-open')
    const landed = k.vts[0]!.cb()
    expect(k.gos).toHaveLength(1)
    k.hashchange()   // route() ran first (registered at boot); the reader is drawn
    await landed
    expect([row.style.viewTransitionName, k.reader.style.viewTransitionName]).toEqual(['', 'sx-open'])
    expect(k.listeners.hashchange, 'its own listener is gone').toHaveLength(0)
    k.vts[0]!.done(); await Promise.resolve(); await Promise.resolve()
    expect(k.reader.style.viewTransitionName).toBe('')
    // 7.0.111: once it has ended, the same row opens with its own transition again (the owner was let go).
    k.location.hash = '#/sessions'
    k.api.sxOpenTransition(row, 'claude|a', ['claude', 'a'])
    expect(k.vts, 'the same row, after its transition ended').toHaveLength(2)
  })
  it('a tap during the transition is never lost or doubled: the same row again is the same open; another row starts its own', async () => {
    const k = kit(), row = new El('row'), other = new El('other')
    k.api.sxOpenTransition(row, 'claude|a', ['claude', 'a'])
    k.vts[0]!.cb()
    k.api.sxOpenTransition(row, 'claude|a', ['claude', 'a'])
    expect([k.gos.length, k.vts.length], 'a second tap on the same row').toEqual([1, 1])
    k.api.sxOpenTransition(other, 'claude|b', ['claude', 'b'])
    expect(k.vts, 'another row').toHaveLength(2)
    k.vts[1]!.cb()
    expect(k.gos).toHaveLength(2)
    k.vts[0]!.done(); k.vts[1]!.done(); await Promise.resolve(); await Promise.resolve()
    k.api.sxOpenTransition(row, 'claude|a', ['claude', 'c'])
    expect(k.vts, 'once it ended, the row opens again').toHaveLength(3)
  })
  it('a hashchange that never comes still lets the transition finish (400 ms), and a same-address tap just routes', () => {
    const k = kit(), row = new El('row')
    k.api.sxOpenTransition(row, 'claude|a', ['claude', 'a'])
    let resolved = false
    k.vts[0]!.cb().then(() => { resolved = true })
    k.timers.forEach(f => f())
    return Promise.resolve().then(() => { expect(resolved).toBe(true) }).then(() => {
      const same = kit({ hash: '#/sessions/claude/a' })
      same.api.sxOpenTransition(new El(), 'claude|a', ['claude', 'a'])
      expect([same.gos.length, same.vts.length]).toEqual([1, 0])
    })
  })
  it('7.0.111 (Codex #3): a tap on another row while the first has not drawn yet cancels the first: its navigation never runs, its names, listener and timer go, its transition is skipped', async () => {
    const k = kit(), a = new El('a'), b = new El('b')
    k.api.sxOpenTransition(a, 'claude|a', ['claude', 'a'])
    expect(a.style.viewTransitionName).toBe('sx-open')
    k.api.sxOpenTransition(b, 'claude|b', ['claude', 'b'])
    expect([a.style.viewTransitionName, b.style.viewTransitionName], 'one name at a time').toEqual(['', 'sx-open'])
    expect(k.vts[0]!.skipped, 'the first transition is skipped').toBe(1)
    await k.vts[0]!.cb()                            // the browser still runs the superseded update: it opens nothing
    expect(k.gos, 'only the newer row navigates').toHaveLength(0)
    const landed = k.vts[1]!.cb()
    expect(k.gos).toEqual([['sessions', ['claude', 'b']]])
    k.hashchange(); await landed
    expect([b.style.viewTransitionName, k.reader.style.viewTransitionName]).toEqual(['', 'sx-open'])
    expect(k.listeners.hashchange ?? [], 'no listener left from either').toHaveLength(0)
    k.timers.forEach(f => f())                      // the first's 400 ms timer (cleared) and the second's: nothing reopens
    expect(k.gos).toHaveLength(1)
    // The first one's finish arriving late clears nothing of the second's.
    k.vts[0]!.done(); await Promise.resolve(); await Promise.resolve()
    expect(k.reader.style.viewTransitionName).toBe('sx-open')
    k.vts[1]!.done(); await Promise.resolve(); await Promise.resolve()
    expect(k.reader.style.viewTransitionName).toBe('')
  })
  it('7.0.111 (Codex #3): a superseded transition that already navigated never names the reader of the newer one, and its late timer does nothing', async () => {
    const k = kit(), a = new El('a'), b = new El('b')
    k.api.sxOpenTransition(a, 'claude|a', ['claude', 'a'])
    void k.vts[0]!.cb()                             // navigated to a; its hashchange has not come
    expect(k.listeners.hashchange).toHaveLength(1)
    k.api.sxOpenTransition(b, 'claude|b', ['claude', 'b'])
    expect([k.listeners.hashchange, k.cleared], 'its listener and its 400 ms timer go with it').toEqual([[], [1]])
    k.hashchange()                                  // a's route lands now: a was cancelled, so it names nothing
    expect([a.style.viewTransitionName, b.style.viewTransitionName, k.reader.style.viewTransitionName]).toEqual(['', 'sx-open', ''])
    k.timers.forEach(f => f())
    expect(k.reader.style.viewTransitionName, 'its timer was cleared with it').toBe('')
  })
  it('7.0.111 (Codex #3): a navigation made meanwhile by anything else is never overridden', async () => {
    const k = kit(), a = new El('a')
    k.api.sxOpenTransition(a, 'claude|a', ['claude', 'a'])
    k.location.hash = '#/today'                     // Back, a link: the page went elsewhere before the update ran
    await k.vts[0]!.cb()
    expect([k.gos.length, a.style.viewTransitionName, k.location.hash]).toEqual([0, '', '#/today'])
    // A plain navigation (no transition possible) also ends one in flight.
    const p = kit(), r = new El('r')
    p.api.sxOpenTransition(r, 'claude|a', ['claude', 'a'])
    ;(p as any).api.sxOpenTransition(null as any, 'claude|z', ['claude', 'z'])
    expect([r.style.viewTransitionName, p.vts[0]!.skipped, p.gos]).toEqual(['', 1, [['sessions', ['claude', 'z']]]])
  })
  it('7.0.112 (Codex re-review): a transition superseded after its update started is resolved at once, without naming the reader', async () => {
    const k = kit(), a = new El('a'), b = new El('b')
    k.api.sxOpenTransition(a, 'claude|a', ['claude', 'a'])
    let done = false
    k.vts[0]!.cb().then(() => { done = true })     // navigated to a; its route has not landed
    k.api.sxOpenTransition(b, 'claude|b', ['claude', 'b'])
    await Promise.resolve(); await Promise.resolve()
    expect(done, 'the browser is not left waiting on it').toBe(true)
    expect([a.style.viewTransitionName, b.style.viewTransitionName, k.reader.style.viewTransitionName ?? '']).toEqual(['', 'sx-open', ''])
  })
  it('7.0.112 (Codex re-review): only the intended reader landing names it; another address is not it, and the timer ends the update unnamed', async () => {
    const k = kit(), row = new El('row')
    k.api.sxOpenTransition(row, 'claude|a', ['claude', 'a'])
    let done = false
    k.vts[0]!.cb().then(() => { done = true })
    k.location.hash = '#/today'; k.hashchange()     // some other address showed first
    await Promise.resolve()
    expect([done, k.reader.style.viewTransitionName ?? '', k.listeners.hashchange!.length], 'still waiting for its own').toEqual([false, '', 1])
    k.location.hash = '#/sessions/claude/a'; k.hashchange()
    await Promise.resolve()
    expect([done, k.reader.style.viewTransitionName, row.style.viewTransitionName], 'its reader landed').toEqual([true, 'sx-open', ''])
    const t = kit(), r2 = new El('r2')
    t.api.sxOpenTransition(r2, 'claude|a', ['claude', 'a'])
    let d2 = false
    t.vts[0]!.cb().then(() => { d2 = true })
    t.location.hash = '#/today'; t.hashchange()
    t.timers.forEach(f => f())                        // 400 ms and its reader never showed
    await Promise.resolve()
    expect([d2, t.reader.style.viewTransitionName ?? '', r2.style.viewTransitionName]).toEqual([true, '', ''])
  })
  it('only his tap on a row in the list uses it; the snapshot layer lets taps through; nothing plays under Reduce Motion', () => {
    expect(APP).toContain("if (t.closest && t.closest('#sessions-list') && typeof sxOpenTransition === 'function') return sxOpenTransition(")
    expect(APP.match(/sxOpenTransition\(/g), 'the definition and the one caller').toHaveLength(2)
    expect(APP.match(/startViewTransition\(/g)).toHaveLength(1)
    expect(CSS).toContain('::view-transition { pointer-events: none; }')
    expect(CSS).toContain('@media (prefers-reduced-motion: reduce) { ::view-transition-group(*), ::view-transition-old(*), ::view-transition-new(*) { animation: none !important; } }')
  })
})

// ── 1B: the rail's pane actions and Today's counts; 7B: one Back ──────────────────────────────────────────────────
describe('1B and 7B: the rail carries the open pane’s actions; Back only where it goes somewhere new', () => {
  const SRC = fn('railShow') + fn('railActsSync') + fn('railCountsPaint') + fn('navBackSync')
  function kit(o: { route: { pane: string; args: string[] }; files?: boolean; sessions?: unknown[]; need?: number; listShown?: boolean }) {
    const ids: Record<string, El> = {}
    for (const id of ['rail-start', 'rail-latest', 'rail-attach', 'rail-counts', 'rail-run-n', 'rail-need-n', 'nav-session-actions']) { ids[id] = new El(id); ids[id]!.hidden = true }
    const navAttach = new El('nav-attach'); ids['nav-session-actions']!.kids['[data-rail-act="attach"]'] = navAttach
    const col = new El('col'), split = new El('split'), pane = new El('pane')
    split.kids['.split-list'] = col; pane.kids['.split.reading'] = split; ids['pane-' + o.route.pane] = pane
    ;(col as any).getBoundingClientRect = () => ({ width: o.listShown ? 300 : 0 })
    const de = new El('html')
    let writes = 0
    const watch = (el: El) => { let h = el.hidden; Object.defineProperty(el, 'hidden', { get: () => h, set: v => { writes++; h = v } }) }
    Object.values(ids).forEach(watch); watch(navAttach)
    const api = run<any>(SRC, ['railActsSync', 'railCountsPaint', 'navBackSync'], {
      $: (id: string) => ids[id] ?? null, parseRoute: () => o.route, isTabRoute: (a: string[]) => a.length === 2 && a[0] === 't',
      readerFilesOn: () => !!o.files, SX: { view: 'sessions' }, state: { sessions: o.sessions || [] }, TODAY: { model: { now: new Array(o.need || 0).fill(0) } },
      document: { documentElement: de }, window: { getComputedStyle: () => ({ display: o.listShown ? 'grid' : 'none' }) },
    })
    return { api, ids, navAttach, de, writes: () => writes }
  }
  it('the Sessions list: Start a session; the reader: Jump to latest and Attach (only when this server takes files); Today: its two numbers', () => {
    const list = kit({ route: { pane: 'sessions', args: [] } }); list.api.railActsSync()
    expect(['rail-start', 'rail-latest', 'rail-attach', 'rail-counts'].map(i => list.ids[i]!.hidden)).toEqual([false, true, true, true])
    const reader = kit({ route: { pane: 'sessions', args: ['claude', 'a'] }, files: true }); reader.api.railActsSync()
    expect(['rail-start', 'rail-latest', 'rail-attach', 'rail-counts'].map(i => reader.ids[i]!.hidden)).toEqual([true, false, false, true])
    expect([reader.ids['nav-session-actions']!.hidden, reader.navAttach.hidden], 'the open Duo’s bar').toEqual([false, false])
    const noFiles = kit({ route: { pane: 'sessions', args: ['claude', 'a'] } }); noFiles.api.railActsSync()
    expect([noFiles.ids['rail-attach']!.hidden, noFiles.navAttach.hidden]).toEqual([true, true])
    const tab = kit({ route: { pane: 'sessions', args: ['t', 'x'] } }); tab.api.railActsSync()
    expect(tab.ids['rail-latest']!.hidden, 'a tab route is no reader').toBe(true)
    const today = kit({ route: { pane: 'today', args: [] }, sessions: [{ running_active: true }, { running_active: true }, { running: true }], need: 3 }); today.api.railActsSync()
    expect([today.ids['rail-counts']!.hidden, today.ids['rail-run-n']!.textContent, today.ids['rail-need-n']!.textContent]).toEqual([false, '2', '3'])
    expect(today.ids['rail-counts']!.cls.has('needs')).toBe(true)
    expect(today.ids['rail-counts']!.getAttribute('aria-label')).toBe('2 running, 3 need you')
  })
  it('a second sync with nothing changed writes nothing: a poll never touches the rail', () => {
    const k = kit({ route: { pane: 'sessions', args: ['claude', 'a'] }, files: true })
    k.api.railActsSync(); const n = k.writes()
    k.api.railActsSync(); k.api.railActsSync()
    expect(k.writes()).toBe(n)
  })
  it('7B: no Back on a list; none on a reader whose list shows beside it; Back on a reader that fills the pane', () => {
    const list = kit({ route: { pane: 'work', args: [] } }); list.api.navBackSync()
    expect(list.de.cls.has('nav-back-off')).toBe(true)
    const split = kit({ route: { pane: 'sessions', args: ['claude', 'a'] }, listShown: true }); split.api.navBackSync()
    expect(split.de.cls.has('nav-back-off')).toBe(true)
    const full = kit({ route: { pane: 'sessions', args: ['claude', 'a'] }, listShown: false }); full.api.navBackSync()
    expect(full.de.cls.has('nav-back-off')).toBe(false)
  })
  it('the markup and CSS: actions under a rule at the rail’s foot, folded only; from 600 px the reader’s two sit in its bar; the bar’s Back is not drawn beside the rail', () => {
    expect(HTML).toContain('<div class="rail-acts" id="rail-acts">')
    expect(HTML).toContain('<div id="nav-session-actions" class="nav-chat-actions" hidden>')
    expect(CSS).toContain('.rail-acts { display: none; }')
    expect(CSS).toContain("html.short-screen .rail-acts::before { content: ''; width: 24px; height: 1px; background: var(--rail-border); margin-bottom: 2px; }")
    expect(CSS).toContain('html.short-screen .topbar-back { display: none !important; }')
    expect(CSS).toContain('html.nav-back-off #nav-back { display: none; }')
    expect(APP).toContain("if (t.hasAttribute('data-rail-act')) return railAct(t.getAttribute('data-rail-act'));")
    // The pet on Today is untouched: the counts are in the rail, and renderPet is not called from the counts.
    expect(fn('railCountsPaint')).not.toContain('Pet')
  })
})

// ── 2B and 3A: the Sessions header ────────────────────────────────────────────────────────────────────────────────
describe('2B and 3A: one Sessions, in the bar; the sort inside the search field', () => {
  const SRC = fn('sxBarSwitch') + fn('sectionSwitchSync')
  function kit(route: { pane: string; args: string[] }, o: { wide?: boolean; rail?: boolean; fits?: boolean; view?: string } = {}) {
    const btn = new El('section-btn'), other = new El('sessions-other-sections'), name = new El('section-name')
    const api = run<any>(SRC, ['sxBarSwitch', 'sectionSwitchSync'], {
      $: (id: string) => ({ 'section-btn': btn, 'sessions-other-sections': other, 'section-name': name } as Record<string, El>)[id] ?? null,
      parseRoute: () => route, isTabRoute: (a: string[]) => a.length === 2 && a[0] === 't',
      window: { matchMedia: () => ({ matches: !!o.wide }) }, sideRail: () => o.rail !== false, menuFits: () => !!o.fits,
      SX: { view: o.view || 'sessions' }, SX_VIEWS: { sessions: 'Sessions', usage: 'Usage', cost: 'COS cost' },
    })
    api.sectionSwitchSync()
    return { btn, other, name }
  }
  it('on a phone’s Sessions list the bar title is the switcher: live, a menu, named for the view', () => {
    const k = kit({ pane: 'sessions', args: [] }, { view: 'usage' })
    expect([k.btn.cls.has('is-switch'), k.btn.inert, k.btn.getAttribute('aria-haspopup'), k.btn.getAttribute('aria-controls'), k.name.textContent])
      .toEqual([true, false, 'menu', 'sessions-view-menu', 'Usage'])
    expect(k.other.hidden, 'beside the rail no Other sections').toBe(true)
    expect(kit({ pane: 'sessions', args: [] }, { rail: false, fits: true }).other.hidden, 'a tall phone keeps a way to the sections').toBe(false)
  })
  it('a reader, another pane, or 600 px and wider: the bar title is the pane menu again (inert beside the rail)', () => {
    for (const [route, o] of [[{ pane: 'sessions', args: ['claude', 'a'] }, {}], [{ pane: 'work', args: [] }, {}], [{ pane: 'sessions', args: [] }, { wide: true }]] as const) {
      const k = kit(route as any, o as any)
      expect([k.btn.cls.has('is-switch'), k.btn.inert, k.btn.getAttribute('aria-controls')]).toEqual([false, true, 'section-menu'])
    }
    expect(kit({ pane: 'work', args: [] }, { rail: false }).btn.getAttribute('aria-haspopup')).toBe('dialog')
  })
  it('the bar’s tap opens the Sessions menu there; its outside-tap close spares the bar; CSS puts the sort in the field and the reach note at the foot', () => {
    expect(APP).toContain("if (t.id === 'section-btn') return t.classList.contains('is-switch') ? sxViewMenu() : openMenu();")
    expect(APP).toContain("!e.target.closest('#section-btn.is-switch')) sxViewMenu(false);")
    expect(HTML).toContain('<div class="sx-lfoot" id="sessions-lfoot"><p class="sx-quiet" id="sessions-reach" hidden></p></div>')
    expect(SX_CSS).toContain('@media (max-width: 599px) {\n  #sessions-view-btn { display: none; }')
    expect(SX_CSS).toContain('.sx-search.sx-sort-in #sessions-sort {')
    expect(SX_CSS).toContain('html.short-screen .sx-start-session { display: none; }')
  })
})

// ── 4 and 5A: rows ────────────────────────────────────────────────────────────────────────────────────────────────
describe('4 and 5A: every row says its state at the start of line two; titles take two lines, the time below', () => {
  it('the tone comes from the observed state alone', () => {
    const { sxRowTone } = run<any>(fn('sxRowTone'), ['sxRowTone'], {})
    expect(['running', 'waiting', 'error', 'recent', 'stale', ''].map(sxRowTone)).toEqual(['run', 'need', 'fail', 'idle', 'idle', 'idle'])
  })
  it('no left-edge stripe is drawn; a full row has no time beside its title; a compact row keeps its date at the end', () => {
    const row = fn('sxRow')
    expect(row).not.toContain('sx-r-edge')
    expect(row).toContain("(when && !full ? '<span class=\"sx-r-time\">'")
    expect(row).toContain('<span class="sx-st \' + tone + \'"')
    expect(SX_CSS).toContain('.sx-r-edge { display: none; }')
    expect(SX_CSS).toContain('.sx-r.full .sx-r-title { grid-column: 1 / -1; white-space: normal; display: -webkit-box; -webkit-line-clamp: 2;')
    // Shape and word, never colour alone: a ring for idle, filled for the others; the breath stops under Reduce Motion.
    expect(SX_CSS).toContain('.sx-st.idle { border: 1.5px solid var(--tertiary); }')
    expect(SX_CSS).toContain('@media (prefers-reduced-motion: no-preference) {\n  .sx-st.run { animation: sx-st-breathe 2s ease-in-out infinite; }')
    // 7.0.111 (Codex #6): the phase is never in the row's HTML (a live update compares that HTML); sxStPhase sets it.
    expect(row).not.toMatch(/animation-delay|Date\.now\(\)/)
  })
})

// ── 7.0.111 (Codex 7.0.110 #6): a live update never replaces an unchanged Working row ─────────────────────────────
describe('7.0.111: the Working dot\'s phase lives on the node, so an unchanged row stays the same node', () => {
  const SRC = APP.slice(APP.indexOf('  var SX_ST_CYCLE_MS = 2000;'), APP.indexOf('  // Sessions: a row whose state moved is redrawn where it stands')) + fn('liveSessionRows')
  class Dot { cls: string; style: Record<string, string> = {}; constructor(c: string) { this.cls = c } }
  class Row { attrs: Record<string, string>; __liveHtml = ''; dots: Dot[]; parentNode: any; constructor(key: string, tone: string) { this.attrs = { 'data-session': key }; this.dots = [new Dot('sx-st ' + tone)] }
    getAttribute(k: string) { return this.attrs[k] ?? null } querySelectorAll(sel: string) { return sel === '.sx-st.run' ? this.dots.filter(d => d.cls === 'sx-st run') : [] } }
  function kit(html: (s: any) => string, now: () => number) {
    const list: any = { kids: [] as Row[], querySelectorAll: () => list.kids, replaceChild(n: Row, o: Row) { list.kids[list.kids.indexOf(o)] = n; n.parentNode = list } }
    const created: Row[] = []
    const deps = {
      $: (id: string) => (id === 'sessions-list' ? list : null), sxQueryActive: () => false, paintSessionsHero: () => {}, renderSessionGroups: () => {}, sxRegroupLater: () => {},
      sxAmbiguous: () => ({}), sxVisible: () => [], sxKeepWarm: () => false, splitSessionId: (p: string, id: string) => ({ provider: p, id }),
      sxLiveRow: (s: any) => ({ html: html(s), moved: false }), Date: { now },
      document: { createElement: () => { const t: any = {}; Object.defineProperty(t, 'innerHTML', { set(v: string) { const r = new Row(/data-session="([^"]+)"/.exec(v)![1]!, /sx-st (\w+)/.exec(v)![1]!); created.push(r); t.firstElementChild = r } }); return t } },
    }
    const api = run<{ liveSessionRows: (rows: unknown[], structural: boolean) => void; sxStPhase: (root: unknown) => void }>(SRC, ['liveSessionRows', 'sxStPhase'], deps)
    return { api, list, created }
  }
  it('an update whose row HTML did not change keeps the node (and the press and focus on it); a changed row gets a new node with its phase set once', () => {
    let t = 1_000_250
    const k = kit(s => '<div class="sx-r full" data-session="codex|' + s.session_id + '"><span class="sx-st ' + s.tone + '"></span>' + s.words + '</div>', () => t)
    const s = { provider: 'codex', session_id: 'a', tone: 'run', words: 'Working' }
    k.api.liveSessionRows([s], false)                // first paint of this row through the live path
    const first = k.list.kids[0] ?? null
    expect(first, 'no row was drawn yet, so nothing to replace').toBeNull()
    const row = new Row('codex|a', 'run'); row.__liveHtml = '<div class="sx-r full" data-session="codex|a"><span class="sx-st run"></span>Working</div>'
    k.list.kids.push(row); row.parentNode = k.list
    t += 700                                         // a poll 700 ms later: same state, same words
    k.api.liveSessionRows([s], false)
    expect(k.list.kids[0], 'the same node').toBe(row)
    expect(k.created).toHaveLength(0)
    s.words = 'Working, Read app.js'                 // the words moved: a new node, its dot phased to the clock
    k.api.liveSessionRows([s], false)
    const next = k.list.kids[0] as Row
    expect(next).not.toBe(row)
    expect(next.dots[0]!.style.animationDelay).toBe('-950ms')   // 1_000_950 % 2000
    t += 300; k.api.sxStPhase(next)
    expect(next.dots[0]!.style.animationDelay, 'a phase once set is kept').toBe('-950ms')
  })
  it('renderSessionGroups phases the dots of the list it draws', () => {
    expect(fn('renderSessionGroups')).toContain("list.innerHTML = sxQueryActive() ? sxSearchHtml() : sxListHtml();\n    if (seed) sxDrawSeed(list);\n    if (typeof sxStPhase === 'function') sxStPhase(list);")
  })
})

// ── 6A: round Send ────────────────────────────────────────────────────────────────────────────────────────────────
describe('6A: Send is a round button inside the rounded field', () => {
  // 7.0.113: in every state but a request card (compact-reply-7113-web.test.ts covers the states).
  it('round in every state but a request card; the word stays its name', () => {
    expect(SX_CSS).toContain('.sx-docked #session-form:not(.pa-req) #session-send {')
    expect(SX_CSS).toContain('border-radius: 50%; font-size: 0; line-height: 0; color: transparent;')
    expect(TA_CSS).toContain('#ta-send { position: relative; width: 44px; height: 44px;')
    // Every writer of Send's words is unchanged (Uploading, Queue with files): the label is not replaced by an icon.
    expect(APP).toContain("send.textContent = st === 'waiting' ? 'Uploading' : (busy ? 'Queue' : 'Send') + suffix;")
  })
})

// ── the audit's clear fixes ───────────────────────────────────────────────────────────────────────────────────────
describe('audit A3: no one-tap Stop is drawn anywhere in the reader', () => {
  it('the working line has no Stop; the dock’s two-step answer is the one stop-session', () => {
    expect(APP.match(/data-action="stop-session"/g)).toHaveLength(1)
    expect(APP).toContain('<button type="button" class="cx-btn danger sx-stop-go" data-action="stop-session">Stop</button>')
    expect(APP).not.toContain('sx-act-stop" data-action="stop-session"')
  })
})

describe('audit A4: the Return key says what Return does', () => {
  const SRC = fn('keyboardFirst') + fn('enterHint') + fn('enterHintSync')
  it('send with a keyboard and a fine pointer, enter on touch; a pointer change renames every reply box', () => {
    const boxes = [new El('a'), new El('b')]
    let fine = false
    const api = run<any>(SRC, ['enterHint', 'enterHintSync'], {
      window: { matchMedia: () => ({ matches: fine }) }, document: { querySelectorAll: (sel: string) => (sel === 'textarea[data-enter-send]' ? boxes : []) },
    })
    expect(api.enterHint()).toBe('enter')
    fine = true
    expect(api.enterHint()).toBe('send')
    api.enterHintSync()
    expect(boxes.map(b => b.getAttribute('enterkeyhint'))).toEqual(['send', 'send'])
    expect(APP).toContain("enterkeyhint=\"' + (typeof enterHint === 'function' ? enterHint() : 'enter') + '\" data-enter-send aria-label=\"Continue this session\"")
    expect(APP).toContain("enterMq.addEventListener('change', enterHintSync)")
  })
})

describe('audit A5: the row menu never floats away from its button', () => {
  it('a scroll of what holds the button, a resize or the keyboard closes it; a scroll inside the menu does not', () => {
    const doc: Record<string, Array<(e: any) => void>> = {}, win: Record<string, Array<() => void>> = {}, vv: Record<string, Array<() => void>> = {}
    const btn = { id: 'btn' }, pop = { contains: (n: unknown) => n === inside }, inside = { nodeType: 1 }
    const holder = { nodeType: 1, contains: (n: unknown) => n === btn }, elsewhere = { nodeType: 1, contains: () => false }
    let closed = 0
    const SXF: any = { pop: btn }
    const document: any = { addEventListener: (t: string, f: (e: any) => void) => { (doc[t] ||= []).push(f) }, documentElement: {} }
    const api = run<any>(fn('sxPopWatch'), ['sxPopWatch'], {
      SXF, $: (id: string) => (id === 'sessions-pop' ? pop : null), sxPopClose: () => { closed++; SXF.pop = null }, document,
      window: { addEventListener: (t: string, f: () => void) => { (win[t] ||= []).push(f) }, visualViewport: { addEventListener: (t: string, f: () => void) => { (vv[t] ||= []).push(f) } } },
    })
    api.sxPopWatch(); api.sxPopWatch()
    expect(doc.scroll, 'hooked once, in the capture phase').toHaveLength(1)
    doc.scroll![0]!({ target: inside }); expect(closed, 'a scroll inside the menu').toBe(0)
    doc.scroll![0]!({ target: elsewhere }); expect(closed).toBe(0)
    doc.scroll![0]!({ target: holder }); expect(closed).toBe(1)
    SXF.pop = btn; doc.scroll![0]!({ target: document }); expect(closed).toBe(2)
    SXF.pop = btn; win.resize![0]!(); expect(closed).toBe(3)
    SXF.pop = btn; vv.resize![0]!(); expect(closed).toBe(4)
    win.resize![0]!(); expect(closed, 'nothing open: nothing to close').toBe(4)
    expect(APP).toContain('    sxPopWatch();\n  }')
  })
})

describe('audit A6: a tap on a dialog’s backdrop closes it', () => {
  function kit(ok?: () => boolean) {
    const listeners: Record<string, (e: any) => void> = {}
    let closes = 0
    const dialog: any = { open: true, addEventListener: (t: string, f: (e: any) => void) => { listeners[t] = f }, getBoundingClientRect: () => ({ left: 20, right: 360, top: 100, bottom: 500 }), close: () => { closes++ } }
    const { backdropClose } = run<any>(fn('backdropClose'), ['backdropClose'], {})
    backdropClose(dialog, ok)
    const tap = (x: number, y: number, x2 = x, y2 = y, target = dialog) => { listeners.pointerdown!({ target, clientX: x, clientY: y }); listeners.click!({ target, clientX: x2, clientY: y2 }) }
    return { tap, closes: () => closes, dialog, listeners }
  }
  it('outside the dialog’s box, a tap closes; inside, a swipe, or a press that began inside do not', () => {
    const k = kit()
    k.tap(200, 300); expect(k.closes(), 'inside the box (its padding)').toBe(0)
    k.tap(5, 50, 30, 50); expect(k.closes(), 'a swipe').toBe(0)
    k.tap(5, 50, 5, 59); expect(k.closes(), '9 px is still a tap').toBe(1)
    k.listeners.pointerdown!({ target: k.dialog, clientX: 200, clientY: 300 }); k.listeners.click!({ target: k.dialog, clientX: 5, clientY: 50 })
    expect(k.closes(), 'began inside').toBe(1)
    k.tap(5, 50, 5, 50, {}); expect(k.closes(), 'a tap on the content').toBe(1)
    // Pressed on the content at its edge and let go 4 px past it: the click lands on the dialog, outside, but the press
    // did not begin on the backdrop.
    k.listeners.pointerdown!({ target: {}, clientX: 22, clientY: 102 }); k.listeners.click!({ target: k.dialog, clientX: 18, clientY: 99 })
    expect(k.closes(), 'began on the content').toBe(1)
  })
  it('Start a session holds a typed message: the backdrop closes it only while the prompt is empty', () => {
    let typed = 'a first message'
    const k = kit(() => !typed.trim())
    k.tap(5, 50); expect(k.closes()).toBe(0)
    typed = ''
    k.tap(5, 50); expect(k.closes()).toBe(1)
    expect(APP).toContain("if (typeof backdropClose === 'function') backdropClose(dialog, function () { return !String(prompt && prompt.value || '').trim(); });")
    expect(CHAT).toContain('window.COSWeb.backdropClose(dialog);')
  })
})

describe('audit A1, A2, A8 to A12: exits, touch feedback, text, tokens, fields', () => {
  it('A1: the Dates sheet and the Memories sheet fade out over 150 ms instead of a cut; Ask is left exactly as it was', () => {
    expect(fn('uCloseRange')).toContain("back.classList.add('u-leaving'); back.setAttribute('inert', '');")
    expect(SX_CSS).toContain('.u-range-back.u-leaving { opacity: 0; pointer-events: none; transition: opacity var(--cos-duration-quick, 150ms) ease-out; }')
    expect(MM).toContain("ghost.classList.remove('mm-enter'); ghost.classList.add('mm-leaving'); ghost.setAttribute('inert', '');")
    expect(MM_CSS).toContain('.mm-backdrop.mm-leaving { pointer-events: none; animation: mm-leave var(--cos-duration-quick, 150ms) ease-out forwards; }')
    expect(TA_CSS).toContain('.ta-layer.ta-closing { opacity: 0; pointer-events: none;')
    // Miles 10:15: "Keep ask as is". Its open and close are 7.0.109's.
    expect(fn('closeAsk')).not.toMatch(/leaving|closing|fade/)
  })
  it('A2: every row hover is for a hovering pointer only, and a tap tints on contact', () => {
    const files: Record<string, string> = { 'control.css': '.cx-row:hover', 'panes/sessions.css': '.sx-r:hover', 'panes/memories.css': '.mm-row:hover', 'panes/work.css': '.wk-card-tap:hover', 'panes/meetings.css': '.mt-day:not(:disabled):hover', 'panes/speakers.css': '.sp-vrow:hover' }
    for (const [f, sel] of Object.entries(files)) {
      const lines = read(f).split('\n'), at = lines.map((l, i) => (l.includes(sel + ' {') ? i : -1)).filter(i => i >= 0)
      expect(at.length, f).toBeGreaterThan(0)
      // On the media line itself, or the rule alone inside a block opened on the line before.
      for (const i of at) expect(/^@media \(hover: hover\) and \(pointer: fine\) \{ /.test(lines[i]!) || lines[i - 1] === '@media (hover: hover) and (pointer: fine) {', f).toBe(true)
    }
    expect(CSS).toContain(':is(.nav-row, .cx-row, .sx-r, .mm-row, .wk-card-tap, .sp-vrow):active { background: var(--qopen); transition: none; }')
  })
  it('A8, A9, A10, A11, A12', () => {
    expect(CSS).toContain('.pane-title, .cx-title, .auth-card h1, .ta-title { text-wrap: balance; }')
    expect(CSS).toContain('--cos-duration-quick: 150ms;')
    expect(CSS).toContain('--cos-ease-smooth-out: cubic-bezier(0.22, 1, 0.36, 1);')
    expect(CSS).toContain('@supports (field-sizing: content) { textarea.fs-content { field-sizing: content; } }')
    expect(HTML).toContain('autocapitalize="characters" autocorrect="off" enterkeyhint="go" spellcheck="false"')
    expect(CSS).toContain('html.pg-frame .workspace, html.rd-frame .workspace, html.sx-frame .split-list, html.sx-frame .sx-body { scrollbar-gutter: stable; }')
    expect(CONTROL_CSS).toContain('.cx-msg-top .cx-row-title { flex: 1 1 auto; min-width: 0; margin-top: 0; font-weight: 600; white-space: normal; display: -webkit-box; -webkit-line-clamp: 2;')
  })
  it('A10: with field-sizing a box with words grows in CSS (no height written); an empty one keeps its placeholder height', () => {
    const src = fn('autoGrow')
    const mk = (value: string) => ({ value, id: 'session-input', placeholder: 'Continue this session…', scrollHeight: 66, style: { height: '40px' }, classList: new El().classList, _el: null as unknown })
    const on = run<any>(src, ['autoGrow'], { FIELD_SIZING: true, placeholderHeight: () => 88 })
    const typed: any = mk('hello'); on.autoGrow(typed)
    expect([typed.style.height, typed.classList.contains('fs-content')]).toEqual(['', true])
    const empty: any = mk(''); on.autoGrow(empty)
    expect([empty.style.height, empty.classList.contains('fs-content')]).toEqual(['88px', false])
    const off = run<any>(src, ['autoGrow'], { FIELD_SIZING: false, placeholderHeight: () => 88 })
    const old: any = mk('hello'); off.autoGrow(old)
    expect([old.style.height, old.classList.contains('fs-content')], 'no field-sizing: as before').toEqual(['66px', false])
  })
})
