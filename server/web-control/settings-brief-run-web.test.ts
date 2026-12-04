/**
 * Settings, Work and agents, Morning brief: the Last run row said the run's status code ("submit_failed", "completed").
 * Lead 2026-12-04 (follow-up to Anand slide 9, from slide 7's words for a routine's run): it says what happened in plain
 * words, for every status a run view can carry (lib/morning-brief-scheduler.ts listRuns), and never the code. The time
 * stays the row's value, so the line does not repeat it. Runs the real panes/settings.js in a vm with a fake COSWeb.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'panes', 'settings.js'), 'utf8')
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)) }
const FIRED = '2026-12-03T13:00:12.000Z'

async function lastRunRow(lastRun: Record<string, unknown> | null) {
  const pane: any = { innerHTML: '', addEventListener: () => {}, querySelectorAll: () => [], querySelector: () => null, classList: { contains: () => false, toggle() {}, add() {}, remove() {} } }
  let defn: any = null
  const answers: Record<string, unknown> = {
    '/api/health': { status: 'ok' }, '/api/domains': { domains: [] },
    '/api/morning-brief': { config: { enabled: true, time: '07:00', timezone: 'America/Chicago', days: [1, 2, 3, 4, 5] }, status: { nextRunAt: null, lastRun } },
  }
  const W: any = {
    $: (id: string) => (id === 'pane-settings' ? pane : null), esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    md: (s: unknown) => String(s), state: { serverName: 'Mac' }, skeletonRows: () => '', toast() {}, copyText: () => Promise.resolve(), parseRoute: () => ({ pane: 'settings', args: [] }),
    go() {}, setCrumb() {}, armTap: () => true, petPrefs: () => ({}), setPetPrefs() {}, resetTodayBrief() {}, clock: () => '4:00 PM',
    registerPane: (_n: string, d: any) => { defn = d },
    api: (path: string) => { const key = path.split('?')[0]!; return key in answers ? Promise.resolve(answers[key]) : Promise.reject(Object.assign(new Error('404'), { status: 404 })) },
  }
  const ctx = vm.createContext({ window: { COSWeb: W }, document: { activeElement: null, getElementById: () => null }, console, Promise, Number, String, isFinite, Date, Array, Object, JSON, Math, setTimeout, clearTimeout })
  vm.runInContext(SRC, ctx)
  defn.load([]); await flush()
  const html: string = pane.innerHTML
  const m = /<div class="cx-set-row"><div class="cx-set-text"><span class="cx-set-name">Last run<\/span>(?:<span class="cx-set-desc">([^<]*)<\/span>)?<\/div><span class="cx-set-value">([^<]*)<\/span><\/div>/.exec(html)
  return m ? { line: m[1] ?? '', value: m[2]! } : null
}
const run = (o: Record<string, unknown>) => ({ id: 'r1', day: '2026-12-03', trigger: 'scheduled', attempt: 1, firedAt: FIRED, clientJobId: 'c', generation: 1, sessionId: 's', ...o })

describe('Morning brief Last run: plain words for every run status, never the code', () => {
  const WORDS: Array<[string, Record<string, unknown>, string]> = [
    ['completed', { status: 'completed', completedAt: '2026-12-03T13:03:00.000Z', preview: 'CALENDAR No meetings today.' }, 'Finished.'],
    ['completed, its answer no longer kept', { status: 'completed' }, 'Finished.'],
    ['completed with no answer', { status: 'completed', completedAt: '2026-12-03T13:03:00.000Z' }, 'Finished with no answer.'],
    ['failed', { status: 'failed', error: { code: 'provider_failed', message: 'x' } }, 'Didn’t run. The run failed.'],
    ['interrupted', { status: 'interrupted' }, 'Didn’t run. The run failed.'],
    ['submit_failed', { status: 'submit_failed', submitError: { code: 'x', message: 'y' } }, 'Didn’t run. The run failed.'],
    ['canceled', { status: 'canceled' }, 'Stopped before it finished.'],
    ['submitting', { status: 'submitting' }, 'Running now.'],
    ['queued', { status: 'queued' }, 'Running now.'],
    ['accepted', { status: 'accepted' }, 'Running now.'],
    ['starting', { status: 'starting' }, 'Running now.'],
    ['running', { status: 'running' }, 'Running now.'],
    ['answer_ready', { status: 'answer_ready' }, 'Running now.'],
    ['unknown', { status: 'unknown' }, ''],
    ['a status this page does not know', { status: 'paused_by_gremlins' }, ''],
  ]
  for (const [name, o, words] of WORDS) {
    it(name, async () => {
      const r = await lastRunRow(run(o))
      expect(r, 'the row is drawn, with its time').not.toBe(null)
      expect(r!.value).not.toBe('')
      expect(r!.line).toBe(words)
      expect(r!.line, 'never the code itself').not.toBe(o.status)
      expect(r!.line).not.toMatch(/_|gremlins|^[a-z]+$/)
    })
  }
  it('no last run: no row', async () => {
    expect(await lastRunRow(null)).toBe(null)
  })
})
