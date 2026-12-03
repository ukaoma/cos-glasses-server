// Isolate native model loading and inference from the recorder's event loop.
// No audio, reference vectors or model files belong in package output or logs.
'use strict'
const fs = require('node:fs')
const crypto = require('node:crypto')
const path = require('node:path')
const { SpeakerEmbeddingExtractor } = require('sherpa-onnx-node')
const modelHash = 'd51abcf31717ef28162f26acb9d44dd4127c3d44c9b8624f699f3425daca8e77'
const rate = 16000
const windowSamples = 3 * rate
const digest = bytes => crypto.createHash('sha256').update(bytes).digest('hex')

function extractor(modelPath) {
  const stat = fs.statSync(modelPath)
  if (!stat.isFile() || stat.size > 110 * 1024 * 1024 || digest(fs.readFileSync(modelPath)) !== modelHash) throw Error('invalid verifier model')
  return new SpeakerEmbeddingExtractor({ model: modelPath, numThreads: 2, provider: 'cpu' })
}

function samples(wav) {
  if (wav.length < 44 || wav.length > 44 + 60 * rate * 2 || wav.toString('ascii', 0, 4) !== 'RIFF' ||
      wav.toString('ascii', 8, 16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== rate ||
      wav.readUInt16LE(34) !== 16 || wav.toString('ascii', 36, 40) !== 'data' ||
      wav.readUInt32LE(40) !== wav.length - 44 || (wav.length - 44) % 2) throw Error('expected 16 kHz mono PCM WAV')
  return Float32Array.from(new Int16Array(wav.buffer.slice(wav.byteOffset+44, wav.byteOffset+wav.length)), n => n / 32768)
}

function embedding(model, signal) {
  const stream = model.createStream()
  stream.acceptWaveform({ samples: signal, sampleRate: rate })
  stream.inputFinished()
  if (!model.isReady(stream)) throw Error('insufficient sample')
  const vector = model.compute(stream)
  const length = Math.hypot(...vector)
  if (!Number.isFinite(length) || length === 0) throw Error('invalid embedding')
  return Array.from(vector, n => n / length)
}

function sameVoice(a, b) {
  if (a.length !== b.length) return false
  const cosine = a.reduce((sum, n, i) => sum + n * b[i], 0)
  return (1 + cosine) / 2 >= 0.7
}

function verify(dir, ownerLabel, ownerName, wav) {
  const filename = path.join(dir, 'reference.json')
  if (fs.statSync(filename).size > 32 * 1024) return false
  const ref = JSON.parse(fs.readFileSync(filename, 'utf8'))
  if (!ownerLabel || !ownerName || ref.version !== 1 || ref.modelHash !== modelHash || ref.ownerLabel !== ownerLabel ||
      ref.ownerName !== ownerName || !Array.isArray(ref.embedding) || ref.embedding.length !== 192 ||
      !ref.embedding.every(Number.isFinite) || Math.abs(Math.hypot(...ref.embedding)-1) > 0.001) return false
  const signal = samples(wav)
  if (signal.length < windowSamples || signal.length > 30 * rate) return false
  const model = extractor(path.join(dir, 'model.onnx'))
  // NeMo verification compares (1 + cosine) / 2 with its published default of 0.7.
  // Require agreement over the full utterance and every overlapping three-second window.
  const matches = s => {
    const vec = embedding(model, s)
    return sameVoice(vec, ref.embedding)
  }
  if (!matches(signal)) return false
  if (signal.length === windowSamples) return true
  for (let end = windowSamples; end < signal.length; end += windowSamples / 2) {
    if (!matches(signal.subarray(end - windowSamples, end))) return false
  }
  return matches(signal.subarray(-windowSamples))
}
module.exports = { extractor, samples, embedding, modelHash, verify, sameVoice }
if (require.main === module) {
  try { process.stdout.write(verify(process.argv[2], process.argv[3], process.argv[4], fs.readFileSync(0)) ? 'match' : 'unknown') }
  catch { process.exitCode = 1 }
}
