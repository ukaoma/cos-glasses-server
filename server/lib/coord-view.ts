/**
 * COORD view (Coordination tab, COS Control Web; server half only, 2026-12-06).
 *
 * The COORD file is the append-only markdown log every Claude, Codex and Cursor lane writes its
 * status lines into (several MB, tens of thousands of lines). This module reads its TAIL, parses
 * the entry shapes the lanes actually write, groups them into "coordinations" (one per release
 * line: version tokens such as 7.0.123, 0.5.450 or 6.12.692, plus the lease lanes that worked on
 * them) over a recent window, and returns a redacted, read-only view.
 *
 * Never blocks the event loop: the file is read with fs.promises in 256 KB chunks with a yield
 * between chunks (the server has a known stall problem; no readFileSync of this file). The parse
 * is cached by inode, size and mtime, and growth parses only the appended bytes.
 *
 * Where the file is: COS_COORD_FILE when set, otherwise the most recently modified
 * `<operations>/<domain>/wkNN_YYYY/COORD_<name>.md` under the operations folder the server already
 * resolves (resolveCosOperationsDir). Live leases come from coord.py's own state files
 * (`<scripts>/.coord/leases/<resource>.json`, COS_COORD_STATE_DIR to override) when readable,
 * and from the prose lease lines otherwise.
 *
 * Everything returned is redacted (redactCoordText): paths become base names, key- and
 * token-shaped strings become "[hidden]", long hashes and UUIDs are shortened.
 */

import { promises as fsp } from 'node:fs'
import type { FileHandle } from 'node:fs/promises'
import { hostname } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { setImmediate as yieldToLoop } from 'node:timers/promises'
import { resolveCosOperationsDir } from './cos-operations-meetings.js'

export const COORD_VIEW_VERSION = 1
/** First read: the last 2 MB. Extended backwards a block at a time while the window needs it. */
export const COORD_TAIL_BYTES = 2 * 1024 * 1024
/** Never read more than this much of the file for one view. */
export const COORD_MAX_READ_BYTES = 24 * 1024 * 1024
export const COORD_READ_CHUNK_BYTES = 256 * 1024
export const COORD_DEFAULT_WINDOW_HOURS = 48
export const COORD_MAX_WINDOW_HOURS = 14 * 24
export const COORD_EXCERPT_CHARS = 280
export const COORD_DEFAULT_LAST_ENTRIES = 8
export const COORD_MAX_LAST_ENTRIES = 50
/** Raw text kept per entry (continuation lines included), before redaction and excerpting. */
const ENTRY_TEXT_CAP = 4000
/** Markers are read from the entry's head line only, so a long follow-up list does not move the state. */
const MARKER_SCAN_CHARS = 800
/** Entries older than this are dropped from the cache as the file grows. */
const CACHE_KEEP_MS = (COORD_MAX_WINDOW_HOURS + 24) * 3600_000
const DISCOVERY_TTL_MS = 60_000

export type CoordPlatform = 'claude' | 'codex' | 'cursor' | 'human' | 'tool' | 'unknown'
export type CoordEntryKind = 'note' | 'lease' | 'tool'
export const COORD_STEPS = ['building', 'testing', 'ready', 'installed', 'beta', 'published'] as const
export type CoordStep = typeof COORD_STEPS[number]
export type CoordState = CoordStep | 'active' | 'held' | 'blocked'

export interface CoordLeaseEvent {
  op: string
  resource: string
  /** The full holder (lane plus any `:UUID` run id). */
  holder: string
  /** The lane without the run id. */
  lane: string
  ttlMin: number | null
  pid: number | null
}

/** One parsed entry. Internal: `text` is raw (unredacted) and capped. */
export interface CoordEntry {
  /** Byte offset of the entry's first line in the file. Stable: the file is append-only. */
  offset: number
  /** Epoch ms, or null when the line had no time and none could be inherited. */
  at: number | null
  /** True when the time was inherited from the entry before it (an undated bullet). */
  timeInferred: boolean
  kind: CoordEntryKind
  author: string
  platform: CoordPlatform
  head: string
  text: string
  lease?: CoordLeaseEvent
}

// ─────────────────────────────────────────────────────────────── time

const MONTHS: Record<string, number> = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 }
let chicagoOffsetFmt: Intl.DateTimeFormat | null = null

/** America/Chicago's UTC offset in minutes (negative) at the given instant. */
export function chicagoOffsetMinutes(utcMs: number): number {
  try {
    chicagoOffsetFmt ??= new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', timeZoneName: 'shortOffset' })
    const name = chicagoOffsetFmt.formatToParts(new Date(utcMs)).find(p => p.type === 'timeZoneName')?.value ?? ''
    const m = /GMT([+-])(\d{1,2})(?::(\d{2}))?/.exec(name)
    if (!m) return -360
    const mins = Number(m[2]) * 60 + Number(m[3] ?? 0)
    return m[1] === '-' ? -mins : mins
  } catch { return -360 }
}

/** Wall-clock fields to epoch ms. `tz` CST/CDT/UTC or an explicit `+HH:MM` offset wins; otherwise America/Chicago. */
export function coordWallTime(y: number, mo: number, d: number, h: number, mi: number, tz?: string | null): number | null {
  if (!(y > 2000 && mo >= 1 && mo <= 12 && d >= 1 && d <= 31 && h >= 0 && h <= 23 && mi >= 0 && mi <= 59)) return null
  const naive = Date.UTC(y, mo - 1, d, h, mi)
  const zone = (tz ?? '').toUpperCase()
  let offset: number
  const explicit = /^([+-])(\d{2}):?(\d{2})$/.exec(zone)
  if (explicit) offset = (explicit[1] === '-' ? -1 : 1) * (Number(explicit[2]) * 60 + Number(explicit[3]))
  else if (zone === 'UTC' || zone === 'Z' || zone === 'GMT') offset = 0
  else if (zone === 'CST') offset = -360
  else if (zone === 'CDT') offset = -300
  else offset = chicagoOffsetMinutes(naive + 6 * 3600_000)
  return naive - offset * 60_000
}

// ─────────────────────────────────────────────────────────────── redaction

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{16,}/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bnpm_[A-Za-z0-9]{30,}/g,
  /\bAIza[0-9A-Za-z_-]{30,}/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{6,}/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)/g,
]
/** `token: x`, `api_key=x`, `Authorization: Bearer x`: the label stays, the value goes. A separator is required. */
const LABELLED_SECRET = /\b((?:x-cos-token|api[_-]?key|access[_-]?token|auth[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|passwd|passphrase|token|authorization)["']?\s*[:=]\s*(?:bearer\s+)?)(["']?)([^\s"',;)\]]{6,})/gi
const BEARER = /\b(bearer\s+)([A-Za-z0-9._~+/=-]{12,})/gi
const URL_RE = /\bhttps?:\/\/[^\s<>"'`)\]]+/g
const ABS_PATH_RE = /(?<![\w.:/-])(?:~|\/(?=[A-Za-z0-9._-]))[^\s"'`<>()[\]{},;]*\/[^\s"'`<>()[\]{},;]*/g
const REL_PATH_RE = /(?<![\w./@:-])[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._@-]+){2,}\/?/g
const UUID_RE = /\b([0-9a-fA-F]{8})-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g
const LONG_HEX_RE = /\b([0-9a-fA-F]{8})[0-9a-fA-F]{8,}\b/g
/** A long mixed run (upper, lower and digit) that is not hex: key-shaped. */
const OPAQUE_RE = /\b(?=[A-Za-z0-9_-]*[A-Z])(?=[A-Za-z0-9_-]*[a-z])(?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{32,}\b/g

function lastSegment(p: string): string {
  if (!/[A-Za-z]/.test(p)) return p
  const m = /^(.*?)([.,:;]*)$/.exec(p)!
  const parts = m[1].split('/').filter(Boolean)
  return (parts.length ? parts[parts.length - 1] : m[1]) + m[2]
}

/**
 * Redact one string for the view. Order matters: secrets before paths (a token inside a URL or a
 * path never survives as a base name), URLs before paths, then UUIDs and long hashes are shortened.
 */
export function redactCoordText(input: string): string {
  let s = input
  for (const re of SECRET_PATTERNS) s = s.replace(re, '[hidden]')
  s = s.replace(LABELLED_SECRET, (_m, label: string, quote: string) => `${label}${quote}[hidden]`)
  s = s.replace(BEARER, (_m, label: string) => `${label}[hidden]`)
  s = s.replace(URL_RE, (url) => {
    try {
      const u = new URL(url.replace(/[.,:;]+$/, ''))
      const tail = url.slice(url.replace(/[.,:;]+$/, '').length)
      const segs = u.pathname.split('/').filter(Boolean)
      return `${u.protocol}//${u.host}${segs.length ? `/…/${segs[segs.length - 1]}` : ''}${tail}`
    } catch { return '[link]' }
  })
  s = s.replace(ABS_PATH_RE, (p) => (p.includes('//') ? p : lastSegment(p)))
  s = s.replace(REL_PATH_RE, (p) => lastSegment(p))
  s = s.replace(OPAQUE_RE, (run) => (/^[0-9a-fA-F-]+$/.test(run) ? run : '[hidden]'))
  s = s.replace(UUID_RE, (_m, head: string) => `${head}…`)
  s = s.replace(LONG_HEX_RE, (_m, head: string) => `${head}…`)
  return s
}

function excerpt(text: string, max = COORD_EXCERPT_CHARS): string {
  const flat = redactCoordText(text.replace(/\*\*/g, '').replace(/\s+/g, ' ').trim())
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`
}

// ─────────────────────────────────────────────────────────────── authors

const AGENT_WORD = '(?:Claude|Codex|Cursor|Miles|Fable|Grok|Opus|COS|Gemini|ONB\\d+|[A-Z]{2,5}\\d{1,2})'
const AUTHOR_PAREN = new RegExp(`^(${AGENT_WORD}(?:\\s+[\\w.-]+){0,4}?\\s*\\([^()]{1,90}\\))`)
const AUTHOR_WORDS = new RegExp(`^(${AGENT_WORD}\\b[^:,.;()\\[\\]]{0,50}?)(?=\\s+(?:TO|FOR|ACK|START|HEAVY|STATUS|PASS|FAIL|FAILED|GREEN|END|HANDOVER|BLOCKER|ACCEPTANCE|HELD|READY|BUILT|INSTALLED|MILESTONE|STEP|NOTE|PROGRESS|OWNERSHIP|per|on|in|at)\\b|\\s*(?:→|->)|\\s*[:,.;]|\\s*$)`)

/** The author at the start of an entry's text, and the rest. `unattributed` when none is written. */
export function splitCoordAuthor(rest: string): { author: string; body: string } {
  const s = rest.replace(/^[\s,:.;–—-]+/, '').replace(/^\*\*/, '')
  if (s.startsWith('[')) {
    const close = s.indexOf(']')
    if (close > 1 && close <= 160) return { author: s.slice(1, close).trim(), body: s.slice(close + 1).replace(/^[\s:,.;–—-]+/, '') }
  }
  const paren = AUTHOR_PAREN.exec(s)
  if (paren) return { author: paren[1].trim(), body: s.slice(paren[1].length).replace(/^[\s:,.;–—-]+/, '') }
  const words = AUTHOR_WORDS.exec(s)
  if (words && words[1].trim()) return { author: words[1].trim(), body: s.slice(words[1].length).replace(/^[\s:,.;–—-]+/, '') }
  return { author: 'unattributed', body: s }
}

/** A dated heading's author: as splitCoordAuthor, else the name before its first colon ("### <time>: Windu S1 lane (Claude): …"). */
const HEADING_AUTHOR = /^([^:.;!?\[\]]{2,60}?):\s+\S/
export function splitCoordHeadingAuthor(rest: string): { author: string; body: string } {
  const plain = splitCoordAuthor(rest)
  if (plain.author !== 'unattributed') return plain
  const s = rest.replace(/^[\s,:.;–—-]+/, '').replace(/^\*\*/, '')
  const m = HEADING_AUTHOR.exec(s)
  // Only a name that says who it is: a platform word, or a lane, session or lead. "Release plan: step one" stays unsigned.
  if (!m || (coordPlatformOf(m[1]) === 'unknown' && !/\b(?:lane|session|lead)\b/i.test(m[1]))) return plain
  return { author: m[1].trim(), body: s.slice(m[0].length - 1).trim() }
}

export function coordPlatformOf(author: string): CoordPlatform {
  const a = author.toLowerCase()
  if (/\bcoord\.py\b/.test(a)) return 'tool'
  if (/\bcodex\b/.test(a)) return 'codex'
  if (/\bcursor\b|\bgrok\b/.test(a)) return 'cursor'
  if (/\bclaude\b|\bfable\b|\bopus\b/.test(a)) return 'claude'
  if (/\bmiles\b/.test(a)) return 'human'
  return 'unknown'
}

// ─────────────────────────────────────────────────────────────── line shapes

const LEASE_LINE = /^#{2,4}\s+(\d{4})-(\d{2})-(\d{2})\s+(\d{1,2}):(\d{2})\s*([A-Za-z]{2,4})?:\s*coord\.py\s+\(lane\s+([^)]+)\):\s*(.*)$/
const LEASE_SUMMARY = /^lease\s+([A-Z][A-Z-]+)\s+(\S+)(.*)$/
const DATED_BULLET = /^(?:[-*]|\d+\.)\s+\[?(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(?:(CST|CDT|UTC|Z)\b|([+-]\d{2}:\d{2}))?\]?(.*)$/
const BOLD_DATED = /^\*\*\[?(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})\s*(CST|CDT|UTC)?\]?\*{0,2}(.*)$/
const TIME_BULLET = /^[-*]\s+(?:Before\s+)?(\d{1,2}):(\d{2})\s*(CST|CDT)\b(.*)$/
const MONTH_BULLET = /^[-*]\s+(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2}),?\s+(\d{1,2}):(\d{2})\s*(CST|CDT)?\b(.*)$/
const HEADING = /^(#{1,4})\s+(.*)$/
const HEADING_DATE = /(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::\d{2}(?:\.\d+)?)?\s*(?:(CST|CDT|UTC)\b|([+-]\d{2}:\d{2}))?/
const UNDATED_BULLET = /^[-*]\s+\S/

/** Line-at-a-time parser. Holds the open entry so a later chunk can still add its continuation lines. */
export class CoordParser {
  readonly entries: CoordEntry[] = []
  private current: CoordEntry | null = null
  private currentIsBlock = false
  private sawBlank = false
  /** A blank line came after the open block heading: its later bullets are entries of their own. */
  private blockBroken = false
  private lastDate: { y: number; mo: number; d: number } | null = null
  private lastAt: number | null = null
  orphanLines = 0

  feed(rawLine: string, offset: number): void {
    const line = rawLine.endsWith('\r') ? rawLine.slice(0, -1) : rawLine
    if (!line.trim()) {
      this.sawBlank = true
      this.blockBroken = true
      if (!this.currentIsBlock) this.current = null
      return
    }
    const started = this.start(line, offset)
    if (started) {
      this.sawBlank = false
      return
    }
    if (this.current && !(this.sawBlank && /^[-*]\s/.test(line))) {
      if (this.current.text.length < ENTRY_TEXT_CAP) this.current.text = `${this.current.text}\n${line.trim()}`.slice(0, ENTRY_TEXT_CAP)
    } else {
      this.orphanLines += 1
    }
    this.sawBlank = false
  }

  private open(entry: Omit<CoordEntry, 'platform'> & { platform?: CoordPlatform }, block = false): true {
    const full: CoordEntry = { ...entry, platform: entry.platform ?? coordPlatformOf(entry.author) }
    if (full.at !== null && !full.timeInferred) {
      this.lastAt = full.at
      const local = new Date(full.at + chicagoOffsetMinutes(full.at) * 60_000)
      this.lastDate = { y: local.getUTCFullYear(), mo: local.getUTCMonth() + 1, d: local.getUTCDate() }
    }
    this.entries.push(full)
    this.current = full
    this.currentIsBlock = block
    this.blockBroken = false
    return true
  }

  private dated(offset: number, at: number | null, rest: string, block = false): true {
    const { author, body } = block ? splitCoordHeadingAuthor(rest) : splitCoordAuthor(rest)
    const head = rest.trim().slice(0, ENTRY_TEXT_CAP)
    return this.open({ offset, at, timeInferred: false, kind: 'note', author, head, text: (body || head).slice(0, ENTRY_TEXT_CAP) }, block)
  }

  private start(line: string, offset: number): boolean {
    let m: RegExpExecArray | null
    if ((m = LEASE_LINE.exec(line))) {
      const at = coordWallTime(+m[1], +m[2], +m[3], +m[4], +m[5], m[6])
      const holder = m[7].trim()
      const summary = m[8].trim()
      const lm = LEASE_SUMMARY.exec(summary)
      if (lm) {
        const ttl = /\bttl\s+([\d.]+)\s*min/.exec(lm[3])
        const pid = /\bpid\s+(\d+)/.exec(lm[3])
        return this.open({
          offset, at, timeInferred: false, kind: 'lease', author: 'coord.py', platform: 'tool', head: line.trim(), text: line.trim(),
          lease: { op: lm[1], resource: lm[2].replace(/[,.]$/, ''), holder, lane: holder.split(':')[0], ttlMin: ttl ? Number(ttl[1]) : null, pid: pid ? Number(pid[1]) : null },
        })
      }
      return this.open({ offset, at, timeInferred: false, kind: 'tool', author: 'coord.py', platform: 'tool', head: line.trim(), text: `lane ${holder}: ${summary}` })
    }
    if ((m = DATED_BULLET.exec(line))) return this.dated(offset, coordWallTime(+m[1], +m[2], +m[3], +m[4], +m[5], m[6] ?? m[7]), m[8])
    if ((m = BOLD_DATED.exec(line))) return this.dated(offset, coordWallTime(+m[1], +m[2], +m[3], +m[4], +m[5], m[6]), m[7])
    if ((m = TIME_BULLET.exec(line))) {
      const d = this.lastDate
      return this.dated(offset, d ? coordWallTime(d.y, d.mo, d.d, +m[1], +m[2], m[3]) : null, m[4])
    }
    if ((m = MONTH_BULLET.exec(line))) {
      const y = this.lastDate?.y ?? new Date().getUTCFullYear()
      return this.dated(offset, coordWallTime(y, MONTHS[m[1].toLowerCase()], +m[2], +m[3], +m[4], m[5]), m[6])
    }
    if ((m = HEADING.exec(line))) {
      const text = m[2]
      const hd = HEADING_DATE.exec(text)
      if (!hd) {
        // A section heading with no time closes the open entry; its prose is not an entry.
        this.current = null
        this.currentIsBlock = false
        return true
      }
      const at = coordWallTime(+hd[1], +hd[2], +hd[3], +hd[4], +hd[5], hd[6] ?? hd[7])
      const before = text.slice(0, hd.index).replace(/[\s—–:-]+$/, '').trim()
      const after = text.slice(hd.index + hd[0].length).replace(/^[\s,:.;—–-]+/, '').trim()
      const rest = hd.index === 0 ? after : `${before}${after ? `: ${after}` : ''}`
      return this.dated(offset, at, rest, true)
    }
    // Undated bullets right under a dated heading (no blank line between) are that entry's own lines, so they keep its
    // author: feed() appends them. After a blank line, or under a coord.py lease line, an undated bullet is its own entry.
    if (this.current && this.currentIsBlock && !this.blockBroken && this.current.kind === 'note' && UNDATED_BULLET.test(line)) return false
    if (UNDATED_BULLET.test(line) && !/^\s/.test(line)) {
      const rest = line.replace(/^[-*]\s+/, '')
      const { author, body } = splitCoordAuthor(rest)
      return this.open({ offset, at: this.lastAt, timeInferred: true, kind: 'note', author, head: rest.trim().slice(0, ENTRY_TEXT_CAP), text: (body || rest).trim().slice(0, ENTRY_TEXT_CAP) })
    }
    return false
  }
}

// ─────────────────────────────────────────────────────────────── markers and steps

export interface CoordMarkers {
  markers: string[]
  /** Inferred step (fallback only): 1..6 over COORD_STEPS, 0 when no milestone word is present. */
  step: number
  problem: 'blocked' | 'held' | null
  to: string | null
  /** Step convention: START opens, `STEP n/N` and MILESTONE mark progress, END closes. HEAVY START/END bracket a test run only. */
  opens: boolean
  closes: boolean
  stepOf: { n: number; total: number } | null
  milestone: boolean
}

/**
 * THE STEP CONVENTION (Coordination tab owner, 2026-12-06). COORD has no step field, so a lane that wants its progress
 * counted writes it into its own lines:
 *   START                       opens the work
 *   STEP n/N  or  MILESTONE     one milestone per line; `STEP 2/5` names its place and the total
 *   END                         closes it
 * Each word counts only as the line's own marker: first in its body, after the author and at most a version tag
 * (coordConventionMarker). The same words quoted in prose do not count.
 * HEAVY START and HEAVY END bracket one heavy test or build run inside the work, so they neither open nor close it:
 * "STEP 3/7" then "HEAVY END" (the suite finished) must still read 3 of 7, never 7 of 7.
 * A coordination with any STEP n/N or MILESTONE line has stepsSource "convention". Without one, the milestone words
 * (BUILT, PASS, GREEN, INSTALLED, BETA, PUBLISHED...) give an "inferred" step over COORD_STEPS; with neither,
 * stepsSource is "none" and the UI shows no count.
 */

const NEGATED_BEFORE = /\b(?:not|no|never|without|nor|until|before|pending|awaiting|isn't|wasn't|un)\b[^.;:]{0,18}$/i
function hit(text: string, re: RegExp, guard = false): boolean {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)
  let m: RegExpExecArray | null
  while ((m = g.exec(text))) {
    if (!guard || !NEGATED_BEFORE.test(text.slice(Math.max(0, m.index - 24), m.index))) return true
    if (m[0].length === 0) g.lastIndex += 1
  }
  return false
}

/** The markers in one entry's head line, the furthest step they show, and any problem they raise. */
/**
 * 7.0.127 (Miles 2026-12-06, "Yes, fix them"): the step convention's words count only as the line's OWN marker, where the
 * convention puts it: first in the body, after the author and at most a version or product tag ("7.0.201 STEP 2/5 …",
 * "server 7.0.126 + Control 0.5.453 END"). Quoted or mid-sentence ("… START building the tab", "STEP 3/7 then a finished
 * suite") is prose. Upper case only; the first marker wins.
 */
const MARKER_LEAD = /^(?:(?:private\s+)?(?:server|Control|COS\s+Glasses|glasses)?\s*v?\d+\.\d+\.\d+(?:\s*(?:\+|and)\s*(?:server|Control|COS\s+Glasses|glasses)?\s*v?\d+\.\d+\.\d+)?(?:\s*\([^()]{1,40}\))?\s*[,:]?\s+)?/i
const OWN_MARKER = /^(HEAVY START|HEAVY END|START(?:ED)?|END|MILESTONE|STEP\s+(\d{1,2})\s*(?:\/|of)\s*(\d{1,2}))(?![\w/-])/
export function coordConventionMarker(head: string): { kind: 'HEAVY START' | 'HEAVY END' | 'START' | 'END' | 'MILESTONE' | 'STEP'; n?: number; total?: number } | null {
  const body = splitCoordHeadingAuthor(head).body.replace(/^\*\*/, '').replace(/^[\s,:.;–—-]+/, '')
  const lead = MARKER_LEAD.exec(body)
  const m = OWN_MARKER.exec(body.slice(lead ? lead[0].length : 0))
  if (!m) return null
  if (m[2]) return { kind: 'STEP', n: Number(m[2]), total: Number(m[3]) }
  const k = m[1].startsWith('START') ? 'START' : m[1]
  return { kind: k as 'HEAVY START' | 'HEAVY END' | 'START' | 'END' | 'MILESTONE' }
}

export function coordMarkersOf(entry: Pick<CoordEntry, 'kind' | 'head' | 'lease'>): CoordMarkers {
  const markers: string[] = []
  let step = 0
  let problem: CoordMarkers['problem'] = null
  const reach = (n: number) => { if (n > step) step = n }
  if (entry.kind === 'lease' && entry.lease) {
    markers.push(`lease ${entry.lease.op}`)
    if (entry.lease.op === 'ACQUIRED' || entry.lease.op === 'RENEWED') reach(2)
    return { markers, step, problem, to: null, opens: false, closes: false, stepOf: null, milestone: false }
  }
  // 7.0.128: a note from Miles via COS web (signed-in or phone key) is a record. Its words never drive steps or state,
  // so a note cannot make a build read as built, installed or published, and it is never read as an approval.
  if (/^\s*Miles via COS web\b/.test(entry.head)) return { markers, step, problem, to: null, opens: false, closes: false, stepOf: null, milestone: false }
  const t = entry.head.slice(0, MARKER_SCAN_CHARS)
  const add = (name: string, cond: boolean) => { if (cond) markers.push(name); return cond }
  const own = coordConventionMarker(entry.head)
  if (add('HEAVY START', own?.kind === 'HEAVY START')) reach(2)
  if (add('HEAVY END', own?.kind === 'HEAVY END')) reach(2)
  if (add('START', own?.kind === 'START')) reach(1)
  add('END', own?.kind === 'END')
  if (add('BUILT', /\bBUILT\b/.test(t))) reach(1)
  const suite = /\bSUITE EXIT (\d+)/.exec(t)
  if (suite) { markers.push(`SUITE EXIT ${suite[1]}`); if (suite[1] === '0') reach(3); else problem = 'blocked' }
  if (add('PASS', hit(t, /\bPASS(?:ED)?\b/, true))) reach(3)
  if (add('GREEN', hit(t, /\bGREEN\b/, true))) reach(3)
  if (add('HANDOVER', /\bHANDOVER\b/.test(t))) reach(3)
  if (add('ACCEPTANCE', /\bACCEPTANCE\b/.test(t))) reach(3)
  if (add('READY', hit(t, /\bREADY\b|\bready for (?:qualification|install|publish|review|the next|private)/, true))) reach(3)
  if (add('INSTALLED', hit(t, /\bINSTALLED\b|\b(?:privately )?installed\b(?! (?:version|pair is|build))/i, true))) reach(4)
  if (add('BETA', hit(t, /\bBETA\b|\bon Even Hub beta\b/, true))) reach(5)
  if (add('PUBLISHED', hit(t, /\bPUBLISHED\b|\bpublished\b|\bnow PUBLIC\b|\bPUBLIC\b(?! BUG)/, true))) reach(6)
  if (add('FAIL', hit(t, /\bFAIL(?:ED|S|URE)?\b/))) problem = 'blocked'
  if (add('BLOCKER', /\bBLOCK(?:ER|ED)\b/.test(t))) problem = 'blocked'
  if (add('HELD', /\bHELD\b/.test(t.replace(/\blease HELD\b/gi, '')))) problem = problem ?? 'held'
  add('ACK', /\bACK\b/.test(t))
  const to = /\b(?:TO|FOR)\s+((?:CODEX|CLAUDE|CURSOR|MILES|FABLE)\b(?:\s*\([^)]{1,60}\))?|[A-Z][A-Za-z]+(?:\s+[A-Za-z0-9-]+){0,2}\s+(?:lead|session|lane)\b(?:\s+[0-9a-f]{6,10})?)/.exec(t)
  if (to) markers.push(`TO ${to[1].split(/\s+/)[0].toUpperCase()}`)
  const n = own?.kind === 'STEP' ? own.n! : 0, total = own?.kind === 'STEP' ? own.total! : 0
  const stepOf = n >= 1 && total >= n && total <= 50 ? { n, total } : null
  if (stepOf) markers.push(`STEP ${n}/${total}`)
  const milestone = add('MILESTONE', own?.kind === 'MILESTONE')
  return {
    markers, step, problem, to: to ? to[1].trim() : null,
    opens: markers.includes('START'),
    closes: markers.includes('END'),
    stepOf, milestone,
  }
}

// ─────────────────────────────────────────────────────────────── versions and grouping

export type CoordProduct = 'server' | 'control' | 'glasses' | 'other'
export interface CoordVersionRef { token: string; product: CoordProduct; index: number; eligible: boolean }

const VERSION_RE = /(?<![0-9A-Za-uw-z_.])(\d{1,2})\.(\d{1,3})\.(\d{1,4})(?:-(?:rc|beta|alpha)\.?\d+)?(?![\w]|\.\d)/g
/** Words just before a version that make it a reference (a base, a rollback, a previous build), not the subject. */
const REFERENCE_BEFORE = /\b(?:from|onto|on top of|rollback(?:\s+(?:is|to|target))?|previous(?:ly)?|prior|base|was|replaces?|supersed\w*|after|public(?:ly)?|older|than|since|vs\.?|instead of|before|over|predates|until|still on|running|downgrade\w*|keeps?)\s+(?:[\w-]+\s+){0,2}$/i

export function coordProductOf(token: string, context: string): CoordProduct {
  const [maj, min, patch] = token.split('-')[0].split('.').map(Number)
  const near = context.toLowerCase()
  if (/\bcontrol\b|\bmac app\b|\bappcast\b/.test(near) && maj === 0) return 'control'
  if (maj === 0) return 'control'
  if (maj === 7) return 'server'
  if (maj === 6 && min <= 20 && patch >= 300) return 'glasses'
  if (maj === 6 && (/\bserver\b|\bnpm\b/.test(near) || min >= 21)) return 'server'
  if (maj === 6) return 'glasses'
  return 'other'
}

export function coordVersionsOf(text: string): CoordVersionRef[] {
  const out: CoordVersionRef[] = []
  const t = text.slice(0, MARKER_SCAN_CHARS)
  for (const m of t.matchAll(VERSION_RE)) {
    const index = m.index ?? 0
    const token = m[0]
    const before = t.slice(Math.max(0, index - 32), index)
    const context = t.slice(Math.max(0, index - 24), index + token.length + 8)
    out.push({ token, product: coordProductOf(token, context), index, eligible: !REFERENCE_BEFORE.test(before) })
  }
  return out
}

const PAIR_BETWEEN = /^[^.;]{0,48}?(?:\+|\band\b|\bwith\b|\bpair(?:ed|s)?\b|\/)[^.;]{0,48}$/i
/** `lane <name>`, where a lane name always carries a hyphen (control-449-one-button), so prose like "release lane owns" is not one. */
const LANE_MENTION = /\blane\s+`?([A-Za-z0-9][A-Za-z0-9._@]*-[A-Za-z0-9._@-]{1,80})/g

class UnionFind {
  private parent = new Map<string, string>()
  private firstSeen = new Map<string, number>()
  add(k: string, order: number): void {
    if (!this.parent.has(k)) { this.parent.set(k, k); this.firstSeen.set(k, order) }
  }
  find(k: string): string {
    let r = k
    while (this.parent.get(r) !== r) r = this.parent.get(r)!
    let c = k
    while (this.parent.get(c) !== r) { const n = this.parent.get(c)!; this.parent.set(c, r); c = n }
    return r
  }
  union(a: string, b: string): void {
    const ra = this.find(a), rb = this.find(b)
    if (ra === rb) return
    // The earliest-seen key stays the root, so a coordination's id is stable as later keys join it.
    if ((this.firstSeen.get(ra) ?? 0) <= (this.firstSeen.get(rb) ?? 0)) this.parent.set(rb, ra)
    else this.parent.set(ra, rb)
  }
  has(k: string): boolean { return this.parent.has(k) }
  order(k: string): number { return this.firstSeen.get(k) ?? Number.MAX_SAFE_INTEGER }
  keys(): string[] { return [...this.parent.keys()] }
}

// ─────────────────────────────────────────────────────────────── view shapes

export interface CoordViewEntry {
  id: string
  at: string | null
  timeInferred: boolean
  kind: CoordEntryKind
  author: string
  platform: CoordPlatform
  markers: string[]
  to: string | null
  text: string
}

export interface CoordOwner { name: string; platform: CoordPlatform; entries: number; share: number }
export interface CoordLaneView { lane: string; held: boolean; lastAt: string | null; leaseEvents: number }

export interface CoordinationView {
  id: string
  title: string
  versions: Array<{ token: string; product: CoordProduct }>
  state: CoordState
  stateReason: string | null
  /** Where `step` came from: lane-written convention lines, the marker fallback, or nothing (show no count). */
  stepsSource: 'convention' | 'inferred' | 'none'
  /**
   * convention: index = the latest STEP n (or START + milestones + END reached), total = its N (null when only MILESTONE
   * lines and no END yet), steps = the milestone lines in order. inferred: index over COORD_STEPS, total 6.
   * none: index 0, total null, steps [].
   */
  step: { index: number; total: number | null; label: string | null; steps: readonly string[] }
  owners: CoordOwner[]
  lanes: CoordLaneView[]
  leases: CoordLeaseView[]
  entryCount: number
  firstAt: string | null
  lastAt: string | null
  lastEntries: CoordViewEntry[]
}

export interface CoordLeaseView {
  resource: string
  held: boolean
  status: 'held' | 'held-dead-holder' | 'expired' | 'stale' | 'free'
  holder: string | null
  lane: string | null
  pid: number | null
  acquiredAt: string | null
  expiresAt: string | null
  liveness: 'alive' | 'dead' | 'unknown'
  source: 'state' | 'prose'
  coordinationId: string | null
  /** The last lease line the prose has for this resource, held or not. */
  lastHolder: string | null
  lastEvent: string | null
  lastEventAt: string | null
}

export interface CoordView {
  v: typeof COORD_VIEW_VERSION
  updatedAt: string
  available: boolean
  reason?: string
  source?: { file: string; bytes: number; modifiedAt: string; parsedFromByte: number; windowHours: number; parseMs: number; entriesParsed: number }
  coordinations: CoordinationView[]
  leases: CoordLeaseView[]
}

export interface BuildViewOptions {
  now: number
  windowHours?: number
  lastEntries?: number
  /** Live leases read from coord.py's state files; null: derive them from the prose. */
  stateLeases?: CoordStateLease[] | null
}

export interface CoordStateLease {
  resource: string
  lane: string
  pid: number | null
  host: string | null
  acquired: string | null
  renewed: string | null
  ttlMin: number | null
}

const iso = (ms: number | null): string | null => (ms === null || !Number.isFinite(ms) ? null : new Date(ms).toISOString())

function entryView(e: CoordEntry, m: CoordMarkers): CoordViewEntry {
  return {
    id: `e${e.offset}`,
    at: iso(e.at),
    timeInferred: e.timeInferred,
    kind: e.kind,
    author: excerpt(e.author, 80),
    platform: e.platform,
    markers: m.markers,
    to: m.to ? excerpt(m.to, 60) : null,
    text: excerpt(e.kind === 'lease' ? e.head.replace(/^#+\s*/, '') : e.text),
  }
}

const PRODUCT_ORDER: Record<CoordProduct, number> = { server: 0, control: 1, glasses: 2, other: 3 }
const PRODUCT_LABEL: Record<CoordProduct, string> = { server: 'Server', control: 'Control', glasses: 'COS Glasses', other: 'Version' }

function compareVersionsDesc(a: string, b: string): number {
  const pa = a.split('-')[0].split('.').map(Number), pb = b.split('-')[0].split('.').map(Number)
  for (let i = 0; i < 3; i += 1) if (pa[i] !== pb[i]) return pb[i] - pa[i]
  return b.localeCompare(a)
}

function slug(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9.]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'x'
}

function leaseLiveness(pid: number | null, host: string | null): 'alive' | 'dead' | 'unknown' {
  if (pid === null || !host) return 'unknown'
  const same = host.replace(/\.local$/i, '').toLowerCase() === hostname().replace(/\.local$/i, '').toLowerCase()
  if (!same) return 'unknown'
  try { process.kill(pid, 0); return 'alive' } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' ? 'alive' : 'dead' }
}

/** Steps by the convention (coordConventionMarker), or null when no line in the coordination uses it. */
function conventionSteps(items: Array<{ e: CoordEntry; m: CoordMarkers }>): { stepsSource: 'convention'; step: CoordinationView['step'] } | null {
  const notes = items.filter(x => x.e.kind !== 'lease')
  const marks = notes.filter(x => x.m.stepOf || x.m.milestone)
  if (!marks.length) return null
  const lastMark = notes.lastIndexOf(marks[marks.length - 1])
  const ended = notes.slice(lastMark + 1).some(x => x.m.closes) || (marks[marks.length - 1].m.closes)
  const numbered = [...marks].reverse().find(x => x.m.stepOf)
  const label = excerpt(marks[marks.length - 1].e.text, 80)
  const steps = marks.map(x => excerpt(x.e.text, 80))
  if (numbered) {
    const { n, total } = numbered.m.stepOf!
    return { stepsSource: 'convention', step: { index: ended ? total : n, total, label, steps } }
  }
  const opened = notes.slice(0, notes.indexOf(marks[0]) + 1).some(x => x.m.opens)
  const index = (opened ? 1 : 0) + marks.length + (ended ? 1 : 0)
  return { stepsSource: 'convention', step: { index, total: ended ? index : null, label, steps } }
}

/** Group parsed entries into coordinations and derive each one's state, owners, lanes and leases. Pure but for lease liveness. */
export function buildCoordinations(entries: readonly CoordEntry[], opts: BuildViewOptions): { coordinations: CoordinationView[]; leases: CoordLeaseView[] } {
  const now = opts.now
  const windowMs = Math.min(COORD_MAX_WINDOW_HOURS, Math.max(1, opts.windowHours ?? COORD_DEFAULT_WINDOW_HOURS)) * 3600_000
  const lastN = Math.min(COORD_MAX_LAST_ENTRIES, Math.max(1, opts.lastEntries ?? COORD_DEFAULT_LAST_ENTRIES))
  const since = now - windowMs
  const recent = entries.filter(e => e.at !== null && e.at >= since && e.at <= now + 10 * 60_000)

  const uf = new UnionFind()
  const versionProduct = new Map<string, CoordProduct>()
  const entryKeys: Array<string | null> = []
  const markers = recent.map(e => coordMarkersOf(e))

  recent.forEach((e, i) => {
    if (e.kind === 'lease' && e.lease) {
      const k = `l:${e.lease.lane}`
      uf.add(k, i)
      entryKeys.push(k)
      return
    }
    const refs = coordVersionsOf(e.head).filter(r => r.product !== 'other')
    const primary = refs.find(r => r.eligible) ?? null
    const lanes = [...e.head.slice(0, MARKER_SCAN_CHARS).matchAll(LANE_MENTION)].map(m => m[1].replace(/[.,:;]+$/, '').split(':')[0])
    if (!primary) {
      // A lane named in a line with no version still ties the line to that lane's coordination.
      if (lanes.length) { const k = `l:${lanes[0]}`; uf.add(k, i); entryKeys.push(k) } else entryKeys.push(null)
      return
    }
    const pk = `v:${primary.token}`
    uf.add(pk, i)
    versionProduct.set(primary.token, primary.product)
    for (const r of refs) {
      if (r === primary || !r.eligible || r.product === primary.product) continue
      const lo = Math.min(primary.index + primary.token.length, r.index + r.token.length)
      const hi = Math.max(primary.index, r.index)
      const between = e.head.slice(Math.min(lo, hi), Math.max(lo, hi))
      if (PAIR_BETWEEN.test(between)) {
        const rk = `v:${r.token}`
        uf.add(rk, i)
        versionProduct.set(r.token, r.product)
        uf.union(pk, rk)
      }
    }
    for (const lane of lanes) { const lk = `l:${lane}`; uf.add(lk, i); uf.union(pk, lk) }
    entryKeys.push(pk)
  })

  // A lane never tied to a version by a line is tied by the build number in its name (control-449-one-button: 0.5.449).
  const versionKeys = uf.keys().filter(k => k.startsWith('v:'))
  for (const lk of uf.keys().filter(k => k.startsWith('l:'))) {
    if (versionKeys.some(vk => uf.find(vk) === uf.find(lk))) continue
    const nums: string[] = lk.slice(2).match(/(?<!\d)\d{3}(?!\d)/g) ?? []
    const match = versionKeys
      .filter(vk => nums.includes(vk.slice(2).split('-')[0].split('.')[2]))
      .sort((a, b) => PRODUCT_ORDER[versionProduct.get(b.slice(2)) ?? 'other'] - PRODUCT_ORDER[versionProduct.get(a.slice(2)) ?? 'other'])
    if (match.length) uf.union(match[0], lk)
  }

  // Lines with no key follow the same author's last coordination (6 h), else the line before them (60 min), else General.
  const GENERAL = 'general'
  const lastByAuthor = new Map<string, { root: string; at: number }>()
  let prev: { root: string; at: number } | null = null
  const rootOf: string[] = []
  recent.forEach((e, i) => {
    const key = entryKeys[i]
    let root: string
    if (key) root = uf.find(key)
    else {
      const mine = e.author !== 'unattributed' ? lastByAuthor.get(e.author) : undefined
      if (mine && e.at! - mine.at <= 6 * 3600_000) root = mine.root
      else if (prev && e.at! - prev.at <= 60 * 60_000) root = prev.root
      else root = GENERAL
    }
    rootOf.push(root)
    if (e.kind !== 'lease') {
      if (e.author !== 'unattributed') lastByAuthor.set(e.author, { root, at: e.at! })
      prev = { root, at: e.at! }
    }
  })

  // Leases: the state files when we have them, the prose otherwise.
  const proseLeases = new Map<string, CoordEntry>()
  for (const e of entries) if (e.kind === 'lease' && e.lease) proseLeases.set(e.lease.resource, e)
  const leaseViews: CoordLeaseView[] = []
  const laneRoot = (lane: string | null): string | null => (lane && uf.has(`l:${lane}`) ? uf.find(`l:${lane}`) : null)
  const lastEvent = (resource: string): { lastHolder: string | null; lastEvent: string | null; lastEventAt: string | null } => {
    const e = proseLeases.get(resource)
    return e?.lease ? { lastHolder: redactCoordText(e.lease.holder), lastEvent: e.lease.op, lastEventAt: iso(e.at) } : { lastHolder: null, lastEvent: null, lastEventAt: null }
  }
  if (opts.stateLeases) {
    for (const l of opts.stateLeases) {
      const base = Date.parse(l.renewed ?? l.acquired ?? '')
      const expires = l.ttlMin && Number.isFinite(base) ? base + l.ttlMin * 60_000 : null
      const expired = expires !== null && now >= expires
      const live = leaseLiveness(l.pid, l.host)
      const lane = l.lane.split(':')[0]
      leaseViews.push({
        resource: l.resource, held: !expired, status: !expired ? (live === 'dead' ? 'held-dead-holder' : 'held') : live === 'dead' ? 'expired' : 'stale',
        holder: redactCoordText(l.lane), lane, pid: l.pid, acquiredAt: iso(Date.parse(l.acquired ?? '')), expiresAt: iso(expires), liveness: live, source: 'state', coordinationId: laneRoot(lane),
        ...lastEvent(l.resource),
      })
    }
    // coord.py deletes a lease file on release: a resource the prose knows with no file is free.
    for (const resource of proseLeases.keys()) {
      if (opts.stateLeases.some(l => l.resource === resource)) continue
      leaseViews.push({ resource, held: false, status: 'free', holder: null, lane: null, pid: null, acquiredAt: null, expiresAt: null, liveness: 'unknown', source: 'state', coordinationId: null, ...lastEvent(resource) })
    }
  } else {
    for (const [resource, e] of proseLeases) {
      const l = e.lease!
      const holding = l.op === 'ACQUIRED' || l.op === 'RENEWED'
      const expires = holding && l.ttlMin && e.at !== null ? e.at + l.ttlMin * 60_000 : null
      const held = holding && (expires === null || now < expires)
      leaseViews.push({
        resource, held, status: !holding ? 'free' : held ? 'held' : 'expired',
        holder: holding ? redactCoordText(l.holder) : null, lane: holding ? l.lane : null, pid: holding ? l.pid : null,
        acquiredAt: holding ? iso(e.at) : null, expiresAt: iso(expires), liveness: 'unknown', source: 'prose', coordinationId: holding ? laneRoot(l.lane) : null,
        ...lastEvent(resource),
      })
    }
  }

  const groups = new Map<string, number[]>()
  rootOf.forEach((root, i) => { const g = groups.get(root); if (g) g.push(i); else groups.set(root, [i]) })
  // A coordination is named for its first-seen VERSION (else its first-seen lane), so a lane that started work before the
  // version was written down does not name it, and later versions joining it do not rename it.
  const idOfRoot = new Map<string, string>()
  for (const k of uf.keys()) {
    const root = uf.find(k)
    const cur = idOfRoot.get(root)
    const better = !cur || (k.startsWith('v:') && !cur.startsWith('v:')) || (k.startsWith('v:') === cur.startsWith('v:') && uf.order(k) < uf.order(cur))
    if (better) idOfRoot.set(root, k)
  }
  const idOf = (root: string): string => {
    if (root === GENERAL) return 'coord-general'
    const k = idOfRoot.get(root) ?? root
    return `coord-${k.startsWith('v:') ? 'v' : 'lane'}-${slug(k.slice(2))}`
  }

  const coordinations: CoordinationView[] = []
  for (const [root, idxs] of groups) {
    const id = idOf(root)
    const members = uf.keys().filter(k => root !== GENERAL && uf.find(k) === root)
    const versions = members.filter(k => k.startsWith('v:')).map(k => ({ token: k.slice(2), product: versionProduct.get(k.slice(2)) ?? 'other' as CoordProduct }))
      .sort((a, b) => PRODUCT_ORDER[a.product] - PRODUCT_ORDER[b.product] || compareVersionsDesc(a.token, b.token))
    const laneNames = members.filter(k => k.startsWith('l:')).map(k => k.slice(2))
    let maxStep = 0
    let lastProgress = -1
    let problem: { kind: 'blocked' | 'held'; at: number; why: string } | null = null
    const owners = new Map<string, CoordOwner>()
    let counted = 0
    for (const i of idxs) {
      const e = recent[i], mk = markers[i]
      if (mk.step > 0) {
        if (mk.step > maxStep) maxStep = mk.step
        if (e.kind !== 'lease') lastProgress = i
      }
      if (mk.problem) problem = { kind: mk.problem, at: i, why: mk.markers.filter(x => /FAIL|BLOCK|HELD|SUITE EXIT [1-9]/.test(x)).join(', ') || mk.problem }
      else if (problem && mk.step >= 3 && e.kind !== 'lease') problem = null
      if (e.kind === 'note') {
        counted += 1
        const name = excerpt(e.author, 80)
        const o = owners.get(name)
        if (o) o.entries += 1
        else owners.set(name, { name, platform: e.platform, entries: 1, share: 0 })
      }
    }
    for (const o of owners.values()) o.share = counted ? Math.round((o.entries / counted) * 100) / 100 : 0
    const label = maxStep > 0 ? COORD_STEPS[maxStep - 1] : null
    const state: CoordState = problem && problem.at >= lastProgress ? problem.kind : label ?? 'active'
    const steps = conventionSteps(idxs.map(i => ({ e: recent[i], m: markers[i] })))
      ?? (maxStep > 0
        ? { stepsSource: 'inferred' as const, step: { index: maxStep, total: COORD_STEPS.length, label, steps: COORD_STEPS } }
        : { stepsSource: 'none' as const, step: { index: 0, total: null, label: null, steps: [] as string[] } })
    const lanes: CoordLaneView[] = laneNames.map(lane => {
      const events = idxs.filter(i => recent[i].kind === 'lease' && recent[i].lease!.lane === lane)
      const last = events.length ? recent[events[events.length - 1]].at : null
      return { lane, held: leaseViews.some(l => l.held && l.lane === lane), lastAt: iso(last), leaseEvents: events.length }
    }).sort((a, b) => Number(b.held) - Number(a.held) || (b.lastAt ?? '').localeCompare(a.lastAt ?? ''))
    const latest = new Map<CoordProduct, string>()
    for (const v of versions) if (!latest.has(v.product)) latest.set(v.product, v.token)
    const title = root === GENERAL ? 'Other notes'
      : versions.length ? [...latest].map(([p, t]) => `${PRODUCT_LABEL[p]} ${t}`).join(' + ')
        : `Lane ${laneNames[0] ?? root.slice(2)}`
    const first = recent[idxs[0]].at, lastAt = recent[idxs[idxs.length - 1]].at
    coordinations.push({
      id,
      title,
      versions,
      state,
      stateReason: problem && state === problem.kind ? problem.why : null,
      stepsSource: steps.stepsSource,
      step: steps.step,
      owners: [...owners.values()].sort((a, b) => b.entries - a.entries || a.name.localeCompare(b.name)),
      lanes,
      leases: leaseViews.filter(l => l.coordinationId === root).map(l => ({ ...l, coordinationId: id })),
      entryCount: idxs.length,
      firstAt: iso(first),
      lastAt: iso(lastAt),
      lastEntries: idxs.slice(-lastN).map(i => entryView(recent[i], markers[i])),
    })
  }
  for (const l of leaseViews) if (l.coordinationId !== null) l.coordinationId = idOf(l.coordinationId)
  coordinations.sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? '') || a.id.localeCompare(b.id))
  return { coordinations, leases: leaseViews }
}

// ─────────────────────────────────────────────────────────────── async incremental reader

interface CoordCache {
  path: string
  ino: number
  size: number
  mtimeMs: number
  /** First byte of the first line parsed. 0: the whole file is parsed. */
  parsedFrom: number
  /** End of the last complete line parsed. Growth is read from here. */
  parsedTo: number
  parser: CoordParser
  /** Entries parsed from blocks before `parser` began (older first). */
  older: CoordEntry[]
}

let cache: CoordCache | null = null
let inflight: Promise<CoordCache> | null = null
export const coordParseStats = { fullParses: 0, incrementalParses: 0, backfills: 0, bytesRead: 0 }

/** Tests: forget the parse cache. */
export function resetCoordViewCache(): void {
  cache = null
  inflight = null
  discovered = null
  coordParseStats.fullParses = 0
  coordParseStats.incrementalParses = 0
  coordParseStats.backfills = 0
  coordParseStats.bytesRead = 0
}

/**
 * Feed bytes [from, to) of the file to `parser`, a chunk at a time, yielding to the event loop between
 * chunks. `skipPartial`: the first line is a fragment (the read began mid-line) and is dropped.
 * Returns the offset of the first line fed and the end of the last complete line.
 */
async function feedRange(fh: FileHandle, parser: CoordParser, from: number, to: number, skipPartial: boolean): Promise<{ first: number; end: number }> {
  let pos = from
  let carry: Buffer = Buffer.alloc(0)
  let carryStart = from
  let skipping = skipPartial
  let first = -1
  let end = from
  while (pos < to) {
    const len = Math.min(COORD_READ_CHUNK_BYTES, to - pos)
    const buf = Buffer.allocUnsafe(len)
    const { bytesRead } = await fh.read(buf, 0, len, pos)
    if (bytesRead <= 0) break
    coordParseStats.bytesRead += bytesRead
    const chunk = carry.length ? Buffer.concat([carry, buf.subarray(0, bytesRead)]) : buf.subarray(0, bytesRead)
    const chunkStart = carry.length ? carryStart : pos
    let lineStart = 0
    let nl = chunk.indexOf(0x0a, lineStart)
    while (nl !== -1) {
      const absStart = chunkStart + lineStart
      if (skipping) skipping = false
      else {
        if (first < 0) first = absStart
        parser.feed(chunk.toString('utf8', lineStart, nl), absStart)
      }
      lineStart = nl + 1
      end = chunkStart + lineStart
      nl = chunk.indexOf(0x0a, lineStart)
    }
    carry = Buffer.from(chunk.subarray(lineStart))
    carryStart = chunkStart + lineStart
    pos += bytesRead
    await yieldToLoop()
  }
  if (first < 0) first = end
  return { first, end }
}

async function parseFresh(path: string, st: { ino: number; size: number; mtimeMs: number }): Promise<CoordCache> {
  coordParseStats.fullParses += 1
  const fh = await fsp.open(path, 'r')
  try {
    const start = Math.max(0, st.size - COORD_TAIL_BYTES)
    const parser = new CoordParser()
    const { first, end } = await feedRange(fh, parser, start, st.size, start > 0)
    return { path, ino: st.ino, size: st.size, mtimeMs: st.mtimeMs, parsedFrom: start === 0 ? 0 : first, parsedTo: end, parser, older: [] }
  } finally { await fh.close() }
}

async function parseAppended(c: CoordCache, st: { size: number; mtimeMs: number }): Promise<CoordCache> {
  coordParseStats.incrementalParses += 1
  const fh = await fsp.open(c.path, 'r')
  try {
    const { end } = await feedRange(fh, c.parser, c.parsedTo, st.size, false)
    return { ...c, size: st.size, mtimeMs: st.mtimeMs, parsedTo: end }
  } finally { await fh.close() }
}

/** Parse one more block before `parsedFrom` and keep its entries as `older`. */
async function backfill(c: CoordCache): Promise<CoordCache> {
  coordParseStats.backfills += 1
  const fh = await fsp.open(c.path, 'r')
  try {
    const start = Math.max(0, c.parsedFrom - COORD_TAIL_BYTES)
    const parser = new CoordParser()
    const { first } = await feedRange(fh, parser, start, c.parsedFrom, start > 0)
    return { ...c, parsedFrom: start === 0 ? 0 : first, older: [...parser.entries, ...c.older] }
  } finally { await fh.close() }
}

function allEntries(c: CoordCache): CoordEntry[] {
  return c.older.length ? [...c.older, ...c.parser.entries] : c.parser.entries
}

function earliestAt(c: CoordCache): number | null {
  for (const e of allEntries(c)) if (e.at !== null) return e.at
  return null
}

function trim(c: CoordCache, now: number): void {
  const cut = now - CACHE_KEEP_MS
  const drop = (list: CoordEntry[]): number => { let i = 0; while (i < list.length - 1 && (list[i].at ?? cut) < cut) i += 1; return i }
  if (c.older.length) c.older.splice(0, drop(c.older))
  const n = drop(c.parser.entries)
  if (n > 0) c.parser.entries.splice(0, n)
}

/** The parsed entries of `path`, read incrementally, covering at least `windowHours` back from `now` when the file has them. */
export async function readCoordEntries(path: string, opts: { now: number; windowHours?: number }): Promise<{ entries: CoordEntry[]; cache: Readonly<CoordCache>; parseMs: number }> {
  const t0 = performance.now()
  const run = async (): Promise<CoordCache> => {
    const st = await fsp.stat(path)
    if (!st.isFile()) throw new Error('coord_not_a_file')
    let c = cache
    if (!c || c.path !== path || c.ino !== st.ino || st.size < c.parsedTo) c = await parseFresh(path, st)
    else if (st.size !== c.size || st.mtimeMs !== c.mtimeMs) c = st.size > c.parsedTo ? await parseAppended(c, st) : { ...c, size: st.size, mtimeMs: st.mtimeMs }
    const windowMs = Math.min(COORD_MAX_WINDOW_HOURS, Math.max(1, opts.windowHours ?? COORD_DEFAULT_WINDOW_HOURS)) * 3600_000
    let read = c.size - c.parsedFrom
    while (c.parsedFrom > 0 && read < COORD_MAX_READ_BYTES) {
      const earliest = earliestAt(c)
      if (earliest !== null && earliest < opts.now - windowMs) break
      c = await backfill(c)
      read = c.size - c.parsedFrom
    }
    trim(c, opts.now)
    cache = c
    return c
  }
  // One read at a time: a second request waits for the first instead of reading the file twice.
  const prior = inflight
  const mine: Promise<CoordCache> = (prior ? prior.catch(() => null).then(run) : run())
  inflight = mine
  try {
    const c = await mine
    return { entries: allEntries(c), cache: c, parseMs: Math.round((performance.now() - t0) * 10) / 10 }
  } finally {
    if (inflight === mine) inflight = null
  }
}

// ─────────────────────────────────────────────────────────────── locating the file and the lease state

let discovered: { at: number; path: string | null } | null = null

async function isFile(p: string): Promise<boolean> {
  try { return (await fsp.stat(p)).isFile() } catch { return false }
}

/**
 * The COORD file: COS_COORD_FILE when set (null when it is not a file), otherwise the most recently
 * modified `<operations>/<domain>/wkNN_YYYY/COORD_<name>.md`. Discovery is cached for a minute.
 */
export async function resolveCoordFile(env: NodeJS.ProcessEnv = process.env, now = Date.now()): Promise<string | null> {
  const explicit = env.COS_COORD_FILE?.trim()
  if (explicit) { const p = resolve(explicit); return (await isFile(p)) ? p : null }
  if (discovered && now - discovered.at < DISCOVERY_TTL_MS) return discovered.path
  let best: { path: string; mtimeMs: number; size: number } | null = null
  const ops = resolveCosOperationsDir()
  if (ops) {
    const domains = await fsp.readdir(ops, { withFileTypes: true }).catch(() => [])
    for (const d of domains) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue
      const weeks = await fsp.readdir(join(ops, d.name), { withFileTypes: true }).catch(() => [])
      for (const w of weeks) {
        if (!w.isDirectory() || !/^wk\d{1,2}_\d{4}$/.test(w.name)) continue
        const files = await fsp.readdir(join(ops, d.name, w.name)).catch(() => [] as string[])
        for (const f of files) {
          if (!/^COORD_[^/]*\.md$/.test(f) || / \d+\.md$/.test(f)) continue
          const p = join(ops, d.name, w.name, f)
          const st = await fsp.stat(p).catch(() => null)
          if (!st?.isFile()) continue
          if (!best || st.mtimeMs > best.mtimeMs || (st.mtimeMs === best.mtimeMs && st.size > best.size)) best = { path: p, mtimeMs: st.mtimeMs, size: st.size }
        }
      }
    }
  }
  discovered = { at: now, path: best?.path ?? null }
  return discovered.path
}

/** coord.py's state folder: COS_COORD_STATE_DIR, else `<scripts>/.coord` (COS_SCRIPTS_DIR or `<operations>/scripts`). */
export function resolveCoordStateDir(env: NodeJS.ProcessEnv = process.env): string | null {
  const explicit = env.COS_COORD_STATE_DIR?.trim()
  if (explicit) return resolve(explicit)
  const scripts = env.COS_SCRIPTS_DIR?.trim() ? resolve(env.COS_SCRIPTS_DIR.trim()) : (() => { const ops = resolveCosOperationsDir(); return ops ? join(ops, 'scripts') : null })()
  return scripts ? join(scripts, '.coord') : null
}

/**
 * The live leases from `<state>/leases/<resource>.json` (coord.py writes them atomically and deletes
 * them on release). iCloud copies (`swift-slot 2.json`) are ignored. Null when the folder is unreadable.
 */
export async function readCoordStateLeases(stateDir: string | null): Promise<CoordStateLease[] | null> {
  if (!stateDir) return null
  const dir = join(stateDir, 'leases')
  let names: string[]
  try { names = await fsp.readdir(dir) } catch { return null }
  const out: CoordStateLease[] = []
  for (const name of names) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._@-]{0,127}\.json$/.test(name)) continue
    try {
      const raw = JSON.parse(await fsp.readFile(join(dir, name), 'utf8')) as Record<string, unknown>
      if (typeof raw.resource !== 'string' || typeof raw.lane !== 'string') continue
      out.push({
        resource: raw.resource, lane: raw.lane,
        pid: typeof raw.pid === 'number' ? raw.pid : null,
        host: typeof raw.host === 'string' ? raw.host : null,
        acquired: typeof raw.acquired === 'string' ? raw.acquired : null,
        renewed: typeof raw.renewed === 'string' ? raw.renewed : null,
        ttlMin: typeof raw.ttl_min === 'number' ? raw.ttl_min : null,
      })
    } catch { /* a file mid-write or not a lease: skipped */ }
  }
  return out
}

/** The whole view for one file. */
export async function buildCoordView(path: string, opts: BuildViewOptions): Promise<CoordView> {
  const windowHours = Math.min(COORD_MAX_WINDOW_HOURS, Math.max(1, opts.windowHours ?? COORD_DEFAULT_WINDOW_HOURS))
  const { entries, cache: c, parseMs } = await readCoordEntries(path, { now: opts.now, windowHours })
  const { coordinations, leases } = buildCoordinations(entries, { ...opts, windowHours })
  return {
    v: COORD_VIEW_VERSION,
    updatedAt: new Date(opts.now).toISOString(),
    available: true,
    source: { file: basename(path), bytes: c.size, modifiedAt: new Date(c.mtimeMs).toISOString(), parsedFromByte: c.parsedFrom, windowHours, parseMs, entriesParsed: entries.length },
    coordinations,
    leases,
  }
}
