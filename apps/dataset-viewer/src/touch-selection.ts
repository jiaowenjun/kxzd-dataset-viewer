import { rangeFromCells, type OcrRange, type OcrText } from './ocr-selection.ts'

// Long enough to distinguish a deliberate press from the start of a scroll gesture.
export const TOUCH_LONG_PRESS_MS = 500
const TOUCH_MOVE_TOLERANCE = 8

type Point = { x: number; y: number }

export function touchLongPressStill(start: Point, current: Point) {
  return Math.hypot(current.x - start.x, current.y - start.y) <= TOUCH_MOVE_TOLERANCE
}

export function touchCellRange(ocr: OcrText, id: string): OcrRange | null {
  return rangeFromCells(ocr, id, id)
}
