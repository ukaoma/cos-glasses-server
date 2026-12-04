/**
 * Anand slide 9 (2026-12-04, Miles on the Dec 2 call: "That's smarter. I agree."): Settings showed Codex as
 * "unresolved (not_found)", the server's own status text. Each AI the server can run (Claude Code, Codex, Cursor and
 * Ollama, from GET /api/health) now says what is wrong and what to do, once, in plain words; a working one shows its
 * version. Every state lib/health-static-probes.ts can send is listed here, and no raw status reaches the page.
 * Setting an AI up happens in COS Control on the Mac, so the line names the place and no button is drawn.
 * Runs the real panes/settings.js in a vm with a fake COSWeb.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const SRC = readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'panes', 'settings.js'), 'utf8')
const flush = async () => { for (let i = 0; i < 8; i++) await new Promise(r => setTimeout(r, 0)) }

async function settingsWith(health: Record<string, unknown>) {
  const pane: any = { innerHTML: '', addEventListener: () => {}, querySelectorAll: () => [], querySelector: () => null, classList: { contains: () => false, toggle() {}, add() {}, remove() {} } }
  let defn: any = null
  const answers: Record<string, unknown> = { '/api/health': { status: 'ok', server_version: '7.0.122', uptime_seconds: 1200, ...health }, '/api/domains': { domains: [] } }
  const W: any = {
    $: (id: string) => (id === 'pane-settings' ? pane : null), esc: (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    md: (s: unknown) => String(s), state: { serverName: 'Mac' }, skeletonRows: () => '', toast() {}, copyText: () => Promise.resolve(), parseRoute: () => ({ pane: 'settings', args: [] }),
    go() {}, setCrumb() {}, armTap: () => true, petPrefs: () => ({}), setPetPrefs() {}, resetTodayBrief() {}, clock: () => '4:00 PM',
    registerPane: (_n: string, d: any) => { defn = d },
    api: (path: string) => { const key = path.split('?')[0]!; return key in answers ? Promise.resolve(answers[key]) : Promise.reject(Object.assign(new Error('404'), { status: 404 })) },
  }
  const ctx = vm.createContext({ window: { COSWeb: W }, document: { activeElement: null, getElementById: () => null }, console, Promise, Number, String, isFinite, Date, Array, Object, JSON, Math, setTimeout, clearTimeout })
  vm.runInContext(SRC, ctx)
  defn.load([]); await flush()
  const html: string = pane.innerHTML
  const server = html.slice(html.indexOf('<h3 class="cx-set-title">Server</h3>'))
  /** The row for one AI: its name, the line under it and the value at the right. */
  const rowOf = (name: string) => {
    const m = new RegExp('<div class="cx-set-row"><div class="cx-set-text"><span class="cx-set-name">' + name + '</span>(?:<span class="cx-set-desc">([^<]*)</span>)?</div>(?:<span class="cx-set-value">([^<]*)</span>)?</div>').exec(server)
    return m ? { line: (m[1] ?? '').replace(/&#39;/g, "'"), value: m[2] ?? '' } : null
  }
  return { server, rowOf }
}
const SET_UP = 'Set it up in COS Control on your Mac, under AI and accounts.'

describe('slide 9: every AI says what is wrong and what to do, once', () => {
  it('the slide: Codex not found reads "Codex isn’t installed on this Mac" with where to set it up, and no code', async () => {
    const h = await settingsWith({ claude: '2.1.276 (Claude Code)', codex: 'unresolved (not_found)', features: { claude: true, codex: false } })
    expect(h.rowOf('Codex')).toEqual({ line: 'Codex isn’t installed on this Mac. ' + SET_UP, value: '' })
    expect(h.rowOf('Claude Code')).toEqual({ line: '', value: '2.1.276' })
    expect(h.server).not.toMatch(/unresolved|not_found|\(Claude Code\)/)
    expect(h.server, 'no Set up button: this page cannot set an AI up').not.toMatch(/<button[^>]*>\s*Set up/)
  })
  it('every state Claude Code and Codex can send', async () => {
    for (const [key, name] of [['claude', 'Claude Code'], ['codex', 'Codex']] as const) {
      const one = async (raw: string) => (await settingsWith({ [key]: raw })).rowOf(name)
      expect(await one(key === 'claude' ? '2.1.276 (Claude Code)' : 'codex-cli 0.158.0-alpha.2.1')).toEqual({ line: '', value: key === 'claude' ? '2.1.276' : '0.158.0-alpha.2.1' })
      expect(await one('available')).toEqual({ line: '', value: 'Installed' })
      expect(await one('unresolved (not_found)')).toEqual({ line: name + ' isn’t installed on this Mac. ' + SET_UP, value: '' })
      expect(await one('unresolved (env_override_unusable)')).toEqual({ line: 'The ' + name + ' path set for COS on your Mac doesn’t run. Fix or remove it, then restart COS from the COS Control menu.', value: '' })
      expect(await one('unresolved (unknown_provider)')).toEqual({ line: 'This COS server doesn’t know how to run ' + name + '. Update COS from COS Control on your Mac.', value: '' })
      expect(await one('unresolved (something_new)')).toEqual({ line: 'COS couldn’t find ' + name + ' on this Mac. ' + SET_UP, value: '' })
      expect(await one('error')).toEqual({ line: name + ' is on this Mac but didn’t answer when COS checked. If this stays, update it in COS Control on your Mac, under AI and accounts.', value: '' })
      expect(await one('a reply COS does not know')).toEqual({ line: 'COS couldn’t read the status of ' + name + '. Refresh, or check it in COS Control on your Mac, under AI and accounts.', value: '' })
    }
  })
  it('every state Cursor can send (optional: never set up is no row)', async () => {
    const one = async (raw: string) => (await settingsWith({ cursor: raw })).rowOf('Cursor')
    expect(await one('2026.11.20-8f3a1c2')).toEqual({ line: '', value: '2026.11.20-8f3a1c2' })
    expect(await one('available')).toEqual({ line: '', value: 'Installed' })
    expect(await one('2026.11.20-8f3a1c2 (models unresolved)')).toEqual({ line: 'Cursor Agent is installed, but COS couldn’t read its models. Sign in to Cursor in COS Control on your Mac, under AI and accounts.', value: '' })
    expect(await one('available (models unresolved)')).toEqual({ line: 'Cursor Agent is installed, but COS couldn’t read its models. Sign in to Cursor in COS Control on your Mac, under AI and accounts.', value: '' })
    // Lead QA 2026-12-04: a bare 'error' is a row only when Cursor's models were listed on this Mac at least once
    // (health cursor_models.source 'cli' or 'disk-cache'); never set up, it is no row, like Ollama.
    const SET_UP_FAILING = { line: 'COS couldn’t find or start Cursor Agent on this Mac. Check it in COS Control on your Mac, under AI and accounts.', value: '' }
    const withModels = async (raw: string, source?: string) => (await settingsWith({ cursor: raw, ...(source ? { cursor_models: { source, refreshedAt: '2026-12-04T06:00:00.000Z', options: [] } } : {}) })).rowOf('Cursor')
    expect(await withModels('error', 'cli'), 'set up (models listed now), failing').toEqual(SET_UP_FAILING)
    expect(await withModels('error', 'disk-cache'), 'set up before (cached model list), failing now').toEqual(SET_UP_FAILING)
    expect(await withModels('error', 'unavailable'), 'never set up: no row').toBe(null)
    expect(await one('error'), 'an older server without cursor_models: no row').toBe(null)
    expect(await withModels('2026.11.20-8f3a1c2', 'unavailable'), 'a version always shows').toEqual({ line: '', value: '2026.11.20-8f3a1c2' })
    expect(await withModels('available (models unresolved)', 'unavailable'), 'installed: models unresolved always shows').toEqual({ line: 'Cursor Agent is installed, but COS couldn’t read its models. Sign in to Cursor in COS Control on your Mac, under AI and accounts.', value: '' })
  })
  it('every state Ollama can send (it is optional: not there or not checked yet is no row at all)', async () => {
    const one = async (raw: string, ready?: boolean) => (await settingsWith({ ollama: raw, ...(ready === undefined ? {} : { features: { ollama: ready } }) })).rowOf('Ollama')
    expect(await one('qwen3:8b', true)).toEqual({ line: '', value: 'qwen3:8b' })
    expect(await one('available', true)).toEqual({ line: '', value: 'Ready' })
    expect(await one('qwen3:8b'), 'an older server without features: a model name reads as ready').toEqual({ line: '', value: 'qwen3:8b' })
    expect(await one('unprobed', false), 'not checked yet: no row').toBe(null)
    expect(await one('no models pulled', false)).toEqual({ line: 'Ollama is running with no model. Download one in the Ollama app on your Mac.', value: '' })
    expect(await one('ollama /api/tags HTTP 500', false)).toEqual({ line: 'Ollama answered with an error. Restart the Ollama app on your Mac.', value: '' })
    expect(await one('ollama probe timed out', false)).toEqual({ line: 'Ollama didn’t answer in time. Restart the Ollama app on your Mac.', value: '' })
    expect(await one('COS_OLLAMA_HOST must be loopback (127.0.0.1, localhost, ::1)', false)).toEqual({ line: 'The Ollama address set for COS on your Mac isn’t allowed: it has to be this Mac. Fix it, then restart COS from the COS Control menu.', value: '' })
    for (const raw of ['fetch failed', 'connect ECONNREFUSED 127.0.0.1:11434', 'ollama unreachable', 'unavailable', 'error']) {
      expect(await one(raw, false), raw + ': not there, no row').toBe(null)
    }
  })
  it('no AI row for a provider the server did not report, and never a raw status, whatever it sends', async () => {
    const h = await settingsWith({ claude: '2.1.276 (Claude Code)' })
    expect(h.rowOf('Codex')).toBe(null); expect(h.rowOf('Cursor')).toBe(null); expect(h.rowOf('Ollama')).toBe(null)
    const raw = ['unresolved (not_found)', 'unresolved (env_override_unusable)', 'unresolved (unknown_provider)', 'error', '2026.1 (models unresolved)', 'ECONNREFUSED', 'no models pulled', 'unprobed', 'COS_OLLAMA_HOST is not a valid URL']
    for (const r of raw) {
      const all = await settingsWith({ claude: r, codex: r, cursor: r, ollama: r, features: { claude: false, codex: false, cursor: false, ollama: false }, cursor_models: { source: 'disk-cache', options: [] } })
      const values = [...all.server.matchAll(/<span class="cx-set-(?:value|desc)">([^<]*)<\/span>/g)].map(m => m[1])
      for (const v of values) expect(v, r).not.toMatch(/unresolved|not_found|env_override|unknown_provider|models unresolved|ECONNREFUSED|unprobed|no models pulled|COS_OLLAMA_HOST|^error$/)
      // The reviewer's copy note: contractions throughout, as the slide's "isn't installed".
      for (const v of values) expect(v, r).not.toMatch(/\b(?:does|did|could|is) not\b/)
    }
  })
})
