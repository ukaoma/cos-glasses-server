// What actually ships, asked of npm rather than of the config files.
//
// What decides the tarball, measured with npm 11.3.0 on 2026-12-08 (7.0.132):
//   - package.json `files[]` decides. A `!path` entry there drops a file.
//   - The ROOT `.npmignore` does not drop anything `files[]` includes: a root line
//     for README.md, server/lib/atomic-fs.ts or server/lib/local-models.json left
//     each one in the tarball. Its lines today repeat `files[]` and change nothing.
//   - A `.npmignore` INSIDE an included folder does apply: server/lib/.npmignore
//     naming local-models.json dropped it.
// So an exclusion added only to the root `.npmignore` is a silent no-op, and a
// nested `.npmignore` can drop a file nobody meant to drop. `npm pack --dry-run`
// is the only authority, and it runs in under half a second.
//
// This is the check that would have caught 6.16.0 shipping without silero_vad.onnx
// ("audio passes through untrimmed") and without the cursor files.
import { describe, expect, it } from 'vitest'
import { execFileSync } from 'node:child_process'
import { resolve } from 'node:path'

const REPO_ROOT = resolve(new URL('.', import.meta.url).pathname, '..', '..')

function packedFiles(): string[] {
  const raw = execFileSync('npm', ['pack', '--dry-run', '--json'], {
    cwd: REPO_ROOT,
    encoding: 'utf-8',
    maxBuffer: 32 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  return (JSON.parse(raw) as Array<{ files: Array<{ path: string }> }>)[0].files.map(f => f.path)
}

describe('npm tarball contents', () => {
  const files = packedFiles()

  it('ships the Silero VAD weights — trimSilence is not optional', () => {
    expect(files).toContain('server/models/silero_vad.onnx')
  })

  it('does NOT ship the ~26 MB voiceprint model', () => {
    // Deliberate: it lives in ~/.cos-glasses/models/ so it survives generation
    // swaps. Bundling it would also add 26 MB to every install that never
    // enables diarization.
    expect(files.filter(f => f.includes('3dspeaker'))).toEqual([])
  })

  it('ships no model file other than Silero', () => {
    expect(files.filter(f => f.startsWith('server/models/'))).toEqual(['server/models/silero_vad.onnx'])
  })

  it('ships the runtime modules the speaker feature needs', () => {
    // A module present in the repo but absent from the tarball is the 6.16.0
    // failure mode: the import graph breaks only on a managed install.
    for (const mod of [
      'server/lib/voice-profile-store.ts',
      'server/lib/speaker-calibration-log.ts',
      'server/lib/audio-retention.ts',
      'server/lib/speaker-embeddings.ts',
      'server/lib/atomic-fs.ts',
      'server/routes/voice.ts',
    ]) {
      expect(files, `${mod} must be in the tarball`).toContain(mod)
    }
  })

  it('ships the bundled recommended-model list and the modules that read it', () => {
    // 7.0.132: the floor of the local model list (remote, then cache, then bundled). Kept outside server/data/,
    // which is runtime state and never ships, so an ignore rule there cannot drop it; this pins that it ships.
    for (const file of [
      'server/lib/local-models.json',
      'server/lib/local-models-list.ts',
      'server/lib/local-models.ts',
      'server/lib/ollama-pull.ts',
      'server/lib/ollama-stream-fetch.ts',
      'server/routes/ollama-library.ts',
    ]) {
      expect(files, `${file} must be in the tarball`).toContain(file)
    }
  })

  it('ships no test files and no private data', () => {
    expect(files.filter(f => f.endsWith('.test.ts'))).toEqual([])
    expect(files.filter(f => f.startsWith('server/data/'))).toEqual([])
    expect(files.filter(f => f.startsWith('server/certs/'))).toEqual([])
    // The real profile must never be packaged; only the example.
    expect(files.filter(f => f.endsWith('.cos-profile.json'))).toEqual([])
    // 7.0.55 (the lead 12:2x): no test fixture ships; the routes golden G2 filing fixture is a synthetic transcript with
    // identifying metadata. Its source stays for g2-filing-golden.test.ts, which reads it from the tree.
    expect(files.filter(f => f.includes('/__fixtures__/'))).toEqual([])
  })
})
