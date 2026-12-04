/**
 * Round four (Codex, rendered on a wide touch screen, 951 and 1119): #/messages drew its content at y 62 before the COS
 * chat's buttons drew and at y 65 after. Kept from first paint, the bar was its plain 44 px with the workspace's 18 px
 * under it (62); drawn, it is the chat's row (--chat-nav-hit + 5 px: 52 + 5 = 57 px at 100 percent) with the inbox's 8 px
 * (65). A bar kept for actions (shell.js nav-acts-due) now has the drawn height and the inbox its 8 px from first paint,
 * and the bar's own height for pinned tops (--bar-h, --pin-top) is the real row too. Evaluated from the real rules.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(HERE, p), 'utf8')
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const CHAT = noComments(read('panes/cos-chat.css')), CONTROL = noComments(read('control.css')), SHELL = read('shell.js')
function block(css: string, query: string) {
  const at = css.indexOf('@media ' + query + ' {'); if (at < 0) throw new Error('media moved: ' + query)
  let i = css.indexOf('{', at), d = 0; const start = i + 1
  for (; i < css.length; i++) { if (css[i] === '{') d++; else if (css[i] === '}' && --d === 0) break }
  return css.slice(start, i)
}
const decl = (css: string, sel: string, prop: string) => {
  const m = new RegExp('(?:^|[}\\s])' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(css)
  if (!m) throw new Error('rule moved: ' + sel)
  const d = new RegExp('(?:^|[;{\\s])' + prop.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ':\\s*([^;]+);').exec(m[1]!)
  if (!d) throw new Error(sel + ' has no ' + prop)
  return d[1]!.trim()
}
// calc() of px with --chat-nav-hit (52 px at 100 percent: max(52px, 44 x 1.1)) and safe-top 0.
const px = (e: string, hit = 52) => Function('return (' + e.replace(/var\(--chat-nav-hit\)/g, hit + 'px').replace(/var\(--safe-top(?:, 0px)?\)/g, '0px').replace(/max\(12px, var\(--safe-left\)\)/g, '12px')
  .replace(/calc\(/g, '(').replace(/(\d+(?:\.\d+)?)px/g, '$1') + ')')() as number
const TOUCH = block(CHAT, '(min-width: 860px) and (any-pointer: coarse)'), INBOX = block(CHAT, '(min-width: 860px) and (pointer: coarse)')

describe('a bar kept for actions on a wide touch screen is the height it will be (round four)', () => {
  it('kept and drawn bars are the same row: 57 px at 100 percent, 62 at the Duo’s 85 percent zoom', () => {
    const drawn = decl(TOUCH, '.navbar:has(.nav-chat-actions:not([hidden]))', 'height'), kept = decl(TOUCH, '.navbar.nav-acts-due', 'height')
    expect(kept).toBe(drawn)
    expect([px(drawn), px(kept)]).toEqual([57, 57])
    expect(px(kept, 52 * 1.1)).toBeCloseTo(62.2, 1)
  })
  it('#/messages: content y is the same before the split draws and after (65 at 951 and 1119; it was 62 then 65)', () => {
    const before = px(decl(TOUCH, '.navbar.nav-acts-due', 'height')) + px(decl(INBOX, 'html.messages-inbox:not(.focus) body.nav-acts-due .workspace', 'padding').split(' ')[0]!)
    const after = px(decl(TOUCH, '.navbar:has(.nav-chat-actions:not([hidden]))', 'height')) + px(decl(INBOX, "html.messages-inbox:not(.focus) .workspace:has(#pane-messages > .msg-split:not([data-show='all']))", 'padding').split(' ')[0]!)
    expect([before, after]).toEqual([65, 65])
    expect(decl(INBOX, 'html.messages-inbox:not(.focus) body.nav-acts-due .workspace', 'padding')).toBe(decl(INBOX, "html.messages-inbox:not(.focus) .workspace:has(#pane-messages > .msg-split:not([data-show='all']))", 'padding'))
  })
  it('the bar’s own height for pinned tops is the real row on touch, kept or drawn; with a mouse the 44 px rules are untouched', () => {
    for (const sel of ['body.has-navbar.nav-acts-due .workspace', 'body.has-navbar:has(.navbar .nav-chat-actions:not([hidden])) .workspace']) {
      expect(px(decl(TOUCH, sel, '--bar-h')), sel).toBe(57)
      expect(px(decl(TOUCH, sel, '--pin-top')), sel).toBe(57 + 18)
    }
    // A mouse: no chat-sized row; the bar rules from 600 px keep 44 px (control.css), and nothing outside the touch block
    // reads nav-acts-due.
    expect(CONTROL).toContain('--pin-top: calc(44px + var(--safe-top) + 18px); --bar-h: 44px; }')
    expect(CHAT.replace(TOUCH, '').replace(INBOX, '')).not.toContain('nav-acts-due')
    expect(CONTROL).not.toContain('nav-acts-due')
  })
  it('shell.js marks the bar and the page when the bar is kept for actions', () => {
    expect(SHELL).toContain("bar.classList.toggle('nav-acts-due', due);")
    expect(SHELL).toContain("document.body.classList.toggle('nav-acts-due', due);")
  })
})
