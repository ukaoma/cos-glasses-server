// One shadow run, in process, against a fake fluidaudiocli. Importing server modules runs
// them, so the data dir is a scratch dir set before any import.
import { createHash } from 'node:crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { darwinUserTempDir } from './parakeet.js'

const scratch = mkdtempSync(join(tmpdir(), 'speaker-shadow-worker-'))
process.env.COS_DATA_DIR = join(scratch, 'data')

const { runShadowJob, SHADOW_TMP_PREFIX } = await import('./speaker-shadow-worker.js')
const { SHADOW_MODEL_ENTRIES, SHADOW_REVISION_MARKER } = await import('./speaker-shadow-models.js')
const { syntheticMeeting } = await import('./__fixtures__/speaker-shadow/synthetic-meeting.js')
const { writeFakeCli, writePassthroughSandbox } = await import('./__fixtures__/speaker-shadow/fake-cli.js')
type FakeCliMode = import('./__fixtures__/speaker-shadow/fake-cli.js').FakeCliMode
type ShadowJob = import('./speaker-shadow-worker.js').ShadowJob

const markers: string[] = []
afterAll(() => {
  // A mutant that disables the CLI deadline leaves the hung fake running; never leave it behind.
  for (const marker of markers) {
    if (!existsSync(marker)) continue
    for (const line of readFileSync(marker, 'utf8').split('\n').filter(Boolean)) {
      const pid = JSON.parse(line).pid
      if (typeof pid === 'number') { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } }
    }
  }
  rmSync(scratch, { recursive: true, force: true })
})

const sha = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex')
const okModels = async (dir: string) => ({ ok: true as const, dir, bytes: 0 })
let caseNo = 0

function setup(mode: FakeCliMode, options: { audioRoot?: string; base?: string } = {}) {
  const root = join(options.base ?? scratch, `case-${++caseNo}`)
  const cli = writeFakeCli(join(root, 'cli'), mode)
  markers.push(cli.marker)
  const meeting = syntheticMeeting()
  const audioDir = join(options.audioRoot ?? join(root, 'meeting-audio'), meeting.sessionId)
  writeFileSync(join(cli.fixtures, 'probe-target.txt'), audioDir)
  mkdirSync(audioDir, { recursive: true })
  for (const [idx, wav] of meeting.wavs) writeFileSync(join(audioDir, `chunk_${String(idx).padStart(4, '0')}.wav`), wav)
  const sidecarPath = join(root, 'recordings', 'meeting.g2-chunks.json')
  mkdirSync(join(root, 'recordings'), { recursive: true })
  writeFileSync(sidecarPath, JSON.stringify(meeting.sidecar))
  const modelsDir = join(root, 'models', 'speaker-diarization')
  mkdirSync(modelsDir, { recursive: true })
  const tmpRoot = join(root, 'tmp')
  mkdirSync(tmpRoot)
  const job: ShadowJob = {
    sessionId: meeting.sessionId, sidecarPath, audioDir, expectedLabelsHash: null,
    cliPath: cli.path, cliSha256: sha(cli.path), sandboxExec: writePassthroughSandbox(join(root, 'bin')),
    modelsDir, homeDir: join(root, 'home'), tmpRoot, cliTimeoutMs: 20_000,
  }
  const cliRuns = () => existsSync(cli.marker) ? readFileSync(cli.marker, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
  return { root, cli, job, meeting, cliRuns, tmpRoot }
}

describe('speaker shadow worker: one run', () => {
  it('proposes merges from the CLI output and removes its temp dir', async () => {
    const t = setup('success')
    const outcome = await runShadowJob(t.job, { verifyModels: okModels })
    expect(outcome.status).toBe('proposed')
    if (outcome.status !== 'proposed') return
    expect(outcome.proposals.accepted.map(a => [a.cluster, a.keepLabel, a.merge])).toEqual([
      ['S1', 'Voice 1', ['Voice 2', 'Voice 13']], ['S2', 'Voice 3', ['Voice 10']],
    ])
    expect(outcome.facts.originals).toBe(34)
    expect(outcome.facts.verifiedAgainstSidecar).toBe(34)
    expect(outcome.facts.unhashedOriginals).toBe(0)
    expect(outcome.facts.minutes).toBe(5.7)
    expect(outcome.facts.tool.flags).toEqual(['--mode', 'offline', '--overlapping-segments', '--export-embeddings'])
    expect(readdirSync(t.tmpRoot)).toEqual([])
    // The readable report: titled from the saved markdown (none here, so the file name), with chunk text.
    expect(outcome.report.title).toBe('meeting')
    expect(outcome.report.markdown).toContain('**13 voices would become 10.**')
    expect(outcome.paired).toMatchObject({ alignmentStatus: 'unpaired', candidateNominationAllowed: false, accuracyClaim: false, humanTruthClaim: false })
    expect(outcome.report.markdown).toContain('Paired G2 diagnostics')
    expect(outcome.report.markdown).toContain('Discovery:')
    expect(outcome.report.markdown).toContain('"synthetic chunk 4"')
    // The CLI got the private HOME and only the documented variables, never the server's.
    const [run] = t.cliRuns()
    expect(run.home).toBe(t.job.homeDir)
    expect(run.envKeys.filter((k: string) => !['HOME', 'CFFIXED_USER_HOME', 'TMPDIR', 'PATH', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'LC_CTYPE', 'PWD', 'SHLVL', '_', '__CF_USER_TEXT_ENCODING'].includes(k))).toEqual([])
    expect(run.args).toEqual(['process', expect.stringMatching(/timeline\.wav$/), '--mode', 'offline', '--output', expect.stringMatching(/native\.json$/), '--overlapping-segments', '--export-embeddings', expect.stringMatching(/embeddings\.json$/)])
    // The private HOME's model folder: links to the verified entries plus the revision marker.
    const folder = join(t.job.homeDir, 'Library', 'Application Support', 'FluidAudio', 'Models', 'speaker-diarization')
    for (const entry of SHADOW_MODEL_ENTRIES) expect(readlinkSync(join(folder, entry))).toBe(join(t.job.modelsDir, entry))
    expect(readFileSync(join(folder, '.fluidaudio-revision'), 'utf8')).toBe(SHADOW_REVISION_MARKER.content)
  })


  it('retains actual fake-CLI outputs through an explicit noncanonical temp-root alias', async () => {
    const t = setup('success')
    const aliasRoot = join(t.root, 'tmp-root-alias')
    symlinkSync(realpathSync(t.tmpRoot), aliasRoot, 'dir')
    expect(realpathSync(aliasRoot)).not.toBe(aliasRoot)
    const bridge = await import('./mac-speaker-call-producer-worker.js')
    const begin = vi.spyOn(bridge, 'beginMacSpeakerCallNative').mockReturnValue({} as any)
    const retainedPaths: string[] = []
    const retain = vi.spyOn(bridge, 'retainMacSpeakerCallNative').mockImplementation((_context, outputs) => {
      // Exercise the actual strict NOFOLLOW/fd/path reader on the real fake-CLI
      // files, rather than accepting an in-memory export or loosening its fence.
      expect(outputs).toMatchObject({ exitCode: 0, closed: true, networkDenied: true })
      for (const path of [outputs.nativePath, outputs.embeddingPath]) {
        expect(realpathSync(path)).toBe(path)
        expect(bridge.readMacSpeakerCallProducerFile(path, (path === outputs.nativePath ? 64 : 96) * 1024 * 1024)!.length).toBeGreaterThan(0)
        retainedPaths.push(path)
      }
      return { captureId: t.job.sessionId, path: '/synthetic-retained/receipt.json', sha256: 'a'.repeat(64) }
    })
    try {
      const outcome = await runShadowJob({ ...t.job, tmpRoot: aliasRoot, callProducer: {} as any, shadowLogRequested: false }, { verifyModels: okModels })
      expect(outcome.status).toBe('proposed')
      expect(outcome.status === 'proposed' && outcome.callProducerFailure).toBeUndefined()
      expect(outcome.status === 'proposed' && outcome.callProducerExport?.captureId).toBe(t.job.sessionId)
      expect(retainedPaths).toHaveLength(2)
      expect(t.cliRuns()).toHaveLength(1)
      for (const path of retainedPaths) expect(existsSync(path)).toBe(false)
    } finally { begin.mockRestore(); retain.mockRestore() }
  })

  it('returns the bounded export refusal after one successful native close', async () => {
    const t = setup('success')
    const bridge = await import('./mac-speaker-call-producer-worker.js')
    const begin = vi.spyOn(bridge, 'beginMacSpeakerCallNative').mockReturnValue({} as any)
    const retain = vi.spyOn(bridge, 'retainMacSpeakerCallNative').mockImplementation(() => { throw Error('PRIVATE retain refusal ' + 'x'.repeat(400)) })
    try {
      const outcome = await runShadowJob({ ...t.job, callProducer: {} as any, shadowLogRequested: false }, { verifyModels: okModels })
      expect(outcome.status).toBe('proposed')
      if (outcome.status !== 'proposed') return
      expect(outcome.callProducerExport).toBeUndefined()
      expect(outcome.callProducerFailure).toMatchObject({ stage: 'retain', reason: expect.stringContaining('PRIVATE retain refusal') })
      expect(outcome.callProducerFailure!.reason.length).toBe(200)
      expect(t.cliRuns()).toHaveLength(1)
      expect(readdirSync(t.tmpRoot)).toEqual([])
    } finally { begin.mockRestore(); retain.mockRestore() }
  })

  it('a crashing CLI is a failure with its stderr tail', async () => {
    const t = setup('crash')
    const outcome = await runShadowJob(t.job, { verifyModels: okModels })
    expect(outcome).toMatchObject({ status: 'failed', reason: 'cli_failed' })
    expect(outcome.status === 'failed' && outcome.detail).toMatch(/exit 1: .*boom/)
    expect(readdirSync(t.tmpRoot)).toEqual([])
  })

  it('a hung CLI is killed at its deadline', async () => {
    const t = setup('hang')
    const outcome = await runShadowJob({ ...t.job, cliTimeoutMs: 1_500 }, { verifyModels: okModels })
    expect(outcome).toMatchObject({ status: 'failed', reason: 'cli_timeout' })
    const pid = t.cliRuns()[0].pid
    expect(() => process.kill(pid, 0)).toThrow()
    expect(readdirSync(t.tmpRoot)).toEqual([])
  }, 15_000)

  it('a CLI that rejects an option is reported as unsupported', async () => {
    const t = setup('unknown_option')
    expect(await runShadowJob(t.job, { verifyModels: okModels })).toMatchObject({ status: 'failed', reason: 'cli_unsupported' })
  })

  it('unreadable CLI output is a failure, never a partial record', async () => {
    const t = setup('bad_json')
    expect(await runShadowJob(t.job, { verifyModels: okModels })).toMatchObject({ status: 'failed', reason: 'bad_cli_output' })
  })

  it('missing models skip the run before the CLI is touched (the real verifier)', async () => {
    const t = setup('success')
    expect(await runShadowJob(t.job)).toMatchObject({ status: 'skipped', reason: 'models_missing' })
    expect(t.cliRuns()).toEqual([])
  })

  it('labels that changed after finalize skip the run (a correction already landed)', async () => {
    const t = setup('success')
    expect(await runShadowJob({ ...t.job, expectedLabelsHash: '0'.repeat(64) }, { verifyModels: okModels })).toMatchObject({ status: 'skipped', reason: 'labels_changed' })
    expect(t.cliRuns()).toEqual([])
  })

  it('a meeting that is not finalized is skipped', async () => {
    const t = setup('success')
    writeFileSync(t.job.sidecarPath, JSON.stringify({ ...t.meeting.sidecar, finalizationState: 'ops_pending' }))
    expect(await runShadowJob(t.job, { verifyModels: okModels })).toMatchObject({ status: 'skipped', reason: 'not_finalized' })
  })

  it('an original that no longer matches its sidecar hash is skipped', async () => {
    const t = setup('success')
    const wav = join(t.job.audioDir, 'chunk_0003.wav')
    const bytes = readFileSync(wav); bytes[100] ^= 0xff; writeFileSync(wav, bytes)
    expect(await runShadowJob(t.job, { verifyModels: okModels })).toMatchObject({ status: 'skipped', reason: 'audio_drift' })
    expect(t.cliRuns()).toEqual([])
  })

  it('a missing original is skipped with the count', async () => {
    const t = setup('success')
    unlinkSync(join(t.job.audioDir, 'chunk_0007.wav'))
    expect(await runShadowJob(t.job, { verifyModels: okModels })).toMatchObject({ status: 'skipped', reason: 'audio_missing', detail: '1 original chunk WAVs missing' })
  })

  it('a CLI that changed since the scheduler verified it is not run', async () => {
    const t = setup('success')
    expect(await runShadowJob({ ...t.job, cliSha256: 'f'.repeat(64) }, { verifyModels: okModels })).toMatchObject({ status: 'skipped', reason: 'cli_changed' })
    expect(t.cliRuns()).toEqual([])
  })

  it('a CLI build without the flags it needs is skipped once, not failed into the breaker', async () => {
    const t = setup('success')
    const { cliMissingFlags } = await import('./speaker-shadow-worker.js')
    // The fake carries both flags in its wrapper text; a copy without them stands in for an old build.
    const old = join(t.root, 'cli', 'old-fluidaudiocli')
    writeFileSync(old, readFileSync(t.cli.path, 'utf8').replaceAll('--export-embeddings', '--x').replaceAll('--overlapping-segments', '--y'))
    expect(await cliMissingFlags(t.cli.path)).toEqual([])
    expect(await cliMissingFlags(old)).toEqual(['--export-embeddings', '--overlapping-segments'])
    expect(await runShadowJob({ ...t.job, cliPath: old, cliSha256: sha(old) }, { verifyModels: okModels })).toMatchObject({ status: 'skipped', reason: 'cli_lacks_flags' })
    expect(t.cliRuns()).toEqual([])
  })

  it('no sandbox-exec, no run', async () => {
    const t = setup('success')
    expect(await runShadowJob({ ...t.job, sandboxExec: join(t.root, 'no-such-sandbox-exec') }, { verifyModels: okModels })).toMatchObject({ status: 'failed', reason: 'sandbox_unavailable' })
    expect(t.cliRuns()).toEqual([])
  })

  it.skipIf(!existsSync('/usr/bin/sandbox-exec'))('under the real sandbox the CLI has no network and cannot write next to the meeting audio', async () => {
    // The meeting audio must sit OUTSIDE the per-user temp dir (os.tmpdir() is inside it, and the
    // profile lets the CLI write there for MPSGraph), as <data>/meeting-audio does in production.
    const audioRoot = mkdtempSync('/tmp/speaker-shadow-probe-')
    // The fake CLI appends its run marker beside itself, and the profile allows writes only in the
    // real per-user temp dir (getconf DARWIN_USER_TEMP_DIR). The release runner points TMPDIR at
    // /tmp, which put the fake's own files outside it and failed the run before the probe; keep them there.
    const base = mkdtempSync(join(darwinUserTempDir() ?? tmpdir(), 'speaker-shadow-sandbox-'))
    try {
      const t = setup('probe', { audioRoot, base })
      const outcome = await runShadowJob({ ...t.job, sandboxExec: '/usr/bin/sandbox-exec' }, { verifyModels: okModels })
      expect(outcome.status).toBe('proposed')
      const probe = t.cliRuns().find(r => r.probe)?.probe
      expect(probe.network).not.toBe('connected')
      expect(probe.audioWrite).toBe('EPERM')
      expect(probe.workWrite).toBe('allowed')
      expect(existsSync(join(t.job.audioDir, 'written-by-cli.txt'))).toBe(false)
    } finally { rmSync(audioRoot, { recursive: true, force: true }); rmSync(base, { recursive: true, force: true }) }
  }, 20_000)

  it('names its temp dir with the prefix the boot sweep removes', () => {
    expect(SHADOW_TMP_PREFIX).toBe('cos-speaker-shadow-')
    expect(lstatSync(scratch).isDirectory()).toBe(true)
  })
})

describe('speaker shadow worker: opt-in step ratio (COS_SPEAKER_SHADOW_STEP_RATIO)', () => {
  const DEFAULT_ARGS = ['process', 'w.wav', '--mode', 'offline', '--output', 'n.json', '--overlapping-segments', '--export-embeddings', 'e.json']
  const DEFAULT_FLAGS = ['--mode', 'offline', '--overlapping-segments', '--export-embeddings']

  it('parses only a plain decimal above 0 and at most 1', async () => {
    const { parseShadowStepRatio } = await import('./speaker-shadow-worker.js')
    for (const raw of [undefined, '', '   ']) expect(parseShadowStepRatio(raw)).toEqual({ stepRatio: null, invalid: null })
    expect(parseShadowStepRatio('0.1')).toEqual({ stepRatio: 0.1, invalid: null })
    expect(parseShadowStepRatio(' .25 ')).toEqual({ stepRatio: 0.25, invalid: null })
    expect(parseShadowStepRatio('1')).toEqual({ stepRatio: 1, invalid: null })
    for (const raw of ['0', '0.0', '-0.1', '1.01', '2', 'fast', '1e-1', '0x1', 'NaN', 'Infinity', '0.1.2', '+0.5']) {
      expect(parseShadowStepRatio(raw)).toEqual({ stepRatio: null, invalid: raw })
    }
  })

  it('unset keeps the exact default args and flags; a valid ratio appends --step-ratio; an invalid one is ignored', async () => {
    const { shadowCliArgs, shadowToolFlags } = await import('./speaker-shadow-worker.js')
    expect(shadowCliArgs('w.wav', 'n.json', 'e.json')).toEqual(DEFAULT_ARGS)
    expect(shadowToolFlags()).toEqual(DEFAULT_FLAGS)
    expect(shadowCliArgs('w.wav', 'n.json', 'e.json', 0.1)).toEqual([...DEFAULT_ARGS, '--step-ratio', '0.1'])
    expect(shadowToolFlags(0.1)).toEqual([...DEFAULT_FLAGS, '--step-ratio', '0.1'])
    expect(shadowCliArgs('w.wav', 'n.json', 'e.json', 1)).toEqual([...DEFAULT_ARGS, '--step-ratio', '1'])
    for (const bad of [0, -0.1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '0.1' as unknown as number]) {
      expect(shadowCliArgs('w.wav', 'n.json', 'e.json', bad)).toEqual(DEFAULT_ARGS)
      expect(shadowToolFlags(bad)).toEqual(DEFAULT_FLAGS)
    }
  })

  it('a job with a step ratio runs the CLI with it and records it in tool.flags', async () => {
    const t = setup('success')
    const outcome = await runShadowJob({ ...t.job, stepRatio: 0.1 }, { verifyModels: okModels })
    expect(outcome.status).toBe('proposed')
    if (outcome.status !== 'proposed') return
    const [run] = t.cliRuns()
    expect(run.args).toEqual(['process', expect.stringMatching(/timeline\.wav$/), '--mode', 'offline', '--output', expect.stringMatching(/native\.json$/), '--overlapping-segments', '--export-embeddings', expect.stringMatching(/embeddings\.json$/), '--step-ratio', '0.1'])
    expect(outcome.facts.tool.flags).toEqual([...DEFAULT_FLAGS, '--step-ratio', '0.1'])
    expect(readdirSync(t.tmpRoot)).toEqual([])
  })

  it('an out-of-range number in the job is ignored: the default args and flags', async () => {
    const t = setup('success')
    const outcome = await runShadowJob({ ...t.job, stepRatio: 7 }, { verifyModels: okModels })
    expect(outcome.status).toBe('proposed')
    if (outcome.status !== 'proposed') return
    const [run] = t.cliRuns()
    expect(run.args).not.toContain('--step-ratio')
    expect(run.args).toHaveLength(9)
    expect(outcome.facts.tool.flags).toEqual(DEFAULT_FLAGS)
  })

  it('a CLI without --step-ratio is skipped when the ratio is set, and still runs the default when it is not', async () => {
    const t = setup('success')
    const old = join(t.root, 'cli', 'no-step-ratio-fluidaudiocli')
    writeFileSync(old, readFileSync(t.cli.path, 'utf8').replaceAll('--step-ratio', '--z'))
    chmodSync(old, 0o755)
    expect(await runShadowJob({ ...t.job, cliPath: old, cliSha256: sha(old), stepRatio: 0.1 }, { verifyModels: okModels })).toMatchObject({ status: 'skipped', reason: 'cli_lacks_flags', detail: expect.stringContaining('--step-ratio') })
    expect(t.cliRuns()).toEqual([])
    expect(await runShadowJob({ ...t.job, cliPath: old, cliSha256: sha(old) }, { verifyModels: okModels })).toMatchObject({ status: 'proposed' })
  })
})
