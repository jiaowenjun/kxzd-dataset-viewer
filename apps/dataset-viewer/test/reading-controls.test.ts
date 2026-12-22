import { equal } from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { watchReadingControls } from '../src/reading-controls.ts'

function reader(t: TestContext, coarse = true, maxTouchPoints = 0) {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const view = Object.assign(new EventTarget(), {
    navigator: { maxTouchPoints }, Element: class extends EventTarget {},
    matchMedia: () => ({ matches: coarse }),
    innerWidth: 1024, innerHeight: 768, setTimeout, clearTimeout,
  })
  const doc = { defaultView: view, documentElement: new EventTarget(), activeElement: null as Element | null }
  const shell = { ownerDocument: doc, focus() { doc.activeElement = null } } as unknown as HTMLElement
  let visible = true
  const stop = watchReadingControls(shell, show => { visible = show })
  t.after(stop)
  return {
    visible: () => visible, stop, doc,
    tick: (ms: number) => t.mock.timers.tick(ms),
    pointer(type: string, pointerType = 'touch', clientX = 512) {
      view.dispatchEvent(Object.assign(new Event(type), { pointerType, clientX, clientY: 384 }))
    },
  }
}

test('touch readers hide the controls two seconds after opening without a mouse event', t => {
  const r = reader(t)
  r.tick(1999)
  equal(r.visible(), true)
  r.tick(1)
  equal(r.visible(), false)
})

test('a tap brings controls back and the next touch restarts the full delay on release', t => {
  const r = reader(t, false, 5)
  r.tick(2000)
  equal(r.visible(), false)
  r.pointer('pointerdown')
  r.pointer('pointerup')
  equal(r.visible(), true)
  r.tick(1500)
  r.pointer('pointerdown')
  r.tick(600)
  equal(r.visible(), true)
  r.pointer('pointerup')
  r.tick(1999)
  equal(r.visible(), true)
  r.tick(1)
  equal(r.visible(), false)
})

test('a cancelled touch resumes the countdown without waking controls during scrolling', t => {
  const r = reader(t)
  r.tick(1000)
  r.pointer('pointerdown')
  r.pointer('pointercancel')
  r.tick(1000)
  equal(r.visible(), true)
  r.tick(1000)
  equal(r.visible(), false)
  r.pointer('pointerdown')
  r.pointer('pointercancel')
  equal(r.visible(), false)
})

test('mouse hover at a screen edge cancels touch auto-hide until the mouse leaves', t => {
  const r = reader(t)
  r.pointer('pointermove', 'mouse', 10)
  r.tick(3000)
  equal(r.visible(), true)
  r.pointer('pointermove', 'mouse')
  r.tick(1500)
  r.pointer('pointermove', 'mouse')
  r.tick(500)
  equal(r.visible(), false)
})

test('stopping the watcher for a menu or page input clears the pending timer', t => {
  const r = reader(t)
  r.tick(1000)
  r.stop()
  r.tick(2000)
  equal(r.visible(), true)
})

test('the initial touch timer does not take focus from a keyboard user', t => {
  const r = reader(t)
  const button = { closest: () => button, matches: (selector: string) => selector === ':focus-visible' } as unknown as Element
  r.doc.activeElement = button
  r.tick(2000)
  equal(r.visible(), true)
  equal(r.doc.activeElement, button)
})

test('a mouse-only reader stays open initially but still responds to a touch pointer', t => {
  const r = reader(t, false)
  r.tick(3000)
  equal(r.visible(), true)
  r.pointer('pointerdown')
  r.pointer('pointerup')
  r.tick(2000)
  equal(r.visible(), false)
})
