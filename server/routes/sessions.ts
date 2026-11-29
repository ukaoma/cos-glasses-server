// Session endpoints — recent list, full history, existence check, client-format messages, context breaks, end
import { Router } from 'express'
import { getRecentSessions, getHistory, sessionExists, addContextBreak, endSession, getSessionRaw, getActiveSessions, resolveExchangePairModel, ensureArchiveMirrorForDay } from '../lib/conversation.js'
import { buildSessionLogEntry, lookupRangesFromHistory, readSessionLogRanges, writeSessionLogIfChanged } from '../lib/session-log.js'
import { getArchiveDayMessages, listArchiveDateStrings } from '../lib/archive.js'
import { recentMessagesLimit, selectRecentMessages } from '../lib/recent-messages.js'
import { localDay } from '../lib/local-day.js'
import { clearCodexEngineSession } from '../lib/codex-engine-sessions.js'
import { mergeMediaAttachmentRefs, type MediaAttachmentRef } from '../../shared/media-attachment.js'
import { currentMessageEraState, exchangeBelongsToEra, type MessageEraState } from '../lib/message-era.js'
import { getMediaStore } from '../lib/media-store.js'
import { messageSessionNames } from '../lib/message-session-names.js'

export const sessionsRouter = Router()
let mediaAssociationLookupWarned = false

/** Conversation exchanges are the normal attachment projection. The media
 * store fallback repairs turns created by the legacy query path, which did
 * durably associate media to session + message but did not stamp the refs on
 * the exchange. Both sources contain public refs only and remain capped by the
 * shared merge validator. */
function turnAttachments(
  sessionId: string,
  globalMsgNum: number | undefined,
  messageEra: string | undefined,
  activeEra: MessageEraState,
  ...sources: unknown[]
): MediaAttachmentRef[] {
  let associated: MediaAttachmentRef[] = []
  if (globalMsgNum != null) {
    try {
      associated = getMediaStore().getAssociatedRefs({
        sessionId,
        globalMsgNum,
        messageEra,
        activeMessageEra: activeEra.era,
        activeEraStartedAt: activeEra.startedAt,
      })
    } catch (error) {
      // Conversation history remains useful when optional media recovery is
      // unavailable. Warn once per process instead of turning a text endpoint
      // into a 500 or flooding logs once per turn.
      if (!mediaAssociationLookupWarned) {
        mediaAssociationLookupWarned = true
        console.warn(`[sessions] media association lookup unavailable; serving text-only history: ${String(error)}`)
      }
    }
  }
  return mergeMediaAttachmentRefs(...sources, associated)
}

sessionsRouter.get('/sessions/recent', (_req, res) => {
  const sessions = getRecentSessions(24 * 60 * 60_000)
  res.json({ sessions })
})

// HEAD /api/sessions/:id — lightweight existence check for restore validation
sessionsRouter.head('/sessions/:id', (req, res) => {
  res.status(sessionExists(req.params.id) ? 200 : 404).end()
})

// GET /api/sessions/:id/history — full exchange list for session resume
sessionsRouter.get('/sessions/:id/history', (req, res) => {
  const exchanges = getHistory(req.params.id)
  if (exchanges.length === 0) {
    res.status(404).json({ error: 'Session not found or empty' })
    return
  }
  res.json({ exchanges })
})

// POST /api/sessions/:id/context-break — insert a context break (prompt history gate)
sessionsRouter.post('/sessions/:id/context-break', (req, res) => {
  const ok = addContextBreak(req.params.id)
  if (!ok) {
    res.status(404).json({ error: 'Session not found' })
    return
  }
  res.json({ ok: true })
})

// GET /api/sessions/:id/messages — client-compatible format (paired Q&A).
// Deliberately carries no origin/originId (6.43.4): this is the legacy paired
// shape. The labelled views are today/all-messages and the day archive.
sessionsRouter.get('/sessions/:id/messages', (req, res) => {
  const exchanges = getHistory(req.params.id)
  if (exchanges.length === 0) {
    res.status(404).json({ error: 'Session not found or empty' })
    return
  }

  // Pair user+assistant exchanges into client message format. Request refs on
  // the user turn and output refs on the assistant turn become one safe list.
  const messages: Array<{
    query: string
    text: string
    timestamp: number
    no?: number
    sessionId: string
    modelPreference?: string
    attachments?: MediaAttachmentRef[]
  }> = []
  const session = getSessionRaw(req.params.id)
  const activeEra = currentMessageEraState()
  for (let i = 0; i < exchanges.length; i++) {
    const ex = exchanges[i]
    if (ex.role === 'user') {
      const next = exchanges[i + 1]
      if (next && next.role === 'assistant') {
        const globalMsgNum = ex.globalMsgNum ?? next.globalMsgNum
        const messageEra = ex.messageEra ?? next.messageEra
        const attachments = turnAttachments(req.params.id, globalMsgNum, messageEra, activeEra, ex.attachments, next.attachments)
        const modelPreference = resolveExchangePairModel(ex, next, session?.modelPreference)
        messages.push({
          query: ex.content,
          text: next.content,
          timestamp: next.timestamp,
          sessionId: req.params.id,
          ...(globalMsgNum != null ? { no: globalMsgNum } : {}),
          ...(modelPreference ? { modelPreference } : {}),
          ...(attachments.length > 0 ? { attachments } : {}),
        })
        i++ // skip the assistant exchange
      }
    }
  }

  res.json({ messages })
})

// POST /api/sessions/:id/end — Explicitly end a session (archive + log + notify)
// Called by client on "new session", "clear session", or app backgrounding.
// Prevents data loss — session gets logged to .glasses_sessions.jsonl immediately
// instead of waiting for the 2hr TTL expiry.
// POST /api/sessions/lookup — batch resolve timestamps to session IDs
// Used to retroactively stamp messages that predate the sessionId feature
sessionsRouter.post('/sessions/lookup', async (req, res) => {
  const { timestamps } = req.body as { timestamps: number[] }
  if (!timestamps || !Array.isArray(timestamps)) {
    res.status(400).json({ error: 'timestamps[] required' })
    return
  }

  // Build time ranges from BOTH JSONL history AND live server sessions
  const sessionRanges: Array<{ sid: string; start: number; end: number }> = []

  // 1. Live server sessions (always current — no snapshot lag)
  const recentSessions = getRecentSessions(24 * 60 * 60_000)
  for (const rs of recentSessions) {
    const raw = getSessionRaw(rs.id)
    if (raw) {
      sessionRanges.push({ sid: raw.id, start: raw.createdAt, end: Date.now() }) // extends to NOW
    }
  }

  // 2. JSONL history (ended sessions + snapshots). S1 (2026-11-09): streamed and incremental
  // (session-log.ts readSessionLogRanges); the old readFileSync().toString() threw on the 1.94 GB
  // ledger and the catch read that as "no file". The range rule is the old one, unchanged: a
  // session's end is widened by later lines only when it is NOT in memory (lookupRangesFromHistory).
  try {
    const live = new Set(sessionRanges.map(s => s.sid))
    const history = await readSessionLogRanges()
    sessionRanges.push(...lookupRangesFromHistory(history, sid => Boolean(getSessionRaw(sid)), live))
  } catch (err) {
    console.warn('[sessions] lookup could not read the session ledger:', err instanceof Error ? err.message : err)
  }

  // Match each timestamp to a session (live sessions checked first, then JSONL)
  const results: Record<number, string | null> = {}
  for (const ts of timestamps) {
    let match: string | null = null
    for (const s of sessionRanges) {
      if (ts >= s.start && ts <= s.end) {
        match = s.sid
        break
      }
    }
    results[ts] = match
  }

  res.json({ results, sessionsScanned: sessionRanges.length })
})

sessionsRouter.post('/sessions/:id/end', async (req, res) => {
  try {
    const result = await endSession(req.params.id)
    if (!result) {
      res.status(404).json({ error: 'Session not found' })
      return
    }
    // When logged === false the archive write failed — we keep the session
    // in the Map for the next mirror to retry, but signal 503 so the client
    // knows NOT to wipe local messages (they're still the user's only copy).
    if (!result.logged && result.exchangeCount > 0) {
      res.status(503).json({
        ok: false,
        error: 'Archive write failed — session retained for retry',
        exchange_count: result.exchangeCount,
        duration_minutes: result.durationMin,
      })
      return
    }
    clearCodexEngineSession(req.params.id)
    res.json({
      ok: true,
      logged: result.logged,
      exchange_count: result.exchangeCount,
      duration_minutes: result.durationMin,
    })
  } catch (err) {
    console.error('[sessions] /end unexpected error:', err)
    res.status(500).json({ error: String(err) })
  }
})

// POST /api/sessions/:id/snapshot — write live session to .glasses_sessions.jsonl WITHOUT ending it
// Enables M3 Ultra TUI to read current glasses conversation while session is still active
sessionsRouter.post('/sessions/:id/snapshot', (req, res) => {
  const session = getSessionRaw(req.params.id)
  if (!session) {
    res.status(404).json({ error: 'Session not found' })
    return
  }

  const entry = buildSessionLogEntry({
    id: session.id,
    exchanges: session.exchanges,
    createdAt: session.createdAt,
    lastActivity: session.lastActivity,
    modelPreference: session.modelPreference,
    endReason: 'explicit_end', // marker — will be overwritten when session actually ends
    slug: `[LIVE] ${(session.exchanges.find(e => e.role === 'user')?.content ?? '').slice(0, 50)}`,
  })

  // Logged means the ledger holds this content: written now, or already there.
  const result = writeSessionLogIfChanged(entry, 'snapshot')
  const logged = result === 'written' || result === 'unchanged'
  res.json({
    ok: true,
    logged,
    session_id: session.id,
    message_count: entry.total_message_count,
    messages_logged: entry.messages.length,
  })
})

// GET /api/sessions/today/live-chats — live session chat summaries for today (not yet archived).
// Date compare is LOCAL time so users chatting in CDT/PST late evening still see their
// session under "today" instead of "tomorrow UTC".
// Each summary includes `sessionId` so the client can drill down via
// `/api/sessions/:id/messages` — index=-1 is a sentinel and is NOT a valid archive chat index.
sessionsRouter.get('/sessions/today/live-chats', (_req, res) => {
  const todayDate = localDay()
  const liveSessions = getActiveSessions()
  const chats: Array<{ index: number; summary: string; exchangeCount: number; startedAt: number; isLive: boolean; sessionId: string }> = []

  for (const session of liveSessions) {
    const sessionDay = localDay(session.lastActivity)
    if (sessionDay !== todayDate) continue
    if (session.exchanges.length === 0) continue

    const firstQuery = session.exchanges.find(e => e.role === 'user')?.content ?? ''
    const summary = firstQuery.length > 57 ? firstQuery.slice(0, 54) + '...' : firstQuery || 'Live session'

    chats.push({
      index: -1,
      summary: `[LIVE] ${summary}`,
      exchangeCount: session.exchanges.length,
      startedAt: session.createdAt,
      isLive: true,
      sessionId: session.id,
    })
  }

  res.json({ chats })
})

// GET /api/sessions/today/all-messages — the newest messages, live + archived, one window.
// 6.45.3 — the path keeps its name for the two clients that call it (COS Control's
// Recent view, the phone's history recovery) but the view is a ROLLING WINDOW of the
// newest `limit` (default 30, `?limit=` up to 100) across every live session and as many
// archived days as it takes, not a calendar day. Dedup key is `sessionId|timestamp`
// (was bare timestamp, which collided on NTP skew or same-ms adds); `sessionId` is
// always known for live exchanges; archive messages fall back to the archived chat's
// sessionId via getArchiveDayMessages. `date` stays in the response for compatibility.
sessionsRouter.get('/sessions/today/all-messages', async (req, res) => {
  // 6.45.3 — first read after midnight files yesterday before answering.
  await ensureArchiveMirrorForDay().catch(() => {})
  const todayDate = localDay()
  const limit = recentMessagesLimit(req.query.limit)
  const activeEra = currentMessageEraState()
  const era = activeEra.era

  // 7.0.110 (pick 9A): each turn's job, kept beside the message (never in it), to name the session it ran in.
  const jobOf = new WeakMap<object, { clientJobId: string; generation: number }>()
  const archivedDay = (date: string) => {
    const dayJobs = new WeakMap<object, { clientJobId: string; generation: number }>()
    const rows = getArchiveDayMessages(date, (m, job) => dayJobs.set(m, job))
      .filter(m => exchangeBelongsToEra(m, era))
    return rows
      .map(m => {
        const globalMsgNum = m.globalMsgNum ?? m.no
        const attachments = turnAttachments(m.sessionId, globalMsgNum, m.messageEra, activeEra, m.attachments)
        // Never pass an unvalidated archive attachment array through the object
        // spread when the merge rejects it.
        const { attachments: _rawAttachments, ...message } = m
        return {
          ...message,
          source: 'archive' as const,
          ...(attachments.length > 0 ? { attachments } : {}),
        }
      })
      .map((out, i) => {
        const job = dayJobs.get(rows[i])
        if (job) jobOf.set(out, job)
        return out
      })
  }

  const liveMessages: Array<{
    query: string
    text: string
    timestamp: number
    queryTimestamp?: number
    chatIndex: number
    sessionId: string
    source: 'live'
    no?: number
    globalMsgNum?: number
    messageEra?: string
    modelPreference?: string
    origin?: 'routine' | 'task'
    originId?: string
    attachments?: MediaAttachmentRef[]
  }> = []
  const liveSessions = getActiveSessions()
  for (const session of liveSessions) {
    // Every live session, whatever day it last spoke: the window decides, not the calendar.
    for (let i = 0; i < session.exchanges.length; i++) {
      const ex = session.exchanges[i]
      if (ex.role === 'user') {
        if (!exchangeBelongsToEra(ex, era)) continue
        const next = session.exchanges[i + 1]
        if (next && next.role === 'assistant') {
          const globalMsgNum = ex.globalMsgNum ?? next.globalMsgNum
          const messageEra = ex.messageEra ?? next.messageEra
          const attachments = turnAttachments(session.id, globalMsgNum, messageEra, activeEra, ex.attachments, next.attachments)
          const modelPreference = resolveExchangePairModel(ex, next, session.modelPreference)
          // Both halves of a pair are stamped together by the terminal
          // projection; pick BOTH fields from ONE half so a mid-run insert
          // (stamped later) can never pair one half's kind with the other's id.
          const stamped = ex.origin ? ex : next
          const live: (typeof liveMessages)[number] = {
            query: ex.content,
            text: next.content,
            timestamp: next.timestamp,
            // 7.0.33 A2: when the question was asked, beside when COS answered (timestamp), for a time under each.
            ...(Number.isFinite(ex.timestamp) ? { queryTimestamp: ex.timestamp } : {}),
            chatIndex: -1,
            sessionId: session.id,
            source: 'live',
            ...(globalMsgNum != null ? { no: globalMsgNum, globalMsgNum } : {}),
            ...(messageEra ? { messageEra } : {}),
            ...(modelPreference ? { modelPreference } : {}),
            ...(stamped.origin ? { origin: stamped.origin, ...(stamped.originId ? { originId: stamped.originId } : {}) } : {}),
            ...(attachments.length > 0 ? { attachments } : {}),
          }
          liveMessages.push(live)
          const jobHalf = typeof ex.clientJobId === 'string' ? ex : next
          if (typeof jobHalf.clientJobId === 'string' && Number.isInteger(jobHalf.generation)) {
            jobOf.set(live, { clientJobId: jobHalf.clientJobId, generation: jobHalf.generation as number })
          }
          i++
        }
      }
    }
  }

  // Newest `limit` across live sessions and archived days (newest day first, read
  // only while the window is short), dedup by (sessionId, timestamp), chronological.
  const merged = selectRecentMessages(
    liveMessages as Array<(typeof liveMessages)[number] | ReturnType<typeof archivedDay>[number]>,
    listArchiveDateStrings().map(date => () => archivedDay(date)),
    limit,
  )

  // 7.0.110 (pick 9A): `sessionName` on a turn whose session has a name (lib/message-session-names.ts). Additive: a
  // turn with no job, no name, or a lookup past the time budget goes out exactly as before.
  const names = await messageSessionNames(merged.map(m => ({ query: m.query, ...jobOf.get(m) })))
  const messages = merged.map((m, i) => (names[i] ? { ...m, sessionName: names[i] } : m))

  // 7.0.111 (Codex 7.0.110 #8): his messages and the names of the sessions they ran in are never kept by a cache.
  res.set('Cache-Control', 'private, no-store')
  res.json({ messages, date: todayDate, window: { kind: 'recent', limit } })
})
