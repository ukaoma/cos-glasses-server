// One background Ollama download (server 7.0.132). Never reaches a live Ollama: every call goes through the
// catalog's fetch seam, and /api/pull answers from a stream the test feeds by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { _resetOllamaCatalogCache, _setOllamaCatalogFetchForTests, getOllamaCatalogSnapshot } from './ollama-catalog.js'
import {
  _resetLocalModelsForTests, _resetLocalModelsListForTests, _setHostFactsForTests, _setLocalModelsFetchForTests, diskBytesNeeded,
  loadBundledLocalModels, type HostFacts,
} from './local-models.js'
import {
  FINISHED_PULL_VISIBLE_MS,
  PULL_CLOSED_MESSAGE,
  PULL_IDLE_MESSAGE,
  PULL_IDLE_MS,
  PULL_INTERRUPTED_MESSAGE,
  _resetOllamaPullForTests,
  _setOllamaPullIdleMsForTests,
  _setOllamaPullLogLimitsForTests,
  _setOllamaPullNowForTests,
  _waitForOllamaPullForTests,
  plainPullError,
  cancelOllamaPull,
  getOllamaPullJob,
  startOllamaPull,
} from './ollama-pull.js'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

/** A pull body the test writes to line by line, or byte by byte. */
function feed() {
  let controller!: ReadableStreamDefaultController<Uint8Array>
  const state = { canceled: false }
  const stream = new ReadableStream<Uint8Array>({ start(c) { controller = c }, cancel() { state.canceled = true } })
  const encoder = new TextEncoder()
  return {
    stream,
    state,
    write(text: string) { controller.enqueue(encoder.encode(text)) },
    bytes(chunk: Uint8Array) { controller.enqueue(chunk) },
    line(row: unknown) { controller.enqueue(encoder.encode(JSON.stringify(row) + '\n')) },
    close() { controller.close() },
    fail(error: Error) { controller.error(error) },
  }
}

interface FakeOllama {
  tags: Array<Record<string, unknown>>
  version: string | null
  offline: boolean
  pull: (init: RequestInit) => Response | Promise<Response>
  calls: string[]
  pullInits: RequestInit[]
  /** Every probe and pull init, to check redirects are refused on all of them. */
  inits: RequestInit[]
  /** When set, /api/tags waits for this before answering (a slow catalog refresh). */
  tagsGate: Promise<void> | null
}

let ollama: FakeOllama
let host: HostFacts
let dir = ''

function install(): void {
  _setOllamaCatalogFetchForTests((async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    ollama.calls.push(`${init.method ?? 'GET'} ${url.pathname}`)
    ollama.inits.push(init)
    if (url.hostname !== '127.0.0.1') throw new Error(`not loopback: ${url.hostname}`)
    if (ollama.offline) throw new TypeError('fetch failed')
    if (url.pathname === '/api/tags') {
      if (ollama.tagsGate) await ollama.tagsGate
      return jsonResponse({ models: ollama.tags })
    }
    if (url.pathname === '/api/version') return ollama.version ? jsonResponse({ version: ollama.version }) : new Response('', { status: 404 })
    if (url.pathname === '/api/pull') {
      ollama.pullInits.push(init)
      return ollama.pull(init)
    }
    return new Response('', { status: 404 })
  }) as typeof fetch)
  _setHostFactsForTests(async () => host)
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cos-ollama-pull-'))
  process.env.COS_LOCAL_MODELS_URL = 'off'
  process.env.COS_OLLAMA_PULL_LOG_FILE = join(dir, 'ollama-pulls.jsonl')
  ollama = { tags: [], version: '0.41.0', offline: false, pull: () => new Response(feed().stream), calls: [], pullInits: [], inits: [], tagsGate: null }
  host = { memoryGB: 64, freeDiskBytes: 500e9 }
  install()
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  _resetOllamaPullForTests()
  _resetOllamaCatalogCache()
  _setOllamaCatalogFetchForTests(null)
  _setHostFactsForTests(null)
  _resetLocalModelsForTests()
  _resetLocalModelsListForTests()
  _setLocalModelsFetchForTests(null)
  vi.restoreAllMocks()
  delete process.env.COS_LOCAL_MODELS_URL
  delete process.env.COS_LOCAL_MODELS_CACHE_FILE
  delete process.env.COS_OLLAMA_PULL_LOG_FILE
  rmSync(dir, { recursive: true, force: true })
})

async function waitFor(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise(resolve => setTimeout(resolve, 2))
  expect(check()).toBe(true)
}

describe('what may be downloaded', () => {
  it('refuses a tag that is neither listed nor installed', async () => {
    const result = await startOllamaPull('llama3.2')
    expect(result).toMatchObject({ ok: false, status: 400, code: 'ollama.tag_not_allowed' })
    expect(ollama.pullInits).toHaveLength(0)
  })

  it('refuses a slash tag or a non-string before asking Ollama anything', async () => {
    for (const tag of ['library/qwen4', 'hf.co/org/qwen4:latest', 'user/qwen4', 42, null, undefined, 'Qwen4']) {
      expect(await startOllamaPull(tag), String(tag)).toMatchObject({ ok: false, status: 400, code: 'ollama.tag_not_allowed' })
    }
    expect(ollama.calls).toEqual([])
  })

  it('starts a listed tag and sends Ollama exactly {model, stream:true} on loopback', async () => {
    const result = await startOllamaPull('qwen4')
    expect(result).toMatchObject({ ok: true, pull: { tag: 'qwen4:latest', state: 'running', percent: 0 } })
    await waitFor(() => ollama.pullInits.length === 1)
    expect(JSON.parse(String(ollama.pullInits[0].body))).toEqual({ model: 'qwen4:latest', stream: true })
    expect(ollama.pullInits[0].method).toBe('POST')
  })

  it('re-pulls a listed quantization tag with capitals, named exactly as the list has it', async () => {
    process.env.COS_LOCAL_MODELS_URL = 'https://lists.example.com/local-models.json'
    process.env.COS_LOCAL_MODELS_CACHE_FILE = join(dir, 'local-models-cache.json')
    const bundled = loadBundledLocalModels()
    _setLocalModelsFetchForTests(async () => jsonResponse({ ...bundled, models: [...bundled.models, { ...bundled.models[1], tag: 'qwen3.8:27b-q4_K_M', rank: 3 }] }))
    ollama.tags = [{ name: 'qwen3.8:27b-q4_K_M' }]
    const result = await startOllamaPull('qwen3.8:27b-q4_K_M')
    expect(result).toMatchObject({ ok: true, pull: { tag: 'qwen3.8:27b-q4_K_M' } })
    await waitFor(() => ollama.pullInits.length === 1)
    expect(JSON.parse(String(ollama.pullInits[0].body))).toEqual({ model: 'qwen3.8:27b-q4_K_M', stream: true })
  })

  it('refuses a capital in the name, or a slash in the tag, before asking Ollama anything', async () => {
    ollama.tags = [{ name: 'qwen3.8:27b-q4_K_M' }]
    for (const tag of ['Qwen3.8:27b-q4_K_M', 'QWEN3.8:27b-q4_K_M', 'qwen3.8:27b/q4_K_M', 'org/qwen3.8:27b-q4_K_M']) {
      expect(await startOllamaPull(tag), tag).toMatchObject({ ok: false, status: 400, code: 'ollama.tag_not_allowed' })
    }
    expect(ollama.calls).toEqual([])
  })

  it('refuses an installed model that is not listed: it may be the person\u2019s own, and a pull would replace it', async () => {
    ollama.tags = [{ name: 'llama3.2:latest' }, { name: 'my-notes-bot:latest' }]
    for (const tag of ['llama3.2', 'llama3.2:latest', 'my-notes-bot']) {
      expect(await startOllamaPull(tag), tag).toMatchObject({ ok: false, status: 400, code: 'ollama.tag_not_allowed' })
    }
    expect(ollama.pullInits).toHaveLength(0)
  })

  it('updates an installed listed model on a Mac with too little memory, but still needs the disk', async () => {
    ollama.tags = [{ name: 'qwen4:latest' }]
    host = { memoryGB: 8, freeDiskBytes: diskBytesNeeded(loadBundledLocalModels().models[0]) - 1 }
    expect(await startOllamaPull('qwen4')).toMatchObject({ ok: false, status: 507, code: 'ollama.disk_full' })
    host = { memoryGB: 8, freeDiskBytes: 500e9 }
    expect(await startOllamaPull('qwen4')).toMatchObject({ ok: true, pull: { tag: 'qwen4:latest' } })
  })

  it('refuses redirects on the probes and the pull', async () => {
    await startOllamaPull('qwen4')
    await waitFor(() => ollama.pullInits.length === 1)
    expect(ollama.inits.length).toBeGreaterThanOrEqual(3)
    expect(ollama.inits.map(init => init.redirect)).toEqual(ollama.inits.map(() => 'error'))
  })
})

describe('refusals, each with its own code', () => {
  it('memory: 422 ollama.memory_too_small', async () => {
    host = { memoryGB: 32, freeDiskBytes: 500e9 }
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ ok: false, status: 422, code: 'ollama.memory_too_small' })
  })
  it('disk: 507 ollama.disk_full, with the bytes needed and free', async () => {
    host = { memoryGB: 64, freeDiskBytes: 20e9 }
    const result = await startOllamaPull('qwen3.8:27b')
    expect(result).toMatchObject({ ok: false, status: 507, code: 'ollama.disk_full', needBytes: Math.ceil(17741872154 * 1.1 + 5e9), freeBytes: 20e9 })
  })
  it('offline: 503 ollama.offline', async () => {
    ollama.offline = true
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ ok: false, status: 503, code: 'ollama.offline' })
  })
  it('version: 426 ollama.version_too_old, with need and have', async () => {
    ollama.version = '0.40.20'
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ ok: false, status: 426, code: 'ollama.version_too_old', need: '0.40.21', have: '0.40.20' })
    ollama.version = '0.40.21'
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ ok: true })
  })
  it('busy: 409 ollama.pull_busy, carrying the running job', async () => {
    const first = await startOllamaPull('qwen4:latest')
    expect(first.ok).toBe(true)
    const second = await startOllamaPull('qwen3.8:27b')
    expect(second).toMatchObject({ ok: false, status: 409, code: 'ollama.pull_busy', pull: { tag: 'qwen4:latest', state: 'running' } })
  })
  it('two requests at once start exactly one download', async () => {
    const results = await Promise.all([startOllamaPull('qwen4:latest'), startOllamaPull('qwen3.8:27b')])
    expect(results.map(r => r.ok ? 202 : r.status).sort()).toEqual([202, 409])
  })
  it('in a fixed order: bad name, offline, not listed, busy, memory, disk, version', async () => {
    await startOllamaPull('qwen3.8:27b')
    host = { memoryGB: 8, freeDiskBytes: 1 }
    ollama.version = '0.1.0'
    ollama.offline = true
    expect(await startOllamaPull('org/mistral')).toMatchObject({ code: 'ollama.tag_not_allowed' })
    expect(await startOllamaPull('mistral')).toMatchObject({ code: 'ollama.offline' })
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ code: 'ollama.offline' })
    ollama.offline = false
    expect(await startOllamaPull('mistral')).toMatchObject({ code: 'ollama.tag_not_allowed' })
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ code: 'ollama.pull_busy' })
    cancelOllamaPull()
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ code: 'ollama.memory_too_small' })
    host = { memoryGB: 64, freeDiskBytes: 1 }
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ code: 'ollama.disk_full' })
    host = { memoryGB: 64, freeDiskBytes: 500e9 }
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ code: 'ollama.version_too_old' })
  })
})

describe('progress', () => {
  it('sums total over distinct digests and the latest completed per digest, across chunk-split lines', async () => {
    const body = feed()
    ollama.pull = () => new Response(body.stream)
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 1)
    body.line({ status: 'pulling manifest' })
    body.line({ status: 'pulling aaa', digest: 'sha256:aaa', total: 1000, completed: 100 })
    // One line split across three chunks, the middle one ending inside a number.
    const split = JSON.stringify({ status: 'pulling bbb', digest: 'sha256:bbb', total: 3000, completed: 500 }) + '\n'
    body.write(split.slice(0, 20))
    body.write(split.slice(20, 47))
    await waitFor(() => getOllamaPullJob()?.totalBytes === 1000)
    body.write(split.slice(47))
    // A later report for the same digest replaces, never adds.
    body.line({ status: 'pulling aaa', digest: 'sha256:aaa', total: 1000, completed: 900 })
    body.write('not json at all\n')
    await waitFor(() => getOllamaPullJob()?.completedBytes === 1400)
    expect(getOllamaPullJob()).toMatchObject({ state: 'running', status: 'pulling aaa', totalBytes: 4000, completedBytes: 1400, percent: 35 })
    body.line({ status: 'verifying sha256 digest' })
    body.line({ status: 'success' })
    body.close()
    await _waitForOllamaPullForTests()
    expect(getOllamaPullJob()).toMatchObject({ state: 'succeeded', status: 'success', percent: 100, completedBytes: 4000, totalBytes: 4000 })
  })

  it('keeps a multi-byte character split across chunks', async () => {
    const body = feed()
    ollama.pull = () => new Response(body.stream)
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 1)
    const bytes = new TextEncoder().encode(JSON.stringify({ status: 'pulling café' }) + '\n')
    const cut = bytes.indexOf(0xc3) + 1
    body.bytes(bytes.slice(0, cut))
    body.bytes(bytes.slice(cut))
    await waitFor(() => getOllamaPullJob()?.status === 'pulling café')
  })

  it('an error line fails the job with Ollama’s text', async () => {
    const body = feed()
    ollama.pull = () => new Response(body.stream)
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 1)
    body.line({ status: 'pulling aaa', digest: 'sha256:aaa', total: 10, completed: 5 })
    body.line({ error: 'pull model manifest: file does not exist' })
    await _waitForOllamaPullForTests()
    expect(getOllamaPullJob()).toMatchObject({ state: 'failed', error: 'pull model manifest: file does not exist' })
    expect(ollama.pullInits[0].signal?.aborted).toBe(true)
  })

  it('an HTTP error from Ollama fails with its error text; a stream that ends early fails', async () => {
    ollama.pull = () => jsonResponse({ error: 'model requires a newer version of Ollama' }, 412)
    await startOllamaPull('qwen4:latest')
    await _waitForOllamaPullForTests()
    expect(getOllamaPullJob()).toMatchObject({ state: 'failed', error: 'model requires a newer version of Ollama' })

    const body = feed()
    ollama.pull = () => new Response(body.stream)
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 2)
    body.line({ status: 'pulling aaa', digest: 'sha256:aaa', total: 10, completed: 5 })
    body.close()
    await _waitForOllamaPullForTests()
    expect(getOllamaPullJob()).toMatchObject({ state: 'failed', error: expect.stringContaining('stopped before the download finished') })
  })

  it('cancel aborts the request to Ollama and ends canceled; the next download may start', async () => {
    const body = feed()
    ollama.pull = () => new Response(body.stream)
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 1)
    body.line({ status: 'pulling aaa', digest: 'sha256:aaa', total: 10, completed: 5 })
    const canceled = cancelOllamaPull()
    expect(canceled).toMatchObject({ ok: true, pull: { state: 'canceled' } })
    expect(ollama.pullInits[0].signal?.aborted).toBe(true)
    // The body is torn down too, so the job ends even if a fetch never propagated the abort to its stream.
    await _waitForOllamaPullForTests()
    expect(body.state.canceled).toBe(true)
    expect(getOllamaPullJob()).toMatchObject({ state: 'canceled' })
    expect(cancelOllamaPull()).toMatchObject({ ok: true, pull: { state: 'canceled' } })
    expect(await startOllamaPull('qwen3.8:27b')).toMatchObject({ ok: true })
  })

  it('reads succeeded the moment Ollama says success, then forces a catalog refresh so COS picks the new model', async () => {
    const body = feed()
    ollama.pull = () => new Response(body.stream)
    ollama.tags = [{ name: 'llama3.2:latest' }]
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 1)
    const tagsBefore = ollama.calls.filter(c => c === 'GET /api/tags').length
    ollama.tags = [{ name: 'llama3.2:latest' }, { name: 'qwen4:latest' }]
    let release!: () => void
    ollama.tagsGate = new Promise<void>(resolve => { release = resolve })
    body.line({ status: 'success' })
    await waitFor(() => ollama.calls.filter(c => c === 'GET /api/tags').length === tagsBefore + 1)
    // The refresh is still running: the job is already done, and a DELETE now cannot turn it into canceled.
    expect(getOllamaPullJob()).toMatchObject({ state: 'succeeded', percent: 100 })
    expect(cancelOllamaPull()).toMatchObject({ ok: true, pull: { state: 'succeeded' } })
    release()
    await _waitForOllamaPullForTests()
    expect(getOllamaCatalogSnapshot()).toMatchObject({ ready: true, model: 'qwen4:latest' })
    expect(getOllamaPullJob()?.state).toBe('succeeded')
    expect(body.state.canceled).toBe(true)
  })

  it('no line from Ollama for the idle limit fails the job and tears the request down', async () => {
    _setOllamaPullIdleMsForTests(40)
    const body = feed()
    ollama.pull = () => new Response(body.stream)
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 1)
    // Lines every 15 ms keep it alive well past one idle period.
    for (let i = 0; i < 8; i++) {
      body.line({ status: 'verifying sha256 digest' })
      await new Promise(resolve => setTimeout(resolve, 15))
    }
    expect(getOllamaPullJob()?.state).toBe('running')
    await _waitForOllamaPullForTests()
    expect(getOllamaPullJob()).toMatchObject({ state: 'failed', error: PULL_IDLE_MESSAGE })
    expect(ollama.pullInits[0].signal?.aborted).toBe(true)
    expect(body.state.canceled).toBe(true)
    expect(PULL_IDLE_MESSAGE).toBe('Ollama stopped sending progress for 15 minutes. Try again to resume it.')
    expect(PULL_IDLE_MS).toBe(15 * 60_000)
  })

  it('the idle limit also covers an Ollama that never answers the request', async () => {
    _setOllamaPullIdleMsForTests(30)
    ollama.pull = init => new Promise((_resolve, reject) => {
      init.signal?.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    })
    await startOllamaPull('qwen4:latest')
    await _waitForOllamaPullForTests()
    expect(getOllamaPullJob()).toMatchObject({ state: 'failed', error: PULL_IDLE_MESSAGE })
  })

  it('says a dropped connection in plain words, never "terminated" or "other side closed"', async () => {
    ollama.pull = () => { throw new TypeError('terminated', { cause: Object.assign(new Error('other side closed'), { code: 'UND_ERR_SOCKET' }) }) }
    await startOllamaPull('qwen4:latest')
    await _waitForOllamaPullForTests()
    expect(getOllamaPullJob()).toMatchObject({ state: 'failed', error: PULL_CLOSED_MESSAGE })

    const body = feed()
    ollama.pull = () => new Response(body.stream)
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 2)
    body.line({ status: 'pulling aaa', digest: 'sha256:aaa', total: 10, completed: 5 })
    body.fail(Object.assign(new Error('socket hang up'), { code: 'ECONNRESET' }))
    await _waitForOllamaPullForTests()
    expect(getOllamaPullJob()).toMatchObject({ state: 'failed', error: PULL_CLOSED_MESSAGE })
    for (const raw of ['terminated', 'other side closed', 'socket hang up', 'premature close']) {
      expect(plainPullError(new Error(raw)), raw).toBe(PULL_CLOSED_MESSAGE)
    }
    expect(plainPullError(new Error('something else'))).not.toMatch(/something else|terminated/)
  })

  it('a finished job stays visible for one hour', async () => {
    let now = Date.parse('2026-12-08T12:00:00Z')
    _setOllamaPullNowForTests(() => now)
    ollama.pull = () => jsonResponse({ error: 'boom' }, 500)
    await startOllamaPull('qwen4:latest')
    await _waitForOllamaPullForTests()
    now += FINISHED_PULL_VISIBLE_MS - 1
    expect(getOllamaPullJob()?.state).toBe('failed')
    now += 1
    expect(getOllamaPullJob()).toBeNull()
  })

  it('keeps the log to its last lines once it grows past the limit, written atomically', async () => {
    _setOllamaPullLogLimitsForTests({ maxBytes: 600, keepLines: 3 })
    for (let i = 0; i < 20; i++) await startOllamaPull(`missing${i}`)
    const path = process.env.COS_OLLAMA_PULL_LOG_FILE!
    const rows = readFileSync(path, 'utf-8').trim().split('\n').map(line => JSON.parse(line))
    expect(rows.length).toBeGreaterThanOrEqual(3)
    expect(rows.length).toBeLessThan(10)
    // The newest lines survive, in order: what is left is the tail of what was written.
    const all = Array.from({ length: 20 }, (_, i) => `missing${i}`)
    expect(rows.map(r => r.tag)).toEqual(all.slice(-rows.length))
    expect(readdirSync(dir).filter(name => name.endsWith('.tmp'))).toEqual([])
  })

  it('after a restart, a download the log shows started and never ended reads interrupted, once', async () => {
    const path = process.env.COS_OLLAMA_PULL_LOG_FILE!
    writeFileSync(path, [
      { at: '2026-12-08T11:00:00.000Z', event: 'started', id: 'pull_old', tag: 'qwen3.8:27b' },
      { at: '2026-12-08T11:30:00.000Z', event: 'succeeded', id: 'pull_old', tag: 'qwen3.8:27b' },
      { at: '2026-12-08T12:00:00.000Z', event: 'started', id: 'pull_cut', tag: 'qwen4:latest' },
      { at: '2026-12-08T12:01:00.000Z', event: 'refused', code: 'ollama.pull_busy', tag: 'qwen3.8:27b' },
    ].map(row => JSON.stringify(row)).join('\n') + '\n')
    const job = getOllamaPullJob()
    expect(job).toMatchObject({ id: 'pull_cut', tag: 'qwen4:latest', state: 'interrupted', startedAt: '2026-12-08T12:00:00.000Z', error: PULL_INTERRUPTED_MESSAGE })
    expect(PULL_INTERRUPTED_MESSAGE).toBe('The download stopped when COS restarted. Download again to resume.')
    expect(readFileSync(path, 'utf-8').trim().split('\n').map(line => JSON.parse(line)).at(-1)).toMatchObject({ event: 'interrupted', id: 'pull_cut' })
    // Another restart: already recorded as ended, so it is not shown again.
    _resetOllamaPullForTests()
    expect(getOllamaPullJob()).toBeNull()
    // A download started after an interruption replaces it.
    _resetOllamaPullForTests()
    writeFileSync(path, JSON.stringify({ at: '2026-12-08T12:00:00.000Z', event: 'started', id: 'pull_cut2', tag: 'qwen4:latest' }) + '\n')
    expect((await startOllamaPull('qwen3.8:27b'))).toMatchObject({ ok: true, pull: { tag: 'qwen3.8:27b', state: 'running' } })
    const events = readFileSync(path, 'utf-8').trim().split('\n').map(line => JSON.parse(line).event)
    expect(events).toEqual(['started', 'interrupted', 'started'])
  })

  it('a clean log, or none, shows no job after a restart', () => {
    expect(existsSync(process.env.COS_OLLAMA_PULL_LOG_FILE!)).toBe(false)
    expect(getOllamaPullJob()).toBeNull()
    _resetOllamaPullForTests()
    writeFileSync(process.env.COS_OLLAMA_PULL_LOG_FILE!, [
      { event: 'started', id: 'pull_a', tag: 'qwen4:latest', at: '2026-12-08T12:00:00.000Z' },
      { event: 'canceled', id: 'pull_a', tag: 'qwen4:latest', at: '2026-12-08T12:05:00.000Z' },
    ].map(row => JSON.stringify(row)).join('\n') + '\n')
    expect(getOllamaPullJob()).toBeNull()
  })

  it('logs start, finish and refusals to the data-dir log, ids and tags only', async () => {
    const body = feed()
    ollama.pull = () => new Response(body.stream)
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 1)
    await startOllamaPull('qwen3.8:27b')
    body.line({ status: 'success' })
    body.close()
    await _waitForOllamaPullForTests()
    const rows = readFileSync(process.env.COS_OLLAMA_PULL_LOG_FILE!, 'utf-8').trim().split('\n').map(line => JSON.parse(line))
    expect(rows.map(r => r.event)).toEqual(['started', 'refused', 'succeeded'])
    expect(rows[1]).toMatchObject({ code: 'ollama.pull_busy', tag: 'qwen3.8:27b' })
    expect(String((console.log as unknown as { mock: { calls: unknown[][] } }).mock.calls.flat().join('\n'))).toContain('[ollama-pull] started')
  })
})
