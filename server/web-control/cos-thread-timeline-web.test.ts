/**
 * 7.0.41, thread candidate 3 (lead 13:36; S1's timeline, docs/cos-thread.md "Timeline"; mock A, thread_A): notes in the
 * flow beside the chats. Only with capabilities.dropIt.thread.timeline >= 1 (and the history); the same route with
 * timeline=1; quiet one-line notes that say what happened and link to the source; a notification whose card is in the
 * chat is not said twice; a message number links only in the Mac's current era; older pages still keep his place.
 * Runs the real panes/cos-chat.js in a vm with a fake COSWeb.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SOURCE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'panes', 'cos-chat.js'), 'utf8')
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }
const LINE = 100
const HT = '/api/cos-thread/history?limit=40&timeline=1'

type Call = { path: string; opts?: { method?: string; body?: Record<string, unknown> } }
function load(answers: Record<string, unknown | ((p: string) => unknown)>, o: { wide?: boolean; caps?: Record<string, unknown> } = {}) {
  const calls: Call[] = [], toasts: string[] = [], went: unknown[][] = [], scrolledTo: string[] = []
  const W: Record<string, unknown> = {
    $: () => null, esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'), toast: (m: string) => { toasts.push(m) }, autoGrow: () => {},
    md: (s: unknown) => '<p>' + String(s) + '</p>', structureLensAnswer: (s: string) => s, skeletonRows: () => '<sk>',
    toDate: (s: string) => { const d = new Date(s); return isNaN(d.getTime()) ? null : d }, readStore: () => ({}), writeStore: () => {},
    parseRoute: () => ({ pane: 'messages', args: ['cos'] }), go: (...a: unknown[]) => { went.push(a) }, clock: (d: Date) => d.toISOString(),
    api: (path: string, opts?: Call['opts']) => {
      calls.push({ path, opts })
      const a = answers[path] ?? answers[path.replace(/(before|after)=[^&]*/, '$1=*')]
      const v = typeof a === 'function' ? (a as (p: string) => unknown)(path) : a
      if (v instanceof Promise) return v
      return v instanceof Error ? Promise.reject(v) : Promise.resolve(v ?? {})
    },
  }
  // The chat column: its height is its lines (chats, notes, day lines); cards are found by their item id in the html.
  const feed: any = { innerHTML: '', scrollTop: 0, clientHeight: 500, hasAttribute: (a: string) => a === 'data-cos-feed',
    get scrollHeight() { return ((this.innerHTML.match(/class="cc-line/g) || []).length + (this.innerHTML.match(/class="cc-note"/g) || []).length) * LINE + (this.innerHTML.match(/class="tl-day"/g) || []).length * 40 },
    getBoundingClientRect() { return { top: 0, bottom: 0 } }, contains: () => false,
    querySelectorAll: () => [], querySelector: (sel: string) => null }
  const chatEl = { offsetParent: {}, getAttribute: () => 'drop-thread-only' }
  const host: any = { querySelector: (sel: string) => {
    if (sel === '[data-cos-feed]') return feed
    if (sel === '[data-cos-chat]') return chatEl
    const m = /^\[data-item-id="([^"]+)"\]$/.exec(sel)
    if (m && feed.innerHTML.includes('data-item-id="' + m[1] + '"')) return { scrollIntoView: () => { scrolledTo.push(m[1]) } }
    return null
  }, innerHTML: '' }
  const window: any = { COSWeb: W, matchMedia: (q: string) => ({ matches: /min-width: 860px/.test(q) ? !!o.wide : false, addEventListener: () => {} }),
    scrollTo: () => {}, scrollBy: () => {}, addEventListener: () => {}, localStorage: { getItem: () => null, setItem: () => {} } }
  const document: any = { addEventListener: () => {}, querySelectorAll: () => [], querySelector: () => null, getElementById: () => null,
    activeElement: null, hidden: false, body: { scrollHeight: 0 }, scrollingElement: { scrollHeight: 2000, clientHeight: 800, scrollTop: 0 },
    createElement: () => ({ setAttribute() {}, classList: { add() {} } }) }
  const ctx = vm.createContext({ window, document, setTimeout: (fn: () => void) => setTimeout(fn, 0), clearTimeout, setInterval: () => 0, clearInterval: () => {},
    console, Date, JSON, Math, Promise, localStorage: window.localStorage, crypto: globalThis.crypto })
  vm.runInContext(SOURCE, ctx)
  const chat = W.cosChat as any
  chat._state.caps = { dropIt: true, jobs: true, steer: false, thread: true, history: true, threadOnly: true, timeline: true, dropFiles: 0, ...(o.caps || {}) }
  chat._state.host = host; chat._state.items = []; chat._state.feedState = 'ready'
  const tap = (what: string, attrs: Record<string, string> = {}) => chat.onClick({ getAttribute: (a: string) => (a === 'data-cos' ? what : attrs[a] ?? null), closest: () => null })
  return { chat, feed, calls, toasts, went, scrolledTo, tap, W }
}
const at = (d: number, h: number, m = 0) => new Date(2026, 10, d, h, m).toISOString()
const chatE = (id: string, when: string) => ({ id: 't:' + id, at: when, kind: 'chat', question: 'Q ' + id, answer: 'A ' + id, answerChars: 3, full: true, threadId: 'th', status: 'completed', messageNo: null })
const note = (id: string, when: string, kind: string, o: Record<string, unknown> = {}) => ({ id: 'b:' + id.padEnd(20, '0'), at: when, kind, line: 'Line ' + id, ref: { type: kind === 'session_question' ? 'session' : kind, id: 'r_' + id }, ...o })
const page = (entries: unknown[], older: string | null = null) => ({ protocol: 1, entries, older, newest: 'c3.1.0.1.0', more: false, updated: [] })
const HEALTH = (timeline: unknown) => ({ features: { durableQueryJobs: true, cosThreadOnly: true },
  capabilities: { durableQueryJobs: true, dropIt: { enabled: true, thread: { protocol: 1, history: 1, ...(timeline === undefined ? {} : { timeline }) } } } })

describe('7.0.41 thread candidate 3: the flag and the route', () => {
  it('on only with history and thread.timeline >= 1', () => {
    const h = load({})
    h.chat._setCaps(HEALTH(1)); expect(h.chat._timelineOn()).toBe(true)
    h.chat._setCaps(HEALTH(undefined)); expect(h.chat._timelineOn()).toBe(false)
    h.chat._setCaps(HEALTH(0)); expect(h.chat._timelineOn()).toBe(false)
    h.chat._setCaps({ ...HEALTH(1), capabilities: { durableQueryJobs: true, dropIt: { enabled: true, thread: { protocol: 1, timeline: 1 } } } })
    expect(h.chat._timelineOn()).toBe(false)
  })
  it('reads the history with timeline=1 only while on', async () => {
    const h = load({ [HT]: page([]), '/api/cos-thread/history?limit=40': page([]) })
    h.chat._loadHistory(); await flush()
    expect(h.calls.some(c => c.path === HT)).toBe(true)
    const off = load({ '/api/cos-thread/history?limit=40': page([]) }, { caps: { timeline: false } })
    off.chat._loadHistory(); await flush()
    expect(off.calls.some(c => /timeline=1/.test(c.path))).toBe(false)
  })
  it('turning it on starts the history again (its cursors differ) and drops an answer still in flight', async () => {
    let release: (v: unknown) => void = () => {}
    const h = load({ '/api/cos-thread/history?limit=40': () => new Promise(r => { release = r }) }, { caps: { timeline: false } })
    h.chat._setCaps(HEALTH(undefined))
    h.chat._loadHistory()
    let changed = 0; h.chat._state.onChange = () => { changed++ }
    h.chat._setCaps(HEALTH(1))
    expect(changed).toBe(1)
    expect(h.chat._state.hist.state).toBe('idle')
    release(page([chatE('late', at(14, 9))], 'c1.old'))
    await flush()
    expect(h.chat._state.hist.entries).toEqual([])
    expect(h.chat._state.hist.older).toBe(null)
  })
  it('a note is kept only in timeline mode, only of a known kind, with its line and reference', async () => {
    const h = load({ [HT]: page([note('a', at(14, 9), 'notification'), note('b', at(14, 9, 5), 'weather'), { ...note('c', at(14, 9, 6), 'meeting'), ref: null },
      { ...note('d', at(14, 9, 7), 'message'), line: 5 }, chatE('x', at(14, 10))]) })
    h.chat._loadHistory(); await flush()
    expect(h.chat._state.hist.entries.map((e: any) => e.id)).toEqual([note('a', '', '').id, 't:x'])
  })
})

describe('7.0.41 thread candidate 3: the words of a note', () => {
  const words = (h: any, e: unknown) => h.chat._noteHtml(e).replace(/<[^>]+>/g, '').replace(/&quot;/g, '"')
  it('a notification says what he did with it, or nothing when he did nothing', () => {
    const h = load({})
    expect(words(h, note('n', at(14, 9), 'notification', { outcome: 'dismissed' }))).toContain('COS sent “Line n”. You dismissed it.')
    expect(words(h, note('n', at(14, 9), 'notification', { outcome: 'replied', reply: { type: 'notification', id: 'r2' } }))).toContain('You replied.')
    expect(words(h, note('n', at(14, 9), 'notification', { outcome: 'seen' }))).toContain('You saw it.')
    expect(words(h, note('n', at(14, 9), 'notification', { outcome: 'acted' }))).toContain('You acted on it.')
    expect(words(h, note('n', at(14, 9), 'notification', { outcome: 'closed' }))).toContain('It was closed.')
    const none = words(h, note('n', at(14, 9), 'notification'))
    expect(none).toContain('COS sent “Line n”.')
    expect(none).not.toMatch(/You |It was/)
  })
  it('a session question shows the question and his answer, or what happened instead', () => {
    const h = load({})
    expect(words(h, note('q', at(14, 9), 'session_question', { outcome: 'answered', answer: 'Keep it first.', by: 'web' }))).toContain('A session asked “Line q”. You answered “Keep it first.”.')
    expect(words(h, note('q', at(14, 9), 'session_question', { outcome: 'moved_on' }))).toContain('The session moved on before an answer.')
    expect(words(h, note('q', at(14, 9), 'session_question', { outcome: 'session_ended' }))).toContain('The session ended before an answer.')
    expect(words(h, note('q', at(14, 9), 'session_question', { outcome: 'aged_out' }))).toContain('It went unanswered.')
    const open = h.chat._noteHtml(note('q', at(14, 9), 'session_question'))
    expect(open).toMatch(/A <a [^>]*>session<\/a> asked “Line q”\.<\/span>/)
  })
  it('a meeting shows its title', () => {
    const h = load({})
    const e = { ...note('m', at(14, 9), 'meeting'), line: 'Friday Focus', ref: { type: 'meeting', domain: 'quilt', month: '2026-11', filename: 'focus.md' } }
    expect(words(h, e)).toContain('Meeting recorded: Friday Focus')
    expect(h.chat._noteHtml(e)).toContain('data-domain="quilt" data-month="2026-11" data-file="focus.md"')
  })
  it('a message says "Asked on glasses" only when the row says glasses; the number links only in the current era', () => {
    const h = load({})
    h.chat._state.msgEra = 'era-2'
    const m = (o: Record<string, unknown>) => ({ ...note('g', at(14, 9), 'message'), line: 'How is traffic on 183?', ref: { type: 'message', no: 1039, era: 'era-2' }, ...o })
    expect(words(h, m({ surface: 'glasses' }))).toContain('Asked on glasses: “How is traffic on 183?” #1039')
    expect(words(h, m({ surface: 'web' }))).toContain('Asked in Messages: “How is traffic on 183?” #1039')
    expect(words(h, m({}))).toContain('Asked in Messages:')
    expect(words(h, m({ surface: 'mac' }))).toContain('Asked in Messages:')
    expect(h.chat._noteHtml(m({}))).toContain('data-cos="tl-open" data-kind="message" data-no="1039"')
    expect(h.chat._noteHtml(m({ ref: { type: 'message', no: 1039, era: 'era-1' } }))).not.toContain('data-kind="message"')
    expect(h.chat._noteHtml(m({ ref: { type: 'message', no: 1039, era: 'era-1' } }))).toContain('<span class="cc-note-no">#1039</span>')
    h.chat._state.msgEra = ''
    expect(h.chat._noteHtml(m({}))).not.toContain('data-kind="message"')
  })
  it('links are real links (a long title wraps in the line, WebKit does not wrap a button) to the address W.go makes', () => {
    const h = load({})
    h.chat._state.msgEra = 'E'
    const html = [
      h.chat._noteHtml(note('n', at(14, 9), 'notification')),
      h.chat._noteHtml({ ...note('q', at(14, 9), 'session_question'), ref: { type: 'session', provider: 'claude', id: 's 1' } }),
      h.chat._noteHtml({ ...note('m', at(14, 9), 'meeting'), ref: { type: 'meeting', domain: 'quilt', month: '2026-11', filename: 'a b.md' } }),
      h.chat._noteHtml({ ...note('g', at(14, 9), 'message'), ref: { type: 'message', no: 7, era: 'E' } }),
    ].join('')
    expect(html).not.toContain('<button')
    expect(html).toContain('href="#/messages/cos" data-cos="tl-open" data-kind="notification"')
    expect(html).toContain('href="#/sessions/claude/s%201" data-cos="tl-open"')
    expect(html).toContain('href="#/meetings/quilt/2026-11/a%20b.md" data-cos="tl-open"')
    expect(html).toContain('href="#/messages/m/7" data-cos="tl-open"')
  })
  it('quiet: one line with its time, no box, label, pill, chip or icon', () => {
    const h = load({})
    const html = h.chat._noteHtml(note('n', at(14, 9, 14), 'notification', { outcome: 'dismissed' }))
    expect(html).toMatch(/^<p class="cc-note" data-hist="b:n0+"><span><\/span><span class="cc-note-text">.*<\/span><span class="cc-note-t">9:14/)
    expect(html).not.toMatch(/cc-card|cc-avatar|<svg|cx-tag|chip|pill|eyebrow|cc-card-title/)
  })
  it('the line and answer are escaped, for every kind', () => {
    const h = load({})
    const html = h.chat._noteHtml({ ...note('x', at(14, 9), 'session_question', { outcome: 'answered', answer: '<b>no</b>' }), line: '<img src=x>' })
    expect(html).not.toContain('<img'); expect(html).not.toContain('<b>')
    for (const kind of ['notification', 'meeting', 'message']) {
      const one = h.chat._noteHtml({ ...note('y', at(14, 9), kind), line: '<img src=x>', ref: kind === 'meeting' ? { type: 'meeting', domain: 'd', month: 'm', filename: 'f' } : { type: kind, id: 'r', no: 3, era: 'E' } })
      expect(one, kind).not.toContain('<img')
    }
  })
  it('a note sent while the timeline is off is dropped (the page asked for chats only)', async () => {
    const h = load({ '/api/cos-thread/history?limit=40': page([note('n', at(14, 9), 'notification'), chatE('a', at(14, 10))]) }, { caps: { timeline: false } })
    h.chat._loadHistory(); await flush()
    expect(h.chat._state.hist.entries.map((e: any) => e.id)).toEqual(['t:a'])
  })
})

describe('7.0.41 thread candidate 3: notes in the chat', () => {
  it('notes sit between chats by time, under the day lines', async () => {
    const h = load({ [HT]: page([chatE('a', at(13, 20)), note('n', at(14, 9), 'notification', { outcome: 'dismissed' }), chatE('b', at(14, 14))]) })
    h.chat._loadHistory(); await flush()
    const html = h.feed.innerHTML
    const ia = html.indexOf('Q a'), id2 = html.indexOf('class="tl-day"', ia), inote = html.indexOf('class="cc-note"'), ib = html.indexOf('Q b')
    expect(ia).toBeGreaterThan(-1); expect(id2).toBeGreaterThan(ia); expect(inote).toBeGreaterThan(id2); expect(ib).toBeGreaterThan(inote)
  })
  it('a notification whose card is in the chat is not said twice; without its card the note shows', async () => {
    const h = load({ [HT]: page([note('n', at(14, 9), 'notification'), note('o', at(14, 9, 1), 'notification')]) })
    h.chat._state.items = [{ id: 'r_n', kind: 'followup', line: 'x', state: 'live', createdAt: at(14, 9), threadId: 't1' }]
    h.chat._loadHistory(); await flush()
    expect(h.feed.innerHTML).not.toContain('data-id="r_n"')
    expect(h.feed.innerHTML).toContain('data-id="r_o"')
  })
  it('an outcome that changes later replaces the note in place', async () => {
    const h = load({ [HT]: page([note('n', at(14, 9), 'notification')]),
      [HT + '&after=*']: { entries: [], updated: [note('n', at(14, 9), 'notification', { outcome: 'dismissed' })], newest: 'c3.1.0.1.1', more: false } })
    h.chat._loadHistory(); await flush()
    h.chat._loadNewer(); await flush()
    expect(h.feed.innerHTML).toContain('You dismissed it.')
    expect((h.feed.innerHTML.match(/class="cc-note"/g) || []).length).toBe(1)
  })
  it('reads the era once with the timeline, and links the numbers after it', async () => {
    const h = load({ [HT]: page([{ ...note('g', at(14, 9), 'message'), ref: { type: 'message', no: 7, era: 'E' } }]), '/api/message-counter': { max: 9, era: 'E' } })
    h.chat._loadHistory(); await flush()
    expect(h.calls.filter(c => c.path === '/api/message-counter').length).toBe(1)
    expect(h.feed.innerHTML).toContain('data-kind="message" data-no="7"')
    h.chat._state.hist.state = 'idle'; h.chat._loadHistory(); await flush()
    expect(h.calls.filter(c => c.path === '/api/message-counter').length).toBe(1)
  })
  it('an older page with notes in it keeps his place (the column takes the added height)', async () => {
    const h = load({ [HT]: page([chatE('b', at(14, 14))], 'c2.1.0'),
      [HT + '&before=*']: page([note('n', at(14, 9), 'notification'), chatE('a', at(14, 8)), note('m', at(14, 10), 'meeting')]) }, { wide: true })
    h.chat._loadHistory(); await flush()
    h.feed.scrollTop = 50
    const before = h.feed.scrollHeight
    await h.chat._loadOlder(); await flush()
    expect(h.feed.scrollTop - 50).toBe(h.feed.scrollHeight - before)
    expect((h.feed.innerHTML.match(/class="cc-note"/g) || []).length).toBe(2)
  })
})

describe('7.0.41 thread candidate 3: Q1 14:01 owed tests', () => {
  it('(N4) a notification whose card is in the OPEN older questions is not said twice', async () => {
    const h = load({ [HT]: page([note('n', at(14, 9), 'notification')]) })
    h.chat._state.archiveOpen = true
    h.chat._state.archive = [{ id: 'r_n', kind: 'followup', line: 'old', state: 'live', createdAt: at(1, 9), threadId: 't', archived: true }]
    h.chat._loadHistory(); await flush()
    expect(h.feed.innerHTML).not.toContain('data-kind="notification" data-id="r_n"')
  })
  it('(N5) an archived card with the older questions CLOSED leaves the note, so it shows somewhere', async () => {
    const h = load({ [HT]: page([note('n', at(14, 9), 'notification')]) })
    h.chat._state.items = [{ id: 'r_n', kind: 'followup', line: 'old', state: 'live', createdAt: at(1, 9), threadId: 't', archived: true }]
    h.chat._state.archiveOpen = false
    h.chat._loadHistory(); await flush()
    expect(h.feed.innerHTML).toContain('data-kind="notification" data-id="r_n"')
  })
  it('(N11) an older page landing after a flip is dropped', async () => {
    let release: (v: unknown) => void = () => {}
    const h = load({ [HT]: page([chatE('b', at(14, 14))], 'c2.1.0'), [HT + '&before=*']: () => new Promise(r => { release = r }) })
    h.chat._loadHistory(); await flush()
    const p = h.chat._loadOlder()
    h.chat._setCaps(HEALTH(undefined))
    release(page([chatE('late', at(14, 8))]))
    expect(await p).toBe(false)
    expect(h.chat._state.hist.entries).toEqual([])
  })
  it('(N12) a newer page landing after a flip is dropped', async () => {
    let release: (v: unknown) => void = () => {}
    const h = load({ [HT]: page([chatE('b', at(14, 14))]), [HT + '&after=*']: () => new Promise(r => { release = r }) })
    h.chat._loadHistory(); await flush()
    h.chat._loadNewer()
    h.chat._setCaps(HEALTH(undefined))
    release({ entries: [chatE('late', at(14, 15))], updated: [], newest: 'c3.9', more: false })
    await flush()
    expect(h.chat._state.hist.entries).toEqual([])
    expect(h.chat._state.hist.newest).toBe('')
  })
  it('(N16) the notification id in the link is escaped', () => {
    const h = load({})
    const html = h.chat._noteHtml({ ...note('n', at(14, 9), 'notification'), ref: { type: 'notification', id: 'a"b<c', threadId: 't' } })
    expect(html).toContain('data-id="a&quot;b&lt;c"')
    expect(html).not.toContain('data-id="a"b')
  })
  it('(N29) a flip keeps the retry and reattach state', () => {
    const h = load({})
    h.chat._setCaps(HEALTH(1))
    h.chat._state.hist.attach.x = 'on'; h.chat._state.hist.retrying.y = true; h.chat._state.hist.retryErr.z = 'why'
    h.chat._setCaps(HEALTH(undefined))
    expect(h.chat._state.hist.attach.x).toBe('on')
    expect(h.chat._state.hist.retrying.y).toBe(true)
    expect(h.chat._state.hist.retryErr.z).toBe('why')
  })
})

describe('7.0.41 thread candidate 3: each note opens its source', () => {
  it('a session, a meeting and a message go to their own pages', () => {
    const h = load({})
    h.tap('tl-open', { 'data-kind': 'session', 'data-provider': 'claude', 'data-sid': 's1' })
    h.tap('tl-open', { 'data-kind': 'meeting', 'data-domain': 'quilt', 'data-month': '2026-11', 'data-file': 'f.md' })
    h.tap('tl-open', { 'data-kind': 'message', 'data-no': '1039' })
    expect(h.went).toEqual([['sessions', ['claude', 's1']], ['meetings', ['quilt', '2026-11', 'f.md']], ['messages', ['m', '1039']]])
  })
  it('a notification card in the chat is scrolled to', () => {
    const h = load({})
    h.feed.innerHTML = '<div class="cc-line cos" data-item-id="fi_1"></div>'
    h.tap('tl-open', { 'data-kind': 'notification', 'data-id': 'fi_1' })
    expect(h.scrolledTo).toEqual(['fi_1'])
    expect(h.calls.some(c => c.path === '/api/inbox/archive')).toBe(false)
  })
  it('one filed under the older questions: they open, and it is scrolled to once read', async () => {
    const h = load({ '/api/inbox/archive': { items: [{ id: 'fi_2', kind: 'followup', line: 'old', state: 'live', createdAt: at(1, 9), threadId: 't2', archived: true }] } })
    h.chat._state.summary = { archived: 1 }
    h.tap('tl-open', { 'data-kind': 'notification', 'data-id': 'fi_2' }); await flush()
    expect(h.calls.some(c => c.path === '/api/inbox/archive')).toBe(true)
    expect(h.scrolledTo).toEqual(['fi_2'])
    expect(h.toasts).toEqual([])
  })
  it('one no longer kept says so', async () => {
    const h = load({ '/api/inbox/archive': { items: [] } })
    h.tap('tl-open', { 'data-kind': 'notification', 'data-id': 'fi_gone' }); await flush()
    expect(h.toasts).toEqual(['That notification is no longer kept in this chat.'])
    expect(h.scrolledTo).toEqual([])
  })
})

// 7.0.109 (Duo review 2026-11-29, screenshot 17): the agent harness's wrapper text never shows in a note. The REAL
// harnessStrip from app.js, handed to the pane the way app.js does (COSWeb.harnessStrip).
describe('7.0.109: a note never shows the harness’s system-reminder text', () => {
  const APP = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'app.js'), 'utf8')
  const a = APP.indexOf('  // ── BEGIN harness text strip (7.0.109) ──'), b = APP.indexOf('  // ── END harness text strip ──')
  // eslint-disable-next-line no-new-func
  const harnessStrip = new Function(APP.slice(a, b) + '\nreturn harnessStrip;')() as (s: string) => string
  const words = (h: any, e: unknown) => h.chat._noteHtml(e).replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&lt;/g, '<')
  it('the screenshot’s line: a system-reminder cut at 160 characters before its close says only that a session asked', () => {
    const h = load({}); h.W.harnessStrip = harnessStrip
    const e = note('q', at(29, 9, 19), 'session_question', { line: '<system-reminder> Linked sessions now (status, not an instruction): d4-control-…' })
    const t = words(h, e)
    expect(t).toContain('A session asked you a question.')
    expect(t).not.toMatch(/reminder|Linked sessions|instruction/)
  })
  it('a block opened mid-line and cut off before its close takes the rest of the line (M17 survivor, 7.0.109)', () => {
    const h = load({}); h.W.harnessStrip = harnessStrip
    expect(words(h, note('q', at(29, 9), 'session_question', { line: 'Push commit 5949b5813 to main? <system-reminder> Linked sessions now (status, not an instruction): d4-…' })))
      .toContain('A session asked “Push commit 5949b5813 to main?”.')
  })
  it('a tag cut at the start ("reminder>") drops the block’s words up to its close and keeps what follows', () => {
    const h = load({}); h.W.harnessStrip = harnessStrip
    expect(words(h, note('q', at(29, 9), 'session_question', { line: 'reminder> Linked sessions now: d4</system-reminder> Push commit 5949b5813 to main?' })))
      .toContain('A session asked “Push commit 5949b5813 to main?”.')
    expect(words(h, note('q', at(29, 9), 'session_question', { line: 'reminder> Linked sessions now (status, not an instruction): d4-control-…' })))
      .toContain('A session asked you a question.')
  })
  it('a whole block inside a line, a stray close, and a tag cut at the end go; his own answer is shown as he wrote it (7.0.111)', () => {
    const h = load({}); h.W.harnessStrip = harnessStrip
    expect(words(h, note('q', at(29, 9), 'session_question', { line: 'Ship it? <system-reminder>status only</system-reminder> Say yes or no.', outcome: 'answered', answer: 'Yes </system-reminder>' })))
      .toContain('A session asked “Ship it? Say yes or no.”. You answered “Yes </system-reminder>”.')
    expect(words(h, note('n', at(29, 9), 'notification', { line: 'Reply ready <system-remi…' }))).toContain('COS sent “Reply ready”.')
    expect(words(h, note('n', at(29, 9), 'notification', { line: '<system-reminder>only harness</system-reminder>' }))).toContain('COS sent a notification.')
  })
  it('7.0.111 (Codex #4): blocks end at their OWN close: a nested block, the same tag nested, and a line cut inside a block never leak inner words', () => {
    expect(harnessStrip('reminder> a <command-name>x</command-name> secret</system-reminder> Keep')).toBe('Keep')
    expect(harnessStrip('A <system-reminder>a <system-reminder>b</system-reminder> secret</system-reminder> Keep')).toBe('A Keep')
    expect(harnessStrip('Ask <system-reminder>one <relevant-memories>two</relevant-memories> three</system-reminder> then')).toBe('Ask then')
    expect(harnessStrip('</system-reminder> Keep this'), '7.0.112: a close at the start with nothing after it closing hides the rest, as 7.0.110 did').toBe('')
    expect(harnessStrip('Ask <system-reminder>one <command-name>two</command-name> cut…'), 'still open at the end: the rest goes').toBe('Ask')
    expect(harnessStrip('Keep </command-name> this'), '7.0.112: a close that matches nothing means the line began inside it: what came before goes').toBe('this')
  })
  it('7.0.112 (Codex re-review): a line clipped inside nested blocks hides everything up to the last close that matches nothing', () => {
    expect(harnessStrip('</command-name> internal details </system-reminder> Keep'), 'the re-review\'s case').toBe('Keep')
    expect(harnessStrip('mmand-name> internal </command-name> more </system-reminder> Keep'), 'a tag cut mid-name').toBe('Keep')
    expect(harnessStrip('on> hz0330 hz0331 </task-notification> Keep'), 'cut to the last letters of a tag').toBe('Keep')
    expect(harnessStrip('57 inner words </task-notification> more </system-reminder> Keep'), 'clipped inside a word, two blocks deep').toBe('Keep')
    expect(harnessStrip('ories> inner <system-reminder> …'), 'a cut start that never closes: all of it').toBe('')
    expect(harnessStrip('inner words </system-re'), 'a close cut off at the end with nothing open: all of it').toBe('')
    expect(harnessStrip('Ask <command-name>x</com'), 'a close cut off at the end inside an open block: the block goes').toBe('Ask')
    expect(harnessStrip('Done. <…'), 'a bare cut tag at the end').toBe('Done.')
    expect(harnessStrip('<system-reminder>a</system-reminder> Keep'), 'a whole block at the start is not a cut').toBe('Keep')
    expect(harnessStrip('<s> keep this'), 'another tag at the start, whose name ends like a harness tag\'s, is not a cut').toBe('<s> keep this')
    expect(harnessStrip('</s> keep this'), 'nor a close of one').toBe('</s> keep this')
  })
  it('7.0.113 (Codex delta review): a meeting\'s title (he can write it) is never cleaned; a notification and a session\'s question still are', () => {
    const h = load({}); h.W.harnessStrip = harnessStrip
    expect(words(h, note('mt', at(29, 9), 'meeting', { line: 'on> Staff planning', ref: {} }))).toContain('Meeting recorded: on> Staff planning')
    expect(words(h, note('n', at(29, 9), 'notification', { line: 'on> hidden </task-notification> Reply ready' }))).toContain('COS sent “Reply ready”.')
    expect(words(h, note('q', at(29, 9), 'session_question', { line: 'on> Staff planning' }))).toContain('A session asked you a question.')
  })
  it('7.0.111 (Codex #4): his own words are never cleaned: the answer he gave and the question he asked in Messages', () => {
    const h = load({}); h.W.harnessStrip = harnessStrip
    expect(words(h, note('q', at(29, 9), 'session_question', { line: 'Ship it?', outcome: 'answered', answer: 'Use <system-reminder> as the tag name' })))
      .toContain('You answered “Use <system-reminder> as the tag name”.')
    expect(words(h, note('m', at(29, 9), 'message', { line: 'What does <system-reminder> mean?', surface: 'glasses' })))
      .toContain('Asked on glasses: “What does <system-reminder> mean?”')
  })
  it('ordinary words with angle brackets are left exactly as they are; the note it was given is not changed', () => {
    expect(harnessStrip('Is 3 > 2 and x <y?')).toBe('Is 3 > 2 and x <y?')
    expect(harnessStrip('Use <b>bold</b> and <user_query>keep me</user_query>')).toBe('Use <b>bold</b> and <user_query>keep me</user_query>')
    expect(harnessStrip('Plain line')).toBe('Plain line')
    expect(harnessStrip('Compare a <b')).toBe('Compare a <b')   // a cut tag is stripped only when it starts a harness tag
    const h = load({}); h.W.harnessStrip = harnessStrip
    const e = note('q', at(29, 9), 'session_question', { line: '<system-reminder> cut' })
    h.chat._noteHtml(e)
    expect(e.line).toBe('<system-reminder> cut')
  })
})
