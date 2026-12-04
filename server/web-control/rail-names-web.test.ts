/**
 * Anand slide 10 (COS_priority_fixes.pdf, 2026-12-04; Miles on the Dec 2 call: "I like this. It actually doesn't take up
 * that much more real estate"): the folded Duo's side rail had icons only while the open Duo's rail has a word under each
 * icon. Now every icon on the folded rail has its name under it, inside the same 44-point target, and the ten places still
 * fit his folded heights without the rail scrolling. These read app.css's folded rail block. They cannot see WebKit: how the
 * words look at 450x640 and 449x797, and that "Messages" and "Memories" stay inside the rail, are for a picture.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const CSS = read('app.css'), HTML = read('index.html')
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')

/** The folded rail's media block (app.css "the folded Duo's side rail"), comments out. */
function folded(): string {
  const a = CSS.indexOf("/* ── 7.0.29: the folded Duo's side rail")
  expect(a).toBeGreaterThan(-1)
  const mq = '@media (max-width: 599px) and (pointer: coarse) {'
  const i = CSS.indexOf(mq, a)
  expect(i).toBeGreaterThan(a)
  let depth = 0, j = CSS.indexOf('{', i)
  for (let k = j; k < CSS.length; k++) { if (CSS[k] === '{') depth++; else if (CSS[k] === '}' && --depth === 0) { j = k; break } }
  return noComments(CSS.slice(i + mq.length, j))
}
/** Every rule in the block as [selectors, declarations]. */
function rules(block: string): Array<[string[], string]> {
  return [...block.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1]!.split(',').map(s => s.trim()), m[2]!] as [string[], string])
}
/** The declarations of every rule in the block that names exactly this selector (in a list or alone). */
function decls(sel: string): string {
  const r = rules(folded()).filter(([s]) => s.includes(sel))
  expect(r.length, sel).toBeGreaterThan(0)
  return r.map(x => x[1]).join(';')
}
const px = (d: string, prop: string) => { const m = new RegExp('(?:^|[;\\s])' + prop + ':\\s*(-?[\\d.]+)px').exec(d); return m ? Number(m[1]) : NaN }

describe('slide 10: a word under every icon on the folded rail', () => {
  it('nothing in the folded block hides the names any more (the rail head and the server line stay hidden)', () => {
    for (const [sels, d] of rules(folded())) {
      if (!/display:\s*none/.test(d)) continue
      for (const s of sels) expect(s, 'a name is hidden by ' + s).not.toMatch(/\.rail-(text|label)\b/)
    }
    expect(decls('html.short-screen .rail-head')).toMatch(/display:\s*none/)
    expect(decls('html.short-screen .server-line')).toMatch(/display:\s*none/)
  })
  it('every pane button, Settings too, stacks its icon over its name, inside the same --rail-hit square', () => {
    const d = decls('html.short-screen .rail-btn')
    expect(rules(folded()).find(([s]) => s.includes('html.short-screen .rail-btn') && s.includes('html.short-screen .rail-settings'))).toBeTruthy()
    expect(d).toMatch(/display:\s*flex/)
    expect(d).toMatch(/flex-direction:\s*column/)
    expect(d).toMatch(/align-items:\s*center/)
    expect(d).toMatch(/justify-content:\s*center/)
    expect(d).toContain('width: var(--rail-hit, 52px); height: var(--rail-hit, 52px);')
    expect(d, 'no grid left over: two rows in a grid would spread the icon and the word apart').not.toMatch(/display:\s*grid/)
  })
  it('the name is 9 points on the glass at any Page Zoom: 9 px at 44, 10.6 at 52, and it never wraps', () => {
    const d = decls('html.short-screen .rail-label')
    const m = /font-size:\s*calc\(var\(--rail-hit, 52px\) \* (\d+) \/ (\d+)\)/.exec(d)
    expect(m).not.toBeNull()
    const k = Number(m![1]) / Number(m![2])
    expect(44 * k).toBeCloseTo(9, 5)
    expect(52 * k * 0.85, 'at 85 percent Page Zoom').toBeCloseTo(9, 1)
    expect(d).toMatch(/white-space:\s*nowrap/)
    expect(d).toMatch(/line-height:\s*1\b/)
    // The current pane's name is the heavier one, as drawn (Today in the slide).
    expect(decls("html.short-screen .rail-btn[aria-current='page'] .rail-label")).toMatch(/font-weight:\s*600/)
  })
  it('as drawn, no rule under Today on the folded rail', () => {
    expect(decls('html.short-screen .rail-sep')).toMatch(/display:\s*none/)
  })
  it('the dots follow the icon up to its top right corner', () => {
    expect(px(decls('html.short-screen .rail-btn .badge-dot'), 'top')).toBe(6)
    expect(px(decls('html.short-screen .rail-btn.hot::after'), 'top')).toBe(6)
    expect(px(decls('html.short-screen .rail-btn .inbox-dot'), 'top')).toBe(6)
    expect(px(decls('html.short-screen .rail-btn .inbox-count'), 'top')).toBe(2)
  })
})

describe('slide 10: the ten places fit his folded heights without the rail scrolling', () => {
  // The rail on Today at the folded Duo: its padding, ten --rail-hit buttons (no rule under Today), and the foot with
  // "0 running" and "0 need you" under its rule. Numbers are read from the block, so a taller button or a new gap fails.
  function todayRail(hit: number) {
    const rail = decls('html.short-screen .rail')
    const pad = /padding:\s*calc\(var\(--safe-top\) \+ (\d+)px\) var\(--safe-right\) calc\(var\(--safe-bottom\) \+ (\d+)px\) 0/.exec(rail)
    expect(pad).not.toBeNull()
    const places = [...HTML.slice(HTML.indexOf('<nav class="rail"'), HTML.indexOf('</nav>', HTML.indexOf('<nav class="rail"'))).matchAll(/data-pane="/g)].length
    expect(places).toBe(10)
    const acts = decls('html.short-screen .rail-acts'), rule = decls('html.short-screen .rail-acts::before')
    const counts = decls('html.short-screen .rail-counts:not([hidden])'), rc = decls('html.short-screen .rail-counts .rc'), b = decls('html.short-screen .rail-counts b')
    const font = (d: string) => { const m = /font:\s*\d+\s+([\d.]+)px\/([\d.]+)/.exec(d)!; return Number(m[1]) * Number(m[2]) }
    const countsPad = /padding:\s*(\d+)px 0 (\d+)px/.exec(counts)!
    const foot = px(acts, 'padding-top') + px(rule, 'height') + px(rule, 'margin-bottom') + px(acts, 'gap') +
      Number(countsPad[1]) + Number(countsPad[2]) + 2 * (font(b) + font(rc)) + px(counts, 'gap')
    const sep = decls('html.short-screen .rail-sep'), sepH = /display:\s*none/.test(sep) ? 0 : px(sep, 'height') + 2 * (/margin:\s*(\d+)px/.exec(sep) ? Number(/margin:\s*(\d+)px/.exec(sep)![1]) : 0)
    return Number(pad![1]) + places * hit + sepH + foot + Number(pad![2])
  }
  it('his Duo at Safari 85 percent (52 px targets): about 623 px, inside the 640 px folded tab and the 797 px Home Screen app', () => {
    const h = todayRail(52)
    expect(h).toBeLessThanOrEqual(640)
    expect(h).toBeGreaterThan(600)   // the sum is real: ten 52 px buttons and the foot
  })
  it('100 percent (44 px targets): about 543 px', () => {
    expect(todayRail(44)).toBeLessThanOrEqual(557)
  })
  it('Comet at 382x557 has no side rail: its screen reports 382x873, long side 2.29 times the short, over the 1.6 line', () => {
    const THEME = read('theme.js')
    expect(THEME).toContain('on = lo < 600 && hi / lo < 1.6;')
    expect(873 / 382).toBeGreaterThan(1.6)
  })
})
