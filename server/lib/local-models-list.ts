// The curated list of recommended Ollama models (local model updates, server 7.0.132).
//
// This module is the pure part: the schema, its validation, the bundled copy, the cached last-good remote copy and
// the in-memory snapshot that selectOllamaModel reads synchronously. It imports nothing from ollama-catalog.ts, so
// the catalog can read the snapshot without an import cycle. The remote fetch, host facts and the library answer
// live in local-models.ts.
//
// Fallback order: remote, then cache, then bundled. The bundled copy ships in the package at
// server/lib/local-models.json (server/data/ is the package's runtime-state folder, excluded from the tarball, so the
// list does not live there). The cache lives in the runtime data dir (COS_DATA_DIR), never in the package.

import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { dataPath } from './data-dir.js'

export const LOCAL_MODELS_SCHEMA = 1
export const DEFAULT_LOCAL_MODELS_URL = 'https://www.gotcos.com/control/local-models.json'
/**
 * Official Ollama library tags only. No `/` anywhere, so a namespaced or registry model can never be named. The name
 * is lowercase; the tag after the colon may carry capitals, as quantization tags do (qwen3.8:27b-q4_K_M), so an
 * installed one can be re-pulled.
 */
export const OLLAMA_LIBRARY_TAG_RE = /^[a-z0-9][a-z0-9._-]{0,63}(:[A-Za-z0-9][A-Za-z0-9._-]{0,63})?$/
/** Ollama's own capability names (`/api/show` capabilities). Anything else rejects the file. */
export const LOCAL_MODEL_CAPABILITIES: readonly string[] = ['completion', 'tools', 'insert', 'vision', 'embedding', 'thinking']
const MAX_MODELS = 50
const MAX_DISK_BYTES = 4e12
const MAX_MEMORY_GB = 4096
const MAX_RANK = 1000
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/
const CONTROL_RE = /[\u0000-\u001f\u007f]/

export interface LocalModelEntry {
  tag: string
  family: string
  name: string
  summary: string
  diskBytes: number
  minMemoryGB: number
  capabilities: string[]
  released: string
  minOllama: string
  rank: number
}

export interface LocalModelsManifest {
  schema: 1
  updatedAt: string
  models: LocalModelEntry[]
}

export type LocalModelsSource = 'remote' | 'cache' | 'bundled'

export interface LocalModelsSnapshot {
  manifest: LocalModelsManifest
  source: LocalModelsSource
}

export type LocalModelsValidation = { ok: true; manifest: LocalModelsManifest } | { ok: false; error: string }

/** `qwen4` and `qwen4:latest` are the same model to Ollama. Compare only in this form. */
export function normalizeOllamaTag(tag: string): string {
  const t = String(tag ?? '').trim().toLowerCase()
  if (!t) return ''
  return t.includes(':') ? t : `${t}:latest`
}

export function isOllamaLibraryTag(tag: unknown): tag is string {
  return typeof tag === 'string' && OLLAMA_LIBRARY_TAG_RE.test(tag)
}

function text(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null
  const t = value.trim()
  if (!t || t.length > max || CONTROL_RE.test(t)) return null
  return t
}

function positive(value: unknown, max: number, integer: boolean): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > max) return null
  if (integer && !Number.isInteger(value)) return null
  return value
}

function isDate(value: unknown): value is string {
  return typeof value === 'string' && DATE_RE.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00Z`))
}

/**
 * Validate a whole list. Any bad entry rejects the whole file: a half-applied list would recommend some models from a
 * file that is known to be wrong. Unknown keys are dropped rather than rejected, so a field added to the hosted file
 * later does not stop every older server from reading it; only the known fields below are ever copied out.
 */
export function validateLocalModelsManifest(raw: unknown): LocalModelsValidation {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'not a JSON object' }
  const body = raw as Record<string, unknown>
  if (body.schema !== LOCAL_MODELS_SCHEMA) return { ok: false, error: `schema is not ${LOCAL_MODELS_SCHEMA}` }
  if (!isDate(body.updatedAt)) return { ok: false, error: 'updatedAt is not a YYYY-MM-DD date' }
  if (!Array.isArray(body.models) || body.models.length === 0) return { ok: false, error: 'models is not a non-empty list' }
  if (body.models.length > MAX_MODELS) return { ok: false, error: `more than ${MAX_MODELS} models` }
  const models: LocalModelEntry[] = []
  const seen = new Set<string>()
  for (let index = 0; index < body.models.length; index++) {
    const row = body.models[index]
    const at = `models[${index}]`
    if (!row || typeof row !== 'object' || Array.isArray(row)) return { ok: false, error: `${at} is not an object` }
    const entry = row as Record<string, unknown>
    if (!isOllamaLibraryTag(entry.tag)) return { ok: false, error: `${at}.tag is not an Ollama library tag` }
    const key = normalizeOllamaTag(entry.tag)
    if (seen.has(key)) return { ok: false, error: `${at}.tag repeats ${key}` }
    seen.add(key)
    const family = text(entry.family, 64)
    if (!family) return { ok: false, error: `${at}.family is missing` }
    const name = text(entry.name, 80)
    if (!name) return { ok: false, error: `${at}.name is missing` }
    const summary = text(entry.summary, 240)
    if (!summary) return { ok: false, error: `${at}.summary is missing` }
    const diskBytes = positive(entry.diskBytes, MAX_DISK_BYTES, true)
    if (diskBytes === null) return { ok: false, error: `${at}.diskBytes is not a positive whole number` }
    const minMemoryGB = positive(entry.minMemoryGB, MAX_MEMORY_GB, false)
    if (minMemoryGB === null) return { ok: false, error: `${at}.minMemoryGB is not a positive number` }
    const rank = positive(entry.rank, MAX_RANK, true)
    if (rank === null) return { ok: false, error: `${at}.rank is not a positive whole number` }
    if (!Array.isArray(entry.capabilities)) return { ok: false, error: `${at}.capabilities is not a list` }
    const capabilities: string[] = []
    for (const capability of entry.capabilities) {
      if (typeof capability !== 'string' || !LOCAL_MODEL_CAPABILITIES.includes(capability)) {
        return { ok: false, error: `${at}.capabilities has an unknown value` }
      }
      if (!capabilities.includes(capability)) capabilities.push(capability)
    }
    if (!isDate(entry.released)) return { ok: false, error: `${at}.released is not a YYYY-MM-DD date` }
    if (typeof entry.minOllama !== 'string' || !VERSION_RE.test(entry.minOllama)) {
      return { ok: false, error: `${at}.minOllama is not a version like 0.40.21` }
    }
    models.push({
      tag: entry.tag, family, name, summary, diskBytes, minMemoryGB, capabilities,
      released: entry.released, minOllama: entry.minOllama, rank,
    })
  }
  return { ok: true, manifest: { schema: 1, updatedAt: body.updatedAt, models } }
}

export type LocalModelsUrl = { mode: 'remote'; url: string } | { mode: 'off' } | { mode: 'invalid'; error: string }

/** COS_LOCAL_MODELS_URL: unset means the gotcos.com list, `off` means bundled only, anything else must be https. */
export function resolveLocalModelsUrl(raw: string | undefined = process.env.COS_LOCAL_MODELS_URL): LocalModelsUrl {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return { mode: 'remote', url: DEFAULT_LOCAL_MODELS_URL }
  if (trimmed.toLowerCase() === 'off') return { mode: 'off' }
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'https:') return { mode: 'invalid', error: 'COS_LOCAL_MODELS_URL must be https' }
    if (url.username || url.password) return { mode: 'invalid', error: 'COS_LOCAL_MODELS_URL must not include credentials' }
    return { mode: 'remote', url: url.href }
  } catch {
    return { mode: 'invalid', error: 'COS_LOCAL_MODELS_URL is not a valid URL' }
  }
}

const EMPTY_MANIFEST: LocalModelsManifest = { schema: 1, updatedAt: '', models: [] }
let bundledManifest: LocalModelsManifest | null = null

export function bundledLocalModelsPath(): string {
  return resolve(import.meta.dirname, 'local-models.json')
}

/** The copy that ships in the package. A broken one is a build defect (local-models.test.ts pins it valid). */
export function loadBundledLocalModels(): LocalModelsManifest {
  if (bundledManifest) return bundledManifest
  try {
    const checked = validateLocalModelsManifest(JSON.parse(readFileSync(bundledLocalModelsPath(), 'utf-8')))
    if (checked.ok) {
      bundledManifest = checked.manifest
      return bundledManifest
    }
    console.warn(`[local-models] bundled list rejected: ${checked.error}`)
  } catch (error: any) {
    console.warn(`[local-models] bundled list unreadable: ${String(error?.message ?? error).slice(0, 160)}`)
  }
  bundledManifest = EMPTY_MANIFEST
  return bundledManifest
}

export interface LocalModelsCacheRecord {
  schema: 1
  url: string
  fetchedAt: string
  manifest: LocalModelsManifest
}

export function localModelsCachePath(): string {
  return resolve(process.env.COS_LOCAL_MODELS_CACHE_FILE?.trim() || dataPath('local-models-cache.json'))
}

/** The last good remote copy, only when it came from the URL in use now and still validates. */
export function readLocalModelsCache(url: string): { manifest: LocalModelsManifest; fetchedAt: number } | null {
  const path = localModelsCachePath()
  if (!existsSync(path)) return null
  try {
    const record = JSON.parse(readFileSync(path, 'utf-8')) as Partial<LocalModelsCacheRecord>
    if (!record || record.schema !== 1 || record.url !== url) return null
    const fetchedAt = Date.parse(String(record.fetchedAt ?? ''))
    if (!Number.isFinite(fetchedAt)) return null
    const checked = validateLocalModelsManifest(record.manifest)
    return checked.ok ? { manifest: checked.manifest, fetchedAt } : null
  } catch {
    return null
  }
}

let snapshot: LocalModelsSnapshot | null = null

/** What selection and the library read now. Before any load: the cached remote copy for this URL, else bundled. */
export function getLocalModelsSnapshot(): LocalModelsSnapshot {
  if (snapshot) return snapshot
  const target = resolveLocalModelsUrl()
  const cached = target.mode === 'remote' ? readLocalModelsCache(target.url) : null
  snapshot = cached ? { manifest: cached.manifest, source: 'cache' } : { manifest: loadBundledLocalModels(), source: 'bundled' }
  return snapshot
}

export function setLocalModelsSnapshot(next: LocalModelsSnapshot): void {
  snapshot = next
}

/** Capabilities that mean a model answers chat. An entry with none of them (embedding-only, say) is never the chat model. */
export const CHAT_CAPABILITIES: readonly string[] = ['completion', 'tools', 'thinking', 'insert']

export function isChatModelEntry(entry: Pick<LocalModelEntry, 'capabilities'>): boolean {
  return entry.capabilities.some(capability => CHAT_CAPABILITIES.includes(capability))
}

/**
 * The highest-ranked listed chat model among `installed`, as the installed name. Empty when none is listed.
 * Entries without a chat capability are skipped, so a hosted list can never make an embedding model the chat model.
 * Ties on rank keep list order.
 */
export function pickRankedInstalledModel(installed: string[], manifest: LocalModelsManifest = getLocalModelsSnapshot().manifest): string {
  const byKey = new Map<string, string>()
  for (const name of installed) {
    const key = normalizeOllamaTag(name)
    if (key && !byKey.has(key)) byKey.set(key, name)
  }
  let best: { name: string; rank: number } | null = null
  for (const entry of manifest.models) {
    if (!isChatModelEntry(entry)) continue
    const name = byKey.get(normalizeOllamaTag(entry.tag))
    if (name && (!best || entry.rank < best.rank)) best = { name, rank: entry.rank }
  }
  return best?.name ?? ''
}

export function _resetLocalModelsListForTests(): void {
  snapshot = null
  bundledManifest = null
}
