// The node:http transport for Ollama's long streams (7.0.132). Runs against a throwaway HTTP server on 127.0.0.1
// that this test starts, never a live Ollama and never the network.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { streamingFetch } from './ollama-stream-fetch.js'
import { _setOllamaCatalogFetchForTests, ollamaStreamFetch } from './ollama-catalog.js'

const servers: Server[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  _setOllamaCatalogFetchForTests(null)
  await Promise.all(servers.splice(0).map(s => new Promise<void>(resolve => { s.closeAllConnections(); s.close(() => resolve()) })))
})

async function serve(handler: (req: IncomingMessage, res: ServerResponse) => void): Promise<string> {
  const server = createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', () => resolve()))
  servers.push(server)
  return `http://127.0.0.1:${(server.address() as { port: number }).port}`
}

async function readAll(response: Response): Promise<string> {
  return await response.text()
}

describe('streamingFetch', () => {
  it('sends the JSON body with its length and streams the answer line by line as it is written', async () => {
    let received = ''
    let contentLength = ''
    let writeNext!: (text: string) => void
    let end!: () => void
    const origin = await serve((req, res) => {
      contentLength = String(req.headers['content-length'])
      req.on('data', chunk => { received += chunk })
      req.on('end', () => {
        res.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
        writeNext = text => res.write(text)
        end = () => res.end()
        res.write('{"status":"pulling manifest"}\n')
      })
    })
    const body = JSON.stringify({ model: 'qwen4:latest', stream: true })
    const response = await streamingFetch(`${origin}/api/pull`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body })
    expect(response.status).toBe(200)
    expect(received).toBe(body)
    expect(contentLength).toBe(String(Buffer.byteLength(body)))
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    expect(decoder.decode((await reader.read()).value)).toBe('{"status":"pulling manifest"}\n')
    writeNext('{"status":"success"}\n')
    expect(decoder.decode((await reader.read()).value)).toBe('{"status":"success"}\n')
    end()
    expect((await reader.read()).done).toBe(true)
  })

  it('returns a redirect as its status and never follows it', async () => {
    let followed = 0
    const origin = await serve((req, res) => {
      if (req.url === '/elsewhere') {
        followed++
        res.end('{}')
        return
      }
      res.writeHead(302, { Location: '/elsewhere' })
      res.end()
    })
    const response = await streamingFetch(`${origin}/api/pull`, { method: 'POST', body: '{}' })
    expect(response.status).toBe(302)
    expect(response.ok).toBe(false)
    await readAll(response)
    expect(followed).toBe(0)
  })

  it('an abort mid-body tears the connection down', async () => {
    let serverSawClose = false
    const origin = await serve((_req, res) => {
      res.writeHead(200)
      res.write('{"status":"pulling a"}\n')
      res.on('close', () => { serverSawClose = true })
    })
    const controller = new AbortController()
    const response = await streamingFetch(`${origin}/api/pull`, { method: 'POST', body: '{}', signal: controller.signal })
    const reader = response.body!.getReader()
    await reader.read()
    controller.abort()
    await expect(reader.read()).rejects.toThrow()
    for (let i = 0; i < 100 && !serverSawClose; i++) await new Promise(resolve => setTimeout(resolve, 5))
    expect(serverSawClose).toBe(true)
  })

  it('refuses an already-aborted signal and a non-http URL', async () => {
    const controller = new AbortController()
    controller.abort()
    await expect(streamingFetch('http://127.0.0.1:1/api/pull', { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' })
    await expect(streamingFetch('file:///etc/hosts')).rejects.toThrow(/unsupported protocol/)
  })
})

describe('ollamaStreamFetch', () => {
  it('uses node:http, not fetch (no 300 s body timeout), unless a test replaced the Ollama fetch', async () => {
    const seen: IncomingMessage['headers'][] = []
    const origin = await serve((req, res) => { seen.push(req.headers); res.end('{"status":"success"}\n') })
    // Node's fetch (undici) always sends sec-fetch-mode and a "node" user agent; node:http sends neither.
    await (await fetch(`${origin}/probe`)).text()
    expect(seen[0]['sec-fetch-mode']).toBe('cors')
    const response = await ollamaStreamFetch(`${origin}/api/pull`, { method: 'POST', body: '{}' })
    expect(await response.text()).toBe('{"status":"success"}\n')
    expect(seen[1]['sec-fetch-mode']).toBeUndefined()
    expect(seen[1]['user-agent']).toBeUndefined()
    const seam = vi.fn(async () => new Response('seam'))
    _setOllamaCatalogFetchForTests(seam as unknown as typeof fetch)
    expect(await (await ollamaStreamFetch(`${origin}/api/pull`, { method: 'POST' })).text()).toBe('seam')
    expect(seam).toHaveBeenCalledTimes(1)
  })
})
