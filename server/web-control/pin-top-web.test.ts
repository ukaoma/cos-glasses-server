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
    const shown = [...CONTROL.matchAll(/\{ padding-top: 18px; --pin-top: calc\(44px \+ var\(--safe-top\) \+ 18px\); \}/g)]
    expect(shown).toHaveLength(2)   // both rules that draw the bar's 18 px
    expect(noComments(CONTROL)).not.toMatch(/\{ padding-top: 18px; \}/)
  })
  it('Messages’ chat and divider, and Meetings’ Ask panel and dividers, read it; with the bar the values are the old 56 and 62', () => {
    const chatTops = [...CHAT.matchAll(/top: (calc\(var\(--pin-top, calc\(62px \+ var\(--safe-top, 0px\)\)\) - 6px\))/g)]
    expect(chatTops).toHaveLength(2)
    expect([...MEET.matchAll(/top: var\(--pin-top, calc\(62px \+ var\(--safe-top, 0px\)\)\);/g)]).toHaveLength(3)
    // With the bar: 44 + 18 = 62, so the chat sits at 62 - 6 = 56 and Meetings at 62, as before; without it, at or above
    // the list's own top (22 - 6 and 22), so each starts where the list does.
    const pin = (bar: boolean) => (bar ? 44 + 18 : 22)
    expect([pin(true) - 6, pin(true), pin(false) - 6 <= pin(false), pin(false)]).toEqual([56, 62, true, 22])
  })
  it('no pinned top in the web CSS still assumes the bar with a fixed 56 or 62', () => {
    const files = ['app.css', 'control.css', ...readdirSync(join(HERE, 'panes')).filter(f => f.endsWith('.css')).map(f => 'panes/' + f)]
    for (const f of files) expect(noComments(read(f)), f).not.toMatch(/top: calc\((56|62)px \+ var\(--safe-top/)
  })
})
