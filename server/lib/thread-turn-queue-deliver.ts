// Delivering a queued turn by re-entering this server's own attach + turn routes.
//
// WHY LOOPBACK AND NOT A DIRECT CALL. Delivery is not "post a prompt". It is the
// occupancy gate, the target fence, the per-target claim, the divergence watermark, the
// idempotency ledger and the child-pid accounting -- a long, ordered sequence in
// agent-session-bindings.ts where every branch exists because something once went
// wrong. Re-implementing it here would create a second place for the gate to drift, and
// the drift would be invisible until the day it mattered. Going back in through the
// front door means the gate runs exactly once, in its existing home, and this file
// cannot weaken it even by accident.
//
// The cost is one loopback request per delivered turn, at a volume of a handful a day.
//
// THE WATERMARK EXEMPTION LIVES HERE, and nowhere else. A queued turn drains after the
// thread has moved on -- that is what it waited for -- so its binding is minted FRESH
// at delivery against the thread as it stands. The turn is therefore always composed
// against a current baseline, which is what the user meant by queueing it: "append this
// to whatever the thread is when it frees". An interactive turn still gets the full
// divergence check, because there the user composed against a state they were looking
// at and a silent change is genuinely surprising. the user approved this explicitly.
//
// FAILS CLOSED, AND AMBIGUITY IS A FAILURE. Anything other than a clean admission
// resolves `ok: false`, which returns the turn to the queue rather than marking it
// sent. The caller bounds retries; the danger to avoid here is the opposite one --
// reporting success for a turn that may not have landed, which loses it silently.

import { request } from 'node:http'
import type { QueuedThreadTurn } from './thread-turn-queue.js'
import { targetKey } from './agent-session-binding-store.js'
import { TURN_CARRY_HEADER } from './g2-turn-provenance.js'

/** Per-request ceiling. Attach and turn both answer immediately; the turn route
 *  admits with 202 and does the long work in the background. */
const DELIVER_TIMEOUT_MS = 15_000

interface LoopbackReply { status: number; body: Record<string, unknown> }

function post(port: number, token: string, path: string, payload: unknown, extraHeaders: Record<string, string> = {}): Promise<LoopbackReply> {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(payload)
    const req = request({
      host: '127.0.0.1',
      port,
      path,
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': Buffer.byteLength(data),
        // The header the rest of COS authenticates with. NOT `Authorization: Bearer`.
        'X-Cos-Token': token,
        ...extraHeaders,
      },
      timeout: DELIVER_TIMEOUT_MS,
    }, res => {
      let raw = ''
      res.on('data', c => { raw += c })
      res.on('end', () => {
        let body: Record<string, unknown> = {}
        try { body = raw ? JSON.parse(raw) as Record<string, unknown> : {} } catch { /* non-JSON is a failure below */ }
        resolve({ status: res.statusCode ?? 0, body })
      })
    })
    req.on('timeout', () => { req.destroy(new Error('deliver_timeout')) })
    req.on('error', reject)
    req.write(data)
    req.end()
  })
}

/**
 * Attach, then send. Returns `ok` only on a provable admission.
 *
 * The attach is what re-baselines the watermark: it reads the thread's head digest as
 * it is NOW, so the turn that follows cannot be refused for divergence that happened
 * while the turn was waiting.
 */
export async function deliverQueuedTurnOverLoopback(
  turn: QueuedThreadTurn,
  port: number,
  token: string,
  /**
   * G2 authority Tier 1 (6.99.29), optional: a single-use token that carries this turn's parked
   * origin across the hop (`G2TurnProvenance.issueCarry`). Null or absent: the turn route judges
   * the hop by its own loopback socket, which is local.
   */
  carry?: (turn: QueuedThreadTurn) => string | null,
): Promise<{ ok: boolean; reason?: string; serverRetryable?: boolean; replayed?: boolean; deliveryState?: string }> {
  // 6.62.0 /qa (Q3): repeat the parking client's acknowledgement, and only that.
  const noteHeaders: Record<string, string> = turn.continueNoteAck === true ? { 'X-COS-Continue-Note': '1' } : {}
  try {
    const attach = await post(
      port, token,
      `/api/agent-sessions/${encodeURIComponent(turn.provider)}/${encodeURIComponent(turn.threadId)}/attach`,
      { cosSessionId: turn.cosSessionId },
      noteHeaders,
    )
    if (attach.status !== 200 && attach.status !== 201) {
      // THE KEY IS `reason`, NOT `error`. `refuseAttach` emits
      // `{ attached: false, reason, reasonCopy }` and has never emitted an `error`
      // key, so reading `body.error` always fell through to the status fallback and
      // every stored reason in the field was the literal string `attach_409`.
      //
      // That made the whole feature reason-blind: 409 is the DEFAULT status for every
      // refusal that is not `invalid_request` (400) or a capability gap (503), so
      // `attach_409` covered transient `native_target_busy` and permanent
      // `native_target_fenced` alike. Any retry policy keyed on the status would have
      // treated "an earlier turn may or may not have been delivered" as retryable.
      return { ok: false, reason: String(attach.body.reason ?? attach.body.error ?? `attach_${attach.status}`) }
    }
    const bindingId = typeof attach.body.bindingId === 'string' ? attach.body.bindingId : ''
    if (!bindingId) return { ok: false, reason: 'attach_no_binding' }
    // 6.48.1: the turns route has required `epoch` and `targetKey` since the binding
    // hardening, and refused this body as `invalid_request` (retryable, so the turn was
    // refunded and held forever: every drained follow-up since then never landed; found by
    // the 6.48.1 live proof, 2026-09-15). The epoch is the one the attach just minted and
    // the target key is the server's own function of (provider, native id), exactly what
    // the phone sends.
    const epoch = typeof attach.body.epoch === 'number' && Number.isInteger(attach.body.epoch) && attach.body.epoch >= 1 ? attach.body.epoch : null
    if (epoch === null) return { ok: false, reason: 'attach_no_epoch' }
    const boundTo = typeof attach.body.boundTo === 'string' ? attach.body.boundTo : undefined
    let carryToken: string | null = null
    try { carryToken = carry ? carry(turn) : null } catch { carryToken = null }
    const sent = await post(
      port, token,
      `/api/agent-sessions/bindings/${encodeURIComponent(bindingId)}/turns`,
      {
        clientTurnId: turn.clientTurnId,
        prompt: turn.prompt,
        epoch,
        targetKey: targetKey(turn.provider, turn.threadId),
        ...(turn.requirePasskey ? { requirePasskey: true } : {}),
        ...(boundTo ? { boundTo } : {}),
        // 11/07: the files parked with the words go with them; the turns route adds their paths.
        ...(Array.isArray(turn.attachmentIds) && turn.attachmentIds.length > 0 ? { attachmentIds: turn.attachmentIds } : {}),
      },
      carryToken ? { ...noteHeaders, [TURN_CARRY_HEADER]: carryToken } : noteHeaders,
    )
    if (sent.status === 202 || sent.status === 200) return { ok: true }
    // Same defect on the turn leg: `refuseTurn` emits `reason`/`reasonCopy`/`retryable`
    // and no `error`. `retryable` is the server's OWN judgement about this refusal --
    // carried through rather than re-derived, so the two layers cannot disagree.
    // QA 6.99.29: a refusal with its own code (`error`: queued_turn_tampered, turn_id_in_use,
    // footer_line_refused) under the generic `invalid_request` reason is stored by that code, so the
    // row says why in plain words instead of settling as a bare invalid_request with no copy.
    const specific = typeof sent.body.error === 'string' && sent.body.error.length > 0 ? sent.body.error : null
    return {
      ok: false,
      reason: String(sent.body.reason === 'invalid_request' && specific ? specific : sent.body.reason ?? specific ?? `turn_${sent.status}`),
      serverRetryable: typeof sent.body.retryable === 'boolean' ? sent.body.retryable : undefined,
      // 6.78.0: a REPLAY of a key whose delivery is unknown (a receipt, or an ambiguous
      // ledger record). The drain settles it at once instead of retrying the key until the
      // attempt ceiling: the route will give the same answer every time, by design.
      ...(sent.body.replayed === true ? { replayed: true } : {}),
      ...(typeof sent.body.deliveryState === 'string' ? { deliveryState: sent.body.deliveryState } : {}),
    }
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : 'deliver_failed' }
  }
}
