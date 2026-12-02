import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { consolidateMacG2 } from './mac-g2-transcript.js'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'paired-meeting-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))
const quote = 'my test phrase amber lantern.'
function pair(micText = quote, repeat = false, unrelated = false) {
  const words = [
    ...Array.from({ length: 18 }, (_, i) => 'item' + i),
    ...quote.split(' '),
    'closing.',
  ]
  if (repeat) words.push(...quote.split(' '))
  function file(mac: boolean) {
    const text = mac
      ? [...words.map((w) => (unrelated ? 'other' + w : w)), 'Afterward.']
      : words
    const transcript = '[Ext]: ' + text.join(' ')
    const path = join(dir, mac ? 'mac.md' : 'g2.md')
    writeFileSync(path, '# Meeting\n\n## Transcript\n\n' + transcript + '\n')
    const doc = {
      sessionId: mac
        ? 'mac_11111111-1111-1111-1111-111111111111'
        : 'meeting_test',
      sourceType: mac ? 'mac_system_audio' : undefined,
      startTime: 100000,
      durationMs: 200000,
      batchApplied: true,
      finalizationState: 'complete',
      batchTranscript: transcript,
      batchSegments: [
        {
          startElapsed: 0,
          speakerWords: text.map((word, i) => ({
            word,
            start: i * 3,
            end: i * 3 + 0.4,
            speaker: 'Ext',
          })),
        },
      ],
      micTrack: mac
        ? { chunks: [{ text: micText, startMs: 54000, durationMs: 10000 }] }
        : undefined,
    }
    writeFileSync(path.replace('.md', '.g2-chunks.json'), JSON.stringify(doc))
    return path
  }
  return [file(true), file(false)] as const
}
const confirmation = { quote, speaker: 'Example Speaker' }
it('files one paired record, retains the microphone correction on replay, and preserves both originals', () => {
  const files = pair()
  const before = files.map((p) => readFileSync(p, 'utf8'))
  const receipt = consolidateMacG2(...files, { apply: true, confirmation })
  const body = receipt.markdown.split('## Transcript')[1]
  expect(body.match(/amber lantern/g)).toHaveLength(1)
  expect(body).toContain('[Example Speaker]: ' + quote + '\n[Ext]: closing.')
  expect(body).toContain('Afterward.')
  expect(consolidateMacG2(...files, { apply: true }).digest).toBe(
    receipt.digest,
  )
  expect(files.map((p) => readFileSync(p, 'utf8'))).toEqual(before)
  writeFileSync(receipt.output, receipt.markdown + 'reviewed')
  expect(() => consolidateMacG2(...files, { apply: true })).toThrow(
    /already exists/,
  )
})
it('requires microphone corroboration', () =>
  expect(() =>
    consolidateMacG2(...pair('another phrase'), { confirmation }),
  ).toThrow(/microphone/))
it('refuses an ambiguous manual correction', () =>
  expect(() =>
    consolidateMacG2(...pair(quote, true), { confirmation }),
  ).toThrow(/exactly once/))
it('refuses a different meeting at the same time', () =>
  expect(() => consolidateMacG2(...pair(quote, false, true))).toThrow(
    /shared speech/,
  ))

it('recovers mic-only speech in a verified gap even when G2 delivered audio during the gap', () => {
  const [mac, g2] = pair()
  const sidecar = mac.replace('.md', '.g2-chunks.json')
  const doc = JSON.parse(readFileSync(sidecar, 'utf8'))
  doc.micTrack.lines = []
  doc.micTrack.g2Coverage = [[100000, 280000]]
  doc.micTrack.chunks.push(
    { startMs: 90000, durationMs: 5000, text: 'We agreed on Thursday.', speaker: 'Example Speaker' },
    { startMs: 100000, durationMs: 5000, text: 'One more item.' },
    { startMs: 54000, durationMs: 4000, text: 'Competing mic text.', speaker: 'Example Speaker' },
  )
  writeFileSync(sidecar, JSON.stringify(doc))
  const result = consolidateMacG2(mac, g2, { apply: true })
  expect(result.markdown).toContain('[Example Speaker]: We agreed on Thursday.')
  expect(result.markdown).toContain('[Mac microphone]: One more item.')
  expect(result.markdown).not.toContain('Competing mic text.')
  expect(consolidateMacG2(mac, g2, { apply: true }).digest).toBe(result.digest)
})
