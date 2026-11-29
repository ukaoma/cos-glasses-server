/**
 * 7.0.110 (Miles's pick 9A, 2026-11-29): a Messages row is titled with the name of the session that answered it, when
 * that session has a name, instead of the ask. The ask of a turn COS Control started is often the harness's own prompt
 * about him in the third person ("The user clicked Consolidate meetings ..."); the session it ran in already has a
 * name he knows ("Consolidate meetings"), the one COS gave it with `claude --name`, or one he gave it in COS.
 *
 * Where the name comes from, in order:
 *  1. His rename in COS (the session organizer's title, the Sessions list's title_override), for the provider session
 *     the turn's job ran in.
 *  2. The name the job gave its session (QueryJobRequest.sessionName), unless that "name" is only the ask's own
 *     opening words (Control names a continued session after its first line): then it names nothing new.
 * Nothing else: no first prompt, no id. A row with no name keeps its old title, which the client draws.
 *
 * The turn is matched to its job by the exchange's own clientJobId and generation, through a source the job runtime
 * registers (query-job-runtime.ts), so this module, and the sessions route that calls it, import no job store: a test
 * or a build with durable jobs off simply has no source and no names. Jobs are retained a week, so an older turn has
 * no name either. Lookups are cached per job generation, and the whole pass is bounded in time: a slow journal read
 * never holds Messages back (the lookups finish in the background and the next read has them).
 */
import { flattenDisplayText } from './query-job-types.js'
import { organizerKey, sessionOrganizer } from './session-organizer.js'

export type MessageSessionProvider = 'claude' | 'codex' | 'cursor'

/** What a job knows about the session a turn ran in. Any field may be missing. */
export interface MessageSessionLink {
  provider?: MessageSessionProvider
  /** The provider's own session id (Claude's CLI id, Codex's thread id, Cursor's chat id). */
  sessionId?: string
  /** The name the job gave the session (QueryJobRequest.sessionName). */
  name?: string
  /** True once the job is finished: its link never changes again, so it may be cached. */
  final?: boolean
}

/**
 * A job's session link from its snapshot and request (the store's own fields: `provider`, `cliSessionId`,
 * `codexThreadId`, `status`, and the request's `sessionName`). A Claude linkage may carry no provider (its bridge never
 * named one) and reads as Claude. Ollama and unknown providers name no session.
 */
export function messageSessionLinkFromJob(
  snapshot: { provider?: string; cliSessionId?: string; codexThreadId?: string; status?: string } | null | undefined,
  request: { sessionName?: string } | null | undefined,
  final: boolean,
): MessageSessionLink | null {
  if (!snapshot) return null
  const p = snapshot.provider
  const provider: MessageSessionProvider | undefined = p === 'codex' || p === 'cursor' || p === 'claude' ? p
    : !p && snapshot.cliSessionId ? 'claude' : undefined
  const sessionId = provider === 'codex' ? snapshot.codexThreadId : provider ? snapshot.cliSessionId : undefined
  return {
    ...(provider ? { provider } : {}),
    ...(typeof sessionId === 'string' && sessionId ? { sessionId } : {}),
    ...(typeof request?.sessionName === 'string' && request.sessionName ? { name: request.sessionName } : {}),
    final,
  }
}

export type MessageSessionLinkSource =(clientJobId: string, generation: number) => Promise<MessageSessionLink | null>

let source: MessageSessionLinkSource | null = null
/** The job runtime's lookup; null clears it. Returns an undo. */
export function registerMessageSessionLinkSource(fn: MessageSessionLinkSource | null): () => void {
  source = fn
  cache.clear()
  return () => { if (source === fn) { source = null; cache.clear() } }
}

const CACHE_MAX = 1000
const cache = new Map<string, MessageSessionLink | null>()
const inflight = new Map<string, Promise<MessageSessionLink | null>>()
function remember(key: string, link: MessageSessionLink | null): void {
  cache.delete(key)
  cache.set(key, link)
  if (cache.size > CACHE_MAX) cache.delete(cache.keys().next().value as string)
}
async function linkFor(clientJobId: string, generation: number): Promise<MessageSessionLink | null> {
  const key = clientJobId.toLowerCase() + ':' + generation
  if (cache.has(key)) return cache.get(key) ?? null
  const running = inflight.get(key)
  if (running) return running
  const fn = source
  if (!fn) return null
  const p = fn(clientJobId, generation).then(link => {
    // A job not found, or finished, is settled; a running one may still learn its session id.
    if (!link || link.final) remember(key, link ?? null)
    return link ?? null
  }, () => null).finally(() => { inflight.delete(key) })
  inflight.set(key, p)
  return p
}

const ID_LIKE = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8,})$/i
function fold(s: string): string { return flattenDisplayText(s).toLocaleLowerCase().replace(/[.…]+$/, '').trim() }

/**
 * The name a turn's session goes by, or '' when it has none. `query` is the turn's ask: a name that is only its
 * opening words is not a name. A raw id is never a name.
 */
export function sessionNameFor(link: MessageSessionLink | null, query: string, renamed?: string): string {
  const rename = flattenDisplayText(String(renamed ?? '')).trim()
  if (rename && !ID_LIKE.test(rename)) return rename
  const name = flattenDisplayText(String(link?.name ?? '')).trim()
  if (!name || ID_LIKE.test(name)) return ''
  const n = fold(name), q = fold(String(query ?? ''))
  if (n && q.startsWith(n)) return ''
  return name
}

function renameFor(link: MessageSessionLink | null): string {
  if (!link?.provider || !link.sessionId) return ''
  try {
    const fields = sessionOrganizer().fieldsForAny([organizerKey(link.provider, link.sessionId)])
    return typeof fields.title_override === 'string' ? fields.title_override : ''
  } catch {
    return ''
  }
}

export interface NameableMessage {
  query: string
  clientJobId?: string
  generation?: number
}

/** The default wait for the whole pass; past it, rows go out unnamed this time. */
export const SESSION_NAME_BUDGET_MS = 400

/**
 * Each message's session name, in order ('' for none). Never throws, and answers within `budgetMs` whatever the
 * lookups do.
 */
export async function messageSessionNames(messages: readonly NameableMessage[], budgetMs = SESSION_NAME_BUDGET_MS): Promise<string[]> {
  const blank = messages.map(() => '')
  if (!source || messages.length === 0) return blank
  const all = Promise.all(messages.map(async m => {
    const job = typeof m.clientJobId === 'string' ? m.clientJobId.trim() : ''
    if (!job || !Number.isInteger(m.generation)) return ''
    const link = await linkFor(job, m.generation as number)
    return sessionNameFor(link, m.query, renameFor(link))
  }))
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<string[]>(resolve => { timer = setTimeout(() => resolve(blank), Math.max(0, budgetMs)) })
  try {
    return await Promise.race([all.catch(() => blank), late])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

/** Tests only. */
export function __resetMessageSessionNamesForTests(): void { source = null; cache.clear(); inflight.clear() }
