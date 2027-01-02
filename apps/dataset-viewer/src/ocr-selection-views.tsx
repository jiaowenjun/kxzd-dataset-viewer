import { useEffectEvent, useLayoutEffect, useRef, type Dispatch, type PointerEvent, type ReactNode, type RefObject, type SetStateAction } from 'react'
import { SelectionOverlay } from './selection-menu'
import { beginLayoutSelection, cellRange, rangeFromCells, spanAtCell, type OcrRange, type OcrText } from './ocr-selection'
import { attachReadonlyCaret } from './readonly-caret'
import { useTouchSelection } from './use-touch-selection'
import { useUiText } from './ui-locale'

type SelectionProps = {
  paneProps: { ref: RefObject<HTMLElement | null>; inert: boolean; 'data-entering'?: boolean }
  ocr: OcrText
  range: OcrRange | null
  // 搜索在同一页的其余几处命中：纯文本面板把它们衬在测量层里，比选区浅一层。
  marks?: readonly OcrRange[] | null
  whole?: string
  menuOpen: boolean
  setMenuOpen: Dispatch<SetStateAction<boolean>>
  onChange: (range: OcrRange | null) => void
  onSearch: (text: string) => void
  onProofread?: () => void
}

export function PlainText({ paneProps, ocr, range, whole, marks, menuOpen, setMenuOpen, onChange, onSearch, onProofread }: SelectionProps) {
  const t = useUiText()
  const field = useRef<HTMLTextAreaElement>(null)
  const caret = useRef<ReturnType<typeof attachReadonlyCaret> | null>(null)
  const lastSynced = useRef<OcrRange | null>(null)
  const restoring = useRef(false)
  const touch = useTouchSelection({
    pane: paneProps.ref, inert: paneProps.inert, ocr, range, marks, caret, setMenuOpen,
    onChange(next) {
      if (!next) return onChange(null)
      const input = field.current!
      restoring.current = true
      input.focus({ preventScroll: true })
      input.setSelectionRange(next.start, next.end, next.direction)
      restoring.current = false
      lastSynced.current = next
      onChange(next)
    },
  })
  const publish = useEffectEvent(onChange)
  useLayoutEffect(() => {
    const input = field.current!
    caret.current = attachReadonlyCaret(input)
    // 原生 selectionchange 也能收到触控选区和键盘扩选。鼠标拖动时只联动高亮，松手后再弹菜单。
    let dragging = false
    let toggle: MouseEvent | null = null
    let clearOnClick = false
    // 按在同页另一处命中上：原生放下的光标先不报出去，松手时没拖动就整处选中那一处（见 finish）。
    let pressing: OcrRange | null = null
    const begin = (event: MouseEvent) => {
      if (event.button !== 0) return
      clearOnClick = !event.shiftKey && !event.altKey && input.selectionStart !== input.selectionEnd
      if (clearOnClick && caret.current?.selectionContains(event.clientX, event.clientY)) {
        // 阻止浏览器在松手时折叠原生选区。拖动或松到文本框外不算点击。
        event.preventDefault()
        toggle = event
        return
      }
      pressing = event.shiftKey || event.altKey ? null : caret.current?.markAt(event.clientX, event.clientY) ?? null
      dragging = true
      setMenuOpen(false)
    }
    const finish = (event: MouseEvent) => {
      if (toggle) {
        if (event.target === input && Math.hypot(event.clientX - toggle.clientX, event.clientY - toggle.clientY) < 4)
          setMenuOpen(open => !open)
        toggle = null
        return
      }
      if (!dragging) return
      dragging = false
      // 按在另一处命中上松手、中途没拖出选区：整处选中那一处。
      if (pressing) {
        const hit = pressing
        pressing = null
        if (input.selectionStart === input.selectionEnd) { publish({ ...hit, direction: 'forward' }); return }
      }
      const selected = input.selectionStart !== input.selectionEnd
      setMenuOpen(selected)
      if (!selected && clearOnClick) publish(null)
    }
    const sync = (event: Event) => {
      if (restoring.current || (event.type !== 'blur' && document.activeElement !== input)) return
      const previous = lastSynced.current
      const { selectionStart: start, selectionEnd: end, selectionDirection: direction } = input
      // 触控拖选写入的范围已同步，延迟到达的原生事件不能中断手势或提前弹出菜单。
      if (event.type === 'selectionchange' && previous?.start === start && previous.end === end &&
        previous.direction === direction) return
      if (event.type === 'blur') pressing = null
      // 按在另一处命中上：原生放下的光标先不报出去，松手时没拖动就整处选中那一处。
      if (pressing && start === end) return
      if (event.type === 'blur') {
        dragging = false
        toggle = null
        setMenuOpen(false)
      } else if (!dragging && event.type === 'selectionchange' && (previous?.start !== start || previous.end !== end)) {
        setMenuOpen(start !== end)
      }
      lastSynced.current = { start, end, direction }
      publish(lastSynced.current)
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
  }, [ocr, setMenuOpen])

  // 原生事件发出的对象不回写。重新挂载时即使偏移恰好为 0 也要恢复焦点。
  useLayoutEffect(() => {
    const input = field.current!
    if (range === lastSynced.current) return
    // 切换面板和搜索定位恢复的选区也会异步触发 selectionchange，记下偏移避免误弹菜单。
    setMenuOpen(false)
    lastSynced.current = range
    if (!range) {
      // 点击原图或留白清空选区时，也清掉浏览器保存的选区，避免再次聚焦时恢复。
      restoring.current = true
      input.setSelectionRange(input.selectionEnd, input.selectionEnd)
      input.blur()
      restoring.current = false
      return
    }
    // WebKit 聚焦时会把选区折回开头，先聚焦再恢复，忽略中途的 focus 事件。
    restoring.current = true
    input.focus({ preventScroll: true })
    input.setSelectionRange(range.start, range.end, range.direction)
    restoring.current = false
    caret.current?.reveal()
  }, [range, setMenuOpen])

  // 搜索在同一页的其余几处命中：衬在测量层里（readonly-caret.ts），点上去就切换成选中那一处；随选区一起收起。
  useLayoutEffect(() => { caret.current?.setMarks(marks ?? []) }, [marks])

  return <section className="ocr-pane" aria-label={t('OCR 純文字')} data-touch-selection={touch || undefined} {...paneProps}
    onClick={event => { if (event.target === event.currentTarget) onChange(null) }}>
    <textarea ref={field} onCopy={event => {
      if (whole) { event.preventDefault(); event.clipboardData.setData('text/plain', whole) }
    }} className="ocr-text" aria-label={t('OCR 文本')} readOnly spellCheck={false} value={ocr.text}
      onKeyDown={event => { if (event.key === 'Escape') setMenuOpen(false) }} />
    {(menuOpen || touch) && !paneProps.inert && range && range.start !== range.end &&
      <SelectionOverlay whole={whole} menuOpen={menuOpen} touch={touch} pane={paneProps.ref} ocr={ocr} range={range} caret={caret}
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

export function LayoutSelection({ paneProps, ocr, range, whole, marks, menuOpen, setMenuOpen, onChange, onSearch, onProofread, children }: SelectionProps & { children: ReactNode }) {
  const t = useUiText()
  const drag = useRef<{ pointer: number; anchor: string; head: string; openOnRelease: boolean } | null>(null)
  const touch = useTouchSelection({
    pane: paneProps.ref, inert: paneProps.inert, ocr, range, marks, onChange, setMenuOpen, textCell,
  })

  function start(event: PointerEvent<HTMLElement>) {
    if (event.pointerType === 'touch' || event.button !== 0 || !event.isPrimary || event.altKey) return
    const cell = textCell(event.target)
    const id = cell?.dataset.cellId
    if (!cell || !id || !ocr.cells.has(id)) return
    setMenuOpen(false)
    event.stopPropagation()
    event.preventDefault()
    event.currentTarget.focus({ preventScroll: true })
    cell.setPointerCapture(event.pointerId)
    // 按在同页另一处命中上（Shift 是扩选，不算）：整处切换成选区，衬底不动；随后拖动仍从这一格重新选取，不弹菜单。
    const hit = event.shiftKey ? undefined : marks && spanAtCell(ocr, marks, id)
    if (hit) {
      drag.current = { pointer: event.pointerId, anchor: id, head: id, openOnRelease: false }
      onChange({ ...hit, direction: 'forward' })
      return
    }
    const { anchor, range: next } = beginLayoutSelection(ocr, id, range, event)
    const openOnRelease = next === range ? !menuOpen : next?.start !== next?.end
    drag.current = { pointer: event.pointerId, anchor, head: id, openOnRelease }
    onChange(next)
  }

  function extend(event: PointerEvent<HTMLElement>) {
    const active = drag.current
    if (active?.pointer !== event.pointerId) return
    // 捕获指针后 target 始终是起点，实际终点由当前屏幕位置决定。
    const cell = gridCell(document.elementFromPoint(event.clientX, event.clientY))
    const id = cell?.dataset.cellId
    if (!cell || !id || active.head === id || !event.currentTarget.contains(cell)) return
    const next = rangeFromCells(ocr, active.anchor, id)
    if (!next) return
    active.head = id
    active.openOnRelease = true
    onChange(next)
  }

  function finish(event: PointerEvent<HTMLElement>) {
    const active = drag.current
    if (active?.pointer !== event.pointerId) return
    drag.current = null
    // 拖动时不能挡住 elementFromPoint 要命中的字格。
    setMenuOpen(active.openOnRelease && event.type === 'pointerup')
  }

  return (
    <section className="ocr-pane" tabIndex={0} aria-label={t('排版正文')} data-touch-selection={touch || undefined} {...paneProps}
      onBlur={() => setMenuOpen(false)}
      onPointerDownCapture={start} onPointerMove={extend} onLostPointerCapture={finish}
      onPointerUp={finish} onPointerCancel={finish}
      onClick={event => {
        if (event.altKey || textCell(event.target) || (event.target instanceof Element && event.target.closest('[data-handle]'))) return
        if (gridCell(event.target)?.hasAttribute('data-selected')) setMenuOpen(open => !open)
        else onChange(null)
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
        event.clipboardData.setData('text/plain', whole ?? ocr.text.slice(range.start, range.end))
      }}>
      {children}
      {(menuOpen || touch) && !paneProps.inert && range && range.start !== range.end &&
        <SelectionOverlay whole={whole} menuOpen={menuOpen} touch={touch} pane={paneProps.ref} ocr={ocr} range={range}
          onClose={() => setMenuOpen(false)} onSearch={onSearch} onProofread={onProofread} />}
    </section>
  )
}
