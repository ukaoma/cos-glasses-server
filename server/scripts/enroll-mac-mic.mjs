// Run from the installed package with node --import tsx/esm server/scripts/enroll-mac-mic.mjs.
import fs from 'node:fs'
import path from 'node:path'
import verifier from '../lib/mac-mic-owner-worker.cjs'
import { dataPath } from '../lib/data-dir.ts'
import { getOwnerName, getOwnerSpeakerLabel } from '../lib/profile.ts'

function enroll([modelFile, ...confirmedFiles]) {
  if (!modelFile || confirmedFiles.length < 2 || confirmedFiles.length > 10) {
    throw Error('Supply the pinned TitaNet model and two to ten confirmed owner-only microphone WAV files.')
  }
  const directory = dataPath('mac-mic-owner')
  if (fs.existsSync(directory)) throw Error('An enrollment already exists. Archive it before replacing it.')
  const ownerName = getOwnerName()
  const ownerLabel = getOwnerSpeakerLabel()
  if (ownerName === 'User' || !ownerLabel.trim()) throw Error('Configure your COS owner profile first.')
  if (fs.statSync(modelFile).size > 110 * 1024 * 1024) throw Error('Unexpected model size.')
  const stage = fs.mkdtempSync(directory + '-')
  try {
    const target = path.join(stage, 'model.onnx')
    fs.copyFileSync(modelFile, target)
    fs.chmodSync(target, 0o600)
    const model = verifier.extractor(target)
    const parts = confirmedFiles.map(file => {
      if (fs.statSync(file).size > 44 + 32000 * 60) throw Error('Reference exceeds 60 seconds.')
      return verifier.samples(fs.readFileSync(file))
    })
    const length = parts.reduce((sum, p) => sum + p.length, 0)
    if (length > 60 * 16000 || parts.some(p => p.length < 3 * 16000)) throw Error('Each reference needs at least three seconds. Supply at most one minute in total.')
    const vectors = parts.map(p => verifier.embedding(model, p))
    for (const [i, vector] of vectors.entries()) {
      for (const other of vectors.slice(i + 1)) {
        if (!verifier.sameVoice(vector, other)) throw Error('Reference speakers disagree. Use clean samples of the same person.')
      }
    }
    const combined = new Float32Array(length)
    let offset = 0
    for (const part of parts) { combined.set(part, offset); offset += part.length }
    const reference = { version: 1, modelHash: verifier.modelHash, ownerLabel, ownerName, embedding: verifier.embedding(model, combined) }
    fs.writeFileSync(path.join(stage, 'reference.json'), JSON.stringify(reference), {mode: 0o600})
    fs.renameSync(stage, directory)
  } finally { fs.rmSync(stage, { recursive: true, force: true }) }
  console.log('Local Mac microphone verification is enrolled.')
}
try { enroll(process.argv.slice(2)) } catch (error) { console.error(error.message); process.exitCode = 1 }
