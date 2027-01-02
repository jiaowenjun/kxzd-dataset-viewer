import { Copy, PencilLine, Search } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { selectionText, type OcrRange, type OcrText } from './ocr-selection'
import { handlePosition, visibleMenuPosition } from './selection-menu-position'
import { attachSelectionMenuTouch } from './touch-selection'
import { useUiText } from './ui-locale'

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

type SelectionOverlayProps = {
  whole?: string
  menuOpen: boolean
  touch: boolean
  pane: RefObject<HTMLElement | null>
  ocr: OcrText
  range: OcrRange
  caret?: RefObject<{ selectionRects(): DOMRect[] } | null>
  onClose: () => void
  onSearch: (text: string) => void
  onProofread?: () => void
}

export function SelectionOverlay({ menuOpen, touch, pane, ocr, range, whole, caret, onClose, onSearch, onProofread }: SelectionOverlayProps) {
  const menu = useRef<HTMLDivElement>(null)
  const handles = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState<ReturnType<typeof visibleMenuPosition>>(null)
  const orientation = caret ? 'horizontal' : 'vertical'

  useLayoutEffect(() => {
    const toolbar = menu.current
    const viewport = window.visualViewport
    const host = pane.current
    const scan = host?.classList.contains('scan-pane')
    const area = scan ? host : host?.querySelector<HTMLElement>(caret ? 'textarea' : '.ocr-render')
    if (!host || !area) return
    const cells = caret ? [] : [...area.querySelectorAll<HTMLElement>(scan ? '.ocr-highlight polygon' : '[data-cell-id][data-selected]')]
    if (touch) {
      const order = (cell: HTMLElement) => ocr.cells.get(cell.dataset.cellId!)!.start
      cells.sort((a, b) => order(a) - order(b))
    }
    const update = () => {
      const rects = caret?.current?.selectionRects() ?? cells.map(cell => cell.getBoundingClientRect())
      const clip = area.getBoundingClientRect()
      const targets = []
      if (handles.current) {
        const origin = host.getBoundingClientRect()
        const lines = rects.filter(rect => rect.width && rect.height)
        for (const handle of handles.current.querySelectorAll<HTMLElement>('[data-handle]')) {
          const start = handle.dataset.handle === 'start'
          const rect = lines.at(start ? 0 : -1)
          const pos = rect && handlePosition(rect, clip, orientation, start)
          handle.hidden = !pos
          if (!pos) continue
          targets.push(pos)
          handle.style.left = `${pos.x - origin.left}px`
          handle.style.top = `${pos.y - origin.top}px`
          handle.style.setProperty('--length', `${pos.length}px`)
        }
      }
      if (!toolbar) return
      setPosition(visibleMenuPosition(rects, clip, { width: toolbar.offsetWidth, height: toolbar.offsetHeight },
        viewport ?? { offsetLeft: 0, offsetTop: 0, width: window.innerWidth, height: window.innerHeight }, orientation, targets))
    }
    update()
    const observer = new ResizeObserver(update)
    if (toolbar) observer.observe(toolbar)
    observer.observe(area)
    const sheet = area.querySelector('.ocr-sheet')
    if (sheet) observer.observe(sheet)
    area.addEventListener('scroll', update)
    viewport?.addEventListener('scroll', update)
    viewport?.addEventListener('resize', update)
    window.addEventListener('resize', update)
    document.fonts.addEventListener('loadingdone', update)
    return () => {
      observer.disconnect()
      area.removeEventListener('scroll', update)
      viewport?.removeEventListener('scroll', update)
      viewport?.removeEventListener('resize', update)
      window.removeEventListener('resize', update)
      document.fonts.removeEventListener('loadingdone', update)
    }
  }, [pane, range, caret, orientation, ocr, menuOpen, touch])

  return <>
    {touch && <div className="selection-handles" ref={handles} data-orientation={orientation} aria-hidden="true">
      <span data-handle="start" />
      <span data-handle="end" />
    </div>}
    {menuOpen && <SelectionMenu {...{ menu, position, orientation, ocr, range, whole, onClose, onSearch, onProofread }} />}
  </>
}

function SelectionMenu({ menu, position, orientation, ocr, range, whole, onClose, onSearch, onProofread }:
  Pick<SelectionOverlayProps, 'whole' | 'ocr' | 'range' | 'onClose' | 'onSearch' | 'onProofread'> & {
    menu: RefObject<HTMLDivElement | null>
    position: ReturnType<typeof visibleMenuPosition>
    orientation: 'horizontal' | 'vertical'
  }) {
  const [copyFailed, setCopyFailed] = useState(false)
  const t = useUiText()

  useLayoutEffect(() => attachSelectionMenuTouch(menu.current!), [menu])

  const text = whole ? { copy: whole, search: whole } : selectionText(ocr, range)
  const copy = async () => {
    if (await copyText(text.copy)) onClose()
    else setCopyFailed(true)
  }
  const search = () => {
    onClose()
    onSearch(text.search)
  }
  const actions = [
    { label: copyFailed ? '複製失敗' : '複製', icon: Copy, run: text.copy ? copy : undefined },
    { label: '搜尋', icon: Search, run: text.search.trim() ? search : undefined },
    { label: '勘誤', icon: PencilLine, run: onProofread && (() => { onClose(); onProofread() }) },
  ]

  // 移出滚动区和面板的过渡层，避免浮层被裁掉。按下按钮时保持正文焦点和选区。
  return createPortal(
    <div ref={menu} className="menu-surface selection-menu" role="toolbar" aria-label={t('選取文字操作')}
      aria-orientation={orientation} data-side={position?.side}
      style={position ? { left: position.left, top: position.top, scale: position.scale, '--arrow': position.arrow + 'px' } as CSSProperties
        : { visibility: 'hidden' }}
      onMouseDown={event => event.preventDefault()} onClick={event => event.stopPropagation()}>
      {actions.map(({ label, icon: Icon, run }) => (
        <button key={label} className="menu-item" type="button" aria-disabled={!run} disabled={!run}
          tabIndex={-1} onClick={run}>
          <Icon aria-hidden="true" />
          {t(label)}
        </button>
      ))}
    </div>, document.body,
  )
}
