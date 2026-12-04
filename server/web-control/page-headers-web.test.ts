/**
 * Anand slides 15 and 16 (2026-12-04 priority fixes): one header on all nine pages, at every size: the icon, the place's
 * name, one line under it. Today had no header on a phone, Speakers was titled "Meetings to review", Threads "Review
 * threads", Messages "Recent messages", Memories hid its header on a phone, the Sessions list had none, and from 600 px
 * a bar named the page a second time. Source checks plus the two small functions run against fakes. No browser.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(HERE, p), 'utf8')
const APP = read('app.js'), INDEX = read('index.html'), SHELL = read('shell.js')
const APP_CSS = read('app.css'), CONTROL_CSS = read('control.css')
function slice(src: string, from: string, to: string) {
  const a = src.indexOf(from), b = src.indexOf(to, a + from.length)
  if (a < 0 || b < 0) throw new Error('marker moved: ' + (a < 0 ? from : to))
  return src.slice(a, b)
}
const heroTitle = (src: string) => [...src.matchAll(/<h1 class="cx-title">([^<']*)<\/h1>/g)].map(m => m[1])

describe('Today has the one header (slides 15 and 16)', () => {
  const today = slice(INDEX, '<section id="pane-today"', '<div id="today-pet"')
  it('the icon, Today and one line, in the same header the other pages use; Ask stays under it', () => {
    expect(today).toContain('<header class="cx-hero today-hero" data-tint="today">')
    expect(today).toContain('<span class="cx-glyph"><svg class="icon"><use href="#i-today"/></svg></span>')
    expect(heroTitle(today)).toEqual(['Today'])
    expect(today).toContain('<p class="cx-detail-line today-line"><span id="today-date"></span><span id="today-sum" class="today-sum"></span></p>')
    // The title is no longer the big .pane-title that the phone's own rule hides under 600 px.
    expect(today).not.toContain('class="pane-title"')
    expect(today.indexOf('</header>')).toBeLessThan(today.indexOf('class="ask-bar"'))
    expect(CONTROL_CSS).toContain("[data-tint='today'] { --tint: rgb(110, 110, 122); }")
    expect(APP_CSS).toContain(".today-sum:not(:empty)::before { content: ' \\00B7  '; }")
    // From 600 px the band runs the width and Ask sits under it, not beside it.
    expect(APP_CSS).not.toContain('.pane-head.with-ask { display: flex;')
    expect(APP_CSS).not.toContain('.pane.reading .pane-head.with-ask { display: flex; }')
  })
  it('Today’s band starts where every page’s does, at every width: no 8 px above it (fourth review)', () => {
    expect(APP_CSS).toContain('.pane-head { margin: 0 0 18px; }')
    expect(APP_CSS).not.toMatch(/\.pane-head \{ margin: 8px/)
    expect(APP_CSS).not.toContain('#pane-today .pane-head { margin-top: 0; }')   // the under-600 reset, now the rule itself
  })
  const paint = slice(APP, '  function todayHeadPaint(m) {', '\n  }\n') + '\n  }\n'
  const run = (m: unknown, offline = false) => {
    const sum = { textContent: '' }
    const rail = (mm: { now: unknown[] }) => (mm.now.length ? mm.now.length + ' need you' : 'Nothing needs you')
    new Function('$', 'TODAY', 'todayRailLine', paint + 'todayHeadPaint(arguments[3]);')((id: string) => (id === 'today-sum' ? sum : null), { offline }, rail, m)
    return sum.textContent
  }
  it('the line is the rail’s own summary once Today has read what it lists; the date alone before that or offline', () => {
    expect(run({ settled: false, now: [], later: [], failed: [] })).toBe('')
    expect(run({ settled: true, now: [], later: [], failed: [] })).toBe('Nothing needs you')
    expect(run({ settled: false, now: [1, 2], later: [], failed: [] })).toBe('2 need you')
    expect(run({ settled: true, now: [], later: [], failed: [] }, true)).toBe('')
    expect(run(null)).toBe('')
  })
  it('paintNeeds writes it with the rail line', () => {
    expect(slice(APP, '  function paintNeeds() {', '\n  }\n')).toContain("if (typeof todayHeadPaint === 'function') todayHeadPaint(m);")
  })
})

describe('the other pages name the place (slides 15 and 16)', () => {
  it('Speakers, Threads and Messages are titled by the place; their views keep their own names on the tabs', () => {
    const sp = slice(read('panes/speakers.js'), '  function hero(view) {', '\n  }\n')
    expect(heroTitle(sp)).toEqual(['Speakers'])
    expect(sp).not.toContain('viewOf(view).hero')
    expect(heroTitle(slice(read('panes/threads.js'), '  function hero() {', '\n  }\n'))).toEqual(['Threads'])
    const msg = slice(read('panes/messages.js'), '  function heroHtml() {', '\n  }\n')
    expect(msg).toContain('<h1 class="cx-title">Messages</h1>')
    expect(msg).not.toMatch(/Recent messages|Message archive/)
  })
  it('Memories shows its header on a phone too, so its foot line of Memory settings and Refresh is gone', () => {
    const css = read('panes/memories.css'), js = read('panes/memories.js')
    expect(css).not.toMatch(/\.mm-hero \{ display: none; \}/)
    expect(css).not.toContain('.mm-phone-only')
    expect(js).not.toContain('mm-phone-only')
    expect(slice(js, '  function heroHtml() {', '\n  }\n')).toContain("btn('settings', 'Memory settings')")
  })
  it('the Sessions list has the header under 600 px; from 600 px the list’s own title menu stays its header', () => {
    const paint = slice(APP, '  function paintSessionsHero() {', '\n  }\n')
    expect(paint).toContain("hero.classList.toggle('sx-hero-list', view === 'sessions');")
    expect(paint).not.toContain("hero.classList.toggle('hidden'")
    const css = read('panes/sessions.css')
    expect(css).toContain('@media (min-width: 600px) { #sessions-hero.sx-hero-list { display: none; } }')
    expect(css).toContain('#sessions-hero.sx-hero-list .cx-stats { display: none; }')
    // The frame's one-line header (no icon) never drew, the band was hidden there; it is gone rather than made live.
    expect(css).not.toContain('html.sx-frame .sx-hero .cx-glyph { display: none; }')
  })
  it('Meetings, Work and Dictation already had the header', () => {
    expect(read('panes/meetings.js')).toContain('<h1 class="cx-title">Meetings</h1>')
    expect(read('panes/work.js')).toContain('<h1 class="cx-title">Work</h1>')
    expect(slice(read('panes/dictation.js'), '  function renderMain() {', '\n  }\n')).toContain("hero('Dictation',")
  })
})

describe('from 600 px the bar no longer names the page (slide 15)', () => {
  const paintSrc = slice(SHELL, '  function paintNavbar(r) {', '\n  }\n') + '\n  }\n'
  function navbar(steps: Array<{ hash: string; back: number; label: string }>, detail = '') {
    const cls = () => { const s = new Set<string>(); return { set: s, toggle: (c: string, on?: boolean) => { if (on ?? !s.has(c)) s.add(c); else s.delete(c) }, contains: (c: string) => s.has(c) } }
    const bar = { classList: cls() }, crumbs = { innerHTML: 'old' }, back = { disabled: false }, body = { classList: cls() }
    const els: Record<string, unknown> = { navbar: bar, crumbs, 'nav-back': back, 'section-name': null }
    const W = { crumb: () => detail, trailNow: () => ({ steps, here: detail || 'Meetings' }), titles: { meetings: 'Meetings' } }
    new Function('$', 'W', 'esc', 'document', 'railHidden', paintSrc + 'paintNavbar(arguments[5]);')(
      (id: string) => els[id] ?? null, W, (s: string) => s, { body }, () => false, { pane: 'meetings', args: [] })
    return { bar, crumbs, body }
  }
  it('with no way you came and no detail it names nothing and marks itself name-only', () => {
    const n = navbar([])
    expect(n.crumbs.innerHTML).toBe('')
    expect(n.bar.classList.set.has('nav-name-only')).toBe(true)
    expect(n.body.classList.set.has('nav-name-only')).toBe(true)
  })
  it('the way you came, or a detail, still shows as before', () => {
    const n = navbar([{ hash: '#/today', back: 1, label: 'Today' }])
    expect(n.crumbs.innerHTML).toContain('>Today</a>')
    expect(n.crumbs.innerHTML).toContain('aria-current="page">Meetings</li>')
    expect(n.bar.classList.set.has('nav-name-only')).toBe(false)
    expect(navbar([], 'Dictionary').crumbs.innerHTML).toContain('>Dictionary</li>')
  })
  it('the bar for #/work and #/memories is decided from the route before their scripts draw, and the same after (fourth review)', () => {
    const fn = (name: string) => { const a = APP.indexOf('  function ' + name + '('); let i = APP.indexOf('{', a), d = 0; for (; i < APP.length; i++) { if (APP[i] === '{') d++; else if (APP[i] === '}' && --d === 0) break } return APP.slice(a, i + 1) }
    const TABLE = slice(APP, '  var RAIL_TABLE = {', '  function railPaneKey(')
    const due = (r: { pane: string; args: string[] }, wide = false, chat: unknown = null) => new Function('parseRoute', 'SX', 'openChatFits', 'window', TABLE + fn('railPaneKey') + fn('navActsDue') + '\nreturn navActsDue(arguments[4]);')(() => r, { view: 'sessions' }, () => wide, { COSWeb: { cosChat: chat } }, r)
    const paint = (pane: string, args: string[] = [], drawn = false, wide = false, chat: unknown = null) => {
      const cls = () => { const s = new Set<string>(); return { set: s, toggle: (c: string, on?: boolean) => { if (on ?? !s.has(c)) s.add(c); else s.delete(c) }, contains: (c: string) => s.has(c) } }
      const bar = { classList: cls() }, body = { classList: cls() }
      const els: Record<string, unknown> = { navbar: bar, crumbs: { innerHTML: '' }, 'nav-back': {}, 'section-name': null }
      // "drawn": the pane's script has run and its buttons are in the bar; the decision must not depend on it.
      const W = { crumb: () => '', trailNow: () => ({ steps: [], here: pane }), titles: {}, navActsDue: (r: any) => due(r, wide, chat), drawn }
      new Function('$', 'W', 'esc', 'document', 'railHidden', slice(SHELL, '  function paintNavbar(r) {', '\n  }\n') + '\n  }\npaintNavbar(arguments[5]);')(
        (id: string) => els[id] ?? null, W, (s: string) => s, { body }, () => false, { pane, args })
      return bar.classList.set.has('nav-name-only')
    }
    expect([paint('work', [], false), paint('work', [], true)]).toEqual([false, false])
    // Round two: Ask the graph is drawn only in the Knowledge graph reader, so the bare index has no bar (name-only), before
    // and after its script; the graph reader has it from the first paint; Sources and Set up do not.
    expect([paint('memories', [], false), paint('memories', [], true)]).toEqual([true, true])
    for (const args of [['k'], ['k', 'graph']]) expect(paint('memories', args), args.join('/')).toBe(false)
    for (const args of [['k', 'sources'], ['k', 'setup']]) expect(due({ pane: 'memories', args }), args.join('/')).toBe(false)
    for (const pane of ['meetings', 'threads', 'settings', 'sessions']) expect(paint(pane), pane).toBe(true)
    const chatOn = { known: () => true, on: () => true }, chatOff = { known: () => true, on: () => false }, chatUnknown = { known: () => false, on: () => false }
    expect(due({ pane: 'messages', args: [] }, true, chatOn)).toBe(true)    // a wide touch screen: the list beside its chat
    expect(due({ pane: 'messages', args: [] }, true, chatOff)).toBe(false)  // a chat known to be off: nothing for the bar
    // Round three: before /api/health answers the chat is unknown; the bar is there from first paint (no drop when it answers).
    expect(due({ pane: 'messages', args: [] }, true, chatUnknown)).toBe(true)
    expect(due({ pane: 'messages', args: [] }, true, null)).toBe(false)     // no chat script at all
    expect(paint('messages', [], false, true, chatOff)).toBe(true)
    expect(due({ pane: 'messages', args: [] }, false, chatOn)).toBe(false)
    expect(due({ pane: 'messages', args: ['cos'] })).toBe(true)
    expect(APP).toContain('  window.COSWeb.navActsDue = navActsDue;')
  })
  it('a name-only bar with no Back and no actions is not drawn, and the page keeps its own top padding', () => {
    expect(CONTROL_CSS).toContain('html.nav-back-off .navbar.nav-name-only:not(:has(.nav-chat-actions:not([hidden]))) { display: none; }')
    expect(CONTROL_CSS).not.toContain('  body.has-navbar .workspace { padding-top: 18px; }')
    expect(CONTROL_CSS).toContain('body.has-navbar:not(.nav-name-only) .workspace, html:not(.nav-back-off) body.has-navbar .workspace { padding-top: 18px; --pin-top: calc(44px + var(--safe-top) + 18px); --bar-h: 44px; }')
    // Its :has() selector is its own rule (the second review; has-lists-web.test.ts).
    expect(CONTROL_CSS).toContain('  body.has-navbar:has(.navbar .nav-chat-actions:not([hidden])) .workspace { padding-top: 18px; --pin-top: calc(44px + var(--safe-top) + 18px); --bar-h: 44px; }')
  })
})
