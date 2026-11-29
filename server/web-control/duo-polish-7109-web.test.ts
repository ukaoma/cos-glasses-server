/**
 * 7.0.109: the clear fixes from the Control Web review on the simulated iPhone Duo (2026-11-29,
 * operations/personal/wk48_2026/control_web_duo_sim_review_2026-11-29/FINDINGS.md). These run app.js's own blocks against
 * fakes and read the served asset table. They cannot see iOS itself: whether the launch image shows, where the keyboard
 * sits, and what Safari keeps in its back-forward cache are for the device check.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { inflateSync } from 'node:zlib'
import { buildWebAssetTable } from '../lib/web-control-static.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = readFileSync(join(HERE, 'app.js'), 'utf8')
const HTML = readFileSync(join(HERE, 'index.html'), 'utf8')
const MANIFEST = JSON.parse(readFileSync(join(HERE, 'manifest.json'), 'utf8')) as Record<string, string>
function cut(start: string, end: string): string {
  const a = APP.indexOf(start), b = APP.indexOf(end, a + start.length)
  expect(a, start).toBeGreaterThan(-1)
  expect(b, end).toBeGreaterThan(a)
  return APP.slice(a, b + end.length)
}
const flush = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }

// The critical CSS's own first-paint colours: light from :root, dark from the system-dark block.
const CRITICAL = HTML.slice(HTML.indexOf('<style id="critical-css">'), HTML.indexOf('</style>'))
const LIGHT_PAGE = /:root \{ --page: (#[0-9a-f]{6});/.exec(CRITICAL)![1]!
const DARK_PAGE = /@media \(prefers-color-scheme: dark\) \{ :root:not\(\[data-theme\]\) \{ --page: (#[0-9a-f]{6});/.exec(CRITICAL)![1]!

/** Width, height and every distinct RGB pixel of an 8-bit truecolour PNG with no filter on any row (what we write). */
function pngPixels(file: string): { w: number; h: number; colours: Set<string> } {
  const png = readFileSync(file)
  const w = png.readUInt32BE(16), h = png.readUInt32BE(20)
  expect(png[24], 'bit depth').toBe(8)
  expect(png[25], 'colour type: RGB').toBe(2)
  const idat: Buffer[] = []
  for (let o = 8; o < png.length;) {
    const len = png.readUInt32BE(o), type = png.subarray(o + 4, o + 8).toString('latin1')
    if (type === 'IDAT') idat.push(png.subarray(o + 8, o + 8 + len))
    o += 12 + len
  }
  const raw = inflateSync(Buffer.concat(idat))
  expect(raw.length).toBe(h * (1 + w * 3))
  const colours = new Set<string>()
  for (let y = 0; y < h; y++) {
    const row = y * (1 + w * 3)
    expect(raw[row], 'filter none').toBe(0)
    for (let x = 0; x < w; x++) {
      const p = row + 1 + x * 3
      colours.add('#' + raw.subarray(p, p + 3).toString('hex'))
    }
  }
  return { w, h, colours }
}

describe('1. launch never flashes white (screenshot 09)', () => {
  it('the manifest’s background and theme colours are the first paint’s light page, and the theme-color metas match both', () => {
    expect(LIGHT_PAGE).toBe('#f5f0e6')
    expect(MANIFEST.background_color).toBe(LIGHT_PAGE)
    expect(MANIFEST.theme_color).toBe(LIGHT_PAGE)
    expect(HTML).toContain(`<meta name="theme-color" content="${LIGHT_PAGE}" media="(prefers-color-scheme: light)">`)
    expect(HTML).toContain(`<meta name="theme-color" content="${DARK_PAGE}" media="(prefers-color-scheme: dark)">`)
    // Before any stylesheet or script: the page and body paint the token, never the browser's white.
    expect(CRITICAL).toContain('html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; background: var(--page); }')
  })

  const LINKS = [...HTML.matchAll(/<link rel="apple-touch-startup-image" media="([^"]+)" href="\/control\/(startup\/[a-z-]+\.png)">/g)].map(m => ({ media: m[1]!, file: m[2]! }))
  it('one launch image per scheme for the folded Duo screen, 466 x 678 points at 3x, portrait', () => {
    expect(LINKS.map(l => l.file)).toEqual(['startup/duo-folded-light.png', 'startup/duo-folded-dark.png'])
    for (const l of LINKS) {
      expect(l.media).toContain('(device-width: 466px) and (device-height: 678px) and (-webkit-device-pixel-ratio: 3) and (orientation: portrait)')
    }
    expect(LINKS[0]!.media).toContain('(prefers-color-scheme: light)')
    expect(LINKS[1]!.media).toContain('(prefers-color-scheme: dark)')
    // The links sit in the head, before the parser-blocking theme.js, so iOS has them whatever the page does next.
    expect(HTML.indexOf('apple-touch-startup-image')).toBeLessThan(HTML.indexOf('<script src="/control/theme.js">'))
  })

  it('each image is exactly the screen in pixels (iOS ignores any other size) and every pixel is its scheme’s page colour', () => {
    const want: Record<string, string> = { 'startup/duo-folded-light.png': LIGHT_PAGE, 'startup/duo-folded-dark.png': DARK_PAGE }
    for (const l of LINKS) {
      const px = pngPixels(join(HERE, l.file))
      expect([px.w, px.h], l.file).toEqual([466 * 3, 678 * 3])
      expect([...px.colours], l.file).toEqual([want[l.file]])
    }
  })

  it('the asset table serves them as image/png under a versioned URL', () => {
    const table = buildWebAssetTable(HERE)
    const html = table.get('/index.html')!.body.toString('utf8')
    for (const l of LINKS) {
      expect(table.get('/' + l.file)!.type).toBe('image/png')
      expect(html).toMatch(new RegExp(`href="/control/${l.file.replace('.', '\\.')}\\?v=[0-9a-f]{16}"`))
    }
  })
})

describe('2. the sign-in error shows above the keyboard (screenshot 02)', () => {
  it('in the page as written, the error line comes straight after the code field, before the help lines', () => {
    const field = HTML.indexOf('<input id="auth-code"'), err = HTML.indexOf('<p id="auth-error"'), help = HTML.indexOf('Scan the QR with your phone')
    expect(field).toBeGreaterThan(-1)
    expect(HTML.slice(HTML.indexOf('>', field) + 1, err).trim()).toBe('')
    expect(err).toBeLessThan(help)
  })

  const SHOW_AUTH = cut('  function showAuth(message) {', '  // ── END sign-in error placement ──')
  type Node = { id: string; parentNode: Parent | null; classList: { set: Set<string>; contains: (c: string) => boolean; add: (c: string) => void; remove: (c: string) => void; toggle: (c: string, on?: boolean) => void }; rect?: { top: number; bottom: number }; getBoundingClientRect?: () => { top: number; bottom: number }; textContent?: string; readonly nextSibling: Node | null }
  type Parent = { kids: Node[]; insertBefore: (n: Node, ref: Node | null) => void }
  function rig(o: { token?: boolean; vv?: { offsetTop: number; height: number } | null; errRect?: { top: number; bottom: number } } = {}) {
    const classes = (hidden: boolean) => { const set = new Set<string>(hidden ? ['hidden'] : []); return { set, contains: (c: string) => set.has(c), add: (c: string) => { set.add(c) }, remove: (c: string) => { set.delete(c) }, toggle: (c: string, on?: boolean) => { if (on ?? !set.has(c)) set.add(c); else set.delete(c) } } }
    const parent = (): Parent => { const p: Parent = { kids: [], insertBefore(n, ref) { if (n.parentNode) n.parentNode.kids.splice(n.parentNode.kids.indexOf(n), 1); const i = ref ? p.kids.indexOf(ref) : p.kids.length; p.kids.splice(i < 0 ? p.kids.length : i, 0, n); n.parentNode = p } }; return p }
    const node = (id: string, hidden = false): Node => {
      const n: any = { id, parentNode: null, classList: classes(hidden), get nextSibling() { const k = n.parentNode?.kids; return k ? k[k.indexOf(n) + 1] ?? null : null } }
      return n
    }
    const codeBlock = parent(), tokenBlock = parent(), form = parent()
    const els: Record<string, Node> = {}
    for (const [p, ids] of [[codeBlock, ['auth-label', 'auth-code', 'help-1', 'help-2']], [tokenBlock, ['auth-token', 'auth-token-show', 'token-help']], [form, ['auth-error', 'submit']]] as const) {
      for (const id of ids) { const n = node(id, id === 'auth-error'); p.insertBefore(n, null); els[id] = n }
    }
    els['auth-token-block'] = node('auth-token-block', !o.token)
    els['auth-gate'] = node('auth-gate', true); els['app-shell'] = node('app-shell')
    els['auth-error']!.getBoundingClientRect = () => o.errRect ?? { top: 300, bottom: 320 }
    const scrolls: number[] = [], timers: Array<() => void> = []
    const deps = {
      $: (id: string) => els[id] ?? null, readerImagesStop: () => {}, setStatus: (el: Node, m: string) => { el.textContent = m },
      document: { documentElement: { classList: { remove: () => {} } } },
      window: { visualViewport: o.vv === undefined ? { offsetTop: 0, height: 400 } : o.vv, scrollBy: (_x: number, y: number) => { scrolls.push(y) } },
      setTimeout: (fn: () => void) => { timers.push(fn); return timers.length },
    }
    // eslint-disable-next-line no-new-func
    const fns = new Function('deps', `with (deps) {\n${SHOW_AUTH}\nreturn { showAuth, authErrorPlace, authErrorReveal };\n}`)(deps) as { showAuth: (m?: string) => void; authErrorPlace: () => void; authErrorReveal: () => void }
    return { ...fns, els, scrolls, timers, codeBlock, tokenBlock }
  }

  it('a refused code puts the error right after the code field, not after the two help lines', () => {
    const h = rig()
    h.showAuth('That code did not match or has expired.')
    expect(h.codeBlock.kids.map(n => n.id)).toEqual(['auth-label', 'auth-code', 'auth-error', 'help-1', 'help-2'])
    expect(h.els['auth-error']!.classList.contains('hidden')).toBe(false)
    expect(h.els['auth-error']!.textContent).toBe('That code did not match or has expired.')
  })
  it('in token mode it goes right after the token’s Show button', () => {
    const h = rig({ token: true })
    h.showAuth('That token did not match.')
    expect(h.tokenBlock.kids.map(n => n.id)).toEqual(['auth-token', 'auth-token-show', 'auth-error', 'token-help'])
  })
  it('the switch between code and token moves the line with the field (source: the handler calls it)', () => {
    const sw = cut("    if (t.id === 'auth-switch') {", '      return;\n    }')
    expect(sw.indexOf('authErrorPlace();')).toBeGreaterThan(sw.indexOf("t.textContent = toToken"))
    const h = rig({ token: true }); h.authErrorPlace()
    h.els['auth-token-block']!.classList.add('hidden'); h.authErrorPlace()
    expect(h.codeBlock.kids.map(n => n.id).slice(1, 3)).toEqual(['auth-code', 'auth-error'])
  })
  it('still under the keyboard: the page scrolls it up into the visible part, with 12 px to spare, now and once more', () => {
    const h = rig({ vv: { offsetTop: 0, height: 400 }, errRect: { top: 420, bottom: 440 } })
    h.showAuth('That code did not match or has expired.')
    expect(h.scrolls).toEqual([52])
    expect(h.timers).toHaveLength(1)
    h.timers[0]!()
    expect(h.scrolls).toEqual([52, 52])   // the fake rect does not move; a real one would read 0 the second time
  })
  it('above the visible part (Safari panned down): scrolls it back into view', () => {
    const h = rig({ vv: { offsetTop: 200, height: 300 }, errRect: { top: 150, bottom: 170 } })
    h.showAuth('x')
    expect(h.scrolls).toEqual([-62])
  })
  it('already visible, no message, or no visualViewport: no scroll', () => {
    const shown = rig({ errRect: { top: 300, bottom: 320 } }); shown.showAuth('x'); shown.timers.forEach(t => t())
    expect(shown.scrolls).toEqual([])
    const none = rig({ errRect: { top: 420, bottom: 440 } }); none.showAuth(); none.timers.forEach(t => t())
    expect(none.scrolls).toEqual([])
    const old = rig({ vv: null, errRect: { top: 420, bottom: 440 } }); old.showAuth('x'); old.timers.forEach(t => t())
    expect(old.scrolls).toEqual([])
  })
})

describe('3. Back after signing in does not show "Connect this browser" while signed in (warning 1)', () => {
  const CHECK = cut('  // ── BEGIN sign-in gate back check (7.0.109) ──', '  // ── END sign-in gate back check ──')
  const PAGESHOW = cut("  window.addEventListener('pageshow', function (e) {\n    if (!e || !e.persisted) return;\n    if (authGateBackCheck()) return;", '\n  });')
  function rig(o: { gate: boolean; offline?: boolean; signedIn?: boolean }) {
    const cls = (hidden: boolean) => { const set = new Set<string>(hidden ? ['hidden'] : []); return { contains: (c: string) => set.has(c), add: (c: string) => set.add(c), remove: (c: string) => set.delete(c) } }
    const els: Record<string, { classList: ReturnType<typeof cls> }> = { 'auth-gate': { classList: cls(!o.gate) }, 'auth-offline': { classList: cls(!o.offline) }, 'app-shell': { classList: cls(o.gate) } }
    const calls: string[] = []
    let onShow: ((e: { persisted: boolean }) => void) | null = null
    const deps: any = {
      $: (id: string) => els[id] ?? null,
      // The real bootStatus asks /api/web-session/status and calls bootAnswer: signed in opens the shell.
      bootStatus: () => { calls.push('status'); return Promise.resolve(o.signedIn ? { authenticated: true } : { authenticated: false }).then(st => { calls.push(st.authenticated ? 'shell' : 'auth') }) },
      window: { addEventListener: (t: string, fn: any) => { if (t === 'pageshow') onShow = fn } },
      liveResume: () => calls.push('liveResume'), loadTailnetUrl: () => {}, loadToday: () => calls.push('today'), watchSession: () => {}, refreshTurns: () => {},
      state: { pane: 'today', reading: null, stream: null },
    }
    // eslint-disable-next-line no-new-func
    new Function('deps', `with (deps) {\n${CHECK}\n${PAGESHOW}\n}`)(deps)
    return { calls, show: (persisted: boolean) => onShow!({ persisted }) }
  }
  it('a cached page showing the sign-in card asks the Mac once, and signed in opens the app', async () => {
    const h = rig({ gate: true, signedIn: true })
    h.show(true); await flush()
    expect(h.calls).toEqual(['status', 'shell'])
  })
  it('signed out, it keeps the card (the same check, the same answer)', async () => {
    const h = rig({ gate: true, signedIn: false })
    h.show(true); await flush()
    expect(h.calls).toEqual(['status', 'auth'])
  })
  it('a fresh load (not from the cache) does nothing here; boot already asked', async () => {
    const h = rig({ gate: true, signedIn: true })
    h.show(false); await flush()
    expect(h.calls).toEqual([])
  })
  it('the app restored from the cache resumes as before, with no sign-in read', async () => {
    const h = rig({ gate: false, signedIn: true })
    h.show(true); await flush()
    expect(h.calls).toEqual(['liveResume', 'today'])
  })
  it('the "not answering" card is left to its own checks: no sign-in read here, the handler goes on as before', async () => {
    const h = rig({ gate: true, offline: true, signedIn: true })
    h.show(true); await flush()
    expect(h.calls).toEqual(['liveResume'])
  })
})

describe('4. a session row never shows its raw id as its title (screenshot 12)', () => {
  const SRC = [
    cut('  function toDate(v) {', '\n  }'),
    cut('  function clock(d) {', '\n'),
    cut('  function plain(text) {', '\n'),
    cut('  function sxProvider(p) {', '\n'),
    cut('  function sxProviderLabel(p) {', '\n'),
    cut('  function sxTitle(s) {', '  function sxWarmWords').replace(/  function sxWarmWords$/, ''),
    cut('  function sxShortDate(d) {', '\n  }'),
  ].join('\n')
  // eslint-disable-next-line no-new-func
  const k = new Function(`${SRC}\nreturn { sxTitle, clock };`)() as { sxTitle: (s: Record<string, unknown>) => string; clock: (d: Date) => string }
  const today = new Date(); today.setHours(7, 51, 0, 0)
  const at = today.toISOString()

  it('the live stream’s Cursor placeholder (ids and times only) reads "Cursor chat" and when its turn started', () => {
    const placeholder = { provider: 'cursor', session_id: 'e324b941-6fcb-4c1a-9d3e-0b1c2d3e4f50', id: 'e324b941-6fcb-4c1a-9d3e-0b1c2d3e4f50', title: 'New Cursor session', _placeholder: true, running: true, alive: true, state_since: at, last_activity_at: at }
    const t = k.sxTitle(placeholder)
    expect(t).toBe('Cursor chat ' + k.clock(today))
    expect(t).not.toContain('e324b941')
  })
  it('an older untitled row gets the date, and a row with no time at all still never shows the id', () => {
    expect(k.sxTitle({ provider: 'codex', session_id: 'abc', created: '2026-11-15T17:26:00Z' })).toMatch(/^Codex chat \S+ 15$|^Codex chat 15 \S+$/)
    expect(k.sxTitle({ provider: 'cursor', session_id: '4a5162fb-cbd1-4956' })).toBe('Cursor chat')
    expect(k.sxTitle({ session_id: '6939cd8c' })).toBe('Claude chat')
  })
  it('a real title, then the project, still come first', () => {
    expect(k.sxTitle({ provider: 'cursor', session_id: 'x', display_label: 'Fix the Duo header', created: at })).toBe('Fix the Duo header')
    expect(k.sxTitle({ provider: 'cursor', session_id: 'x', project: 'MU-Chief-Staff', created: at })).toBe('MU-Chief-Staff')
    expect(k.sxTitle({ provider: 'cursor', session_id: 'x', title_override: 'Renamed', display_label: 'Agent title' })).toBe('Renamed')
  })
})

describe('1b. the status colour follows the page actually on screen (screenshot 16)', () => {
  const THEME = readFileSync(join(HERE, 'theme.js'), 'utf8')
  const CSS = readFileSync(join(HERE, 'app.css'), 'utf8')
  const AMBER = readFileSync(join(HERE, 'amber.css'), 'utf8')
  function run(o: { systemDark: boolean; theme?: 'light' | 'dark' | null; look?: 'espresso' | null; noQuery?: boolean }) {
    const attrs = new Map<string, string>()
    const root = { setAttribute: (n: string, v: string) => { attrs.set(n, v) }, getAttribute: (n: string) => attrs.get(n) ?? null, hasAttribute: (n: string) => attrs.has(n), removeAttribute: (n: string) => { attrs.delete(n) }, classList: { add() {} } }
    const meta = (content: string) => { const m = new Map([['content', content]]); return { getAttribute: (n: string) => m.get(n) ?? null, setAttribute: (n: string, v: string) => { m.set(n, v) } } }
    const metas = [meta(LIGHT_PAGE), meta(DARK_PAGE)]
    const store: Record<string, string> = {}
    if (o.theme) store.cos_web_theme = o.theme
    if (o.look) store.cos_web_look = o.look
    const localStorage = { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v }, removeItem: (k: string) => { delete store[k] } }
    const window: any = { matchMedia: () => ({ matches: o.systemDark, addEventListener() {} }) }
    const document: any = { documentElement: root, readyState: 'loading', addEventListener() {}, ...(o.noQuery ? {} : { querySelectorAll: (sel: string) => (sel === 'meta[name="theme-color"]' ? metas : []) }) }
    // eslint-disable-next-line no-new-func
    new Function('window', 'document', 'localStorage', THEME)(window, document, localStorage)
    return { colours: () => metas.map(m => m.getAttribute('content')), window }
  }
  const AMBER_DARK = /html\[data-look='amber'\]\[data-theme='dark'\] \{\n  --page: (#[0-9a-f]{6});/.exec(AMBER)![1]!
  it('the colours theme.js writes are the stylesheets’ own page colours', () => {
    expect(/:root \{[^}]*?--page: (#[0-9a-f]{6});/.exec(CSS)![1]).toBe(LIGHT_PAGE)
    expect(/:root\[data-theme='dark'\] \{\n  --page: (#[0-9a-f]{6});/.exec(CSS)![1]).toBe(DARK_PAGE)
    expect(THEME).toContain(`var THEME_PAGE = { light: '${LIGHT_PAGE}', dark: '${DARK_PAGE}', amberDark: '${AMBER_DARK}' };`)
  })
  it('the screenshot case: dark chosen in Settings on a light system, both tags say dark (Amber’s dark, the default look)', () => {
    expect(run({ systemDark: false, theme: 'dark' }).colours()).toEqual([AMBER_DARK, AMBER_DARK])
  })
  it('system dark: Amber’s dark by default, Espresso’s dark with Espresso; light is the cream either way', () => {
    expect(run({ systemDark: true }).colours()).toEqual([AMBER_DARK, AMBER_DARK])
    expect(run({ systemDark: true, look: 'espresso' }).colours()).toEqual([DARK_PAGE, DARK_PAGE])
    expect(run({ systemDark: true, theme: 'light' }).colours()).toEqual([LIGHT_PAGE, LIGHT_PAGE])
    expect(run({ systemDark: false, look: 'espresso' }).colours()).toEqual([LIGHT_PAGE, LIGHT_PAGE])
  })
  it('a change in Settings moves the tags at once: theme, then look', () => {
    const h = run({ systemDark: false })
    expect(h.colours()).toEqual([LIGHT_PAGE, LIGHT_PAGE])
    h.window.CosTheme.set('dark')
    expect(h.colours()).toEqual([AMBER_DARK, AMBER_DARK])
    h.window.CosLook.set('espresso')
    expect(h.colours()).toEqual([DARK_PAGE, DARK_PAGE])
    h.window.CosTheme.set('system')
    expect(h.colours()).toEqual([LIGHT_PAGE, LIGHT_PAGE])
  })
  it('no querySelectorAll (an old harness): the theme still applies and nothing throws', () => {
    expect(() => run({ systemDark: true, noQuery: true })).not.toThrow()
  })
})
