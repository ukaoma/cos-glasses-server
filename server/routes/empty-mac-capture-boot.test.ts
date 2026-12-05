// 7.0.123, end to end: a stale Mac capture must not hold the Parakeet warm-up off, and an empty one must not live
// forever.
//
// THE INCIDENT (Miles's Mac, public 7.0.122 + Control 0.5.449, mac_54df7e5d). The capture's active-session file held
// 0 system chunks and 0 received indices and had been silent 72 h. Boot restored it (every Mac capture restored,
// however old), the recording-live probe counted it, and `ensurePreviewWarm()` answered `deferred` every minute after
// one failed Parakeet warm-up at 21:06, for 11 hours. Its microphone track held 3 chunks, 2 with words.
//
// Driven against the REAL module in a private data home: importing transcribe-stream runs boot recovery, exactly as
// the server does at listen. The probe is installed through the same function server/index.ts calls. Parakeet itself
// is stubbed (installed, last warm-up failed hours ago): this proves the decision to warm, not the Neural Engine.

import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ENV_KEYS = ['COS_DATA_DIR', 'COS_PROFILE_PATH', 'HOME', 'COS_MAINTENANCE_GATE_PATH', 'COS_API_TOKEN', 'COS_SERVER_GENERATION_ID'] as const
const MOCKED = ['../lib/whisper-local.js', '../lib/audio-enhance.js', '../lib/speaker-embeddings.js', '../lib/vad-silero.js', '../lib/parakeet.js']
const MIN = 60_000
const HOUR = 60 * MIN
const EMPTY = 'mac_54df7e5d-97c7-48b2-83ce-dd5316d369b5'
const SPOKE = 'mac_0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d'
const LIVE = 'mac_11111111-2222-4333-8444-555555555555'
let saved: Partial<Record<(typeof ENV_KEYS)[number], string | undefined>> = {}
let root = ''
let dataDir = ''
let warmParakeet: ReturnType<typeof vi.fn>

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'cos-empty-mac-'))
  dataDir = join(root, 'data')
  mkdirSync(join(root, 'home'), { recursive: true })
  saved = Object.fromEntries(ENV_KEYS.map(key => [key, process.env[key]]))
  process.env.COS_DATA_DIR = dataDir
  process.env.COS_PROFILE_PATH = join(root, 'profile.json')
  process.env.HOME = join(root, 'home')
  process.env.COS_MAINTENANCE_GATE_PATH = join(root, 'gate', 'maintenance-gate.json')
  delete process.env.COS_API_TOKEN
  delete process.env.COS_SERVER_GENERATION_ID
  vi.resetModules()
  vi.doMock('../lib/whisper-local.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../lib/whisper-local.js')>()),
    transcribeLocal: vi.fn().mockResolvedValue({ text: '', words: [], backend: 'mock' }),
  }))
  vi.doMock('../lib/audio-enhance.js', () => ({ enhanceAudio: async (audio: Buffer) => audio }))
  vi.doMock('../lib/speaker-embeddings.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../lib/speaker-embeddings.js')>()),
    identifySpeaker: () => null, isEmbeddingAvailable: () => false,
  }))
  vi.doMock('../lib/vad-silero.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../lib/vad-silero.js')>()),
    trimSilence: vi.fn(), isSileroAvailable: () => false,
  }))
  // Installed, and the last warm-up failed three hours ago (past WARM_RETRY_MS): exactly the state that never retried.
  warmParakeet = vi.fn().mockResolvedValue(true)
  vi.doMock('../lib/parakeet.js', async importOriginal => ({
    ...(await importOriginal<typeof import('../lib/parakeet.js')>()),
    parakeetInstalled: () => ({ installed: true, bytes: 1 }),
    parakeetWarmState: () => ({ state: 'failed', at: Date.now() - 3 * HOUR, error: 'warm decode 1303 ms over the 1000 ms budget' }),
    warmParakeet,
  }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const mod of MOCKED) vi.doUnmock(mod)
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key]
    else process.env[key] = saved[key]
  }
  vi.resetModules()
  rmSync(root, { recursive: true, force: true })
})

function privateDir(...parts: string[]): string {
  const dir = join(dataDir, ...parts)
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  return dir
}

/** The shape 7.0.122 persisted for mac_54df7e5d, plus its durable start registry. */
function seedCapture(id: string, opts: { idleMs: number; receivedIndices?: number[]; micTexts?: string[] }) {
  const now = Date.now()
  const startTime = now - opts.idleMs - 16_000
  writeFileSync(join(privateDir('active-sessions'), `${id}.json`), JSON.stringify({
    sessionId: id, startTime, lastActivityAt: now - opts.idleMs, title: '', chunks: [], chunksIndexed: [],
    receivedIndices: opts.receivedIndices ?? [], asrCompletedIndices: [], emptyCompletions: {},
    maxChunkIndex: (opts.receivedIndices ?? []).at(-1) ?? -1, providerCandidates: {}, chunkLevels: [],
  }), { mode: 0o600 })
  writeFileSync(join(privateDir('mac-recordings'), `${id}.json`), JSON.stringify({
    version: 1, captureId: id, sessionId: id, sourceType: 'mac_system_audio', speakerPolicy: 'high-confidence', startTime,
  }), { mode: 0o600 })
  if (opts.micTexts) {
    writeFileSync(join(privateDir('mac-mic-track'), `${id}.json`), JSON.stringify({
      version: 1, captureId: id, micState: 'on', g2Coverage: [], updatedAt: now - opts.idleMs,
      chunks: opts.micTexts.map((text, index) => ({ index, startMs: index * 6000, durationMs: 6000, text, audioSha256: 'a'.repeat(64), speechSec: text ? 2 : 0, asrProvider: 'mock' })),
    }), { mode: 0o600 })
  }
}

function movedAside(id: string): Array<{ reason: string }> {
  const dir = join(dataDir, 'stale-active-session-files')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter(f => f.startsWith(`${id}.`) && f.endsWith('.reason.json'))
    .map(f => JSON.parse(readFileSync(join(dir, f), 'utf8')))
}

async function boot() {
  const stream = await import('./transcribe-stream.js')
  const stt = await import('../lib/stt-runtime.js')
  // What server/index.ts does at listen (pinned below).
  stream.installRecordingLiveProbe()
  return { stream, stt }
}

describe('boot with a 72 h empty Mac capture (mac_54df7e5d with no microphone audio)', () => {
  it('closes it at boot, keeps its file aside, and Parakeet warms', async () => {
    seedCapture(EMPTY, { idleMs: 72 * HOUR })
    const { stream, stt } = await boot()
    expect(stream.getActiveTranscriptionSessionCount()).toBe(0)
    expect(stream.getTranscriptionSessionLiveness()).toMatchObject({ live: 0, stale: 0 })
    expect(existsSync(join(dataDir, 'active-sessions', `${EMPTY}.json`))).toBe(false)
    expect(movedAside(EMPTY)).toEqual([expect.objectContaining({ reason: 'empty_mac_capture' })])
    expect(stream.isSessionDeleted(EMPTY)).toBe(true)
    expect(stt.ensurePreviewWarm()).toBe('started')
    expect(warmParakeet).toHaveBeenCalledTimes(1)
  })
})

describe('boot with a 72 h Mac capture whose microphone heard words (mac_54df7e5d as it really was)', () => {
  it('keeps it, never counts it as live, and Parakeet still warms', async () => {
    seedCapture(SPOKE, { idleMs: 72 * HOUR, micTexts: ['so the plan for Monday', '', 'send it to Silas'] })
    const { stream, stt } = await boot()
    expect(stream.getActiveTranscriptionSessionCount()).toBe(1)
    expect(stream.getTranscriptionSessionLiveness()).toMatchObject({ live: 0, stale: 1 })
    expect(stream.isTranscriptionRecordingLive()).toBe(false)
    expect(stt.ensurePreviewWarm()).toBe('started')
    expect(warmParakeet).toHaveBeenCalledTimes(1)
    // The sweeper never closes a capture with audio, however long it has been quiet.
    expect(stream.sweepEmptyMacCapturesNow(Date.now() + 24 * HOUR)).toEqual([])
    expect(stream.getActiveTranscriptionSessionCount()).toBe(1)
    expect(movedAside(SPOKE)).toEqual([])
  })
})

describe('a live recording still holds the warm-up', () => {
  it('defers while a capture is receiving audio', async () => {
    seedCapture(LIVE, { idleMs: 5_000, receivedIndices: [0] })
    const { stream, stt } = await boot()
    expect(stream.isTranscriptionRecordingLive()).toBe(true)
    expect(stt.ensurePreviewWarm()).toBe('deferred')
    expect(warmParakeet).not.toHaveBeenCalled()
  })
})

describe('an empty Mac capture found at boot below the 4 h retention', () => {
  it('is restored for Control, then the minute sweeper closes it a full quiet window after boot', async () => {
    seedCapture(EMPTY, { idleMs: 1 * HOUR })
    const { stream, stt } = await boot()
    expect(stream.getActiveTranscriptionSessionCount()).toBe(1)
    expect(stream.isTranscriptionRecordingLive()).toBe(false)
    expect(stt.ensurePreviewWarm()).toBe('started')
    // Inside the window after boot: Control may still deliver its first chunk.
    expect(stream.sweepEmptyMacCapturesNow(Date.now() + 10 * MIN)).toEqual([])
    expect(stream.getActiveTranscriptionSessionCount()).toBe(1)
    expect(stream.sweepEmptyMacCapturesNow(Date.now() + 31 * MIN)).toEqual([EMPTY])
    expect(stream.getActiveTranscriptionSessionCount()).toBe(0)
    expect(existsSync(join(dataDir, 'active-sessions', `${EMPTY}.json`))).toBe(false)
    expect(movedAside(EMPTY)).toEqual([expect.objectContaining({ reason: 'empty_mac_capture' })])
    expect(stream.isSessionDeleted(EMPTY)).toBe(true)
  })
})

describe('discard of a Mac capture that received nothing', () => {
  it('accepts receivedCount 0 when nothing was heard', async () => {
    seedCapture(EMPTY, { idleMs: 1 * HOUR })
    const { stream } = await boot()
    const result = await stream.discardSilentMacCapture(EMPTY)
    expect(result).toMatchObject({ ok: true, receivedCount: 0 })
    expect(stream.getActiveTranscriptionSessionCount()).toBe(0)
  })
  it('still refuses when the microphone heard words, even at receivedCount 0', async () => {
    seedCapture(SPOKE, { idleMs: 1 * HOUR, micTexts: ['send it to Silas'] })
    const { stream } = await boot()
    expect(await stream.discardSilentMacCapture(SPOKE)).toMatchObject({ ok: false, reason: 'has_speech', receivedCount: 0 })
    expect(stream.getActiveTranscriptionSessionCount()).toBe(1)
  })
})

describe('server/index.ts wiring', () => {
  const index = readFileSync(resolve(__dirname, '../index.ts'), 'utf8')
  it('installs the live-only probe and gates the Parakeet install on live sessions, never the raw count', () => {
    expect(index.match(/installRecordingLiveProbe\(\)/g)).toHaveLength(1)
    expect(index).toContain('createSttSettingsRouter({ recordingLive: () => isTranscriptionRecordingLive() })')
    expect(index).not.toMatch(/setRecordingLiveProbe\(/)
    expect(index).not.toMatch(/recordingLive:\s*\(\)\s*=>\s*getActiveTranscriptionSessionCount/)
  })
  it('runs the empty-capture sweep from the minute interval (it cannot run from a test without the timer)', () => {
    const stream = readFileSync(resolve(__dirname, 'transcribe-stream.ts'), 'utf8')
    expect(stream.match(/^\s+sweepEmptyMacCapturesNow\(Date\.now\(\)\)$/gm)).toHaveLength(1)
  })
})
