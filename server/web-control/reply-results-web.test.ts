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
  return new Function('d', 'with(d){' + region(app, '  function answerCitations(', '  function md(text') + region(app, '  function renderTurns(', '  // A refresh never rebuilds') +
    'return { renderTurns, replyExtrasHtml, replyResultCardsOn, setReplyResultCards, replyPreviewOwner, replyPreviewDto }; }')(deps)
}

describe('Control Web reply evidence', () => {
  it('makes each cited page browsable inline and lists it once in Sources, in citation order', () => {
    const md = new Function(region(app, '  function esc(s)', '  var WORDS = [') + 'return md;')()
    const answer = [
      '[Show details](https://events.example/shows/this-week)',
      '[Rink hours](https://rink.example/winter_(season))',
      '[Menu](https://bbq.example/?page=menu&day=wed)',
      'Museum hours: https://museum.example/hours/.',
      '[More about the show](https://events.example/shows/this-week)',
    ].join('\n')
    const inline = md(answer, true)
    expect(inline.match(/class="cc-citation"/g)).toHaveLength(5)
    expect(inline).toContain('href="https://rink.example/winter_(season)"')
    expect(inline).toContain('href="https://bbq.example/?page=menu&amp;day=wed"')
    expect(inline).toContain('https://museum.example/hours/</a>.')
    const drawer = setup().replyExtrasHtml({ sources: [{ kind: 'search', label: 'Search completed' }, metadata.sources[0]] }, { answerText: answer })
    expect([...drawer.matchAll(/href="([^"]+)"/g)].map(m => m[1])).toEqual([
      'https://events.example/shows/this-week', 'https://rink.example/winter_(season)',
      'https://bbq.example/?page=menu&amp;day=wed', 'https://museum.example/hours/',
    ])
    expect(drawer).toContain('Show details · events.example')
    expect(drawer).toContain('release notes.md')
    expect(drawer).not.toContain('Search completed')
  })

  it('promotes one real HTML artifact above Sources, respecting clipping and previews off', () => {
    const ui = setup(), url = 'https://review.example/design.html'
    const options = { answerText: '[Folded view](' + url + ') and ' + url }
    const html = ui.replyExtrasHtml({}, options)
    expect(html.match(/class="reply-artifact"/g)).toHaveLength(1)
    expect(html.indexOf('reply-artifact')).toBeLessThan(html.indexOf('reply-sources'))
    expect(html).toContain('Folded view</strong>')
    expect(ui.replyExtrasHtml({ previewsOff: true }, options)).not.toContain('reply-artifact')
    expect(ui.replyExtrasHtml({}, { answerText: url, truncated: true })).not.toContain('reply-artifact')
  })

  it('opens a bare tailnet preview inline in Sessions and Messages while preserving surrounding text', () => {
    const { sxMd, md } = new Function(region(app, '  function esc(s)', '  var WORDS = [') +
      region(app, '  function sxInline(s)', '  // YOU and ASSISTANT') + 'return {sxMd, md};')()
    const url = 'http://100.108.149.114:8811/review/review.html'
    const query = 'https://studio.example.ts.net/review/a__b__c?one=1&two=2'
    const text = 'D is ready to review at ' + url + ' until tonight. Open [the alternatives](' + query +
      '). Also (' + url + '). Example: \`' + url + '\`'
    for (const html of [sxMd(text), md(text, true)]) {
      expect(html.match(/<a /g)).toHaveLength(3)
      expect(html).toContain('href="' + url + '" target="_blank" rel="noopener noreferrer">' + url + '</a> until tonight')
      expect(html).toContain('href="' + query.replace('&', '&amp;') + '"')
      expect(html).toContain('</a>). Example: <code>' + url + '</code>')
    }
    expect(sxMd('~~~\n' + url + '\n~~~')).not.toContain('<a ')
    expect(sxMd('[private](https://name:pass@studio.example.ts.net/review)')).not.toContain('<a ')
  })

  it('leaves code, embedded images, unsupported destinations and clipped addresses as text', () => {
    const md = new Function(region(app, '  function esc(s)', '  var WORDS = [') + 'return md;')()
    const answer = [
      '`[example](https://code.example/)`', '~~~', 'https://fence.example/', '~~~',
      '![Picture](https://image.example/p.png)', '[bad](javascript:alert(1))',
      '[credentials](https://name:password@example.com/)', 'https://example.com/part',
    ].join('\n')
    expect(md(answer, 'preview')).not.toContain('<a ')
    expect(md('[<button>](https://ok.example)', true)).toContain('&lt;button&gt;</a>')
    expect(md('[Meeting](cos-route:meetings/live/meeting_123)', true)).toContain('href="#/meetings/live/meeting_123"')
    expect(setup().replyExtrasHtml({ sources: [{ kind: 'search', label: 'Search completed' }] }, {
      answerText: answer, truncated: true,
    })).toContain('data-sources-full><summary>Sources</summary>')
  })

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
    const history = new Function('W', 'C', 'clockOnly', 'esc', 'MARK',
      region(chat, '  var REPLY_SOURCE_PREVIEWS', '  function askReplyExtras(') +
      region(chat, '  function histHtml(', '  // ── notes in the flow') + 'return histHtml;')(
      W, { hist: { full: {}, fullState: {} } }, () => '', esc, '',
    )
    const live = new Function('W', 'esc', 'C',
      region(chat, '  var REPLY_SOURCE_PREVIEWS', '  function recoverAnswer(') +
      region(chat, '  function takeReplyExtras(', '  // 7.0.2 (A6') + 'return { take, askReplyExtras };')(
      W, esc, { hist: { full: {}, entries: [] } },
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
    const extras = new Function('W', 'C', region(chat, '  var REPLY_SOURCE_PREVIEWS', '  function recoverAnswer(') + 'return askReplyExtras;')(
      { replyExtrasHtml: ui.replyExtrasHtml }, { hist: { full: {}, entries } },
    )
    const ask = { status: 'completed', cid: 'retry', gen: 2, threadOnly: true, response: 'Still the original answer.' }
    const finished = { id: 't:retry', clientJobId: 'retry', kind: 'chat', status: 'completed', generation: 2, sources: metadata.sources }
    expect(extras(ask)).toBe('')
    for (const wrong of [{ generation: 1 }, { clientJobId: 'other' }, { id: 't:other' }, { generation: '2' }, { status: 'running' }]) {
      entries.push({ ...finished, ...wrong })
      expect(extras(ask)).toBe('')
    }
    entries.push(finished)
    expect(extras(ask)).toBe(ui.replyExtrasHtml(metadata, { inspect: true }))
    expect(extras({ ...ask, status: 'running' })).toBe('')
    expect(ask.response).toBe('Still the original answer.')
  })

  it('surfaces the browser setting as an accessible switch', () => {
    const browserGroup = new Function('window', 'W', 'esc',
      region(settings, '  function row(', '  // ── COS reaching out') + 'return browserGroup;')(
      {}, { state: {}, replyResultCardsOn: () => false }, esc,
    )
    expect(browserGroup()).toContain('>Experiments</h3>')
    expect(browserGroup()).toContain('role="switch" aria-checked="false" aria-label="Show result cards" data-set="reply-result-cards"')
  })

  it('offers an exact source link independently of Experimental Cards', () => {
    const ui = setup()
    const file = { kind: 'file', label: 'review.md', preview: { id: 'al_' + 'a'.repeat(64), name: 'review.md', kind: 'markdown', type: 'Markdown', state: 'available', upstreamPath: '/private/Mac/review.md' } }
    const withFile = { role: 'assistant', text: 'See the findings.', sources: [file], resultCard: metadata.resultCard }
    const html = ui.renderTurns([withFile])
    expect(html).toContain('data-action="open-reply-source"')
    expect(html).toContain('aria-label="Open review.md"')
    expect(html).not.toContain('/private/Mac/')
    expect(html).not.toContain('class="reply-result"')
    expect(ui.replyExtrasHtml(withFile)).toContain('<li>review.md</li>')
    expect(ui.replyExtrasHtml(withFile, { owner: { provider: 'codex', sessionId: '/private/Mac' } })).not.toContain('data-action')
    expect(ui.renderTurns([{ ...withFile, previewsOff: true }])).not.toContain('review.md')
    expect(ui.renderTurns([{ ...withFile, sources: [{ ...file, preview: { ...file.preview, state: 'unavailable' } }] }])).toContain('<li>review.md</li>')
  })

  it('uses the Messages attachment action only for an opaque attachment on that exact turn', () => {
    const ui = setup()
    const ref = { id: 'm_' + 'a'.repeat(24) }
    const t = { sources: [{ kind: 'file', label: 'review.md', attachment: ref }] }
    const W = { replyExtrasHtml: ui.replyExtrasHtml }
    const mediaUrl = (a: { id: string }, variant: string) => '/api/media/' + encodeURIComponent(a.id) + '/content?variant=' + variant
    const extras = new Function('W', 'atts', 'mediaUrl', region(messages, '  function turnCards(', '  function copyTurnText(') + 'return turnCards.replyExtras;')(
      W, (msg: { attachments?: unknown[] }) => msg.attachments || [], mediaUrl,
    )
    expect(extras(t)).toContain('<li>review.md</li>')
    expect(extras({ ...t, attachments: [ref] })).toContain('data-msg="att-open" data-href="' + mediaUrl(ref, 'phone') + '"')
    expect(extras({ ...t, attachments: [{ id: 'm_' + 'b'.repeat(24) }] })).not.toContain('data-msg')
  })

  it('hydrates pinned files after expansion and discards a response for a row that has advanced to a retry', async () => {
    const ui = setup()
    const preview = { id: 'al_' + 'a'.repeat(64), name: 'review.md', kind: 'markdown', type: 'Markdown', state: 'available' }
    const answer = { provider: 'codex', sessionId: 'aaaaaaaa-1111-4111-8111-111111111111', sources: [{ kind: 'file', label: 'review.md', preview }] }
    const generic = { id: 't:job', kind: 'chat', clientJobId: 'job', generation: 1, status: 'completed', sources: [
      { kind: 'file', label: 'File opened' }, { kind: 'search', label: 'Search completed' },
    ] }
    let generation = 1
    const open = { open: false, isConnected: true, closest: () => row, hasAttribute: () => true }
    const row = {
      getAttribute: (key: string) => key === 'data-hist' ? generic.id : key === 'data-reply-generation' ? String(generation) : null,
      querySelector: (selector: string) => selector === '.reply-sources[open]' ? open.open && open : {},
    }
    const C = { hist: { full: {}, entries: [generic] }, asks: [], host: { querySelectorAll: () => [row] } }
    const painted: string[] = [], requests: string[] = []
    let complete: (body: unknown) => void = () => {}
    const api = (endpoint: string) => { requests.push(endpoint); return new Promise(resolve => { complete = resolve }) }
    const W = { replyPreviewOwner: ui.replyPreviewOwner, replyPreviewDto: ui.replyPreviewDto, replyExtrasHtml: ui.replyExtrasHtml,
      parseRoute: () => ({ args: ['cos'] }), paintReplyExtras: (_: unknown, html: string) => painted.push(html) }
    const run = new Function('W', 'C', 'api', 'document',
      region(chat, '  var REPLY_SOURCE_PREVIEWS', '  function recoverAnswer(') +
      region(chat, '  function hydrateReplySources(', '  function replaceChatReplies(') + 'return hydrateReplySources;',
    )(W, C, api, { addEventListener: () => {} })
    run(open)
    expect(requests).toHaveLength(0)
    open.open = true
    run(open)
    run(open)
    expect(requests).toEqual(['/api/cos-thread/entry/t%3Ajob/sources?generation=1'])
    generation = 2
    C.hist.entries = [{ ...generic, generation }]
    complete(answer)
    await new Promise(resolve => setImmediate(resolve))
    expect(painted).toHaveLength(0)
    run(open)
    expect(requests).toHaveLength(2)
    expect(requests[1]).toMatch(/generation=2$/)
    complete(answer)
    await new Promise(resolve => setImmediate(resolve))
    expect(painted).toHaveLength(1)
    expect(painted[0]).toContain('aria-label="Open review.md"')
    expect(painted[0]).toContain('Search completed')
    expect(painted[0]).not.toContain('File opened')
  })
})
