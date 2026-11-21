// POST /hooks/cursor/stop-followup -- the COS session hook asks, at a Cursor composer's
// Stop, whether a turn is queued for it (6.51.0). See `lib/cursor-stop-followup.ts`.
//
// NOT under /api, on purpose. The hook holds the per-install HOOK token
// (`~/.cos-glasses/hook-token`, 0600), never the pairing token the /api gate checks, and
// widening that gate for one caller would be the larger change. This route checks the
// hook token itself, in constant time, BEFORE its body is read or parsed (6.52.0: it is
// mounted ahead of the global 10 MB parser, and its own 2 MB parser runs only after the
// token check). It answers only `{}` or `{"followup_message": ...}` so the hook can print
// it verbatim, and it never answers with anything a Claude Stop could act on: a body that
// is not a Cursor Stop is `{}`.

import express, { Router, type NextFunction, type Request, type Response } from 'express'
import { timingSafeTokenEqual } from '../lib/token-auth.js'
import { claimNextCursorTurn, cursorStopAcceptsFollowup, cursorStopIsFresh, parseCursorStopEnvelope } from '../lib/cursor-stop-followup.js'
import { MAX_QUEUED_PER_THREAD, type QueuedThreadTurn } from '../lib/thread-turn-queue.js'
import { hasFooterShapedLine, isWebKeyVerdict, type OriginVerdict, type G2TurnProvenance } from '../lib/g2-turn-provenance.js'

export interface CursorStopFollowupDeps {
  /** The per-install hook token, or null when none has been minted (then nothing is answered). */
  hookToken: () => string | null
  readQueue: (provider: string, threadId: string, now: number) => QueuedThreadTurn[]
  writeQueue: (provider: string, threadId: string, queue: QueuedThreadTurn[]) => void
  /** G2 authority Tier 1 (6.99.29), optional: ledger the hand-off and foot a glasses or phone turn. */
  provenance?: G2TurnProvenance
  now: () => number
}

export const CURSOR_STOP_FOLLOWUP_PATH = '/hooks/cursor/stop-followup'

export function createCursorStopFollowupRouter(deps: CursorStopFollowupDeps): Router {
  const router = Router()
  // The token first, then the body: the hook posts its spool envelope, capped at 1 MiB by
  // the script itself.
  const requireHookToken = (req: Request, res: Response, next: NextFunction): void => {
    res.set('Cache-Control', 'private, no-store')
    let expected: string | null = null
    try { expected = deps.hookToken() } catch { expected = null }
    if (!expected || !timingSafeTokenEqual(req.headers['x-cos-hook-token'], expected)) {
      res.status(401).json({})
      return
    }
    next()
  }
  router.post(CURSOR_STOP_FOLLOWUP_PATH, requireHookToken, express.json({ limit: '2mb' }), (req: Request, res: Response) => {
    const facts = parseCursorStopEnvelope(req.body)
    if (!facts || !cursorStopAcceptsFollowup(facts, MAX_QUEUED_PER_THREAD)) return res.json({})
    // The hook waits three seconds and then moves on. A claim made after it stopped
    // listening marks a turn delivered that Cursor never received (QA, 6.51.0: a Stop that
    // lands while the event loop is busy). A socket that already reads closed is one sign;
    // the reliable one is the hook's own start stamp (see cursorStopIsFresh). Everything
    // from here to the reply is synchronous.
    if (req.socket?.destroyed === true || res.writableEnded) {
      console.warn('[cursor-stop-followup] the hook hung up before the claim; nothing claimed')
      return undefined
    }
    let parkedVerdict: OriginVerdict | null = null
    let claimed: ReturnType<typeof claimNextCursorTurn> = null
    try {
      const now = deps.now()
      if (!cursorStopIsFresh(facts.hookStartedAtMs, now)) {
        console.warn(`[cursor-stop-followup] the Stop is ${facts.hookStartedAtMs === null ? 'unstamped' : `${now - facts.hookStartedAtMs} ms old`}; the hook may have stopped listening, so nothing is claimed and the turn waits for the next Stop`)
        return res.json({})
      }
      claimed = claimNextCursorTurn(deps.readQueue('cursor', facts.conversationId, now), now)
      if (!claimed) return res.json({})
      // G2 authority Tier 1 (Codex re-audit of 910eb90): the queue file is mutable, and this is the
      // last hand-off before the words reach the composer. Words carrying a footer-shaped line are
      // refused here exactly as at every other route that hands words to a session: the row is
      // settled refused (never handed over, never retried) and its parked origin forgotten.
      if (deps.provenance && hasFooterShapedLine(claimed.turn.prompt)) {
        const refusedTurn = claimed.turn
        const settled = claimed.queue.map(t => t.clientTurnId === refusedTurn.clientTurnId
          ? { ...t, status: 'refused' as const, reason: 'footer_line_refused', settledAt: now }
          : t)
        deps.writeQueue('cursor', facts.conversationId, settled)
        deps.provenance.forgetQueued('cursor', facts.conversationId, refusedTurn.clientTurnId)
        console.warn(`[cursor-stop-followup] refused a queued turn with a footer-shaped line clientTurnId=${refusedTurn.clientTurnId}`)
        return res.json({})
      }
      const turn = claimed.turn
      parkedVerdict = deps.provenance?.queuedVerdict('cursor', facts.conversationId, turn.clientTurnId, turn.prompt) ?? null
      if (turn.requirePasskey && !isWebKeyVerdict(parkedVerdict)) {
        deps.writeQueue('cursor', facts.conversationId, claimed.queue.map(row => row.clientTurnId === turn.clientTurnId
          ? { ...row, status: 'refused', reason: 'passkey_required', settledAt: now } : row))
        deps.provenance?.forgetQueued('cursor', facts.conversationId, turn.clientTurnId)
        return res.json({})
      }
      // Written BEFORE the text leaves: the row must never read `waiting` after the
      // composer has been handed it, or a later Stop would hand it over again.
      deps.writeQueue('cursor', facts.conversationId, claimed.queue)
    } catch (error) {
      console.error(`[cursor-stop-followup] claim failed: ${error instanceof Error ? error.message : error}`)
      return res.json({})
    }
    console.log(`[cursor-stop-followup] handed a queued turn to Cursor clientTurnId=${claimed.turn.clientTurnId} chars=${claimed.turn.prompt.length} loop=${facts.loopCount ?? 'null'} cursor=${facts.cursorVersion}`)
    let followup = claimed.turn.prompt
    if (deps.provenance) {
      // The hook's own socket is local; the origin is the one captured when the turn was
      // parked, and only while the queued text is still the text it vouched for.
      const turn = claimed.turn
      const verdict = parkedVerdict ?? deps.provenance.originOf(req)
      followup = deps.provenance.footed(turn.prompt, turn.clientTurnId, verdict, 'cursor')
      // The queue's own hand-off of its parked turn: it continues the record parked under this id.
      deps.provenance.record({ turnId: turn.clientTurnId, prompt: turn.prompt, verdict, provider: 'cursor', sessionId: facts.conversationId, via: 'cursor-stop-followup', continues: true })
      // Settled (handed over): the parked origin is forgotten (QA 6.99.29).
      deps.provenance.forgetQueued('cursor', facts.conversationId, turn.clientTurnId)
    }
    return res.json({ followup_message: followup })
  })
  return router
}
