/**
 * Optional COS operations meeting library.
 *
 * When configured, G2 "Review Meetings" reads markdown from a COS-style tree:
 *   {operationsDir}/{domain}/meetings/YYYY-MM/*.md
 *
 * Read resolution accepts COS_MEETINGS_ROOT as a direct YYYY-MM library.
 * Write/enrichment resolution remains COS_OPERATIONS_DIR, a legacy
 * multi-domain COS_MEETINGS_ROOT, then COS_SCRIPTS_DIR/...
 *
 * Standalone installs leave all of these unset and keep using MeetingStore
 * (~/.cos-glasses/data/recordings).
 */

import { closeSync, existsSync, lstatSync, openSync, readdirSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
import { discoveredDomains, domainAbbreviation as deriveAbbr, isSafeDomainName as safeName } from './domains.js'
import type { MeetingDetail, MeetingMeta } from './meeting-store.js'
import { MEETING_SOURCE_MAX_BYTES, meetingDayCountsFromNames, meetingListLimit } from './meeting-store.js'
import { meetingVoiceReview, parseSidecarListHead } from './meeting-voice-review.js'
import { dataPath } from './data-dir.js'
import { firefliesSidecarId, meetingContextFields, meetingContextKeys, type MeetingContextFields } from './meeting-context-keys.js'

/**
 * The four domains of ONE user's COS. Retained as the documented example layout
 * and as test material — never as the set this module will accept.
 */
export const EXAMPLE_MEETING_DOMAINS = ['quilt', 'sprocket_rocket', 'hermit_crabs', 'personal'] as const

/**
 * Domain resolution, safe-name checks and badges have exactly ONE definition
 * each, in `domains.ts`, shared with the meeting store and mirrored by the
 * Control picker. Re-exported because this module's callers import them.
 */
export { domainAbbreviation, isSafeDomainName } from './domains.js'

/** Immediate subdirectories of `operationsDir` holding a `meetings/` tree. */
export function discoverMeetingDomains(operationsDir: string): string[] {
  return discoveredDomains(operationsDir)
}

const DETAIL_CHUNK_ESTIMATE_CHARS = 1700

export type CosOperationsMeetingMeta = MeetingMeta & { time?: string }

export type MeetingLibraryLayout = 'direct' | 'multi_domain' | 'standalone' | 'invalid_explicit_root'

export interface MeetingLibraryInspection {
  layout: MeetingLibraryLayout
  root: string | null
  rootFingerprint: string | null
  meetingCount: number
  warnings: string[]
  domains: string[]
}

const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/
const MAX_LIST_CANDIDATES = 2_000
const MAX_LIST_FILE_BYTES = 100_000
const MAX_DETAIL_FILE_BYTES = 10 * 1024 * 1024

function rootFingerprint(root: string): string {
  return createHash('sha256').update(root).digest('hex').slice(0, 16)
}

function safeRoot(path: string): string | null {
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null
    return realpathSync(path)
  } catch { return null }
}

function safeChildDirectory(parentReal: string, path: string): string | null {
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null
    const real = realpathSync(path)
    return dirname(real) === parentReal ? real : null
  } catch { return null }
}

function safeRegularFile(parentReal: string, path: string, maxBytes = MAX_LIST_FILE_BYTES): string | null {
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > maxBytes) return null
    const real = realpathSync(path)
    if (dirname(real) !== parentReal) return null
    return readFileSync(real, 'utf8')
  } catch { return null }
}

function safeBoundedRegularFile(parentReal: string, path: string, maxReadBytes: number): { content: string; truncated: boolean } | null {
  let fd: number | null = null
  try {
    const stat = lstatSync(path)
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_DETAIL_FILE_BYTES) return null
    const real = realpathSync(path)
    if (dirname(real) !== parentReal) return null
    fd = openSync(real, 'r')
    const buffer = Buffer.alloc(Math.min(maxReadBytes, stat.size))
    const read = readSync(fd, buffer, 0, buffer.length, 0)
    return { content: buffer.subarray(0, read).toString('utf8'), truncated: stat.size > read }
  } catch { return null }
  finally {
    if (fd !== null) { try { closeSync(fd) } catch { /* already closed */ } }
  }
}

export function inspectMeetingLibraryPath(path: string): MeetingLibraryInspection {
  const requested = resolve(path)
  const root = safeRoot(requested)
  if (!root) {
    return { layout: 'invalid_explicit_root', root: null, rootFingerprint: null, meetingCount: 0, warnings: ['folder is missing, unreadable, or unsafe'], domains: [] }
  }
  const entries = (() => { try { return readdirSync(root) } catch { return [] } })()
  const directMonths = entries.filter(name => MONTH_PATTERN.test(name) && safeChildDirectory(root, join(root, name))).sort()
  const domains = entries.filter(safeName).filter(name => {
    const domainReal = safeChildDirectory(root, join(root, name))
    if (!domainReal) return false
    return safeChildDirectory(domainReal, join(domainReal, 'meetings')) != null
  }).sort()
  const warnings: string[] = []
  if (directMonths.length > 0 && domains.length > 0) {
    return { layout: 'invalid_explicit_root', root, rootFingerprint: rootFingerprint(root), meetingCount: 0, warnings: ['folder mixes direct months and domain/meetings trees'], domains }
  }
  const layout: MeetingLibraryLayout = directMonths.length > 0 ? 'direct' : domains.length > 0 ? 'multi_domain' : 'invalid_explicit_root'
  if (layout === 'invalid_explicit_root') {
    const nearMisses = entries.filter(safeName).filter(name => {
      const child = safeChildDirectory(root, join(root, name))
      if (!child) return false
      try {
        return readdirSync(child).some(entry => MONTH_PATTERN.test(entry) && safeChildDirectory(child, join(child, entry)))
      } catch { return false }
    })
    warnings.push(nearMisses.length > 0
      ? `missing meetings/ inside: ${nearMisses.slice(0, 6).join(', ')}`
      : 'expected YYYY-MM folders or <domain>/meetings/YYYY-MM')
  }
  return { layout, root, rootFingerprint: rootFingerprint(root), meetingCount: 0, warnings, domains }
}

/** Enough to clear the sidecar's leading metadata keys whatever their order. */
const SIDECAR_HEAD_BYTES = 4096

/**
 * The sessionId recorded in a meeting's chunk sidecar, if it has one.
 *
 * Carried on the list so a Control row can open the per-meeting speaker review,
 * which is keyed on the session rather than the filename.
 *
 * Reads only the head. A sidecar for a 32-minute meeting is ~1.3 MB, so reading
 * them whole would make listing cost scale with total transcript size — and this
 * lister already reads every markdown file it finds.
 */
export function sidecarListHints(monthDir: string, meetingFilename: string): {
  sessionId?: string
  speakers: string[]
} {
  const sidecarName = meetingFilename.replace(/\.md$/, '.g2-chunks.json')
  if (sidecarName === meetingFilename) return { speakers: [] }
  const path = join(monthDir, sidecarName)
  let fd: number | null = null
  try {
    const linkStat = lstatSync(path)
    if (linkStat.isSymbolicLink() || !linkStat.isFile() || linkStat.size === 0) return { speakers: [] }
    const real = realpathSync(path)
    if (dirname(real) !== realpathSync(monthDir)) return { speakers: [] }
    const stat = statSync(real)
    fd = openSync(path, 'r')
    const buffer = Buffer.alloc(Math.min(SIDECAR_HEAD_BYTES, stat.size))
    const read = readSync(fd, buffer, 0, buffer.length, 0)
    return parseSidecarListHead(buffer.subarray(0, read).toString('utf8'))
  } catch {
    return { speakers: [] }
  } finally {
    if (fd !== null) { try { closeSync(fd) } catch { /* already closed */ } }
  }
}

export function sidecarSessionId(monthDir: string, meetingFilename: string): string | undefined {
  return sidecarListHints(monthDir, meetingFilename).sessionId
}

// ── Merged-scribe markers (6.47.0, apply mode) ───────────────────────────────
//
// On a Mac with the COS pipeline the merge is spliced INTO the existing Fireflies
// scribe rather than written as a new record, so there is no `.derived.json` to
// read and the scribe itself has to say what it holds. The pipeline writes four
// markers (WS8 step 4); these two are the ones a row identity needs.
//
// WHY THE SCRIBE AND NOT A SIDECAR. A merged scribe replaced a Fireflies scribe,
// which never had a `.g2-chunks.json`. Its G2 sidecar stays beside the retired
// standalone capture, so the only place that says "this file holds session X" is
// the file.

/** `<!-- g2-session: <sessionId> -->`, once per G2 capture the scribe holds. */
export const G2_SESSION_MARKER = /<!--\s*g2-session:\s*([A-Za-z0-9:_-]{3,96})\s*-->/g
/** `<!-- merge-action: <actionId> -->`, so Control can offer the merge's Undo. */
export const MERGE_ACTION_MARKER = /<!--\s*merge-action:\s*([A-Za-z0-9_-]{1,64})\s*-->/

/** Every session a merged scribe declares, in the order it declares them. */
export function mergedScribeSessions(content: string): string[] {
  const sessions: string[] = []
  for (const match of content.matchAll(G2_SESSION_MARKER)) {
    if (!sessions.includes(match[1])) sessions.push(match[1])
  }
  return sessions
}

/** The action a merged scribe was written by, when it declares one. */
export function mergedScribeActionId(content: string): string | undefined {
  return content.match(MERGE_ACTION_MARKER)?.[1]
}

function envPath(name: string): string | null {
  const raw = process.env[name]?.trim()
  if (!raw) return null
  return resolve(raw)
}

/** Resolve the COS operations directory, or null in standalone mode.
 * Reads process.env on each call so tests and Control env updates stay live. */
export function resolveCosOperationsDir(): string | null {
  const operations = envPath('COS_OPERATIONS_DIR')
  if (operations && inspectMeetingLibraryPath(operations).layout === 'multi_domain') return safeRoot(operations)
  // Backward compatibility: before 6.21.33 COS_MEETINGS_ROOT was documented as
  // an alias for COS_OPERATIONS_DIR. Preserve that meaning only for a real
  // multi-domain tree; a direct library is never a write destination.
  const legacy = envPath('COS_MEETINGS_ROOT')
  if (legacy && inspectMeetingLibraryPath(legacy).layout === 'multi_domain') return safeRoot(legacy)
  const scriptsDir = envPath('COS_SCRIPTS_DIR')
  if (scriptsDir) {
    const inferred = resolve(scriptsDir, '..')
    if (inspectMeetingLibraryPath(inferred).layout === 'multi_domain') return safeRoot(inferred)
  }
  return null
}

export function cosOperationsMeetingsConfigured(): boolean {
  return resolveCosOperationsDir() != null
}

export function resolveMeetingLibrary(): MeetingLibraryInspection {
  const explicit = envPath('COS_MEETINGS_ROOT')
  if (explicit) return inspectMeetingLibraryPath(explicit)
  const operations = resolveCosOperationsDir()
  if (operations) return inspectMeetingLibraryPath(operations)
  return { layout: 'standalone', root: null, rootFingerprint: null, meetingCount: 0, warnings: [], domains: [] }
}

export function meetingLibraryConfigured(): boolean {
  const layout = resolveMeetingLibrary().layout
  return layout === 'direct' || layout === 'multi_domain'
}

function boundedMeetingSource(content: string): { sourceContent: string; sourceTruncated: boolean } {
  const bytes = Buffer.from(content, 'utf8')
  if (bytes.length <= MEETING_SOURCE_MAX_BYTES) return { sourceContent: content, sourceTruncated: false }
  let end = MEETING_SOURCE_MAX_BYTES
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end -= 1
  return { sourceContent: bytes.subarray(0, end).toString('utf8'), sourceTruncated: true }
}

function parseDurationMinutes(duration: string): number | undefined {
  if (!duration) return undefined
  const normalized = duration.toLowerCase()
  const colonMatch = normalized.match(/\b(\d+):(\d{2})\b/)
  if (colonMatch) return Number(colonMatch[1]) * 60 + Number(colonMatch[2])

  let total = 0
  const hourMatch = normalized.match(/(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/)
  if (hourMatch) total += Math.round(Number(hourMatch[1]) * 60)

  const minuteMatch = normalized.match(/(\d+)\s*(?:m|min|mins|minute|minutes)\b/)
  if (minuteMatch) total += Number(minuteMatch[1])

  if (total > 0) return total

  const bareNumber = normalized.match(/^\s*(\d+)\s*$/)
  return bareNumber ? Number(bareNumber[1]) : undefined
}

function normalizeMeetingTime(hourText: string, minuteText: string, meridiemText = ''): string | undefined {
  let hour = Number(hourText)
  const minute = Number(minuteText)
  if (!Number.isInteger(hour) || !Number.isInteger(minute) || minute < 0 || minute > 59) return undefined
  const meridiem = meridiemText.trim().toUpperCase()
  if (meridiem) {
    if (hour < 1 || hour > 12 || !['AM', 'PM'].includes(meridiem)) return undefined
    if (meridiem === 'AM' && hour === 12) hour = 0
    if (meridiem === 'PM' && hour !== 12) hour += 12
  } else if (hour < 0 || hour > 23) {
    return undefined
  }
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`
}

export function extractMeetingDateTime(content: string, filename: string): { date: string; time?: string } {
  const header = content.split(/^##[ \t]+Transcript[ \t]*\r?$/im, 1)[0]
  const metadata = header.match(/\*\*Date(?::)?\*\*[ \t]*(?:\|[ \t]*)?((?:19|20)\d{2}-\d{2}-\d{2})(?:[ T]+(\d{1,2}):(\d{2})(?:[ \t]*([AP]M))?)?/i)
  const g2 = filename.match(/_((?:19|20)\d{2}-\d{2}-\d{2})_(\d{2})(\d{2})(?:\D|$)/)
  if (metadata) {
    // A Date row can itself live under a Metadata heading. Only read a separate
    // Time from that metadata block, excluding later summary or transcript tables.
    const dateBlock = header.slice(metadata.index).split(/^#{1,6}[ \t]+/m, 1)[0]
    const clock = dateBlock.match(/^[ \t]*\|?[ \t]*\*\*Time(?::)?\*\*[ \t]*(?:\|[ \t]*)?(\d{1,2}):(\d{2})(?:[ \t]*([AP]M))?[ \t]*\|?[ \t]*\r?$/im)
    const time = metadata[2] ? normalizeMeetingTime(metadata[2], metadata[3], metadata[4])
      : clock ? normalizeMeetingTime(clock[1], clock[2], clock[3]) : undefined
    if (time) return { date: metadata[1], time }
    if (g2?.[1] !== metadata[1]) return { date: metadata[1] }
  }

  if (g2) {
    const time = normalizeMeetingTime(g2[2], g2[3])
    return { date: g2[1], ...(time ? { time } : {}) }
  }

  const dateMatch = filename.match(/^((?:19|20)\d{2}-\d{2}-\d{2})/)
  return { date: dateMatch ? dateMatch[1] : 'unknown' }
}

export function compareMeetingsNewestFirst(a: CosOperationsMeetingMeta, b: CosOperationsMeetingMeta): number {
  const aKey = `${a.date || '0000-00-00'}T${a.time || '00:00'}`
  const bKey = `${b.date || '0000-00-00'}T${b.time || '00:00'}`
  return bKey.localeCompare(aKey)
    || b.filename.localeCompare(a.filename)
    || b.domain.localeCompare(a.domain)
}

export function matchRenamedMeetingFilename(
  requestedFilename: string,
  candidates: Array<{ filename: string; content: string }>,
): string | undefined {
  const requested = extractMeetingDateTime('', requestedFilename)
  if (requested.date === 'unknown' || !requested.time) return undefined
  const matches = candidates.filter(candidate => {
    const timestamp = extractMeetingDateTime(candidate.content, candidate.filename)
    return timestamp.date === requested.date && timestamp.time === requested.time
  })
  return matches.length === 1 ? matches[0].filename : undefined
}

function parseMeetingMeta(content: string, filename: string, domain: string): CosOperationsMeetingMeta {
  const name = basename(filename, '.md')
  const titleMatch = content.match(/^#\s+(.+)$/m)
  let title: string
  if (titleMatch) {
    title = titleMatch[1].trim()
  } else {
    const parts = name.split('_').slice(1)
    title = parts.join(' ').slice(0, 50)
  }

  const { date, time } = extractMeetingDateTime(content, filename)
  const sourceMatch = content.match(/\*\*Source\*\*\s*\|\s*(.+)/i)
    || content.match(/\*\*Source:\*\*\s*(.+)/i)
  const source = sourceMatch ? sourceMatch[1].replace(/\s*\|?\s*$/, '').trim() : ''

  const durationMatch = content.match(/\*\*Duration\*\*\s*\|\s*(.+)/i)
    || content.match(/\*\*Duration:\*\*\s*(.+)/i)
  const duration = durationMatch ? durationMatch[1].replace(/\s*\|?\s*$/, '').trim() : ''
  const durationMinutes = parseDurationMinutes(duration)

  return {
    filename,
    title: title || 'Untitled Meeting',
    date,
    ...(time ? { time } : {}),
    domain,
    domainAbbr: deriveAbbr(domain),
    source,
    duration,
    durationMinutes,
    month: '',
  }
}

function extractSummary(content: string): string {
  const summaryMatch = content.match(/## Summary\s*\n([\s\S]*?)(?=\n##|\n$|$)/)
  if (summaryMatch) return summaryMatch[1].trim().slice(0, 2000)
  return ''
}

function extractTopics(content: string): string[] {
  const topicsMatch = content.match(/## Topics Discussed\s*\n([\s\S]*?)(?=\n##|\n$|$)/)
  if (!topicsMatch) return []
  return topicsMatch[1]
    .split('\n')
    .filter(l => l.trim().startsWith('-') || l.trim().startsWith('*'))
    .map(l => l.replace(/^[-*]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 10)
}

function extractActionItems(content: string): Array<{ task: string; owner: string }> {
  const actionsMatch = content.match(/## (?:Action Items|Tasks|Next Steps)\s*\n([\s\S]*?)(?=\n##|\n$|$)/)
  if (!actionsMatch) return []
  return actionsMatch[1]
    .split('\n')
    .filter(l => l.trim().startsWith('-') || l.trim().startsWith('*') || l.trim().match(/^\[/))
    .map(l => {
      const cleaned = l.replace(/^[-*]\s*/, '').replace(/^\[.\]\s*/, '').replace(/`\[REVIEW\]`\s*/i, '').trim()
      const ownerMatch = cleaned.match(/\(\*\*(.+?)\*\*\)\s*$/)
      const owner = ownerMatch ? ownerMatch[1] : ''
      const task = ownerMatch ? cleaned.replace(ownerMatch[0], '').trim() : cleaned
      return { task, owner }
    })
    .filter(i => i.task.length > 0)
    .slice(0, 15)
}

function extractDecisions(content: string): string[] {
  const match = content.match(/## Decisions(?: Made)?\s*\n([\s\S]*?)(?=\n##|\n$|$)/)
  if (!match) return []
  return match[1]
    .split('\n')
    .filter(l => l.trim().startsWith('-') || l.trim().startsWith('*'))
    .map(l => l.replace(/^[-*]\s*/, '').trim())
    .filter(Boolean)
    .slice(0, 10)
}

function extractAttendees(content: string): string[] {
  const match = content.match(/## Attendees\s*\n([\s\S]*?)(?=\n##|\n$|$)/)
  if (!match) return []
  return match[1]
    .split('\n')
    .filter(l => l.trim().startsWith('-') || l.trim().startsWith('*'))
    .map(l => {
      const cleaned = l.replace(/^[-*]\s*/, '').trim()
      const nameMatch = cleaned.match(/^\*\*(.+?)\*\*/) || cleaned.match(/^([^(]+)/)
      return nameMatch ? nameMatch[1].trim() : cleaned
    })
    .filter(Boolean)
    .slice(0, 20)
}

function withMeetingListInsights(meta: CosOperationsMeetingMeta, content: string): CosOperationsMeetingMeta {
  const summary = extractSummary(content)
  const topics = extractTopics(content)
  const decisions = extractDecisions(content)
  const actionItems = extractActionItems(content)
  const attendees = extractAttendees(content)
  const header = `${meta.title}\n${meta.date}${meta.time ? ` ${meta.time}` : ''} • ${meta.domainAbbr} • ${meta.duration || meta.source}\n\n`
  const detailCharEstimate = [
    header,
    summary,
    topics.join('\n'),
    decisions.join('\n'),
    actionItems.map(a => `${a.owner ? `[${a.owner}] ` : ''}${a.task}`).join('\n'),
    attendees.join(', '),
  ].join('\n\n').trim().length

  return {
    ...meta,
    detailCharEstimate,
    estimatedDetailPages: Math.max(1, Math.ceil(detailCharEstimate / DETAIL_CHUNK_ESTIMATE_CHARS)),
    topicCount: topics.length,
    decisionCount: decisions.length,
    actionCount: actionItems.length,
    attendeeCount: attendees.length,
  }
}

/**
 * Locate a meeting in the operations tree by the sessionId in its sidecar.
 *
 * Needed because the same session exists in BOTH trees under different names:
 * the standalone store keeps the raw capture name ("G2 Recording 2026-08-02
 * 1717") while operations holds the titled copy ("Family Dinner And
 * Commonwealth Games"). The meetings list reads operations, so anything keyed on
 * a session has to resolve there too or the same meeting shows two different
 * titles depending on which surface you are looking at.
 *
 * Scans sidecar heads rather than parsing them, so the cost is a 4 KB read per
 * candidate and not the transcript.
 *
 * A MERGED SCRIBE OUTRANKS AN ORPHAN SIDECAR (6.47.0). Applying a merge splices
 * the capture into the Fireflies scribe and then RETIRES the G2 standalone
 * scribe, leaving its `.g2-chunks.json` behind with no markdown beside it. The
 * chunks are still the evidence — that sidecar is what the speaker review reads —
 * but the readable meeting is now the merged scribe, so this returns the orphan's
 * sidecar path with the merged scribe's path, filename and title. Without that,
 * naming a voice on a merged meeting opened a file that no longer existed.
 *
 * ...AND ITS DOMAIN AND MONTH (6.61.2). The merged scribe may sit in another
 * domain folder than the sidecar, and `domain`, `month` and `filename` are what
 * every caller builds the `ops:` recordId from, so all three describe the merged
 * scribe: the same recordId the meetings list shows for that row. `sidecarPath`
 * stays the capture's, wherever it is.
 */
export function findCosOperationsMeetingBySessionId(sessionId: string): {
  sidecarPath: string
  meetingPath: string
  filename: string
  domain: string
  month: string
  title: string
  /**
   * 6.61.2. Set only when MORE THAN ONE meeting declares this session through
   * `<!-- g2-session -->`: their operations-relative paths. The record then
   * describes the capture alone, exactly as an unresolved merge does, because
   * picking one of them would write a correction into a meeting chosen by
   * directory order.
   */
  mergedScribeConflict?: string[]
} | null {
  const operationsDir = resolveCosOperationsDir()
  if (!operationsDir) return null

  const domains = discoverMeetingDomains(operationsDir)
  for (const domain of domains) {
    const meetingsBase = join(operationsDir, domain, 'meetings')
    let months: string[]
    try {
      months = readdirSync(meetingsBase).filter(d => MONTH_PATTERN.test(d)).sort().reverse()
    } catch { continue }

    for (const month of months) {
      const monthDir = join(meetingsBase, month)
      let sidecars: string[]
      try {
        sidecars = readdirSync(monthDir).filter(f => f.endsWith('.g2-chunks.json') && !ICLOUD_CONFLICT_COPY.test(f)).sort().reverse()
      } catch { continue }

      for (const sidecarName of sidecars) {
        const meetingFilename = sidecarName.replace(/\.g2-chunks\.json$/, '.md')
        if (sidecarSessionId(monthDir, meetingFilename) !== sessionId) continue
        const sidecarPath = join(monthDir, sidecarName)
        let meetingPath = join(monthDir, meetingFilename)
        let resolvedFilename = meetingFilename
        let resolvedDomain = domain
        let resolvedMonth = month
        let mergedScribeConflict: string[] | undefined
        let content: string | null = null
        // Capture identity belongs to the exact marker, independent of raw-file retirement.
        const merged = resolveMergedScribe(operationsDir, domains, month, sidecarName, sessionId)
        if (merged.status === 'resolved') {
          resolvedDomain = merged.domain
          resolvedMonth = merged.month
          resolvedFilename = merged.filename
          meetingPath = merged.path
          content = merged.content
        } else {
          if (merged.status === 'ambiguous') mergedScribeConflict = merged.claimants
          try { content = readFileSync(meetingPath, 'utf-8') } catch { /* capture remains readable through its sidecar */ }
        }
        let title = resolvedFilename.replace(/\.md$/, '')
        const heading = content?.slice(0, 4000).match(/^#\s+(.+)$/m)?.[1]?.trim()
        if (heading) title = heading
        return {
          sidecarPath,
          meetingPath,
          filename: resolvedFilename,
          domain: resolvedDomain,
          month: resolvedMonth,
          title,
          ...(mergedScribeConflict ? { mergedScribeConflict } : {}),
        }
      }
    }
  }
  return null
}

// ── Merged-scribe resolution across domains (6.61.2) ────────────────────────
//
// 6.47.0 looked for the merged scribe only in the sidecar's own folder. On
// 2026-10-02, 65 of the 199 merged scribes on the author's Mac sat in a
// different DOMAIN folder from their capture (38 personal -> quilt, 11 personal
// -> hermit_crabs, 9 personal -> sprocket_rocket, 7 between hermit_crabs,
// sprocket_rocket and quilt), so those sessions resolved to the retired
// standalone filename: the speaker review named a record the meetings list does
// not show, and every correction either 409'd on `record_source_mismatch` or
// renamed the voice in the sidecar alone.
//
// IDENTITY IS THE MARKER. A scribe holds a session only if it carries
// `<!-- g2-session: <exact id> -->`. No filename, title or date is ever a match,
// and two scribes declaring one session resolve to neither.

/**
 * iCloud conflict copies ("Chris_Miles_Sync 2.md", "x 2.g2-chunks.json").
 * Never canonical, and a copy of a merged scribe carries the same markers as the
 * original, so counting it would turn every conflict copy into a duplicate claim.
 */
const ICLOUD_CONFLICT_COPY = / \d+(\.[A-Za-z0-9-]+)*\.(md|json)$/

function shiftMonth(month: string, by: number): string {
  const [year, monthNumber] = month.split('-').map(Number)
  const index = year * 12 + (monthNumber - 1) + by
  return `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}`
}

/**
 * The month folders a merged scribe for this capture can sit in.
 *
 * The capture's own month, always. Measured on 2026-10-02: all 199 merged
 * scribes carry the capture's own date (0 of 199 a day off) and the nearest any
 * capture came to a month edge was 7.5 hours. So a merge can land in another
 * month only when the capture sits on a month's first or last day (a call that
 * began before midnight and a capture that began after it, or the reverse), and
 * those two days also search the neighbouring month. A sidecar whose name does
 * not carry a date inside its own month searches both neighbours, because
 * nothing says which way it leans. Never a `2026-09 2` folder: every name here
 * is built, not listed.
 */
export function mergedScribeMonthsFor(sidecarMonth: string, sidecarFilename: string): string[] {
  if (!MONTH_PATTERN.test(sidecarMonth)) return []
  const date = /^(\d{4}-\d{2})-(\d{2})/.exec(sidecarFilename)
  if (!date || date[1] !== sidecarMonth) {
    return [sidecarMonth, shiftMonth(sidecarMonth, -1), shiftMonth(sidecarMonth, 1)]
  }
  const day = Number(date[2])
  const [year, monthNumber] = sidecarMonth.split('-').map(Number)
  const lastDay = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate()
  const months = [sidecarMonth]
  if (day === 1) months.push(shiftMonth(sidecarMonth, -1))
  if (day === lastDay) months.push(shiftMonth(sidecarMonth, 1))
  return months
}

// The cost guard. A cold lookup reads every scribe in the months above across
// every domain (about 300 files and 11 MB for a busy month on the author's Mac);
// a warm one stats them and reads nothing. A month's listing is reused while the
// folder's own stamp is unchanged, and a scribe's markers while ITS stamp is,
// so an in-place edit that leaves the folder's mtime alone is still seen.
interface ScribeClaimEntry { stamp: string; sessions: readonly string[] }
interface MonthListingEntry { stamp: string; names: string[] }
const scribeClaimCache = new Map<string, ScribeClaimEntry>()
const monthListingCache = new Map<string, MonthListingEntry>()
let scribeClaimReads = 0

function statStamp(stat: { ino: number; size: number; mtimeMs: number; ctimeMs: number }): string {
  return `${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`
}

/** Every canonical scribe in one month folder that declares at least one session. */
function scribeClaimsIn(monthDir: string): Array<{ filename: string; sessions: readonly string[] }> {
  let dirStamp: string
  try {
    dirStamp = statStamp(statSync(monthDir))
  } catch {
    for (const name of monthListingCache.get(monthDir)?.names ?? []) scribeClaimCache.delete(join(monthDir, name))
    monthListingCache.delete(monthDir)
    return []
  }
  let listing = monthListingCache.get(monthDir)
  if (!listing || listing.stamp !== dirStamp) {
    let names: string[]
    try {
      names = readdirSync(monthDir)
        .filter(name => name.endsWith('.md') && !ICLOUD_CONFLICT_COPY.test(name))
        .sort()
        .slice(0, MAX_LIST_CANDIDATES)
    } catch {
      return []
    }
    const kept = new Set(names)
    for (const old of listing?.names ?? []) if (!kept.has(old)) scribeClaimCache.delete(join(monthDir, old))
    listing = { stamp: dirStamp, names }
    monthListingCache.set(monthDir, listing)
  }
  const claims: Array<{ filename: string; sessions: readonly string[] }> = []
  for (const filename of listing.names) {
    const path = join(monthDir, filename)
    let stat: ReturnType<typeof statSync>
    try {
      stat = statSync(path)
    } catch { continue }
    // A FIFO or a folder named *.md is never read: a FIFO would block the server.
    if (!stat.isFile()) continue
    const stamp = statStamp(stat)
    let entry = scribeClaimCache.get(path)
    if (!entry || entry.stamp !== stamp) {
      let content: string
      try {
        content = readFileSync(path, 'utf-8')
      } catch { continue }
      scribeClaimReads++
      // A paired Mac/G2 transcript has two independent word clocks. Source edits must resolve to the original capture.
      entry = { stamp, sessions: content.includes('<!-- cos-mac-g2-pair:v1 -->') ? [] : mergedScribeSessions(content) }
      scribeClaimCache.set(path, entry)
    }
    if (entry.sessions.length > 0) claims.push({ filename, sessions: entry.sessions })
  }
  return claims
}

/** How much work the marker cache has done. Diagnostics and the cost tests read it. */
export function mergedScribeCacheStats(): { reads: number; scribes: number; months: number } {
  return { reads: scribeClaimReads, scribes: scribeClaimCache.size, months: monthListingCache.size }
}

/** Drop the marker cache. Tests use it to measure a cold lookup. */
export function resetMergedScribeCache(): void {
  scribeClaimCache.clear()
  monthListingCache.clear()
  scribeClaimReads = 0
}

export type MergedScribeResolution =
  | { status: 'resolved'; domain: string; month: string; filename: string; path: string; content: string }
  | { status: 'none' }
  | { status: 'ambiguous'; claimants: string[] }

/**
 * The ONE scribe, in any domain, that declares `sessionId` through
 * `<!-- g2-session -->`. Two or more is `ambiguous` and resolves to none of them.
 *
 * `read` is the final read of the chosen scribe. Injectable so a test can stand
 * in for a scribe rewritten between the scan and this read.
 */
export function resolveMergedScribe(
  operationsDir: string,
  domains: readonly string[],
  sidecarMonth: string,
  sidecarFilename: string,
  sessionId: string,
  read: (path: string) => string = path => readFileSync(path, 'utf-8'),
): MergedScribeResolution {
  const months = mergedScribeMonthsFor(sidecarMonth, sidecarFilename)
  const found: Array<{ domain: string; month: string; filename: string }> = []
  for (const domain of domains) {
    for (const month of months) {
      for (const claim of scribeClaimsIn(join(operationsDir, domain, 'meetings', month))) {
        if (claim.sessions.includes(sessionId)) found.push({ domain, month, filename: claim.filename })
      }
    }
  }
  if (found.length === 0) return { status: 'none' }
  if (found.length > 1) {
    const claimants = found.map(f => `${f.domain}/meetings/${f.month}/${f.filename}`)
    // Once per lookup, and lookups happen on a person's action (opening the
    // speaker panel, a correction), never in a loop.
    console.warn(`[meetings] merged_scribe_ambiguous: ${claimants.length} meetings declare session ${sessionId} (${claimants.join(', ')}); using the capture alone until one is fixed`)
    return { status: 'ambiguous', claimants }
  }
  const only = found[0]
  const path = join(operationsDir, only.domain, 'meetings', only.month, only.filename)
  let content: string
  try {
    content = read(path)
  } catch {
    return { status: 'none' }
  }
  // The cache is a hint; the file just read is the identity.
  if (!mergedScribeSessions(content).includes(sessionId)) return { status: 'none' }
  return { status: 'resolved', ...only, path, content }
}

// ── Meeting context keys (6.64.0) ───────────────────────────────────────────
//
// What a meeting's dropped files are filed under in COS Control. See `meeting-context-keys.ts` for why the key is read
// from source ids and never written. Two live meetings with the same PRIMARY key are ambiguous, so the list and the
// detail both need to know how many meetings claim each primary key across every domain: that index is kept per month
// folder and recomputed only when the folder's own stamp moves (every writer of meetings renames into place, so a new or
// renamed meeting moves it). A warm read is one stat per month folder.

/** The ordered keys for one canonical meeting, from what sits beside it and what it declares. */
function meetingKeysFor(monthDir: string, filename: string, content: string | null, recordingsRoot: string | null, month: string): string[] {
  let sessionId = sidecarListHints(monthDir, filename).sessionId
  if (!sessionId && recordingsRoot) {
    const fallbackDir = join(recordingsRoot, month)
    if (existsSync(fallbackDir)) sessionId = sidecarListHints(fallbackDir, filename).sessionId
  }
  const firefliesId = firefliesSidecarId(monthDir, filename)
  // The file is read for its markers only when neither sidecar names it: the primary key is then the first it declares.
  let declared: string[] = []
  if (content !== null) declared = mergedScribeSessions(content)
  else if (!sessionId && !firefliesId) {
    try { declared = mergedScribeSessions(readFileSync(join(monthDir, filename), 'utf-8')) } catch { declared = [] }
  }
  return meetingContextKeys({ g2SessionId: sessionId, firefliesId, declared })
}

interface PrimaryKeyMonth { stamp: string; primaries: string[]; builtAt: number }
const primaryKeyCache = new Map<string, PrimaryKeyMonth>()
let primaryKeyReads = 0
/** A month is re-read at least this often even when its folder's stamp has not moved: a sidecar rewritten in place
 *  leaves the folder alone (QA 2026-10-06). One month re-read costs about 3 ms. */
const PRIMARY_KEY_MAX_AGE_MS = 60_000

/** The primary key a meeting's OWN sidecars give it, or undefined. A meeting that only declares `<!-- g2-session -->`
 *  markers (a merged scribe with no sidecar) claims nothing here: it holds those captures, and counting it would make
 *  every merge whose captures are not yet retired read as two meetings fighting over one key (QA 2026-10-06). It also
 *  means the index never reads a meeting body, so a cold build costs 4 KB heads only. */
function sidecarPrimaryKey(monthDir: string, filename: string, recordingsRoot: string | null, month: string): string | undefined {
  let sessionId = sidecarListHints(monthDir, filename).sessionId
  if (!sessionId && recordingsRoot) {
    const fallbackDir = join(recordingsRoot, month)
    if (existsSync(fallbackDir)) sessionId = sidecarListHints(fallbackDir, filename).sessionId
  }
  return meetingContextKeys({ g2SessionId: sessionId, firefliesId: firefliesSidecarId(monthDir, filename) })[0]
}

/** How many live, canonical meetings take each key as their PRIMARY key from their own sidecars, across every domain. */
export function meetingPrimaryKeyClaims(operationsDir: string, recordingsRoot: string | null = dataPath('recordings')): Map<string, number> {
  const claims = new Map<string, number>()
  for (const domain of discoverMeetingDomains(operationsDir)) {
    const meetingsBase = join(operationsDir, domain, 'meetings')
    let months: string[]
    try { months = readdirSync(meetingsBase).filter(name => MONTH_PATTERN.test(name)) } catch { continue }
    for (const month of months) {
      const monthDir = join(meetingsBase, month)
      let stamp: string
      try { stamp = statStamp(statSync(monthDir)) } catch { primaryKeyCache.delete(monthDir); continue }
      let entry = primaryKeyCache.get(monthDir)
      if (!entry || entry.stamp !== stamp || Date.now() - entry.builtAt > PRIMARY_KEY_MAX_AGE_MS) {
        let names: string[] = []
        try {
          names = readdirSync(monthDir).filter(name => name.endsWith('.md') && !ICLOUD_CONFLICT_COPY.test(name)).slice(0, MAX_LIST_CANDIDATES)
        } catch { names = [] }
        const primaries: string[] = []
        for (const name of names) {
          primaryKeyReads++
          const key = sidecarPrimaryKey(monthDir, name, recordingsRoot, month)
          if (key) primaries.push(key)
        }
        entry = { stamp, primaries, builtAt: Date.now() }
        primaryKeyCache.set(monthDir, entry)
      }
      for (const key of entry.primaries) claims.set(key, (claims.get(key) ?? 0) + 1)
    }
  }
  return claims
}

/** Diagnostics and the cost tests. */
export function meetingPrimaryKeyCacheStats(): { months: number; reads: number } {
  return { months: primaryKeyCache.size, reads: primaryKeyReads }
}
export function resetMeetingPrimaryKeyCache(): void {
  primaryKeyCache.clear()
  primaryKeyReads = 0
}

/** A meeting's context fields, given its keys and the claims index. The index counts meetings whose OWN sidecar gives
 *  the key; a markers-only scribe is not in it, so beside its one live capture it reads 1 (fine), and beside two live
 *  copies of that capture it reads 2: its key is contested, so it is ambiguous too. */
function contextFieldsFor(filename: string, keys: string[], claims: Map<string, number>): MeetingContextFields {
  return meetingContextFields(keys, {
    conflictCopy: ICLOUD_CONFLICT_COPY.test(filename),
    claimants: keys.length > 0 ? claims.get(keys[0]) ?? 1 : 1,
  })
}

export type MeetingLibraryRecord = NonNullable<ReturnType<typeof findCosOperationsMeetingBySessionId>> & {
  recordId?: string
  librarySource?: 'direct_library' | 'cos_operations'
  mutable?: boolean
}

/** Read resolver for direct libraries. Mutations must require recordId and
 * mutable=true; the legacy operations resolver above remains writable. */
export function findDirectLibraryMeetingBySessionId(sessionId: string): MeetingLibraryRecord | null {
  const inspection = resolveMeetingLibrary()
  if (inspection.layout !== 'direct' || !inspection.root) return null
  const root = inspection.root
  const months = readdirSync(root).filter(name => MONTH_PATTERN.test(name)).sort().reverse()
  for (const month of months) {
    const monthDir = safeChildDirectory(root, join(root, month))
    if (!monthDir) continue
    for (const sidecarName of readdirSync(monthDir).filter(name => name.endsWith('.g2-chunks.json')).sort().reverse()) {
      const filename = sidecarName.replace(/\.g2-chunks\.json$/, '.md')
      if (sidecarSessionId(monthDir, filename) !== sessionId) continue
      const meetingPath = join(monthDir, filename)
      const bounded = safeBoundedRegularFile(monthDir, meetingPath, MEETING_SOURCE_MAX_BYTES)
      if (bounded == null) continue
      const title = bounded.content.match(/^#\s+(.+)$/m)?.[1]?.trim() || filename.replace(/\.md$/, '')
      return {
        sidecarPath: join(monthDir, sidecarName), meetingPath, filename,
        domain: 'library', month, title,
        recordId: `direct:${month}:${filename}`,
        librarySource: 'direct_library',
        mutable: false,
      }
    }
  }
  return null
}

export function listCosOperationsMeetings(options: {
  limit?: number
  domain?: string
  month?: string
  day?: string
  /** The server's own recordings root; tests point it at a temp dir. */
  recordingsRoot?: string
} = {}): CosOperationsMeetingMeta[] {
  const operationsDir = resolveCosOperationsDir()
  if (!operationsDir) return []
  const recordingsRoot = options.recordingsRoot ?? dataPath('recordings')

  const scoped = Boolean(options.month || options.day)
  const limit = meetingListLimit(options.limit, scoped)
  const domainFilter = options.domain || 'all'
  const discovered = discoverMeetingDomains(operationsDir)
  const domains = domainFilter === 'all'
    ? discovered
    : discovered.includes(domainFilter) ? [domainFilter] : []

  const allMeetings: CosOperationsMeetingMeta[] = []
  let claims: Map<string, number> | undefined

  for (const domain of domains) {
    const meetingsBase = join(operationsDir, domain, 'meetings')
    try {
      const months = readdirSync(meetingsBase)
        .filter(d => MONTH_PATTERN.test(d))
        .sort()
        .reverse()

      for (const month of months) {
        if (options.month && month !== options.month) continue
        const monthDir = join(meetingsBase, month)
        try {
          const files = readdirSync(monthDir)
            .filter(f => f.endsWith('.md'))
            .sort()
            .reverse()

          for (const file of files) {
            try {
              const filepath = join(monthDir, file)
              const content = readFileSync(filepath, 'utf-8')
              const meta = withMeetingListInsights(parseMeetingMeta(content.slice(0, 4000), file, domain), content)
              meta.month = month
              meta.librarySource = 'cos_operations'
              meta.recordId = `ops:${domain}:${month}:${file}`
              meta.mutable = true
              meta.canonicalRecord = `operations/${domain}/meetings/${month}/${file}`
              // The sidecar is gitignored in the operations tree, so a G2 recording
              // whose markdown arrived through git or iCloud (three of the user's KC-week
              // recordings, 2026-09-08) sits there without one and the row loses its
              // session id, which reads as "cannot be reviewed". The server that saved
              // it still holds the sidecar under its own recordings root by the same
              // stem; read that one when the copy beside the markdown is missing.
              let hints = sidecarListHints(monthDir, file)
              if (!hints.sessionId && recordingsRoot) {
                const fallbackDir = join(recordingsRoot, month)
                if (existsSync(fallbackDir)) hints = sidecarListHints(fallbackDir, file)
              }
              if (hints.sessionId) meta.sessionId = hints.sessionId
              if (hints.speakers.length > 0) {
                meta.voiceReview = meetingVoiceReview(hints.speakers, hints.sessionId)
              }
              // A scribe the pipeline merged says so in its own body: it holds
              // captures whose standalone rows this list must then drop, and it
              // names the action Control offers Undo for. The content is already
              // in memory, so this costs no extra read. The sidecar wins for
              // `sessionId` when both are present — the sidecar is the file the
              // speaker system keys on.
              const declared = mergedScribeSessions(content)
              if (declared.length > 0) {
                meta.derivedKind = 'merge'
                meta.g2SessionIds = declared
                if (!meta.sessionId) meta.sessionId = declared[0]
                const actionId = mergedScribeActionId(content)
                if (actionId) meta.actionId = actionId
              }
              if (options.day && meta.date !== options.day) continue
              // 6.64.0: the keys this meeting's dropped files are filed under, from the ids just read (no extra read but
              // the Fireflies sidecar's 4 KB head).
              const firefliesId = firefliesSidecarId(monthDir, file)
              const keys = meetingContextKeys({ g2SessionId: hints.sessionId, firefliesId, declared })
              Object.assign(meta, contextFieldsFor(file, keys, claims ??= meetingPrimaryKeyClaims(operationsDir, recordingsRoot)))
              allMeetings.push(meta)
            } catch { /* skip unreadable files */ }
          }
        } catch { /* skip unreadable months */ }
      }
    } catch { /* domain has no meetings dir */ }
  }

  allMeetings.sort(compareMeetingsNewestFirst)
  return allMeetings.slice(0, limit)
}

/** Folder names only. Used by the Control calendar pager. */
export function listCosOperationsMeetingMonths(domainFilter = 'all'): string[] {
  const operationsDir = resolveCosOperationsDir()
  if (!operationsDir) return []
  const discovered = discoverMeetingDomains(operationsDir)
  const domains = domainFilter === 'all'
    ? discovered
    : discovered.includes(domainFilter) ? [domainFilter] : []
  const months = new Set<string>()
  for (const domain of domains) {
    const meetingsBase = join(operationsDir, domain, 'meetings')
    try {
      for (const month of readdirSync(meetingsBase).filter(name => MONTH_PATTERN.test(name))) {
        months.add(month)
      }
    } catch { /* domain has no meetings dir */ }
  }
  return [...months].sort().reverse()
}

export function listCosOperationsMeetingDays(month: string, domainFilter = 'all'): Array<{ date: string; count: number }> {
  if (!MONTH_PATTERN.test(month)) return []
  const operationsDir = resolveCosOperationsDir()
  if (!operationsDir) return []
  const discovered = discoverMeetingDomains(operationsDir)
  const domains = domainFilter === 'all'
    ? discovered
    : discovered.includes(domainFilter) ? [domainFilter] : []
  const names: string[] = []
  for (const domain of domains) {
    const monthDir = join(operationsDir, domain, 'meetings', month)
    try {
      names.push(...readdirSync(monthDir).filter(name => name.endsWith('.md')))
    } catch { /* missing month */ }
  }
  return meetingDayCountsFromNames(names)
}

export function listDirectLibraryMeetings(options: {
  limit?: number
  month?: string
  day?: string
} = {}): CosOperationsMeetingMeta[] {
  const inspection = resolveMeetingLibrary()
  if (inspection.layout !== 'direct' || !inspection.root) return []
  const scoped = Boolean(options.month || options.day)
  const limit = meetingListLimit(options.limit, scoped)
  const all: CosOperationsMeetingMeta[] = []
  let candidates = 0
  for (const month of readdirSync(inspection.root).filter(name => MONTH_PATTERN.test(name)).sort().reverse()) {
    if (options.month && month !== options.month) continue
    const monthDir = safeChildDirectory(inspection.root, join(inspection.root, month))
    if (!monthDir) continue
    for (const file of readdirSync(monthDir).filter(name => name.endsWith('.md')).sort().reverse()) {
      if (++candidates > MAX_LIST_CANDIDATES) break
      const bounded = safeBoundedRegularFile(monthDir, join(monthDir, file), MAX_LIST_FILE_BYTES)
      if (bounded == null) continue
      const content = bounded.content
      const meta = withMeetingListInsights(parseMeetingMeta(content.slice(0, 4000), file, 'library'), content)
      meta.month = month
      meta.librarySource = 'direct_library'
      meta.recordId = `direct:${month}:${file}`
      meta.mutable = false
      const sessionId = sidecarSessionId(monthDir, file)
      if (sessionId) meta.sessionId = sessionId
      if (options.day && meta.date !== options.day) continue
      all.push(meta)
    }
    if (candidates > MAX_LIST_CANDIDATES) break
  }
  all.sort(compareMeetingsNewestFirst)
  return all.slice(0, limit)
}

export function listDirectLibraryMeetingMonths(): string[] {
  const inspection = resolveMeetingLibrary()
  const root = inspection.root
  if (inspection.layout !== 'direct' || !root) return []
  return readdirSync(root)
    .filter(name => MONTH_PATTERN.test(name) && safeChildDirectory(root, join(root, name)))
    .sort()
    .reverse()
}

export function listDirectLibraryMeetingDays(month: string): Array<{ date: string; count: number }> {
  if (!MONTH_PATTERN.test(month)) return []
  const inspection = resolveMeetingLibrary()
  if (inspection.layout !== 'direct' || !inspection.root) return []
  const monthDir = safeChildDirectory(inspection.root, join(inspection.root, month))
  if (!monthDir) return []
  return meetingDayCountsFromNames(readdirSync(monthDir).filter(name => name.endsWith('.md')))
}

export function getCosOperationsMeetingDetail(
  domain: string,
  month: string,
  filename: string,
): MeetingDetail | null {
  const operationsDir = resolveCosOperationsDir()
  if (!operationsDir) return null

  // Two separate jobs, and the old single membership test conflated them:
  // traversal safety, then whether this domain actually exists here.
  if (!safeName(domain)) return null
  if (!discoverMeetingDomains(operationsDir).includes(domain)) return null
  if (!/^\d{4}-\d{2}$/.test(month) || basename(filename) !== filename || !filename.endsWith('.md')) {
    return null
  }

  const monthDir = join(operationsDir, domain, 'meetings', month)
  let resolvedFilename = filename
  let filepath = join(monthDir, resolvedFilename)

  try {
    statSync(filepath)
  } catch {
    let candidates: Array<{ filename: string; content: string }> = []
    try {
      candidates = readdirSync(monthDir)
        .filter(candidate => candidate.endsWith('.md'))
        .map(candidate => ({
          filename: candidate,
          content: readFileSync(join(monthDir, candidate), 'utf8').slice(0, 4000),
        }))
    } catch {
      return null
    }
    const renamed = matchRenamedMeetingFilename(filename, candidates)
    if (!renamed) return null
    resolvedFilename = renamed
    filepath = join(monthDir, resolvedFilename)
  }

  const content = readFileSync(filepath, 'utf-8')
  const meta = parseMeetingMeta(content, resolvedFilename, domain)
  meta.month = month
  // Same identity the list row advertises (listCosOperationsMeetings). Work's
  // meeting link and review checks compare the list's recordId against this
  // detail; without it every real COS meeting refused as "meeting changed".
  meta.librarySource = 'cos_operations'
  meta.recordId = `ops:${domain}:${month}:${resolvedFilename}`
  meta.mutable = true
  meta.canonicalRecord = `operations/${domain}/meetings/${month}/${resolvedFilename}`
  const source = boundedMeetingSource(content)
  // 6.64.0: the same keys the list row carries, so Control files a drop from either surface under one key.
  const recordingsRoot = dataPath('recordings')
  const keys = meetingKeysFor(monthDir, resolvedFilename, content, recordingsRoot, month)
  const context = contextFieldsFor(resolvedFilename, keys, meetingPrimaryKeyClaims(operationsDir, recordingsRoot))

  return {
    ...meta,
    ...context,
    summary: extractSummary(content),
    topics: extractTopics(content),
    decisions: extractDecisions(content),
    actionItems: extractActionItems(content),
    attendees: extractAttendees(content),
    transcript: content,
    ...source,
  }
}

/**
 * 6.64.0: the context keys a Work card's saved meeting link answers to, without reading the meeting's body.
 *
 * WHY. A card links a meeting by record id, and a meeting's record id changes over its life: a fresh capture is
 * `standalone:<sessionId>`, sync files it as `ops:<domain>:<month>:<file>`, the G2 enrichment renames the file, and a
 * refile moves it to another domain. The files Miles dropped are filed under the meeting's KEY, which does not change.
 * COS Control asks here for the keys of every link a card carries, so a card finds its meetings' files whichever record
 * id it was linked under (QA, 2026-10-06).
 *
 * Exact ids only, as everywhere in this module: a `standalone:` id names its session; an `ops:` id is found at its own
 * path, then by the rename rule the detail route already uses (the date and time in a G2 filename, in the same month),
 * then by the SAME filename in another domain of the same month (a domain move keeps the name). Two candidates are no
 * answer. Imported, re-derived and direct-library records are read-only.
 */
export function meetingContextForRecord(recordId: string, recordingsRoot: string | null = dataPath('recordings')): MeetingContextFields & { resolvedRecordId?: string } {
  const standalone = /^standalone:([A-Za-z0-9_-]{3,96})$/.exec(recordId)
  const operationsDir = resolveCosOperationsDir()
  if (standalone) {
    // A capture two operations meetings both carry is contested here too (QA round 2, N3).
    const keys = meetingContextKeys({ g2SessionId: standalone[1] })
    const claimants = operationsDir && keys.length > 0 ? meetingPrimaryKeyClaims(operationsDir, recordingsRoot).get(keys[0]) ?? 1 : 1
    return meetingContextFields(keys, { claimants })
  }
  const ops = /^ops:([^:/\\]+):(\d{4}-\d{2}):([^/\\]+\.md)$/.exec(recordId)
  if (!ops || !operationsDir) return { contextKeys: [], contextSupported: false, contextReason: 'read_only_record' }
  const [, domain, month, filename] = ops
  const domains = discoverMeetingDomains(operationsDir)
  if (!safeName(domain) || !MONTH_PATTERN.test(month) || basename(filename) !== filename) {
    return { contextKeys: [], contextSupported: false, contextReason: 'no_source_id' }
  }
  const at = (d: string, f: string) => join(operationsDir, d, 'meetings', month, f)
  const isFile = (path: string) => { try { return statSync(path).isFile() } catch { return false } }
  let found: { domain: string; filename: string } | null = domains.includes(domain) && isFile(at(domain, filename)) ? { domain, filename } : null
  if (!found) {
    const heads = (d: string) => {
      try {
        return readdirSync(join(operationsDir, d, 'meetings', month))
          .filter(name => name.endsWith('.md') && !ICLOUD_CONFLICT_COPY.test(name))
          .slice(0, MAX_LIST_CANDIDATES)
          .map(name => ({ filename: name, content: safeRegularFile(realpathSync(join(operationsDir, d, 'meetings', month)), join(operationsDir, d, 'meetings', month, name), 4_000) ?? '' }))
      } catch { return [] }
    }
    // Renamed in its own domain, then the same name in another domain, then renamed in another domain: one answer only.
    const ownRename = domains.includes(domain) ? matchRenamedMeetingFilename(filename, heads(domain)) : undefined
    if (ownRename) found = { domain, filename: ownRename }
    else {
      const sameName = domains.filter(d => d !== domain && isFile(at(d, filename)))
      if (sameName.length === 1) found = { domain: sameName[0], filename }
      else if (sameName.length === 0) {
        const renamed = domains.filter(d => d !== domain)
          .map(d => ({ domain: d, filename: matchRenamedMeetingFilename(filename, heads(d)) }))
          .filter((hit): hit is { domain: string; filename: string } => Boolean(hit.filename))
        if (renamed.length === 1) found = renamed[0]
      }
    }
  }
  if (!found) return { contextKeys: [], contextSupported: false, contextReason: 'no_source_id' }
  const monthDir = join(operationsDir, found.domain, 'meetings', month)
  // The same keys the row and the detail carry: the markers too, so the file is read (as the detail reads it).
  let content: string | null = null
  try { content = readFileSync(join(monthDir, found.filename), 'utf-8') } catch { content = null }
  const keys = meetingKeysFor(monthDir, found.filename, content, recordingsRoot, month)
  const fields = contextFieldsFor(found.filename, keys, meetingPrimaryKeyClaims(operationsDir, recordingsRoot))
  const resolved = `ops:${found.domain}:${month}:${found.filename}`
  return resolved === recordId ? fields : { ...fields, resolvedRecordId: resolved }
}

export function getDirectLibraryMeetingDetail(month: string, filename: string): MeetingDetail | null {
  const inspection = resolveMeetingLibrary()
  if (inspection.layout !== 'direct' || !inspection.root) return null
  if (!MONTH_PATTERN.test(month) || basename(filename) !== filename || !filename.endsWith('.md')) return null
  const monthDir = safeChildDirectory(inspection.root, join(inspection.root, month))
  if (!monthDir) return null
  let resolvedFilename = filename
  let bounded = safeBoundedRegularFile(monthDir, join(monthDir, resolvedFilename), MEETING_SOURCE_MAX_BYTES)
  if (bounded == null) {
    const candidates = readdirSync(monthDir).filter(name => name.endsWith('.md')).slice(0, MAX_LIST_CANDIDATES)
      .map(name => ({ filename: name, content: safeRegularFile(monthDir, join(monthDir, name), 4_000) ?? '' }))
    const renamed = matchRenamedMeetingFilename(filename, candidates)
    if (!renamed) return null
    resolvedFilename = renamed
    bounded = safeBoundedRegularFile(monthDir, join(monthDir, resolvedFilename), MEETING_SOURCE_MAX_BYTES)
    if (bounded == null) return null
  }
  const content = bounded.content
  const meta = parseMeetingMeta(content, resolvedFilename, 'library')
  meta.month = month
  meta.librarySource = 'direct_library'
  meta.recordId = `direct:${month}:${resolvedFilename}`
  meta.mutable = false
  const sessionId = sidecarSessionId(monthDir, resolvedFilename)
  if (sessionId) meta.sessionId = sessionId
  const source = { sourceContent: content, sourceTruncated: bounded.truncated }
  return {
    ...meta,
    summary: extractSummary(content), topics: extractTopics(content), decisions: extractDecisions(content),
    actionItems: extractActionItems(content), attendees: extractAttendees(content), transcript: content, ...source,
  }
}
