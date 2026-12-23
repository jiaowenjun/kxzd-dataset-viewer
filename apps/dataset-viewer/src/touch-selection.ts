import { rangeFromCells, type OcrRange, type OcrText } from './ocr-selection.ts'

// Long enough to distinguish a deliberate press from the start of a scroll gesture.
export const TOUCH_LONG_PRESS_MS = 500
const TOUCH_MOVE_TOLERANCE = 8

type Point = { x: number; y: number }
export type TouchUnit = OcrRange & { box: { left: number; right: number; top: number; bottom: number } }

export function touchLongPressStill(start: Point, current: Point) {
  return Math.hypot(current.x - start.x, current.y - start.y) <= TOUCH_MOVE_TOLERANCE
}

export function touchCellRange(ocr: OcrText, id: string): OcrRange | null {
  return rangeFromCells(ocr, id, id)
}

// 长按必须落在字上。开始拖动后，行间、栏间和纸边取离手指最近的字。
export function touchHit(units: TouchUnit[], { x, y }: Point, pressing: boolean) {
  let best: TouchUnit | null = null
  let distance = pressing ? 4 ** 2 : Infinity
  for (const unit of units) {
    const { left, top, right, bottom } = unit.box
    const dx = Math.max(left - x, x - right, 0)
    const dy = Math.max(top - y, y - bottom, 0)
    const d = dx * dx + dy * dy
    if (d === 0) return unit
    if (d < distance) {
      distance = d
      best = unit
    }
  }
  return best
}

// 按读序固定对端，手柄越过锚点后自然转为反向选取。
export function touchAnchor(units: TouchUnit[], range: OcrRange, moving: 'start' | 'end') {
  const selected = (unit: TouchUnit) => unit.start < range.end && unit.end > range.start
  return moving === 'start' ? units.findLast(selected) : units.find(selected)
}

// 到滚动区边缘 32px 内逐渐加速，单位为 CSS 像素/秒。
export function edgeSpeed(point: number, start: number, end: number) {
  const edge = Math.min(32, (end - start) / 2)
  const distance = Math.min(point - start, end - point)
  if (edge <= 0 || distance >= edge) return 0
  return (point < (start + end) / 2 ? -1 : 1) * 600 * (1 - Math.max(0, distance) / edge)
}
