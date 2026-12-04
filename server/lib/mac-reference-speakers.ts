// Opt-in Mac playback verifier. The full shared voice directory proposes a
// candidate. Two independent source meetings must both corroborate it.
import { createHash } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { BatchResult } from './batch-transcript-quality.js'
import { readPcm16Mono } from './nemotron-segments.js'
import { checkSpeakerName } from './speaker-name.js'
import { canProjectMacSpeakerChunk } from './mac-speaker-live-projection.js'
import { isMacSpeakerHumanProtected } from './mac-speaker-protection.js'
import { dataPath } from './data-dir.js'
import { computeCentroid, extractEmbedding, rawCosineSimilarity } from './speaker-embeddings.js'

type Reference = { name: string; meeting: string; centroid: number[] }
type Cohort = { version: 1; profileSHA256: string; references: Reference[] }
export type ReferenceVote = { name: string; cohort: string; audio: string; lead: number }
type Clip = {
  text: string; speaker: string; speakerPolicy?: string; canonical?: boolean; elapsed: number
  audioDurationMs?: number; audioSha256?: string; diarizer?: { tracks?: number }
  segments?: { speaker: string }[]; referenceVote?: ReferenceVote
}
type Row = { chunkIndex: number; chunk: Clip }
export const unnamedMacVoice = (s: string) => /^(Ext|Unknown|Unidentified|Voice [1-9]\d*)$/.test(s)
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex')
function eligible(c: Clip) {
  return c.canonical === true && c.speakerPolicy === 'high-confidence' && c.audioDurationMs === 6000
    && !!c.text.trim() && canProjectMacSpeakerChunk(c) && c.diarizer?.tracks === 1
    && c.segments?.length === 1 && c.segments[0].speaker === c.speaker
}
function makeMatcher(profileBytes: Buffer, refBytes: Buffer) {
  const table: Cohort = JSON.parse(refBytes.toString())
  if (table.version !== 1 || table.profileSHA256 !== digest(profileBytes)) throw Error('reference profiles changed')
  const profiles: {name: string; embeddings: number[][]}[] = JSON.parse(profileBytes.toString()).profiles
  const enrolled = new Map(profiles.map(p => [p.name, computeCentroid(p.embeddings)]))
  if (enrolled.size !== profiles.length || enrolled.size < 2) throw Error('invalid speaker cohort')
  const meetings = new Set<string>()
  const refs = table.references.map(r => {
    if (!enrolled.has(r.name) || !r.meeting || !checkSpeakerName(r.name).ok || /[\[\]\r\n]/.test(r.name)
      || meetings.has(r.meeting) || r.centroid.length !== 192 || !r.centroid.every(Number.isFinite)) throw Error('invalid reference')
    meetings.add(r.meeting)
    return {name: r.name, centroid: Float32Array.from(r.centroid)}
  })
  const cohort = digest(refBytes)
  return {cohort, vote(vector: Float32Array, audio: string): ReferenceVote | undefined {
    if (vector.length !== 192) return
    const ranked = [...enrolled].map(([name, v]) => ({name, score: rawCosineSimilarity(vector, v)})).sort((a,b) => b.score-a.score)
    const first = ranked[0]
    if (first.score < 0.55 || first.score === ranked[1].score) return
    const own: number[] = [], others: number[] = []
    for (const r of refs) (r.name === first.name ? own : others).push(rawCosineSimilarity(vector, r.centroid))
    if (own.length < 2 || others.length < 2) return
    const weakest = Math.min(...own)
    if (weakest >= 0.63 && weakest - Math.max(...others) >= 0.12) return {name: first.name, cohort, audio, lead: first.score - ranked[1].score}
  }}
}
let cache: {stamp: string; matcher: ReturnType<typeof makeMatcher>} | undefined
function matcher() {
  if (process.env.COS_MAC_REFERENCE_SPEAKERS !== '1') return
  try {
    const ref = dataPath('mac-reference-speakers.json'), profiles = dataPath('voice-profiles.json')
    const stamp = [ref,profiles].map(path => {
      const s = statSync(path,{bigint:true})
      if (!s.isFile() || s.size > 32n*1024n*1024n) throw Error('invalid reference file')
      return [path,s.ino,s.ctimeNs,s.size].join(':')
    }).join('|')
    if (cache?.stamp !== stamp) cache = {stamp, matcher: makeMatcher(readFileSync(profiles),readFileSync(ref))}
    return cache.matcher
  } catch { cache = undefined; return }
}
export function macReferenceVote(chunk: Clip, wav: Buffer) {
  if (process.env.COS_MAC_REFERENCE_SPEAKERS !== '1' || !eligible(chunk)) return
  const m = matcher()
  if (!m || wav.length !== 192044 || digest(wav) !== chunk.audioSha256) return
  const vector = extractEmbedding(wav)
  if (vector) return m.vote(vector, chunk.audioSha256!)
}
export function confirmedMacReferences(rows: readonly Row[]) {
  const labels = new Map<number,string>()
  const m = matcher()
  if (!m) return labels
  let run: Row[] = []
  for (const row of rows) {
    const c = row.chunk, vote = c.referenceVote, prior = run.at(-1)
    if (!vote || !eligible(c) || vote.cohort !== m.cohort || vote.audio !== c.audioSha256) { run = []; continue }
    if (prior && (row.chunkIndex !== prior.chunkIndex + 1 || c.elapsed !== prior.chunk.elapsed + 6000
       || prior.chunk.referenceVote?.name !== vote.name)) run = []
    run.push(row)
    if (run.length > 6) run.shift()
    if (run.length === 6 && new Set(run.map(r => r.chunk.audioSha256)).size === 6
      && run.reduce((sum,r) => sum + r.chunk.referenceVote!.lead, 0) / run.length >= 0.05) {
      for (const hit of run) labels.set(hit.chunkIndex, vote.name)
    }
  }
  return labels
}

export function referenceJournalFields(rows: readonly Row[]) {
  const labels = confirmedMacReferences(rows)
  if (!labels.size) return {}
  return { macReferenceLabels: rows.filter(r => labels.has(r.chunkIndex)).map(r => ({
    i: r.chunkIndex, audio: r.chunk.audioSha256, name: labels.get(r.chunkIndex)
  })) }
}

// Batch words use the concatenated PCM clock, including silent input. If a
// segment's exact source clock is unavailable, leave all of its labels alone.
export function projectReferenceBatch(segments: BatchResult[], rows: readonly Row[], audioDir: string): BatchResult[] {
  const labels = confirmedMacReferences(rows)
  if (!labels.size) return segments
  const byIndex = new Map(rows.map(r => [r.chunkIndex, r.chunk]))
  return segments.map(segment => {
    const {startChunkIdx: first, endChunkIdx: last} = segment.segment
    if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || last < first || last-first > 512
      || ![...labels.keys()].some(i => first <= i && i <= last)) return segment
    const ranges: {from: number; to: number; name?: string}[] = []
    let at = 0
    try {
      for (let i=first; i<=last; i++) {
        const file = join(audioDir, 'chunk_'+String(i).padStart(4,'0')+'.wav')
        if (statSync(file).size > 960044) return segment
        const wav = readFileSync(file), pcm = readPcm16Mono(wav)
        if (!pcm || pcm.sampleRate !== 16000 || !pcm.pcm.length) return segment
        if (labels.has(i) && digest(wav) !== byIndex.get(i)?.audioSha256) return segment
        const to = at + pcm.pcm.length / 32000
        ranges.push({from:at,to,name:labels.get(i)})
        at = to
      }
    } catch { return segment }
    return {...segment, speakerWords: segment.speakerWords.map(word => {
      if (isMacSpeakerHumanProtected(word) || !unnamedMacVoice(word.speaker) || !(word.start >= 0 && word.end > word.start && word.end <= at)) return word
      const overlap = ranges.filter(r => word.start < r.to && word.end > r.from)
      const name = overlap[0]?.name
      return name && overlap.every(r => r.name === name) ? {...word,speaker:name} : word
    })}
  })
}
