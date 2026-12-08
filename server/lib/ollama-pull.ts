// One background Ollama download at a time (server 7.0.132, spec 2026-12-08 "Local model updates in COS").
//
// A model is 17 to 37 GB, so a download only ever starts from POST /api/ollama/pull, never on its own. The job runs in
// this process: it survives the client going away (Settings closed, phone asleep) but not a server restart. Ollama
// keeps the layers it already has, so pulling again resumes.
//
// Progress comes from Ollama's POST /api/pull {model, stream:true} NDJSON. totalBytes is the sum of `total` over the
// distinct digests seen and completedBytes the sum of the latest `completed` per digest. An `error` line fails the job
// with Ollama's text. Start, finish, failure, cancel and every refusal go to the server log ([ollama-pull] lines in
// server.log) and to one JSON line each in ollama-pulls.jsonl in the data dir.

import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { dataPath } from './data-dir.js'
import { getOllamaCatalog, ollamaFetch } from './ollama-catalog.js'
import {
  blockedReasonFor,
  diskBytesNeeded,
  findListedModel,
  isOllamaLibraryTag,
  loadLocalModels,
  normalizeOllamaTag,
  probeOllamaFacts,
  readHostFacts,
  type BlockedReason,
} from './local-models.js'

export type PullState = 'running' | 'succeeded' | 'failed' | 'canceled'

export interface PullJob {
  id: string
  tag: string
  state: PullState
  status: string
  completedBytes: number
  totalBytes: number
  percent: number
  startedAt: string
  finishedAt?: string
  error?: string
}

export type PullRefusalCode =
  | 'ollama.tag_not_allowed'
  | 'ollama.pull_busy'
  | 'ollama.memory_too_small'
  | 'ollama.disk_full'
  | 'ollama.offline'
  | 'ollama.version_too_old'

export interface PullRefusal {
  ok: false
  status: number
  code: PullRefusalCode
  message: string
  need?: string
  have?: string | null
  /** 507 only: the free space this model needs and what this Mac has, in bytes. */
  needBytes?: number
  freeBytes?: number
  pull?: PullJob | null
}

export type PullStart = { ok: true; pull: PullJob } | PullRefusal

/** A finished job stays visible this long, or until the next one starts. */
export const FINISHED_PULL_VISIBLE_MS = 60 * 60_000

interface ActiveJob {
  job: PullJob
  controller: AbortController
  totals: Map<string, number>
  completed: Map<string, number>
  done: Promise<void>
  /** Cancelled with the request, so a stopped job never waits on a body its fetch did not tear down. */
  reader?: ReadableStreamDefaultReader<Uint8Array>
}

let current: ActiveJob | null = null
let nowMs: () => number = () => Date.now()

export function _setOllamaPullNowForTests(fn: (() => number) | null): void {
  nowMs = fn ?? (() => Date.now())
}

function pullLogPath(): string {
  return resolve(process.env.COS_OLLAMA_PULL_LOG_FILE?.trim() || dataPath('ollama-pulls.jsonl'))
}

function safe(value: unknown, max = 160): string {
  return String(value ?? '').replace(/[^\w.:@+/ -]/g, '_').slice(0, max)
}

/** One server.log line and one JSON line. Ids, tags, byte counts and Ollama's error text only. */
function logPull(event: string, fields: Record<string, string | number | undefined>): void {
  const parts = Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${typeof v === 'number' ? v : safe(v)}`)
  const line = `[ollama-pull] ${event} ${parts.join(' ')}`
  if (event === 'failed' || event === 'refused') console.warn(line)
  else console.log(line)
  try {
    const path = pullLogPath()
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    appendFileSync(path, `${JSON.stringify({ at: new Date(nowMs()).toISOString(), event, ...fields })}\n`, { mode: 0o600 })
  } catch { /* the server.log line is the fallback record */ }
}

function copy(job: PullJob): PullJob {
  return { ...job }
}

/** The running job, or the last one for an hour after it finished. */
export function getOllamaPullJob(): PullJob | null {
  if (!current) return null
  const job = current.job
  if (job.state !== 'running') {
    const finished = Date.parse(job.finishedAt ?? '')
    if (Number.isFinite(finished) && nowMs() - finished >= FINISHED_PULL_VISIBLE_MS) return null
  }
  return copy(job)
}

function recompute(active: ActiveJob): void {
  let total = 0
  let done = 0
  for (const value of active.totals.values()) total += value
  for (const [digest, value] of active.completed) {
    const cap = active.totals.get(digest)
    done += cap === undefined ? value : Math.min(value, cap)
  }
  active.job.totalBytes = total
  active.job.completedBytes = total > 0 ? Math.min(done, total) : done
  active.job.percent = total > 0 ? Math.max(0, Math.min(100, Math.floor((active.job.completedBytes * 100) / total))) : 0
}

function finish(active: ActiveJob, state: Exclude<PullState, 'running'>, error?: string): void {
  if (active.job.state !== 'running') return
  const job = active.job
  job.state = state
  job.finishedAt = new Date(nowMs()).toISOString()
  if (state === 'succeeded') {
    job.completedBytes = job.totalBytes
    job.percent = 100
  }
  if (error) job.error = error.replace(/\s+/g, ' ').trim().slice(0, 300)
  logPull(state, {
    id: job.id, tag: job.tag, completedBytes: job.completedBytes, totalBytes: job.totalBytes,
    durationMs: Math.max(0, Date.parse(job.finishedAt) - Date.parse(job.startedAt)), error: job.error,
  })
}

type LineOutcome = 'progress' | 'success' | 'error'

/** One NDJSON line from Ollama. A line that is not JSON is skipped, never fatal. */
function applyLine(active: ActiveJob, line: string): LineOutcome {
  const text = line.trim()
  if (!text) return 'progress'
  let row: unknown
  try {
    row = JSON.parse(text)
  } catch {
    return 'progress'
  }
  if (!row || typeof row !== 'object') return 'progress'
  const record = row as Record<string, unknown>
  if (record.error !== undefined && record.error !== null && record.error !== '') {
    finish(active, 'failed', typeof record.error === 'string' ? record.error : 'Ollama reported an error')
    return 'error'
  }
  if (typeof record.status === 'string' && record.status.trim()) active.job.status = record.status.trim().slice(0, 200)
  const digest = typeof record.digest === 'string' && record.digest ? record.digest : ''
  if (digest) {
    if (typeof record.total === 'number' && Number.isFinite(record.total) && record.total >= 0) active.totals.set(digest, record.total)
    if (typeof record.completed === 'number' && Number.isFinite(record.completed) && record.completed >= 0) active.completed.set(digest, record.completed)
    recompute(active)
  }
  return record.status === 'success' ? 'success' : 'progress'
}

async function runPull(active: ActiveJob, origin: string): Promise<void> {
  const { job, controller } = active
  try {
    const response = await ollamaFetch(`${origin}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: job.tag, stream: true }),
      signal: controller.signal,
    })
    if (job.state !== 'running') return
    if (!response.ok) {
      let message = `Ollama answered HTTP ${response.status}`
      try {
        const body = JSON.parse(await response.text()) as { error?: unknown }
        if (typeof body?.error === 'string' && body.error.trim()) message = body.error
      } catch { /* keep the status line */ }
      finish(active, 'failed', message)
      return
    }
    if (!response.body) {
      finish(active, 'failed', 'Ollama sent no progress.')
      return
    }
    const reader = response.body.getReader()
    active.reader = reader
    const decoder = new TextDecoder()
    let buffer = ''
    let succeeded = false
    for (;;) {
      const { done, value } = await reader.read()
      if (job.state !== 'running') return
      // stream:true keeps a multi-byte character split across chunks intact; lines split across chunks wait in buffer.
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        const outcome = applyLine(active, buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        if (outcome === 'error') {
          stopTransfer(active)
          return
        }
        if (outcome === 'success') succeeded = true
        newline = buffer.indexOf('\n')
      }
      if (done) break
    }
    if (buffer.trim()) {
      const outcome = applyLine(active, buffer)
      if (outcome === 'error') return
      if (outcome === 'success') succeeded = true
    }
    if (job.state !== 'running') return
    if (!succeeded) {
      finish(active, 'failed', 'Ollama stopped before the download finished. Try again to resume it.')
      return
    }
    // Before the job reads as done, so the next library read already shows the new model in use.
    await getOllamaCatalog(true).catch(() => undefined)
    finish(active, 'succeeded')
  } catch (error: any) {
    if (job.state !== 'running') return
    finish(active, 'failed', error?.name === 'AbortError' ? 'The download was stopped.' : `Ollama could not be reached: ${String(error?.message ?? error).slice(0, 120)}`)
  }
}

function stopTransfer(active: ActiveJob): void {
  active.controller.abort()
  active.reader?.cancel().catch(() => undefined)
}

function gb(bytes: number): string {
  return (bytes / 1e9).toFixed(1)
}

function refuse(refusal: Omit<PullRefusal, 'ok'>, tag: string): PullRefusal {
  logPull('refused', { code: refusal.code, status: refusal.status, tag, need: refusal.need, have: refusal.have ?? undefined })
  return { ok: false, ...refusal }
}

const BLOCK_REFUSAL: Record<BlockedReason, { status: number; code: PullRefusalCode }> = {
  memory: { status: 422, code: 'ollama.memory_too_small' },
  disk: { status: 507, code: 'ollama.disk_full' },
  ollama_offline: { status: 503, code: 'ollama.offline' },
  ollama_version: { status: 426, code: 'ollama.version_too_old' },
}

/**
 * Start a download. Refusals are checked in one fixed order, each with its own code: not allowed (400), busy (409),
 * memory (422), disk (507), Ollama offline (503), Ollama too old (426). Every fact is read before the first check,
 * and the checks and the job's creation then run without an await, so two requests at once can never both start.
 */
export async function startOllamaPull(rawTag: unknown): Promise<PullStart> {
  const tag = typeof rawTag === 'string' ? rawTag.trim() : ''
  if (!isOllamaLibraryTag(tag)) {
    return refuse({
      status: 400, code: 'ollama.tag_not_allowed',
      message: 'COS downloads only a recommended model, or updates one already on this Mac.',
    }, safe(tag, 80) || '-')
  }
  const list = await loadLocalModels()
  const [ollama, host] = await Promise.all([probeOllamaFacts(), readHostFacts()])
  const listed = findListedModel(tag, list.manifest)
  const key = normalizeOllamaTag(tag)
  const installedModel = ollama.installed.find(model => normalizeOllamaTag(model.name) === key) ?? null
  // ── no await below this line until the job exists ──
  if (!listed && !installedModel) {
    return refuse({
      status: 400, code: 'ollama.tag_not_allowed',
      message: 'COS downloads only a recommended model, or updates one already on this Mac.',
    }, tag)
  }
  if (current && current.job.state === 'running') {
    return refuse({
      status: 409, code: 'ollama.pull_busy',
      message: `${current.job.tag} is downloading. Wait for it to finish, or cancel it first.`,
      pull: copy(current.job),
    }, tag)
  }
  const blocked = blockedReasonFor(listed, { installed: !!installedModel, host, ollama })
  if (blocked) {
    const { status, code } = BLOCK_REFUSAL[blocked]
    if (blocked === 'memory' && listed) {
      return refuse({ status, code, message: `${listed.name} needs ${listed.minMemoryGB} GB of memory, and this Mac has ${host.memoryGB} GB.` }, tag)
    }
    if (blocked === 'disk' && listed) {
      return refuse({
        status, code, needBytes: diskBytesNeeded(listed), freeBytes: host.freeDiskBytes ?? 0,
        message: `${listed.name} needs about ${gb(diskBytesNeeded(listed))} GB free, and this Mac has ${gb(host.freeDiskBytes ?? 0)} GB free.`,
      }, tag)
    }
    if (blocked === 'ollama_version' && listed) {
      return refuse({
        status, code, need: listed.minOllama, have: ollama.version,
        message: `${listed.name} needs Ollama ${listed.minOllama} or later, and this Mac has ${ollama.version ?? 'an older version'}. Update the Ollama app, then try again.`,
      }, tag)
    }
    return refuse({ status, code, message: 'Ollama is not running on this Mac. Open the Ollama app, then try again.' }, tag)
  }
  const job: PullJob = {
    id: `pull_${randomBytes(6).toString('hex')}`,
    tag: listed?.tag ?? installedModel!.name,
    state: 'running',
    status: 'starting',
    completedBytes: 0,
    totalBytes: 0,
    percent: 0,
    startedAt: new Date(nowMs()).toISOString(),
  }
  const active: ActiveJob = { job, controller: new AbortController(), totals: new Map(), completed: new Map(), done: Promise.resolve() }
  current = active
  logPull('started', { id: job.id, tag: job.tag, update: installedModel ? 1 : 0 })
  active.done = runPull(active, ollama.origin)
  return { ok: true, pull: copy(job) }
}

/** Stop the running download. Ollama keeps what it already fetched, so starting it again resumes. */
export function cancelOllamaPull(): { ok: true; pull: PullJob | null } {
  if (current && current.job.state === 'running') {
    finish(current, 'canceled')
    stopTransfer(current)
  }
  return { ok: true, pull: getOllamaPullJob() }
}

export async function _waitForOllamaPullForTests(): Promise<void> {
  await current?.done
}

export function _resetOllamaPullForTests(): void {
  if (current) stopTransfer(current)
  current = null
  nowMs = () => Date.now()
}
