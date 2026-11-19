/**
 * Drop it P1 (plan sections 1 to 3 and 6): one drop in, filed or asked about, with a receipt in the pinned COS chat.
 *
 * Order of writes, so a drop is never lost: the drop and its chat line are saved first (state `routing`), then it is
 * routed, then the destination write, then the receipt. A restart that finds a drop still `routing` keeps it as a note.
 * A repeated dropId answers the first result; two concurrent posts of one dropId share one run.
 *
 * Undo lasts 24 hours and refuses with a reason when the item was edited since. Move is Undo, then filing where the
 * user picked, with no Jev call. Nothing is deleted: a new card is archived, a memory quarantined, a thread source
 * removed by its id, and the drop itself stays in History as undone.
 *
 * Logs carry ids, codes and lengths only (plan section 8). Nothing here imports the Messages store, so a drop never adds
 * a Messages row or moves the lens message counter (canary 11).
 */
import { randomBytes } from 'node:crypto'
import { ATTACHMENT_ID, DROP_DESTS, DROP_ID, DROP_LIMITS, DropStoreError, parseLink, type DropAttachment, type DropChoice, type DropDest, type DropKind, type DropLink,
  type DropRecord, type DropSource, type DropFileRef, type FeedAction, type FeedItem, type DropStore, type InboxFeedStore } from './drop-store.js'
import { choiceFor, cleanDropForJev, DROP_ROUTER_LIMITS, ruleRoute, type DropRouter, type DropTarget, type RouteOutcome } from './drop-router.js'
import { DropDestinationError, type DropWriters } from './drop-destinations.js'
import { parseWhen, whenLabel, whenSuggestions, WHEN_MAX_AHEAD_MS } from './drop-when.js'
import { applyReminderAction, reminderAbout, REMINDER_ACTIONS, type ReminderAction } from './reminder-scheduler.js'
import { timeMinutes, type P2Settings } from './drop-p2-settings.js'

export class DropError extends Error {
  constructor(readonly code: string, readonly status: number, message?: string) { super(message ?? code) }
}

export interface DropInput {
  dropId: string
  text: string
  source: DropSource
  hint?: { sessionId: string; label?: string }
  file?: DropFileRef
  /** 6.99.13: up to five fresh uploads (POST /api/media, /api/media/file) to keep with the drop. Words are still required. */
  attachmentIds?: string[]
}
export interface DropView {
  id: string; text: string; source: DropSource; createdAt: string; updatedAt: string
  state: DropRecord['state']; dest: DropDest | null; kind: DropKind; status: HistoryStatus
  links: DropLink[]; choices?: DropChoice[]; route: DropRecord['route']; undoUntil: string | null
  canUndo: boolean; hold?: DropRecord['hold']; remind?: DropRecord['remind']; file?: DropFileRef; attachments?: DropAttachment[]
}
/** A drop read as a question: the client runs the Ask with these words, and the drop's files when it has any. */
export interface DropNextAsk { kind: 'ask'; prompt: string; attachmentIds?: string[] }
export interface DropAnswer { drop: DropView; items: FeedItem[]; replayed: boolean; next?: DropNextAsk }
export type HistoryStatus = 'open' | 'in_progress' | 'done' | 'undone'
export interface AskLookup { status: string; response?: string; sessionId?: string }
/**
 * 6.99.13: where a drop's files live (lib/drop-attachments.ts, the media store). `pin` binds fresh uploads to the drop
 * so they outlive the upload TTL, all or nothing, and throws a DropError that says what to do when one cannot be kept.
 * `unpin` removes the bytes this drop pinned (Undo).
 */
export interface DropAttachmentPins {
  pin(ids: string[], dropId: string): Promise<DropAttachment[]>
  unpin(ids: string[], dropId: string): Promise<number>
}

export interface DropServiceDeps {
  drops: DropStore
  feed: InboxFeedStore
  router: Pick<DropRouter, 'route'>
  writers: DropWriters
  /** The existing Ask job, read by its client identity, for posting the answer into the chat. */
  askLookup?: (clientJobId: string, generation: number) => Promise<AskLookup | undefined>
  now?: () => Date
  timezone?: () => string
  /** 6.99.11 settings: the reminders' default time and snooze length. Absent: 9:00 and an hour. */
  p2Settings?: () => P2Settings
  /** 6.99.13: files on a drop. Absent: a drop with attachmentIds is refused (attachments_unsupported). */
  attachments?: DropAttachmentPins
}

const TEXT_MAX = DROP_LIMITS.text
const ASK_WINDOW_MS = 6 * 60 * 60_000
const ANSWER_CHARS = 1_200
/** The pinned row's line: the item's title, then its line, but never the title twice (6.99.15: a follow-up's line
 *  already names its card, so "X. 2 follow-ups from X." read as a stutter). A drop shows only its line. */
export function pinLine(item: { kind: string; title?: string | null; line: string }): string {
  const title = String(item.title ?? '').trim()
  const line = String(item.line ?? '').trim()
  if (!title || item.kind === 'drop') return line
  if (!line) return title
  const t = title.replace(/[.!?]+$/, '').toLowerCase()
  return line.toLowerCase().includes(t) ? line : `${title.replace(/[.!?]+$/, '')}. ${line}`
}

const short = (text: string, max = 60): string => {
  const one = text.replace(/\s+/g, ' ').trim()
  return one.length <= max ? one : one.slice(0, max - 1).trimEnd() + '…'
}
const feedId = () => `fi_${randomBytes(16).toString('hex')}`
/** A drop's files as chat links (kind `file`, the media id), so the chat can open each one. */
const fileLinks = (attachments: DropAttachment[] | undefined): DropLink[] =>
  (attachments ?? []).map(a => ({ kind: 'file' as const, id: a.id, label: a.name.slice(0, DROP_LIMITS.label) }))
/** Where a drop's files are, said on its receipts: the destinations take words only. */
const filesLine = (n: number): string => n === 1 ? 'The file stays here in the COS chat with your words.' : `The ${n} files stay here in the COS chat with your words.`
const nextAsk = (drop: DropRecord): DropNextAsk =>
  ({ kind: 'ask', prompt: drop.text, ...(drop.attachments?.length ? { attachmentIds: drop.attachments.map(a => a.id) } : {}) })
/** One item that waits on an answer: a live question, or a live item marked needsReply (6.99.10). */
/**
 * 7.0.9 (Miles 11/08, "Expire after 7 days"): an item that asks for a reply stops waiting on you this long after it
 * was asked (its own createdAt, never when it was read). It is not answered or closed: it moves to the chat's older
 * questions (GET /api/inbox/archive), where it can still be read and answered, and answering it there clears it.
 * The one rule for every count: `asked`, the chat part of `waiting`, `archived`, and the web's split.
 */
export const WAITING_EXPIRY_DAYS = 7
export const WAITING_EXPIRY_MS = WAITING_EXPIRY_DAYS * 86_400_000
const asksForReply = (i: FeedItem): boolean => i.state === 'live' && (i.kind === 'question' || i.needsReply === true)
/** How long ago it was asked, in ms; an unreadable time reads as just asked (it keeps waiting rather than vanish). */
const askedAgo = (i: FeedItem, nowMs: number): number => { const t = Date.parse(i.createdAt); return Number.isFinite(t) ? nowMs - t : 0 }
export const isWaiting = (i: FeedItem, nowMs: number = Date.now()): boolean => asksForReply(i) && askedAgo(i, nowMs) < WAITING_EXPIRY_MS
/** Asks for a reply, but was asked WAITING_EXPIRY_DAYS or more ago: shown under older questions, never counted. */
export const isArchivedQuestion = (i: FeedItem, nowMs: number = Date.now()): boolean => asksForReply(i) && askedAgo(i, nowMs) >= WAITING_EXPIRY_MS
export const ARCHIVE_LIST_MAX = 200
const A = {
  undo: { id: 'undo', label: 'Undo' }, move: { id: 'move', label: 'Move' },
  openCard: { id: 'open_card', label: 'Open card' }, openThread: { id: 'open_thread', label: 'Open thread' },
  openMemory: { id: 'open_memory', label: 'Open memory' }, openSession: { id: 'open_session', label: 'Open session' },
  send: { id: 'send_to_session', label: 'Send to session' }, openMessages: { id: 'open_messages', label: 'Open in Messages' },
} as const

/** Why a drop is a note, in one line the chat shows. Codes stay in `route.reason`. */
export const NOTE_REASONS: Record<string, string> = {
  router_off: 'Automatic filing is off on this server.',
  redacted: 'It looked like it held a password or key, so it was not sent for filing.',
  jev_not_configured: 'Filing needs a TypeSafe key in Settings.',
  jev_key_rejected: 'TypeSafe did not accept the saved key. Check it in Settings.',
  jev_cap_reached: 'Filing has used today\'s budget. It resets at midnight UTC.',
  jev_breaker_open: 'Filing is paused for an hour after repeated failures.',
  jev_request_rejected: 'Jev refused this one.',
  jev_unavailable: 'COS could not reach Jev to file it.',
  jev_bad_answer: 'Jev gave an answer COS could not read.',
  destination_unavailable: 'Filing there needs a COS update on this Mac.',
  destination_failed: 'The place it was going did not accept it. Move it to try again.',
  memory_too_short: 'Memories need a full sentence, so this one is kept as a note.',
  interrupted: 'The server restarted while filing it.',
}

type InboxReadResult = { unread: number; waiting: number; asked: number; version: number }

export class DropService {
  private readonly inflight = new Map<string, Promise<DropAnswer>>()
  private readonly busy = new Set<string>()
  private readonly now: () => Date
  constructor(private readonly deps: DropServiceDeps) {
    this.now = deps.now ?? (() => new Date())
    this.recover()
    this.purgeOrphans()
  }

  // ── Intake ─────────────────────────────────────────────────────────

  /** Runs synchronously up to the first await, so the in-flight entry exists before a second post can look. */
  async submit(input: DropInput): Promise<DropAnswer> {
    const parsed = validateInput(input)
    const existing = this.deps.drops.get(parsed.dropId)
    if (existing && !this.inflight.has(parsed.dropId)) return this.answer(existing, true)
    const running = this.inflight.get(parsed.dropId)
    if (running) return running.then(a => ({ ...a, replayed: true }))
    const work = this.run(parsed).finally(() => this.inflight.delete(parsed.dropId))
    this.inflight.set(parsed.dropId, work)
    return work
  }

  private async run(input: DropInput): Promise<DropAnswer> {
    // Files first (6.99.13): they are pinned to the drop before it is saved, so a saved drop never points at an upload
    // the store could still expire. A file that cannot be kept refuses the whole drop and nothing is saved.
    let attachments: DropAttachment[] = []
    if (input.attachmentIds?.length) {
      if (!this.deps.attachments) throw new DropError('attachments_unsupported', 400, 'This Mac takes words only on a drop. Ask sends the files, or remove them to drop.')
      attachments = await this.deps.attachments.pin(input.attachmentIds, input.dropId)
    }
    const at = this.now().toISOString()
    const fresh: DropRecord = {
      id: input.dropId, text: input.text, source: input.source, createdAt: at, updatedAt: at, state: 'routing', dest: null,
      kind: input.file ? 'file' : 'note', links: [], route: null, undoUntil: null, timeline: [{ at, state: 'routing' }],
      ...(input.hint ? { hint: { sessionId: input.hint.sessionId } } : {}), ...(input.file ? { file: input.file } : {}),
      ...(attachments.length ? { attachments } : {}),
    }
    this.deps.drops.insert(fresh)
    this.deps.feed.insert([{ id: feedId(), kind: 'drop', threadId: fresh.id, createdAt: at, readAt: at, source: input.source,
      line: input.text, links: fileLinks(attachments), actions: [], state: 'live', key: `${fresh.id}:drop` }])
    // Before any rule (plan section 8): a drop that looks like it holds a password or key goes nowhere but the drop
    // store. Not to memory (the bridge embeds it), not to the Ask job, not to Jev.
    if (cleanDropForJev(input.text).tripped) return this.file(fresh, 'note', undefined, { by: 'fallback', reason: 'redacted' })
    const rule = ruleRoute(input.text)
    if (rule === 'ask') return this.asked(fresh)
    if (rule === 'reminder') return this.file(fresh, 'reminder', undefined, { by: 'rule' })
    if (rule === 'memory') return this.file(fresh, 'memory', undefined, { by: 'rule' })
    const session = input.hint ? { id: input.hint.sessionId, label: (input.hint.label ?? '').trim() || 'the open session' } : undefined
    let outcome: RouteOutcome
    try {
      const candidates = await this.deps.writers.candidates(input.text, session)
      outcome = await this.deps.router.route(input.text, candidates)
    } catch {
      outcome = { by: 'fallback', reason: 'jev_unavailable' }
    }
    if (outcome.by === 'fallback') return this.file(fresh, 'note', undefined, { by: 'fallback', reason: outcome.reason })
    const route = { by: 'jev' as const, p: round(outcome.decision.p), tokens: outcome.tokens, provider: outcome.provider }
    const clear = outcome.decision.clear
    if (outcome.decision.kind === 'ask') {
      const choices = outcome.decision.choices.map(c => c.dest === 'session' && session ? { ...c, target: { id: session.id, label: session.label } } : c)
      return this.question(fresh, choices, route, clear)
    }
    const decision = outcome.decision
    const target: DropTarget | undefined = decision.dest === 'session' && session ? { id: session.id, label: session.label } : decision.target
    return this.file(fresh, decision.dest, target, route, clear)
  }

  /** A question for the existing Ask job: the client submits it there and links the job back here. */
  private asked(drop: DropRecord): DropAnswer {
    const at = this.now().toISOString()
    const saved = this.deps.drops.update(drop.id, d => ({ ...d, state: 'asked', dest: 'ask', kind: 'ask', route: { by: 'rule' },
      undoUntil: null, timeline: [...d.timeline, { at, state: 'asked', dest: 'ask' }] }))
    this.receipt(saved, 'receipt', 'Asking COS', saved.attachments?.length ? 'The answer lands here when it is ready. The files go with the question.' : 'The answer lands here when it is ready.', [], [], 1)
    return { ...this.answer(saved, false), next: nextAsk(saved) }
  }

  private question(drop: DropRecord, choices: DropChoice[], route: DropRecord['route'], clear: number): DropAnswer {
    const at = this.now().toISOString()
    const saved = this.deps.drops.update(drop.id, d => ({ ...d, state: 'asking', dest: null, kind: clear >= DROP_ROUTER_LIMITS.clear ? 'note' : 'idea',
      route, choices, undoUntil: new Date(Date.parse(at) + DROP_LIMITS.undoMs).toISOString(), timeline: [...d.timeline, { at, state: 'asking' }] }))
    const options = choices.filter(c => c.dest !== 'note')
    const title = options.length >= 2 ? `Is this ${reading(options[0])}, or ${reading(options[1])}?` : `Is this ${reading(options[0])}, or just a note?`
    const actions: FeedAction[] = choices.map(c => ({ id: `choose:${c.id}`, label: c.label }))
    this.receipt(saved, 'question', title, 'COS is not sure where this goes, so it is asking instead of guessing.', [], actions, 1)
    return this.answer(this.deps.drops.get(saved.id)!, false)
  }

  /**
   * File to one destination. A destination that cannot take it (a missing verb, a refusal) keeps a note with the
   * reason, never an error: the drop is already saved, and Move can try again.
   */
  private async file(drop: DropRecord, dest: DropDest, target: DropTarget | undefined, route: NonNullable<DropRecord['route']>,
                     clear = 0.5, generation = 1, movedFrom?: DropDest): Promise<DropAnswer> {
    let links: DropLink[] = []
    let hold: DropRecord['hold']
    let remind: DropRecord['remind']
    let actualDest = dest
    let reason = route.reason
    // A label can come from a card's own words (Jev's pick): control characters become spaces, and it is cut to the
    // store's limit, so the record written after the destination write can never be refused (an unlinked write).
    if (target) target = { ...target, label: target.label.replace(/[\x00-\x1f\x7f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, DROP_LIMITS.label) }
    try {
      if (target) checkTarget(target)
      switch (dest) {
        case 'new_card': {
          if (!target?.domain) throw new DropDestinationError('destination_failed')
          const card = await this.deps.writers.captureCard(target.domain, drop.text, drop.id)
          links = [{ kind: 'card', id: card.workIdentity, label: target.label, domain: target.domain, created: card.created }]
          break
        }
        case 'existing_card':
          if (!target?.id || !target.domain) throw new DropDestinationError('destination_failed')
          links = [{ kind: 'card', id: target.id, label: target.label, domain: target.domain }]
          break
        case 'thread': {
          if (!target?.id) throw new DropDestinationError('destination_failed')
          const out = await this.deps.writers.sourceThread(target.id, drop.text, drop.id)
          links = [{ kind: 'thread', id: target.id, label: target.label, sourceId: out.sourceId, created: out.created }]
          break
        }
        case 'memory': {
          // A new capture key per filing, so a replay never answers with a row an earlier Undo set aside.
          const out = await this.deps.writers.captureMemory(drop.text, drop.id, String(generation))
          links = [{ kind: 'memory', id: out.id, label: 'To review', created: out.created }]
          break
        }
        case 'session':
          if (!target?.id) throw new DropDestinationError('destination_failed')
          hold = { sessionId: target.id, label: target.label }
          links = [{ kind: 'session', id: target.id, label: target.label }]
          break
        case 'reminder': {
          // P2 (plan section 7): the time is read from his words at filing. None found: the receipt asks once.
          const tz = this.deps.timezone?.() ?? 'UTC'
          const when = parseWhen(drop.text, this.now().getTime(), tz, this.whenOptions())
          remind = { at: when.at === null ? null : new Date(when.at).toISOString(), tz, firedAt: null, ackAt: null, snoozes: 0 }
          links = [{ kind: 'reminder', id: drop.id, label: 'Reminder' }]
          break
        }
        case 'note':
          break
        default:
          throw new DropDestinationError('destination_failed')
      }
    } catch (caught) {
      // A target that still fails the store's rule is refused before any write, as a failed destination.
      const e = caught instanceof DropError && caught.code === 'invalid_target' ? new DropDestinationError('destination_failed') : caught
      if (!(e instanceof DropDestinationError)) throw e
      console.warn(`[drops] ${drop.id} ${dest} write failed: ${e.code}`)
      actualDest = 'note'; links = []; hold = undefined; remind = undefined
      route = { ...route, reason: e.code }; reason = e.code
    }
    const at = this.now().toISOString()
    const kind: DropKind = drop.file ? 'file' : kindFor(actualDest, clear)
    const saved = this.deps.drops.update(drop.id, d => {
      const next: DropRecord = { ...d, state: actualDest === 'session' ? 'held' : 'filed', dest: actualDest, kind, links, route,
        undoUntil: new Date(Date.parse(at) + DROP_LIMITS.undoMs).toISOString(),
        timeline: [...d.timeline, { at, state: actualDest === 'session' ? 'held' : 'filed', dest: actualDest, ...(reason ? { note: reason } : {}) }] }
      delete next.choices; delete next.hold; delete next.remind
      if (hold) next.hold = hold
      if (remind) next.remind = remind
      return next
    })
    console.log(`[drops] ${saved.id} filed dest=${actualDest} by=${route.by}${reason ? ` reason=${reason}` : ''} chars=${saved.text.length}`)
    const words = receiptWords(saved, actualDest, reason, movedFrom, this.now().getTime(), this.whenOptions())
    this.receipt(saved, 'receipt', words.title, words.line, saved.links, words.actions, generation, words.needsReply)
    return this.answer(this.deps.drops.get(saved.id)!, false)
  }

  /**
   * Retention across the two stores (plan section 6): when the drop store lets a drop go (a year, or 30 days after
   * Undo), its chat lines go too, so its words never outlive the drop.
   */
  private purgeOrphans(): void {
    const ids = this.deps.drops.ids()
    this.deps.feed.purge(item => DROP_ID.test(item.threadId) && !ids.has(item.threadId))
  }

  private receipt(drop: DropRecord, kind: 'receipt' | 'question' | 'followup', title: string, line: string, links: DropLink[], actions: FeedAction[], generation: number, needsReply = false): FeedItem {
    const at = this.now().toISOString()
    // 6.99.13: a drop's files ride on every receipt and question it gets, each one openable, with a line saying where
    // they are (no destination holds a file: a card, a thread note and a memory take words).
    const files = kind === 'followup' ? [] : fileLinks(drop.attachments)
    if (files.length) { links = [...links, ...files]; line = `${line} ${filesLine(files.length)}` }
    const [item] = this.deps.feed.insert([{ id: feedId(), kind, threadId: drop.id, createdAt: at,
      // Receipts are born read (plan section 1); a question and a follow-up count as unread on the pinned row.
      // A receipt that asks (a reminder with no time) is waiting on him until he picks one (P2).
      readAt: kind === 'receipt' ? at : null, source: 'cos', title, line, links, actions, state: 'live', ...(needsReply ? { needsReply: true } : {}),
      ...(kind === 'receipt' && drop.undoUntil ? { undoUntil: drop.undoUntil } : {}), key: `${drop.id}:${kind}:${generation}` }])
    this.purgeOrphans()
    return item
  }

  /** The earlier live receipts and questions of a drop lose their buttons: only the newest one acts. */
  private retire(dropId: string): void {
    const ids = new Set(this.deps.feed.list().filter(i => i.threadId === dropId && i.kind !== 'drop' && i.state === 'live').map(i => i.id))
    if (ids.size) this.deps.feed.update(ids, item => ({ ...item, state: 'done', actions: [] }))
  }
  private nextGeneration(dropId: string): number {
    return this.deps.feed.list().filter(i => i.threadId === dropId && (i.kind === 'receipt' || i.kind === 'question')).length + 1
  }

  // ── Answering a question ───────────────────────────────────────────

  async choose(itemId: string, choiceId: string): Promise<DropAnswer> {
    const item = this.deps.feed.get(itemId)
    if (!item || item.kind !== 'question') throw new DropError('question_not_found', 404)
    return this.locked(item.threadId, async () => {
      const drop = this.mustGet(item.threadId)
      if (drop.state !== 'asking' || item.state !== 'live') return this.answer(drop, true)  // answered already: idempotent
      const choice = drop.choices?.find(c => c.id === choiceId)
      if (!choice) throw new DropError('invalid_choice', 400)
      const generation = this.nextGeneration(drop.id)
      this.retire(drop.id)
      const at = this.now().toISOString()
      this.deps.feed.insert([{ id: feedId(), kind: 'answer', threadId: drop.id, createdAt: at, readAt: at, source: drop.source,
        line: choice.label, links: [], actions: [], state: 'done', key: `${drop.id}:answer:${generation}` }])
      const target = choice.target ? { id: choice.target.id, label: choice.target.label, ...(choice.target.domain ? { domain: choice.target.domain } : {}) } : undefined
      const sessionTarget = choice.dest === 'session' && drop.hint && !target ? { id: drop.hint.sessionId, label: 'the open session' } : target
      return this.file(drop, choice.dest, sessionTarget, { by: 'user' }, drop.kind === 'idea' ? 0 : 1, generation)
    })
  }

  // ── P2: reminder times and actions ──────────────────────────────────

  /**
   * `when:tomorrow_9`, `when:monday_9` or `when:<ISO instant>` on a reminder's receipt: set (or change) its time.
   * Refused for an undone drop, a reminder already done, and a time in the past or over a year out.
   */
  async setReminderTime(itemId: string, choice: string): Promise<DropAnswer> {
    const item = this.deps.feed.get(itemId)
    if (!item || item.kind !== 'receipt') throw new DropError('receipt_not_found', 404)
    return this.locked(item.threadId, async () => {
      const drop = this.mustGet(item.threadId)
      if (drop.state === 'undone' || drop.dest !== 'reminder' || !drop.remind || drop.remind.ackAt) throw new DropError('not_a_live_reminder', 409)
      const nowMs = this.now().getTime()
      const suggested = whenSuggestions(nowMs, drop.remind.tz, this.whenOptions()).find(w => w.id === choice)
      const atMs = suggested ? suggested.at : /^\d{4}-\d{2}-\d{2}T/.test(choice) ? Date.parse(choice) : Number.NaN
      if (!Number.isFinite(atMs) || atMs <= nowMs || atMs - nowMs > WHEN_MAX_AHEAD_MS) throw new DropError('invalid_time', 400)
      const generation = this.nextGeneration(drop.id)
      this.retire(drop.id)
      const saved = this.deps.drops.update(drop.id, d => ({ ...d, remind: { ...d.remind!, at: new Date(atMs).toISOString(), firedAt: null } }))
      const words = receiptWords(saved, 'reminder', undefined, undefined, nowMs, this.whenOptions())
      this.receipt(saved, 'receipt', words.title, words.line, saved.links, words.actions, generation)
      return this.answer(this.deps.drops.get(saved.id)!, false)
    })
  }

  /** Done, Snooze 1 hour or Tomorrow 9 on a fired reminder's ping. The ping's buttons go; a snooze fires again later. */
  reminderAction(itemId: string, action: string): { item: FeedItem; drop: DropView } {
    const item = this.deps.feed.get(itemId)
    const reminder = item?.links.find(l => l.kind === 'reminder')
    if (!item || item.kind !== 'ping' || !reminder) throw new DropError('reminder_not_found', 404)
    if (!REMINDER_ACTIONS.some(a => a.id === action)) throw new DropError('invalid_action', 400)
    const o = this.whenOptions()
    const drop = applyReminderAction(this.deps.drops, reminder.id, action as ReminderAction, this.now().getTime(), { dayMinutes: o.dayMinutes, snoozeMs: o.snoozeMinutes === undefined ? undefined : o.snoozeMinutes * 60_000 })
    if (!drop) throw new DropError('not_a_live_reminder', 409)
    const [done] = this.deps.feed.update(new Set([item.id]), i => ({ ...i, state: 'done', actions: [] }))
    return { item: done, drop: this.view(drop, null) }
  }

  private whenOptions(): { dayMinutes?: number; snoozeMinutes?: number } {
    let s: P2Settings | undefined
    try { s = this.deps.p2Settings?.() } catch { s = undefined }
    return s ? { dayMinutes: timeMinutes(s.reminders.defaultTime), snoozeMinutes: s.reminders.snoozeMinutes } : {}
  }

  /** The two stores, for the P2 runtime (pings, reminders, follow-ups) that writes beside this service. */
  p2Stores(): { drops: DropStore; feed: InboxFeedStore } { return { drops: this.deps.drops, feed: this.deps.feed } }

  // ── Undo and Move ──────────────────────────────────────────────────

  async undo(dropId: string): Promise<DropAnswer> {
    return this.locked(dropId, async () => {
      const drop = this.mustGet(dropId)
      if (drop.state === 'undone') return this.answer(drop, true)
      const generation = this.nextGeneration(drop.id)
      await this.reverse(drop)
      // 6.99.13: Undo takes the drop's files with it. Only after the destination let go, so a refused Undo keeps them.
      const fileIds = (drop.attachments ?? []).map(a => a.id)
      let files: 'none' | 'removed' | 'kept' = 'none'
      if (fileIds.length) {
        try {
          if (!this.deps.attachments) throw new Error('no attachment store')
          await this.deps.attachments.unpin(fileIds, drop.id)
          files = 'removed'
        } catch {
          files = 'kept'
          console.warn(`[drops] ${drop.id} files not removed on undo`)
        }
      }
      const at = this.now().toISOString()
      const saved = this.deps.drops.update(drop.id, d => {
        const next: DropRecord = { ...d, state: 'undone', links: [], undoUntil: null, timeline: [...d.timeline, { at, state: 'undone' }] }
        delete next.hold; delete next.remind; delete next.choices
        if (files === 'removed') delete next.attachments
        return next
      })
      if (files === 'removed') {
        // The chat stops offering files that are gone.
        const withFiles = new Set(this.deps.feed.list().filter(i => i.threadId === drop.id && i.links.some(l => l.kind === 'file')).map(i => i.id))
        if (withFiles.size) this.deps.feed.update(withFiles, i => ({ ...i, links: i.links.filter(l => l.kind !== 'file') }))
      }
      this.retire(drop.id)
      const filesWords = files === 'removed' ? (fileIds.length === 1 ? ' The file is removed.' : ` The ${fileIds.length} files are removed.`)
        : files === 'kept' ? ' COS could not remove the files.' : ''
      this.receipt(saved, 'receipt', 'Undone', undoLine(drop) + filesWords, [], [], generation)
      console.log(`[drops] ${drop.id} undone from=${drop.dest ?? drop.state}${files === 'none' ? '' : ` files=${files}`}`)
      return this.answer(this.deps.drops.get(drop.id)!, false)
    })
  }

  /** Move: Undo, then file where the user picked, with no Jev call. */
  async move(dropId: string, to: { dest: DropDest; target?: DropTarget }): Promise<DropAnswer> {
    if (to.dest === 'ask' || !(DROP_DESTS as readonly string[]).includes(to.dest)) throw new DropError('invalid_move', 400)
    // Checked before anything is undone or written: a target the store would refuse must never leave a write unlinked.
    if (to.target) checkTarget(to.target)
    return this.locked(dropId, async () => {
      const drop = this.mustGet(dropId)
      if (drop.state === 'undone') throw new DropError('drop_undone', 409, 'This drop was undone.')
      if (to.dest === 'session' && !to.target?.id) throw new DropError('invalid_move', 400)
      if (to.dest === 'memory' && cleanDropForJev(drop.text).tripped) throw new DropError('redacted', 409, 'It looks like it holds a password or key, so it stays out of memories.')
      const generation = this.nextGeneration(drop.id)
      if (drop.state !== 'asking') await this.reverse(drop)
      else if (this.now().getTime() > Date.parse(drop.undoUntil ?? '')) throw new DropError('undo_expired', 409, 'Undo and Move last 24 hours.')
      this.retire(drop.id)
      const at = this.now().toISOString()
      const cleared = this.deps.drops.update(drop.id, d => {
        const next: DropRecord = { ...d, links: [], timeline: [...d.timeline, { at, state: d.state, note: 'moved' }] }
        delete next.hold; delete next.remind; delete next.choices
        return next
      })
      return this.file(cleared, to.dest, to.target, { by: 'user' }, cleared.kind === 'idea' ? 0 : 1, generation, drop.dest ?? undefined)
    })
  }

  /** Take back what filing wrote. Refuses (409) past 24 hours, for an answered ask, or when the item was edited. */
  private async reverse(drop: DropRecord): Promise<void> {
    if (drop.state === 'routing') throw new DropError('drop_busy', 409, 'This drop is still being filed.')
    if (drop.state === 'asked') throw new DropError('undo_not_available', 409, 'A question cannot be undone. The answer stays.')
    if (!drop.undoUntil || this.now().getTime() > Date.parse(drop.undoUntil)) throw new DropError('undo_expired', 409, 'Undo and Move last 24 hours.')
    // A sent hold has no undo window left (holdSent clears undoUntil), so the check above already refuses it.
    for (const link of drop.links) {
      // Something that was already there (same words on a card, a duplicate memory, a note already on the thread) is
      // only unlinked: Undo never archives or removes what this drop did not create.
      if (link.created === false) continue
      try {
        if (link.kind === 'card' && drop.dest === 'new_card') {
          const result = await this.deps.writers.archiveCard(link.domain ?? '', link.id, drop.id, drop.text)
          if (result === 'touched') throw new DropError('edited', 409, 'The card was changed since, so Undo leaves it alone.')
        } else if (link.kind === 'thread' && link.sourceId) {
          const result = await this.deps.writers.unsourceThread(link.id, link.sourceId, drop.id)
          if (result === 'touched') throw new DropError('edited', 409, 'The thread note was changed since, so Undo leaves it alone.')
        } else if (link.kind === 'memory') {
          const result = await this.deps.writers.pruneMemory(link.id, drop.id)
          if (result === 'touched') throw new DropError('edited', 409, 'The memory was reviewed since, so Undo leaves it alone.')
        }
      } catch (e) {
        if (e instanceof DropDestinationError) throw new DropError('undo_failed', 503, 'COS could not reach where it went. Try again.')
        throw e
      }
    }
  }

  // ── Session hold, asks ─────────────────────────────────────────────

  /** Control sent a held follow-up through the session's own path; the hold is spent. */
  async holdSent(dropId: string): Promise<DropAnswer> {
    return this.locked(dropId, async () => {
      const drop = this.mustGet(dropId)
      if (drop.state !== 'held' || !drop.hold) throw new DropError('not_held', 409)
      if (drop.hold.sentAt) return this.answer(drop, true)
      const at = this.now().toISOString()
      const saved = this.deps.drops.update(drop.id, d => ({ ...d, state: 'filed', hold: { ...d.hold!, sentAt: at }, undoUntil: null,
        timeline: [...d.timeline, { at, state: 'filed', dest: 'session', note: 'sent' }] }))
      const generation = this.nextGeneration(drop.id)
      this.retire(drop.id)
      this.receipt(saved, 'receipt', `Sent to ${saved.hold!.label}`, 'The session has it now.', saved.links, [A.openSession], generation)
      return this.answer(this.deps.drops.get(drop.id)!, false)
    })
  }

  async linkAsk(dropId: string, clientJobId: string, generation: number): Promise<DropAnswer> {
    if (!DROP_ID.test(clientJobId.toLowerCase()) || !Number.isSafeInteger(generation) || generation < 1) throw new DropError('invalid_ask_link', 400)
    return this.locked(dropId, async () => {
      const drop = this.mustGet(dropId)
      if (drop.dest !== 'ask') throw new DropError('not_a_question', 409)
      if (drop.ask && drop.ask.clientJobId === clientJobId.toLowerCase() && drop.ask.generation === generation) return this.answer(drop, true)
      if (drop.ask?.answeredAt) throw new DropError('already_answered', 409)
      const saved = this.deps.drops.update(drop.id, d => ({ ...d, ask: { clientJobId: clientJobId.toLowerCase(), generation },
        links: [{ kind: 'ask', id: clientJobId.toLowerCase(), label: 'Ask' }] }))
      return this.answer(saved, false)
    })
  }

  /**
   * Post finished answers into the chat, once each (key `<dropId>:followup:answer`). Read on demand by the feed and
   * summary routes; only asks linked within the last six hours are looked up.
   */
  async syncAsks(): Promise<number> {
    if (!this.deps.askLookup) return 0
    let posted = 0
    const cutoff = this.now().getTime() - ASK_WINDOW_MS
    // Only the rows with a pending ask are copied: the summary poll calls this often.
    for (const drop of this.deps.drops.select(d => d.dest === 'ask' && !!d.ask && !d.ask.answeredAt && Date.parse(d.createdAt) >= cutoff)) {
      if (!drop.ask) continue
      let job: AskLookup | undefined
      try { job = await this.deps.askLookup(drop.ask.clientJobId, drop.ask.generation) } catch { continue }
      if (!job || !['completed', 'failed', 'canceled', 'interrupted'].includes(job.status)) continue
      const at = this.now().toISOString()
      const ok = job.status === 'completed' && !!job.response?.trim()
      const line = ok ? short(job.response!, ANSWER_CHARS) : 'The answer did not finish. Open it in Messages to try again.'
      const links: DropLink[] = job.sessionId && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/.test(job.sessionId) ? [{ kind: 'session', id: job.sessionId, label: 'Messages' }] : []
      const before = this.deps.feed.byKey(`${drop.id}:followup:answer`)
      this.deps.feed.insert([{ id: feedId(), kind: 'followup', threadId: drop.id, createdAt: at, readAt: null, source: 'cos',
        title: `Re: ${short(drop.text)}`, line, links, actions: links.length ? [A.openMessages] : [], state: 'live', key: `${drop.id}:followup:answer` }])
      this.deps.drops.update(drop.id, d => ({ ...d, ask: { ...d.ask!, answeredAt: at } }))
      if (!before) posted++
    }
    return posted
  }

  // ── Reading ────────────────────────────────────────────────────────

  get(dropId: string): DropAnswer {
    const drop = this.deps.drops.get(dropId)
    if (!drop) throw new DropError('drop_not_found', 404)
    return this.answer(drop, false)
  }

  /**
   * The pinned row. `unread` clears when the chat is opened (markRead). `waiting` (6.99.10, plan section 12) is what
   * waits on an answer from you, and clears only when it is answered, done or dismissed: every live question COS asked
   * (a router ask), every live item marked `needsReply` (a follow-up that needs a decision, a ping that asks), plus
   * `yourMove`, the Work items in Your move, when the caller could count them. Always a whole number, never negative.
   *
   * 7.0.9 (Miles 11/08: the web rail said 99+ and the pinned row "286 waiting" for things he had already seen): two
   * more fields, so a client can say what each number is. `asked` is the chat's own part of `waiting`, the live
   * questions and needsReply items, which truly wait on a reply in this chat. `yourMove` is the Work part (null when
   * it could not be counted). `waiting` keeps its 6.99.10 meaning for COS Control, which reads it by that name.
   */
  summary(extra: { yourMove?: number | null } = {}): { unread: number; waiting: number; asked: number; archived: number; waitingExpiryDays: number; yourMove: number | null; lastLine: string; lastAt: string | null; version: number } {
    const items = this.deps.feed.list()
    const nowMs = this.now().getTime()
    const unread = items.filter(i => i.readAt === null && (i.kind === 'ping' || i.kind === 'followup' || i.kind === 'question')).length
    // 7.0.9: a question asked WAITING_EXPIRY_DAYS ago or more is in older questions, out of `asked` and so out of the
    // chat part of `waiting`. Work's part of `waiting` (yourMove) is untouched.
    const asked = items.filter(i => isWaiting(i, nowMs)).length
    const archived = items.filter(i => isArchivedQuestion(i, nowMs)).length
    const counted = typeof extra.yourMove === 'number' && Number.isSafeInteger(extra.yourMove) && extra.yourMove >= 0
    const work = counted && (extra.yourMove as number) > 0 ? extra.yourMove as number : 0
    const last = items[items.length - 1]
    return { unread, waiting: asked + work, asked, archived, waitingExpiryDays: WAITING_EXPIRY_DAYS, yourMove: counted ? extra.yourMove as number : null, lastLine: last ? short(pinLine(last), 120) : '', lastAt: last?.createdAt ?? null, version: this.deps.feed.version() }
  }

  /**
   * Dismiss one item that waits on you without answering it (6.99.10): it stops counting toward `waiting` and loses
   * its buttons. Only an item marked `needsReply` can be dismissed; a question is answered by one of its choices
   * (Just a note among them). Idempotent: a second dismiss answers the same.
   */
  dismiss(itemId: string): { unread: number; waiting: number; asked: number; version: number } {
    const item = this.deps.feed.get(itemId)
    if (!item) throw new DropError('feed_item_not_found', 404)
    if (!item.needsReply) throw new DropError('not_dismissable', 409, 'Only something that waits on you can be dismissed.')
    if (item.state === 'live') {
      const at = this.now().toISOString()
      this.deps.feed.update(new Set([item.id]), i => ({ ...i, state: 'done', actions: [], readAt: i.readAt ?? at }))
    }
    const s = this.summary()
    return { unread: s.unread, waiting: s.waiting, asked: s.asked, version: s.version }
  }

  /**
   * 7.0.9: the older questions, newest first: what still asks for a reply but was asked WAITING_EXPIRY_DAYS or more
   * ago. Each answers exactly as in the chat (POST /api/inbox/action), and answering it takes it off this list.
   */
  archive(): { items: Array<FeedItem & { archived: true }>; total: number; waitingExpiryDays: number; version: number } {
    const nowMs = this.now().getTime()
    const all = this.deps.feed.list().filter(i => isArchivedQuestion(i, nowMs)).reverse()
    return { items: all.slice(0, ARCHIVE_LIST_MAX).map(i => ({ ...i, archived: true as const })), total: all.length, waitingExpiryDays: WAITING_EXPIRY_DAYS, version: this.deps.feed.version() }
  }

  /** The chat, oldest first. `after` is an item id: only items after it. 7.0.9: an older question carries `archived: true`. */
  feed(options: { after?: string; limit?: number } = {}): { items: Array<FeedItem & { archived?: true }>; version: number; more: boolean } {
    const items = this.deps.feed.list()
    let start = 0
    if (options.after) {
      const index = items.findIndex(i => i.id === options.after)
      if (index < 0) throw new DropError('feed_item_not_found', 404)
      start = index + 1
    }
    const limit = Math.max(1, Math.min(200, options.limit ?? 100))
    // 7.0.53 G3: a superseded Reply ready is carried by its session's newer item, so it is left out. `after` is still found in
    // the full list, so a client whose last item was superseded pages on from it.
    const rest = items.slice(start).filter(i => i.superseded !== true)
    // Without `after` the newest page; with it, the next page forward.
    const page = options.after ? rest.slice(0, limit) : rest.slice(-limit)
    const nowMs = this.now().getTime()
    return { items: page.map(i => isArchivedQuestion(i, nowMs) ? { ...i, archived: true as const } : i), version: this.deps.feed.version(), more: options.after ? rest.length > limit : rest.length > limit }
  }

  /** The drop a chat item belongs to. */
  threadOf(itemId: string): string {
    const item = this.deps.feed.get(itemId)
    if (!item) throw new DropError('feed_item_not_found', 404)
    return item.threadId
  }

  markRead(through: string): InboxReadResult {
    const items = this.deps.feed.list()
    const index = items.findIndex(i => i.id === through)
    if (index < 0) throw new DropError('feed_item_not_found', 404)
    return this.markItemsRead(items.slice(0, index + 1))
  }

  /** Mark the durable store's current snapshot, including rows outside the displayed pages. */
  markAllRead(): InboxReadResult {
    return this.markItemsRead(this.deps.feed.list())
  }

  private markItemsRead(items: FeedItem[]): InboxReadResult {
    const ids = new Set(items.filter(i => i.readAt === null).map(i => i.id))
    if (ids.size) {
      const at = this.now().toISOString()
      this.deps.feed.update(ids, item => ({ ...item, readAt: at }))
    }
    const s = this.summary()
    // Opening the chat clears unread only: what waits on you stays until it is answered, done or dismissed.
    return { unread: s.unread, waiting: s.waiting, asked: s.asked, version: s.version }
  }

  /** History (plan section 6), P1: words over drop text and link labels, with kind and status filters, newest first. */
  async history(options: { q?: string; kind?: DropKind; status?: HistoryStatus; limit?: number; before?: string } = {}): Promise<{ drops: DropView[]; more: boolean; cardStates: 'read' | 'unavailable' | 'none' }> {
    let rows = this.deps.drops.list().sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    if (options.before) {
      const index = rows.findIndex(r => r.id === options.before)
      if (index < 0) throw new DropError('drop_not_found', 404)
      rows = rows.slice(index + 1)
    }
    if (options.kind) rows = rows.filter(r => r.kind === options.kind)
    if (options.q) {
      const terms = options.q.normalize('NFKC').toLowerCase().split(/\s+/).filter(Boolean)
      rows = rows.filter(r => {
        const hay = [r.text, ...r.links.map(l => l.label), r.hold?.label ?? '', r.file?.displayName ?? '', ...(r.attachments ?? []).map(a => a.name)].join(' ').normalize('NFKC').toLowerCase()
        return terms.every(t => hay.includes(t))
      })
    }
    let cards: Map<string, { workStage: string; checked: boolean }> | null = null
    let cardStates: 'read' | 'unavailable' | 'none' = 'none'
    if (rows.some(r => r.links.some(l => l.kind === 'card'))) {
      try { cards = await this.deps.writers.cardStates(); cardStates = 'read' } catch { cardStates = 'unavailable' }
    }
    let views = rows.map(r => this.view(r, cards))
    if (options.status) views = views.filter(v => v.status === options.status)
    const limit = Math.max(1, Math.min(200, options.limit ?? 50))
    return { drops: views.slice(0, limit), more: views.length > limit, cardStates }
  }

  /**
   * 6.99.16: the drops a COS thread digest carries (lib/cos-thread.ts): created at or after `sinceIso`, newest first,
   * undone ones left out. Reads the store only; never touches Work.
   */
  recentDrops(sinceIso: string, limit: number): Array<Pick<DropRecord, 'text' | 'createdAt' | 'state' | 'dest' | 'links'>> {
    return this.deps.drops.list()
      .filter(r => r.state !== 'undone' && r.createdAt >= sinceIso)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, Math.max(0, limit))
      .map(r => ({ text: r.text, createdAt: r.createdAt, state: r.state, dest: r.dest, links: r.links }))
  }

  /** Releases both stores' writer locks (shutdown and tests). */
  close(): void { this.deps.drops.close(); this.deps.feed.close() }

  // ── Helpers ────────────────────────────────────────────────────────

  private answer(drop: DropRecord, replayed: boolean): DropAnswer {
    const items = this.deps.feed.list().filter(i => i.threadId === drop.id)
    return { drop: this.view(drop, null), items, replayed, ...(drop.dest === 'ask' && !drop.ask ? { next: nextAsk(drop) } : {}) }
  }

  private view(drop: DropRecord, cards: Map<string, { workStage: string; checked: boolean }> | null): DropView {
    return {
      id: drop.id, text: drop.text, source: drop.source, createdAt: drop.createdAt, updatedAt: drop.updatedAt, state: drop.state,
      dest: drop.dest, kind: drop.kind, status: statusOf(drop, cards), links: drop.links, ...(drop.choices ? { choices: drop.choices } : {}),
      route: drop.route, undoUntil: drop.undoUntil,
      canUndo: ['filed', 'held', 'asking'].includes(drop.state) && !!drop.undoUntil && this.now().getTime() <= Date.parse(drop.undoUntil) && !drop.hold?.sentAt,
      ...(drop.hold ? { hold: drop.hold } : {}), ...(drop.remind ? { remind: drop.remind } : {}), ...(drop.file ? { file: drop.file } : {}),
      ...(drop.attachments?.length ? { attachments: drop.attachments } : {}),
    }
  }

  private mustGet(id: string): DropRecord {
    if (!DROP_ID.test(id)) throw new DropError('invalid_drop_id', 400)
    const drop = this.deps.drops.get(id)
    if (!drop) throw new DropError('drop_not_found', 404)
    return drop
  }

  /** One change per drop at a time: a double tap gets 409 instead of two undos. */
  private async locked<T>(id: string, fn: () => Promise<T>): Promise<T> {
    if (this.busy.has(id) || this.inflight.has(id)) throw new DropError('drop_busy', 409, 'This drop is busy. Try again in a moment.')
    this.busy.add(id)
    try { return await fn() } finally { this.busy.delete(id) }
  }

  /** A drop left `routing` by a restart is kept as a note, with a receipt that says so. */
  private recover(): void {
    for (const drop of this.deps.drops.list()) {
      if (drop.state !== 'routing') continue
      const at = this.now().toISOString()
      const saved = this.deps.drops.update(drop.id, d => ({ ...d, state: 'filed', dest: 'note', kind: d.file ? 'file' : 'note',
        route: { by: 'fallback', reason: 'interrupted' }, undoUntil: new Date(Date.parse(at) + DROP_LIMITS.undoMs).toISOString(),
        timeline: [...d.timeline, { at, state: 'filed', dest: 'note', note: 'interrupted' }] }))
      const words = receiptWords(saved, 'note', 'interrupted')
      this.receipt(saved, 'receipt', words.title, words.line, [], words.actions, 1)
    }
  }
}

/** A move or filing target, held to the store's own link rules before any write. */
function checkTarget(target: DropTarget): void {
  try { parseLink({ kind: 'card', id: target.id, label: target.label, ...(target.domain !== undefined ? { domain: target.domain } : {}) }) }
  catch { throw new DropError('invalid_target', 400, 'That destination cannot be used.') }
}

function validateInput(input: DropInput): DropInput {
  if (!input || typeof input !== 'object') throw new DropError('invalid_drop', 400)
  if (typeof input.dropId !== 'string' || !DROP_ID.test(input.dropId)) throw new DropError('invalid_drop_id', 400, 'dropId must be a lowercase UUID v4.')
  // 6.99.13: files, held to the Ask's own rules (media ids, deduplicated, at most five), before the words.
  let attachmentIds: string[] = []
  if (input.attachmentIds !== undefined) {
    const list: unknown = input.attachmentIds
    if (!Array.isArray(list) || list.some(id => typeof id !== 'string' || !ATTACHMENT_ID.test(id))) {
      throw new DropError('invalid_attachment', 400, 'A file was not one this Mac uploaded. Add it again, then Drop.')
    }
    attachmentIds = [...new Set(list as string[])]
    if (attachmentIds.length > DROP_LIMITS.attachments) throw new DropError('too_many_attachments', 400, `Up to ${DROP_LIMITS.attachments} files per drop. Remove one, then Drop.`)
  }
  // A drop is filed by its words, so files alone have nowhere to go: say so instead of guessing.
  if (attachmentIds.length && (typeof input.text !== 'string' || !input.text.trim())) throw new DropError('words_needed', 400, 'Add a few words with the files so COS knows where they go.')
  if (typeof input.text !== 'string') throw new DropError('invalid_text', 400)
  const text = input.text.replace(/\r\n?/g, '\n').trim()
  if (!text || [...text].length > TEXT_MAX || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)) throw new DropError('invalid_text', 400, `Text must be 1 to ${TEXT_MAX} characters.`)
  if (!['mac', 'web', 'g2', 'telegram'].includes(input.source)) throw new DropError('invalid_source', 400)
  const out: DropInput = { dropId: input.dropId, text, source: input.source, ...(attachmentIds.length ? { attachmentIds } : {}) }
  if (input.hint !== undefined) {
    const h = input.hint
    if (!h || typeof h.sessionId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,199}$/.test(h.sessionId)
      || (h.label !== undefined && (typeof h.label !== 'string' || h.label.length > 200 || /[\x00-\x1f\x7f]/.test(h.label)))) throw new DropError('invalid_hint', 400)
    out.hint = { sessionId: h.sessionId, ...(h.label ? { label: h.label } : {}) }
  }
  if (input.file !== undefined) {
    const f = input.file
    if (!f || [f.store, f.key, f.fileID, f.displayName].some(v => typeof v !== 'string' || !v || v.length > 512 || /[\x00-\x1f\x7f]/.test(v))
      || typeof f.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(f.sha256) || f.store.length > 64 || f.fileID.length > 200 || f.displayName.length > 255) throw new DropError('invalid_file', 400)
    out.file = { store: f.store, key: f.key, fileID: f.fileID, sha256: f.sha256, displayName: f.displayName }
  }
  return out
}

/** Kinds are derived, never asked (plan section 2). */
export function kindFor(dest: DropDest, clear: number): DropKind {
  switch (dest) {
    case 'new_card': case 'existing_card': case 'session': return 'task'
    case 'memory': return 'memory'
    case 'reminder': return 'reminder'
    case 'ask': return 'ask'
    default: return clear >= DROP_ROUTER_LIMITS.clear ? 'note' : 'idea'
  }
}

function reading(choice: DropChoice): string {
  switch (choice.dest) {
    case 'new_card': return 'a task for you'
    case 'existing_card': return choice.target ? `an update to ${choice.target.label}` : 'an update to a card'
    case 'thread': return choice.target ? `a note on the ${choice.target.label} thread` : 'a note on a thread'
    case 'memory': return 'something to remember'
    case 'session': return 'a follow-up for the session'
    default: return 'a note'
  }
}

function receiptWords(drop: DropRecord, dest: DropDest, reason?: string, movedFrom?: DropDest, nowMs = Date.now(), when: { dayMinutes?: number } = {}): { title: string; line: string; actions: FeedAction[]; needsReply?: boolean } {
  const card = drop.links.find(l => l.kind === 'card'), thread = drop.links.find(l => l.kind === 'thread')
  const moved = movedFrom ? 'Moved. ' : ''
  switch (dest) {
    case 'new_card': return card?.created === false
      ? { title: `${moved}Already in Work, ${card.label}`, line: 'A card with these words was already there, so this links to it.', actions: [A.openCard, A.undo, A.move] }
      : { title: `${moved}Filed to Work, ${card?.label ?? 'Inbox'}`, line: 'New card in the Inbox.', actions: [A.openCard, A.undo, A.move] }
    case 'existing_card': return { title: `${moved}Added to ${card?.label ?? 'the card'}`, line: 'Linked to that card. No new card.', actions: [A.openCard, A.undo, A.move] }
    case 'thread': return { title: `${moved}Added to the ${thread?.label ?? ''} thread`.replace('the  thread', 'the thread'), line: 'It joins the thread for the next prep. No card.', actions: [A.openThread, A.undo, A.move] }
    case 'memory': return { title: `${moved}Saved to memories`, line: 'It waits in To review until you accept it.', actions: [A.openMemory, A.undo, A.move] }
    case 'session': return { title: `${moved}Held for ${drop.hold?.label ?? 'the session'}`, line: 'Send it to the session when you are ready.', actions: [A.send, A.undo, A.move] }
    case 'reminder': {
      const about = reminderAbout(drop)
      if (drop.remind?.at) return { title: `${moved}Reminder set: ${whenLabel(Date.parse(drop.remind.at), nowMs, drop.remind.tz)}`, line: `I will remind you: ${about}.`, actions: [A.undo, A.move] }
      // No time in his words (plan section 7): ask once, with the two common answers.
      return { title: `${moved}When should I remind you?`, line: `I could not read a time for: ${about}.`, needsReply: true,
        actions: [...whenSuggestions(nowMs, drop.remind?.tz ?? 'UTC', when).map(w => ({ id: `when:${w.id}`, label: w.label })), A.undo, A.move] }
    }
    default: {
      const word = drop.kind === 'idea' ? 'an idea' : drop.kind === 'file' ? 'a file note' : 'a note'
      const why = reason ? NOTE_REASONS[reason] ?? NOTE_REASONS.jev_unavailable : drop.route?.by === 'jev' ? 'Nothing else happens.' : 'Nothing else happens.'
      return { title: `${moved}Kept as ${word}`, line: why, actions: [A.undo, A.move] }
    }
  }
}

function undoLine(drop: DropRecord): string {
  switch (drop.dest) {
    case 'new_card': return 'The Work card is archived. Your words stay here.'
    case 'existing_card': return 'The link to the card is gone. The card is unchanged.'
    case 'thread': return 'The note is off the thread. Your words stay here.'
    case 'memory': return 'The memory is set aside. Your words stay here.'
    case 'session': return 'Nothing goes to the session. Your words stay here.'
    case 'reminder': return 'No reminder. Your words stay here.'
    default: return drop.state === 'asking' ? 'Nothing was filed. Your words stay here.' : 'The note is archived. Your words stay here.'
  }
}

export function statusOf(drop: DropRecord, cards: Map<string, { workStage: string; checked: boolean }> | null): HistoryStatus {
  if (drop.state === 'undone') return 'undone'
  if (drop.state === 'routing' || drop.state === 'asking' || drop.state === 'held') return 'open'
  if (drop.state === 'asked') return drop.ask?.answeredAt ? 'done' : 'in_progress'
  if (drop.dest === 'reminder') return drop.remind?.ackAt ? 'done' : 'open'
  const card = drop.links.find(l => l.kind === 'card')
  if (card) {
    const state = cards?.get(card.id)
    if (!state) return 'open'
    if (state.checked || state.workStage === 'complete') return 'done'
    return state.workStage === 'draft' || state.workStage === 'qa' ? 'in_progress' : 'open'
  }
  if (drop.dest === 'session') return drop.hold?.sentAt ? 'done' : 'open'
  return 'done'
}

const round = (n: number) => Math.round(n * 10_000) / 10_000
export { DropStoreError }
