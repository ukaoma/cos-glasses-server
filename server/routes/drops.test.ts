import express from 'express'
import { afterEach, describe, expect, it } from 'vitest'
import type { Server } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, renameSync, rmdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createDropsRouter, lazyDropService, openDropService } from './drops.js'
import { DropRouter } from '../lib/drop-router.js'
import { requireApiToken } from '../lib/api-auth.js'
import type { DropService } from '../lib/drop-service.js'
import type { FeedItem } from '../lib/drop-store.js'
import { mintWebSessionCookieValue, WEB_SESSION_COOKIE_NAME } from '../lib/web-session-auth.js'
import { fakeWriters, scriptedDecisionClient } from '../lib/__fixtures__/drop-fixtures.js'

const servers: Server[] = [], roots: string[] = [], services: Array<{ close(): void }> = []
afterEach(async () => {
  await Promise.all(servers.splice(0).map(s => new Promise<void>(r => s.close(() => r()))))
  services.splice(0).forEach(s => s.close())
  roots.splice(0).forEach(r => rmSync(r, { recursive: true, force: true }))
})

async function setup(options: { enabled?: boolean; root?: string; yourMove?: () => Promise<number | null>; webSessionToken?: string } = {}) {
  const root = options.root ?? mkdtempSync(join(tmpdir(), 'drops-route-'))
  if (!options.root) roots.push(root)
  const state = { enabled: options.enabled ?? true, saved: [] as boolean[] }
  const writers = fakeWriters()
  let opened: DropService | null = null
  const service = lazyDropService(() => {
    opened = openDropService(part => join(root, part), { router: new DropRouter({ client: scriptedDecisionClient(), enabled: () => true }), writers })
    return opened
  })
  const closeStore = () => (opened as DropService | null)?.close()
  services.push({ close: closeStore })
  const app = express()
  let port = 0
  if (options.webSessionToken) app.use('/api', requireApiToken(options.webSessionToken, { allowedPorts: () => [port] }))
  app.use(express.json({ limit: '1mb' }))
  app.use('/api', createDropsRouter({ enabled: () => state.enabled, service, yourMove: options.yourMove, writeSetting: v => { state.saved.push(v) },
    routerStatus: () => ({ on: true, dailyCap: 300_000, usedToday: 0, breakerOpenUntil: null }) }))
  const server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)) }); servers.push(server)
  port = (server.address() as { port: number }).port
  const origin = `http://127.0.0.1:${port}`
  const call = async (method: string, path: string, body?: unknown, headers?: Record<string, string>) => {
    const res = await fetch(origin + '/api' + path, {
      method, headers: { 'Content-Type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body),
    })
    return { status: res.status, cache: res.headers.get('cache-control'), body: await res.json() as any }
  }
  return { call, state, root, origin, writers, service, closeStore }
}

function inboxPing(index: number, fields: Pick<FeedItem, 'needsReply' | 'superseded'> & { createdAt?: string } = {}): FeedItem {
  return {
    id: 'fi_' + index.toString(16).padStart(32, '0'),
    kind: 'ping',
    threadId: 'ping-' + index,
    createdAt: new Date().toISOString(),
    readAt: null,
    source: 'cos',
    line: 'Inbox item ' + index,
    links: [],
    actions: fields.needsReply ? [{ id: 'dismiss', label: 'Dismiss' }] : [],
    state: 'live',
    key: 'ping:' + index,
    ...fields,
  }
}

describe('off by default', () => {
  it('every route but settings answers 404 drop_it_off, and no store file is created', async () => {
    const h = await setup({ enabled: false })
    for (const [method, path] of [['POST', '/drops'], ['GET', '/drops'], ['GET', '/inbox/summary'], ['GET', '/inbox/feed'], ['POST', '/inbox/read'],
      ['POST', `/drops/${randomUUID()}/undo`], ['POST', '/inbox/action']] as const) {
      const out = await h.call(method, path, method === 'POST' ? { dropId: randomUUID(), text: 'x', source: 'mac' } : undefined)
      expect(out.status, `${method} ${path}`).toBe(404)
      expect(out.body.error.code).toBe('drop_it_off')
    }
    expect(existsSync(join(h.root, 'drops'))).toBe(false)
    expect(existsSync(join(h.root, 'inbox'))).toBe(false)
  })

  it('settings read and write while off', async () => {
    const h = await setup({ enabled: false })
    const read = await h.call('GET', '/drops/settings')
    expect(read.body).toMatchObject({ protocol: 1, router: { on: true, dailyCap: 300_000 } })
    expect(read.cache).toBe('private, no-store')
    expect((await h.call('PUT', '/drops/settings', { enabled: 'yes' })).status).toBe(400)
    expect((await h.call('PUT', '/drops/settings', { enabled: true })).status).toBe(200)
    expect(h.state.saved).toEqual([true])
  })
})

describe('on', () => {
  it('POST /drops files and answers the drop, its chat items, and a receipt', async () => {
    const h = await setup()
    const dropId = randomUUID()
    const out = await h.call('POST', '/drops', { dropId, text: 'Draft the onboarding email sequence for new liquor stores', source: 'mac' })
    expect(out.status).toBe(200)
    expect(out.cache).toBe('private, no-store')
    expect(out.body).toMatchObject({ replayed: false, drop: { id: dropId, dest: 'new_card', kind: 'task', status: 'open', canUndo: true } })
    expect(out.body.items.map((i: { kind: string }) => i.kind)).toEqual(['drop', 'receipt'])
    const again = await h.call('POST', '/drops', { dropId, text: 'Draft the onboarding email sequence for new liquor stores', source: 'mac' })
    expect(again.body.replayed).toBe(true)
    expect((await h.call('GET', `/drops/${dropId}`)).body.drop.id).toBe(dropId)
  })

  it('refuses unknown body fields and bad ids', async () => {
    const h = await setup()
    expect((await h.call('POST', '/drops', { dropId: randomUUID(), text: 'x', source: 'mac', extra: 1 })).body.error.code).toBe('invalid_drop')
    expect((await h.call('POST', '/drops', { dropId: 'abc', text: 'x', source: 'mac' })).body.error.code).toBe('invalid_drop_id')
    expect((await h.call('GET', '/drops/not-a-uuid')).status).toBe(404)
    expect((await h.call('GET', '/drops?kind=nope')).status).toBe(400)
    expect((await h.call('GET', '/drops?status=nope')).status).toBe(400)
  })

  it('question, answer by action, Undo by action, Move by route, History, summary and read', async () => {
    const h = await setup()
    const asked = await h.call('POST', '/drops', { dropId: randomUUID(), text: 'Call Dale about the Kickoff deck', source: 'web' })
    const question = asked.body.items.find((i: { kind: string }) => i.kind === 'question')
    expect((await h.call('GET', '/inbox/summary')).body).toMatchObject({ unread: 1, lastLine: expect.stringMatching(/^Is this/) })
    const chosen = await h.call('POST', '/inbox/action', { itemId: question.id, action: 'choose:o1' })
    expect(chosen.body.drop).toMatchObject({ dest: 'new_card', route: { by: 'user' } })
    const receipt = chosen.body.items.at(-1)
    const undone = await h.call('POST', '/inbox/action', { itemId: receipt.id, action: 'undo' })
    expect(undone.body.drop.state).toBe('undone')
    expect((await h.call('POST', `/drops/${undone.body.drop.id}/undo`)).body.replayed).toBe(true)

    const filed = await h.call('POST', '/drops', { dropId: randomUUID(), text: 'Trade show budget might need another booth panel', source: 'mac' })
    expect((await h.call('POST', `/drops/${filed.body.drop.id}/move`, { dest: 'new_card' })).status).toBe(400)
    const moved = await h.call('POST', `/drops/${filed.body.drop.id}/move`, { dest: 'new_card', target: { id: 'work', label: 'Work', domain: 'work' } })
    expect(moved.body.drop).toMatchObject({ dest: 'new_card', links: [{ kind: 'card', domain: 'work' }] })

    const history = await h.call('GET', '/drops?q=trade&kind=task')
    expect(history.body.drops.map((d: { id: string }) => d.id)).toEqual([filed.body.drop.id])
    const feed = await h.call('GET', '/inbox/feed?limit=200')
    expect(feed.body.items.length).toBeGreaterThan(5)
    const last = feed.body.items.at(-1)
    expect((await h.call('POST', '/inbox/read', { through: last.id })).body.unread).toBe(0)
    expect((await h.call('POST', '/inbox/read', { through: 'fi_nope' })).status).toBe(404)
  })

  it('persists read through the feed cutoff and keeps reply requests and newer unread messages', async () => {
    const original = await setup()
    const feed = original.service()!.p2Stores().feed
    const rows = feed.insert(Array.from({ length: 110 }, (_, i) => inboxPing(i, i < 29 ? { needsReply: true } : {})))
    expect(await original.call('GET', '/inbox/summary')).toMatchObject({
      status: 200, body: { unread: 110, asked: 29, waiting: 29 },
    })

    const snapshot = await original.call('GET', '/inbox/feed?limit=100')
    expect(snapshot).toMatchObject({ status: 200, body: { more: true } })
    expect(snapshot.body.items).toHaveLength(100)
    const through = snapshot.body.items.at(-1).id
    expect(through).toBe(rows.at(-1)!.id)

    // A message arriving after the feed GET is outside the cutoff, even if it carries an older timestamp.
    const [later] = feed.insert([inboxPing(110, { createdAt: new Date(Date.now() - 60_000).toISOString() })])
    const untilCutoff = { unread: 1, asked: 29, waiting: 29, version: feed.version() + 1 }
    expect(await original.call('POST', '/inbox/read', { through })).toMatchObject({ status: 200, body: untilCutoff })
    expect(await original.call('GET', '/inbox/summary')).toMatchObject({ status: 200, body: untilCutoff })

    original.closeStore()
    const reopened = await setup({ root: original.root })
    expect(await reopened.call('GET', '/inbox/summary')).toMatchObject({ status: 200, body: untilCutoff })
    const saved = await reopened.call('GET', '/inbox/feed?limit=200')
    expect(saved).toMatchObject({
      status: 200, body: { more: false, version: untilCutoff.version },
    })
    expect(saved.body.items).toEqual([...rows.map(row => ({ ...row, readAt: expect.any(String) })), later])

    expect(await reopened.call('POST', '/inbox/read', { through })).toMatchObject({ status: 200, body: untilCutoff })
    const allRead = { ...untilCutoff, unread: 0, version: untilCutoff.version + 1 }
    expect(await reopened.call('POST', '/inbox/read', { through: later.id })).toMatchObject({ status: 200, body: allRead })
    expect(await reopened.call('GET', '/inbox/summary')).toMatchObject({ status: 200, body: allRead })
  })

  it('marks the full durable inbox read with all true, including a superseded row outside the visible page', async () => {
    const original = await setup({ yourMove: async () => 3 })
    const feed = original.service()!.p2Stores().feed
    const rows = feed.insert([
      ...Array.from({ length: 110 }, (_, i) => inboxPing(i, i < 29 ? { needsReply: true } : {})),
      inboxPing(110, { superseded: true, createdAt: new Date(Date.now() - 60_000).toISOString() }),
    ])
    const snapshot = await original.call('GET', '/inbox/feed?limit=100')
    expect(snapshot).toMatchObject({ status: 200, body: { more: true } })
    expect(snapshot.body.items.map((row: FeedItem) => row.id)).toEqual(rows.slice(10, 110).map(row => row.id))
    expect(await original.call('GET', '/inbox/summary')).toMatchObject({
      status: 200, body: { unread: 111, asked: 29, waiting: 32 },
    })

    const allRead = { unread: 0, asked: 29, waiting: 32, version: feed.version() + 1 }
    expect(await original.call('POST', '/inbox/read', { all: true })).toMatchObject({ status: 200, body: allRead })
    expect(await original.call('GET', '/inbox/summary')).toMatchObject({ status: 200, body: allRead })

    original.closeStore()
    const reopened = await setup({ root: original.root, yourMove: async () => 3 })
    expect(await reopened.call('GET', '/inbox/summary')).toMatchObject({ status: 200, body: allRead })
    expect(reopened.service()!.p2Stores().feed.list()).toEqual(rows.map(row => ({ ...row, readAt: expect.any(String) })))
    expect(await reopened.call('POST', '/inbox/read', { all: true })).toMatchObject({ status: 200, body: allRead })
  })

  it('keeps a backdated message posted after the mark-all snapshot unread', async () => {
    let releaseWorkCount!: (count: number) => void
    const workCount = new Promise<number>(resolve => { releaseWorkCount = resolve })
    let startWorkCount!: () => void
    const counting = new Promise<void>(resolve => { startWorkCount = resolve })
    const original = await setup({ yourMove: () => { startWorkCount(); return workCount } })
    const feed = original.service()!.p2Stores().feed
    const [existing] = feed.insert([inboxPing(0, { needsReply: true })])

    const read = original.call('POST', '/inbox/read', { all: true })
    await counting
    const [later] = feed.insert([inboxPing(1, { needsReply: true, createdAt: new Date(Date.now() - 60_000).toISOString() })])
    releaseWorkCount(3)
    const summary = { unread: 1, asked: 2, waiting: 5, version: feed.version() }
    expect(await read).toMatchObject({ status: 200, body: summary })
    expect(await original.call('GET', '/inbox/summary')).toMatchObject({ status: 200, body: summary })

    original.closeStore()
    const reopened = await setup({ root: original.root })
    expect(await reopened.call('GET', '/inbox/feed')).toMatchObject({
      status: 200, body: { items: [{ ...existing, readAt: expect.any(String) }, later] },
    })
  })

  it('allows both read modes through the normal Control Web cookie gate', async () => {
    const token = 'inbox-test-token'
    const h = await setup({ webSessionToken: token })
    const feed = h.service()!.p2Stores().feed
    const [first] = feed.insert([inboxPing(0, { needsReply: true }), inboxPing(1)])
    const cookie = WEB_SESSION_COOKIE_NAME + '=' + mintWebSessionCookieValue(token).value
    const browser = { Cookie: cookie, Origin: h.origin, 'X-COS-Web': '1' }

    expect(await h.call('POST', '/inbox/read', { all: true })).toMatchObject({ status: 401 })
    expect(await h.call('POST', '/inbox/read', { all: true }, { Cookie: cookie, Origin: h.origin })).toMatchObject({ status: 401 })
    expect(await h.call('GET', '/inbox/summary', undefined, browser)).toMatchObject({
      status: 200, body: { unread: 2, asked: 1 },
    })
    expect(await h.call('POST', '/inbox/read', { through: first.id }, browser)).toMatchObject({
      status: 200, body: { unread: 1, asked: 1 },
    })
    expect(await h.call('POST', '/inbox/read', { all: true }, browser)).toMatchObject({
      status: 200, body: { unread: 0, asked: 1 },
    })
  })

  it('validates read input and treats all true on an empty inbox as a no-op', async () => {
    const h = await setup()
    for (const body of [[], {}, { all: false }, { all: 'true' }, { through: null }, { through: ' ' },
      { all: true, through: 'fi_nonexistent' }, { all: true, extra: 1 }, { through: 'fi_nonexistent', extra: 1 }]) {
      expect(await h.call('POST', '/inbox/read', body)).toMatchObject({
        status: 400, body: { error: { code: 'invalid_read' } },
      })
    }
    expect(await h.call('POST', '/inbox/read', { through: 'fi_nonexistent' })).toMatchObject({
      status: 404, body: { error: { code: 'feed_item_not_found' } },
    })
    expect(await h.call('POST', '/inbox/read', { all: true })).toMatchObject({
      status: 200, body: { unread: 0, asked: 0, waiting: 0, version: 0 },
    })
    expect(existsSync(join(h.root, 'inbox', 'feed.json'))).toBe(false)
  })

  it('leaves read state unchanged if the mark-all write fails and can retry', async () => {
    const h = await setup()
    const feed = h.service()!.p2Stores().feed
    const rows = feed.insert([inboxPing(0, { needsReply: true })])
    const before = { unread: 1, asked: 1, waiting: 1, version: feed.version() }
    const feedPath = join(h.root, 'inbox', 'feed.json')
    const backup = join(h.root, 'inbox', 'feed-before-test.json')
    renameSync(feedPath, backup)
    mkdirSync(feedPath)
    try {
      expect(await h.call('POST', '/inbox/read', { all: true })).toMatchObject({
        status: 500, body: { error: { code: 'drop_failed' } },
      })
      expect(await h.call('GET', '/inbox/summary')).toMatchObject({ status: 200, body: before })
      expect(feed.list()).toEqual(rows)
    } finally {
      rmdirSync(feedPath)
      renameSync(backup, feedPath)
    }

    h.closeStore()
    const reopened = await setup({ root: h.root })
    expect(await reopened.call('GET', '/inbox/summary')).toMatchObject({ status: 200, body: before })
    expect(await reopened.call('POST', '/inbox/read', { all: true })).toMatchObject({
      status: 200, body: { ...before, unread: 0, version: before.version + 1 },
    })
  })

  it('a move target with a bad label is refused before anything is undone', async () => {
    const h = await setup()
    const filed = await h.call('POST', '/drops', { dropId: randomUUID(), text: 'Draft the onboarding email sequence for new liquor stores', source: 'mac' })
    for (const target of [{ id: 'thread-3', label: 'a\nb' }, { id: 'thread-3', label: 'x'.repeat(201) }, { id: '../x', label: 'ok' }, { id: 'thread-3' }]) {
      const out = await h.call('POST', `/drops/${filed.body.drop.id}/move`, { dest: 'thread', target })
      expect(out.status, JSON.stringify(target)).toBe(400)
      expect(out.body.error.code, JSON.stringify(target)).toBe('invalid_move')  // refused by the route itself
    }
    expect([...h.writers.cards.values()][0].archived).toBe(false)
    expect((await h.call('GET', `/drops/${filed.body.drop.id}`)).body.drop.dest).toBe('new_card')
  })

  it('an Undo it cannot do answers 409 with a reason', async () => {
    const h = await setup()
    const ask = await h.call('POST', '/drops', { dropId: randomUUID(), text: 'what did we decide?', source: 'mac' })
    expect(ask.body.next).toEqual({ kind: 'ask', prompt: 'what did we decide?' })
    const out = await h.call('POST', `/drops/${ask.body.drop.id}/undo`)
    expect(out.status).toBe(409)
    expect(out.body.error).toEqual({ code: 'undo_not_available', message: 'A question cannot be undone. The answer stays.' })
    const linked = await h.call('POST', `/drops/${ask.body.drop.id}/ask`, { clientJobId: randomUUID(), generation: 1 })
    expect(linked.body.drop.links[0].kind).toBe('ask')
  })

  it('answers 503 when its stores cannot open', async () => {
    const app = express(); app.use(express.json())
    app.use('/api', createDropsRouter({ enabled: () => true, service: () => null }))
    const server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)) }); servers.push(server)
    const res = await fetch(`http://127.0.0.1:${(server.address() as { port: number }).port}/api/inbox/summary`)
    expect(res.status).toBe(503)
    expect((await res.json() as any).error.code).toBe('drop_store_unavailable')
  })
})
