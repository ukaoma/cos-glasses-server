import { describe, expect, it } from 'vitest'
import { receivedMedia, turnAttachmentLine, type TurnAttachmentStore } from './session-turn-attachments.js'
import { withoutPreviews } from './session-files-setting.js'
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

it('resolves same-name photos in receipt order and rejects mismatched paths or missing uploads', () => {
  const ids = ['m_' + 'a'.repeat(24), 'm_' + 'b'.repeat(24)]
  const store: TurnAttachmentStore = {
    resolveUsable(id) {
      if (!ids.includes(id)) throw new Error('missing')
      return { record: { ref: { id, kind: 'user_photo', mime: 'image/png', label: 'same.png', bytes: 200, width: 1, height: 1, createdAt: '2026-11-27T00:00:00Z' } }, path: '/stored/' + id + '/file/same.png' }
    },
    associate: async () => {},
  }
  const videoId = 'm_' + 'c'.repeat(24)
  const resolvePhoto = store.resolveUsable
  store.resolveUsable = id => id !== videoId ? resolvePhoto(id) : {
    record: { ref: { id, kind: 'user_video', mime: 'video/mp4', label: 'demo.mp4', width: 100, height: 100, bytes: 1000, createdAt: '2026-11-27T00:00:00Z' } },
    path: '/stored/' + id + '/original.mp4',
  }
  ids.splice(1, 0, videoId)
  const lines = ids.map(id => { const { record, path } = store.resolveUsable(id); return turnAttachmentLine(record.ref, path) })
  const receipt = (rows: string[]) => fileReceipt('Review\n\n' + TURN_ATTACHMENTS_HEADING + '\n' + rows.join('\n'))!
  expect(receivedMedia(receipt(lines), store).map(p => p.kind)).toEqual(['photo', 'video', 'photo'])
  expect(receivedMedia(receipt(lines), store).map(p => p.mediaId)).toEqual(ids)
  expect(receivedMedia(receipt([lines[0].replace('/stored/', '/elsewhere/'), lines[1].replace(ids[1], 'm_' + 'd'.repeat(24))]), store)).toEqual([])
  expect(withoutPreviews([{ role: 'user', text: 'Review', receivedMedia: receivedMedia(receipt(lines), store) }]))
    .toEqual([{ role: 'user', text: 'Review', previewsOff: true }])
})
