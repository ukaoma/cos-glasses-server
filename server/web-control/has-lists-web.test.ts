/**
 * The second review (2026-12-04): a browser without :has() drops a whole selector list that holds one, so a list that
 * mixes a :has() selector with plain ones loses the plain ones too (the bar's 18 px top padding, the page width, the clip's
 * focus ring). No list in the web CSS mixes them; a list whose every selector needs :has() is fine. One mixed list predates
 * this release (cos-chat.css, html.kb-rr .cc-reply-dock) and is named here, so any new one fails.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const FILES = [...readdirSync(HERE).filter(f => f.endsWith('.css')), ...readdirSync(join(HERE, 'panes')).filter(f => f.endsWith('.css')).map(f => 'panes/' + f)]
const BEFORE = ['html.kb-rr .cc-reply-dock, .cc-reply-dock:has(.cc-vv-lost)']
function lists(css: string): string[] {
  const out: string[] = []
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{};]+)\{/g)) {
    const sel = m[1]!.trim()
    if (sel.startsWith('@') || !sel.includes(':has(')) continue
    let depth = 0, cur = ''; const parts: string[] = []
    for (const ch of sel) { if (ch === '(') depth++; if (ch === ')') depth--; if (ch === ',' && depth === 0) { parts.push(cur.trim()); cur = '' } else cur += ch }
    parts.push(cur.trim())
    if (parts.length > 1 && parts.some(p => !p.includes(':has('))) out.push(parts.join(', '))
  }
  return out
}

describe('no selector list mixes :has() with selectors that do not need it', () => {
  it('every web stylesheet', () => {
    const mixed = FILES.flatMap(f => lists(readFileSync(join(HERE, f), 'utf8')).map(s => f + ': ' + s))
    expect(mixed).toEqual(BEFORE.map(s => 'panes/cos-chat.css: ' + s))
  })
})
