/**
 * Anand slide 17 (2026-12-04 priority fixes): serif only for the page title; section headings one size, semibold sans.
 * Work's section headings ("All work", Your move, Sort, ...) were 22 px serif like the page title, Memories' were 15 px grey
 * (and "Learned", with no count beside it, drew at 13 px), Settings' 14 px. The one section size is 600 15px sans in ink.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(HERE, p), 'utf8')
const rule = (css: string, sel: string) => {
  const m = new RegExp('^' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ' \\{([^}]*)\\}', 'm').exec(css)
  if (!m) throw new Error('rule moved: ' + sel)
  return m[1]
}
const SECTION = 'font: 600 15px/1.2 var(--body);'

describe('section headings are one size (slide 17)', () => {
  it('Work, Settings and Dictation, Memories and the Ask sheet share 600 15px sans', () => {
    expect(rule(read('panes/work.css'), '.wk-h2')).toContain(SECTION)
    expect(rule(read('control.css'), '.cx-col-title')).toContain(SECTION)
    expect(rule(read('app.css'), '.group-title')).toContain(SECTION)
  })
  it('no section heading is serif; the page title is (the header, control.css .cx-title)', () => {
    expect(rule(read('panes/work.css'), '.wk-h2')).not.toContain('var(--display)')
    expect(rule(read('control.css'), '.cx-col-title')).not.toContain('var(--display)')
    expect(rule(read('control.css'), '.cx-title')).toContain('var(--display)')
  })
  it('Memories’ headings are ink, and only a count beside one is smaller', () => {
    const css = read('panes/memories.css')
    expect(rule(css, '.mm-group')).toContain('color: var(--ink);')
    expect(css).toContain('.mm-group span:last-child:not(:first-child) { font-weight: 500; font-size: 13px; color: var(--sub); }')
    expect(css).not.toMatch(/^\.mm-group span:last-child \{/m)
  })
})
