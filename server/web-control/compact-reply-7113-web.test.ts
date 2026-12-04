/**
 * 7.0.113 (Miles 14:37 "Fold into 7.0.113", 14:59 "This looks great", reply-box-preview.html; IMG_1342): the compact
 * reply box in every state, draft photos as thumbnails with the viewer that steps through them and closes on Back, and
 * every fixed overlay kept inside the app's box (never under the Duo's side strip). The viewer runs the REAL
 * wireImagePreview from panes/cos-chat.js against a small fake DOM; sendActSync is app.js's own. WebKit renders and the
 * measured bounds are in build-7113 (render_7113.cjs), which these cannot replace.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const APP = read('app.js'), CHAT = read('panes/cos-chat.js'), SX_CSS = read('panes/sessions.css'), TA_CSS = read('panes/today-actions.css')
const CSS = read('app.css'), CHAT_CSS = read('panes/cos-chat.css'), HTML = read('index.html'), TA = read('panes/today-actions.js')

function fnOf(src: string, name: string): string {
  const a = src.indexOf('  function ' + name + '(')
  expect(a, name).toBeGreaterThan(-1)
  let i = src.indexOf('{', a), depth = 0
  for (; i < src.length; i++) { const c = src[i]; if (c === '{') depth++; else if (c === '}') { depth--; if (depth === 0) break } }
  return src.slice(a, i + 1)
}

// ── the round button follows its word ─────────────────────────────────────────────────────────────────────────────
describe('the round button\'s icon follows its word (sendActSync), the word stays its name', () => {
  const SRC = fnOf(APP, 'sendActOf') + fnOf(APP, 'sendActSync')
  function button(text: string) {
    const attrs: Record<string, string> = {}
    return { textContent: text, attrs, setAttribute(k: string, v: string) { attrs[k] = v }, getAttribute(k: string) { return attrs[k] ?? null } }
  }
  it('Queue words are the queue icon, every other word the arrow; a change of word follows it', () => {
    const observers: Array<() => void> = [], watched: Array<{ target: unknown; fn: () => void }> = []
    class MO { constructor(public fn: () => void) { observers.push(fn) } observe(target: unknown) { watched.push({ target, fn: this.fn }) } }
    // eslint-disable-next-line no-new-func
    const sync = new Function('MutationObserver', SRC + '\nreturn sendActSync;')(MO) as (b: unknown) => void
    for (const [word, act] of [['Send', 'send'], ['Queue', 'queue'], ['Queue message', 'queue'], ['Queue with files', 'queue'], ['Send with file', 'send'], ['Uploading', 'send'], ['Sending', 'send']]) {
      const b = button(word); sync(b); expect(b.attrs['data-act'], word).toBe(act)
    }
    const b = button('Send'); sync(b); sync(b)
    expect(observers, 'one watch per button').toHaveLength(8)
    b.textContent = 'Queue message'; watched.filter(w => w.target === b).forEach(w => w.fn())   // the browser reports the change
    expect(b.attrs['data-act']).toBe('queue')
    expect(b.textContent, 'the word is kept').toBe('Queue message')
  })
  it('the reader and the Today sheet both watch their button; the reader has no Hide keyboard', () => {
    expect(APP).toContain("if (typeof sendActSync === 'function') sendActSync($('session-send'));")
    expect(TA).toContain("if (W.sendActSync) W.sendActSync($('ta-send'));")
    const form = APP.slice(APP.indexOf('\'<form class="composer att-composer" id="session-form"'), APP.indexOf("'</form><div class=\"status-line\" id=\"session-status\""))
    expect(form).not.toContain('Hide keyboard')
    expect(SX_CSS).toContain('#session-form .keyboard-dismiss { display: none !important; }')
  })
})

// ── one compact row in every state but a request card ─────────────────────────────────────────────────────────────
describe('the compact reply box holds in every state (the one exception is a request card)', () => {
  it('no rule gates the round button on the keyboard, a draft, files or the passkey path any more', () => {
    expect(SX_CSS).not.toMatch(/html:not\(\.kb-up\) \.sx-docked #session-form:not\(\.has-turn-files\)/)
    expect(SX_CSS).not.toContain("'hide pk send'")
    expect(SX_CSS).not.toContain("grid-template-areas: 'note note' 'input input' 'pk send'")
    expect(SX_CSS).toContain("grid-template-areas: 'card card card card' 'note note note note' 'x2 x2 x2 x2' 'x2n x2n x2n x2n' 'stop stop stop stop' 'files files files files' 'clip input pk send';")
    expect(SX_CSS).toContain('.sx-docked #session-form:not(.pa-req) #session-send {')
    // The request card keeps its worded place (the base rule, untouched).
    expect(SX_CSS).toContain('.sx-docked #session-form.pa-req .pa-go { grid-area: send; width: 140px; }')
  })
  it('7.0.114 (Codex): the round buttons keep a visible focus ring; the clip sits level with the row; the viewer leaves room for its strip', () => {
    expect(SX_CSS).toContain('.sx-docked #session-form:not(.pa-req) #session-send:focus-visible { outline: 2px solid var(--on-accent); outline-offset: -4px; }')
    expect(TA_CSS).toContain('#ta-send:focus-visible { outline: 2px solid var(--on-accent); outline-offset: -4px; }')
    expect(SX_CSS).toContain('.sx-docked #session-form:not(.pa-req) #session-clip:not(:empty) { height: 44px; align-items: center; }')
    expect(CHAT_CSS).toContain('#attachment-image-dialog:has(#attachment-image-strip:not([hidden])) { --attachment-image-controls: 106px; }')
    // Today's send word comes from the reader's phone renderer, which the session kit hands it.
    expect(APP).toContain('phoneOffer: paintWebKeyOffer, approvePhone: approveOnPhone, phoneBusy: function (r) { phoneBusyPaint(r); },')
    expect(TA).toContain('if (!sending && st !== \'waiting\' && O.r && K.phoneBusy) K.phoneBusy(O.r);')
  })
  it('the pill, the 44 px targets, the key as an icon, the two glyphs (reply-box-preview.html)', () => {
    expect(SX_CSS).toContain('.sx-docked #session-form { --send-round: 44px; border-radius: 26px; padding: 5px; }')
    expect(SX_CSS).toContain("#session-send[data-act='queue']::before, #ta-send[data-act='queue']::before {")
    expect(SX_CSS).toContain("M5 8h14M5 12h14M5 16h9'/%3E%3Cpath d='M17 15l3 2-3 2'")
    expect(SX_CSS).toContain('.sx-docked #session-form:not(.pa-req) .pa-go { position: relative; width: 44px; height: 44px; min-height: 44px;')
    expect(SX_CSS).toContain('.sx-docked #session-form:not(.pa-req) #session-clip .cc-attach { width: 44px; height: 44px; border: 0;')
    expect(TA_CSS).toContain('#ta-form { border-radius: 26px; padding: 5px; }')
    expect(TA_CSS).toContain('#ta-form:not(.pa-req) .pa-go { position: relative; width: 44px; height: 44px;')
  })
})

// ── fixed overlays inside the app's box ───────────────────────────────────────────────────────────────────────────
describe('every fixed overlay stays inside the app\'s box, never under the Duo\'s side strip (IMG_1342)', () => {
  it('the overlays are inset by the screen\'s own side insets, which nothing resets', () => {
    expect(CSS).toContain('--edge-left: env(safe-area-inset-left, 0px);')
    expect(CSS).toContain('--edge-right: env(safe-area-inset-right, 0px);')
    expect(CSS).toContain('html :is(.sheet-backdrop, .mm-backdrop, .mm-graph.full, .u-range-back, .ta-layer, .rm-view) { left: var(--edge-left); right: var(--edge-right); --safe-left: 0px; --safe-right: 0px; }')
    expect(CSS).toContain('html :is(#session-start-dialog, #attachment-image-dialog) { inset-inline: var(--edge-left) var(--edge-right);')
    // Nothing else may write --edge-*: .main-col resets --safe-right, never these.
    const all = [CSS, SX_CSS, TA_CSS, CHAT_CSS, read('control.css'), read('panes/memories.css')].join('\n')
    expect(all.match(/--edge-(left|right)\s*:/g)).toHaveLength(2)
    // The Ask sheet is a .sheet-backdrop.
    expect(HTML).toContain('<div id="ask-sheet" class="sheet-backdrop hidden"')
  })
  it('the Ask sheet\'s right edge never passes the app\'s width: the computed bounds rule, worked through for the folded Duo', () => {
    // The device's numbers (IMG_1342): a 466 px wide page with the strip's 84 px at the right. The backdrop is fixed,
    // inset 0, then the rule's left and right: its box is [left, innerWidth - right].
    const rule = /html :is\([^)]*\.sheet-backdrop[^)]*\) \{ left: var\(--edge-left\); right: var\(--edge-right\);/.test(CSS)
    expect(rule).toBe(true)
    const innerWidth = 466, edgeRight = 84
    const right = innerWidth - (rule ? edgeRight : 0)
    expect(right, 'the sheet ends where the app does').toBeLessThanOrEqual(innerWidth - edgeRight)
  })
})

// ── draft photos and the viewer ───────────────────────────────────────────────────────────────────────────────────
class N {
  attrs: Record<string, string> = {}; listeners: Record<string, Array<(e: any) => void>> = {}; hidden = false; disabled = false; textContent = ''; isConnected = true
  innerHTML = ''; src = ''; alt = ''; onload: any; onerror: any; onclick: any; children: N[] = []; parentElement: N | null = null; focused = false
  constructor(public id = '', public doc: any = null) {}
  setAttribute(k: string, v: string) { this.attrs[k] = String(v) } getAttribute(k: string) { return k in this.attrs ? this.attrs[k]! : null }
  removeAttribute(k: string) { delete this.attrs[k] } hasAttribute(k: string) { return k in this.attrs }
  addEventListener(t: string, fn: (e: any) => void) { (this.listeners[t] ??= []).push(fn) }
  fire(t: string, e: any = {}) { (this.listeners[t] || []).forEach(f => f(e)) }
  focus() { this.focused = true; if (this.doc) this.doc.activeElement = this }
  querySelector(sel: string): any { if (sel === 'img') return this.children.find(c => c.id === 'img') || null; if (sel === '[data-image-preview]') return this.children.find(c => c.hasAttribute('data-image-preview')) || null; return null }
  querySelectorAll(sel: string): any[] { if (sel === '[data-image-preview]') return this.children.flatMap(c => c.hasAttribute('data-image-preview') ? [c] : c.children.filter(k => k.hasAttribute('data-image-preview'))); if (sel === '[data-ai-at]') return this.strips; return [] }
  strips: N[] = []
  closest(sel: string): any { let n: N | null = this; while (n) { if (sel === '[data-image-preview]' && n.hasAttribute('data-image-preview')) return n; if (sel === '[data-chip]' && n.hasAttribute('data-chip')) return n; if (sel === '[data-ai-at]' && n.hasAttribute('data-ai-at')) return n; n = n.parentElement } return null }
  pause() {} load() {} play() { return null }
}
function viewer(nImages: number) {
  const doc: any = { activeElement: null, listeners: {} as Record<string, Array<(e: any) => void>>, addEventListener(t: string, f: any) { (this.listeners[t] ??= []).push(f) }, querySelector: () => null }
  const ids: Record<string, N> = {}
  for (const id of ['attachment-image-full', 'attachment-image-title', 'attachment-image-status', 'attachment-image-nav', 'attachment-image-prev', 'attachment-image-next', 'attachment-video-full', 'attachment-image-stage', 'attachment-image-count', 'attachment-image-strip', 'attachment-image-close']) ids[id] = new N(id, doc)
  const strip = ids['attachment-image-strip']!
  Object.defineProperty(strip, 'innerHTML', { set(v: string) { strip.strips = [...v.matchAll(/data-ai-at="(\d+)"/g)].map(m => { const b = new N('', doc); b.setAttribute('data-ai-at', m[1]!); b.parentElement = strip; return b }) }, get() { return '' } })
  const dialog: any = new N('attachment-image-dialog', doc); dialog.open = false
  dialog.showModal = () => { dialog.open = true }; dialog.close = () => { if (!dialog.open) return; dialog.open = false; dialog.fire('close') }
  // The draft's tiles: one group, nImages chips, each with its preview button holding a thumbnail.
  const group = new N('files', doc), triggers: N[] = []
  for (let i = 0; i < nImages; i++) {
    const chip = new N('', doc); chip.setAttribute('data-chip', 'c' + i); chip.parentElement = group; group.children.push(chip)
    const t = new N('', doc); t.setAttribute('data-image-preview', '/api/media/m' + i + '/content?variant=draft-image'); t.setAttribute('data-image-name', 'IMG_' + i + '.jpeg'); t.parentElement = chip; chip.children.push(t)
    const img = new N('img', doc); img.src = 'blob:thumb' + i; t.children.push(img); triggers.push(t)
  }
  const win: any = { listeners: {} as Record<string, Array<(e: any) => void>>, addEventListener(t: string, f: any) { (this.listeners[t] ??= []).push(f) }, COSWeb: {} }
  const history: any = { length: 5, state: { cosNav: 1 }, forwards: 0, replaceState(s: unknown) { this.state = s }, pushState(s: unknown) { this.length++; this.state = s }, back() { this.length--; this.state = { cosNav: 1 }; queueMicrotask(() => (win.listeners.popstate || []).forEach((f: any) => f({ state: this.state }))) }, forward() { this.forwards++ } }
  const W: any = win.COSWeb
  const src = fnOf(CHAT, 'wireImagePreview')
  // eslint-disable-next-line no-new-func
  new Function('$', 'document', 'window', 'history', 'W', 'esc', 'CSS', 'setTimeout', src + '\nwireImagePreview(arguments[8]);')(
    (id: string) => ids[id] ?? null, doc, win, history, W, (s: unknown) => String(s), { escape: (s: string) => s }, (f: () => void) => 0, dialog)
  const tap = (t: N) => (doc.listeners.click || []).forEach((f: any) => f({ target: t }))
  const back = (e: any) => { history.length--; (win.listeners.popstate || []).forEach((f: any) => f(e)) }
  const hashchange = () => (win.listeners.hashchange || []).forEach((f: any) => f({}))
  const forward = (e: any) => { history.length++; (win.listeners.popstate || []).forEach((f: any) => f(e)) }
  return { ids, dialog, triggers, tap, back, history, W, strip, hashchange, forward }
}
describe('7.0.114 (Codex, blocker): the thumbnail previews from its centre; only its corner removes', () => {
  it('worked from the stylesheet\'s own numbers: the x\'s 44 px target never covers the tile\'s centre, and covers its corner', () => {
    const tile = Number(/\.cc-chip:not\(\.failed\):has\(\.cc-image-trigger img\) \{[^}]*width: (\d+)px/.exec(CHAT_CSS)![1])
    const x = /\.cc-chip-x \{ position: absolute; top: (-?\d+)px; right: (-?\d+)px; width: (\d+)px; height: (\d+)px;/.exec(CHAT_CSS)!
    const [top, right, w, h] = [Number(x[1]), Number(x[2]), Number(x[3]), Number(x[4])]
    const box = { left: tile - right - w, right: tile - right, top, bottom: top + h }
    const inside = (px: number, py: number) => px >= box.left && px <= box.right && py >= box.top && py <= box.bottom
    expect([tile, w, h]).toEqual([56, 44, 44])
    expect(inside(tile / 2, tile / 2), 'the centre previews').toBe(false)
    expect(inside(tile, 0), 'the corner removes').toBe(true)
    // At least three quarters of the tile previews.
    const covered = Math.max(0, Math.min(tile, box.right) - Math.max(0, box.left)) * Math.max(0, Math.min(tile, box.bottom) - Math.max(0, box.top))
    expect(covered / (tile * tile)).toBeLessThanOrEqual(0.25)
    // The tile never clips the x's reach, and the files box keeps room for it.
    expect(CHAT_CSS).toContain('min-width: 0; padding: 0; border: 0; background: transparent; overflow: visible; }')
    expect(CHAT_CSS).toContain('#session-files:has(.cc-image-trigger img) { max-height: 76px; }')
    expect(CHAT_CSS).toContain(':is(#session-files, #ta-files, [data-cos-chips]:not(.hidden)) { display: flex; flex-wrap: wrap; gap: 16px; align-items: flex-end; padding-top: 14px; padding-right: 14px; }')
  })
})

describe('draft photos: thumbnails above the field, the viewer steps through them, Back closes it', () => {
  it('a draft photo is a 56 px thumbnail with its x; a file that is not an image keeps its card (CSS); the chip draws the image', () => {
    expect(CHAT_CSS).toContain(':is(#session-files, #ta-files, [data-cos-chips]:not(.hidden)) .cc-chip:not(.failed):has(.cc-image-trigger img) { position: relative; display: block; flex: none; width: 56px; height: 56px;')
    expect(CHAT_CSS).toContain('.cc-chip-x { position: absolute; top: -22px; right: -22px; width: 44px; height: 44px;')
    expect(CHAT).toContain("variant=draft-image")
    expect(CHAT).toContain("var icon = thumb ? '<img src=\"' + esc(thumb) + '\" alt=\"\">'")
  })
  it('a tap opens the viewer at that photo, with its count and a strip; next and previous clamp at the ends (they never wrap)', () => {
    const v = viewer(3)
    v.tap(v.triggers[1]!)
    expect(v.dialog.open).toBe(true)
    expect(v.ids['attachment-image-count']!.textContent).toBe('2 of 3')
    expect(v.ids['attachment-image-title']!.textContent).toBe('IMG_1.jpeg')
    expect(v.strip.hidden).toBe(false)
    expect(v.strip.strips.map(b => b.getAttribute('aria-current'))).toEqual([null, 'true', null])
    v.ids['attachment-image-next']!.onclick(); expect(v.ids['attachment-image-count']!.textContent).toBe('3 of 3')
    expect(v.ids['attachment-image-next']!.disabled, 'at the end').toBe(true)
    v.ids['attachment-image-next']!.onclick(); expect(v.ids['attachment-image-count']!.textContent, 'clamps, no wrap').toBe('3 of 3')
    v.strip.fire('click', { target: v.strip.strips[0] })
    expect(v.ids['attachment-image-count']!.textContent, 'the strip jumps').toBe('1 of 3')
    v.ids['attachment-image-prev']!.onclick(); expect(v.ids['attachment-image-count']!.textContent, 'clamps at the start').toBe('1 of 3')
    // One photo: no count, no strip.
    const one = viewer(1); one.tap(one.triggers[0]!)
    expect([one.ids['attachment-image-count']!.textContent, one.strip.hidden]).toEqual(['', true])
  })
  it('Close (or the dark area, or Escape) returns focus to the thumbnail and leaves history as it was', async () => {
    const v = viewer(2)
    const before = v.history.length
    v.tap(v.triggers[0]!)
    expect(v.history.length, 'one entry while open').toBe(before + 1)
    v.dialog.close()
    expect(v.W.imageDialogPop({}), 'its quiet Back is still on its way: the page\'s listeners must leave it alone').toBe(true)
    await Promise.resolve()
    expect(v.history.length, 'the same entries after close').toBe(before)
    expect(v.triggers[0]!.focused, 'focus back on the thumbnail').toBe(true)
    expect(v.W.imageDialogPop({}), 'its own Back is over').toBe(false)
  })
  it('Back closes the viewer only: the pop is marked as the viewer\'s for the page\'s other listeners, and nothing more is taken off', () => {
    const v = viewer(2)
    const before = v.history.length
    v.tap(v.triggers[1]!)
    expect(v.W.imageDialogPop({}), 'while open, a pop is the viewer\'s').toBe(true)
    const e: any = {}
    v.back(e)                                       // the browser's Back pops the viewer's entry
    expect([v.dialog.open, e.__cosImagePop, v.history.length], 'closed, marked, no second step back').toEqual([false, true, before])
    expect(v.triggers[1]!.focused).toBe(true)
    expect(v.W.imageDialogPop({}), 'a later Back is the page\'s').toBe(false)
  })
  it('leaving for another page closes the viewer and never steps history back under the new page', () => {
    const v = viewer(2)
    v.tap(v.triggers[0]!)
    const open = v.history.length
    ;(v as any).hashchange()
    expect([v.dialog.open, v.history.length]).toEqual([false, open])
  })
  it('7.0.114 (Codex): Forward (or Back) onto an entry the viewer left behind is skipped, and that pop is the viewer\'s', async () => {
    const v = viewer(2)
    v.tap(v.triggers[0]!); v.dialog.close(); await Promise.resolve()
    const len = v.history.length
    const e: any = { state: { cosNav: 1, cosImageDialog: 1 } }   // the browser's Forward onto the closed viewer's entry
    expect(v.W.imageDialogPop(e), 'Ask\'s and Today\'s listeners leave it alone').toBe(true)
    v.forward(e)
    expect([e.__cosImagePop, v.dialog.open], 'marked, nothing reopened').toEqual([true, false])
    // 7.0.115 (Codex): it came from the entry under it (a Forward), so it goes on forward, never back (no bounce).
    expect([v.history.forwards, v.history.length], 'skipped forward').toEqual([1, len + 1])
    expect(v.W.imageDialogOpen()).toBe(false)
    expect(v.history.state).toEqual({ cosNav: 1, cosClosedViewer: 'cosImageDialog' })
    // Back onto it from a newer page (anything but the entry under it) skips back.
    const b: any = { state: { cosNav: 1, cosImageDialog: 1 } }
    v.history.state = { cosNav: 2 }; v.hashchange()   // a newer page, reached after the viewer closed
    v.back(b)
    await Promise.resolve()
    expect([b.__cosImagePop, v.history.forwards], 'marked, and not forward').toEqual([true, 1])
  })
  it('7.0.114 (Codex): a viewer entry is an overlay for the nav trail, and a reload steps back over one before restoring', () => {
    expect(APP).toContain('function navOverlay(st) { return !!(st && (st.cosImageViewer || st.cosImageDialog || st.cosTodayOverlay)); }')
    expect(APP).toContain("if (top && (top.cosImageDialog || top.cosImageViewer)) {")
  })
  it('Ask\'s and Today\'s popstate handlers ask the viewer first', () => {
    expect(APP).toContain('var CW = window.COSWeb; if (CW && CW.imageDialogPop && CW.imageDialogPop(e)) return;')
    expect(TA).toContain('|| !!(W.imageDialogPop && W.imageDialogPop(e));')
    expect(HTML).toContain('<div id="attachment-image-strip" class="ai-strip" hidden></div>')
  })
})
