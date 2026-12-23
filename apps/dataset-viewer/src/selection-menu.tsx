import { Copy, PencilLine, Search, Share2 } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import type { OcrRange } from './ocr-selection'
import { menuPosition, visibleSelection } from './selection-menu-position'

const actions = [
  { label: '复制', icon: Copy },
  { label: '搜索', icon: Search },
  { label: '分享', icon: Share2 },
  { label: '校对勘误', icon: PencilLine },
]

type SelectionMenuProps = {
  pane: RefObject<HTMLElement | null>
  range: OcrRange
  caret?: RefObject<{ selectionRects(): DOMRect[] } | null>
}

export function SelectionMenu({ pane, range, caret }: SelectionMenuProps) {
  const menu = useRef<HTMLDivElement>(null)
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

  // 移出滚动区和面板的过渡层，避免浮层被裁掉。占位项暂不接手正文的焦点和快捷键。
  return createPortal(
    <div ref={menu} className="menu-surface selection-menu" role="toolbar" aria-label="选中文本操作"
      aria-orientation={orientation} data-side={position?.side}
      style={position ? { left: position.left, top: position.top, '--arrow': position.arrow + 'px' } as CSSProperties
        : { visibility: 'hidden' }}
      onPointerDown={event => event.preventDefault()} onClick={event => event.stopPropagation()}>
      {actions.map(({ label, icon: Icon }) => (
        <button key={label} className="menu-item" type="button" aria-disabled="true" tabIndex={-1}>
          <Icon aria-hidden="true" />
          {label}
        </button>
      ))}
    </div>, document.body,
  )
}
