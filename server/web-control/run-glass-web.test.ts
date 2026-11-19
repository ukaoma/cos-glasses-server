import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'
import { describe, expect, it } from 'vitest'
import { buildWebAssetTable } from '../lib/web-control-static'
// @ts-expect-error: a plain .mjs script with no types
import { manifestFor } from '../scripts/write-web-control-manifest.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(join(HERE, 'run-glass.js'), 'utf8')
const CSS = readFileSync(join(HERE, 'app.css'), 'utf8')

class TestElement {
  parentNode: TestElement | null = null
  get parentElement() { return this.parentNode }
  children: TestElement[] = []
  isConnected = true
  private markup = ''
  private styleValues = new Map<string, string>()
  style = {
    setProperty: (name: string, value: string) => this.styleValues.set(name, value),
    removeProperty: (name: string) => this.styleValues.delete(name),
    getPropertyValue: (name: string) => this.styleValues.get(name) ?? '',
  }
  get innerHTML() { return this.markup }
  set innerHTML(markup: string) {
    this.markup = markup
    this.children.forEach(child => { child.parentNode = null })
    this.children = []
    let parent: TestElement = this
    for (const match of markup.matchAll(/<(\/?)([a-z]+)([^>]*?)(\/?)>/gi)) {
      const [, closing, tag, attrs, selfClosing] = match
      if (closing) {
        parent = parent.parentNode ?? this
        continue
      }
      const node = parent.appendChild(new TestElement(tag))
      for (const [, name, value] of attrs.matchAll(/([\w-]+)="([^"]*)"/g)) node.setAttribute(name, value)
      if (!selfClosing) parent = node
    }
  }
  overflow = 'visible'
  private attrs = new Map<string, string>()
  private classes = new Set<string>()
  classList = {
    contains: (name: string) => this.classes.has(name),
    add: (name: string) => this.classes.add(name),
    remove: (name: string) => this.classes.delete(name),
    toggle: (name: string, active = !this.classes.has(name)) => {
      if (active) this.classes.add(name)
      else this.classes.delete(name)
      return active
    },
  }
  constructor(public tagName = 'span', public top = 300, public height = 20) {}
  getBoundingClientRect() {
    return { left: 30, top: this.top, right: 330, bottom: this.top + this.height, width: 300, height: this.height }
  }
  setAttribute(name: string, value: string) { this.attrs.set(name, value) }
  getAttribute(name: string) { return this.attrs.get(name) ?? null }
  appendChild(child: TestElement) { child.parentNode = this; this.children.push(child); return child }
  removeChild(child: TestElement) { child.parentNode = null; this.children = this.children.filter(node => node !== child) }
  remove() { this.parentNode?.removeChild(this) }
  get firstElementChild() { return this.children[0] ?? null }
  querySelectorAll(selector: string): TestElement[] {
    const matches = (node: TestElement) => {
      const key = /data-rg-key="(.*)"\]/.exec(selector)
      if (key) return key[1] === node.getAttribute('data-rg-key')
      if (selector === '.rg-slot[data-rg-key]') return node.classList.contains('rg-slot') && node.getAttribute('data-rg-key') !== null
      if (selector === '[data-rg-key]') return node.getAttribute('data-rg-key') !== null
      if (selector.startsWith('.')) return node.classList.contains(selector.slice(1))
      return node.tagName === selector
    }
    return this.children.flatMap(child => [...(matches(child) ? [child] : []), ...child.querySelectorAll(selector)])
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null }
}

function page({ reduced = false, noIO = false }: { reduced?: boolean; noIO?: boolean } = {}) {
  const panel = new TestElement('section', 200, 900)
  const slots = new Map<string, TestElement>()
  let now = 1850
  const document = { hidden: false }
  type ObserverCallback = () => void
  const win: Record<string, unknown> = {
    document, innerWidth: 382, innerHeight: 700, Date: { now: () => now },
    matchMedia: () => ({ matches: reduced }),
    getComputedStyle: (el: TestElement) => ({ overflowX: el.overflow, overflowY: el.overflow }),
  }
  const observers = new Map<TestElement, ObserverCallback>()
  if (!noIO) win.IntersectionObserver = class {
    private observed = new Set<TestElement>()
    constructor(private callback: ObserverCallback) {}
    observe(el: TestElement) { this.observed.add(el); observers.set(el, this.callback) }
    unobserve(el: TestElement) { this.observed.delete(el); observers.delete(el) }
    disconnect() { this.observed.forEach(el => observers.delete(el)); this.observed.clear() }
  }
  win.window = win
  vm.runInNewContext(SRC, win)
  const G = win.CosRunGlass as {
    mount(panel: TestElement): boolean; unmount(): void
    sync(rows: Array<{ key: string; state: string }>): void; wake(): void; animating(): boolean
  }
  return {
    G, panel, slots,
    slot(key: string, top = 300, parent = panel) {
      const el = parent.appendChild(new TestElement('span', top))
      el.classList.add('rg-slot')
      el.setAttribute('data-rg-key', key)
      slots.set(key, el)
      return el
    },
    live() { return [...slots].filter(([, el]) => el.classList.contains('rg-live')).map(([key]) => key) },
    setHidden(hidden: boolean) { document.hidden = hidden; G.wake() },
    setReduced(value: boolean) { reduced = value; G.wake() },
    notifyIntersection(el: TestElement) { observers.get(el)?.() },
    setTime(value: number) { now = value },

  }
}
const row = (key: string, state = 'work') => ({ key, state })

describe('run-glass: companion Running marks', () => {
  it('mounts the companion SVG and keeps its animation nodes through sync and wake', () => {
    const p = page(); const slot = p.slot('a')
    expect(p.G.mount(p.panel)).toBe(true)
    p.G.sync([row('a')])
    const svg = slot.querySelector('svg')
    expect(svg?.getAttribute('viewBox')).toBe('0 0 693 760')
    expect(svg?.getAttribute('aria-hidden')).toBe('true')
    expect(svg?.querySelectorAll('circle').map(n => [n.getAttribute('cx'), n.getAttribute('cy'), n.getAttribute('r')])).toEqual([
      ['348', '100', '100'], ['100', '240', '100'], ['100', '520', '100'], ['593', '240', '100'],
      ['348', '380', '100'], ['593', '520', '100'], ['348', '660', '100'],
    ])
    expect(svg?.querySelectorAll('path').map(n => n.getAttribute('d')?.split(' C ')[0])).toEqual([
      'M 29.3 310.7', 'M 496.5 213.7', 'M 496.5 493.7',
    ])
    const initialPhase = slot.style.getPropertyValue('--rg-phase')
    p.setTime(2710)
    p.G.sync([row('a')]); p.G.wake()
    expect(slot.querySelector('svg')).toBe(svg)
    expect(slot.style.getPropertyValue('--rg-phase')).toBe(initialPhase)
    expect(p.live()).toEqual(['a'])
  })

  it('picks up the shared beat when Today replaces a row', () => {
    const p = page(); p.G.mount(p.panel)
    const oldSlot = p.slot('a')
    p.G.sync([row('a')])
    oldSlot.remove()
    p.setTime(1810) // Only 10 ms into the cycle, before the last bead’s 720 ms stagger.
    const replacement = p.slot('a')
    const newcomer = p.slot('b')
    p.G.sync([row('a'), row('b')])
    const phase = replacement.style.getPropertyValue('--rg-phase')
    expect(phase).toBe('-1810ms')
    expect(newcomer.style.getPropertyValue('--rg-phase')).toBe(phase)
    expect(p.live()).toEqual(['a', 'b'])
  })

  it('animates at most three visible working rows in display order', () => {
    const p = page(); p.G.mount(p.panel)
    const rows = [row('wait', 'wait'), row('done', 'done'), row('a'), row('b'), row('c'), row('d')]
    rows.forEach(r => p.slot(r.key))
    p.G.sync(rows)
    expect(p.live()).toEqual(['a', 'b', 'c'])
    expect(p.G.animating()).toBe(true)
    for (const key of ['wait', 'done', 'd']) expect(p.slots.get(key)?.querySelector('svg')).not.toBeNull()
    p.G.sync(rows.map(r => row(r.key, 'wait')))
    expect(p.live()).toEqual([])
    expect(p.G.animating()).toBe(false)
  })

  it('pauses on hidden pages, Reduce Motion and a panel outside the observer', () => {
    const p = page(); p.G.mount(p.panel); p.slot('a'); p.G.sync([row('a')])
    expect(p.live()).toEqual(['a'])
    p.setHidden(true); expect(p.live()).toEqual([]); expect(p.G.animating()).toBe(false)
    p.setHidden(false); expect(p.live()).toEqual(['a'])
    p.setReduced(true); expect(p.live()).toEqual([]); expect(p.G.animating()).toBe(false)
    p.setReduced(false); expect(p.live()).toEqual(['a'])
    const slot = p.slots.get('a')!
    slot.top = 720
    p.notifyIntersection(p.panel); expect(p.live()).toEqual([]); expect(p.G.animating()).toBe(false)
    slot.top = 300
    p.notifyIntersection(p.panel); expect(p.live()).toEqual(['a'])
  })

  it('without an observer, filters by viewport and scrolling ancestor bounds', () => {
    const p = page({ noIO: true })
    const clipper = p.panel.appendChild(new TestElement('div', 255, 400))
    clipper.overflow = 'auto'
    p.G.mount(p.panel)
    const clipped = p.slot('a', 210, clipper)
    p.slot('b', 710)
    p.G.sync([row('a'), row('b')]); expect(p.live()).toEqual([]); expect(p.G.animating()).toBe(false)
    clipped.top = 300; p.G.wake()
    expect(p.live()).toEqual(['a']); expect(p.G.animating()).toBe(true)
    p.G.unmount(); expect(p.live()).toEqual([]); expect(p.G.animating()).toBe(false)
  })

  it('ships the companion dimensions, stagger, loop and reduced-motion override', () => {
    expect(CSS).toMatch(/rg-[^{]+\{[^}]*width:\s*17px;[^}]*height:\s*19px/)
    expect(CSS).toMatch(/rg-live[^{]+circle[^{}]*\{[^}]*1\.8s ease-in-out infinite/)
    expect(CSS).toMatch(/rg-live[^{]+path[^{}]*\{[^}]*1\.8s ease-in-out infinite/)
    expect(CSS).toMatch(/circle:nth-of-type\(7\)[^{}]*\{[^}]*\.72s/)
    expect(CSS).toMatch(/prefers-reduced-motion:\s*reduce[^{}]*\{[^}]*rg-[^}]*animation:\s*none/s)
  })
})

describe('run-glass: shipped', () => {
  it('the server serves the script, hashed, and the page names it in the lazy list (so its reference is stamped)', () => {
    const table = buildWebAssetTable(HERE)
    expect(table.get('/run-glass.js')!.type).toMatch(/javascript/)
    expect(table.get('/index.html')!.body.toString('utf8')).toContain('"runGlass": "/control/run-glass.js?v=' + table.get('/run-glass.js')!.hash + '"')
    expect(table.has('/run-glass.css')).toBe(false)   // folded into app.css
  })
  it('the pack manifest (integrity mode) lists the script', () => {
    const files = manifestFor(HERE).files as Record<string, string>
    expect(files['/run-glass.js']).toBe(createHash('sha256').update(readFileSync(join(HERE, 'run-glass.js'))).digest('hex'))
  })
})
