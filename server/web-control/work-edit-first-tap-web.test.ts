/**
 * Control audit P1 (Work edit and save, model arrival). Runs the REAL panes/work.js in a vm with a fake COSWeb and a small
 * fake DOM whose innerHTML setter turns every tag into an element, so a rebuild really replaces the button a finger is on.
 *
 *  - Edit task: typing a rename and leaving the field (change fires on blur, between pressing Save and letting go) used
 *    to rebuild the editor, so the first tap on Save landed on a removed node. Now the editor updates in place: the same
 *    Save element takes the tap, and exactly one save request goes out.
 *  - Start work: the Mac's model list arriving while the person types a note used to rebuild the form (focus, caret and
 *    an IME composition gone). Now the list changes in place; a focused picker is brought up to date when focus leaves.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SOURCE = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'panes', 'work.js'), 'utf8')
const flush = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise(r => setImmediate(r)) }
const esc = (s: unknown) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')

const ID = 'a1b2c3d4e5f6'
const WID = `task:quilt:${ID}`
const TASK = { id: ID, workIdentity: ID, domain: 'quilt', text: 'Ship the pricing page fix', workStage: 'draft', doneWhen: 'Live on staging',
  workRevision: 'f'.repeat(64), taskRevision: 'e'.repeat(64), createdAt: '2026-11-05', section: 'today', stage: 'planning' }
const ACTIVITY = { taskRevision: 'e'.repeat(64), capabilities: { progress: 1, requests: 1 }, activities: [] as unknown[] }
const HEALTH = { features: { durableQueryJobs: true, durableQueryJobsProtocol: 1, claude: true, codex: true } }
const MODELS_CATALOG = { options: [{ preference: 'codex-frontier', id: 'gpt-5.5' }, { preference: 'codex-balanced', id: 'gpt-5.5-mini' }] }
const SAVED = { workIdentity: ID, id: ID, workRevision: 'a'.repeat(64) }

class El {
  value = ''; disabled = false; hidden = false; textContent = ''; html = ''
  constructor(readonly dom: Dom, readonly tag: string, readonly attrs: Record<string, string>) {
    this.disabled = 'disabled' in attrs; this.hidden = 'hidden' in attrs
  }
  get id() { return this.attrs.id || '' }
  get name() { return this.attrs.name || '' }
  get type() { return this.attrs.type || '' }
  get tagName() { return this.tag.toUpperCase() }
  get innerHTML() { return this.html }
  set innerHTML(v: string) { this.html = v }
  getAttribute(n: string) { return n in this.attrs ? this.attrs[n]! : null }
  hasAttribute(n: string) { return n in this.attrs }
  closest(sel: string) { return sel === '[data-wk]' && 'data-wk' in this.attrs ? this : null }
  focus() { this.dom.active = this }
  blur() { if (this.dom.active === this) this.dom.active = null }
  matches(sel: string) { return this.dom.match(this, sel) }
  querySelector() { return null }
  querySelectorAll() { return [] }
  scrollIntoView() {}
  getBoundingClientRect() { return { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 } }
}
class Dom {
  els: El[] = []
  active: El | null = null
  writes = 0
  html = ''
  listeners: Record<string, Array<(e: any) => void>> = {}
  pane: any
  constructor() {
    const dom = this
    this.pane = {
      get innerHTML() { return dom.html },
      set innerHTML(v: string) { dom.write(v) },
      addEventListener: (t: string, fn: (e: any) => void) => { (dom.listeners[t] ??= []).push(fn) },
      querySelector: (sel: string) => dom.els.find(e => dom.match(e, sel)) ?? null,
      querySelectorAll: (sel: string) => dom.els.filter(e => dom.match(e, sel)),
      contains: (x: unknown) => dom.els.includes(x as El),
      classList: { contains: () => false, toggle() {}, add() {}, remove() {} },
      scrollIntoView() {},
    }
  }
  write(v: string) {
    this.writes++; this.html = v
    if (this.active && this.els.includes(this.active)) this.active = null   // a replaced node loses focus
    this.els = []
    const re = /<(button|textarea|input|select|p|label|span|div|section)\b([^>]*)>/g
    let m: RegExpExecArray | null
    while ((m = re.exec(v))) {
      const attrs: Record<string, string> = {}
      for (const a of m[2]!.matchAll(/([\w-]+)(?:="([^"]*)")?/g)) attrs[a[1]!] = a[2] === undefined ? '' : unesc(a[2])
      const el = new El(this, m[1]!, attrs)
      if (m[1] === 'textarea') { const end = v.indexOf('</textarea>', m.index); el.value = unesc(v.slice(m.index + m[0].length, end)) }
      if (m[1] === 'input') el.value = attrs.value ?? ''
      if (m[1] === 'select') {
        const end = v.indexOf('</select>', m.index); el.html = v.slice(m.index + m[0].length, end)
        const sel = /<option value="([^"]*)" selected>/.exec(el.html); el.value = sel ? unesc(sel[1]!) : ''
      }
      this.els.push(el)
    }
  }
  match(e: El, sel: string) {
    const m = /^(\w+)?\[([\w-]+)(?:="([^"]*)")?\]$/.exec(sel)
    if (m) return (!m[1] || e.tag === m[1]) && m[2]! in e.attrs && (m[3] === undefined || e.attrs[m[2]!] === m[3])
    const id = /^#([\w-]+)$/.exec(sel); if (id) return e.id === id[1]
    return false
  }
  fire(type: string, target: unknown) { for (const fn of this.listeners[type] ?? []) fn({ target, preventDefault() {} }) }
}

function load(opts: { route: string[]; models?: Promise<unknown> }) {
  const dom = new Dom()
  const calls: Array<{ method: string; path: string; body: any }> = []
  const answers: Record<string, unknown> = {
    '/api/health': HEALTH, '/api/models': opts.models ?? MODELS_CATALOG, '/api/work-board/edit': SAVED,
    '/api/work-board': { tasks: [TASK], capabilities: { version: 1, writable: true, editTasks: 1 }, complete: true },
    [`/api/work-board/activity?domain=quilt&workIdentity=${ID}`]: ACTIVITY,
  }
  let route = { pane: 'work', args: opts.route }
  const defs: Record<string, any> = {}
  const storage: Record<string, string> = {}
  const W: Record<string, unknown> = {
    $: (id: string) => (id === 'pane-work' ? dom.pane : dom.els.find(e => e.id === id) ?? null), esc, md: (s: unknown) => esc(s), plain: (s: unknown) => String(s),
    toast: () => {}, skeletonRows: () => '<div class="skel"></div>',
    toDate: (v: unknown) => { if (!v) return null; const d = new Date(v as string); return Number.isNaN(d.getTime()) ? null : d },
    readStore: (k: string) => { try { const v = JSON.parse(storage[k] ?? '{}'); return v && typeof v === 'object' ? v : {} } catch { return {} } },
    writeStore: (k: string, v: unknown) => { storage[k] = JSON.stringify(v) },
    registerPane: (name: string, def: unknown) => { defs[name] = def }, parseRoute: () => route, go: (p: string, a?: string[]) => { route = { pane: p, args: a ?? [] } }, goBack: () => {},
    replace: () => {}, setCrumb: () => {}, copyText: () => Promise.resolve(), domainLabel: (d: string) => d, sessionList: () => Promise.resolve({ sessions: [] }),
    api: (path: string, o: { method?: string; body?: unknown } = {}) => {
      const method = o.method ?? 'GET'
      calls.push({ method, path, body: o.body === undefined ? undefined : JSON.parse(JSON.stringify(o.body)) })
      const v = answers[path]
      if (v instanceof Promise) return v
      return Promise.resolve(v ?? {})
    },
  }
  const timers: Array<{ id: number; fn: () => void }> = []
  let seq = 0
  const fakeSet = (fn: () => void) => { const id = ++seq; timers.push({ id, fn }); return id }
  const fakeClear = (id: number) => { const i = timers.findIndex(t => t.id === id); if (i >= 0) timers.splice(i, 1) }
  const document = { addEventListener: () => {}, querySelector: () => null, querySelectorAll: () => [], get activeElement() { return dom.active }, hidden: false }
  const window = { COSWeb: W, matchMedia: () => ({ matches: true, addEventListener() {} }), scrollTo: () => {}, scrollBy: () => {}, scrollY: 0, scrollX: 0, innerHeight: 800,
    addEventListener: () => {}, navigator: { platform: 'MacIntel', userAgent: 'test' } }
  const ctx = vm.createContext({ window, document, navigator: window.navigator, setTimeout: fakeSet, clearTimeout: fakeClear, setInterval: () => 0, clearInterval: () => {},
    console, Date, JSON, Math, Promise, Array, Object, String, Number, Set, Map, Error, RegExp, isNaN, encodeURIComponent, decodeURIComponent, crypto: globalThis.crypto, CSS: { escape: (s: string) => s } })
  vm.runInContext(SOURCE, ctx)
  const chat = defs.work._chat
  chat.S.tasks = [JSON.parse(JSON.stringify(TASK))]; chat.S.loadedAt = Date.now(); chat.S.openAt = Date.now(); chat.S.open = []
  chat.S.caps = { version: 1, writable: true, editTasks: 1 }
  chat.S.activity[WID] = JSON.parse(JSON.stringify(ACTIVITY))
  const q = (sel: string) => dom.pane.querySelector(sel) as El | null
  const runTimers = async () => { for (const t of timers.splice(0)) t.fn(); await flush() }
  /** Type into a field: focus, a new value, then the input event. */
  const type = (el: El, text: string) => { el.focus(); el.value = text; dom.fire('input', el) }
  /** Press a button: the field loses focus first (change fires on blur), then the press lands on the element pressed. */
  /** Returns whether the pressed element was still on screen (and enabled) when the release landed: a removed node gets no click. */
  const press = (btn: El, from: El | null) => {
    if (from) { from.blur(); dom.fire('change', from) }
    const landed = dom.els.includes(btn) && !btn.disabled
    if (landed) dom.fire('click', { closest: (s: string) => btn.closest(s) })
    return landed
  }
  return { chat, dom, calls, q, type, press, runTimers, posts: (p: string) => calls.filter(c => c.method === 'POST' && c.path === p) }
}

describe('Control audit P1: Edit task saves on the first tap', () => {
  it('typing a rename, then one tap on Save (with the blur between press and release), sends exactly one save', async () => {
    const h = load({ route: [ID, 'edit'] })
    h.chat.renderEdit(ID); await flush()
    const name = h.q('textarea[data-wk-edit="text"]')!
    expect(name.value).toBe('Ship the pricing page fix')
    const save = h.q('[data-wk="edit-save"]')!
    expect(save.disabled, 'nothing to save yet').toBe(true)
    h.type(name, 'Ship the pricing page fix today')
    expect(save.disabled, 'typing enables the Save on screen').toBe(false)
    expect(h.press(save, name), 'the pressed Save was still on screen when the tap landed').toBe(true)
    await flush(30)
    const sent = h.posts('/api/work-board/edit')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).toMatchObject({ text: 'Ship the pricing page fix today', doneWhen: 'Live on staging', expectedRevision: 'f'.repeat(64) })
  })
  it('leaving a field keeps the same Save element and its state; no rebuild happens on change', async () => {
    const h = load({ route: [ID, 'edit'] })
    h.chat.renderEdit(ID); await flush()
    const done = h.q('input[data-wk-edit="doneWhen"]')!
    const save = h.q('[data-wk="edit-save"]')!
    h.type(done, 'Live on production')
    const writes = h.dom.writes
    done.blur(); h.dom.fire('change', done)
    expect(h.dom.writes, 'change updates in place').toBe(writes)
    expect(h.q('[data-wk="edit-save"]')).toBe(save)
    expect(save.disabled).toBe(false)
    // Status and stage actions wait for the edits to be saved, updated in place as well.
    expect(h.dom.pane.querySelectorAll('[data-wk="task-patch"]').every((b: El) => b.disabled)).toBe(true)
  })
  it('a second tap while the save is running sends nothing more', async () => {
    const h = load({ route: [ID, 'edit'] })
    h.chat.renderEdit(ID); await flush()
    const name = h.q('textarea[data-wk-edit="text"]')!
    h.type(name, 'Renamed')
    const save = h.q('[data-wk="edit-save"]')!
    expect(h.press(save, name)).toBe(true)
    // Before the answer comes, the editor is busy: the Save on screen is off and the old one is gone.
    const again = h.q('[data-wk="edit-save"]')!
    expect(again.disabled).toBe(true)
    expect(h.press(again, null)).toBe(false)
    expect(h.press(save, null)).toBe(false)
    await flush(30)
    expect(h.posts('/api/work-board/edit')).toHaveLength(1)
  })
  it('clearing the name shows why on leaving the field, in place, and Save stays off', async () => {
    const h = load({ route: [ID, 'edit'] })
    h.chat.renderEdit(ID); await flush()
    const name = h.q('textarea[data-wk-edit="text"]')!
    const line = h.q('[data-wk-edit-invalid]')!
    expect(line.hidden).toBe(true)
    h.type(name, '   ')
    expect(line.hidden, 'not while typing').toBe(true)
    const writes = h.dom.writes
    name.blur(); h.dom.fire('change', name)
    expect(h.dom.writes).toBe(writes)
    expect(line.hidden).toBe(false)
    expect(line.textContent).toBe('Enter a task name.')
    expect(h.q('[data-wk="edit-save"]')!.disabled).toBe(true)
    h.press(h.q('[data-wk="edit-save"]')!, null); await flush()
    expect(h.posts('/api/work-board/edit')).toHaveLength(0)
  })
})

describe('Control audit P1: the Mac’s models arriving late keep the Start draft', () => {
  const deferred = () => { let res: (v: unknown) => void = () => {}; const p = new Promise(r => { res = r }); return { p, res } }
  it('models arriving while a note is being typed update the list in place: same note element, focus and text kept', async () => {
    const late = deferred()
    const h = load({ route: [ID, 'start'], models: late.p })
    h.chat.renderStart(ID); await flush()
    const note = h.q('textarea[data-wk-start="note"]')!
    const sel = h.q('select[data-wk-start="model"]')!
    expect(sel.innerHTML, 'the usual list before the Mac answers').not.toContain('OpenAI via Codex')
    h.type(note, 'Half a thought about rounding')
    const writes = h.dom.writes
    late.res(MODELS_CATALOG); await flush(30)
    expect(h.dom.writes, 'the form was not rebuilt').toBe(writes)
    expect(h.q('textarea[data-wk-start="note"]')).toBe(note)
    expect(h.dom.active).toBe(note)
    expect(note.value).toBe('Half a thought about rounding')
    expect(sel.innerHTML, 'the Mac’s list is in the picker').toContain('OpenAI via Codex · Frontier')
    expect(sel.value).toBe('opus')
    expect(h.q('[data-wk-models-note]')!.hidden).toBe(true)
    // Sending uses the note typed before the list arrived.
    h.press(h.q('[data-wk="start-send"]')!, note); await flush(30)
    const sent = h.posts('/api/work-board/handoff-requests')
    expect(sent).toHaveLength(1)
    expect(sent[0]!.body).toMatchObject({ mode: 'newSession', model: 'opus', note: 'Half a thought about rounding' })
  })
  it('with nothing in use, late models redraw the form as before', async () => {
    const late = deferred()
    const h = load({ route: [ID, 'start'], models: late.p })
    h.chat.renderStart(ID); await flush()
    const writes = h.dom.writes
    late.res(MODELS_CATALOG); await flush(30)
    expect(h.dom.writes).toBe(writes + 1)
    expect(h.q('select[data-wk-start="model"]')!.innerHTML).toContain('OpenAI via Codex')
  })
  it('a focused model picker is not rebuilt under the finger; it catches up when focus leaves it', async () => {
    const late = deferred()
    const h = load({ route: [ID, 'start'], models: late.p })
    h.chat.renderStart(ID); await flush()
    const sel = h.q('select[data-wk-start="model"]')!
    const before = sel.innerHTML
    sel.focus()
    late.res(MODELS_CATALOG); await flush(30)
    expect(sel.innerHTML, 'an open picker keeps its options').toBe(before)
    const note = h.q('textarea[data-wk-start="note"]')!
    sel.blur(); h.dom.fire('focusout', sel); note.focus()
    const writes = h.dom.writes
    await h.runTimers()
    expect(h.dom.writes, 'focus moved within the form: still in place').toBe(writes)
    expect(sel.innerHTML).toContain('OpenAI via Codex')
    expect(h.dom.active).toBe(note)
  })
  it('a failed model read shows the "usual ones" line in place without moving focus', async () => {
    const late = deferred()
    const h = load({ route: [ID, 'start'], models: late.p })
    h.chat.renderStart(ID); await flush()
    const note = h.q('textarea[data-wk-start="note"]')!
    h.type(note, 'kept')
    late.res(Promise.reject(new Error('offline'))); await flush(30)
    expect(h.dom.active).toBe(note)
    expect(h.q('[data-wk-models-note]')!.hidden).toBe(false)
    expect(note.value).toBe('kept')
  })
})
