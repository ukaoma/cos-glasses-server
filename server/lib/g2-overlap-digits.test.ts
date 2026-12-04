import { createHash } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import { recoverOverlapDigits, type DigitSource } from './g2-overlap-digits.js'
import { verifyMacMicOwner } from './mac-mic-owner.js'
import { decodeUnpromptedLocal } from './whisper-local.js'

vi.mock('./mac-mic-owner.js', () => ({ verifyMacMicOwner: vi.fn() }))
vi.mock('./whisper-local.js', () => ({ decodeUnpromptedLocal: vi.fn() }))
const wav = Buffer.alloc(44 + 16000 * 2 * 6)
wav.write('RIFF'); wav.writeUInt32LE(wav.length-8,4); wav.write('WAVEfmt ',8); wav.writeUInt32LE(16,16)
wav.writeUInt16LE(1,20); wav.writeUInt16LE(1,22); wav.writeUInt32LE(16000,24); wav.writeUInt16LE(16,34)
wav.write('data',36); wav.writeUInt32LE(wav.length-44,40); wav.fill(8,44)
const source: DigitSource = { canonical: true, speakerPolicy:'standard', speaker:'Ext', text:'remote discussion',
  elapsed:6000, diarizer:{tracks:2}, audioSha256:createHash('sha256').update(wav).digest('hex') }
beforeEach(() => { vi.resetAllMocks(); vi.mocked(verifyMacMicOwner).mockResolvedValue('Example Person') })
it('retains only the digits corroborated by both decodes', async () => {
  vi.mocked(decodeUnpromptedLocal).mockResolvedValueOnce('Okay, five six zero nine.').mockResolvedValueOnce('5609.')
  expect(await recoverOverlapDigits(source,wav)).toMatchObject({digits:'5609', speaker:'Example Person', audioSha256:source.audioSha256})
})
it('requires enrollment, matching audio and an eligible chunk', async () => {
  vi.mocked(verifyMacMicOwner).mockResolvedValue(null)
  for (const changes of [{}, {speakerPolicy:'anonymous'}, {audioSha256:'0'.repeat(64)}, {segments:[{speaker:'Other Person'}]}])
    expect(await recoverOverlapDigits({...source,...changes},wav)).toBeUndefined()
  expect(verifyMacMicOwner).toHaveBeenCalledTimes(1)
  expect(decodeUnpromptedLocal).not.toHaveBeenCalled()
})
it('rejects duplicate or inconsistent digits', async () => {
  vi.mocked(decodeUnpromptedLocal).mockResolvedValueOnce('65091').mockResolvedValueOnce('65019')
  expect(await recoverOverlapDigits(source,wav)).toBeUndefined()
  vi.mocked(decodeUnpromptedLocal).mockResolvedValue('65091')
  expect(await recoverOverlapDigits({...source,text:'six five zero nine one'},wav)).toBeUndefined()
})

it('retries a transient decode once without changing the enrolled identity or the two corroborating decodes', async () => {
  vi.mocked(decodeUnpromptedLocal).mockRejectedValueOnce(new DOMException('Too slow', 'TimeoutError'))
    .mockResolvedValueOnce('seven three zero four').mockResolvedValueOnce('7304')
  expect(await recoverOverlapDigits(source,wav)).toMatchObject({digits:'7304',speaker:'Example Person'})
  expect(verifyMacMicOwner).toHaveBeenCalledTimes(1)
  expect(decodeUnpromptedLocal).toHaveBeenCalledTimes(3)
})

it('records a deferred check when both attempts time out; a disagreement remains unverified', async () => {
  const unavailable = vi.fn()
  vi.mocked(decodeUnpromptedLocal).mockRejectedValue(new DOMException('Too slow', 'TimeoutError'))
  expect(await recoverOverlapDigits(source,wav,unavailable)).toBeUndefined()
  expect(decodeUnpromptedLocal).toHaveBeenCalledTimes(2)
  expect(unavailable).toHaveBeenCalledWith('decoder_timeout')
  unavailable.mockClear()
  vi.mocked(decodeUnpromptedLocal).mockResolvedValueOnce('7395').mockResolvedValueOnce('7399')
  expect(await recoverOverlapDigits(source,wav,unavailable)).toBeUndefined()
  expect(unavailable).not.toHaveBeenCalled()
})
