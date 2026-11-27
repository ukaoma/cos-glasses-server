import { TURN_ATTACHMENTS_HEADING } from '../lib/turn-file-receipt.js'
// The queue routes and the drainer, against a real express server and real files.
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'

// HOISTED, and it has to be. `DATA_DIR` in lib/data-dir.ts is a module-level const
// evaluated at IMPORT time, so setting COS_DATA_DIR in beforeEach is a no-op: every
// test in the file would share whichever directory happened to be set when the store
// was first imported. The first version of this file did exactly that and a cancelled
// row from one test showed up inside another. Isolation is then per-THREAD-ID below,
// which is also closer to production, where many threads share one queue directory.
const FIXTURE = vi.hoisted(() => {
  const { mkdtempSync } = require('node:fs') as typeof import('node:fs')
  const { tmpdir } = require('node:os') as typeof import('node:os')
  const { join } = require('node:path') as typeof import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'cos-tq-routes-'))
  process.env.COS_DATA_DIR = dir
  return { dir }
})
import express from 'express'
import { rmSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { turnAttachmentLine } from '../lib/session-turn-attachments.js'
import { request, type Server } from 'node:http'
import { createThreadTurnQueueRouter, drainThread, type ThreadTurnQueueDeps } from './thread-turn-queue.js'
import { readQueue, writeQueue } from '../lib/thread-turn-queue-store.js'
import { MAX_QUEUED_PER_THREAD, MAX_DELIVERY_ATTEMPTS, QUEUED_TURN_TTL_MS, FENCE_HELD_TURN_TTL_MS, type QueuedThreadTurn } from '../lib/thread-turn-queue.js'

let server: Server | null = null
/** Unique per test, so two tests cannot see each other's queue file. */
let threadId = ''
let seq = 0
let baseUrl = ''
let clock = 10_000
let gate = { attachable: false, reason: 'native_thread_working' as string | null }
let ended = false
let activity: 'working' | 'idle' | 'unknown' = 'working'
let delivered: string[] = []
let deliverResult: { ok: boolean; reason?: string } = { ok: true }

function deps(): ThreadTurnQueueDeps {
  return {
    occupancy: () => gate,
    turnEnded: () => ended,
    activity: () => activity,
    deliver: async (t: QueuedThreadTurn) => { delivered.push(t.clientTurnId); return deliverResult },
    now: () => clock,
  }
}

async function start(overrides: Partial<ThreadTurnQueueDeps> = {}): Promise<void> {
  const app = express()
  app.use(express.json())
  app.use('/api', createThreadTurnQueueRouter({ ...deps(), ...overrides }))
  await new Promise<void>(r => { server = app.listen(0, '127.0.0.1', () => r()) })
  const addr = server!.address()
  baseUrl = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`
}

function http(method: string, path: string, body?: unknown): Promise<{ status: number; json: any }> {
  return new Promise(resolve => {
    const data = body === undefined ? undefined : JSON.stringify(body)
    const req = request(`${baseUrl}${path}`, {
      method,
      headers: data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : {},
    }, res => {
      let raw = ''
      res.on('data', c => { raw += c })
      res.on('end', () => { try { resolve({ status: res.statusCode ?? 0, json: JSON.parse(raw || '{}') }) } catch { resolve({ status: res.statusCode ?? 0, json: {} }) } })
    })
    if (data) req.write(data)
    req.end()
  })
}

let POST = ''

beforeEach(() => {
  threadId = `thr-${++seq}`
  POST = `/api/agent-sessions/claude/${threadId}/queued-turns`
  clock = 10_000
  gate = { attachable: false, reason: 'native_thread_working' }
  ended = false; activity = 'working'; delivered = []; deliverResult = { ok: true }
})
afterEach(async () => {
  await new Promise<void>(r => server ? server.close(() => r()) : r())
  server = null
})
afterAll(() => { rmSync(FIXTURE.dir, { recursive: true, force: true }) })

describe('parking a turn at a busy thread', () => {
  it('accepts it with 202 and a queue position', async () => {
    // The behaviour Miles asked for: "if there's a session that's still running, that
    // would just put it into the queue the same way that the user has the ability to do".
    await start()
    const res = await http('POST', POST, { clientTurnId: 'ct-1', cosSessionId: 'cos-1', prompt: 'ship it' })
    expect(res.status).toBe(202)
    expect(res.json).toMatchObject({ queued: true, clientTurnId: 'ct-1', position: 0, waitingOn: 'native_thread_working' })
  })

  it('tells the client to send NOW when the thread is actually free', async () => {
    // Queueing a free thread would add a pointless round trip and a wrong pending row.
    gate = { attachable: true, reason: null }
    await start()
    const res = await http('POST', POST, { clientTurnId: 'ct-1', cosSessionId: 'cos-1', prompt: 'ship it' })
    expect(res.status).toBe(409)
    expect(res.json).toMatchObject({ error: 'thread_free', hint: 'send_now' })
  })

  it('refuses outright for a reason that can never clear', async () => {
    // Queueing against a structural refusal would be a lie told politely.
    gate = { attachable: false, reason: 'unsupported_provider' }
    await start()
    const res = await http('POST', POST, { clientTurnId: 'ct-1', cosSessionId: 'cos-1', prompt: 'x' })
    expect(res.status).toBe(423)
    expect(res.json).toMatchObject({ error: 'unsupported_provider', queueable: false })
  })

  // 6.51.0: Cursor queues ONLY a composer its own hooks show mid-turn (occupancy says
  // `native_thread_working` for exactly that), because its Stop hook is the only way in.
  // Every other reason refuses as before, including ones that are queueable for Claude
  // and Codex: for Cursor nothing but a Stop hook can ever deliver.
  it('refuses cursor for every reason but a hook-proven turn in progress', async () => {
    await start()
    for (const reason of ['unsupported_provider', 'probe_failed', 'live_desktop_process', 'native_target_busy', null]) {
      gate = { attachable: reason === null, reason }
      const res = await http('POST', `/api/agent-sessions/cursor/${threadId}/queued-turns`, {
        clientTurnId: `ct-cursor-${String(reason)}`, cosSessionId: 'cos-1', prompt: 'x',
      })
      expect(res.status, String(reason)).toBe(423)
      expect(res.json, String(reason)).toMatchObject({ error: 'unsupported_provider', queueable: false })
    }
    expect(readQueue('cursor', threadId, clock)).toEqual([])
  })

  it('parks a cursor turn when the hooks show that composer mid-turn', async () => {
    gate = { attachable: false, reason: 'native_thread_working' }
    await start()
    const res = await http('POST', `/api/agent-sessions/cursor/${threadId}/queued-turns`, {
      clientTurnId: 'ct-cursor-1', cosSessionId: 'cos-1', prompt: 'after this turn',
    })
    expect(res.status).toBe(202)
    expect(res.json).toMatchObject({ queued: true, position: 0, waitingOn: 'native_thread_working' })
    expect(readQueue('cursor', threadId, clock).map(t => t.status)).toEqual(['waiting'])
  })

  it('never drains a cursor turn itself, even when everything looks ready; the TTL still retires it', async () => {
    gate = { attachable: true, reason: null }
    ended = true; activity = 'idle'
    writeQueue('cursor', threadId, [{
      clientTurnId: 'ct-cursor-2', cosSessionId: 'cos-1', provider: 'cursor', threadId, prompt: 'x',
      queuedAt: clock, status: 'waiting', attempts: 0,
    }])
    const held = await drainThread('cursor', threadId, deps())
    expect(held).toEqual({ delivered: 0, held: 1, retired: 0 })
    expect(delivered).toEqual([])
    clock += QUEUED_TURN_TTL_MS
    const later = await drainThread('cursor', threadId, deps())
    expect(later.retired).toBe(1)
    expect(delivered).toEqual([])
    expect(readQueue('cursor', threadId, clock)[0]).toMatchObject({ status: 'expired', reason: 'queued_turn_expired' })
  })

  it('rejects a duplicate id, so a retried request cannot double-post', async () => {
    await start()
    await http('POST', POST, { clientTurnId: 'ct-1', cosSessionId: 'cos-1', prompt: 'ship it' })
    const again = await http('POST', POST, { clientTurnId: 'ct-1', cosSessionId: 'cos-1', prompt: 'ship it' })
    expect(again.status).toBe(409)
    expect(again.json.error).toBe('duplicate_turn')
  })

  it('survives a restart, because the phone is pocketed exactly when this matters', async () => {
    await start()
    await http('POST', POST, { clientTurnId: 'ct-1', cosSessionId: 'cos-1', prompt: 'ship it' })
    // Read back through the STORE, not the router's memory: nothing is held in RAM.
    expect(readQueue('claude', threadId, clock).map(t => t.clientTurnId)).toEqual(['ct-1'])
  })
})

describe('listing and cancelling', () => {
  it('lists what is waiting with a preview and a position', async () => {
    await start()
    await http('POST', POST, { clientTurnId: 'ct-1', cosSessionId: 'cos-1', prompt: 'ship it' })
    const res = await http('GET', POST)
    expect(res.json.turns[0]).toMatchObject({ clientTurnId: 'ct-1', status: 'waiting', position: 0, preview: 'ship it' })
  })

  it('cancels a waiting turn — the × control on the desktop queue', async () => {
    await start()
    await http('POST', POST, { clientTurnId: 'ct-1', cosSessionId: 'cos-1', prompt: 'ship it' })
    const res = await http('DELETE', `${POST}/ct-1`)
    expect(res.status).toBe(200)
    expect(readQueue('claude', threadId, clock)[0].status).toBe('cancelled')
  })

  it('refuses to cancel one already handed to the adapter', async () => {
    // It cannot be recalled, and saying otherwise is the one lie this feature must not
    // tell. The row is put into `delivering` DIRECTLY rather than by racing a hanging
    // deliver — a sleep-and-hope test would be flaky and would leave a dangling promise.
    await start()
    await http('POST', POST, { clientTurnId: 'ct-1', cosSessionId: 'cos-1', prompt: 'ship it' })
    const q = readQueue('claude', threadId, clock)
    q[0].status = 'delivering'
    writeQueue('claude', threadId, q)

    const res = await http('DELETE', `${POST}/ct-1`)
    expect(res.status).toBe(409)
    expect(res.json.error).toBe('already_delivering')
    expect(readQueue('claude', threadId, clock)[0].status).toBe('delivering')
  })

  it('404s an unknown turn rather than inventing one', async () => {
    await start()
    expect((await http('DELETE', `${POST}/nope`)).status).toBe(404)
  })
})

describe('the drainer', () => {
  const park = async (id: string) => http('POST', POST, { clientTurnId: id, cosSessionId: 'cos-1', prompt: `p-${id}` })

  it('delivers nothing while the gate refuses, however long it waits', async () => {
    await start(); await park('ct-1')
    clock += 60_000
    const out = await drainThread('claude', threadId, deps())
    expect(out.delivered).toBe(0)
    expect(delivered).toEqual([])
    expect(readQueue('claude', threadId, clock)[0].status).toBe('waiting')
  })

  it('delivers once the turn ends and the gate opens', async () => {
    await start(); await park('ct-1')
    gate = { attachable: true, reason: null }; ended = true
    const out = await drainThread('claude', threadId, deps())
    expect(out.delivered).toBe(1)
    expect(delivered).toEqual(['ct-1'])
    expect(readQueue('claude', threadId, clock)[0].status).toBe('delivered')
  })

  it('records the attempt BEFORE calling deliver, so a crash cannot retry forever', async () => {
    // The ceiling only bounds anything if it survives the crash it is bounding.
    await start(); await park('ct-1')
    gate = { attachable: true, reason: null }; ended = true
    let seenAttempts = -1
    await drainThread('claude', threadId, {
      ...deps(),
      deliver: async () => {
        seenAttempts = readQueue('claude', threadId, clock)[0].attempts
        throw new Error('process died')
      },
    })
    expect(seenAttempts).toBe(1)
  })

  it('6.53.0: a cancel on the thread holds its parked turns until the hold passes, then delivers', async () => {
    await start(); await park('ct-1')
    gate = { attachable: true, reason: null }; ended = true
    const holdUntil = clock + 120_000
    const held = await drainThread('claude', threadId, { ...deps(), cancelHoldUntil: () => holdUntil })
    expect(held).toEqual({ delivered: 0, held: 1, retired: 0 })
    expect(delivered).toEqual([])
    expect(readQueue('claude', threadId, clock)[0]).toMatchObject({ status: 'waiting', attempts: 0 })
    clock = holdUntil
    expect((await drainThread('claude', threadId, { ...deps(), cancelHoldUntil: () => holdUntil })).delivered).toBe(1)
    expect(delivered).toEqual(['ct-1'])
    // A throwing read is no hold: the gate still decides. (Parking needs a busy thread.)
    gate = { attachable: false, reason: 'native_thread_working' }
    await park('ct-2')
    gate = { attachable: true, reason: null }
    expect((await drainThread('claude', threadId, { ...deps(), cancelHoldUntil: () => { throw new Error('boom') } })).delivered).toBe(1)
    expect(delivered).toEqual(['ct-1', 'ct-2'])
  })

  it('6.53.0: a turn cancelled while it was being admitted is settled cancelled, never re-sent', async () => {
    await start(); await park('ct-1')
    gate = { attachable: true, reason: null }; ended = true
    deliverResult = { ok: false, reason: 'turn_cancelled', serverRetryable: false } as typeof deliverResult
    const out = await drainThread('claude', threadId, deps())
    expect(out).toEqual({ delivered: 0, held: 0, retired: 1 })
    expect(readQueue('claude', threadId, clock)[0]).toMatchObject({ status: 'cancelled', reason: 'turn_cancelled', settledAt: clock })
    deliverResult = { ok: true }
    await drainThread('claude', threadId, deps())
    expect(delivered).toEqual(['ct-1'])
  })

  it('returns a failed turn to waiting rather than burning it', async () => {
    await start(); await park('ct-1')
    gate = { attachable: true, reason: null }; ended = true
    deliverResult = { ok: false, reason: 'transient' }
    await drainThread('claude', threadId, deps())
    const row = readQueue('claude', threadId, clock)[0]
    expect(row.status).toBe('waiting')
    expect(row.attempts).toBe(1)
  })

  it('gives up after the attempt ceiling instead of writing in a loop', async () => {
    await start(); await park('ct-1')
    gate = { attachable: true, reason: null }; ended = true
    deliverResult = { ok: false, reason: 'nope' }
    for (let i = 0; i < 8; i++) await drainThread('claude', threadId, deps())
    const row = readQueue('claude', threadId, clock)[0]
    expect(row.status).toBe('refused')
    expect(row.attempts).toBeLessThanOrEqual(5)
  })

  it('re-observes between turns, because delivering one makes the thread busy again', async () => {
    await start(); await park('ct-1'); await park('ct-2')
    gate = { attachable: true, reason: null }; ended = true
    let call = 0
    await drainThread('claude', threadId, {
      ...deps(),
      // The thread goes busy the moment the first turn lands.
      occupancy: () => (call++ === 0 ? { attachable: true, reason: null } : { attachable: false, reason: 'native_thread_working' }),
    })
    expect(delivered).toEqual(['ct-1'])
    expect(readQueue('claude', threadId, clock).find(t => t.clientTurnId === 'ct-2')!.status).toBe('waiting')
  })

  it('scans a refused thread once per drain and checks it again next time', async () => {
    await start()
    for (let i = 0; i < MAX_QUEUED_PER_THREAD; i++) await park(`ct-${i}`)
    const occupancy = vi.fn(() => gate)
    expect((await drainThread('claude', threadId, { ...deps(), occupancy })).held).toBe(MAX_QUEUED_PER_THREAD)
    expect(occupancy).toHaveBeenCalledTimes(1)
    await drainThread('claude', threadId, { ...deps(), occupancy })
    expect(occupancy).toHaveBeenCalledTimes(2)
    expect(delivered).toEqual([])
  })

  it('still applies each row expiry and attempt ceiling under one fence refusal', async () => {
    await start(); await park('old'); await park('exhausted'); await park('fence-held')
    clock = FENCE_HELD_TURN_TTL_MS + 10_000
    const rows = readQueue('claude', threadId, clock)
    rows[0].queuedAt = clock - FENCE_HELD_TURN_TTL_MS
    rows[1].queuedAt = clock - 1; rows[1].attempts = MAX_DELIVERY_ATTEMPTS
    rows[2].queuedAt = clock - QUEUED_TURN_TTL_MS - 1
    writeQueue('claude', threadId, rows)
    const occupancy = vi.fn(() => ({ attachable: false, reason: 'native_target_fenced' }))
    expect(await drainThread('claude', threadId, { ...deps(), occupancy })).toEqual({ delivered: 0, held: 1, retired: 2 })
    expect(occupancy).toHaveBeenCalledTimes(1)
    expect(readQueue('claude', threadId, clock).map(t => t.status)).toEqual(['expired', 'refused', 'waiting'])
  })
})

describe('a gate refusal does not spend the delivery ceiling', () => {
  // THE SCENARIO NOTHING EXERCISED. Occupancy says attachable, the drainer attempts,
  // and the attach ROUTE refuses on checks occupancy does not run. Measured in the
  // field: three of Miles's turns retired with attempts=5 / attach_409 in ~2 minutes,
  // never delivered, while the 6h TTL never got to matter.
  const park = async (id: string) =>
    http('POST', POST, { clientTurnId: id, cosSessionId: 'cos-1', prompt: `p-${id}` })

  const drainWith = async (result: { ok: boolean; reason?: string; serverRetryable?: boolean }) => {
    gate = { attachable: true, reason: null }; ended = true
    deliverResult = result
    await drainThread('claude', threadId, deps())
    return readQueue('claude', threadId, clock)[0]
  }

  it('REFUNDS the attempt for a queueable reason and stays waiting', async () => {
    await start(); await park('ct-1')
    const row = await drainWith({ ok: false, reason: 'native_target_busy' })
    expect(row.status).toBe('waiting')
    expect(row.attempts).toBe(0)
    expect(row.reason).toBe('native_target_busy')
  })

  it('SPENDS the attempt for a refusal that can never clear', async () => {
    // 6.36.21 CHANGED THE EXAMPLE, not the rule. This used `native_target_fenced`,
    // on the reasoning that waiting cannot resolve "may or may not have landed".
    // A person resolves it, and now they can: Control's Release works, releasing is
    // visible to `occupancy`, and the turn lands on that event. So a fence REFUNDS.
    //
    // The rule itself is unchanged and still needs a witness, so this now uses a
    // genuinely structural refusal -- one no amount of waiting or human action clears.
    await start(); await park('ct-1')
    const row = await drainWith({ ok: false, reason: 'native_thread_changed' })
    expect(row.status).toBe('waiting')
    expect(row.attempts).toBe(1)
  })

  it('REFUNDS the attempt for a fence, which a person will clear', async () => {
    // The whole reason the fence had to become visible to `occupancy`: five spent
    // attempts retire a turn in about two minutes, and the only fence this system
    // has produced sat for roughly 40 hours.
    await start(); await park('ct-1')
    const row = await drainWith({ ok: false, reason: 'native_target_fenced' })
    expect(row.status).toBe('waiting')
    expect(row.attempts).toBe(0)
  })

  it("obeys the turn route's own retryable verdict over our inference", async () => {
    await start(); await park('ct-1')
    // Queueable by reason, but the server says no. The server wins.
    const row = await drainWith({ ok: false, reason: 'native_target_busy', serverRetryable: false })
    expect(row.attempts).toBe(1)
  })

  it('FAILS CLOSED on an unrecognised reason', async () => {
    // A refusal added upstream must be bounded by default, never retried forever.
    await start(); await park('ct-1')
    expect((await drainWith({ ok: false, reason: 'brand_new_refusal' })).attempts).toBe(1)
  })

  it('FAILS CLOSED when there is no reason at all', async () => {
    // Split from the case above: my first version parked a SECOND turn into the same
    // queue and then read row [0], which had already been drained once — so it read 2
    // and looked like a defect in the code rather than in the fixture.
    await start(); await park('ct-1')
    expect((await drainWith({ ok: false })).attempts).toBe(1)
  })

  it('never survives forever: the ceiling still retires a genuinely failing turn', async () => {
    await start(); await park('ct-1')
    gate = { attachable: true, reason: null }; ended = true
    deliverResult = { ok: false, reason: 'attach_failed' }
    for (let i = 0; i < 8; i++) await drainThread('claude', threadId, deps())
    const row = readQueue('claude', threadId, clock)[0]
    expect(row.status).toBe('refused')
    expect(row.attempts).toBeLessThanOrEqual(5)
  })

  it('keeps the crash-safety property: the attempt is on disk BEFORE the call', async () => {
    // The refund happens after the outcome is known; a crash mid-delivery therefore
    // still leaves the attempt counted, which is what bounds an unbounded retry.
    await start(); await park('ct-1')
    gate = { attachable: true, reason: null }; ended = true
    let onDisk = -1
    await drainThread('claude', threadId, {
      ...deps(),
      deliver: async () => {
        onDisk = readQueue('claude', threadId, clock)[0].attempts
        throw new Error('process died')
      },
    })
    expect(onDisk).toBe(1)
  })
})

describe('queue editing and Codex ownership', () => {
  it('edits a COS slot in place with full text available after local data loss', async () => {
    await start()
    await http('POST', POST, { clientTurnId: 'edit-1', cosSessionId: 'cos-1', prompt: 'a'.repeat(3000) })
    await http('POST', POST, { clientTurnId: 'edit-2', cosSessionId: 'cos-1', prompt: 'second' })
    expect((await http('GET', POST)).json.turns[0]).toMatchObject({ prompt: 'a'.repeat(3000), editable: true })
    expect((await http('PATCH', `${POST}/edit-1`, { prompt: 'changed' })).status).toBe(200)
    expect(readQueue('claude', threadId, clock).map(r => [r.clientTurnId, r.prompt])).toEqual([['edit-1', 'changed'], ['edit-2', 'second']])
    expect((await http('PATCH', `${POST}/missing`, { prompt: 'never send' })).status).toBe(409)
  })

  it('does not lose a new enqueue, cancellation or edit during an awaited delivery', async () => {
    await start()
    for (const id of ['first', 'second', 'third']) await http('POST', POST, { clientTurnId: id, cosSessionId: 'cos-1', prompt: id })
    gate = { attachable: true, reason: null }; ended = true; activity = 'idle'
    const seen: string[] = []
    await drainThread('claude', threadId, { ...deps(), deliver: async turn => {
      seen.push(turn.prompt)
      if (turn.clientTurnId === 'first') {
        expect((await http('PATCH', `${POST}/first`, { prompt: 'too late' })).status).toBe(409)
        await http('DELETE', `${POST}/second`)
        await http('PATCH', `${POST}/third`, { prompt: 'third edited' })
        const fresh = readQueue('claude', threadId, clock)
        writeQueue('claude', threadId, [...fresh, { ...fresh[0], clientTurnId: 'fourth', status: 'waiting', prompt: 'new' }])
      }
      return { ok: true }
    } })
    expect(seen).toEqual(['first', 'third edited'])
    expect(readQueue('claude', threadId, clock).map(r => [r.clientTurnId, r.status])).toEqual([['first','delivered'],['second','cancelled'],['third','delivered'],['fourth','waiting']])
  })

  it('lists and edits native Codex rows, and refuses a vanished row without enqueueing', async () => {
    let native = [{ id: 'native-one', input: [{ type: 'text', text: 'whole message' }], clientUserMessageId: 'client-one' }]
    const app = express(); app.use(express.json())
    app.use('/api', createThreadTurnQueueRouter({ ...deps(), nativeQueue: {
      list: async () => native,
      update: async (_t, id, prompt) => { const row = native.find(r => r.id === id); if (!row) throw Error('gone'); row.input[0].text = prompt },
      cancel: async (_t, id) => { const found = native.some(r => r.id === id); native = native.filter(r => r.id !== id); return found },
    } }))
    await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()) })
    const addr = server!.address() as { port: number }; baseUrl = `http://127.0.0.1:${addr.port}`
    const path = `/api/agent-sessions/codex/${threadId}/queued-turns`
    expect((await http('GET', path)).json.turns[0]).toMatchObject({ clientTurnId: 'codex-native:native-one', prompt: 'whole message', owner: 'codex', editable: true })
    expect((await http('PATCH', `${path}/codex-native:native-one`, { prompt: 'changed' })).json.updated).toBe(true)
    expect(native[0].input[0].text).toBe('changed')
    const appendix = '\n\n' + TURN_ATTACHMENTS_HEADING + '\n- Photo "review.png" (image/png, 1 KB): "/Users/test/private/review.png"'
    native[0].input[0].text += appendix
    const withFile = (await http('GET', path)).json.turns[0]
    expect(withFile).toMatchObject({ prompt: 'changed', attachmentNames: ['review.png'], status: 'waiting' })
    expect(JSON.stringify(withFile)).not.toContain('/Users/')
    expect((await http('PATCH', `${path}/codex-native:native-one`, { prompt: 'edited', expectedPrompt: 'changed', keepFiles: true })).json.updated).toBe(true)
    expect(native[0].input[0].text).toBe('edited' + appendix)

    expect((await http('DELETE', `${path}/codex-native:native-one`)).json.status).toBe('cancelled')
    expect((await http('PATCH', `${path}/codex-native:native-one`, { prompt: 'duplicate?' })).status).toBe(409)
    expect(readQueue('codex', threadId, clock)).toEqual([])
  })
})

it('does not report an empty queue when native Codex cannot be read', async () => {
  const app = express(); app.use(express.json())
  app.use('/api', createThreadTurnQueueRouter({ ...deps(), nativeQueue: {
    list: async () => { throw Error('offline') }, update: async () => {}, cancel: async () => false,
  } }))
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', () => resolve()) })
  baseUrl = `http://127.0.0.1:${(server!.address() as { port: number }).port}`
  const result = await http('GET', `/api/agent-sessions/codex/${threadId}/queued-turns`)
  expect(result.status).toBe(503)
  expect(result.json).not.toHaveProperty('turns')
})

describe('6.62.0 (W14): a parked Agent CLI chat turn drains once the chat is quiet', () => {
  beforeEach(() => { threadId = `0000000${seq++}-0000-4000-8000-000000000000`.slice(0, 36); delivered = []; clock = 10_000 })
  it('holds while the gate reads working, delivers when it reads free; composers still never drain here', async () => {
    writeQueue('cursor', threadId, [{
      clientTurnId: 'ct-cli-1', cosSessionId: 'cos-1', provider: 'cursor', threadId, prompt: 'next',
      queuedAt: clock, status: 'waiting', attempts: 0,
    }])
    gate = { attachable: false, reason: 'native_thread_working' }
    const cli = { ...deps(), cursorCliChat: () => true }
    expect(await drainThread('cursor', threadId, cli)).toEqual({ delivered: 0, held: 1, retired: 0 })
    gate = { attachable: true, reason: null }
    ended = false; activity = 'working'
    // The quiet window is the CLI chat's turn-ended signal: no transcript clock is needed.
    expect((await drainThread('cursor', threadId, cli)).delivered).toBe(1)
    expect(delivered).toEqual(['ct-cli-1'])

    writeQueue('cursor', threadId, [{
      clientTurnId: 'ct-composer', cosSessionId: 'cos-1', provider: 'cursor', threadId, prompt: 'x',
      queuedAt: clock, status: 'waiting', attempts: 0,
    }])
    delivered = []
    const composer = { ...deps(), cursorCliChat: () => false }
    expect((await drainThread('cursor', threadId, composer)).delivered).toBe(0)
    const throwing = { ...deps(), cursorCliChat: () => { throw new Error('x') } }
    expect((await drainThread('cursor', threadId, throwing)).delivered).toBe(0)
    expect(delivered).toEqual([])
  })
})

describe('6.62.0 /qa (Q3): a parked turn carries the client\'s Continue-note acknowledgement', () => {
  beforeEach(() => { threadId = `0000000${seq++}-0000-4000-8000-0000000000aa`.slice(0, 36); clock = 10_000 })
  it('stores it only when the header says 1', async () => {
    gate = { attachable: false, reason: 'native_thread_working' }
    await start()
    for (const [id, value] of [['ct-ack-1', '1'], ['ct-ack-0', undefined]] as const) {
      const res = await fetch(`${baseUrl}/api/agent-sessions/codex/${threadId}/queued-turns`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(value ? { 'X-COS-Continue-Note': value } : {}) },
        body: JSON.stringify({ clientTurnId: id, cosSessionId: 'cos-1', prompt: `p ${id}` }),
      })
      expect(res.status).toBe(202)
    }
    const rows = readQueue('codex', threadId, clock)
    expect(rows.find(r => r.clientTurnId === 'ct-ack-1')?.continueNoteAck).toBe(true)
    expect(rows.find(r => r.clientTurnId === 'ct-ack-0')).not.toHaveProperty('continueNoteAck')
  })
})

it('previews only the image occupying the selected waiting slot, including a store-backed native receipt', async () => {
  const ids = ['m_' + '1'.repeat(24), 'm_' + '2'.repeat(24)]
  const pixels = Buffer.from('R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==', 'base64')
  const resolveUsable = (id: string) => {
    if (!ids.includes(id)) throw Error('missing')
    return { record: { ref: { id, label: 'photo.gif', kind: 'user_photo' as const, mime: 'image/png' as const, width: 1, height: 1, createdAt: new Date(0).toISOString() } },
      path: join(FIXTURE.dir, id, 'file', 'photo.gif') }
  }
  for (const id of ids) mkdirSync(join(FIXTURE.dir, id, 'file'), { recursive: true })
  const image = resolveUsable(ids[1]!)
  writeFileSync(resolveUsable(ids[0]!).path, 'not an image')
  writeFileSync(image.path, pixels)
  const appendix = '\n\n' + TURN_ATTACHMENTS_HEADING + '\n' + turnAttachmentLine(image.record.ref, image.path)
  const native = [{ id: 'sample', clientUserMessageId: 'sample-client', input: [{ type: 'text', text: 'review' + appendix }] }]
  await start({ turnAttachmentStore: { resolveUsable, associate: async () => {} },
    nativeQueue: { list: async () => native, update: async () => {}, cancel: async () => false } })
  const key = 'queued-photo'
  const row: QueuedThreadTurn = { provider: 'claude', threadId, clientTurnId: key, cosSessionId: 'cos-1', prompt: 'review',
    queuedAt: clock, status: 'waiting', attempts: 0, attachmentIds: ids, attachmentNames: ['photo.gif', 'photo.gif'] }
  writeQueue('claude', threadId, [row])
  const url = baseUrl + POST + '/' + key + '/images/'
  const response = await fetch(url + '1')
  expect(response.headers.get('content-type')).toContain('image/gif')
  expect(Buffer.from(await response.arrayBuffer())).toEqual(pixels)
  expect((await fetch(url + '0')).status).toBe(415)
  expect((await fetch(url + '2')).status).toBe(404)
  expect(readQueue('claude', threadId, clock)[0]).toEqual(row)
  writeQueue('claude', threadId, [])
  expect((await fetch(url + '1')).status).toBe(404)
  const nativeUrl = baseUrl + POST.replace('/claude/', '/codex/') + '/codex-native:sample/images/0'
  expect(Buffer.from(await (await fetch(nativeUrl)).arrayBuffer())).toEqual(pixels)
  native[0]!.input[0]!.text = 'review' + appendix.replace('photo.gif"', 'different.gif"')
  expect((await fetch(nativeUrl)).status).toBe(404)
})
