/**
 * Miles's note from COS Control Web into the COORD file (POST /api/coord/note, routes/coord-view.ts).
 *
 * One line, appended, never a rewrite:
 *
 *   - YYYY-MM-DD HH:MM CST Miles via COS web (signed-in): <text>
 *
 * stamped from this Mac's clock in America/Chicago (CDT in summer). "(signed-in)" says what proved
 * it: the browser's COS Control Web sign-in, not a phone-key approval. The write opens the file
 * O_WRONLY|O_APPEND with no O_CREAT (a missing COORD file is an error, never a new file), under an
 * exclusive lock, and checks the file only grew. The lock is an O_EXCL lock file in the server's
 * data folder, not beside the COORD file: the operations tree syncs through iCloud, which would make
 * conflict copies of a lock file. coord.py appends its prose lines with O_APPEND and no lock; an
 * O_APPEND write of one line is atomic against those on a local disk, so the lock only orders our
 * own writers (two browsers, two server processes).
 */

import { constants as fsc, promises as fsp } from 'node:fs'
import { randomBytes } from 'node:crypto'
import type { FileHandle } from 'node:fs/promises'

export const COORD_NOTE_MAX_CHARS = 2000
/**
 * Who a note is from, as written into COORD. v1 is the signed-in Control Web session (the cookie the /api gate
 * verifies), so the label says "signed-in".
 * TODO(coord-note approval kind): add a phone-key approval kind for COORD notes (the signed envelope only addresses
 * an agent session today), then label phone-verified notes differently from signed-in ones.
 */
export const COORD_NOTE_AUTHOR = 'Miles via COS web (signed-in)'
/**
 * 7.0.128: a note confirmed with the enrolled phone key. The turn id is in the line so it can be audited against the
 * web-key audit log. This is a RECORD, not an approval: a phone-verified turn counts only in the session that receives
 * it (CLAUDE.md G2 Authority), and a session reading COORD reads relayed text. Nothing may treat this line as authority.
 */
export function coordNotePhoneKeyAuthor(turnId: string): string {
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$/.test(turnId)) throw new Error('coord note turn id invalid')
  return `Miles via COS web (phone key, turn ${turnId})`
}
const LOCK_WAIT_MS = 3_000
const LOCK_STALE_MS = 30_000

export class CoordNoteError extends Error {
  constructor(readonly code: 'coord_file_missing' | 'coord_file_unwritable' | 'coord_not_a_file' | 'coord_lock_busy' | 'coord_append_short', message?: string) {
    super(message ?? code)
  }
}

/** C0 and C1 controls (newline and tab included), DEL, line and paragraph separators, and bidi overrides. */
// 7.0.128: also the zero-width space, the directional marks and the BOM, which can hide or reorder text on the phone's
// approval screen. ZWNJ and ZWJ (U+200C, U+200D) stay allowed: Persian and Indic text and emoji sequences need them.
const FORBIDDEN_CHARS = /[\u0000-\u001f\u007f-\u009f\u061c\u200b\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff]/

/**
 * 7.0.128 (line forging): a note never begins like another COORD entry or a header, so it cannot pass as another
 * author's line when read out of context: "- 2026-…", "* 2026-…", "1. 2026-…", "### …", "**2026-…", "[2026-…".
 */
const ENTRY_SHAPE = new RegExp('^(?:' + [
  '[-*+]\\s', '\\d+\\.\\s', '[#＃]{1,6}(?:\\s|$)', '\\*\\*\\s*\\[?\\d{4}-', '\\[\\d{4}-\\d{2}-\\d{2}', '\\d{4}-\\d{2}-\\d{2}[ T]\\d{1,2}:\\d{2}',
  // Review finding 6: a dash, bullet or en or em dash run straight into a date, and the month-name time shape.
  '[-*+•‣◦–—]\\s*\\d{4}-\\d{2}-\\d{2}', '[•‣◦–—]\\s',
  '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\\.?\\s+\\d{1,2},?\\s+\\d{1,2}:\\d{2}',
].join('|') + ')')
export function validateCoordNoteText(raw: unknown): { ok: true; text: string } | { ok: false; reason: 'text_required' | 'text_too_long' | 'text_control_chars' | 'text_looks_like_entry' } {
  if (typeof raw !== 'string') return { ok: false, reason: 'text_required' }
  if (FORBIDDEN_CHARS.test(raw)) return { ok: false, reason: 'text_control_chars' }
  const text = raw.trim()
  if (!text) return { ok: false, reason: 'text_required' }
  if (text.length > COORD_NOTE_MAX_CHARS) return { ok: false, reason: 'text_too_long' }
  if (ENTRY_SHAPE.test(text)) return { ok: false, reason: 'text_looks_like_entry' }
  return { ok: true, text }
}

let stampFmt: Intl.DateTimeFormat | null = null

/** `YYYY-MM-DD HH:MM CST` (or CDT) for an instant, in America/Chicago. */
export function chicagoStamp(at: Date): string {
  stampFmt ??= new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZoneName: 'short',
  })
  const parts = Object.fromEntries(stampFmt.formatToParts(at).map(p => [p.type, p.value]))
  const zone = /^(CST|CDT)$/.test(parts.timeZoneName ?? '') ? parts.timeZoneName : 'CST'
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${zone}`
}

/** The one line a note becomes. `about` (a coordination's version tokens) keeps the note in that coordination. */
export function coordNoteLine(stamp: string, text: string, about?: string | null, author: string = COORD_NOTE_AUTHOR): string {
  const re = about && /^[0-9A-Za-z .+/_-]{1,80}$/.test(about) ? `re ${about}: ` : ''
  return `- ${stamp} ${author}: ${re}${text}`
}

async function takeLock(lockPath: string, waitMs: number, staleMs: number): Promise<() => Promise<void>> {
  const token = `${process.pid}:${randomBytes(8).toString('hex')}`
  const deadline = Date.now() + waitMs
  for (;;) {
    try {
      const fh = await fsp.open(lockPath, 'wx', 0o600)
      try { await fh.writeFile(token) } finally { await fh.close() }
      return async () => {
        try { if ((await fsp.readFile(lockPath, 'utf8')) === token) await fsp.unlink(lockPath) } catch { /* already gone */ }
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err
      try {
        const st = await fsp.stat(lockPath)
        if (Date.now() - st.mtimeMs > staleMs) { await fsp.unlink(lockPath).catch(() => {}); continue }
      } catch { continue }
      if (Date.now() >= deadline) throw new CoordNoteError('coord_lock_busy')
      await new Promise(r => setTimeout(r, 40))
    }
  }
}

export interface AppendResult {
  /** Byte offset where the line begins (the view's entry id is `e<offset>`), or null if another writer appended at the same moment. */
  offset: number | null
  bytes: number
  sizeBefore: number
  sizeAfter: number
}

/**
 * Append one line to `file`. Never creates, truncates or rewrites it: the only write is one O_APPEND
 * write of the line (with a leading newline when the file does not already end in one).
 */
export async function appendCoordNote(file: string, line: string, opts: { lockPath: string; lockWaitMs?: number; staleMs?: number }): Promise<AppendResult> {
  if (/[\r\n]/.test(line)) throw new Error('coord note line must be one line')
  const release = await takeLock(opts.lockPath, opts.lockWaitMs ?? LOCK_WAIT_MS, opts.staleMs ?? LOCK_STALE_MS)
  try {
    let fh: FileHandle
    try {
      fh = await fsp.open(file, fsc.O_WRONLY | fsc.O_APPEND)
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code === 'ENOENT') throw new CoordNoteError('coord_file_missing')
      // 7.0.130: a COORD file COS may not write (permissions, a read-only volume) is a state to report, not a crash.
      if (code === 'EACCES' || code === 'EPERM' || code === 'EROFS') throw new CoordNoteError('coord_file_unwritable')
      throw err
    }
    try {
      const before = await fh.stat()
      if (!before.isFile()) throw new CoordNoteError('coord_not_a_file')
      let prefix = ''
      if (before.size > 0) {
        const rh = await fsp.open(file, 'r')
        try {
          const last = Buffer.alloc(1)
          await rh.read(last, 0, 1, before.size - 1)
          if (last[0] !== 0x0a) prefix = '\n'
        } finally { await rh.close() }
      }
      const buf = Buffer.from(`${prefix}${line}\n`, 'utf8')
      let written = 0
      while (written < buf.length) {
        const { bytesWritten } = await fh.write(buf, written, buf.length - written, null)
        if (bytesWritten <= 0) throw new CoordNoteError('coord_append_short')
        written += bytesWritten
      }
      const after = await fh.stat()
      if (after.size < before.size + buf.length) throw new CoordNoteError('coord_append_short')
      const alone = after.size === before.size + buf.length
      return { offset: alone ? before.size + Buffer.byteLength(prefix) : null, bytes: buf.length, sizeBefore: before.size, sizeAfter: after.size }
    } finally { await fh.close() }
  } finally {
    await release()
  }
}
