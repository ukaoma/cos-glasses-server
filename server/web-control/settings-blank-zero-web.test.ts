/**
 * Control audit P2 and P3 for Settings. Runs the real panes/settings.js in a vm with a fake COSWeb.
 *  - P2: an emptied number field reads as '' and Number('') is 0, which "Interruptions a day" accepts as a real choice
 *    (no interruptions). A blank number or time field is an unfinished edit: nothing is sent, the saved value comes
 *    back and the status line says so. A typed 0 still saves as 0.
 *  - P3: a first load where every read fails says so with Try again instead of a page of empty sections; Try again
 *    reads again and a success fills the page.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'panes', 'settings.js'), 'utf8')

const P2 = { settings: { pings: { on: true, dailyCap: 3, perSource: 2, gapMinutes: 30, quietStart: '21:00', quietEnd: '08:00', weekendsQuiet: true, firstBanner: '09:00',
  sources: { prep: true, agent: true, followups: true } }, checkin: { weekday: 1 } } }
const HEALTH = { status: 'ok', server_version: '7.0.93', capabilities: { dropIt: { enabled: true, p2Settings: true } } }

function load(opts: { down?: boolean } = {}) {
  const listeners: Record<string, (e: unknown) => void> = {}
  const pane: any = { innerHTML: '', addEventListener: (t: string, fn: (e: unknown) => void) => { listeners[t] = fn }, querySelectorAll: () => [], querySelector: () => null,
    classList: { contains: () => false, toggle() {}, add() {}, remove() {} } }
  const status = { textContent: '', error: false, classList: { toggle(_c: string, on: boolean) { status.error = on } } }
  let down = !!opts.down
  const answers: Record<string, unknown> = { '/api/health': HEALTH, '/api/drops/settings/p2': P2, '/api/domains': { domains: [] } }
  const writes: Array<{ path: string; body: any }> = []
  let defn: any = null
  const W: any = {
    $: (id: string) => (id === 'pane-settings' ? pane : id === 'settings-status' ? status : null), esc: (s: unknown) => String(s), md: (s: unknown) => String(s),
    state: { serverName: 'Mac' }, skeletonRows: () => '<i class="skeleton-marker"></i>', toast() {}, copyText: () => Promise.resolve(), parseRoute: () => ({ pane: 'settings', args: [] }),
    go() {}, setCrumb() {}, armTap: () => true, petPrefs: () => ({}), setPetPrefs() {}, resetTodayBrief() {}, clock: () => '4:00 PM',
    registerPane: (_n: string, d: any) => { defn = d },
    api: (path: string, o: { method?: string; body?: unknown } = {}) => {
      const key = path.split('?')[0]!
      if (o.method && o.method !== 'GET') {
        writes.push({ path: key, body: o.body })
        // The server merges the partial PUT and answers the whole saved settings.
        const next = JSON.parse(JSON.stringify(P2.settings))
        const b = o.body as any
        if (b && b.pings) Object.assign(next.pings, b.pings)
        return Promise.resolve({ settings: next })
      }
      if (down) return Promise.reject(Object.assign(new Error('Could not reach COS on your Mac.'), { code: 'unreachable' }))
      return key in answers ? Promise.resolve(answers[key]) : Promise.reject(Object.assign(new Error('404'), { status: 404 }))
    },
  }
  const ctx = vm.createContext({ window: { COSWeb: W }, document: { activeElement: null, getElementById: () => null }, console, Promise, Number, String, isFinite, Date, Array, Object, JSON, Math, setTimeout, clearTimeout })
  vm.runInContext(SRC, ctx)
  const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)) }
  const click = (act: string) => listeners.click!({ target: { closest: (sel: string) => (sel === '[data-set]' ? { getAttribute: (k: string) => (k === 'data-set' ? act : null) } : null) } })
  /** A p2 field as the browser hands it to the change handler. */
  const field = (path: string, type: 'number' | 'time', value: string, min?: number, max?: number) => {
    const attrs: Record<string, string> = { 'data-p2': path, ...(min != null ? { min: String(min) } : {}), ...(max != null ? { max: String(max) } : {}) }
    const f: any = { type, tagName: 'INPUT', value, id: '', getAttribute: (k: string) => (k in attrs ? attrs[k] : null) }
    f.closest = (sel: string) => (sel === '[data-p2]' ? f : null)
    return f
  }
  const change = async (f: unknown) => { listeners.change!({ target: f }); await flush() }
  return { open: async () => { defn.load([]); await flush() }, click, flush, field, change, writes, status, pane, setDown: (v: boolean) => { down = v } }
}

describe('Control audit P2: a blank number is not zero', () => {
  it('an emptied "Interruptions a day" sends nothing, shows the saved 3 again and says why', async () => {
    const h = load(); await h.open()
    expect(h.pane.innerHTML).toContain('data-p2="pings.dailyCap"')
    const f = h.field('pings.dailyCap', 'number', '', 0, 20)
    await h.change(f)
    expect(h.writes, 'no PUT for a blank field').toEqual([])
    expect(f.value).toBe('3')
    expect(h.status.textContent).toBe('Type a number from 0 to 20. Nothing was saved.')
    expect(h.status.error).toBe(true)
  })
  it('a field holding only spaces is blank too', async () => {
    const h = load(); await h.open()
    const f = h.field('pings.gapMinutes', 'number', '   ', 0, 240)
    await h.change(f)
    expect(h.writes).toEqual([])
    expect(f.value).toBe('30')
  })
  it('a typed 0 is a real choice and saves as 0', async () => {
    const h = load(); await h.open()
    const f = h.field('pings.dailyCap', 'number', '0', 0, 20)
    await h.change(f)
    expect(h.writes).toEqual([{ path: '/api/drops/settings/p2', body: { pings: { dailyCap: 0 } } }])
    expect(f.value).toBe('0')
  })
  it('a save after a blank edit clears the "Nothing was saved" line', async () => {
    const h = load(); await h.open()
    await h.change(h.field('pings.dailyCap', 'number', '', 0, 20))
    expect(h.status.error).toBe(true)
    await h.change(h.field('pings.dailyCap', 'number', '5', 0, 20))
    expect(h.writes).toHaveLength(1)
    expect(h.status.textContent).toBe('')
    expect(h.status.error).toBe(false)
  })
  it('a cleared time field sends nothing and shows the saved time again', async () => {
    const h = load(); await h.open()
    const f = h.field('pings.quietStart', 'time', '')
    await h.change(f)
    expect(h.writes).toEqual([])
    expect(f.value).toBe('21:00')
    expect(h.status.textContent).toBe('Pick a time. Nothing was saved.')
  })
  it('a changed time still saves', async () => {
    const h = load(); await h.open()
    await h.change(h.field('pings.quietStart', 'time', '22:30'))
    expect(h.writes).toEqual([{ path: '/api/drops/settings/p2', body: { pings: { quietStart: '22:30' } } }])
  })
})

describe('Control audit P3: a cold Settings load that fails says so', () => {
  it('every read failing on first open shows the failure and Try again, not empty sections or a skeleton', async () => {
    const h = load({ down: true }); await h.open()
    const html = h.pane.innerHTML as string
    expect(html).toContain('set-load-fail')
    expect(html).toContain('Settings could not be read from your Mac.')
    expect(html).toMatch(/data-set="refresh">Try again</)
    expect(html).not.toContain('skeleton-marker')
    expect(html).not.toContain('set-cat-reach')
    expect(html, 'not the refresh line: nothing was shown before').not.toContain('Could not refresh')
    // This browser's own settings still show.
    expect(html).toContain('data-theme-choice')
  })
  it('Try again reads again; while it runs the page shows loading, and a success fills it', async () => {
    const h = load({ down: true }); await h.open()
    h.setDown(false)
    h.click('refresh')
    expect(h.pane.innerHTML).toContain('skeleton-marker')
    expect(h.pane.innerHTML).not.toContain('set-load-fail')
    await h.flush()
    expect(h.pane.innerHTML).not.toContain('set-load-fail')
    expect(h.pane.innerHTML).toContain('set-cat-reach')
    expect(h.pane.innerHTML).toContain('data-p2="pings.dailyCap"')
  })
  it('Try again that fails again keeps the failure on screen', async () => {
    const h = load({ down: true }); await h.open()
    h.click('refresh'); await h.flush()
    expect(h.pane.innerHTML).toContain('set-load-fail')
  })
  it('a first load where only some reads fail is not a failure', async () => {
    const h = load(); await h.open()
    expect(h.pane.innerHTML).not.toContain('set-load-fail')
    expect(h.pane.innerHTML).toContain('set-cat-general')
  })
})
