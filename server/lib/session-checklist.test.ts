import { appendFileSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it } from 'vitest'
import { readRecentSessionTurns, recentSessionTurns } from './agent-session-turns.js'
import type { AgentProvider } from './agent-session-store.js'
import { ChecklistStore } from './session-checklist-store.js'

const HOME = '/fixture/one'
const prose = 'Review on your phone.\n\n- [ ] First step\n- [X] First step\n\nTell me how it went.'
function row(provider: AgentProvider, role: 'assistant' | 'user', text: string) {
  const message = { role, content: [{ type: provider === 'codex' ? (role === 'assistant' ? 'output_text' : 'input_text') : 'text', text }] }
  return provider === 'codex' ? { type: 'response_item', payload: { type: 'message', ...message } }
    : provider === 'cursor' ? { role, message } : { type: role, message }
}
const serialized = (text = prose) => JSON.stringify(row('claude', 'assistant', text))
const card = () => recentSessionTurns('claude', [serialized()], 1, undefined, false, HOME)[0]!.checklist!
const temps: string[] = []
function temp() { const dir = mkdtempSync(join(tmpdir(), 'cos-checklist-')); temps.push(dir); return dir }
afterEach(() => temps.splice(0).forEach(p => rmSync(p, { recursive: true, force: true })))

describe('checklist derivation', () => {
  it.each(['claude', 'codex', 'cursor'] as const)('%s only derives genuine assistant lists on request', provider => {
    const lines = ['user', 'assistant'].map(role => JSON.stringify(row(provider, role as 'assistant' | 'user', prose)))
    const off = recentSessionTurns(provider, lines, 2)
    const on = recentSessionTurns(provider, lines, 2, undefined, false, HOME)
    expect(off).toEqual(on.map(({ checklist, ...turn }) => turn))
    expect(on[0]!.checklist).toBeUndefined()
    const expected = on[1]!.checklist!
    expect(expected).toMatchObject({ startLine: 2, endLine: 4, revision: 0, items: [{ checked: false, label: 'First step' }, { checked: true, label: 'First step' }] })
    expect(expected.items[0]!.id).not.toBe(expected.items[1]!.id)
    expect(expected.id).toMatch(/^cl_[a-f0-9]{64}$/)
  })
  it.each(['~~~md\n- [ ] Example\n~~~', '> - [ ] Quoted', '<pre>\n- [ ] Sample\n</pre>',
    '- [ ] [Read the preview](example.md)', '- [ ] Parent\n  - [ ] Child', '- Parent\n  - [ ] Child', '    - [ ] Indented code',
    '- [ ] One\n  continued', '- [ ] One\n\n- [ ] Two', '- [ ] ' + 'x'.repeat(241),
    Array(25).fill('- [ ] Many').join('\n')])('keeps ambiguous, sample or oversized material ordinary', text => {
    expect(recentSessionTurns('claude', [serialized(text)], 1, undefined, false, HOME)[0]?.checklist).toBeUndefined()
  })
  it('never assigns a checklist to an intermediate or tool-mixed response', () => {
    const text = { type: 'text', text: prose }
    const lines = [
      { type: 'assistant', isMeta: true, message: { content: [text] } },
      { type: 'assistant', message: { content: [text, { type: 'tool_use', name: 'Read' }] } },
      { type: 'assistant', message: { role: 'user', content: [text] } },
    ].map(r => JSON.stringify(r))
    expect(recentSessionTurns('claude', lines, 5, undefined, false, HOME).every(t => !t.checklist)).toBe(true)
    const codex = JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant', phase: 'commentary', content: [{ type: 'output_text', text: prose }] } })
    expect(recentSessionTurns('codex', [codex], 1, undefined, false, HOME)[0]?.checklist).toBeUndefined()
  })
  it('retains byte identities across expanding UTF-8 windows, appends and repeated undated replies', async () => {
    const file = join(temp(), 'log.jsonl')
    writeFileSync(file, serialized('π'.repeat(5000)) + '\n' + serialized() + '\n' + serialized() + '\n')
    const read = async (windows: number[]) => (await readRecentSessionTurns('claude', file, 2, windows, undefined, true)).turns
    const ids = (await read([640, 20000])).map(t => t.checklist!.id)
    expect(new Set(ids).size).toBe(2)
    expect((await read([20000])).map(t => t.checklist!.id)).toEqual(ids)
    appendFileSync(file, serialized('ordinary followup') + '\n')
    expect((await read([640]))[0]!.checklist!.id).toBe(ids[1])
    expect(recentSessionTurns('claude', [serialized()], 1, undefined, false, '/fixture/other')[0]!.checklist!.id).not.toBe(card().id)
  })
})

describe('persisted session checklists', () => {
  it('atomically saves independent changes, handles replay and rejects stale writes', () => {
    const dir = temp(), base = card(), first = base.items[0]!.id, second = base.items[1]!.id
    const open = () => new ChecklistStore(() => dir)
    expect(open().set(base, first, true, 0).status).toBe(200)
    expect(open().set(base, first, true, 0).body.checklist?.revision).toBe(1)
    expect(open().set(base, second, false, 0)).toMatchObject({ status: 409, body: { checklist: { revision: 1 } } })
    expect(open().set(base, second, false, 1).body.checklist?.revision).toBe(2)
    expect(open().read(base).items.map(item => item.checked)).toEqual([true, false])
    expect(open().set(base, first, true, 15).status).toBe(409)
    expect(open().set(base, 'i_0000000000000000', true, 2).status).toBe(404)
    const path = join(dir, base.id + '.json')
    expect(readFileSync(path, 'utf8')).not.toContain('First step')
    expect(statSync(path).mode & 0o777).toBe(0o600)
    writeFileSync(path, '{"revision":3,"checked":["invalid"]}')
    expect(() => open().set(base, first, false, 3)).toThrow()
  })
})
