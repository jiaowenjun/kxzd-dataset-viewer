import { Copy, PencilLine, Search, Share2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { selectionText, type OcrRange, type OcrText } from './ocr-selection'
import { menuPosition, visibleSelection } from './selection-menu-position'

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch { /* 部分内嵌浏览器只允许通过 copy 事件写入。 */ }
  }
  // 不切走正文焦点。捕获这一次复制，避免快捷键处理再写回原始换行。
  let written = false
  const write = (event: ClipboardEvent) => {
    event.preventDefault()
    event.stopPropagation()
    if (!event.clipboardData) return
    event.clipboardData.setData('text/plain', text)
    written = true
  }
  document.addEventListener('copy', write, true)
  try {
    return document.execCommand('copy') && written
  } catch {
    return false
  } finally {
    document.removeEventListener('copy', write, true)
  }
}

type SelectionMenuProps = {
  pane: RefObject<HTMLElement | null>
  ocr: OcrText
  range: OcrRange
  caret?: RefObject<{ selectionRects(): DOMRect[] } | null>
  onClose: () => void
  onSearch: (text: string) => void
  onProofread?: () => void
}

export function SelectionMenu({ pane, ocr, range, caret, onClose, onSearch, onProofread }: SelectionMenuProps) {
  const menu = useRef<HTMLDivElement>(null)
  const [copyFailed, setCopyFailed] = useState(false)
  const [position, setPosition] = useState<ReturnType<typeof menuPosition> | null>(null)
  const orientation = caret ? 'horizontal' : 'vertical'

  useLayoutEffect(() => {
    const toolbar = menu.current!
    const area = pane.current?.querySelector<HTMLElement>(caret ? 'textarea' : '.ocr-render')
    if (!area) return
    const cells = caret ? [] : [...area.querySelectorAll('[data-cell-id][data-selected]')]
    const update = () => {
      const rects = caret?.current?.selectionRects() ?? cells.map(cell => cell.getBoundingClientRect())
      const anchor = visibleSelection(rects, area.getBoundingClientRect())
      setPosition(anchor && menuPosition(anchor, toolbar.getBoundingClientRect(),
        { width: window.innerWidth, height: window.innerHeight }, orientation))
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(toolbar)
    observer.observe(area)
    const sheet = area.querySelector('.ocr-sheet')
    if (sheet) observer.observe(sheet)
    area.addEventListener('scroll', update)
    window.addEventListener('resize', update)
    document.fonts.addEventListener('loadingdone', update)
    return () => {
      observer.disconnect()
      area.removeEventListener('scroll', update)
      window.removeEventListener('resize', update)
      document.fonts.removeEventListener('loadingdone', update)
    }
  }, [pane, range, caret, orientation])

  const text = selectionText(ocr, range)
  const copy = async () => {
    if (await copyText(text.copy)) onClose()
    else setCopyFailed(true)
  }
  const search = () => {
    onClose()
    onSearch(text.search)
  }
  const actions = [
    { label: copyFailed ? '复制失败' : '复制', icon: Copy, run: text.copy ? copy : undefined },
    { label: '搜索', icon: Search, run: text.search.trim() ? search : undefined },
    { label: '分享', icon: Share2 },
    { label: '校对勘误', icon: PencilLine, run: onProofread && (() => { onClose(); onProofread() }) },
  ]

  // 移出滚动区和面板的过渡层，避免浮层被裁掉。按下按钮时保持正文焦点和选区。
  return createPortal(
    <div ref={menu} className="menu-surface selection-menu" role="toolbar" aria-label="选中文本操作"
      aria-orientation={orientation} data-side={position?.side}
      style={position ? { left: position.left, top: position.top, '--arrow': position.arrow + 'px' } as CSSProperties
        : { visibility: 'hidden' }}
      onPointerDown={event => event.preventDefault()} onClick={event => event.stopPropagation()}>
      {actions.map(({ label, icon: Icon, run }) => (
        <button key={label} className="menu-item" type="button" aria-disabled={!run} disabled={!run}
          tabIndex={-1} onClick={run}>
          <Icon aria-hidden="true" />
          {label}
        </button>
      ))}
    </div>, document.body,
  )
}
