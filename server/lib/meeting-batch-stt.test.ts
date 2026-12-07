import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { IndexedTranscriptChunk } from '../routes/transcribe-stream.js'

let dir = ''
let M: typeof import('./meeting-batch-transcribe.js')

function wav(): Buffer {
  const pcm = Buffer.alloc(3200)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.length, 4); h.write('WAVE', 8); h.write('fmt ', 12); h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(16_000, 24); h.writeUInt32LE(32_000, 28); h.writeUInt16LE(2, 32)
  h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([h, pcm])
}

const entries: IndexedTranscriptChunk[] = [0, 6_000].map((elapsed, chunkIndex) => ({ chunkIndex, chunk: { text: `c${chunkIndex}`, speaker: 'MU', elapsed, similarity: 1 } as any }))
const segment = { startChunkIdx: 0, endChunkIdx: 1, startElapsed: 0, endElapsed: 6_000, speakers: ['MU'] }
const words = (text: string, at = 0) => text.split(' ').map((word, i) => ({ word, start: at + i * 0.4, end: at + i * 0.4 + 0.3, probability: 0.9 }))

function deps(over: Partial<import('./meeting-batch-transcribe.js').HqDecodeDeps> = {}) {
  const calls: string[] = []
  const d = {
    whisper: vi.fn(async (_wav: Buffer, _ctx: string | undefined, opts: any) => {
      calls.push(`whisper:${opts.timestamps ? 'ts' : 'legacy'}`)
      return { text: 'we should ship', words: words('we should ship'), spokenWords: words('we should ship'), timestamps: !!opts.timestamps,
        ...(opts.timestamps ? { speechSpans: [[0, 10]] } : {}), model: 'large-v3', backend: 'whisper-cli', actualQuality: 'hq' } as any
    }),
    parakeet: vi.fn(async (_wav: Buffer, opts: any) => {
      calls.push(`parakeet:${opts.model}:${opts.lane}:${opts.timeoutMs}`)
      return { model: opts.model, text: 'we should ship the build Friday', words: words('we should ship the build Friday'), processingSec: 0.1, wallMs: 100 }
    }),
    frontEnd: vi.fn(async (audio: Buffer, fe: string) => { calls.push(`fe:${fe}`); return audio }),
    vocabulary: () => [],
    speechSeconds: () => 3,
    ...over,
  }
  return { d, calls }
}

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cos-batch-stt-'))
  process.env.COS_DATA_DIR = join(dir, 'data')
  delete process.env.COS_BATCH_HQ_TIMESTAMPS
  for (const i of [0, 1]) writeFileSync(join(dir, `chunk_000${i}.wav`), wav())
  vi.resetModules()
  M = await import('./meeting-batch-transcribe.js')
})
afterEach(() => { delete process.env.COS_DATA_DIR; rmSync(dir, { recursive: true, force: true }) })

const plan = (over: Partial<import('./meeting-batch-transcribe.js').HqJobPlan> = {}): import('./meeting-batch-transcribe.js').HqJobPlan => ({ engine: 'large-v3', secondOpinion: 'parakeet-ultra', resolver: true, frontEnd: 'highpass', ...over })

describe('meeting HQ under the STT plan (6.72.0)', () => {
  it('large-v3 with timestamps, Parakeet second opinion on the same audio, resolver fills the gap', async () => {
    const { d, calls } = deps()
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ secondOpinion: 'parakeet-ultra' }), d)
    expect(calls).toEqual(['fe:highpass', 'whisper:ts', `parakeet:parakeet-ultra:batch:${M.PARAKEET_FIRST_WINDOW_TIMEOUT_MS}`])
    expect((d.parakeet as any).mock.calls[0][0]).toBe((d.whisper as any).mock.calls[0][0])
    expect(r.text).toBe('we should ship the build Friday')
    expect(r.words.map(w => w.word)).toEqual(['we', 'should', 'ship', 'the', 'build', 'Friday'])
    expect(r.speakerWords).toHaveLength(6)
    expect(r.stt).toMatchObject({ engine: 'large-v3', requestedEngine: 'large-v3', frontEnd: 'highpass', timestamps: true,
      primary: { engine: 'large-v3', text: 'we should ship' }, secondOpinion: { engine: 'parakeet-ultra', text: 'we should ship the build Friday' },
      resolver: { enabled: true, applied: true, wordsFromSecond: 3 } })
    expect(r.stt!.disagreements).toEqual([expect.objectContaining({ kind: 'second_only', taken: 'second', reason: 'gap_fill' })])
  })

  it('resolver off keeps the primary text but still saves both hypotheses and the disagreements', async () => {
    const { d } = deps()
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ resolver: false }), d)
    expect(r.text).toBe('we should ship')
    expect(r.stt).toMatchObject({ resolver: { enabled: false, applied: false, wordsFromSecond: 0 }, secondOpinion: { text: 'we should ship the build Friday' } })
    expect(r.stt!.disagreements[0]).toMatchObject({ taken: 'primary' })
  })

  it('a legacy (untimed) primary never has its words changed by the resolver', async () => {
    const { d, calls } = deps()
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ engine: 'large-v3-legacy' }), d)
    expect(calls[1]).toBe('whisper:legacy')
    expect(r.text).toBe('we should ship')
    expect(r.stt!.resolver.applied).toBe(false)
    expect(r.stt!.disagreements.length).toBe(1)
  })

  it('a failed second opinion leaves the primary exactly as heard', async () => {
    const { d } = deps({ parakeet: vi.fn(async () => { throw new Error('timeout') }) })
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan(), d)
    expect(r.text).toBe('we should ship')
    expect(r.stt!.secondOpinion).toMatchObject({ engine: 'parakeet-ultra', text: '', error: expect.stringContaining('timeout') })
    expect(r.stt!.disagreements).toEqual([])
  })

  it('a failed Parakeet primary falls back to Large-v3 for that window and says why', async () => {
    const { d, calls } = deps({ parakeet: vi.fn(async () => { throw new Error('cli exit 1') }) })
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ engine: 'parakeet-ultra', secondOpinion: 'large-v3' }), d)
    expect(calls).toContain('whisper:ts')
    expect(r.stt).toMatchObject({ engine: 'large-v3', requestedEngine: 'parakeet-ultra', fallbackReason: expect.stringContaining('parakeet_failed') })
    expect(r.stt!.secondOpinion).toBeUndefined() // the fallback is Whisper, so a Whisper second opinion would only repeat it
    expect(r.text).toBe('we should ship')
  })

  it('Parakeet primary: its words, no overlap strip, Large-v3 second opinion with a later shorter deadline', async () => {
    const { d, calls } = deps()
    const two = [segment, { ...segment, startChunkIdx: 1, endChunkIdx: 1 }]
    const out = await M.transcribeSegments(dir, two, entries, undefined, plan({ engine: 'parakeet-ultra', secondOpinion: 'large-v3' }), d)
    expect(out[0].stt).toMatchObject({ engine: 'parakeet-ultra', secondOpinion: { engine: 'large-v3' } })
    expect(out[0].text).toBe('we should ship the build Friday')
    expect(calls.filter(c => c.startsWith('parakeet'))).toEqual([
      `parakeet:parakeet-ultra:batch:${M.PARAKEET_FIRST_WINDOW_TIMEOUT_MS}`, `parakeet:parakeet-ultra:batch:${M.PARAKEET_WINDOW_TIMEOUT_MS}`])
  })

  it('second opinion off: one engine, no second decode, front end follows the plan', async () => {
    const { d, calls } = deps()
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ secondOpinion: 'off', frontEnd: 'full' }), d)
    expect(calls).toEqual(['fe:full', 'whisper:ts'])
    expect(r.stt!.secondOpinion).toBeUndefined()
  })

  it('the plan is frozen per job: a settings change mid-job does not switch engines', async () => {
    let n = 0
    const { d, calls } = deps({ frontEnd: vi.fn(async (audio: Buffer, fe: string) => {
      calls.push(`fe:${fe}`)
      if (n++ === 0) writeFileSync(join(dir, 'data', 'stt-settings.json'), JSON.stringify({ hq: 'large-v3-legacy', frontEnd: 'full', secondOpinion: 'off' }))
      return audio
    }) })
    const two = [segment, { ...segment, startChunkIdx: 1, endChunkIdx: 1 }]
    await M.transcribeSegments(dir, two, entries, undefined, plan(), d)
    expect(calls.filter(c => c.startsWith('fe:'))).toEqual(['fe:highpass', 'fe:highpass'])
    expect(calls.filter(c => c.startsWith('whisper'))).toEqual(['whisper:ts', 'whisper:ts'])
    expect(calls.filter(c => c.startsWith('parakeet'))).toHaveLength(2)
  })

  it('the job plan follows the stored settings and what is installed', async () => {
    writeFileSync(join(dir, 'data', 'stt-settings.json'), JSON.stringify({ hq: 'large-v3', secondOpinion: 'parakeet-ultra', resolver: true, frontEnd: 'full' }))
    // Parakeet is not installed in this data dir, so the planned second opinion is off.
    expect(M.currentHqJobPlan()).toEqual({ engine: 'large-v3', secondOpinion: 'off', resolver: false, frontEnd: 'full' })
  })

  it('summarizes the plan and the disagreements for the sidecar', async () => {
    const { d } = deps()
    const out = await M.transcribeSegments(dir, [segment], entries, undefined, plan(), d)
    expect(M.summarizeStt(plan(), out, 2)).toMatchObject({ plan: { engine: 'large-v3', timestamps: true }, windows: 1, windowsLost: 1, disagreements: 1, wordsFromSecond: 3, secondOpinionFailures: 0, primaryFallbacks: 0, timestampFallbacks: 0, checkpointsReused: 0 })
  })

  it('a timestamp decode that fails is retried with the legacy decoder; the window keeps its text', async () => {
    const { d, calls } = deps({ whisper: vi.fn(async (_w: Buffer, _c: any, opts: any) => {
      calls.push(`whisper:${opts.timestamps ? 'ts' : 'legacy'}`)
      if (opts.timestamps) throw new Error('HQ VAD timing evidence inconsistent')
      return { text: 'legacy text', words: words('legacy text'), timestamps: false, model: 'large-v3', backend: 'whisper-cli', actualQuality: 'hq' } as any
    }) })
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ secondOpinion: 'off' }), d)
    expect(calls).toEqual(['fe:highpass', 'whisper:ts', 'whisper:legacy'])
    expect(r.text).toBe('legacy text')
    expect(r.stt).toMatchObject({ engine: 'large-v3-legacy', timestamps: false, fallbackReason: expect.stringContaining('timestamps_failed') })
    expect(M.summarizeStt(plan(), [r]).timestampFallbacks).toBe(1)
  })

  it('Whisper failing both ways: the planned Parakeet second opinion becomes the primary', async () => {
    const { d } = deps({ whisper: vi.fn(async () => { throw new Error('whisper-cli HQ exit 1') }) })
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ secondOpinion: 'parakeet-ultra' }), d)
    expect(r.text).toBe('we should ship the build Friday')
    expect(r.stt).toMatchObject({ engine: 'parakeet-ultra', fallbackReason: expect.stringContaining('whisper_failed') })
    expect(r.stt!.secondOpinion).toBeUndefined()
  })

  it('an empty Parakeet primary over audio with speech is a failure: Large-v3 decodes the window', async () => {
    const { d, calls } = deps({ parakeet: vi.fn(async (_w: Buffer, opts: any) => { calls.push('parakeet'); return { model: opts.model, text: '', words: [], processingSec: 0.1, wallMs: 10 } }) })
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ engine: 'parakeet-ultra', secondOpinion: 'off' }), d)
    expect(calls).toContain('whisper:ts')
    expect(r.stt).toMatchObject({ engine: 'large-v3', fallbackReason: expect.stringContaining('no words over 3.0 s of speech') })
    // Silence really is silence: an empty Parakeet window stands.
    const quiet = deps({ speechSeconds: () => 0.1, parakeet: vi.fn(async (_w: Buffer, opts: any) => ({ model: opts.model, text: '', words: [], processingSec: 0.1, wallMs: 10 })) })
    const [q] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ engine: 'parakeet-ultra', secondOpinion: 'off' }), quiet.d)
    expect(q.stt).toMatchObject({ engine: 'parakeet-ultra' })
    expect(q.text).toBe('')
  })

  it('Parakeet is not called again in a job after two failures in a row', async () => {
    let n = 0
    const { d } = deps({ parakeet: vi.fn(async () => { n++; throw new Error('timeout') }) })
    const three = [segment, { ...segment, startChunkIdx: 1, endChunkIdx: 1 }, { ...segment, startChunkIdx: 0, endChunkIdx: 0 }]
    const out = await M.transcribeSegments(dir, three, entries, undefined, plan({ secondOpinion: 'parakeet-ultra' }), d)
    expect(n).toBe(M.PARAKEET_JOB_BREAKER_FAILURES)
    expect(out).toHaveLength(3)
    expect(out[2].stt!.secondOpinion).toMatchObject({ error: expect.stringContaining('stopped for this job') })
    expect(out.every(r => r.text === 'we should ship')).toBe(true)
  })

  it('records a skipped (too long) resolution and never claims second-opinion words it did not apply', async () => {
    const { d } = deps({ whisper: vi.fn(async (_w: Buffer, _c: any, opts: any) => ({ text: 'we should ship', words: words('we should ship'), timestamps: !!opts.timestamps, model: 'large-v3', backend: 'whisper-cli', actualQuality: 'hq' }) as any) })
    // No spoken words from Whisper: the resolver records but may not apply.
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan(), d)
    expect(r.stt!.resolver.applied).toBe(false)
    expect(r.stt!.disagreements.every(x => x.taken === 'primary')).toBe(true)
  })
})

describe('progressive checkpoints under a second opinion', () => {
  it('reuse the checkpoint as the primary and decode only the second opinion', async () => {
    process.env.COS_MEETING_PROGRESSIVE_HQ = '1'
    try {
      vi.resetModules()
      vi.doMock('./whisper-local.js', async (orig) => ({ ...(await orig() as any), getHighQualityTranscriptionCapability: () => ({ hqAvailable: true, model: 'large-v3', backend: 'whisper-cli', reason: null }) }))
      const MM = await import('./meeting-batch-transcribe.js')
      const id = { timestamps: true, frontEnd: 'highpass' as const }
      const { getHighQualityCheckpointFingerprint } = await import('./whisper-local.js')
      MM.__progressiveHqTesting.writeProgressiveCheckpoint(dir, 's1', {
        key: '0-1', sourceHash: MM.__progressiveHqTesting.segmentSourceHash(dir, segment)!, contextHash: MM.__progressiveHqTesting.contextHash(undefined),
        configFingerprint: getHighQualityCheckpointFingerprint(id), completedAt: new Date().toISOString(), wallTimeMs: 1,
        result: { segment, text: 'we should ship', words: words('we should ship'), spokenWords: words('we should ship'), speechSpans: [[0, 10]],
          speakerWords: words('we should ship').map(w => ({ ...w, speaker: 'MU', similarity: 1 })) } as any,
      })
      const { d, calls } = deps()
      const [r] = await MM.transcribeSegments(dir, [segment], entries, 's1', plan({ secondOpinion: 'parakeet-ultra' }), d)
      expect(calls.filter(c => c.startsWith('whisper'))).toEqual([])
      expect(calls.filter(c => c.startsWith('parakeet'))).toHaveLength(1)
      expect(r.stt).toMatchObject({ reusedCheckpoint: true, resolver: { applied: true } })
      expect(r.text).toBe('we should ship the build Friday')
      const off = deps()
      const [o] = await MM.transcribeSegments(dir, [segment], entries, 's1', plan({ secondOpinion: 'off' }), off.d)
      expect(off.calls).toEqual([])
      expect(o.stt).toMatchObject({ reusedCheckpoint: true })
      // A Parakeet HQ plan never takes a Whisper checkpoint.
      const pk = deps()
      await MM.transcribeSegments(dir, [segment], entries, 's1', plan({ engine: 'parakeet-ultra', secondOpinion: 'off' }), pk.d)
      expect(pk.calls.some(c => c.startsWith('parakeet'))).toBe(true)
    } finally {
      delete process.env.COS_MEETING_PROGRESSIVE_HQ
      vi.doUnmock('./whisper-local.js')
    }
  })
})


describe('the plan the production call sites use', () => {
  it('runMeetingBatchPipeline freezes the stored settings at save time and records the job', async () => {
    vi.resetModules()
    const seen: any[] = []
    vi.doMock('./whisper-local.js', async (orig) => ({ ...(await orig() as any),
      transcribeHighQuality: vi.fn(async (_w: Buffer, _c: any, opts: any) => { seen.push(opts); return { text: 'hello there friend', words: words('hello there friend'), spokenWords: words('hello there friend'), timestamps: !!opts.timestamps, model: 'large-v3', backend: 'whisper-cli', actualQuality: 'hq' } }) }))
    vi.doMock('./stt-live.js', async (orig) => ({ ...(await orig() as any), asrFrontEnd: async (a: Buffer) => a }))
    try {
      const { mkdirSync } = await import('node:fs')
      mkdirSync(join(dir, 'data'), { recursive: true })
      writeFileSync(join(dir, 'data', 'stt-settings.json'), JSON.stringify({ hq: 'large-v3', secondOpinion: 'off', frontEnd: 'highpass' }))
      const MM = await import('./meeting-batch-transcribe.js')
      const job = MM.runMeetingBatchPipeline(dir, entries, 3, 's1')
      // A change after the save must not reach this job.
      writeFileSync(join(dir, 'data', 'stt-settings.json'), JSON.stringify({ hq: 'large-v3-legacy', secondOpinion: 'off', frontEnd: 'full' }))
      const out = await job
      expect(out.stt?.plan).toMatchObject({ engine: 'large-v3', frontEnd: 'highpass', timestamps: true })
      expect(seen.every(o => o.timestamps === true)).toBe(true)
      const { readLastSttJob } = await import('./stt-settings.js')
      expect(readLastSttJob()).toMatchObject({ outcome: 'batch', summary: { plan: { engine: 'large-v3' } } })
    } finally {
      vi.doUnmock('./whisper-local.js'); vi.doUnmock('./stt-live.js')
    }
  })

  it('orphan recovery takes the stored plan once and decodes with it', async () => {
    const { mkdirSync } = await import('node:fs')
    mkdirSync(join(dir, 'data'), { recursive: true })
    writeFileSync(join(dir, 'data', 'stt-settings.json'), JSON.stringify({ hq: 'large-v3', secondOpinion: 'off', frontEnd: 'highpass' }))
    vi.resetModules()
    const MM = await import('./meeting-batch-transcribe.js')
    const { d, calls } = deps()
    const job = MM.recoveryHqJob(dir, [segment], entries, d)
    expect(job.plan).toMatchObject({ engine: 'large-v3', frontEnd: 'highpass', secondOpinion: 'off' })
    writeFileSync(join(dir, 'data', 'stt-settings.json'), JSON.stringify({ hq: 'large-v3-legacy', frontEnd: 'full' }))
    const [r] = await job.run()
    expect(calls).toEqual(['fe:highpass', 'whisper:ts'])
    expect(r.stt).toMatchObject({ engine: 'large-v3', frontEnd: 'highpass' })
  })
})

/** An admitted iPhone capture's provenance, written the way admitPhoneRecording writes it. */
async function seedPhoneRecording(): Promise<string> {
  const id = 'phone_1700000000000_abcdef01-2345-6789-abcd-0123456789ab'
  const { readSpeakerPolicy, writeSpeakerPolicy } = await import('./meeting-speaker-policy.js')
  writeSpeakerPolicy(id, 'anonymous', readSpeakerPolicy(id).revision)
  const { dataPath } = await import('./data-dir.js')
  mkdirSync(dataPath('phone-recordings'), { recursive: true })
  writeFileSync(join(dataPath('phone-recordings'), id + '.json'), JSON.stringify({ version: 1, captureId: id, sessionId: id, sourceType: 'iphone_microphone', speakerPolicy: 'anonymous', startTime: 1_700_000_000_000 }))
  return id
}

describe('what the resolver saves', () => {
  it('an iPhone recording keeps Parakeet as the primary and lets the dictionary-prompted Whisper rescue a vocabulary name (2026-11-05)', async () => {
    const id = await seedPhoneRecording()
    const heard = 'is it able to tell who mild gyucoma is'
    const { d } = deps({
      whisper: vi.fn(async () => ({ text: 'is it able to tell who Miles Ukaoma is', words: words('is it able to tell who Miles Ukaoma is'),
        spokenWords: words('is it able to tell who Miles Ukaoma is'), timestamps: true, speechSpans: [[0, 10]], model: 'large-v3', backend: 'whisper-cli', actualQuality: 'hq' }) as any),
      parakeet: vi.fn(async (_w: Buffer, opts: any) => ({ model: opts.model, text: heard, words: words(heard), processingSec: 0.1, wallMs: 10 })),
      vocabulary: () => ['Miles Ukaoma'],
    })
    // The plan as the user's settings would hand it (Whisper HQ, Parakeet second): the phone re-derives its own.
    const [r] = await M.transcribeSegments(dir, [segment], entries, id, plan({ engine: 'large-v3', secondOpinion: 'parakeet-ultra', resolver: true }), d)
    expect((d.parakeet as any).mock.calls[0][1]).toMatchObject({ model: 'parakeet-ultra' })
    expect(d.parakeet).toHaveBeenCalledTimes(1); expect(d.whisper).toHaveBeenCalledTimes(1)
    expect(r.stt).toMatchObject({ engine: 'parakeet-ultra', secondOpinion: { engine: 'large-v3' }, resolver: { enabled: true, applied: true } })
    expect(r.text).toBe('is it able to tell who Miles Ukaoma is')
    expect(r.stt!.disagreements).toEqual([expect.objectContaining({ taken: 'second', reason: 'vocabulary' })])
  })

  it('an iPhone recording with the second opinion off stays Parakeet only, as before', async () => {
    const id = await seedPhoneRecording()
    const { d, calls } = deps({ vocabulary: () => ['Miles Ukaoma'] })
    const [r] = await M.transcribeSegments(dir, [segment], entries, id, plan({ engine: 'large-v3', secondOpinion: 'off', resolver: true }), d)
    expect(calls.some(c => c.startsWith('whisper'))).toBe(false)
    expect(r.text).toBe('we should ship the build Friday')
    expect(r.stt).toMatchObject({ engine: 'parakeet-ultra', resolver: { enabled: false } })
  })

  describe('an iPhone recording with the second opinion off borrows dictionary terms from its live Whisper words (6.99.18)', () => {
    const heard = 'is it able to tell who mild gyucoma is'
    const live = (texts: string[], asrProvider = 'server-whisper'): IndexedTranscriptChunk[] =>
      texts.map((text, chunkIndex) => ({ chunkIndex, chunk: { text, speaker: 'Ext', elapsed: chunkIndex * 6_000, similarity: 0, asrProvider } as any }))
    const parakeetHeard = (text: string) => vi.fn(async (_w: Buffer, opts: any) => ({ model: opts.model, text, words: words(text), processingSec: 0.1, wallMs: 10 }))
    const off = () => plan({ engine: 'large-v3', secondOpinion: 'off', resolver: true })

    it('a term Parakeet misheard is taken from the live words, clocked over the words it replaces, with no extra decode', async () => {
      const id = await seedPhoneRecording()
      const { d, calls } = deps({ parakeet: parakeetHeard(heard), vocabulary: () => ['Miles Ukaoma'] })
      const [r] = await M.transcribeSegments(dir, [segment], live(['is it able to tell', 'who Miles Ukaoma is']), id, off(), d)
      expect(calls.some(c => c.startsWith('whisper'))).toBe(false)
      expect(r.text).toBe('is it able to tell who Miles Ukaoma is')
      expect(r.stt).toMatchObject({ engine: 'parakeet-ultra', resolver: { enabled: false, applied: false }, liveVocabulary: { chunks: 2, applied: true, wordsFromLive: 2 } })
      expect(r.stt!.disagreements).toEqual([expect.objectContaining({ kind: 'substitution', primary: 'mild gyucoma', second: 'Miles Ukaoma', taken: 'second', reason: 'vocabulary' })])
      const taken = r.words.filter(w => w.word === 'Miles' || w.word === 'Ukaoma')
      expect(taken.map(w => [w.start, w.end]).flat().map(x => Math.round(x * 100) / 100)).toEqual([2.4, 2.75, 2.75, 3.1])
      expect(r.speakerWords).toHaveLength(9)
    })

    it('never inserts a term the live Whisper put where Parakeet heard nothing (a prompted echo)', async () => {
      const id = await seedPhoneRecording()
      const { d } = deps({ parakeet: parakeetHeard('we should ship it'), vocabulary: () => ['Miles Ukaoma'] })
      const [r] = await M.transcribeSegments(dir, [segment], live(['we should ship it', 'Miles Ukaoma']), id, off(), d)
      expect(r.text).toBe('we should ship it')
      expect(r.stt!.liveVocabulary).toEqual({ chunks: 2, applied: false, wordsFromLive: 0 })
      expect(r.stt!.disagreements).toEqual([])
    })

    it('only prompted server Whisper chunks count: older Parakeet live chunks lend nothing', async () => {
      const id = await seedPhoneRecording()
      const { d } = deps({ parakeet: parakeetHeard(heard), vocabulary: () => ['Miles Ukaoma'] })
      const [r] = await M.transcribeSegments(dir, [segment], live(['is it able to tell', 'who Miles Ukaoma is'], 'server-parakeet'), id, off(), d)
      expect(r.text).toBe(heard)
      expect(r.stt!.liveVocabulary).toBeUndefined()
    })

    it('a G2 or Mac Parakeet save never borrows live words', async () => {
      const { d } = deps({ parakeet: parakeetHeard(heard), vocabulary: () => ['Miles Ukaoma'] })
      const [r] = await M.transcribeSegments(dir, [segment], live(['is it able to tell', 'who Miles Ukaoma is']), undefined, plan({ engine: 'parakeet-ultra', secondOpinion: 'off' }), d)
      expect(r.text).toBe(heard)
      expect(r.stt!.liveVocabulary).toBeUndefined()
    })

    it('with the second opinion on, Large-v3 is the vocabulary source and the live words are not consulted', async () => {
      const id = await seedPhoneRecording()
      const { d } = deps({ parakeet: parakeetHeard(heard), vocabulary: () => ['Miles Ukaoma'] })
      const [r] = await M.transcribeSegments(dir, [segment], live(['is it able to tell', 'who Miles Ukaoma is']), id, plan({ engine: 'large-v3', secondOpinion: 'parakeet-ultra', resolver: true }), d)
      expect(d.whisper).toHaveBeenCalledTimes(1)
      expect(r.stt!.liveVocabulary).toBeUndefined()
    })
  })

  it('a rescue the resolver cannot apply (untimed second opinion) is saved as kept, not taken', async () => {
    const { d } = deps({
      whisper: vi.fn(async () => ({ text: 'we sell ThriftCart now', words: words('we sell ThriftCart now'), timestamps: false, model: 'large-v3', backend: 'whisper-cli', actualQuality: 'hq' }) as any),
      parakeet: vi.fn(async (_w: Buffer, opts: any) => ({ model: opts.model, text: 'we sell drift card now', words: words('we sell drift card now'), processingSec: 0.1, wallMs: 10 })),
      vocabulary: () => ['ThriftCart'],
    })
    const [r] = await M.transcribeSegments(dir, [segment], entries, undefined, plan({ engine: 'parakeet-ultra', secondOpinion: 'large-v3' }), d)
    expect(r.text).toBe('we sell drift card now')
    expect(r.stt!.resolver.applied).toBe(false)
    expect(r.stt!.disagreements.length).toBeGreaterThan(0)
    expect(r.stt!.disagreements.every(x => x.taken === 'primary')).toBe(true)
  })

  it('applies name corrections once, to the joined text (a two-word correction works, nothing doubles)', async () => {
    const profile = join(dir, 'profile.json')
    writeFileSync(profile, JSON.stringify({ whisper_corrections: JSON.stringify({ 'drift card': 'ThriftCart' }) }))
    const prior = process.env.COS_PROFILE_PATH
    process.env.COS_PROFILE_PATH = profile
    try {
      vi.resetModules()
      const MM = await import('./meeting-batch-transcribe.js')
      const { d } = deps({ parakeet: vi.fn(async (_w: Buffer, opts: any) => ({ model: opts.model, text: 'we should ship the drift card build', words: words('we should ship the drift card build'), processingSec: 0.1, wallMs: 10 })) })
      const [r] = await MM.transcribeSegments(dir, [segment], entries, undefined, plan({ secondOpinion: 'parakeet-ultra' }), d)
      expect(r.stt!.resolver.applied).toBe(true)
      expect(r.text).toBe('we should ship the ThriftCart build')
    } finally {
      if (prior === undefined) delete process.env.COS_PROFILE_PATH; else process.env.COS_PROFILE_PATH = prior
    }
  })
})

describe('strict Mac Parakeet saved HQ',()=>{
 const macId='mac_abcdef01-2345-6789-abcd-0123456789ab'
 it('preserves a selected but unavailable Parakeet HQ plan for Mac; G2 retains its existing fallback',async()=>{
  const stt=await import('./stt-settings.js')
  stt.writeSttSettings({...stt.readSttSettings(),hq:'parakeet-ultra',secondOpinion:'off',resolver:false})
  expect(M.currentHqJobPlan(macId)).toMatchObject({engine:'parakeet-ultra',strictPrimary:true,secondOpinion:'off'})
  expect(M.currentHqJobPlan('g2_legacy').engine).toBe('large-v3')
  const {d}=deps()
  expect(M.recoveryHqJob(dir,[segment],entries,d,macId).plan).toMatchObject({engine:'parakeet-ultra',strictPrimary:true})
 })
 it('rejects the whole Mac HQ candidate on primary failure instead of replacing canonical Parakeet with Whisper',async()=>{
  const {d}=deps({parakeet:vi.fn(async()=>{throw new Error('selected Parakeet unavailable')})})
  await expect(M.transcribeSegments(dir,[segment],entries,macId,plan({engine:'parakeet-ultra',secondOpinion:'off'}),d)).rejects.toThrow('audio is preserved for retry')
  expect(d.whisper).not.toHaveBeenCalled()
 })
 const emptyParakeet=()=>vi.fn(async(_w:Buffer,opts:any)=>({model:opts.model,text:'',words:[],processingSec:0.1,wallMs:1}))
 const noLiveWords=entries.map(e=>({...e,chunk:{...e.chunk,text:''}}))
 const strict=plan({engine:'parakeet-ultra',secondOpinion:'off'})
 it('an empty window over speech with no live words is an answer: flagged, and the call goes on',async()=>{
  const {d}=deps({parakeet:emptyParakeet(),speechSeconds:()=>1.6})
  const [r]=await M.transcribeSegments(dir,[segment],noLiveWords,macId,strict,d)
  expect(r.text).toBe('');expect(r.words).toEqual([])
  expect(r.stt).toMatchObject({engine:'parakeet-ultra',fallbackReason:'parakeet_empty_over_speech'})
  expect(d.whisper).not.toHaveBeenCalled()
 })
 it('keeps the live words of an empty window, timed, so the saver keeps the speaker labels of the whole meeting',async()=>{
  const {d}=deps({parakeet:emptyParakeet(),speechSeconds:()=>1.6})
  const [r]=await M.transcribeSegments(dir,[segment],entries,macId,strict,d)
  expect(r.text).toBe('c0 c1')
  expect(r.stt).toMatchObject({fallbackReason:'parakeet_empty_over_speech; kept_live_words'})
  expect(r.words.map(w=>[w.word,w.start,w.end])).toEqual([['c0',0,6],['c1',6,12]])
  expect(r.speakerWords).toHaveLength(2)
  const {selectBatchTranscriptForPersistence}=await import('./batch-transcript-quality.js')
  expect(selectBatchTranscriptForPersistence(r.text,[r]).source).toBe('speaker-words')
 })
 it('clocks kept live words on the window, spread across each chunk, and only from this window',async()=>{
  const {d}=deps({parakeet:emptyParakeet(),speechSeconds:()=>1.6})
  const call=[0,6_000,12_000].map((elapsed,chunkIndex)=>({chunkIndex,chunk:{...entries[0].chunk,text:['x','a b','y'][chunkIndex],elapsed}}))
  const [r]=await M.transcribeSegments(dir,[{...segment,startChunkIdx:1,endChunkIdx:1,startElapsed:6_000,endElapsed:6_000}],call,macId,strict,d)
  expect(r.text).toBe('a b')
  expect(r.words.map(w=>[w.word,w.start,w.end])).toEqual([['a',0,3],['b',3,6]])
 })
 it.each([['quiet',0.1],['exactly under the bar',0.49],['unmeasured',null]])('a %s empty window stays as it was: empty, unflagged, live words not pulled in',async(_label,speech)=>{
  const {d}=deps({parakeet:emptyParakeet(),speechSeconds:()=>speech as number|null})
  const [r]=await M.transcribeSegments(dir,[segment],entries,macId,strict,d)
  expect(r.text).toBe('');expect(r.stt?.fallbackReason).toBeUndefined()
 })
 it('flags a window at the speech bar, and the windows after it still decode',async()=>{
  const {d}=deps({speechSeconds:()=>0.5})
  vi.mocked(d.parakeet).mockImplementationOnce(async(_w:unknown,opts:{model:string})=>({model:opts.model,text:'',words:[],processingSec:0.1,wallMs:1}) as any)
  const rows=await M.transcribeSegments(dir,[segment,{...segment,startChunkIdx:1}],noLiveWords,macId,strict,d)
  expect(rows.map(r=>r.text)).toEqual(['','we should ship the build Friday'])
  expect(rows[0].stt?.fallbackReason).toBe('parakeet_empty_over_speech')
  expect(rows[1].stt?.fallbackReason).toBeUndefined()
 })
 it('a real Parakeet failure still blocks the call: only an empty answer stopped being a failure',async()=>{
  const {ParakeetError}=await import('./parakeet.js')
  const {d}=deps({parakeet:vi.fn(async()=>{throw new ParakeetError('cli_failed','',{exitCode:1,signal:null,stderr:''})})})
  await expect(M.transcribeSegments(dir,[segment],entries,macId,strict,d)).rejects.toThrow('(cli_failed)')
 })
 it('names the failing window in the log without quoting the error message',async()=>{
  const warn=vi.spyOn(console,'warn').mockImplementation(()=>{})
  try {
   const {d}=deps({parakeet:vi.fn(async()=>{throw Object.assign(new Error('secret words from the call'),{reason:'bad_output'})})})
   await expect(M.transcribeSegments(dir,[segment],entries,macId,strict,d)).rejects.toThrow()
   const logged=warn.mock.calls.map(c=>String(c[0])).join('\n')
   expect(logged).toContain('Strict Parakeet failed for 0-1: bad_output')
   expect(logged).not.toContain('secret words')
  } finally { warn.mockRestore() }
 })
 it('does not accept a partial Mac HQ candidate when a later Parakeet window fails',async()=>{
  const {d}=deps();vi.mocked(d.parakeet).mockImplementationOnce(async(_wav:unknown,opts:{model:string})=>({model:opts.model,text:'we should ship',words:words('we should ship'),processingSec:0.1,wallMs:100}) as any).mockRejectedValueOnce(new Error('busy'))
  await expect(M.transcribeSegments(dir,[segment,{...segment,startChunkIdx:1}],entries,macId,plan({engine:'parakeet-ultra',secondOpinion:'off'}),d)).rejects.toThrow()
  expect(d.whisper).not.toHaveBeenCalled()
 })
})

it('a Mac call with one empty window over speech reaches the quality gate and comes back batch',async()=>{
 vi.resetModules()
 const sentence='we should ship the drift card build on friday morning'
 const parakeet=vi.fn(async(_w:Buffer,opts:any)=>({model:opts.model,text:sentence,words:words(sentence),processingSec:0.1,wallMs:1}))
 parakeet.mockImplementationOnce(async(_w:Buffer,opts:any)=>({model:opts.model,text:'',words:[],processingSec:0.1,wallMs:1}))
 vi.doMock('./parakeet.js',async original=>({...await original<typeof import('./parakeet.js')>(),transcribeParakeet:parakeet}))
 vi.doMock('./stt-live.js',async original=>({...await original<typeof import('./stt-live.js')>(),asrFrontEnd:async(b:Buffer)=>b}))
 vi.doMock('./vad-silero.js',async original=>({...await original<typeof import('./vad-silero.js')>(),measureSpeechSeconds:()=>1.6}))
 try {
  const stt=await import('./stt-settings.js');stt.writeSttSettings({...stt.readSttSettings(),hq:'parakeet-ultra',secondOpinion:'off',resolver:false})
  writeFileSync(join(dir,'chunk_0002.wav'),wav())
  const call=[0,31_000,62_000].map((elapsed,chunkIndex)=>({chunkIndex,chunk:{...entries[0].chunk,text:'',elapsed}}))
  const MM=await import('./meeting-batch-transcribe.js')
  const result=await MM.runMeetingBatchPipeline(dir,call,10,'mac_abcdef01-2345-6789-abcd-0123456789ab')
  expect(result.transcriptionQuality).toBe('batch')
  expect(result.batchSegments!.map(s=>s.text)).toEqual(['',sentence])
  expect(result.stt).toMatchObject({primaryFallbacks:1,windows:2,windowsLost:0})
 } finally {
  vi.doUnmock('./parakeet.js');vi.doUnmock('./stt-live.js');vi.doUnmock('./vad-silero.js')
 }
})

it('surfaces selected Mac HQ failure to durable finalization while preserving the canonical chunk evidence and WAVs',async()=>{
 vi.resetModules()
 const {ParakeetError}=await import('./parakeet.js')
 const whisper=vi.fn(),parakeet=vi.fn(async()=>{throw new ParakeetError('busy','batch occupied')})
 vi.doMock('./parakeet.js',async original=>({...await original<typeof import('./parakeet.js')>(),transcribeParakeet:parakeet}))
 vi.doMock('./whisper-local.js',async original=>({...await original<typeof import('./whisper-local.js')>(),transcribeHighQuality:whisper}))
 vi.doMock('./stt-live.js',async original=>({...await original<typeof import('./stt-live.js')>(),asrFrontEnd:async(b:Buffer)=>b}))
 try {
  const stt=await import('./stt-settings.js');stt.writeSttSettings({...stt.readSttSettings(),hq:'parakeet-ultra',secondOpinion:'off',resolver:false})
  const MM=await import('./meeting-batch-transcribe.js')
  const before=JSON.stringify(entries)
  await expect(MM.runMeetingBatchPipeline(dir,entries,3,'mac_abcdef01-2345-6789-abcd-0123456789ab')).rejects.toMatchObject({reason:'mac_parakeet_busy',retryable:true})
  expect(JSON.stringify(entries)).toBe(before);expect(whisper).not.toHaveBeenCalled()
  const fs=await import('node:fs');expect(fs.existsSync(join(dir,'chunk_0000.wav'))).toBe(true)
  expect(JSON.parse(fs.readFileSync(join(dir,'_batch_terminal.json'),'utf8'))).toMatchObject({outcome:'failed',reason:expect.stringContaining('audio is preserved for retry')})
 } finally {vi.doUnmock('./parakeet.js');vi.doUnmock('./whisper-local.js');vi.doUnmock('./stt-live.js')}
})

it.each([{ exitCode: 23, signal: null }, { exitCode: null, signal: 'SIGABRT' }])('persists bounded CLI code/signal/stderr in the actual Mac save job ($exitCode/$signal)', async diagnostics => {
  vi.resetModules()
  const { ParakeetError } = await import('./parakeet.js')
  const parakeet = vi.fn(async () => { throw new ParakeetError('cli_failed', '', {
    ...diagnostics, stderr: '[ERROR] Batch transcription failed: invalidAudioData\ntranscript: confidential meeting words\nAuthorization: Bearer private-token\n/Users/private/person.wav',
  }) })
  const whisper = vi.fn()
  vi.doMock('./parakeet.js', async original => ({ ...await original<typeof import('./parakeet.js')>(), transcribeParakeet: parakeet }))
  vi.doMock('./whisper-local.js', async original => ({ ...await original<typeof import('./whisper-local.js')>(), transcribeHighQuality: whisper }))
  vi.doMock('./stt-live.js', async original => ({ ...await original<typeof import('./stt-live.js')>(), asrFrontEnd: async (b: Buffer) => b }))
  const logs = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const stt = await import('./stt-settings.js')
    stt.writeSttSettings({ ...stt.readSttSettings(), hq: 'parakeet-ultra', secondOpinion: 'off', resolver: false })
    const MM = await import('./meeting-batch-transcribe.js')
    const { MeetingFinalizationJobStore } = await import('./meeting-finalization-jobs.js')
    const { scheduleFinalizationJob } = await import('../routes/meeting.js')
    const dataRoot = join(dir, 'save-job'), audioDir = join(dataRoot, 'pending-batch', 'capture')
    const recordings = join(dataRoot, 'recordings')
    mkdirSync(audioDir, { recursive: true }); mkdirSync(recordings, { recursive: true })
    for (const i of [0, 1]) copyFileSync(join(dir, `chunk_000${i}.wav`), join(audioDir, `chunk_000${i}.wav`))
    const sessionId = 'mac_abcdef01-2345-6789-abcd-0123456789ab'
    const meetingPath = join(recordings, 'capture.md'), sidecarPath = join(recordings, 'capture.g2-chunks.json')
    const before = JSON.stringify({ sessionId, chunkEntries: entries, finalizationState: 'batch_pending' })
    writeFileSync(meetingPath, '# Capture\n\n## Transcript\n\nUnchanged canonical words\n')
    writeFileSync(sidecarPath, before)
    const jobs = new MeetingFinalizationJobStore(join(dataRoot, 'meeting-finalization-jobs'))
    const job = jobs.save({ sessionId, meetingPath, sidecarPath, audioDir, streamingWordCount: 3, phase: 'batch_pending', claimPending: false })
    const background: Promise<void>[] = []
    scheduleFinalizationJob(job, { finalizationJobs: jobs, runBatch: MM.runMeetingBatchPipeline,
      scheduleBackground: task => { background.push(task) }, qualifiedProfilePass: async () => ({ status: 'skipped', reason: 'test has no profile work' }) })
    await Promise.all(background)
    const retained = jobs.get(sessionId)!
    expect(retained).toMatchObject({ phase: 'batch_pending', claimPending: false, audioDir })
    expect(retained.lastError).toContain(`exit code=${diagnostics.exitCode ?? 'unknown'} signal=${diagnostics.signal ?? 'none'}`)
    expect(retained.lastError).toContain('stderr=transcription failed | invalidAudioData')
    expect(retained.lastError).toContain('audio is preserved for retry')
    expect(retained.lastError!.length).toBeLessThan(500)
    expect(JSON.stringify([retained, logs.mock.calls])).not.toMatch(/confidential|private-token|person.wav/)
    expect(readFileSync(sidecarPath, 'utf8')).toBe(before)
    expect(readFileSync(meetingPath, 'utf8')).toContain('Unchanged canonical words')
    expect(readFileSync(join(audioDir, 'chunk_0000.wav'))).toEqual(wav())
    expect(existsSync(join(audioDir, 'chunk_0001.wav'))).toBe(true)
    expect(parakeet).toHaveBeenCalledTimes(1); expect(whisper).not.toHaveBeenCalled()
  } finally {
    logs.mockRestore()
    vi.doUnmock('./parakeet.js'); vi.doUnmock('./whisper-local.js'); vi.doUnmock('./stt-live.js')
  }
})

describe('6.83.1: the decoder window for the next segment', () => {
  it('puts a dictionary link back to speech before the 250-character cut', async () => {
    const { writeFileSync: write } = await import('node:fs')
    write(process.env.COS_PROFILE_PATH!, JSON.stringify({ vocabulary: ['Quilt'], whisper_corrections: JSON.stringify({ 'sam at example dot com': 'sam@example.com' }) }))
    const profile = await import('./profile.js')
    const whisper = await import('./whisper-local.js')
    profile.clearProfileCache(); whisper.resetDecoderCaches()
    try {
      // The first segment's corrected text holds the link where the raw 250-character cut splits it.
      const first = `${'word '.repeat(60)}mail sam@example.com ${'tail '.repeat(48)}`.trim()
      const seen: Array<string | undefined> = []
      const { d } = deps({ whisper: vi.fn(async (_w: Buffer, ctx: string | undefined, opts: any) => {
        seen.push(ctx)
        const text = seen.length === 1 ? first : 'next part'
        return { text, words: words(text), timestamps: !!opts.timestamps, model: 'large-v3', backend: 'whisper-cli', actualQuality: 'hq' } as any
      }) })
      const segs = [0, 1].map(i => ({ startChunkIdx: i, endChunkIdx: i, startElapsed: i * 6_000, endElapsed: (i + 1) * 6_000, speakers: ['MU'] }))
      const results = await M.transcribeSegments(dir, segs, entries, undefined, plan({ secondOpinion: 'none' as any }), d)
      expect(results[0].text).toContain('sam@example.com')
      expect(first.slice(-250)).toMatch(/^[^ ]*\.com/)
      const ctx = seen[1] ?? ''
      expect(ctx.length).toBeGreaterThan(0)
      expect(ctx).not.toContain('@')
      expect(ctx).not.toContain('.com')
      expect(ctx).toContain('dot com')
    } finally {
      const { rmSync: rm } = await import('node:fs')
      rm(process.env.COS_PROFILE_PATH!, { force: true })
      profile.clearProfileCache(); whisper.resetDecoderCaches()
    }
  })
})
