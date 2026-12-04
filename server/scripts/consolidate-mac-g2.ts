// Local review command. Preview by default; --apply creates the derived library record.
import { parseArgs } from 'node:util'
import { join, resolve } from 'node:path'
import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs'
import { dataPath } from '../lib/data-dir.js'
import { eligibleDigitSource, recoverOverlapDigits, type DigitSource, type VerifiedDigits } from '../lib/g2-overlap-digits.js'
import { consolidateMacG2 } from '../lib/mac-g2-transcript.js'
const { values } = parseArgs({
  options: {
    mac: { type: 'string' },
    g2: { type: 'string' },
    quote: { type: 'string' },
    speaker: { type: 'string' },
    apply: { type: 'boolean' },
    'replay-audio': { type: 'boolean' },
  },
})
if (
  !values.mac ||
  !values.g2 ||
  Boolean(values.quote) !== Boolean(values.speaker)
)
  throw Error(
    'Provide --mac and --g2 saved Markdown files. Optional --quote and --speaker must be supplied together.',
  )
const mac = resolve(values.mac), g2 = resolve(values.g2)
const confirmation = values.quote && values.speaker ? { quote: values.quote, speaker: values.speaker } : undefined
// Validate both source transcripts and their pairing before opening any archived audio.
// Existing derived records retain their proof. Repeat-save also keeps the manual edit guard.
const preview = consolidateMacG2(mac, g2, { confirmation })
const manual = values['replay-audio'] === true
let replayDigits: VerifiedDigits[] | undefined
const checkedAudio: string[] = []
if (manual || values.apply) {
  const alreadyChecked = new Set(preview.checkedAudio)
  const source = JSON.parse(readFileSync(g2.replace(/\.md$/, '.g2-chunks.json'), 'utf8'))
  if (!/^(?:g2_|meeting_)[A-Za-z0-9_-]+$/.test(source.sessionId)) throw Error('Expected a G2 session')
  type Entry = { chunkIndex: number; chunk: DigitSource }
  const eligible: Entry[] = (source.chunkEntries ?? []).filter(({chunk, chunkIndex}: Entry) =>
    !chunk.verifiedDigits && eligibleDigitSource(chunk) && Number.isSafeInteger(chunkIndex) && chunkIndex >= 0)
  const pending = eligible.filter(({chunk}) => chunk.digitRecovery === 'pending' && !alreadyChecked.has(chunk.audioSha256!))
  // New sessions mark every eligible live check. Only legacy records need a
  // recent-overlap fallback. The explicit review command still scans every eligible chunk.
  const legacy = eligible.filter(({chunk}) => !chunk.digitRecovery).reverse().slice(0, 8)
    .filter(({chunk}) => !alreadyChecked.has(chunk.audioSha256!))
  const candidates = manual ? eligible : [...pending, ...legacy].slice(0, 8)
  const deadline = manual ? Infinity : Date.now() + 18_000
  replayDigits = []
  for (const {chunkIndex, chunk} of candidates) {
    if (Date.now() >= deadline) break
    const file = join(dataPath('meeting-audio', source.sessionId), 'chunk_' + String(chunkIndex).padStart(4, '0') + '.wav')
    let fd: number
    try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK) }
    catch (error) {
      if (!manual && (error as NodeJS.ErrnoException).code === 'ENOENT') continue
      throw error
    }
    let wav: Buffer
    try {
      const stat = fstatSync(fd)
      if (!stat.isFile() || stat.size < 44 || stat.size > 44 + 12 * 32000) continue
      wav = readFileSync(fd)
    } finally { closeSync(fd) }
    let deferred = false
    const result = await recoverOverlapDigits(chunk, wav, reason => {
      deferred = true
      console.warn('[digit-recovery] saved overlap deferred', {chunkIndex, reason})
    })
    if (result) replayDigits.push(result)
    // Leave unavailable audio pending for the next ordinary operation. Definite
    // negative checks and positive proof need no more decoding on repeat saves.
    if (!deferred && !alreadyChecked.has(chunk.audioSha256!)) checkedAudio.push(chunk.audioSha256!)
  }
}
const { markdown, checkedAudio: _checked, ...receipt } = values.apply || replayDigits
  ? consolidateMacG2(mac, g2, {apply:values.apply, replayDigits, checkedAudio, expectedDigest: preview.digest, confirmation})
  : preview
console.log(JSON.stringify({ ...receipt, applied: !!values.apply }))
