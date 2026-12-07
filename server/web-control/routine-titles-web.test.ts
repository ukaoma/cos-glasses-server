/**
 * Anand slide 7 (2026-12-04, Miles on the Dec 2 call: "I like this, it's more streamlined"): a routine's message is not
 * titled with its whole request. The COS thread drew "Asked in Messages: “Morning brief for Anand. Friday, November 27,
 * 2026, 07:00 A…” #7", three lines repeating the date the day line above it shows; Messages' Recent row used the same
 * request as its title. Now both show the routine's name and what the run found, and a failed run says so.
 * Display only, from what the Mac already keeps (the routines' run records, matched by era and number); nothing stored
 * is rewritten. Runs the real panes/cos-chat.js in a vm, and panes/messages.js's own row code sliced out of the file.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const CHAT = readFileSync(join(HERE, 'panes', 'cos-chat.js'), 'utf8')
const MSG = readFileSync(join(HERE, 'panes', 'messages.js'), 'utf8')
const flush = async (n = 16) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }
const HT = '/api/cos-thread/history?limit=40&timeline=1'
const BRIEF_RUNS = '/api/routines/morning-brief/runs?limit=30'
const SKILL_RUNS = '/api/routines/runs?limit=30'
const ROUTINES = { protocolVersion: 1, routines: [{ id: 'morning-brief', kind: 'morning-brief', name: 'Morning brief', enabled: true }, { id: 'routine-0123456789', kind: 'skill', name: 'Weekly planner', enabled: true }] }

type Call = { path: string; opts?: { method?: string; body?: unknown } }
/** `fake`: the page's timers and clock are the test's (vi fake timers), its timers are tracked, and visibility can change. */
function load(answers: Record<string, unknown | ((p: string) => unknown)>, o: { fake?: boolean } = {}) {
  const calls: Call[] = [], toasts: string[] = []
  const live = new Map<unknown, string>(), listeners: Record<string, Array<() => void>> = {}, routeHooks: Array<(r: unknown) => void> = []
  const W: Record<string, unknown> = {
    $: () => null, esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), toast: (m: string) => { toasts.push(m) }, autoGrow: () => {},
    md: (s: unknown) => '<p>' + String(s) + '</p>', structureLensAnswer: (s: string) => s, skeletonRows: () => '<sk>',
    toDate: (s: string) => { const d = new Date(s); return isNaN(d.getTime()) ? null : d }, readStore: () => ({}), writeStore: () => {},
    parseRoute: () => ({ pane: 'messages', args: ['cos'] }), go: () => {}, clock: (d: Date) => d.toISOString(), onRoute: (fn: (r: unknown) => void) => { routeHooks.push(fn) },
    api: (path: string, opts?: Call['opts']) => {
      calls.push({ path, opts })
      const a = answers[path]
      const v = typeof a === 'function' ? (a as (p: string) => unknown)(path) : a
      return v instanceof Error ? Promise.reject(v) : Promise.resolve(v ?? {})
    },
  }
  const feed: any = { innerHTML: '', scrollTop: 0, clientHeight: 500, scrollHeight: 0, hasAttribute: (a: string) => a === 'data-cos-feed',
    getBoundingClientRect() { return { top: 0, bottom: 0 } }, contains: () => false, querySelectorAll: () => [], querySelector: () => null }
  const chatEl: any = { offsetParent: {}, getAttribute: () => 'drop-thread-only' }
  const host: any = { querySelector: (sel: string) => (sel === '[data-cos-feed]' ? feed : sel === '[data-cos-chat]' ? chatEl : null), innerHTML: '' }
  const window: any = { COSWeb: W, matchMedia: () => ({ matches: false, addEventListener: () => {} }), scrollTo: () => {}, scrollBy: () => {}, addEventListener: () => {},
    localStorage: { getItem: () => null, setItem: () => {} } }
  const document: any = { addEventListener: (t: string, fn: () => void) => { (listeners[t] ??= []).push(fn) }, querySelectorAll: () => [], querySelector: () => null, getElementById: () => null, activeElement: null, hidden: false,
    body: { scrollHeight: 0 }, scrollingElement: { scrollHeight: 2000, clientHeight: 800, scrollTop: 0 }, createElement: () => ({ setAttribute() {}, classList: { add() {} } }) }
  const fakeSet = (fn: () => void, ms: number) => { const id = setTimeout(() => { live.delete(id); fn() }, ms); live.set(id, fn.name || 'anonymous'); return id }
  const fakeClear = (id: unknown) => { live.delete(id); clearTimeout(id as ReturnType<typeof setTimeout>) }
  const ctx = vm.createContext({ window, document, setTimeout: o.fake ? fakeSet : (fn: () => void) => setTimeout(fn, 0), clearTimeout: o.fake ? fakeClear : clearTimeout, setInterval: () => 0, clearInterval: () => {},
    console, Date, JSON, Math, Promise, localStorage: window.localStorage, crypto: globalThis.crypto })
  vm.runInContext(CHAT, ctx)
  const chat = W.cosChat as any
  chat._state.caps = { dropIt: true, jobs: true, steer: false, thread: true, history: true, threadOnly: true, timeline: true, dropFiles: 0 }
  chat._state.host = host; chat._state.items = []; chat._state.feedState = 'ready'
  const tap = (what: string, attrs: Record<string, string> = {}) => chat.onClick({ getAttribute: (a: string) => (a === 'data-cos' ? what : attrs[a] ?? null), closest: () => null })
  /** The routines' timers alive now (the page's one timer is rtFire). */
  const rtTimers = () => [...live.values()].filter(n => n === 'rtFire').length
  const setHidden = (hidden: boolean) => { document.hidden = hidden; (listeners.visibilitychange || []).forEach(fn => fn()) }
  /** A route change as app.js runs it: after the pane has drawn, every onRoute hook. `onScreen`: the chat is in the page. */
  const route = (pane: string, args: string[], onScreen: boolean) => { chatEl.offsetParent = onScreen ? {} : null; routeHooks.forEach(fn => fn({ pane, args })) }
  return { chat, feed, calls, toasts, tap, W, RT: W.routineTitles as any, rtTimers, setHidden, route }
}
const words = (html: string) => html.replace(/<[^>]+>/g, ' ').replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/[ \s]+/g, ' ').trim()
const page = (entries: unknown[], older: string | null = null) => ({ protocol: 1, entries, older, newest: 'c3.1.0.1.0', more: false, updated: [] })
const local = (y: number, mo: number, d: number, h: number, mi = 0) => new Date(y, mo - 1, d, h, mi)
const iso = (d: Date) => d.toISOString()
const REQUEST = (d: string) => 'Morning brief for Anand. ' + d + ', 07:00 America/Chicago.\n\nThis is the start-of-day brief that waits in the COS Glasses inbox before the wearer opens it.'
/** The message note the timeline keeps for a numbered turn: the question's first 60 characters, its number and era. */
const msgNote = (id: string, when: Date, no: number, line = 'Morning brief for Anand. Friday, November 27, 2026, 07:00 A…') =>
  ({ id: 'b:' + id.padEnd(20, '0'), at: iso(when), kind: 'message', line, ref: { type: 'message', no, era: 'E1' } })
const briefRun = (o: Record<string, unknown>) => ({ id: 'run-' + String(o.globalMsgNum ?? 'x'), day: '2026-11-27', trigger: 'scheduled', attempt: 1, clientJobId: 'c', generation: 1, sessionId: 's', messageEra: 'E1', ...o })
/** A run's preview exactly as both schedulers cut it (lib/morning-brief-scheduler.ts listRuns, lib/routines-scheduler.ts
 *  listRuns): whitespace folded, trimmed, the first 120 characters. Pinned to their source below. */
const serverPreview = (answer: string) => answer.replace(/\s+/g, ' ').trim().slice(0, 120)
const BRIEF = 'CALENDAR\nNo meetings today.\nFROM RECENT MEETINGS\nNothing decision-grade.\nDUE\nNothing due this week.\nOrder your energy: protect the morning.'

describe('slide 7: the rule that turns an answer into its finding (no model, bounded)', () => {
  const RT = load({}).RT
  const nov27 = iso(local(2026, 11, 27, 7, 3))
  it('the first line that is not a section label', () => {
    expect(RT.finding(BRIEF, 'Morning brief', nov27)).toBe('No meetings today.')
    expect(RT.finding('CALENDAR\n9:00 AM Standup with Graham\n11:00 AM Pricing review', 'Morning brief', nov27)).toBe('9:00 AM Standup with Graham')
  })
  it('a preview with its line breaks folded away: the leading label goes and the next label ends the line', () => {
    expect(RT.finding('CALENDAR No meetings today. FROM RECENT MEETINGS Nothing decision-grade. DUE Nothing', 'Morning brief', nov27)).toBe('No meetings today.')
    expect(RT.finding('WAITING ON YOU Silas asked for the Q4 numbers. DUE Invoice', 'Morning brief', nov27)).toBe('Silas asked for the Q4 numbers.')
  })
  it('a heading that repeats the routine\'s name, who it is for and the day the row shows says nothing, so the next line is used', () => {
    expect(RT.finding('Morning brief for Anand, Friday, November 27\nNo meetings, nothing due, nobody waiting on you.', 'Morning brief', nov27)).toBe('No meetings, nothing due, nobody waiting on you.')
    expect(RT.finding('## Morning brief: Fri Nov 27, 2026, 07:00 America/Chicago\n\nTwo tasks due.', 'Morning brief', nov27)).toBe('Two tasks due.')
  })
  it('the date is stripped only where it opens a line, and only the row\'s own day', () => {
    expect(RT.finding('Friday, November 27, 2026: three meetings, the first at 9.', 'Morning brief', nov27)).toBe('three meetings, the first at 9.')
    expect(RT.finding('2026-11-27 Two tasks due.', 'Morning brief', nov27)).toBe('Two tasks due.')
    expect(RT.finding('Friday, November 27 at 7:00 AM: two meetings.', 'Morning brief', nov27)).toBe('two meetings.')
    expect(RT.finding('The invoice is due Friday, November 27.', 'Morning brief', nov27)).toBe('The invoice is due Friday, November 27.')
    expect(RT.finding('Saturday, November 28: the summit.', 'Morning brief', nov27)).toBe('Saturday, November 28: the summit.')
  })
  it('an "unavailable" line gives way to a real one, and is used only when nothing else is there', () => {
    expect(RT.finding('Calendar: unavailable (no calendar connector)\nTwo tasks due today.', 'Morning brief', nov27)).toBe('Two tasks due today.')
    expect(RT.finding('Calendar: unavailable (no calendar connector)', 'Morning brief', nov27)).toBe('Calendar: unavailable (no calendar connector)')
  })
  it('a skill routine\'s own heading is its finding when it says more than its name; Markdown marks are not words', () => {
    expect(RT.finding('# Weekly planner\n## Three priorities for the week', 'Weekly planner', nov27)).toBe('Three priorities for the week')
    expect(RT.finding('- **Two** overdue [invoices](https://example.com/x)', 'Weekly planner', nov27)).toBe('Two overdue invoices')
  })
  it('bounded: one line of at most 120 characters, cut at a word with an ellipsis', () => {
    const long = 'Overdue: ' + 'the vendor contract renewal for the Austin office '.repeat(6)
    const out = RT.finding(long, 'Morning brief', nov27)
    expect(out.length).toBeLessThanOrEqual(120)
    expect(out.endsWith('…')).toBe(true)
    expect(out).not.toMatch(/\s…$/)
  })
  it('nothing but labels finds nothing', () => {
    expect(RT.finding('CALENDAR\nDUE\n', 'Morning brief', nov27)).toBe('')
    expect(RT.finding('', 'Morning brief', nov27)).toBe('')
  })
})

describe('slide 7: Messages\' Recent rows (panes/messages.js)', () => {
  const slice = (s: string, a: string, b: string) => { const i = s.indexOf(a), j = s.indexOf(b, i); expect(i).toBeGreaterThan(-1); expect(j).toBeGreaterThan(i); return s.slice(i, j) }
  const esc = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const HELPERS = slice(MSG, '  function toDate(v) {', '  // ── archive topic and matches')
  const ROW = slice(MSG, '  function recentRowHtml(t, i) {', '  // The pinned COS chat')
  const kitFor = (W: Record<string, unknown>) => new Function('W', 'esc', HELPERS + ROW + '\nreturn { recentRowHtml: recentRowHtml, matches: matches };')(W, esc) as {
    recentRowHtml: (t: Record<string, unknown>, i: number) => string, matches: (t: Record<string, unknown>, q: string) => boolean }
  const h = load({})
  const kit = kitFor({ plural: (n: number, a: string, b: string) => (n === 1 ? a : b), routineTitles: h.RT })
  const title = (html: string) => /<span class="cx-row-title">([^<]*)<\/span>/.exec(html)![1]
  const preview = (html: string) => /<span class="cx-row-sub">([^<]*)<\/span>/.exec(html)?.[1] ?? ''
  const when = local(2026, 11, 27, 7, 3).getTime()
  const brief = (o: Record<string, unknown> = {}) => ({ query: REQUEST('Friday, November 27, 2026'), text: BRIEF, timestamp: when, queryTimestamp: when - 180000, no: 7, origin: 'routine', originId: 'morning-brief', ...o })
  it('the morning brief is titled "Morning brief", with what it found under it', () => {
    const html = kit.recentRowHtml(brief(), 0)
    expect(title(html)).toBe('Morning brief')
    expect(preview(html)).toBe('No meetings today.')
    expect(html, 'the request and its date are gone').not.toContain('Morning brief for Anand')
    expect(html).not.toContain('November 27')
    expect(html, 'the number and the Routine tag stay').toContain('<span class="cx-num">#7</span>')
    expect(html).toContain('>Routine</span>')
  })
  it('an empty run says so', () => {
    expect(preview(kit.recentRowHtml(brief({ text: '  ' }), 0))).toBe('This run came back empty.')
  })
  it('a skill routine is titled with its own name (its request names it when the routine list has not been read)', () => {
    const q = 'Scheduled COS routine "Weekly planner" for 2026-11-27 (on schedule).\nRun the /weekly-planner skill from this COS workspace and give Anand its result.'
    const html = kit.recentRowHtml({ query: q, text: 'Weekly planner\nThree priorities this week.', timestamp: when, no: 9, origin: 'routine', originId: 'routine-0123456789' }, 0)
    expect(title(html)).toBe('Weekly planner')
    expect(preview(html)).toBe('Three priorities this week.')
  })
  it('a row no routine made keeps its own title and preview, as before', () => {
    const html = kit.recentRowHtml({ query: 'How is traffic on 183?', text: 'Clear both ways.', timestamp: when, no: 12 }, 0)
    expect(title(html)).toBe('How is traffic on 183?')
    expect(preview(html)).toBe('Clear both ways.')
    // A page without the shared rule (an older cos-chat.js) draws a routine row as before.
    const old = kitFor({ plural: (n: number, a: string, b: string) => (n === 1 ? a : b) })
    expect(title(old.recentRowHtml(brief(), 0))).toBe(esc(REQUEST('Friday, November 27, 2026').replace(/\s+/g, ' ').trim()))
  })
  it('search finds a routine\'s row by its name', () => {
    expect(kit.matches(brief({ query: 'x', text: 'y' }), 'morning brief')).toBe(true)
    expect(kit.matches({ query: 'x', text: 'y' }, 'morning brief')).toBe(false)
  })
})

describe('slide 7: the COS thread', () => {
  const nov27 = local(2026, 11, 27, 7, 0)
  const done = briefRun({ globalMsgNum: 7, firedAt: iso(nov27), status: 'completed', completedAt: iso(local(2026, 11, 27, 7, 3)), preview: serverPreview(BRIEF) })
  const open = async (entries: unknown[], runs: unknown[], extra: Record<string, unknown> = {}) => {
    const h = load({ [HT]: page(entries), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES, [BRIEF_RUNS]: { runs }, [SKILL_RUNS]: { runs: [] }, ...extra })
    h.chat._loadHistory(); await flush()
    return h
  }
  it('a brief that ran reads as its name, what it found, Open #7 and the time it finished', async () => {
    const h = await open([msgNote('a', nov27, 7)], [done])
    const html = h.feed.innerHTML
    expect(words(html)).toContain('Morning brief No meetings today. Open #7 7:03 AM')
    expect(html, 'not the request, and not the date the day line shows').not.toContain('Asked in Messages')
    expect(html).not.toContain('Morning brief for Anand')
    expect(html).toContain('data-cos="tl-open" data-kind="message" data-no="7"')
    expect(html).toMatch(/<p class="cc-note cc-rt" data-hist="b:a0+"><span><\/span><span class="cc-note-text"><span class="cc-rt-name">Morning brief<\/span><span class="cc-rt-line">No meetings today\.<\/span><span class="cc-rt-acts"><a /)
    expect(h.calls.map(c => c.path)).toEqual(expect.arrayContaining(['/api/routines', BRIEF_RUNS, SKILL_RUNS]))
  })
  it('a failed run that left a note says it did not run, in plain words, with no Open', async () => {
    const h = await open([msgNote('b', nov27, 8)], [briefRun({ globalMsgNum: 8, firedAt: iso(nov27), status: 'failed', error: { code: 'provider_failed', message: 'x' } })])
    const w = words(h.feed.innerHTML)
    expect(w).toContain('Morning brief didn’t run The 7:00 AM run failed, so there is no brief for that day. 7:00 AM')
    expect(h.feed.innerHTML).not.toContain('data-kind="message"')
    expect(h.feed.innerHTML, 'Run it now only on today\'s').not.toContain('data-cos="rt-run"')
  })
  it('today\'s failed run with no note of its own gets its row, and Run it now starts the routine', async () => {
    const t = new Date(); t.setHours(7, 0, 0, 0)
    const today = t.getFullYear() + '-' + String(t.getMonth() + 1).padStart(2, '0') + '-' + String(t.getDate()).padStart(2, '0')
    const h = await open([], [briefRun({ globalMsgNum: 8, day: today, firedAt: iso(t), status: 'submit_failed', submitError: { code: 'x', message: 'y' } })],
      { '/api/routines/morning-brief/run': { run: { id: 'r2' } } })
    const html = h.feed.innerHTML
    expect(words(html)).toContain('Morning brief didn’t run The 7:00 AM run failed, so there is no brief today. Run it now 7:00 AM')
    expect(html).toContain('<button type="button" class="cx-btn quiet cc-rt-run" data-cos="rt-run" data-id="morning-brief">Run it now</button>')
    h.tap('rt-run', { 'data-id': 'morning-brief' }); await flush()
    expect(h.calls.filter(c => c.opts?.method === 'POST').map(c => c.path)).toEqual(['/api/routines/morning-brief/run'])
    expect(h.toasts).toContain('Morning brief started. It shows here when it’s done.')
  })
  it('a failed run followed by one that worked the same day gets no row of its own, and its note offers no Run it now', async () => {
    const t = new Date(); t.setHours(7, 0, 0, 0)
    const later = new Date(t); later.setHours(9, 0)
    const runs = [briefRun({ globalMsgNum: 9, day: 'same', firedAt: iso(later), status: 'completed', completedAt: iso(later), preview: serverPreview('CALENDAR\nOne meeting.') }),
      briefRun({ globalMsgNum: 8, day: 'same', firedAt: iso(t), status: 'failed' })]
    const h = await open([], runs)
    expect(h.feed.innerHTML).not.toContain('cc-rt')
    const h2 = await open([msgNote('c', t, 8)], runs)
    expect(words(h2.feed.innerHTML)).toContain('The 7:00 AM run failed. 7:00 AM')
    expect(h2.feed.innerHTML).not.toContain('Run it now')
  })
  it('three failed tries the same day (the scheduler retries a failed admission) are one row: the last', async () => {
    const tries = [7, 4, 2].map(m => briefRun({ globalMsgNum: 8, day: '2026-11-27', firedAt: iso(local(2026, 11, 27, 7, m)), status: 'submit_failed' }))
    const h = await open([], tries)
    expect((h.feed.innerHTML.match(/class="cc-note cc-rt"/g) || []).length).toBe(1)
    expect(words(h.feed.innerHTML)).toContain('The 7:07 AM run failed')
  })
  it('a run that finished with no answer, one still running, and one whose answer the Mac no longer keeps', async () => {
    const empty = await open([msgNote('d', nov27, 7)], [briefRun({ globalMsgNum: 7, firedAt: iso(nov27), status: 'completed', completedAt: iso(local(2026, 11, 27, 7, 2)) })])
    expect(words(empty.feed.innerHTML)).toContain('Morning brief came back empty The 7:00 AM run finished with no answer. Open #7')
    const old = await open([msgNote('e', nov27, 7)], [briefRun({ globalMsgNum: 7, firedAt: iso(nov27), status: 'completed' })])
    expect(words(old.feed.innerHTML)).toMatch(/Morning brief Open #7 7:00 AM$/)
    const running = await open([msgNote('f', nov27, 7)], [briefRun({ globalMsgNum: 7, firedAt: iso(nov27), status: 'running' })])
    expect(words(running.feed.innerHTML)).toContain('Morning brief Running now.')
  })
  it('a server without the routine routes, or a message no run names, is drawn exactly as before', async () => {
    const none = load({ [HT]: page([msgNote('g', nov27, 7)]), '/api/message-counter': { max: 9, era: 'E1' },
      '/api/routines': new Error('404'), [BRIEF_RUNS]: new Error('404'), [SKILL_RUNS]: new Error('404') })
    none.chat._loadHistory(); await flush()
    expect(words(none.feed.innerHTML)).toContain('Asked in Messages: “Morning brief for Anand. Friday, November 27, 2026, 07:00 A…” #7')
    const other = await open([msgNote('h', nov27, 12, 'How is traffic on 183?')], [done])
    expect(words(other.feed.innerHTML)).toContain('Asked in Messages: “How is traffic on 183?” #12')
  })
  it('a routine that fires while the chat is open: its new note makes the page read the runs again', async () => {
    let runs: unknown[] = []
    const h = load({ [HT]: page([]), [HT + '&after=c3.1.0.1.0']: { entries: [msgNote('j', nov27, 7)], updated: [], newest: 'c3.1.0.2.0', more: false },
      '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES, [BRIEF_RUNS]: () => ({ runs }), [SKILL_RUNS]: { runs: [] } })
    h.RT._shown(true)   // the thread is on screen (mount)
    h.chat._loadHistory(); await flush()
    const reads = () => h.calls.filter(c => c.path === BRIEF_RUNS).length
    expect(reads()).toBe(1)
    runs = [done]
    h.chat._loadNewer(); await flush()
    expect(reads()).toBe(2)
    expect(words(h.feed.innerHTML)).toContain('Morning brief No meetings today. Open #7')
  })
  it('a run still going is read again until it ends, then the page stops reading', async () => {
    let n = 0
    const running = briefRun({ globalMsgNum: 7, firedAt: iso(new Date(Date.now() - 60000)), status: 'running' })
    const h = load({ [HT]: page([msgNote('k', new Date(Date.now() - 60000), 7)]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES,
      [BRIEF_RUNS]: () => (++n < 3 ? { runs: [running] } : { runs: [{ ...running, status: 'completed', completedAt: iso(new Date()), preview: serverPreview('CALENDAR\nTwo meetings.') }] }), [SKILL_RUNS]: { runs: [] } })
    h.RT._shown(true)
    h.chat._loadHistory(); await flush(40)
    expect(n).toBe(3)
    expect(words(h.feed.innerHTML)).toContain('Morning brief Two meetings. Open #7')
  })
  it('a first line the server cut mid-word ends at the last whole word with an ellipsis', async () => {
    const answer = 'CALENDAR\nBoard prep with Jeremy at 9:00, then the pricing review with Silas and Niala, then customer calls with the Jewel360 team until late\nDUE\nNothing due.'
    const preview = serverPreview(answer)
    expect(preview.length, 'the fixture is what the server sends: 120 characters').toBe(120)
    expect(preview.endsWith(' the Jewe'), 'and it was cut inside a word').toBe(true)
    const h = await open([msgNote('m', nov27, 7)], [{ ...done, preview }])
    const line = /<span class="cc-rt-line">([^<]*)<\/span>/.exec(h.feed.innerHTML)![1]!
    expect(line).toBe('Board prep with Jeremy at 9:00, then the pricing review with Silas and Niala, then customer calls with the\u2026')
    // A line that ends before the cut is whole, with no ellipsis.
    const short = await open([msgNote('n', nov27, 7)], [{ ...done, preview: serverPreview('CALENDAR\nTwo meetings.\nDUE\n' + 'x '.repeat(80)) }])
    expect(/<span class="cc-rt-line">([^<]*)<\/span>/.exec(short.feed.innerHTML)![1]).toBe('Two meetings.')
  })
  it('pin on another module\u2019s constant: both schedulers still cut a preview at 120 characters (RT_PREVIEW_CHARS)', () => {
    // A source read, on purpose: RT_PREVIEW_CHARS restates the servers' literal, and this fails if either one changes.
    const cut = "preview: answer.replace(/\\s+/g, ' ').trim().slice(0, 120)"
    for (const file of ['morning-brief-scheduler.ts', 'routines-scheduler.ts']) {
      const src = readFileSync(join(HERE, '..', 'lib', file), 'utf8')
      expect(src.split(cut).length - 1, file).toBe(1)
    }
    expect(CHAT).toMatch(/RT_PREVIEW_CHARS = 120\b/)
  })
  it('the words are escaped', async () => {
    const h = await open([msgNote('i', nov27, 7)], [{ ...done, preview: serverPreview('CALENDAR\n<img src=x> at nine') }])
    expect(h.feed.innerHTML).not.toContain('<img')
  })
})

describe('slide 7 review: failures that happen while the page is open (one timer, visibility, no endless schedule)', () => {
  afterEach(() => { vi.useRealTimers() })
  const tick = async (n = 60) => { for (let i = 0; i < n; i++) await Promise.resolve() }
  const DAY = (h: number, m = 0) => new Date(2026, 11, 4, h, m)
  const routinesAt = (next: Date) => ({ protocolVersion: 1, routines: [{ id: 'morning-brief', kind: 'morning-brief', name: 'Morning brief', enabled: true, nextRunAt: iso(next) }] })
  const failedAt7 = briefRun({ globalMsgNum: 8, day: '2026-12-04', firedAt: iso(DAY(7)), status: 'failed' })
  function openAt630(start = DAY(6, 30)) {
    vi.useFakeTimers({ now: start, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let runs: unknown[] = [], next = DAY(7)
    const h = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': () => routinesAt(next), [BRIEF_RUNS]: () => ({ runs }), [SKILL_RUNS]: { runs: [] } }, { fake: true })
    const reads = () => h.calls.filter(c => c.path === BRIEF_RUNS).length
    const brief = (r: unknown[], n: Date) => { runs = r; next = n }
    return { h, reads, brief }
  }
  it('open at 06:30, the 07:00 brief fails, nothing else arrives: its row and Run it now appear at 07:05 with no reload', async () => {
    const { h, reads, brief } = openAt630()
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    expect(reads()).toBe(1)
    expect(h.feed.innerHTML).not.toContain('cc-rt')
    brief([failedAt7], new Date(2026, 11, 5, 7))   // 07:00: the brief fails; the next one is tomorrow
    await vi.advanceTimersByTimeAsync(34 * 60000); await tick()
    expect(reads(), 'nothing read before 07:05').toBe(1)
    await vi.advanceTimersByTimeAsync(60000); await tick()
    expect(reads(), 'one read at 07:05').toBe(2)
    expect(words(h.feed.innerHTML)).toContain('Morning brief didn\u2019t run The 7:00 AM run failed, so there is no brief today. Run it now')
    expect(h.rtTimers(), 'and one timer, for tomorrow').toBe(1)
  })
  it('a hidden page reads nothing when the timer fires, and reads once when it is visible again', async () => {
    const { h, reads, brief } = openAt630()
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    brief([failedAt7], new Date(2026, 11, 5, 7))
    h.setHidden(true)
    await vi.advanceTimersByTimeAsync(3 * 3600000); await tick()
    expect(reads(), 'hidden: no read').toBe(1)
    expect(h.rtTimers(), 'and nothing set while it is hidden').toBe(0)
    h.setHidden(false); await tick()
    expect(reads(), 'visible again: the owed read, once').toBe(2)
    expect(h.feed.innerHTML).toContain('Run it now')
    h.setHidden(true); h.setHidden(false); await tick()
    expect(reads(), 'visible again with a fresh read: no read').toBe(2)
  })
  it('shown again after more than 10 minutes reads once; under 10 minutes it does not', async () => {
    const { h, reads } = openAt630()
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    h.RT._shown(false)
    expect(h.rtTimers(), 'off screen: no timer').toBe(0)
    await vi.advanceTimersByTimeAsync(5 * 60000)
    h.RT._shown(true); await tick()
    expect(reads(), '5 minutes on: no read').toBe(1)
    expect(h.rtTimers(), 'but the timer is set again').toBe(1)
    h.RT._shown(false); await vi.advanceTimersByTimeAsync(11 * 60000)
    h.RT._shown(true); await tick()
    expect(reads(), '11 minutes on: one read').toBe(2)
  })
  it('never more than one timer, after several reads, new notes and a run going', async () => {
    vi.useFakeTimers({ now: DAY(6, 30), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let n = 0, runs: unknown[] = []
    const after = () => ({ entries: [msgNote('n' + (++n), new Date(), 100 + n, 'Anything else')], updated: [], newest: 'c3.1.0.' + (n + 1) + '.0', more: false })
    const h = load({ [HT]: page([]), [HT + '&after=c3.1.0.1.0']: after, '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': routinesAt(DAY(7)),
      [BRIEF_RUNS]: () => ({ runs }), [SKILL_RUNS]: { runs: [] } }, { fake: true })
    const reads = () => h.calls.filter(c => c.path === BRIEF_RUNS).length
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    expect(h.rtTimers(), 'the 07:05 one').toBe(1)
    for (let i = 0; i < 3; i++) {
      h.chat._state.hist.newest = 'c3.1.0.1.0'
      h.chat._loadNewer(); await tick()                         // a new note no run names: sooner, same timer
      expect(h.rtTimers(), 'after note ' + i).toBe(1)
      await vi.advanceTimersByTimeAsync(30000); await tick()   // it fires and reads
      expect(h.rtTimers(), 'after read ' + i).toBe(1)
    }
    runs = [briefRun({ globalMsgNum: 7, firedAt: iso(new Date()), status: 'running' })]
    await vi.advanceTimersByTimeAsync(31000); h.chat._state.hist.newest = 'c3.1.0.1.0'; h.chat._loadNewer(); await tick()
    await vi.advanceTimersByTimeAsync(30000); await tick()
    expect(h.rtTimers(), 'a run going: the poll, still one timer').toBe(1)
    expect(reads()).toBeGreaterThanOrEqual(5)
    h.RT._shown(false)
    expect(h.rtTimers(), 'the thread left the screen: none').toBe(0)
  })
  it('the thread\u2019s own mount turns the timer off when the chat leaves the screen', async () => {
    const { h } = openAt630()
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    expect(h.rtTimers()).toBe(1)
    try { h.chat.mount(h.chat._state.host, false) } catch { /* the fake page has no composer to draw */ }
    expect(h.rtTimers()).toBe(0)
    expect(h.RT._state().shown).toBe(false)
  })
  it('a numbered message or an archive day replaces the thread: no reads while it is off screen, the owed read once on return', async () => {
    const { h, reads, brief } = openAt630()
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    expect(h.rtTimers()).toBe(1)
    h.route('messages', ['m', '7'], false)                     // #/messages/m/7: the pane is replaced, no mount(host, false)
    expect(h.rtTimers(), 'off screen: no timer').toBe(0)
    brief([failedAt7], new Date(2026, 11, 5, 7))
    await vi.advanceTimersByTimeAsync(40 * 60000); await tick()
    expect(reads(), 'no read at 07:05 while the thread is off screen').toBe(1)
    h.route('messages', ['day', '2026-12-03'], false)          // an archive day
    await vi.advanceTimersByTimeAsync(5 * 60000); await tick()
    expect(reads()).toBe(1)
    h.RT._shown(true); h.route('messages', ['cos'], true)      // back: messages.js mounts the thread, then the route hooks run
    await tick()
    expect(reads(), 'the owed read, once').toBe(2)
    expect(h.feed.innerHTML).toContain('Run it now')
    await vi.advanceTimersByTimeAsync(60000); await tick()
    expect(reads()).toBe(2)
  })
  it('the owed read is made on return once its time has passed, even when the last read is not yet stale', async () => {
    const { h, reads, brief } = openAt630(DAY(6, 58))
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    h.route('messages', ['m', '7'], false)
    brief([failedAt7], new Date(2026, 11, 5, 7))
    await vi.advanceTimersByTimeAsync(8 * 60000)               // 07:06: the 07:05 read was owed; the last read is 8 minutes old
    h.RT._shown(true); h.route('messages', ['cos'], true); await tick()
    expect(reads()).toBe(2)
    expect(h.feed.innerHTML).toContain('Run it now')
  })
  it('back before the owed time: no read, the timer is set again; a desk showing the chat beside the list keeps it', async () => {
    const { h, reads } = openAt630()
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    h.route('messages', ['m', '7'], false)
    await vi.advanceTimersByTimeAsync(5 * 60000)
    h.RT._shown(true); h.route('messages', ['cos'], true); await tick()
    expect(reads()).toBe(1)
    expect(h.rtTimers()).toBe(1)
    h.route('messages', [], true)                             // a desk at #/messages: the chat is still on screen
    expect(h.rtTimers(), 'kept').toBe(1)
    h.route('today', [], false)
    expect(h.rtTimers(), 'another pane: gone').toBe(0)
  })
  it('a server with no scheduled routine and no run going sets no timer at all', async () => {
    vi.useFakeTimers({ now: DAY(6, 30), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const h = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES, [BRIEF_RUNS]: { runs: [] }, [SKILL_RUNS]: { runs: [] } }, { fake: true })
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    expect(h.rtTimers()).toBe(0)
  })
})

describe('slide 7 review: Run it now waits a bounded time and says each refusal in plain words', () => {
  const RUN = '/api/routines/morning-brief/run'
  const todayFailed = () => {
    const t = new Date(); t.setHours(7, 0, 0, 0)
    return briefRun({ globalMsgNum: 8, day: 'today', firedAt: iso(t), status: 'failed' })
  }
  const refused = (code: string, message: string, status = 409) => Object.assign(new Error(message), { code, status })
  async function tapWith(answer: unknown, routines: unknown = ROUTINES) {
    const h = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': routines, [BRIEF_RUNS]: { runs: [todayFailed()] }, [SKILL_RUNS]: { runs: [] }, [RUN]: answer })
    h.chat._loadHistory(); await flush()
    expect(h.feed.innerHTML).toContain('data-cos="rt-run"')
    h.tap('rt-run', { 'data-id': 'morning-brief' }); await flush()
    return h
  }
  it('the POST carries the page\'s job-admission wait (30 s), so Starting never sticks', async () => {
    const h = await tapWith({ run: { id: 'r' } })
    expect(h.calls.find(c => c.path === RUN)!.opts).toMatchObject({ method: 'POST', timeoutMs: 30000 })
  })
  const CASES: Array<[string, Error, string]> = [
    ['routines_off', refused('routines_off', 'Routines are off on this Mac (COS_ROUTINES=0).'), 'Routines are off for COS on your Mac, so this one can’t run. Turn routines back on for COS on your Mac, then try again.'],
    ['durable_jobs_off', refused('durable_jobs_off', 'Turn on Background jobs in COS Control to run the brief.'), 'Background jobs are off for COS on your Mac. Turn them on in COS Control, then try again.'],
    ['admissions_closed', refused('admissions_closed', 'The server is in maintenance. Try again in a moment.', 503), 'COS on your Mac is in maintenance. Try again in a moment.'],
    ['brief_in_progress', refused('brief_in_progress', 'A brief is already running. It will land in the inbox when it finishes.'), 'It’s already running. It shows here when it’s done.'],
    ['routine_in_progress', refused('routine_in_progress', 'This routine is already running. It lands in the inbox when it finishes.'), 'It’s already running. It shows here when it’s done.'],
    ['manual_runs_exhausted', refused('manual_runs_exhausted', 'Run now is limited to 3 briefs a day.', 429), 'It can’t run again today. It runs again at its next scheduled time.'],
    ['daily_cap_reached', refused('daily_cap_reached', 'This routine is capped at 2 runs a day.', 429), 'It can’t run again today. It runs again at its next scheduled time.'],
    ['global_cap_reached', refused('global_cap_reached', 'Routines together are capped at 20 runs a day.', 429), 'It can’t run again today. It runs again at its next scheduled time.'],
    ['skill_missing', refused('skill_missing', '/weekly-planner is no longer in this COS workspace.'), 'Its skill isn’t in this COS workspace anymore. Change the routine in COS Control on your Mac.'],
    ['routine_not_found', refused('routine_not_found', 'That routine does not exist.', 404), 'This routine doesn’t exist on your Mac anymore.'],
    ['a submit error', refused('provider_unavailable', 'spawn claude ENOENT', 503), 'It didn’t start. Try again in a moment.'],
    ['the route\'s own failure', refused('routine_run_failed', 'The routine could not be read or saved.', 500), 'It didn’t start. Try again in a moment.'],
    ['no code at all', new Error('The server answered 502.'), 'It didn’t start. Try again in a moment.'],
  ]
  for (const [name, err, line] of CASES) {
    it(name, async () => {
      const h = await tapWith(err)
      expect(h.toasts).toEqual([line])
      expect(h.toasts.join(' ')).not.toMatch(/COS_|=0|\d{4}-\d{2}-\d{2}T|ENOENT/)
      expect(h.toasts.join(' '), 'contractions, as the row (didn\u2019t run), and never the server').not.toMatch(/\b(?:did|does|is|can) not\b|cannot|It is |COS server/)
      expect(h.feed.innerHTML, 'the button is back').toContain('>Run it now</button>')
    })
  }
  it('paused after repeated failures: the time it may run again in local words, never the stamp', async () => {
    // 7.0.130: a fixed morning. On the wall clock this read "an hour from now" after 15:40, which between 23:00 and
    // midnight is tomorrow and drew a weekday, so the release gate failed for that hour every night. Only Date is faked.
    vi.useFakeTimers({ now: new Date(2026, 11, 4, 9, 0), toFake: ['Date'] })
    try { await pausedCase() } finally { vi.useRealTimers() }
  })
  async function pausedCase() {
    const until = new Date(); until.setHours(15, 40, 0, 0)
    const clock = until.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
    const stamp = until.toISOString()
    // From the refusal's own words (an older routine list without breakerState)
    const h = await tapWith(refused('breaker_open', 'Paused after 3 failed runs. Reset it, or wait until ' + stamp + '.', 423))
    expect(h.toasts).toEqual(['Paused after repeated failures. Try again after ' + clock + '.'])
    expect(h.toasts[0]).not.toContain(stamp)
    // From the routine list's breakerState, which wins
    const later = new Date(until.getTime() + 2 * 86400000)
    const withState = { protocolVersion: 1, routines: [{ id: 'morning-brief', name: 'Morning brief', enabled: true, breakerState: { state: 'open', openUntil: later.toISOString() } }] }
    const h2 = await tapWith(refused('breaker_open', 'Paused after 3 failed runs. Reset it, or wait until ' + stamp + '.', 423), withState)
    expect(h2.toasts[0]).toBe('Paused after repeated failures. Try again after ' + later.toLocaleDateString(undefined, { weekday: 'short' }) + ' ' + later.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) + '.')
    // No time anywhere
    const h3 = await tapWith(refused('breaker_open', 'Paused.', 423))
    expect(h3.toasts).toEqual(['Paused after repeated failures. Try again later.'])
  }
  it('no answer in time: the button comes back, it says so, and the runs are read again in case it started', async () => {
    const h = await tapWith(Object.assign(new Error('Your Mac did not answer in 30 seconds. Check that it is awake, then try again.'), { code: 'timeout' }))
    expect(h.toasts).toEqual(['Your Mac didn’t answer in time. Try again in a moment.'])
    expect(h.feed.innerHTML).toContain('>Run it now</button>')
    expect(h.calls.filter(c => c.path === BRIEF_RUNS).length, 'read again').toBe(2)
  })
})

describe('slide 7 review: a run still going after the poll cap gets one more read later', () => {
  afterEach(() => { vi.useRealTimers() })
  const tick = async (n = 60) => { for (let i = 0; i < n; i++) await Promise.resolve() }
  it('30 reads a minute apart, then one more 30 minutes on, then none while it is still running', async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 4, 9, 0), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const running = briefRun({ globalMsgNum: 7, day: '2026-12-04', firedAt: iso(new Date(2026, 11, 4, 9, 0)), status: 'running' })
    const h = load({ [HT]: page([msgNote('p', new Date(2026, 11, 4, 9, 0), 7)]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES,
      [BRIEF_RUNS]: { runs: [running] }, [SKILL_RUNS]: { runs: [] } }, { fake: true })
    const reads = () => h.calls.filter(c => c.path === BRIEF_RUNS).length
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    for (let i = 0; i < 30; i++) { await vi.advanceTimersByTimeAsync(60000); await tick() }
    expect(reads(), 'the first read and 30 polls').toBe(31)
    await vi.advanceTimersByTimeAsync(29 * 60000); await tick()
    expect(reads(), 'nothing for the next 29 minutes').toBe(31)
    await vi.advanceTimersByTimeAsync(60000); await tick()
    expect(reads(), 'the one late read').toBe(32)
    expect(h.rtTimers(), 'and nothing after it').toBe(0)
    await vi.advanceTimersByTimeAsync(6 * 3600000); await tick()
    expect(reads()).toBe(32)
    expect(words(h.feed.innerHTML)).toContain('Morning brief Running now.')
  })
  it('a run that finishes after the late read is picked up by the next visible read (the last read being stale)', async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 4, 9, 0), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const fired = new Date(2026, 11, 4, 9, 0)
    let runs: unknown[] = [briefRun({ globalMsgNum: 7, day: '2026-12-04', firedAt: iso(fired), status: 'running' })]
    const h = load({ [HT]: page([msgNote('q', fired, 7)]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES,
      [BRIEF_RUNS]: () => ({ runs }), [SKILL_RUNS]: { runs: [] } }, { fake: true })
    const reads = () => h.calls.filter(c => c.path === BRIEF_RUNS).length
    h.RT._shown(true)
    h.chat._loadHistory(); await tick()
    for (let i = 0; i < 31; i++) { await vi.advanceTimersByTimeAsync(i < 30 ? 60000 : 30 * 60000); await tick() }
    expect(reads(), 'polls and the late read').toBe(32)
    runs = [briefRun({ globalMsgNum: 7, day: '2026-12-04', firedAt: iso(fired), status: 'completed', completedAt: iso(new Date()), preview: serverPreview('CALENDAR\nThree meetings.') })]
    h.setHidden(true); await vi.advanceTimersByTimeAsync(11 * 60000); h.setHidden(false); await tick()
    expect(reads()).toBe(33)
    expect(words(h.feed.innerHTML)).toContain('Morning brief Three meetings. Open #7')
    expect(h.RT._state().late, 'the read that found no run going cleared it').toBe(false)
  })
})

describe('slide 7 review: failure breadcrumbs (W.layoutCrumb), fixed labels and numbers, once a page load', () => {
  const crumbsOf = (h: ReturnType<typeof load>) => {
    const sent: Array<[string, Record<string, unknown>]> = []
    h.W.layoutCrumb = (what: string, data: Record<string, unknown>) => { sent.push([what, data]); return true }
    return sent
  }
  const fail = (status?: number, code?: string) => Object.assign(new Error('words a person might have typed'), status ? { status } : {}, code ? { code } : {})
  it('routine reads that failed: which ones, by HTTP status or network or timeout, once however often they fail', async () => {
    const h = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': fail(404), [BRIEF_RUNS]: fail(undefined, 'timeout'), [SKILL_RUNS]: fail(undefined, 'unreachable') })
    const sent = crumbsOf(h)
    h.chat._loadHistory(); await flush()
    expect(sent).toEqual([['routine-reads', { rl: 404, br: 'timeout', sr: 'network', n: 3 }]])
    h.chat._state.hist.state = 'idle'; h.chat._loadHistory(); await flush()   // read again (nothing answered: state idle)
    expect(h.calls.filter(c => c.path === BRIEF_RUNS).length, 'it did read again').toBe(2)
    expect(sent.length, 'still once').toBe(1)
  })
  it('one read failing of three says which, and reads that all worked send nothing', async () => {
    const h = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES, [BRIEF_RUNS]: fail(500), [SKILL_RUNS]: { runs: [] } })
    const sent = crumbsOf(h)
    h.chat._loadHistory(); await flush()
    expect(sent).toEqual([['routine-reads', { rl: 'ok', br: 500, sr: 'ok', n: 1 }]])
    const ok = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES, [BRIEF_RUNS]: { runs: [] }, [SKILL_RUNS]: { runs: [] } })
    const none = crumbsOf(ok)
    ok.chat._loadHistory(); await flush()
    expect(none).toEqual([])
  })
  it('Run it now refused: its code and status, never its words, once however often it is refused', async () => {
    const t = new Date(); t.setHours(7, 0, 0, 0)
    const h = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES,
      [BRIEF_RUNS]: { runs: [briefRun({ globalMsgNum: 8, day: 'today', firedAt: iso(t), status: 'failed' })] }, [SKILL_RUNS]: { runs: [] },
      '/api/routines/morning-brief/run': fail(409, 'routines_off') })
    const sent = crumbsOf(h)
    h.chat._loadHistory(); await flush()
    h.tap('rt-run', { 'data-id': 'morning-brief' }); await flush()
    h.tap('rt-run', { 'data-id': 'morning-brief' }); await flush()
    expect(h.calls.filter(c => c.path === '/api/routines/morning-brief/run').length, 'tapped twice').toBe(2)
    expect(sent).toEqual([['routine-run', { code: 'routines_off', status: 409 }]])
    expect(JSON.stringify(sent)).not.toContain('words')
  })
  it('a code that is not a plain label is sent as "other", and none as "none"', async () => {
    const t = new Date(); t.setHours(7, 0, 0, 0)
    const make = (err: Error) => load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': ROUTINES,
      [BRIEF_RUNS]: { runs: [briefRun({ globalMsgNum: 8, day: 'today', firedAt: iso(t), status: 'failed' })] }, [SKILL_RUNS]: { runs: [] }, '/api/routines/morning-brief/run': err })
    for (const [err, code] of [[fail(500, 'Spawn <failed> here'), 'other'], [fail(502), 'none']] as const) {
      const h = make(err); const sent = crumbsOf(h)
      h.chat._loadHistory(); await flush()
      h.tap('rt-run', { 'data-id': 'morning-brief' }); await flush()
      expect(sent).toEqual([['routine-run', { code, status: (err as any).status }]])
    }
  })
})

describe('slide 7 round two: a failed read never erases the rows, and is retried on a bounded backoff', () => {
  afterEach(() => { vi.useRealTimers() })
  const tick = async (n = 60) => { for (let i = 0; i < n; i++) await Promise.resolve() }
  const DAY = (h: number, m = 0) => new Date(2026, 11, 4, h, m)
  const failedAt7 = briefRun({ globalMsgNum: 8, day: '2026-12-04', firedAt: iso(DAY(7)), status: 'failed' })
  const down = () => Object.assign(new Error('x'), { code: 'unreachable' })
  function setup() {
    vi.useFakeTimers({ now: DAY(7, 30), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const mode = { routines: 'ok', brief: 'ok', skills: 'ok' } as Record<string, 'ok' | 'down' | 'hang'>
    let release: () => void = () => {}
    const answer = (key: string, ok: unknown) => () => mode[key] === 'down' ? down() : mode[key] === 'hang' ? new Promise(r => { release = () => r(ok) }) : ok
    const ROUT = { protocolVersion: 1, routines: [{ id: 'morning-brief', name: 'Morning brief', enabled: true, nextRunAt: iso(new Date(2026, 11, 5, 7)) }] }
    const h = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' }, '/api/routines': answer('routines', ROUT),
      [BRIEF_RUNS]: answer('brief', { runs: [failedAt7] }), [SKILL_RUNS]: answer('skills', { runs: [] }) }, { fake: true })
    const reads = () => h.calls.filter(c => c.path === BRIEF_RUNS).length
    const rowShown = () => h.feed.innerHTML.includes('Morning brief didn’t run')
    return { h, mode, reads, rowShown, release: () => release() }
  }
  it('every read failing keeps the rows and Run it now as they were', async () => {
    const { h, mode, reads, rowShown } = setup()
    h.RT._shown(true); h.chat._loadHistory(); await tick()
    expect(rowShown()).toBe(true)
    mode.routines = mode.brief = mode.skills = 'down'
    h.setHidden(true); await vi.advanceTimersByTimeAsync(11 * 60000); h.setHidden(false); await tick()   // a stale wake
    expect(reads()).toBe(2)
    expect(rowShown(), 'still drawn').toBe(true)
    expect(h.feed.innerHTML).toContain('Run it now')
    expect(h.RT._state().state).toBe('ready')
  })
  it('a partial failure replaces only the lists that answered', async () => {
    const { h, mode, rowShown } = setup()
    h.RT._shown(true); h.chat._loadHistory(); await tick()
    mode.brief = 'down'
    h.setHidden(true); await vi.advanceTimersByTimeAsync(11 * 60000); h.setHidden(false); await tick()
    expect(rowShown(), 'the brief’s runs are the last good ones').toBe(true)
    expect(h.RT._state().runs.length).toBe(1)
  })
  it('a repaint while a read is in flight draws from the last good read', async () => {
    const { h, mode, rowShown, release } = setup()
    h.RT._shown(true); h.chat._loadHistory(); await tick()
    mode.brief = 'hang'
    h.setHidden(true); await vi.advanceTimersByTimeAsync(11 * 60000); h.setHidden(false); await tick()
    expect(h.RT._state().loading).toBe(true)
    h.chat._paintFeed(false)
    expect(rowShown(), 'during the read').toBe(true)
    release(); await tick()
    expect(h.RT._state().loading).toBe(false)
    expect(rowShown()).toBe(true)
  })
  it('one retry timer, a minute then five, then it stops and the read is owed to the next wake', async () => {
    const { h, mode, reads, rowShown } = setup()
    mode.routines = mode.brief = mode.skills = 'down'
    h.RT._shown(true); h.chat._loadHistory(); await tick()
    expect(reads()).toBe(1)
    expect(h.rtTimers(), 'one retry').toBe(1)
    await vi.advanceTimersByTimeAsync(59000); await tick()
    expect(reads()).toBe(1)
    await vi.advanceTimersByTimeAsync(1000); await tick()
    expect(reads(), 'the first retry, a minute on').toBe(2)
    expect(h.rtTimers()).toBe(1)
    await vi.advanceTimersByTimeAsync(5 * 60000); await tick()
    expect(reads(), 'the second, five minutes on').toBe(3)
    expect(h.rtTimers(), 'and then none').toBe(0)
    await vi.advanceTimersByTimeAsync(6 * 3600000); await tick()
    expect(reads(), 'the backoff stopped').toBe(3)
    mode.routines = mode.brief = mode.skills = 'ok'
    h.setHidden(true); h.setHidden(false); await tick()
    expect(reads(), 'the owed read at the next wake').toBe(4)
    expect(rowShown()).toBe(true)
    expect(h.RT._state().retries, 'a full read resets the count').toBe(0)
  })
  it('a hidden page makes no retry read', async () => {
    const { h, mode, reads } = setup()
    mode.routines = mode.brief = mode.skills = 'down'
    h.RT._shown(true); h.chat._loadHistory(); await tick()
    h.setHidden(true)
    await vi.advanceTimersByTimeAsync(2 * 3600000); await tick()
    expect(reads()).toBe(1)
  })
})

describe('slide 7 round two: a run time that passed is read, whatever the page was doing or its clock says', () => {
  afterEach(() => { vi.useRealTimers() })
  const tick = async (n = 60) => { for (let i = 0; i < n; i++) await Promise.resolve() }
  const DAY = (h: number, m = 0) => new Date(2026, 11, 4, h, m)
  const failedAt7 = briefRun({ globalMsgNum: 8, day: '2026-12-04', firedAt: iso(DAY(7)), status: 'failed' })
  function setup(start: Date) {
    vi.useFakeTimers({ now: start, toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let next = DAY(7), runs: unknown[] = []
    const h = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' },
      '/api/routines': () => ({ protocolVersion: 1, routines: [{ id: 'morning-brief', name: 'Morning brief', enabled: true, nextRunAt: iso(next) }] }),
      [BRIEF_RUNS]: () => ({ runs }), [SKILL_RUNS]: { runs: [] } }, { fake: true })
    const reads = () => h.calls.filter(c => c.path === BRIEF_RUNS).length
    return { h, reads, mac: (r: unknown[], n: Date) => { runs = r; next = n } }
  }
  it('off screen while the 07:00 run passed, back within 10 minutes of the last read: read at once', async () => {
    const { h, reads, mac } = setup(DAY(6, 58))
    h.RT._shown(true); h.chat._loadHistory(); await tick()
    h.route('messages', ['m', '7'], false)
    mac([failedAt7], new Date(2026, 11, 5, 7))
    await vi.advanceTimersByTimeAsync(4 * 60000)              // 07:02: the last read is 4 minutes old, nothing owed yet
    h.RT._shown(true); h.route('messages', ['cos'], true); await tick()
    expect(reads(), 'the 07:00 run time passed since the last read').toBe(2)
    expect(h.feed.innerHTML).toContain('Morning brief didn’t run')
    h.setHidden(true); h.setHidden(false); await tick()
    expect(reads(), 'and only once: the Mac now reports tomorrow').toBe(2)
  })
  it('a page clock 8 minutes ahead of the Mac: the run time is never dropped, read each minute until the Mac moves on, capped', async () => {
    const { h, reads, mac } = setup(DAY(7, 6))                // the Mac's clock says 06:58 and still reports 07:00 as next
    h.RT._shown(true); h.chat._loadHistory(); await tick()
    expect(h.rtTimers(), 'not dropped (07:00 + 5 min is past on this clock)').toBe(1)
    await vi.advanceTimersByTimeAsync(60000); await tick()
    expect(reads()).toBe(2)
    await vi.advanceTimersByTimeAsync(60000); await tick()
    expect(reads()).toBe(3)
    mac([failedAt7], new Date(2026, 11, 5, 7))                // the Mac passes 07:00: the brief failed, next is tomorrow
    await vi.advanceTimersByTimeAsync(60000); await tick()
    expect(reads()).toBe(4)
    expect(h.feed.innerHTML).toContain('Morning brief didn’t run')
    await vi.advanceTimersByTimeAsync(3600000); await tick()
    expect(reads(), 'then only tomorrow’s read').toBe(4)
  })
  it('a Mac that keeps reporting a passed time is read at most 15 times for it', async () => {
    const { h, reads } = setup(DAY(7, 30))
    h.RT._shown(true); h.chat._loadHistory(); await tick()
    await vi.advanceTimersByTimeAsync(3 * 3600000); await tick()
    expect(reads()).toBe(15)
    expect(h.rtTimers()).toBe(0)
  })
})

describe('slide 7 round three: a Mac that stops answering after one good read is read a bounded number of times', () => {
  afterEach(() => { vi.useRealTimers() })
  const tick = async (n = 60) => { for (let i = 0; i < n; i++) await Promise.resolve() }
  const DAY = (h: number, m = 0) => new Date(2026, 11, 4, h, m)
  const down = () => Object.assign(new Error('x'), { code: 'unreachable' })
  /** Open at 06:30 on the COS thread, visible all day; the one good read reports 07:00 as the next run. */
  function setup() {
    vi.useFakeTimers({ now: DAY(6, 30), toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const mode = { routines: 'ok', runs: 'ok', next: DAY(7) } as { routines: 'ok' | 'down'; runs: 'ok' | 'down'; next: Date }
    let most = 0
    const h = load({ [HT]: page([]), '/api/message-counter': { max: 9, era: 'E1' },
      '/api/routines': () => mode.routines === 'down' ? down() : { protocolVersion: 1, routines: [{ id: 'morning-brief', name: 'Morning brief', enabled: true, nextRunAt: iso(mode.next) }] },
      [BRIEF_RUNS]: () => mode.runs === 'down' ? down() : { runs: [] }, [SKILL_RUNS]: () => mode.runs === 'down' ? down() : { runs: [] } }, { fake: true })
    const reads = () => h.calls.filter(c => c.path === '/api/routines').length
    /** Run the clock `ms` on, a minute at a time, noting the most routine timers alive at any point. */
    const run = async (ms: number) => { for (let t = 0; t < ms; t += 60000) { await vi.advanceTimersByTimeAsync(60000); await tick(); most = Math.max(most, h.rtTimers()) } }
    h.RT._shown(true); h.chat._loadHistory()
    return { h, mode, reads, run, most: () => most }
  }
  it('one good read, then every read fails: 16 reads in 24 hours (the good one, then 15 for the passed 07:00), never two timers', async () => {
    const { mode, reads, run, most } = setup()
    await tick()
    expect(reads()).toBe(1)
    mode.routines = 'down'; mode.runs = 'down'
    await run(24 * 3600000)
    expect(reads()).toBe(16)
    expect(most()).toBeLessThanOrEqual(1)
  })
  it('one good read, then only /api/routines fails: 16 reads in 24 hours, never two timers', async () => {
    const { mode, reads, run, most } = setup()
    await tick()
    mode.routines = 'down'
    await run(24 * 3600000)
    expect(reads()).toBe(16)
    expect(most()).toBeLessThanOrEqual(1)
  })
  it('healthy, for comparison: 1 read in the first 30 minutes, 2 in 24 hours (06:30, then 07:05 for the 07:00 run)', async () => {
    const { mode, reads, run } = setup()
    await tick()
    await run(30 * 60000)
    expect(reads()).toBe(1)
    mode.next = new Date(2026, 11, 5, 7)                      // after 07:00 the Mac reports tomorrow's run
    await run(24 * 3600000 - 30 * 60000)
    expect(reads()).toBe(2)
  })
})
