import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { annotations } from './examples.ts'
import { rangeFromSpans } from '../src/ocr-selection.ts'
import { attachSelectionMenuTouch, edgeSpeed, touchAnchor, touchCellRange, touchHit, touchLongPressStill } from '../src/touch-selection.ts'

function selectionMenu() {
  const actions: string[] = []
  const buttons = ['copy', 'search', 'proofread'].map(name => ({
    disabled: false, click: () => actions.push(name),
  }))
  const menu = Object.assign(new EventTarget(), {
    ownerDocument: { elementFromPoint: (x: number) => ({ closest: () => buttons[Math.floor(x / 44)] }) },
    contains: (button: typeof buttons[number]) => buttons.includes(button),
  })
  const detach = attachSelectionMenuTouch(menu as unknown as HTMLElement)
  function touch(type: string, x: number, count = type === 'touchend' ? 0 : 1) {
    const point = { clientX: x, clientY: 12 }
    const event = Object.assign(new Event(type, { cancelable: true }), {
      touches: Array(count).fill(point), changedTouches: [point],
    })
    menu.dispatchEvent(event)
    return event.defaultPrevented
  }
  return { touch, actions, buttons, detach }
}

test('a menu tap activates once on release without a browser click and prevents click-through', () => {
  const { touch, actions, detach } = selectionMenu()
  for (const x of [20, 64, 108]) {
    touch('touchstart', x)
    touch('touchmove', x + 2)
    equal(touch('touchend', x + 3), true)
  }
  deepEqual(actions, ['copy', 'search', 'proofread'])
  detach()
  touch('touchstart', 20)
  equal(touch('touchend', 20), false)
  equal(actions.length, 3)
})

test('menu buttons ignore swipes, cancellation, crossing an item boundary, multi-touch and disabled items', () => {
  const { touch, actions, buttons, detach } = selectionMenu()
  touch('touchstart', 20)
  touch('touchmove', 48)
  touch('touchend', 20)
  touch('touchstart', 20)
  touch('touchcancel', 20)
  touch('touchend', 20)
  touch('touchstart', 43)
  touch('touchend', 45)
  touch('touchstart', 64)
  touch('touchstart', 64, 2)
  touch('touchend', 64)
  buttons[2].disabled = true
  touch('touchstart', 108)
  touch('touchend', 108)
  deepEqual(actions, [])
  detach()
})

test('a touch long press selects exactly the pressed OCR cell', () => {
  const { ocr } = annotations(312)
  const id = 'cell-p0312-b0-l0-e0-g0'
  const range = touchCellRange(ocr, id)
  deepEqual(range, { start: 0, end: 1, direction: 'forward' })
  equal(ocr.text.slice(range!.start, range!.end), '康')
})

test('touch movement keeps a long press only within a small stationary tolerance', () => {
  ok(touchLongPressStill({ x: 100, y: 200 }, { x: 105, y: 204 }))
  equal(touchLongPressStill({ x: 100, y: 200 }, { x: 108, y: 206 }), false)
})

const units = [
  { start: 0, end: 1, box: { left: 0, right: 20, top: 0, bottom: 20 } },
  { start: 1, end: 3, box: { left: 20, right: 40, top: 0, bottom: 20 } },
  { start: 5, end: 8, box: { left: 0, right: 20, top: 32, bottom: 52 } },
  { start: 8, end: 9, box: { left: 20, right: 40, top: 32, bottom: 52 } },
]

test('a press needs a glyph, but a drag can pass through line spacing and the margin', () => {
  equal(touchHit(units, { x: 22, y: 8 }, true), units[1])
  equal(touchHit(units, { x: 82, y: 8 }, true), null)
  equal(touchHit(units, { x: 82, y: 8 }, false), units[1])
  equal(touchHit(units, { x: 3, y: 29 }, false), units[2])
})

test('dragging either handle keeps the other glyph fixed, even when crossing it', () => {
  const text = '甲𠀤\n\n一\u{E0100}乙'
  const selected = rangeFromSpans(units[2], units[1])
  deepEqual(selected, { start: 1, end: 8, direction: 'backward' })
  const last = touchAnchor(units, selected, 'start')!
  const first = touchAnchor(units, selected, 'end')!
  equal(last, units[2])
  equal(first, units[1])
  deepEqual(rangeFromSpans(last, units[0]), { start: 0, end: 8, direction: 'backward' })
  deepEqual(rangeFromSpans(first, units[3]), { start: 1, end: 9, direction: 'forward' })
  const crossed = rangeFromSpans(last, units[3])
  equal(text.slice(crossed.start, crossed.end), '一\u{E0100}乙')
  deepEqual(rangeFromSpans(first, units[0]), { start: 0, end: 3, direction: 'backward' })
  deepEqual(rangeFromSpans(last, last), { start: 5, end: 8, direction: 'forward' })
})

test('edge scrolling has a stationary middle, speeds up towards either edge and stays bounded', () => {
  equal(edgeSpeed(120, 50, 190), 0)
  ok(edgeSpeed(55, 50, 190) < edgeSpeed(70, 50, 190))
  ok(edgeSpeed(180, 50, 190) > 0)
  equal(edgeSpeed(500, 50, 190), -edgeSpeed(-500, 50, 190))
  equal(edgeSpeed(500, 50, 190), edgeSpeed(190, 50, 190))
})
