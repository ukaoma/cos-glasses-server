// Recommended local models and their download (server 7.0.132, spec 2026-12-08 "Local model updates in COS").
//
//   GET    /api/ollama/library  what is recommended for this Mac, what is installed, what COS uses, the running job
//   POST   /api/ollama/pull     { tag } starts one download: 202 { ok, pull }, or a refusal { ok:false, code, message }
//   GET    /api/ollama/pull     { pull } (a finished job stays visible for an hour)
//   DELETE /api/ollama/pull     cancels the running job: { ok, pull }
//
// Authenticated by the global /api token gate (X-Cos-Token, or a signed-in Control Web cookie), like its neighbours.
// Ollama is reached only on loopback, through resolveOllamaOrigin. Nothing here downloads without a POST.

import { Router } from 'express'
import { buildOllamaLibrary } from '../lib/local-models.js'
import { cancelOllamaPull, getOllamaPullJob, startOllamaPull } from '../lib/ollama-pull.js'

export function createOllamaLibraryRouter(): Router {
  const router = Router()
  router.use('/ollama', (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store')
    next()
  })
  router.get('/ollama/library', async (_req, res) => {
    try {
      res.json(await buildOllamaLibrary(getOllamaPullJob))
    } catch (error: any) {
      console.warn(`[ollama-pull] library read failed: ${String(error?.name ?? 'error').slice(0, 40)}`)
      res.status(503).json({ ok: false, code: 'ollama.library_unavailable', message: 'COS could not read the model list. Try again.' })
    }
  })
  router.get('/ollama/pull', (_req, res) => {
    res.json({ pull: getOllamaPullJob() })
  })
  router.post('/ollama/pull', async (req, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {}
    let result: Awaited<ReturnType<typeof startOllamaPull>>
    try {
      result = await startOllamaPull(body.tag)
    } catch (error: any) {
      console.warn(`[ollama-pull] start failed: ${String(error?.name ?? 'error').slice(0, 40)}`)
      return void res.status(503).json({ ok: false, code: 'ollama.pull_unavailable', message: 'COS could not start the download. Try again.' })
    }
    if (result.ok) return void res.status(202).json(result)
    const { status, ...reply } = result
    res.status(status).json(reply)
  })
  router.delete('/ollama/pull', (_req, res) => {
    res.json(cancelOllamaPull())
  })
  return router
}
