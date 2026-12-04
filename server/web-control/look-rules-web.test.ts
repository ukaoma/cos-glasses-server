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
