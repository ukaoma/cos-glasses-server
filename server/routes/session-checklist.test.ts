import express from 'express'
import { type AddressInfo } from 'node:net'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { agentSessionsRouter, readSessionCatchUpView } from './agent-sessions.js'
import { createAgentSessionBindingsRouter } from './agent-session-bindings.js'
import { requireApiToken } from '../lib/api-auth.js'
import { mintWebSessionCookieValue, WEB_SESSION_COOKIE_NAME } from '../lib/web-session-auth.js'

it('saves only an existing assistant checklist on the authenticated session and reopens it through detail and catch-up', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cos-checklist-route-'))
  vi.stubEnv('COS_AGENT_SESSIONS_HOME', dir)
  vi.stubEnv('CODEX_HOME', join(dir, '.codex'))
  const token = 'checklist-route-fixture-private-secret'
  let port = 0
  const app = express()
  app.use('/api', requireApiToken(token, { allowedPorts: () => [port] }), express.json(), agentSessionsRouter)
  app.use('/api', createAgentSessionBindingsRouter({
    probes: {} as never,
    dirs: { claudeSessionsDir: dir, codexLocksDir: dir, cursorChatsDir: dir },
    now: Date.now, bindings: { list: () => [], available: () => true }, attachEnabled: false,
    catchUp: { view: readSessionCatchUpView, bootId: 'checklist-test' },
  }))
  const server = app.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    port = (server.address() as AddressInfo).port
    const origin = 'http://127.0.0.1:' + port
    const cookie = WEB_SESSION_COOKIE_NAME + '=' + mintWebSessionCookieValue(token).value
    const first = randomUUID(), other = randomUUID()
    const listing = '- [ ] Check the icon\n- [x] Read the source'
    const line = (sessionId: string, type: string, text: string) =>
      JSON.stringify({ type, sessionId, cwd: dir, message: { role: type, content: [{ type: 'text', text }] } }) + '\n'
    const source = (id: string) => join(dir, '.claude/projects/fixture', id + '.jsonl')
    mkdirSync(dirname(source(first)), { recursive: true })
    for (const id of [first, other]) writeFileSync(source(id), line(id, 'user', listing) + line(id, 'assistant', listing))
    const detail = (id: string) => origin + '/api/agent-sessions/claude/' + id
    const get = async (url: string) => (await fetch(url, { headers: { cookie } })).json()
    const on = '?turns=40&cards=1&checklists=1'
    const read = (id: string) => get(detail(id) + on)
    const original = readFileSync(source(first))
    const turns = (await read(first)).recent_turns
    expect(turns[0].role).toBe('user')
    expect(turns[0].checklist).toBeUndefined()
    const base = turns[1].checklist
    expect((await get(detail(first) + '?turns=40')).recent_turns[1].checklist).toBeUndefined()
    expect((await get(detail(first) + '/catch-up?cards=1&checklists=1')).turns[1].checklist).toEqual(base)
    const headers = { cookie, origin, 'x-cos-web': '1', 'content-type': 'application/json' }
    const update = { itemId: base.items[0].id, checked: true, expectedRevision: 0 }
    const post = (body: unknown, id = first, withHeaders: Record<string, string> = headers) =>
      fetch(detail(id) + '/checklists/' + base.id, { method: 'POST', headers: withHeaders, body: JSON.stringify(body) })
    expect((await post(update, first, { 'content-type': 'application/json' })).status).toBe(401)
    expect((await post(update, first, { ...headers, 'x-cos-web': '' })).status).toBe(401)
    expect((await post(update, first, { ...headers, origin: 'https://other.invalid' })).status).toBe(401)
    expect((await post(update, other)).status).toBe(404)
    expect((await post({ ...update, text: 'new label' })).status).toBe(400)
    expect((await post({ ...update, checked: 'true' })).status).toBe(400)
    expect((await post(update)).status).toBe(200)
    expect((await (await post(update)).json()).checklist.revision).toBe(1)
    const conflict = await post({ ...update, itemId: base.items[1].id, checked: false })
    expect(conflict.status).toBe(409)
    const saved = (await conflict.json()).checklist
    expect((await read(first)).recent_turns[1].checklist).toEqual(saved)
    expect((await get(detail(first) + '/catch-up?checklists=1')).turns[1].checklist).toEqual(saved)
    expect((await read(other)).recent_turns[1].checklist.revision).toBe(0)
    expect(readFileSync(source(first))).toEqual(original)
    appendFileSync(source(first), line(first, 'assistant', 'more recent').repeat(41))
    expect((await post(update)).status).toBe(404)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
    vi.unstubAllEnvs()
    rmSync(dir, { force: true, recursive: true })
  }
})
