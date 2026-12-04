/**
 * Lane W-B (2026-12-04, Anand's review of 7.0.117, gone through with Miles on the Dec 2 call): colour, type and shape
 * rules for Control Web. One describe block per slide of COS_priority_fixes.pdf (and the orange-text PDF).
 * Source tests read the stylesheets as the browser would order them; they cannot see a rendered page, so each block says
 * what it proves and the picture check stays with the lead.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
// The order index.html loads them in (boot-styles), then amber.css last.
const FILES = ['app.css', 'control.css', 'panes/speakers.css', 'panes/meetings.css', 'panes/work.css', 'panes/sessions.css',
  'panes/cos-chat.css', 'panes/questions.css', 'panes/memories.css', 'panes/today-actions.css', 'panes/composer.css', 'amber.css']
const read = (f: string) => readFileSync(join(HERE, f), 'utf8')
const strip = (css: string) => css.replace(/\/\*[\s\S]*?\*\//g, '')
type Rule = { file: string; media: string; selectors: string[]; decl: Record<string, string> }

/** A selector list split at its top-level commas (not the ones inside :has() or :is()). */
function splitList(head: string): string[] {
  const out: string[] = []; let depth = 0, cur = ''
  for (const ch of head) { if (ch === '(') depth++; else if (ch === ')') depth--; if (ch === ',' && depth === 0) { out.push(cur.trim()); cur = '' } else cur += ch }
  out.push(cur.trim()); return out
}
/** Every style rule, with the @media/@supports text around it ('' at the top level). */
function parse(file: string, css = read(file)): Rule[] {
  const src = strip(css), out: Rule[] = [], stack: string[] = []
  let buf = ''
  for (let i = 0; i < src.length; i++) {
    const c = src[i]!
    if (c === '{') {
      const head = buf.trim().replace(/\s+/g, ' '); buf = ''
      if (head.startsWith('@')) { stack.push(head); continue }
      const end = src.indexOf('}', i)
      const decl: Record<string, string> = {}
      for (const d of src.slice(i + 1, end).split(';')) {
        const k = d.indexOf(':'); if (k < 0) continue
        decl[d.slice(0, k).trim()] = d.slice(k + 1).trim().replace(/\s+/g, ' ')
      }
      out.push({ file, media: stack.join(' & '), selectors: splitList(head), decl })
      i = end
    } else if (c === '}') { stack.pop(); buf = '' } else buf += c
  }
  return out
}
const ALL = () => FILES.flatMap(f => parse(f))
/** The declarations of rules naming exactly `sel` in `file` (optionally inside media containing `media`). */
function decls(file: string, sel: string, media = ''): Record<string, string> {
  const found = parse(file).filter(r => r.selectors.includes(sel) && (media ? r.media.includes(media) : r.media === ''))
  if (!found.length) throw new Error('no rule ' + sel + ' in ' + file + (media ? ' @ ' + media : ''))
  return Object.assign({}, ...found.map(r => r.decl))
}

// ── Slide 8: tabs, one size ───────────────────────────────────────────────────────────────────────────────────────────
// "One tab style: 32 px, 15 px text, as Work and Messages already are." On the phone and folded Duo (under 600 px) every
// tab strip is a .cx-switch; control.css gives its words 15 px at line-height 1 with 8 + 9 px of padding: 32 px. Speakers'
// own 14 px made its strip 31 px. The open Duo's 27 px / 14 px tabs (600 px and up) are left as the slide says.
describe('slide 8: every tab strip on the phone and folded Duo is 32 px with 15 px words', () => {
  const STRIPS = /\.cx-switch|\.wk-tabs|\.mm-tabs|\.mt-pswitch|\.sp-scope/
  const SIZE = ['font', 'font-size', 'line-height', 'padding', 'padding-block', 'padding-top', 'padding-bottom', 'height', 'min-height']
  it('control.css: 14 px / 6 + 7 at 600 px and up (27 px), 15 px / 8 + 9 under 600 (32 px)', () => {
    const base = decls('control.css', '.cx-switch button')
    expect(base.font).toBe('500 14px/1 var(--body)')
    expect(base.padding).toBe('6px 0 7px')
    const narrow = decls('control.css', '.cx-switch button', '(max-width: 599px)')
    expect(narrow['font-size']).toBe('15px')
    expect(narrow.padding).toBe('8px 0 9px')
    expect(15 * 1 + 8 + 9).toBe(32)
  })
  it('no pane resizes a tab word: no rule on a strip\'s buttons sets a font, line height, padding or height', () => {
    const bad = ALL().filter(r => r.file !== 'control.css').flatMap(r => r.selectors
      .filter(s => STRIPS.test(s) && /\bbutton(\[[^\]]*\])?$/.test(s) && !/\.wk-menu/.test(s))
      .filter(() => SIZE.some(k => k in r.decl)).map(s => r.file + ': ' + s))
    expect(bad).toEqual([])
  })
  it('Speakers keeps its sideways scroll and nowrap words, without its own size', () => {
    const d = decls('panes/speakers.css', '#pane-speakers .sp-controls > .cx-switch button', '(max-width: 599px)')
    expect(d['white-space']).toBe('nowrap')
    expect(d).not.toHaveProperty('font-size')
  })
})

// ── Slides 20 and 21, and Orange_text_where_it_is_and_the_fix.pdf: orange text is only a link ─────────────────────────
// An action is a bordered button with ink text; a warning keeps an orange dot and its words turn ink; a tag is muted grey.
// The guard models each item as the element the page draws (its tag, classes and the real chain of containers around it)
// and reads EVERY rule of every stylesheet the page loads (index.html's boot list, amber.css, the graph's), inside every
// at-rule. A rule counts when its selector can match that element: its subject (last compound) asks only for classes the
// element has, whatever pseudo-classes or attribute selectors follow them, and its other compounds match containers in
// the chain (html's state classes and attributes always may). Then, for each such rule that paints the words orange, it
// must be beaten (by !important, specificity, then load order) by a rule that is not orange and applies whenever the
// orange one does (the same or no at-rule, and no condition the orange one lacks). Review QA 2026-12-04: the first
// version matched selectors ending in the item's class, so `.cc-pin-status.hot:not(:empty)` escaped.
const ORANGE = /var\(--(?:accent|gold|hot|amber|run-open)\)/
const LOADED = (() => {
  const html = read('index.html')
  const boot = JSON.parse(/id="boot-styles">([^<]*)<\/script>/.exec(html)![1]!) as string[]
  const amber = JSON.parse(/id="amber-style">([^<]*)<\/script>/.exec(html)![1]!) as string
  return [...boot, amber, '/control/memories/graph-explorer.css'].map(u => u.replace(/^\/control\//, ''))
})()
type Simple = { kind: 'tag' | 'id' | 'class' | 'attr' | 'pseudo' | 'element'; name: string; arg?: string }
type Part = { comb: string; simples: Simple[] }
/** A selector as compounds, left to right, each with the combinator before it. Parens are kept whole. */
function compounds(sel: string): Part[] {
  const parts: Part[] = []; let cur = '', depth = 0, comb = '', i = 0
  const flush = () => { if (cur.trim()) { parts.push({ comb, simples: simples(cur.trim()) }); comb = '' } cur = '' }
  for (; i < sel.length; i++) {
    const ch = sel[i]!
    if (ch === '(' || ch === '[') depth++
    if (ch === ')' || ch === ']') depth--
    if (depth === 0 && (ch === '>' || ch === '+' || ch === '~')) { flush(); comb = ch; continue }
    if (depth === 0 && /\s/.test(ch)) { flush(); if (!comb) comb = ' '; continue }
    cur += ch
  }
  flush()
  if (parts[0]) parts[0].comb = ''
  return parts
}
function simples(c: string): Simple[] {
  const out: Simple[] = []
  const re = /^(\*|[a-zA-Z][\w-]*)|#([\w-]+)|\.([\w-]+)|\[([^\]]*)\]|::([\w-]+)(?:\(([^()]*)\))?|:([\w-]+)/y
  let i = 0
  while (i < c.length) {
    if (c[i] === ':' && c[i + 1] !== ':') {   // :name or :name(args with nested parens)
      const m = /^:([\w-]+)/.exec(c.slice(i))!; let j = i + m[0].length, arg: string | undefined
      if (c[j] === '(') { let d = 0, k = j; for (; k < c.length; k++) { if (c[k] === '(') d++; else if (c[k] === ')' && --d === 0) break } arg = c.slice(j + 1, k); j = k + 1 }
      out.push({ kind: 'pseudo', name: m[1]!, arg }); i = j; continue
    }
    re.lastIndex = i
    const m = re.exec(c)
    if (!m || m[0] === '') throw new Error('cannot read selector part: ' + c.slice(i))
    if (m[1]) out.push({ kind: 'tag', name: m[1] })
    else if (m[2]) out.push({ kind: 'id', name: m[2] })
    else if (m[3]) out.push({ kind: 'class', name: m[3] })
    else if (m[4] !== undefined) out.push({ kind: 'attr', name: m[4] })
    else if (m[5]) out.push({ kind: 'element', name: m[5], arg: m[6] })
    i = re.lastIndex
  }
  return out
}
/** [ids, classes, tags] per Selectors 4: :is/:not/:has take their most specific argument, :where counts nothing. */
function spec(sel: string): number[] {
  const t = [0, 0, 0]
  for (const part of compounds(sel)) for (const x of part.simples) {
    if (x.kind === 'id') t[0]!++
    else if (x.kind === 'class' || x.kind === 'attr') t[1]!++
    else if (x.kind === 'tag' && x.name !== '*') t[2]!++
    else if (x.kind === 'element') t[2]!++
    else if (x.kind === 'pseudo') {
      if (x.name === 'where') continue
      if (['is', 'not', 'has', 'matches'].includes(x.name) && x.arg) {
        const best = splitList(x.arg).map(spec).sort((a, b) => b[0]! - a[0]! || b[1]! - a[1]! || b[2]! - a[2]!)[0]!
        t[0]! += best[0]!; t[1]! += best[1]!; t[2]! += best[2]!
      } else t[1]!++
    }
  }
  return t
}
const cmpSpec = (a: number[], b: number[]) => a[0]! - b[0]! || a[1]! - b[1]! || a[2]! - b[2]!
type Box = { tag: string; id?: string; cls: string[] }
type Model = { what: string; el: Box; chain: Box[]; sibs?: Box[]; home: string }   // chain: nearest container first, out to html; sibs: the element's own siblings; home: where index.html draws it
const PANE = (pane: string) => '<section id="pane-' + pane + '"'
const PAGE = (pane: string, ...inner: Box[]): Box[] => [...inner, { tag: 'section', id: 'pane-' + pane, cls: pane === 'sessions' ? ['pane', 'wide'] : ['pane'] },
  { tag: 'main', id: 'workspace', cls: ['workspace'] }, { tag: 'div', cls: ['main-col'] }, { tag: 'div', id: 'app-shell', cls: ['app-shell'] },
  { tag: 'body', cls: [] }, { tag: 'html', cls: [] }]
const BAR = (...inner: Box[]): Box[] => [...inner, { tag: 'div', cls: ['main-col'] }, { tag: 'div', id: 'app-shell', cls: ['app-shell'] }, { tag: 'body', cls: [] }, { tag: 'html', cls: [] }]
/** The classes the page puts on <html> at run time (short-screen, focus, kb-chat, pg-frame ...): every class any loaded
 *  sheet writes on an html compound. (Kept as a fact the guard checks; html's classes are open like every container's.) */
const HTML_STATES = (() => {
  const out = new Set<string>()
  for (const file of LOADED) for (const r of parse(file)) if (!/@(?:-webkit-)?keyframes/.test(r.media)) for (const sel of r.selectors) for (const part of compounds(sel))
    if (part.simples.some(x => x.kind === 'tag' && x.name === 'html')) for (const x of part.simples) if (x.kind === 'class') out.add(x.name)
  return out
})()
/** The element itself: its tag, id and classes must all be there (a class it does not carry is a different element).
 *  Attributes and pseudo-classes may match. */
function subjectMatches(x: Simple[], box: Box): boolean {
  for (const s of x) {
    if (s.kind === 'tag' && s.name !== '*' && s.name.toLowerCase() !== box.tag) return false
    if (s.kind === 'id' && s.name !== box.id) return false
    if (s.kind === 'class' && !box.cls.includes(s.name)) return false
    if (s.kind === 'pseudo' && s.name === 'root') return false
  }
  return true
}
/** Proof that a container class cannot be around the element (html and body included): no script of the page ever
 *  writes it as a class word (quoted, back-quoted or space separated, so `closest('.run-panel')` does not count; shell.js's
 *  `body.classList.toggle('has-navbar')` does), and index.html writes it only outside the element's home (its pane, or
 *  the bar it sits in; index.html's own <html> and <body> carry no class). Anything else stays possibly present. */
const SCRIPTS = readdirSync(HERE, { recursive: true }).map(String).filter(f => f.endsWith('.js') && !f.startsWith('vendor') && !f.endsWith('.min.js')).map(read).join('\n')
const INDEX = read('index.html')
let EXTRA_JS = ''   // a self-test's planted script, read by provenAbsent while it runs
function homeRange(home: string): [number, number] {
  const at = INDEX.indexOf(home)
  if (at < 0) throw new Error('no home ' + home)
  const close = home.startsWith('<section id="pane-') ? Math.min(...['<section id="pane-', '</main>'].map(t => { const i = INDEX.indexOf(t, at + 1); return i < 0 ? Infinity : i }))
    : INDEX.indexOf('</' + /^<(\w+)/.exec(home)![1] + '>', at)
  return [at, close]
}
function provenAbsent(cls: string, m: Model): boolean {
  const word = cls.replace(/[-]/g, '\\-')
  if (new RegExp('(^|[\\s\'"`])' + word + '($|[\\s\'"`])').test(SCRIPTS + '\n' + EXTRA_JS)) return false
  const [a, b] = homeRange(m.home)
  for (const hit of INDEX.matchAll(/class="([^"]*)"/g)) if (hit[1]!.split(/\s+/).includes(cls) && hit.index! >= a && hit.index! < b) return false
  return true
}
const rootish = (x: Simple[]) => x.some(s => (s.kind === 'tag' && s.name === 'html') || (s.kind === 'pseudo' && s.name === 'root'))
const bodyish = (x: Simple[]) => x.some(s => s.kind === 'tag' && s.name === 'body')
/** A container compound against a modelled container: only what the model proves can rule it out, its tag and its id.
 *  Its classes are open: the page adds classes the model does not list (Review QA round two, 2026-12-04). */
function containerMatches(x: Simple[], box: Box, m: Model): boolean {
  if (rootish(x) && box.tag !== 'html') return false
  if (bodyish(x) && box.tag !== 'body') return false
  for (const s of x) {
    if (s.kind === 'tag' && s.name !== '*' && s.name.toLowerCase() !== box.tag) return false
    if (s.kind === 'id' && box.id !== undefined && s.name !== box.id) return false
    if (s.kind === 'class' && !box.cls.includes(s.name) && provenAbsent(s.name, m)) return false
  }
  return true
}
/** A container the model does not list, between two it does: anything but html or body, and no class proven absent. */
const unlistedMatches = (x: Simple[], m: Model) => !rootish(x) && !bodyish(x) && !x.some(s => s.kind === 'class' && provenAbsent(s.name, m))
/** Can this selector reach the element? The subject and its own siblings are strict; every container compound counts as
 *  possibly matching unless the model proves it cannot. chain[0] is the element's true parent; between any two later
 *  modelled containers (up to body) the page may draw containers the model does not list. */
function reaches(sel: string, m: Model): boolean {
  const parts = compounds(sel)
  const subject = parts[parts.length - 1]!
  if (subject.simples.some(s => s.kind === 'element' && !['first-line', 'first-letter'].includes(s.name))) return false   // another box
  if (!subjectMatches(subject.simples, m.el)) return false
  const chain = m.chain, body = chain.findIndex(b => b.tag === 'body')
  // A place above the element: a modelled container k, or the gap of unlisted containers just above container k.
  type At = { k: number; gap: boolean } | null   // null: the element itself
  const parents = (at: At): At[] => {
    if (at === null) return [{ k: 0, gap: false }]
    const out: At[] = []
    if (at.k < body) out.push({ k: at.k, gap: true })   // an unlisted container above container k (or above the last one)
    if (at.k + 1 < chain.length) out.push({ k: at.k + 1, gap: false })
    return out
  }
  const fits = (x: Simple[], at: At) => at !== null && (at.gap ? unlistedMatches(x, m) : containerMatches(x, chain[at.k]!, m))
  const walk = (pi: number, at: At): boolean => {   // parts[pi + 1] matched at `at`; match parts[pi] above it
    if (pi < 0) return true
    const comb = parts[pi + 1]!.comb, x = parts[pi]!.simples
    if (comb === '+' || comb === '~') return at === null && (m.sibs || []).some(b => subjectMatches(x, b)) && walk(pi - 1, null)
    if (comb === '>') return parents(at).some(p => fits(x, p) && walk(pi - 1, p))
    // descendant: any place above, nearest first
    const seen = new Set<string>(), queue = parents(at)
    while (queue.length) {
      const p = queue.shift()!, key = p!.k + (p!.gap ? 'g' : '')
      if (seen.has(key)) continue
      seen.add(key)
      if (fits(x, p) && walk(pi - 1, p)) return true
      queue.push(...parents(p))
    }
    return false
  }
  return walk(parts.length - 2, null)
}
/** What a selector needs that the model does not guarantee: attributes, pseudo-classes, and any container class, id or
 *  tag the chain does not carry. */
function conditions(sel: string, m: Model): string[] {
  const out: string[] = [], parts = compounds(sel)
  const has = (s: Simple) => m.chain.some(b => (s.kind === 'class' && b.cls.includes(s.name)) || (s.kind === 'id' && b.id === s.name) || (s.kind === 'tag' && (s.name === '*' || b.tag === s.name.toLowerCase())))
  parts.forEach((part, i) => {
    const container = i < parts.length - 1
    for (const s of part.simples) {
      if (s.kind === 'attr' || (s.kind === 'pseudo' && s.name !== 'root')) out.push(s.kind + ':' + s.name + (s.arg ? '(' + s.arg + ')' : ''))
      else if (container && (s.kind === 'class' || s.kind === 'id' || s.kind === 'tag') && !has(s)) out.push(s.kind + ':' + s.name)
    }
  })
  return out
}
/** Everything a selector asks for, to see whether one rule's needs are a subset of another's. */
function tokens(sel: string): string[] {
  return compounds(sel).flatMap(part => part.simples.map(s => s.kind + ':' + s.name + (s.arg ? '(' + s.arg + ')' : '')))
}
type Hit = { file: string; media: string; sel: string; color: string; important: boolean; spec: number[]; at: number }
type Extra = { file: string; css: string; js?: string }
function colourRules(m: Model, extra?: Extra): Hit[] {
  const out: Hit[] = []; let at = 0
  EXTRA_JS = extra?.js || ''
  for (const file of LOADED) for (const r of parse(file, read(file) + (extra && extra.file === file ? '\n' + extra.css : ''))) {
    at++
    const raw = r.decl.color
    if (raw === undefined || /@(?:-webkit-)?keyframes/.test(r.media)) continue
    for (const sel of r.selectors) if (reaches(sel, m)) out.push({ file, media: r.media, sel, color: raw.replace(/\s*!important$/, ''), important: /!important$/.test(raw), spec: spec(sel), at })
  }
  return out
}
/** Every orange colour that can reach the item, and is not always beaten by a colour that is not orange. */
function orangeLeaks(m: Model, extra?: Extra): string[] {
  const hits = colourRules(m, extra)
  return hits.filter(h => ORANGE.test(h.color)).filter(o => !hits.some(w => !ORANGE.test(w.color)
    && (w.media === '' || w.media === o.media)
    && conditions(w.sel, m).every(c => tokens(o.sel).includes(c))
    && (w.important !== o.important ? w.important : (cmpSpec(w.spec, o.spec) > 0 || (cmpSpec(w.spec, o.spec) === 0 && w.at > o.at)))))
    .map(o => o.file + (o.media ? ' @ ' + o.media : '') + ': ' + o.sel + ' { color: ' + o.color + ' }')
}
type Guard = { what: string; model: Model; winner: [string, string]; colour: RegExp }
/** No orange text colour can win on this item at any width, and the rule meant to colour it says what we expect. */
function guard(g: Guard) {
  expect(orangeLeaks(g.model), g.what).toEqual([])
  const [wf, ws] = g.winner
  expect(decls(wf, ws).color, g.what).toMatch(g.colour)
  // the rule meant to colour it is one the matcher sees, so the check above looked at the right element
  expect(colourRules(g.model).some(h => h.file === wf && h.sel === ws), g.what + ': the matcher reaches ' + ws).toBe(true)
}
const MODELS: Record<string, Model> = {
  pin: { home: PANE('messages'), what: '1 waiting on your reply', el: { tag: 'span', cls: ['cc-pin-status', 'hot'] }, chain: PAGE('messages',
    { tag: 'span', cls: ['cx-meta'] }, { tag: 'span', cls: ['cx-row-body'] }, { tag: 'button', cls: ['cx-row', 'cc-pin'] }, { tag: 'div', cls: ['cx-list'] },
    { tag: 'div', cls: ['cx'] }, { tag: 'div', id: 'msg-left', cls: ['msg-left'] }, { tag: 'div', cls: ['msg-split'] }),
    sibs: [{ tag: 'span', cls: ['cx-num'] }, { tag: 'span', cls: ['cc-pinned'] }, { tag: 'span', cls: ['cx-time'] }] },
  tag: { home: PANE('messages'), what: 'Routine', el: { tag: 'span', cls: ['cx-tag'] }, chain: PAGE('messages',
    { tag: 'span', cls: ['cx-meta', 'cx-facts'] }, { tag: 'span', cls: ['cx-row-body'] }, { tag: 'button', cls: ['cx-row', 'cx-msgrow'] }, { tag: 'div', cls: ['cx-list'] },
    { tag: 'div', cls: ['cx'] }, { tag: 'div', id: 'msg-left', cls: ['msg-left'] }, { tag: 'div', cls: ['msg-split'] }),
    sibs: [{ tag: 'span', cls: ['cx-num'] }, { tag: 'span', cls: ['cx-model'] }, { tag: 'span', cls: ['cx-att'] }] },
  all: { home: PANE('messages'), what: 'All messages', el: { tag: 'button', cls: ['link-btn', 'cc-all'] }, chain: PAGE('messages',
    { tag: 'div', cls: ['cc-head-acts'] }, { tag: 'header', cls: ['cc-head'] }, { tag: 'section', cls: ['cc'] }, { tag: 'div', id: 'msg-right', cls: ['msg-right'] }, { tag: 'div', cls: ['msg-split'] }) },
  read: { home: PANE('messages'), what: 'Mark all read', el: { tag: 'button', cls: ['link-btn'] }, chain: PAGE('messages',
    { tag: 'div', cls: ['cc-head-acts'] }, { tag: 'header', cls: ['cc-head'] }, { tag: 'section', cls: ['cc'] }, { tag: 'div', id: 'msg-right', cls: ['msg-right'] }, { tag: 'div', cls: ['msg-split'] }) },
  latest: { home: PANE('messages'), what: 'Jump to latest', el: { tag: 'button', cls: ['link-btn', 'cc-latest'] }, chain: PAGE('messages',
    { tag: 'div', cls: ['cc-latest-row'] }, { tag: 'div', cls: ['cc-reply-dock'] }, { tag: 'section', cls: ['cc'] }, { tag: 'div', id: 'msg-right', cls: ['msg-right'] }, { tag: 'div', cls: ['msg-split'] }) },
  navLatest: { home: '<nav class="navbar', what: 'the bar\'s Jump to latest', el: { tag: 'button', cls: ['nav-btn'] }, chain: BAR(
    { tag: 'div', id: 'nav-chat-actions', cls: ['nav-chat-actions'] }, { tag: 'nav', id: 'navbar', cls: ['navbar'] }) },
  topLatest: { home: '<header class="topbar"', what: 'the top bar\'s Latest', el: { tag: 'button', id: 'topbar-latest', cls: ['topbar-latest'] }, chain: BAR({ tag: 'header', id: 'topbar', cls: ['topbar'] }) },
  status: { home: PANE('work'), what: 'Needs attention', el: { tag: 'p', cls: ['wk-status'] }, chain: PAGE('work',
    { tag: 'button', cls: ['wk-card-tap'] }, { tag: 'article', cls: ['wk-card'] }, { tag: 'div', cls: ['wk-col-body'] }, { tag: 'section', cls: ['wk-col'] },
    { tag: 'div', cls: ['wk-columns'] }, { tag: 'section', cls: ['wk-board'] }, { tag: 'div', cls: ['cx', 'wk'] }) },
  statusRow: { home: PANE('work'), what: 'a list row\'s status (span.wk-status)', el: { tag: 'span', cls: ['wk-status'] }, chain: PAGE('work',
    { tag: 'button', cls: ['wk-frow'] }, { tag: 'div', cls: ['cx', 'wk'] }), sibs: [{ tag: 'span', cls: ['wk-frow-title'] }] },
  statusIntake: { home: PANE('work'), what: 'a decision\'s status (Your session may already cover this)', el: { tag: 'p', cls: ['wk-status'] }, chain: PAGE('work',
    { tag: 'div', cls: ['wk-intake-row'] }, { tag: 'div', cls: ['cx', 'wk'] }), sibs: [{ tag: 'p', cls: ['wk-intake-text'] }, { tag: 'details', cls: ['wk-evidence'] }, { tag: 'div', cls: ['wk-intake-foot'] }] },
  statusDetail: { home: PANE('work'), what: 'a task page\'s session status (Session reported)', el: { tag: 'p', cls: ['wk-status'] }, chain: PAGE('work',
    { tag: 'div', cls: ['wk-contrib'] }, { tag: 'div', cls: ['cx', 'wk'] }), sibs: [{ tag: 'div', cls: ['wk-row', 'wk-top'] }, { tag: 'p', cls: ['wk-small'] }] },
  start: { home: PANE('work'), what: 'Start work', el: { tag: 'button', cls: ['wk-text-btn'] }, chain: PAGE('work',
    { tag: 'div', cls: ['wk-card-foot'] }, { tag: 'article', cls: ['wk-card'] }, { tag: 'div', cls: ['wk-col-body'] }, { tag: 'section', cls: ['wk-col'] },
    { tag: 'div', cls: ['wk-columns'] }, { tag: 'section', cls: ['wk-board'] }, { tag: 'div', cls: ['cx', 'wk'] }) },
  cost: { home: PANE('sessions'), what: 'Usage is still reading N log files', el: { tag: 'p', cls: ['warn'] }, chain: PAGE('sessions',
    { tag: 'div', cls: ['sx-cost-status'] }, { tag: 'div', id: 'sessions-usage', cls: ['sx-usage'] }, { tag: 'div', cls: ['cx', 'sx'] }) },
  session: { home: PANE('sessions'), what: 'Start a session', el: { tag: 'button', cls: ['cx-btn', 'sx-start-session'] }, chain: PAGE('sessions',
    { tag: 'div', cls: ['sx-lh-top'] }, { tag: 'div', cls: ['sx-lhead'] }, { tag: 'div', cls: ['split-list'] }, { tag: 'div', cls: ['split', 'sx-split'] }, { tag: 'div', cls: ['cx', 'sx'] }) },
  memory: { home: PANE('memories'), what: 'Set up memory', el: { tag: 'button', cls: ['cx-btn', 'quiet'] }, chain: PAGE('memories',
    { tag: 'p', cls: [] }, { tag: 'div', cls: ['mm-hl'] }, { tag: 'div', id: 'mm-health', cls: [] }, { tag: 'div', id: 'mm-root', cls: ['cx', 'mm'] }) },
}
const INK = /^var\(--ink\)$/, MUTED = /^var\(--tertiary\)$/
const bordered = (d: Record<string, string>) => {
  expect(d.border).toMatch(/^1px solid var\(--(?:panel-border|btn-border)\)$/)
  expect(d.background).toBe('var(--btn-bg)')
}

describe('slides 20 and 21: Messages and the COS thread', () => {
  it('"1 waiting on your reply" (span.cc-pin-status.hot): ink words and a small orange ring', () => {
    guard({ what: 'cc-pin-status', model: MODELS.pin!, winner: ['panes/cos-chat.css', '.cc-pin-status.hot'], colour: INK })
    const dot = decls('panes/cos-chat.css', '.cc-pin-status.hot::before')
    expect(dot.content).toBe("''")
    expect(dot['border-radius']).toBe('50%')
    expect(dot['box-shadow']).toMatch(/var\(--hot\)/)
    expect(dot.width).toBe('7px')
  })
  it('"Routine" (span.cx-tag in a message row): muted grey and the same type as the Sonnet beside it', () => {
    guard({ what: 'cx-tag', model: MODELS.tag!, winner: ['control.css', '.cx-facts .cx-tag'], colour: MUTED })
    const tag = decls('control.css', '.cx-facts .cx-tag'), model = decls('control.css', '.cx-facts .cx-model')
    expect(tag.font).toBe(model.font)
    expect(tag.color).toBe(model.color)
  })
  it('All messages, Mark all read (button.link-btn in .cc-head-acts) and Jump to latest (button.link-btn.cc-latest): bordered buttons, ink words, one size', () => {
    for (const ws of ['.cc-head-acts .link-btn', '.cc-latest']) {
      for (const m of ws === '.cc-latest' ? [MODELS.latest!] : [MODELS.all!, MODELS.read!]) guard({ what: m.what, model: m, winner: ['panes/cos-chat.css', ws], colour: INK })
      const d = decls('panes/cos-chat.css', ws)
      bordered(d)
      expect(d['font-size']).toBe('14px')
      expect(d['font-weight']).toBe('500')
    }
    // the markup they style is unchanged: still the chat's own buttons (other lanes edit cos-chat.js)
    const JS = read('panes/cos-chat.js')
    expect(JS).toContain('class="link-btn cc-all" data-cos="all">All messages</button>')
    expect(JS).toContain('class="link-btn" data-cos="read-all"')
    expect(JS).toContain('class="link-btn cc-latest" data-cos="latest">Jump to latest</button>')
  })
})

describe('slides 20 and 21: Work', () => {
  it('"Needs attention" and every status line (p.wk-status): ink words, the dot or icon keeps the tone, a dotless line gets a dot', () => {
    for (const m of [MODELS.status!, MODELS.statusRow!, MODELS.statusIntake!, MODELS.statusDetail!]) guard({ what: m.what, model: m, winner: ['panes/work.css', '.wk-status'], colour: INK })
    expect(decls('panes/work.css', '.wk-status > .wk-dot').color).toBe('var(--tone, var(--accent))')
    expect(decls('panes/work.css', '.wk-status > .icon').color).toBe('var(--tone, var(--accent))')
    expect(decls('panes/work.css', '.wk-dot').background).toBe('currentColor')
    const dot = decls('panes/work.css', '.wk-status:not(:has(> .wk-dot, > .icon))::before')
    expect(dot.background).toBe('var(--tone, var(--accent))')
    expect(dot['border-radius']).toBe('50%')
    // the drawn case is still a hollow dot in the accent tone
    expect(read('panes/work.js')).toContain('<p class="wk-status" data-tone="accent"><span class="wk-dot hollow"></span>Needs attention</p>')
  })
  it('"Start work" (button.wk-text-btn in the card foot): a bordered button with ink words, as tall as the stage menu', () => {
    guard({ what: 'Start work', model: MODELS.start!, winner: ['panes/work.css', '.wk-card-foot .wk-text-btn'], colour: INK })
    const d = decls('panes/work.css', '.wk-card-foot .wk-text-btn')
    bordered(d)
    expect(d['min-height']).toBe(decls('panes/work.css', '.wk-stage')['--wk-stage-h'])
    const narrow = parse('panes/work.css').filter(r => r.media === '@media (max-width: 599px)')
    const foot = narrow.find(r => r.selectors.includes('.wk-card-foot .wk-text-btn'))!, stage = narrow.find(r => r.selectors.includes('.wk-stage'))!
    expect(foot.decl['min-height']).toBe(stage.decl['--wk-stage-h'])
    expect(read('panes/work.js')).toContain('<div class="wk-card-foot">\' + stageMenu(it) +')
  })
  it('"Open decisions and results" (button.wk-text-btn.wk-pad-x) and the meeting names (button.wk-meeting) stay orange links at the one link size and weight', () => {
    const open = decls('panes/work.css', '.wk-text-btn.wk-pad-x')
    expect(open['font-size']).toBe('var(--link-size)')
    expect(open['font-weight']).toBe('400')
    expect(decls('panes/work.css', '.wk-text-btn').color).toBe('var(--accent)')
    const meeting = decls('panes/work.css', '.wk-meeting')
    expect(meeting.color).toBe('var(--accent)')
    expect(meeting['font-size']).toBe('var(--link-size)')
    expect(meeting).not.toHaveProperty('font-weight')   // the button's inherited 400, as Open decisions
    // no width resizes them again (the 11.5 and 12.5 px they had)
    const resized = ALL().flatMap(r => r.selectors.filter(s => /^\.wk-meeting$|\.wk-pad-x$/.test(s) && ('font-size' in r.decl || 'font' in r.decl) && r.decl['font-size'] !== 'var(--link-size)').map(s => r.file + ' @ ' + r.media + ': ' + s))
    expect(resized).toEqual([])
  })
})

describe('slides 20 and 21: one link size across the app', () => {
  it('13 px, the size most text links already used (Meetings, Sessions and Work links; see the lane report), is one token', () => {
    expect(decls('app.css', ':root')['--link-size']).toBe('13px')
    for (const [file, sel] of [['panes/meetings.css', '.mt-link'], ['panes/sessions.css', '.sx-link'], ['panes/work.css', '.wk-more-row'], ['panes/work.css', '.wk-count-link']]) {
      const d = decls(file, sel)
      expect(d.font, sel).toMatch(/^\d{3} var\(--link-size\)\/[\d.]+ var\(--body\)$/)
      expect(d.color, sel).toBe('var(--accent)')
    }
  })
})

describe('slides 20 and 21: COS cost', () => {
  it('"Usage is still reading N log files" (p.warn in .sx-cost-status): a grey note with a small orange dot', () => {
    guard({ what: 'sx-cost-status warn', model: MODELS.cost!, winner: ['panes/sessions.css', '.sx-cost-status .warn'], colour: /^var\(--sub\)$/ })
    const dot = decls('panes/sessions.css', '.sx-cost-status .warn::before')
    expect(dot.background).toBe('var(--amber)')
    expect(dot['border-radius']).toBe('50%')
    expect(Number.parseFloat(dot.width)).toBeLessThanOrEqual(8)
    // both of COS cost's own notes are this case; app.js still marks them warn
    expect(read('app.js')).toContain("status.push(['warn', files > 0 ? 'Usage is still reading '")
    expect(read('app.js')).toContain("html += '<div class=\"sx-cost-status\">'")
  })
})

describe('slide 20: Sessions', () => {
  it('"Start a session" is the same bordered ink button as the rest of the page, not an orange outline', () => {
    guard({ what: 'Start a session', model: MODELS.session!, winner: ['control.css', '.cx-btn'], colour: INK })
    const d = decls('panes/sessions.css', '.cx-btn.sx-start-session')
    expect(d['border-color']).toBe(decls('control.css', '.cx-btn.quiet')['border-color'])
    for (const k of ['color', 'background', 'background-color', 'font-weight']) expect(d, k).not.toHaveProperty(k)
    expect(d['min-height']).toBe('44px')
  })
  it('every bordered button keeps ink words: .cx-btn and .cx-btn.quiet never take an orange text colour', () => {
    guard({ what: 'cx-btn', model: MODELS.memory!, winner: ['control.css', '.cx-btn'], colour: INK })
  })
})

// ── Slide 22: the switch colour ─────────────────────────────────────────────────────────────────────────────────────
// Decided on the Dec 2 call: the rust brown accent the app already uses (Amber #a8481a light, #f29a45 dark), not the
// green #1f6b3d and not espresso. One variable, so another colour is a one-line change.
describe('slide 22: an on switch is the accent, through one variable', () => {
  it('--switch-on is the accent, and the on switch paints its track and edge with it, nothing else', () => {
    expect(decls('app.css', ':root')['--switch-on']).toBe('var(--accent)')
    const on = decls('app.css', ".switch[aria-checked='true']")
    expect(on.background).toBe('var(--switch-on)')
    expect(on['border-color']).toBe('var(--switch-on)')
    const elsewhere = ALL().flatMap(r => r.selectors.filter(s => /\.switch\b/.test(s) && /aria-checked='true'/.test(s) && !/::after$/.test(s))
      .filter(() => Object.entries(r.decl).some(([k, v]) => /background|border-color/.test(k) && !/var\(--switch-on\)/.test(v))).map(s => r.file + ': ' + s))
    expect(elsewhere).toEqual([])
    // the knob stays white and round: the switch is still a pill
    expect(decls('app.css', '.switch::after').background).toBe('#fff')
    expect(decls('app.css', '.switch')['border-radius']).toBe('15px')
  })
  it('the accent the switch takes is the rust brown in the default Amber look, light and dark', () => {
    const light = parse('amber.css').find(r => r.selectors[0] === "html[data-look='amber'][data-theme='light']")!.decl
    const dark = parse('amber.css').find(r => r.selectors[0] === "html[data-look='amber'][data-theme='dark']")!.decl
    expect(light['--accent']).toBe('#a8481a')
    expect(dark['--accent']).toBe('#f29a45')
  })
})

// ── Slide 23: buttons and corners ───────────────────────────────────────────────────────────────────────────────────
// "One 8 px corner; 44 px for buttons, fields and the Ask box; a switch stays a pill." The corner is the shared --radius
// token (and --radius-sm, the same corner), used by every button and field rule below. The Ask box and the reply
// composer belong to lane W-A and keep their own; round things keep theirs (switch, dots, avatars, the send circle).
describe('slide 23: one 8 px corner for buttons and fields, 44 px calendar arrows', () => {
  const CONTROLS: Array<[string, string]> = [
    ['app.css', '.field'], ['app.css', '.btn'], ['app.css', '.btn.small'], ['app.css', '.icon-btn'],
    ['control.css', '.cx-btn'], ['control.css', '.cx-search .field'], ['control.css', '.cx-find .field'], ['control.css', '.cx-find button'],
    ['control.css', '.cx-inline-form .field'], ['control.css', '.pf-add-line input'],
    ['panes/meetings.css', '.mt-nav'], ['panes/meetings.css', '.mt-select'], ['panes/meetings.css', '.mt-iconbtn'], ['panes/meetings.css', '.mt-composer .field'],
    ['panes/work.css', '.wk-pick select.field'], ['panes/work.css', '.wk-capture .field'], ['panes/work.css', '.wk-reply .field'], ['panes/work.css', '.wk-field .field'],
    ['panes/work.css', '.wk-cmp-text.field'], ['panes/work.css', '.wk-picker .field'], ['panes/work.css', '.wk-stage'], ['panes/work.css', '.wk-card-foot .wk-text-btn'],
    ['panes/memories.css', '.mm-inline > .field'], ['panes/memories.css', '.mm-pick > .field'],
    ['panes/sessions.css', '.sx-select'], ['panes/sessions.css', '.u-step'], ['panes/sessions.css', '.session-start-picks button'],
    ['panes/cos-chat.css', '.cc-head-acts .link-btn'], ['panes/questions.css', '.sq-acts .cx-btn'],
  ]
  it('the corner tokens are 8 px, and the inline critical copy in index.html says the same', () => {
    const root = decls('app.css', ':root')
    expect(root['--radius']).toBe('8px')
    expect(root['--radius-sm']).toBe('8px')
    const crit = /<style id="critical-css">([\s\S]*?)<\/style>/.exec(read('index.html'))![1]!
    expect(crit).toContain('--radius: 8px;')
    expect(crit).not.toMatch(/--radius: (?!8px)/)
  })
  it('every button and field rule takes its corner from the token, not a number of its own', () => {
    const own = CONTROLS.map(([f, s]) => [f, s, decls(f, s)['border-radius']] as const).filter(([, , r]) => !/^var\(--radius(-sm)?\)/.test(r || ''))
    expect(own).toEqual([])
  })
  it('a switch stays a pill', () => {
    const sw = decls('app.css', '.switch')
    expect(Number.parseFloat(sw['border-radius'])).toBe(Number.parseFloat(sw.height) / 2)
  })
  it('the calendar arrows are 44 px on the phone, the folded Duo and any touch screen; a desk with a mouse keeps 30 px', () => {
    const rules = parse('panes/meetings.css').filter(r => r.selectors.includes('.mt-nav'))
    const touch = rules.filter(r => r.media === '@media (max-width: 599px), (pointer: coarse)')
    expect(touch).toHaveLength(1)
    expect(touch[0]!.decl).toMatchObject({ width: '44px', height: '44px' })
    const wide = rules.find(r => r.media === '@media (min-width: 600px)')!
    expect(wide.decl).toMatchObject({ width: '30px', height: '30px' })
    // the touch rule comes after the 600 px rule, so on the open Duo (coarse) it wins on order
    expect(rules.indexOf(touch[0]!)).toBeGreaterThan(rules.indexOf(wide))
  })
})

// Review follow-up (lead and Codex, 2026-12-04): in dark the accent is light, so a white knob on it read 2.21:1 (Amber)
// and 2.03:1 (Espresso). The on knob there is --on-accent, the dark ink every accent fill already carries: 7.99:1 and
// 9.18:1. The light theme keeps its white knob; the off knob stays white on the off track (16.6:1 and 15.0:1 in dark).
describe('slide 22 follow-up: the on knob in dark is the dark ink, through one variable beside --switch-on', () => {
  it('--switch-knob is white in light and --on-accent in dark, and the on knob paints with it', () => {
    expect(decls('app.css', ':root')['--switch-knob']).toBe('#fff')
    const dark = decls('app.css', ":root[data-theme='dark']")
    expect(dark['--switch-knob']).toBe('var(--on-accent)')
    expect(decls('app.css', ".switch[aria-checked='true']::after").background).toBe('var(--switch-knob)')
    // the off knob (and the light theme) stay as they were
    expect(decls('app.css', '.switch::after').background).toBe('#fff')
  })
  it('both dark looks resolve the on knob to a dark ink that reads on their accent; never white', () => {
    const hex = (h: string) => [0, 2, 4].map(i => parseInt(h.slice(1 + i, 3 + i), 16) / 255).map(v => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4))
    const lum = (h: string) => { const [r, g, b] = hex(h); return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! }
    const ratio = (a: string, b: string) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05) }
    const espresso = decls('app.css', ":root[data-theme='dark']")
    const amber = parse('amber.css').find(r => r.selectors[0] === "html[data-look='amber'][data-theme='dark']")!.decl
    // amber.css sets no knob of its own, so the dark rule's var(--on-accent) takes Amber's own --on-accent
    expect(parse('amber.css').some(r => '--switch-knob' in r.decl)).toBe(false)
    for (const [look, p] of [['Espresso dark', espresso], ['Amber dark', amber]] as const) {
      const knob = p['--on-accent']!, track = p['--accent']!
      expect(knob, look).not.toMatch(/^#f{3,6}$/i)
      expect(ratio(knob, track), look + ' on knob').toBeGreaterThanOrEqual(4.5)
      expect(ratio('#ffffff', track), look + ' (the white knob it replaced)').toBeLessThan(3)
    }
  })
})

// Review follow-up (Codex's rendered check at 951x539): the Jump to latest people see is not .cc-latest (hidden there)
// but the bar's: .nav-chat-actions .nav-btn on the open Duo with touch, and .topbar-latest ("Latest") on the phone and
// folded Duo. Slide 20's rule holds for them too: ink words in a bordered button, the same look as the others.
describe('slide 20 follow-up: the visible Jump to latest buttons in the bars', () => {
  it('.nav-chat-actions .nav-btn (open Duo, touch): ink words, weight 500, on the bar\'s bordered .nav-btn; its 52 px box stays', () => {
    const media = '(min-width: 860px) and (any-pointer: coarse)'
    const d = decls('panes/cos-chat.css', '.nav-chat-actions .nav-btn', media)
    expect(d.color).toBe('var(--ink)')
    expect(d['font-weight']).toBe('500')
    expect(d.height).toBe('var(--chat-nav-hit)')
    const base = decls('control.css', '.nav-btn', '(min-width: 600px)')
    bordered(base)
    expect(base.color).toBe('var(--ink)')
    expect(orangeLeaks(MODELS.navLatest!)).toEqual([])
  })
  it('.topbar-latest (phone and folded Duo): a bordered button with ink words; 44 px, and the chat nav hit on touch', () => {
    const d = parse('panes/cos-chat.css').find(r => r.media === '@media (max-width: 599px)' && r.selectors.length === 1 && r.selectors[0] === '.topbar-latest')!.decl
    bordered(d)
    expect(d.color).toBe('var(--ink)')
    expect(d['font-weight']).toBe('500')
    expect(d['min-height']).toBe('44px')
    expect(d['min-width']).toBe('44px')
    const touch = parse('panes/cos-chat.css').find(r => r.media === '@media (max-width: 599px) and (any-pointer: coarse)' && r.selectors.includes('.topbar-latest'))!
    expect(touch.decl).toMatchObject({ 'min-width': 'var(--chat-nav-hit)', 'min-height': 'var(--chat-nav-hit)' })
    expect(orangeLeaks(MODELS.topLatest!)).toEqual([])
  })
})

// Review QA (2026-12-04): the guard itself. It must read every stylesheet the page loads, see the orange bases the ink
// rules beat, decide by !important, specificity and load order (not by first match), and catch an orange rule that comes
// back with a pseudo-class or attribute suffix, in any file or at-rule. Each mutation here is a rule that would ship.
describe('the orange guard reads the whole cascade and catches a suffixed or media-scoped orange rule', () => {
  it('reads index.html\'s boot list, amber.css and the graph\'s sheet, and every panes/*.css on disk is in it', () => {
    expect(LOADED.slice(0, 2)).toEqual(['app.css', 'control.css'])
    expect(LOADED).toContain('amber.css')
    expect(LOADED).toContain('memories/graph-explorer.css')
    const panes = readdirSync(join(HERE, 'panes')).filter(f => f.endsWith('.css')).map(f => 'panes/' + f)
    expect(panes.filter(f => !LOADED.includes(f))).toEqual([])
    expect(Object.keys(MODELS).length).toBe(15)
    expect(HTML_STATES.has('short-screen') && HTML_STATES.has('focus')).toBe(true)
  })
  it('sees the orange base each ink rule beats, and decides by specificity and load order', () => {
    const base = (m: Model, file: string, sel: string) => colourRules(m).find(h => h.file === file && h.sel === sel)
    expect(base(MODELS.latest!, 'app.css', '.link-btn')!.color).toBe('var(--accent)')
    expect(base(MODELS.start!, 'panes/work.css', '.wk-text-btn')!.color).toBe('var(--accent)')
    expect(base(MODELS.navLatest!, 'panes/cos-chat.css', '.nav-chat-actions .nav-btn')!.color).toBe('var(--ink)')
    // an orange rule beaten on specificity and order is not a leak; the same rule later and stronger is
    expect(orangeLeaks(MODELS.latest!, { file: 'app.css', css: '.link-btn { color: var(--accent); }' })).toEqual([])
    expect(orangeLeaks(MODELS.latest!, { file: 'amber.css', css: '.link-btn.cc-latest { color: var(--accent); }' })).toHaveLength(1)
    // !important beats specificity
    expect(orangeLeaks(MODELS.start!, { file: 'app.css', css: '.wk-text-btn { color: var(--accent) !important; }' })).toHaveLength(1)
    // a rule for another box (a dot, a layer) or for an element the item is not, is not its colour
    expect(orangeLeaks(MODELS.pin!, { file: 'amber.css', css: '.cc-pin-status.hot::after { color: var(--hot); } .cc-pin-status.cold { color: var(--hot); } .run-panel .cc-pin-status { color: var(--hot); }' })).toEqual([])
  })
  it('mutation 1 (the reviewer\'s): `.cc-pin-status.hot:not(:empty) { color: var(--hot) }` in amber.css is caught', () => {
    expect(orangeLeaks(MODELS.pin!, { file: 'amber.css', css: '.cc-pin-status.hot:not(:empty) { color: var(--hot); }' }))
      .toEqual(['amber.css: .cc-pin-status.hot:not(:empty) { color: var(--hot) }'])
  })
  it('mutation 2 (the reviewer\'s): `.cx-facts .cx-tag:not(.x) { color: var(--gold) }` in amber.css is caught', () => {
    expect(orangeLeaks(MODELS.tag!, { file: 'amber.css', css: '.cx-facts .cx-tag:not(.x) { color: var(--gold); }' }))
      .toEqual(['amber.css: .cx-facts .cx-tag:not(.x) { color: var(--gold) }'])
  })
  it('mutation 3 (inside an at-rule): Start work and Mark all read turning orange again on the phone or on touch are caught', () => {
    expect(orangeLeaks(MODELS.start!, { file: 'panes/work.css', css: '@media (max-width: 599px) { .wk-card-foot .wk-text-btn { color: var(--accent); } }' }))
      .toEqual(['panes/work.css @ @media (max-width: 599px): .wk-card-foot .wk-text-btn { color: var(--accent) }'])
    expect(orangeLeaks(MODELS.read!, { file: 'panes/cos-chat.css', css: '@media (any-pointer: coarse) { @supports (color: red) { html.focus .cc-head-acts [data-cos="read-all"] { color: var(--accent); } } }' })).toHaveLength(1)
  })
})

// Review QA round two (2026-12-04): a rule written through a container the model did not list escaped. Container
// compounds now count as possibly matching unless the page's own markup and scripts prove that class cannot be there.
describe('the orange guard treats unlisted containers as possibly there (review QA round two)', () => {
  it('reviewer rule 1: `.cx .cx-facts .cx-tag { color: var(--gold) }` (the list sits in div.cx) is caught', () => {
    expect(orangeLeaks(MODELS.tag!, { file: 'amber.css', css: '.cx .cx-facts .cx-tag { color: var(--gold); }' }))
      .toEqual(['amber.css: .cx .cx-facts .cx-tag { color: var(--gold) }'])
  })
  it('reviewer rule 2: `body.has-navbar .cc-reply-dock .cc-latest { color: var(--accent) }` (shell.js sets has-navbar on body) is caught', () => {
    expect(SCRIPTS).toContain("document.body.classList.toggle('has-navbar'")
    expect(orangeLeaks(MODELS.latest!, { file: 'amber.css', css: 'body.has-navbar .cc-reply-dock .cc-latest { color: var(--accent); }' }))
      .toEqual(['amber.css: body.has-navbar .cc-reply-dock .cc-latest { color: var(--accent) }'])
  })
  it('reviewer rule 3: `.sx-usage .sx-cost-status .warn { color: var(--amber) }` (#sessions-usage is div.sx-usage) is caught', () => {
    expect(orangeLeaks(MODELS.cost!, { file: 'amber.css', css: '.sx-usage .sx-cost-status .warn { color: var(--amber); }' }))
      .toEqual(['amber.css: .sx-usage .sx-cost-status .warn { color: var(--amber) }'])
  })
  it('a body class: one a script already writes, and a new one a script would start writing, are both caught', () => {
    expect(orangeLeaks(MODELS.status!, { file: 'panes/work.css', css: 'body.nav-name-only .wk-status { color: var(--accent); }' }))
      .toEqual(['panes/work.css: body.nav-name-only .wk-status { color: var(--accent) }'])
    const planted = { file: 'amber.css', css: 'body.wk-busy-state .wk-card-foot .wk-text-btn { color: var(--accent); }' }
    expect(orangeLeaks(MODELS.start!, { ...planted, js: "document.body.classList.toggle('wk-busy-state', busy);" })).toHaveLength(1)
    // with no script or markup writing that class anywhere, the rule can never apply, and that is the only proof the
    // guard accepts for leaving a container out
    expect(orangeLeaks(MODELS.start!, planted)).toEqual([])
  })
  it('unlisted classes on listed containers and unlisted containers between them count too', () => {
    expect(orangeLeaks(MODELS.cost!, { file: 'amber.css', css: '#pane-sessions.wide .warn { color: var(--amber); }' })).toHaveLength(1)
    expect(orangeLeaks(MODELS.statusRow!, { file: 'amber.css', css: '.wk .wk-focus .wk-frow > .wk-status { color: var(--accent); }' })).toHaveLength(1)
    expect(orangeLeaks(MODELS.statusDetail!, { file: 'amber.css', css: 'article.wk-detail .wk-contrib .wk-status { color: var(--accent); }' })).toHaveLength(1)
    // what the model does prove still holds: the element's own tag and classes, its true parent's tag, and its siblings
    expect(orangeLeaks(MODELS.pin!, { file: 'amber.css', css: 'div > .cc-pin-status.hot { color: var(--hot); } .cc-pin-status.hot.cold { color: var(--hot); } input:checked + .cc-pin-status { color: var(--hot); }' })).toEqual([])
  })
  it('the two containers it proves absent on the real tree are the ones the page draws elsewhere or nowhere', () => {
    // .run-panel is Today's (index.html, #pane-today) and .live-head is written by nothing: neither can hold Jump to latest
    expect(provenAbsent('run-panel', MODELS.latest!)).toBe(true)
    expect(provenAbsent('live-head', MODELS.latest!)).toBe(true)
    expect(provenAbsent('cx', MODELS.tag!)).toBe(false)
    expect(provenAbsent('sx-usage', MODELS.cost!)).toBe(false)
    expect(provenAbsent('has-navbar', MODELS.latest!)).toBe(false)
  })
})
