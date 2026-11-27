import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// PH plan P1: the rest of today under Next up (app.js loadCalendarLater). Runs the real app.js text against fakes.
const HERE = dirname(fileURLToPath(import.meta.url))
const APP = readFileSync(join(HERE, 'app.js'), 'utf8')
const HTML = readFileSync(join(HERE, 'index.html'), 'utf8')

class El {
  innerHTML = ''
  hidden = true
  classList = { add: (c: string) => { if (c === 'hidden') this.hidden = true }, toggle: (c: string, on: boolean) => { if (c === 'hidden') this.hidden = on } }
}
const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c]!)

function load(answer: unknown | Error) {
  const start = APP.indexOf('  function loadCalendarLater(n, d)'), end = APP.indexOf('  function prepNext()')
  expect(start, 'loadCalendarLater').toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const box = new El()
  const calls: string[] = []
  const deps = {
    $: (id: string) => (id === 'next-later' ? box : null), esc, TODAY: { gen: 1 },
    toDate: (v: unknown) => (v ? new Date(String(v)) : null),
    clock: (d: Date) => `${d.getUTCHours()}:${String(d.getUTCMinutes()).padStart(2, '0')}`,
    api: (path: string) => { calls.push(path); return answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer) },
  }
  // eslint-disable-next-line no-new-func
  const fn = new Function('deps', 'with (deps) {\n' + APP.slice(start, end) + '\nreturn loadCalendarLater;\n}')(deps)
  return { box, calls, respond: (next: unknown) => { answer = next }, run: (n: unknown, d: Date | null) => { fn(n, d); return new Promise(r => setTimeout(r, 0)) } }
}

const NEXT = { title: 'Pipeline review', time: '2026-11-09T15:00:00Z' }
const row = (title: string, start: string, extra: Record<string, unknown> = {}) => ({ title, start, end: null, allDay: false, calendar: 'Work', meetingUrl: null, ...extra })

describe('Today: later today under Next up', () => {
  it('the markup has the block, hidden until it has rows', () => {
    expect(HTML).toContain('id="next-later" class="next-later hidden"')
  })

  it('lists the rest, skipping the event Next up already shows, and escapes titles', async () => {
    const t = load({ connected: true, stale: false, asOf: null, next: [row('Pipeline review', '2026-11-09T15:00:00Z'), row('1:1 <Gina>', '2026-11-09T16:00:00Z'), row('Standup', '2026-11-09T17:00:00Z')] })
    await t.run(NEXT, new Date(NEXT.time))
    expect(t.calls).toEqual(['/api/calendar/today'])
    expect(t.box.hidden).toBe(false)
    expect(t.box.innerHTML).not.toContain('Pipeline review')
    expect(t.box.innerHTML).toContain('1:1 &lt;Gina&gt;')
    expect(t.box.innerHTML).toContain('Standup')
    expect(t.box.innerHTML).not.toContain('Calendar as of')
  })

  // Today round 2 (Miles 11/09): 5 rows in all (the event above plus up to 4), then "+N more today" opening Meetings.
  it('lists up to four more under the event above, then "+N more today" for what is left past the rows shown', async () => {
    const next = [row('Pipeline review', '2026-11-09T15:00:00Z'), ...[16, 17, 18, 19].map(h => row(`M${h}`, `2026-11-09T${h}:00:00Z`))]
    const t = load({ connected: true, stale: false, asOf: null, remainingCount: 8, next })
    await t.run(NEXT, new Date(NEXT.time))
    expect(t.box.innerHTML.match(/class="later-row"/g)).toHaveLength(4)
    for (const h of [16, 17, 18, 19]) expect(t.box.innerHTML).toContain(`M${h}`)
    // 8 left today, 5 on screen (the event above and 4 rows): 3 more.
    expect(t.box.innerHTML).toContain('<button type="button" class="link-btn later-more" data-goto="meetings">+3 more today</button>')
  })

  it('no "+N more" when every meeting left today is on screen', async () => {
    const t = load({ connected: true, stale: false, asOf: null, remainingCount: 3, next: [row('Pipeline review', NEXT.time), row('A', '2026-11-09T16:00:00Z'), row('B', '2026-11-09T17:00:00Z')] })
    await t.run(NEXT, new Date(NEXT.time))
    expect(t.box.innerHTML.match(/class="later-row"/g)).toHaveLength(2)
    expect(t.box.innerHTML).not.toContain('more today')
  })

  it('retains rows on a transient failure for the same event and clears the retry on recovery', async () => {
    const reading = { connected: true, next: [row('Standup', '2026-11-09T17:00:00Z')] }
    const t = load(reading)
    const time = new Date(NEXT.time)
    await t.run(NEXT, time)
    t.respond(new Error('offline'))
    await t.run(NEXT, time)
    expect(t.box.innerHTML).toContain('Standup')
    expect(t.box.innerHTML).toContain('Retry calendar')
    t.respond(reading)
    await t.run(NEXT, time)
    expect(t.box.innerHTML).not.toContain('Retry calendar')
    t.respond(new Error('offline'))
    await t.run({ ...NEXT, title: 'Other event' }, time)
    expect(t.box.hidden).toBe(true)
    expect(t.box.innerHTML).not.toContain('Standup')
  })

  it('an aging snapshot says when it was read', async () => {
    const t = load({ connected: true, stale: true, asOf: '2026-11-09T14:40:00Z', next: [row('Standup', '2026-11-09T17:00:00Z')] })
    await t.run(NEXT, new Date(NEXT.time))
    expect(t.box.innerHTML).toContain('Calendar as of 14:40')
  })

  it('no Next up event: hidden, and the calendar is not asked', async () => {
    const t = load({ connected: true, stale: false, next: [row('Standup', '2026-11-09T17:00:00Z')] })
    t.box.hidden = false
    await t.run(null, null)
    expect(t.box.hidden).toBe(true)
    expect(t.calls).toEqual([])
  })

  it('Today load asks for it right after renderNext, never inside it', () => {
    const render = APP.slice(APP.indexOf('  function renderNext(w) {'), APP.indexOf('  function prepNext()'))
    expect(render.slice(0, render.indexOf('  // PH plan P1: the rest of today'))).not.toContain('loadCalendarLater(')
    expect(APP).toMatch(/renderNext\(welcome\);\n[^\n]*\n\s+var nx = welcome && welcome\.nextEvent;\n\s+loadCalendarLater\(nx, nx && toDate\(nx\.time\)\);/)
  })

  it('not connected, a failed read, or nothing more keeps it hidden', async () => {
    for (const answer of [{ connected: false, next: [] }, new Error('down'), { connected: true, stale: false, next: [row('Pipeline review', NEXT.time)] }]) {
      const t = load(answer)
      t.box.hidden = false
      await t.run(NEXT, new Date(NEXT.time))
      expect(t.box.hidden).toBe(true)
    }
  })
})
