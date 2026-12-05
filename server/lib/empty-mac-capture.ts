// 7.0.123: a Mac capture the server never received any audio for.
//
// THE INCIDENT (Miles's Mac, 7.0.122, mac_54df7e5d, 2026-12-02 to 2026-12-05). A Mac capture started, then nothing
// arrived: 0 system chunks, 0 received indices. restoresAtBoot() restored every Mac capture however old, and the
// stranded sweep never drafts or promotes one (Control owns its audio), so it lived in the session map for 72 hours.
// The recording-live probe counted it, so the Parakeet preview warm-up deferred every minute, and one failed warm-up
// never retried: live preview fell back to Whisper Turbo and Mac dictation to Whisper. Control read the same count and
// said "Recording in progress. Blocks Update / Restart until this recording is saved."
//
// The live-probe fix (live sessions only) removes the harm. This module removes the shell: it decides whether a Mac
// capture holds NO audio anywhere the server can see, so closing it loses nothing. Every term below is evidence that
// audio reached the server, and any one of them keeps the capture. A read that fails counts as audio (fail closed).
//
// Control keeps every Mac chunk in its own spool and can deliver after a server restart, so idle is measured from the
// later of the capture's last activity and this process's start: a capture restored at boot gets the full quiet window
// to receive its first chunk before the sweeper closes it. Only at boot, and only past the 4 h retention horizon every
// other session already closes at, is an empty one closed without that grace (Control's own recording limit is 2 h).

import { MAC_CAPTURE_ID } from './mac-recording.js'

/** What the server holds for one Mac capture. `null` means the read failed, which counts as audio. */
export interface MacCaptureAudioEvidence {
  /** Chunks with transcribed text. */
  canonicalCount: number
  /** Indices in the received ledger (a silent chunk is received too). */
  receivedCount: number
  /** Chunks that finished with no text (`emptyCompletions`). */
  emptyCompletionCount: number
  /** Files under session-audio/<id> (chunk_NNNN.wav and mic_NNNN.wav both live there). */
  sessionAudioFiles: number | null
  /** Chunks in the microphone track (lib/mac-mic-track.ts), quiet ones included. */
  micChunks: number | null
  /** Per-chunk receipts under mac-recording-chunks/<id>. */
  chunkReceipts: number | null
}

export function isEmptyMacCapture(sessionId: string, e: MacCaptureAudioEvidence): boolean {
  if (!MAC_CAPTURE_ID.test(sessionId)) return false
  return e.canonicalCount === 0
    && e.receivedCount === 0
    && e.emptyCompletionCount === 0
    && e.sessionAudioFiles === 0
    && e.micChunks === 0
    && e.chunkReceipts === 0
}

/**
 * The minute sweeper's question: close this empty Mac capture now? Quiet for `quietMs` measured from the later of its
 * last activity and this process's start, so a capture restored at boot keeps a full window for Control to deliver.
 */
export function emptyMacCaptureExpired(input: {
  sessionId: string
  evidence: MacCaptureAudioEvidence
  lastActivityAt: number
  processStartedAt: number
  now: number
  quietMs: number
  /** A chunk or microphone upload is in flight for this capture. */
  uploadInProgress: boolean
}): boolean {
  if (input.uploadInProgress) return false
  if (!isEmptyMacCapture(input.sessionId, input.evidence)) return false
  return input.now - Math.max(input.lastActivityAt, input.processStartedAt) >= input.quietMs
}
