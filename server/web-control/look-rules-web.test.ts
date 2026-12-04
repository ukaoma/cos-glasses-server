/**
 * Lane W-B (2026-12-04, Anand's review of 7.0.117, gone through with Miles on the Dec 2 call): colour, type and shape
 * rules for Control Web. One describe block per slide of COS_priority_fixes.pdf (and the orange-text PDF).
 * Source tests read the stylesheets as the browser would order them; they cannot see a rendered page, so each block says
 * what it proves and the picture check stays with the lead.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
// The order index.html loads them in (boot-styles), then amber.css last.
const FILES = ['app.css', 'control.css', 'panes/speakers.css', 'panes/meetings.css', 'panes/work.css', 'panes/sessions.css',
  'panes/cos-chat.css', 'panes/questions.css', 'panes/memories.css', 'panes/today-actions.css', 'panes/composer.css', 'amber.css']
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
type Rule = { file: string; media: string; selectors: string[]; decl: Record<string, string> }

/** A selector list split at its top-level commas (not the ones inside :has() or :is()). */
function splitList(head: string): string[] {
  const out: string[] = []; let depth = 0, cur = ''
  for (const ch of head) { if (ch === '(') depth++; else if (ch === ')') depth--; if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = '' } else cur += ch }
  out.push(cur.trim()); return out
}
/** Every style rule, with the @media/@supports text around it ('' at the top level). */
function parse(file: string, css = read(file)): Rule[] {
  const src = strip(css), out: Rule[] = [], stack: string[] = []
  let buf = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (c === '{') {
      const head = buf.trim().replace(/\s+/g, ' '); buf = ''
      if (head.startsWith('@')) { stack.push(head); continue }
      const end = src.indexOf('}', i)
      const decl: Record<string, string> = {}
      for (const d of src.slice(i + 1, end).split(';')) {
        const k = d.indexOf(':'); if (k < 0) continue
        decl[d.slice(0, k).trim()] = d.slice(k + 1).trim().replace(/\s+/g, ' ')
      }
      out.push({ file, media: stack.join(' & '), selectors: splitList(head), decl })
      i = end
    } else if (c === '}') { stack.pop(); buf = '' } else buf += c
  }
  return out
}
const ALL = () => FILES.flatMap(f => parse(f))
/** The declarations of rules naming exactly `sel` in `file` (optionally inside media containing `media`). */
function decls(file: string, sel: string, media = ''): Record<string, string> {
  const found = parse(file).filter(r => r.selectors.includes(sel) && (media ? r.media.includes(media) : r.media === ''))
  if (!found.length) throw new Error('no rule ' + sel + ' in ' + file + (media ? ' @ ' + media : ''))
  return Object.assign({}, ...found.map(r => r.decl))
}

// ── Slide 8: tabs, one size ───────────────────────────────────────────────────────────────────────────────────────────
// "One tab style: 32 px, 15 px text, as Work and Messages already are." On the phone and folded Duo (under 600 px) every
// tab strip is a .cx-switch; control.css gives its words 15 px at line-height 1 with 8 + 9 px of padding: 32 px. Speakers'
// own 14 px made its strip 31 px. The open Duo's 27 px / 14 px tabs (600 px and up) are left as the slide says.
describe('slide 8: every tab strip on the phone and folded Duo is 32 px with 15 px words', () => {
  const STRIPS = /\.cx-switch|\.wk-tabs|\.mm-tabs|\.mt-pswitch|\.sp-scope/
  const SIZE = ['font', 'font-size', 'line-height', 'padding', 'padding-block', 'padding-top', 'padding-bottom', 'height', 'min-height']
  it('control.css: 14 px / 6 + 7 at 600 px and up (27 px), 15 px / 8 + 9 under 600 (32 px)', () => {
    const base = decls('control.css', '.cx-switch button')
    expect(base.font).toBe('500 14px/1 var(--body)')
    expect(base.padding).toBe('6px 0 7px')
    const narrow = decls('control.css', '.cx-switch button', '(max-width: 599px)')
    expect(narrow['font-size']).toBe('15px')
    expect(narrow.padding).toBe('8px 0 9px')
    expect(15 * 1 + 8 + 9).toBe(32)
  })
  it('no pane resizes a tab word: no rule on a strip\'s buttons sets a font, line height, padding or height', () => {
    const bad = ALL().filter(r => r.file !== 'control.css').flatMap(r => r.selectors
      .filter(s => STRIPS.test(s) && /\bbutton(\[[^\]]*\])?$/.test(s) && !/\.wk-menu/.test(s))
      .filter(() => SIZE.some(k => k in r.decl)).map(s => r.file + ': ' + s))
    expect(bad).toEqual([])
  })
  it('Speakers keeps its sideways scroll and nowrap words, without its own size', () => {
    const d = decls('panes/speakers.css', '#pane-speakers .sp-controls > .cx-switch button', '(max-width: 599px)')
    expect(d['white-space']).toBe('nowrap')
    expect(d).not.toHaveProperty('font-size')
  })
})

// ── Slides 20 and 21, and Orange_text_where_it_is_and_the_fix.pdf: orange text is only a link ─────────────────────────
// An action is a bordered button with ink text; a warning keeps an orange dot and its words turn ink; a tag is muted grey.
// The guard below fails if any rule, at any width, gives one of the PDF's non-link items an orange text colour again, and
// checks that the rule that turns it ink beats the orange base it sits on (specificity, then load order).
const ORANGE = /var\(--(?:accent|gold|hot|amber|run-open)\)/
function specificity(sel: string): number {
  const s = sel.replace(/::?[a-z-]+\([^)]*\)/g, m => (m.startsWith('::') ? ' e' : ' .c')).replace(/::[a-z-]+/g, ' e')
  const ids = (s.match(/#[\w-]+/g) || []).length
  const cls = (s.match(/\.[\w-]+|\[[^\]]+\]|:[a-z-]+/g) || []).length
  const el = (s.replace(/#[\w-]+|\.[\w-]+|\[[^\]]+\]|:[a-z-]+/g, ' ').match(/(^|[\s>+~])[a-z][\w-]*/g) || []).length
  return ids * 10000 + cls * 100 + el
}
const order = (file: string) => FILES.indexOf(file)
type Guard = { what: string; item: RegExp; winner: [string, string]; base?: [string, string]; colour: RegExp }
/** No rule whose selector names this item (any media) paints its words orange; the ink rule beats the orange base. */
function guard(g: Guard) {
  const orange = ALL().flatMap(r => r.selectors.filter(s => g.item.test(s) && !/::(before|after)$/.test(s))
    .filter(() => ORANGE.test(r.decl.color || '')).map(s => r.file + (r.media ? ' @ ' + r.media : '') + ': ' + s))
  expect(orange, g.what).toEqual([])
  const [wf, ws] = g.winner
  expect(decls(wf, ws).color, g.what).toMatch(g.colour)
  if (g.base) {
    const [bf, bs] = g.base
    expect(decls(bf, bs).color, g.what + ' (the orange base it overrides)').toMatch(ORANGE)
    const a = specificity(ws), b = specificity(bs)
    expect(a > b || (a === b && order(wf) > order(bf)), g.what + ': the ink rule must win').toBe(true)
  }
}
const INK = /^var\(--ink\)$/, MUTED = /^var\(--tertiary\)$/
const bordered = (d: Record<string, string>) => {
  expect(d.border).toMatch(/^1px solid var\(--(?:panel-border|btn-border)\)$/)
  expect(d.background).toBe('var(--btn-bg)')
}

describe('slides 20 and 21: Messages and the COS thread', () => {
  it('"1 waiting on your reply" (span.cc-pin-status.hot): ink words and a small orange ring', () => {
    guard({ what: 'cc-pin-status', item: /\.cc-pin-status(\.hot)?$/, winner: ['panes/cos-chat.css', '.cc-pin-status.hot'], colour: INK })
    const dot = decls('panes/cos-chat.css', '.cc-pin-status.hot::before')
    expect(dot.content).toBe("''")
    expect(dot['border-radius']).toBe('50%')
    expect(dot['box-shadow']).toMatch(/var\(--hot\)/)
    expect(dot.width).toBe('7px')
  })
  it('"Routine" (span.cx-tag in a message row): muted grey and the same type as the Sonnet beside it', () => {
    guard({ what: 'cx-tag', item: /\.cx-tag$/, winner: ['control.css', '.cx-facts .cx-tag'], colour: MUTED })
    const tag = decls('control.css', '.cx-facts .cx-tag'), model = decls('control.css', '.cx-facts .cx-model')
    expect(tag.font).toBe(model.font)
    expect(tag.color).toBe(model.color)
  })
  it('All messages, Mark all read (button.link-btn in .cc-head-acts) and Jump to latest (button.link-btn.cc-latest): bordered buttons, ink words, one size', () => {
    for (const ws of ['.cc-head-acts .link-btn', '.cc-latest']) {
      guard({ what: ws, item: new RegExp(ws.replace(/[.]/g, '\\.') + '$'), winner: ['panes/cos-chat.css', ws], base: ['app.css', '.link-btn'], colour: INK })
      const d = decls('panes/cos-chat.css', ws)
      bordered(d)
      expect(d['font-size']).toBe('14px')
      expect(d['font-weight']).toBe('500')
    }
    // the markup they style is unchanged: still the chat's own buttons (other lanes edit cos-chat.js)
    const JS = read('panes/cos-chat.js')
    expect(JS).toContain('class="link-btn cc-all" data-cos="all">All messages</button>')
    expect(JS).toContain('class="link-btn" data-cos="read-all"')
    expect(JS).toContain('class="link-btn cc-latest" data-cos="latest">Jump to latest</button>')
  })
})

describe('slides 20 and 21: Work', () => {
  it('"Needs attention" and every status line (p.wk-status): ink words, the dot or icon keeps the tone, a dotless line gets a dot', () => {
    guard({ what: 'wk-status', item: /\.wk-status$/, winner: ['panes/work.css', '.wk-status'], colour: INK })
    expect(decls('panes/work.css', '.wk-status > .wk-dot').color).toBe('var(--tone, var(--accent))')
    expect(decls('panes/work.css', '.wk-status > .icon').color).toBe('var(--tone, var(--accent))')
    expect(decls('panes/work.css', '.wk-dot').background).toBe('currentColor')
    const dot = decls('panes/work.css', '.wk-status:not(:has(> .wk-dot, > .icon))::before')
    expect(dot.background).toBe('var(--tone, var(--accent))')
    expect(dot['border-radius']).toBe('50%')
    // the drawn case is still a hollow dot in the accent tone
    expect(read('panes/work.js')).toContain('<p class="wk-status" data-tone="accent"><span class="wk-dot hollow"></span>Needs attention</p>')
  })
  it('"Start work" (button.wk-text-btn in the card foot): a bordered button with ink words, as tall as the stage menu', () => {
    guard({ what: 'Start work', item: /\.wk-card-foot \.wk-text-btn$/, winner: ['panes/work.css', '.wk-card-foot .wk-text-btn'], base: ['panes/work.css', '.wk-text-btn'], colour: INK })
    const d = decls('panes/work.css', '.wk-card-foot .wk-text-btn')
    bordered(d)
    expect(d['min-height']).toBe(decls('panes/work.css', '.wk-stage')['--wk-stage-h'])
    const narrow = parse('panes/work.css').filter(r => r.media === '@media (max-width: 599px)')
    const foot = narrow.find(r => r.selectors.includes('.wk-card-foot .wk-text-btn'))!, stage = narrow.find(r => r.selectors.includes('.wk-stage'))!
    expect(foot.decl['min-height']).toBe(stage.decl['--wk-stage-h'])
    expect(read('panes/work.js')).toContain('<div class="wk-card-foot">\' + stageMenu(it) +')
  })
  it('"Open decisions and results" (button.wk-text-btn.wk-pad-x) and the meeting names (button.wk-meeting) stay orange links at the one link size and weight', () => {
    const open = decls('panes/work.css', '.wk-text-btn.wk-pad-x')
    expect(open['font-size']).toBe('var(--link-size)')
    expect(open['font-weight']).toBe('400')
    expect(decls('panes/work.css', '.wk-text-btn').color).toBe('var(--accent)')
    const meeting = decls('panes/work.css', '.wk-meeting')
    expect(meeting.color).toBe('var(--accent)')
    expect(meeting['font-size']).toBe('var(--link-size)')
    expect(meeting).not.toHaveProperty('font-weight')   // the button's inherited 400, as Open decisions
    // no width resizes them again (the 11.5 and 12.5 px they had)
    const resized = ALL().flatMap(r => r.selectors.filter(s => /^\.wk-meeting$|\.wk-pad-x$/.test(s) && ('font-size' in r.decl || 'font' in r.decl) && r.decl['font-size'] !== 'var(--link-size)').map(s => r.file + ' @ ' + r.media + ': ' + s))
    expect(resized).toEqual([])
  })
})

describe('slides 20 and 21: one link size across the app', () => {
  it('13 px, the size most text links already used (Meetings, Sessions and Work links; see the lane report), is one token', () => {
    expect(decls('app.css', ':root')['--link-size']).toBe('13px')
    for (const [file, sel] of [['panes/meetings.css', '.mt-link'], ['panes/sessions.css', '.sx-link'], ['panes/work.css', '.wk-more-row'], ['panes/work.css', '.wk-count-link']]) {
      const d = decls(file, sel)
      expect(d.font, sel).toMatch(/^\d{3} var\(--link-size\)\/[\d.]+ var\(--body\)$/)
      expect(d.color, sel).toBe('var(--accent)')
    }
  })
})

describe('slides 20 and 21: COS cost', () => {
  it('"Usage is still reading N log files" (p.warn in .sx-cost-status): a grey note with a small orange dot', () => {
    guard({ what: 'sx-cost-status warn', item: /\.sx-cost-status (p)?\.warn$/, winner: ['panes/sessions.css', '.sx-cost-status .warn'], colour: /^var\(--sub\)$/ })
    const dot = decls('panes/sessions.css', '.sx-cost-status .warn::before')
    expect(dot.background).toBe('var(--amber)')
    expect(dot['border-radius']).toBe('50%')
    expect(Number.parseFloat(dot.width)).toBeLessThanOrEqual(8)
    // both of COS cost's own notes are this case; app.js still marks them warn
    expect(read('app.js')).toContain("status.push(['warn', files > 0 ? 'Usage is still reading '")
    expect(read('app.js')).toContain("html += '<div class=\"sx-cost-status\">'")
  })
})

describe('slide 20: Sessions', () => {
  it('"Start a session" is the same bordered ink button as the rest of the page, not an orange outline', () => {
    guard({ what: 'Start a session', item: /\.sx-start-session$/, winner: ['control.css', '.cx-btn'], colour: INK })
    const d = decls('panes/sessions.css', '.cx-btn.sx-start-session')
    expect(d['border-color']).toBe(decls('control.css', '.cx-btn.quiet')['border-color'])
    for (const k of ['color', 'background', 'background-color', 'font-weight']) expect(d, k).not.toHaveProperty(k)
    expect(d['min-height']).toBe('44px')
  })
  it('every bordered button keeps ink words: .cx-btn and .cx-btn.quiet never take an orange text colour', () => {
    guard({ what: 'cx-btn', item: /^\.cx-btn(\.quiet)?$/, winner: ['control.css', '.cx-btn'], colour: INK })
  })
})

// ── Slide 22: the switch colour ─────────────────────────────────────────────────────────────────────────────────────
// Decided on the Dec 2 call: the rust brown accent the app already uses (Amber #a8481a light, #f29a45 dark), not the
// green #1f6b3d and not espresso. One variable, so another colour is a one-line change.
describe('slide 22: an on switch is the accent, through one variable', () => {
  it('--switch-on is the accent, and the on switch paints its track and edge with it, nothing else', () => {
    expect(decls('app.css', ':root')['--switch-on']).toBe('var(--accent)')
    const on = decls('app.css', ".switch[aria-checked='true']")
    expect(on.background).toBe('var(--switch-on)')
    expect(on['border-color']).toBe('var(--switch-on)')
    const elsewhere = ALL().flatMap(r => r.selectors.filter(s => /\.switch\b/.test(s) && /aria-checked='true'/.test(s) && !/::after$/.test(s))
      .filter(() => Object.entries(r.decl).some(([k, v]) => /background|border-color/.test(k) && !/var\(--switch-on\)/.test(v))).map(s => r.file + ': ' + s))
    expect(elsewhere).toEqual([])
    // the knob stays white and round: the switch is still a pill
    expect(decls('app.css', '.switch::after').background).toBe('#fff')
    expect(decls('app.css', '.switch')['border-radius']).toBe('15px')
  })
  it('the accent the switch takes is the rust brown in the default Amber look, light and dark', () => {
    const light = parse('amber.css').find(r => r.selectors[0] === "html[data-look='amber'][data-theme='light']")!.decl
    const dark = parse('amber.css').find(r => r.selectors[0] === "html[data-look='amber'][data-theme='dark']")!.decl
    expect(light['--accent']).toBe('#a8481a')
    expect(dark['--accent']).toBe('#f29a45')
  })
})

// ── Slide 23: buttons and corners ───────────────────────────────────────────────────────────────────────────────────
// "One 8 px corner; 44 px for buttons, fields and the Ask box; a switch stays a pill." The corner is the shared --radius
// token (and --radius-sm, the same corner), used by every button and field rule below. The Ask box and the reply
// composer belong to lane W-A and keep their own; round things keep theirs (switch, dots, avatars, the send circle).
describe('slide 23: one 8 px corner for buttons and fields, 44 px calendar arrows', () => {
  const CONTROLS: Array<[string, string]> = [
    ['app.css', '.field'], ['app.css', '.btn'], ['app.css', '.btn.small'], ['app.css', '.icon-btn'],
    ['control.css', '.cx-btn'], ['control.css', '.cx-search .field'], ['control.css', '.cx-find .field'], ['control.css', '.cx-find button'],
    ['control.css', '.cx-inline-form .field'], ['control.css', '.pf-add-line input'],
    ['panes/meetings.css', '.mt-nav'], ['panes/meetings.css', '.mt-select'], ['panes/meetings.css', '.mt-iconbtn'], ['panes/meetings.css', '.mt-composer .field'],
    ['panes/work.css', '.wk-pick select.field'], ['panes/work.css', '.wk-capture .field'], ['panes/work.css', '.wk-reply .field'], ['panes/work.css', '.wk-field .field'],
    ['panes/work.css', '.wk-cmp-text.field'], ['panes/work.css', '.wk-picker .field'], ['panes/work.css', '.wk-stage'], ['panes/work.css', '.wk-card-foot .wk-text-btn'],
    ['panes/memories.css', '.mm-inline > .field'], ['panes/memories.css', '.mm-pick > .field'],
    ['panes/sessions.css', '.sx-select'], ['panes/sessions.css', '.u-step'], ['panes/sessions.css', '.session-start-picks button'],
    ['panes/cos-chat.css', '.cc-head-acts .link-btn'], ['panes/questions.css', '.sq-acts .cx-btn'],
  ]
  it('the corner tokens are 8 px, and the inline critical copy in index.html says the same', () => {
    const root = decls('app.css', ':root')
    expect(root['--radius']).toBe('8px')
    expect(root['--radius-sm']).toBe('8px')
    const crit = /<style id="critical-css">([\s\S]*?)<\/style>/.exec(read('index.html'))![1]!
    expect(crit).toContain('--radius: 8px;')
    expect(crit).not.toMatch(/--radius: (?!8px)/)
  })
  it('every button and field rule takes its corner from the token, not a number of its own', () => {
    const own = CONTROLS.map(([f, s]) => [f, s, decls(f, s)['border-radius']] as const).filter(([, , r]) => !/^var\(--radius(-sm)?\)/.test(r || ''))
    expect(own).toEqual([])
  })
  it('a switch stays a pill', () => {
    const sw = decls('app.css', '.switch')
    expect(Number.parseFloat(sw['border-radius'])).toBe(Number.parseFloat(sw.height) / 2)
  })
  it('the calendar arrows are 44 px on the phone, the folded Duo and any touch screen; a desk with a mouse keeps 30 px', () => {
    const rules = parse('panes/meetings.css').filter(r => r.selectors.includes('.mt-nav'))
    const touch = rules.filter(r => r.media === '@media (max-width: 599px), (pointer: coarse)')
    expect(touch).toHaveLength(1)
    expect(touch[0]!.decl).toMatchObject({ width: '44px', height: '44px' })
    const wide = rules.find(r => r.media === '@media (min-width: 600px)')!
    expect(wide.decl).toMatchObject({ width: '30px', height: '30px' })
    // the touch rule comes after the 600 px rule, so on the open Duo (coarse) it wins on order
    expect(rules.indexOf(touch[0]!)).toBeGreaterThan(rules.indexOf(wide))
  })
})

// Review follow-up (lead and Codex, 2026-12-04): in dark the accent is light, so a white knob on it read 2.21:1 (Amber)
// and 2.03:1 (Espresso). The on knob there is --on-accent, the dark ink every accent fill already carries: 7.99:1 and
// 9.18:1. The light theme keeps its white knob; the off knob stays white on the off track (16.6:1 and 15.0:1 in dark).
describe('slide 22 follow-up: the on knob in dark is the dark ink, through one variable beside --switch-on', () => {
  it('--switch-knob is white in light and --on-accent in dark, and the on knob paints with it', () => {
    expect(decls('app.css', ':root')['--switch-knob']).toBe('#fff')
    const dark = decls('app.css', ":root[data-theme='dark']")
    expect(dark['--switch-knob']).toBe('var(--on-accent)')
    expect(decls('app.css', ".switch[aria-checked='true']::after").background).toBe('var(--switch-knob)')
    // the off knob (and the light theme) stay as they were
    expect(decls('app.css', '.switch::after').background).toBe('#fff')
  })
  it('both dark looks resolve the on knob to a dark ink that reads on their accent; never white', () => {
    const hex = (h: string) => [0, 2, 4].map(i => parseInt(h.slice(1 + i, 3 + i), 16) / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    const lum = (h: string) => { const [r, g, b] = hex(h); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
    const ratio = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
    const espresso = decls('app.css', ":root[data-theme='dark']")
    const amber = parse('amber.css').find(r => r.selectors[0] === "html[data-look='amber'][data-theme='dark']")!.decl
    // amber.css sets no knob of its own, so the dark rule's var(--on-accent) takes Amber's own --on-accent
    expect(parse('amber.css').some(r => '--switch-knob' in r.decl)).toBe(false)
    for (const [look, p] of [['Espresso dark', espresso], ['Amber dark', amber]] as const) {
      const knob = p['--on-accent']!, track = p['--accent']!
      expect(knob, look).not.toMatch(/^#f{3,6}$/i)
      expect(ratio(knob, track), look + ' on knob').toBeGreaterThanOrEqual(4.5)
      expect(ratio('#ffffff', track), look + ' (the white knob it replaced)').toBeLessThan(3)
    }
  })
})

// Review follow-up (Codex's rendered check at 951x539): the Jump to latest people see is not .cc-latest (hidden there)
// but the bar's: .nav-chat-actions .nav-btn on the open Duo with touch, and .topbar-latest ("Latest") on the phone and
// folded Duo. Slide 20's rule holds for them too: ink words in a bordered button, the same look as the others.
describe('slide 20 follow-up: the visible Jump to latest buttons in the bars', () => {
  it('.nav-chat-actions .nav-btn (open Duo, touch): ink words, weight 500, on the bar\'s bordered .nav-btn; its 52 px box stays', () => {
    const media = '(min-width: 860px) and (any-pointer: coarse)'
    const d = decls('panes/cos-chat.css', '.nav-chat-actions .nav-btn', media)
    expect(d.color).toBe('var(--ink)')
    expect(d['font-weight']).toBe('500')
    expect(d.height).toBe('var(--chat-nav-hit)')
    const base = decls('control.css', '.nav-btn', '(min-width: 600px)')
    bordered(base)
    expect(base.color).toBe('var(--ink)')
    const orange = ALL().flatMap(r => r.selectors.filter(s => /\.nav-chat-actions \.nav-btn$/.test(s) && ORANGE.test(r.decl.color || '')).map(s => r.file + ' @ ' + r.media + ': ' + s))
    expect(orange).toEqual([])
  })
  it('.topbar-latest (phone and folded Duo): a bordered button with ink words; 44 px, and the chat nav hit on touch', () => {
    const d = parse('panes/cos-chat.css').find(r => r.media === '@media (max-width: 599px)' && r.selectors.length === 1 && r.selectors[0] === '.topbar-latest')!.decl
    bordered(d)
    expect(d.color).toBe('var(--ink)')
    expect(d['font-weight']).toBe('500')
    expect(d['min-height']).toBe('44px')
    expect(d['min-width']).toBe('44px')
    const touch = parse('panes/cos-chat.css').find(r => r.media === '@media (max-width: 599px) and (any-pointer: coarse)' && r.selectors.includes('.topbar-latest'))!
    expect(touch.decl).toMatchObject({ 'min-width': 'var(--chat-nav-hit)', 'min-height': 'var(--chat-nav-hit)' })
    const orange = ALL().flatMap(r => r.selectors.filter(s => /\.topbar-latest$/.test(s) && ORANGE.test(r.decl.color || '')).map(s => r.file + ' @ ' + r.media + ': ' + s))
    expect(orange).toEqual([])
  })
})
