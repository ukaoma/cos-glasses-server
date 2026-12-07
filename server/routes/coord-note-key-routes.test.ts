/**
 * 7.0.128: the two phone-key note routes, for real (express, the /api gate, the cookie). The authority is a stub so each
 * refusal can be forced; lib/coord-note-key.test.ts covers the real authority. Every refusal must leave COORD unchanged.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import express from 'express'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requireApiToken } from '../lib/api-auth.js'
import { mintWebSessionCookieValue, setWebSessionEpochFile, WEB_SESSION_COOKIE_NAME } from '../lib/web-session-auth.js'
import { resetCoordViewCache } from '../lib/coord-view.js'
import { WebKeySignHandoffs } from '../lib/web-key-handoff.js'
import type { WebKeyContext, WebKeyVerdict } from '../lib/web-key-authority.js'
import { createCoordViewRouter } from './coord-view.js'

const TOKEN = 'coord-note-key-token'
const FIXTURE = join(__dirname, '..', 'lib', '__fixtures__', 'coord-view', 'coord-excerpt.md')
const NOW = Date.parse('2026-12-06T16:00:00Z')
/** The signer origin as the 3144 listener sees itself: here, the test server's own address (POST Origin must match Host). */
let SIGNER = ''
const NOTE = 'Hold the install until the Duo check passes'

let dir = '', file = '', base = '', port = 0, server: Server
let enabled = true, keys = 1, origin: string | null = null
let verdict: (ctx: WebKeyContext) => WebKeyVerdict = () => ({ ok: false, reason: 'not_set' })
const accepts: WebKeyContext[] = []
const audits: Array<{ event: string; fields: Record<string, unknown> }> = []
let handoffs: WebKeySignHandoffs

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'coord-note-key-routes-'))
  setWebSessionEpochFile(join(dir, 'web-session.json'))
  file = join(dir, 'COORD_test.md')
  const app = express()
  app.use('/api', requireApiToken(TOKEN, { allowedPorts: () => [port] }))
  app.use(express.json())
  app.use('/api', createCoordViewRouter({
    resolveFile: async () => file, stateDir: () => null, lockPath: () => join(dir, 'coord-note.lock'), now: () => NOW,
    webKey: {
      enabled: () => enabled,
      authority: { accept: (_c, ctx) => { accepts.push(ctx); return verdict(ctx) } },
      get handoffs() { return handoffs },
      expectedOrigin: () => origin,
      activeKeys: () => keys,
      isSignerRequest: req => req.headers['x-test-listener'] === 'signer',
      audit: (event, fields) => { audits.push({ event, fields }) },
    },
  }))
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}/api`
  SIGNER = `http://127.0.0.1:${port}`
})
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); setWebSessionEpochFile(null); rmSync(dir, { recursive: true, force: true }) })
beforeEach(() => { resetCoordViewCache(); copyFileSync(FIXTURE, file); enabled = true; keys = 1; origin = SIGNER; accepts.length = 0; audits.length = 0; handoffs = new WebKeySignHandoffs(() => NOW); verdict = () => ({ ok: false, reason: 'not_set' }); signedCoordination = null })

/** Minted per call: the session epoch file is set in beforeAll, after module load. */
const cookieNow = () => mintWebSessionCookieValue(TOKEN).value
const browser = (extra: Record<string, string> = {}): Record<string, string> => ({ cookie: `${WEB_SESSION_COOKIE_NAME}=${cookieNow()}`, 'x-cos-web': '1', origin: `http://127.0.0.1:${port}`, ...extra })
const signerHeaders = (extra: Record<string, string> = {}): Record<string, string> => ({
  cookie: `${WEB_SESSION_COOKIE_NAME}=${cookieNow()}`, 'x-cos-web': '1', origin: SIGNER, 'x-test-listener': 'signer', referer: SIGNER + '/',
  'x-cos-web-envelope': 'e30', 'x-cos-web-sig': 'c2ln', 'x-cos-web-passkey': 'cGs', ...extra,
})
const post = (path: string, body: unknown, headers: Record<string, string>) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
const coord = () => readFileSync(file, 'utf8')
async function startNote(text = NOTE, coordinationId: string | null = null) {
  const r = await post('/coord/note/handoff', { text, coordinationId }, browser())
  expect(r.status).toBe(201)
  const b = await r.json() as { handoffId: string }
  const claimed = handoffs.claim(b.handoffId)
  if (!claimed.ok) throw new Error('claim')
  return { handoffId: b.handoffId, turnId: (claimed.handoff.turn as { clientTurnId: string }).clientTurnId }
}
let signedCoordination: string | null = null
const okVerdict: (ctx: WebKeyContext) => WebKeyVerdict = ctx => ({ ok: true, proof: { scope: { kind: 'coord-note', coordinationId: signedCoordination }, provider: ctx.provider, sessionId: ctx.sessionId, authId: 'auth1', kid: 'kid1', wordsSha256: 'w'.repeat(64) } as never })

describe('POST /api/coord/note/handoff (3143)', () => {
  it('answers 404 when phone approval is off', async () => {
    enabled = false
    expect((await post('/coord/note/handoff', { text: NOTE }, browser())).status).toBe(404)
  })
  it('refuses the API token (403 web_session_required) and the signer listener', async () => {
    const t = await post('/coord/note/handoff', { text: NOTE }, { 'x-cos-token': TOKEN })
    expect(t.status).toBe(403)
    // The token is refused by name, not only later for lacking a cookie.
    expect(await t.json()).toEqual({ error: 'web_session_required', reason: 'token_caller_not_web_session' })
    expect((await post('/coord/note/handoff', { text: NOTE }, browser({ 'x-test-listener': 'signer' }))).status).toBe(403)
  })
  it('keeps the note checks: entry shapes, control characters, length', async () => {
    for (const text of ['- 2026-12-06 10:00 CST Claude lead START', '### x', 'a\nb', 'x'.repeat(2001), 'a‮b']) {
      expect((await post('/coord/note/handoff', { text }, browser())).status, JSON.stringify(text)).toBe(400)
    }
  })
  it('needs an enrolled key and the signer origin', async () => {
    keys = 0; expect((await post('/coord/note/handoff', { text: NOTE }, browser())).status).toBe(409)
    keys = 1; origin = null; expect((await post('/coord/note/handoff', { text: NOTE }, browser())).status).toBe(503)
  })
  it('answers the signer link (id in the fragment only), and caps a browser at five open notes', async () => {
    const r = await post('/coord/note/handoff', { text: NOTE }, browser())
    expect(r.status).toBe(201)
    const b = await r.json() as { signerUrl: string; handoffId: string }
    expect(b.signerUrl).toBe(`${SIGNER}/#h=${b.handoffId}`)
    for (let i = 0; i < 4; i++) expect((await post('/coord/note/handoff', { text: NOTE }, browser())).status).toBe(201)
    expect((await post('/coord/note/handoff', { text: NOTE }, browser())).status).toBe(409)
    expect(coord()).toBe(readFileSync(FIXTURE, 'utf8'))
  })
})

describe('POST /api/coord/note/signed (3144): every refusal writes nothing', () => {
  const unchanged = () => expect(coord()).toBe(readFileSync(FIXTURE, 'utf8'))
  it('only on the signer listener, naming its origin, with the browser sign-in (never the token)', async () => {
    const { turnId } = await startNote()
    verdict = okVerdict
    expect((await post('/coord/note/signed', { turnId, text: NOTE }, signerHeaders({ 'x-test-listener': '' }))).status).toBe(403)
    origin = 'https://mac.tail0000.ts.net:3144'   // the signer origin the route expects differs from the one named
    expect((await post('/coord/note/signed', { turnId, text: NOTE }, signerHeaders())).status).toBe(403)
    origin = SIGNER
    expect((await post('/coord/note/signed', { turnId, text: NOTE }, { 'x-cos-token': TOKEN, 'x-test-listener': 'signer', origin: SIGNER })).status).toBe(403)
    expect(accepts).toHaveLength(0); unchanged()
  })
  it('refuses a bad turn id, untrimmed or entry-shaped text, and no signature', async () => {
    const { turnId } = await startNote()
    verdict = okVerdict
    expect((await post('/coord/note/signed', { turnId: 'bad id', text: NOTE }, signerHeaders())).status).toBe(400)
    expect((await post('/coord/note/signed', { turnId, text: NOTE + ' ' }, signerHeaders())).status).toBe(400)
    expect((await post('/coord/note/signed', { turnId, text: '### 2026-12-06' }, signerHeaders())).status).toBe(400)
    const h = signerHeaders(); delete h['x-cos-web-envelope']
    expect((await post('/coord/note/signed', { turnId, text: NOTE }, h)).status).toBe(401)
    expect(accepts).toHaveLength(0); unchanged()
  })
  it('the handoff must be open, claimed, and carry these exact words and coordination', async () => {
    verdict = okVerdict
    expect((await post('/coord/note/signed', { turnId: 'cnNOSUCHturn0001', text: NOTE }, signerHeaders())).status).toBe(404)
    const r = await post('/coord/note/handoff', { text: NOTE }, browser())
    const unclaimedTurn = [...(handoffs as unknown as { open: Map<string, { view: { turn: { clientTurnId: string } } }> }).open.values()][0].view.turn.clientTurnId
    expect(r.status).toBe(201)
    expect((await post('/coord/note/signed', { turnId: unclaimedTurn, text: NOTE }, signerHeaders())).status).toBe(409)
    const { turnId } = await startNote()
    expect((await post('/coord/note/signed', { turnId, text: NOTE + ' now' }, signerHeaders())).status).toBe(409)
    expect((await post('/coord/note/signed', { turnId, text: NOTE, coordinationId: 'coord-v-9.9.9' }, signerHeaders())).status).toBe(409)
    expect(accepts).toHaveLength(0); unchanged()
  })
  it('an authority refusal (expired, revoked, replayed, anything) writes nothing and burns no handoff', async () => {
    const { turnId } = await startNote()
    verdict = () => ({ ok: false, reason: 'key_revoked' })
    const r = await post('/coord/note/signed', { turnId, text: NOTE }, signerHeaders())
    expect(r.status).toBe(403); expect((await r.json()).error).toBe('key_revoked')
    expect(accepts[0]).toMatchObject({ purpose: 'coord-note', provider: 'cos', sessionId: 'coord', bindingId: null, turnId, words: NOTE, attachments: [] })
    unchanged()
    expect(audits).toEqual([])
    expect(handoffs.peekCoordNote(turnId).ok).toBe(true)
  })
  it('a vouched envelope that is not a coord note writes nothing', async () => {
    const { turnId } = await startNote()
    verdict = ctx => ({ ok: true, proof: { scope: { kind: 'message' }, provider: ctx.provider, sessionId: ctx.sessionId } as never })
    const r = await post('/coord/note/signed', { turnId, text: NOTE }, signerHeaders())
    expect(r.status).toBe(403); expect((await r.json()).error).toBe('not_a_coord_note')
    unchanged()
  })
  it('writes one line, labelled phone key with the turn id, and a replay writes nothing', async () => {
    const { turnId } = await startNote()
    verdict = okVerdict
    const r = await post('/coord/note/signed', { turnId, text: NOTE }, signerHeaders())
    expect(r.status).toBe(201)
    expect(await r.json()).toMatchObject({ ok: true, outcome: 'completed', turnId, entry: { author: `Miles via COS web (phone key, turn ${turnId})` } })
    const added = coord().slice(readFileSync(FIXTURE, 'utf8').length)
    expect(added).toMatch(new RegExp(`^- 2026-12-06 10:00 CST Miles via COS web \\(phone key, turn ${turnId}\\): ${NOTE}\\n$`))
    const again = await post('/coord/note/signed', { turnId, text: NOTE }, signerHeaders())
    expect(again.status).toBe(409)
    expect(coord().slice(readFileSync(FIXTURE, 'utf8').length)).toBe(added)
  })
  it('about a coordination: the phone signs "re <versions>: " with the words, and that exact text is written once', async () => {
    const view = await (await fetch(`${base}/coord/view?hours=336`, { headers: { 'x-cos-token': TOKEN } })).json() as { coordinations: Array<{ id: string; versions: Array<{ token: string }> }> }
    const c = view.coordinations.find(x => x.versions.length)!
    const about = c.versions.map(v => v.token).join(' + ')
    const r = await post('/coord/note/handoff', { text: NOTE, coordinationId: c.id }, browser())
    expect(r.status).toBe(201)
    const b = await r.json() as { handoffId: string; words: string }
    expect(b.words).toBe(`re ${about}: ${NOTE}`)
    const claimed = handoffs.claim(b.handoffId); if (!claimed.ok) throw new Error('claim')
    const turnId = (claimed.handoff.turn as { clientTurnId: string }).clientTurnId
    // Signed for another coordination (or none): refused, nothing written.
    verdict = okVerdict; signedCoordination = null
    expect((await post('/coord/note/signed', { turnId, text: b.words, coordinationId: c.id }, signerHeaders())).status).toBe(403)
    expect(coord()).toBe(readFileSync(FIXTURE, 'utf8'))
    signedCoordination = c.id
    const ok = await post('/coord/note/signed', { turnId, text: b.words, coordinationId: c.id }, signerHeaders())
    expect(ok.status).toBe(201)
    const added = coord().slice(readFileSync(FIXTURE, 'utf8').length)
    expect(added).toBe(`- 2026-12-06 10:00 CST Miles via COS web (phone key, turn ${turnId}): re ${about}: ${NOTE}\n`)
    expect(audits).toEqual([{ event: 'coord_note', fields: { turnId, authId: 'auth1', kid: 'kid1', wordsSha256: 'w'.repeat(64), coordinationId: c.id } }])
  })
  it('two consumers racing for one note: the second finds it used and writes nothing', async () => {
    const { turnId } = await startNote()
    verdict = okVerdict
    // A concurrent consumer got there between this request's check and its use: consume answers false.
    const real = handoffs.consumeCoordNote.bind(handoffs)
    handoffs.consumeCoordNote = (id: string) => { real(id); return false }
    const r = await post('/coord/note/signed', { turnId, text: NOTE }, signerHeaders())
    expect(r.status).toBe(409); expect((await r.json()).error).toBe('handoff_consumed')
    expect(coord()).toBe(readFileSync(FIXTURE, 'utf8'))
  })
  it('the cookie-only note keeps its own label and its token refusal', async () => {
    const t = await post('/coord/note', { text: NOTE }, { 'x-cos-token': TOKEN })
    expect(t.status).toBe(403)
    const r = await post('/coord/note', { text: NOTE }, browser())
    expect(r.status).toBe(201)
    expect(coord()).toContain(`Miles via COS web (signed-in): ${NOTE}`)
    expect(coord()).not.toContain('phone key')
  })
})
