// A second, local decode can hear the foreground speaker during overlapping playback.
// Preserve the other transcript. Only report a number confirmed by both decodes and enrollment.
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { verifyMacMicOwner, type OwnerVerifierUnavailable } from './mac-mic-owner.js'

export type VerifiedDigits = { speaker: string; digits: string; startMs: number; audioSha256: string }
export type DigitRecoveryState = 'pending' | 'checked'
type Unavailable = OwnerVerifierUnavailable | 'decoder_timeout' | 'decoder_unavailable'
export type DigitSource = {
  speaker: string; text: string; speakerPolicy?: string; audioSha256?: string; elapsed: number
  canonical?: boolean; diarizer?: { tracks?: number }; segments?: { speaker?: string }[]
  digitRecovery?: DigitRecoveryState
  verifiedDigits?: VerifiedDigits
}

const numbers = ['zero','one','two','three','four','five','six','seven','eight','nine']
export function digitStrings(text: string): string[] {
  const tokens = text.toLowerCase().match(/[a-z]+|[0-9]+|[^\s]/g) ?? []
  const groups: string[] = []
  let sequence = ''
  for (const token of tokens) {
    const word = numbers.indexOf(token)
    if (word >= 0) sequence += word
    else if (/^\d+$/.test(token)) sequence += token
    else if (token !== ',' && token !== '-') { if (sequence) groups.push(sequence); sequence = '' }
  }
  if (sequence) groups.push(sequence)
  return groups
}

export function eligibleDigitSource(c: DigitSource): boolean {
  return c.canonical === true && c.speakerPolicy === 'standard' && c.speaker === 'Ext' &&
    (c.diarizer?.tracks ?? 0) > 1 && (c.segments ?? []).every(s => !s.speaker || s.speaker === 'Ext') &&
    typeof c.audioSha256 === 'string' && /^[a-f0-9]{64}$/.test(c.audioSha256)
}

function dominantWindow(wav: Buffer): { audio: Buffer; startMs: number } | null {
  const frame = 800 // 50 ms at 16 kHz
  const window = 70 // 3.5 s gives the enrolled verifier a complete speech window
  const samples = (wav.length - 44) / 2
  if (samples < window * frame || samples > 12 * 16000 || wav.toString('ascii',0,4) !== 'RIFF' ||
      wav.toString('ascii',8,16) !== 'WAVEfmt ' || wav.readUInt32LE(16) !== 16 ||
      wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16000 ||
      wav.readUInt16LE(34) !== 16 || wav.toString('ascii',36,40) !== 'data' ||
      wav.readUInt32LE(40) !== samples * 2 || !Number.isInteger(samples)) return null
  const energies: number[] = []
  let best = 0, highest = 0, sum = 0
  for (let start = 0; start + frame <= samples; start += frame) {
    let energy = 0
    for (let i = start; i < start + frame; i++) energy += wav.readInt16LE(44 + 2*i) ** 2
    energies.push(energy); sum += energy
    if (energies.length > window) sum -= energies[energies.length-window-1]
    if (energies.length >= window && sum > highest) { highest = sum; best = energies.length-window }
  }
  if (!highest) return null
  const offset = 44 + 2 * frame * best
  const audio = Buffer.concat([wav.subarray(0,44), wav.subarray(offset, offset + 2 * frame * window)])
  audio.writeUInt32LE(audio.length-8,4); audio.writeUInt32LE(audio.length-44,40)
  return { audio, startMs: best * 50 }
}

function temporaryFailure(error: unknown): Unavailable | undefined {
  if (!(error instanceof Error)) return
  if (error.message === 'verifier_busy' || error.message === 'verifier_timeout') return error.message
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'decoder_timeout'
  if ((error instanceof TypeError && error.message === 'fetch failed') || /^whisper-server (?:429|5\d\d):/.test(error.message)) return 'decoder_unavailable'
}

/** A single retry is shared by the verifier and both independently decoded windows. */
export async function recoverOverlapDigits(c: DigitSource, wav: Buffer, unavailable?: (reason: Unavailable) => void): Promise<VerifiedDigits | undefined> {
  if (!eligibleDigitSource(c) || createHash('sha256').update(wav).digest('hex') !== c.audioSha256) return
  const span = dominantWindow(wav)
  if (!span) return
  let retried = false
  async function read<T>(operation: () => Promise<T>): Promise<T> {
    try { return await operation() } catch (error) {
      if (retried || !temporaryFailure(error)) throw error
      retried = true
      await delay(120)
      return operation()
    }
  }
  try {
    const speaker = await read(async () => {
      let reason: OwnerVerifierUnavailable | undefined
      const name = await verifyMacMicOwner(span.audio, null, value => { reason = value })
      if (reason) throw new Error(reason)
      return name
    })
    if (!speaker) return
    const { decodeUnpromptedLocal } = await import('./whisper-local.js')
    const candidates = digitStrings(await read(() => decodeUnpromptedLocal(span.audio))).filter(v => /^\d{4,12}$/.test(v))
    if (candidates.length !== 1 || digitStrings(c.text).includes(candidates[0])) return
    const full = digitStrings(await read(() => decodeUnpromptedLocal(wav))).filter(v => /^\d{4,12}$/.test(v))
    if (full.length !== 1 || full[0] !== candidates[0]) return
    return { speaker, digits: full[0], startMs: span.startMs, audioSha256: c.audioSha256! }
  } catch (error) {
    const reason = temporaryFailure(error)
    if (reason) unavailable?.(reason)
  }
}
