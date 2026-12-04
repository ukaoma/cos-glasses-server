/**
 * Anand's priority fixes (Dec 2 call with Miles; COS_priority_fixes.pdf, wk49_2026), the reply box in Messages, the COS
 * thread and Ask, and the Today Ask box:
 *  - slide 3: the camera lives inside the clip at every width; a tap on the clip opens a small menu right above it
 *    (Take a photo, Choose a photo, Choose a file).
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
const CHAT = read('panes/cos-chat.js'), CMP = read('panes/composer.css'), APP = read('app.js')

type Listener = (e: any) => void
function loadChat(coarse: boolean) {
  const listeners: Record<string, Listener[]> = {}
  const W: Record<string, unknown> = {
    $: () => null, esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    toast: () => {}, autoGrow: () => {}, md: (s: unknown) => String(s), skeletonRows: () => '',
    toDate: (s: string) => new Date(s), readStore: () => ({}), writeStore: () => {},
    parseRoute: () => ({ pane: 'messages', args: ['cos'] }), go: () => {}, showAuth: () => {}, api: () => Promise.resolve({}),
  }
  const media = (q: string) => ({ matches: coarse && /pointer: coarse/.test(q), addEventListener: () => {} })
  const document = {
    addEventListener: (t: string, fn: Listener) => { (listeners[t] ??= []).push(fn) },
    querySelectorAll: () => [], querySelector: () => null, getElementById: () => null,
    activeElement: null as unknown, hidden: false, body: { scrollHeight: 0 }, scrollingElement: {}, createElement: () => ({ setAttribute() {}, classList: { add() {} } }),
  }
  const window = { COSWeb: W, matchMedia: media, scrollTo: () => {}, innerWidth: 390, innerHeight: 760, localStorage: { getItem: () => null, setItem: () => {} }, navigator: { userAgent: 'test', maxTouchPoints: coarse ? 5 : 0 } }
  const ctx = vm.createContext({ window, document, navigator: window.navigator, setTimeout, clearTimeout, console, Date, JSON, Math, Promise, localStorage: window.localStorage, crypto: globalThis.crypto })
  vm.runInContext(CHAT, ctx)
  const chat = W.cosChat as any
  const fire = (type: string, e: any) => (listeners[type] || []).forEach(fn => fn(e))
  return { chat, kit: chat.attach, fire, document }
}

/** A clip, its menu and three inputs, as clipHtml draws them, with the boxes clipPlace reads. */
function clipDom(o: { top?: number; offset?: [number, number]; disabled?: boolean } = {}) {
  const attrs: Record<string, string> = { 'aria-expanded': 'false' }
  let focused = ''
  const menu: any = { hidden: true, style: {} as Record<string, string> }
  const wrap: any = { querySelector: (s: string) => (s === '[data-clip-menu]' ? menu : null) }
  const btn: any = {
    isConnected: true, getClientRects: () => [1], focus: () => { focused = 'clip' },
    getBoundingClientRect: () => ({ top: o.top ?? 600, bottom: (o.top ?? 600) + 44, left: 20, right: 64 }),
    setAttribute: (k: string, v: string) => { attrs[k] = v }, getAttribute: (k: string) => attrs[k] ?? null,
    closest: (s: string) => (s === '[data-clip-open]' ? btn : s === '.cc-clip' ? wrap : null),
  }
  const inputs = ['Take a photo', 'Choose a photo', 'Choose a file'].map(name => ({
    name, disabled: !!o.disabled, focus: () => { focused = name },
    closest: (s: string) => (s === '[data-clip-menu]' ? menu : null),
  }))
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
    expect(html).toContain('<button type="button" class="cx-btn cc-attach" data-clip-open aria-expanded="false"')
    expect(html, 'the menu starts closed').toContain('class="cc-clip-menu" data-clip-menu role="group" aria-label="Attach photos or files" hidden>')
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
    expect(d.menu.hidden, 'the choice opened the browser picker; the menu goes').toBe(true)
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
    expect(APP).toContain("{ label: 'Attach a file', icon: 'clip', go: '#pane-messages .cc-composer [data-clip-open]', bar: true },")
    expect(APP).toContain("var clip = document.querySelector('#session-clip [data-clip-open]');")
    expect(APP).not.toContain('label:not(.cc-camera) [data-cos-file]')
  })
})
