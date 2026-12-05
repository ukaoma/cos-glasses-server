/**
 * GET /api/meetings off the event loop (2026-12-05).
 *
 * WHY. listCosOperationsMeetings reads every scribe in the operations tree with readFileSync and
 * runs its regexes over the whole text, plus about ten sidecar syscalls per file, and only then
 * keeps `limit` rows. On Miles's Mac (3,162 scribes, 111 MB) one call blocked the event loop
 * 2.8 s cold and 0.6 s warm, measured on an APFS clone of the tree, and left 238 MB of heap.
 * Callers: the web shell every 5 min and on every visibility change, Speakers every 45 s, a saved
 * meeting's live view every 5 s, the companion and COS Control. A blocked loop is what the phone
 * reads as "Server updates: Reconnecting".
 *
 * HOW. The same function runs in one worker thread, so its rows are exactly the rows it returns
 * on the main thread. The worker shares this process's environment (SHARE_ENV), so the
 * operations folder and data home it reads are the ones the server reads. Its own month caches
 * are keyed by folder stamps and re-read on the same clock as the main thread's. Identical
 * concurrent queries share one walk; each caller gets its own copy of the rows. The worker is
 * shut down after IDLE_MS without work.
 *
 * FALLBACK. If the worker cannot start, crashes, or takes longer than TIMEOUT_MS, the call runs
 * synchronously as before and the worker stays off for FALLBACK_MS. COS_MEETING_LIST_WORKER=0
 * turns the worker off entirely.
 */
import { Worker, isMainThread, parentPort, workerData, SHARE_ENV } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { listCosOperationsMeetings, type CosOperationsMeetingMeta } from './cos-operations-meetings.js'

export type MeetingListOptions = NonNullable<Parameters<typeof listCosOperationsMeetings>[0]>

const WORKER_KIND = 'cos-meeting-list'
const IDLE_MS = 120_000
const TIMEOUT_MS = 60_000
const FALLBACK_MS = 5 * 60_000

interface Request { id: number; options: MeetingListOptions }
type Reply = { id: number; rows: CosOperationsMeetingMeta[] } | { id: number; error: string }

if (!isMainThread && parentPort && (workerData as { kind?: string } | null)?.kind === WORKER_KIND) {
  const port = parentPort
  port.on('message', (request: Request) => {
    let reply: Reply
    try { reply = { id: request.id, rows: listCosOperationsMeetings(request.options) } }
    catch (error) { reply = { id: request.id, error: error instanceof Error ? error.message : String(error) } }
    port.postMessage(reply)
  })
}

function tsxRegistrationUrl(moduleUrl: URL): string | null {
  if (!moduleUrl.pathname.endsWith('.ts')) return null
  try {
    if (typeof import.meta.resolve === 'function') return import.meta.resolve('tsx/esm/api')
  } catch { /* fall through */ }
  try {
    return pathToFileURL(createRequire(import.meta.url).resolve('tsx/esm/api')).href
  } catch {
    return null
  }
}

interface Pending { resolve: (rows: CosOperationsMeetingMeta[]) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

let worker: Worker | null = null
let nextId = 1
const pending = new Map<number, Pending>()
const inflight = new Map<string, Promise<CosOperationsMeetingMeta[]>>()
let idleTimer: ReturnType<typeof setTimeout> | null = null
let offUntil = 0
let warned = false
let workerCalls = 0
let fallbackCalls = 0

function failAll(error: Error): void {
  for (const [id, p] of pending) { clearTimeout(p.timer); pending.delete(id); p.reject(error) }
}

function stopWorker(): void {
  const w = worker
  worker = null
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
  if (w) void w.terminate().catch(() => {})
}

function spawnWorker(): Worker {
  const moduleUrl = new URL(import.meta.url)
  const tsxUrl = tsxRegistrationUrl(moduleUrl)
  const bootstrap = `
    const moduleUrl = ${JSON.stringify(moduleUrl.href)}
    const tsxUrl = ${JSON.stringify(tsxUrl)}
    ;(async () => {
      if (tsxUrl) { const tsx = await import(tsxUrl); tsx.register() }
      await import(moduleUrl)
    })().catch(error => { throw error })
  `
  const w = new Worker(bootstrap, {
    eval: true,
    env: SHARE_ENV,
    workerData: { kind: WORKER_KIND },
    resourceLimits: { maxOldGenerationSizeMb: 1024 },
  })
  w.unref()
  w.on('message', (reply: Reply) => {
    const p = pending.get(reply.id)
    if (!p) return
    pending.delete(reply.id)
    clearTimeout(p.timer)
    if ('error' in reply) p.reject(new Error(reply.error)); else p.resolve(reply.rows)
    if (pending.size === 0) armIdle()
  })
  w.on('error', error => { if (worker === w) worker = null; failAll(error instanceof Error ? error : new Error(String(error))) })
  w.on('exit', code => { if (worker === w) worker = null; failAll(new Error(`meeting list worker exited (${code})`)) })
  return w
}

function armIdle(): void {
  if (idleTimer) clearTimeout(idleTimer)
  idleTimer = setTimeout(() => { if (pending.size === 0) stopWorker() }, IDLE_MS)
  idleTimer.unref?.()
}

function callWorker(options: MeetingListOptions): Promise<CosOperationsMeetingMeta[]> {
  if (idleTimer) { clearTimeout(idleTimer); idleTimer = null }
  worker ??= spawnWorker()
  const w = worker
  const id = nextId++
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.delete(id)
      if (worker === w) stopWorker()
      reject(new Error(`meeting list worker took over ${TIMEOUT_MS} ms`))
    }, TIMEOUT_MS)
    timer.unref?.()
    pending.set(id, { resolve, reject, timer })
    w.postMessage({ id, options } satisfies Request)
  })
}

/** listCosOperationsMeetings, run on the worker thread. Same rows; never blocks the event loop on the walk. */
export function listCosOperationsMeetingsOffThread(options: MeetingListOptions = {}): Promise<CosOperationsMeetingMeta[]> {
  if (process.env.COS_MEETING_LIST_WORKER === '0' || Date.now() < offUntil) {
    fallbackCalls++
    return Promise.resolve(listCosOperationsMeetings(options))
  }
  const key = JSON.stringify(options)
  let shared = inflight.get(key)
  if (!shared) {
    shared = callWorker(options)
      .then(rows => { workerCalls++; return rows })
      .catch(error => {
        offUntil = Date.now() + FALLBACK_MS
        if (!warned) {
          warned = true
          console.warn(`[meetings] list worker unavailable, listing on the main thread for ${FALLBACK_MS / 60_000} min: ${error instanceof Error ? error.message : error}`)
        }
        fallbackCalls++
        return listCosOperationsMeetings(options)
      })
      .finally(() => inflight.delete(key))
    inflight.set(key, shared)
  }
  // Each caller may decorate its rows; never let two requests share the objects.
  return shared.then(rows => structuredClone(rows))
}

/** Diagnostics and tests. */
export function meetingListWorkerStats(): { running: boolean; workerCalls: number; fallbackCalls: number; offUntil: number } {
  return { running: worker !== null, workerCalls, fallbackCalls, offUntil }
}

/** Tests: stop the worker and clear the fallback window. */
export function resetMeetingListWorkerForTests(): void {
  failAll(new Error('reset'))
  stopWorker()
  inflight.clear()
  offUntil = 0
  warned = false
  workerCalls = 0
  fallbackCalls = 0
}
