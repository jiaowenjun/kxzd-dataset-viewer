import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { annotations } from './examples.ts'
import { rangeFromSpans } from '../src/ocr-selection.ts'
import { edgeSpeed, touchAnchor, touchCellRange, touchHit, touchLongPressStill } from '../src/touch-selection.ts'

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
