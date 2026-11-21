/**
 * 7.0.41 (U1; Miles 2026-11-14 12:16, "Collapsed, tap to open"): the plan ruler on the Usage view, as data. Control Web
 * and the Mac app draw exactly these words, so both say the same thing. Built from the usage monitor's own entries (the
 * reader Work already uses); this module reads nothing and spawns nothing.
 *
 * What the numbers are: each provider states a percentage of a window used and when that window resets. Never tokens.
 * A reading that failed, is missing, or belongs to a window that has ended draws no ruler, so it can never look like 0%.
 * Cursor states no plan usage that COS reads: "No plan reading". 7.0.45: unless COS_CURSOR_PLAN_USAGE=1 (cursor-plan.ts),
 * when its higher bucket (Auto or API) of the billing period is drawn like the others. Off, its line is exactly as before.
 */
import { USAGE_STALE_MS, windowLive, type UsageEntry, type UsageFailureCode, type UsageProvider, type UsageWindow } from './usage.js'
import { feedEntry, type FeedRead } from './usage-feed.js'

export type PlanState = 'fresh' | 'older' | 'limit' | 'paused' | 'failed' | 'not_read' | 'no_plan'
export interface PlanEstimate {
  text: string
  arithmetic: string
  /** Calculated from the provider's observed use and its actual window. Older servers supply only the prose. */
  forecast?: { elapsedPct: number; projectedUsedPct: number; limitAt: string | null; limitLabel?: string }
}
/** 7.0.54: the pane's rows. `claude` is the Claude CLI (the probe, or the terminal status line's reading when newer);
 *  `claude_desktop` is the Claude Desktop app's plan, from the reading a desktop session records (usage-feed.ts). */
export type PlanProvider = UsageProvider | 'claude_desktop'
export interface PlanLine {
  provider: PlanProvider
  name: string
  state: PlanState
  /** Percent of the window used; null when no ruler may be drawn. */
  usedPct: number | null
  /** Percent of the window gone (the "now" line); null with no ruler. */
  gonePct: number | null
  windowStart: string | null
  resetsAt: string | null
  /** "Nov 7, 10:31 PM to Nov 14, 10:31 PM", or the reason the window is not known. */
  windowWords: string
  /** The compact row: "96% used, resets tonight". */
  short: string
  /** The compact row with room: "96% used, resets tonight 10:31 PM". */
  shortLong: string
  /** The open row: "96% used. 93% of the week gone." or the state in plain words. */
  long: string
  /** In the closed summary, for a tool that is not the closest to its limit: "Claude not read". */
  quiet: string
  readAt: string | null
  lastGoodAt: string | null
  reason: UsageFailureCode | null
  estimate: PlanEstimate | null
  /** 7.0.54: when a pause or a limit these words describe ends (ISO), else null. A client that keeps a pane past it must not
   *  show the pause as current (Control showed "Paused until 11:50 PM" at 6:55 the next morning, 2026-11-17). */
  until: string | null
}
export interface PlanPane { protocolVersion: 1; now: string; readAt: string | null; closest: PlanProvider | null; others: string; lines: PlanLine[] }

// 7.0.54: two Claude rows, so each says which (Miles 2026-11-17).
const NAME: Record<UsageProvider, string> = { claude: 'Claude CLI', codex: 'Codex', cursor: 'Cursor' }
const WEEK_MINS = 7 * 24 * 60
/** No estimate until this much of the window has passed: an average over a few hours says little. */
export const PLAN_ESTIMATE_MIN_ELAPSED_MS = 12 * 3_600_000

/** The window the ruler draws: Claude's week across all models; Codex's longest window; Cursor's higher bucket (Auto or
 *  API) of its billing period, `mins` 0 when Cursor did not state the period's start. */
export function rulerWindow(provider: UsageProvider, windows: UsageWindow[]): { w: UsageWindow; mins: number } | null {
  if (provider === 'claude') { const w = windows.find(x => x.kind === 'weekly_all'); return w ? { w, mins: WEEK_MINS } : null }
  if (provider === 'codex') {
    const sized = windows.filter(x => typeof x.durationMins === 'number' && x.durationMins > 0)
    const w = sized.sort((a, b) => b.durationMins! - a.durationMins!)[0]
    return w ? { w, mins: w.durationMins! } : null
  }
  if (provider === 'cursor') {
    const buckets = windows.filter(x => x.kind === 'auto' || x.kind === 'api')
    const w = buckets.length ? buckets.reduce((a, b) => (b.usedPct > a.usedPct ? b : a)) : null
    return w ? { w, mins: typeof w.durationMins === 'number' && w.durationMins > 0 ? w.durationMins : 0 } : null
  }
  return null
}

const fmt = (d: Date, o: Intl.DateTimeFormatOptions, timeZone?: string) => d.toLocaleString('en-US', { ...o, timeZone })
const timeOf = (d: Date, tz?: string) => fmt(d, { hour: 'numeric', minute: '2-digit' }, tz)
const dayKey = (d: Date, tz?: string) => fmt(d, { year: 'numeric', month: '2-digit', day: '2-digit' }, tz)
const hourOf = (d: Date, tz?: string) => Number(fmt(d, { hour: 'numeric', hourCycle: 'h23' }, tz))

/** "tonight 10:31 PM", "today 3:00 PM", "tomorrow 9:00 AM", "Sun 2:59 AM", "Nov 21, 3:00 PM"; short drops the time. */
export function whenWords(iso: string, now: number, tz?: string): { long: string; short: string } {
  const t = new Date(iso), n = new Date(now)
  const days = Math.round((Date.parse(dayKey(t, tz)) - Date.parse(dayKey(n, tz))) / 86_400_000)
  const time = timeOf(t, tz)
  if (days === 0) { const w = hourOf(t, tz) >= 17 ? 'tonight' : 'today'; return { long: `${w} ${time}`, short: w } }
  if (days === 1) return { long: `tomorrow ${time}`, short: 'tomorrow' }
  if (days > 1 && days < 7) { const wd = fmt(t, { weekday: 'short' }, tz); return { long: `${wd} ${time}`, short: wd } }
  const md = fmt(t, { month: 'short', day: 'numeric' }, tz)
  return { long: `${md}, ${time}`, short: md }
}
const dateTime = (iso: string, tz?: string) => `${fmt(new Date(iso), { month: 'short', day: 'numeric' }, tz)}, ${timeOf(new Date(iso), tz)}`

/** "25 min ago", "3 h ago", "Oct 23". */
export function ageWords(iso: string, now: number, tz?: string): string {
  const mins = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000))
  if (mins < 60) return `${mins} min ago`
  if (mins < 24 * 60) return `${Math.round(mins / 60)} h ago`
  return fmt(new Date(iso), { month: 'short', day: 'numeric' }, tz)
}

/** A failure's reason in plain words, never the exception's own text. */
/** 7.0.45, Cursor switched on and never read: what the Mac will ask on the first read. Never a suggestion to allow it always. */
export const CURSOR_FIRST_READ_WORDS = 'Not read yet. The first read asks this Mac to share Cursor\'s sign-in from the Keychain with COS: a "security wants to use … cursor-access-token" prompt and your login password. Refresh to read it.'

export function failureWords(provider: UsageProvider, code: UsageFailureCode | null | undefined): string {
  switch (code) {
    case 'no_limits': return `refused by ${NAME[provider]}`
    case 'refused': return `refused by ${NAME[provider]}`
    case 'timed_out': return 'no answer in time'
    case 'not_found': return `${NAME[provider]} is not installed on this Mac`
    case 'unknown_shape': return 'an answer COS cannot read'
    case 'exited': return `${NAME[provider]} stopped before answering`
    case 'sign_in_missing': return 'no Cursor sign-in in the Keychain'
    case 'keychain_refused': return "Cursor's sign-in was not shared with COS"
    case 'keychain_locked': return 'the Keychain is locked'
    case 'sign_in_expired': return `the ${NAME[provider]} sign-in has expired; opening ${NAME[provider]} renews it`
    case 'redirected': return `${NAME[provider]} answered with a redirect, which COS does not follow`
    case 'http_error': return `${NAME[provider]} answered with an error`
    case 'tls_off': return 'this server has TLS certificate checks turned off, so COS did not send the sign-in'
    default: return 'unexpected error'
  }
}

const span = (ms: number) => {
  const h = ms / 3_600_000, d = Math.floor(h / 24), rest = Math.round((h - d * 24) * 2) / 2
  return d ? `${d} day${d === 1 ? '' : 's'}${rest ? ` ${rest} hour${rest === 1 ? '' : 's'}` : ''}` : `${rest} hour${rest === 1 ? '' : 's'}`
}

/** The labelled estimate: only for a live reading, past 12 hours into its window, under 100%. */
export function estimateFor(name: string, usedPct: number, startMs: number, resetMs: number, now: number, tz?: string, unit = 'week', observedAt = now): PlanEstimate | null {
  const elapsed = observedAt - startMs, total = resetMs - startMs
  if (![usedPct, elapsed, total, now].every(Number.isFinite) || observedAt > now || now - observedAt > USAGE_STALE_MS ||
      elapsed < PLAN_ESTIMATE_MIN_ELAPSED_MS || usedPct <= 0 || usedPct >= 100 || total <= 0 || now >= resetMs) return null
  const perHour = usedPct / (elapsed / 3_600_000)
  const fullAt = startMs + elapsed * 100 / usedPct
  const reset = whenWords(new Date(resetMs).toISOString(), now, tz).long
  const limitAt = fullAt < resetMs ? new Date(fullAt) : null
  const limitLabel = limitAt ? `${fmt(limitAt, { weekday: 'short' }, tz)} ${timeOf(limitAt, tz)}` : undefined
  const text = limitLabel
    ? `At this ${unit}'s average pace, ${name} reaches its limit around ${limitLabel}, before it resets ${reset}.`
    : `At this ${unit}'s average pace, ${name} stays under its limit until it resets ${reset}.`
  const perDay = perHour * 24
  const pace = unit === 'billing period'
    ? perDay < 0.05 ? 'less than 0.1% per day' : `about ${Number(perDay.toFixed(1))}% per day`
    : `about ${perHour < 1 ? perHour.toFixed(1) : Math.round(perHour)}% an hour`
  const arithmetic = `Worked out from ${Math.round(usedPct)}% used in ${span(elapsed)} of ${span(total)}, ${pace}.`
  return { text, arithmetic, forecast: {
    elapsedPct: 100 * elapsed / total, projectedUsedPct: usedPct * total / elapsed,
    limitAt: limitAt?.toISOString() ?? null, limitLabel,
  } }
}

export function planLine(e: UsageEntry, now: number, tz?: string, cursorOn = false, nameOverride?: string): PlanLine {
  const name = nameOverride ?? NAME[e.provider]
  const base = { provider: e.provider as PlanProvider, name, readAt: e.observedAt ? new Date(e.observedAt).toISOString() : null,
    lastGoodAt: e.observedAt ? new Date(e.observedAt).toISOString() : null, reason: e.lastFailure ?? null, estimate: null as PlanEstimate | null,
    until: null as string | null }
  const none = { usedPct: null, gonePct: null, windowStart: null, resetsAt: null }
  if (e.provider === 'cursor' && !cursorOn) {
    return { ...base, ...none, state: 'no_plan', windowWords: '', short: 'No plan reading', shortLong: 'No plan reading',
      long: 'No plan reading. Cursor does not report its plan to COS.', quiet: 'Cursor no plan reading', readAt: null, lastGoodAt: null, reason: null }
  }
  const period = e.provider === 'cursor' ? 'Billing period' : 'Week'
  const found = e.reading?.available ? rulerWindow(e.provider, e.reading.windows) : null
  const live = found && windowLive(found.w, now) && found.w.resetsAt ? found : null
  // A stated limit, from the provider: a full ruler and when it lifts. It beats every percentage (the reader's rule).
  const limitUntil = e.limitUntil && e.limitUntil > now ? e.limitUntil : (e.reading?.allowed === false && live ? Date.parse(live.w.resetsAt!) : null)
  if (limitUntil) {
    const back = whenWords(new Date(limitUntil).toISOString(), now, tz)
    return { ...base, until: new Date(limitUntil).toISOString(), usedPct: 100, gonePct: null, windowStart: null, resetsAt: new Date(limitUntil).toISOString(), state: 'limit',
      windowWords: `At its plan limit until ${back.long}`, short: `Limit reached, back ${back.long}`, shortLong: `Limit reached, back ${back.long}`,
      long: `Limit reached. ${name} says new work waits until ${back.long}.`, quiet: `${name} at its limit` }
  }
  const held = Math.max(e.pausedUntil ?? 0, e.holdUntil ?? 0)
  // 7.0.45: he said no to sharing Cursor's sign-in. Said as that, in the row itself, not as a pause or a failure.
  if (e.provider === 'cursor' && e.lastFailure === 'keychain_refused') {
    const again = held > now ? ` COS asks again after ${timeOf(new Date(held), tz)}.` : ' Refresh to ask again.'
    return { ...base, ...none, until: held > now ? new Date(held).toISOString() : null, state: held > now ? 'paused' : 'failed', windowWords: 'Billing period not known', short: 'Sign-in not shared',
      shortLong: "Cursor's sign-in was not shared with COS", long: `Cursor's sign-in was not shared with COS.${again} No number is shown until a read succeeds.`, quiet: 'Cursor sign-in not shared' }
  }
  if (held > now) {
    // 7.0.54: the day is named when it is not today, and `until` says when these words stop being true.
    const at = whenWords(new Date(held).toISOString(), now, tz).long
    const why = e.lastFailure ? ` The last read: ${failureWords(e.provider, e.lastFailure)}.` : ''
    return { ...base, ...none, until: new Date(held).toISOString(), state: 'paused', windowWords: `${period} not known`, short: `Paused until ${at}`, shortLong: `Paused until ${at}`,
      long: `Paused until ${at}. COS waits before asking ${name} again, so a failing read is not repeated.${why} No number is shown until a read succeeds.`, quiet: `${name} paused` }
  }
  if (e.lastFailure) {
    const w = failureWords(e.provider, e.lastFailure)
    return { ...base, ...none, state: 'failed', windowWords: `${period} not known`, short: `Read failed, ${w}`, shortLong: `Read failed, ${w}`,
      long: `Read failed: ${w}. No number is shown until a read succeeds.`, quiet: `${name} read failed` }
  }
  const readWords = e.observedAt ? `read ${ageWords(new Date(e.observedAt).toISOString(), now, tz)}` : ''
  // Read, but with no window COS can draw (Q1 b): say so, never "not read".
  if (e.reading && !found) {
    const why = e.reading.available ? `${name} gave no window COS can draw` : 'this login has no plan limits'
    return { ...base, ...none, state: 'not_read', windowWords: `${period} not known`, short: `No ${period.toLowerCase()} to draw`, shortLong: `No ${period.toLowerCase()} to draw`,
      long: `${readWords ? `${readWords[0]!.toUpperCase()}${readWords.slice(1)}; ` : ''}${why}. No number is shown.`, quiet: `${name} no ${period.toLowerCase()} to draw` }
  }
  // A live window that states no reset (Q1 a): its share used is real; the week's span is not known, so no "now" line.
  if (found && windowLive(found.w, now) && !found.w.resetsAt) {
    const used = Math.max(0, Math.min(100, Math.round(found.w.usedPct)))
    const readLongAgo = !e.observedAt || now - e.observedAt > USAGE_STALE_MS
    return { ...base, usedPct: used, gonePct: null, windowStart: null, resetsAt: null, state: readLongAgo ? 'older' : 'fresh', windowWords: `${period} not known`,
      short: readLongAgo ? `${used}% used, ${readWords || 'read earlier'}` : `${used}% used`, shortLong: readLongAgo ? `${used}% used, ${readWords || 'read earlier'}` : `${used}% used`,
      long: `${used}% used. ${period} not known: ${name} gave no reset time.`, quiet: `${name} ${used}% used` }
  }
  if (!live) {
    return { ...base, ...none, state: 'not_read', windowWords: `${period} not known`, short: 'Not read today', shortLong: 'Not read today',
      long: found ? `Not read since its window ended${e.observedAt ? ` (last read ${dateTime(new Date(e.observedAt).toISOString(), tz)})` : ''}. Refresh to read it.`
        : e.provider === 'cursor' ? CURSOR_FIRST_READ_WORDS : 'Not read yet. Refresh to read it.',
      quiet: `${name} not read` }
  }
  const measuredPct = Math.max(0, Math.min(100, live.w.usedPct))
  const used = Math.round(measuredPct)
  const cursorNote = e.provider === 'cursor' ? cursorWords(e.reading!.windows, live.w) : ''
  // Cursor without the period's start: the share used and the reset are real; there is no "now" line and no pace.
  if (live.mins === 0) {
    const whenEnd = whenWords(live.w.resetsAt!, now, tz)
    const olderNs = !e.observedAt || now - e.observedAt > USAGE_STALE_MS
    const readAgo = `read ${e.observedAt ? ageWords(new Date(e.observedAt).toISOString(), now, tz) : 'earlier'}`
    return { ...base, usedPct: used, gonePct: null, windowStart: null, resetsAt: new Date(Date.parse(live.w.resetsAt!)).toISOString(),
      state: olderNs ? 'older' : 'fresh', windowWords: `${period} ends ${dateTime(live.w.resetsAt!, tz)}`,
      short: olderNs ? `${used}% used, ${readAgo}` : `${used}% used, resets ${whenEnd.short}`,
      shortLong: olderNs ? `${used}% used, ${readAgo}` : `${used}% used, resets ${whenEnd.long}`,
      long: `${used}% used.${cursorNote} Its start was not stated, so there is no pace line.${olderNs ? ` ${readAgo[0]!.toUpperCase()}${readAgo.slice(1)}; it may have moved.` : ''}`,
      quiet: `${name} ${used}% used` }
  }
  const reset = Date.parse(live.w.resetsAt!), start = reset - live.mins * 60_000
  const gone = Math.max(0, Math.min(100, Math.round(((now - start) / (reset - start)) * 1000) / 10))
  const when = whenWords(live.w.resetsAt!, now, tz)
  const older = !e.observedAt || now - e.observedAt > USAGE_STALE_MS
  const unit = e.provider === 'cursor' ? 'billing period' : live.mins === WEEK_MINS ? 'week' : 'window'
  return { ...base, usedPct: used, gonePct: gone, windowStart: new Date(start).toISOString(), resetsAt: new Date(reset).toISOString(),
    state: older ? 'older' : 'fresh', windowWords: `${dateTime(new Date(start).toISOString(), tz)} to ${dateTime(live.w.resetsAt!, tz)}`,
    short: older ? `${used}% used, read ${e.observedAt ? ageWords(new Date(e.observedAt).toISOString(), now, tz) : 'earlier'}` : `${used}% used, resets ${when.short}`,
    shortLong: older ? `${used}% used, read ${e.observedAt ? ageWords(new Date(e.observedAt).toISOString(), now, tz) : 'earlier'}` : `${used}% used, resets ${when.long}`,
    long: `${used}% used.${cursorNote} ${Math.round(gone)}% of the ${unit} gone.${older ? ` Read ${e.observedAt ? ageWords(new Date(e.observedAt).toISOString(), now, tz) : 'earlier'}; it may have moved.` : ''}`,
    quiet: `${name} ${used}% used`, estimate: e.observedAt ? estimateFor(name, measuredPct, start, reset, now, tz, unit, e.observedAt) : null }
}

/** Cursor's open-row words: which bucket the bar is, and the other numbers as a note. Never Cursor's own displayMessage. */
function cursorWords(windows: UsageWindow[], drawn: UsageWindow): string {
  const pct = (k: string) => { const w = windows.find(x => x.kind === k); return w ? Math.round(w.usedPct) : null }
  const auto = pct('auto'), api = pct('api'), total = pct('included')
  const label = drawn.kind === 'auto' ? 'Auto' : 'API'
  const other = drawn.kind === 'auto' ? `API ${api}%` : `Auto ${auto}%`
  return ` The bar is the ${label} bucket, the higher of the two (${other}).${total !== null ? ` Total used: ${total}%.` : ''}`
}

/** The whole pane: one line per provider, the closest to its limit for the closed row, and the rest in quiet words. */
/** 7.0.54: the passive readings the pane may use (usage-feed.ts). Omitted, the pane is as before 7.0.54 (no Desktop row). */
export interface PlanFeeds { cli?: FeedRead; desktop?: FeedRead }

/** The Claude CLI row's entry: the terminal status line's reading when it is newer than the probe's last good read. A
 *  stated limit or warning from the probe's own frames still applies; the probe's failure and hold do not hide a newer
 *  reading. */
export function claudeCliEntry(probe: UsageEntry, cli?: FeedRead): UsageEntry {
  if (!cli?.reading || Date.parse(cli.reading.at) <= (probe.observedAt ?? 0)) return probe
  const fed = feedEntry(cli.reading, { provider: 'claude' })
  return { ...fed, reading: { ...fed.reading!, plan: probe.reading?.plan ?? null }, limitUntil: probe.limitUntil, limitSource: probe.limitSource,
    warning: probe.warning, warningUntil: probe.warningUntil ?? null }
}

const DESKTOP = 'Claude Desktop'
const DESKTOP_HOW = 'A desktop session records one when it checks its usage.'
/** The Claude Desktop row: the plan's week as the ruler, every other window (per model) and the plan named in its words. */
export function desktopLine(read: FeedRead, now: number, tz?: string): PlanLine {
  const none = { usedPct: null, gonePct: null, windowStart: null, resetsAt: null, estimate: null, until: null, reason: null }
  if (!read.reading) {
    const missing = read.problem === 'missing'
    return { provider: 'claude_desktop', name: DESKTOP, ...none, state: missing ? 'not_read' : 'failed', windowWords: 'Week not known',
      short: missing ? 'No reading yet' : 'Reading unreadable', shortLong: missing ? 'No reading from Claude Desktop yet' : 'Its saved reading could not be read',
      long: missing ? `No reading from Claude Desktop yet. ${DESKTOP_HOW}` : `Its saved reading could not be read. ${DESKTOP_HOW} No number is shown.`,
      quiet: `${DESKTOP} not read`, readAt: null, lastGoodAt: null }
  }
  const r = read.reading
  const line = { ...planLine(feedEntry(r, { provider: 'claude' }), now, tz, false, DESKTOP), provider: 'claude_desktop' as PlanProvider }
  const extra = r.windows.filter(w => w.kind !== 'weekly_all').map(w => `${w.label} ${Math.round(w.usedPct)}%`)
  const words = `${r.plan ? ` ${r.plan} plan.` : ''}${extra.length ? ` Also ${extra.join(', ')}.` : ''}`
  return { ...line, long: `${line.long.replace(' Refresh to read it.', ` ${DESKTOP_HOW}`)}${line.usedPct === null ? '' : words}` }
}

export function planPane(entries: UsageEntry[], now: number, tz?: string, cursorOn = false, feeds?: PlanFeeds): PlanPane {
  const order: UsageProvider[] = ['claude', 'codex', 'cursor']
  const lines = order.map(p => entries.find(e => e.provider === p)).filter((e): e is UsageEntry => !!e)
    .map(e => planLine(e.provider === 'claude' ? claudeCliEntry(e, feeds?.cli) : e, now, tz, cursorOn))
  if (feeds?.desktop) lines.splice(lines.findIndex(l => l.provider === 'claude') + 1, 0, desktopLine(feeds.desktop, now, tz))
  const ranked = lines.filter(l => l.usedPct !== null).sort((a, b) => b.usedPct! - a.usedPct!)
  const closest = ranked[0]?.provider ?? null
  const others = lines.filter(l => l.provider !== closest).map(l => l.quiet).join('. ')
  const reads = lines.map(l => l.readAt).filter((r): r is string => !!r).sort()
  return { protocolVersion: 1, now: new Date(now).toISOString(), readAt: reads.length ? reads[reads.length - 1]! : null, closest, others: others ? `${others}.` : '', lines }
}
