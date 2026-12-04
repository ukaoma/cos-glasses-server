/**
 * 7.0.118: the Messages composer is the Sessions reply box, one row:
 * clip, the words, the tune icon and the round Ask. No separate camera (the clip's iOS sheet offers Take Photo or Video),
 * and Drop behind the tune icon with Model and Effort, its line under it; Option-Return still drops. The chat runs for
 * real against a small fake DOM; the measured row (one line box, field width, placeholder on one line, Drop reachable
 * and dropping) is the WebKit check test-support/messages-row-browser.mjs.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const CHAT_SOURCE = readFileSync(join(HERE, 'panes', 'cos-chat.js'), 'utf8')
const CMP = readFileSync(join(HERE, 'panes', 'composer.css'), 'utf8')
const flush = () => new Promise(r => setTimeout(r, 0))

function loadChat(coarse: boolean) {
  const posts: Array<{ path: string; body: any }> = []
  const inputs: Record<string, { value: string; focus: () => void }> = {}
  const W: Record<string, unknown> = {
    $: () => null, esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    toast: () => {}, autoGrow: () => {}, md: (s: unknown) => String(s), skeletonRows: () => '',
    toDate: (s: string) => new Date(s), readStore: () => ({}), writeStore: () => {},
    parseRoute: () => ({ pane: 'messages', args: ['cos'] }), go: () => {}, showAuth: () => {},
    api: (path: string, o?: { method?: string; body?: unknown }) => {
      if (o?.method === 'POST') posts.push({ path, body: o.body })
      return Promise.resolve({})
    },
  }
  // coarse: a phone or the Duo, where 7.0.117 drew the camera beside the clip.
  const media = (q: string) => ({ matches: coarse && /pointer: coarse/.test(q), addEventListener: () => {} })
  const document = {
    addEventListener: () => {}, querySelectorAll: () => [], querySelector: () => null,
    getElementById: (id: string) => (inputs[id] ??= { value: '', focus() {} }),
    activeElement: null, hidden: false, body: { scrollHeight: 0 }, scrollingElement: {}, createElement: () => ({ setAttribute() {}, classList: { add() {} } }),
  }
  const navigator = { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 Version/26.1 Mobile/15E148 Safari/604.1', maxTouchPoints: 5 }
  const window = { COSWeb: W, matchMedia: media, scrollTo: () => {}, localStorage: { getItem: () => null, setItem: () => {} }, navigator }
  const ctx = vm.createContext({ window, document, navigator, setTimeout, clearTimeout, console, Date, JSON, Math, Promise, localStorage: window.localStorage, crypto: globalThis.crypto })
  vm.runInContext(CHAT_SOURCE, ctx)
  const chat = W.cosChat as any
  chat._state.caps = { dropIt: true, jobs: true, steer: false }
  return { chat, posts, inputs }
}
/** The chat's composer split into its row (cmp-row) and its foot (cc-foot, the tune icon's sheet). */
function parts(html: string) {
  const form = html.slice(html.indexOf('<form class="cc-composer cmp-shell" data-cos-form="chat"'), html.indexOf('</form>') + 7)
  const row = form.slice(form.indexOf('<div class="cc-buttons cmp-row">'), form.indexOf('<div class="cc-foot">'))
  const foot = form.slice(form.indexOf('<div class="cc-foot">'), form.indexOf('<p class="cc-note'))
  return { form, row, foot }
}

describe('7.0.118: the Messages composer is one row, as Sessions', () => {
  for (const coarse of [true, false]) {
    it('the row is clip, words and Ask, with no camera, no tune and no Drop in it (' + (coarse ? 'a phone' : 'a desk') + ')', () => {
      const { chat } = loadChat(coarse)
      const { form, row } = parts(chat._chatSkeleton())
      expect(form, 'the composer is drawn').toContain('<textarea class="field cc-input cmp-field" id="cos-input"')
      expect(form, 'no camera in the Messages composer').not.toContain('cc-camera')
      // Anand slide 3: the camera is the clip menu's Take a photo, on a phone or tablet only.
      expect((form.match(/capture=/g) || []).length).toBe(0)
      expect(row.match(/class="cx-btn cc-attach"/g) || [], 'one clip').toHaveLength(1)
      expect(row).toContain('aria-label="Attach photos, videos or files"')
      expect(row, 'the clip takes photos and videos from the iOS sheet').toMatch(/accept="image\/\*,[^"]*video\/quicktime,\.mov/)
      // Anand slide 5: only the clip and send stay in the box; Model and Effort are on the line under it.
      expect(row).not.toContain('data-cos="menus"')
      expect(row).toContain('data-cos="ask"')
      expect(row, 'Drop takes no slot in the row').not.toContain('data-cos="drop"')
      // Slide 3: the clip's menu items are labels inside it (three on a phone, two on a desk), not controls in the row.
      const menu = row.slice(row.indexOf('<span class="cc-clip-menu"'), row.indexOf('</span></span>') + 14)
      expect(row.replace(menu, '').match(/<(?:button|label)\b/g) || [], 'two controls beside the words (slide 5)').toHaveLength(2)
    })
  }
  it('Drop is a word on the line under the box (Anand slide 4), once, and its line says a drop never sends', () => {
    const { chat } = loadChat(true)
    const html = chat._chatSkeleton(), { form, foot } = parts(html)
    expect(form, 'no Drop inside the box').not.toContain('data-cos="drop"')
    expect(foot).not.toContain('Drop it instead')
    expect(html.match(/data-as="drop"/g) || []).toHaveLength(1)
    // Round two 3: the tooltip is the Drop hint's first form, one phrasing.
    expect(html).toContain('data-as="drop" aria-pressed="false" title="Drop a thought. It is not sent to anyone.">Drop</button>')
    // Slide 5: no tune icon and no sheet; the foot holds only the keyboard help, shown with the reply expanded.
    expect(CMP).toContain(":is(form, div).cmp-shell.cc-composer:not([data-chat-size='full']) > .cc-foot { display: none; }")
  })
  it('Drop drops, by its tap and by Option-Return, and Return still asks', async () => {
    const a = loadChat(true)
    a.chat._chatSkeleton()
    a.inputs['cos-input'] = { value: 'Call the framer on Friday', focus() {} }
    // Anand slide 4 and QA review 8: Drop is chosen on the line under the box, then the round button sends it (no
    // data-cos="drop" control exists any more).
    a.chat.onClick({ getAttribute: (n: string) => (n === 'data-cos' ? 'send-as' : n === 'data-as' ? 'drop' : null), closest: () => null })
    a.chat.onClick({ getAttribute: (n: string) => (n === 'data-cos' ? 'ask' : null), closest: () => ({ getAttribute: () => 'chat' }) })
    await flush()
    expect(a.posts.map(p => p.path)).toContain('/api/drops')
    expect(a.posts.find(p => p.path === '/api/drops')!.body).toMatchObject({ text: 'Call the framer on Friday', source: 'web' })
    const b = loadChat(true)
    b.inputs['cos-input'] = { value: 'Option-Return drops this', focus() {} }
    const field = { classList: { contains: (c: string) => c === 'cc-input' }, closest: () => ({ getAttribute: () => 'chat' }), getAttribute: () => null }
    b.chat.onKey({ target: field, key: 'Enter', altKey: true, preventDefault() {} })
    await flush()
    expect(b.posts.map(p => p.path)).toEqual(['/api/drops'])
  })
  it('the placeholder is short enough for one line in the folded row', () => {
    const { chat } = loadChat(true)
    const ph = /id="cos-input" rows="1" maxlength="2000" placeholder="([^"]*)"/.exec(chat._chatSkeleton())![1]
    // Anand slide 5: with the clip and send alone in the row, the whole hint fits (201 px of 230 at 382 px).
    expect(ph).toBe('Ask COS or drop a thought')
    expect(ph).not.toMatch(/[—→]/)
  })
  it('the clip and send stay 44 px wide while the field can shrink between them', () => {
    const entry = /form\.cc-composer\.cmp-shell > \.cc-entry\s*\{([^}]+)\}/.exec(CMP)?.[1]
    expect(entry).toContain('grid-template-columns: 44px minmax(0, 1fr) 44px')
    expect(entry).toContain("'clip input send'")
    const field = /form\.cc-composer\.cmp-shell \.cc-entry > \.cmp-field\s*\{([^}]+)\}/.exec(CMP)?.[1]
    expect(field).toContain('grid-area: input; min-width: 0;')
    expect(field).toContain('padding-block: calc((44px - 1.4em) / 2)')
    expect(CMP).toContain(':is(form, div).cmp-shell.cc-composer > .cc-foot { order: 5; padding: 4px 6px 2px; flex-wrap: wrap; }')
  })
})
