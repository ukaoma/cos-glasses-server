/**
 * Anand's priority fixes (Dec 2 call with Miles; COS_priority_fixes.pdf, wk49_2026), the reply box in Messages, the COS
 * thread and Ask, and the Today Ask box:
 *  - slide 3: the camera lives inside the clip at every width; a tap on the clip opens a small menu right above it
 *    (Take a photo, Choose a photo, Choose a file).
 *  - slide 4: Ask | Drop in words, on a line under the box (Drop's tray icon read as download, its word only for screen
 *    readers).
 *  - slide 5: only the clip and send stay in the box (no mic: Miles uses iOS's own dictation, and the base has none);
 *    Ask | Drop and the model go on the line under it, so "Ask COS or drop a thought" fits on one line at 382 without the rail.
 *  - slide 6 (Android Chrome phone): no scroll bar line in the field, the icons on one centre line, the clip's ring not
 *    cut off at the top, and the model and effort as one line under the box (slide 5), so no sheet.
 *  - 382 with the rail (field widths: cos-chat.js FIELD WIDTHS, the one statement): the field was 196 px, the hint did not fit and
 *    the line wrapped to two rows. Now the hint is the short form where the whole one does not fit, and the line is one row.
 *  - the lead's regression check: a numbered Reply lost Model and Effort with slide 5. It has them on its line again, and
 *    the model and the effort chosen there reach the request, from the COS thread and from a Reply.
 *  - slide 23 (the Ask box only): the Today Ask box is 44 px tall with an 8 px corner (was 52 and 14). Every other
 *    corner and button height is lane W-B's.
 * The chat runs for real against a small fake DOM (vm), and the clip's menu runs through its own document listeners.
 * A source test cannot see the rendered page: the menu's place on screen and the row's look need a picture check.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const CHAT = read('panes/cos-chat.js'), CMP = read('panes/composer.css'), APP = read('app.js'), APP_CSS = read('app.css'), CHAT_CSS = read('panes/cos-chat.css')
const FONT = readFileSync(join(HERE, 'fonts', 'DMSans.ttf'))
/** A line's advance width in DM Sans (the field's face) at `px`, from the font's own cmap and hmtx (no kerning). */
function textWidth(text: string, px: number) {
  const u16 = (o: number) => FONT.readUInt16BE(o), i16 = (o: number) => FONT.readInt16BE(o), u32 = (o: number) => FONT.readUInt32BE(o)
  const tables: Record<string, number> = {}
  for (let i = 0; i < u16(4); i++) tables[FONT.toString('latin1', 12 + 16 * i, 16 + 16 * i)] = u32(12 + 16 * i + 8)
  const upm = u16(tables.head! + 18), metrics = u16(tables.hhea! + 34), cmap = tables.cmap!
  let sub = -1
  for (let i = 0; i < u16(cmap + 2); i++) { const at = cmap + u32(cmap + 4 + 8 * i + 4); if (u16(at) === 4) { sub = at; break } }
  const seg = u16(sub + 6) / 2, ends = sub + 14, starts = ends + 2 * seg + 2, deltas = starts + 2 * seg, offs = deltas + 2 * seg
  const glyph = (c: number) => {
    for (let s = 0; s < seg; s++) {
      if (u16(ends + 2 * s) < c) continue
      if (u16(starts + 2 * s) > c) return 0
      const ro = u16(offs + 2 * s)
      if (!ro) return (c + i16(deltas + 2 * s)) & 0xffff
      const g = u16(offs + 2 * s + ro + 2 * (c - u16(starts + 2 * s)))
      return g ? (g + i16(deltas + 2 * s)) & 0xffff : 0
    }
    return 0
  }
  let w = 0
  for (const ch of text) w += u16(tables.hmtx! + 4 * Math.min(glyph(ch.codePointAt(0)!), metrics - 1))
  return w * px / upm
}

type Listener = (e: any) => void
function loadChat(coarse: boolean, o: { dropIt?: boolean; dom?: Record<string, any>; style?: Record<string, string>; canvas?: unknown; vv?: unknown } = {}) {
  const listeners: Record<string, Listener[]> = {}
  const posts: Array<{ path: string; body: any }> = []
  const inputs: Record<string, { value: string; focus: () => void }> = {}
  const scrolls: number[] = []
  const routes: Array<(r: unknown) => void> = []
  const W: Record<string, unknown> = {
    $: () => null, esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    toast: () => {}, autoGrow: () => {}, md: (s: unknown) => String(s), structureLensAnswer: (s: string) => s, skeletonRows: () => '',
    toDate: (s: string) => new Date(s), readStore: () => ({}), writeStore: () => {},
    parseRoute: () => ({ pane: 'messages', args: ['cos'] }), go: () => {}, showAuth: () => {}, onRoute: (fn: (r: unknown) => void) => { routes.push(fn) },
    // An Ask is admitted and then waits (its answer is not what these tests read).
    api: (path: string, opts?: { method?: string; body?: unknown }) => { if (opts?.method === 'POST') posts.push({ path, body: opts.body }); return path === '/api/query-jobs' ? new Promise(() => {}) : Promise.resolve({}) },
  }
  const dom = o.dom || {}
  const media = (q: string) => ({ matches: coarse && /pointer: coarse/.test(q), addEventListener: () => {} })
  const document = {
    addEventListener: (t: string, fn: Listener) => { (listeners[t] ??= []).push(fn) },
    querySelectorAll: (s: string) => dom['all ' + s] || [], querySelector: (s: string) => dom[s] || null,
    getElementById: (id: string) => (inputs[id] ??= { value: '', focus() {} }),
    activeElement: null as unknown, hidden: false, body: { scrollHeight: 0 }, scrollingElement: { scrollHeight: 2000 },
    createElement: (tag: string) => (tag === 'canvas' && o.canvas ? { getContext: () => o.canvas } : { setAttribute() {}, classList: { add() {} } }),
  }
  const window = { COSWeb: W, matchMedia: media, scrollTo: (_x: number, y: number) => { scrolls.push(y) }, scrollY: 1240, innerWidth: 390, innerHeight: 760,
    getComputedStyle: () => o.style || {}, visualViewport: o.vv, localStorage: { getItem: () => null, setItem: () => {} }, navigator: { userAgent: 'test', maxTouchPoints: coarse ? 5 : 0 } }
  const ctx = vm.createContext({ window, document, navigator: window.navigator, setTimeout, clearTimeout, console, Date, JSON, Math, Promise, localStorage: window.localStorage, crypto: globalThis.crypto })
  vm.runInContext(CHAT, ctx)
  const chat = W.cosChat as any
  chat._state.caps = { dropIt: o.dropIt ?? true, jobs: true, steer: false }
  const fire = (type: string, e: any) => (listeners[type] || []).forEach(fn => fn(e))
  const route = (pane: string, args: string[]) => routes.forEach(fn => fn({ pane, args }))
  return { chat, kit: chat.attach, fire, document, posts, inputs, scrolls, W, route }
}
const flush = () => new Promise(r => setTimeout(r, 0))
/** A tap on an element the chat reads by its attributes (messages.js hands each [data-cos] tap to onClick). */
const tapOn = (attrs: Record<string, string>) => ({ getAttribute: (n: string) => attrs[n] ?? null, closest: () => null, tagName: 'BUTTON' })
/** The Messages composer's form, the line after it, and what is in the row. */
function chatParts(html: string) {
  const form = html.slice(html.indexOf('<form class="cc-composer cmp-shell" data-cos-form="chat"'), html.indexOf('</form>') + 7)
  const after = html.slice(html.indexOf('</form>') + 7)
  const line = after.slice(0, after.indexOf('</section>'))
  const row = form.slice(form.indexOf('<div class="cc-buttons cmp-row">'), form.indexOf('<div class="cc-foot">'))
  return { form, line, row }
}

/** A clip, its menu and three inputs, as clipHtml draws them, with the boxes clipPlace reads. */
function clipDom(o: { top?: number; offset?: [number, number]; disabled?: boolean } = {}) {
  const attrs: Record<string, string> = { 'aria-expanded': 'false' }
  let focused = ''
  const menu: any = { hidden: true, isConnected: true, style: {} as Record<string, string> }
  const wrap: any = { querySelector: (s: string) => (s === '[data-clip-menu]' ? menu : null) }
  const btn: any = {
    isConnected: true, getClientRects: () => [1], focus: () => { focused = 'clip' },
    getBoundingClientRect: () => ({ top: o.top ?? 600, bottom: (o.top ?? 600) + 44, left: 20, right: 64 }),
    setAttribute: (k: string, v: string) => { attrs[k] = v }, getAttribute: (k: string) => attrs[k] ?? null,
    closest: (s: string) => (s === '[data-clip-open]' ? btn : s === '.cc-clip' ? wrap : null),
  }
  const inputs = ['Take a photo', 'Choose a photo', 'Choose a file'].map(name => {
    const on: Record<string, Array<() => void>> = {}
    return {
      name, type: 'file', disabled: !!o.disabled, focus: () => { focused = name },
      closest: (s: string) => (s === '[data-clip-menu]' ? menu : null),
      addEventListener: (t: string, fn: () => void) => { (on[t] ??= []).push(fn) },
      removeEventListener: (t: string, fn: () => void) => { on[t] = (on[t] || []).filter(x => x !== fn) },
      emit: (t: string) => [...(on[t] || [])].forEach(fn => fn()), on,
    }
  })
  const [ox, oy] = o.offset ?? [0, 0]
  menu.querySelectorAll = (s: string) => (s === 'input[type="file"]' ? inputs : [])
  menu.querySelector = (s: string) => (s === 'input:not([disabled])' ? inputs.find(i => !i.disabled) ?? null : null)
  // A transformed sheet moves a fixed box: 0,0 lands at ox,oy.
  menu.getBoundingClientRect = () => ({ left: ox + (parseFloat(menu.style.left) || 0), top: oy + (parseFloat(menu.style.top) || 0), width: 184, height: 140 })
  const outside = { closest: () => null }
  return { btn, menu, inputs, outside, attrs, focused: () => focused }
}

describe('slide 3: the camera lives inside the clip, at every width', () => {
  it('on a phone or the Duo the clip holds Take a photo, Choose a photo and Choose a file, in that order', () => {
    const { kit } = loadChat(true)
    const html = kit.clipHtml('data-x-file')
    expect(html.match(/data-clip-open/g) || [], 'one clip button').toHaveLength(1)
    // QA review 3: the clip says it opens a menu, and which one.
    const open = /<button type="button" class="cx-btn cc-attach" data-clip-open aria-haspopup="true" aria-controls="(cc-clip-menu-\d+)" aria-expanded="false"/.exec(html)
    expect(open, 'the clip button').not.toBeNull()
    expect(html, 'the menu starts closed, under the id the clip names').toContain('class="cc-clip-menu" id="' + open![1] + '" data-clip-menu role="group" aria-label="Attach photos or files" hidden>')
    expect(kit.clipHtml('data-x-file'), 'each clip its own menu id').not.toContain('aria-controls="' + open![1] + '"')
    const items = [...html.matchAll(/<label class="cc-clip-item">.*?<span>([^<]+)<\/span><input ([^>]*)><\/label>/g)].map(m => [m[1], m[2]])
    expect(items.map(i => i[0])).toEqual(['Take a photo', 'Choose a photo', 'Choose a file'])
    expect(items[0]![1]).toBe('type="file" class="cc-file" accept="image/*" capture="environment" data-x-file aria-label="Take a photo"')
    expect(items[1]![1]).toBe('type="file" class="cc-file" multiple accept="image/*,.heic,.heif,video/mp4,.mp4,video/quicktime,.mov" data-x-file aria-label="Choose a photo"')
    expect(items[2]![1]).toBe('type="file" class="cc-file" multiple accept="' + kit.accept + '" data-x-file aria-label="Choose a file"')
    expect(html, 'the icons are in the sprite').toContain('#i-camera')
    expect(html).toContain('#i-photo')
    expect(html).toContain('#i-doc')
  })
  it('a desk with a mouse has no Take a photo (a desktop browser would open a second file picker under that name)', () => {
    const { kit } = loadChat(false)
    const html = kit.clipHtml('data-x-file')
    expect(html).not.toContain('capture=')
    expect([...html.matchAll(/<span>([^<]+)<\/span><input /g)].map(m => m[1])).toEqual(['Choose a photo', 'Choose a file'])
  })
  it('a session turn takes any file: Choose a file has no accept list, the photo picker keeps its own', () => {
    const { kit } = loadChat(true)
    const html = kit.clipHtml('data-sx-file', { any: 64 * 1048576 })
    expect(html).toContain('aria-label="Attach photos or files, up to 5, 64 MB each"')
    expect(html).toContain('class="cc-file" multiple data-sx-file aria-label="Choose a file"')
  })
  it('no camera beside the clip, at any width: cameraHtml draws nothing for its callers', () => {
    for (const coarse of [true, false]) expect(loadChat(coarse).kit.cameraHtml('data-ask-file')).toBe('')
    const { chat } = loadChat(true)
    const form = chat._chatSkeleton()
    expect(form).not.toContain('cc-camera')
    expect(form.match(/data-clip-open/g) || []).toHaveLength(1)
    expect(CMP, 'no width rule hides a camera any more').not.toContain('.cc-camera { display: none; }')
  })
  it('a tap opens the menu right above the clip, a second tap closes it', () => {
    const { fire } = loadChat(true), d = clipDom()
    fire('click', { target: d.btn, detail: 1 })
    expect(d.menu.hidden).toBe(false)
    expect(d.attrs['aria-expanded']).toBe('true')
    expect([d.menu.style.left, d.menu.style.top], 'left on the clip, 6 px above it').toEqual(['20px', 600 - 140 - 6 + 'px'])
    expect(d.focused(), 'a tap leaves focus where it was').toBe('')
    fire('click', { target: d.btn, detail: 1 })
    expect(d.menu.hidden).toBe(true)
    expect(d.attrs['aria-expanded']).toBe('false')
  })
  it('with no room above, it opens below the clip; inside a moved sheet it still lands on the clip', () => {
    const a = loadChat(true), low = clipDom({ top: 60 })
    a.fire('click', { target: low.btn, detail: 1 })
    expect(low.menu.style.top).toBe(60 + 44 + 6 + 'px')
    const b = loadChat(true), moved = clipDom({ offset: [10, 50] })
    b.fire('click', { target: moved.btn, detail: 1 })
    expect([moved.menu.style.left, moved.menu.style.top]).toEqual([20 - 10 + 'px', 600 - 140 - 6 - 50 + 'px'])
  })
  it('a tap outside or Escape closes it (Escape hands focus back to the clip); a tap inside keeps it until the choice', async () => {
    const { fire } = loadChat(true), d = clipDom()
    fire('click', { target: d.btn, detail: 1 })
    fire('pointerdown', { target: d.inputs[1] })
    expect(d.menu.hidden, 'a press on a choice keeps it').toBe(false)
    fire('click', { target: d.inputs[1], detail: 1 })
    await new Promise(r => setTimeout(r, 0))
    expect(d.menu.hidden, 'QA review 13: still rendered while the picker opens').toBe(false)
    d.inputs[1]!.emit('change')
    expect(d.menu.hidden, 'the choice is in; the menu goes').toBe(true)
    expect(d.focused(), 'QA review 3: focus back on the clip, not on an input in a hidden menu').toBe('clip')
    fire('click', { target: d.btn, detail: 1 })
    fire('pointerdown', { target: d.outside })
    expect(d.menu.hidden).toBe(true)
    fire('click', { target: d.btn, detail: 1 })
    let prevented = false
    fire('keydown', { key: 'Escape', preventDefault: () => { prevented = true } })
    expect([d.menu.hidden, prevented, d.focused()]).toEqual([true, true, 'clip'])
    fire('click', { target: d.btn, detail: 1 })
    fire('focusin', { target: d.inputs[2] })
    expect(d.menu.hidden, 'focus on a choice keeps it').toBe(false)
    fire('focusin', { target: d.outside })
    expect(d.menu.hidden, 'Tab past the last choice closes it').toBe(true)
  })
  it('from a key, the first choice takes focus; a full clip opens nothing', () => {
    const a = loadChat(true), d = clipDom()
    a.fire('click', { target: d.btn, detail: 0 })
    expect(d.focused()).toBe('Take a photo')
    const b = loadChat(true), full = clipDom({ disabled: true })
    b.fire('click', { target: full.btn, detail: 1 })
    expect([full.menu.hidden, full.attrs['aria-expanded']]).toEqual([true, 'false'])
  })
  it('the menu is fixed to the screen, so a scrolling reply box cannot clip it, and its closed state is hidden', () => {
    expect(CMP).toContain('.cc-clip { display: contents; }')
    expect(CMP).toContain('.cc-clip-menu { position: fixed; z-index: 40; display: grid;')
    expect(CMP).toContain('.cc-clip-menu[hidden] { display: none; }')
    expect(CMP, 'each choice is a 44 px row').toMatch(/\.cc-clip-item \{ position: relative; display: flex; align-items: center; gap: 10px; min-height: 44px;/)
  })
  it('the rail\'s Attach opens the same menu, in Messages and in a Sessions reader', () => {
    // Merge of slide 3 with slide 11: the entry opens the clip's menu AND is bar-only on the folded Duo (rail: false).
    expect(APP).toContain("{ label: 'Attach a file', icon: 'clip', go: '#pane-messages .cc-composer [data-clip-open]', bar: true, rail: false }")
    expect(APP).toContain("attachOpen(document.querySelector('#session-clip [data-clip-open]'), function () {")
    expect(APP).not.toContain('label:not(.cc-camera) [data-cos-file]')
  })
})

describe('slide 4: Ask | Drop in words, on a line under the box', () => {
  it('the line follows the box, outside it: Ask and Drop as words, Ask chosen, Drop says it never sends', () => {
    const { chat } = loadChat(true)
    const { form, line } = chatParts(chat._chatSkeleton())
    expect(line.startsWith('<div class="cc-sendline" data-cos-line><span class="cc-mode" role="group" aria-label="Send as">'), line).toBe(true)
    expect(line).toContain('<button type="button" class="cc-mode-btn" data-cos="send-as" data-as="ask" aria-pressed="true">Ask</button>')
    expect(line).toContain('<button type="button" class="cc-mode-btn" data-cos="send-as" data-as="drop" aria-pressed="false" title="Drop a thought. It is not sent to anyone.">Drop</button>')
    expect(form, 'no Drop inside the box, by word or by icon').not.toMatch(/data-cos="drop"|cmp-i-drop|Drop it instead/)
    expect(line, 'the words are on screen, not only for screen readers').not.toContain('sr-only')
  })
  it('no Drop on this Mac (Ask only), no switch; a numbered Reply\'s line has Model and Effort and never Ask | Drop', () => {
    const { chat } = loadChat(true, { dropIt: false })
    expect(chatParts(chat._chatSkeleton()).line).not.toContain('data-cos="send-as"')
    expect(CHAT.slice(CHAT.indexOf('  function replyHtml(key, turn) {'), CHAT.indexOf('  function replyFeedHtml(key) {'))).toContain("composerHtml(k, { drop: false")
    // The lead's regression check: a Reply keeps Model and Effort (base drew them in its foot); Ask | Drop is the thread's.
    expect(CHAT).toContain("'</form>' + lineHtml(k === CHAT && drop);")
  })
  it('Drop chosen: the round button and Return drop; Option-Return always drops; Ask chosen again, Return asks', async () => {
    const pressed: Record<string, string> = {}
    const mode = (as: string) => ({ getAttribute: (n: string) => (n === 'data-as' ? as : null), setAttribute: (_k: string, v: string) => { pressed[as] = v } })
    const a = loadChat(true, { dom: { 'all [data-cos="send-as"]': [mode('ask'), mode('drop')] } })
    a.chat._chatSkeleton()
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    expect(pressed).toEqual({ ask: 'false', drop: 'true' })
    a.inputs['cos-input'] = { value: 'Call the framer on Friday', focus() {} }
    a.chat.onClick(tapOn({ 'data-cos': 'ask' }))
    await flush()
    expect(a.posts.map(p => p.path)).toEqual(['/api/drops'])
    expect(a.posts[0]!.body).toMatchObject({ text: 'Call the framer on Friday', source: 'web' })
    const b = loadChat(true)
    const field = { classList: { contains: (c: string) => c === 'cc-input' }, closest: () => ({ getAttribute: () => 'chat' }), getAttribute: () => null }
    b.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    b.inputs['cos-input'] = { value: 'Return drops this', focus() {} }
    b.chat.onKey({ target: field, key: 'Enter', preventDefault() {} })
    await flush()
    expect(b.posts.map(p => p.path)).toEqual(['/api/drops'])
    const c = loadChat(true)
    c.inputs['cos-input'] = { value: 'Option-Return drops this', focus() {} }
    c.chat.onKey({ target: field, key: 'Enter', altKey: true, preventDefault() {} })
    await flush()
    expect(c.posts.map(p => p.path)).toEqual(['/api/drops'])
    c.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'ask' }))
    c.inputs['cos-input'] = { value: 'What is on today?', focus() {} }
    c.chat.onKey({ target: field, key: 'Enter', preventDefault() {} })
    await flush()
    expect(c.posts.map(p => p.path), 'Return asks').toEqual(['/api/drops', '/api/query-jobs'])
  })
  it('Drop is for one message (the lead): once a drop is sent the next send asks, and leaving the thread puts it back on Ask', async () => {
    const pressed: Record<string, string> = {}
    const mode = (as: string) => ({ getAttribute: (n: string) => (n === 'data-as' ? as : null), setAttribute: (_k: string, v: string) => { pressed[as] = v } })
    const a = loadChat(true, { dom: { 'all [data-cos="send-as"]': [mode('ask'), mode('drop')] } })
    a.chat._chatSkeleton()
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    a.inputs['cos-input'] = { value: 'Call the framer on Friday', focus() {} }
    a.chat.onClick(tapOn({ 'data-cos': 'ask' }))
    await flush(); await flush()
    expect(a.posts.map(p => p.path)).toEqual(['/api/drops'])
    expect([a.chat._state.sendAs, pressed]).toEqual(['ask', { ask: 'true', drop: 'false' }])
    a.inputs['cos-input'] = { value: 'What is on today?', focus() {} }
    a.chat.onClick(tapOn({ 'data-cos': 'ask' }))
    await flush()
    expect(a.posts.map(p => p.path), 'the next send is an ask, not a second drop').toEqual(['/api/drops', '/api/query-jobs'])
    // Drop chosen, then he leaves the thread (the chat is mounted hidden): back on Ask.
    const b = loadChat(true)
    b.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    expect(b.chat._state.sendAs).toBe('drop')
    b.chat.mount({ innerHTML: '', querySelector: () => null }, false)
    expect(b.chat._state.sendAs).toBe('ask')
    // A drop that fails keeps Drop chosen, so Retry drops.
    expect(CHAT.slice(CHAT.indexOf('  function doDrop() {'), CHAT.indexOf('  function doDrop() {') + 2600).match(/setSendAs\('ask'\)/g) || []).toHaveLength(1)
  })
  it('the round button says what it does: Drop with Drop chosen (waiting for words), Ask otherwise', () => {
    const send = { disabled: false, textContent: '' }
    const form = { querySelector: (s: string) => (s === '[data-cos="ask"]' ? send : null), querySelectorAll: () => [] }
    const a = loadChat(true, { dom: { '[data-cos-form="chat"]': form } })
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    expect([send.textContent, send.disabled]).toEqual(['Drop', true])
    a.inputs['cos-input'] = { value: 'A thought', focus() {} }
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    expect([send.textContent, send.disabled]).toEqual(['Drop', false])
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'ask' }))
    expect([send.textContent, send.disabled]).toEqual(['Ask', false])
  })
  it('the line: two words with a rule between, whose words take 44 px of tap, hidden with the box when the grip folds it or an Answer has the keyboard', () => {
    expect(CMP).toContain('.cc-sendline { display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: 0 8px; min-height: 44px; margin: 0;')
    expect(CMP).toContain(".cc-sendline:empty, .chat-divider-dock[data-chat-size='focus'] + .cc-sendline { display: none; }")
    expect(CMP).toContain('@media (min-width: 860px) { html.kb-rr .msg-right .cc-composer[data-cos-form="chat"] + .cc-sendline { display: none; } }')
    expect(CMP).toContain(".cc-mode-btn::before { content: ''; position: absolute; left: 0; top: 50%; width: max(44px, 100%); height: 44px; transform: translateY(-50%); }")
    // The lead (house rule): not a pill with the chosen side filled. Words, a thin rule, no border, no fill; the chosen
    // word ink and semibold, the other muted, never orange.
    expect(CMP).toContain(".cc-mode { display: inline-flex; flex: none; align-items: center; margin: 0; padding: 0; border: 0; background: transparent; }")
    expect(CMP).toContain('.cc-mode-btn + .cc-mode-btn { border-left: 1px solid var(--btn-border); }')
    expect(CMP).toContain(".cc-mode-btn[aria-pressed='true'] { color: var(--ink); font-weight: 600; }")
    expect(CMP).toContain('color: var(--sub); font: 500 13px/18px var(--body); }')
    const mode = CMP.slice(CMP.indexOf('.cc-mode {'), CMP.indexOf('.cc-mode-btn:focus-visible'))
    expect(mode, 'no pill, no fill, no orange').not.toMatch(/border-radius: 999px|background: var\(--ink\)|color: var\(--(?:accent|link|hot)\)/)
    expect(CMP).toContain('.cc-mode-btn:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: 4px; }')
  })
  it('after the keyboard, the dock (box and line) is what meets the bottom of the screen, so a reader up the page stays put', () => {
    const dock = { getBoundingClientRect: () => ({ bottom: 760 }) }
    const form = { getBoundingClientRect: () => ({ bottom: 716 }), closest: (s: string) => (s === '.cc-reply-dock' ? dock : null) }
    const a = loadChat(true, { dom: { '[data-cos-form="chat"]': form } })
    a.fire('focusin', { target: { closest: () => ({ getAttribute: () => 'chat' }) } })
    expect(a.chat._settle()).toBe(false)
    expect(a.scrolls).toEqual([])
  })
})

describe('slide 5: only the clip and send stay in the box; Ask | Drop and the model go on the line under it', () => {
  for (const coarse of [true, false]) {
    it('the box: the clip, the words and one round send, nothing else (' + (coarse ? 'a phone' : 'a desk') + ')', () => {
      const { chat } = loadChat(coarse)
      const { form, row } = chatParts(chat._chatSkeleton())
      const menu = row.slice(row.indexOf('<span class="cc-clip-menu"'), row.indexOf('</span></span>') + 14)
      const controls = [...row.replace(menu, '').matchAll(/<(?:button|label)\b[^>]*>/g)].map(m => m[0])
      expect(controls.map(c => c.replace(/ aria-controls="cc-clip-menu-\d+"/, ''))).toEqual(['<button type="button" class="cx-btn cc-attach" data-clip-open aria-haspopup="true" aria-expanded="false" title="Attach photos, videos or files">',
        '<button type="button" class="cx-btn primary cc-ask cmp-go" data-cos="ask">'])
      expect(form, 'no tune icon, no Model or Effort, no mic in the box').not.toMatch(/cmp-i-tune|data-cos="menus"|data-cos-model|data-cos-effort|mic/i)
    })
  }
  it('the line: Ask | Drop at its start, then the model and the effort, each a picker over its own words', () => {
    const { chat } = loadChat(true)
    chat._state.models = [{ value: 'sonnet', label: 'Claude Sonnet', available: true }]
    chat._state.model = 'sonnet'
    const { line } = chatParts(chat._chatSkeleton())
    expect(line.indexOf('data-cos="send-as"'), 'the switch first').toBeLessThan(line.indexOf('data-cos-model-slot'))
    expect(line).toContain('<span class="cc-picks" data-cos-model-slot title="Model and effort: Claude Sonnet, default">')
    expect(line).toContain('<span class="cc-pick"><span class="cc-pick-text" data-cos-pick="model" aria-hidden="true"><span class="cc-pick-brand">Claude </span>Sonnet</span><select class="cc-pick-sel" data-cos-model aria-label="Model for Ask">')
    expect(line).toContain('<span class="cc-pick-dot" aria-hidden="true">·</span>')
    // QA review 8: the chevron inside the effort's picker, before its select.
    expect(line).toContain('<span class="cc-pick"><span class="cc-pick-text" data-cos-pick="effort" aria-hidden="true">Default effort</span><svg class="icon cc-pick-chev" aria-hidden="true"><use href="#i-chev"/></svg><select class="cc-pick-sel" data-cos-effort aria-label="Effort for Ask">')
  })
  it('Model and Effort are on the line before the Mac\'s list is read (Default), and with no Drop on this Mac', () => {
    const { chat } = loadChat(true, { dropIt: false })
    expect(chat._state.models).toBeNull()
    const { line } = chatParts(chat._chatSkeleton())
    expect(line).not.toContain('data-cos="send-as"')
    expect(line).toContain('data-cos-pick="model" aria-hidden="true">Default model</span><select class="cc-pick-sel" data-cos-model aria-label="Model for Ask"><option value="">Default</option></select>')
    expect(line).toContain('<option value="high">High</option>')
  })
  it('the hint: "Ask COS or drop a thought" with Drop on this Mac, "Ask COS" without', () => {
    const ph = (dropIt: boolean) => /id="cos-input" rows="1" maxlength="2000" placeholder="([^"]*)"/.exec(loadChat(true, { dropIt }).chat._chatSkeleton())![1]
    expect([ph(true), ph(false)]).toEqual(['Ask COS or drop a thought', 'Ask COS'])
  })
  it('382 without the rail: the whole hint fits on one line in the field (the box\'s own padding, two 44 px icons and their gaps)', () => {
    const gutter = Number(/--gutter: (\d+)px;/.exec(APP_CSS)![1])
    const shell = /:is\(form, div\)\.cmp-shell \{\n\s*display: flex; flex-wrap: wrap; align-items: flex-end; gap: (\d+)px; flex-direction: row; padding: (\d+)px;[^}]*border: (\d+)px solid/.exec(CMP)!
    const fieldPad = Number(/\.cmp-field \{\n[^}]*padding: 11px (\d+)px;/.exec(CMP)![1])
    const { chat } = loadChat(true)
    const { row } = chatParts(chat._chatSkeleton())
    const menu = row.slice(row.indexOf('<span class="cc-clip-menu"'), row.indexOf('</span></span>') + 14)
    const icons = (row.replace(menu, '').match(/<button\b/g) || []).length
    const [gap, pad, border] = [Number(shell[1]), Number(shell[2]), Number(shell[3])]
    const field = 382 - 2 * gutter - 2 * (pad + border) - icons * 44 - icons * gap
    const room = field - 2 * fieldPad, words = textWidth('Ask COS or drop a thought', 16)
    expect(icons).toBe(2)
    expect(Math.round(words), 'the hint at 16 px').toBe(201)
    expect(room, 'room in the field for the hint at 382 without the rail').toBeGreaterThanOrEqual(words)
    expect(field, '246 px, as FIELD WIDTHS says').toBe(246)
    expect(CHAT).toContain("// 246 and 196; 390, 254 and 204; 449 or 450, 313 or 314 and 264.")
    expect(field, 'the field keeps its 160 px floor').toBeGreaterThanOrEqual(160)
  })
  it('the keyboard help stays in the box\'s foot, shown with the reply expanded; the line\'s pickers are 44 px and 16 px type', () => {
    expect(CMP).toContain(":is(form, div).cmp-shell.cc-composer:not([data-chat-size='full']) > .cc-foot { display: none; }")
    expect(CMP).toContain('.cc-pick { position: relative; display: inline-flex; flex: none; align-items: center; min-width: 0; min-height: 44px; }')
    expect(CMP).toMatch(/\.cc-pick-sel \{ position: absolute; inset: 0;[^}]*opacity: 0; font-size: 16px;/)
    expect(CMP).toContain(':is(form, div).cmp-shell.cc-composer > .cmp-field { min-width: min(160px, calc(100% - 92px));')
  })
})

describe('slide 6: the reply row on a phone', () => {
  it('1: the field\'s scroll bar is hidden on a touch screen (the grey line); the field still scrolls past 140 px', () => {
    const touch = CMP.slice(CMP.indexOf('@media (pointer: coarse) {'))
    expect(touch).toMatch(/^@media \(pointer: coarse\) \{\n  :is\(form, div\)\.cmp-shell \.cmp-field \{ scrollbar-width: none; \}\n  :is\(form, div\)\.cmp-shell \.cmp-field::-webkit-scrollbar \{ display: none; \}\n\}/)
    expect(CMP).toContain('min-height: 44px; max-height: 140px;')
    expect(CMP, 'not turned off').not.toMatch(/\.cmp-field \{[^}]*overflow: hidden/)
  })
  it('2: the row is two 44 px icons on the box\'s foot with no margin to lift one, and one line of words is 44 px too', () => {
    expect(CMP).toContain(':is(form, div).cmp-shell {\n  display: flex; flex-wrap: wrap; align-items: flex-end;')
    expect(CMP).toContain(':is(form, div).cmp-shell :is(.cc-attach, .cc-camera) {\n  order: 1; flex: none; display: grid; place-items: center; width: 44px; height: 44px; min-height: 44px; margin: 0; padding: 0;')
    expect(CMP).toContain(':is(form, div).cmp-shell .cmp-go {\n  order: 4; flex: none; position: relative; width: 44px; height: 44px; min-height: 44px; min-width: 0; padding: 0; margin: 0;')
    expect(CMP).toContain('padding-block: calc((44px - 1.4em) / 2); }')
    expect(CMP, 'the clip in its light circle, as drawn').toContain(':is(form, div).cmp-shell.cc-composer .cc-attach { background: var(--qopen); }')
    expect(CHAT, 'no icon besides the clip and send in the row').not.toMatch(/cmp-icon cmp-i-(?:tune|drop)/)
  })
  it('3: the clip\'s ring is drawn inside it, for the keyboard only, so the grip above the box cannot cut it off', () => {
    // Second review: two rules, so a browser without :has() keeps the plain one.
    expect(CHAT_CSS).toContain('.cc-attach:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }')
    expect(CHAT_CSS).toContain('.cc-attach:has(.cc-file:focus-visible) { outline: 2px solid var(--accent); outline-offset: -2px; }')
    expect(CHAT_CSS).not.toContain('.cc-attach:focus-within')
    for (const css of [CHAT_CSS, CMP]) expect(css).not.toMatch(/\.cc-attach[^{]*\{[^}]*outline-offset: [1-9]/)
  })
  it('4: Model and Effort are the line under the box, so nothing opens a sheet without them', () => {
    expect(CHAT).not.toContain('data-cos="menus"')
    expect(CHAT).not.toContain('toggleMenus')
    expect(CMP).not.toContain('.cc-me')
    const { chat } = loadChat(true)
    const { line } = chatParts(chat._chatSkeleton())
    expect(line).toContain('data-cos-model aria-label="Model for Ask"')
    expect(line).toContain('data-cos-effort aria-label="Effort for Ask"')
  })
})

describe('slide 23: the Today Ask box is 44 px with an 8 px corner', () => {
  const rules = (sel: string) => [...APP_CSS.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(new RegExp('(?:^|[}\\s])' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'g'))].map(m => m[1]!)
  it('44 px tall and an 8 px corner, and no shorter-screen or wider rule sets another height or corner', () => {
    // The base rule, the short-screen step and the two wide-head widths (a later one can only narrow or move it).
    const all = rules('.ask-bar')
    expect(all.length).toBe(4)
    expect(all[0]).toMatch(/min-height: 44px;/)
    // QA review 7: the one-corner token (8 px), not the literal.
    expect(all[0]).toMatch(/border-radius: var\(--radius\);/)
    expect(APP_CSS).toMatch(/--radius: 8px;/)
    for (const d of all.slice(1)) expect(d).not.toMatch(/height|border-radius/)
    expect(APP_CSS.match(/\.ask-bar[^{]*\{[^}]*(?:min-height: (?:46|52)px|border-radius: 14px)/g), 'the old 52, 46 and 14 are gone').toBeNull()
    expect(CMP, 'the clip menu takes the same token').toMatch(/\.cc-clip-menu \{[^}]*border-radius: var\(--radius\);/)
  })
})

describe('382 with the rail and the other widths: the hint shows whole and the line under the box is one row', () => {
  // Field widths as cos-chat.js FIELD WIDTHS states them (the one statement; Codex's WebKit runs measured 196, 204, 313).
  const SIZES: Array<[string, number]> = [['382 without the rail', 246], ['382 with the rail', 196], ['390 without the rail', 254], ['390 with the rail', 204],
    ['449 without the rail', 313], ['450 with the rail', 264]]
  const FORMS = ['Ask COS or drop a thought', 'Ask or drop a thought', 'Ask or drop']
  const field = (width: number, placeholder: string) => {
    const attrs: Record<string, string> = { placeholder, 'data-hints': FORMS.join('|') }
    return { clientWidth: width, value: '', focus() {}, getAttribute: (k: string) => attrs[k] ?? null, setAttribute: (k: string, v: string) => { attrs[k] = v }, attrs }
  }
  const canvas = { font: '', measureText: (t: string) => ({ width: textWidth(t, Number(/(\d+(?:\.\d+)?)px/.exec(canvas.font)![1])) }) }
  const style = { paddingLeft: '8px', paddingRight: '8px', fontStyle: 'normal', fontWeight: '400', fontSize: '16px', fontFamily: "'DM Sans', sans-serif" }
  it('the box carries its hint\'s forms, whole to shortest: "Ask COS or drop a thought", "Ask or drop a thought", "Ask or drop"', () => {
    const { chat } = loadChat(true)
    expect(chat._chatSkeleton()).toContain('placeholder="Ask COS or drop a thought" aria-label="Message to COS" data-hints="Ask COS or drop a thought|Ask or drop a thought|Ask or drop"' +
      ' data-hints-drop="Drop a thought. It is not sent to anyone.|Drop a thought. Not sent to anyone.|Drop. Not sent to anyone.|Drop, not sent.">')
    expect(loadChat(true, { dropIt: false }).chat._chatSkeleton(), 'Ask only: one short hint, nothing to swap').not.toContain('data-hints')
  })
  for (const [name, width] of SIZES) {
    it('at ' + name + ' (field ' + width + ' px) the hint the box shows fits on one line in it', () => {
      const a = loadChat(true, { style, canvas })
      const f = field(width, 'Ask COS or drop a thought')
      a.inputs['cos-input'] = f
      a.chat._fitHint()
      const shown = f.attrs.placeholder!, room = width - 16
      expect(textWidth(shown, 16) + 2, shown + ' in ' + room + ' px').toBeLessThanOrEqual(room)
      // The whole hint wherever it fits: only the two rail sizes need the short form.
      expect(shown).toBe(FORMS.find(t => textWidth(t, 16) + 2 <= room))
      expect(shown).toBe(width - 16 >= textWidth('Ask COS or drop a thought', 16) + 2 ? 'Ask COS or drop a thought' : 'Ask or drop a thought')
    })
  }
  it('382 with the rail: the short form, and back to the whole hint when the box is wider', () => {
    const a = loadChat(true, { style, canvas })
    const f = field(196, 'Ask COS or drop a thought')
    a.inputs['cos-input'] = f
    a.chat._fitHint()
    expect(f.attrs.placeholder).toBe('Ask or drop a thought')
    f.clientWidth = 254; a.chat._fitHint()
    expect(f.attrs.placeholder).toBe('Ask COS or drop a thought')
    f.clientWidth = 0; a.chat._fitHint()
    expect(f.attrs.placeholder, 'a hidden pane decides nothing').toBe('Ask COS or drop a thought')
  })
  it('at his 0.85 Safari zoom (18.8 px words, 172 px of room) the short form is too long, so the box steps down to "Ask or drop"', () => {
    const zoom = { ...style, fontSize: '18.8px' }
    const a = loadChat(true, { style: zoom, canvas })
    const f = field(188, 'Ask COS or drop a thought')
    a.inputs['cos-input'] = f
    a.chat._fitHint()
    expect(Math.round(textWidth('Ask or drop a thought', 18.8)), 'the short form at 18.8 px').toBe(193)
    expect(f.attrs.placeholder).toBe('Ask or drop')
    expect(textWidth('Ask or drop', 18.8) + 2, 'measured, never cut').toBeLessThanOrEqual(172)
    // Wider at the same zoom, the box climbs back up to the first form that fits.
    f.clientWidth = 248; a.chat._fitHint()
    expect(f.attrs.placeholder).toBe('Ask or drop a thought')
    f.clientWidth = 300; a.chat._fitHint()
    expect(f.attrs.placeholder).toBe('Ask COS or drop a thought')
    expect(APP, 'a new field size (the zoom) fits the hint again').toContain("var cc = window.COSWeb && window.COSWeb.cosChat; if (cc && cc.fitHint) cc.fitHint();")
    expect(CHAT).toContain('fitHint: fitHint,')
  })
  it('an empty box takes its height again with the hint it shows: 44 px with the clip and send, not the 56 px of a two-line hint', () => {
    // autoGrow as the browser does it for an empty box: one line of the hint is 44 px, two lines 56.
    const grown: string[] = []
    const a = loadChat(true, { style, canvas })
    const f: any = field(196, 'Ask COS or drop a thought')
    const room = 196 - 16
    const grow = (el: any) => { grown.push(el.attrs.placeholder); el.height = textWidth(el.attrs.placeholder, 16) + 2 <= room ? 44 : 56 }
    ;(a as any).W.autoGrow = grow
    f.height = 56   // as hydrate left it, measured with the whole hint on two lines
    a.inputs['cos-input'] = f
    a.chat._fitHint()
    expect([f.attrs.placeholder, f.height], 'the short hint, one line, 44 px').toEqual(['Ask or drop a thought', 44])
    expect(grown).toEqual(['Ask or drop a thought'])
    // With words in it the box is the words' height: the hint's change does not touch it.
    const b = loadChat(true, { style, canvas }), g: any = field(196, 'Ask COS or drop a thought')
    g.value = 'Half a thought'; g.height = 56; (b as any).W.autoGrow = grow
    b.inputs['cos-input'] = g
    b.chat._fitHint()
    expect([g.attrs.placeholder, g.height]).toEqual(['Ask or drop a thought', 56])
  })
  it('382 with the rail: the line is one row; below 330 px it drops "Claude ", and the widest Claude pair still fits; text keeps its size', () => {
    expect(CMP).toContain('.cc-sendline { display: flex; flex-wrap: nowrap; align-items: center; justify-content: space-between; gap: 0 8px; min-height: 44px; margin: 0; padding: 0 4px; container-type: inline-size; }')
    expect(CMP).toContain('@container (max-width: 330px) { .cc-pick-brand { display: none; } }')
    expect(CMP).toContain('.cc-pick:first-child { flex: 0 1 auto; }')
    expect(CMP).toMatch(/\.cc-picks \{[^}]*min-width: 0;[^}]*overflow: hidden;[^}]*font: 500 13px\/1\.2 var\(--body\); \}/)
    expect(CMP).toContain(".cc-mode-btn { position: relative; height: 18px; min-height: 0; margin: 0; padding: 0 10px;")
    // The row's own numbers: Ask | Drop (13 px words, 10 px each side but 2 px at the start, the 1 px rule, 3 px for the
    // chosen word's semibold), 8 px gap, then the model, 6 px, the dot, 6 px, the effort, 6 px, the 14 px chevron. The
    // line's content is its width less 8 px.
    const mode = textWidth('Ask', 13) + textWidth('Drop', 13) + 2 + 3 * 10 + 1 + 3
    const row = (model: string, effort: string) => mode + 8 + textWidth(model, 13) + 6 + textWidth('·', 13) + 6 + textWidth(effort, 13) + 6 + 14
    const content = (dock: number) => dock - 8
    const comet = content(300)   // 382 with the rail
    expect(comet, 'the line at 382 with the rail is under the 330 px switch').toBeLessThanOrEqual(330)
    expect(row('Claude Sonnet', 'Default effort'), 'the long words do not fit at 382 with the rail (they wrapped)').toBeGreaterThan(comet)
    for (const m of ['Opus', 'Fable', 'Sonnet']) for (const e of ['Default effort', 'Extra high effort', 'Ultracode effort']) expect(row(m, e), m + ' · ' + e).toBeLessThanOrEqual(comet)
    for (const dock of [358, 368, 417]) {
      expect(content(dock), dock + ' px dock keeps "Claude "').toBeGreaterThan(330)
      for (const m of ['Claude Opus', 'Claude Fable', 'Claude Sonnet']) expect(row(m, 'Default effort'), dock + ': ' + m).toBeLessThanOrEqual(content(dock))
    }
  })
})

describe('the lead\'s regression check: a numbered Reply has Model and Effort, and the choice reaches the request', () => {
  it('a Reply: the box, then its line with Model and Effort and no Ask | Drop, the two in one dock', () => {
    const { chat } = loadChat(true)
    const html = chat.replyHtml('m7', { sessionId: 's1', no: 7 })
    const dock = html.slice(html.indexOf('<div class="cx-reply-dock">'))
    expect(dock.startsWith('<div class="cx-reply-dock"><form class="cc-composer cmp-shell cx-reply-form" data-cos-form="reply-m7"'), dock.slice(0, 120)).toBe(true)
    const line = dock.slice(dock.indexOf('</form>') + 7)
    expect(line.startsWith('<div class="cc-sendline" data-cos-line><span class="cc-picks" data-cos-model-slot'), line.slice(0, 120)).toBe(true)
    expect(line).toContain('data-cos-model aria-label="Model for Ask"')
    expect(line).toContain('data-cos-effort aria-label="Effort for Ask"')
    expect(line, 'Ask | Drop is the COS thread\'s alone').not.toContain('data-cos="send-as"')
    expect(line.endsWith('</div></div>'), 'the line closes inside the dock').toBe(true)
  })
  it('the dock sticks where the Reply box stuck, on the bottom and on the keyboard; the box inside it is static', () => {
    expect(CHAT_CSS).toContain('.cx-reply-dock { position: sticky; bottom: 0; z-index: 5; background: var(--page); }')
    expect(CHAT_CSS).toContain('.cx-reply-dock > .cx-reply-form { position: static; }')
    expect(CHAT_CSS).toContain('html.kb-reply .cx-reply-dock { bottom: var(--vv-below, 0px); }')
    expect(CHAT_CSS).toContain('  html.rd-frame.kb-reply .cx-reply-dock { bottom: 0; }')
    expect(CHAT_CSS).toContain('  html.messages-reading:is(.short-screen, .focus).kb-reply .cx-reply-dock { bottom: 0; }')
    expect(APP, 'the reader\'s place anchor skips the dock\'s words too').toContain("n.parentElement.closest('.cx-reply-form, .cx-reply-dock')")
  })
  const pick = (attr: string, value: string) => ({ value, hasAttribute: (a: string) => a === attr })
  it('the COS thread: the model and the effort chosen on the line go out with the Ask', async () => {
    const a = loadChat(true)
    a.chat._state.models = [{ value: 'sonnet', label: 'Claude Sonnet', available: true }]
    a.chat._chatSkeleton()
    a.chat.onChange({ target: pick('data-cos-model', 'sonnet') })
    a.chat.onChange({ target: pick('data-cos-effort', 'xhigh') })
    a.inputs['cos-input'] = { value: 'What is on today?', focus() {} }
    a.chat.onClick(tapOn({ 'data-cos': 'ask' }))
    await flush(); await flush()
    const ask = a.posts.find(p => p.path === '/api/query-jobs')
    expect(ask, 'an Ask went out').toBeTruthy()
    expect(ask!.body).toMatchObject({ query: 'What is on today?', model: 'sonnet', effort: 'xhigh' })
  })
  it('a numbered Reply: the model and the effort chosen on its line go out with the Reply, in its own conversation', async () => {
    const a = loadChat(true)
    a.chat._state.models = [{ value: 'opus', label: 'Claude Opus', available: true }]
    a.chat.replyHtml('m7', { sessionId: 's1', no: 7 })
    a.chat.onChange({ target: pick('data-cos-model', 'opus') })
    a.chat.onChange({ target: pick('data-cos-effort', 'max') })
    a.inputs['cos-in-reply-m7'] = { value: 'And the follow-up?', focus() {} }
    const form = { getAttribute: (n: string) => (n === 'data-cos-form' ? 'reply-m7' : null) }
    a.chat.onClick({ getAttribute: (n: string) => (n === 'data-cos' ? 'ask' : null), closest: (s: string) => (s === '[data-cos-form]' ? form : null), tagName: 'BUTTON' })
    await flush(); await flush()
    const reply = a.posts.find(p => p.path === '/api/query-jobs')
    expect(reply, 'the Reply went out').toBeTruthy()
    expect(reply!.body).toMatchObject({ query: 'And the follow-up?', model: 'opus', effort: 'max', sessionId: 's1' })
  })
})

describe('QA review 1: the line under the box has its own class, so no rule of this lane reaches a thread message', () => {
  /** Every class a selector in this CSS names. */
  const classesOf = (css: string) => new Set([...css.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\{[^}]*\}/g, '{}').matchAll(/\.([A-Za-z_][\w-]*)/g)].map(m => m[1]!))
  /** Every class a piece of markup carries. */
  const markupClasses = (html: string) => new Set([...html.matchAll(/class="([^"]*)"/g)].flatMap(m => m[1]!.split(/\s+/).filter(Boolean)))
  it('the line is .cc-sendline with margin 0; composer.css has no bare .cc-line selector', () => {
    const { chat } = loadChat(true)
    expect(chatParts(chat._chatSkeleton()).line.startsWith('<div class="cc-sendline" data-cos-line>')).toBe(true)
    expect(CMP.replace(/\/\*[\s\S]*?\*\//g, ''), 'no rule on the thread\'s message line class').not.toMatch(/\.cc-line(?![\w-])/)
    expect(CMP).toMatch(/\.cc-sendline \{[^}]*margin: 0;/)
  })
  it('the thread\'s .cc-line.you and .cc-line.cos markup carries no class composer.css targets', () => {
    const { chat } = loadChat(true)
    const lines = [
      chat._itemHtml({ id: 'd1', kind: 'drop', threadId: 'th1', line: 'Call the framer', source: 'web', at: '2026-12-04T08:00:00Z' }),
      chat._itemHtml({ id: 'c1', kind: 'reply', threadId: 'th1', line: 'Filed under Quilt', state: 'live', needsReply: true, at: '2026-12-04T08:01:00Z' }),
      chat._histHtml({ id: 't:1', at: '2026-12-04T08:02:00Z', kind: 'chat', question: 'What is on today?', answer: 'Two meetings.', answerChars: null, full: true, threadId: 'th1', status: 'completed' }),
    ].join('')
    expect(lines).toContain('class="cc-line you')
    expect(lines).toContain('class="cc-line cos')
    // A selector can reach a thread line only if the line carries every class the selector names (tags and attributes
    // aside): list each composer.css selector whose classes are all on the thread's markup.
    const carried = markupClasses(lines), reach: string[] = []
    const css = CMP.replace(/\/\*[\s\S]*?\*\//g, '')
    for (const m of css.matchAll(/([^{}]+)\{[^{}]*\}/g)) {
      let depth = 0, cur = ''
      const sels: string[] = []
      for (const ch of m[1]!) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { sels.push(cur); cur = '' } else cur += ch }
      sels.push(cur)
      for (const sel of sels) {
        const cls = [...sel.replace(/:not\([^)]*\)/g, '').matchAll(/\.([A-Za-z_][\w-]*)/g)].map(x => x[1]!)
        if (cls.length && cls.every(c => carried.has(c))) reach.push(sel.trim())
      }
    }
    expect(reach, 'composer.css selectors that can land on a thread message line').toEqual([])
    expect(classesOf(CMP).has('cc-line'), 'and none names .cc-line').toBe(false)
  })
})

describe('QA review 2: the clip is a button, so its press ring, focus ring and old label selectors follow it', () => {
  const CONTROL = read('control.css'), SX = read('panes/sessions.css')
  /** The alternatives of the press rule's control list, as written. */
  const pressAlternatives = () => {
    const at = CONTROL.indexOf(':is(#session-send:enabled,')
    const list = CONTROL.slice(at + 4, CONTROL.indexOf('):is(:active, [data-contact])', at))
    const out: string[] = []; let depth = 0, cur = ''
    for (const ch of list) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = '' } else cur += ch }
    out.push(cur.trim())
    return out
  }
  /** Just enough of a selector engine for the clip's alternative: classes, :not(.c), :enabled, and :is() of
   *  button:enabled or label:has(input:enabled), against a tag, its classes, disabled, and its inputs. */
  function matches(sel: string, el: { tag: string; classes: string[]; disabled: boolean; inputs: Array<{ disabled: boolean }> }): boolean {
    const isList = /:is\(([^)]*\)[^)]*)\)/.exec(sel)
    if (isList) {
      const rest = sel.replace(isList[0], '')
      const alts = isList[1]!.split(/,\s*/)
      return matches(rest, el) && alts.some(a => matches(a, el))
    }
    const tag = /^([a-z]+)/.exec(sel); if (tag && tag[1] !== el.tag) return false
    for (const m of sel.matchAll(/:not\(\.([\w-]+)\)/g)) if (el.classes.includes(m[1]!)) return false
    const bare = sel.replace(/:not\([^)]*\)/g, '')
    for (const m of bare.matchAll(/\.([\w-]+)/g)) if (!el.classes.includes(m[1]!)) return false
    if (/:has\(input:enabled\)/.test(bare) && !el.inputs.some(i => !i.disabled)) return false
    if (/:enabled/.test(bare.replace(/:has\([^)]*\)/g, '')) && (el.disabled || !['button', 'input', 'select', 'textarea'].includes(el.tag))) return false
    return true
  }
  it('the press ring matches the real clip button (enabled, not full), and not a full or disabled one; a worded label still rings', () => {
    const { kit } = loadChat(true)
    const html = kit.clipHtml('data-cos-file')
    const open = /<(button) type="button" class="([^"]+)" data-clip-open/.exec(html)!
    const clip = { tag: open[1]!, classes: open[2]!.split(' '), disabled: false, inputs: [] }
    const alt = pressAlternatives().filter(a => a.includes('.cc-attach'))
    expect(alt).toEqual(['.cc-attach:is(button:enabled, label:has(input:enabled)):not(.full)'])
    expect(matches(alt[0]!, clip), 'the clip as drawn').toBe(true)
    expect(matches(alt[0]!, { ...clip, classes: [...clip.classes, 'full'] }), 'a full clip').toBe(false)
    expect(matches(alt[0]!, { ...clip, disabled: true }), 'a disabled clip').toBe(false)
    expect(matches(alt[0]!, { tag: 'label', classes: ['cx-btn', 'cc-prep-add', 'cc-attach'], disabled: false, inputs: [{ disabled: false }] }), 'Add file').toBe(true)
    expect(APP, 'the touch handler marks the clip button too').toContain("!control.matches('button:enabled, label:not(.full):has(input:enabled)')")
  })
  it('one focus ring for the clip (cos-chat.css), none in the press list; the dead label.cc-attach selectors are gone', () => {
    expect(CONTROL).toContain(':is(#session-send, .pa-go, .cc-ask, .cc-drop, #rr-send):is(:focus-visible, :has(input:focus-visible)) {')
    expect(CONTROL, 'the ring list').not.toMatch(/#rr-send, \.cc-attach\):is\(:focus-visible/)
    // Merge with the second review's :has() split: the two selectors are two rules, so a browser without :has() keeps the first.
    expect(CHAT_CSS).toContain('.cc-attach:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }')
    expect(CHAT_CSS).toContain('.cc-attach:has(.cc-file:focus-visible) { outline: 2px solid var(--accent); outline-offset: -2px; }')
    expect(SX).not.toContain('label.cc-attach')
    expect(APP).not.toContain("closest('label.cc-attach')")
    expect(APP).toContain("surface = el.closest && el.closest('.cc-attach') || el;")
  })
})

describe('QA review 3: the Drop explanation is where touch can see it', () => {
  const canvas = { font: '', measureText: (t: string) => ({ width: textWidth(t, Number(/(\d+(?:\.\d+)?)px/.exec(canvas.font)![1])) }) }
  const style = { paddingLeft: '8px', paddingRight: '8px', fontStyle: 'normal', fontWeight: '400', fontSize: '16px', fontFamily: "'DM Sans', sans-serif" }
  const ASK = 'Ask COS or drop a thought|Ask or drop a thought|Ask or drop'
  const DROP = 'Drop a thought. It is not sent to anyone.|Drop a thought. Not sent to anyone.|Drop. Not sent to anyone.|Drop, not sent.'
  const field = (width: number) => {
    const attrs: Record<string, string> = { placeholder: 'Ask COS or drop a thought', 'data-hints': ASK, 'data-hints-drop': DROP }
    return { clientWidth: width, value: '', focus() {}, getAttribute: (k: string) => attrs[k] ?? null, setAttribute: (k: string, v: string) => { attrs[k] = v }, attrs }
  }
  for (const [name, width, drop] of [['382 with the rail', 196, 'Drop, not sent.'], ['382 without the rail', 246, 'Drop. Not sent to anyone.'], ['449', 313, 'Drop a thought. Not sent to anyone.'], ['a desk', 508, 'Drop a thought. It is not sent to anyone.']] as Array<[string, number, string]>) {
    it('with Drop chosen the field says it is not sent, in the longest form that fits (' + name + ', field ' + width + ' px); Ask brings the ask hint back', () => {
      const a = loadChat(true, { style, canvas })
      const f = field(width)
      a.inputs['cos-input'] = f
      a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
      expect(f.attrs.placeholder).toBe(drop)
      expect(textWidth(drop, 16) + 2, 'measured, never cut').toBeLessThanOrEqual(width - 16)
      a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'ask' }))
      expect(f.attrs.placeholder.split(' ')[0]).toBe('Ask')
    })
  }
  it('not measurable (a hidden pane), the mode still changes the hint, to its first form; the line under the box gains nothing', () => {
    const a = loadChat(true)
    const f = field(0)
    a.inputs['cos-input'] = f
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    expect(f.attrs.placeholder).toBe('Drop a thought. It is not sent to anyone.')
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'ask' }))
    expect(f.attrs.placeholder).toBe('Ask COS or drop a thought')
    const { line } = chatParts(loadChat(true).chat._chatSkeleton())
    expect(line.replace(/<[^>]*>/g, ''), 'no extra row: the line holds the switch and the pickers only').not.toContain('not sent')
  })
})

describe('QA review 4: leaving the COS thread puts the line back on Ask, also where the chat stays mounted', () => {
  it('Drop chosen, Today tapped in the rail, back to the thread: Return asks', async () => {
    const a = loadChat(true)
    a.chat._chatSkeleton()
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    a.route('messages', ['cos', 'd1'])
    expect(a.chat._state.sendAs, 'a route inside the thread keeps Drop').toBe('drop')
    a.route('today', [])
    expect(a.chat._state.sendAs).toBe('ask')
    a.route('messages', ['cos'])
    a.inputs['cos-input'] = { value: 'What is on today?', focus() {} }
    const field = { classList: { contains: (c: string) => c === 'cc-input' }, closest: () => ({ getAttribute: () => 'chat' }), getAttribute: () => null }
    a.chat.onKey({ target: field, key: 'Enter', preventDefault() {} })
    await flush()
    expect(a.posts.map(p => p.path), 'an ask, not a thought filed').toEqual(['/api/query-jobs'])
  })
  it('a numbered message is outside the thread too', () => {
    const a = loadChat(true)
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    a.route('messages', ['m', '42'])
    expect(a.chat._state.sendAs).toBe('ask')
  })
})

describe('QA review 5: the clip menu follows the visual viewport while open', () => {
  it('a keyboard going down (visual viewport resize, no window resize) moves the menu with the clip; closed, it stops listening', () => {
    const vvl: Record<string, Array<() => void>> = {}
    const vv = { addEventListener: (t: string, fn: () => void) => { (vvl[t] ??= []).push(fn) }, removeEventListener: (t: string, fn: () => void) => { vvl[t] = (vvl[t] || []).filter(x => x !== fn) } }
    const a = loadChat(true, { vv }), d = clipDom({ top: 300 })
    a.fire('click', { target: d.btn, detail: 1 })
    expect(d.menu.style.top).toBe(300 - 140 - 6 + 'px')
    expect([(vvl.resize || []).length, (vvl.scroll || []).length]).toEqual([1, 1])
    // The keyboard goes down: the clip drops to the screen's foot.
    d.btn.getBoundingClientRect = () => ({ top: 600, bottom: 644, left: 20, right: 64 })
    vvl.resize!.forEach(fn => fn())
    expect(d.menu.style.top, 'placed again above the clip').toBe(600 - 140 - 6 + 'px')
    d.btn.getBoundingClientRect = () => ({ top: 560, bottom: 604, left: 20, right: 64 })
    vvl.scroll!.forEach(fn => fn())
    expect(d.menu.style.top).toBe(560 - 140 - 6 + 'px')
    a.fire('pointerdown', { target: d.outside })
    expect(d.menu.hidden).toBe(true)
    expect([(vvl.resize || []).length, (vvl.scroll || []).length], 'listeners gone once closed').toEqual([0, 0])
  })
})

describe('QA review 6: Escape in the clip menu closes only the menu', () => {
  /** A document's keydown as the browser runs it: capture listeners in the order they were added, then bubble ones,
   *  stopping where a listener stops it. The chat's listener is first: cos-chat.js loads at boot, today-actions.js later. */
  function dispatch(listeners: Array<(e: any) => void>, key: string) {
    let stopped = false, prevented = false
    const e = { key, preventDefault: () => { prevented = true }, stopImmediatePropagation: () => { stopped = true }, stopPropagation: () => { stopped = true } }
    for (const fn of listeners) { if (stopped) break; fn(e) }
    return { stopped, prevented }
  }
  it('with the menu open in the Ask sheet, Escape closes the menu, hands focus to the clip, and the sheet stays open', () => {
    const a = loadChat(true), d = clipDom()
    let sheetOpen = true
    const ask = (e: any) => { if (e.key === 'Escape' && sheetOpen) { e.preventDefault(); sheetOpen = false } }   // app.js closeAsk, today-actions close
    a.fire('click', { target: d.btn, detail: 1 })
    expect(d.menu.hidden).toBe(false)
    const chatKeydown = (e: any) => a.fire('keydown', e)
    const r = dispatch([chatKeydown, ask], 'Escape')
    expect([d.menu.hidden, d.focused(), r.stopped, sheetOpen]).toEqual([true, 'clip', true, true])
    // With the menu closed, the next Escape is the sheet's.
    dispatch([chatKeydown, ask], 'Escape')
    expect(sheetOpen).toBe(false)
  })
})

describe('QA review 8: no dead wiring', () => {
  it('the chevron is inside the effort\'s picker (its select covers it), so a tap on the chevron opens the effort list', () => {
    const { chat } = loadChat(true)
    const { line } = chatParts(chat._chatSkeleton())
    expect(line).toMatch(/<span class="cc-pick"><span class="cc-pick-text" data-cos-pick="effort" aria-hidden="true">[^<]*<\/span><svg class="icon cc-pick-chev" aria-hidden="true"><use href="#i-chev"\/><\/svg><select class="cc-pick-sel" data-cos-effort /)
    expect(line.indexOf('cc-pick-chev'), 'not after the pickers').toBeLessThan(line.lastIndexOf('</select>'))
    expect(CMP).toContain('.cc-pick { position: relative;')
    expect(CMP).toMatch(/\.cc-pick-sel \{ position: absolute; inset: 0; width: 100%; height: 100%;/)
    expect(CMP).toContain('.cc-pick-chev { flex: none; width: 14px; height: 14px; margin-left: 6px; }')
  })
  it('no control says data-cos="drop" and nothing routes it; Drop chosen and Option-Return are the ways to drop (tested above)', () => {
    const { chat } = loadChat(true)
    expect(chat._chatSkeleton()).not.toContain('data-cos="drop"')
    expect(CHAT).not.toContain("what === 'drop'")
    expect(CHAT).toContain('function sendNow(k) { return k === CHAT && sendAsDrop() ? doDrop() : doAsk(k); }')
    expect(CHAT).toContain("if (e.altKey) { if (k === CHAT && dropOn()) doDrop(); return; }")
  })
  it('the tune and tray glyphs are not styled any more (nothing draws them)', () => {
    expect(CMP).not.toMatch(/\.cmp-i-(?:tune|drop)\b/)
    expect(CHAT).not.toMatch(/cmp-i-(?:tune|drop)/)
  })
})

describe('QA review 5, Codex\'s WebKit check: the menu is placed inside the visual viewport, not the window', () => {
  const vvOf = (offsetTop: number, height: number) => ({ offsetTop, offsetLeft: 0, height, width: 390, addEventListener() {}, removeEventListener() {} })
  it('the keyboard leaves 300 to 549 px in sight and the clip is in it: the whole menu is inside the visible box', () => {
    const a = loadChat(true, { vv: vvOf(300, 249) }), d = clipDom({ top: 420 })
    a.fire('click', { target: d.btn, detail: 1 })
    const top = parseFloat(d.menu.style.top), bottom = top + 140
    expect(d.menu.hidden).toBe(false)
    expect(top, 'not above the visible top').toBeGreaterThanOrEqual(300)
    expect(bottom, 'not under the keyboard').toBeLessThanOrEqual(549)
  })
  it('the clip is under the keyboard (Attach at 750 px, the visible box ending at 549): the menu closes', () => {
    const a = loadChat(true, { vv: vvOf(0, 549) }), d = clipDom({ top: 750 })
    a.fire('click', { target: d.btn, detail: 1 })
    expect([d.menu.hidden, d.attrs['aria-expanded']]).toEqual([true, 'false'])
  })
})

describe('QA review 9: each Ask | Drop word takes at least 44 by 44 px of tap, and the two never overlap', () => {
  it('Ask\'s layer grows to its left, Drop\'s to its right, from the rule between them', () => {
    expect(CMP).toContain(".cc-mode-btn::before { content: ''; position: absolute; left: 0; top: 50%; width: max(44px, 100%); height: 44px; transform: translateY(-50%); }")
    expect(CMP).toContain('.cc-mode-btn:first-child::before { left: auto; right: 0; }')
    // The boxes: Ask is 2 px, its semibold word, 10 px; Drop is the 1 px rule, 10 px, its word, 10 px.
    const ask = 2 + textWidth('Ask', 13) + 1 + 10, drop = 1 + 10 + textWidth('Drop', 13) + 10
    expect(ask, 'Ask\'s own box is under 44 px wide').toBeLessThan(44)
    // Laid out from Ask's left edge at 0: Ask's layer ends at its right edge, Drop's begins at its left edge.
    const askLayer = [ask - Math.max(44, ask), ask], dropLayer = [ask, ask + Math.max(44, drop)]
    expect(askLayer[1] - askLayer[0]).toBeGreaterThanOrEqual(44)
    expect(dropLayer[1] - dropLayer[0]).toBeGreaterThanOrEqual(44)
    expect(askLayer[1], 'no overlap').toBeLessThanOrEqual(dropLayer[0])
  })
})

describe('QA review 11: a failure that leaves nothing on screen reports once, numbers only', () => {
  const vvOf = (offsetTop: number, height: number) => ({ offsetTop, offsetLeft: 0, height, width: 390, addEventListener() {}, removeEventListener() {} })
  it('a clip tap that should open the menu and cannot (out of sight, no box, no menu): one clip-menu-fail a page load', () => {
    const a = loadChat(true, { vv: vvOf(0, 549) }), crumbs: Array<[string, Record<string, unknown>]> = []
    ;(a.W as any).layoutCrumb = (what: string, nums: Record<string, unknown>) => { crumbs.push([what, nums]); return true }
    const d = clipDom({ top: 750 })
    a.fire('click', { target: d.btn, detail: 1 })
    a.fire('click', { target: d.btn, detail: 1 })
    expect(crumbs).toEqual([['clip-menu-fail', { why: 3, bw: 0, bh: 0, bt: 750 }]])
    for (const v of Object.values(crumbs[0]![1])) expect(typeof v, 'numbers only').toBe('number')
    // A full clip opening nothing is on purpose (dimmed), not a failure.
    const b = loadChat(true), more: string[] = []
    ;(b.W as any).layoutCrumb = (what: string) => { more.push(what); return true }
    b.fire('click', { target: clipDom({ disabled: true }).btn, detail: 1 })
    expect(more).toEqual([])
    // No menu under the clip at all.
    const c = loadChat(true), none: Array<[string, unknown]> = []
    ;(c.W as any).layoutCrumb = (what: string, nums: unknown) => { none.push([what, nums]); return true }
    const bare: any = { closest: (s: string) => (s === '[data-clip-open]' ? bare : s === '.cc-clip' ? { querySelector: () => null } : null), setAttribute() {} }
    c.fire('click', { target: bare, detail: 1 }); c.fire('click', { target: bare, detail: 1 })
    expect(none).toEqual([['clip-menu-fail', { why: 1 }]])
  })
  it('the hint cannot be measured on a shown field: one hint-fit-fail a page load; a hidden pane is not a failure', () => {
    const style = { paddingLeft: '8px', paddingRight: '8px', fontSize: '16px' }
    const a = loadChat(true, { style }), crumbs: Array<[string, Record<string, unknown>]> = []
    ;(a.W as any).layoutCrumb = (what: string, nums: Record<string, unknown>) => { crumbs.push([what, nums]); return true }
    const attrs: Record<string, string> = { placeholder: 'Ask COS or drop a thought', 'data-hints': 'Ask COS or drop a thought|Ask or drop a thought|Ask or drop' }
    const f = { clientWidth: 0, value: '', focus() {}, getAttribute: (k: string) => attrs[k] ?? null, setAttribute: (k: string, v: string) => { attrs[k] = v } }
    a.inputs['cos-input'] = f
    a.chat._fitHint()
    expect(crumbs, 'hidden: nothing to report').toEqual([])
    f.clientWidth = 196
    a.chat._fitHint(); a.chat._fitHint()
    expect(crumbs).toEqual([['hint-fit-fail', { why: 2, room: 180, size: 16 }]])
    expect(attrs.placeholder, 'the hint is left as it was').toBe('Ask COS or drop a thought')
  })
})

describe('QA review 12: Attach on a folded reply box unfolds it, then opens the clip menu, or the file picker', () => {
  const fn = (name: string) => { const a = APP.indexOf('  function ' + name + '('); let i = APP.indexOf('{', a), d = 0; for (; i < APP.length; i++) { if (APP[i] === '{') d++; else if (APP[i] === '}' && --d === 0) break } return APP.slice(a, i + 1) }
  const TABLE = APP.slice(APP.indexOf('  var RAIL_TABLE = {'), APP.indexOf('  function railPaneKey('))
  /** A clip the fold hides until it unfolds, whose click opens its menu only while it has a box (cos-chat.js clipToggle). */
  function clip(o: { foldedSize?: 'focus' | 'middle'; placeable?: boolean } = {}) {
    const log: string[] = []
    const dock: any = { size: o.foldedSize ?? 'focus', getAttribute: (k: string) => (k === 'data-chat-size' ? dock.size : null), __chatDivider: { reveal: () => { log.push('reveal'); dock.size = 'middle' } } }
    const files = ['Take a photo', 'Choose a photo', 'Choose a file'].map(n => ({ disabled: false, click: () => log.push('input ' + n) }))
    let expanded = 'false'
    const el: any = {
      disabled: false, getClientRects: () => (dock.size === 'focus' || (o as any).sxFolded?.() ? [] : [1]),
      getAttribute: (k: string) => (k === 'aria-expanded' ? expanded : null),
      click: () => { log.push('clip'); expanded = el.getClientRects().length && o.placeable !== false ? 'true' : 'false' },
      closest: (s: string) => (s === '.chat-divider-dock' ? dock : s === '.cc-clip' ? { querySelectorAll: () => files } : null),
    }
    return { el, log, dock }
  }
  it('Messages, the box folded by the grip: the bar\'s Attach reveals the box and opens the clip menu', () => {
    const c = clip()
    const document = { querySelectorAll: () => [c.el], querySelector: () => c.el }
    // eslint-disable-next-line no-new-func
    const go = new Function('document', TABLE + fn('railPaneTarget') + fn('attachOpen') + fn('chatUnfold') + fn('railPaneGo') + '\nreturn railPaneGo;')(document)
    expect(go('messages:0')).toBe(true)
    expect(c.log).toEqual(['reveal', 'clip'])
  })
  it('Messages, the box shown but the menu cannot be placed: Choose a file opens directly; open already, the clip alone', () => {
    const c = clip({ foldedSize: 'middle', placeable: false })
    const document = { querySelectorAll: () => [c.el], querySelector: () => c.el }
    // eslint-disable-next-line no-new-func
    const go = new Function('document', TABLE + fn('railPaneTarget') + fn('attachOpen') + fn('chatUnfold') + fn('railPaneGo') + '\nreturn railPaneGo;')(document)
    expect(go('messages:0')).toBe(true)
    expect(c.log).toEqual(['clip', 'input Choose a file'])
    const d = clip({ foldedSize: 'middle' })
    // eslint-disable-next-line no-new-func
    const go2 = new Function('document', TABLE + fn('railPaneTarget') + fn('attachOpen') + fn('chatUnfold') + fn('railPaneGo') + '\nreturn railPaneGo;')({ querySelectorAll: () => [d.el], querySelector: () => d.el })
    go2('messages:0')
    expect(d.log).toEqual(['clip'])
  })
  it('a Sessions reader folded to its smallest: the rail\'s Attach unfolds the dock to middle, then opens the clip menu', () => {
    let size = 'focus'
    const log: string[] = []
    const files = [{ disabled: false, click: () => log.push('input Choose a file') }]
    let expanded = 'false'
    const el: any = { disabled: false, getClientRects: () => (size === 'focus' ? [] : [1]), getAttribute: () => expanded,
      click: () => { log.push('clip'); expanded = size === 'focus' ? 'false' : 'true' }, closest: (s: string) => (s === '.cc-clip' ? { querySelectorAll: () => files } : null) }
    const run = (h: string) => {
      size = h; log.length = 0; expanded = 'false'
      // eslint-disable-next-line no-new-func
      new Function('document', 'sxDockHeight', 'sxDockSet', 'openSessionStart', 'sxToNewest', fn('attachOpen') + fn('railAct') + '\nrailAct("attach");')(
        { querySelector: (s: string) => (s === '#session-clip [data-clip-open]' ? el : null) }, () => size, (v: string) => { log.push('dock ' + v); size = v }, null, null)
      return log.slice()
    }
    expect(run('focus')).toEqual(['dock middle', 'clip'])
    expect(run('middle')).toEqual(['clip'])
  })
})

describe('QA review 13: a choice keeps its input rendered until the picker answers', () => {
  it('during the tap and after it the menu stays shown; change or cancel closes it with focus on the clip; outside and Escape stay immediate', async () => {
    const a = loadChat(true), d = clipDom()
    a.fire('click', { target: d.btn, detail: 1 })
    // The tap on Take a photo: the browser opens the camera as this click's default action.
    a.fire('click', { target: d.inputs[0], detail: 1 })
    expect(d.menu.hidden, 'rendered in the click\'s dispatch').toBe(false)
    await new Promise(r => setTimeout(r, 0)); await new Promise(r => setTimeout(r, 0))
    expect(d.menu.hidden, 'and on the next ticks').toBe(false)
    d.inputs[0]!.emit('cancel')
    expect([d.menu.hidden, d.focused()], 'the camera cancelled').toEqual([true, 'clip'])
    expect((d.inputs[0]!.on.change || []).length + (d.inputs[0]!.on.cancel || []).length, 'its listeners are gone').toBe(0)
    a.fire('click', { target: d.btn, detail: 1 })
    a.fire('click', { target: d.inputs[2], detail: 1 })
    d.inputs[2]!.emit('change')
    expect(d.menu.hidden).toBe(true)
    a.fire('click', { target: d.btn, detail: 1 })
    a.fire('pointerdown', { target: d.outside })
    expect(d.menu.hidden, 'a tap outside closes at once').toBe(true)
  })
})

describe('the fourth review\'s --pin-top: the Messages chat column ends 16 px above the screen, bar shown or hidden', () => {
  /** A calc() of px, 100vh or 100dvh and the two vars, as numbers. */
  const resolve = (expr: string, pin: number, screen: number) => Function('return ' + expr
    .replace(/var\(--pin-top, calc\(62px \+ var\(--safe-top, 0px\)\)\)/g, String(pin)).replace(/var\(--safe-top, 0px\)/g, '0')
    .replace(/100d?vh/g, String(screen)).replace(/px/g, '').replace(/calc\(/g, '(').replace(/min\(/g, 'Math.min('))() as number
  const decl = (sel: string, prop: string) => {
    const rule = new RegExp('\\n\\s*' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}').exec(CHAT_CSS)![1]!   // the rule that starts its line
    const all = [...rule.matchAll(new RegExp('(?<=^|;)\\s*' + prop + ': ([^;]+);', 'g'))].map(m => m[1]!)
    return all[all.length - 1]!   // the last one wins (the 100dvh line after its 100vh fallback)
  }
  it('top plus height is the screen less 16 px at both pins; --pin-top 22 px makes the column 40 px taller than 62 px', () => {
    for (const sel of ['.msg-right', '.msg-split > .split-handle']) {
      const top = decl(sel, 'top'), height = decl(sel, 'height')
      for (const pin of [62, 22]) expect(resolve(top, pin, 800) + resolve(height, pin, 800), sel + ' at ' + pin).toBe(800 - 16)
      // The lead asked for 34 px; the arithmetic is the two pins' own difference, 62 - 22 = 40.
      expect(resolve(height, 22, 800) - resolve(height, 62, 800), sel).toBe(40)
      expect(resolve(height, 62, 800), sel + ': with the bar shown, the old 100dvh - 72px').toBe(800 - 72)
    }
    const floor = decl('.msg-right', 'min-height')
    expect(resolve(floor, 62, 450), 'the floor never asks for more than the screen').toBe(450 - 72)
    expect(resolve(floor, 62, 539), 'the 420 px floor where the screen has room').toBe(420)
    expect(resolve(floor, 22, 900)).toBe(420)
    expect(CHAT_CSS, 'no 72 px left in the column\'s block').not.toMatch(/\.msg-(?:right|split > \.split-handle) \{[^}]*100d?vh - 72px/)
  })
})

describe('round two 1: Drop resets only when the route leaves the thread, not when the same route runs again', () => {
  it('at #/messages with the chat beside the list, a reconnect re-runs the route: Drop stays; leaving for Today resets it', () => {
    const a = loadChat(true)
    a.route('messages', [])
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    a.route('messages', []); a.route('messages', [])
    expect(a.chat._state.sendAs, 'the same route again keeps Drop').toBe('drop')
    a.route('messages', ['cos'])
    expect(a.chat._state.sendAs, 'into the thread itself keeps it').toBe('drop')
    a.route('today', [])
    expect(a.chat._state.sendAs, 'leaving resets').toBe('ask')
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    a.route('today', [])
    expect(a.chat._state.sendAs, 'outside to outside is not a leaving').toBe('drop')
  })
})

describe('round two 2: a route change closes the clip menu, and a stale menu never swallows Escape', () => {
  function dispatch(listeners: Array<(e: any) => void>, key: string) {
    let stopped = false
    const e = { key, preventDefault() {}, stopImmediatePropagation: () => { stopped = true }, stopPropagation: () => { stopped = true } }
    for (const fn of listeners) { if (stopped) break; fn(e) }
    return stopped
  }
  it('open the menu, change the route, press Escape: the menu is closed and a later listener gets the key', () => {
    const a = loadChat(true), d = clipDom()
    a.route('messages', ['cos'])
    a.fire('click', { target: d.btn, detail: 1 })
    expect(d.menu.hidden).toBe(false)
    a.route('messages', ['cos'])
    expect(d.menu.hidden, 'the same route again leaves it open').toBe(false)
    a.route('today', [])
    expect([d.menu.hidden, d.attrs['aria-expanded']]).toEqual([true, 'false'])
    let later = 0
    const stopped = dispatch([(e: any) => a.fire('keydown', e), (e: any) => { if (e.key === 'Escape') later++ }], 'Escape')
    expect([stopped, later]).toEqual([false, 1])
  })
  it('a menu drawn away (the composer drawn again) with no route change: Escape still goes on', () => {
    const a = loadChat(true), d = clipDom()
    a.fire('click', { target: d.btn, detail: 1 })
    d.menu.isConnected = false
    let later = 0
    const stopped = dispatch([(e: any) => a.fire('keydown', e), (e: any) => { if (e.key === 'Escape') later++ }], 'Escape')
    expect([stopped, later]).toEqual([false, 1])
  })
})

describe('round two 3: every Drop hint names the action, and the shortest fits at his 0.85 zoom', () => {
  it('four forms, each says Drop and ends with a period; the last is 129 px at 18.8 px, inside the 172 px field', () => {
    const { chat } = loadChat(true)
    const forms = /data-hints-drop="([^"]*)"/.exec(chat._chatSkeleton())![1]!.split('|')
    expect(forms).toEqual(['Drop a thought. It is not sent to anyone.', 'Drop a thought. Not sent to anyone.', 'Drop. Not sent to anyone.', 'Drop, not sent.'])
    for (const f of forms) { expect(f.startsWith('Drop'), f).toBe(true); expect(f.endsWith('.'), f).toBe(true) }
    expect(Math.round(textWidth('Drop, not sent.', 18.8))).toBe(129)
    expect(textWidth('Drop, not sent.', 18.8) + 2, 'the 0.85 zoom field').toBeLessThanOrEqual(172)
    // The steps really get shorter at 16 px and at 18.8 px.
    for (const px of [16, 18.8]) for (let i = 1; i < forms.length; i++) expect(textWidth(forms[i]!, px)).toBeLessThan(textWidth(forms[i - 1]!, px))
  })
  it('at his 0.85 zoom (172 px of room at 18.8 px) Drop chosen shows "Drop, not sent."; the Drop word\'s tooltip is the first form', () => {
    const canvas = { font: '', measureText: (t: string) => ({ width: textWidth(t, Number(/(\d+(?:\.\d+)?)px/.exec(canvas.font)![1])) }) }
    const a = loadChat(true, { style: { paddingLeft: '8px', paddingRight: '8px', fontStyle: 'normal', fontWeight: '400', fontSize: '18.8px', fontFamily: "'DM Sans'" }, canvas })
    const attrs: Record<string, string> = { placeholder: 'Ask or drop', 'data-hints': 'Ask COS or drop a thought|Ask or drop a thought|Ask or drop',
      'data-hints-drop': 'Drop a thought. It is not sent to anyone.|Drop a thought. Not sent to anyone.|Drop. Not sent to anyone.|Drop, not sent.' }
    a.inputs['cos-input'] = { clientWidth: 188, value: '', focus() {}, getAttribute: (k: string) => attrs[k] ?? null, setAttribute: (k: string, v: string) => { attrs[k] = v } } as any
    a.chat.onClick(tapOn({ 'data-cos': 'send-as', 'data-as': 'drop' }))
    expect(attrs.placeholder).toBe('Drop, not sent.')
    expect(chatParts(loadChat(true).chat._chatSkeleton()).line).toContain('title="Drop a thought. It is not sent to anyone.">Drop</button>')
    expect(loadChat(true).chat._chatSkeleton(), 'one phrasing: the old sentence is drawn nowhere').not.toContain('A drop never sends anything to anyone')
  })
})
