/**
 * Anand slide 10 (COS_priority_fixes.pdf, 2026-12-04; Miles on the Dec 2 call: "I like this. It actually doesn't take up
 * that much more real estate"): the folded Duo's side rail had icons only while the open Duo's rail has a word under each
 * icon. Now every icon on the folded rail has its name under it, inside the same 44-point target. The rail's height is
 * worked out from the block's own numbers for each foot it can have (Today's counts; a reader's Back; Back and one action;
 * Back and two), at 52 and 44 px targets, with the insets as a parameter: all but Back and two actions fit the 640 px
 * folded tab; that one scrolls with its foot held. They cannot see WebKit: how the words look at 450x640 and 449x797, and
 * that "Messages" and "Memories" stay inside the rail, are for a picture.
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

describe('slide 10: the ten places and the foot fit his folded heights (review fix: every foot, insets, both zooms)', () => {
  // The folded rail is one flex column with no gap: its padding (plus the safe-area insets), ten --rail-hit buttons, the
  // rule under Today if drawn, then the foot: the open pane's actions under their rule (or Today's two numbers) and Back.
  // Every number is read from the block, so a taller button, a new gap or a bigger foot fails here.
  /** A height in the block at a given --rail-hit: var(--rail-hit, 52px), Npx, or calc(var(--rail-hit, 52px) + Npx). */
  function size(expr: string, hit: number): number {
    const e = expr.trim()
    if (e === 'var(--rail-hit, 52px)') return hit
    let m = /^(\d+(?:\.\d+)?)px$/.exec(e); if (m) return Number(m[1])
    m = /^calc\(var\(--rail-hit, 52px\) \+ (\d+(?:\.\d+)?)px\)$/.exec(e); if (m) return hit + Number(m[1])
    throw new Error('a height the rail test cannot read: ' + e)
  }
  const prop = (d: string, name: string) => { const m = new RegExp('(?:^|[;\\s])' + name + ':\\s*([^;]+);').exec(d); expect(m, name + ' in ' + d).not.toBeNull(); return m![1]!.trim() }
  type Foot = 'today' | 'back' | 'back+1' | 'back+2'
  function railHeight(foot: Foot, hit: number, insets: { top: number; bottom: number }) {
    const pad = /padding:\s*calc\(var\(--safe-top\) \+ (\d+)px\) var\(--safe-right\) calc\(var\(--safe-bottom\) \+ (\d+)px\) 0/.exec(decls('html.short-screen .rail'))
    expect(pad).not.toBeNull()
    const places = [...HTML.slice(HTML.indexOf('<nav class="rail"'), HTML.indexOf('</nav>', HTML.indexOf('<nav class="rail"'))).matchAll(/data-pane="/g)].length
    expect(places).toBe(10)
    const btn = rules(folded()).find(([sl]) => sl.includes('html.short-screen .rail-btn') && sl.includes('html.short-screen .rail-settings'))
    expect(btn).toBeTruthy()
    const button = size(prop(btn![1], 'height'), hit)
    const sep = decls('html.short-screen .rail-sep'), sepH = /display:\s*none/.test(sep) ? 0 : px(sep, 'height') + 2 * (/margin:\s*(\d+)px/.exec(sep) ? Number(/margin:\s*(\d+)px/.exec(sep)![1]) : 0)
    // The foot. Its rule (::before) is the grid's first item; the grid gap sits between each item.
    const acts = decls('html.short-screen .rail-acts'), rule = decls('html.short-screen .rail-acts::before')
    const gap = px(acts, 'gap'), head = px(acts, 'padding-top') + px(rule, 'height') + px(rule, 'margin-bottom')
    const act = size(prop(decls('html.short-screen .rail-act:not([hidden])'), 'height'), hit)
    const back = size(prop(decls('html.short-screen .rail-back:not([hidden])'), 'height'), hit)
    const backAfter = px(decls('html.short-screen .rail-acts:has(> :not([hidden])) ~ .rail-back:not([hidden])'), 'margin-top')
    let footH = 0
    if (foot === 'today') {
      const counts = decls('html.short-screen .rail-counts:not([hidden])'), rc = decls('html.short-screen .rail-counts .rc'), b = decls('html.short-screen .rail-counts b')
      const font = (d: string) => { const m = /font:\s*\d+\s+([\d.]+)px\/([\d.]+)/.exec(d)!; return Number(m[1]) * Number(m[2]) }
      const cp = /padding:\s*(\d+)px 0 (\d+)px/.exec(counts)!
      footH = head + gap + Number(cp[1]) + Number(cp[2]) + 2 * (font(b) + font(rc)) + px(counts, 'gap')   // no Back on Today
    } else {
      const n = foot === 'back' ? 0 : foot === 'back+1' ? 1 : 2
      footH = (n ? head + n * (gap + act) + backAfter : 0) + back   // Back alone: its margin-top is auto, 0 once the rail is full
    }
    return insets.top + Number(pad![1]) + places * button + sepH + footH + Number(pad![2]) + insets.bottom
  }
  const TAB = { top: 0, bottom: 0 }            // a Safari tab, folded: the browser's bars are outside the page
  const HOME = { top: 47, bottom: 34 }         // the Home Screen app: the insets his Duo reported (duo-build-a-web's page)
  const fits = (foot: Foot, hit: number, insets: { top: number; bottom: number }, h: number) => railHeight(foot, hit, insets) <= h
  it('the sums are real: 10 buttons and a foot, computed from the block (52 px, a tab)', () => {
    expect(railHeight('back', 52, TAB)).toBeGreaterThan(10 * 52 + 52)
    expect(railHeight('back+1', 52, TAB)).toBeGreaterThan(railHeight('back', 52, TAB) + 52)
    expect(railHeight('today', 52, HOME) - railHeight('today', 52, TAB)).toBe(81)
  })
  it('Today, a reader with Back, and a reader with Back and one action fit the 640 px folded tab at 52 px targets (85 percent) and at 44', () => {
    for (const hit of [52, 44]) for (const foot of ['today', 'back', 'back+1'] as Foot[]) expect(fits(foot, hit, TAB, 640), `${foot} at ${hit}: ${railHeight(foot, hit, TAB)} px`).toBe(true)
  })
  it('every foot, two actions too, fits the 797 px Home Screen app with its insets, at 52 and 44', () => {
    for (const hit of [52, 44]) for (const foot of ['today', 'back', 'back+1', 'back+2'] as Foot[]) expect(fits(foot, hit, HOME, 797), `${foot} at ${hit}: ${railHeight(foot, hit, HOME)} px`).toBe(true)
  })
  it('at 100 percent the folded tab is 544 px (640 x 0.85): Today, Back, and Back with one action still fit at 44 px targets', () => {
    for (const foot of ['today', 'back', 'back+1'] as Foot[]) expect(fits(foot, 44, TAB, 544), `${foot}: ${railHeight(foot, 44, TAB)} px`).toBe(true)
  })
  it('a session reader with Jump to latest, Attach and Back cannot fit 640 at 52 px targets: the rail scrolls and its foot stays at the bottom', () => {
    expect(railHeight('back+2', 52, TAB)).toBeGreaterThan(640)
    const rail = decls('html.short-screen .rail')
    expect(rail).toMatch(/overflow-y:\s*auto/)
    expect(decls('html.short-screen .rail-acts')).toMatch(/position:\s*sticky; bottom: 0/)
    expect(decls('html.short-screen .rail-back:not([hidden])')).toMatch(/position:\s*sticky; bottom: 0/)
    // The actions stick right on top of Back: their offset is Back's height plus the gap Back keeps under them.
    const off = /bottom:\s*calc\(var\(--rail-hit, 52px\) \+ (\d+)px\)/.exec(decls('html.short-screen .rail-acts:has(~ .rail-back:not([hidden]))'))
    expect(off).not.toBeNull()
    expect(Number(off![1])).toBe(px(decls('html.short-screen .rail-acts:has(> :not([hidden])) ~ .rail-back:not([hidden])'), 'margin-top'))
  })
  it('no target got smaller to fit: pane buttons, actions and Back are each a --rail-hit square (44 points at any Page Zoom)', () => {
    expect(decls('html.short-screen .rail-btn')).toContain('width: var(--rail-hit, 52px); height: var(--rail-hit, 52px);')
    expect(decls('html.short-screen .rail-act:not([hidden])')).toContain('width: var(--rail-hit, 52px); height: var(--rail-hit, 52px);')
    expect(decls('html.short-screen .rail-back:not([hidden])')).toContain('width: var(--rail-hit, 52px); height: var(--rail-hit, 52px);')
  })
  it('Comet at 382x557 has no side rail: its screen reports 382x873, long side 2.29 times the short, over the 1.6 line', () => {
    const THEME = read('theme.js')
    expect(THEME).toContain('on = lo < 600 && hi / lo < 1.6;')
    expect(873 / 382).toBeGreaterThan(1.6)
  })
})
