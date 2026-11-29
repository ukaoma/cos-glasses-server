/**
 * 7.0.110 (Miles's pick 9A, 2026-11-29): GET /api/sessions/today/all-messages carries `sessionName` on a turn whose
 * session has a name, his rename in COS first, then the name the turn's job gave its session. The rules
 * (sessionNameFor), the job projection (messageSessionLinkFromJob), the time budget, and the real route over a fresh
 * data directory with a registered source and an organizer rename on disk.
 */
import express from 'express'
import type { Server } from 'node:http'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  __resetMessageSessionNamesForTests, messageSessionLinkFromJob, messageSessionNames, registerMessageSessionLinkSource, sessionNameFor,
} from './message-session-names.js'

const ASK = "The user clicked Consolidate meetings in COS Control's Suggested merges. Carry out this local cleanup now."
afterEach(() => { __resetMessageSessionNamesForTests() })

describe('sessionNameFor: which name a turn goes by', () => {
  it('the job\'s session name, when it is a real name', () => {
    expect(sessionNameFor({ name: 'Consolidate meetings' }, ASK)).toBe('Consolidate meetings')
  })
  it('his rename wins over the job\'s name', () => {
    expect(sessionNameFor({ name: 'Consolidate meetings' }, ASK, 'Meeting consolidation report')).toBe('Meeting consolidation report')
  })
  it('a "name" that is only the ask\'s opening words names nothing', () => {
    const ask = 'Can you help pick up with these generations with a preview link # Kickstart: Cursor session'
    expect(sessionNameFor({ name: 'Can you help pick up with these generations with a preview link # Kick' }, ask)).toBe('')
    expect(sessionNameFor({ name: 'Can you help pick up…' }, ask)).toBe('')
  })
  it('never a raw id, from either source', () => {
    expect(sessionNameFor({ name: '413d198d-9bb4-4969-b98f-f423b6dc77e8' }, ASK)).toBe('')
    expect(sessionNameFor({ name: 'Real name' }, ASK, 'a601ff10')).toBe('Real name')
    expect(sessionNameFor(null, ASK)).toBe('')
  })
})

describe('messageSessionLinkFromJob: the job store\'s own fields', () => {
  it('Claude (with or without a provider), Codex by its thread, Cursor by its chat; Ollama names no session', () => {
    expect(messageSessionLinkFromJob({ cliSessionId: 'c1' }, { sessionName: 'N' }, true)).toEqual({ provider: 'claude', sessionId: 'c1', name: 'N', final: true })
    expect(messageSessionLinkFromJob({ provider: 'codex', codexThreadId: 't1', cliSessionId: 'x' }, {}, false)).toEqual({ provider: 'codex', sessionId: 't1', final: false })
    expect(messageSessionLinkFromJob({ provider: 'cursor', cliSessionId: 'k1' }, {}, true)).toEqual({ provider: 'cursor', sessionId: 'k1', final: true })
    expect(messageSessionLinkFromJob({ provider: 'ollama', cliSessionId: 'o1' }, { sessionName: 'N' }, true)).toEqual({ name: 'N', final: true })
    expect(messageSessionLinkFromJob(null, { sessionName: 'N' }, true)).toBeNull()
  })
})

describe('messageSessionNames: bounded and cached', () => {
  it('no source, no names; a turn with no job is never looked up', async () => {
    expect(await messageSessionNames([{ query: ASK, clientJobId: 'j1', generation: 1 }])).toEqual([''])
    const seen: string[] = []
    registerMessageSessionLinkSource(async j => { seen.push(j); return { name: 'Consolidate meetings', final: true } })
    expect(await messageSessionNames([{ query: ASK }, { query: ASK, clientJobId: '  ', generation: 1 }, { query: ASK, clientJobId: 'j1', generation: 1 }]))
      .toEqual(['', '', 'Consolidate meetings'])
    expect(seen).toEqual(['j1'])
  })
  it('a finished job is read once; a running one is read again', async () => {
    const seen: string[] = []
    registerMessageSessionLinkSource(async j => { seen.push(j); return { name: 'N ' + j, final: j === 'done' } })
    for (let i = 0; i < 2; i++) await messageSessionNames([{ query: 'q', clientJobId: 'done', generation: 1 }, { query: 'q', clientJobId: 'run', generation: 1 }])
    expect(seen).toEqual(['done', 'run', 'run'])
  })
  it('a slow lookup never holds the answer past its budget', async () => {
    registerMessageSessionLinkSource(() => new Promise(r => setTimeout(() => r({ name: 'Late', final: true }), 200)))
    const t0 = Date.now()
    expect(await messageSessionNames([{ query: 'q', clientJobId: 'slow', generation: 1 }], 20)).toEqual([''])
    expect(Date.now() - t0).toBeLessThan(150)
  })
  it('a lookup that throws names nothing and does not throw, and the other turns keep their names', async () => {
    registerMessageSessionLinkSource(async j => { if (j === 'bad') throw new Error('journal unreadable'); return { name: 'Good', final: true } })
    expect(await messageSessionNames([{ query: 'q', clientJobId: 'bad', generation: 1 }, { query: 'q', clientJobId: 'ok', generation: 1 }])).toEqual(['', 'Good'])
  })
})

// ── the route, over a fresh data directory ──────────────────────────────────────────────────────────────────────────
const roots: string[] = []
let server: Server | null = null
afterEach(async () => {
  if (server) await new Promise<void>(r => server!.close(() => r()))
  server = null
  roots.splice(0).forEach(r => rmSync(r, { recursive: true, force: true }))
  vi.resetModules()
})

const NOW = Date.now()
const pair = (q: string, a: string, t: number, job?: string) => [
  { role: 'user', content: q, timestamp: t, ...(job ? { clientJobId: job, generation: 1 } : {}) },
  { role: 'assistant', content: a, timestamp: t + 1000, ...(job ? { clientJobId: job, generation: 1 } : {}) },
]
const session = (id: string, exchanges: unknown[], at: number) => ({ id, exchanges, createdAt: at - 60_000, lastActivity: at + 1000, modelPreference: null, contextBreaks: [] })

async function allMessages(): Promise<Array<Record<string, unknown>>> {
  vi.resetModules()
  const root = mkdtempSync(join(tmpdir(), 'cos-msg-names-')); roots.push(root)
  mkdirSync(join(root, 'archive'), { recursive: true, mode: 0o700 })
  writeFileSync(join(root, 'sessions.json'), JSON.stringify({ savedAt: new Date(NOW).toISOString(), sessions: {
    a1111111: session('a1111111', pair(ASK, '# Meeting Consolidation Report. Run 413d198d finished.', NOW - 3_600_000, 'job-consolidate'), NOW - 3_600_000),
    a2222222: session('a2222222', pair('Can you help pick between the layouts?', 'Building the preview now.', NOW - 1_800_000, 'job-renamed'), NOW - 1_800_000),
    a3333333: session('a3333333', pair('What is on today?', 'Two meetings.', NOW - 600_000), NOW - 600_000),
  } }), { mode: 0o600 })
  // An archived day: its turn kept its job, and is named the same way.
  const day = new Date(NOW - 3 * 86_400_000).toISOString().slice(0, 10)
  writeFileSync(join(root, 'archive', day + '.json'), JSON.stringify({ date: day, summary: 'placeholder day', archivedAt: new Date(NOW).toISOString(), chats: [{
    id: 0, sessionId: 'b4444444', exchanges: pair('Morning brief for Miles, as scheduled.', 'Pulling calendar detail next.', NOW - 3 * 86_400_000, 'job-archived'),
    startedAt: NOW - 3 * 86_400_000, endedAt: NOW - 3 * 86_400_000 + 1000, exchangeCount: 2, summary: 'placeholder chat' }] }), { mode: 0o600 })
  writeFileSync(join(root, 'session-organizer.json'), JSON.stringify({ version: 1, rev: 1, folders: {}, sessions: {
    'claude:cli-renamed': { title: 'Duo design calls', updated_at: new Date(NOW).toISOString() },
  } }), { mode: 0o600 })
  process.env.COS_DATA_DIR = root
  const names = await import('./message-session-names.js')
  names.registerMessageSessionLinkSource(async job => job === 'job-consolidate'
    ? { provider: 'claude', sessionId: 'cli-consolidate', name: 'Consolidate meetings', final: true }
    : job === 'job-renamed' ? { provider: 'claude', sessionId: 'CLI-Renamed', name: 'Can you help pick', final: true }
      : job === 'job-archived' ? { provider: 'claude', sessionId: 'cli-brief', name: 'Daily brief', final: true } : null)
  const { sessionsRouter } = await import('../routes/sessions.js')
  const app = express(); app.use(express.json()); app.use('/api', sessionsRouter)
  server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)) })
  const res = await fetch(`http://127.0.0.1:${(server!.address() as { port: number }).port}/api/sessions/today/all-messages`)
  expect(res.status).toBe(200)
  // 7.0.111 (Codex 7.0.110 #8): the enriched answer is never cached.
  expect(res.headers.get('cache-control')).toBe('private, no-store')
  return (await res.json()).messages
}

describe('GET /api/sessions/today/all-messages carries the session name', () => {
  it('the job\'s name, his rename over a name that was only the ask, and nothing on a turn with no job', async () => {
    const rows = await allMessages()
    const by = (q: string) => rows.find(r => String(r.query).startsWith(q))!
    expect(by('The user clicked').sessionName).toBe('Consolidate meetings')
    expect(by('Can you help pick').sessionName).toBe('Duo design calls')
    expect(by('What is on today').sessionName).toBeUndefined()
    expect(by('Morning brief for Miles').source).toBe('archive')
    expect(by('Morning brief for Miles').sessionName).toBe('Daily brief')
    // Additive only: the ask and the answer are unchanged, and no job id leaks onto the wire.
    expect(by('The user clicked').query).toBe(ASK)
    expect(JSON.stringify(rows)).not.toMatch(/clientJobId|job-consolidate|cli-consolidate/)
  })
})
