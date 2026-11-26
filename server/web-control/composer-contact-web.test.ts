import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { describe, it, expect } from 'vitest'

// Real handler with passive events, as on a touch browser that never exposes CSS :active during a hold.
const js = readFileSync(new URL('./app.js', import.meta.url), 'utf8')
const start = js.indexOf('  (function composerPressFeedback()')
const contact = js.slice(start, js.indexOf('  })();', start) + '  })();'.length)

function fixture() {
  type Handler = (event: Record<string, unknown>) => void
  const events = new Map<string, Handler>()
  const listen = (type: string, fn: Handler, options?: AddEventListenerOptions) => {
    if (type.startsWith('pointer') || type === 'scroll') expect(options?.passive).toBe(true)
    events.set(type, fn)
  }
  const attributes = new Set<string>()
  let hit = true
  const control = {
    closest: () => true, matches: () => true, contains: () => hit,
    setAttribute: (key: string) => attributes.add(key),
    removeAttribute: (key: string) => attributes.delete(key),
  }
  const document = { hidden: false, addEventListener: listen, elementFromPoint: () => null }
  runInNewContext(contact, { document, window: { addEventListener: listen } })
  const fire = (type: string, fields: Record<string, unknown> = {}) => events.get(type)!({
    pointerId: 1, pointerType: 'touch', isPrimary: true, button: 0,
    clientX: 10, clientY: 10, target: { closest: () => control }, ...fields,
  })
  return { fire, held: () => attributes.has('data-contact'), moveOutside: () => { hit = false }, document, control }
}

describe('composer touch feedback', () => {
  it('paints on contact without a click and releases only for the same pointer', () => {
    const f = fixture()
    f.fire('pointerdown')
    expect(f.held()).toBe(true)
    f.fire('pointerup', { pointerId: 2 })
    f.fire('pointermove', { clientX: 12 })
    expect(f.held()).toBe(true)
    f.fire('pointerup')
    expect(f.held()).toBe(false)
  })
  it.each(['pointercancel', 'lostpointercapture', 'scroll', 'blur', 'pagehide', 'visibilitychange'])('clears on %s', event => {
    const f = fixture()
    f.fire('pointerdown')
    expect(f.held()).toBe(true)
    f.document.hidden = true
    f.fire(event)
    expect(f.held()).toBe(false)
  })
  it('clears for finger travel or leaving the control', () => {
    const f = fixture()
    f.fire('pointerdown')
    f.fire('pointermove', { clientY: 21 })
    expect(f.held()).toBe(false)
    f.fire('pointerdown')
    f.moveOutside()
    f.fire('pointermove', { clientY: 11 })
    expect(f.held()).toBe(false)
  })
  it('leaves mouse, secondary contacts, unrelated forms and disabled controls alone', () => {
    const f = fixture()
    for (const fields of [{ pointerType: 'mouse' }, { button: 2 }, { isPrimary: false }]) {
      f.fire('pointerdown', fields)
      expect(f.held()).toBe(false)
    }
    f.control.closest = () => false
    f.fire('pointerdown')
    expect(f.held()).toBe(false)
    f.control.closest = () => true
    f.control.matches = () => false
    f.fire('pointerdown')
    expect(f.held()).toBe(false)
  })
})
