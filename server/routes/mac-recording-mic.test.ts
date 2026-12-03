/** 7.0.119: the Mac recording's microphone track, through the real routes (lib/mac-mic-track.ts).
 * System playback alone does not record local speech. */
import express from 'express'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { wavOf } from '../lib/__fixtures__/nemotron-helpers.js'
import type { Server } from 'node:http'

let root: string, server: Server, base: string
let stream: typeof import('./transcribe-stream.js')
const background: Promise<void>[] = []
let batch: any = { transcriptionQuality: 'streaming' }
const seenByPass: string[] = []
const id = 'mac_abcdef01-2345-6789-abcd-0123456789ab'
const START = 1700000000000
const SYSTEM_TEXT = 'We reviewed the launch plan and agreed on a decision.'
const MIC_TEXT = 'I think the freemium tier should stay separate from payments.'
// The fake ASR names its input by the first sample: 300 is the microphone, anything else the remote side.
const SYSTEM_WAV = () => wavOf(6, () => 400)
const MIC_WAV = (v = 300) => wavOf(6, () => v)

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'cos-mac-mic-')); process.env.COS_DATA_DIR = root; vi.resetModules(); batch = { transcriptionQuality: 'streaming' }; seenByPass.length = 0
  vi.doMock('../lib/server-instance-id.js', () => ({ getServerInstanceId: () => 'server-mac' }))
  vi.doMock('../lib/whisper-local.js', () => ({
    transcribeLocal: vi.fn(async (audio: Buffer) => ({ text: audio.readInt16LE(44) === 300 ? MIC_TEXT : SYSTEM_TEXT, backend: 'server' })),
    applyCorrections: (s: string) => s,
  }))
  vi.doMock('../lib/speaker-embeddings.js', async original => ({ ...await original<typeof import('../lib/speaker-embeddings.js')>(), AUTO_ENROLL_CANDIDATE_SIMILARITY: 0.72, AUTO_ENROLL_THRESHOLD: 0.88, identifySpeaker: vi.fn((_audio: Buffer, _attendees: string[] | undefined, options?: { event?: string }) => options?.event === 'mac-microphone' ? { speaker: 'MU', similarity: 0.92 } : null), extractEmbedding: vi.fn(() => new Float32Array([1, 0])), isEmbeddingAvailable: () => true, autoEnroll: vi.fn(), getEmbeddingCount: () => 0 }))
  vi.doMock('../lib/profile.js', () => ({ loadProfileObject: () => ({}), getDomainKeywords: () => ({}), getVocabulary: () => [], getOwnerName: () => 'COS', getOwnerSpeakerLabel: () => 'MU', getWhisperCorrections: () => '' }))
  vi.doMock('../lib/vad-silero.js', () => ({ isSileroAvailable: () => false, measureSpeechSeconds: () => null, trimSilence: vi.fn() }))
  vi.doMock('../lib/stt-live.js', async original => ({ ...await original<typeof import('../lib/stt-live.js')>(), decideQuiet: () => ({ isQuiet: false, rms: 400, speechSec: 3, gate: 'rms' }), asrFrontEnd: async (b: Buffer) => b }))
  vi.doMock('../lib/nemotron-live.js', async original => ({ ...await original<typeof import('../lib/nemotron-live.js')>(), nemotronLive: { diarize: vi.fn(async () => ({ ok: false, reason: 'embedding_requested' })), record: vi.fn(), snapshot: () => ({}) } }))
  vi.doMock('../lib/meeting-summary-persistence.js', () => ({ enrichStandaloneMeeting: vi.fn(async () => {}) }))
  stream = await import('./transcribe-stream.js'); const app = express(); app.use(express.json()); app.use('/api', stream.transcribeStreamRouter)
  const { createMeetingRouter } = await import('./meeting.js')
  app.use('/api', createMeetingRouter({ runBatch: async () => batch, finalDiarize: vi.fn(async (o: { meetingPath: string }) => { seenByPass.push(readFileSync(o.meetingPath, 'utf8')); return { applied: false, reason: 'test' } as any }), scheduleBackground: task => { background.push(task) }, emit: vi.fn() }))
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) }); base = 'http://127.0.0.1:' + (server.address() as { port: number }).port + '/api'
})
afterEach(async () => {
  await Promise.allSettled(background.splice(0)); await new Promise<void>(resolve => server?.listening ? server.close(() => resolve()) : resolve()); vi.resetModules()
  for (const mod of ['server-instance-id', 'whisper-local', 'speaker-embeddings', 'profile', 'vad-silero', 'stt-live', 'nemotron-live', 'meeting-summary-persistence']) vi.doUnmock('../lib/' + mod + '.js')
  delete process.env.COS_DATA_DIR; rmSync(root, { recursive: true, force: true })
})
async function call(path: string, body?: unknown, pin = 'server-mac') {
  const headers: Record<string, string> = {}; if (pin) headers['X-COS-Server-Instance'] = pin
  if (body !== undefined) headers['Content-Type'] = Buffer.isBuffer(body) ? 'audio/wav' : 'application/json'
  const response = await fetch(base + path, { method: body === undefined ? 'GET' : 'POST', headers, body: body === undefined ? undefined : Buffer.isBuffer(body) ? new Uint8Array(body).buffer : JSON.stringify(body) })
  return { status: response.status, json: await response.json() as any }
}
const start = (extra: Record<string, unknown> = {}) => call('/mac-recording/start', { captureId: id, startTime: START, sourceType: 'mac_system_audio', ...extra })
const system = (index: number, end: number) => call(`/mac-recording/${id}/chunks?chunkIndex=${index}&elapsed=${end}`, SYSTEM_WAV())
const mic = (index: number, end: number, wav = MIC_WAV()) => call(`/mac-recording/${id}/mic-chunks?chunkIndex=${index}&elapsed=${end}`, wav)
async function saved(body: Record<string, unknown>) {
  const result = await call('/meeting/save', { sessionId: id, domain: 'personal', ...body })
  expect(result.status, JSON.stringify(result.json)).toBe(200)
  await Promise.allSettled(background.splice(0))
  const md = readFileSync(join(root, result.json.filepath), 'utf8')
  const sidecar = JSON.parse(readFileSync(join(root, result.json.filepath.replace(/\.md$/, '.g2-chunks.json')), 'utf8'))
  return { md, sidecar, transcript: md.split('## Transcript\n\n')[1] ?? '' }
}

it('advertises the microphone track and keeps its chunks out of the system track', async () => {
  expect((await call('/mac-recording/capabilities')).json).toMatchObject({ available: true, micTrack: true })
  expect((await start({ micState: 'on' })).status).toBe(200)
  expect((await system(0, 6000)).status).toBe(200)
  const heard = await mic(0, 8000)
  expect(heard.status).toBe(200)
  expect(heard.json).toMatchObject({ sessionId: id, track: 'mic', chunkIndex: 0, serverInstanceId: 'server-mac', asrCompleted: true, canonical: true, text: MIC_TEXT, speaker: 'MU', elapsed: 2000, replayed: false })
  // Its own WAV name and its own record; the system track's index space is untouched.
  expect(existsSync(join(root, 'session-audio', id, 'mic_0000.wav'))).toBe(true)
  expect(stream.getSessionChunks(id)).toHaveLength(1)
  expect(stream.getSessionChunks(id)?.[0]).toMatchObject({ speaker: 'Ext', text: SYSTEM_TEXT })
  // A replay answers from the record; other audio at the same index is refused.
  expect((await mic(0, 8000)).json).toMatchObject({ replayed: true, text: MIC_TEXT })
  expect((await mic(0, 8000, MIC_WAV(301))).json.reason).toBe('mac_mic_chunk_conflict')
  // The system transport refuses nothing new, and the mic route keeps the Mac pin.
  expect((await call(`/mac-recording/${id}/mic-chunks?chunkIndex=1&elapsed=14000`, MIC_WAV(), '')).json.reason).toBe('server_identity_pin_required')
  expect((await call(`/mac-recording/${id}/mic-chunks?chunkIndex=1&elapsed=1`, MIC_WAV())).json.reason).toBe('invalid_elapsed')
})

it.each([
  { matches: ['Avery', 'Avery', 'Avery'], expected: 'Avery' },
  { matches: ['Avery', 'Avery', 'Morgan'], expected: 'Mac microphone' },
  { matches: ['Ext'], expected: 'Mac microphone' },
])('retains the speaker decision through replay and finalization: $matches', async ({ matches, expected }) => {
  await start({ micState: 'on' })
  await system(0, 6000)
  const { identifySpeaker } = await import('../lib/speaker-embeddings.js')
  const identify = vi.mocked(identifySpeaker)
  for (const speaker of matches) identify.mockReturnValueOnce({ speaker, similarity: 0.93 })
  expect((await mic(0, 8000)).json.speaker).toBe(expected)
  const calls = identify.mock.calls.length
  expect((await mic(0, 8000)).json.speaker).toBe(expected)
  expect(identify.mock.calls).toHaveLength(calls)
  const { transcript, sidecar } = await saved({ expectedChunkCount: 1, expectedMicChunkCount: 1, micState: 'on' })
  expect(transcript.trim().split('\n')).toContain(`[${expected}]: ${MIC_TEXT}`)
  expect(sidecar.speakers).toEqual(expected === 'Avery' ? ['Avery'] : [])
})

it('preserves speech with an unverified speaker when the best profile is below the naming threshold', async () => {
  await start({ micState: 'on' })
  const { identifySpeaker } = await import('../lib/speaker-embeddings.js')
  vi.mocked(identifySpeaker).mockReturnValueOnce({ speaker: 'MU', similarity: 0.54 })
  expect((await mic(0, 6000)).json).toMatchObject({ canonical: true, text: MIC_TEXT, speaker: 'Mac microphone' })
  const { transcript, sidecar } = await saved({ expectedChunkCount: 0, expectedMicChunkCount: 1, micState: 'on' })
  expect(transcript.trim()).toBe(`[Mac microphone]: ${MIC_TEXT}`)
  expect(sidecar.speakers).toEqual([])
})

it('keeps an independently verified microphone name in the live receipt, replay, and saved transcript', async () => {
  const { identifySpeaker } = await import('../lib/speaker-embeddings.js')
  vi.mocked(identifySpeaker).mockReturnValue(null)
  const fallback = vi.spyOn(await import('../lib/mac-mic-owner.js'), 'verifyMacMicOwner').mockResolvedValue('COS')
  try {
    await start({ micState: 'on' })
    await system(0, 6000)
    expect(fallback).not.toHaveBeenCalled()
    expect((await mic(0, 12000)).json).toMatchObject({ speaker: 'COS', text: MIC_TEXT, replayed: false })
    expect((await mic(0, 12000)).json).toMatchObject({ speaker: 'COS', replayed: true })
    expect(fallback).toHaveBeenCalledTimes(1)
    const { transcript, md } = await saved({ expectedChunkCount: 1, expectedMicChunkCount: 1, micState: 'on' })
    expect(transcript.split('\n').filter(line => line.includes(MIC_TEXT))).toEqual([`[COS]: ${MIC_TEXT}`])
    expect(md).toContain('You (Mac microphone) and other participants')
  } finally { fallback.mockRestore() }
})

it('opens the saved Mac speaker review at the completed revision without a client request', async () => {
  const { getVoiceSuggestionRunner } = await import('../lib/mac-voice-suggestions.js')
  const startReview = vi.spyOn(getVoiceSuggestionRunner(), 'start')
  await start({ micState: 'on' })
  await system(0, 6000)
  await mic(0, 8000)
  expect(startReview).not.toHaveBeenCalled()
  await saved({ expectedChunkCount: 1, expectedMicChunkCount: 1, micState: 'on' })
  await vi.waitFor(() => expect(startReview).toHaveBeenCalledTimes(1))
  const [request] = startReview.mock.calls[0]
  expect(request.sessionId).toBe(id)
  expect(request.sourceRevision).toMatch(/^[a-f0-9]{64}$/)
  expect(request.block()).toBeNull()
})

it('refuses a microphone chunk for a capture that was never started', async () => {
  expect((await mic(0, 6000)).json.reason).toBe('mac_capture_not_started')
})

it('saves the local speaker under MU, in time order between the remote lines, and says so in the header', async () => {
  await start({ micState: 'on' })
  await system(0, 6000); await mic(0, 8000); await system(1, 12000)
  expect((await call('/meeting/save', { sessionId: id, expectedChunkCount: 2, expectedMicChunkCount: 2 })).json.reason).toBe('mac_mic_chunks_missing')
  const { md, sidecar, transcript } = await saved({ expectedChunkCount: 2, expectedMicChunkCount: 1, micState: 'on' })
  expect(md).toContain('| **Captured voices** | You (Mac microphone) and other participants |')
  expect(md).not.toContain('Other participants only')
  expect(transcript.trim().split('\n')).toEqual([`[Ext]: ${SYSTEM_TEXT}`, `[MU]: ${MIC_TEXT}`, `[Ext]: ${SYSTEM_TEXT}`])
  expect(sidecar.speakers).toContain('MU')
  // HQ was rejected (streaming kept): the relabel pass still read the system track alone, and the mic line came back.
  expect(seenByPass).toHaveLength(1)
  expect(seenByPass[0]).not.toContain('[MU]')
  expect(sidecar.micTrack).toMatchObject({ micState: 'on', ownerLabel: 'MU', lines: [{ startMs: 2000, line: `[MU]: ${MIC_TEXT}` }] })
  // The system track stays exactly what diarization and HQ index one to one.
  expect(sidecar.chunkEntries.map((e: any) => e.chunk.speaker)).toEqual(['Ext', 'Ext'])
  // The HQ quality gate compares against the system track alone.
  expect(sidecar.streamingWordCount).toBe(2 * (SYSTEM_TEXT.split(/\s+/).length + 1)) // two "[Ext]:" lines
})

it('says the microphone was not allowed, and an older Control with no track keeps the old row', async () => {
  await start({ micState: 'denied', micReason: 'Microphone access is off for COS Control.' })
  await system(0, 6000)
  const denied = await saved({ expectedChunkCount: 1, micState: 'denied' })
  expect(denied.md).toContain('| **Captured voices** | Other participants only (microphone not allowed) |')
  expect(denied.sidecar.micTrack).toMatchObject({ micState: 'denied', micReason: 'Microphone access is off for COS Control.' })
})

it('keeps the pre-7.0.119 header when the Control sends no microphone state', async () => {
  await start(); await system(0, 6000)
  const old = await saved({ expectedChunkCount: 1 })
  expect(old.md).toContain('| **Captured voices** | Other participants only |')
  expect(old.sidecar.micTrack).toBeUndefined()
})

it('yields to a live G2 and covers again from the moment the glasses drop', async () => {
  await start({ micState: 'on' })
  // A G2 chunk sealed at 8 s covers 2 s to 8 s of the meeting: the wearer's voice is already in the G2 recording.
  const g2 = await call(`/transcribe-stream?sessionId=meeting_1700000000000_ab12&chunkIndex=0&elapsed=8000&startTime=${START}&speaker=MU`, wavOf(6, () => 500))
  expect(g2.status).toBe(200)
  await system(0, 6000); await system(1, 12000); await system(2, 18000)
  await mic(0, 8000)                 // 2 s to 8 s: the G2 had it
  await mic(1, 14000)                // 8 s to 14 s: the glasses died, nothing from them
  const { md, sidecar, transcript } = await saved({ expectedChunkCount: 3, expectedMicChunkCount: 2, micState: 'on' })
  expect(sidecar.micTrack.g2Coverage).toEqual([[START + 2000, START + 8000]])
  expect(sidecar.micTrack.lines).toEqual([{ startMs: 8000, line: `[MU]: ${MIC_TEXT}` }])
  expect(transcript.trim().split('\n').filter(l => l.startsWith('[MU]'))).toHaveLength(1)
  expect(md).toContain('| **Captured voices** | You (Mac microphone) and other participants |')
})

it('names the G2 in the header when every microphone line yielded to it', async () => {
  await start({ micState: 'on' })
  await call(`/transcribe-stream?sessionId=meeting_1700000000000_ab12&chunkIndex=0&elapsed=8000&startTime=${START}&speaker=MU`, wavOf(6, () => 500))
  await system(0, 6000); await mic(0, 8000)
  const { md, transcript } = await saved({ expectedChunkCount: 1, expectedMicChunkCount: 1 })
  expect(transcript).not.toContain('[MU]')
  expect(md).toContain('| **Captured voices** | Other participants (microphone audio overlapped the G2 recording) |')
})

it('leaves out a microphone line that is the speakers echoing the remote side', async () => {
  await start({ micState: 'on' })
  await system(0, 6000)
  const whisper = await import('../lib/whisper-local.js')
  vi.mocked(whisper.transcribeLocal).mockResolvedValueOnce({ text: SYSTEM_TEXT, backend: 'server' } as any)
  await mic(0, 7000)
  const { md, transcript } = await saved({ expectedChunkCount: 1, expectedMicChunkCount: 1 })
  expect(transcript).not.toContain('[MU]')
  expect(md).toContain('| **Captured voices** | Other participants (no separate microphone speech retained) |')
})

it('saves a call only the person at the Mac spoke in, and never discards it as silent', async () => {
  await start({ micState: 'on' })
  const whisper = await import('../lib/whisper-local.js')
  vi.mocked(whisper.transcribeLocal).mockResolvedValueOnce({ text: '', backend: 'server' } as any)
  expect((await system(0, 6000)).json).toMatchObject({ canonical: false })
  await mic(0, 6000)
  expect((await stream.discardSilentMacCapture(id, { now: Date.now() + 10 * 60_000, dryRun: true })).reason).toBe('has_speech')
  const { transcript } = await saved({ expectedChunkCount: 1, expectedMicChunkCount: 1 })
  expect(transcript.trim()).toBe(`[MU]: ${MIC_TEXT}`)
})

it('the HQ and diarization passes read the system track alone, and the mic line returns after the HQ rewrite', async () => {
  await start({ micState: 'on' })
  await system(0, 6000); await mic(0, 8000); await system(1, 12000)
  batch = { transcriptionQuality: 'batch', batchTranscript: `[Voice 1]: ${SYSTEM_TEXT}\n[Voice 2]: ${SYSTEM_TEXT}` }
  const { transcript } = await saved({ expectedChunkCount: 2, expectedMicChunkCount: 1, micState: 'on' })
  expect(seenByPass).toHaveLength(1)
  expect(seenByPass[0]).not.toContain('[MU]')
  expect(transcript.trim().split('\n')).toEqual([`[Voice 1]: ${SYSTEM_TEXT}`, `[MU]: ${MIC_TEXT}`, `[Voice 2]: ${SYSTEM_TEXT}`])
})

it('saves acknowledged microphone audio when playback never starts', async () => {
  await start({ micState: 'on' })
  const save = (micCount: number) => call('/meeting/save', { sessionId: id, expectedChunkCount: 0, expectedMicChunkCount: micCount })
  expect((await save(0)).json.reason).toBe('mac_chunk_count_required')
  expect((await save(1)).json.reason).toBe('mac_mic_chunks_missing')
  expect((await mic(0, 8000)).status).toBe(200)
  const { sidecar, transcript } = await saved({ expectedChunkCount: 0, expectedMicChunkCount: 1 })
  expect(transcript).toContain(MIC_TEXT)
  expect(sidecar.durationMs).toBe(8000)
})

it('rejects a mic-only save that omits delivered playback', async () => {
  await start({ micState: 'on' })
  await mic(0, 6000); await system(0, 6000)
  expect((await call('/meeting/save', { sessionId: id, expectedChunkCount: 0, expectedMicChunkCount: 1 })).json.reason).toBe('mac_capture_incomplete')
})

it.each([true, false])('preserves the local sentence when playback arrives first=%s', async playbackFirst => {
  const local = 'I can hear you.'
  const external = 'This is our station identification.'
  const wordClocks = (text: string, offset: number) => text.split(' ').map((word, index) => ({
    word, start: offset + 0.2 * index, end: offset + 0.2 * (index + 1), probability: 1,
  }))
  const { transcribeLocal } = await import('../lib/whisper-local.js')
  vi.mocked(transcribeLocal).mockImplementation(async audio => {
    if (audio.readInt16LE(44) === 0) return { text: '', backend: 'server' } as Awaited<ReturnType<typeof transcribeLocal>>
    const isMic = audio.readInt16LE(44) === 300
    return {
      text: isMic ? local + ' ' + external : external,
      words: isMic ? [...wordClocks(local, 0.2), ...wordClocks(external, 4.2)] : wordClocks(external, 4),
      backend: 'server',
    } as Awaited<ReturnType<typeof transcribeLocal>>
  })
  await start({ micState: 'on' })
  // Playback starts six seconds after the microphone, as it can after a quiet period.
  expect((await mic(0, 6000, MIC_WAV(0))).status).toBe(200)
  if (playbackFirst) await system(0, 12000)
  const live = await mic(1, 12000)
  expect(live.json.text).toBe(playbackFirst ? local : local + ' ' + external)
  if (!playbackFirst) await system(0, 12000)
  const { transcript } = await saved({ expectedChunkCount: 1, expectedMicChunkCount: 2, micState: 'on' })
  expect(transcript.split(local)).toHaveLength(2)
  expect(transcript.split(external)).toHaveLength(2)
  expect(transcript).toContain('[Ext]: ' + external)
})
