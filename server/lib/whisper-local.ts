import { resolveWhisperBinary } from '../../bin/whisper-runtime.cjs'
// Local Whisper transcription via whisper-server (persistent) or whisper-cli (fallback)
// Eliminates 1-3s OpenAI API round-trip by running inference on M3 Ultra locally.
//
// Strategy (fastest → slowest):
//   1. whisper-server (persistent daemon, model in RAM) → ~50-100ms
//   2. whisper-cli (spawned per request, model loaded from disk) → ~500-700ms
//   3. OpenAI API (cloud, handled by transcribe.ts) → ~1000-3000ms

import { spawn, execFile } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { writeFileSync, unlinkSync, existsSync, readFileSync, statSync } from 'node:fs'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import crypto from 'node:crypto'
import { batchTimestampsEnabled, parseNativeVadTimeline, remapBatchWords } from './whisper-batch-timing.js'
import { readSttSettings, type FrontEndId } from './stt-settings.js'
import { getVocabulary, getOwnerName, getWhisperCorrections } from './profile.js'
import { decoderSafeContext } from './glossary-learn.js'
import { stripBrandUrls } from './hallucination-filter.js'
import {
  batchHqMetalEnabled,
  beginCanonicalMetal,
  chooseBatchDevice,
  MetalBatchPreemptedError,
  MetalPreviewContendedError,
  registerMetalBatchChild,
  tryAcquireMetalPreview,
  unregisterMetalBatchChild,
} from './whisper-metal-gate.js'

// Prompt hardening flags (transcription quality, 2026-05-29):
//   COS_PROMPT_V2 — drop the trailing '.' on the vocab prompt and join prompt+context
//     with a space (not '. ') to reduce the caption-training nudge that turns brand
//     proper-nouns into "www.X.com" on low-confidence/silent audio. DEFAULT OFF
//     (opt-in) — brand WER is unmeasurable without asr-bakeoff fixtures, so flip on
//     and A/B before trusting it. Rollback: unset / COS_PROMPT_V2=0.
//   COS_WHISPER_STRIP_BRAND_URLS — strip brand-vocab URLs from the prior-transcript
//     prompt CONTEXT so an already-emitted hallucination can't self-reinforce via the
//     context feedback loop. DEFAULT ON (context priming only — never mutates output).
const PROMPT_V2 = process.env.COS_PROMPT_V2 === '1'
const STRIP_BRAND_URLS = process.env.COS_WHISPER_STRIP_BRAND_URLS !== '0'

// Word/token timing from the batch CLI; live HTTP does not request word clocks.
export interface WhisperWord {
  word: string
  start: number   // seconds
  end: number     // seconds
  probability: number
}

export interface WhisperSegment {
  text: string
  start: number
  end: number
  words?: WhisperWord[]
}

export type HighQualityUnavailableReason =
  | 'hq_disabled'
  | 'whisper_cli_missing'
  | 'turbo_model_missing'
  | 'large_v3_model_missing'

export interface HighQualityTranscriptionCapability {
  hqAvailable: boolean
  model: 'large-v3' | null
  backend: 'whisper-cli' | null
  reason: HighQualityUnavailableReason | null
}

export interface HighQualityTranscriptionResult {
  text: string
  words?: WhisperWord[]
  /** Sub-word tokens merged into spoken words (6.72.0), NOT name-corrected.
   *  Clocks are only meaningful when the decode ran with timestamps. */
  spokenWords?: WhisperWord[]
  /** True when this decode ran with timestamps and the VAD remap. */
  timestamps?: boolean
  /** Where this decode's own VAD heard speech (seconds, input clock). Timestamp mode only. */
  speechSpans?: Array<[number, number]>
  model: 'large-v3' | 'turbo'
  backend: 'whisper-cli' | 'whisper-server'
  actualQuality: 'hq' | 'fast'
  degradationReason?: HighQualityUnavailableReason
}

const highQualityCheckpointFingerprints = new Map<string, string>()

/** Stable, path-free cache identity for progressive meeting HQ checkpoints.
 * Model/configuration is immutable for the lifetime of one server process, so
 * cache this instead of stat'ing multi-GB model files on every health poll.
 * 6.72.0: the timing mode and the ASR front end are part of the identity, so a
 * checkpoint decoded under one setting is never reused under another. With
 * timestamps off and the full front end the identity is the pre-6.72 one, byte
 * for byte. */
export function getHighQualityCheckpointFingerprint(opts: { timestamps?: boolean; frontEnd?: FrontEndId } = {}): string {
  const timingMode = opts.timestamps ?? batchTimestampsEnabled()
  const frontEnd: FrontEndId = opts.frontEnd ?? readSttSettings().frontEnd
  const cacheKey = `${timingMode ? 1 : 0}|${frontEnd}`
  const cached = highQualityCheckpointFingerprints.get(cacheKey)
  if (cached) return cached
  const identity = (path: string): Record<string, number | boolean> => {
    try {
      const stat = statSync(path)
      return { present: true, size: stat.size, mtimeMs: Math.floor(stat.mtimeMs) }
    } catch {
      return { present: false, size: 0, mtimeMs: 0 }
    }
  }
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify({
    schema: 2,
    // Keep the existing legacy identity byte-for-byte when timestamps are off.
    ...(timingMode ? { batchTiming: 'native-vad-timestamps-v1' } : {}),
    serverVersion: process.env.COS_SERVER_VERSION?.trim() || 'development',
    whisperCli: identity(WHISPER_CLI),
    model: identity(resolveBatchModel()),
    vad: identity(VAD_MODEL_PATH),
    beam: 5,
    bestOf: 5,
    vadEnabled: hqCliVadEnabled('batch'),
    enhancement: frontEnd === 'full' ? 'audio-enhance-v1' : 'audio-enhance-highpass-v1',
    prompt: buildWhisperPrompt(),
    corrections: getWhisperCorrections(),
  })).digest('hex')
  highQualityCheckpointFingerprints.set(cacheKey, fingerprint)
  return fingerprint
}

export function classifyHighQualityTranscriptionCapability(input: {
  enabled: boolean
  cliPresent: boolean
  turboReady: boolean
  largeV3Present: boolean
}): HighQualityTranscriptionCapability {
  if (!input.enabled) {
    return { hqAvailable: false, model: null, backend: null, reason: 'hq_disabled' }
  }
  if (!input.cliPresent) {
    return { hqAvailable: false, model: null, backend: null, reason: 'whisper_cli_missing' }
  }
  if (!input.turboReady) {
    return { hqAvailable: false, model: null, backend: null, reason: 'turbo_model_missing' }
  }
  if (!input.largeV3Present) {
    return { hqAvailable: false, model: null, backend: null, reason: 'large_v3_model_missing' }
  }
  return { hqAvailable: true, model: 'large-v3', backend: 'whisper-cli', reason: null }
}

interface WhisperJsonResponse {
  text?: unknown
}

// Same resolution as setup and preview; a broken explicit override never falls through to Homebrew.
const WHISPER_CLI = resolveWhisperBinary('whisper-cli') ?? '/__cos_whisper_unavailable__/whisper-cli'
const WHISPER_SERVER = resolveWhisperBinary('whisper-server') ?? '/__cos_whisper_unavailable__/whisper-server'
const MODEL_DIR = join(process.env.HOME ?? homedir(), '.local/share/whisper-models')
export const WHISPER_TURBO_MODEL_PATH = join(MODEL_DIR, 'ggml-large-v3-turbo.bin')
export const WHISPER_LARGE_V3_MODEL_PATH = join(MODEL_DIR, 'ggml-large-v3.bin')

export type WhisperCommitRequest = 'turbo' | 'large-v3'
export type WhisperCommitModel = 'large-v3-turbo' | 'large-v3'
export type WhisperTranscriptionTier = 'balanced' | 'max'

export interface WhisperCommitCapability {
  requestedTier: WhisperTranscriptionTier
  effectiveTier: WhisperTranscriptionTier
  requestedModel: WhisperCommitRequest
  effectiveModel: WhisperCommitModel
  ready: boolean
  configured: boolean
  degraded: boolean
  reason: 'large_v3_model_missing' | 'turbo_model_missing' | null
  promptPolicy: 'full-vocabulary'
}

export function normalizeWhisperTranscriptionTier(raw?: string): WhisperTranscriptionTier {
  return raw?.trim().toLowerCase() === 'max' ? 'max' : 'balanced'
}

export function normalizeWhisperCommitRequest(raw?: string): WhisperCommitRequest {
  const value = raw?.trim().toLowerCase()
  if (value === 'large-v3' || value === 'large_v3' || value === 'ggml-large-v3.bin' || value === 'max') {
    return 'large-v3'
  }
  return 'turbo'
}

function requestedTranscriptionTier(): WhisperTranscriptionTier {
  return normalizeWhisperTranscriptionTier(process.env.COS_WHISPER_TRANSCRIPTION_TIER)
}

function requestedCommitModel(): WhisperCommitRequest {
  const explicit = process.env.COS_WHISPER_COMMIT_MODEL
  return explicit
    ? normalizeWhisperCommitRequest(explicit)
    : requestedTranscriptionTier() === 'max' ? 'large-v3' : 'turbo'
}

const COMMIT_REQUEST = requestedCommitModel()
const REQUESTED_TRANSCRIPTION_TIER = requestedTranscriptionTier()
const COMMIT_MODEL_PATH = COMMIT_REQUEST === 'large-v3' && existsSync(WHISPER_LARGE_V3_MODEL_PATH)
  ? WHISPER_LARGE_V3_MODEL_PATH
  : WHISPER_TURBO_MODEL_PATH
const COMMIT_MODEL: WhisperCommitModel = COMMIT_MODEL_PATH === WHISPER_LARGE_V3_MODEL_PATH
  ? 'large-v3'
  : 'large-v3-turbo'

if (COMMIT_REQUEST === 'large-v3' && COMMIT_MODEL !== 'large-v3') {
  console.warn('[whisper-local] Max requested but Large-v3 weights are missing; committed transcription is using Turbo.')
}

// Post-meeting batch transcription uses the full 32-layer Whisper large-v3
// instead of turbo's 4-layer decoder. Bake-off on 2026-04-16 showed the full
// decoder captures +43% more speech content with zero known-hallucinations on
// a real 23.6 min G2 recording. See wk16_2026/asr-bakeoff/report.md.
//
// Balanced live commit stays on Turbo. Max may opt the persistent live worker
// into Large-v3 on measured hardware. Post-meeting HQ remains a separate batch
// policy and never inherits the live commit selection.
//
// DISABLE: set COS_BATCH_LARGE_V3=0 to revert HQ path to turbo. Missing-weights
// case is defensive: if ggml-large-v3.bin isn't on disk we log a warning and
// fall back to turbo automatically — no broken batch runs.
const BATCH_MODEL_LARGE_V3 = WHISPER_LARGE_V3_MODEL_PATH
const BATCH_MODEL_TURBO = WHISPER_TURBO_MODEL_PATH
const BATCH_LARGE_V3_ENABLED = process.env.COS_BATCH_LARGE_V3 !== '0'

// Silero VAD (ggml) — whisper-server --vad strips silence/noise windows BEFORE the
// decoder runs, eliminating the #1 turbo hallucination trigger (empty-audio chunks
// generating "*sad music*", "thanks for watching", etc.). See openai/whisper#2281
// and whisper.cpp PR 2524. Model downloaded to ~/.local/share/whisper-models/ from
// huggingface.co/ggml-org/whisper-vad.
//
// DISABLE: set COS_WHISPER_VAD=0 to revert to the pre-2026-04-16 behaviour. If VAD
// regresses (e.g. trims quiet speakers on Zoom-through-laptop-mic), that env var
// lets the user fall back fast without a redeploy.
const VAD_MODEL_PATH = join(process.env.HOME ?? homedir(), '.local/share/whisper-models/ggml-silero-v5.1.2.bin')
const VAD_ENABLED = process.env.COS_WHISPER_VAD !== '0'

/** Batch meeting HQ keeps CLI --vad. Interactive/prompt HQ must not — VAD was
 *  measured dropping leading speech on compose ("device just for your awareness"). */
export function hqCliVadEnabled(priority?: 'interactive' | 'batch'): boolean {
  return priority === 'batch' && VAD_ENABLED && existsSync(VAD_MODEL_PATH)
}

/** Pick the batch model path. Prefer large-v3 when enabled + on disk; fall
 *  back to turbo otherwise. Logged once per process so we know which decoder
 *  actually ran when reviewing a meeting later. */
let _batchModelResolved: string | null = null
function resolveBatchModel(): string {
  if (_batchModelResolved) return _batchModelResolved
  if (BATCH_LARGE_V3_ENABLED && existsSync(BATCH_MODEL_LARGE_V3)) {
    console.log(`[whisper-local] batch HQ model: ggml-large-v3.bin (full 32-layer decoder)`)
    _batchModelResolved = BATCH_MODEL_LARGE_V3
  } else if (BATCH_LARGE_V3_ENABLED) {
    console.warn(
      `[whisper-local] COS_BATCH_LARGE_V3=1 but weights missing at ${BATCH_MODEL_LARGE_V3}. ` +
      `Batch HQ falling back to turbo. Download: curl -L -o "${BATCH_MODEL_LARGE_V3}" ` +
      `https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin`,
    )
    _batchModelResolved = BATCH_MODEL_TURBO
  } else {
    console.log('[whisper-local] batch HQ model: ggml-large-v3-turbo.bin (COS_BATCH_LARGE_V3=0)')
    _batchModelResolved = BATCH_MODEL_TURBO
  }
  return _batchModelResolved
}

// Domain vocabulary prompt — biases Whisper decoder toward proper nouns it would otherwise garble.
// People names are the biggest win (an unusual surname otherwise transcribed as a common soundalike).
// Loaded from .cos-profile.json vocabulary array, with generic fallback.
function buildWhisperPrompt(): string {
  const vocab = getVocabulary()
  const ownerName = getOwnerName()

  if (vocab.length > 0) {
    // User-configured vocabulary — names, products, acronyms from profile.
    // V2 drops the trailing '.' (sentence-boundary token nudges ".com" completions).
    return [ownerName, ...vocab].join(', ') + (PROMPT_V2 ? '' : '.')
  }

  // Generic fallback — no personal names, just product/format hints
  return `${ownerName}. COS Glasses. Even G2.`
}

// Lazy-cache the prompt (profile is read once and cached in profile.ts)
let _whisperPrompt: string | null = null
function getWhisperPrompt(): string {
  if (!_whisperPrompt) _whisperPrompt = buildWhisperPrompt()
  return _whisperPrompt
}

// whisper-server runs on this port (started at server boot or by LaunchAgent)
const WHISPER_SERVER_PORT = 8178
const WHISPER_SERVER_URL = `http://127.0.0.1:${WHISPER_SERVER_PORT}`
const PROCESS_PROBE_TIMEOUT_MS = 2_000
const PROCESS_PROBE_MAX_BUFFER = 1024 * 1024
// A process probe failing ONCE must not disable local Whisper for the whole
// server lifetime. On 2026-08-06 the `/bin/ps` probe in the startup preflight
// failed exactly once, during the 6.21.20 generation changeover while the
// previous generation's Python child was still shutting down.
// `startWhisperServer` caught it, set state 'failed', and never tried again:
// whisper-server never launched, port 8178 refused for ~30 minutes across a
// live recording, and only a manual restart recovered it. Boot calls
// `startWhisperServer()` exactly once, and the only other recovery path is a
// circuit breaker that first needs three failed transcriptions — so nothing
// retried the thing that had actually failed.
//
// Three attempts at 150/300ms covers a transient blip while still failing in
// well under a second when the probe is genuinely broken. Preflight must keep
// failing CLOSED after that: it exists to prove no orphaned whisper owns port
// 8178, and spawning without that proof risks two owners.
const PROCESS_PROBE_ATTEMPTS = 3
const PROCESS_PROBE_RETRY_BASE_MS = 150
const PS_BIN = '/bin/ps'
const LSOF_BIN = existsSync('/usr/sbin/lsof') ? '/usr/sbin/lsof' : 'lsof'

// Track which backends are available
let cliAvailable = false
let serverAvailable = false
let serverProcess: ReturnType<typeof spawn> | null = null
const ownedServerChildren = new Set<ChildProcess>()
const ownedHqChildren = new Set<ReturnType<typeof spawn>>()

// Circuit breaker: track consecutive server failures to detect hung process
let serverConsecutiveFailures = 0
const SERVER_FAILURE_THRESHOLD = 3   // After 3 consecutive failures, auto-restart
let serverRestarting = false          // Exposed in the existing health shape
let serverStarting = false            // Initial model load is not a circuit failure
let serverStartPromise: Promise<void> | null = null
let serverRestartPromise: Promise<WhisperRestartResult> | null = null
let serverHealthProbe: Promise<boolean> | null = null
type WhisperStartupState = 'not_started' | 'preflight' | 'loading' | 'ready' | 'unavailable' | 'failed' | 'stopped'
let serverStartupState: WhisperStartupState = 'not_started'
let serverLastAttemptAt: string | null = null
let serverLastError: string | null = null

interface ProcessEntry {
  pid: number
  ppid: number
  command: string
}

export interface WhisperRestartResult {
  status: 'recovered' | 'failed'
  error?: string
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

function boundedError(value: unknown): string {
  const message = value instanceof Error ? value.message : String(value)
  return message.replace(/[\r\n\t]+/g, ' ').slice(0, 240)
}

function runProcessProbe(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(file, args, {
      encoding: 'utf8',
      timeout: PROCESS_PROBE_TIMEOUT_MS,
      maxBuffer: PROCESS_PROBE_MAX_BUFFER,
      killSignal: 'SIGKILL',
    }, (error, stdout) => {
      if (error) reject(error)
      else resolve(String(stdout))
    })
  })
}

/**
 * Describe a probe failure precisely enough that the NEXT one diagnoses itself.
 *
 * The 2026-08-06 failure logged only `Command failed: /bin/ps ...` with empty
 * stderr, which is what execFile emits for a non-zero exit, a timeout kill, and
 * a fork failure alike. That single ambiguous string cost an investigation and
 * still did not settle the mechanism: measured, this probe runs in ~45ms against
 * a 2s timeout, so "it timed out" was never established. Record the fields that
 * discriminate — signal and `killed` mean the timeout fired, a numeric `code`
 * means ps itself exited non-zero, `EAGAIN`/`ENOMEM` means the fork failed —
 * plus how long it actually took.
 */
function describeProbeFailure(error: any, elapsedMs: number, attempt: number): string {
  const parts = [`attempt ${attempt}`, `${elapsedMs}ms`]
  if (error?.killed) parts.push('killed=true')
  if (error?.signal) parts.push(`signal=${error.signal}`)
  if (error?.code !== undefined && error?.code !== null) parts.push(`code=${error.code}`)
  const stderr = String(error?.stderr ?? '').trim()
  if (stderr) parts.push(`stderr=${stderr.slice(0, 80)}`)
  return parts.join(' ')
}

/**
 * Fold per-attempt details into one line that survives `boundedError`'s 240
 * characters.
 *
 * Repeating an identical 48-character "Command failed: /bin/ps …" once per
 * attempt spent most of the budget and truncated attempt 3 — the most recent
 * and most diagnostic one. A test caught that. So the message is emitted ONCE
 * when every attempt failed the same way, and per-attempt only when they
 * genuinely differ, which is itself a signal worth seeing.
 */
function summarizeProbeFailures(attempts: Array<{ message: string; detail: string }>): string {
  const distinct = [...new Set(attempts.map(a => a.message))]
  if (distinct.length === 1) {
    return `${distinct[0]} [${attempts.map(a => a.detail).join('; ')}]`
  }
  return attempts.map(a => `${a.message} (${a.detail})`).join(' | ')
}

/**
 * Run a process probe, retrying a transient failure.
 *
 * `isExpectedFailure` short-circuits retries for a failure that is a normal
 * result rather than a fault — `lsof` exits 1 to mean "no matches", and
 * retrying that would triple the cost of the common case.
 */
async function runProcessProbeRetrying(
  bin: string,
  args: string[],
  isExpectedFailure: (error: any) => boolean = () => false,
): Promise<string> {
  const failures: Array<{ message: string; detail: string }> = []
  for (let attempt = 1; attempt <= PROCESS_PROBE_ATTEMPTS; attempt++) {
    const startedAt = Date.now()
    try {
      return await runProcessProbe(bin, args)
    } catch (error: any) {
      if (isExpectedFailure(error)) throw error
      const detail = describeProbeFailure(error, Date.now() - startedAt, attempt)
      failures.push({ message: boundedError(error), detail })
      if (attempt < PROCESS_PROBE_ATTEMPTS) {
        console.warn(
          `[whisper-local] ${bin} probe failed, retrying (${attempt}/${PROCESS_PROBE_ATTEMPTS}): ${detail}`,
        )
        await sleep(PROCESS_PROBE_RETRY_BASE_MS * attempt)
      }
    }
  }
  // Every attempt is reported, not just the last: a probe that fails three
  // different ways is a different problem from one that fails identically.
  throw new Error(summarizeProbeFailures(failures))
}

async function listProcesses(): Promise<ProcessEntry[]> {
  // `command=` includes arguments, which lets us distinguish this COS-owned
  // port/model signature from unrelated whisper-server instances.
  let output: string
  try {
    output = await runProcessProbeRetrying(PS_BIN, ['-axww', '-o', 'pid=,ppid=,command='])
  } catch (error) {
    throw new Error(
      `unable to inspect process table after ${PROCESS_PROBE_ATTEMPTS} attempts: ${boundedError(error)}`,
    )
  }
  return output.split('\n').flatMap(line => {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s+(.+?)\s*$/)
    if (!match) return []
    return [{ pid: Number(match[1]), ppid: Number(match[2]), command: match[3] }]
  })
}

/** lsof exits 1 for "no matches" — a normal answer, not a fault. */
const isLsofNoMatches = (err: any): boolean => err?.code === 1 || err?.status === 1

async function listeningPids(): Promise<number[]> {
  try {
    // Retries for the same reason as the process-table probe: this also fails
    // preflight CLOSED, so one transient blip here would equally disable
    // whisper for the server's whole lifetime. "No matches" is passed through
    // untouched so the common case still costs exactly one probe.
    const output = await runProcessProbeRetrying(
      LSOF_BIN,
      ['-nP', `-iTCP:${WHISPER_SERVER_PORT}`, '-sTCP:LISTEN', '-t'],
      isLsofNoMatches,
    )
    return output.split(/\s+/).map(Number).filter(pid => Number.isInteger(pid) && pid > 0)
  } catch (err: any) {
    // lsof uses exit 1 for "no matches". Anything else means we could not
    // prove the port state, so startup must fail closed.
    if (isLsofNoMatches(err)) return []
    throw new Error(`unable to inspect whisper-server port ${WHISPER_SERVER_PORT}: ${boundedError(err)}`)
  }
}

function isCosWhisperServerCommand(command: string): boolean {
  const firstToken = command.trim().match(/^(?:"([^"]+)"|'([^']+)'|(\S+))/)
  const executablePath = firstToken?.[1] ?? firstToken?.[2] ?? firstToken?.[3] ?? ''
  const executable = basename(executablePath) === 'whisper-server'
  const configuredPort = new RegExp(`(?:^|\\s)--port(?:=|\\s+)${WHISPER_SERVER_PORT}(?:\\s|$)`).test(command)
  const supportedModel = [WHISPER_TURBO_MODEL_PATH, WHISPER_LARGE_V3_MODEL_PATH]
    .some(modelPath => command.includes(modelPath))
  return executable && configuredPort && supportedModel
}

function collectDescendants(processes: ProcessEntry[], roots: Iterable<number>): Set<number> {
  const descendants = new Set<number>(roots)
  let changed = true
  while (changed) {
    changed = false
    for (const entry of processes) {
      if (!descendants.has(entry.pid) && descendants.has(entry.ppid)) {
        descendants.add(entry.pid)
        changed = true
      }
    }
  }
  return descendants
}

function signalPid(pid: number): void {
  try {
    process.kill(pid, 'SIGKILL')
  } catch (err: any) {
    if (err?.code !== 'ESRCH') throw err
  }
}

async function waitForOwnedChildClose(child: ChildProcess, timeoutMs = 2_000): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return true
  return new Promise(resolve => {
    let settled = false
    const finish = (closed: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      child.off('close', onClose)
      resolve(closed)
    }
    const onClose = () => finish(true)
    const timeout = setTimeout(() => finish(false), timeoutMs)
    child.once('close', onClose)
  })
}

/**
 * Kill every whisper-server we own or can identify as stale, plus all of its
 * descendants. Direct children are awaited so Node reaps them before another
 * model process is allowed to bind the port.
 */
async function killAndReapWhisperProcesses(): Promise<void> {
  serverAvailable = false

  for (let round = 0; round < 3; round++) {
    const processes = await listProcesses()
    const ownedPids = [...ownedServerChildren]
      .map(child => child.pid)
      .filter((pid): pid is number => typeof pid === 'number')
    const staleWhisperPids = processes
      .filter(entry => isCosWhisperServerCommand(entry.command))
      .map(entry => entry.pid)
    const targets = collectDescendants(processes, [...ownedPids, ...staleWhisperPids])

    if (targets.size === 0 && ownedServerChildren.size === 0) break

    // Descendants first prevents a model worker from surviving its supervisor.
    const depth = new Map<number, number>()
    const byPid = new Map(processes.map(entry => [entry.pid, entry]))
    const getDepth = (pid: number): number => {
      if (depth.has(pid)) return depth.get(pid)!
      const parent = byPid.get(pid)?.ppid
      const value = parent && targets.has(parent) ? getDepth(parent) + 1 : 0
      depth.set(pid, value)
      return value
    }
    const orderedTargets = [...targets].sort((a, b) => getDepth(b) - getDepth(a))

    for (const pid of orderedTargets) {
      const ownedChild = [...ownedServerChildren].find(child => child.pid === pid)
      if (ownedChild) {
        try { ownedChild.kill('SIGKILL') } catch { /* already exited */ }
      } else {
        signalPid(pid)
      }
    }

    const closeResults = await Promise.all([...ownedServerChildren].map(child => waitForOwnedChildClose(child)))
    if (closeResults.some(closed => !closed)) {
      throw new Error('owned whisper-server child did not exit after SIGKILL')
    }
    await sleep(50)
  }

  const remaining = (await listProcesses()).filter(entry => isCosWhisperServerCommand(entry.command))
  if (remaining.length > 0) {
    throw new Error(`stale whisper-server process(es) remain: ${remaining.map(entry => entry.pid).join(', ')}`)
  }

  serverProcess = null
}

async function proveWhisperPortClear(): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt++) {
    const pids = await listeningPids()
    if (pids.length === 0) return
    if (attempt < 19) await sleep(250)
  }
  const pids = await listeningPids()
  throw new Error(
    `whisper-server port ${WHISPER_SERVER_PORT} remains occupied${pids.length ? ` by PID(s) ${pids.join(', ')}` : ''}`,
  )
}

// Check CLI availability at import time
try {
  // CLI fallback/HQ semantics are always anchored to the immutable Turbo
  // weights. A Max live selection must never silently rewrite the HQ fallback.
  cliAvailable = existsSync(WHISPER_CLI) && existsSync(WHISPER_TURBO_MODEL_PATH)
  if (cliAvailable) {
    console.log(`[whisper-local] whisper-cli available at ${WHISPER_CLI}`)
  }
} catch {
  // ignore
}

/**
 * Start whisper-server as a child process (model stays loaded in RAM).
 * Called from index.ts at server boot. Non-blocking.
 */
export async function startWhisperServer(): Promise<void> {
  if (serverRestartPromise) {
    const result = await serverRestartPromise
    if (result.status === 'failed') {
      throw new Error(result.error ?? 'whisper-server restart failed')
    }
    return
  }
  if (serverStartPromise) return serverStartPromise
  if (serverAvailable && serverProcess) return

  serverStarting = true
  serverStartupState = 'preflight'
  serverLastAttemptAt = new Date().toISOString()
  serverLastError = null
  const operation = startWhisperServerAttempt()
  serverStartPromise = operation
  try {
    await operation
  } catch (error) {
    serverStartupState = 'failed'
    serverLastError = boundedError(error)
    throw error
  } finally {
    if (serverStartPromise === operation) serverStartPromise = null
    serverStarting = false
  }
}

async function startWhisperServerAttempt(preflightCompleted = false): Promise<void> {
  if (!existsSync(WHISPER_SERVER) || !existsSync(COMMIT_MODEL_PATH)) {
    serverStartupState = 'unavailable'
    serverLastError = 'whisper-server or model not found'
    console.log('[whisper-local] whisper-server or model not found — using CLI fallback')
    return
  }

  // The API process is the sole Whisper owner. Never adopt an untracked daemon:
  // reap stale trees, then prove the fixed local port is free before spawning.
  if (!preflightCompleted) {
    console.log('[whisper-local] preflight: inspecting owned processes and port 8178')
    serverStartupState = 'preflight'
    await killAndReapWhisperProcesses()
    await proveWhisperPortClear()
  }
  serverStartupState = 'loading'

  // Assemble startup args. VAD only attaches if the ggml model is actually on
  // disk — missing-file is logged, not fatal (server still boots without VAD).
  const serverArgs = [
    '-m', COMMIT_MODEL_PATH,
    '-t', '16',           // Metal runs the encoder; measured 4/8/16-thread results favor keeping 16 across Apple silicon.
    '-l', 'en',
    '-fa',                // Flash attention — faster self-attention on Apple Silicon
    '--no-speech-thold', '0.7',  // Reject silence more aggressively (default 0.6)
    // DTW removed: 'large-v3-turbo' not a valid preset, crashes server (exit 3)
    // Also incompatible with -fa (flash attention). Revisit word timestamps separately.
    '--host', '127.0.0.1',
    '--port', String(WHISPER_SERVER_PORT),
  ]

  if (VAD_ENABLED && existsSync(VAD_MODEL_PATH)) {
    // Silero VAD pre-filters silent/non-speech windows. Defaults are sane for
    // meeting audio: threshold 0.5, min-speech 250ms, min-silence 100ms. Revisit
    // if Phase 0 measurement shows VAD clipping real speech from quiet speakers.
    serverArgs.push('--vad', '--vad-model', VAD_MODEL_PATH)
    console.log(`[whisper-local] VAD enabled — using ${VAD_MODEL_PATH}`)
  } else if (VAD_ENABLED) {
    console.warn(
      `[whisper-local] VAD requested (COS_WHISPER_VAD != 0) but model missing at ${VAD_MODEL_PATH}. ` +
      `Download: curl -L -o "${VAD_MODEL_PATH}" https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin`,
    )
  } else {
    console.log('[whisper-local] VAD disabled via COS_WHISPER_VAD=0')
  }

  console.log('[whisper-local] Starting whisper-server...')

  const child = spawn(WHISPER_SERVER, serverArgs, {
    // whisper-server writes per-inference diagnostics. Unread pipes eventually
    // fill and block the daemon, so the supervisor must not leave them buffered.
    stdio: 'ignore',
    detached: false,  // Dies with parent
  })
  serverProcess = child
  ownedServerChildren.add(child)

  child.once('close', (code) => {
    ownedServerChildren.delete(child)
    if (serverProcess !== child) return
    serverAvailable = false
    serverProcess = null
    serverStartupState = 'failed'
    serverLastError = `whisper-server exited${code == null ? '' : ` with code ${code}`}`
    if (code !== null && code !== 0) {
      console.warn(`[whisper-local] whisper-server exited with code ${code}`)
    }
  })

  // Wait for server to be ready — poll /health every 2s (large models take ~20s to load).
  // Polls are sequential, so a slow health request cannot overlap the next one.
  const maxWaitMs = 45_000
  const pollIntervalMs = 2_000
  const startTime = Date.now()
  let spawnError: Error | null = null
  let childClosed = false
  child.once('error', err => { spawnError = err })
  child.once('close', () => { childClosed = true })

  while (Date.now() - startTime <= maxWaitMs && !spawnError && !childClosed) {
    try {
      const res = await fetch(`${WHISPER_SERVER_URL}/health`, { signal: AbortSignal.timeout(1000) })
      if (res.ok) {
        serverAvailable = true
        serverStartupState = 'ready'
        serverLastError = null
        const loadTime = ((Date.now() - startTime) / 1000).toFixed(1)
        console.log(`[whisper-local] whisper-server ready on port ${WHISPER_SERVER_PORT} (loaded in ${loadTime}s)`)
        return
      }
    } catch {
      // Model is still loading.
    }
    if (!spawnError && !childClosed && Date.now() - startTime <= maxWaitMs) {
      await sleep(pollIntervalMs)
    }
  }

  // Event-listener assignment is opaque to TypeScript's control-flow analysis.
  const caughtSpawnError = spawnError as Error | null
  const failure = caughtSpawnError
    ? `whisper-server failed to start: ${caughtSpawnError.message}`
    : childClosed
      ? 'whisper-server exited before becoming healthy'
      : `whisper-server startup timeout (${maxWaitMs / 1000}s)`
  console.error(`[whisper-local] ${failure} — reaping child and keeping local backend unavailable`)
  await killAndReapWhisperProcesses()
  await proveWhisperPortClear()
  serverStartupState = 'failed'
  serverLastError = failure
  throw new Error(failure)
}

/**
 * Gracefully stop whisper-server (called on process exit).
 */
/** How whisper-server is stopped, and why it is never SIGTERM (S1, 2026-11-09).
 * whisper-server's own SIGTERM/SIGINT handler calls exit(); exit runs static destructors,
 * and ggml's Metal device teardown aborts in ggml_metal_rsets_free. Nine crash reports
 * 11/03 to 11/08 show exactly that stack (signal_handler, exit, __cxa_finalize_ranges,
 * ggml_metal_device_free, ggml_abort), each in the minute of a COS server restart, with the
 * parent already launchd because node exited without waiting. The daemon holds no state
 * worth flushing (the model is on disk, requests are retried by their callers), so SIGKILL
 * stops it without running that teardown and leaves no crash report. The stop then waits
 * for the close, so node never exits first and orphans the child. */
export const WHISPER_STOP_SIGNAL: NodeJS.Signals = 'SIGKILL'
export const WHISPER_STOP_WAIT_MS = 2_000

/** Resolve true when `child` has closed, false after `timeoutMs`. */
export function waitForChildClose(child: Pick<ChildProcess, 'exitCode' | 'signalCode' | 'once' | 'off'>, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(true)
  return new Promise(resolvePromise => {
    let settled = false
    const finish = (closed: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      child.off('close', onClose)
      resolvePromise(closed)
    }
    const onClose = () => finish(true)
    const timer = setTimeout(() => finish(false), timeoutMs)
    timer.unref?.()
    child.once('close', onClose)
  })
}

export interface WhisperStopResult { stopped: boolean; exited: boolean; waitedMs: number; hqChildren: number }

export async function stopWhisperServer(options: { waitMs?: number } = {}): Promise<WhisperStopResult> {
  const waitMs = options.waitMs ?? WHISPER_STOP_WAIT_MS
  const started = Date.now()
  const waits: Array<Promise<boolean>> = []
  const child = serverProcess
  if (child) {
    serverProcess = null
    serverAvailable = false
    try { child.kill(WHISPER_STOP_SIGNAL) } catch { /* already exited */ }
    waits.push(waitForChildClose(child, waitMs))
  }
  const hq = [...ownedHqChildren]
  for (const proc of hq) {
    try { proc.kill('SIGKILL') } catch { /* already exited */ }
    waits.push(waitForChildClose(proc, waitMs))
  }
  ownedHqChildren.clear()
  serverStartupState = 'stopped'
  const closed = await Promise.all(waits)
  const exited = closed.every(Boolean)
  const waitedMs = Date.now() - started
  if (child || hq.length) {
    // Q1 S4: name what was actually running.
    const what = child ? `whisper-server stopped (${WHISPER_STOP_SIGNAL}, ${hq.length} HQ child(ren))` : `${hq.length} HQ child(ren) stopped (SIGKILL; whisper-server was not running)`
    console.log(`[whisper-local] ${what}: ` + (exited ? `exited in ${waitedMs} ms` : `did not exit within ${waitMs} ms`))
  }
  return { stopped: Boolean(child), exited, waitedMs, hqChildren: hq.length }
}

export function isWhisperLocalAvailable(): boolean {
  // Only advertise server for real-time callers. CLI is reserved for batch
  // (transcribeHighQuality) because cold-loading the model from disk takes ~11s,
  // which is worse than OpenAI cloud (1-3s). When server is down, callers should
  // go straight to cloud without the overhead of entering transcribeLocal → throw.
  return serverAvailable
}

export function getWhisperBackend(): 'server' | 'cli' | 'none' {
  if (serverAvailable) return 'server'
  if (cliAvailable) return 'cli'
  return 'none'
}

/** Detailed health status for diagnostics (/api/health) */
export function getWhisperHealth(): {
  server: boolean
  serverConfigured: boolean
  cli: boolean
  consecutiveFailures: number
  restarting: boolean
  circuitOpen: boolean
  startupState: WhisperStartupState
  lastAttemptAt: string | null
  lastError: string | null
} {
  return {
    server: serverAvailable,
    serverConfigured: existsSync(WHISPER_SERVER) && existsSync(COMMIT_MODEL_PATH),
    cli: cliAvailable,
    consecutiveFailures: serverConsecutiveFailures,
    restarting: serverRestarting || serverStarting,
    circuitOpen: serverConsecutiveFailures >= SERVER_FAILURE_THRESHOLD,
    startupState: serverStartupState,
    lastAttemptAt: serverLastAttemptAt,
    lastError: serverLastError,
  }
}

/** Path-free truth for Control and companion capability rendering. The
 * requested preset may degrade to Turbo when Large-v3 weights are absent, but
 * the process never reports Max as effective unless the resident worker is
 * actually using Large-v3. */
export function getWhisperCommitCapability(): WhisperCommitCapability {
  const turboPresent = existsSync(WHISPER_TURBO_MODEL_PATH)
  const largePresent = existsSync(WHISPER_LARGE_V3_MODEL_PATH)
  const configured = existsSync(WHISPER_SERVER) && existsSync(COMMIT_MODEL_PATH)
  const requestedTier: WhisperTranscriptionTier = COMMIT_REQUEST === 'large-v3'
    ? 'max'
    : REQUESTED_TRANSCRIPTION_TIER
  const effectiveTier: WhisperTranscriptionTier = COMMIT_MODEL === 'large-v3' ? 'max' : 'balanced'
  const reason = COMMIT_REQUEST === 'large-v3' && !largePresent
    ? 'large_v3_model_missing' as const
    // Turbo is the immutable recovery model even when Max is active. Missing
    // fallback weights are therefore degraded health, not a clean Max state.
    : !turboPresent
      ? 'turbo_model_missing' as const
      : null
  return {
    requestedTier,
    effectiveTier,
    requestedModel: COMMIT_REQUEST,
    effectiveModel: COMMIT_MODEL,
    ready: serverAvailable,
    configured,
    degraded: requestedTier !== effectiveTier || reason !== null,
    reason,
    promptPolicy: 'full-vocabulary',
  }
}

/** Public, path-free truth about whether an HQ request can actually run the
 * full large-v3 decoder. Keep this separate from generic Whisper liveness: the
 * persistent turbo server may be healthy while HQ weights or the CLI are not. */
export function getHighQualityTranscriptionCapability(): HighQualityTranscriptionCapability {
  // cliAvailable also proves the turbo model exists. That fallback is part of
  // the current decoder contract and is initialized once at process startup.
  return classifyHighQualityTranscriptionCapability({
    enabled: BATCH_LARGE_V3_ENABLED,
    cliPresent: existsSync(WHISPER_CLI),
    turboReady: cliAvailable,
    largeV3Present: existsSync(BATCH_MODEL_LARGE_V3),
  })
}

/**
 * Reconcile a cached unavailable flag with the daemon's live health endpoint.
 * Only successful inference resets the failure count: /health can be responsive
 * while the model worker is still hung, and that case must retain the existing
 * three-strike controlled restart.
 */
async function reconcileWhisperServerHealth(): Promise<boolean> {
  if (serverAvailable) return true
  if (serverRestarting || serverStarting) return false
  if (serverHealthProbe) return serverHealthProbe

  serverHealthProbe = (async () => {
    try {
      const res = await fetch(`${WHISPER_SERVER_URL}/health`, { signal: AbortSignal.timeout(1_000) })
      if (!res.ok) return false
      serverAvailable = true
      console.log(`[whisper-local] Health endpoint recovered; retrying inference after ${serverConsecutiveFailures} failure(s)`)
      return true
    } catch {
      return false
    }
  })().finally(() => {
    serverHealthProbe = null
  })

  return serverHealthProbe
}

/**
 * Parse whisper-cli `-ojf` JSON into plain text + timed words.
 *
 * Batch/save path only. Never uses whisper-server `verbose_json` (the live
 * VAD-empty crash vector). Special tokens like `[_BEG_]` / `<|...|>` are dropped.
 */
export function parseWhisperCliFullJson(raw: string): { text: string; words: WhisperWord[]; spokenWords: WhisperWord[] } {
  const data = JSON.parse(raw) as {
    transcription?: Array<{
      text?: unknown
      tokens?: Array<{
        text?: unknown
        p?: unknown
        offsets?: { from?: unknown; to?: unknown }
      }>
    }>
  }
  const segments = Array.isArray(data.transcription) ? data.transcription : []
  const texts: string[] = []
  const words: WhisperWord[] = []
  const spokenWords: WhisperWord[] = []

  for (const segment of segments) {
    if (typeof segment.text === 'string' && segment.text.trim()) {
      texts.push(segment.text.trim())
    }
    for (const token of Array.isArray(segment.tokens) ? segment.tokens : []) {
      const tokenText = typeof token.text === 'string' ? token.text.trim() : ''
      if (!tokenText) continue
      if (tokenText.startsWith('[') && tokenText.endsWith(']')) continue
      if (tokenText.startsWith('<|') && tokenText.endsWith('|>')) continue
      const fromMs = typeof token.offsets?.from === 'number' ? token.offsets.from : Number(token.offsets?.from)
      const toMs = typeof token.offsets?.to === 'number' ? token.offsets.to : Number(token.offsets?.to)
      if (!Number.isFinite(fromMs) || !Number.isFinite(toMs)) continue
      const word: WhisperWord = {
        word: tokenText,
        start: fromMs / 1000,
        end: toMs / 1000,
        probability: typeof token.p === 'number' && Number.isFinite(token.p) ? token.p : 0,
      }
      words.push(word)
      // A token without a leading space continues the previous word ("I" + "'m").
      const rawText = typeof token.text === 'string' ? token.text : ''
      const last = spokenWords.at(-1)
      if (last && !/^\s/.test(rawText) && !/^[\s]*$/.test(rawText)) {
        last.word += tokenText
        last.end = Math.max(last.end, word.end)
        last.probability = Math.min(last.probability, word.probability)
      } else {
        spokenWords.push({ ...word })
      }
    }
  }

  return {
    text: texts.join(' ').replace(/\s+/g, ' ').trim(),
    words,
    spokenWords,
  }
}

/** S1 (2026-11-09): an HQ decode that hit its wall-clock ceiling. The message keeps the
 * historical prefix ("whisper-cli HQ timeout (240s, model=large-v3)") that log scans count,
 * then names what settles why: the audio length, the device and why, the thread count and
 * whether the child ran at background QoS (taskpolicy -b, which keeps it off the
 * performance cores). Field evidence 10/26 to 11/09: 290 progressive-checkpoint timeouts
 * against 190 successes, every one on CPU at background QoS. */
export class WhisperHqTimeoutError extends Error {
  readonly hqTimeout = true
  constructor(
    readonly timeoutMs: number,
    readonly model: 'large-v3' | 'turbo',
    readonly details: { audioSeconds: number; device: 'metal' | 'cpu'; reason: string; threads: number; backgroundQos: boolean; elapsedMs: number },
  ) {
    super(`whisper-cli HQ timeout (${timeoutMs / 1000}s, model=${model}) `
      + `audio=${details.audioSeconds.toFixed(1)}s device=${details.device} reason=${details.reason} `
      + `threads=${details.threads} qos=${details.backgroundQos ? 'background' : 'default'} elapsed=${details.elapsedMs}ms`)
    this.name = 'WhisperHqTimeoutError'
  }
}

export function isWhisperHqTimeout(error: unknown): error is WhisperHqTimeoutError {
  return error instanceof WhisperHqTimeoutError
    || (typeof error === 'object' && error !== null && (error as { hqTimeout?: boolean }).hqTimeout === true)
}

/** Seconds of audio in a 16 kHz mono 16-bit WAV (the only shape the HQ path decodes). */
export function wavAudioSeconds(buffer: Buffer): number {
  return Math.max(0, buffer.length - 44) / 32_000
}

/**
 * High-quality transcription for batch/post-meeting use.
 * Uses the full Whisper large-v3 (32-layer) decoder + Silero VAD + beam search.
 * Per 2026-04-16 bake-off: +43% speech capture vs turbo on real G2 audio.
 * Falls back to turbo weights if large-v3 not on disk or COS_BATCH_LARGE_V3=0.
 * Falls back to transcribeLocal if whisper-cli unavailable entirely.
 */
export async function transcribeHighQuality(
  audioBuffer: Buffer,
  context?: string,
  /** forceCpu: the batch pipeline's one CPU retry after a Metal preempt. It
   *  bypasses the gate entirely so the retry cannot itself be preempted into
   *  an infinite loop. */
  opts: {
    priority?: 'interactive' | 'batch'
    /** Ask whisper-cli for per-token timing and probability (`-ojf`) on an
     *  interactive decode too. Batch always captures them. The prompt path
     *  needs them for the tail guard (6.45.4): without this flag the guard's
     *  confidence rule could never fire, which QA caught on 2026-09-12. */
    words?: boolean
    forceCpu?: boolean
    forceCpuReason?: string
    threads?: number
    backgroundCpu?: boolean
    signal?: AbortSignal
    /** Meeting batch only: timestamps on/off for this decode (the job's snapshot). */
    timestamps?: boolean
  } = {},
): Promise<HighQualityTranscriptionResult> {
  if (!cliAvailable) {
    // Fall back to server (no beam search available via HTTP API)
    const fallback = await transcribeLocal(audioBuffer, context)
    return {
      text: fallback.text,
      words: fallback.words,
      model: 'turbo',
      backend: fallback.backend === 'server' ? 'whisper-server' : 'whisper-cli',
      actualQuality: 'fast',
      degradationReason: existsSync(WHISPER_CLI) ? 'turbo_model_missing' : 'whisper_cli_missing',
    }
  }

  const start = Date.now()
  const id = crypto.randomUUID().slice(0, 8)
  const tmpWav = join('/tmp', `cos-whisper-hq-${id}.wav`)
  const outBase = join('/tmp', `cos-whisper-hq-${id}`)
  const jsonPath = `${outBase}.json`
  // Word clocks on post-meeting CPU polish, and on any decode that asks for
  // them (the prompt tail guard). Other live decodes stay compact JSON.
  const captureWords = opts.priority === 'batch' || opts.words === true
  // 6.72.0: on by default for meeting batch (HQ setting "large-v3"); the job
  // passes its own snapshot so a settings change never lands mid-meeting.
  const timestampCanary = opts.priority === 'batch' && (opts.timestamps ?? batchTimestampsEnabled())
  let nativeDiagnostics = ''

  const modelPath = resolveBatchModel()
  const useLargeV3 = modelPath === BATCH_MODEL_LARGE_V3

  // A valid empty PCM WAV has nothing to decode. Some native CLI versions exit
  // zero without writing JSON for it; distinguish it from malformed audio.
  if (timestampCanary && audioBuffer.length === 44
    && audioBuffer.toString('ascii', 0, 4) === 'RIFF'
    && audioBuffer.readUInt32LE(4) === 36
    && audioBuffer.toString('ascii', 8, 12) === 'WAVE'
    && audioBuffer.toString('ascii', 12, 16) === 'fmt '
    && audioBuffer.readUInt32LE(16) === 16
    && audioBuffer.readUInt16LE(20) === 1 && audioBuffer.readUInt16LE(22) === 1
    && audioBuffer.readUInt32LE(24) === 16000 && audioBuffer.readUInt32LE(28) === 32000
    && audioBuffer.readUInt16LE(32) === 2 && audioBuffer.readUInt16LE(34) === 16
    && audioBuffer.toString('ascii', 36, 40) === 'data' && audioBuffer.readUInt32LE(40) === 0) {
    return { text: '', words: [], model: useLargeV3 ? 'large-v3' : 'turbo', backend: 'whisper-cli', actualQuality: useLargeV3 ? 'hq' : 'fast' }
  }

  try {
    writeFileSync(tmpWav, audioBuffer)

    // Interactive HQ keeps Metal unconditionally — a short, user-blocking decode
    // that is explicitly OUT of batch device policy. Only the long post-meeting
    // batch is admission-controlled against live ASR.
    const isBatch = opts.priority === 'batch'
    // A0 (2026-07-30): CLI --vad on interactive/prompt HQ can drop leading speech
    // (measured: "device just for your awareness"). Keep VAD for meeting batch only.
    const useVad = hqCliVadEnabled(opts.priority)
    const decision: { device: 'metal' | 'cpu'; reason: string; metalEnabled: boolean } = isBatch
      ? (opts.forceCpu
          ? { device: 'cpu', reason: opts.forceCpuReason || 'preempt_retry', metalEnabled: batchHqMetalEnabled() }
          : chooseBatchDevice())
      : { device: 'metal', reason: 'interactive', metalEnabled: batchHqMetalEnabled() }
    const useMetal = decision.device === 'metal'

    const text = await new Promise<string>((resolve, reject) => {
      // Interactive HQ: narrower beam (default 2) for latency. Meeting batch keeps 5.
      // Override: COS_HQ_BEAM_INTERACTIVE=N
      const interactiveBeamRaw = Number.parseInt(process.env.COS_HQ_BEAM_INTERACTIVE || '2', 10)
      const interactiveBeam = Number.isFinite(interactiveBeamRaw) && interactiveBeamRaw >= 1
        ? Math.min(interactiveBeamRaw, 5)
        : 2
      const beam = isBatch ? 5 : interactiveBeam
      const bestOf = beam
      const requestedThreads = Number.isFinite(opts.threads)
        ? Math.max(1, Math.min(16, Math.floor(opts.threads!)))
        : 8
      const args = [
        '-m', modelPath,
        '-f', tmpWav,
        // CPU batch stays at 8 threads so it cannot starve live work of cores.
        '-t', (isBatch && !useMetal) ? String(requestedThreads) : '16',
        '-l', 'en',
        ...(useMetal ? ['-fa'] : ['-ng']),
        '-bs', String(beam),
        '-bo', String(bestOf),
        // The candidate needs native VAD diagnostics for the exact mapping.
        // Ordinary timestamp decoding never enables DTW or live verbose JSON.
        ...(timestampCanary ? [] : ['--no-timestamps', '-np']),
        '--prompt', buildPrompt(context),
      ]
      if (captureWords) {
        args.push('-ojf', '-of', outBase)
      }
      if (useVad) {
        // Batch-only: strips silence windows before decode. Interactive/prompt HQ
        // omits this — VAD was measured dropping real leading speech on compose.
        args.push('--vad', '--vad-model', VAD_MODEL_PATH)
      }
      const useBackgroundTaskPolicy = Boolean(
        isBatch && !useMetal && opts.backgroundCpu
        && process.platform === 'darwin'
        && existsSync('/usr/sbin/taskpolicy'),
      )
      const proc = spawn(
        useBackgroundTaskPolicy ? '/usr/sbin/taskpolicy' : WHISPER_CLI,
        useBackgroundTaskPolicy ? ['-b', WHISPER_CLI, ...args] : args,
        {
        stdio: ['ignore', 'pipe', 'pipe'],
        },
      )
      ownedHqChildren.add(proc)

      // BLOCKER contract: a preempted Metal child is a HARD FAIL. Its stdout
      // and its -ojf JSON are truncated mid-decode, and writing that into a
      // saved meeting is silent transcript corruption — strictly worse than a
      // slow or failed batch. We record the preempt BEFORE the signal lands so
      // the close handler can never mistake a truncated run for a clean exit.
      let preemptedReason: string | null = null
      if (isBatch && useMetal) {
        registerMetalBatchChild(proc, reason => { preemptedReason = reason })
      }

      let stdout = ''
      let stderr = ''
      let aborted = false
      let abortForceKill: ReturnType<typeof setTimeout> | null = null
      const onAbort = (): void => {
        aborted = true
        try { proc.kill('SIGTERM') } catch { /* already exited */ }
        abortForceKill = setTimeout(() => {
          try { proc.kill('SIGKILL') } catch { /* already exited */ }
        }, 2_000)
      }
      if (opts.signal?.aborted) onAbort()
      else opts.signal?.addEventListener('abort', onAbort, { once: true })
      proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
      proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })

      // Timeout scaled to decoder complexity: large-v3 is ~4x slower than
      // turbo per bake-off (0.084x vs 0.024x RTF). 30-40s segments × 4x
      // multiplier × beam-search overhead = ~240s safety ceiling for HQ.
      // Turbo retains the old 60s ceiling.
      const timeoutMs = useLargeV3 ? 240_000 : 60_000
      let timedOut = false
      let forceKill: ReturnType<typeof setTimeout> | null = null
      const timeout = setTimeout(() => {
        timedOut = true
        try { proc.kill('SIGTERM') } catch { /* already exited */ }
        forceKill = setTimeout(() => {
          try { proc.kill('SIGKILL') } catch { /* already exited */ }
        }, 2_000)
      }, timeoutMs)

      proc.on('close', (code) => {
        opts.signal?.removeEventListener('abort', onAbort)
        ownedHqChildren.delete(proc)
        unregisterMetalBatchChild(proc)
        clearTimeout(timeout)
        if (abortForceKill) clearTimeout(abortForceKill)
        if (forceKill) clearTimeout(forceKill)
        // Preempt is checked FIRST and ignores the exit code: SIGTERM often
        // yields a non-zero code, but a race could also let the child exit 0
        // with partial output. Either way the text is discarded.
        if (preemptedReason) {
          reject(new MetalBatchPreemptedError(preemptedReason))
          return
        }
        if (aborted) {
          const error = new Error('Progressive HQ checkpoint aborted')
          error.name = 'AbortError'
          reject(error)
          return
        }
        if (timedOut) {
          reject(new WhisperHqTimeoutError(timeoutMs, useLargeV3 ? 'large-v3' : 'turbo', {
            audioSeconds: wavAudioSeconds(audioBuffer),
            device: decision.device,
            reason: decision.reason,
            threads: (isBatch && !useMetal) ? requestedThreads : 16,
            backgroundQos: useBackgroundTaskPolicy,
            elapsedMs: Date.now() - start,
          }))
          return
        }
        if (code !== 0) {
          reject(new Error(`whisper-cli HQ exit ${code}: ${stderr.trim().slice(0, 200)}`))
          return
        }
        nativeDiagnostics = stderr
        resolve(stdout.trim())
      })

      proc.on('error', (err) => {
        opts.signal?.removeEventListener('abort', onAbort)
        ownedHqChildren.delete(proc)
        unregisterMetalBatchChild(proc)
        clearTimeout(timeout)
        if (abortForceKill) clearTimeout(abortForceKill)
        if (forceKill) clearTimeout(forceKill)
        reject(new Error(`whisper-cli HQ spawn error: ${err.message}`))
      })
    })

    let finalText = text
    let words: WhisperWord[] | undefined
    let spokenWords: WhisperWord[] | undefined
    let speechSpans: Array<[number, number]> | undefined
    if (captureWords) {
      try {
        if (existsSync(jsonPath)) {
          const raw = readFileSync(jsonPath, 'utf8')
          if (timestampCanary && !Array.isArray(JSON.parse(raw)?.transcription)) {
            throw new Error('HQ timestamp candidate returned invalid CLI JSON')
          }
          const parsed = parseWhisperCliFullJson(raw)
          if (timestampCanary || parsed.text) finalText = parsed.text
          const timed = timestampCanary ? remapBatchWords(parsed.words, nativeDiagnostics, useVad) : parsed.words
          words = timed.length > 0
            ? timed.map(w => ({ ...w, word: applyCorrections(w.word) }))
            : []
          // Spoken words stay uncorrected: the resolver joins them and corrects the text once.
          spokenWords = timestampCanary ? remapBatchWords(parsed.spokenWords, nativeDiagnostics, useVad) : parsed.spokenWords
          if (timestampCanary && useVad && parsed.words.length) {
            speechSpans = parseNativeVadTimeline(nativeDiagnostics).map(s => [s.originalStart, s.originalEnd] as [number, number])
          }
        } else if (timestampCanary) {
          throw new Error('HQ timestamp candidate did not produce CLI JSON')
        }
      } catch (err) {
        // Timestamp-mode stdout contains display clocks. Missing mapping/JSON
        // must preserve the prior transcript, never persist that stdout as text.
        if (timestampCanary) throw err
        console.warn(
          `[whisper-hq] Batch word JSON parse failed; keeping text-only polish: ` +
          `${err instanceof Error ? err.message : String(err)}`,
        )
      }
    }

    const corrected = applyCorrections(finalText)
    const elapsed = Date.now() - start
    const modelTag = useLargeV3 ? 'large-v3' : 'turbo'
    console.log(
      `[whisper-hq] Batch transcribed in ${elapsed}ms ` +
      // S1: the audio length makes the real-time factor readable from the log.
      `(${modelTag}${useVad ? '+vad' : ''}${captureWords ? '+words' : ''}, audio=${wavAudioSeconds(audioBuffer).toFixed(1)}s` +
      `${words ? `, ${words.length} words` : ''}` +
      // Device forensics: without these, "why is polish slow today" is
      // unanswerable after the fact.
      `${isBatch ? `, device=${decision.device} reason=${decision.reason} metalEnabled=${decision.metalEnabled}` : ''}): ` +
      `"${corrected.slice(0, 80)}${corrected.length > 80 ? '...' : ''}"`,
    )
    const metadata = useLargeV3
      ? { model: 'large-v3' as const, backend: 'whisper-cli' as const, actualQuality: 'hq' as const }
      : {
          model: 'turbo' as const,
          backend: 'whisper-cli' as const,
          actualQuality: 'fast' as const,
          degradationReason: BATCH_LARGE_V3_ENABLED
            ? 'large_v3_model_missing' as const
            : 'hq_disabled' as const,
        }
    const timing = isBatch ? { timestamps: timestampCanary } : {}
    return words
      ? { text: corrected, words, ...(spokenWords ? { spokenWords } : {}), ...(speechSpans ? { speechSpans } : {}), ...timing, ...metadata }
      : { text: corrected, ...timing, ...metadata }
  } finally {
    try { unlinkSync(tmpWav) } catch { /* cleanup */ }
    if (captureWords) {
      try { unlinkSync(jsonPath) } catch { /* cleanup */ }
    }
  }
}

/** Build prompt with optional previous transcript context for continuity.
 *  Exported (6.83.1) only so tests can assert on the exact decoder prompt. */
export function buildPrompt(context?: string, isQuiet?: boolean): string {
  // During quiet/silence audio, skip vocabulary prompt to reduce decoder bias
  if (isQuiet) return ''
  if (!context || context.length < 10) return getWhisperPrompt()
  // Belt-and-suspenders: strip caption-training-artifact tokens from context
  // before feeding to whisper-server. Primary filter is in transcribe-stream.ts;
  // this catches anything that slipped through (e.g., batch re-transcription path).
  let sanitized = context
    .replace(/[*\[(♪][^*\])♪\n]{1,40}[*\])♪]/g, '')  // *music*, [applause], (laughter), ♪ ♪
    .replace(/\s{2,}/g, ' ')
    .trim()
  // Break the self-reinforcing loop: a brand-URL hallucination that landed in a
  // prior chunk would otherwise feed back through this context and re-seed the
  // next decode. Strip brand URLs from the priming context (output unaffected).
  if (STRIP_BRAND_URLS) sanitized = stripBrandUrls(sanitized)
  // 6.83.1: a correction-only form ("/pricing") came from the corrections pass, not the
  // speaker's audio; the decoder is primed with the spoken form instead (glossary-learn.ts).
  sanitized = decoderSafeContext(sanitized, getWhisperCorrections())
  // Previous transcript helps Whisper maintain proper noun consistency,
  // continue sentences across chunk boundaries, and reduce hallucinations
  return PROMPT_V2 ? `${getWhisperPrompt()} ${sanitized}` : `${getWhisperPrompt()}. ${sanitized}`
}

/**
 * Transcribe via whisper-server (persistent daemon, ~50-100ms).
 *
 * Compact JSON intentionally avoids whisper.cpp's verbose_json language field,
 * which can receive a null C string after VAD returns no speech and crash the
 * native server before an HTTP response exists.
 */
async function transcribeViaServer(
  audioBuffer: Buffer,
  context?: string,
  isQuiet?: boolean,
  promptPolicy: 'full-vocabulary' | 'none' = 'full-vocabulary',
  signal?: AbortSignal,
): Promise<{ text: string; words?: WhisperWord[] }> {
  const formData = new FormData()
  // Convert Buffer to Uint8Array to satisfy Blob's BlobPart type constraint
  const blob = new Blob([new Uint8Array(audioBuffer)], { type: 'audio/wav' })
  formData.append('file', blob, 'recording.wav')
  formData.append('response_format', 'json')
  // Cosmetic preview decodes must not receive decoder bias. Omitting the field
  // (instead of sending an empty string) keeps the wire contract unambiguous
  // and lets diagnostics truthfully report promptPolicy: "none".
  if (promptPolicy === 'full-vocabulary') {
    formData.append('prompt', buildPrompt(context, isQuiet))
  }
  // Anti-hallucination handled by client-side filter + context filtering.
  // Whisper-level entropy/logprob thresholds were too aggressive — silently dropped
  // legitimate speech from quiet sources (laptop speakers through G2 mic).
  formData.append('suppress_non_speech', 'true')  // Suppress special/non-speech tokens (benign)

  const timeoutSignal = AbortSignal.timeout(10_000)
  const response = await fetch(`${WHISPER_SERVER_URL}/inference`, {
    method: 'POST',
    body: formData,
    signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
  })

  if (!response.ok) {
    throw new Error(`whisper-server ${response.status}: ${await response.text()}`)
  }

  const result = await response.json() as WhisperJsonResponse
  if (typeof result.text !== 'string') {
    throw new Error('whisper-server returned invalid compact JSON: missing string text')
  }
  return { text: result.text.trim() }
}

/** Independent local decode for speaker-verified overlapping speech. */
export async function decodeUnpromptedLocal(audio: Buffer): Promise<string> {
  return (await transcribeViaServer(audio, undefined, false, 'none', AbortSignal.timeout(2000))).text
}

/**
 * Transcribe via whisper-cli (spawned per request, ~500-700ms).
 */
async function transcribeViaCLI(audioBuffer: Buffer, context?: string, isQuiet?: boolean): Promise<string> {
  const id = crypto.randomUUID().slice(0, 8)
  const tmpWav = join('/tmp', `cos-whisper-${id}.wav`)

  try {
    writeFileSync(tmpWav, audioBuffer)

    return await new Promise<string>((resolve, reject) => {
      const proc = spawn(WHISPER_CLI, [
        '-m', WHISPER_TURBO_MODEL_PATH,
        '-f', tmpWav,
        '-t', '12',
        '-l', 'en',
        '-fa',
        '--no-timestamps',
        '-np',
        '--prompt', buildPrompt(context, isQuiet),
      ], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })

      let stdout = ''
      let stderr = ''

      proc.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString() })
      proc.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString() })

      const timeout = setTimeout(() => {
        proc.kill('SIGTERM')
        reject(new Error('whisper-cli timeout (20s)'))
      }, 20_000)

      proc.on('close', (code) => {
        clearTimeout(timeout)
        if (code !== 0) {
          reject(new Error(`whisper-cli exit ${code}: ${stderr.trim().slice(0, 200)}`))
          return
        }
        const cleaned = stdout.trim()
        if (!cleaned) {
          reject(new Error('whisper-cli returned empty output'))
          return
        }
        resolve(cleaned)
      })

      proc.on('error', (err) => {
        clearTimeout(timeout)
        reject(new Error(`whisper-cli spawn error: ${err.message}`))
      })
    })
  } finally {
    try { unlinkSync(tmpWav) } catch { /* ignore */ }
  }
}

// Post-processing correction dictionary — deterministic fixes for names Whisper garbles.
// Prompt biasing is probabilistic; regex replacement is guaranteed.
// User-specific corrections loaded from .cos-profile.json "whisper_corrections" field.
function buildCorrections(): Array<[RegExp, string]> {
  const corrections: Array<[RegExp, string]> = []

  // Escape correction keys before interpolation. Names such as "A.C.M.E."
  // are literal vocabulary, never regular-expression programs.
  // 6.83.1: the words of a multi-word key may be split by a run of spaces or tabs, or by one
  // hyphen ("forward-slash  pricing"); never by a line break or a spaced dash (" - ").
  for (const [pattern, replacement] of correctionOrder(getWhisperCorrections())) {
    const escaped = pattern.trim().split(/\s+/).map(part => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(?:[ \\t]+|-)')
    corrections.push([new RegExp(`\\b${escaped}\\b`, 'gi'), replacement])
  }

  return corrections
}

/**
 * The profile's order, except that a key goes ahead of any earlier key whose words it
 * contains (6.83.1): "forward slash build and price" runs before "forward slash build", or
 * the shorter key would cut the longer phrase short. Chains the person relies on
 * ("Myles" then "Miles Ukmya") keep their order, since neither key contains the other.
 */
export function correctionOrder(corrections: Record<string, string>): Array<[string, string]> {
  const norm = (key: string) => ` ${key.trim().toLowerCase().split(/[\s-]+/).join(' ')} `
  const out: Array<[string, string]> = []
  for (const entry of Object.entries(corrections)) {
    const mine = norm(entry[0])
    const at = out.findIndex(([key]) => mine !== norm(key) && mine.includes(norm(key)))
    if (at < 0) out.push(entry)
    else out.splice(at, 0, entry)
  }
  return out
}

let _corrections: Array<[RegExp, string]> | null = null
function getCorrections(): Array<[RegExp, string]> {
  if (!_corrections) _corrections = buildCorrections()
  return _corrections
}

// Exported so non-live surfaces (outbound dictation finalize) can apply the
// same deterministic name corrections. On the live path this still runs inside
// transcribeLocal; exporting it does not change live behavior.
export function applyCorrections(text: string): string {
  let result = text
  for (const [pattern, replacement] of getCorrections()) {
    // A function, so a written form holding "$&" or "$1" is inserted literally (6.83.1).
    result = result.replace(pattern, () => replacement)
  }
  return result
}

/** Null the lazily-built decoder snapshots so the next decode + correction
 *  reload from a freshly-read profile. Call AFTER clearProfileCache() (profile.ts)
 *  on any glossary/profile write — clearProfileCache busts the root JSON cache,
 *  this busts the two derived snapshots that would otherwise re-serve stale
 *  vocabulary/corrections until a server restart. */
export function resetDecoderCaches(): void {
  _whisperPrompt = null
  _corrections = null
}

/**
 * Transcribe audio locally — tries whisper-server first, then OpenAI cloud (via caller).
 *
 * Fallback strategy for REAL-TIME streaming:
 *   server (50ms) → throw → caller falls to OpenAI cloud (1-3s)
 *
 * We intentionally do NOT fall to whisper-cli for real-time because when the server
 * is unhealthy, CLI cold-loads the 1.5GB model from disk = ~11s per chunk (worse than cloud).
 * CLI is reserved for batch/HQ transcription where latency doesn't matter.
 *
 * Circuit breaker: after SERVER_FAILURE_THRESHOLD consecutive server failures,
 * auto-restart the server process in the background and throw immediately so the
 * caller can use cloud while the server recovers (~20s model load).
 */
export async function transcribeLocal(
  audioBuffer: Buffer,
  context?: string,
  isQuiet?: boolean,
  opts?: {
    affectsCircuit?: boolean
    promptPolicy?: 'full-vocabulary' | 'none'
    metalPriority?: 'canonical' | 'preview'
  },
): Promise<{ text: string; backend: 'server' | 'cli'; words?: WhisperWord[] }> {
  const start = Date.now()
  const affectsCircuit = opts?.affectsCircuit !== false

  if (!serverAvailable) {
    await reconcileWhisperServerHealth()
  }

  if (!serverAvailable && (serverStarting || serverRestarting)) {
    throw new Error('whisper-server starting — preserve audio for retry')
  }

  // Try whisper-server first (fastest: ~50-100ms, includes DTW word timestamps)
  if (serverAvailable) {
    const previewLease = opts?.metalPriority === 'preview' ? tryAcquireMetalPreview() : null
    if (opts?.metalPriority === 'preview' && !previewLease) {
      throw new MetalPreviewContendedError()
    }
    const releaseCanonical = opts?.metalPriority === 'preview'
      ? null
      : beginCanonicalMetal('whisper_server')
    try {
      const result = await transcribeViaServer(
        audioBuffer,
        context,
        isQuiet,
        opts?.promptPolicy,
        previewLease?.signal,
      )
      const text = applyCorrections(result.text)
      const words = result.words?.map(w => ({ ...w, word: applyCorrections(w.word) }))
      const elapsed = Date.now() - start
      // Reset circuit breaker on success (skip for peek / non-circuit callers)
      if (affectsCircuit && serverConsecutiveFailures > 0) {
        console.log(`[whisper-local] Server recovered after ${serverConsecutiveFailures} consecutive failure(s)`)
        serverConsecutiveFailures = 0
      }
      // 6.85.0: counts only. Every meeting chunk, dictation and draft passes here, so the text stays out of the log.
      console.log(`[whisper-local] Server transcribed in ${elapsed}ms (${words?.length ?? 0} words, ${text.length} chars)`)
      return { text, backend: 'server', words }
    } catch (err: any) {
      if (previewLease?.signal.aborted) throw new MetalPreviewContendedError()
      if (affectsCircuit) {
        serverConsecutiveFailures++
        const isTimeout = err.message.includes('timeout') || err.message.includes('aborted')
        const isDead = err.message.includes('ECONNREFUSED') || err.message.includes('fetch failed')

        if (isDead) {
          serverAvailable = false
          console.error(`[whisper-local] Server DEAD (ECONNREFUSED) — marked unavailable. Consecutive failures: ${serverConsecutiveFailures}`)
        } else if (isTimeout) {
          // Server process exists but is hung — mark unavailable so we stop trying
          serverAvailable = false
          console.error(`[whisper-local] Server HUNG (timeout) — marked unavailable. Consecutive failures: ${serverConsecutiveFailures}`)
        }

        // Circuit breaker: auto-restart after threshold
        if (serverConsecutiveFailures >= SERVER_FAILURE_THRESHOLD && !serverRestarting) {
          console.error(`[whisper-local] ⚠ CIRCUIT BREAKER OPEN — ${serverConsecutiveFailures} consecutive failures. Auto-restarting server...`)
          // Non-blocking restart in background
          void restartWhisperServer()
        } else if (serverConsecutiveFailures < SERVER_FAILURE_THRESHOLD) {
          console.warn(`[whisper-local] Server failed (${serverConsecutiveFailures}/${SERVER_FAILURE_THRESHOLD} before restart): ${err.message}`)
        }
      } else {
        console.warn(`[whisper-local] Peek/non-circuit server failure (breaker untouched): ${err.message}`)
      }

      // Throw to let caller fall to OpenAI cloud (1-3s) — much faster than CLI cold-start (11s)
      throw new Error(`whisper-server unavailable: ${err.message}`)
    } finally {
      previewLease?.release()
      releaseCanonical?.()
    }
  }

  // Server not available — still count toward circuit breaker so auto-restart can fire.
  // Without this, the counter stalls after the first failure marks serverAvailable=false
  // and subsequent calls never increment, so restart never triggers.
  if (affectsCircuit) {
    serverConsecutiveFailures++
    if (serverConsecutiveFailures >= SERVER_FAILURE_THRESHOLD && !serverRestarting) {
      console.error(`[whisper-local] CIRCUIT BREAKER OPEN — ${serverConsecutiveFailures} consecutive failures (server unavailable). Auto-restarting...`)
      void restartWhisperServer()
    }
  }

  // Throw so the caller applies the configured recovery policy. CLI is
  // intentionally skipped for real-time transcription.
  throw new Error('whisper-server unavailable — apply configured recovery policy')
}

/**
 * Auto-restart whisper-server after circuit breaker triggers.
 * Non-blocking — runs in background while callers preserve audio or apply the
 * explicitly configured fallback policy.
 */
export async function restartWhisperServer(): Promise<WhisperRestartResult> {
  if (serverRestartPromise) return serverRestartPromise

  serverRestarting = true
  serverStartupState = 'preflight'
  serverLastAttemptAt = new Date().toISOString()
  serverLastError = null
  const priorStart = serverStartPromise
  const operation = (async (): Promise<WhisperRestartResult> => {
    try {
      // A restart requested during model load runs immediately after that single
      // start attempt completes, then owns the lifecycle until recovery finishes.
      if (priorStart) {
        try { await priorStart } catch { /* restart performs its own clean recovery */ }
      }

      await killAndReapWhisperProcesses()
      await proveWhisperPortClear()

      console.log('[whisper-local] Restarting whisper-server (model load ~20s)...')
      await startWhisperServerAttempt(true)
      if (!serverAvailable) {
        throw new Error('whisper-server did not become healthy')
      }
      serverConsecutiveFailures = 0
      serverStartupState = 'ready'
      serverLastError = null
      console.log('[whisper-local] Server restarted successfully — circuit breaker CLOSED')
      return { status: 'recovered' }
    } catch (err: any) {
      serverAvailable = false
      // Preserve the existing retry cadence: one failed recovery consumes this
      // breaker cycle, and the next three failed calls may request one new cycle.
      serverConsecutiveFailures = 0
      const message = err?.message ?? String(err)
      serverStartupState = 'failed'
      serverLastError = boundedError(message)
      console.error(`[whisper-local] Server restart error: ${message} — will retry after next 3 failures`)
      return { status: 'failed', error: message }
    }
  })()

  serverRestartPromise = operation
  try {
    return await operation
  } finally {
    if (serverRestartPromise === operation) serverRestartPromise = null
    serverRestarting = false
  }
}
