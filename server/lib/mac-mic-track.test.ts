import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  MIC_YIELD_COVERAGE, capturedVoicesValue, coveredShare, decideMicChunks, estimateLineTimes, isEcho, mergeIntervals,
  mergeTimedLines, micEntries, micLineKey, readSavedMicTrack, reinsertMicLines, stripMicLines, syncMicLinesInMeeting, type MicTrackChunk, type SavedMicTrack,
} from './mac-mic-track.js'
import { macDiscardRefusal } from '../routes/transcribe-stream.js'

const chunk = (index: number, startMs: number, text: string, durationMs = 6000): MicTrackChunk => ({ index, startMs, durationMs, text, audioSha256: 'a'.repeat(64) })
const track = (chunks: MicTrackChunk[], g2Coverage: Array<[number, number]> = []): SavedMicTrack => ({ micState: 'on', ownerLabel: 'MU', chunks, g2Coverage })

describe('G2 coverage', () => {
  it('merges overlapping intervals and measures the covered share', () => {
    expect(mergeIntervals([[10, 20], [0, 5], [18, 30], [40, 40]])).toEqual([[0, 5], [10, 30]])
    expect(coveredShare(0, 100, [[0, 50], [75, 200]])).toBe(0.75)
    expect(coveredShare(0, 100, [])).toBe(0)
  })
  it('yields at the threshold and not below it', () => {
    const t = (cover: number) => decideMicChunks(track([chunk(0, 0, 'hello there my friends')], [[1000, 1000 + cover]]), 1000, [])[0]
    expect(t(6000 * MIC_YIELD_COVERAGE)).toMatchObject({ used: false, reason: 'g2' })
    expect(t(6000 * MIC_YIELD_COVERAGE - 1)).toMatchObject({ used: true })
  })
})

describe('echo', () => {
  const said = 'the plan for new customers coming in and the plan for the base'
  it('drops a mic line that repeats nearby system text, keeps short and distant ones', () => {
    expect(isEcho(chunk(0, 1000, said), [{ startMs: 0, text: 'and then there is ' + said }])).toBe(true)
    expect(isEcho(chunk(0, 60_000, said), [{ startMs: 0, text: said }])).toBe(false)
    expect(isEcho(chunk(0, 0, 'okay yeah'), [{ startMs: 0, text: 'okay yeah' }])).toBe(false)
    expect(isEcho(chunk(0, 0, 'I would rather keep payments separate'), [{ startMs: 0, text: said }])).toBe(false)
  })
})

describe('merge and re-anchor', () => {
  it('merges by start time, system first on a tie', () => {
    expect(mergeTimedLines([{ startMs: 0, line: 'A' }, { startMs: 6000, line: 'B' }], [{ startMs: 2000, line: 'M' }, { startMs: 6000, line: 'N' }, { startMs: 9000, line: 'O' }]))
      .toBe('A\nM\nB\nN\nO')
  })
  it('puts mic lines back into an HQ rewrite that merged and re-split the streaming lines', () => {
    const anchors = [
      { startMs: 0, text: 'so we have two pieces the plan for new customers' },
      { startMs: 6000, text: 'and the plan for the customer base currently' },
      { startMs: 12000, text: 'maybe a freemium model where new businesses self serve' },
      { startMs: 18000, text: 'okay that works for the launch then' },
    ]
    const hq = [
      '[Voice 1]: So we have two pieces, the plan for new customers and the plan for the customer base currently.',
      '[Voice 2]: Maybe a freemium model where new businesses self-serve.',
      '[Voice 1]: Okay, that works for the launch then.',
    ].join('\n')
    const mic = [{ startMs: 13000, line: '[MU]: I would keep payments out of the free tier.' }]
    const once = reinsertMicLines(hq + '\n', mic, anchors, 24000)
    expect(once.split('\n')).toEqual([
      '[Voice 1]: So we have two pieces, the plan for new customers and the plan for the customer base currently.',
      '[Voice 2]: Maybe a freemium model where new businesses self-serve.',
      '[MU]: I would keep payments out of the free tier.',
      '[Voice 1]: Okay, that works for the launch then.',
    ])
    // Idempotent, and strip is its inverse.
    expect(reinsertMicLines(once, mic, anchors, 24000)).toBe(once)
    expect(stripMicLines(once, mic)).toBe(hq)
  })
  it('falls back to spreading by length when no line matches a chunk', () => {
    expect(estimateLineTimes(['aaaa', 'bbbb'], [], 1000)).toEqual([0, 500])
  })
  it('interpolates an unmatched line between matched neighbours', () => {
    const anchors = [{ startMs: 0, text: 'alpha beta gamma delta' }, { startMs: 10000, text: 'kappa lambda mu nu' }]
    expect(estimateLineTimes(['[A]: alpha beta gamma delta', '[B]: something else entirely here', '[A]: kappa lambda mu nu'], anchors, 20000)).toEqual([0, 5000, 10000])
  })
})

describe('header and entries', () => {
  it('names what the microphone did', () => {
    const used = [{ index: 0, used: true }]
    expect(capturedVoicesValue(null, [])).toBe('Other participants only')
    expect(capturedVoicesValue({ micState: 'on' }, used)).toBe('You (Mac microphone) and other participants')
    expect(capturedVoicesValue({ micState: 'failed' }, used)).toBe('You (Mac microphone, stopped part way) and other participants')
    expect(capturedVoicesValue({ micState: 'denied' }, [])).toBe('Other participants only (microphone not allowed)')
    expect(capturedVoicesValue({ micState: 'off' }, [])).toBe('Other participants only (microphone turned off)')
    expect(capturedVoicesValue({ micState: 'unavailable' }, [])).toBe('Other participants only (microphone unavailable)')
    expect(capturedVoicesValue({ micState: 'on' }, [{ index: 0, used: false, reason: 'g2' }])).toBe('Other participants (microphone audio overlapped the G2 recording)')
    expect(capturedVoicesValue({ micState: 'on' }, [{ index: 0, used: false, reason: 'empty' }])).toBe('Other participants (no separate microphone speech retained)')
  })
  it('labels used lines with the owner label and skips empty ones', () => {
    expect(micEntries(track([chunk(1, 7000, ''), chunk(0, 1000, ' Hello\n there ')]), 0, [])).toEqual([{ index: 0, startMs: 1000, line: '[MU]: Hello there' }])
  })
  it('reads a sidecar track defensively', () => {
    expect(readSavedMicTrack({})).toBeNull()
    expect(readSavedMicTrack({ micTrack: { micState: 'bogus', ownerLabel: 'MU', chunks: [], g2Coverage: [] } })).toBeNull()
    expect(readSavedMicTrack({ micTrack: { micState: 'on', ownerLabel: 'MU', chunks: [{ index: 0 }], g2Coverage: [[1, 2], ['x']], lines: [{ startMs: 1, line: '[MU]: hi' }, { line: '' }] } }))
      .toEqual({ micState: 'on', ownerLabel: 'MU', chunks: [], g2Coverage: [[1, 2]], lines: [{ startMs: 1, line: '[MU]: hi' }] })
  })
})

describe('silent discard', () => {
  it('a capture whose microphone heard words is not silent', () => {
    const base = { sessionId: 'mac_abcdef01-2345-6789-abcd-0123456789ab', present: true, canonicalCount: 0, receivedIndices: [0], asrCompletedIndices: [0], silentForMs: 10 * 60_000, chunkInProgress: false }
    expect(macDiscardRefusal(base)).toBeNull()
    expect(macDiscardRefusal({ ...base, micSpeech: true })).toBe('has_speech')
  })
})

describe('syncMicLinesInMeeting', () => {
  let dir: string
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'cos-mic-sync-')) })
  afterEach(() => rmSync(dir, { recursive: true, force: true }))
  it('strips before a rewrite pass and applies after it, and leaves a meeting without a track alone', () => {
    const md = join(dir, 'm.md'), side = join(dir, 'm.g2-chunks.json')
    const head = '# T\n\n## Summary\n\nx\n\n## Transcript\n\n'
    writeFileSync(md, head + '[Ext]: alpha beta gamma delta\n[MU]: my own words here\n[Ext]: kappa lambda mu nu\n')
    writeFileSync(side, JSON.stringify({ durationMs: 20000, chunkEntries: [{ chunkIndex: 0, chunk: { elapsed: 0, text: 'alpha beta gamma delta' } }, { chunkIndex: 1, chunk: { elapsed: 10000, text: 'kappa lambda mu nu' } }],
      micTrack: { micState: 'on', ownerLabel: 'MU', chunks: [], g2Coverage: [], lines: [{ startMs: 4000, line: '[MU]: my own words here' }] } }))
    expect(syncMicLinesInMeeting(md, side, 'strip')).toBe('changed')
    expect(readFileSync(md, 'utf8')).toBe(head + '[Ext]: alpha beta gamma delta\n[Ext]: kappa lambda mu nu\n')
    expect(syncMicLinesInMeeting(md, side, 'strip')).toBe('unchanged')
    // A pass rewrote the system lines (new labels); the mic line returns between them.
    writeFileSync(md, head + '[Voice 1]: Alpha beta gamma delta.\n[Voice 2]: Kappa lambda mu nu.\n')
    expect(syncMicLinesInMeeting(md, side, 'apply')).toBe('changed')
    expect(readFileSync(md, 'utf8')).toBe(head + '[Voice 1]: Alpha beta gamma delta.\n[MU]: my own words here\n[Voice 2]: Kappa lambda mu nu.\n')
    expect(syncMicLinesInMeeting(md, side, 'apply')).toBe('unchanged')
    writeFileSync(side, JSON.stringify({ chunkEntries: [] }))
    expect(syncMicLinesInMeeting(md, side, 'strip')).toBe('unchanged')
    expect(syncMicLinesInMeeting(join(dir, 'missing.md'), join(dir, 'missing.json'), 'apply')).toBe('failed')
  })
  const sidecarWith = (lines: Array<{ startMs: number, line: string }>) => JSON.stringify({ durationMs: 20000, chunkEntries: [{ chunkIndex: 0, chunk: { elapsed: 0, text: 'alpha beta gamma delta' } }, { chunkIndex: 1, chunk: { elapsed: 10000, text: 'kappa lambda mu nu' } }],
    micTrack: { micState: 'on', ownerLabel: 'MU', chunks: [], g2Coverage: [], lines } })
  it('leaves one copy when a pass re-punctuated a mic line (Codex review 2026-12-02)', () => {
    const md = join(dir, 'm.md'), side = join(dir, 'm.g2-chunks.json')
    const head = '# T\n\n## Transcript\n\n'
    writeFileSync(side, sidecarWith([{ startMs: 4000, line: '[MU]: I would keep payments out of the free tier' }]))
    // A cleanup pass that saw the mic line rewrote its punctuation and case.
    writeFileSync(md, head + '[Voice 1]: Alpha beta gamma delta.\n[MU]: I would keep payments out of the free tier.\n[Voice 2]: Kappa lambda mu nu.\n')
    expect(syncMicLinesInMeeting(md, side, 'apply')).toBe('changed')
    expect(readFileSync(md, 'utf8').match(/^\[MU\]:/gm)).toHaveLength(1)
    expect(syncMicLinesInMeeting(md, side, 'apply')).toBe('unchanged')
    writeFileSync(md, head + '[Voice 1]: Alpha beta gamma delta.\n[MU]:  i would KEEP payments, out of the free tier!\n[Voice 2]: Kappa lambda mu nu.\n')
    expect(syncMicLinesInMeeting(md, side, 'strip')).toBe('changed')
    expect(readFileSync(md, 'utf8')).not.toContain('[MU]')
    expect(micLineKey('[MU]: Hello, there.')).toBe(micLineKey('[mu]:hello there'))
    expect(micLineKey('[Voice 1]: Hello there')).not.toBe(micLineKey('[MU]: Hello there'))
    expect(micLineKey('   ')).toBe('')
  })
  it('reports a restore it could not write, and a retry leaves exactly one copy', () => {
    const sub = join(dir, 'locked'); mkdirSync(sub)
    const md = join(sub, 'm.md'), side = join(dir, 'm.g2-chunks.json')
    const head = '# T\n\n## Transcript\n\n'
    writeFileSync(side, sidecarWith([{ startMs: 4000, line: '[MU]: my own words here' }]))
    writeFileSync(md, head + '[Voice 1]: Alpha beta gamma delta.\n[Voice 2]: Kappa lambda mu nu.\n')
    chmodSync(sub, 0o500)
    try { expect(syncMicLinesInMeeting(md, side, 'apply')).toBe('failed') } finally { chmodSync(sub, 0o700) }
    expect(readFileSync(md, 'utf8')).not.toContain('[MU]')
    expect(syncMicLinesInMeeting(md, side, 'apply')).toBe('changed')
    expect(readFileSync(md, 'utf8').match(/^\[MU\]:/gm)).toHaveLength(1)
    // A transcript with no section to put the lines back into is a failure, not a quiet no-op.
    writeFileSync(md, '# T\n\nno transcript here\n')
    expect(syncMicLinesInMeeting(md, side, 'apply')).toBe('failed')
    expect(syncMicLinesInMeeting(md, side, 'strip')).toBe('unchanged')
  })
})
