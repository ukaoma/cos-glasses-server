/**
 * Sessions' Start dialog, first turn (the approved Start preview): reasoning effort, a skill, photos and files, and a
 * retry that never sends twice. Runs the real app.js block (wireSessionStart) against a small fake DOM, a fake attach kit
 * shaped like W.cosChat.attach, and a recorded API, so the admission bodies checked are the ones the server would get.
 * Nothing reaches a Mac or a model.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const APP = readFileSync(join(HERE, 'app.js'), 'utf8')
const HTML = readFileSync(join(HERE, 'index.html'), 'utf8')
const WORK = readFileSync(join(HERE, 'panes', 'work.js'), 'utf8')
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise(r => setTimeout(r, 0)) }

type Listener = (e: any) => void
const doc: { activeElement: El | null } = { activeElement: null }
class El {
  children: El[] = []
  parent: El | null = null
  attrs: Record<string, string> = {}
  listeners: Record<string, Listener[]> = {}
  hidden = false; disabled = false; readOnly = false; checked = false; open = false
  type = ''; name = ''; innerHTML = ''; files: unknown[] = []
  onclick: null | (() => void) = null
  private text = ''
  private val = ''
  constructor(public tag: string, public id = '') {}
  get value() { if (this.tag !== 'select') return this.val; return this.options.some(o => o.val === this.val) ? this.val : '' }
  set value(v: string) { this.val = this.tag === 'select' && !this.options.some(o => o.val === String(v)) ? '' : String(v) }
  get options() { return this.children.filter(c => c.tag === 'option') }
  add(o: El) { this.appendChild(o); if (this.options.length === 1) this.val = o.val }
  get textContent(): string { return this.text + this.children.map(c => c.textContent).join('') }
  set textContent(v: string) { this.text = String(v); this.children = [] }
  appendChild(c: El) { c.parent = this; this.children.push(c); return c }
  replaceChildren(...cs: El[]) { this.children = []; this.text = ''; cs.forEach(c => this.appendChild(c)) }
  setAttribute(k: string, v: string) { this.attrs[k] = String(v) }
  getAttribute(k: string) { return k in this.attrs ? this.attrs[k] : null }
  hasAttribute(k: string) { return k in this.attrs }
  all(): El[] { return this.children.flatMap(c => [c, ...c.all()]) }
  querySelectorAll(sel: string) {
    const parts = sel.split(',').map(s => s.trim())
    return this.all().filter(e => parts.some(p => (p.startsWith('[') ? e.hasAttribute(p.slice(1, -1)) : e.tag === p)))
  }
  querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null }
  closest(tag: string) { let e: El | null = this; while (e) { if (e.tag === tag) return e; e = e.parent } return null }
  contains(o: El | null) { let e = o; while (e) { if (e === this) return true; e = e.parent } return false }
  addEventListener(t: string, fn: Listener) { (this.listeners[t] ??= []).push(fn) }
  dispatch(t: string, extra: Record<string, unknown> = {}) {
    const ev: any = { type: t, target: this, defaultPrevented: false, preventDefault() { ev.defaultPrevented = true }, ...extra }
    for (let n: El | null = this; n; n = n.parent) (n.listeners[t] || []).forEach(fn => fn(ev))
    return ev
  }
  click() { if (this.onclick) this.onclick(); this.dispatch('click') }
  focus() { doc.activeElement = this }
  showModal() { this.open = true }
  close() { if (this.open) { this.open = false; this.dispatch('close') } }
}

const CLAUDE_EFFORTS = ['high', 'xhigh', 'max', 'ultracode'].map(value => ({ value, label: value, runs: value }))
const EFFORTS = { default: 'high', byAgent: { claude: CLAUDE_EFFORTS, codex: CLAUDE_EFFORTS, ollama: CLAUDE_EFFORTS, cursor: [] } }
const MODELS = [
  { id: 'opus', provider: 'claude', title: 'Claude Opus', available: true },
  { id: 'codex-frontier', provider: 'codex', title: 'OpenAI via Codex · Frontier', available: true },
  { id: 'cursor-grok', provider: 'cursor', title: 'Grok via Cursor', available: true },
]
const SKILLS = { schemaVersion: 1, skills: [
  { name: 'qa', slash: '/qa', description: 'Test the build', group: 'WORKSPACE', where: 'workspace' },
  { name: 'review', slash: '/review', description: 'Review a diff', group: 'USER', where: 'user' },
  { name: 'bad name!', slash: '/bad', description: '', group: 'USER', where: 'user' },
] }
type Reply = (path: string, opts: any) => Promise<unknown>
const job = (id: string, status = 'accepted') => ({ job: { clientJobId: id, generation: 1, status, provider: 'claude' } })

function harness(o: { efforts?: unknown; askOn?: boolean; skills?: unknown; route?: Reply } = {}) {
  const start = APP.indexOf("  // Start's first turn"), end = APP.indexOf("  var startSessionForm = $('session-start-form');")
  expect(start, 'the Start block').toBeGreaterThan(0)
  expect(end).toBeGreaterThan(start)
  const els: Record<string, El> = {}
  const mk = (tag: string, id: string, parent?: El) => { const e = new El(tag, id); els[id] = e; if (parent) parent.appendChild(e); return e }
  const dialog = mk('dialog', 'session-start-dialog'), form = mk('form', 'session-start-form', dialog)
  mk('select', 'session-start-model', form)
  const effort = mk('fieldset', 'session-start-effort', form); effort.hidden = true; mk('div', 'session-start-efforts', effort)
  mk('textarea', 'session-start-prompt', form)
  const tools = mk('div', 'tools', form); mk('button', 'session-start-skills-toggle', tools).hidden = true
  const clip = mk('span', 'session-start-clip', tools)
  const panel = mk('section', 'session-start-skills', form); panel.hidden = true
  mk('input', 'session-start-skill-find', panel); mk('div', 'session-start-skill-list', panel)
  mk('div', 'session-start-picks', form).hidden = true; mk('div', 'session-start-files', form).hidden = true
  mk('button', 'session-start-retry-models', form).hidden = true
  mk('p', 'session-start-status', form); mk('button', 'session-start-cancel', form)
  const submit = mk('button', 'session-start-submit', form); submit.type = 'submit'; submit.disabled = true
  mk('p', 'session-start-receipt').hidden = true
  for (const b of form.querySelectorAll('button')) b.type ||= 'button'
  submit.type = 'submit'
  // The clip's own file input, as kit.clipHtml would draw it.
  const fileInput = new El('input'); fileInput.type = 'file'; fileInput.setAttribute('data-start-file', ''); clip.appendChild(fileInput)

  const calls: Array<{ path: string; method: string; body?: any }> = []
  let ids = 0, attSeq = 0
  const kit = {
    max: 5,
    askOn: () => o.askOn !== false,
    ensureCaps: () => Promise.resolve({}),
    box: (ui: any) => ({ atts: [] as any[], ui }),
    add: (b: any, list: any[]) => { list.forEach(f => b.atts.push({ id: 'att' + ++attSeq, name: f.name, mime: f.type, state: f.state || 'ready', mediaId: f.mediaId || '' })); b.ui.changed(b); return [] },
    pending: (b: any) => b.atts.some((t: any) => t.state === 'uploading'),
    failed: (b: any) => b.atts.some((t: any) => t.state === 'failed'),
    ids: (b: any) => b.atts.filter((t: any) => t.state === 'ready').map((t: any) => t.mediaId),
    take: (b: any, gone: string[]) => { b.atts = b.atts.filter((t: any) => !gone.includes(t.mediaId)); b.ui.changed(b) },
    remove: (b: any, id: string) => { b.atts = b.atts.filter((t: any) => t.id !== id); b.ui.removed(b); b.ui.changed(b) },
    retry: (b: any, id: string) => { const t = b.atts.find((x: any) => x.id === id); if (t) t.state = 'ready'; b.ui.changed(b) },
    chipsHtml: (b: any) => b.atts.map((t: any) => t.name).join(','),
    clipHtml: () => '<clip>', cameraHtml: () => '',
    pasted: (e: any) => e.files || null,
  }
  const route: Reply = o.route ?? ((path: string, opts: any) => (opts?.method === 'POST' ? Promise.resolve(job(opts.body.clientJobId)) : Promise.reject(Object.assign(new Error('nope'), { status: 404 }))))
  const api = (path: string, opts: any = {}) => {
    calls.push({ path, method: opts.method || 'GET', body: opts.body && JSON.parse(JSON.stringify(opts.body)) })
    if (path === '/api/message-counter') return Promise.resolve({ era: 'era-1' })
    if (path === '/api/skills') return o.skills === null ? Promise.reject(new Error('down')) : Promise.resolve(o.skills ?? SKILLS)
    return route(path, opts)
  }
  const work = { sessionModels: () => Promise.resolve(MODELS), sessionEfforts: () => (o.efforts === undefined ? EFFORTS : o.efforts), defaultSessionModel: () => 'opus' }
  function Option(this: unknown, text: string, value: string) { const e = new El('option'); e.textContent = text; e.value = value; return e }
  const deps: Record<string, unknown> = {
    $: (id: string) => els[id] ?? null,
    api, ensurePane: () => Promise.resolve(work), webJobId: () => `00000000-0000-4000-8000-${String(++ids).padStart(12, '0')}`,
    loadSessions: () => {}, window: { COSWeb: { cosChat: { attach: kit } } },
    document: { createElement: (tag: string) => new El(tag), get activeElement() { return doc.activeElement } },
    Option, setTimeout: () => 0,
  }
  // eslint-disable-next-line no-new-func
  const wire = new Function('deps', 'with (deps) {\n' + APP.slice(start, end) + '\nreturn wireSessionStart;\n}')(deps)
  const open = wire(form)
  const $ = (id: string) => els[id]
  const posts = () => calls.filter(c => c.method === 'POST' && c.path === '/api/query-jobs')
  const radios = () => $('session-start-efforts').querySelectorAll('input')
  const efforts = () => radios().map(r => r.parent!.children[1].textContent)
  const choose = (value: string) => { const r = radios().find(x => x.value === value)!; radios().forEach(x => { x.checked = x === r }); r.dispatch('change') }
  const type = (words: string) => { $('session-start-prompt').value = words; $('session-start-prompt').dispatch('input') }
  const pickModel = (id: string) => { $('session-start-model').value = id; $('session-start-model').dispatch('change') }
  const attach = (...list: Array<{ name: string; type: string; mediaId?: string; state?: string }>) => { fileInput.files = list; fileInput.dispatch('change') }
  const send = async () => { form.dispatch('submit'); await flush() }
  const skillButtons = () => $('session-start-skill-list').querySelectorAll('button')
  return { open, $, calls, posts, radios, efforts, choose, type, pickModel, attach, send, skillButtons, form, kit, dialog, fileInput }
}
async function opened(o?: Parameters<typeof harness>[0]) { const h = harness(o); h.open(); await flush(); return h }

describe('Start dialog markup and contracts', () => {
  it('has the effort group, the Skills control, the clip, the chips and the status line inside the form', () => {
    const dialog = HTML.slice(HTML.indexOf('<dialog id="session-start-dialog"'), HTML.indexOf('</dialog>', HTML.indexOf('<dialog id="session-start-dialog"')))
    expect(dialog).toContain('<fieldset id="session-start-effort" class="session-start-effort" hidden><legend>Reasoning effort</legend>')
    expect(dialog).toContain('id="session-start-skills-toggle" aria-expanded="false" aria-controls="session-start-skills" hidden>Skills</button>')
    expect(dialog).toContain('<input type="search" id="session-start-skill-find"')
    expect(dialog).toContain('<span id="session-start-clip"')
    expect(dialog).toContain('<div id="session-start-files" class="cc-chips session-start-files" hidden>')
    expect(dialog.indexOf('session-start-status')).toBeLessThan(dialog.indexOf('session-start-submit'))
  })
  it('Work keeps the server’s per-agent efforts from /api/models and hands them to Start', () => {
    expect(WORK).toContain('WM.efforts = both[1] && both[1].efforts')
    expect(WORK).toContain('sessionEfforts: function () { return WM.efforts || null; },')
  })
})

describe('reasoning effort: only what the server says the agent takes', () => {
  it('offers High and Extra high from the server’s list (no Medium today, nothing beyond the preview), High by default', async () => {
    const h = await opened()
    expect(h.$('session-start-effort').hidden).toBe(false)
    expect(h.efforts()).toEqual(['High', 'Extra high'])
    expect(h.radios().find(r => r.checked)!.value).toBe('high')
    // Cursor and Ollama are not offered at all.
    expect(h.$('session-start-model').options.map(x => x.value)).toEqual(['opus', 'codex-frontier'])
  })
  it('sends the chosen effort and keeps it for the next Start', async () => {
    const h = await opened()
    h.choose('xhigh'); h.type('Fix the flaky upload test')
    await h.send()
    expect(h.posts()).toHaveLength(1)
    expect(h.posts()[0].body).toMatchObject({ query: 'Fix the flaky upload test', model: 'opus', effort: 'xhigh', generation: 1, messageEra: 'era-1', sessionName: 'Fix the flaky upload test' })
    h.open(); await flush()
    expect(h.radios().find(r => r.checked)!.value).toBe('xhigh')
  })
  it('shows Medium only when the server lists it for that agent', async () => {
    const withMedium = { default: 'high', byAgent: { claude: [{ value: 'medium' }, { value: 'high' }], codex: [{ value: 'high' }] } }
    const h = await opened({ efforts: withMedium })
    expect(h.efforts()).toEqual(['Medium', 'High'])
    h.pickModel('codex-frontier')
    expect(h.efforts()).toEqual(['High'])
  })
  it('an older server without efforts: no effort group, and no effort in the request', async () => {
    const h = await opened({ efforts: null })
    expect(h.$('session-start-effort').hidden).toBe(true)
    h.type('Hello'); await h.send()
    expect(h.posts()[0].body).not.toHaveProperty('effort')
  })
})

describe('skills: one per start, as each assistant can run it', () => {
  it('Claude shows Skills; picking one sends /skill before the words, and the session keeps the words as its name', async () => {
    const h = await opened()
    expect(h.$('session-start-skills-toggle').hidden).toBe(false)
    h.$('session-start-skills-toggle').click()
    expect(h.$('session-start-skills').hidden).toBe(false)
    expect(h.$('session-start-skills-toggle').getAttribute('aria-expanded')).toBe('true')
    // The catalog's malformed names never show.
    expect(h.skillButtons().map(b => b.getAttribute('data-start-skill'))).toEqual(['qa', 'review'])
    h.$('session-start-skill-find').value = 'diff'; h.$('session-start-skill-find').dispatch('input')
    expect(h.skillButtons().map(b => b.getAttribute('data-start-skill'))).toEqual(['review'])
    h.skillButtons()[0].click()
    expect(h.$('session-start-skills').hidden).toBe(true)
    expect(h.$('session-start-picks').hidden).toBe(false)
    expect(h.$('session-start-picks').textContent).toBe('/review ×')
    h.type('Check the open pull request')
    await h.send()
    expect(h.posts()[0].body.query).toBe('/review Check the open pull request')
    expect(h.posts()[0].body.sessionName).toBe('Check the open pull request')
  })
  it('an older catalog without Codex flags: Codex has no Skills, and switching to it drops a chosen skill', async () => {
    const h = await opened()
    h.$('session-start-skills-toggle').click(); h.skillButtons()[0].click()
    h.pickModel('codex-frontier')
    expect(h.$('session-start-skills-toggle').hidden).toBe(true)
    expect(h.$('session-start-picks').hidden).toBe(true)
    h.pickModel('opus')
    expect(h.$('session-start-picks').hidden).toBe(true)
    h.type('Plain words'); await h.send()
    expect(h.posts()[0].body.query).toBe('Plain words')
    expect(h.posts()[0].body.sessionName).toBe('Plain words')
  })
  it('Escape in the skill list closes the list, not the form', async () => {
    const h = await opened()
    h.$('session-start-skills-toggle').click()
    const ev = h.dialog.dispatch('cancel')
    expect(ev.defaultPrevented).toBe(true)
    expect(h.$('session-start-skills').hidden).toBe(true)
    expect(h.dialog.open).toBe(true)
  })
  it('a catalog that does not answer leaves Skills off', async () => {
    const h = await opened({ skills: null })
    expect(h.$('session-start-skills-toggle').hidden).toBe(true)
  })
  it('Claude with a text file keeps the leading /skill and the file', async () => {
    const t = await opened()
    t.$('session-start-skills-toggle').click(); t.skillButtons()[0].click(); t.type('Summarise')
    t.attach({ name: 'notes.md', type: 'text/markdown', mediaId: 'm2' })
    expect(t.$('session-start-submit').disabled).toBe(false)
    await t.send()
    expect(t.posts()[0].body).toMatchObject({ query: '/qa Summarise', attachmentIds: ['m2'] })
  })
})

// The catalog as a current server sends it: a canonical `.agents` skill Codex can run, a workspace `.claude`-only
// skill, a user one, and Codex flags that must not be trusted on their own.
const CANON = { schemaVersion: 1, skills: [
  { name: 'qa', slash: '/qa', description: 'Test the build', group: 'WORKSPACE', where: 'workspace', codex: true, canonicalPath: '.agents/skills/qa/SKILL.md' },
  { name: 'team:intel', slash: '/team:intel', description: 'Nested', group: 'TEAM', where: 'workspace', codex: true, canonicalPath: '.agents/skills/team/intel/SKILL.md' },
  { name: 'health', slash: '/health', description: 'Claude only', group: 'WORKSPACE', where: 'workspace', codex: false },
  { name: 'review', slash: '/review', description: 'Review a diff', group: 'USER', where: 'user', codex: false },
  { name: 'escape', slash: '/escape', description: '', group: 'WORKSPACE', where: 'workspace', codex: true, canonicalPath: '.agents/skills/../../etc/SKILL.md' },
  { name: 'abs', slash: '/abs', description: '', group: 'WORKSPACE', where: 'workspace', codex: true, canonicalPath: '/Users/x/.agents/skills/abs/SKILL.md' },
  { name: 'nopath', slash: '/nopath', description: '', group: 'WORKSPACE', where: 'workspace', codex: true },
] }
const pick = (h: Awaited<ReturnType<typeof opened>>, name: string) => {
  if (h.$('session-start-skills').hidden) h.$('session-start-skills-toggle').click()
  h.skillButtons().find(b => b.getAttribute('data-start-skill') === name)!.click()
}

describe('skills with photos, and on Codex: an ordinary request naming the skill, files in the same first turn', () => {
  it('Claude + a photo: the skill is named in words (never a leading "/") and the photo goes with it', async () => {
    const h = await opened({ skills: CANON })
    pick(h, 'qa'); h.type('Look at this')
    h.attach({ name: 'shot.jpg', type: 'image/jpeg', mediaId: 'm1' })
    expect(h.$('session-start-submit').disabled).toBe(false)
    expect(h.$('session-start-status').textContent).toBe('')
    await h.send()
    expect(h.posts()).toHaveLength(1)
    const body = h.posts()[0].body
    expect(body.query).toBe('Use the "qa" skill for this request: read .agents/skills/qa/SKILL.md and follow it.\n\nLook at this')
    expect(body.attachmentIds).toEqual(['m1'])
    expect(body.sessionName).toBe('Look at this')
    expect(body.model).toBe('opus')
  })
  it('Claude + a Claude-only skill + photo and PDF: named without a path, every file in the same body', async () => {
    const h = await opened({ skills: CANON })
    pick(h, 'health'); h.type('Explain these')
    h.attach({ name: 'a.jpg', type: 'image/jpeg', mediaId: 'm1' }, { name: 'b.pdf', type: 'application/pdf', mediaId: 'm2' }, { name: 'c.md', type: 'text/markdown', mediaId: 'm3' })
    await h.send()
    expect(h.posts()[0].body).toMatchObject({ query: 'Use the "health" skill for this request.\n\nExplain these', attachmentIds: ['m1', 'm2', 'm3'] })
  })
  it('removing the photo puts Claude back on the leading /skill', async () => {
    const h = await opened({ skills: CANON })
    pick(h, 'qa'); h.type('Run it')
    h.attach({ name: 'shot.jpg', type: 'image/jpeg', mediaId: 'm1' })
    // Remove it through the chip's own action, as kit.chipsHtml would draw it (this harness's first file is att1).
    const chip = new (h.$('session-start-files').constructor as any)('button')
    chip.type = 'button'; chip.setAttribute('data-start-act', 'att-remove'); chip.setAttribute('data-att', 'att1')
    h.$('session-start-files').appendChild(chip)
    chip.click()
    expect(h.$('session-start-files').hidden).toBe(true)
    await h.send()
    expect(h.posts()[0].body.query).toBe('/qa Run it')
    expect(h.posts()[0].body).not.toHaveProperty('attachmentIds')
  })
  it('words that begin with "/" still never lead the named-skill request', async () => {
    const h = await opened({ skills: CANON })
    pick(h, 'qa'); h.type('/tmp/build.log is failing')
    h.attach({ name: 'shot.png', type: 'image/png', mediaId: 'm1' })
    await h.send()
    const q = h.posts()[0].body.query as string
    expect(q.startsWith('/')).toBe(false)
    expect(q.endsWith('\n\n/tmp/build.log is failing')).toBe(true)
  })
  it('Codex is offered only canonical skills with a safe workspace path, shown by name, never a Claude-only command', async () => {
    const h = await opened({ skills: CANON })
    h.pickModel('codex-frontier')
    expect(h.$('session-start-skills-toggle').hidden).toBe(false)
    h.$('session-start-skills-toggle').click()
    expect(h.skillButtons().map(b => b.getAttribute('data-start-skill'))).toEqual(['qa', 'team:intel'])
    expect(h.skillButtons().map(b => b.textContent)).toEqual(['qaTest the build', 'team:intelNested'])
    // Claude sees the whole catalog, as slash commands.
    h.pickModel('opus')
    expect(h.skillButtons().map(b => b.getAttribute('data-start-skill'))).toEqual(['qa', 'team:intel', 'health', 'review', 'escape', 'abs', 'nopath'])
    expect(h.skillButtons()[0].textContent).toBe('/qaTest the build')
  })
  it('Codex: the request names the skill and its canonical SKILL.md, with photos in the same first turn and no session name', async () => {
    const h = await opened({ skills: CANON })
    h.pickModel('codex-frontier')
    pick(h, 'team:intel')
    expect(h.$('session-start-picks').textContent).toBe('team:intel ×')
    h.type('Who should we upsell?')
    h.attach({ name: 'a.jpg', type: 'image/jpeg', mediaId: 'm1' }, { name: 'n.txt', type: 'text/plain', mediaId: 'm2' })
    await h.send()
    const body = h.posts()[0].body
    expect(body).toMatchObject({
      model: 'codex-frontier',
      query: 'Use the "team:intel" skill for this request: read .agents/skills/team/intel/SKILL.md and follow it.\n\nWho should we upsell?',
      attachmentIds: ['m1', 'm2'],
    })
    expect(body).not.toHaveProperty('sessionName')
  })
  it('Codex with words only still sends the named request, not /skill', async () => {
    const h = await opened({ skills: CANON })
    h.pickModel('codex-frontier'); pick(h, 'qa'); h.type('Run the suite')
    await h.send()
    expect(h.posts()[0].body.query).toBe('Use the "qa" skill for this request: read .agents/skills/qa/SKILL.md and follow it.\n\nRun the suite')
  })
  it('switching keeps a skill both can run (and changes how it goes), and drops a Claude-only one on Codex', async () => {
    const h = await opened({ skills: CANON })
    pick(h, 'qa')
    h.pickModel('codex-frontier')
    expect(h.$('session-start-picks').textContent).toBe('qa ×')
    h.pickModel('opus')
    expect(h.$('session-start-picks').textContent).toBe('/qa ×')
    h.type('Go'); await h.send()
    expect(h.posts()[0].body.query).toBe('/qa Go')

    const c = await opened({ skills: CANON })
    pick(c, 'review')
    c.pickModel('codex-frontier')
    expect(c.$('session-start-picks').hidden).toBe(true)
    // Back on Claude the dropped skill does not come back unasked.
    c.pickModel('opus')
    expect(c.$('session-start-picks').hidden).toBe(true)
    c.type('Plain'); await c.send()
    expect(c.posts()[0].body.query).toBe('Plain')
  })
  it('a lost answer with a skill and a photo retries the very same admission', async () => {
    let n = 0
    const h = await opened({ skills: CANON, route: (_p, opts) => (opts.method === 'POST' && ++n === 1 ? Promise.reject(Object.assign(new Error('Your Mac did not answer in 30 seconds.'), { code: 'timeout' })) : Promise.resolve(job(opts.body.clientJobId))) })
    pick(h, 'qa'); h.type('Check it')
    h.attach({ name: 'a.jpg', type: 'image/jpeg', mediaId: 'm1' })
    await h.send(); await h.send()
    const [first, second] = h.posts()
    expect(h.posts()).toHaveLength(2)
    expect(second.body).toEqual(first.body)
    expect(first.body).toMatchObject({ query: 'Use the "qa" skill for this request: read .agents/skills/qa/SKILL.md and follow it.\n\nCheck it', attachmentIds: ['m1'] })
  })
})

describe('photos and files through the attach kit', () => {
  it('ready files go as attachmentIds; only the ones that went leave the box', async () => {
    const h = await opened()
    h.type('What is in these?')
    h.attach({ name: 'a.jpg', type: 'image/jpeg', mediaId: 'm1' }, { name: 'b.pdf', type: 'application/pdf', mediaId: 'm2' })
    expect(h.$('session-start-files').hidden).toBe(false)
    expect(h.$('session-start-files').innerHTML).toBe('a.jpg,b.pdf')
    await h.send()
    expect(h.posts()[0].body.attachmentIds).toEqual(['m1', 'm2'])
    expect(h.$('session-start-files').hidden).toBe(true)
    expect(h.dialog.open).toBe(false)
    expect(h.$('session-start-prompt').value).toBe('')
  })
  it('Start waits for an upload and for a failed file to be retried or removed', async () => {
    const h = await opened()
    h.type('Read this')
    h.attach({ name: 'big.mov', type: 'video/quicktime', mediaId: '', state: 'uploading' })
    expect(h.$('session-start-submit').disabled).toBe(true)
    expect(h.$('session-start-status').textContent).toBe('Uploading. Start session waits for it.')
    await h.send()
    expect(h.posts()).toEqual([])
  })
  it('no clip where durable jobs do not take files', async () => {
    const h = await opened({ askOn: false })
    h.attach({ name: 'a.jpg', type: 'image/jpeg', mediaId: 'm1' })
    expect(h.$('session-start-files').hidden).toBe(true)
    h.type('Words only'); await h.send()
    expect(h.posts()[0].body).not.toHaveProperty('attachmentIds')
  })
})

describe('first-turn retry never sends twice', () => {
  it('a lost answer keeps the draft and files; Retry sends the very same admission', async () => {
    let n = 0
    const h = await opened({ route: (_p, opts) => (opts.method === 'POST' && ++n === 1 ? Promise.reject(Object.assign(new Error('Your Mac did not answer in 30 seconds.'), { code: 'timeout' })) : Promise.resolve(job(opts.body.clientJobId))) })
    h.choose('xhigh'); h.type('Ship it')
    h.attach({ name: 'a.jpg', type: 'image/jpeg', mediaId: 'm1' })
    await h.send()
    expect(h.$('session-start-status').textContent).toBe('Your Mac did not answer in 30 seconds.')
    expect(h.dialog.open).toBe(true)
    expect(h.$('session-start-prompt').value).toBe('Ship it')
    expect(h.$('session-start-files').hidden).toBe(false)
    await h.send()
    const [first, second] = h.posts()
    expect(h.posts()).toHaveLength(2)
    expect(second.body).toEqual(first.body)
    expect(first.body).toMatchObject({ attachmentIds: ['m1'], effort: 'xhigh' })
    // The retry went straight to the replayable POST: no lookup was needed for the same admission.
    expect(h.calls.filter(c => c.path.startsWith('/api/query-jobs/by-client/'))).toEqual([])
    expect(h.dialog.open).toBe(false)
  })
  it('a changed draft after a lost answer: the earlier try had landed, so it is shown and nothing more is sent', async () => {
    let n = 0
    const h = await opened({ route: (path, opts) => {
      if (opts.method === 'POST') return ++n === 1 ? Promise.reject(new Error('Failed to fetch')) : Promise.resolve(job(opts.body.clientJobId))
      if (path.startsWith('/api/query-jobs/by-client/')) return Promise.resolve(job(path.split('/').pop()!.split('?')[0], 'running'))
      return Promise.reject(new Error('unexpected'))
    } })
    h.type('First words'); await h.send()
    h.type('Second words'); await h.send()
    expect(h.posts()).toHaveLength(1)
    const look = h.calls.find(c => c.path.startsWith('/api/query-jobs/by-client/'))!
    expect(look.path).toBe(`/api/query-jobs/by-client/${h.posts()[0].body.clientJobId}?generation=1`)
    expect(h.dialog.open).toBe(true)
    expect(h.$('session-start-prompt').value).toBe('Second words')
    expect(h.$('session-start-receipt').hidden).toBe(false)
  })
  it('a malformed lookup cannot authorize a second submission', async () => {
    const h = await opened({ route: (_path, opts) => opts.method === 'POST' ? Promise.reject(new Error('offline')) : Promise.resolve({}) })
    h.type('First'); await h.send()
    h.type('Updated'); await h.send()
    expect(h.posts()).toHaveLength(1)
    expect(h.$('session-start-prompt').value).toBe('Updated')
    expect(h.$('session-start-status').textContent).toContain('Could not verify')
  })
  it('a changed draft after a lost answer that never landed is sent under a new identity', async () => {
    let n = 0
    const h = await opened({ route: (path, opts) => {
      if (opts.method === 'POST') return ++n === 1 ? Promise.reject(Object.assign(new Error('The server answered 502.'), { status: 502 })) : Promise.resolve(job(opts.body.clientJobId))
      return Promise.reject(Object.assign(new Error('Query job not found'), { status: 404, code: 'query_job_not_found' }))
    } })
    h.type('First words'); await h.send()
    h.type('Second words'); await h.send()
    const [a, b] = h.posts()
    expect(h.posts()).toHaveLength(2)
    expect(b.body.clientJobId).not.toBe(a.body.clientJobId)
    expect(b.body.query).toBe('Second words')
  })
  it('when that lookup fails, nothing is sent and the draft stays', async () => {
    let n = 0
    const h = await opened({ route: (_path, opts) => {
      if (opts.method === 'POST') { n++; return Promise.reject(new Error('Failed to fetch')) }
      return Promise.reject(new Error('Failed to fetch'))
    } })
    h.type('First words'); await h.send()
    h.type('Second words'); await h.send()
    expect(n).toBe(1)
    expect(h.$('session-start-status').textContent).toBe('Could not check whether your last try reached your Mac, so nothing was sent. Try again.')
    expect(h.$('session-start-prompt').value).toBe('Second words')
  })
  it('a refusal means nothing landed: a changed draft goes without a lookup', async () => {
    let n = 0
    const h = await opened({ route: (_path, opts) => (opts.method === 'POST' && ++n === 1 ? Promise.reject(Object.assign(new Error('max 5 images per prompt'), { status: 400, code: 'too_many_images' })) : Promise.resolve(job(opts.body.clientJobId))) })
    h.type('First'); await h.send()
    expect(h.$('session-start-status').textContent).toBe('max 5 images per prompt')
    h.type('Second'); await h.send()
    expect(h.calls.filter(c => c.path.startsWith('/api/query-jobs/by-client/'))).toEqual([])
    expect(h.posts()).toHaveLength(2)
  })
  it('a new message era is read again for the same admission identity', async () => {
    let n = 0
    const h = await opened({ route: (_path, opts) => (opts.method === 'POST' && ++n === 1 ? Promise.reject(Object.assign(new Error('Reopen or update COS Glasses.'), { status: 409, code: 'message_era_mismatch' })) : Promise.resolve(job(opts.body.clientJobId))) })
    h.type('Hello'); await h.send(); await h.send()
    const [a, b] = h.posts()
    expect(b.body.clientJobId).toBe(a.body.clientJobId)
    expect(h.calls.filter(c => c.path === '/api/message-counter')).toHaveLength(2)
  })
  it('a second Start while the first is sending sends nothing', async () => {
    let release!: (v: unknown) => void
    const h = await opened({ route: (_path, opts) => (opts.method === 'POST' ? new Promise(r => { release = r }) : Promise.reject(new Error('x'))) })
    h.type('Once'); h.form.dispatch('submit'); await flush()
    expect(h.$('session-start-submit').disabled).toBe(true)
    expect(h.$('session-start-prompt').readOnly).toBe(true)
    expect(h.radios().every(r => r.disabled)).toBe(true)
    h.form.dispatch('submit'); await flush()
    expect(h.posts()).toHaveLength(1)
    // Escape cannot close the form mid-send.
    expect(h.dialog.dispatch('cancel').defaultPrevented).toBe(true)
    release(job(h.posts()[0].body.clientJobId)); await flush()
    expect(h.dialog.open).toBe(false)
  })
})
