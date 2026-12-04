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
      out.push({ file, media: stack.join(' & '), selectors: head.split(',').map(s => s.trim()), decl })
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
