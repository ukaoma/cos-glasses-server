import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { buildWebAssetTable } from '../lib/web-control-static.js'

const dir = fileURLToPath(new URL('.', import.meta.url))
const source = readFileSync(new URL('index.html', import.meta.url))
const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex').slice(0, 16)
const revision = (html: Buffer) =>
  /<meta name="cos-document-revision" content="([a-f0-9]{16})">/.exec(html.toString())?.[1]

describe('Control Web document revision', () => {
  it('identifies a markup-only update from the verified index bytes', () => {
    for (const raw of [source, Buffer.concat([source, Buffer.from('\n<!-- Updated page copy -->')])]) {
      const verified = new Map([['/index.html', raw]])
      const entry = buildWebAssetTable('/unused', '/control', verified).get('/index.html')!
      expect(revision(entry.body)).toBe(digest(raw))
      expect(entry.hash).toBe(digest(entry.body))
    }
  })
  it('uses the same revision when serving from disk', () => {
    expect(revision(buildWebAssetTable(dir).get('/index.html')!.body)).toBe(digest(source))
  })
})
