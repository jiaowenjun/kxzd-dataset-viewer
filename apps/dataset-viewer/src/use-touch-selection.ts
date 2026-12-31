import { useEffectEvent, useLayoutEffect, useState, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { rangeFromSpans, spanAtCell, type OcrRange, type OcrText } from './ocr-selection'
import type { attachReadonlyCaret } from './readonly-caret'
import { edgeSpeed, TOUCH_LONG_PRESS_MS, touchAnchor, touchCellRange, touchHit, touchLongPressStill, type TouchUnit } from './touch-selection'

type Point = { x: number; y: number }
type Handle = 'start' | 'end'
type Options = {
  pane: RefObject<HTMLElement | null>
  ocr: OcrText
  range: OcrRange | null
  marks?: readonly OcrRange[] | null
  inert: boolean
  onChange: (range: OcrRange | null) => void
  setMenuOpen: Dispatch<SetStateAction<boolean>>
  caret?: RefObject<ReturnType<typeof attachReadonlyCaret> | null>
  textCell?: (target: EventTarget | null) => HTMLElement | null
}

function layoutUnits(area: HTMLElement, ocr: OcrText) {
  const units: TouchUnit[] = []
  for (const cell of area.querySelectorAll<HTMLElement>('[data-cell-id]')) {
    const span = ocr.cells.get(cell.dataset.cellId!)
    if (span) units.push({ start: span.start, end: span.end, box: cell.getBoundingClientRect() })
  }
  // 抬头字的 DOM 在所有正文列之前，须按正文偏移确定选区的两端。
  return units.sort((a, b) => a.start - b.start)
}

export function useTouchSelection({ pane, ocr, range, marks, inert, onChange, setMenuOpen, caret, textCell }: Options) {
  const [touchRange, setTouchRange] = useState<OcrRange | null>(null)
  const currentRange = useEffectEvent(() => range)
  const select = useEffectEvent((next: OcrRange | null) => {
    setTouchRange(next)
    onChange(next)
  })
  const tap = useEffectEvent(({ x, y }: Point, cell?: HTMLElement | null) => {
    if (!range || range.start === range.end) return false
    if (caret ? caret.current?.selectionContains(x, y) : cell?.hasAttribute('data-selected')) {
      setTouchRange(range)
      setMenuOpen(open => !open)
    } else {
      // 轻点同页另一处搜索命中，和鼠标一样切换选区并保留其他高亮。
      const id = cell?.dataset.cellId
      const hit = caret ? caret.current?.markAt(x, y) : marks && id && spanAtCell(ocr, marks, id)
      setMenuOpen(false)
      select(hit ? { ...hit, direction: 'forward' } : null)
    }
    return true
  })

  useLayoutEffect(() => {
    const container = pane.current
    const viewport = container?.querySelector<HTMLElement>(caret ? 'textarea' : '.ocr-render')
    if (!container || !viewport || inert) return
    const host = container
    const area = viewport

    let pending: { pointer: number; origin: Point; cell?: HTMLElement | null; timer: number } | null = null
    let drag: {
      pointer: number; units: TouchUnit[]; anchor: OcrRange; last: OcrRange
      left: number; top: number; point: Point; offset: Point; handleTap?: Point
    } | null = null
    let frame = 0
    let previous = 0
    let suppress = false

    function finish(cancelled: boolean) {
      if (pending) window.clearTimeout(pending.timer)
      pending = null
      if (drag?.handleTap) {
        if (!cancelled) setMenuOpen(open => !open)
      } else if (drag) setMenuOpen(!cancelled)
      drag = null
      cancelAnimationFrame(frame)
      frame = 0
    }

    function activate(pointer: number, point: Point, handle: Handle | undefined, id: string | undefined) {
      pending = null
      const units = caret ? caret.current?.touchUnits() ?? [] : layoutUnits(area, ocr)
      const selected = currentRange()
      const hit = id ? touchCellRange(ocr, id) : touchHit(units, point, true)
      const anchor = handle && selected ? touchAnchor(units, selected, handle) : hit
      if (!anchor) return
      const offset = { x: 0, y: 0 }
      // 按住圆点时保留手指与文字的距离，刚开始移动时不会跳到相邻行或列。
      if (handle && selected) {
        const moving = touchAnchor(units, selected, handle === 'start' ? 'end' : 'start')
        if (!moving) return
        const { left, right, top, bottom } = moving.box
        offset.x = (left + right) / 2 - point.x
        offset.y = (top + bottom) / 2 - point.y
      }
      const last = handle && selected ? selected : rangeFromSpans(anchor, anchor)
      drag = { pointer, units, anchor, last, left: area.scrollLeft, top: area.scrollTop, point, offset,
        handleTap: handle ? point : undefined }
      suppress = true
      if (!caret) host.focus({ preventScroll: true })
      if (!handle) {
        setMenuOpen(false)
        select(last)
      }
    }

    function down(event: PointerEvent) {
      if (event.pointerType !== 'touch') {
        suppress = false
        setTouchRange(null)
        return
      }
      if (!event.isPrimary || pending || drag) { finish(true); return }
      suppress = false
      // 触屏浏览器会把小字上的按下目标吸附到附近字格，按指尖的实际坐标命中。
      const target = document.elementFromPoint(event.clientX, event.clientY)
      if (!(target instanceof HTMLElement) || !host.contains(target)) return
      const handle = target.dataset.handle as Handle | undefined
      const pointer = event.pointerId
      const origin = { x: event.clientX, y: event.clientY }
      if (handle) {
        event.preventDefault()
        // 触屏默认捕获按下的目标。手柄滚出可视区时仍由稳定的面板接收后续事件。
        if (event.target instanceof Element && event.target.hasPointerCapture(pointer)) host.setPointerCapture(pointer)
        activate(pointer, origin, handle, undefined)
        return
      }
      if (!area.contains(target)) return
      const cell = textCell?.(target)
      const id = cell?.dataset.cellId
      if (!caret && !id) return
      pending = { pointer, origin, cell, timer: window.setTimeout(() =>
        activate(pointer, origin, undefined, id), TOUCH_LONG_PRESS_MS) }
    }

    function update(now: number) {
      frame = 0
      if (!drag) return
      const { point, offset, units, anchor, last } = drag
      const box = area.getBoundingClientRect()
      const dx = edgeSpeed(point.x, box.left, box.right)
      const dy = edgeSpeed(point.y, box.top, box.bottom)
      const elapsed = Math.min(32, now - previous) / 1000
      previous = now
      const { scrollLeft, scrollTop } = area
      if (dx || dy) area.scrollBy(dx * elapsed, dy * elapsed)
      // 字框按长按生效时的视口测量。滚动时只换算指尖坐标，不逐帧重排整页。
      const hit = touchHit(units, {
        x: point.x + offset.x + area.scrollLeft - drag.left,
        y: point.y + offset.y + area.scrollTop - drag.top,
      }, false)
      if (hit) {
        const next = rangeFromSpans(anchor, hit)
        if (next.start !== last.start || next.end !== last.end) {
          drag.last = next
          select(next)
        }
      }
      if (area.scrollLeft !== scrollLeft || area.scrollTop !== scrollTop) frame = requestAnimationFrame(update)
    }

    function move(event: PointerEvent) {
      const point = { x: event.clientX, y: event.clientY }
      if (pending?.pointer === event.pointerId && !touchLongPressStill(pending.origin, point)) finish(true)
      if (drag?.pointer !== event.pointerId) return
      // 单字选区可能被两个手柄的触控区域覆盖。轻点仍可开关菜单，移出容差才开始拖动。
      if (drag.handleTap) {
        if (touchLongPressStill(drag.handleTap, point)) return
        drag.handleTap = undefined
        setMenuOpen(false)
      }
      drag.point = point
      if (!frame) frame = requestAnimationFrame(update)
    }

    function end(event: PointerEvent) {
      if (pending?.pointer !== event.pointerId && drag?.pointer !== event.pointerId) return
      if (pending && event.type === 'pointerup') suppress = tap(pending.origin, pending.cell)
      if (frame && event.type === 'pointerup') {
        cancelAnimationFrame(frame)
        update(performance.now())
      }
      finish(event.type !== 'pointerup')
    }

    // 浏览器在按下时就决定 touch-action。长按前保留原生滚动，识别后拦截滚动、系统菜单和松手合成的点击。
    function prevent(event: Event) {
      if (suppress || (pending && (event.type === 'contextmenu' || event.type === 'selectstart'))) event.preventDefault()
    }
    const cancel = () => finish(true)
    host.addEventListener('pointerdown', down, true)
    host.addEventListener('pointermove', move)
    host.addEventListener('pointerup', end)
    host.addEventListener('pointercancel', end)
    host.addEventListener('touchmove', prevent, { passive: false })
    host.addEventListener('touchend', prevent, { passive: false })
    host.addEventListener('contextmenu', prevent)
    host.addEventListener('selectstart', prevent)
    window.addEventListener('blur', cancel)
    return () => {
      if (pending) window.clearTimeout(pending.timer)
      cancelAnimationFrame(frame)
      host.removeEventListener('pointerdown', down, true)
      host.removeEventListener('pointermove', move)
      host.removeEventListener('pointerup', end)
      host.removeEventListener('pointercancel', end)
      host.removeEventListener('touchmove', prevent)
      host.removeEventListener('touchend', prevent)
      host.removeEventListener('contextmenu', prevent)
      host.removeEventListener('selectstart', prevent)
      window.removeEventListener('blur', cancel)
    }
  }, [pane, ocr, inert, caret, textCell, setMenuOpen])

  return !!range && range === touchRange && !inert
}
