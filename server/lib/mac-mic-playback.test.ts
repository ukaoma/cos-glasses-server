import { describe, expect, it } from 'vitest'
import { localSentenceBeforePlayback } from './mac-mic-playback.js'

const sentence = ['Mine', 'alone.']
const video = ['Here', 'is', 'the', 'broadcast']
const timed = (words: string[], offset: number) => words.map((word, i) => ({
  word, start: offset + i / 4, end: offset + (i + 1) / 4, probability: 1,
}))
const mic = [...timed(sentence, 0), ...timed(video, 2)]
const text = mic.map(w => w.word).join(' ')
describe('playback picked up by the desk microphone', () => {
  it('keeps the local sentence and excludes time-aligned playback', () => {
    expect(localSentenceBeforePlayback(text, mic, timed(video, 1.8))).toEqual({ text: 'Mine alone.', endSec: 0.5 })
  })
  it('preserves independent repetition, different words, corrections and missing clocks', () => {
    for (const system of [undefined, timed(video, 3), timed(['Here', 'was', 'the', 'broadcast'], 2), timed(video.slice(1), 2)]) {
      expect(localSentenceBeforePlayback(text, mic, system)).toBeNull()
    }
    expect(localSentenceBeforePlayback('Modified transcript', mic, timed(video, 2))).toBeNull()
    expect(localSentenceBeforePlayback(text, undefined, timed(video, 2))).toBeNull()
  })
})
