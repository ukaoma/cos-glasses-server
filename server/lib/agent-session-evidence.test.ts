import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { readRecentSessionTurns, recentSessionTurns } from './agent-session-turns.js'
import { sourceCallId } from './agent-session-evidence.js'
import { DATA_DIR } from './data-dir.js'
import { withoutPreviews } from './session-files-setting.js'

const claude = (type: 'user' | 'assistant', content: unknown[], extra = {}) => ({ type, message: { content }, ...extra })
const text = (value: string) => ({ type: 'text', text: value })
const use = (name: string, id: string, input = {}) => ({ type: 'tool_use', name, id, input })
const result = (id: string, structured?: unknown, extra = {}) => claude('user', [
  { type: 'tool_result', tool_use_id: id, content: 'Opaque output which must not be copied.', ...extra },
], { toolUseResult: structured })
const response = (payload: object) => ({ type: 'response_item', payload })
const event = (payload: object) => ({ type: 'event_msg', payload })
const codexMessage = (role: 'user' | 'assistant', value: string, phase?: string) => response({
  type: 'message', role, phase, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text: value }],
})
const lines = (records: unknown[]) => records.map(record => JSON.stringify(record))

describe('confirmed session evidence', () => {
  it('pairs Claude results by call ID, carries them past commentary, and consumes them on one reply', () => {
    const readPath = '/Users/fixture/private-dir/Field Notes.md'
    const writePath = '/Users/fixture/private-dir/Reply.md'
    const readResult = { type: 'text', file: { filePath: readPath, content: 'PRIVATE_CONTENT' } }
    const rows = [
      claude('user', [text('Check and write.')]),
      claude('assistant', [text('Checking.'), use('Read', 'read_1', { file_path: readPath }), use('Read', 'read_2', { file_path: readPath })]),
      result('read_2', readResult), result('read_1', readResult),
      claude('assistant', [text('Writing.'), use('Write', 'write_1', { file_path: writePath, content: 'PRIVATE_WRITE' })]),
      result('write_1', { type: 'create', filePath: writePath, content: 'PRIVATE_WRITE' }),
      claude('assistant', [text('Done.')]),
      claude('assistant', [text('A separate reply.')]),
    ]
    const turns = recentSessionTurns('claude', lines(rows), 10)
    expect(turns).toEqual([
      { role: 'user', text: 'Check and write.' },
      { role: 'assistant', text: 'Checking.' },
      { role: 'assistant', text: 'Writing.' },
      { role: 'assistant', text: 'Done.', sources: [{ kind: 'file', label: 'Field Notes.md' }], resultCard: { kind: 'file', title: 'File written', label: 'Reply.md' } },
      { role: 'assistant', text: 'A separate reply.' },
    ])
    expect(sourceCallId(turns[3].sources![0])).toBe('read_2')
    expect(JSON.stringify(turns)).not.toMatch(/private-dir|PRIVATE_|Opaque output|read_2/)
  })

  it('omits Claude secret paths, hidden paths, sidechains, unmatched outputs, commands, and failed calls', () => {
    const readResult = { type: 'text', file: { numLines: 1 } }
    const suspicious = ['/private/.env', '/private/.hidden/notes.md', '/private/secrets/notes.md',
      '/private/provider-keys.json', '/private/service-account-prod.json', '/private/sk-live-123456789abcdef.md', '/private/AKIAABCD1234EFGH5678.txt',
      '/private/paper.md?token=private', '/private/../paper.md', '/private/paper\n.md', '//host/share/paper.md',
      '/private/.cos-profile-fallback.json', '/private/cos-profile.json', join(DATA_DIR, 'fixture-private-state.json')]
    const rows = suspicious.flatMap((path, i) => [claude('assistant', [use('Read', `secret_${i}`, { file_path: path })]), result(`secret_${i}`, readResult)])
    const turns = recentSessionTurns('claude', lines([
      ...rows,
      result('missing_call', readResult),
      claude('assistant', [use('Read', 'data-relative', { file_path: 'fixture-private-state.json' })], { cwd: DATA_DIR }),
      result('data-relative', readResult),
      claude('assistant', [use('Read', 'sidechain', { file_path: 'sidechain.md' })], { isSidechain: true }),
      result('sidechain', readResult),
      claude('assistant', [use('Read', 'failed', { file_path: 'failed.md' })]),
      result('failed', readResult, { is_error: true }),
      claude('assistant', [use('Write', 'unconfirmed', { file_path: 'unconfirmed.md' })]),
      result('unconfirmed'),
      claude('assistant', [use('Write', 'mismatch', { file_path: 'first/name.md' })]),
      result('mismatch', { type: 'create', filePath: 'other/name.md' }),
      claude('assistant', [use('Edit', 'noop', { file_path: 'same.md' })]),
      result('noop', { filePath: 'same.md', structuredPatch: [] }),
      claude('assistant', [use('Read', 'no_result', { file_path: 'resultless.md' })]),
      claude('assistant', [use('Bash', 'shell', { command: 'cat shell.md' })]),
      result('shell', { stdout: 'shell.md', stderr: '' }),
      claude('assistant', [text('I read fake.md.')]),
    ]), 5)
    expect(turns).toEqual([{ role: 'assistant', text: 'I read fake.md.' }])
  })

  it('uses fixed labels for structured search, web and meeting outcomes and honors the file preview setting', () => {
    const privateURL = 'https://private-host.example.example/secret?q=password'
    const turns = recentSessionTurns('claude', lines([
      claude('user', [text('Look it up.')]),
      claude('assistant', [use('Grep', 'grep', { pattern: 'private search terms' }), use('WebFetch', 'web', { url: privateURL }),
        use('WebSearch', 'search', { query: 'private web search' }), use('mcp__granola__get_meetings', 'granola', { title: 'Private meeting' }),
        use('mcp__granola__search_transcripts', 'granola-search', { query: 'Private term' }),
        use('mcp__granola__get_meeting_transcript', 'granola-failed', { meeting_id: 'fixture-meeting-id' }),
        use('Read', 'file', { file_path: '/private/file.md' }), use('Edit', 'edit', { file_path: '/private/result.md' })]),
      result('grep', { numMatches: 3 }), result('web', { code: 200, bytes: 150 }), result('search', { searchCount: 1, results: [{ url: privateURL }] }),
      result('granola', { isError: false, content: [{ type: 'text', text: 'Private meeting' }] }),
      result('granola-search', { isError: false, content: [{ type: 'text', text: 'Private term' }] }),
      result('granola-failed', { isError: true, content: [{ type: 'text', text: 'Provider lookup error' }] }),
      result('file', { type: 'text', file: { numLines: 1 } }), result('edit', { filePath: '/private/result.md', structuredPatch: [{}] }),
      claude('assistant', [text('Found and updated it.')]),
    ]), 2)
    expect(turns[1].sources).toEqual([
      { kind: 'search', label: 'File search' }, { kind: 'web', label: 'Web page' }, { kind: 'search', label: 'Web search' },
      { kind: 'meeting', label: 'Granola meeting notes' }, { kind: 'search', label: 'Granola meeting search' }, { kind: 'file', label: 'file.md' },
    ])
    expect(withoutPreviews(turns)[1]).toEqual({
      role: 'assistant', text: 'Found and updated it.', previewsOff: true,
      sources: turns[1].sources?.slice(0, 5),
    })
    expect(JSON.stringify(turns)).not.toMatch(/private|meeting_id|password/)
  })

  it('rejects a stale Claude result across an interruption, a new prompt, or a compaction boundary', () => {
    for (const boundary of [claude('user', [text('[Request interrupted by user]')]),
      claude('user', [text('Another question.')]), { type: 'system', subtype: 'compact_boundary' }]) {
      const turns = recentSessionTurns('claude', lines([
        claude('assistant', [use('Read', 'read', { file_path: 'previous.md' }), use('Write', 'write', { file_path: 'result.md' })]),
        result('read', { type: 'text', file: { numLines: 1 } }),
        boundary,
        result('write', { type: 'create', filePath: 'result.md' }),
        claude('assistant', [text('Different answer.')]),
      ]), 10)
      expect(turns.at(-1)).toEqual({ role: 'assistant', text: 'Different answer.' })
    }
  })

  it('reads Codex proof from typed completions and skips commentary, duplicate patch records and uncertain events', () => {
    const changes = { '/private/report.md': { type: 'add', content: 'do not include' } }
    const completedPatch = { type: 'item_completed', turn_id: 't1', item: { type: 'FileChange', id: 'patch1', status: 'completed', changes } }
    const read = { type: 'function_call', name: 'view_image', call_id: 'image', arguments: JSON.stringify({ path: '/private/figure.png' }) }
    const doneRead = { type: 'function_call_output', call_id: 'image', output: [{ type: 'input_image', image_url: 'data:image/png;base64,omitted' }] }
    const rows = [
      event({ type: 'task_started', turn_id: 't1' }), codexMessage('user', 'Make the report.'),
      response(read), response(doneRead),
      event({ type: 'item_completed', turn_id: 't1', item: { type: 'ImageView', id: 'image2', path: 'file:///private/Log%20Chart.png' } }),
      event({ type: 'item_completed', turn_id: 't1', item: { type: 'ImageView', id: 'remote', path: 'file://host/share/remote.png' } }),
      response({ type: 'web_search_call', id: 'w1', status: 'completed', action: { type: 'search', query: 'Private query' } }),
      response({ type: 'web_search_call', status: 'completed', action: { type: 'open_page', url: 'https://host/?token=private' } }),
      response({ type: 'web_search_call', status: 'failed', action: { type: 'search' } }),
      response({ type: 'function_call', name: 'exec_command', call_id: 'shell', arguments: '{"cmd":"cat notes.md"}' }),
      response({ type: 'function_call_output', call_id: 'shell', output: 'Process exited with code 0' }),
      event({ type: 'patch_apply_end', call_id: 'patch1', turn_id: 't1', success: true, status: 'completed', changes }),
      event(completedPatch),
      event({ type: 'item_started', turn_id: 't1', item: { type: 'FileChange', status: 'completed', changes: { 'unconfirmed.md': { type: 'add' } } } }),
      event({ type: 'item_completed', turn_id: 't0', item: { type: 'FileChange', status: 'completed', changes: { 'stale.md': { type: 'add' } } } }),
      event({ type: 'item_completed', turn_id: 't1', item: { type: 'FileChange', status: 'failed', changes: { 'failed.md': { type: 'add' } } } }),
      codexMessage('assistant', 'Checking the report.', 'commentary'), codexMessage('assistant', 'Done.', 'final_answer'),
      event(completedPatch),
      codexMessage('assistant', 'Next reply.'),
    ]
    expect(recentSessionTurns('codex', lines(rows), 6)).toEqual([
      { role: 'user', text: 'Make the report.' }, { role: 'assistant', text: 'Checking the report.' },
      { role: 'assistant', text: 'Done.', sources: [{ kind: 'file', label: 'figure.png' }, { kind: 'file', label: 'Log Chart.png' }, { kind: 'search', label: 'Web search' }, { kind: 'web', label: 'Web page' }],
        resultCard: { kind: 'file', title: 'File written', label: 'report.md' } },
      { role: 'assistant', text: 'Next reply.' },
    ])
  })

  it('omits Codex result cards for multiple writes, even with equal basenames, and drops aborted evidence', () => {
    const turns = recentSessionTurns('codex', lines([
      event({ type: 'task_started', turn_id: 't1' }),
      event({ type: 'item_completed', turn_id: 't1', item: { type: 'FileChange', status: 'completed', changes: {
        'first/copy.md': { type: 'add' }, 'second/copy.md': { type: 'update' }, 'deleted.md': { type: 'delete' },
      } } }),
      codexMessage('assistant', 'Multiple files.'),
      event({ type: 'patch_apply_end', turn_id: 't1', success: true, changes: { 'aborted.md': { type: 'add' } } }),
      event({ type: 'turn_aborted', turn_id: 't1' }),
      event({ type: 'patch_apply_end', turn_id: 't1', success: true, changes: { 'late.md': { type: 'add' } } }),
      event({ type: 'task_started', turn_id: 't2' }),
      codexMessage('assistant', 'After interruption.'),
    ]), 5)
    expect(turns).toEqual([{ role: 'assistant', text: 'Multiple files.' }, { role: 'assistant', text: 'After interruption.' }])
  })

  it('leaves Cursor evidence absent and safely reparses a wider transcript window', async () => {
    expect(recentSessionTurns('cursor', lines([
      { role: 'assistant', message: { content: [use('Read', 'id', { file_path: 'guess.md' })] } },
      { role: 'assistant', message: { content: [text('I read guess.md.')] } },
    ]), 2)).toEqual([{ role: 'assistant', text: 'I read guess.md.' }])
    const dir = mkdtempSync(join(tmpdir(), 'cos-session-evidence-'))
    try {
      const path = join(dir, 'synthetic.jsonl')
      const records = lines([
        claude('user', [text('Read it.')]),
        claude('assistant', [use('Read', 'read', { file_path: 'tested.md' })]),
        result('read', { type: 'text', file: { content: 'f'.repeat(8000) } }),
        claude('assistant', [text('Finished.')]),
      ])
      writeFileSync(path, records.join('\n') + '\n')
      expect((await readRecentSessionTurns('claude', path, 1, [100])).turns).toEqual([{ role: 'assistant', text: 'Finished.' }])
      const clippedAtCall = Buffer.byteLength(records.slice(1).join('\n') + '\n')
      expect((await readRecentSessionTurns('claude', path, 1, [clippedAtCall])).turns).toEqual([{ role: 'assistant', text: 'Finished.' }])
      expect((await readRecentSessionTurns('claude', path, 1, [100, 12000])).turns).toEqual([
        { role: 'assistant', text: 'Finished.', sources: [{ kind: 'file', label: 'tested.md' }] },
      ])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
