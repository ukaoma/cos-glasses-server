// 7.0.130: what a Mac WITHOUT Miles's COORD file sees from the Coordination routes. Public installs have no
// operations/<domain>/wkNN_YYYY/COORD_*.md, so these drive the REAL resolver (resolveCoordFile, resolveCoordStateDir)
// from the environment a fresh install has, not an injected resolveFile. Each case must answer calmly: no 5xx, no
// path, no stack, and a reason the page can turn into plain words.
import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest'
import express from 'express'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { requireApiToken } from '../lib/api-auth.js'
import { mintWebSessionCookieValue, setWebSessionEpochFile, WEB_SESSION_COOKIE_NAME } from '../lib/web-session-auth.js'
import { resetCoordViewCache } from '../lib/coord-view.js'
import { createCoordViewRouter } from './coord-view.js'

const TOKEN = 'coord-empty-state-token'
const ENV_KEYS = ['COS_OPERATIONS_DIR', 'COS_MEETINGS_ROOT', 'COS_SCRIPTS_DIR', 'COS_COORD_FILE', 'COS_COORD_STATE_DIR'] as const
const saved: Record<string, string | undefined> = {}

let root = ''
let server: Server
let base = ''
let port = 0

/** A COS operations tree with one domain and one week folder, the way a COS repo has it, with no COORD file. */
function opsTree(): { ops: string; week: string } {
  const ops = join(root, `ops-${Math.random().toString(36).slice(2)}`)
  mkdirSync(join(ops, 'personal', 'meetings'), { recursive: true })
  const week = join(ops, 'personal', 'wk49_2026')
  mkdirSync(week, { recursive: true })
  return { ops, week }
}

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'coord-empty-'))
  setWebSessionEpochFile(join(root, 'web-session.json'))
  const app = express()
  app.use('/api', requireApiToken(TOKEN, { allowedPorts: () => [port] }))
  app.use(express.json())
  // No resolveFile and no stateDir: the real ones, reading the environment each call.
  app.use('/api', createCoordViewRouter({ lockPath: () => join(root, 'coord-note.lock') }))
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)) })
  port = (server.address() as AddressInfo).port
  base = `http://127.0.0.1:${port}/api`
})

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()))
  setWebSessionEpochFile(null)
  rmSync(root, { recursive: true, force: true })
})

beforeEach(() => {
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k] }
  resetCoordViewCache()
})
afterEach(() => {
  for (const k of ENV_KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] }
  resetCoordViewCache()
})

const view = () => fetch(`${base}/coord/view?hours=24&entries=3`, { headers: { 'x-cos-token': TOKEN } })
const note = (text = 'checking in') => fetch(`${base}/coord/note`, {
  method: 'POST',
  headers: {
    'content-type': 'application/json', cookie: `${WEB_SESSION_COOKIE_NAME}=${mintWebSessionCookieValue(TOKEN).value}`,
    'x-cos-web': '1', origin: `http://127.0.0.1:${port}`,
  },
  body: JSON.stringify({ text }),
})

/** Nothing in an answer may name a folder, a home directory or an exception. */
function expectNoLeak(raw: string): void {
  expect(raw).not.toContain(root)
  expect(raw).not.toMatch(/\/(?:Users|home|private|var|tmp)\//)
  expect(raw).not.toMatch(/\bat [\w.<>]+ \(|Error:|ENOENT|EACCES|stack/i)
}

async function readView(): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await view()
  const raw = await res.text()
  expectNoLeak(raw)
  return { status: res.status, body: JSON.parse(raw) }
}

describe('Coordination on a Mac without Miles’s COORD file (7.0.130)', () => {
  it('no COS repo at all: 200, unavailable, coord_file_not_found; a note is 404 with a code', async () => {
    const { status, body } = await readView()
    expect(status).toBe(200)
    expect(body).toMatchObject({ v: 1, available: false, reason: 'coord_file_not_found', coordinations: [], leases: [] })
    const res = await note()
    const raw = await res.text()
    expectNoLeak(raw)
    expect(res.status).toBe(404)
    expect(JSON.parse(raw)).toEqual({ error: 'coord_file_not_found' })
  })

  it('a COS repo with no COORD file: 200, unavailable, coord_file_not_found; a note is 404', async () => {
    process.env.COS_OPERATIONS_DIR = opsTree().ops
    const { status, body } = await readView()
    expect(status).toBe(200)
    expect(body).toMatchObject({ available: false, reason: 'coord_file_not_found', coordinations: [] })
    const res = await note()
    expectNoLeak(await res.text())
    expect(res.status).toBe(404)
  })

  it('COS_COORD_FILE naming a file that is not there: unavailable, not an error', async () => {
    process.env.COS_COORD_FILE = join(root, 'nowhere', 'COORD_missing.md')
    const { status, body } = await readView()
    expect(status).toBe(200)
    expect(body).toMatchObject({ available: false, reason: 'coord_file_not_found' })
  })

  it('an unreadable COORD file: 200, unavailable, coord_unreadable (never a 5xx); a note is 409 with a code', async () => {
    const { ops, week } = opsTree()
    const file = join(week, 'COORD_locked.md')
    writeFileSync(file, '### 2026-12-06 10:00 CST: Lane (Claude): START x\n')
    chmodSync(file, 0o000)
    try {
      process.env.COS_OPERATIONS_DIR = ops
      const { status, body } = await readView()
      expect(status).toBe(200)
      expect(body).toMatchObject({ v: 1, available: false, reason: 'coord_unreadable', coordinations: [], leases: [] })
      const res = await note()
      const raw = await res.text()
      expectNoLeak(raw)
      expect(res.status).toBe(409)
      expect(JSON.parse(raw)).toEqual({ error: 'coord_file_unwritable' })
      // A note about one coordination reads the log first: still a 409 with a code, never a 5xx.
      const about = await fetch(`${base}/coord/note`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie: `${WEB_SESSION_COOKIE_NAME}=${mintWebSessionCookieValue(TOKEN).value}`, 'x-cos-web': '1', origin: `http://127.0.0.1:${port}` },
        body: JSON.stringify({ text: 'about it', coordinationId: 'coord-v-7.0.1' }),
      })
      const aboutRaw = await about.text()
      expectNoLeak(aboutRaw)
      expect(about.status).toBe(409)
      expect(JSON.parse(aboutRaw)).toEqual({ error: 'coord_unreadable' })
    } finally { chmodSync(file, 0o644) }
  })

  it('a COORD file that vanished after discovery reads as not found, and the next file is found on the next read', async () => {
    const { ops, week } = opsTree()
    const first = join(week, 'COORD_first.md')
    writeFileSync(first, '### 2026-12-06 10:00 CST: Lane (Claude): START x\n')
    process.env.COS_OPERATIONS_DIR = ops
    expect((await readView()).body).toMatchObject({ available: true })
    rmSync(first)
    const gone = await readView()
    expect(gone.status).toBe(200)
    expect(gone.body).toMatchObject({ available: false, reason: 'coord_file_not_found' })
    writeFileSync(join(week, 'COORD_second.md'), '')
    const next = await readView()
    expect(next.body).toMatchObject({ available: true })
    expect((next.body.source as { file: string }).file).toBe('COORD_second.md')
  })

  it('an empty COORD file: available with no coordinations, and a note can start it', async () => {
    const { ops, week } = opsTree()
    writeFileSync(join(week, 'COORD_empty.md'), '')
    process.env.COS_OPERATIONS_DIR = ops
    const { status, body } = await readView()
    expect(status).toBe(200)
    expect(body).toMatchObject({ v: 1, available: true, coordinations: [], leases: [] })
    expect((body.source as { file: string }).file).toBe('COORD_empty.md')
    const res = await note('first line')
    expectNoLeak(await res.text())
    expect(res.status).toBe(201)
  })
})
