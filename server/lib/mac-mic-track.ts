/** 7.0.119: the Mac recording's microphone track.
 *
 * System playback alone misses the local speaker, particularly when the glasses stop recording.
 *
 * COS Control now records the local microphone as a SEPARATE track beside system audio, never mixed into it:
 * - Its chunks live here and in `session-audio/<id>/mic_NNNN.wav`, never in `session.chunks` or `chunk_NNNN.wav`.
 *   Every HQ, Nemotron, profile and speaker-call pass indexes those one to one; a second index space would break them.
 * - New microphone chunks keep their voiceprint decision. Older chunks retain the label used when captured.
 * - While a G2 session is capturing, the G2 already has his voice. A mic chunk that G2 audio covers for at least
 *   MIC_YIELD_COVERAGE of its length yields (kept on disk, left out of the transcript). Coverage is what G2 audio the
 *   server actually RECEIVED, so when the glasses drop mid-meeting the mic lines come back from that moment on.
 * - A mic line that repeats what the system track says at the same time is the speakers' sound reaching the microphone
 *   (echo), and is left out. Control turns on macOS voice processing, so this is the safety net, not the main defence.
 *
 * Pure functions plus one small durable file per capture (`mac-mic-track/<id>.json`). No model is started here. */
import { constants, closeSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { dataPath } from './data-dir.js'
import { durableAtomicWriteFileSync } from './atomic-fs.js'
import { MAC_CAPTURE_ID, macError } from './mac-recording.js'

export const MIC_STATES = ['on', 'denied', 'off', 'unavailable', 'failed'] as const
export type MicState = typeof MIC_STATES[number]
/** A mic chunk yields to the G2 when received G2 audio covers at least this share of it. */
export const MIC_YIELD_COVERAGE = 0.8
/** System chunks this close (ms) to a mic chunk are compared with it for echo. */
export const MIC_ECHO_WINDOW_MS = 12_000
/** Share of a mic line's word pairs found in nearby system text that marks it as echo. */
export const MIC_ECHO_SHARE = 0.6
/** Below this many words a mic line is never called echo ("Okay", "Yeah" are said by everyone). */
export const MIC_ECHO_MIN_WORDS = 4
export const MIC_MAX_CHUNKS = 1201
const MAX_COVERAGE = 4000
const MAX_FILE_BYTES = 4 * 1024 * 1024

export const UNIDENTIFIED_MIC = 'Mac microphone'

export interface MicTrackChunk {
  /** Absent on historical captures. New unmatched speech has a source label. */
  speaker?: string
  index: number
  /** ms from the capture's start to the START of this chunk. */
  startMs: number
  durationMs: number
  text: string
  timedWords?: import('./whisper-local.js').WhisperWord[]
  audioSha256: string
  speechSec?: number | null
  asrProvider?: string
  model?: string
  fallbackReason?: string
}
export interface MicTrack {
  version: 1
  captureId: string
  micState: MicState
  /** Why the microphone is not on, in the person's words (Control's line), when it is not. */
  micReason?: string
  chunks: MicTrackChunk[]
  /** Absolute wall-clock ms intervals of G2 audio received while this capture ran, merged and sorted. */
  g2Coverage: Array<[number, number]>
  updatedAt: number
}
/** What a save keeps in the sidecar: enough to put the mic lines back after any transcript rewrite. */
export interface SavedMicTrack {
  micState: MicState
  micReason?: string
  ownerLabel: string
  namedSpeakers?: string[]
  chunks: MicTrackChunk[]
  g2Coverage: Array<[number, number]>
  /** The mic lines exactly as the save wrote them, each at its start. What a rewrite pass strips and puts back. */
  lines?: TimedLine[]
}
export interface TimedLine { startMs: number; line: string }
export interface SystemAnchor { startMs: number; text: string }
export interface MicEntry extends TimedLine { index: number }
export interface MicDecision { index: number; used: boolean; reason?: 'empty' | 'g2' | 'echo' }

export function isMicState(value: unknown): value is MicState {
  return typeof value === 'string' && (MIC_STATES as readonly string[]).includes(value)
}

function trackPath(id: string): string {
  if (!MAC_CAPTURE_ID.test(id)) throw macError(400, 'invalid_capture_id', 'Invalid Mac capture ID')
  return join(dataPath('mac-mic-track'), id + '.json')
}

export function readMicTrack(id: string): MicTrack | null {
  if (!MAC_CAPTURE_ID.test(id)) return null
  try {
    const path = trackPath(id)
    if (lstatSync(path).isSymbolicLink()) throw new Error('symbolic link')
    const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) throw new Error('invalid mic track file')
      const value = JSON.parse(readFileSync(fd, 'utf8'))
      if (value?.version !== 1 || value.captureId !== id || !isMicState(value.micState) || !Array.isArray(value.chunks) || !Array.isArray(value.g2Coverage)) throw new Error('invalid mic track')
      return value as MicTrack
    } finally { closeSync(fd) }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw macError(409, 'mac_mic_track_unreadable', 'Mac microphone track is unreadable')
  }
}

function writeMicTrack(track: MicTrack): void {
  mkdirSync(dataPath('mac-mic-track'), { recursive: true, mode: 0o700 })
  durableAtomicWriteFileSync(trackPath(track.captureId), JSON.stringify({ ...track, updatedAt: Date.now() }), { mode: 0o600 })
}

/** The start and the save say what the microphone is doing. A chunk arriving means it is on. */
export function setMicState(id: string, state: MicState, reason?: string): MicTrack {
  const prior = readMicTrack(id)
  const micReason = state === 'on' ? undefined : typeof reason === 'string' && reason.trim() ? reason.trim().slice(0, 240) : prior?.micReason
  const next: MicTrack = prior
    ? { ...prior, micState: prior.chunks.length && state !== 'failed' ? 'on' : state, ...(micReason ? { micReason } : {}) }
    : { version: 1, captureId: id, micState: state, ...(micReason ? { micReason } : {}), chunks: [], g2Coverage: [], updatedAt: Date.now() }
  if (next.micState === 'on') delete next.micReason
  writeMicTrack(next)
  return next
}

export function micChunk(id: string, index: number): MicTrackChunk | null {
  return readMicTrack(id)?.chunks.find(chunk => chunk.index === index) ?? null
}

/** Durable before the receipt goes back. Same index, same audio: a replay. Same index, other audio: refused. */
export function recordMicChunk(id: string, chunk: MicTrackChunk): MicTrack {
  if (!Number.isInteger(chunk.index) || chunk.index < 0 || chunk.index >= MIC_MAX_CHUNKS) throw macError(400, 'invalid_chunk_index', 'Invalid microphone chunk index')
  const prior = readMicTrack(id) ?? { version: 1 as const, captureId: id, micState: 'on' as const, chunks: [], g2Coverage: [], updatedAt: Date.now() }
  const existing = prior.chunks.find(value => value.index === chunk.index)
  if (existing) {
    if (existing.audioSha256 !== chunk.audioSha256) throw macError(409, 'mac_mic_chunk_conflict', 'Microphone chunk index already holds different audio')
    return prior
  }
  const chunks = [...prior.chunks, chunk].sort((a, b) => a.index - b.index)
  const next: MicTrack = { ...prior, micState: 'on', chunks }
  delete next.micReason
  writeMicTrack(next)
  return next
}

/** Indices 0..expected-1 all held. A save refuses a track with holes, as it does for system audio. */
export function missingMicChunks(track: MicTrack | null, expected: number): number[] {
  const held = new Set((track?.chunks ?? []).map(chunk => chunk.index))
  const missing: number[] = []
  for (let index = 0; index < expected; index++) if (!held.has(index)) missing.push(index)
  return missing
}

export function mergeIntervals(intervals: Array<[number, number]>): Array<[number, number]> {
  const sorted = intervals.filter(([a, b]) => Number.isFinite(a) && Number.isFinite(b) && b > a).map(([a, b]) => [a, b] as [number, number]).sort((x, y) => x[0] - y[0])
  const out: Array<[number, number]> = []
  for (const [a, b] of sorted) {
    const last = out[out.length - 1]
    if (last && a <= last[1]) last[1] = Math.max(last[1], b)
    else out.push([a, b])
  }
  return out
}

/** One G2 chunk was received: note its wall-clock interval on this capture's track (if it has one). */
export function noteG2Coverage(id: string, startAbs: number, endAbs: number): boolean {
  const track = readMicTrack(id)
  if (!track || !(endAbs > startAbs)) return false
  const merged = mergeIntervals([...track.g2Coverage, [Math.round(startAbs), Math.round(endAbs)]])
  writeMicTrack({ ...track, g2Coverage: merged.slice(-MAX_COVERAGE) })
  return true
}

export function coveredShare(startAbs: number, endAbs: number, coverage: Array<[number, number]>): number {
  const length = endAbs - startAbs
  if (!(length > 0)) return 0
  let covered = 0
  for (const [a, b] of coverage) {
    const overlap = Math.min(b, endAbs) - Math.max(a, startAbs)
    if (overlap > 0) covered += overlap
  }
  return Math.min(1, covered / length)
}

export function words(text: string): string[] {
  return text.toLowerCase().replace(/[^\p{L}\p{N}' ]+/gu, ' ').split(/\s+/).filter(Boolean)
}
function pairs(list: string[]): string[] {
  const out: string[] = []
  for (let i = 0; i + 1 < list.length; i++) out.push(list[i] + ' ' + list[i + 1])
  return out
}

/** Whether a mic line is the speakers' sound reaching the microphone: most of its word pairs are in nearby system text. */
export function isEcho(chunk: MicTrackChunk, system: SystemAnchor[]): boolean {
  const mine = words(chunk.text)
  if (mine.length < MIC_ECHO_MIN_WORDS) return false
  const near = new Set<string>()
  for (const anchor of system) {
    if (anchor.startMs > chunk.startMs + chunk.durationMs + MIC_ECHO_WINDOW_MS || anchor.startMs < chunk.startMs - MIC_ECHO_WINDOW_MS) continue
    for (const pair of pairs(words(anchor.text))) near.add(pair)
  }
  if (!near.size) return false
  const own = pairs(mine)
  const found = own.filter(pair => near.has(pair)).length
  return found / own.length >= MIC_ECHO_SHARE
}

/** Which mic chunks reach the transcript, and why the others do not. */
export function decideMicChunks(track: Pick<SavedMicTrack, 'chunks' | 'g2Coverage'>, startTime: number, system: SystemAnchor[]): MicDecision[] {
  return [...track.chunks].sort((a, b) => a.index - b.index).map(chunk => {
    if (!chunk.text.trim()) return { index: chunk.index, used: false, reason: 'empty' as const }
    const startAbs = startTime + chunk.startMs
    if (coveredShare(startAbs, startAbs + chunk.durationMs, track.g2Coverage) >= MIC_YIELD_COVERAGE) return { index: chunk.index, used: false, reason: 'g2' as const }
    if (isEcho(chunk, system)) return { index: chunk.index, used: false, reason: 'echo' as const }
    return { index: chunk.index, used: true }
  })
}

export function renderMicLine(speaker: string, text: string, clean: (line: string) => string = line => line): string {
  return clean(`[${speaker}]: ${text.trim().replace(/\s*\n\s*/g, ' ')}`)
}

/** The mic lines that go into the transcript, each at its own start time. */
export function micEntries(track: SavedMicTrack, startTime: number, system: SystemAnchor[], clean?: (line: string) => string): MicEntry[] {
  const used = new Set(decideMicChunks(track, startTime, system).filter(d => d.used).map(d => d.index))
  return track.chunks.filter(chunk => used.has(chunk.index))
    .map(chunk => ({ index: chunk.index, startMs: chunk.startMs, line: renderMicLine(chunk.speaker ?? track.ownerLabel, chunk.text, clean) }))
    .filter(entry => entry.line.trim())
    .sort((a, b) => a.startMs - b.startMs || a.index - b.index)
}

/** Both tracks in time order. A system line keeps its place ahead of a mic line that starts at the same moment. */
export function mergeTimedLines(system: TimedLine[], mic: TimedLine[]): string {
  const out: string[] = []
  let m = 0
  const sortedMic = [...mic].sort((a, b) => a.startMs - b.startMs)
  for (const line of system) {
    while (m < sortedMic.length && sortedMic[m].startMs < line.startMs) out.push(sortedMic[m++].line)
    out.push(line.line)
  }
  while (m < sortedMic.length) out.push(sortedMic[m++].line)
  return out.join('\n')
}

/** 7.0.120: a transcript line's identity: its speaker label and its words, ignoring case, punctuation and spacing.
 * A pass that only re-punctuates a mic line ("payments." for "payments") must still be recognised as that line,
 * or putting the mic lines back adds a second copy (Codex review, 2026-12-02). Blank lines have no identity. */
export function micLineKey(line: string): string {
  const labelled = /^\s*\[([^\]\n]{1,80})\]:\s*(.*)$/.exec(line)
  const body = words(labelled ? labelled[2] : line).join(' ')
  return body ? `${labelled ? labelled[1].trim().toLowerCase() : ''}|${body}` : ''
}

/** Every line that is one of these mic lines (by micLineKey) is taken out, so a rewrite pass reads the system track alone. */
export function stripMicLines(transcript: string, mic: TimedLine[]): string {
  if (!mic.length) return transcript
  const own = new Set(mic.map(entry => micLineKey(entry.line)).filter(Boolean))
  return transcript.split('\n').filter(line => { const key = micLineKey(line); return !key || !own.has(key) }).join('\n')
}

/** Which streaming chunk a rewritten transcript line began in: the one its opening words match best, preferring the
 * first match at or after the previous line's chunk (so repeated phrases do not pull a line back in time). */
function anchorIndex(line: string, anchorPairs: Array<Set<string>>, from: number): number | null {
  const body = line.replace(/^\s*\[[^\]\n]{1,80}\]:\s*/, '')
  const opening = pairs(words(body).slice(0, 9))
  if (opening.length < 2) return null
  let best = -1, bestScore = 0
  for (let i = Math.max(0, from); i < anchorPairs.length; i++) {
    const set = anchorPairs[i]
    if (!set.size) continue
    const score = opening.filter(pair => set.has(pair)).length / opening.length
    if (score > bestScore) { bestScore = score; best = i }
  }
  return best >= 0 && bestScore >= 0.5 ? best : null
}

/** Times for the lines of a transcript that has no times of its own (an HQ or relabel rewrite): matched lines take
 * their chunk's start, the others are spread evenly between their matched neighbours. Never decreasing. */
export function estimateLineTimes(lines: string[], anchors: SystemAnchor[], durationMs: number): number[] {
  const sortedAnchors = [...anchors].filter(a => a.text.trim()).sort((a, b) => a.startMs - b.startMs)
  const anchorPairs = sortedAnchors.map(anchor => new Set(pairs(words(anchor.text))))
  const times: Array<number | null> = []
  let from = 0
  let floor = 0
  for (const line of lines) {
    if (!line.trim()) { times.push(null); continue }
    // A line usually begins in the chunk after the last one matched, or in that same chunk (a turn split mid-chunk).
    const next = anchorIndex(line, anchorPairs, from + (times.some(t => t !== null) ? 1 : 0)) ?? anchorIndex(line, anchorPairs, from)
    const time = next === null ? null : sortedAnchors[next].startMs
    if (next !== null && time !== null && time >= floor) { times.push(time); floor = time; from = next } else times.push(null)
  }
  const known = times.flatMap((time, i) => time === null || !lines[i].trim() ? [] : [i])
  if (!known.length) {
    // Nothing matched: spread by length across the meeting.
    const total = lines.reduce((sum, line) => sum + line.length, 0) || 1
    let seen = 0
    return lines.map(line => { const at = Math.round((seen / total) * durationMs); seen += line.length; return at })
  }
  const out = times.slice() as Array<number | null>
  for (let i = 0; i < lines.length; i++) {
    if (out[i] !== null) continue
    const before = [...known].reverse().find(k => k < i)
    const after = known.find(k => k > i)
    const t0 = before === undefined ? 0 : (out[before] as number)
    const t1 = after === undefined ? Math.max(t0, durationMs) : (out[after] as number)
    const i0 = before === undefined ? -1 : before
    const i1 = after === undefined ? lines.length : after
    out[i] = Math.round(t0 + ((t1 - t0) * (i - i0)) / (i1 - i0))
  }
  return out as number[]
}

/** Put the mic lines back into a transcript section that a pass rewrote without them. Idempotent: lines already there
 * are taken out first, so running it twice changes nothing. */
export function reinsertMicLines(section: string, mic: TimedLine[], anchors: SystemAnchor[], durationMs: number): string {
  const stripped = stripMicLines(section.replace(/\n+$/, ''), mic)
  if (!mic.length) return stripped
  const lines = stripped.split('\n')
  const times = estimateLineTimes(lines, anchors, durationMs)
  return mergeTimedLines(lines.map((line, i) => ({ line, startMs: times[i] })), mic)
}

/** The saved file's "Captured voices" row. Absent track (an older Control): exactly what it always said. */
export function capturedVoicesValue(track: Pick<SavedMicTrack, 'micState'> | null, decisions: MicDecision[]): string {
  if (!track) return 'Other participants only'
  if (decisions.some(d => d.used)) {
    return track.micState === 'failed' ? 'You (Mac microphone, stopped part way) and other participants' : 'You (Mac microphone) and other participants'
  }
  switch (track.micState) {
    case 'denied': return 'Other participants only (microphone not allowed)'
    case 'off': return 'Other participants only (microphone turned off)'
    case 'unavailable': case 'failed': return 'Other participants only (microphone unavailable)'
    case 'on': {
      if (decisions.some(d => d.reason === 'g2')) return 'Other participants (microphone audio overlapped the G2 recording)'
      return 'Other participants (no separate microphone speech retained)'
    }
  }
}

export function savedMicTrack(track: MicTrack | null, ownerLabel: string): SavedMicTrack | null {
  if (!track) return null
  return { micState: track.micState, ...(track.micReason ? { micReason: track.micReason } : {}), ownerLabel, chunks: track.chunks, g2Coverage: track.g2Coverage }
}

/** A saved sidecar's mic track, or null for anything malformed (never throws: it only ever adds lines). */
export function readSavedMicTrack(sidecar: unknown): SavedMicTrack | null {
  const value = (sidecar as { micTrack?: unknown } | null)?.micTrack as Partial<SavedMicTrack> | undefined
  if (!value || !isMicState(value.micState) || typeof value.ownerLabel !== 'string' || !value.ownerLabel.trim() || !Array.isArray(value.chunks) || !Array.isArray(value.g2Coverage)) return null
  const chunks = value.chunks.filter((c): c is MicTrackChunk => !!c && Number.isInteger(c.index) && Number.isFinite(c.startMs) && Number.isFinite(c.durationMs) && typeof c.text === 'string')
  const g2Coverage = value.g2Coverage.filter((v): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every(Number.isFinite))
  const lines = Array.isArray(value.lines) ? value.lines.filter((l): l is TimedLine => !!l && typeof l.line === 'string' && !!l.line.trim() && Number.isFinite(l.startMs)) : undefined
  return { micState: value.micState, ...(typeof value.micReason === 'string' ? { micReason: value.micReason } : {}), ownerLabel: value.ownerLabel, chunks, g2Coverage, ...(lines ? { lines } : {}) }
}

const TRANSCRIPT_SECTION = /## Transcript\n\n([\s\S]*)$/

/** What syncMicLinesInMeeting did. 'failed' means the file may not be in the state asked for: the caller must not
 * treat the step as done (finalization throws, so the job is retried rather than marked complete). */
export type MicSyncResult = 'changed' | 'unchanged' | 'failed'

/** 7.0.119: take the microphone lines out of a saved meeting's transcript ('strip', before a pass that rewrites or
 * relabels the transcript reads it) or put them back in time order ('apply', after it). Reads the mic lines and the
 * streaming anchors from the sidecar. Idempotent and never throws. 7.0.120: reports a failure instead of hiding it,
 * and reads the file back after writing, so 'changed' means every mic line is present (apply) or absent (strip). */
export function syncMicLinesInMeeting(meetingPath: string, sidecarPath: string, mode: 'strip' | 'apply'): MicSyncResult {
  try {
    const sidecar = JSON.parse(readFileSync(sidecarPath, 'utf8'))
    const track = readSavedMicTrack(sidecar)
    const lines = track?.lines ?? []
    if (!lines.length) return 'unchanged'
    const markdown = readFileSync(meetingPath, 'utf8')
    const match = TRANSCRIPT_SECTION.exec(markdown)
    // No transcript to take lines out of is nothing to do; no transcript to put them back into loses them.
    if (!match) return mode === 'strip' ? 'unchanged' : 'failed'
    const section = match[1]
    const anchors: SystemAnchor[] = (Array.isArray(sidecar.chunkEntries) ? sidecar.chunkEntries : [])
      .map((entry: { chunk?: { elapsed?: unknown; text?: unknown } }) => entry?.chunk)
      .filter((chunk: { elapsed?: unknown; text?: unknown } | undefined): chunk is { elapsed: number; text: string } => !!chunk && Number.isFinite(chunk.elapsed) && typeof chunk.text === 'string' && !!chunk.text.trim())
      .map((chunk: { elapsed: number; text: string }) => ({ startMs: chunk.elapsed, text: chunk.text }))
    const durationMs = Number.isFinite(sidecar.durationMs) ? Number(sidecar.durationMs) : Math.max(0, ...lines.map(l => l.startMs))
    const next = mode === 'strip'
      ? stripMicLines(section.replace(/\n+$/, ''), lines)
      : reinsertMicLines(section, lines, anchors, durationMs)
    if (next === section.replace(/\n+$/, '')) return 'unchanged'
    durableAtomicWriteFileSync(meetingPath, markdown.replace(TRANSCRIPT_SECTION, () => `## Transcript\n\n${next}\n`), { mode: 0o600 })
    const written = TRANSCRIPT_SECTION.exec(readFileSync(meetingPath, 'utf8'))?.[1] ?? ''
    const present = new Set(written.split('\n').map(micLineKey).filter(Boolean))
    const keys = lines.map(entry => micLineKey(entry.line)).filter(Boolean)
    const ok = mode === 'strip' ? keys.every(key => !present.has(key)) : keys.every(key => present.has(key))
    if (!ok) console.warn(`[mac-mic] ${mode} of microphone lines did not read back`)
    return ok ? 'changed' : 'failed'
  } catch (error) {
    console.warn(`[mac-mic] ${mode} of microphone lines failed: ${error instanceof Error ? error.message : String(error)}`)
    return 'failed'
  }
}
