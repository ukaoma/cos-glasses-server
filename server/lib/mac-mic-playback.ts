import type { WhisperWord } from './whisper-local.js'

/** A complete local sentence followed by speaker bleed from the same playback window.
 * Require the same words on both streams at the same times, with a pause before playback.
 * Preserve the ASR text whenever the two clocks or the sentence boundary are ambiguous. */
export function localSentenceBeforePlayback(text: string, mic: WhisperWord[] | undefined, playback: WhisperWord[] | undefined) {
  if (!mic || !playback || playback.length < 4 || mic.length < 6 || mic.length > 128) return null
  if (mic.map(w => w.word.trim()).join(' ') !== text.trim()) return null
  const token = (w: WhisperWord) => w.word.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '')
  const valid = (w: WhisperWord) => Number.isFinite(w.start) && Number.isFinite(w.end) && w.start >= 0 && w.end >= w.start
  if (!mic.every((w, i) => valid(w) && (i === 0 || w.start >= mic[i - 1].start))) return null
  for (let i = 2; i <= mic.length - 4; i++) {
    const end = mic[i - 1]
    if (!/[.!?]$/.test(end.word.trim()) || mic[i].start - end.end < 0.25 || playback[0].start < end.end) continue
    const tail = mic.slice(i)
    if (tail.length > playback.length) continue
    if (!tail.every((w, j) => valid(playback[j]) && token(w) && token(w) === token(playback[j]) &&
        Math.abs(w.start - playback[j].start) <= 0.35 && Math.abs(w.end - playback[j].end) <= 0.35)) continue
    return { text: mic.slice(0, i).map(w => w.word.trim()).join(' '), endSec: end.end }
  }
  return null
}
