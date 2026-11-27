// Stream only a recognized raster image from a path returned by an attachment store.
import type { Response } from 'express'
import { open } from 'node:fs/promises'
import { constants } from 'node:fs'
import { pipeline } from 'node:stream/promises'
import { sniffImageType } from './agent-session-tool-images.js'
import { sniffOutputArtifactType } from './image-safety.js'

export async function sendAttachmentImage(path: string, res: Response): Promise<void> {
  res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "sandbox; default-src 'none'" })
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || !stat.size || stat.size > 64 * 1024 * 1024) { res.sendStatus(415); return }
    const header = Buffer.alloc(256)
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    const bytes = header.subarray(0, bytesRead)
    const mime = sniffImageType(bytes) ?? sniffOutputArtifactType(bytes)
    if (!mime) { res.sendStatus(415); return }
    res.type(mime).set('Content-Length', String(stat.size))
    await pipeline(handle.createReadStream({ start: 0, autoClose: false }), res)
  } finally { await handle.close() }
}
