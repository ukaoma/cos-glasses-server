// A fetch-shaped request over node:http for Ollama's long streams (POST /api/pull).
//
// Node's built-in fetch is undici with a 300 s bodyTimeout: a pull that goes quiet for five minutes (Ollama checking
// the sha256 of a 37 GB blob on a slow disk) dies as "terminated". `undici` is not a dependency of this package, so
// its Agent cannot be imported to lift that timeout; node:http has no body timeout at all, and is what this repo
// already uses for its own loopback requests (thread-turn-queue-deliver.ts). The pull keeps its own idle watchdog
// (ollama-pull.ts), so a stream that really stops still ends.
//
// Redirects are never followed: a 3xx comes back as that status, for the caller to refuse.

import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { Readable } from 'node:stream'

function abortError(): Error {
  return Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })
}

function headerRecord(headers: HeadersInit | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  if (!headers) return out
  new Headers(headers).forEach((value, key) => { out[key] = value })
  return out
}

export function streamingFetch(url: string, init: RequestInit = {}): Promise<Response> {
  return new Promise((resolve, reject) => {
    const target = new URL(url)
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      reject(new TypeError(`unsupported protocol ${target.protocol}`))
      return
    }
    const signal = init.signal ?? undefined
    if (signal?.aborted) {
      reject(abortError())
      return
    }
    const body = init.body === undefined || init.body === null ? undefined : String(init.body)
    const headers = headerRecord(init.headers)
    if (body !== undefined) headers['content-length'] = String(Buffer.byteLength(body))
    const send = target.protocol === 'https:' ? httpsRequest : httpRequest
    // Destroying the request destroys its socket, so the body stream errors too (mutation-checked 2026-12-08: a
    // second destroy on the response changed nothing).
    const onAbort = () => request.destroy(abortError())
    const request = send(target, { method: init.method ?? 'GET', headers }, (res: IncomingMessage) => {
      const status = res.statusCode ?? 0
      const replyHeaders = new Headers()
      for (const [key, value] of Object.entries(res.headers)) {
        if (value !== undefined) replyHeaders.set(key, Array.isArray(value) ? value.join(', ') : String(value))
      }
      const stream = status === 204 || status === 304 ? null : Readable.toWeb(res) as ReadableStream<Uint8Array>
      // Response only takes 200 to 599; anything else is a broken answer, reported as 502.
      resolve(new Response(stream, { status: status >= 200 && status <= 599 ? status : 502, headers: replyHeaders }))
    })
    signal?.addEventListener('abort', onAbort, { once: true })
    request.on('error', error => {
      signal?.removeEventListener('abort', onAbort)
      reject(error)
    })
    // The request closes only after its response body has closed (mutation-checked 2026-12-08), so a cancel
    // mid-download still finds the listener.
    request.on('close', () => signal?.removeEventListener('abort', onAbort))
    if (body !== undefined) request.write(body)
    request.end()
  })
}
