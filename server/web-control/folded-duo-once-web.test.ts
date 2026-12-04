/**
 * Anand slide 11 (2026-12-04 priority fixes; Miles, Dec 2: "I love that"): on the folded Duo the rail's foot repeated what
 * the page already had: Add task, Refresh and Filters on Work; Jump to latest, Full screen and Attach in the COS thread.
 * Each button once, where it is on every other screen. Work: Add task is "+ New task" beside the title, Refresh is the
 * pull (slide 18), "All work" and its how-to line go, Mentioned and "Open decisions and results" share one row, and the
 * rail's foot is empty, so the first task comes up the screen. Every action that left the foot is checked to be on the
 * page itself. Source checks and the table run against fakes; the 360 px is for a picture on the Duo.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(HERE, p), 'utf8')
const APP = read('app.js'), INDEX = read('index.html'), WORK = read('panes/work.js'), WORK_CSS = read('panes/work.css')
function slice(src: string, from: string, to: string) {
  const a = src.indexOf(from), b = src.indexOf(to, a + from.length)
  if (a < 0 || b < 0) throw new Error('marker moved: ' + (a < 0 ? from : to))
  return src.slice(a, b)
}
const fn = (name: string) => { const a = APP.indexOf('  function ' + name + '('); let i = APP.indexOf('{', a), d = 0; for (; i < APP.length; i++) { if (APP[i] === '{') d++; else if (APP[i] === '}' && --d === 0) break } return APP.slice(a, i + 1) }
const TABLE = slice(APP, '  var RAIL_TABLE = {', '  function railPaneKey(')

function paint(r: { pane: string; args: string[] }) {
  const el = (id: string) => ({ id, innerHTML: '', hidden: true })
  const ids: Record<string, any> = { 'rail-pane-acts': el('rail-pane-acts'), 'nav-pane-actions': el('nav-pane-actions') }
  const document = { querySelectorAll: (sel: string) => [{ sel, getClientRects: () => [1], click() {}, focus() {} }] }
  new Function('$', 'esc', 'SX', 'document', 'focusWhere', TABLE + fn('railPaneTarget') + fn('railPaneKey') + fn('railPaneButton') + fn('railPanePaint') + '\nrailPanePaint(arguments[5]);')(
    (id: string) => ids[id] ?? null, (s: unknown) => String(s), { view: 'sessions' }, document, () => true, r)
  return { rail: ids['rail-pane-acts'].innerHTML as string, bar: ids['nav-pane-actions'].innerHTML as string }
}

describe('the rail’s foot is empty on Work and in the COS thread (folded Duo)', () => {
  it('no copy of the page’s own buttons in the rail; the open Duo’s bar keeps Attach, Add task and Filters', () => {
    const work = paint({ pane: 'work', args: [] }), cos = paint({ pane: 'messages', args: ['cos'] })
    expect([work.rail, cos.rail]).toEqual(['', ''])
    expect(work.bar).toContain('aria-label="Add task"'); expect(work.bar).toContain('aria-label="Filters"')
    expect(cos.bar).toContain('aria-label="Attach a file"')
    expect(TABLE).not.toContain("focus: 'newest'"); expect(TABLE).not.toContain("focus: 'toggle'")
    expect(slice(APP, '  function railPanePaint(r) {', '\n  }\n')).toContain("(!bar && a.rail === false)")
  })
  it('the other panes keep theirs (Ask about this meeting, Ask the graph): only the slide’s two pages changed', () => {
    expect(paint({ pane: 'memories', args: [] }).rail).toContain('aria-label="Ask the graph"')
    expect(paint({ pane: 'meetings', args: ['quilt', '2026-11', 'x.md'] }).rail).toContain('aria-label="Ask about this meeting"')
  })
  it('every action that left the foot is on the page itself on the folded Duo', () => {
    // Work: Add task in its header, Filters beside Search, Refresh the pull (slide 18, the header's own icon).
    const hero = slice(WORK, '  function hero() {', '\n  }\n')
    expect(hero).toContain('data-wk="capture-toggle"')
    expect(hero).toContain('pg-refresh" data-wk="refresh"')
    expect(WORK).toContain('id="wk-filter-btn" data-wk="filters"')
    // The COS thread: Jump to latest and Full screen in its top bar while folded, the focus stack's Leave and newest in
    // focus mode, Attach in the reply box (the table's own target, the composer's file input).
    expect(INDEX).toContain('id="topbar-latest" data-focus="newest"')
    expect(INDEX).toContain('id="focus-enter" data-focus="enter"')
    expect(INDEX).toContain('<button type="button" class="focus-rc" data-focus="newest"')
    const sync = slice(APP, '  function focusSync() {', '\n  }\n')
    expect(sync).toContain("if (latest) latest.classList.toggle('hidden', !folded || on);")
    expect(sync).toContain("if (enter) enter.classList.toggle('hidden', !folded || on);")
    expect(read('panes/cos-chat.js')).toContain("clipHtml('data-cos-file'")
    // Back at the rail's foot is not a copy and stays (the lead: the two back buttons stay as they are).
    expect(INDEX).toContain('<button type="button" class="rail-back" id="rail-back" aria-label="Back" hidden>')
  })
})

describe('Work, Waiting on: its own button reads a list the page’s Refresh does not, so it is named for that (fourth review)', () => {
  it('the page’s Refresh reads the board and Intake; Waiting on’s button reads Waiting on (or Dropped) and says Check again', () => {
    expect(slice(WORK, '  function refreshAll() {', '\n  }\n')).toContain('return Promise.all([loadBoard(true), loadIntake(true)]);')
    expect(slice(WORK, '  function refreshAll() {', '\n  }\n')).not.toContain('loadWaiting')
    expect(WORK).toContain("case 'waiting-refresh': return loadWaiting();")
    // Round two: the accessible name starts with the visible words (WCAG label in name).
    expect(WORK).toContain('data-wk="waiting-refresh" aria-label="Check again, Waiting on">Check again</button>')
    expect(WORK).not.toContain('data-wk="waiting-refresh">Refresh</button>')
  })
})

describe('Work on the folded Duo', () => {
  const folded = slice(WORK_CSS, '@media (max-width: 599px) and (pointer: coarse) {\n  html.short-screen #pane-work .cx-hero', '\n}\n')
  it('Add task is "+ New task" beside the title there, and Add task everywhere else', () => {
    expect(slice(WORK, '  function hero() {', '\n  }\n')).toContain('<svg class="icon wk-new-plus" aria-hidden="true"><use href="#i-plus"/></svg><span class="wk-add-word">Add task</span><span class="wk-new-word">New task</span></button>')
    expect(WORK_CSS).toContain('.wk-new-plus, .wk-new-word { display: none; }')
    expect(folded).toContain('html.short-screen #pane-work .cx-hero { grid-template-columns: auto minmax(0, 1fr) auto; }')
    expect(folded).toContain('html.short-screen #pane-work .cx-hero > .cx-actions { grid-column: auto; align-self: start; }')
    expect(folded).toContain('html.short-screen .wk-add .wk-add-word { display: none; }')
    expect(folded).toContain('html.short-screen .wk-add .wk-new-word { display: inline; }')
  })
  it('"All work" and its how-to line give way; a domain or another scope keeps its heading', () => {
    const board = slice(WORK, '  function board() {', '\n  }\n')
    expect(board).toContain("'<div class=\"wk-board-head' + (!S.domain && S.scope === 'all' ? ' wk-board-all' : '') + '\">")
    expect(folded).toContain('html.short-screen .wk-board-head.wk-board-all { display: none; }')
  })
  it('Mentioned and "Open decisions and results" share one row, Mentioned first; an open Mentioned list takes the width', () => {
    expect(folded).toContain('html.short-screen section.wk-board { display: flex; flex-wrap: wrap; align-items: center; column-gap: 14px; }')
    expect(folded).toContain('html.short-screen section.wk-board > .wk-mentioned { flex: 0 0 auto; order: 1; }')
    expect(folded).toContain("html.short-screen section.wk-board > .wk-text-btn[data-tab='review'] { flex: 0 1 auto; order: 2; margin-bottom: 12px; }")
    expect(folded).toContain('html.short-screen section.wk-board > .wk-mentioned:has(.wk-mentioned-list) { flex-basis: 100%; }')
    expect(folded).toContain('html.short-screen section.wk-board > .wk-columns, html.short-screen section.wk-board > .wk-fine { order: 3; }')
  })
})
