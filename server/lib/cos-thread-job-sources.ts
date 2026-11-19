import type { JobTrailDraft } from './job-trail.js'

/** Match a successful result to exactly one earlier call in this job generation.
 * Keep only category labels. A journal's target, query and output stay private.
 * The trail is bounded and can begin mid-call, so unpaired outcomes are ignored. */
export function confirmedThreadSourceKinds(trail: readonly JobTrailDraft[] = []): ('file' | 'search')[] {
  const calls = new Map<string, { kind?: 'file' | 'search'; ok?: boolean; ambiguous?: boolean }>()
  for (const entry of trail) {
    if (entry.kind === 'tool' && entry.call) {
      if (calls.has(entry.call)) calls.set(entry.call, { ambiguous: true })
      else calls.set(entry.call, { kind: entry.verb === 'read' ? 'file' : entry.verb === 'search' ? 'search' : undefined })
    } else if (entry.kind === 'status' && entry.tool_outcome?.call) {
      const call = calls.get(entry.tool_outcome.call)
      if (call && call.ok === undefined) call.ok = entry.tool_outcome.ok
      else calls.set(entry.tool_outcome.call, { ambiguous: true })
    }
  }
  const kinds = new Set<'file' | 'search'>()
  for (const call of calls.values()) {
    if (call.kind && call.ok === true && !call.ambiguous) kinds.add(call.kind)
  }
  return [...kinds]
}
