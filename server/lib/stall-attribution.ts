/**
 * Event-loop stall attribution (2026-12-05). Says WHAT blocked the loop, next to the S1 stall line.
 *
 * Why: 7.0.122 logged 451 "[event-loop] stalled" lines in 11 h (2 to 27 s each; 304 on the boot
 * before). During each one the phone's 3 s liveness check fails and the companion shows
 * "Server updates: Reconnecting". A native `sample` showed the main thread in synchronous fs
 * calls (ReadDir, ReadFileUtf8, LStat, Stat) plus Utf8Decoder and JsonParser, but no JS frames,
 * so no line of code could be named. With this installed the stall line gains a second line:
 *
 *   [event-loop] stall cause: 6830 ms blocked, 6512 ms in 1,204 sync calls; by: GET /api/x 6120 ms,
 *   background 392 ms; ops: readFileSync 5800 ms x12, readdirSync 410 ms x880; slowest:
 *   readFileSync ~/.claude/projects/x/*.jsonl 2400 ms [GET /api/x] at readTail (server/lib/a.ts:12) < ...;
 *   mid-stall: [GET /api/x] lstatSync at walk (server/lib/b.ts:40) < ...
 *
 * How (cheap enough for production, always on):
 * - Each HTTP request runs inside an AsyncLocalStorage store named "METHOD /route" (ids folded).
 *   Work outside any request is "background"; its stack still names it.
 * - The synchronous node:fs entry points and JSON.parse/JSON.stringify are wrapped. A wrapper
 *   calls the original and adds two performance.now() reads; return values and errors pass
 *   through unchanged. Only the outermost wrapped call counts (Node's fs calls itself).
 * - A stack (6 frames) is captured at most a few times per window: for a single call over
 *   100 ms (after it returns, still in its caller), and once per stall at the first wrapped call
 *   made more than 1 s after the last monitor tick, which can only happen while the loop is
 *   blocked. Ordinary calls never build a stack.
 * - The stall monitor calls `take()` on every 500 ms tick. That reads and resets the window, so
 *   a stall's attribution covers exactly the blocked interval.
 * Async fs (fs/promises, callbacks) is not wrapped: it runs off the main thread and cannot stall it.
 */
import fs from 'node:fs'
import { AsyncLocalStorage } from 'node:async_hooks'
import { syncBuiltinESMExports } from 'node:module'
import { foldPath } from './disk-io-meter.js'

const SLOW_CALL_MS = 100
const MID_STALL_MS = 1_000
const STACK_FRAMES = 6
const MAX_STACKS_PER_WINDOW = 4

const activityStore = new AsyncLocalStorage<string>()

/** Run `fn` (and every async continuation it starts) attributed to `name`. */
export function runAsActivity<T>(name: string, fn: () => T): T {
  return activityStore.run(name, fn)
}

export function currentActivity(): string {
  return activityStore.getStore() ?? 'background'
}

/** "GET /api/sessions/abc123def456/turns?x=1" to "GET /api/sessions/x/turns". */
export function activityNameForRequest(method: string, url: string): string {
  const path = (url.split('?')[0] ?? '').slice(0, 160)
  const segs = path
    .split('/')
    .map(seg => (seg.length > 40 || /^[0-9a-f-]{16,}$/i.test(seg) || /^\d+$/.test(seg) ? '*' : seg))
    .join('/')
  return `${method} ${foldPath(segs)}`
}

interface Tally { n: number; ms: number }
interface CallNote { op: string; ms: number; target: string; activity: string; stack: string }
interface Window {
  startedAt: number
  syncMs: number
  syncN: number
  ops: Map<string, Tally>
  activities: Map<string, number>
  slowest: CallNote | null
  mid: { op: string; activity: string; stack: string } | null
  stacks: number
}

export interface StallCause {
  syncMs: number
  syncCalls: number
  activities: Array<{ name: string; ms: number }>
  ops: Array<{ op: string; ms: number; n: number }>
  slowest: CallNote | null
  mid: { op: string; activity: string; stack: string } | null
}

let now: () => number = () => performance.now()
let win: Window = freshWindow(now())
let depth = 0
let restore: (() => void) | null = null

function freshWindow(at: number): Window {
  return { startedAt: at, syncMs: 0, syncN: 0, ops: new Map(), activities: new Map(), slowest: null, mid: null, stacks: 0 }
}

const SELF_FILE = /stall-attribution\.[cm]?[jt]s/

/** A short "fn (server/lib/x.ts:12) < caller (...)" of the frames above the wrapper. */
export function shortStack(): string {
  const prior = Error.stackTraceLimit
  Error.stackTraceLimit = STACK_FRAMES + 8
  // Source-map support may read files while it formats the stack: keep those reads uncounted.
  depth++
  let raw = ''
  try { raw = new Error().stack ?? '' } finally { depth--; Error.stackTraceLimit = prior }
  const frames: string[] = []
  for (const line of raw.split('\n').slice(1)) {
    const text = line.trim().replace(/^at /, '')
    if (SELF_FILE.test(text) || text.includes('node:internal') || text.startsWith('JSON.')) continue
    frames.push(text
      .replace(/file:\/\/\S*?\/(server|shared|bin)\//, '$1/')
      .replace(/\(\S*?\/(server|shared|bin)\//, '($1/')
      .replace(/:(\d+):\d+\)?$/, ':$1)')
      .replace(/\(\(/, '('))
    if (frames.length >= STACK_FRAMES) break
  }
  return frames.join(' < ')
}

function describeTarget(target: unknown): string {
  if (typeof target === 'string') return foldPath(target).slice(0, 120)
  if (target instanceof URL) return foldPath(target.pathname).slice(0, 120)
  if (typeof target === 'number') return `fd ${target}`
  if (Buffer.isBuffer(target)) return foldPath(target.toString()).slice(0, 120)
  return ''
}

/** Wrap one synchronous function. `targetOf` names what it touched, only when it was slow. */
function timed<F extends (...args: never[]) => unknown>(op: string, original: F, targetOf: (args: unknown[]) => string): F {
  const wrapped = function (this: unknown, ...args: unknown[]) {
    if (depth > 0) return (original as unknown as (...a: unknown[]) => unknown).apply(this, args)
    const t0 = now()
    const w = win
    if (!w.mid && t0 - w.startedAt > MID_STALL_MS && w.stacks < MAX_STACKS_PER_WINDOW) {
      w.stacks++
      w.mid = { op, activity: currentActivity(), stack: shortStack() }
    }
    depth++
    try {
      return (original as unknown as (...a: unknown[]) => unknown).apply(this, args)
    } finally {
      depth--
      const ms = now() - t0
      w.syncMs += ms
      w.syncN++
      const tally = w.ops.get(op)
      if (tally) { tally.n++; tally.ms += ms } else w.ops.set(op, { n: 1, ms })
      const activity = currentActivity()
      w.activities.set(activity, (w.activities.get(activity) ?? 0) + ms)
      if (ms >= SLOW_CALL_MS && (!w.slowest || ms > w.slowest.ms) && w.stacks < MAX_STACKS_PER_WINDOW) {
        w.stacks++
        w.slowest = { op, ms, target: targetOf(args), activity, stack: shortStack() }
      }
    }
  }
  Object.defineProperty(wrapped, 'name', { value: (original as { name?: string }).name ?? op })
  return wrapped as unknown as F
}

const FS_SYNC = [
  'readFileSync', 'readdirSync', 'statSync', 'lstatSync', 'fstatSync', 'existsSync', 'openSync',
  'readSync', 'writeFileSync', 'appendFileSync', 'writeSync', 'renameSync', 'mkdirSync',
  'realpathSync', 'accessSync', 'unlinkSync', 'copyFileSync', 'rmSync', 'opendirSync',
] as const

/** Install the wrappers once. Returns a restore function (tests). Idempotent. */
export function installStallAttribution(options: { now?: () => number } = {}): () => void {
  if (restore) return restore
  if (options.now) now = options.now
  win = freshWindow(now())
  const fsAny = fs as unknown as Record<string, unknown>
  const saved: Array<[Record<string, unknown>, string, unknown]> = []
  for (const name of FS_SYNC) {
    const original = fsAny[name]
    if (typeof original !== 'function') continue
    saved.push([fsAny, name, original])
    fsAny[name] = timed(name, original as (...a: never[]) => unknown, args => describeTarget(args[0]))
  }
  const json = JSON as unknown as Record<string, unknown>
  for (const name of ['parse', 'stringify'] as const) {
    const original = json[name]
    saved.push([json, name, original])
    json[name] = timed(`JSON.${name}`, original as (...a: never[]) => unknown, args => (
      name === 'parse' && typeof args[0] === 'string' ? `${Math.round(args[0].length / 1024)} KB` : ''
    ))
  }
  syncBuiltinESMExports()
  restore = () => {
    for (const [owner, name, original] of saved) owner[name] = original
    syncBuiltinESMExports()
    restore = null
    now = () => performance.now()
  }
  return restore
}

/** Read and reset the window. Called by the stall monitor on every tick. */
export function takeStallCause(at: number = now()): StallCause {
  const w = win
  win = freshWindow(at)
  return {
    syncMs: Math.round(w.syncMs),
    syncCalls: w.syncN,
    activities: [...w.activities].map(([name, ms]) => ({ name, ms: Math.round(ms) })).sort((a, b) => b.ms - a.ms),
    ops: [...w.ops].map(([op, t]) => ({ op, ms: Math.round(t.ms), n: t.n })).sort((a, b) => b.ms - a.ms),
    slowest: w.slowest ? { ...w.slowest, ms: Math.round(w.slowest.ms) } : null,
    mid: w.mid,
  }
}

/** One log line for a stall of `blockedMs`. */
export function formatStallCause(blockedMs: number, cause: StallCause): string {
  const parts = [`[event-loop] stall cause: ${Math.round(blockedMs)} ms blocked, ${cause.syncMs} ms in ${cause.syncCalls} sync call(s)`]
  if (cause.activities.length) {
    parts.push(`by: ${cause.activities.slice(0, 3).map(a => `${a.name} ${a.ms} ms`).join(', ')}`)
  }
  const top = cause.ops.filter(o => o.ms >= 1).slice(0, 4)
  if (top.length) parts.push(`ops: ${top.map(o => `${o.op} ${o.ms} ms x${o.n}`).join(', ')}`)
  if (cause.slowest) {
    const s = cause.slowest
    parts.push(`slowest: ${s.op}${s.target ? ` ${s.target}` : ''} ${s.ms} ms [${s.activity}] at ${s.stack || '?'}`)
  }
  if (cause.mid) parts.push(`mid-stall: [${cause.mid.activity}] ${cause.mid.op} at ${cause.mid.stack || '?'}`)
  return parts.join('; ')
}
