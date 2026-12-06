/**
 * 7.0.115 (Miles's 360 review, AUDIT_360.md; his colour call 16:42): every composer is one pill row (panes/composer.css),
 * no Hide keyboard anywhere, the open pane's actions in the folded rail and the open Duo's bar from one table
 * (app.js RAIL_TABLE), the running counts on the look's own text while the working light stays green, and Codex's
 * 7.0.114 leftovers. The rail table runs for real against a small fake DOM; the rest are source pins. WebKit renders and
 * the measured rows (44 px controls, one round button, no worded row) are build-7115/render_7115.cjs.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const APP = read('app.js'), HTML = read('index.html'), CHAT = read('panes/cos-chat.js'), CMP = read('panes/composer.css')
const APP_CSS = read('app.css'), SX_CSS = read('panes/sessions.css'), TA_CSS = read('panes/today-actions.css'), CHAT_CSS = read('panes/cos-chat.css')
const RM = read('panes/reader-media.js')

describe('one pill row for every composer (panes/composer.css)', () => {
  it('the shared stylesheet loads last of the panes\', in both lists', () => {
    expect(HTML).toContain('"/control/panes/today-actions.css", "/control/panes/composer.css"]</script>')
    expect(HTML).toContain('<link rel="stylesheet" href="/control/panes/today-actions.css">\n    <link rel="stylesheet" href="/control/panes/composer.css">')
    expect(CMP).toContain(':is(form, div).cmp-shell {\n  display: flex; flex-wrap: wrap; align-items: flex-end;')
    expect(CMP).toContain('border-radius: 26px')
    expect(CMP).toContain(':is(form, div).cmp-shell .cmp-go {\n  order: 4; flex: none; position: relative; width: 44px; height: 44px;')
    expect(CMP).toContain(':is(form, div).cmp-shell[hidden] { display: none; }')
    expect(CMP, 'the one primary is round').toContain('border: 0; border-radius: 50%; background: var(--accent); box-shadow: none;')
  })
  it('each composer in the audit opts in, with its one round button', () => {
    const pins: Array<[string, string, string]> = [
      ['Messages', CHAT, "'<form class=\"cc-composer cmp-shell\" data-cos-form="],
      ['Messages Ask', CHAT, "'<button type=\"button\" class=\"cx-btn primary cc-ask cmp-go\" data-cos=\"ask\">Ask</button>'"],
      // Anand slide 4: Drop is a word on the line under the box (Ask | Drop), no longer behind the tune icon.
      ['Messages Ask | Drop on the line under the box', CHAT, "class=\"cc-mode-btn\" data-cos=\"send-as\" data-as=\"drop\""],
      // Anand slide 5: Model and Effort on the line under the box, each its own picker, no tune icon.
      ['Messages Model and Effort on the line under the box', CHAT, "'<select class=\"cc-pick-sel\" data-cos-model aria-label=\"Model for Ask\">'"],
      ['Answer', CHAT, "f.className = 'rr-answer cmp-shell';"],
      ['Steer', CHAT, "'<form class=\"cc-steer cmp-shell\""],
      ['COS prep', CHAT, "'<form class=\"mt-composer cc-prep-form cmp-shell\""],
      ['Today prep', APP, "'<form class=\"next-prep cmp-shell\""],
      ['queue editor', APP, "if (box.classList) box.classList.add('cmp-shell');"],
      ['Today Ask', HTML, '<form id="today-ask" class="cc-composer today-ask cmp-shell hidden"'],
      ['Ask sheet', HTML, '<form class="sheet-head cmp-shell" id="ask-form">'],
      ['Ask sheet Cancel as an x', HTML, 'class="link-btn cmp-icon cmp-i-x" id="ask-close" aria-label="Cancel">Cancel</button>'],
      ['Start a session', HTML, '<div class="session-start-msg cmp-shell">'],
      ['Start round', HTML, '<button type="submit" class="cx-btn primary cmp-go" id="session-start-submit" disabled>Start session</button>'],
      ['Start Cancel as an x', HTML, '<button type="button" class="cmp-close" id="session-start-cancel" aria-label="Cancel">Cancel</button>'],
      ['Memories Ask', read('panes/memories.js'), "'<form class=\"mm-inline cmp-shell\" data-mm-form=\"ask\">"],
      ['Work capture', read('panes/work.js'), "'<form class=\"wk-capture cmp-shell\" data-wk-form=\"capture\">'"],
      ['Work chat', read('panes/work.js'), "'<div class=\"wk-cmp-shell cmp-shell\"><textarea id=\"wk-chat-text\""],
      ['Work reply', read('panes/work.js'), "'<div class=\"wk-reply cmp-shell\">"],
      ['Meetings Ask', read('panes/meetings.js'), "<form class=\"mt-composer cmp-shell\" data-mt-ask="],
      ['Meetings follow-up', read('panes/meetings.js'), "'<div class=\"mt-confirm mt-follow cmp-shell\">"],
      ['Dictation add', read('panes/dictation.js'), "'<form class=\"cx-inline-form cmp-shell\" data-dict-form=\"vocab\">"],
      ['Dictation corrections', read('panes/dictation.js'), "'<form class=\"cx-inline-form cmp-shell\" data-dict-form=\"correction\">"],
      ['Settings project folder', read('panes/settings.js'), "'<form class=\"cx-set-row pf-add cmp-shell\" id=\"pf-add\">"],
    ]
    for (const [name, src, pin] of pins) expect(src, name).toContain(pin)
  })
  it('no Hide keyboard is drawn by any composer (iOS\'s own done check, or a tap outside)', () => {
    for (const [name, src] of [['app.js', APP], ['cos-chat.js', CHAT], ['index.html', HTML]] as const) expect(src.match(/class="keyboard-dismiss"/g) || [], name).toHaveLength(0)
    expect(CMP).toContain(':is(form, div).cmp-shell .keyboard-dismiss { display: none !important; }')
  })
})

describe('the open pane\'s actions, one table (folded rail; the open Duo\'s bar)', () => {
  const fn = (name: string) => { const a = APP.indexOf('  function ' + name + '('); let i = APP.indexOf('{', a), d = 0; for (; i < APP.length; i++) { if (APP[i] === '{') d++; else if (APP[i] === '}' && --d === 0) break } return APP.slice(a, i + 1) }
  const TABLE = APP.slice(APP.indexOf('  var RAIL_TABLE = {'), APP.indexOf('  function railPaneKey('))
  // `absent`: controls not drawn. 7.0.126: Coordination's Add a note is drawn only on that tab, so by default it is absent.
  function kit(sx: { view: string } = { view: 'sessions' }, absent: string[] = ['[data-wk="co-note-open"]']) {
    const el = (id: string) => ({ id, attrs: {} as Record<string, string>, innerHTML: '', hidden: true, getAttribute(k: string) { return this.attrs[k] ?? null }, setAttribute(k: string, v: string) { this.attrs[k] = v } })
    const ids: Record<string, any> = { 'rail-pane-acts': el('rail-pane-acts'), 'nav-pane-actions': el('nav-pane-actions') }
    const targets: Record<string, any[]> = {}
    for (const sel of absent) targets[sel] = []
    const clicked: string[] = [], focused: string[] = []
    const document = { querySelectorAll: (sel: string) => (targets[sel] ||= [{ sel, getClientRects: () => [1], click() { clicked.push(sel) }, focus() { focused.push(sel) }, scrollIntoView() {} }]) }
    // eslint-disable-next-line no-new-func
    const api = new Function('$', 'esc', 'SX', 'document', TABLE + fn('focusWhere') + fn('railPaneTarget') + fn('railPaneKey') + fn('railPaneButton') + fn('railPanePaint') + fn('railPaneGo') + '\nreturn { paint: railPanePaint, go: railPaneGo, key: railPaneKey };')(
      (id: string) => ids[id] ?? null, (s: unknown) => String(s), sx, document)
    return { api, ids, clicked, focused, targets }
  }
  const count = (html: string) => (html.match(/<button /g) || []).length
  it('each pane gets its own actions, folded and in the bar; a pane with none shows none', () => {
    const cases: Array<[{ pane: string; args: string[] }, number, number, { view: string } | undefined]> = [
      // Anand slide 11: the folded rail's foot carries no copy of the COS thread's or Work's own buttons; the bar keeps them.
      [{ pane: 'messages', args: ['cos'] }, 0, 1, undefined], [{ pane: 'messages', args: [] }, 0, 0, undefined],
      // Anand slide 18: Work's Refresh and Usage's Refresh plans are the header's own icon now, never a copy here.
      [{ pane: 'work', args: [] }, 0, 2, undefined], [{ pane: 'meetings', args: ['quilt', '2026-11', 'x.md'] }, 1, 1, undefined],
      [{ pane: 'meetings', args: [] }, 0, 0, undefined], [{ pane: 'memories', args: [] }, 1, 1, undefined],
      [{ pane: 'sessions', args: [] }, 0, 0, { view: 'usage' }], [{ pane: 'sessions', args: [] }, 0, 0, { view: 'sessions' }],
      [{ pane: 'speakers', args: [] }, 0, 0, undefined], [{ pane: 'usage', args: [] }, 0, 0, undefined],
    ]
    for (const [r, rail, bar, sx] of cases) {
      const k = kit(sx); k.api.paint(r)
      const tag = r.pane + '/' + r.args.join('/') + (sx ? ' ' + sx.view : '')
      expect([count(k.ids['rail-pane-acts'].innerHTML), k.ids['rail-pane-acts'].hidden], tag + ' rail').toEqual([rail, rail === 0])
      expect([count(k.ids['nav-pane-actions'].innerHTML), k.ids['nav-pane-actions'].hidden], tag + ' bar').toEqual([bar, bar === 0])
    }
  })
  it('7.0.126: on Work\'s Coordination tab the bar carries Add a note alone (Add task and Filters are not drawn there)', () => {
    const k = kit(undefined, ['[data-wk="capture-toggle"]', '#wk-filter-btn'])
    k.api.paint({ pane: 'work', args: [] })
    expect([count(k.ids['nav-pane-actions'].innerHTML), count(k.ids['rail-pane-acts'].innerHTML)]).toEqual([1, 0])
    expect(k.ids['nav-pane-actions'].innerHTML).toContain('data-rail-pane="work:2"')
    expect(k.ids['nav-pane-actions'].innerHTML).toContain('aria-label="Add a note"')
    expect(k.api.go('work:2')).toBe(true)
    expect(k.clicked).toEqual(['[data-wk="co-note-open"]'])
  })
  it('repaints the same route when a target disappears and preserves action indices', () => {
    const k = kit(), r = { pane: 'work', args: [] }
    k.api.paint(r)
    k.targets['[data-wk="capture-toggle"]'] = []
    k.api.paint(r)
    expect(k.ids['rail-pane-acts'].innerHTML).not.toContain('work:0')
    expect(k.ids['nav-pane-actions'].innerHTML).toContain('work:1')   // Anand slide 18: Filters, after Add task
    k.api.paint({ pane: 'messages', args: ['cos', 'notification'] })
    expect(k.ids['rail-pane-acts'].innerHTML).not.toContain('data-focus=')
  })
  it('a table action only activates the pane\'s own control: a click, a focus, or the focus mode\'s own handler', () => {
    const k = kit(); k.api.paint({ pane: 'work', args: [] })
    expect(k.ids['nav-pane-actions'].innerHTML).toContain('data-rail-pane="work:0"')   // Anand slide 11: the bar's, not the rail's
    expect(k.api.go('work:0')).toBe(true); expect(k.api.go('work:1')).toBe(true)   // Anand slide 18: Add task, Filters
    expect(k.clicked).toEqual(['[data-wk="capture-toggle"]', '#wk-filter-btn'])
    const m = kit(); m.api.paint({ pane: 'memories', args: [] }); m.api.go('memories:0')
    expect([m.focused, m.clicked]).toEqual([['#mm-ask-q'], []])
    const c = kit(); c.api.paint({ pane: 'messages', args: ['cos'] })
    // Anand slide 11: Jump to latest and Full screen are the COS thread's top bar's (focusSync), Attach its reply box's.
    expect(c.ids['rail-pane-acts'].innerHTML).toBe('')
    expect(c.ids['nav-pane-actions'].innerHTML).toContain('data-rail-pane="messages:0"')
    expect(c.api.go('nope:9')).toBe(false)
    // Wired: the page's click delegate routes it, and railActsSync paints it on every route.
    expect(APP).toContain("if (t.hasAttribute('data-rail-pane')) return railPaneGo(t.getAttribute('data-rail-pane'));")
    expect(APP).toContain("    if (typeof railPanePaint === 'function') railPanePaint(r);")
    expect(HTML).toContain('<span class="rail-pane-acts" id="rail-pane-acts" hidden></span>')
    expect(HTML).toContain('<div id="nav-pane-actions" class="nav-chat-actions" hidden></div>')
  })
})

describe('state colours (Miles 16:42): green for the working light, the look\'s own text for the counts', () => {
  it('the counts are ink, need-you keeps its themed colour only above zero; the Working now count is like any other', () => {
    expect(APP_CSS).toContain('html.short-screen .rail-counts .rc-run b { color: var(--ink); }')
    expect(APP_CSS).toContain('html.short-screen .rail-counts.needs .rc-need b { color: var(--hot); }')
    expect(SX_CSS).not.toContain('.sx-gh.working .n {')
  })
  it('the dot and its breath stay green; the word is a darker green in the light looks only', () => {
    expect(SX_CSS).toContain('.sx-st.run { background: var(--run-green);')
    expect(SX_CSS).toContain('--run-green-text: #2a744c;')
    expect(SX_CSS.match(/--run-green-text: var\(--run-green\);/g)).toHaveLength(2)   // both dark rules
    expect(SX_CSS).toContain('.sx-st-w.run { color: var(--run-green-text); }')
    expect(SX_CSS).toContain('.sx-chip.running { color: var(--run-green-text); }')
  })
})

describe('Codex\'s 7.0.114 leftovers', () => {
  it('the folded camera hide comes after the grid rule that outranked it', () => {
    const grid = SX_CSS.indexOf('.sx-docked #session-form:not(.pa-req) #session-clip .cc-attach { display: grid; place-items: center; }')
    const hide = SX_CSS.indexOf('@media (max-width: 599px) { .sx-docked #session-form:not(.pa-req) #session-clip .cc-camera { display: none; } }')
    expect(grid).toBeGreaterThan(-1); expect(hide).toBeGreaterThan(grid)
    expect(SX_CSS.split('#session-clip .cc-camera { display: none; }').length - 1, 'one hide rule').toBe(1)
  })
  it('Today with the keyboard up shows a whole row of photos; a video keeps room for the arrows and the strip', () => {
    expect(TA_CSS).toContain('.ta-layer.ta-kb .ta-composer .ta-files:has(.cc-image-trigger img) { max-height: 76px; }')
    expect(CHAT_CSS).toContain('#attachment-video-full:not([hidden]) { display: block; width: 100%; max-height: min(68dvh, var(--vv-h, 68vh), max(100px, calc(min(90dvh, var(--vv-h, 90dvh)) - 76px - var(--attachment-image-controls, 0px)))); }')
  })
  it('a reload over a viewer entry steps back BEFORE routing', () => {
    const at = APP.indexOf("    var top = history.state, afterLand = function () { route();")
    expect(at).toBeGreaterThan(-1)
    expect(at, 'before the first route()').toBeLessThan(APP.indexOf('    route();\n    if (typeof liveStart === \'function\') liveStart();'))
    expect(APP).toContain('    function restoreHeld() {')
    expect(APP).toContain('timer = setTimeout(landed, 700)')
    expect(APP).toContain("complete = true; clearTimeout(timer); window.removeEventListener('popstate', landed);")
    expect(APP).toContain("delete base.cosImageDialog; delete base.cosImageViewer;")
  })
  it('the conversation viewer skips its stale entry in the direction of travel too', () => {
    expect(RM).toContain('var forward = !!from && !from.cosImageViewer && baseOf(from) === baseOf(e.state);')
    expect(RM).toContain("delete base.cosImageViewer; history.replaceState(base, ''); seenState();")
    expect(RM).toContain('|| staleEntry(e); }')
  })
})
