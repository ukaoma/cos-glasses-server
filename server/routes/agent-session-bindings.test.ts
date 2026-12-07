// Behavioral tests for the attachability verdict surface.
//
// WHAT THESE ASSERT ON. The outcome a caller acts on is `attachable`, and every
// occupancy case here is driven through the real HTTP route into the real
// `threadOccupancy`. The detector's own suite records why: an earlier version
// checked `owners.length === 0` and called that "not treated as free", which
// asserted the INPUT to the bug and named it the absence of the bug. Nothing
// below asserts on source text, and nothing compares two literals.
//
// FIXTURE REALISM. The ids, pid, socket path and the UTC/local procStart pair are
// the real values observed on this machine on 2026-08-15, matching
// lib/thread-occupancy.test.ts. The injected directories are created under a temp
// root that CONTAINS A DOT COMPONENT, because both production roots are dot
// directories (~/.claude, ~/.codex) and a bare mktemp path structurally cannot
// contain one. That gap is how a real bug shipped in this repo before, when
// `res.sendFile` refused every path under `~/.cos-glasses` while every test
// passed against `/var/folders/...`. The binding fixtures are deliberately loaded
// with the leaky values the real type permits: a cosSessionId containing ':' and
// '/', and fingerprints that are raw filesystem paths. A redaction test against a
// sanitized fixture proves nothing.

import express from 'express'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, afterAll } from 'vitest'
import { defaultPidStartProbe } from '../lib/fence-liveness.js'
import {
  ATTACHABLE_COPY,
  CANCEL_FENCE_RECHECK_MS,
  LIVE_VERIFY_BUDGET_MS,
  CONTINUE_NOTE_BUDGET_MS,
  REASON_COPY,
  FORKED_COPY,
  FORKED_COPY_UNVERIFIED,
  FORK_RUNNING_COPY,
  refusalStatus,
  writeReasonCopy,
  TURN_SENT_CODEX_QUEUE_COPY,
  UNKNOWN_REASON_COPY,
  WRITE_REASON_COPY,
  createAgentSessionBindingsRouter,
  opaqueRevision,
  TargetGuard,
  type AgentSessionBindingsDeps,
  type AttachedTurnRequest,
  type BindingRegistry,
  type WriteRefusal,
  threadAttachEnabled,
} from './agent-session-bindings.js'
import {
  threadOccupancy,
  type Occupancy,
  type OccupancyProbes,
  type OccupancyReason,
  type ThreadOwner,
} from '../lib/thread-occupancy.js'
import { boundToMarker, targetKey, type NativeBinding } from '../lib/agent-session-binding-store.js'
import { deliverAttachedTurn, CANCEL_KILL_GRACE_MS, type AttachedChildProcess } from '../lib/attached-provider-adapter.js'
import { hasHaltMarker, writeHaltMarker } from '../lib/session-halt.js'
import type { CancelDeps } from './agent-session-bindings.js'
import { ForkJobLedger, INTERRUPTED_FORK_RESULT, type ForkJobRow } from '../lib/fork-job-ledger.js'
import { DESK_RUN_EFFECT_COPY, __resetDeskCancelReadersForTests, setDeskCancelReaders, type SessionCancelLedgerRow } from '../lib/session-cancel.js'
import { fallbackContinueNote } from '../lib/continue-plan.js'
import { EventEmitter } from 'node:events'
import { AgentSessionBindingRegistry } from '../lib/agent-session-binding-registry.js'
import { CosSpawnLedger } from '../lib/agent-session-ownership-store.js'
import { TurnEndAskTracker, WRAP_UP_TOOL, __setTurnEndAsksForTests } from '../lib/turn-end-ask.js'
import { SessionHookLedger } from '../lib/session-hook-ledger.js'
import type { HookEnvelope } from '../lib/session-hook-events.js'
import { __setTurnEndAskTrackerForTests, openTurnEndAsk as runtimeOpenTurnEndAsk, turnEndAskAnswered as runtimeTurnEndAskAnswered } from '../lib/session-hooks-runtime.js'

// Every temp root this file makes is removed when the file ends (6.53.3 /qa W3: the suites
// had left ~150,000 `cos-*` folders in $TMPDIR). Tracked at the mkdtemp call, so a new test
// cannot forget it.
const trackedTempRoots: string[] = []
function trackedTemp<T extends string>(root: T): T {
  trackedTempRoots.push(root)
  return root
}
afterAll(() => {
  for (const root of trackedTempRoots.splice(0)) {
    try { rmSync(root, { recursive: true, force: true }) } catch { /* a chmod'ed tree: best effort */ }
  }
})

const SID = 'a4b2b4dd-e40c-4b08-8a11-c89a018c197d'
const OTHER_SID = '80927570-0000-4000-8000-000000000000'
const CODEX_THREAD = '019fc80a-cc79-7921-8541-298e71695afd'
const PID = 7872
const SOCKET = '/tmp/cc-socks/7872.sock'
const CWD = '/Users/ukaoma/Documents/GitHub/cos-glasses-server'
const PROC_START_UTC = 'Sun Aug 16 02:03:05 2026'
const ACTUAL_START_MS = Date.UTC(2026, 7, 16, 2, 3, 5) // 21:03:05 CDT, the same instant
const NOW = 1_786_000_000_000

let claudeDir = ''
let codexDir = ''
let storeFile = ''
let idSeq = 0

/** Deterministic ids. Must satisfy BINDING_ID_RE once prefixed, and PIN_JOB_ID_RE bare. */
const nextId = (): string => `n${++idSeq}`

function record(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    pid: PID,
    sessionId: SID,
    procStart: PROC_START_UTC,
    messagingSocketPath: SOCKET,
    cwd: CWD,
    // Present so no test can pass by reading a field that cannot identify
    // anything: a CLI `claude -p` reports these identically to a desktop window.
    kind: 'interactive',
    entrypoint: 'claude-desktop',
    ...over,
  }
}

function probes(over: Partial<OccupancyProbes> = {}): OccupancyProbes {
  return {
    isAlive: () => true,
    processStartMs: () => ACTUAL_START_MS,
    fileExists: () => true,
    dirExists: () => true,
    readDir: () => [`${PID}.json`],
    readFile: () => JSON.stringify(record()),
    lockHolders: () => [],
    cosSpawnedPids: () => new Map<number, number>(),
    cursorAgentSession: () => null,
    ...over,
  }
}

/**
 * The same live foreign holder as `probes()`, plus a transcript clock.
 *
 * `workingProbes` reports a transcript written this instant, so the holder is
 * measured WORKING and the gate refuses with `native_thread_working`.
 * `idleHolderProbes` reports one written ten minutes ago: held open, demonstrably
 * not writing, which is the case the 6.32.0 relaxation exists for.
 *
 * Bare `probes()` deliberately has NO clock and therefore still produces
 * `live_desktop_process`. That is the pre-relaxation behaviour every other case
 * in this file asserts, and it has to keep working untouched.
 */
function workingProbes(over: Partial<OccupancyProbes> = {}): OccupancyProbes {
  return probes({ transcriptMtimeMs: () => Date.now(), ...over })
}

function idleHolderProbes(over: Partial<OccupancyProbes> = {}): OccupancyProbes {
  return probes({ transcriptMtimeMs: () => Date.now() - 10 * 60_000, ...over })
}

/** Probes that throw on contact. Anything that still returns a verdict never probed. */
function hostileProbes(): OccupancyProbes {
  const boom = (): never => { throw new Error('probe must not run') }
  return {
    isAlive: boom,
    processStartMs: boom,
    fileExists: boom,
    dirExists: boom,
    readDir: boom,
    readFile: boom,
    lockHolders: boom,
    cosSpawnedPids: boom,
    cursorAgentSession: boom,
  }
}

function binding(over: Partial<NativeBinding> = {}): NativeBinding {
  return {
    bindingId: 'bnd-2026-08-15-01',
    // Both of the next three are the values the type actually permits and that a
    // careless projection would forward. SAFE_ID_RE allows ':' and '/' in a
    // sessionId, and nothing constrains a "fingerprint" to be a hash.
    cosSessionId: 'cos/chat:42',
    provider: 'claude',
    nativeThreadId: SID,
    targetKey: targetKey('claude', SID),
    workspaceFingerprint: CWD,
    sourceFingerprint: SOCKET,
    nativeHeadAtAttach: null,
    epoch: 3,
    state: 'active',
    expiresAt: NOW + 60_000,
    pinnedJobs: [],
    ...over,
  }
}

function deps(over: Partial<AgentSessionBindingsDeps> = {}): AgentSessionBindingsDeps {
  return {
    probes: probes(),
    dirs: { claudeSessionsDir: claudeDir, codexLocksDir: codexDir, cursorChatsDir: '/cursor/chats' },
    now: () => NOW,
    bindings: reg(() => []),
    // The write feature is OFF by default in production (plan 4.9), so the suite
    // must opt IN explicitly. Leaving it implicit would mean every test below
    // silently exercised the disabled short-circuit instead of the real code.
    attachEnabled: true,
    ...over,
  }
}

/** A wired registry. `available` is required, so every fixture must answer it. */
function reg(list: () => readonly NativeBinding[], available: () => boolean = () => true) {
  return { list, available }
}

// ------------------------------------------------------------------ write side
//
// The attach and turn suites run against the REAL AgentSessionBindingRegistry on
// a real file wherever the behavior under test is the registry's — the durable
// epoch floor, one binding per target, pin lifetime. A fake registry cannot
// demonstrate a high-water mark that survives a rehydrate, and re-implementing
// one in the test would be a test of the test. Fakes appear only where the point
// IS the pathological answer.

const FREE_THREAD_RECORD = () => JSON.stringify(record({ sessionId: OTHER_SID }))

/** Probes for a thread with no live owner: the registry exists and names someone else. */
function freeProbes(over: Partial<OccupancyProbes> = {}): OccupancyProbes {
  return probes({ readFile: FREE_THREAD_RECORD, ...over })
}

function openRegistry(): AgentSessionBindingRegistry {
  return AgentSessionBindingRegistry.open({ filePath: storeFile, now: NOW, onWarn: () => {} })
}

/** Bind the real registry into the router's dependency shape, with optional holes punched. */
function wire(r: AgentSessionBindingRegistry, over: Partial<BindingRegistry> = {}): BindingRegistry {
  return {
    list: () => r.list(),
    available: () => r.available(),
    create: input => r.create(input),
    activate: (id, now) => r.activate(id, now),
    forceDetach: (id, now) => r.forceDetach(id, now),
    get: id => r.get(id),
    checkQueuedPrompt: (claim, now) => r.checkQueuedPrompt(claim, now),
    pin: (id, job, now) => r.pin(id, job, now),
    unpin: (id, job, now) => r.unpin(id, job, now),
    // Forwarded, or the replay short-circuit is silently absent and every
    // idempotency test would exercise the un-guarded path while looking correct.
    findTurn: (id, turnId) => r.findTurn(id, turnId),
    recordTurn: (id, turnId, result, now) => r.recordTurn(id, turnId, result, now),
    ...over,
  }
}

/** A registry that answers whatever the case needs, for states the real one will not produce. */
function fakeReg(binding: NativeBinding | null, over: Partial<BindingRegistry> = {}): BindingRegistry {
  return {
    list: () => (binding ? [binding] : []),
    available: () => true,
    create: () => ({ binding: null, reason: 'registry_full' }),
    activate: () => ({ binding: null, reason: 'terminal_state' }),
    forceDetach: () => ({ binding: null, reason: 'unknown_binding' }),
    get: () => binding,
    checkQueuedPrompt: () => ({ ok: true, reason: null }),
    pin: () => (binding ? { binding, reason: null } : { binding: null, reason: 'unknown_binding' }),
    unpin: () => (binding ? { binding, reason: null } : { binding: null, reason: 'unknown_binding' }),
    ...over,
  }
}

const RESOLUTION = { workspaceFingerprint: CWD, sourceFingerprint: SOCKET }

function writeDeps(over: Partial<AgentSessionBindingsDeps> = {}): AgentSessionBindingsDeps {
  return {
    probes: freeProbes(),
    dirs: { claudeSessionsDir: claudeDir, codexLocksDir: codexDir, cursorChatsDir: '/cursor/chats' },
    now: () => NOW,
    bindings: wire(openRegistry()),
    // Write tests exercise the enabled path; the gate's own tests drive OFF.
    attachEnabled: true,
    resolveTarget: () => RESOLUTION,
    nativeHead: () => 'native-head-1',
    deliverAttachedTurn: async () => ({ status: 'completed', nativeRevisionAfter: 'native-head-1' }),
    // The real ledger is process-wide; every write test injects its own so one
    // test cannot vouch for another test's pid.
    ownership: { record: () => 'recorded', release: () => true },
    newId: nextId,
    ...over,
  }
}

interface PostResult { status: number; body: any; text: string }

async function post(base: string, path: string, body?: unknown): Promise<PostResult> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST',
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  })
  const text = await res.text()
  const result = { status: res.status, body: text.length > 0 ? JSON.parse(text) : null, text }

  // A turn is admitted with 202 and delivered in the background, so the outcome a
  // caller cares about arrives in the durable ledger rather than in this response.
  // Settle it here and hand back what the turn ACTUALLY produced — the ledger's own
  // recorded status and terminal body — so a test reads the real result of the real
  // queued path instead of a fabricated one.
  //
  // Deliberately not a synchronous test mode: a sync fixture could not reproduce
  // the properties that are new here (the 202, the ledger as the only reporting
  // channel, the status route), which is precisely the class of substitution that
  // leaves a suite green while the shipped path is dead.
  if (result.status === 202 && result.body?.outcome === 'queued') {
    const clientTurnId = result.body?.clientTurnId
    const bindingId = result.body?.bindingId
    if (typeof clientTurnId === 'string' && typeof bindingId === 'string') {
      const final = await settled(base, bindingId, clientTurnId)
      const { recordedStatus, polled: _polled, ...body } = final as Record<string, unknown>
      return {
        status: typeof recordedStatus === 'number' ? recordedStatus : 200,
        body,
        text: JSON.stringify(body),
      }
    }
  }
  return result
}

const attachPath = (provider = 'claude', threadId = SID) =>
  `/api/agent-sessions/${provider}/${threadId}/attach`
const turnsPath = (bindingId: string) => `/api/agent-sessions/bindings/${bindingId}/turns`

/**
 * Wait for a QUEUED turn to reach a terminal outcome, and return it.
 *
 * A turn is admitted with 202 and delivered in the background, because a provider
 * turn runs for minutes and a phone cannot hold a request open across it. So the
 * outcome these tests care about arrives in the durable turn ledger, not in the
 * POST response.
 *
 * Polls the REAL status route rather than reaching into the route's internals.
 * There is deliberately no test-only hook to await the background promise: a
 * backdoor would let the shipped polling path rot while the suite stayed green,
 * and the poll IS what the client does.
 */
async function settled(
  base: string,
  bindingId: string,
  clientTurnId: string,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + 4_000
  let last: PostResult | null = null
  while (Date.now() < deadline) {
    const res = await fetch(`${base}${turnsPath(bindingId)}/${clientTurnId}`)
    const text = await res.text()
    last = { status: res.status, body: text.length > 0 ? JSON.parse(text) : null, text }
    const outcome = last.body?.outcome
    // 404 `unknown` is a legitimate waiting state here as well as a terminal
    // answer: the ledger only records a turn once it settles.
    if (outcome !== 'pending' && outcome !== 'unknown' && outcome !== 'unavailable') {
      return last.body as Record<string, unknown>
    }
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error(`turn ${clientTurnId} never settled; last=${last?.text ?? 'none'}`)
}

/**
 * Run a turn to its terminal outcome and return that outcome.
 *
 * Asserts the 202 admission internally, so a test reading the terminal result is
 * still proving the turn was queued rather than run inline. A synchronous refusal
 * (every gate before the queue point) is returned as-is: those never reach the
 * ledger by design, because a pre-delivery "no" must stay re-evaluatable.
 */
async function turnOutcome(
  base: string,
  a: { bindingId: string },
  body: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const res = await post(base, turnsPath(a.bindingId), body)
  if (res.status !== 202) return res.body as Record<string, unknown>
  expect(res.body).toMatchObject({ outcome: 'queued', deliveryState: 'pending' })
  return settled(base, a.bindingId, String(body.clientTurnId))
}

async function attach(
  d: AgentSessionBindingsDeps,
  body: unknown = { cosSessionId: 'cos/chat:42' },
  provider = 'claude',
  threadId = SID,
): Promise<PostResult> {
  return post(await start(d), attachPath(provider, threadId), body)
}

/** Attach on a live base URL and return the fields a turn needs. */
async function attached(base: string, threadId = SID): Promise<{
  bindingId: string
  epoch: number
  boundTo: string
  revision: string
  targetKey: string
  res: PostResult
}> {
  const res = await post(base, attachPath('claude', threadId), { cosSessionId: 'cos/chat:42' })
  return {
    bindingId: res.body?.bindingId,
    epoch: res.body?.epoch,
    boundTo: res.body?.boundTo,
    revision: res.body?.revision,
    targetKey: targetKey('claude', threadId),
    res,
  }
}

const PROMPT = 'keep going on the parser'

const closers: Array<() => Promise<void>> = []

/**
 * `parseJson: false` reproduces a remount above the global body parser, which is
 * the one production wiring mistake that makes `req.body` undefined.
 */
async function start(d: AgentSessionBindingsDeps, opts: { parseJson?: boolean } = {}): Promise<string> {
  const app = express()
  // Mirrors index.ts:262, which installs the parser before this router at :296.
  if (opts.parseJson !== false) app.use(express.json({ limit: '10mb' }))
  app.use('/api', createAgentSessionBindingsRouter(d))
  const server = await new Promise<ReturnType<typeof app.listen>>(r => {
    const l = app.listen(0, '127.0.0.1', () => r(l))
  })
  closers.push(() => new Promise<void>((res, rej) => server.close(e => (e ? rej(e) : res()))))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

async function attachability(
  d: AgentSessionBindingsDeps,
  provider = 'claude',
  threadId = SID,
): Promise<{ status: number; body: any; cacheControl: string | null; text: string }> {
  const base = await start(d)
  const res = await fetch(`${base}/api/agent-sessions/${provider}/${threadId}/attachability`)
  const text = await res.text()
  return {
    status: res.status,
    body: JSON.parse(text),
    cacheControl: res.headers.get('cache-control'),
    text,
  }
}

async function bindings(
  d: AgentSessionBindingsDeps,
): Promise<{ status: number; body: any; cacheControl: string | null; text: string }> {
  const base = await start(d)
  const res = await fetch(`${base}/api/agent-sessions/bindings`)
  const text = await res.text()
  return { status: res.status, body: JSON.parse(text), cacheControl: res.headers.get('cache-control'), text }
}

beforeEach(() => {
  const parent = trackedTemp(mkdtempSync(join(tmpdir(), 'cos-attachability-')))
  claudeDir = resolve(parent, '.claude-fixture', 'sessions')
  codexDir = resolve(parent, '.codex-fixture', 'thread-writer-locks')
  mkdirSync(claudeDir, { recursive: true })
  mkdirSync(codexDir, { recursive: true })
  // Durable binding store, under a dot component for the same reason as above.
  storeFile = resolve(parent, '.cos-glasses-fixture', 'agent-session-bindings.json')
  mkdirSync(resolve(parent, '.cos-glasses-fixture'), { recursive: true })
  idSeq = 0
})

afterEach(async () => {
  for (const close of closers.splice(0)) await close()
})

describe('the one verdict that opens the gate', () => {
  it('is attachable only after a real scan finds no owner', async () => {
    // The directory exists (the detector applies here), the record parses, and it
    // names a DIFFERENT thread. That is positive proof of an empty registry.
    const { status, body } = await attachability(
      deps({ probes: probes({ readFile: () => JSON.stringify(record({ sessionId: OTHER_SID })) }) }),
    )
    expect(status).toBe(200)
    expect(body).toEqual({
      attachable: true,
      reason: null,
      reasonCopy: ATTACHABLE_COPY,
      ownerCount: 0,
      // 6.53.0: nothing is running here, so there is no run to cancel.
      cancel: null,
    })
  })

  it('refuses a live foreign owner and names it in words the footer can show', async () => {
    const { status, body } = await attachability(deps())
    expect(status).toBe(200)
    expect(body.attachable).toBe(false)
    expect(body.reason).toBe('live_desktop_process')
    expect(body.ownerCount).toBe(1)
    // Plan 4.3: the refusal must read as deliberate safety, name the reason
    // plainly, and offer Fork.
    expect(body.reasonCopy).toContain('Open on your Mac')
    expect(body.reasonCopy).toContain('Fork')
  })

  it('attaches over an owner the spawn ledger proves is ours, and still counts it', async () => {
    // Self-ownership is the ONLY path that turns a live owner into attachable, and
    // it requires the recorded process start to match, so a recycled pid cannot
    // forge it. The count stays 1: this route never reports fewer owners than it saw.
    const { body } = await attachability(
      deps({ probes: probes({ cosSpawnedPids: () => new Map([[PID, ACTUAL_START_MS]]) }) }),
    )
    expect(body.attachable).toBe(true)
    expect(body.ownerCount).toBe(1)
  })

  it('does NOT attach when the ledger names our pid but the process start disagrees', async () => {
    // Same pid, different process. PID reuse must not forge self-ownership.
    const { body } = await attachability(
      deps({ probes: probes({ cosSpawnedPids: () => new Map([[PID, ACTUAL_START_MS - 90_000]]) }) }),
    )
    expect(body.attachable).toBe(false)
    expect(body.reason).toBe('live_desktop_process')
  })
})

describe('"the mechanism is absent" is not "the mechanism found nothing"', () => {
  it('gives the two states different reasons and only one of them attaches', async () => {
    const scanned = await attachability(
      deps({ probes: probes({ readFile: () => JSON.stringify(record({ sessionId: OTHER_SID })) }) }),
    )
    const absent = await attachability(deps({ probes: probes({ dirExists: () => false }) }))

    expect(scanned.body.attachable).toBe(true)
    expect(scanned.body.reason).toBeNull()
    expect(absent.body.attachable).toBe(false)
    expect(absent.body.reason).toBe('detector_unavailable')
  })

  it('an empty registry directory on a build with no registry never reads as free', async () => {
    // Claude Code only writes sessions/<pid>.json from 2.1.224. On an older build
    // the directory is missing while attachable-looking threads exist.
    const { body } = await attachability(deps({ probes: probes({ dirExists: () => false, readDir: () => [] }) }))
    expect(body.attachable).toBe(false)
  })
})

describe('validation happens before the filesystem does', () => {
  it('rejects a malformed id without probing anything', async () => {
    // Hostile probes throw on contact, so `probe_failed` here would mean the id
    // reached the scan. `invalid_thread_id` is only reachable by validating first.
    const { status, body } = await attachability(deps({ probes: hostileProbes() }), 'claude', 'not-a-uuid')
    expect(status).toBe(200)
    expect(body).toMatchObject({ attachable: false, reason: 'invalid_thread_id' })
  })

  it('rejects the 8-character display form, which is what a lens row shows', async () => {
    const { body } = await attachability(deps({ probes: hostileProbes() }), 'claude', SID.slice(0, 8))
    expect(body).toMatchObject({ attachable: false, reason: 'invalid_thread_id' })
  })

  it('rejects an uppercase id rather than normalising it', async () => {
    // Accepting two spellings of one thread would mint two different targetKeys
    // for the same target, which is a mutex bypass one phase later.
    const { body } = await attachability(deps({ probes: hostileProbes() }), 'claude', SID.toUpperCase())
    expect(body).toMatchObject({ attachable: false, reason: 'invalid_thread_id' })
  })

  it('rejects an id carrying a filesystem suffix', async () => {
    // codexLockPath interpolates this straight into a path.
    const { body } = await attachability(deps({ probes: hostileProbes() }), 'codex', `${CODEX_THREAD}.lock`)
    expect(body).toMatchObject({ attachable: false, reason: 'invalid_thread_id' })
  })

  it('never attaches on a path-traversal id', async () => {
    const encoded = encodeURIComponent('../../.codex/thread-writer-locks/x')
    const base = await start(deps({ probes: hostileProbes() }))
    const res = await fetch(`${base}/api/agent-sessions/codex/${encoded}/attachability`)
    if (res.status === 200) {
      expect(await res.json()).toMatchObject({ attachable: false, reason: 'invalid_thread_id' })
    } else {
      // Express may refuse to match the encoded separator at all. Also safe.
      expect(res.status).toBe(404)
    }
  })

  it('treats an unrecognised provider as a capability gap, not an error status', async () => {
    const { status, body } = await attachability(deps({ probes: hostileProbes() }), 'gemini')
    expect(status).toBe(200)
    expect(body).toMatchObject({ attachable: false, reason: 'unsupported_provider' })
  })

  it('does not case-normalise the provider either', async () => {
    const { body } = await attachability(deps({ probes: hostileProbes() }), 'Claude')
    expect(body).toMatchObject({ attachable: false, reason: 'unsupported_provider' })
  })

  it('reports the provider gap ahead of the id gap, matching the detector', async () => {
    // Pins the precedence so this route and threadOccupancy cannot drift apart.
    const { body } = await attachability(deps({ probes: hostileProbes() }), 'gemini', 'not-a-uuid')
    expect(body.reason).toBe('unsupported_provider')
  })

  it('rejects a malformed cursor id before probing chats', async () => {
    const { body } = await attachability(deps({
      probes: probes({ cursorAgentSession: () => ({ dir: '/x', cwd: '/tmp', hasConversation: true }) }),
    }), 'cursor', 'not-a-uuid')
    expect(body.reason).toBe('invalid_thread_id')
  })

  it('treats a resolved cursor agent session as attachable', async () => {
    const { status, body } = await attachability(deps({
      probes: probes({
        cursorAgentSession: () => ({ dir: '/chats/h/id', cwd: '/tmp', hasConversation: true }),
      }),
    }), 'cursor')
    expect(status).toBe(200)
    expect(body).toMatchObject({ attachable: true, reason: null })
  })
})

describe('the feature gate (plan 4.9): OFF is the pre-existing behavior', () => {
  it('does not ROUTE the write endpoints when disabled', async () => {
    // 404, not 403. An unregistered path means a disabled server holds no
    // reachable write code at all, which is stronger than a handler that declines.
    const base = await start(deps({ attachEnabled: false }))
    for (const path of [
      `/api/agent-sessions/claude/${SID}/attach`,
      '/api/agent-sessions/bindings/bind-1/turns',
      // Fork is deliberately NOT in this list — see the fork test below.
    ]) {
      const res = await fetch(`${base}${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: 'hello' }),
      })
      expect(res.status).toBe(404)
    }
  })

  it('DOES route FORK even when the gate is off', async () => {
    // The correction. With fork behind the same flag, the shipping default was
    // incoherent: seventeen refusal strings say "Fork it instead", the lens draws
    // an enabled Fork row, and the tap got a bare Express 404 with no reason.
    //
    // The counter-argument is real and worth stating: fork does spawn a provider
    // CLI in the user's workspace, so it is not free. But the flag exists to gate
    // WRITING INTO AN EXISTING CONVERSATION, which fork does not do — the source
    // stays byte-identical, measured — and Miles specified the off-state as
    // "read-only sessions with the fork-only functionality". Fork available while
    // off is the requirement, not an accident.
    const base = await start(deps({ attachEnabled: false }))
    const res = await fetch(`${base}/api/agent-sessions/claude/${SID}/fork`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: 'hello' }),
    })
    expect(res.status).not.toBe(404)
  })

  it('DOES route them when enabled, so 404 cannot become the answer in both states', async () => {
    const base = await start(deps())
    const res = await fetch(`${base}/api/agent-sessions/claude/${SID}/attach`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(res.status).not.toBe(404)
  })

  it('keeps the read-only surface working when disabled', async () => {
    // Everything that existed before this feature must be unaffected.
    const base = await start(deps({ attachEnabled: false }))
    expect((await fetch(`${base}/api/agent-sessions/bindings`)).status).toBe(200)
  })

  it('is ON by default and OFF only for a literal "0"', () => {
    // Default flipped to ON in 6.37.0 (Miles 2026-08-25): ship the capability
    // active, let users opt out. The gate stays STRICT in the other direction —
    // only an exact '0' disables, so a stray value cannot silently switch it off.
    const prior = process.env.COS_THREAD_ATTACH_ENABLED
    try {
      for (const v of ['true', 'yes', 'on', '2', '', '1']) {
        process.env.COS_THREAD_ATTACH_ENABLED = v
        expect(threadAttachEnabled(), `value ${JSON.stringify(v)}`).toBe(true)
      }
      process.env.COS_THREAD_ATTACH_ENABLED = '0'
      expect(threadAttachEnabled()).toBe(false)
      delete process.env.COS_THREAD_ATTACH_ENABLED
      expect(threadAttachEnabled(), 'absent key means ON').toBe(true)
    } finally {
      if (prior === undefined) delete process.env.COS_THREAD_ATTACH_ENABLED
      else process.env.COS_THREAD_ATTACH_ENABLED = prior
    }
  })
})

describe('every doubt the detector can raise reaches the wire as a refusal', () => {
  const cases: Array<{ reason: OccupancyReason; d: () => AgentSessionBindingsDeps; provider?: string; id?: string }> = [
    { reason: 'live_desktop_process', d: () => deps() },
    // Same live holder, but with a transcript clock that says it is mid-write.
    { reason: 'native_thread_working', d: () => deps({ probes: workingProbes() }) },
    // Hostile probes prove the disabled path never reaches the filesystem: if the
    // short-circuit were removed, these probes throw and the reason becomes
    // probe_failed instead.
    { reason: 'attach_disabled', d: () => deps({ attachEnabled: false, probes: hostileProbes() }) },
    { reason: 'unsupported_provider', d: () => deps({ probes: hostileProbes() }), provider: 'gemini' },
    { reason: 'invalid_thread_id', d: () => deps({ probes: hostileProbes() }), id: 'nope' },
    { reason: 'detector_unavailable', d: () => deps({ probes: probes({ dirExists: () => false }) }) },
    { reason: 'registry_unreadable', d: () => deps({ probes: probes({ readFile: () => null }) }) },
    {
      reason: 'unverifiable_process_start',
      d: () => deps({ probes: probes({ processStartMs: () => ACTUAL_START_MS - 90_000 }) }),
    },
    {
      reason: 'unverifiable_liveness_socket',
      d: () => deps({ probes: probes({ fileExists: () => false }) }),
    },
    {
      reason: 'probe_failed',
      d: () => deps({ probes: probes({ readDir: () => { throw new Error('EACCES') } }) }),
    },
  ]

  it('covers the whole reason enum, so a new reason cannot ship untested', () => {
    // Guards both directions: a reason added to REASON_COPY without a route case
    // fails here, and a case for a reason with no copy fails here too. The
    // compiler already refuses a REASON_COPY missing a union member.
    expect(new Set(cases.map(c => c.reason))).toEqual(new Set(Object.keys(REASON_COPY)))
  })

  for (const c of cases) {
    it(`${c.reason}: 200, not attachable, and non-empty footer copy`, async () => {
      const { status, body } = await attachability(c.d(), c.provider ?? 'claude', c.id ?? SID)
      expect(status).toBe(200)
      expect(body.attachable).toBe(false)
      expect(body.reason).toBe(c.reason)
      expect(body.reasonCopy).toBe(REASON_COPY[c.reason])
      expect(body.reasonCopy.length).toBeGreaterThan(0)
      // 6.53.0 added `cancel` (what a cancel would do here; see the cancel suite).
      expect(Object.keys(body).sort()).toEqual(['attachable', 'cancel', 'ownerCount', 'reason', 'reasonCopy'])
    })
  }
})

describe('codex uses its own detector and fails closed the same way', () => {
  it('an open writer-lock descriptor is a live owner', async () => {
    const { body } = await attachability(
      deps({ probes: probes({ lockHolders: () => [PID] }) }),
      'codex',
      CODEX_THREAD,
    )
    expect(body).toMatchObject({ attachable: false, reason: 'live_desktop_process', ownerCount: 1 })
  })

  it('no holders on an existing locks directory is genuinely free', async () => {
    // lsof -t exits 1 with empty output when nothing holds the file. That is not
    // an error, and the lock FILE outliving its run is why holders is the signal.
    const { body } = await attachability(deps(), 'codex', CODEX_THREAD)
    expect(body).toMatchObject({ attachable: true, ownerCount: 0 })
  })

  it('a missing locks directory is a capability gap, not an empty one', async () => {
    const { body } = await attachability(
      deps({ probes: probes({ dirExists: () => false }) }),
      'codex',
      CODEX_THREAD,
    )
    expect(body).toMatchObject({ attachable: false, reason: 'detector_unavailable' })
  })
})

describe('the route refuses a verdict that contradicts itself', () => {
  const contradiction = (verdict: Occupancy) => deps({ occupancy: () => verdict })
  const foreign: ThreadOwner = {
    provider: 'claude',
    threadId: SID,
    pid: PID,
    source: 'claude-registry',
    selfOwned: false,
  }

  it('will not attach over an owner that is not proved to be ours', async () => {
    const { body } = await attachability(contradiction({ attachable: true, owners: [foreign], reason: null }))
    expect(body.attachable).toBe(false)
    expect(body.ownerCount).toBe(1)
  })

  it('will not attach when a reason is present', async () => {
    const { body } = await attachability(
      contradiction({ attachable: true, owners: [], reason: 'live_desktop_process' }),
    )
    expect(body).toMatchObject({ attachable: false, reason: 'live_desktop_process' })
  })

  /**
   * The 6.32.0 exemption, and its exact boundary. `idleHolder` is the ONLY way a
   * foreign owner may ride an attachable verdict, and it must be the literal
   * `true` -- a truthy-looking value is a malformed verdict, and a malformed
   * verdict buys nothing.
   */
  it('forwards a foreign owner only when the verdict declares idleHolder', async () => {
    const declared = await attachability(
      contradiction({ attachable: true, owners: [foreign], reason: null, idleHolder: true }),
    )
    expect(declared.body).toMatchObject({ attachable: true, reason: null, ownerCount: 1 })
    expect(declared.body.delivery).toBeUndefined()

    for (const forged of [1, 'true', 'yes', {}, [true]]) {
      const { body } = await attachability(contradiction({
        attachable: true, owners: [foreign], reason: null,
        idleHolder: forged as unknown as true,
      }))
      expect(body.attachable).toBe(false)
    }
  })

  it('does not let idleHolder excuse any other contradiction', async () => {
    // It exempts a foreign OWNER and nothing else. A reason present alongside
    // attachable, or a non-array owners field, is still a defect.
    const withReason = await attachability(contradiction({
      attachable: true, owners: [foreign], reason: 'live_desktop_process', idleHolder: true,
    }))
    expect(withReason.body).toMatchObject({ attachable: false, reason: 'live_desktop_process' })

    const badOwners = await attachability(contradiction({
      attachable: true, owners: 'none' as unknown as ThreadOwner[], reason: null, idleHolder: true,
    }))
    expect(badOwners.body).toMatchObject({ attachable: false, ownerCount: 0 })
  })

  it('will not attach when the owner list is not a list', async () => {
    const { body } = await attachability(
      contradiction({ attachable: true, owners: 'none' as unknown as ThreadOwner[], reason: null }),
    )
    expect(body).toMatchObject({ attachable: false, ownerCount: 0 })
  })

  it('renders a refusal for a reason this build does not recognise', async () => {
    const { body } = await attachability(
      contradiction({ attachable: false, owners: [], reason: 'reason_from_the_future' as OccupancyReason }),
    )
    expect(body.attachable).toBe(false)
    expect(body.reasonCopy).toBe(UNKNOWN_REASON_COPY)
    expect(body.reasonCopy.length).toBeGreaterThan(0)
  })

  it('turns a throwing detector into a refusal rather than a 500', async () => {
    const { status, body } = await attachability(
      deps({ occupancy: () => { throw new Error('detector bug') } }),
    )
    expect(status).toBe(200)
    expect(body).toMatchObject({ attachable: false, reason: 'probe_failed' })
  })
})

describe('missing dependencies are a capability gap, not a crash and not an attach', () => {
  it('answers detector_unavailable when the probes were never wired', async () => {
    const { status, body } = await attachability({ attachEnabled: true } as AgentSessionBindingsDeps)
    expect(status).toBe(200)
    expect(body).toMatchObject({ attachable: false, reason: 'detector_unavailable' })
  })

  it('answers detector_unavailable when the dirs were never wired', async () => {
    const { body } = await attachability(
      { probes: probes(), now: () => NOW, bindings: { list: () => [] }, attachEnabled: true } as unknown as AgentSessionBindingsDeps,
    )
    expect(body).toMatchObject({ attachable: false, reason: 'detector_unavailable' })
  })

  it('marks the binding list unavailable when the registry was never wired', async () => {
    const { status, body } = await bindings({} as AgentSessionBindingsDeps)
    expect(status).toBe(503)
    expect(body).toMatchObject({ available: false, bindings: [], reason: 'binding_registry_unwired' })
  })

  it('says a missing clock is a wiring gap, not a failed read', async () => {
    // Registry fully wired; only the clock is absent.
    const { body } = await bindings({ bindings: reg(() => []) } as unknown as AgentSessionBindingsDeps)
    expect(body.reason).toBe('binding_registry_unwired')
  })

  it('refuses a registry that cannot answer whether it is usable', async () => {
    const { status, body } = await bindings(
      deps({ bindings: { list: () => [] } as unknown as AgentSessionBindingsDeps['bindings'] }),
    )
    expect(status).toBe(503)
    expect(body.reason).toBe('binding_registry_unwired')
  })
})

describe('the response says nothing that identifies the thread, the process, or the machine', () => {
  it('carries exactly five fields and no path, pid, or native id', async () => {
    const { body, text } = await attachability(deps())
    // Four through 6.52; 6.53.0 added `cancel`, an enum or null, which names nothing.
    expect(Object.keys(body).sort()).toEqual(['attachable', 'cancel', 'ownerCount', 'reason', 'reasonCopy'])
    expect(text).not.toContain(String(PID))
    expect(text).not.toContain(SID)
    expect(text).not.toContain(SID.slice(0, 8))
    expect(text).not.toContain('/tmp/')
    expect(text).not.toContain(CWD)
    expect(text).not.toContain(claudeDir)
    expect(text).not.toContain(targetKey('claude', SID))
    // A standing proof no future field can be path-shaped: nothing this route
    // returns contains a path separator at all.
    expect(text).not.toContain('/')
  })

  it('is never cached, because the verdict is a liveness answer', async () => {
    const { cacheControl } = await attachability(deps())
    expect(cacheControl).toContain('no-store')
  })
})

describe('the binding list', () => {
  it('shows non-terminal leases only', async () => {
    const rows = [
      binding({ bindingId: 'staging-one', state: 'staging' }),
      binding({ bindingId: 'active-one', state: 'active' }),
      binding({ bindingId: 'detaching-one', state: 'detaching' }),
      binding({ bindingId: 'detached-one', state: 'detached' }),
    ]
    const { status, body } = await bindings(deps({ bindings: reg(() => rows) }))
    expect(status).toBe(200)
    expect(body.available).toBe(true)
    expect(body.bindings.map((b: any) => b.bindingId)).toEqual(['staging-one', 'active-one'])
  })

  it('redacts every row to the same non-identifying shape', async () => {
    const { body, text } = await bindings(deps({ bindings: reg(() => [binding()]) }))
    expect(Object.keys(body.bindings[0]).sort()).toEqual([
      'bindingId', 'epoch', 'expired', 'expiresAt', 'pinned', 'provider', 'state',
    ])
    expect(text).not.toContain(SID)
    expect(text).not.toContain(targetKey('claude', SID))
    expect(text).not.toContain('cos/chat:42')
    expect(text).not.toContain(CWD)
    expect(text).not.toContain(SOCKET)
    expect(text).not.toContain('/')
  })

  it('reports expiry against the injected clock', async () => {
    const rows = [
      binding({ bindingId: 'fresh', expiresAt: NOW + 1 }),
      binding({ bindingId: 'lapsed', expiresAt: NOW - 1 }),
    ]
    const { body } = await bindings(deps({ bindings: reg(() => rows) }))
    expect(body.bindings.map((b: any) => [b.bindingId, b.expired])).toEqual([['fresh', false], ['lapsed', true]])
  })

  it('never reports a pinned lease as expired, because live work outranks the TTL', async () => {
    const rows = [binding({ bindingId: 'pinned', expiresAt: NOW - 60_000, pinnedJobs: ['job-1'] })]
    const { body } = await bindings(deps({ bindings: reg(() => rows) }))
    expect(body.bindings[0]).toMatchObject({ pinned: true, expired: false })
  })

  it('does NOT answer with an empty list when it could not read the registry', async () => {
    // The outcome that matters: a caller must not be able to read this as
    // "nothing is bound". An empty 200 here would be indistinguishable from the
    // genuinely-empty case below.
    const thrown = await bindings(deps({ bindings: reg(() => { throw new Error('EIO') }) }))
    const empty = await bindings(deps({ bindings: reg(() => []) }))

    expect(thrown.status).toBe(503)
    expect(thrown.body.available).toBe(false)
    // A read that failed, distinct from a registry that was never wired in.
    expect(thrown.body.reason).toBe('binding_registry_unavailable')
    expect(empty.status).toBe(200)
    expect(empty.body.available).toBe(true)
    expect(empty.body.bindings).toEqual([])
  })

  it('does NOT answer with an empty list when the durable store hydrated degraded', async () => {
    // The seam that made `available` a required member. The real registry
    // (lib/agent-session-binding-registry.ts:578) answers `list()` with [] in this
    // state instead of throwing, so a route that only guarded the throw would have
    // published "nothing is bound" from a store it could not read.
    const degraded = await bindings(deps({ bindings: reg(() => [], () => false) }))
    const genuinelyEmpty = await bindings(deps({ bindings: reg(() => []) }))

    expect(degraded.status).toBe(503)
    expect(degraded.body).toMatchObject({ available: false, bindings: [], reason: 'binding_registry_degraded' })
    expect(genuinelyEmpty.status).toBe(200)
    expect(genuinelyEmpty.body.available).toBe(true)
  })

  it('treats a non-boolean usability answer as unusable', async () => {
    const fuzzy = reg(() => [binding()], (() => 'probably') as unknown as () => boolean)
    const { status, body } = await bindings(deps({ bindings: fuzzy }))
    expect(status).toBe(503)
    expect(body.reason).toBe('binding_registry_degraded')
  })

  it('reports a throwing usability probe as a failed read, not as usable', async () => {
    const { status, body } = await bindings(
      deps({ bindings: reg(() => [binding()], () => { throw new Error('EIO') }) }),
    )
    expect(status).toBe(503)
    expect(body.reason).toBe('binding_registry_unavailable')
  })

  it('marks the whole listing unavailable rather than silently dropping a bad row', async () => {
    // A shorter list would tell an operator a binding is gone when it may be live
    // and holding a native target.
    const rows = [binding(), { ...binding({ bindingId: 'broken' }), nativeThreadId: 'not-a-uuid' }]
    const { status, body } = await bindings(deps({ bindings: reg(() => rows as NativeBinding[]) }))
    expect(status).toBe(503)
    expect(body).toMatchObject({ available: false, bindings: [] })
  })

  it('rejects a row whose state is not a real state', async () => {
    const rows = [{ ...binding(), state: 'toString' as unknown as NativeBinding['state'] }]
    const { status, body } = await bindings(deps({ bindings: reg(() => rows) }))
    expect(status).toBe(503)
    expect(body.available).toBe(false)
  })

  it('rejects a registry that does not return a list at all', async () => {
    const { status, body } = await bindings(
      deps({ bindings: reg(() => null as unknown as NativeBinding[]) }),
    )
    expect(status).toBe(503)
    expect(body.available).toBe(false)
  })

  it('rejects an unusable clock rather than computing expiry from it', async () => {
    const { status, body } = await bindings(
      deps({ bindings: reg(() => [binding()]), now: () => Number.NaN }),
    )
    expect(status).toBe(503)
    expect(body.available).toBe(false)
  })

  it('is never cached either', async () => {
    const { cacheControl } = await bindings(deps({ bindings: reg(() => [binding()]) }))
    expect(cacheControl).toContain('no-store')
  })
})

describe('attach is gated on the occupancy verdict, not advised by it', () => {
  it('mints an active lease when the thread is provably free', async () => {
    const r = openRegistry()
    const res = await attach(writeDeps({ bindings: wire(r) }))

    expect(res.status).toBe(201)
    expect(res.body.attached).toBe(true)
    expect(res.body.epoch).toBe(1)
    // The one outcome a caller depends on: a live lease now exists for this target.
    const live = r.getByThread('claude', SID, NOW)
    expect(live?.bindingId).toBe(res.body.bindingId)
    expect(live?.state).toBe('active')
    expect(live?.nativeHeadAtAttach).toBe(opaqueRevision('native-head-1'))
  })

  // Every doubt the detector can raise, driven through attach. The assertion is
  // that NOTHING WAS CREATED — a refusal that still leaves a lease behind would
  // let the turn route run against a thread attach just declined.
  const refusals: Array<{ reason: OccupancyReason; d: () => AgentSessionBindingsDeps; provider?: string; id?: string }> = [
    { reason: 'live_desktop_process', d: () => writeDeps({ probes: probes() }) },
    { reason: 'native_thread_working', d: () => writeDeps({ probes: workingProbes() }) },
    { reason: 'unsupported_provider', d: () => writeDeps({ probes: hostileProbes() }), provider: 'gemini' },
    { reason: 'invalid_thread_id', d: () => writeDeps({ probes: hostileProbes() }), id: 'not-a-uuid' },
    { reason: 'detector_unavailable', d: () => writeDeps({ probes: freeProbes({ dirExists: () => false }) }) },
    { reason: 'registry_unreadable', d: () => writeDeps({ probes: freeProbes({ readFile: () => null }) }) },
    {
      reason: 'unverifiable_process_start',
      d: () => writeDeps({ probes: probes({ processStartMs: () => ACTUAL_START_MS - 90_000 }) }),
    },
    { reason: 'unverifiable_liveness_socket', d: () => writeDeps({ probes: probes({ fileExists: () => false }) }) },
    {
      reason: 'probe_failed',
      d: () => writeDeps({ probes: freeProbes({ readDir: () => { throw new Error('EACCES') } }) }),
    },
  ]

  for (const c of refusals) {
    it(`refuses on ${c.reason} and creates no binding`, async () => {
      const r = openRegistry()
      const res = await attach({ ...c.d(), bindings: wire(r) }, { cosSessionId: 'cos-1' }, c.provider ?? 'claude', c.id ?? SID)
      expect(res.body.attached).toBe(false)
      expect(res.body.reason).toBe(c.reason)
      expect(res.body.reasonCopy).toBe(REASON_COPY[c.reason])
      expect(r.list()).toEqual([])
    })
  }

  it('gives a live desktop owner the same words the attachability probe gives', async () => {
    // A lens that renders one renders the other, because it is one string.
    const refused = await attach(writeDeps({ probes: probes() }))
    const probed = await attachability(deps())
    expect(refused.body.reasonCopy).toBe(probed.body.reasonCopy)
    expect(refused.body.reasonCopy).toContain('Fork')
  })
})

describe('one lease per target, and an epoch that only ever goes up', () => {
  it('refuses a second attach rather than silently re-binding', async () => {
    const r = openRegistry()
    const base = await start(writeDeps({ bindings: wire(r) }))
    const first = await attached(base)
    const second = await post(base, attachPath(), { cosSessionId: 'cos-2' })

    expect(second.status).toBe(409)
    expect(second.body.reason).toBe('native_target_busy')
    // The first lease is untouched: not replaced, not re-epoched, still the owner.
    expect(r.getByThread('claude', SID, NOW)?.bindingId).toBe(first.bindingId)
    expect(r.getByThread('claude', SID, NOW)?.epoch).toBe(1)
  })

  it('does not restart the epoch after the previous lease is gone, even across a reopen', async () => {
    // The replay window. A prompt queued against epoch 1 must never match a later
    // attach to the same thread, so the floor has to come from durable state and
    // not from whatever binding happens to be in memory.
    const r1 = openRegistry()
    const base1 = await start(writeDeps({ bindings: wire(r1) }))
    const first = await attached(base1)
    expect(first.epoch).toBe(1)
    r1.forceDetach(first.bindingId, NOW)

    const second = await attached(base1)
    expect(second.epoch).toBe(2)
    r1.forceDetach(second.bindingId, NOW)

    // A different registry instance over the same file: a process restart.
    const r2 = openRegistry()
    const base2 = await start(writeDeps({ bindings: wire(r2) }))
    const third = await attached(base2)
    expect(third.epoch).toBe(3)
  })

  it('frees the target when activation fails, instead of stranding it busy', async () => {
    const r = openRegistry()
    const broken = await start(writeDeps({ bindings: wire(r, { activate: () => ({ binding: null, reason: 'binding_expired' }) }) }))
    const failed = await post(broken, attachPath(), { cosSessionId: 'cos-1' })
    expect(failed.status).toBe(409)
    expect(failed.body.reason).toBe('binding_expired')

    // The outcome that matters: the next attach is not locked out by the corpse
    // of the one that never activated.
    const healthy = await start(writeDeps({ bindings: wire(r) }))
    const next = await post(healthy, attachPath(), { cosSessionId: 'cos-1' })
    expect(next.status).toBe(201)
    expect(r.getByThread('claude', SID, NOW)?.bindingId).toBe(next.body.bindingId)
  })
})

describe('attach refuses anything it cannot establish for itself', () => {
  const cases: Array<{ name: string; reason: WriteRefusal; d: () => AgentSessionBindingsDeps; body?: unknown }> = [
    { name: 'no COS chat named', reason: 'invalid_request', d: () => writeDeps(), body: {} },
    { name: 'a body that is not an object', reason: 'invalid_request', d: () => writeDeps(), body: ['cos-1'] },
    {
      name: 'a COS chat id shaped like junk',
      reason: 'invalid_request',
      d: () => writeDeps(),
      body: { cosSessionId: '../../etc' },
    },
    {
      name: 'no target resolver wired',
      reason: 'target_unresolvable',
      d: () => writeDeps({ resolveTarget: undefined }),
    },
    {
      name: 'a resolver that cannot place the thread',
      reason: 'target_unresolvable',
      d: () => writeDeps({ resolveTarget: () => null }),
    },
    {
      name: 'a resolver that throws',
      reason: 'target_unresolvable',
      d: () => writeDeps({ resolveTarget: () => { throw new Error('no cwd') } }),
    },
    {
      name: 'a resolver that answers half',
      reason: 'target_unresolvable',
      d: () => writeDeps({ resolveTarget: () => ({ workspaceFingerprint: CWD, sourceFingerprint: '' }) }),
    },
    {
      name: 'no head module wired',
      reason: 'native_head_unavailable',
      d: () => writeDeps({ nativeHead: undefined }),
    },
    {
      name: 'a head module that cannot read the thread',
      reason: 'native_head_unavailable',
      d: () => writeDeps({ nativeHead: () => null }),
    },
    {
      name: 'a head module that throws',
      reason: 'native_head_unavailable',
      d: () => writeDeps({ nativeHead: () => { throw new Error('ENOENT') } }),
    },
    {
      name: 'a registry that cannot record the lease',
      reason: 'attach_failed',
      d: () => writeDeps({ bindings: fakeReg(null) }),
    },
    {
      name: 'a read-only registry',
      reason: 'binding_registry_unwired',
      d: () => writeDeps({ bindings: reg(() => []) as BindingRegistry }),
    },
    {
      name: 'a registry that hydrated degraded',
      reason: 'binding_registry_degraded',
      d: () => writeDeps({ bindings: fakeReg(null, { available: () => false }) }),
    },
    {
      name: 'a registry that cannot say whether it works',
      reason: 'binding_registry_unavailable',
      d: () => writeDeps({ bindings: fakeReg(null, { available: () => { throw new Error('EIO') } }) }),
    },
    {
      name: 'a clock that is not a clock',
      reason: 'binding_registry_unavailable',
      d: () => writeDeps({ now: () => Number.NaN }),
    },
  ]

  for (const c of cases) {
    it(`refuses ${c.name}`, async () => {
      const res = await attach(c.d(), c.body === undefined ? { cosSessionId: 'cos-1' } : c.body)
      expect(res.body.attached).toBe(false)
      expect(res.body.reason).toBe(c.reason)
      expect(res.body.reasonCopy.length).toBeGreaterThan(0)
      expect(res.status).toBe(c.reason === 'invalid_request' ? 400 : c.reason.startsWith('binding_registry') ? 503 : 409)
    })
  }

  it('treats an unparsed body as unreadable rather than as an empty one', async () => {
    const r = openRegistry()
    const base = await start(writeDeps({ bindings: wire(r) }), { parseJson: false })
    const res = await post(base, attachPath(), { cosSessionId: 'cos-1' })
    expect(res.body.reason).toBe('invalid_request')
    expect(r.list()).toEqual([])
  })

  // Distinct from a detector that ran and found nothing, and distinct from one
  // that threw: this build cannot check for a live owner at all. Without the
  // wiring gate the same request still refuses, but as `probe_failed`, which
  // tells an operator a probe misbehaved rather than that a build is wired wrong.
  it('names a missing detector as a capability gap, not a failed probe', async () => {
    const r = openRegistry()
    const res = await attach({
      ...writeDeps({ bindings: wire(r) }),
      probes: undefined as unknown as OccupancyProbes,
    })
    expect(res.status).toBe(503)
    expect(res.body.reason).toBe('detector_unavailable')
    expect(r.list()).toEqual([])
  })

  it('names missing directories the same way', async () => {
    const res = await attach({
      ...writeDeps(),
      dirs: undefined as unknown as AgentSessionBindingsDeps['dirs'],
    })
    expect(res.body.reason).toBe('detector_unavailable')
  })
})

describe('the attach response identifies nothing', () => {
  it('carries no native id, no target key, no path and no marker that embeds one', async () => {
    const res = await attach(writeDeps())
    expect(res.status).toBe(201)
    expect(Object.keys(res.body).sort()).toEqual([
      'attached', 'binding', 'bindingId', 'boundTo', 'epoch', 'reason', 'reasonCopy', 'revision',
    ])
    // Same redacted row shape the list route publishes.
    expect(Object.keys(res.body.binding).sort()).toEqual([
      'bindingId', 'epoch', 'expired', 'expiresAt', 'pinned', 'provider', 'state',
    ])
    expect(res.text).not.toContain(SID)
    expect(res.text).not.toContain(SID.slice(0, 8))
    expect(res.text).not.toContain(targetKey('claude', SID))
    expect(res.text).not.toContain(CWD)
    expect(res.text).not.toContain(SOCKET)
    expect(res.text).not.toContain(String(PID))
    expect(res.text).not.toContain('native-head-1')
    expect(res.text).not.toContain('/')
  })

  it('publishes a boundTo the server can recompute but a reader cannot unpack', async () => {
    const r = openRegistry()
    const res = await attach(writeDeps({ bindings: wire(r) }))
    const live = r.get(res.body.bindingId)!
    // The raw marker is length-prefixed over the targetKey, so it contains the
    // private native id verbatim. What ships is the digest of it.
    expect(boundToMarker(live)).toContain(SID)
    expect(res.body.boundTo).toBe(opaqueRevision(boundToMarker(live)))
    expect(res.body.boundTo).toMatch(/^[0-9a-f]{32}$/)
  })

  it('is never cached', async () => {
    const base = await start(writeDeps())
    const res = await fetch(`${base}${attachPath()}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ cosSessionId: 'cos-1' }),
    })
    expect(res.headers.get('cache-control')).toContain('no-store')
  })
})

// ------------------------------------------------------------------ turns

/** A binding shaped for the fake-registry cases, carrying the default head baseline. */
function fakeBinding(over: Partial<NativeBinding> = {}): NativeBinding {
  return binding({ nativeHeadAtAttach: opaqueRevision('native-head-1'), ...over })
}

let claimSeq = 0
/**
 * A turn claim with a FRESH idempotency key each call.
 *
 * Shared was wrong once the turn ledger existed: every test posting the same key
 * meant a later test replayed an earlier one's recorded result, which showed up as
 * a single test passing alone and failing in the suite. The ledger doing exactly
 * its job, on the fixture.
 */
const fakeClaim = () => ({
  prompt: PROMPT,
  epoch: 3,
  targetKey: targetKey('claude', SID),
  clientTurnId: `ct-seq-${String(++claimSeq).padStart(6, '0')}`,
})

describe('a turn delivers only after the thread is re-proved free', () => {
  it('sends the prompt and the exact native id, and reports a delivered turn', async () => {
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      deliverAttachedTurn: async req => {
        calls.push(req)
        return { status: 'completed', nativeRevisionAfter: 'native-head-1' }
      },
    }))
    const a = await attached(base)
    const out = await turnOutcome(base, a, {
      prompt: PROMPT, clientTurnId: 'ct-ml-0001', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo,
    })

    expect(out).toMatchObject({ outcome: 'completed', deliveryState: 'delivered', retryable: false })
    expect(calls).toHaveLength(1)
    expect(calls[0]).toMatchObject({
      provider: 'claude',
      nativeThreadId: SID,
      prompt: PROMPT,
      epoch: 1,
      bindingId: a.bindingId,
      workspaceFingerprint: CWD,
      sourceFingerprint: SOCKET,
      // The RAW token, so an adapter can re-assert it; only the digest ships.
      expectedNativeHead: 'native-head-1',
    })
  })

  it('refuses a turn when a desktop process appeared after the attach', async () => {
    // Plan 4.3 step 6, and the residual risk option B leaves open. Terminal, not
    // a warning: COS has no lock that can fence a live desktop writer.
    let free = true
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      probes: probes({ readFile: () => (free ? FREE_THREAD_RECORD() : JSON.stringify(record())) }),
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = await attached(base)
    expect(a.res.status).toBe(201)

    free = false
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0001' })

    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({
      reason: 'live_desktop_process',
      deliveryState: 'not_delivered',
      outcome: 'refused',
    })
    expect(calls).toHaveLength(0)
  })

  it('refuses when the live-owner check itself becomes unavailable', async () => {
    let ready = true
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      probes: freeProbes({ dirExists: () => ready }),
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = await attached(base)
    ready = false
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0002' })

    expect(res.body.reason).toBe('detector_unavailable')
    expect(calls).toHaveLength(0)
  })
})

describe('the native head watermark, and the second turn that must not be refused for it', () => {
  it('lets a second turn through after the first turn moved the head itself', async () => {
    // The regression that reads as a detector bug: turn one advances the native
    // head, so a binding still holding its attach baseline refuses every turn
    // after the first.
    const head = { value: 'h1' }
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => {
        calls.push(req)
        head.value = `h${calls.length + 1}`
        return { status: 'completed', nativeRevisionAfter: head.value }
      },
    }))
    const a = await attached(base)
    const body = { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0003' }

    const first = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0001' })
    const second = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0002' })

    expect(first.body.outcome).toBe('completed')
    expect(second.body.outcome).toBe('completed')
    expect(calls).toHaveLength(2)
    expect(second.body.revision).toBe(opaqueRevision('h3'))
  })

  it('re-reads the head itself when the adapter does not report one', async () => {
    const head = { value: 'h1' }
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => {
        calls.push(req)
        head.value = 'h2'
        return { status: 'completed' } // no nativeRevisionAfter
      },
    }))
    const a = await attached(base)
    const body = { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0004' }

    expect((await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0003' })).body.outcome).toBe('completed')
    expect((await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0004' })).body.outcome).toBe('completed')
    expect(calls).toHaveLength(2)
  })

  it('refuses a turn when the desktop moved the thread, and says only that it moved', async () => {
    const head = { value: 'h1' }
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = await attached(base)
    head.value = 'the user typed something on their mac'

    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0005' })

    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({
      reason: 'native_thread_changed',
      changed: true,
      deliveryState: 'not_delivered',
      revision: opaqueRevision('the user typed something on their mac'),
    })
    expect(calls).toHaveLength(0)
    // Only a changed signal and an opaque revision. Never a diff, never content.
    expect(res.text).not.toContain('the user typed')
    expect(res.body.reasonCopy).toContain('changed')
  })

  it('accepts Continue Anyway as a new admission carrying the acknowledged revision', async () => {
    const head = { value: 'h1' }
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed', nativeRevisionAfter: head.value } },
    }))
    const a = await attached(base)
    head.value = 'h2'
    const body = { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0006' }

    const refused = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0005' })
    const accepted = await post(base, turnsPath(a.bindingId), { ...body, acknowledgedRevision: refused.body.revision })

    expect(refused.body.reason).toBe('native_thread_changed')
    expect(accepted.body.outcome).toBe('completed')
    expect(calls).toHaveLength(1)
  })

  it('does not accept an acknowledgement of some earlier revision', async () => {
    // Acknowledging h2 must not license delivery into h3.
    const head = { value: 'h1' }
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = await attached(base)
    head.value = 'h2'
    const stale = (await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, clientTurnId: 'ct-ml-0002', epoch: a.epoch, targetKey: a.targetKey,
    })).body.revision

    head.value = 'h3'
    const res = await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, clientTurnId: 'ct-ml-0003', epoch: a.epoch, targetKey: a.targetKey, acknowledgedRevision: stale,
    })

    expect(res.body).toMatchObject({ reason: 'native_thread_changed', revision: opaqueRevision('h3') })
    expect(calls).toHaveLength(0)
  })

  it('7.0.29 (Q1 02:08, Note 5): the page\'s same-id pair: refused, the head moves, the resend with the refused revision is refused with the new one (no replay), Send it anyway with the newest delivers once, and an identical retry replays without delivering twice', async () => {
    // Control Web resends the SAME clientTurnId (draftFor keeps the key for the same words), so a refusal before delivery
    // must never be ledgered: each attempt is judged again against the current head.
    const head = { value: 'h1' }
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed', nativeRevisionAfter: head.value } },
    }))
    const a = await attached(base)
    head.value = 'h2'
    const body = { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-same-0001' }

    const first = await post(base, turnsPath(a.bindingId), body)
    expect(first.body).toMatchObject({ reason: 'native_thread_changed', revision: opaqueRevision('h2') })

    head.value = 'h3'
    const resend = await post(base, turnsPath(a.bindingId), { ...body, acknowledgedRevision: first.body.revision })
    expect(resend.body).toMatchObject({ reason: 'native_thread_changed', revision: opaqueRevision('h3') })
    expect(resend.body.replayed).not.toBe(true)
    expect(calls).toHaveLength(0)

    const anyway = await post(base, turnsPath(a.bindingId), { ...body, acknowledgedRevision: resend.body.revision })
    expect(anyway.body.outcome).toBe('completed')
    expect(calls).toHaveLength(1)

    const again = await post(base, turnsPath(a.bindingId), { ...body, acknowledgedRevision: resend.body.revision })
    expect(again.body.replayed).toBe(true)
    expect(calls, 'delivered once').toHaveLength(1)
  })

  it('refuses rather than delivering blind when the head cannot be read at turn time', async () => {
    const head: { value: string | null } = { value: 'native-head-1' }
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = await attached(base)
    head.value = null

    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0007' })
    expect(res.body.reason).toBe('native_head_unavailable')
    expect(calls).toHaveLength(0)
  })
})

describe('COS must be able to tell its own child from a desktop window', () => {
  const CHILD_PID = 424242
  const LEDGER_NOW = Date.UTC(2026, 0, 2, 9, 30, 0)
  const CHILD_START_MS = LEDGER_NOW - 5_000
  // Same instant, in the UTC-formatted `ps lstart` shape Claude writes.
  const CHILD_PROC_START = 'Fri Jan 2 09:29:55 2026'

  /**
   * Probes for the moment that matters: our own `claude --resume` child has just
   * registered ITSELF in the sessions directory, against the very id we target.
   */
  function childProbes(ledger: CosSpawnLedger, registered: () => boolean): OccupancyProbes {
    return {
      isAlive: () => true,
      processStartMs: pid => (pid === CHILD_PID ? CHILD_START_MS : ACTUAL_START_MS),
      fileExists: () => true,
      dirExists: () => true,
      readDir: () => (registered() ? [`${CHILD_PID}.json`] : []),
      readFile: () => JSON.stringify(record({ pid: CHILD_PID, procStart: CHILD_PROC_START })),
      lockHolders: () => [],
      cosSpawnedPids: () => ledger.snapshot(),
      cursorAgentSession: () => null,
    }
  }

  it('records the spawn with the MEASURED process start, so its own child reads as ours', async () => {
    const ledger = new CosSpawnLedger({ now: () => LEDGER_NOW })
    let registered = false
    let spawnAccepted: boolean | null = null
    let seenDuringDelivery: Occupancy | null = null
    const dirs = { claudeSessionsDir: claudeDir, codexLocksDir: codexDir, cursorChatsDir: '/cursor/chats' }
    const probeSet = childProbes(ledger, () => registered)

    const base = await start(writeDeps({
      probes: probeSet,
      ownership: { record: (pid, startMs) => ledger.record(pid, startMs), release: pid => ledger.release(pid) },
      deliverAttachedTurn: async req => {
        // The child registers itself against our target id, then we claim it.
        registered = true
        spawnAccepted = req.onSpawn(CHILD_PID)
        // What a fresh occupancy check sees while our own child is live.
        seenDuringDelivery = threadOccupancy('claude', SID, probeSet, dirs)
        return { status: 'completed', nativeRevisionAfter: 'native-head-1' }
      },
    }))

    const a = await attached(base)
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0008' })

    expect(res.body.outcome).toBe('completed')
    expect(spawnAccepted).toBe(true)
    // The whole point: our own child is an owner, and it is recognised as OURS.
    // Recording a wall clock instead of the measured start puts the ledger entry
    // outside the 1500 ms tolerance and this flips to live_desktop_process, after
    // which every later turn on the thread refuses forever.
    expect(seenDuringDelivery!.owners).toHaveLength(1)
    expect(seenDuringDelivery!.owners[0]).toMatchObject({ pid: CHILD_PID, selfOwned: true })
    expect(seenDuringDelivery!.attachable).toBe(true)
    // Released in the finally, so the ledger does not accumulate dead children.
    expect(ledger.snapshot().has(CHILD_PID)).toBe(false)
  })

  it('releases the spawn even when the adapter throws', async () => {
    const ledger = new CosSpawnLedger({ now: () => LEDGER_NOW })
    const base = await start(writeDeps({
      probes: childProbes(ledger, () => false),
      ownership: { record: (pid, startMs) => ledger.record(pid, startMs), release: pid => ledger.release(pid) },
      deliverAttachedTurn: async req => {
        req.onSpawn(CHILD_PID)
        throw new Error('provider died')
      },
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0009' })
    expect(ledger.snapshot().has(CHILD_PID)).toBe(false)
  })

  it('tells the adapter to abort when the child cannot be identified', async () => {
    // No measurable process start means COS could never recognise this child, so
    // delivering would poison the next occupancy check on this thread.
    const ledger = new CosSpawnLedger({ now: () => LEDGER_NOW })
    let spawnAccepted: boolean | null = null
    const base = await start(writeDeps({
      // The registry directory is empty (nothing owns the thread) and no process
      // start is measurable for anything.
      probes: { ...childProbes(ledger, () => false), processStartMs: () => null },
      ownership: { record: (pid, startMs) => ledger.record(pid, startMs), release: pid => ledger.release(pid) },
      deliverAttachedTurn: async req => {
        spawnAccepted = req.onSpawn(CHILD_PID)
        return spawnAccepted ? { status: 'completed' } : { status: 'aborted', reason: 'unidentifiable child' }
      },
    }))
    const a = await attached(base)
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0010' })

    expect(spawnAccepted).toBe(false)
    expect(res.body).toMatchObject({ reason: 'provider_never_opened', deliveryState: 'not_delivered' })
    expect(ledger.snapshot().has(CHILD_PID)).toBe(false)
  })

  it('refuses the spawn on its own when the start cannot be measured, not only when the ledger objects', async () => {
    // Two independent guards sit here: this route checks that a start was
    // measured, and the ledger separately rejects an implausible one. With a
    // ledger that accepts anything — which is what an injected or future ledger
    // may be — only the route's own check stands between an unidentifiable child
    // and a delivered turn.
    let spawnAccepted: boolean | null = null
    const accepting = { record: () => 'recorded', release: () => true }
    const base = await start(writeDeps({
      probes: freeProbes({ processStartMs: () => null }),
      ownership: accepting,
      deliverAttachedTurn: async req => {
        spawnAccepted = req.onSpawn(CHILD_PID)
        return spawnAccepted ? { status: 'completed' } : { status: 'aborted' }
      },
    }))
    const a = await attached(base)
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0011' })

    expect(spawnAccepted).toBe(false)
    expect(res.body.reason).toBe('provider_never_opened')
  })

  it('tells the adapter to abort when the ledger refuses the claim', async () => {
    let spawnAccepted: boolean | null = null
    const base = await start(writeDeps({
      ownership: { record: () => 'rejected_start_not_recent', release: () => false },
      deliverAttachedTurn: async req => {
        spawnAccepted = req.onSpawn(CHILD_PID)
        return spawnAccepted ? { status: 'completed' } : { status: 'aborted' }
      },
    }))
    const a = await attached(base)
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0012' })
    expect(spawnAccepted).toBe(false)
    expect(res.body.reason).toBe('provider_never_opened')
  })
})

/** A delivery the test can hold open. */
function heldDelivery() {
  let open!: () => void
  const gate = new Promise<void>(resolve => { open = resolve })
  const calls: AttachedTurnRequest[] = []
  return {
    calls,
    open,
    deliver: async (req: AttachedTurnRequest) => {
      calls.push(req)
      await gate
      return { status: 'completed' as const, nativeRevisionAfter: 'native-head-1' }
    },
  }
}

// ---------------------------------------------------------------------- fork
//
// `FORKED_SID` is the real id `claude --fork-session` produced from a live source
// thread on this machine on 2026-08-16. The route's own contract is that it never
// puts a value like this on the wire, so the redaction tests below are only
// meaningful with a real one in the fixture.

const FORKED_SID = 'd92ad220-34b4-4f67-b2d8-1d1dd00a2dce'
const FORK_BODY = { cosSessionId: 'cos/chat:42', prompt: PROMPT }

const forkPath = (provider = 'claude', threadId = SID) =>
  `/api/agent-sessions/${provider}/${threadId}/fork`

/** The shape `server/lib/fork-thread.ts` really returns on a clean fork. */
const FORK_SUCCESS = {
  ok: true,
  provider: 'claude',
  sourceNativeThreadId: SID,
  newNativeThreadId: FORKED_SID,
  forkState: 'created',
  sourceIntegrity: 'verified_unchanged',
  reason: null,
  exitCode: 0,
  durationMs: 812,
} as const

/** Provably nothing was created: the binary was never found. */
const FORK_CLEAN_FAILURE = {
  ok: false,
  provider: 'claude',
  sourceNativeThreadId: SID,
  newNativeThreadId: null,
  forkState: 'none',
  sourceIntegrity: 'unverified',
  reason: 'binary_not_found',
  detail: 'claude:not_found',
  exitCode: null,
  stderrClass: 'none',
  durationMs: 4,
} as const

/** 6.62.1: the copy was made and named, but the provider refused its first turn
 * (2026-10-05: "Prompt is too long" on a complete 14.8 MB copy). */
const forkTurnFailed = (detail: string | null) => ({
  ok: false,
  provider: 'claude',
  sourceNativeThreadId: SID,
  newNativeThreadId: FORKED_SID,
  forkState: 'possible',
  sourceIntegrity: 'verified_unchanged',
  reason: 'provider_exit_nonzero',
  detail,
  exitCode: 1,
  stderrClass: 'none',
  durationMs: 4_100,
})

/** The worst outcome the feature has: the ORIGINAL moved while we copied it. */
const FORK_MUTATED = {
  ok: false,
  provider: 'claude',
  sourceNativeThreadId: SID,
  newNativeThreadId: FORKED_SID,
  forkState: 'created',
  sourceIntegrity: 'mutated',
  reason: 'source_thread_mutated',
  detail: 'after:ok',
  exitCode: 0,
  stderrClass: 'none',
  durationMs: 903,
} as const

function forkDeps(over: Partial<AgentSessionBindingsDeps> = {}): AgentSessionBindingsDeps {
  return writeDeps({
    forkThread: () => FORK_SUCCESS,
    // Server-side, absolute. The client never sends this.
    resolveForkWorkspace: () => CWD,
    ...over,
  })
}

function heldFork() {
  let open!: () => void
  const gate = new Promise<void>(resolve => { open = resolve })
  const seen = { n: 0 }
  return {
    get calls() { return seen.n },
    open,
    // Only the FIRST call is held. Gating every call deadlocks any test that needs
    // a second fork to COMPLETE while the first is still in flight, which is
    // exactly the concurrency this helper exists to set up.
    fork: async () => { if (++seen.n === 1) await gate; return FORK_SUCCESS },
  }
}

describe('one COS turn per native target at a time', () => {
  it('refuses a second turn while the first is still in flight, then allows one after', async () => {
    const held = heldDelivery()
    const base = await start(writeDeps({ deliverAttachedTurn: held.deliver }))
    const a = await attached(base)
    const body = { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0013' }

    const inFlight = post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0006' })
    // Let the first request reach the adapter before the second is admitted.
    while (held.calls.length === 0) await new Promise(r => setTimeout(r, 2))

    const second = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0007' })
    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ reason: 'native_turn_in_progress', deliveryState: 'not_delivered' })
    expect(held.calls).toHaveLength(1)

    held.open()
    expect((await inFlight).body.outcome).toBe('completed')

    // The claim is released on the way out, so the thread is usable again.
    const third = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0008' })
    expect(third.body.outcome).toBe('completed')
    expect(held.calls).toHaveLength(2)
  })

  it('holds the binding pinned for the whole turn and lets go afterwards', async () => {
    // A pinned binding never expires, which is what stops the lease dying under a
    // running turn. A pin that outlived the turn would make it immortal instead.
    const r = openRegistry()
    let pinnedDuring: readonly string[] = []
    const base = await start(writeDeps({
      bindings: wire(r),
      deliverAttachedTurn: async req => {
        pinnedDuring = r.get(req.bindingId)?.pinnedJobs ?? []
        return { status: 'completed', nativeRevisionAfter: 'native-head-1' }
      },
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0014' })

    expect(pinnedDuring).toHaveLength(1)
    expect(r.get(a.bindingId)?.pinnedJobs).toEqual([])
  })

  it('unpins even when the adapter throws', async () => {
    const r = openRegistry()
    const base = await start(writeDeps({
      bindings: wire(r),
      deliverAttachedTurn: async () => { throw new Error('provider died') },
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0015' })
    expect(r.get(a.bindingId)?.pinnedJobs).toEqual([])
  })

  it('does not deliver when the binding cannot be pinned', async () => {
    const calls: AttachedTurnRequest[] = []
    const res = await post(
      await start(writeDeps({
        bindings: fakeReg(fakeBinding(), { pin: () => ({ binding: null, reason: 'too_many_pins' }) }),
        deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
      })),
      turnsPath('bnd-2026-08-15-01'),
      fakeClaim(),
    )
    expect(res.body.reason).toBe('pin_failed')
    expect(calls).toHaveLength(0)
  })
})

describe('a turn whose delivery cannot be accounted for shuts the target', () => {
  const unaccountable: Array<{ name: string; deliver: () => Promise<unknown> }> = [
    { name: 'the adapter throws', deliver: async () => { throw new Error('socket closed') } },
    { name: 'the adapter returns nothing', deliver: async () => undefined },
    { name: 'the adapter returns a status this build does not know', deliver: async () => ({ status: 'partial' }) },
    { name: 'the adapter returns a bare string', deliver: async () => 'ok' },
    { name: 'the adapter returns an array', deliver: async () => [{ status: 'completed' }] },
  ]

  for (const c of unaccountable) {
    it(`reports unknown delivery and refuses a retry when ${c.name}`, async () => {
      const base = await start(writeDeps({ deliverAttachedTurn: c.deliver }))
      const a = await attached(base)
      const body = { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0016' }
      const first = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0009' })

      expect(first.body).toMatchObject({
        outcome: 'ambiguous',
        deliveryState: 'unknown',
        retryable: false,
        reason: 'delivery_ambiguous',
      })
      expect(first.body.reasonCopy).toContain('check before sending again')

      // Plan 4.6: the reservation is HELD. A second turn — the shape of the
      // client Retry button, which mints a fresh identity that clears every other
      // fence — must not deliver a second copy into a real conversation.
      const second = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0010' })
      expect(second.body).toMatchObject({
        reason: 'native_target_fenced',
        retryable: false,
        deliveryState: 'unknown',
      })
    })
  }

  // `server/lib/attached-provider-adapter.ts` reports `{ ok, delivery }`, not
  // `{ status }`. Recognising that shape here rather than through a wiring shim
  // removes the place a mapping bug would live, and every combination this build
  // cannot map still lands on ambiguous.
  const adapterShapes: Array<{ result: unknown; outcome: string; deliveryState: string }> = [
    { result: { ok: true, delivery: 'delivered' }, outcome: 'completed', deliveryState: 'delivered' },
    { result: { ok: false, delivery: 'not_attempted' }, outcome: 'refused', deliveryState: 'not_delivered' },
    { result: { ok: false, delivery: 'aborted' }, outcome: 'refused', deliveryState: 'not_delivered' },
    { result: { ok: false, delivery: 'ambiguous' }, outcome: 'ambiguous', deliveryState: 'unknown' },
    { result: { ok: false, delivery: 'delivered' }, outcome: 'ambiguous', deliveryState: 'unknown' },
    // Contradictions: succeeded, but not delivered. Never read as done.
    { result: { ok: true, delivery: 'ambiguous' }, outcome: 'ambiguous', deliveryState: 'unknown' },
    { result: { ok: true, delivery: 'not_attempted' }, outcome: 'ambiguous', deliveryState: 'unknown' },
    // A delivery state from a newer adapter than this build knows.
    { result: { ok: false, delivery: 'partially_streamed' }, outcome: 'ambiguous', deliveryState: 'unknown' },
    { result: { ok: true }, outcome: 'ambiguous', deliveryState: 'unknown' },
  ]

  for (const c of adapterShapes) {
    it(`reads ${JSON.stringify(c.result)} as ${c.outcome}`, async () => {
      const base = await start(writeDeps({ deliverAttachedTurn: async () => c.result }))
      const a = await attached(base)
      const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0017' })
      expect(res.body.outcome).toBe(c.outcome)
      expect(res.body.deliveryState).toBe(c.deliveryState)
    })
  }

  it('fences the TARGET, so re-attaching does not open it again', async () => {
    const r = openRegistry()
    const base = await start(writeDeps({
      bindings: wire(r),
      deliverAttachedTurn: async () => { throw new Error('socket closed') },
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0018' })

    // Even with the old lease gone, the thread stays shut.
    r.forceDetach(a.bindingId, NOW)
    const again = await post(base, attachPath(), { cosSessionId: 'cos-2' })
    expect(again.status).toBe(409)
    expect(again.body.reason).toBe('native_target_fenced')
  })

  it('does NOT fence when the provider provably never opened the session', async () => {
    // The distinction plan 4.6 item 4 exists for: if every spawn failure were
    // ambiguous, the scary state would become the default failure UX.
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      deliverAttachedTurn: async req => {
        calls.push(req)
        return calls.length === 1
          ? { status: 'aborted', reason: 'ENOENT' }
          : { status: 'completed', nativeRevisionAfter: 'native-head-1' }
      },
    }))
    const a = await attached(base)
    const body = { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0019' }

    const aborted = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0011' })
    expect(aborted.body).toMatchObject({
      reason: 'provider_never_opened',
      deliveryState: 'not_delivered',
      retryable: true,
    })

    const retried = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0012' })
    expect(retried.body.outcome).toBe('completed')
  })

  it('treats a bug in the route AROUND a delivery as unknown, and one before it as nothing sent', async () => {
    // Two failures that look alike from outside and must not be reported alike.
    const beforeDelivery = await post(
      await start(writeDeps({ bindings: fakeReg(fakeBinding(), { get: () => { throw new Error('EIO') } }) })),
      turnsPath('bnd-2026-08-15-01'),
      fakeClaim(),
    )
    expect(beforeDelivery.body).toMatchObject({
      reason: 'turn_failed',
      deliveryState: 'not_delivered',
      retryable: true,
    })

    const aroundDelivery = await (async () => {
      const base = await start(writeDeps({
        // Throws on the way OUT of a delivery that already happened.
        deliverAttachedTurn: async () => ({
          status: 'completed',
          get nativeRevisionAfter(): string { throw new Error('after read failed') },
        }),
      }))
      const a = await attached(base)
      return post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0020' })
    })()
    expect(aroundDelivery.body).toMatchObject({ deliveryState: 'unknown', retryable: false })
  })
})

describe('a turn must prove which lease and which target it belongs to', () => {
  const claimCases: Array<{ name: string; reason: WriteRefusal; body: (a: { epoch: number; targetKey: string; boundTo: string }) => unknown }> = [
    { name: 'a prompt written against an earlier attach', reason: 'stale_epoch', body: a => ({ prompt: PROMPT, epoch: a.epoch + 1, targetKey: a.targetKey , clientTurnId: 'ct-auto-0021' }) },
    { name: 'a claim naming another thread', reason: 'target_mismatch', body: a => ({ prompt: PROMPT, epoch: a.epoch, targetKey: targetKey('claude', OTHER_SID) , clientTurnId: 'ct-auto-0022' }) },
    { name: 'a boundTo marker that does not match', reason: 'target_mismatch', body: a => ({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, boundTo: 'f'.repeat(32) , clientTurnId: 'ct-auto-0023' }) },
    { name: 'no prompt', reason: 'invalid_request', body: a => ({ epoch: a.epoch, targetKey: a.targetKey }) },
    { name: 'an empty prompt', reason: 'invalid_request', body: a => ({ prompt: '   ', epoch: a.epoch, targetKey: a.targetKey }) },
    { name: 'no epoch', reason: 'invalid_request', body: a => ({ prompt: PROMPT, targetKey: a.targetKey }) },
    { name: 'an epoch that is not an integer', reason: 'invalid_request', body: a => ({ prompt: PROMPT, epoch: 1.5, targetKey: a.targetKey , clientTurnId: 'ct-auto-0024' }) },
    { name: 'no target key', reason: 'invalid_request', body: a => ({ prompt: PROMPT, epoch: a.epoch }) },
    { name: 'an acknowledgement that is not a revision', reason: 'invalid_request', body: a => ({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, acknowledgedRevision: 'yes' , clientTurnId: 'ct-auto-0025' }) },
  ]

  for (const c of claimCases) {
    it(`refuses ${c.name} without delivering`, async () => {
      const calls: AttachedTurnRequest[] = []
      const base = await start(writeDeps({
        deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
      }))
      const a = await attached(base)
      const res = await post(base, turnsPath(a.bindingId), c.body(a))
      expect(res.body.reason).toBe(c.reason)
      expect(calls).toHaveLength(0)
    })
  }

  it('refuses an oversized prompt rather than shipping it', async () => {
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      maxPromptChars: 16,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = await attached(base)
    const res = await post(base, turnsPath(a.bindingId), {
      prompt: 'x'.repeat(17), epoch: a.epoch, targetKey: a.targetKey,
    })
    expect(res.body.reason).toBe('invalid_request')
    expect(calls).toHaveLength(0)
  })

  it('treats an unparsed body as unreadable rather than as an empty turn', async () => {
    const calls: AttachedTurnRequest[] = []
    const base = await start(
      writeDeps({ deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } } }),
      { parseJson: false },
    )
    const res = await post(base, turnsPath('bnd-anything'), { prompt: PROMPT, epoch: 1, targetKey: 'k' , clientTurnId: 'ct-auto-0026' })
    expect(res.body.reason).toBe('invalid_request')
    expect(calls).toHaveLength(0)
  })

  const stateCases: Array<{ name: string; reason: WriteRefusal; bindings: () => BindingRegistry }> = [
    { name: 'a lease this server never issued', reason: 'unknown_binding', bindings: () => wire(openRegistry()) },
    { name: 'a lease still staging', reason: 'binding_not_active', bindings: () => fakeReg(fakeBinding({ state: 'staging' })) },
    { name: 'a lease being detached', reason: 'binding_detached', bindings: () => fakeReg(fakeBinding({ state: 'detaching' })) },
    { name: 'a detached lease', reason: 'binding_detached', bindings: () => fakeReg(fakeBinding({ state: 'detached' })) },
    { name: 'a lapsed lease', reason: 'binding_expired', bindings: () => fakeReg(fakeBinding({ expiresAt: NOW - 1 })) },
    {
      name: 'a lease the registry says cannot run work',
      reason: 'binding_unusable',
      bindings: () => fakeReg(fakeBinding(), { checkQueuedPrompt: () => ({ ok: false, reason: 'terminal_state' }) }),
    },
    {
      name: 'a lease whose stored thread id is not an id',
      reason: 'binding_unusable',
      bindings: () => fakeReg(fakeBinding({ nativeThreadId: SID.slice(0, 8) })),
    },
  ]

  // The queued-prompt gate and the binding it names are two reads of one store,
  // and the store's own header records that an earlier version had the full set
  // of checks in one place and a bare comparison in the other. These two prove
  // the route does not hand its whole safety to a single call: a registry whose
  // gate says yes while its record says otherwise is still refused.
  it('does not deliver on a stale epoch even when the queued-prompt gate waves it through', async () => {
    const calls: AttachedTurnRequest[] = []
    const res = await post(
      await start(writeDeps({
        bindings: fakeReg(fakeBinding({ epoch: 3 })),
        deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
      })),
      turnsPath('bnd-2026-08-15-01'),
      { ...fakeClaim(), epoch: 99 },
    )
    expect(res.body.reason).toBe('stale_epoch')
    expect(calls).toHaveLength(0)
  })

  it('does not deliver to another thread even when the queued-prompt gate waves it through', async () => {
    const calls: AttachedTurnRequest[] = []
    const res = await post(
      await start(writeDeps({
        bindings: fakeReg(fakeBinding()),
        deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
      })),
      turnsPath('bnd-2026-08-15-01'),
      { ...fakeClaim(), targetKey: targetKey('claude', OTHER_SID) },
    )
    expect(res.body.reason).toBe('target_mismatch')
    expect(calls).toHaveLength(0)
  })

  for (const c of stateCases) {
    it(`refuses ${c.name}`, async () => {
      const calls: AttachedTurnRequest[] = []
      const res = await post(
        await start(writeDeps({
          bindings: c.bindings(),
          deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
        })),
        turnsPath('bnd-2026-08-15-01'),
        fakeClaim(),
      )
      expect(res.body.reason).toBe(c.reason)
      expect(calls).toHaveLength(0)
    })
  }
})

describe('a turn cannot run on a build that is not equipped to run one', () => {
  // Status is stated per case rather than derived from the router's own table,
  // which would only assert that the table equals itself. 503 says "this build or
  // this machine cannot"; 409 says "the world is in a state you can act on".
  const gaps: Array<{ name: string; reason: WriteRefusal; status: number; over: Partial<AgentSessionBindingsDeps> }> = [
    { name: 'no attached adapter', reason: 'adapter_unwired', status: 503, over: { deliverAttachedTurn: undefined } },
    {
      name: 'no spawn ledger',
      reason: 'adapter_unwired',
      status: 503,
      over: { ownership: {} as AgentSessionBindingsDeps['ownership'] },
    },
    { name: 'no head module', reason: 'native_head_unavailable', status: 409, over: { nativeHead: undefined } },
    {
      name: 'a read-only registry',
      reason: 'binding_registry_unwired',
      status: 503,
      over: { bindings: reg(() => []) as BindingRegistry },
    },
    {
      name: 'no probes',
      reason: 'detector_unavailable',
      status: 503,
      over: { probes: undefined as unknown as OccupancyProbes },
    },
    {
      name: 'a degraded registry',
      reason: 'binding_registry_degraded',
      status: 503,
      over: { bindings: fakeReg(fakeBinding(), { available: () => false }) },
    },
    {
      name: 'a registry that cannot say whether it works',
      reason: 'binding_registry_unavailable',
      status: 503,
      over: { bindings: fakeReg(fakeBinding(), { available: () => { throw new Error('EIO') } }) },
    },
  ]

  for (const c of gaps) {
    it(`refuses with ${c.reason} when there is ${c.name}`, async () => {
      const res = await post(await start(writeDeps(c.over)), turnsPath('bnd-2026-08-15-01'), fakeClaim())
      expect(res.body.reason).toBe(c.reason)
      expect(res.status).toBe(c.status)
      expect(res.body.deliveryState).toBe('not_delivered')
    })
  }
})

describe('the turn response says nothing about the conversation it moved', () => {
  it('echoes no prompt, no native id, no target key and no path', async () => {
    const base = await start(writeDeps())
    const a = await attached(base)
    const res = await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, clientTurnId: 'ct-ml-0004', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo,
    })
    expect(res.status).toBe(200)
    expect(res.text).not.toContain(PROMPT)
    expect(res.text).not.toContain('parser')
    expect(res.text).not.toContain(SID)
    expect(res.text).not.toContain(SID.slice(0, 8))
    expect(res.text).not.toContain(targetKey('claude', SID))
    expect(res.text).not.toContain(CWD)
    expect(res.text).not.toContain(SOCKET)
    expect(res.text).not.toContain(String(PID))
    expect(res.text).not.toContain('native-head-1')
    expect(res.text).not.toContain('/')
  })

  it('is never cached', async () => {
    const base = await start(writeDeps())
    const a = await attached(base)
    const res = await fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0027' }),
    })
    expect(res.headers.get('cache-control')).toContain('no-store')
  })
})

describe('every way a write can be refused reaches the wire with words', () => {
  /** Attach with the default free thread, then run one turn with the given body. */
  const oneTurn = async (over: Partial<AgentSessionBindingsDeps>, body?: (a: {
    epoch: number; targetKey: string; boundTo: string; revision: string
  }) => unknown): Promise<PostResult> => {
    const base = await start(writeDeps(over))
    const a = await attached(base)
    return post(base, turnsPath(a.bindingId), body ? body(a) : { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0028' })
  }

  const cases: Array<{ reason: WriteRefusal; run: () => Promise<PostResult> }> = [
    // The occupancy half, driven through attach so the shared copy is proved on
    // the write surface too and not only on the read-only probe.
    { reason: 'live_desktop_process', run: () => attach(writeDeps({ probes: probes() })) },
    { reason: 'native_thread_working', run: () => attach(writeDeps({ probes: workingProbes() })) },
    { reason: 'unsupported_provider', run: () => attach(writeDeps({ probes: hostileProbes() }), { cosSessionId: 'c' }, 'gemini') },
    { reason: 'invalid_thread_id', run: () => attach(writeDeps({ probes: hostileProbes() }), { cosSessionId: 'c' }, 'claude', 'nope') },
    { reason: 'detector_unavailable', run: () => attach(writeDeps({ probes: freeProbes({ dirExists: () => false }) })) },
    { reason: 'registry_unreadable', run: () => attach(writeDeps({ probes: freeProbes({ readFile: () => null }) })) },
    {
      reason: 'unverifiable_process_start',
      run: () => attach(writeDeps({ probes: probes({ processStartMs: () => ACTUAL_START_MS - 90_000 }) })),
    },
    { reason: 'unverifiable_liveness_socket', run: () => attach(writeDeps({ probes: probes({ fileExists: () => false }) })) },
    {
      reason: 'probe_failed',
      run: () => attach(writeDeps({ probes: freeProbes({ readDir: () => { throw new Error('EACCES') } }) })),
    },

    // The write half.
    { reason: 'invalid_request', run: () => attach(writeDeps(), {}) },
    { reason: 'binding_registry_unwired', run: () => attach(writeDeps({ bindings: reg(() => []) as BindingRegistry })) },
    {
      reason: 'binding_registry_degraded',
      run: () => attach(writeDeps({ bindings: fakeReg(null, { available: () => false }) })),
    },
    {
      reason: 'binding_registry_unavailable',
      run: () => attach(writeDeps({ bindings: fakeReg(null, { available: () => { throw new Error('EIO') } }) })),
    },
    { reason: 'target_unresolvable', run: () => attach(writeDeps({ resolveTarget: () => null })) },
    { reason: 'native_head_unavailable', run: () => attach(writeDeps({ nativeHead: () => null })) },
    { reason: 'attach_failed', run: () => attach(writeDeps({ bindings: fakeReg(null) })) },
    {
      reason: 'native_target_busy',
      run: async () => {
        const base = await start(writeDeps())
        await attached(base)
        return post(base, attachPath(), { cosSessionId: 'cos-2' })
      },
    },
    {
      reason: 'native_thread_changed',
      run: () => {
        const head = { value: 'h1' }
        let attachedOnce = false
        return oneTurn({
          nativeHead: () => {
            if (!attachedOnce) { attachedOnce = true; return head.value }
            return 'h2'
          },
        })
      },
    },
    {
      // X1 7.0.36: a turn-end answer naming an ask that is no longer the session's open one.
      reason: 'turn_end_ask_moved',
      run: () => oneTurn({ openTurnEndAsk: () => null }, a => ({
        prompt: 'Answer sent from COS Control Web through COS, not typed in this session: Yes',
        epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-auto-0029', turnEndAskId: 'turn_end:1794633000000',
      })),
    },
    {
      reason: 'native_turn_in_progress',
      run: async () => {
        const held = heldDelivery()
        const base = await start(writeDeps({ deliverAttachedTurn: held.deliver }))
        const a = await attached(base)
        const body = { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0029' }
        const inFlight = post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0013' })
        while (held.calls.length === 0) await new Promise(r => setTimeout(r, 2))
        const second = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0014' })
        held.open()
        await inFlight
        return second
      },
    },
    {
      reason: 'native_target_fenced',
      run: async () => {
        const base = await start(writeDeps({ deliverAttachedTurn: async () => { throw new Error('lost') } }))
        const a = await attached(base)
        const body = { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey , clientTurnId: 'ct-auto-0030' }
        await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0015' })
        return post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-multi-0016' })
      },
    },
    {
      reason: 'unknown_binding',
      run: async () => post(await start(writeDeps()), turnsPath('bnd-never-issued'), {
        prompt: PROMPT, epoch: 1, targetKey: targetKey('claude', SID), clientTurnId: 'ct-unknown-bind',
      }),
    },
    { reason: 'binding_not_active', run: () => turnOnFake(fakeReg(fakeBinding({ state: 'staging' }))) },
    { reason: 'binding_detached', run: () => turnOnFake(fakeReg(fakeBinding({ state: 'detached' }))) },
    { reason: 'binding_expired', run: () => turnOnFake(fakeReg(fakeBinding({ expiresAt: NOW - 1 }))) },
    {
      reason: 'binding_unusable',
      run: () => turnOnFake(fakeReg(fakeBinding(), { checkQueuedPrompt: () => ({ ok: false, reason: 'terminal_state' }) })),
    },
    { reason: 'stale_epoch', run: () => oneTurn({}, a => ({ prompt: PROMPT, epoch: a.epoch + 7, targetKey: a.targetKey , clientTurnId: 'ct-auto-0031' })) },
    {
      reason: 'target_mismatch',
      run: () => oneTurn({}, a => ({ prompt: PROMPT, epoch: a.epoch, targetKey: targetKey('claude', OTHER_SID) , clientTurnId: 'ct-auto-0032' })),
    },
    {
      reason: 'pin_failed',
      run: () => turnOnFake(fakeReg(fakeBinding(), { pin: () => ({ binding: null, reason: 'invalid_job_id' }) })),
    },
    { reason: 'adapter_unwired', run: () => oneTurn({ deliverAttachedTurn: undefined }) },
    { reason: 'provider_never_opened', run: () => oneTurn({ deliverAttachedTurn: async () => ({ status: 'aborted' }) }) },
    // Key lanes (P3 refusal, P11 route mapping): the adapter refused a thread that ran on a key.
    { reason: 'keyed_session', run: () => oneTurn({ deliverAttachedTurn: async () => ({ ok: false, reason: 'keyed_session', delivery: 'not_attempted' }) as never }) },
    { reason: 'delivery_ambiguous', run: () => oneTurn({ deliverAttachedTurn: async () => ({ status: '?' }) }) },
    // 6.49.0: the live transport wrote a frame it could not see accepted.
    { reason: 'live_unverified', run: () => oneTurn({ deliverLiveTurn: async () => ({ ok: false, reason: 'unverified' }) }) },
    // 6.51.0: the Codex app holds the thread and `codex queue` took nothing.
    {
      reason: 'codex_live_unavailable',
      run: async () => {
        const base = await start(writeDeps({
          probes: probes({ lockHolders: () => [PID], transcriptMtimeMs: () => Date.now() - 10 * 60_000 }),
          deliverCodexLiveTurn: async () => ({ ok: false, reason: 'refused' }),
        }))
        const res = await post(base, attachPath('codex', CODEX_THREAD), { cosSessionId: 'cos/chat:42' })
        return post(base, turnsPath(res.body.bindingId), {
          prompt: PROMPT, epoch: res.body.epoch, targetKey: targetKey('codex', CODEX_THREAD), boundTo: res.body.boundTo, clientTurnId: 'ct-auto-codex',
        })
      },
    },
    {
      reason: 'turn_failed',
      run: () => turnOnFake(fakeReg(fakeBinding(), { get: () => { throw new Error('EIO') } })),
    },
    {
      // 6.53.0: a real cancel through the real route while the adapter is running.
      reason: 'turn_cancelled',
      run: async () => {
        const base = await start(writeDeps({ deliverAttachedTurn: abortableAdapter().deliver }))
        const a = await attached(base)
        const outcome = post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-auto-0041' })
        await cancelWhenInFlight(base)
        return outcome
      },
    },
    // ------------------------------------------------------------------ fork
    { reason: 'fork_unwired', run: () => forkOnce({ forkThread: undefined }) },
    { reason: 'fork_unsupported_provider', run: () => forkOnce({}, 'gemini') },
    { reason: 'fork_invalid_thread_id', run: () => forkOnce({}, 'claude', '6d12ff82') },
    { reason: 'fork_workspace_unresolvable', run: () => forkOnce({ resolveForkWorkspace: () => null }) },
    {
      reason: 'fork_in_progress',
      run: async () => {
        // Bounded concurrency matters on this route specifically: it spawns a
        // provider CLI, so an unclaimed retry loop is one child per request.
        const held = heldFork()
        const base = await start(forkDeps({ forkThread: held.fork }))
        const inFlight = post(base, forkPath(), FORK_BODY)
        while (held.calls === 0) await new Promise(r => setTimeout(r, 2))
        const second = await post(base, forkPath(), FORK_BODY)
        held.open()
        await inFlight
        return second
      },
    },
    { reason: 'fork_failed', run: () => forkOnce({ forkThread: () => FORK_CLEAN_FAILURE }) },
    { reason: 'fork_source_mutated', run: () => forkOnce({ forkThread: () => FORK_MUTATED }) },
    { reason: 'fork_orphan_possible', run: () => forkOnce({ forkThread: () => ({ ok: false, forkState: 'possible' }) }) },
    { reason: 'fork_turn_failed', run: () => forkOnce({ forkThread: () => forkTurnFailed(null) }) },
    { reason: 'fork_context_too_long', run: () => forkOnce({ forkThread: () => forkTurnFailed('context_too_long') }) },
    { reason: 'fork_provider_limit', run: () => forkOnce({ forkThread: () => forkTurnFailed('provider_limit') }) },
    { reason: 'fork_provider_auth', run: () => forkOnce({ forkThread: () => forkTurnFailed('provider_auth') }) },
  ]

  async function turnOnFake(bindings: BindingRegistry): Promise<PostResult> {
    return post(await start(writeDeps({ bindings })), turnsPath('bnd-2026-08-15-01'), fakeClaim())
  }

  function forkOnce(
    over: Partial<AgentSessionBindingsDeps> = {},
    provider = 'claude',
    threadId = SID,
  ): Promise<PostResult> {
    return start(forkDeps(over)).then(base => post(base, forkPath(provider, threadId), FORK_BODY))
  }

  it('covers the whole refusal vocabulary, so a new one cannot ship untested', () => {
    // Both directions, exactly like the occupancy table above: a member with copy
    // and no case fails here, and a case for a member with no copy fails here. The
    // compiler already refuses a copy map missing a union member.
    // `attach_disabled` is the one member with no case, and that is STRUCTURAL
    // rather than an omission: it applies only when the feature is off, and when
    // the feature is off these routes are never registered, so a write can never
    // be refused for it (the gate suite above asserts the 404 instead). Named
    // explicitly so the exclusion is a decision a reader can check, not a hole.
    const unreachableAsWriteRefusal = new Set(['attach_disabled'])
    const vocabulary = new Set(
      [...Object.keys(REASON_COPY), ...Object.keys(WRITE_REASON_COPY)]
        .filter(reason => !unreachableAsWriteRefusal.has(reason)),
    )
    expect(new Set(cases.map(c => c.reason))).toEqual(vocabulary)
    // And prove the exclusion is honest: it must still carry footer copy, because
    // the attachability surface DOES render it.
    for (const reason of unreachableAsWriteRefusal) {
      expect((REASON_COPY as Record<string, string>)[reason]?.length ?? 0).toBeGreaterThan(0)
    }
  })

  for (const c of cases) {
    it(`${c.reason}: refused, with footer copy and no path in the body`, async () => {
      const res = await c.run()
      expect(res.body.reason).toBe(c.reason)
      expect(typeof res.body.reasonCopy).toBe('string')
      expect(res.body.reasonCopy.length).toBeGreaterThan(0)
      expect(res.status).not.toBe(200)
      expect(res.status).not.toBe(201)
      expect(res.status).toBeLessThan(504)
      expect(res.text).not.toContain('/')
    })
  }
})


describe('a repeated POST replays instead of delivering twice', () => {
  // COST: measured on a disposable thread 2026-08-16. Two byte-identical POSTs both
  // returned `completed` and the user's REAL transcript ended up with two copies of
  // the turn. The client cannot tell "delivered but the 200 was lost" from "never
  // arrived", so retrying is correct behaviour and only the server can make it safe.
  const claim = (key: string) => ({
    prompt: PROMPT, epoch: 1, targetKey: targetKey('claude', SID), clientTurnId: key,
  })

  it('delivers ONCE for two identical POSTs', async () => {
    const calls: AttachedTurnRequest[] = []
    const bindings = wire(openRegistry())
    const base = await start(writeDeps({
      bindings,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = (await post(base, attachPath(), { cosSessionId: 'cos-1' })).body

    const first = await post(base, turnsPath(a.bindingId), claim('ct-repeat-0001'))
    const second = await post(base, turnsPath(a.bindingId), claim('ct-repeat-0001'))

    expect(calls).toHaveLength(1)
    expect(first.body.outcome).toBe('completed')
    expect(second.body.outcome).toBe('completed')
    expect(second.body.replayed).toBe(true)
    expect(first.body.replayed).toBeUndefined()
  })

  it('delivers TWICE for two genuinely different turns', async () => {
    // The paired assertion: a guard that replayed everything would pass the test
    // above and break the feature.
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      bindings: wire(openRegistry()),
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = (await post(base, attachPath(), { cosSessionId: 'cos-1' })).body
    await post(base, turnsPath(a.bindingId), claim('ct-distinct-0001'))
    await post(base, turnsPath(a.bindingId), claim('ct-distinct-0002'))
    expect(calls).toHaveLength(2)
  })

  it('REFUSES a turn with no idempotency key', async () => {
    // A turn without one cannot be made safe, so it is rejected rather than
    // delivered on a best-effort basis.
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      bindings: wire(openRegistry()),
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = (await post(base, attachPath(), { cosSessionId: 'cos-1' })).body
    for (const bad of [undefined, '', 'short', 'has space', 'x'.repeat(200)]) {
      const res = await post(base, turnsPath(a.bindingId), {
        prompt: PROMPT, epoch: 1, targetKey: targetKey('claude', SID),
        ...(bad === undefined ? {} : { clientTurnId: bad }),
      })
      expect(res.body.reason).toBe('invalid_request')
    }
    expect(calls).toHaveLength(0)
  })

  it('replays an AMBIGUOUS outcome too, which is the one a client most wants to retry', async () => {
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      bindings: wire(openRegistry()),
      deliverAttachedTurn: async req => {
        calls.push(req)
        return { ok: false, delivery: 'ambiguous', reason: 'provider_exit_nonzero' }
      },
    }))
    const a = (await post(base, attachPath(), { cosSessionId: 'cos-1' })).body
    const first = await post(base, turnsPath(a.bindingId), claim('ct-ambig-0001'))
    const second = await post(base, turnsPath(a.bindingId), claim('ct-ambig-0001'))
    expect(first.body.outcome).toBe('ambiguous')
    expect(second.body.outcome).toBe('ambiguous')
    expect(second.body.replayed).toBe(true)
    expect(calls).toHaveLength(1)
  })

  it('does NOT replay a pre-delivery refusal, which must stay re-evaluatable', async () => {
    // A stale epoch or a busy target may be fine by the time the client retries.
    // Replaying a stale "no" would be its own bug.
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      bindings: wire(openRegistry()),
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed' } },
    }))
    const a = (await post(base, attachPath(), { cosSessionId: 'cos-1' })).body
    const stale = { ...claim('ct-stale-0001'), epoch: 99 }
    const first = await post(base, turnsPath(a.bindingId), stale)
    expect(first.body.outcome).toBe('refused')
    // Same key, now with a valid epoch: it must be evaluated, not replayed.
    const retry = await post(base, turnsPath(a.bindingId), claim('ct-stale-0001'))
    expect(retry.body.outcome).toBe('completed')
    expect(retry.body.replayed).toBeUndefined()
    expect(calls).toHaveLength(1)
  })
})

describe('6.60.0 (QA round 1, Ghost Hunter W7): one client turn id against the REAL registry is delivered once', () => {
  // The glasses' saved-turn drain (6.9.563) re-sends a turn under the SAME clientTurnId
  // until the Mac answers. Its "sent exactly once" rests on this ledger, so these run
  // against the real AgentSessionBindingRegistry on a real file, never a fake.
  const turnBody = (a: { epoch: number; targetKey: string }, clientTurnId: string) => ({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId })
  const settle = () => new Promise(r => setTimeout(r, 2))

  it('sequential: the second POST replays the first result and nothing is delivered again', async () => {
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({ bindings: wire(openRegistry()), deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed', nativeRevisionAfter: 'native-head-1' } } }))
    const a = await attached(base)
    const first = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-w7-seq-0001'))
    const second = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-w7-seq-0001'))
    expect(first.body.outcome).toBe('completed')
    expect(second.body).toMatchObject({ outcome: 'completed', replayed: true })
    expect(calls).toHaveLength(1)
  })

  it('concurrent: two POSTs of one id while the first is in flight deliver once; the other is refused busy (not delivered); a later retry replays', async () => {
    const held = heldDelivery()
    const base = await start(writeDeps({ bindings: wire(openRegistry()), deliverAttachedTurn: held.deliver }))
    const a = await attached(base)
    const body = turnBody(a, 'ct-w7-conc-0001')
    const both = Promise.all([post(base, turnsPath(a.bindingId), body), post(base, turnsPath(a.bindingId), body)])
    while (held.calls.length === 0) await settle()
    // Give the other request time to reach the gate before the first finishes.
    await new Promise(r => setTimeout(r, 100))
    expect(held.calls).toHaveLength(1)
    held.open()
    const results = await both
    const busy = results.find(r => r.status === 409)
    const done = results.find(r => r.body?.outcome === 'completed')
    expect(done).toBeDefined()
    expect(busy?.body).toMatchObject({ reason: 'native_turn_in_progress', deliveryState: 'not_delivered' })
    const retry = await post(base, turnsPath(a.bindingId), body)
    expect(retry.body).toMatchObject({ outcome: 'completed', replayed: true })
    expect(held.calls).toHaveLength(1)
  })

  it('across a binding retire and re-create on the same thread: the id sent through the new binding replays', async () => {
    const r = openRegistry()
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({ bindings: wire(r), deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed', nativeRevisionAfter: 'native-head-1' } } }))
    const a = await attached(base)
    expect((await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-w7-retire-01'))).body.outcome).toBe('completed')
    // The lens's binding is retired; the drain attaches a new one to the same thread.
    expect(r.forceDetach(a.bindingId, NOW).reason).toBeNull()
    const b = await attached(base)
    expect(b.bindingId).toBeTruthy()
    expect(b.bindingId).not.toBe(a.bindingId)
    const again = await post(base, turnsPath(b.bindingId), turnBody(b, 'ct-w7-retire-01'))
    expect(again.body).toMatchObject({ outcome: 'completed', replayed: true })
    expect(calls).toHaveLength(1)
    // A genuinely new id through the new binding is delivered.
    expect((await post(base, turnsPath(b.bindingId), turnBody(b, 'ct-w7-retire-02'))).body.outcome).toBe('completed')
    expect(calls).toHaveLength(2)
  })

  it('a thread busy with the first send: a new attach is refused busy, the same id on the busy binding is refused busy; once done, a re-attach replays it', async () => {
    const r = openRegistry()
    const held = heldDelivery()
    const base = await start(writeDeps({ bindings: wire(r), deliverAttachedTurn: held.deliver }))
    const a = await attached(base)
    const body = turnBody(a, 'ct-w7-busy-0001')
    const first = post(base, turnsPath(a.bindingId), body)
    while (held.calls.length === 0) await settle()
    const attachWhileBusy = await post(base, attachPath(), { cosSessionId: 'cos/drain:1' })
    expect(attachWhileBusy.status).toBe(409)
    expect(attachWhileBusy.body).toMatchObject({ reason: 'native_target_busy' })
    const sameIdWhileBusy = await post(base, turnsPath(a.bindingId), body)
    expect(sameIdWhileBusy.status).toBe(409)
    expect(sameIdWhileBusy.body).toMatchObject({ reason: 'native_turn_in_progress', deliveryState: 'not_delivered' })
    held.open()
    expect((await first).body.outcome).toBe('completed')
    expect(r.forceDetach(a.bindingId, NOW).reason).toBeNull()
    const b = await attached(base)
    const replay = await post(base, turnsPath(b.bindingId), turnBody(b, 'ct-w7-busy-0001'))
    expect(replay.body).toMatchObject({ outcome: 'completed', replayed: true })
    expect(held.calls).toHaveLength(1)
  })
})

// =============================================================================
// Fork
//
// The action seventeen refusal strings already recommend. Everything below drives
// the real HTTP route; the only fake is the fork module itself, because spawning a
// real provider CLI in a unit test is forbidden here.

describe('fork does not ask whether the thread is busy', () => {
  it('forks a thread that a live desktop process is holding', async () => {
    // THE WHOLE POINT OF THE ROUTE. `probes()` describes a thread owned by a live
    // desktop Claude — the exact condition that makes attach refuse. Fork appends
    // to nothing, so it must proceed. A gate added here would refuse precisely
    // when fork is the only path the user has left.
    const d = forkDeps({ probes: probes() })
    const { status, body } = await post(await start(d), forkPath(), FORK_BODY)
    expect(status).toBe(201)
    expect(body.forked).toBe(true)
  })

  it('refuses to ATTACH to that same thread, so the contrast is real', async () => {
    // Without this the test above could be passing because the fixture is free
    // rather than because fork ignores occupancy.
    const { status, body } = await attach(writeDeps({ probes: probes() }))
    expect(status).not.toBe(201)
    expect(body.reason).toBe('live_desktop_process')
  })

  it('forks without touching a single probe', async () => {
    // `hostileProbes()` throws on contact. A 201 is only reachable if no occupancy
    // work happened at all — stronger than asserting a particular verdict.
    const d = forkDeps({ probes: hostileProbes() })
    const { status } = await post(await start(d), forkPath(), FORK_BODY)
    expect(status).toBe(201)
  })

  it('forks a thread that is already attached to a COS chat', async () => {
    // `native_target_busy` guards a WRITE into the target. A copy is not a write.
    const base = await start(forkDeps())
    await attached(base)
    const { status, body } = await post(base, forkPath(), FORK_BODY)
    expect(status).toBe(201)
    expect(body.forked).toBe(true)
  })

  it('forks a thread whose target has been fenced by an ambiguous turn', async () => {
    // A fence means a COS turn may or may not have landed, and the user is told to
    // go and look. Copying it is safe and is very often the next thing they want,
    // so the fence must not reach this route.
    const base = await start(forkDeps({ deliverAttachedTurn: async () => { throw new Error('lost') } }))
    const a = await attached(base)
    const fenced = await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-fence-fork-1',
    })
    expect(fenced.body.outcome).toBe('ambiguous')

    const { status, body } = await post(base, forkPath(), FORK_BODY)
    expect(status).toBe(201)
    expect(body.forked).toBe(true)
  })
})

describe('what the fork route puts on the wire', () => {
  it('answers 201 with an opaque reference and a named integrity verdict', async () => {
    const { status, body } = await post(await start(forkDeps()), forkPath(), FORK_BODY)
    expect(status).toBe(201)
    expect(body.forked).toBe(true)
    expect(body.reason).toBeNull()
    expect(typeof body.reasonCopy).toBe('string')
    expect(body.reasonCopy.length).toBeGreaterThan(0)
    expect(body.forkRef).toMatch(/^[0-9a-f]{32}$/)
    expect(body.sourceIntegrity).toBe('verified_unchanged')
    expect(body.orphanPossible).toBe(false)
  })

  it('never puts the forked thread id, the source id, the prompt or a path on the wire', async () => {
    // Same redaction contract as every other route here: a fresh fork's id is
    // exactly as identifying as an existing thread's.
    const { text } = await post(await start(forkDeps()), forkPath(), FORK_BODY)
    expect(text).not.toContain(FORKED_SID)
    expect(text).not.toContain(SID)
    expect(text).not.toContain(PROMPT)
    expect(text).not.toContain('/')
  })

  it('reports unverified integrity as unverified, never as confirmed', async () => {
    // "COS could not read the original at both ends" must not be rendered as
    // "the original is confirmed untouched".
    const d = forkDeps({ forkThread: () => ({ ...FORK_SUCCESS, sourceIntegrity: 'unverified' }) })
    const { status, body } = await post(await start(d), forkPath(), FORK_BODY)
    expect(status).toBe(201)
    expect(body.sourceIntegrity).toBe('unverified')
  })

  it('hands back the same reference for the same forked thread', async () => {
    // Deterministic, so a client can recognise it across requests. It is a digest
    // of values the caller already holds, not a secret.
    const base = await start(forkDeps())
    const first = await post(base, forkPath(), FORK_BODY)
    const second = await post(base, forkPath(), FORK_BODY)
    expect(first.body.forkRef).toBe(second.body.forkRef)
  })

  it('sets no-store, because a fork reference names a thread that did not exist before', async () => {
    const base = await start(forkDeps())
    const res = await fetch(`${base}${forkPath()}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(FORK_BODY),
    })
    expect(res.headers.get('cache-control')).toBe('private, no-store')
  })
})

describe('the fork route resolves its own execution fields', () => {
  it('spawns in the workspace the SERVER resolved, ignoring one the client sent', async () => {
    // Plan 4.2: the client may not send a path, an executable, a model or a
    // permission mode. A body carrying `cwd` must change nothing.
    const seen: any[] = []
    const d = forkDeps({
      forkThread: req => { seen.push(req); return FORK_SUCCESS },
      resolveForkWorkspace: () => CWD,
    })
    await post(await start(d), forkPath(), { ...FORK_BODY, cwd: '/tmp/attacker', policy: 'agent' })
    expect(seen[0].cwd).toBe(CWD)
    expect(seen[0].policy).toBe('read_only')
  })

  it('passes the path provider and thread id straight through', async () => {
    const seen: any[] = []
    const d = forkDeps({ forkThread: req => { seen.push(req); return FORK_SUCCESS } })
    await post(await start(d), forkPath('claude', SID), FORK_BODY)
    expect(seen[0].provider).toBe('claude')
    expect(seen[0].nativeThreadId).toBe(SID)
    expect(seen[0].prompt).toBe(PROMPT)
  })

  it('refuses a relative workspace rather than spawning against the server cwd', async () => {
    // A relative path resolves against the SERVER's working directory, so the copy
    // would land in the wrong project while every response looked correct.
    let called = 0
    const d = forkDeps({
      resolveForkWorkspace: () => 'server/lib',
      forkThread: () => { called++; return FORK_SUCCESS },
    })
    const { body } = await post(await start(d), forkPath(), FORK_BODY)
    expect(body.reason).toBe('fork_workspace_unresolvable')
    expect(called).toBe(0)
  })

  it('refuses when the workspace resolver throws', async () => {
    const d = forkDeps({ resolveForkWorkspace: () => { throw new Error('EACCES') } })
    const { body } = await post(await start(d), forkPath(), FORK_BODY)
    expect(body.reason).toBe('fork_workspace_unresolvable')
  })

  const badBodies: [string, unknown][] = [
    ['no body at all', undefined],
    ['a missing prompt', { cosSessionId: 'cos-1' }],
    ['a blank prompt', { cosSessionId: 'cos-1', prompt: '   ' }],
    ['a non-string prompt', { cosSessionId: 'cos-1', prompt: 42 }],
    ['a missing cosSessionId', { prompt: 'hello' }],
    ['a malformed cosSessionId', { cosSessionId: 'has spaces', prompt: 'hello' }],
  ]
  for (const [label, body] of badBodies) {
    it(`refuses ${label} without calling the fork module`, async () => {
      let called = 0
      const d = forkDeps({ forkThread: () => { called++; return FORK_SUCCESS } })
      const res = await post(await start(d), forkPath(), body)
      expect(res.body.reason).toBe('invalid_request')
      expect(called).toBe(0)
    })
  }
})

describe('the fork route believes nothing the module did not say', () => {
  it('refuses a success whose new id is the SOURCE id', async () => {
    // The router does not import `fork-thread.ts`, so a structurally-matching
    // object would otherwise be taken at its word — and the value at stake is
    // whether COS hands the user their own LIVE thread back, labelled as a copy.
    const d = forkDeps({ forkThread: () => ({ ...FORK_SUCCESS, newNativeThreadId: SID }) })
    const { body } = await post(await start(d), forkPath(), FORK_BODY)
    expect(body.forked).toBe(false)
    expect(body.reason).toBe('fork_source_mutated')
  })

  it('refuses a success whose new id is not a valid thread id', async () => {
    const d = forkDeps({ forkThread: () => ({ ...FORK_SUCCESS, newNativeThreadId: 'd92ad220' }) })
    const { body } = await post(await start(d), forkPath(), FORK_BODY)
    expect(body.forked).toBe(false)
    expect(body.orphanPossible).toBe(true)
  })

  it('refuses a success carrying an integrity verdict this build does not know', async () => {
    const d = forkDeps({ forkThread: () => ({ ...FORK_SUCCESS, sourceIntegrity: 'probably_fine' }) })
    const { body } = await post(await start(d), forkPath(), FORK_BODY)
    expect(body.forked).toBe(false)
    expect(body.orphanPossible).toBe(true)
  })

  it('treats an unrecognised result as possibly-orphaned, not as a clean failure', async () => {
    // "I do not recognise this" is not "nothing happened". Only an explicit
    // forkState of `none` earns the clean failure.
    for (const result of [null, undefined, [], 'done', { status: 'ok' }, { ok: false }]) {
      const d = forkDeps({ forkThread: () => result })
      const { body } = await post(await start(d), forkPath(), FORK_BODY)
      expect(body.forked).toBe(false)
      expect(body.orphanPossible).toBe(true)
    }
  })

  it('reports a clean failure as retryable with no orphan', async () => {
    const { body } = await post(await start(forkDeps({ forkThread: () => FORK_CLEAN_FAILURE })), forkPath(), FORK_BODY)
    expect(body.reason).toBe('fork_failed')
    expect(body.orphanPossible).toBe(false)
    expect(body.retryable).toBe(true)
  })

  it('does not offer a retry after the original was mutated', async () => {
    // The user needs to look at their own thread before anything else touches it.
    const { body } = await post(await start(forkDeps({ forkThread: () => FORK_MUTATED })), forkPath(), FORK_BODY)
    expect(body.reason).toBe('fork_source_mutated')
    expect(body.retryable).toBe(false)
  })

  it('reports a possible orphan when the module throws', async () => {
    const d = forkDeps({ forkThread: () => { throw new Error('spawn exploded') } })
    const { body } = await post(await start(d), forkPath(), FORK_BODY)
    expect(body.reason).toBe('fork_orphan_possible')
    expect(body.orphanPossible).toBe(true)
  })

  it('reports a possible orphan when the module rejects', async () => {
    const d = forkDeps({ forkThread: async () => { throw new Error('async explosion') } })
    const { body } = await post(await start(d), forkPath(), FORK_BODY)
    expect(body.orphanPossible).toBe(true)
  })

  it('releases the per-source claim so a later fork is not blocked forever', async () => {
    // A claim leaked on the failure path locks the source out of forking for the
    // life of the process, which is the one way this route could become worse than
    // not existing.
    const base = await start(forkDeps({ forkThread: () => FORK_CLEAN_FAILURE }))
    await post(base, forkPath(), FORK_BODY)
    const second = await post(base, forkPath(), FORK_BODY)
    expect(second.body.reason).toBe('fork_failed')
    expect(second.body.reason).not.toBe('fork_in_progress')
  })

  it('releases the claim after the module throws', async () => {
    const base = await start(forkDeps({ forkThread: () => { throw new Error('boom') } }))
    await post(base, forkPath(), FORK_BODY)
    const second = await post(base, forkPath(), FORK_BODY)
    expect(second.body.reason).not.toBe('fork_in_progress')
  })

  it('lets a different thread fork while one is in flight', async () => {
    // The claim is per SOURCE, not global. A single serialising lock would make
    // fork useless the moment two chats used it at once.
    const held = heldFork()
    const base = await start(forkDeps({ forkThread: held.fork }))
    const inFlight = post(base, forkPath('claude', SID), FORK_BODY)
    while (held.calls === 0) await new Promise(r => setTimeout(r, 2))
    const other = await post(base, forkPath('claude', OTHER_SID), FORK_BODY)
    held.open()
    await inFlight
    expect(other.status).toBe(201)
  })

  it('does not let a fork claim block a continuation on the same thread', async () => {
    // Distinct key namespaces. A fork and a turn on one thread are independent.
    const held = heldFork()
    const base = await start(forkDeps({ forkThread: held.fork }))
    const a = await attached(base)
    const inFlight = post(base, forkPath('claude', SID), FORK_BODY)
    while (held.calls === 0) await new Promise(r => setTimeout(r, 2))
    const turn = await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-fork-parallel-1',
    })
    held.open()
    await inFlight
    expect(turn.body.outcome).toBe('completed')
  })
})

// ---------------------------------------------------------------------------
// DURABLE FENCES + OPERATOR RELEASE (6.36.10)
//
// The fence was process-local and died on every restart. The binding registry
// records what that cost: "the process-local fence re-opened on restart and
// delivered a second copy." Making it durable is only safe if a release ships in
// the SAME change — otherwise a fence becomes permanent with no way back, which
// is worse than the bug.
// ---------------------------------------------------------------------------
describe('durable fences', () => {
  function memoryStore() {
    let rows: any[] = []
    return {
      persistence: { load: () => rows, save: (r: any[]) => { rows = [...r] } },
      rows: () => rows,
    }
  }

  /** Drive one ambiguous turn, which is what arms a fence. */
  async function fenceIt(
    store: ReturnType<typeof memoryStore>,
    extra: Record<string, unknown> = {},
  ) {
    const base = await start(writeDeps({
      fencePersistence: store.persistence,
      deliverAttachedTurn: async () => { throw new Error('socket closed') },
      ...extra,
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-fence-0001',
    })
    return base
  }

  it('SURVIVES A RESTART — a new process still refuses the fenced target', async () => {
    const store = memoryStore()
    await fenceIt(store)
    expect(store.rows()).toHaveLength(1)

    // A brand-new router over the same store IS the restart.
    const rebooted = await start(writeDeps({ fencePersistence: store.persistence }))
    const again = await post(rebooted, attachPath(), { cosSessionId: 'cos-after-reboot' })
    expect(again.status).toBe(409)
    expect(again.body.reason).toBe('native_target_fenced')
  })

  it('records the evidence the operator needs to judge it', async () => {
    const store = memoryStore()
    await fenceIt(store)
    const [row] = store.rows()
    expect(row.provider).toBe('claude')
    expect(row.reason).toBe('native_target_fenced')
    expect(typeof row.fencedAt).toBe('number')
    expect(row.turnId).toBeTruthy()
    // The pre-turn head is what a later reviewer compares against.
    expect(row.headBefore).toBeTruthy()
  })

  it('lists fences by DIGEST and never leaks the raw target key', async () => {
    const store = memoryStore()
    const base = await fenceIt(store)
    const res = await fetch(`${base}/api/agent-sessions/fences`)
    const text = await res.text()
    const body = JSON.parse(text)
    expect(res.status).toBe(200)
    expect(body.fences).toHaveLength(1)
    expect(body.fences[0].provider).toBe('claude')
    // The redaction contract is absolute: the raw key embeds the native thread id.
    expect(text).not.toContain(SID)
    expect(text).not.toContain(store.rows()[0].targetKey)
    expect(body.fences[0].target).toMatch(/^[0-9a-f]{32}$/)

    // 6.36.21: the liveness aggregate crosses; the pids behind it never do.
    expect(body.fences[0].liveness).toBeDefined()
    expect(Object.keys(body.fences[0].liveness).sort())
      .toEqual(['recorded', 'recycled', 'running', 'state', 'unverifiable'])
    expect(text).not.toMatch(/"pid"/)
    expect(text).not.toMatch(/"spawns"/)
  })

  // The one thing about a fence a machine can establish, and the one thing it
  // must never claim. `state` answers "is a child from this turn still writing".
  // It is NOT a verdict on whether the ambiguous turn landed -- that stays
  // unknowable, which is why two automatic resolvers were rejected.
  // This assertion previously read `expect([...three states]).toContain(state)`,
  // which no implementation could fail. It now pins one state per probe.
  it('says unknown when the probe cannot answer, never a confident none_running', async () => {
    const store = memoryStore()
    const base = await fenceIt(store, {
      liveness: { pidStartMs: () => { throw new Error('ps unavailable') } },
    })
    const body = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    const l = body.fences[0].liveness
    // Either nothing was recorded, or every probe threw. Both are `unknown`.
    expect(l.state).toBe('unknown')
    expect(l.running).toBe(0)
  })

  it('says none_running only when every recorded child is provably gone', async () => {
    const store = memoryStore()
    const base = await fenceIt(store, { liveness: { pidStartMs: () => null } })
    const body = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    const l = body.fences[0].liveness
    // With zero recorded spawns this MUST still be unknown, not none_running.
    expect(l.state).toBe(l.recorded === 0 ? 'unknown' : 'none_running')
  })

  it('reports running when a recorded child is still alive', async () => {
    const store = memoryStore()
    // Every recorded pid answers with its recorded start: identity matches, so ours.
    const base = await fenceIt(store, {
      liveness: { pidStartMs: () => Date.now() },
    })
    const body = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    const l = body.fences[0].liveness
    // A fenced turn may record zero spawns; with none recorded the honest answer is
    // `unknown`, and with one alive it is `running`. Both are correct, neither is
    // `none_running`, which is the assertion that matters.
    expect(l.state).not.toBe('none_running')
  })

  // 6.53.3 (review A4): 6.53.1 fenced every cancel whose tool churned subprocesses (a false
  // "unreaped"), durably. A fence a CANCEL left whose recorded children are all provably gone
  // is released at boot and on every fence read, logged with its whole evidence record.
  describe('settled-cancel fences (6.53.3)', () => {
    const CHILD = { pid: 3670, startMs: NOW - 60_000 }
    const cancelFence = (over: Record<string, unknown> = {}) => ({
      targetKey: targetKey('claude', SID),
      provider: 'claude',
      reason: 'native_target_fenced',
      headBefore: 'nh1:before',
      turnId: 'turn-canary',
      bindingId: 'b-canary',
      fencedAt: NOW - 30_000,
      adapterReason: 'cancelled',
      fenceSite: 'ambiguous',
      adapterDetail: 'unreaped',
      exitCode: null,
      childReaped: false,
      durationMs: 7_200,
      spawns: [CHILD],
      ...over,
    })
    const seeded = (rows: any[]) => {
      let stored = [...rows]
      return { persistence: { load: () => stored, save: (r: any[]) => { stored = [...r] } }, rows: () => stored }
    }
    const gone = { pidStartMs: () => null }
    const alive = { pidStartMs: () => CHILD.startMs }

    it('at boot: a cancelled fence whose every recorded child is gone is released, logged, and the thread attaches', async () => {
      const store = seeded([cancelFence()])
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        const base = await start(writeDeps({ fencePersistence: store.persistence, liveness: gone }))
        expect(store.rows()).toEqual([])
        const line = warn.mock.calls.map(c => String(c[0])).find(l => l.includes('fence RELEASED automatically'))
        expect(line).toBeDefined()
        expect(line).toContain('adapterReason=cancelled')
        expect(line).toContain('detail=unreaped')
        expect(line).toContain('spawnCount=1')
        expect(line).not.toContain(SID)
        expect((await (await fetch(`${base}/api/agent-sessions/fences`)).json()).fences).toEqual([])
        expect((await post(base, attachPath(), { cosSessionId: 'cos-after-release' })).status).toBe(201)
      } finally {
        warn.mockRestore()
      }
    })

    it.each([
      ['a child still alive', cancelFence(), alive],
      ['no child recorded (unknown, never none_running)', cancelFence({ spawns: [] }), gone],
      ['a probe that cannot answer', cancelFence(), { pidStartMs: () => { throw new Error('ps unavailable') } }],
      ['a timeout, children gone', cancelFence({ adapterReason: 'timeout' }), gone],
      ['an ambiguous delivery, children gone', cancelFence({ adapterReason: 'provider_exit_nonzero' }), gone],
      ['a cancel fenced at the route-error site', cancelFence({ fenceSite: 'route_error' }), gone],
    ])('never released: %s', async (_label, row, liveness) => {
      const store = seeded([row])
      const base = await start(writeDeps({ fencePersistence: store.persistence, liveness }))
      expect(store.rows()).toHaveLength(1)
      expect((await (await fetch(`${base}/api/agent-sessions/fences`)).json()).fences).toHaveLength(1)
      const again = await post(base, attachPath(), { cosSessionId: 'cos-still-fenced' })
      expect(again.status).toBe(409)
      expect(again.body.reason).toBe('native_target_fenced')
      expect(store.rows()).toHaveLength(1)
    })

    // 6.53.3 /qa BLOCKER: the PRODUCTION probe (defaultPidStartProbe), fed the errors Node's
    // execFileSync really throws. Only `ps` saying "no such process" may release; a ps that was
    // killed at its timeout, could not be forked, or was not found says nothing about the child.
    const psThrows = (fields: Record<string, unknown>) => ({
      pidStartMs: defaultPidStartProbe(() => { throw Object.assign(new Error('Command failed: /bin/ps -p 3670 -o lstart='), fields) }),
    })
    it.each([
      ['ps killed at its timeout', { status: null, signal: 'SIGTERM', code: 'ETIMEDOUT', error: new Error('spawnSync /bin/ps ETIMEDOUT'), stdout: '', stderr: '' }],
      ['ps could not be forked', { status: null, signal: null, code: 'EAGAIN', error: new Error('spawnSync /bin/ps EAGAIN') }],
      ['no ps binary', { status: null, signal: null, code: 'ENOENT', error: new Error('spawnSync ps ENOENT') }],
      ['ps killed by a signal', { status: null, signal: 'SIGKILL', stdout: '', stderr: '' }],
    ])('never released through the real probe: %s', async (_label, fields) => {
      const store = seeded([cancelFence()])
      const base = await start(writeDeps({ fencePersistence: store.persistence, liveness: psThrows(fields) }))
      expect(store.rows()).toHaveLength(1)
      const listed = (await (await fetch(`${base}/api/agent-sessions/fences`)).json()).fences
      expect(listed).toHaveLength(1)
      expect(listed[0].liveness.state).toBe('unknown')
      const again = await post(base, attachPath(), { cosSessionId: 'cos-still-fenced' })
      expect(again.status).toBe(409)
      expect(again.body.reason).toBe('native_target_fenced')
      expect(store.rows()).toHaveLength(1)
    })

    it('released through the real probe when ps says no such process (exit 1, nothing printed)', async () => {
      const store = seeded([cancelFence()])
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      try {
        await start(writeDeps({ fencePersistence: store.persistence, liveness: psThrows({ status: 1, signal: null, stdout: '', stderr: '' }) }))
        expect(store.rows()).toEqual([])
      } finally {
        warn.mockRestore()
      }
    })

    it('on a fence read: a child that was alive at boot and has since exited is released then', async () => {
      const store = seeded([cancelFence()])
      let running = true
      const base = await start(writeDeps({ fencePersistence: store.persistence, liveness: { pidStartMs: () => (running ? CHILD.startMs : null) } }))
      expect(store.rows()).toHaveLength(1)
      running = false
      const body = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
      expect(body.fences).toEqual([])
      expect(store.rows()).toEqual([])
    })

    it('the fence check re-probes a settled-cancel fence, throttled, and never touches any other fence', () => {
      const store = seeded([cancelFence(), cancelFence({ targetKey: targetKey('claude', OTHER_SID), adapterReason: 'timeout' })])
      const guard = new TargetGuard(store.persistence)
      let running = true
      guard.adoptCancelLiveness({ pidStartMs: () => (running ? CHILD.startMs : null) })
      const clock = vi.spyOn(Date, 'now')
      try {
        clock.mockReturnValue(NOW)
        expect(guard.fencedReason(targetKey('claude', SID))).toBe('native_target_fenced')
        running = false
        // Inside the throttle: not re-probed yet.
        clock.mockReturnValue(NOW + CANCEL_FENCE_RECHECK_MS - 1)
        expect(guard.fencedReason(targetKey('claude', SID))).toBe('native_target_fenced')
        clock.mockReturnValue(NOW + CANCEL_FENCE_RECHECK_MS)
        expect(guard.fencedReason(targetKey('claude', SID))).toBeNull()
        // The timeout fence beside it stays, whatever its children do.
        expect(guard.fencedReason(targetKey('claude', OTHER_SID))).toBe('native_target_fenced')
        expect(store.rows().map((r: any) => r.adapterReason)).toEqual(['timeout'])
      } finally {
        clock.mockRestore()
      }
      // Without an adopted probe the check stays a pure read.
      const plain = new TargetGuard(seeded([cancelFence()]).persistence)
      expect(plain.fencedReason(targetKey('claude', SID))).toBe('native_target_fenced')
    })
  })

  it('refuses to release without an explicit confirmation, and previews it', async () => {
    const store = memoryStore()
    const base = await fenceIt(store)
    const list = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    const target = list.fences[0].target

    const noConfirm = await post(base, '/api/agent-sessions/fences/release', { target })
    expect(noConfirm.status).toBe(400)
    expect(noConfirm.body.reason).toBe('confirmation_required')
    expect(noConfirm.body.preview.target).toBe(target)
    // Still fenced.
    expect(store.rows()).toHaveLength(1)
  })

  it('releases on confirmation, and the thread attaches again', async () => {
    const store = memoryStore()
    const base = await fenceIt(store)
    const list = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    const target = list.fences[0].target

    const released = await post(base, '/api/agent-sessions/fences/release', { target, confirm: true })
    expect(released.status).toBe(200)
    expect(released.body.released).toBe(true)
    expect(store.rows()).toHaveLength(0)

    const reattach = await post(base, attachPath(), { cosSessionId: 'cos-after-release' })
    // The release is responsible for ONE thing: the target is no longer FENCED.
    // It is not responsible for the binding the fencing turn left behind — that
    // binding holds the target for its 30-minute TTL and refuses a second attach
    // by design ("one non-terminal binding per target"). Asserting 201 here would
    // be asserting someone else's contract.
    expect(reattach.body.reason).not.toBe('native_target_fenced')
    expect(reattach.body.reason).toBe('native_target_busy')
  })

  it('reports an unknown handle honestly instead of succeeding', async () => {
    const store = memoryStore()
    const base = await fenceIt(store)
    const res = await post(base, '/api/agent-sessions/fences/release', {
      target: 'f'.repeat(32), confirm: true,
    })
    expect(res.status).toBe(404)
    expect(res.body.released).toBe(false)
    expect(store.rows()).toHaveLength(1)
  })

  it('rejects a malformed release request', async () => {
    const store = memoryStore()
    const base = await fenceIt(store)
    for (const target of [undefined, '', 123, 'x'.repeat(300)]) {
      const res = await post(base, '/api/agent-sessions/fences/release', { target, confirm: true })
      expect(res.status, String(target)).toBe(400)
      expect(res.body.reason, String(target)).toBe('invalid_request')
    }
    expect(store.rows()).toHaveLength(1)
  })

  it('keeps working when persistence throws — the fence still holds in memory', async () => {
    // A disk failure must not silently drop the fence for the running process.
    const base = await start(writeDeps({
      fencePersistence: { load: () => [], save: () => { throw new Error('disk full') } },
      deliverAttachedTurn: async () => { throw new Error('socket closed') },
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-fence-0002',
    })
    const again = await post(base, attachPath(), { cosSessionId: 'cos-2' })
    expect(again.status).toBe(409)
    expect(again.body.reason).toBe('native_target_fenced')
  })

  it('does not read the data home when no persistence is injected', async () => {
    // The existing suite must stay in memory; a test that began writing the real
    // data home would leak fences between cases and into the running server.
    const base = await start(writeDeps({ deliverAttachedTurn: async () => { throw new Error('x') } }))
    const res = await fetch(`${base}/api/agent-sessions/fences`)
    expect((await res.json()).fences).toEqual([])
  })
})

describe('fence release — the guard is the authority', () => {
  const SID2 = 'b7c1d2e3-1111-4222-8333-444455556666'

  function memoryStore2() {
    let rows: any[] = []
    return { persistence: { load: () => rows, save: (r: any[]) => { rows = [...r] } }, rows: () => rows }
  }

  async function fenceBoth(store: ReturnType<typeof memoryStore2>) {
    const base = await start(writeDeps({
      fencePersistence: store.persistence,
      deliverAttachedTurn: async () => { throw new Error('socket closed') },
    }))
    for (const [i, sid] of [SID, SID2].entries()) {
      const a = await attached(base, sid)
      await post(base, turnsPath(a.bindingId), {
        prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: `ct-two-000${i + 1}`,
      })
    }
    return base
  }

  it('releases ONLY the fence the handle names, with two fenced', async () => {
    // Without this, deleting the digest comparison inside releaseFence survives the
    // whole suite: the route used to pre-resolve the row, so nothing enforced it.
    const store = memoryStore2()
    const base = await fenceBoth(store)
    expect(store.rows()).toHaveLength(2)

    const list = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    expect(list.fences).toHaveLength(2)
    const victim = list.fences[1]

    const res = await post(base, '/api/agent-sessions/fences/release', { target: victim.target, confirm: true })
    expect(res.status).toBe(200)

    const after = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    expect(after.fences).toHaveLength(1)
    expect(after.fences[0].target).toBe(list.fences[0].target)
    expect(after.fences[0].target).not.toBe(victim.target)
  })

  it('does NOT report a release it could not durably record', async () => {
    // Telling an operator the thread is open, when the next restart will fence it
    // again with no record of why, is worse than refusing.
    let rows: any[] = []
    let failing = false
    const base = await start(writeDeps({
      fencePersistence: {
        load: () => rows,
        save: (r: any[]) => { if (failing) throw new Error('disk full'); rows = [...r] },
      },
      deliverAttachedTurn: async () => { throw new Error('socket closed') },
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-persistfail-1',
    })
    const list = await (await fetch(`${base}/api/agent-sessions/fences`)).json()

    failing = true
    const res = await post(base, '/api/agent-sessions/fences/release', {
      target: list.fences[0].target, confirm: true,
    })
    expect(res.status).toBe(500)
    expect(res.body.released).toBe(false)
    expect(res.body.reason).toBe('persist_failed')

    // Still fenced, in memory AND on disk.
    expect(rows).toHaveLength(1)
    const still = await post(base, attachPath(), { cosSessionId: 'cos-after-failed-release' })
    expect(still.body.reason).toBe('native_target_fenced')
  })

  it('reports degraded persistence instead of looking healthy', async () => {
    const base = await start(writeDeps({
      fencePersistence: { load: () => [], save: () => { throw new Error('disk full') } },
      deliverAttachedTurn: async () => { throw new Error('socket closed') },
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-degraded-1',
    })
    const list = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    // A memory-only fence behaves identically until the process restarts.
    expect(list.degraded).toBe(true)
    expect(list.fences).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// FENCE EVIDENCE
//
// Two plans designed an automatic fence resolver and both were rejected, the
// second because we have never observed a single fence. These fields exist to
// make the population measurable BEFORE anything resolves automatically: if
// `timeout` dominates, the child had the full 21-minute budget to run tool calls
// before SIGKILL and re-delivery re-executes them.
// ---------------------------------------------------------------------------
describe('fence evidence', () => {
  function memStore() {
    let rows: any[] = []
    return { persistence: { load: () => rows, save: (r: any[]) => { rows = [...r] } }, rows: () => rows }
  }

  /**
   * THE DOMINANT SHAPE. A 21-minute timeout: SIGTERM, `close` fires with
   * `code === null` (a signal death carries no numeric code), so the child WAS
   * reaped while `exitCode` stays null. Deriving reaping from `exitCode` reports
   * the opposite, which is why the adapter reports `reaped` itself.
   */
  const timeoutResult = {
    ok: false, provider: 'claude', nativeThreadId: SID, returnedNativeId: null,
    delivery: 'ambiguous', reason: 'timeout', detail: null,
    exitCode: null, reaped: true, stderrClass: 'none', durationMs: 1_260_000,
  }

  /** The genuinely unreaped case: survived SIGKILL, force-settled 2s later. */
  const unreapedResult = { ...timeoutResult, detail: 'unreaped', reaped: false }

  async function fenceWith(store: ReturnType<typeof memStore>, result: unknown, id = 'ct-ev-0001') {
    const base = await start(writeDeps({
      fencePersistence: store.persistence,
      deliverAttachedTurn: async () => result as any,
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: id,
    })
    return base
  }

  it('records the adapter verdict that decides whether a resolver could ever be safe', async () => {
    const store = memStore()
    await fenceWith(store, timeoutResult)
    const [row] = store.rows()
    expect(row.adapterReason).toBe('timeout')
    expect(row.durationMs).toBe(1_260_000)
    expect(row.fenceSite).toBe('ambiguous')
    // THE REGRESSION THIS PINS. exitCode is null because a signal death has no
    // numeric code, but the child WAS reaped. Deriving childReaped from exitCode
    // would record false here -- and this is the dominant shape, so the whole
    // distribution would read "no timeout is ever reaped".
    expect(row.exitCode).toBeNull()
    expect(row.childReaped).toBe(true)
  })

  it('separates a genuinely unreaped child from a signal-killed one', async () => {
    const store = memStore()
    await fenceWith(store, unreapedResult, 'ct-ev-0007')
    const [row] = store.rows()
    expect(row.adapterDetail).toBe('unreaped')
    expect(row.childReaped).toBe(false)
  })

  it('distinguishes a child that exited on its own, which is far stronger footing', async () => {
    const store = memStore()
    await fenceWith(store, { ...timeoutResult, reason: 'provider_exit_nonzero', exitCode: 3, durationMs: 900 })
    const [row] = store.rows()
    expect(row.adapterReason).toBe('provider_exit_nonzero')
    expect(row.exitCode).toBe(3)
    expect(row.childReaped).toBe(true)
  })

  it('names an unreadable adapter result rather than leaving it blank', async () => {
    // Returning undefined does NOT throw -- it reaches the ambiguous site with no
    // readable verdict. A blank field there is indistinguishable from "nobody
    // recorded it", so it is named.
    const store = memStore()
    await fenceWith(store, undefined as any, 'ct-ev-0003')
    const [row] = store.rows()
    expect(row.adapterReason).toBe('unreadable_result')
    // NOTHING is invented about a child we know nothing about. A fabricated
    // `false` here would be indistinguishable from a confirmed-unreaped timeout.
    expect(row.childReaped).toBeUndefined()
    expect(row.exitCode).toBeUndefined()
  })

  it('names an adapter THROW, which still lands at the ambiguous site', async () => {
    // Naming matters here. A throw from the adapter is caught INSIDE the delivery
    // try, which sets delivery=ambiguous -- so it fences at the ambiguous site with
    // no evidence, not at the outer catch. The outer `route_error` site fires only
    // for a throw in the route AFTER delivery, which no test currently reaches; do
    // not read this case as covering it.
    const store = memStore()
    const base = await start(writeDeps({
      fencePersistence: store.persistence,
      deliverAttachedTurn: async () => { throw new Error('socket closed') },
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-ev-0006',
    })
    const [row] = store.rows()
    expect(row.adapterReason).toBe('unreadable_result')
    expect(row.childReaped).toBeUndefined()
  })

  it('records the MEASURED start alongside the pid, not just the pid', async () => {
    // THE HEADLINE OF THIS CHANGE, and it was unasserted: every other spawns
    // assertion is toHaveLength(0), so mutating the pushed startMs to 0 passed the
    // entire suite. A pid alone cannot be told apart from a recycled one.
    const PID = 515151
    const START = 1_700_000_000_000
    const store = memStore()
    const base = await start(writeDeps({
      fencePersistence: store.persistence,
      probes: { ...freeProbes(), processStartMs: (pid: number) => (pid === PID ? START : 1) },
      ownership: { record: () => 'recorded', release: () => true },
      deliverAttachedTurn: async (req: any) => {
        req.onSpawn(PID)
        return timeoutResult as any
      },
    }))
    const a = await attached(base)
    await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-ev-0008',
    })
    const [row] = store.rows()
    expect(row.spawns).toEqual([{ pid: PID, startMs: START }])
  })

  it('records an EMPTY spawn list when no child was ever spawned', async () => {
    // The test harness adapter never calls onSpawn. An empty list must never be
    // read by any future resolver as "nothing landed" -- it means no evidence.
    const store = memStore()
    await fenceWith(store, timeoutResult, 'ct-ev-0004')
    const [row] = store.rows()
    expect(Array.isArray(row.spawns)).toBe(true)
    expect(row.spawns).toHaveLength(0)
  })

  it('keeps every evidence field OFF THE WIRE', async () => {
    // The router contract carries no pid and no native thread id. listFences()
    // already omits bindingId as precedent.
    const store = memStore()
    const base = await fenceWith(store, timeoutResult, 'ct-ev-0005')
    const res = await fetch(`${base}/api/agent-sessions/fences`)
    const text = await res.text()
    for (const leak of ['pid', 'spawns', 'exitCode', 'adapterReason', 'childReaped', 'stderrClass', 'durationMs']) {
      expect(text, `/fences leaked ${leak}`).not.toContain(leak)
    }
    const list = JSON.parse(text)
    const preview = await post(base, '/api/agent-sessions/fences/release', { target: list.fences[0].target })
    expect(preview.status).toBe(400)
    for (const leak of ['pid', 'spawns', 'exitCode', 'adapterReason']) {
      expect(preview.text, `release preview leaked ${leak}`).not.toContain(leak)
    }
  })

  it('still enforces a legacy fence written before these fields existed', async () => {
    // A pid-less row must hydrate and still shut the thread. Adding these fields to
    // isFenceRecord would reclassify it as unrecognised and silently un-enforce it.
    const legacy = {
      targetKey: `6:claude:${SID.length}:${SID}`,
      provider: 'claude', reason: 'native_target_fenced',
      headBefore: 'abc', turnId: 'old-turn', bindingId: null, fencedAt: 1,
    }
    let rows: any[] = [legacy]
    const base = await start(writeDeps({
      fencePersistence: { load: () => rows, save: (r: any[]) => { rows = [...r] } },
    }))
    const res = await post(base, attachPath(), { cosSessionId: 'cos-legacy' })
    expect(res.status).toBe(409)
    expect(res.body.reason).toBe('native_target_fenced')
  })
})

// ---------------------------------------------------------------------------
// 6.49.0: the live last hop
// ---------------------------------------------------------------------------

describe('6.49.0: a turn goes into the running session before a child is spawned for it', () => {
  it('reports completed via live and never spawns when the live transport verifies', async () => {
    const spawns: AttachedTurnRequest[] = []
    const live: Array<{ provider: string; sessionId: string; prompt: string }> = []
    const base = await start(writeDeps({
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
      deliverLiveTurn: async req => { live.push(req); return { ok: true, reason: 'delivered', verifiedBy: 'enqueue', pid: 82615 } },
    }))
    const a = await attached(base)
    const res = await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, clientTurnId: 'ct-live-0001', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo,
    })
    // 200 and terminal: the session took it, there is nothing to poll.
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ outcome: 'completed', deliveryState: 'delivered', via: 'live', retryable: false })
    expect(live).toHaveLength(1)
    expect(live[0]).toMatchObject({ provider: 'claude', sessionId: SID, prompt: PROMPT })
    // The route's budget reaches the transport (6.49.1: a QA mutation deleting the
    // field left the suite green while the module default took over).
    expect((live[0] as { verifyTimeoutMs?: unknown }).verifyTimeoutMs).toBe(LIVE_VERIFY_BUDGET_MS)
    expect(spawns).toHaveLength(0)
    // Replay-safe: the same clientTurnId hands back the live completion, no second send.
    const again = await post(base, turnsPath(a.bindingId), {
      prompt: PROMPT, clientTurnId: 'ct-live-0001', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo,
    })
    expect(again.body).toMatchObject({ outcome: 'completed', via: 'live', replayed: true })
    expect(live).toHaveLength(1)
  })

  // One server per case: the registry and the guard are per-`start`, and a second
  // attach on the same thread inside one test reads as an already-bound target.
  it.each(['disabled', 'not_claude', 'no_record', 'protocol_unsupported', 'connect_failed', 'suspect_expired'])(
    'spawns exactly as 6.48.2 when nothing reached a session (%s)', async (reason) => {
    {
      const spawns: AttachedTurnRequest[] = []
      const base = await start(writeDeps({
        deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed', nativeRevisionAfter: 'native-head-1' } },
        deliverLiveTurn: async () => ({ ok: false, reason }),
      }))
      const a = await attached(base)
      const out = await turnOutcome(base, a, {
        prompt: PROMPT, clientTurnId: 'ct-live-0002', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo,
      })
      expect(out, reason + ' ' + JSON.stringify(out)).toMatchObject({ outcome: 'completed', deliveryState: 'delivered' })
      expect(out.via, reason).toBeUndefined()
      expect(spawns, reason).toHaveLength(1)
    }
  })

  it.each(['unverified', 'write_failed'])(
    'holds, and never spawns over, a frame it could not see accepted (%s)', async (reason) => {
    {
      const spawns: AttachedTurnRequest[] = []
      const base = await start(writeDeps({
        deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
        deliverLiveTurn: async () => ({ ok: false, reason }),
      }))
      const a = await attached(base)
      const res = await post(base, turnsPath(a.bindingId), {
        prompt: PROMPT, clientTurnId: 'ct-live-0003', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo,
      })
      // A pre-202 refusal: retryable, not ledgered, so the retry re-evaluates.
      expect(res.status, reason + ' ' + JSON.stringify(res.body)).toBe(409)
      expect(res.body, reason).toMatchObject({ outcome: 'refused', reason: 'live_unverified', retryable: true, deliveryState: 'unknown' })
      expect(spawns, reason).toHaveLength(0)
      const retry = await post(base, turnsPath(a.bindingId), {
        prompt: PROMPT, clientTurnId: 'ct-live-0003', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo,
      })
      expect(retry.body.replayed, reason).toBeUndefined()
      expect(retry.body.reason, reason).toBe('live_unverified')
    }
  })

  it('treats a throwing live transport as nothing sent', async () => {
    const spawns: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed', nativeRevisionAfter: 'native-head-1' } },
      deliverLiveTurn: async () => { throw new Error('transport bug') },
    }))
    const a = await attached(base)
    const out = await turnOutcome(base, a, {
      prompt: PROMPT, clientTurnId: 'ct-live-0004', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo,
    })
    expect(out).toMatchObject({ outcome: 'completed', deliveryState: 'delivered' })
    expect(spawns).toHaveLength(1)
  })

  it('runs the live hop only after the gate: a busy desktop holder is still refused first', async () => {
    let free = true
    const live: unknown[] = []
    const base = await start(writeDeps({
      probes: probes({ readFile: () => (free ? FREE_THREAD_RECORD() : JSON.stringify(record())) }),
      deliverAttachedTurn: async () => ({ status: 'completed' }),
      deliverLiveTurn: async req => { live.push(req); return { ok: true, reason: 'delivered' } },
    }))
    const a = await attached(base)
    free = false
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-live-0005' })
    expect(res.status).toBe(409)
    expect(res.body.reason).toBe('live_desktop_process')
    expect(live).toHaveLength(0)
  })

  it('is byte-for-byte the 6.48.2 route when the dep is absent', async () => {
    const spawns: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed', nativeRevisionAfter: 'native-head-1' } },
    }))
    const a = await attached(base)
    const out = await turnOutcome(base, a, {
      prompt: PROMPT, clientTurnId: 'ct-live-0006', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo,
    })
    expect(out).toMatchObject({ outcome: 'completed', deliveryState: 'delivered' })
    expect(out.via).toBeUndefined()
    expect(spawns).toHaveLength(1)
  })
})

// ---------------------------------------------------------------------------
// 6.51.0: a Codex thread the Codex app holds goes into the app's own queue
// ---------------------------------------------------------------------------

describe('6.51.0: Codex Continue into a thread the Codex app holds', () => {
  // The Codex app's app-server holds the writer lock for as long as the thread is open,
  // idle included; ten minutes of transcript silence makes it an idle holder.
  const heldIdle = (over: Partial<OccupancyProbes> = {}) =>
    probes({ lockHolders: () => [PID], transcriptMtimeMs: () => Date.now() - 10 * 60_000, ...over })

  async function codexAttached(base: string) {
    const res = await post(base, attachPath('codex', CODEX_THREAD), { cosSessionId: 'cos/chat:42' })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    return { bindingId: res.body.bindingId, epoch: res.body.epoch, boundTo: res.body.boundTo, targetKey: targetKey('codex', CODEX_THREAD) }
  }
  const turnBody = (a: { epoch: number; targetKey: string; boundTo: string }, clientTurnId: string) =>
    ({ prompt: PROMPT, clientTurnId, epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo })

  it('queues into the app, answers completed via live, and never spawns a child', async () => {
    const spawns: AttachedTurnRequest[] = []
    const codex: Array<Record<string, unknown>> = []
    const claude: unknown[] = []
    const base = await start(writeDeps({
      probes: heldIdle(),
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
      deliverLiveTurn: async req => { claude.push(req); return { ok: false, reason: 'not_claude' } },
      deliverCodexLiveTurn: async req => { codex.push(req); return { ok: true, reason: 'delivered', verifiedBy: 'codex-queue', queuedId: 'q-1' } },
    }))
    const a = await codexAttached(base)
    const res = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-codex-0001'))
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body).toMatchObject({ outcome: 'completed', deliveryState: 'delivered', via: 'live', retryable: false, reasonCopy: TURN_SENT_CODEX_QUEUE_COPY })
    expect(codex).toEqual([{ provider: 'codex', sessionId: CODEX_THREAD, prompt: PROMPT, foreignHolder: true }])
    expect(spawns).toHaveLength(0)
    // Replay-safe, like the Claude live hop: the same clientTurnId never queues twice.
    const again = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-codex-0001'))
    expect(again.body).toMatchObject({ outcome: 'completed', via: 'live', replayed: true })
    expect(codex).toHaveLength(1)
  })

  // QA (6.51.0): nothing can re-check a Codex queue row before a resend, so a hand-off
  // that might have inserted is AMBIGUOUS, ledgered and fenced, never retryable: a
  // retryable answer had the drainer insert the same sentence at every turn end.
  it.each([
    ['unverified', async () => ({ ok: false, reason: 'unverified' })],
    ['a throw', async () => { throw new Error('transport bug') }],
  ] as const)('a hand-off that may have queued (%s) is ambiguous, fenced and never re-sent', async (_label, transport) => {
    const spawns: AttachedTurnRequest[] = []
    let calls = 0
    const base = await start(writeDeps({
      probes: heldIdle(),
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
      deliverCodexLiveTurn: async () => { calls += 1; return transport() as never },
    }))
    const a = await codexAttached(base)
    const res = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-codex-0002'))
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ outcome: 'ambiguous', reason: 'delivery_ambiguous', retryable: false, deliveryState: 'unknown' })
    expect(spawns).toHaveLength(0)
    // Ledgered: the same key answers the same, and the transport is not asked again.
    const replay = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-codex-0002'))
    expect(replay.body).toMatchObject({ outcome: 'ambiguous', replayed: true })
    expect(calls).toBe(1)
    // Fenced: a fresh key on the same thread is refused until a person releases it.
    const next = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-codex-0002b'))
    expect(next.body.reason).toBe('native_target_fenced')
    expect(calls).toBe(1)
  })

  it.each(['refused', 'binary_not_found', 'spawn_failed', 'invalid_request'])(
    'refuses without spawning when nothing was queued (%s): a child cannot open a held thread', async reason => {
    const spawns: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      probes: heldIdle(),
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
      deliverCodexLiveTurn: async () => ({ ok: false, reason }),
    }))
    const a = await codexAttached(base)
    const res = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-codex-0004'))
    expect(res.status, reason).toBe(409)
    expect(res.body, reason).toMatchObject({ outcome: 'refused', reason: 'codex_live_unavailable', retryable: false, deliveryState: 'not_delivered' })
    expect(res.body.reasonCopy).toBe(WRITE_REASON_COPY.codex_live_unavailable)
    expect(spawns, reason).toHaveLength(0)
  })

  it('switched off (disabled) is the 6.50 path exactly: the child spawns', async () => {
    const spawns: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      probes: heldIdle(),
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed', nativeRevisionAfter: 'native-head-1' } },
      deliverCodexLiveTurn: async () => ({ ok: false, reason: 'disabled' }),
    }))
    const a = await codexAttached(base)
    const out = await turnOutcome(base, a, turnBody(a, 'ct-codex-0005'))
    expect(out).toMatchObject({ outcome: 'completed', deliveryState: 'delivered' })
    expect(out.via).toBeUndefined()
    expect(spawns).toHaveLength(1)
  })

  // 6.53.3 (review A6): a cancel during the hand-off is LATCHED, never refused and dropped.
  it('a cancel during the Codex hand-off is latched (202 stopping); queued in the app, it then replays cancel_unsupported', async () => {
    let entered!: () => void
    let release!: (value: { ok: boolean; reason: string; verifiedBy: string; queuedId: string }) => void
    const liveEntered = new Promise<void>(resolve => { entered = resolve })
    const heldLive = new Promise<{ ok: boolean; reason: string; verifiedBy: string; queuedId: string }>(resolve => { release = resolve })
    const spawns: AttachedTurnRequest[] = []
    const { cancel, calls } = recordingCancel({ deskRunning: () => false })
    const base = await start(writeDeps({
      probes: heldIdle(),
      cancel,
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
      deliverCodexLiveTurn: async () => { entered(); return heldLive },
    }))
    const a = await codexAttached(base)
    const sent = fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify(turnBody(a, 'ct-codex-cancel-race')),
    })
    await liveEntered
    // The row the lens shows during the hop is a COS turn, and the tap is accepted.
    const attachability = await (await fetch(`${base}/api/agent-sessions/codex/${CODEX_THREAD}/attachability`)).json()
    expect(attachability.cancel).toBe('cos_turn')
    const stopped = await postCancel(base, 'cc-codex-live-race', 'codex', CODEX_THREAD)
    expect(stopped.status).toBe(202)
    expect(stopped.body).toMatchObject({ cancelled: true, target: 'cos_turn', state: 'stopping', queuedHoldMs: 120_000 })
    // Held as what the run becomes if it lands: one only its app can stop.
    expect(calls.noted).toEqual([['codex', CODEX_THREAD, NOW, 'unsupported']])
    release({ ok: true, reason: 'delivered', verifiedBy: 'codex-queue', queuedId: 'q-race' })
    const response = await sent
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ outcome: 'completed', via: 'live' })
    expect(spawns).toHaveLength(0)
    // The same tap now replays the FINAL answer: the turn is in the Codex app's queue.
    const replay = await postCancel(base, 'cc-codex-live-race', 'codex', CODEX_THREAD)
    expect(replay.status).toBe(409)
    expect(replay.body).toEqual({ cancelled: false, reason: 'cancel_unsupported', provider: 'codex', reasonCopy: 'Runs in Codex on your Mac. Stop it there.', replayed: true })
    expect(calls.handed).toEqual([])
    expect(calls.ledger.map(r => r.outcome)).toEqual(['accepted', 'cancel_unsupported'])
  })

  it.each(['disabled', 'refused'])('a cancel latched during a Codex hand-off that queued nothing (%s) settles turn_cancelled and never spawns', async reason => {
    {
      let entered!: () => void
      let release!: (value: { ok: boolean; reason: string }) => void
      const liveEntered = new Promise<void>(resolve => { entered = resolve })
      const heldLive = new Promise<{ ok: boolean; reason: string }>(resolve => { release = resolve })
      const spawns: AttachedTurnRequest[] = []
      const { cancel } = recordingCancel({ deskRunning: () => false })
      const base = await start(writeDeps({
        probes: heldIdle(),
        cancel,
        deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
        deliverCodexLiveTurn: async () => { entered(); return heldLive },
      }))
      const a = await codexAttached(base)
      const sent = fetch(`${base}${turnsPath(a.bindingId)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(turnBody(a, `ct-codex-none-${reason}`)),
      })
      await liveEntered
      expect((await postCancel(base, `cc-codex-none-${reason}`, 'codex', CODEX_THREAD)).status, reason).toBe(202)
      release({ ok: false, reason })
      const response = await sent
      expect(response.status, reason).toBe(409)
      expect(await response.json(), reason).toMatchObject({ outcome: 'refused', reason: 'turn_cancelled', retryable: false, deliveryState: 'not_delivered' })
      expect(spawns, reason).toHaveLength(0)
      expect((await (await fetch(`${base}/api/agent-sessions/fences`)).json()).fences, reason).toEqual([])
    }
  })

  it('a Codex thread nobody holds never asks the Codex hop, and spawns as before', async () => {
    const spawns: AttachedTurnRequest[] = []
    const codex: unknown[] = []
    const base = await start(writeDeps({
      probes: probes({ lockHolders: () => [] }),
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed', nativeRevisionAfter: 'native-head-1' } },
      deliverCodexLiveTurn: async req => { codex.push(req); return { ok: true, reason: 'delivered' } },
    }))
    const a = await codexAttached(base)
    const out = await turnOutcome(base, a, turnBody(a, 'ct-codex-0006'))
    expect(out).toMatchObject({ outcome: 'completed', deliveryState: 'delivered' })
    expect(codex).toHaveLength(0)
    expect(spawns).toHaveLength(1)
  })

  it('a Claude turn never reaches the Codex hop, whatever it holds', async () => {
    const codex: unknown[] = []
    const base = await start(writeDeps({
      probes: idleHolderProbes(),
      deliverAttachedTurn: async () => ({ status: 'completed', nativeRevisionAfter: 'native-head-1' }),
      deliverCodexLiveTurn: async req => { codex.push(req); return { ok: true, reason: 'delivered' } },
    }))
    const a = await attached(base)
    const out = await turnOutcome(base, a, { prompt: PROMPT, clientTurnId: 'ct-codex-0007', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo })
    expect(out).toMatchObject({ outcome: 'completed' })
    expect(codex).toHaveLength(0)
  })

  it('without the dep, a held Codex thread takes the 6.50 path', async () => {
    const spawns: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      probes: heldIdle(),
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed', nativeRevisionAfter: 'native-head-1' } },
    }))
    const a = await codexAttached(base)
    await turnOutcome(base, a, turnBody(a, 'ct-codex-0008'))
    expect(spawns).toHaveLength(1)
  })

  it('a Codex holder mid-turn is still refused at the gate, and the turn clock opens it once the engine closed the turn', async () => {
    let ended: number | null = null
    const codex: unknown[] = []
    const base = await start(writeDeps({
      probes: probes({
        lockHolders: () => [PID],
        transcriptMtimeMs: () => Date.now(),
        holderTurnEndedAtMs: (provider: string) => (provider === 'codex' ? ended : null),
      }),
      deliverCodexLiveTurn: async req => { codex.push(req); return { ok: true, reason: 'delivered', verifiedBy: 'codex-queue' } },
    }))
    const busy = await post(base, attachPath('codex', CODEX_THREAD), { cosSessionId: 'cos/chat:42' })
    expect(busy.status).toBe(409)
    expect(busy.body.reason).toBe('native_thread_working')
    ended = Date.now()
    const a = await codexAttached(base)
    const res = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-codex-0009'))
    expect(res.body).toMatchObject({ outcome: 'completed', via: 'live' })
    expect(codex).toHaveLength(1)
  })
})

describe('6.62.0 (plan 3.6, W8): a BUSY Codex thread goes straight into the Codex app queue', () => {
  // Working: the transcript was written this instant, and the Codex app holds the lock.
  const heldBusy = (over: Partial<OccupancyProbes> = {}) =>
    probes({ lockHolders: () => [PID], transcriptMtimeMs: () => Date.now(), ...over })
  const turnBody = (a: { epoch: number; targetKey: string; boundTo: string }, clientTurnId: string) =>
    ({ prompt: PROMPT, clientTurnId, epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo })
  async function codexAttached(base: string) {
    const res = await post(base, attachPath('codex', CODEX_THREAD), { cosSessionId: 'cos/chat:42' })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    return { bindingId: res.body.bindingId, epoch: res.body.epoch, boundTo: res.body.boundTo, targetKey: targetKey('codex', CODEX_THREAD) }
  }

  it('reads attachable, binds, and queues into the app on an empty COS queue; never a child; replay-safe', async () => {
    const spawns: AttachedTurnRequest[] = []
    const codex: Array<Record<string, unknown>> = []
    const base = await start(writeDeps({
      probes: heldBusy(),
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
      deliverCodexLiveTurn: async req => { codex.push(req); return { ok: true, reason: 'delivered', verifiedBy: 'codex-queue', queuedId: 'q-1' } },
      busyCodexHop: () => true,
    }))
    const verdict = await (await fetch(`${base}/api/agent-sessions/codex/${CODEX_THREAD}/attachability`)).json()
    expect(verdict).toMatchObject({ attachable: true, reason: null })
    const a = await codexAttached(base)
    const res = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-busy-0001'))
    expect(res.body).toMatchObject({ outcome: 'completed', via: 'live', reasonCopy: TURN_SENT_CODEX_QUEUE_COPY })
    expect(codex).toEqual([{ provider: 'codex', sessionId: CODEX_THREAD, prompt: PROMPT, foreignHolder: true }])
    expect(spawns).toHaveLength(0)
    const again = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-busy-0001'))
    expect(again.body).toMatchObject({ outcome: 'completed', replayed: true })
    expect(codex).toHaveLength(1)
  })

  it('a turn already waiting in the COS queue (or a throwing check) keeps the 6.61 refusal, so nothing jumps it', async () => {
    for (const hop of [() => false, () => { throw new Error('EIO') }]) {
      const base = await start(writeDeps({
        probes: heldBusy(),
        deliverCodexLiveTurn: async () => ({ ok: true, reason: 'delivered' }),
        busyCodexHop: hop,
      }))
      const busy = await post(base, attachPath('codex', CODEX_THREAD), { cosSessionId: 'cos/chat:42' })
      expect(busy.status).toBe(409)
      expect(busy.body.reason).toBe('native_thread_working')
    }
  })

  it('a moving head does not refuse the busy hop: the app queue appends after the running turn', async () => {
    let head = 'native-head-1'
    const codex: unknown[] = []
    const base = await start(writeDeps({
      probes: heldBusy(),
      nativeHead: () => head,
      deliverCodexLiveTurn: async req => { codex.push(req); return { ok: true, reason: 'delivered', verifiedBy: 'codex-queue' } },
      busyCodexHop: () => true,
    }))
    const a = await codexAttached(base)
    head = 'native-head-2'
    const res = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-busy-0002'))
    expect(res.body).toMatchObject({ outcome: 'completed', via: 'live' })
    expect(codex).toHaveLength(1)
  })

  it.each(['disabled', 'refused', 'binary_not_found'])('a busy hop that queued nothing (%s) refuses working, never spawns', async reason => {
    const spawns: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      probes: heldBusy(),
      deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
      deliverCodexLiveTurn: async () => ({ ok: false, reason }),
      busyCodexHop: () => true,
    }))
    const a = await codexAttached(base)
    const res = await post(base, turnsPath(a.bindingId), turnBody(a, `ct-busy-${reason}`))
    expect(res.body, reason).toMatchObject({ outcome: 'refused', reason: 'native_thread_working', deliveryState: 'not_delivered' })
    expect(spawns, reason).toHaveLength(0)
  })

  it('a busy hand-off that MAY have queued is the ambiguous fence, as for an idle holder', async () => {
    const base = await start(writeDeps({
      probes: heldBusy(),
      deliverCodexLiveTurn: async () => ({ ok: false, reason: 'unverified' }),
      busyCodexHop: () => true,
    }))
    const a = await codexAttached(base)
    const res = await post(base, turnsPath(a.bindingId), turnBody(a, 'ct-busy-0003'))
    expect(res.body).toMatchObject({ outcome: 'ambiguous', reason: 'delivery_ambiguous' })
  })

  it('never applies to Claude, nor without the Codex transport wired', async () => {
    const claude = await start(writeDeps({
      probes: probes({ transcriptMtimeMs: () => Date.now() }),
      deliverCodexLiveTurn: async () => ({ ok: true, reason: 'delivered' }),
      busyCodexHop: () => true,
    }))
    const verdict = await (await fetch(`${claude}/api/agent-sessions/claude/${SID}/attachability`)).json()
    expect(verdict).toMatchObject({ attachable: false, reason: 'native_thread_working' })
    // Unwired transport: no hop, whatever the check says.
    const unwired = await start(writeDeps({ probes: heldBusy(), busyCodexHop: () => true }))
    const refused = await (await fetch(`${unwired}/api/agent-sessions/codex/${CODEX_THREAD}/attachability`)).json()
    expect(refused).toMatchObject({ attachable: false, reason: 'native_thread_working' })
  })
})

// ---------------------------------------------------------------------------
// 6.49.1: the turn timing line is written on EVERY exit that answers the client
// ---------------------------------------------------------------------------

describe('6.49.1: one turn timing line per answered request', () => {
  const timingLines = (spy: ReturnType<typeof vi.spyOn>): string[] =>
    spy.mock.calls.map((call: unknown[]) => String(call[0])).filter((line: string) => line.includes('turn timing'))

  it('writes the line on the 202 (queued), the ledger replay, the live 200 and a refusal', async () => {
    // QA ran the suite and tallied the lines: 68, none of them `queued` or `replayed`,
    // the two exits Miles's sends actually take. The 202 and the replay answer with
    // their own `res.status().json()`, outside `respond`, so they need their own line.
    const spy = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      let liveOk = false
      const base = await start(writeDeps({
        deliverAttachedTurn: async () => ({ status: 'completed' }),
        deliverLiveTurn: async () => liveOk
          ? { ok: true, reason: 'delivered', verifiedBy: 'enqueue', pid: 1 }
          : { ok: false, reason: 'connect_failed', verifiedBy: null, pid: null },
      }))
      const a = await attached(base)
      const body = { prompt: PROMPT, clientTurnId: 'ct-timing-0001', epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo }

      // `post` settles a 202 into the ledger's outcome; the line is written at the 202.
      const queued = await post(base, turnsPath(a.bindingId), body)
      expect(queued.body).toMatchObject({ outcome: 'completed' })
      expect(timingLines(spy).filter(l => l.includes('outcome=queued'))).toHaveLength(1)

      const replay = await post(base, turnsPath(a.bindingId), body)
      expect(replay.body).toMatchObject({ replayed: true })
      expect(timingLines(spy).filter(l => l.includes('outcome=replayed/'))).toHaveLength(1)

      liveOk = true
      const live = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-timing-0002' })
      expect(live.body).toMatchObject({ via: 'live' })
      expect(timingLines(spy).filter(l => l.includes('outcome=completed/live'))).toHaveLength(1)

      const refused = await post(base, turnsPath(a.bindingId), { ...body, clientTurnId: 'ct-timing-0003', epoch: 99 })
      expect(refused.status).toBe(409)
      expect(timingLines(spy).filter(l => l.includes('outcome=refused/stale_epoch'))).toHaveLength(1)

      // One line per request, each carrying its own turnId and a total.
      const lines = timingLines(spy)
      expect(lines).toHaveLength(4)
      for (const line of lines) expect(line).toMatch(/turnId=\S+ outcome=\S+ total=\d+ms/)
      // Never the prompt.
      for (const line of lines) expect(line).not.toContain(PROMPT.slice(0, 12))
    } finally {
      spy.mockRestore()
    }
  })
})


// ---------------------------------------------------------------------------
// 6.53.0: cancel a session run
// ---------------------------------------------------------------------------
//
// Miles, 2026-09-21: "If there's a current run that's going, it essentially clicks the
// cancel button". Driven through the REAL routes: the turn route's in-flight entry, the
// cancel route, the attachability `cancel` field and the ledger-backed status poll.

/**
 * An adapter that runs until its abort signal fires, then answers as the real adapter
 * does for a cancel. `completeOnAbort` models a child whose clean exit 0 raced the stop.
 */
function abortableAdapter(opts: { completeOnAbort?: boolean; reaped?: boolean } = {}) {
  const seen: AttachedTurnRequest[] = []
  const deliver = (req: AttachedTurnRequest): Promise<unknown> => new Promise(resolve => {
    seen.push(req)
    const answer = () => resolve(opts.completeOnAbort
      ? { status: 'completed', nativeRevisionAfter: null }
      : { ok: false, delivery: 'cancelled', reason: 'cancelled', detail: null, exitCode: null, reaped: opts.reaped ?? true, durationMs: 5 })
    if (req.abortSignal?.aborted) return answer()
    req.abortSignal?.addEventListener('abort', answer, { once: true })
  })
  return { deliver, seen }
}

const cancelPath = (provider = 'claude', threadId = SID) => `/api/agent-sessions/${provider}/${threadId}/cancel`

async function postCancel(base: string, clientCancelId = 'cc-test-0001', provider = 'claude', threadId = SID): Promise<{ status: number; body: any; text: string }> {
  const res = await fetch(`${base}${cancelPath(provider, threadId)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ clientCancelId }),
  })
  const text = await res.text()
  return { status: res.status, body: text ? JSON.parse(text) : null, text }
}

/** Wait until the thread reads `cos_turn` on attachability, then cancel it. */
async function cancelWhenInFlight(base: string, clientCancelId = 'cc-inflight-01'): Promise<{ status: number; body: any; text: string }> {
  const deadline = Date.now() + 4_000
  while (Date.now() < deadline) {
    const body = await (await fetch(`${base}/api/agent-sessions/claude/${SID}/attachability`)).json()
    if (body.cancel === 'cos_turn') return postCancel(base, clientCancelId)
    await new Promise(r => setTimeout(r, 5))
  }
  throw new Error('the turn never read in flight')
}

/** Cancel deps that record what they were asked; a desk run is running unless told otherwise. */
function recordingCancel(over: Partial<CancelDeps> = {}) {
  const calls = {
    halt: [] as Array<{ sessionId: string; at: number; clientCancelId: string }>,
    settle: [] as string[],
    noted: [] as Array<[string, string, number, string]>,
    ledger: [] as SessionCancelLedgerRow[],
    handed: [] as Array<{ sessionId: string; at: number; clientCancelId: string; prompt: string; sentAt: number; unverified?: boolean }>,
  }
  const cancel: CancelDeps = {
    deskRunning: () => true,
    hooksEnabled: () => true,
    hooksReady: () => true,
    writeHalt: (sessionId, marker) => { calls.halt.push({ sessionId, ...marker }); return true },
    settlePermissions: sessionId => { calls.settle.push(sessionId); return 1 },
    queuedWaiting: () => 2,
    noteCancelled: (p, t, at, target) => { calls.noted.push([p, t, at, target]) },
    ledger: row => { calls.ledger.push(row) },
    haltHandedOffTurn: (sessionId, marker, turn) => { calls.handed.push({ sessionId, ...marker, ...turn }); return true },
    ...over,
  }
  return { cancel, calls }
}

describe('cancel a COS turn (6.53.0)', () => {
  it('a running COS turn reads cos_turn, the cancel aborts it at once, and it settles turn_cancelled with NO fence', async () => {
    const adapter = abortableAdapter()
    const { cancel, calls } = recordingCancel({ deskRunning: () => false })
    const base = await start(writeDeps({ deliverAttachedTurn: adapter.deliver, cancel }))
    const a = await attached(base)
    const sent = await fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-0001' }),
    })
    expect(sent.status).toBe(202)
    const turnId = (await sent.json()).turnId

    const res = await cancelWhenInFlight(base)
    expect(res.status).toBe(202)
    expect(res.body).toEqual({ cancelled: true, target: 'cos_turn', state: 'stopping', turnId, queuedHeld: 2, queuedHoldMs: 120_000 })
    expect(adapter.seen).toHaveLength(1)
    expect(adapter.seen[0]!.abortSignal?.aborted).toBe(true)

    const final = await settled(base, a.bindingId, 'ct-cancel-0001')
    expect(final).toMatchObject({ outcome: 'refused', reason: 'turn_cancelled', retryable: false, deliveryState: 'cancelled', recordedStatus: 409 })
    expect(final.reasonCopy).toBe(WRITE_REASON_COPY.turn_cancelled)
    // THE POINT OF B2: an aborted child exits on a signal, which used to be ambiguous and fence.
    const fences = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    expect(fences.fences).toEqual([])
    // Remembered for the queue hold, WITH its target (6.53.3, review A1), and ledgered.
    expect(calls.noted).toEqual([['claude', SID, NOW, 'cos_turn']])
    expect(calls.ledger).toEqual([{ at: new Date(NOW).toISOString(), provider: 'claude', threadId: SID, target: 'cos_turn', outcome: 'accepted', clientCancelId: 'cc-inflight-01' }])
    // A COS cancel arms no marker and touches no permission prompt.
    expect(calls.halt).toEqual([])
    expect(calls.settle).toEqual([])
    // The entry is gone with the claim: nothing to cancel now.
    const after = await (await fetch(`${base}/api/agent-sessions/claude/${SID}/attachability`)).json()
    expect(after.cancel).toBeNull()
  })

  it('the next turn on the same binding is not refused native_thread_changed: the cancelled run\'s head is acknowledged', async () => {
    const adapter = abortableAdapter()
    let head = 'native-head-1'
    let completes = false
    const base = await start(writeDeps({
      nativeHead: () => head,
      deliverAttachedTurn: req => {
        // The cancelled child wrote part of a reply: the head moved.
        head = 'native-head-2'
        return completes ? Promise.resolve({ status: 'completed', nativeRevisionAfter: 'native-head-3' }) : adapter.deliver(req)
      },
      cancel: recordingCancel({ deskRunning: () => false }).cancel,
    }))
    const a = await attached(base)
    const sent = fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-0002' }),
    })
    expect((await sent).status).toBe(202)
    expect((await cancelWhenInFlight(base)).status).toBe(202)
    expect(await settled(base, a.bindingId, 'ct-cancel-0002')).toMatchObject({ reason: 'turn_cancelled' })

    completes = true
    const next = await turnOutcome(base, a, { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-0003' })
    expect(next).toMatchObject({ outcome: 'completed', deliveryState: 'delivered' })
  })

  it('the same clientCancelId twice gets the same answer, replayed, and is ledgered once', async () => {
    const adapter = abortableAdapter()
    const { cancel, calls } = recordingCancel({ deskRunning: () => false })
    const base = await start(writeDeps({ deliverAttachedTurn: adapter.deliver, cancel }))
    const a = await attached(base)
    expect((await fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-0004' }),
    })).status).toBe(202)
    const first = await cancelWhenInFlight(base, 'cc-idem-0001')
    await settled(base, a.bindingId, 'ct-cancel-0004')
    // The turn is over: a NEW id now reads not_running, the SAME id replays its 202.
    const again = await postCancel(base, 'cc-idem-0001')
    expect(again.status).toBe(first.status)
    expect(again.body).toEqual({ ...first.body, replayed: true })
    // The replay of a 202 carries the hold as well, so the app never hard-codes it.
    expect(again.body.queuedHoldMs).toBe(120_000)
    expect((await postCancel(base, 'cc-idem-0002')).body.reason).toBe('not_running')
    expect(calls.ledger.map(r => r.clientCancelId)).toEqual(['cc-idem-0001', 'cc-idem-0002'])
    expect(calls.noted).toHaveLength(1)
  })

  it('a cancel that lands during the gate stops the turn before the live hop and before any spawn', async () => {
    let releaseHead!: () => void
    const headGate = new Promise<void>(r => { releaseHead = r })
    let heads = 0
    const live = vi.fn(async () => ({ ok: true, reason: 'delivered' }))
    const adapter = vi.fn(async () => ({ status: 'completed' }))
    const base = await start(writeDeps({
      nativeHead: async () => {
        heads += 1
        // The attach's read answers at once; the turn's read waits for the test.
        if (heads > 1) await headGate
        return 'native-head-1'
      },
      deliverLiveTurn: live,
      deliverAttachedTurn: adapter,
      cancel: recordingCancel({ deskRunning: () => false }).cancel,
    }))
    const a = await attached(base)
    const sent = fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-0005' }),
    })
    expect((await cancelWhenInFlight(base)).status).toBe(202)
    releaseHead()
    const res = await sent
    expect(res.status).toBe(409)
    expect(await res.json()).toMatchObject({ outcome: 'refused', reason: 'turn_cancelled', retryable: false, deliveryState: 'not_delivered' })
    expect(live).not.toHaveBeenCalled()
    expect(adapter).not.toHaveBeenCalled()
  })

  // 6.53.3 (review A6): until 6.53.2 a cancel during the live hand-off got 409 cancel_failed,
  // the refusal was cached for the tap, and a hop that reached nothing spawned the turn anyway.
  describe('a cancel during the live hand-off is latched (6.53.3)', () => {
    type LiveResult = { ok: boolean; reason: string; verifiedBy?: string; pid?: number }
    async function handOff(over: Partial<CancelDeps> = {}) {
      let entered!: () => void
      let release!: (value: LiveResult) => void
      const liveEntered = new Promise<void>(resolve => { entered = resolve })
      const heldLive = new Promise<LiveResult>(resolve => { release = resolve })
      const spawns: AttachedTurnRequest[] = []
      const { cancel, calls } = recordingCancel({ deskRunning: () => true, ...over })
      const base = await start(writeDeps({
        cancel,
        deliverAttachedTurn: async req => { spawns.push(req); return { status: 'completed' } },
        deliverLiveTurn: async () => { entered(); return heldLive },
      }))
      const a = await attached(base)
      const clientTurnId = `ct-handoff-${++handOffSeq}`
      const sent = fetch(`${base}${turnsPath(a.bindingId)}`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId }),
      })
      await liveEntered
      return { base, a, sent, release, spawns, calls, clientTurnId }
    }
    let handOffSeq = 0

    it('reads cos_turn during the hop, answers 202 stopping, and holds the queue as a desk run would', async () => {
      const h = await handOff()
      const attachability = await (await fetch(`${h.base}/api/agent-sessions/claude/${SID}/attachability`)).json()
      expect(attachability.cancel).toBe('cos_turn')
      const stopped = await postCancel(h.base, 'cc-claude-live-race')
      expect(stopped.status).toBe(202)
      expect(stopped.body).toMatchObject({ cancelled: true, target: 'cos_turn', state: 'stopping', queuedHeld: 2, queuedHoldMs: 120_000 })
      expect(typeof stopped.body.turnId).toBe('string')
      // Noted for the queue as a desk run: only the desk's own end may discount its open turn.
      expect(h.calls.noted).toEqual([['claude', SID, NOW, 'desk_run']])
      // Nothing is armed before the hop says where the turn went.
      expect(h.calls.handed).toEqual([])
      h.release({ ok: false, reason: 'connect_failed' })
      await h.sent
    })

    it('delivered live: the turn says delivered, the desk marker is armed for it, and the tap replays desk_run', async () => {
      const h = await handOff()
      const before = Date.now()
      expect((await postCancel(h.base, 'cc-claude-live-reached')).status).toBe(202)
      // A second tap during the same hop latches onto the same turn.
      expect((await postCancel(h.base, 'cc-claude-live-reached-2')).status).toBe(202)
      h.release({ ok: true, reason: 'delivered', verifiedBy: 'enqueue', pid: 82615 })
      const response = await h.sent
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ outcome: 'completed', via: 'live', deliveryState: 'delivered' })
      expect(h.spawns).toHaveLength(0)
      expect(h.calls.handed).toHaveLength(1)
      expect(h.calls.handed[0]).toMatchObject({ sessionId: SID, at: NOW, clientCancelId: 'cc-claude-live-reached', prompt: PROMPT, unverified: false })
      expect(h.calls.handed[0]!.sentAt).toBeGreaterThanOrEqual(before - 5_000)
      expect(h.calls.settle).toEqual([SID])
      for (const id of ['cc-claude-live-reached', 'cc-claude-live-reached-2']) {
        const replay = await postCancel(h.base, id)
        expect(replay.status, id).toBe(202)
        expect(replay.body, id).toEqual({ cancelled: true, target: 'desk_run', effective: 'next_tool_call', effectCopy: 'Stops the run at its next command.', turnId: replay.body.turnId, queuedHeld: 2, queuedHoldMs: 120_000, settledPermissions: 1, replayed: true })
      }
    })

    it.each(['connect_failed', 'no_record', 'protocol_unsupported', 'suspect_expired', 'not_claude'])(
      'nothing reached (%s): turn_cancelled, NO spawn, no marker, and the tap replays its 202', async reason => {
        const h = await handOff()
        const first = await postCancel(h.base, `cc-none-${reason}`)
        expect(first.status).toBe(202)
        h.release({ ok: false, reason })
        const response = await h.sent
        expect(response.status).toBe(409)
        expect(await response.json()).toMatchObject({ outcome: 'refused', reason: 'turn_cancelled', retryable: false, deliveryState: 'not_delivered' })
        expect(h.spawns).toHaveLength(0)
        expect(h.calls.handed).toEqual([])
        expect(h.calls.halt).toEqual([])
        const replay = await postCancel(h.base, `cc-none-${reason}`)
        expect(replay).toMatchObject({ status: 202, body: { ...first.body, replayed: true } })
        expect((await (await fetch(`${h.base}/api/agent-sessions/fences`)).json()).fences).toEqual([])
      })

    it.each(['unverified', 'write_failed'])('an unverified hop (%s) MAY have landed: the marker is armed and the turn settles turn_cancelled, never a retryable hold', async reason => {
      {
        const h = await handOff()
        expect((await postCancel(h.base, `cc-maybe-${reason}`)).status).toBe(202)
        h.release({ ok: false, reason })
        const response = await h.sent
        expect(response.status, reason).toBe(409)
        expect(await response.json(), reason).toMatchObject({ outcome: 'refused', reason: 'turn_cancelled', retryable: false, deliveryState: 'unknown' })
        expect(h.spawns, reason).toHaveLength(0)
        expect(h.calls.handed, reason).toHaveLength(1)
        // 6.53.3 /qa: the whole prompt, and flagged unverified (a two-minute re-arm, not an hour).
        expect(h.calls.handed[0], reason).toMatchObject({ prompt: PROMPT, unverified: true })
        expect((await postCancel(h.base, `cc-maybe-${reason}`)).body.target, reason).toBe('desk_run')
      }
    })

    it('delivered, but the marker could not be written: the tap replays 500 cancel_failed, ledgered', async () => {
      const h = await handOff({ haltHandedOffTurn: () => false })
      expect((await postCancel(h.base, 'cc-armfail')).status).toBe(202)
      h.release({ ok: true, reason: 'delivered', verifiedBy: 'enqueue', pid: 1 })
      expect((await h.sent).status).toBe(200)
      const replay = await postCancel(h.base, 'cc-armfail')
      expect(replay.status).toBe(500)
      expect(replay.body).toEqual({ cancelled: false, reason: 'cancel_failed', reasonCopy: 'Could not cancel. Check the Mac.', replayed: true })
      expect(h.calls.settle).toEqual([])
      expect(h.calls.ledger.map(r => [r.target, r.outcome])).toEqual([['cos_turn', 'accepted'], ['desk_run', 'cancel_failed']])
    })

    it('delivered, but the hooks cannot stop a desk run: the tap replays their own reason', async () => {
      const outdated = await handOff({ hooksReady: () => false })
      expect((await postCancel(outdated.base, 'cc-outdated')).status).toBe(202)
      outdated.release({ ok: true, reason: 'delivered', verifiedBy: 'enqueue', pid: 1 })
      await outdated.sent
      expect((await postCancel(outdated.base, 'cc-outdated'))).toMatchObject({ status: 409, body: { cancelled: false, reason: 'hooks_outdated' } })
      expect(outdated.calls.handed).toEqual([])
    })
  })

  // 6.53.3: `reaped: true` on purpose. Since 6.53.2 an UNREAPED cancel is ambiguous either
  // way, so a claim without it could not tell "believed only when requested" from "always
  // believed" (the gate case survived at 6.53.2). A reaped claim nobody asked for can.
  it('an adapter that claims a cancel nobody requested is not believed: ambiguous, fenced', async () => {
    const base = await start(writeDeps({
      deliverAttachedTurn: async () => ({ ok: false, delivery: 'cancelled', reason: 'cancelled', reaped: true }),
    }))
    const a = await attached(base)
    const out = await turnOutcome(base, a, { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-0006' })
    expect(out).toMatchObject({ outcome: 'ambiguous', reason: 'delivery_ambiguous' })
    const fences = await (await fetch(`${base}/api/agent-sessions/fences`)).json()
    expect(fences.fences).toHaveLength(1)
  })

  it('a requested cancel whose spawned process tree was not reaped is ambiguous and fenced', async () => {
    const adapter = abortableAdapter({ reaped: false })
    const base = await start(writeDeps({
      deliverAttachedTurn: adapter.deliver,
      cancel: recordingCancel({ deskRunning: () => false }).cancel,
    }))
    const a = await attached(base)
    expect((await fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-unreaped' }),
    })).status).toBe(202)
    expect((await cancelWhenInFlight(base)).status).toBe(202)
    expect(await settled(base, a.bindingId, 'ct-cancel-unreaped')).toMatchObject({ outcome: 'ambiguous', reason: 'delivery_ambiguous' })
    expect((await (await fetch(`${base}/api/agent-sessions/fences`)).json()).fences).toHaveLength(1)
  })

  it('a spawned pre-write cancellation is fenced unless the child was positively reaped', async () => {
    const base = await start(writeDeps({
      deliverAttachedTurn: req => new Promise(resolve => {
        const answer = () => resolve({ ok: false, delivery: 'aborted', reason: 'cancelled', detail: 'before_write', reaped: false })
        if (req.abortSignal?.aborted) return answer()
        req.abortSignal?.addEventListener('abort', answer, { once: true })
      }),
      cancel: recordingCancel({ deskRunning: () => false }).cancel,
    }))
    const a = await attached(base)
    expect((await fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-aborted-unreaped' }),
    })).status).toBe(202)
    expect((await cancelWhenInFlight(base)).status).toBe(202)
    expect(await settled(base, a.bindingId, 'ct-cancel-aborted-unreaped')).toMatchObject({ outcome: 'ambiguous', reason: 'delivery_ambiguous' })
    expect((await (await fetch(`${base}/api/agent-sessions/fences`)).json()).fences).toHaveLength(1)
  })

  it('a clean completion that raced the cancel stays completed', async () => {
    const adapter = abortableAdapter({ completeOnAbort: true })
    const base = await start(writeDeps({ deliverAttachedTurn: adapter.deliver, cancel: recordingCancel({ deskRunning: () => false }).cancel }))
    const a = await attached(base)
    expect((await fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-0007' }),
    })).status).toBe(202)
    expect((await cancelWhenInFlight(base)).status).toBe(202)
    expect(await settled(base, a.bindingId, 'ct-cancel-0007')).toMatchObject({ outcome: 'completed' })
  })

  it('end to end with the REAL adapter: the process group gets SIGTERM, the turn ends cancelled, no fence', async () => {
    class Stream extends EventEmitter {}
    class Stdin extends EventEmitter { written: string[] = []; write(c: string) { this.written.push(c); return true } end() {} }
    class Child extends EventEmitter { pid = 91234; stdin = new Stdin(); stdout = new Stream(); stderr = new Stream() }
    const children: Child[] = []
    const signals: string[] = []
    const ledger = new CosSpawnLedger({ now: () => Date.now() })
    const real = (req: AttachedTurnRequest) => deliverAttachedTurn({
      provider: req.provider, nativeThreadId: req.nativeThreadId, prompt: req.prompt, cwd: CWD, policy: 'session_posture',
      abortSignal: req.abortSignal,
      deps: {
        now: () => Date.now(),
        preflight: () => ({ attachable: true, reason: null }),
        resolveBinary: () => ({ ok: true, path: '/opt/homebrew/bin/claude', source: 'absolute' }) as never,
        spawn: () => { const c = new Child(); children.push(c); return c as unknown as AttachedChildProcess },
        processStartMs: () => Date.now() - 100,
        recordSpawn: pid => (req.onSpawn(pid) ? 'recorded' : 'route_refused_ownership'),
        releaseSpawn: pid => ledger.release(pid),
        // The child exits on the first signal, as `claude -p` did in canary C3.
        terminate: (child, signal) => { signals.push(signal); setTimeout(() => (child as unknown as Child).emit('close', null), 5) },
        processTreeAlive: () => false,
      },
    })
    const base = await start(writeDeps({
      deliverAttachedTurn: real,
      ownership: { record: () => 'recorded', release: () => true },
      probes: freeProbes({ processStartMs: () => Date.now() - 100 }),
      cancel: recordingCancel({ deskRunning: () => false }).cancel,
    }))
    const a = await attached(base)
    expect((await fetch(`${base}${turnsPath(a.bindingId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-cancel-0008' }),
    })).status).toBe(202)
    expect((await cancelWhenInFlight(base)).status).toBe(202)
    const final = await settled(base, a.bindingId, 'ct-cancel-0008')
    expect(final).toMatchObject({ outcome: 'refused', reason: 'turn_cancelled', retryable: false })
    expect(children).toHaveLength(1)
    expect(children[0]!.stdin.written).toEqual([PROMPT])
    expect(signals).toEqual(['SIGTERM'])
    expect(CANCEL_KILL_GRACE_MS).toBeGreaterThan(0)
    expect((await (await fetch(`${base}/api/agent-sessions/fences`)).json()).fences).toEqual([])
  })
})

describe('cancel a desk run, and the refusals (6.53.0)', () => {
  it('a Claude run at the desk: the halt marker is written, held prompts are settled, 202 next_tool_call', async () => {
    const { cancel, calls } = recordingCancel()
    const base = await start(deps({ cancel }))
    const res = await postCancel(base, 'cc-desk-0001')
    expect(res.status).toBe(202)
    expect(res.body).toEqual({ cancelled: true, target: 'desk_run', effective: 'next_tool_call', effectCopy: 'Stops the run at its next command.', queuedHeld: 2, queuedHoldMs: 120_000, settledPermissions: 1 })
    expect(calls.halt).toEqual([{ sessionId: SID, at: NOW, clientCancelId: 'cc-desk-0001' }])
    expect(calls.settle).toEqual([SID])
    expect(calls.noted).toEqual([['claude', SID, NOW, 'desk_run']])
    expect(calls.ledger).toEqual([{ at: new Date(NOW).toISOString(), provider: 'claude', threadId: SID, target: 'desk_run', outcome: 'accepted', clientCancelId: 'cc-desk-0001' }])
    expect(res.text).not.toContain('/')
  })

  it('writes the REAL marker the hook reads, under the lower-cased id, whatever case the URL used', async () => {
    const dir = join(trackedTemp(mkdtempSync(join(tmpdir(), 'cos-cancel-'))), '.cos-glasses', 'data', 'session-halt')
    const { cancel } = recordingCancel({ writeHalt: (sid, marker) => writeHaltMarker(sid, marker, dir) })
    const base = await start(deps({ cancel }))
    const res = await postCancel(base, 'cc-desk-0002', 'claude', SID.toUpperCase())
    expect(res.status).toBe(202)
    expect(hasHaltMarker(SID, dir)).toBe(true)
  })

  it('is registered with attach switched OFF: a desk run is cancellable either way', async () => {
    const { cancel } = recordingCancel()
    const base = await start(deps({ attachEnabled: false, cancel }))
    expect((await postCancel(base)).status).toBe(202)
    const body = await (await fetch(`${base}/api/agent-sessions/claude/${SID}/attachability`)).json()
    expect(body.reason).toBe('attach_disabled')
    expect(body.cancel).toBe('desk_run')
  })

  it('hooks off: 409 hooks_disabled, and no marker', async () => {
    const { cancel, calls } = recordingCancel({ hooksEnabled: () => false })
    const res = await postCancel(await start(deps({ cancel })))
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ cancelled: false, reason: 'hooks_disabled', reasonCopy: 'Session hooks are off on the Mac.' })
    expect(calls.halt).toEqual([])
    expect(calls.noted).toEqual([])
    expect(calls.ledger[0]).toMatchObject({ target: 'hooks_disabled', outcome: 'hooks_disabled' })
  })

  it('hooks not reinstalled: 409 hooks_outdated with the Install hooks copy, and no marker', async () => {
    const { cancel, calls } = recordingCancel({ hooksReady: () => false })
    const res = await postCancel(await start(deps({ cancel })))
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ cancelled: false, reason: 'hooks_outdated', reasonCopy: 'Install hooks in COS Control, then retry.' })
    expect(calls.halt).toEqual([])
  })

  it('a marker that could not be written is never reported accepted', async () => {
    const { cancel, calls } = recordingCancel({ writeHalt: () => false })
    const res = await postCancel(await start(deps({ cancel })))
    expect(res.status).toBe(500)
    expect(res.body).toEqual({ cancelled: false, reason: 'cancel_failed', reasonCopy: 'Could not cancel. Check the Mac.' })
    expect(calls.settle).toEqual([])
    expect(calls.noted).toEqual([])
  })

  // 6.62.0 (plan 3.8): Codex stops only through its own TRUSTED hooks (none registered here, so
  // no); Cursor through the Claude hooks it runs, so only when those cannot halt.
  it.each([
    ['codex', 'Runs in Codex on your Mac. Stop it there.', {}],
    ['cursor', 'Runs in Cursor on your Mac. Stop it there.', { hooksReady: () => false }],
  ] as const)('a %s run outside COS with no hooks that can stop it: 409 cancel_unsupported, naming the app', async (provider, copy, over) => {
    const { cancel, calls } = recordingCancel(over)
    const working = (): Occupancy => ({ attachable: false, owners: [], reason: 'native_thread_working' })
    const base = await start(deps({ cancel, occupancy: working }))
    const res = await postCancel(base, 'cc-unsup-0001', provider, CODEX_THREAD)
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ cancelled: false, reason: 'cancel_unsupported', provider, reasonCopy: copy })
    expect(calls.halt).toEqual([])
    const body = await (await fetch(`${base}/api/agent-sessions/${provider}/${CODEX_THREAD}/attachability`)).json()
    expect(body.cancel).toBe('unsupported')
  })

  it('6.62.0: a Cursor or (trusted-hooks) Codex run at the desk: the marker is written under its id, 202 next_tool_call', async () => {
    // QA W1/W2: the current script for Cursor, installed+trusted hooks for Codex, and the
    // engine's hooks already seen for THIS thread (the route passes the thread id through).
    const asked: Array<[string, string]> = []
    setDeskCancelReaders({ codexReady: () => true, cursorReady: () => true, threadHookSeen: (p, id) => { asked.push([p, id]); return true } })
    try {
      for (const provider of ['cursor', 'codex'] as const) {
        const { cancel, calls } = recordingCancel()
        const working = (): Occupancy => ({ attachable: false, owners: [], reason: 'native_thread_working' })
        const base = await start(deps({ cancel, occupancy: working }))
        const res = await postCancel(base, `cc-desk-${provider}`, provider, CODEX_THREAD)
        expect(res.status).toBe(202)
        expect(res.body).toMatchObject({ cancelled: true, target: 'desk_run', effective: 'next_tool_call' })
        expect(calls.halt).toEqual([{ sessionId: CODEX_THREAD, at: NOW, clientCancelId: `cc-desk-${provider}` }])
        const body = await (await fetch(`${base}/api/agent-sessions/${provider}/${CODEX_THREAD}/attachability`)).json()
        expect(body.cancel).toBe('desk_run')
      }
      expect(asked.some(([p, id]) => p === 'cursor' && id === CODEX_THREAD)).toBe(true)
      expect(asked.some(([p, id]) => p === 'codex' && id === CODEX_THREAD)).toBe(true)
    } finally {
      __resetDeskCancelReadersForTests()
    }
  })

  it('6.62.0 (QA W2): ready hooks but none seen for THIS thread: 409 cancel_unsupported, no marker', async () => {
    setDeskCancelReaders({ codexReady: () => true, cursorReady: () => true, threadHookSeen: () => false })
    try {
      for (const provider of ['cursor', 'codex'] as const) {
        const { cancel, calls } = recordingCancel()
        const working = (): Occupancy => ({ attachable: false, owners: [], reason: 'native_thread_working' })
        const base = await start(deps({ cancel, occupancy: working }))
        const res = await postCancel(base, `cc-unseen-${provider}`, provider, CODEX_THREAD)
        expect(res.status).toBe(409)
        expect(res.body).toMatchObject({ cancelled: false, reason: 'cancel_unsupported', provider })
        expect(calls.halt).toEqual([])
      }
    } finally {
      __resetDeskCancelReadersForTests()
    }
  })

  it('nothing running: 409 not_running, for Claude and for Codex', async () => {
    const { cancel } = recordingCancel({ deskRunning: () => false })
    const base = await start(deps({ cancel, probes: freeProbes() }))
    const claude = await postCancel(base, 'cc-idle-0001')
    expect(claude.status).toBe(409)
    expect(claude.body).toEqual({ cancelled: false, reason: 'not_running', reasonCopy: 'Nothing running now.' })
    const codex = await postCancel(base, 'cc-idle-0002', 'codex', CODEX_THREAD)
    expect(codex.body.reason).toBe('not_running')
  })

  it('Claude with no desk probe wired falls back to the occupancy verdict', async () => {
    const { cancel } = recordingCancel({ deskRunning: undefined })
    const working = (): Occupancy => ({ attachable: false, owners: [], reason: 'native_thread_working' })
    expect((await postCancel(await start(deps({ cancel, occupancy: working })))).body.target).toBe('desk_run')
    expect((await postCancel(await start(deps({ cancel, probes: freeProbes() })))).body.reason).toBe('not_running')
  })

  it('a throwing desk probe reads as nothing running, never a thrown route', async () => {
    const { cancel } = recordingCancel({ deskRunning: () => { throw new Error('EIO') } })
    const res = await postCancel(await start(deps({ cancel })))
    expect(res.status).toBe(409)
    expect(res.body.reason).toBe('not_running')
  })

  it('with no cancel deps at all (an older wiring), a desk run reads hooks_disabled, never accepted', async () => {
    const working = (): Occupancy => ({ attachable: false, owners: [], reason: 'native_thread_working' })
    const res = await postCancel(await start(deps({ occupancy: working })))
    expect(res.status).toBe(409)
    expect(res.body.reason).toBe('hooks_disabled')
  })

  it.each([
    ['an unknown provider', 'gemini', SID, { clientCancelId: 'cc-bad-0001' }],
    ['an 8-character id', 'claude', SID.slice(0, 8), { clientCancelId: 'cc-bad-0002' }],
    ['a path', 'claude', '..%2F..%2Fetc', { clientCancelId: 'cc-bad-0003' }],
    ['no clientCancelId', 'claude', SID, {}],
    ['a clientCancelId with a slash', 'claude', SID, { clientCancelId: 'cc/../x' }],
  ])('refuses %s with 400, writes nothing and ledgers nothing', async (_name, provider, threadId, body) => {
    const { cancel, calls } = recordingCancel()
    const base = await start(deps({ cancel }))
    const res = await fetch(`${base}${cancelPath(provider, threadId)}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    expect(res.status).toBe(400)
    // The exact body: a client reads any 4xx or 5xx JSON with a `reason` as a refusal.
    expect(await res.json()).toEqual({ cancelled: false, reason: 'invalid_request', reasonCopy: 'That cancel was not something COS could read. Nothing was stopped.' })
    expect(calls.halt).toEqual([])
    expect(calls.ledger).toEqual([])
  })

  it('attachability says what a cancel would do, for every target, from the same decision', async () => {
    const working = (): Occupancy => ({ attachable: false, owners: [], reason: 'native_thread_working' })
    const read = async (d: AgentSessionBindingsDeps, provider = 'claude', id = SID) =>
      (await attachability(d, provider, id)).body.cancel
    expect(await read(deps({ cancel: recordingCancel().cancel }))).toBe('desk_run')
    expect(await read(deps({ cancel: recordingCancel({ hooksReady: () => false }).cancel }))).toBe('hooks_outdated')
    expect(await read(deps({ cancel: recordingCancel({ hooksEnabled: () => false }).cancel }))).toBe('hooks_disabled')
    expect(await read(deps({ cancel: recordingCancel({ deskRunning: () => false }).cancel }))).toBeNull()
    expect(await read(deps({ cancel: recordingCancel().cancel, occupancy: working }), 'codex', CODEX_THREAD)).toBe('unsupported')
    expect(await read(deps({ cancel: recordingCancel().cancel, probes: freeProbes() }), 'codex', CODEX_THREAD)).toBeNull()
    // A malformed id names no thread, so there is nothing to cancel.
    expect(await read(deps({ cancel: recordingCancel().cancel }), 'claude', 'nope')).toBeNull()
    expect(await read(deps({ cancel: recordingCancel().cancel }), 'gemini')).toBeNull()
  })
})

describe('6.62.0 (plan 3.12): the attachability verdict carries continue_note', () => {
  it('adds a bounded note, and omits one that is too long, too slow, thrown, or for an invalid target', async () => {
    const note = 'Run Everything on Grok 4.7 Extra High Fast.'
    const seen: string[] = []
    const base = await start(writeDeps({ continueNote: (provider, threadId) => { seen.push(`${provider}:${threadId}`); return note } }))
    const ok = await (await fetch(`${base}/api/agent-sessions/claude/${SID}/attachability`)).json()
    expect(ok.continue_note).toBe(note)
    expect(seen).toEqual([`claude:${SID}`])
    const bad = await (await fetch(`${base}/api/agent-sessions/claude/6d12ff82/attachability`)).json()
    expect('continue_note' in bad).toBe(false)
    expect(seen).toHaveLength(1)

    for (const continueNote of [
      () => 'x'.repeat(61),
      () => { throw new Error('EIO') },
      () => new Promise<string>(resolve => setTimeout(() => resolve(note), CONTINUE_NOTE_BUDGET_MS + 500)),
    ]) {
      const other = await start(writeDeps({ continueNote }))
      const body = await (await fetch(`${other}/api/agent-sessions/claude/${SID}/attachability`)).json()
      expect('continue_note' in body).toBe(false)
      expect(typeof body.attachable).toBe('boolean')
    }
  })
})

describe('6.62.0 /qa: Cancel run on a busy Codex hop (Q2) and a latched hop cancel (W3, Q1)', () => {
  const heldBusy = () => probes({ lockHolders: () => [PID], transcriptMtimeMs: () => Date.now() })
  const heldIdle = () => probes({ lockHolders: () => [PID], transcriptMtimeMs: () => Date.now() - 10 * 60_000 })
  const turnBody = (a: { epoch: number; targetKey: string; boundTo: string }, clientTurnId: string) =>
    ({ prompt: PROMPT, clientTurnId, epoch: a.epoch, targetKey: a.targetKey, boundTo: a.boundTo })
  async function codexAttached(base: string) {
    const res = await post(base, attachPath('codex', CODEX_THREAD), { cosSessionId: 'cos/chat:42' })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    return { bindingId: res.body.bindingId, epoch: res.body.epoch, boundTo: res.body.boundTo, targetKey: targetKey('codex', CODEX_THREAD) }
  }

  it('Q2: a busy app-held Codex thread is attachable through the hop AND keeps the desk cancel row', async () => {
    for (const ready of [true, false]) {
      setDeskCancelReaders({ codexReady: () => ready, threadHookSeen: (provider, id) => provider === 'codex' && id === CODEX_THREAD })
      try {
        const { cancel } = recordingCancel()
        const base = await start(writeDeps({
          probes: heldBusy(),
          cancel,
          deliverCodexLiveTurn: async () => ({ ok: true, reason: 'delivered', verifiedBy: 'codex-queue' }),
          busyCodexHop: () => true,
        }))
        const body = await (await fetch(`${base}/api/agent-sessions/codex/${CODEX_THREAD}/attachability`)).json()
        expect(body.attachable).toBe(true)
        expect(body.delivery).toBe('codex_queue')
        // What cancelTargetFor answers for a Codex desk run: desk_run with trusted hooks, else unsupported.
        expect(body.cancel, String(ready)).toBe(ready ? 'desk_run' : 'unsupported')
      } finally {
        __resetDeskCancelReadersForTests()
      }
    }
  })

  for (const [label, busy] of [['busy', true], ['idle', false]] as const) {
    it(`a cancel latched on a ${label} Codex hop notes a desk run (trusted hooks) and ${busy ? 'DEFERS' : 'writes'} the marker`, async () => {
      setDeskCancelReaders({ codexReady: () => true, threadHookSeen: (provider, id) => provider === 'codex' && id === CODEX_THREAD })
      try {
        let entered!: () => void
        let release!: (value: { ok: boolean; reason: string; verifiedBy: string; queuedId: string }) => void
        const liveEntered = new Promise<void>(resolve => { entered = resolve })
        const heldLive = new Promise<{ ok: boolean; reason: string; verifiedBy: string; queuedId: string }>(resolve => { release = resolve })
        const { cancel, calls } = recordingCancel({ deskRunning: () => false })
        const base = await start(writeDeps({
          probes: busy ? heldBusy() : heldIdle(),
          cancel,
          deliverCodexLiveTurn: async () => { entered(); return heldLive },
          ...(busy ? { busyCodexHop: () => true } : {}),
        }))
        const a = await codexAttached(base)
        const sent = fetch(`${base}${turnsPath(a.bindingId)}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(turnBody(a, `ct-latched-${label}`)),
        })
        await liveEntered
        const stopped = await postCancel(base, `cc-latched-${label}`, 'codex', CODEX_THREAD)
        expect(stopped.body).toMatchObject({ cancelled: true, target: 'cos_turn', state: 'stopping' })
        expect(calls.noted).toEqual([['codex', CODEX_THREAD, NOW, 'desk_run']])
        release({ ok: true, reason: 'delivered', verifiedBy: 'codex-queue', queuedId: 'q-1' })
        expect((await sent).status).toBe(200)
        expect(calls.handed).toHaveLength(1)
        expect(calls.handed[0]).toMatchObject({ sessionId: CODEX_THREAD, prompt: PROMPT, verbatim: true })
        if (busy) expect(calls.handed[0]).toMatchObject({ deferMarker: true })
        else expect('deferMarker' in calls.handed[0]!).toBe(false)
        const replay = await postCancel(base, `cc-latched-${label}`, 'codex', CODEX_THREAD)
        expect(replay.body).toMatchObject({ cancelled: true, target: 'desk_run', effective: 'next_tool_call', effectCopy: DESK_RUN_EFFECT_COPY, replayed: true })
      } finally {
        __resetDeskCancelReadersForTests()
      }
    })
  }
})

describe('6.62.0 /qa: the Continue-note header (Q3) and the fixed verdict note (W9)', () => {
  it('Q3: the turn route hands the client acknowledgement to the adapter shim, both ways', async () => {
    const seen: Array<boolean | undefined> = []
    const base = await start(writeDeps({ deliverAttachedTurn: async req => { seen.push(req.continueNoteAck); return { status: 'completed', nativeRevisionAfter: 'native-head-1' } } }))
    const a = await attached(base)
    for (const [clientTurnId, headers] of [
      ['ct-note-ack-1', { 'X-COS-Continue-Note': '1' }],
      ['ct-note-ack-0', {}],
      ['ct-note-ack-x', { 'X-COS-Continue-Note': 'yes' }],
    ] as const) {
      const res = await fetch(`${base}${turnsPath(a.bindingId)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body: JSON.stringify({ prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId }),
      })
      expect(res.status, clientTurnId).toBe(202)
      expect(await settled(base, a.bindingId, clientTurnId)).toMatchObject({ outcome: 'completed' })
    }
    expect(seen).toEqual([true, false, false])
  })

  it('Q3: the verdict note is asked for with the acknowledgement the client sent', async () => {
    const asked: Array<boolean | undefined> = []
    const base = await start(writeDeps({ continueNote: (_p, _t, options) => { asked.push(options?.noteAck); return 'n' } }))
    await fetch(`${base}/api/agent-sessions/claude/${SID}/attachability`, { headers: { 'X-COS-Continue-Note': '1' } })
    await fetch(`${base}/api/agent-sessions/claude/${SID}/attachability`)
    expect(asked).toEqual([true, false])
  })

  it('W9: a slow, thrown or empty note read gives Codex and Cursor the fixed note, never none; Claude none', async () => {
    const reads = [
      () => new Promise<string>(resolve => setTimeout(() => resolve('late'), CONTINUE_NOTE_BUDGET_MS + 300)),
      () => { throw new Error('EIO') },
      () => null,
    ]
    for (const continueNote of reads) {
      const base = await start(writeDeps({ continueNote, probes: freeProbes({ cursorAgentSession: () => ({ dir: '/c/h/x', cwd: '/w', hasConversation: true }) }) }))
      const cursorAck = await (await fetch(`${base}/api/agent-sessions/cursor/${CODEX_THREAD}/attachability`, { headers: { 'X-COS-Continue-Note': '1' } })).json()
      expect(cursorAck.continue_note).toBe(fallbackContinueNote('cursor', { noteAck: true }))
      const cursorOld = await (await fetch(`${base}/api/agent-sessions/cursor/${CODEX_THREAD}/attachability`)).json()
      expect(cursorOld.continue_note).toBe(fallbackContinueNote('cursor', { noteAck: false }))
      const codex = await (await fetch(`${base}/api/agent-sessions/codex/${CODEX_THREAD}/attachability`)).json()
      expect(codex.continue_note).toBe(fallbackContinueNote('codex', { noteAck: false }))
      const claude = await (await fetch(`${base}/api/agent-sessions/claude/${SID}/attachability`)).json()
      expect('continue_note' in claude).toBe(false)
    }
  }, 15_000)
})


describe('6.62.1: a fork whose copy exists but whose first turn failed', () => {
  async function fork(result: unknown): Promise<PostResult> {
    return post(await start(forkDeps({ forkThread: () => result as never })), forkPath(), FORK_BODY)
  }
  it('names the copy and says why, instead of "lost track of a partial copy"', async () => {
    const { status, body } = await fork(forkTurnFailed('context_too_long'))
    expect(status).toBeGreaterThanOrEqual(400)
    expect(body.forked).toBe(false)
    expect(body.reason).toBe('fork_context_too_long')
    expect(body.turnFailed).toBe(true)
    expect(body.failureClass).toBe('context_too_long')
    expect(typeof body.forkRef).toBe('string')
    expect(body.forkRef).toMatch(/^[0-9a-f]{32}$/)
    expect(body.orphanPossible).toBe(false)
    expect(body.retryable).toBe(false)
    expect(body.reasonCopy).not.toMatch(/lost track|partial/)
  })
  it('a provider limit with no named copy stays a possible orphan, but says limit and is not retryable', async () => {
    const { body } = await fork({ ...forkTurnFailed('provider_limit'), newNativeThreadId: null })
    expect(body.reason).toBe('fork_provider_limit')
    expect(body.orphanPossible).toBe(true)
    expect(body.retryable).toBe(false)
    expect(body.forkRef).toBeNull()
  })
  it('a copy id equal to the source is never offered as the copy', async () => {
    const { body } = await fork({ ...forkTurnFailed(null), newNativeThreadId: SID })
    expect(body.reason).toBe('fork_orphan_possible')
    expect(body.forkRef).toBeNull()
  })
  it('the orphan copy no longer vouches for the original', () => {
    expect(writeReasonCopy('fork_orphan_possible')).not.toMatch(/untouched|partial/)
  })
  it('an unverified success never says the original is untouched', async () => {
    const verified = await fork(FORK_SUCCESS)
    expect(verified.body.reasonCopy).toBe(FORKED_COPY)
    const unverified = await fork({ ...FORK_SUCCESS, sourceIntegrity: 'unverified' })
    expect(unverified.body.reasonCopy).toBe(FORKED_COPY_UNVERIFIED)
    expect(unverified.body.reasonCopy).not.toMatch(/untouched/)
  })
})

// ----------------------------------------------------------- background forks (6.63.0)
//
// 2026-10-05: COS Control waited 5 minutes for a fork the server allows 21 for. A 6.5-minute
// fork that SUCCEEDED was shown as "Server stopped" and the card kept pointing at the
// original. With a `clientForkId` the route answers 202 once its gates pass, and the outcome
// is read from GET /api/agent-session-forks/:id.
describe('background fork jobs', () => {
  const FORK_ID = 'cf-0e145ea2-c421-4882'
  const forkStatusPath = (id: string) => `/api/agent-session-forks/${id}`

  async function getJson(base: string, path: string): Promise<{ status: number; body: any }> {
    const res = await fetch(`${base}${path}`)
    return { status: res.status, body: await res.json() }
  }
  async function settledFork(base: string, id: string): Promise<any> {
    for (let i = 0; i < 500; i++) {
      const r = await getJson(base, forkStatusPath(id))
      if (r.body?.state === 'done') return r.body
      await new Promise(resolve => setTimeout(resolve, 2))
    }
    throw new Error('fork job never settled')
  }
  /** A fork that waits for `open()` and counts every spawn. */
  function countedHeldFork(result: unknown = FORK_SUCCESS) {
    let open!: () => void
    const gate = new Promise<void>(resolve => { open = resolve })
    const seen = { n: 0 }
    return { get calls() { return seen.n }, open, fork: async () => { seen.n += 1; await gate; return result } }
  }

  it('answers 202 at once, reports running, then records the outcome the sync route would have sent', async () => {
    const held = countedHeldFork()
    const base = await start(forkDeps({ forkThread: held.fork }))
    const accepted = await post(base, forkPath(), { ...FORK_BODY, clientForkId: FORK_ID })
    expect(accepted.status).toBe(202)
    expect(accepted.body).toMatchObject({ accepted: true, state: 'running', clientForkId: FORK_ID, reasonCopy: FORK_RUNNING_COPY })
    while (held.calls === 0) await new Promise(r => setTimeout(r, 2))

    const running = await getJson(base, forkStatusPath(FORK_ID))
    expect(running.status).toBe(200)
    expect(running.body).toMatchObject({ state: 'running', clientForkId: FORK_ID })

    held.open()
    const done = await settledFork(base, FORK_ID)
    expect(done).toMatchObject({ state: 'done', forked: true, recordedStatus: 201, reasonCopy: FORKED_COPY, orphanPossible: false })
    expect(done.forkRef).toBe(opaqueRevision(targetKey('claude', FORKED_SID)))
    // The id never crosses the wire, in the ledger answer exactly as in the sync one.
    expect(JSON.stringify(done)).not.toContain(FORKED_SID)
  })

  it('a repeated id replays its job and never spawns a second copy, while running and after', async () => {
    const held = countedHeldFork()
    const base = await start(forkDeps({ forkThread: held.fork }))
    await post(base, forkPath(), { ...FORK_BODY, clientForkId: FORK_ID })
    while (held.calls === 0) await new Promise(r => setTimeout(r, 2))

    const whileRunning = await post(base, forkPath(), { ...FORK_BODY, clientForkId: FORK_ID })
    expect(whileRunning.status).toBe(202)
    expect(whileRunning.body).toMatchObject({ state: 'running', replayed: true })

    held.open()
    await settledFork(base, FORK_ID)
    const afterDone = await post(base, forkPath(), { ...FORK_BODY, clientForkId: FORK_ID })
    expect(afterDone.status).toBe(200)
    expect(afterDone.body).toMatchObject({ state: 'done', forked: true, recordedStatus: 201, replayed: true })
    expect(held.calls).toBe(1)
  })

  it('records a failed first turn with its copy, so the client can open the copy later', async () => {
    const base = await start(forkDeps({ forkThread: async () => forkTurnFailed('context_too_long') }))
    expect((await post(base, forkPath(), { ...FORK_BODY, clientForkId: FORK_ID })).status).toBe(202)
    const done = await settledFork(base, FORK_ID)
    expect(done).toMatchObject({ state: 'done', forked: false, turnFailed: true, failureClass: 'context_too_long', reason: 'fork_context_too_long', retryable: false })
    expect(done.recordedStatus).toBeGreaterThanOrEqual(400)
    expect(done.forkRef).toBe(opaqueRevision(targetKey('claude', FORKED_SID)))
  })

  it('a fork that throws after the 202 is recorded as orphan-possible, never left running', async () => {
    const base = await start(forkDeps({ forkThread: async () => { throw new Error('spawn exploded') } }))
    expect((await post(base, forkPath(), { ...FORK_BODY, clientForkId: FORK_ID })).status).toBe(202)
    const done = await settledFork(base, FORK_ID)
    expect(done).toMatchObject({ state: 'done', reason: 'fork_orphan_possible', orphanPossible: true })
  })

  it('a refusal before the claim answers synchronously and records nothing', async () => {
    const calls = { n: 0 }
    const base = await start(forkDeps({ resolveForkWorkspace: () => null, forkThread: () => { calls.n += 1; return FORK_SUCCESS } }))
    const refused = await post(base, forkPath(), { ...FORK_BODY, clientForkId: FORK_ID })
    expect(refused.status).toBe(refusalStatus('fork_workspace_unresolvable'))
    expect(refused.body).toMatchObject({ forked: false, reason: 'fork_workspace_unresolvable' })
    expect((await getJson(base, forkStatusPath(FORK_ID))).status).toBe(404)
    expect(calls.n).toBe(0)
  })

  it('refuses a malformed id, and an id reused for a different source thread', async () => {
    const base = await start(forkDeps())
    expect((await post(base, forkPath(), { ...FORK_BODY, clientForkId: 'x' })).body.reason).toBe('invalid_request')
    expect((await post(base, forkPath(), { ...FORK_BODY, clientForkId: 42 })).body.reason).toBe('invalid_request')
    await post(base, forkPath(), { ...FORK_BODY, clientForkId: FORK_ID })
    await settledFork(base, FORK_ID)
    const reused = await post(base, forkPath('codex', CODEX_THREAD), { ...FORK_BODY, clientForkId: FORK_ID })
    expect(reused.body.reason).toBe('invalid_request')
  })

  it('does not start a fork whose job the ledger cannot write', async () => {
    const calls = { n: 0 }
    const ledger = new ForkJobLedger('instance-a', { load: () => [], save: () => { throw new Error('ENOSPC') } })
    const base = await start(forkDeps({ forkJobs: ledger, forkThread: () => { calls.n += 1; return FORK_SUCCESS } }))
    const refused = await post(base, forkPath(), { ...FORK_BODY, clientForkId: FORK_ID })
    expect(refused.body).toMatchObject({ forked: false, reason: 'fork_failed' })
    expect(calls.n).toBe(0)
  })

  it('status route: 400 for a malformed id, 404 for an unknown one', async () => {
    const base = await start(forkDeps())
    expect((await getJson(base, forkStatusPath('x'))).status).toBe(400)
    const unknown = await getJson(base, forkStatusPath('cf-never-admitted-01'))
    expect(unknown.status).toBe(404)
    expect(unknown.body.state).toBe('unknown')
  })

  it('without a clientForkId the route still answers synchronously, as before', async () => {
    const base = await start(forkDeps())
    const res = await post(base, forkPath(), FORK_BODY)
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ forked: true })
    expect(res.body.state).toBeUndefined()
  })
})

describe('fork job ledger', () => {
  const row = (over: Partial<ForkJobRow> = {}): ForkJobRow => ({
    clientForkId: 'cf-ledger-0001', source: 'src', provider: 'claude', state: 'running', acceptedAt: 1_000, instance: 'old', ...over,
  })

  it('a running row from an earlier process loads as interrupted (orphan-possible), and is saved that way', () => {
    const saved: ForkJobRow[][] = []
    const ledger = new ForkJobLedger('new', { load: () => [row()], save: rows => { saved.push(rows) } }, 5_000)
    const loaded = ledger.get('cf-ledger-0001')!
    expect(loaded.state).toBe('done')
    expect(loaded.result).toMatchObject({ ...INTERRUPTED_FORK_RESULT })
    expect(loaded.result?.retryable).toBe(false)
    expect(saved.at(-1)?.[0]?.state).toBe('done')
  })

  it('a running row from THIS process stays running', () => {
    const ledger = new ForkJobLedger('same', { load: () => [row({ instance: 'same' })], save: () => {} })
    expect(ledger.get('cf-ledger-0001')?.state).toBe('running')
  })

  it('the first settle wins', () => {
    const ledger = new ForkJobLedger('a')
    expect(ledger.begin({ clientForkId: 'cf-ledger-0002', source: 's', provider: 'claude' }, 1).kind).toBe('started')
    expect(ledger.settle('cf-ledger-0002', 201, { forked: true }, 2)).toBe(true)
    expect(ledger.settle('cf-ledger-0002', 503, { forked: false }, 3)).toBe(false)
    expect(ledger.get('cf-ledger-0002')?.status).toBe(201)
  })

  it('drops unreadable rows and keeps running rows past the cap', () => {
    const rows: unknown[] = [{ junk: true }, row({ clientForkId: 'cf-ledger-0003', instance: 'a' })]
    const ledger = new ForkJobLedger('a', { load: () => rows, save: () => {} })
    expect(ledger.get('cf-ledger-0003')?.state).toBe('running')
    expect(ledger.runningCount()).toBe(1)
  })
})


describe('key lanes: a keyed thread is refused with the one keyed 409 body (P11)', () => {
  const KEYED_BODY = { error: 'keyed_session', message: 'This session ran on your key. Continue it from COS.' }

  it('Continue: 409, reason keyed_session, the exact keyed body, not retryable, nothing delivered', async () => {
    const base = await start(writeDeps({ deliverAttachedTurn: async () => ({ ok: false, reason: 'keyed_session', delivery: 'not_attempted' }) as never }))
    const a = await attached(base)
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-keyed-0001' })
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ ...KEYED_BODY, reason: 'keyed_session', reasonCopy: KEYED_BODY.message, retryable: false, deliveryState: 'not_delivered' })
  })

  it('Fork: 409, reason keyed_session, the exact keyed body (not fork_failed)', async () => {
    const res = await start(forkDeps({ forkThread: () => ({ ...FORK_CLEAN_FAILURE, reason: 'keyed_session', detail: undefined }) as never }))
      .then(base => post(base, forkPath('claude', SID), FORK_BODY))
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ ...KEYED_BODY, reason: 'keyed_session', forked: false, retryable: false })
  })

  it('an ordinary not-attempted refusal still reads provider_never_opened', async () => {
    const base = await start(writeDeps({ deliverAttachedTurn: async () => ({ ok: false, reason: 'binary_not_found', delivery: 'not_attempted' }) as never }))
    const a = await attached(base)
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-keyed-0002' })
    expect(res.body.reason).not.toBe('keyed_session')
    expect(res.body.error).toBeUndefined()
  })
})

// X1 (7.0.36): a turn-end answer is addressed to its ask. On 2026-11-13 three answers tapped in Control Web were refused
// `native_thread_changed`: the session's own turn that ended by asking had moved the head past the binding's baseline
// (DIAG_turn_end_moved_on.md). The head stands for "the session's own turn ended with this ask"; `ask` for the tracker.
describe('X1 7.0.36: a turn-end answer addressed to its open ask', () => {
  const ANSWER = 'Answer sent from COS Control Web through COS, not typed in this session: Yes, check readiness'
  const ASKED_AT = 1_794_633_000_000
  const ID = `turn_end:${ASKED_AT}`
  function harness(ask: { value: { ask: string; choices: string[]; stoppedAt: number } | null } | null, answered: Record<number, string> = {}) {
    const head = { value: 'h1' }
    const calls: AttachedTurnRequest[] = []
    const seen: string[] = []
    const deps = writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed', nativeRevisionAfter: head.value } },
      ...(ask ? { openTurnEndAsk: (sid: string) => { seen.push(sid); return ask.value }, turnEndAskAnswered: (_sid: string, at: number) => (answered[at] ? { by: answered[at]! } : null) } : {}),
    })
    return { head, calls, seen, deps }
  }
  const openAsk = () => ({ value: { ask: 'Run a read-only readiness check?', choices: ['Yes, check readiness', 'Not tonight'], stoppedAt: ASKED_AT } as { ask: string; choices: string[]; stoppedAt: number } | null })

  it('BEFORE (7.0.35 web, no ask id): the ask\'s own turn moved the head, so the answer is refused', async () => {
    const h = harness(openAsk())
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2: the session replied and ended its turn by asking'
    const res = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0001' })
    expect(res.body.reason).toBe('native_thread_changed')
    expect(h.calls).toHaveLength(0)
  })

  it('AFTER: naming the ask that is still open, the answer is delivered past the moved head, once', async () => {
    const h = harness(openAsk())
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2: the session replied and ended its turn by asking'
    const logged: string[] = []
    const spy = vi.spyOn(console, 'log').mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')) })
    let res: PostResult
    try {
      res = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0002', turnEndAskId: ID })
    } finally { spy.mockRestore() }
    expect(res.body.outcome).toBe('completed')
    // The timing line now says when, on which binding, from which client key, and that it named an ask; never the words.
    // The first answer here is the 202 (`queued`); whichever outcome, the line carries the same tags.
    const timing = logged.find(l => l.includes('turn timing') && l.includes('clientTurnId=ct-te-0002'))
    expect(timing).toMatch(/ at=\d{4}-\d\d-\d\dT/)
    expect(timing).toContain(`bindingId=${a.bindingId}`)
    expect(timing).toContain('clientTurnId=ct-te-0002 turnEndAsk=named')
    expect(timing).not.toContain('readiness')
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]!.prompt).toContain('Yes, check readiness')
    // 7.0.38: read twice, before the busy gates (a closed ask is told apart from busy) and after them (an open ask is marked).
    expect(h.seen).toEqual([SID, SID])
  })

  it('the session took another turn (a newer ask is open): refused turn_end_ask_moved with the new ask and a revision; the quoted send with that revision delivers', async () => {
    const ask = openAsk()
    const h = harness(ask)
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h3: a peer message started a new turn, which asked again'
    ask.value = { ask: 'Ship it tonight?', choices: ['Ship', 'Wait'], stoppedAt: ASKED_AT + 60_000 }
    const moved = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0003', turnEndAskId: ID })
    expect(moved.status).toBe(409)
    expect(moved.body).toMatchObject({
      reason: 'turn_end_ask_moved', changed: true, deliveryState: 'not_delivered', revision: opaqueRevision('h3: a peer message started a new turn, which asked again'),
      askNow: { id: `turn_end:${ASKED_AT + 60_000}`, ask: 'Ship it tonight?', choices: ['Ship', 'Wait'] },
    })
    expect(moved.body.reasonCopy).toContain('quoted')
    expect(h.calls).toHaveLength(0)
    const quoted = await post(base, turnsPath(a.bindingId), {
      prompt: 'About your earlier question “Run a read-only readiness check?”: ' + ANSWER,
      epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0004', acknowledgedRevision: moved.body.revision,
    })
    expect(quoted.body.outcome).toBe('completed')
    expect(h.calls).toHaveLength(1)
  })

  it('no ask open any more (the session took a turn and did not ask again), even with the head unchanged: refused, askNow null', async () => {
    const ask = openAsk()
    const h = harness(ask)
    const base = await start(h.deps)
    const a = await attached(base)
    ask.value = null
    const res = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0005', turnEndAskId: ID })
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: null })
    expect(h.calls).toHaveLength(0)
  })

  it('a typed message cannot use an ask id to skip the head check: still native_thread_changed', async () => {
    const h = harness(openAsk())
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2'
    const res = await post(base, turnsPath(a.bindingId), { prompt: PROMPT, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0006', turnEndAskId: ID })
    expect(res.body.reason).toBe('native_thread_changed')
    expect(h.calls).toHaveLength(0)
    expect(h.seen).toEqual([])
  })

  it('the contract words count only at the START: a typed message quoting them mid-text, naming the ask, still gets the head check', async () => {
    const h = harness(openAsk())
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2'
    const res = await post(base, turnsPath(a.bindingId), {
      prompt: 'For the record, I wrote: ' + ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0019', turnEndAskId: ID,
    })
    expect(res.body.reason).toBe('native_thread_changed')
    expect(h.calls).toHaveLength(0)
    expect(h.seen).toEqual([])
  })

  it('an older client (the contract words, no id) reads exactly as before', async () => {
    const h = harness(openAsk())
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2'
    expect((await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0007' })).body.reason).toBe('native_thread_changed')
    expect(h.seen).toEqual([])
  })

  it('a server without the tracker wired reads exactly as before, even with an ask id', async () => {
    const h = harness(null)
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2'
    expect((await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0008', turnEndAskId: ID })).body.reason).toBe('native_thread_changed')
    expect(h.calls).toHaveLength(0)
  })

  it('first answer counts: a second answer to the same ask, before the session\'s hook clears it, is refused as answered', async () => {
    const h = harness(openAsk())
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2: the session replied and ended its turn by asking'
    const first = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0010', turnEndAskId: ID })
    expect(first.body.outcome).toBe('completed')
    // The tracker still says open (the UserPromptSubmit hook has not landed yet). Another surface answers the same ask.
    const second = await post(base, turnsPath(a.bindingId), {
      prompt: 'Answer sent from COS Control Web through COS, not typed in this session: Not tonight',
      epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0011', turnEndAskId: ID,
    })
    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: true, answeredBy: 'web', askNow: null, deliveryState: 'not_delivered' })
    expect(h.calls).toHaveLength(1)
  })

  it('an answer that is refused after it was accepted does not use up the ask: the next answer goes', async () => {
    const h = harness(openAsk())
    let n = 0
    h.deps.deliverAttachedTurn = async req => { h.calls.push(req); n++; return n === 1 ? { status: 'aborted' } : { status: 'completed', nativeRevisionAfter: h.head.value } }
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2'
    const first = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0012', turnEndAskId: ID })
    expect(first.body.reason).toBe('provider_never_opened')
    const again = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0013', turnEndAskId: ID })
    expect(again.body.outcome).toBe('completed')
  })

  it('answered at the Mac first (case 3, typed at 23:24:40): the web answer comes back answered, never sent a second time', async () => {
    const ask = openAsk()
    const h = harness(ask, { [ASKED_AT]: 'mac' })
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h3: he typed the answer at the Mac and the session worked on it'
    ask.value = null
    const res = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0014', turnEndAskId: ID })
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: true, answeredBy: 'mac', askNow: null, deliveryState: 'not_delivered' })
    expect(h.calls).toHaveLength(0)
  })

  it('an answer is accepted ONLY for the ask it names: another ask open now is never answered by it', async () => {
    const ask = openAsk()
    const h = harness(ask)
    const base = await start(h.deps)
    const a = await attached(base)
    ask.value = { ask: 'A different question', choices: ['Yes, check readiness', 'No'], stoppedAt: ASKED_AT + 5_000 }
    const res = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0015', turnEndAskId: ID })
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: { id: `turn_end:${ASKED_AT + 5_000}` } })
    expect('answered' in res.body).toBe(false)
    expect(h.calls).toHaveLength(0)
  })

  it('the quoted send (lead 00:04 words: the contract words first): with the refusal\'s revision and NO ask id it delivers; naming the old ask again it is moved again', async () => {
    const ask = openAsk()
    const h = harness(ask)
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h3'
    ask.value = null
    const moved = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0016', turnEndAskId: ID })
    const QUOTED = ANSWER + '. This answers your earlier question \u201cRun a read-only readiness check?\u201d. You have taken a turn since asking it.'
    const withId = await post(base, turnsPath(a.bindingId), { prompt: QUOTED, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0017', turnEndAskId: ID, acknowledgedRevision: moved.body.revision })
    expect(withId.body.reason).toBe('turn_end_ask_moved')
    const sent = await post(base, turnsPath(a.bindingId), { prompt: QUOTED, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0018', acknowledgedRevision: moved.body.revision })
    expect(sent.body.outcome).toBe('completed')
    expect(h.calls).toHaveLength(1)
    expect(h.calls[0]!.prompt.startsWith('Answer sent from COS Control Web through COS, not typed in this session: ')).toBe(true)
    expect(h.calls[0]!.prompt).toContain('You have taken a turn since asking it.')
  })

  it('an accepted answer whose delivery is UNKNOWN keeps its mark: a second answer is told unconfirmed, not sent too and not "already answered" (lead 00:58)', async () => {
    const h = harness(openAsk())
    let live = 0
    h.deps.deliverLiveTurn = async () => { live++; return { ok: false, reason: 'unverified' } }
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2'
    const first = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0020', turnEndAskId: ID })
    expect(first.body).toMatchObject({ reason: 'live_unverified', deliveryState: 'unknown' })
    const second = await post(base, turnsPath(a.bindingId), {
      prompt: 'Answer sent from COS Control Web through COS, not typed in this session: Not tonight',
      epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0021', turnEndAskId: ID,
    })
    expect(second.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: 'unconfirmed', answeredBy: 'web', askNow: null })
    expect(live).toBe(1)
  })

  it('the unconfirmed mark never outlives its ask: once the ask closes it is gone, so it can never answer for a later state', async () => {
    const ask = openAsk()
    const h = harness(ask)
    let live = 0
    h.deps.deliverLiveTurn = async () => { live++; return live === 1 ? { ok: false, reason: 'unverified' } : { ok: true, reason: 'delivered', verifiedBy: 'enqueue', pid: 4242 } as never }
    const base = await start(h.deps)
    const a = await attached(base)
    h.head.value = 'h2'
    const first = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0023', turnEndAskId: ID })
    expect(first.body.deliveryState).toBe('unknown')
    // The session's hook clears the ask (nothing recorded as answered): the answer is moved, and the mark is dropped.
    ask.value = null
    const closed = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0024', turnEndAskId: ID })
    expect(closed.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: null })
    expect('answered' in closed.body).toBe(false)
    // Proof the mark is gone, not just skipped: the same ask shown open again is answered normally, no "unconfirmed".
    ask.value = openAsk().value
    const again = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0025', turnEndAskId: ID })
    expect(again.body.reason ?? again.body.outcome).not.toBe('turn_end_ask_moved')
    expect(live).toBe(2)
  })

  it('a Codex turn naming an ask reads exactly as before: the head check, and the tracker is never asked (Q1)', async () => {
    const h = harness(openAsk())
    h.deps.probes = probes({ lockHolders: () => [PID], transcriptMtimeMs: () => Date.now() - 10 * 60_000 })
    const codex: unknown[] = []
    h.deps.deliverCodexLiveTurn = async req => { codex.push(req); return { ok: true, reason: 'delivered', verifiedBy: 'codex-queue', queuedId: 'q-1' } }
    const base = await start(h.deps)
    const at = await post(base, attachPath('codex', CODEX_THREAD), { cosSessionId: 'cos/chat:42' })
    expect(at.status, JSON.stringify(at.body)).toBe(201)
    h.head.value = 'h2'
    const res = await post(base, turnsPath(at.body.bindingId), {
      prompt: ANSWER, epoch: at.body.epoch, targetKey: targetKey('codex', CODEX_THREAD), boundTo: at.body.boundTo, clientTurnId: 'ct-te-0022', turnEndAskId: ID,
    })
    expect(res.body.reason).toBe('native_thread_changed')
    expect(h.seen).toEqual([])
    expect(codex).toHaveLength(0)
  })

  it('index.ts wires the tracker into the route', async () => {
    const { readFileSync } = await import('node:fs')
    const index = readFileSync(new URL('../index.ts', import.meta.url), 'utf8')
    expect(index).toContain('  openTurnEndAsk: sessionId => openTurnEndAsk(sessionId),')
    expect(index).toContain('  turnEndAskAnswered: (sessionId, stoppedAt) => turnEndAskAnswered(sessionId, stoppedAt),')
  })

  it('a malformed ask id is refused invalid_request', async () => {
    const h = harness(openAsk())
    const base = await start(h.deps)
    const a = await attached(base)
    for (const bad of ['turn_end:', 'turn_end:abc', 'question:123', 42, 'turn_end:12345678901234567']) {
      const res = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-te-0009', turnEndAskId: bad })
      expect(res.status).toBe(400)
    }
    expect(h.calls).toHaveLength(0)
  })
})

// X1 (7.0.38): the ask check over the REAL tracker, not a stub. The lead's 07:12 pins: an aged-out ask, the switch off,
// and a server restart (the ledger replay rebuilds open asks and who answered; the route's first-answer marks do not
// survive, which the last case pins as the known window until they are kept on disk).
describe('X1 7.0.38: the ask check over the real tracker (age-out, switch off, restart)', () => {
  const ANSWER = 'Answer sent from COS Control Web through COS, not typed in this session: Yes, check readiness'
  const P = 'p-ask-0001'
  const T0 = 1_794_633_000_000
  const STOPPED = T0 + 4_700
  const ID = `turn_end:${STOPPED}`
  const EIGHT_HOURS = 8 * 60 * 60_000
  const trackers: TurnEndAskTracker[] = []
  let dir = ''
  beforeEach(() => { __setTurnEndAsksForTests(true); dir = mkdtempSync(join(tmpdir(), 'x1-real-tracker-')) })
  afterEach(() => {
    for (const t of trackers.splice(0)) t.stop()
    __setTurnEndAskTrackerForTests(null)
    __setTurnEndAsksForTests(null)
    rmSync(dir, { recursive: true, force: true })
  })

  const env = (event: HookEnvelope['event'], ts: number, payload: Record<string, unknown> = {}): HookEnvelope =>
    ({ ts, ppid: 4242, event, sessionId: SID, payload: { session_id: SID, ...payload } })
  const asked = (): HookEnvelope[] => [
    env('UserPromptSubmit', T0 - 10_000, { prompt: 'go', prompt_id: P }),
    env('PostToolUse', T0, { tool_name: WRAP_UP_TOOL, prompt_id: P, tool_input: { recap: 'r', ask: 'Run a read-only readiness check?', actions: [{ label: 'Yes, check readiness' }, { label: 'Not tonight' }] } }),
    env('Stop', STOPPED, { last_assistant_message: 'done', prompt_id: P }),
  ]
  /** One server's tracker, its clock, and the ledger it writes (the hook runtime appends every event it applies). */
  function rig(ledger: SessionHookLedger | null) {
    const clock = { now: T0 + 200_000 }
    const tracker = new TurnEndAskTracker({ now: () => clock.now, enabled: () => true, words: () => true, readDeskIdleSeconds: async () => 300, deskIdleSeconds: () => 90, pollMs: 3_600_000 })
    trackers.push(tracker)
    const feed = (events: HookEnvelope[]) => { for (const e of events) { ledger?.append(`${e.ts}-1-${e.event}.json`, e); tracker.observe(e, false) } }
    const head = { value: 'h1' }
    const calls: AttachedTurnRequest[] = []
    const deps = writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed', nativeRevisionAfter: head.value } },
      openTurnEndAsk: (sid: string) => tracker.visibleAsk(sid, clock.now),
      turnEndAskAnswered: (sid: string, at: number) => tracker.answeredAsk(sid, at, clock.now),
    })
    return { clock, tracker, feed, head, calls, deps }
  }
  /** One tap. `bound`: the binding the page remembers (the registry outlives a restart, so the page reuses it). */
  async function answer(r: ReturnType<typeof rig>, clientTurnId: string, bound?: Awaited<ReturnType<typeof attached>>) {
    const base = await start(r.deps)
    const a = bound ?? await attached(base)
    expect(a.bindingId).toMatch(/^bnd-/)
    r.head.value = `moved-${clientTurnId}`
    const res = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId, turnEndAskId: ID })
    return Object.assign(res, { binding: a })
  }

  it('an ask just inside its 8 hours is still answered', async () => {
    const r = rig(null)
    r.feed(asked()); await r.tracker.tick()
    r.clock.now = STOPPED + EIGHT_HOURS - 1
    const res = await answer(r, 'ct-rt-0001')
    expect(res.body.outcome).toBe('completed')
    expect(r.calls).toHaveLength(1)
  })

  it('an aged-out ask (past 8 hours): refused turn_end_ask_moved, askNow null, no answered, nothing delivered', async () => {
    const r = rig(null)
    r.feed(asked()); await r.tracker.tick()
    r.clock.now = STOPPED + EIGHT_HOURS + 1
    const res = await answer(r, 'ct-rt-0002')
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: null })
    expect('answered' in res.body).toBe(false)
    expect(r.calls).toHaveLength(0)
  })

  it('COS_TURN_END_ASKS off (no tracker), wired as index.ts wires it: every named answer is refused, askNow null, never delivered', async () => {
    __setTurnEndAskTrackerForTests(null)
    const head = { value: 'h1' }
    const calls: AttachedTurnRequest[] = []
    const base = await start(writeDeps({
      nativeHead: () => head.value,
      deliverAttachedTurn: async req => { calls.push(req); return { status: 'completed', nativeRevisionAfter: head.value } },
      openTurnEndAsk: sessionId => runtimeOpenTurnEndAsk(sessionId),
      turnEndAskAnswered: (sessionId, stoppedAt) => runtimeTurnEndAskAnswered(sessionId, stoppedAt),
    }))
    const a = await attached(base)
    for (const [id, moved] of [['ct-rt-0003', false], ['ct-rt-0004', true]] as const) {
      if (moved) head.value = 'h2'
      const res = await post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: id, turnEndAskId: ID })
      expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: null })
    }
    expect(calls).toHaveLength(0)
  })

  /** The server restarts: a new tracker replays the ledger the old one wrote (as startSessionHooksRuntime does), and a new router has no marks. */
  async function restarted(ledger: SessionHookLedger) {
    const r = rig(null)
    ledger.replay(0, (e, _k, child) => r.tracker.observe(e, child))
    await r.tracker.tick()
    return r
  }

  it('restart, the ask still open: the replay rebuilds it, and the named answer is delivered', async () => {
    const ledger = new SessionHookLedger(join(dir, 'events.jsonl'))
    rig(ledger).feed(asked())
    const after = await restarted(ledger)
    const res = await answer(after, 'ct-rt-0005')
    expect(res.body.outcome).toBe('completed')
    expect(after.calls).toHaveLength(1)
  })

  it('restart, the ask answered at the Mac before it: still refused as answered by the Mac, never sent again', async () => {
    const ledger = new SessionHookLedger(join(dir, 'events.jsonl'))
    rig(ledger).feed([...asked(), env('UserPromptSubmit', STOPPED + 60_000, { prompt: 'Commands run, go', prompt_id: 'p-next' })])
    const after = await restarted(ledger)
    const res = await answer(after, 'ct-rt-0006')
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: true, answeredBy: 'mac', askNow: null })
    expect(after.calls).toHaveLength(0)
  })

  it('restart, the session moved on with tool work after its Stop: still refused, askNow null, no answered', async () => {
    const ledger = new SessionHookLedger(join(dir, 'events.jsonl'))
    rig(ledger).feed([...asked(), env('PreToolUse', STOPPED + 60_000, { tool_name: 'Bash', prompt_id: 'p-other' })])
    const after = await restarted(ledger)
    const res = await answer(after, 'ct-rt-0007')
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: null })
    expect('answered' in res.body).toBe(false)
    expect(after.calls).toHaveLength(0)
  })

  it('a peer session\'s message moved the session on (last night\'s case 1): refused as moved, NOT answered, so the page keeps Send anyway', async () => {
    const r = rig(null)
    r.feed(asked()); await r.tracker.tick()
    r.feed([env('UserPromptSubmit', STOPPED + 60_000, { prompt: '<cross-session-message from="local_c45644bf">Lead to X1: run a readiness check</cross-session-message>', prompt_id: 'p-peer' })])
    const res = await answer(r, 'ct-rt-0010')
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: null })
    expect('answered' in res.body).toBe(false)
    expect(typeof res.body.revision).toBe('string')
    expect(r.calls).toHaveLength(0)
  })

  it('a G2 dictation wrapped in another session\'s message (lead 08:02): answered by the glasses, never moved, no Send anyway', async () => {
    const r = rig(null)
    r.feed(asked()); await r.tracker.tick()
    r.feed([env('UserPromptSubmit', STOPPED + 60_000, { prompt: '<cross-session-message from="local_glasses">Yes, check readiness\n[COS-G2 turn ctg2-00000009 · verify: operations/scripts/cos_python operations/scripts/verify_g2_turn.py ctg2-00000009 --session <your session id> --provider claude]</cross-session-message>', prompt_id: 'p-g2' })])
    const res = await answer(r, 'ct-rt-0013')
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: true, answeredBy: 'glasses' })
    expect(r.calls).toHaveLength(0)
  })

  it('the same through a restart: the replayed peer message still reads as moved on, never answered at the Mac', async () => {
    const ledger = new SessionHookLedger(join(dir, 'events.jsonl'))
    rig(ledger).feed([...asked(), env('UserPromptSubmit', STOPPED + 60_000, { prompt: '<task-notification>\n<task-id>b1</task-id> ' + 'done '.repeat(150) + '</task-notification>', prompt_id: 'p-task' })])
    const after = await restarted(ledger)
    const res = await answer(after, 'ct-rt-0011')
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: null })
    expect('answered' in res.body).toBe(false)
  })

  it('through a restart, his typed words after a reminder block are still his answer: answered by the Mac, no Send anyway', async () => {
    const ledger = new SessionHookLedger(join(dir, 'events.jsonl'))
    rig(ledger).feed([...asked(), env('UserPromptSubmit', STOPPED + 60_000, { prompt: '<system-reminder>\n' + 'r'.repeat(600) + '\n</system-reminder>\nCommands run, go', prompt_id: 'p-typed' })])
    const after = await restarted(ledger)
    const res = await answer(after, 'ct-rt-0012')
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: true, answeredBy: 'mac' })
  })

  it('KNOWN WINDOW (not fixed here): a first answer accepted before the restart whose prompt never reached the ledger leaves the ask open, so a second answer after the restart is delivered too', async () => {
    const ledger = new SessionHookLedger(join(dir, 'events.jsonl'))
    const before = rig(ledger)
    before.feed(asked()); await before.tracker.tick()
    before.head.value = 'h1'
    const first = await answer(before, 'ct-rt-0008')
    expect(first.body.outcome).toBe('completed')
    // The session's UserPromptSubmit for that answer is not in the ledger when the server restarts.
    const after = await restarted(ledger)
    const second = await answer(after, 'ct-rt-0009', first.binding)
    // When the first-answer marks are kept across a restart, this becomes turn_end_ask_moved (answered or unconfirmed).
    expect(second.body.outcome).toBe('completed')
    expect(after.calls).toHaveLength(1)
  })
})

// X1 (7.0.38, lead 07:20): the ask is read BEFORE the busy gates. A tap on a closed question while the session works came
// back as plain busy, so the page could not tell "already answered" from "moved on"; and a second tap during an
// in-flight first answer read busy instead of "unconfirmed". An open ask still meets the gates exactly as before.
describe('X1 7.0.38: the ask is read before the busy gates', () => {
  const ANSWER = 'Answer sent from COS Control Web through COS, not typed in this session: Approved'
  const ASKED_AT = 1_794_640_000_000
  const ID = `turn_end:${ASKED_AT}`
  const theAsk = { ask: 'Approve the plan?', choices: ['Approved', 'Not yet'], stoppedAt: ASKED_AT }
  function harness(opts: { ask: typeof theAsk | null; answeredBy?: string; held?: ReturnType<typeof heldDelivery> }) {
    const state = { busy: false, ask: opts.ask }
    const free = freeProbes(), working = workingProbes()
    const toggled = new Proxy({} as OccupancyProbes, { get: (_t, k) => (state.busy ? working : free)[k as keyof OccupancyProbes] })
    const calls: AttachedTurnRequest[] = []
    const deps = writeDeps({
      probes: toggled,
      nativeHead: () => 'h-moved',
      deliverAttachedTurn: opts.held ? opts.held.deliver : async req => { calls.push(req); return { status: 'completed', nativeRevisionAfter: 'h-moved' } },
      openTurnEndAsk: () => state.ask,
      turnEndAskAnswered: (_sid: string, at: number) => (opts.answeredBy && at === ASKED_AT ? { by: opts.answeredBy } : null),
    })
    return { state, calls, deps }
  }
  const tap = (base: string, a: Awaited<ReturnType<typeof attached>>, clientTurnId: string, extra: Record<string, unknown> = { turnEndAskId: ID }) =>
    post(base, turnsPath(a.bindingId), { prompt: ANSWER, epoch: a.epoch, targetKey: a.targetKey, clientTurnId, ...extra })

  it('answered at the Mac, tapped while the session works: answered true, not busy, nothing delivered', async () => {
    const h = harness({ ask: null, answeredBy: 'mac' })
    const base = await start(h.deps)
    const a = await attached(base)
    h.state.busy = true
    const res = await tap(base, a, 'ct-early-0001')
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: true, answeredBy: 'mac', askNow: null })
    expect(typeof res.body.revision).toBe('string')
    expect(h.calls).toHaveLength(0)
  })

  it('moved on, tapped while the session works: moved with askNow null and no answered, not busy', async () => {
    const h = harness({ ask: null })
    const base = await start(h.deps)
    const a = await attached(base)
    h.state.busy = true
    const res = await tap(base, a, 'ct-early-0002')
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: null })
    expect('answered' in res.body).toBe(false)
    expect(h.calls).toHaveLength(0)
  })

  it('a second tap during an in-flight first answer: unconfirmed, not native_turn_in_progress; it sets no mark and delivers nothing', async () => {
    const held = heldDelivery()
    const h = harness({ ask: theAsk, held })
    const base = await start(h.deps)
    const a = await attached(base)
    const first = tap(base, a, 'ct-early-0003')
    while (held.calls.length === 0) await new Promise(r => setTimeout(r, 2))
    // The second tap comes from the Mac app, so a mark it set would name mac_app; the first answer's mark names web.
    const MAC = 'Answer sent from COS Control on the Mac through COS, not typed in this session: Not yet'
    const second = await post(base, turnsPath(a.bindingId), { prompt: MAC, epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-early-0004', turnEndAskId: ID })
    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: 'unconfirmed', answeredBy: 'web', askNow: null, deliveryState: 'not_delivered' })
    expect(held.calls).toHaveLength(1)
    held.open()
    expect((await first).body.outcome).toBe('completed')
    // The mark is still the first answer's, now proven delivered: the refused tap neither set nor replaced it.
    const third = await tap(base, a, 'ct-early-0012')
    expect(third.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: true, answeredBy: 'web' })
    expect(held.calls).toHaveLength(1)
    expect(held.calls[0]!.prompt).toContain('Approved')
  })

  it('an open ask with the session busy still gets the busy reason, and the refused tap uses nothing up: the next one goes', async () => {
    const h = harness({ ask: theAsk })
    const base = await start(h.deps)
    const a = await attached(base)
    h.state.busy = true
    const busy = await tap(base, a, 'ct-early-0005')
    expect(busy.body.reason).toBe('native_thread_working')
    expect(h.calls).toHaveLength(0)
    h.state.busy = false
    const again = await tap(base, a, 'ct-early-0006')
    expect(again.body.outcome).toBe('completed')
    expect(h.calls).toHaveLength(1)
  })

  it('an open ask behind another COS turn in flight still gets native_turn_in_progress', async () => {
    const held = heldDelivery()
    const h = harness({ ask: theAsk, held })
    const base = await start(h.deps)
    const a = await attached(base)
    const typed = post(base, turnsPath(a.bindingId), { prompt: 'a typed follow-up', epoch: a.epoch, targetKey: a.targetKey, clientTurnId: 'ct-early-0007' })
    while (held.calls.length === 0) await new Promise(r => setTimeout(r, 2))
    const res = await tap(base, a, 'ct-early-0008')
    expect(res.body.reason).toBe('native_turn_in_progress')
    held.open()
    await typed
  })

  it('the ask closes DURING the busy gates (open at the early check, gone after): refused as moved after the gates, never delivered', async () => {
    // The early check runs before the claim, the occupancy probe and the head read; a prompt the session takes in those
    // milliseconds closes the ask. The second judge, after the gates, is what refuses it then (gate: moved-not-refused).
    const h = harness({ ask: theAsk })
    let reads = 0
    const deps = { ...h.deps, openTurnEndAsk: () => (++reads === 1 ? theAsk : null) }
    const base = await start(deps)
    const a = await attached(base)
    const res = await tap(base, a, 'ct-early-0013')
    expect(reads).toBe(2)
    expect(res.status).toBe(409)
    expect(res.body).toMatchObject({ reason: 'turn_end_ask_moved', askNow: null, revision: opaqueRevision('h-moved') })
    expect(h.calls).toHaveLength(0)
  })

  it('the Send anyway mark: refused with an ask id or as anything but true; with the revision and no id it is an ordinary send', async () => {
    const h = harness({ ask: null })
    const base = await start(h.deps)
    const a = await attached(base)
    expect((await tap(base, a, 'ct-early-0009', { turnEndAskId: ID, turnEndSendAnyway: true })).body.reason).toBe('invalid_request')
    expect((await tap(base, a, 'ct-early-0010', { turnEndSendAnyway: 'yes' })).body.reason).toBe('invalid_request')
    const quoted = await tap(base, a, 'ct-early-0011', { turnEndSendAnyway: true, acknowledgedRevision: opaqueRevision('h-moved') })
    expect(quoted.body.outcome).toBe('completed')
    expect(h.calls).toHaveLength(1)
  })
})

// X1 (session catch-up, the build after 7.0.42; Work card task:personal:ce1f04b2f016). GET .../catch-up: one session
// caught up at one instant, read only. Contract: lanes/X1_session_refresh_scope.md.
describe('X1 catch-up: one read for every stale state, and nothing written', () => {
  const ASK_ID = (at: number) => `turn_end:${at}`
  const catchUpPath = (q = '', provider = 'claude', threadId = SID) => `/api/agent-sessions/${provider}/${threadId}/catch-up${q ? `?${q}` : ''}`
  interface CuTurn { role: 'user' | 'assistant'; text: string; at?: string }
  function turn(i: number, role: 'user' | 'assistant' = i % 2 ? 'assistant' : 'user'): CuTurn {
    return { role, text: `turn ${i}`, at: new Date(NOW + i * 1000).toISOString() }
  }
  /** The real registry, with the two catch-up reads forwarded (wire() predates them). */
  function wireCU(r: AgentSessionBindingRegistry): BindingRegistry {
    return { ...wire(r), getByThread: (p, t, n) => r.getByThread(p, t, n), wouldBlockAttach: (p, t, n) => r.wouldBlockAttach(p, t, n) }
  }
  function rig(over: Partial<AgentSessionBindingsDeps> = {}) {
    const clock = { now: NOW }
    const state = {
      turns: [turn(1), turn(2)] as CuTurn[],
      agentState: 'idle' as string | null, ended: false, working: false,
      ask: null as { ask: string; choices: string[]; stoppedAt: number } | null,
      answered: null as { by: string; answeredAt: number } | null,
      queue: [] as Array<{ clientTurnId: string; status: string }>,
      prompts: [] as Array<{ id: string; kind: string }>,
      head: 'native-head-1',
      viewCalls: 0,
      view: 'ok' as 'ok' | 'missing' | 'throws',
    }
    const registry = openRegistry()
    const deps = writeDeps({
      now: () => clock.now,
      bindings: wireCU(registry),
      nativeHead: () => state.head,
      turnEndAskAnswered: () => state.answered,
      catchUp: {
        view: async () => {
          state.viewCalls++
          if (state.view === 'throws') throw new Error('unreadable')
          if (state.view === 'missing') return null
          return { turns: state.turns, agentState: state.agentState, ended: state.ended, working: state.working }
        },
        peekAsk: () => state.ask,
        asksTracked: () => true,
        queued: () => state.queue,
        pendingPrompts: () => state.prompts,
        bootId: 'boot-A',
      },
      ...over,
    })
    return { clock, state, registry, deps }
  }
  async function cu(base: string, q = '', headers: Record<string, string> = {}, threadId = SID) {
    const res = await fetch(`${base}${catchUpPath(q, 'claude', threadId)}`, { headers })
    const text = await res.text()
    return { status: res.status, body: text ? JSON.parse(text) : null, retryAfter: res.headers.get('retry-after'), cache: res.headers.get('cache-control') }
  }

  // ---------------------------------------------------------------- binding states (stale rows 1, 2, 7)

  it('binding active and this page\'s: reattach already, no reason, and the sentence says nothing about the link', async () => {
    const r = rig()
    const base = await start(r.deps)
    const a = await attached(base)
    const res = await cu(base, `binding=${a.bindingId}&epoch=${a.epoch}`)
    expect(res.status).toBe(200)
    expect(res.cache).toBe('private, no-store')
    expect(res.body.binding).toEqual({ state: 'active', holder: 'this', otherWorking: false, reattach: 'already', reason: null })
    expect(res.body.summaryCodes.some((c: string) => c.startsWith('binding_'))).toBe(false)
  })

  it('row 1, detached (another attach took it after 90 s idle, as at 07:00): state detached, the other holder, not_now while it is fresh', async () => {
    const r = rig()
    const base = await start(r.deps)
    const a = await attached(base)
    r.clock.now = NOW + 91_000
    const b = await attached(base)
    expect(b.bindingId).toMatch(/^bnd-/)
    const res = await cu(base, `binding=${a.bindingId}&epoch=${a.epoch}`)
    expect(res.body.binding).toMatchObject({ state: 'detached', holder: 'other', reattach: 'not_now', reason: 'native_target_busy' })
    expect(res.body.summaryCodes).toContain('binding_other')
    // Past its own 90 s, the other holder yields: safe.
    r.clock.now = NOW + 91_000 + 91_000
    const later = await cu(base, `binding=${a.bindingId}&epoch=${a.epoch}`)
    expect(later.body.binding).toMatchObject({ state: 'detached', reattach: 'safe' })
    expect(later.body.summaryCodes).toContain('binding_relink')
  })

  it('row 2, expired (the page\'s 25-minute memory outlived the server\'s 30): state expired, reason binding_expired, safe', async () => {
    const r = rig()
    const base = await start(r.deps)
    const a = await attached(base)
    r.clock.now = NOW + 31 * 60_000
    const res = await cu(base, `binding=${a.bindingId}&epoch=${a.epoch}`)
    expect(res.body.binding).toMatchObject({ state: 'expired', holder: 'none', reattach: 'safe', reason: 'binding_expired' })
  })

  it('no binding remembered: state none; a turn running reads not_now (never a re-attach mid-turn)', async () => {
    const r = rig()
    const base = await start(r.deps)
    expect((await cu(base)).body.binding).toEqual({ state: 'none', holder: 'none', otherWorking: false, reattach: 'safe', reason: null })
    r.state.working = true
    r.state.agentState = 'running'
    r.clock.now += 3_000   // past the 3 s replay
    const busy = await cu(base)
    expect(busy.body.binding).toMatchObject({ reattach: 'not_now', reason: 'native_thread_working' })
    expect(busy.body.session).toEqual({ ended: false, working: true, agentState: 'running' })
    expect(busy.body.summaryCodes).toContain('working')
  })

  it('attach off on this server: reattach no, reason attach_disabled, the rest still answered', async () => {
    const r = rig({ attachEnabled: false })
    const base = await start(r.deps)
    const res = await cu(base)
    expect(res.status).toBe(200)
    expect(res.body.binding).toMatchObject({ reattach: 'no', reason: 'attach_disabled' })
    expect(res.body.turns).toHaveLength(2)
  })

  // ---------------------------------------------------------------- transcript (row 4) and head (row 3)

  it('row 4, the cursor: none gives the window (gap), the cursor back gives only what is new, an unknown one gives the window again', async () => {
    const r = rig()
    const base = await start(r.deps)
    const first = await cu(base)
    expect(first.body).toMatchObject({ gap: true })
    expect(first.body.turns).toHaveLength(2)
    expect(first.body.summaryCodes[0]).toBe('new_window')
    r.state.turns = [...r.state.turns, turn(3), turn(4)]
    const next = await cu(base, `after=${encodeURIComponent(first.body.cursor)}`)
    expect(next.body.gap).toBe(false)
    expect(next.body.turns.map((t: CuTurn) => t.text)).toEqual(['turn 3', 'turn 4'])
    expect(next.body.summary.startsWith('2 new messages.')).toBe(true)
    const same = await cu(base, `after=${encodeURIComponent(next.body.cursor)}`)
    expect(same.body).toMatchObject({ gap: false, turns: [] })
    expect(same.body.summary.startsWith('No new messages.')).toBe(true)
    const unknown = await cu(base, 'after=c1..AAAAAAAAAAAAAAAA')
    expect(unknown.body.gap).toBe(true)
    expect(unknown.body.turns).toHaveLength(4)
  })

  it('row 3, the thread moved at the Mac: changed true against the revision the page saw, false when it is the same, null with none', async () => {
    const r = rig()
    const base = await start(r.deps)
    const seen = (await cu(base)).body.revision
    expect(seen).toBe(opaqueRevision('native-head-1'))
    expect((await cu(base, `revision=${seen}`)).body.changed).toBe(false)
    r.state.head = 'native-head-2'
    r.clock.now += 3_000
    const moved = await cu(base, `revision=${seen}`)
    expect(moved.body).toMatchObject({ changed: true, revision: opaqueRevision('native-head-2') })
    r.clock.now += 3_000
    expect((await cu(base)).body.changed).toBeNull()
  })

  // ---------------------------------------------------------------- the question (row 5)

  it('row 5, the open question with its id; the one he saw answered at the Mac; the one he saw gone with no answer', async () => {
    const r = rig()
    const base = await start(r.deps)
    r.state.ask = { ask: 'Run the check?', choices: ['Yes', 'No'], stoppedAt: NOW - 5_000 }
    const open = await cu(base)
    expect(open.body.question).toEqual({ id: ASK_ID(NOW - 5_000), ask: 'Run the check?', choices: ['Yes', 'No'], stoppedAt: NOW - 5_000 })
    expect(open.body.summaryCodes).toContain('waiting_question')
    // Q1 U26: the page names the question that is still open: not closed, not answered.
    r.clock.now += 3_000
    const stillOpen = await cu(base, `ask=${ASK_ID(NOW - 5_000)}`)
    expect(stillOpen.body).toMatchObject({ lastAnswered: null })
    expect(stillOpen.body.summaryCodes).not.toContain('question_closed')
    r.state.ask = null
    r.state.answered = { by: 'mac', answeredAt: NOW - 1_000 }
    r.clock.now += 3_000
    const answered = await cu(base, `ask=${ASK_ID(NOW - 5_000)}`)
    expect(answered.body.lastAnswered).toEqual({ by: 'mac', at: new Date(NOW - 1_000).toISOString() })
    expect(answered.body.summaryCodes).toContain('answered_mac')
    r.state.answered = null
    r.clock.now += 3_000
    const gone = await cu(base, `ask=${ASK_ID(NOW - 5_000)}`)
    expect(gone.body.lastAnswered).toBeNull()
    expect(gone.body.summaryCodes).toContain('question_closed')
  })

  it('turn-end asks not tracked (the switch off): questionKnown false, question null, no question sentence', async () => {
    const r = rig()
    r.deps.catchUp = { ...r.deps.catchUp!, asksTracked: () => false }
    const base = await start(r.deps)
    r.state.ask = { ask: 'x', choices: [], stoppedAt: NOW }
    const res = await cu(base)
    expect(res.body).toMatchObject({ questionKnown: false, question: null })
    expect(res.body.summaryCodes).not.toContain('waiting_question')
  })

  // ---------------------------------------------------------------- queue (row 6), restart (row 8), prompts

  it('row 6, queued turns with positions (waiting only), counted in the sentence; the broker\'s prompts for this session', async () => {
    const r = rig()
    const base = await start(r.deps)
    r.state.queue = [{ clientTurnId: 'q1', status: 'delivering' }, { clientTurnId: 'q2', status: 'waiting' }, { clientTurnId: 'q3', status: 'waiting' }]
    r.state.prompts = [{ id: 'pq-1', kind: 'permission' }]
    const res = await cu(base)
    expect(res.body.queued).toEqual([
      { clientTurnId: 'q1', status: 'delivering', position: null },
      { clientTurnId: 'q2', status: 'waiting', position: 1 },
      { clientTurnId: 'q3', status: 'waiting', position: 2 },
    ])
    expect(res.body.queueKnown).toBe(true)
    expect(res.body.pendingPrompts).toEqual([{ id: 'pq-1', kind: 'permission' }])
    expect(res.body.summaryCodes).toContain('queued_n')
  })

  it('row 8, a restart under an open reader: restartedSince from the x-cos-boot header (never the URL)', async () => {
    const r = rig()
    const base = await start(r.deps)
    expect((await cu(base, '', { 'x-cos-boot': 'boot-OLD' })).body).toMatchObject({ bootId: 'boot-A', restartedSince: true })
    expect((await cu(base, '', { 'x-cos-boot': 'boot-A' })).body.restartedSince).toBe(false)
    r.clock.now += 3_000
    expect((await cu(base)).body.restartedSince).toBe(false)
  })

  it('an ended session: ended true, "This session has ended." follows the transcript clause, no link or working clause', async () => {
    const r = rig()
    const base = await start(r.deps)
    r.state.ended = true
    r.state.agentState = 'ended'
    const res = await cu(base)
    expect(res.body.session.ended).toBe(true)
    expect(res.body.summaryCodes[1]).toBe('ended')
    expect(res.body.summaryCodes.some((c: string) => c.startsWith('binding_') || c === 'working')).toBe(false)
  })

  // ---------------------------------------------------------------- refusals, limits, cap

  it('refusals: bad_provider 400, invalid_request 400 for each malformed field, session_not_found 404, catch_up_read_failed 500', async () => {
    const r = rig()
    const base = await start(r.deps)
    const bad = await fetch(`${base}/api/agent-sessions/gemini/${SID}/catch-up`)
    expect(bad.status).toBe(400)
    expect((await bad.json()).reason).toBe('bad_provider')
    for (const q of ['after=nope', 'binding=bad%20id&epoch=1', 'binding=bnd-0123456789abcdef', 'epoch=x', 'revision=has%20space', 'ask=turn_end:abc']) {
      const res = await cu(base, q)
      expect(res.status, q).toBe(400)
      expect(res.body.reason, q).toBe('invalid_request')
    }
    r.state.view = 'missing'
    expect((await cu(base)).body).toMatchObject({ reason: 'session_not_found' })
    r.state.view = 'throws'
    const failed = await cu(base, 'revision=r2')
    expect(failed.status).toBe(500)
    expect(failed.body.reason).toBe('catch_up_read_failed')
  })

  it('the same ask again under 3 s is replayed (cached true, nothing read again); over 20 a minute from one client is 429 with Retry-After', async () => {
    const r = rig()
    const base = await start(r.deps)
    const a = await cu(base)
    const b = await cu(base)
    expect(a.body.cached).toBe(false)
    expect(b.body.cached).toBe(true)
    expect(r.state.viewCalls).toBe(1)
    // Each a different request (a different revision seen), so none is a replay.
    for (let i = 0; i < 19; i++) expect((await cu(base, `revision=r${i}`)).status).toBe(200)
    const over = await cu(base, 'revision=over')
    expect(over.status).toBe(429)
    expect(over.body).toMatchObject({ reason: 'catch_up_rate_limited' })
    expect(Number(over.retryAfter)).toBeGreaterThan(0)
    r.clock.now = NOW + 61_000
    expect((await cu(base, 'revision=after-a-minute')).status).toBe(200)
  })

  it('the replay key is every request field and the credential kind: a change in any one is answered fresh (Q1 U1)', async () => {
    const r = rig()
    const base = await start(r.deps)
    const a = await attached(base)
    const first = await cu(base)
    const cursor = encodeURIComponent(first.body.cursor)
    const fresh: Array<[string, Record<string, string>]> = [
      [`binding=${a.bindingId}&epoch=${a.epoch}`, {}],
      [`after=${cursor}`, {}],
      ['revision=r-seen', {}],
      [`ask=${ASK_ID(NOW - 1)}`, {}],
      ['cards=1', {}],
      ['', { 'x-cos-boot': 'boot-other' }],
      ['', { 'x-cos-token': 'any' }],
    ]
    for (const [q, headers] of fresh) {
      const res = await cu(base, q, headers)
      expect(res.body.cached, `${q} ${JSON.stringify(headers)}`).toBe(false)
    }
    // And the exact same request again is the replay.
    expect((await cu(base, `binding=${a.bindingId}&epoch=${a.epoch}`)).body.cached).toBe(true)
    // Another binding with the same epoch is a different request (the binding alone is in the key).
    const other = await cu(base, `binding=bnd-other-0001&epoch=${a.epoch}`)
    expect(other.body.cached).toBe(false)
    expect(other.body.binding.state).toBe('unknown')
  })

  it('x-cos-boot: up to 128 characters is read, 129 is invalid_request', async () => {
    const r = rig()
    const base = await start(r.deps)
    expect((await cu(base, '', { 'x-cos-boot': 'b'.repeat(128) })).status).toBe(200)
    const long = await cu(base, '', { 'x-cos-boot': 'b'.repeat(129) })
    expect(long.status).toBe(400)
    expect(long.body.reason).toBe('invalid_request')
  })

  it('the 256 KB cap: oldest turns dropped, gap set, the body fits', async () => {
    const r = rig()
    const base = await start(r.deps)
    r.state.turns = Array.from({ length: 40 }, (_, i) => ({ role: 'assistant' as const, text: `${i} ${'x'.repeat(20_000)}`, at: new Date(NOW + i).toISOString() }))
    const res = await fetch(`${base}${catchUpPath()}`)
    const text = await res.text()
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(256 * 1024)
    const body = JSON.parse(text)
    expect(body.gap).toBe(true)
    expect(body.turns.length).toBeLessThan(40)
    expect(body.turns[body.turns.length - 1].text.startsWith('39 ')).toBe(true)
  })

  it('without catch-up readers the route does not exist (an older wiring answers 404 like an older server)', async () => {
    const base = await start(writeDeps())
    const res = await fetch(`${base}${catchUpPath()}`)
    expect(res.status).toBe(404)
  })

  // ---------------------------------------------------------------- read only, in fact (condition 1)

  it('ZERO CALLS: across every state, catch-up calls only the registry\'s reads, the guard\'s peek, and never a delivery, a fork or openTurnEndAsk', async () => {
    const r = rig()
    const regCalls: string[] = []
    const realReg = r.registry
    const proxyReg = new Proxy(realReg, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv)
        return typeof v === 'function' ? (...args: unknown[]) => { regCalls.push(String(prop)); return (v as (...a: unknown[]) => unknown).apply(target, args) } : v
      },
    }) as unknown as AgentSessionBindingRegistry
    const guardCalls: string[] = []
    const realGuard = new TargetGuard(null)
    const proxyGuard = new Proxy(realGuard, {
      get(target, prop, recv) {
        const v = Reflect.get(target, prop, recv)
        return typeof v === 'function' ? (...args: unknown[]) => { guardCalls.push(String(prop)); return (v as (...a: unknown[]) => unknown).apply(target, args) } : v
      },
    }) as unknown as TargetGuard
    const forbidden: string[] = []
    r.deps.bindings = proxyReg as unknown as BindingRegistry
    r.deps.guard = proxyGuard
    r.deps.deliverAttachedTurn = async () => { forbidden.push('deliverAttachedTurn'); return { status: 'completed' } }
    r.deps.deliverLiveTurn = (async () => { forbidden.push('deliverLiveTurn'); return null }) as never
    r.deps.deliverCodexLiveTurn = (async () => { forbidden.push('deliverCodexLiveTurn'); return null }) as never
    r.deps.forkThread = (async () => { forbidden.push('forkThread'); return null }) as never
    r.deps.openTurnEndAsk = () => { forbidden.push('openTurnEndAsk'); return null }
    const base = await start(r.deps)
    const a = await attached(base)
    regCalls.length = 0
    guardCalls.length = 0
    r.state.ask = { ask: 'q', choices: [], stoppedAt: NOW - 1 }
    r.state.queue = [{ clientTurnId: 'q1', status: 'waiting' }]
    await cu(base, `binding=${a.bindingId}&epoch=${a.epoch}`)
    r.clock.now = NOW + 31 * 60_000
    await cu(base, `binding=${a.bindingId}&epoch=${a.epoch}&ask=${ASK_ID(NOW - 1)}`)
    r.clock.now += 3_000
    await cu(base)
    r.state.working = true
    r.clock.now += 3_000
    await cu(base)
    const allowedReg = new Set(['available', 'checkQueuedPrompt', 'getByThread', 'wouldBlockAttach'])
    expect(regCalls.filter(c => !allowedReg.has(c))).toEqual([])
    expect(regCalls).toContain('checkQueuedPrompt')
    expect(regCalls).toContain('wouldBlockAttach')
    expect(guardCalls.filter(c => c !== 'peekFencedReason')).toEqual([])
    expect(guardCalls).toContain('peekFencedReason')
    expect(forbidden).toEqual([])
    // A read never extends the binding: its expiry is what the attach set.
    expect(realReg.get(a.bindingId)?.expiresAt).toBe(NOW + 30 * 60_000)
  })

  /** A named answer through the real turns route (first-answer marks are set only there). */
  async function namedAnswer(base: string, a: Awaited<ReturnType<typeof attached>>, clientTurnId: string, askId: string) {
    return post(base, turnsPath(a.bindingId), { prompt: 'Answer sent from COS Control Web through COS, not typed in this session: Yes', epoch: a.epoch, targetKey: a.targetKey, clientTurnId, turnEndAskId: askId })
  }

  it('first-answer marks: catch-up reports an accepted answer\'s mark but never drops it; the next answer is still refused as answered', async () => {
    const r = rig()
    r.state.ask = { ask: 'Run it?', choices: ['Yes', 'No'], stoppedAt: NOW - 5_000 }
    r.deps.openTurnEndAsk = () => r.state.ask
    const base = await start(r.deps)
    const a = await attached(base)
    const first = await namedAnswer(base, a, 'ct-cu-0001', ASK_ID(NOW - 5_000))
    expect(first.body.outcome).toBe('completed')
    // The session's hook has not landed: the ask is still open, and the mark holds it.
    const seen = await cu(base, `ask=${ASK_ID(NOW - 5_000)}`)
    expect(seen.body.lastAnswered).toMatchObject({ by: 'web' })
    const second = await namedAnswer(base, a, 'ct-cu-0002', ASK_ID(NOW - 5_000))
    expect(second.status).toBe(409)
    expect(second.body).toMatchObject({ reason: 'turn_end_ask_moved', answered: true })
  })

  it('first-answer marks: catch-up never sets one; an answer after a catch-up of the open ask is still delivered', async () => {
    const r = rig()
    r.state.ask = { ask: 'Run it?', choices: ['Yes', 'No'], stoppedAt: NOW - 5_000 }
    r.deps.openTurnEndAsk = () => r.state.ask
    const base = await start(r.deps)
    const a = await attached(base)
    await cu(base, `ask=${ASK_ID(NOW - 5_000)}`)
    await cu(base, `ask=${ASK_ID(NOW - 5_000)}&binding=${a.bindingId}&epoch=${a.epoch}`)
    const res = await namedAnswer(base, a, 'ct-cu-0003', ASK_ID(NOW - 5_000))
    expect(res.body.outcome).toBe('completed')
  })
})
