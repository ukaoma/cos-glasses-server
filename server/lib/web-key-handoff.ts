// The handoff from Control Web (3143) to the phone key signer (3144) (6.99.31, review W2). Behind
// COS_WEB_KEY_AUTHORITY (default off; the routes in routes/web-key.ts fall through when it is off).
//
// HOW IT WORKS. The composer on 3143 posts the turn it wants approved (words, binding, its turn id).
// The server resolves the real destination from the binding and keeps it here under a random id for
// two minutes. The composer then NAVIGATES (top level, never a frame or a message) to
// `https://<host>:3144/#h=<id>`. The signer page claims the id once, from its own origin, and shows
// exactly what it will sign. The words never travel in a URL; the id is in the fragment, which is
// not sent to any server and not in a Referer.
//
// WHAT IT DOES NOT DO. A handoff is not authority: a cookie holder (so any token holder) can create
// one. Authority comes only from the phone's tap, its key and Face ID over the envelope the signer
// builds and shows from these exact bytes.

import { randomBytes } from 'node:crypto'
import { COORD_NOTE_ID_RE, COORD_NOTE_TARGET, parseWebApprovalPacket, parseWebTurnScope, type WebApprovalPacket, type WebTurnScope } from '../../shared/web-turn-envelope.js'
import { canonicalBytes, sha256Hex } from './web-key-envelope.js'

export const WEB_KEY_HANDOFF_TTL_MS = 120_000
export const WEB_KEY_HANDOFF_MAX_OPEN = 8
/** The longest words a phone approval carries (the turn route takes more; a phone screen should not). */
export const WEB_KEY_HANDOFF_MAX_WORDS = 8_000

const TURN_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/
const BINDING_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/
const OPAQUE = /^[A-Za-z0-9_.:-]{1,256}$/

/** The turn request the signer will post, minus the words (they travel beside it). */
export interface SignHandoffTurn {
  bindingId: string
  epoch: number
  targetKey: string
  clientTurnId: string
  acknowledgedRevision?: string
  boundTo?: string
}

export interface QueueHandoffTurn {
  delivery: 'queue'
  bindingId: null
  clientTurnId: string
  cosSessionId: string
}

/** 7.0.128: a COORD note to confirm with the phone key. Not a session turn: there is no binding and no delivery. */
export interface CoordHandoffTurn {
  delivery: 'coord'
  bindingId: null
  clientTurnId: string
}
/** Open coord-note handoffs one signed-in browser may hold at once (claimed or not, until consumed or expired). */
export const WEB_KEY_COORD_HANDOFF_MAX_PER_OWNER = 5
/** All browsers together: COORD notes have their own cap, so they never crowd out a session approval (review finding 7). */
export const WEB_KEY_COORD_HANDOFF_MAX_OPEN = 8
const isCoordHandoff = (h: { view: SignHandoffView }): boolean => h.view.scope.kind === 'coord-note'

export interface SignHandoffRequest {
  words: string
  turn: SignHandoffTurn
  packetSha256: string | null
}

/** What the signer is told, exactly once. */
export interface SignHandoffView {
  handoffId: string
  returnTag: string
  exp: number
  words: string
  provider: string
  sessionId: string
  bindingId: string | null
  turn: SignHandoffTurn | QueueHandoffTurn | CoordHandoffTurn
  scope: WebTurnScope
  /** Full canonical preimage of an approval packet, so the phone can verify and display it. */
  packet: WebApprovalPacket | null
  attachments: []
}

export type HandoffParse = { ok: true; request: SignHandoffRequest } | { ok: false; reason: 'invalid_request' | 'attachments_not_signable' | 'words_too_long' }

/** The composer's body: { bindingId, epoch, targetKey, clientTurnId, prompt, acknowledgedRevision?, boundTo?, packetSha256? }. */
export function parseHandoffRequest(body: unknown): HandoffParse {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return { ok: false, reason: 'invalid_request' }
  const b = body as Record<string, unknown>
  // Files cannot be signed until the shared files block exists (contract section 6): refuse, never drop.
  if (b.attachmentIds !== undefined && !(Array.isArray(b.attachmentIds) && b.attachmentIds.length === 0)) return { ok: false, reason: 'attachments_not_signable' }
  if (typeof b.prompt !== 'string' || b.prompt.trim().length === 0) return { ok: false, reason: 'invalid_request' }
  if (b.prompt.length > WEB_KEY_HANDOFF_MAX_WORDS) return { ok: false, reason: 'words_too_long' }
  if (typeof b.bindingId !== 'string' || !BINDING_ID.test(b.bindingId)) return { ok: false, reason: 'invalid_request' }
  if (!Number.isSafeInteger(b.epoch) || (b.epoch as number) < 1) return { ok: false, reason: 'invalid_request' }
  if (typeof b.targetKey !== 'string' || b.targetKey.length === 0 || b.targetKey.length > 512) return { ok: false, reason: 'invalid_request' }
  if (typeof b.clientTurnId !== 'string' || !TURN_ID.test(b.clientTurnId)) return { ok: false, reason: 'invalid_request' }
  for (const k of ['acknowledgedRevision', 'boundTo'] as const) {
    if (b[k] !== undefined && b[k] !== null && (typeof b[k] !== 'string' || !OPAQUE.test(b[k] as string))) return { ok: false, reason: 'invalid_request' }
  }
  if (b.packetSha256 !== undefined && b.packetSha256 !== null && (typeof b.packetSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(b.packetSha256))) return { ok: false, reason: 'invalid_request' }
  const turn: SignHandoffTurn = { bindingId: b.bindingId, epoch: b.epoch as number, targetKey: b.targetKey, clientTurnId: b.clientTurnId }
  if (typeof b.acknowledgedRevision === 'string') turn.acknowledgedRevision = b.acknowledgedRevision
  if (typeof b.boundTo === 'string') turn.boundTo = b.boundTo
  return { ok: true, request: { words: b.prompt, turn, packetSha256: typeof b.packetSha256 === 'string' ? b.packetSha256 : null } }
}

interface OpenHandoff { view: SignHandoffView; claimed: boolean; owner?: string; consumed?: boolean }

export type HandoffClaim = { ok: true; handoff: SignHandoffView } | { ok: false; reason: 'handoff_unknown' | 'handoff_expired' | 'handoff_claimed' }

export class WebKeySignHandoffs {
  private readonly open = new Map<string, OpenHandoff>()

  constructor(private readonly now: () => number = Date.now, private readonly random: (n: number) => Buffer = randomBytes) {}

  private prune(at: number): void {
    // Expired ones stay a little past their life so a late claim reads `handoff_expired`, not unknown.
    for (const [id, h] of this.open) if (at > h.view.exp + WEB_KEY_HANDOFF_TTL_MS) this.open.delete(id)
  }

  /** Keep one handoff for the resolved destination. The scope is checked here as the envelope parser checks it. */
  create(request: SignHandoffRequest | { words: string; turn: QueueHandoffTurn }, target: { provider: string; sessionId: string }, scope: WebTurnScope = { kind: 'message' }, packet: WebApprovalPacket | null = null): { ok: true; handoffId: string; returnTag: string; exp: number } | { ok: false; reason: 'handoff_cap_reached' | 'scope_not_allowed' | 'packet_mismatch' } {
    const at = this.now()
    this.prune(at)
    if (parseWebTurnScope(scope) === null) return { ok: false, reason: 'scope_not_allowed' }
    // 7.0.128: a session handoff never names the COORD target or a coord-note scope (createCoordNote is the only door).
    if (scope.kind === 'coord-note' || target.provider === COORD_NOTE_TARGET.provider || target.sessionId === COORD_NOTE_TARGET.sessionId) return { ok: false, reason: 'scope_not_allowed' }
    if (request.turn.bindingId === null && scope.kind !== 'message') return { ok: false, reason: 'scope_not_allowed' }
    if (scope.kind === 'approve') {
      const parsed = parseWebApprovalPacket(packet), encoded = parsed && canonicalBytes(parsed)
      if (!parsed || !encoded || sha256Hex(encoded) !== scope.packetSha256 || at > parsed.exp || at < parsed.createdAt
        || parsed.provider !== target.provider || parsed.sessionId !== target.sessionId
        || ['action', 'artifact', 'version', 'digest', 'channel'].some(k => parsed[k as keyof WebApprovalPacket] !== scope[k as keyof typeof scope])) return { ok: false, reason: 'packet_mismatch' }
      packet = { ...parsed }
    } else if (packet !== null) return { ok: false, reason: 'packet_mismatch' }
    let live = 0
    for (const h of this.open.values()) if (!isCoordHandoff(h) && !h.claimed && at <= h.view.exp) live += 1
    if (live >= WEB_KEY_HANDOFF_MAX_OPEN) return { ok: false, reason: 'handoff_cap_reached' }
    const handoffId = this.random(18).toString('base64url')
    // Correlates a navigation only. This tag cannot claim the handoff or read a turn.
    const returnTag = sha256Hex(Buffer.from(handoffId)).slice(0, 24)
    const exp = at + WEB_KEY_HANDOFF_TTL_MS
    this.open.set(handoffId, {
      claimed: false,
      view: {
        handoffId, returnTag, exp, words: request.words, provider: target.provider, sessionId: target.sessionId,
        bindingId: request.turn.bindingId, turn: { ...request.turn }, scope: { ...scope }, packet, attachments: [],
      },
    })
    return { ok: true, handoffId, returnTag, exp }
  }

  /**
   * 7.0.128: one COORD note for the phone to confirm. Words, coordination and a fresh turn id; the target is always the
   * COORD target and the scope always coord-note. At most WEB_KEY_COORD_HANDOFF_MAX_PER_OWNER open per signed-in browser
   * (`owner`, an opaque hash of its sign-in), under the store's own cap and TTL.
   */
  createCoordNote(words: string, coordinationId: string | null, owner: string): { ok: true; handoffId: string; returnTag: string; exp: number; turnId: string } | { ok: false; reason: 'handoff_cap_reached' | 'invalid_request' } {
    const at = this.now()
    this.prune(at)
    if (typeof words !== 'string' || !words.trim() || words.length > WEB_KEY_HANDOFF_MAX_WORDS) return { ok: false, reason: 'invalid_request' }
    if (coordinationId !== null && !COORD_NOTE_ID_RE.test(coordinationId)) return { ok: false, reason: 'invalid_request' }
    if (typeof owner !== 'string' || !/^[0-9a-f]{16,64}$/.test(owner)) return { ok: false, reason: 'invalid_request' }
    let live = 0, mine = 0
    for (const h of this.open.values()) {
      if (!isCoordHandoff(h)) continue
      if (!h.consumed && at <= h.view.exp + WEB_KEY_HANDOFF_TTL_MS) live += 1
      if (h.owner === owner && !h.consumed && at <= h.view.exp + WEB_KEY_HANDOFF_TTL_MS) mine += 1
    }
    if (live >= WEB_KEY_COORD_HANDOFF_MAX_OPEN || mine >= WEB_KEY_COORD_HANDOFF_MAX_PER_OWNER) return { ok: false, reason: 'handoff_cap_reached' }
    const handoffId = this.random(18).toString('base64url')
    const turnId = 'cn' + this.random(15).toString('base64url').replace(/[^A-Za-z0-9]/g, 'x')
    const returnTag = sha256Hex(Buffer.from(handoffId)).slice(0, 24)
    const exp = at + WEB_KEY_HANDOFF_TTL_MS
    this.open.set(handoffId, {
      claimed: false, owner, consumed: false,
      view: {
        handoffId, returnTag, exp, words, provider: COORD_NOTE_TARGET.provider, sessionId: COORD_NOTE_TARGET.sessionId,
        bindingId: null, turn: { delivery: 'coord', bindingId: null, clientTurnId: turnId }, scope: { kind: 'coord-note', coordinationId }, packet: null, attachments: [],
      },
    })
    return { ok: true, handoffId, returnTag, exp, turnId }
  }

  /** 7.0.128: the coord-note handoff for a turn id, if it is still claimed, unconsumed and inside the store's window. */
  peekCoordNote(turnId: unknown): { ok: true; words: string; coordinationId: string | null } | { ok: false; reason: 'handoff_unknown' | 'handoff_not_claimed' | 'handoff_consumed' | 'handoff_expired' } {
    const at = this.now()
    this.prune(at)
    if (typeof turnId !== 'string') return { ok: false, reason: 'handoff_unknown' }
    for (const h of this.open.values()) {
      const t = h.view.turn
      if (!('delivery' in t) || t.delivery !== 'coord' || t.clientTurnId !== turnId || h.view.scope.kind !== 'coord-note') continue
      if (h.consumed) return { ok: false, reason: 'handoff_consumed' }
      if (!h.claimed) return { ok: false, reason: 'handoff_not_claimed' }
      if (at > h.view.exp + WEB_KEY_HANDOFF_TTL_MS) return { ok: false, reason: 'handoff_expired' }
      return { ok: true, words: h.view.words, coordinationId: h.view.scope.coordinationId }
    }
    return { ok: false, reason: 'handoff_unknown' }
  }

  /** 7.0.128: mark that coord-note handoff used. True once; any later call (a replay) is false. */
  consumeCoordNote(turnId: string): boolean {
    for (const h of this.open.values()) {
      const t = h.view.turn
      if (!('delivery' in t) || t.delivery !== 'coord' || t.clientTurnId !== turnId) continue
      if (h.consumed || !h.claimed) return false
      h.consumed = true
      return true
    }
    return false
  }

  /** Once only, and only before it expires. */
  claim(id: unknown): HandoffClaim {
    const at = this.now()
    this.prune(at)
    const h = typeof id === 'string' ? this.open.get(id) : undefined
    if (!h) return { ok: false, reason: 'handoff_unknown' }
    if (at > h.view.exp) return { ok: false, reason: 'handoff_expired' }
    if (h.claimed) return { ok: false, reason: 'handoff_claimed' }
    h.claimed = true
    return { ok: true, handoff: { ...h.view, turn: { ...h.view.turn }, scope: { ...h.view.scope }, packet: h.view.packet ? { ...h.view.packet } : null } }
  }
}
