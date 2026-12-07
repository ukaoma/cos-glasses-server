import { PHONE_CAPTURE_ID } from '../lib/phone-recording.js'
// Meeting archive: COS operations tree when configured, else standalone recordings.

import { Router } from 'express'
import { getMeetingStore, MeetingStore, MeetingStoreError } from '../lib/meeting-store.js'
import {
  cosOperationsMeetingsConfigured,
  getDirectLibraryMeetingDetail,
  getCosOperationsMeetingDetail,
  listDirectLibraryMeetings,
  listDirectLibraryMeetingMonths,
  listCosOperationsMeetingMonths,
  meetingContextForRecord,
  resolveMeetingLibrary,
} from '../lib/cos-operations-meetings.js'
import { listCosOperationsMeetingsOffThread } from '../lib/meeting-list-offthread.js'
import type { MeetingMeta, MeetingDetail } from '../lib/meeting-store.js'
import { meetingListLimit } from '../lib/meeting-store.js'
import { searchMeetingLibrary } from '../lib/meeting-library-search.js'
import { meetingContextFields, meetingContextKeys, readOnlyContext } from '../lib/meeting-context-keys.js'
import { g2RecordingsReachOperations } from '../lib/g2-ops-handoff.js'
import { MAC_CAPTURE_ID } from '../lib/mac-recording.js'
import {
  type ImportedMeetingLibrary,
  IMPORTED_DOMAIN,
  getImportedMeetingLibrary,
} from '../lib/imported-meeting-library.js'
import {
  type DerivedRecordSummary,
  derivedSourcesFor,
  dropSupersededRows,
  importedLibraryMonths,
  listImportedLibraryRows,
  readDerivedRecords,
  supersededDayCounts,
  supersededFromRows,
  supersededInputsOf,
  withDerivedIdentity,
} from '../lib/imported-library-rows.js'

const MONTH_QUERY = /^\d{4}-(0[1-9]|1[0-2])$/
const DAY_QUERY = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/

/**
 * The only filenames the imported branch of detail will answer for.
 *
 * Deliberately stricter than "is it in the imports folder": a G2 recording whose
 * TITLE contains the word "merged" produces a store filename that must keep
 * resolving through the store, and a hand-dropped or iCloud-conflicted file in
 * the imports root must not be served as a record. The branch falls through on a
 * miss rather than 404ing, so a near-miss is answered by the next source.
 */
export const IMPORTED_DETAIL_FILENAME = /^\d{4}-\d{2}-\d{2}_(?:fireflies|merged|piece)_[0-9a-f]{16}\.md$/

function withStandaloneIdentity(meeting: MeetingMeta): MeetingMeta {
  return {
    ...meeting,
    librarySource: 'standalone_recordings',
    recordId: `standalone:${meeting.sessionId || `${meeting.domain}:${meeting.month}:${meeting.filename}`}`,
    mutable: true,
  }
}

/**
 * 6.64.0 context keys for a row or detail the operations tree did not key. A standalone recording is keyed by its own
 * session (it is a capture this server holds); a direct library, an import and a re-derived record are read-only here.
 * A row the operations tree keyed already carries its fields and is left alone.
 */
export function withMeetingContext<T extends MeetingMeta>(meeting: T, source: MeetingMeta['librarySource'] = meeting.librarySource): T {
  if (meeting.contextKeys !== undefined) return meeting
  if (source === 'standalone_recordings') {
    return { ...meeting, ...meetingContextFields(meetingContextKeys({ g2SessionId: meeting.sessionId, sourceType: meeting.sourceType })) }
  }
  return { ...meeting, ...readOnlyContext() }
}

/** Exact Mac identity; iPhone captures never satisfy this predicate. */
export function isMacCaptureId(sessionId: string | undefined): boolean {
  return typeof sessionId === 'string' && MAC_CAPTURE_ID.test(sessionId)
}
function isStandaloneCaptureId(sessionId: string | undefined): boolean {
  return typeof sessionId === 'string' && (MAC_CAPTURE_ID.test(sessionId) || PHONE_CAPTURE_ID.test(sessionId))
}

/**
 * Operations rows plus the store's Mac recordings (6.73.14), newest first by date and time, capped at `limit`. Only Mac and admitted phone
 * rows are added: a G2 store row is the pipeline's to file, and its operations copy is the row. A Mac row is left out
 * when an operations row holds its session, or when `held` does (the sessions merged scribes declare), the same rule
 * the day count applies (imported-library-rows macStoreDayCounts). Operations rows are never deduplicated against each
 * other or reordered among themselves, but a newer Mac row can push the oldest of them past `limit`.
 */
export function withMacStoreRows(operations: MeetingMeta[], storeRows: MeetingMeta[], limit: number, held: ReadonlySet<string> = new Set()): MeetingMeta[] {
  const sessions = new Set(operations.map(row => row.sessionId).filter(Boolean))
  const mac = storeRows
    // Keyed on the sidecar's session, as the save route keys the pipeline skip (MAC_CAPTURE_ID). The row's sourceType
    // comes from the markdown's Capture source line instead, which an edited or older record can lack.
    .filter(row => isStandaloneCaptureId(row.sessionId) && (!PHONE_CAPTURE_ID.test(row.sessionId!) || row.sourceType === 'iphone_microphone') && !sessions.has(row.sessionId) && !held.has(row.sessionId!))
    .map(withStandaloneIdentity)
  if (mac.length === 0) return operations
  return [...operations, ...mac]
    .sort((a, b) => `${b.date}T${b.time || '00:00'}`.localeCompare(`${a.date}T${a.time || '00:00'}`) || b.filename.localeCompare(a.filename))
    .slice(0, Math.max(limit, 1))
}

function mergeMeetingSources(groups: MeetingMeta[][], limit: number, max = 50): MeetingMeta[] {
  const seenSessions = new Set<string>()
  const seenExact = new Set<string>()
  const merged: MeetingMeta[] = []
  for (const group of groups) {
    for (const meeting of group) {
      if (meeting.sessionId) {
        if (seenSessions.has(meeting.sessionId)) continue
        seenSessions.add(meeting.sessionId)
      } else {
        const exact = `${meeting.librarySource || ''}:${meeting.domain}:${meeting.month}:${meeting.filename}`
        if (seenExact.has(exact)) continue
        seenExact.add(exact)
      }
      merged.push(meeting)
    }
  }
  merged.sort((a, b) => `${b.date}T${b.time || '00:00'}`.localeCompare(`${a.date}T${a.time || '00:00'}`)
    || b.filename.localeCompare(a.filename))
  return merged.slice(0, Math.min(Math.max(limit, 1), max))
}

function parseListFilters(query: { month?: unknown; day?: unknown }): {
  month?: string
  day?: string
  error?: { status: number; body: { error: string; reason: string } }
} {
  const rawMonth = typeof query.month === 'string' ? query.month : ''
  const rawDay = typeof query.day === 'string' ? query.day : ''
  if (rawMonth && !MONTH_QUERY.test(rawMonth)) {
    return { error: { status: 400, body: { error: 'Invalid month', reason: 'invalid_month' } } }
  }
  if (rawDay && !DAY_QUERY.test(rawDay)) {
    return { error: { status: 400, body: { error: 'Invalid day', reason: 'invalid_day' } } }
  }
  if (rawDay && rawMonth && !rawDay.startsWith(`${rawMonth}-`)) {
    return { error: { status: 400, body: { error: 'day is not in month', reason: 'month_day_mismatch' } } }
  }
  const day = rawDay || undefined
  const month = rawMonth || (day ? day.slice(0, 7) : undefined)
  return { month, day }
}

function uniqueSortedMonths(groups: string[][]): string[] {
  return [...new Set(groups.flat())].sort().reverse()
}

/**
 * Detail for one record of the imported library, or null to fall through.
 *
 * NULL, NEVER 404. The three detail sources share one URL shape, and a record
 * that is not here may still be an operations meeting or a store recording, so a
 * miss has to hand the request on. The two gates — the routing domain and the
 * strict filename — are what keep an ordinary meeting out of this branch.
 *
 * A merged record answers with `sources[]`, each input naming the record that
 * still holds it. Nothing is read from the client: the record's own sidecar is
 * the only thing consulted.
 */
function importedMeetingDetail(
  domain: string,
  month: string,
  filename: string,
  store: MeetingStore,
  library: ImportedMeetingLibrary,
): MeetingMeta | null {
  if (domain !== IMPORTED_DOMAIN) return null
  if (!IMPORTED_DETAIL_FILENAME.test(filename)) return null
  const detail = library.detail(month, filename)
  if (!detail) return null
  if (detail.librarySource !== 'blended') return detail as MeetingMeta
  const record = readDerivedRecords(library).find(entry => entry.recordId === detail.recordId)
  if (!record) return detail as MeetingMeta
  return {
    ...withDerivedIdentity(detail as MeetingMeta, record),
    sources: derivedSourcesFor(record, store),
  }
}

/**
 * The imported library's contribution to one list request.
 *
 * Read ONCE per request: the derived sidecars decide both what the derived rows
 * say about themselves and which G2, import and long-original rows they have
 * taken over, and reading them twice would let a write between the two reads
 * show a meeting and its merged replacement side by side.
 */
function importedContribution(
  options: { limit: number; domain: string; month?: string; day?: string },
  library: ImportedMeetingLibrary,
): {
  imports: MeetingMeta[]
  derived: MeetingMeta[]
  records: DerivedRecordSummary[]
  drop: (rows: MeetingMeta[]) => MeetingMeta[]
  present: boolean
} {
  const records = readDerivedRecords(library)
  const { imports, derived } = listImportedLibraryRows(options, library, records)
  const superseded = supersededInputsOf(records)
  return {
    imports,
    derived,
    records,
    drop: rows => dropSupersededRows(rows, superseded),
    present: imports.length > 0 || derived.length > 0,
  }
}

/** Shared canonical read path for browsing and review. Never accepts a filesystem path. */
export function resolveSavedMeetingDetail(
  descriptor: { domain: string; month: string; filename: string },
  store: MeetingStore = getMeetingStore(),
  importsLibrary: ImportedMeetingLibrary = getImportedMeetingLibrary(),
): MeetingDetail {
  const { domain, month, filename } = descriptor
  if (domain === 'library') {
    const detail = getDirectLibraryMeetingDetail(month, filename)
    if (detail) return detail
  }
  const imported = importedMeetingDetail(domain, month, filename, store, importsLibrary)
  if (imported) return imported as MeetingDetail
  if (cosOperationsMeetingsConfigured()) {
    const detail = getCosOperationsMeetingDetail(domain, month, filename)
    if (detail) return detail
  }
  const detail = store.detail(domain, month, filename)
  // 7.0.131: the same identity the library row carries. store.list() reads the session from the chunk sidecar, and
  // store.detail() never does, so a Mac or G2 capture saved here was listed as standalone:<sessionId> but resolved as
  // standalone:<domain>:<month>:<file>, and every review of it was refused with meeting_identity_changed (409).
  const sessionId = detail.sessionId || store.storedSessionId(month, detail.filename || filename)
  return { ...detail, recordId: withStandaloneIdentity({ ...detail, ...(sessionId ? { sessionId } : {}) }).recordId }
}

/** The detail the routes answer with: `resolveSavedMeetingDetail` plus its 6.64.0 context keys. */
function savedMeetingDetailWithContext(
  descriptor: { domain: string; month: string; filename: string },
  store: MeetingStore,
  importsLibrary: ImportedMeetingLibrary,
): MeetingDetail {
  const detail = resolveSavedMeetingDetail(descriptor, store, importsLibrary)
  // The store's detail carries no librarySource (a pinned contract); the identity above made its recordId `standalone:`.
  const source = detail.librarySource ?? (detail.recordId?.startsWith('standalone:') ? 'standalone_recordings' : undefined)
  if (source === 'standalone_recordings' && detail.contextKeys === undefined) {
    const sessionId = detail.sessionId || store.storedSessionId(descriptor.month, detail.filename || descriptor.filename)
    return { ...detail, ...meetingContextFields(meetingContextKeys({ g2SessionId: sessionId, sourceType: detail.sourceType })) }
  }
  return withMeetingContext(detail, source)
}

export function createMeetingsRouter(
  store: MeetingStore = getMeetingStore(),
  // Injectable so a test can drive a whole imports library without reaching the
  // process-wide data home. Production passes nothing and gets the singleton.
  importsLibrary: ImportedMeetingLibrary = getImportedMeetingLibrary(),
): Router {
  const router = Router()

  // GET /api/meetings?limit=20&domain=all
  // Optional month=YYYY-MM and day=YYYY-MM-DD raise the cap to 200 and
  // return `months` / `days` for the Control calendar. G2 omits those
  // filters and still receives at most 50 rows.
  router.get('/meetings', async (req, res) => {
    try {
      const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 20
      const domain = typeof req.query.domain === 'string' ? req.query.domain : 'all'
      const filters = parseListFilters(req.query)
      if (filters.error) {
        res.status(filters.error.status).json(filters.error.body)
        return
      }
      const scoped = Boolean(filters.month || filters.day)
      const limit = meetingListLimit(Number.isFinite(rawLimit) ? rawLimit : 20, scoped)
      const sourceLimit = scoped ? 200 : 50
      res.set('Cache-Control', 'private, no-store')

      const library = resolveMeetingLibrary()
      if (library.layout === 'invalid_explicit_root') {
        res.status(409).json({
          error: 'Configured meetings library is unavailable or malformed',
          reason: 'invalid_explicit_root',
          layout: library.layout,
          warnings: library.warnings,
        })
        return
      }

      const listOptions = { limit: sourceLimit, domain, month: filters.month, day: filters.day }

      if (library.layout === 'direct') {
        const imported = importedContribution(listOptions, importsLibrary)
        const operations = cosOperationsMeetingsConfigured()
          ? await listCosOperationsMeetingsOffThread(listOptions)
          : []
        const direct = domain === 'all' || domain === 'library'
          ? listDirectLibraryMeetings({ limit: sourceLimit, month: filters.month, day: filters.day })
          : []
        const standalone = store.list(listOptions).map(withStandaloneIdentity)
        // Derived rows lead. They carry the sessionId of the earliest capture they
        // hold, so leading makes a merged record win that session outright even if
        // its sidecar became unreadable and the supersession filter went quiet.
        const meetings = mergeMeetingSources([
          imported.derived,
          imported.drop(operations),
          imported.drop(direct),
          imported.drop(standalone),
          imported.drop(imported.imports),
        ], limit, sourceLimit)
        const months = uniqueSortedMonths([
          ...(cosOperationsMeetingsConfigured() ? [listCosOperationsMeetingMonths(domain)] : []),
          ...(domain === 'all' || domain === 'library' ? [listDirectLibraryMeetingMonths()] : []),
          store.listMonths(),
          importedLibraryMonths(importsLibrary),
        ])
        const days = filters.month
          ? supersededDayCounts(filters.month, 'direct', { domain, store, library: importsLibrary })
          : []
        res.json({
          meetings: meetings.map(meeting => withMeetingContext(meeting)),
          months,
          days,
          source: operations.length > 0 || imported.present ? 'mixed_library' : 'direct_library',
          layout: 'direct',
          root: library.root,
          rootFingerprint: library.rootFingerprint,
          meetingCount: meetings.length,
          warnings: library.warnings,
        })
        return
      }

      if (library.layout === 'multi_domain') {
        if (g2RecordingsReachOperations()) {
          // The pipeline owns this tree, so the tree is the whole library: no
          // imports, no derived records from `data/imports`. A merge here was
          // spliced into the Fireflies scribe, which declares the captures it
          // holds, so the capture's own row is dropped from its own tree.
          // 2026-12-05: on the list worker. The walk reads every scribe (2.8 s cold on the loop).
          const rows = await listCosOperationsMeetingsOffThread({
            limit,
            domain,
            month: filters.month,
            day: filters.day,
          })
          const declaredSessions = supersededFromRows(rows).g2Sessions
          const operationsMeetings = dropSupersededRows(rows, { g2Sessions: declaredSessions, importRecordIds: new Set<string>(), isEmpty: declaredSessions.size === 0 })
          // 6.73.14 (Miles 2026-10-15): routes/meeting.ts never hands a Mac recording to the pipeline (MAC_CAPTURE_ID),
          // so on a pipeline Mac it lives only in this store and never appeared in Meetings; Control's hand-off read
          // "Saved meeting not found yet" forever. The store's Mac rows join the operations rows here.
          const meetings = withMacStoreRows(operationsMeetings, store.list({ ...listOptions, sessionMatch: isStandaloneCaptureId }), limit, declaredSessions)
          // ONLY WHEN THE LIST SAW THE WHOLE MONTH. The row list is capped, and a capped
          // list knows about fewer merged scribes than the month holds, so handing its
          // sessions to an UNCAPPED day count would subtract too little and put the dot
          // back above the row. A capped page pays for the scan instead.
          const listSawWholeMonth = rows.length < limit
          res.json({
            meetings: meetings.map(meeting => withMeetingContext(meeting)),
            // 6.73.14: a month holding only Mac recordings still reaches the calendar pager. Only store months the
            // operations tree lacks are read, so a usual request reads nothing extra.
            months: (() => {
              const operationsMonths = listCosOperationsMeetingMonths(domain)
              const known = new Set(operationsMonths)
              const macOnly = store.listMonths().filter(month => !known.has(month)
                && store.list({ month, domain, limit: 1, sessionMatch: isStandaloneCaptureId }).length > 0)
              return macOnly.length ? uniqueSortedMonths([operationsMonths, macOnly]) : operationsMonths
            })(),
            // The rows above already read every scribe in this month and told us which
            // sessions the merged ones hold. Handing that over is the difference between
            // one read per file and two on every month request.
            days: filters.month
              ? supersededDayCounts(filters.month, 'multi_domain', {
                  domain,
                  store,
                  library: importsLibrary,
                  pipeline: true,
                  ...(listSawWholeMonth ? { declaredSessions } : {}),
                })
              : [],
            source: 'cos_operations',
            layout: 'multi_domain',
            root: library.root,
            rootFingerprint: library.rootFingerprint,
            meetingCount: meetings.length,
            warnings: library.warnings,
          })
          return
        }

        // No COS pipeline can file this Mac's G2 recordings into the operations folder (a Starter Kit library
        // without COS_SCRIPTS_DIR, 2026-09-14), so they live only in this server's store. List them beside the
        // operations rows. Operations rows go first, so a copy that did reach operations wins by sessionId, and
        // the day counts skip the store row it covers. Day counts always describe the whole month.
        const imported = importedContribution(listOptions, importsLibrary)
        const operations = await listCosOperationsMeetingsOffThread(listOptions)
        const standalone = store.list(listOptions).map(withStandaloneIdentity)
        const meetings = mergeMeetingSources([
          imported.derived,
          imported.drop(operations),
          imported.drop(standalone),
          imported.drop(imported.imports),
        ], limit, sourceLimit)
        const days = filters.month
          ? supersededDayCounts(filters.month, 'multi_domain', { domain, store, library: importsLibrary, pipeline: false })
          : []
        res.json({
          meetings: meetings.map(meeting => withMeetingContext(meeting)),
          months: uniqueSortedMonths([
            listCosOperationsMeetingMonths(domain),
            store.listMonths(),
            importedLibraryMonths(importsLibrary),
          ]),
          days,
          source: standalone.length > 0 || imported.present ? 'mixed_library' : 'cos_operations',
          layout: 'multi_domain',
          root: library.root,
          rootFingerprint: library.rootFingerprint,
          meetingCount: meetings.length,
          warnings: library.warnings,
        })
        return
      }

      const imported = importedContribution(listOptions, importsLibrary)
      const standalone = store.list({
        limit: sourceLimit,
        domain,
        month: filters.month,
        day: filters.day,
      }).map(withStandaloneIdentity)
      const meetings = mergeMeetingSources([
        imported.derived,
        imported.drop(standalone),
        imported.drop(imported.imports),
      ], limit, sourceLimit)
      res.json({
        meetings: meetings.map(meeting => withMeetingContext(meeting)),
        months: uniqueSortedMonths([store.listMonths(), importedLibraryMonths(importsLibrary)]),
        days: filters.month ? supersededDayCounts(filters.month, 'standalone', { domain, store, library: importsLibrary }) : [],
        source: imported.present ? 'mixed_library' : 'standalone_recordings',
        layout: 'standalone',
        meetingCount: meetings.length,
      })
    } catch (error) {
      sendMeetingStoreError(res, error)
    }
  })

  // 6.64.0: the context keys behind a Work card's saved meeting links, by record id (at most 50 per call). Read-only and
  // body-free: COS Control asks for every link a card carries, so a card finds the files dropped on its meetings
  // whichever record id it was linked under (`meetingContextForRecord`).
  router.get('/meetings/context-keys', (req, res) => {
    const raw = req.query.recordId
    const ids = (Array.isArray(raw) ? raw : raw === undefined ? [] : [raw]).filter((id): id is string => typeof id === 'string')
    if (ids.length === 0 || ids.length > 50 || ids.some(id => id.length === 0 || id.length > 2048 || /[\u0000-\u001f]/.test(id))) {
      res.status(400).json({ error: 'one to fifty recordId values are required', reason: 'invalid_record_ids' })
      return
    }
    res.set('Cache-Control', 'private, no-store')
    try {
      const keys: Record<string, ReturnType<typeof meetingContextForRecord>> = {}
      for (const id of [...new Set(ids)]) keys[id] = meetingContextForRecord(id)
      res.json({ keys })
    } catch (error) {
      sendMeetingStoreError(res, error)
    }
  })

  // Literal path before /meetings/:domain/:month/:filename.
  router.get('/meetings/search', async (req, res) => {
    try {
      const query = typeof req.query.q === 'string' ? req.query.q.trim() : ''
      if (query.length < 2) {
        res.status(400).json({ error: 'q must be at least 2 characters', reason: 'invalid_query' })
        return
      }
      const rawLimit = typeof req.query.limit === 'string' ? Number.parseInt(req.query.limit, 10) : 20
      const domain = typeof req.query.domain === 'string' ? req.query.domain : 'all'
      res.set('Cache-Control', 'private, no-store')
      const result = await searchMeetingLibrary({
        query,
        domain,
        limit: Number.isFinite(rawLimit) ? rawLimit : 20,
      }, store)
      res.json(result)
    } catch (error) {
      sendMeetingStoreError(res, error)
    }
  })

  // Query-form detail is convenient for generic API consumers. Register the
  // literal route before the build199 dynamic compatibility route.
  router.get('/meetings/detail', (req, res) => {
    try {
      const domain = typeof req.query.domain === 'string' ? req.query.domain : ''
      const month = typeof req.query.month === 'string' ? req.query.month : ''
      const filename = typeof req.query.filename === 'string' ? req.query.filename : ''
      if (!domain || !month || !filename) {
        res.status(400).json({ error: 'domain, month, and filename are required', reason: 'invalid_meeting_ref' })
        return
      }
      res.set('Cache-Control', 'private, no-store')

      res.json(savedMeetingDetailWithContext({ domain, month, filename }, store, importsLibrary))
    } catch (error) {
      sendMeetingStoreError(res, error)
    }
  })

  // Build199 compatibility: detail requests carry the list row's domain even
  // though standalone files all live in one fixed recordings/YYYY-MM store.
  router.get('/meetings/:domain/:month/:filename', (req, res) => {
    try {
      res.set('Cache-Control', 'private, no-store')

      res.json(savedMeetingDetailWithContext({ domain: String(req.params.domain), month: String(req.params.month), filename: String(req.params.filename) }, store, importsLibrary))
    } catch (error) {
      sendMeetingStoreError(res, error)
    }
  })

  return router
}

function sendMeetingStoreError(
  res: { status: (status: number) => { json: (body: unknown) => unknown } },
  error: unknown,
): unknown {
  if (error instanceof MeetingStoreError) {
    return res.status(error.status).json({ error: error.message, reason: error.code })
  }
  console.error('[meetings] Store read failed:', error)
  return res.status(500).json({ error: 'Meeting store unavailable', reason: 'meeting_store_error' })
}

export const meetingsRouter = createMeetingsRouter()
