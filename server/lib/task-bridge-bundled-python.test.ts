// 7.0.131: the Python that COS Control bundles (COS_BUNDLED_PYTHON) runs portable Work on a Mac whose only Python is
// Apple's 3.9 (Chelsie, 2026-12-07). Order: installed bridge, then an explicit COS_TASK_PYTHON alone, then the bundled
// one, then Homebrew, then /usr/bin/python3. The 3.10 probe, -I -S -B, the manifest checksums and the stripped child
// environment are unchanged and still apply to the bundled interpreter.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
vi.mock('./python-bridge.js', () => ({ pythonBridgeAvailable: vi.fn(() => false), callPython: vi.fn(async () => ({ legacy: true })) }))
import { callTaskBridge, portablePythonCandidates, taskBridgeAvailable, taskBridgeUnavailableMessage } from './task-bridge.js'
import { callPython, pythonBridgeAvailable } from './python-bridge.js'

// A real 3.10+ interpreter on this Mac, by its resolved Cellar path: the Homebrew candidate paths themselves are what
// the clean-Mac test hides, so a stand-in for the bundled Python must not go through them.
const REAL_PYTHON = realpathSync('/opt/homebrew/bin/python3')
const APPLE_PYTHON = '/usr/bin/python3'
let root: string, operations: string
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'bundled-python-'))); operations = join(root, 'operations'); mkdirSync(operations)
  vi.stubEnv('COS_PORTABLE_TASKS', '1'); vi.stubEnv('COS_SCRIPTS_DIR', ''); vi.stubEnv('COS_TASK_PYTHON', ''); vi.stubEnv('COS_BUNDLED_PYTHON', '')
  vi.stubEnv('COS_ENTRYPOINT', ''); vi.stubEnv('COS_OPERATIONS_DIR', operations); vi.stubEnv('COS_TASK_LOCK_STORE', join(root, 'locks.json'))
  vi.stubEnv('COS_PROFILE_PATH', join(root, 'profile.json')); writeFileSync(join(root, 'profile.json'), JSON.stringify({ domains: ['business'], owner_name: 'Chelsie' }))
  vi.mocked(pythonBridgeAvailable).mockReturnValue(false); vi.mocked(callPython).mockClear()
})
afterEach(() => { vi.unstubAllEnvs(); rmSync(root, { recursive: true, force: true }) })

/** An interpreter at a fresh path that writes one line per launch, then runs `target`. */
function recordingPython(name: string, target: string) {
  const dir = join(root, name, 'bin'); mkdirSync(dir, { recursive: true })
  const exe = join(dir, 'python3.12'), log = join(root, `${name}.log`)
  writeFileSync(exe, `#!/bin/sh\necho "$*" >> '${log}'\nexec '${target}' "$@"\n`); chmodSync(exe, 0o755)
  return { exe, launches: () => { try { return readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) } catch { return [] } } }
}

it('orders the bundled Python after an explicit COS_TASK_PYTHON and before Homebrew and Apple', () => {
  const plain = portablePythonCandidates({})
  expect(plain[0]).toBe('/opt/homebrew/bin/python3'); expect(plain.at(-1)).toBe(APPLE_PYTHON)
  const bundled = portablePythonCandidates({ COS_BUNDLED_PYTHON: '/b/bin/python3.12' })
  expect(bundled[0]).toBe('/b/bin/python3.12'); expect(bundled.slice(1)).toEqual(plain)
  expect(portablePythonCandidates({ COS_BUNDLED_PYTHON: '/b/bin/python3.12', COS_TASK_PYTHON: '/custom/python' })).toEqual(['/custom/python'])
  expect(portablePythonCandidates({ COS_BUNDLED_PYTHON: '' })).toEqual(plain)
})

it('runs Work on the bundled Python when it passes the probe, never Homebrew', async () => {
  const bundled = recordingPython('bundled', REAL_PYTHON); vi.stubEnv('COS_BUNDLED_PYTHON', bundled.exe)
  expect(taskBridgeAvailable()).toBe(true)
  expect(await callTaskBridge(['task-capture', 'business', '--section', 'inbox'], 12000, 'Bundled capture')).toMatchObject({ ok: true })
  const launches = bundled.launches()
  expect(launches[0]).toMatch(/^-I -S -c import sys/)                       // the 3.10 probe, unchanged
  expect(launches.some(line => line.startsWith('-I -S -B ') && line.includes('task_bridge.py') && line.endsWith('task-capture business --section inbox'))).toBe(true)
})

it('an explicit COS_TASK_PYTHON still wins over the bundled one', async () => {
  const bundled = recordingPython('bundled', REAL_PYTHON), explicit = recordingPython('explicit', REAL_PYTHON)
  vi.stubEnv('COS_BUNDLED_PYTHON', bundled.exe); vi.stubEnv('COS_TASK_PYTHON', explicit.exe)
  expect(await callTaskBridge(['task-capture', 'business', '--section', 'inbox'], 12000, 'Explicit capture')).toMatchObject({ ok: true })
  expect(explicit.launches().some(line => line.includes('task-capture'))).toBe(true); expect(bundled.launches()).toEqual([])
})

it('the installed COS bridge still wins over the bundled Python', async () => {
  const bundled = recordingPython('bundled', REAL_PYTHON); vi.stubEnv('COS_BUNDLED_PYTHON', bundled.exe)
  vi.mocked(pythonBridgeAvailable).mockReturnValue(true)
  expect(await callTaskBridge(['task-work-capabilities'])).toEqual({ legacy: true }); expect(callPython).toHaveBeenCalled(); expect(bundled.launches()).toEqual([])
})

it('a bundled Python below 3.10 is refused by the probe and Homebrew still works', async () => {
  const old = recordingPython('apple-only', APPLE_PYTHON); vi.stubEnv('COS_BUNDLED_PYTHON', old.exe)
  expect(await callTaskBridge(['task-capture', 'business', '--section', 'inbox'], 12000, 'Homebrew capture')).toMatchObject({ ok: true })
  expect(old.launches()).toHaveLength(1); expect(old.launches()[0]).toMatch(/^-I -S -c /)   // probed once, never asked to run Work
  expect(readFileSync(join(operations, 'business/tasks.md'), 'utf8')).toContain('Homebrew capture')
})

it('a server that COS Control runs never tells its user to use Terminal or Homebrew', async () => {
  vi.stubEnv('COS_TASK_PYTHON', join(root, 'missing-python')); vi.stubEnv('COS_ENTRYPOINT', 'cos-control')
  const message = taskBridgeUnavailableMessage()
  expect(message).toBe('Work needs Python 3.10 or later, and COS could not start one on this Mac. Update COS Control, which includes its own Python, then restart COS from the COS Control menu.')
  for (const word of ['brew', 'Terminal', 'COS_TASK_PYTHON', '—']) expect(message).not.toContain(word)
  expect((await callTaskBridge(['task-work-capabilities']) as any).error).toMatchObject({ code: 'task_runtime_unavailable', message })
  vi.stubEnv('COS_ENTRYPOINT', 'npx')
  expect(taskBridgeUnavailableMessage()).toContain('brew install python@3.12')
  vi.stubEnv('COS_ENTRYPOINT', 'cos-control'); vi.stubEnv('COS_SCRIPTS_DIR', join(root, 'broken-bridge'))
  expect(taskBridgeUnavailableMessage()).toContain('Repair COS_SCRIPTS_DIR')                 // a broken bridge keeps its own sentence
})

// A stock Mac: Homebrew's Python paths do not exist (sandbox-exec hides them) and /usr/bin/python3 is Apple's 3.9. A
// fresh process with the server's production defaults (no test opt-in) lists, captures and checks off Work tasks on the
// bundled Python, and without it says what a Control user can do. COS_TEST_BUNDLED_PYTHON points this at the real
// bundled interpreter from a built Control app; otherwise a stand-in at a non-Homebrew path runs a real 3.10+.
const HIDE_HOMEBREW_PYTHON = '(version 1)(allow default)(deny file-read* file-read-metadata (regex #"^/opt/homebrew/(bin|opt)/python") (regex #"^/usr/local/(bin|opt)/python"))'
function stockMac(env: Record<string, string>) {
  const modulePath = join(process.cwd(), 'server/lib/task-bridge.ts')
  const script = `const t=await import(${JSON.stringify('file://' + modulePath)}); const out={available:t.taskBridgeAvailable(),message:t.taskBridgeUnavailableMessage()};
if(out.available){out.capture=await t.callTaskBridge(['task-capture','business','--section','inbox'],12000,'Stock Mac task');out.rows=await t.callTaskBridge(['task-rows','business','--day','2026-12-07']);
out.check=await t.callTaskBridge(['task-check','business',out.rows[0].id]);out.after=await t.callTaskBridge(['task-rows','business','--day','2026-12-07'])}
else out.error=await t.callTaskBridge(['task-work-capabilities']); console.log(JSON.stringify(out))`
  const output = execFileSync('/usr/bin/sandbox-exec', ['-p', HIDE_HOMEBREW_PYTHON, process.execPath, '--import', createRequire(import.meta.url).resolve('tsx'), '--input-type=module', '-e', script], {
    cwd: root, encoding: 'utf8', env: { PATH: '/usr/bin:/bin', HOME: root, NODE_ENV: 'production', COS_ENTRYPOINT: 'cos-control', COS_DATA_DIR: join(root, 'data'),
      COS_OPERATIONS_DIR: operations, COS_TASK_LOCK_STORE: join(root, 'stock-locks.json'), COS_PROFILE_PATH: join(root, 'profile.json'), ...env } })
  return JSON.parse(output.trim().split('\n').at(-1)!)
}
it('on a stock Mac with only Apple Python 3.9, Work runs on the bundled Python', () => {
  expect(execFileSync('/usr/bin/sandbox-exec', ['-p', HIDE_HOMEBREW_PYTHON, '/bin/sh', '-c', 'test -e /opt/homebrew/bin/python3 || test -e /usr/local/bin/python3 || echo hidden'], { encoding: 'utf8' }).trim()).toBe('hidden')
  expect(execFileSync(APPLE_PYTHON, ['-I', '-S', '-c', 'import sys; print(sys.version_info >= (3, 10))'], { encoding: 'utf8' }).trim()).toBe('False')
  const without = stockMac({})
  expect(without.available).toBe(false); expect(without.error.error.code).toBe('task_runtime_unavailable'); expect(without.error.error.message).not.toContain('brew')
  const bundled = process.env.COS_TEST_BUNDLED_PYTHON || recordingPython('stock-bundled', REAL_PYTHON).exe
  const result = stockMac({ COS_BUNDLED_PYTHON: bundled })
  expect(result.available).toBe(true); expect(result.capture).toMatchObject({ ok: true })
  expect(result.rows).toHaveLength(1); expect(result.rows[0]).toMatchObject({ description: 'Stock Mac task', is_checked: false })
  expect(result.check).toMatchObject({ ok: true }); expect(result.after[0].is_checked).toBe(true)
})
