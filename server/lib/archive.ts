// Daily archive system — persists conversation history beyond session TTL
// Archives are stored as JSON files per day in ~/.cos-glasses/data/archive/
// Each day's archive contains one or more "chats" (split by context breaks)
// Summaries are generated via `claude -p --model sonnet`, budget-capped per day.

import { localDay } from './local-day.js'
import { chmodSync, mkdirSync, readdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { logTokenAudit } from './token-audit.js'
import { atomicWriteFileSync, loadJsonOrQuarantine } from './atomic-fs.js'
import { consumeArchiveLLMBudget } from './archive-budget.js'
import { mergeMediaAttachmentRefs, type MediaAttachmentRef } from '../../shared/media-attachment.js'
import { secureExistingPrivateFile } from './secure-user-config.js'

import type { Exchange } from './conversation.js'
import { resolveExchangePairModel } from './conversation.js'
import type { ModelPreference } from '../../shared/model-preference.js'

import { dataPath } from './data-dir.js'
import { claudeKeySecretsGuardArgs } from './key-secrets-guard.js'
const ARCHIVE_DIR = dataPath('archive')

// ── Interfaces ──────────────────────────────────────────────

export interface ArchivedChat {
  id: number
  sessionId: string            // Original 8-char UUID from conversation.ts (added v3.9.0)
  exchanges: Exchange[]
  startedAt: number
  endedAt: number
  exchangeCount: number
  summary: string
}

export interface DailyArchive {
  date: string             // YYYY-MM-DD
  summary: string          // <60 char day summary
  chats: ArchivedChat[]
  archivedAt: string       // ISO timestamp
}

export interface ArchiveDateSummary {
  date: string
  summary: string
  chatCount: number
  exchangeCount: number
}

export interface ArchiveChatSummary {
  index: number
  summary: string
  exchangeCount: number
  startedAt: number
}

// ── Internal: session structure for archiving ────────────────

export interface SessionToArchive {
  id: string
  exchanges: Exchange[]
  contextBreaks: number[]
  createdAt: number
  lastActivity: number
  /** Optional session-level model fallback for pre-stamp exchange pairs. */
  modelPreference?: ModelPreference | null
}

// ── Directory management ────────────────────────────────────

function ensureArchiveDir(): string {
  mkdirSync(ARCHIVE_DIR, { recursive: true, mode: 0o700 })
  chmodSync(ARCHIVE_DIR, 0o700)
  return ARCHIVE_DIR
}

function archivePath(date: string): string {
  return resolve(ensureArchiveDir(), `${date}.json`)
}

// ── Read/Write ──────────────────────────────────────────────

export function loadArchive(date: string): DailyArchive | null {
  const path = archivePath(date)
  secureExistingPrivateFile(path)
  const result = loadJsonOrQuarantine<DailyArchive>(path)
  if (result.status === 'corrupt') {
    // Loud — a silent return masked archive corruption as "day unavailable"
    console.error(
      `[archive] Corrupt archive for ${date} quarantined to ${result.quarantinedAs}. ` +
      `Raw bytes are recoverable by hand from that file.`,
      result.error,
    )
    return null
  }
  if (result.status === 'missing') return null
  // Defense: a valid-JSON but wrong-shape day file (no chats[]) would make the
  // readers throw 500 AND drop the archive listing into its catch → the whole
  // Message History list vanishes on one bad file. Coerce to an empty day.
  const data = result.data
  if (data && !Array.isArray(data.chats)) data.chats = []
  return data
}

function saveArchive(archive: DailyArchive): void {
  ensureArchiveDir()
  atomicWriteFileSync(archivePath(archive.date), JSON.stringify(archive, null, 2))
}

// Per-date write lock — prevents `runDailyArchiveMirror` from racing parallel
// appends on the same day file. Each appendToArchive chains behind the current
// in-flight write for that date. Lock map is cleaned up when the chain resolves.
const archiveWriteLocks = new Map<string, Promise<void>>()

function withArchiveLock<T>(date: string, op: () => Promise<T>): Promise<T> {
  const prev = archiveWriteLocks.get(date) ?? Promise.resolve()
  const next = prev.then(op, op) // run op regardless of prior success/failure
  // Store a void-typed tail in the lock map so a rejection here doesn't cause
  // unhandled-rejection noise — op's result is returned to the caller via `next`.
  const tail: Promise<void> = next.then(() => undefined, () => undefined)
  archiveWriteLocks.set(date, tail)
  tail.finally(() => {
    if (archiveWriteLocks.get(date) === tail) archiveWriteLocks.delete(date)
  })
  return next
}

// ── Chat splitting ──────────────────────────────────────────

/** Split a session's exchanges into chats using contextBreaks[] timestamps */
export function splitSessionIntoChats(session: SessionToArchive): ArchivedChat[] {
  const { exchanges, contextBreaks } = session
  if (exchanges.length === 0) return []

  // Build break points (sorted)
  const breaks = [...contextBreaks].sort((a, b) => a - b)
  const chats: ArchivedChat[] = []
  let chatId = 0

  // Find chat boundaries
  const boundaries: number[] = [0] // start index of each chat
  for (const breakTs of breaks) {
    // Find first exchange after this break
    const idx = exchanges.findIndex(e => e.timestamp > breakTs)
    if (idx > 0 && !boundaries.includes(idx)) {
      boundaries.push(idx)
    }
  }

  // Build chats from boundaries
  for (let b = 0; b < boundaries.length; b++) {
    const startIdx = boundaries[b]
    const endIdx = b + 1 < boundaries.length ? boundaries[b + 1] : exchanges.length
    const chatExchanges = exchanges.slice(startIdx, endIdx)
    if (chatExchanges.length === 0) continue

    chats.push({
      id: chatId++,
      sessionId: session.id,
      exchanges: chatExchanges,
      startedAt: chatExchanges[0].timestamp,
      endedAt: chatExchanges[chatExchanges.length - 1].timestamp,
      exchangeCount: chatExchanges.length,
      summary: '', // filled by generateChatSummary
    })
  }

  return chats
}

// ── Summary generation ──────────────────────────────────────

/** Deterministic fallback used when LLM is budget-skipped or errors out. */
function fallbackChatSummary(exchanges: Exchange[]): string {
  const firstQuery = exchanges.find(e => e.role === 'user')?.content ?? ''
  if (!firstQuery.trim()) return 'Empty chat'
  return firstQuery.length > 57 ? firstQuery.slice(0, 57) + '...' : firstQuery
}

function fallbackDaySummary(chats: ArchivedChat[]): string {
  const summaries = chats.map(c => {
    const first = c.exchanges.find(e => e.role === 'user')?.content ?? ''
    return first.length > 30 ? first.slice(0, 27) + '...' : first
  }).filter(Boolean)
  return summaries.slice(0, 2).join(', ').slice(0, 60) || 'Day activity'
}

/**
 * Run the archive summarizer without invoking a shell.
 *
 * The archived query text is user-controlled. It must travel over stdin, never
 * through a command string, so shell metacharacters remain inert data.
 */
function runClaudeArchiveSummary(input: string, instruction: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const proc = spawn('claude', ['-p', '--model', 'sonnet', ...claudeKeySecretsGuardArgs(), instruction], {
      stdio: ['pipe', 'pipe', 'pipe'],
    })

    let stdout = ''
    let stderr = ''
    let settled = false

    const finish = (error?: Error) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error) reject(error)
      else resolve(stdout)
    }

    const timer = setTimeout(() => {
      proc.kill('SIGTERM')
      finish(new Error('Archive summary timed out'))
    }, 15_000)
    timer.unref?.()

    proc.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < 16_384) stdout += chunk.toString().slice(0, 16_384 - stdout.length)
    })
    proc.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < 4_096) stderr += chunk.toString().slice(0, 4_096 - stderr.length)
    })
    proc.on('error', error => finish(error))
    proc.on('close', code => {
      if (code === 0) finish()
      else finish(new Error(`Archive summary exited ${code}: ${stderr.trim()}`))
    })

    // Ignore EPIPE here; the close/error handlers above own the final outcome.
    proc.stdin.on('error', () => {})
    proc.stdin.end(input)
  })
}

/** Generate a <60 char summary for a single chat via claude -p.
 *  Budget-capped: if MAX_DAILY_ARCHIVE_LLM_CALLS is exhausted or `skipLLM` is
 *  passed, returns a deterministic string fallback. */
export async function generateChatSummary(exchanges: Exchange[], skipLLM = false): Promise<string> {
  if (skipLLM || !consumeArchiveLLMBudget()) {
    return fallbackChatSummary(exchanges)
  }

  const userQueries = exchanges
    .filter(e => e.role === 'user')
    .map(e => e.content)
    .slice(0, 10) // cap to avoid token overflow
    .join('\n')

  if (!userQueries.trim()) return 'Empty chat'

  const startMs = Date.now()
  try {
    const stdout = await runClaudeArchiveSummary(
      userQueries,
      'Summarize these COS Glasses queries into a single title under 60 characters. Just the title, no quotes, no explanation.',
    )
    const result = stdout.trim()

    logTokenAudit({
      source: 'g2-archive',
      model: 'sonnet',
      inputChars: userQueries.length + 100,
      outputChars: result.length,
      durationMs: Date.now() - startMs,
      caller: 'chat_summary',
    })

    // Validate: must be reasonable length
    if (result.length > 0 && result.length <= 80) {
      return result.slice(0, 60)
    }
  } catch {
    // Fall through to fallback
  }

  return fallbackChatSummary(exchanges)
}

/** Generate a <60 char summary for a full day's chats. Same budget semantics. */
export async function generateDaySummary(chats: ArchivedChat[], skipLLM = false): Promise<string> {
  if (skipLLM || !consumeArchiveLLMBudget()) {
    return fallbackDaySummary(chats)
  }

  const allQueries = chats
    .flatMap(c => c.exchanges.filter(e => e.role === 'user').map(e => e.content))
    .slice(0, 15)
    .join('\n')

  if (!allQueries.trim()) return 'No activity'

  const startMs = Date.now()
  try {
    const stdout = await runClaudeArchiveSummary(
      allQueries,
      'Summarize these COS Glasses queries from one day into a daily title under 60 characters. Just the title, no quotes.',
    )
    const result = stdout.trim()

    logTokenAudit({
      source: 'g2-archive',
      model: 'sonnet',
      inputChars: allQueries.length + 100,
      outputChars: result.length,
      durationMs: Date.now() - startMs,
      caller: 'day_summary',
    })

    if (result.length > 0 && result.length <= 80) {
      return result.slice(0, 60)
    }
  } catch {
    // Fall through to fallback
  }

  return fallbackDaySummary(chats)
}

// ── Archive operations ──────────────────────────────────────

export interface AppendToArchiveOpts {
  /** When true, skip all `claude -p` summary calls — use deterministic string
   *  fallbacks instead. Used by the daily archive-mirror path to prevent a
   *  cost spike on boot after long idle periods. */
  skipLLM?: boolean
}

/** Append an archived session (split into chats) to a daily archive file.
 *  Serialized per date via `withArchiveLock` so concurrent callers cannot
 *  race on load→mutate→save and clobber each other's writes. */
export async function appendToArchive(
  date: string,
  session: SessionToArchive,
  opts: AppendToArchiveOpts = {},
): Promise<void> {
  return withArchiveLock(date, async () => {
    const existing = loadArchive(date)
    const newChats = splitSessionIntoChats(session)

    // Generate summaries for new chats
    for (const chat of newChats) {
      chat.summary = await generateChatSummary(chat.exchanges, opts.skipLLM)
    }

    if (existing) {
      // UPSERT, never blind-append.
      //
      // `runDailyArchiveMirror` walks every session still resident in memory, skips
      // only TODAY's, and archives the rest -- at boot and every 24h -- WITHOUT
      // evicting them from the map. This merge used to be
      // `existing.chats.push(...newChats)`, so a session that stayed resident gained
      // one more copy of itself in its day file on every single restart, forever.
      //
      // Measured on the live corpus before this fix: 1.28 GB across 176 day files, of
      // which ~1.26 GB (98%) was duplicates, 31 files affected. 2026-07-30.json was
      // 343 MB holding 4,421 chats belonging to exactly TWO sessions -- ~2,210 copies
      // of roughly 0.16 MB of real content. 2026-07-28.json was 69 MB of ONE
      // conversation, 2,388 times over. That is why the archive index and archive
      // search (both shipped in 6.38.0) reported inflated counts, and why a day file
      // ever reached a size that costs 1.2 GB of heap to parse.
      //
      // IDENTITY IS (sessionId, startedAt). `startedAt` is the chat's first exchange
      // timestamp, so it survives re-archiving. `id` does NOT -- it is renumbered on
      // every merge, which is precisely why the old code could never recognise a chat
      // it had already written. Verified against the real corpus: this key collapses
      // 2026-07-30 from 4,421 chats to 2, and leaves an unaffected day (2026-08-17,
      // 12 chats) at exactly 12 -- so it does not over-merge distinct conversations.
      const keyOf = (c: ArchivedChat): string => `${c.sessionId}:${c.startedAt}`
      const byKey = new Map<string, ArchivedChat>()
      for (const chat of existing.chats) {
        const key = keyOf(chat)
        const prior = byKey.get(key)
        // Self-heal: a file written before this fix already contains duplicates.
        // Keep the most complete copy rather than the first one encountered.
        if (!prior || chat.exchangeCount > prior.exchangeCount) byKey.set(key, chat)
      }
      const hadDuplicates = byKey.size !== existing.chats.length

      let changed = false
      for (const incoming of newChats) {
        const key = keyOf(incoming)
        const prior = byKey.get(key)
        // REPLACE rather than skip: a session archived yesterday with 5 exchanges that
        // now holds 8 must update, not be discarded as "already seen".
        if (!prior || incoming.exchangeCount > prior.exchangeCount) {
          byKey.set(key, incoming)
          changed = true
        }
      }

      // Nothing new and nothing to repair: return WITHOUT rewriting. Re-serialising a
      // large day file to produce identical bytes is pure cost on the process that
      // also records the wearer's live session, and it is the common case at boot.
      if (!changed && !hadDuplicates) return

      const merged = [...byKey.values()].sort((a, b) => a.startedAt - b.startedAt)
      merged.forEach((chat, i) => { chat.id = i })
      existing.chats = merged
      existing.summary = await generateDaySummary(existing.chats, opts.skipLLM)
      existing.archivedAt = new Date().toISOString()
      saveArchive(existing)
    } else {
      const archive: DailyArchive = {
        date,
        summary: await generateDaySummary(newChats, opts.skipLLM),
        chats: newChats,
        archivedAt: new Date().toISOString(),
      }
      saveArchive(archive)
    }
  })
}

// ── Query functions ─────────────────────────────────────────

/** List all archive dates with summaries */
/** Sidecar index location. Deliberately a SIBLING of the archive directory, not
 *  a file inside it: anything living in that directory has to be excluded by
 *  every readdir filter forever, and one missed filter turns the cache into a
 *  phantom "day". */
export function archiveIndexPath(): string {
  return dataPath('archive-index.json')
}

/** The archive directory, for readers that must NOT materialise a day file. */
export function archiveDir(): string {
  return ensureArchiveDir()
}

/**
 * Date strings only, straight from readdir — no file is opened.
 *
 * The richer per-day summaries (chat and exchange counts) come from the sidecar
 * index in archive-index.ts. The listing this replaced reached them by
 * JSON.parsing EVERY day file. Measured on the real corpus that is 1.2 GB across
 * 175 files, and the single largest day (2026-07-30, 343 MB) costs 1.2 GB heap /
 * 2.3 GB RSS to parse on its own. Anything that only needs to know WHICH days
 * exist must use this instead, on a server that is also running the wearer's live
 * session.
 */
export function listArchiveDateStrings(): string[] {
  try {
    ensureArchiveDir()
    return readdirSync(ARCHIVE_DIR)
      .filter(f => f.endsWith('.json'))
      .map(f => f.slice(0, -'.json'.length))
      .filter(d => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort()
      .reverse()
  } catch {
    return []
  }
}

// listArchiveDates() REMOVED (2026-08-26). It produced its summaries by
// JSON.parsing every day file -- 175 files / 1.2 GB on the real corpus, and 1.2 GB
// heap / 2.3 GB RSS for the single largest day alone -- on the process that also
// runs the wearer's live session. The /api/archive route now reads the sidecar
// index (archive-index.ts) instead. Deleted rather than deprecated: an uncalled
// landmine is still a landmine, and the next caller would not know.

/** Get chat summaries for a specific day */
export function getArchiveChats(date: string): ArchiveChatSummary[] {
  const archive = loadArchive(date)
  if (!archive) return []
  return archive.chats.map(c => ({
    index: c.id,
    summary: c.summary,
    exchangeCount: c.exchangeCount,
    startedAt: c.startedAt,
  }))
}

/** Get paired Q&A messages for a specific chat within a day. Request refs on
 * the user turn and model-output refs on the assistant turn surface together.
 * Deliberately no origin label here (6.43.4): the day view carries it. */
export function getArchiveChatMessages(
  date: string,
  chatIndex: number,
): Array<{ query: string; text: string; timestamp: number; attachments?: MediaAttachmentRef[] }> {
  const archive = loadArchive(date)
  if (!archive) return []
  const chat = archive.chats.find(c => c.id === chatIndex)
  if (!chat) return []

  const messages: Array<{ query: string; text: string; timestamp: number; attachments?: MediaAttachmentRef[] }> = []
  for (let i = 0; i < chat.exchanges.length; i++) {
    const ex = chat.exchanges[i]
    if (ex.role === 'user') {
      const next = chat.exchanges[i + 1]
      if (next && next.role === 'assistant') {
        const attachments = mergeMediaAttachmentRefs(ex.attachments, next.attachments)
        messages.push({
          query: ex.content,
          text: next.content,
          timestamp: next.timestamp,
          ...(attachments.length > 0 ? { attachments } : {}),
        })
        i++ // skip assistant
      }
    }
  }
  return messages
}

/** Get all messages for a day (flat, across all chats) — for phone browser.
 *  `sessionId` is included so the today/all-messages endpoint can dedup on
 *  (sessionId, timestamp) instead of bare timestamp (collision-prone). */
export function getArchiveDayMessages(
  date: string,
  /** 7.0.110: told each message's job (clientJobId and generation) when its exchange kept one. Adds no field. */
  onJob?: (message: object, job: { clientJobId: string; generation: number }) => void,
): Array<{ query: string; text: string; timestamp: number; queryTimestamp?: number; chatIndex: number; sessionId: string; no?: number; globalMsgNum?: number; messageEra?: string; modelPreference?: string; origin?: 'routine' | 'task'; originId?: string; attachments?: MediaAttachmentRef[] }> {
  const archive = loadArchive(date)
  if (!archive) return []

  const messages: Array<{ query: string; text: string; timestamp: number; queryTimestamp?: number; chatIndex: number; sessionId: string; no?: number; globalMsgNum?: number; messageEra?: string; modelPreference?: string; origin?: 'routine' | 'task'; originId?: string; attachments?: MediaAttachmentRef[] }> = []
  for (const chat of archive.chats) {
    for (let i = 0; i < chat.exchanges.length; i++) {
      const ex = chat.exchanges[i]
      if (ex.role === 'user') {
        const next = chat.exchanges[i + 1]
        if (next && next.role === 'assistant') {
          const attachments = mergeMediaAttachmentRefs(ex.attachments, next.attachments)
          const globalMsgNum = ex.globalMsgNum ?? next.globalMsgNum
          const messageEra = ex.messageEra ?? next.messageEra
          const modelPreference = resolveExchangePairModel(ex, next, null)
          // Same one-half rule as the live view (routes/sessions.ts).
          const stamped = ex.origin ? ex : next
          const message = {
            query: ex.content,
            text: next.content,
            timestamp: next.timestamp,
            // 7.0.33 A2: the question's own time, as in the live view (routes/sessions.ts).
            ...(Number.isFinite(ex.timestamp) ? { queryTimestamp: ex.timestamp } : {}),
            chatIndex: chat.id,
            sessionId: chat.sessionId,
            ...(globalMsgNum != null ? { no: globalMsgNum, globalMsgNum } : {}),
            ...(messageEra ? { messageEra } : {}),
            ...(modelPreference ? { modelPreference } : {}),
            ...(stamped.origin ? { origin: stamped.origin, ...(stamped.originId ? { originId: stamped.originId } : {}) } : {}),
            ...(attachments.length > 0 ? { attachments } : {}),
          }
          messages.push(message)
          const jobHalf = typeof ex.clientJobId === 'string' ? ex : next
          if (onJob && typeof jobHalf.clientJobId === 'string' && Number.isInteger(jobHalf.generation)) {
            onJob(message, { clientJobId: jobHalf.clientJobId, generation: jobHalf.generation as number })
          }
          i++
        }
      }
    }
  }
  return messages
}

// ── Startup check ───────────────────────────────────────────

/** Check if yesterday needs archiving (handles overnight server restarts) */
export function checkYesterdayArchive(): void {
  const yesterday = localDay(Date.now() - 86_400_000)
  const existing = loadArchive(yesterday)
  if (!existing) {
    // No yesterday archive exists — but we can't archive sessions that are already expired
    // This is a no-op unless we add persistent session storage beyond TTL
    // The main trigger is the session expiry hook in conversation.ts
    console.log(`[archive] No archive for ${yesterday} — sessions may have already expired`)
  }
}

// Run on module load
checkYesterdayArchive()
