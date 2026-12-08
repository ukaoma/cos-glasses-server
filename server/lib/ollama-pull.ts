// One background Ollama download at a time (server 7.0.132, spec 2026-12-08 "Local model updates in COS").
//
// A model is 17 to 37 GB, so a download only ever starts from POST /api/ollama/pull, never on its own. Only a model on
// the recommended list can be pulled: an installed model that is not listed may be the person's own (`ollama create`),
// and pulling its name from the library would replace it. The job runs in this process: it survives the client going
// away (Settings closed, phone asleep) but not a server restart; after a restart the job reads 'interrupted' once.
// Ollama keeps the layers it already has, so pulling again resumes.
//
// Progress comes from Ollama's POST /api/pull {model, stream:true} NDJSON, read over node:http (no 300 s body timeout,
// see ollama-stream-fetch.ts). totalBytes is the sum of `total` over the distinct digests seen and completedBytes the
// sum of the latest `completed` per digest. An `error` line fails the job with Ollama's text; no line for 15 minutes
// fails it too. Start, finish, failure, cancel, interruption and every refusal go to the server log ([ollama-pull] lines
// in server.log) and to one JSON line each in ollama-pulls.jsonl in the data dir, trimmed to its last 500 lines.

import { randomBytes } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { atomicWriteFileSync } from './atomic-fs.js'
import { dataPath } from './data-dir.js'
import { getOllamaCatalog, ollamaStreamFetch } from './ollama-catalog.js'
import {
  blockedReasonFor,
  diskBytesNeeded,
  findListedModel,
  isInstalledTag,
  isOllamaLibraryTag,
  loadLocalModels,
  probeOllamaFacts,
  readHostFacts,
  type BlockedReason,
} from './local-models.js'

export type PullState = 'running' | 'succeeded' | 'failed' | 'canceled' | 'interrupted'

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
/** No NDJSON line from Ollama for this long ends the download. */
export const PULL_IDLE_MS = 15 * 60_000
export const PULL_IDLE_MESSAGE = 'Ollama stopped sending progress for 15 minutes. Try again to resume it.'
export const PULL_CLOSED_MESSAGE = 'The connection to Ollama closed before the download finished. Try again to resume it.'
export const PULL_INTERRUPTED_MESSAGE = 'The download stopped when COS restarted. Download again to resume.'
const PULL_EARLY_END_MESSAGE = 'Ollama stopped before the download finished. Try again to resume it.'
const NOT_ALLOWED_MESSAGE = 'COS downloads and updates only the recommended models.'
const OFFLINE_MESSAGE = 'Ollama is not running on this Mac. Open the Ollama app, then try again.'
/** The log is trimmed to its last LOG_KEEP_LINES lines once it passes LOG_MAX_BYTES. */
const LOG_MAX_BYTES = 256 * 1024
const LOG_KEEP_LINES = 500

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
let recovered = false
let nowMs: () => number = () => Date.now()
let idleMs = PULL_IDLE_MS
let logLimits = { maxBytes: LOG_MAX_BYTES, keepLines: LOG_KEEP_LINES }

export function _setOllamaPullNowForTests(fn: (() => number) | null): void {
  nowMs = fn ?? (() => Date.now())
}

export function _setOllamaPullIdleMsForTests(ms: number | null): void {
  idleMs = ms ?? PULL_IDLE_MS
}

export function _setOllamaPullLogLimitsForTests(limits: { maxBytes: number; keepLines: number } | null): void {
  logLimits = limits ?? { maxBytes: LOG_MAX_BYTES, keepLines: LOG_KEEP_LINES }
}

function pullLogPath(): string {
  return resolve(process.env.COS_OLLAMA_PULL_LOG_FILE?.trim() || dataPath('ollama-pulls.jsonl'))
}

function safe(value: unknown, max = 160): string {
  return String(value ?? '').replace(/[^\w.:@+/ -]/g, '_').slice(0, max)
}

/** Keep the log small: past maxBytes, rewrite it atomically with only its last keepLines lines. */
function trimLog(path: string): void {
  try {
    if (statSync(path).size <= logLimits.maxBytes) return
    const lines = readFileSync(path, 'utf-8').split('\n').filter(Boolean)
    atomicWriteFileSync(path, lines.slice(-logLimits.keepLines).join('\n') + '\n', { mode: 0o600 })
  } catch { /* a log that cannot be trimmed keeps growing; the next append tries again */ }
}

/** One server.log line and one JSON line. Ids, tags, byte counts and Ollama's error text only. */
function logPull(event: string, fields: Record<string, string | number | undefined>): void {
  const parts = Object.entries(fields).filter(([, v]) => v !== undefined).map(([k, v]) => `${k}=${typeof v === 'number' ? v : safe(v)}`)
  const line = `[ollama-pull] ${event} ${parts.join(' ')}`
  if (event === 'failed' || event === 'refused' || event === 'interrupted') console.warn(line)
  else console.log(line)
  try {
    const path = pullLogPath()
    mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
    appendFileSync(path, `${JSON.stringify({ at: new Date(nowMs()).toISOString(), event, ...fields })}\n`, { mode: 0o600 })
    trimLog(path)
  } catch { /* the server.log line is the fallback record */ }
}

const TERMINAL_EVENTS = new Set(['succeeded', 'failed', 'canceled', 'interrupted'])

/**
 * Once per process, before anything else reads or starts a job: a download that the log shows started and never
 * ended was cut off by a restart. It is shown once, as 'interrupted', and an 'interrupted' row is written at once, so
 * a later restart never shows it again.
 */
function recoverInterruptedJob(): void {
  if (recovered) return
  recovered = true
  const path = pullLogPath()
  if (!existsSync(path)) return
  let last: { id: string; tag: string; at: string } | null = null
  const ended = new Set<string>()
  try {
    for (const line of readFileSync(path, 'utf-8').split('\n')) {
      if (!line.trim()) continue
      let row: Record<string, unknown>
      try { row = JSON.parse(line) as Record<string, unknown> } catch { continue }
      const id = typeof row.id === 'string' ? row.id : ''
      if (!id) continue
      if (row.event === 'started') last = { id, tag: typeof row.tag === 'string' ? row.tag : '', at: typeof row.at === 'string' ? row.at : '' }
      else if (typeof row.event === 'string' && TERMINAL_EVENTS.has(row.event)) ended.add(id)
    }
  } catch {
    return
  }
  if (!last || ended.has(last.id) || !isOllamaLibraryTag(last.tag)) return
  const finishedAt = new Date(nowMs()).toISOString()
  const job: PullJob = {
    id: last.id, tag: last.tag, state: 'interrupted', status: 'interrupted', completedBytes: 0, totalBytes: 0, percent: 0,
    startedAt: Number.isFinite(Date.parse(last.at)) ? last.at : finishedAt, finishedAt, error: PULL_INTERRUPTED_MESSAGE,
  }
  current = { job, controller: new AbortController(), totals: new Map(), completed: new Map(), done: Promise.resolve() }
  logPull('interrupted', { id: job.id, tag: job.tag })
}

function copy(job: PullJob): PullJob {
  return { ...job }
}

/** The running job, or the last one for an hour after it finished (an interrupted one included). */
export function getOllamaPullJob(): PullJob | null {
  recoverInterruptedJob()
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

function stopTransfer(active: ActiveJob): void {
  active.controller.abort()
  active.reader?.cancel().catch(() => undefined)
}

/** What a transport failure means in plain words. undici says "terminated" or "other side closed"; node:http says
 *  "socket hang up" or ECONNRESET. None of those reach the person as such. */
export function plainPullError(error: any): string {
  const text = [error?.message, error?.code, error?.cause?.message, error?.cause?.code].filter(Boolean).join(' ')
  if (/terminated|other side closed|socket hang up|ECONNRESET|EPIPE|UND_ERR_SOCKET|premature close|aborted/i.test(text)) return PULL_CLOSED_MESSAGE
  if (/ECONNREFUSED/i.test(text)) return 'Ollama stopped running during the download. Open the Ollama app, then download again to resume.'
  return 'COS lost touch with Ollama during the download. Try again to resume it.'
}

/** Ollama said success: the job is done NOW, so a DELETE that lands during the catalog refresh cannot cancel it. */
async function succeed(active: ActiveJob): Promise<void> {
  finish(active, 'succeeded')
  active.reader?.cancel().catch(() => undefined)
  // Then COS looks at Ollama again, so the new model is used without a restart. Until this returns (2 s at most),
  // a library read can still show the model in use before the download.
  await getOllamaCatalog(true).catch(() => undefined)
}

async function runPull(active: ActiveJob, origin: string): Promise<void> {
  const { job, controller } = active
  let idle: ReturnType<typeof setTimeout> | null = null
  // Armed before the request and again on every line, so a request that never answers ends too.
  const arm = () => {
    if (idle) clearTimeout(idle)
    idle = setTimeout(() => {
      if (job.state !== 'running') return
      finish(active, 'failed', PULL_IDLE_MESSAGE)
      stopTransfer(active)
    }, idleMs)
    idle.unref?.()
  }
  arm()
  try {
    const response = await ollamaStreamFetch(`${origin}/api/pull`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: job.tag, stream: true }),
      signal: controller.signal,
      redirect: 'error',
    })
    if (job.state !== 'running') {
      response.body?.cancel().catch(() => undefined)
      return
    }
    if (!response.ok) {
      let message = response.status >= 300 && response.status < 400 ? 'Ollama answered with a redirect, which COS does not follow.' : `Ollama answered HTTP ${response.status}`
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
    for (;;) {
      const { done, value } = await reader.read()
      if (job.state !== 'running') return
      // stream:true keeps a multi-byte character split across chunks intact; lines split across chunks wait in buffer.
      buffer += done ? decoder.decode() : decoder.decode(value, { stream: true })
      let newline = buffer.indexOf('\n')
      while (newline >= 0) {
        arm()
        const outcome = applyLine(active, buffer.slice(0, newline))
        buffer = buffer.slice(newline + 1)
        if (outcome === 'error') {
          stopTransfer(active)
          return
        }
        if (outcome === 'success') {
          await succeed(active)
          return
        }
        newline = buffer.indexOf('\n')
      }
      if (done) break
    }
    if (buffer.trim()) {
      arm()
      const outcome = applyLine(active, buffer)
      if (outcome === 'error') return
      if (outcome === 'success') {
        await succeed(active)
        return
      }
    }
    if (job.state !== 'running') return
    finish(active, 'failed', PULL_EARLY_END_MESSAGE)
  } catch (error: any) {
    if (job.state !== 'running') return
    finish(active, 'failed', plainPullError(error))
  } finally {
    if (idle) clearTimeout(idle)
  }
}

function gb(bytes: number): string {
  return (bytes / 1e9).toFixed(1)
}

function refuse(refusal: Omit<PullRefusal, 'ok'>, tag: string): PullRefusal {
  logPull('refused', { code: refusal.code, status: refusal.status, tag, need: refusal.need, have: refusal.have ?? undefined })
  return { ok: false, ...refusal }
}

const BLOCK_REFUSAL: Record<Exclude<BlockedReason, 'ollama_offline'>, { status: number; code: PullRefusalCode }> = {
  memory: { status: 422, code: 'ollama.memory_too_small' },
  disk: { status: 507, code: 'ollama.disk_full' },
  ollama_version: { status: 426, code: 'ollama.version_too_old' },
}

/**
 * Start a download. Refusals are checked in one fixed order, each with its own code: a tag that is not an Ollama
 * library name (400, before Ollama is asked anything), Ollama offline (503), not on the list (400), busy (409),
 * memory (422), disk (507), Ollama too old (426). Every fact is read before the first check that needs one, and the
 * checks and the job's creation then run without an await, so two requests at once can never both start.
 */
export async function startOllamaPull(rawTag: unknown): Promise<PullStart> {
  recoverInterruptedJob()
  const tag = typeof rawTag === 'string' ? rawTag.trim() : ''
  if (!isOllamaLibraryTag(tag)) {
    return refuse({ status: 400, code: 'ollama.tag_not_allowed', message: NOT_ALLOWED_MESSAGE }, safe(tag, 80) || '-')
  }
  const list = await loadLocalModels()
  const [ollama, host] = await Promise.all([probeOllamaFacts(), readHostFacts()])
  // ── no await below this line until the job exists ──
  if (!ollama.ready) return refuse({ status: 503, code: 'ollama.offline', message: OFFLINE_MESSAGE }, tag)
  const listed = findListedModel(tag, list.manifest)
  if (!listed) return refuse({ status: 400, code: 'ollama.tag_not_allowed', message: NOT_ALLOWED_MESSAGE }, tag)
  if (current && current.job.state === 'running') {
    return refuse({
      status: 409, code: 'ollama.pull_busy',
      message: `${current.job.tag} is downloading. Wait for it to finish, or cancel it first.`,
      pull: copy(current.job),
    }, tag)
  }
  const installed = isInstalledTag(listed.tag, ollama.installed)
  const blocked = blockedReasonFor(listed, { installed, host, ollama })
  if (blocked === 'memory') {
    return refuse({ ...BLOCK_REFUSAL.memory, message: `${listed.name} needs ${listed.minMemoryGB} GB of memory, and this Mac has ${host.memoryGB} GB.` }, tag)
  }
  if (blocked === 'disk') {
    return refuse({
      ...BLOCK_REFUSAL.disk, needBytes: diskBytesNeeded(listed), freeBytes: host.freeDiskBytes ?? 0,
      message: `${listed.name} needs about ${gb(diskBytesNeeded(listed))} GB free, and this Mac has ${gb(host.freeDiskBytes ?? 0)} GB free.`,
    }, tag)
  }
  if (blocked === 'ollama_version') {
    return refuse({
      ...BLOCK_REFUSAL.ollama_version, need: listed.minOllama, have: ollama.version,
      message: `${listed.name} needs Ollama ${listed.minOllama} or later, and this Mac has ${ollama.version ?? 'an older version'}. Update the Ollama app, then try again.`,
    }, tag)
  }
  if (blocked === 'ollama_offline') return refuse({ status: 503, code: 'ollama.offline', message: OFFLINE_MESSAGE }, tag)
  const job: PullJob = {
    id: `pull_${randomBytes(6).toString('hex')}`,
    tag: listed.tag,
    state: 'running',
    status: 'starting',
    completedBytes: 0,
    totalBytes: 0,
    percent: 0,
    startedAt: new Date(nowMs()).toISOString(),
  }
  const active: ActiveJob = { job, controller: new AbortController(), totals: new Map(), completed: new Map(), done: Promise.resolve() }
  current = active
  logPull('started', { id: job.id, tag: job.tag, update: installed ? 1 : 0 })
  active.done = runPull(active, ollama.origin)
  return { ok: true, pull: copy(job) }
}

/** Stop the running download. Ollama keeps what it already fetched, so starting it again resumes. */
export function cancelOllamaPull(): { ok: true; pull: PullJob | null } {
  recoverInterruptedJob()
  if (current && current.job.state === 'running') {
    finish(current, 'canceled')
    stopTransfer(current)
  }
  return { ok: true, pull: getOllamaPullJob() }
}

export async function _waitForOllamaPullForTests(): Promise<void> {
  await current?.done
}

/** Also forgets the restart check, so a test can play a restart by resetting. */
export function _resetOllamaPullForTests(): void {
  if (current) stopTransfer(current)
  current = null
  recovered = false
  nowMs = () => Date.now()
  idleMs = PULL_IDLE_MS
  logLimits = { maxBytes: LOG_MAX_BYTES, keepLines: LOG_KEEP_LINES }
}
