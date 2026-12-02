// Local review command. Preview by default; --apply creates the derived library record.
import { parseArgs } from 'node:util'
import { resolve } from 'node:path'
import { consolidateMacG2 } from '../lib/mac-g2-transcript.js'
const { values } = parseArgs({
  options: {
    mac: { type: 'string' },
    g2: { type: 'string' },
    quote: { type: 'string' },
    speaker: { type: 'string' },
    apply: { type: 'boolean' },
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
const { markdown, ...receipt } = consolidateMacG2(
  resolve(values.mac),
  resolve(values.g2),
  {
    apply: values.apply,
    confirmation:
      values.quote && values.speaker
        ? { quote: values.quote, speaker: values.speaker }
        : undefined,
  },
)
console.log(JSON.stringify({ ...receipt, applied: !!values.apply }))
