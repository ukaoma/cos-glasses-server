import { describe, expect, it } from 'vitest'
import { sessionTurnFromRecord } from './agent-session-turns.js'
import { fileReceipt, TURN_ATTACHMENTS_HEADING } from './turn-file-receipt.js'

const text = 'Review the photo\n\n' + TURN_ATTACHMENTS_HEADING + '\n- Photo "review.png" (image/png, 1 KB): "/private/sample.png"'
describe('session file receipts', () => {
  it('shows delivered filenames on the recorded user turn and omits the local path', () => {
    expect(sessionTurnFromRecord('codex', { type: 'response_item', payload: { type: 'message', role: 'user', content: text } }))
      .toEqual({ role: 'user', text: 'Review the photo', receivedFiles: ['review.png'] })
  })
  it('keeps quoted assistant text and malformed appendices out of the receipt', () => {
    expect(sessionTurnFromRecord('claude', { type: 'assistant', message: { content: text } })?.receivedFiles).toBeUndefined()
    expect(fileReceipt(text + '\nMore prose')).toBeNull()
  })
})
