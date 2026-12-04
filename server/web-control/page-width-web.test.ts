/**
 * Anand slide 12 (COS_priority_fixes.pdf, 2026-12-04), as Miles decided on the Dec 2 call (CALL_DECISIONS.md): "it should
 * take up everything". Each page picked its own width (Settings and Dictation 720 px, most panes 1100, Meetings, Sessions
 * and Speakers 1240, Memories 1240, Work 1400, the Meetings month 520), so COS cost ran the full width while the Meetings
 * month stopped at about 60 percent. Now every pane uses the main area's full width on the header's own edges, the month
 * fills it, and one variable, --page-max (none), can try the deck's 720 px for the one-column pages with one line.
 * These read the stylesheets; the widths below are worked out from their numbers. A picture checks them at each size.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const noComments = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '')
// Every stylesheet the page loads, found on disk, so a new one cannot escape the audit; index.html's own <style> too.
const FILES = [...readdirSync(HERE).filter(f => f.endsWith('.css')), ...['panes', 'memories'].flatMap(d => readdirSync(join(HERE, d)).filter(f => f.endsWith('.css')).map(f => d + '/' + f))].sort()
const CSS: Record<string, string> = Object.fromEntries(FILES.map(f => [f, noComments(read(f))]))
CSS['index.html'] = noComments([...read('index.html').matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map(m => m[1]).join('\n'))
const ALL = Object.values(CSS).join('\n')
// Second review: the :has() selector is its own rule (a browser without :has() drops a whole list that holds one).
const CAPPED = '#pane-settings, #pane-dictation, #pane-threads, #sessions-usage, #pane-speakers > .sp-voice, #pane-speakers > .sp-review'
const CAPPED_HAS = '#pane-meetings:not(:has(.split-side))'

/** Every [selector, declarations] pair in a stylesheet, media blocks included. */
function rules(css: string): Array<[string, string]> {
  return [...css.matchAll(/([^{};]+)\{([^{}]*)\}/g)].map(m => [m[1]!.trim(), m[2]!] as [string, string])
}
/** Every max-width declaration as [selector, value]: at-rule blocks are walked, their own preludes (a media query's
 *  max-width) are not declarations. */
function maxWidths(css: string): Array<[string, string]> {
  const out: Array<[string, string]> = []
  let depth = 0, from = 0
  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === '{') {
      const head = css.slice(from, i).replace(/\s+/g, ' ').trim()
      if (head.startsWith('@')) { depth++; from = i + 1; continue }
      const close = css.indexOf('}', i), body = css.slice(i + 1, close)
      for (const m of body.matchAll(/(?:^|;)\s*max-width\s*:\s*([^;]+)/g)) out.push([head, m[1]!.trim()])
      i = close; from = close + 1
    } else if (c === '}') { depth--; from = i + 1 }
  }
  return out
}
/** Every width declaration the audit reads, as [selector, property, value]: max-width and max-inline-size in any form,
 *  and width and inline-size (which only count when their value caps, see widthCap). */
function widthDecls(css: string): Array<[string, string, string]> {
  const out: Array<[string, string, string]> = []
  let from = 0
  for (let i = 0; i < css.length; i++) {
    const c = css[i]
    if (c === '{') {
      const head = css.slice(from, i).replace(/\s+/g, ' ').trim()
      if (head.startsWith('@')) { from = i + 1; continue }
      const close = css.indexOf('}', i), body = css.slice(i + 1, close)
      for (const m of body.matchAll(/(?:^|;)\s*(max-width|max-inline-size|width|inline-size)\s*:\s*([^;]+)/g)) out.push([head, m[1]!, m[2]!.trim()])
      i = close; from = close + 1
    } else if (c === '}') from = i + 1
  }
  return out
}
/** A width or inline-size that caps: a bare px length over 480, or min() or clamp() with a px argument. */
const widthCap = (v: string) => { const m = /^(\d+(?:\.\d+)?)px$/.exec(v); return m ? Number(m[1]) > 480 : /\b(min|clamp)\(/.test(v) && /\d(?:\.\d+)?px/.test(v) }
// The audit (QA review of slide 12, 2026-12-04): every max-width the page draws, each with why it may stay. A width cap
// on a page or a card is not on this list: it is gone, or it reads --page-max. '100%' and 'none' are guards, not caps.
// Round two: max-inline-size counts as max-width and has no entry today; a capping width is on WIDTH_ALLOW.
type Why = 'switch' | 'reading measure' | 'form width' | 'form page, held for Miles' | 'media size' | 'bubble' | 'share of a row' | 'overlay' | 'not a pane'
const ALLOW: Array<[file: string, selector: string, value: string, why: Why, reason: string]> = [
  ['control.css', CAPPED, 'var(--page-max)', 'switch', 'the one-column pages, none unless --page-max is set (slide 12)'],
  ['control.css', CAPPED_HAS, 'var(--page-max)', 'switch', 'the Meetings list without its Ask panel: the same switch, in its own rule because of :has()'],
  ['app.css', '.story', '62ch', 'reading measure', "Today's summary, about 69 characters a line"],
  ['control.css', '.cx-set-desc, .cx-set-blurb, .wk-fine', '68ch', 'reading measure', 'Settings and Work prose, about 68 characters'],
  ['panes/meetings.css', '.mt-doc', '760px', 'reading measure', "a meeting's notes (prose); beside the Ask panel the column is narrower than this"],
  ['panes/meetings.css', '.mt-lturn', '700px', 'reading measure', 'one live transcript turn'],
  ['panes/sessions.css', '.sx-how p', '680px', 'reading measure', 'Usage: how it is counted (prose)'],
  ['panes/sessions.css', '.sx-cost-head', '800px', 'reading measure', "COS cost's headline sentence, set in the display face"],
  ['panes/sessions.css', '.sx-work p', '760px', 'reading measure', 'COS cost: what the work was (prose)'],
  ['panes/sessions.css', '.sx-cost-foot > p', '760px', 'reading measure', 'COS cost: the fine print'],
  ['panes/speakers.css', '.sp-empty p', '400px', 'reading measure', "an empty list's one sentence"],
  ['memories/graph-explorer.css', '.cgx-state>div', '420px', 'reading measure', "the graph's empty or error sentence"],
  ['app.css', '.turn', '92%', 'bubble', 'a message bubble leaves the other side its gap'],
  ['control.css', '.cx-said-bubble', 'min(80%, 560px)', 'bubble', 'a said line in a reader'],
  ['panes/cos-chat.css', '.cc-bubble', 'min(80%, 560px)', 'bubble', 'your message in the COS thread'],
  ['panes/cos-chat.css', '.cc-sent-atts', 'min(80%, 560px)', 'bubble', 'the files under your message'],
  ['panes/cos-chat.css', '.cc-dfiles.mine', 'min(80%, 560px)', 'bubble', 'the files under your message'],
  ['panes/cos-chat.css', '.cc-card', '560px', 'bubble', "COS's answer card (none beside the open Duo's list)"],
  ['panes/cos-chat.css', '.rr-main', '560px', 'bubble', 'a reply card (none beside the open Duo\'s list)'],
  ['panes/sessions.css', '.sx-turns .turn.user', 'min(80%, 560px)', 'bubble', 'your turn in a session'],
  ['app.css', '.pane-head.with-ask .ask-bar', '400px', 'form width', "Today's Ask field beside its title, from 600 px"],
  ['app.css', '.pane-head.with-ask .ask-bar', '440px', 'form width', "Today's Ask field beside its title, desktop"],
  ['control.css', '.cx-search', '320px', 'form width', 'a search field (none under 600 px)'],
  ['control.css', '.cx-find .field', '260px', 'form width', "a reader's Find field"],
  ['panes/meetings.css', '.mt-search', '320px', 'form width', "Meetings' search field (none under 600 px)"],
  ['panes/meetings.css', '.mt-model-select', '320px', 'form width', "the Ask panel's model menu"],
  ['panes/meetings.css', '.mt-files', '520px', 'form width', "the Ask panel's Files row (Control's LiveMeetingFilesRow); the panel is 280 to 452 px"],
  ['panes/sessions.css', '.sx-select', '210px', 'form width', "Sessions' filter menus"],
  ['panes/sessions.css', '#sessions-recency', '128px', 'form width', 'the recency menu, folded'],
  ['panes/sessions.css', '.sx-search.sx-sort-in #sessions-sort', '112px', 'form width', 'the sort menu inside the search field'],
  ['panes/speakers.css', '#pane-speakers .sp-search', '280px', 'form width', "Speakers' search field (none under 600 px)"],
  ['panes/speakers.css', '.sp-naming .sp-field', '360px', 'form width', 'the name field'],
  ['panes/speakers.css', '.sp-opts', '360px', 'form width', 'the name choices under it'],
  ['panes/work.css', '.wk-filter-row', '720px', 'form width', "Work's search field and Filters button"],
  ['panes/work.css', '.wk-pick-wide select.field', '520px', 'form width', 'a wide menu in a form'],
  ['panes/work.css', '.wk-stage-lg', '200px', 'form width', 'the stage menu, large'],
  ['panes/work.css', '.wk-stage', '132px', 'form width', 'the stage menu on a card'],
  ['panes/work.css', '.wk-start, .wk-edit', '640px', 'form page, held for Miles', 'whole pages, Start work and Edit task, each with its own h1 (work.js renderStart and renderEdit); whether they go full width is his call'],
  ['panes/composer.css', ':is(form, div).cmp-shell > select.cmp-pick, :is(form, div).cmp-shell .cmp-row > select.cmp-pick', '40%', 'share of a row', "the reply box's menu"],
  ['control.css', '.cx-set-value', '55%', 'share of a row', "a Settings row's value beside its name"],
  ['app.css', '.pet-still', '220px', 'media size', 'the pet'],
  ['app.css', '.today-pet.in-bar > .pet-btn .pet-still', '30px', 'media size', 'the pet in the top bar'],
  ['app.css', '.pet-card-pet .pet-still', '44px', 'media size', "the pet in its card"],
  ['panes/sessions.css', '.up-chart', '540px', 'media size', "a plan's chart"],
  ['panes/cos-chat.css', '.cc-sent-name', '150px', 'media size', 'a file name on its chip, cut with an ellipsis'],
  ['panes/speakers.css', '.sp-clip', '220px', 'media size', "a clip's name, cut with an ellipsis"],
  ['app.css', '.toast', 'calc(100vw - 32px)', 'overlay', 'a toast'],
  ['app.css', 'html .toast', 'calc(100vw - 32px - var(--edge-left) - var(--edge-right))', 'overlay', 'a toast beside the rail'],
  ['app.css', 'html :is(#session-start-dialog, #attachment-image-dialog)', 'calc(100% - var(--edge-left) - var(--edge-right) - 1rem)', 'overlay', 'two dialogs'],
  ['app.css', '.sheet', '620px', 'overlay', 'the Ask sheet on a desk (none on a short touch screen)'],
  ['panes/memories.css', '.mm-modal', '680px', 'overlay', "Memories' dialog"],
  ['panes/sessions.css', '.sx-pop', 'min(320px, calc(100vw - 16px))', 'overlay', 'a popover'],
  ['panes/work.css', '.wk-menu', 'calc(100vw - 32px)', 'overlay', "a card's menu"],
  ['memories/graph-explorer.css', '.cgx-tip', '280px', 'overlay', "the graph's tooltip"],
  ['app.css', '.auth-card', '420px', 'not a pane', 'the sign-in card'],
  ['app.css', '.host-chip', '55vw', 'not a pane', "the phone top bar's Mac name"],
  ['index.html', '.fp-lost p', '360px', 'not a pane', "the first paint's fallback line"],
  ['index.html', '.auth-card', '420px', 'not a pane', 'the sign-in card before app.css'],
]
// Capping widths (width or inline-size with a px cap): [file, selector, property, value, reason]. Each is a box that floats
// over the page, not a page or a card in it.
const WIDTH_ALLOW: Array<[string, string, string, string, string]> = [
  ['app.css', '.pet-card', 'width', 'min(250px, calc(100vw - 32px))', "overlay: the pet's card under its top-bar button"],
  ['memories/graph-explorer.css', '.cgx-sheet-box', 'width', 'min(720px,100%)', "overlay: the graph explorer's sheet, over a dimmed backdrop"],
  ['panes/sessions.css', '.u-range-back.pop .u-range', 'width', 'min(380px, calc(100vw - 32px))', "overlay: Usage's date range popover"],
  ['panes/today-actions.css', '.ta-sheet', 'width', 'clamp(360px, 60vw, 480px)', "overlay: Today's session sheet"],
]
// Widths set from script: [file, value, how many, reason]. A new inline cap in any script fails here.
const SCRIPT_ALLOW: Array<[string, string, number, string]> = [
  ['panes/dictation.js', '420px', 1, "form width: the dictionary's search field"],
  ['panes/threads.js', '420px', 1, "form width: Threads' search field"],
  ['panes/preview.js', '22em', 1, 'reading measure: a preview table cell'],
  ['panes/reader-media.js', '180px', 1, 'media size: an image in a reader'],
  ['panes/reader-media.js', '560px', 1, "bubble: a file's row in a reader"],
  ['theme.js', '360px', 1, 'overlay: the fixed notice card'],
  ['theme.js', '560px', 1, 'not a pane: the page shown when the app could not load'],
]
const guard = (v: string) => v === '100%' || v === 'none'
function violations(css: Record<string, string>): string[] {
  const bad: string[] = []
  for (const [f, text] of Object.entries(css)) for (const [sel, prop, v] of widthDecls(text)) {
    if (prop === 'max-width' || prop === 'max-inline-size') {
      if (guard(v)) continue
      if (prop === 'max-width' && ALLOW.some(([af, as, av]) => af === f && as === sel && av === v)) continue
    } else {
      if (!widthCap(v)) continue
      if (WIDTH_ALLOW.some(([af, as, ap, av]) => af === f && as === sel && ap === prop && av === v)) continue
    }
    bad.push(`${f}: ${sel} { ${prop}: ${v} }`)
  }
  return bad
}
const SCRIPTS = [...readdirSync(HERE).filter(f => f.endsWith('.js')), ...['panes', 'memories'].flatMap(d => readdirSync(join(HERE, d)).filter(f => f.endsWith('.js') && !f.endsWith('.min.js')).map(f => d + '/' + f))]
const SCRIPT_TEXT: Record<string, string> = Object.fromEntries(SCRIPTS.map(f => [f, read(f)]))
/** max-width and max-inline-size written in a script's CSS text (a style attribute, a cssText, a style sheet string). */
function scriptWidths(texts: Record<string, string> = SCRIPT_TEXT): Record<string, string[]> {
  const out: Record<string, string[]> = {}
  for (const [f, t] of Object.entries(texts)) for (const m of t.matchAll(/(^|[^(\w-])(max-width|max-inline-size)\s*:\s*([^;'"}]+)/g)) (out[f] = out[f] || []).push((m[2] === 'max-width' ? '' : m[2] + ' ') + m[3]!.trim())
  return out
}
/** What a script may not do to a page's width: write style.maxWidth or maxInlineSize (any value), call setProperty with
 *  max-width or max-inline-size, set a style width over 480 px, or put a max width in CSS text that is not on SCRIPT_ALLOW. */
function scriptViolations(texts: Record<string, string> = SCRIPT_TEXT): string[] {
  const bad: string[] = []
  for (const [f, t] of Object.entries(texts)) {
    for (const m of t.matchAll(/\.style\s*(?:\.\s*(maxWidth|maxInlineSize)|\[\s*['"](maxWidth|maxInlineSize)['"]\s*\])\s*=(?!=)/g)) bad.push(`${f}: style.${m[1] || m[2]} =`)
    for (const m of t.matchAll(/setProperty\(\s*['"](max-width|max-inline-size)['"]/g)) bad.push(`${f}: setProperty('${m[1]}')`)
    for (const m of t.matchAll(/\.style\.(width|inlineSize)\s*=\s*['"](\d+(?:\.\d+)?)px['"]/g)) if (Number(m[2]) > 480) bad.push(`${f}: style.${m[1]} = ${m[2]}px`)
  }
  const got = scriptWidths(texts)
  for (const [f, vals] of Object.entries(got)) for (const v of new Set(vals)) {
    if (guard(v)) continue
    const entry = SCRIPT_ALLOW.find(([af, av]) => af === f && av === v)
    if (!entry || vals.filter(x => x === v).length !== entry[2]) bad.push(`${f}: max-width ${v} x${vals.filter(x => x === v).length}`)
  }
  return bad
}

describe('slide 12: every pane runs the full width of the main area', () => {
  it('the audit: every max-width the page draws is on the allow list with its reason, and the list has nothing stale', () => {
    expect(violations(CSS), 'a page or card width cap: remove it or read --page-max').toEqual([])
    for (const [f, sel, v] of ALLOW) expect(maxWidths(CSS[f] || '').some(([s, x]) => s === sel && x === v), `stale: ${f} ${sel} ${v}`).toBe(true)
    for (const e of ALLOW) expect(e[4].length, e[1]).toBeGreaterThan(3)
    for (const [f, sel, p, v, why] of WIDTH_ALLOW) {
      expect(widthDecls(CSS[f] || '').some(([s, x, y]) => s === sel && x === p && y === v), `stale: ${f} ${sel} ${p} ${v}`).toBe(true)
      expect(why).toMatch(/^overlay: /)
    }
    expect(ALLOW.find(e => e[1] === '.wk-start, .wk-edit')![3], 'two whole pages, held for Miles').toBe('form page, held for Miles')
  })
  it('the audit catches a cap in any form: the review\'s two, and Speakers\' three 980 px caps that were left', () => {
    for (const [f, add] of [['panes/work.css', '#pane-work > .cx { max-width: 720px; }'], ['panes/memories.css', '#pane-memories { max-width: min(100%, 900px); }'],
      ['panes/speakers.css', '.sp-card { padding: 14px 16px; max-width: 980px; }'], ['panes/speakers.css', '.sp-voice { max-width: 980px; }'],
      ['panes/speakers.css', '@media (min-width: 600px) { .sp-review { max-width: clamp(600px, 80%, 980px); } }'], ['app.css', '.pane { max-width: calc(100% - 40px); }']] as const) {
      expect(violations({ ...CSS, [f]: CSS[f] + '\n' + add }), add).toHaveLength(1)
    }
    // A media query's own max-width is not a declaration.
    expect(maxWidths('@media (max-width: 599px) { .x { color: red; } }')).toEqual([])
    expect(widthDecls('@media (max-width: 599px) { .x { color: red; } }')).toEqual([])
  })
  it('round two: max-inline-size in any form, and a width or inline-size that caps, fail the audit (the reviewer\'s two, and more)', () => {
    for (const [f, add] of [['panes/work.css', '#pane-work > .cx { max-inline-size: 720px; }'], ['panes/work.css', '#pane-work > .cx { width: min(100%, 720px); }'],
      ['panes/memories.css', '#pane-memories { max-inline-size: min(100%, 900px); }'], ['panes/speakers.css', '.sp-card { inline-size: clamp(300px, 80%, 980px); }'],
      ['control.css', '#pane-settings > .cx { width: 720px; }']] as const) {
      expect(violations({ ...CSS, [f]: CSS[f] + '\n' + add }), add).toHaveLength(1)
    }
    // Not caps: a small fixed width, a share, a calc off the full width, a guard.
    for (const ok of ['.x { width: 44px; }', '.x { width: 100%; }', '.x { inline-size: calc(100% - 32px); }', '.x { width: 55%; }', '.x { max-inline-size: 100%; }'])
      expect(violations({ ...CSS, 'app.css': CSS['app.css'] + '\n' + ok }), ok).toEqual([])
  })
  it('scripts set only the widths on their list; none writes a max width onto a page', () => {
    expect(scriptViolations()).toEqual([])
    const got = scriptWidths()
    for (const [f, v] of SCRIPT_ALLOW) expect((got[f] || []).includes(v), `stale: ${f} ${v}`).toBe(true)
  })
  it('round two: a script that caps a page fails, however it writes it (the reviewer\'s maxWidth, and the other ways)', () => {
    const w = SCRIPT_TEXT['panes/work.js']!
    for (const add of ['pane.style.maxWidth = "720px";', "pane.style['maxInlineSize'] = '720px';", "pane.style.setProperty('max-width', '720px');",
      "pane.style.cssText = 'max-inline-size:720px';", "pane.firstElementChild.style.cssText = 'padding:0;max-width:720px';", "pane.style.width = '720px';"]) {
      expect(scriptViolations({ ...SCRIPT_TEXT, 'panes/work.js': w + '\n' + add }).length, add).toBeGreaterThan(0)
    }
    // Reading a width is not writing one.
    expect(scriptViolations({ ...SCRIPT_TEXT, 'panes/work.js': w + '\nif (pane.style.maxWidth === "") {}' })).toEqual([])
  })
  it('the caps that were there are gone, by name (6.99.30\'s 720, the 760 px step\'s 1100 and 1240, Work 1400, Memories 1240, Speakers 980)', () => {
    for (const old of ['.pane { max-width: 880px; }', '.pane { max-width: 1100px; }', '.pane.wide { max-width: 1240px; }', '#pane-work { max-width: 1400px; }',
      '#pane-memories { max-width: 1240px; }', '#pane-settings, #pane-dictation { max-width: 720px; }', '.sp-voice { max-width: 980px; }', '.sp-review { max-width: 980px; }']) expect(ALL).not.toContain(old)
    expect(rules(CSS['panes/speakers.css']!).find(([s]) => s === '.sp-card')![1]).not.toMatch(/max-width/)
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
    // A Speakers voice or review has no tinted header (its head is plain), so there is no band to keep.
    expect(read('panes/speakers.js')).toContain('<div class="cx sp-voice" data-tint="speakers"><div class="sp-vhead">')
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
