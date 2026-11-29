// 7.0.108: a browser running ON this Mac (Safari, the iOS Simulator) holds a valid Control Web cookie, but its socket is
// this Mac's own, so provenance classifies it `local`, never `web`. On 7.0.107 every phone-approval route then answered
// 401 `unauthorized`, which Control Web reads as signed out. Now such a request is told approvals are not available on
// this device (status: 200 `available: false`; everything else: 403 `approvals_unavailable_here`), and nothing it asks
// for happens. Real G2TurnProvenance, real cookie check (isWebSessionAuthorized), real router, a loopback listener.
import { afterEach, describe, expect, it } from 'vitest'
import express from 'express'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { G2TurnLedger, G2TurnProvenance, type OriginRequest } from '../lib/g2-turn-provenance.js'
import { isWebSessionAuthorized, mintWebSessionCookieValue, setWebSessionEpochFile, WEB_SESSION_COOKIE_NAME } from '../lib/web-session-auth.js'
import { WebKeyAuthority } from '../lib/web-key-authority.js'
import { WebKeyEnrollments, WebKeyNonces, WebKeyPackets, WebKeyRegistry } from '../lib/web-key-registry.js'
import { anchoredEntry, INTEGRITY_OK, ORIGIN, p256, seedRegistry, SELF_DNS } from '../lib/__fixtures__/web-key-kit.js'
import { APPROVALS_UNAVAILABLE_HERE, createWebKeyRouter } from './web-key.js'

const TOKEN = 'api-token-local-browser-test'
const closers: Array<() => Promise<void>> = []
afterEach(async () => { while (closers.length) await closers.pop()!() })

interface Rig {
  base: string
  port: number
  provenance: G2TurnProvenance
  packets: WebKeyPackets
  call: (method: string, path: string, opts?: { cookie?: string; token?: boolean; body?: unknown }) => Promise<{ status: number; body: Record<string, any> }>
}

async function rig(opts: { mode?: 'authority' | 'bootstrap'; wireWebSession?: boolean | 'throws' } = {}): Promise<Rig> {
  setWebSessionEpochFile(null)
  const dir = mkdtempSync(join(tmpdir(), 'web-key-local-browser-'))
  const anchor = p256(), phone = p256()
  seedRegistry(join(dir, 'web-keys.json'), anchor, [anchoredEntry(anchor, phone)])
  const registry = new WebKeyRegistry(join(dir, 'web-keys.json'), join(dir, 'audit.jsonl'))
  const packets = new WebKeyPackets()
  const authority = new WebKeyAuthority({
    registry, nonces: new WebKeyNonces(join(dir, 'n.json')), packets,
    integrity: () => INTEGRITY_OK, selfDnsName: () => SELF_DNS, expectedOrigin: () => ORIGIN,
    enabled: () => (opts.mode ?? 'authority') === 'authority', bootstrap: () => true,
  })
  let port = 0
  const provenance = new G2TurnProvenance({
    ledger: new G2TurnLedger(join(dir, 'ledger.jsonl')),
    pairedInstance: () => null,
    // As index.ts wires it: the real cookie check on the request's method, headers and socket.
    webSession: (req: OriginRequest) => isWebSessionAuthorized({ method: req.method, headers: req.headers, socket: { remoteAddress: req.socket?.remoteAddress ?? undefined } }, TOKEN, { selfDnsName: SELF_DNS, allowedPorts: [port] }),
  })
  const app = express()
  app.use(express.json())
  app.use('/api', createWebKeyRouter({
    authority,
    enrollments: new WebKeyEnrollments(registry, { deviceAllowed: () => true }),
    isWebRequest: req => provenance.originOf(req).origin.client === 'web',
    ...(opts.wireWebSession === false ? {} : { hasWebSession: (req: express.Request) => { if (opts.wireWebSession === 'throws') throw new Error('boom'); return provenance.originOf(req).origin.webSession === true } }),
    apiToken: () => TOKEN,
    selfDnsName: () => SELF_DNS,
    expectedOrigin: () => ORIGIN,
  }))
  app.use((_req, res) => { res.status(404).json({ ok: false, error: 'not_found' }) })
  const server: Server = await new Promise(r => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  port = (server.address() as AddressInfo).port
  const base = `http://127.0.0.1:${port}`
  closers.push(async () => { await new Promise<void>(r => server.close(() => r())); rmSync(dir, { recursive: true, force: true }) })
  const call: Rig['call'] = async (method, path, o = {}) => {
    const headers: Record<string, string> = { 'X-COS-Web': '1', Origin: base, 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15' }
    if (o.cookie) headers.cookie = `${WEB_SESSION_COOKIE_NAME}=${o.cookie}`
    if (o.token) headers['X-Cos-Token'] = TOKEN
    if (o.body !== undefined) headers['Content-Type'] = 'application/json'
    if (method === 'GET') delete headers.Origin   // Safari sends no Origin on a same-origin GET
    const res = await fetch(base + path, { method, headers, body: o.body !== undefined ? JSON.stringify(o.body) : undefined })
    let body: Record<string, any> = {}
    try { body = await res.json() as Record<string, any> } catch { body = {} }
    return { status: res.status, body }
  }
  return { base, port, provenance, packets, call }
}

const fresh = (): string => mintWebSessionCookieValue(TOKEN).value
const expired = (): string => mintWebSessionCookieValue(TOKEN, Date.now() - 10 * 86_400_000, 60_000).value

describe('a signed-in browser on this Mac and the phone-approval routes (7.0.108)', () => {
  it('provenance still calls it local, never web: the verification ledger rule does not widen', async () => {
    const r = await rig()
    const verdict = r.provenance.originOf({ method: 'GET', headers: { cookie: `${WEB_SESSION_COOKIE_NAME}=${fresh()}` }, socket: { remoteAddress: '127.0.0.1' } } as OriginRequest)
    expect(verdict.origin.webSession).toBe(true)
    expect(verdict.origin.client).toBe('local')
    expect(verdict.reason).toBe('local_socket')
    expect(verdict.verifiedOrigin).toBe(false)
  })

  it('status answers 200 available:false (authority mode), with nothing about keys', async () => {
    const r = await rig()
    const a = await r.call('GET', '/api/web-key/status', { cookie: fresh() })
    expect(a.status).toBe(200)
    expect(a.body).toMatchObject({ ok: true, available: false, reason: APPROVALS_UNAVAILABLE_HERE })
    expect(a.body.activeKeys).toBeUndefined()
    expect(a.body.enabled).toBeUndefined()
  })

  it('status answers 200 available:false in bootstrap mode too', async () => {
    const r = await rig({ mode: 'bootstrap' })
    const a = await r.call('GET', '/api/web-key/status', { cookie: fresh() })
    expect(a.status).toBe(200)
    expect(a.body).toMatchObject({ ok: true, available: false, reason: APPROVALS_UNAVAILABLE_HERE })
    expect(a.body.anchorRegistered).toBeUndefined()
  })

  it('every other phone-approval route answers 403 approvals_unavailable_here, never 401', async () => {
    const r = await rig()
    const cookie = fresh()
    for (const [method, path, body] of [
      ['GET', '/api/web-key/packets'],
      ['GET', '/api/web-key/packets?provider=claude&sessionId=abc'],
      ['GET', '/api/web-key/keys'],
      ['GET', '/api/web-key/enroll/status?enrollId=x'],
      ['GET', '/api/web-key/enroll/pending'],
      ['POST', '/api/web-key/enroll/approve', { enrollId: 'x', anchorSig: 'y' }],
      ['POST', '/api/web-key/revoke-all', {}],
    ] as Array<[string, string, unknown?]>) {
      const a = await r.call(method, path, { cookie, body })
      expect(a.status, `${method} ${path}`).toBe(403)
      expect(a.body, `${method} ${path}`).toEqual({ ok: false, error: APPROVALS_UNAVAILABLE_HERE, reasonCopy: expect.any(String) })
    }
  })

  it('the refusal does nothing: revoke leaves the key active, a packet POST creates no packet', async () => {
    const r = await rig()
    const keys = await r.call('GET', '/api/web-key/keys', { token: true })
    expect(keys.status).toBe(200)
    const kid = keys.body.keys[0].kid as string
    const revoke = await r.call('POST', '/api/web-key/revoke', { cookie: fresh(), body: { kid } })
    expect(revoke.status).toBe(403)
    expect(revoke.body.error).toBe(APPROVALS_UNAVAILABLE_HERE)
    const after = await r.call('GET', '/api/web-key/keys', { token: true })
    expect(after.body.keys[0].revokedAt ?? null).toBeNull()
    const post = await r.call('POST', '/api/web-key/packets', { cookie: fresh(), body: { action: 'install', artifact: 'x', version: '1', digest: 'a'.repeat(64), channel: 'stable' } })
    expect(post.status).toBe(403)
    expect(r.packets.list()).toEqual([])
    const all = await r.call('POST', '/api/web-key/revoke-all', { cookie: fresh(), body: {} })
    expect(all.status).toBe(403)
    const still = await r.call('GET', '/api/web-key/keys', { token: true })
    expect(still.body.keys[0].revokedAt ?? null).toBeNull()
  })

  it('a real sign-out still reads as signed out: no cookie, or an expired or forged one, gets 401 as before', async () => {
    const r = await rig()
    for (const cookie of [undefined, expired(), fresh().replace(/.$/, c => (c === 'A' ? 'B' : 'A'))]) {
      for (const path of ['/api/web-key/status', '/api/web-key/packets', '/api/web-key/keys']) {
        const a = await r.call('GET', path, { cookie })
        expect(a.status, `${path} ${cookie ? 'bad cookie' : 'no cookie'}`).toBe(401)
        expect(a.body.error).toBe('unauthorized')
      }
    }
  })

  it('the token path is unchanged: status answers enabled with the key count', async () => {
    const r = await rig()
    const a = await r.call('GET', '/api/web-key/status', { token: true })
    expect(a.status).toBe(200)
    expect(a.body.enabled).toBe(true)
    expect(Number.isSafeInteger(a.body.activeKeys)).toBe(true)
    expect(a.body.available).toBeUndefined()
  })

  it('a sign-in check that throws answers 401, as before (it never reads as signed in)', async () => {
    const r = await rig({ wireWebSession: 'throws' })
    expect((await r.call('GET', '/api/web-key/status', { cookie: fresh() })).status).toBe(401)
    expect((await r.call('GET', '/api/web-key/packets', { cookie: fresh() })).status).toBe(401)
  })

  it('without hasWebSession wired, the routes answer exactly as 7.0.107 (401)', async () => {
    const r = await rig({ wireWebSession: false })
    const a = await r.call('GET', '/api/web-key/status', { cookie: fresh() })
    expect(a.status).toBe(401)
    const b = await r.call('GET', '/api/web-key/packets', { cookie: fresh() })
    expect(b.status).toBe(401)
  })
})
