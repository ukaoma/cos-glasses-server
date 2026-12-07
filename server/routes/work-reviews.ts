import { Router } from 'express'
import { WorkReviewError } from '../lib/work-review-store.js'
import type { WorkReviewRuntime } from '../lib/work-review-runtime.js'
/** 7.0.131: plain words for each refusal, saying what to do. Clients that know the code may say more. */
export function workReviewMessage(code: string): string {
  switch (code) {
    case 'meeting_identity_changed': return 'This meeting was saved again under another record since Work listed it. Refresh Work, then review it again.'
    case 'meeting_revision_changed': return 'This meeting changed since Work loaded it. Refresh Work, then review the current version.'
    case 'review_model_conflict_use_existing': return 'This meeting already has a review of this version with another model. Open that review instead.'
    case 'review_model_unavailable': return 'That review model is not available on this Mac right now. Choose another model.'
    case 'meeting_source_empty': return 'This meeting has no transcript to review yet.'
    case 'meeting_source_truncated': return 'This meeting is too long to review in one pass.'
    case 'review_context_too_large': return 'This meeting is too long to review in one pass.'
    case 'explicit_model_required': return 'Choose a review model first.'
    case 'invalid_meeting_descriptor': case 'invalid_expected_revision': return 'Work sent a request this server could not read. Refresh Work and try again.'
    case 'review_runtime_stopped': return 'COS is restarting. Try again in a moment.'
    case 'work_reviews_disabled': return 'Meeting review is turned off on this Mac.'
    default: return 'Meeting review is not available right now. Try again in a moment.'
  }
}
/** Mount beneath requireApiToken, just like query jobs and the meeting library. */
export function createWorkReviewsRouter(runtime: WorkReviewRuntime | null): Router {
  const router = Router()
  router.use('/work-reviews', (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    if (!runtime) return res.status(404).json({ error: { code: 'work_reviews_disabled' } })
    next()
  })
  // 7.0.131: every refusal is logged with its code and the meeting's descriptor (ids only, never meeting text), so a
  // "refused (HTTP 409)" on someone's Mac can be read from its server log. The reply keeps its { error: { code } } shape,
  // plus a message and the fields a client needs to say what to do.
  const fail = (res: import('express').Response, e: unknown, req?: import('express').Request) => {
    const known = e instanceof WorkReviewError, code = known ? e.code : 'work_reviews_unavailable', status = known ? e.status : 503
    const m = (req?.body as { meeting?: Record<string, unknown>; model?: unknown } | undefined)
    const field = (v: unknown) => typeof v === 'string' ? v.replace(/[^\w.:@+-]/g, '_').slice(0, 160) : '-'
    const context = known ? Object.entries(e.context).map(([k, v]) => ` ${k}=${field(v)}`).join('') : ` error=${field((e as Error)?.name)}`
    console.warn(`[work-reviews] refused ${req?.method ?? 'GET'} code=${code} status=${status}`
      + (m?.meeting ? ` meeting=${field(m.meeting.domain)}/${field(m.meeting.month)}/${field(m.meeting.filename)} record=${field(m.meeting.recordId)}` : '')
      + (m?.model !== undefined ? ` model=${field(m.model)}` : '') + context)
    return res.status(status).json({ error: { code, message: workReviewMessage(code), ...(known ? e.reply : {}) } })
  }
  router.get('/work-reviews', async (_req,res) => {
    try { res.json({ schemaVersion: 1, capabilities: await runtime!.capabilities(), reviews: await runtime!.list() }) } catch(e) { fail(res,e) }
  })
  router.post('/work-reviews', async (req,res) => {
    try { const result = await runtime!.request(req.body); res.status(result.replayed ? 200 : 202).json({ schemaVersion: 1, ...result }) } catch(e) { fail(res,e,req) }
  })
  router.get('/work-reviews/:id', async (req,res) => {
    try { res.json({ schemaVersion: 1, review: await runtime!.get(String(req.params.id)) }) } catch(e) { fail(res,e) }
  })
  return router
}
