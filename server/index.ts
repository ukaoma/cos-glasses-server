// Load env and claim the one server slot before any mutable module initializes.
import './bootstrap.js'

import express from 'express'
import cors from 'cors'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createServer as createHttpsServer } from 'node:https'
import { createServer as createHttpServer } from 'node:http'
import { readFileSync, existsSync } from 'node:fs'
import { networkInterfaces, homedir, hostname } from 'node:os'
import { join } from 'node:path'
import { execSync } from 'node:child_process'
import { randomBytes, randomUUID } from 'node:crypto'
import { healthRouter } from './routes/health.js'
import { createWebPushRouter, webPushEnabled, webPushProductionEnabled } from './routes/web-push.js'
import { markWebPushRoutesMounted } from './lib/web-push-mounted.js'
import { sendBannerPush } from './lib/web-push-sender.js'
import { WebPushStore } from './lib/web-push-store.js'
import { diagRouter } from './routes/diag.js'
import { createClientInstanceRouter, isMeetingChunkPost, pairedInstanceFrom } from './routes/client-instance.js'
import type { ClientInstanceOwner } from './lib/client-instance-claim.js'
import { G2TurnLedger, G2TurnProvenance, G2_TURN_LEDGER_FILE, type OriginRequest } from './lib/g2-turn-provenance.js'
import { createG2TurnsRouter } from './routes/g2-turns.js'
import { WebKeyActivation, registerWebKeyActivation } from './lib/web-key-activation.js'
import { WebKeyAuthority } from './lib/web-key-authority.js'
import { deviceAllowlistFrom, WEB_KEY_AUDIT_FILE, WEB_KEY_NONCES_FILE, WEB_KEYS_FILE, WebKeyEnrollments, WebKeyNonces, WebKeyPackets, WebKeyRegistry } from './lib/web-key-registry.js'
import { WEB_KEY_SIGNER_PORT, webKeySignerOrigin } from './lib/web-key-origin.js'
import { createWebKeyRouter } from './routes/web-key.js'
import { WebKeySignHandoffs } from './lib/web-key-handoff.js'
import { combinedIntegrityReport, createWebKeySignerHandler } from './lib/web-key-signer-app.js'
import { WebControlIntegrity, webControlIntegrityEnabled } from './lib/web-control-integrity.js'
import { getTailscaleNudger, installTailscaleNudger } from './lib/tailscale-nudge.js'
import { queryRouter } from './routes/query.js'
import { providerProofRouter } from './routes/provider-proof.js'
import { transcribeRouter } from './routes/transcribe.js'
import { sessionIndexRouter } from './routes/session-index.js'
import { agentSessionsRouter, readSessionCatchUpView } from './routes/agent-sessions.js'
import { markSessionCatchUpMounted } from './lib/session-catch-up.js'
import { createSessionOrganizerRouter } from './routes/session-organizer.js'
import { agentSessionStreamRouter } from './routes/agent-session-stream.js'
import { createLiveEventsRouter, liveEventsEnabled, realLiveSources } from './routes/live-events.js'
import { LiveEventsHub } from './lib/live-events.js'
import { createAttachedTurnStream } from './lib/session-stream-producer.js'
import { claudeSessionsRouter } from './routes/claude-sessions.js'
import { createSessionHooksRouter } from './routes/session-hooks.js'
import { openTurnEndAsk, peekTurnEndAsk, turnEndAsksTracked, turnEndAskAnswered, cachedHookStatus, isCosSpawnedPid, registryEntrypointSync, claudeDeskRunning, onSessionRowEnded, deskIdleSeconds, deskTurnEndedAt, haltHandedOffTurn, providerHookSeen, registerDrainKickStats, registryIdleAfterStop, sessionHooksEnabled, sessionSignalStore, signalFor, startSessionHooksRuntime } from './lib/session-hooks-runtime.js'
import { clearingHaltOnSpawn, writeHaltMarker } from './lib/session-halt.js'
import { startProviderObserveRefresh } from './lib/provider-observe.js'
import { appendSessionCancelLedger, cancelHoldUntil as cancelHoldUntilFor, noteThreadCancelled, setDeskCancelReaders, threadCancel } from './lib/session-cancel.js'
import { makeDeliveryEvidence, makeQueueTurnEvidence, makeTurnReceiptLookup } from './lib/queue-turn-evidence.js'
import {
  PermissionBroker,
  brokerSignalSink,
  permissionBrokerAwayHoldMs,
  permissionBrokerAwayRecentClientMs,
  webAwayHoldEnabled,
  permissionBrokerMode,
  permissionBrokerTimeoutMs,
  readHidIdleSeconds,
  registerPermissionBroker,
  wirePermissionBrokerToSignals,
} from './lib/permission-broker.js'
import { createPermissionBrokerHookRouter, createSessionQuestionsRouter } from './routes/permission-broker.js'
// X1: the full hold's switches and the engine gate's registry read (kept on their own lines, apart from other lanes' imports).
import { fullHoldSwitches } from './lib/full-hold.js'
import { readQuestionHoldSetting } from './lib/question-hold-setting.js'
import { engineForHookProcess, registryStatusForPid } from './lib/full-hold-engine.js'
import { lastHoldQuestionsPollAt, lastLegacyQuestionsPollAt, lastQuestionsPollAt, presenceAgeMs, webPresenceAgeMs } from './lib/client-liveness.js'
import {
  createAgentSessionBindingsRouter,
  TargetGuard,
  opaqueRevision,

  threadAttachEnabled,
} from './routes/agent-session-bindings.js'
import { AgentSessionBindingRegistry, makePinChildProbe } from './lib/agent-session-binding-registry.js'
import { targetKey } from './lib/agent-session-binding-store.js'
import { cosSpawnedPids } from './lib/agent-session-ownership-store.js'
import { buildOccupancyProbes, processStartMs, realOccupancyDirs, withCodexTurnClock, withCursorComposerTurn, withHookTurnClock } from './lib/occupancy-probes.js'
import { readCodexTurnEndedAtMs } from './lib/codex-turn-clock.js'
import { codexLiveQueueEnabled } from './lib/codex-live-queue.js'
import { realAttachedWorkspaceDeps, resolveAttachedWorkspace } from './lib/attached-workspace.js'
import { deliverAttachedTurn, realAttachedTurnDeps } from './lib/attached-provider-adapter.js'
import { resolveSessionContinueFacts } from './lib/session-continue-facts.js'
import { fallbackContinueNote } from './lib/continue-plan.js'
import { codexFolderTrustedNow, realContinueFactsDeps } from './lib/session-continue-facts-real.js'
import { prepareCursorFork, resolveCursorForkWorkspace } from './lib/cursor-fork-context.js'
import { readComposerFacts } from './lib/cursor-session-model.js'
import { MAX_PROMPT_CHARS } from './lib/attached-provider-adapter.js'
import { readRecentSessionTurns } from './lib/agent-session-turns.js'
import { parseAgentSession } from './lib/agent-session-store.js'
import { makeLiveTurnDeliverer, readPeerInboxRecords } from './lib/session-peer-inbox-deps.js'
import { selectPeerInbox } from './lib/session-peer-inbox.js'
import { nativeQueueControl, plainQueueText } from './lib/codex-queue-control.js'
import { makeCodexLiveDeliverer } from './lib/codex-live-queue-deps.js'
import { forkThread, realForkDeps } from './lib/fork-thread.js'
import { ForkJobLedger, fileForkJobPersistence } from './lib/fork-job-ledger.js'
import { nativeHead, realNativeHeadDeps, registerClaudeTranscriptHint } from './lib/native-head.js'
import { threadOccupancy, holderActivity } from './lib/thread-occupancy.js'
import { displayRouter } from './routes/display.js'
import { transcribeStreamRouter, getActiveTranscriptionSessionCount, getTranscriptionSessionLiveness, installRecordingLiveProbe, isTranscriptionRecordingLive } from './routes/transcribe-stream.js'
import { installCodexRolloutProbe } from './lib/codex-rollout-watermark.js'
import { meetingRouter, resumeAutonomousMeetingSaves, resumeMeetingFinalizationJobs, scheduleTranscriptCleanupSweep, transcriptCleanupRouteDeps } from './routes/meeting.js'
import { createTranscriptCleanupRouter } from './routes/transcript-cleanup.js'
import { meetingsRouter } from './routes/meetings.js'
import { openaiCompatRouter } from './routes/openai-compat.js'
import { openaiKeyRouter } from './routes/openai-key.js'
import { createKeyLanesBodyParser, createKeyLanesRouter } from './routes/key-lanes.js'
import { wireKeyLanes } from './lib/key-lanes-wiring.js'
import { firefliesKeyRouter } from './routes/fireflies-key.js'
import { meetingImportRouter } from './routes/meeting-import.js'
import { startMeetingImportScheduler, stopMeetingImportScheduler } from './lib/meeting-import.js'
import { meetingSuggestionsRouter } from './routes/meeting-suggestions.js'
import { meetingActionsRouter } from './routes/meeting-actions.js'
import { meetingEngineRouter } from './routes/meeting-engine.js'
import {
  redrivePendingMergeActions,
  sweepOrphanDecisions,
  startMeetingMergeScheduler,
  stopMeetingMergeScheduler,
} from './lib/meeting-actions.js'
import { getImportedMeetingLibrary } from './lib/imported-meeting-library.js'
import { maintenanceLifecycle } from './lib/maintenance-lifecycle.js'
import { messageRefRouter } from './routes/message-ref.js'
import { archiveRouter } from './routes/archive.js'
import { sessionsRouter } from './routes/sessions.js'
import { mediaRouter, mediaBodyParser, mediaBinaryBodyParser } from './routes/media.js'
import { promptDraftsRouter } from './routes/prompt-drafts.js'
import { dictationPolishSettingsRouter } from './routes/dictation-polish-settings.js'
import { cliDebugRouter } from './routes/cli-debug.js'
import { maintenanceRouter } from './routes/maintenance.js'
import { ttsRouter } from './routes/tts.js'
import { recoverInterruptedNaming } from './lib/held-naming-batches.js'
import { voiceRouter } from './routes/voice.js'
import { glossaryRouter } from './routes/glossary.js'
import { homeAreaRouter } from './routes/home-area.js'
import { createSttSettingsRouter } from './routes/stt-settings.js'
import { createSpeakerShadowRouter } from './routes/speaker-shadow.js'
import { configureSpeakerShadow, speakerShadowLeaseActive } from './lib/speaker-shadow.js'
import { startPreviewWarmLoop, stopPreviewWarmLoop } from './lib/stt-runtime.js'
import { findPinnedCli, killParakeetChildren, sweepParakeetStaging, sweepStaleParakeetTmp } from './lib/parakeet.js'
import { handoffsRouter } from './routes/handoffs.js'
import { recoveryRouter } from './routes/recovery.js'
import { promptEditRouter } from './routes/prompt-edit.js'
import { createTodayBriefRouter, defaultTodayBrief, readSessionContext } from './routes/today-brief.js'
import { calendarToday } from './lib/calendar-source.js'
import { liveCosAskRouter } from './routes/live-cos-ask.js'
import { meetingAskRouter } from './routes/meeting-ask.js'
import { meetingAskRuntime } from './lib/meeting-ask-runtime.js'
import { lensGistRouter } from './routes/lens-gist.js'
import { bookmarksRouter } from './routes/bookmarks.js'
import { fetchNextEvent, setWeatherPersistence, welcomeContextRouter } from './routes/welcome-context.js'
import { liveCuesRouter } from './routes/live-cues.js'
import { tasksRouter } from './routes/tasks.js'
import { memoryRouter } from './routes/memory.js'
import { threadsRouter } from './routes/threads.js'
import { skillsRouter } from './routes/skills.js'
import { shutdownLiveCues } from './lib/live-cues-engine.js'
import { shutdownLiveCuesV2 } from './lib/live-cues-v2.js'
import { prewarmContext } from './lib/context-builder.js'
import { getCliSessionId, preWarmCLI } from './lib/claude-bridge.js'
import { sweepStaleTurnRequests } from './lib/turn-request.js'
import { getCodexRunConfig } from './lib/codex-run-ledger.js'
import {
  startCodexModelCatalogRefresh,
  stopCodexModelCatalogRefresh,
} from './lib/codex-model-catalog.js'
import { startWhisperServer, stopWhisperServer } from './lib/whisper-local.js'
import { noteCorsRejection } from './lib/cors-reject-log.js'
import { startWhisperPreviewServer, stopWhisperPreviewServer } from './lib/whisper-preview.js'
import { startLocalTtsServer, stopLocalTtsServer } from './lib/tts-local.js'
import { initSileroVAD } from './lib/vad-silero.js'
import { initSessionCache } from './lib/session-cache-writer.js'
import { initSpeakerEmbeddings } from './lib/speaker-embeddings.js'
import { startNemotronWarmup } from './lib/nemotron-live.js'
import { killNemotronChildren } from './lib/nemotron-cli.js'
import { findExchangesByJobIdentity, getSessionRaw, logActiveSessionsOnShutdown, startAutoSnapshot } from './lib/conversation.js'
import { getMediaStore } from './lib/media-store.js'
import { getTurnFileStore } from './lib/turn-file-store.js'
import { listenerPlan, listenRequiredServers, type RequiredListener } from './lib/listener-startup.js'
import { serverMetrics } from './lib/server-metrics.js'
import { initializeServerInstanceId } from './lib/server-instance-id.js'
import { appendPrivateEnvBlock, UnsafeUserConfigPathError } from './lib/secure-user-config.js'
import { getTranscriptionProfileStatus } from './lib/profile.js'
import { createQueryJobsRouter } from './routes/query-jobs.js'
import { createPrepRouter } from './routes/prep.js'
import { PrepRuntime } from './lib/prep-runtime.js'
import { createWorkReviewsRouter } from './routes/work-reviews.js'
import { createWorkBoardRouter } from './routes/work-board.js'
import { createWorkIntakeRouter } from './routes/work-intake.js'
import { createWorkHandoffRequestsRouter } from './routes/work-handoff-requests.js'
import { createSubqKeyRouter } from './routes/subq-key.js'
import { createDecisionProviderRouter } from './routes/decision-provider.js'
import { createOllamaLibraryRouter } from './routes/ollama-library.js'
import { createJevRouter } from './routes/jev.js'
import { createSessionFindRouter } from './routes/session-find.js'
import { isSessionFindPost } from './lib/session-find.js'
import { createWorkChatRouter } from './routes/work-chat.js'
import { createAskWorkPlanRouter } from './routes/ask-work-plan.js'
import { createWorkOrchestratorRouter } from './routes/work-orchestrator.js'
import { createWorkLensRoundsRouter } from './routes/work-lens-rounds.js'
import { startWorkOrchestrator } from './lib/work-orchestrator/runtime.js'
import { createWorkSearchRouter } from './routes/work-search.js'
import { createDropsRouter, lazyDropService, openDropService } from './routes/drops.js'
import { threadFilePreviews } from './lib/cos-thread-file-previews.js'
import { createCosThreadRouter } from './routes/cos-thread.js'
import { projectCosRouteLinks, type SelfHosts } from './lib/cos-route-links.js'
import { chatSentMedia, claudeContextReader, CosThread, describeDropFiling, lazyCosThread } from './lib/cos-thread.js'
import { mediaDropAttachments } from './lib/drop-attachments.js'
import { createDropRouter, sharedDropJevClient, dropDailyCap, dropRouterEnabled } from './lib/drop-router.js'
import { createBridgeDropWriters } from './lib/drop-destinations.js'
import { dropItEnabled } from './lib/drop-settings.js'
import { serverTimezone } from './lib/morning-brief-config.js'
import { createYourMoveCounter } from './lib/your-move-count.js'
import { workSessionActivity } from './lib/work-session-activity.js'
import { readWorkJournal } from './lib/work-activity.js'
import { createDropP2Boot } from './lib/drop-p2-boot.js'
import { createP2SettingsReader } from './lib/drop-p2-settings.js'
import { replyStillNewFromSignal } from './lib/ping-engine.js'
import { sessionTitleExact } from './lib/session-title-cache.js'
import { createDropP2Runtime, journalReceiptsLite } from './lib/drop-p2-runtime.js'
import { sessionTurnOutcome } from './lib/drop-resolution.js'
import { createSessionReplyPings } from './lib/session-reply-pings.js'
import { DropHistorySearcher } from './lib/drop-history-search.js'
import { emitDisplay } from './lib/display-bus.js'
import { COS_SCRIPTS_DIR } from './lib/python-bridge.js'
import { isReadOnlyApiPost } from './lib/work-search.js'
import { isMacVoiceNamingBatchPost } from './lib/mac-voice-naming-batch.js'
import { dataPath } from './lib/data-dir.js'
import { loadJsonOrQuarantine, durableAtomicWriteFileSync } from './lib/atomic-fs.js'
import { BOOT_RESUME_LEDGER_FILE, createBootResumeGate, installBootResumeGate } from './lib/boot-resume.js'
import { WorkIntakeStore, createOptionalWorkIntakeStore } from './lib/work-intake-store.js'
import { WorkHandoffRequestStore, createOptionalWorkHandoffRequestStore, handoffRequestCapabilities } from './lib/work-handoff-requests.js'
import { createWorkBoardReader } from './lib/work-board-reader.js'
import { listBoard, listBoardWithDates } from './lib/task-store.js'
import { createDefaultWorkReviewRuntime } from './lib/work-review-backend.js'
import { createMorningBriefRouter } from './routes/morning-brief.js'
import { getMorningBriefScheduler, startMorningBriefScheduler, stopMorningBriefScheduler } from './lib/morning-brief-runtime.js'
import { createRoutinesRouter } from './routes/routines.js'
import { getRoutineRegistry, routineSkillCatalog, startRoutineScheduler, stopRoutineScheduler } from './lib/routines-runtime.js'
import {
  initQueryJobRuntime,
  preparePublicDurableQueryAdmission,
  queryJobCoordinator,
  shutdownQueryJobRuntime,
} from './lib/query-job-runtime.js'
import {
  isAllowedNetworkIp,
  isAllowedNetworkOrigin,
  isLoopbackSocket,
  reachableIpv4Addresses,
} from './lib/network-policy.js'
import { isPublicApiRequest, requireApiToken } from './lib/api-auth.js'
import { PairingState, pairingHostsFrom } from './lib/glasses-pairing.js'
import { createPairingRouter } from './routes/pairing.js'
import { createWebControlRouter, isAllowedCorsOrigin, webControlCsp, webControlEnabled } from './routes/web-control.js'
import { createCoordViewRouter } from './routes/coord-view.js'
import { webControlOffnetResponse } from './lib/web-control-offnet-page.js'
import { createWebControlStatic } from './lib/web-control-static.js'
import { isWebControlSocketAllowed, isWebSessionAuthorized, setWebSessionEpochFile } from './lib/web-session-auth.js'
import { awaitTailnetNameAtBoot, getTailnetSelfName, installTailnetSelfName } from './lib/tailnet-self-name.js'
import { createSignerTlsForBoot, signerHttpsOptions, SIGNER_TLS_CERT_FILE, SIGNER_TLS_DIR, type SignerTls } from './lib/web-key-signer-tls.js'
import { guardSignerConnections, signerConnectionAllowed, keepSignerBind, planSignerBind, readCertDisclosure, SIGNER_BIND_FIX_VERSION, signerBindStatus, type SignerBindPlan } from './lib/web-key-signer-bind.js'
import { controlHttpsOptions, controlTsnetHttpsEnabled, controlTsnetSelfDnsName, createControlTsnetTlsForBoot, registerControlTsnetTls, type ControlTsnetTls } from './lib/control-tsnet-tls.js'
import { trustedControlPhoneHttpsPort } from './lib/control-phone-url.js'
import { isManagedRuntime, managedServerVersion } from './lib/managed-runtime.js'
import { reportClaudeExtraToolConfiguration } from './lib/claude-tool-access.js'
import {
  acquireMaintenanceWork,
  maintenanceOperationCredentialsValid,
  MaintenanceLifecycleError,
  maintenanceAdmissionsOpen,
  maintenanceErrorPayload,
  onMaintenanceAdmissionsOpen,
} from './lib/maintenance-lifecycle.js'

const app = express()
import { activityNameForRequest, runAsActivity } from './lib/stall-attribution.js'
import { createThreadTurnQueueRouter, drainAllThreads, midTurnAvailabilityFor, steerAvailabilityFor } from './routes/thread-turn-queue.js'
import { createCursorStopFollowupRouter } from './routes/cursor-stop-followup.js'
import { queuedThreadKeys, readQueue, readTranscriptTailLines, transcriptTurnVerdict, writeQueue } from './lib/thread-turn-queue-store.js'
import { cursorDeskHaltReady, hookHaltReady, readHookToken } from './lib/claude-hooks-installer.js'
import { OPEN_TURN_CEILING_MS } from './lib/session-state-derive.js'
import { createDrainKick, kickPlanFor } from './lib/thread-drain-kick.js'
import { transcriptPathFor } from './lib/native-head.js'
import { deliverQueuedTurnOverLoopback } from './lib/thread-turn-queue-deliver.js'
import { readFences, writeFences } from './lib/thread-fence-store.js'
import { sessionSteerEnabled, type QueuedThreadTurn } from './lib/thread-turn-queue.js'

const PORT = parseInt(process.env.PORT ?? '3141', 10)

// Mode detection — COS mode when a full pipeline directory is configured.
// Standalone (default): glasses + your local Claude Code CLI only.
export const COS_MODE = !!process.env.COS_SCRIPTS_DIR

// Bind host: the glasses' phone app must reach this server over your network or
// mesh (e.g. Tailscale), so the default is 0.0.0.0 (all interfaces). The IP
// allowlist below still blocks untrusted public traffic. Set BIND_HOST=127.0.0.1
// to restrict to localhost only.
const BIND_HOST = process.env.BIND_HOST ?? '0.0.0.0'

// API token — auto-generate if not set so every session is authenticated.
const API_TOKEN_AUTO = !process.env.COS_API_TOKEN
if (isManagedRuntime() && API_TOKEN_AUTO) {
  throw new Error('Managed COS startup requires a pre-provisioned COS_API_TOKEN.')
}
const API_TOKEN = process.env.COS_API_TOKEN ?? `_${randomBytes(32).toString('base64url')}`
process.env.COS_API_TOKEN = API_TOKEN  // make available to routes that check it
// Persist an auto-generated token to ~/.cos-glasses/.env so it SURVIVES restarts.
// Without this, every re-run mints a new token and the app's saved token starts
// returning 401 — the symptom looks like a broken app, not a rotated credential.
let API_TOKEN_PERSISTED = false
if (API_TOKEN_AUTO) {
  try {
    const envDir = join(homedir(), '.cos-glasses')
    appendPrivateEnvBlock(
      join(envDir, '.env'),
      `# auto-generated by the server so the app token survives restarts\nCOS_API_TOKEN=${API_TOKEN}\n`,
    )
    API_TOKEN_PERSISTED = true
  } catch (error) {
    // Read-only homes may continue with a per-session token, but an unsafe
    // symlinked credential path must fail closed instead of being ignored.
    if (error instanceof UnsafeUserConfigPathError) throw error
  }
}

// 2026-12-05: name each request for the event-loop stall attribution ("GET /api/x", ids folded).
app.use((req, _res, next) => runAsActivity(activityNameForRequest(req.method, req.originalUrl || req.url), next))

// IP allowlist — only accept connections from localhost, meshnet, and private networks.
// Blocks untrusted public access (coffee-shop WiFi, the open internet) while keeping all
// local + meshnet (Tailscale/CGNAT) + LAN consumers working.
app.use((req, res, next) => {
  const ip = req.ip || req.socket.remoteAddress || ''
  if (!isAllowedNetworkIp(ip)) {
    res.status(403).json({ error: 'forbidden — not on allowed network' })
    return
  }
  next()
})

// Allow localhost + LAN IPs (glasses WebView accesses server over LAN) + this Mac's verified Tailscale MagicDNS
app.use(cors({
  origin: (origin, cb) => {
    // Allow requests with no origin (same-origin, curl, SSE) or "null" origin (file:// WebViews like Even Hub)
    if (!origin || origin === 'null') return cb(null, true)
    // Async only for an unrecognised *.ts.net origin (see isAllowedCorsOrigin); every other
    // origin is decided from cached state, as before.
    // S1 (2026-11-09): the rejected origin is logged (origin only, once per origin per hour).
    isAllowedCorsOrigin(origin, getTailnetSelfName()).then(
      ok => { if (ok) return cb(null, true); noteCorsRejection(origin, 'not_allowed'); cb(new Error('CORS blocked')) },
      () => { noteCorsRejection(origin, 'check_failed'); cb(new Error('CORS blocked')) },
    )
  },
  // Without this, a cross-origin reader sees only the CORS-safelisted response
  // headers. The companion's origin is `null` (a file:// WebView), so it is
  // cross-origin by definition, and the TTS failure probe would log
  // contentRange/acceptRanges as null on every single call -- leading the next
  // reader to conclude the server had stopped sending Range headers.
  exposedHeaders: ['Content-Range', 'Accept-Ranges'],
}))
// 6.52.0: the permission broker. A session question (AskUserQuestion) or a tool approval,
// answered from the lens or the phone while the desk is idle and a client that can answer
// has polled `GET /api/session-questions?client=glasses|phone` in the last 30 s
// (lib/permission-broker.ts). An app without the question UI never polls, so for it every
// request is `{}`. `COS_PERMISSION_BROKER=0` is the switch, read per request, and every
// request outside the gate is answered `{}` at once.
// 6.60.0: the away hold. While the desk is idle, and only when glasses or a phone that send
// `hold=1` reported wearer presence within `COS_PERMISSION_BROKER_AWAY_RECENT_CLIENT_S`
// (default 1800; in memory, the larger of the monotonic and wall-clock age), a request is held
// up to `COS_PERMISSION_BROKER_AWAY_HOLD_S` (default 600, `0` is the 6.59.0 broker) whether or
// not a client is polling right now, never past the PermissionRequest timeout the Claude
// settings file carries (read through the 5 s hook-status cache) and the hook's own stamp.
// Older clients (no `hold=1`) keep the 6.59.0 liveness and never enable it.
const permissionBroker = new PermissionBroker({
  now: () => Date.now(),
  mode: () => permissionBrokerMode(process.env, sessionHooksEnabled()),
  admissionsOpen: maintenanceAdmissionsOpen,
  lastQuestionsPollAt,
  isBackgroundRequest: body => {
    const b = body as { ppid?: number; payload?: {session_id?: string; agent_id?: unknown} }
    return !!b.payload?.agent_id || isCosSpawnedPid(b.ppid ?? null) || registryEntrypointSync(b.payload?.session_id ?? '') === 'sdk-cli'
  },
  readDeskIdleSeconds: readHidIdleSeconds,
  deskIdleSeconds,
  timeoutMs: () => permissionBrokerTimeoutMs(process.env),
  awayHoldMs: () => permissionBrokerAwayHoldMs(process.env),
  installedHookTimeoutS: () => cachedHookStatus().permissionHookTimeoutS,
  lastLegacyPollAt: lastLegacyQuestionsPollAt,
  lastHoldPollAt: lastHoldQuestionsPollAt,
  presenceAgeMs: () => presenceAgeMs(),
  webPresenceAgeMs: () => webPresenceAgeMs(),
  webAwayHold: () => webAwayHoldEnabled(process.env),
  awayRecentClientMs: () => permissionBrokerAwayRecentClientMs(process.env),
  stillWaitingAtMac: (sessionId, fingerprint) => {
    const signal = sessionSignalStore.get(sessionId)
    return !!signal && !signal.ended && signal.waiting?.fingerprint === fingerprint
  },
  signals: brokerSignalSink(sessionSignalStore),
  // X1: the full hold (lib/full-hold.ts). Approvals default OFF. 7.0.34: questions default ON, pending per request
  // (a long stamp from a reinstalled hook); `COS_QUESTION_FULL_HOLD` wins, then the Settings row's file.
  fullHold: () => fullHoldSwitches(process.env, readQuestionHoldSetting()),
  engineFor: (sessionId, ppid) => engineForHookProcess(sessionId, ppid),
  // X1 round 3: the asking engine's own status, read each tick for full-hold items only.
  engineStatus: (sessionId, pid) => registryStatusForPid(pid, sessionId),
  // X1: per kind once the PermissionRequest hook is split; the one number while it is not. Read only by the full hold.
  installedHookTimeoutForKindS: kind => {
    const status = cachedHookStatus()
    const perKind = status.permissionHookTimeouts ? status.permissionHookTimeouts[kind] : undefined
    return perKind === undefined ? status.permissionHookTimeoutS : perKind
  },
})
registerPermissionBroker(permissionBroker)
wirePermissionBrokerToSignals(permissionBroker, sessionSignalStore)
// 6.60.0 (QA round 1, N2): a row that reads ended clears "waiting at the Mac" at once.
onSessionRowEnded(sessionId => { permissionBroker.sessionRowEnded(sessionId) })

// THE TWO HOOK-TOKEN DOORS, deliberately BEFORE the /api gate and the global body parser.
// Each checks the per-install hook token (never the pairing token) in constant time before
// it reads a byte of the body, then parses at most 2 MB itself. The broker's door is
// `POST /api/permission-requests/ask`: the URL the 6.51.0 hook script already calls, so no
// Mac reinstalls the hook. Only that method and path are exempt from the /api gate; any
// other method there still needs the API token. The Cursor Stop door is outside /api and is
// registered exactly when it always was (`threadAttachEnabled()`), only earlier, so a
// request without the hook token no longer costs a 10 MB parse.
app.use(createPermissionBrokerHookRouter({ hookToken: readHookToken, broker: permissionBroker }))

// G2 authority Tier 1, with web origin (6.99.29): which app copy holds the ring per device (shared
// with the client-instance referee), and the provenance every session-delivery route records into.
// One per process: the ledger's in-memory seal is what makes a record vouch (lib/g2-turn-provenance.ts).
// A turn is labelled web only through the full cookie path, checked exactly as the /api gate checks
// it (tailnetSelf and HTTPS_PORT are read at request time, after they are set below). It is
// recorded, never vouched: the cookie is an HMAC of API_TOKEN, so any token holder can mint one.
const clientInstanceOwners = new Map<string, ClientInstanceOwner>()
// 6.99.31: the enrolled phone key (lib/web-key-authority.ts), behind COS_WEB_KEY_AUTHORITY (default
// off, read at call time). Off, no envelope is read and no /api/web-key route exists. The stores only
// read their files here (none exist until the feature is used); nothing is written while it is off.
const webKeySelfDnsName = (): string | null => {
  const name = tailnetSelf.currentSelfDnsName()
  return typeof name === 'string' && name.trim() ? name.trim().toLowerCase().replace(/\.$/, '') : null
}
const webKeyRegistry = new WebKeyRegistry(dataPath(WEB_KEYS_FILE), dataPath(WEB_KEY_AUDIT_FILE))
let stopWebKeyAuthoritySurface = (): void => {}
const webKeyActivation = new WebKeyActivation({ registry: webKeyRegistry, selfDnsName: webKeySelfDnsName, onOff: () => {
  webKeyEnrollments.invalidatePending()
  webKeyAuthority.deps.packets.clear()
  const noncesInvalidated = webKeyAuthority.nonces.invalidateOutstanding()
  stopWebKeyAuthoritySurface()
  return noncesInvalidated
} })
registerWebKeyActivation(webKeyActivation)
const webKeyAuthorityEffective = (): boolean => webKeyActivation.enabled()
const webKeyAuthority = new WebKeyAuthority({
  enabled: webKeyAuthorityEffective,
  registry: webKeyRegistry,
  nonces: new WebKeyNonces(dataPath(WEB_KEY_NONCES_FILE)),
  packets: new WebKeyPackets(),
  selfDnsName: webKeySelfDnsName,
  // The ONE origin a phone signs from (review B2/W2): the signer listener on 3144 under this Mac's
  // MagicDNS name. The passkey's clientDataJSON.origin and the cookie gate's extra port use it too.
  expectedOrigin: () => webKeySignerOrigin(webKeySelfDnsName()),
  // Review W1: no vouch unless served-asset integrity is running AND its last check passed.
  // (webControlIntegrity is declared further down; this runs at request time, after it is set.)
  integrity: () => {
    // Phase 3: the signer page on 3144 holds the key, so its own manifest must pass too.
    return combinedIntegrityReport(webControlIntegrity, webKeySignerIntegrity)
  },
})
// Phase 3 (review W2): the 3143 to 3144 handoff. In memory, two minutes, claimed once. Unused while the flag is off.
const webKeySignHandoffs = new WebKeySignHandoffs()
// Phase 3: the signer page's own integrity check (server/web-signer/.manifest.json). Built only with the
// flag on at boot, as the 3144 listener is (listenerPlan); off, the directory is never read.
let webKeySignerIntegrity: WebControlIntegrity | null = null
// B2 (QA 2026-11-09): the 3144 signer's trusted Tailscale certificate (lib/web-key-signer-tls.ts). Built in the
// listener loop below ONLY when the 3144 listener is (flag on at boot, HTTPS available); otherwise null, and no
// Tailscale call, file or listener change happens. 3143 is never given SNI selection.
let webKeySignerTls: SignerTls | null = null
// SR-15 (review finding 9, lib/web-key-signer-bind.ts): the 3144 signer binds only this Mac's tailnet addresses.
// Its live servers and the keeper that holds them to the current tailnet addresses (null until the listener loop
// plans the signer). 3141 and 3143 keep BIND_HOST exactly as before.
const webKeySignerServers: RequiredListener['server'][] = []
let webKeySignerKeeper: { stop: () => void; status: () => SignerBindPlan } | null = null
// What /api/web-key/status reports about the signer bind and the certificate disclosure (read at request time).
const webKeySignerFacts = (): Record<string, unknown> => ({
  signerBindFixVersion: SIGNER_BIND_FIX_VERSION,
  // Planned: the keeper's view (bound, waiting, or address_lost). Not planned (authority off): where it WOULD bind now.
  signerBind: signerBindStatus(
    webKeySignerKeeper?.status() ?? planSignerBind({ nets: networkInterfaces(), bindHost: process.env.BIND_HOST, httpsAvailable: existsSync(path.join(__dirname, 'certs', 'cert.pem')) }),
    webKeySignerServers.some(server => server.listening),
  ),
  certDisclosure: readCertDisclosure({ dir: dataPath(SIGNER_TLS_DIR), certFile: SIGNER_TLS_CERT_FILE, selfDnsName: webKeySelfDnsName() }),
})
// X1 (iPhone pings): 3143 over https on this Mac's ts.net name (lib/control-tsnet-tls.ts). Null unless
// COS_CONTROL_TSNET_HTTPS is on at boot and 3143 is planned; then 3143 gains SNI and nothing else changes.
let controlTsnetTls: ControlTsnetTls | null = null
// Review W6: enrollment starts only from a device on COS_WEB_KEY_DEVICES (empty: none).
const webKeyEnrollments = new WebKeyEnrollments(webKeyRegistry, { deviceAllowed: deviceAllowlistFrom() })
// The ports a COS Control Web cookie is honoured on. Flag off: exactly 6.99.29's [3141, 3143].
const webCookiePorts = (): number[] => (webKeyAuthorityEffective() ? [PORT, HTTPS_PORT, WEB_KEY_SIGNER_PORT] : [PORT, HTTPS_PORT])
const g2Provenance = new G2TurnProvenance({
  ledger: new G2TurnLedger(dataPath(G2_TURN_LEDGER_FILE)),
  pairedInstance: (device, now, freshMs) => pairedInstanceFrom(clientInstanceOwners, device, now, freshMs),
  webSession: (req: OriginRequest) => isWebSessionAuthorized({
    method: req.method,
    headers: req.headers,
    socket: { remoteAddress: req.socket?.remoteAddress ?? undefined },
  }, API_TOKEN, {
    selfDnsName: tailnetSelf.currentSelfDnsName(),
    allowedPorts: webCookiePorts(),
  }),
  webKey: webKeyAuthority,
})

if (threadAttachEnabled()) {
  // 6.51.0: a queued Cursor turn leaves ONLY through the composer's own Stop hook (the
  // drainer skips Cursor, see `drainThread`).
  app.use(createCursorStopFollowupRouter({
    hookToken: readHookToken,
    readQueue,
    writeQueue,
    provenance: g2Provenance,
    now: () => Date.now(),
  }))
}

// Auth middleware — always active (token is auto-generated if not set).
// Mounted before body parsers so rejected uploads cannot consume parse memory.
// Two capability-URL exceptions: a canonical /tts/play/<UUID> GET/HEAD (minted by
// authenticated /tts/prepare for native audio players) and
// /display-stream/<exp>.<hmac> GET/HEAD (minted on authenticated /api/models for
// EventSource, which cannot set X-Cos-Token either). See api-auth.ts.
// 6.67.0 glasses pairing state: in memory only, so a restart loses every code and
// claim and `bootId` changes (docs/pairing-contract.md).
const pairingState = new PairingState({
  token: () => API_TOKEN,
  // The Mac's name as the phone shows it ("Paired with <name>").
  serverName: () => hostname().replace(/\.local$/i, ''),
  hosts: lanArmed => pairingHostsFrom(reachableIpv4Addresses(networkInterfaces()), PORT, lanArmed),
})
// 6.89.0 Tailscale self-heal (lib/tailscale-nudge.ts, docs/tailscale-self-heal.md). Every /api
// request from a Tailscale address is noted BEFORE the token check, public routes included: any
// request that arrives proves the tunnel carries COS traffic. Authenticated ones also mark the
// address as a paired phone. Notes only, never answers; noteRequest never throws.
const tailscaleNudger = installTailscaleNudger({ activeMeetings: () => getActiveTranscriptionSessionCount() })
// COS Control Web: this Mac's MagicDNS name, from the nudger when it has one and otherwise
// from a reverse lookup at MagicDNS (the nudger's Tailscale CLI calls fail under this LaunchAgent:
// node passes its child no SHLVL, so the macOS CLI answers "The Tailscale GUI failed to start";
// probe 2026-11-10, see lib/tailnet-self-name.ts and lib/web-key-signer-tls.ts signerTlsCliEnv).
// Learned at boot so the first phone sign-in is not refused.
const tailnetSelf = installTailnetSelfName({ nudgerName: () => tailscaleNudger.currentSelfDnsName() })
if (webControlEnabled()) void tailnetSelf.refresh()
// Browser sessions sign this Mac's session epoch; "Sign out every browser" bumps it.
setWebSessionEpochFile(dataPath('web-session.json'))
app.use('/api', (req, _res, next) => {
  tailscaleNudger.noteRequest(req.socket?.remoteAddress, { meetingChunk: isMeetingChunkPost(req.method, req.path) })
  next()
})
const HTTPS_PORT = parseInt(process.env.HTTPS_PORT ?? '3143', 10)
app.use('/api', requireApiToken(API_TOKEN, {
  onAuthenticated: req => pairingState.noteAuthenticated(req.socket?.remoteAddress),
  selfDnsName: () => tailnetSelf.currentSelfDnsName(),
  allowedPorts: () => webCookiePorts(),
}))
// Past the token gate, a request on a non-public path carried the token: mark a paired phone.
// Only the X-Cos-Token header counts: a browser signed in to COS Control Web passed the gate
// with its cookie, and treating that laptop or tab as a paired phone would point the nudger's
// phone checks at it (review note).
app.use('/api', (req, _res, next) => {
  if (!isPublicApiRequest(req.method, req.path) && typeof req.headers['x-cos-token'] === 'string') {
    tailscaleNudger.noteRequest(req.socket?.remoteAddress, { authenticated: true })
  }
  next()
})

// Pairing routes sit HERE on purpose: after the token gate (mint, status and decision
// need it; the claim and its poll are exact public doors in api-auth.ts), and BEFORE the
// mutation-lease catch-all and the global 10 MB parser. They write no files, so they
// never hold the lease, and each parses its own body at 1 KB. During a drain or
// shutdown they answer 503 `draining`.
app.use('/api', createPairingRouter({
  state: () => pairingState,
  isDraining: () => gracefulShutdownStarted || !maintenanceAdmissionsOpen(),
}))

// Fail-closed catch-all for mutation routes that do not own a more specific
// lifecycle lease below. This closes the admission/drain race for secondary
// state-changing APIs (media, sessions, settings, diagnostics) without
// double-owning provider and recording continuations whose routes retain work
// through their true terminal boundary.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return next()
  // 6.65.0: a POST that only reads (Work search: a board read and one Jev question) is not a mutation. See
  // lib/work-search.ts isReadOnlyApiPost for why holding the lease would hurt and why skipping it is safe.
  if (isReadOnlyApiPost(req.method, req.path)) return next()
  // Session find (Control 0.5.363) reads the session store and asks a model; it writes only its own token ledger. See lib/session-find.ts.
  if (isSessionFindPost(req.method, req.path)) return next()
  // V2 video original chunks are bounded to the advertised session size (1 MiB
  // on new sessions, 256 KiB on leftover drafts) and commit through the upload
  // registry's own generation lock. Holding the global mutation lease while
  // the phone transfers the body recreated the exact 90-second drain failure
  // this protocol exists to remove. Admission is checked by the route before
  // bytes are committed; in-flight bounded bodies finish or are discarded.
  const videoUploadBody = req.method === 'PUT'
    && /^\/media\/video-upload\/vu_[0-9a-f]{24}\/(?:original|frame)\/\d+$/.test(req.path)
  // Finalize may run ffmpeg for a long clip. Its durable registry state is the
  // restart/rollback gate, so holding the global request lease as well would
  // recreate Control's 90-second drain timeout. The route performs its own
  // fail-closed admission immediately before claiming `finalizing`.
  const videoUploadFinalize = req.method === 'POST'
    && /^\/media\/video-upload\/vu_[0-9a-f]{24}\/finalize$/.test(req.path)
  if (videoUploadBody || videoUploadFinalize) return next()
  const lifecycleOwned = (req.path === '/query-jobs' && req.method === 'POST')
    || req.path === '/query'
    || req.path === '/diagnostics/provider-proof'
    || req.path === '/transcribe'
    || req.path.startsWith('/transcribe-stream')
    || req.path.startsWith('/mac-recording/')
    || req.path === '/meeting/save'
    // The import run answers 202 and keeps working. It takes its own
    // maintenance lease per page and checks admissions itself, so the global
    // request lease would only double-own the same work.
    || req.path === '/meeting-import/fireflies/run'
    // The suggestion and action mutations queue onto the merge runner, which takes its
    // own `meeting_merge` lease PER ACTION and catches a drain by deferring that action.
    // The global request lease would double-own the same work, and in apply mode it
    // would hold across a 75s pipeline spawn — past COS Control's 90s drain timeout.
    // Each of these still refuses on its own when admissions are closed.
    || req.path.startsWith('/meeting-suggestions/')
    || req.path.startsWith('/meeting-actions/')
    || req.path === '/meeting-engine/mode'
    || req.path.startsWith('/prompt-drafts')
    // 6.54.0: a gist can wait behind two others and then run a chain for up to 70 s
    // (LENS_GIST_CHAIN_BUDGET_MS), which could keep Control's 90 s drain waiting if it held
    // the request lease. It refuses on its own while admissions are closed, and a queued
    // chain checks again before each engine (routes/lens-gist.ts, lib/lens-gist.ts).
    || req.path === '/lens-gist'
    || req.path === '/meetings/live-ask'
    || req.path === '/meeting-ask/requests'
    || /^\/meeting-ask\/requests\/[A-Za-z0-9_-]+\/cancel$/.test(req.path)
    // Ask Work owns its planner lease through child termination, including an unconfirmed-exit hold.
    // Let the route enforce its maintenance contract without a second generic mutation lease.
    || req.path === '/ask/work-plan'
    // Snapshot-only publication owns a short lease and rechecks server/card binding before its cache write.
    || req.path === '/work/orchestrator/snapshot'
    || req.path.startsWith('/maintenance/drain')
    // 6.83.0 lens plans: each write takes the api_mutation lease itself and answers the contract's 503 `maintenance`.
    || req.path.startsWith('/work/chat/lens-')
    // 6.96.3 voice naming batches: each write holds api_mutation itself; a drain gets the route's own refusal.
    || isMacVoiceNamingBatchPost(req.path)
    // 6.99.19 Prep: each write takes the api_mutation lease itself and answers the contract's 503 `maintenance`.
    || req.path.startsWith('/prep/')
    // 6.99.26 Today summary: the call takes api_mutation itself (routes/today-brief.ts), and a drain or a live recording
    // answers the cached summary without spending.
    || (req.path === '/today/brief' && req.method === 'POST')
  if (lifecycleOwned) return next()

  // COS Control must prove the candidate while a committed cross-boot gate is
  // still closed. Permit only its two bounded loopback proofs, and only with
  // the controller-held operation receipt. Normal phone/LAN admissions stay
  // closed throughout the update.
  const loopback = isLoopbackSocket(req)
  const controllerProofPath = req.path === '/diagnostics/provider-proof'
    || req.path === '/tts/prepare'
  const controllerProof = loopback && controllerProofPath
    && maintenanceOperationCredentialsValid({
      leaseId: typeof req.headers['x-cos-maintenance-lease'] === 'string'
        ? req.headers['x-cos-maintenance-lease'] : undefined,
      operationId: typeof req.headers['x-cos-maintenance-operation'] === 'string'
        ? req.headers['x-cos-maintenance-operation'] : undefined,
      nonce: typeof req.headers['x-cos-maintenance-nonce'] === 'string'
        ? req.headers['x-cos-maintenance-nonce'] : undefined,
    })
  // Cleanup and receipt acknowledgement only reduce rollback blockers. They
  // remain available during a drain so Control is never forced to wait for a
  // four-hour upload TTL after the phone already cancelled or persisted the
  // terminal receipt.
  const videoUploadCleanup = /^\/media\/video-upload\/vu_[0-9a-f]{24}$/.test(req.path)
    && req.method === 'DELETE'
    || /^\/media\/video-upload\/vu_[0-9a-f]{24}\/ack$/.test(req.path)
      && req.method === 'POST'

  try {
    // KNOWN HAZARD, deliberately not fixed here (2026-08-11). This lease is held for
    // the WHOLE request, including the body transfer. Every other mutation is
    // sub-second, but POST /api/media/file now accepts up to 100 MiB, which the
    // client itself budgets ~7.3 minutes for — far past COS Control's 90s drain
    // timeout (main.swift waitForRestartProof). A drain that catches a large upload
    // in flight will therefore hard-fail to Repair.
    //
    // Why no fix in this change: there is no per-kind budget map to declare a longer
    // allowance against, and blocksRestart belongs to the meeting-sync surface rather
    // than a generic active-work registry, so a new 'media_upload' kind would be a
    // label with no behaviour — a false signal that the case is handled. The correct
    // fix is to scope this lease to the INGEST (fast: validate + index write) instead
    // of the network transfer, which means changing a fail-closed middleware that
    // guards every mutation. That needs its own pass and its own tests.
    const lease = acquireMaintenanceWork('api_mutation', {
      allowDuringDrain: controllerProof || videoUploadCleanup,
    })
    let released = false
    const release = () => {
      if (released) return
      released = true
      lease.release()
    }
    res.once('finish', release)
    res.once('close', release)
    next()
  } catch (error) {
    if (error instanceof MaintenanceLifecycleError) {
      if (error.retryAfterSeconds != null) res.setHeader('Retry-After', String(error.retryAfterSeconds))
      return res.status(error.status).json(maintenanceErrorPayload(error))
    }
    return res.status(500).json({ error: 'maintenance_internal_error', retryable: false })
  }
})

// Key lanes (plan v4 3.1): parses its own small body ahead of the 10 MB parser, and only for a
// request the key-lanes router will answer. Every other request passes through untouched.
app.use('/api/key-lanes', ...createKeyLanesBodyParser({ apiToken: () => API_TOKEN }))

// Authenticate before parsing large upload bodies. The 16 MB allowance stays
// scoped to /api/media; every other route retains the 10 MB ceiling.
app.use('/api/media/file', mediaBinaryBodyParser)
app.use('/api/media', mediaBodyParser)
app.use(express.json({ limit: '10mb' }))

// Request counter — must be before route registrations
app.use((_req, _res, next) => {
  serverMetrics.requestCount++
  next()
})

// Hydrated once at boot, before any route can read it. Never throws; a corrupt
// or unreadable store yields a degraded registry rather than a silent empty one.
// 6.78.0 (P7 S6): a crash's orphan pin that names its resume child waits for that pid, with
// its MEASURED start time, so a reused pid reads as gone.
const agentSessionBindingRegistry = AgentSessionBindingRegistry.open({ pinChildProbe: makePinChildProbe(processStartMs) })
// Boot reap, and it is load-bearing rather than housekeeping. A turn pins its
// binding and unpins in a `finally` that never runs if the process dies during the
// provider run — a window of up to the 21-minute attached timeout, and exactly what
// a crash, a force-quit, or a COS Control "Update Server" does. A pinned binding
// never expires by design, and `blocksTarget` refuses any pinned target, so the
// thread becomes permanently unattachable: measured at +1m, +31m, +2d, +40d and
// +400d, all `native_target_busy`. The refusal copy tells the user to detach the
// other chat, and this router registers no detach route, so the only recovery was
// hand-editing the store. `reap()` already fixes it and simply had no caller.
try {
  const reaped = agentSessionBindingRegistry.reap(Date.now())
  if (reaped.pinsDropped > 0 || reaped.removed.length > 0) {
    console.log(`[binding-registry] boot reap: ${reaped.pinsDropped} stale pin(s) dropped, ${reaped.removed.length} binding(s) removed`)
  }
} catch (error) {
  console.warn('[binding-registry] boot reap failed', error)
}
// 6.78.0 (COS_PIN_BOOT_REAP): a pin a dead boot left frees its thread 21 minutes after the
// later of its pin and this restart (the query jobs' orphan fence), not 24 h. Checked on the
// tick below and lazily on every attach and occupancy check (`attachBlocked`, `create`).
// Not at boot: nothing can be due until 21 minutes after this registry opened.
const releaseOrphanPins = (when: string): void => {
  try {
    const orphans = agentSessionBindingRegistry.reapOrphanedPins(Date.now())
    if (orphans.released > 0) console.log(`[binding-registry] ${when}: released ${orphans.released} pin(s) a dead boot left, ${orphans.recorded} recorded as delivery unknown`)
  } catch (error) {
    console.warn('[binding-registry] orphan pin release failed', error)
  }
}
// And periodically, so a strand created mid-run clears without waiting for the next
// restart. Unref'd so it never holds the process open during shutdown.
const bindingReapTimer = setInterval(() => {
  try { agentSessionBindingRegistry.reap(Date.now()) } catch { /* next tick retries */ }
  releaseOrphanPins('tick')
}, 10 * 60_000)
bindingReapTimer.unref()

// Built once. Each of these reads the disk, so sharing them keeps an attach from
// re-deriving roots per request.
const occupancyDirs = realOccupancyDirs()
const nativeHeadDeps = realNativeHeadDeps()
// 6.78.1: Claude Code's own transcript path from the hooks, so finding a session's transcript
// needs no walk of ~/.claude/projects (which refused past its folder limit; see native-head.ts).
registerClaudeTranscriptHint(sessionId => signalFor(sessionId)?.transcriptPath ?? null)
const attachedWorkspaceDeps = realAttachedWorkspaceDeps(nativeHeadDeps)
// 6.62.0: one set of readers for the Continue plan, rows, detail and the attach verdict.
const continueFactsDeps = realContinueFactsDeps()
/**
 * THE ONE PLACE the idle-holder relaxation is switched on, on the ONE flag
 * that also registers the write routes (6.33.0).
 *
 * Without the clock, a foreign holder is terminal and Continue is refused for
 * any thread with a Claude Code window open on it — including the ones the user
 * actually works in, because he leaves those windows open. With it, a holder
 * measured idle is continuable and only a holder measured WRITING is refused.
 *
 * `threadAttachEnabled()` is the same call `createAgentSessionBindingsRouter`
 * makes below to decide whether the two POST routes exist at all. Reading it
 * here rather than a second env key is what makes "Continue is on" a single
 * answer: the pair of flags this replaced could disagree, and did, reporting
 * the feature enabled while every attempt was refused.
 *
 * Both gates read this same object — the route's detector via `probes` below,
 * and the adapter's pre-spawn preflight via `occupancyProbes` at the closure
 * further down — so they cannot come to different conclusions. That is the whole
 * reason the clock is a probe rather than a check bolted onto each call site.
 *
 * Read the canary evidence in `thread-occupancy.ts` under THE IDLE-HOLDER
 * RELAXATION before changing this line.
 */
const occupancyProbes = withCursorComposerTurn(withCodexTurnClock(sessionHooksEnabled()
  // 6.48.1, the B6 clause: with the hooks on, a foreign Desktop holder whose newest hook
  // event is a Stop reads idle at once instead of after the 30 s transcript window. The
  // wrapper only adds a probe; the gate's precedence is unchanged. Off is 6.48.0.
  ? withHookTurnClock(buildOccupancyProbes(cosSpawnedPids, nativeHeadDeps, threadAttachEnabled()), signalFor, registryIdleAfterStop)
  : buildOccupancyProbes(cosSpawnedPids, nativeHeadDeps, threadAttachEnabled()),
  // 6.51.0: the Codex counterpart, from the rollout's own turn markers. A queued COS turn
  // on a Codex thread then drains at the engine's `task_complete` instead of 30 s later,
  // and goes out through the app's own queue (`codex-live-queue.ts`).
  // Off with `COS_CODEX_LIVE_QUEUE=0`: the clock only opens the gate because every write
  // into a held thread goes through the app's queue, so without that hop it must not.
  (threadId: string) => (codexLiveQueueEnabled() ? readCodexTurnEndedAtMs(threadId, nativeHeadDeps) : null)),
  // 6.51.0: a Cursor composer its own hooks show mid-turn reads `native_thread_working`,
  // so a turn can queue for its Stop hook. Without the hooks feature there is no signal
  // and every composer keeps the 6.50 verdict.
  (sessionId: string) => (sessionHooksEnabled() ? signalFor(sessionId) : undefined),
  () => Date.now(),
  OPEN_TURN_CEILING_MS)

// 6.48.0: the hook spool ingester and the one signal store every session row reads. Starts
// before any router is registered so the first list request already sees the replayed
// ledger. With COS_SESSION_HOOKS off it still drains and stamps the spool (see the module).
const sessionHooksRuntime = startSessionHooksRuntime({ port: PORT })
// 6.62.0: the Codex hooks, their trust and the Cursor observer, read in the background for
// health and the desk cancel (never on a request path; see lib/provider-observe.ts).
startProviderObserveRefresh()
// 6.62.0 (QA W1, W2): a desk Cursor cancel needs the CURRENT script, and a Codex or Cursor one
// needs that engine's hooks already seen for the thread (see lib/session-cancel.ts).
setDeskCancelReaders({
  cursorReady: () => cursorDeskHaltReady(cachedHookStatus()),
  threadHookSeen: (provider, threadId) => providerHookSeen(provider, threadId),
})

/**
 * The shim between the route's request shape and the adapter's.
 *
 * The route was written against a contract that carries fingerprints and a veto
 * hook; the adapter needs a real cwd, a permission policy, and its dependencies.
 * Reconciling them is the composition root's job — putting it in either module
 * would make one of them know about the other's shape.
 *
 * OWNERSHIP IS RECORDED EXACTLY ONCE, BY THE ROUTE.
 *
 * An earlier version of this comment claimed "exactly once" while the code did it
 * twice: it called `recordCosSpawn` here and then `request.onSpawn(pid)`, and the
 * route's `onSpawn` is not a veto — it re-probes the process start and records the
 * claim itself (agent-session-bindings.ts:1395-1422). Measured, one turn produced
 * `recorded +2 / released +1`. Not a leak, since both writes hit one Map key and a
 * single release clears it, but it pinned `stats().recorded : released` at a
 * permanent 2:1 — and that ratio is exactly what an operator reads to detect the
 * leak this ledger exists to prevent, so the diagnostic was poisoned by the code
 * meant to feed it.
 *
 * The route is the right owner: it holds the `recordedPids` list its own `finally`
 * releases from. So this delegates rather than duplicating. Any return other than
 * the exact string 'recorded' makes the adapter SIGKILL the child and release
 * before a single prompt byte is written, which is the veto the route wants.
 */
const deliverAttachedTurnForRoute = async (request: {
  provider: 'claude' | 'codex' | 'cursor'
  nativeThreadId: string
  prompt: string
  onSpawn: (pid: number) => boolean
  /** 6.53.0: the cancel from the lens, passed straight through to the adapter. */
  abortSignal?: AbortSignal
  /** 6.62.0 /qa (Q3): the client shows `continue_note`; only then Cursor Run Everything. */
  continueNoteAck?: boolean
}): Promise<unknown> => {
  // Resolved here, not stored on the binding: the cwd is read from the transcript,
  // which records it verbatim. Decoding the project slug is lossy — this Mac's own
  // workspace path contains both a space and hyphens.
  const workspace = resolveAttachedWorkspace(
    request.provider, request.nativeThreadId, attachedWorkspaceDeps,
  )
  // No cwd means no attach. Never fall back to the server's own working directory,
  // which is wherever the LaunchAgent happened to start.
  if (workspace === null) {
    return { ok: false, delivery: 'not_attempted', reason: 'target_unresolvable' }
  }

  const base = realAttachedTurnDeps(() => {
    // The final occupancy re-check, synchronous and immediately before spawn
    // (plan 4.3 step 6). A newly appeared owner is terminal, not a warning.
    const verdict = threadOccupancy(
      request.provider, request.nativeThreadId, occupancyProbes, occupancyDirs,
    )
    return { attachable: verdict.attachable, reason: verdict.reason }
  })

  // PHASE 1 OF SESSION STREAMING. The child already writes `--output-format
  // stream-json`; this is the only place that stream reaches anything other than the
  // adapter's id scanner. Opened before the spawn so a subscriber that connects mid
  // turn sees `working` rather than silence, and closed in a `finally` because the
  // duplicate-suppression gate it holds must be released on EVERY exit path -- a stuck
  // gate would silence Phase 2 for that session permanently.
  // 6.62.0 (D1): what this Continue runs with. Claude: no plan, unchanged. Codex: the
  // session's own sandbox, model and effort. Cursor: Run Everything on its own model. A
  // read that fails plans the 6.61 posture with a note; never anything broader. With
  // COS_CONTINUE_FULL_PERMISSIONS=0 no plan is resolved and the adapter builds the 6.61 argv.
  let plan: unknown
  if (request.provider !== 'claude') {
    try {
      const facts = await resolveSessionContinueFacts({
        provider: request.provider,
        threadId: request.nativeThreadId,
        transcriptPath: attachedWorkspaceDeps.transcriptPath(request.provider, request.nativeThreadId),
        cwd: workspace.path,
        noteAck: request.continueNoteAck === true,
      }, continueFactsDeps)
      plan = facts.plan
    } catch (error) {
      console.error(`[attached] continue plan failed provider=${request.provider}: ${error instanceof Error ? error.message : error}`)
      plan = undefined
    }
  }

  const live = createAttachedTurnStream({
    provider: request.provider,
    sessionId: request.nativeThreadId,
  })

  try {
    const result = await deliverAttachedTurn({
      provider: request.provider,
      nativeThreadId: request.nativeThreadId,
      prompt: request.prompt,
      cwd: workspace.path,
      // 6.62.0: the session's own posture, carried by `plan`. The adapter refuses any other
      // policy word, validates the plan, and still bans every bypass flag but the one the
      // plan's allowance names, at both of its checks (plan 3.1).
      policy: 'session_posture',
      plan,
      abortSignal: request.abortSignal,
      deps: {
        // 6.62.0 /qa (Q4): the child is about to start, every gate passed (a Continue or a
        // queue drain): no earlier desk-cancel marker may deny COS's own turn.
        ...clearingHaltOnSpawn(base, request.nativeThreadId, 'continue'),
        // 6.62.0 /qa (W5): full access is re-checked against Codex's own trust at the spawn.
        codexFolderTrusted: cwd => codexFolderTrustedNow(cwd),
        // `startMs` is deliberately unused: the adapter already probed it as a GATE
        // (a null there aborts before this is reached), and the route probes again
        // as the recorder. One record, one authority.
        recordSpawn: (pid: number, _startMs: number) =>
          request.onSpawn(pid) ? 'recorded' : 'route_refused_ownership',
        observeStdout: chunk => live.observeStdout(chunk),
      },
    })
    // `done` only for a turn the adapter proved landed. Anything else is `idle`: the
    // session stopped working, and claiming a completion we could not verify is the
    // kind of invention the rest of this feature refuses to make.
    live.finish(result && typeof result === 'object' && (result as { ok?: unknown }).ok === true ? 'done' : 'idle')
    return result
  } catch (error) {
    live.finish('idle')
    throw error
  }
}

/**
 * The shim for FORK — the action seventeen refusal strings in this feature already
 * recommend, and which until 6.29 existed nowhere in the server or the app.
 *
 * Deliberately much thinner than the attached shim above, and every difference is
 * load-bearing:
 *
 *  - NO PREFLIGHT. `realAttachedTurnDeps` takes an occupancy re-check because it is
 *    about to APPEND to a thread someone may have open on their desktop. A fork
 *    appends to nothing: verified byte-for-byte on both providers on 2026-08-16,
 *    source sha256 unchanged across the run. A live desktop owner must therefore
 *    NOT block a fork — gating it here would refuse at exactly the moment fork is
 *    the only path the user has left.
 *  - NO `onSpawn` HAND-BACK. The turns route owns its own ledger record because it
 *    holds the `recordedPids` list that its `finally` releases from. The fork route
 *    holds no such list, so `fork-thread.ts` records and releases the child itself,
 *    exactly once, on every exit path — which keeps the recorded:released ratio the
 *    operator reads for leak detection at 1:1.
 *  - A WATERMARK IS SUPPLIED, and it is the point. `nativeHead` of the SOURCE, read
 *    once before the spawn and once after the child settles, is what turns "a fork
 *    does not touch the original" from a promise into a checked property. It is
 *    SYNCHRONOUS (native-head.ts:491), which is what lets the module read the
 *    baseline at the spawn boundary without an await. Unwired, the module can only
 *    ever report `unverified`, and it would report that honestly rather than
 *    claiming a verification it never performed.
 */
const forkThreadForRoute = async (request: {
  provider: 'claude' | 'codex' | 'cursor'
  nativeThreadId: string
  prompt: string
  cwd: string
  policy: 'read_only'
}): Promise<unknown> => {
  // 6.62.0 (D4, plan 3.7): Cursor has no native fork, so its "fork" is a NEW read-only chat
  // whose first prompt carries a bounded bundle of the source, then the message, on the
  // session's own model. Claude and Codex are unchanged.
  let prompt = request.prompt
  let cursorModel: string | null = null
  if (request.provider === 'cursor') {
    const prepared = await prepareCursorFork(request.nativeThreadId, request.prompt, {
      transcriptPath: threadId => attachedWorkspaceDeps.transcriptPath('cursor', threadId),
      readTurns: async (path, limit) => (await readRecentSessionTurns('cursor', path, limit)).turns,
      readTitle: async path => {
        const parsed = await parseAgentSession('cursor', path)
        return { title: parsed.display_label || null, firstPrompt: parsed.first_prompt || null }
      },
      sessionModel: async (threadId, path) => {
        const facts = await resolveSessionContinueFacts({ provider: 'cursor', threadId, transcriptPath: path, cwd: request.cwd }, continueFactsDeps)
        if (facts.plan?.provider === 'cursor' && facts.plan.matched) return facts.plan.model
        return facts.reportedModel && continueFactsDeps.isKnownCursorModel(facts.reportedModel) ? facts.reportedModel : null
      },
      maxChars: MAX_PROMPT_CHARS,
    })
    prompt = prepared.prompt
    cursorModel = prepared.cursorModel
  }
  return forkThread({
    ...request,
    prompt,
    ...(cursorModel ? { cursorModel } : {}),
    deps: forkDepsClearingIdleHalt(request.provider, request.nativeThreadId),
  })
}

/**
 * 6.62.0 /qa (Q4): the fork deps, with the source thread's halt marker cleared at the spawn,
 * but ONLY when no desk run is working there. A fork has no occupancy gate (it may run while
 * the desk works), and clearing then would undo the person's own cancel.
 */
function forkDepsClearingIdleHalt(provider: 'claude' | 'codex' | 'cursor', threadId: string) {
  return clearingHaltOnSpawn(realForkDeps((p, id) => nativeHead(p, id, nativeHeadDeps)), threadId, 'fork', () => {
    const reason = threadOccupancy(provider, threadId, occupancyProbes, occupancyDirs).reason
    return reason !== 'native_thread_working' && reason !== 'live_desktop_process'
  })
}

// API routes
app.use('/api', healthRouter)
// X1 (iPhone pings, one-ping proof): subscribe, list, remove, and one explicit test ping. ONLY with COS_WEB_PUSH on at
// boot (default off): off, none of these paths exists, no key is made and nothing goes to Apple's push service.
const webPushProductionOn = webPushProductionEnabled()
let webPushStore: WebPushStore | null = null
if (webPushEnabled()) {
  webPushStore = new WebPushStore(dataPath('push'))
  app.use('/api', createWebPushRouter({
    store: webPushStore,
    productionEnabled: webPushProductionOn,
    // A phone subscribes from Control Web over https on 3143 (this Mac's ts.net name, or its IP).
    originAllowed: origin => isAllowedNetworkOrigin(origin, { selfDnsName: webKeySelfDnsName(), allowedPorts: [HTTPS_PORT] }),
  }))
  // health's features.webPush: true only now that the routes exist.
  markWebPushRoutesMounted()
}
app.use('/api', diagRouter)
// 6.50.3: the referee between copies of the COS Glasses app (routes/client-instance.ts).
// Mounted BEFORE transcribeStreamRouter: it notes each meeting chunk on its way past.
app.use('/api', createClientInstanceRouter({ owners: clientInstanceOwners }))
// G2 authority Tier 1: read-only provenance for one delivered turn (verify_g2_turn.py asks it).
app.use('/api', createG2TurnsRouter({ provenance: g2Provenance, apiToken: () => API_TOKEN }))
// 6.99.31: the enrolled phone key registry and ceremony. Not a route at all while COS_WEB_KEY_AUTHORITY is off,
// except (7.0.9) the anchor status and registration routes with COS_WEB_KEY_ANCHOR_BOOTSTRAP on (routes/web-key.ts).
// Nothing else in this file reads that switch: the 3144 listener, its integrity and the cookie ports stay on the authority.
app.use('/api', createWebKeyRouter({
  activation: webKeyActivation,
  authority: webKeyAuthority,
  enrollments: webKeyEnrollments,
  isWebRequest: req => g2Provenance.originOf(req).origin.client === 'web',
  // 7.0.108: a signed-in browser on this Mac is told approvals are not available here (403), never 401. Admits nothing.
  hasWebSession: req => g2Provenance.originOf(req).origin.webSession === true,
  apiToken: () => API_TOKEN,
  selfDnsName: webKeySelfDnsName,
  // 7.0.14: a boot-time miss of the tailnet name is looked up again (bounded) instead of answering `origin: null`.
  refreshSelfDnsName: () => tailnetSelf.refreshIfMissing(),
  expectedOrigin: () => webKeyAuthority.deps.expectedOrigin(),
  integrityStatus: () => ({ ...(webControlIntegrity?.status() ?? { enabled: false }), signer: webKeySignerIntegrity?.status() ?? null }),
  // SR-04: an authenticated status read may start one bounded re-check (lib/web-key-signer-tls.ts statusRead).
  signerTls: () => webKeySignerTls?.statusRead() ?? null,
  // SR-15: signerBindFixVersion, signerBind and certDisclosure in every status answer (and a token-only answer when off).
  signerFacts: webKeySignerFacts,
  // Phase 3: the phone's key steps and the handoff claim answer only on the 3144 signer listener.
  isSignerRequest: req => req.socket?.localPort === WEB_KEY_SIGNER_PORT,
  handoffs: webKeySignHandoffs,
  reviewBindingHead: bindingId => {
    const binding = agentSessionBindingRegistry.get(bindingId)
    if (!binding) return null
    const raw = nativeHead(binding.provider, binding.nativeThreadId, nativeHeadDeps)
    const baseline = sharedTargetGuard.acknowledgedHead(bindingId) ?? binding.nativeHeadAtAttach
    return raw && baseline ? { current: opaqueRevision(raw), baseline } : null
  },
  resolveBinding: bindingId => {
    const b = agentSessionBindingRegistry.get(bindingId)
    return b ? { provider: b.provider, sessionId: b.nativeThreadId, epoch: b.epoch, targetKey: b.targetKey } : null
  },
}))
app.use('/api', createQueryJobsRouter(queryJobCoordinator, {
  prepareAdmission: preparePublicDurableQueryAdmission,
}))
// 6.99.19 Prep: notes and files before a call. A run is an ordinary durable query job (the web Ask admission); files reach a
// meeting only through an explicit bind (lib/prep-runtime.ts).
app.use('/api', createPrepRouter(new PrepRuntime({
  jobs: {
    prepare: preparePublicDurableQueryAdmission,
    submit: raw => queryJobCoordinator.submit(raw),
    byClient: (clientJobId, generation) => queryJobCoordinator.getByClientGeneration(clientJobId, generation),
  },
})))
const workReviewRuntime = createDefaultWorkReviewRuntime()
app.use('/api', createWorkReviewsRouter(workReviewRuntime))
// Work handoff requests (6.59.0): the glasses ask for Work to start and COS Control claims them. Optional: a bad
// journal answers 503 and `capabilities.requests: 0`, never blocks boot. The server runs no provider for a request.
const workHandoffRequestStore = createOptionalWorkHandoffRequestStore(() => new WorkHandoffRequestStore(dataPath('work-handoff-requests')))
// One bounded board read (5 s) shared by the glasses' Work glances and the request inbox; GET /api/work-board primes it.
const workBoardReader = createWorkBoardReader(() => listBoard())
// Drop it P2: a card written through this server kicks the resolution poll (a few seconds, one poll per burst) instead
// of waiting up to 2 minutes. Mounted before the Work and tasks routers so it sees their answers; it never changes them.
app.use(['/api/work-board', '/api/tasks'], (req, res, next) => {
  if (req.method !== 'GET') res.on('finish', () => { if (res.statusCode < 300) dropP2.runtime()?.kickPoll() })
  next()
})
app.use('/api', createWorkBoardRouter({ readBoard: workBoardReader, requests: () => handoffRequestCapabilities(workHandoffRequestStore, Date.now()) }))
app.use('/api', createWorkHandoffRequestsRouter({ store: workHandoffRequestStore, readBoard: workBoardReader }))
// The Today summary for COS Control Web (6.99.26 candidate): Haiku, off unless switched on, with its own caps and breaker.
// 2026-11-09: the brief reads the DATED board (when each card last moved), through its own bounded, shared reader.
const datedWorkBoardReader = createWorkBoardReader(() => listBoardWithDates())
app.use('/api', createTodayBriefRouter({ brief: defaultTodayBrief(getTranscriptionSessionLiveness), board: () => datedWorkBoardReader.read(60_000, 3_000).catch(() => null), context: (keys, into) => readSessionContext(keys, into), calendar: () => calendarToday() }))
// Work intake (6.57.0): meeting-derived suggestions, asks and review items. Optional: a bad journal never blocks boot.
const workIntakeStore = createOptionalWorkIntakeStore(() => new WorkIntakeStore(dataPath('work-intake')))
app.use('/api', createWorkIntakeRouter({ store: workIntakeStore }))
// Jev key (Control Settings), Continue/Fork/New session recommendations for Work tasks (6.57.0) and meeting reviews
// (6.57.1), and the Work completion check (6.58.0).
app.use('/api', createJevRouter(workReviewRuntime ? { review: async id => workReviewRuntime.peek(id) } : {}))
// Work search by meaning (6.65.0, Control 0.5.259): one Jev Choice over the board's cards, with its own cap, switch and breaker.
app.use('/api', createDecisionProviderRouter())
app.use('/api', createSubqKeyRouter())
// 7.0.132 local model updates: recommended Ollama models for this Mac and one background download (routes/ollama-library.ts).
app.use('/api', createOllamaLibraryRouter())
app.use('/api', createWorkSearchRouter())
// Drop it P1 (6.100 candidate): the pinned COS chat's drops, receipts and History. Off by default (COS_DROP_IT or
// PUT /api/drops/settings); its stores open on first use, so an install with it off writes nothing. The router is one
// Jev request per drop with its own cap (COS_DROP_DAILY_TOKENS), ledger, breaker and switch (COS_DROP_ROUTER).
// 6.99.11: P2 settings (data/drop-p2-settings.json), read through a 15 s cache; a PUT updates it at once.
const dropP2Settings = createP2SettingsReader()
const dropService = lazyDropService(() => openDropService(part => dataPath(part), {
  p2Settings: () => dropP2Settings.read(),
  router: createDropRouter(),
  writers: createBridgeDropWriters(),
  timezone: () => serverTimezone(),
  // 6.99.13: a drop's files are pinned in the media store (lib/drop-attachments.ts); Undo removes them.
  attachments: mediaDropAttachments(() => getMediaStore()),
  askLookup: async (clientJobId, generation) => {
    const job = await queryJobCoordinator.getByClientGeneration(clientJobId, generation)
    return job ? { status: job.status, response: job.response, sessionId: job.sessionId } : undefined
  },
}))
// Drop it P2 (6.99.11 candidate): pings, reminders and follow-ups, running only while Drop it is on (checked at boot and
// each minute). It reads signals that already exist (calendar, Work intake, the board, the Work journal, the thread and
// signal caches) and calls no model; History search by meaning shares the drop router's Jev client and cap.
const dropP2 = createDropP2Boot({
  enabled: () => dropItEnabled(),
  service: dropService,
  pingRoot: dataPath('pings'),
  make: (stores, pingState) => createDropP2Runtime({
    ...stores, pingState,
    ...(webPushStore && webPushProductionOn ? { phoneBanner: (b: Parameters<typeof sendBannerPush>[1]) => sendBannerPush(webPushStore!, b) } : {}),
    timezone: () => serverTimezone(),
    nextEvent: async () => { const r = await fetchNextEvent(); return r.read ? r.event : undefined },
    intakeOpen: () => workIntakeStore?.open(),
    scriptsDir: COS_SCRIPTS_DIR,
    board: () => workBoardReader.read(60_000, 5_000),
    journal: () => { const j = readWorkJournal(); return j.available ? journalReceiptsLite(j.receipts) : undefined },
    emitLens: event => { emitDisplay(event) },
    // Quiet while the server drains for an update or restart, as the morning brief is.
    paused: () => gracefulShutdownStarted || !maintenanceAdmissionsOpen(),
    settings: () => dropP2Settings.read(),
    // 7.0.53: the merged Reply ready banner re-checks each held reply against the session's hook signal and open asks at release.
    replyStillNew: reply => replyStillNewFromSignal(sessionSignalStore.get(reply.sessionId), reply, !!peekTurnEndAsk(reply.sessionId)),
  }),
})
const sessionReplyPings = createSessionReplyPings({
  initial: sessionSignalStore.snapshot(),
  waiting: id => !!peekTurnEndAsk(id),
  signal: id => sessionSignalStore.get(id),
  // 7.0.53 (W1's Reply ready row): the session's listed title (exact id only) and this turn's reply text go to the feed item, cleaned
  // there; the reply stays UI data (excerpt), never in the item's title or line.
  deliver: reply => { if (!gracefulShutdownStarted && maintenanceAdmissionsOpen()) dropP2.runtime()?.pushAgent({ ...reply, title: sessionTitleExact(reply.sessionId), reply: sessionSignalStore.get(reply.sessionId)?.lastReply }) },
})
sessionSignalStore.subscribe((signal, env, child) => sessionReplyPings.observe(signal, env, child))
sessionSignalStore.subscribeObservations((signal, env, child) => sessionReplyPings.observe(signal, env, child))
// The turn after Send to session ended: its held drop gets one follow-up (replied, or stopped). Never throws.
sessionSignalStore.subscribe((signal, env, child) => {
  try {
    const outcome = sessionTurnOutcome(env.event, child)
    if (outcome) dropP2.runtime()?.onSessionTurn(signal.sessionId, outcome, env.ts)
  } catch { /* a follow-up is never worth breaking another subscriber */ }
})
const dropSearcher = new DropHistorySearcher(sharedDropJevClient())
app.use('/api', createDropsRouter({
  enabled: () => dropItEnabled(),
  service: dropService,
  p2: () => dropP2.runtime(),
  search: () => dropSearcher,
  p2Settings: dropP2Settings,
  routerStatus: () => {
    const status = sharedDropJevClient().status()
    return { on: dropRouterEnabled(), dailyCap: dropDailyCap(), usedToday: status.usedToday, breakerOpenUntil: status.breakerOpenUntil }
  },
  // 6.99.10: Work items in Your move count toward `waiting` (plan section 12). The board read is the one Work's own
  // glances share (10 s old at most, 3 s bound), and the count is kept 30 s, so the summary poll adds no bridge load.
  yourMove: createYourMoveCounter({
    journal: () => readWorkJournal(),
    rows: () => workBoardReader.read(10_000, 3_000).catch(() => null),
    sessionActivity: ids => workSessionActivity(ids),
  }),
}))
// 6.99.16: the COS thread (routes/cos-thread.ts): one size-capped conversation behind the COS chat's Ask, with a
// ledger to recover and search it. Gated with Drop it; its store opens on first use, so an install with it off writes
// nothing. It reads the Claude Code log tail of the thread's session and the drop store; it calls no model.
// 7.0.55 (lib/cos-route-links.ts): this server as a reader could have reached it: loopback, its own addresses (LAN and
// tailnet), its host name and its tailnet name, on its two ports. Read again at most once a minute.
let cosSelfHostsCache: { at: number; value: SelfHosts } | null = null
function cosSelfHosts(): SelfHosts {
  const now = Date.now()
  if (cosSelfHostsCache && now - cosSelfHostsCache.at < 60_000) return cosSelfHostsCache.value
  const hosts = new Set<string>(['127.0.0.1', 'localhost', '[::1]'])
  try { for (const list of Object.values(networkInterfaces())) for (const a of list ?? []) hosts.add(a.family === 'IPv6' ? `[${a.address.toLowerCase()}]` : a.address) } catch { /* loopback only */ }
  try { const h = hostname().toLowerCase().replace(/\.$/, ''); if (h) { hosts.add(h); if (!h.endsWith('.local')) hosts.add(`${h}.local`) } } catch { /* no host name */ }
  const name = tailnetSelf.currentSelfDnsName()
  if (name) hosts.add(name.toLowerCase().replace(/\.$/, ''))
  const value = { hosts, ports: new Set([String(PORT), String(HTTPS_PORT)]) }
  cosSelfHostsCache = { at: now, value }
  return value
}
const cosThread = lazyCosThread(() => new CosThread({
  dir: dataPath('cos-thread'),
  sentMediaFor: (sessionId, clientJobId, generation) => chatSentMedia(
    findExchangesByJobIdentity(sessionId, { clientJobId, generation }).find(e => e.role === 'user')?.attachments,
  ),
  projectAnswer: answer => projectCosRouteLinks(answer, cosSelfHosts()),
  context: claudeContextReader({ sessionExists: id => !!getSessionRaw(id), nativeFor: id => getCliSessionId(id) }),
  nativeFor: id => getCliSessionId(id),
  drops: (since, limit) => (dropService()?.recentDrops(since, limit) ?? []).map(d => ({ text: d.text, createdAt: d.createdAt, filed: describeDropFiling(d) })),
  answerFor: (sessionId, clientId, messageNo) => {
    const exchanges = getSessionRaw(sessionId)?.exchanges ?? []
    const id = clientId.toLowerCase()
    const hit = exchanges.find(e => e.role === 'assistant' && (e.clientJobId === id || (messageNo !== null && e.globalMsgNum === messageNo)))
    return hit?.content
  },
}))
app.use('/api', createCosThreadRouter({ enabled: () => dropItEnabled(), thread: cosThread,
  fileSources: (entry, generation) => threadFilePreviews(entry, generation, (id, gen) => queryJobCoordinator.getByClientGeneration(id, gen)),
}))
// Find a session by meaning (Control 0.5.363): consent per provider, its own ledgers and breakers (lib/session-find.ts).
app.use('/api', createSessionFindRouter())
app.use('/api', createWorkChatRouter())
// Ask proposes a Work plan; Control remains the sole owner of assignment sends.
app.use('/api', createAskWorkPlanRouter())
// 6.83.0 Work orchestrator: Control's Work snapshot, the planner input and plan usage (docs/work-orchestrator.md).
app.use('/api', createWorkOrchestratorRouter())
// 6.83.0 lens plans: the lens records a plan and may ask for it to be sent; COS Control pulls, sends and reports.
app.use('/api', createWorkLensRoundsRouter())
app.use('/api', queryRouter)
// The scheduled start-of-day brief: settings, status, run-now. Same auth as
// every other settings route; the brief itself is an ordinary durable job.
app.use('/api', createMorningBriefRouter(getMorningBriefScheduler))
// 6.82.0: every routine (the brief first, then skill routines), each with its own cap, switch and breaker.
app.use('/api', createRoutinesRouter(getRoutineRegistry, routineSkillCatalog))
app.use('/api', providerProofRouter)
app.use('/api', transcribeRouter)
// Ported from cos-glasses-app in 6.24.0. The companion's Sessions tab has been
// calling this and getting a 404 since the managed-runtime cutover.
app.use('/api', sessionIndexRouter)
// Claude + Codex + Cursor transcripts from this Mac. Same 7-day window as Control.
app.use('/api', agentSessionsRouter)
// Step 2a (Sessions chat-style layout): COS folders, COS pins and renamed titles. Additive; an older server 404s these.
app.use('/api', createSessionOrganizerRouter())
// The live view of one of those sessions. Four segments ending in a literal `stream`,
// so it cannot shadow the three-segment transcript route above or the bindings
// router's `/attachability` below. READ-ONLY, and deliberately NOT behind
// COS_THREAD_ATTACH_ENABLED -- see the header of the route for why.
app.use('/api', agentSessionStreamRouter)
// 7.0.1 live state: ONE change feed per open Control Web page (docs/live-events-contract.md). Ids, states, counts
// and times only. COS_WEB_LIVE_EVENTS=0 registers no route (404), so the page polls exactly as before. The hub reads
// nothing and ticks never while no stream is open; its reply counter is one Map increment per Stop.
if (liveEventsEnabled()) {
  const liveEventsHub = new LiveEventsHub({ sources: realLiveSources({ broker: () => permissionBroker }) })
  app.use('/api', createLiveEventsRouter({ hub: liveEventsHub }))
}
// Presence view of Claude Code sessions on this Mac. Dark unless
// COS_CLAUDE_SESSIONS_ENABLED=1 — it projects another product's 0700 state dir.
app.use('/api', claudeSessionsRouter)
app.use('/api', createSessionHooksRouter({ port: PORT }))
// 6.52.0: the permission broker's client API (the hook's door is mounted before the /api
// gate, above). Behind the API token; a poll counts as a live answerer only with
// `?client=glasses|phone`.
// 6.99.12: COS Control Web reads the questions with its browser session, checked exactly as the /api gate checks it.
const webSessionCookieAuthorized = (req: express.Request): boolean => isWebSessionAuthorized(req, API_TOKEN, {
  selfDnsName: tailnetSelf.currentSelfDnsName(),
  allowedPorts: [PORT, HTTPS_PORT],
})
app.use('/api', createSessionQuestionsRouter({ broker: permissionBroker, apiToken: () => API_TOKEN, webSessionAuthorized: webSessionCookieAuthorized }))
// Phase 0 of Continue Original Agent Thread: can COS write into a desktop thread
// without colliding with a live writer? Read-only — it answers, it never attaches.
// Registered AFTER agentSessionsRouter deliberately: its paths are 2 and 4 segments
// (`/agent-sessions/bindings`, `/agent-sessions/:provider/:threadId/attachability`)
// and cannot shadow that router's `/agent-sessions/:provider/:id` transcript route.
// ---------------------------------------------------------------------------
// QUEUED THREAD TURNS
// ---------------------------------------------------------------------------
// A turn spoken at a thread that is busy right now is PARKED instead of refused, and
// delivered when the thread frees. the user, 2026-08-17: "if there's a session that's
// still running, that would just put it into the queue the same way that the user has
// the ability to do so."
//
// Registered only when attach is enabled, on the SAME flag as the write routes: a
// queue whose delivery path does not exist would accept turns it can never send.
//
// DELIVERY GOES BACK IN THROUGH THE FRONT DOOR, over loopback to this server's own
// attach + turn routes. Those two carry the occupancy gate, the target fence, the
// per-target claim, the divergence watermark, the idempotency ledger and the child-pid
// accounting; a second copy of that sequence in a background worker is a second place
// for the gate to drift. One request per delivered turn, at a handful of turns a day,
// buys the guarantee that the queue CANNOT weaken the gate even by accident.
// ONE guard, owned here, because the thread-turn queue below is wired BEFORE the
// bindings router and still has to see a fence. When the router made its own, the
// queue read an empty one: a fenced target reported attachable, the drainer
// ATTEMPTED, the attach route refused `native_target_fenced`, and five of those
// retired the queued turn in about two minutes. That is the identical failure the
// binding note in `occupancy` below records, one layer over.
const sharedTargetGuard = new TargetGuard(
  process.env.COS_THREAD_FENCE_DURABLE === '1'
    ? { load: readFences, save: writeFences }
    : null,
)

// 6.78.0 (P3): one live-turn transport for the turns route's live hop and Sessions steer,
// so the health counters see both. And what a steer needs to know about a Claude session:
// a peer inbox it can be reached through, and whether it is held on a dialog (hooks).
const liveTurnDeliverer = makeLiveTurnDeliverer(nativeHeadDeps)
const steerDeps = {
  deliverLiveTurn: liveTurnDeliverer,
  steerProbe: (_provider: string, threadId: string) => ({
    peerInbox: selectPeerInbox(threadId, readPeerInboxRecords(), pid => cosSpawnedPids().has(pid)) !== null,
    waitingOnPrompt: sessionHooksEnabled() ? (signalFor(threadId)?.waiting ?? null) !== null : false,
  }),
}
/** The attempt journal (the binding registry): Sessions steer, steer mid-turn and the drain stamp. */
const queueAttemptJournal = {
  begin: (provider: string, threadId: string, clientTurnId: string, mode: 'turn' | 'steer', now: number) =>
    agentSessionBindingRegistry.beginAttempt(provider, threadId, clientTurnId, mode, now),
  settle: (provider: string, threadId: string, clientTurnId: string, exit: 'sent' | 'not_sent' | 'unknown', now: number) =>
    agentSessionBindingRegistry.settleAttempt(provider, threadId, clientTurnId, exit, now),
}
/** The bounded transcript tail the reconcile and the receipts read evidence from. */
const QUEUE_EVIDENCE_TAIL_BYTES = 4 * 1024 * 1024
const queueEvidenceLines = (provider: string, threadId: string): readonly string[] | null =>
  provider === 'claude' || provider === 'codex'
    ? readTranscriptTailLines(transcriptPathFor(provider, threadId, nativeHeadDeps), QUEUE_EVIDENCE_TAIL_BYTES)
    : null
const queueAttempt = (provider: string, threadId: string, clientTurnId: string) =>
  agentSessionBindingRegistry.attemptFor(provider, threadId, clientTurnId)

const queueTurnEvidence = makeQueueTurnEvidence({
  signalFor: threadId => signalFor(threadId),
  registryIdleAfterStop: (threadId, stopAt) => registryIdleAfterStop(threadId, stopAt),
  deskEndedAt: threadId => deskTurnEndedAt(threadId),
  transcriptMtimeMs: (provider, threadId) => {
    const read = occupancyProbes.transcriptMtimeMs
    const value = typeof read === 'function' ? read(provider as 'claude' | 'codex', threadId) : null
    return typeof value === 'number' ? value : null
  },
  transcriptVerdict: (provider, threadId) =>
    transcriptTurnVerdict(provider as 'claude' | 'codex', transcriptPathFor(provider as 'claude' | 'codex', threadId, nativeHeadDeps)),
  threadCancel: (provider, threadId) => threadCancel(provider, threadId),
  openTurnCeilingMs: OPEN_TURN_CEILING_MS,
  now: () => Date.now(),
})

// Steer mid-turn (COS_STEER_MIDTURN): the park route asks for a drain pass at once. The kick is
// made below, after the deps it drains with; until then (and with attach off) this does nothing.
let kickQueueDrain: ((threadId: string) => void) | null = null

if (threadAttachEnabled()) {
  const queueDeps = {
    // TWO GATES, ONE ANSWER. `threadOccupancy` sees FOREIGN holders -- another app on
    // the Mac writing the transcript. It does not, and cannot, see COS's OWN bindings:
    // `OccupancyReason` has no `native_target_busy` member, because that refusal is
    // produced only by the binding registry inside `bindings.create`.
    //
    // That gap is what trapped the user on 2026-08-18. Continue refused
    // `native_target_busy` (a live COS binding held the thread), the client armed the
    // queue, he dictated -- and this gate, asking occupancy alone, answered
    // `attachable: true`, so the route replied `409 thread_free` ("Pick Continue again
    // to send it"). Continue refused identically. A closed loop for the 30-minute
    // binding TTL, with the refusal copy telling him to "detach that one first" -- an
    // action with no endpoint.
    //
    // It also burnt the delivery ceiling: the drainer saw `attachable` and ATTEMPTED,
    // the attach route refused, and five of those retired the turn in ~2 minutes. With
    // the binding visible here, `drainDecision` returns 'hold' instead and no attempt
    // is spent -- so this single change closes the loop AND the attempt burn.
    occupancy: (provider: string, threadId: string) => {
      try {
        const v = threadOccupancy(provider, threadId, occupancyProbes, occupancyDirs)
        if (v.attachable !== true) return { attachable: false, reason: v.reason ?? null }
        // Occupancy is happy; ask the registry the question it cannot answer, with
        // the SAME predicate the attach route's `create` applies (6.49.1): a pinned
        // holder, or one touched within `IDLE_LEASE_YIELD_MS`, is busy; an idle lease
        // past that is one the attach will supersede, so the drainer must not hold
        // behind it. Until 6.49.0 this read `getByThread` (any live lease blocks), and a
        // follow-up queued after a completed Continue waited out the full 30 min TTL.
        if (agentSessionBindingRegistry.attachBlocked(provider, threadId, Date.now())) {
          return { attachable: false, reason: 'native_target_busy' }
        }
        // THE FENCE, for the same reason the binding is here and not one layer down.
        // This is ADVISORY: the attach route stays the authority that refuses. Saying
        // it here only means the drainer holds instead of spending an attempt, and a
        // turn can wait out a fence that a person will clear.
        const fenced = sharedTargetGuard.fencedReason(targetKey(provider, threadId))
        if (fenced !== null) return { attachable: false, reason: fenced }
        return { attachable: true, reason: null }
      } catch {
        // A throwing probe is not an open door.
        return { attachable: false, reason: 'probe_failed' }
      }
    },
    // 6.53.3: the two turn questions live in lib/queue-turn-evidence.ts, where a test drives
    // them against the real drain decision. What a cancel on the thread may conclude now
    // depends on what it was aimed at (review A1): a killed COS child's silence ends its
    // turn; a desk run's silence does not, until the desk itself says the run is over.
    turnEnded: queueTurnEvidence.turnEnded,
    turnOpen: queueTurnEvidence.turnOpen,
    activity: (provider: string, threadId: string): 'working' | 'idle' | 'unknown' => {
      try {
        const read = occupancyProbes.transcriptMtimeMs
        return typeof read === 'function'
          ? holderActivity(read(provider as 'claude' | 'codex', threadId), Date.now())
          : 'unknown'
      } catch {
        return 'unknown'
      }
    },
    deliver: (turn: QueuedThreadTurn) => deliverQueuedTurnOverLoopback(turn, PORT, API_TOKEN, t => g2Provenance.issueCarry(t)),
    provenance: g2Provenance,
    // 6.78.0 (P3): the restart reconcile, the attempt journal and Sessions steer.
    bootId: serverMetrics.bootId,
    deliveryEvidence: makeDeliveryEvidence({
      ledgerOutcome: (provider, threadId, clientTurnId) => {
        const result = agentSessionBindingRegistry.findTurnForTarget(provider, threadId, clientTurnId)?.result
        return result && typeof result === 'object' && typeof (result as { outcome?: unknown }).outcome === 'string'
          ? (result as { outcome: string }).outcome
          : null
      },
      attempt: queueAttempt,
      transcriptLines: queueEvidenceLines,
      codexQueueTexts: async threadId => (await nativeQueueControl.list(threadId))
        .map(row => plainQueueText(row))
        .filter((text): text is string => typeof text === 'string'),
    }),
    ...steerDeps,
    attempts: queueAttemptJournal,
    // 6.53.0: parked turns hold for two minutes after a cancel on their thread.
    cancelHoldUntil: (provider: string, threadId: string) => cancelHoldUntilFor(provider, threadId),
    // 6.62.0 (W14): a busy Agent CLI chat's parked turn drains here (no Stop hook fires for `-p`).
    cursorCliChat: (threadId: string) => continueFactsDeps.cursorChatDir(threadId) !== null,
    kickDrain: (threadId: string) => { kickQueueDrain?.(threadId) },
    now: () => Date.now(),
  }
  app.use('/api', createThreadTurnQueueRouter(queueDeps))
  // The Cursor Stop door is mounted before the /api gate and the body parser (see there).

  // Every 20s. Fast enough that a freed thread drains while the user is still looking
  // at the pending row, slow enough to be nothing: the sweep does no work at all when
  // no queue file exists. Unref'd so it never holds the process open.
  //
  // 6.48.1: the timer and the hooks' Stop share ONE in-flight guard (`thread-drain-kick`),
  // so a Stop landing mid-sweep folds into exactly one follow-up pass and a sentence is
  // never delivered twice. A Stop kicks only when a queue file names that session. A
  // SubagentStop does NOT kick (QA, 2026-09-15): a background sub-agent finishing after
  // the tab's Stop is answered by the model in a turn of its own, whose Stop kicks; and
  // neither the hook short-circuit nor the B6 clause vouches for a session whose newest
  // event is a SubagentStop, so a kick there could only fall through to the 30 s backstop.
  const drainKick = createDrainKick({
    drain: () => drainAllThreads(queueDeps),
    queuedThreadIds: () => queuedThreadKeys().map(k => k.threadId),
  })
  registerDrainKickStats(() => drainKick.stats())
  // The same in-flight guard as the timer and the Stop hooks: a park never starts a second pass.
  kickQueueDrain = threadId => { drainKick.kick(threadId) }
  const queueDrainTimer = setInterval(() => { void drainKick.sweep() }, 20_000)
  queueDrainTimer.unref()
  if (sessionHooksEnabled()) {
    sessionSignalStore.subscribe((signal, env, child) => {
      // The rule is `kickPlanFor` (pure, pinned in thread-drain-kick.test.ts). The Stop is
      // not the engine's end of turn: that is the registry flipping idle once every Stop
      // hook has returned (12-38 s on this Mac). Wait for it, then sweep; a session with
      // no registry record (a print run that exited) is ready at once.
      const plan = kickPlanFor(signal, env.event, env.ts, child)
      if (!plan) return
      if (plan.kind === 'kick') drainKick.kick(signal.sessionId)
      else drainKick.kickWhen(signal.sessionId, () => registryIdleAfterStop(signal.sessionId, plan.stopAt) !== false)
    })
  }
}

app.use('/api', createAgentSessionBindingsRouter({
  provenance: g2Provenance,
  // Durable fences (6.36.10), OFF BY DEFAULT.
  //
  // The fence is the one piece of state whose loss writes twice into a real
  // conversation, so persisting it is the right direction. But durability
  // without a reachable release is a REGRESSION, not a fix: today "Restart
  // Server" in COS Control clears a fence, and making it survive restarts with
  // no operator surface in Control turns an 8-second annoyance into a
  // permanently dead thread that needs a terminal to clear. the user, 2026-08-12:
  // "we couldn't do anything without bash, that shouldn't be the case."
  //
  // So the storage ships inert. GET /agent-sessions/fences and
  // POST /agent-sessions/fences/release work either way — which already removes
  // the restart from the recovery path — and this flag flips on once COS Control
  // has a Fences card.
  // The instance the queue's `occupancy` already reads. Constructing a second one
  // here would give the queue a permanently empty fence view.
  guard: sharedTargetGuard,
  fencePersistence: process.env.COS_THREAD_FENCE_DURABLE === '1'
    ? { load: readFences, save: writeFences }
    : undefined,
  probes: occupancyProbes,
  dirs: occupancyDirs,
  now: () => Date.now(),
  resolveTarget: (provider, threadId) => {
    const workspace = resolveAttachedWorkspace(provider, threadId, attachedWorkspaceDeps)
    // Only the fingerprints cross this boundary. The route persists what it is
    // given, and plan 3.3 keeps a filesystem path off anything client-visible.
    return workspace === null ? null : {
      workspaceFingerprint: workspace.workspaceFingerprint,
      sourceFingerprint: workspace.sourceFingerprint,
    }
  },
  nativeHead: (provider, threadId) => nativeHead(provider, threadId, nativeHeadDeps),
  // X1 (7.0.36): a turn-end answer is accepted while its ask is still the session's open one.
  openTurnEndAsk: sessionId => openTurnEndAsk(sessionId),
  turnEndAskAnswered: (sessionId, stoppedAt) => turnEndAskAnswered(sessionId, stoppedAt),
  deliverAttachedTurn: deliverAttachedTurnForRoute as never,
  // 6.49.0: the running session first (Desktop tab or iTerm, same registry record),
  // the resume child second. Reads `COS_CONTINUE_LIVE` per call, so the flag reports
  // on /api/health without a restart and every refusal falls back to the 6.48.2 path.
  deliverLiveTurn: liveTurnDeliverer,
  // 6.51.0: a Codex thread the Codex app holds goes into that app's own queue
  // (`codex queue`), never into a resume child that cannot open a held thread.
  // `COS_CODEX_LIVE_QUEUE=0` restores the 6.50 path.
  deliverCodexLiveTurn: makeCodexLiveDeliverer(),
  // 6.62.0 (plan 3.6, W8): a BUSY thread the Codex app holds takes the same hop, but only
  // while the COS queue holds nothing for it, so a new turn never jumps a parked one. The
  // turn route's clientTurnId ledger is the one idempotency key per turn.
  busyCodexHop: (threadId: string) => codexLiveQueueEnabled()
    && readQueue('codex', threadId, Date.now()).every(turn => turn.status !== 'waiting' && turn.status !== 'delivering'),
  // 6.62.0 (plan 3.12): the attach verdict says what a Continue would run with.
  continueNote: async (provider, threadId, options) => (await resolveSessionContinueFacts({
    provider,
    threadId,
    transcriptPath: attachedWorkspaceDeps.transcriptPath(provider, threadId),
    cwd: resolveAttachedWorkspace(provider, threadId, attachedWorkspaceDeps)?.path ?? null,
    noteAck: options?.noteAck === true,
  }, continueFactsDeps)).note,
  // 6.62.0 /qa (W9): the fixed note when the read misses its budget.
  continueNoteFallback: (provider, options) => fallbackContinueNote(provider, { noteAck: options.noteAck, codexFallbackSandbox: continueFactsDeps.codexFallbackSandbox() }),
  forkThread: forkThreadForRoute,
  // 6.63.0: background forks record their outcome here, so a client that cannot hold a
  // 21-minute request (COS Control, the phone) reads it from GET /api/agent-session-forks/:id.
  // Durable: a restart turns a still-running row into the cautious orphan-possible answer.
  forkJobs: new ForkJobLedger(randomUUID(), fileForkJobPersistence(dataPath('fork-jobs.json'))),
  // The fork's real spawn directory. Separate from `resolveTarget` above, which
  // deliberately yields only fingerprints because plan 3.3 keeps a filesystem path
  // off anything client-visible. Null refuses: never fall back to the server's own
  // working directory, which is wherever the LaunchAgent happened to start.
  // 6.62.0 (W9): a Cursor IDE composer has no spawn spelling; its fork runs in the hook
  // signal's cwd, else the composer's own recorded folder, else the CLI chat's spelling.
  resolveForkWorkspace: (provider, threadId) => provider === 'cursor'
    ? resolveCursorForkWorkspace(threadId, {
        signalCwd: id => signalFor(id)?.cwd ?? null,
        composerWorkspace: async id => (await readComposerFacts([id], continueFactsDeps.cursorComposerDb)).get(id)?.workspace ?? null,
        spawnWorkspace: id => attachedWorkspaceDeps.cursorSpawnWorkspace?.(id) ?? null,
        dirExists: path => attachedWorkspaceDeps.dirExists(path),
      })
    : resolveAttachedWorkspace(provider, threadId, attachedWorkspaceDeps)?.path ?? null,
  // One instance per process. The epoch high-water mark is only monotonic if a
  // single reader owns the durable store, so this must never be constructed twice.
  // `open()` never throws: an unreadable store yields a DEGRADED registry whose
  // `available()` is false, which the route renders as a refusal rather than as an
  // empty list — "nothing is bound" and "the store could not be read" must not
  // look the same.
  bindings: agentSessionBindingRegistry,
  // 6.78.0 (P3): receipts before the claim, and the `steer` field on an attach refusal.
  turnReceipt: makeTurnReceiptLookup({
    queueRows: (provider, threadId) => readQueue(provider, threadId, Date.now()),
    attempt: queueAttempt,
    transcriptLines: queueEvidenceLines,
    bootId: serverMetrics.bootId,
  }),
  sessionSteer: (provider, threadId, gateReason) => (sessionSteerEnabled() ? steerAvailabilityFor(steerDeps, provider, threadId, gateReason) : null),
  // Steer mid-turn: the attachability answer's `midTurn` (null, and absent, with COS_STEER_MIDTURN off).
  sessionMidTurn: (provider, threadId, gateReason) => midTurnAvailabilityFor({ ...steerDeps, attempts: queueAttemptJournal }, provider, threadId, gateReason),
  // 6.53.0: cancel a session run from the lens. The route's own in-flight map answers for
  // a COS turn; these answer for a run at the desk. Read per request, so Install hooks in
  // Control flips `hooks_outdated` to `desk_run` within the status cache's five seconds.
  cancel: {
    deskRunning: sessionId => claudeDeskRunning(sessionId),
    hooksEnabled: () => sessionHooksEnabled(),
    // 6.53.3: installed, or a halt-capable earlier script still in place (`hookHaltReady`).
    hooksReady: () => hookHaltReady(cachedHookStatus()),
    writeHalt: (sessionId, marker) => writeHaltMarker(sessionId, marker),
    settlePermissions: sessionId => permissionBroker.cancelSession(sessionId),
    queuedWaiting: (provider, threadId) => readQueue(provider, threadId, Date.now()).filter(t => t.status === 'waiting').length,
    noteCancelled: (provider, threadId, at, target) => noteThreadCancelled(provider, threadId, at, target),
    // 6.53.3 (review A6): a cancel that landed during a live hand-off whose turn reached the session.
    haltHandedOffTurn: (sessionId, marker, turn) => haltHandedOffTurn(sessionId, marker, turn),
    ledger: row => appendSessionCancelLedger(row),
  },
  // X1 (session catch-up, the build after 7.0.42): GET .../catch-up, read only (lanes/X1_session_refresh_scope.md).
  catchUp: {
    view: (provider, sessionId, opts) => readSessionCatchUpView(provider, sessionId, opts),
    peekAsk: sessionId => peekTurnEndAsk(sessionId),
    asksTracked: () => turnEndAsksTracked(),
    queued: (provider, threadId, now) => readQueue(provider, threadId, now),
    pendingPrompts: sessionId => permissionBroker.peekPendingFor(sessionId),
    bootId: serverMetrics.bootId,
  },
}))
// health's features.sessionCatchUp: the route above exists.
markSessionCatchUpMounted()
app.use('/api', displayRouter)
app.use('/api', transcribeStreamRouter)
app.use('/api', meetingRouter)
// 6.77.0: transcript cleanup settings, screen context, the cleanup ledger and dictionary suggestions.
app.use('/api', createTranscriptCleanupRouter(transcriptCleanupRouteDeps()))
app.use('/api', meetingsRouter)
app.use('/api', memoryRouter)
app.use('/api', threadsRouter)
app.use('/api', skillsRouter)
app.use('/api', openaiKeyRouter)
// Key lanes (plan v4 3.1). Off (the default): every /api/key-lanes path falls through to the
// usual 404, except an authenticated loopback POST /api/key-lanes/enable from COS Control.
app.use('/api', createKeyLanesRouter({ apiToken: () => API_TOKEN }))
// P11: fill the key-lane seams (map writes only; the relay's status seams only while enabled).
wireKeyLanes()
// Fireflies: the key, and importing meetings this Mac did not record (6.47.0).
app.use('/api', firefliesKeyRouter)
app.use('/api', meetingImportRouter)
// The merge engine: what it wants decided, what it did, and its own state (6.47.0).
app.use('/api', meetingSuggestionsRouter)
app.use('/api', meetingActionsRouter)
app.use('/api', meetingEngineRouter)
// v6.3.0 — Message History, cross-day 'reference message N', and history
// recovery for public npx users (previously full-COS-server only).
app.use('/api', messageRefRouter)
app.use('/api', archiveRouter)
app.use('/api', sessionsRouter)
app.use('/api', mediaRouter)
app.use('/api', promptDraftsRouter)
// 6.85.0: Your polish instructions (GET/PUT/DELETE) and the built-in rules view.
app.use('/api', dictationPolishSettingsRouter)
app.use('/api', cliDebugRouter)
app.use('/api', maintenanceRouter)
app.use('/api', ttsRouter)
recoverInterruptedNaming()
app.use('/api', voiceRouter)
app.use('/api', glossaryRouter)
app.use('/api', homeAreaRouter)
app.use('/api', createSttSettingsRouter({ recordingLive: () => isTranscriptionRecordingLive() }))
// 6.95.0: speaker merge shadow mode, read only (GET proposals and status).
app.use('/api', createSpeakerShadowRouter())
app.use('/api', handoffsRouter)
app.use('/api', recoveryRouter)
app.use('/api', promptEditRouter)
app.use('/api', lensGistRouter)
app.use('/api', liveCosAskRouter)
app.use('/api', meetingAskRouter)
app.use('/api', bookmarksRouter)
// 6.63.1: the last good weather and place survive a restart (<data>/welcome-weather.json).
setWeatherPersistence({
  load: () => { const r = loadJsonOrQuarantine<unknown>(dataPath('welcome-weather.json')); return r.status === 'ok' ? r.data : null },
  save: (value) => durableAtomicWriteFileSync(dataPath('welcome-weather.json'), `${JSON.stringify(value)}\n`),
})
app.use('/api', welcomeContextRouter)
app.use('/api', liveCuesRouter)
app.use('/api', tasksRouter)

// OpenAI-compatible endpoint for the G2 Agent (ER "Add Agent")
// Mounted at root — routes are /v1/chat/completions and /v1/models
app.use(openaiCompatRouter)

// Friendly root — this is an API server. The glasses client ships as the Even Hub
// app (the .ehpk), not from here. A browser hitting the host sees a status page.
app.get('/', (_req, res) => {
  res.type('html').send(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>COS Glasses Server</title>' +
    '<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1.25rem;line-height:1.6;color:#111">' +
    '<h1 style="font-size:1.4rem">COS Glasses Server</h1>' +
    '<p>Running. This is the local API for the <strong>COS Glasses</strong> app on Even G2 smart glasses.</p>' +
    '<ul><li>Health: <a href="/api/health">/api/health</a></li>' +
    '<li>Setup guide: <a href="https://www.gotcos.com">gotcos.com</a></li></ul>' +
    '<p style="color:#666;font-size:.9rem">Install the client from the Even Hub, then point it at this server\'s address + token.</p></body>'
  )
})

// 6.78.0: crash-loop parking (lib/boot-resume.ts). One gate per process. It opens its boot
// in startAdmittedRuntime (after the listeners bind, so exits 74 and 75 never count), before
// any boot resume, and gracefulShutdown marks a clean exit first thing, so only boots that
// follow a crash count. A Retry of a parked meeting resumes that one job.
// COS_CRASH_LOOP_PARKING=0 turns it off (default on).
const bootResume = installBootResumeGate(createBootResumeGate({ path: dataPath(BOOT_RESUME_LEDGER_FILE) }), {
  resume: { meeting_finalization: sessionId => resumeMeetingFinalizationJobs({ sessionId }) },
})

// Graceful shutdown persists an interrupted terminal before provider abort.
// The bounded force-exit keeps service managers from hanging forever on a
// broken disk while retaining the previous session/catalog/Whisper cleanup.
let gracefulShutdownStarted = false
async function gracefulShutdown(): Promise<void> {
  if (gracefulShutdownStarted) return
  gracefulShutdownStarted = true
  // 6.78.0: first, before the 8 s force exit can fire. A SIGTERM/SIGINT shutdown (Update
  // Server, kickstart -k, bootout) is not a crash loop even if a later step hangs into exit(1),
  // so the next boot does not count toward crash-loop parking.
  bootResume.markCleanShutdown()
  const forceExit = setTimeout(() => process.exit(1), 8_000)
  forceExit.unref?.()
  await meetingAskRuntime.shutdown()
  stopMorningBriefScheduler()
  stopRoutineScheduler()
  tailscaleNudger.stop()
  webKeySignerTls?.stop()
  webKeySignerKeeper?.stop()
  controlTsnetTls?.stop()
  await workReviewRuntime?.close()
  dropP2.stop()
  workIntakeStore?.close()
  workHandoffRequestStore?.close()
  stopMeetingImportScheduler()
  stopMeetingMergeScheduler()
  sessionHooksRuntime.stop()
  sessionReplyPings.stop()
  // Every held hook gets `{}` (the native dialog) before the process goes.
  permissionBroker.stop()
  try {
    await shutdownQueryJobRuntime('server_shutdown')
  } catch (error) {
    console.error('[query-jobs] graceful interruption failed:', error)
  }
  // Live Cues spawns detached trees (Cursor CLI, python with claude -p
  // grandchildren) that would survive this process's death — kill them
  // explicitly inside the 8s force-exit budget. Single-flight guarantees at
  // most one tree per session, which fits.
  try {
    try { shutdownLiveCuesV2() } catch (err) { console.error('[shutdown] live cues v2:', err) }
    await shutdownLiveCues()
  } catch (error) {
    console.error('[live-cues] shutdown termination failed:', error)
  }
  try { logActiveSessionsOnShutdown() } catch { /* best-effort flush */ }
  // 6.61.0: no Nemotron run may outlive the server, and no temp directory may
  // keep a meeting's audio (the module's exit hook repeats this for any exit).
  try {
    const nemotron = killNemotronChildren()
    if (nemotron.killed || nemotron.removed) console.log(`[diarizer] shutdown: killed ${nemotron.killed} Nemotron run(s), removed ${nemotron.removed} temp dir(s)`)
    stopPreviewWarmLoop()
    const parakeet = killParakeetChildren()
    if (parakeet.killed || parakeet.removed) console.log(`[stt] shutdown: killed ${parakeet.killed} Parakeet run(s), removed ${parakeet.removed} temp dir(s)`)
  } catch { /* best effort */ }
  stopCodexModelCatalogRefresh()
  // S1 (2026-11-09): both whisper-server children are stopped with SIGKILL and waited for
  // (about 2 s at most each, inside the 8 s force exit), so an update restart leaves no
  // Metal-teardown crash report and no orphan reparented to launchd.
  await Promise.all([
    stopWhisperServer().catch(err => console.error('[shutdown] whisper-server stop:', err)),
    stopWhisperPreviewServer({ final: true }),
  ])
  stopLocalTtsServer()
  clearTimeout(forceExit)
  process.exit(0)
}
process.on('SIGTERM', () => { void gracefulShutdown() })
process.on('SIGINT', () => { void gracefulShutdown() })

// Crash protection for runtime work. Listener failures are handled separately
// and exit immediately so a supervisor can restart a clean, unified process.
process.on('uncaughtException', (err) => {
  console.error('[CRASH GUARD] Uncaught exception (server stays alive):', err.message)
  console.error(err.stack)
})
process.on('unhandledRejection', (reason: any) => {
  console.error('[CRASH GUARD] Unhandled rejection (server stays alive):', reason?.message ?? reason)
  if (reason?.stack) console.error(reason.stack)
})

// Start HTTPS alongside HTTP — Even Hub WebView prefers HTTPS (iOS ATS).
// Optional: drop cert.pem + key.pem in server/certs/ (e.g. via mkcert) to enable.
const __dirname = path.dirname(fileURLToPath(import.meta.url))
// 6.99.31 (Phase 6): served-asset integrity, OFF by default (lib/web-control-integrity.ts). On, /control
// serves only bytes that matched the pack-time manifest, from memory, re-checked every 60 s, with no
// disk server behind it. Read once at boot.
// Resolve the disclosed name before planning any authority surface. Unknown: closed until managed restart.
await tailnetSelf.refreshIfMissing()
// 7.0.53 (the boot race; X1's option i): when phone approvals would arm but the name is still unknown, wait for it a bounded time
// (TAILNET_BOOT_WAIT, same local source) before the one arming decision. Authority off or no grant: no wait, boot as before.
if (!tailnetSelf.currentSelfDnsName() && webKeyActivation.bootWaitWanted()) {
  const waited = await awaitTailnetNameAtBoot(tailnetSelf)
  webKeyActivation.noteBootWait(waited.waitedMs)
  console.log(`[web-key] boot waited ${waited.waitedMs} ms for the tailnet name (${waited.attempts} lookups): ${waited.name ? 'found' : 'still unknown'}`)
}
// An env-Off restart is also a durable Off for old accepted grants/pending challenges. Legacy registries are untouched.
webKeyActivation.reconcileOffAtBoot()
webKeyActivation.armAtBoot()
if (webKeyAuthorityEffective()) {
  webKeySignerIntegrity = new WebControlIntegrity(path.join(__dirname, 'web-signer'), { log: line => console.error(line.replace('[web-control-integrity]', '[web-signer-integrity]').replace('/control is', 'the 3144 signer is')) })
}
const webControlIntegrity = webControlEnabled() && webControlIntegrityEnabled()
  ? new WebControlIntegrity(path.join(path.dirname(fileURLToPath(import.meta.url)), 'web-control'))
  : null
if (webControlEnabled()) {
  const webControlDir = path.join(__dirname, 'web-control')
  const webControlServers = webControlIntegrity
    ? [createWebControlStatic(webControlDir, { integrity: webControlIntegrity })]
    : [createWebControlStatic(webControlDir), express.static(webControlDir)]
  app.use('/control', (req, res, next) => {
    // Loopback and Tailscale only, unless COS_WEB_CONTROL_LAN=1 (review W2).
    if (!isWebControlSocketAllowed(req.socket?.remoteAddress, process.env, req.headers)) {
      // W1 (audit 02 F1): still 403, but a browser gets a short page that says to use Tailscale (lib/web-control-offnet-page.ts).
      const offnet = webControlOffnetResponse(/\btext\/html\b/i.test(String(req.headers.accept ?? '')))
      res.setHeader('Cache-Control', 'no-store')
      if (offnet.csp) res.setHeader('Content-Security-Policy', offnet.csp)
      res.setHeader('X-Content-Type-Options', 'nosniff')
      res.status(403).type(offnet.type).send(offnet.body)
      return
    }
    res.setHeader('Content-Security-Policy', webControlCsp(req.path))
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Referrer-Policy', 'no-referrer')
    next()
  }, ...webControlServers)
  app.use('/api', createWebControlRouter({
    apiToken: () => API_TOKEN,
    serverVersion: () => managedServerVersion() ?? 'unknown',
    port: () => PORT,
    httpsPort: () => existsSync(path.join(__dirname, 'certs', 'cert.pem')) ? HTTPS_PORT : null,
    trustedPhoneHttpsPort: name => trustedControlPhoneHttpsPort(name, controlTsnetTls, listeners),
    selfDnsName: () => tailnetSelf.currentSelfDnsName(),
    // A glasses pairing code typed on the web sign-in page gets its own message (read only).
    glassesCodeIsLive: code => pairingState.isLiveCode(code),
    liveGlassesCodeKey: () => pairingState.status().code?.expiresAt ?? null,
    queryTailscaleStatus: async () => {
      const name = await tailnetSelf.refresh()
      return name ? { backendState: 'Running', selfIps: [], selfDnsName: name, certDomains: [] } : null
    },
  }))
  // The Coordination tab's server half: GET /api/coord/view (read-only) and POST /api/coord/note (signed-in web session).
  app.use('/api', createCoordViewRouter({
    // 7.0.128: confirm a COORD note with the phone key. Off with the web-key authority (the routes answer 404).
    webKey: {
      enabled: () => webKeyAuthorityEffective(),
      authority: webKeyAuthority,
      handoffs: webKeySignHandoffs,
      expectedOrigin: () => webKeyAuthority.deps.expectedOrigin(),
      activeKeys: () => webKeyRegistry.activeCount(webKeySelfDnsName()),
      isSignerRequest: req => req.socket?.localPort === WEB_KEY_SIGNER_PORT,
      audit: (event, fields) => webKeyRegistry.audit(event, fields),
    },
  }))
}
/**
 * Let a slow large upload finish instead of killing its socket mid-body.
 *
 * Node's default `requestTimeout` is 300s. That was invisible while the cap was
 * 64 MiB, which needs ~262s at the throughput the CLIENT itself budgets for
 * (UPLOAD_FLOOR_BYTES_PER_SEC = 250 KiB/s, cos-glasses-app shared/media-attachment.ts).
 * Raising the video cap to 100 MiB pushes the worst case to ~7.3 minutes, so the default
 * would have destroyed the socket roughly 140 seconds BEFORE the client's own deadline
 * expired — breaking exactly the size band the raise exists to enable, and surfacing as
 * an opaque network error instead of a timeout that states its budget.
 *
 * 900_000 is deliberately the client's UPLOAD_TIMEOUT_CEILING_MS, so the two repos agree
 * by construction: the client always gives up first and gets to report the diagnostic.
 *
 * Wrapped at each createServer call rather than looped over `listeners`, because
 * RequiredListener types `server` as the base net.Server, which has no requestTimeout.
 * The generic constraint makes a server that cannot carry the timeout a compile error
 * instead of a silent no-op or a cast that hides the HTTP-specific dependency.
 *
 * headersTimeout stays at its default — headers arrive immediately even on a slow body,
 * so shortening their window is the wrong lever.
 */
const MAX_REQUEST_MS = 900_000
function withRequestTimeout<T extends { requestTimeout: number }>(server: T): T {
  server.requestTimeout = MAX_REQUEST_MS
  return server
}

const certDir = path.join(__dirname, 'certs')
const listeners: RequiredListener[] = []
const httpsAvailable = existsSync(path.join(certDir, 'cert.pem'))
if (!httpsAvailable) console.log('[COS API] No certs found — HTTPS disabled (drop cert.pem/key.pem in server/certs to enable)')
// 7.0.42: a fresh name lookup on every check while the name is unknown (never the cached boot miss), and health names the miss.
controlTsnetTls = createControlTsnetTlsForBoot({ enabled: controlTsnetHttpsEnabled(), httpsAvailable, nameMiss: () => tailnetSelf.lastMiss?.() ?? null }, () => webKeySignerTls, {
  dir: dataPath(SIGNER_TLS_DIR),
  selfDnsName: controlTsnetSelfDnsName(tailnetSelf),
})
registerControlTsnetTls(controlTsnetTls)
// 6.99.31: with COS_WEB_KEY_AUTHORITY on, the phone key's signer origin (https on 3144, same cert)
// joins the REQUIRED set like 3143 (lib/listener-startup.ts listenerPlan). Flag off: 6.99.29's set.
for (const entry of listenerPlan({ httpsAvailable, webKeyAuthority: webKeyAuthorityEffective(), httpPort: PORT, httpsPort: HTTPS_PORT, signerPort: WEB_KEY_SIGNER_PORT })) {
  // Phase 3: 3144 serves the signer page (verified bytes only) and an allowlist of /api routes,
  // never the big app (lib/web-key-signer-app.ts). It exists only with the flag on.
  const signer = entry.label === 'HTTPS signer'
  const handler = signer
    ? createWebKeySignerHandler({ integrity: webKeySignerIntegrity, api: app, origin: () => webKeySignerOrigin(webKeySelfDnsName()), refreshOrigin: () => tailnetSelf.refreshIfMissing() })
    : app
  // B2: on 3144 only, the trusted Tailscale pair for exactly this Mac's tailnet name (SNI), mkcert for anything else.
  if (signer) {
    webKeySignerTls = createSignerTlsForBoot({ authorityEnabled: webKeyAuthorityEffective(), signerListener: true }, {
      dir: dataPath(SIGNER_TLS_DIR),
      permit: name => webKeyActivation.enabled(name),
      onPermitRefused: () => stopWebKeyAuthoritySurface(),
      selfDnsName: () => tailnetSelf.refresh(),
    })
  }
  const mkcertFiles = entry.tls ? { cert: readFileSync(path.join(certDir, 'cert.pem')), key: readFileSync(path.join(certDir, 'key.pem')) } : null
  // X1: on 3143 only, exact-name SNI for this Mac's ts.net host when COS_CONTROL_TSNET_HTTPS is on; off, the pair alone.
  const mkcertPair = mkcertFiles && entry.label === 'HTTPS' ? controlHttpsOptions(mkcertFiles, controlTsnetTls) as { cert: Buffer; key: Buffer } : mkcertFiles
  const makeServer = () => mkcertPair
    ? withRequestTimeout(createHttpsServer(signer ? signerHttpsOptions(mkcertPair, webKeySignerTls) : mkcertPair, handler))
    : withRequestTimeout(createHttpServer(app))
  if (!signer) {
    listeners.push({ server: makeServer(), port: entry.port, host: BIND_HOST, label: entry.label })
    continue
  }
  // SR-15: never BIND_HOST's wildcard. One listener per tailnet address of this Mac (lib/web-key-signer-bind.ts:
  // a utun with both tailnet families, or Linux tailscale*), each refusing any connection that is not tailnet to
  // tailnet. Found at boot: REQUIRED like before, so a process already holding the SAME address and port fails the
  // boot closed. A process holding the wildcard 0.0.0.0:3144 probably does not (BSD SO_REUSEADDR lets the specific
  // bind succeed beside it; not verified, review S3). None at boot: 3144 stays closed and status says why. Either
  // way the keeper re-reads the interfaces every 30 s, opens late, and closes on a lost or changed address (S4).
  const signerNets = () => networkInterfaces()
  const signerListeners = (plan: SignerBindPlan): RequiredListener[] => plan.addresses.map(address => {
    const server = makeServer()
    guardSignerConnections(server, plan.addresses, { nets: signerNets, allowed: (local, remote) => webKeyAuthorityEffective() && signerConnectionAllowed(local, remote, plan.addresses, signerNets()), log: line => console.warn(line) })
    webKeySignerServers.push(server)
    return { server, port: entry.port, host: address, label: entry.label }
  })
  const signerBootPlan = planSignerBind({ nets: signerNets(), bindHost: process.env.BIND_HOST, httpsAvailable })
  if (signerBootPlan.scope === 'tailnet') {
    listeners.push(...signerListeners(signerBootPlan))
  } else {
    console.warn(`[web-key-signer] 3144 not opened: ${signerBootPlan.reason}. It binds this Mac's tailnet address only and will open when one appears.`)
  }
  const closeSigner = async (): Promise<void> => {
    const closing = webKeySignerServers.splice(0, webKeySignerServers.length)
    await Promise.all(closing.map(server => new Promise<void>(resolve => {
      // Keep-alive sockets would hold close() open; the signer's servers are https.Server (closeAllConnections, Node 18.2+).
      if ('closeAllConnections' in server && typeof server.closeAllConnections === 'function') server.closeAllConnections()
      if (!server.listening) { resolve(); return }
      server.close(() => resolve())
    })))
  }
  stopWebKeyAuthoritySurface = () => {
    webKeyActivation.disarm()
    webKeySignerTls?.stop()
    webKeySignerTls = null
    webKeySignerKeeper?.stop()
    void closeSigner()
    // 3143 has separate, pre-existing consent; it resumes its own certificate manager on Off.
    controlTsnetTls?.start()
  }
  webKeySignerKeeper = keepSignerBind({
    initial: signerBootPlan,
    plan: () => {
      const enabled = webKeyAuthorityEffective()
      if (!enabled) stopWebKeyAuthoritySurface()
      return planSignerBind({ nets: signerNets(), bindHost: process.env.BIND_HOST, httpsAvailable: httpsAvailable && enabled })
    },
    open: async plan => {
      const late = signerListeners(plan)
      try {
        await listenRequiredServers(late)
        if (!webKeyAuthorityEffective()) {
          for (const item of late) {
            const at = webKeySignerServers.indexOf(item.server)
            if (at >= 0) webKeySignerServers.splice(at, 1)
            if ('closeAllConnections' in item.server && typeof item.server.closeAllConnections === 'function') item.server.closeAllConnections()
            await new Promise<void>(resolve => item.server.close(() => resolve()))
          }
          return false
        }
        return true
      } catch (error) {
        for (const item of late) { const at = webKeySignerServers.indexOf(item.server); if (at >= 0) webKeySignerServers.splice(at, 1) }
        console.warn(`[web-key-signer] 3144 open failed: ${error instanceof Error ? error.message : String(error)}`)
        return false
      }
    },
    close: closeSigner,
    listening: () => webKeySignerServers.length > 0 && webKeySignerServers.every(server => server.listening),
    log: line => console.log(line),
  })
}

listenRequiredServers(listeners).then(() => {
  // B2: the boot check of the 3144 certificate, then daily (null unless the signer listener exists).
  webKeySignerTls?.start()
  // X1: 3143's own certificate check, only when the switch is on and the signer's instance does not exist.
  controlTsnetTls?.start()
  const serverInstanceId = initializeServerInstanceId()
  const startupAdmissionsOpen = maintenanceAdmissionsOpen()
  if (listeners.some(listener => listener.label === 'HTTPS')) {
    console.log(`[COS API] HTTPS server running on https://${BIND_HOST}:${HTTPS_PORT}`)
  }
  console.log(`[COS API] HTTP server running on http://${BIND_HOST}:${PORT}`)
  console.log(`[COS API] Server instance: ${serverInstanceId}`)
  // 7.0.53 (D4's 60 s managed-health deadline): spawn-to-listen time, so each install measures it (the logs carry no timestamps).
  console.log(`[boot] listening ${Math.round(performance.now())} ms after process start`)
  console.log(`[COS API] Mode: ${COS_MODE ? 'COS pipeline' : 'standalone'}`)

  if (!startupAdmissionsOpen) {
    console.log('[COS API] Startup maintenance gate is closed — durable recovery waits for controller release')
  }

  // Print ADDRESSES THE PHONE CAN ACTUALLY REACH. The bind address (0.0.0.0) is
  // not paste-able — enumerate real interfaces and label the Tailscale one.
  try {
    const addrs = reachableIpv4Addresses(networkInterfaces()).map(entry => ({
      ip: entry.address,
      label: entry.kind === 'tailscale' ? 'Tailscale — works from anywhere' : `${entry.name} — same Wi-Fi only`,
    }))
    if (addrs.length > 0) {
      console.log('')
      console.log('[COS API] Server URL for the COS Glasses app:')
      for (const a of addrs) console.log(`[COS API]   http://${a.ip}:${PORT}   (${a.label})`)
    }
  } catch { /* interface enumeration is best-effort */ }

  // Interactive standalone startup may print a newly generated pairing token.
  // Managed startup never generates or logs credentials; COS Control copies the
  // pre-provisioned token through the local pasteboard flow instead.
  if (API_TOKEN_AUTO && !isManagedRuntime()) {
    console.log('')
    console.log(`[COS API] API Token: ${API_TOKEN}`)
    console.log('[COS API]   ^ paste this into the COS Glasses app' + (API_TOKEN_PERSISTED ? ' — saved to ~/.cos-glasses/.env so it stays the same across restarts' : ' (set COS_API_TOKEN in .env for a fixed token)'))
    console.log('')
  }

  // Check Claude CLI availability. Codex-only installs remain fully valid.
  let claudeAvailable = false
  try {
    execSync('claude --version', { timeout: 5000, stdio: 'pipe' })
    claudeAvailable = true
    console.log('[COS API] Claude Code CLI detected')
  } catch {
    console.warn('[COS API] Claude Code CLI not found — install from https://docs.anthropic.com/en/docs/claude-code/getting-started')
    console.warn('[COS API]   Claude models unavailable; Codex models still work when Codex CLI is installed')
  }

  const codexConfig = getCodexRunConfig()
  console.log(`[COS API] Codex mode: ${codexConfig.persistenceEnabled ? 'persistent' : 'ephemeral'} · ${codexConfig.reasoningEffort} · ${codexConfig.trustMode}`)
  console.log(`[COS API] Codex models (${codexConfig.catalogSource}): ${codexConfig.availableModels.map(item => `${item.displayName}=${item.model}`).join(' · ')}`)
  console.log(`[COS API] Codex workdir: ${codexConfig.cwd}`)
  reportClaudeExtraToolConfiguration()

  // These services do not admit or mutate user work. They must start while a
  // managed successor is still behind the cross-boot gate so COS Control can
  // prove the candidate before opening admissions. Keeping this idempotent also
  // prevents a release notification from creating duplicate sidecars.
  let proofSafeServicesStarted = false
  const startProofSafeServices = () => {
    if (proofSafeServicesStarted) return
    proofSafeServicesStarted = true

    // Refresh immediately and then periodically. The catalog retains the last
    // known-good snapshot if Codex is temporarily unavailable.
    startCodexModelCatalogRefresh()
    // Start local whisper-server (model stays in RAM for ~50ms transcription)
    const transcriptionProfile = getTranscriptionProfileStatus()
    if (transcriptionProfile.ignoredPlaceholderTerms > 0 || transcriptionProfile.ignoredPlaceholderCorrection) {
      console.warn(
        '[whisper] .cos-profile.json still contains factory vocabulary. ' +
        'Placeholder terms are ignored; add real names and terminology in Guided Setup for better accuracy.',
      )
    }
    // Load the authoritative Turbo worker first. Starting both model loads at
    // once made first boot slower on smaller Macs and could cause Control's
    // readiness proof to time out even though both models were healthy.
    startWhisperServer()
      .then(() => startWhisperPreviewServer())
      .catch(err => console.error('[startup] Whisper server/preview error:', err))
    startLocalTtsServer().catch(err => console.error('[startup] Local TTS server error:', err))
    // Initialize speaker embeddings (voiceprint-based diarization) — fails soft if model absent
    const embeddingOk = initSpeakerEmbeddings()
    console.log(`[startup] Speaker embeddings: ${embeddingOk ? 'active' : 'disabled (model not found)'}`)
    // Initialize Silero VAD (silence trimming before Whisper) — fails soft if model absent
    const vadOk = initSileroVAD()
    console.log(`[startup] Silero VAD: ${vadOk ? 'active' : 'disabled (model not found)'}`)
    // 6.61.0: warm Nemotron in the background (the first Neural Engine compile
    // takes 15-30 s). Chunks use the voiceprint until it is warm; never awaited.
    startNemotronWarmup()
    // 6.72.0: leftovers of an interrupted Parakeet install or run, then the preview warm-up if selected.
    try {
      const swept = sweepParakeetStaging()
      if (swept.restored) console.log('[stt] Restored the Parakeet install a crash left mid-swap')
      sweepStaleParakeetTmp()
    } catch { /* best effort */ }
    installRecordingLiveProbe()
    // Hash the pinned FluidAudio CLI once at boot so the first Settings GET already knows `installable`.
    void findPinnedCli().catch(() => null)
    startPreviewWarmLoop()
    // 6.89.0: the Tailscale nudge loop. Its boot trigger is due 30 s from here. COS_TAILSCALE_NUDGE=0 stops it.
    tailscaleNudger.start()
  }

  // Durable recovery starts with the admitted runtime by default. A literal
  // COS_DURABLE_QUERY_JOBS=0 is the machine-wide rollback.
  let admittedRuntimeStarted = false
  const startAdmittedRuntime = () => {
    if (admittedRuntimeStarted) return
    admittedRuntimeStarted = true

    // 6.97.0: lets the Codex bridge show nothing else ran on a thread between its turns.
    installCodexRolloutProbe()
    // 6.78.0: before any boot resume. Was the last exit clean? Only boots after a crash count.
    bootResume.openBoot()
    // Resume already-saved meetings whose post-response HQ/operations work
    // was interrupted by a prior server update or process exit.
    resumeMeetingFinalizationJobs()
    // 6.81.0: Stops the phone sent before the last exit; the server saves them once complete.
    resumeAutonomousMeetingSaves()
    // 6.77.0: transcript cleanup data whose meeting is gone, and screen text past retention.
    scheduleTranscriptCleanupSweep()
    // 6.83.0: the usage-event sink and a first background log scan. Plan usage is read on demand; the 10-minute poll
    // runs only with COS_WORK_USAGE_POLL=1.
    startWorkOrchestrator()

    // Debris from an import killed mid-write: a temp file, or a sidecar whose
    // markdown never landed. Both are invisible to every reader, so nothing
    // would ever surface them. Skipped while a writer holds the lease, because
    // mid-write that sidecar is the correct intermediate state.
    try {
      const swept = getImportedMeetingLibrary().sweep({
        isBusy: () => (maintenanceLifecycle.snapshot().activeByKind.meeting_import ?? 0) > 0,
      })
      if (swept.removedTemp > 0 || swept.removedSidecars > 0) {
        console.log(`[imports] startup sweep: ${swept.removedTemp} temp file(s), ${swept.removedSidecars} orphan sidecar(s)`)
      }
    } catch (error) {
      console.warn('[imports] startup sweep failed', error)
    }

    // The Fireflies poll. Its own tick refuses in advise mode, without a key,
    // while admissions are closed, and past its share of the daily budget, so
    // starting it here is safe in every configuration.
    startMeetingImportScheduler()

    // The merge engine's own 30s tick (a full pass every six hours), and the
    // central speaker-correction hook that re-derives affected records. Both
    // defer while a capture is live or admissions are closed.
    startMeetingMergeScheduler()

    // 6.95.0: speaker merge shadow mode (off unless COS_SPEAKER_SHADOW=1; log only). Live
    // work is a recording that is still live, or any capture or dictation lease; a drain
    // or shutdown also holds it. Until this runs, the runner never starts a diarization.
    configureSpeakerShadow({
      captureActive: () => getTranscriptionSessionLiveness().live > 0 || speakerShadowLeaseActive(),
      admissionsOpen: () => !gracefulShutdownStarted && maintenanceAdmissionsOpen(),
    })

    // AFTER the imports sweep, not before: the sweep removes a killed write's
    // debris, and re-driving a pending apply into a half-written decision is
    // exactly what the sweep exists to prevent. A pending action is one a
    // previous process wrote and did not finish; the pipeline steps are
    // idempotent, so re-driving one that actually completed is a no-op.
    void redrivePendingMergeActions()
      .then(count => { if (count > 0) console.log(`[meeting-merge] re-drove ${count} waiting action(s)`) })
      .then(() => {
        // A decision file is written BEFORE its action row, so a crash in that window
        // leaves transcript text nothing will ever read or delete. Runs after the
        // re-drive, so an action being driven right now still owns its decision.
        const removed = sweepOrphanDecisions()
        if (removed > 0) console.log(`[meeting-merge] removed ${removed} orphan decision file(s)`)
      })
      .catch(error => console.warn('[meeting-merge] pending re-drive failed', error))

    // Turn-request files (lib/turn-request.ts) carry a user's words for the COS memory hook
    // and die with their child. One left by a crash or a kill must not outlive an hour.
    const staleTurnRequests = sweepStaleTurnRequests()
    if (staleTurnRequests > 0) console.log(`[turn-request] removed ${staleTurnRequests} stale file(s)`)

    void initQueryJobRuntime().then(health => {
      if (process.env.COS_DURABLE_QUERY_JOBS !== '0') {
        console.log(`[COS API] Durable query jobs: ${health.store.state} · ${health.store.retainedIdentities} retained · ${health.store.requeuedOnBoot ?? 0} requeued from the last boot`)
      } else {
        console.log('[COS API] Durable query jobs: disabled by COS_DURABLE_QUERY_JOBS=0')
      }
      // The morning brief rides the durable coordinator, so it starts only once
      // that store is ready. Its own tick checks the durable-jobs switch and the
      // maintenance gate, so starting it here is safe when either is off.
      startMorningBriefScheduler()
      // 6.82.0: skill routines ride the same coordinator and the same gates.
      startRoutineScheduler()
      void workReviewRuntime?.start().catch(error => console.error('[work-reviews] reconciliation unavailable:', error))
    }).catch(error => {
      // The store remains degraded and rejects admission. Legacy /api/query is
      // still mounted, so the kill switch is an immediate rollback.
      console.error('[COS API] Durable query-job store unavailable:', error)
    })
    // Drop it P2: off unless Drop it is on; the boot re-checks the switch each minute.
    dropP2.start()

    if (COS_MODE) {
      initSessionCache()
      // Pre-warm context cache so first query doesn't wait for the pipeline
      prewarmContext()
    }

    // Pre-warm Claude only when installed so Codex-only startup stays quiet.
    if (claudeAvailable) {
      preWarmCLI().catch(err => console.error('[startup] CLI pre-warm error:', err))
    }

    // Auto-snapshot active sessions every 5 min (survives restarts)
    startAutoSnapshot(5 * 60_000)

    // Durable media GC (staged/reserved expiry + generated-image content TTL).
    getMediaStore().startGC()
    // QA 6.99.27: turn files (lib/turn-file-store.ts) past their time go at boot and on the same interval, not only
    // when the next file arrives.
    getTurnFileStore().startSweep()
  }

  startProofSafeServices()
  onMaintenanceAdmissionsOpen(startAdmittedRuntime)
}).catch((error: NodeJS.ErrnoException) => {
  console.error(`[COS API] Fatal listener startup: ${error.message}`)
  process.exit(error.code === 'EADDRINUSE' ? 75 : 74)
})
