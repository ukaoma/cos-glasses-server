// 2026-12-05: GET /api/meetings lists on a worker thread. Same rows as the main-thread walk, and the
// event loop keeps running while it reads every scribe.
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listCosOperationsMeetings } from './cos-operations-meetings.js'
import {
  listCosOperationsMeetingsOffThread, meetingListWorkerStats, resetMeetingListWorkerForTests,
} from './meeting-list-offthread.js'

const DOMAINS = ['quilt', 'personal']
const MONTHS = ['2026-09', '2026-10', '2026-11', '2026-12']
const PER_MONTH = 300
const BODY = `\n## Summary\n${'A line of meeting summary text that the list regexes walk over. '.repeat(60)}\n\n## Transcript\n${'**Speaker 1:** words words words words words words.\n'.repeat(120)}`

let root = ''
const saved = process.env.COS_OPERATIONS_DIR

async function worstBlockDuring(work: () => Promise<unknown>): Promise<number> {
  let last = performance.now()
  let worst = 0
  const timer = setInterval(() => { const now = performance.now(); worst = Math.max(worst, now - last - 5); last = now }, 5)
  try { await work(); await new Promise(resolve => setTimeout(resolve, 20)) } finally { clearInterval(timer) }
  return worst
}

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'cos-meeting-list-worker-'))
  for (const domain of DOMAINS) {
    for (const month of MONTHS) {
      const dir = join(root, domain, 'meetings', month)
      mkdirSync(dir, { recursive: true })
      for (let i = 0; i < PER_MONTH; i++) {
        const day = String((i % 28) + 1).padStart(2, '0')
        writeFileSync(join(dir, `${month}-${day}_Meeting_${domain}_${i}.md`),
          `# Meeting ${domain} ${month} ${i}\n\n**Date** | ${month}-${day} 10:${String(i % 60).padStart(2, '0')} |\n${BODY}`)
      }
    }
  }
  process.env.COS_OPERATIONS_DIR = root
}, 120_000)

afterAll(() => {
  resetMeetingListWorkerForTests()
  if (saved === undefined) delete process.env.COS_OPERATIONS_DIR; else process.env.COS_OPERATIONS_DIR = saved
  rmSync(root, { recursive: true, force: true })
})

describe('meeting list worker', () => {
  let syncMs = 0

  it('returns exactly the rows the main-thread walk returns, from the worker', async () => {
    resetMeetingListWorkerForTests()
    const t0 = performance.now()
    const expected = listCosOperationsMeetings({ limit: 50 })
    syncMs = performance.now() - t0
    expect(expected).toHaveLength(50)
    const rows = await listCosOperationsMeetingsOffThread({ limit: 50 })
    expect(rows).toEqual(expected)
    const dayRows = await listCosOperationsMeetingsOffThread({ day: '2026-11-03' })
    expect(dayRows).toEqual(listCosOperationsMeetings({ day: '2026-11-03' }))
    const stats = meetingListWorkerStats()
    expect(stats.fallbackCalls).toBe(0)
    expect(stats.workerCalls).toBe(2)
    expect(stats.running).toBe(true)
  }, 120_000)

  it('keeps the event loop under a quarter of the main-thread walk while it lists', async () => {
    // Guards the test itself: the fixture must be big enough to separate a walk from jitter.
    expect(syncMs).toBeGreaterThan(40)
    let rows: unknown[] = []
    const worst = await worstBlockDuring(async () => { rows = await listCosOperationsMeetingsOffThread({ limit: 50 }) })
    console.log(`[budget] main-thread list ${Math.round(syncMs)} ms; worker list worst block ${Math.round(worst)} ms`)
    expect(rows).toHaveLength(50)
    expect(worst).toBeLessThan(syncMs / 4)
  }, 120_000)

  it('shares one walk between identical concurrent queries, giving each caller its own rows', async () => {
    const before = meetingListWorkerStats().workerCalls
    const [a, b] = await Promise.all([
      listCosOperationsMeetingsOffThread({ limit: 20 }),
      listCosOperationsMeetingsOffThread({ limit: 20 }),
    ])
    expect(a).toEqual(b)
    expect(a).not.toBe(b)
    expect(a[0]).not.toBe(b[0])
    expect(meetingListWorkerStats().workerCalls - before).toBe(1)
  }, 120_000)

  it('falls back to the main-thread walk when the worker is switched off', async () => {
    process.env.COS_MEETING_LIST_WORKER = '0'
    try {
      const before = meetingListWorkerStats().fallbackCalls
      expect(await listCosOperationsMeetingsOffThread({ limit: 5 })).toEqual(listCosOperationsMeetings({ limit: 5 }))
      expect(meetingListWorkerStats().fallbackCalls - before).toBe(1)
    } finally {
      delete process.env.COS_MEETING_LIST_WORKER
    }
  })

  it('GET /api/meetings awaits the worker at every operations call site', () => {
    const source = readFileSync(new URL('../routes/meetings.ts', import.meta.url), 'utf8')
    expect(source.match(/await listCosOperationsMeetingsOffThread\(/g)).toHaveLength(3)
    expect(source).not.toMatch(/\blistCosOperationsMeetings\(/)
  })
})
