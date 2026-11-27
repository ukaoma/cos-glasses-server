import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  callModelStreaming: vi.fn(),
  emitDisplay: vi.fn(),
  resolveAttachments: vi.fn(),
  associate: vi.fn(),
  findExchanges: vi.fn(),
  reconcileExchange: vi.fn(),
  removeExchanges: vi.fn(),
  flushConversation: vi.fn(),
  exchanges: [] as Array<Record<string, unknown>>,
}))

vi.mock('./model-router.js', () => ({
  callModelStreaming: mocks.callModelStreaming,
  acquireModelSessionRunLock: vi.fn(async () => () => {}),
}))
vi.mock('./display-bus.js', () => ({ emitDisplay: mocks.emitDisplay }))
vi.mock('./query-attachments.js', () => ({ resolveQueryAttachments: mocks.resolveAttachments }))
vi.mock('./media-store.js', () => ({ getMediaStore: () => ({ associate: mocks.associate }) }))
vi.mock('./conversation.js', () => ({
  isCosThreadSession: () => false,  // 7.0.39: no COS thread conversations in this suite
  getOrCreateSession: (requested?: string) => requested ?? 'runtime-session',
  findExchangesByJobIdentity: mocks.findExchanges,
  reconcileExchangeByJobIdentity: mocks.reconcileExchange,
  removeExchangesByJobIdentity: mocks.removeExchanges,
  flushConversationToDisk: mocks.flushConversation,
}))

const requestRef = {
  id: `m_${'1'.repeat(24)}`,
  kind: 'user_photo' as const,
  mime: 'image/jpeg' as const,
  width: 100,
  height: 100,
  createdAt: '2026-07-17T12:00:00.000Z',
}
const outputRef = {
  id: `m_${'2'.repeat(24)}`,
  kind: 'generated_visual' as const,
  mime: 'image/png' as const,
  width: 288,
  height: 144,
  createdAt: '2026-07-17T12:00:01.000Z',
}

let root = ''

beforeEach(async () => {
  vi.resetModules()
  vi.clearAllMocks()
  root = await mkdtemp(join(tmpdir(), 'cos-public-query-runtime-'))
  // Isolate from live ~/.cos-glasses/data/message-era.json — otherwise admission
  // rejects with message_era_mismatch whenever a reset era exists on the machine.
  process.env.COS_DATA_DIR = root
  process.env.COS_DURABLE_QUERY_JOBS = '1'
  process.env.COS_QUERY_JOB_DIR = root

  mocks.resolveAttachments.mockImplementation(async (body: Record<string, unknown>) => {
    const hasAttachment = Array.isArray(body.attachmentIds) || Array.isArray(body.images)
    return {
      ids: hasAttachment ? [requestRef.id] : [],
      refs: hasAttachment ? [requestRef] : [],
      inputs: Array.isArray(body.attachmentIds)
        ? [{ path: '/provider-only/test-image.jpg', attachment: requestRef, deleteAfterRun: false }]
        : [],
    }
  })
  mocks.associate.mockResolvedValue(undefined)
  mocks.exchanges.length = 0
  mocks.findExchanges.mockImplementation((_sessionId: string, identity: { clientJobId: string; generation: number }) => (
    mocks.exchanges.filter(exchange => exchange.clientJobId === identity.clientJobId
      && exchange.generation === identity.generation)
  ))
  mocks.reconcileExchange.mockImplementation((
    _sessionId: string,
    identity: { clientJobId: string; generation: number },
    role: 'user' | 'assistant',
    content: string,
    globalMsgNum?: number,
    attachments?: unknown[],
    messageEra?: string,
  ) => ({
    exchange: (() => {
      const matching = mocks.exchanges.filter(exchange => exchange.role === role
        && exchange.clientJobId === identity.clientJobId
        && exchange.generation === identity.generation)
      const exchange = matching[0] ?? { role, timestamp: Date.now(), ...identity }
      Object.assign(exchange, { content, globalMsgNum, attachments, messageEra })
      if (matching.length === 0) mocks.exchanges.push(exchange)
      for (const duplicate of matching.slice(1)) mocks.exchanges.splice(mocks.exchanges.indexOf(duplicate), 1)
      return exchange
    })(),
    created: !mocks.exchanges.some(exchange => exchange.role === role
      && exchange.clientJobId === identity.clientJobId
      && exchange.generation === identity.generation),
  }))
  mocks.removeExchanges.mockImplementation((_sessionId: string, identity: { clientJobId: string; generation: number }) => {
    const before = mocks.exchanges.length
    for (let index = mocks.exchanges.length - 1; index >= 0; index--) {
      const exchange = mocks.exchanges[index]
      if (exchange.clientJobId === identity.clientJobId && exchange.generation === identity.generation) {
        mocks.exchanges.splice(index, 1)
      }
    }
    return before - mocks.exchanges.length
  })
  mocks.callModelStreaming.mockImplementation(async (
    _query: string,
    sessionId: string,
    callbacks: Record<string, (...args: any[]) => unknown>,
    _model: unknown,
    _images: unknown,
    _reference: unknown,
    _globalMsgNum: unknown,
    options: Record<string, unknown>,
  ) => {
    await callbacks.onStart?.('codex-frontier', sessionId, undefined, {})
    await callbacks.onProviderProcess?.({
      provider: 'codex',
      runId: 'public-codex-run-1',
      clientJobId: options.clientJobId,
      generation: options.generation,
    })
    callbacks.onChunk?.('durable ')
    await callbacks.onAnswerReady?.('durable answer')
    await callbacks.onDone?.('durable answer', 'codex-frontier', undefined, {
      codexRunId: 'public-codex-run-1',
      outputAttachments: [outputRef],
      outputImageStats: { published: 2, attached: 1, rejected: 1 },
    })
    return sessionId
  })
})

afterEach(async () => {
  delete process.env.COS_DURABLE_QUERY_JOBS
  delete process.env.COS_QUERY_JOB_DIR
  delete process.env.COS_DATA_DIR
  await rm(root, { recursive: true, force: true })
  vi.resetModules()
})

async function waitForCompleted(read: () => Promise<{ status: string }>): Promise<void> {
  const deadline = Date.now() + 3_000
  while (Date.now() < deadline) {
    if ((await read()).status === 'completed') return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('runtime job did not complete')
}

describe('public durable query runtime', () => {
  it('persists provider ownership and terminal output independently of the display subscriber', async () => {
    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    const clientJobId = randomUUID()
    const prepared = await runtime.preparePublicDurableQueryAdmission({
      clientJobId,
      generation: 1,
      query: 'analyze the attached image',
      sessionId: 'runtime-session',
      model: 'codex-frontier',
      globalMsgNum: 12,
      images: ['base64 bytes must not enter the journal'],
    })
    const admission = await runtime.queryJobCoordinator.submit(prepared)
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(admission.job.jobId))

    const snapshot = await runtime.queryJobCoordinator.getSnapshot(admission.job.jobId)
    expect(snapshot).toMatchObject({
      status: 'completed',
      clientJobId,
      generation: 1,
      provider: 'codex',
      resolvedModel: 'codex-frontier',
      codexRunId: 'public-codex-run-1',
      response: 'durable answer',
      attachments: [requestRef, outputRef],
      outputImageStats: { published: 2, attached: 1, rejected: 1 },
    })
    const execution = await runtime.queryJobStore.getExecution(admission.job.jobId)
    expect(execution.request).not.toHaveProperty('images')
    expect(JSON.stringify(execution.request)).not.toContain('base64 bytes')
    expect(JSON.stringify(execution.request)).not.toContain('/provider-only/')
    expect(mocks.associate).toHaveBeenCalledWith([requestRef.id], {
      sessionId: 'runtime-session',
      globalMsgNum: 12,
      messageEra: 'legacy',
    })
    expect(mocks.emitDisplay).toHaveBeenCalledWith(expect.objectContaining({
      type: 'done',
      data: expect.objectContaining({ clientJobId, generation: 1, text: 'durable answer' }),
    }))
    expect(mocks.reconcileExchange).toHaveBeenCalledTimes(2)
    expect(mocks.flushConversation).toHaveBeenCalledTimes(1)
    expect(mocks.callModelStreaming.mock.calls[0][7]).toMatchObject({
      clientJobId,
      generation: 1,
    })
    expect(mocks.callModelStreaming.mock.calls[0][7]).not.toHaveProperty('cursorExecutionMode')
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('6.82.0: a routine job tells the provider its audit caller; a phone job does not', async () => {
    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    const routine = await runtime.queryJobCoordinator.submit(await runtime.preparePublicDurableQueryAdmission({
      clientJobId: randomUUID(), generation: 1, query: 'run the skill', sessionId: 'runtime-session', model: 'sonnet',
      origin: { kind: 'routine', id: 'routine-0123456789' },
    }))
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(routine.job.jobId))
    const phone = await runtime.queryJobCoordinator.submit(await runtime.preparePublicDurableQueryAdmission({
      clientJobId: randomUUID(), generation: 1, query: 'hello', sessionId: 'runtime-session', model: 'sonnet',
    }))
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(phone.job.jobId))
    expect(mocks.callModelStreaming.mock.calls[0][7]).toMatchObject({ auditCaller: 'routine:routine-0123456789' })
    expect(mocks.callModelStreaming.mock.calls[1][7]).not.toHaveProperty('auditCaller')
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('6.97.0: a dispatched task and a meeting review get their own audit caller; a phone job has none', async () => {
    const runtime = await import('./query-job-runtime.js')
    const { noteWorkReviewJob } = await import('./job-audit-caller.js')
    await runtime.initQueryJobRuntime()
    const era = (await runtime.preparePublicDurableQueryAdmission({ clientJobId: randomUUID(), generation: 1, query: 'x', sessionId: 'runtime-session', model: 'sonnet' }) as any).messageEra
    const base = { generation: 1, sessionId: 'runtime-session', model: 'sonnet', messageEra: era, activityToolMode: 'status', attachmentIds: [], attachmentRefs: [] }
    const task = await runtime.queryJobCoordinator.submit({ ...base, clientJobId: randomUUID(), query: 'do the task', origin: { kind: 'task', id: 'abcdefabcdef' }, dispatch: { restricted: true, tools: ['Read'] } } as any)
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(task.job.jobId))
    const reviewId = randomUUID()
    noteWorkReviewJob(reviewId)
    const review = await runtime.queryJobCoordinator.submit({ ...base, clientJobId: reviewId, query: 'review the meeting' } as any)
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(review.job.jobId))
    const phone = await runtime.queryJobCoordinator.submit({ ...base, clientJobId: randomUUID(), query: 'hello' } as any)
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(phone.job.jobId))
    expect(mocks.callModelStreaming.mock.calls[0][7]).toMatchObject({ auditCaller: 'dispatch_task' })
    expect(mocks.callModelStreaming.mock.calls[1][7]).toMatchObject({ auditCaller: 'work_review' })
    expect(mocks.callModelStreaming.mock.calls[2][7]).not.toHaveProperty('auditCaller')
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('6.58.2: a New session carries its name to the provider, and the session it names mid-run lands on the job', async () => {
    const SID = '8f7a53b9-b478-4d88-88e4-4a915b256da5'
    mocks.callModelStreaming.mockImplementationOnce(async (
      _query: string,
      sessionId: string,
      callbacks: Record<string, (...args: any[]) => unknown>,
    ) => {
      await callbacks.onStart?.('opus', sessionId, undefined, {})
      await callbacks.onProviderProcess?.({ provider: 'claude', runId: 'claude-run-9' })
      callbacks.onNativeSession?.({ cliSessionId: SID })
      await new Promise(resolve => setTimeout(resolve, 20))
      // The result names no session: only the mid-run link can have put it on the job.
      await callbacks.onDone?.('named answer', 'opus', undefined, { claudeRunId: 'claude-run-9' })
      return sessionId
    })
    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    const prepared = await runtime.preparePublicDurableQueryAdmission({
      clientJobId: randomUUID(),
      generation: 1,
      query: 'Prepare the next reviewable result',
      sessionId: 'work-session-9',
      model: 'opus',
      sessionName: 'Get the live Small Business Season site URL',
    })
    const admission = await runtime.queryJobCoordinator.submit(prepared)
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(admission.job.jobId))
    expect(mocks.callModelStreaming.mock.calls.at(-1)![7]).toMatchObject({ sessionName: 'Get the live Small Business Season site URL' })
    expect(await runtime.queryJobCoordinator.getSnapshot(admission.job.jobId)).toMatchObject({ status: 'completed', cliSessionId: SID })
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('carries a routine origin onto the bus and both projected exchanges', async () => {
    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    const clientJobId = randomUUID()
    const admission = await runtime.queryJobCoordinator.submit({
      clientJobId,
      generation: 1,
      query: 'the morning brief',
      sessionId: 'runtime-session',
      model: 'codex-frontier',
      globalMsgNum: 78,
      attachmentIds: [],
      attachmentRefs: [],
      activityToolMode: 'status',
      origin: { kind: 'routine', id: 'morning-brief' },
    })
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(admission.job.jobId))
    const stamp = { origin: 'routine', originId: 'morning-brief' }
    expect(mocks.emitDisplay).toHaveBeenCalledWith(expect.objectContaining({
      type: 'start',
      data: expect.objectContaining({ clientJobId, ...stamp }),
    }))
    expect(mocks.emitDisplay).toHaveBeenCalledWith(expect.objectContaining({
      type: 'done',
      data: expect.objectContaining({ clientJobId, ...stamp }),
    }))
    const stampedCalls = mocks.reconcileExchange.mock.calls.filter(call => call[1]?.clientJobId === clientJobId)
    expect(stampedCalls).toHaveLength(2)
    for (const call of stampedCalls) {
      expect(call[8]).toEqual({ kind: 'routine', id: 'morning-brief' })
    }
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('lets no provider metadata key overwrite the stamp (spread order on start and done)', async () => {
    // ModelRunMetadata declares no origin key today; this pins the order for
    // the day an untyped value flows through the wholesale spread.
    mocks.callModelStreaming.mockImplementationOnce(async (
      _query: string,
      sessionId: string,
      callbacks: Record<string, (...args: any[]) => unknown>,
    ) => {
      await callbacks.onStart?.('codex-frontier', sessionId, undefined, { origin: 'bogus', originId: 'nope' })
      callbacks.onChunk?.('durable ')
      await callbacks.onAnswerReady?.('durable answer')
      await callbacks.onDone?.('durable answer', 'codex-frontier', undefined, { origin: 'bogus', originId: 'nope' })
    })
    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    const clientJobId = randomUUID()
    const admission = await runtime.queryJobCoordinator.submit({
      clientJobId, generation: 1, query: 'the morning brief', sessionId: 'runtime-session',
      model: 'codex-frontier', globalMsgNum: 80, attachmentIds: [], attachmentRefs: [], activityToolMode: 'status',
      origin: { kind: 'routine', id: 'morning-brief' },
    })
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(admission.job.jobId))
    for (const type of ['start', 'done']) {
      expect(mocks.emitDisplay).toHaveBeenCalledWith(expect.objectContaining({
        type,
        data: expect.objectContaining({ clientJobId, origin: 'routine', originId: 'morning-brief' }),
      }))
    }
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('carries the origin onto the error event too, spread after provider metadata', async () => {
    mocks.callModelStreaming.mockImplementationOnce(async (
      _query: string,
      sessionId: string,
      callbacks: Record<string, (...args: any[]) => unknown>,
    ) => {
      await callbacks.onStart?.('codex-frontier', sessionId, undefined, {})
      await callbacks.onError?.('provider exploded')
    })
    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    const clientJobId = randomUUID()
    const admission = await runtime.queryJobCoordinator.submit({
      clientJobId,
      generation: 1,
      query: 'the morning brief',
      sessionId: 'runtime-session',
      model: 'codex-frontier',
      globalMsgNum: 79,
      attachmentIds: [],
      attachmentRefs: [],
      activityToolMode: 'status',
      origin: { kind: 'task', id: 'a3f19c0b2d4e' },
      dispatch: { restricted: true, tools: ['Read', 'Grep', 'Glob'] },
    })
    const deadline = Date.now() + 5_000
    while (Date.now() < deadline) {
      const snapshot = await runtime.queryJobCoordinator.getSnapshot(admission.job.jobId)
      if (snapshot.status === 'failed') break
      await new Promise(resolve => setTimeout(resolve, 10))
    }
    expect((await runtime.queryJobCoordinator.getSnapshot(admission.job.jobId)).status).toBe('failed')
    expect(mocks.emitDisplay).toHaveBeenCalledWith(expect.objectContaining({
      type: 'error',
      data: expect.objectContaining({ clientJobId, origin: 'task', originId: 'a3f19c0b2d4e' }),
    }))
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('defaults omitted Cursor mode to agent on durable jobs', async () => {
    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    const clientJobId = randomUUID()
    const prepared = await runtime.preparePublicDurableQueryAdmission({
      clientJobId,
      generation: 1,
      query: 'shell health',
      sessionId: 'runtime-session',
      model: 'cursor-grok',
    })
    const admission = await runtime.queryJobCoordinator.submit(prepared)
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(admission.job.jobId))
    expect(mocks.callModelStreaming.mock.calls.at(-1)?.[7]).toMatchObject({
      clientJobId,
      cursorExecutionMode: 'agent',
    })
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('runs a Start Medium effort as medium for Claude and Codex, and still drops unknown efforts', async () => {
    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    const cases: Array<[string, string, string | undefined]> = [
      ['opus', 'medium', 'medium'],
      ['codex-frontier', 'medium', 'medium'],
      ['opus', 'high', 'high'],
      ['opus', 'low', undefined],
    ]
    for (const [model, effort, expected] of cases) {
      const prepared = await runtime.preparePublicDurableQueryAdmission({
        clientJobId: randomUUID(),
        generation: 1,
        query: `effort ${effort}`,
        sessionId: 'runtime-session',
        model,
        effort,
      })
      const admission = await runtime.queryJobCoordinator.submit(prepared)
      await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(admission.job.jobId))
      expect(mocks.callModelStreaming.mock.calls.at(-1)?.[7]).toMatchObject({ effort: expected })
    }
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('forwards Cursor Agent mode into callModelStreaming options', async () => {
    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    const clientJobId = randomUUID()
    const prepared = await runtime.preparePublicDurableQueryAdmission({
      clientJobId,
      generation: 1,
      query: 'use slack bridge',
      sessionId: 'runtime-session',
      model: 'cursor-grok',
      cursorExecutionMode: 'agent',
    })
    const admission = await runtime.queryJobCoordinator.submit(prepared)
    await waitForCompleted(() => runtime.queryJobCoordinator.getSnapshot(admission.job.jobId))
    expect(mocks.callModelStreaming.mock.calls.at(-1)?.[7]).toMatchObject({
      clientJobId,
      cursorExecutionMode: 'agent',
    })
    const execution = await runtime.queryJobStore.getExecution(admission.job.jobId)
    expect(execution.request.cursorExecutionMode).toBe('agent')
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('repairs a completed journal whose conversation projection was lost in a crash', async () => {
    const { QueryJobStore } = await import('./query-job-store.js')
    const clientJobId = randomUUID()
    const seed = new QueryJobStore({ root, bootId: 'crashed-after-terminal' })
    const admitted = await seed.admit({
      clientJobId,
      generation: 1,
      query: 'recover this canonical turn',
      sessionId: 'runtime-session',
      globalMsgNum: 22,
    })
    await seed.markStarting(admitted.job.jobId)
    await seed.markRunning(admitted.job.jobId, { provider: 'codex' })
    await seed.markAnswerReady(admitted.job.jobId, 'recovered answer')
    await seed.complete(admitted.job.jobId, { text: 'recovered answer', provider: 'codex' })
    mocks.exchanges.push(
      { role: 'user', content: 'wrong bridge prompt', clientJobId, generation: 1 },
      {
        role: 'assistant',
        content: 'partial bridge answer',
        attachments: [outputRef],
        clientJobId,
        generation: 1,
      },
    )

    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    expect(mocks.exchanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: 'recover this canonical turn', clientJobId, generation: 1 }),
      expect.objectContaining({
        role: 'assistant',
        content: 'recovered answer',
        attachments: [outputRef],
        clientJobId,
        generation: 1,
      }),
    ]))
    expect(JSON.stringify(mocks.exchanges)).not.toContain('wrong bridge prompt')
    expect(JSON.stringify(mocks.exchanges)).not.toContain('partial bridge answer')
    expect(mocks.flushConversation).toHaveBeenCalled()
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('finishes and projects an answer-ready journal after a crash without rerunning the provider', async () => {
    const { QueryJobStore } = await import('./query-job-store.js')
    const clientJobId = randomUUID()
    const seed = new QueryJobStore({ root, bootId: 'crashed-during-answer-postprocess' })
    const admitted = await seed.admit({
      clientJobId,
      generation: 1,
      query: 'finish my committed reply',
      sessionId: 'runtime-session',
      messageEra: 'era-answer-ready',
      globalMsgNum: 23,
    })
    await seed.markStarting(admitted.job.jobId)
    await seed.markRunning(admitted.job.jobId, { provider: 'claude', resolvedModel: 'opus' })
    await seed.updateLinkage(admitted.job.jobId, { provider: 'claude', claudeRunId: 'committed-run' })
    await seed.markAnswerReady(admitted.job.jobId, 'committed before restart')

    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    expect(await runtime.queryJobCoordinator.getSnapshot(admitted.job.jobId)).toMatchObject({
      status: 'completed',
      response: 'committed before restart',
      messageEra: 'era-answer-ready',
      provider: 'claude',
      claudeRunId: 'committed-run',
    })
    expect(mocks.callModelStreaming).not.toHaveBeenCalled()
    expect(mocks.exchanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ role: 'user', content: 'finish my committed reply', clientJobId, generation: 1 }),
      expect.objectContaining({ role: 'assistant', content: 'committed before restart', clientJobId, generation: 1 }),
    ]))
    expect(mocks.flushConversation).toHaveBeenCalled()
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })

  it('rejects durable admission when a reset era is active and the client era is wrong', async () => {
    const eraDir = await mkdtemp(join(tmpdir(), 'cos-era-admit-'))
    process.env.COS_DATA_DIR = eraDir
    vi.resetModules()
    const era = await import('./message-era.js')
    const created = era.createMessageEra(1_700_000_000_300)
    const runtime = await import('./query-job-runtime.js')
    await expect(runtime.preparePublicDurableQueryAdmission({
      clientJobId: randomUUID(),
      generation: 1,
      query: 'stale client',
      sessionId: 'runtime-session',
      messageEra: 'legacy',
    })).rejects.toMatchObject({
      status: 409,
      code: 'message_era_mismatch',
    })
    const ok = await runtime.preparePublicDurableQueryAdmission({
      clientJobId: randomUUID(),
      generation: 1,
      query: 'fresh client',
      sessionId: 'runtime-session',
      messageEra: created.era,
    })
    expect(ok).toMatchObject({ messageEra: created.era })
    await rm(eraDir, { recursive: true, force: true })
  })

  it('removes bridge-written turns when a crash leaves the journal nonterminal', async () => {
    const { QueryJobStore } = await import('./query-job-store.js')
    const clientJobId = randomUUID()
    const seed = new QueryJobStore({ root, bootId: 'crashed-before-terminal' })
    const admitted = await seed.admit({
      clientJobId,
      generation: 1,
      query: 'must not survive interrupted work',
      sessionId: 'runtime-session',
    })
    await seed.markStarting(admitted.job.jobId)
    mocks.exchanges.push(
      { role: 'user', content: 'must not survive interrupted work', clientJobId, generation: 1 },
      { role: 'assistant', content: 'bridge wrote this before crash', clientJobId, generation: 1 },
    )

    const runtime = await import('./query-job-runtime.js')
    await runtime.initQueryJobRuntime()
    expect((await runtime.queryJobCoordinator.getSnapshot(admitted.job.jobId)).status).toBe('interrupted')
    expect(mocks.exchanges).toEqual([])
    expect(mocks.removeExchanges).toHaveBeenCalled()
    expect(mocks.flushConversation).toHaveBeenCalled()
    await runtime.shutdownQueryJobRuntime('test_shutdown')
  })
})

// 6.61.3: the production store keeps prior-boot never-started work for its coordinator
// only when durable jobs are on. With COS_DURABLE_QUERY_JOBS=0 no coordinator runs, so a
// kept job would sit `accepted` for the life of the process; it must be interrupted.
describe('public durable query runtime: boot requeue follows the kill switch (6.61.3)', () => {
  async function priorBootAccepted(): Promise<string> {
    const { QueryJobStore } = await import('./query-job-store.js')
    const prior = new QueryJobStore({ root, bootId: randomUUID() })
    const admitted = await prior.admit({
      clientJobId: randomUUID(), generation: 1, query: 'asked before the restart',
      sessionId: 'session-requeue-wiring', activityToolMode: 'status',
    })
    return admitted.job.jobId
  }

  it('re-queues it with durable jobs on', async () => {
    const jobId = await priorBootAccepted()
    const runtime = await import('./query-job-runtime.js')
    const health = await runtime.queryJobStore.init()
    expect(health).toMatchObject({ requeuedOnBoot: 1, interruptedOnBoot: 0 })
    expect((await runtime.queryJobStore.getSnapshot(jobId)).status).toBe('accepted')
  })

  it('interrupts it with COS_DURABLE_QUERY_JOBS=0', async () => {
    const jobId = await priorBootAccepted()
    process.env.COS_DURABLE_QUERY_JOBS = '0'
    try {
      const runtime = await import('./query-job-runtime.js')
      const health = await runtime.queryJobStore.init()
      expect(health).toMatchObject({ requeuedOnBoot: 0, interruptedOnBoot: 1 })
      expect((await runtime.queryJobStore.getSnapshot(jobId)).status).toBe('interrupted')
    } finally {
      process.env.COS_DURABLE_QUERY_JOBS = '1'
    }
  })
})

describe('6.62.0 (plan 3.9): native session linkage names its provider', () => {
  const ID = '01a10c5f-6c47-7030-beaa-569c74d2f352'
  it('Claude stays exactly as before; Codex links its thread; Cursor its chat', async () => {
    const { nativeSessionLinkage } = await import('./query-job-runtime.js')
    expect(nativeSessionLinkage({ cliSessionId: ID })).toEqual({ provider: 'claude', cliSessionId: ID })
    expect(nativeSessionLinkage({ provider: 'codex', cliSessionId: ID })).toEqual({ provider: 'codex', codexThreadId: ID })
    expect(nativeSessionLinkage({ provider: 'cursor', cliSessionId: ID })).toEqual({ provider: 'cursor', cliSessionId: ID })
  })
})
