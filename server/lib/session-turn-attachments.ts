import { uploadIdInReceipt, receiptLines, type fileReceipt, fileReceiptName, TURN_ATTACHMENTS_HEADING } from './turn-file-receipt.js'
// Files with a turn into a Claude or Codex session on this Mac (Miles, 2026-11-07: "Sometimes I need to pass context
// via a screenshot, photo or file").
//
// A session turn is words on the provider's stdin: there is no attachment slot in `claude -p --resume` or
// `codex exec resume`, and both agents read local files with their own tools. So a turn carries `attachmentIds`
// (media-store ids from the same POST /api/media and /api/media/file every web upload uses), and the SERVER writes
// where each file is on this Mac under the words. The browser never sees a path: the ids are opaque, and the block is
// added on the Mac, at the turns route, right before delivery.
//
// What this is not: a second upload path, or a way to read any file. An id resolves only through the media store's own
// lifecycle check (resolveUsable: deleted, expired and reserved-by-another all refuse), and the path is the store's own.
//
// Absent `attachmentIds` is the old turn, byte for byte: nothing is resolved and the prompt is untouched.

import {
  MAX_ATTACHMENTS_PER_PROMPT,
  isValidMediaId,
  mediaCategoryOf,
  type MediaAttachmentRef,
} from '../../shared/media-attachment.js'
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { getMediaStore, MediaStoreError } from './media-store.js'
import { getTurnFileStore } from './turn-file-store.js'

/** What the turns route needs from the media store. The real store satisfies it; tests pass a fake. */
export interface TurnAttachmentStore {
  resolveUsable(id: string, clientQueueItemId?: string): { record: { ref: MediaAttachmentRef; videoCompression?: { originalBytes: number } }; path: string }
  /** Moves staged media out of the 4 hour unsubmitted TTL, so a file the session may read again later stays. */
  associate(ids: string[], target: { runId?: string }): Promise<void>
  /**
   * 6.99.29 (queue seal): the content identity this id is sealed to, a SHA-256. The real store answers the hash
   * of the bytes as ingested (a video's x265 pass never changes it, QA 6.99.29); optional, and absent, the file at
   * `resolveUsable(id).path` is hashed. Tests pass a fake.
   */
  contentSha256?(id: string): Promise<string>
}

/**
 * The store a turn reads by default: the media store first, then (6.99.27) the turn files a session upload kept when
 * the media store could not read their format (lib/turn-file-store.ts). An id lives in at most one of them.
 */
export function defaultTurnAttachmentStore(): TurnAttachmentStore {
  const media = getMediaStore(), files = getTurnFileStore()
  return {
    resolveUsable(id) {
      try {
        return media.resolveUsable(id)
      } catch (error) {
        if (error instanceof MediaStoreError && error.code === 'media_not_found' && files.has(id)) return files.resolveUsable(id)
        throw error
      }
    },
    async associate(ids, target) {
      const mine = ids.filter(id => files.has(id))
      const rest = ids.filter(id => !mine.includes(id))
      if (rest.length) await media.associate(rest, target)
      if (mine.length) await files.associate(mine, target)
    },
    // QA 6.99.29: a media id seals to its ORIGINAL content hash, which the x265 pass that rewrites a parked video
    // under the same id never changes; a turn file is never compressed, so the hash of its bytes is its identity.
    async contentSha256(id) {
      try {
        return await media.contentIdentitySha256(id)
      } catch (error) {
        if (error instanceof MediaStoreError && error.code === 'media_not_found' && files.has(id)) return sha256OfPath(files.resolveUsable(id).path)
        throw error
      }
    },
  }
}

export type TurnAttachmentIds = { ok: true; ids: string[] } | { ok: false }

/**
 * The body's `attachmentIds`. Absent (or null) is no files. Anything else must be an array of within the shared limit of valid,
 * distinct media ids; an extra id, a bad id or a duplicate refuses the whole turn rather than dropping a file in silence
 * (query-attachments.ts holds the same rule for Asks).
 */
export function parseTurnAttachmentIds(raw: unknown): TurnAttachmentIds {
  if (raw === undefined || raw === null) return { ok: true, ids: [] }
  if (!Array.isArray(raw) || raw.length > MAX_ATTACHMENTS_PER_PROMPT) return { ok: false }
  const ids: string[] = []
  for (const id of raw) {
    if (!isValidMediaId(id) || ids.includes(id)) return { ok: false }
    ids.push(id)
  }
  return { ok: true, ids }
}

/** The heading the agent reads. Stable, so a transcript can be matched against what was sent. */
// QA 6.99.27 (Skeptic W1): the second line tells the agent that what follows is quoted data. A name is whatever the
// person (or whoever sent them the file) called it, so it can read like an instruction.
export { TURN_ATTACHMENTS_HEADING } from './turn-file-receipt.js'

/** Characters that reorder how text is SHOWN without changing what it is (bidi embeddings, overrides, isolates, marks). */
// eslint-disable-next-line no-misleading-character-class
export const BIDI_CONTROLS = /[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

function oneLine(s: string, max: number): string {
  // A filename is the user's, never the prompt's structure: no line breaks, no control characters, and (QA 6.99.27)
  // no bidi controls, which can make a name read as something other than what it is.
  // eslint-disable-next-line no-control-regex
  const flat = s.replace(BIDI_CONTROLS, '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}

/**
 * A JSON string: quotes and backslashes escaped, so neither the name nor the path can close its quote and carry on as
 * prompt text. A path is never altered (the agent must open exactly it), so a bidi control or a line separator in one
 * is written as its \\u escape, which is still the same JSON string.
 */
function quoted(s: string): string {
  return JSON.stringify(s).replace(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069\u2028\u2029]/g, c => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`)
}

function sizeWords(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) return ''
  if (bytes >= 1_048_576) return `${(bytes / 1_048_576).toFixed(bytes >= 10_485_760 ? 0 : 1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

/** One line per file: what it is, its name, and where it is. */
export function turnAttachmentLine(ref: MediaAttachmentRef, path: string): string {
  // A turn file (lib/turn-file-store.ts) carries category 'file' and the type the browser declared: a photo sent as it
  // was taken (a HEIC, a full-size PNG) is still called a photo.
  const category = mediaCategoryOf(ref) as string
  const mime = String(ref.mime)
  const what = category === 'image' || /^image\//.test(mime) ? 'Photo' : category === 'video' || /^video\//.test(mime) ? 'Video' : 'File'
  const name = oneLine(ref.label ?? '', 120)
  const facts = [ref.mime, category === 'image' && ref.width && ref.height ? `${ref.width}x${ref.height}` : '', sizeWords(ref.bytes)].filter(Boolean).join(', ')
  return `- ${what}${name ? ` ${quoted(name)}` : ''}${facts ? ` (${facts})` : ''}: ${quoted(path)}`
}

// A video may have been compressed after delivery. Both sizes below are from its store record.
export function matchesTurnAttachmentLine(line: string, { record, path }: ReturnType<TurnAttachmentStore['resolveUsable']>): boolean {
  if (turnAttachmentLine(record.ref, path) === line) return true
  return record.ref.kind === 'user_video' && !!record.videoCompression &&
    turnAttachmentLine({ ...record.ref, bytes: record.videoCompression.originalBytes }, path) === line
}

/** Recover reviewable uploads only from a receipt matching the store, in original slot order. */
export function receivedMedia(receipt: NonNullable<ReturnType<typeof fileReceipt>>, store?: TurnAttachmentStore): { mediaId: string; name: string; kind: 'photo' | 'video'; slot: number }[] {
  return receiptLines(receipt).flatMap((line, slot) => {
    if (!line.startsWith('- Photo ') && !line.startsWith('- Video ')) return []
    const id = uploadIdInReceipt(line)
    if (!id) return []
    try {
      store ??= defaultTurnAttachmentStore()
      const resolved = store.resolveUsable(id)
      if (!matchesTurnAttachmentLine(line, resolved)) return []
      return [{ mediaId: id, name: receipt.names[slot], slot, kind: line.startsWith('- Video ') ? 'video' : 'photo' }]
    } catch { return [] } // A removed upload still has its display-only filename.
  })
}


export type ComposedTurn = { ok: true; prompt: string; ids: string[] } | { ok: false; code: string }

function storeCode(error: unknown): string {
  const code = error instanceof MediaStoreError ? error.code : (error as { code?: unknown } | null)?.code
  return typeof code === 'string' && code in TURN_ATTACHMENT_COPY ? code : 'media_unavailable'
}

/** Each file's ref and path, or the first refusal. Reads only through the store's lifecycle check. */
function resolveAll(ids: readonly string[], store: TurnAttachmentStore): { ok: true; files: Array<{ ref: MediaAttachmentRef; path: string }> } | { ok: false; code: string } {
  const files: Array<{ ref: MediaAttachmentRef; path: string }> = []
  for (const id of ids) {
    try {
      const { record, path } = store.resolveUsable(id)
      files.push({ ref: record.ref, path })
    } catch (error) {
      return { ok: false, code: storeCode(error) }
    }
  }
  return { ok: true, files }
}

/**
 * For a parked turn (POST .../queued-turns): every file readable now, and associated with the turn so it is kept while
 * the turn waits (the staged TTL is 4 hours; a parked turn can wait longer). Only display names are returned for the queue receipt.
 */
export async function keepTurnAttachments(ids: readonly string[], runId: string, store: TurnAttachmentStore): Promise<{ ok: true; names: string[] } | { ok: false; code: string }> {
  if (ids.length === 0) return { ok: true, names: [] }
  const resolved = resolveAll(ids, store)
  if (!resolved.ok) return resolved
  try {
    await store.associate([...ids], { runId })
  } catch (error) {
    return { ok: false, code: storeCode(error) }
  }
  return { ok: true, names: resolved.files.map(f => fileReceiptName(f.ref.label || 'File')) }
}

/** The words a refusal shows, by the media store's code. Never a path. */
export const TURN_ATTACHMENT_COPY: Record<string, string> = {
  media_not_found: 'A file you attached is no longer on your Mac. Remove it, attach it again, then send.',
  media_expired: 'A file you attached was kept for 4 hours and has gone. Remove it, attach it again, then send.',
  media_conflict: 'A file you attached belongs to another message. Remove it, attach it again, then send.',
  media_unavailable: 'Your Mac could not read a file you attached. Remove it, attach it again, then send.',
  attachments_too_long: 'Your message and the list of files are too long together. Shorten the message, then send.',
}

/**
 * The prompt the session gets: the words, then one line per file with its path on this Mac. Every id must resolve, or
 * nothing is sent (a turn that silently lost a screenshot answers a different question). Nothing is written: QA 6.99.27
 * (Skeptic W2) moved the keep to associateTurnAttachments, which the turn and fork routes call only once they hold
 * their claim, so a turn refused at a gate never keeps its files for 30 days.
 */
export async function composeTurnPrompt(
  prompt: string,
  ids: readonly string[],
  opts: { maxChars: number; store?: TurnAttachmentStore },
): Promise<ComposedTurn> {
  if (ids.length === 0) return { ok: true, prompt, ids: [] }
  const store: TurnAttachmentStore = opts.store ?? defaultTurnAttachmentStore()
  const resolved = resolveAll(ids, store)
  if (!resolved.ok) return resolved
  const lines = resolved.files.map(f => turnAttachmentLine(f.ref, f.path))
  const composed = `${prompt}\n\n${TURN_ATTACHMENTS_HEADING}\n${lines.join('\n')}`
  if (composed.length > opts.maxChars) return { ok: false, code: 'attachments_too_long' }
  return { ok: true, prompt: composed, ids: [...ids] }
}

/**
 * The files go with this turn: out of the 4 hour staged TTL, kept with the run (the media store's association, or 30
 * days for a turn file). Called after the claim and the gates, right before delivery. A file that went in the meantime
 * refuses the turn with its code, before anything is sent.
 */
export async function associateTurnAttachments(ids: readonly string[], runId: string, store?: TurnAttachmentStore): Promise<{ ok: true } | { ok: false; code: string }> {
  if (ids.length === 0) return { ok: true }
  try {
    await (store ?? defaultTurnAttachmentStore()).associate([...ids], { runId })
  } catch (error) {
    return { ok: false, code: storeCode(error) }
  }
  return { ok: true }
}

/** One file in a queued turn's seal: its id and the SHA-256 of the bytes it resolves to. */
export interface TurnAttachmentSealEntry { id: string; sha256: string }

function sha256OfPath(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path).on('error', reject).on('data', chunk => hash.update(chunk)).on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * G2 authority Tier 1 (6.99.29): the manifest a queued turn's origin is sealed to, each id in order
 * with the hash of its content. The queue file holds mutable ids; the drain recomputes this and
 * refuses a vouched turn whose files changed. No ids: an empty manifest, nothing read.
 */
export async function turnAttachmentManifest(ids: readonly string[], store: TurnAttachmentStore = defaultTurnAttachmentStore()): Promise<{ ok: true; manifest: TurnAttachmentSealEntry[] } | { ok: false }> {
  const manifest: TurnAttachmentSealEntry[] = []
  try {
    for (const id of ids) {
      const sha256 = store.contentSha256 ? await store.contentSha256(id) : await sha256OfPath(store.resolveUsable(id).path)
      if (typeof sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(sha256)) return { ok: false }
      manifest.push({ id, sha256 })
    }
  } catch {
    return { ok: false }
  }
  return { ok: true, manifest }
}
