import type { SessionSource } from '../../shared/session-evidence.js'
import { sourceCallId } from './agent-session-evidence.js'
import { agentSessionOutputImages } from './agent-session-output-images.js'
import { agentSessionRoots, findAgentSessionFile } from './agent-session-store.js'
import { readRecentSessionTurns, type SessionTurn } from './agent-session-turns.js'
import { confirmedFileReadIds } from './cos-thread-job-sources.js'
import type { CosThreadEntryLookup } from './cos-thread.js'
import type { QueryJobSnapshot } from './query-job-types.js'
import { sessionFilesSetting } from './session-files-setting.js'

type Provider = 'claude' | 'codex'
export interface ThreadFilePreviews { provider?: Provider; sessionId?: string; sources: SessionSource[] }
type ReadJob = (id: string, generation: number) => Promise<QueryJobSnapshot | undefined>
type ReadTurns = (provider: Provider, sessionId: string) => Promise<SessionTurn[]>

async function projectedTurns(provider: Provider, sessionId: string): Promise<SessionTurn[]> {
  const file = await findAgentSessionFile(provider, sessionId, agentSessionRoots())
  if (!file) return []
  const context = await agentSessionOutputImages.context(provider, sessionId, file, undefined, { sourcePreviews: true })
  return (await readRecentSessionTurns(provider, file, 40, undefined, context.project)).turns
}

/** The browser supplies a ledger entry and generation. Only the job chooses a transcript.
 * The durable receipt and native receipt must name the same successful tool call. Raw
 * paths, model prose and display filenames are never used as lookup keys. */
export async function threadFilePreviews(entry: CosThreadEntryLookup, generation: number, readJob: ReadJob,
  readTurns: ReadTurns = projectedTurns, enabled = () => sessionFilesSetting.read().enabled): Promise<ThreadFilePreviews> {
  const empty = { sources: [] }
  if (!enabled()) return empty
  const job = await readJob(entry.clientId, generation)
  if (!job || job.status !== 'completed' || job.clientJobId !== entry.clientId || job.generation !== generation ||
      job.sessionId !== entry.sessionId || (job.provider !== 'claude' && job.provider !== 'codex')) return empty
  const sessionId = job.provider === 'claude' ? job.cliSessionId : job.codexThreadId
  if (!sessionId || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(sessionId)) return empty
  const ids = confirmedFileReadIds(job.trail)
  // Some providers use ordinal call IDs which can repeat across turns. Those
  // cannot bind a durable job to one native file operation.
  const uniqueId = job.provider === 'claude' ? /^toolu_[A-Za-z0-9_-]{16,90}$/ : /^call_[A-Za-z0-9_-]{16,90}$/
  if (![...ids].some(id => uniqueId.test(id))) return empty
  const turns = await readTurns(job.provider, sessionId)
  const matches = new Map<string, SessionSource | null>()
  for (const turn of turns) {
    if (turn.role !== 'assistant') continue
    for (const source of turn.sources ?? []) {
      const id = sourceCallId(source)
      if (!id || !ids.has(id) || !uniqueId.test(id) || source.kind !== 'file') continue
      matches.set(id, matches.has(id) ? null : source)
    }
  }
  const sources = [...matches.values()]
    .filter((s): s is Extract<SessionSource, { kind: 'file' }> => s?.kind === 'file' && s.preview?.state === 'available')
    .slice(0, 8)
  return sources.length && enabled() ? { provider: job.provider, sessionId, sources } : empty
}
