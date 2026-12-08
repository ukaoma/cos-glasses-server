// One background Ollama download (server 7.0.132). Never reaches a live Ollama: every call goes through the
// catalog's fetch seam, and /api/pull answers from a stream the test feeds by hand.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { _resetOllamaCatalogCache, _setOllamaCatalogFetchForTests, getOllamaCatalogSnapshot } from './ollama-catalog.js'
import { _resetLocalModelsForTests, _resetLocalModelsListForTests, _setHostFactsForTests, type HostFacts } from './local-models.js'
import {
  FINISHED_PULL_VISIBLE_MS,
  _resetOllamaPullForTests,
  _setOllamaPullNowForTests,
  _waitForOllamaPullForTests,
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
  }
}

interface FakeOllama {
  tags: Array<Record<string, unknown>>
  version: string | null
  offline: boolean
  pull: (init: RequestInit) => Response | Promise<Response>
  calls: string[]
  pullInits: RequestInit[]
}

let ollama: FakeOllama
let host: HostFacts
let dir = ''

function install(): void {
  _setOllamaCatalogFetchForTests((async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input))
    ollama.calls.push(`${init.method ?? 'GET'} ${url.pathname}`)
    if (url.hostname !== '127.0.0.1') throw new Error(`not loopback: ${url.hostname}`)
    if (ollama.offline) throw new TypeError('fetch failed')
    if (url.pathname === '/api/tags') return jsonResponse({ models: ollama.tags })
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
  ollama = { tags: [], version: '0.41.0', offline: false, pull: () => new Response(feed().stream), calls: [], pullInits: [] }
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
  vi.restoreAllMocks()
  delete process.env.COS_LOCAL_MODELS_URL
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

  it('re-pulls an installed quantization tag with capitals, named exactly as Ollama has it', async () => {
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

  it('re-pulls an installed tag that is not listed, even on a small, full Mac (the update path)', async () => {
    ollama.tags = [{ name: 'llama3.2:latest' }]
    host = { memoryGB: 8, freeDiskBytes: 1 }
    const result = await startOllamaPull('llama3.2')
    expect(result).toMatchObject({ ok: true, pull: { tag: 'llama3.2:latest' } })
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
  it('in a fixed order: not allowed, busy, memory, disk, offline, version', async () => {
    await startOllamaPull('qwen3.8:27b')
    host = { memoryGB: 8, freeDiskBytes: 1 }
    ollama.version = '0.1.0'
    expect(await startOllamaPull('mistral')).toMatchObject({ code: 'ollama.tag_not_allowed' })
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ code: 'ollama.pull_busy' })
    cancelOllamaPull()
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ code: 'ollama.memory_too_small' })
    host = { memoryGB: 64, freeDiskBytes: 1 }
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ code: 'ollama.disk_full' })
    host = { memoryGB: 64, freeDiskBytes: 500e9 }
    ollama.offline = true
    expect(await startOllamaPull('qwen4:latest')).toMatchObject({ code: 'ollama.offline' })
    ollama.offline = false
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

  it('success forces a catalog refresh before the job reads as done, so COS picks the new model', async () => {
    const body = feed()
    ollama.pull = () => new Response(body.stream)
    ollama.tags = [{ name: 'llama3.2:latest' }]
    await startOllamaPull('qwen4:latest')
    await waitFor(() => ollama.pullInits.length === 1)
    const tagsBefore = ollama.calls.filter(c => c === 'GET /api/tags').length
    ollama.tags = [{ name: 'llama3.2:latest' }, { name: 'qwen4:latest' }]
    body.line({ status: 'success' })
    body.close()
    await _waitForOllamaPullForTests()
    expect(ollama.calls.filter(c => c === 'GET /api/tags').length).toBe(tagsBefore + 1)
    expect(getOllamaCatalogSnapshot()).toMatchObject({ ready: true, model: 'qwen4:latest' })
    expect(getOllamaPullJob()?.state).toBe('succeeded')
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
