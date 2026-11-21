// 7.0.41 (U1; Miles 2026-11-14 "Collapsed, tap to open"): the plan ruler's lines, with the words from the round 2 states
// sheet. Times are in America/Chicago, as on Miles's Mac. The reading on 2026-11-14: Codex 96% used, reset 10:31 PM CST.
import { describe, expect, it } from 'vitest'
import { planPane, planLine, rulerWindow, whenWords, ageWords, estimateFor, PLAN_ESTIMATE_MIN_ELAPSED_MS } from './plan-pane.js'
import type { UsageEntry } from './usage.js'

const TZ = 'America/Chicago'
const NOW = Date.parse('2026-11-14T16:03:55Z') // 10:03:55 AM CST
const blank = (provider: 'claude' | 'codex' | 'cursor', over: Partial<UsageEntry> = {}): UsageEntry => ({ provider, reading: null, observedAt: null, source: 'none',
  lastError: null, failures: 0, pausedUntil: null, limitUntil: null, limitSource: null, warning: false, ...over })
const codexWeek = (usedPct: number, over: Partial<UsageEntry> = {}) => blank('codex', { observedAt: NOW, source: 'probe',
  reading: { plan: 'prolite', allowed: true, available: true, windows: [{ kind: 'primary', usedPct, resetsAt: '2026-11-15T04:31:03.000Z', durationMins: 10080 }] }, ...over })
const claudeWeek = (usedPct: number, resetsAt: string, over: Partial<UsageEntry> = {}) => blank('claude', { observedAt: NOW, source: 'probe',
  reading: { plan: 'max', allowed: null, available: true, windows: [{ kind: 'session', usedPct: 99, resetsAt: '2026-11-14T18:00:00Z' }, { kind: 'weekly_all', usedPct, resetsAt }] }, ...over })

describe('the ruler draws only a live, stated reading', () => {
  it('fresh: the week, the used fill, the share of the week gone, and the words from the sheet', () => {
    const l = planLine(codexWeek(96), NOW, TZ)
    expect(l).toMatchObject({ state: 'fresh', usedPct: 96, gonePct: 92.6, windowStart: '2026-11-08T04:31:03.000Z', resetsAt: '2026-11-15T04:31:03.000Z',
      windowWords: 'Nov 7, 10:31 PM to Nov 14, 10:31 PM', short: '96% used, resets tonight', shortLong: '96% used, resets tonight 10:31 PM',
      long: '96% used. 93% of the week gone.', quiet: 'Codex 96% used' })
  })
  it('Claude draws its week across all models, never its 5-hour window', () => {
    expect(rulerWindow('claude', claudeWeek(23, '2026-11-16T08:00:00Z').reading!.windows)!.w.kind).toBe('weekly_all')
    expect(planLine(claudeWeek(23, '2026-11-16T08:00:00Z'), NOW, TZ)).toMatchObject({ usedPct: 23, short: '23% used, resets Mon' })
  })
  it('older than 25 minutes: same ruler, the age replaces the reset', () => {
    expect(planLine(codexWeek(96, { observedAt: NOW - 3 * 3_600_000 }), NOW, TZ)).toMatchObject({ state: 'older', usedPct: 96, short: '96% used, read 3 h ago',
      long: '96% used. 93% of the week gone. Read 3 h ago; it may have moved.' })
  })
  it('limit reached: a full ruler and when it lifts; it beats any percentage', () => {
    expect(planLine(codexWeek(40, { limitUntil: Date.parse('2026-11-15T04:31:03Z'), limitSource: 'provider_limit' }), NOW, TZ))
      .toMatchObject({ state: 'limit', usedPct: 100, gonePct: null, short: 'Limit reached, back tonight 10:31 PM' })
    expect(planLine(codexWeek(40, { reading: { ...codexWeek(40).reading!, allowed: false } }), NOW, TZ)).toMatchObject({ state: 'limit', usedPct: 100 })
  })
  it('a failed, paused, missing or ended reading draws no ruler, so it can never look like 0% used', () => {
    const failed = planLine(claudeWeek(23, '2026-11-16T08:00:00Z', { lastFailure: 'no_limits', lastError: 'Claude gave no plan limits' }), NOW, TZ)
    expect(failed).toMatchObject({ state: 'failed', usedPct: null, gonePct: null, short: 'Read failed, refused by Claude CLI',
      long: 'Read failed: refused by Claude CLI. No number is shown until a read succeeds.', quiet: 'Claude CLI read failed' })
    const paused = planLine(blank('claude', { lastFailure: 'no_limits', holdUntil: Date.parse('2026-11-14T17:05:00Z') }), NOW, TZ)
    expect(paused).toMatchObject({ state: 'paused', usedPct: null, short: 'Paused until today 11:05 AM', until: '2026-11-14T17:05:00.000Z' })
    expect(paused.long).toContain('The last read: refused by Claude CLI.')
    expect(planLine(blank('claude'), NOW, TZ)).toMatchObject({ state: 'not_read', usedPct: null, short: 'Not read today', long: 'Not read yet. Refresh to read it.' })
    // The Oct 23 reading on his Mac: its week reset Oct 26. Not shown as 77% left, or as any number.
    const ended = planLine(claudeWeek(23, '2026-10-26T07:59:59Z', { observedAt: Date.parse('2026-10-23T14:18:57Z') }), NOW, TZ)
    expect(ended).toMatchObject({ state: 'not_read', usedPct: null, gonePct: null, short: 'Not read today' })
    expect(ended.long).toBe('Not read since its window ended (last read Oct 23, 9:18 AM). Refresh to read it.')
  })
  it('Q1 edges: a read with no window to draw says so; a live window with no reset keeps its share used and says the week is not known', () => {
    const noSize = blank('codex', { observedAt: NOW - 30 * 60_000, source: 'probe', reading: { plan: null, allowed: true, available: true, windows: [{ kind: 'primary', usedPct: 40, resetsAt: '2026-11-15T04:31:03Z' }] } })
    expect(planLine(noSize, NOW, TZ)).toMatchObject({ state: 'not_read', usedPct: null, short: 'No week to draw', long: 'Read 30 min ago; Codex gave no window COS can draw. No number is shown.' })
    const keyLogin = blank('claude', { observedAt: NOW, source: 'probe', reading: { plan: null, allowed: null, available: false, windows: [] } })
    expect(planLine(keyLogin, NOW, TZ).long).toBe('Read 0 min ago; this login has no plan limits. No number is shown.')
    const noReset = blank('claude', { observedAt: NOW, source: 'probe', reading: { plan: 'max', allowed: null, available: true, windows: [{ kind: 'weekly_all', usedPct: 30, resetsAt: null }] } })
    expect(planLine(noReset, NOW, TZ)).toMatchObject({ state: 'fresh', usedPct: 30, gonePct: null, windowWords: 'Week not known', short: '30% used',
      long: '30% used. Week not known: Claude CLI gave no reset time.', estimate: null })
  })
  it('Q1 e3c3bb9e: a live window with no reset read long ago says how old it is, and its share is held to 0 to 100', () => {
    const noReset = (usedPct: number, observedAt: number) => blank('claude', { observedAt, source: 'probe', reading: { plan: 'max', allowed: null, available: true, windows: [{ kind: 'weekly_all', usedPct, resetsAt: null }] } })
    expect(planLine(noReset(30, NOW - 3 * 3_600_000), NOW, TZ)).toMatchObject({ state: 'older', usedPct: 30, gonePct: null, short: '30% used, read 3 h ago', shortLong: '30% used, read 3 h ago' })
    expect(planLine(noReset(30, NOW - 10 * 60_000), NOW, TZ)).toMatchObject({ state: 'fresh', short: '30% used' })
    expect(planLine(noReset(130, NOW), NOW, TZ)).toMatchObject({ usedPct: 100, short: '100% used' })
    expect(planLine(noReset(-5, NOW), NOW, TZ)).toMatchObject({ usedPct: 0, short: '0% used' })
  })
  it('Cursor: no plan reading, never a ruler', () => {
    expect(planLine(blank('cursor'), NOW, TZ)).toMatchObject({ state: 'no_plan', usedPct: null, short: 'No plan reading', windowWords: '', quiet: 'Cursor no plan reading' })
    // No span line for Cursor: its row's own words already say it does not report a plan (Q1 e3c3bb9e question).
    expect(planLine(blank('cursor'), NOW, TZ).long).toBe('No plan reading. Cursor does not report its plan to COS.')
  })
  it('a failure is named in plain words, never the exception text', () => {
    expect(planLine(blank('codex', { lastFailure: 'error', lastError: 'spawn /Users/someone/x ENOENT' }), NOW, TZ).short).toBe('Read failed, unexpected error')
    expect(planLine(blank('codex', { lastFailure: 'timed_out' }), NOW, TZ).short).toBe('Read failed, no answer in time')
  })
})

describe('the closed row and the estimate', () => {
  it('the closed row shows the tool closest to its limit; the rest in quiet words', () => {
    const pane = planPane([blank('claude', { lastFailure: 'no_limits' }), codexWeek(96), blank('cursor')], NOW, TZ)
    expect(pane).toMatchObject({ protocolVersion: 1, closest: 'codex', others: 'Claude CLI read failed. Cursor no plan reading.', readAt: new Date(NOW).toISOString() })
    expect(pane.lines.map(l => l.provider)).toEqual(['claude', 'codex', 'cursor'])
    expect(planPane([blank('claude'), blank('codex'), blank('cursor')], NOW, TZ)).toMatchObject({ closest: null, readAt: null })
    // Two rulers: the higher share used leads the closed row, whichever provider it is.
    const both = planPane([claudeWeek(23, '2026-11-16T08:00:00Z'), codexWeek(96), blank('cursor')], NOW, TZ)
    expect(both).toMatchObject({ closest: 'codex', others: 'Claude CLI 23% used. Cursor no plan reading.' })
    expect(planPane([claudeWeek(80, '2026-11-16T08:00:00Z'), codexWeek(30), blank('cursor')], NOW, TZ).closest).toBe('claude')
  })
  it('the estimate is labelled by the client and carries its arithmetic: 96% in 6 days 11.5 hours of 7 days', () => {
    expect(planLine(codexWeek(96), NOW, TZ).estimate).toMatchObject({
      text: "At this week's average pace, Codex reaches its limit around Sat 4:32 PM, before it resets tonight 10:31 PM.",
      arithmetic: 'Worked out from 96% used in 6 days 11.5 hours of 7 days, about 0.6% an hour.' })
  })
  it('forecasts off the recorded observation, independently of the rounded elapsed value and of when the page opens', () => {
    const start = Date.parse('2026-11-08T04:31:03Z'), end = Date.parse('2026-11-15T04:31:03Z')
    const readAt = start + 4 * 24 * 3_600_000
    const reading = codexWeek(69, { observedAt: readAt })
    const atRead = planLine(reading, readAt, TZ), reopened = planLine(reading, readAt + 15 * 60_000, TZ)
    const data = reopened.estimate!.forecast!
    expect(data).toEqual(atRead.estimate!.forecast)
    expect(data.elapsedPct).toBeCloseTo(4 / 7 * 100, 9)
    expect(data.elapsedPct).not.toBe(reopened.gonePct)
    expect(data.projectedUsedPct).toBeCloseTo(69 * 7 / 4, 9)
    expect(Date.parse(data.limitAt!)).toBeCloseTo(start + (readAt - start) * 100 / 69, -1)
    expect(Date.parse(data.limitAt!)).toBeLessThan(end)
  })
  it('retains the actual reading, withholds its forecast when stale, and distinguishes reaching the cap exactly at reset', () => {
    const sample = codexWeek(23, { observedAt: NOW - 3 * 3_600_000 })
    expect(planLine(sample, NOW, TZ)).toMatchObject({ state: 'older', usedPct: 23, estimate: null })
    const hour = 3_600_000, start = NOW - 24 * hour, end = NOW + 24 * hour
    expect(estimateFor('Codex', 50, start, end, NOW, TZ)!.forecast).toEqual({ elapsedPct: 50, projectedUsedPct: 100, limitAt: null })
    expect(estimateFor('Codex', 0, start, end, NOW, TZ)).toBeNull()
    expect(estimateFor('Codex', 50, start, end, NOW, TZ, 'week', NOW + hour)).toBeNull()
    expect(estimateFor('Codex', 50, start, NOW, NOW, TZ)).toBeNull()
    expect(estimateFor('Codex', NaN, start, end, NOW, TZ)).toBeNull()
  })
  it('preserves fractional provider use in the projected rate while keeping the rounded display percentage', () => {
    const h = 3_600_000, reading = codexWeek(45.4)
    reading.reading!.windows[0]!.resetsAt = new Date(NOW + 84 * h).toISOString()
    expect(planLine(reading, NOW, TZ)).toMatchObject({ usedPct: 45, estimate: { forecast: {
      elapsedPct: 50, projectedUsedPct: 90.8, limitAt: null,
    } } })
  })
  it('uses Cursor’s actual billing window and higher bucket when projecting the capacity left at reset', () => {
    const day = 86_400_000
    const entry = blank('cursor', { observedAt: NOW, reading: { available: true, allowed: true, plan: 'pro', windows: [
      { kind: 'auto', usedPct: 12, resetsAt: new Date(NOW + 21 * day).toISOString(), durationMins: 30 * 1440 },
      { kind: 'api', usedPct: 5, resetsAt: new Date(NOW + 21 * day).toISOString(), durationMins: 30 * 1440 },
    ] } })
    expect(planLine(entry, NOW, TZ, true)).toMatchObject({ usedPct: 12, estimate: { forecast: { elapsedPct: 30, projectedUsedPct: 40, limitAt: null } } })
    expect(planLine(entry, NOW, TZ, false)).toMatchObject({ usedPct: null, estimate: null })
  })
  it('uses daily pace for slow Cursor billing windows, including a positive rate below display precision', () => {
    const day = 86_400_000, start = NOW - 2 * day, end = start + 30 * day
    expect(estimateFor('Cursor', 1, start, end, NOW, TZ, 'billing period')!.arithmetic).toContain('about 0.5% per day')
    expect(estimateFor('Cursor', 0.01, start, end, NOW, TZ, 'billing period')!.arithmetic).toContain('less than 0.1% per day')
  })
  it('no estimate in the first 12 hours, for a failed or ended reading, at the limit, or for Cursor; under pace it says so', () => {
    const start = Date.parse('2026-11-08T04:31:03Z'), reset = Date.parse('2026-11-15T04:31:03Z')
    expect(estimateFor('Codex', 10, start, reset, start + PLAN_ESTIMATE_MIN_ELAPSED_MS - 1, TZ)).toBeNull()
    expect(estimateFor('Codex', 100, start, reset, NOW, TZ)).toBeNull()
    expect(planLine(blank('claude', { lastFailure: 'no_limits' }), NOW, TZ).estimate).toBeNull()
    expect(planLine(blank('cursor'), NOW, TZ).estimate).toBeNull()
    expect(estimateFor('Codex', 50, start, reset, NOW, TZ)!.text).toBe("At this week's average pace, Codex stays under its limit until it resets tonight 10:31 PM.")
  })
  it('reset and age words', () => {
    expect(whenWords('2026-11-15T04:31:03Z', NOW, TZ)).toEqual({ long: 'tonight 10:31 PM', short: 'tonight' })
    expect(whenWords('2026-11-14T21:00:00Z', NOW, TZ)).toEqual({ long: 'today 3:00 PM', short: 'today' })
    expect(whenWords('2026-11-15T16:00:00Z', NOW, TZ).long).toBe('tomorrow 10:00 AM')
    expect(ageWords(new Date(NOW - 25 * 60_000).toISOString(), NOW, TZ)).toBe('25 min ago')
    expect(ageWords('2026-10-23T14:18:57Z', NOW, TZ)).toBe('Oct 23')
  })
})
