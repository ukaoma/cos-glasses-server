import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readRecentSessionTurns } from './agent-session-turns.js'

it.skipIf(!existsSync('/usr/bin/sqlite3'))('matches original Cursor replies within the composer and preserves ambiguous or unavailable times', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cursor-reply-clock-'))
  const id = '11111111-2222-4333-8444-555555555555'
  const other = '11111111-2222-4333-8444-666666666666'
  const recorded = '2026-11-22T04:00:00Z'
  const transcriptTime = '2026-11-22T04:01:00Z'
  const db = join(dir, 'state.vscdb')
  const file = join(dir, id + '.jsonl')
  try {
    const inserts = ['Unique reply', 'Repeated reply', 'Repeated reply', 'Original timestamp'].map((text, i) =>
      `INSERT INTO cursorDiskKV VALUES('bubbleId:${id}:${i}', json_object('type',2,'text','${text}','createdAt','${recorded}'));`)
    inserts.push(`INSERT INTO cursorDiskKV VALUES('bubbleId:${other}:0', json_object('type',2,'text','Other chat','createdAt','${recorded}'));`)
    execFileSync('/usr/bin/sqlite3', [db], { input: 'CREATE TABLE cursorDiskKV(key TEXT PRIMARY KEY,value TEXT);\n' + inserts.join('\n') })
    const lines = ['Unique reply', 'Repeated reply', 'Original timestamp', 'Other chat'].map((text, i) =>
      JSON.stringify({ role: 'assistant', message: { content: [{ type: 'text', text }] }, timestamp: i === 2 ? transcriptTime : undefined }))
    writeFileSync(file, lines.join('\n'))
    const read = async (database: string) => (await readRecentSessionTurns('cursor', file, 40, undefined, undefined, false, database)).turns.map(t => t.at)
    expect(await read(db)).toEqual([recorded, undefined, transcriptTime, undefined])
    expect(await read(join(dir, 'missing'))).toEqual([undefined, undefined, transcriptTime, undefined])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
