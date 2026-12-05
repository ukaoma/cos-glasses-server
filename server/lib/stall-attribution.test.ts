// 2026-12-05: event-loop stall attribution. Real fs and JSON calls, a fake clock for the window.
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import {
  activityNameForRequest, formatStallCause, installStallAttribution, runAsActivity, takeStallCause,
} from './stall-attribution.js'

let restore: (() => void) | null = null
afterEach(() => { restore?.(); restore = null })

describe('stall attribution', () => {
  it('folds request ids into a route name', () => {
    expect(activityNameForRequest('GET', '/api/agent-sessions/3f1c2a9b-1e08-442d-be23-ad8addb40e04/turns?limit=5'))
      .toBe('GET /api/agent-sessions/*/turns')
    expect(activityNameForRequest('POST', '/api/display/123456')).toBe('POST /api/display/*')
  })

  it('charges sync fs and JSON time to the request that made the call, and names the slow call', () => {
    let clock = 0
    restore = installStallAttribution({ now: () => clock })
    const dir = mkdtempSync(join(tmpdir(), 'stall-attr-'))
    try {
      writeFileSync(join(dir, 'a.jsonl'), '{"a":1}\n')
      takeStallCause(clock)
      runAsActivity('GET /api/sessions', () => {
        // Each wrapped call reads the clock twice; advance it inside a getter-free way by
        // reading through an fs call whose duration we fake with the clock below.
        clock += 10; readdirSync(dir)
        const t0 = clock
        clock = t0 + 1_200 // past the 1 s mark: the next call is "mid-stall"
        const text = readFileSync(join(dir, 'a.jsonl'), 'utf8')
        JSON.parse(text)
      })
      readdirSync(dir) // outside any request
      const cause = takeStallCause(clock)
      expect(cause.syncCalls).toBe(4)
      expect(cause.activities.map(a => a.name)).toEqual(expect.arrayContaining(['GET /api/sessions', 'background']))
      expect(cause.ops.map(o => o.op)).toEqual(expect.arrayContaining(['readdirSync', 'readFileSync', 'JSON.parse']))
      expect(cause.mid?.activity).toBe('GET /api/sessions')
      expect(cause.mid?.op).toBe('readFileSync')
      expect(cause.mid?.stack).toContain('stall-attribution.test.ts')
      // The window resets on take.
      expect(takeStallCause(clock).syncCalls).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('records a single slow call with its target and stack', () => {
    let clock = 0
    let slowNext = false
    restore = installStallAttribution({ now: () => { const v = clock; if (slowNext) { clock += 250; slowNext = false } return v } })
    const dir = mkdtempSync(join(tmpdir(), 'stall-attr-'))
    try {
      const file = join(dir, 'big.jsonl')
      writeFileSync(file, 'x')
      takeStallCause(clock)
      runAsActivity('GET /api/x', () => { slowNext = true; readFileSync(file, 'utf8') })
      const cause = takeStallCause(clock)
      expect(cause.slowest?.op).toBe('readFileSync')
      expect(cause.slowest?.ms).toBe(250)
      expect(cause.slowest?.target).toContain('big.jsonl')
      expect(cause.slowest?.activity).toBe('GET /api/x')
      const line = formatStallCause(3_000, cause)
      expect(line).toMatch(/^\[event-loop\] stall cause: 3000 ms blocked, 250 ms in 1 sync call\(s\); by: GET \/api\/x 250 ms; ops: readFileSync 250 ms x1; slowest: readFileSync \S*big\.jsonl 250 ms \[GET \/api\/x\] at /)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('passes results and errors through unchanged, and restores the originals', () => {
    const before = JSON.parse
    restore = installStallAttribution()
    expect(JSON.parse).not.toBe(before)
    expect(JSON.parse('{"a":[1,2]}')).toEqual({ a: [1, 2] })
    expect(() => JSON.parse('{')).toThrow(SyntaxError)
    expect(() => readFileSync('/definitely/not/here')).toThrow(/ENOENT/)
    restore(); restore = null
    expect(JSON.parse).toBe(before)
  })
})
