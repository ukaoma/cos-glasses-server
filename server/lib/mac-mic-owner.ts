import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dataPath } from './data-dir.js'
import { getOwnerName, getOwnerSpeakerLabel } from './profile.js'

const worker = fileURLToPath(new URL('./mac-mic-owner-worker.cjs', import.meta.url))
let verifying = false

export type OwnerVerifierUnavailable = 'verifier_busy' | 'verifier_timeout'

/** Optional local enrollment. Failure or contention leaves the mic source label intact. */
export async function verifyMacMicOwner(wav: Buffer, speechSec: number | null, unavailable?: (reason: OwnerVerifierUnavailable) => void): Promise<string | null> {
  const directory = dataPath('mac-mic-owner')
  if (verifying) { unavailable?.('verifier_busy'); return null }
  if (wav.length < 44 + 3 * 32000 || (speechSec !== null && speechSec < 2) ||
      !existsSync(join(directory, 'reference.json'))) return null
  const name = getOwnerName()
  const label = getOwnerSpeakerLabel()
  if (name === 'User' || !label || !name.trim() || /[\r\n\[\]]/.test(name)) return null
  verifying = true
  try {
    return await new Promise<string | null>(resolve => {
      const child = execFile(process.execPath, [worker, directory, label, name], {
        timeout: 5000, killSignal: 'SIGKILL', maxBuffer: 8192,
      }, (error, output) => {
        if (error?.killed) unavailable?.('verifier_timeout')
        resolve(!error && output === 'match' ? name : null)
      })
      child.stdin?.on('error', () => { /* process exit resolves the match */ })
      child.stdin?.end(wav)
    })
  } finally { verifying = false }
}
