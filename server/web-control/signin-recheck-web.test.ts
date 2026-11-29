// 7.0.108: a 401 from a route other than the sign-in's own signs Control Web out only when the sign-in itself says
// "not signed in". A browser on this Mac (Safari, the iOS Simulator) is signed in, but the phone-approval routes refused
// it with 401 on 7.0.107 and the page showed "Connect this browser". The REAL api(), apiAnswer() and recheck blocks
// sliced out of app.js, with fakes for fetch and the page helpers they call. Also the sign-in code field's formatting.
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = readFileSync(join(HERE, 'app.js'), 'utf8')
const slice = (from: string, to: string): string => {
  const a = APP.indexOf(from)
  const b = APP.indexOf(to, a)
  if (a < 0 || b < 0) throw new Error('block not found: ' + from)
  return APP.slice(a, b + to.length)
}
const API_BLOCK = slice('  function api(path, opts) {', '  // ── END sign-in recheck ──')
const ANSWER_BLOCK = slice('  function apiAnswer(path, opts) {', '      .finally(function () { if (timer) clearTimeout(timer); writeDone(); });\n  }')
const FIELD_BLOCK = slice('  // ── BEGIN sign-in code field (7.0.108) ──', '  // ── END sign-in code field ──')
const flush = async (n = 20) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)) }

type Wire = (path: string) => { status: number; body?: unknown } | 'down'

function rig(wire: Wire) {
  const calls: string[] = []
  const auth: Array<string | undefined> = []
  const fetch = async (path: string) => {
    calls.push(path)
    const a = wire(path)
    if (a === 'down') throw new TypeError('Load failed')
    const text = a.body === undefined ? '' : JSON.stringify(a.body)
    return { status: a.status, ok: a.status >= 200 && a.status < 300, headers: { get: () => null }, text: async () => text, json: async () => JSON.parse(text) }
  }
  let now = 1_786_000_000_000
  class Clock extends Date { static now() { return now } }
  const deps = {
    fetch, Date: Clock, window: { AbortController }, AbortController, setTimeout, clearTimeout,
    showAuth: (m?: string) => { auth.push(m) }, signedInOnce: () => true, sxNoteClock: () => {}, noteServer: () => {},
    unreachableError: (e: unknown) => { const x = new Error('UNREACHABLE') as Error & { code?: string; cause?: unknown }; x.code = 'unreachable'; x.cause = e; return x },
    SERVER: { lastUpAt: 0 },
  }
  // eslint-disable-next-line no-new-func
  const fns = new Function('deps', `with (deps) {\n${API_BLOCK}\n${ANSWER_BLOCK}\nreturn { api: api, apiAnswer: apiAnswer, webSignedOut: webSignedOut, SIGNIN_RECHECK: SIGNIN_RECHECK };\n}`)(deps) as {
    api: (p: string, o?: unknown) => Promise<any>; apiAnswer: (p: string, o?: unknown) => Promise<any>; webSignedOut: () => Promise<boolean>; SIGNIN_RECHECK: { ms: number }
  }
  return { ...fns, calls, auth, advance: (ms: number) => { now += ms } }
}

const signedIn = (refusal: string) => (path: string) => path === '/api/web-session/status' ? { status: 200, body: { authenticated: true, mode: 'cookie' } } : { status: 401, body: { ok: false, error: refusal } }
const signedOut = (path: string) => path === '/api/web-session/status' ? { status: 200, body: { authenticated: false, mode: 'none' } } : { status: 401, body: { ok: false, error: 'unauthorized' } }

describe('a 401 while still signed in does not sign the page out (7.0.108)', () => {
  it('api(): a phone-approval 401 fails that one call with an honest message and no sign-in screen', async () => {
    const h = rig(signedIn('unauthorized'))
    const err = await h.api('/api/web-key/packets?provider=claude&sessionId=x').then(() => null, (e: any) => e)
    expect(h.auth).toEqual([])
    expect(h.calls).toEqual(['/api/web-key/packets?provider=claude&sessionId=x', '/api/web-session/status'])
    expect(err.status).toBe(403)
    expect(err.signedIn).toBe(true)
    expect(err.message).toBe('Phone approvals are not available in a browser on this Mac. Use your phone.')
  })
  it('api(): any other 401 while signed in says so plainly, and the page stays', async () => {
    const h = rig(signedIn('unauthorized'))
    const err = await h.api('/api/meetings').then(() => null, (e: any) => e)
    expect(h.auth).toEqual([])
    expect(err.status).toBe(403)
    expect(err.message).toBe('COS on your Mac did not allow that from this browser. You are still signed in.')
  })
  it('apiAnswer(): a phone-approval 401 comes back as a 403 refusal to read, never the sign-in screen', async () => {
    const h = rig(signedIn('unauthorized'))
    const a = await h.apiAnswer('/api/web-key/status')
    expect(h.auth).toEqual([])
    expect(a).toEqual({ status: 403, httpStatus: 401, signedIn: true, body: { ok: false, error: 'unauthorized' } })
  })
  it('401s that arrive together share one sign-in read; a later one reads again', async () => {
    const h = rig(signedIn('unauthorized'))
    await Promise.all([h.apiAnswer('/api/web-key/status'), h.apiAnswer('/api/web-key/packets'), h.api('/api/web-key/keys').catch(() => null)])
    expect(h.calls.filter(c => c === '/api/web-session/status')).toHaveLength(1)
    h.advance(h.SIGNIN_RECHECK.ms)
    await h.apiAnswer('/api/web-key/status')
    expect(h.calls.filter(c => c === '/api/web-session/status')).toHaveLength(2)
  })
})

describe('a real sign-out still reaches the sign-in screen', () => {
  it('api(): an expired or revoked cookie (status says signed out) shows the sign-in and throws 401', async () => {
    const h = rig(signedOut)
    const err = await h.api('/api/web-key/status').then(() => null, (e: any) => e)
    expect(h.auth).toHaveLength(1)
    expect(err.status).toBe(401)
    expect(err.message).toBe('Signed out. Connect this browser again.')
  })
  it('apiAnswer(): signed out shows the sign-in and throws', async () => {
    const h = rig(signedOut)
    const err = await h.apiAnswer('/api/meetings/x').then(() => null, (e: any) => e)
    expect(h.auth).toHaveLength(1)
    expect(err && err.message).toBe('Signed out. Connect this browser again.')
  })
  it('a status read that fails, errs or does not parse signs out, as before', async () => {
    for (const status of [
      (p: string) => (p === '/api/web-session/status' ? 'down' as const : { status: 401, body: {} }),
      (p: string) => (p === '/api/web-session/status' ? { status: 500, body: {} } : { status: 401, body: {} }),
      (p: string) => (p === '/api/web-session/status' ? { status: 200 } : { status: 401, body: {} }),
      (p: string) => (p === '/api/web-session/status' ? { status: 200, body: { authenticated: 'yes' } } : { status: 401, body: {} }),
    ]) {
      const h = rig(status)
      const err = await h.api('/api/web-key/packets').then(() => null, (e: any) => e)
      expect(h.auth).toHaveLength(1)
      expect(err.status).toBe(401)
    }
  })
  it('a 401 from the sign-in routes themselves is never re-checked (api(): no sign-in screen, the refusal as before)', async () => {
    const h = rig(signedOut)
    const err = await h.api('/api/web-session/login', { method: 'POST', body: { code: 'K7P3-QX9M' } }).then(() => null, (e: any) => e)
    expect(h.calls).toEqual(['/api/web-session/login'])
    expect(h.auth).toEqual([])
    expect(err.status).toBe(401)
  })
})

describe('the sign-in code field (#auth-code)', () => {
  function field() {
    const box = { value: '', selectionStart: 0, sel: -1, setSelectionRange(a: number) { this.sel = a } }
    const document = { activeElement: box }
    // eslint-disable-next-line no-new-func
    const f = new Function('document', `${FIELD_BLOCK}\nreturn { format: signInCodeFormat, input: signInCodeInput };`)(document) as { format: (s: string) => string; input: (b: unknown) => void }
    return { ...f, box, type(v: string, caret = v.length) { box.value = v; box.selectionStart = caret; box.sel = -1; f.input(box); return box.value } }
  }
  it('formats as XXXX-XXXX however it is typed or pasted', () => {
    const f = field()
    for (const typed of ['k7p3qx9m', 'K7P3QX9M', 'k7p3-qx9m', 'K7P3-QX9M', ' k7p3 qx9m ', 'k7p3–qx9m', 'K7P3--QX9M']) expect(f.type(typed), typed).toBe('K7P3-QX9M')
  })
  it('adds the hyphen only once a fifth character comes, so Backspace always deletes', () => {
    const f = field()
    expect(f.type('k7p')).toBe('K7P')
    expect(f.type('k7p3')).toBe('K7P3')
    expect(f.type('K7P3-')).toBe('K7P3')
    expect(f.type('K7P3q')).toBe('K7P3-Q')
    expect(f.type('K7P3-')).toBe('K7P3')
    expect(f.type('')).toBe('')
  })
  it('keeps the glasses code whole (14 characters) so the server can say what it is', () => {
    const f = field()
    expect(f.type('k7p3qx9mab12cd')).toBe('K7P3-QX9M-AB12-CD')
    expect(f.type('k7p3qx9mab12cdzz')).toBe('K7P3-QX9M-AB12-CD')
  })
  it('the caret stays after the same character', () => {
    const f = field()
    f.type('k7p3qx9m', 2)
    expect(f.box.value).toBe('K7P3-QX9M')
    expect(f.box.sel).toBe(2)
    f.type('k7p3qx9m', 5)
    expect(f.box.sel).toBe(6)
    f.type('k7p3qx9m', 0)
    expect(f.box.sel).toBe(0)
  })
  it('a value already in shape is left alone (no caret move)', () => {
    const f = field()
    f.type('K7P3-QX9M', 3)
    expect(f.box.sel).toBe(-1)
  })
  it('the input handler runs it for #auth-code only, and not mid-composition', () => {
    expect(APP).toContain("if (e.target.id === 'auth-code' && !e.isComposing) signInCodeInput(e.target);")
  })
})
