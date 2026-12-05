import { webPushRoutesMounted } from '../lib/web-push-mounted.js'
import { sessionCatchUpMounted } from '../lib/session-catch-up.js'
import { API_AUTH_BY_LOCAL } from '../lib/api-auth.js'
import { MAX_ATTACHMENTS_PER_PROMPT } from '../../shared/media-attachment.js'
import { calendarStatus } from '../lib/calendar-source.js'
import { TURN_FILE_MAX_BYTES } from '../lib/turn-file-store.js'
import { dropItCapability, dropItEnabled } from '../lib/drop-settings.js'
import { PREP_CAPABILITY } from '../../shared/prep.js'
import { phoneMicrophoneMeetingsCapability } from '../lib/phone-recording.js'
import { macLiveVoicesSnapshot } from '../lib/mac-window-replay.js'
import { DICTATION_CLEAN_MODELS } from '../lib/dictation-clean-models.js'
import { customInstructionsCapability, learnedStyleCapability, polishOptionsCapability } from './dictation-polish-settings.js'
import { PAIRING_PROTOCOL_VERSION } from '../lib/glasses-pairing.js'
import { taskBridgeAvailable } from '../lib/task-bridge.js'
import { modelEfforts } from '../lib/model-efforts.js'
import { Router } from 'express'
import { webKeyActivationHealthField } from '../lib/web-key-activation.js'
import { isWorthRecovering } from '../lib/quarantine-auto-recover.js'
import { claudeSessionsEnabled } from './claude-sessions.js'
import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { COS_SCRIPTS_DIR, COS_MODE } from '../lib/python-bridge.js'
import { serverMetrics } from '../lib/server-metrics.js'
import { getServerInstanceId } from '../lib/server-instance-id.js'
import { localFirstMeetingsCapability } from '../lib/local-first-meetings-contract.js'
import { isSileroAvailable } from '../lib/vad-silero.js'
import { profileProvenanceSummary, speakerModelState, speakerReadiness } from '../lib/speaker-embeddings.js'
import { nemotronLive } from '../lib/nemotron-live.js'
import { speakerShadowHealthFields } from '../lib/speaker-shadow.js'
import { finalPassSnapshot } from '../lib/nemotron-final.js'
import { chunkEmbeddingStoreStats } from '../lib/chunk-embedding-store.js'
import { mintDisplayTicket, DISPLAY_TICKET_TTL_SECONDS } from '../lib/display-ticket.js'
import { correctionStoreStats } from '../lib/meeting-corrections.js'
import { meetingAudioStatsAsync } from '../lib/meeting-audio-archive.js'
import { adaptivePlaybackStatus } from '../lib/adaptive-playback-audio.js'
import { getAvailableCliSessionId } from '../lib/claude-bridge.js'
import {
  isWhisperLocalAvailable,
  getWhisperHealth,
  getHighQualityTranscriptionCapability,
} from '../lib/whisper-local.js'
import { getOpenAIWhisperBudgetState } from '../lib/openai-whisper-budget.js'
import { getMeetingSummaryBudgetState } from '../lib/meeting-summary-budget.js'
import { meetingWebCapability } from '../lib/meeting-ask-web.js'
import { meetingAskCapabilities } from '../lib/meeting-ask-runtime.js'
import { lensGistPublicHealth } from '../lib/lens-gist.js'
import { meetingSummaryLLMEnabled } from '../lib/meeting-summary.js'
import { getKeyStatus } from '../lib/openai-key.js'
import { keyLanesHealthFields, keyProfilesModelsField } from '../lib/key-lanes.js'
import {
  getCodexModelCatalog,
  getCodexModelCatalogSnapshot,
} from '../lib/codex-model-catalog.js'
import {
  getCursorModelCatalog,
  getCursorModelCatalogSnapshot,
  isCursorProviderReady,
} from '../lib/cursor-model-catalog.js'
import {
  getOllamaCatalog,
  getOllamaCatalogSnapshot,
  isOllamaProviderReady,
} from '../lib/ollama-catalog.js'
import { isMediaProcessingReady } from '../lib/image-safety.js'
import { DEFAULT_MODEL, type ModelPreference } from '../../shared/model-preference.js'
import { closedEnvDefaultModel } from '../lib/key-profile-routing.js'
import { getSessionBinding, getSessionModel } from '../lib/conversation.js'
import { isProfilePreference } from '../../shared/key-preference.js'
import {
  MAX_OTHER_MEDIA_BYTES,
  MAX_VIDEO_MEDIA_BYTES,
  getMediaLimits,
  getRichMediaProcessingCapabilities,
} from '../lib/rich-media-safety.js'
import { G2_LENS_VARIANT_CAPABILITY } from '../lib/media-store.js'
// The flag lives beside the endpoints it describes, so it cannot drift from
// whether they are actually registered.
import { MEDIA_CHUNKED_UPLOAD_ENABLED } from './media.js'
import { durableQueryJobsCapability, messagesSteerCapability, messagesTrailEnabled } from '../lib/query-job-feature.js'
import { ACTIVE_QUERY_JOBS_PROTOCOL } from '../lib/query-job-active.js'
import { claudeSteerSupportKnown } from '../lib/claude-cli-support.js'
import { jobTrailStats } from '../lib/job-trail.js'
import { getQueryJobRuntimeHealth } from '../lib/query-job-runtime.js'
import { getMorningBriefScheduler } from '../lib/morning-brief-runtime.js'
import { getTranscriptionPolicySnapshot } from '../lib/transcription-policy.js'
import { CLI_DEBUG_CAPABILITY } from '../lib/cli-debug-view.js'
import { managedRuntimeCapability, managedServerVersion } from '../lib/managed-runtime.js'
import { getServerGenerationId } from '../lib/managed-runtime.js'
import { maintenanceLifecycle } from '../lib/maintenance-lifecycle.js'
import { getLocalTtsHealth, refreshLocalTtsHealth } from '../lib/tts-local.js'
import { liveCuesCapability } from '../lib/live-cues-capability.js'
import { liveCuesV2Advertised } from '../lib/live-cues-v2.js'
import { liveMeetingCapability } from '../lib/live-provisional.js'
import { TITLE_STEER_CAPABILITY } from '../lib/meeting-title-steer.js'
import { CUE_KINDS } from '../../shared/live-cues-v2.js'
import { tailscaleNudgeHealthField } from '../lib/tailscale-nudge.js'
import { WEB_PHONE_LINK_CAPABILITY, webControlEnabled } from './web-control.js'

/** 6.86.0: `capabilities.liveCues.kinds`, the cue kinds this server can write (additive; an older server omits it, which
 *  is how a client knows to expect only reinforce and challenge). Which kinds a given meeting gets is in its arm answer. */
function withCueKinds<T extends object>(capability: T): T & { kinds: string[] } {
  return { ...capability, kinds: [...CUE_KINDS] }
}
import { transcriptCleanupAdvertised } from './transcript-cleanup.js'
import { getMeetingSyncSnapshot } from '../lib/meeting-batch-progress.js'
import { listUnsavedCaptures } from '../lib/unsaved-audio-quarantine.js'
import { getStrandedCaptures } from './transcribe-stream.js'
import { getWhisperPreviewCapability } from '../lib/whisper-preview.js'
import { getTranscriptionProfileStatus } from '../lib/profile.js'
import { getHealthStaticProbes } from '../lib/health-static-probes.js'
import { getEarlyMeetingSyncSnapshot } from '../lib/g2-ops-handoff.js'
import { getProgressiveHqSnapshot } from '../lib/meeting-batch-transcribe.js'
import { getMeetingFinalizationSnapshot } from '../lib/meeting-finalization-jobs.js'
import { resolveMeetingLibrary } from '../lib/cos-operations-meetings.js'
import { videoUploadV2Capability } from '../lib/video-upload-v2.js'
import { MAX_MODEL_IMAGE_INPUTS } from '../lib/query-attachments.js'
// Continue-vs-Fork is decided before a thread is named, so it cannot be
// discovered from the per-thread attachability probe. ABSENT MEANS DISABLED on
// all three fields: an older server omits them and every client must read that as
// off. The rule, and the only sanctioned reader of it, live in the module.
import {
  threadAttachCapability,
  threadAttachHealthFields,
} from '../lib/thread-attach-capability.js'
import { cachedHookStatus, sessionHooksEnabled, sessionHooksHealthFields } from '../lib/session-hooks-runtime.js'
import { sessionCancelFeature } from '../lib/session-cancel.js'
import { codexDeskHaltReady, providerObserveFields } from '../lib/provider-observe.js'
import { liveProviderActInput, mergeProviderSections, providerActSections } from '../lib/provider-actions.js'
import { cursorDeskHaltReady, hookHaltReady } from '../lib/claude-hooks-installer.js'
import { continueReadHealthFields } from '../lib/continue-read-health.js'
import { permissionBrokerHealthFields, sessionQuestionsCapability } from '../lib/permission-broker.js'
import { continueLiveEnabled, liveDeliveryStats } from '../lib/session-peer-inbox-deps.js'
import { codexLiveStats } from '../lib/codex-live-queue-deps.js'
import { codexLiveQueueEnabled } from '../lib/codex-live-queue.js'
import { bootResumeGate } from '../lib/boot-resume.js'
import { controlTsnetHealthField } from '../lib/control-tsnet-tls.js'

/**
 * 6.49.0: which last hop a Continue takes, and how often each fell back.
 *
 * `enabled` is the flag as read RIGHT NOW; the counters are this process's. A
 * reader who sees `enabled: true` and `delivered: 0` with fallbacks under
 * `no_record` has a session registry the server cannot see; under `unverified`,
 * a session that is holding or dying. Both are diagnoses, not guesses.
 */
export function continueLiveHealthFields(): Record<string, unknown> {
  const stats = liveDeliveryStats()
  return {
    continueLive: {
      enabled: continueLiveEnabled(),
      attempts: stats.attempts,
      delivered: stats.delivered,
      fallbacks: stats.fallbacks,
      lastReason: stats.lastReason,
      lastAt: stats.lastAt,
    },
    // 6.51.0: Codex's last hop, counted apart so the Claude row above keeps its meaning.
    codexLiveQueue: (() => {
      const codex = codexLiveStats()
      return {
        enabled: codexLiveQueueEnabled(),
        attempts: codex.attempts,
        delivered: codex.delivered,
        fallbacks: codex.fallbacks,
        lastReason: codex.lastReason,
        lastAt: codex.lastAt,
      }
    })(),
  }
}

export const healthRouter = Router()

function durableQueryJobStatus() {
  const configured = durableQueryJobsCapability()
  const runtime = getQueryJobRuntimeHealth()
  return {
    configured: configured.enabled,
    enabled: configured.enabled
      && runtime.store.state === 'ready'
      && !runtime.shuttingDown,
    protocolVersion: configured.protocolVersion,
    activeRuns: runtime.activeRuns,
    heldRuns: runtime.heldRuns,
    shuttingDown: runtime.shuttingDown,
    callbackPersistenceFailures: runtime.callbackPersistenceFailures,
    terminalProjectionFailures: runtime.terminalProjectionFailures,
    store: {
      state: runtime.store.state,
      hydratedJobs: runtime.store.hydratedJobs,
      retainedIdentities: runtime.store.retainedIdentities,
      subscribers: runtime.store.subscribers,
      malformedRows: runtime.store.malformedRows,
      originDropped: runtime.store.originDropped,
      originStripped: runtime.store.originStripped,
      fingerprintMismatches: runtime.store.fingerprintMismatches,
      evictedHydratedJobs: runtime.store.evictedHydratedJobs,
      journalFailures: runtime.store.journalFailures,
      interruptedOnBoot: runtime.store.interruptedOnBoot,
      requeuedOnBoot: runtime.store.requeuedOnBoot,
      lastErrorCode: runtime.store.lastErrorCode,
      lastSuccessfulWriteAt: runtime.store.lastSuccessfulWriteAt,
      rootFingerprint: runtime.store.rootFingerprint,
      counts: runtime.store.counts,
    },
  }
}

async function morningBriefCapabilityOrNull() {
  try {
    return await getMorningBriefScheduler().capability()
  } catch {
    return null
  }
}

healthRouter.get('/health', async (_req, res) => {
  const [, staticProbes] = await Promise.all([
    refreshLocalTtsHealth(),
    getHealthStaticProbes(),
  ])
  const checks: Record<string, string | number | boolean> = {
    status: 'ok',
    mode: COS_MODE ? 'cos' : 'standalone',
    server: 'ok',
    python: staticProbes.python,
    claude: staticProbes.claude,
    codex: staticProbes.codex,
    cursor: staticProbes.cursor,
    ollama: staticProbes.ollama,
    uptime_seconds: Math.floor((Date.now() - serverMetrics.startedAt) / 1000),
    request_count: serverMetrics.requestCount,
  }

  // Feature detection flags
  const claudeAvailable = staticProbes.claudeAvailable
  const codexAvailable = staticProbes.codexAvailable
  const cursorAvailable = staticProbes.cursorAvailable
  const ollamaAvailable = staticProbes.ollamaAvailable

  // Check session cache freshness (COS mode only)
  if (COS_SCRIPTS_DIR) {
    try {
      const cacheFile = resolve(COS_SCRIPTS_DIR, '.session_index_cache_COS-Glasses.json')
      checks.last_cache_write = statSync(cacheFile).mtime.toISOString()
    } catch {
      checks.last_cache_write = 'missing'
    }
  }

  checks.silero_vad = isSileroAvailable() ? 'active' : 'disabled'

  // Speaker diarization is opt-in (the ~26 MB voiceprint model ships outside the
  // npm tarball), so publish its state rather than letting the amplitude
  // fallback masquerade as working diarization. Availability only — the resolved
  // path is a local filesystem detail and health is unauthenticated.
  const speakerId = speakerModelState()
  checks.speaker_id = speakerId.state

  // Visible so the correction loop can be seen banking evidence rather than
  // trusted to be. Counts only — no session ids on an unauthenticated surface.
  const chunkEmbeddings = chunkEmbeddingStoreStats()
  // `pending` is the number that matters here: an intent that never closed means
  // some meeting's files may be half-rewritten.
  const speakerCorrections = correctionStoreStats()
  const reviewAudio = {
    // 2026-12-05: walked off the event loop (25k chunk stats took 2 s on the loop).
    ...(await meetingAudioStatsAsync()),
    adaptivePlayback: adaptivePlaybackStatus(),
  }
  // `noHumanSample` is the one to read: a profile with no human-verified sample
  // is trained entirely on labels the system chose for itself.
  const voiceProvenance = speakerId.state === 'active' ? profileProvenanceSummary() : null

  // Health is unauthenticated. Publish only availability; the actual CLI
  // session id is a resumable runtime handle and belongs on authenticated
  // query/debug surfaces.
  const cliSid = getAvailableCliSessionId()
  checks.cli_session_available = Boolean(cliSid)

  // Feature summary for client capability detection.
  // v5.9.5 — voice.hasKey reflects the centralized resolver (env > saved file >
  // COS scripts .env), not just process.env, so a key configured via the
  // Settings panel correctly reports voice as available without a server
  // restart. The nested voice block also exposes the source so future wizard
  // work can decide whether to prompt for a key.
  const keyStatus = getKeyStatus()
  const durableJobs = durableQueryJobStatus()
  const localFirstMeetings = localFirstMeetingsCapability(getServerInstanceId())
  const transcription = getTranscriptionPolicySnapshot()
  const transcriptionHq = getHighQualityTranscriptionCapability()
  const transcriptionLive = getWhisperPreviewCapability()
  const transcriptionProfile = getTranscriptionProfileStatus()
  const recovery = managedRuntimeCapability()
  const maintenance = maintenanceLifecycle.snapshot()
  const tts_local = getLocalTtsHealth()
  // Computed once per request; the same value feeds features.liveCues and
  // capabilities.liveCues so the two surfaces can never disagree.
  const liveCues = liveCuesCapability()
  const richMedia = await getRichMediaProcessingCapabilities()
  const videoUploadV2 = videoUploadV2Capability(richMedia.video)
  // Upload limits are published so the client never carries its own byte caps:
  // cos-glasses-app and cos-glasses-server are separate repos that have already
  // diverged, so a constant in both is guaranteed to drift. Absent means an
  // older server, and the client falls back to single-shot.
  const mediaLimits = await getMediaLimits({ chunkedUploadEnabled: MEDIA_CHUNKED_UPLOAD_ENABLED })
  // Public on purpose: a settings screen decides whether to show the Morning
  // brief card from health, before it holds a token. Times and gate only —
  // no prompt, no session or job ids. Health must never 500 because of the
  // brief, so BOTH a synchronous construction failure and a rejected status
  // read collapse to "capability absent" (health-query-jobs.test mocks the
  // conversation store to one export, which is exactly such a failure).
  const morningBrief = await morningBriefCapabilityOrNull()
  const features = {
    claude: claudeAvailable,
    codex: codexAvailable,
    cursor: cursorAvailable,
    ollama: ollamaAvailable,
    voice: keyStatus.hasKey || tts_local.ready,
    cos_pipeline: COS_MODE,
    whisper: isWhisperLocalAvailable(),
    promptRecovery: true,
    meetingFinalization: true,
    iphoneAsrCandidates: process.env.COS_IOS_ASR_CANDIDATES === '1',
    mediaProcessingReady: await isMediaProcessingReady(),
    pdfProcessingReady: richMedia.pdf,
    videoProcessingReady: richMedia.video,
    g2LensVariant: G2_LENS_VARIANT_CAPABILITY,
    durableQueryJobs: durableJobs.enabled,
    durableQueryJobsProtocol: durableJobs.protocolVersion,
    // 6.84.1: GET /api/query-jobs/active (docs/active-query-jobs.md), the in-flight jobs for
    // COS Control's Running panel. Static: this build has the route; it lists nothing while
    // durableQueryJobs is false. Absent on older servers, which answer that path 400.
    activeQueryJobs: true,
    activeQueryJobsProtocol: ACTIVE_QUERY_JOBS_PROTOCOL,
    // 7.0.39 (persistent COS thread, candidate 2; docs/cos-thread.md): POST /api/query-jobs takes `cosThread: true` with
    // source 'web' (no message number, no display bus, kept out of every list). A page sends it only when this is true,
    // so on an older server a thread chat stays an ordinary numbered Ask and is never lost.
    // Drop it gates the thread itself (its routes answer 404 while it is off), so it gates this too (Q1 2026-11-14).
    cosThreadOnly: durableJobs.enabled && dropItEnabled(),
    // X1 (lead 15:18, for W1's Settings button): the push routes (/api/web-push/*) exist in this running server. True
    // only when index.ts mounted them at boot, which it does only with COS_WEB_PUSH on (lib/web-push-mounted.ts).
    // An older server omits it: treat absent as false.
    webPush: webPushRoutesMounted(),
    // X1 (session catch-up, the build after 7.0.42): GET /api/agent-sessions/:provider/:id/catch-up exists. The page
    // shows "Check for new" and the pull only when this is true; an older server omits it (read as false).
    sessionCatchUp: sessionCatchUpMounted(),
    // Static: this build carries the scheduler. The live schedule is under
    // capabilities.morningBrief and may be absent while the runtime boots.
    morningBrief: true,
    localFirstMeetings: localFirstMeetings !== null,
    transcriptionPolicy: transcription.mode,
    liveCues: liveCues.available,
    // Published so a CLIENT toggle can read its own state cheaply.
    //
    // COS Control's "Show Claude sessions" checkbox sourced its state from
    // GET /api/claude-sessions -- the call that also lists every session -- and the
    // panel never made that call. The box therefore rendered OFF whatever the
    // setting was, and the setting was ON: the user enabled it four times against a
    // control that could only ever show him false.
    //
    // This is a pure env read, so it costs nothing on a health poll, and health is
    // what every other toggle on that screen already reads.
    claudeSessions: claudeSessionsEnabled(),
    // 6.53.0: cancel a session run. `cosTurn` always; `deskClaude` only once the hooks are
    // applied and the 6.53 hook is installed (Install hooks in COS Control after updating).
    // The status read is the same cached one `sessionHooks` below reports.
    // 6.62.0: `deskCodex` (the Codex hooks installed AND trusted by Codex) and `deskCursor` (it
    // runs the Claude hooks). `deskClaude` reads exactly as before.
    sessionCancel: sessionCancelFeature(sessionHooksEnabled(), hookHaltReady(cachedHookStatus()), codexDeskHaltReady(), cursorDeskHaltReady(cachedHookStatus())),
  }
  const voice = {
    available: keyStatus.hasKey || tts_local.ready,
    hasKey: keyStatus.hasKey,
    keySource: keyStatus.source,
    localReady: tts_local.ready,
    engine: tts_local.engine,
  }

  // Whisper-server health + cloud budget — exposed so glasses + dashboards can
  // see whether we're at risk of falling to cloud and how much budget remains.
  const whisper_health = getWhisperHealth()
  const whisperReadiness = !whisper_health.serverConfigured
    ? 'not_configured'
    : whisper_health.server
      ? 'ready'
      : whisper_health.startupState === 'preflight' || whisper_health.startupState === 'loading'
        ? 'starting'
        : 'degraded'
  // A configured-but-broken voiceprint model is a fault, not a preference. The
  // full reasoning, including why 'unavailable' must NOT degrade, lives with
  // speakerReadiness() so it is testable rather than an inline ternary here.
  const speakerReadinessState = speakerReadiness(speakerId.state)
  const readiness = {
    // /api/health remains a liveness endpoint and intentionally returns HTTP
    // 200 while the server can answer. This separate field prevents an HTTP-
    // green response from hiding a configured local subsystem failure.
    status: whisperReadiness === 'degraded' || speakerReadinessState === 'degraded' ? 'degraded' : 'ready',
    admissions: maintenance.admissionsOpen ? 'open' : 'maintenance',
    whisper: whisperReadiness,
    whisperError: whisper_health.lastError,
    localTts: tts_local.ready ? 'ready' : 'unavailable',
    // Asserted, not merely reported: `speaker_id` above says what the state IS,
    // this says whether that state is acceptable.
    speakerId: speakerReadinessState,
    // 6.61.0: what is labelling chunks RIGHT NOW. `active` reads `nemotron` only
    // while the model is warm, the breaker is closed and most of the last five
    // chunks really were labelled by Nemotron; otherwise `warming` or `embedding`
    // with the reason. Plus the per-chunk outcome counts since start and the last
    // save-time final pass, as codes and counts only: this route is public and
    // must never carry a speaker name, a path or raw error text. A Nemotron
    // fallback is the designed voiceprint path, so it never degrades `status`.
    diarizer: { ...nemotronLive.snapshot(), final: finalPassSnapshot() },
  }
  const openai_whisper_budget = getOpenAIWhisperBudgetState()
  const meeting_summary = {
    enabled: meetingSummaryLLMEnabled(),
    ...getMeetingSummaryBudgetState(),
  }
  const codex_models = getCodexModelCatalogSnapshot()
  // Unauthenticated /api/health publishes Cursor slot capability only; concrete
  // agent binary paths stay on the authenticated /api/models surface.
  const cursorSnapshot = getCursorModelCatalogSnapshot()
  const { agentBinary: _cursorAgentBinary, ...cursor_models } = cursorSnapshot
  const ollama_models = getOllamaCatalogSnapshot()
  const meeting_sync = getMeetingSyncSnapshot()
  const progressiveHq = getProgressiveHqSnapshot()
  // Quarantined unsaved captures (6.19.0). Compact on this unauthenticated
  // surface — same exposure level as meeting_sync's meetingIds. Full detail
  // plus the recover action live on the authenticated /api/meeting/orphans.
  const unsavedList = listUnsavedCaptures()
  const unsaved_captures = {
    count: unsavedList.filter(isWorthRecovering).length,
    items: unsavedList.slice(0, 10).map(item => ({
      sessionId: item.sessionId,
      ageHours: item.ageHours,
      chunkFiles: item.chunkFiles,
      expiresAt: item.expiresAt,
      recovered: item.recovered,
    })),
  }
  // Captures that stopped receiving audio but are NOT yet quarantined, so they do
  // not appear in unsaved_captures for up to four hours. This is the state COS
  // Control could not see on 2026-08-09: its panel read "2 recording(s) active.
  // Restart is locked." while both had been silent for 184 and 24 minutes. Compact
  // here; full detail on the authenticated orphans route.
  const strandedList = getStrandedCaptures()
  const stranded_captures = {
    count: strandedList.length,
    items: strandedList.slice(0, 10).map(item => ({
      sessionId: item.sessionId,
      idleMinutes: item.idleMinutes,
      capturedMinutes: item.capturedMinutes,
      chunks: item.chunks,
      transcriptState: item.transcriptState,
      canSave: item.canSave,
      promotesAt: item.promotesAt,
      hasDraft: item.draftPath != null,
    })),
  }
  const meetingLibrary = resolveMeetingLibrary()
  // Read per request. In production this is the same answer the bindings router
  // resolved at boot — server/bootstrap.js populates process.env before either
  // module is imported — so the two cannot disagree.
  //
  // NAMED GAP: route registration IS resolved once, at wiring time. Something
  // mutating process.env after boot would make this field lead the routes. The
  // blast radius is a Continue button that 404s, never a write: the attach route
  // is its own gate and an unregistered route cannot be talked into running.
  const threadAttach = threadAttachCapability()
  res.json({
    ...checks,
    server_version: managedServerVersion(),
    ...threadAttachHealthFields(threadAttach),
    // 11/07 (Control Web attach): a session turn takes up to this many media-store ids as `attachmentIds`, and the turns
    // route writes each file's path on this Mac under the words. 0 with attach off; absent on an older server. Either
    // way a client sends words only.
    threadTurnAttachments: threadAttach.enabled ? MAX_ATTACHMENTS_PER_PROMPT : 0,
    // 6.99.27: a session turn also takes ANY file up to this size (lib/turn-file-store.ts), sent to /api/media/file with
    // X-COS-Purpose: session-turn. 0 with attach off; absent on an older server, which takes only what the media store reads.
    threadTurnFileBytes: threadAttach.enabled ? TURN_FILE_MAX_BYTES : 0,
    // 6.99.31 (Phase 3): the phone key signer exists (COS_WEB_KEY_AUTHORITY on), so Control Web may offer
    // "Approve on this phone". Absent with the flag off: the composer is exactly 6.99.29's.
    ...webKeyActivationHealthField(),
    ...sessionHooksHealthFields(),
    // 6.52.0: counts, the mode and two timestamps; never an id, a question, a command, or
    // how many are held (that is on the authenticated questions route).
    ...permissionBrokerHealthFields(),
    ...continueLiveHealthFields(),
    // 6.62.0 /qa (W6): spawn isolation, posture and Cursor model read counters.
    ...continueReadHealthFields(),
    // 6.89.0 Tailscale self-heal: switch, last nudge and its outcome, count this hour. No address.
    ...tailscaleNudgeHealthField(),
    // X1 (iPhone pings): 3143 over https on this Mac's ts.net name. Absent with COS_CONTROL_TSNET_HTTPS off; never a host or key.
    ...controlTsnetHealthField(),
    // 6.62.0: ONE providers object per engine. `act` (plan 3.11): what each provider can do,
    // with a reason for every "no". `observe` (plan 1.10): what COS can see of its sessions.
    providers: mergeProviderSections(
      providerActSections(liveProviderActInput({
        attachEnabled: threadAttach.enabled,
        forkProviders: threadAttach.forkProviders ?? [],
        sessionCancel: features.sessionCancel,
      })),
      providerObserveFields({ state: cachedHookStatus().state, ready: hookHaltReady(cachedHookStatus()) }),
    ),
    server_instance_id: getServerInstanceId(),
    // 6.99.20: the same id in camelCase, the name COS Control 0.5.376's Prep discovery reads from /api/health
    // (it refused Prep with "did not answer Prep discovery" when only server_instance_id was here). Additive.
    serverInstanceId: getServerInstanceId(),
    boot_id: serverMetrics.bootId,
    generation_id: getServerGenerationId(),
    mediaLimits,
    features,
    voice,
    readiness,
    whisper_health,
    openai_whisper_budget,
    meeting_summary,
    // 6.54.0: the lens gist engine (lib/lens-gist.ts); detail on /api/lens-gist/config.
    lens_gist: lensGistPublicHealth(),
    tts_local,
    codex_models,
    cursor_models,
    ollama_models: {
      ready: ollama_models.ready,
      model: ollama_models.model,
    },
    meeting_sync,
    meeting_library: {
      layout: meetingLibrary.layout,
      ready: meetingLibrary.layout !== 'invalid_explicit_root',
      warningCount: meetingLibrary.warnings.length,
    },
    unsaved_captures,
    stranded_captures,
    chunk_embeddings: chunkEmbeddings,
    speaker_corrections: speakerCorrections,
    review_audio: reviewAudio,
    ...(voiceProvenance ? { voice_provenance: voiceProvenance } : {}),
    capabilities: {
      meetingAsk: { ...meetingAskCapabilities(), webRetrieval: meetingWebCapability().available },
      // 6.91.0: learnedStyle ("Your style", enabled = the server switch) and polishOptions ("Previous polish").
      dictationCleanup: {
        models: DICTATION_CLEAN_MODELS, customInstructions: customInstructionsCapability(),
        learnedStyle: learnedStyleCapability(), polishOptions: polishOptionsCapability(),
      },
      // 6.67.0: glasses pairing (docs/pairing-contract.md). Public on purpose: the phone
      // reads it before it holds a token, and an older server omits it, which is how
      // the phone knows to say "Update COS on your Mac (server 6.67 or newer)".
      pairing: { version: PAIRING_PROTOCOL_VERSION },
      // Open COS on the web from the glasses app: POST /api/web-session/phone-link (routes/web-control.ts).
      // Present only while COS Control Web is on, which is when the route is mounted. An older
      // server omits it, and the app then hides its row.
      ...(webControlEnabled() ? { webPhoneLink: WEB_PHONE_LINK_CAPABILITY } : {}),
      // Advertised on the PUBLIC health route on purpose: a client deciding whether
      // to request a display ticket may not hold a usable token yet, and an old
      // server simply omits this key, which is how a new client detects it.
      displayStream: {
        ticketSupported: true,
        ticketTtlSeconds: DISPLAY_TICKET_TTL_SECONDS,
        contentRequiresTicket: true,
      },
      transcription: {
        ...transcription,
        live: transcriptionLive,
        hq: transcriptionHq,
        profile: transcriptionProfile,
      },
      recovery,
      maintenance: {
        state: maintenance.state,
        admissionsOpen: maintenance.admissionsOpen,
        carriedAcrossBoot: maintenance.operation?.carriedAcrossBoot ?? false,
      },
      cliDebug: CLI_DEBUG_CAPABILITY,
      liveCues: withCueKinds(liveCues),
      ...(liveCuesV2Advertised() ? { liveCuesV2: liveCuesV2Advertised() } : {}),
      liveMeeting: liveMeetingCapability(),
      // 6.99.0: GET/PUT /api/meeting/title-steer (lib/meeting-title-steer.ts). Absent on an older server.
      titleSteer: TITLE_STEER_CAPABILITY,
      // Drop it P1: the pinned COS chat (routes/drops.ts). Codes only; `enabled` is false unless turned on. Absent on an older server.
      dropIt: dropItCapability(),
      // 6.99.19 Prep: notes and files before a call, kept in the meeting by an explicit bind (routes/prep.ts). Absent on an older server.
      prep: { ...PREP_CAPABILITY, serverInstanceId: getServerInstanceId() },
      // 6.77.0: codes only (this route is public): the protocol and whether the switch is on.
      transcriptCleanup: transcriptCleanupAdvertised(),
      richMedia: {
        text: true,
        pdf: richMedia.pdf,
        video: richMedia.video,
        maxAttachments: 5,
        // Sourced from the constants rather than restated here: video now has a
        // HIGHER cap than everything else, so a single hardcoded number on this
        // surface would tell a client to refuse a video the server accepts.
        maxBytesPerAttachment: MAX_OTHER_MEDIA_BYTES,
        maxVideoBytesPerAttachment: MAX_VIDEO_MEDIA_BYTES,
        maxVideoMinutes: 20,
        maxStillFrames: 8,
        videoUploadV2: {
          available: videoUploadV2.available,
          protocol: videoUploadV2.protocol,
          reason: videoUploadV2.reason,
        },
      },
      meetingLifecycle: {
        earlySyncClaim: getEarlyMeetingSyncSnapshot(),
        progressiveHq,
        finalization: getMeetingFinalizationSnapshot(),
      },
      ...(localFirstMeetings ? { localFirstMeetings } : {}),
      phoneMicrophoneMeetings: phoneMicrophoneMeetingsCapability(getServerInstanceId()),
      // 6.93.0 W8: which live Mac Voice N path is on (window by default since 6.93.0; anchors; off) and the window path's counts.
      macLiveVoices: macLiveVoicesSnapshot(),
      ...(morningBrief ? { morningBrief } : {}),
      tasks: {
        gate: taskBridgeAvailable() ? 'ready' : 'disabled',
      },
    },
    // /api/health is intentionally unauthenticated for setup diagnostics.
    // Publish capability only; job counts, retention identities, subscriber
    // counts, and the storage fingerprint remain internal.
    durable_query_jobs: {
      configured: durableJobs.configured,
      enabled: durableJobs.enabled,
      protocolVersion: durableJobs.protocolVersion,
      state: durableJobs.store.state,
    },
    // 6.52.0: the Messages trail's readers, process-wide since boot. Counts and a
    // timestamp only: stdout lines read, entries emitted, failures swallowed.
    messages_trail: {
      enabled: durableJobs.enabled && messagesTrailEnabled(),
      ...jobTrailStats(),
    },
    // 6.78.0 (P7 S5): how much boot-resumed work is parked for crash-looping the server. A
    // count only (health is public); the items and their Retry are behind the token at
    // GET /api/maintenance/status.
    crash_loop_parking: crashLoopParkingHealth(),
    // 6.95.0: speaker merge shadow mode, only while it is on (absent when off). Codes and counts
    // only (health is public): the proposals and the last error's text are behind the token at
    // /api/speaker-shadow/*.
    ...speakerShadowHealthFields(),
    // Key lanes (plan v4 3.1): `details.keyLanes` only while enabled. Absent, never null, when off.
    ...keyLanesHealthFields(),
  })
})

/** Never throws: health must not 500 because of the ledger. */
function crashLoopParkingHealth(): { enabled: boolean; parked: number } {
  try {
    const status = bootResumeGate().status()
    return { enabled: status.enabled, parked: status.parked.length }
  } catch {
    return { enabled: false, parked: 0 }
  }
}

/**
 * 7.0.2 (A7): what "Default" in a model picker resolves to, in model-router's own order
 * (lib/model-router.ts, the resolvedModel line): the request's model, then the session's
 * preference, then COS_G2_DEFAULT_MODEL, then DEFAULT_MODEL. A picker on "Default" sends no
 * model, so the request step only names a model a caller passes in. `source` says which step won.
 * A slot name only: never a key profile (closedEnvDefaultModel and getSessionModel are closed).
 */
export type DefaultModelSource = 'request' | 'session' | 'profile' | 'env' | 'built-in'
/** `preference` is null only for `profile`: the session is bound to a key profile, never named here (plan 5.2). */
export function resolveDefaultModel(input: { requested?: ModelPreference | null; sessionModel?: ModelPreference | null; sessionProfile?: boolean; env?: string | undefined }): { preference: ModelPreference | null; source: DefaultModelSource } {
  if (input.requested) return { preference: input.requested, source: 'request' }
  if (input.sessionModel) return { preference: input.sessionModel, source: 'session' }
  // model-router routes a session bound to a profile through that profile when the request names no model.
  if (input.sessionProfile) return { preference: null, source: 'profile' }
  const env = closedEnvDefaultModel(input.env)
  if (env) return { preference: env, source: 'env' }
  return { preference: DEFAULT_MODEL, source: 'built-in' }
}
// A session id is only looked up in the in-memory session map (an unknown id reads null), so nothing else is checked.
function defaultModelField(sessionQuery: unknown): { preference: ModelPreference | null; source: DefaultModelSource } {
  const sid = typeof sessionQuery === 'string' && sessionQuery.length <= 128 ? sessionQuery : ''
  const sessionModel = sid ? getSessionModel(sid) : null
  const sessionProfile = !!sid && !sessionModel && isProfilePreference(getSessionBinding(sid))
  return resolveDefaultModel({ sessionModel, sessionProfile, env: process.env.COS_G2_DEFAULT_MODEL })
}

// Stable app slots backed by Codex + Cursor live catalogs. Authenticated by
// global /api middleware; ?refresh=1 forces discovery.
healthRouter.get('/models', async (req, res) => {
  const forceRefresh = req.query.refresh === '1'
  const catalog = await getCodexModelCatalog(forceRefresh)
  const cursorCatalog = await getCursorModelCatalog(forceRefresh)
  const ollamaCatalog = await getOllamaCatalog(forceRefresh)
  const durableJobs = durableQueryJobStatus()
  const localFirstMeetings = localFirstMeetingsCapability(getServerInstanceId())
  const transcription = getTranscriptionPolicySnapshot()
  const transcriptionHq = getHighQualityTranscriptionCapability()
  const transcriptionLive = getWhisperPreviewCapability()
  const transcriptionProfile = getTranscriptionProfileStatus()
  const progressiveHq = getProgressiveHqSnapshot()
  const richMedia = await getRichMediaProcessingCapabilities()
  const videoUploadV2 = videoUploadV2Capability(richMedia.video)
  const cursorOptions = cursorCatalog.options.filter(option => !!option.id)
  const ollamaOptions = isOllamaProviderReady() && ollamaCatalog.model
    ? [{ preference: 'ollama' as const, id: ollamaCatalog.model, displayName: ollamaCatalog.model }]
    : []
  // Same helper and the same three key names as /api/health, for the reason
  // liveCues carries three lines below: the companion's 15s liveness poll reads
  // THIS surface and Main.ts states outright that /api/health alone is not used,
  // so a capability published only there is invisible to the phone.
  const threadAttach = threadAttachCapability()
  // mintDisplayTicket refuses an empty key, because a ticket signed with '' can
  // never verify. Omit the field rather than publish a dead capability.
  const apiToken = process.env.COS_API_TOKEN ?? ''
  // Final review S8 (Q1 and the lead, 2026-11-10 02:20): only a caller the API token let in (the glasses, the phone app,
  // COS Control) gets a display-stream ticket. A browser signed in by cookie never does: Control Web never uses one, and
  // a ticket's socket is authorized once at connect, so it would outlive "Sign out every browser". Fails closed: a
  // request the gate did not mark as the token door gets none.
  const ticketCaller = res.locals?.[API_AUTH_BY_LOCAL] === 'token'
  res.json({
    ...catalog,
    ...threadAttachHealthFields(threadAttach),
    // 7.0.2 (A7): what a picker's "Default" resolves to (?sessionId= adds that session's preference).
    defaultModel: defaultModelField(req.query.sessionId),
    // 6.62.0 (plans 3.5, 3.11): the phone reads THIS surface, so the live-Continue counters
    // and the per-provider action contract are published here too, same helpers as health.
    ...continueLiveHealthFields(),
    providers: mergeProviderSections(providerActSections(liveProviderActInput({
      attachEnabled: threadAttach.enabled,
      forkProviders: threadAttach.forkProviders ?? [],
      sessionCancel: sessionCancelFeature(sessionHooksEnabled(), hookHaltReady(cachedHookStatus()), codexDeskHaltReady(), cursorDeskHaltReady(cachedHookStatus())),
    })), providerObserveFields({ state: cachedHookStatus().state, ready: hookHaltReady(cachedHookStatus()) })),
    options: [
      ...(catalog.options ?? []),
      ...cursorOptions,
      ...ollamaOptions,
    ],
    // Step 2a (Sessions chat-style layout): each agent's efforts, the values POST /api/query-jobs accepts. Additive.
    efforts: modelEfforts(),
    cursor: cursorCatalog,
    cursorReady: isCursorProviderReady(),
    ollama: {
      origin: ollamaCatalog.origin,
      model: ollamaCatalog.model,
      models: ollamaCatalog.models,
      refreshedAt: ollamaCatalog.refreshedAt,
    },
    ollamaReady: isOllamaProviderReady(),
    // Key lanes (plan v4 3.1): `keyProfiles` only while a profile is active. Absent when off.
    ...keyProfilesModelsField(),
    // PH plan P1: where the calendar comes from. Counts only, never titles; not on public /api/health.
    calendar: calendarStatus(),
    serverInstanceId: getServerInstanceId(),
    // Minted here rather than on a route of its own: this response is already
    // authenticated, and the mint is stateless, so it costs nothing and stores
    // nothing.
    //
    // TWO THINGS THIS ROUTE IS NOT, both of which the client must plan around:
    //
    // 1. It IS fetched before every connect in the 6.8.441 client — every retry
    //    calls connectDisplayBus() with no argument, which re-runs
    //    probeConnectionTarget, which fetches this route. Do not assume that of
    //    any OTHER client: nothing in the protocol requires it, and a client that
    //    minted once at pairing would go content-free one TTL later.
    // 2. Its drain behaviour is NOT what classifyRecoveryRoute implies. That
    //    classifier puts /api/models in OPERATION_GET_PREFIXES, but its only
    //    consumer — recoveryAdmissionMiddleware — is never mounted in this build,
    //    and the gate that IS mounted (server/index.ts) returns next() for every
    //    GET/HEAD/OPTIONS on its first line. So this route answers 200 during a
    //    COS Control drain today. Treat the classifier's verdict as the contract a
    //    build that mounts that middleware would enforce, not as current behaviour.
    //    (The ticketed display-stream path is exempt either way, so an already-held
    //    ticket keeps working through a drain — which is still why the TTL has to
    //    outlive one.)
    //
    // So the CLIENT carries the re-mint obligation: fetch /api/models and reconnect
    // when a display-stream `ready` frame reports `contentAuthorized: false`,
    // retrying if the fetch 503s. Nothing on the server can re-mint on the
    // client's behalf.
    //
    // AUTHORIZATION IS DECIDED ONCE PER SOCKET, at connect. A ticket that was
    // valid when the EventSource opened keeps that socket authorized for its whole
    // life — QA on 2026-09-01 held an 8-second ticket open for 32s and content
    // kept flowing. That is deliberate: the shipped client re-mints only on
    // RECONNECT, never on a timer, so a per-event re-check would blank every
    // 6.8.441 lens fifteen minutes into a meeting. The TTL therefore bounds how
    // long a LEAKED URL can open a new socket, not how long an open socket lives.
    // Changing that is a breaking change that needs a client version gate first.
    ...(apiToken && ticketCaller ? { displayStreamTicket: mintDisplayTicket(apiToken) } : {}),
    capabilities: {
      meetingAsk: { ...meetingAskCapabilities(), webRetrieval: meetingWebCapability().available },
      // 6.91.0: learnedStyle ("Your style", enabled = the server switch) and polishOptions ("Previous polish").
      dictationCleanup: {
        models: DICTATION_CLEAN_MODELS, customInstructions: customInstructionsCapability(),
        learnedStyle: learnedStyleCapability(), polishOptions: polishOptionsCapability(),
      },
      durableQueryJobs: {
        enabled: durableJobs.enabled,
        protocolVersion: durableJobs.protocolVersion,
        // 6.52.0: jobs journal `trail` events and carry `snapshot.trail`. The app reads
        // THIS surface (not /api/health) and falls back to the activity log without it.
        // False whenever jobs themselves are off or COS_MESSAGES_TRAIL=0.
        trail: durableJobs.enabled && messagesTrailEnabled(),
        // 6.78.0 Messages steer: present only with COS_MESSAGES_STEER on and a Claude CLI that
        // takes stream-json input (probed once). Absent, the app shows today's UI.
        ...steerCapabilityField(durableJobs.enabled),
        ...(durableJobs.enabled ? { maintenanceWorkflows: ['meeting-consolidation-v1'] } : {}),
      },
      // 6.52.0: the session questions API and its client contract. A client polls
      // `GET /api/session-questions?client=glasses|phone` every `pollIntervalMs`; one
      // quiet for `liveWindowMs` hands every held request back to the Mac.
      sessionQuestions: sessionQuestionsCapability(),
      // 6.52.1: Sessions prompt events carry additive `turn_started_at` (ISO), the
      // real user-record time. Transport `at` stays the seed/live stamp. Absent on
      // 6.52.0, the client falls back to a local pin.
      runningTurnMeta: { protocolVersion: 1 },
      transcription: {
        ...transcription,
        live: transcriptionLive,
        hq: transcriptionHq,
        profile: transcriptionProfile,
      },
      meetingLifecycle: {
        earlySyncClaim: getEarlyMeetingSyncSnapshot(),
        progressiveHq,
        finalization: getMeetingFinalizationSnapshot(),
      },
      cliDebug: CLI_DEBUG_CAPABILITY,
      recovery: managedRuntimeCapability(),
      // Same helper as /api/health — the companion's 15s liveness poll reads
      // THIS surface, so a value present only on /api/health leaves the
      // live-cues indicator blind.
      liveCues: withCueKinds(liveCuesCapability()),
      ...(liveCuesV2Advertised() ? { liveCuesV2: liveCuesV2Advertised() } : {}),
      liveMeeting: liveMeetingCapability(),
      // 6.99.0: GET/PUT /api/meeting/title-steer (lib/meeting-title-steer.ts). Absent on an older server.
      titleSteer: TITLE_STEER_CAPABILITY,
      // Drop it P1: the pinned COS chat (routes/drops.ts). Codes only; `enabled` is false unless turned on. Absent on an older server.
      dropIt: dropItCapability(),
      // 6.99.19 Prep: notes and files before a call, kept in the meeting by an explicit bind (routes/prep.ts). Absent on an older server.
      prep: { ...PREP_CAPABILITY, serverInstanceId: getServerInstanceId() },
      richMedia: {
        video: richMedia.video,
        maxPromptVisuals: MAX_MODEL_IMAGE_INPUTS,
        videoUploadV2: {
          ...videoUploadV2,
          // The first private train deliberately admits only one video and no
          // other visual attachment. This keeps a server fallback at its
          // proven 16-frame policy inside the provider-wide 16-image ceiling.
          promptAdmission: {
            maxVideos: 1,
            maxOtherVisualsWithVideo: 0,
          },
        },
      },
      ...(localFirstMeetings ? { localFirstMeetings } : {}),
      phoneMicrophoneMeetings: phoneMicrophoneMeetingsCapability(getServerInstanceId()),
      // 6.93.0 W8: which live Mac Voice N path is on (window by default since 6.93.0; anchors; off) and the window path's counts.
      macLiveVoices: macLiveVoicesSnapshot(),
      tasks: {
        gate: taskBridgeAvailable() ? 'ready' : 'disabled',
      },
    },
  })
})
/** 6.78.0: `{ steer }` for /api/models `durableQueryJobs`, or nothing at all. */
export function steerCapabilityField(jobsEnabled: boolean): { steer?: { protocolVersion: 1; providers: ['claude'] } } {
  const steer = messagesSteerCapability({ jobsEnabled, cliSupported: claudeSteerSupportKnown() })
  return steer ? { steer } : {}
}

// GET /api/cli-session — returns current CLI session ID for cross-device resume
healthRouter.get('/cli-session', (req, res) => {
  const cosSessionId = req.query.sid as string | undefined
  const cliSid = getAvailableCliSessionId(cosSessionId)
  res.json({ cliSessionId: cliSid ?? null })
})
