/**
 * Anand slide 19, review fix (Codex, real WebKit, 2026-12-04): Settings' web app update check runs by itself when Settings
 * opens. Its start and its answer re-rendered the whole pane, so with the page's fetch held, "~/release-fixture" typed in
 * Extra folders with four characters selected was emptied and lost focus when the answer arrived. Now the check redraws
 * its own row only. Runs the real panes/settings.js in a vm (the harness of refresh-keep-web.test.ts: a fake pane whose
 * innerHTML rebuilds its form fields, so a re-render really replaces them), with fetch held until released.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const HERE = dirname(fileURLToPath(import.meta.url))
const SETTINGS = readFileSync(join(HERE, 'panes', 'settings.js'), 'utf8')
const unesc = (s: string) => s.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

type El = { tagName: string; id: string; attrs: Record<string, string>; value: string; selectionStart: number; selectionEnd: number; type: string; defaultValue: string
  getAttribute: (k: string) => string | null; focus: (o?: unknown) => void; setSelectionRange: (a: number, b: number) => void; closest: () => null }

function harness() {
  const doc: any = { activeElement: null as El | null, getElementById: () => null, querySelectorAll: () => [] }
  let html = '', els: El[] = [], paneRenders = 0
  const listeners: Record<string, (e: unknown) => void> = {}
  const make = (tag: string, attrStr: string): El => {
    const attrs: Record<string, string> = {}
    attrStr.replace(/([a-zA-Z0-9-]+)="([^"]*)"/g, (_m, k, v) => { attrs[k] = unesc(v); return '' })
    const value = attrs.value ?? ''
    const el: El = { tagName: tag.toUpperCase(), id: attrs.id || '', attrs, value, defaultValue: value, type: attrs.type || 'text', selectionStart: value.length, selectionEnd: value.length,
      getAttribute: (k: string) => (k in attrs ? attrs[k] : null), focus: () => { doc.activeElement = el },
      setSelectionRange: (a: number, b: number) => { el.selectionStart = a; el.selectionEnd = b }, closest: () => null }
    return el
  }
  // The row's own box: writing it touches nothing else in the pane (as a real child node). Its button is a new node on
  // every write; a disabled one cannot take focus (as in a browser), and a write drops the old one's focus.
  const box: any = { innerHTML: '', writes: 0, btn: null as any, contains: (e: unknown) => !!e && e === box.btn,
    querySelector: (s: string) => (s === 'button' ? box.btn : null) }
  const boxProxy = new Proxy(box, { set: (o: any, k, v) => {
    if (k === 'innerHTML') {
      o.writes++
      if (doc.activeElement === o.btn) doc.activeElement = null
      const m = /<button[^>]*>/.exec(String(v)), disabled = !!m && /\sdisabled[\s>]/.test(m[0])
      o.btn = m ? { html: m[0], disabled, focus: () => { if (!disabled) doc.activeElement = o.btn } } : null
    }
    o[k] = v; return true } })
  const pane: any = {
    get innerHTML() { return html },
    set innerHTML(h: string) {
      html = h; paneRenders++
      if (doc.activeElement && els.includes(doc.activeElement)) doc.activeElement = null   // a replaced node loses focus
      els = []
      h.replace(/<input\b([^>]*)>/g, (_m, a) => { els.push(make('input', a)); return '' })
    },
    querySelectorAll: () => els,
    querySelector: (sel: string) => {
      if (sel === '#set-webapp') return html.includes('id="set-webapp"') ? boxProxy : null
      const id = /^#([\w-]+)$/.exec(sel); if (id) return els.find(e => e.id === id[1]) || null
      return null
    },
    addEventListener: (type: string, fn: (e: unknown) => void) => { listeners[type] = fn },
    classList: { contains: () => false, toggle: () => {}, add: () => {}, remove: () => {} },
  }
  const answers: Record<string, unknown> = { '/api/health': { status: 'ok', server_version: '7.0.123' }, '/api/session-files/settings': { enabled: false }, '/api/preview-folders/settings': { folders: [] } }
  let loadFn: ((args?: string[]) => void) | null = null
  const W = {
    $: (id: string) => (id === 'pane-settings' ? pane : pane.querySelector('#' + id)), esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;'),
    state: { serverName: 'Test-Mac' }, skeletonRows: () => '<i></i>', toast: () => {}, copyText: () => Promise.resolve(), parseRoute: () => ({ pane: 'settings', args: [] }),
    go: () => {}, setCrumb: () => {}, armTap: () => true, petPrefs: () => ({}), setPetPrefs: () => {}, resetTodayBrief: () => {}, clock: () => '4:00 PM',
    registerPane: (_n: string, def: { load: (args?: string[]) => void }) => { loadFn = def.load },
    api: (path: string) => { const key = path.split('?')[0]; return key in answers ? Promise.resolve(answers[key]) : Promise.reject(Object.assign(new Error('404'), { status: 404 })) },
  }
  const fetches: Array<(html: string) => void> = []
  const fetch = () => new Promise(res => fetches.push((body: string) => res({ ok: true, text: () => Promise.resolve(body) })))
  class DOMParser { parseFromString() { return { getElementById: () => null, querySelectorAll: () => [] } } }
  const ctx = vm.createContext({ window: { COSWeb: W }, document: doc, fetch, DOMParser, console, Promise, Number, String, isFinite, Date, Array, Object, JSON, Math, setTimeout, clearTimeout })
  vm.runInContext(SETTINGS, ctx)
  const flush = async () => { for (let i = 0; i < 6; i++) await new Promise(r => setTimeout(r, 0)) }
  return {
    pane, doc, box, flush, fetches, renders: () => paneRenders,
    open: async () => { loadFn!([]); await flush() },
    click: (act: string) => listeners.click({ target: { closest: (sel: string) => (sel === '[data-set]' ? { getAttribute: (k: string) => (k === 'data-set' ? act : null) } : null) } }),
  }
}

describe('round two: Check for update keeps keyboard focus through the check', () => {
  it('pressed with the keyboard: focus is on the button while it checks and after the result', async () => {
    const h = harness()
    await h.open(); h.fetches[0]('<html></html>'); await h.flush()
    h.box.btn.focus()
    expect(h.doc.activeElement).toBe(h.box.btn)
    h.click('webapp-check')
    expect(h.box.btn.html).toContain('aria-disabled="true"')
    expect(h.box.btn.disabled).toBe(false)
    expect(h.doc.activeElement, 'focus stays on the (new) button while it checks').toBe(h.box.btn)
    h.click('webapp-check')                          // a press while it checks does nothing
    expect(h.fetches).toHaveLength(2)
    h.fetches[1]('<html></html>'); await h.flush()
    expect(h.doc.activeElement, 'and is on the button after the result').toBe(h.box.btn)
    expect(h.box.btn.html).not.toContain('aria-disabled')
  })
})

describe('the web app check never redraws the pane under someone typing (slide 19 review fix)', () => {
  it('typed words, caret and selection in Extra folders survive the check’s start and its answer', async () => {
    const h = harness()
    await h.open()                                    // Settings opens: the check starts by itself and waits on the page
    expect(h.fetches).toHaveLength(1)
    const field = h.pane.querySelector('#pf-input') as El
    expect(field, 'Extra folders is on the page').toBeTruthy()
    field.value = '~/release-fixture'; field.focus(); field.setSelectionRange(2, 6)
    const before = h.renders()
    h.click('webapp-check')                          // a second check while one runs: nothing
    h.fetches[0]('<html></html>'); await h.flush()    // the answer arrives (here: no lists, so unavailable)
    expect(h.renders(), 'the pane was not re-rendered').toBe(before)
    expect(h.pane.querySelector('#pf-input')).toBe(field)
    expect([field.value, field.selectionStart, field.selectionEnd]).toEqual(['~/release-fixture', 2, 6])
    expect(h.doc.activeElement).toBe(field)
    expect(h.box.innerHTML).toContain('The update check is unavailable here.')
  })
  it('Check for update, pressed while a field holds a draft: the row says Checking and then answers; the draft stays', async () => {
    const h = harness()
    await h.open(); h.fetches[0]('<html></html>'); await h.flush()
    const field = h.pane.querySelector('#pf-input') as El
    field.value = '~/drafts'; field.focus(); field.setSelectionRange(1, 3)
    const before = h.renders(), writes = h.box.writes
    h.click('webapp-check')
    expect(h.box.innerHTML).toContain('Checking for an update.')
    h.fetches[1]('<html></html>'); await h.flush()
    expect(h.box.writes - writes).toBe(2)
    expect(h.renders()).toBe(before)
    expect([field.value, field.selectionStart, field.selectionEnd, h.doc.activeElement === field]).toEqual(['~/drafts', 1, 3, true])
  })
})
