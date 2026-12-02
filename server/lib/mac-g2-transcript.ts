// A paired transcript is a derived document. Audio, source transcripts, and voice profiles stay independent.
import { createHash, randomUUID } from 'node:crypto'
import {
  existsSync,
  linkSync,
  lstatSync,
  readFileSync,
  readdirSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { MAC_CAPTURE_ID } from './mac-recording.js'
import { coveredShare, MIC_YIELD_COVERAGE, stripMicLines, UNIDENTIFIED_MIC, type TimedLine } from './mac-mic-track.js'

type Word = { word: string; start: number; end: number; speaker: string }
type TimedWord = {
  text: string
  at: number
  end: number
  speaker: string
  source: 'g2' | 'mac'
  newline: boolean
}
type Source = {
  sessionId: string
  sourceType?: string
  startTime: number
  durationMs: number
  batchApplied: boolean
  finalizationState: string
  batchTranscript: string
  batchSegments: { startElapsed: number; speakerWords?: Word[] }[]
  micTrack?: {
    lines?: TimedLine[]
    g2Coverage?: Array<[number, number]>
    chunks: { text: string; startMs: number; durationMs: number; speaker?: string }[]
  }
}
export type ConfirmedUtterance = { quote: string; speaker: string }
export const MAC_G2_MARKER = '<!-- cos-mac-g2-pair:v1 -->'
const normalize = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
const hash = (s: string) => createHash('sha256').update(s).digest('hex')
function reject(msg: string): never {
  throw new Error(msg)
}
function textFile(path: string) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > 32 * 1024 * 1024)
    reject('Expected a bounded regular source file')
  return readFileSync(path, 'utf8')
}
function readSource(path: string, type: 'g2' | 'mac') {
  if (!path.endsWith('.md')) reject('Expected a saved meeting Markdown file')
  const md = textFile(path)
  const doc: Source = JSON.parse(
    textFile(path.slice(0, -3) + '.g2-chunks.json'),
  )
  const validId =
    type === 'mac'
      ? MAC_CAPTURE_ID.test(doc.sessionId) &&
        doc.sourceType === 'mac_system_audio'
      : /^(?:g2_|meeting_)[a-zA-Z0-9_-]+$/.test(doc.sessionId) &&
        !doc.sourceType
  // The operations handoff copies G2 after HQ but before its own filing acknowledgement.
  if (
    !validId ||
    !doc.batchApplied ||
    !['complete', 'ops_pending'].includes(doc.finalizationState) ||
    !Number.isFinite(doc.startTime) ||
    !(doc.durationMs > 0) ||
    !Number.isFinite(doc.durationMs)
  )
    reject('Expected a saved HQ ' + type + ' recording')
  const sep = /^## Transcript[ \t]*\r?$/m.exec(md)
  if (!sep || md.includes(MAC_G2_MARKER)) reject('Missing source transcript')
  const body = md
    .slice(sep.index + sep[0].length)
    .replace(/\n+<!-- twin-of: [^\r\n]+ -->\s*$/, '')
    .trim()
  const pure = doc.micTrack?.lines?.length
    ? stripMicLines(body, doc.micTrack.lines).trim()
    : body
  if (pure !== doc.batchTranscript.trim())
    reject(
      'Source transcript differs from its timed HQ text; review corrections first',
    )
  return { md, doc, header: md.slice(0, sep.index), path }
}
function timed(doc: Source, source: 'g2' | 'mac'): TimedWord[] {
  const hq = doc.batchSegments.flatMap((s) =>
    (s.speakerWords ?? []).map((w) => ({
      ...w,
      at: doc.startTime + s.startElapsed + w.start * 1000,
      until: doc.startTime + s.startElapsed + w.end * 1000,
    })),
  )
  const out: TimedWord[] = []
  for (const line of doc.batchTranscript
    .trim()
    .split(/\r?\n/)
    .filter((l) => l.trim())) {
    const match = /^\[([^\]\r\n]+)\]:\s*(.+)$/.exec(line)
    if (!match) reject('Unsupported transcript line')
    for (const [idx, text] of match[2].trim().split(/\s+/).entries()) {
      const w = hq[out.length]
      if (
        !w ||
        text !== w.word ||
        !Number.isFinite(w.at) ||
        !Number.isFinite(w.until) ||
        w.until < w.at
      )
        reject('Transcript word clock mismatch')
      out.push({
        text,
        speaker: match[1],
        at: w.at,
        end: w.until,
        newline: idx === 0,
        source,
      })
    }
  }
  if (!out.length || out.length !== hq.length)
    reject('Incomplete timed transcript')
  return out
}
function anchors(a: TimedWord[], b: TimedWord[]) {
  const index = (rows: TimedWord[]) => {
    const keys = new Map<string, number | null>()
    for (let i = 0; i + 5 <= rows.length; i++) {
      const key = normalize(
        rows
          .slice(i, i + 5)
          .map((w) => w.text)
          .join(' '),
      )
      if (key.split(' ').length >= 5)
        keys.set(key, keys.has(key) ? null : rows[i].at)
    }
    return keys
  }
  const left = index(a),
    right = index(b),
    offsets: number[] = [],
    bounds = { first: Infinity, last: -Infinity }
  for (const [key, t] of left) {
    const u = right.get(key)
    if (t != null && u != null && Math.abs(t - u) < 15000) {
      offsets.push(t - u)
      bounds.first = Math.min(bounds.first, t)
      bounds.last = Math.max(bounds.last, t)
    }
  }
  if (offsets.length < 8 || bounds.last - bounds.first < 30000)
    reject('Insufficient time-aligned shared speech to pair recordings')
  offsets.sort((x, y) => x - y)
  return offsets[Math.floor(offsets.length / 2)]
}
function attribute(
  g2: TimedWord[],
  mac: Source,
  correction: ConfirmedUtterance,
) {
  const tokens = correction.quote.trim().split(/\s+/).map(normalize)
  if (
    tokens.length < 3 ||
    !tokens.every(Boolean) ||
    !/^[\p{L}\p{N} .’'-]{1,80}$/u.test(correction.speaker)
  )
    reject('Invalid scoped speaker confirmation')
  const starts = g2.flatMap((_, i) =>
    tokens.every((t, k) => g2[i + k] && normalize(g2[i + k].text) === t)
      ? [i]
      : [],
  )
  if (starts.length !== 1)
    reject('The confirmed passage must match exactly once')
  const i = starts[0],
    span = g2.slice(i, i + tokens.length)
  const mic =
    mac.micTrack?.chunks.filter(
      (c) =>
        mac.startTime + c.startMs <= span.at(-1)!.end + 12000 &&
        mac.startTime + c.startMs + c.durationMs >= span[0].at - 12000,
    ) ?? []
  const micText = ' ' + normalize(mic.map((c) => c.text).join(' ')) + ' '
  if (
    !tokens.some(
      (_, k) =>
        k >= 2 &&
        micText.includes(' ' + tokens.slice(k - 2, k + 1).join(' ') + ' '),
    )
  )
    reject('No matching microphone phrase at that time')
  span[0].newline = true
  for (const w of span) w.speaker = correction.speaker
  if (g2[i + tokens.length]) g2[i + tokens.length].newline = true
}
export function consolidateMacG2(
  macPath: string,
  g2Path: string,
  options: { apply?: boolean; confirmation?: ConfirmedUtterance } = {},
) {
  const mac = readSource(macPath, 'mac'),
    g2 = readSource(g2Path, 'g2')
  const name = basename(g2Path, '.md') + '_Mac_G2.md',
    output = join(dirname(g2Path), name)
  const existing = existsSync(output) ? textFile(output) : null
  const stored = existing?.match(
    /^<!-- cos-confirmed-utterance: ([A-Za-z0-9_-]+) -->$/m,
  )
  const confirmation: ConfirmedUtterance | undefined =
    options.confirmation ??
    (stored
      ? JSON.parse(Buffer.from(stored[1], 'base64url').toString('utf8'))
      : undefined)
  const primary = timed(g2.doc, 'g2'),
    playback = timed(mac.doc, 'mac')
  const offset = anchors(primary, playback)
  if (confirmation) attribute(primary, mac.doc, confirmation)
  // Preserve the final G2 wording in order. Supplement full Mac phrases in gaps where G2 has no words.
  const clock = primary.map((w) => [w.at, w.end]).sort((a, b) => a[0] - b[0])
  const gaps: number[][] = []
  let end = -Infinity
  for (const [a, b] of clock) {
    if (a - end > 4000) gaps.push([end + 2000, a - 2000])
    end = Math.max(end, b)
  }
  gaps.push([end + 2000, Infinity])
  const additions: TimedWord[] = []
  function supplement(words: TimedWord[]) {
    if (!words.length) return
    const start = words[0].at + offset,
      finish = words.at(-1)!.end + offset
    if (!gaps.some(([a, b]) => a <= start && finish <= b)) return
    const phrase = normalize(words.map((w) => w.text).join(' '))
    const nearby = normalize(
      primary
        .filter((w) => w.at >= start - 15000 && w.at <= finish + 15000)
        .map((w) => w.text)
        .join(' '),
    )
    if (!phrase || (' ' + nearby + ' ').includes(' ' + phrase + ' ')) return
    if (
      additions.some((w) => w.at <= finish && w.end >= start) &&
      (
        ' ' +
        normalize(
          additions
            .filter((w) => w.at <= finish + 1000 && w.end >= start - 1000)
            .map((w) => w.text)
            .join(' '),
        ) +
        ' '
      ).includes(' ' + phrase + ' ')
    )
      return
    additions.push(
      ...words.map((w, i) => ({
        ...w,
        at: w.at + offset,
        end: w.end + offset,
        newline: i === 0,
      })),
    )
  }
  let phrase: TimedWord[] = []
  for (const w of playback) {
    const last = phrase.at(-1)
    if (
      last &&
      (w.newline || w.at - last.end > 1500 || /[.!?]["'’”]?$/.test(last.text))
    ) {
      supplement(phrase)
      phrase = []
    }
    phrase.push(w)
  }
  supplement(phrase)
  const mic = mac.doc.micTrack
  const retainedStarts = new Set<number>()
  for (const entry of mic?.lines ?? []) {
    const match = /^\[([^\]]+)\]: (.+)$/.exec(entry.line)
    if (!match) reject('Unsupported retained mic line')
    const chunk = mic?.chunks.find(c => c.startMs === entry.startMs)
    if (!chunk) reject('Missing retained mic clock')
    const at = mac.doc.startTime + entry.startMs
    supplement([{ text: match[2], at, end: at + chunk.durationMs, speaker: match[1], source: 'mac', newline: true }])
    retainedStarts.add(entry.startMs)
  }
  // Live capture yields to received G2 audio before HQ knows whether that audio contains words.
  // Restore a withheld mic chunk only in a gap in both final transcripts.
  for (const chunk of mic?.chunks ?? []) {
    if (retainedStarts.has(chunk.startMs) || !chunk.text.trim() || !(chunk.durationMs > 0)) continue
    const at = mac.doc.startTime + chunk.startMs
    const end = at + chunk.durationMs
    if (coveredShare(at, end, mic?.g2Coverage ?? []) < MIC_YIELD_COVERAGE) continue
    if (playback.some(word => word.at <= end + 2000 && word.end >= at - 2000)) continue
    supplement([{
      text: chunk.text.trim().replace(/\s+/g, ' '), at, end,
      speaker: chunk.speaker || UNIDENTIFIED_MIC, source: 'mac', newline: true,
    }])
  }
  additions.sort((a, b) => a.at - b.at)
  const lines: string[] = []
  let last: TimedWord | undefined
  let ix = 0
  function emit(w: TimedWord) {
    if (
      !last ||
      w.newline ||
      w.source !== last.source ||
      w.speaker !== last.speaker
    )
      lines.push('[' + w.speaker + ']: ' + w.text)
    else lines[lines.length - 1] += ' ' + w.text
    last = w
  }
  for (const w of primary) {
    while (ix < additions.length && additions[ix].at < w.at)
      emit(additions[ix++])
    emit(w)
  }
  while (ix < additions.length) emit(additions[ix++])
  const attribution = confirmation
    ? '<!-- cos-confirmed-utterance: ' +
      Buffer.from(JSON.stringify(confirmation)).toString('base64url') +
      ' -->' +
      '\n'
    : ''
  const header = g2.header
    .replace(/^# (.+)$/m, '# $1 (Mac + G2)')
    .replace(/^(\| \*\*Source\*\* \|).*?\|$/m, '$1 Mac and G2 |')
  const markdown =
    header.trimEnd() +
    '\n\n' +
    MAC_G2_MARKER +
    '\n' +
    attribution +
    '<!-- g2-session: ' +
    g2.doc.sessionId +
    ' -->\n<!-- g2-session: ' +
    mac.doc.sessionId +
    ' -->\n\n## Transcript\n\n' +
    lines.join('\n') +
    '\n'
  if (existing !== null && existing !== markdown)
    reject(
      'A different consolidated transcript already exists; retained for review',
    )
  if (options.apply && existing === null) {
    const otherClaims = readdirSync(dirname(output))
      .filter((n) => n.endsWith('.md') && n !== name && !/ \d+\.md$/.test(n))
      .some((n) => {
        const content = textFile(join(dirname(output), n))
        return [g2.doc.sessionId, mac.doc.sessionId].some((id) =>
          content.includes('<!-- g2-session: ' + id + ' -->'),
        )
      })
    if (otherClaims) reject('Another meeting already claims a source')
    const tmp = output + '.' + randomUUID() + '.tmp'
    writeFileSync(tmp, markdown, { flag: 'wx', mode: 0o600 })
    try {
      linkSync(tmp, output)
    } catch (e) {
      if (
        (e as NodeJS.ErrnoException).code !== 'EEXIST' ||
        textFile(output) !== markdown
      )
        throw e
    } finally {
      unlinkSync(tmp)
    }
  }
  return {
    output,
    digest: hash(markdown),
    g2Words: primary.length,
    supplementalMacWords: additions.length,
    markdown,
  }
}
