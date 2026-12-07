/**
 * COORD view for COS Control Web (the Coordination tab's server half, 2026-12-06).
 *
 *   GET  /api/coord/view[?hours=48&entries=8]
 *        Token or web-cookie authed by the /api gate, like /api/usage/*. Read-only. Answers
 *        { v: 1, updatedAt, available, coordinations: [...], leases: [...] } (lib/coord-view.ts).
 *        No COORD file: 200 with available:false and reason coord_file_not_found. 7.0.130: a file COS cannot read
 *        is 200 with available:false and reason coord_unreadable (it was a 503), so no Mac gets a 5xx from this read.
 *
 *   POST /api/coord/note  { coordinationId?, text }
 *        v1 auth: the signed-in COS Control Web session, the same gate every Control Web write uses
 *        (requireApiToken's cookie path: a valid sign-in cookie, the x-cos-web CSRF header, and an
 *        allowed Origin matching Host). On top of that gate this route refuses the API token itself:
 *        an agent holding the token is not Miles's browser, and the line it writes says it is from
 *        Miles. No phone-key verdict is asked for or assumed (the signed envelope only addresses an
 *        agent session today). Accepted: one line, "Miles via COS web (signed-in): <text>", appended
 *        to the COORD file (lib/coord-note.ts); 201 with the new entry.
 *        TODO(coord-note approval kind): a phone-key approval kind for COORD notes, so a note can be
 *        phone-verified rather than only signed-in.
 *
 * Mounted after the global JSON parser and the mutation-lease catch-all in index.ts, so the POST
 * holds the request lease like every other write and is refused while the server drains.
 */

import { Router, type Request, type Response } from 'express'
import {
  buildCoordView, COORD_DEFAULT_LAST_ENTRIES, COORD_DEFAULT_WINDOW_HOURS, COORD_MAX_LAST_ENTRIES, COORD_MAX_WINDOW_HOURS,
  readCoordStateLeases, redactCoordText, resetCoordViewCache, resolveCoordFile, resolveCoordStateDir, COORD_VIEW_VERSION, type CoordView, type CoordViewEntry,
} from '../lib/coord-view.js'
import { appendCoordNote, chicagoStamp, CoordNoteError, coordNoteLine, coordNotePhoneKeyAuthor, COORD_NOTE_AUTHOR, validateCoordNoteText } from '../lib/coord-note.js'
import { webKeyCandidateOf, type WebKeyAuthority, type WebKeyVerdict } from '../lib/web-key-authority.js'
import type { WebKeySignHandoffs } from '../lib/web-key-handoff.js'
import { webSessionCookieFrom } from '../lib/web-session-auth.js'
import { COORD_NOTE_TARGET } from '../../shared/web-turn-envelope.js'
import { createHash } from 'node:crypto'
import { API_AUTH_BY_LOCAL, WEB_SESSION_RECHECK_LOCAL } from '../lib/api-auth.js'
import { dataPath } from '../lib/data-dir.js'

const COORDINATION_ID_RE = /^coord-[a-z0-9.-]{1,80}$/

export type CoordNoteAuth = { ok: true } | { ok: false; reason: string }

/**
 * The note's gate: the request came in on the signed-in Control Web cookie, not the API token. The /api gate sets
 * `API_AUTH_BY_LOCAL = 'token'` when the X-Cos-Token header matched, and sets `WEB_SESSION_RECHECK_LOCAL` ONLY when it
 * let the request in by the sign-in cookie (lib/api-auth.ts). The re-check runs once more here, so a browser signed out
 * by "Sign out every browser" between the gate and this line is refused.
 */
export function signedInWebSession(res: { locals?: Record<string, unknown> }): CoordNoteAuth {
  const locals = res.locals ?? {}
  if (locals[API_AUTH_BY_LOCAL] === 'token') return { ok: false, reason: 'token_caller_not_web_session' }
  const recheck = locals[WEB_SESSION_RECHECK_LOCAL]
  if (typeof recheck !== 'function') return { ok: false, reason: 'web_session_required' }
  try { return recheck() === true ? { ok: true } : { ok: false, reason: 'web_session_expired' } } catch { return { ok: false, reason: 'web_session_expired' } }
}

export interface CoordViewRouterDeps {
  /** Tests: where the COORD file is (default resolveCoordFile). */
  resolveFile?: () => Promise<string | null>
  /** Tests: coord.py's state folder (default resolveCoordStateDir). Null: leases come from the prose. */
  stateDir?: () => string | null
  lockPath?: () => string
  now?: () => number
  /** 7.0.128: the phone-key door for notes. Absent, or enabled() false: the handoff and signed routes answer 404. */
  webKey?: {
    enabled: () => boolean
    authority: Pick<WebKeyAuthority, 'accept'>
    handoffs: Pick<WebKeySignHandoffs, 'createCoordNote' | 'peekCoordNote' | 'consumeCoordNote'>
    expectedOrigin: () => string | null
    activeKeys: () => number
    isSignerRequest: (req: Request) => boolean
    /** The web-key audit log (web-key-registry audit). Every phone-key note is recorded there with its turn id. */
    audit?: (event: string, fields: Record<string, unknown>) => void
  }
}

function safeBool(fn: () => boolean): boolean { try { return fn() === true } catch { return false } }
function safeValue<T>(fn: () => T): T | null { try { return fn() ?? null } catch { return null } }

function intParam(raw: unknown, fallback: number, min: number, max: number): number {
  const n = typeof raw === 'string' && /^\d{1,4}$/.test(raw) ? Number(raw) : fallback
  return Math.min(max, Math.max(min, n))
}

export function createCoordViewRouter(deps: CoordViewRouterDeps = {}): Router {
  const router = Router()
  const now = deps.now ?? Date.now
  const resolveFile = deps.resolveFile ?? (() => resolveCoordFile())
  const stateDir = deps.stateDir ?? (() => resolveCoordStateDir())
  const lockPath = deps.lockPath ?? (() => dataPath('coord-note.lock'))

  const viewFor = async (file: string, hours: number, entries: number): Promise<CoordView> => buildCoordView(file, {
    now: now(), windowHours: hours, lastEntries: entries, stateLeases: await readCoordStateLeases(stateDir()),
  })

  const unavailable = (reason: 'coord_file_not_found' | 'coord_unreadable') =>
    ({ v: COORD_VIEW_VERSION, updatedAt: new Date(now()).toISOString(), available: false, reason, coordinations: [], leases: [] })

  router.get('/coord/view', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store')
    const hours = intParam(req.query.hours, COORD_DEFAULT_WINDOW_HOURS, 1, COORD_MAX_WINDOW_HOURS)
    const entries = intParam(req.query.entries, COORD_DEFAULT_LAST_ENTRIES, 1, COORD_MAX_LAST_ENTRIES)
    try {
      const file = await resolveFile()
      if (!file) return res.json(unavailable('coord_file_not_found'))
      return res.json(await viewFor(file, hours, entries))
    } catch (err) {
      // 7.0.130: most Macs (every public install) have no COORD file, and a file COS cannot read is a state, not a
      // server fault: answer 200 with available:false and a reason the page turns into plain words. The detail (which
      // can name a path) stays in the server log. A file that vanished since discovery is "not found", and the
      // cached discovery is dropped so a new file is found on the next read.
      const code = (err as NodeJS.ErrnoException | null)?.code
      console.warn(`[coord-view] view failed: ${err instanceof Error ? err.message : String(err)}`)
      if (code === 'ENOENT') { resetCoordViewCache(); return res.json(unavailable('coord_file_not_found')) }
      return res.json(unavailable('coord_unreadable'))
    }
  })

  // ── shared by every note path: which coordination it is about, and the one append ──
  type About = { ok: true; file: string; about: string | null } | { ok: false; status: number; error: string }
  async function resolveAbout(coordinationId: unknown): Promise<About> {
    if (coordinationId !== undefined && coordinationId !== null && (typeof coordinationId !== 'string' || !COORDINATION_ID_RE.test(coordinationId))) {
      return { ok: false, status: 400, error: 'coordination_id_invalid' }
    }
    let file: string | null
    try { file = await resolveFile() } catch { file = null }
    if (!file) return { ok: false, status: 404, error: 'coord_file_not_found' }
    let about: string | null = null
    if (typeof coordinationId === 'string' && coordinationId !== 'coord-general') {
      let view: CoordView
      try { view = await viewFor(file, COORD_DEFAULT_WINDOW_HOURS, 1) } catch { return { ok: false, status: 409, error: 'coord_unreadable' } }
      const found = view.coordinations.find(c => c.id === coordinationId)
      if (!found) return { ok: false, status: 409, error: 'coordination_unknown' }
      about = found.versions.length ? found.versions.map(v => v.token).join(' + ') : (found.lanes[0] ? `lane ${found.lanes[0].lane}` : null)
    }
    return { ok: true, file, about }
  }
  async function writeNote(res: Response, file: string, text: string, about: string | null, author: string, coordinationId: unknown, authLabel: string, extra: Record<string, unknown> = {}): Promise<Response> {
    const at = new Date(now())
    const line = coordNoteLine(chicagoStamp(at), text, about, author)
    try {
      const appended = await appendCoordNote(file, line, { lockPath: lockPath() })
      const entry: CoordViewEntry = {
        id: appended.offset === null ? `note-${at.getTime()}` : `e${appended.offset}`,
        at: new Date(Math.floor(at.getTime() / 60_000) * 60_000).toISOString(),
        timeInferred: false,
        kind: 'note',
        author,
        platform: 'human',
        markers: [],
        to: null,
        text: redactCoordText(about ? `re ${about}: ${text}` : text),
      }
      console.log(`[coord-view] note appended bytes=${appended.bytes} auth=${authLabel}`)
      return res.status(201).json({ ok: true, ...extra, coordinationId: typeof coordinationId === 'string' ? coordinationId : null, entry })
    } catch (err) {
      if (err instanceof CoordNoteError) {
        const status = err.code === 'coord_file_missing' ? 404 : err.code === 'coord_lock_busy' || err.code === 'coord_file_unwritable' ? 409 : 500
        return res.status(status).json({ error: err.code })
      }
      console.warn(`[coord-view] note append failed: ${err instanceof Error ? err.message : String(err)}`)
      return res.status(500).json({ error: 'coord_append_failed' })
    }
  }
  const bodyOf = (req: Request): Record<string, unknown> => (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>

  router.post('/coord/note', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store')
    const auth = signedInWebSession(res)
    if (!auth.ok) return res.status(403).json({ error: 'web_session_required', reason: auth.reason })
    const body = bodyOf(req)
    const valid = validateCoordNoteText(body.text)
    if (!valid.ok) return res.status(400).json({ error: valid.reason })
    const about = await resolveAbout(body.coordinationId)
    if (!about.ok) return res.status(about.status).json({ error: about.error })
    return writeNote(res, about.file, valid.text, about.about, COORD_NOTE_AUTHOR, body.coordinationId, 'web-session')
  })

  // ── 7.0.128: confirm a note with the enrolled phone key (the existing web-key flow) ──────────────────────────────
  // A "(phone key, turn <id>)" line is a RECORD that Miles confirmed these words on his phone. It is not an approval:
  // a phone-verified turn counts only in the session that receives it (CLAUDE.md G2 Authority), and a session reading
  // COORD reads relayed text. Nothing here, and nothing that reads COORD, may treat such a line as authority.
  // Every refusal below writes nothing.

  // Start (3143, the signed-in browser): the same cookie gate as /coord/note, the token refused, the same text checks.
  router.post('/coord/note/handoff', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store')
    const wk = deps.webKey
    if (!wk || !wk.enabled()) return res.status(404).json({ error: 'phone_approval_unavailable' })
    const auth = signedInWebSession(res)
    if (!auth.ok) return res.status(403).json({ error: 'web_session_required', reason: auth.reason })
    if (safeBool(() => wk.isSignerRequest(req))) return res.status(403).json({ error: 'not_on_signer' })
    const body = bodyOf(req)
    const valid = validateCoordNoteText(body.text)
    if (!valid.ok) return res.status(400).json({ error: valid.reason })
    const about = await resolveAbout(body.coordinationId)
    if (!about.ok) return res.status(about.status).json({ error: about.error })
    const origin = safeValue(() => wk.expectedOrigin())
    if (!origin) return res.status(503).json({ error: 'origin_unavailable' })
    if ((safeValue(() => wk.activeKeys()) ?? 0) < 1) return res.status(409).json({ error: 'no_phone_key' })
    const cookie = webSessionCookieFrom(req.headers.cookie)
    if (!cookie) return res.status(403).json({ error: 'web_session_required', reason: 'cookie_missing' })
    const owner = createHash('sha256').update(cookie).digest('hex').slice(0, 32)
    const coordinationId = typeof body.coordinationId === 'string' ? body.coordinationId : null
    // Review finding 2: the phone signs the exact text that follows the author in COORD, "re <versions>: " included,
    // so the line written is the line approved. The composed words pass the same checks again.
    const words = validateCoordNoteText((about.about ? `re ${about.about}: ` : '') + valid.text)
    if (!words.ok) return res.status(400).json({ error: words.reason })
    const created = wk.handoffs.createCoordNote(words.text, coordinationId, owner)
    if (!created.ok) return res.status(created.reason === 'handoff_cap_reached' ? 409 : 400).json({ error: created.reason })
    return res.status(201).json({ ok: true, handoffId: created.handoffId, returnTag: created.returnTag, exp: created.exp, signerUrl: `${origin}/#h=${created.handoffId}`, words: words.text })
  })

  // Consume (3144, the signer page): the handoff must still be open, the words and coordination must be the handoff's,
  // and the authority must vouch for this exact envelope NOW (key revocation and the epoch are read at this moment).
  router.post('/coord/note/signed', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store')
    const wk = deps.webKey
    if (!wk || !wk.enabled()) return res.status(404).json({ error: 'phone_approval_unavailable' })
    if (!safeBool(() => wk.isSignerRequest(req))) return res.status(403).json({ error: 'signer_origin_required' })
    const origin = safeValue(() => wk.expectedOrigin())
    if (!origin || req.headers.origin !== origin) return res.status(403).json({ error: 'signer_origin_required' })
    const auth = signedInWebSession(res)
    if (!auth.ok) return res.status(403).json({ error: 'web_session_required', reason: auth.reason })
    const body = bodyOf(req)
    const turnId = body.turnId
    if (typeof turnId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(turnId)) return res.status(400).json({ error: 'invalid_request' })
    const valid = validateCoordNoteText(body.text)
    if (!valid.ok) return res.status(400).json({ error: valid.reason })
    // The words signed must be exactly the words checked: the validator trims, so untrimmed text is refused outright.
    if (valid.text !== body.text) return res.status(400).json({ error: 'text_not_exact' })
    const coordinationId = body.coordinationId === undefined ? null : body.coordinationId
    // Review finding 8: everything that can fail for reasons of its own (the file) is settled before the handoff is used.
    // From here to consume there is no await, so no other request can run between the check and the use.
    let file: string | null
    try { file = await resolveFile() } catch { file = null }
    if (!file) return res.status(404).json({ error: 'coord_file_not_found' })
    const open = wk.handoffs.peekCoordNote(turnId)
    if (!open.ok) return res.status(open.reason === 'handoff_unknown' ? 404 : open.reason === 'handoff_expired' ? 410 : 409).json({ error: open.reason })
    if (open.words !== valid.text) return res.status(409).json({ error: 'words_changed' })
    if (open.coordinationId !== coordinationId) return res.status(409).json({ error: 'coordination_changed' })
    const candidate = webKeyCandidateOf(req.headers)
    if (!candidate) return res.status(401).json({ error: 'signature_missing' })
    let verdict: WebKeyVerdict
    try {
      verdict = wk.authority.accept(candidate, {
        purpose: 'coord-note', provider: COORD_NOTE_TARGET.provider, sessionId: COORD_NOTE_TARGET.sessionId,
        bindingId: null, turnId, words: valid.text, attachments: [], fork: false,
      })
    } catch { verdict = { ok: false, reason: 'web_key_check_failed' } }
    if (!verdict.ok) return res.status(403).json({ error: verdict.reason })
    if (verdict.proof.scope.kind !== 'coord-note' || verdict.proof.provider !== COORD_NOTE_TARGET.provider || verdict.proof.sessionId !== COORD_NOTE_TARGET.sessionId) {
      return res.status(403).json({ error: 'not_a_coord_note' })
    }
    // Review finding 1: the coordination the phone signed is the handoff's (the body's alone proves nothing).
    if (verdict.proof.scope.coordinationId !== open.coordinationId) return res.status(403).json({ error: 'coordination_not_signed' })
    if (!wk.handoffs.consumeCoordNote(turnId)) return res.status(409).json({ error: 'handoff_consumed' })
    const proof = verdict.proof
    // Review finding 3: the turn id in the line can be checked against this record in the web-key audit log.
    try { wk.audit?.('coord_note', { turnId, authId: proof.authId, kid: proof.kid, wordsSha256: proof.wordsSha256, coordinationId: open.coordinationId }) } catch { /* the record is best effort; the line is still a record only */ }
    console.log(`[coord-view] phone-key note turn=${turnId} kid=${proof.kid}`)
    // The signed words are written exactly: the "re <versions>: " prefix is already part of them.
    return writeNote(res, file, valid.text, null, coordNotePhoneKeyAuthor(turnId), coordinationId, 'phone-key', { outcome: 'completed', turnId })
  })

  return router
}
