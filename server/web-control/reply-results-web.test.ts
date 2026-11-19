import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (part: string) => readFileSync(new URL(part, import.meta.url), 'utf8')
const app = read('./app.js')
const messages = read('./panes/messages.js')
const chat = read('./panes/cos-chat.js')
const settings = read('./panes/settings.js')
const esc = (value: unknown) => String(value).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' } as Record<string, string>)[c])

function region(src: string, start: string, end: string) {
  const a = src.indexOf(start), b = src.indexOf(end, a + start.length)
  if (a < 0 || b <= a) throw new Error('Missing production code: ' + start)
  return src.slice(a, b)
}

const metadata = {
  sources: [
    { kind: 'file', label: 'release notes.md' },
    { kind: 'search', label: 'Web search' },
    { kind: 'meeting', label: 'Granola meetings' },
  ],
  resultCard: { kind: 'file', title: 'File written', label: 'release report.md' },
}

function setup(initial: unknown = {}, saves = true) {
  let store = initial
  const deps = {
    esc, readerImagesHtml: () => '', toDate: () => null, sxMd: esc,
    readStore: () => store, writeStore: (_key: string, value: unknown) => { if (saves) store = value },
  }
  return new Function('d', 'with(d){' + region(app, '  function renderTurns(', '  // A refresh never rebuilds') +
    'return { renderTurns, replyExtrasHtml, replyResultCardsOn, setReplyResultCards }; }')(deps)
}

describe('Control Web reply evidence', () => {
  it('shows source chips after the assistant answer, with the file card off by default', () => {
    const ui = setup()
    const html = ui.renderTurns([
      { role: 'user', text: 'Make a report', ...metadata },
      { role: 'assistant', text: 'The report is ready.', ...metadata },
      { role: 'assistant', text: 'A reply from before sources.' },
    ])
    expect(html.split('aria-label="Reply sources"')).toHaveLength(2)
    expect(html).toContain('The report is ready.</div><div data-reply-extras><details class="reply-sources"><summary>Sources</summary><ul')
    expect(html).toContain('<li>release notes.md</li><li>Web search</li><li>Granola meetings</li>')
    expect(html).not.toContain('release report.md')
    expect(html).toContain('A reply from before sources.')
  })

  it('uses a native closed disclosure with a filename action only after setting a strict boolean true', () => {
    const ui = setup({ enabled: 'true' })
    expect(ui.replyResultCardsOn()).toBe(false)
    expect(ui.setReplyResultCards(true)).toBe(true)
    const html = ui.replyExtrasHtml(metadata)
    expect(html).toContain('<details class="reply-result"><summary>File written')
    expect(html).toContain('release report.md</span></summary>')
    expect(html).toContain('data-action="copy-result-filename">Copy filename</button>')
    expect(html).not.toContain('<a ')
    expect(ui.setReplyResultCards(false)).toBe(true)
    expect(ui.replyExtrasHtml(metadata)).not.toContain('class="reply-result"')
    expect(setup({}, false).setReplyResultCards(true)).toBe(false)
  })

  it('escapes labels, drops malformed display data, and respects the previews setting', () => {
    const ui = setup({ enabled: true })
    const html = ui.replyExtrasHtml({
      sources: [...metadata.sources, metadata.sources[1], { kind: 'web', label: '<img src=x>' },
        { kind: 'file', label: '/tmp/file.md' }, { kind: 'search', label: 'x'.repeat(161) },
        { kind: 'constructor', label: 'wrong kind' }, { kind: 'meeting', label: 'new\nline' }, null],
      resultCard: { kind: 'file', title: 'File written', label: 'C:\\fixture\\report.md' },
    })
    expect(html.match(/Web search/g)).toHaveLength(1)
    expect(html).toContain('&lt;img src=x&gt;')
    for (const invalid of ['<img', '/tmp/', 'fixture', 'wrong kind', 'new\nline', 'class="reply-result"']) expect(html).not.toContain(invalid)
    const privateOff = ui.replyExtrasHtml({ ...metadata, previewsOff: true })
    expect(privateOff).toContain('Web search')
    expect(privateOff).not.toContain('.md')
    expect(ui.replyExtrasHtml({ role: 'user', ...metadata })).toBe('')
    expect(ui.replyExtrasHtml({ sources: true, resultCard: { kind: 'link', title: 'File', label: 'fake.md' } })).toBe('')
  })

  it('renders the same DTO in individual Messages, completed pinned history and completed Ask cards', () => {
    const ui = setup({ enabled: true })
    const W = { md: esc, structureLensAnswer: String, toDate: () => null, replyExtrasHtml: ui.replyExtrasHtml }
    const turnCards = new Function('W', 'atts', 'toDate', 'stripHtml', 'isUserAtt', 'esc', region(messages, '  function turnCards(', '  function copyTurnText(') + 'return turnCards;')(
      W, () => [], () => null, () => '', () => false, esc,
    )
    const history = new Function('W', 'C', 'clockOnly', 'esc', 'MARK', region(chat, '  function histHtml(', '  // ── notes in the flow') + 'return histHtml;')(
      W, { hist: { full: {}, fullState: {} } }, () => '', esc, '',
    )
    const live = new Function('W', 'esc', 'C',
      region(chat, '  function askReplyExtras(', '  function recoverAnswer(') +
      region(chat, '  function takeReplyExtras(', '  // 7.0.2 (A6') + 'return { take, askReplyExtras };')(
      W, esc, { hist: { entries: [] } },
    )
    const individual = turnCards({ query: 'Make a report', text: 'The report is ready.', ...metadata }, '5')
    expect(individual).toContain('The report is ready.')
    expect(individual).toContain(ui.replyExtrasHtml(metadata))
    const pinned = history({
      id: 't:fixture', at: '2026-11-19T00:00:00Z', question: 'Make a report', answer: 'The report is ready.',
      status: 'completed', full: true, sources: [{ kind: 'file', label: 'File opened' }, { kind: 'search', label: 'Search completed' }],
    })
    expect(pinned).toContain('The report is ready.')
    expect(pinned).toContain('<li>File opened</li><li>Search completed</li>')
    expect(pinned).not.toContain('class="reply-result"')
    const ask = {}
    live.take(ask, { status: 'running', ...metadata })
    expect(live.askReplyExtras(ask)).toBe('')
    live.take(ask, { status: 'completed', ...metadata })
    expect(live.askReplyExtras(ask)).toBe(ui.replyExtrasHtml(metadata))
  })

  it('joins source evidence to a visible completed Ask only for the exact history job and generation', () => {
    const ui = setup()
    const entries: unknown[] = []
    const extras = new Function('W', 'C', region(chat, '  function askReplyExtras(', '  function recoverAnswer(') + 'return askReplyExtras;')(
      { replyExtrasHtml: ui.replyExtrasHtml }, { hist: { entries } },
    )
    const ask = { status: 'completed', cid: 'retry', gen: 2, threadOnly: true, response: 'Still the original answer.' }
    const finished = { id: 't:retry', clientJobId: 'retry', kind: 'chat', status: 'completed', generation: 2, sources: metadata.sources }
    expect(extras(ask)).toBe('')
    for (const wrong of [{ generation: 1 }, { clientJobId: 'other' }, { id: 't:other' }, { generation: '2' }, { status: 'running' }]) {
      entries.push({ ...finished, ...wrong })
      expect(extras(ask)).toBe('')
    }
    entries.push(finished)
    expect(extras(ask)).toBe(ui.replyExtrasHtml(metadata))
    expect(extras({ ...ask, status: 'running' })).toBe('')
    expect(ask.response).toBe('Still the original answer.')
  })

  it('surfaces the browser setting as an accessible switch', () => {
    const browserGroup = new Function('window', 'W', 'esc',
      region(settings, '  function row(', '  // ── COS reaching out') + 'return browserGroup;')(
      {}, { state: {}, replyResultCardsOn: () => false }, esc,
    )
    expect(browserGroup()).toContain('>Experiments</h3>')
    expect(browserGroup()).toContain('role="switch" aria-checked="false" aria-label="Show file result cards" data-set="reply-result-cards"')
  })
})
