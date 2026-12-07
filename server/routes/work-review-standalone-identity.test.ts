// 7.0.131: "Meeting review was refused (HTTP 409)" on a Mac without the COS pipeline (Chelsie, 2026-12-07, a 19-minute
// Mac recording). Control sends the recordId of the library row it shows. For a standalone recording with a chunk
// sidecar that row is `standalone:<sessionId>` (withStandaloneIdentity on store.list(), which reads the sidecar), but the
// review resolver built its id from store.detail(), which never carries a sessionId, so it said
// `standalone:<domain>:<month>:<file>` and assertRecord refused with meeting_identity_changed. Every Mac and G2 capture
// saved on such a Mac has a sidecar, so every review there was refused. A Mac with the COS operations tree never took
// this path. Runs the real MeetingStore, the real resolver and the real review runtime in a private data home.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const ID = 'mac_abcdef01-2345-6789-abcd-0123456789ab'
let root = ''
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cos review identity '))
  vi.stubEnv('COS_DATA_DIR', join(root, 'data')); vi.stubEnv('COS_OPERATIONS_DIR', ''); vi.stubEnv('COS_SCRIPTS_DIR', ''); vi.stubEnv('COS_MEETINGS_ROOT', '')
  vi.resetModules()
})
afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); rmSync(root, { recursive: true, force: true }) })

async function savedMacMeeting() {
  const mac = await import('../lib/mac-recording.js')
  const { MeetingStore } = await import('../lib/meeting-store.js')
  const meetings = await import('./meetings.js')
  const startTime = Date.UTC(2026, 11, 7, 20, 1)
  mac.registerMacRecording({ captureId: ID, startTime, sourceType: 'mac_system_audio' })
  const store = new MeetingStore(join(root, 'data', 'recordings'))
  const chunk = (text: string, ms: number) => ({ text, speaker: 'Person A', timestamp: startTime + ms, speakerPolicy: 'high-confidence' })
  const chunks = [chunk('We agreed to send the pricing sheet on Thursday.', 4000), chunk('Dana owns the rollout plan.', 60_000)]
  store.save({ sessionId: ID, startTime, durationMs: 19 * 60_000, title: 'Pricing sync', domain: 'personal', transcript: chunks.map(c => `[${c.speaker}]: ${c.text}`).join('\n'),
    chunks, chunkEntries: chunks.map((c, i) => ({ chunkIndex: i, chunk: c })) } as any)
  const rows = meetings.withMacStoreRows([], store.list(), 50)
  expect(rows).toHaveLength(1)
  return { store, meetings, row: rows[0]! }
}

describe('a standalone Mac recording keeps one identity from the library row to the review', () => {
  it('the resolver names the same recordId as the library row Control shows', async () => {
    const { store, meetings, row } = await savedMacMeeting()
    expect(row.recordId).toBe(`standalone:${ID}`)
    const detail = meetings.resolveSavedMeetingDetail({ domain: row.domain, month: row.month!, filename: row.filename }, store, {} as any)
    expect(detail.recordId).toBe(row.recordId)
  })
  it('a review of that row is admitted, not refused with meeting_identity_changed', async () => {
    const { store, meetings, row } = await savedMacMeeting()
    const { WorkReviewRuntime } = await import('../lib/work-review-runtime.js')
    const { WorkReviewStore } = await import('../lib/work-review-store.js')
    const runtime = new WorkReviewRuntime({ store: new WorkReviewStore(join(root, 'data', 'work-reviews')),
      resolveMeeting: d => meetings.resolveSavedMeetingDetail(d, store, {} as any),
      models: async () => [{ id: 'opus', provider: 'claude', title: 'Claude opus · read-only review', available: true }],
      listTasks: async () => [], currentMessageEra: () => 'era', jobs: { submit: vi.fn(async () => { throw new Error('not in this test') }), getByClientGeneration: async () => null } })
    const descriptor = { domain: row.domain, month: row.month!, filename: row.filename, recordId: row.recordId! }
    const result = await runtime.request({ meeting: descriptor, model: 'opus' }).catch((e: any) => ({ refused: e.code, status: e.status }))
    expect(result).not.toHaveProperty('refused')
    expect((result as any).review.canonicalMeetingId).toBe(`standalone:${ID}`)
    // A recordId that really names another meeting is still refused.
    await expect(runtime.request({ meeting: { ...descriptor, recordId: 'standalone:mac_00000000-0000-0000-0000-000000000000' }, model: 'opus' }))
      .rejects.toMatchObject({ code: 'meeting_identity_changed', status: 409,
        context: { sentRecordId: 'standalone:mac_00000000-0000-0000-0000-000000000000', resolvedRecordId: `standalone:${ID}` } })
    ;(runtime as any).stop?.()
  })
  it('a refused model names the ones that are available, and a second model points at the existing review', async () => {
    const { store, meetings, row } = await savedMacMeeting()
    const { WorkReviewRuntime } = await import('../lib/work-review-runtime.js')
    const { WorkReviewStore } = await import('../lib/work-review-store.js')
    const runtime = new WorkReviewRuntime({ store: new WorkReviewStore(join(root, 'data', 'work-reviews')),
      resolveMeeting: d => meetings.resolveSavedMeetingDetail(d, store, {} as any),
      models: async () => [{ id: 'opus', provider: 'claude', title: 'Claude opus', available: false, reason: 'not signed in' },
        { id: 'sonnet', provider: 'claude', title: 'Claude sonnet', available: true }, { id: 'codex-frontier', provider: 'codex', title: 'codex', available: true }],
      listTasks: async () => [], currentMessageEra: () => 'era', jobs: { submit: vi.fn(async () => { throw new Error('not in this test') }), getByClientGeneration: async () => null } })
    const meeting = { domain: row.domain, month: row.month!, filename: row.filename, recordId: row.recordId! }
    const refused = await runtime.request({ meeting, model: 'opus' }).catch((e: any) => e)
    expect(refused).toMatchObject({ code: 'review_model_unavailable', status: 409, reply: { availableModels: [{ id: 'sonnet', title: 'Claude sonnet' }] } })
    expect(refused.context).toMatchObject({ model: 'opus', reason: 'not signed in', availableModels: 'sonnet' })
    const made = await runtime.request({ meeting, model: 'sonnet' }) as any
    const conflict = await runtime.request({ meeting, model: 'opus' }).catch((e: any) => e)
    expect(conflict).toMatchObject({ code: 'review_model_conflict_use_existing', reply: { existingReviewId: made.review.id, existingModel: 'sonnet' } })
    ;(runtime as any).stop?.()
  })
})
