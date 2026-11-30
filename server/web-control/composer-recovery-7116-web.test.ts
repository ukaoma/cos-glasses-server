import { readFileSync } from 'node:fs'
import { expect, it, vi } from 'vitest'

const source = (name: string) => readFileSync(new URL(name, import.meta.url), 'utf8')
const app = source('./app.js'), chat = source('./panes/cos-chat.js'), today = source('./panes/today-actions.js')
const between = (s: string, a: string, b: string) => {
  const i = s.indexOf(a), j = s.indexOf(b, i + a.length)
  if (i < 0 || j < 0) throw new Error('Missing production code boundary ' + a)
  return s.slice(i, j)
}

it('restores the base and boots once when a reload receives no popstate', () => {
  const src = between(app, '    var top = history.state', '\n    route();')
  const history = { state: { cosImageDialog: 1, cosNav: { pos: 3 } }, back: vi.fn(), replaceState(next: any) { this.state = next } }
  const window = { addEventListener: vi.fn(), removeEventListener: vi.fn() }
  const route = vi.fn(), live = vi.fn(), restore = vi.fn(), timers: Array<() => void> = []
  new Function('history', 'window', 'route', 'liveStart', 'restoreHeld', 'setTimeout', 'clearTimeout', 'prefetchPanes', src)(
    history, window, route, live, restore, (fn: () => void) => { timers.push(fn); return timers.length }, vi.fn(), vi.fn())
  expect(route).not.toHaveBeenCalled()
  timers[0]!()
  window.addEventListener.mock.calls[0]![1]()
  expect(history.state).toEqual({ cosNav: { pos: 3 } })
  for (const fn of [route, live, restore]) expect(fn).toHaveBeenCalledTimes(1)
})

it('syncs the reply-ready icon to its own submit button at creation', () => {
  const button = {}, sync = vi.fn()
  const form = { setAttribute: vi.fn(), querySelector: (s: string) => s === '[data-rr-send]' ? button : null }
  const make = new Function('document', 'W', 'C', 'rrSafeKey', 'esc', 'rrTitle', 'RR_WHO', 'RR_PLACEHOLDER', 'RR_SEND',
    between(chat, '  function rrAnswerNode(', '  function rrAnswerPaint(') + '\nreturn rrAnswerNode;')(
    { createElement: () => form }, { sendActSync: sync }, { ansDraft: {} }, String, String, () => 'Test', { codex: 'Codex' }, '', 'Send')
  expect(make({ key: 'draft', id: '123', provider: 'codex' })).toBe(form)
  expect(sync).toHaveBeenCalledWith(button)
})

it('labels plain Today delivery from the session state through upload and idle transitions', () => {
  const send = { disabled: false, textContent: '' }, O: any = { r: { live: { working: true } } }
  const busy = new Function(between(app, '  function sessionDeliveryBusy(', '  function phoneBusyWhy(') + '\nreturn sessionDeliveryBusy')()
  let files = 'none'
  const paint = new Function('$', 'O', 'K', 'filesState', 'filesBox',
    between(today, '  function paintSendButton()', '  function addFiles(') + '\nreturn paintSendButton')(
    () => send, O, { deliveryBusy: busy }, () => files, () => ({}))
  paint(); expect(send.textContent).toBe('Queue message')
  files = 'waiting'; paint(); expect([send.textContent, send.disabled]).toEqual(['Uploading', true])
  files = 'none'; O.r.live.working = false; paint(); expect([send.textContent, send.disabled]).toEqual(['Send', false])
  O.r.gate = { busy: true }; paint(); expect(send.textContent).toBe('Queue message')
})

it('lays out the Work composer as a row with a usable field at folded widths', () => {
  const css = source('./panes/composer.css')
  expect(between(css, ':is(form, div).cmp-shell {', ':focus-within')).toContain('flex-direction: row')
  expect(between(css, '.cmp-field {', '.cmp-field:focus-visible')).toContain('min-width: min(160px, 100%)')
})
