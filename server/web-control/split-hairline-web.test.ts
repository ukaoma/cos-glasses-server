/**
 * Anand slide 13 (COS_priority_fixes.pdf, 2026-12-04): on the open Duo, Messages and Memories split into two panes with a
 * grab bar floating in the gap. The drawn fix: a fixed list, one hairline you drag, the full height, and the rest for the
 * detail. On the Dec 2 call Miles asked for it on every split ("make that consistent on all of those three column
 * layouts ... do a full audit"), so every divider on the page draws the same hairline: Sessions (its own .sx-handle), and
 * the shared .split-handle in Memories, Messages, a meeting's Ask panel (notes and live) and a Work card's side panel.
 * The drag, the keyboard and the saved width are the one splitKit (split-panes-web, duo-tables-web pin them); these read
 * the stylesheets. How the line looks at 951x539, 1119x787 and 1440x900 is for a picture.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const APPCSS = noComments(read('app.css')), SXCSS = noComments(read('panes/sessions.css')), CHAT = noComments(read('panes/cos-chat.css'))
const MEMCSS = noComments(read('panes/memories.css')), MTCSS = noComments(read('panes/meetings.css')), WKCSS = noComments(read('panes/work.css'))
const APP = read('app.js')

/** The declarations of the rule whose selector list is exactly `sel` (first match). */
function rule(css: string, sel: string): string {
  const i = css.indexOf(sel + ' {')
  expect(i, sel).toBeGreaterThan(-1)
  return css.slice(i + sel.length + 2, css.indexOf('}', i))
}
function hairline(d: string, where: string) {
  expect(d, where + ': one 1 px line').toMatch(/(^|;)\s*width:\s*1px/)
  expect(d, where + ': the divider\'s full height').toMatch(/align-self:\s*stretch/)
  expect(d, where + ': no grab bar height').not.toMatch(/(^|;)\s*height:/)
  expect(d, where + ': no rounded pill').not.toMatch(/border-radius/)
  expect(d, where + ': a theme token').toMatch(/background:\s*var\(--panel-border\)/)
}

describe('slide 13: one hairline, the full height, on every divider', () => {
  it('the shared divider (Memories, Messages, Meetings, Work) is a 1 px line that stretches, not a 4x36 grab bar', () => {
    hairline(rule(APPCSS, '.split-handle::after'), '.split-handle')
    const held = rule(APPCSS, '.split-handle:hover::after, .split-handle:focus-visible::after, .split-dragging > .split-handle::after')
    expect(held).toMatch(/background:\s*var\(--accent\)/)
    expect(held, 'held, it only takes the accent: no taller bar').not.toMatch(/height/)
  })
  it('the Sessions divider draws the same line', () => {
    const wide = SXCSS.slice(SXCSS.indexOf('@media (min-width: 760px) {\n  .split.sx-split'))
    hairline(rule(wide, '.sx-handle::after'), '.sx-handle')
    const held = rule(wide, '.sx-handle:hover::after, .sx-handle:focus-visible::after, .sx-dragging .sx-handle::after')
    expect(held).toMatch(/background:\s*var\(--accent\)/)
    expect(held).not.toMatch(/height/)
  })
  it('each divider is a flex box where it shows, so its line stretches the divider\'s full height', () => {
    for (const [css, sel] of [[MEMCSS, '.split.mm-split > .split-handle'], [CHAT, '.msg-split > .split-handle'], [MTCSS, '.mt-detail .mt-dbody.split-side > .split-handle'],
      [MTCSS, '.mt-lgrid.split-side > .split-handle'], [WKCSS, '.wk-detail.split-side > .split-handle']] as const) expect(rule(css, sel), sel).toMatch(/display:\s*flex/)
    expect(rule(SXCSS.slice(SXCSS.indexOf('@media (min-width: 760px) {\n  .split.sx-split')), '.sx-handle')).toMatch(/display:\s*flex/)
    // The shared divider centres its line across the gap.
    expect(rule(APPCSS, '.split-handle')).toMatch(/justify-content:\s*center/)
  })
  it('the reduced-motion rules still stop the line\'s colour change', () => {
    expect(APPCSS).toContain('@media (prefers-reduced-motion: reduce) { .split-handle::after { transition: none; } }')
    expect(SXCSS).toContain('@media (prefers-reduced-motion: reduce) { .sx-handle::after { transition: none; } }')
  })
})

describe('slide 13: a fixed list, the rest for the detail', () => {
  it('Messages: the list is a fixed 340 px until dragged (it was 40 percent of the split), the width the Sessions list keeps', () => {
    const at = CHAT.indexOf('@media (min-width: 860px) {')
    const d = rule(CHAT.slice(at), '.msg-split')
    expect(d).toContain('grid-template-columns: clamp(240px, var(--split-list-share, 340px), calc(100% - 344px)) 24px minmax(0, 1fr);')
    expect(d).not.toMatch(/var\(--split-list-share, \d+%\)/)
    expect(SXCSS).toMatch(/\.split\.sx-split \{ grid-template-columns: minmax\(260px, 340px\) 18px minmax\(0, 1fr\);/)
  })
  it('Memories keeps its 240 px index, as drawn; a saved width (a share the kit sets inline) still wins in every pane', () => {
    expect(MEMCSS).toContain('.split.mm-split { grid-template-columns: 240px 18px minmax(0, 1fr); column-gap: 0; }')
    expect(MEMCSS).toContain('.split.mm-split.split-sized { grid-template-columns: clamp(240px, var(--split-list-share, 30%), calc(100% - 398px)) 18px minmax(0, 1fr); }')
    expect(SXCSS).toContain('.split.sx-split.sx-sized { grid-template-columns: clamp(240px, var(--sx-list-share, 30%), calc(100% - 398px)) 18px minmax(0, 1fr); }')
    // The kit still writes the share it saved before this change, under the same keys.
    expect(APP).toContain("if (share != null) split.style.setProperty(VAR, share.toFixed(2) + '%'); else split.style.removeProperty(VAR);")
    expect(APP).toContain("var SX_SPLIT_KEY = 'cos_web_sessions_split'")
  })
  it('the line is still a focusable separator the arrow keys move', () => {
    expect(APP).toContain('\'<div class="split-handle" role="separator" aria-orientation="vertical" aria-controls="\'')
    expect(APP).toContain("'\" tabindex=\"0\" title=\"Drag to resize. Double-tap or double-click to reset.\"'")
    expect(APP).toContain("var to = e.key === 'ArrowLeft' ? w + left * step : e.key === 'ArrowRight' ? w - left * step : e.key === 'Home' ? (END ? b.max : b.min) : e.key === 'End' ? (END ? b.min : b.max) : null;")
  })
})
