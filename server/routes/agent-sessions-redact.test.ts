/**
 * 7.0.4 S1: no absolute Mac path reaches the browser through the session detail (or the list and search that show
 * the same words). A read-only scan of 14 days found 111 Claude links and 826 Codex links carrying `/Users/...` into
 * Control Web. Real-shaped Claude and Codex transcripts, hand-written (no real content), through the real route.
 */
import express from 'express'
import type { AddressInfo } from 'node:net'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest'
import { agentSessionsRouter, readSessionCatchUpView } from './agent-sessions.js'
import type { SessionTurn } from '../lib/agent-session-turns.js'

const temps: string[] = []
afterAll(() => { for (const p of temps.splice(0)) rmSync(p, { recursive: true, force: true }) })
const closers: Array<() => Promise<void>> = []
afterEach(async () => { await Promise.all(closers.splice(0).map(close => close())) })

/**
 * Independent of the module under test: a person's home folder anywhere (prose or code), or a file or editor URL. Code
 * spans keep system paths and show the home folder as `[home]` (7.0.4 W5), so `/private/tmp` in backticks is allowed.
 */
const ABSOLUTE = /\/+users\/(?!shared\b)|\bfile:\/\/|\bvscode:\/\//gi
const WEB = ['https://github.com/example/repo/pull/12', 'https://example.com/docs/setup#step-2', 'http://localhost:3141/api/health']

const CLAUDE_ID = 'aaaaaaaa-1111-4222-8333-444444444444'
const CODEX_ID = '019f0000-1111-7222-8333-444444444444'
let home = ''
const saved: Record<string, string | undefined> = {}
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'cos-redact-route-')); temps.push(home)
  for (const k of ['COS_AGENT_SESSIONS_HOME', 'COS_CLAUDE_SESSIONS_DIR', 'CODEX_HOME', 'COS_WEB_SESSION_FILES']) saved[k] = process.env[k]
  process.env.COS_AGENT_SESSIONS_HOME = home
  process.env.COS_CLAUDE_SESSIONS_DIR = join(home, '.claude', 'sessions')
  process.env.CODEX_HOME = join(home, '.codex')
})
afterEach(() => { for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v } })

function write(path: string, rows: unknown[]) {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, rows.map(r => JSON.stringify(r)).join('\n') + '\n')
}
async function serve(): Promise<string> {
  const app = express(); app.use('/api', agentSessionsRouter)
  const server = await new Promise<ReturnType<typeof app.listen>>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  closers.push(() => new Promise<void>(r => server.close(() => r())))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

const t = (m: number) => `2026-11-08T12:${String(m).padStart(2, '0')}:00.000Z`
function claudeFixture() {
  const cwd = '/Users/jane/Documents/GitHub/Acme Chief Of Staff/Repo-One'
  const row = (type: 'user' | 'assistant', m: number, content: unknown[], extra: Record<string, unknown> = {}) =>
    ({ type, uuid: `${type[0]}${m}`, timestamp: t(m), cwd, sessionId: CLAUDE_ID, message: { role: type, content }, ...extra })
  write(join(home, '.claude', 'projects', '-Users-jane-Documents-GitHub-Acme-Chief-Of-Staff-Repo-One', `${CLAUDE_ID}.jsonl`), [
    row('user', 1, [{ type: 'text', text: `Fix the bug in ${cwd}/server/app.ts and read ~/Documents/plan.md` }]),
    row('assistant', 2, [{ type: 'tool_use', id: 'tu1', name: 'Read', input: { file_path: `${cwd}/server/app.ts` } }]),
    row('user', 3, [{ type: 'tool_result', tool_use_id: 'tu1', content: [{ type: 'text', text: `${cwd}/server/app.ts contents` }] }], { toolUseResult: { type: 'text', file: { filePath: `${cwd}/server/app.ts` } } }),
    row('assistant', 3, [{ type: 'tool_use', id: 'tu-write', name: 'Write', input: { file_path: `${cwd}/internal-only/fixture-report.md`, content: 'fixture-secret-body' } }], { uuid: 'write-use' }),
    row('user', 3, [{ type: 'tool_result', tool_use_id: 'tu-write', content: 'fixture-secret-body' }], { uuid: 'write-result', toolUseResult: { type: 'create', filePath: `${cwd}/internal-only/fixture-report.md` } }),
    row('assistant', 4, [{ type: 'text', text: [
      `Fixed in [app.ts](${cwd}/server/app.ts#L42) and [routes.ts:9](/Users/jane/repo/server/routes.ts:9).`,
      `Notes at /Users/jane/repo/notes.md. Logs in \`/private/tmp/build/out.log\`.`,
      `Screenshot: ![render](/private/var/folders/ab/T/render.png)`,
      `See [the PR](${WEB[0]}), ${WEB[1]} and ${WEB[2]}.`,
      'Relative: [guide](docs/guide.md) and server/lib/x.ts:12.',
      'Editor: vscode://file/Users/jane/repo/a.ts:3 and file:///Users/jane/repo/b.md',
    ].join('\n') }]),
    row('assistant', 5, [{ type: 'tool_use', id: 'tu2', name: 'SendUserFile', input: { files: [`${cwd}/out/report.pdf`, '/Users/jane/Desktop/shot.png'], caption: `Saved under ~/Desktop and ${cwd}/out`, status: 'normal' } }]),
    row('user', 6, [{ type: 'text', text: 'Thanks, now check $HOME/.config/app.json' }]),
    row('assistant', 7, [{ type: 'text', text: `Checked [app.json](</Users/jane/.config/app.json>). Done; see ${WEB[0]}.` }]),
  ])
}
function codexFixture() {
  const cwd = '/Users/jane/Documents/GitHub/repo'
  const item = (m: number, payload: Record<string, unknown>) => ({ timestamp: t(m), type: 'response_item', payload })
  write(join(home, '.codex', 'sessions', '2026', '11', '08', `rollout-2026-11-08T12-00-00-${CODEX_ID}.jsonl`), [
    { timestamp: t(0), type: 'session_meta', payload: { id: CODEX_ID, cwd, originator: 'codex_cli_rs', timestamp: t(0) } },
    item(1, { type: 'message', role: 'user', content: [{ type: 'input_text', text: `Audit ${cwd}/server/app.ts` }] }),
    item(2, { type: 'function_call', name: 'shell', call_id: 'c1', arguments: JSON.stringify({ command: ['bash', '-lc', `cat ${cwd}/server/app.ts`], workdir: cwd }) }),
    item(3, { type: 'function_call_output', call_id: 'c1', output: `${cwd}/server/app.ts: 120 lines` }),
    item(4, { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: [
      `- [server/app.ts](${cwd}/server/app.ts:42) handles the route.`,
      `- [app.test.ts](${cwd}/server/app.test.ts:7)`,
      `- Config lives at \`${cwd}/.config/x.json\` and ~/.codex/config.toml.`,
      `- Upstream: [issue](${WEB[0]}). Docs: ${WEB[1]}.`,
      '- Relative: server/lib/x.ts:12 and [guide](docs/guide.md).',
    ].join('\n') }] }),
  ])
}

function assertNoLocalPaths(json: string) {
  expect(json).not.toContain('/Users/')
  expect(json.match(ABSOLUTE) ?? []).toEqual([])
  // Prose paths read as base names: no private root survives outside a code span.
  expect(json.replace(/`[^`]*`/g, '').match(/(?:^|[^A-Za-z0-9.:/-])\/+(?:Users|Volumes|private)\/|~\//gi) ?? []).toEqual([])
}

describe('session detail: no absolute local path in any field', () => {
  it('binds same-name confirmed file sources to distinct reader-scoped previews only when requested', async () => {
    const cwd = join(home, 'fixture-workspace')
    const left = join(cwd, 'left-lane', 'Report.md')
    const right = join(cwd, 'right-lane', 'Report.md')
    const outside = join(home, 'outside-workspace', 'outside.md')
    const secret = join(cwd, '.env')
    const alias = join(cwd, 'innocent.md')
    for (const [path, content] of [[left, 'Left exact bytes.'], [right, 'Right exact bytes.'], [outside, 'Outside private bytes.'], [secret, 'Denied private bytes.']]) {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, content)
    }
    symlinkSync(secret, alias)
    const row = (type: 'user' | 'assistant', n: number, content: unknown[], extra = {}) =>
      ({ type, uuid: `source-${n}`, timestamp: t(n), cwd, sessionId: CLAUDE_ID, message: { role: type, content }, ...extra })
    const files = [left, 'right-lane/Report.md', outside, alias, secret]
    const evidence = files.flatMap((path, i) => {
      const callId = `fixture-call-${i}`
      return [
        row('assistant', i * 2 + 2, [{ type: 'tool_use', name: 'Read', id: callId, input: { file_path: path } }]),
        row('user', i * 2 + 3, [{ type: 'tool_result', tool_use_id: callId, content: 'Private tool output.' }], {
          toolUseResult: { type: 'text', file: { filePath: i === 1 ? right : path } },
        }),
      ]
    })
    write(join(home, '.claude', 'projects', 'fixture-workspace', `${CLAUDE_ID}.jsonl`), [
      row('user', 1, [{ type: 'text', text: 'Read several files.' }]),
      ...evidence,
      row('assistant', 20, [{ type: 'text', text: 'Read the reports.' }]),
    ])
    const base = await serve()
    const detail = `${base}/api/agent-sessions/claude/${CLAUDE_ID}?turns=20`
    const pathFor = (id: string) => `${base}/api/preview/agent-sessions/claude/${CLAUDE_ID}/${id}`
    const reply = (turns: SessionTurn[]) => turns.find(turn => turn.text === 'Read the reports.')!
    const requested = await fetch(detail + '&cards=1')
    expect(requested.status).toBe(200)
    const raw = await requested.text()
    expect(raw).not.toMatch(/left-lane|right-lane|outside-workspace|fixture-call-|fixture-workspace\/|Private tool output|Denied private bytes|\.env/)
    expect(raw).not.toContain(home)
    const good = reply(JSON.parse(raw).recent_turns)
    const cards = (good.sources ?? []).flatMap(source => source.kind === 'file' && source.preview ? [source.preview] : [])
    expect(cards.map(card => [card.label, card.name, card.kind, card.state])).toEqual([
      ['Report.md', 'Report.md', 'markdown', 'available'], ['Report.md', 'Report.md', 'markdown', 'available'],
    ])
    expect(cards[0].id).toMatch(/^al_[a-f0-9]{64}$/)
    expect(cards[1].id).not.toBe(cards[0].id)
    expect(good.sources?.slice(2)).toEqual([{ kind: 'file', label: 'outside.md' }, { kind: 'file', label: 'innocent.md' }])
    expect(good.outputLinks).toBeUndefined()
    for (const [ix, bytes] of ['Left exact bytes.', 'Right exact bytes.'].entries()) {
      const meta = await fetch(pathFor(cards[ix].id) + '/meta')
      expect(meta.status).toBe(200)
      expect(await meta.json()).toMatchObject({ name: 'Report.md', parts: ['raw', 'text'] })
      const content = await fetch(pathFor(cards[ix].id) + '/content?part=raw')
      expect(content.status).toBe(200)
      expect(await content.text()).toBe(bytes)
    }
    expect((await fetch(`${base}/api/preview/agent-sessions/codex/${CLAUDE_ID}/${cards[0].id}/meta`)).status).toBe(404)
    const catchUp = await readSessionCatchUpView('claude', CLAUDE_ID, { cards: true, turns: 20 })
    expect(reply(catchUp!.turns)).toEqual(good)

    const plain = await (await fetch(detail)).json()
    expect(reply(plain.recent_turns).sources).toEqual(good.sources!.map(source => ({ kind: source.kind, label: source.label })))
    const plainCatchUp = await readSessionCatchUpView('claude', CLAUDE_ID, { cards: false, turns: 20 })
    expect(reply(plainCatchUp!.turns).sources).toEqual(reply(plain.recent_turns).sources)

    process.env.COS_WEB_SESSION_FILES = '0'
    const off = await (await fetch(detail + '&cards=1')).json()
    expect(reply(off.recent_turns)).toEqual(expect.objectContaining({ previewsOff: true }))
    expect(reply(off.recent_turns).sources).toBeUndefined()
    expect((await fetch(pathFor(cards[0].id) + '/meta')).status).toBe(403)
  })

  it('delivers the same safe structured evidence in the detail and catch-up history', async () => {
    claudeFixture()
    const base = await serve()
    const body = await (await fetch(`${base}/api/agent-sessions/claude/${CLAUDE_ID}?turns=20&cards=1`)).json() as { recent_turns: SessionTurn[] }
    const catchUp = await readSessionCatchUpView('claude', CLAUDE_ID, { cards: true, turns: 20 })
    for (const turns of [body.recent_turns, catchUp?.turns]) {
      expect(turns?.find(turn => turn.text.startsWith('Fixed in'))).toMatchObject({
        sources: [{ kind: 'file', label: 'app.ts' }],
        resultCard: { kind: 'file', title: 'File written', label: 'fixture-report.md' },
      })
      expect(turns?.filter(turn => turn.sources?.length || turn.resultCard)).toHaveLength(1)
      expect(JSON.stringify(turns)).not.toMatch(/fixture-secret-body|internal-only/)
    }
  })

  it('Claude: links, bare paths, code spans, file and editor URLs, sent-file names and captions, the first prompt', async () => {
    claudeFixture()
    const base = await serve()
    const res = await fetch(`${base}/api/agent-sessions/claude/${CLAUDE_ID}?turns=20&cards=1`)
    expect(res.status).toBe(200)
    const json = await res.text()
    assertNoLocalPaths(json)
    const body = JSON.parse(json) as { latest_reply: string; first_prompt: string; recent_turns: Array<{ text: string; outputFiles?: Array<{ name: string }> }> }
    // Base names with the line anchor, the web untouched, relative paths as written.
    const reply = body.recent_turns.map(x => x.text).join('\n')
    for (const want of ['app.ts:42', 'routes.ts:9', 'notes.md.', '`/private/tmp/build/out.log`', 'a.ts:3', 'b.md', '[guide](cos-file:', 'server/lib/x.ts:12', ...WEB]) expect(reply, want).toContain(want)
    expect(body.latest_reply).toContain('Checked app.json.')
    expect(body.latest_reply).toContain(WEB[0])
    // The first prompt is capped by the parser (mid-path here); what is left of the path is a base name.
    expect(body.first_prompt).toMatch(/^Fix the bug in \S+/)
    expect(body.recent_turns.flatMap(x => x.outputFiles ?? []).map(f => f.name)).toEqual(['report.pdf'])
  })
  it('Codex: [file](/abs/file:line) links, code spans, ~/ and the prompt', async () => {
    codexFixture()
    const base = await serve()
    const res = await fetch(`${base}/api/agent-sessions/codex/${CODEX_ID}?turns=20`)
    expect(res.status).toBe(200)
    const json = await res.text()
    assertNoLocalPaths(json)
    const body = JSON.parse(json) as { latest_reply: string; recent_turns: Array<{ text: string }> }
    for (const want of ['server/app.ts:42', 'app.test.ts:7', '`[home]/Documents/GitHub/repo/.config/x.json`', 'config.toml', 'server/lib/x.ts:12', '[guide](docs/guide.md)', WEB[0], WEB[1]]) expect(body.latest_reply, want).toContain(want)
    expect(body.recent_turns.map(x => x.text).join('\n')).toContain('Audit app.ts')
  })
})

describe('the list and search carry the same words', () => {
  it('list rows and search hits have no absolute local path', async () => {
    claudeFixture(); codexFixture()
    const base = await serve()
    const list = await fetch(`${base}/api/agent-sessions?limit=20`)
    expect(list.status).toBe(200)
    const listJson = await list.text()
    expect((JSON.parse(listJson) as { sessions: unknown[] }).sessions.length).toBeGreaterThan(0)
    assertNoLocalPaths(listJson)
    const search = await fetch(`${base}/api/agent-sessions/search?q=app.ts`)
    expect(search.status).toBe(200)
    assertNoLocalPaths(await search.text())
  })
})

describe('7.0.7: link-card markers only for a client that asks (cards=1)', () => {
  it('without cards=1 (a tab opened before 7.0.7, an older client) a reply shows words, never a cos-file marker', async () => {
    claudeFixture()
    const base = await serve()
    const res = await fetch(`${base}/api/agent-sessions/claude/${CLAUDE_ID}?turns=20`)
    expect(res.status).toBe(200)
    const body = await res.json() as { recent_turns: Array<{ role: string; text: string; outputLinks?: unknown[] }> }
    const reply = body.recent_turns.filter(t => t.role === 'assistant').map(t => t.text).join('\n')
    expect(reply).not.toContain('cos-file:')
    expect(reply).toContain('app.ts:42')
    expect(reply).toContain('guide')
    assertNoLocalPaths(JSON.stringify(body))
    // The cards themselves still arrive for a client that draws them from outputLinks (COS Control 0.5.380).
    expect(body.recent_turns.some(t => Array.isArray(t.outputLinks) && t.outputLinks.length > 0)).toBe(true)
  })
  it('with cards=1 the reply carries the markers its outputLinks index', async () => {
    claudeFixture()
    const base = await serve()
    const body = await (await fetch(`${base}/api/agent-sessions/claude/${CLAUDE_ID}?turns=20&cards=1`)).json() as { recent_turns: Array<{ role: string; text: string }> }
    expect(body.recent_turns.filter(t => t.role === 'assistant').map(t => t.text).join('\n')).toContain('](cos-file:0)')
  })
})

