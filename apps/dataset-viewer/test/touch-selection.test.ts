import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { annotations } from './examples.ts'
import { touchCellRange, touchLongPressStill } from '../src/touch-selection.ts'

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
