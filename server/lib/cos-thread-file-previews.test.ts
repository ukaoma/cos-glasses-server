import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionOutputImages } from './agent-session-output-images.js'
import { threadFilePreviews } from './cos-thread-file-previews.js'
import { confirmedThreadSourceKinds } from './cos-thread-job-sources.js'
import type { CosThreadEntryLookup } from './cos-thread.js'
import type { JobTrailDraft } from './job-trail.js'
import { QueryJobStore } from './query-job-store.js'
import type { QueryJobProviderLinkage } from './query-job-types.js'

const clientId = 'aaaaaaaa-2222-4333-8444-bbbbbbbbbbbb'
const claudeId = '11111111-2222-4333-8444-555555555555'
const codexId = '019f0000-1111-7222-8333-444444444444'
const at = '2026-11-19T14:00:00Z'
const entry: CosThreadEntryLookup = { sessionId: 'cos-thread-fixture', clientId, messageNo: null, at, query: 'Check the file.' }
const temps: string[] = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function write(path: string, bytes: string) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, bytes)
}

function setup() {
  const home = mkdtempSync(join(tmpdir(), 'cos-thread-file-preview-'))
  temps.push(home)
  const workspace = join(home, 'fixture-project')
  const jobs = join(home, 'durable-jobs')
  const open = async () => {
    const store = new QueryJobStore({ root: jobs, bootId: 'file-preview-fixture', now: () => new Date(at) })
    await store.init()
    return store
  }
  vi.stubEnv('COS_AGENT_SESSIONS_HOME', home)
  vi.stubEnv('CODEX_HOME', join(home, '.codex'))
  vi.stubEnv('COS_WEB_SESSION_FILES', undefined)
  return { home, workspace, open }
}

function claudeRows(cwd: string, calls: Array<[id: string, path: string, ok?: boolean]>) {
  const row = (type: 'user' | 'assistant', content: unknown[], extra = {}) => ({
    type, cwd, sessionId: claudeId, timestamp: at, message: { role: type, content }, ...extra,
  })
  return [
    row('user', [{ type: 'text', text: 'Check the files.' }]),
    ...calls.flatMap(([id, path, ok = true]) => [
      row('assistant', [{ type: 'tool_use', name: 'Read', id, input: { file_path: path } }]),
      row('user', [{ type: 'tool_result', tool_use_id: id, is_error: !ok, content: 'Private fixture tool output.' }], {
        toolUseResult: { type: 'text', file: { filePath: path } },
      }),
    ]),
    row('assistant', [{ type: 'text', text: 'Reviewed the files.' }]),
  ]
}

function writeClaude(home: string, cwd: string, calls: Array<[id: string, path: string, ok?: boolean]>) {
  const transcript = join(home, '.claude', 'projects', 'fixture-project', `${claudeId}.jsonl`)
  write(transcript, claudeRows(cwd, calls).map(row => JSON.stringify(row)).join('\n') + '\n')
}

function writeCodex(home: string, cwd: string, id: string, path: string) {
  const message = (role: 'user' | 'assistant', text: string) => ({
    type: 'response_item', timestamp: at, payload: { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] },
  })
  const rows = [
    { type: 'session_meta', timestamp: at, payload: { id: codexId, cwd } },
    message('user', 'Check the file.'),
    { type: 'event_msg', timestamp: at, payload: { type: 'item_completed', item: { type: 'ImageView', id, path } } },
    message('assistant', 'Reviewed the file.'),
  ]
  write(join(home, '.codex', 'sessions', '2026', '11', '19', `rollout-2026-11-19T14-00-00-${codexId}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
}

const step = (call: string, verb: 'read' | 'search' | 'bash' = 'read'): JobTrailDraft =>
  ({ kind: 'tool', call, verb, target: '/Users/fixture/private-job-target.md', detail: '' })
const completion = (call: string, ok = true): JobTrailDraft =>
  ({ kind: 'status', state: 'working', tool_outcome: { call, ok, detail: 'Private fixture job outcome.' } })

async function completedJob(store: QueryJobStore, generation: number, linkage: QueryJobProviderLinkage, trail: JobTrailDraft[]) {
  const { job } = await store.admit({
    clientJobId: clientId, generation, query: entry.query, sessionId: entry.sessionId, activityToolMode: 'status',
  })
  await store.markStarting(job.jobId)
  await store.markRunning(job.jobId, linkage)
  for (const row of trail) await store.appendTrail(job.jobId, row)
  await store.markAnswerReady(job.jobId, 'Answer')
  await store.complete(job.jobId, { text: 'Answer', ...linkage })
}

describe('pinned COS file sources', () => {
  it('joins the current durable generation to its exact Claude read even with same-name files', async () => {
    const { home, workspace, open } = setup()
    const earlierId = 'toolu_earlier_fixture_read'
    const currentId = 'toolu_current_fixture_read'
    const unrelatedId = 'toolu_unrelated_fixture'
    const older = join(workspace, 'old', 'Report.md')
    const current = join(workspace, 'current', 'Report.md')
    const unrelated = join(workspace, 'elsewhere', 'Unrelated.md')
    write(older, 'Earlier generation.')
    write(current, 'Current generation.')
    write(unrelated, 'Not part of this job.')
    writeClaude(home, workspace, [[earlierId, older], [currentId, current], [unrelatedId, unrelated]])
    const store = await open()
    const linkage = { provider: 'claude', cliSessionId: claudeId, codexThreadId: codexId } as const
    await completedJob(store, 1, linkage, [step(earlierId), completion(earlierId)])
    await completedJob(store, 2, linkage, [
      step(currentId), step('search_fixture_call', 'search'), completion('search_fixture_call'), completion(currentId),
    ])
    const reopened = await open()
    const readJob = vi.fn((id: string, generation: number) => reopened.findByClientGeneration(id, generation))
    const found = await threadFilePreviews(entry, 2, readJob)
    expect(readJob.mock.calls).toEqual([[clientId, 2]])
    expect(found).toMatchObject({
      provider: 'claude', sessionId: claudeId,
      sources: [{ kind: 'file', label: 'Report.md', preview: { name: 'Report.md', kind: 'markdown', state: 'available' } }],
    })
    expect(found.sources).toHaveLength(1)
    const source = found.sources[0]
    if (source.kind !== 'file' || !source.preview) throw new Error('Missing file preview.')
    const opened = await agentSessionOutputImages.previewFile('claude', claudeId, source.preview.id)
    expect(opened.status === 'ok' && opened.bytes.toString()).toBe('Current generation.')
    expect(JSON.stringify(found)).not.toMatch(/fixture-project|private-job-target|toolu_|Unrelated/)
    expect(confirmedThreadSourceKinds((await readJob(clientId, 2))?.trail)).toEqual(['file', 'search'])
    expect(await threadFilePreviews(entry, 2, () => readJob(clientId, 1))).toEqual({ sources: [] })
  })

  it('uses the recorded Codex native thread and refuses a different provider or client session', async () => {
    const { home, workspace, open } = setup()
    const id = 'call_current_codex_fixture'
    const path = join(workspace, 'Diagram.png')
    write(path, 'Codex fixture bytes.')
    writeCodex(home, workspace, id, path)
    const store = await open()
    await completedJob(store, 1, { provider: 'codex', codexThreadId: codexId, cliSessionId: claudeId }, [step(id), completion(id)])
    const reopened = await open()
    const job = (await reopened.findByClientGeneration(clientId, 1))!
    const found = await threadFilePreviews(entry, 1, async () => job)
    expect(found).toMatchObject({ provider: 'codex', sessionId: codexId, sources: [{ kind: 'file', label: 'Diagram.png', preview: { kind: 'image' } }] })
    expect(await threadFilePreviews(entry, 1, async () => ({ ...job, provider: 'claude' }))).toEqual({ sources: [] })
    expect(await threadFilePreviews(entry, 1, async () => ({ ...job, sessionId: 'different-cos-session' }))).toEqual({ sources: [] })
  })

  it('omits unmatched, failed, ambiguous and ordinal job receipts', async () => {
    const { home, workspace, open } = setup()
    const unrelated = 'toolu_unrelated_native_read'
    const failed = 'toolu_job_failure_fixture'
    const nativeFailed = 'toolu_native_failure_fixture'
    const ambiguous = 'toolu_conflicting_outcomes'
    const newCall = 'toolu_running_native_only'
    const repeated = 'toolu_duplicate_native_id'
    const calls: Array<[string, string, boolean?]> = [
      [unrelated, join(workspace, 'Unrelated.md')], [failed, join(workspace, 'Job Failure.md')],
      [nativeFailed, join(workspace, 'Native Failure.md'), false], [ambiguous, join(workspace, 'Ambiguous.md')],
      [repeated, join(workspace, 'First.md')], [repeated, join(workspace, 'Second.md')],
      ['ordinal_1', join(workspace, 'Ordinal.md')],
    ]
    for (const [, path] of calls) write(path, 'Fixture.')
    writeClaude(home, workspace, calls)
    const store = await open()
    await completedJob(store, 1, { provider: 'claude', cliSessionId: claudeId }, [
      step(failed), completion(failed, false), step(nativeFailed), completion(nativeFailed),
      step(repeated), completion(repeated), step(ambiguous), completion(ambiguous), completion(ambiguous, false), step(newCall), completion(newCall), step('ordinal_1'), completion('ordinal_1'),
    ])
    const reopened = await open()
    expect(await threadFilePreviews(entry, 1, (id, generation) => reopened.findByClientGeneration(id, generation))).toEqual({ sources: [] })
  })

  it('checks the file switch before looking for a job or transcript', async () => {
    const readJob = vi.fn(async () => undefined)
    vi.stubEnv('COS_WEB_SESSION_FILES', '0')
    expect(await threadFilePreviews(entry, 1, readJob)).toEqual({ sources: [] })
    expect(readJob).not.toHaveBeenCalled()
  })
})
