import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent, type ReactNode, type RefObject } from 'react'
import { SelectionMenu } from './selection-menu'
import { beginLayoutSelection, cellRange, rangeFromCells, type OcrRange, type OcrText } from './ocr-selection'
import { attachReadonlyCaret } from './readonly-caret'
import { TOUCH_LONG_PRESS_MS, touchCellRange, touchLongPressStill } from './touch-selection'

type SelectionProps = {
  paneProps: { ref: RefObject<HTMLElement | null>; inert: boolean; 'data-entering'?: boolean }
  ocr: OcrText
  range: OcrRange | null
  onChange: (range: OcrRange | null) => void
  onSearch: (text: string) => void
  onProofread?: () => void
}

export function PlainText({ paneProps, ocr, range, onChange, onSearch, onProofread }: SelectionProps) {
  const [menuOpen, setMenuOpen] = useState(false)
  const field = useRef<HTMLTextAreaElement>(null)
  const caret = useRef<ReturnType<typeof attachReadonlyCaret> | null>(null)
  const lastSynced = useRef<OcrRange | null>(null)
  const restoring = useRef(false)
  useLayoutEffect(() => {
    const input = field.current!
    caret.current = attachReadonlyCaret(input)
    // 原生 selectionchange 也能收到触控选区和键盘扩选。鼠标拖动时只联动高亮，松手后再弹菜单。
    let dragging = false
    const begin = (event: MouseEvent) => {
      if (event.button !== 0) return
      dragging = true
      setMenuOpen(false)
    }
    const finish = () => {
      if (!dragging) return
      dragging = false
      setMenuOpen(input.selectionStart !== input.selectionEnd)
    }
    const sync = (event: Event) => {
      if (restoring.current || (event.type !== 'blur' && document.activeElement !== input)) return
      const previous = lastSynced.current
      const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = input
      if (event.type === 'blur') {
        dragging = false
        setMenuOpen(false)
      } else if (!dragging && event.type === 'selectionchange' && (previous?.start !== start || previous.end !== end)) {
        setMenuOpen(start !== end)
      }
      lastSynced.current = { start, end, direction }
      onChange(lastSynced.current)
    }
    input.addEventListener('mousedown', begin)
    // 终点可能在文本框外。从已有选区拖出文本时，浏览器以 dragend 结束手势。
    input.addEventListener('dragend', finish)
    window.addEventListener('mouseup', finish, true)
    input.addEventListener('selectionchange', sync)
    input.addEventListener('focus', sync)
    // 快速切换面板时，最后一次 selectionchange 可能晚于失焦。
    input.addEventListener('blur', sync)
    return () => {
      caret.current?.detach()
      input.removeEventListener('mousedown', begin)
      input.removeEventListener('dragend', finish)
      window.removeEventListener('mouseup', finish, true)
      input.removeEventListener('selectionchange', sync)
      input.removeEventListener('focus', sync)
      input.removeEventListener('blur', sync)
    }
  }, [ocr, onChange])

  // 原生事件发出的对象不回写。重新挂载时即使偏移恰好为 0 也要恢复焦点。
  useLayoutEffect(() => {
    const input = field.current!
    if (!range || range === lastSynced.current) return
    // 切换面板和搜索定位恢复的选区也会异步触发 selectionchange，记下偏移避免误弹菜单。
    setMenuOpen(false)
    lastSynced.current = range
    // WebKit 聚焦时会把选区折回开头，先聚焦再恢复，忽略中途的 focus 事件。
    restoring.current = true
    input.focus({ preventScroll: true })
    input.setSelectionRange(range.start, range.end, range.direction)
    restoring.current = false
    caret.current?.reveal()
  }, [range])

  return <section className="ocr-pane" aria-label="OCR 纯文本" {...paneProps}>
    <textarea ref={field} className="ocr-text" aria-label="OCR 文本" readOnly spellCheck={false} value={ocr.text}
      onKeyDown={event => { if (event.key === 'Escape') setMenuOpen(false) }} />
    {menuOpen && !paneProps.inert && range && range.start !== range.end &&
      <SelectionMenu pane={paneProps.ref} ocr={ocr} range={range} caret={caret}
        onClose={() => setMenuOpen(false)} onSearch={onSearch} onProofread={onProofread} />}
  </section>
}

function gridCell(target: EventTarget | null) {
  return target instanceof Element ? target.closest<HTMLElement>('[data-cell-id]') : null
}

// 空格和纸面留白都不能放置光标或开始选取。拖选终点仍用 gridCell，允许选到空格。
function textCell(target: EventTarget | null) {
  const cell = gridCell(target)
  return cell?.hasAttribute('data-empty') ? null : cell
}

type TouchPress = { pointer: number; id: string; x: number; y: number; timer: number; longPressed: boolean }

// 只在有字的格子上接管手势。触控屏长按只选一个字，短按和移动交给内层滚动容器；鼠标仍支持拖选。
export function LayoutSelection({ paneProps, ocr, range, onChange, onSearch, onProofread, children }: SelectionProps & { children: ReactNode }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const drag = useRef<{ pointer: number; anchor: string; head: string; selecting: boolean } | null>(null)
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
    const cell = textCell(event.target)
    const id = cell?.dataset.cellId
    if (!cell || !id || !ocr.cells.has(id)) return
    setMenuOpen(false)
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
        setMenuOpen(true)
      }, TOUCH_LONG_PRESS_MS)
      return
    }
    event.stopPropagation()
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    cell.setPointerCapture(event.pointerId)
    const { anchor, range: next } = beginLayoutSelection(ocr, id, range, event)
    drag.current = { pointer: event.pointerId, anchor, head: id, selecting: next?.start !== next?.end }
    onChange(next)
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
    active.selecting = true
    onChange(next)
  }

  function finish(event: PointerEvent<HTMLElement>) {
    if (touch.current?.pointer === event.pointerId) clearTouch()
    const active = drag.current
    if (active?.pointer !== event.pointerId) return
    drag.current = null
    // 拖动时不能挡住 elementFromPoint 要命中的字格。
    setMenuOpen(active.selecting && event.type === 'pointerup')
  }

  return (
    <section className="ocr-pane" tabIndex={0} aria-label="排版正文" {...paneProps}
      onBlur={() => setMenuOpen(false)}
      onPointerDownCapture={start} onPointerMove={extend} onLostPointerCapture={finish}
      onPointerUp={finish} onPointerCancel={finish}
      onContextMenu={event => { if (suppressContextMenu.current) event.preventDefault() }}
      onClick={event => {
        if (!event.altKey && !textCell(event.target)) onChange(null)
      }}
      onDoubleClick={event => {
        // 只把刚放下的光标扩成整格，避免覆盖拖选或 Shift 扩选。
        const cell = textCell(event.target)
        const id = cell?.dataset.cellId
        if (event.button !== 0 || event.altKey || event.shiftKey || !id || !cell.hasAttribute('data-caret')) return
        onChange(cellRange(ocr, id))
        setMenuOpen(true)
      }}
      onKeyDown={event => {
        if (event.key === 'Escape') onChange(null)
        if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a') {
          event.preventDefault()
          onChange({ start: 0, end: ocr.text.length, direction: 'forward' })
          setMenuOpen(true)
        }
      }}
      onCopy={event => {
        if (!range || range.start === range.end) return
        event.preventDefault()
        event.clipboardData.setData('text/plain', ocr.text.slice(range.start, range.end))
      }}>
      {children}
      {menuOpen && !paneProps.inert && range && range.start !== range.end &&
        <SelectionMenu pane={paneProps.ref} ocr={ocr} range={range}
          onClose={() => setMenuOpen(false)} onSearch={onSearch} onProofread={onProofread} />}
    </section>
  )
}
