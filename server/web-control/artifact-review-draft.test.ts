import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const src = readFileSync(new URL('./app.js', import.meta.url), 'utf8')
const code = src.slice(src.indexOf('    artifactReviewDraft: function'), src.indexOf('    phoneOffer: paintWebKeyOffer'))
function fixture() {
  const scope = { provider: 'codex', id: 'one' }
  const state = { pane: 'sessions', reading: { ...scope } }
  const turn = { isConnected: true }
  const opener = { closest: () => turn }
  const input = { value: 'Existing draft', disabled: false, readOnly: false, maxLength: -1, dispatchEvent: vi.fn() }
  const turns = { contains: (el: unknown) => el === opener }
  const deps = { state, $: (key: string) => key === 'session-input' ? input : turns,
    replyResultCardsOn: () => true, sxDockHeight: () => 'focus', sxDockClick: vi.fn() }
  const open = new Function('d', 'with(d){return ({' + code + '}).artifactReviewDraft;}')(deps)
  return { scope, state, turn, opener, input, deps, open }
}
describe('session artifact review', () => {
  it('adds feedback to the existing draft and triggers ordinary input handling exactly once', () => {
    const { scope, opener, input, deps, open } = fixture()
    expect(open(scope, opener).add('demo.html', 'Move the button.')).toBe(true)
    expect(input.value).toBe('Existing draft\n\nReview of demo.html: Move the button.')
    expect(input.dispatchEvent).toHaveBeenCalledTimes(1)
    expect(input.dispatchEvent.mock.calls[0][0].type).toBe('input')
    expect(deps.sxDockClick).toHaveBeenCalledWith('dock-focus')
  })
  it('requires the experimental setting and the originating session turn, including at handoff', () => {
    const { scope, state, turn, opener, input, deps, open } = fixture()
    const review = open(scope, opener)
    expect(open({ ...scope, id: 'another' }, opener)).toBeNull()
    expect(open(scope, {})).toBeNull()
    deps.replyResultCardsOn = () => false
    expect(open(scope, opener)).toBeNull()
    expect(review.add('f', 'x')).toBe(false)
    deps.replyResultCardsOn = () => true
    turn.isConnected = false
    expect(review.add('f', 'x')).toBe(false)
    turn.isConnected = true
    state.reading = { ...scope }
    expect(review.add('f', 'x')).toBe(false)
    expect(input.value).toBe('Existing draft')
  })
  it('keeps notes out of a disabled composer or a draft that would overflow', () => {
    const { scope, opener, input, open } = fixture()
    const review = open(scope, opener)
    input.readOnly = true
    expect(review.add('f', 'x')).toBe(false)
    input.readOnly = false
    input.maxLength = 14
    expect(review.add('f', 'x')).toBe(false)
    expect(input.dispatchEvent).not.toHaveBeenCalled()
  })
})
