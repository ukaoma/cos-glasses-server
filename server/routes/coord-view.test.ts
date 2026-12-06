// GET /api/coord/view and POST /api/coord/note (routes/coord-view.ts) behind the REAL /api gate
// (requireApiToken): the token for reads, and for the note the REAL browser sign-in cookie path
// (isWebSessionAuthorized: cookie, x-cos-web CSRF header, Origin matching Host).
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import express from 'express'
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requireApiToken, API_AUTH_BY_LOCAL, WEB_SESSION_RECHECK_LOCAL } from '../lib/api-auth.js'
import { mintWebSessionCookieValue, setWebSessionEpochFile, WEB_SESSION_COOKIE_NAME } from '../lib/web-session-auth.js'
import { resetCoordViewCache } from '../lib/coord-view.js'
import { COORD_NOTE_AUTHOR } from '../lib/coord-note.js'
import { createCoordViewRouter, signedInWebSession } from './coord-view.js'

const TOKEN = 'coord-view-test-token'
const FIXTURE = join(__dirname, '..', 'lib', '__fixtures__', 'coord-view', 'coord-excerpt.md')
const NOW = Date.parse('2026-12-06T16:00:00Z')

let dir = ''
let file = ''
let server: Server
let base = ''
let port = 0

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'coord-route-'))
  setWebSessionEpochFile(join(dir, 'web-session.json'))
  file = join(dir, 'COORD_test.md')
  const app = express()
  app.use('/api', requireApiToken(TOKEN, { allowedPorts: () => [port] }))
  app.use(express.json())
  app.use('/api', createCoordViewRouter({
    resolveFile: async () => file,
    stateDir: () => null,
    lockPath: () => join(dir, 'coord-note.lock'),
    now: () => NOW,
  }))
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}/api`
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  setWebSessionEpochFile(null)
  rmSync(dir, { recursive: true, force: true })
})

beforeEach(() => {
  resetCoordViewCache()
  copyFileSync(FIXTURE, file)
})

const get = (path: string, token: string | null = TOKEN) => fetch(`${base}${path}`, { headers: token ? { 'x-cos-token': token } : {} })
/** A signed-in Control Web browser: the sign-in cookie, the CSRF header and its own Origin. */
const browserHeaders = (cookie = mintWebSessionCookieValue(TOKEN).value): Record<string, string> => ({
  cookie: `${WEB_SESSION_COOKIE_NAME}=${cookie}`, 'x-cos-web': '1', origin: `http://127.0.0.1:${port}`,
})
const post = (body: unknown, headers: Record<string, string>) => fetch(`${base}/coord/note`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body),
})

describe('GET /api/coord/view', () => {
  it('is 401 without the token, and with a wrong one', async () => {
    expect((await get('/coord/view', null)).status).toBe(401)
    expect((await get('/coord/view', 'wrong')).status).toBe(401)
  })

  it('answers the v1 shape with the token', async () => {
    const res = await get('/coord/view?hours=48&entries=3')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('private, no-store')
    const body = await res.json()
    expect(body).toMatchObject({ v: 1, updatedAt: new Date(NOW).toISOString(), available: true })
    expect(Array.isArray(body.coordinations)).toBe(true)
    expect(Array.isArray(body.leases)).toBe(true)
    expect(body.coordinations[0]).toMatchObject({ id: expect.stringMatching(/^coord-/), title: 'Server 7.0.125 + Control 0.5.452', step: { total: 6 } })
    expect(body.coordinations.every((c: { lastEntries: unknown[] }) => c.lastEntries.length <= 3)).toBe(true)
    expect(JSON.stringify(body)).not.toContain('/Users/me')
  })

  it('says so when there is no COORD file', async () => {
    const app = express()
    app.use('/api', createCoordViewRouter({ resolveFile: async () => null, stateDir: () => null, now: () => NOW }))
    const s = await new Promise<Server>(resolve => { const x = app.listen(0, '127.0.0.1', () => resolve(x)) })
    try {
      const body = await (await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/coord/view`)).json()
      expect(body).toEqual({ v: 1, updatedAt: new Date(NOW).toISOString(), available: false, reason: 'coord_file_not_found', coordinations: [], leases: [] })
    } finally { await new Promise<void>(r => s.close(() => r())) }
  })
})

describe('POST /api/coord/note', () => {
  it('is 401 with no sign-in and no token, a forged cookie, or a cookie without the CSRF header', async () => {
    const before = readFileSync(file)
    expect((await post({ text: 'hi' }, {})).status).toBe(401)
    expect((await post({ text: 'hi' }, browserHeaders('forged.cookie.value'))).status).toBe(401)
    const { 'x-cos-web': _csrf, ...noCsrf } = browserHeaders()
    expect((await post({ text: 'hi' }, noCsrf)).status).toBe(401)
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it('refuses the API token: an agent holding it is not the signed-in browser', async () => {
    const before = readFileSync(file)
    const res = await post({ text: 'hold 0.5.452' }, { 'x-cos-token': TOKEN })
    expect(res.status).toBe(403)
    expect(await res.json()).toEqual({ error: 'web_session_required', reason: 'token_caller_not_web_session' })
    expect(readFileSync(file).equals(before)).toBe(true)
  })

  it('refuses when no gate let the request in (router mounted without requireApiToken)', async () => {
    const app = express()
    app.use(express.json())
    app.use('/api', createCoordViewRouter({ resolveFile: async () => file, stateDir: () => null, lockPath: () => join(dir, 'l3'), now: () => NOW }))
    const s = await new Promise<Server>(resolve => { const x = app.listen(0, '127.0.0.1', () => resolve(x)) })
    try {
      const before = readFileSync(file)
      const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/api/coord/note`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'x' }) })
      expect(res.status).toBe(403)
      expect(await res.json()).toEqual({ error: 'web_session_required', reason: 'web_session_required' })
      expect(readFileSync(file).equals(before)).toBe(true)
    } finally { await new Promise<void>(r => s.close(() => r())) }
  })

  it('checks the text and coordination', async () => {
    for (const [body, error] of [
      [{ text: '' }, 'text_required'],
      [{ text: 'a\nb' }, 'text_control_chars'],
      [{ text: 'x'.repeat(2001) }, 'text_too_long'],
      [{ text: 'ok', coordinationId: '../etc' }, 'coordination_id_invalid'],
    ] as const) {
      const res = await post(body, browserHeaders())
      expect(res.status, JSON.stringify(body).slice(0, 60)).toBe(400)
      expect((await res.json()).error).toBe(error)
    }
    expect((await post({ text: 'ok', coordinationId: 'coord-v-9.9.999' }, browserHeaders())).status).toBe(409)
  })

  it('appends one line labelled signed-in, in the COORD format, and returns the entry', async () => {
    const before = readFileSync(file, 'utf8')
    const view = await (await get('/coord/view')).json()
    const target = view.coordinations.find((c: { title: string }) => c.title === 'Server 7.0.123 + Control 0.5.450')
    const res = await post({ text: '  Looks good, install the pair  ', coordinationId: target.id }, browserHeaders())
    expect(res.status).toBe(201)
    const body = await res.json()
    const after = readFileSync(file, 'utf8')
    expect(after.startsWith(before)).toBe(true)
    expect(after.slice(before.length)).toBe('- 2026-12-06 10:00 CST Miles via COS web (signed-in): re 7.0.123 + 0.5.450: Looks good, install the pair\n')
    expect(COORD_NOTE_AUTHOR).toBe('Miles via COS web (signed-in)')
    expect(body).toEqual({
      ok: true, coordinationId: target.id,
      entry: { id: `e${Buffer.byteLength(before)}`, at: '2026-12-06T16:00:00.000Z', timeInferred: false, kind: 'note', author: 'Miles via COS web (signed-in)', platform: 'human', markers: [], to: null, text: 're 7.0.123 + 0.5.450: Looks good, install the pair' },
    })

    // The note shows up in that coordination on the next read, as Miles's, with the same label.
    const again = await (await get('/coord/view')).json()
    const same = again.coordinations.find((c: { id: string }) => c.id === target.id)
    expect(same.lastEntries.at(-1)).toMatchObject({ id: body.entry.id, author: 'Miles via COS web (signed-in)', platform: 'human' })
    expect(same.owners.some((o: { platform: string; name: string }) => o.platform === 'human' && o.name === 'Miles via COS web (signed-in)')).toBe(true)
  })
})

describe('signedInWebSession', () => {
  it('passes only a cookie sign-in whose re-check still holds', () => {
    expect(signedInWebSession({ locals: { [WEB_SESSION_RECHECK_LOCAL]: () => true } })).toEqual({ ok: true })
    expect(signedInWebSession({ locals: { [WEB_SESSION_RECHECK_LOCAL]: () => false } })).toEqual({ ok: false, reason: 'web_session_expired' })
    expect(signedInWebSession({ locals: { [WEB_SESSION_RECHECK_LOCAL]: () => { throw new Error('x') } } })).toEqual({ ok: false, reason: 'web_session_expired' })
    expect(signedInWebSession({ locals: { [API_AUTH_BY_LOCAL]: 'token', [WEB_SESSION_RECHECK_LOCAL]: () => true } })).toEqual({ ok: false, reason: 'token_caller_not_web_session' })
    expect(signedInWebSession({ locals: {} })).toEqual({ ok: false, reason: 'web_session_required' })
    expect(signedInWebSession({})).toEqual({ ok: false, reason: 'web_session_required' })
  })
})
