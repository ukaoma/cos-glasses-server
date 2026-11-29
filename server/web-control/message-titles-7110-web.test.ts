/**
 * 7.0.110 (Miles's pick 9A, 2026-11-29; review screenshot 17): a Messages row is titled with the session's own name
 * when the server sends one (`sessionName`: his rename in COS first, then the name COS gave the session; see
 * lib/message-session-names.ts), and the agent's line is the preview under it. No name keeps the ask as the title, as
 * before. A raw id is never a title. Runs panes/messages.js's own row code, sliced out of the file.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const MSG = readFileSync(join(HERE, 'panes', 'messages.js'), 'utf8')
const slice = (s: string, a: string, b: string) => { const i = s.indexOf(a), j = s.indexOf(b, i); expect(i).toBeGreaterThan(-1); expect(j).toBeGreaterThan(i); return s.slice(i, j) }
const esc = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const HELPERS = slice(MSG, '  function toDate(v) {', '  // ── archive topic and matches')
const ROW = slice(MSG, '  function recentRowHtml(t, i) {', '  // The pinned COS chat')
// eslint-disable-next-line no-new-func
const kit = new Function('W', 'esc', HELPERS + ROW + '\nreturn { rowTitle: rowTitle, recentRowHtml: recentRowHtml, matches: matches };')(
  { plural: (n: number, a: string, b: string) => (n === 1 ? a : b) }, esc) as {
  rowTitle: (t: Record<string, unknown>) => string
  recentRowHtml: (t: Record<string, unknown>, i: number) => string
  matches: (t: Record<string, unknown>, q: string) => boolean
}
const title = (html: string) => /<span class="cx-row-title">([^<]*)<\/span>/.exec(html)![1]
const preview = (html: string) => /<span class="cx-row-sub">([^<]*)<\/span>/.exec(html)?.[1] ?? ''

const ASK = "The user clicked Consolidate meetings in COS Control's Suggested merges. Carry out this local cleanup now."
const LINE = 'Run 413d198d finished. Three meetings merged into one note.'
const row = (patch: Record<string, unknown>) => kit.recentRowHtml({ query: ASK, text: LINE, timestamp: Date.now(), no: 524, ...patch }, 0)

describe('Messages titles use the session\'s own name', () => {
  it('the session name wins over the agent\'s first line', () => {
    const html = row({ sessionName: 'Meeting consolidation report' })
    expect(title(html)).toBe('Meeting consolidation report')
    expect(html).not.toContain('The user clicked')
  })
  it('his rename wins over the agent\'s title (the server sends the rename as the name)', () => {
    // The server resolves the order (lib/message-session-names.test.ts); the row draws exactly the name it was sent.
    expect(title(row({ sessionName: 'Duo design calls' }))).toBe('Duo design calls')
  })
  it('the agent\'s line becomes the preview under the name', () => {
    const html = row({ sessionName: 'Meeting consolidation report' })
    expect(preview(html)).toBe(LINE)
    expect(html.indexOf('cx-row-title')).toBeLessThan(html.indexOf('cx-row-sub'))
  })
  it('a row with no session name keeps the ask as its title, as before', () => {
    expect(title(row({}))).toBe(esc(ASK))
    expect(title(row({ sessionName: '   ' }))).toBe(esc(ASK))
    expect(title(kit.recentRowHtml({ query: '', text: LINE, timestamp: Date.now() }, 0))).toBe('(empty query)')
  })
  it('never a raw id or UUID as a title', () => {
    expect(title(row({ sessionName: '413d198d-9bb4-4969-b98f-f423b6dc77e8' }))).toBe(esc(ASK))
    expect(title(row({ sessionName: 'a601ff10' }))).toBe(esc(ASK))
    expect(title(row({ sessionName: 'Run a601ff10' }))).toBe('Run a601ff10')
  })
  it('search finds a row by its session name too', () => {
    expect(kit.matches({ query: ASK, text: LINE, sessionName: 'Duo design calls' }, 'duo design')).toBe(true)
    expect(kit.matches({ query: ASK, text: LINE }, 'duo design')).toBe(false)
  })
  it('a long name is drawn whole; the stylesheet decides the lines', () => {
    const long = 'A session name long enough to need a second line on the folded Duo, which the title may now use'
    expect(title(row({ sessionName: long }))).toBe(long)
  })
})
