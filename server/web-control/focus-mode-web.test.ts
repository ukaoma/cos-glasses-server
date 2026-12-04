/**
 * 7.0.53 focus mode, piece one (Miles 11/16 13:19; F1's direction A; the lead's 23:5x: A on the folded Duo and the phone,
 * Model and Effort folded, one tap back, his place and draft kept). Runs app.js's own focus controller (sliced out and run
 * against a fake page) and the real panes/cos-chat.js in a vm, and reads the CSS and markup it relies on.
 *
 * What only a browser proves (W1 checked it in the app's browser pane at 382x557, 402x874, 557x382 and 951x539 on F1's
 * mock; F1's WebKit pass owes it on the real engine): the first card he can see held within a pixel across enter and leave,
 * the strip's width kept, the stack at mid height on a phone, and the draft across a fold.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = readFileSync(join(HERE, 'app.js'), 'utf8')
const CHAT = readFileSync(join(HERE, 'panes', 'cos-chat.js'), 'utf8')
const HTML = readFileSync(join(HERE, 'index.html'), 'utf8')
const APP_CSS = readFileSync(join(HERE, 'app.css'), 'utf8')
const CHAT_CSS = readFileSync(join(HERE, 'panes', 'cos-chat.css'), 'utf8')
const BLOCK = APP.slice(APP.indexOf('  // ── focus mode (7.0.53'), APP.indexOf('  // ── layout reports and the visible box'))

class Cls { set = new Set<string>(); contains = (c: string) => this.set.has(c); add = (c: string) => { this.set.add(c) }; remove = (c: string) => { this.set.delete(c) }; toggle = (c: string, on?: boolean) => { const want = on ?? !this.set.has(c); if (want) this.set.add(c); else this.set.delete(c); return want } }
class Node0 { classList = new Cls(); hidden = false; focused = 0; focus() { this.focused++; doc.activeElement = this } }
let doc: any

function controller(o: { route?: { pane: string; args: string[] }; narrow?: boolean; touch?: boolean; stored?: string | null; noChat?: boolean; sheetOpen?: boolean } = {}) {
  const de = new Node0(), enter = new Node0(), leave = new Node0(), stack = new Node0(), sheet = new Node0()
  enter.classList.add('hidden'); stack.hidden = true
  if (!o.sheetOpen) sheet.classList.add('hidden')
  const listeners: Record<string, Array<(e: any) => void>> = {}
  doc = { documentElement: de, activeElement: null, addEventListener: (t: string, fn: (e: any) => void) => { (listeners[t] ??= []).push(fn) } }
  const ids: Record<string, Node0> = { 'focus-enter': enter, 'focus-leave': leave, 'focus-stack': stack, 'ask-sheet': sheet }
  let route = o.route ?? { pane: 'messages', args: ['cos'] }
  let narrow = o.narrow ?? true
  const mqListeners = new Map<string, () => void>()
  const matches = (q: string) => q === '(max-width: 599px)' ? narrow : !narrow && !!o.touch
  const store = new Map<string, string>(); if (o.stored != null) store.set('cos.focus', o.stored)
  const routeHooks: Array<() => void> = []
  const holds: number[] = [], latest: number[] = []
  const chat = o.noChat ? undefined : { holdPlace: (flip: () => void) => { holds.push(1); flip() }, latest: () => { latest.push(1) } }
  const window: any = {
    matchMedia: (q: string) => ({ get matches() { return matches(q) }, addEventListener: (_t: string, fn: () => void) => { mqListeners.set(q, fn) } }),
    COSWeb: { cosChat: chat, onRoute: (fn: () => void) => { routeHooks.push(fn) } },
  }
  const sessionStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, v) }, removeItem: (k: string) => { store.delete(k) } }
  // eslint-disable-next-line no-new-func
  new Function('window', 'document', '$', 'parseRoute', 'sessionStorage', BLOCK)(window, doc, (id: string) => ids[id] ?? null, () => route, sessionStorage)
  const fire = (t: string, e: any) => (listeners[t] ?? []).forEach(fn => fn(e))
  const tap = (act: string) => fire('click', { target: { closest: (s: string) => (s === '[data-focus]' ? { getAttribute: () => act } : null) } })
  const go = (r: { pane: string; args: string[] }) => { route = r; routeHooks.forEach(fn => fn()) }
  const fold = (n: boolean) => { const old = Array.from(mqListeners.keys()).map(matches); narrow = n; Array.from(mqListeners).forEach(([q, fn], i) => { if (old[i] !== matches(q)) fn() }) }
  routeHooks.forEach(fn => fn())   // the first route() at load
  return { de, enter, leave, stack, store, holds, latest, tap, go, fold, fire, api: window.COSWeb.focus, doc }
}
const on = (h: ReturnType<typeof controller>) => h.de.classList.contains('focus')

describe('focus mode: where it is offered', () => {
  it('on the COS thread below 600 px: the enter control shows, the stack does not', () => {
    const h = controller()
    expect(h.enter.classList.contains('hidden')).toBe(false)
    expect(h.stack.hidden).toBe(true)
    expect(on(h)).toBe(false)
  })
  it('the phone controls stay out of other routes and desktop layouts', () => {
    for (const route of [{ pane: 'messages', args: [] }, { pane: 'messages', args: ['cos', 'fi_9'] }, { pane: 'sessions', args: [] }, { pane: 'today', args: [] }]) {
      expect(controller({ route }).enter.classList.contains('hidden'), JSON.stringify(route)).toBe(true)
    }
    expect(controller({ narrow: false }).enter.classList.contains('hidden')).toBe(true)
  })
})

describe('focus mode: one tap in, one tap out, place held, kept for this tab', () => {
  it('enter: the class, the stack, the enter control gone, his place held, focus on Leave, and this tab remembers', () => {
    const h = controller()
    h.tap('enter')
    expect(on(h)).toBe(true)
    expect(h.stack.hidden).toBe(false)
    expect(h.enter.classList.contains('hidden')).toBe(true)
    expect(h.holds).toHaveLength(1)
    expect(h.doc.activeElement).toBe(h.leave)
    expect(h.store.get('cos.focus')).toBe('1')
  })
  it('leave: all of it back, place held again, focus on the enter control, the tab forgets', () => {
    const h = controller()
    h.tap('enter'); h.tap('leave')
    expect(on(h)).toBe(false)
    expect(h.stack.hidden).toBe(true)
    expect(h.enter.classList.contains('hidden')).toBe(false)
    expect(h.holds).toHaveLength(2)
    expect(h.doc.activeElement).toBe(h.enter)
    expect(h.store.has('cos.focus')).toBe(false)
  })
  it('a second enter does nothing (no second hold, nothing moves)', () => {
    const h = controller()
    h.tap('enter'); h.tap('enter')
    expect(h.holds).toHaveLength(1)
  })
  it('the newest-line control asks the chat for its newest line', () => {
    const h = controller()
    h.tap('enter'); h.tap('newest')
    expect(h.latest).toHaveLength(1)
    expect(on(h)).toBe(true)
  })
  it('Escape leaves; not while a sheet over the page is open', () => {
    const h = controller()
    h.tap('enter'); h.fire('keydown', { key: 'Escape' })
    expect(on(h)).toBe(false)
    const s = controller({ sheetOpen: true })
    s.tap('enter'); s.fire('keydown', { key: 'Escape' })
    expect(on(s)).toBe(true)
  })
  it('a reload in this tab comes back in focus; anything else stored is not focus', () => {
    expect(on(controller({ stored: '1' }))).toBe(true)
    expect(on(controller({ stored: 'yes' }))).toBe(false)
  })
  it('without the chat (an old pane) the class still flips', () => {
    const h = controller({ noChat: true })
    h.tap('enter')
    expect(on(h)).toBe(true)
  })
})

describe('focus mode: other panes and the fold', () => {
  it('leaving the thread (a session opened) drops the class but keeps the choice; coming back shows it again', () => {
    const h = controller()
    h.tap('enter')
    h.go({ pane: 'sessions', args: ['claude', 'x'] })
    expect(on(h)).toBe(false)
    expect(h.stack.hidden).toBe(true)
    expect(h.api.on()).toBe(true)
    h.go({ pane: 'messages', args: ['cos'] })
    expect(on(h)).toBe(true)
  })
  it('keeps a focused thread open when unfolded on a touch device', () => {
    const h = controller({ touch: true })
    h.tap('enter'); h.fold(false)
    expect(on(h)).toBe(true)
    expect(h.stack.hidden).toBe(true)
    h.tap('toggle')
    expect(on(h)).toBe(false)
    h.fold(true)
    expect(h.enter.classList.contains('hidden')).toBe(false)
  })
  it('changing to a desktop viewport drops the class, folding shut brings it back, each through the hold', () => {
    const h = controller()
    h.tap('enter')
    h.fold(false)
    expect(on(h)).toBe(false)
    expect(h.enter.classList.contains('hidden')).toBe(true)
    h.fold(true)
    expect(on(h)).toBe(true)
    expect(h.holds).toHaveLength(3)
  })
})

// ── the chat's side: the folded line and the hold ─────────────────────────────────────────────────────────────────
function chat(o: { models?: Array<{ value: string; label: string; available: boolean }>; model?: string; effort?: string } = {}) {
  const els: Record<string, any> = {}
  const document: any = { addEventListener: () => {}, querySelectorAll: (s: string) => (s === '[data-cos-model-slot]' ? (els.slot ? [els.slot] : []) : s === '[data-cos-pick]' ? (els.picks || []) : []), getElementById: () => null, activeElement: null, body: { scrollHeight: 0 }, scrollingElement: {}, createElement: () => ({ setAttribute() {}, classList: { add() {} } }) }
  const W: Record<string, unknown> = { $: () => null, esc: (s: unknown) => String(s), toast: () => {}, autoGrow: () => {}, md: (s: unknown) => String(s), skeletonRows: () => '',
    toDate: (s: string) => new Date(s), readStore: () => ({}), writeStore: () => {}, parseRoute: () => ({ pane: 'messages', args: ['cos'] }), go: () => {}, api: () => Promise.resolve({}) }
  const window = { COSWeb: W, matchMedia: () => ({ matches: false, addEventListener: () => {} }), scrollTo: () => {}, scrollBy: () => {}, localStorage: { getItem: () => null, setItem: () => {} } }
  vm.runInContext(CHAT, vm.createContext({ window, document, setTimeout, clearTimeout, console, Date, JSON, Math, Promise, localStorage: window.localStorage, crypto: globalThis.crypto }))
  const c = W.cosChat as any
  Object.assign(c._state, { models: o.models ?? null, model: o.model ?? '', effort: o.effort ?? '' })
  return { c, document, els }
}
describe('Model and Effort: one line under the box (Anand slide 5; the 7.0.53 folded line, now at every size)', () => {
  it('the line follows the box (the chat\'s and a numbered Reply\'s), and says what is chosen; no tune icon in the row', () => {
    const src = CHAT.slice(CHAT.indexOf('  function composerHtml(k, o) {'), CHAT.indexOf('  function hydrate(k) {'))
    expect(src, 'no tune icon (slide 5)').not.toContain('cc-me')
    expect(src).toContain("'</form>' + lineHtml(k === CHAT && drop);")
    expect(src).toContain("'<span class=\"cc-picks\" data-cos-model-slot title=\"' + esc(meLabel()) + '\">' + modelMenuHtml() + '</span>'")
    const line = (o: Parameters<typeof chat>[0]) => {
      const h = chat(o)
      const slot = { attrs: {} as Record<string, string>, setAttribute(k: string, v: string) { this.attrs[k] = v } }
      const pick = (which: string) => ({ innerHTML: '', getAttribute: (k: string) => (k === 'data-cos-pick' ? which : null) })
      const picks = [pick('model'), pick('effort')]
      h.els.slot = slot; h.els.picks = picks
      h.c._syncMenus()
      // The model's "Claude " is its own span (it goes below 330 px of line, the 382 px fix); the words read the same.
      return [slot.attrs.title, picks.map(p => p.innerHTML.replace(/<[^>]+>/g, '')).join(' · ')]
    }
    const models = [{ value: 'opus', label: 'Opus 5.5', available: true }]
    expect(line({ models })).toEqual(['Model and effort: default', 'Default model · Default effort'])
    expect(line({ models, model: 'opus' })).toEqual(['Model and effort: Opus 5.5, default', 'Opus 5.5 · Default effort'])
    expect(line({ models, effort: 'xhigh' })).toEqual(['Model and effort: default, extra high', 'Default model · Extra high effort'])
    expect(line({ models, model: 'opus', effort: 'max' })).toEqual(['Model and effort: Opus 5.5, max', 'Opus 5.5 · Max effort'])
    // A model the list no longer has still says what is set, never "default".
    expect(line({ models: [], model: 'gone-model' })).toEqual(['Model and effort: gone-model, default', 'gone-model · Default effort'])
  })
  it('a choice on the line is the choice (no sheet to open first): the select\'s change sets it, as before', () => {
    const h = chat()
    h.c.onChange({ target: { value: 'sonnet', hasAttribute: (a: string) => a === 'data-cos-model' } })
    h.c.onChange({ target: { value: 'high', hasAttribute: (a: string) => a === 'data-cos-effort' } })
    expect([h.c._state.model, h.c._state.effort]).toEqual(['sonnet', 'high'])
    expect(CHAT, 'the tune icon\'s open and close are gone').not.toContain('menus-open')
  })
})

describe('the hold across the flip (cos-chat.js holdPlace)', () => {
  const src = CHAT.slice(CHAT.indexOf('  function holdPlace(flip) {'), CHAT.indexOf('  function isComposerInput(el) {'))
  it('reading the newest line: flip, then the newest line again; else the same hold a quiet repaint uses; no chat on screen: just the flip', () => {
    expect(src).toContain("if (!feed || !chatVisible()) { flip(); return; }")
    expect(src).toContain('if (TAIL && TAIL.following) { flip(); scrollToEnd(feed); return; }')
    expect(src).toContain('keepPlace(flip, true);')
    expect(src.indexOf('chatVisible()')).toBeLessThan(src.indexOf('TAIL.following'))
    expect(src.indexOf('TAIL.following')).toBeLessThan(src.indexOf('keepPlace(flip, true)'))
  })
  it('both are exported for app.js', () => {
    expect(CHAT).toContain('    holdPlace: holdPlace, latest: latest,\n')
  })
})

describe('markup and styles', () => {
  it('the controls start hidden and say what they do; the icons are in the sprite', () => {
    expect(HTML).toContain('<button type="button" class="icon-btn focus-enter hidden" id="focus-enter" data-focus="enter" aria-label="Focus: the thread fills the screen">')
    expect(HTML).toContain('<div class="focus-stack" id="focus-stack" hidden>')
    expect(HTML).toContain('data-focus="leave" aria-label="Leave focus"')
    expect(HTML).toContain('data-focus="newest" aria-label="Go to the newest line"')
    for (const i of ['i-expand', 'i-collapse', 'i-down']) expect(HTML).toContain(`<symbol id="${i}" viewBox="0 0 24 24">`)
  })
  it('every focus rule is under html.focus inside the narrow query, or hides the controls by default; tokens only', () => {
    // The focus rules sit above the side rail's block, which stays last in app.css (side-rail-web reads it to the end).
    const appBlock = APP_CSS.slice(APP_CSS.indexOf('/* ── 7.0.53 focus mode'), APP_CSS.indexOf("/* ── 7.0.29: the folded Duo's side rail"))
    expect(APP_CSS.indexOf('/* ── 7.0.53 focus mode')).toBeLessThan(APP_CSS.indexOf("/* ── 7.0.29: the folded Duo's side rail"))
    const chatBlock = CHAT_CSS.slice(CHAT_CSS.indexOf('/* 7.0.53 focus mode'))
    for (const block of [appBlock, chatBlock]) {
      expect(block).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(/i)
      const inner = block.slice(block.indexOf('@media (max-width: 599px) {'))
      expect(inner.length).toBeGreaterThan(100)
    }
    expect(appBlock).toContain('html.focus .topbar, html.focus .navbar, html.focus .trail { display: none !important; }')
    expect(appBlock).toContain('html.focus.short-screen .rail > * { display: none !important; }')
    expect(chatBlock).toContain('.cc-me { display: none; }')
    expect(chatBlock).toContain('html.focus .cc-composer[data-cos-form="chat"]:not(.menus-open) > .cc-foot { display: none; }')
  })
})
