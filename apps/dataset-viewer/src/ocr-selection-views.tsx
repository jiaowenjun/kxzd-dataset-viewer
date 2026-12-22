import { useEffect, useLayoutEffect, useRef, type PointerEvent, type ReactNode, type Ref } from 'react'
import { projectSelection, rangeFromCells, type OcrRange, type OcrText } from './ocr-selection'
import { attachReadonlyCaret } from './readonly-caret'
import { TOUCH_LONG_PRESS_MS, touchCellRange, touchLongPressStill } from './touch-selection'

type SelectionProps = {
  paneProps: { ref: Ref<HTMLElement>; inert: boolean; 'data-entering'?: boolean }
  ocr: OcrText
  range: OcrRange | null
  onChange: (range: OcrRange | null) => void
}

export function PlainText({ paneProps, ocr, range, onChange }: SelectionProps) {
  const field = useRef<HTMLTextAreaElement>(null)
  const caret = useRef<ReturnType<typeof attachReadonlyCaret> | null>(null)
  const lastNative = useRef<OcrRange | null>(null)
  const restoring = useRef(false)
  useLayoutEffect(() => {
    const input = field.current!
    caret.current = attachReadonlyCaret(input)
    // React onSelect 等到松手才触发。直接监听原生事件，拖动时即可联动。
    const sync = (event: Event) => {
      if (restoring.current || (event.type !== 'blur' && document.activeElement !== input)) return
      lastNative.current = { start: input.selectionStart, end: input.selectionEnd, direction: input.selectionDirection }
      onChange(lastNative.current)
    }
    input.addEventListener('selectionchange', sync)
    input.addEventListener('focus', sync)
    // 快速切换面板时，最后一次 selectionchange 可能晚于失焦。
    input.addEventListener('blur', sync)
    return () => {
      caret.current?.detach()
      input.removeEventListener('selectionchange', sync)
      input.removeEventListener('focus', sync)
      input.removeEventListener('blur', sync)
    }
  }, [ocr, onChange])

  // 原生事件发出的对象不回写。重新挂载时即使偏移恰好为 0 也要恢复焦点。
  useLayoutEffect(() => {
    const input = field.current!
    if (!range || range === lastNative.current) return
    // WebKit 聚焦时会把选区折回开头，先聚焦再恢复，忽略中途的 focus 事件。
    restoring.current = true
    input.focus({ preventScroll: true })
    input.setSelectionRange(range.start, range.end, range.direction)
    restoring.current = false
    caret.current?.reveal()
  }, [range])

  return <section className="ocr-pane" aria-label="OCR 纯文本" {...paneProps}>
    <textarea ref={field} className="ocr-text" aria-label="OCR 文本" readOnly spellCheck={false} value={ocr.text} />
  </section>
}

function gridCell(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>('[data-cell-id]') : null
}

type TouchPress = { pointer: number; id: string; x: number; y: number; timer: number; longPressed: boolean }

// 只在有字的格子上接管手势。触控屏长按只选一个字，短按和移动交给内层滚动容器；鼠标仍支持拖选。
export function LayoutSelection({ paneProps, ocr, range, onChange, children }: SelectionProps & { children: ReactNode }) {
  const drag = useRef<{ pointer: number; anchor: string; head: string } | null>(null)
  const touch = useRef<TouchPress | null>(null)
  const suppressContextMenu = useRef(false)
  const contextMenuTimer = useRef<number | null>(null)

  useEffect(() => () => {
    if (touch.current) window.clearTimeout(touch.current.timer)
    if (contextMenuTimer.current) window.clearTimeout(contextMenuTimer.current)
    touch.current = null
  }, [])

  function keepContextMenuSuppressed() {
    suppressContextMenu.current = true
    if (contextMenuTimer.current) window.clearTimeout(contextMenuTimer.current)
    contextMenuTimer.current = window.setTimeout(() => {
      suppressContextMenu.current = false
      contextMenuTimer.current = null
    }, 800)
  }

  function clearTouch(press = touch.current) {
    if (!press || touch.current !== press) return
    window.clearTimeout(press.timer)
    touch.current = null
    if (press.longPressed) keepContextMenuSuppressed()
  }

  function start(event: PointerEvent<HTMLElement>) {
    if (event.button !== 0 || !event.isPrimary || event.altKey) return
    const cell = gridCell(event.target)
    const id = cell?.dataset.cellId
    if (!cell || !id || cell.hasAttribute('data-empty') || !ocr.cells.has(id)) return
    if (event.pointerType === 'touch') {
      if (touch.current) window.clearTimeout(touch.current.timer)
      const pane = event.currentTarget
      const press: TouchPress = { pointer: event.pointerId, id, x: event.clientX, y: event.clientY, timer: 0, longPressed: false }
      touch.current = press
      press.timer = window.setTimeout(() => {
        if (touch.current !== press) return
        press.longPressed = true
        keepContextMenuSuppressed()
        pane.focus({ preventScroll: true })
        onChange(touchCellRange(ocr, press.id))
      }, TOUCH_LONG_PRESS_MS)
      return
    }
    event.stopPropagation()
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    cell.setPointerCapture(event.pointerId)
    // 放大后可先滚到终点，再 Shift 点击。反选时锚点是读序末格。
    const selected = event.shiftKey ? [...projectSelection(ocr, range).cellIds] : []
    const anchor = selected.at(range?.direction === 'backward' ? -1 : 0) ?? id
    drag.current = { pointer: event.pointerId, anchor, head: id }
    onChange(rangeFromCells(ocr, anchor, id))
  }

  function extend(event: PointerEvent<HTMLElement>) {
    const press = touch.current
    if (press?.pointer === event.pointerId) {
      if (!touchLongPressStill({ x: press.x, y: press.y }, { x: event.clientX, y: event.clientY })) clearTouch(press)
      return
    }
    const active = drag.current
    if (active?.pointer !== event.pointerId) return
    // 捕获指针后 target 始终是起点，实际终点由当前屏幕位置决定。
    const cell = gridCell(document.elementFromPoint(event.clientX, event.clientY))
    const id = cell?.dataset.cellId
    if (!cell || !id || active.head === id || !event.currentTarget.contains(cell)) return
    const next = rangeFromCells(ocr, active.anchor, id)
    if (!next) return
    active.head = id
    onChange(next)
  }

  function finish(event: PointerEvent<HTMLElement>) {
    if (touch.current?.pointer === event.pointerId) clearTouch()
    if (drag.current?.pointer === event.pointerId) drag.current = null
  }

  return (
    <section className="ocr-pane" tabIndex={0} aria-label="排版正文" {...paneProps}
      onPointerDownCapture={start} onPointerMove={extend} onLostPointerCapture={finish}
      onPointerUp={finish} onPointerCancel={finish}
      onContextMenu={event => { if (suppressContextMenu.current) event.preventDefault() }}
      onClick={event => {
        // 空格与纸面空白一样视为非选区目标，点击即清除。
        const cell = gridCell(event.target)
        if (!event.altKey && (!cell || cell.hasAttribute('data-empty'))) onChange(null)
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') onChange(null)
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
          event.preventDefault()
          onChange({ start: 0, end: ocr.text.length, direction: 'forward' })
        }
      }}
      onCopy={event => {
        if (!range || range.start === range.end) return
        event.preventDefault()
        event.clipboardData.setData('text/plain', ocr.text.slice(range.start, range.end))
      }}>
      {children}
    </section>
  )
}
