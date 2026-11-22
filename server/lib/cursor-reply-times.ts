// Cursor's transcript omits timestamps on some versions. Its local composer
// database records the creation time of each bubble, including assistant prose.
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { isValidNativeThreadId } from './native-thread-id.js'

const run = promisify(execFile)
const cache = new Map<string, { until: number; times: Map<string, string> }>()

export function cursorReplyKey(text: string): string {
  return createHash('sha3-256').update(text.trim()).digest('hex')
}

export async function cursorReplyTimes(db: string, id: string): Promise<Map<string, string>> {
  if (!isValidNativeThreadId(id)) return new Map()
  const key = db + '|' + id
  const cached = cache.get(key)
  if (cached && cached.until > Date.now()) return cached.times
  const times = new Map<string, string>()
  // Restrict the indexed key range to this composer. An exact, unique text
  // digest identifies the reply before the reader clips or redacts its prose.
  const prefix = 'bubbleId:' + id
  const sql = `SELECT lower(hex(sha3(trim(json_extract(value,'$.text'),char(9,10,13,32)),256))) AS digest,
    json_extract(value,'$.createdAt') AS at FROM cursorDiskKV
    WHERE key >= '${prefix}:' AND key < '${prefix};' AND json_extract(value,'$.type') = 2
      AND json_type(value,'$.text') = 'text'
    GROUP BY digest HAVING count(*) = 1`
  try {
    const { stdout } = await run('/usr/bin/sqlite3', ['-readonly', '-json', db, sql], { timeout: 2500, maxBuffer: 4 * 1024 * 1024 })
    for (const row of JSON.parse(stdout || '[]')) {
      if (typeof row.at === 'string' && Number.isFinite(Date.parse(row.at))) times.set(row.digest, row.at)
    }
  } catch { /* Missing, busy or unsupported local database. Keep the transcript readable. */ }
  if (cache.size >= 16) cache.delete(cache.keys().next().value!)
  cache.set(key, { until: Date.now() + 10_000, times })
  return times
}
