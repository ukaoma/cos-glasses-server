# COS Glasses Server

Self-hosted AI heads-up display for **Even G2 smart glasses**. Runs on your Mac,
talks to your local **Claude Code, Codex, or Cursor Agent** CLI, and pushes answers, voice
transcription, and notes to the lens. Your data never leaves your machine, and no
API key is pasted into the phone for chat.

## Quick start

```bash
npx --yes @gotcos/glasses-server@latest
```

For the optional COS Control macOS menu bar app, run the same non-mutating
readiness check it uses before guided installation:

```bash
npx --yes @gotcos/glasses-server@latest --prepare-only
```

COS Control then installs the same npm package as a launchd-managed runtime.
The original foreground command remains supported and unchanged.

Normal server start checks Node, finds your CLI, checks voice and image
processing, writes `~/.cos-glasses/.env`, and starts the server on
`0.0.0.0:3141`. Optional Whisper and Kokoro models are provisioned when their
local services start; `--prepare-only` intentionally does not download or
install optional models, write COS configuration, or start a listener. It may
invoke an installed agent CLI's read-only version/auth probe, and that CLI may
maintain its own user cache. On boot the server prints
an **API token** — paste that into the COS Glasses app. Only one COS Glasses
server may run on a Mac at a time; a second `npx` or source runner exits before
opening ports or touching shared conversation/media state. Version 6.6.0 also
gives that server a durable identity and boot-scoped display replay, allowing
build 188+ to reconnect after a Tailscale, Wi-Fi, or process interruption
without silently losing completed replies.

## Requirements

- **Node.js 20.11+** — https://nodejs.org
- **Claude Code CLI** (Opus/Fable/Sonnet). Claude Desktop alone does not install
  the terminal command. Install it on one line with
  `npm install -g @anthropic-ai/claude-code` (**never with `sudo`**), then run
  `claude` and finish the browser sign-in
  _or_ **Codex CLI** (GPT Frontier/Balanced) — https://developers.openai.com/codex/, then `codex login`
- _Optional:_ **Cursor Agent CLI** for Composer 2.5 Fast and the newest Grok high-fast.
  Ensure `agent` is on `PATH`, run `agent login`, and verify `agent models`
  lists `composer-2.5-fast` and a `cursor-grok-*-high-fast` id. COS maps
  `cursor-grok` to the newest high-fast it finds; it never silently substitutes
  Claude or Codex.
- **Even G2 glasses** + the **COS Glasses** app from the Even Hub
- `brew install whisper-cpp` for free local voice (the launcher can download the model)
- _Optional:_ `brew install python@3.12 ffmpeg poppler espeak-ng` for local Kokoro
  spoken replies on Apple silicon (Python 3.11-3.12 is supported). `ffmpeg`
  also enables photo/video attachments; `poppler` enables PDF text and page
  previews. TXT, Markdown, CSV, and JSON attachments need no extra tool. Text
  chat remains available without these optional dependencies.
- _Optional:_ **Tailscale** so your phone reaches your Mac from anywhere

> No provider API key is needed for chat when using signed-in CLIs. Usage is
> billed to the corresponding Claude, Codex, or Cursor subscription. Pick a
> provider per query, or set a default with `COS_G2_DEFAULT_MODEL`
> (`opus`|`fable`|`sonnet`|`codex-frontier`|`codex-balanced`|`cursor-grok`|`cursor-composer`|`ollama`).
> Claude tier aliases and the two GPT slots resolve dynamically, so new model
> releases do not require a new glasses package. GPT discovery refreshes every
> 15 minutes and retains its last-known-good catalog through transient failures.
> Cursor discovery also refreshes every 15 minutes and retains its last-known-good
> catalog through transient failures.
> Cursor **Agent** mode can edit files and run shell commands in the selected
> workspace. Choose **Ask** mode when you want a non-editing answer; clients that
> omit the execution mode default to Ask.
> Existing `COS_CODEX_MODEL` / `COS_CODEX_REASONING_EFFORT` settings remain
> supported on the migrated Frontier slot; leave them blank for auto-latest.
> Codex runs **sandboxed read-only** by default. Set
> `COS_CODEX_SANDBOX=workspace-write` for workdir writes + outbound network
> (`sandbox_workspace_write.network_access=true` is passed by the managed server
> and should also be set in `~/.codex/config.toml` for interactive Codex).
> Local Ollama is a **fourth picker**, shown only when `ollama serve` answers
> `GET http://127.0.0.1:11434/api/tags` with a pulled model. Direct
> `POST /api/chat` — not Codex `--oss`. Optional pin: `COS_OLLAMA_MODEL`.
> `COS_CODEX_EXTRA_ARGS` is a Codex CLI hatch, not the Ollama UX. See Configuration.
> **Claude is the most permissive provider by default.** It runs with
> `--dangerously-skip-permissions`, so a glasses query on the Claude/Opus path can
> run shell commands and read, edit, and write files on this Mac without prompting
> you. That is what makes the glasses useful for real work, and it has been the
> behavior for some time — but as of 6.18.3 the model is also correctly *told* it
> has those tools, so you will see it use them more readily than before.
> Set `COS_CLAUDE_TRUST_MODE=allowlist` to remove Claude's permission bypass
> and restrict it to COS's explicit per-query tool allowlist; undeclared tools
> then fail closed without prompting. In allowlist mode the query keeps web
> search/fetch and **read-only workspace access** (Read, Glob, Grep) — no
> shell, no edits, no writes. Only the exact value `allowlist` restricts
> anything — any other value logs a warning and stays trusted. Servers before
> 6.41.0 denied ALL workspace reads in allowlist mode; if a hardened install
> answers "I don't have access to your workspace files", update the server.

## Connect your phone (the one gotcha)

The glasses app runs on your iPhone and must reach this server on your Mac.

1. The launcher binds `0.0.0.0` (all interfaces) for you.
2. **Same WiFi (simplest):** find your Mac's LAN IP (System Settings > Wi-Fi > Details), and in the COS Glasses app enter `http://192.168.x.x:3141`.
3. **From anywhere:** install **Tailscale** on the Mac + iPhone (same account), note the Mac's `100.x` address, and enter `http://100.x.x.x:3141`.
4. Either way, paste the **API token** the server printed at boot.

To restrict the server to localhost only, set `BIND_HOST=127.0.0.1` in `~/.cos-glasses/.env`.
The built-in IP allowlist blocks public-internet traffic regardless. Its mesh
range is the exact Tailscale/CGNAT allocation (`100.64.0.0/10`), not all of
`100.0.0.0/8`; RFC1918 LAN ranges remain supported.

## What it does

- Ask anything, get a streamed answer on the lens (`/api/query`, `/v1/chat/completions`)
- With COS Glasses build 204+, server-owned durable queries are on by default:
  accepted work survives phone backgrounding, the phone going offline after the Mac
  accepted it, a server restart before it started (since 6.61.3),
  WebView reloads, and network handoffs, then reattaches without duplicate work
  or duplicate replies
- Choose Opus, Fable, Sonnet, GPT Frontier, GPT Balanced, Composer 2.5 Fast, or
  the newest Grok high-fast. Cursor slots fail closed when the local CLI or concrete model
  is unavailable; optional redacted tool activity streams only to the
  authenticated query that requested it
- Message History + cross-day "reference message N" — your chats are archived by day
  and every message keeps a permanent number you can recall (`/api/archive`, `/api/message/:num`)
- Recent/history responses preserve validated photo references. Recovery uses
  exact session + global-message + message-era identity without exposing storage
  paths. Ambiguous pre-version historical refs fail closed; unversioned refs are
  recovered only inside the active era when created and associated after its boundary.
- Send phone photos with queued prompts, and review assistant-selected generated,
  research, or explicitly used email images in Messages and on the G2 lens
- Recover long voice prompts after phone, network, or server interruptions. Audio
  chunks are saved before transcription and retained locally for 72 hours. On
  compatible app builds, their warm transcript also appears live while speaking;
  final HQ transcription remains authoritative.
- Live voice capture + transcription during meetings
- With COS Glasses build 209+ and server 6.11.0+, meetings continue recording
  locally through a network interruption. Reconnecting reconciles the exact
  chunks already stored by the Mac, uploads only missing audio, and finalizes
  through an idempotent save receipt without duplicating the meeting.
- Since 6.19.0, meeting audio whose save never lands is quarantined for 72 hours
  (`COS_UNSAVED_AUDIO_RETENTION_HOURS`) instead of being cleaned up, surfaces on
  `/api/health` as `unsaved_captures`, and can be recovered into a durable
  meeting scribe with one authenticated call
  (`POST /api/meeting/orphans/:sessionId/recover`; list via
  `GET /api/meeting/orphans`).
- Local whisper.cpp transcription (free and local-only by default). OpenAI
  Whisper fallback is optional and requires both the exact
  `COS_OPENAI_WHISPER_FALLBACK=1` opt-in and a configured key; a key alone never
  uploads audio.
- HQ prompt dictation is requested by default; the phone's **Fast mode** switch
  opts into the fast engine (the STT Preview model since 6.73.0). Server 6.16.0 reports whether full local large-v3 actually
  ran, and compatible companions alert once if an HQ request used Fast or
  Cloud instead of silently claiming HQ.
- Local-first spoken reply playback through Kokoro on Apple silicon. The first
  use creates a private Python environment and downloads its model without
  blocking the API. Selecting Local fails closed; `local_first` can fall back
  to OpenAI TTS only when a key and budget are available. `/api/health`
  reports the independent `tts_local` state and current engine.
- Tasks / calendar / people context **if** you run the
  [COS Starter Kit](https://www.gotcos.com) (`COS_SCRIPTS_DIR`); otherwise it is
  glasses + AI only
- Welcome weather on the glasses home screen via authenticated
  `GET /api/welcome-context?lat=&lon=`. The phone supplies GPS (Even Hub
  location permission); this server only proxies Open-Meteo. Without phone
  coords the route uses last-known process coords, then optional
  `COS_WEATHER_DEFAULT_*`, otherwise omits weather. Optional `nextEvent`
  appears when `COS_SCRIPTS_DIR` calendar data is available.

## Session hooks (6.48.0)

Claude Code can tell the server what each session is doing (started, prompt submitted,
waiting on a permission, turn stopped, ended) through its own hooks. Install them once:

```bash
npx --yes @gotcos/glasses-server@latest --hooks install --dry-run   # shows the merge, writes nothing
npx --yes @gotcos/glasses-server@latest --hooks install             # merges into ~/.claude/settings.json
npx --yes @gotcos/glasses-server@latest --hooks status
npx --yes @gotcos/glasses-server@latest --hooks uninstall
```

The install keeps every hook you already had, backs the file up, and copies a small
POSIX sh script to `~/.cos-glasses/bin/cos-session-hook`. The script writes one file per
event into `~/.cos-glasses/data/hook-spool`. It contacts the server in exactly two cases:
a permission request, only after the desk has been idle for 90 s (see the 6.52.0 note
below), and a Cursor composer's Stop, only when a turn is queued for it (6.51.0). Every
other event is a file write, so a server that is down or restarting never delays a
session. Sessions report `state_source: hook` on `/api/agent-sessions` and
`/api/claude-sessions` from their next event on (Claude Code 2.1.272 reloads its hooks
when the settings file changes, so open tabs need no restart; they may show Claude's
"hooks modified externally" notice once, which is expected: the user-level file changed
under them). A later COS Control offers the same install from its Sessions tab. Rows
change only while the server runs with `COS_CLAUDE_SESSIONS_ENABLED=1`
(`--hooks status` prints `serverApplies`). Turn the ingestion off with `COS_SESSION_HOOKS=0`
(the spool is still drained and stamped, rows are exactly as before). Removing the package
does not remove the hooks: run `--hooks uninstall` first.

Since 6.48.1 the hooks also drive the follow-up queue (a queued Continue lands when the
engine closes the turn: its `Stop` hook followed by its registry record flipping idle,
which is when every Stop hook has returned), the attach gate (a Desktop holder whose
turn just ended reads idle at once), and the live session stream (every `status` draft
carries `agent_state` and friends; `?after=<epoch>.<cursor>` replays what the ring holds
after a reconnect and seeds afresh when it holds nothing, `?seed=turn` opens at the
current prompt). `COS_SESSION_HOOK_SSE=0` omits the extra status fields and the live
state drafts; the `cursor`, `epoch` and `id:` line stay.

Since 6.49.0 a Continue can land in the running session itself, so the Desktop tab or
the `claude` in a terminal that you left open shows the turn and answers it with its own
context, instead of a resume child writing to the transcript behind that window. It is
on by default since 6.62.0; set `COS_CONTINUE_LIVE=0` to disable it. The server writes the turn to the session's own inbox
(the socket Claude Code publishes in `~/.claude/sessions/<pid>.json`, in the line format
its help text documents), pinned to the full session id, and calls it delivered only
when the session's transcript shows the message accepted; every other outcome takes the
6.48.2 path unchanged. A frame written but not seen accepted holds the turn as
`live_unverified` (retryable) and is never written twice; only after 60 s without an
acceptance row does the resume child run. `/api/health` reports `continueLive`
(enabled, attempts, delivered, fallbacks by reason). The live stream also carries a
`tool_outcome` on the status draft that follows each tool result (`+14 -2`,
`235 lines`, `41 lines`, `exit 1`), which a client that predates it takes as a no-op.
**Where to set the flag:** `~/.cos-glasses/.env` (read at boot; the plist wins when
both carry it). COS Control's allowlist does not carry `COS_CONTINUE_LIVE` through
0.5.233, so a value set only in the LaunchAgent plist is dropped by the next
Install/Repair/Update Server; Control 0.5.234 is to add it.
Since 6.49.1 a lease yields: a completed, unpinned Continue binding stops holding its
thread 90 s after its turn ends (it held it for the whole 30 min TTL before), so a
follow-up from another surface, or the queue drainer, attaches at once instead of
waiting out the lease; a binding with a turn in flight still refuses `native_target_busy`.
The turn ledger is read across every binding of a thread, so a draft re-sent through a
new binding (the phone attaches per send; a parked draft drains through the drainer's
own) replays rather than repeats.
`GET /api/agent-sessions/:provider/:id?turns=N` (6.50.0, N from 1 to 40) adds
`recent_turns` (oldest first, `{ role: 'user' | 'assistant', text, at? }`, tools and
sub-agents omitted) and `recent_turns_more` to the detail payload, read backward from
the end of the transcript; without `turns` the payload is unchanged. The glasses use it
to scroll back through a running session's conversation.
Session questions (AskUserQuestion) and tool approvals can be answered from the glasses or phone through `POST /api/permission-requests/ask`. That route uses the per-install hook token checked before the body is read; other routes retain API-token authentication.

**6.71.7: Reinstall hooks in COS Control after updating.** The new hook stamps interactive questions with `askHold:1`. When an answering client is connected (a qualifying poll in the last 30 seconds), or wearer presence is still recent, COS holds the question while its native Mac dialog stays available. The card appears on the glasses after the Mac is idle for 90 seconds (the configured desk threshold). Once visible, returning to the desk does not remove it mid-read. The first desk or glasses answer wins; a matching completion, cancellation, session end, expired deadline, disconnected hook or maintenance drain clears it. A connected hold-capable app counts without a fresh touch. Without a connected client or recent presence, the question stays Mac-only.

The existing away-hold and hook timeout ceilings still apply; a question never outlives its hook. Approvals, unstamped hooks and background/child sessions keep the older desk-idle and presence rules described below. Roll back only the new question rule with `echo 0 > ~/.cos-glasses/hook-ask-hold` (no reinstall). Restore it with `echo 1 > ~/.cos-glasses/hook-ask-hold`. Downgrading the server requires **Reinstall hooks** again. Until reinstalling, Codex/ Cursor desk-cancel can be unavailable; Codex may request hook trust again. No Control release is needed.

The client contract (also at `/api/models` `capabilities.sessionQuestions`):

- Poll `GET /api/session-questions?client=glasses` (or `client=phone`) with X-Cos-Token
  every `pollIntervalMs` (3,000 while requests are pending; otherwise 10,000). Only those two `client` values count as a live
  answerer; a poll without `client`, or with any other value, is answered but never
  counts. A client quiet for `liveWindowMs` (30,000) hands every held request back,
  except one the away hold holds (6.60.0, below).
- The response carries `enabled`, `mode`, `protocolVersion` (1), `pollIntervalMs`,
  `liveWindowMs`, `pending` and `items` (a question's `questions`, or an approval's
  `approval`: `{tool, summary, detail}`, the command, path or URL exactly as it will run,
  cut at 160 and 4,000 characters with ` ...(+N chars)`, with only secrets redacted).
- Answer with `POST /api/session-questions/:id/answer`: `{clientAnswerId, answers}` for
  a question (one `{labels, other}` per question; free text with a comma is sent quoted),
  `{clientAnswerId, decision}` for an approval (`allow` or `deny`). The first answer
  wins; a retry with the same `clientAnswerId` replays it. 409 `already_answered`,
  `handed_to_desk` or `expired`, and 410 `hook_gone`, say why an answer came too late;
  404 `not_found` after a server restart or once a settled item is pruned (10 minutes);
  503 during a maintenance drain, when every held item has already gone back to the Mac.

For approvals and unstamped questions, touching the Mac hands a held request back to its dialog at once; the deadline is 110 s,
or the away hold's.

**The older away hold (6.60.0, retained for approvals and unstamped questions).** A request that starts while you are away (the desk idle 90 s,
the same threshold as above) is held for up to 10 minutes, but only when the glasses or the
phone that show held questions report that you touched them in the last 30 minutes.
The client contract (COS Glasses 6.9.563 and later):

- Poll `GET /api/session-questions?client=glasses|phone&hold=1&presenceAgeMs=<int>`.
  `hold=1` says this client shows held questions. `presenceAgeMs` is the milliseconds since
  the latest real wearer evidence (glasses: a ring, temple or lens gesture; phone: a touch
  while COS is in front), a whole number from 0 to 86,400,000, and is left out when there is
  none since the app started. The worn status never counts (COS Glasses 6.9.570 and later):
  wear detection can be turned off, and then it always reads not worn.
- Only a poll with `hold=1` AND a valid `presenceAgeMs` counts toward the hold. The server
  keeps the newest such presence in memory, on the monotonic clock and the wall clock, and
  reads its age as the larger of the two (so a Mac that slept never makes it look newer).
  Recent means within `COS_PERMISSION_BROKER_AWAY_RECENT_CLIENT_S` (default 1800, clamped to 0
  through 86400; under 30 it means the 30 s live window). After a server restart nothing is
  recent until such a poll.
- A `hold=1` poll without presence (a connected lens nobody touches) makes no client live and
  holds nothing. A poll without `hold=1` (COS Glasses 6.9.562 and earlier, every older phone
  build) keeps the 6.59.0 meaning exactly: live for 30 s, a 110 s hold, and never the away
  hold.

Held that way, a request stays answerable while no client is polling, so glasses or a phone
that come back can still answer it. It is re-checked every 1.5 s: once no client is live and
your latest presence is older than the window, it goes to the Mac's dialog. Touching the Mac
still hands it back within 1.5 s, and a request that arrives while you are at the desk still
goes straight to the dialog. With no recent presence (a Claude Remote Control session with
no glasses, say) nothing changes from 6.59.0: `{}` at once and the Mac's dialog.

It is never held past the hook's own wait: the PermissionRequest `timeout` in
`~/.claude/settings.json` (630 s after Install hooks; 130 s on an install from before 6.60.0)
and the wait the hook stamps on the request, the lesser, minus 10 s. Until Install hooks has
run, the hook waits no longer than 6.59.0 could hold, so the away hold is off entirely and the
broker is 6.59.0. After updating, `--hooks status` reads `drift` with `priorWaitOnly: true`
until Install hooks (COS Control) or `npx --yes @gotcos/glasses-server@latest --hooks install`
is run once; cancel from the lens keeps working meanwhile. `COS_PERMISSION_BROKER_AWAY_HOLD_S`
sets the hold (default 600, clamped to 30 through 600; `0` turns the away hold off; a `hold=1` lens still needs recent presence to count as live).
Additive fields, every earlier one unchanged:

- each item: `answerable` (true while listed), `awayHold` (held by the away hold) and
  `waitingAtMac` (false while listed). `deadlineAt` is the latest it stays answerable; it goes
  sooner when your presence lapses with no client polling.
- the response: `awayHoldMs` (how long a request that starts now is held at most with recent
  presence; 0 when off or before Install hooks), `awayRecentClientMs` (the presence window,
  0 when the hold is off), `settled` (recently settled items, newest first: every one the Mac
  still waits on, and the newest others up to 32; `id`, `sessionId`, `provider`, `kind`,
  `tool`, `createdAt`, `deadlineAt`, `settledAt`, `resolution`, `answerable: false`,
  `awayHold`, `waitingAtMac`; never the questions, the card or the answer), `waitingAtMac`
  (how many of them the Mac's own dialog still waits on), `serverStartedAt` (when this server
  process started) and `waitingAtMacForgottenBefore`.
- `waitingAtMac` is true when the server handed the request to the Mac's dialog (back at the
  desk, expired, no client, drained) and that request has not been finished since: its own
  tool has not finished or been denied, its turn has not ended, and its session row does not
  read ended. No hook marks the moment a dialog is approved, so an approved tool that is
  still running reads as waiting. It is kept an hour, or up to a day while the session's own
  row still waits on that request.
- Forgot vs moved past: an entry you saw waiting that is no longer in `settled` was moved past
  if its `settledAt` is after `waitingAtMacForgottenBefore`; at or before it (or from a server
  with another `serverStartedAt`), the server forgot it, and the Mac may still be waiting.
- `/api/models` `capabilities.sessionQuestions.awayHoldMs` and `awayRecentClientMs`, the same numbers.

Allow once or deny only: no permission rule is ever written. Rows carry
`pending_question_id` or `pending_permission_id` while a request is held, and a question
row reads `waiting_kind: question` whatever the switch says; `/api/health` reports
`permissionBroker` (counters and timestamps, no ids or text).

## Cancel a run from the glasses (6.53.x)

The glasses' Cancel run row stops what a session is doing, the way the desk's own stop
button does. It needs **server 6.53.0 or later and COS Glasses 6.9.529 or later**;
**6.53.4 is recommended** (it owns the whole process tree, holds a desk cancel, fixes
the false fences 6.53.1 left, and never releases a fence when `ps` cannot answer).

- **A turn COS started** (`cos_turn`) is stopped by the server: its whole process tree is
  signalled and the turn settles `turn_cancelled`.
- **A run at the desk** (`desk_run`: a Desktop tab or a terminal `claude`) is stopped by the
  session hook at its next tool call, so a reply that is pure text finishes first. This
  needs the hooks installed, and after every server update that changes the hook script
  (6.53.0, 6.53.3, 6.53.4) you must **run Install hooks once** (COS Control, or
  `npx --yes @gotcos/glasses-server@latest --hooks install`). Until then
  `--hooks status` reads `script_outdated` and its `advice` line says so; a script from
  6.53.0 to 6.53.3 can still stop desk runs meanwhile, anything older answers
  `hooks_outdated`. The PreToolUse hook runs before every tool call on the Mac and never
  contacts the server; it writes a spool file only for AskUserQuestion, ExitPlanMode and
  prompts, and always drains its input.
- **Codex and Cursor** runs at the desk answer `cancel_unsupported` ("Stop it there").
- **Fences a cancel left release themselves** once every process the cancelled turn
  started is confirmed gone: only `ps` answering "no such process" counts, and a `ps` that
  times out, cannot start or is missing keeps the fence. Any other fence is still released
  by hand (`GET /api/agent-sessions/fences`, then `POST .../fences/release` with
  `confirm: true`).
- **A cancel that lands while COS is handing a turn to the open session** writes the desk
  marker, and re-arms it once if the next prompt that session starts is exactly the
  delivered one. If your own prompt reaches the session first, the re-arm is dropped (and
  logged) rather than stop your run.

Meetings: a closed meeting's record ages out after **4 hours**, after which its status
reads `missing` and the phone stops asking to save it. Saving a known meeting that has no
transcript answers **404 `nothing_to_save`** (with its state); only an unknown id answers
`session_not_found`. From 6.71.14 a `missing` or `closed` capture whose audio reached the
unsaved-audio quarantine also carries an `outcome` (`receipted`, `recovered` or
`quarantined`) and a `disposition`, and for an id with no saved meeting the status answers **503 `recovery_pending`**
until boot recovery has run (see [Finished captures never read as live](#finished-captures-never-read-as-live-67114)).

## The summary behind the prompt box (6.54.0)

When you hold the ring on a finished session or message, COS Glasses 6.9.545 floats your
live words over a dimmed card of what you are replying to. From 6.54.0 the server writes
that card: `Outcome` (`Answer` for a message), `So what` and `You asked`, one lens row
each, instead of the reply's first lines. Older phones and older servers keep the
6.9.544 card.

**Longer lines, and meetings (6.55.0).** A phone with more room can say how long each line
may run, with `"chars": {"first": 100, "soWhat": 100, "third": 50}` in the request (COS
Glasses 6.9.546 asks for these, giving the first two lines two rows each). Each number must
be a whole number and is held to its bounds: 20 to 150 for the first line and `So what`, 20
to 80 for the third. Anything else is a 400. Without `chars`, or with `null`, the lines keep
their 6.54.0 lengths and the prompt is word for word what 6.54.0 sent, so 6.9.545 sees no
change. The budget is part of the cache key, so a card written long is never handed to a
phone that asked for a short one.

`"kind": "meeting"` writes a meeting's card from the meeting's own notes (title, time,
summary, decisions and action items), sent as `reply` with no `ask`: `Gist` (what the meeting
settled or covered, returned as `outcome`), `So what` (your next steps, left empty when
nothing is needed) and `Open` (one question still unresolved, returned as `open` and left out
when nothing is open). An `ask` sent with a meeting is ignored, and the notes are data the
model is told not to follow, the same as a reply.

**Pick the engine** the way the COS indexer does: `COS_LENS_GIST_ENGINE` wins, then the
choice saved with `PUT /api/lens-gist/config`, then the default. One engine never falls back
to another; `off` turns the summary off.

**Or chain them, for resilience.** `claude:sonnet,codex:gpt-5.6-terra` asks Claude first and
Codex when Claude fails, is cooling down, or says its session or usage limit is spent (a
limit, read from the provider's own error and never from an answer, skips that engine for 30
minutes at once). Running low on one plan no longer turns the summary off. A chain gets 70
seconds in all, shared in order. It is opted into, never the default: it sends a session's
reply to every provider in it, and an installed CLI is not consent (ChatGPT.app ships
`codex`). `PUT` takes either `engine` or `chain`, never both, and a saved `off` wins.

| Engine | Default model | Measured (2026-09-25, one call) | Tools it keeps |
|---|---|---|---|
| `claude` (default) | `sonnet` | 2 to 5 s, about 1.2k tokens | none (`--tools ""`, hooks off) |
| `codex` | `gpt-5.6-terra` (`gpt-6-luna`, `gpt-6-sol` work as well) | 3.2 to 3.7 s, about 11.4k tokens | shell, browser, image, agent, app and plugin tools off; web search off |
| `cursor` | `grok-4.7-low-fast` | 11 to 13 s, about 11k to 17k tokens | ask mode: read-only tools in an empty workspace |
| `ollama` | the local model lens queries use | 2.5 s warm, 14 s cold | none |

With nothing chosen and no Claude CLI installed, the summary is off rather than sent to a
provider nobody picked. Claude `haiku` timed out at 30 s in testing and is not a default.

```bash
curl -s -X PUT -H "X-COS-Token: $COS_API_TOKEN" -H 'content-type: application/json' \
  -d '{"chain":"claude:sonnet,codex:gpt-5.6-terra","dailyCap":150}' http://127.0.0.1:3141/api/lens-gist/config
curl -s -X PUT -H "X-COS-Token: $COS_API_TOKEN" -H 'content-type: application/json' \
  -d '{"engine":"codex","model":"gpt-6-sol"}' http://127.0.0.1:3141/api/lens-gist/config
curl -s -H "X-COS-Token: $COS_API_TOKEN" http://127.0.0.1:3141/api/lens-gist/config
```

`GET /api/lens-gist/config` lists every engine, whether it is installed, and the models it
can run here. The saved choice lives in `<data>/lens-gist.json` and survives Update
Server; a file that cannot be read turns the summary off until it is saved again.

**How it stops.** The phone asks once per finished reply it has open (a session that is
still running or waiting on an approval asks for nothing). Answers are cached on disk per
engine and model. A daily cap (`COS_LENS_GIST_DAILY_CAP` or the saved `dailyCap`, default
150) counts answers, and attempts stop at twice that. A reply that failed is refused for 10
minutes, then 6 hours (a spent provider limit does not count against the reply). Three
failures in a row, or one limit answer, pause that engine for 30 minutes, then one trial call
runs. At most 2 calls run at once with 4 waiting. A drain for Update Server stops queued
calls before each engine. Every call writes a `g2-lens-gist` row to the token audit and a line
to `<data>/lens-gist-runs.jsonl` (with `fallbackFrom` when a later engine answered).
`/api/health` shows `lens_gist` (engine, model, calls today, cap, open breakers; no error text
and no chain); `GET /api/lens-gist/config` shows the chain.

## Configuration

Config lives at `~/.cos-glasses/.env` (created on first run). Every key is
optional except an installed CLI. Highlights: `BIND_HOST`, `PORT`,
`COS_API_TOKEN` (auto if unset), `COS_OPENAI_WHISPER_FALLBACK=1` plus
`OPENAI_API_KEY` (explicit cloud transcription/TTS fallback),
`COS_TTS_ENGINE` (`local_first` or `openai_primary`),
`COS_TTS_KOKORO_VOICE` (local voice id),
`COS_TTS_LOCAL_DISABLE=1` (disable the sidecar), and
`COS_TTS_PRONUNCIATIONS_JSON` (optional local/cloud pronunciation overrides),
`COS_EXTRA_TOOLS` (comma-separated `mcp__server__tool` or
`mcp__server__*` selectors shared by full and lightweight Claude paths),
`COS_CLAUDE_MCP_CONFIG` (optional absolute config path when `.mcp.json` is not
in the managed CLI working directory),
`COS_CURSOR_AGENT_BIN` (optional absolute Cursor `agent` binary),
`COS_CURSOR_PERSIST_SESSIONS=0` (disable Cursor session resume),
`COS_CODEX_SANDBOX=workspace-write` (workdir writes + outbound network on GPT),
`COS_OLLAMA_MODEL` (optional pin; must match a name from `ollama list`),
`COS_OLLAMA_HOST` (optional loopback origin, default `http://127.0.0.1:11434`;
non-loopback is refused),
`COS_CODEX_EXTRA_ARGS` (Codex exec operator hatch — not the Ollama picker.
`--oss --local-provider ollama --model qwen2.5-coder` still retargets GPT
Frontier spawn. Put it in `~/.cos-glasses/.env`; a plist-only value is dropped
on Update Server. G2 Codex exec only — Sessions Continue / Fork ignore it.
No inline `#` on the EXTRA_ARGS line.),
`COS_WEATHER_DEFAULT_LAT` / `COS_WEATHER_DEFAULT_LON` /
`COS_WEATHER_DEFAULT_CITY` (optional home fallback when phone GPS is denied),
`COS_SCRIPTS_DIR` (full pipeline), `COS_DURABLE_QUERY_JOBS=0` (optional
machine-wide rollback for build 204+ server-owned query recovery),
`COS_MESSAGES_TRAIL=0` (6.52.0: no Messages trail; every job stream and snapshot is the
6.51.0 one), the 6.78.0 switches (each reads `1`, `true` or `on` as on and `0`, `false` or
`off` as off; anything else is its default): `COS_CRASH_LOOP_PARKING` (default on: boot-resumed
work that crashed the server on 3 boots in a row is parked; see `GET /api/maintenance/status`),
`COS_RESTART_NOTICE` (default on: an Ask a restart cut off says so and names the step it was
cut off during), `COS_QUEUE_RECONCILE` (default on: queued desk turns a crash cut off are
settled on evidence, never sent twice), `COS_PIN_BOOT_REAP` (default on: a thread a crashed
run held frees 31 minutes after the restart, once its child is gone), `COS_QUEUE_RESEND`
(default on: Send again on a refused or expired queued turn), `COS_MESSAGES_STEER` (default
off: steer a running Claude Ask from the glasses), `COS_SESSION_STEER` (default off: steer a
busy Claude desk session through its peer inbox when a client asks), `COS_STEER_MIDTURN` (default
on: a message parked at a busy Claude desk session lands inside the running turn at its next tool
step, through the same peer inbox; `0` makes it wait for the turn to end) and `COS_QUERY_JOB_DELTA_JOURNAL` (default
off until the release after 6.78.0: the compact Ask journal writer),
`COS_PERMISSION_BROKER` (6.52.0: `0` answers every permission request with
the Mac's own dialog, `questions` holds questions but not tool approvals; unset holds
both), `COS_PERMISSION_BROKER_DESK_IDLE_S` (default 90, never below 30),
`COS_PERMISSION_BROKER_TIMEOUT_S` (default 110, clamped to 5 through 120),
`COS_PERMISSION_BROKER_AWAY_HOLD_S` (6.60.0: default 600, clamped to 30 through 600, never
past the installed hook's wait; `0` turns the away hold off),
`COS_PERMISSION_BROKER_AWAY_RECENT_CLIENT_S` (6.60.0: default 1800; the away hold applies
for unstamped questions/approvals only when a `hold=1` client reported its wearer present within it; under 30 means the 30 s
live window),
`COS_DIARIZER` (6.61.0: default `nemotron`; `embedding` keeps the voiceprint only),
`COS_NEMOTRON_CLI` and `COS_NEMOTRON_MODELS` (6.61.0: the FluidAudio CLI and its
local model directory; see Speaker diarization),
`COS_MEDIA_ROOT` (optional image/video store location; default
`~/.cos-glasses/data/media`), and `COS_VIDEO_UPLOAD_V2=1` (private 6.27.3+
resumable-video canary, managed by COS Control 0.5.20). The V2 canary retains
accepted original chunks (1 MiB on new sessions; leftover 256 KiB drafts keep
that size) and finalize receipts across restarts; keep it off when
using an older companion. Your name + transcription vocabulary live in
`~/.cos-glasses/.cos-profile.json` (see `.cos-profile.example.json`).
Factory example values are ignored; add the real names, companies, acronyms,
and specialist terms you say often. Guided Setup writes a safe empty profile
instead of biasing Whisper toward placeholder text.
Telegram activity export is disabled by default even when a private COS
pipeline contains `.telegram_config.json`; enable it only with the explicit
`COS_TELEGRAM_NOTIFICATIONS=1` opt-in.
Put rollback switches such as `COS_MESSAGES_TRAIL=0` and `COS_PERMISSION_BROKER=0` in
`~/.cos-glasses/.env`: that file survives Update Server. COS Control 0.5.239 also keeps
them in the LaunchAgent environment; 0.5.238 drops a value set only in the plist.

## Morning brief (6.43.0)

A start-of-day brief runs on a schedule inside the server and waits in the
inbox as a numbered reply. Default: weekdays at 07:00 in the Mac's timezone,
with Calendar, recent-meeting decisions, tasks due this week, and what is
waiting on you. Turn on more sources (knowledge graph, reflection, health, an
opening reading, a metrics pulse, one of your own skills such as
`/good-morning`, a custom section), reorder them, and set their windows from
COS Control or the companion, or directly:

```bash
curl -H "X-COS-Token: $COS_TOKEN" http://127.0.0.1:3141/api/morning-brief
curl -H "X-COS-Token: $COS_TOKEN" -X PUT -H 'Content-Type: application/json' \
  -d '{"time":"06:30","sources":[{"id":"skill","enabled":true,"options":{"name":"/good-morning"}}]}' \
  http://127.0.0.1:3141/api/morning-brief
curl -H "X-COS-Token: $COS_TOKEN" -X POST http://127.0.0.1:3141/api/morning-brief/run
```

One provider run per local day, remembered in a ledger so a restart never
doubles it; a Mac asleep at the slot still fires inside a three-hour catch-up
window; "Run now" is capped at five a day. Off entirely when Background jobs
are off. The brief is read-only by contract.

Since 6.43.1 the same `GET /api/morning-brief` response carries `coverage`,
one row per source saying what the server can see behind it (meetings stored,
memories and threads, whether the named skill exists) and every run reports
which sections the answer actually opened. Numbers reserved by a running
brief count toward `/api/message-counter`, so the phone never mints the same
`#NNN` twice.

## Speaker diarization (opt-in)

Without a voiceprint model this server does not classify speakers at all — it
passes through whatever label the client sends (`Unknown` when the client sends
nothing; the COS companion sends its own wearer/`Ext` labels). Named
per-speaker diarization needs a ~26 MB voiceprint model that is deliberately
**not** shipped in the npm package, so it is a bolt-on:

```bash
npx --yes @gotcos/glasses-server@latest --setup-speaker-model
```

That downloads the model to `~/.cos-glasses/models/`, verifies it against a
pinned SHA-256, and refuses to install anything that does not match. Restart the
server afterwards and check `/api/health` — `speaker_id` should read `active`.

To place it by hand instead:

```bash
mkdir -p ~/.cos-glasses/models
# put 3dspeaker_speech_eres2net_sv_en_voxceleb_16k.onnx there, then restart
```

The server searches, in order: `COS_SPEAKER_MODEL_PATH` (explicit full path to
the `.onnx`), `~/.cos-glasses/models/`, then a bundled `server/models/` copy
(source checkouts only). **Use the data home, not the installed package** —
anything inside the package is destroyed by the next update, while
`~/.cos-glasses/` survives.

Use an **absolute** path if you set `COS_SPEAKER_MODEL_PATH` — a relative one
resolves against the working directory, which under the managed LaunchAgent is
the installed package.

Verify with `/api/health` → `speaker_id`:

| Value | Meaning |
|---|---|
| `active` | model loaded, diarization running |
| `unavailable` | no model found — labels come from the client |
| `error` | a model is present but the runtime rejected it (see the startup log) |

The model is read once at startup, so restart after adding it. A corrupt or
mismatched `.onnx` is screened and probed in a child process first, so a bad
download disables diarization instead of taking the server down — but it does
mean a wrong file fails silently apart from that log line.

The wearer's label comes from `owner_speaker_label` in
`~/.cos-glasses/.cos-profile.json` (default `Me`); set it to match the profile
name you enrol under. Train voices via `/api/voice/enroll?name=…` (the default
name is `owner_speaker_label`); profiles persist in
`~/.cos-glasses/data/voice-profiles.json`.

**Upgrading from an older server:** before this release the enrollment default
was hardcoded to `MU`, so an existing install may hold a profile under that name
while `owner_speaker_label` resolves to `Me`. `/api/voice/status` will then
report `enrolled: false`. Set `owner_speaker_label` to `MU` to keep the existing
voiceprints rather than re-enrolling, which would split the same voice across two
profiles.

### Who spoke when: Nemotron (6.61.0, the default)

The voiceprint names a person but gives a chunk one label, and about 45% of
meeting chunks hold two voices. Since 6.61.0 the server separates the voices
with [Nemotron 3 Diarization](https://huggingface.co/FluidInference/nemotron-3-diarization-coreml)
(FluidAudio's `fluidaudiocli`, preset `fast32`, Neural Engine) and lets the
voiceprint name each one. Nemotron never names anyone itself, and the
voiceprint's thresholds are unchanged: what changes is that a two-voice chunk
is split into turns instead of carrying one label.

- **Live, on the HUD.** Each chunk runs Nemotron in parallel with Whisper, inside
  a 1.5 s budget, at most two at once. The chunk response keeps `speaker` (now
  the dominant voice's name) and `text`, and adds
  `segments: [{ speaker, text, startSec, endSec, similarity }]` in time order;
  their texts joined with one space equal `text`. A track with at least 2 s of
  its own audio is named by the voiceprint on that audio; a shorter one takes the
  chunk's voiceprint when it is the dominant voice, otherwise it is `Ext`. The
  glasses' default wearer label never names a track, and in a split chunk the
  wearer is named only at owner-verify confidence (0.65; since 6.61.1). The
  segments are stored on the chunk, so the saved meeting keeps them.
- **The final transcript.** When a meeting is saved, one Nemotron pass over the
  whole meeting maps each channel to a name from the chunks the voiceprint was
  sure of (similarity 0.65 or more, one-sided), and relabels the transcript word
  by word before the meeting reaches COS sync. A channel two people share stays
  unmapped and keeps the per-chunk names. Only labels change: lines split where
  the speaker changes and are never merged, nothing is written unless every
  word survives in order, changed words keep `originalSpeaker`, and the sidecar
  keeps the pre-relabel transcript under `diarization.originalTranscript`. A
  meeting with a human speaker correction is never relabelled; an edit made
  while the pass runs makes it stand down, and relabel or deattribute answer
  409 `meeting_finalizing` until the meeting has finished finalizing.
- **Never in the way.** Until the model is warm (the first Neural Engine compile
  takes 15 to 35 s, started in the background at server start), and on any
  timeout, crash, busy lane, missing CLI or missing model, a chunk keeps the
  voiceprint label exactly as before, and the server logs the reason. Three
  failed runs in a row open a breaker: no CLI is spawned and every chunk takes
  the voiceprint at once, for 2 minutes, doubling per trip up to an hour, then
  one fresh warm-up decides. A failed final pass leaves the meeting exactly as
  saved. The CLI runs with a minimal environment (no tokens or keys), and no run
  or temp file outlives the server. No model call is ever made.

**Offline.** The server always passes `--models <dir>` to the CLI, a directory
holding `Nemotron3Diarizer_fast32.mlmodelc` and `learnable_sil_emb.bin`, and that
path in FluidAudio never downloads. Without `--models` the CLI fetches from
Hugging Face, so the server never runs it that way. The directory is
`COS_NEMOTRON_MODELS`, else `~/.cos-glasses/models/nemotron-3-diarization`, which
the server links to FluidAudio's own cache
(`~/Library/Application Support/FluidAudio/Models/nemotron-3-diarization`, left
there by running the CLI once by hand). The CLI is `COS_NEMOTRON_CLI`, else
`~/.cos-glasses/bin/fluidaudiocli`. Missing either, the server stays on the
voiceprint and says so.

`COS_DIARIZER=embedding` (or `voiceprint`, `eres2net`) turns Nemotron off: no
warm-up, no run, the 6.60 labels. `/api/health` `readiness.diarizer` reports
`active` (`nemotron` only while warm, the breaker is closed and most recent
chunks really were labelled by Nemotron; otherwise `warming` or `embedding`),
the `fallback` reason, the recent outcomes, the breaker, the per-chunk counts,
the warm-up and the final passes. `/api/health` is public, so this carries codes
and counts only, never a speaker name, path or error text; those stay in
`server.log`. A Nemotron fallback never degrades `readiness.status`.

### Live Mac voices (6.92.1, 6.93.0)

Live `Voice N` is **on by default** (6.93.0) and has one switch,
`COS_MAC_LIVE_VOICES`: unset or `window` is the default, `anchors` is the older path and
`off` (also `0`, `false`, `no`) gives every live chunk as one `Ext` speaker until it is
saved, as in 6.92.0. A `Voice N` is anonymous: never a name, never enrolled and never
trained on its own. Renaming one is text only unless you assign it to an existing voice
profile (see below).

- **`COS_MAC_LIVE_VOICES=anchors`** (6.92.1 path, opt-in): a chunk reads `Voice N` after two
  independent clean observations agree. On natural audio this rarely fires.
- **`COS_MAC_LIVE_VOICES=window`** or unset (6.93.0 path, the default, replaces the anchors): each chunk is
  diarized inside the last five durable chunks (30 s) with the same pinned CLI, with a
  timeout sized from the window. A carried voice is used only when the chunk diarized
  alone agrees, which catches a merge of two voices speaking in the same chunk but not
  yet a clean hand-over to a new voice at a chunk boundary. A timeout or refused window
  falls back to the plain per-chunk run, and two of the last three window timeouts stop the window for
  that capture. A voice silent for longer than the window comes back unidentified.
- **`COS_MAC_VOICE_LABELS`** (on by default) governs the after-save pass; `0` also
  turns both live modes off. Setting it to `1` is the default, not an opt-in.

Known limit: a clean hand-over between two people exactly at a chunk boundary can give
the new speaker the previous number. Set `COS_MAC_LIVE_VOICES=off` in
`~/.cos-glasses/.env` and restart when nothing is recording to turn it off.

**Assigning a Mac voice to a voice profile (6.93.0).** `POST /api/meeting/:sessionId/relabel`
with `assignVoiceProfile: true` adds a Mac recording `Voice N`'s audio to an already
enrolled person (never the wearer's own profile: `409 owner_profile`). A Mac recording banks
no embeddings, so the server extracts them from the retained chunk audio (7 days), keeps only
that voice, and applies the same coherence and diversity gates as a glasses rename. A dry run
(`dryRun: true`) reports the person, the most samples it would add, how many units were
embedded and thrown out as a different voice, and the similarity to the stored profile, and
writes nothing. A confirm is refused with `409` when the voice sounds unlike the stored
profile (`below_floor`, under 0.55), the label holds more than one voice (`mixed_voice`) or
there is too little audio (`too_little_audio`), unless the request carries `force: true`; a
confirm that would add nothing is refused whole (`422 nothing_to_enrol`). Samples are tagged
`mac-assign:<sessionId>`: assisted, capped at 10 per profile, never evicting any other kind of
sample, retracted by "Not in this meeting". It is refused (`409 capture_active`) while any
meeting is being recorded, and it yields to the event loop while it reads audio. Without the
flag a Mac rename is text only. `GET /api/health` reports `capabilities.macLiveVoices.mode`
(`off`, `anchors` or `window`) and, for `window`, counts only.

The saved meeting is relabeled by the whole-meeting pass. Live numbers are kept;
voices the live path did not prove are numbered above them at save.

### Session find by meaning (6.94.3)

`POST /api/agent-sessions/find` backs ⌘K in COS Control 0.5.363. It is off until the person says yes for one provider in Control. See `docs/decision-providers.md` for what leaves the Mac, the caps and `COS_SESSION_FIND=0`.

### Saved Mac profile reconciliation (6.94.2)

After transcription and diarization, eligible Mac recordings receive a bounded
local voice-profile pass. It checks up to twelve 28–30 second windows across the
call against the existing profile cohort. Two independent windows must agree;
each needs profile similarity of at least .88, a .05 margin over alternatives,
and coherent full/half-window voice evidence. Only the supported audio spans
receive a name. Other occurrences of the same live Voice number remain unchanged.

This pass does not train profiles, infer identities from attendees, or change the
transcript words and timestamps. Existing human corrections are protected. A
durable journal preserves recovery across interrupted writes; retained audio is
not released over an unfinished repair. Unsupported or ambiguous evidence leaves
the existing labels in place. The pass uses one bounded CPU worker and can skip
when its budget or prerequisites are unavailable.

The speaker review distinguishes qualified machine matches from human
confirmations. A pre-existing named span no longer prevents anonymous refinement
of the rest of a strict Mac recording. Live voice numbering still has the window
limits above: this release does not promise meeting-wide speaker deduplication
or an attendee count. Older recordings require an explicit, validated repair;
they are not silently rewritten on upgrade.

### Speaker merge shadow mode (6.95.0, off by default, log only)

Mac recordings can split one person across many `Voice N` labels. Shadow mode asks
FluidAudio's offline Community-1 diarizer which of those labels belong together and
**logs** the answer for every finished Mac recording, with a readable report per meeting,
so the proposals can be checked by ear and against later human corrections. It changes
nothing: no meeting file, label, name, voice profile, embedding cache or correction ledger
is written.

- **On, for this Mac only** (no restart; the token is `COS_API_TOKEN` in `~/.cos-glasses/.env`):

  ```sh
  curl -s -X POST http://127.0.0.1:3141/api/speaker-shadow/settings \
    -H "X-Cos-Token: $(sed -n 's/^COS_API_TOKEN=//p' ~/.cos-glasses/.env)" \
    -H 'Content-Type: application/json' -d '{"enabled":true}'
  ```

  **Off:** the same with `{"enabled":false}`. The setting lives in
  `~/.cos-glasses/data/speaker-shadow/settings.json`. `COS_SPEAKER_SHADOW=1` or `=0` in the
  environment pins it instead (the POST then answers `409 env_forced`). With neither, it is
  off, and off does nothing at all: no queue, no process, no file. Meetings already finished
  when it is turned on are not queued; turning it off mid-run stops the run.
- **Needs:** the Parakeet install's verified `fluidaudiocli` 0.17.4, `sandbox-exec`, and the
  pinned models from `FluidInference/speaker-diarization-coreml` at revision `df2625ac` in
  `~/.cos-glasses/data/speaker-shadow/models/speaker-diarization/` (or
  `COS_SPEAKER_SHADOW_MODELS`). The server never downloads them: missing or mismatched
  models are logged as `models_missing` or `models_mismatch`. `GET /api/speaker-shadow/status`
  shows `readiness` (models present, CLI installed and how it is trusted, sandbox). The models
  are CC-BY-4.0 (scoped); see the repo's NOTICE.md.
- **When:** after a Mac recording's finalization is complete. A live recording, save,
  batch finalization, one-shot transcription or dictation defers it, and one that starts
  mid-run stops the run and puts the meeting back in the queue.
- **How it stops:** the switch, a daily cap (`COS_SPEAKER_SHADOW_DAILY_RUNS`, default 12), a
  breaker (3 failures in a row pause it for 1 hour), a 180 s hard wall clock
  (`COS_SPEAKER_SHADOW_TIMEOUT_MS` may only lower it) and an RSS cap on the whole run
  (`COS_SPEAKER_SHADOW_RSS_MB`, default 3072). It runs in a niced child process, never on the
  server's event loop. No LLM, and the CLI runs under `sandbox-exec` with network denied.
- **Gates** (the research tool's, unchanged): at least 0.8 of a voice's covered speech on one
  cluster with at least half of it covered, at least 15 s of speech, and the voice's
  embedding centroid inside the cluster's 95th-percentile spread (leave-fragment-out). Named
  labels and `Ext` are never merged into or out of. The anchor ratio is reported for
  scoring and decides nothing.
- **Read:** one report per finished Mac meeting in
  `~/.cos-glasses/data/speaker-shadow/reports/<YYYY-MM-DD>/<title>__<session>.md`: "N voices
  would become M", each accepted merge with its seconds, gate values and listen pointers
  (chunk file, time, the chunk's words), rejections with reasons, and named labels sharing a
  group as a hint only ("this group also holds 65 s labelled ..."). A meeting with no
  proposals gets a one-line page saying why. The records are in `proposals.jsonl` beside it
  (rotated past 8 MB) and `GET /api/speaker-shadow/proposals?limit=10&sessionId=mac_<uuid>`
  (token required). While it is on, `/api/health` carries `speaker_shadow` (codes and counts
  only); when off the key is absent.

### iPhone microphone meetings (6.93.0, off by default)

With `COS_IPHONE_MICROPHONE_MEETINGS=1`, HQ set to Parakeet Ultra and Parakeet
installed, `GET /api/health` reports `capabilities.phoneMicrophoneMeetings.enabled`,
and COS Glasses 6.10.655 can record a meeting from the iPhone microphone without
the glasses connected. Chunks upload through `POST /api/transcribe-stream` with
`sourceType=iphone_microphone&speakerPolicy=anonymous`, transcribe with Parakeet
Ultra and the profile dictionary (no Whisper or cloud fallback), and save like any
meeting. Every line is `Ext`: no wearer label, no voice matching, no training.
This is the microphone only, not iOS system audio, so it cannot record Zoom,
YouTube or call audio playing on the phone. COS Control must be 0.5.351 or newer
before this is switched on. Protocol: `docs/iphone-microphone-protocol.md`.

### Mac recordings in the COS meeting library (6.94.0)

With COS operations configured (`COS_SCRIPTS_DIR`), a saved Mac recording is filed
into `operations/{domain}/meetings/YYYY-MM/` after its standalone summary, through
`sync_meetings.py --mac-import-file`: the same summary, title and domain step as a
glasses meeting, titled `... (Mac)`, never matched or blended into a Fireflies or
Granola meeting. The server checks `sync_meetings.py --capabilities` first (it needs
`mac_import`, `mac_twins` 2 and, from 6.94.1, `mac_title` 1); an older script leaves Mac recordings standalone. A Mac
recording of a meeting the glasses or Fireflies also recorded is filed as a twin:
searchable, but kept out of LightRAG, task scans and Work (`operations/scripts/mac_twins.py`). Recordings saved before 6.94.0 are filed with
`operations/scripts/mac_library_backfill.py` (dry run by default, `--apply` to file).

## Speech-to-text settings (6.72.0)

One settings object chooses which engine previews live meeting speech, which
engine writes the saved meeting (HQ), whether a second engine gives HQ a second
opinion, whether the resolver may use it, the ASR front end and the quiet gate.
Paired clients: COS Control 0.5.289 (Settings, Transcription) and COS Glasses
6.10.639 (Settings, Voice). Both hide the card when `GET /api/stt-settings`
answers 404 (an older server). Older clients show no switcher at all, but the
server's defaults below still apply to their meetings; change them with the
routes, or by editing `<data>/stt-settings.json`. The routes are token-protected
like every `/api` route.

```
GET    /api/stt-settings
PUT    /api/stt-settings                   partial body, e.g. {"hq":"parakeet-ultra"} or {"frontEnd":"full"}
POST   /api/stt-settings/parakeet/install  202 {started:true, ...GET}; poll GET for progress
                                           body {} | {"localSource":"/abs/path"} | {"localSource":"/abs/path","allowDownload":true}
DELETE /api/stt-settings/parakeet/install  cancel a running install; nothing partial is kept
```

GET returns (abridged):

```json
{
  "preview": {"selected": "turbo", "effective": "turbo", "reason": null, "reasonCode": null,
              "models": ["large-v3-turbo", "parakeet-ultra"], "clientParam": "previewModels", "requiresApp": "6.10.639",
              "note": "...", "options": [{"id": "turbo", "label": "Whisper Turbo", "available": true, "experimental": false, "note": "..."}]},
  "hq": {"selected": "large-v3", "effective": "large-v3", "reason": null, "reasonCode": null, "options": ["..."]},
  "secondOpinion": {"selected": "off", "effective": "off", "reason": null, "reasonCode": null, "options": ["..."]},
  "resolver": {"enabled": false, "effective": false, "reason": null, "reasonCode": null},
  "frontEnd": {"selected": "highpass", "options": ["..."]},
  "quietGate": {"selected": "silero", "options": ["..."]},
  "parakeet": {"installed": false, "installable": true, "version": "Parakeet Ultra 95eaa59a, CLI 0.17.4", "bytes": 0,
               "progress": {"state": "idle", "bytesDone": 0, "bytesTotal": 654356591, "error": null},
               "warm": {"preview": "cold"}, "preview": {"breaker": {"open": false, "retryAt": null, "misses": 0}, "counters": {}}, "note": "..."},
  "lastJob": {"at": "...", "meeting": "...", "outcome": "batch", "summary": {"windows": 12, "primaryFallbacks": 0, "timestampFallbacks": 0, "secondOpinionFailures": 0, "windowsLost": 0}},
  "dictation": {"preview": {"engine": "whisper", "follows": "preview", "reason": null, "reasonCode": null},
                "fast": {"engine": "whisper", "follows": "preview", "reason": null, "reasonCode": null},
                "final": {"engine": "whisper", "follows": "hq", "reason": null, "reasonCode": null},
                "frontEnd": "raw", "quietGate": "none", "secondOpinion": "off", "note": "..."},
  "appliesTo": {"preview": "next live chunk", "hq": "next saved meeting", "dictation": "next dictation chunk"}
}
```

| Setting | Ids (default first) | Applies from |
| --- | --- | --- |
| `preview` | `turbo`; `parakeet` (Parakeet Ultra, experimental, once installed); `large-v3` and `nemotron-560` are listed with `available: false` (a Large-v3 preview would share the live worker that writes the saved text; FluidAudio 0.17.4 runs Nemotron only as a whole-file batch) | next live chunk |
| `hq` | `large-v3` (timestamps on, mapped through Whisper's own VAD segments), `large-v3-legacy` (the pre-6.72 decoder), `parakeet-ultra` (experimental) | next saved meeting |
| `secondOpinion` | `off`, `parakeet-ultra`, `large-v3` (for a Parakeet HQ) | next saved meeting |
| `resolver` | `false`, `true` | next saved meeting |
| `frontEnd` | `highpass` (80 Hz highpass only), `full` (highpass, afftdn, loudnorm) | next live chunk and next saved meeting |
| `quietGate` | `silero` (under 0.5 s of detected speech), `rms` (RMS below 150) | next live chunk |

- Stored atomically in `<data>/stt-settings.json` and read on every use, so
  nothing needs a restart. An HQ job takes its plan when the meeting is saved
  (or when an orphan recovery is accepted) and never switches engines mid-job.
  An unreadable file runs the defaults and is logged once.
- An unknown key or id, a wrong type, an unavailable choice, or a second opinion
  on the same engine as HQ answers `400 {"error": "..."}` in plain words.
  Setting HQ onto the second opinion's engine moves the second opinion to the
  other engine (or off) instead of failing.
- `effective` is what will actually run. A stored choice that is no longer
  possible falls back: the preview to Turbo, HQ to Large-v3, the second opinion
  to off. `reason` (a plain sentence) and `reasonCode` say why.
- `lastJob` is the last HQ job's outcome: windows decoded and lost, primary and
  timestamp fallbacks, second-opinion failures, checkpoints reused.
- To run Parakeet as the HQ engine, send `PUT {"hq":"parakeet-ultra"}`; with
  `{"secondOpinion":"large-v3","resolver":true}` Large-v3 also hears every window
  and the resolver may take profile vocabulary terms from it (a Parakeet primary
  never gets gap fill). See the evaluation for what each measured.
- `COS_BATCH_HQ_TIMESTAMPS` still overrides HQ timestamps: `1` forces them on,
  `0` off. `COS_WHISPER_MEETING_PREVIEW=0` still turns the meeting preview off.
- On the meeting preview lane (`POST /api/transcribe-stream/preview`) a client
  gets a non-Turbo preview only if it lists that model in the `previewModels`
  query parameter (comma-separated; COS Glasses 6.10.639 sends it); every other
  client gets Whisper Turbo, so a phone that only accepts Turbo never sees
  another model. Playback audio filters are unchanged. The Whisper previews keep
  raw audio; the Parakeet preview hears the selected front end.
- Since 6.73.0 the settings drive dictation too; see "Dictation" below.
- The quiet gate decides the prompt and the front end of a live chunk. The
  silence-hallucination text drops (URL-only, repeated thank-you, a quiet
  vocabulary echo) stay on the pre-6.72 RMS test, because a chunk holding one
  short real name can be Silero-quiet.

### Dictation (6.73.0)

Prompts and dictation (Record Message, hold-to-talk, edit instructions, Quick
VOICE) follow the same settings. Contract and measurements:
`docs/dictation-stt-contract.md`.

| Dictation decode | Follows | Whisper choice (default) | `parakeet` / `parakeet-ultra` |
| --- | --- | --- | --- |
| Live provisional words (`/api/prompt-drafts/:id/peek`) | Preview model | the 6.72.0 preview sidecar | Parakeet Ultra |
| Closed-chunk HUD text and the Fast mode final | Preview model | the live worker (Turbo, or Large-v3 on a Max-tier Mac) | Parakeet Ultra |
| Final text with Fast mode off, and the HQ warm | HQ model | whisper-cli Large-v3 | Parakeet Ultra |

- Fast mode means "the fast engine you picked": the Preview model. With Fast
  mode off the final text comes from the HQ model.
- Parakeet runs for a prompt only when installed, warm, and with the breaker
  closed. Otherwise, and when a Parakeet decode fails, is busy, or the audio is
  not 16 kHz WAV (the browser recorder posts WebM), the 6.72.0 Whisper engine
  decodes that audio and the response says why (`engineReason`). Selecting a
  Parakeet HQ model also warms Parakeet. Dictation Parakeet failures count on
  the same breaker as the meeting preview.
- The engine is chosen when each decode starts. A finalize takes one snapshot
  for all its chunks, and a chunk decoded under another selection is decoded
  again rather than reused.
- Second opinion and resolver never run on dictation. The quiet gate never
  drops dictation audio. The front end applies to Parakeet dictation decodes;
  Whisper dictation decodes keep raw audio, as before.
- Responses gain `engine` (`whisper`, `parakeet-ultra`, or `mixed` on a
  finalize) and `engineReason`; `prompt_transcript` events gain `engine`.
  `actualQuality` keeps its values, so a Parakeet HQ prompt is not "degraded".
  No phone needs a new request field: the phone never checks a model on
  dictation text.
- `COS_DICTATION_FOLLOWS_STT=0` holds every dictation decode on its 6.72.0
  Whisper engine.

### Dictation polish budgets and filler pass (6.79.1)

- Each caller has its own daily polish budget, counted per local calendar day
  in `<data>/.dictation_autoclean_count.json`:
  `COS_DICTATION_AUTOCLEAN_MAX_PER_DAY_MESSAGE` (Mac dictation and G2
  messages, default 300; falls back to the older
  `COS_DICTATION_AUTOCLEAN_MAX_PER_DAY`), `..._MEETING` (G2 live meeting
  lines, default 200) and `..._PROMPT_DRAFT` (prompt-draft finalize and retry,
  default 200). One caller running out never stops another.
- When the model does not polish, the finalize answer says why:
  `polishSkipped` is `daily_cap`, `breaker_open`, `too_long`, `disabled` or
  `failed`. A polished answer has no `polishSkipped`.
- Messages and prompt drafts drop standalone um, uh, er, ah, hmm, mm and mhm
  before the model and when it is skipped. Meeting lines are left as heard.
  It keeps ALL-CAPS tokens, a Titlecase token mid-sentence (a name) unless a
  comma follows it, a Titlecase token after a title or abbreviation (Mr. Ah,
  Dr. Er) and quoted mentions.
  `COS_DICTATION_FILLER_PASS=0` turns the pass off.
- `COS_DICTATION_POLISH_PROMPT=v1` restores the 6.79.0 polish prompt. It takes
  `v1` to `v4`; unset, the prompt is v4 on Sonnet and v3 on every other model
  (6.91.0, below).
- 6.79.2: `POST /api/dictation/polish/prewarm` `{model}` starts the polish
  process at key press and answers `{token, expiresMs}`. Pass the token as
  `prewarmToken` to `/api/dictation/finalize` and the polish skips the CLI's
  start-up (about 0.9 s on a Mac). At most 2 warm processes, 150 s each, one
  message each. `COS_DICTATION_PREWARM=0` turns it off.
- 6.79.2: `COS_DICTATION_POLISH_SKIP_CLEAN=1` returns finished, clean text
  without the model (`polishSkipped: "clean"`). Off by default: it cannot see
  a mis-heard name.

### Your polish instructions (6.85.0)

Extra direction for AI polish, written by the person, layered after the
built-in polish rules, which keep precedence.

- `GET /api/dictation/polish/instructions` answers `{customInstructions,
  enabled, updatedAt, instructionsHash, maxChars: 1000, appliesTo}`.
  `PUT` with `{"customInstructions": "..."}` saves (control and invisible
  characters and the prompt's own tags are removed, then trimmed; over 1,000
  characters is 413 `instructions_too_long`); `""` or `DELETE` turns it off.
  Stored in `<data>/dictation-polish-instructions.json` (0600).
- `GET /api/dictation/polish/rules` shows the built-in rules in use
  (`version` v4 since 6.91.0, or an older one when rolled back, `rolledBack`),
  the block the instructions go into and (6.91.0) the learned-style, literal
  and closing blocks exactly as the model sees them.
- They apply to Mac dictation and G2 messages (`/api/dictation/finalize`
  surface `message`) and prompt drafts, never to meeting lines. When the model
  was given them, the finalize and prompt-draft answers add
  `customInstructions: true` and `instructionsHash` (8 hex characters, never
  the text); the token audit row adds `custom_instructions` and
  `instructions_hash`.
- Clients detect it with `capabilities.dictationCleanup.customInstructions`
  (`{protocol: 1, maxChars: 1000}`) on `/api/health` and `/api/models`.

### Prompt v4, the literal register, Your style and the meaning guard (6.91.0)

- **Prompt v4** is the default on **Sonnet** for Mac dictation, G2 messages
  and prompt drafts: v3 plus self-corrections first ("ship it on the third,
  actually the fourth" keeps the fourth; "or rather", "never mind"), restarts
  and repetition, grammar fixed in the speaker's own words (no synonyms, no
  added formality), and no em dash or arrow the speaker did not say. Haiku,
  Luna and any other model keep v3 (the 6.90.0 prompt byte for byte), because
  v4 failed its canary on Haiku (CHANGELOG 6.91.0). Meeting lines stay on v3.
  `COS_DICTATION_POLISH_PROMPT` (v1 to v4, or `COS_DICTATION_PROMPT_VERSION=3`)
  sets every model; `PUT /api/dictation/polish/options {"promptVersion": "v3"}`
  ("Previous polish" in COS Control) puts every model on v3, unless the
  environment names a version; it is stored in
  `<data>/dictation-polish-options.json` (0600), and `"default"` deletes the
  file. Answers say `polishPrompt: "v3" | "v4"`.
- **Registers (literal is opt-in).** By default every app, terminals
  included, gets the `default` register, because terminal targets are mostly AI
  prompts in prose. With `COS_DICTATION_REGISTERS=1`, the target app Control
  sends as `context.app` picks `literal` for terminals (iTerm2, Terminal,
  Ghostty, Warp, WezTerm, Alacritty, kitty): a literal polish keeps every word
  (fillers and stutters aside), adds no capital, no closing period and no
  learned style, and if the model changed a word anyway the input goes out
  (`guard: "literal"`). The map is published either way, with
  `registersEnabled`. The app name is never logged. Registers, the learned
  style and the meaning guard apply only to Sonnet with v4, the pair their
  canaries ran on.
- **Your style** (`GET/PUT/DELETE /api/dictation/learned-style`): rules COS
  Control learns from your edits, sent as codes (`drop_phrase` with a phrase
  from a closed allowlist, or `contractions` use/avoid), rendered by the server
  from its own templates, at most 20 rules and 1,500 characters (413 above),
  and `enabled: false` to stop them applying while keeping them. Answers carry
  `hash` (8 hex of the rendered text) and `revision` (8 hex of the text and
  the switch); a PUT with `baseRevision` is conditional (409
  `base_revision_mismatch` when stale, so a stale save undoes neither newer
  rules nor a newer Off). `DELETE` clears the rules and keeps the switch as it
  was. Stored in `<data>/dictation-learned-style.json` (0600). Never for
  meeting lines, and never for a terminal when `COS_DICTATION_REGISTERS=1`
  makes it literal (by default a terminal gets it like any app).
  `COS_DICTATION_LEARNED_STYLE=0` stops it applying everywhere. The finalize
  answer says `learnedStyle: true` and `learnedStyleHash` (8 hex), never the
  rules.
- **Meaning guard.** After the model, for messages and prompt drafts, and only
  on Sonnet with v4 (Haiku, Luna, any other model and prompt v3 get no
  guard, so their answers are 6.90.0's): if a negation, number, weekday or
  month, or name the speaker kept is missing from the answer (or a negation or
  number appears that was never said), the pre-polish text goes out with
  `polishOutcome: "guarded"`, `guard: "<kind>"` and `polishSkipped: "failed"`.
  A self-correction may drop what it replaced. "2 million", "25th",
  "dont", "half past ten" and a numbered list you asked for read as what you
  said. 6.91.1: clock times compare as minutes since midnight, so "at ten"
  written "10:00 am" and "ten thirty pm" written "22:30" are kept (am, pm and
  ":00" are format only), while "ten thirty" written "11:30" trips. The log
  line carries counts only. `COS_DICTATION_MEANING_GUARD=0` turns
  it off.
- **Finalize answers** add, all optional: `polishOutcome` (`polished`,
  `unchanged` or `guarded`, about the model step; an empty model answer is a
  failed polish, never `unchanged`), `guard`, `polishPrompt` (`v3` or `v4`,
  whenever the model ran), `polishRegister`, `learnedStyle` and
  `learnedStyleHash`. Skip paths send no `polishOutcome`.
- Clients detect it with `capabilities.dictationCleanup.learnedStyle`
  (`{protocol: 1, maxChars: 1500, maxRules: 20, enabled}`) and
  `capabilities.dictationCleanup.polishOptions` (`{protocol: 1}`).

### Dictation reliability and prompt edit bounds (6.92.0)

- **Breakers keyed by model and caller group.** Mac dictation, G2 messages and
  prompt drafts share one group; G2 meeting lines have their own, so a failing
  meeting can no longer turn off message polish. 2 CLI failures in a row open
  a model's breaker for 30 minutes, as before. A client that stops waiting (the
  request closes) is not a failure. `COS_DICTATION_SLOW_BREAKER_ABORTS` (4)
  such aborts in a row, each after 4 s or more of model time, pause that model
  for `COS_DICTATION_SLOW_BREAKER_MS` (300000). Either one open answers
  `polishSkipped: "breaker_open"`, and the prewarm route asks the same keyed
  breaker as its surface. An abort writes an audit row with `polish_outcome`
  `aborted` (codes only); the finalize answer never says `aborted`.
- **The filler pass** keeps a filler that is part of a path, handle or code
  token (`src/um.txt`, `~/uh`, `@uh`, `um.py`, `um:8080`), and runs only when
  the text is mostly English (`fillerTextLooksEnglish`; short replies such as
  "um yes" count as English), so "um 5 Uhr", "um carro" and "Er kommt" go out
  as said. The meaning guard keeps its 6.91.1 language check. The rules are pinned by `server/lib/__fixtures__/dictation-fillers.json`,
  generated by the server's own functions; COS Control carries a byte-identical
  copy and pins the same sha256.
- **`GET /api/dictation/polish/options`** adds `meaningGuard` (the
  `COS_DICTATION_MEANING_GUARD` switch) and `stylePairs` (the pairs the guard,
  Your style and the register run on).
- **G2 prompt edit** (`POST /api/prompt-edit`) runs through an isolated text
  runner (no tools, MCP, hooks or session, a scratch directory) and now stops:
  `COS_PROMPT_EDIT=0` answers `503 Edit is off`; `COS_PROMPT_EDIT_DAILY_CAP`
  (default 200 a local day, its own counter) then `429 Edit limit reached`; 3
  CLI failures in a row pause it 10 minutes (`503 Edit paused`). A failure is
  `500 Edit failed`, never the CLI's output. Every refusal is `text/plain`.
  `COS_PROMPT_EDIT_MODEL`, `_EFFORT` and `_TIMEOUT_MS` are unchanged
  (sonnet, low, 45000).

### Parakeet (FluidAudio CoreML, offline)

`POST /api/stt-settings/parakeet/install` installs FluidAudio's `fluidaudiocli`
0.17.4 and Parakeet Ultra (CoreML, `FluidInference/parakeet-ultra-coreml` at
revision `95eaa59a`, 632 MB), pinned by SHA-256 for every file
(`server/lib/parakeet-manifest.ts`), under `<data>/stt/parakeet/current`.
- A local copy whose hash matches is copied instead of downloaded. Looked for,
  in order: the body's `localSource`, `COS_PARAKEET_LOCAL_SOURCES`, the drop-in
  folder `<data>/stt/parakeet-sources` (link or copy a folder holding
  `parakeet-ultra/` there and an install started with `{}` uses it), and
  FluidAudio's own cache. A named `localSource` that lacks a file fails with a
  plain error unless `allowDownload` is true; otherwise missing files come from
  the pinned revision. One mismatched byte fails the install with nothing
  installed. A download that delivers no bytes for 60 s is abandoned.
  `progress.source` says how many files were copied and downloaded, and from
  which folders.
- FluidAudio publishes no CLI binary, and the CLI is pinned to one build
  (SHA-256 `47141546...`, the build speaker separation uses at
  `~/.cos-glasses/bin/fluidaudiocli`). On a Mac without that build `installable`
  is false and the note says why, so no client offers an install that cannot
  succeed. Apple silicon only.
- 409 while a recording is live. A crash between the two renames of a
  reinstall leaves the old copy aside; the next start puts it back.

Every decode runs under `sandbox-exec`: network denied, and writes allowed only
to the run's temp directory, the private CoreML cache HOME and the per-user
temp directory FluidAudio buffers long audio in. Reads stay allowed (system
frameworks); that is a stated limit. `--local-model-dir` (FluidAudio's path that
never downloads), a key-free environment, and the CLI's full hash checked once
per server process. No sandbox, no run. Nothing here calls a language model.

- HQ: runs are queued one at a time at lower CPU priority, the first with a
  180 s deadline (CoreML may compile) and later ones 30 s. Two Parakeet failures
  in a row stop Parakeet for the rest of that job. A Parakeet HQ window that
  fails, or returns no words over at least 0.5 s of detected speech, is decoded
  by Large-v3 instead. A failed second opinion leaves the primary exactly as
  heard. Second opinions run only in a saved meeting's HQ job (and orphan
  recovery), never as part of live capture.
- Preview: one decode at a time, a 0.9 s deadline, then Turbo only while the
  phone's 1.8 s budget allows (otherwise a quiet 204). Three misses in a row
  open a breaker (Turbo for 1 minute, doubling to 10). The warm-up (an 8 s clip;
  warm when it decodes within 1 s) is deferred while a recording is live and
  retried at most every 2 minutes after a failure.

### The resolver and the second opinion

With a second opinion planned, the second engine hears the same front-end audio
as the primary. A progressive-HQ checkpoint made under the same settings is
reused as the primary, so only the second opinion is decoded. The two
hypotheses are aligned word by word by edit distance over normalized words
(the resolver code has a time-skew pairing limit, not exposed and off: it
measured worse). The resolver then takes the second opinion only for:
- words a Whisper primary has nothing for (gap fill), and only inside a span
  the primary's own VAD marked as speech, with the second opinion's mean word
  confidence at least 0.5;
- a profile vocabulary term the primary missed, inside a short disagreement
  (at most 4 words, the primary's side at most 2 longer).

It never changes a region whose two sides differ in a negation, a number or a
unit, whatever its length. Both raw hypotheses and every disagreement (with
what was actually kept) are saved with the meeting, additively:
`batchSegments[].stt` and a meeting-level `stt` in the sidecar; an orphan
recovery adds `stt` and `sttSegments`. Older clients ignore them. The
evaluation and the defaults' evidence:
[docs/stt-672-evaluation.md](docs/stt-672-evaluation.md).

## Final dictation polish (6.61.5)

With glasses app 6.10.616, **Settings → Voice → Polish model** offers **Haiku 5.5**
(the lower-cost default), **Sonnet 5.5** (higher-quality polish), and **GPT-5.6 Luna Fast**.
Haiku and Sonnet use your Claude CLI sign-in; Luna uses your Cursor CLI sign-in.
Luna uses `gpt-5.6-luna-none-fast` and needs server 6.61.5. Existing explicit choices
are preserved. Unset or unknown app preferences use Haiku. Both phone text and
recovered audio drafts honor the choice. Existing server 6.65.0 already accepts
explicit Haiku requests, so the new app does not require a server update.

The next server release also defaults omitted-model requests to Haiku and advertises
all three options in `capabilities.dictationCleanup.models`. Until that release,
6.65.0 still defaults requests without a model to Sonnet; 6.10.616 sends its choice
explicitly. This is a polish-model change, not a change to the speech recognition engine.

Cleanup uses subscription CLIs only, with no API-key fallback or automatic model
substitution. A failed or unavailable cleanup keeps the glossary-corrected
transcript. Turn **Final polish (AI)** off to skip the model call. Claude tools
and hooks are disabled; Cursor runs in read-only ask mode with a temporary profile
and empty workspace. Live preview and canonical meeting transcription are unchanged.

## HQ dictation

Prompt dictation defaults to HQ. The phone owns the preference: **Fast mode
OFF** requests HQ, and **Fast mode ON** requests the fast engine (the live
worker, or Parakeet Ultra when it is the Preview model; see "Dictation (6.73.0)").
The Mac performs all decoding; the phone does not run Whisper.

For the recommended **Balanced** setup, run:

```bash
npx --yes @gotcos/glasses-server@latest --setup-transcription --transcription-tier balanced
```

That keeps three jobs separate: Small.en supplies provisional prompt words on
the lens, Large-v3-Turbo commits the authoritative live transcript, and
Large-v3 polishes saved prompts and meetings. Small.en never writes the
recovery ledger and receives no decoder-bias prompt.
If its sidecar is missing or unhealthy, preview falls back to Turbo without
changing final quality. Set `COS_WHISPER_PREVIEW_MODEL=turbo` to keep one live
model, or `off` to disable provisional peeks. Existing installs that only
update the server remain on Turbo until Guided Setup opts them into Small.en.

**Max** is an opt-in tier for powerful Macs:

```bash
npx --yes @gotcos/glasses-server@latest --setup-transcription --transcription-tier max
```

Max keeps Turbo resident in the isolated preview sidecar for low-latency
provisional words, while Large-v3 remains authoritative for live commit and
saved-work polish. Canonical transcription has strict GPU priority: a cosmetic
preview is dropped or aborted instead of competing with a committed decode.
If Large-v3 is missing, health reports the downgrade and the server falls back
to Turbo rather than making transcription unavailable. COS Control is the
supported owner of the machine-wide tier; the per-lane environment variables
remain advanced overrides.

Server 6.21.8 adds a default-off meeting-completion canary. With
`COS_MEETING_PROGRESSIVE_HQ=1`, sealed meeting windows can be polished ahead of
Stop/save on a CPU-only, single-flight lane; finalization reuses only matching
audio/model/context checkpoints. Balanced is capped at two background threads
for fanless M1/M2 MacBook Airs, while Max defaults to six and remains capped by
available CPUs. `COS_MEETING_EARLY_SYNC=1` separately gives the Operations sync
pipeline a stable meeting identity before HQ completes. Either switch can be
disabled without changing canonical live transcription or raw meeting audio.

Server 6.21.32 adds a separate default-off cleanup canary for retained review
audio. Set `COS_MEETING_AUDIO_ADAPTIVE_PLAYBACK=1` (or use COS Control 0.5.11+)
to profile a retained PCM chunk and create a cached playback-only copy when a
reviewer presses Play. The raw WAV remains byte-identical, still owns the
seven-day retention clock, and is served on every analyzer/FFmpeg failure.
Capture, live preview, canonical transcription, speaker attribution, save, HQ,
and meeting sync are unchanged. Append `?raw=1` to an authenticated playback
URL for an immediate raw-versus-cleaned A/B check.
While a meeting is actively recording, playback automatically stays raw so the
optional cleanup process cannot contend with live transcription. Cleanup uses
one global worker, serves raw while that worker is busy, and preempts within
100 ms if a meeting starts after a replay request was admitted.

Server 6.21.33 lets Review Meetings browse an existing single-library tree such
as `meetings/YYYY-MM/*.md`. Set `COS_MEETINGS_ROOT` to the folder that directly
contains the month folders. It is intentionally read-only. For the full COS
sync and enrichment pipeline, keep using `COS_OPERATIONS_DIR` with
`<domain>/meetings/YYYY-MM/*.md`; arbitrary domain names are supported. When a
direct library and an operations root are both configured, the server merges
them with standalone G2 recordings and prefers the enriched writable record
for the same session.

Server 6.21.35 adds authenticated, read-only Memory and Threads browsing for
full COS installs. With `COS_SCRIPTS_DIR` configured, the companion can show the
complete Bot Memory count/type split, bounded recent summaries, exact logical
memory IDs, and existing tracked/manual threads. Exact detail requests are
resolved by stable ID so a spoken follow-up can carry the selected snapshot as
context. Embeddings, vector-store point IDs, cache files, secrets, and local
paths never cross the API boundary.

### Memory and Threads from plain markdown (6.22.0)

You do not need a Python bridge, a virtual environment, or a vector database.
Make a folder with a `memory/` or `threads/` subfolder, put markdown files in it,
and point COS Data at it (or set `COS_CONTEXT_DIR`):

```
notes/
  memory/                      any nesting, any filenames
    2026-08-09-hiring-call.md
    decisions/pricing.md       folder name becomes the type
  threads/
    website-rebuild.md
```

Front matter is optional and every field degrades rather than rejecting:

```markdown
---
type: decision          # else the containing folder name, else "note"
date: 2026-08-09        # else a YYYY-MM-DD in the filename, else file mtime
status: resolved        # threads only
---
# Held Rain POS for v25

Body text. The first heading becomes the summary.
```

Two tiers, and the bridge always wins when it is present:

| Tier | Requires | Provides |
| --- | --- | --- |
| Files | a folder of markdown | Browse, read, and reference memories and threads |
| Bridge | + venv, `cos_api_bridge.py`, vector store | Adds semantic recall, dedup, type statistics, retention |

`/api/context/status` reports `source: "bridge"` or `source: "files"` so a client
can say which tier it is showing. Fields a file-backed record cannot have are
empty rather than invented: a file thread has `velocity: ""`, `meeting_count: 0`
and `stale: 0` because nothing computed them.

Root resolution, first match wins: `COS_CONTEXT_DIR` (exclusive when set), then
`COS_OPERATIONS_DIR`, `COS_MEETINGS_ROOT` and its parent, the parent of
`COS_SCRIPTS_DIR`, then `~/.cos-glasses` — so `mkdir ~/.cos-glasses/memory` is a
complete setup. The file tier is read from the code path taken only when no
bridge is configured, so adding it cannot change the behaviour of an install that
already has one.

Since 6.44.5 the bridge tier also serves recent learning and the knowledge graph,
read-only: `/api/context/learning` (events, cursor-paged, with a per-store
coverage map), `/api/context/learning/status`, `/api/context/learning/:id`, and
`/api/context/graph/{status,search,entity,passages}`, plus `POST
/api/context/graph/index`, which only asks the pipeline to start a detached index
build and answers 202. Nothing in the file tier can answer these, so they return
503 `cos_pipeline_not_configured` there; older servers 404 them, which is how a client
tells the versions apart. `/api/context/status` carries `learning` and `graph`
blocks when the bridge can produce them and omits them otherwise.

The API is read-only in both tiers. Standalone installs with neither a bridge nor
a notes folder report the feature as unavailable without affecting messages,
meetings, transcription, or agents.

The first server start downloads the real-time turbo model. True HQ additionally
requires the full `ggml-large-v3.bin` model (about 3.1 GB):

```bash
mkdir -p "$HOME/.local/share/whisper-models"
curl -fL --progress-bar \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3.bin \
  -o "$HOME/.local/share/whisper-models/ggml-large-v3.bin.partial"
mv "$HOME/.local/share/whisper-models/ggml-large-v3.bin.partial" \
  "$HOME/.local/share/whisper-models/ggml-large-v3.bin"
```

Restart the server, then confirm
`capabilities.transcription.hq.hqAvailable: true` at `/api/health`. The response
does not expose local paths. If the CLI or model is unavailable, dictation stays
usable on Fast and reports the downgrade truthfully. Set
`COS_HQ_SPECULATIVE_WARM=0` to disable background HQ warm immediately; set
`COS_BATCH_LARGE_V3=0` to explicitly use turbo. Interactive HQ uses beam 2 by
default (`COS_HQ_BEAM_INTERACTIVE`); meeting batch remains beam 5.

## Answer with your own key (6.80.0, opt in)

Off by default, and without a key nothing changes. Turn it on in COS Control (Settings, "Answer with your own key"), or set `COS_KEY_LANES=1`; `COS_KEY_LANES=0` forces it off.

- **What it does.** You save a provider key (OpenRouter, Anthropic, OpenAI or a compatible endpoint) in COS Control and make a key profile: which harness answers (Claude Code, Codex, or a direct call), which model, and a daily cap. A thread you put on that profile answers on the key instead of your plan. It never falls back to your plan: when the key, the cap or the provider says no, the lens says why.
- **Where the key lives.** In `data/key-secrets/provider-keys.json` (0600, in a 0700 folder), used only by the server's loopback relay, which gives each keyed turn a one-turn token instead of the key. Every Claude spawn that can use tools gets deny rules for that folder. Codex has no sandbox read exclusion. Plainly: your key is saved on this Mac, apps and agents that run on this Mac as you can read it, and your provider's spending limit is the real stop. OpenRouter keys must have a credit limit set; Anthropic and OpenAI keys have no provider-side daily backstop, so the cap here is the only one.
- **Spend.** A daily cap per key (UTC day), shared by every profile on it. A reply that would pass the cap is cut and the lens shows the cap line. The cap can be exceeded by the last reply in progress (by at most that reply's max_tokens); your provider limit is the hard stop. `GET /api/key-lanes/status` shows cap, today's spend and the reset time.
- **Routes** (all 404 while off, except the enable door COS Control uses): `/api/key-lanes/status`, `keys`, `profiles`, `catalog`, `breaker/reset`, `remove-all`, `enable`, `disable`. Writes answer only COS Control on this Mac (token, loopback, no browser).
- **Before you downgrade** below 6.80, remove your keys in COS Control. An older server cannot see them and would answer a keyed thread on your plan.

## Run from source

```bash
git clone https://github.com/ukaoma/cos-glasses-server.git
cd cos-glasses-server
npm install
BIND_HOST=0.0.0.0 npm run start:server
```

## Troubleshooting

- *Claude Desktop is installed but COS says Claude Code is missing* — Desktop
  and the terminal CLI are separate. Run
  `npm install -g @anthropic-ai/claude-code` on one line without `sudo`, then
  run `claude` and complete sign-in. Verify with `claude --version` before
  starting COS again.
- *npm reports EACCES or a root-owned cache* — never run COS or npm with
  `sudo`, and do not recursively change system ownership. Use a private COS
  cache instead:
  `npm_config_cache="$HOME/.cos-glasses/npm-cache" npx --yes @gotcos/glasses-server@latest`.
  Version 6.12.2+ never runs a second install from inside npm's temporary cache.
- *Phone can't connect* — check `BIND_HOST=0.0.0.0`, the same Tailscale account on both devices, and the correct `100.x` IP + token.
- *Safari connects but the app does not* — confirm `npx --yes @gotcos/glasses-server@latest` is 6.6.0+, then use the app's server reconnect/edit control to verify the current URL and token. Do not run a second source or `npx` server alongside it.
- *AI queries fail* — run `claude auth status`, `codex login status`, or
  `agent status` for the selected provider, then authenticate with
  `claude auth login`, `codex login`, or `agent login` when signed out.
- *Composer or Grok is missing* — update to server 6.16.1+, confirm `agent` is
  discoverable on the service `PATH`, and run `agent models`. `/api/health`
  must report `features.cursor: true`; authenticated `/api/models` must include
  both `cursor-composer` and `cursor-grok`. Missing models fail closed instead
  of falling through to another provider.
- *Voice getting billed?* — voice is local-only by default in 6.12.0+. Confirm
  `/api/health` reports `capabilities.transcription.mode: "local-only"`. Remove
  `COS_OPENAI_WHISPER_FALLBACK` (or set it to `0`) to disable an earlier opt-in.
- *Local voice unavailable?* — install `whisper-cpp`, restart the server, and
  confirm `/api/health` reports `features.whisper: true`. A typed retryable 503
  keeps compatible prompt/meeting audio available for retry instead of silently
  sending it to OpenAI.
- *Local spoken replies unavailable?* — on Apple silicon, install
  `python@3.12 ffmpeg espeak-ng`, restart the server, and wait for the
  first-run Kokoro model download. Confirm `/api/health` reports
  `tts_local.ready: true`.
  If Python lives outside the normal Homebrew paths, set its absolute 3.11 or
  3.12 path as `COS_TTS_BOOTSTRAP_PYTHON` in `~/.cos-glasses/.env`.
  Selecting Local never falls back to cloud; set `COS_TTS_ENGINE=openai_primary`
  only when OpenAI playback is intentionally configured.
- *Photos unavailable?* — install `ffmpeg`, restart the server, and confirm `/api/health` reports `features.mediaProcessingReady: true`.
- *Video or PDF attachments unavailable?* — install `ffmpeg poppler`, restart
  the server, and confirm `/api/health` reports
  `features.videoProcessingReady: true` and `features.pdfProcessingReady: true`.
  Uploads are limited to five items, 64 MiB each; videos are represented by up
  to eight bounded still frames and PDF/text contents are quoted as untrusted
  reference data rather than executable instructions.
- *Prompt recovery unavailable?* — update with `npx --yes @gotcos/glasses-server@latest`, then confirm `/api/health` reports `features.promptRecovery: true`.
- *Durable query recovery unavailable?* — build 204+ requires server 6.10.0+.
  Restart once, then confirm `/api/health` reports
  `features.durableQueryJobs: true`, protocol `1`, and state `ready`. To roll
  back, set `COS_DURABLE_QUERY_JOBS=0`; accepted jobs still drain while new prompts use legacy streaming.
- *"An earlier run may still be running", then "Starts 5:53 PM"?* — a restart stopped a run in
  that conversation, and its provider may still be exiting, so the server holds new prompts
  for that conversation for up to 21 minutes (since 6.61.3; before, they failed as `Provider
  closing · retry in Ns`). The prompt is saved on the Mac and runs at that time even if the
  phone disconnects; COS Control's maintenance status counts it (`heldJobs`). The phone sends
  one prompt at a time, so anything you ask meanwhile waits on the phone behind it. The
  interrupted run itself is not re-run automatically; retry it if you want it.
- *Session questions never reach the glasses?* For 6.71.7 stamped questions, reinstall hooks, check the kill switch and a connected answering client; the card appears only after the desk-idle threshold. For older hooks the server holds one only when every
  gate passes. `/api/health` `permissionBroker.lastFastPath` names the last reason a
  request went straight to the Mac's dialog: `no_client` (no client could answer: no poll
  with `client=glasses|phone` and without `hold=1` in the last 30 s, no `hold=1` poll in the
  last 30 s whose wearer was present within the window, and (6.60.0) no away hold: the app
  build has no question cards, its timers are frozen, nobody wore the glasses or touched the
  phone recently, or Install hooks has not run; the server log line `fast path no_client
  not_away=...` names which), `desk_active` (the Mac saw input), `approvals_off`
  (`COS_PERMISSION_BROKER=questions`), `broker_off`, `cursor`, `unsupported_tool`
  (ExitPlanMode is never held). `lastQuestionsPollAt` says when a client last counted.
  `--hooks status` must read `installed` (right after updating to 6.53.4 it reads
  `script_outdated` until Install hooks is run once, and right after updating to 6.60.0
  `drift` with `priorWaitOnly: true`; its `advice` line says so). To turn it off with no reinstall, set
  `COS_PERMISSION_BROKER=0` in `~/.cos-glasses/.env` and restart. For the Messages
  trail, `/api/health` `messages_trail.readerErrors` counts lines a reader could not map.
- *Offline meeting recovery unavailable?* — build 209+ requires server 6.11.0+.
  Restart once, then confirm `/api/health` reports
  `features.localFirstMeetings: true` and
  `capabilities.localFirstMeetings.protocolVersion: 1`. Older app builds keep
  using their existing live-transcription and meeting-save paths.

## License

MIT. Learn more at [gotcos.com](https://www.gotcos.com).


### Optional owner-local memory runtime

The package includes a checksummed public Python runtime. It uses a unique owner, separate data root, reviewed memory states, current source snapshots, explicit document-link graph paths and saved explorations. Initial memory search is keyword based; semantic embeddings and inferred extraction are separate optional integrations. No private COS checkout or corpus is included. Existing plain-file setup remains available.

Run `glasses-memory-setup --runtime-dir /absolute/path/to/cos-memory-runtime --data-root /absolute/path/to/private-memory` with Python 3.11+ installed. Set `COS_SCRIPTS_DIR` to the runtime directory in your server configuration, then restart the server. Add an explicitly granted Markdown/text source using `venv/bin/python3 manage.py grant /path/to/notes.md --title "Project"` from that runtime directory. The bundled README documents captures, reviews, document links, source refresh, upgrade and staged restore. Keep the latest independent deletion checkpoint separately from restorable snapshots.

This is a local owner instance, separate from app.gotcos.com tenants and hosted Sessions. Installing the package does not upload your corpus or enable household sharing. A source build or local setup test is not proof of a published registry version; use the release ledger for actual availability.

## Provider parity in 6.62.0

See [provider capabilities and limits](docs/provider-parity.md) for Continue permissions, client compatibility, hook trust, observation limits and rollback. Glasses 6.10.600 shows the server's Continue note. Older clients retain Cursor Ask behavior; forks remain read-only.

### Managed Whisper runtime (6.66.0 candidate)

COS Control 0.5.272 prepares a signed, notarized whisper.cpp 1.9.1 runtime during
voice setup on Apple silicon. It supplies absolute `COS_WHISPER_CLI_BIN` and
`COS_WHISPER_SERVER_BIN` paths to the server; Homebrew is not needed for that flow.
Direct server installs still fall back to Homebrew and then PATH when overrides
are unset. A configured but missing/non-executable override is an error, never a
silent change of runtime.

`--setup-transcription --prepare-only --voice-benchmark-prepare` prepares Turbo
without changing saved tier keys. Control measures the device and follows with
`--setup-transcription --prepare-only --transcription-tier balanced|max
--preserve-voice-settings`. The latter prepares all required models, including
Large-v3 for saved-meeting HQ in both tiers. Applying a tier remains Control's
transactional action. Downloading or cancelling preparation does not change it.
Runtime/model setup is local; the existing provider sign-in requirements remain.

Candidate only: publish the versioned runtime asset and server package before
promoting the matching Control appcast entry.

### Meeting evidence in server 6.71.4

Meeting Ask includes a qualitative evidence-confidence note. New questions about completed G2 recordings can use accepted final transcript passages alongside preliminary live evidence. Those final quotations are frozen at admission and bounded by the submitted audio cutoff; earlier answer quotations and original turn IDs stay unchanged. Final quotations have no precise word timestamp or live turn target.

Transcription can mishear names, numbers, negations and speakers. Missing or incomplete words do not prove a refusal or commitment. Calendar and user-confirmed meeting context guide retrieval, without proving what was said. Timestamp and progressive-refinement canaries remain disabled by default; this release does not claim improved raw ASR accuracy or a passed 30-second refinement gate. Existing companion clients remain compatible.

### Meeting Ask grounding in server 6.71.8 (candidate)

The candidate selects connected transcript passages and recovers bounded original
quotations for follow-ups. Previous answers' citation labels are removed before
reasoning so an older label cannot be mistaken for another passage in the new
selection. Hypothetical cash proceeds are kept separate from current balances,
including scenarios split across short audio chunks. The guard is deliberately
narrow: confidence notes and citations do not constitute a financial audit or
verified tax treatment. Later files enrich a new Ask without rewriting earlier
answers. Existing companions and COS Control remain compatible; no new EHPK is
needed for these server changes. Transcription experiments stay disabled. See
`docs/test-plan-6.71.8.md` for replay, regression and combined release gates.

### Public-topic fact-checks in server 6.71.5

Meeting Ask supports an explicit `publicTopics` choice in `/api/meeting-ask/config`. It defaults false; companion 6.10.628 exposes the choice in its Model sheet. Enabling it applies to the next Ask on that paired Mac, including COS Control. A bare “fact-check this” can select a public claim from recent transcript quotations. “How much more is that than the average?” retrieves public cost benchmarks using the previously admitted public topic. Summaries and action presets do not send transcript topics to the web.

A tools-off selector proposes the public topic locally through the configured meeting provider. Admission requires selected supporting transcript passages and adjacent ASR fragments, a public category, observed subject words and amounts, and no sensitive details or speaker identity. Generic research terms may be added; unsupported descriptive words are dropped. Only the admitted query reaches web search. Linked pages are untrusted bounded excerpts; answers cite them and state confidence. The selector is semantic, so ambiguous topics are withheld rather than treated as public.

The new companion also removes the native-console feedback loop observed during stale bridge errors. Physical iPhone/Even app crash recovery still requires device acceptance. Timestamp/HQ flags remain disabled.

### Meeting Ask phone image text (6.71.9 candidate)

On macOS, phone screenshots and photos containing text now use local Apple Vision
OCR, like Control Meeting Ask. Extracted words become cited file evidence.
Small numbers and tables may be misread; photos without text are not visually
interpreted. No new EHPK or Control build is required for existing 629 companions.
[Acceptance plan](docs/test-plan-6.71.9.md). Experimental transcription flags remain off.

### Fact check and Sonnet meeting defaults (6.71.12 public release)

Companion 6.10.635 and Control 0.5.287 expose a capability-gated **Fact check** action through the existing durable Ask route. Public-topic research remains opt-in and excludes private meeting details from search. A verdict needs a readable supporting source; missing scope or a usable average stays explicit.

Fresh Meeting Ask settings default to Claude Sonnet. Existing explicit selections are preserved; select Sonnet in Meeting assistant settings to use the tested route. Draft and tools-off grounding review use the selected model. This adds a review call per requested answer and may use a bounded repair call, within the same 30-second request deadline. It does not change speech-recognition or polish defaults, run automatic cues, or enable experimental transcription flags.


Release receipt (2026-10-12): 6.71.12 is published to npm `latest`; registry integrity matches the frozen package and a fresh-cache CLI install passed. Complete suite: 6,665 passed/two skipped. Requested summary/quantity canaries: 8/8 useful. Broad replay: 25/26 reviewed useful, all 26 completed within 30 seconds (median 7.128s, maximum 19.459s). Roof-cost comparison usefulness and physical phone/Android acceptance remain open. Experimental transcription/cue flags remain disabled; stable transcription is unchanged. Matched Control 0.5.287/build340 and complete companion6.10.635 are published as release assets/Hub delivery; marketplace status remains distinct. No running Mac server restart was performed by this publication.

### Meeting-wide Fact check (6.71.13 candidate)

Fact check checks every checkable public claim in the meeting the first time (at most five, one `Claim` row each), then only what was said after the previous completed check. A completed check records `factCheckRange {fromMs, throughMs, full, claims}` on the exchange in meeting-elapsed milliseconds; `capabilities.factCheckScope: 1` advertises it. Follow-ups such as "check it now" continue the pending check. A claim with an implicit starting point uses the profile `home_city` (for example `"home_city": "Austin, TX"` in `.cos-profile.json`), else the phone's weather area from the last 24 hours, and says so. `COS_MEETING_FACT_CHECK_SCOPE=0` returns Fact check to the 6.71.12 latest-claim path; `COS_MEETING_ASK_DOSE_GUARD=0` turns off the fixed answer to medication-dose questions.

### Finished captures never read as live (6.71.14)

A server that boots behind a closed maintenance gate (every managed update) now runs meeting-session recovery once, when the gate opens. Until 6.71.13 that recovery was skipped for the life of the process, so a persisted `active-sessions/<id>.json` could outlive its capture and COS Control showed it as a live recording. Recovery never overwrites a session already live in memory, and the minute sweep waits for it.

- `GET /api/meeting/sessions/:id/status` keeps `state` to `saved`, `active`, `closed` and `missing`, with the same precedence as before. When the quarantine holds the capture it adds `outcome` (`receipted`: decoded, no speech; `recovered`: decoded and saved; `quarantined`: held, not decoded yet) and `disposition` (`kind`, `reason`, `quarantinedAt`, `quarantineReason`, `receiptedAt`, `chunkFiles`, `savedFilename`, `recovering`, `audioRetainedUntil`). Both are null for a saved or live session.
- Until recovery has run, a status for an id with no saved meeting answers `503 {"reason": "recovery_pending", "retryable": true}` with `Retry-After: 5`, instead of a `missing` that would tell the phone the Mac lost the meeting.
- No new chunk refusal: a chunk for a quarantined or receipted capture starts its own session, because the phone treats a 410 as "already saved" and deletes its copy. The existing 4-hour closed-session 410 still applies, now after a managed boot too. A session that resumed under a receipted id is adopted at the next boot, never split off.
- Each minute, an `active-sessions/*.json` whose session is not live and has been idle for 4 hours (the earlier of its `lastActivityAt` and its file time) is moved to `data/stale-active-session-files/`, with a `.reason.json` written first. Moved files are removed 7 days after the move. Boot recovery also moves aside, rather than adopts, a file whose capture was already recovered or receipted.

### Live cue log and verdicts (6.79.0)

Every live cue (v2) is written to `<data>/live-cues-log.jsonl` (mode 0600) so it can be rated in COS Control after the
meeting, with v2 on or off. Retention: each row holds the cue and up to 400 characters of what was said before it; that
excerpt is blanked after 7 days and the row is removed after 30. Ratings live in `<data>/live-cues-verdicts.json` (0600)
and go with their cue. Neither file is written to `live-cues-trace.jsonl` or to any diagnostics export. Routes:
`POST /api/live-cues/feedback` with `verdict`, and `GET /api/live-cues/history` (see the CHANGELOG for shapes).


### Optional local speaker verification for a Mac microphone

COS first checks existing voice profiles. You can also enroll your own desk microphone for short live turns. Use two or more clean clips of yourself speaking alone on that microphone, ideally with different words. Each clip must be at least three seconds of mono 16 kHz 16-bit PCM WAV. Configure your display name in COS first.

From the installed server package directory, run the following with the [Sherpa-ONNX TitaNet Large model](https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/nemo_en_titanet_large.onnx) and your confirmed clips.

```sh
node --import tsx/esm server/scripts/enroll-mac-mic.mjs /path/to/nemo_en_titanet_large.onnx first.wav second.wav
```

Enrollment checks the model checksum and compares the clips. The model and derived voice reference stay under `mac-mic-owner` in the server data directory. Archiving that directory turns off this additional verifier. During recording, the server checks the speech against the enrolled voice before applying the display name. Uncertain turns retain their microphone label.
