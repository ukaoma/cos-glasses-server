// GET  /api/agent-sessions/:provider/:threadId/attachability
// GET  /api/agent-sessions/bindings
// POST /api/agent-sessions/:provider/:threadId/attach
// POST /api/agent-sessions/bindings/:bindingId/turns
// POST /api/agent-sessions/:provider/:threadId/cancel   (6.53.0, see its handler)
//
// The client-facing half of Continue Original Agent Thread. Phase 0 resolved
// plan 4.3 to option B: COS attaches to a native desktop thread ONLY when no
// live process owns it. This router is where the lens and Control ask that
// question, and it is the ONLY thing standing between a "not sure" and a write
// into a conversation somebody else is holding.
//
// FAIL CLOSED, WITHOUT EXCEPTION. Every unknown, throw, missing dependency,
// unreadable row and unrecognised input resolves to not-attachable with a named
// reason. The sibling detector's header lists six inputs where the first version
// turned "I found no owner" into "there is no owner"; this file must not add a
// seventh at the edge. There is exactly one way to reach `attachable: true`:
// a supported provider, a valid id, a detector that demonstrably exists on this
// install, every candidate record parsed, and no owner that is not provably ours.
//
// WHAT THIS ROUTE MAY NOT SAY. Plan 3.3 requires the client-visible reference to
// be non-identifying, and lib/claude-session-registry.ts:117 goes to real trouble
// never to spread a raw registry record toward a lens. So the response body is
// four fields, listed by hand, and carries NO pid, NO native thread id, NO
// filesystem or socket path, NO cwd and NO target lock key. `ownerCount` is the
// entire owner projection. The test asserts the exact key set and that the whole
// serialized body contains no '/' at all, which is a cheap standing proof that
// nothing path-shaped ever leaks through a future edit.
//
// EVERYTHING IS INJECTED. Probes, directories, the clock and the binding registry
// all arrive as dependencies, following `createQueryJobsRouter` (routes/query-jobs.ts,
// registered at index.ts:269). That is what lets the whole verdict surface be
// tested without a real machine, a real Claude install, or a real wall clock.
//
// AUTH AND NETWORK POLICY ARE INHERITED, NOT INVENTED. index.ts applies the IP
// allowlist (:134), CORS (:144) and `requireApiToken` (:157) to everything under
// /api before any router is reached, exactly as `agentSessionsRouter` (:279) and
// `claudeSessionsRouter` (:282) rely on. This router adds no auth of its own and
// must be mounted the same way: `app.use('/api', createAgentSessionBindingsRouter(deps))`.
//
// NO FEATURE FLAG, deliberately. `claude-sessions` is dark by default because it
// projects another product's 0700 state directory onto the wire. This route
// projects a boolean, a reason enum and a count. There is nothing here to gate,
// and a flag would only add a state in which the lens cannot tell "unsafe to
// attach" from "switched off".
//
// ---------------------------------------------------------------- write side
//
// The two POST routes below take the same posture and add four rules of their
// own. They are the first code in this feature that can change a real desktop
// conversation, so read them as "what has to be TRUE before a prompt moves",
// never as "what has to be false before we refuse".
//
//  1. THE OCCUPANCY VERDICT IS A HARD PRECONDITION, TWICE. Plan 4.3 resolved to
//     option B: protocol 1 attaches only to a thread with no live owner. Attach
//     refuses on any doubt the detector can raise, and the turn route RE-RUNS the
//     same detector immediately before delivery (plan 4.3 step 6). A newly
//     appeared owner there is terminal, not a warning — there is no COS-side
//     cross-process lock that could fence a desktop writer, so the only safe
//     response to one appearing is to not deliver.
//
//  2. SELF-RECURSION ORDERING (plan 4.4). A `claude --resume <id>` child writes
//     ITSELF into ~/.claude/sessions/<pid>.json carrying the id we are targeting,
//     so from the next check's point of view our own child is a live foreign
//     owner. The spawn ledger is the only thing that tells them apart and it is
//     keyed pid -> process START, so the order is fixed:
//         re-check -> spawn -> record(pid, MEASURED start) -> prompt -> release
//     The start MUST come from `probes.processStartMs(pid)`. `Date.now()` drifts
//     by up to 992 ms against a 1500 ms tolerance and silently disables
//     self-identification under load, after which the second turn on a thread
//     refuses forever and reads as a detector bug. That is why `onSpawn` returns
//     a boolean: if COS cannot record the child it cannot recognise it, so the
//     adapter must abort BEFORE any prompt byte rather than deliver a turn COS
//     will mistake for someone else's next time.
//
//  3. UNKNOWN DELIVERY IS NOT FAILED DELIVERY. An adapter result this build does
//     not recognise, or a throw, means the prompt MAY have landed in the real
//     thread. It is reported as `deliveryState: 'unknown'` with `retryable:
//     false`, and it FENCES the target so no later turn or re-attach can deliver
//     a second copy (plan 4.6). Only an explicit `{ status: 'aborted' }` — which
//     plan 4.6 item 4 restricts to "the provider demonstrably never opened the
//     session" — is allowed to mean nothing happened.
//
//  4. THE TWO INJECTED MODULES ARE OPTIONAL AND THEIR ABSENCE IS A REFUSAL.
//     `native-head.ts` and `attached-provider-adapter.ts` are being written in
//     parallel, so this router declares the shape it needs and takes it through
//     `deps`. Every new dependency is OPTIONAL in the type — index.ts constructs
//     this router today and must keep compiling — and every route checks for it
//     at request time and answers 503 with a named reason when it is missing.
//     Optional in the type is not optional in behavior.
//
// BODY PARSING IS INHERITED, LIKE AUTH. index.ts installs
// `express.json({ limit: '10mb' })` at :262, before this router at :296, and no
// router in this repo mounts its own parser. So `req.body` arrives parsed. If it
// does not — a future remount above the parser — the POST routes see a non-object
// and answer 400. They never treat an unparsed body as an empty one.

import type { FenceRecord } from '../lib/thread-fence-store.js'
import { defaultPidStartProbe, fenceLiveness, type FenceLiveness, type FenceLivenessDeps } from '../lib/fence-liveness.js'
import { Router, type Request, type Response } from 'express'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import {
  threadOccupancy,
  type Occupancy,
  type OccupancyDirs,
  type OccupancyProbes,
  type OccupancyReason,
} from '../lib/thread-occupancy.js'
import {
  BINDING_ID_RE,
  assertUsable,
  boundToMarker,
  isBindableProvider,
  isForkableProvider,
  isExpired,
  isPinned,
  isTerminal,
  targetKey,
  type BindableProvider,
  type ForkableProvider,
  type BindingState,
  type NativeBinding,
} from '../lib/agent-session-binding-store.js'
import { boundedContinueNote, CONTINUE_NOTE_HEADER, continueNoteAcknowledged, fallbackContinueNote } from '../lib/continue-plan.js'
import type { PinExtras, RegistryCheck, RegistryRejection, RegistryResult, UnpinExtras } from '../lib/agent-session-binding-registry.js'
import { ORPHAN_CHILD_RUNNING_COPY } from '../lib/agent-session-binding-registry.js'
import { pinBootReapEnabled, queueableRefusal, queueReconcileEnabled, sessionSteerEnabled, type SessionSteerAvailability } from '../lib/thread-turn-queue.js'
import type { TurnReceipt } from '../lib/queue-turn-evidence.js'
import { recordCosSpawn, releaseCosSpawn } from '../lib/agent-session-ownership-store.js'
import { isValidNativeThreadId } from '../lib/native-thread-id.js'
import { FORK_PROVIDER_FAILURES, type ForkProviderFailure } from '../lib/fork-thread.js'
import { CLIENT_FORK_ID_RE, ForkJobLedger, type ForkJobRow } from '../lib/fork-job-ledger.js'
import { PEER_VERIFY_TIMEOUT_MS } from '../lib/session-peer-inbox.js'
import { attachmentsDigest, FOOTER_LINE_REFUSED_COPY, hasFooterShapedLine, isWebKeyVerdict, QUEUED_TURN_TAMPERED_COPY, sealMatches, TURN_CARRY_HEADER, TURN_ID_IN_USE_COPY, unvouched, type G2TurnProvenance, type OriginVerdict, type QueueSeal } from '../lib/g2-turn-provenance.js'
import { KEYED_SESSION_REFUSAL } from '../lib/keyed-sessions.js'
import { TURN_END_ASK_ID_RE, turnEndAskId } from '../lib/session-state-derive.js'
import { isTurnEndAnswerPrompt, turnAskAnswerSurface, type VisibleTurnAsk } from '../lib/turn-end-ask.js'
import { CATCH_UP_MAX_BYTES, CATCH_UP_TURNS, CATCH_UP_WAIT_REASONS, CatchUpLimiter, answeredSurface, bindingReason, bindingStateFor, catchUpSummary, isCursor, turnsSince } from '../lib/session-catch-up.js'
import { associateTurnAttachments, composeTurnPrompt, parseTurnAttachmentIds, TURN_ATTACHMENT_COPY, turnAttachmentManifest, type TurnAttachmentStore } from '../lib/session-turn-attachments.js'
import {
  CANCEL_QUEUE_HOLD_MS,
  CLIENT_CANCEL_ID_RE,
  DESK_RUN_EFFECT_COPY,
  cancelRefusalCopy,
  cancelTargetFor,
  type CancelFacts,
  type CancelRefusal,
  type CancelTarget,
  type SessionCancelLedgerRow,
} from '../lib/session-cancel.js'

/**
 * Read side of the binding lease store.
 *
 * `list` MUST THROW on a read failure. Returning `[]` would make "I could not
 * read the registry" byte-identical to "nothing is bound", which is the exact
 * absence-inference this feature keeps re-learning. The route turns a throw into
 * an explicit unavailable response so an empty list always means proved-empty.
 */
export interface BindingRegistry {
  /** Every binding the server knows, terminal ones included. Filtering is this route's job. */
  list: () => readonly NativeBinding[]
  /** X1 (session catch-up): the binding holding a thread now, or null. A read. */
  getByThread?: (provider: string, nativeThreadId: string, now: number) => NativeBinding | null
  /** X1 (session catch-up): `attachBlocked` with no side effect (no lazy pin release). A read. */
  wouldBlockAttach?: (provider: string, nativeThreadId: string, now: number) => boolean
  /**
   * Idempotency. Optional so a caller can wire a registry without them, but a
   * turns route built on such a registry cannot make a repeated POST safe - the
   * route requires a client key and simply records nothing if these are absent.
   */
  findTurn?: (bindingId: string, turnId: string) => { result: unknown } | null
  recordTurn?: (bindingId: string, turnId: string, result: unknown, now: number) => unknown
  /**
   * Is the durable store behind `list` usable at all?
   *
   * REQUIRED, not optional, and this is the reason: `AgentSessionBindingRegistry`
   * (lib/agent-session-binding-registry.ts:578) returns `[]` from `list()` when it
   * hydrated `degraded`. Forwarding that as a 200 with an empty array would tell an
   * operator "nothing is bound" when the truth is "the store could not be read" —
   * the same absence-inference this whole feature keeps re-learning, relocated to
   * the wiring seam where no amount of care inside the route can catch it. Making
   * it a required member means a router cannot be constructed without an answer.
   * Wire it as `() => registry.hydration.status !== 'degraded'`.
   */
  available: () => boolean

  // -------------------------------------------------------------- write side
  //
  // OPTIONAL IN THE TYPE, REQUIRED IN BEHAVIOR. `AgentSessionBindingRegistry`
  // implements every one of these, so the production wiring at index.ts:296
  // satisfies them by passing the registry itself and needs no edit. They are
  // optional so that a read-only registry — which is what the GET routes were
  // built against — still constructs, and so a build that forgets one gets a
  // named 503 from the write routes instead of a TypeError at request time.

  /**
   * Attach.
   *
   * `AgentSessionBindingRegistry.create` is the ONLY sanctioned way to mint a
   * binding, and the reason is the epoch. It reads `priorEpoch` from the durable
   * per-target high-water ledger itself and returns `caller_supplied_epoch` if a
   * caller tries to pass one. Reading the epoch from a CURRENT in-memory binding
   * — the obvious-looking alternative — reopens the replay window the epoch
   * exists to close: after detach and eviction the next attach would restart at
   * 1, and a prompt queued against the first attach would match it.
   */
  create?: (input: {
    bindingId: string
    cosSessionId: string
    provider: string
    nativeThreadId: string
    workspaceFingerprint: string
    sourceFingerprint: string
    nativeHeadAtAttach?: string | null
    ttlMs: number
    now: number
  }) => RegistryResult
  activate?: (bindingId: string, now: number) => RegistryResult
  /** Frees a target whose attach failed halfway. Never used on a live binding. */
  forceDetach?: (bindingId: string, now: number) => RegistryResult
  get?: (bindingId: string) => NativeBinding | null
  /** The durable epoch/state gate for a client-queued prompt. */
  checkQueuedPrompt?: (
    claim: { bindingId: string; epoch: number; targetKey: string },
    now: number,
  ) => RegistryCheck
  /**
   * A rejection here is FATAL to the turn, per the registry's own caller contract.
   * 6.78.0: `extras` carries the pin's client turn and opens its attempt in the same commit;
   * passed only while COS_PIN_BOOT_REAP or COS_QUEUE_RECONCILE is on.
   */
  pin?: (bindingId: string, jobId: string, now: number, extras?: PinExtras) => RegistryResult
  /** 6.78.0: `extras` records how the turn's delivery ended, in the same commit as the release. */
  unpin?: (bindingId: string, jobId: string, now: number, extras?: UnpinExtras) => RegistryResult
  /**
   * 6.78.0: is this target held only by pins a dead boot left, and until when? Optional; the
   * refusal copy says when the thread frees, or keeps its 6.77 words without it.
   */
  orphanPinHold?: (provider: string, nativeThreadId: string, now: number) => { releasesAt: number; childRunning?: true } | null
  /**
   * 6.78.0 (P7 S6): record the resume child a pinned turn spawned (pid and measured start),
   * so a crash's orphan pin waits for that process. Optional; a failure changes nothing.
   */
  notePinChild?: (bindingId: string, jobId: string, child: { pid: number; startMs: number }) => RegistryResult
}

/** What attach resolves server-side because plan 4.2 forbids the client sending it. */
export interface TargetResolution {
  workspaceFingerprint: string
  sourceFingerprint: string
}

/**
 * The request handed to the attached provider adapter.
 *
 * Declared here rather than imported because `server/lib/attached-provider-adapter.ts`
 * is being written in parallel. This is the contract the route requires; the
 * wiring may shim a differently-shaped adapter onto it.
 */
export interface AttachedTurnRequest {
  turnId: string
  bindingId: string
  epoch: number
  provider: BindableProvider
  /** Exact private native id. The adapter resumes THIS and nothing prefix-matched. */
  nativeThreadId: string
  workspaceFingerprint: string
  sourceFingerprint: string
  /**
   * The RAW provider revision token read immediately before this call, for an
   * adapter that can re-assert it at the provider. It never reaches the wire:
   * everything this router returns is a digest of it.
   */
  expectedNativeHead: string
  /** Never logged, never persisted by this router, never echoed in a response. */
  prompt: string
  /**
   * Called with the child pid the instant the process exists and BEFORE any
   * prompt byte is written or any `turn/start` is sent.
   *
   * Returns true when COS recorded the spawn and the adapter may proceed. Returns
   * FALSE when COS could not establish the child's process start and therefore
   * cannot recognise it as its own later; the adapter MUST then kill the child
   * and return `{ status: 'aborted' }` without delivering. Delivering anyway
   * produces a turn that COS will read as a live foreign owner on the next check.
   *
   * An adapter that does not spawn a process (a socket-based `thread/resume`)
   * simply never calls it.
   */
  onSpawn: (pid: number) => boolean
  /**
   * 6.62.0 /qa (Q3): the client sent `X-COS-Continue-Note: 1`, i.e. it shows `continue_note`.
   * Only then may a Cursor Continue run Run Everything; otherwise it keeps the 6.61 Ask posture.
   */
  continueNoteAck?: boolean
  /**
   * 6.53.0: aborted by POST .../cancel. The adapter checks it before the spawn and
   * before the prompt write, and stops the child's process group after. Optional so an
   * adapter that ignores it is byte-for-byte the 6.52 route.
   */
  abortSignal?: AbortSignal
}

/**
 * What the adapter may claim.
 *
 * `aborted` is the ONLY value that means "nothing was delivered", and plan 4.6
 * item 4 restricts it to the cases where the provider demonstrably never opened
 * the session: spawn ENOENT, a non-zero exit before any transport handshake, an
 * app-server rejecting `thread/resume`. Everything else — including a throw, a
 * missing status and a status this build does not know — is AMBIGUOUS, because
 * "I did not see the delivery" is not "the delivery did not happen".
 */
export type AttachedTurnResult =
  | { status: 'completed'; nativeRevisionAfter?: string | null }
  | { status: 'aborted'; reason?: string }
  /**
   * The shape `server/lib/attached-provider-adapter.ts` actually returns.
   *
   * Recognised STRUCTURALLY rather than by importing that module, so this router
   * stays standalone and a change over there cannot break this build — it can
   * only stop matching, which lands in the ambiguous default. The mapping mirrors
   * that module's own `attachedDeliveryAmbiguous`: only `not_attempted` and
   * `aborted` are proof that nothing was sent.
   */
  | { ok: boolean; delivery: 'not_attempted' | 'aborted' | 'ambiguous' | 'delivered' | 'cancelled' }

/** X1 (session catch-up): one session's turns and state, the detail route's BROWSER answer (readSessionCatchUpView). */
export interface CatchUpView {
  turns: Array<{ role: string; text: string; at?: string }>
  agentState: string | null
  ended: boolean
  working: boolean
}
export interface CatchUpReaders {
  /** Null: no such session. Throws only when the transcript cannot be read at all. */
  view: (provider: 'claude' | 'codex' | 'cursor', sessionId: string, opts: { cards: boolean; turns: number; checklists?: boolean }) => Promise<CatchUpView | null>
  /** The open turn-end ask, peeked (TurnEndAskTracker.peekAsk): never aged out or reported by this read. */
  peekAsk?: (sessionId: string) => VisibleTurnAsk | null
  /** Turn-end asks are tracked at all (COS_TURN_END_ASKS on). False: `questionKnown` is false. */
  asksTracked?: () => boolean
  /** The thread's queue rows (readQueue: a file read, pruned in memory, never written). */
  queued?: (provider: string, threadId: string, now: number) => ReadonlyArray<{ clientTurnId: string; status: string }>
  /** The broker's open prompts for this session (PermissionBroker.peekPendingFor: never settles one). */
  pendingPrompts?: (sessionId: string) => ReadonlyArray<{ id: string; kind: string }>
  /** This server's boot (serverMetrics.bootId). */
  bootId: string
}

export interface AgentSessionBindingsDeps {
  /**
   * G2 authority Tier 1, with web origin (6.99.29): where each turn came from. With it, every turn
   * and fork this router hands to a session is ledgered, and a VERIFIED glasses or phone turn
   * carries the one verify footer line (a Control Web turn is recorded, never vouched or footed).
   * Footer-shaped words and reused turn ids are refused. Absent: the 6.99.28 behaviour, byte for byte.
   */
  provenance?: G2TurnProvenance
  /** Shared fence state. Omit and the router owns a private one, which is correct
   *  for tests and wrong for the server -- see the wiring note at its use site. */
  guard?: TargetGuard
  /** Process-start probe behind the fence liveness aggregate. */
  liveness?: FenceLivenessDeps
  /**
   * Durable fence storage. OPTIONAL, and omitting it is what keeps the existing
   * suite in memory: a test that silently began writing the real data home would
   * leak fences between cases and into the running server. Production wires it.
   */
  fencePersistence?: FencePersistence
  probes: OccupancyProbes
  dirs: OccupancyDirs
  /** Epoch ms. Injected so lease expiry is decidable in a test without waiting. */
  now: () => number
  bindings: BindingRegistry
  /**
   * The occupancy detector. Defaults to the real one and should stay that way in
   * production: the seam exists so a test can hand back a SELF-CONTRADICTORY
   * verdict and prove this route still refuses it. Without the seam that guard
   * would be unreachable, and an unreachable guard is an untested guard.
   */
  occupancy?: (
    provider: string,
    threadId: string,
    probes: OccupancyProbes,
    dirs: OccupancyDirs,
  ) => Occupancy

  // -------------------------------------------------------------- write side

  /**
   * The execution fields plan 4.2 forbids the client from sending.
   *
   * Synchronous on purpose. Attach has no target claim held while it runs, so an
   * await here would widen the window between the occupancy verdict and
   * `create()` for nothing; the registry is the arbiter of a concurrent attach
   * either way. Null means "could not resolve", which is a refusal.
   */
  resolveTarget?: (provider: BindableProvider, nativeThreadId: string) => TargetResolution | null

  /**
   * Bounded opaque revision token for the native thread, from
   * `server/lib/native-head.ts`.
   *
   * Wire it as `(p, id) => nativeHead(p, id, realNativeHeadDeps())` so this
   * router never has to know that module's dependency shape. Null means "could
   * not determine", which is a refusal at BOTH attach and turn: with no baseline
   * there is no divergence check, and plan 4.3 is the only thing making a desktop
   * edit visible.
   *
   * The token never reaches the wire. Everything this router returns is
   * `opaqueRevision()` of it, so a token that turns out to be path-shaped or
   * content-bearing cannot leak through this surface.
   */
  nativeHead?: (provider: BindableProvider, threadId: string) => Promise<string | null> | string | null
  /**
   * X1 (7.0.36): the turn-end ask a session row shows now (`openTurnEndAsk` in session-hooks-runtime.ts). With it,
   * a turn-end answer that names its ask (`turnEndAskId`) is accepted while that ask is still the session's open one,
   * and refused `turn_end_ask_moved` when it is not. Absent: every turn reads as before, byte for byte.
   */
  openTurnEndAsk?: (sessionId: string) => VisibleTurnAsk | null
  /** X1 (7.0.36): who answered the session's ask that stopped at `stoppedAt` (a prompt cleared it), or null. */
  turnEndAskAnswered?: (sessionId: string, stoppedAt: number) => { by: string } | null
  /**
   * X1 (session catch-up, the build after 7.0.42): the readers GET .../catch-up uses. Every one is a READ with no side
   * effect (the contract in lanes/X1_session_refresh_scope.md; the zero-calls test pins it). Absent: the route is not
   * mounted, so an older wiring answers 404 exactly as an older server does.
   */
  catchUp?: CatchUpReaders

  /** `deliverAttachedTurn` from `server/lib/attached-provider-adapter.ts`. */
  deliverAttachedTurn?: (request: AttachedTurnRequest) => Promise<unknown> | unknown

  /**
   * 6.49.0: put the turn INTO the running session before spawning a child for it.
   *
   * `makeLiveTurnDeliverer` from `server/lib/session-peer-inbox-deps.ts`. Optional so
   * every existing test and every older wiring is byte-for-byte the 6.48.2 route; when
   * absent, or when it answers anything but `ok`, the spawn path below runs unchanged.
   * Only `reason` is read here; the vocabulary is the pure module's.
   */
  deliverLiveTurn?: (request: { provider: string; sessionId: string; prompt: string; verifyTimeoutMs?: number; clientTurnId?: string }) => Promise<{ ok: boolean; reason: string; verifiedBy?: string | null; pid?: number | null }>

  /**
   * 6.51.0: put a Codex turn into the Codex app's OWN queue when the app holds the thread.
   *
   * `makeCodexLiveDeliverer` from `server/lib/codex-live-queue-deps.ts`. Separate from
   * `deliverLiveTurn` on purpose, so the Claude branch is byte-for-byte 6.50. Asked only
   * when the gate's verdict carries a foreign writer on a Codex thread; absent, that turn
   * spawns exactly as before.
   */
  deliverCodexLiveTurn?: (request: { provider: string; sessionId: string; prompt: string; foreignHolder: boolean }) => Promise<{ ok: boolean; reason: string; verifiedBy?: string | null; queuedId?: string | null }>

  /**
   * 6.62.0 (plan 3.6, W8): may a BUSY Codex thread the Codex app holds take a turn through
   * that app's own queue right now? Production: `COS_CODEX_LIVE_QUEUE` is on AND the COS
   * queue for the thread is empty (so a new turn never jumps one already waiting). Absent
   * or anything but `true`: a busy holder refuses `native_thread_working`, as in 6.61.
   */
  busyCodexHop?: (threadId: string) => boolean

  /**
   * 6.62.0 (plan 3.12): what a Continue on this thread would run with, in 60 characters
   * or less (`session-continue-facts.ts`). Added to the attachability verdict as
   * `continue_note`. Optional; absent, null, slow (past `CONTINUE_NOTE_BUDGET_MS`) or a
   * throw omits the field, and the verdict is unchanged.
   */
  continueNote?: (provider: BindableProvider, threadId: string, options?: { noteAck: boolean }) => Promise<string | null> | string | null

  /**
   * 6.62.0 /qa (W9): the note when `continueNote` misses its budget, throws, or answers
   * nothing usable, so a Cursor Continue never runs Run Everything unannounced. Defaults to
   * `fallbackContinueNote` with this process's environment.
   */
  continueNoteFallback?: (provider: BindableProvider, options: { noteAck: boolean }) => string | null

  /**
   * The self-recursion ledger. Defaults to the real process-wide one.
   *
   * `record` takes a MEASURED process start, never a wall clock. See rule 2 in
   * the header.
   */
  /** Overrides the env gate. Tests only; production reads threadAttachEnabled(). */
  attachEnabled?: boolean

  /**
   * 6.78.0 (COS_QUEUE_RECONCILE): was this client turn already sent, or may it have been?
   * `makeTurnReceiptLookup`: the queue's SETTLED rows (never waiting or delivering), the
   * attempt journal, and the transcript for an unknown. Consulted after the ledger replay
   * and before the claim; a hit is replayed, never sent again. Absent: 6.77 behaviour.
   */
  turnReceipt?: (provider: string, nativeThreadId: string, clientTurnId: string, prompt: string) => TurnReceipt | null
  /**
   * 11/07 (Control Web attach): the media store a turn's `attachmentIds` resolve against. Absent: the real store
   * (lib/session-turn-attachments.ts). Tests pass a fake. Never read for a turn without files.
   */
  turnAttachmentStore?: TurnAttachmentStore

  /**
   * 6.78.0 (COS_SESSION_STEER): could a turn go INTO this thread's running turn? Added to an
   * attach refusal as `steer`. The router also checks the flag itself, so with it off the
   * field is absent whatever is wired.
   */
  sessionSteer?: (provider: string, nativeThreadId: string, gateReason: string) => SessionSteerAvailability | null

  /**
   * Steer mid-turn (COS_STEER_MIDTURN): would a message parked at this busy thread go into its
   * running turn at the next tool step? Added to a busy attachability answer as `midTurn`, so the
   * composer says which line is true. Null (field absent) with the switch off.
   */
  sessionMidTurn?: (provider: string, nativeThreadId: string, gateReason: string) => SessionSteerAvailability | null

  ownership?: {
    record: (pid: number, startMs: number) => string
    release: (pid: number) => boolean
  }

  // --------------------------------------------------------------- fork side

  /**
   * `forkThread` from `server/lib/fork-thread.ts`.
   *
   * Wire it as `req => forkThread({ ...req, deps: realForkDeps(watermark) })`.
   * Unwired means the fork route refuses; it never falls back to the attached
   * adapter, which would append to the very thread fork exists to leave alone.
   */
  forkThread?: (request: ForkRouteRequest) => Promise<unknown> | unknown

  /**
   * Absolute directory the forked provider run happens in, or null.
   *
   * SEPARATE from `resolveTarget` on purpose: that one deliberately returns only
   * fingerprints, because plan 3.3 keeps a filesystem path off anything
   * client-visible, and a fork needs a real path to spawn in. Wire it as
   * `(p, id) => resolveAttachedWorkspace(p, id, deps)?.path ?? null`. Null is a
   * refusal — `attached-workspace.ts` records that a wrong cwd makes the provider
   * write a NEW session rather than the one asked for, which for a fork means the
   * copy silently lands in the wrong project.
   */
  resolveForkWorkspace?: (provider: BindableProvider, nativeThreadId: string) => string | null | Promise<string | null>

  /**
   * Where an opaque fork reference is exchanged for the thread it names.
   *
   * Defaults to a per-router instance. Injectable so the follow-on work — teaching
   * attach to accept a `forkRef` instead of a native id in the path — can share
   * one store between the two routes rather than inventing a second.
   */
  forkRefs?: ForkRefStore

  /**
   * 6.63.0: where a background fork (`clientForkId` in the body) records its outcome for
   * `GET /agent-session-forks/:clientForkId`. Defaults to an in-memory ledger per router;
   * the server wires the durable one (`<data>/fork-jobs.json`).
   */
  forkJobs?: ForkJobLedger

  /** Lease TTL for a new binding. */
  attachTtlMs?: number
  /** Upper bound on one prompt. A prompt is not a payload. */
  maxPromptChars?: number
  /** Injected so a test can pin the minted ids. Must return an id matching BINDING_ID_RE. */
  newId?: () => string

  // ------------------------------------------------------------- cancel side

  /**
   * 6.53.0: what the cancel route and the attachability `cancel` field read about runs
   * OUTSIDE this router. Every member is optional and an absent one reads as the cautious
   * fact: no desk run seen, hooks off, not ready, nothing held. So an older wiring answers
   * `not_running` or `hooks_disabled`, never a cancel it cannot carry out. A COS turn in
   * flight is this router's own knowledge and needs none of it.
   */
  cancel?: CancelDeps
}

export interface CancelDeps {
  /** A Claude session is running at the desk: its hooks say the turn is open, or its registry record says busy. */
  deskRunning?: (sessionId: string) => boolean
  /** `sessionHooksEnabled()`. */
  hooksEnabled?: () => boolean
  /** The installed hooks carry the 6.53.0 script and PreToolUse subscription. */
  hooksReady?: () => boolean
  /** `writeHaltMarker`. False means the cancel could not be armed. */
  writeHalt?: (sessionId: string, marker: { at: number; clientCancelId: string }) => boolean
  /** Settle this session's held permission prompts as deny with interrupt; returns how many. */
  settlePermissions?: (sessionId: string) => number
  /** Waiting turns parked on the thread (they hold for CANCEL_QUEUE_HOLD_MS). */
  queuedWaiting?: (provider: string, threadId: string) => number
  /**
   * Record the cancel the turn queue reads (`noteThreadCancelled`). 6.53.3: with its TARGET,
   * because a killed COS child's silence ends its turn and a desk run's does not (review A1).
   */
  noteCancelled?: (provider: string, threadId: string, at: number, target: CancelTarget) => void
  /**
   * 6.53.3 (review A6): a cancel latched during a live hand-off whose turn reached (or may
   * have reached) the open session. Writes the halt marker, and re-arms it once when that
   * turn's own UserPromptSubmit deletes it (`haltHandedOffTurn`). False: not armed.
   */
  haltHandedOffTurn?: (sessionId: string, marker: { at: number; clientCancelId: string }, turn: { prompt: string; sentAt: number; unverified?: boolean; verbatim?: boolean; deferMarker?: boolean }) => boolean
  /** Append to `data/session-cancel.jsonl`. */
  ledger?: (row: SessionCancelLedgerRow) => void
}

/**
 * The attachability body plus what a cancel would do (6.53.0). A separate type so every
 * other caller of `projectAttachability` keeps its four fields.
 */
export interface AttachabilityWithCancel extends AttachabilityBody {
  cancel: CancelTarget | null
}

/**
 * Human-facing footer copy, one line per reason.
 *
 * `Record<OccupancyReason, string>` is the enforcement: adding a member to the
 * union without adding copy here is a compile error, so a new reason cannot ship
 * as a blank footer. The test then drives every one of these through the real
 * route, so a reason that exists in the map but is unreachable also fails.
 *
 * Plan 4.3 fixes the wording of the case that matters: a thread open on the
 * desktop must read as a deliberate safety behavior, not a malfunction, and must
 * offer Fork. No slashes in any string here, so the redaction assertion can be a
 * flat "the body contains no path separator".
 */
export const REASON_COPY: Record<OccupancyReason, string> = {
  // Not a fault and not a busy thread - the write feature is off. The copy says so
  // plainly rather than implying something is wrong, because Fork-only is a
  // supported permanent configuration, not a degraded one (plan 4.9).
  attach_disabled:
    'Continuing a thread on your Mac is turned off. COS is read-only here. Fork it instead.',
  // Held open by another app AND COS has no clock on the thread, so it cannot
  // tell working from idle. Since 6.32.0 an idle holder is continuable, which
  // makes this the "could not measure" case rather than the "someone else is
  // here" case, and the copy says which.
  live_desktop_process:
    'Open on your Mac, and COS cannot tell whether it is still working. It will not write into it. Fork it instead.',
  // Measured, and the answer was yes. Deliberately a different instruction from
  // the line above: this clears on its own within seconds, so the useful advice
  // is to wait, with fork as the fallback rather than the recommendation.
  native_thread_working:
    'Your Mac is writing to this thread right now. Wait a few seconds and try again, or fork it.',
  unsupported_provider:
    'This assistant cannot be continued from COS yet. Fork it instead.',
  invalid_thread_id:
    'That thread reference is not a valid id. Fork it instead.',
  detector_unavailable:
    'COS cannot check for a live owner on this Mac, so it will not continue this thread. Fork it instead.',
  registry_unreadable:
    'COS could not read the session records for this thread, so it will not continue it. Fork it instead.',
  unverifiable_process_start:
    'COS could not confirm which process holds this thread, so it will not continue it. Fork it instead.',
  unverifiable_liveness_socket:
    'COS could not confirm the owning app is still live, so it will not continue this thread. Fork it instead.',
  probe_failed:
    'The live owner check failed, so COS will not continue this thread. Fork it instead.',
}

export const ATTACHABLE_COPY = 'Ready to continue in the original thread.'

/**
 * Copy for a reason string this build does not recognise.
 *
 * Reachable only if the detector returns a value outside its own union, i.e. a
 * bug. The safe rendering of a bug is a refusal with words, never an empty
 * footer and never a silent attach.
 */
export const UNKNOWN_REASON_COPY = 'COS could not establish whether this thread is free. Fork it instead.'

export function reasonCopy(reason: OccupancyReason | null): string {
  if (reason === null) return ATTACHABLE_COPY
  const copy = Object.prototype.hasOwnProperty.call(REASON_COPY, reason) ? REASON_COPY[reason] : undefined
  return typeof copy === 'string' && copy.length > 0 ? copy : UNKNOWN_REASON_COPY
}

/**
 * Every way a write can be refused.
 *
 * Supersets `OccupancyReason` so the attach refusal for a live desktop owner is
 * literally the same value and the same footer line the attachability probe
 * already returns — a lens that renders one renders the other.
 */
export type WriteRefusal =
  | OccupancyReason
  | 'invalid_request'
  | 'binding_registry_unwired'
  | 'binding_registry_degraded'
  | 'binding_registry_unavailable'
  | 'target_unresolvable'
  | 'native_head_unavailable'
  | 'native_thread_changed'
  | 'turn_end_ask_moved'
  | 'native_target_busy'
  | 'native_turn_in_progress'
  | 'native_target_fenced'
  | 'attach_failed'
  | 'unknown_binding'
  | 'binding_not_active'
  | 'binding_detached'
  | 'binding_expired'
  | 'stale_epoch'
  | 'target_mismatch'
  | 'binding_unusable'
  | 'pin_failed'
  | 'adapter_unwired'
  | 'provider_never_opened'
  | 'delivery_ambiguous'
  | 'turn_failed'
  // 6.49.0: the live transport wrote a frame it could not see accepted. The turn is
  // held as retryable and the retry re-reads before doing anything (see
  // `session-peer-inbox.ts`); it is never a fence, because nothing here ran a child.
  | 'live_unverified'
  // 6.51.0: the Codex app holds this thread and `codex queue` did not take the turn.
  // Nothing was queued. Never answered by spawning: a resume child against a held
  // thread dies on "already has an active writer" after the prompt is written, which
  // is the ambiguous fence this whole branch exists to avoid.
  | 'codex_live_unavailable'
  // 6.53.0: the turn was stopped by POST .../cancel. Terminal and never retried: the
  // person said stop. Deliberately NOT a fence (plan validation B2): the next Continue
  // must work, and it re-reads the head.
  | 'turn_cancelled'
  // Key lanes (P3, wired by P11): the thread ran on a key profile. Refused before any spawn, with
  // the same 409 body every other keyed entry point answers (keyed-sessions.ts).
  | 'keyed_session'
  // ------------------------------------------------------------------- fork
  //
  // Fork gets its OWN members rather than reusing the ones above, and the reason
  // is entirely in the copy. Every continuation refusal ends with the words "Fork
  // it instead", because fork is the fallback. Reusing one of them on the fork
  // route tells a user whose fork just failed to go and fork it — which reads as
  // a bug, and leaves them with no next step at all. So `unsupported_provider`
  // and `fork_unsupported_provider` are the same condition with different
  // endings, deliberately, and neither route may borrow the other's.
  | 'fork_unwired'
  | 'fork_unsupported_provider'
  | 'fork_invalid_thread_id'
  | 'fork_workspace_unresolvable'
  | 'fork_in_progress'
  | 'fork_failed'
  | 'fork_source_mutated'
  | 'fork_orphan_possible'
  // 6.62.1 (2026-10-05): the copy exists and is named, but the provider refused its
  // first turn. Each says WHY, because the next step differs: a smaller source, a
  // reset, or a sign-in. None is retryable: a retry makes another full copy.
  | 'fork_turn_failed'
  | 'fork_context_too_long'
  | 'fork_provider_limit'
  | 'fork_provider_auth'

/**
 * Footer copy for the refusals that are not occupancy reasons.
 *
 * Same enforcement as `REASON_COPY`: `Record<…, string>` means a new member of
 * the union cannot ship without copy, and the suite drives every key through a
 * real route so a member that has copy but is unreachable fails too. No slashes
 * in any string, which keeps the "nothing this router returns is path-shaped"
 * assertion a flat substring check.
 */
export const WRITE_REASON_COPY: Record<Exclude<WriteRefusal, OccupancyReason>, string> = {
  invalid_request:
    'That request was not something COS could read. Nothing was sent.',
  binding_registry_unwired:
    'This build cannot record a continuation, so it will not start one. Fork it instead.',
  binding_registry_degraded:
    'COS could not read its own continuation records, so it will not continue this thread. Fork it instead.',
  binding_registry_unavailable:
    'COS could not read its own continuation records, so it will not continue this thread. Fork it instead.',
  target_unresolvable:
    'COS could not work out where this thread lives, so it will not continue it. Fork it instead.',
  native_head_unavailable:
    'COS could not read where this thread currently ends, so it will not write to it. Fork it instead.',
  native_thread_changed:
    'This thread changed on your Mac since you attached. Refresh, continue anyway, or fork.',
  turn_end_ask_moved:
    'The session moved past the question you answered. Your answer was not sent; you can still send it, with the question quoted.',
  native_target_busy:
    'This thread is already attached to another COS chat. Detach that one first.',
  native_turn_in_progress:
    'A COS turn is already running on this thread. Wait for it to finish.',
  native_target_fenced:
    'An earlier turn on this thread may or may not have been delivered. Open the thread on your Mac and check before sending again.',
  attach_failed:
    'COS could not record a continuation for this thread. Fork it instead.',
  unknown_binding:
    'That continuation is no longer on record. Attach again.',
  binding_not_active:
    'That continuation is not live yet. Attach again.',
  binding_detached:
    'That continuation was detached. Attach again.',
  binding_expired:
    'That continuation timed out. Attach again.',
  stale_epoch:
    'This prompt was written against an earlier attach of the same thread. It was not sent. Attach again.',
  target_mismatch:
    'This prompt names a different thread than the continuation it claims. It was not sent.',
  binding_unusable:
    'That continuation cannot run work. Attach again.',
  pin_failed:
    'COS could not hold the continuation open for this turn, so it did not send it.',
  adapter_unwired:
    'This build cannot drive the original thread yet. Fork it instead.',
  provider_never_opened:
    'The assistant never opened the thread, so nothing was sent. You can try again.',
  delivery_ambiguous:
    'COS lost track of this turn after sending it. Open the thread on your Mac and check before sending again.',
  live_unverified:
    'Sent, not yet confirmed. Send again: COS checks before sending twice.',
  codex_live_unavailable:
    'The Codex app has this thread open, and COS could not hand it the message. Nothing was sent. Send it from the Codex app, or fork it.',
  turn_failed:
    'COS could not run this turn. Nothing was sent. You can try again.',
  turn_cancelled:
    'Run cancelled.',
  keyed_session: KEYED_SESSION_REFUSAL.message,

  // Fork copy. No sentence here may end with "Fork it instead" — this IS the fork,
  // and pointing a failed fork back at itself is a dead end rather than an action.
  fork_unwired:
    'This build cannot copy a thread into a new one. Open it on your Mac instead.',
  fork_unsupported_provider:
    'This assistant cannot be copied into a new thread from COS yet.',
  fork_invalid_thread_id:
    'That thread reference is not a valid id, so there is nothing to copy.',
  fork_workspace_unresolvable:
    'COS could not work out where this thread lives, so it will not copy it. Open it on your Mac instead.',
  fork_in_progress:
    'A copy of this thread is already being made. Wait for it to finish.',
  fork_failed:
    'COS could not copy this thread. Your original is untouched. You can try again.',
  // The one outcome this whole feature exists to prevent, reported plainly. No
  // retry offered: the user needs to look at the original before anything else
  // touches it.
  fork_source_mutated:
    'The original thread changed while COS was copying it. Open the original on your Mac and check it before doing anything else.',
  // 6.62.1: no "untouched" here. This outcome is reached exactly when COS could not
  // read the copy's result, so it cannot vouch for anything after the spawn either.
  fork_orphan_possible:
    'COS did not get an answer from the copy it was making. A copy may exist on your Mac; check your sessions before forking again.',
  fork_turn_failed:
    'COS made the copy, but the assistant did not answer in it. Open the copy to see why before trying again.',
  fork_context_too_long:
    'This conversation is too long to continue in a copy: the assistant refused it as too long. Start a new session with the task instead.',
  fork_provider_limit:
    'The assistant hit its usage limit, so the copy got no answer. Try again after the limit resets, or start a new session with another assistant.',
  fork_provider_auth:
    'The assistant needs you to sign in again on this Mac before COS can copy this conversation.',
}

// X1 (7.0.36): the contract words' test lives with the tracker (lib/turn-end-ask.ts) since 7.0.38, so the queue
// route can refuse an answer without importing this route. Re-exported for the callers that read it from here.
export { isTurnEndAnswerPrompt }

export function writeReasonCopy(reason: WriteRefusal): string {
  if (Object.prototype.hasOwnProperty.call(REASON_COPY, reason)) {
    return REASON_COPY[reason as OccupancyReason]
  }
  const copy = Object.prototype.hasOwnProperty.call(WRITE_REASON_COPY, reason)
    ? WRITE_REASON_COPY[reason as Exclude<WriteRefusal, OccupancyReason>]
    : undefined
  return typeof copy === 'string' && copy.length > 0 ? copy : UNKNOWN_REASON_COPY
}

/**
 * Refusals that mean "this build or this machine cannot do it", answered 503.
 *
 * Everything else that is not a malformed request is 409: a conflict with the
 * state of the world, which the user can act on. The split lives in one table so
 * the two routes cannot drift, and so a new refusal defaults to 409 — the
 * conservative choice, since a client is far more likely to auto-retry a 503.
 */
const CAPABILITY_REFUSALS: ReadonlySet<WriteRefusal> = new Set<WriteRefusal>([
  'detector_unavailable',
  'binding_registry_unwired',
  'binding_registry_degraded',
  'binding_registry_unavailable',
  'adapter_unwired',
  'fork_unwired',
])

export function refusalStatus(reason: WriteRefusal): number {
  if (reason === 'invalid_request') return 400
  return CAPABILITY_REFUSALS.has(reason) ? 503 : 409
}

/**
 * Map anything the binding registry can say onto a refusal with copy.
 *
 * `Record<RegistryRejection, WriteRefusal>` is the point: the registry owns that
 * union and can grow it, and this must not compile if it does. Several members
 * are unreachable through these two routes (`invalid_ttl` needs a bad TTL, which
 * this router supplies itself) and collapse onto a generic refusal rather than
 * inventing copy nobody can ever see.
 */
export const REGISTRY_REJECTION_REFUSAL: Record<RegistryRejection, WriteRefusal> = {
  // Value-type rejections.
  invalid_thread_id: 'invalid_thread_id',
  invalid_provider: 'unsupported_provider',
  invalid_binding_id: 'unknown_binding',
  invalid_epoch: 'invalid_request',
  invalid_ttl: 'attach_failed',
  unknown_binding: 'unknown_binding',
  binding_not_active: 'binding_not_active',
  binding_detached: 'binding_detached',
  binding_expired: 'binding_expired',
  stale_epoch: 'stale_epoch',
  target_mismatch: 'target_mismatch',
  missing_target_key: 'invalid_request',
  binding_pinned: 'binding_unusable',
  terminal_state: 'binding_unusable',
  // Registry-level rejections.
  store_unavailable: 'binding_registry_degraded',
  persist_failed: 'attach_failed',
  reentrant_mutation: 'attach_failed',
  target_busy: 'native_target_busy',
  binding_id_in_use: 'attach_failed',
  invalid_job_id: 'pin_failed',
  too_many_pins: 'pin_failed',
  registry_full: 'attach_failed',
  epoch_ledger_full: 'attach_failed',
  caller_supplied_epoch: 'attach_failed',
}

export function registryRefusal(reason: RegistryRejection | null | undefined): WriteRefusal {
  if (typeof reason !== 'string') return 'attach_failed'
  return Object.prototype.hasOwnProperty.call(REGISTRY_REJECTION_REFUSAL, reason)
    ? REGISTRY_REJECTION_REFUSAL[reason]
    : 'attach_failed'
}

/**
 * Bounded, deterministic, non-identifying stand-in for a provider revision token
 * or a `boundTo` marker.
 *
 * WHY NOT THE RAW VALUES. `boundToMarker` is length-prefixed over
 * bindingId + epoch + targetKey, and targetKey embeds the exact private native
 * thread id — so returning the raw marker would put the native id on the wire
 * through the one route whose entire redaction contract says it never does. The
 * revision token comes from a module this one does not own, and plan 4.3 only
 * ASKS that it carry no content or path; asking is not enforcing. A digest makes
 * both true by construction, stays comparable across requests, and the client can
 * hand it back for the Continue Anyway acknowledgement.
 *
 * NOT A CAPABILITY TOKEN. It is a digest of values the attaching client already
 * holds, so it proves recognisability, not authority. Authorization is
 * `requireApiToken` at the app level, exactly as for every other route here.
 */
export function opaqueRevision(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex').slice(0, 32)
}

/** Shape of an opaque value coming back from a client. 128 bits of hex, nothing else. */
export const OPAQUE_RE = /^[0-9a-f]{32}$/

export interface AttachabilityBody {
  attachable: boolean
  reason: OccupancyReason | null
  reasonCopy: string
  ownerCount: number
}

/**
 * Project a verdict to the wire, re-checking its internal consistency.
 *
 * The detector is trusted to be correct; it is not trusted to STAY correct. Three
 * shapes are contradictions rather than verdicts, and each one resolves the
 * permissive way if simply forwarded: attachable with a reason, attachable with an
 * owner that is not provably ours, and a non-array owners field. Any of them is a
 * defect upstream, and a defect must not resolve to permissive.
 *
 * THE ONE EXEMPTION, added with the idle-holder relaxation in 6.32.0: a foreign
 * owner is allowed on an attachable verdict when the verdict itself carries
 * `idleHolder === true`. The check is not weakened by this, it is made explicit —
 * before, "attachable" and "no foreign owner" were the same claim, so a detector
 * that flipped `attachable` by mistake was caught here. It still is. What can no
 * longer be caught here is a detector that ALSO sets `idleHolder`, which takes a
 * deliberate edit in `thread-occupancy.ts` rather than an accident, and which the
 * mutation tests over that file cover.
 */
export function projectAttachability(verdict: Occupancy): AttachabilityBody {
  const owners = Array.isArray(verdict?.owners) ? verdict.owners : null
  // Strictly `=== true`. An idleHolder of 1, 'yes', or {} is a malformed verdict,
  // and a malformed verdict must not buy an exemption.
  const foreignOwnerDeclared = verdict?.idleHolder === true || verdict?.busyHolder === true
  const sound =
    verdict?.attachable === true &&
    verdict.reason === null &&
    owners !== null &&
    owners.every(owner => owner?.selfOwned === true || foreignOwnerDeclared)
  const reason: OccupancyReason | null = sound ? null : ((verdict?.reason ?? 'probe_failed') as OccupancyReason)
  return {
    attachable: sound,
    reason,
    reasonCopy: reasonCopy(sound ? null : reason),
    // Total owners, self-owned included. Reporting only foreign owners would make
    // the count read lower than reality, and this number exists so a client can
    // never be MORE confident than the server. Attachability is `attachable`,
    // never an inference from this field being zero.
    ownerCount: owners === null ? 0 : owners.length,
  }
}

/** Compile-time exhaustive membership test for a binding state. */
const BINDING_STATES: Record<BindingState, true> = {
  staging: true,
  active: true,
  detaching: true,
  detached: true,
}

function isBindingState(value: unknown): value is BindingState {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(BINDING_STATES, value)
}

/**
 * Is this registry row trustworthy enough to describe on the wire?
 *
 * Validated with the SHARED id validator, never a local copy: native-thread-id.ts
 * exists because two modules written in the same session disagreed about what an
 * id is, and a truncated id then sailed through occupancy as attachable.
 */
export function isUsableBindingRow(value: unknown): value is NativeBinding {
  if (!value || typeof value !== 'object') return false
  const row = value as Partial<NativeBinding>
  if (typeof row.bindingId !== 'string' || !BINDING_ID_RE.test(row.bindingId)) return false
  if (!isBindableProvider(row.provider)) return false
  if (!isValidNativeThreadId(row.nativeThreadId)) return false
  if (!isBindingState(row.state)) return false
  if (!Number.isInteger(row.epoch) || (row.epoch as number) < 1) return false
  if (typeof row.expiresAt !== 'number' || !Number.isFinite(row.expiresAt)) return false
  if (!Array.isArray(row.pinnedJobs)) return false
  return true
}

export interface BindingSummary {
  bindingId: string
  provider: string
  state: BindingState
  epoch: number
  expiresAt: number
  pinned: boolean
  expired: boolean
}

/**
 * Redacted binding row.
 *
 * Dropped on purpose, each because it is either identifying or forgeable:
 * `nativeThreadId` (the private native id), `targetKey` (the mutex key plan 3.3
 * names explicitly), `cosSessionId` (client-supplied, and SAFE_ID_RE permits '/'
 * inside it), both fingerprints (nothing constrains them to be hashes rather than
 * raw paths), `nativeHeadAtAttach` (an opaque revision nobody needs in a list) and
 * `pinnedJobs` (ids, where a boolean answers the only question a list view asks).
 */
export function projectBinding(binding: NativeBinding, now: number): BindingSummary {
  return {
    bindingId: binding.bindingId,
    provider: binding.provider,
    state: binding.state,
    epoch: binding.epoch,
    expiresAt: binding.expiresAt,
    pinned: isPinned(binding),
    expired: isExpired(binding, now),
  }
}

function occupancyDepsUsable(deps: AgentSessionBindingsDeps): boolean {
  const probes = deps?.probes
  const dirs = deps?.dirs
  return (
    !!probes &&
    typeof probes.dirExists === 'function' &&
    typeof probes.readDir === 'function' &&
    typeof probes.readFile === 'function' &&
    typeof probes.isAlive === 'function' &&
    typeof probes.processStartMs === 'function' &&
    typeof probes.fileExists === 'function' &&
    typeof probes.lockHolders === 'function' &&
    typeof probes.cosSpawnedPids === 'function' &&
    typeof probes.cursorAgentSession === 'function' &&
    !!dirs &&
    typeof dirs.claudeSessionsDir === 'string' &&
    typeof dirs.codexLocksDir === 'string' &&
    typeof dirs.cursorChatsDir === 'string'
  )
}

function bindingDepsUsable(deps: AgentSessionBindingsDeps): boolean {
  return (
    !!deps?.bindings &&
    typeof deps.bindings.list === 'function' &&
    typeof deps.bindings.available === 'function' &&
    typeof deps?.now === 'function'
  )
}

/** Can this build mint and drive a binding at all, or only describe one? */
function bindingWriteDepsUsable(deps: AgentSessionBindingsDeps): boolean {
  const b = deps?.bindings
  return (
    bindingDepsUsable(deps) &&
    typeof b?.create === 'function' &&
    typeof b?.activate === 'function' &&
    typeof b?.forceDetach === 'function' &&
    typeof b?.get === 'function' &&
    typeof b?.checkQueuedPrompt === 'function' &&
    typeof b?.pin === 'function' &&
    typeof b?.unpin === 'function'
  )
}

export const DEFAULT_ATTACH_TTL_MS = 30 * 60_000
export const DEFAULT_MAX_PROMPT_CHARS = 32_000
/** Bindings whose advanced head is remembered. See `acknowledgeHead`. */
export const MAX_TRACKED_HEADS = 512

/** A COS session id may contain ':' and '/', which is exactly why it is never projected. */
export const COS_SESSION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/

/** What a fence records about the turn that set it. */
export interface FenceEvidence {
  provider: string
  /** The adapter's verdict, or 'route_error' at the catch site. DISK-ONLY. */
  adapterReason?: string
  /** WHICH site fenced. `adapterReason` cannot substitute: the catch site inherits
   *  whatever the adapter reported, so a fence can read 'ok' there. DISK-ONLY. */
  fenceSite?: 'ambiguous' | 'route_error'
  adapterDetail?: string | null
  exitCode?: number | null
  childReaped?: boolean
  stderrClass?: string
  durationMs?: number
  spawns?: Array<{ pid: number; startMs: number }>
  /** The head BEFORE the ambiguous turn. Null ONLY when the failure happened
   *  before the head was read. */
  headBefore: string | null
  turnId: string
  bindingId: string | null
  now: number
}

export type ReleaseOutcome =
  | { ok: true; row: FenceRecord }
  | { ok: false; reason: 'unknown_fence' | 'persist_failed' }

/** Injected so TargetGuard stays testable in memory; production wires the store. */
export interface FencePersistence {
  load: () => FenceRecord[]
  save: (rows: FenceRecord[]) => void
}

/**
 * One COS turn per native target, and a target that may already hold an
 * undelivered turn stays shut.
 *
 * CLAIMS ARE PROCESS-LOCAL; FENCES ARE DURABLE (6.36.10). The two states fail in
 * opposite directions, which is why only one of them is persisted. Losing a claim
 * on restart is safe — no turn is running after a restart anyway. Losing a FENCE
 * reopens a thread that may already hold an undelivered turn, and the binding
 * registry records what that cost: "the process-local fence re-opened on restart
 * and delivered a second copy." So fences are written through to disk and
 * rehydrated in the constructor, and the ONLY way one leaves the map is an
 * explicit operator release (`releaseFence`).
 *
 * Persistence is INJECTED rather than imported. A test that silently began writing
 * the real data home would leak fences between cases and into the running server,
 * so the suite runs with `null` and stays in memory.
 */
/** The fence question, narrowed for callers that must not touch anything else.
 *  `occupancy` in index.ts reads this so a fenced target holds instead of burning
 *  a delivery attempt; the ATTACH route remains the authority that refuses. */
export interface TargetFenceView {
  fencedReason(targetKey: string): WriteRefusal | null
}

/** 6.53.3: how often a read may re-probe a settled-cancel fence's children (`ps` per child). */
export const CANCEL_FENCE_RECHECK_MS = 30_000

/** A fence a cancel left at the delivery-ambiguous site: the only kind `releaseSettledCancelFences` may touch. */
function isSettledCancelCandidate(row: FenceRecord): boolean {
  return row.adapterReason === 'cancelled' && row.fenceSite === 'ambiguous'
}

export class TargetGuard {
  /** targetKey -> turnId of the single COS turn allowed to be in flight. */
  private readonly claims = new Map<string, string>()
  /** targetKey -> the fence record. DURABLE as of 6.36.10: persistence is injected
   *  so tests stay in memory and only production touches the data home. */
  private readonly fences = new Map<string, FenceRecord>()
  private readonly persistence: FencePersistence | null
  private persistDegraded = false
  /** 6.53.3: set by the router; null keeps `fencedReason` a pure read (tests, older wiring). */
  private cancelLiveness: FenceLivenessDeps | null = null
  private cancelSweepAt = Number.NEGATIVE_INFINITY

  constructor(persistence: FencePersistence | null = null) {
    this.persistence = persistence
    if (persistence === null) return
    // Rehydrate BEFORE the router serves. A fence that died on restart is exactly
    // how a second copy of a turn reached a real transcript.
    try {
      for (const row of persistence.load()) this.fences.set(row.targetKey, row)
    } catch (error) {
      console.error(`[agent-session-bindings] fence rehydrate failed: ${error instanceof Error ? error.message : error}`)
    }
  }

  /** True when the durable write succeeded (or there is nothing to persist to). */
  private persistFences(rows: FenceRecord[]): boolean {
    if (this.persistence === null) return true
    try {
      this.persistence.save(rows)
      this.persistDegraded = false
      return true
    } catch (error) {
      // The in-memory fence still holds for this process, so the thread stays shut
      // NOW; what is lost is survival across a restart. Loud, and surfaced on
      // GET /fences — a silent fallback is indistinguishable from working.
      this.persistDegraded = true
      console.error(`[agent-session-bindings] fence persist FAILED (fences hold in memory only): ${error instanceof Error ? error.message : error}`)
      return false
    }
  }

  /** Whether the last durable write failed. Reported, never inferred. */
  degraded(): boolean {
    return this.persistDegraded
  }
  /** bindingId -> the head digest this binding is currently reconciled to. */
  private readonly heads = new Map<string, string>()

  /**
   * Check and set in ONE synchronous step.
   *
   * Plan 4.5 requirement 1 is a "synchronous, non-blocking target reservation
   * check" that returns immediately, and the atomicity is load-bearing: with an
   * await between the read and the write, two turns admitted in the same tick
   * both see a free target. Every caller must reach this before its first await.
   */
  tryClaim(targetKey: string, turnId: string): boolean {
    if (this.claims.has(targetKey)) return false
    this.claims.set(targetKey, turnId)
    return true
  }

  /** Only the holder may release, so a late unwind cannot free someone else's claim. */
  release(targetKey: string, turnId: string): void {
    if (this.claims.get(targetKey) === turnId) this.claims.delete(targetKey)
  }

  /**
   * Write-once: the FIRST reason wins, so a later ambiguity cannot overwrite the
   * evidence chain of an unresolved one.
   *
   * DEFENSIVE, AND UNVERIFIED BY EXECUTION. Both fence sites sit inside the
   * `tryClaim` section, which serialises them per target, and a fenced target is
   * refused at the check before it can reach either site again — so no route can
   * currently fence the same key twice, and a mutation removing this guard passes
   * the whole suite. It is kept because the one path that could reach it (the
   * ambiguous site fences, then the response throws into the catch, which fences
   * `claimedKey` again) would otherwise replace a record carrying `bindingId` with
   * one carrying null. Do not read the passing suite as coverage of this line.
   */
  fence(targetKey: string, reason: WriteRefusal, evidence: FenceEvidence): void {
    if (this.fences.has(targetKey)) return
    this.fences.set(targetKey, {
      targetKey,
      provider: evidence.provider,
      reason,
      headBefore: evidence.headBefore,
      turnId: evidence.turnId,
      bindingId: evidence.bindingId,
      fencedAt: evidence.now,
      adapterReason: evidence.adapterReason,
      fenceSite: evidence.fenceSite,
      adapterDetail: evidence.adapterDetail,
      exitCode: evidence.exitCode,
      childReaped: evidence.childReaped,
      stderrClass: evidence.stderrClass,
      durationMs: evidence.durationMs,
      spawns: evidence.spawns,
    })
    this.persistFences([...this.fences.values()])
  }

  /**
   * X1 (session catch-up): the fence on a target, read with NO side effect. Unlike fencedReason, a settled-cancel fence
   * is not re-checked or released here, so it may still read as fenced (the cautious answer: catch-up says `no`).
   */
  peekFencedReason(targetKey: string): WriteRefusal | null {
    const row = this.fences.get(targetKey)
    return row === undefined ? null : row.reason as WriteRefusal
  }

  fencedReason(targetKey: string): WriteRefusal | null {
    const row = this.fences.get(targetKey)
    if (row === undefined) return null
    // 6.53.3: a settled-cancel fence is re-checked here too, throttled, so a thread whose
    // cancelled child has since exited opens on its next use, not only on a restart or when
    // someone opens the Fences card.
    if (this.cancelLiveness !== null && isSettledCancelCandidate(row)) {
      const now = Date.now()
      if (now - this.cancelSweepAt >= CANCEL_FENCE_RECHECK_MS) {
        this.cancelSweepAt = now
        this.releaseSettledCancelFences(this.cancelLiveness)
        if (!this.fences.has(targetKey)) return null
      }
    }
    return row.reason as WriteRefusal
  }

  /**
   * 6.53.3 (review A4): release every fence a CANCEL left behind whose recorded children
   * are all provably gone (`fenceLiveness` says `none_running`), and log each one with its
   * whole evidence record, as the operator release does.
   *
   * WHY THIS ONE CLASS, AND ONLY IT. A fence exists because a turn's delivery is unknowable
   * and a second copy could reach a real conversation. For a cancel that question is moot:
   * the person asked for the turn to stop, and the route settles it cancelled, never
   * retried. What remains is a second WRITER, and only the recorded child (the CLI, the one
   * process that writes the transcript) can be one. 6.53.1 fenced every Claude, Codex and
   * Cursor cancel whose tool was churning subprocesses (review A4: 10/10 false fences per
   * variant), and those fences are durable across restarts and upgrades.
   *
   * NEVER: a fence whose adapter reason is not `cancelled` (a timeout had 21 minutes of
   * tool calls; that is still a person's call), one set at the route-error site (a route
   * bug around a delivery), one whose children were never recorded or could not be probed
   * (`unknown`), or one with a child still alive (`running`). Returns what was released.
   */
  releaseSettledCancelFences(deps: FenceLivenessDeps, log: (line: string) => void = line => console.warn(line)): FenceRecord[] {
    const released: FenceRecord[] = []
    for (const row of [...this.fences.values()]) {
      if (!isSettledCancelCandidate(row)) continue
      let state: string
      try {
        state = fenceLiveness(row.spawns, deps).state
      } catch {
        continue
      }
      if (state !== 'none_running') continue
      const target = opaqueRevision(row.targetKey)
      const outcome = this.releaseFence(target)
      if (!outcome.ok) continue
      const ev = outcome.row
      released.push(ev)
      log(`[agent-session-bindings] fence RELEASED automatically (cancelled turn, every recorded child gone) target=${target} provider=${ev.provider} fencedAt=${ev.fencedAt} fenceSite=${ev.fenceSite ?? 'unknown'} adapterReason=${ev.adapterReason ?? 'unknown'} detail=${ev.adapterDetail ?? 'none'} exitCode=${ev.exitCode ?? 'null'} childReaped=${ev.childReaped ?? 'unknown'} stderrClass=${ev.stderrClass ?? 'none'} durationMs=${ev.durationMs ?? 'unknown'} spawnCount=${ev.spawns?.length ?? 0}`)
    }
    return released
  }

  /** 6.53.3: the probe the lazy re-check in `fencedReason` uses; the router adopts its own. */
  adoptCancelLiveness(deps: FenceLivenessDeps): void {
    this.cancelLiveness = deps
  }

  /** Every fence, REDACTED for the wire: the raw targetKey embeds the private
   *  native thread id, so callers address a fence by its deterministic digest.
   *
   *  `liveness` is the ONLY evidence field that crosses, and it crosses as an
   *  aggregate: a state plus counts, never a pid. It answers "is a child from this
   *  turn still writing", which is the one thing about a fence a machine can
   *  actually establish. It is NOT a safety verdict and the UI must not render it
   *  as one -- whether the ambiguous turn landed stays unknowable, which is why two
   *  automatic resolvers were rejected (thread-fence-store.ts:40).
   *
   *  The rest of the evidence block stays disk-only. Widening that is a deliberate
   *  contract change, not a side effect of adding this. */
  listFences(deps: FenceLivenessDeps): Array<{ target: string; provider: string; reason: string; headBefore: string | null; turnId: string; fencedAt: number; liveness: FenceLiveness }> {
    return [...this.fences.values()].map(row => ({
      target: opaqueRevision(row.targetKey),
      provider: row.provider,
      reason: row.reason,
      headBefore: row.headBefore,
      turnId: row.turnId,
      fencedAt: row.fencedAt,
      // REQUIRED, not optional. An optional probe meant a `deps === undefined`
      // branch that the route could never take -- a mutation flipping it to
      // `none_running` left the whole 262-test suite green, which is the
      // definition of an unreached line. A caller with no probe must construct a
      // deliberate one rather than fall into a default answer.
      liveness: fenceLiveness(row.spawns, deps),
    }))
  }

  /**
   * The operator release. THE ONLY WAY A FENCE LEAVES THIS MAP.
   *
   * Addressed by digest, never by raw target key. Returns false when no fence
   * matches, so a stale handle reports honestly instead of silently succeeding.
   */
  releaseFence(targetDigest: string): ReleaseOutcome {
    for (const [key, row] of this.fences) {
      // THE authority on which fence a handle names. The route also looks the row
      // up for its preview, but the release decision is made here — a duplicate
      // lookup upstream would leave this comparison enforced by nothing.
      if (opaqueRevision(row.targetKey) !== targetDigest) continue
      // PERSIST FIRST. Reporting a release that was not durably recorded is how an
      // operator is told a thread is open, writes to it, and finds it fenced again
      // after the next restart with no record of why.
      const remaining = [...this.fences.values()].filter(r => r.targetKey !== key)
      if (!this.persistFences(remaining)) return { ok: false, reason: 'persist_failed' }
      this.fences.delete(key)
      return { ok: true, row }
    }
    return { ok: false, reason: 'unknown_fence' }
  }

  /**
   * The head this binding is reconciled to: the attach baseline, then whatever
   * the user acknowledged or a completed turn produced.
   *
   * Without this the SECOND turn on a binding always fails the divergence check,
   * because the first turn moved the head itself.
   */
  acknowledgedHead(bindingId: string): string | null {
    return this.heads.get(bindingId) ?? null
  }

  acknowledgeHead(bindingId: string, digest: string): void {
    // Re-insert so the eviction order is by last use.
    this.heads.delete(bindingId)
    this.heads.set(bindingId, digest)
    while (this.heads.size > MAX_TRACKED_HEADS) {
      const oldest = this.heads.keys().next()
      if (oldest.done) break
      this.heads.delete(oldest.value)
    }
    // Eviction here is safe in a way eviction almost never is in this feature:
    // losing an advance makes the next turn fall back to the ATTACH baseline, so
    // it sees a changed head and asks the user to acknowledge. Strictly more
    // conservative, never less.
  }
}

/** A COS turn this router is running (6.53.0). */
interface InFlightTurn {
  turnId: string
  bindingId: string
  clientTurnId: string | null
  controller: AbortController
  startedAt: number
  /** False while a live hand-off is crossing its irreversible write boundary. */
  cancellable: boolean
  /**
   * 6.53.3 (review A6): a cancel that arrived while `cancellable` was false. It is LATCHED
   * (answered 202 `stopping`) and settled by the turn route once the hop says where the
   * turn went: nothing reached, `turn_cancelled` and no spawn; reached, the desk halt
   * marker. Until 6.53.2 it was refused 409 `cancel_failed`, that refusal was cached for the
   * tap, and a hop that reached nothing went on to spawn the turn the person had stopped.
   */
  latched: LatchedCancel | null
}

interface LatchedCancel {
  at: number
  clientCancelId: string
  /** Every tap latched onto this turn: each one's cached answer is rewritten to the outcome. */
  replayKeys: string[]
}

type Delivery =
  | { kind: 'completed'; after: string | null }
  | { kind: 'aborted' }
  | { kind: 'ambiguous' }
  /** Stopped by a cancel this route requested and positively reaped. */
  | { kind: 'cancelled' }

/**
 * Read an adapter result without believing anything it did not say.
 *
 * The default is ambiguous, and every unrecognised shape lands there: null, an
 * array, a missing status, a status from a newer adapter. Only the two literals
 * this build understands are allowed to mean anything.
 *
 * `cancelRequested` (6.53.0) is THIS ROUTE's own knowledge that it aborted the turn. The
 * adapter's `cancelled` is believed only then: a result claiming a cancel nobody asked for
 * is a contradiction, and a contradiction is ambiguous, which fences. The other way round
 * holds too: a cancel we asked for that the adapter reports as delivered was delivered.
 */
export function classifyDelivery(result: unknown, cancelRequested = false): Delivery {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return { kind: 'ambiguous' }
  if (cancelRequested === true) {
    const { ok, reason, delivery, reaped } = result as { ok?: unknown; reason?: unknown; delivery?: unknown; reaped?: unknown }
    if (ok === false && reason === 'cancelled'
      && ((delivery === 'cancelled' && reaped === true)
        || delivery === 'not_attempted'
        || (delivery === 'aborted' && reaped === true))) {
      return { kind: 'cancelled' }
    }
    // A cancel result that names a spawned-but-unreaped child must not fall
    // through to the generic `aborted` classifier below. The route requested
    // the stop, but it cannot claim the process tree is gone, so fence it.
    if (ok === false && reason === 'cancelled') return { kind: 'ambiguous' }
  }
  const status = (result as { status?: unknown }).status
  if (status === 'completed') {
    const after = (result as { nativeRevisionAfter?: unknown }).nativeRevisionAfter
    return { kind: 'completed', after: typeof after === 'string' && after.length > 0 ? after : null }
  }
  if (status === 'aborted') return { kind: 'aborted' }

  // The adapter module's shape. Read only when `status` said nothing, so a result
  // carrying both is decided by exactly one rule.
  const { ok, delivery } = result as { ok?: unknown; delivery?: unknown }
  if (typeof ok === 'boolean') {
    // Success is not inferred from `ok` alone: a truthy result whose delivery
    // state is anything but `delivered` is a contradiction, and a contradiction
    // is ambiguous rather than done.
    if (ok === true && delivery === 'delivered') {
      const after = (result as { nativeRevisionAfter?: unknown }).nativeRevisionAfter
      return { kind: 'completed', after: typeof after === 'string' && after.length > 0 ? after : null }
    }
    if (ok === false && (delivery === 'not_attempted' || delivery === 'aborted')) return { kind: 'aborted' }
  }
  return { kind: 'ambiguous' }
}

export function isOpaque(value: unknown): value is string {
  return typeof value === 'string' && OPAQUE_RE.test(value)
}

// ------------------------------------------------------------------------ fork

/** What the route hands `forkThread`. The client supplies none of these but the prompt. */
export interface ForkRouteRequest {
  provider: ForkableProvider
  nativeThreadId: string
  prompt: string
  /** Resolved server-side. Plan 4.2: the client never sends a path. */
  cwd: string
  policy: 'read_only'
}

export const FORK_REF_TTL_MS = 30 * 60_000
export const MAX_TRACKED_FORK_REFS = 256

/**
 * Opaque handles for freshly forked threads.
 *
 * The fork route must tell the client WHICH thread it created, and it may not put
 * a native thread id on the wire — the redaction contract at the top of this file
 * is absolute about that, and a fork id is exactly as identifying as any other.
 * So the client gets a digest and the server keeps the mapping.
 *
 * NOT A CAPABILITY TOKEN, for the same reason `opaqueRevision` is not: the digest
 * is derived from values, not from a secret, so holding one proves recognisability
 * and nothing else. Authorization remains `requireApiToken` at the app level.
 *
 * Bounded and TTL'd because it is unbounded client-triggered state otherwise.
 * Eviction is safe in the direction that matters: a lost handle means the client
 * must find the thread on the desktop, never that something binds to the wrong one.
 */
export class ForkRefStore {
  private readonly refs = new Map<string, { provider: BindableProvider; nativeThreadId: string; at: number }>()

  remember(provider: BindableProvider, nativeThreadId: string, now: number): string {
    const ref = opaqueRevision(targetKey(provider, nativeThreadId))
    this.refs.delete(ref)
    this.refs.set(ref, { provider, nativeThreadId, at: now })
    while (this.refs.size > MAX_TRACKED_FORK_REFS) {
      const oldest = this.refs.keys().next()
      if (oldest.done) break
      this.refs.delete(oldest.value)
    }
    return ref
  }

  lookup(ref: unknown, now: number): { provider: BindableProvider; nativeThreadId: string } | null {
    if (!isOpaque(ref)) return null
    const row = this.refs.get(ref)
    if (!row) return null
    if (!Number.isFinite(now) || now - row.at > FORK_REF_TTL_MS) {
      this.refs.delete(ref)
      return null
    }
    return { provider: row.provider, nativeThreadId: row.nativeThreadId }
  }
}

/**
 * What a fork attempt actually achieved.
 *
 *   created         a new thread exists and is named
 *   mutated         the ORIGINAL changed — terminal, and the loudest outcome here
 *   orphan_possible something may have been created that nobody can name
 *   failed          provably nothing was created
 */
export type ForkOutcome =
  | { kind: 'created'; newNativeThreadId: string; integrity: 'verified_unchanged' | 'unverified' }
  | { kind: 'mutated' }
  // 6.62.1: the copy is named but its first turn failed; `cause` is the provider's own
  // reason when its error event said one.
  | { kind: 'turn_failed'; newNativeThreadId: string; cause: ForkProviderFailure | null }
  | { kind: 'orphan_possible'; cause?: ForkProviderFailure | null }
  | { kind: 'failed' }

const forkProviderFailure = (detail: unknown): ForkProviderFailure | null =>
  typeof detail === 'string' && (FORK_PROVIDER_FAILURES as readonly string[]).includes(detail) ? detail as ForkProviderFailure : null

/** The refusal reason for a provider-stated cause, or the generic one. */
export function forkFailureReason(cause: ForkProviderFailure | null | undefined, generic: WriteRefusal): WriteRefusal {
  if (cause === 'context_too_long') return 'fork_context_too_long'
  if (cause === 'provider_limit') return 'fork_provider_limit'
  if (cause === 'provider_auth') return 'fork_provider_auth'
  return generic
}

/**
 * Read a fork result without believing anything it did not say.
 *
 * Recognised STRUCTURALLY rather than by importing `fork-thread.ts`, matching how
 * this router already reads the attached adapter: a change over there cannot break
 * this build, it can only stop matching — and the default for "stopped matching"
 * is `orphan_possible`, the cautious side. `failed` is claimed ONLY for a result
 * that positively says no child was ever created, because "I do not recognise this"
 * is not "nothing happened".
 */
export function classifyFork(result: unknown, sourceNativeThreadId: string): ForkOutcome {
  if (!result || typeof result !== 'object' || Array.isArray(result)) return { kind: 'orphan_possible' }
  const { ok, newNativeThreadId, sourceIntegrity, forkState, reason, detail } = result as Record<string, unknown>

  if (ok === true) {
    // The single invariant this route re-checks itself rather than inheriting.
    // `fork-thread.ts` guarantees the returned id differs from the source, but
    // this router does not import it, so a structurally-matching object from
    // anywhere would otherwise be taken at its word — and the value at stake is
    // whether COS is about to hand the user's LIVE thread back to them labelled
    // as a fresh copy.
    if (!isValidNativeThreadId(newNativeThreadId)) return { kind: 'orphan_possible' }
    if (newNativeThreadId === sourceNativeThreadId) return { kind: 'mutated' }
    if (sourceIntegrity === 'mutated') return { kind: 'mutated' }
    if (sourceIntegrity !== 'verified_unchanged' && sourceIntegrity !== 'unverified') {
      return { kind: 'orphan_possible' }
    }
    return { kind: 'created', newNativeThreadId, integrity: sourceIntegrity }
  }

  if (ok === false) {
    if (reason === 'source_thread_mutated' || sourceIntegrity === 'mutated') return { kind: 'mutated' }
    // Only an explicit "no child was created" earns the clean failure.
    if (forkState === 'none') return { kind: 'failed' }
    // 6.62.1: a named copy is not an orphan. Same id rules as success: valid, and
    // never the source (that would be an append reported as a copy).
    if (isValidNativeThreadId(newNativeThreadId) && newNativeThreadId !== sourceNativeThreadId) {
      return { kind: 'turn_failed', newNativeThreadId, cause: forkProviderFailure(detail) }
    }
    return { kind: 'orphan_possible', cause: forkProviderFailure(detail) }
  }
  return { kind: 'orphan_possible' }
}

export const FORKED_COPY = 'Copied into a new thread. Your original is untouched.'
/** 6.63.0: the 202 for a background fork. The outcome is read from the status route. */
export const FORK_RUNNING_COPY = 'COS is making the copy and sending your instruction. This can take several minutes.'
export const FORK_JOB_UNKNOWN_COPY = 'This server has no record of that fork. Look for the copy in Sessions before forking again.'

/** What a background fork's id answers right now: running, or the recorded outcome. */
export function projectForkJob(row: ForkJobRow): { status: number; body: Record<string, unknown> } {
  if (row.state === 'running') {
    return { status: 200, body: { state: 'running', clientForkId: row.clientForkId, acceptedAt: row.acceptedAt, reasonCopy: FORK_RUNNING_COPY } }
  }
  // `status` is the ORIGINAL answer's code, surfaced under its own name: a refused fork
  // read back correctly is a successful read.
  return {
    status: 200,
    body: { ...(row.result ?? {}), state: 'done', clientForkId: row.clientForkId, recordedStatus: row.status ?? null, polled: true },
  }
}
/** 6.62.1: `unverified` must never be rendered as confirmed untouched (see the success body). */
export const FORKED_COPY_UNVERIFIED = 'Copied into a new thread. COS could not re-read your original afterwards to confirm it is unchanged.'

/**
 * Both fingerprints present, bounded, and strings.
 *
 * They are persisted into the binding and handed to the adapter, and nothing in
 * the type says they are hashes rather than raw paths — the store's own header
 * says so. Bounded because they become JSON in a durable file; never projected,
 * which is why the shape check is all that is needed here.
 */
export function isUsableResolution(value: unknown): value is TargetResolution {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const { workspaceFingerprint: w, sourceFingerprint: s } = value as Partial<TargetResolution>
  return (
    typeof w === 'string' && w.length > 0 && w.length <= 1024 &&
    typeof s === 'string' && s.length > 0 && s.length <= 1024
  )
}

/** Parsed body, or null for anything that is not a JSON object — including an unparsed body. */
function plainBody(req: Request): Record<string, unknown> | null {
  const body: unknown = (req as { body?: unknown }).body
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  return body as Record<string, unknown>
}

export const ATTACHED_COPY = 'Attached. COS is driving the original thread.'
export const TURN_SENT_COPY = 'Sent to the original thread.'
/** 6.49.0: the turn went into the running session, where the desk will see it. */
export const TURN_SENT_LIVE_COPY = 'Sent to the open session. It will show where you left it.'
/** 6.51.0: a Codex turn handed to the Codex app's own queue for the thread it has open. */
export const TURN_SENT_CODEX_QUEUE_COPY = 'Queued in the Codex app. It runs when the current turn ends, or right away if the thread is idle.'
/**
 * How long the route waits for the session's transcript to show acceptance.
 *
 * FOUR SECONDS, INSIDE THE CLIENT'S BUDGET. The lens's turn POST allows 25 s since app
 * 6.9.487 (every other call keeps `fetchJSON`'s 10 s); the gate ahead of this point
 * costs about a second, the connect up to 1.5 s, so four leaves margin even for the
 * older ten. Measured acceptance on an idle session was under one second, so the
 * budget only bites when the receiver is holding or dying, and those end as
 * `live_unverified`, which the client may retry.
 *
 * THE SAME CONSTANT the transport defaults to (6.49.1): two numbers for one window
 * meant a mutation deleting the route's field silently changed the budget.
 */
export const LIVE_VERIFY_BUDGET_MS = PEER_VERIFY_TIMEOUT_MS

/**
 * 6.62.0: how long the attachability verdict waits for its `continue_note`. The verdict is
 * a menu-open read; a cold Codex posture scan or a busy Cursor database must not hold it.
 */
export const CONTINUE_NOTE_BUDGET_MS = 1_500

/**
 * The 202 copy. Says QUEUED and not sent, because at this instant the provider has
 * not been spawned — claiming otherwise would be the same silent-success lie the
 * ambiguous path exists to avoid.
 */
export const TURN_QUEUED_COPY = 'Queued to the original thread. It keeps running if you put your phone away.'

/**
 * 6.78.0: the refusal copy while a pin a dead boot left holds the thread. The time is the
 * Mac's local clock, rounded UP to the minute, so the thread is never shown free early.
 * 62 columns or fewer, no em dash, no arrow.
 */
export function orphanPinWaitCopy(releasesAt: number): string {
  const at = new Date(Math.ceil(releasesAt / 60_000) * 60_000)
  const hour = at.getHours() % 12 || 12
  return `An earlier run may still be running · frees ${hour}:${String(at.getMinutes()).padStart(2, '0')}`
}

/** Status of a turn that is admitted and still running. */
export const TURN_PENDING_COPY = 'Still working on your Mac.'

/**
 * Status of a turn this binding has never heard of.
 *
 * Deliberately NOT phrased as "it failed": an unknown key is far more likely to be
 * a client asking about a turn that never got admitted than a lost one, and
 * telling the user a turn failed is how a retry puts a second copy into a real
 * conversation.
 */
export const TURN_UNKNOWN_COPY = 'COS has no record of that turn. Nothing was sent.'

/**
 * Is writing into a native desktop thread turned on?
 *
 * OFF BY DEFAULT, permanently and by design (plan 4.9). A user who never sets this
 * gets exactly the behavior that existed before this feature: read-only browsing
 * and Fork-only everywhere. That is a supported end state, not a migration step.
 *
 * Same shape as `claudeSessionsEnabled()` in routes/claude-sessions.ts rather than
 * a second flag pattern. Strict `=== '1'`, so any other value including 'true'
 * reads as OFF - a feature that writes into a human's conversation should be hard
 * to turn on by accident.
 */
/** Client-supplied idempotency key. Long enough that a collision is deliberate. */
export const CLIENT_TURN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/

export function threadAttachEnabled(): boolean {
  // Default ON since 6.37.0 (the user 2026-08-25): ship the capability active and
  // let users opt out. Absent key = on; only a literal '0' disables.
  return process.env.COS_THREAD_ATTACH_ENABLED !== '0'
}

export function createAgentSessionBindingsRouter(deps: AgentSessionBindingsDeps): Router {
  const router = Router()
  // Evaluated once at wiring time. Incomplete dependencies are a wiring bug, and
  // the safe response to a wiring bug is a route that refuses with a reason, not
  // a server that will not boot and not a route that guesses.
  // Resolved once at wiring time, like canDetect/canListBindings. Injectable so a
  // test can drive both states without mutating process.env.
  const attachEnabled = deps?.attachEnabled ?? threadAttachEnabled()
  const canDetect = occupancyDepsUsable(deps)
  const canListBindings = bindingDepsUsable(deps)
  const canWriteBindings = bindingWriteDepsUsable(deps)
  const detect = deps?.occupancy ?? threadOccupancy
  // INJECTABLE. index.ts owns the instance because the thread-turn queue is wired
  // BEFORE this router and must be able to see a fence; a second guard created here
  // would be a disconnected copy, and the queue would go on reading an empty one.
  const guard = deps.guard ?? new TargetGuard(deps.fencePersistence ?? null)
  // `ps -o lstart=` is the only start-time keyword macOS ps offers. Injectable so a
  // test drives recycled and unreadable pids without spawning real processes.
  const livenessDeps: FenceLivenessDeps = deps.liveness ?? { pidStartMs: defaultPidStartProbe() }
  // 6.53.3 (review A4): at boot, release the fences a cancel left whose children are all
  // gone (6.53.1's false "unreaped" among them), then keep re-checking on every fence read.
  guard.adoptCancelLiveness(livenessDeps)
  try {
    guard.releaseSettledCancelFences(livenessDeps)
  } catch (error) {
    console.error(`[agent-session-bindings] settled-cancel fence sweep failed: ${error instanceof Error ? error.message : error}`)
  }
  const ownership = deps?.ownership ?? { record: recordCosSpawn, release: releaseCosSpawn }
  // One per router. Injectable so the follow-on (attach accepting a `forkRef`)
  // shares this instance rather than standing up a second, disconnected one.
  const forkRefs = deps?.forkRefs instanceof ForkRefStore ? deps.forkRefs : new ForkRefStore()
  const forkJobs = deps?.forkJobs instanceof ForkJobLedger ? deps.forkJobs : new ForkJobLedger(randomUUID())
  const attachTtlMs =
    Number.isFinite(deps?.attachTtlMs) && (deps.attachTtlMs as number) > 0
      ? (deps.attachTtlMs as number)
      : DEFAULT_ATTACH_TTL_MS
  const maxPromptChars =
    Number.isInteger(deps?.maxPromptChars) && (deps.maxPromptChars as number) > 0
      ? (deps.maxPromptChars as number)
      : DEFAULT_MAX_PROMPT_CHARS
  const mintId = typeof deps?.newId === 'function' ? deps.newId : () => randomUUID()

  // ------------------------------------------------------------ in flight (6.53.0)
  //
  // Every COS turn this router is running, by target, from the moment its claim is taken
  // until the `finally` that releases the claim. It sits next to `TargetGuard.claims` and
  // has the same lifetime, so "a COS turn is in flight" here and "the target is claimed"
  // there cannot disagree. The controller is the ONLY way a cancel reaches the child:
  // never a stored pid, which could have been recycled by the time anyone signals it.
  // Entries are deleted by turnId, so a late unwind cannot delete its successor's entry.
  const inFlight = new Map<string, InFlightTurn>()
  // X1 (7.0.36, lead 23:42 "first answer counts"): the turn-end asks an answer has been accepted for, by provider,
  // thread and ask id. The tracker clears an ask only when the session's UserPromptSubmit hook lands, a moment after
  // delivery, so without this a second surface answering in that moment would reach the session too. Forgotten if
  // that turn is refused after all (the answer did not go), kept once it may have landed. Bounded, oldest first.
  // `state`: the accepted turn's outcome as far as this server knows it. `delivered` is a proven delivery; `unconfirmed`
  // is an outcome that may or may not have landed (lead 00:58), or one not settled yet.
  const answeredAsks = new Map<string, { at: number; by: string; state: 'delivered' | 'unconfirmed' }>()
  const ANSWERED_ASKS_MAX = 512
  /**
   * X1 (7.0.36; 7.0.38 lead 07:20): what a turn-end answer naming `namedAsk` meets on this thread, read from the tracker
   * and this router's first-answer marks. Called twice per named turn: before the busy gates, so a closed ask is told
   * apart from a busy session, and again after them, where an open ask is marked. Reads only, except that a mark whose
   * ask is no longer open is dropped (the mark never outlives its ask).
   */
  type NamedAskVerdict = { open: true; askKey: string } | { open: false; refusal: Record<string, unknown> }
  const judgeNamedAsk = (threadId: string, namedAsk: string): NamedAskVerdict => {
    let open: VisibleTurnAsk | null = null
    try { open = deps.openTurnEndAsk ? deps.openTurnEndAsk(threadId) : null } catch { open = null }
    const askKey = `claude:${threadId.toLowerCase()}:${namedAsk}`
    const mark = answeredAsks.get(askKey)
    if (open && turnEndAskId(open.stoppedAt) === namedAsk && mark) {
      // Another surface's answer to this same ask was accepted first. The first answer counts. If that turn's
      // delivery was not proven, say so: "unconfirmed", never "already answered" (lead 00:58).
      return { open: false, refusal: { answered: mark.state === 'delivered' ? true : 'unconfirmed', answeredBy: mark.by, askNow: null } }
    }
    // The mark never outlives its ask: once the ask is no longer open (the session's hook cleared it, or a newer ask
    // opened), any mark for it is gone, whatever its state.
    if (mark && !(open && turnEndAskId(open.stoppedAt) === namedAsk)) answeredAsks.delete(askKey)
    if (open && turnEndAskId(open.stoppedAt) === namedAsk) {
      return { open: true, askKey }
    }
    // Answered already (a prompt cleared this very ask: typed at the Mac, or another surface's answer)? The first
    // answer counts, so this one comes back as answered, never delivered as a second answer.
    let answeredBy: string | null = null
    try { answeredBy = deps.turnEndAskAnswered?.(threadId, Number(namedAsk.slice('turn_end:'.length)))?.by ?? null } catch { answeredBy = null }
    return {
      open: false,
      refusal: {
            askNow: open ? { id: turnEndAskId(open.stoppedAt), ask: open.ask, choices: [...open.choices] } : null,
            ...(answeredBy !== null ? { answered: true, answeredBy } : {}),
      },
    }
  }
  const cancelDeps: CancelDeps = deps?.cancel ?? {}
  /** A throwing or absent probe reads as the cautious answer, never as a thrown route. */
  const cancelProbe = <T>(read: (() => T) | undefined, fallback: T): T => {
    if (typeof read !== 'function') return fallback
    try {
      return read()
    } catch (error) {
      console.error(`[agent-session-bindings] cancel probe threw: ${error instanceof Error ? error.message : error}`)
      return fallback
    }
  }
  /**
   * The facts `cancelTargetFor` decides on, for one thread. `verdictReason` is the
   * occupancy reason when the caller already holds a verdict (attachability) or null.
   * For Claude, a wired `deskRunning` is the authority (the hooks and the registry know a
   * desk turn precisely; a transcript written 20 s ago does not); without it, and for
   * Codex and Cursor, "a foreign writer is working" is the occupancy verdict's own
   * `native_thread_working`.
   */
  const cancelFactsFor = (provider: string, threadId: string, verdictReason: string | null): CancelFacts => {
    const entry = inFlight.get(targetKey(provider, threadId))
    // 6.53.3: a live hand-off in flight is still OUR turn, and a cancel on it is latched
    // (review A6), so it reads cos_turn too, never as a desk run while it commits.
    const cosTurnInFlight = entry !== undefined
    let runningOutsideCos = false
    if (!entry) {
      runningOutsideCos = provider === 'claude' && typeof cancelDeps.deskRunning === 'function'
        ? cancelProbe(() => cancelDeps.deskRunning!(threadId) === true, false)
        : verdictReason === 'native_thread_working'
    }
    return {
      provider,
      threadId,
      cosTurnInFlight,
      runningOutsideCos,
      hooksEnabled: cancelProbe(() => cancelDeps.hooksEnabled?.() === true, false),
      hooksReady: cancelProbe(() => cancelDeps.hooksReady?.() === true, false),
    }
  }
  /** The attachability body's `cancel`, for a thread id the caller has NOT validated. */
  const cancelFieldFor = (provider: string, threadId: string, verdictReason: string | null): CancelTarget | null => {
    if (!isBindableProvider(provider) || !isValidNativeThreadId(threadId)) return null
    return cancelTargetFor(cancelFactsFor(provider, threadId, verdictReason))
  }
  /** Idempotency for POST .../cancel: the answer each (thread, clientCancelId) got. */
  const cancelReplies = new Map<string, { status: number; body: Record<string, unknown>; at: number }>()
  const queuedHeldFor = (provider: string, threadId: string): number => {
    const n = cancelProbe(() => cancelDeps.queuedWaiting?.(provider, threadId) ?? 0, 0)
    return Number.isInteger(n) && n > 0 ? n : 0
  }

  /**
   * 6.53.3 (review A6): settle a cancel LATCHED during a live hand-off, once the hop has said
   * where the turn went, and rewrite the answer every latched tap replays to that outcome
   * (never the transient 202 alone, never a refusal from before the latch).
   *
   *   none    nothing reached a session: the turn route answers `turn_cancelled` and never
   *           spawns. The cached 202 `stopping` already says so.
   *   reached the turn is in the open session (or MAY be: an unverified write). What stops it
   *   / maybe there is what stops any desk run: the halt marker, re-armed once through the
   *           turn's own UserPromptSubmit. Codex and Cursor have no marker, so the answer is
   *           the ordinary `cancel_unsupported` ("Stop it there"); hooks that cannot stop a
   *           desk run answer their own reason; a marker that could not be written is
   *           `cancel_failed` 500, exactly as on the desk path.
   */
  const settleLatchedCancel = (
    entry: InFlightTurn,
    provider: string,
    threadId: string,
    reached: 'none' | 'reached' | 'maybe',
    turn: { prompt: string; sentAt: number; busy?: boolean },
  ): void => {
    const latch = entry.latched
    if (latch === null) return
    const now = readNow() ?? Date.now()
    const common = { turnId: entry.turnId, queuedHeld: queuedHeldFor(provider, threadId), queuedHoldMs: CANCEL_QUEUE_HOLD_MS }
    let status = 202
    let target: CancelTarget = 'cos_turn'
    let outcome: 'accepted' | CancelRefusal = 'accepted'
    let body: Record<string, unknown> = { cancelled: true, target, state: 'stopping', ...common }
    if (reached !== 'none') {
      target = cancelTargetFor({
        provider,
        threadId,
        cosTurnInFlight: false,
        runningOutsideCos: true,
        hooksEnabled: cancelProbe(() => cancelDeps.hooksEnabled?.() === true, false),
        hooksReady: cancelProbe(() => cancelDeps.hooksReady?.() === true, false),
      }) ?? 'unsupported'
      if (target === 'desk_run') {
        const armed = cancelProbe(() => cancelDeps.haltHandedOffTurn?.(threadId, { at: latch.at, clientCancelId: latch.clientCancelId }, {
          // 6.53.3 /qa: the WHOLE delivered prompt (the re-arm matches it exactly), and whether
          // the hand-off was only possibly delivered (`maybe`: a two-minute re-arm, not an hour).
          prompt: turn.prompt,
          sentAt: turn.sentAt,
          unverified: reached === 'maybe',
          // 6.62.0 (plan 3.6): a Codex turn went into the app's own queue, which hands its
          // text to the session's UserPromptSubmit as is: matched verbatim, no peer unwrap.
          ...(provider === 'codex' ? { verbatim: true } : {}),
          // 6.62.0 /qa (W3): on a BUSY hop the session is still running Miles's OWN desk turn.
          // A marker written now would stop that turn at its next tool, so only the re-arm is
          // registered: the marker lands on the delivered turn's own UserPromptSubmit.
          ...(turn.busy === true ? { deferMarker: true } : {}),
        }) === true, false)
        if (armed) {
          const settledPermissions = cancelProbe(() => cancelDeps.settlePermissions?.(threadId) ?? 0, 0)
          body = {
            cancelled: true,
            target,
            effective: 'next_tool_call',
            effectCopy: DESK_RUN_EFFECT_COPY,
            ...common,
            settledPermissions: Number.isInteger(settledPermissions) && settledPermissions > 0 ? settledPermissions : 0,
          }
        } else {
          status = 500
          outcome = 'cancel_failed'
        }
      } else {
        status = 409
        outcome = target === 'hooks_outdated' || target === 'hooks_disabled' ? target : 'cancel_unsupported'
      }
      if (outcome !== 'accepted') {
        body = {
          cancelled: false,
          reason: outcome,
          ...(outcome === 'cancel_unsupported' ? { provider } : {}),
          reasonCopy: cancelRefusalCopy(outcome, provider),
        }
      }
    }
    for (const replayKey of latch.replayKeys) {
      const previous = cancelReplies.get(replayKey)
      cancelReplies.set(replayKey, { status, body, at: previous?.at ?? now })
    }
    // The first answer was ledgered `accepted`; a cancel that then could not be carried out
    // gets a line of its own, so the ledger never records a stop that did not happen.
    if (outcome !== 'accepted') {
      cancelProbe(() => cancelDeps.ledger?.({ at: new Date(now).toISOString(), provider, threadId, target, outcome, clientCancelId: latch.clientCancelId }), undefined)
    }
    console.log(`[agent-session-bindings] latched cancel settled provider=${provider} turnId=${entry.turnId} hop=${reached} target=${target} outcome=${outcome} status=${status} taps=${latch.replayKeys.length}`)
  }

  /**
   * One owner for "is this thread free right now", shared by the probe and both
   * writes, including its own try/catch and the self-contradiction re-check.
   *
   * Sharing it is the point. Provider and id validation, the reason precedence
   * between them, and the refusal to trust an unsound verdict all live in exactly
   * one place, so the write routes cannot come to a different conclusion than the
   * probe the user was shown a second earlier.
   */
  const detectOccupancy = (provider: string, threadId: string): Occupancy => {
    try {
      return detect(provider, threadId, deps.probes, deps.dirs)
    } catch (error) {
      // `threadOccupancy` already contains its own probe try/catch, so reaching
      // here means the detector itself threw. Logged without the thread id.
      console.error(`[agent-session-bindings] occupancy threw: ${error instanceof Error ? error.message : error}`)
      return { attachable: false, owners: [], reason: 'probe_failed' }
    }
  }
  /**
   * 6.62.0 (plan 3.6, W8): a WORKING Codex holder that is not ours, on a thread the hop may
   * take, reads attachable through a declared `busyHolder`. Shared by the probe, attach and
   * turns, so all three agree. Anything less than every condition keeps the verdict as is.
   */
  const withBusyCodexHop = (provider: string, threadId: string, detected: Occupancy): Occupancy => {
    if (provider !== 'codex' || detected.attachable || detected.reason !== 'native_thread_working') return detected
    if (typeof deps.deliverCodexLiveTurn !== 'function' || typeof deps.busyCodexHop !== 'function') return detected
    const owners = Array.isArray(detected.owners) ? detected.owners : []
    if (!owners.some(owner => owner?.selfOwned !== true && owner?.source === 'codex-writer-lock')) return detected
    let allowed = false
    try {
      allowed = deps.busyCodexHop(threadId) === true
    } catch (error) {
      console.error(`[agent-session-bindings] busy codex hop check threw: ${error instanceof Error ? error.message : error}`)
      allowed = false
    }
    return allowed ? { attachable: true, owners, reason: null, busyHolder: true } : detected
  }
  const routeOccupancy = (provider: string, threadId: string): Occupancy =>
    withBusyCodexHop(provider, threadId, detectOccupancy(provider, threadId))
  const runOccupancy = (provider: string, threadId: string): AttachabilityBody =>
    projectAttachability(routeOccupancy(provider, threadId))

  const refuseAttach = (res: Response, reason: WriteRefusal, extra: Record<string, unknown> = {}): void => {
    res.status(refusalStatus(reason)).json({
      attached: false,
      reason,
      reasonCopy: writeReasonCopy(reason),
      ...extra,
    })
  }

  /**
   * 6.78.0: what an attach refusal on THIS thread adds. `steer` (COS_SESSION_STEER) on a
   * refusal a turn may queue behind, from the shared rule. And when the holder is a pin a
   * dead boot left (COS_PIN_BOOT_REAP), the copy says when it frees instead of telling the
   * person to detach a chat that no longer exists. Empty with the flags off.
   */
  const attachRefusalExtras = (provider: string, threadId: string, reason: WriteRefusal, now: number | null): Record<string, unknown> => {
    const extra: Record<string, unknown> = {}
    if (reason === 'native_target_busy' && now !== null && typeof deps.bindings?.orphanPinHold === 'function') {
      let hold: { releasesAt: number; childRunning?: true } | null = null
      try { hold = deps.bindings.orphanPinHold(provider, threadId, now) } catch { hold = null }
      if (hold && Number.isFinite(hold.releasesAt)) extra.reasonCopy = orphanPinWaitCopy(hold.releasesAt)
      // P7 S6: past the window, the dead boot's child itself still runs: no time to promise
      // (such a hold carries no finite releasesAt, so the line above never wrote).
      if (hold?.childRunning === true) extra.reasonCopy = ORPHAN_CHILD_RUNNING_COPY
    }
    if (sessionSteerEnabled() && typeof deps.sessionSteer === 'function' && queueableRefusal(reason)) {
      let steer: SessionSteerAvailability | null = null
      try { steer = deps.sessionSteer(provider, threadId, reason) } catch { steer = null }
      if (steer) extra.steer = steer
    }
    return extra
  }

  /** Read a finite clock, or null. A route that cannot tell the time refuses. */
  const readNow = (): number | null => {
    try {
      const value = deps.now()
      return typeof value === 'number' && Number.isFinite(value) ? value : null
    } catch (error) {
      console.error(`[agent-session-bindings] clock threw: ${error instanceof Error ? error.message : error}`)
      return null
    }
  }

  /**
   * Current head as an opaque digest, or null when it could not be established.
   *
   * Null covers three different upstream events on purpose — the module is
   * unwired, it answered null, or it threw — because all three leave this router
   * without a baseline, and without a baseline plan 4.3 has no divergence check
   * at all. The raw token is returned alongside so the adapter can be handed it;
   * only the digest ever reaches the wire.
   */
  const readHead = async (
    provider: BindableProvider,
    threadId: string,
  ): Promise<{ raw: string; digest: string } | null> => {
    const read = deps.nativeHead
    if (typeof read !== 'function') return null
    try {
      const raw = await read(provider, threadId)
      if (typeof raw !== 'string' || raw.length === 0) return null
      return { raw, digest: opaqueRevision(raw) }
    } catch (error) {
      console.error(`[agent-session-bindings] native head threw: ${error instanceof Error ? error.message : error}`)
      return null
    }
  }

  // ------------------------------------------------------------------ fences
  //
  // Mounted BEFORE the parameterised routes so `fences` can never be read as a
  // provider. Both are operator surfaces: a fenced thread was previously
  // discoverable only by trying to use it and being refused.
  //
  // A fence is addressed by DIGEST. The raw target key embeds the private native
  // thread id, and the redaction contract at the top of this file is absolute.

  router.get('/agent-sessions/fences', (_req, res) => {
    // A fence list is a liveness answer; a cached one is worse than none.
    res.set('Cache-Control', 'private, no-store')
    // `degraded` is reported, never inferred: a memory-only fence set behaves
    // identically to a durable one until the process restarts, so a silent
    // fallback would be indistinguishable from working.
    // 6.53.3: a read releases the settled-cancel fences first (logged), so the card never
    // offers a person a fence the server can prove is safe to lift.
    try {
      guard.releaseSettledCancelFences(livenessDeps)
    } catch (error) {
      console.error(`[agent-session-bindings] settled-cancel fence sweep failed: ${error instanceof Error ? error.message : error}`)
    }
    res.json({ fences: guard.listFences(livenessDeps), degraded: guard.degraded() })
  })

  router.post('/agent-sessions/fences/release', (req, res) => {
    const body = (req.body ?? {}) as { target?: unknown; confirm?: unknown }
    const target = body.target
    if (typeof target !== 'string' || target.length === 0 || target.length > 256) {
      res.status(400).json({ released: false, reason: 'invalid_request' })
      return
    }
    res.set('Cache-Control', 'private, no-store')
    if (body.confirm !== true) {
      // FAILS CLOSED, like every other destructive COS call. NOTE WHAT THIS IS
      // AND IS NOT: it is a deliberate second call, not proof a human looked.
      // The API token is shared by the phone, the lens and every COS agent
      // session, so nothing is structurally prevented from asserting `confirm`.
      // It stops an accidental release, not an automated one.
      // The preview carries the liveness aggregate too: this is the exact moment a
      // person decides, and "a child from this turn is still running" is the one
      // thing here a machine can tell them.
      const preview = guard.listFences(livenessDeps).find(f => f.target === target) ?? null
      res.status(400).json({ released: false, reason: 'confirmation_required', preview })
      return
    }
    // The guard decides. It re-matches the handle itself rather than trusting a
    // lookup performed up here, and it persists BEFORE it mutates.
    const outcome = guard.releaseFence(target)
    if (!outcome.ok) {
      const status = outcome.reason === 'unknown_fence' ? 404 : 500
      res.status(status).json({ released: false, reason: outcome.reason })
      return
    }
    // THE EVIDENCE DIES WITH THE ROW. `releaseFence` deletes it, and the realistic
    // sequence is: first fence ever lands -> Control's card appears -> it is
    // released -> the distribution this evidence exists to collect is gone. So the
    // release line carries the whole record, not just its identity.
    const ev = outcome.row
    console.warn(`[agent-session-bindings] fence RELEASED by operator target=${target} provider=${ev.provider} fencedAt=${ev.fencedAt} fenceSite=${ev.fenceSite ?? 'unknown'} adapterReason=${ev.adapterReason ?? 'unknown'} detail=${ev.adapterDetail ?? 'none'} exitCode=${ev.exitCode ?? 'null'} childReaped=${ev.childReaped ?? 'unknown'} stderrClass=${ev.stderrClass ?? 'none'} durationMs=${ev.durationMs ?? 'unknown'} spawnCount=${ev.spawns?.length ?? 0}`)
    res.json({ released: true, target, provider: outcome.row.provider })
  })

  /**
   * 6.62.0 (plan 3.12): `continue_note` for the verdict, bounded in time and length. 6.62.0
   * /qa (W9): a read that misses the budget, throws, or answers nothing usable gets the
   * provider's fixed note instead, never no note (Claude has none either way).
   */
  const continueNoteFor = async (provider: string, threadId: string, noteAck: boolean): Promise<{ continue_note?: string }> => {
    const read = deps.continueNote
    if (typeof read !== 'function' || !isBindableProvider(provider) || !isValidNativeThreadId(threadId)) return {}
    const fallback = (): { continue_note?: string } => {
      let note: string | null = null
      try {
        note = deps.continueNoteFallback
          ? deps.continueNoteFallback(provider, { noteAck })
          : fallbackContinueNote(provider, { noteAck })
      } catch {
        note = null
      }
      const bounded = boundedContinueNote(note)
      return bounded ? { continue_note: bounded } : {}
    }
    let timer: ReturnType<typeof setTimeout> | null = null
    let missed = false
    try {
      const note = await Promise.race([
        Promise.resolve(read(provider, threadId, { noteAck })),
        new Promise<null>(resolve => { timer = setTimeout(() => { missed = true; resolve(null) }, CONTINUE_NOTE_BUDGET_MS) }),
      ])
      const bounded = boundedContinueNote(note)
      if (bounded) return { continue_note: bounded }
      if (missed) console.warn(`[agent-session-bindings] continue note missed its ${CONTINUE_NOTE_BUDGET_MS} ms budget provider=${provider}: fixed note sent`)
      return fallback()
    } catch (error) {
      console.error(`[agent-session-bindings] continue note failed: ${error instanceof Error ? error.message : error}`)
      return fallback()
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  router.get('/agent-sessions/:provider/:threadId/attachability', async (req, res) => {
    // An occupancy verdict is a liveness answer with a lifetime of roughly now.
    // A cached `attachable: true` is indistinguishable from a stale one, which is
    // the whole failure this feature exists to prevent.
    res.set('Cache-Control', 'private, no-store')

    // Before `canDetect` and before any probe. With no write path there is nothing
    // to protect against, so a disabled install does no filesystem work and cannot
    // fail. It also keeps the surface self-consistent: reporting `attachable: true`
    // while the attach route is unrouted would leave a client unable to tell
    // whether the thread is free or the feature is off.
    // 6.53.0: every answer below also says what a cancel would do (`cancelTargetFor`, the
    // same function the cancel route decides with). Null means no run to cancel, and the
    // lens then shows no row. Computed on the disabled paths too: a desk run can be
    // cancelled whether or not COS may write into the thread.
    const provider = String(req.params.provider ?? '')
    const threadId = String(req.params.threadId ?? '')
    const withCancel = (body: AttachabilityBody): AttachabilityWithCancel =>
      ({ ...body, cancel: cancelFieldFor(provider, threadId, body.reason) })

    if (!attachEnabled) {
      res.json(withCancel(projectAttachability({ attachable: false, owners: [], reason: 'attach_disabled' })))
      return
    }

    if (!canDetect) {
      // The mechanism does not exist on this install. Distinct from "it ran and
      // found nothing" by design (plan 4.3 wants the reason nameable).
      res.json(withCancel(projectAttachability({ attachable: false, owners: [], reason: 'detector_unavailable' })))
      return
    }

    // 200 for every verdict, including a bad provider or a malformed id.
    //
    // The route's job is to answer "can I attach?", and "no, because that is not a
    // provider COS can continue" is an answer the footer can render. Following
    // claude-sessions.ts, which returns 200 for the switched-off case for the same
    // reason: a client that gets a 4xx has to invent copy, and invented copy is
    // where "unavailable" quietly becomes "try anyway".
    //
    // Provider and id are validated by `threadOccupancy` BEFORE it touches a
    // filesystem, in that order. Re-checking them here would be a second copy of a
    // rule that already has one owner, and the two copies are exactly how the
    // truncated-id hole opened. The tests pin the ordering behaviorally instead:
    // probes that throw on every call still return `unsupported_provider` /
    // `invalid_thread_id`, which is only possible if nothing was probed.
    // 6.62.0 /qa (Q2): the busy Codex hop makes the verdict attachable, but a desk run IS
    // working on that thread, so the cancel row reads the RAW reason. Built from the verdict's
    // reason, the lens hid Cancel run on every busy Codex Desktop thread.
    const detected = routeOccupancy(provider, threadId)
    const verdictBody = projectAttachability(detected)
    const cancelReason = detected.busyHolder === true ? 'native_thread_working' : verdictBody.reason
    // Steer mid-turn: only on a busy answer a turn may queue behind, and only with the switch on.
    let midTurn: SessionSteerAvailability | null = null
    if (verdictBody.attachable === false && typeof verdictBody.reason === 'string' && queueableRefusal(verdictBody.reason) && typeof deps.sessionMidTurn === 'function') {
      try { midTurn = deps.sessionMidTurn(provider, threadId, verdictBody.reason) } catch { midTurn = null }
    }
    res.json({
      ...verdictBody,
      // This send joins the running Codex thread through its own app. No idle-session handoff is involved.
      ...(provider === 'codex' && verdictBody.attachable && detected.busyHolder === true ? { delivery: 'codex_queue' } : {}),
      ...(midTurn ? { midTurn } : {}),
      cancel: cancelFieldFor(provider, threadId, cancelReason),
      ...(await continueNoteFor(provider, threadId, continueNoteAcknowledged(req.headers[CONTINUE_NOTE_HEADER]))),
    })
  })

  // ------------------------------------------------------------------ catch-up
  //
  // GET /api/agent-sessions/:provider/:threadId/catch-up  (X1, the build after 7.0.42; Work card
  // task:personal:ce1f04b2f016). ONE session, caught up at one instant, for the reader's "Check for new" line and the
  // pull from its title strip. Contract: lanes/X1_session_refresh_scope.md (response shape, verdicts, refusals, the
  // fixed sentence set).
  //
  // READ ONLY, IN FACT (lead 15:59, condition 1). It calls readers only: the detail's browser view
  // (readSessionCatchUpView, `observe: false`), the registry's checkQueuedPrompt, getByThread and wouldBlockAttach (no
  // lazy pin release), the guard's peekFencedReason (no settled-cancel release), the occupancy detector, the head
  // reader, the tracker's peekAsk and answeredAsk, the first-answer marks by get() only, readQueue, and the broker's
  // peekPendingFor (never settles). It never sends, resends, attaches, pins, renews (a read never extends a binding's
  // 30 minutes), marks, answers or drains, and logs nothing per request. Its limiter's counters are memory only.
  // The re-attach stays the page's own POST .../attach, made only when this says "safe", inside his refresh.
  const catchUpLimiter = new CatchUpLimiter()
  const CATCH_UP_THREAD_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
  const CATCH_UP_REVISION_RE = /^[A-Za-z0-9._:-]{1,128}$/
  type CatchUpBinding = { state: 'active' | 'detached' | 'expired' | 'unknown' | 'none'; holder: 'this' | 'other' | 'none'; otherWorking: boolean; reattach: 'already' | 'safe' | 'not_now' | 'no'; reason: string | null }
  const catchUpBinding = (provider: string, threadId: string, bindingId: string | null, epoch: number | null, now: number, working: boolean): CatchUpBinding => {
    const out: CatchUpBinding = { state: 'none', holder: 'none', otherWorking: false, reattach: 'no', reason: null }
    if (!isBindableProvider(provider) || !isValidNativeThreadId(threadId)) return { ...out, state: bindingId !== null ? 'unknown' : 'none', reason: 'unsupported_provider' }
    let available = false
    try { available = deps.bindings.available() === true } catch { return { ...out, state: bindingId !== null ? 'unknown' : 'none', reason: 'binding_registry_unavailable' } }
    if (!available) return { ...out, state: bindingId !== null ? 'unknown' : 'none', reason: 'binding_registry_degraded' }
    const key = targetKey(provider, threadId)
    if (bindingId !== null && epoch !== null) {
      let check: RegistryCheck | null = null
      try { check = deps.bindings.checkQueuedPrompt ? deps.bindings.checkQueuedPrompt({ bindingId, epoch, targetKey: key }, now) : null } catch { check = null }
      if (check && check.ok === true) return { state: 'active', holder: 'this', otherWorking: false, reattach: 'already', reason: null }
      const reason = bindingReason(check ? (check as { reason?: string }).reason : 'binding_registry_unavailable')
      out.state = bindingStateFor(reason)
      out.reason = reason
    }
    let holder: NativeBinding | null = null
    try { holder = deps.bindings.getByThread ? deps.bindings.getByThread(provider, threadId, now) : null } catch { holder = null }
    if (holder) { out.holder = 'other'; out.otherWorking = isPinned(holder) }
    if (!attachEnabled) return { ...out, reattach: 'no', reason: 'attach_disabled' }
    if (!canDetect) return { ...out, reattach: 'no', reason: 'detector_unavailable' }
    const fenced = guard.peekFencedReason(key)
    if (fenced !== null) return { ...out, reattach: 'no', reason: fenced }
    let occupancy: AttachabilityBody
    try { occupancy = runOccupancy(provider, threadId) } catch { return { ...out, reattach: 'no', reason: 'probe_failed' } }
    if (!occupancy.attachable) {
      const reason = String(occupancy.reason ?? 'probe_failed')
      return { ...out, reattach: CATCH_UP_WAIT_REASONS.has(reason) || queueableRefusal(reason) ? 'not_now' : 'no', reason }
    }
    let blocked = false
    try { blocked = deps.bindings.wouldBlockAttach ? deps.bindings.wouldBlockAttach(provider, threadId, now) === true : holder !== null } catch { blocked = true }
    if (blocked) return { ...out, reattach: 'not_now', reason: out.otherWorking ? 'native_turn_in_progress' : 'native_target_busy' }
    if (working) return { ...out, reattach: 'not_now', reason: 'native_thread_working' }
    return { ...out, reattach: 'safe' }
  }
  if (deps.catchUp) router.get('/agent-sessions/:provider/:threadId/catch-up', async (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    const cu = deps.catchUp!
    const provider = String(req.params.provider ?? '').toLowerCase()
    if (provider !== 'claude' && provider !== 'codex' && provider !== 'cursor') {
      res.status(400).json({ error: 'provider must be claude, codex, or cursor', reason: 'bad_provider' })
      return
    }
    const threadId = String(req.params.threadId ?? '')
    const str = (v: unknown): string | null => (typeof v === 'string' ? v : null)
    const after = str(req.query.after)
    const bindingId = str(req.query.binding)
    const epochRaw = str(req.query.epoch)
    const revisionSeen = str(req.query.revision)
    const askSeen = str(req.query.ask)
    const cards = req.query.cards === '1'
    const checklists = req.query.checklists === '1'
    const bootHeader = req.headers['x-cos-boot']
    const bootSeen = typeof bootHeader === 'string' && bootHeader.length > 0 ? bootHeader : null
    const epoch = epochRaw === null ? null : /^\d{1,15}$/.test(epochRaw) ? Number(epochRaw) : Number.NaN
    if (!CATCH_UP_THREAD_RE.test(threadId)
      || (after !== null && !isCursor(after))
      || (bindingId !== null && !BINDING_ID_RE.test(bindingId))
      || Number.isNaN(epoch) || (bindingId !== null && epoch === null)
      || (revisionSeen !== null && !CATCH_UP_REVISION_RE.test(revisionSeen))
      || (askSeen !== null && !TURN_END_ASK_ID_RE.test(askSeen))
      || (bootSeen !== null && bootSeen.length > 128)) {
      res.status(400).json({ error: 'invalid catch-up request', reason: 'invalid_request' })
      return
    }
    const now = readNow() ?? Date.now()
    // The limiter's client: the remote address plus the credential KIND (an X-COS-Token header present or not), never
    // the credential itself, which is never kept in memory here.
    const client = `${req.socket?.remoteAddress ?? ''}|${req.headers['x-cos-token'] ? 'token' : 'cookie'}`
    const requestKey = [provider, threadId, after, bindingId, epochRaw, revisionSeen, askSeen, cards ? '1' : '', checklists ? '1' : '', bootSeen].join('\u0001')
    const limited = catchUpLimiter.check(client, requestKey, now)
    if (limited?.kind === 'replay') { res.json({ ...limited.body, cached: true }); return }
    if (limited?.kind === 'refused') {
      res.set('Retry-After', String(limited.retryAfterS))
      res.status(429).json({ error: 'too many catch-ups', reason: 'catch_up_rate_limited', retryAfter: limited.retryAfterS })
      return
    }

    let view: CatchUpView | null
    try {
      view = await cu.view(provider, threadId, { cards, turns: CATCH_UP_TURNS, ...(checklists ? { checklists: true } : {}) })
    } catch (error) {
      console.error(`[catch-up] read failed provider=${provider}: ${error instanceof Error ? error.message : error}`)
      res.status(500).json({ error: 'Failed to read agent session', reason: 'catch_up_read_failed' })
      return
    }
    if (!view) { res.status(404).json({ error: 'Session not found', reason: 'session_not_found' }); return }

    const since = turnsSince(view.turns, after)
    let revision: string | null = null
    if (isBindableProvider(provider) && isValidNativeThreadId(threadId)) {
      try { revision = (await readHead(provider, threadId))?.digest ?? null } catch { revision = null }
    }
    const changed = revision !== null && revisionSeen !== null ? revision !== revisionSeen : null

    let asksOn = false
    try { asksOn = typeof cu.asksTracked === 'function' && cu.asksTracked() === true } catch { asksOn = false }
    let open: VisibleTurnAsk | null = null
    if (asksOn && typeof cu.peekAsk === 'function') { try { open = cu.peekAsk(threadId) } catch { open = null } }
    const openId = open ? turnEndAskId(open.stoppedAt) : null
    const question = open ? { id: openId, ask: open.ask, choices: [...open.choices], stoppedAt: open.stoppedAt } : null
    let lastAnswered: { by: string; at: string | null } | null = null
    let questionClosed = false
    if (asksOn && askSeen !== null) {
      // The first-answer marks by get() only: a mark is never set or dropped here.
      const mark = answeredAsks.get(`claude:${threadId.toLowerCase()}:${askSeen}`)
      let answered: { by: string; answeredAt?: number } | null = null
      if (askSeen !== openId) {
        try { answered = (deps.turnEndAskAnswered?.(threadId, Number(askSeen.slice('turn_end:'.length))) as { by: string; answeredAt?: number } | null) ?? null } catch { answered = null }
      }
      if (!answered && mark) answered = { by: mark.by, answeredAt: mark.at }
      if (answered) lastAnswered = { by: answered.by, at: typeof answered.answeredAt === 'number' && Number.isFinite(answered.answeredAt) ? new Date(answered.answeredAt).toISOString() : null }
      else if (askSeen !== openId) questionClosed = true
    }

    let pendingPrompts: Array<{ id: string; kind: string }> = []
    if (typeof cu.pendingPrompts === 'function') { try { pendingPrompts = cu.pendingPrompts(threadId).map(p => ({ id: String(p.id), kind: String(p.kind) })) } catch { pendingPrompts = [] } }
    let queueKnown = typeof cu.queued === 'function'
    let queued: Array<{ clientTurnId: string; status: string; position: number | null }> = []
    if (queueKnown) {
      try {
        let position = 0
        queued = cu.queued!(provider, threadId, now).map(row => ({ clientTurnId: row.clientTurnId, status: row.status, position: row.status === 'waiting' ? ++position : null }))
      } catch { queueKnown = false; queued = [] }
    }
    const waitingToSend = queued.filter(row => row.status === 'waiting' || row.status === 'delivering').length

    const binding = catchUpBinding(provider, threadId, bindingId, epoch, now, view.working)
    const restartedSince = bootSeen !== null && bootSeen !== cu.bootId
    let turns = since.turns
    let gap = since.gap
    const build = () => {
      const { summary, codes } = catchUpSummary({
        gap, newTurns: turns.length, ended: view!.ended, answeredBy: answeredSurface(lastAnswered?.by), questionClosed,
        waitingQuestion: question !== null, reattach: binding.reattach, holder: binding.holder, restarted: restartedSince,
        working: view!.working, queued: waitingToSend,
      })
      return {
        at: new Date(now).toISOString(),
        cached: false,
        bootId: cu.bootId,
        restartedSince,
        session: { ended: view!.ended, working: view!.working, agentState: view!.agentState },
        turns,
        cursor: since.cursor,
        gap,
        revision,
        changed,
        question,
        questionKnown: asksOn,
        lastAnswered,
        pendingPrompts,
        binding,
        queued,
        queueKnown,
        summary,
        summaryCodes: codes,
      }
    }
    let body = build()
    // The cap: drop the oldest turns until it fits, and say the window is partial.
    while (turns.length > 0 && Buffer.byteLength(JSON.stringify(body)) > CATCH_UP_MAX_BYTES) {
      turns = turns.slice(1)
      gap = true
      body = build()
    }
    catchUpLimiter.record(client, requestKey, now, body)
    res.json(body)
  })

  // ------------------------------------------------------------------ cancel
  //
  // POST /api/agent-sessions/:provider/:threadId/cancel  { clientCancelId }
  //
  // 6.53.0. Miles, 2026-09-21: "If there's a current run that's going, it essentially
  // clicks the cancel button ... similar to when they're at the desktop."
  //
  // REGISTERED UNCONDITIONALLY, not behind `attachEnabled`: a desk Claude run can be
  // stopped whether or not COS may write into the thread, and a 404 here is how the app
  // recognises a server older than 6.53 ("Update the server to cancel runs").
  //
  // WHAT IT CAN DO is decided by `cancelTargetFor`, the function the attachability
  // `cancel` field uses, so the row the lens showed and the answer to the tap agree:
  //   cos_turn     202 {target, state: 'stopping', turnId, queuedHeld, queuedHoldMs}: our own child's
  //                controller is aborted, and the turn route records `turn_cancelled`.
  //   desk_run     202 {target, effective: 'next_tool_call', queuedHeld, queuedHoldMs}: a halt marker
  //                the hook reads before the session's next tool call, and any permission
  //                prompt the broker holds for that session is denied with interrupt.
  //   refusals     409 {reason, reasonCopy}: not_running, cancel_unsupported (Codex app,
  //                Cursor), hooks_outdated (Install hooks), hooks_disabled.
  //
  // `queuedHoldMs` is how long the parked turns wait (CANCEL_QUEUE_HOLD_MS), so a client
  // never hard-codes the two minutes.
  //
  // IDEMPOTENT PER clientCancelId: the same tap retried gets the same status and body
  // (plus `replayed: true`), and does not arm or abort anything twice.
  //
  // The body carries no path, no pid and no native id beyond the one in the URL.
  const CANCEL_REPLY_TTL_MS = 10 * 60_000
  const MAX_CANCEL_REPLIES = 256
  router.post('/agent-sessions/:provider/:threadId/cancel', (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    const provider = String(req.params.provider ?? '')
    // Lower-cased BEFORE validation: it names a file and a map key, and the hook
    // lower-cases the id it reads, so any other spelling could never match.
    const threadId = String(req.params.threadId ?? '').toLowerCase()
    const body = plainBody(req)
    const clientCancelId = body?.clientCancelId
    if (!isBindableProvider(provider) || !isValidNativeThreadId(threadId)
      || typeof clientCancelId !== 'string' || !CLIENT_CANCEL_ID_RE.test(clientCancelId)) {
      res.status(400).json({ cancelled: false, reason: 'invalid_request', reasonCopy: cancelRefusalCopy('invalid_request', provider) })
      return
    }

    const now = readNow() ?? Date.now()
    for (const [k, v] of cancelReplies) if (now - v.at > CANCEL_REPLY_TTL_MS) cancelReplies.delete(k)
    const replayKey = `${provider}:${threadId}:${clientCancelId}`
    const replay = cancelReplies.get(replayKey)
    if (replay) {
      res.status(replay.status).json({ ...replay.body, replayed: true })
      return
    }

    const answer = (status: number, target: CancelTarget | null, outcome: 'accepted' | CancelRefusal, payload: Record<string, unknown>): void => {
      cancelReplies.set(replayKey, { status, body: payload, at: now })
      while (cancelReplies.size > MAX_CANCEL_REPLIES) {
        const oldest = cancelReplies.keys().next()
        if (oldest.done) break
        cancelReplies.delete(oldest.value)
      }
      cancelProbe(() => cancelDeps.ledger?.({ at: new Date(now).toISOString(), provider, threadId, target, outcome, clientCancelId }), undefined)
      console.log(`[agent-session-bindings] cancel provider=${provider} target=${target ?? 'none'} outcome=${outcome} status=${status} clientCancelId=${clientCancelId}`)
      res.status(status).json(payload)
    }
    const refuseCancel = (target: CancelTarget | null, reason: CancelRefusal, status = 409): void =>
      answer(status, target, reason, {
        cancelled: false,
        reason,
        ...(reason === 'cancel_unsupported' ? { provider } : {}),
        reasonCopy: cancelRefusalCopy(reason, provider),
      })

    // The occupancy verdict is read only when the decision needs it: never for a COS turn
    // (the map knows) and never for Claude with a desk probe wired (the hooks know).
    const key = targetKey(provider, threadId)
    const queuedHeld = (): number => queuedHeldFor(provider, threadId)
    const activeEntry = inFlight.get(key)
    if (activeEntry && activeEntry.cancellable !== true) {
      // 6.53.3 (review A6): the turn is crossing a live hand-off's write boundary, where no
      // abort can recall it. LATCH the cancel on the turn and answer as for any COS turn;
      // the turn route settles it when the hop reports (`settleLatchedCancel`). The abort
      // is still signalled, so nothing after the hop can start the turn either.
      if (activeEntry.latched === null) {
        activeEntry.latched = { at: now, clientCancelId, replayKeys: [] }
        activeEntry.controller.abort()
        // Noted as what the run becomes if the hop lands it: a desk run (Claude) or one only
        // its app can stop. Either way only the engine's own end discounts its open turn.
        // 6.62.0: a landed Codex or Cursor hop is a desk run COS can stop when that engine's
        // hooks can (cancelTargetFor's own rule); Claude keeps its 6.53.3 answer unchanged.
        const landedAs = provider === 'claude' ? 'desk_run'
          : cancelTargetFor({ ...cancelFactsFor(provider, threadId, null), cosTurnInFlight: false, runningOutsideCos: true }) === 'desk_run' ? 'desk_run' : 'unsupported'
        cancelProbe(() => cancelDeps.noteCancelled?.(provider, threadId, now, landedAs), undefined)
      }
      activeEntry.latched.replayKeys.push(replayKey)
      return answer(202, 'cos_turn', 'accepted', {
        cancelled: true,
        target: 'cos_turn',
        state: 'stopping',
        turnId: activeEntry.turnId,
        queuedHeld: queuedHeld(),
        queuedHoldMs: CANCEL_QUEUE_HOLD_MS,
      })
    }
    const needsVerdict = !inFlight.has(key) && !(provider === 'claude' && typeof cancelDeps.deskRunning === 'function')
    const verdictReason = needsVerdict && canDetect ? projectAttachability(detectOccupancy(provider, threadId)).reason : null
    const target = cancelTargetFor(cancelFactsFor(provider, threadId, verdictReason))

    if (target === 'cos_turn') {
      const entry = inFlight.get(key)
      if (!entry) return refuseCancel(null, 'not_running')
      // The adapter stops the process group (SIGTERM, then SIGKILL after 5 s) and the turn
      // route records the outcome; this answer does not wait for either.
      entry.controller.abort()
      cancelProbe(() => cancelDeps.noteCancelled?.(provider, threadId, now, target), undefined)
      return answer(202, target, 'accepted', {
        cancelled: true,
        target,
        state: 'stopping',
        turnId: entry.turnId,
        queuedHeld: queuedHeld(),
        queuedHoldMs: CANCEL_QUEUE_HOLD_MS,
      })
    }
    if (target === 'desk_run') {
      const armed = cancelProbe(() => cancelDeps.writeHalt?.(threadId, { at: now, clientCancelId }) === true, false)
      // Not armed means nothing will stop the run: never report it accepted.
      if (!armed) return refuseCancel(target, 'cancel_failed', 500)
      // The away-from-desk case: a prompt the broker is holding would otherwise keep the
      // run waiting for its answer, and then show the Mac's own dialog. Deny it, with
      // interrupt, so the run ends now rather than at a tool that never comes.
      const settledPermissions = cancelProbe(() => cancelDeps.settlePermissions?.(threadId) ?? 0, 0)
      cancelProbe(() => cancelDeps.noteCancelled?.(provider, threadId, now, target), undefined)
      return answer(202, target, 'accepted', {
        cancelled: true,
        target,
        effective: 'next_tool_call',
        // 6.62.0 (plan 3.8): the words for what the tap did, the same for every engine.
        effectCopy: DESK_RUN_EFFECT_COPY,
        queuedHeld: queuedHeld(),
        queuedHoldMs: CANCEL_QUEUE_HOLD_MS,
        settledPermissions: Number.isInteger(settledPermissions) && settledPermissions > 0 ? settledPermissions : 0,
      })
    }
    if (target === 'unsupported') return refuseCancel(target, 'cancel_unsupported')
    if (target === 'hooks_outdated' || target === 'hooks_disabled') return refuseCancel(target, target)
    return refuseCancel(null, 'not_running')
  })

  router.get('/agent-sessions/bindings', (_req, res) => {
    res.set('Cache-Control', 'private, no-store')

    const unavailable = (reason: string) => {
      // 503, not an empty 200. An empty `bindings` array from this route must
      // always mean "proved there are none"; if it could also mean "could not
      // look", every caller inherits the absence-inference bug.
      res.status(503).json({ bindings: [], available: false, reason, generatedAt: null })
    }

    // Distinct from `binding_registry_unavailable` on purpose, and the mutation
    // pass is why. With one shared reason this branch had NO observable behavior:
    // an unwired registry threw inside the try below and produced the identical
    // response, so deleting the gate changed nothing and the guard was decoration.
    // Separating them gives it a job worth testing and answers the question an
    // operator actually has: a build was wired wrong, not a disk that failed.
    if (!canListBindings) {
      unavailable('binding_registry_unwired')
      return
    }

    let rows: readonly NativeBinding[]
    let now: number
    try {
      // Asked BEFORE the list, because a degraded store answers `list()` with an
      // empty array rather than an error. Anything other than an explicit `true`
      // is unusable: a probe that answers "maybe" is answering no.
      if (deps.bindings.available() !== true) {
        unavailable('binding_registry_degraded')
        return
      }
      rows = deps.bindings.list()
      now = deps.now()
    } catch (error) {
      console.error(`[agent-session-bindings] binding list failed: ${error instanceof Error ? error.message : error}`)
      unavailable('binding_registry_unavailable')
      return
    }

    if (!Array.isArray(rows) || typeof now !== 'number' || !Number.isFinite(now)) {
      unavailable('binding_registry_unavailable')
      return
    }

    const bindings: BindingSummary[] = []
    for (const row of rows) {
      // A malformed row makes the WHOLE listing unavailable rather than a silently
      // shorter one. A list that quietly drops the row it could not parse tells the
      // operator a binding is gone when it may be live and holding a target.
      if (!isUsableBindingRow(row)) {
        unavailable('binding_registry_unreadable')
        return
      }
      if (isTerminal(row)) continue
      bindings.push(projectBinding(row, now))
    }

    res.json({ bindings, available: true, reason: null, generatedAt: now })
  })

  // ---------------------------------------------------------------- attach
  //
  // Registered before the turns route only for tidiness; the two paths end in
  // different literal segments (`attach` vs `turns`) so neither can shadow the
  // other, and neither can shadow `agentSessionsRouter`'s two-segment GETs.
  // Registered ONLY when the feature is on. Not a handler that declines - an
  // unregistered path 404s, so a disabled server holds no reachable write code.
  if (attachEnabled) router.post('/agent-sessions/:provider/:threadId/attach', async (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    try {
      if (!canDetect) return refuseAttach(res, 'detector_unavailable')
      if (!canWriteBindings) return refuseAttach(res, 'binding_registry_unwired')

      // The only field the client may send. Plan 4.2: no path, cwd, executable,
      // model, target key, permission mode or credentials — the server resolves
      // every execution field itself. Extra keys are ignored rather than rejected
      // so a newer client cannot be broken by an older server, but nothing outside
      // this one field is ever read.
      const body = plainBody(req)
      const cosSessionId = body?.cosSessionId
      if (typeof cosSessionId !== 'string' || !COS_SESSION_ID_RE.test(cosSessionId)) {
        return refuseAttach(res, 'invalid_request')
      }

      const now = readNow()
      if (now === null) return refuseAttach(res, 'binding_registry_unavailable')

      let available: boolean
      try {
        available = deps.bindings.available() === true
      } catch (error) {
        console.error(`[agent-session-bindings] availability threw: ${error instanceof Error ? error.message : error}`)
        return refuseAttach(res, 'binding_registry_unavailable')
      }
      if (!available) return refuseAttach(res, 'binding_registry_degraded')

      const providerParam = String(req.params.provider ?? '')
      const threadIdParam = String(req.params.threadId ?? '')

      // THE HARD PRECONDITION (plan 4.3, option B). Not advisory, not a warning,
      // and not a field on a successful response: a thread with any live owner —
      // or any doubt about whether it has one — is Fork-only, and attach is the
      // gate that makes that true.
      const verdict = runOccupancy(providerParam, threadIdParam)
      if (!verdict.attachable) {
        const refused = verdict.reason ?? 'probe_failed'
        return refuseAttach(res, refused, attachRefusalExtras(providerParam, threadIdParam, refused, now))
      }

      // `runOccupancy` already proved both, provider first. These narrow the types
      // rather than re-deciding the rule — a second copy of the id rule is how the
      // truncated-id hole opened. A failure here is a self-contradicting detector,
      // and a contradiction refuses.
      if (!isBindableProvider(providerParam)) return refuseAttach(res, 'unsupported_provider')
      if (!isValidNativeThreadId(threadIdParam)) return refuseAttach(res, 'invalid_thread_id')

      const key = targetKey(providerParam, threadIdParam)
      const fenced = guard.fencedReason(key)
      // A target holding a turn that may already have been delivered does not open
      // again just because the binding that delivered it is gone. Checked here as
      // well as in the turn route, because a fresh attach is the obvious way around
      // a per-binding fence.
      if (fenced !== null) {
        console.warn(`[agent-session-bindings] fence hit route=attach provider=${providerParam} target=${opaqueRevision(key)}`)
        return refuseAttach(res, fenced, attachRefusalExtras(providerParam, threadIdParam, fenced, now))
      }

      const resolve = deps.resolveTarget
      if (typeof resolve !== 'function') return refuseAttach(res, 'target_unresolvable')
      let resolved: TargetResolution | null = null
      try {
        resolved = resolve(providerParam, threadIdParam)
      } catch (error) {
        console.error(`[agent-session-bindings] target resolve threw: ${error instanceof Error ? error.message : error}`)
        resolved = null
      }
      if (!isUsableResolution(resolved)) return refuseAttach(res, 'target_unresolvable')

      // The divergence baseline. No baseline, no attach: plan 4.3 is the only
      // thing that makes a desktop edit visible, and a binding that cannot run it
      // would be a binding whose every turn is unchecked.
      const head = await readHead(providerParam, threadIdParam)
      if (head === null) return refuseAttach(res, 'native_head_unavailable')

      const bindingId = `bnd-${mintId()}`
      if (!BINDING_ID_RE.test(bindingId)) return refuseAttach(res, 'attach_failed')

      // `create` reads the epoch from the DURABLE per-target high-water ledger and
      // refuses a caller-supplied one. Passing `priorEpoch` from a live binding —
      // the shortcut this deliberately cannot express — is what reopens the replay
      // window after a detach and eviction. It also enforces one non-terminal
      // binding per target: a second attach gets `target_busy`, never a re-bind.
      const created = deps.bindings.create!({
        bindingId,
        cosSessionId,
        provider: providerParam,
        nativeThreadId: threadIdParam,
        workspaceFingerprint: resolved!.workspaceFingerprint,
        sourceFingerprint: resolved!.sourceFingerprint,
        nativeHeadAtAttach: head.digest,
        ttlMs: attachTtlMs,
        now,
      })
      if (!created?.binding) {
        const refused = registryRefusal(created?.reason)
        return refuseAttach(res, refused, attachRefusalExtras(providerParam, threadIdParam, refused, now))
      }

      const activated = deps.bindings.activate!(bindingId, now)
      if (!activated?.binding) {
        // A staging binding still HOLDS the target. Leaving it there would make
        // every later attach to this thread fail `target_busy` until the lease
        // expired, with nothing driving it and nothing to detach.
        try {
          deps.bindings.forceDetach!(bindingId, now)
        } catch (error) {
          console.error(`[agent-session-bindings] rollback failed: ${error instanceof Error ? error.message : error}`)
        }
        return refuseAttach(res, registryRefusal(activated?.reason))
      }

      res.status(201).json({
        attached: true,
        reason: null,
        reasonCopy: ATTACHED_COPY,
        bindingId,
        epoch: activated.binding.epoch,
        // Digest, not the marker. `boundToMarker` embeds the targetKey, which
        // embeds the exact private native id, and this router does not put that on
        // the wire. The digest is deterministic, so the client can hand it back and
        // the server recomputes it.
        boundTo: opaqueRevision(boundToMarker(activated.binding)),
        revision: head.digest,
        binding: projectBinding(activated.binding, now),
      })
    } catch (error) {
      console.error(`[agent-session-bindings] attach failed: ${error instanceof Error ? error.message : error}`)
      if (!res.headersSent) refuseAttach(res, 'attach_failed')
    }
  })

  // ------------------------------------------------------------------ fork
  //
  // The action seventeen refusal strings in this feature already recommend, and
  // which until now did not exist anywhere in the server or the app.
  //
  // THERE IS NO OCCUPANCY CHECK IN THIS HANDLER, AND THAT IS THE POINT. Attach and
  // turns both refuse when a live desktop process holds the thread, because they
  // are about to APPEND to it. A fork appends to nothing: it reads the source and
  // writes a NEW thread, verified byte-for-byte on both providers on 2026-08-16. A
  // live owner is therefore not a hazard here — it is the ordinary case, and the
  // reason the user was sent to this route in the first place. Gating fork on
  // occupancy would refuse precisely when it is needed and leave the user with no
  // path at all. Nothing in this handler may grow such a gate.
  //
  // FOR THE SAME REASON it ignores the fence, the binding registry, and
  // `native_target_busy`. A fenced thread is one that may hold an undelivered COS
  // turn, and the fence copy tells the user to go and look at it — forking it is
  // safe and is very often the next thing they want.
  //
  // IT IS STILL GATED ON `COS_THREAD_ATTACH_ENABLED`. Fork does not write into an
  // existing conversation, but it does spawn a provider CLI against the user's
  // workspace on their behalf, which is the same class of authority the flag
  // exists to hold. A disabled server holds no reachable fork code either.
  // UNGATED, deliberately, and this is a correction rather than an oversight.
  //
  // With fork behind the same flag, the SHIPPING DEFAULT was incoherent: seventeen
  // refusal strings say "Fork it instead", the lens drew an enabled Fork row, and
  // the tap got an Express HTML 404 with no reason and no copy. Reproduced.
  //
  // The flag exists to gate WRITING INTO AN EXISTING CONVERSATION. Fork does not do
  // that: it creates a NEW thread and leaves the source byte-identical, measured on
  // a disposable thread (original 75194 bytes before and after, a new transcript
  // carrying the history). So the thing the flag protects is not the thing fork
  // does, and gating it only removed the alternative that every refusal recommends.
  //
  // It is also what "read-only with Fork-only" means as a permanent supported
  // state: browse, and branch off rather than write in.
  router.post('/agent-sessions/:provider/:threadId/fork', async (req, res) => {
    res.set('Cache-Control', 'private, no-store')

    /** The per-source serialisation claim, released in the finally. */
    let claimedForkKey: string | null = null
    /**
     * 6.63.0: set once a background fork has answered 202. From then on the ledger is the
     * ONLY channel for the outcome, exactly like a queued turn: `answer` settles it there.
     */
    let backgroundForkId: string | null = null

    const answer = (status: number, payload: Record<string, unknown>): void => {
      if (backgroundForkId !== null) {
        forkJobs.settle(backgroundForkId, status, payload, readNow() ?? Date.now())
        return
      }
      if (res.headersSent) return
      res.status(status).json(payload)
    }

    const refuseFork = (reason: WriteRefusal, extra: Record<string, unknown> = {}): void => {
      answer(refusalStatus(reason), {
        forked: false,
        forkRef: null,
        sourceIntegrity: null,
        // Default false because every refusal that reaches it directly is
        // pre-spawn. The paths that cannot say it override it explicitly.
        orphanPossible: false,
        retryable: true,
        reason,
        reasonCopy: writeReasonCopy(reason),
        ...extra,
      })
    }

    /** Answers a known background fork id with its job, never a second spawn. */
    const replayForkJob = (row: ForkJobRow): void => {
      const projected = projectForkJob(row)
      res.status(row.state === 'running' ? 202 : projected.status).json({
        ...projected.body,
        accepted: row.state === 'running' ? true : undefined,
        replayed: true,
      })
    }

    try {
      const fork = deps.forkThread
      if (typeof fork !== 'function') return refuseFork('fork_unwired')

      const body = plainBody(req)
      // Covers the case where no JSON parser ran at all: an unparsed body is not an
      // empty one.
      if (body === null) return refuseFork('invalid_request')

      const cosSessionId = body.cosSessionId
      if (typeof cosSessionId !== 'string' || !COS_SESSION_ID_RE.test(cosSessionId)) {
        return refuseFork('invalid_request')
      }
      const words = body.prompt
      if (typeof words !== 'string' || words.trim().length === 0 || words.length > maxPromptChars) {
        return refuseFork('invalid_request')
      }
      // 6.99.27: a fork's first turn takes files as a turn does (the message written with them, sent to the copy).
      const forkFiles = parseTurnAttachmentIds(body.attachmentIds)
      if (!forkFiles.ok) return refuseFork('invalid_request')
      // 6.63.0: optional. With it, the fork answers 202 once every gate has passed and runs
      // in the background; without it, the route behaves exactly as before.
      const clientForkId = body.clientForkId
      if (clientForkId !== undefined && (typeof clientForkId !== 'string' || !CLIENT_FORK_ID_RE.test(clientForkId))) {
        return refuseFork('invalid_request')
      }

      const providerParam = String(req.params.provider ?? '')
      const threadIdParam = String(req.params.threadId ?? '')
      // Validated HERE rather than inherited from an occupancy verdict, because
      // this route deliberately never asks for one. The id becomes a spawn
      // argument and a lock key, so `isValidNativeThreadId` is the whole guard.
      if (!isForkableProvider(providerParam)) return refuseFork('fork_unsupported_provider')
      if (!isValidNativeThreadId(threadIdParam)) return refuseFork('fork_invalid_thread_id')

      // A repeat of a known id replays its job and never spawns: a client that lost the
      // 202 (or restarted) must be able to resend without making a second copy.
      const forkSource = opaqueRevision(targetKey(providerParam, threadIdParam))
      if (typeof clientForkId === 'string') {
        const known = forkJobs.get(clientForkId)
        if (known) return known.source === forkSource ? replayForkJob(known) : refuseFork('invalid_request')
      }

      // After the replay (a known fork sends nothing), before the workspace, the claim and the spawn: where each file is
      // on this Mac goes under the words. Without files the prompt is the words, untouched. Nothing is kept yet: the
      // files are associated only once this fork holds its claim (below, QA 6.99.27).
      const forkComposed = await composeTurnPrompt(words, forkFiles.ids, {
        maxChars: maxPromptChars,
        ...(deps.turnAttachmentStore ? { store: deps.turnAttachmentStore } : {}),
      })
      if (!forkComposed.ok) {
        return refuseFork('invalid_request', { reasonCopy: TURN_ATTACHMENT_COPY[forkComposed.code], attachmentError: forkComposed.code })
      }
      const prompt = forkComposed.prompt
      // G2 authority Tier 1 (QA 6.99.29): only the server writes a verify footer. Words (or a file
      // name) carrying anything footer-shaped are refused before anything is spawned.
      if (deps.provenance && hasFooterShapedLine(prompt)) {
        return refuseFork('invalid_request', { retryable: false, error: 'footer_line_refused', reasonCopy: FOOTER_LINE_REFUSED_COPY })
      }
      // A client fork id this server already holds a turn record for is never reused (a new id
      // would overwrite that record). A repeat of this same fork was replayed above.
      if (deps.provenance && typeof clientForkId === 'string' && deps.provenance.holds(clientForkId)) {
        return refuseFork('invalid_request', { retryable: false, error: 'turn_id_in_use', reasonCopy: TURN_ID_IN_USE_COPY })
      }

      const now = readNow()
      if (now === null) return refuseFork('fork_failed')

      const resolveWorkspace = deps.resolveForkWorkspace
      if (typeof resolveWorkspace !== 'function') return refuseFork('fork_workspace_unresolvable')
      let cwd: string | null = null
      try {
        // 6.62.0: may answer later (a Cursor IDE composer's folder is read from Cursor's own
        // store). Before the claim below, whose check and set stay one synchronous call.
        cwd = await resolveWorkspace(providerParam, threadIdParam)
      } catch (error) {
        console.error(`[agent-session-bindings] fork workspace resolve threw: ${error instanceof Error ? error.message : error}`)
        cwd = null
      }
      // Absolute, checked here as well as in the module. A relative path resolves
      // against the SERVER's cwd, so the copy would land in the wrong project while
      // every response looked correct.
      if (typeof cwd !== 'string' || cwd.length === 0 || !cwd.startsWith('/') || cwd.includes('\0')) {
        return refuseFork('fork_workspace_unresolvable')
      }

      // Check and set in ONE synchronous call (awaits above, the workspace read and the
      // files, come before it; nothing may sit between the check and the set). One fork
      // per source thread at a time: this route spawns a provider CLI, and without a claim
      // a client retry loop spawns one child per request with nothing bounding it.
      // A DISTINCT key namespace from the turn claim, so a fork can never block a
      // continuation or be blocked by one — `targetKey` is length-prefixed and
      // therefore unambiguous, and this prefix cannot collide with one.
      const forkKey = `fork:${targetKey(providerParam, threadIdParam)}`
      if (!guard.tryClaim(forkKey, forkKey)) {
        // The same id arriving twice while the first is still resolving its workspace: the
        // first holds the claim and has begun the job by now, so replay it.
        const raced = typeof clientForkId === 'string' ? forkJobs.get(clientForkId) : null
        if (raced && raced.source === forkSource) return replayForkJob(raced)
        return refuseFork('fork_in_progress')
      }
      claimedForkKey = forkKey

      // QA 6.99.27 (Skeptic W2): the files are kept with this fork only now that it holds the claim and every gate
      // has passed, before the job is recorded or anything is spawned. A file that went in the meantime refuses here.
      if (forkFiles.ids.length > 0) {
        const kept = await associateTurnAttachments(forkFiles.ids, `session-fork:${typeof clientForkId === 'string' ? clientForkId : mintId()}`, deps.turnAttachmentStore)
        if (!kept.ok) return refuseFork('invalid_request', { reasonCopy: TURN_ATTACHMENT_COPY[kept.code], attachmentError: kept.code })
      }

      if (typeof clientForkId === 'string') {
        // Recorded BEFORE the spawn and before the 202: a job the ledger cannot hold would
        // have an outcome nobody can read, so it does not start.
        const begun = forkJobs.begin({ clientForkId, source: forkSource, provider: providerParam }, now)
        if (begun.kind === 'existing') return replayForkJob(begun.row)
        if (begun.kind !== 'started') return refuseFork(begun.kind === 'conflict' ? 'invalid_request' : 'fork_failed')
        res.status(202).json({
          accepted: true,
          state: 'running',
          clientForkId,
          forked: null,
          forkRef: null,
          orphanPossible: false,
          retryable: false,
          reason: null,
          reasonCopy: FORK_RUNNING_COPY,
        })
        backgroundForkId = clientForkId
        console.log(`[agent-session-bindings] fork accepted provider=${providerParam} background=true`)
      }

      // G2 authority Tier 1: a fork is a turn too, ledgered. Its id is the client's fork id, or one
      // minted here; the target is the SOURCE thread (the copy's id is not known until it ran). The
      // hash covers the prompt as composed (words plus any files block). Never vouched (below).
      let forkPrompt = prompt
      if (deps.provenance) {
        // 6.99.29 (Codex audit of e4758a6): the record names the SOURCE session, never the fork child
        // that actually receives the words, and the child has no binding yet. Until a destination
        // binding exists, a forked turn is recorded UNVERIFIED for the child: no footer, ever.
        // 6.99.31: a signed web fork is judged too, so its record says why (always fork_destination_unbound).
        const forkTurnId = typeof clientForkId === 'string' ? clientForkId : `fork-${randomBytes(12).toString('hex')}`
        const forkVerdict = deps.provenance.acceptWebKey(unvouched(deps.provenance.originOf(req), 'fork_destination_unbound'), { provider: providerParam, sessionId: null, turnId: forkTurnId, words: prompt, attachments: [], fork: true })
        forkPrompt = deps.provenance.footed(prompt, forkTurnId, forkVerdict, providerParam)
        deps.provenance.record({ turnId: forkTurnId, prompt, verdict: forkVerdict, provider: providerParam, sessionId: threadIdParam, via: 'fork', fork: true })
      }

      let raw: unknown
      try {
        raw = await fork({
          provider: providerParam,
          nativeThreadId: threadIdParam,
          prompt: forkPrompt,
          cwd,
          // Text-only, same as the attached path. A fork runs a real model turn
          // against a workspace the user did not hand us explicitly.
          policy: 'read_only',
        })
      } catch (error) {
        console.error(`[agent-session-bindings] fork threw: ${error instanceof Error ? error.message : error}`)
        // A throw from an unknown point cannot prove no child ran.
        return refuseFork('fork_orphan_possible', { orphanPossible: true })
      }

      // Key lanes: fork-thread refused a keyed source before any spawn (P3). The exact keyed 409.
      if (raw && typeof raw === 'object' && (raw as { ok?: unknown }).ok === false && (raw as { reason?: unknown }).reason === 'keyed_session') {
        return refuseFork('keyed_session', { ...KEYED_SESSION_REFUSAL, retryable: false })
      }
      const outcome = classifyFork(raw, threadIdParam)
      {
        // 6.62.1: one line per attempt. On 2026-10-05 a fork's real cause existed only
        // in the copy's transcript; nothing reached the server log. Enums and numbers
        // only: no prompt, no provider text, no thread id.
        const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
        console.log(`[agent-session-bindings] fork outcome provider=${providerParam} outcome=${outcome.kind} cause=${forkProviderFailure(r.detail) ?? 'none'} exit=${typeof r.exitCode === 'number' && Number.isFinite(r.exitCode) ? r.exitCode : 'none'} ms=${typeof r.durationMs === 'number' && Number.isFinite(r.durationMs) ? r.durationMs : 'unknown'}`)
      }

      if (outcome.kind === 'mutated') {
        // The original moved. Loudest outcome in the feature, and not retryable:
        // the user needs to look at their own thread before anything else touches it.
        return refuseFork('fork_source_mutated', { orphanPossible: true, retryable: false })
      }
      if (outcome.kind === 'turn_failed') {
        // The copy exists and Control can open it (the helper resolves the digest to the
        // local transcript). Not an orphan, and not retryable: another try copies again.
        const copyRef = forkRefs.remember(providerParam, outcome.newNativeThreadId, now)
        return refuseFork(forkFailureReason(outcome.cause, 'fork_turn_failed'), {
          forkRef: copyRef, turnFailed: true, failureClass: outcome.cause, orphanPossible: false, retryable: false,
        })
      }
      if (outcome.kind === 'orphan_possible') {
        const cause = outcome.cause ?? null
        return refuseFork(forkFailureReason(cause, 'fork_orphan_possible'), {
          orphanPossible: true, failureClass: cause, retryable: cause === null,
        })
      }
      if (outcome.kind === 'failed') return refuseFork('fork_failed')

      // Digest, not the id. The native thread id never crosses this boundary, for
      // a fresh fork exactly as for an existing thread.
      const forkRef = forkRefs.remember(providerParam, outcome.newNativeThreadId, now)

      answer(201, {
        forked: true,
        reason: null,
        reasonCopy: outcome.integrity === 'verified_unchanged' ? FORKED_COPY : FORKED_COPY_UNVERIFIED,
        forkRef,
        // Reported, never assumed. `unverified` means COS could not read the
        // original at both ends — which is not the same as, and must never be
        // rendered as, "confirmed untouched".
        sourceIntegrity: outcome.integrity,
        orphanPossible: false,
      })
    } catch (error) {
      console.error(`[agent-session-bindings] fork route failed: ${error instanceof Error ? error.message : error}`)
      // A bug in this handler cannot prove whether a child ran, so it reports the
      // cautious outcome rather than a clean failure.
      refuseFork('fork_orphan_possible', { orphanPossible: true })
    } finally {
      if (claimedForkKey !== null) guard.release(claimedForkKey, claimedForkKey)
      // A background job must never be left `running` by a path that forgot to answer:
      // its caller would poll a fork that can no longer finish. Cautious outcome only.
      if (backgroundForkId !== null && forkJobs.get(backgroundForkId)?.state === 'running') {
        console.error('[agent-session-bindings] background fork ended without an outcome; recorded as orphan-possible')
        forkJobs.settle(backgroundForkId, refusalStatus('fork_orphan_possible'), {
          forked: false, forkRef: null, sourceIntegrity: null, orphanPossible: true, retryable: false,
          reason: 'fork_orphan_possible', reasonCopy: writeReasonCopy('fork_orphan_possible'),
        }, readNow() ?? Date.now())
      }
    }
  })

  // ----------------------------------------------------- background fork status
  //
  // 6.63.0: the outcome of a fork started with a `clientForkId`. Its own path segment
  // (`/agent-session-forks`), so it can never be read as `/agent-sessions/:provider/:threadId`.
  // UNGATED, like the fork route it reports on.
  router.get('/agent-session-forks/:clientForkId', (req, res) => {
    res.set('Cache-Control', 'private, no-store')
    const clientForkId = String(req.params.clientForkId ?? '')
    if (!CLIENT_FORK_ID_RE.test(clientForkId)) {
      res.status(400).json({ state: 'invalid_request', reasonCopy: FORK_JOB_UNKNOWN_COPY })
      return
    }
    const row = forkJobs.get(clientForkId)
    if (row === null) {
      // Not "failed": an older server, a dropped row or an id never admitted all read this way,
      // and any of them may have a copy.
      res.status(404).json({ state: 'unknown', clientForkId, reasonCopy: FORK_JOB_UNKNOWN_COPY })
      return
    }
    const projected = projectForkJob(row)
    res.status(projected.status).json(projected.body)
  })

  // ----------------------------------------------------------------- turns
  if (attachEnabled) router.post('/agent-sessions/bindings/:bindingId/turns', async (req, res) => {
    res.set('Cache-Control', 'private, no-store')

    const turnId = mintId()
    // 6.49.1: where a turn's time goes, BEFORE the client's clock runs out. Miles's
    // first three sends on 2026-09-16 read "lost track" on the lens with no server-side
    // trace at all; this line is the trace. One `[turn timing]` per request at every
    // exit that ANSWERS the client (the refusals and the live 200 through `respond`,
    // the ledger replay and the 202 at their own `res.status` calls), with the stage
    // ms and the first-byte-to-answer total, so a slow gate, a slow head read, a slow
    // live hop and a request that never arrived are four different lines rather than
    // one absence. Never the prompt.
    const stageClock = process.hrtime.bigint()
    const stages: string[] = []
    let lastStage = stageClock
    const stage = (name: string): void => {
      const now = process.hrtime.bigint()
      stages.push(`${name}=${Number((now - lastStage) / 1_000_000n)}ms`)
      lastStage = now
    }
    // X1 (7.0.36): WHEN, on which binding, from which client key, and whether it named a turn-end ask. On 2026-11-13
    // about 40 refusals in four minutes could not be traced to a page or a tap because this line carried none of these.
    // Ids only, never the prompt.
    const turnAt = new Date().toISOString()
    const turnBindingId = String(req.params.bindingId ?? '').slice(0, 64)
    const rawBody = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>
    const turnClientKey = typeof rawBody.clientTurnId === 'string' ? rawBody.clientTurnId.slice(0, 64) : '-'
    const turnNamedAsk = typeof rawBody.turnEndAskId === 'string' ? 'named' : 'none'
    const turnTiming = (outcome: string): string =>
      `[agent-session-bindings] turn timing turnId=${turnId} outcome=${outcome} total=${Number((process.hrtime.bigint() - stageClock) / 1_000_000n)}ms ${stages.join(' ')} at=${turnAt} bindingId=${turnBindingId} clientTurnId=${turnClientKey} turnEndAsk=${turnNamedAsk}`
    /** The target we hold a claim on, released in the finally. */
    let claimedKey: string | null = null
    /** 6.53.0: this turn's cancel. Registered in `inFlight` at the claim, deleted in the finally. */
    const cancelController = new AbortController()
    // Hoisted so the CATCH site can fence with evidence. `binding` and `head` are
    // both declared inside the try, so neither is in scope where the route-error
    // fence is set — without these it would store a fence it can say nothing about.
    let fenceProvider = ''
    let preTurnHeadDigest: string | null = null
    /** Children the adapter reported, released in the finally. */
    // PAIRS, not bare pids. A pid alone cannot be told apart from a recycled one,
    // and `startMs` is measured in the onSpawn closure and was previously discarded.
    const recordedPids: Array<{ pid: number; startMs: number }> = []
    // Hoisted so BOTH fence sites can record what the adapter actually reported.
    // `result` is scoped inside the try; the ambiguous site sits after the catch.
    // NARROW ON PURPOSE. `Partial<FenceEvidence>` would permit provider/headBefore/
    // turnId/bindingId/now, and the spread sits AFTER them at both fence sites — so
    // a future field could silently overwrite the fence's identity. The adapter
    // result literally carries a `provider`, which would write null and fail
    // `isFenceRecord` on the next read, silently un-enforcing the fence.
    let adapterEvidence: Partial<Pick<FenceEvidence,
      'adapterReason' | 'adapterDetail' | 'exitCode' | 'childReaped' | 'stderrClass' | 'durationMs'>> = {}
    let pinnedBindingId: string | null = null
    let requestNow = 0
    /**
     * Has the adapter been ENTERED? Everything after this point is ambiguous on
     * a throw; everything before it is provably undelivered.
     */
    let deliveryAttempted = false
    /** Client idempotency key and its binding. Null until the body is validated. */
    let clientTurnId: string | null = null
    let ledgerBindingId: string | null = null
    /**
     * Has the 202 already gone out, leaving the ledger as the ONLY way to report
     * what happened?
     *
     * A provider turn runs for minutes — up to a 21 minute default — and the phone
     * cannot hold a request open across that: iOS suspends the WebView the moment
     * it is backgrounded. So every gate below runs synchronously, and delivery
     * alone is backgrounded once the last gate passes.
     */
    let queued = false
    /**
     * 6.78.0 (COS_QUEUE_RECONCILE): the attempt journal. Opened with the pin (same commit),
     * settled with the unpin. Where the turn MAY have gone: `proven` once a hop showed it
     * arrived; `liveMay` / `spawnMay` once a hop that could have written was entered and did
     * not prove nothing reached. `not_sent` only when every hop entered said nothing did.
     */
    let attemptOpened = false
    let proven = false
    let liveMay = false
    let spawnMay = false
    const attemptExit = (): 'sent' | 'not_sent' | 'unknown' => (proven ? 'sent' : liveMay || spawnMay ? 'unknown' : 'not_sent')

    const respond = (status: number, payload: Record<string, unknown>): void => {
      // X1 (7.0.36, lead 00:58): the first-answer mark learns this turn's outcome. A proven delivery is `delivered`; an
      // outcome that may have landed stays `unconfirmed`, so a second answer is told so, never "already answered".
      if (answeredAskKey !== null && payload.deliveryState === 'delivered') {
        const mark = answeredAsks.get(answeredAskKey)
        if (mark) mark.state = 'delivered'
      }
      if (!res.headersSent) {
        res.status(status).json(payload)
        const outcome = typeof payload.outcome === 'string' ? payload.outcome : String(status)
        const reason = typeof payload.reason === 'string' ? `/${payload.reason}` : ''
        const via = typeof payload.via === 'string' ? `/${payload.via}` : ''
        console.log(turnTiming(`${outcome}${reason}${via}`))
      }
      // Remembered ONLY when the prompt may have reached the provider. A
      // pre-delivery refusal (stale epoch, malformed body, busy target) must stay
      // re-evaluatable: the binding may be fine by the time the client retries, and
      // replaying a stale "no" would be its own bug.
      //
      // `completed` and `ambiguous` are the two that must never run twice. Measured
      // 2026-08-16: two byte-identical POSTs both returned completed and the user's
      // real transcript ended up with two copies of the turn.
      // Once queued, the ledger is the ONLY reporting channel — the 202 is long
      // gone. A post-202 refusal that recorded nothing would leave the status route
      // answering `pending` forever, which reads to the user as a turn still
      // running when it was actually refused minutes ago. Pre-202 refusals keep the
      // old semantics deliberately: they stay re-evaluatable, because the binding
      // may well be fine by the time the client retries.
      const outcome = payload.outcome
      const terminal = outcome === 'completed' || outcome === 'ambiguous' || (queued && outcome === 'refused')
      if (clientTurnId !== null && ledgerBindingId !== null && terminal) {
        try {
          deps.bindings.recordTurn?.(ledgerBindingId, clientTurnId, { ...payload, status }, readNow() ?? requestNow)
        } catch (error) {
          // A ledger failure must not turn a delivered turn into an error response.
          // The cost is a lost idempotency record, never a lost turn.
          console.error(`[agent-session-bindings] turn ledger write failed: ${error instanceof Error ? error.message : error}`)
        }
      }
    }
    /** X1 (7.0.36): the ask this turn answered, marked in `answeredAsks`; unmarked if the turn is refused. */
    let answeredAskKey: string | null = null
    const refuseTurn = (reason: WriteRefusal, extra: Record<string, unknown> = {}): void => {
      // Q1 (00:5x): forgotten only when the refusal says nothing reached the session. A refusal whose delivery is
      // unknown or cancelled (live_unverified, turn_cancelled, a fence) may have landed, so the mark stays and a second
      // surface's answer is told "answered" rather than sent too.
      if (answeredAskKey !== null && (extra.deliveryState ?? 'not_delivered') === 'not_delivered') { answeredAsks.delete(answeredAskKey); answeredAskKey = null }
      respond(refusalStatus(reason), {
        turnId,
        outcome: 'refused',
        // Every refusal below is reached BEFORE the adapter is entered, so this
        // default is a statement of fact, not an optimistic guess. The two paths
        // that cannot say it — the ambiguous outcome and the fence — override it.
        deliveryState: 'not_delivered',
        retryable: true,
        changed: false,
        revision: null,
        reason,
        reasonCopy: writeReasonCopy(reason),
        ...extra,
      })
    }
    const reportAmbiguous = (): void => {
      respond(refusalStatus('delivery_ambiguous'), {
        turnId,
        outcome: 'ambiguous',
        // The whole point. "I did not see it land" is not "it did not land", so a
        // client must never read this as a failure it may retry.
        deliveryState: 'unknown',
        retryable: false,
        changed: false,
        revision: null,
        reason: 'delivery_ambiguous',
        reasonCopy: writeReasonCopy('delivery_ambiguous'),
      })
    }

    try {
      if (!canDetect) return refuseTurn('detector_unavailable')
      if (!canWriteBindings) return refuseTurn('binding_registry_unwired')
      const deliver = deps.deliverAttachedTurn
      if (typeof deliver !== 'function') return refuseTurn('adapter_unwired')
      if (typeof deps.nativeHead !== 'function') return refuseTurn('native_head_unavailable')
      if (typeof ownership?.record !== 'function' || typeof ownership?.release !== 'function') {
        // Without the ledger a spawned child cannot be recognised as ours, so the
        // next occupancy check reads it as a live foreign owner and the thread
        // locks itself out. Refusing beats delivering a turn that poisons the next.
        return refuseTurn('adapter_unwired')
      }

      const now = readNow()
      if (now === null) return refuseTurn('binding_registry_unavailable')
      requestNow = now

      let available: boolean
      try {
        available = deps.bindings.available() === true
      } catch (error) {
        console.error(`[agent-session-bindings] availability threw: ${error instanceof Error ? error.message : error}`)
        return refuseTurn('binding_registry_unavailable')
      }
      if (!available) return refuseTurn('binding_registry_degraded')

      const bindingId = String(req.params.bindingId ?? '')
      // A malformed id names no binding. Answered as `unknown_binding` rather than
      // a distinct shape so a prober cannot tell "wrong format" from "no such
      // lease".
      if (!BINDING_ID_RE.test(bindingId)) return refuseTurn('unknown_binding')

      const body = plainBody(req)
      // Covers the case where no JSON parser ran at all: an unparsed body is not
      // an empty one, and must not fall through as a turn with no claims to check.
      if (body === null) return refuseTurn('invalid_request')

      const words = body.prompt
      if (typeof words !== 'string' || words.trim().length === 0 || words.length > maxPromptChars) {
        return refuseTurn('invalid_request')
      }
      // 11/07: files with the turn, as media-store ids. Absent is the old turn; a bad list refuses it whole.
      const attachIds = parseTurnAttachmentIds(body.attachmentIds)
      if (!attachIds.ok) return refuseTurn('invalid_request')
      const epoch = body.epoch
      if (!Number.isInteger(epoch) || (epoch as number) < 1) return refuseTurn('invalid_request')
      const claimedTargetKey = body.targetKey
      if (typeof claimedTargetKey !== 'string' || claimedTargetKey.length === 0 || claimedTargetKey.length > 512) {
        return refuseTurn('invalid_request')
      }
      const acknowledged = body.acknowledgedRevision
      if (acknowledged !== undefined && acknowledged !== null && !isOpaque(acknowledged)) {
        return refuseTurn('invalid_request')
      }
      // X1 (7.0.36): the ask a turn-end answer is addressed to. Absent on every older client and on typed messages.
      const namedAsk = body.turnEndAskId
      if (namedAsk !== undefined && namedAsk !== null && (typeof namedAsk !== 'string' || !TURN_END_ASK_ID_RE.test(namedAsk))) {
        return refuseTurn('invalid_request')
      }
      // X1 (7.0.38): Control Web's Send anyway tap marks itself (`turnEndSendAnyway: true`), for the queue's door. It is
      // never an answer to a named ask: the two together are a client defect, refused rather than guessed at.
      const sendAnyway = body.turnEndSendAnyway
      if (sendAnyway !== undefined && sendAnyway !== null && sendAnyway !== true) return refuseTurn('invalid_request')
      if (sendAnyway === true && namedAsk !== undefined && namedAsk !== null) return refuseTurn('invalid_request')
      const boundTo = body.boundTo
      if (boundTo !== undefined && boundTo !== null && !isOpaque(boundTo)) return refuseTurn('invalid_request')

      // REQUIRED, not optional. A turn with no idempotency key cannot be made safe:
      // the client cannot tell "delivered but the 200 was lost" from "never
      // arrived", so it will retry, and without a key the server cannot tell that
      // retry from a new turn. Required rather than defaulted because there are no
      // existing callers to break - the feature ships dark.
      const submitted = body.clientTurnId
      if (typeof submitted !== 'string' || !CLIENT_TURN_ID_RE.test(submitted)) {
        return refuseTurn('invalid_request')
      }
      clientTurnId = submitted
      ledgerBindingId = bindingId

      // REPLAY, before any occupancy check, head read, or spawn: if this exact turn
      // already reached a terminal state, hand back what it actually did.
      const already = deps.bindings.findTurn?.(bindingId, clientTurnId) ?? null
      if (already !== null && already.result && typeof already.result === 'object') {
        const { status, ...rest } = already.result as Record<string, unknown>
        if (!res.headersSent) {
          res.status(typeof status === 'number' ? status : 200).json({ ...rest, replayed: true })
          console.log(turnTiming(`replayed/${typeof rest.outcome === 'string' ? rest.outcome : String(status)}`))
        }
        return
      }

      // 11/07: the files' paths on this Mac go under the words HERE, after the ledger replay (a replayed turn sends
      // nothing) and before the receipt (which matches the transcript against what was actually sent). Without files
      // the prompt is the words, untouched. A file that cannot be read refuses the turn before anything is sent. The
      // files are kept with the turn only after the claim and the gates (before the pin, below; QA 6.99.27).
      const composed = await composeTurnPrompt(words, attachIds.ids, {
        maxChars: maxPromptChars,
        ...(deps.turnAttachmentStore ? { store: deps.turnAttachmentStore } : {}),
      })
      if (!composed.ok) {
        return refuseTurn('invalid_request', { reasonCopy: TURN_ATTACHMENT_COPY[composed.code], attachmentError: composed.code })
      }
      const prompt = composed.prompt
      // G2 authority Tier 1 (QA 6.99.29): only the server writes a verify footer. Words (or a file
      // name) carrying anything footer-shaped are refused here, before any gate, claim or hop.
      if (deps.provenance && hasFooterShapedLine(prompt)) {
        return refuseTurn('invalid_request', { retryable: false, error: 'footer_line_refused', reasonCopy: FOOTER_LINE_REFUSED_COPY })
      }

      // G2 authority Tier 1 (6.99.29 port, with web origin): who said this, and the exact text the
      // session will see. A turn the queue drains re-enters over loopback with a single-use carry
      // token naming the origin captured when it was parked (bound to the WORDS it parked, before
      // any files block); anything else is judged by its own socket, its token and its cookie.
      // `prompt` stays the unfooted text: the receipts, the turn ledger and the queue evidence
      // compare against it, and the transcript readers take the footer off before they compare.
      const provenance = deps.provenance
      let turnVerdict: OriginVerdict | null = null
      let turnCarried = false
      /** The seal a vouched queued turn carries; checked against the files here and the binding below. */
      let turnSeal: QueueSeal | null = null
      if (provenance) {
        // A carry marks the queue's own drain of a parked turn: it carries the parked origin while
        // one is held (else none, and the hop is judged as the local call it is) and is the one
        // caller allowed to add to that turn's record.
        const carried = provenance.takeCarry(req.headers[TURN_CARRY_HEADER], clientTurnId, words)
        turnCarried = carried !== null
        turnVerdict = carried?.verdict ?? provenance.originOf(req)
        turnSeal = carried?.seal ?? null
      }
      // 6.99.29 (Codex audit of e4758a6): the queue file holds MUTABLE attachment ids, and the drain
      // composes them into the text this turn vouches for. A carried seal names the manifest (each id
      // with its content hash) the origin was given for; files that differ now refuse the turn.
      if (turnSeal !== null) {
        const files = attachIds.ids.length === 0 ? { ok: true as const, manifest: [] } : await turnAttachmentManifest(attachIds.ids, deps.turnAttachmentStore)
        if (!files.ok || attachmentsDigest(files.manifest) !== turnSeal.attachments) {
          console.warn(`[agent-session-bindings] queued turn seal mismatch (files) turnId=${turnId} clientTurnId=${clientTurnId}`)
          return refuseTurn('invalid_request', { retryable: false, error: 'queued_turn_tampered', reasonCopy: QUEUED_TURN_TAMPERED_COPY })
        }
      }
      // 6.99.31: a web turn carrying an enrolled phone key's envelope is judged once the binding names
      // the real target (below). Its files are read here (the only await): the envelope's ordered
      // manifest must equal them. Null: unreadable, so the turn is not vouched.
      let webKeyFiles: ReadonlyArray<{ id: string; sha256: string }> | null = []
      if (turnVerdict?.webKeyCandidate && attachIds.ids.length > 0) {
        const m = await turnAttachmentManifest(attachIds.ids, deps.turnAttachmentStore)
        webKeyFiles = m.ok ? m.manifest : null
      }
      /** Ledgered once the text did, or may have, reached a session. Hash of the text WITHOUT the footer. */
      const ledgerTurn = (via: string, provider: string, sessionId: string): void => {
        if (provenance && turnVerdict && clientTurnId !== null) provenance.record({ turnId: clientTurnId, prompt, verdict: turnVerdict, provider, sessionId, via: turnCarried ? `drain-${via}` : via, continues: turnCarried })
      }

      // 6.78.0: RECEIPTS, before any gate, claim, pin or hop. The ledger above is dropped
      // with its binding and records nothing for a pre-202 `live_unverified`; a crash after
      // the pin leaves no record at all. The receipt covers those (target-scoped attempt
      // journal, the queue's settled rows), so a phone that retries a key after a reconnect
      // or a restart can never put the same words in twice. A hit is replayed, never sent:
      // `delivered` as a completed turn, `unknown` as the ambiguous outcome every client
      // already treats as "do not send again".
      if (queueReconcileEnabled() && typeof deps.turnReceipt === 'function') {
        const owner = deps.bindings.get?.(bindingId) ?? null
        if (owner && isBindableProvider(owner.provider) && isValidNativeThreadId(owner.nativeThreadId)) {
          let receipt: TurnReceipt | null
          try {
            receipt = deps.turnReceipt(owner.provider, owner.nativeThreadId, clientTurnId, prompt)
          } catch (error) {
            // A receipt we could not read is not "never sent". Fail closed: unknown.
            console.error(`[agent-session-bindings] turn receipt read failed: ${error instanceof Error ? error.message : error}`)
            receipt = { kind: 'unknown', source: 'attempt' }
          }
          if (receipt !== null) {
            const delivered = receipt.kind === 'delivered'
            if (!res.headersSent) {
              res.status(delivered ? 200 : refusalStatus('delivery_ambiguous')).json({
                turnId,
                outcome: delivered ? 'completed' : 'ambiguous',
                deliveryState: delivered ? 'delivered' : 'unknown',
                retryable: false,
                changed: false,
                revision: null,
                reason: delivered ? null : 'delivery_ambiguous',
                reasonCopy: delivered ? TURN_SENT_COPY : writeReasonCopy('delivery_ambiguous'),
                replayed: true,
                receipt: receipt.source,
              })
              console.log(turnTiming(`receipt/${receipt.kind}/${receipt.source}`))
            }
            return
          }
        }
      }

      // The client-queued-prompt gate, used rather than reimplemented: it is the
      // one place that orders state before epoch before target, and a second
      // opinion here is how the store's own header says the two drifted apart.
      const gate = deps.bindings.checkQueuedPrompt!({ bindingId, epoch: epoch as number, targetKey: claimedTargetKey }, now)
      if (gate?.ok !== true) return refuseTurn(registryRefusal(gate?.reason))

      const binding = deps.bindings.get!(bindingId)
      if (binding) fenceProvider = binding.provider
      // Only `active` runs work. `staging` is the pre-commit state of the journaled
      // Chat handoff and must never execute against a Chat that can still roll back.
      const usable = assertUsable(binding ?? null, now)
      if (usable.ok !== true || !binding) return refuseTurn(registryRefusal(usable.reason ?? 'unknown_binding'))
      if (binding.targetKey !== claimedTargetKey) return refuseTurn('target_mismatch')
      if (binding.epoch !== epoch) return refuseTurn('stale_epoch')
      if (typeof boundTo === 'string' && boundTo !== opaqueRevision(boundToMarker(binding))) {
        return refuseTurn('target_mismatch')
      }
      if (!isBindableProvider(binding.provider) || !isValidNativeThreadId(binding.nativeThreadId)) {
        return refuseTurn('binding_unusable')
      }
      // G2 authority Tier 1 (QA 6.99.29): a turn id this server already holds a record for is never
      // reused for a different turn (it would overwrite that record: a denial of service on a
      // vouched turn). An identical retry is not reuse, and the queue's own drain (a carry) continues
      // its turn while that turn is still parked; never over a delivered record.
      // ...and the seal names the provider and thread it was parked for: a drain into any other
      // binding is refused, never delivered under the parked origin.
      if (turnSeal !== null && !sealMatches(turnSeal, { provider: binding.provider, threadId: binding.nativeThreadId, attachments: turnSeal.attachments })) {
        console.warn(`[agent-session-bindings] queued turn seal mismatch (target) turnId=${turnId} clientTurnId=${clientTurnId}`)
        return refuseTurn('invalid_request', { retryable: false, error: 'queued_turn_tampered', reasonCopy: QUEUED_TURN_TAMPERED_COPY })
      }
      // 6.99.31: the envelope against the binding's provider and native thread (the actual receiving
      // session), the exact words (before the files block) and the files. Synchronous: the nonce is
      // spent here, in the same tick as the reuse check below. No envelope: the verdict is unchanged.
      if (provenance && turnVerdict && turnVerdict.webKeyCandidate) {
        turnVerdict = provenance.acceptWebKey(turnVerdict, { provider: binding.provider, sessionId: binding.nativeThreadId, bindingId, turnId: clientTurnId, words, attachments: webKeyFiles })
      }
      if (provenance && turnVerdict && provenance.reusesTurnId(clientTurnId, { prompt, verdict: turnVerdict, provider: binding.provider, sessionId: binding.nativeThreadId }, { continues: turnCarried })) {
        return refuseTurn('invalid_request', { retryable: false, error: 'turn_id_in_use', reasonCopy: TURN_ID_IN_USE_COPY })
      }
      if (body.requirePasskey === true && (!turnCarried || !isWebKeyVerdict(turnVerdict))) return refuseTurn('invalid_request', { retryable: false, error: 'passkey_required' })
      // Footed HERE, once the binding names the harness the text goes into: the footer's verify
      // command carries that provider (Codex re-audit of 910eb90). Every delivery below uses this text.
      const deliveredPrompt = provenance && turnVerdict ? provenance.footed(prompt, clientTurnId, turnVerdict, binding.provider) : prompt

      const key = binding.targetKey
      const fenced = guard.fencedReason(key)
      if (fenced !== null) {
        console.warn(`[agent-session-bindings] fence hit route=turn provider=${binding.provider} target=${opaqueRevision(key)} turnId=${turnId}`)
        return refuseTurn(fenced, { retryable: false, deliveryState: 'unknown' })
      }

      // X1 (7.0.36): only a Claude turn in the contract's words, naming an ask, is judged against that ask.
      const namesAsk = typeof namedAsk === 'string' && binding.provider === 'claude' && isTurnEndAnswerPrompt(prompt) && typeof deps.openTurnEndAsk === 'function'
      // X1 (7.0.38, lead 07:20): the ask BEFORE the busy gates. A tap on a question that is no longer open (answered,
      // moved on, aged out) or whose first answer is still in flight is told so whether or not the session is working,
      // instead of the claim or the occupancy gate answering "busy" first. Read only: nothing delivered, no mark set,
      // nothing used up; the revision is read on this refusal path alone. An open ask goes on to the gates as before,
      // with no await added before the claim's check-and-set.
      if (namesAsk) {
        const early = judgeNamedAsk(binding.nativeThreadId, namedAsk as string)
        if (!early.open) {
          let earlyRevision: string | null = null
          try { earlyRevision = (await readHead(binding.provider, binding.nativeThreadId))?.digest ?? null } catch { earlyRevision = null }
          return refuseTurn('turn_end_ask_moved', { changed: true, revision: earlyRevision, ...early.refusal })
        }
      }

      // Check-and-set in ONE synchronous call. Awaits come before it (the files above,
      // QA 6.99.27) and after it, never between the check and the set: with an await
      // between them, two turns admitted in the same tick both see a free target and
      // both deliver.
      if (!guard.tryClaim(key, turnId)) return refuseTurn('native_turn_in_progress')
      claimedKey = key
      // 6.53.0: cancellable from here, with the claim. Same key, same lifetime.
      inFlight.set(key, { turnId, bindingId, clientTurnId, controller: cancelController, startedAt: now, cancellable: true, latched: null })

      // Plan 4.3 step 6. The attach-time verdict is minutes old by now; a desktop
      // session started in the gap is exactly the residual risk option B leaves
      // open, and it is terminal here rather than a warning because COS has no
      // cross-process lock that could fence a live desktop writer.
      const detected = routeOccupancy(binding.provider, binding.nativeThreadId)
      const verdict = projectAttachability(detected)
      stage('gate')
      if (!verdict.attachable) return refuseTurn(verdict.reason ?? 'probe_failed')
      // 6.51.0: the SAME verdict says whether a live process that is not ours holds the
      // thread. Only the declared idle-holder exemption (or, 6.62.0, the busy Codex hop)
      // can carry one on an attachable verdict (`projectAttachability` refuses anything
      // else), so this is that fact.
      const busyCodexHop = detected.busyHolder === true
      const foreignHolder = (detected.idleHolder === true || busyCodexHop)
        && Array.isArray(detected.owners)
        && detected.owners.some(owner => owner?.selfOwned !== true)

      const head = await readHead(binding.provider, binding.nativeThreadId)
      stage('head')
      if (head === null) return refuseTurn('native_head_unavailable')
      preTurnHeadDigest = head.digest

      // The attach baseline, advanced by each completed turn and by each explicit
      // Continue Anyway. Without the advance the SECOND turn on a binding always
      // reads as diverged, because the first turn is what moved the head.
      const baseline = guard.acknowledgedHead(bindingId) ?? binding.nativeHeadAtAttach
      if (typeof baseline !== 'string' || baseline.length === 0) return refuseTurn('native_head_unavailable')

      // X1 (7.0.36): a turn-end answer is addressed to its ask, not to a log revision. The session's own turn that
      // ended by asking always moves the head past the binding's baseline (a COS delivery is an isMeta row the head
      // does not see), so the head check alone refused every such answer on a binding older than the ask (the three
      // refusals of 2026-11-13). The tracker clears an ask the moment the session takes a new prompt or starts tool
      // work after its Stop, so "this ask is still open" is exactly "nothing new happened since it asked". Open: the
      // head check is waived for this turn below. Not open: refused, with what the session asks now, if anything,
      // and the revision a quoted send carries. Only a Claude turn in the contract's words, naming an ask, takes it.
      let answersOpenAsk = false
      if (namesAsk) {
        const verdict = judgeNamedAsk(binding.nativeThreadId, namedAsk as string)
        if (verdict.open) {
          const askKey = verdict.askKey
          answersOpenAsk = true
          answeredAsks.set(askKey, { at: Date.now(), by: turnAskAnswerSurface(prompt, true), state: 'unconfirmed' })
          while (answeredAsks.size > ANSWERED_ASKS_MAX) {
            const oldest = answeredAsks.keys().next()
            if (oldest.done) break
            answeredAsks.delete(oldest.value)
          }
          answeredAskKey = askKey
        } else {
          return refuseTurn('turn_end_ask_moved', {
            changed: true,
            revision: head.digest,
            ...verdict.refusal,
          })
        }
      }
      if (head.digest !== baseline && busyCodexHop) {
        // 6.62.0 (plan 3.6): a busy thread moves while it works; that is what busy means.
        // The hop puts the turn into the app's own queue, which runs it after the current
        // turn, the same "append to whatever the thread is when it frees" the COS queue's
        // watermark exemption already grants a parked turn. Recorded, so the next
        // interactive turn compares against this head.
        console.log(`[agent-session-bindings] busy codex hop acknowledges a moving head turnId=${turnId} bindingId=${bindingId}`)
        guard.acknowledgeHead(bindingId, head.digest)
      } else if (head.digest !== baseline) {
        // Only a changed/not-changed signal and a new opaque revision. No diff, no
        // content, no path — the client is told THAT it moved, never to what.
        if (acknowledged !== head.digest && !answersOpenAsk) {
          return refuseTurn('native_thread_changed', { changed: true, revision: head.digest })
        }
        if (answersOpenAsk) console.log(`[agent-session-bindings] turn-end answer to its open ask accepted past a moved head turnId=${turnId} bindingId=${bindingId}`)
        // Continue Anyway: a new admission carrying the acknowledged revision.
        // Recorded now rather than on completion, because the user acknowledged
        // this revision whatever the turn goes on to do.
        guard.acknowledgeHead(bindingId, head.digest)
      }

      // QA 6.99.27 (Skeptic W2): the files are kept with this turn only now, with the claim held and every gate
      // passed, and before the pin and any hop. A turn refused above keeps nothing past the 4 hour staged TTL.
      if (attachIds.ids.length > 0) {
        const kept = await associateTurnAttachments(attachIds.ids, `session-turn:${clientTurnId}`, deps.turnAttachmentStore)
        stage('files')
        if (!kept.ok) return refuseTurn('invalid_request', { reasonCopy: TURN_ATTACHMENT_COPY[kept.code], attachmentError: kept.code })
      }

      // A failed pin is FATAL, per the registry's own caller contract: an unpinned
      // binding can expire or be detached mid-turn, which defeats the lease.
      // 6.78.0: the pin names its client turn (COS_PIN_BOOT_REAP) and opens the attempt
      // (COS_QUEUE_RECONCILE) in its own commit: on disk before any frame or spawn below.
      const pinExtras: PinExtras = {
        ...(pinBootReapEnabled() ? { pinMeta: { clientTurnId } } : {}),
        ...(queueReconcileEnabled() ? { attempt: { clientTurnId, mode: 'turn' as const } } : {}),
      }
      const pinned = Object.keys(pinExtras).length > 0
        ? deps.bindings.pin!(bindingId, turnId, now, pinExtras)
        : deps.bindings.pin!(bindingId, turnId, now)
      stage('pin')
      if (!pinned?.binding) return refuseTurn(registryRefusal(pinned?.reason))
      pinnedBindingId = bindingId
      attemptOpened = pinExtras.attempt !== undefined

      // 6.53.0: a cancel that landed during the gate or the head read. Before the live hop,
      // which cannot be recalled once it writes into the open session. Nothing was sent;
      // not retryable, because the person asked for this turn to stop.
      if (cancelController.signal.aborted) {
        console.log(`[agent-session-bindings] turn cancelled before delivery provider=${binding.provider} turnId=${turnId} bindingId=${bindingId}`)
        return refuseTurn('turn_cancelled', { retryable: false })
      }

      // 6.49.0: LIVE FIRST. If the session's own process is running -- a Desktop tab,
      // a `claude` in iTerm, the same registry record either way -- the turn goes into
      // it and paints where the user left the window, instead of into a resume child
      // whose reply that window never shows. Before the 202 on purpose: a live delivery
      // is a `completed` turn (terminal, ledgered, replay-safe), and a frame that could
      // not be verified is a PRE-202 refusal, which the ledger does not record, so the
      // client's retry re-evaluates rather than replaying a stale "no". The gate above
      // still ran in full: this is the same admission, with a different last hop.
      //
      // The head is NOT acknowledged here. The session will move it when it answers,
      // on its own clock; the next interactive turn reads that as a change and asks,
      // which is the conservative side. Queued turns attach fresh and never notice.
      if (typeof deps.deliverLiveTurn === 'function' && binding.provider === 'claude') {
        const liveEntry = inFlight.get(key)
        if (liveEntry?.turnId === turnId) liveEntry.cancellable = false
        /** 6.53.3: a cancel latched onto THIS turn while the hop was in flight (review A6). */
        const latchedHere = (): InFlightTurn | null => (liveEntry?.turnId === turnId && liveEntry.latched !== null ? liveEntry : null)
        const handOffAt = Date.now()
        let live: { ok: boolean; reason: string; verifiedBy?: string | null; pid?: number | null } | null = null
        try {
          live = await deps.deliverLiveTurn({
            provider: binding.provider,
            sessionId: binding.nativeThreadId,
            prompt: deliveredPrompt,
            verifyTimeoutMs: LIVE_VERIFY_BUDGET_MS,
            clientTurnId,
          })
        } catch (error) {
          // A throw is a bug in the transport, not a fact about the session; the
          // spawn path is the answer to both.
          console.error(`[agent-session-bindings] live delivery threw: ${error instanceof Error ? error.message : error}`)
          live = null
        }
        stage(`live(${live?.reason ?? 'threw'})`)
        // 6.78.0: a throw is a transport bug, not proof the frame never left.
        if (live === null) liveMay = true
        if (live?.ok) {
          proven = true
          // 6.53.3: delivered, so the turn runs in the open session now, and what stops it
          // there is the desk halt marker. The turn itself WAS delivered and says so.
          const latched = latchedHere()
          if (latched) settleLatchedCancel(latched, binding.provider, binding.nativeThreadId, 'reached', { prompt, sentAt: handOffAt })
          console.log(`[agent-session-bindings] turn delivered live provider=${binding.provider} turnId=${turnId} bindingId=${bindingId} verifiedBy=${live.verifiedBy ?? 'unknown'} pid=${live.pid ?? 'null'}`)
          ledgerTurn('live', binding.provider, binding.nativeThreadId)
          respond(200, {
            turnId,
            outcome: 'completed',
            deliveryState: 'delivered',
            via: 'live',
            retryable: false,
            changed: false,
            revision: null,
            reason: null,
            reasonCopy: TURN_SENT_LIVE_COPY,
          })
          return
        }
        if (live && (live.reason === 'unverified' || live.reason === 'write_failed')) {
          liveMay = true
          // 6.53.3: something MAY be in the session and the person asked for it to stop: arm
          // the marker as for a landed turn, and settle this turn as cancelled, never as a
          // retryable hold that the queue would send again after the cancel's two minutes.
          // The text MAY be in the session, footer and all: a record, so a verify finds it.
          ledgerTurn('live-unverified', binding.provider, binding.nativeThreadId)
          const latched = latchedHere()
          if (latched) {
            settleLatchedCancel(latched, binding.provider, binding.nativeThreadId, 'maybe', { prompt, sentAt: handOffAt })
            return refuseTurn('turn_cancelled', { retryable: false, deliveryState: 'unknown' })
          }
          // Something may be in the session. Hold, never spawn over it.
          return refuseTurn('live_unverified', { retryable: true, deliveryState: 'unknown' })
        }
        // Every remaining result is documented as "nothing reached a session".
        // 6.53.3: with a cancel latched on the way, that is the whole turn: cancelled, no
        // spawn. Until 6.53.2 the refused cancel was forgotten here and the child ran.
        const latched = latchedHere()
        if (latched) {
          settleLatchedCancel(latched, binding.provider, binding.nativeThreadId, 'none', { prompt, sentAt: handOffAt })
          console.log(`[agent-session-bindings] turn cancelled during live hand-off provider=${binding.provider} turnId=${turnId} bindingId=${bindingId} hop=${live?.reason ?? 'threw'}`)
          return refuseTurn('turn_cancelled', { retryable: false })
        }
        // The abortable child path is safe to expose again before it starts.
        if (liveEntry?.turnId === turnId) liveEntry.cancellable = true
        // disabled / not_claude / no_record / protocol_unsupported / connect_failed /
        // suspect_expired: nothing reached a session. Spawn as always.
      }

      // 6.51.0: CODEX, WHEN THE CODEX APP HOLDS THE THREAD. Its app-server keeps the
      // writer lock for as long as the thread is open, so the resume child below cannot
      // run (it exits on "already has an active writer" after the prompt is written, and
      // that fence is what August's two Codex Continues left behind). `codex queue`
      // hands the turn to that app-server's own queue instead: it runs at the end of the
      // current turn, or within seconds if the thread is idle (canary in
      // `codex-live-queue.ts`). A thread nobody holds never gets here.
      if (binding.provider === 'codex' && foreignHolder && typeof deps.deliverCodexLiveTurn === 'function') {
        const liveEntry = inFlight.get(key)
        if (liveEntry?.turnId === turnId) liveEntry.cancellable = false
        /** 6.53.3: a cancel latched onto THIS turn while the hop was in flight (review A6). */
        const latchedHere = (): InFlightTurn | null => (liveEntry?.turnId === turnId && liveEntry.latched !== null ? liveEntry : null)
        const handOffAt = Date.now()
        let live: { ok: boolean; reason: string; verifiedBy?: string | null; queuedId?: string | null } | null = null
        try {
          live = await deps.deliverCodexLiveTurn({
            provider: binding.provider,
            sessionId: binding.nativeThreadId,
            prompt: deliveredPrompt,
            foreignHolder: true,
          })
        } catch (error) {
          console.error(`[agent-session-bindings] codex live delivery threw: ${error instanceof Error ? error.message : error}`)
          live = null
        }
        stage(`codex-live(${live?.reason ?? 'threw'})`)
        // 6.78.0: a row MAY be in the Codex app's queue after a throw or an unverified write.
        if (live === null || live.reason === 'unverified') liveMay = true
        if (live?.ok) {
          proven = true
          // 6.53.3: queued in the Codex app, which only the app can stop ("Stop it there").
          const latched = latchedHere()
          if (latched) settleLatchedCancel(latched, binding.provider, binding.nativeThreadId, 'reached', { prompt, sentAt: handOffAt, busy: busyCodexHop })
          ledgerTurn('codex-live', binding.provider, binding.nativeThreadId)
          console.log(`[agent-session-bindings] turn delivered live provider=codex turnId=${turnId} bindingId=${bindingId} verifiedBy=${live.verifiedBy ?? 'unknown'} queuedId=${live.queuedId ?? 'null'}`)
          respond(200, {
            turnId,
            outcome: 'completed',
            deliveryState: 'delivered',
            via: 'live',
            retryable: false,
            changed: false,
            revision: null,
            reason: null,
            reasonCopy: TURN_SENT_CODEX_QUEUE_COPY,
          })
          return
        }
        // 6.53.3: anything but a proven or possible queue row reached nothing; with a cancel
        // latched on the way that is the whole turn: cancelled, and no child.
        const codexLatched = latchedHere()
        if (codexLatched && live !== null && live.reason !== 'unverified') {
          settleLatchedCancel(codexLatched, binding.provider, binding.nativeThreadId, 'none', { prompt, sentAt: handOffAt, busy: busyCodexHop })
          console.log(`[agent-session-bindings] turn cancelled during live hand-off provider=codex turnId=${turnId} bindingId=${bindingId} hop=${live.reason}`)
          return refuseTurn('turn_cancelled', { retryable: false })
        }
        // 6.62.0 (plan 3.6): a BUSY thread never falls through to a child (the writer lock
        // is held, so the spawn would fail after the prompt and fence). Whatever reached no
        // queue row is the 6.61 answer instead: working, and queueable, so the COS queue
        // takes it. A row that MAY be queued is still the ambiguous fence below.
        if (busyCodexHop && live !== null && live.reason !== 'unverified') {
          console.log(`[agent-session-bindings] busy codex hop declined provider=codex turnId=${turnId} bindingId=${bindingId} hop=${live.reason}`)
          return refuseTurn('native_thread_working')
        }
        // The operator switched this off: nothing was queued, so the abortable
        // 6.50 child path is cancellable again before it starts.
        if (live?.reason === 'disabled' && liveEntry?.turnId === turnId) liveEntry.cancellable = true
        // The operator switched this off: the 6.50 path, unchanged, whatever it does.
        if (live?.reason !== 'disabled') {
          // A throw, a timeout, or a confirmation we could not read: a row MAY be in the
          // app's queue. Unlike the Claude hop, nothing can re-check that before a resend
          // (QA, 6.51.0), and a retryable answer would have the drainer insert the same
          // sentence at every turn end until the TTL. So it is what every other unproven
          // delivery is: ambiguous, ledgered (a replay answers the same), and fenced until
          // a person looks at the Codex app's queue and releases it.
          if (live === null || live.reason === 'unverified') {
            ledgerTurn('codex-live-unverified', binding.provider, binding.nativeThreadId)
            guard.fence(key, 'native_target_fenced', {
              provider: binding.provider,
              headBefore: head.digest,
              turnId,
              bindingId,
              now: Date.now(),
              adapterReason: 'codex_queue_unverified',
              fenceSite: 'ambiguous',
              spawns: [],
            })
            console.warn(`[agent-session-bindings] fence set site=codex_live provider=codex target=${opaqueRevision(key)} turnId=${turnId} bindingId=${bindingId} headBefore=${head.digest} adapterReason=codex_queue_unverified`)
            // 6.53.3: a row MAY be in the Codex app's queue; a latched cancel says where to stop it.
            if (codexLatched) settleLatchedCancel(codexLatched, binding.provider, binding.nativeThreadId, 'maybe', { prompt, sentAt: handOffAt, busy: busyCodexHop })
            return reportAmbiguous()
          }
          // Nothing was queued, and the child cannot run against a held thread. Not
          // retryable: a missing binary or a CLI that refused does not heal on a 20 s
          // sweep, and a retryable reason would have the queue drainer re-run it for the
          // whole TTL (`isRetryableDelivery` trusts the route's own verdict).
          return refuseTurn('codex_live_unavailable', { retryable: false })
        }
      }

      // THE QUEUE POINT. Every gate is now behind us — body, replay, queued-prompt,
      // lease, target, epoch, fence, claim, occupancy, head baseline, pin — so a
      // refusal still reaches the user immediately and precisely. Only the spawn is
      // backgrounded, because only the spawn takes minutes.
      //
      // Nothing below changes. `respond` already writes to the response only when
      // headers have not been sent, and to the ledger regardless, so each terminal
      // outcome now lands in the ledger and the status route serves it.
      queued = true
      res.status(202).json({
        turnId,
        outcome: 'queued',
        clientTurnId,
        bindingId,
        deliveryState: 'pending',
        retryable: false,
        changed: false,
        revision: null,
        reason: null,
        reasonCopy: TURN_QUEUED_COPY,
      })
      // The request's own timing line (6.49.1). `respond` cannot write it after this:
      // its `headersSent` guard is what keeps the ledger-only outcome below from
      // answering twice. QA found the two exits Miles actually hits (this 202 and the
      // replay above) were the two with no line.
      console.log(turnTiming('queued'))

      let delivery: Delivery
      deliveryAttempted = true
      spawnMay = true
      ledgerTurn('spawn', binding.provider, binding.nativeThreadId)
      try {
        const result = await deliver({
          turnId,
          bindingId,
          epoch: binding.epoch,
          provider: binding.provider,
          nativeThreadId: binding.nativeThreadId,
          workspaceFingerprint: binding.workspaceFingerprint,
          sourceFingerprint: binding.sourceFingerprint,
          expectedNativeHead: head.raw,
          prompt: deliveredPrompt,
          abortSignal: cancelController.signal,
          // 6.62.0 /qa (Q3): only a client that shows `continue_note` gets Cursor Run Everything.
          continueNoteAck: continueNoteAcknowledged(req.headers[CONTINUE_NOTE_HEADER]),
          onSpawn: (pid: number): boolean => {
            // THE SELF-RECURSION ORDER. The child registers itself against the id
            // we are targeting, so unless it is in the ledger the next occupancy
            // check reads our own process as a live foreign owner.
            let startMs: number | null = null
            try {
              // MEASURED, never `Date.now()`. The wall clock drifts up to 992 ms
              // against a 1500 ms tolerance, and a near-miss silently disables
              // self-identification instead of failing loudly.
              startMs = deps.probes.processStartMs(pid)
            } catch {
              startMs = null
            }
            if (typeof startMs !== 'number' || !Number.isFinite(startMs)) return false
            let outcome: string
            try {
              outcome = ownership.record(pid, startMs)
            } catch {
              return false
            }
            // The ledger reports WHY it refused. Anything but an accepted claim
            // means this child is unrecognisable to us, so the adapter must abort
            // before the prompt rather than deliver a turn that poisons the next
            // occupancy check.
            if (outcome !== 'recorded') return false
            recordedPids.push({ pid, startMs })
            // 6.78.0 (P7 S6): the pin names this child, so after a crash the thread waits for
            // THIS process to be gone, not only for the window. Never fails the turn.
            if (pinBootReapEnabled() && typeof deps.bindings.notePinChild === 'function') {
              try { deps.bindings.notePinChild(bindingId, turnId, { pid, startMs }) } catch { /* the window still bounds the pin */ }
            }
            return true
          },
        })
        // Read the adapter's OWN account before it goes out of scope. This is the
        // whole point of the evidence work: `classifyDelivery` collapses six distinct
        // failures into one word, and the difference between them is what decides
        // whether an automatic resolver could ever be safe. A 21-minute `timeout`
        // means the child ran tool calls; a `provider_exit_nonzero` with a code means
        // it exited on its own. Defensive reads — the adapter is injected in tests.
        // AN UNREADABLE RESULT RECORDS NOTHING, not zeroes. Reading `{}` and
        // deriving `exitCode: null, childReaped: false` states two facts about a
        // child nothing is known about, and writes them indistinguishably from a
        // confirmed-unreaped timeout — corrupting the one discriminator this
        // evidence exists to establish.
        const r = (result !== null && typeof result === 'object')
          ? result as Record<string, unknown>
          : null
        adapterEvidence = r === null ? {} : {
          adapterReason: typeof r.reason === 'string' ? r.reason : (r.ok === true ? 'ok' : undefined),
          adapterDetail: typeof r.detail === 'string' ? r.detail : null,
          exitCode: typeof r.exitCode === 'number' ? r.exitCode : null,
          // FROM THE ADAPTER, never derived from exitCode. A signal-killed child
          // reports `code === null`, so deriving it would report "never reaped" for
          // the dominant timeout shape — backwards for the decision this informs.
          childReaped: typeof r.reaped === 'boolean' ? r.reaped : undefined,
          stderrClass: typeof r.stderrClass === 'string' ? r.stderrClass : undefined,
          durationMs: typeof r.durationMs === 'number' ? r.durationMs : undefined,
        }
        delivery = classifyDelivery(result, cancelController.signal.aborted)
      } catch (error) {
        console.error(`[agent-session-bindings] adapter threw: ${error instanceof Error ? error.message : error}`)
        delivery = { kind: 'ambiguous' }
      }

      // 6.53.0: CANCELLED, BEFORE THE FENCE. An aborted child exits on a signal, which
      // without this branch is `ambiguous` and fences the thread (plan validation B2):
      // the person who pressed Cancel would find the thread they stopped locked until
      // someone releases a fence. A cancel is not an unknown. The turn is ledgered as
      // refused, `turn_cancelled`, not retryable, which every app since 6.9.4xx settles.
      if (delivery.kind === 'cancelled') {
        // The head moved if the child wrote anything before the stop. Acknowledge it the
        // way a completed turn does, so the next Continue on this binding is not refused
        // `native_thread_changed` for the run the person just cancelled.
        const reread = await readHead(binding.provider, binding.nativeThreadId)
        if (reread !== null) guard.acknowledgeHead(bindingId, reread.digest)
        console.log(`[agent-session-bindings] turn cancelled provider=${binding.provider} turnId=${turnId} bindingId=${bindingId} detail=${adapterEvidence.adapterDetail ?? 'none'} childReaped=${adapterEvidence.childReaped ?? 'unknown'} durationMs=${adapterEvidence.durationMs ?? 'unknown'} spawnCount=${recordedPids.length}`)
        return refuseTurn('turn_cancelled', { retryable: false, deliveryState: 'cancelled' })
      }

      // Key lanes: the adapter refused a keyed thread before any spawn (P3). The exact keyed 409.
      if (adapterEvidence.adapterReason === 'keyed_session') {
        spawnMay = false // refused before any spawn
        return refuseTurn('keyed_session', { ...KEYED_SESSION_REFUSAL, retryable: false })
      }

      if (delivery.kind === 'aborted') {
        // The adapter's own proof that the child never opened the session.
        spawnMay = false
        return refuseTurn('provider_never_opened')
      }

      if (delivery.kind === 'ambiguous') {
        // Plan 4.6: the reservation is HELD, not released. A hand-crafted next
        // admission — the client Retry button that mints a fresh generation and
        // clears every other fence — has to hit something server-side, and this is
        // it. The fence outlives the binding, so re-attaching does not open it.
        //
        // Fenced under its own reason, not this turn's: `delivery_ambiguous`
        // describes what happened to THIS request, while a later caller needs to
        // be told the thread is shut and why it must be inspected first.
        // ONE resolved value for the record AND the log. The previous release
        // fixed exactly this contradiction at the other fence site and this one
        // re-committed it: the record said `unreadable_result` while the log said
        // `unknown`, so an operator grepping for the sentinel found nothing.
        const recordedReason = adapterEvidence.adapterReason ?? 'unreadable_result'
        guard.fence(key, 'native_target_fenced', {
          provider: binding.provider,
          headBefore: head.digest,
          turnId,
          bindingId,
          now: Date.now(),
          ...adapterEvidence,
          // NEVER blank. An unreadable adapter result and "nobody recorded it" are
          // different facts and a missing field cannot tell them apart -- which is
          // the whole reason this evidence exists.
          adapterReason: recordedReason,
          fenceSite: 'ambiguous',
          spawns: [...recordedPids],
        })
        // A fence shuts a thread until a human acts, and until now it wrote NO log
        // line at either site — so a fenced thread was discoverable only by trying
        // to use it (the user, 2026-08-18). Never log `key`: it embeds the private
        // native thread id, which this router does not emit anywhere.
        console.warn(`[agent-session-bindings] fence set site=ambiguous provider=${binding.provider} target=${opaqueRevision(key)} turnId=${turnId} bindingId=${bindingId} headBefore=${head.digest} adapterReason=${recordedReason} detail=${adapterEvidence.adapterDetail ?? 'none'} exitCode=${adapterEvidence.exitCode ?? 'null'} childReaped=${adapterEvidence.childReaped ?? 'unknown'} stderrClass=${adapterEvidence.stderrClass ?? 'none'} durationMs=${adapterEvidence.durationMs ?? 'unknown'} spawnCount=${recordedPids.length}`)
        return reportAmbiguous()
      }

      let after = delivery.after === null ? null : opaqueRevision(delivery.after)
      if (after === null) {
        // Best effort. If it fails the baseline simply does not advance and the
        // next turn asks for an acknowledgement — conservative, never permissive.
        const reread = await readHead(binding.provider, binding.nativeThreadId)
        after = reread === null ? null : reread.digest
      }
      if (after !== null) guard.acknowledgeHead(bindingId, after)
      proven = true

      // Phase 4 owns Message persistence. Nothing about the prompt or the reply is
      // written, logged or echoed here; the terminal outcome is the whole result.
      respond(200, {
        turnId,
        outcome: 'completed',
        deliveryState: 'delivered',
        retryable: false,
        changed: false,
        revision: after,
        reason: null,
        reasonCopy: TURN_SENT_COPY,
      })
    } catch (error) {
      console.error(`[agent-session-bindings] turn failed: ${error instanceof Error ? error.message : error}`)
      if (deliveryAttempted) {
        // A bug in this route that happened AROUND a delivery is indistinguishable
        // from a delivery.
        if (claimedKey !== null) {
          guard.fence(claimedKey, 'native_target_fenced', {
            provider: fenceProvider,
            headBefore: preTurnHeadDigest,
            turnId,
            bindingId: null,
            now: Date.now(),
            // A bug in THIS route, not a provider outcome. Named rather than left
            // blank so a later reader can tell "the adapter reported nothing" apart
            // from "nobody recorded it". Any adapter evidence captured before the
            // throw is still carried.
            ...adapterEvidence,
            adapterReason: adapterEvidence.adapterReason ?? 'route_error',
            fenceSite: 'route_error',
            spawns: [...recordedPids],
          })
          // `head` is scoped to the try, so `preTurnHeadDigest` is hoisted to the
          // handler specifically to reach this site. It is null ONLY when the throw
          // happened before the head was read. An earlier version of this line
          // hardcoded `unavailable` and so contradicted the record it had just
          // written — an operator would read "no baseline" off a fence that has one.
          console.warn(`[agent-session-bindings] fence set site=route_error target=${opaqueRevision(claimedKey)} turnId=${turnId} headBefore=${preTurnHeadDigest ?? 'unavailable'} adapterReason=${adapterEvidence.adapterReason ?? 'route_error'} detail=${adapterEvidence.adapterDetail ?? 'none'} exitCode=${adapterEvidence.exitCode ?? 'null'} childReaped=${adapterEvidence.childReaped ?? 'unknown'} stderrClass=${adapterEvidence.stderrClass ?? 'none'} durationMs=${adapterEvidence.durationMs ?? 'unknown'} spawnCount=${recordedPids.length}`)
        }
        reportAmbiguous()
      } else {
        refuseTurn('turn_failed')
      }
    } finally {
      for (const { pid } of recordedPids) {
        try {
          ownership.release(pid)
        } catch (error) {
          console.error(`[agent-session-bindings] spawn release failed: ${error instanceof Error ? error.message : error}`)
        }
      }
      if (pinnedBindingId !== null) {
        try {
          // 6.78.0: the attempt's exit rides the release, in one commit.
          if (attemptOpened && clientTurnId !== null) {
            deps.bindings.unpin!(pinnedBindingId, turnId, readNow() ?? requestNow, { attemptExit: { clientTurnId, exit: attemptExit() } })
          } else {
            deps.bindings.unpin!(pinnedBindingId, turnId, readNow() ?? requestNow)
          }
        } catch (error) {
          console.error(`[agent-session-bindings] unpin failed: ${error instanceof Error ? error.message : error}`)
        }
      }
      // By turnId: only this turn's own entry, never a successor's.
      if (claimedKey !== null && inFlight.get(claimedKey)?.turnId === turnId) inFlight.delete(claimedKey)
      if (claimedKey !== null) guard.release(claimedKey, turnId)
    }
  })

  /**
   * What happened to a queued turn.
   *
   * Reads the durable turn ledger, which is the same record the replay path serves,
   * so a poll and a retry can never disagree about what a turn did.
   *
   * Gated with the write routes: this reports on attached turns, and an install
   * that cannot make them has nothing to report on.
   */
  if (attachEnabled) router.get('/agent-sessions/bindings/:bindingId/turns/:clientTurnId', (req, res) => {
    res.set('Cache-Control', 'private, no-store')

    const bindingId = String(req.params.bindingId ?? '')
    const clientTurnId = String(req.params.clientTurnId ?? '')
    if (!BINDING_ID_RE.test(bindingId) || !CLIENT_TURN_ID_RE.test(clientTurnId)) {
      res.status(400).json({ outcome: 'invalid_request', reasonCopy: TURN_UNKNOWN_COPY })
      return
    }

    let entry: { result?: unknown } | null = null
    try {
      entry = deps.bindings.findTurn?.(bindingId, clientTurnId) ?? null
    } catch (error) {
      console.error(`[agent-session-bindings] turn status read failed: ${error instanceof Error ? error.message : error}`)
      // A ledger read that THREW is not a turn that did not happen. Reporting
      // `unknown` here would invite the retry that double-posts.
      res.status(503).json({ outcome: 'unavailable', reasonCopy: TURN_PENDING_COPY })
      return
    }

    if (entry === null) {
      // Genuinely absent. Admitted-and-running is indistinguishable from
      // never-admitted in the ledger alone, so this stays 404 and the copy avoids
      // asserting either.
      res.status(404).json({ outcome: 'unknown', reasonCopy: TURN_UNKNOWN_COPY })
      return
    }

    const stored = entry.result && typeof entry.result === 'object'
      ? entry.result as Record<string, unknown>
      : null
    if (stored === null) {
      res.status(200).json({ outcome: 'pending', reasonCopy: TURN_PENDING_COPY })
      return
    }
    // `status` is the ledger's record of the ORIGINAL response code and must not
    // become this poll's status — a refused turn reported correctly is a successful
    // read.
    // Surfaced under its own name rather than dropped: the code the turn actually
    // produced is exactly what a caller that missed the 202's eventual outcome
    // needs in order to react the way it would have to the original response.
    const { status: recorded, ...rest } = stored
    res.status(200).json({
      ...rest,
      recordedStatus: typeof recorded === 'number' ? recorded : null,
      polled: true,
    })
  })

  return router
}
