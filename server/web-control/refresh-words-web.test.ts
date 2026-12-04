/**
 * QA review (2026-12-04): on the phone and the folded Duo the Refresh icon is not drawn (the page is pulled), yet many
 * lines told the person to "Refresh". One helper (app.js refreshHintWords, W.refreshHintWords) gives this device's words: where
 * the pull applies "Pull down to refresh" and its sentence forms, elsewhere the header's Refresh, as before. The routed
 * lines read it each time they are drawn. Today also says once, quietly, under its header, that the page pulls, until the
 * first pull on this device. The helper and the cue run sliced from app.js; three routed lines run sliced from their panes.
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const read = (p: string) => readFileSync(join(HERE, p), 'utf8')
const APP = read('app.js'), INDEX = read('index.html')
function slice(src: string, from: string, to: string) {
  const a = src.indexOf(from), b = src.indexOf(to, a + from.length)
  if (a < 0 || b < 0) throw new Error('marker moved: ' + (a < 0 ? from : to))
  return src.slice(a, b)
}
const PULL_SRC = slice(APP, '  // ── Anand slides 18 and 19: Refresh is one way, in one place ──', '  // Every pane module is a plain script after this one')
const PULL_MQ = /var PULL_MQ = '([^']+)'/.exec(APP)![1]!

function app(pulls: boolean, store: Record<string, string> = {}) {
  const cue = { hidden: true }
  const win: any = { matchMedia: (q: string) => ({ matches: q === PULL_MQ ? pulls : false }), localStorage: { getItem: (k: string) => store[k] ?? null, setItem: (k: string, v: string) => { store[k] = v } },
    COSWeb: {}, addEventListener() {} }
  const api = new Function('window', 'document', '$', 'parseRoute', 'modalLayer', 'setTimeout', 'layoutCrumb', PULL_SRC + '\nreturn { words: refreshHintWords, cueSync: pullCueSync, run: pullRun };')(
    win, { addEventListener() {}, body: { appendChild() {} }, createElement: () => ({ classList: { toggle() {} }, style: {}, setAttribute() {} }) },
    (id: string) => (id === 'today-pull-cue' ? cue : null), () => ({ pane: 'today', args: [] }), () => '', () => 0, () => true)
  return { ...api, cue, store, win }
}

describe('one helper for the Refresh words', () => {
  it('where the page is pulled it says so; elsewhere the header’s Refresh, word for word as before', () => {
    const pull = app(true).words, desk = app(false).words
    expect([pull(), pull('to try again'), pull('for a current forecast'), pull('Work'), pull('in a moment'), pull('', true)])
      .toEqual(['Pull down to refresh', 'Pull down to try again', 'Pull down for a current forecast', 'Pull down to refresh Work', 'Pull down to refresh in a moment', 'pull down to refresh'])
    expect([desk(), desk('to try again'), desk('for a current forecast'), desk('Work'), desk('in a moment'), desk('', true)])
      .toEqual(['Refresh', 'Refresh to try again', 'Refresh for a current forecast', 'Refresh Work', 'Refresh in a moment', 'refresh'])
  })
  it('is handed to the panes, and each routed pane falls back to the same desk words without it', () => {
    expect(app(true).win.COSWeb.refreshHintWords).toBeTypeOf('function')
    for (const f of ['messages', 'settings', 'plan-ruler', 'speakers', 'work', 'today-actions', 'memories']) {
      const src = read('panes/' + f + '.js'), line = /\n(  function rw\(rest, mid\) \{[^\n]*\})\n/.exec(src)
      expect(line, f).toBeTruthy()
      const rw = (W: Record<string, unknown>) => new Function('W', line![1] + '\nreturn rw;')(W)
      expect(rw({})('to try again'), f).toBe('Refresh to try again')
      expect(rw({})('', true), f).toBe('refresh')
      expect(rw({ refreshHintWords: (r: string) => 'Pull down ' + r })('to try again'), f).toBe('Pull down to try again')
    }
  })
})

describe('the routed lines change with it (three of them, run from their panes)', () => {
  const PULLW = { refreshHintWords: app(true).words }, DESKW = { refreshHintWords: app(false).words }
  const rwOf = (W: any) => (rest?: string, mid?: boolean) => W.refreshHintWords(rest, mid)
  it('Messages’ archive error, Speakers’ held audio, Memories’ count age', () => {
    const msg = slice(read('panes/messages.js'), '  function archiveBody() {', '\n  }\n') + '\n  }\n'
    const archive = (W: any) => new Function('S', 'esc', 'rw', msg + 'return archiveBody();')({ q: '', daysState: 'error' }, (s: string) => s, rwOf(W))
    expect(archive(PULLW)).toContain('The archive could not be read. Pull down to try again.')
    expect(archive(DESKW)).toContain('The archive could not be read. Refresh to try again.')
    const sp = slice(read('panes/speakers.js'), '  function samplesDetail() {', '\n  }\n') + '\n  }\n'
    const held = (W: any) => new Function('S', 'heldUsable', 'rw', sp + 'return samplesDetail();')({ H: { state: 'ok', extLoadFailed: true } }, () => false, rwOf(W))
    expect([held(PULLW), held(DESKW)]).toEqual(['Held audio could not be read. Pull down to try again.', 'Held audio could not be read. Refresh to try again.'])
    const mm = slice(read('panes/memories.js'), '  function needsAgeLine() {', '\n  }\n') + '\n  }\n'
    const age = (W: any) => new Function('S', 'plural', 'esc', 'rw', mm + 'return needsAgeLine();')({ status: { needsYou: { fresh: false, learning: 'read', ageSeconds: 600 } } }, (n: number, a: string, b: string) => (n === 1 ? a : b), (s: string) => s, rwOf(W))
    expect(age(PULLW)).toContain('Memory count last read 10 minutes ago. Pull down to check again.')
    expect(age(DESKW)).toContain('Memory count last read 10 minutes ago. Refresh to check again.')
  })
  it('no routed line still says Refresh in its own words', () => {
    for (const [f, s] of [['panes/messages.js', 'Refresh to load'], ['panes/messages.js', 'then refresh.'], ['panes/settings.js', 'checked. Refresh to try again'], ['panes/plan-ruler.js', 'Refresh to read'],
      ['panes/plan-ruler.js', 'Refresh for a current forecast'], ['panes/speakers.js', 'Refresh in a moment'], ['panes/work.js', 'Intake. Refresh.'], ['panes/today-actions.js', 'Intake. Refresh.'],
      ['panes/memories.js', 'ago. Refresh to check again'], ['app.js', "Session requested. Refresh the list"]]) expect(read(f), f + ': ' + s).not.toContain(s)
  })
  it('the Sessions start receipt: “Pull down to check its progress.” where the page is pulled, the desk words elsewhere (round two)', () => {
    const fn = (name: string) => { const a = APP.indexOf('  function ' + name + '('); let i = APP.indexOf('{', a), d = 0; for (; i < APP.length; i++) { if (APP[i] === '{') d++; else if (APP[i] === '}' && --d === 0) break } return APP.slice(a, i + 1) }
    const lines = APP.split('\n').filter(l => l.includes("receipt.textContent = 'Session requested. '"))
    expect(lines).toHaveLength(2)
    for (const l of lines) expect(l).toContain("(pullOn() ? 'Pull down to check its progress' : 'Refresh the list to check its progress')")
    const say = (pulls: boolean) => new Function('window', 'PULL_MQ', fn('pullOn') + "\nreturn 'Session requested. ' + (pullOn() ? 'Pull down to check its progress' : 'Refresh the list to check its progress') + '.';")(
      { matchMedia: () => ({ matches: pulls }) }, PULL_MQ)
    expect([say(true), say(false)]).toEqual(['Session requested. Pull down to check its progress.', 'Session requested. Refresh the list to check its progress.'])
  })
})

describe('round two: a Refresh instruction saved into state is put in words when drawn, so a fold after the error changes it', () => {
  const kit = (f: string) => {
    const src = read('panes/' + f + '.js')
    const lines = ['  function rw(', '  function rwLater(', '  function rwNow('].map(m => { const i = src.indexOf(m); expect(i, f + m).toBeGreaterThan(0); return src.slice(i, src.indexOf('\n', i)) })
    let pulls = true
    const W = { refreshHintWords: (rest?: string, mid?: boolean) => { const o = pulls ? (rest && /^(to|for) /.test(rest) ? 'Pull down ' + rest : 'Pull down to refresh' + (rest ? ' ' + rest : '')) : 'Refresh' + (rest ? ' ' + rest : ''); return mid ? o[0]!.toLowerCase() + o.slice(1) : o } }
    const api = new Function('W', lines.join('\n') + '\nreturn { later: rwLater, now: rwNow };')(W)
    return { ...api, src, fold: (p: boolean) => { pulls = p } }
  }
  it('Settings’ phone pings, Usage’s plan read and Work’s board and handoff: saved as a marker, drawn in this device’s words', () => {
    for (const [f, saves, draws] of [
      ['settings', ["PUSH.error = 'Phone pings could not be checked. ' + rwLater('to try again') + '.'", "PUSH.error = 'Delivery has stopped if the device was removed. ' + rwLater("], ['esc(rwNow(PUSH.error))']],
      ['plan-ruler', ["S.error = 'Plan use could not be read. ' + rwLater('to try again') + '.'"], ["esc(rwNow(S.error) || 'Plan use was not read.')", 'esc(rwNow(S.error)) + \' Showing previous readings.', "rwNow(S.error) || 'No plan readings yet.'"]],
      ['work', ["S.boardError = err.message || 'Work board is unavailable. ' + rwLater('before trying again') + '.'", "h.pollStopped = 'Stopped checking: COS on your Mac did not answer. ' + rwLater('to check again') + '.'"], ['esc(rwNow(S.boardError))', 'esc(rwNow(r.pollStopped))']],
    ] as const) {
      const k = kit(f)
      for (const s of saves) expect(k.src, f + ': ' + s).toContain(s)
      for (const s of draws) expect(k.src, f + ': ' + s).toContain(s)
      const saved = 'Plan use could not be read. ' + k.later('to try again') + '.'
      k.fold(true); expect(k.now(saved)).toBe('Plan use could not be read. Pull down to try again.')
      k.fold(false); expect(k.now(saved)).toBe('Plan use could not be read. Refresh to try again.')   // unfolded after the error
      expect(k.now('Plain words, no marker.')).toBe('Plain words, no marker.')
      expect(k.now('')).toBe('')
    }
  })
})

describe('round three: no marker leaves a render function (the three panes’ error states, rendered)', () => {
  it('Settings’ phone pings: a saved marker is drawn in words, on a desk and on a phone, with no control character', () => {
    const src = read('panes/settings.js')
    const helpers = ['  function rw(', '  function rwLater(', '  function rwNow('].map(m => { const i = src.indexOf(m); return src.slice(i, src.indexOf('\n', i)) }).join('\n')
    const body = slice(src, '  function pushBody() {', '\n  }\n') + '\n  }\n'
    for (const [W, words] of [[{}, 'Refresh to check and finish turning off this phone'], [{ refreshHintWords: (r: string) => 'Pull down ' + r }, 'Pull down to check and finish turning off this phone']] as const) {
      const run = new Function('W', 'PUSH', 'pushOn', 'pushLoad', 'pushProblem', 'group', 'row', 'value', 'esc', helpers + '\n' + body + '\nreturn pushBody();')
      const PUSH: any = { known: true, current: null, productionAllowed: true, key: null, busy: false, devices: [], error: '' }
      PUSH.error = 'Delivery has stopped if the device was removed. ' + new Function('W', helpers + '\nreturn rwLater;')(W)('to check and finish turning off this phone') + '.'
      const html = run(W, PUSH, () => true, () => {}, () => '', (t: string, _b: string, r: string) => t + '|' + r, (n: string, d: string, c: string) => n + '|' + d + '|' + (c || ''), (v: string) => v, (s: unknown) => String(s))
      expect(html).toContain('Delivery has stopped if the device was removed. ' + words + '.')
      expect(html).not.toMatch(/[\u0000-\u0008\u000e-\u001f]/)
    }
  })
  it('every place a marker is saved is read through rwNow before it is drawn (work.js, settings.js, plan-ruler.js)', () => {
    // The fields that hold one, and each read of them that draws (esc(...) into HTML): all through rwNow.
    for (const [f, field] of [['panes/work.js', 'pollStopped'], ['panes/work.js', 'boardError'], ['panes/settings.js', 'PUSH.error'], ['panes/plan-ruler.js', 'S.error']] as const) {
      const src = read(f)
      const draws = src.split('\n').filter(l => new RegExp('esc\\([^)]*\\b' + field.replace('.', '\\.') + '\\b').test(l))
      expect(draws.length, f + ' ' + field).toBeGreaterThan(0)
      for (const l of draws) expect(l, f + ': ' + l.trim().slice(0, 90)).toMatch(new RegExp('rwNow\\([a-zA-Z.]*' + field.split('.').pop() + '\\)'))
    }
  })
})

describe('Today’s one-time cue: “Pull down to refresh”, until the first pull on this device', () => {
  it('shows where the page is pulled and nothing has been pulled yet; never on a desk', () => {
    const a = app(true); a.cueSync(); expect(a.cue.hidden).toBe(false)
    const d = app(false); d.cueSync(); expect(d.cue.hidden).toBe(true)
  })
  it('a pull that refreshes puts it away for good on this device; it never shows again', () => {
    const store: Record<string, string> = {}
    const a = app(true, store); a.cueSync(); expect(a.cue.hidden).toBe(false)
    a.run({ click() {}, isConnected: true, disabled: false })
    expect(a.cue.hidden).toBe(true)
    expect(store['cos.pull.learned']).toBe('1')
    const later = app(true, store); later.cueSync(); expect(later.cue.hidden).toBe(true)
  })
  it('a quiet line under Today’s header, hidden until the script says otherwise; boot and a fold set it', () => {
    expect(slice(INDEX, '<section id="pane-today"', 'class="ask-bar"')).toContain('</header>\n            <!-- QA review: shown once on a touch-only screen until the first pull (app.js pullCueSync). -->\n            <p id="today-pull-cue" class="today-pull-cue" hidden>Pull down to refresh</p>')
    expect(read('app.css')).toContain('.today-pull-cue { margin: 10px 2px 0; font-size: 13px; line-height: 1.3; color: var(--sub); }')
    expect(slice(APP, '  function boot() {', '\n  }\n')).toContain("if (typeof pullCueSync === 'function') pullCueSync();")
    expect(PULL_SRC).toContain("if (window.addEventListener) window.addEventListener('resize', pullCueSync);")
  })
})
