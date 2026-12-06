// The COORD note append (lib/coord-note.ts): one line, the exact format, append-only, under a lock.
import { describe, it, expect, afterEach } from 'vitest'
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { appendCoordNote, chicagoStamp, CoordNoteError, coordNoteLine, COORD_NOTE_MAX_CHARS, validateCoordNoteText } from './coord-note.js'
import { CoordParser } from './coord-view.js'

const roots: string[] = []
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'coord-note-')); roots.push(d); return d }
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }) })

const LINE_RE = /^- \d{4}-\d{2}-\d{2} \d{2}:\d{2} (CST|CDT) Miles via COS web \(signed-in\): \S.*$/

describe('note text', () => {
  it('accepts plain text up to 2,000 characters, trimmed', () => {
    expect(validateCoordNoteText('  hold 0.5.452 until I test on the Duo  ')).toEqual({ ok: true, text: 'hold 0.5.452 until I test on the Duo' })
    expect(validateCoordNoteText('x'.repeat(COORD_NOTE_MAX_CHARS))).toMatchObject({ ok: true })
    expect(validateCoordNoteText('x'.repeat(COORD_NOTE_MAX_CHARS + 1))).toEqual({ ok: false, reason: 'text_too_long' })
  })

  it('refuses empty text, non-strings and control characters', () => {
    expect(validateCoordNoteText('   ')).toEqual({ ok: false, reason: 'text_required' })
    expect(validateCoordNoteText(undefined)).toEqual({ ok: false, reason: 'text_required' })
    expect(validateCoordNoteText(42)).toEqual({ ok: false, reason: 'text_required' })
    for (const bad of ['two\nlines', 'tab\there', 'cr\rhere', 'bell\u0007', 'nul\u0000', 'del\u007f', 'c1\u0085', 'ls ', 'bidi‮', 'iso⁦']) {
      expect(validateCoordNoteText(bad), JSON.stringify(bad)).toEqual({ ok: false, reason: 'text_control_chars' })
    }
  })
})

describe('stamp and line', () => {
  it('stamps America/Chicago, CST in winter and CDT in summer', () => {
    expect(chicagoStamp(new Date('2026-12-06T15:42:30Z'))).toBe('2026-12-06 09:42 CST')
    expect(chicagoStamp(new Date('2026-07-04T05:07:00Z'))).toBe('2026-07-04 00:07 CDT')
    expect(chicagoStamp(new Date('2026-12-07T05:59:00Z'))).toBe('2026-12-06 23:59 CST')
  })

  it('builds the exact line, with the coordination when given', () => {
    expect(coordNoteLine('2026-12-06 09:42 CST', 'ship it')).toBe('- 2026-12-06 09:42 CST Miles via COS web (signed-in): ship it')
    expect(coordNoteLine('2026-12-06 09:42 CST', 'ship it', '7.0.125 + 0.5.452')).toBe('- 2026-12-06 09:42 CST Miles via COS web (signed-in): re 7.0.125 + 0.5.452: ship it')
    // Anything else in the coordination slot is dropped rather than written.
    expect(coordNoteLine('2026-12-06 09:42 CST', 'ship it', 'x\n### fake')).toBe('- 2026-12-06 09:42 CST Miles via COS web (signed-in): ship it')
    expect(coordNoteLine('2026-12-06 09:42 CST', 'ship it')).toMatch(LINE_RE)
  })

  it('reads back as a human entry by Miles', () => {
    const p = new CoordParser()
    p.feed(coordNoteLine('2026-12-06 09:42 CST', 'hold 0.5.452', '7.0.125 + 0.5.452'), 0)
    expect(p.entries[0]).toMatchObject({ author: 'Miles via COS web (signed-in)', platform: 'human', at: Date.parse('2026-12-06T15:42:00Z') })
  })
})

describe('append', () => {
  const setup = (content: string) => {
    const dir = scratch()
    const file = join(dir, 'COORD_x.md')
    writeFileSync(file, content)
    return { file, lockPath: join(dir, 'coord-note.lock') }
  }

  it('appends one line and never truncates or rewrites', async () => {
    const before = '# log\n\n- 2026-12-06 09:00 CST Claude lead (a) START 7.0.1\n'
    const { file, lockPath } = setup(before)
    const line = coordNoteLine('2026-12-06 09:42 CST', 'first note')
    const r = await appendCoordNote(file, line, { lockPath })
    const after = readFileSync(file, 'utf8')
    expect(after.startsWith(before)).toBe(true)
    expect(after).toBe(`${before}${line}\n`)
    expect(r).toEqual({ offset: Buffer.byteLength(before), bytes: Buffer.byteLength(line) + 1, sizeBefore: Buffer.byteLength(before), sizeAfter: Buffer.byteLength(after) })
    expect(existsSync(lockPath)).toBe(false)
  })

  it('starts a new line when the file does not end with one', async () => {
    const { file, lockPath } = setup('- 2026-12-06 09:00 CST Codex lane partial')
    const line = coordNoteLine('2026-12-06 09:42 CST', 'second')
    const r = await appendCoordNote(file, line, { lockPath })
    expect(readFileSync(file, 'utf8')).toBe(`- 2026-12-06 09:00 CST Codex lane partial\n${line}\n`)
    expect(r.offset).toBe(Buffer.byteLength('- 2026-12-06 09:00 CST Codex lane partial\n'))
  })

  it('never creates a missing COORD file', async () => {
    const dir = scratch()
    const file = join(dir, 'missing.md')
    await expect(appendCoordNote(file, '- x', { lockPath: join(dir, 'l') })).rejects.toMatchObject({ code: 'coord_file_missing' })
    expect(existsSync(file)).toBe(false)
  })

  it('refuses a multi-line write', async () => {
    const { file, lockPath } = setup('a\n')
    await expect(appendCoordNote(file, '- a\n### b', { lockPath })).rejects.toThrow(/one line/)
    expect(readFileSync(file, 'utf8')).toBe('a\n')
  })

  it('waits for a held lock, and takes over a stale one', async () => {
    const { file, lockPath } = setup('a\n')
    writeFileSync(lockPath, 'someone-else')
    const err = await appendCoordNote(file, '- b', { lockPath, lockWaitMs: 120 }).catch(e => e)
    expect(err).toBeInstanceOf(CoordNoteError)
    expect(err.code).toBe('coord_lock_busy')
    expect(readFileSync(file, 'utf8')).toBe('a\n')
    // Older than the stale limit: taken over.
    const old = new Date(Date.now() - 60_000)
    utimesSync(lockPath, old, old)
    await appendCoordNote(file, '- b', { lockPath, lockWaitMs: 120, staleMs: 30_000 })
    expect(readFileSync(file, 'utf8')).toBe('a\n- b\n')
  })

  it('serialises concurrent notes: every line lands whole', async () => {
    const { file, lockPath } = setup('start\n')
    const lines = Array.from({ length: 8 }, (_, i) => coordNoteLine('2026-12-06 09:42 CST', `note ${i} ${'z'.repeat(500)}`))
    await Promise.all(lines.map(l => appendCoordNote(file, l, { lockPath })))
    const out = readFileSync(file, 'utf8').split('\n')
    expect(out[0]).toBe('start')
    expect(out.slice(1, -1).sort()).toEqual([...lines].sort())
    expect(out.at(-1)).toBe('')
  })
})
