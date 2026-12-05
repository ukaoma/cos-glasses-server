// 7.0.123: the rule that decides a Mac capture never received audio, and the boot decision that uses it.
// The incident and the reasoning are in empty-mac-capture.ts. Every term of the rule is pinned on its own: one
// missing term is a capture with audio that the sweeper would close.

import { describe, expect, it } from 'vitest'
import { emptyMacCaptureExpired, isEmptyMacCapture, type MacCaptureAudioEvidence } from './empty-mac-capture.js'
import { restoresAtBoot } from './stranded-session-actions.js'

const MAC = 'mac_54df7e5d-97c7-48b2-83ce-dd5316d369b5'
const NONE: MacCaptureAudioEvidence = {
  canonicalCount: 0, receivedCount: 0, emptyCompletionCount: 0, sessionAudioFiles: 0, micChunks: 0, chunkReceipts: 0,
}
const MIN = 60_000
const HOUR = 60 * MIN

describe('isEmptyMacCapture', () => {
  it('is empty only when no audio of any kind reached the server', () => {
    expect(isEmptyMacCapture(MAC, NONE)).toBe(true)
  })

  it.each([
    ['a transcribed chunk', { canonicalCount: 1 }],
    ['a received chunk, silent or not', { receivedCount: 1 }],
    ['a chunk that finished with no text', { emptyCompletionCount: 1 }],
    ['a file under session-audio/<id> (chunk or mic WAV)', { sessionAudioFiles: 1 }],
    ['a microphone track chunk (mac_54df7e5d had 3, 2 with words)', { micChunks: 1 }],
    ['a per-chunk receipt', { chunkReceipts: 1 }],
  ] as const)('keeps a capture with %s', (_label, term) => {
    expect(isEmptyMacCapture(MAC, { ...NONE, ...term })).toBe(false)
  })

  it.each([
    ['session-audio', { sessionAudioFiles: null }],
    ['the microphone track', { micChunks: null }],
    ['the chunk receipts', { chunkReceipts: null }],
  ] as const)('fails closed when %s cannot be read', (_label, term) => {
    expect(isEmptyMacCapture(MAC, { ...NONE, ...term } as MacCaptureAudioEvidence)).toBe(false)
  })

  it('never applies to a G2 or iPhone session', () => {
    expect(isEmptyMacCapture('meeting_1791831725740_e5c1fv', NONE)).toBe(false)
    expect(isEmptyMacCapture('phone_abcdef01-2345-6789-abcd-0123456789ab', NONE)).toBe(false)
  })
})

describe('emptyMacCaptureExpired (the minute sweeper)', () => {
  const now = 1_800_000_000_000
  const base = { sessionId: MAC, evidence: NONE, lastActivityAt: now - 72 * HOUR, processStartedAt: now - 2 * HOUR, now, quietMs: 30 * MIN, uploadInProgress: false }

  it('closes an empty capture quiet a full window after its last activity and after boot', () => {
    expect(emptyMacCaptureExpired(base)).toBe(true)
  })

  it('gives a capture restored at boot the full window for Control to deliver its first chunk', () => {
    expect(emptyMacCaptureExpired({ ...base, processStartedAt: now - 29 * MIN })).toBe(false)
    expect(emptyMacCaptureExpired({ ...base, processStartedAt: now - 30 * MIN })).toBe(true)
  })

  it('keeps a capture that only just went quiet', () => {
    expect(emptyMacCaptureExpired({ ...base, lastActivityAt: now - 29 * MIN })).toBe(false)
  })

  it('never closes while an upload is in flight', () => {
    expect(emptyMacCaptureExpired({ ...base, uploadInProgress: true })).toBe(false)
  })

  it('never closes a capture with audio, however long it has been quiet', () => {
    expect(emptyMacCaptureExpired({ ...base, evidence: { ...NONE, micChunks: 3 } })).toBe(false)
  })
})

describe('restoresAtBoot', () => {
  const RETENTION = 4 * HOUR
  it('closes an empty Mac capture idle past the retention instead of restoring it forever', () => {
    expect(restoresAtBoot(MAC, 72 * HOUR, RETENTION, true)).toBe(false)
  })
  it('still restores an empty Mac capture below the retention, so Control can deliver after a crash', () => {
    expect(restoresAtBoot(MAC, 1 * HOUR, RETENTION, true)).toBe(true)
  })
  it('still restores a Mac capture with audio however old (6.73.9)', () => {
    expect(restoresAtBoot(MAC, 72 * HOUR, RETENTION, false)).toBe(true)
    expect(restoresAtBoot(MAC, 72 * HOUR, RETENTION)).toBe(true)
  })
  it('leaves other sessions on the idle retention', () => {
    expect(restoresAtBoot('meeting_1', 1 * HOUR, RETENTION)).toBe(true)
    expect(restoresAtBoot('meeting_1', 5 * HOUR, RETENTION)).toBe(false)
  })
})
