// Recommended local models for this Mac (server 7.0.132, spec 2026-12-08 "Local model updates in COS").
//
// The list (local-models-list.ts) comes from https://www.gotcos.com/control/local-models.json at most every 6 h,
// with a 3 s timeout and a 64 KB cap, validated whole; the last good copy is cached in the runtime data dir, and the
// bundled copy is the floor. The request carries nothing about the user: no token, no id, no version.
//
// This module also reads the facts a recommendation needs (memory, free disk where Ollama keeps models, the Ollama
// version and what is installed) and decides, in ONE place, why a model is blocked. GET /api/ollama/library and
// POST /api/ollama/pull both use blockedReasonFor, so the list and the download refusals can never disagree.

import { existsSync, mkdirSync } from 'node:fs'
import { statfs } from 'node:fs/promises'
import { homedir, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { atomicWriteFileSync } from './atomic-fs.js'
import { DEFAULT_OLLAMA_ORIGIN, getOllamaCatalog, ollamaFetch, resolveOllamaOrigin } from './ollama-catalog.js'
import {
  getLocalModelsSnapshot,
  loadBundledLocalModels,
  localModelsCachePath,
  normalizeOllamaTag,
  readLocalModelsCache,
  resolveLocalModelsUrl,
  setLocalModelsSnapshot,
  validateLocalModelsManifest,
  type LocalModelEntry,
  type LocalModelsCacheRecord,
  type LocalModelsManifest,
  type LocalModelsSnapshot,
  type LocalModelsSource,
} from './local-models-list.js'

export * from './local-models-list.js'

export const LOCAL_MODELS_TTL_MS = 6 * 60 * 60_000
/** After a network failure (no answer, timeout, 5xx, 429) the list is asked again sooner than after a bad file. */
export const LOCAL_MODELS_NETWORK_RETRY_MS = 15 * 60_000
export const LOCAL_MODELS_TIMEOUT_MS = 3_000
export const LOCAL_MODELS_MAX_BYTES = 64 * 1024
const OLLAMA_PROBE_TIMEOUT_MS = 2_000
const GIB = 1024 ** 3
/** Free space a download needs: 1.1 x the model plus 5 GB, so Ollama's temp files and the Mac itself have room. */
const DISK_MARGIN_BYTES = 5_000_000_000
const DISK_FACTOR = 1.1

type FetchLike = typeof fetch
let listFetch: FetchLike = globalThis.fetch.bind(globalThis)
let nowMs: () => number = () => Date.now()

export function _setLocalModelsFetchForTests(fn: FetchLike | null): void {
  listFetch = fn ?? globalThis.fetch.bind(globalThis)
}

export function _setLocalModelsNowForTests(fn: (() => number) | null): void {
  nowMs = fn ?? (() => Date.now())
}

/**
 * The last remote answer this process saw, per URL, and how long it holds. A good list and a bad file (oversized, not
 * JSON, invalid, a redirect, a 4xx) hold 6 h; a network failure holds 15 minutes, so a Mac that boots offline picks
 * the list up soon after it is back online.
 */
let remote: { url: string; attemptAt: number; holdMs: number; manifest: LocalModelsManifest | null } | null = null
let inflight: Promise<LocalModelsSnapshot> | null = null
let warnedInvalidUrl = ''

class ListRejected extends Error {
  constructor(message: string, readonly network = false) { super(message) }
}

async function readCapped(response: Response, controller: AbortController): Promise<string> {
  const declared = Number(response.headers.get('content-length'))
  if (Number.isFinite(declared) && declared > LOCAL_MODELS_MAX_BYTES) throw new ListRejected('over 64 KB')
  if (!response.body) return ''
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > LOCAL_MODELS_MAX_BYTES) {
      controller.abort()
      throw new ListRejected('over 64 KB')
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks.map(chunk => Buffer.from(chunk))).toString('utf-8')
}

async function fetchRemoteList(url: string): Promise<LocalModelsManifest> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), LOCAL_MODELS_TIMEOUT_MS)
  try {
    // Nothing about the user: no token, no id, no version header. Only what any browser would send. A redirect is
    // refused, never followed: the list comes from the one URL configured.
    const response = await listFetch(url, { signal: controller.signal, redirect: 'error', headers: { Accept: 'application/json' } })
    if (response.status >= 300 && response.status < 400) throw new ListRejected('redirected')
    if (!response.ok) throw new ListRejected(`HTTP ${response.status}`, response.status >= 500 || response.status === 429)
    const raw = await readCapped(response, controller)
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch {
      throw new ListRejected('not JSON')
    }
    const checked = validateLocalModelsManifest(parsed)
    if (!checked.ok) throw new ListRejected(checked.error)
    return checked.manifest
  } catch (error: any) {
    if (error instanceof ListRejected) throw error
    if (error?.name === 'AbortError') throw new ListRejected('timed out', true)
    // fetch with redirect 'error' throws TypeError('fetch failed') whose cause names the redirect: a file problem.
    if (/redirect/i.test(String(error?.cause?.message ?? ''))) throw new ListRejected('redirected')
    throw new ListRejected(String(error?.cause?.code ?? error?.message ?? 'unreachable').slice(0, 120), true)
  } finally {
    clearTimeout(timer)
  }
}

function writeCache(url: string, manifest: LocalModelsManifest, fetchedAt: number): void {
  const path = localModelsCachePath()
  const record: LocalModelsCacheRecord = { schema: 1, url, fetchedAt: new Date(fetchedAt).toISOString(), manifest }
  try {
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    atomicWriteFileSync(path, JSON.stringify(record, null, 2) + '\n', { mode: 0o600 })
  } catch (error: any) {
    console.warn(`[local-models] cache not written: ${String(error?.code ?? error?.message ?? error).slice(0, 80)}`)
  }
}

function fallback(url: string): LocalModelsSnapshot {
  const cached = readLocalModelsCache(url)
  return cached ? { manifest: cached.manifest, source: 'cache' } : { manifest: loadBundledLocalModels(), source: 'bundled' }
}

async function loadNow(): Promise<LocalModelsSnapshot> {
  const target = resolveLocalModelsUrl()
  if (target.mode === 'off') return { manifest: loadBundledLocalModels(), source: 'bundled' }
  if (target.mode === 'invalid') {
    if (warnedInvalidUrl !== target.error) {
      warnedInvalidUrl = target.error
      console.warn(`[local-models] ${target.error}; using the bundled list`)
    }
    return { manifest: loadBundledLocalModels(), source: 'bundled' }
  }
  const url = target.url
  const now = nowMs()
  const fresh = (at: number, holdMs = LOCAL_MODELS_TTL_MS) => now - at >= 0 && now - at < holdMs
  if (remote && remote.url === url && fresh(remote.attemptAt, remote.holdMs)) {
    return remote.manifest ? { manifest: remote.manifest, source: 'remote' } : fallback(url)
  }
  // A copy fetched within 6 h (by an earlier run of the server) is used as it is, without asking again.
  const cached = readLocalModelsCache(url)
  if (cached && fresh(cached.fetchedAt)) return { manifest: cached.manifest, source: 'cache' }
  try {
    const manifest = await fetchRemoteList(url)
    remote = { url, attemptAt: now, holdMs: LOCAL_MODELS_TTL_MS, manifest }
    writeCache(url, manifest, now)
    return { manifest, source: 'remote' }
  } catch (error: any) {
    const network = error instanceof ListRejected && error.network
    remote = { url, attemptAt: now, holdMs: network ? LOCAL_MODELS_NETWORK_RETRY_MS : LOCAL_MODELS_TTL_MS, manifest: null }
    const kept = fallback(url)
    console.warn(`[local-models] remote list rejected (${String(error?.message ?? error).slice(0, 160)}); using the ${kept.source} copy`)
    return kept
  }
}

/** Refresh the list if it is due, and publish the result as the snapshot selection reads. Never throws. */
export async function loadLocalModels(): Promise<LocalModelsSnapshot> {
  if (inflight) return inflight
  inflight = loadNow().then(next => {
    setLocalModelsSnapshot(next)
    return next
  }).finally(() => {
    inflight = null
  })
  return inflight
}

export function _resetLocalModelsForTests(): void {
  remote = null
  inflight = null
  warnedInvalidUrl = ''
}

// ── Host facts ──────────────────────────────────────────────────────────────

export interface HostFacts {
  memoryGB: number
  /** Null when the free space could not be read; then disk never blocks. */
  freeDiskBytes: number | null
}

/** Where Ollama keeps models: OLLAMA_MODELS when it exists, else ~/.ollama/models, else the home folder. */
export function ollamaModelsDir(env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const custom = env.OLLAMA_MODELS?.trim()
  if (custom && existsSync(custom)) return resolve(custom)
  const standard = join(home, '.ollama', 'models')
  return existsSync(standard) ? standard : home
}

async function readHostFactsNow(): Promise<HostFacts> {
  const memoryGB = Math.round((totalmem() / GIB) * 10) / 10
  let freeDiskBytes: number | null = null
  try {
    const stats = await statfs(ollamaModelsDir())
    freeDiskBytes = Number(stats.bavail) * Number(stats.bsize)
    if (!Number.isFinite(freeDiskBytes)) freeDiskBytes = null
  } catch {
    freeDiskBytes = null
  }
  return { memoryGB, freeDiskBytes }
}

let hostFacts: () => Promise<HostFacts> = readHostFactsNow

export function _setHostFactsForTests(fn: (() => Promise<HostFacts>) | null): void {
  hostFacts = fn ?? readHostFactsNow
}

export function readHostFacts(): Promise<HostFacts> {
  return hostFacts()
}

// ── Ollama facts ────────────────────────────────────────────────────────────

export interface InstalledOllamaModel {
  name: string
  sizeBytes: number | null
  modifiedAt: string | null
  digest: string | null
  parameterSize: string | null
  quantization: string | null
}

export interface OllamaFacts {
  /** Ollama answered GET /api/tags on loopback. True with zero models installed. */
  ready: boolean
  origin: string
  version: string | null
  error?: string
  installed: InstalledOllamaModel[]
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function parseInstalledOllamaModels(body: unknown): InstalledOllamaModel[] {
  const models = body && typeof body === 'object' ? (body as { models?: unknown }).models : null
  if (!Array.isArray(models)) return []
  const out: InstalledOllamaModel[] = []
  for (const row of models) {
    if (!row || typeof row !== 'object') continue
    const record = row as Record<string, unknown>
    const name = str(record.name) ?? str(record.model)
    if (!name) continue
    const details = record.details && typeof record.details === 'object' ? record.details as Record<string, unknown> : {}
    out.push({
      name,
      sizeBytes: typeof record.size === 'number' && Number.isFinite(record.size) && record.size >= 0 ? record.size : null,
      modifiedAt: str(record.modified_at),
      digest: str(record.digest),
      parameterSize: str(details.parameter_size),
      quantization: str(details.quantization_level),
    })
  }
  return out
}

async function getJson(url: string): Promise<{ ok: true; body: unknown } | { ok: false; error: string }> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), OLLAMA_PROBE_TIMEOUT_MS)
  try {
    // ollamaFetch, never raw fetch: the test seam, and loopback only through resolveOllamaOrigin.
    const response = await ollamaFetch(url, { signal: controller.signal, redirect: 'error' })
    if (!response.ok) return { ok: false, error: `HTTP ${response.status}` }
    return { ok: true, body: await response.json() }
  } catch (error: any) {
    return { ok: false, error: error?.name === 'AbortError' ? 'timed out' : String(error?.message ?? 'unreachable').slice(0, 120) }
  } finally {
    clearTimeout(timer)
  }
}

export async function probeOllamaFacts(): Promise<OllamaFacts> {
  const resolved = resolveOllamaOrigin()
  if (!resolved.ok) return { ready: false, origin: DEFAULT_OLLAMA_ORIGIN, version: null, error: resolved.error, installed: [] }
  const origin = resolved.origin
  const [tags, version] = await Promise.all([getJson(`${origin}/api/tags`), getJson(`${origin}/api/version`)])
  const versionText = version.ok ? str((version.body as { version?: unknown } | null)?.version) : null
  if (!tags.ok) return { ready: false, origin, version: versionText, error: `ollama /api/tags ${tags.error}`, installed: [] }
  return { ready: true, origin, version: versionText, installed: parseInstalledOllamaModels(tags.body) }
}

// ── Versions ────────────────────────────────────────────────────────────────

const OLLAMA_VERSION_RE = /^v?(\d+)\.(\d+)(?:\.(\d+))?(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/

/** Semver order for Ollama versions. A prerelease sorts before its release. Null when either side does not parse. */
export function compareOllamaVersions(a: string, b: string): number | null {
  const left = OLLAMA_VERSION_RE.exec(String(a ?? '').trim())
  const right = OLLAMA_VERSION_RE.exec(String(b ?? '').trim())
  if (!left || !right) return null
  for (let index = 1; index <= 3; index++) {
    const diff = Number(left[index] ?? 0) - Number(right[index] ?? 0)
    if (diff !== 0) return diff < 0 ? -1 : 1
  }
  if (left[4] && !right[4]) return -1
  if (!left[4] && right[4]) return 1
  return 0
}

// ── Blocking ────────────────────────────────────────────────────────────────

export type BlockedReason = 'memory' | 'disk' | 'ollama_version' | 'ollama_offline'

export function diskBytesNeeded(entry: Pick<LocalModelEntry, 'diskBytes'>): number {
  return Math.ceil(entry.diskBytes * DISK_FACTOR + DISK_MARGIN_BYTES)
}

/**
 * Why this Mac cannot take this model now, in a fixed order: memory, disk, Ollama offline, Ollama version. This order
 * is the library's (memory first, so `fits` false always comes with 'memory'); POST /api/ollama/pull checks Ollama
 * offline itself, right after the name check and before the list, busy, memory and disk checks. A model already installed skips the memory check only: an update can fetch a
 * whole new blob while the old one stays until Ollama prunes it, so it needs the same free space as a first download.
 * An unknown free space or Ollama version never blocks; Ollama's own error then fails the download instead.
 */
export function blockedReasonFor(
  entry: LocalModelEntry,
  facts: { installed: boolean; host: HostFacts; ollama: Pick<OllamaFacts, 'ready' | 'version'> },
): BlockedReason | undefined {
  if (!facts.installed && facts.host.memoryGB < entry.minMemoryGB) return 'memory'
  if (facts.host.freeDiskBytes !== null && facts.host.freeDiskBytes < diskBytesNeeded(entry)) return 'disk'
  if (!facts.ollama.ready) return 'ollama_offline'
  if (facts.ollama.version) {
    const order = compareOllamaVersions(facts.ollama.version, entry.minOllama)
    if (order !== null && order < 0) return 'ollama_version'
  }
  return undefined
}

export function isInstalledTag(tag: string, installed: Array<{ name: string }>): boolean {
  const key = normalizeOllamaTag(tag)
  return !!key && installed.some(model => normalizeOllamaTag(model.name) === key)
}

// ── GET /api/ollama/library ─────────────────────────────────────────────────

export interface RecommendedLocalModel extends LocalModelEntry {
  installed: boolean
  fits: boolean
  blockedReason?: BlockedReason
  isActive: boolean
}

export interface OllamaLibrary<P = unknown> {
  ok: true
  ollama: { ready: boolean; origin: string; version: string | null; error?: string }
  host: HostFacts
  active: string
  pinned: string | null
  installed: InstalledOllamaModel[]
  recommended: RecommendedLocalModel[]
  manifest: { source: LocalModelsSource; updatedAt: string }
  pull: P | null
}

export function recommendFor(
  manifest: LocalModelsManifest,
  facts: { host: HostFacts; ollama: OllamaFacts; active: string },
): RecommendedLocalModel[] {
  const active = normalizeOllamaTag(facts.active)
  return [...manifest.models].sort((a, b) => a.rank - b.rank).map(entry => {
    const installed = isInstalledTag(entry.tag, facts.ollama.installed)
    const blockedReason = blockedReasonFor(entry, { installed, host: facts.host, ollama: facts.ollama })
    return {
      ...entry,
      capabilities: [...entry.capabilities],
      installed,
      // `fits` is about the Mac itself: false only for memory, which no click can fix, so Control hides the row.
      // Disk, Ollama offline and an old Ollama come with fits true and a blockedReason the person can act on.
      fits: blockedReason !== 'memory',
      ...(blockedReason ? { blockedReason } : {}),
      isActive: !!active && normalizeOllamaTag(entry.tag) === active,
    }
  })
}

export async function buildOllamaLibrary<P>(pull: () => P | null): Promise<OllamaLibrary<P>> {
  const [list, ollama, host] = await Promise.all([loadLocalModels(), probeOllamaFacts(), readHostFacts()])
  // The catalog answers from its own snapshot for up to 30 s, so `active` is what COS uses right now. A model the
  // newly loaded list ranks higher is picked at the catalog's next refresh, not necessarily in this answer.
  const catalog = await getOllamaCatalog()
  const pinned = process.env.COS_OLLAMA_MODEL?.trim() || null
  return {
    ok: true,
    ollama: { ready: ollama.ready, origin: ollama.origin, version: ollama.version, ...(ollama.error ? { error: ollama.error } : {}) },
    host,
    active: catalog.model,
    pinned,
    installed: ollama.installed,
    recommended: recommendFor(list.manifest, { host, ollama, active: catalog.model }),
    manifest: { source: list.source, updatedAt: list.manifest.updatedAt },
    pull: pull(),
  }
}

/** The listed entry for a tag, by Ollama's own equivalence (`qwen4` is `qwen4:latest`). */
export function findListedModel(tag: string, manifest: LocalModelsManifest = getLocalModelsSnapshot().manifest): LocalModelEntry | null {
  const key = normalizeOllamaTag(tag)
  return (key && manifest.models.find(entry => normalizeOllamaTag(entry.tag) === key)) || null
}
