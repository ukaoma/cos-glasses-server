import { PHONE_CAPTURE_ID, PHONE_SOURCE_TYPE, requirePhoneRecording, closePhoneRecording } from './phone-recording.js'
import { isVoiceLabel } from './mac-voice-labels.js'
import { MAC_SOURCE_TYPE, readMacRecording, closeMacRecording } from './mac-recording.js'
import type { SavedMicTrack } from './mac-mic-track.js'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  unlinkSync,
} from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, join, resolve } from 'node:path'
import { durableAtomicWriteFileSync } from './atomic-fs.js'
import { dataPath } from './data-dir.js'
import { FALLBACK_DOMAIN, isSafeDomainName } from './domains.js'
import {
  existingRootRealpath,
  safeDirectoryRealpath,
  safeReadFile,
  safeReadFileHead,
} from './meeting-file-guards.js'
import { parseField, parseMeeting, toMeta } from './meeting-parse.js'
import type {
  ProviderCandidateRecord,
  IndexedTranscriptChunk,
  TranscriptChunk,
  TranscriptGapReport,
} from '../routes/transcribe-stream.js'

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/
const DAY_PATTERN = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/
const DAY_FILE_PREFIX = /^(\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01]))_/

/** Enough to clear a scribe's metadata table whatever order its rows are in. */
const DOMAIN_HEAD_BYTES = 4096
const LIST_CAP = 50
const LIST_CAP_SCOPED = 200
/** The most rows a month- or day-scoped list returns. Exported so a caller that asks for "all of them" names the cap it gets. */
export const MEETING_LIST_CAP_SCOPED = LIST_CAP_SCOPED

export function meetingListLimit(limit: number | undefined, scoped: boolean): number {
  const raw = typeof limit === 'number' && Number.isFinite(limit) ? Math.trunc(limit) : 20
  return Math.max(1, Math.min(scoped ? LIST_CAP_SCOPED : LIST_CAP, raw))
}

/** Calendar dots from filenames. Does not open the markdown. */
export function meetingDayCountsFromNames(names: string[]): Array<{ date: string; count: number }> {
  const counts = new Map<string, number>()
  for (const name of names) {
    const match = name.match(DAY_FILE_PREFIX)
    if (!match) continue
    counts.set(match[1], (counts.get(match[1]) ?? 0) + 1)
  }
  return [...counts.entries()]
    .sort((a, b) => a[0].localeCompare(b[0]))
    .map(([date, count]) => ({ date, count }))
}

const SAFE_FILENAME_PATTERN = /^\d{4}-\d{2}-\d{2}_[A-Za-z0-9][A-Za-z0-9_-]{0,95}\.md$/
const DOMAIN_PATTERN = /^[a-z][a-z0-9_]{0,31}$/

// The parser and the filesystem guards moved to their own modules in 6.47.0 so
// the imported library can share them rather than grow a second copy. They are
// re-exported here because every existing caller and test imports them from
// this module, and a shared helper is not a reason to move anyone's import.
export {
  MEETING_SOURCE_MAX_BYTES,
  boundedMeetingSource,
  parseField,
  parseMeeting,
  toMeta,
} from './meeting-parse.js'


export class MeetingStoreError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string,
  ) {
    super(message)
    this.name = 'MeetingStoreError'
  }
}

export interface MeetingMeta {
  filename: string
  /** From the chunk sidecar, absent on meetings saved without one. Carried so a
   *  list row can open the per-meeting speaker review, which is keyed on the
   *  session rather than the filename — the session is what lets the store's
   *  own hardened lookup find the sidecar again. */
  sessionId?: string
  title: string
  date: string
  time?: string
  domain: string
  domainAbbr: string
  source: string
  sourceType?: 'mac_system_audio' | 'iphone_microphone'
  duration: string
  durationMinutes?: number
  month: string
  estimatedDetailPages?: number
  detailCharEstimate?: number
  topicCount?: number
  decisionCount?: number
  actionCount?: number
  attendeeCount?: number
  /** Additive archive identity. Older companions ignore these fields.
   *
   *  `imported` is a meeting this Mac never recorded (Fireflies, 6.47.0) and
   *  `blended` is a record DERIVED from other records — a merge of one meeting's
   *  Fireflies transcript with its G2 captures, or one piece of a split long
   *  recording. Both are read-only: their content is a function of their inputs,
   *  so editing one would be overwritten by the next re-derive. */
  librarySource?: 'direct_library' | 'cos_operations' | 'standalone_recordings' | 'imported' | 'blended'
  recordId?: string
  mutable?: boolean
  /** The vendor's own id for an imported meeting (the Fireflies transcript id).
   *  Carried so no client has to re-derive `imported:fireflies:<h16>` from a hash
   *  rule written in a comment. Absent on every non-imported row. */
  vendorId?: string
  /** Where the meeting actually came from, when `domain` is a routing value
   *  rather than the meeting's own domain. Every imported row carries
   *  `domain: 'imported'`, so without this a Quilt call and a personal one are
   *  indistinguishable on the row. */
  originDomain?: string
  /** How a `blended` record was derived. Absent on every other source. */
  derivedKind?: 'merge' | 'split'
  /** The action that produced a derived record, so Control can offer its Undo. */
  actionId?: string
  /** Every G2 capture a merged record holds, in start order. `sessionId` carries
   *  the earliest of them so session-keyed surfaces keep working. */
  g2SessionIds?: string[]
  /** A split piece carries no `sessionId` of its own — it is a span of a longer
   *  recording, not a capture — but names the capture whose content defined it. */
  sourceSessionId?: string
  /** 0-based position of a split piece inside its source recording. */
  pieceIndex?: number
  /** Inputs of a derived record, for the detail view's source links. */
  sources?: Array<{ kind: 'g2' | 'fireflies' | 'mac'; id: string; recordId?: string }>
  /** Present only when the server can state a truthful local record. */
  canonicalRecord?: string
  /** 6.64.0, additive and read-only. The keys COS Control files a meeting's dropped files under, from source ids the
   *  meeting already carries (`g2:<sessionId>`, `ff:<firefliesId>`, then every `<!-- g2-session -->` it declares).
   *  First = primary. Never computed from a title or a date, and nothing is written into the meeting. See
   *  `meeting-context-keys.ts`. */
  contextKeys?: string[]
  /** False when files cannot be added here: a re-derived or read-only record, a conflict copy, a meeting with no
   *  source id, or two meetings claiming one key. `contextReason` says which. */
  contextSupported?: boolean
  contextAmbiguous?: boolean
  contextReason?: 'no_source_id' | 'read_only_record' | 'conflict_copy' | 'ambiguous'
  /** Additive. Unique sidecar speakers + whether a human correction landed. */
  voiceReview?: {
    voices: number
    unattributedVoices: number
    namedVoices: number
    humanTouched: boolean
  }
}

export interface MeetingActionItem {
  task: string
  owner: string
}

export interface MeetingDetail extends MeetingMeta {
  summary: string
  topics: string[]
  decisions: string[]
  actionItems: MeetingActionItem[]
  attendees: string[]
  /** Additive field for API consumers that want the exact canonical record. */
  transcript: string
  /** Bounded canonical meeting markdown for model-grounded follow-up prompts. */
  sourceContent: string
  /** True when sourceContent is a UTF-8-safe prefix of a larger record. */
  sourceTruncated: boolean
}

export interface SaveMeetingInput {
  sessionId: string
  title?: string
  /** 6.99.0: the name typed in COS Control while it recorded. Filed beside the title (header row + sidecar `titleSteer`) so the title model can read it. */
  titleSteer?: string
  domain?: string
  transcript: string
  startTime: number
  durationMs: number
  chunks: TranscriptChunk[]
  chunkEntries?: IndexedTranscriptChunk[]
  providerCandidates?: Record<string, ProviderCandidateRecord>
  transferIntegrity?: TranscriptGapReport | null
  /** Durable intent used to reconstruct post-save work if the process exits
   * between the canonical commit and creation of the replay job. */
  finalizationRequired?: boolean
  claimPending?: boolean
  /** 7.0.119: a Mac recording's "Captured voices" row (lib/mac-mic-track.ts capturedVoicesValue). Absent: the old row. */
  macCapturedVoices?: string
  /** 7.0.119: the microphone track, kept so its lines can be put back after any transcript rewrite. */
  micTrack?: SavedMicTrack | null
  /** 7.0.119: the system-track word count (the HQ quality gate compares against the system track alone). */
  systemWordCount?: number
}

export interface SavedMeeting {
  captureId?: string
  sourceType?: typeof MAC_SOURCE_TYPE | typeof PHONE_SOURCE_TYPE
  filepath: string
  sidecarPath: string
  filename: string
  month: string
  title: string
  domain: string
  durationMin: number
  transferIntegrity?: TranscriptGapReport | null
}

function ensurePrivateDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  const stat = lstatSync(path)
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new MeetingStoreError('Unsafe recordings directory', 500, 'unsafe_recordings_store')
  }
  chmodSync(path, 0o700)
}

function normalizeSessionId(value: string): string {
  if (!/^[A-Za-z0-9:_-]{3,96}$/.test(value)) {
    throw new MeetingStoreError('Invalid sessionId', 400, 'invalid_session_id')
  }
  return value
}

/**
 * Trim, validate, and PRESERVE CASE.
 *
 * Lowercasing was silently destructive: a domain folder named `DNP study` became
 * `dnp study`, which then matched no directory on disk. Existing all-lowercase
 * domains are unaffected.
 */
function normalizeDomain(value?: string): string {
  const domain = (value || FALLBACK_DOMAIN).trim()
  if (!isSafeDomainName(domain)) {
    throw new MeetingStoreError('Invalid domain', 400, 'invalid_domain')
  }
  return domain
}

function normalizeTitle(value: string | undefined, fallback: string): string {
  const normalized = (value || fallback)
    .normalize('NFKC')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[\\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160)
  return normalized || fallback
}

function filenameStem(title: string, fallback: string): string {
  const safe = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '_')
    .replace(/^[_-]+|[_-]+$/g, '')
    .replace(/_{2,}/g, '_')
    .slice(0, 72)
  return safe || fallback
}

function clockTime(hourText: string, minuteText: string, meridiemText = ''): string | undefined {
  let hour = Number(hourText)
  const minute = Number(minuteText)
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute > 59) return undefined
  const meridiem = meridiemText.toUpperCase()
  if (meridiem) {
    if (hour < 1 || hour > 12) return undefined
    if (meridiem === 'AM' && hour === 12) hour = 0
    if (meridiem === 'PM' && hour !== 12) hour += 12
  } else if (hour > 23) {
    return undefined
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

/**
 * 6.73.14: a stored recording's start as "HH:MM" (24 h), the form operations rows carry (cos-operations-meetings
 * extractMeetingDateTime), so a merged list orders a store row by its time and not at 00:00 of its day. Save writes
 * `**Time** | 10:39 PM`; an older or hand-made record may put the time on the Date line instead; a fallback title
 * leaves `_YYYY-MM-DD_HHMM` in the filename.
 */
export function storedMeetingTime(content: string, filename: string): string | undefined {
  const field = parseField(content, 'Time').match(/^(\d{1,2}):(\d{2})(?:\s*([AP]M))?$/i)
  if (field) return clockTime(field[1], field[2], field[3])
  const dateLine = parseField(content, 'Date').match(/^\d{4}-\d{2}-\d{2}[ T]+(\d{1,2}):(\d{2})(?:\s*([AP]M))?$/i)
  if (dateLine) return clockTime(dateLine[1], dateLine[2], dateLine[3])
  const named = filename.match(/_\d{4}-\d{2}-\d{2}_(\d{2})(\d{2})(?:\D|$)/)
  return named ? clockTime(named[1], named[2]) : undefined
}

function localParts(timestamp: number): {
  date: string
  month: string
  time: string
  hourMinute: string
} {
  const date = new Date(timestamp)
  if (!Number.isFinite(timestamp) || Number.isNaN(date.getTime())) {
    throw new MeetingStoreError('Invalid meeting start time', 400, 'invalid_start_time')
  }
  const yyyy = String(date.getFullYear())
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  const hh = String(date.getHours()).padStart(2, '0')
  const minute = String(date.getMinutes()).padStart(2, '0')
  return {
    date: `${yyyy}-${mm}-${dd}`,
    month: `${yyyy}-${mm}`,
    hourMinute: `${hh}${minute}`,
    time: date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true }),
  }
}

function escapeTableValue(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ')
}

function wordCount(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

function canonicalProvider(chunks: TranscriptChunk[]): 'server-whisper' | 'iphone-whisperkit-beta' | 'mixed' {
  const providers = new Set(chunks.map(chunk => chunk.asrProvider || 'server-whisper'))
  if (providers.size === 0) return 'server-whisper'
  if (providers.size === 1) return [...providers][0] as 'server-whisper' | 'iphone-whisperkit-beta'
  return 'mixed'
}

/** Enough to clear the sidecar's leading metadata keys whatever their order. */
const SIDECAR_HEAD_BYTES = 4096
/** Chunk, word-timing and batch evidence outgrow the markdown's 10 MiB ceiling
 * on long calls. Keep receipt/idempotency readback bounded, with the same
 * sidecar allowance as the imported library, and still parse the whole JSON:
 * a matching prefix alone cannot prove a valid committed capture. */
const SAVE_RECEIPT_SIDECAR_MAX_BYTES = 32 * 1024 * 1024

/** 6.99.7: findBySessionId read and parsed every saved sidecar (813 files, 1.8 GB on Miles's Mac) on the main thread
 * for any session not yet saved, and Control asks that of each live recording every few seconds. Two live recordings
 * froze the server for 4 to 17 s at a time, so dictation's 5 s capability check timed out ("Server stopped").
 * A sidecar's top-level sessionId is remembered by file stamp (inode, size, mtime): a lookup now stats files and
 * fully reads only the one that matches. null means the sidecar has no sessionId, so it can never match. */
const sidecarSessions = new Map<string, { stamp: string; sessionId: string | null }>()
const SIDECAR_SESSION_CACHE_MAX = 50_000

function sidecarStamp(path: string): string | undefined {
  try {
    const st = lstatSync(path, { throwIfNoEntry: false })
    return st?.isFile() ? `${st.ino}:${st.size}:${st.mtimeMs}` : undefined
  } catch {
    return undefined
  }
}

function knownSidecarSession(path: string, stamp: string): string | null | undefined {
  const entry = sidecarSessions.get(path)
  return entry && entry.stamp === stamp ? entry.sessionId : undefined
}

function rememberSidecarSession(path: string, stamp: string, sessionId: string | null): void {
  if (sidecarSessions.size >= SIDECAR_SESSION_CACHE_MAX && !sidecarSessions.has(path)) sidecarSessions.clear()
  sidecarSessions.set(path, { stamp, sessionId })
}

/** The top-level sessionId from a sidecar's head, only when nothing but scalar members precede it (so it cannot be a
 * nested object's sessionId). Every saved sidecar starts `{"schemaVersion": N, "sessionId": ...`; a Mac capture puts
 * its captureSource object first, so its head is undecided (undefined) and it is read in full once, then remembered. */
const SIDECAR_HEAD_SESSION = /^\s*\{(?:\s*"[A-Za-z0-9_]+"\s*:\s*(?:-?[0-9][0-9.eE+-]*|true|false|null|"(?:[^"\\]|\\.)*")\s*,)*\s*"sessionId"\s*:\s*"([A-Za-z0-9:_-]{3,96})"/

export function sidecarHeadSessionId(head: string | null): string | undefined {
  if (!head) return undefined
  return SIDECAR_HEAD_SESSION.exec(head)?.[1]
}

/** Tests only. */
export function clearSidecarSessionCache(): void {
  sidecarSessions.clear()
}

export class MeetingStore {
  readonly root: string

  constructor(root = dataPath('recordings')) {
    this.root = resolve(root)
  }

  save(input: SaveMeetingInput): SavedMeeting {
    const sessionId = normalizeSessionId(input.sessionId)
    const domain = normalizeDomain(input.domain)
    const transcript = input.transcript
      .replace(/\u0000/g, '')
      .replace(/\r\n?/g, '\n')
      .trim()
    if (!transcript) throw new MeetingStoreError('Transcript is empty', 400, 'empty_transcript')

    const mac = readMacRecording(sessionId)
    const phone = sessionId.startsWith('phone_') ? requirePhoneRecording(sessionId) : null
    if (phone?.closedAt) throw new MeetingStoreError('iPhone capture is already saved', 409, 'phone_saved_metadata_unreadable')
    if (phone && input.chunks.some(c => c.speaker !== 'Ext' || c.speakerPolicy !== 'anonymous' || c.segments?.some(s => s.speaker !== 'Ext'))) throw new MeetingStoreError('iPhone microphone transcript must remain anonymous', 409, 'phone_speaker_policy_violation')
    const parts = localParts(input.startTime)
    const fallbackTitle = `${mac ? 'Mac' : phone ? 'iPhone' : 'G2'} Recording ${parts.date} ${parts.hourMinute}`
    const title = normalizeTitle(input.title, fallbackTitle)
    // Kept faithful (slashes stay): it was normalized when typed. This only makes a hand-built input safe to file.
    const titleSteerText = (input.titleSteer ?? '').normalize('NFKC').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
    // By code points, like the ledger: a UTF-16 slice could cut an emoji in half.
    const titleSteer = Array.from(titleSteerText).slice(0, 120).join('')
    const stem = filenameStem(title, `${mac ? 'Mac' : phone ? 'iPhone' : 'G2'}_Recording_${parts.hourMinute}`)
    const durationMs = Number.isFinite(input.durationMs) ? Math.max(0, input.durationMs) : 0
    const durationMin = Math.round(durationMs / 60_000)

    ensurePrivateDirectory(this.root)
    const meetingDir = join(this.root, parts.month)
    ensurePrivateDirectory(meetingDir)

    const suffix = createHash('sha256').update(sessionId).digest('hex').slice(0, 8)
    // Include the session-derived suffix up front. The process-wide server lock
    // gives us one writer, and distinct sessions cannot choose the same target
    // merely because their title/date match.
    let filename = `${parts.date}_${stem}_${suffix}.md`
    let filepath = join(meetingDir, filename)
    if (existsSync(filepath) || existsSync(filepath.replace(/\.md$/, '.g2-chunks.json'))) {
      let collision = 2
      while (existsSync(filepath) || existsSync(filepath.replace(/\.md$/, '.g2-chunks.json'))) {
        filename = `${parts.date}_${stem}_${suffix}_${collision}.md`
        filepath = join(meetingDir, filename)
        collision++
      }
    }
    const sidecarPath = filepath.replace(/\.md$/, '.g2-chunks.json')

    const missing = input.transferIntegrity?.missingIndices.length ?? 0
    const completenessPct = input.transferIntegrity
      ? Math.floor(input.transferIntegrity.completeness * 1_000) / 10
      : 100
    const integrityValue = missing > 0
      ? `${completenessPct}% — ${missing} chunk${missing === 1 ? '' : 's'} not received`
      : '100%'
    const markdown = [
      `# ${title}`,
      '',
      '| Field | Value |',
      '|-------|-------|',
      `| **Date** | ${parts.date} |`,
      `| **Time** | ${parts.time} |`,
      `| **Duration** | ${durationMin} minutes |`,
      mac ? '| **Source** | Mac System Audio |' : phone ? '| **Source** | iPhone Microphone |' : '| **Source** | G2 Glasses |',
      ...(phone ? ['| **Capture source** | iphone_microphone |', '| **Speaker policy** | anonymous |'] : []),
      ...(mac ? ['| **Capture source** | mac_system_audio |', `| **Captured voices** | ${escapeTableValue(input.macCapturedVoices ?? 'Other participants only')} |`] : []),
      `| **Domain** | ${escapeTableValue(domain)} |`,
      ...(titleSteer ? [`| **Title steer** | ${escapeTableValue(titleSteer)} |`] : []),
      `| **Transfer integrity** | ${integrityValue} |`,
      '| **Transcription quality** | streaming |',
      '',
      '## Summary',
      '',
      // When COS ops is configured, use the private-app pipeline markers so
      // sync_meetings.py --g2-file will enrich (and reclassify domain). Plain
      // "Standalone recording" summaries are treated as already-final and skipped.
      ...(process.env.COS_SCRIPTS_DIR && !mac && !phone
        ? [
            '<!-- g2-needs-domain-review -->',
            '',
            '*G2 recording — summary pending pipeline processing.*',
          ]
        : ['*Standalone recording — canonical transcript shown in meeting detail.*']),
      '',
      '## Transcript',
      '',
      transcript,
      '',
    ].join('\n')

    const providers = [...new Set(input.chunks.map(chunk => chunk.asrProvider || 'server-whisper'))]
    const sidecar = {
      schemaVersion: 2,
      ...(mac ? { sourceType: MAC_SOURCE_TYPE, captureSource: mac } : phone ? { sourceType: PHONE_SOURCE_TYPE, speakerPolicy: 'anonymous', captureSource: phone } : {}),
      sessionId,
      startTime: input.startTime,
      durationMs,
      domain,
      title,
      ...(titleSteer ? { titleSteer } : {}),
      canonicalProvider: canonicalProvider(input.chunks),
      providers,
      providerCandidates: input.providerCandidates ?? {},
      // 6.61.0: a chunk can hold two named voices; its segments count too.
      // 6.90.0: a Mac `Voice N` placeholder is no more a speaker than `Ext` is.
      speakers: [...new Set(input.chunks.flatMap(chunk => [chunk.speaker, ...(chunk.segments ?? []).map(segment => segment.speaker)])
        .filter(speaker => speaker && speaker !== 'Ext' && !isVoiceLabel(speaker))
        .concat(input.micTrack?.namedSpeakers ?? (input.micTrack && input.macCapturedVoices?.startsWith('You ') ? [input.micTrack.ownerLabel] : [])))],
      ...(mac && input.micTrack ? { micTrack: input.micTrack } : {}),
      chunks: input.chunks,
      chunkEntries: input.chunkEntries ?? input.chunks.map((chunk, chunkIndex) => ({ chunkIndex, chunk })),
      transferIntegrity: input.transferIntegrity ?? null,
      transcriptionQuality: 'streaming',
      batchApplied: false,
      streamingWordCount: input.systemWordCount ?? wordCount(transcript),
      ...(input.finalizationRequired ? {
        finalizationState: 'capture_pending',
        claimPending: input.claimPending === true,
        finalizationUpdatedAt: new Date().toISOString(),
      } : {}),
    }

    // Sidecar first, markdown second: the markdown is the visible commit marker.
    // A crash can leave an orphan sidecar, but never a listed meeting whose
    // canonical chunk metadata was not durably published.
    durableAtomicWriteFileSync(sidecarPath, JSON.stringify(sidecar, null, 2), { mode: 0o600 })
    try {
      durableAtomicWriteFileSync(filepath, markdown, { mode: 0o600 })
    } catch (error) {
      try { unlinkSync(sidecarPath) } catch { /* orphan stays hidden without markdown */ }
      throw error
    }

    if (mac) closeMacRecording(sessionId)
    if (phone) closePhoneRecording(sessionId)
    return {
      ...(mac ? { captureId: sessionId, sourceType: MAC_SOURCE_TYPE } : phone ? { captureId: sessionId, sourceType: PHONE_SOURCE_TYPE } : {}),
      filepath,
      sidecarPath,
      filename,
      month: parts.month,
      title,
      domain,
      durationMin,
      transferIntegrity: input.transferIntegrity ?? null,
    }
  }

  /** Durable idempotency lookup for a client retry after its save response was lost. */
  findBySessionId(rawSessionId: string): SavedMeeting | null {
    const sessionId = normalizeSessionId(rawSessionId)
    const rootReal = this.rootRealpath()
    if (!rootReal) return null
    for (const month of readdirSync(this.root).filter(name => MONTH_PATTERN.test(name)).sort().reverse()) {
      const monthDir = join(this.root, month)
      const monthReal = safeDirectoryRealpath(monthDir, rootReal)
      if (!monthReal) continue
      const sidecars = readdirSync(monthDir)
        .filter(name => /^\d{4}-\d{2}-\d{2}_[A-Za-z0-9][A-Za-z0-9_-]{0,95}\.g2-chunks\.json$/.test(name))
        .sort()
        .reverse()
      for (const sidecarName of sidecars) {
        // 6.99.7: skip a sidecar whose top-level sessionId is already known to differ, from the stamp cache or the
        // file's head, before reading and parsing all of it. Unknown falls through to the full read, as before.
        const sidecarPath = join(monthDir, sidecarName)
        const stamp = sidecarStamp(sidecarPath)
        let known = stamp ? knownSidecarSession(sidecarPath, stamp) : undefined
        if (known === undefined) {
          known = sidecarHeadSessionId(safeReadFileHead(monthDir, monthReal, sidecarName, SIDECAR_HEAD_BYTES))
          if (known !== undefined && stamp) rememberSidecarSession(sidecarPath, stamp, known)
        }
        if (known !== undefined && known !== sessionId) continue
        const sidecarText = safeReadFile(monthDir, monthReal, sidecarName, SAVE_RECEIPT_SIDECAR_MAX_BYTES)
        if (sidecarText === null) continue
        try {
          const sidecar = JSON.parse(sidecarText) as Record<string, unknown>
          if (stamp) rememberSidecarSession(sidecarPath, stamp, typeof sidecar.sessionId === 'string' ? sidecar.sessionId : null)
          if (sidecar.sessionId !== sessionId) continue
          if (sessionId.startsWith('phone_')) {
            const capture = sidecar.captureSource as Record<string, unknown> | undefined
            if (sidecar.sourceType !== PHONE_SOURCE_TYPE || sidecar.speakerPolicy !== 'anonymous' || capture?.version !== 1 || capture?.captureId !== sessionId || capture?.sessionId !== sessionId || capture?.sourceType !== PHONE_SOURCE_TYPE || capture?.speakerPolicy !== 'anonymous') continue
          }
          const filename = sidecarName.replace(/\.g2-chunks\.json$/, '.md')
          const markdown = safeReadFile(monthDir, monthReal, filename)
          if (markdown === null) continue
          const detail = parseMeeting(markdown, filename, month)
          const durationMs = typeof sidecar.durationMs === 'number' && Number.isFinite(sidecar.durationMs)
            ? Math.max(0, sidecar.durationMs)
            : 0
          return {
            ...(sidecar.sourceType === MAC_SOURCE_TYPE ? { captureId: sessionId, sourceType: MAC_SOURCE_TYPE } : sidecar.sourceType === PHONE_SOURCE_TYPE && PHONE_CAPTURE_ID.test(sessionId) && sidecar.speakerPolicy === 'anonymous' ? { captureId: sessionId, sourceType: PHONE_SOURCE_TYPE } : {}),
            filepath: join(monthDir, filename),
            sidecarPath: join(monthDir, sidecarName),
            filename,
            month,
            title: detail.title,
            domain: detail.domain,
            durationMin: Math.round(durationMs / 60_000),
            transferIntegrity: sidecar.transferIntegrity as TranscriptGapReport | null | undefined,
          }
        } catch {
          // Malformed diagnostic metadata is not a valid idempotency record.
        }
      }
    }
    return null
  }

  /**
   * `sessionMatch` filters BEFORE the cap (6.73.14: Mac rows were cut by the 200-row cap of every store row), and before
   * the markdown is read: the session comes from the sidecar's 4 KB head, so a list of Mac rows opens no G2 recording.
   * A `day` with no `month` reads only that day's month folder; save files every recording under its own date's month.
   */
  list(options: { limit?: number; domain?: string; month?: string; day?: string; sessionMatch?: (sessionId: string | undefined) => boolean } = {}): MeetingMeta[] {
    const scoped = Boolean(options.month || options.day)
    const limit = meetingListLimit(options.limit, scoped)
    const domain = options.domain ?? 'all'
    if (domain !== 'all' && !isSafeDomainName(domain)) {
      throw new MeetingStoreError('Invalid domain filter', 400, 'invalid_domain')
    }
    if (options.month && !MONTH_PATTERN.test(options.month)) {
      throw new MeetingStoreError('Invalid month filter', 400, 'invalid_month')
    }
    if (options.day && !DAY_PATTERN.test(options.day)) {
      throw new MeetingStoreError('Invalid day filter', 400, 'invalid_day')
    }
    const rootReal = this.rootRealpath()
    if (!rootReal) return []
    const meetings: MeetingMeta[] = []
    const onlyMonth = options.month ?? options.day?.slice(0, 7)

    for (const month of readdirSync(this.root).filter(name => MONTH_PATTERN.test(name)).sort().reverse()) {
      if (onlyMonth && month !== onlyMonth) continue
      const monthDir = join(this.root, month)
      const monthReal = safeDirectoryRealpath(monthDir, rootReal)
      if (!monthReal) continue
      for (const filename of readdirSync(monthDir).filter(name => SAFE_FILENAME_PATTERN.test(name)).sort().reverse()) {
        try {
          // Matched first when asked: the sidecar head is the cheap read, the markdown the expensive one.
          const matched = options.sessionMatch ? this.sidecarSessionId(monthDir, monthReal, filename) : undefined
          if (options.sessionMatch && !options.sessionMatch(matched)) continue
          const content = safeReadFile(monthDir, monthReal, filename)
          if (content === null) continue
          const detail = parseMeeting(content, filename, month)
          if (domain !== 'all' && detail.domain !== domain) continue
          if (options.day && detail.date !== options.day) continue
          const sessionId = options.sessionMatch ? matched : this.sidecarSessionId(monthDir, monthReal, filename)
          const time = storedMeetingTime(content, filename)
          meetings.push({ ...toMeta(detail, sessionId), ...(time ? { time } : {}) })
        } catch {
          // One unreadable/corrupt entry must not hide the rest of the store.
        }
      }
    }
    meetings.sort((left, right) => (
      right.date.localeCompare(left.date) || (right.time ?? '').localeCompare(left.time ?? '') || right.filename.localeCompare(left.filename)
    ))
    return meetings.slice(0, limit)
  }

  /** Folder names only. Used by the Control calendar pager. */
  listMonths(): string[] {
    const rootReal = this.rootRealpath()
    if (!rootReal) return []
    return readdirSync(this.root)
      .filter(name => MONTH_PATTERN.test(name) && safeDirectoryRealpath(join(this.root, name), rootReal))
      .sort()
      .reverse()
  }

  /**
   * How many recordings this store holds per day in one month.
   *
   * WITHOUT A DOMAIN this is a FILENAME scan: uncapped, opens nothing, and therefore able to
   * describe a whole month the 50-row list cannot. That property is why the calendar uses it.
   *
   * WITH A DOMAIN it has to read, because a recording's domain is inside the file and not in
   * its name. A count that ignored the filter answered "3 meetings" for a day whose filtered
   * list showed one, which is the 6.46.x upgrade bug: on a Mac with zero imports the
   * domain-filtered calendar counted every recording in the store, whatever domain it was.
   */
  listDayCounts(month: string, domain = 'all'): Array<{ date: string; count: number }> {
    if (!MONTH_PATTERN.test(month)) return []
    const rootReal = this.rootRealpath()
    if (!rootReal) return []
    const monthDir = join(this.root, month)
    const monthReal = safeDirectoryRealpath(monthDir, rootReal)
    if (!monthReal) return []
    if (domain !== 'all') {
      if (!isSafeDomainName(domain)) return []
      const counts = new Map<string, number>()
      // Deliberately NOT `list()`: that caps at 200 rows for a scoped query, and a day count
      // that silently stops counting is worse than one that costs a read. One month, heads
      // only, through the same safe reader the list uses.
      for (const filename of readdirSync(monthDir).filter(name => SAFE_FILENAME_PATTERN.test(name))) {
        try {
          const content = safeReadFileHead(monthDir, monthReal, filename, DOMAIN_HEAD_BYTES)
          if (content === null) continue
          if (parseField(content, 'Domain') !== domain) continue
          const date = filename.match(DAY_FILE_PREFIX)?.[1]
          if (!date) continue
          counts.set(date, (counts.get(date) ?? 0) + 1)
        } catch {
          // One unreadable entry must not hide the rest of the month.
        }
      }
      return [...counts.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([date, count]) => ({ date, count }))
    }
    return meetingDayCountsFromNames(
      readdirSync(monthDir).filter(name => SAFE_FILENAME_PATTERN.test(name) || name.endsWith('.md')),
    )
  }

  detail(domain: string, month: string, filename: string): MeetingDetail {
    if (!isSafeDomainName(domain)) {
      throw new MeetingStoreError('Invalid domain', 400, 'invalid_domain')
    }
    if (!MONTH_PATTERN.test(month)) {
      throw new MeetingStoreError('Invalid month', 400, 'invalid_month')
    }
    if (!SAFE_FILENAME_PATTERN.test(filename) || basename(filename) !== filename) {
      throw new MeetingStoreError('Invalid filename', 400, 'invalid_filename')
    }

    const rootReal = this.rootRealpath()
    if (!rootReal) throw new MeetingStoreError('Meeting not found', 404, 'meeting_not_found')
    const monthDir = join(this.root, month)
    const monthReal = safeDirectoryRealpath(monthDir, rootReal)
    if (!monthReal) throw new MeetingStoreError('Meeting not found', 404, 'meeting_not_found')
    const content = safeReadFile(monthDir, monthReal, filename)
    if (content === null) throw new MeetingStoreError('Meeting not found', 404, 'meeting_not_found')
    const detail = parseMeeting(content, filename, month)
    if (detail.domain !== domain) throw new MeetingStoreError('Meeting not found', 404, 'meeting_not_found')
    return detail
  }

  /** 6.64.0: the session in a stored recording's sidecar, for its context key only. The detail itself keeps its shape
   *  (no sessionId, its recordId unchanged). Undefined when the month, the file or the sidecar is not readable. */
  storedSessionId(month: string, filename: string): string | undefined {
    if (!MONTH_PATTERN.test(month) || !SAFE_FILENAME_PATTERN.test(filename) || basename(filename) !== filename) return undefined
    const rootReal = this.rootRealpath()
    if (!rootReal) return undefined
    const monthDir = join(this.root, month)
    const monthReal = safeDirectoryRealpath(monthDir, rootReal)
    if (!monthReal) return undefined
    return this.sidecarSessionId(monthDir, monthReal, filename)
  }

  private rootRealpath(): string | null {
    return existingRootRealpath(
      this.root,
      () => new MeetingStoreError('Unsafe recordings directory', 500, 'unsafe_recordings_store'),
    )
  }

  /** The sessionId recorded in a meeting's chunk sidecar, if it has one.
   *
   *  Matched with a regex over the file's head rather than JSON.parse: the goal
   *  is one small field, and parsing a megabyte of chunks per list row to reach
   *  it would make listing cost scale with total transcript size. */
  private sidecarSessionId(monthDir: string, monthReal: string, meetingFilename: string): string | undefined {
    const sidecarName = meetingFilename.replace(/\.md$/, '.g2-chunks.json')
    if (sidecarName === meetingFilename) return undefined
    const head = safeReadFileHead(monthDir, monthReal, sidecarName, SIDECAR_HEAD_BYTES)
    if (!head) return undefined
    const match = head.match(/"sessionId"\s*:\s*"([A-Za-z0-9:_-]{3,96})"/)
    return match ? match[1] : undefined
  }
}

let defaultMeetingStore: MeetingStore | null = null

export function getMeetingStore(): MeetingStore {
  defaultMeetingStore ??= new MeetingStore()
  return defaultMeetingStore
}
