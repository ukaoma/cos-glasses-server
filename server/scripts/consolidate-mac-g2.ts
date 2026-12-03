// Local review command. Preview by default; --apply creates the derived library record.
import { parseArgs } from 'node:util'
import { join, resolve } from 'node:path'
import { readFileSync } from 'node:fs'
import { dataPath } from '../lib/data-dir.js'
import { eligibleDigitSource, recoverOverlapDigits, type VerifiedDigits } from '../lib/g2-overlap-digits.js'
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
let replayDigits: VerifiedDigits[] | undefined
if (values['replay-audio']) {
  replayDigits = []
  const source = JSON.parse(readFileSync(values.g2.replace(/\.md$/, '.g2-chunks.json'), 'utf8'))
  if (!/^meeting_[A-Za-z0-9_-]+$/.test(source.sessionId)) throw Error('Expected a G2 session')
  for (const { chunk, chunkIndex } of source.chunkEntries ?? []) {
    if (chunk.verifiedDigits || !eligibleDigitSource(chunk) || !Number.isSafeInteger(chunkIndex) || chunkIndex < 0) continue
    const wav = readFileSync(join(dataPath('meeting-audio', source.sessionId), 'chunk_' + String(chunkIndex).padStart(4, '0') + '.wav'))
    const result = await recoverOverlapDigits(chunk, wav)
    if (result) replayDigits.push(result)
  }
}
const { markdown, ...receipt } = consolidateMacG2(
  resolve(values.mac),
  resolve(values.g2),
  {
    apply: values.apply, replayDigits,
    confirmation:
      values.quote && values.speaker
        ? { quote: values.quote, speaker: values.speaker }
        : undefined,
  },
)
console.log(JSON.stringify({ ...receipt, applied: !!values.apply }))
