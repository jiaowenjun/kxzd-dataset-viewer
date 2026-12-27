import { caretRange, graphemes, type OcrRange } from './ocr-selection.ts'
import type { TouchUnit } from './touch-selection.ts'

// Keep selection and copying native. Measure the block in a hidden sibling
// with the same wrapping and font metrics as the readonly textarea.
export function attachReadonlyCaret(input: HTMLTextAreaElement) {
  const mirror = document.createElement('div')
  mirror.className = 'ocr-text ocr-mirror'
  mirror.ariaHidden = 'true'
  // Give a final empty line a measurable position without changing the copied text.
  const text = document.createTextNode(input.value + '\u200b')
  const caret = document.createElement('span')
  caret.className = 'ocr-caret'
  mirror.append(text, caret)
  input.after(mirror)

  // 搜索在同一页的其余几处命中：每处按行各衬一块，量自这一层、钉在文字底下（dataset.css 的 .ocr-mark）。
  // 方块复用，行数变了多出来的藏起来。
  let marks: { span: OcrRange; boxes: HTMLElement[] }[] = []

  function paint() {
    if (!marks.length) return
    const origin = mirror.getBoundingClientRect()
    const frame = input.getBoundingClientRect()
    const range = new Range()
    for (const { span, boxes } of marks) {
      range.setStart(text, span.start)
      range.setEnd(text, span.end)
      const rects = [...range.getClientRects()].filter(rect => rect.width > 0)
      while (boxes.length < rects.length) {
        const box = document.createElement('span')
        box.className = 'ocr-mark'
        mirror.append(box)
        boxes.push(box)
      }
      boxes.forEach((box, i) => {
        const rect = rects[i]
        box.hidden = !rect
        if (!rect) return
        const x = rect.left - origin.left + frame.left - origin.left - mirror.clientLeft
        const y = rect.top - origin.top + frame.top - origin.top - mirror.clientTop
        box.style.transform = `translate(${x - input.scrollLeft}px, ${y - input.scrollTop}px)`
        box.style.width = `${rect.width}px`
        box.style.height = `${rect.height}px`
      })
    }
  }

  function setMarks(spans: readonly OcrRange[]) {
    for (const { boxes } of marks) boxes.forEach(box => box.remove())
    marks = spans.map(span => ({ span, boxes: [] }))
    paint()
  }

  // 视口坐标下的点落在哪一处衬底上。
  function markAt(x: number, y: number) {
    for (const { span, boxes } of marks) {
      for (const box of boxes) {
        if (box.hidden) continue
        const rect = box.getBoundingClientRect()
        if (rect.left <= x && x < rect.right && rect.top <= y && y < rect.bottom) return span
      }
    }
    return undefined
  }

  function position(reveal = false) {
    paint()
    caret.hidden = input.selectionStart !== input.selectionEnd
    if (caret.hidden && !reveal) return
    const backward = input.selectionDirection === 'backward'
    const head = backward ? input.selectionStart : input.selectionEnd
    const [start, end] = caretRange(input.value, head)
    const range = new Range()
    range.setStart(text, start)
    range.setEnd(text, start === end ? start + 1 : end)
    const rect = range.getBoundingClientRect()
    const origin = mirror.getBoundingClientRect()
    // Both boxes are centered horizontally. Account for the pane's vertical padding and any
    // horizontal offset from a scrollbar when translating the measured glyph into the textarea.
    const box = input.getBoundingClientRect()
    const x = rect.left - origin.left + box.left - origin.left - mirror.clientLeft
    const y = rect.top - origin.top + box.top - origin.top - mirror.clientTop
    if (reveal) {
      // Keep the active end of a restored selection inside the text area.
      // Scrolling is measured from the scrollport, not from the caret's own origin.
      const portTop = y - (box.top + input.clientTop - origin.top - mirror.clientTop)
      const visibleHeight = input.clientHeight - parseFloat(getComputedStyle(input).paddingBottom)
      if (portTop < input.scrollTop) input.scrollTop = portTop
      else if (portTop + rect.height > input.scrollTop + visibleHeight)
        input.scrollTop = portTop + rect.height - visibleHeight
    }
    caret.style.transform = `translate(${x - input.scrollLeft}px, ${y - input.scrollTop}px)`
    caret.style.width = rect.width ? `${rect.width}px` : '1em'
    caret.style.height = `${rect.height}px`
  }

  // 原生 textarea 不提供选区坐标。复用光标的测量层，按实际换行换算到视口坐标。
  function viewportRect() {
    const origin = mirror.getBoundingClientRect()
    const box = input.getBoundingClientRect()
    const dx = box.left - origin.left - input.scrollLeft
    const dy = box.top - origin.top - input.scrollTop
    return (rect: DOMRect) => new DOMRect(rect.left + dx, rect.top + dy, rect.width, rect.height)
  }

  function selectionRects() {
    const range = new Range()
    range.setStart(text, input.selectionStart)
    range.setEnd(text, input.selectionEnd)
    return [...range.getClientRects()].map(viewportRect())
  }

  // 按每一行的高亮范围命中，跨行选区的首尾留白仍在选区外。
  function selectionContains(x: number, y: number) {
    const lineHeight = parseFloat(getComputedStyle(input).lineHeight)
    return selectionRects().some(rect => {
      const top = (rect.top + rect.bottom - lineHeight) / 2
      return rect.left <= x && x < rect.right && top <= y && y < top + lineHeight
    })
  }

  // 仅在长按生效或按下手柄时测量一次，保留合字内可单独选取的字素。
  function touchUnits() {
    const units: TouchUnit[] = []
    const measure = viewportRect()
    const range = new Range()
    for (const { index: start, segment } of graphemes.segment(input.value)) {
      if (segment === '\n') continue
      const end = start + segment.length
      range.setStart(text, start)
      range.setEnd(text, end)
      units.push({ start, end, box: measure(range.getBoundingClientRect()) })
    }
    return units
  }

  function move(event: KeyboardEvent) {
    const { key, shiftKey, metaKey, altKey } = event
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(key)) return
    event.preventDefault()
    const forward = key === 'ArrowRight' || key === 'ArrowDown' || key === 'End'
    const vertical = key === 'ArrowUp' || key === 'ArrowDown'
    const { selectionStart: start, selectionEnd: end, selectionDirection } = input
    const backward = selectionDirection === 'backward'
    const anchor = backward ? end : start
    let head = backward ? start : end
    if (key === 'Home' || key === 'End' || (metaKey && vertical)) {
      head = forward ? input.value.length : 0
    } else if (!vertical && !shiftKey && start !== end) {
      head = forward ? end : start
    } else if (forward ? head < input.value.length : head > 0) {
      // Extend first to keep WebKit's selection within the textarea at page edges.
      const unit = vertical ? 'line' : metaKey ? 'lineboundary' : altKey ? 'word' : 'character'
      window.getSelection()!.modify('extend', forward ? 'forward' : 'backward', unit)
      head = input.selectionDirection === 'backward' ? input.selectionStart : input.selectionEnd
    }
    const base = shiftKey ? anchor : head
    input.setSelectionRange(Math.min(base, head), Math.max(base, head), head < base ? 'backward' : 'forward')
    position(true)
  }

  const update = () => position()
  const selectionChanged = () => {
    position()
    // Show the block immediately, even when a key repeats during the off phase.
    for (const blink of caret.getAnimations()) blink.currentTime = 0
  }
  const observer = new ResizeObserver(([entry]) => {
    // Match the usable width even when the vertical scrollbar occupies space.
    mirror.style.width = `${entry.contentRect.width}px`
    position()
  })
  observer.observe(input)
  // WebKit and Chromium can scroll readonly textareas instead of moving the caret.
  if (window.getSelection()?.modify) input.addEventListener('keydown', move)
  input.addEventListener('focus', update)
  input.addEventListener('selectionchange', selectionChanged)
  input.addEventListener('scroll', update)
  document.fonts.addEventListener('loadingdone', update)
  function detach() {
    observer.disconnect()
    marks = []
    input.removeEventListener('keydown', move)
    input.removeEventListener('focus', update)
    input.removeEventListener('selectionchange', selectionChanged)
    input.removeEventListener('scroll', update)
    document.fonts.removeEventListener('loadingdone', update)
    mirror.remove()
  }
  return { detach, reveal: () => position(true), selectionRects, selectionContains, touchUnits, setMarks, markAt }
}
