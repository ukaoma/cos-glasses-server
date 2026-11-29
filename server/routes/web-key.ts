// /api/web-key/*: the enrolled phone key registry and enrollment ceremony (6.99.31, plan §4.3,
// §4.7). Behind COS_WEB_KEY_AUTHORITY (default off). Off, none of these is a route (each falls
// through to next(), exactly as on 6.99.29).
//
// WHO MAY CALL WHAT:
//   - The phone's steps (enroll start, prove, status, nonce) need the WEB path: the signed cookie,
//     no X-Cos-Token header, and a socket that is not this Mac (the same judgment as a web turn).
//     A token-bearing, loopback or own-address request is refused: an agent on this Mac cannot
//     start an enrollment for a key it made.
//   - COS Control's steps (pending, approve) need X-Cos-Token, and approve ALSO needs the anchor's
//     Secure Enclave signature over the frozen approval (Touch ID). The token alone approves nothing.
//   - Revoke, revoke-all and the key list take either the token or the web path. Revocation never
//     needs the anchor, so a lost phone can always be revoked (by a token holder too: denial of
//     service only, logged in web-key-audit.jsonl).
//   - Anchor registration (review B1) is COS Control's bootstrap: loopback socket only, no proxy
//     headers, X-Cos-Token, and the anchor's own signature over its `cos-web-anchor/1` statement. A
//     new anchor vouches nothing for 24 hours; the turn answer exposes its fingerprint and age so
//     the verifier compares it with Miles's committed pin.
//   - Approval packets name their creating session from the request context (`x-cos-provider`,
//     `x-cos-session-id`), never from body text (review B4).
//   - Phase 3: the phone's key steps (enroll start and prove, nonce) answer only on the 3144 signer
//     listener when `isSignerRequest` is wired (index.ts), so a page on 3143 cannot make a key.
//   - Phase 3 handoff: the composer creates one on the web path (the destination comes from the
//     binding, never the body); only the signer page claims it, once, on 3144, naming its origin.
//   - 7.0.9 anchor bootstrap (COS_WEB_KEY_ANCHOR_BOOTSTRAP on, COS_WEB_KEY_AUTHORITY off): ONLY
//     GET status (X-Cos-Token only, reply `enabled: false, mode: 'bootstrap'`) and POST anchor (as
//     above) answer. Every other route falls through exactly as with both switches off.

import type { WebKeyActivation } from '../lib/web-key-activation.js'
import { Router, type Request, type Response, type NextFunction } from 'express'
import { timingSafeTokenEqual } from '../lib/token-auth.js'
import { hasProxyForwardedHeaders, isLoopbackAddress, normalizeRemoteIp } from '../lib/network-policy.js'
import { WEB_KEY_ENABLED_APPROVE_ACTIONS, type WebKeyAuthority } from '../lib/web-key-authority.js'
import { WEB_ANCHOR_MATURITY_MS, type WebKeyEnrollments } from '../lib/web-key-registry.js'
import { isValidNativeThreadId } from '../lib/native-thread-id.js'
import { isBindableProvider } from '../lib/agent-session-binding-store.js'
import { COS_SESSION_ID_RE, CLIENT_TURN_ID_RE } from './agent-session-bindings.js'
import { WEB_KEY_HANDOFF_MAX_WORDS, parseHandoffRequest, type WebKeySignHandoffs } from '../lib/web-key-handoff.js'
import type { WebApprovalPacket, WebTurnScope } from '../../shared/web-turn-envelope.js'

export const ANCHOR_REGISTRATION_LOOPBACK_COPY = 'The COS Control anchor key can only be registered by COS Control on this Mac.'

export interface WebKeyRouterDeps {
  activation?: WebKeyActivation
  authority: WebKeyAuthority
  enrollments: WebKeyEnrollments
  /** The web path in full: cookie, no token, a socket that is not this Mac (G2TurnProvenance.originOf). */
  isWebRequest: (req: Request) => boolean
  /**
   * 7.0.108: a valid Control Web cookie and no X-Cos-Token header, from ANY socket (G2TurnProvenance.originOf's
   * `origin.webSession`). Used ONLY to choose how a refusal reads: a signed-in browser the route refuses (one on this
   * Mac, such as Safari or the iOS Simulator; or a phone on a token-only route) gets 403 `approvals_unavailable_here`
   * (status: 200 `available: false`), never 401. It opens no gate: every check that admits a request still reads
   * `isWebRequest` or the token. Absent: as 7.0.107.
   */
  hasWebSession?: (req: Request) => boolean
  apiToken: () => string
  selfDnsName: () => string | null
  /**
   * 7.0.14: when selfDnsName() is null, GET status (after its auth check) awaits this before it
   * answers, so a boot-time miss does not hand COS Control `origin: null` (lib/tailnet-self-name.ts
   * refreshIfMissing: bounded, single-flight, rate-limited). Never called while a name is known.
   */
  refreshSelfDnsName?: () => Promise<unknown>
  expectedOrigin: () => string | null
  /** Served-asset integrity (Phase 6) for Control's audit; absent: not reported. */
  integrityStatus?: () => Record<string, unknown>
  /**
   * B2: whether 3144 presents a publicly trusted certificate for this Mac's tailnet name, and why not
   * (lib/web-key-signer-tls.ts SignerTlsStatus, e.g. `tailnet_https_certs_off`). Authority mode only;
   * absent or null (no 3144 listener): not reported.
   */
  signerTls?: () => object | null
  /**
   * SR-15 (lib/web-key-signer-bind.ts): `signerBindFixVersion`, `signerBind` (where 3144 binds or would
   * bind, and whether it is listening) and `certDisclosure` (whether a certificate is stored and the exact
   * name it puts in public certificate logs). Spread into every status answer. Given, a token-only status
   * read also answers with both switches off (`mode: 'off'`, these facts only), so COS Control can show the
   * disclosure before the first On. Absent: status is exactly as before, and off still falls through.
   */
  signerFacts?: () => Record<string, unknown> | null
  /**
   * Phase 3: whether this request reached the 3144 signer listener (index.ts: the socket's local
   * port). Given, the phone's key steps (enroll start and prove, nonce) and the handoff claim answer
   * only there, so a page on 3143 can neither make a key nor fetch a handoff. Absent (tests that
   * predate the signer): not checked, exactly as before.
   */
  isSignerRequest?: (req: Request) => boolean
  /** Phase 3: the 3143 to 3144 handoff store. Absent: the handoff routes answer 404 `handoff_unavailable`. */
  handoffs?: WebKeySignHandoffs
  /** Compare the live revision to the attach baseline without acknowledging either. */
  reviewBindingHead?: (bindingId: string) => { current: string; baseline: string } | null
  /** Phase 3: the binding's real destination, as the turn route will resolve it. Null: no such binding. */
  resolveBinding?: (bindingId: string) => { provider: string; sessionId: string; epoch: number; targetKey: string } | null
}

export const SIGNER_ORIGIN_REQUIRED = 'signer_origin_required'
/** 7.0.108: the refusal a signed-in browser on this Mac gets from a phone-approval route (never 401). */
export const APPROVALS_UNAVAILABLE_HERE = 'approvals_unavailable_here'
export const APPROVALS_UNAVAILABLE_HERE_COPY = 'Phone approvals are not available in a browser on this Mac. Use your phone.'

export function createWebKeyRouter(deps: WebKeyRouterDeps): Router {
  const router = Router()

  const on = (req: Request, res: Response, next: NextFunction): void => {
    if (!deps.authority.enabled()) { next('router'); return }
    res.set('Cache-Control', 'private, no-store')
    next()
  }
  const hasToken = (req: Request): boolean => {
    let expected = ''
    try { expected = deps.apiToken() } catch { expected = '' }
    return expected.length > 0 && timingSafeTokenEqual(req.headers['x-cos-token'], expected)
  }
  const web = (req: Request): boolean => {
    try { return deps.isWebRequest(req) === true } catch { return false }
  }
  const refuse = (res: Response, status: number, error: string, extra: Record<string, unknown> = {}): void => {
    res.status(status).json({ ok: false, error, ...extra })
  }
  const by = (req: Request): string => (hasToken(req) ? 'token' : 'web')
  /**
   * 7.0.108: asked only where a request was already refused (no token, and not the web path, or a token-only route):
   * is it a signed-in browser anyway, such as one on this Mac? Then it is told "approvals are not available on this
   * device", never 401, so Control Web does not read it as signed out. Admits nothing. A check that throws: 401.
   */
  const signedInHere = (req: Request): boolean => {
    if (!deps.hasWebSession) return false
    try { return deps.hasWebSession(req) === true } catch { return false }
  }
  const unavailableHere = (res: Response): void => refuse(res, 403, APPROVALS_UNAVAILABLE_HERE, { reasonCopy: APPROVALS_UNAVAILABLE_HERE_COPY })
  const statusUnavailableHere = (res: Response): void => void res.json({ ok: true, available: false, reason: APPROVALS_UNAVAILABLE_HERE, reasonCopy: APPROVALS_UNAVAILABLE_HERE_COPY })
  const body = (req: Request): Record<string, unknown> => (req.body && typeof req.body === 'object' ? req.body as Record<string, unknown> : {})
  /** On the 3144 listener, when the deployment can tell (Phase 3). Never throws. */
  const onSigner = (req: Request): boolean => {
    if (!deps.isSignerRequest) return true
    try { return deps.isSignerRequest(req) === true } catch { return false }
  }

  // 7.0.9: status and anchor registration answer in either mode; with both switches off they fall
  // through like every other route. They sit BEFORE `on`, which still gates everything else on the
  // authority alone.
  const anchorRoutes = (req: Request, res: Response, next: NextFunction): void => {
    if (deps.authority.mode() === 'off') { next('router'); return }
    res.set('Cache-Control', 'private, no-store')
    next()
  }

  // 7.0.14: a request that passed the status route's own auth check, while this Mac's tailnet name is
  // unknown, waits for one bounded lookup instead of answering a stale miss. Known name: no wait.
  const learnSelfName = async (): Promise<void> => {
    if (!deps.refreshSelfDnsName || deps.selfDnsName() !== null) return
    try { await deps.refreshSelfDnsName() } catch { /* answer with what is known */ }
  }

  const signerTlsField = (): { signerTls?: object } => {
    let state: object | null = null
    try { state = deps.signerTls?.() ?? null } catch { state = null }
    return state ? { signerTls: state } : {}
  }

  const signerFactsField = (): Record<string, unknown> => {
    let facts: Record<string, unknown> | null = null
    try { facts = deps.signerFacts?.() ?? null } catch { facts = null }
    return facts && typeof facts === 'object' ? facts : {}
  }

  // SR-15: like anchorRoutes, plus one more door with both switches off: a token-bearing read when the
  // deployment reports the signer facts. Anything else with both switches off falls through as before.
  const statusRoutes = (req: Request, res: Response, next: NextFunction): void => {
    if (deps.authority.mode() === 'off' && !((deps.signerFacts || deps.activation) && hasToken(req))) { next('router'); return }
    res.set('Cache-Control', 'private, no-store')
    next()
  }

  router.get('/web-key/status', statusRoutes, async (req, res) => {
    const registry = deps.authority.registry
    if (deps.authority.mode() === 'off') {
      // SR-15: both switches off. Only a token-bearing read gets here (statusRoutes). The signer facts and
      // no origin: old Controls stay hidden. Protocol1 adds token-only anchor/aud readiness for signed On.
      await learnSelfName()
      return void res.json({ ok: true, enabled: false, mode: 'off', ...(deps.activation ? { anchorRegistered: registry.anchor() !== null, anchorMature: registry.anchorMature(), aud: registry.aud(deps.selfDnsName()), epoch: registry.epoch(), ...deps.activation.status() } : {}), ...signerFactsField() })
    }
    if (deps.authority.mode() !== 'authority') {
      // Bootstrap only: COS Control's anchor state, nothing that suggests approvals. Token only:
      // no web page needs it while no phone can enroll. `enabled: false` keeps older Controls hidden.
      if (!hasToken(req)) return signedInHere(req) ? statusUnavailableHere(res) : refuse(res, 401, 'unauthorized')
      await learnSelfName()
      const selfDns = deps.selfDnsName()
      const anchor = registry.anchor()
      return void res.json({
        ok: true,
        enabled: false,
        mode: 'bootstrap',
        anchorRegistered: anchor !== null,
        anchorMature: registry.anchorMature(),
        anchorSetAt: anchor ? anchor.setAt : null,
        aud: registry.aud(selfDns),
        origin: deps.expectedOrigin(),
        epoch: registry.epoch(),
        ...deps.activation?.status(),
        ...signerFactsField(),
      })
    }
    if (!hasToken(req) && !web(req)) return signedInHere(req) ? statusUnavailableHere(res) : refuse(res, 401, 'unauthorized')
    await learnSelfName()
    const selfDns = deps.selfDnsName()
    res.json({
      ok: true,
      enabled: true,
      anchorRegistered: registry.anchor() !== null,
      anchorRefusal: registry.anchorRefusal(),
      anchorMature: registry.anchorMature(),
      registryReadable: !registry.unreadable,
      nonceStoreReadable: !deps.authority.nonces.unavailable,
      aud: registry.aud(selfDns),
      origin: deps.expectedOrigin(),
      epoch: registry.epoch(),
      activeKeys: registry.activeCount(selfDns),
      ...(deps.integrityStatus ? { integrity: deps.integrityStatus() } : {}),
      ...deps.activation?.status(),
      ...signerTlsField(),
      ...signerFactsField(),
    })
  })

  router.post('/web-key/anchor', anchorRoutes, (req, res) => {
    // Loopback socket, no forwarding headers (a local proxy makes every caller loopback), and the token.
    const addr = normalizeRemoteIp(req.socket?.remoteAddress ?? '')
    if (!addr || !isLoopbackAddress(addr) || hasProxyForwardedHeaders(req.headers)) return refuse(res, 403, 'loopback_required', { reasonCopy: ANCHOR_REGISTRATION_LOOPBACK_COPY })
    if (!hasToken(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'token_required')
    const b = body(req)
    const result = deps.authority.registry.registerAnchor({ anchorPub: b.anchorPub, statement: b.statement, signature: b.signature }, 'control')
    if (!result.ok) return refuse(res, result.reason === 'registry_write_failed' || result.reason === 'registry_unreadable' ? 503 : result.reason === 'anchor_signature_invalid' ? 403 : 400, result.reason)
    res.status(201).json({ ...result, maturesAt: result.setAt + WEB_ANCHOR_MATURITY_MS })
  })

  // Signed On and unsigned Off are bootstrap operations, never phone-cookie authority.
  const activationLocal = (req: Request, res: Response, next: NextFunction): void => {
    if (!deps.activation) { next('router'); return }
    res.set('Cache-Control', 'private, no-store')
    if (!isLoopbackAddress(normalizeRemoteIp(req.socket?.remoteAddress ?? '') ?? '') || hasProxyForwardedHeaders(req.headers)) return refuse(res, 403, 'loopback_required')
    if (!hasToken(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'token_required')
    next()
  }
  const exactBody = (req: Request, keys: string): boolean => !!req.body && !Array.isArray(req.body) && typeof req.body === 'object' && Object.keys(req.body).sort().join(',') === keys
  const activationReply = (res: Response, result: { ok: boolean; reason?: string }): void => {
    if (!result.ok) return refuse(res, result.reason?.startsWith('registry_') ? 503 : 400, result.reason ?? 'activation_refused')
    res.json({ ...result, ...deps.activation!.status(), enabled: deps.authority.enabled() })
  }
  router.post('/web-key/activation/challenge', activationLocal, async (req, res) => {
    if (!exactBody(req, 'device')) return refuse(res, 400, 'invalid_body')
    await learnSelfName()
    activationReply(res, deps.activation!.challenge(body(req).device))
  })
  router.post('/web-key/activation', activationLocal, (req, res) => {
    if (!exactBody(req, 'signature,statement')) return refuse(res, 400, 'invalid_body')
    activationReply(res, deps.activation!.accept(body(req).statement, body(req).signature))
  })
  router.delete('/web-key/activation', activationLocal, (req, res) => {
    if (!exactBody(req, '')) return refuse(res, 400, 'invalid_body')
    activationReply(res, deps.activation!.off())
  })

  // Everything below: the authority only (bootstrap mode falls through here, as with both off).
  router.use('/web-key', on)

  router.post('/web-key/enroll/start', (req, res) => {
    if (!web(req)) return refuse(res, 403, 'web_origin_required')
    if (!onSigner(req)) return refuse(res, 403, SIGNER_ORIGIN_REQUIRED)
    const b = body(req)
    const result = deps.enrollments.start({
      spki: b.spki,
      label: b.label,
      rotates: b.rotates,
      sasCommit: b.sasCommit,
      userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : '',
      remote: req.socket?.remoteAddress ?? 'unknown',
    }, { selfDnsName: deps.selfDnsName(), origin: deps.expectedOrigin() })
    if (!result.ok) return refuse(res, result.reason === 'device_not_allowed' ? 403 : result.reason === 'enrollment_pending' || result.reason === 'key_cap_reached' || result.reason === 'key_already_enrolled' ? 409 : 400, result.reason)
    res.status(201).json(result)
  })

  router.post('/web-key/enroll/prove', (req, res) => {
    if (!web(req)) return refuse(res, 403, 'web_origin_required')
    if (!onSigner(req)) return refuse(res, 403, SIGNER_ORIGIN_REQUIRED)
    const b = body(req)
    const result = deps.enrollments.prove({ enrollId: b.enrollId, signature: b.signature, phoneNonce: b.phoneNonce, passkey: b.passkey })
    if (!result.ok) return refuse(res, result.reason === 'enroll_unknown' ? 404 : 400, result.reason)
    res.json(result)
  })

  router.get('/web-key/enroll/status', (req, res) => {
    if (!web(req) && !hasToken(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'unauthorized')
    res.json({ ok: true, status: deps.enrollments.status(req.query.enrollId) })
  })

  router.get('/web-key/enroll/pending', (req, res) => {
    if (!hasToken(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'token_required')
    res.json({ ok: true, pending: deps.enrollments.pendingView() })
  })

  router.post('/web-key/enroll/approve', (req, res) => {
    if (!hasToken(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'token_required')
    const b = body(req)
    const result = deps.enrollments.approve(b.enrollId, b.anchorSig, deps.selfDnsName())
    if (!result.ok) return refuse(res, result.reason === 'enroll_unknown' ? 404 : result.reason === 'anchor_signature_invalid' ? 403 : 409, result.reason)
    res.json(result)
  })

  router.get('/web-key/keys', (req, res) => {
    if (!hasToken(req) && !web(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'unauthorized')
    res.json({ ok: true, epoch: deps.authority.registry.epoch(), keys: deps.authority.registry.list(deps.selfDnsName()) })
  })

  router.post('/web-key/revoke', (req, res) => {
    if (!hasToken(req) && !web(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'unauthorized')
    const b = body(req)
    if (typeof b.kid !== 'string') return refuse(res, 400, 'invalid_request')
    const reason = typeof b.reason === 'string' && b.reason.trim() ? b.reason.trim() : 'revoked'
    if (!deps.authority.registry.revoke(b.kid, reason, by(req))) return refuse(res, 404, 'key_unknown')
    res.json({ ok: true, kid: b.kid, revoked: true })
  })

  router.post('/web-key/revoke-all', (req, res) => {
    if (!hasToken(req) && !web(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'unauthorized')
    res.json({ ok: true, epoch: deps.authority.registry.revokeAll(by(req)) })
  })

  router.post('/web-key/nonce', (req, res) => {
    if (!web(req)) return refuse(res, 403, 'web_origin_required')
    if (!onSigner(req)) return refuse(res, 403, SIGNER_ORIGIN_REQUIRED)
    const issued = deps.authority.nonces.issue()
    if (!issued.ok) return refuse(res, 503, issued.reason)
    res.status(201).json({ ok: true, nonce: issued.nonce, exp: issued.exp, aud: deps.authority.registry.aud(deps.selfDnsName()), epoch: deps.authority.registry.epoch() })
  })

  router.post('/web-key/packets', (req, res) => {
    // A packet is only a request (a receiving session asks Miles to approve one exact action).
    if (!hasToken(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'token_required')
    // The creating session comes from the request context, never the body (review B4).
    const header = (name: string): string | null => { const v = req.headers[name]; return typeof v === 'string' && v.trim() ? v.trim() : null }
    const created = deps.authority.packets.create(body(req), { provider: header('x-cos-provider'), sessionId: header('x-cos-session-id') })
    if (!created.ok) return refuse(res, created.reason === 'packet_cap_reached' ? 409 : created.reason === 'creator_unknown' ? 401 : 400, created.reason)
    res.status(201).json({ ok: true, packet: created.packet, packetSha256: created.packetSha256 })
  })

  router.get('/web-key/packets', (req, res) => {
    if (!hasToken(req) && !web(req)) return signedInHere(req) ? unavailableHere(res) : refuse(res, 401, 'unauthorized')
    const provider = req.query.provider, sessionId = req.query.sessionId
    if ((provider !== undefined || sessionId !== undefined) && (typeof provider !== 'string' || !['claude', 'codex', 'cursor'].includes(provider) || typeof sessionId !== 'string' || !sessionId || sessionId.length > 128)) return refuse(res, 400, 'invalid_target')
    const packets = deps.authority.packets.list().filter(row => WEB_KEY_ENABLED_APPROVE_ACTIONS.has(row.packet.action)
      && (provider === undefined || (row.packet.provider === provider && row.packet.sessionId === sessionId)))
    res.json({ ok: true, packets })
  })

  // ── Phase 3: the handoff from the Control Web composer (3143) to the signer page (3144) ──
  // Create: the composer, on the web path. The destination is the binding's, never the body's.
  router.post('/web-key/handoff', (req, res) => {
    if (!web(req)) return refuse(res, 403, 'web_origin_required')
    if (!deps.handoffs || !deps.resolveBinding) return refuse(res, 404, 'handoff_unavailable')
    const signerOrigin = deps.expectedOrigin()
    if (!signerOrigin) return refuse(res, 503, 'origin_unavailable')
    if (deps.authority.registry.activeCount(deps.selfDnsName()) < 1) return refuse(res, 409, 'no_phone_key')
    // A busy session cannot mint an idle binding. The signer displays and signs
    // its native destination, which the queue checks again when accepting the turn.
    const draft = body(req)
    if (draft.delivery === 'queue') {
      const { provider, sessionId, prompt, clientTurnId, cosSessionId } = draft
      if (!isBindableProvider(provider) || !isValidNativeThreadId(sessionId) || typeof prompt !== 'string' || !prompt.trim()
        || prompt.length > WEB_KEY_HANDOFF_MAX_WORDS || typeof clientTurnId !== 'string' || !CLIENT_TURN_ID_RE.test(clientTurnId)
        || typeof cosSessionId !== 'string' || !COS_SESSION_ID_RE.test(cosSessionId)
        || draft.packetSha256 != null || draft.attachmentIds != null || draft.acknowledgedRevision != null || draft.boundTo != null || draft.bindingId != null) return refuse(res, 400, 'invalid_request')
      const created = deps.handoffs.create({ words: prompt, turn: { delivery: 'queue', bindingId: null, clientTurnId, cosSessionId } }, { provider, sessionId })
      if (!created.ok) return refuse(res, created.reason === 'handoff_cap_reached' ? 409 : 400, created.reason)
      return res.status(201).json({ ok: true, handoffId: created.handoffId, returnTag: created.returnTag, exp: created.exp, signerUrl: `${signerOrigin}/#h=${created.handoffId}` })
    }
    const parsed = parseHandoffRequest(req.body)
    if (!parsed.ok) return refuse(res, 400, parsed.reason)
    const { request } = parsed
    let target: ReturnType<NonNullable<WebKeyRouterDeps['resolveBinding']>> = null
    try { target = deps.resolveBinding(request.turn.bindingId) } catch { target = null }
    if (!target) return refuse(res, 404, 'unknown_binding')
    if (target.epoch !== request.turn.epoch || target.targetKey !== request.turn.targetKey) return refuse(res, 409, 'binding_changed')
    // Read-only early warning. The turn route still validates the head at delivery.
    if (draft.checkRevision === true && !request.packetSha256 && deps.reviewBindingHead) {
      const head = deps.reviewBindingHead(request.turn.bindingId)
      if (!head) return refuse(res, 503, 'native_head_unavailable')
      if (head.current !== head.baseline && head.current !== request.turn.acknowledgedRevision) {
        return refuse(res, 409, 'native_thread_changed', { revision: head.current })
      }
    }
    let scope: WebTurnScope = { kind: 'message' }
    let approvalPacket: WebApprovalPacket | null = null
    if (request.packetSha256) {
      const packet = deps.authority.packets.get(request.packetSha256)
      if (!packet) return refuse(res, 404, 'packet_unknown')
      if (!WEB_KEY_ENABLED_APPROVE_ACTIONS.has(packet.action)) return refuse(res, 400, 'approve_action_not_enabled')
      // A packet is signable only for the session that asked for it (review B4).
      if (packet.provider !== target.provider || packet.sessionId !== target.sessionId) return refuse(res, 409, 'packet_session_mismatch')
      scope = { kind: 'approve', action: packet.action, artifact: packet.artifact, version: packet.version, digest: packet.digest, channel: packet.channel, packetSha256: request.packetSha256 }
      approvalPacket = packet
    }
    const created = deps.handoffs.create(request, { provider: target.provider, sessionId: target.sessionId }, scope, approvalPacket)
    if (!created.ok) return refuse(res, created.reason === 'handoff_cap_reached' ? 409 : 400, created.reason)
    // The id rides in the fragment: never sent to a server, never in a Referer. The words are not in it.
    res.status(201).json({ ok: true, handoffId: created.handoffId, returnTag: created.returnTag, exp: created.exp, signerUrl: `${signerOrigin}/#h=${created.handoffId}` })
  })

  // Claim: the signer page, once, on its own listener and naming its own origin.
  router.post('/web-key/handoff/claim', (req, res) => {
    if (!web(req)) return refuse(res, 403, 'web_origin_required')
    if (!deps.handoffs) return refuse(res, 404, 'handoff_unavailable')
    const signerOrigin = deps.expectedOrigin()
    if (!deps.isSignerRequest || !onSigner(req) || !signerOrigin || req.headers.origin !== signerOrigin) return refuse(res, 403, SIGNER_ORIGIN_REQUIRED)
    const claimed = deps.handoffs.claim(body(req).handoffId)
    if (!claimed.ok) return refuse(res, claimed.reason === 'handoff_unknown' ? 404 : claimed.reason === 'handoff_expired' ? 410 : 409, claimed.reason)
    res.json({ ok: true, handoff: claimed.handoff })
  })

  return router
}
