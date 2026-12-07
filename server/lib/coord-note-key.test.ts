/**
 * 7.0.128 (Miles 2026-12-06, follow-up 2, the lead's six conditions): confirming a COORD note with the enrolled phone
 * key. A note is a record, never an approval. These are the envelope, authority, handoff and text guards, each with a
 * refusal case. Real P-256 keys and passkey assertions from __fixtures__/web-key-kit.ts.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { manifestDigest, WebKeyAuthority, type WebKeyContext } from './web-key-authority.js'
import { WebKeyNonces, WebKeyPackets, WebKeyRegistry } from './web-key-registry.js'
import { WebKeySignHandoffs, WEB_KEY_COORD_HANDOFF_MAX_OPEN, WEB_KEY_COORD_HANDOFF_MAX_PER_OWNER, WEB_KEY_HANDOFF_MAX_OPEN, WEB_KEY_HANDOFF_TTL_MS } from './web-key-handoff.js'
import { anchoredEntry, encodeEnvelope, envelopeFor, INTEGRITY_OK, ORIGIN, p256, passkeyHeaderFor, seedRegistry, SELF_DNS, signJcs, type TestKey } from './__fixtures__/web-key-kit.js'
import { COORD_NOTE_TARGET, notAuthorizedFor, parseWebTurnEnvelope, parseWebTurnScope, type WebTurnEnvelope } from '../../shared/web-turn-envelope.js'
import { coordNoteLine, coordNotePhoneKeyAuthor, validateCoordNoteText } from './coord-note.js'
import { coordMarkersOf } from './coord-view.js'

const NOW_S = 1_786_000_000
const SID = 'a4b2b4dd-e40c-4b08-8a11-c89a018c197d'
const NOTE = 'Hold the 7.0.128 install until the Duo check passes'
const TURN = 'cnTURNturnTURN01'
const COORD_SCOPE = { kind: 'coord-note' as const, coordinationId: 'coord-v-7.0.128' }

let dir: string, anchor: TestKey, phone: TestKey, clock: number
let registry: WebKeyRegistry, nonces: WebKeyNonces, authority: WebKeyAuthority

function build(epoch = 0): void {
  seedRegistry(join(dir, 'web-keys.json'), anchor, [anchoredEntry(anchor, phone)], epoch)
  registry = new WebKeyRegistry(join(dir, 'web-keys.json'), join(dir, 'audit.jsonl'), () => clock)
  nonces = new WebKeyNonces(join(dir, 'nonces.json'), () => clock)
  authority = new WebKeyAuthority({ registry, nonces, packets: new WebKeyPackets(() => clock), integrity: () => INTEGRITY_OK, selfDnsName: () => SELF_DNS, expectedOrigin: () => ORIGIN, enabled: () => true, now: () => clock })
}
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), 'coord-note-key-')); anchor = p256(); phone = p256(); clock = NOW_S * 1000; build() })
afterEach(() => { rmSync(dir, { recursive: true, force: true }) })

function nonce(): string { const n = nonces.issue(); if (!n.ok) throw new Error(n.reason); return n.nonce }
const coordEnv = (over: Partial<WebTurnEnvelope> & { words?: string } = {}): WebTurnEnvelope =>
  envelopeFor(phone, anchor, { nonce: nonce(), nowS: NOW_S, provider: 'cos', sessionId: 'coord', bindingId: null, turnId: TURN, words: NOTE, scope: COORD_SCOPE, ...over })
const msgEnv = (over: Partial<WebTurnEnvelope> = {}): WebTurnEnvelope => envelopeFor(phone, anchor, { nonce: nonce(), nowS: NOW_S, ...over })
const cand = (env: WebTurnEnvelope) => ({ envelope: encodeEnvelope(env), signature: signJcs(phone, env), requestOrigin: ORIGIN, passkey: passkeyHeaderFor(phone, env) })
const coordCtx = (over: Partial<WebKeyContext> = {}): WebKeyContext => ({ purpose: 'coord-note', provider: 'cos', sessionId: 'coord', bindingId: null, turnId: TURN, words: NOTE, attachments: [], ...over })
const turnCtx = (over: Partial<WebKeyContext> = {}): WebKeyContext => ({ provider: 'claude', sessionId: SID, turnId: 'turn-web-key-0001', words: 'Yes install and proceed', attachments: [], ...over })

describe('the envelope: the COORD target and the coord-note scope pair both ways', () => {
  it('parses a coord-note scope exactly (no extra keys, a real coordination id or null)', () => {
    expect(parseWebTurnScope({ kind: 'coord-note', coordinationId: null })).toEqual({ kind: 'coord-note', coordinationId: null })
    expect(parseWebTurnScope(COORD_SCOPE)).toEqual(COORD_SCOPE)
    expect(parseWebTurnScope({ kind: 'coord-note', coordinationId: 'coord-v-1', extra: 1 })).toBeNull()
    expect(parseWebTurnScope({ kind: 'coord-note' })).toBeNull()
    expect(parseWebTurnScope({ kind: 'coord-note', coordinationId: 'not-a-coord' })).toBeNull()
  })
  const parse = (env: WebTurnEnvelope) => parseWebTurnEnvelope(JSON.parse(JSON.stringify(env)))
  it('accepts the coord-note scope only on the exact COORD target: no binding, no fork, no files', () => {
    expect(parse(coordEnv()).ok).toBe(true)
    expect(parse(coordEnv({ provider: 'claude' }))).toEqual({ ok: false, reason: 'scope_not_allowed' })
    expect(parse(coordEnv({ sessionId: SID }))).toEqual({ ok: false, reason: 'scope_not_allowed' })
    expect(parse(coordEnv({ bindingId: 'b-1' }))).toEqual({ ok: false, reason: 'scope_not_allowed' })
    expect(parse(coordEnv({ fork: true }))).toEqual({ ok: false, reason: 'scope_not_allowed' })
    expect(parse(coordEnv({ attachments: [{ id: 'f1', sha256: 'a'.repeat(64), bytes: 1, name: 'x' }] }))).toEqual({ ok: false, reason: 'scope_not_allowed' })
  })
  it('refuses the COORD provider for a message or an approval', () => {
    expect(parse(msgEnv({ provider: 'cos', sessionId: 'coord' }))).toEqual({ ok: false, reason: 'scope_not_allowed' })
    expect(parse(msgEnv({ provider: 'cos', sessionId: SID }))).toEqual({ ok: false, reason: 'scope_not_allowed' })
  })
  it('a coord note authorizes nothing: not install, publish, a push or a session turn', () => {
    const list = notAuthorizedFor({ kind: 'coord-note', coordinationId: null })
    for (const k of ['install', 'publish', 'push-main', 'push-branch', 'session-turn', 'any-approval', 'deleting-data', 'sending-messages']) expect(list).toContain(k)
  })
})

describe('the authority: a COORD note never reaches a session, and a session turn never reaches COORD', () => {
  it('vouches a coord-note envelope only for the COORD consumer', () => {
    const r = authority.accept(cand(coordEnv()), coordCtx())
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.proof.scope).toEqual(COORD_SCOPE)
  })
  it('turn delivery refuses a coord-note envelope by itself (coord_target_not_a_session), even with its own target', () => {
    expect(authority.accept(cand(coordEnv()), turnCtx())).toEqual({ ok: false, reason: 'coord_target_not_a_session' })
    expect(authority.accept(cand(coordEnv()), { ...coordCtx(), purpose: 'turn' })).toEqual({ ok: false, reason: 'coord_target_not_a_session' })
    expect(authority.accept(cand(coordEnv()), { ...coordCtx(), purpose: undefined })).toEqual({ ok: false, reason: 'coord_target_not_a_session' })
  })
  it('turn delivery refuses the COORD target even when the context alone names it', () => {
    expect(authority.accept(cand(msgEnv()), turnCtx({ provider: 'cos' }))).toEqual({ ok: false, reason: 'coord_target_not_a_session' })
  })
  it('the COORD consumer refuses a message or an approval envelope (not_a_coord_note)', () => {
    expect(authority.accept(cand(msgEnv()), coordCtx())).toEqual({ ok: false, reason: 'not_a_coord_note' })
    expect(authority.accept(cand(coordEnv()), coordCtx({ provider: 'claude' }))).toEqual({ ok: false, reason: 'not_a_coord_note' })
    expect(authority.accept(cand(coordEnv()), coordCtx({ sessionId: SID }))).toEqual({ ok: false, reason: 'not_a_coord_note' })
  })
  it('an unknown purpose is refused', () => {
    expect(authority.accept(cand(coordEnv()), coordCtx({ purpose: 'other' as never }))).toEqual({ ok: false, reason: 'purpose_unknown' })
  })
  it('the words, the turn id and a replay are checked as for any turn', () => {
    expect(authority.accept(cand(coordEnv()), coordCtx({ words: NOTE + '!' }))).toEqual({ ok: false, reason: 'words_changed' })
    expect(authority.accept(cand(coordEnv()), coordCtx({ turnId: 'cnOTHERturn0001' }))).toEqual({ ok: false, reason: 'turn_id_mismatch' })
    const env = coordEnv()
    expect(authority.accept(cand(env), coordCtx()).ok).toBe(true)
    expect(authority.accept(cand(env), coordCtx()).ok).toBe(false)
  })
  it('a COORD note proof is never a session\'s parked approval or ledger proof (recheck and review refuse it)', () => {
    const r = authority.accept(cand(coordEnv()), coordCtx())
    if (!r.ok) throw new Error(r.reason)
    expect(authority.recheck(r.proof, NOTE, manifestDigest([]))).toBe('coord_target_not_a_session')
    expect(authority.review(r.proof, { turnId: TURN, target: { provider: 'cos', sessionId: 'coord' } }).reason).toBe('coord_target_not_a_session')
    expect(authority.review(r.proof, { turnId: TURN, target: { provider: 'claude', sessionId: SID } }).reason).toBe('coord_target_not_a_session')
  })
  it('key state is read at consumption: a key revoked after signing, or a moved epoch, is refused', () => {
    const env = coordEnv()
    registry.revoke(phone.kid, 'test', SELF_DNS)
    expect(authority.accept(cand(env), coordCtx()).ok).toBe(false)
    build(0)
    const env2 = coordEnv()
    build(1)
    // The registry refuses the key itself once the epoch moved (key_epoch_stale), before the envelope's own epoch check.
    const r2 = authority.accept(cand(env2), coordCtx())
    expect(r2.ok).toBe(false)
    expect(r2.ok ? '' : r2.reason).toMatch(/^(key_)?epoch_stale$/)
  })
})

describe('the handoff store: one door for COORD notes, a cap per browser, single use', () => {
  const OWNER = 'a'.repeat(32), OTHER = 'b'.repeat(32)
  it('a session handoff can never name the COORD target or a coord-note scope', () => {
    const h = new WebKeySignHandoffs(() => clock)
    const turn = { bindingId: 'b-1', epoch: 1, targetKey: 'tk', clientTurnId: 'turn-web-key-0001' }
    expect(h.create({ words: 'hi', turn, packetSha256: null }, { provider: 'cos', sessionId: 'coord' })).toEqual({ ok: false, reason: 'scope_not_allowed' })
    expect(h.create({ words: 'hi', turn, packetSha256: null }, { provider: 'claude', sessionId: 'coord' })).toEqual({ ok: false, reason: 'scope_not_allowed' })
    expect(h.create({ words: 'hi', turn, packetSha256: null }, { provider: 'claude', sessionId: SID }, { kind: 'coord-note', coordinationId: null })).toEqual({ ok: false, reason: 'scope_not_allowed' })
  })
  it('creates a COORD note handoff on the COORD target with a fresh turn id', () => {
    const h = new WebKeySignHandoffs(() => clock)
    const c = h.createCoordNote(NOTE, 'coord-v-7.0.128', OWNER)
    expect(c.ok).toBe(true)
    if (!c.ok) return
    const claimed = h.claim(c.handoffId)
    expect(claimed.ok && claimed.handoff).toMatchObject({ provider: COORD_NOTE_TARGET.provider, sessionId: COORD_NOTE_TARGET.sessionId, bindingId: null, scope: COORD_SCOPE, packet: null, turn: { delivery: 'coord', clientTurnId: c.turnId } })
  })
  it(`caps open COORD note handoffs at ${WEB_KEY_COORD_HANDOFF_MAX_PER_OWNER} per signed-in browser`, () => {
    const h = new WebKeySignHandoffs(() => clock)
    for (let i = 0; i < WEB_KEY_COORD_HANDOFF_MAX_PER_OWNER; i++) {
      const c = h.createCoordNote(NOTE, null, OWNER); expect(c.ok).toBe(true)
      if (c.ok) h.claim(c.handoffId)   // claimed handoffs still count until used or expired
    }
    expect(h.createCoordNote(NOTE, null, OWNER)).toEqual({ ok: false, reason: 'handoff_cap_reached' })
    expect(h.createCoordNote(NOTE, null, OTHER).ok).toBe(true)
  })
  it('COORD notes have their own cap across browsers and never crowd out a session approval', () => {
    const h = new WebKeySignHandoffs(() => clock)
    for (let i = 0; i < WEB_KEY_COORD_HANDOFF_MAX_OPEN; i++) expect(h.createCoordNote(NOTE, null, (i.toString(16)).padStart(32, 'c')).ok).toBe(true)
    expect(h.createCoordNote(NOTE, null, 'd'.repeat(32))).toEqual({ ok: false, reason: 'handoff_cap_reached' })
    const turn = { bindingId: 'b-1', epoch: 1, targetKey: 'tk', clientTurnId: 'turn-web-key-0001' }
    for (let i = 0; i < WEB_KEY_HANDOFF_MAX_OPEN; i++) expect(h.create({ words: 'hi', turn, packetSha256: null }, { provider: 'claude', sessionId: SID }).ok).toBe(true)
  })
  it('refuses bad input: empty or long words, a bad coordination id, a bad owner', () => {
    const h = new WebKeySignHandoffs(() => clock)
    expect(h.createCoordNote('  ', null, OWNER)).toEqual({ ok: false, reason: 'invalid_request' })
    expect(h.createCoordNote('x'.repeat(8001), null, OWNER)).toEqual({ ok: false, reason: 'invalid_request' })
    expect(h.createCoordNote(NOTE, 'nope', OWNER)).toEqual({ ok: false, reason: 'invalid_request' })
    expect(h.createCoordNote(NOTE, null, 'owner')).toEqual({ ok: false, reason: 'invalid_request' })
  })
  it('a note handoff is usable once, only after it was claimed, and not after the store window', () => {
    let at = clock
    const h = new WebKeySignHandoffs(() => at)
    const c = h.createCoordNote(NOTE, null, OWNER)
    if (!c.ok) throw new Error('create')
    expect(h.peekCoordNote(c.turnId)).toEqual({ ok: false, reason: 'handoff_not_claimed' })
    expect(h.consumeCoordNote(c.turnId)).toBe(false)
    h.claim(c.handoffId)
    expect(h.peekCoordNote(c.turnId)).toEqual({ ok: true, words: NOTE, coordinationId: null })
    expect(h.consumeCoordNote(c.turnId)).toBe(true)
    expect(h.consumeCoordNote(c.turnId)).toBe(false)
    expect(h.peekCoordNote(c.turnId)).toEqual({ ok: false, reason: 'handoff_consumed' })
    const d = h.createCoordNote(NOTE, null, OWNER)
    if (!d.ok) throw new Error('create')
    h.claim(d.handoffId)
    at += WEB_KEY_HANDOFF_TTL_MS * 2 + 1
    expect(h.peekCoordNote(d.turnId).ok).toBe(false)
    expect(h.peekCoordNote('cnNOSUCHturn0001')).toEqual({ ok: false, reason: 'handoff_unknown' })
    expect(h.peekCoordNote(42)).toEqual({ ok: false, reason: 'handoff_unknown' })
  })
})

describe('the note text: one line, no hidden characters, never shaped like another entry', () => {
  it('refuses COORD entry and header shapes at the start', () => {
    for (const t of ['- 2026-12-06 10:00 CST Claude lead START', '* 2026-12-06 x', '1. 2026-12-06 x', '### 2026-12-06 10:00 CST: coord.py', '#', '**2026-12-06 10:00', '[2026-12-06 10:00] x', '2026-12-06 10:00 CST Claude lead']) {
      expect(validateCoordNoteText(t), t).toEqual({ ok: false, reason: 'text_looks_like_entry' })
    }
    // Review finding 6: no space after the dash, an en or em dash, a bullet, a full-width #, the month-name shape.
    for (const t of ['-2026-12-06 20:10 CST Claude lead', '– 2026-12-06 x', '— x', '• x', '＃ x', 'Dec 6, 20:10 CST Codex lane']) {
      expect(validateCoordNoteText(t), t).toEqual({ ok: false, reason: 'text_looks_like_entry' })
    }
    for (const t of ['-5 degrees outside', 'Release at 2026-12-07 if green', 're 7.0.128: hold', '#5 is fine']) expect(validateCoordNoteText(t).ok, t).toBe(true)
  })
  it('keeps the one-line, control-character and length checks; refuses bidi controls and zero-width characters', () => {
    expect(validateCoordNoteText('a\nb')).toEqual({ ok: false, reason: 'text_control_chars' })
    expect(validateCoordNoteText('x'.repeat(2001))).toEqual({ ok: false, reason: 'text_too_long' })
    for (const c of ['‮', '⁦', '​', '‏', '؜', '﻿']) expect(validateCoordNoteText('ok' + c + 'ok'), JSON.stringify(c)).toEqual({ ok: false, reason: 'text_control_chars' })
    expect(validateCoordNoteText('שלום, hold the install ✓').ok).toBe(true)
    // ZWNJ and ZWJ stay allowed (Persian and Indic text, emoji sequences); review finding 5.
    expect(validateCoordNoteText('می\u200cخواهم').ok).toBe(true)
    expect(validateCoordNoteText('ship it 👨\u200d💻').ok).toBe(true)
  })
  it('a phone-key line names the turn for audit, and a bad turn id cannot be written into it', () => {
    expect(coordNoteLine('2026-12-06 20:30 CST', NOTE, '7.0.128', coordNotePhoneKeyAuthor(TURN))).toBe(`- 2026-12-06 20:30 CST Miles via COS web (phone key, turn ${TURN}): re 7.0.128: ${NOTE}`)
    expect(() => coordNotePhoneKeyAuthor('bad turn)')).toThrow()
  })
  it('a note never drives steps or state in Coordination, so it cannot read as an approval or a finished build', () => {
    for (const head of [`Miles via COS web (phone key, turn ${TURN}): PUBLISHED, INSTALLED, START, END`, 'Miles via COS web (signed-in): MILESTONE ready, PASS']) {
      const m = coordMarkersOf({ kind: 'note', head, lease: undefined })
      expect([m.markers, m.step, m.opens, m.closes, m.milestone, m.stepOf]).toEqual([[], 0, false, false, false, null])
    }
  })
})
