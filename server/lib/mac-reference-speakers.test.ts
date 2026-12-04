import { createHash } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'

const data = mkdtempSync(join(tmpdir(), 'mac-reference-check-'))
vi.stubEnv('COS_DATA_DIR', data)
vi.stubEnv('COS_MAC_REFERENCE_SPEAKERS', '1')
const vector = Array.from({length:192}, (_,i) => Number(i === 0))
const profiles = JSON.stringify({profiles:[{name:'Alex A',embeddings:[vector]}, {name:'Sam B',embeddings:[vector]}]})
const hash = (text: string) => createHash('sha256').update(text).digest('hex')
const references = JSON.stringify({version:1,profileSHA256:hash(profiles),references:['Alex A','Sam B'].flatMap(name =>
  ['a','b'].map(id => ({name,meeting:name+id,centroid:vector})))})
writeFileSync(join(data,'voice-profiles.json'), profiles)
writeFileSync(join(data,'mac-reference-speakers.json'), references)
const {confirmedMacReferences} = await import('./mac-reference-speakers.js')
afterAll(() => vi.unstubAllEnvs())

function rows() {
  return Array.from({length:6}, (_,chunkIndex) => {
    const audio = hash(String(chunkIndex))
    const chunk = {text:'speech',speaker:'Ext',canonical:true,speakerPolicy:'high-confidence',
      elapsed:chunkIndex*6000,audioDurationMs:6000,audioSha256:audio,diarizer:{tracks:1},segments:[{speaker:'Ext'}],
      referenceVote:{name:'Alex A',audio,cohort:hash(references),lead:0.2}}
    return {chunkIndex,chunk}
  })
}
test('waits for six distinct, adjacent originals and never carries the name into the next turn', () => {
  const clips = rows()
  expect(confirmedMacReferences(clips.slice(0,5)).size).toBe(0)
  const changed = {...clips[5],chunkIndex:6,chunk:{...clips[5].chunk,elapsed:36000,referenceVote:undefined}}
  expect([...confirmedMacReferences([...clips,changed]).keys()]).toEqual([0,1,2,3,4,5])
})
test.each(['gap','duplicate','anonymous','mixed','human','new-cohort','hash','close-runner'])('withholds on %s', kind => {
  const clips = rows(), c = clips[2].chunk
  if (kind === 'gap') c.elapsed++
  if (kind === 'duplicate') c.referenceVote.audio = c.audioSha256 = clips[0].chunk.audioSha256
  if (kind === 'anonymous') c.speakerPolicy='anonymous'
  if (kind === 'mixed') c.diarizer.tracks=2
  if (kind === 'human') Object.assign(c,{manuallyCorrected:true})
  if (kind === 'new-cohort') c.referenceVote.cohort=hash('another cohort')
  if (kind === 'close-runner') clips.forEach(r => { r.chunk.referenceVote.lead = 0.02 })
  if (kind === 'hash') c.referenceVote.audio=hash('another clip')
  expect(confirmedMacReferences(clips).size).toBe(0)
})
test('withdraws previously confirmed names if the shared enrollment changes', () => {
  const clips = rows()
  expect(confirmedMacReferences(clips).size).toBe(6)
  const path = join(data, 'voice-profiles.json')
  try {
    writeFileSync(path, JSON.stringify({profiles:[{name:'Alex A',embeddings:[vector]}]}))
    expect(confirmedMacReferences(clips).size).toBe(0)
  } finally {
    writeFileSync(path, profiles)
  }
})
