// 6.99.31 Phase 3: the REAL signer page script (server/web-signer/signer.js, with the real
// signer-proof.js) in a small fake DOM, driven the way taps are. The "server" behind its fetch is the
// server's own code: WebKeyEnrollments for setup, WebKeySignHandoffs for the handoff, WebKeyNonces,
// and WebKeyAuthority.accept (passkey verifier included) for the signed turn. Only the browser parts
// are fakes: IndexedDB (an in-memory store) and the passkey authenticator (a node P-256 key).
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createHash, sign, webcrypto } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { WebKeyEnrollments, WebKeyNonces, WebKeyPackets, WebKeyRegistry } from '../lib/web-key-registry.js'
import { WebKeyAuthority } from '../lib/web-key-authority.js'
import { WebKeySignHandoffs } from '../lib/web-key-handoff.js'
import { WEB_SIGNER_CSP } from '../lib/web-key-signer-app.js'
import { parseEnvelopeHeader } from '../lib/web-key-envelope.js'
import { APPROVE_CHANNEL_EFFECT } from '../../shared/web-turn-envelope.js'
import { kidOfSpki } from '../lib/web-key-envelope.js'
import { anchoredEntry, INTEGRITY_OK, ORIGIN, p256, seedRegistry, SELF_DNS, signB64, type TestKey } from '../lib/__fixtures__/web-key-kit.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const PROOF_SRC = readFileSync(join(HERE, 'signer-proof.js'), 'utf8')
const PAGE_SRC = readFileSync(join(HERE, 'signer.js'), 'utf8')
const HTML = readFileSync(join(HERE, 'index.html'), 'utf8')
// The page stamps iat from Date.now(), so the server here runs on the real clock too.
const NOW = Date.now()
const SID = 'a4b2b4dd-e40c-4b08-8a11-c89a018c197d'
const flush = async (n = 40) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)) }

class El {
  hidden = false; textContent = ''; value = ''; disabled = false; href = ''
  private listeners: Array<(ev: unknown) => unknown> = []
  constructor(readonly id: string) {}
  addEventListener(_type: string, fn: (ev: unknown) => unknown) { this.listeners.push(fn) }
  prevented = 0
  tap(isTrusted = true): unknown { let out: unknown; const ev = { isTrusted, preventDefault: () => { this.prevented += 1 } }; for (const fn of this.listeners) out = fn(ev); return out }
}

interface Rig {
  W: Record<string, any>
  els: Map<string, El>
  el: (id: string) => El
  fetches: Array<{ path: string; method: string; headers: Record<string, string>; body: any }>
  store: { record: any; gets: number }
  creates: any[]
  gets: any[]
  visible: () => string[]
  /** Every navigation the page asked for: history.back(), location.replace(url), location.assign(url). */
  navs: string[]
}

function rig(opts: { record?: any; hash?: string; framed?: boolean; route: (path: string, method: string, body: any, headers: Record<string, string>) => { status: number; body: unknown }; passkey: TestKey; credentialId: string; cancelPasskey?: boolean }): Rig {
  const ids = [...HTML.matchAll(/id="([a-z-]+)"/g)].map(m => m[1])
  const els = new Map(ids.map(id => [id, new El(id)]))
  for (const id of ids) if (/<section id="[^"]+" hidden>/.test(HTML) && HTML.includes(`<section id="${id}" hidden>`)) els.get(id)!.hidden = true
  els.get('enroll-label')!.value = 'iPhone'
  const fetches: Rig['fetches'] = []
  const store = { record: opts.record ?? null, gets: 0 }
  const creates: any[] = [], gets: any[] = []
  const navs: string[] = []
  const location = { hostname: SELF_DNS, origin: ORIGIN, pathname: '/', hash: opts.hash ?? '',
    replace: (url: string) => { navs.push('replace ' + url) }, assign: (url: string) => { navs.push('assign ' + url) } }
  const W: Record<string, any> = {
    crypto: webcrypto, TextEncoder, TextDecoder, btoa, atob,
    setTimeout: (fn: () => void) => setImmediate(fn),
    location,
    history: { length: 2, back: () => { navs.push('back') }, replaceState: (_s: unknown, _t: string, url: string) => { location.hash = ''; location.pathname = url } },
    document: { getElementById: (id: string) => els.get(id) ?? null },
    COSSignerStore: {
      get: async () => { store.gets += 1; return store.record },
      put: async (r: any) => { store.record = r },
      clear: async () => { store.record = null },
    },
    fetch: async (path: string, init: any) => {
      const body = init.body ? JSON.parse(init.body) : undefined
      fetches.push({ path, method: init.method, headers: init.headers, body })
      const out = opts.route(path, init.method, body, init.headers)
      return { status: out.status, text: async () => JSON.stringify(out.body) }
    },
    navigator: {
      credentials: {
        create: async (o: any) => {
          creates.push(o)
          return { rawId: new Uint8Array(Buffer.from(opts.credentialId, 'base64url')), response: { getPublicKey: () => new Uint8Array(opts.passkey.der) } }
        },
        get: async (o: any) => {
          gets.push(o)
          if (opts.cancelPasskey) throw new Error('NotAllowedError')
          const challenge = Buffer.from(o.publicKey.challenge)
          const client = Buffer.from(JSON.stringify({ type: 'webauthn.get', challenge: challenge.toString('base64url'), origin: ORIGIN }), 'utf8')
          const auth = Buffer.concat([createHash('sha256').update(o.publicKey.rpId, 'utf8').digest(), Buffer.from([0x05]), Buffer.from([0, 0, 0, 1])])
          const sig = sign('sha256', Buffer.concat([auth, createHash('sha256').update(client).digest()]), { key: opts.passkey.privateKey, dsaEncoding: 'der' })
          return { rawId: new Uint8Array(Buffer.from(o.publicKey.allowCredentials[0].id)), response: { authenticatorData: new Uint8Array(auth), clientDataJSON: new Uint8Array(client), signature: new Uint8Array(sig) } }
        },
      },
    },
  }
  W.self = W
  W.top = opts.framed ? {} : W
  new Function('window', PROOF_SRC)(W)
  new Function('window', PAGE_SRC)(W)
  const el = (id: string) => els.get(id)!
  return { W, els, el, fetches, store, creates, gets, navs, visible: () => ['loading', 'framed', 'enroll', 'pending', 'sign', 'done', 'idle', 'problem'].filter(id => !el(id).hidden) }
}

let dir: string
let anchor: TestKey
let registry: WebKeyRegistry
let enroll: WebKeyEnrollments
let nonces: WebKeyNonces
let handoffs: WebKeySignHandoffs
let authority: WebKeyAuthority
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'signer-page-'))
  anchor = p256()
})
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function server(entries: ReturnType<typeof anchoredEntry>[] = []) {
  seedRegistry(join(dir, 'web-keys.json'), anchor, entries)
  registry = new WebKeyRegistry(join(dir, 'web-keys.json'), join(dir, 'audit.jsonl'), () => NOW)
  enroll = new WebKeyEnrollments(registry, { now: () => NOW, deviceAllowed: () => true })
  nonces = new WebKeyNonces(join(dir, 'nonces.json'), () => NOW)
  handoffs = new WebKeySignHandoffs(() => NOW)
  authority = new WebKeyAuthority({ registry, nonces, packets: new WebKeyPackets(() => NOW), integrity: () => INTEGRITY_OK, selfDnsName: () => SELF_DNS, expectedOrigin: () => ORIGIN, enabled: () => true, now: () => NOW })
}
const turnsSeen: Array<{ verdict: unknown; headers: Record<string, string>; body: any }> = []
function route(path: string, method: string, body: any, headers: Record<string, string>) {
  if (path === '/api/web-key/enroll/start' && method === 'POST') { const r = enroll.start({ ...body, userAgent: 'Safari', remote: '100.64.0.9' }, { selfDnsName: SELF_DNS, origin: ORIGIN }); return { status: r.ok ? 201 : 400, body: r.ok ? r : { ok: false, error: r.reason } } }
  if (path === '/api/web-key/enroll/prove' && method === 'POST') { const r = enroll.prove(body); return { status: r.ok ? 200 : 400, body: r.ok ? r : { ok: false, error: r.reason } } }
  if (path.startsWith('/api/web-key/enroll/status')) return { status: 200, body: { ok: true, status: enroll.status(new URL(path, ORIGIN).searchParams.get('enrollId')) } }
  if (path === '/api/web-key/handoff/claim') { const c = handoffs.claim(body.handoffId); return { status: c.ok ? 200 : 404, body: c.ok ? { ok: true, handoff: c.handoff } : { ok: false, error: c.reason } } }
  if (path === '/api/web-key/nonce') { const n = nonces.issue(); return { status: 201, body: n.ok ? { ok: true, nonce: n.nonce, exp: n.exp, aud: registry.aud(SELF_DNS), epoch: registry.epoch() } : { ok: false } } }
  if (path === `/api/agent-sessions/claude/${SID}/passkey-queued-turns` && method === 'POST') {
    const verdict = authority.accept({ envelope: headers['x-cos-web-envelope'], signature: headers['x-cos-web-sig'], passkey: headers['x-cos-web-passkey'], requestOrigin: ORIGIN },
      { provider: 'claude', sessionId: SID, turnId: body.clientTurnId, words: body.prompt, attachments: [] })
    turnsSeen.push({ verdict, headers, body })
    return { status: verdict.ok ? 202 : 403, body: { queued: verdict.ok, clientTurnId: body.clientTurnId } }
  }
  const m = /^\/api\/agent-sessions\/bindings\/([^/]+)\/turns$/.exec(path)
  if (m && method === 'POST') {
    const verdict = authority.accept({ envelope: headers['x-cos-web-envelope'], signature: headers['x-cos-web-sig'], passkey: headers['x-cos-web-passkey'], requestOrigin: ORIGIN },
      { provider: 'claude', sessionId: SID, bindingId: m[1], turnId: body.clientTurnId, words: body.prompt, attachments: [] })
    turnsSeen.push({ verdict, headers, body })
    return { status: 200, body: { outcome: 'completed', turnId: 't1' } }
  }
  return { status: 404, body: { ok: false, error: 'not_found' } }
}

describe('never in a frame', () => {
  it('framed: shows the framed note and reads nothing (no key store, no claim)', async () => {
    server()
    const passkey = p256()
    const r = rig({ framed: true, hash: '#h=' + 'a'.repeat(24), route, passkey, credentialId: 'Y3JlZC0x' })
    await r.W.COSSigner.ready
    expect(r.visible()).toEqual(['framed'])
    expect(r.fetches).toEqual([])
    expect(r.store.gets).toBe(0)
  })
})

describe('enrollment: device key and passkey in one step, the code computed on the phone', () => {
  it('instructs typing the phone code into the Mac and comparing fingerprints before Touch ID', () => {
    const enrollCopy = HTML.slice(HTML.indexOf('<section id="enroll"'), HTML.indexOf('<section id="sign"'))
    expect(enrollCopy).toContain('This phone will show a 6-digit code. Type it in COS Control on your Mac, compare the key fingerprints, then approve with Touch ID.')
    expect(enrollCopy).toContain('<h2>Type this code on your Mac</h2>')
    expect(enrollCopy).toContain('type this code and check that its key fingerprint matches this phone. Then approve with Touch ID.')
    expect(enrollCopy).not.toMatch(/Mac shows a 6-digit code|Mac only if it shows this same code/)
  })
  it('shows the locally computed code, which equals the server SAS; becomes enrolled once the Mac approves', async () => {
    server()
    const passkey = p256()
    const r = rig({ route, passkey, credentialId: 'Y3JlZC0xMjM0NTY3OA' })
    await r.W.COSSigner.ready
    expect(r.visible()).toEqual(['enroll'])
    // Tap 1: the passkey prompt comes first, before any request; then the device key, start and the proof signature.
    const tap1 = r.el('enroll-start').tap(true) as Promise<void>
    expect(r.creates).toHaveLength(1)
    expect(r.fetches).toEqual([])
    await tap1
    expect(r.gets).toEqual([])
    expect(r.el('enroll-confirm').hidden).toBe(false)
    expect(r.el('enroll-start').hidden).toBe(true)
    // Tap 2: Face ID over the proof is the first thing it does, then prove.
    const fetchesBefore = r.fetches.length
    const done = r.el('enroll-confirm').tap(true) as Promise<void>
    expect(r.gets).toHaveLength(1)
    expect(r.fetches.length).toBe(fetchesBefore)
    await flush()
    expect(r.visible()).toEqual(['pending'])
    const pending = enroll.pendingView()!
    const approval = pending.approval as Record<string, any>
    expect(r.el('pending-code').textContent.replace(' ', '')).toBe(approval.sas)
    expect(r.el('pending-fingerprint').textContent).toBe(approval.fingerprint)
    // Passkey: user verification required, resident key preferred, rpId the full host, ES256.
    expect(r.creates).toHaveLength(1)
    const pk = r.creates[0].publicKey
    expect(pk.rp.id).toBe(SELF_DNS)
    expect(pk.authenticatorSelection).toMatchObject({ residentKey: 'preferred', userVerification: 'required' })
    expect(pk.pubKeyCredParams).toEqual([{ type: 'public-key', alg: -7 }])
    expect(r.gets[0].publicKey.userVerification).toBe('required')
    // The key stays on the phone, non-extractable, and the server bound the passkey the page made.
    expect(r.store.record.keyPair.privateKey.extractable).toBe(false)
    expect(approval.passkey_credential_id).toBe('Y3JlZC0xMjM0NTY3OA')
    expect(approval.passkey_spki_sha256).toBe(createHash('sha256').update(passkey.der).digest('hex'))
    // The Mac approves with the anchor (what COS Control does after Touch ID).
    expect(enroll.approve(pending.enrollId, signB64(anchor, Buffer.from(String(pending.approvalJcs), 'base64url')), SELF_DNS)).toMatchObject({ ok: true })
    await done
    expect(r.visible()).toEqual(['idle'])
    expect(r.store.record.state).toBe('enrolled')
    expect(registry.activeCount(SELF_DNS)).toBe(1)
  })
  it('a Mac code that differs from the phone code stops setup and forgets the key', async () => {
    server()
    const real = enroll.prove.bind(enroll)
    enroll.prove = ((input: Parameters<typeof real>[0]) => { const p = real(input); return p.ok ? { ...p, sas: p.sas === '000000' ? '000001' : '000000' } : p }) as typeof enroll.prove
    const r = rig({ route, passkey: p256(), credentialId: 'Y3JlZC0x' })
    await r.W.COSSigner.ready
    await r.el('enroll-start').tap(true)
    expect(r.el('enroll-confirm').tap(false)).toBeUndefined()
    await r.el('enroll-confirm').tap(true)
    expect(r.visible()).toEqual(['problem'])
    expect(r.el('problem-text').textContent).toContain('does not match')
    expect(r.store.record).toBeNull()
  })
  it('a script-made click does not start setup', async () => {
    server()
    const r = rig({ route, passkey: p256(), credentialId: 'Y3JlZC0x' })
    await r.W.COSSigner.ready
    expect(r.el('enroll-start').tap(false)).toBeUndefined()
    await flush()
    expect(r.fetches).toEqual([])
    expect(r.creates).toEqual([])
  })
})

const MESSAGE_LINE = 'Counts as you typing in this session. It can approve installs and public steps you name. It never approves credentials, payments, deleting data, sending messages or security settings.'

describe('per-turn signing', () => {
  async function enrolledRig(words = 'Yes, install 6.99.31 on this Mac.  \n', channel?: string, cancelPasskey = false, queued = false) {
    // The kit names the credential `cred-<kid>`; a real rawId is always canonical base64url, so pick a key whose
    // fixture id round-trips (the page sends back b64url(rawId), exactly as Safari's bytes would give).
    let pair: CryptoKeyPair, der: Buffer, phone: TestKey
    do {
      pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
      der = Buffer.from(await webcrypto.subtle.exportKey('spki', pair.publicKey))
      phone = { der, spki: der.toString('base64url'), kid: kidOfSpki(der) } as unknown as TestKey
    } while (Buffer.from(`cred-${phone.kid}`, 'base64url').toString('base64url') !== `cred-${phone.kid}`)
    const passkey = p256()
    const entry = anchoredEntry(anchor, phone, { passkey })
    server([entry])
    const credentialId = entry.approval.passkey_credential_id
    const record = { kid: phone.kid, keyPair: pair, spki: phone.spki, credentialId, label: 'iPhone', state: 'enrolled', fingerprint: 'X' }
    const artifacts: Record<string, string> = { 'gotcos-site': 'gotcos-site-manifest', 'control-downloads': 'cos-control-downloads-manifest', 'release-docs': 'cos-release-docs-manifest' }
    const p = channel ? authority.packets.create({ action: 'publish', artifact: artifacts[channel] ?? '@gotcos/glasses-server', version: '7.0.6', digest: 'sha256:' + 'a'.repeat(64), channel }, { provider: 'claude', sessionId: SID }) : null
    if (p && !p.ok) throw new Error(p.reason)
    const pk = p && p.ok ? p : null
    const scope = pk ? { kind: 'approve' as const, action: pk.packet.action, artifact: pk.packet.artifact, version: pk.packet.version, digest: pk.packet.digest, channel: pk.packet.channel, packetSha256: pk.packetSha256 } : { kind: 'message' as const }
    const created = queued
      ? handoffs.create({ words, turn: { delivery: 'queue', bindingId: null, cosSessionId: 'cos-test', clientTurnId: 'turn-web-key-0001' } }, { provider: 'claude', sessionId: SID })
      : handoffs.create({ words, turn: { bindingId: 'b-1', epoch: 2, targetKey: 'tk', clientTurnId: 'turn-web-key-0001' }, packetSha256: pk?.packetSha256 ?? null }, { provider: 'claude', sessionId: SID }, scope, pk?.packet ?? null)
    if (!created.ok) throw new Error(created.reason)
    turnsSeen.length = 0
    const r = rig({ record, hash: '#h=' + created.handoffId, route, passkey, credentialId, cancelPasskey })
    await r.W.COSSigner.ready
    const returnUrl = `https://${SELF_DNS}:3143/control/#/phone-return/claude/${SID}/${created.returnTag}`
    return { r, handoffId: created.handoffId, packet: pk, returnUrl }
  }

  it('claims the handoff once, clears the id from the address, shows the exact words, target and scope', async () => {
    const { r, handoffId } = await enrolledRig()
    expect(r.fetches[0]).toMatchObject({ path: '/api/web-key/handoff/claim', method: 'POST', body: { handoffId } })
    expect(r.W.location.hash).toBe('')
    expect(r.visible()).toEqual(['sign'])
    expect(r.el('sign-words').textContent).toBe('Yes, install 6.99.31 on this Mac.')
    expect(r.el('sign-provider').textContent).toBe('Claude')
    expect(r.el('sign-session').textContent).toBe(SID)
    expect(r.el('sign-scope').textContent).toBe(MESSAGE_LINE)
  })
  // 7.0.53 (Miles 21:13, his words for the 19:53 desk rule): the line a message-scope request shows under 'What it allows'.
  it('a message shows Miles\'s line as plain text; it is never signed and never in the packet box', async () => {
    const { r } = await enrolledRig()
    expect(r.el('sign-scope').textContent).toBe(MESSAGE_LINE)
    expect(r.el('sign-packet').textContent).toBe('')
    expect(HTML).toContain('<dt>What it allows</dt><dd id="sign-scope"></dd>')
    await r.el('sign-approve').tap(true)
    expect(turnsSeen).toHaveLength(1)
    expect(JSON.stringify(turnsSeen[0])).not.toContain('Counts as you typing')
    expect(turnsSeen[0].verdict).toMatchObject({ ok: true, proof: { scope: { kind: 'message' } } })
  })
  it('an approve request keeps its own line and never shows the message line', async () => {
    const { r, packet } = await enrolledRig('Approve this exact release.', 'npm-latest')
    const line = r.el('sign-scope').textContent
    expect(line).toBe(`Approve publish: ${packet!.packet.artifact} ${packet!.packet.version} on npm-latest (${packet!.packet.digest})`)
    expect(line).not.toContain('Counts as you typing')
    expect(r.el('sign-packet').textContent).not.toContain('Counts as you typing')
  })
  it('the old line is gone from the page source', () => {
    expect(readFileSync(join(HERE, 'signer.js'), 'utf8')).not.toContain('Message only')
  })
  it('a real tap signs: the words on screen are the words hashed, posted and accepted by the server', async () => {
    const { r } = await enrolledRig()
    // The nonce is already in hand, so the tap's first request is the signed turn, after Face ID.
    const tap = r.el('sign-approve').tap(true) as Promise<void>
    await tap
    expect(r.fetches.map(f => f.path)).toEqual(['/api/web-key/handoff/claim', '/api/web-key/nonce', '/api/agent-sessions/bindings/b-1/turns'])
    expect(r.visible()).toEqual(['done'])
    expect(turnsSeen).toHaveLength(1)
    const t = turnsSeen[0]
    expect(t.verdict).toEqual(expect.objectContaining({ ok: true }))
    const shown = r.el('sign-words').textContent
    expect(t.body.prompt).toBe(shown)
    const env = parseEnvelopeHeader(t.headers['x-cos-web-envelope'])
    expect(env.ok).toBe(true)
    if (!env.ok) return
    expect(env.envelope.wordsSha256).toBe(createHash('sha256').update(shown, 'utf8').digest('hex'))
    expect(env.envelope.origin).toBe(ORIGIN)
    expect(env.envelope.sessionId).toBe(SID)
    // Face ID over sha256(envelope JCS), user verification required, the full host as rpId.
    const g = r.gets[0].publicKey
    expect(Buffer.from(g.challenge).equals(createHash('sha256').update(env.bytes).digest())).toBe(true)
    expect(g.userVerification).toBe('required')
    expect(g.rpId).toBe(SELF_DNS)
  })
  it('signs the displayed queue message, receives its receipt and returns to that chat', async () => {
    const { r, returnUrl } = await enrolledRig('Please summarize the next step.', undefined, false, true)
    expect(r.el('sign-approve').textContent).toBe('Queue with phone passkey')
    await r.el('sign-approve').tap(true)
    expect(turnsSeen).toHaveLength(1)
    expect(turnsSeen[0]).toMatchObject({ verdict: { ok: true }, body: { prompt: 'Please summarize the next step.', cosSessionId: 'cos-test' } })
    expect(r.visible()).toEqual(['done'])
    expect(r.el('done-text').textContent).toContain('Queued')
    expect(r.navs).toEqual(['replace ' + returnUrl])
    expect(r.fetches.at(-1)?.path).toBe(`/api/agent-sessions/claude/${SID}/passkey-queued-turns`)
  })
  it('a script-made click signs nothing', async () => {
    const { r } = await enrolledRig()
    expect(r.el('sign-approve').tap(false)).toBeUndefined()
    await flush()
    expect(r.fetches.map(f => f.path)).toEqual(['/api/web-key/handoff/claim', '/api/web-key/nonce'])
    expect(r.gets).toEqual([])
    expect(turnsSeen).toEqual([])
  })
  it('words on screen changed after they were shown: nothing is signed', async () => {
    const { r } = await enrolledRig()
    r.el('sign-words').textContent = 'Yes, publish to npm latest.'
    await r.el('sign-approve').tap(true)
    expect(r.visible()).toEqual(['problem'])
    expect(r.gets).toEqual([])
    expect(turnsSeen).toEqual([])
  })
  it.each(['npm-next', 'npm-latest', 'control-appcast', 'hub-alias', 'gotcos-site', 'control-downloads', 'release-docs'])('shows the full %s packet and user-verifies the exact scoped publish', async channel => {
    const { r, packet } = await enrolledRig('Approve this exact release.', channel)
    expect(packet).not.toBeNull()
    const shown = r.el('sign-packet').textContent
    for (const value of [packet!.packet.artifact, packet!.packet.version, packet!.packet.channel, packet!.packet.digest, SID, packet!.packetSha256]) expect(shown).toContain(value)
    // 2026-11-12: the phone names what the approval does, one fixed line from the channel (APPROVE_CHANNEL_EFFECT).
    expect(shown.split('\n').filter(l => l.startsWith('What this approves: '))).toEqual(['What this approves: ' + APPROVE_CHANNEL_EFFECT[channel]])
    const manifest = ['gotcos-site', 'control-downloads', 'release-docs'].includes(channel)
    expect(shown.includes('limited to this exact manifest SHA-256')).toBe(manifest)
    expect(r.gets).toEqual([])
    await r.el('sign-approve').tap(true)
    expect(r.gets).toHaveLength(1)
    expect(turnsSeen).toHaveLength(1)
    expect(turnsSeen[0].verdict).toMatchObject({ ok: true, proof: { scope: { kind: 'approve', action: 'publish', channel, packetSha256: packet!.packetSha256 } } })
    expect(authority.packets.get(packet!.packetSha256)).toBeNull()
  })
  it('denied or cancelled passkey never sends a turn or consumes the packet', async () => {
    const { r, packet } = await enrolledRig('Approve this exact release.', 'npm-latest', true)
    await r.el('sign-approve').tap(true)
    expect(r.visible()).toEqual(['problem'])
    expect(r.el('problem-text').textContent).toContain('cancelled')
    expect(turnsSeen).toEqual([])
    expect(authority.packets.get(packet!.packetSha256)).not.toBeNull()
  })
  it('Cancel on the review screen never asks for a passkey or sends a turn', async () => {
    const { r, packet } = await enrolledRig('Approve this exact release.', 'npm-latest')
    await r.el('sign-cancel').tap(true)
    expect(r.visible()).toEqual(['problem'])
    expect(r.gets).toEqual([])
    expect(turnsSeen).toEqual([])
    expect(authority.packets.get(packet!.packetSha256)).not.toBeNull()
  })
  it('changing displayed release details refuses before asking for the passkey', async () => {
    const { r } = await enrolledRig('Approve this exact release.', 'npm-latest')
    r.el('sign-packet').textContent += ' another channel'
    await r.el('sign-approve').tap(true)
    expect(r.visible()).toEqual(['problem'])
    expect(r.gets).toEqual([])
    expect(turnsSeen).toEqual([])
  })
  it('uses the exact target of the claimed handoff without exposing its id, binding, turn, or words', async () => {
    const { r, handoffId, returnUrl } = await enrolledRig()
    expect(r.el('back').href).toBe(returnUrl)
    expect(r.el('done-back').href).toBe(returnUrl)
    for (const leak of [handoffId, 'turn-web-key-0001', 'b-1', 'install']) expect(returnUrl).not.toContain(leak)
    expect(new URL(returnUrl).search).toBe('')
  })
  it.each(['queued', 'completed'])('returns to that exact chat only after %s, posting once for two taps', async outcome => {
    const { r, returnUrl } = await enrolledRig()
    const original = r.W.fetch
    r.W.fetch = async (path: string, init: unknown) => {
      const res = await original(path, init)
      return path.endsWith('/turns') ? { status: 202, text: async () => JSON.stringify({ outcome }) } : res
    }
    const done = r.el('sign-approve').tap()
    expect(r.el('sign-approve').tap()).toBeUndefined()
    await done
    expect(r.visible()).toEqual(['done'])
    expect(r.navs).toEqual(['replace ' + returnUrl])
    expect(turnsSeen).toHaveLength(1)
    expect(r.el('done-text').textContent).toContain(outcome === 'queued' ? 'Queued' : 'Sent')
  })
  it('returns to the same draft on a changed-thread refusal without resubmitting', async () => {
    const { r, returnUrl } = await enrolledRig()
    const original = r.W.fetch
    r.W.fetch = async (path: string, init: unknown) => {
      const res = await original(path, init)
      return path.endsWith('/turns')
        ? { status: 409, text: async () => JSON.stringify({ outcome: 'refused', reason: 'native_thread_changed' }) }
        : res
    }
    await r.el('sign-approve').tap()
    expect(r.navs).toEqual(['replace ' + returnUrl])
    expect(turnsSeen).toHaveLength(1)
  })
  it.each(['pending','ambiguous','request-lost','refused'])('keeps the receipt available without navigating or retrying for %s', async outcome => {
    const { r, returnUrl } = await enrolledRig()
    const original = r.W.fetch
    r.W.fetch = async (path: string, init: unknown) => {
      const res = await original(path, init)
      if (!path.endsWith('/turns')) return res
      if (outcome === 'request-lost') throw new Error('network lost after send')
      return { status: outcome === 'refused' ? 409 : 202, text: async () => JSON.stringify({ outcome, reasonCopy: 'The session refused this turn.' }) }
    }
    await r.el('sign-approve').tap()
    expect(r.visible()).toEqual(['problem'])
    expect(r.navs).toEqual([])
    expect(turnsSeen).toHaveLength(1)
    expect(r.el('problem-text').textContent).toContain(outcome === 'refused' ? 'refused' : 'Delivery is unconfirmed')
    r.el('back').tap()
    expect(r.navs).toEqual(['replace ' + returnUrl])
    expect(turnsSeen).toHaveLength(1)
  })
  it('keeps a manual return if automatic replacement is blocked, without another submission', async () => {
    const { r, returnUrl } = await enrolledRig()
    const replace = r.W.location.replace
    r.W.location.replace = () => { throw Error('navigation blocked') }
    await r.el('sign-approve').tap()
    expect(r.visible()).toEqual(['done'])
    r.W.location.replace = replace
    r.el('done-back').tap(true)
    expect(r.navs).toEqual(['replace ' + returnUrl])
    expect(turnsSeen).toHaveLength(1)
  })
  it('a manual return uses this host and a trusted tap, including when history is empty', async () => {
    const { r, returnUrl } = await enrolledRig()
    r.W.history.length = 0
    r.W.history.back = () => { throw new Error('should not use browser history') }
    r.el('back').tap(false)
    r.el('done-back').tap(false)
    expect(r.navs).toEqual([])
    r.el('back').tap(true)
    expect(r.navs).toEqual(['replace ' + returnUrl])
  })
  it('a claimed handoff cannot be claimed again (a reload shows the problem, not the words)', async () => {
    const { handoffId } = await enrolledRig()
    expect(handoffs.claim(handoffId)).toEqual({ ok: false, reason: 'handoff_claimed' })
  })
})

// 7.0.51 restyle (F1; Q1 07:19 survivors): the markup and stylesheet rules the page's safety leans on. CSS can move,
// hide or relabel what he reads before he signs, so these are pinned, not left to the pictures.
describe('the page markup and stylesheet', () => {
  const CSS = readFileSync(join(HERE, 'signer.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const at = (id: string) => { const i = HTML.indexOf(`id="${id}"`); expect(i, id).toBeGreaterThan(-1); return i }
  const rules = [...CSS.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => ({ sel: m[1]!.trim(), body: m[2]! }))

  it('the words and the exact request come before Approve and Cancel in the document, so a phone reads them first', () => {
    for (const before of ['sign-words', 'sign-scope', 'sign-packet']) for (const after of ['sign-approve', 'sign-cancel']) {
      expect(at(before), `${before} before ${after}`).toBeLessThan(at(after))
    }
  })

  it('[hidden] always wins: display none with !important', () => {
    expect(CSS).toMatch(/\[hidden\]\s*\{\s*display:\s*none\s*!important;?\s*\}/)
  })

  it('every screen but loading starts hidden, and loading starts shown', () => {
    const sections = [...HTML.matchAll(/<section id="([a-z-]+)"( hidden)?>/g)].map(m => ({ id: m[1]!, hidden: !!m[2] }))
    expect(sections.map(s => s.id).sort()).toEqual(['done', 'enroll', 'framed', 'idle', 'loading', 'pending', 'problem', 'sign'])
    for (const s of sections) expect(s.hidden, s.id).toBe(s.id !== 'loading')
  })

  it('the only generated text near the words is the packet\'s "Exact request" label; nothing is drawn on the words', () => {
    const drawn = rules.filter(r => /::?(before|after)/.test(r.sel) && /#sign-(words|packet)/.test(r.sel))
    expect(drawn.map(r => r.sel)).toEqual(['#sign-packet::before'])
    expect(drawn[0]!.body).toMatch(/content:\s*'Exact request';/)
    // No content: anywhere else in the sheet, so no other rule can draw text over or around what is signed.
    // (A declaration named content, not justify-content and the like.)
    expect(rules.filter(r => /(?:^|[;{\s])content\s*:/.test(r.body)).map(r => r.sel)).toEqual(['#sign-packet::before'])
  })

  it('the session shows short in the main list before Approve: one element, clipped by CSS to 8 characters, a plain … after it, full when opened (lead 07:36)', () => {
    expect(HTML.match(/id="sign-session"/g)).toHaveLength(1)
    const list = HTML.slice(HTML.indexOf('<dl>', HTML.indexOf('id="sign"')), HTML.indexOf('</dl>', HTML.indexOf('id="sign"')))
    expect(list).toContain('id="sign-provider"')
    expect(list).toMatch(/<details class="sid"><summary><span class="mono" id="sign-session"><\/span><span class="sid-more" aria-hidden="true">…<\/span><\/summary><\/details>/)
    expect(at('sign-session')).toBeLessThan(at('sign-approve'))
    const rule = (sel: string) => (rules.find(r => r.sel === sel) || { body: '' }).body
    expect(rule('#sign-session')).toMatch(/display:\s*inline-block;/)
    // Q1 07:41: nothing may hide it (any rule naming #sign-session, open or not).
    for (const r of rules.filter(r => r.sel.includes('#sign-session'))) {
      expect(r.body, r.sel).not.toMatch(/display:\s*none|visibility:\s*hidden|opacity:\s*0(?![.\d])|font-size:\s*0(?![.\d])|(?:^|[;\s])(?:max-)?width:\s*0(?![.\d])|clip-path|transform/)
    }
    expect(rule('#sign-session')).toMatch(/max-width:\s*8ch;/)
    expect(rule('#sign-session')).toMatch(/overflow:\s*hidden;/)
    expect(rule('#sign-session')).not.toMatch(/ellipsis/)
    expect(rule('.sid[open] #sign-session')).toMatch(/max-width:\s*none;/)
    expect(rule('.sid[open] .sid-more')).toMatch(/display:\s*none;/)
  })

  it('fonts load only from this origin, at the two fixed paths; no data:, no @import', () => {
    const urls = [...CSS.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)].map(m => m[1])
    expect(urls.sort()).toEqual(['/fonts/DMSans.ttf', '/fonts/Fraunces.ttf'])
    expect(CSS).not.toMatch(/@import|data:|https?:|\/\//)
  })
})

// ── 7.0.128: a COORD note confirmed with the phone key (a record, never an approval) ──────────────────────────────
describe('COORD note: shown as plain text, signed for COORD only, returned to Coordination', () => {
  const coordSeen: Array<{ verdict: unknown; headers: Record<string, string>; body: any }> = []
  let coordMode: 'coord' | 'turn' = 'coord'
  function coordRoute(path: string, method: string, body: any, headers: Record<string, string>) {
    if (path === '/api/coord/note/signed' && method === 'POST') {
      const open = handoffs.peekCoordNote(body.turnId)
      if (!open.ok) return { status: 409, body: { error: open.reason } }
      if (open.words !== body.text) return { status: 409, body: { error: 'words_changed' } }
      const cand = { envelope: headers['x-cos-web-envelope'], signature: headers['x-cos-web-sig'], passkey: headers['x-cos-web-passkey'], requestOrigin: ORIGIN }
      // coordMode 'turn': the same signed note sent to a session's turn path, which must refuse it by itself.
      const verdict = coordMode === 'coord'
        ? authority.accept(cand, { purpose: 'coord-note', provider: 'cos', sessionId: 'coord', bindingId: null, turnId: body.turnId, words: body.text, attachments: [] })
        : authority.accept(cand, { provider: 'claude', sessionId: SID, bindingId: 'b-1', turnId: body.turnId, words: body.text, attachments: [] })
      coordSeen.push({ verdict, headers, body })
      if (!(verdict as { ok: boolean }).ok) return { status: 403, body: { error: (verdict as { reason: string }).reason } }
      handoffs.consumeCoordNote(body.turnId)
      return { status: 201, body: { ok: true, outcome: 'completed', turnId: body.turnId } }
    }
    return route(path, method, body, headers)
  }
  async function coordRig(words: string) {
    let pair: CryptoKeyPair, der: Buffer, phone: TestKey
    do {
      pair = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify'])
      der = Buffer.from(await webcrypto.subtle.exportKey('spki', pair.publicKey))
      phone = { der, spki: der.toString('base64url'), kid: kidOfSpki(der) } as unknown as TestKey
    } while (Buffer.from(`cred-${phone.kid}`, 'base64url').toString('base64url') !== `cred-${phone.kid}`)
    const passkey = p256()
    const entry = anchoredEntry(anchor, phone, { passkey })
    server([entry])
    const record = { kid: phone.kid, keyPair: pair, spki: phone.spki, credentialId: entry.approval.passkey_credential_id, label: 'iPhone', state: 'enrolled', fingerprint: 'X' }
    const created = handoffs.createCoordNote(words, 'coord-v-7.0.128', 'a'.repeat(32))
    if (!created.ok) throw new Error(created.reason)
    coordSeen.length = 0
    const r = rig({ record, hash: '#h=' + created.handoffId, route: coordRoute, passkey, credentialId: entry.approval.passkey_credential_id })
    await r.W.COSSigner.ready
    return { r, turnId: created.turnId }
  }

  it('shows the exact words, COORD as the place, the record-not-approval line and its own button', async () => {
    coordMode = 'coord'
    const { r } = await coordRig('Hold the 7.0.128 install until the Duo check passes')
    expect(r.visible()).toEqual(['sign'])
    expect(r.el('sign-words').textContent).toBe('Hold the 7.0.128 install until the Duo check passes')
    expect(r.el('sign-provider').textContent).toBe('COORD, the build log')
    expect(r.el('sign-session').textContent).toBe('coord')
    expect(r.el('sign-scope').textContent).toContain('It is a record, not an approval')
    expect(r.el('sign-approve').textContent).toBe('Add to COORD with phone passkey')
  })
  it('shows the exact line it adds and the coordination, and that box is part of what must not change before signing', async () => {
    coordMode = 'coord'
    const { r, turnId } = await coordRig('re 7.0.128: Hold the install')
    expect(r.el('sign-packet').textContent).toBe(`Adds this line to COORD:\nMiles via COS web (phone key, turn ${turnId}): re 7.0.128: Hold the install\nAbout: coord-v-7.0.128`)
    expect(r.el('sign-packet').hidden).toBe(false)
    r.el('sign-packet').textContent = 'Adds this line to COORD:\nsomething else'
    await r.el('sign-approve').tap(true)
    expect(coordSeen).toHaveLength(0)
    expect(r.visible()).toEqual(['problem'])
  })
  it('markup and script in the note stay text: shown and signed byte for byte, never parsed', async () => {
    coordMode = 'coord'
    const nasty = '<img src=x onerror=alert(1)><script>alert(2)</script> &amp; "quoted" שלום مرحبا ✓ ' + 'é'.repeat(1500)
    const { r } = await coordRig(nasty)
    expect(r.el('sign-words').textContent).toBe(nasty)
    await r.el('sign-approve').tap(true)
    expect(coordSeen).toHaveLength(1)
    expect(coordSeen[0].body.text).toBe(nasty)
    const env = parseEnvelopeHeader(coordSeen[0].headers['x-cos-web-envelope'])
    expect(env.ok && env.envelope.wordsSha256).toBe(createHash('sha256').update(nasty, 'utf8').digest('hex'))
  })
  it('the page never writes HTML: no innerHTML, outerHTML, insertAdjacentHTML, document.write or DOMParser, and the CSP forbids it', () => {
    for (const src of [PAGE_SRC, PROOF_SRC]) expect(src).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|DOMParser|createContextualFragment/)
    expect(WEB_SIGNER_CSP).toContain("require-trusted-types-for 'script'")
    expect(WEB_SIGNER_CSP).toContain("trusted-types 'none'")
    expect(WEB_SIGNER_CSP).toContain("script-src 'self'")
  })
  it('a tap signs for COORD (provider cos, session coord, scope coord-note), posts the note route and returns to Work', async () => {
    coordMode = 'coord'
    const { r, turnId } = await coordRig('Please add the Duo screenshots to the receipt')
    await r.el('sign-approve').tap(true)
    expect(r.fetches.map(f => f.path)).toEqual(['/api/web-key/handoff/claim', '/api/web-key/nonce', '/api/coord/note/signed'])
    expect(coordSeen[0].verdict).toMatchObject({ ok: true, proof: { scope: { kind: 'coord-note', coordinationId: 'coord-v-7.0.128' } } })
    expect(coordSeen[0].body).toEqual({ turnId, text: 'Please add the Duo screenshots to the receipt', coordinationId: 'coord-v-7.0.128' })
    const env = parseEnvelopeHeader(coordSeen[0].headers['x-cos-web-envelope'])
    expect(env.ok && [env.envelope.provider, env.envelope.sessionId, env.envelope.bindingId, env.envelope.turnId]).toEqual(['cos', 'coord', null, turnId])
    expect(r.visible()).toEqual(['done'])
    expect(r.navs).toContain(`replace https://${SELF_DNS}:3143/control/#/work`)
  })
  it('the same signed note sent to a session turn path is refused by the authority itself', async () => {
    coordMode = 'turn'
    const { r } = await coordRig('This must never reach a session')
    await r.el('sign-approve').tap(true)
    expect(coordSeen[0].verdict).toEqual({ ok: false, reason: 'coord_target_not_a_session' })
    expect(r.visible()).toEqual(['problem'])
    coordMode = 'coord'
  })
  it('a forged handoff that mixes the COORD target with another scope, or a note with a session, is refused on the phone', async () => {
    for (const forged of [
      { provider: 'cos', sessionId: 'coord', bindingId: null, scope: { kind: 'message' }, turn: { bindingId: 'b-1', epoch: 2, targetKey: 'tk', clientTurnId: 'turn-web-key-0001' } },
      { provider: 'claude', sessionId: SID, bindingId: null, scope: { kind: 'coord-note', coordinationId: null }, turn: { delivery: 'coord', bindingId: null, clientTurnId: 'cnFORGEDturn0001' } },
    ]) {
      const passkey = p256()
      server([])
      const rr = rig({ record: { kid: 'k'.repeat(22), state: 'enrolled', label: 'iPhone' }, hash: '#h=' + 'F'.repeat(24), passkey, credentialId: 'c',
        route: (path, method, body, headers) => path === '/api/web-key/handoff/claim'
          ? { status: 200, body: { ok: true, handoff: { handoffId: 'F'.repeat(24), returnTag: 'a'.repeat(24), exp: NOW + 60000, words: 'x', packet: null, attachments: [], ...forged } } }
          : route(path, method, body, headers) })
      await rr.W.COSSigner.ready
      expect(rr.visible(), JSON.stringify(forged.scope)).toEqual(['problem'])
    }
  })
})
