/**
 * Anand slide 12 (COS_priority_fixes.pdf, 2026-12-04), as Miles decided on the Dec 2 call (CALL_DECISIONS.md): "it should
 * take up everything". Each page picked its own width (Settings and Dictation 720 px, most panes 1100, Meetings, Sessions
 * and Speakers 1240, Memories 1240, Work 1400, the Meetings month 520), so COS cost ran the full width while the Meetings
 * month stopped at about 60 percent. Now every pane uses the main area's full width on the header's own edges, the month
 * fills it, and one variable, --page-max (none), can try the deck's 720 px for the one-column pages with one line.
 * These read the stylesheets; the widths below are worked out from their numbers. A picture checks them at each size.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const FILES = ['app.css', 'control.css', 'amber.css', 'panes/cos-chat.css', 'panes/composer.css', 'panes/meetings.css', 'panes/memories.css',
  'panes/questions.css', 'panes/sessions.css', 'panes/speakers.css', 'panes/today-actions.css', 'panes/work.css']
const CSS: Record<string, string> = Object.fromEntries(FILES.map(f => [f, noComments(read(f))]))
const ALL = Object.values(CSS).join('\n')
// Second review: the :has() selector is its own rule (a browser without :has() drops a whole list that holds one).
const CAPPED = '#pane-settings, #pane-dictation, #pane-threads, #sessions-usage'
const CAPPED_HAS = '#pane-meetings:not(:has(.split-side))'

/** Every [selector, declarations] pair in a stylesheet, media blocks included. */
function rules(css: string): Array<[string, string]> {
  return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(m => [m[1]!.trim(), m[2]!] as [string, string])
}

describe('slide 12: every pane runs the full width of the main area', () => {
  it('no pane, by class or id, carries a width cap of its own any more', () => {
    for (const [f, css] of Object.entries(CSS)) for (const [sel, d] of rules(css)) {
      if (!/max-width:\s*\d+(px|rem|em|ch)/.test(d)) continue
      for (const part of sel.split(',').map(s => s.trim())) {
        expect(part, `${f}: ${sel} { ${d.trim()} }`).not.toMatch(/^(\.pane(\.[a-z-]+)*|#pane-[a-z]+)(:[^\s]+)?$/)
      }
    }
    // The ones there were, by name (6.99.30's 720, the 760 px step's 1100 and 1240, Work's 1400, Memories' 1240).
    for (const old of ['.pane { max-width: 880px; }', '.pane { max-width: 1100px; }', '.pane.wide { max-width: 1240px; }', '#pane-work { max-width: 1400px; }',
      '#pane-memories { max-width: 1240px; }', '#pane-settings, #pane-dictation { max-width: 720px; }']) expect(ALL).not.toContain(old)
  })
  it('the Meetings month fills the page: no 520 px cap', () => {
    const cal = rules(CSS['panes/meetings.css']!).find(([s]) => s === '.mt-cal')!
    expect(cal).toBeTruthy()
    expect(cal[1]).not.toMatch(/max-width/)
  })
  it('one switch: --page-max is none, set once, and only the one-column pages read it', () => {
    expect(ALL.match(/--page-max:/g)).toHaveLength(1)
    expect(CSS['app.css']).toContain(':root { --page-max: none; }')
    const uses = rules(ALL).filter(([, d]) => d.includes('var(--page-max)'))
    expect(uses.map(u => u[0])).toEqual([CAPPED, CAPPED_HAS])
    for (const u of uses) expect(u[1].trim()).toBe('max-width: var(--page-max);')
  })
  it('tried at 720 px, every capped page keeps its tinted header to the right edge (the slide 14 band)', () => {
    const band = rules(CSS['control.css']!).find(([s, d]) => /border-image:/.test(d) && s.includes('#pane-settings .cx-hero'))!
    expect(band).toBeTruthy()
    for (const id of ['#pane-settings', '#pane-dictation', '#pane-threads', '#pane-meetings']) expect(band[0].split(', '), id).toContain(id + ' .cx-hero')
    // Sessions' Usage and COS cost: the cap is on the box under the Sessions header, so that header is never capped.
    expect(read('index.html')).toMatch(/<header class="cx-hero sx-hero" id="sessions-hero"[\s\S]*?<div class="sx-usage hidden" id="sessions-usage">/)
  })
  it('the same left and right edges as the header: the bar and the workspace share the gutter from 600 px', () => {
    expect(CSS['control.css']).toContain('padding: var(--safe-top) calc(var(--gutter) + var(--safe-right)) 0 var(--gutter);')
    expect(CSS['app.css']).toContain('.workspace { padding: calc(var(--safe-top) + 22px) calc(var(--gutter) + var(--safe-right)) calc(var(--safe-bottom) + 40px) var(--gutter); --pin-top: calc(var(--safe-top) + 22px); }')   // + the fourth review's --pin-top
  })
})

describe('slide 12: the widths, from the stylesheets\' own numbers', () => {
  const app = CSS['app.css']!, ctl = CSS['control.css']!
  const rail = { icon: Number(/grid-template-columns: (\d+)px minmax\(0, 1fr\); min-height: 100dvh;/.exec(app)![1]), full: Number(/\.app-shell \{ grid-template-columns: (\d+)px minmax\(0, 1fr\); \}/.exec(ctl)![1]) }
  const gutter = { open: Number(/@media \(min-width: 600px\) \{\s*:root \{ --gutter: (\d+)px; \}/.exec(app)![1]), desk: Number(/@media \(min-width: 1100px\) and \(min-height: 721px\) \{\s*:root \{ --gutter: (\d+)px; \}/.exec(app)![1]) }
  const main = (w: number, h: number) => { const full = w >= 1100 && h >= 721; return w - (full ? rail.full : rail.icon) - 2 * (full ? gutter.desk : gutter.open) }
  it('the rails and gutters are the ones the report uses: 74 and 248 px, 24 and 40 px', () => {
    expect([rail.icon, rail.full, gutter.open, gutter.desk]).toEqual([74, 248, 24, 40])
  })
  it('a one-column page (Settings, Dictation, Threads, the Meetings month, COS cost) is 829 px at 951x539, 791 at 1119x787, 1112 at 1440x900', () => {
    expect([main(951, 539), main(1119, 787), main(1440, 900)]).toEqual([829, 791, 1112])
  })
})
