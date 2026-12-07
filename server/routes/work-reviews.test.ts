import express from 'express'
import { afterEach, expect, it } from 'vitest'
import type { Server } from 'node:http'
import { createWorkReviewsRouter } from './work-reviews.js'
import type { WorkReviewRuntime } from '../lib/work-review-runtime.js'
const servers: Server[]=[]
afterEach(async()=>{await Promise.all(servers.splice(0).map(s=>new Promise<void>(r=>s.close(()=>r()))))})
async function start(runtime:WorkReviewRuntime|null){
 const app=express();app.use(express.json());app.use('/api',(req,res,next)=>{if(req.header('X-COS-Token')!=='disposable-token')return res.sendStatus(401);next()});app.use('/api',createWorkReviewsRouter(runtime));app.get('/api/base-health',(_req,res)=>res.json({ok:true}))
 const server=await new Promise<Server>(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s))});servers.push(server)
 return `http://127.0.0.1:${(server.address() as {port:number}).port}/api/work-reviews`
}
it('auth boundary rejects anonymous reads/writes and disabled service never claims readiness',async()=>{
 const base=await start(null);expect((await fetch(base)).status).toBe(401)
 expect((await fetch(base,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status).toBe(401)
 const response=await fetch(base,{headers:{'X-COS-Token':'disposable-token'}})
 expect(response.status).toBe(404);expect((await response.json()).error.code).toBe('work_reviews_disabled')
 expect((await fetch(base.replace('/work-reviews','/base-health'),{headers:{'X-COS-Token':'disposable-token'}})).status).toBe(200)
})
it('projects manual-only capabilities and distinguishes created from repeated review',async()=>{
 let calls=0
 const runtime={capabilities:async()=>({manualReview:true,automaticAfterSync:false,reviewModels:[]}),list:async()=>[],request:async()=>({review:{id:'wr_test'},replayed:calls++>0}),get:async()=>({id:'wr_test'})} as unknown as WorkReviewRuntime
 const base=await start(runtime);const headers={'X-COS-Token':'disposable-token','content-type':'application/json'}
 const snapshot=await(await fetch(base,{headers})).json();expect(snapshot.capabilities.automaticAfterSync).toBe(false)
 expect((await fetch(base,{method:'POST',headers,body:'{}'})).status).toBe(202)
 expect((await fetch(base,{method:'POST',headers,body:'{}'})).status).toBe(200)
 expect((await(await fetch(base+'/wr_test',{headers})).json()).review.id).toBe('wr_test')
})

// 7.0.131: Chelsie saw "Meeting review was refused (HTTP 409)" with no way to tell which refusal it was. Each refusal is
// now logged with its code and the descriptor (ids, never meeting text) and answered with words and what to do next.
it('logs every refusal with its code and descriptor, never meeting text, and says what to do', async () => {
 const { WorkReviewError } = await import('../lib/work-review-store.js')
 const { vi } = await import('vitest')
 const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
 let next: unknown
 const runtime = { capabilities: async () => ({}), list: async () => [], get: async () => ({}), request: async () => { throw next } } as unknown as WorkReviewRuntime
 const base = await start(runtime); const headers = { 'X-COS-Token': 'disposable-token', 'content-type': 'application/json' }
 const body = JSON.stringify({ meeting: { domain: 'personal', month: '2026-12', filename: '2026-12-07_Pricing sync.md', recordId: 'standalone:mac_1' }, model: 'opus', transcript: 'SECRET MEETING TEXT' })
 const cases: Array<[unknown, number, string, Record<string, unknown>]> = [
  [new WorkReviewError('meeting_identity_changed', 409, { sentRecordId: 'standalone:mac_1', resolvedRecordId: 'standalone:personal:2026-12:x.md' }), 409, 'Refresh Work', {}],
  [new WorkReviewError('review_model_unavailable', 409, { model: 'opus', availableModels: 'sonnet' }, { availableModels: [{ id: 'sonnet', title: 'Claude sonnet' }] }), 409, 'Choose another model', { availableModels: [{ id: 'sonnet', title: 'Claude sonnet' }] }],
  [new WorkReviewError('review_model_conflict_use_existing', 409, { existingReviewId: 'wr_1' }, { existingReviewId: 'wr_1', existingModel: 'sonnet' }), 409, 'Open that review', { existingReviewId: 'wr_1' }],
  [new Error('disk on fire'), 503, 'Try again', {}],
 ]
 try {
  for (const [error, status, words, extra] of cases) {
   next = error; warn.mockClear()
   const r = await fetch(base, { method: 'POST', headers, body }); const json = await r.json()
   expect(r.status).toBe(status); expect(json.error.message).toContain(words); expect(json.error).toMatchObject(extra)
   expect(json.error.code).toBe(error instanceof WorkReviewError ? error.code : 'work_reviews_unavailable')
   expect(warn).toHaveBeenCalledTimes(1); const line = String(warn.mock.calls[0]![0])
   expect(line).toMatch(new RegExp(`^\\[work-reviews\\] refused POST code=${json.error.code} status=${status} meeting=personal/2026-12/2026-12-07_Pricing_sync\\.md record=standalone:mac_1 model=opus`))
   expect(line).not.toContain('SECRET'); expect(line).not.toContain('disk on fire')
  }
  expect(String(warn.mock.calls[0]![0])).toContain('error=Error')
  next = cases[0]![0]; warn.mockClear(); await fetch(base, { method: 'POST', headers, body })
  expect(String(warn.mock.calls[0]![0])).toContain('sentRecordId=standalone:mac_1 resolvedRecordId=standalone:personal:2026-12:x.md')
 } finally { warn.mockRestore() }
})
