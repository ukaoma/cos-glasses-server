import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

const app = readFileSync(new URL('./app.js', import.meta.url), 'utf8')
const listener = app.slice(app.indexOf('  function wireViewportResume()'), app.indexOf('  (function lrListen()'))
const original = 'width=device-width, initial-scale=1, viewport-fit=cover, maximum-scale=1'

function setup(userAgent = 'iPhone', standalone = true) {
  vi.useFakeTimers()
  const shell = { top: 0, getBoundingClientRect() { return { top: this.top } } }
  const doc = Object.assign(new EventTarget(), { hidden: false, activeElement: { tagName: 'BODY' }, documentElement: { clientWidth: 1119, clientHeight: 787, getBoundingClientRect() {} }, querySelector: (s: string) => s === '.app-shell' ? shell : meta })
  const vv = { width: 1119, height: 787, offsetTop: 0, offsetLeft: 0, scale: 0.85 }
  const win = Object.assign(new EventTarget(), { navigator: { standalone }, scrollY: 0, scrollX: 0, scrollTo: vi.fn(), innerWidth: 1119, innerHeight: 787, visualViewport: vv, screen: { width: 466, height: 678, orientation: { type: 'landscape-secondary' } }, CosShortScreen: (): boolean => true, cancelAnimationFrame: vi.fn() })
  if (userAgent === 'iPad') { win.screen.width = 1024; win.screen.height = 1366; win.CosShortScreen = () => false }
  const changes: string[] = []
  const meta = { content: original, getAttribute() { return this.content }, setAttribute(_: string, value: string) { this.content = value; changes.push(value) } }
  const state = { large: 787, typing: false, modal: '', frame: 15 }
  const fit = vi.fn(), apply = vi.fn(), report = vi.fn()
  new Function('document','window','navigator','uaClass','lrMatch','vpTyping','modalLayer','VV_MIN_PX','lrProbe','layoutCrumb','lrPane','lrFit','lrApply','railSync','LR',
    listener + '\nwireViewportResume();')(doc, win, { userAgent, standalone }, () => ({ os: 'ios' }), () => false, () => state.typing, () => state.modal, 80,
    (s: string) => s.includes('lvh') ? state.large : 0, report, () => 'sessions', fit, apply, () => {}, state)
  function visible(v: boolean) { doc.hidden = !v; doc.dispatchEvent(new Event('visibilitychange')) }
  function height(n: number) { vv.height = win.innerHeight = doc.documentElement.clientHeight = n }
  function resume() { visible(false); height(691); visible(true) }
  return { state, win, doc, vv, meta, shell, resume, visible, height, changes, fit, apply, report }
}
afterEach(() => vi.useRealTimers())

describe('standalone viewport after foreground', () => {
  it('refreshes pending frame on visibility alone; asks once for fit only when the same full size is still reported in lvh', () => {
    const x = setup()
    x.resume()
    expect(x.apply).toHaveBeenCalledTimes(1)
    expect(x.win.cancelAnimationFrame).toHaveBeenCalledWith(15)
    vi.advanceTimersByTime(461)
    expect(x.changes).toEqual([original.replace('cover','contain')])
    vi.runAllTimers()
    expect(x.changes[1]).toBe(original)
    x.visible(true)
    vi.runAllTimers()
    expect(x.changes).toHaveLength(2)
  })
  it('handles the measured unfolded Duo with desktop-class UA', () => {
    const x = setup('Macintosh'); x.resume(); vi.runAllTimers()
    expect(x.changes).toEqual([original.replace('cover','contain'), original])
  })
  it('handles repeated folded-to-unfolded returns with the recorded negative height and subpixel offset', () => {
    const x = setup('Macintosh')
    for (let i = 0; i < 4; i++) {
      x.win.innerWidth = x.doc.documentElement.clientWidth = x.vv.width = 548
      x.height(797)
      x.visible(false)
      x.win.innerWidth = 1118
      x.doc.documentElement.clientWidth = 1119
      x.vv.width = 1117.8
      x.win.innerHeight = 690
      x.doc.documentElement.clientHeight = x.state.large = 691
      x.vv.height = -96.37
      x.vv.offsetTop = .39
      x.visible(true)
      vi.advanceTimersByTime(200)
      if (i % 2) x.vv.height = 690
      vi.runAllTimers()
      expect(x.changes).toHaveLength(2 * (i + 1))
      expect(x.meta.content).toBe(original)
    }
  })
  function foldedToShort(x: ReturnType<typeof setup>) {
    x.win.innerWidth = x.doc.documentElement.clientWidth = x.vv.width = 548
    x.win.screen.orientation.type = 'portrait-primary'
    x.height(797); x.state.large = 798
    x.visible(false)
    x.win.innerWidth = x.doc.documentElement.clientWidth = x.vv.width = 1119
    x.win.screen.orientation.type = 'landscape-secondary'
    x.state.large = 787
    x.height(691)
    x.visible(true)
  }
  it.each(['Macintosh','iPhone'])('recognizes the two positive 691px readings after folded use on %s', ua => {
    const x = setup(ua)
    foldedToShort(x)
    vi.advanceTimersByTime(180)
    expect(x.changes).toEqual([])
    vi.runAllTimers()
    expect(x.changes).toEqual([original.replace('cover','contain'), original])
    expect(x.report).toHaveBeenCalledWith('resume-fit', expect.objectContaining({stage:'unfolded-gap', fitH:691, lvh:787}))
    expect(x.report).toHaveBeenCalledWith('resume-fit', expect.objectContaining({stage:'no-height-gain'}))
  })
  it.each(['Macintosh','iPhone'])('recognizes the recorded 787 × 1022 unfolded portrait return on %s', ua => {
    const x = setup(ua)
    x.visible(false)  // last healthy baseline was landscape
    x.win.innerWidth = x.doc.documentElement.clientWidth = x.vv.width = 787
    x.win.screen.orientation.type = 'portrait-secondary'
    x.win.CosShortScreen = () => false
    x.height(1022); x.state.large = 1119
    x.visible(true)
    vi.runAllTimers()
    expect(x.changes).toEqual([original.replace('cover','contain'), original])
    expect(x.report).toHaveBeenCalledWith('resume-fit', expect.objectContaining({stage:'unfolded-gap', fitH:1022, lvh:1119}))
  })
  it.each(['orientationchange','resize'])('recovers on foreground posture change via %s alone', event => {
    const x = setup()
    x.win.innerWidth = x.doc.documentElement.clientWidth = x.vv.width = 787
    x.win.screen.orientation.type = 'portrait-secondary'
    x.win.CosShortScreen = () => false
    x.height(1022); x.state.large = 1119
    x.win.dispatchEvent(new Event(event))
    vi.runAllTimers()
    expect(x.changes).toEqual([original.replace('cover','contain'), original])
  })
  it.each(['captured','typing','positive-scroll','in-flight','offset-disagrees','tap','shell-aligned'])(
    'restores only a matching negative document origin (%s)', kind => {
      const x = setup()
      x.resume()
      vi.advanceTimersByTime(600)
      x.height(787); x.vv.height = 0; x.vv.offsetTop = -96.48
      x.win.scrollY = -96; x.shell.top = 96
      if (kind === 'typing') x.state.typing = true
      if (kind === 'positive-scroll') x.win.scrollY = 24
      if (kind === 'in-flight') x.height(700)
      if (kind === 'offset-disagrees') x.vv.offsetTop = 2
      if (kind === 'tap') x.doc.dispatchEvent(new Event('pointerdown'))
      if (kind === 'shell-aligned') x.shell.top = 0
      x.win.scrollTo.mockImplementation(() => { x.win.scrollY = 0; x.shell.top = 0 })
      vi.runAllTimers()
      expect(x.win.scrollTo).toHaveBeenCalledTimes(kind === 'captured' ? 1 : 0)
      if (kind === 'captured') expect(x.report).toHaveBeenCalledWith('resume-fit', expect.objectContaining({stage:'origin-aligned'}))
    })
  it.each(['fits-screen','large-gap','recovered','keyboard','pinch'])('leaves a positive reading alone for %s', kind => {
    const x = setup()
    foldedToShort(x)
    if (kind === 'fits-screen') x.win.screen.width = 1080
    if (kind === 'large-gap') x.height(460)
    if (kind === 'keyboard') x.state.typing = true
    if (kind === 'pinch') x.vv.scale = 1.2
    vi.advanceTimersByTime(200)
    if (kind === 'recovered') x.height(787)
    vi.runAllTimers(); expect(x.changes).toEqual([])
  })
  it.each([true,false])('reports the actual height after a repair, recovered=%s', recovered => {
    const x = setup()
    x.resume()
    x.vv.height = -96.37
    vi.advanceTimersByTime(600)
    if (recovered) x.height(787)
    vi.runAllTimers()
    expect(x.report).toHaveBeenCalledWith('resume-fit', expect.objectContaining({
      stage: recovered ? 'regained-height' : 'no-height-gain', fitH: recovered ? 787 : 691
    }))
  })
  it('can recover after transient posture metrics prevented the first sample', () => {
    const x = setup()
    x.resume()
    x.vv.width = 548
    vi.advanceTimersByTime(201)
    x.vv.width = 1119
    x.vv.height = -96.37
    vi.runAllTimers()
    expect(x.changes).toEqual([original.replace('cover', 'contain'), original])
  })
  it.each(['portrait','sentinel','zero','pinch','typing','modal','height-changed','width-mismatch','already-recovered'])(
    'ignores invalid viewport readings for %s', kind => {
      const x = setup()
      x.resume()
      x.state.large = 691
      x.vv.height = -96.37
      if (kind === 'portrait') x.vv.width = x.win.innerWidth = x.doc.documentElement.clientWidth = 548
      if (kind === 'sentinel') x.vv.height = -33554432
      if (kind === 'zero') x.vv.height = 0
      if (kind === 'pinch') x.vv.scale = 1.5
      if (kind === 'typing') x.state.typing = true
      if (kind === 'modal') x.state.modal = 'media'
      if (kind === 'width-mismatch') x.vv.width = 548
      vi.advanceTimersByTime(200)
      if (kind === 'already-recovered') x.height(787)
      if (kind === 'height-changed') { x.height(750); x.vv.height = 750 }
      vi.runAllTimers()
      expect(x.changes).toEqual([])
    })
  it('does not renegotiate a desktop-class touch window that fits its reported small screen', () => {
    const x = setup('Macintosh'); x.win.screen.width = 960; x.win.screen.height = 748
    x.resume(); vi.runAllTimers(); expect(x.changes).toEqual([])
  })
  it.each(['touchstart','focusin','keydown','pagehide','orientationchange'])('restores the exact policy when interrupted by %s', event => {
    const x = setup()
    x.resume(); vi.advanceTimersByTime(461)
    const target = ['pagehide','orientationchange'].includes(event) ? x.win : x.doc
    target.dispatchEvent(new Event(event)); expect(x.meta.content).toBe(original)
    vi.runAllTimers(); expect(x.changes).toHaveLength(2)
  })
  it.each(['input','iframe','pinch','modal','touch','posture','split-screen','iPad','browser-tab','settled-early','already-short','partial-sample'])('preserves the viewport for %s', kind => {
    const x = setup(kind === 'iPad' ? 'iPad' : 'iPhone', kind !== 'browser-tab')
    x.visible(false)
    x.height(kind === 'already-short' ? 787 : 691)
    if (kind === 'input') x.state.typing = true
    if (kind === 'iframe') x.doc.activeElement.tagName = 'IFRAME'
    if (kind === 'pinch') x.vv.scale = 1.6
    if (kind === 'modal') x.state.modal = 'media'
    if (kind === 'posture') x.win.screen.orientation.type = 'landscape-primary'
    if (kind === 'split-screen') x.state.large = 691
    if (kind === 'partial-sample') x.vv.offsetTop = 96
    x.visible(true); vi.advanceTimersByTime(180)
    if (kind === 'touch') x.doc.dispatchEvent(new Event('pointerdown'))
    if (kind === 'settled-early') x.height(787)
    vi.runAllTimers(); expect(x.changes).toEqual([])
  })
})
