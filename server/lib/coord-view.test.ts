// COORD view parser (lib/coord-view.ts): the entry shapes on a real excerpt of the COORD log, the
// incremental re-parse, redaction, and grouping into coordinations with their steps.
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  buildCoordinations, buildCoordView, chicagoOffsetMinutes, coordMarkersOf, CoordParser, coordParseStats, coordPlatformOf, coordVersionsOf,
  COORD_TAIL_BYTES, readCoordStateLeases, redactCoordText, resetCoordViewCache, resolveCoordFile, splitCoordAuthor, coordConventionMarker, type CoordEntry,
} from './coord-view.js'

const FIXTURE = join(__dirname, '__fixtures__', 'coord-view', 'coord-excerpt.md')
/** 2026-12-06 10:00 CST: the fixture's last line is 09:41 CST. */
const NOW = Date.parse('2026-12-06T16:00:00Z')

function parseText(text: string): CoordParser {
  const p = new CoordParser()
  let off = 0
  for (const line of text.split('\n')) { p.feed(line, off); off += Buffer.byteLength(line) + 1 }
  return p
}

const fixtureText = (): string => readFileSync(FIXTURE, 'utf8')
const roots: string[] = []
const scratch = (): string => { const d = mkdtempSync(join(tmpdir(), 'coord-view-')); roots.push(d); return d }

beforeEach(() => resetCoordViewCache())
afterEach(() => { while (roots.length) rmSync(roots.pop()!, { recursive: true, force: true }) })

describe('parser on a real COORD excerpt', () => {
  it('reads every entry shape the lanes write', () => {
    const p = parseText(fixtureText())
    const notes = p.entries.filter(e => e.kind === 'note')
    const leases = p.entries.filter(e => e.kind === 'lease')
    expect(leases).toHaveLength(27)
    expect(notes).toHaveLength(33)
    // Every entry in this excerpt carries its own date and time.
    expect(p.entries.every(e => e.at !== null && !e.timeInferred)).toBe(true)

    const codex = notes.find(e => e.head.startsWith('Codex release lead TO Fable lead'))!
    expect(new Date(codex.at!).toISOString()).toBe('2026-12-05T02:45:00.000Z')
    expect(codex.author).toBe('Codex release lead')
    expect(codex.platform).toBe('codex')

    // The bold `**[date] ONB1 (claude, lane): ...` shape.
    const bold = notes.find(e => e.author.startsWith('ONB1'))!
    expect(bold.author).toBe('ONB1 (claude, control-setup-one-button)')
    expect(bold.platform).toBe('claude')
    expect(new Date(bold.at!).toISOString()).toBe('2026-12-05T05:28:00.000Z')
    expect(coordMarkersOf(bold).markers).toContain('INSTALLED')

    // `- 2026-12-05 00:12  CST, ...` (two spaces, no author).
    const unsigned = notes.find(e => e.head.includes('installed-pair release'))!
    expect(new Date(unsigned.at!).toISOString()).toBe('2026-12-05T06:12:00.000Z')
    expect(unsigned.author).toBe('unattributed')
    expect(unsigned.platform).toBe('unknown')

    // `[claude side session of local_..., lane]` bracket authors.
    const bracket = notes.find(e => e.head.includes('HEAVY START, swift-slot lease HELD'))!
    expect(bracket.author).toBe('claude side session of local_c45644bf, empty-capture-hotfix')
    expect(bracket.platform).toBe('claude')
    // "lease HELD" is the lease being held, not the work being held.
    expect(coordMarkersOf(bracket).problem).toBeNull()
    expect(coordMarkersOf(bracket).markers).toContain('HEAVY START')

    // The indented follow-up bullets belong to the HANDOVER entry, not to new entries.
    const handover = notes.find(e => e.head.includes('HANDOVER TO CODEX'))!
    expect(handover.text).toContain('SERVER 7.0.123: branch')
    expect(handover.text).toContain('DO NOT RE-PICK')
    expect(coordMarkersOf(handover).markers).toEqual(expect.arrayContaining(['HEAVY END', 'HANDOVER', 'TO CODEX']))
  })

  it('reads lease lines with lane, run id, ttl and pid', () => {
    const p = parseText(fixtureText())
    const acquired = p.entries.find(e => e.lease?.op === 'ACQUIRED' && e.lease.lane === 'control-449-one-button')!
    expect(acquired.lease).toEqual({ op: 'ACQUIRED', resource: 'swift-slot', holder: 'control-449-one-button:0071530D-CFBB-469C-8C67-95012B9AD102', lane: 'control-449-one-button', ttlMin: 120, pid: 39629 })
    expect(new Date(acquired.at!).toISOString()).toBe('2026-12-05T03:05:00.000Z')
    expect(acquired.platform).toBe('tool')
    const released = p.entries.filter(e => e.lease?.op === 'RELEASED')
    expect(released.length).toBeGreaterThan(10)
    expect(released.every(e => e.lease!.ttlMin === null && e.lease!.pid === null)).toBe(true)
  })

  it('handles the other time shapes: time-only, month name, ISO heading, CDT, undated', () => {
    const p = parseText([
      '- 2026-07-04 09:15 CDT Claude lead (abc12345) START summer build 7.0.1',
      '- 10:30 CDT: Codex follow-up on the same day',
      '- Jul 4, 11:00 CDT, Codex. month-name entry',
      '### 2026-11-15T19:33:35.703398-06:00 — Codex root: phone-auth QA checkpoint',
      '',
      'Paragraph under the heading belongs to it.',
      '- An undated bullet inherits the time before it',
      '### Section heading with no time',
      'Prose that is not an entry.',
    ].join('\n'))
    const [summer, timeOnly, month, iso, undated] = p.entries
    expect(new Date(summer.at!).toISOString()).toBe('2026-07-04T14:15:00.000Z')
    expect(new Date(timeOnly.at!).toISOString()).toBe('2026-07-04T15:30:00.000Z')
    expect(timeOnly.author).toBe('Codex follow-up')
    expect(new Date(month.at!).toISOString()).toBe('2026-07-04T16:00:00.000Z')
    expect(new Date(iso.at!).toISOString()).toBe('2026-11-16T01:33:00.000Z')
    expect(iso.author).toBe('Codex root')
    expect(iso.text).toContain('Paragraph under the heading')
    expect(undated.timeInferred).toBe(true)
    expect(undated.at).toBe(iso.at)
    expect(p.entries).toHaveLength(5)
    expect(p.orphanLines).toBe(1)
  })

  it('step words count only as the line\'s own marker, never quoted or mid-sentence (real COORD lines, 2026-12-06)', () => {
    const k = (head: string) => coordConventionMarker(head)
    // Prose that quoted the words: 7.0.126 counted these, and "Lane coord-view-server" read 7 of 7.
    expect(k('Claude coord-view owner: Miles picked A, stage lines (answer relayed from COS Control Web, 12:5x). START building the Work > Coordination tab in server/web-control on claude/coord-view.')).toBeNull()
    expect(k('Claude coord-view owner: reviewed server half 0eb7616b. Fixed one bug as 5749941b: HEAVY END closed a coordination, so STEP 3/7 then a finished suite read 7 of 7. Step convention is now START opens, STEP n/N or MILESTONE progress, END closes.')).toBeNull()
    expect(k('Claude coord-view server (side session of lead 8a3945bb) HEAVY END. Branch claude/coord-view commit 0eb7616b, steps by convention (START, STEP n/N or MILESTONE, END) with stepsSource.')).toEqual({ kind: 'HEAVY END' })
    expect(k('Claude coord-view owner HEAVY END js (FAIL) then HEAVY START js (third run): the 15:18 rerun failed')).toEqual({ kind: 'HEAVY END' })
    // Where the convention puts them.
    expect(k('[claude side session of local_c45644bf, empty-capture-hotfix] HEAVY START, swift-slot lease HELD')).toEqual({ kind: 'HEAVY START' })
    expect(k('Claude coord-view owner MILESTONE: three Coordination mocks landed')).toEqual({ kind: 'MILESTONE' })
    expect(k('Claude lead (8a3945bb) START Coordination tab for COS Control Web')).toEqual({ kind: 'START' })
    expect(k('Claude lead (aaaa1111) 7.0.201 STEP 2/4 routes wired, suite GREEN')).toEqual({ kind: 'STEP', n: 2, total: 4 })
    expect(k('Codex lane (bbbb2222) 0.5.460 MILESTONE signed')).toEqual({ kind: 'MILESTONE' })
    expect(k('Claude lead (aaaa1111) server 7.0.126 + Control 0.5.453 END, handed over')).toEqual({ kind: 'END' })
    // Lower case is prose; a word that only starts like a marker is not one.
    expect(k('Claude lead (aaaa1111) start the build at noon')).toBeNull()
    expect(k('Claude lead (aaaa1111) ENDPOINT moved')).toBeNull()
    expect(k('Claude lead (aaaa1111) STEP 2/4x is not a step')).toBeNull()
  })

  it('a coordination whose only step words are quoted in prose has no convention steps', () => {
    const lines = [
      '- 2026-12-06 08:00 CST Claude lead (aaaa1111) looking at server 7.0.204: the plan says START, then STEP 1/3, then END',
      '- 2026-12-06 08:10 CST Claude lead (aaaa1111) 7.0.204 is BUILT',
    ]
    const c = buildCoordinations(parseText(lines.join('\n')).entries, { now: NOW }).coordinations[0]
    expect(c.stepsSource).not.toBe('convention')
    const prose = coordMarkersOf({ kind: 'note', head: 'Claude lead (aaaa1111) looking at 7.0.204: the plan says START, then a MILESTONE, STEP 1/3, HEAVY START and END', lease: undefined })
    expect(prose.markers.filter(m => /^(START|END|MILESTONE|HEAVY START|HEAVY END|STEP)/.test(m))).toEqual([])
    expect([prose.opens, prose.closes, prose.milestone, prose.stepOf]).toEqual([false, false, false, null])
  })

  it('a dated heading names its author before the colon, and its undated bullets are its own lines', () => {
    const p = parseText([
      '### 2026-12-06 19:31 CST: Windu S1 lane (Claude): PAIR INSTALLED, server 7.0.126 + Control 0.5.453 (508), private',
      '- Server 7.0.126 installed through the rehearsed offline path.',
      '- Coordination session: ready for your authenticated read.',
      '',
      '### 2026-12-06 19:40 CST: coord.py (lane x:1): lease RELEASED swift-slot',
      '- Verified notarized Mac candidate 0.5.450 (505), commit x',
      '',
      '### 2026-12-06 19:45 CST: Release plan: step one is the server',
    ].join('\n'))
    const [head, lease, loose, plan] = p.entries
    expect(head.author).toBe('Windu S1 lane (Claude)')
    expect(head.platform).toBe('claude')
    expect(head.text).toContain('PAIR INSTALLED')
    expect(head.text).toContain('ready for your authenticated read.')
    expect(p.entries.filter(e => e.author === 'unattributed').map(e => e.text)).toEqual(['Verified notarized Mac candidate 0.5.450 (505), commit x', 'Release plan: step one is the server'])
    expect(lease.kind).toBe('lease')
    expect(loose.timeInferred).toBe(true)   // under a lease line an undated bullet is still its own entry
    expect(plan.author).toBe('unattributed')   // a heading's colon is a name only when the name says who it is
    expect(p.entries).toHaveLength(4)
  })

  it('names platforms from authors', () => {
    expect(coordPlatformOf('Claude lead (8a3945bb)')).toBe('claude')
    expect(coordPlatformOf('Codex release lead')).toBe('codex')
    expect(coordPlatformOf('Cursor grok lane')).toBe('cursor')
    expect(coordPlatformOf('Miles via COS web')).toBe('human')
    expect(coordPlatformOf('coord.py')).toBe('tool')
    expect(coordPlatformOf('unattributed')).toBe('unknown')
    expect(splitCoordAuthor('Claude windu-s1-polish (local_b1da6fe6) TO CODEX (Windu lane): ready').author).toBe('Claude windu-s1-polish (local_b1da6fe6)')
    expect(splitCoordAuthor('Verified notarized Mac candidate 0.5.450 (505), commit x').author).toBe('unattributed')
    // A marker word right after the name ends the author (7.0.126: "owner MILESTONE" split one session into two owners).
    expect(splitCoordAuthor('Claude coord-view owner MILESTONE: three mocks landed').author).toBe('Claude coord-view owner')
    expect(splitCoordAuthor('Claude windu-s1-polish (local_b1da6fe6) NOTE swift-slot: held').author).toBe('Claude windu-s1-polish (local_b1da6fe6)')
    expect(splitCoordAuthor('Claude lead (8a3945bb) STEP 2/5 routes wired').author).toBe('Claude lead (8a3945bb)')
    // An arrow after the name ends the author (Codex's "X → Y" lines read as unsigned on 7.0.126).
    expect(splitCoordAuthor('Codex pet art → Claude windu-s1-polish (local_b1da6fe6). TWEENS READY.').author).toBe('Codex pet art')
    expect(splitCoordAuthor('Codex pet art -> Claude lead: ready').author).toBe('Codex pet art')
    expect(coordPlatformOf('Codex pet art')).toBe('codex')
  })

  it('uses America/Chicago for an unlabelled time', () => {
    expect(chicagoOffsetMinutes(Date.parse('2026-12-06T16:00:00Z'))).toBe(-360)
    expect(chicagoOffsetMinutes(Date.parse('2026-07-04T16:00:00Z'))).toBe(-300)
  })
})

describe('markers and steps', () => {
  const entry = (head: string): Pick<CoordEntry, 'kind' | 'head'> => ({ kind: 'note', head })
  it('maps markers to steps and problems', () => {
    expect(coordMarkersOf(entry('START Control 0.5.452')).step).toBe(1)
    expect(coordMarkersOf(entry('HEAVY START suite')).step).toBe(2)
    expect(coordMarkersOf(entry('gates PASS on 599982b8')).step).toBe(3)
    expect(coordMarkersOf(entry('full native suite GREEN')).step).toBe(3)
    expect(coordMarkersOf(entry('ended SUITE EXIT 1 at run.sh')).problem).toBe('blocked')
    expect(coordMarkersOf(entry('SUITE EXIT 0, all good')).step).toBe(3)
    expect(coordMarkersOf(entry('0.5.449 INSTALLED privately')).step).toBe(4)
    expect(coordMarkersOf(entry('6.12.692 on Even Hub BETA')).step).toBe(5)
    expect(coordMarkersOf(entry('installed pair now PUBLIC. npm latest 7.0.122')).step).toBe(6)
    expect(coordMarkersOf(entry('BLOCKER: signing')).problem).toBe('blocked')
    expect(coordMarkersOf(entry('HELD for Miles')).problem).toBe('held')
  })

  it('does not read a negated or referenced milestone as reached', () => {
    expect(coordMarkersOf(entry('0.5.374 is a candidate, not the installed version')).step).toBe(0)
    expect(coordMarkersOf(entry('npm latest is still 7.0.122')).step).toBe(0)
    expect(coordMarkersOf(entry('PUBLIC BUG in live 7.0.122')).step).toBe(0)
    expect(coordMarkersOf(entry('swift-slot lease HELD (lane x)')).problem).toBeNull()
  })

  it('reads the recipient of a TO line', () => {
    expect(coordMarkersOf(entry('TO CODEX (windu-crossstep lane): at 09:41')).to).toBe('CODEX (windu-crossstep lane)')
    expect(coordMarkersOf(entry('TO Fable lead c45644bf / control')).to).toBe('Fable lead c45644bf')
  })

  it('treats a version after "from", "rollback" or "public" as a reference', () => {
    const refs = coordVersionsOf('COS Glasses 6.12.692 on Even Hub BETA: store beta 6.12.692, public 6.12.688, rollback beta 6.12.691. Control 0.5.448 (cut from 0.5.447)')
    const eligible = refs.filter(r => r.eligible).map(r => r.token)
    expect(eligible).toEqual(['6.12.692', '6.12.692', '0.5.448'])
    expect(refs.find(r => r.token === '6.12.692')!.product).toBe('glasses')
    expect(refs.find(r => r.token === '0.5.448')!.product).toBe('control')
    expect(coordVersionsOf('server 6.99.15 and 7.0.124 at 100.64.0.5').map(r => [r.token, r.product])).toEqual([['6.99.15', 'server'], ['7.0.124', 'server']])
  })
})

describe('grouping into coordinations', () => {
  it('groups the excerpt by release line, with lanes, owners, steps and leases', () => {
    const { coordinations, leases } = buildCoordinations(parseText(fixtureText()).entries, { now: NOW })
    const byTitle = new Map(coordinations.map(c => [c.title, c]))
    expect([...byTitle.keys()]).toEqual(expect.arrayContaining([
      'Server 7.0.123 + Control 0.5.450', 'Server 7.0.122 + Control 0.5.449', 'Server 7.0.125 + Control 0.5.452', 'COS Glasses 6.12.691', 'COS Glasses 6.12.692',
    ]))
    // Newest activity first.
    expect(coordinations[0].title).toBe('Server 7.0.125 + Control 0.5.452')

    const pair = byTitle.get('Server 7.0.123 + Control 0.5.450')!
    expect(pair.lanes.map(l => l.lane).sort()).toEqual(['empty-capture-450-full', 'empty-capture-hotfix', 'windu-450-pair'])
    expect(pair.lastEntries.some(e => e.markers.includes('HANDOVER'))).toBe(true)
    // No lane in the excerpt writes STEP n/N or MILESTONE lines, so the count is the inferred fallback.
    expect(pair.stepsSource).toBe('inferred')
    expect(pair.step.total).toBe(6)
    expect(pair.step.index).toBeGreaterThanOrEqual(3)
    const share = pair.owners.reduce((s, o) => s + o.share, 0)
    expect(share).toBeGreaterThan(0.97)
    expect(share).toBeLessThan(1.03)
    expect(pair.owners[0]).toMatchObject({ name: 'claude side session of local_c45644bf, empty-capture-hotfix', platform: 'claude' })
    expect(pair.owners.some(o => o.platform === 'codex')).toBe(true)
    // Lease lines count toward lanes, never toward owners.
    expect(pair.owners.some(o => o.platform === 'tool')).toBe(false)

    const released = byTitle.get('Server 7.0.122 + Control 0.5.449')!
    expect(released.state).toBe('published')
    expect(released.step).toMatchObject({ index: 6, label: 'published' })
    expect(released.lanes.map(l => l.lane)).toEqual(expect.arrayContaining(['control-449-one-button', 'control-448-homepage-package']))

    expect(byTitle.get('COS Glasses 6.12.692')!.state).toBe('beta')
    const building = byTitle.get('Server 7.0.125 + Control 0.5.452')!
    expect(building.lanes.map(l => l.lane)).toEqual(['windu-452-s1-polish'])

    // The last swift-slot line is a release: free, with the last holder named and its run id shortened.
    expect(leases).toEqual([expect.objectContaining({ resource: 'swift-slot', held: false, status: 'free', lastEvent: 'RELEASED', lastHolder: 'windu-452-s1-polish:C306D0DC…', source: 'prose' })])
  })

  it('keeps ids stable as the file grows and only the window decides membership', () => {
    const entries = parseText(fixtureText()).entries
    const a = buildCoordinations(entries, { now: NOW })
    const b = buildCoordinations(entries, { now: NOW + 30 * 60_000 })
    expect(b.coordinations.map(c => c.id).sort()).toEqual(a.coordinations.map(c => c.id).sort())
    const narrow = buildCoordinations(entries, { now: NOW, windowHours: 2 })
    expect(narrow.coordinations.map(c => c.title).sort()).toEqual(['COS Glasses 6.12.691', 'COS Glasses 6.12.692', 'Server 7.0.125 + Control 0.5.452'])
    const one = buildCoordinations(entries, { now: NOW, windowHours: 1 })
    // The 09:15 line names no version and its author has no earlier line in this window: Other notes.
    expect(one.coordinations.map(c => c.title)).toEqual(['Server 7.0.125 + Control 0.5.452', 'COS Glasses 6.12.692', 'Other notes'])
    expect(one.coordinations[2].id).toBe('coord-general')
  })

  it('a FAIL after progress blocks the coordination until a later PASS', () => {
    const lines = [
      '- 2026-12-06 08:00 CST Claude lead (aaaa1111) START server 7.0.200 build',
      '- 2026-12-06 08:30 CST Claude lead (aaaa1111) 7.0.200 suite FAILED, SUITE EXIT 1',
    ]
    let view = buildCoordinations(parseText(lines.join('\n')).entries, { now: NOW })
    expect(view.coordinations[0]).toMatchObject({ title: 'Server 7.0.200', state: 'blocked', stateReason: expect.stringContaining('SUITE EXIT 1') })
    lines.push('- 2026-12-06 09:00 CST Claude lead (aaaa1111) 7.0.200 rerun GREEN')
    view = buildCoordinations(parseText(lines.join('\n')).entries, { now: NOW })
    expect(view.coordinations[0]).toMatchObject({ state: 'ready', stateReason: null, step: { index: 3, label: 'ready' } })
  })

  it('steps by convention: START, STEP n/N milestones, END', () => {
    const lines = [
      '- 2026-12-06 08:00 CST Claude lead (aaaa1111) START server 7.0.201 coord view',
      '- 2026-12-06 08:10 CST Claude lead (aaaa1111) 7.0.201 STEP 1/4 parser written',
      '- 2026-12-06 08:20 CST Claude lead (aaaa1111) 7.0.201 STEP 2/4 routes wired, suite GREEN',
    ]
    let c = buildCoordinations(parseText(lines.join('\n')).entries, { now: NOW }).coordinations[0]
    expect(c.stepsSource).toBe('convention')
    expect(c.step).toEqual({ index: 2, total: 4, label: '7.0.201 STEP 2/4 routes wired, suite GREEN', steps: ['7.0.201 STEP 1/4 parser written', '7.0.201 STEP 2/4 routes wired, suite GREEN'] })
    // The convention wins over the marker fallback (GREEN alone would read as step 3 of 6).
    expect(c.state).toBe('ready')
    lines.push('- 2026-12-06 08:40 CST Claude lead (aaaa1111) 7.0.201 END, handed to the lead')
    c = buildCoordinations(parseText(lines.join('\n')).entries, { now: NOW }).coordinations[0]
    expect(c.step).toMatchObject({ index: 4, total: 4 })
  })

  it('steps by convention with MILESTONE lines: no total until END', () => {
    const lines = [
      '- 2026-12-06 08:00 CST Codex lane (bbbb2222) START Control 0.5.460',
      '- 2026-12-06 08:10 CST Codex lane (bbbb2222) 0.5.460 MILESTONE signed',
      '- 2026-12-06 08:20 CST Codex lane (bbbb2222) 0.5.460 MILESTONE notarized',
    ]
    let c = buildCoordinations(parseText(lines.join('\n')).entries, { now: NOW }).coordinations[0]
    expect(c.stepsSource).toBe('convention')
    expect(c.step).toMatchObject({ index: 3, total: null, label: '0.5.460 MILESTONE notarized' })
    // HEAVY END closes a test run, not the work: still open, no total.
    lines.push('- 2026-12-06 08:30 CST Codex lane (bbbb2222) 0.5.460 HEAVY END')
    c = buildCoordinations(parseText(lines.join('\n')).entries, { now: NOW }).coordinations[0]
    expect(c.step).toMatchObject({ index: 3, total: null })
    lines.push('- 2026-12-06 08:40 CST Codex lane (bbbb2222) 0.5.460 END')
    c = buildCoordinations(parseText(lines.join('\n')).entries, { now: NOW }).coordinations[0]
    expect(c.step).toMatchObject({ index: 4, total: 4 })
  })

  it('a HEAVY END after STEP 3/7 keeps 3 of 7 (a finished suite is not a finished build)', () => {
    const lines = [
      '- 2026-12-06 08:00 CST Claude lead (aaaa1111) START server 7.0.203',
      '- 2026-12-06 08:10 CST Claude lead (aaaa1111) 7.0.203 STEP 3/7 built',
      '- 2026-12-06 08:15 CST Claude lead (aaaa1111) 7.0.203 HEAVY START full suite',
      '- 2026-12-06 08:30 CST Claude lead (aaaa1111) 7.0.203 HEAVY END full suite',
    ]
    const c = buildCoordinations(parseText(lines.join('\n')).entries, { now: NOW }).coordinations[0]
    expect(c.step).toMatchObject({ index: 3, total: 7 })
  })

  it('stepsSource is none when no line carries a step or milestone word', () => {
    const c = buildCoordinations(parseText('- 2026-12-06 08:00 CST Claude lead (aaaa1111) looking at server 7.0.202 logs').entries, { now: NOW }).coordinations[0]
    expect(c.stepsSource).toBe('none')
    expect(c.step).toEqual({ index: 0, total: null, label: null, steps: [] })
    expect(c.state).toBe('active')
  })

  it('reads live leases from coord.py state files, ignoring iCloud copies', async () => {
    const dir = scratch()
    mkdirSync(join(dir, 'leases'))
    const lease = { resource: 'swift-slot', lane: 'windu-452-s1-polish:C306D0DC-2FD5-4F60-9606-68802B3BB48B', pid: 999_999, pid_started: 'x', host: 'some-other-mac.local', acquired: '2026-12-06T09:39:00-06:00', renewed: null, ttl_min: 120, state: 'held' }
    writeFileSync(join(dir, 'leases', 'swift-slot.json'), JSON.stringify(lease))
    writeFileSync(join(dir, 'leases', 'swift-slot 2.json'), JSON.stringify({ ...lease, lane: 'stale-copy' }))
    writeFileSync(join(dir, 'leases', 'npm-publication.lock'), '')
    const state = await readCoordStateLeases(dir)
    expect(state).toHaveLength(1)
    const { leases, coordinations } = buildCoordinations(parseText(fixtureText()).entries, { now: NOW, stateLeases: state })
    const held = leases.find(l => l.resource === 'swift-slot')!
    expect(held).toMatchObject({ held: true, status: 'held', lane: 'windu-452-s1-polish', holder: 'windu-452-s1-polish:C306D0DC…', expiresAt: '2026-12-06T17:39:00.000Z', liveness: 'unknown', source: 'state' })
    const owner = coordinations.find(c => c.id === held.coordinationId)!
    expect(owner.title).toBe('Server 7.0.125 + Control 0.5.452')
    expect(owner.lanes[0]).toMatchObject({ lane: 'windu-452-s1-polish', held: true })
    expect(owner.leases).toHaveLength(1)
    // Past its ttl it is no longer held.
    const later = buildCoordinations(parseText(fixtureText()).entries, { now: Date.parse('2026-12-06T18:00:00Z'), stateLeases: state })
    expect(later.leases[0]).toMatchObject({ held: false, status: 'stale' })
    expect(await readCoordStateLeases(join(dir, 'missing'))).toBeNull()
  })
})

describe('redaction', () => {
  it('turns paths into base names', () => {
    expect(redactCoordText('worktree /Users/me/cos-worktrees/empty-capture-hotfix (local)')).toBe('worktree empty-capture-hotfix (local)')
    expect(redactCoordText('chain ~/cos-release-candidates/empty-capture-123-450/chain.zsh, log')).toBe('chain chain.zsh, log')
    expect(redactCoordText('see operations/personal/wk49_2026/findings.md.')).toBe('see findings.md.')
    expect(redactCoordText('https://www.npmjs.com/auth/cli/0f2b1c9e-aaaa')).toBe('https://www.npmjs.com/…/0f2b1c9e-aaaa')
    // Branches (one slash), versions, short commits and fractions stay.
    expect(redactCoordText('branch claude/coord-view at 599982b8, 7.0.123, Control 0.5.450/505')).toBe('branch claude/coord-view at 599982b8, 7.0.123, Control 0.5.450/505')
  })

  it('hides key- and token-shaped strings', () => {
    const cases = [
      'key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx here',
      'pat ghp_0123456789abcdefghijABCDEFGHIJ here',
      'npm npm_abcdefghijklmnopqrstuvwxyz0123456789 here',
      'slack xoxb-1234567890-abcdefghij here',
      'jwt eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpM here',
      'aws AKIAABCDEFGHIJKLMNOP here',
      'random Zx81kQpLm3NvB7cRt5yWq2Hs9JdFg4Ka here',
    ]
    for (const c of cases) {
      const out = redactCoordText(c)
      expect(out, c).toMatch(/^\S+ \[hidden\] here$/)
    }
    expect(redactCoordText('X-Cos-Token: 9f8e7d6c5b4a39281706')).toBe('X-Cos-Token: [hidden]')
    expect(redactCoordText('api_key=abcdef123456 next')).toBe('api_key=[hidden] next')
    expect(redactCoordText('Authorization: Bearer abcdefghijklmnop1234')).toBe('Authorization: Bearer [hidden]')
    expect(redactCoordText('the token gate stays')).toBe('the token gate stays')
  })

  it('shortens long hashes and UUIDs', () => {
    expect(redactCoordText('SHA-256 a721afabd0c0466bacfefb1ac624e2d76e1644f2193e3ec64b78f146ab4c2359.')).toBe('SHA-256 a721afab….')
    expect(redactCoordText('head 699c68d3473f0f6cc72c456a7c3806df5135a748,')).toBe('head 699c68d3…,')
    expect(redactCoordText('lane x:C306D0DC-2FD5-4F60-9606-68802B3BB48B')).toBe('lane x:C306D0DC…')
  })

  it('every string the view returns is redacted', () => {
    const text = [
      '- 2026-12-06 09:00 CST Claude lead (aaaa1111) START server 7.0.300 at /Users/me/secret-place/worktree token=abcdef1234567890 sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWx',
      '  - follow-up hash a721afabd0c0466bacfefb1ac624e2d76e1644f2193e3ec64b78f146ab4c2359',
    ].join('\n')
    const json = JSON.stringify(buildCoordinations(parseText(text).entries, { now: NOW }))
    expect(json).not.toContain('/Users/me')
    expect(json).not.toContain('secret-place')
    expect(json).not.toContain('abcdef1234567890')
    expect(json).not.toContain('AbCdEfGhIj')
    expect(json).toContain('token=[hidden]')
  })
})

describe('incremental reader', () => {
  const copyFixture = (): string => { const dir = scratch(); const f = join(dir, 'COORD_test.md'); writeFileSync(f, fixtureText()); return f }

  it('parses once, then only the appended bytes, then nothing when unchanged', async () => {
    const file = copyFixture()
    const size = readFileSync(file).length
    const first = await buildCoordView(file, { now: NOW })
    expect(coordParseStats).toMatchObject({ fullParses: 1, incrementalParses: 0, bytesRead: size })
    expect(first.source).toMatchObject({ file: 'COORD_test.md', parsedFromByte: 0, bytes: size })

    const line = '- 2026-12-06 09:50 CST Claude lead (8a3945bb) Control 0.5.452 (507) suite GREEN\n'
    appendFileSync(file, line)
    const second = await buildCoordView(file, { now: NOW })
    expect(coordParseStats).toMatchObject({ fullParses: 1, incrementalParses: 1, bytesRead: size + Buffer.byteLength(line) })
    const c = second.coordinations.find(x => x.title === 'Server 7.0.125 + Control 0.5.452')!
    expect(c.state).toBe('ready')
    expect(c.lastEntries.at(-1)!.id).toBe(`e${size}`)

    // A follow-up bullet appended later still joins the entry it follows.
    appendFileSync(file, '  - follow-up detail written a minute later\n')
    const third = await buildCoordView(file, { now: NOW })
    expect(third.coordinations.find(x => x.id === c.id)!.lastEntries.at(-1)!.text).toContain('follow-up detail written a minute later')

    const reads = coordParseStats.bytesRead
    await buildCoordView(file, { now: NOW })
    expect(coordParseStats.bytesRead).toBe(reads)
    expect(coordParseStats.incrementalParses).toBe(2)
  })

  it('reparses from scratch when the file is replaced', async () => {
    const file = copyFixture()
    await buildCoordView(file, { now: NOW })
    const other = `${file}.new`
    writeFileSync(other, '- 2026-12-06 09:00 CST Codex lane START server 7.0.400\n')
    renameSync(other, file)
    const view = await buildCoordView(file, { now: NOW })
    expect(coordParseStats.fullParses).toBe(2)
    expect(view.coordinations.map(c => c.title)).toEqual(['Server 7.0.400'])
  })

  it('reads only the tail of a large file, and extends back only when the window needs it', async () => {
    const dir = scratch()
    const file = join(dir, 'COORD_big.md')
    const old = '- 2026-11-28 08:00 CST Codex release lead old filler line for server 7.0.10 '.padEnd(400, 'x') + '\n'
    const count = Math.ceil((COORD_TAIL_BYTES * 2.5) / old.length)
    writeFileSync(file, old.repeat(count) + readFileSync(FIXTURE, 'utf8'))
    utimesSync(file, new Date(NOW), new Date(NOW))
    const view = await buildCoordView(file, { now: NOW })
    expect(coordParseStats.fullParses).toBe(1)
    expect(coordParseStats.backfills).toBe(0)
    expect(coordParseStats.bytesRead).toBe(COORD_TAIL_BYTES)
    expect(view.source!.parsedFromByte).toBeGreaterThan(0)
    expect(view.coordinations.some(c => c.title === 'Server 7.0.10')).toBe(false)

    // A two-week window reaches the 2026-11-28 lines, so the reader goes back for them.
    const wide = await buildCoordView(file, { now: NOW, windowHours: 14 * 24 })
    expect(coordParseStats.backfills).toBeGreaterThanOrEqual(1)
    expect(wide.coordinations.some(c => c.title === 'Server 7.0.10')).toBe(true)
  })

  it('yields to the event loop while reading', async () => {
    const dir = scratch()
    const file = join(dir, 'COORD_yield.md')
    writeFileSync(file, '- 2026-12-06 08:00 CST Codex release lead filler 7.0.11 '.padEnd(300, 'y').concat('\n').repeat(7000))
    let ticks = 0
    const timer = setInterval(() => { ticks += 1 }, 0)
    try { await buildCoordView(file, { now: NOW }) } finally { clearInterval(timer) }
    // 2 MB read in 256 KB chunks with a setImmediate between them: timers get to run.
    expect(ticks).toBeGreaterThan(0)
  })
})

describe('locating the COORD file', () => {
  const saved = { ...process.env }
  afterEach(() => { process.env = { ...saved } })

  it('honours COS_COORD_FILE', async () => {
    const dir = scratch()
    const f = join(dir, 'anything.md')
    writeFileSync(f, '- x\n')
    expect(await resolveCoordFile({ COS_COORD_FILE: f })).toBe(f)
    expect(await resolveCoordFile({ COS_COORD_FILE: join(dir, 'missing.md') })).toBeNull()
  })

  it('finds the most recently written COORD_*.md in the operations folder', async () => {
    const ops = scratch()
    for (const d of ['personal', 'quilt']) mkdirSync(join(ops, d, 'meetings'), { recursive: true })
    mkdirSync(join(ops, 'personal', 'wk45_2026'))
    mkdirSync(join(ops, 'personal', 'wk49_2026'))
    const older = join(ops, 'personal', 'wk49_2026', 'COORD_writeup.md')
    const live = join(ops, 'personal', 'wk45_2026', 'COORD_ask_cos.md')
    const copy = join(ops, 'personal', 'wk45_2026', 'COORD_ask_cos 2.md')
    const noExt = join(ops, 'personal', 'wk45_2026', 'COORD_ask_cos')
    for (const f of [older, live, copy, noExt]) writeFileSync(f, '- x\n')
    utimesSync(older, new Date(NOW - 86_400_000), new Date(NOW - 86_400_000))
    utimesSync(live, new Date(NOW - 60_000), new Date(NOW - 60_000))
    utimesSync(copy, new Date(NOW), new Date(NOW))
    utimesSync(noExt, new Date(NOW), new Date(NOW))
    process.env.COS_OPERATIONS_DIR = ops
    delete process.env.COS_MEETINGS_ROOT
    delete process.env.COS_SCRIPTS_DIR
    const found = await resolveCoordFile({}, NOW)
    expect(found && found.endsWith(join('wk45_2026', 'COORD_ask_cos.md'))).toBe(true)
  })
})
