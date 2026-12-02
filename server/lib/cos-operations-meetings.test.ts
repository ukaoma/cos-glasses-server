import { afterEach, describe, expect, it } from 'vitest'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  EXAMPLE_MEETING_DOMAINS,
  discoverMeetingDomains,
  extractMeetingDateTime,
  domainAbbreviation,
  getCosOperationsMeetingDetail,
  getDirectLibraryMeetingDetail,
  inspectMeetingLibraryPath,
  listDirectLibraryMeetings,
  listCosOperationsMeetings,
  resolveMeetingLibrary,
  resolveCosOperationsDir,
} from './cos-operations-meetings.js'

const previous = {
  COS_OPERATIONS_DIR: process.env.COS_OPERATIONS_DIR,
  COS_MEETINGS_ROOT: process.env.COS_MEETINGS_ROOT,
  COS_SCRIPTS_DIR: process.env.COS_SCRIPTS_DIR,
}

afterEach(() => {
  for (const [key, value] of Object.entries(previous)) {
    if (value == null) delete process.env[key]
    else process.env[key] = value
  }
})

describe('saved meeting timestamps', () => {
  const filename = '2026-12-02_G2_Recording_2026-12-02_1241_demo.md'
  const date = '| **Date** | 2026-12-02 |'
  it('uses a standalone Time row and preserves inline dates with a time', () => {
    expect(extractMeetingDateTime('## Meeting information\n' + date + '\n| **Time** | 1:07 PM |', filename)).toEqual({ date: '2026-12-02', time: '13:07' })
    expect(extractMeetingDateTime('| **Date** | 2026-12-02 00:08 |\n| **Time** | 1:07 PM |', filename).time).toBe('00:08')
  })
  it('takes a matching dated filename as fallback and ignores quoted transcript times', () => {
    expect(extractMeetingDateTime(date + '\n## Transcript\n| **Time** | 6:00 PM |', filename).time).toBe('12:41')
    expect(extractMeetingDateTime(date + '\n## Summary\n| **Time** | 6:00 PM |', filename).time).toBe('12:41')
    expect(extractMeetingDateTime(date, filename.replace('_1241', '_2761')).time).toBeUndefined()
    expect(extractMeetingDateTime(date, filename.replace('_2026-12-02_', '_2026-12-01_')).time).toBeUndefined()
  })
})

describe('cos operations meetings path resolution', () => {
  it('prefers COS_OPERATIONS_DIR over scripts inference', () => {
    const root = mkdtempSync(join(tmpdir(), 'cos-ops-meetings-'))
    try {
      mkdirSync(join(root, 'quilt', 'meetings', '2026-07'), { recursive: true })
      writeFileSync(
        join(root, 'quilt', 'meetings', '2026-07', '2026-07-22_Planning.md'),
        '# Planning\n\n**Date** | 2026-07-22 14:30 |\n\n## Summary\nHello\n',
      )
      process.env.COS_OPERATIONS_DIR = root
      process.env.COS_SCRIPTS_DIR = '/tmp/does-not-matter/scripts'
      expect(resolveCosOperationsDir()).toBe(realpathSync(root))
      const meetings = listCosOperationsMeetings({ limit: 5 })
      expect(meetings).toHaveLength(1)
      expect(meetings[0].title).toBe('Planning')
      expect(meetings[0].domain).toBe('quilt')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('returns empty when no ops path is configured', () => {
    delete process.env.COS_OPERATIONS_DIR
    delete process.env.COS_MEETINGS_ROOT
    delete process.env.COS_SCRIPTS_DIR
    expect(resolveCosOperationsDir()).toBeNull()
    expect(listCosOperationsMeetings()).toEqual([])
  })

  it('keeps a legacy multi-domain COS_MEETINGS_ROOT as the operations root', () => {
    const root = mkdtempSync(join(tmpdir(), 'cos-legacy-meetings-'))
    try {
      mkdirSync(join(root, 'clinical', 'meetings', '2026-08'), { recursive: true })
      delete process.env.COS_OPERATIONS_DIR
      process.env.COS_MEETINGS_ROOT = root
      expect(resolveCosOperationsDir()).toBe(realpathSync(root))
      expect(resolveMeetingLibrary().layout).toBe('multi_domain')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('accepts an existing direct YYYY-MM library without making it a write root', () => {
    const root = mkdtempSync(join(tmpdir(), 'cos-direct-meetings-'))
    try {
      mkdirSync(join(root, '2026-03'), { recursive: true })
      mkdirSync(join(root, '2026-08'), { recursive: true })
      writeFileSync(join(root, '2026-03', '2026-03-01_Older.md'), '# Older\n\n**Date** | 2026-03-01 |\n')
      writeFileSync(join(root, '2026-08', '2026-08-08_Faith.md'), '# Faith Meeting\n\n**Date** | 2026-08-08 18:00 |\n\n## Summary\nVisible\n')
      delete process.env.COS_OPERATIONS_DIR
      delete process.env.COS_SCRIPTS_DIR
      process.env.COS_MEETINGS_ROOT = root
      expect(inspectMeetingLibraryPath(root).layout).toBe('direct')
      expect(resolveCosOperationsDir()).toBeNull()
      expect(resolveMeetingLibrary().layout).toBe('direct')
      const rows = listDirectLibraryMeetings({ limit: 10 })
      expect(rows.map(row => row.title)).toEqual(['Faith Meeting', 'Older'])
      expect(rows.every(row => row.mutable === false && row.librarySource === 'direct_library')).toBe(true)
      expect(rows.every(row => row.canonicalRecord == null)).toBe(true)
      expect(getDirectLibraryMeetingDetail('2026-08', '2026-08-08_Faith.md')?.summary).toBe('Visible')
    } finally { rmSync(root, { recursive: true, force: true }) }
  })

  it('does not silently fall back when an explicit direct root disappears', () => {
    const root = mkdtempSync(join(tmpdir(), 'cos-missing-meetings-'))
    process.env.COS_MEETINGS_ROOT = root
    rmSync(root, { recursive: true, force: true })
    expect(resolveMeetingLibrary().layout).toBe('invalid_explicit_root')
  })
})

/**
 * Domains are DISCOVERED, not enumerated.
 *
 * Faith set up her own COS on 2026-08-08 and every folder she picked was
 * rejected, because both the Control validator and this module carried
 * `['quilt','sprocket_rocket','hermit_crabs','personal']` — one user's business
 * domains, shipped as a requirement. Her tree has none of them.
 */
describe('meeting domains are discovered from the chosen directory', () => {
  const withTree = (build: (root: string) => void, run: (root: string) => void) => {
    const root = mkdtempSync(join(tmpdir(), 'cos-ops-discover-'))
    try { build(root); process.env.COS_OPERATIONS_DIR = root; run(root) }
    finally { rmSync(root, { recursive: true, force: true }) }
  }
  const scribe = (root: string, domain: string, name: string) => {
    mkdirSync(join(root, domain, 'meetings', '2026-08'), { recursive: true })
    writeFileSync(join(root, domain, 'meetings', '2026-08', name),
      '# A Meeting\n\n**Date** | 2026-08-08 10:00 |\n\n## Summary\nBody\n')
  }

  it('finds a domain that is nobody\'s business unit, with a space in the name', () => {
    withTree(root => scribe(root, 'DNP study', '2026-08-08_Cohort_Review.md'), root => {
      expect(discoverMeetingDomains(root)).toEqual(['DNP study'])
      const meetings = listCosOperationsMeetings({ limit: 5 })
      expect(meetings).toHaveLength(1)
      expect(meetings[0].domain).toBe('DNP study')
    })
  })

  it('does not require any of one user\'s four domains to be present', () => {
    withTree(root => { scribe(root, 'ascension', 'a.md'); scribe(root, 'clinicals', 'b.md') }, root => {
      const found = discoverMeetingDomains(root)
      expect(found).toEqual(['ascension', 'clinicals'])
      for (const mine of EXAMPLE_MEETING_DOMAINS) expect(found).not.toContain(mine)
      expect(listCosOperationsMeetings({ limit: 5 })).toHaveLength(2)
    })
  })

  it('filters by a discovered domain, and rejects one that is not there', () => {
    withTree(root => { scribe(root, 'ascension', 'a.md'); scribe(root, 'clinicals', 'b.md') }, () => {
      expect(listCosOperationsMeetings({ domain: 'ascension' })).toHaveLength(1)
      expect(listCosOperationsMeetings({ domain: 'quilt' })).toHaveLength(0)
    })
  })

  it('ignores a subdirectory with no meetings/ tree', () => {
    withTree(root => {
      scribe(root, 'personal', 'p.md')
      mkdirSync(join(root, 'scripts'), { recursive: true })
      mkdirSync(join(root, 'intelligence', 'timeseries'), { recursive: true })
    }, root => expect(discoverMeetingDomains(root)).toEqual(['personal']))
  })

  it('ignores hidden directories', () => {
    withTree(root => {
      scribe(root, 'personal', 'p.md')
      mkdirSync(join(root, '.meeting_archive', 'meetings'), { recursive: true })
    }, root => expect(discoverMeetingDomains(root)).toEqual(['personal']))
  })

  it('returns nothing for a directory that does not exist', () => {
    expect(discoverMeetingDomains('/nope/not/here')).toEqual([])
  })
})

describe('domainAbbreviation replaces the hand-written table exactly', () => {
  it('reproduces every entry the old DOMAIN_ABBR map had', () => {
    // The table is deleted; this equivalence is why that was safe. If a future
    // edit changes derivation, this fails rather than silently relabelling
    // every existing user's rows.
    expect(domainAbbreviation('quilt')).toBe('Q')
    expect(domainAbbreviation('personal')).toBe('P')
    expect(domainAbbreviation('hermit_crabs')).toBe('HC')
    expect(domainAbbreviation('sprocket_rocket')).toBe('SR')
  })

  it('derives something sensible for a domain nobody predicted', () => {
    expect(domainAbbreviation('DNP study')).toBe('DS')
    expect(domainAbbreviation('ascension')).toBe('A')
    expect(domainAbbreviation('research-lab notes')).toBe('RL')
  })

  it('never returns an empty badge', () => {
    expect(domainAbbreviation('___')).toBe('?')
    expect(domainAbbreviation('')).toBe('?')
  })
})

describe('meetings list carries voice-review tags from the sidecar head', () => {
  it('counts unnamed speakers without parsing chunks', () => {
    const root = mkdtempSync(join(tmpdir(), 'cos-ops-voice-review-'))
    try {
      mkdirSync(join(root, 'quilt', 'meetings', '2026-08'), { recursive: true })
      writeFileSync(
        join(root, 'quilt', 'meetings', '2026-08', '2026-08-21_RFP.md'),
        '# IT Retail RFP\n\n**Date** | 2026-08-21 09:00 |\n\n## Summary\nBody\n',
      )
      writeFileSync(
        join(root, 'quilt', 'meetings', '2026-08', '2026-08-21_RFP.g2-chunks.json'),
        JSON.stringify({
          schemaVersion: 2,
          sessionId: 'meeting_rfp_1',
          speakers: ['Ext', 'MU', 'Peter'],
          chunks: [{ text: 'hello', speaker: 'Ext' }],
        }),
      )
      process.env.COS_OPERATIONS_DIR = root
      const rows = listCosOperationsMeetings({ limit: 5 })
      expect(rows).toHaveLength(1)
      expect(rows[0].sessionId).toBe('meeting_rfp_1')
      expect(rows[0].voiceReview).toEqual({
        voices: 3,
        unattributedVoices: 1,
        namedVoices: 2,
        humanTouched: false,
      })
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})


describe('sessionId fallback to the server\'s own recordings root (6.44.16)', () => {
  it('reads the sidecar from the recordings root when the operations copy has none, and omits it when neither has one', () => {
    const ops = mkdtempSync(join(tmpdir(), 'cos-ops-fallback-'))
    const recordings = mkdtempSync(join(tmpdir(), 'cos-rec-fallback-'))
    try {
      const month = '2026-09'
      mkdirSync(join(ops, 'personal', 'meetings', month), { recursive: true })
      mkdirSync(join(recordings, month), { recursive: true })
      const md = (title: string) => `# ${title}\n\n| Field | Value |\n|---|---|\n| **Date** | 2026-09-04 |\n| **Source** | G2 Glasses |\n| **Domain** | personal |\n`
      writeFileSync(join(ops, 'personal', 'meetings', month, '2026-09-04_G2_Recording_2026-09-04_0815_ca525117.md'), md('G2 Recording 2026-09-04 0815'))
      writeFileSync(join(recordings, month, '2026-09-04_G2_Recording_2026-09-04_0815_ca525117.g2-chunks.json'), JSON.stringify({ schemaVersion: 2, sessionId: 'meeting_1788527707103', chunks: [] }))
      writeFileSync(join(ops, 'personal', 'meetings', month, '2026-09-03_G2_Recording_2026-09-03_0700_orphan.md'), md('G2 Recording 2026-09-03 0700'))
      process.env.COS_OPERATIONS_DIR = ops
      process.env.COS_SCRIPTS_DIR = '/tmp/does-not-matter/scripts'
      const rows = listCosOperationsMeetings({ limit: 10, recordingsRoot: recordings })
      const byTitle = Object.fromEntries(rows.map(r => [r.title, r.sessionId]))
      expect(byTitle['G2 Recording 2026-09-04 0815']).toBe('meeting_1788527707103')
      expect(byTitle['G2 Recording 2026-09-03 0700']).toBeUndefined()
      // a recordings root that does not exist is simply not consulted
      expect(listCosOperationsMeetings({ limit: 10, recordingsRoot: join(recordings, 'missing') }).map(r => r.sessionId)).toEqual([undefined, undefined])
    } finally {
      rmSync(ops, { recursive: true, force: true })
      rmSync(recordings, { recursive: true, force: true })
    }
  })
})

/**
 * 6.56.1: the detail for a COS operations meeting must carry the SAME identity
 * the list row advertised. Work's meeting link compares the two, so a detail
 * without recordId refused every real meeting as "meeting changed". The root
 * has a space and a dot and the filename an apostrophe and parentheses, like
 * the production tree ("Ukamya Chief Of Staff", "Faith's ... (G2).md").
 */
describe('operations meeting detail keeps the list row identity', () => {
  it('returns the list recordId, source, mutability and canonical record', () => {
    const base = mkdtempSync(join(tmpdir(), 'cos-ops-identity-'))
    const root = join(base, 'Chief Of Staff.v2', 'operations')
    const file = "2026-09-25_Faith's_IRA_1099-R_(G2).md"
    try {
      mkdirSync(join(root, 'hermit_crabs', 'meetings', '2026-09'), { recursive: true })
      writeFileSync(join(root, 'hermit_crabs', 'meetings', '2026-09', file),
        '# COS Updates\n\n**Date** | 2026-09-25 09:00 |\n\n## Summary\nBody\n')
      process.env.COS_OPERATIONS_DIR = root
      const [row] = listCosOperationsMeetings({ limit: 5 })
      expect(row.recordId).toBe(`ops:hermit_crabs:2026-09:${file}`)
      const detail = getCosOperationsMeetingDetail('hermit_crabs', '2026-09', file)
      expect(detail).not.toBeNull()
      expect(detail!.recordId).toBe(row.recordId)
      expect(detail!.librarySource).toBe(row.librarySource)
      expect(detail!.mutable).toBe(row.mutable)
      expect(detail!.canonicalRecord).toBe(row.canonicalRecord)
    } finally {
      rmSync(base, { recursive: true, force: true })
    }
  })
})
