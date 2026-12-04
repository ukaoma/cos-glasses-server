/**
 * The fourth review (2026-12-04): from 600 px with a mouse a bar that only named the page is not drawn (slide 15), so the
 * workspace's content starts 22 px down instead of 62, but Messages' chat column and its divider stayed pinned at 56 px
 * and Meetings' Ask panel at 62 px: they started below the list's header. One variable, --pin-top, is where the
 * workspace's content starts (its top padding, plus the bar's 44 px when the bar shows), and every pinned top reads it.
 * With the bar shown (touch Messages carries Jump to latest and Full screen) the values are exactly the old 56 and 62.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(HERE, p), 'utf8')
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const APP = read('app.css'), CONTROL = read('control.css'), CHAT = read('panes/cos-chat.css'), MEET = read('panes/meetings.css')

describe('one --pin-top for every column pinned beside a list', () => {
  it('it follows the workspace’s own top padding at each step, and is the bar’s 44 px plus its 18 px when the bar shows', () => {
    expect(APP).toContain('var(--gutter); --pin-top: calc(var(--safe-top) + 22px); }')
    expect(APP).toContain('  .workspace { padding-top: calc(var(--safe-top) + 16px); --pin-top: calc(var(--safe-top) + 16px); }')
    expect(APP).toContain('  .workspace { padding-top: 36px; --pin-top: 36px; }')
    const shown = [...CONTROL.matchAll(/\{ padding-top: 18px; --pin-top: calc\(44px \+ var\(--safe-top\) \+ 18px\); --bar-h: 44px; \}/g)]
    expect(shown).toHaveLength(2)   // both rules that draw the bar's 18 px
    expect(noComments(CONTROL)).not.toMatch(/\{ padding-top: 18px; \}/)
  })
  // Round two: evaluate the real declarations, not numbers restated here. A tiny calc() of px and the three variables.
  const px = (expr: string, v: { pin: number; bar: number; safe?: number }) => {
    let e = expr.trim()
    for (let i = 0; i < 6; i++) e = e.replace(/var\(--pin-top(?:, calc\([^()]*\))?\)/g, v.pin + 'px').replace(/var\(--bar-h(?:, 0px)?\)/g, v.bar + 'px').replace(/var\(--safe-top(?:, 0px)?\)/g, (v.safe || 0) + 'px')
    if (/var\(/.test(e)) throw new Error('unresolved: ' + e)
    return Function('return (' + e.replace(/calc\(/g, '(').replace(/(\d+(?:\.\d+)?)px/g, '$1') + ')')() as number
  }
  const decl = (css: string, sel: string, prop: string) => {
    const m = new RegExp(sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}').exec(noComments(css))
    if (!m) throw new Error('rule moved: ' + sel)
    const d = new RegExp('(?:^|;)\\s*' + prop + ':\\s*([^;]+);').exec(m[1]!)
    if (!d) throw new Error(sel + ' has no ' + prop)
    return d[1]!
  }
  // The variables' own values, read from their rules: with the bar shown and with it hidden (the 600 px step).
  const hiddenPin = px(decl(APP, '  .workspace', '--pin-top'), { pin: 0, bar: 0 })
  const shownPin = px(decl(CONTROL, 'body.has-navbar:not(.nav-name-only) .workspace, html:not(.nav-back-off) body.has-navbar .workspace', '--pin-top'), { pin: 0, bar: 0 })
  const shownBar = px(decl(CONTROL, 'body.has-navbar:not(.nav-name-only) .workspace, html:not(.nav-back-off) body.has-navbar .workspace', '--bar-h'), { pin: 0, bar: 0 })
  it('the variables read from their rules: the bar’s 44 plus 18 when it shows, the workspace’s 22 when it does not', () => {
    expect([hiddenPin, shownPin, shownBar]).toEqual([22, 62, 44])
  })
  it('evaluated: with the bar, the chat at the old 56 and Meetings at the old 62; without it, each at or above the list’s own top', () => {
    const chat = decl(CHAT, '  .msg-right', 'top'), handle = decl(CHAT, '  .msg-split > .split-handle', 'top')
    const panel = decl(MEET, '  .mt-lgrid > .mt-side-panel', 'top'), meetHandle = decl(MEET, '  .mt-lgrid.split-side > .split-handle', 'top')
    const shown = { pin: shownPin, bar: shownBar }, hidden = { pin: hiddenPin, bar: 0 }
    expect([px(chat, shown), px(handle, shown), px(panel, shown), px(meetHandle, shown)]).toEqual([56, 56, 62, 62])
    for (const d of [chat, handle, panel, meetHandle]) expect(px(d, hidden), d).toBeLessThanOrEqual(hiddenPin)
  })
  it('the generic split list and divider (Memories): 12 px below the bar when it shows, and exactly as before without it', () => {
    const list = decl(APP, '  .split .split-list, .split.reading .split-list', 'top'), handle = decl(APP, '.split-handle', 'top')
    for (const d of [list, handle]) {
      expect(px(d, { pin: shownPin, bar: shownBar }), d).toBe(44 + 12)
      expect(px(d, { pin: hiddenPin, bar: 0 }), d).toBe(12)
      expect(px(d, { pin: hiddenPin, bar: 0, safe: 20 }), d).toBe(32)   // today's calc(var(--safe-top) + 12px)
    }
    // Their heights give back the same 44 px: they end 12 px above the screen's foot with the bar or without it.
    expect(decl(APP, '  .split .split-list, .split.reading .split-list', 'max-height')).toBe('calc(100dvh - var(--safe-top) - var(--bar-h, 0px) - 24px)')
    expect(decl(APP, '.split-handle', 'height')).toBe('calc(100dvh - var(--safe-top) - var(--bar-h, 0px) - 24px)')
  })
  it('no pinned top in the web CSS still assumes the bar with a fixed 56 or 62', () => {
    const files = ['app.css', 'control.css', ...readdirSync(join(HERE, 'panes')).filter(f => f.endsWith('.css')).map(f => 'panes/' + f)]
    for (const f of files) expect(noComments(read(f)), f).not.toMatch(/top: calc\((56|62)px \+ var\(--safe-top/)
  })
})
