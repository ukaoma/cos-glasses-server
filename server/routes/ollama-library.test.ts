// GET /api/ollama/library and /api/ollama/pull (server 7.0.132), behind the same token gate as the rest of /api.
// No live Ollama and no network: the catalog fetch seam answers, the list is bundled only, host facts are fixed.
import express from 'express'
import { mkdtempSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { requireApiToken } from '../lib/api-auth.js'
import { _resetOllamaCatalogCache, _setOllamaCatalogFetchForTests } from '../lib/ollama-catalog.js'
import { _resetLocalModelsForTests, _resetLocalModelsListForTests, _setHostFactsForTests } from '../lib/local-models.js'
import { _resetOllamaPullForTests, _waitForOllamaPullForTests } from '../lib/ollama-pull.js'
import { createOllamaLibraryRouter } from './ollama-library.js'

const TOKEN = 'synthetic-token'
const servers: Server[] = []
let base = ''
let tags: Array<Record<string, unknown>> = []
let pullStream: ReadableStreamDefaultController<Uint8Array> | null = null
let logDir = ''

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(async () => {
  // Each test has its own download log, so a job one test leaves running never reads as interrupted in the next.
  logDir = mkdtempSync(join(tmpdir(), 'cos-ollama-route-'))
  process.env.COS_OLLAMA_PULL_LOG_FILE = join(logDir, 'ollama-pulls.jsonl')
  process.env.COS_LOCAL_MODELS_URL = 'off'
  delete process.env.COS_OLLAMA_MODEL
  tags = [
    { name: 'qwen3.8:27b', size: 17741872154, modified_at: '2026-12-01T10:00:00Z', digest: 'd1', details: { parameter_size: '27B', quantization_level: 'Q4_K_M' } },
    { name: 'qwen4:latest', size: 35891786705, details: {} },
  ]
  _setOllamaCatalogFetchForTests((async (input: string | URL) => {
    const url = new URL(String(input))
    if (url.pathname === '/api/tags') return jsonResponse({ models: tags })
    if (url.pathname === '/api/version') return jsonResponse({ version: '0.41.0' })
    if (url.pathname === '/api/pull') return new Response(new ReadableStream<Uint8Array>({ start(c) { pullStream = c } }))
    return new Response('', { status: 404 })
  }) as typeof fetch)
  _setHostFactsForTests(async () => ({ memoryGB: 36, freeDiskBytes: 300e9 }))
  vi.spyOn(console, 'log').mockImplementation(() => undefined)
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const app = express()
  app.use('/api', requireApiToken(TOKEN))
  app.use(express.json({ limit: '1kb' }))
  app.use('/api', createOllamaLibraryRouter())
  const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  servers.push(server)
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/ollama`
})
afterEach(async () => {
  _resetOllamaPullForTests()
  _resetOllamaCatalogCache()
  _setOllamaCatalogFetchForTests(null)
  _setHostFactsForTests(null)
  _resetLocalModelsForTests()
  _resetLocalModelsListForTests()
  vi.restoreAllMocks()
  delete process.env.COS_LOCAL_MODELS_URL
  delete process.env.COS_OLLAMA_MODEL
  delete process.env.COS_OLLAMA_PULL_LOG_FILE
  rmSync(logDir, { recursive: true, force: true })
  pullStream = null
  await Promise.all(servers.splice(0).map(s => new Promise<void>(resolve => s.close(() => resolve()))))
})

const call = (path: string, method = 'GET', body?: unknown, token = TOKEN) => fetch(`${base}${path}`, {
  method, headers: { 'X-COS-Token': token, 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body),
})

describe('/api/ollama', () => {
  it('needs the token on every route', async () => {
    for (const [path, method] of [['/library', 'GET'], ['/pull', 'GET'], ['/pull', 'POST'], ['/pull', 'DELETE']] as const) {
      expect((await fetch(`${base}${path}`, { method })).status, `${method} ${path}`).toBe(401)
      expect((await call(path, method, method === 'POST' ? { tag: 'qwen4' } : undefined, 'wrong')).status).toBe(401)
    }
  })

  it('GET /library answers the spec shape for this Mac', async () => {
    const response = await call('/library')
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    const body = await response.json()
    expect(Object.keys(body).sort()).toEqual(['active', 'host', 'installed', 'manifest', 'ok', 'ollama', 'pinned', 'pull', 'recommended'])
    expect(body).toMatchObject({
      ok: true,
      ollama: { ready: true, origin: 'http://127.0.0.1:11434', version: '0.41.0' },
      host: { memoryGB: 36, freeDiskBytes: 300e9 },
      // Highest-ranked installed listed model, no pin.
      active: 'qwen4:latest',
      pinned: null,
      manifest: { source: 'bundled', updatedAt: '2026-12-08' },
      pull: null,
    })
    expect(body.installed).toEqual([
      { name: 'qwen3.8:27b', sizeBytes: 17741872154, modifiedAt: '2026-12-01T10:00:00Z', digest: 'd1', parameterSize: '27B', quantization: 'Q4_K_M' },
      { name: 'qwen4:latest', sizeBytes: 35891786705, modifiedAt: null, digest: null, parameterSize: null, quantization: null },
    ])
    expect(body.recommended.map((r: Record<string, unknown>) => [r.tag, r.rank, r.installed, r.fits, r.blockedReason, r.isActive])).toEqual([
      ['qwen4:latest', 1, true, true, undefined, true],
      ['qwen3.8:27b', 2, true, true, undefined, false],
    ])
    expect(body.recommended[0]).toMatchObject({ name: 'Qwen4 35B', diskBytes: 35891786705, minMemoryGB: 48, capabilities: ['tools', 'vision', 'thinking'], minOllama: '0.40.21' })
  })

  it('reports the pin and a model that does not fit this Mac', async () => {
    process.env.COS_OLLAMA_MODEL = 'qwen3.8:27b'
    tags = []
    const body = await (await call('/library')).json()
    expect(body).toMatchObject({ pinned: 'qwen3.8:27b', active: '', ollama: { ready: true } })
    expect(body.recommended.map((r: Record<string, unknown>) => [r.tag, r.installed, r.fits, r.blockedReason])).toEqual([
      ['qwen4:latest', false, false, 'memory'],
      ['qwen3.8:27b', false, true, undefined],
    ])
  })

  it('POST /pull answers 202, GET /pull and /library show the job, DELETE cancels it', async () => {
    tags = []
    const started = await call('/pull', 'POST', { tag: 'qwen3.8:27b' })
    expect(started.status).toBe(202)
    const body = await started.json()
    expect(body).toMatchObject({ ok: true, pull: { tag: 'qwen3.8:27b', state: 'running' } })
    expect(Object.keys(body.pull).sort()).toEqual(['completedBytes', 'id', 'percent', 'startedAt', 'state', 'status', 'tag', 'totalBytes'])
    for (let i = 0; i < 100 && !pullStream; i++) await new Promise(resolve => setTimeout(resolve, 2))
    pullStream!.enqueue(new TextEncoder().encode(JSON.stringify({ status: 'pulling a', digest: 'sha256:a', total: 200, completed: 50 }) + '\n'))
    let status = await (await call('/pull')).json()
    for (let i = 0; i < 100 && status.pull.percent !== 25; i++) status = await (await call('/pull')).json()
    expect(status).toEqual({ pull: expect.objectContaining({ id: body.pull.id, percent: 25, completedBytes: 50, totalBytes: 200 }) })
    expect((await (await call('/library')).json()).pull).toMatchObject({ id: body.pull.id, state: 'running' })
    const canceled = await call('/pull', 'DELETE')
    expect(canceled.status).toBe(200)
    expect(await canceled.json()).toMatchObject({ ok: true, pull: { id: body.pull.id, state: 'canceled' } })
    await _waitForOllamaPullForTests()
  })

  it('POST /pull refusals carry their status, code and a plain message', async () => {
    const notAllowed = await call('/pull', 'POST', { tag: 'library/qwen4' })
    expect(notAllowed.status).toBe(400)
    const refusal = await notAllowed.json()
    expect(refusal).toMatchObject({ ok: false, code: 'ollama.tag_not_allowed' })
    expect(refusal.message).toMatch(/^[^—→]+$/)
    expect(refusal).not.toHaveProperty('status')
    expect((await call('/pull', 'POST', {})).status).toBe(400)
    tags = []
    const memory = await call('/pull', 'POST', { tag: 'qwen4:latest' })
    expect(memory.status).toBe(422)
    expect(await memory.json()).toMatchObject({ ok: false, code: 'ollama.memory_too_small' })
    expect((await call('/pull', 'POST', { tag: 'qwen3.8:27b' })).status).toBe(202)
    const busy = await call('/pull', 'POST', { tag: 'qwen3.8:27b' })
    expect(busy.status).toBe(409)
    expect(await busy.json()).toMatchObject({ ok: false, code: 'ollama.pull_busy', pull: { state: 'running' } })
  })
})
