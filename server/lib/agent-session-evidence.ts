import { realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { SessionResultCard, SessionSource } from '../../shared/session-evidence.js'
import { redactSecretText } from './activity-preview.js'
import { DATA_DIR } from './data-dir.js'
import type { AgentProvider } from './agent-session-store.js'
import type { SessionTurn, SessionTurnProjection } from './agent-session-turns.js'
import { isDeniedSecretPathName } from './secret-path-guard.js'

export const SESSION_SOURCES_PER_REPLY = 8
const MAX_PENDING_CALLS = 64
const PRIVATE_PROFILE = process.env.COS_PROFILE_PATH ? resolve(process.env.COS_PROFILE_PATH) : undefined
const LOCAL_SEARCH: SessionSource = { kind: 'search', label: 'File search' }
const WEB_SEARCH: SessionSource = { kind: 'search', label: 'Web search' }
const WEB_PAGE: SessionSource = { kind: 'web', label: 'Web page' }
const MEETING_SEARCH: SessionSource = { kind: 'search', label: 'Granola meeting search' }
const MEETING_NOTES: SessionSource = { kind: 'meeting', label: 'Granola meeting notes' }
const MEETING_TRANSCRIPT: SessionSource = { kind: 'meeting', label: 'Granola transcript' }
const UNCONFIRMED_STATUS = new Set(['failed', 'declined', 'cancelled', 'aborted', 'incomplete', 'in_progress', 'pending', 'started', 'searching', 'queued'])

type RecordValue = Record<string, unknown>
type FileLabel = { key: string; label: string }
type PendingCall = { name: string; file?: FileLabel; cwd?: string; meeting?: SessionSource }
type SourceEvidence = { source: SessionSource; file?: FileLabel }

const callIds = new WeakMap<SessionSource, string>()
/** The native tool call that confirmed this source, available only before wire projection. */
export function sourceCallId(source: SessionSource): string | undefined { return callIds.get(source) }

function object(value: unknown): RecordValue | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined
}

function identifier(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,160}$/.test(value) ? value : undefined
}

function blocks(value: unknown): RecordValue[] {
  return Array.isArray(value) ? value.map(object).filter((block): block is RecordValue => block !== undefined) : []
}

function meetingSource(name: unknown): SessionSource | undefined {
  switch (name) {
    case 'get_meetings': return MEETING_NOTES
    case 'get_meeting_transcript': return MEETING_TRANSCRIPT
    case 'search_meetings':
    case 'search_transcripts':
    case 'query_granola_meetings': return MEETING_SEARCH
    default: return undefined
  }
}

function validCwd(value: unknown): string | undefined {
  return typeof value === 'string' && value.length <= 4096 && isAbsolute(value) ? value : undefined
}

function protectedForms(path: string): string[] {
  try { return [path.toLowerCase(), realpathSync(path).toLowerCase()] } catch { return [path.toLowerCase()] }
}

const privateDataRoots = protectedForms(DATA_DIR)
const privateProfilePaths = PRIVATE_PROFILE ? protectedForms(PRIVATE_PROFILE) : []

/** Keep runtime state and profiles private, including when an allowed path resolves to them. */
export function isPrivateSessionSourcePath(path: string): boolean {
  if (!isAbsolute(path)) return false
  const target = resolve(path).toLowerCase()
  if (target.split(sep).some(part => part.startsWith('.')) || privateProfilePaths.includes(target)) return true
  return privateDataRoots.some(root => {
    const fromDataDir = relative(root, target)
    return fromDataDir === '' || (fromDataDir !== '..' && !fromDataDir.startsWith(`..${sep}`) && !isAbsolute(fromDataDir))
  })
}

/** Use only a short basename from a typed local path. Hidden components and recognizable credentials stay private. */
function fileLabel(value: unknown, cwd?: string): FileLabel | undefined {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[:?%#@\x00-\x1f\x7f]/.test(value)) return undefined
  if (/^[\\/]{2}|[\\/]$/.test(value)) return undefined
  const path = value.replace(/^\.[\\/]/, '')
  const parts = path.split(/[\\/]/).filter(Boolean)
  if (parts.some(part => part.startsWith('.'))) return undefined
  if (cwd?.split(/[\\/]/).some(part => part.startsWith('.')) && !isAbsolute(path)) return undefined
  const key = cwd && !isAbsolute(path) ? resolve(cwd, path) : path
  if (isDeniedSecretPathName(key) || isPrivateSessionSourcePath(key)) return undefined
  const name = parts.at(-1)
  if (!name || !/^[\p{L}\p{N}][\p{L}\p{N} _().-]{0,95}$/u.test(name) || /[. ]$/.test(name)) return undefined
  const normalizedName = name.normalize('NFKC')
  if (redactSecretText(normalizedName) !== normalizedName) return undefined
  if (/(^|[ _.\-])(?:secrets?|credentials?|passwords?|tokens?|api[-_ ]?keys?|cos[-_]profile)(?=$|[ _.\-])|[A-Za-z\d]{32,}/i.test(normalizedName)) return undefined
  return { key, label: name }
}

/** Codex ImageView records may carry a local file URI. Decode its path without normalizing traversal. */
export function imageViewLabel(value: unknown, cwd?: string): FileLabel | undefined {
  if (typeof value !== 'string' || !value.startsWith('file:///')) return fileLabel(value, cwd)
  if (value.length > 4096 || /[?#\\]/.test(value)) return undefined
  try { return fileLabel(decodeURI(value.slice('file://'.length))) } catch { return undefined }
}

function explicitError(result: RecordValue): boolean {
  return result.is_error === true || result.isError === true || result.success === false || result.interrupted === true
    || result.error != null || (typeof result.status === 'string' && UNCONFIRMED_STATUS.has(result.status))
}

function claudeCall(block: RecordValue, cwd?: string): PendingCall | undefined {
  const name = block.name
  if (typeof name !== 'string') return undefined
  if (['Grep', 'Glob', 'WebFetch', 'WebSearch'].includes(name)) return { name }
  if (name.startsWith('mcp__granola__')) {
    const meeting = meetingSource(name.slice('mcp__granola__'.length))
    return meeting ? { name, meeting } : undefined
  }
  if (name !== 'Read' && name !== 'Write' && name !== 'Edit' && name !== 'MultiEdit') return undefined
  const file = fileLabel(object(block.input)?.file_path, cwd)
  return file ? { name, file, cwd } : undefined
}

function claudeSucceeded(call: PendingCall, block: RecordValue, result: RecordValue | undefined): boolean {
  if (explicitError(block) || (result && explicitError(result))) return false
  if (call.meeting) return (result?.isError === false && blocks(result.content).length > 0) || (block.is_error === false && blocks(block.content).some(part => part.type === 'text'))
  if (!result) return false
  switch (call.name) {
    case 'Read': return typeof result.type === 'string' && ['text', 'image', 'notebook', 'pdf', 'parts'].includes(result.type)
      && object(result.file) !== undefined && (object(result.file)?.filePath == null || fileLabel(object(result.file)?.filePath, call.cwd)?.key === call.file?.key)
    case 'Write': return (result.type === 'create' || result.type === 'update') && fileLabel(result.filePath, call.cwd)?.key === call.file?.key
    case 'Edit':
    case 'MultiEdit': return Array.isArray(result.structuredPatch) && result.structuredPatch.length > 0 && fileLabel(result.filePath, call.cwd)?.key === call.file?.key
    case 'Grep':
    case 'Glob': return Array.isArray(result.filenames) || typeof result.numMatches === 'number' || typeof result.numLines === 'number'
    case 'WebFetch': return typeof result.code === 'number' && result.code >= 200 && result.code < 300
    case 'WebSearch': return Array.isArray(result.results) && typeof result.searchCount === 'number' && result.searchCount > 0
    default: return false
  }
}

/** Project successful actions forward to the reply that can see their results. Each scan owns its state. */
export function createSessionEvidenceProjection(provider: AgentProvider, partialStart: boolean, sourcePreview?: SessionTurnProjection['sourcePreview']) {
  const calls = new Map<string, PendingCall>()
  const completed = new Map<string, SessionSource | undefined>()
  const sources: SourceEvidence[] = []
  let written: FileLabel | undefined
  let multipleWrites = false
  let codexTurn: string | undefined
  let codexEnded = false
  let codexCwd: string | undefined
  // The first reply in a clipped window may have started before we could verify its boundary.
  let grounded = !partialStart

  function resetEvidence(): void {
    calls.clear()
    sources.length = 0
    written = undefined
    multipleWrites = false
  }

  function addSource(source: SessionSource, file?: FileLabel, callId?: string): void {
    if (sources.length >= SESSION_SOURCES_PER_REPLY) return
    const present = sources.some(entry => file
      ? entry.file?.key === file.key
      : entry.source.kind === source.kind && entry.source.label === source.label)
    if (present) return
    if (callId) {
      callIds.set(source, callId)
      completed.set(callId, source)
    }
    sources.push({ source, file })
  }

  function addFile(file: FileLabel, write = false, callId?: string): void {
    if (!write) {
      addSource({ kind: 'file', label: file.label }, file, callId)
    } else {
      multipleWrites ||= written !== undefined && written.key !== file.key
      written = file
    }
  }

  /** A provider can log the same completion twice. Keep recent IDs across replies. */
  function repeatedCompletion(id: string | undefined): boolean {
    if (!id) return false
    if (completed.has(id)) {
      // A repeated native ID cannot uniquely identify a source in a durable Messages job.
      const first = completed.get(id)
      if (first) callIds.delete(first)
      return true
    }
    completed.set(id, undefined)
    if (completed.size > MAX_PENDING_CALLS) {
      const oldest = completed.keys().next().value
      if (oldest !== undefined) completed.delete(oldest)
    }
    return false
  }

  function recordCall(id: string | undefined, call: PendingCall | undefined): void {
    if (!id || !call) return
    if (calls.has(id)) {
      calls.delete(id)
      repeatedCompletion(id)
    } else if (calls.size < MAX_PENDING_CALLS) calls.set(id, call)
  }

  function takeCall(id: string | undefined): PendingCall | undefined {
    if (!id) return undefined
    const call = calls.get(id)
    calls.delete(id)
    return call
  }

  function applyClaude(row: RecordValue): boolean {
    const compacted = row.isCompactSummary === true || row.type === 'compact_boundary' || (row.type === 'system' && row.subtype === 'compact_boundary')
    if (compacted) resetEvidence()
    if (row.isMeta === true || compacted) return false
    const message = object(row.message)
    if (row.type === 'user' && typeof message?.content === 'string' && /^\s*\[Request interrupted by user/i.test(message.content)) resetEvidence()
    const content = blocks(message?.content)
    if (row.type === 'assistant') {
      const uses = content.filter(block => block.type === 'tool_use')
      for (const block of uses) recordCall(identifier(block.id), claudeCall(block, validCwd(row.cwd)))
      return uses.length > 0 || message?.stop_reason === 'tool_use'
    }
    if (row.type !== 'user') return false
    const results = content.filter(block => block.type === 'tool_result')
    if (!results.length && content.some(block => block.type === 'image')) {
      resetEvidence()
      grounded = true
    }
    if (content.some(block => block.type === 'text' && typeof block.text === 'string' && /^\s*\[Request interrupted by user/i.test(block.text))) resetEvidence()
    for (const block of results) {
      const id = identifier(block.tool_use_id)
      const call = takeCall(id)
      // The row's metadata describes one result. Only that result may use it as confirmation.
      const result = results.length === 1 ? object(row.toolUseResult ?? row.tool_use_result) : undefined
      if (!call || repeatedCompletion(id) || !claudeSucceeded(call, block, result)) continue
      if (call.file) addFile(call.file, call.name !== 'Read', id)
      else if (call.name === 'WebFetch') addSource(WEB_PAGE)
      else if (call.name === 'WebSearch') addSource(WEB_SEARCH)
      else if (call.meeting) addSource(call.meeting)
      else addSource(LOCAL_SEARCH)
    }
    return false
  }

  function applyPatch(changes: RecordValue | undefined): void {
    if (!changes) return
    for (const [path, raw] of Object.entries(changes)) {
      const change = object(raw)
      if (change?.type !== 'add' && change?.type !== 'update') continue
      const file = fileLabel(change.move_path ?? path, codexCwd)
      if (file && (!change.move_path || fileLabel(path, codexCwd))) addFile(file, true)
    }
  }

  function applyCodexEvent(payload: RecordValue): void {
    const { type } = payload
    const turnId = identifier(payload.turn_id)
    if (type === 'task_started' || type === 'turn_started') {
      resetEvidence()
      codexTurn = turnId
      codexEnded = false
      grounded = true
      return
    }
    if (turnId && codexTurn && turnId !== codexTurn) return
    if (type === 'context_compacted') resetEvidence()
    if (type === 'task_complete' || type === 'turn_complete' || type === 'turn_aborted') {
      resetEvidence()
      codexTurn = undefined
      codexEnded = true
      return
    }
    if (codexEnded) return
    if (type === 'patch_apply_end' && payload.success === true && !explicitError(payload)) {
      const changes = object(payload.changes)
      if (changes && Object.keys(changes).length > 0 && !repeatedCompletion(identifier(payload.call_id))) applyPatch(changes)
    }
    if (type !== 'item_completed') return
    const item = object(payload.item)
    if (!item || explicitError(item)) return
    if (item.type === 'ContextCompaction') resetEvidence()
    if (item.type === 'FileChange' && item.status === 'completed') {
      const changes = object(item.changes)
      if (changes && Object.keys(changes).length > 0 && !repeatedCompletion(identifier(item.id))) applyPatch(changes)
    }
    if (item.type === 'ImageView') {
      const file = imageViewLabel(item.path, codexCwd)
      const id = identifier(item.id)
      if (file && !repeatedCompletion(id)) addFile(file, false, id)
    }
    if (item.type === 'McpToolCall' && item.server === 'granola' && item.status === 'completed') {
      const source = meetingSource(item.tool)
      const result = object(item.result)
      if (source && result && !explicitError(result) && blocks(result.content).length > 0 && !repeatedCompletion(identifier(item.id))) addSource(source)
    }
  }

  function applyCodex(row: RecordValue): boolean {
    if (row.type === 'compacted') resetEvidence()
    const payload = object(row.payload)
    if (!payload) return false
    if (row.type === 'session_meta' || row.type === 'turn_context') codexCwd = validCwd(payload.cwd) ?? codexCwd
    if (row.type === 'event_msg') {
      applyCodexEvent(payload)
      return false
    }
    if (row.type !== 'response_item' || codexEnded) return false
    if (payload.type === 'message' && payload.role === 'user' && blocks(payload.content).some(block => block.type === 'input_image')) {
      resetEvidence()
      grounded = true
    }
    const id = identifier(payload.call_id)
    if (payload.type === 'function_call' && payload.name === 'view_image' && typeof payload.arguments === 'string' && payload.arguments.length < 8192) {
      let args: unknown
      try { args = JSON.parse(payload.arguments) } catch { return false }
      const file = fileLabel(object(args)?.path, codexCwd)
      if (file) recordCall(id, { name: 'view_image', file })
    }
    if (payload.type === 'function_call_output') {
      const call = takeCall(id)
      const output = object(payload.output)
      if (call?.file && !repeatedCompletion(id) && !explicitError(payload) && (!output || !explicitError(output)) &&
          (payload.success === true || output?.success === true || blocks(payload.output).some(part => part.type === 'input_image' && typeof part.image_url === 'string' && part.image_url.startsWith('data:image/')))) addFile(call.file, false, id)
    }
    if (payload.type === 'web_search_call' && payload.status === 'completed' && !explicitError(payload)) {
      if (repeatedCompletion(identifier(payload.id))) return false
      const action = object(payload.action)
      if (action?.type === 'search') addSource(WEB_SEARCH)
      else if (action?.type === 'open_page' || action?.type === 'find_in_page') addSource(WEB_PAGE)
    }
    return payload.type === 'message' && payload.phase === 'commentary'
  }

  return (row: RecordValue, turn: SessionTurn | null): SessionTurn | null => {
    if (provider === 'cursor' || row.isSidechain === true) return turn
    if (turn?.role === 'user') {
      resetEvidence()
      codexEnded = false
      grounded = true
      return turn
    }
    const commentary = provider === 'claude' ? applyClaude(row) : applyCodex(row)
    if (turn?.role !== 'assistant' || commentary) return turn
    if (!grounded) {
      resetEvidence()
      return turn
    }
    const resultCard: SessionResultCard | undefined = written && !multipleWrites ? { kind: 'file', title: 'File written', label: written.label } : undefined
    const displaySources = sources.map(({ source, file }, ordinal) => {
      if (sourcePreview && source.kind === 'file' && file && isAbsolute(file.key) && !file.key.includes('\\')) {
        const preview = sourcePreview(row, file.key, source.label, ordinal)
        if (preview) source.preview = preview
      }
      return source
    })
    const reply = {
      ...turn,
      ...(displaySources.length ? { sources: displaySources } : {}),
      ...(resultCard ? { resultCard } : {}),
    }
    resetEvidence()
    return reply
  }
}
