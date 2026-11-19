import { readFileSync } from 'node:fs'
import { describe, expect, it, vi } from 'vitest'

const app = readFileSync(new URL('./app.js', import.meta.url), 'utf8')
function region(start: string, end: string) {
  const a = app.indexOf('  function ' + start + '('), b = app.indexOf(end, a)
  if (a < 0 || b < a) throw Error('Missing ' + start)
  return app.slice(a, b)
}
const renderer = region('validTurnChecklist', '  function replyLabel(')
const actions = region('mergeChecklistTurn', '  // ── Ask COS')
const checklist = {
  id: 'cl_' + 'a'.repeat(64), revision: 0, startLine: 1, endLine: 3,
  items: [
    { id: 'i_' + 'a'.repeat(16), label: 'Review <markup>', checked: false },
    { id: 'i_' + 'b'.repeat(16), label: 'Fold the phone', checked: true },
  ],
}
const answer = { role: 'assistant', text: 'Before\n- [ ] Review <markup>\n- [x] Fold the phone\nAfter', checklist }
function setup() {
  let enabled = true
  const turn = structuredClone(answer)
  const reader = { provider: 'claude', id: 'session1', turns: [turn] }
  const state = { reading: reader }
  const status = { textContent: '' }, count = { textContent: '' }, attrs = new Map([['data-checklist', checklist.id]])
  const draft = { value: 'My earlier draft.', disabled: false, dispatchEvent: vi.fn(), focus: vi.fn() }
  const field = {
    disabled: false, getAttribute: (s: string) => attrs.get(s),
    setAttribute: (s: string, val: string) => attrs.set(s, val), removeAttribute: (s: string) => attrs.delete(s),
    hasAttribute: (s: string) => attrs.has(s),
    querySelector: (s: string) => s === '[data-checklist-count]' ? count : status,
    querySelectorAll: () => inputs,
  }
  const inputs = turn.checklist.items.map(item => ({
    checked: item.checked, getAttribute: () => item.id, closest: () => field,
  }))
  const box = { contains: (entry: unknown) => entry === field, querySelector: () => field }
  let dock = 'focus'
  const apiAnswer = vi.fn(), refreshTurns = vi.fn(), sessionStatus = vi.fn()
  const sxDockClick = vi.fn(() => { dock = dock === 'focus' ? 'middle' : 'focus' })
  const deps = {
    state, $: (key: string) => key === 'session-turns' ? box : draft, sxMd: (s: string) => '<p>' + s + '</p>',
    esc: (s: string) => s.replace(/</g, '&lt;').replace(/>/g, '&gt;'),
    replyResultCardsOn: () => enabled, sessionPath: (p: string, id: string, suffix: string) => p + '/' + id + suffix,
    apiAnswer, refreshTurns, sessionStatus, sxDockHeight: () => dock, sxDockClick,
  }
  const ui = new Function('deps', 'with(deps){' + renderer + actions +
    'return {checklistMarkdown,toggleChecklistItem,shareChecklist,mergeChecklistTurn};}')(deps)
  return { turn, state, inputs, ui, draft, count, field, status, apiAnswer, refreshTurns, sessionStatus, sxDockClick,
    off: () => { enabled = false } }
}
function saved() {
  const changed = structuredClone(checklist)
  changed.revision = 1
  changed.items[0].checked = true
  return changed
}

describe('experimental session checklists', () => {
  it('keeps surrounding prose, escapes labels and replaces only the assistant’s matching task lines', () => {
    const h = setup()
    const html = h.ui.checklistMarkdown(answer, answer.text)
    expect(html).toContain('<p>Before</p><fieldset')
    expect(html).toContain('Review &lt;markup&gt;')
    expect(html).not.toContain('- [ ]')
    expect(html).toContain('1 of 2 done')
    expect(html).toContain('</fieldset><p>After</p>')
    const wrong = { ...answer, text: 'Different reply' }
    expect(h.ui.checklistMarkdown(wrong, wrong.text)).toBe('<p>Different reply</p>')
    expect(h.ui.checklistMarkdown({ ...answer, role: 'user' }, 'original')).toBe('<p>original</p>')
    h.off()
    expect(h.ui.checklistMarkdown(answer, answer.text)).toBe('<p>' + answer.text + '</p>')
    h.inputs[0].checked = true
    h.ui.toggleChecklistItem(h.inputs[0])
    expect(h.inputs[0].checked).toBe(false)
    expect(h.apiAnswer).not.toHaveBeenCalled()
  })
  it('saves just the new state at the expected revision and ignores a second tap while pending', async () => {
    const h = setup()
    let ack!: (data: unknown) => void
    h.apiAnswer.mockReturnValue(new Promise(resolve => { ack = resolve }))
    h.inputs[0].checked = true
    const req = h.ui.toggleChecklistItem(h.inputs[0])
    h.inputs[0].checked = false
    h.ui.toggleChecklistItem(h.inputs[0])
    h.ui.shareChecklist(h.inputs[0])
    expect(h.inputs[0].checked).toBe(true)
    expect(h.draft.value).toBe('My earlier draft.')
    expect(h.apiAnswer).toHaveBeenCalledTimes(1)
    expect(h.apiAnswer).toHaveBeenCalledWith('claude/session1/checklists/' + checklist.id,
      expect.objectContaining({ method: 'POST', body: { itemId: checklist.items[0].id, checked: true, expectedRevision: 0 } }))
    ack({ status: 200, body: { checklist: saved() } })
    await req
    expect(h.count.textContent).toBe('2 of 2 done')
    expect(h.status.textContent).toBe('Saved.')
    const stale = structuredClone(answer)
    h.ui.mergeChecklistTurn({ querySelector: () => h.field }, h.turn, stale)
    expect(stale.checklist.revision).toBe(1)
    expect(h.inputs[0].checked).toBe(true)
  })
  it('restores unconfirmed writes, reflects conflicts and disables an expired card', async () => {
    const h = setup()
    h.apiAnswer.mockRejectedValueOnce(Error('timeout'))
    h.inputs[0].checked = true
    await h.ui.toggleChecklistItem(h.inputs[0])
    expect(h.inputs[0].checked).toBe(false)
    expect(h.refreshTurns).toHaveBeenCalledWith('claude', 'session1')
    h.apiAnswer.mockResolvedValueOnce({ status: 409, body: { checklist: saved() } })
    h.inputs[1].checked = false
    await h.ui.toggleChecklistItem(h.inputs[1])
    expect(h.inputs.map(el => el.checked)).toEqual([true, true])
    expect(h.status.textContent).toMatch(/another device/)
    h.apiAnswer.mockResolvedValueOnce({ status: 404, body: {} })
    h.inputs[1].checked = false
    await h.ui.toggleChecklistItem(h.inputs[1])
    expect(h.field.disabled).toBe(true)
    expect(h.status.textContent).toMatch(/no longer available/)
  })
  it('discards a late acknowledgement after navigating to a different session', async () => {
    const h = setup()
    h.apiAnswer.mockResolvedValueOnce({ status: 200, body: { checklist: saved() } })
    h.inputs[0].checked = true
    const req = h.ui.toggleChecklistItem(h.inputs[0])
    h.state.reading = { ...h.state.reading, id: 'other-session' }
    await req
    expect(h.turn.checklist.revision).toBe(0)
    expect(h.status.textContent).not.toBe('Saved.')
    expect(h.refreshTurns).not.toHaveBeenCalled()
  })
  it('shares a draft explicitly, preserving existing words and refreshing its unedited progress segment', () => {
    const h = setup()
    h.ui.shareChecklist(h.inputs[0])
    expect(h.draft.value).toBe('My earlier draft.\n\nChecklist progress (1 of 2 done)\n- [ ] Review <markup>\n- [x] Fold the phone')
    h.turn.checklist = saved()
    h.ui.shareChecklist(h.inputs[0])
    expect(h.draft.value).toMatch(/My earlier draft\.\n\nChecklist progress \(2 of 2 done\)/)
    expect(h.draft.value.split('Checklist progress')).toHaveLength(2)
    expect(h.sxDockClick).toHaveBeenCalledOnce()
    expect(h.sxDockClick).toHaveBeenCalledWith('dock-focus')
    expect(h.draft.dispatchEvent).toHaveBeenCalled()
    expect(h.apiAnswer).not.toHaveBeenCalled()
  })
})
