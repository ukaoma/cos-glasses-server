// 2026-12-05: /api/health and the meeting-audio retention pass must not block the event loop on a
// large archive. On Miles's Mac the archive held 68 sessions and 25,161 chunk WAVs; the old health
// path stat-walked all of them on the loop (2.0 s), and the 60 s cleanup tick walked them twice
// (2.7 to 5.4 s). Those walks were most of the "[event-loop] stalled" lines behind the phone's
// "Server updates: Reconnecting". This file builds a 40,000-chunk archive and measures the
// longest gap of a 5 ms timer while the work runs.
import express from 'express'
import type { Server } from 'node:http'
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { dataPath } from '../lib/data-dir.js'
import { healthRouter } from './health.js'
import {
  invalidateMeetingAudioStats, meetingAudioStats, meetingAudioStatsAsync, runMeetingAudioRetentionAsync,
} from '../lib/meeting-audio-archive.js'

const SESSIONS = 100
const CHUNKS = 400
/**
 * The budget is relative to a synchronous walk of the same fixture on the same machine, measured
 * first: the work under test may block the loop for at most a quarter of it. The old code IS that
 * walk (health ran it inline), so it cannot pass, however fast the disk or warm the cache. Stats on
 * a fresh temp folder are hot (about 5 us each, so 40k take about 230 ms here); on the cloned real
 * archive they took 40 to 80 us each, so the same walk blocked 0.9 to 2.0 s.
 */
let syncWalkMs = 0
const budgetMs = () => syncWalkMs / 4

async function worstBlockDuring(work: () => Promise<unknown>): Promise<number> {
  let last = performance.now()
  let worst = 0
  const timer = setInterval(() => {
    const now = performance.now()
    worst = Math.max(worst, now - last - 5)
    last = now
  }, 5)
  try {
    await work()
    await new Promise(resolve => setTimeout(resolve, 20))
  } finally {
    clearInterval(timer)
  }
  return worst
}

let server: Server | null = null
let base = ''

beforeAll(async () => {
  const root = dataPath('meeting-audio')
  for (let s = 0; s < SESSIONS; s++) {
    const dir = join(root, `meeting_${1_700_000_000_000 + s}_fixture`)
    mkdirSync(dir, { recursive: true })
    for (let c = 0; c < CHUNKS; c++) writeFileSync(join(dir, `chunk_${String(c).padStart(4, '0')}.wav`), 'RIFF')
  }
  const app = express()
  app.use('/api', healthRouter)
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  const addr = server!.address()
  base = typeof addr === 'object' && addr ? `http://127.0.0.1:${addr.port}` : ''
}, 120_000)

afterAll(async () => { await new Promise<void>(resolve => server ? server.close(() => resolve()) : resolve()) })

describe('event-loop budget on a 40,000-chunk meeting-audio archive', () => {
  it('the fixture is big enough that a synchronous walk breaks the budget', () => {
    invalidateMeetingAudioStats()
    const t0 = performance.now()
    const sync = meetingAudioStats()
    syncWalkMs = performance.now() - t0
    expect(sync.sessions).toBe(SESSIONS)
    // Guards the test itself: below this the budget is too small to separate a sync walk
    // from ordinary loop jitter.
    expect(syncWalkMs).toBeGreaterThan(40)
  }, 60_000)

  it('GET /api/health answers with the archive counts without blocking the loop past the budget', async () => {
    invalidateMeetingAudioStats()
    let body: any = null
    const worst = await worstBlockDuring(async () => {
      body = await (await fetch(`${base}/api/health`)).json()
    })
    expect(body.reviewAudio?.sessions ?? body.review_audio?.sessions ?? findSessions(body)).toBe(SESSIONS)
    console.log(`[budget] sync walk ${Math.round(syncWalkMs)} ms; /api/health worst block ${Math.round(worst)} ms`)
    expect(worst).toBeLessThan(budgetMs())
  }, 60_000)

  it('the retention pass and the async stats stay inside the budget and agree with the sync figure', async () => {
    invalidateMeetingAudioStats()
    let result: Awaited<ReturnType<typeof runMeetingAudioRetentionAsync>> | null = null
    let stats: Awaited<ReturnType<typeof meetingAudioStatsAsync>> | null = null
    const worst = await worstBlockDuring(async () => {
      result = await runMeetingAudioRetentionAsync(Date.now())
      stats = await meetingAudioStatsAsync()
    })
    expect(result!.swept.removed).toEqual([])
    expect(result!.swept.retained).toHaveLength(SESSIONS)
    expect(result!.capped.evicted).toEqual([])
    expect(result!.capped.bytesBefore).toBe(SESSIONS * CHUNKS * 4)
    invalidateMeetingAudioStats()
    expect(stats).toEqual({ ...meetingAudioStats(), oldestAgeHours: stats!.oldestAgeHours })
    console.log(`[budget] sync walk ${Math.round(syncWalkMs)} ms; retention + stats worst block ${Math.round(worst)} ms`)
    expect(worst).toBeLessThan(budgetMs())
  }, 60_000)

  it('the 60 s cleanup tick runs the async retention pass, never the synchronous one', () => {
    const source = readFileSync(new URL('./transcribe-stream.ts', import.meta.url), 'utf8')
    expect(source).toContain('runMeetingAudioRetentionAsync()')
    expect(source).not.toMatch(/\brunMeetingAudioRetention\(\)/)
  })
})

/** The archive block's key in the health body, wherever it sits. */
function findSessions(body: unknown): number | undefined {
  const stack: unknown[] = [body]
  while (stack.length) {
    const node = stack.pop()
    if (!node || typeof node !== 'object') continue
    const record = node as Record<string, unknown>
    if (typeof record.sessions === 'number' && typeof record.retentionDays === 'number') return record.sessions
    stack.push(...Object.values(record))
  }
  return undefined
}
