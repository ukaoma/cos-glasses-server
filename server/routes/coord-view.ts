/**
 * COORD view for COS Control Web (the Coordination tab's server half, 2026-12-06).
 *
 *   GET  /api/coord/view[?hours=48&entries=8]
 *        Token or web-cookie authed by the /api gate, like /api/usage/*. Read-only. Answers
 *        { v: 1, updatedAt, available, coordinations: [...], leases: [...] } (lib/coord-view.ts).
 *        No COORD file: 200 with available:false and reason coord_file_not_found.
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
  readCoordStateLeases, redactCoordText, resolveCoordFile, resolveCoordStateDir, COORD_VIEW_VERSION, type CoordView, type CoordViewEntry,
} from '../lib/coord-view.js'
import { appendCoordNote, chicagoStamp, CoordNoteError, coordNoteLine, COORD_NOTE_AUTHOR, validateCoordNoteText } from '../lib/coord-note.js'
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
}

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

  router.get('/coord/view', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store')
    const hours = intParam(req.query.hours, COORD_DEFAULT_WINDOW_HOURS, 1, COORD_MAX_WINDOW_HOURS)
    const entries = intParam(req.query.entries, COORD_DEFAULT_LAST_ENTRIES, 1, COORD_MAX_LAST_ENTRIES)
    try {
      const file = await resolveFile()
      if (!file) return res.json({ v: COORD_VIEW_VERSION, updatedAt: new Date(now()).toISOString(), available: false, reason: 'coord_file_not_found', coordinations: [], leases: [] })
      return res.json(await viewFor(file, hours, entries))
    } catch (err) {
      console.warn(`[coord-view] view failed: ${err instanceof Error ? err.message : String(err)}`)
      return res.status(503).json({ error: 'coord_unreadable' })
    }
  })

  router.post('/coord/note', async (req: Request, res: Response) => {
    res.set('Cache-Control', 'private, no-store')
    const auth = signedInWebSession(res)
    if (!auth.ok) return res.status(403).json({ error: 'web_session_required', reason: auth.reason })
    const body = (req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body : {}) as Record<string, unknown>
    const valid = validateCoordNoteText(body.text)
    if (!valid.ok) return res.status(400).json({ error: valid.reason })
    const coordinationId = body.coordinationId
    if (coordinationId !== undefined && coordinationId !== null && (typeof coordinationId !== 'string' || !COORDINATION_ID_RE.test(coordinationId))) {
      return res.status(400).json({ error: 'coordination_id_invalid' })
    }
    let file: string | null
    try { file = await resolveFile() } catch { file = null }
    if (!file) return res.status(404).json({ error: 'coord_file_not_found' })
    let about: string | null = null
    if (typeof coordinationId === 'string' && coordinationId !== 'coord-general') {
      let view: CoordView
      try { view = await viewFor(file, COORD_DEFAULT_WINDOW_HOURS, 1) } catch { return res.status(503).json({ error: 'coord_unreadable' }) }
      const found = view.coordinations.find(c => c.id === coordinationId)
      if (!found) return res.status(409).json({ error: 'coordination_unknown' })
      about = found.versions.length ? found.versions.map(v => v.token).join(' + ') : (found.lanes[0] ? `lane ${found.lanes[0].lane}` : null)
    }
    const at = new Date(now())
    const line = coordNoteLine(chicagoStamp(at), valid.text, about)
    try {
      const appended = await appendCoordNote(file, line, { lockPath: lockPath() })
      const entry: CoordViewEntry = {
        id: appended.offset === null ? `note-${at.getTime()}` : `e${appended.offset}`,
        at: new Date(Math.floor(at.getTime() / 60_000) * 60_000).toISOString(),
        timeInferred: false,
        kind: 'note',
        author: COORD_NOTE_AUTHOR,
        platform: 'human',
        markers: [],
        to: null,
        text: redactCoordText(about ? `re ${about}: ${valid.text}` : valid.text),
      }
      console.log(`[coord-view] note appended bytes=${appended.bytes} auth=web-session`)
      return res.status(201).json({ ok: true, coordinationId: typeof coordinationId === 'string' ? coordinationId : null, entry })
    } catch (err) {
      if (err instanceof CoordNoteError) {
        const status = err.code === 'coord_file_missing' ? 404 : err.code === 'coord_lock_busy' ? 409 : 500
        return res.status(status).json({ error: err.code })
      }
      console.warn(`[coord-view] note append failed: ${err instanceof Error ? err.message : String(err)}`)
      return res.status(500).json({ error: 'coord_append_failed' })
    }
  })

  return router
}
