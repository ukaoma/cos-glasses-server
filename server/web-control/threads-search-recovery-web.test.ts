/**
 * Control audit P3 for Threads. Runs the real panes/threads.js in a vm with a fake COSWeb.
 *  - A failed lookup is a failure (offline or not) with its own Try again, never "No threads match that lookup."
 *  - A successful empty answer still says "No threads match"; a lookup still running says so.
 *  - Only the newest lookup lands: an older answer or rejection cannot replace the current search, even for the same text.
 *  - A failed first load offers Try again; an older list read cannot replace a newer one.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'panes', 'threads.js'), 'utf8')
const ROWS = { threads: [{ id: 't1', name: 'Pricing page rebuild' }, { id: 't2', name: 'Webinar dates' }] }
const NO_MATCH = 'No threads match that lookup.'
const unreachable = () => Object.assign(new Error('Could not reach COS on your Mac. Check that it is awake and on Tailscale, then try again.'), { code: 'unreachable' })

type Call = { path: string; q: string; res: (v: unknown) => void; rej: (e: unknown) => void }

function load(opts: { onLine?: boolean } = {}) {
  const listeners: Record<string, (e: unknown) => void> = {}
  const pane: any = { innerHTML: '', addEventListener: (t: string, fn: (e: unknown) => void) => { listeners[t] = fn }, querySelectorAll: () => [], querySelector: () => null }
  const calls: Call[] = []
  let defn: any = null
  const W: any = {
    $: (id: string) => (id === 'pane-threads' ? pane : null), esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    md: (s: unknown) => String(s), skeletonRows: () => '', toast() {}, copyText: () => Promise.resolve(), parseRoute: () => ({ pane: 'threads', args: [] }),
    go() {}, setCrumb() {}, clock: () => '4:00 PM', registerPane: (_n: string, d: any) => { defn = d },
    // Every read waits until the test answers it, so the order of answers is the test's to choose.
    api: (path: string) => new Promise((res, rej) => {
      const m = /[?&]q=([^&]*)/.exec(path)
      calls.push({ path: path.split('?')[0]!, q: m ? decodeURIComponent(m[1]!) : '', res, rej })
    }),
  }
  const navigator = { onLine: opts.onLine !== false }
  const timers: Array<() => void> = []
  const ctx = vm.createContext({ window: { COSWeb: W }, document: { activeElement: null }, navigator, console, Promise, Number, String, Date, Array, Object, JSON, Math,
    encodeURIComponent, setTimeout: (fn: () => void) => { timers.push(fn); return timers.length }, clearTimeout: () => {} })
  vm.runInContext(SRC, ctx)
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setImmediate(r)) }
  const click = (act: string) => listeners.click!({ target: { closest: (sel: string) => (sel === '[data-th]' ? { getAttribute: (k: string) => (k === 'data-th' ? act : null) } : null) } })
  const typeAndSubmit = (q: string) => {
    listeners.input!({ target: { id: 'th-q', value: q } })
    listeners.submit!({ target: { matches: (s: string) => s === '[data-th-form]' }, preventDefault() {} })
  }
  const pending = (path: string) => calls.filter(c => c.path === path)
  const searches = () => pending('/api/threads/search')
  /** Answer the first-load reads (list and context status). */
  const answerList = async (ok = true) => {
    for (const c of calls.splice(0).filter(c => c.path !== '/api/threads/search')) {
      if (c.path === '/api/threads') ok ? c.res(ROWS) : c.rej(unreachable()); else c.res({ threads: { available: true, active: 2, total: 2 } })
    }
    await flush()
  }
  const html = () => pane.innerHTML as string
  return { open: async () => { defn.load([]); await flush() }, click, typeAndSubmit, calls, searches, pending, answerList, flush, html, navigator }
}

describe('Control audit P3: Threads lookup states', () => {
  it('a lookup that fails offline says so with Try again, not "No threads match"', async () => {
    const h = load(); await h.open(); await h.answerList()
    h.typeAndSubmit('pricing'); await h.flush()
    expect(h.html(), 'running').toContain('Looking up threads')
    h.searches()[0]!.rej(unreachable()); await h.flush()
    expect(h.html()).not.toContain(NO_MATCH)
    expect(h.html()).toContain('th-search-fail')
    expect(h.html()).toContain('The lookup did not reach your Mac.')
    expect(h.html()).toMatch(/data-th="search-retry">Try again</)
  })
  it('the browser being offline names the device, not the Mac', async () => {
    const h = load({ onLine: false }); await h.open(); await h.answerList()
    h.typeAndSubmit('pricing'); await h.flush()
    h.searches()[0]!.rej(unreachable()); await h.flush()
    expect(h.html()).toContain('This device is offline.')
    expect(h.html()).toContain('Connect, then try again.')
    expect(h.html()).not.toContain(NO_MATCH)
  })
  it('a server refusal is a failure too, with its own words', async () => {
    const h = load(); await h.open(); await h.answerList()
    h.typeAndSubmit('pricing'); await h.flush()
    h.searches()[0]!.rej(Object.assign(new Error('The thread index is rebuilding.'), { status: 503 })); await h.flush()
    expect(h.html()).toContain('The lookup failed.')
    expect(h.html()).toContain('The thread index is rebuilding.')
    expect(h.html()).not.toContain(NO_MATCH)
  })
  it('Try again runs the lookup again and a success replaces the failure', async () => {
    const h = load(); await h.open(); await h.answerList()
    h.typeAndSubmit('pricing'); await h.flush()
    h.searches()[0]!.rej(unreachable()); await h.flush()
    h.click('search-retry'); await h.flush()
    expect(h.searches()).toHaveLength(2)
    expect(h.searches()[1]!.q).toBe('pricing')
    expect(h.html(), 'retrying shows the lookup running').toContain('Looking up threads')
    expect(h.html()).not.toContain('th-search-fail')
    h.searches()[1]!.res({ hits: [{ id: 't1', title: 'Pricing page rebuild', match: 'keyword' }], semanticAvailable: true }); await h.flush()
    expect(h.html()).toContain('Pricing page rebuild')
    expect(h.html()).not.toContain('th-search-fail')
  })
  it('a successful empty answer is still a real "No threads match"', async () => {
    const h = load(); await h.open(); await h.answerList()
    h.typeAndSubmit('zzzz'); await h.flush()
    h.searches()[0]!.res({ hits: [], semanticAvailable: true }); await h.flush()
    expect(h.html()).toContain(NO_MATCH)
    expect(h.html()).not.toContain('th-search-fail')
  })
  it('a failed retry keeps the hits an earlier answer gave the same text, with the failure line', async () => {
    const h = load(); await h.open(); await h.answerList()
    h.typeAndSubmit('pricing'); await h.flush()
    h.searches()[0]!.res({ hits: [{ id: 't1', title: 'Pricing page rebuild' }] }); await h.flush()
    h.click('refresh'); await h.flush()   // Refresh reads the list again and repeats the lookup
    const again = h.searches()[1]!
    again.rej(unreachable()); await h.flush()
    expect(h.html()).toContain('Pricing page rebuild')
    expect(h.html()).toContain('th-search-fail')
    expect(h.html()).not.toContain(NO_MATCH)
  })
})

describe('Control audit P3: only the newest lookup lands', () => {
  it('an older lookup failing after a newer one succeeded does not replace it', async () => {
    const h = load(); await h.open(); await h.answerList()
    h.typeAndSubmit('pri'); await h.flush()
    h.typeAndSubmit('pricing'); await h.flush()
    const [old, cur] = h.searches()
    cur!.res({ hits: [{ id: 't1', title: 'Pricing page rebuild' }] }); await h.flush()
    old!.rej(unreachable()); await h.flush()
    expect(h.html()).toContain('Pricing page rebuild')
    expect(h.html()).not.toContain('th-search-fail')
  })
  it('an older lookup for the same text, rejected late, cannot replace the newer answer', async () => {
    const h = load(); await h.open(); await h.answerList()
    h.typeAndSubmit('pricing'); await h.flush()
    h.click('search-retry'); await h.flush()   // a second lookup for the same words
    const [old, cur] = h.searches()
    cur!.res({ hits: [{ id: 't2', title: 'Webinar dates' }] }); await h.flush()
    old!.rej(unreachable()); await h.flush()
    expect(h.html()).toContain('Webinar dates')
    expect(h.html()).not.toContain('th-search-fail')
  })
  it('an older lookup succeeding late cannot replace the newer one for the same text', async () => {
    const h = load(); await h.open(); await h.answerList()
    h.typeAndSubmit('pricing'); await h.flush()
    h.click('search-retry'); await h.flush()
    const [old, cur] = h.searches()
    cur!.res({ hits: [{ id: 't2', title: 'Webinar dates' }] }); await h.flush()
    old!.res({ hits: [{ id: 't1', title: 'Pricing page rebuild' }] }); await h.flush()
    expect(h.html()).toContain('Webinar dates')
    expect(h.html()).not.toContain('Pricing page rebuild')
  })
  it('a lookup failing after the search was cleared paints nothing', async () => {
    const h = load(); await h.open(); await h.answerList()
    h.typeAndSubmit('pricing'); await h.flush()
    h.click('clear'); await h.flush()
    h.searches()[0]!.rej(unreachable()); await h.flush()
    expect(h.html()).not.toContain('th-search-fail')
    expect(h.html()).toContain('Webinar dates')   // the list is back
  })
})

describe('Control audit P3: Threads list load', () => {
  it('a failed first load offers Try again, and Try again reads the list', async () => {
    const h = load(); await h.open(); await h.answerList(false)
    expect(h.html()).toContain('cx-notice warn')
    expect(h.html()).toContain('Could not reach COS on your Mac.')
    expect(h.html()).toMatch(/data-th="refresh">Try again</)
    h.click('refresh'); await h.flush()
    expect(h.pending('/api/threads')).toHaveLength(1)
    await h.answerList(true)
    expect(h.html()).toContain('Pricing page rebuild')
    expect(h.html()).not.toContain('cx-notice warn')
  })
  it('an older list read answering after a newer one does not replace it', async () => {
    const h = load(); await h.open()
    const first = h.pending('/api/threads')[0]!
    h.click('refresh'); await h.flush()
    const second = h.pending('/api/threads')[1]!
    for (const s of h.pending('/api/context/status')) s.res(null)
    second.res({ threads: [{ id: 't3', name: 'Newest list' }] }); await h.flush()
    first.rej(unreachable()); await h.flush()
    expect(h.html()).toContain('Newest list')
    expect(h.html()).not.toMatch(/Could not refresh/)
  })
  it('an older list read succeeding late does not replace the newer list', async () => {
    const h = load(); await h.open()
    const first = h.pending('/api/threads')[0]!
    h.click('refresh'); await h.flush()
    const second = h.pending('/api/threads')[1]!
    for (const s of h.pending('/api/context/status')) s.res(null)
    second.res({ threads: [{ id: 't3', name: 'Newest list' }] }); await h.flush()
    first.res(ROWS); await h.flush()
    expect(h.html()).toContain('Newest list')
    expect(h.html()).not.toContain('Pricing page rebuild')
  })
})
