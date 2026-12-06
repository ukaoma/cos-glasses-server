// The pet routes on COS Control Web (6.99.22 to 6.99.25): manifest, sheets, still, preview and catalog,
// through the real router with a fake sips and a fake gallery download. Nothing here touches the Mac's pet.
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import express from 'express'
import fs from 'fs'
import os from 'os'
import path from 'path'
import zlib from 'zlib'
import type { Server } from 'http'
import { createWebControlRouter } from './web-control.js'
import { isPublicApiRequest } from '../lib/api-auth.js'

function strip(frames: number, fw: number, h: number): Buffer {
  const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0 }
  const crc = (b: Buffer) => { let c = 0xffffffff; for (const x of b) c = t[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
  const ch = (ty: string, d: Buffer) => { const l = Buffer.alloc(4); l.writeUInt32BE(d.length); const td = Buffer.concat([Buffer.from(ty), d]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([l, td, c]) }
  const w = frames * fw, ih = Buffer.alloc(13); ih.writeUInt32BE(w, 0); ih.writeUInt32BE(h, 4); ih[8] = 8; ih[9] = 2
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ch('IHDR', ih), ch('IDAT', zlib.deflateSync(Buffer.concat(Array.from({ length: h }, () => Buffer.alloc(1 + w * 3, 0x40))))), ch('IEND', Buffer.alloc(0))])
}
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.from([20, 0, 0, 0]), Buffer.from('WEBPVP8 '), Buffer.alloc(12)])

let root: string, support: string, resources: string, cache: string, server: Server, base: string
const sipsCalls: string[][] = []
let fetches = 0

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'pet routes '))
  support = path.join(root, 'Application Support', 'COS Control')
  resources = path.join(root, 'COS Control.app', 'Contents', 'Resources')
  cache = path.join(root, '.cos-glasses', 'data', 'web-pet') // a dot folder, as in production
  fs.mkdirSync(support, { recursive: true })
  fs.writeFileSync(path.join(support, 'idle.png'), strip(4, 10, 8))
  fs.writeFileSync(path.join(support, 'session-pet-states.json'), JSON.stringify({ poses: { idle: { file: 'idle.png', frames: 4, interval: 0.1 } } }))
  fs.writeFileSync(path.join(support, 'openpets-catalog.json'), JSON.stringify({ catalog: { pets: [{ id: 'halloween-bat', displayName: 'Bat', preview: 'https://openpets.dev/pets/bat/thumb.webp' }] } }))
  const nia = path.join(resources, 'BundledCharacters', 'jedi-nia-solari')
  fs.mkdirSync(nia, { recursive: true })
  fs.writeFileSync(path.join(nia, 'idle.png'), strip(2, 10, 8))
  fs.writeFileSync(path.join(nia, 'session-pet-states.json'), JSON.stringify({ poses: { idle: { file: 'idle.png', frames: 2 } } }))
  fs.mkdirSync(path.join(resources, 'StarterPet'), { recursive: true })
  fs.writeFileSync(path.join(resources, 'StarterPet', 'cloud-puff.webp'), WEBP)
  const app = express()
  app.use('/api', createWebControlRouter({
    apiToken: () => 'test-token', port: () => 0,
    petSupportDir: () => support, petResourcesDir: () => resources, petCacheDir: () => cache,
    // A stand-in for sips: writes a small PNG to the --out path and records the call.
    petRun: async (_cmd, args) => { sipsCalls.push(args); fs.writeFileSync(args[args.length - 1], strip(1, 4, 4)) },
    petFetch: async () => { fetches++; return new Response(new Uint8Array(WEBP)) },
  }))
  await new Promise<void>((r) => { server = app.listen(0, '127.0.0.1', () => r()) })
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api`
})
afterAll(() => { server?.close(); fs.rmSync(root, { recursive: true, force: true }) })

describe('pet routes', () => {
  it('are never public: every one sits behind the sign-in', () => {
    for (const p of ['/web-pet', '/web-pet/catalog', '/web-pet/still', '/web-pet/preview', '/web-pet/sheet/idle/0']) expect(isPublicApiRequest('GET', p), p).toBe(false)
  })

  it('the manifest follows ?pet=: the Mac pet and a shipped character are strips, Cloud Puff and the gallery are stills', async () => {
    const mac = await (await fetch(`${base}/web-pet`)).json()
    expect(mac).toMatchObject({ available: true, pet: 'mac', kind: 'strips' })
    expect(mac.poses.idle.chunks[0]).toMatch(/^\/api\/web-pet\/sheet\/idle\/0\?pet=mac&v=[0-9a-f]{16}$/)
    const nia = await (await fetch(`${base}/web-pet?pet=shipped:jedi-nia-solari`)).json()
    expect(nia).toMatchObject({ available: true, pet: 'shipped:jedi-nia-solari', kind: 'strips' })
    expect(nia.poses.idle.chunks[0]).toContain('pet=shipped%3Ajedi-nia-solari')
    const puff = await (await fetch(`${base}/web-pet?pet=shipped:cloud-puff`)).json()
    expect(puff).toMatchObject({ available: true, kind: 'still' })
    expect(puff.still).toMatch(/^\/api\/web-pet\/still\?pet=shipped%3Acloud-puff&v=/)
    const bat = await (await fetch(`${base}/web-pet?pet=gallery:halloween-bat`)).json()
    expect(bat).toMatchObject({ available: true, kind: 'still' })
    expect(await (await fetch(`${base}/web-pet?pet=gallery:not-in-catalog`)).json()).toMatchObject({ available: false })
  })

  it('refuses a malformed or repeated choice instead of guessing', async () => {
    expect((await fetch(`${base}/web-pet?pet=shipped:../../etc`)).status).toBe(400)
    expect((await fetch(`${base}/web-pet?pet=mac&pet=gallery:halloween-bat`)).status).toBe(400)
    expect((await fetch(`${base}/web-pet/sheet/idle/0?pet=shipped:..%2F..`)).status).toBe(404)
    expect((await fetch(`${base}/web-pet/sheet/nonsense/0`)).status).toBe(404)
    expect((await fetch(`${base}/web-pet/sheet/idle/9`)).status).toBe(404)
  })

  it('serves a sheet from the cache under a dot folder, immutable only for the current version', async () => {
    const mac = await (await fetch(`${base}/web-pet`)).json()
    const r = await fetch(`http://127.0.0.1:${new URL(base).port}${mac.poses.idle.chunks[0]}`)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toContain('image/png')
    expect(r.headers.get('cache-control')).toContain('immutable')
    expect((await fetch(`${base}/web-pet/sheet/idle/0?pet=mac&v=0000000000000000`)).headers.get('cache-control')).toBe('private, no-cache')
  })

  it('a shipped character animates from its own folder, never the Mac pet', async () => {
    sipsCalls.length = 0
    const nia = await (await fetch(`${base}/web-pet?pet=shipped:jedi-nia-solari`)).json()
    const r = await fetch(`http://127.0.0.1:${new URL(base).port}${nia.poses.idle.chunks[0]}`)
    expect(r.status).toBe(200)
    const resize = sipsCalls.find((c) => c[0] === '-z')!
    expect(resize[3]).toBe(path.join(resources, 'BundledCharacters', 'jedi-nia-solari', 'idle.png'))
    expect(fs.existsSync(path.join(cache, 'shipped-jedi-nia-solari'))).toBe(true)
  })

  it('still: a gallery picture is downloaded once, then served from the cache', async () => {
    fetches = 0
    for (let i = 0; i < 3; i++) {
      const r = await fetch(`${base}/web-pet/still?pet=gallery:halloween-bat&v=x`)
      expect(r.status).toBe(200)
      expect(r.headers.get('content-type')).toContain('image/webp')
    }
    expect(fetches).toBe(1)
    expect((await fetch(`${base}/web-pet/still?pet=mac`)).status).toBe(404) // the Mac pet is a strip, not a still
  })

  it('preview: an animated pet gets one first frame from sips, a still is itself', async () => {
    sipsCalls.length = 0
    const r = await fetch(`${base}/web-pet/preview?pet=shipped:jedi-nia-solari&v=x`)
    expect(r.status).toBe(200)
    expect(sipsCalls.some((c) => c[0] === '-z')).toBe(true)
    expect(sipsCalls.filter((c) => c[0] === '-c').every((c) => c[5] !== '0')).toBe(true) // never offset 0 (sips reads it as centre)
    expect((await fetch(`${base}/web-pet/preview?pet=shipped:cloud-puff&v=x`)).headers.get('content-type')).toContain('image/webp')
  })

  it('a shipped character gets a new preview link when its art on disk changes', async () => {
    const before = (await (await fetch(`${base}/web-pet/catalog`)).json()).shipped.find((p: { pet: string }) => p.pet === 'shipped:jedi-nia-solari').preview
    const map = path.join(resources, 'BundledCharacters', 'jedi-nia-solari', 'session-pet-states.json')
    const later = new Date(Date.now() + 60_000)
    fs.utimesSync(map, later, later)
    const after = (await (await fetch(`${base}/web-pet/catalog`)).json()).shipped.find((p: { pet: string }) => p.pet === 'shipped:jedi-nia-solari').preview
    expect(after).not.toBe(before)
  })

  it('catalog lists the Mac pet, shipped characters and the gallery, each with a preview link', async () => {
    const c = await (await fetch(`${base}/web-pet/catalog`)).json()
    expect(c.mac).toMatchObject({ available: true })
    expect(c.mac.preview).toMatch(/^\/api\/web-pet\/preview\?pet=mac&v=/)
    expect(c.shipped.map((p: { pet: string }) => p.pet)).toEqual(['shipped:jedi-nia-solari', 'shipped:cloud-puff'])
    expect(c.gallery.map((p: { pet: string }) => p.pet)).toEqual(['gallery:halloween-bat'])
  })
})

it('Same as my Mac follows its marked pack and exposes four Session 1 strips only', async () => {
  const pack = path.join(support, 'Session Pet Pack')
  fs.mkdirSync(pack)
  const marker = path.join(pack, '.cos-sprite-pack-v1')
  const variants = Array.from('abcd', letter => ({ id: 'working-' + letter, file: `windu-crossstep-final-working-${letter}-1x-1.png`, bodyFile: 'tail.png', entryFile: 'clear.png' }))
  try {
    for (const v of variants) fs.writeFileSync(path.join(pack, v.file), strip(177, 8, 8))
    fs.writeFileSync(path.join(pack, 'duel.png'), strip(148, 8, 8))
    const row = { frames: 177, interval: 0.016, file: variants[0].file, rotation: { version: 1, handoffFrame: 164, variants } }
    fs.writeFileSync(path.join(pack, 'session-pet-states.json'), JSON.stringify({ poses: { working: row, duel: { frames: 148, interval: 0.02, file: 'duel.png' } } }))
    const manifest = async () => (await fetch(base + '/web-pet?pet=mac')).json()
    fs.writeFileSync(marker, 'incorrect')
    expect((await manifest()).poses.working).toBeUndefined()
    fs.writeFileSync(marker, '.cos-sprite-pack-v1')
    const { working, duel } = (await manifest()).poses
    expect(working).toMatchObject({ frames: 177, interval: 0.016 })
    expect(duel).toMatchObject({ frames: 148, interval: 0.02 })
    expect(duel.opponents).toBeUndefined()
    expect(working.opponents).toHaveLength(4)
    for (const urls of working.opponents) {
      const response = await fetch(base + urls[0].slice(4))
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toContain('immutable')
    }
    expect((await fetch(base + '/web-pet/sheet/duel/0?variant=1')).status).toBe(404)
    fs.unlinkSync(path.join(pack, variants[2].file))
    expect((await manifest()).poses.working.opponents).toBeUndefined()
  } finally { fs.rmSync(pack, { recursive: true, force: true }) }
})

// 7.0.125: the rotation gate reads the pack's own manifest. 7.0.124 matched the 0.5.450 cross-step's file names, 177 frames and
// handoff 164, so Control 0.5.452's polished cross-step (142 frames, handoff 131, new names) played cast A only on Today.
it('rotates any Session 1 pack whose casts share one tail, and no pack whose casts carry their own', async () => {
  const pack = path.join(support, 'Session Pet Pack')
  fs.mkdirSync(pack)
  try {
    fs.writeFileSync(path.join(pack, '.cos-sprite-pack-v1'), '.cos-sprite-pack-v1')
    const variants = Array.from('abcd', letter => ({ id: 'working-' + letter, file: `windu-crossstep-polish-working-${letter}-1x-1.png`,
      bodyFile: 'windu-crossstep-polish-patrol-handoff-1x-1.png', entryFile: 'windu-crossstep-polish-clear-1x-1.png' }))
    for (const v of variants) fs.writeFileSync(path.join(pack, v.file), strip(142, 8, 8))
    const write = (row: object) => fs.writeFileSync(path.join(pack, 'session-pet-states.json'), JSON.stringify({ poses: { working: row } }))
    const manifest = async () => (await fetch(base + '/web-pet?pet=mac')).json()
    const polished = { frames: 142, interval: 0.02, file: variants[0].file, rotation: { version: 1, handoffFrame: 131, variants } }
    write(polished)
    const { working } = (await manifest()).poses
    expect(working).toMatchObject({ frames: 142, interval: 0.02 })
    expect(working.opponents).toHaveLength(4)
    for (const urls of working.opponents.slice(1)) expect((await fetch(base + urls[0].slice(4))).status).toBe(200)
    // Casts with their own body layers end differently: swapping whole strips would cut a different tail in.
    write({ ...polished, rotation: { ...polished.rotation, variants: variants.map(v => ({ ...v, bodyFile: v.id + '-body.png' })) } })
    expect((await manifest()).poses.working.opponents).toBeUndefined()
    write({ ...polished, rotation: { ...polished.rotation, variants: variants.map(v => ({ ...v, entryFile: v.id + '-entry.png' })) } })
    expect((await manifest()).poses.working.opponents).toBeUndefined()
    write({ ...polished, rotation: { ...polished.rotation, handoffFrame: 143 } })
    expect((await manifest()).poses.working.opponents).toBeUndefined()
    write({ ...polished, rotation: { ...polished.rotation, version: 2 } })
    expect((await manifest()).poses.working.opponents).toBeUndefined()
    write({ ...polished, rotation: { ...polished.rotation, variants: [...variants, { ...variants[0], id: 'working-e' }] } })
    expect((await manifest()).poses.working.opponents).toBeUndefined()
    write({ ...polished, rotation: { ...polished.rotation, variants: [{ ...variants[0], file: '../outside.png' }, ...variants.slice(1)] } })
    expect((await manifest()).poses.working.opponents).toBeUndefined()
    write(polished)
    expect((await manifest()).poses.working.opponents).toHaveLength(4)
  } finally { fs.rmSync(pack, { recursive: true, force: true }) }
})
