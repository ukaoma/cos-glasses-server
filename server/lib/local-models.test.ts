// Recommended local models: the list, its sources, the host facts and selection (server 7.0.132).
// Never reaches the network or a live Ollama: the list fetch and the Ollama fetch are both replaced.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  DEFAULT_LOCAL_MODELS_URL,
  LOCAL_MODELS_MAX_BYTES,
  LOCAL_MODELS_NETWORK_RETRY_MS,
  LOCAL_MODELS_TTL_MS,
  OLLAMA_LIBRARY_TAG_RE,
  _resetLocalModelsForTests,
  _resetLocalModelsListForTests,
  _setLocalModelsFetchForTests,
  _setLocalModelsNowForTests,
  blockedReasonFor,
  compareOllamaVersions,
  diskBytesNeeded,
  getLocalModelsSnapshot,
  isOllamaLibraryTag,
  loadBundledLocalModels,
  loadLocalModels,
  ollamaModelsDir,
  parseInstalledOllamaModels,
  pickRankedInstalledModel,
  recommendFor,
  resolveLocalModelsUrl,
  setLocalModelsSnapshot,
  validateLocalModelsManifest,
  type LocalModelEntry,
  type LocalModelsManifest,
} from './local-models.js'
import { _resetOllamaCatalogCache, selectOllamaModel } from './ollama-catalog.js'

const QWEN4: LocalModelEntry = {
  tag: 'qwen4:latest', family: 'qwen4', name: 'Qwen4 35B', summary: 'Newest Qwen.', diskBytes: 37_000_000_000,
  minMemoryGB: 48, capabilities: ['tools', 'vision', 'thinking'], released: '2026-12-03', minOllama: '0.40.21', rank: 1,
}
const QWEN38: LocalModelEntry = {
  tag: 'qwen3.8:27b', family: 'qwen3.8', name: 'Qwen3.8 27B', summary: 'All-rounder.', diskBytes: 17_000_000_000,
  minMemoryGB: 32, capabilities: ['tools'], released: '2026-09-01', minOllama: '0.30.0', rank: 2,
}
function manifest(models: unknown[] = [QWEN4, QWEN38], extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { schema: 1, updatedAt: '2026-12-08', models, ...extra }
}
function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' }, ...init })
}

let dir = ''
const ENV_KEYS = ['COS_LOCAL_MODELS_URL', 'COS_LOCAL_MODELS_CACHE_FILE', 'COS_OLLAMA_MODEL', 'OLLAMA_MODELS'] as const
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cos-local-models-'))
  process.env.COS_LOCAL_MODELS_CACHE_FILE = join(dir, 'local-models-cache.json')
})
afterEach(() => {
  _resetLocalModelsForTests()
  _resetLocalModelsListForTests()
  _resetOllamaCatalogCache()
  _setLocalModelsFetchForTests(null)
  _setLocalModelsNowForTests(null)
  vi.restoreAllMocks()
  vi.useRealTimers()
  for (const key of ENV_KEYS) delete process.env[key]
  rmSync(dir, { recursive: true, force: true })
})

describe('the bundled list', () => {
  it('ships valid, with the two launch models in rank order', () => {
    const raw = JSON.parse(readFileSync(new URL('./local-models.json', import.meta.url), 'utf-8'))
    const checked = validateLocalModelsManifest(raw)
    expect(checked.ok).toBe(true)
    const bundled = loadBundledLocalModels()
    expect(bundled.models.map(m => [m.tag, m.rank, m.diskBytes, m.minMemoryGB, m.minOllama])).toEqual([
      ['qwen4:latest', 1, 35_891_786_705, 48, '0.40.21'],
      ['qwen3.8:27b', 2, 17_741_872_154, 32, '0.30.0'],
    ])
    expect(getLocalModelsSnapshot().source).toBe('bundled')
  })
})

describe('tag rule', () => {
  it('accepts official library tags only, never a slash', () => {
    for (const ok of ['qwen4', 'qwen4:latest', 'qwen3.8:27b', 'llama3.2:3b-instruct-q4_0', 'a', 'x_y.z-1:t']) {
      expect(isOllamaLibraryTag(ok), ok).toBe(true)
    }
  })

  it('allows capitals in the tag after the colon only, and still no slash anywhere', () => {
    for (const ok of ['qwen3.8:27b-q4_K_M', 'llama3.1:8B', 'qwen4:Q4_K_M', 'qwen4:latest-FP16']) {
      expect(isOllamaLibraryTag(ok), ok).toBe(true)
    }
    for (const bad of ['Qwen3.8:27b-q4_K_M', 'qWen4:latest', 'QWEN4', 'qwen3.8:27b/q4_K_M', 'qwen3.8/27b:q4_K_M', 'library/qwen4:Q4_K_M',
      'qwen4:-Q4', 'qwen4:_Q4', 'qwen4:Q4/K', `qwen4:Q${'4'.repeat(64)}`]) {
      expect(isOllamaLibraryTag(bad), bad).toBe(false)
    }
    for (const bad of ['library/qwen4', 'hf.co/org/model:q4', 'user/model:tag', 'qwen4/latest', 'Qwen4', ':latest', '-qwen',
      'qwen4:', 'qwen4:a:b', '', ' qwen4', 'qwen4 ', 'a'.repeat(65), `qwen4:${'b'.repeat(65)}`, 'qwen4:../x', 'q\nw']) {
      expect(isOllamaLibraryTag(bad), JSON.stringify(bad)).toBe(false)
    }
    expect(OLLAMA_LIBRARY_TAG_RE.source).not.toContain('/')
  })
})

describe('validation rejects the whole file on any bad entry', () => {
  const cases: Array<[string, Record<string, unknown>]> = [
    ['slash tag', { tag: 'library/qwen4' }],
    ['uppercase tag', { tag: 'Qwen4' }],
    ['unknown capability', { capabilities: ['tools', 'telepathy'] }],
    ['capabilities not a list', { capabilities: 'tools' }],
    ['NaN disk', { diskBytes: Number.NaN }],
    ['infinite memory', { minMemoryGB: Number.POSITIVE_INFINITY }],
    ['negative disk', { diskBytes: -1 }],
    ['zero memory', { minMemoryGB: 0 }],
    ['fractional rank', { rank: 1.5 }],
    ['zero rank', { rank: 0 }],
    ['string disk', { diskBytes: '37000000000' }],
    ['bad released', { released: '12/03/2026' }],
    ['bad minOllama', { minOllama: 'v0.40' }],
    ['empty name', { name: '  ' }],
    ['missing summary', { summary: undefined }],
    ['control char in name', { name: 'Qwen\u0007' }],
  ]
  for (const [label, patch] of cases) {
    it(label, () => {
      const result = validateLocalModelsManifest(manifest([QWEN38, { ...QWEN4, ...patch }]))
      expect(result.ok).toBe(false)
    })
  }
  it('duplicate tags, by Ollama equivalence', () => {
    expect(validateLocalModelsManifest(manifest([QWEN4, { ...QWEN38, tag: 'qwen4' }])).ok).toBe(false)
  })
  it('wrong schema, bad date, empty or oversized list, non-object', () => {
    expect(validateLocalModelsManifest(manifest(undefined, { schema: 2 })).ok).toBe(false)
    expect(validateLocalModelsManifest(manifest(undefined, { updatedAt: 'today' })).ok).toBe(false)
    expect(validateLocalModelsManifest(manifest([])).ok).toBe(false)
    expect(validateLocalModelsManifest(manifest(Array.from({ length: 51 }, (_, i) => ({ ...QWEN38, tag: `m${i}:t` })))).ok).toBe(false)
    expect(validateLocalModelsManifest([QWEN4]).ok).toBe(false)
    expect(validateLocalModelsManifest(null).ok).toBe(false)
  })
  it('keeps only known fields, so an extra key never leaks into the library answer', () => {
    const result = validateLocalModelsManifest(manifest([{ ...QWEN4, url: 'https://evil.example', extra: 1 }], { note: 'x' }))
    expect(result.ok).toBe(true)
    if (!result.ok) return
    expect(Object.keys(result.manifest.models[0]).sort()).toEqual(Object.keys(QWEN4).sort())
    expect(Object.keys(result.manifest)).toEqual(['schema', 'updatedAt', 'models'])
  })
})

describe('COS_LOCAL_MODELS_URL', () => {
  it('defaults to gotcos.com, accepts https, refuses everything else, and off means bundled only', () => {
    expect(resolveLocalModelsUrl(undefined)).toEqual({ mode: 'remote', url: DEFAULT_LOCAL_MODELS_URL })
    expect(resolveLocalModelsUrl('  ')).toEqual({ mode: 'remote', url: DEFAULT_LOCAL_MODELS_URL })
    expect(resolveLocalModelsUrl('off')).toEqual({ mode: 'off' })
    expect(resolveLocalModelsUrl('OFF')).toEqual({ mode: 'off' })
    expect(resolveLocalModelsUrl('https://example.com/list.json')).toEqual({ mode: 'remote', url: 'https://example.com/list.json' })
    expect(resolveLocalModelsUrl('http://example.com/list.json').mode).toBe('invalid')
    expect(resolveLocalModelsUrl('file:///etc/passwd').mode).toBe('invalid')
    expect(resolveLocalModelsUrl('https://user:pw@example.com/x').mode).toBe('invalid')
    expect(resolveLocalModelsUrl('not a url').mode).toBe('invalid')
  })
})

describe('list sources: remote, then cache, then bundled', () => {
  const REMOTE_ONLY: LocalModelEntry = { ...QWEN38, tag: 'gemma5:12b', name: 'Gemma5 12B', rank: 3 }

  it('uses a good remote list, caches it in the data dir with its URL, and sends nothing about the user', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(manifest([QWEN4, REMOTE_ONLY])))
    _setLocalModelsFetchForTests(fetchSpy as unknown as typeof fetch)
    const loaded = await loadLocalModels()
    expect(loaded.source).toBe('remote')
    expect(loaded.manifest.models.map(m => m.tag)).toEqual(['qwen4:latest', 'gemma5:12b'])
    expect(getLocalModelsSnapshot().source).toBe('remote')
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    const [url, init] = fetchSpy.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(DEFAULT_LOCAL_MODELS_URL)
    expect(init.headers).toEqual({ Accept: 'application/json' })
    expect(init.redirect).toBe('error')
    expect(JSON.stringify(init)).not.toMatch(/token|cookie|authorization/i)
    const cache = JSON.parse(readFileSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!, 'utf-8'))
    expect(cache).toMatchObject({ schema: 1, url: DEFAULT_LOCAL_MODELS_URL })
    expect(cache.manifest.models).toHaveLength(2)
  })

  it('falls back to the cached copy when the remote fails, then to bundled with no cache', async () => {
    const now = Date.parse('2026-12-08T12:00:00Z')
    _setLocalModelsNowForTests(() => now)
    writeFileSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!, JSON.stringify({
      schema: 1, url: DEFAULT_LOCAL_MODELS_URL, fetchedAt: new Date(now - LOCAL_MODELS_TTL_MS - 1000).toISOString(),
      manifest: manifest([REMOTE_ONLY]),
    }))
    _setLocalModelsFetchForTests(async () => new Response('nope', { status: 500 }))
    const cached = await loadLocalModels()
    expect(cached.source).toBe('cache')
    expect(cached.manifest.models.map(m => m.tag)).toEqual(['gemma5:12b'])

    _resetLocalModelsForTests()
    rmSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!)
    const bundled = await loadLocalModels()
    expect(bundled.source).toBe('bundled')
    expect(bundled.manifest.models[0].tag).toBe('qwen4:latest')
  })

  it('rejects an invalid remote file whole, logs it, and keeps the previous cached copy', async () => {
    const now = Date.parse('2026-12-08T12:00:00Z')
    _setLocalModelsNowForTests(() => now)
    const stale = { schema: 1, url: DEFAULT_LOCAL_MODELS_URL, fetchedAt: new Date(now - LOCAL_MODELS_TTL_MS).toISOString(), manifest: manifest([REMOTE_ONLY]) }
    writeFileSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!, JSON.stringify(stale))
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    _setLocalModelsFetchForTests(async () => jsonResponse(manifest([QWEN4, { ...QWEN38, capabilities: ['psychic'] }])))
    const loaded = await loadLocalModels()
    expect(loaded.source).toBe('cache')
    expect(loaded.manifest.models.map(m => m.tag)).toEqual(['gemma5:12b'])
    expect(warn.mock.calls.map(c => String(c[0])).join('\n')).toMatch(/\[local-models\] remote list rejected \(models\[1\]\.capabilities/)
    expect(JSON.parse(readFileSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!, 'utf-8'))).toEqual(stale)
  })

  it('rejects a list that declares more than 64 KB, before reading it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    _setLocalModelsFetchForTests(async () => new Response(JSON.stringify(manifest()), {
      status: 200, headers: { 'Content-Type': 'application/json', 'Content-Length': String(LOCAL_MODELS_MAX_BYTES + 1) },
    }))
    const loaded = await loadLocalModels()
    expect(loaded.source).toBe('bundled')
    expect(warn.mock.calls.map(c => String(c[0])).join('\n')).toContain('over 64 KB')
  })

  it('rejects a body that grows past 64 KB with no declared length', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const big = JSON.stringify(manifest([{ ...QWEN4, summary: 'x'.repeat(200) }], { pad: 'y'.repeat(LOCAL_MODELS_MAX_BYTES) }))
    const bytes = new TextEncoder().encode(big)
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += 8192) controller.enqueue(bytes.slice(i, i + 8192))
        controller.close()
      },
    })
    _setLocalModelsFetchForTests(async () => new Response(stream, { status: 200 }))
    const loaded = await loadLocalModels()
    expect(loaded.source).toBe('bundled')
    expect(warn.mock.calls.map(c => String(c[0])).join('\n')).toContain('over 64 KB')
  })

  it('refuses a redirect, never following it, and a non-JSON body', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    // What Node's fetch does with redirect 'error' (probed 2026-12-08): TypeError('fetch failed'), cause 'unexpected redirect'.
    _setLocalModelsFetchForTests(async () => { throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') }) })
    expect((await loadLocalModels()).source).toBe('bundled')
    _resetLocalModelsForTests()
    _setLocalModelsFetchForTests(async () => new Response(null, { status: 302, headers: { Location: 'http://evil.example/list.json' } }))
    expect((await loadLocalModels()).source).toBe('bundled')
    _resetLocalModelsForTests()
    _setLocalModelsFetchForTests(async () => new Response('<html>', { status: 200 }))
    expect((await loadLocalModels()).source).toBe('bundled')
    const lines = warn.mock.calls.map(c => String(c[0]))
    expect(lines.filter(l => l.includes('(redirected)'))).toHaveLength(2)
    expect(lines.some(l => l.includes('(not JSON)'))).toBe(true)
  })

  it('gives up after 3 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    _setLocalModelsFetchForTests(((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    })) as unknown as typeof fetch)
    const pending = loadLocalModels()
    await vi.advanceTimersByTimeAsync(2_999)
    let settled = false
    void pending.then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    await vi.advanceTimersByTimeAsync(2)
    expect((await pending).source).toBe('bundled')
    expect(warn.mock.calls.map(c => String(c[0])).join('\n')).toContain('timed out')
  })

  it('asks the remote at most every 6 hours, a bad answer included', async () => {
    let now = Date.parse('2026-12-08T12:00:00Z')
    _setLocalModelsNowForTests(() => now)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const fetchSpy = vi.fn(async () => new Response('missing', { status: 404 }))
    _setLocalModelsFetchForTests(fetchSpy as unknown as typeof fetch)
    await loadLocalModels()
    now += LOCAL_MODELS_TTL_MS - 1
    await loadLocalModels()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    now += 1
    fetchSpy.mockImplementation(async () => jsonResponse(manifest([REMOTE_ONLY])))
    expect((await loadLocalModels()).source).toBe('remote')
    expect(fetchSpy).toHaveBeenCalledTimes(2)
    now += 60_000
    expect((await loadLocalModels()).source).toBe('remote')
    expect(fetchSpy).toHaveBeenCalledTimes(2)
  })

  it('after a network failure, asks again in 15 minutes rather than 6 hours', async () => {
    for (const failure of [
      async () => { throw new TypeError('fetch failed', { cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }) },
      async () => new Response('down', { status: 503 }),
      async () => new Response('slow down', { status: 429 }),
      // The 3 s timeout surfaces as the fetch rejecting with an AbortError.
      async () => { throw Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }) },
    ]) {
      _resetLocalModelsForTests()
      rmSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!, { force: true })
      let now = Date.parse('2026-12-08T12:00:00Z')
      _setLocalModelsNowForTests(() => now)
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const fetchSpy = vi.fn(failure)
      _setLocalModelsFetchForTests(fetchSpy as unknown as typeof fetch)
      expect((await loadLocalModels()).source).toBe('bundled')
      now += LOCAL_MODELS_NETWORK_RETRY_MS - 1
      await loadLocalModels()
      expect(fetchSpy).toHaveBeenCalledTimes(1)
      now += 1
      fetchSpy.mockImplementation((async () => jsonResponse(manifest([REMOTE_ONLY]))) as typeof failure)
      expect((await loadLocalModels()).source).toBe('remote')
      expect(fetchSpy).toHaveBeenCalledTimes(2)
    }
    expect(LOCAL_MODELS_NETWORK_RETRY_MS).toBe(15 * 60_000)
  })

  it('a bad file waits the full 6 hours, a redirect and an oversized list included', async () => {
    for (const bad of [
      async () => jsonResponse(manifest([{ ...QWEN4, rank: 0 }])),
      async () => { throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') }) },
      async () => new Response('x', { status: 200, headers: { 'Content-Length': String(LOCAL_MODELS_MAX_BYTES + 1) } }),
    ]) {
      _resetLocalModelsForTests()
      rmSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!, { force: true })
      let now = Date.parse('2026-12-08T12:00:00Z')
      _setLocalModelsNowForTests(() => now)
      vi.spyOn(console, 'warn').mockImplementation(() => undefined)
      const fetchSpy = vi.fn(bad)
      _setLocalModelsFetchForTests(fetchSpy as unknown as typeof fetch)
      await loadLocalModels()
      now += LOCAL_MODELS_TTL_MS - 1
      await loadLocalModels()
      expect(fetchSpy).toHaveBeenCalledTimes(1)
    }
  })

  it('uses a cache fetched under 6 hours ago without asking, and ignores a cache from another URL', async () => {
    const now = Date.parse('2026-12-08T12:00:00Z')
    _setLocalModelsNowForTests(() => now)
    const fetchSpy = vi.fn(async () => jsonResponse(manifest([QWEN38])))
    _setLocalModelsFetchForTests(fetchSpy as unknown as typeof fetch)
    writeFileSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!, JSON.stringify({
      schema: 1, url: DEFAULT_LOCAL_MODELS_URL, fetchedAt: new Date(now - 60_000).toISOString(), manifest: manifest([REMOTE_ONLY]),
    }))
    expect((await loadLocalModels()).source).toBe('cache')
    expect(fetchSpy).not.toHaveBeenCalled()

    _resetLocalModelsForTests()
    process.env.COS_LOCAL_MODELS_URL = 'https://mirror.example.com/local-models.json'
    fetchSpy.mockImplementation(async () => new Response('down', { status: 500 }))
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const other = await loadLocalModels()
    expect(fetchSpy).toHaveBeenCalledTimes(1)
    expect(other.source).toBe('bundled')
  })

  it('never fetches for an http override or for off, even with a cache present', async () => {
    const fetchSpy = vi.fn(async () => jsonResponse(manifest([QWEN38])))
    _setLocalModelsFetchForTests(fetchSpy as unknown as typeof fetch)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    writeFileSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!, JSON.stringify({
      schema: 1, url: DEFAULT_LOCAL_MODELS_URL, fetchedAt: new Date().toISOString(), manifest: manifest([QWEN38]),
    }))
    process.env.COS_LOCAL_MODELS_URL = 'http://www.gotcos.com/control/local-models.json'
    expect((await loadLocalModels()).source).toBe('bundled')
    process.env.COS_LOCAL_MODELS_URL = 'off'
    expect((await loadLocalModels()).source).toBe('bundled')
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('before any load, selection reads the cached copy for this URL, else bundled', () => {
    writeFileSync(process.env.COS_LOCAL_MODELS_CACHE_FILE!, JSON.stringify({
      schema: 1, url: DEFAULT_LOCAL_MODELS_URL, fetchedAt: new Date().toISOString(), manifest: manifest([REMOTE_ONLY]),
    }))
    expect(getLocalModelsSnapshot()).toMatchObject({ source: 'cache' })
    _resetLocalModelsListForTests()
    process.env.COS_LOCAL_MODELS_URL = 'off'
    expect(getLocalModelsSnapshot()).toMatchObject({ source: 'bundled' })
  })
})

describe('host and Ollama facts', () => {
  it('looks for models in OLLAMA_MODELS, then ~/.ollama/models, then the home folder', () => {
    const home = join(dir, 'home')
    mkdirSync(home)
    expect(ollamaModelsDir({}, home)).toBe(home)
    mkdirSync(join(home, '.ollama', 'models'), { recursive: true })
    expect(ollamaModelsDir({}, home)).toBe(join(home, '.ollama', 'models'))
    const custom = join(dir, 'models')
    mkdirSync(custom)
    expect(ollamaModelsDir({ OLLAMA_MODELS: custom }, home)).toBe(custom)
    expect(ollamaModelsDir({ OLLAMA_MODELS: join(dir, 'missing') }, home)).toBe(join(home, '.ollama', 'models'))
    expect(existsSync(custom)).toBe(true)
  })

  it('reads installed models with their details, null where Ollama sent none', () => {
    expect(parseInstalledOllamaModels({ models: [
      { name: 'qwen4:latest', size: 37e9, modified_at: '2026-12-08T10:00:00Z', digest: 'abc', details: { parameter_size: '35B', quantization_level: 'Q4_K_M' } },
      { model: 'llama3.2:latest' },
      // The MLX qwen4 build: Ollama sends details with no parameter_size or quantization_level.
      { name: 'qwen4-mlx:latest', size: 35891786705, details: {} },
      { size: 1 },
    ] })).toEqual([
      { name: 'qwen4:latest', sizeBytes: 37e9, modifiedAt: '2026-12-08T10:00:00Z', digest: 'abc', parameterSize: '35B', quantization: 'Q4_K_M' },
      { name: 'llama3.2:latest', sizeBytes: null, modifiedAt: null, digest: null, parameterSize: null, quantization: null },
      { name: 'qwen4-mlx:latest', sizeBytes: 35891786705, modifiedAt: null, digest: null, parameterSize: null, quantization: null },
    ])
  })

  it('compares Ollama versions as semver', () => {
    expect(compareOllamaVersions('0.40.21', '0.40.21')).toBe(0)
    expect(compareOllamaVersions('0.40.20', '0.40.21')).toBe(-1)
    expect(compareOllamaVersions('0.41.0', '0.40.99')).toBe(1)
    expect(compareOllamaVersions('1.0.0', '0.99.99')).toBe(1)
    expect(compareOllamaVersions('0.9.0', '0.10.0')).toBe(-1)
    expect(compareOllamaVersions('0.40.21-rc1', '0.40.21')).toBe(-1)
    expect(compareOllamaVersions('v0.40.21', '0.40.21')).toBe(0)
    expect(compareOllamaVersions('0.40', '0.40.0')).toBe(0)
    expect(compareOllamaVersions('banana', '0.40.21')).toBeNull()
  })
})

describe('blocked reasons', () => {
  const host = { memoryGB: 64, freeDiskBytes: 500e9 }
  const ollama = { ready: true, version: '0.41.0' }
  it('blocks on memory, then disk, then Ollama offline, then an old Ollama, in that order', () => {
    expect(blockedReasonFor(QWEN4, { installed: false, host, ollama })).toBeUndefined()
    expect(blockedReasonFor(QWEN4, { installed: false, host: { memoryGB: 32, freeDiskBytes: 1 }, ollama: { ready: false, version: '0.1.0' } })).toBe('memory')
    expect(blockedReasonFor(QWEN4, { installed: false, host: { memoryGB: 64, freeDiskBytes: 1 }, ollama: { ready: false, version: '0.1.0' } })).toBe('disk')
    expect(blockedReasonFor(QWEN4, { installed: false, host, ollama: { ready: false, version: '0.1.0' } })).toBe('ollama_offline')
    expect(blockedReasonFor(QWEN4, { installed: false, host, ollama: { ready: true, version: '0.40.20' } })).toBe('ollama_version')
  })
  it('memory and disk boundaries are exact', () => {
    expect(blockedReasonFor(QWEN4, { installed: false, host: { memoryGB: 48, freeDiskBytes: 500e9 }, ollama })).toBeUndefined()
    expect(blockedReasonFor(QWEN4, { installed: false, host: { memoryGB: 47.9, freeDiskBytes: 500e9 }, ollama })).toBe('memory')
    const need = diskBytesNeeded(QWEN4)
    expect(need).toBe(45_700_000_000)
    expect(blockedReasonFor(QWEN4, { installed: false, host: { memoryGB: 64, freeDiskBytes: need }, ollama })).toBeUndefined()
    expect(blockedReasonFor(QWEN4, { installed: false, host: { memoryGB: 64, freeDiskBytes: need - 1 }, ollama })).toBe('disk')
  })
  it('an installed model skips memory but not disk (an update can fetch a whole new blob); unknown disk or version never blocks', () => {
    expect(blockedReasonFor(QWEN4, { installed: true, host: { memoryGB: 8, freeDiskBytes: 500e9 }, ollama })).toBeUndefined()
    expect(blockedReasonFor(QWEN4, { installed: true, host: { memoryGB: 8, freeDiskBytes: diskBytesNeeded(QWEN4) - 1 }, ollama })).toBe('disk')
    expect(blockedReasonFor(QWEN4, { installed: false, host: { memoryGB: 64, freeDiskBytes: null }, ollama: { ready: true, version: null } })).toBeUndefined()
    expect(blockedReasonFor(QWEN4, { installed: false, host, ollama: { ready: true, version: 'dev-build' } })).toBeUndefined()
  })
  it('fits is false only for memory; installed and active are matched the way Ollama names tags', () => {
    const list: LocalModelsManifest = { schema: 1, updatedAt: '2026-12-08', models: [QWEN38, { ...QWEN4, tag: 'qwen4' }] }
    const rows = recommendFor(list, {
      host: { memoryGB: 36, freeDiskBytes: 1 },
      ollama: { ready: true, origin: 'http://127.0.0.1:11434', version: '0.41.0', installed: [{ name: 'qwen3.8:27b', sizeBytes: 1, modifiedAt: null, digest: null, parameterSize: null, quantization: null }] },
      active: 'qwen3.8:27b',
    })
    expect(rows.map(r => [r.tag, r.installed, r.fits, r.blockedReason, r.isActive])).toEqual([
      ['qwen4', false, false, 'memory', false],
      // Installed still needs the disk: an update can fetch a whole new blob.
      ['qwen3.8:27b', true, true, 'disk', true],
    ])
    const diskOnly = recommendFor(list, { host: { memoryGB: 64, freeDiskBytes: 1 }, ollama: { ready: true, origin: '', version: '0.41.0', installed: [] }, active: '' })
    expect(diskOnly.map(r => [r.fits, r.blockedReason])).toEqual([[true, 'disk'], [true, 'disk']])
    const offline = recommendFor(list, { host: { memoryGB: 64, freeDiskBytes: 900e9 }, ollama: { ready: false, origin: '', version: null, installed: [] }, active: '' })
    expect(offline.map(r => [r.fits, r.blockedReason])).toEqual([[true, 'ollama_offline'], [true, 'ollama_offline']])
  })
})

describe('selection', () => {
  it('with no pin picks the highest-ranked installed listed model, else the first tag', () => {
    expect(selectOllamaModel(['llama3.2:latest', 'qwen3.8:27b', 'qwen4:latest'])).toBe('qwen4:latest')
    expect(selectOllamaModel(['llama3.2:latest', 'qwen3.8:27b'])).toBe('qwen3.8:27b')
    expect(selectOllamaModel(['llama3.2:latest', 'mistral:latest'])).toBe('llama3.2:latest')
    expect(selectOllamaModel(['llama3.2:latest', 'qwen4'])).toBe('qwen4')
  })
  it('an explicit pin always wins, from the argument or COS_OLLAMA_MODEL', () => {
    expect(selectOllamaModel(['qwen4:latest', 'llama3.2:latest'], 'llama3.2')).toBe('llama3.2:latest')
    process.env.COS_OLLAMA_MODEL = 'llama3.2:latest'
    expect(selectOllamaModel(['qwen4:latest', 'llama3.2:latest'])).toBe('llama3.2:latest')
    process.env.COS_OLLAMA_MODEL = 'missing'
    expect(selectOllamaModel(['qwen4:latest'])).toBe('')
  })
  it('never picks a listed model that cannot chat, such as an embedding-only one', () => {
    setLocalModelsSnapshot({ source: 'remote', manifest: { schema: 1, updatedAt: '2026-12-09', models: [
      { ...QWEN38, tag: 'embedder:latest', capabilities: ['embedding'], rank: 1 },
      { ...QWEN38, tag: 'bare:latest', capabilities: [], rank: 2 },
      { ...QWEN38, rank: 3 },
    ] } })
    expect(selectOllamaModel(['embedder:latest', 'bare:latest', 'qwen3.8:27b'])).toBe('qwen3.8:27b')
    expect(selectOllamaModel(['embedder:latest', 'llama3.2:latest'])).toBe('embedder:latest')
    for (const capabilities of [['completion'], ['tools'], ['thinking'], ['insert'], ['embedding', 'completion']]) {
      setLocalModelsSnapshot({ source: 'remote', manifest: { schema: 1, updatedAt: '2026-12-09', models: [{ ...QWEN38, capabilities, rank: 1 }] } })
      expect(pickRankedInstalledModel(['llama3.2:latest', 'qwen3.8:27b']), capabilities.join(',')).toBe('qwen3.8:27b')
    }
    for (const capabilities of [['vision'], ['embedding']]) {
      setLocalModelsSnapshot({ source: 'remote', manifest: { schema: 1, updatedAt: '2026-12-09', models: [{ ...QWEN38, capabilities, rank: 1 }] } })
      expect(pickRankedInstalledModel(['qwen3.8:27b']), capabilities.join(',')).toBe('')
    }
  })

  it('follows the rank of the list in use, not list order', () => {
    setLocalModelsSnapshot({ source: 'remote', manifest: { schema: 1, updatedAt: '2026-12-09', models: [
      { ...QWEN4, rank: 5 }, { ...QWEN38, rank: 2 },
    ] } })
    expect(selectOllamaModel(['qwen4:latest', 'qwen3.8:27b'])).toBe('qwen3.8:27b')
    expect(pickRankedInstalledModel(['qwen4:latest'])).toBe('qwen4:latest')
    expect(pickRankedInstalledModel(['llama3.2:latest'])).toBe('')
  })
})
