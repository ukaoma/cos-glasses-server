/**
 * Anand slide 14 (COS_priority_fixes.pdf, 2026-12-04; agreed on the Dec 2 call): on the open Duo, Settings' and
 * Dictation's tinted header ended with their 720 px column (842 px) while the page ran to 936 px at 951 wide. The tint
 * runs edge to edge. Since slide 12 the column is --page-max (none, the full width), so the header meets the edge by
 * itself; control.css's border-image outset keeps the band to the edge whenever --page-max caps the page (720 px tried),
 * with the cards and the header's own content where the cap puts them. These read the stylesheet; that the band meets the
 * page's right edge, with no sideways scroll, at 951x539, 1119x787 and 1440x900 in light and dark is for a picture.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const CSS = readFileSync(join(HERE, 'control.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
// Anand slide 12 adds Threads and the Meetings list, the other pages --page-max caps when it is set.
const SEL = '#pane-settings .cx-hero, #pane-dictation .cx-hero, #pane-threads .cx-hero, #pane-meetings .cx-hero'

function band(): string {
  const i = CSS.indexOf(SEL + ' {')
  expect(i, 'the rule').toBeGreaterThan(-1)
  // It sits in a 600 px and up block: under 600 the column is narrower than 720 and the header already meets the edge.
  const open = CSS.lastIndexOf('@media', i)
  expect(CSS.slice(open, CSS.indexOf('{', open))).toBe('@media (min-width: 600px) ')
  expect(CSS.slice(CSS.indexOf('{', open) + 1, i).trim(), 'the first rule of its block').toBe('')
  return CSS.slice(i + SEL.length + 2, CSS.indexOf('}', i))
}
function hero(): string {
  const i = CSS.indexOf('.cx-hero {')
  return CSS.slice(i + 10, CSS.indexOf('}', i))
}

describe('slide 14: the tinted header runs to the page edge, at the full width and under any --page-max cap', () => {
  it('a border-image outset reaches past any page width to the right, and only to the right', () => {
    const m = /border-image:\s*linear-gradient\((.+)\)\s+(\d+) (\d+) (\d+) (\d+) \/ (\S+) (\S+) (\S+) (\S+) \/ (\S+) (\S+) (\S+) (\S+);/.exec(band())
    expect(m, band()).not.toBeNull()
    const [, , st, sr, sb, sl, wt, wr, wb, wl, ot, or, ob, ol] = m!
    expect([st, sr, sb, sl]).toEqual(['0', '1', '1', '0'])
    expect([ot, or, ob, ol], 'outset: right only').toEqual(['0', '100vw', '0', '0'])
    expect([wt, wr, wl], 'the right edge piece is exactly the outset; no top or left piece').toEqual(['0', '100vw', '0'])
    expect(wb, 'the bottom piece is the header\'s own 1 px border').toBe('1px')
    expect(/border-bottom:\s*1px solid/.test(hero())).toBe(true)
    expect(band(), 'no fill: the header still paints its own box').not.toMatch(/\bfill\b/)
  })
  it('the band is the header\'s own two colours: the hairline at the bottom, its tint above', () => {
    const src = /linear-gradient\(to top, (var\(--[a-z-]+\)) 1px, (color-mix\(.+\)) 1px\)/.exec(band())
    expect(src).not.toBeNull()
    const bg = /background:\s*(color-mix\([^;]+\));/.exec(hero())![1]
    const line = /border-bottom:\s*1px solid (var\(--[a-z-]+\));/.exec(hero())![1]
    expect(src![2], 'the tint matches .cx-hero\'s background').toBe(bg)
    expect(src![1], 'the hairline matches .cx-hero\'s border').toBe(line)
  })
  it('the column is --page-max (none: the full width), never a width of its own; the band is paint only', () => {
    const at = CSS.indexOf('#pane-settings, #pane-dictation')
    expect(at).toBeGreaterThan(-1)
    const rule = CSS.slice(CSS.indexOf('{', at) + 1, CSS.indexOf('}', at)).trim()
    expect(rule).toBe('max-width: var(--page-max);')
    // Every page whose header the band paints is one that reads --page-max.
    const capped = CSS.slice(at, CSS.indexOf('{', at)).split(',').map(x => x.trim())
    // The Meetings list reads the same switch from its own rule (a :has() selector is never in a list).
    if (CSS.includes('#pane-meetings:not(:has(.split-side)) { max-width: var(--page-max); }')) capped.push('#pane-meetings:not(:has(.split-side))')
    for (const h of SEL.split(', ')) expect(capped.some(c => c.startsWith(h.replace(' .cx-hero', ''))), h).toBe(true)
    const app = readFileSync(join(HERE, 'app.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(app).toContain(':root { --page-max: none; }')
    expect(band()).not.toMatch(/(^|;)\s*(width|max-width|margin|padding)[a-z-]*:/)
  })
})
