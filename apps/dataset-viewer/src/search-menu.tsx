import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { highlight, searchSnippet, type SearchHit, type SearchIndex } from './search'
import { rowOffsets, scrollForRow, virtualLayout } from './search-virtual'
import { tocPath, type TocNode } from './toc'
import type { BookSearch } from './use-book-search'
import { useToolbarMenu } from './use-toolbar-menu'
import { useUiText } from './ui-locale'

// 片段取命中前后各这么多字，放不下的在两行里截去。
const BEFORE = 22
const AFTER = 34

// 结果所在的卷与部（如「子集上 · 一部」）；總目、補遺各卷只到卷名，目录最前面的页算卷首。
const heading = (path: TocNode[]) =>
  path.length > 2 ? `${path.at(-2)!.title} · ${path.at(-1)!.title}` : path.at(-1)?.title ?? '卷首'

// 结果列表只挂载视口及上下缓冲行。真实行高由 ResizeObserver 回写；
// 滚动条总高度和方向键定位都按同一份偏移表计算，避免只渲染一部分后跳页。
function SearchResultList({ hits, active, toc, book, needle, id, label, note, center, input, onChoose }: {
  hits: readonly SearchHit[]
  active: number
  toc: TocNode[]
  book: SearchIndex
  needle: string
  id: string
  label: string
  note?: string
  center: boolean
  input: RefObject<HTMLInputElement | null>
  onChoose: (hit: SearchHit) => void
}) {
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [heights, setHeights] = useState<ReadonlyMap<number, number>>(() => new Map())
  const offsets = useMemo(() => rowOffsets(hits.length, heights), [hits.length, heights])
  const layout = virtualLayout(offsets, scrollTop, viewportHeight)
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const heightsRef = useRef(heights)
  heightsRef.current = heights
  const scrollTopRef = useRef(0)
  const scroller = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const partsOf = (hit: SearchHit) => searchSnippet(book, hit, needle.length, BEFORE, AFTER)
  const gloss = (text: string) => highlight(text, needle).map((part, i) => part.hit ? <mark key={i}>{part.text}</mark> : part.text)

  useEffect(() => {
    const element = scroller.current
    if (!element) return
    let frame = 0
    const read = () => {
      setViewportHeight(element.clientHeight)
      scrollTopRef.current = element.scrollTop
      setScrollTop(scrollTopRef.current)
    }
    const onScroll = () => {
      scrollTopRef.current = element.scrollTop
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const previous = layoutRef.current
        const next = virtualLayout(previous.offsets, scrollTopRef.current, previous.viewport)
        if (next.start !== previous.start || next.end !== previous.end) setScrollTop(scrollTopRef.current)
      })
    }
    read()
    element.addEventListener('scroll', onScroll, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(read)
    observer?.observe(element)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      element.removeEventListener('scroll', onScroll)
      observer?.disconnect()
    }
  }, [])

  useEffect(() => {
    const element = list.current
    if (!element) return
    const rows = Array.from(element.querySelectorAll<HTMLElement>('.search-hit'))
    if (!rows.length) return
    const measure = (entries?: ResizeObserverEntry[]) => {
      const previous = heightsRef.current
      let next: Map<number, number> | undefined
      for (const entry of entries ?? rows.map(target => ({ target, borderBoxSize: undefined }))) {
        const row = entry.target as HTMLElement
        const index = Number(row.dataset.index)
        // 菜单有缩放动画，读布局盒尺寸，以免把变换后的视觉高度写回。
        const height = entry.borderBoxSize?.[0]?.blockSize ?? row.offsetHeight
        if (height > 0 && Math.abs((previous.get(index) ?? 0) - height) > 0.5) {
          next ??= new Map(previous)
          next.set(index, height)
        }
      }
      if (next) {
        heightsRef.current = next
        setHeights(next)
        setScrollTop(scrollTopRef.current)
      }
    }
    if (typeof ResizeObserver === 'undefined') return measure()
    const observer = new ResizeObserver(measure)
    rows.forEach(row => observer.observe(row))
    return () => observer.disconnect()
  }, [layout.start, layout.end])

  // 选中行滚出虚拟窗口后，不能再让读屏器引用已卸载的节点。
  useLayoutEffect(() => {
    const field = input.current
    if (!field || active < layout.start || active >= layout.end) return
    field.setAttribute('aria-activedescendant', `${id}-${active}`)
    return () => field.removeAttribute('aria-activedescendant')
  }, [active, id, input, layout.start, layout.end])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || active < 0) return
    const reveal = () => {
      const target = scrollForRow(layoutRef.current, active, element.scrollTop, element.clientHeight, center)
      if (Math.abs(target - element.scrollTop) > 0.5) {
        element.scrollTop = target
        scrollTopRef.current = element.scrollTop
        setScrollTop(element.scrollTop)
      }
    }
    if (element.scrollHeight > element.clientHeight) {
      reveal()
      return
    }
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => {
      if (element.scrollHeight <= element.clientHeight) return
      reveal()
      observer.disconnect()
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [active, center])

  return (
    <div className="search-results" ref={scroller}>
      <div ref={list} role="listbox" id={`${id}-hits`} aria-label={label}
        style={{ paddingTop: layout.top, paddingBottom: layout.bottom }}>
        {hits.slice(layout.start, layout.end).map((hit, offset) => {
          const at = layout.start + offset
          const parts = partsOf(hit)
          // 跨叶的命中页码写作「312–313」：从起始叶到收尾叶。
          const last = parts.at(-1)!.page
          return (
            <div key={hit.page} id={`${id}-${at}`} role="option" aria-selected={at === active}
              aria-posinset={at + 1} aria-setsize={hits.length} data-index={at} data-first={at === 0 ? 'true' : undefined}
              className="search-hit" onClick={() => onChoose(hit)}>
              <span className="search-hit-head">
                <span className="search-hit-heading">{heading(tocPath(toc, hit.page))}</span>
                <span className="search-hit-page">{hit.page}{last !== hit.page && `–${last}`}</span>
              </span>
              <span className="search-hit-text">
                {parts.map((part, i) => <Fragment key={part.page}>
                  {/* 跨叶的命中在这里翻页：灰底的小块是接下去的那一叶。 */}
                  {i > 0 && <span className="search-break">{part.page}</span>}
                  {part.lead && '…'}
                  {gloss(part.before)}
                  <mark>{part.match}</mark>
                  {gloss(part.after)}
                  {part.tail && '…'}
                </Fragment>)}
              </span>
            </div>
          )
        })}
      </div>
      {note && <p className="search-note">{note}</p>}
    </div>
  )
}

// 顶栏的「搜索」：下拉菜单里是搜索框，命中跟在下面列成一张表。
// 焦点留在搜索框里：上下方向键在结果间移动，回车打开当前结果；点一条同样跳页并收起。
// 再打开时，高亮落在当前选中的那一条上（顶栏中间的前后按钮跳到的也算，见 dataset-app.tsx）。
// 悬停只衬一层比高亮淡的底色（dataset.css 的 .search-hit:hover），不挪动高亮。
// 结果行不走菜单项——菜单的逐字跳转和悬停都会把焦点挪出搜索框，打断输入。
export function SearchMenu({ search, toc, open, onOpenChange, query, onQueryChange, current, onSelect }: {
  // 全书检索的状态（dataset-app.tsx 的 useBookSearch）：正文、字词与命中，与顶栏中间的前后按钮共用。
  search: BookSearch
  toc: TocNode[]
  // 开合归 dataset-app.tsx 的 openMenu：五个菜单互斥，开一个时其余的关掉。
  open: boolean
  onOpenChange: (open: boolean) => void
  query: string
  onQueryChange: (value: string) => void
  // 当前选中的结果在列表里的序号，-1 表示没有：打开时高亮落在它上面。
  current: number
  // 选中一条结果，跳页与选中命中处都归 dataset-app.tsx。
  onSelect: (hit: SearchHit) => void
}) {
  // 当前高亮的结果行，-1 表示没有。
  const [active, setActive] = useState(-1)
  // 高亮行是打开时恢复出来的那一条：它不在可视范围就滚到正中（同目录菜单），方向键移到的行只滚到刚好可见。
  const restored = useRef(false)
  // 刚选了一条结果、菜单正在收起：卸载时焦点不回按钮，见 DropdownMenuContent 的 onCloseAutoFocus。
  const chosen = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const clear = useRef<HTMLButtonElement>(null)
  // 组字期间保留原结果，提交候选字后再检索。
  const composing = useRef(false)
  const [draft, setDraft] = useState<string | null>(null)
  const id = useId()
  const { needle, book, failed, retry, found } = search

  const choose = (hit: SearchHit) => {
    chosen.current = true
    onSelect(hit)
    onOpenChange(false)
  }
  const edit = (value: string) => {
    onQueryChange(value)
    setActive(-1)
  }
  // Radix 拦截 Tab，在现有控件间按正向、反向循环。
  const tabBetween = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Tab') return
    event.preventDefault()
    event.stopPropagation()
    const next = event.currentTarget === input.current ? clear.current : input.current
    next?.focus()
  }
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 搜索框里的按键不交给菜单：字符键会触发它给菜单项用的逐字跳转。
    event.stopPropagation()
    if (event.key === 'Tab') return tabBetween(event)
    // 输入法组字时的方向键、回车是给候选窗的。
    if (composing.current || event.nativeEvent.isComposing || event.keyCode === 229) return
    const { hits } = found ?? {}
    if (!hits?.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      restored.current = false
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(current => (Math.max(current, step < 0 ? 0 : -1) + step + hits.length) % hits.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(hits[Math.max(active, 0)])
    }
  }
  // 菜单每次打开都重新挂上输入框，比 open 晚一拍：在挂上的那一刻把焦点落进去，原有字词全选，
  // 直接输入就是新的查找。焦点已在菜单里，Radix 就不再把它挪到菜单容器上。
  // 回调须保持稳定：每次渲染都换一个的话，重渲染时 React 会重新挂引用，把正在输入的字词又全选一遍。
  const mountInput = useCallback((element: HTMLInputElement | null) => {
    input.current = element
    if (element) {
      element.focus({ preventScroll: true })
      element.select()
    }
  }, [])

  // 菜单卸载时的焦点去向：Radix 默认把焦点还给按钮。选了结果时，目标页的正文面板可能已经接过焦点
  // （纯文本的文本框在正文到达时聚焦并选好命中处），再被拉回按钮，文本框失焦，WebKit 就不画它的选区了。
  // 已有别处接过焦点就留着；面板还没接手（正文载入慢、面板关着）时照常回到按钮，正文到了面板自己再聚焦。
  const closeFocus = (event: Event) => {
    if (!chosen.current) return
    chosen.current = false
    if (document.activeElement !== document.body) event.preventDefault()
  }
  const t = useUiText()
  const menu = useToolbarMenu(open, onOpenChange, closeFocus)
  // 收起时清掉高亮的结果行。盯着 open 而不挂在 onOpenChange 上：被别的菜单顶掉的那一次（见 useToolbarMenu）Radix 不回调。
  // 打开时高亮落在当前选中的那一条上（序号由 dataset-app.tsx 交来）：方向键从它接着走，回车仍是它。
  useLayoutEffect(() => {
    restored.current = open && current >= 0
    if (!open) {
      composing.current = false
      setDraft(null)
    }
    setActive(open ? current : -1)
  }, [open])

  return (
    <DropdownMenu open={menu.open} onOpenChange={menu.onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className="search-button" aria-label={t('搜尋')} aria-haspopup="dialog"
          title={t('搜尋本書內容')}>
          <Search />
        </Button>
      </DropdownMenuTrigger>
      {/* 与目录菜单一样贴按钮左缘向下展开，高度至多到视口的七成：搜索框留在上面，结果在下面滚动。 */}
      <DropdownMenuContent key={menu.key} className="toolbar-menu search-menu" role="dialog" aria-label={t('搜尋本書內容')}
        align="start" sideOffset={12} collisionPadding={12} onCloseAutoFocus={menu.onCloseAutoFocus}>
        <div className="search-field">
          <Search aria-hidden="true" />
          <input ref={mountInput} type="text" role="combobox" aria-label={t('搜尋本書內容')} placeholder={t('搜尋本書內容')}
            aria-autocomplete="list" aria-expanded={!!found?.hits.length} aria-controls={found?.hits.length ? `${id}-hits` : undefined}
            value={draft ?? query} onKeyDown={keyDown}
            onChange={event => {
              if (composing.current) {
                setDraft(event.currentTarget.value)
                return
              }
              edit(event.currentTarget.value)
            }}
            onCompositionStart={event => {
              composing.current = true
              setDraft(event.currentTarget.value)
            }}
            onCompositionEnd={event => {
              if (composing.current) {
                composing.current = false
                setDraft(null)
                edit(event.currentTarget.value)
              }
            }} />
          {query && <button ref={clear} type="button" className="search-clear" aria-label={t('清除')}
            onKeyDown={tabBetween}
            onClick={() => { edit(''); input.current?.focus() }}>
            <X />
          </button>}
        </div>
        {failed ? (
          <p className="search-note" role="status">{t('全書正文載入失敗。')}<button type="button" className="search-retry" onClick={retry}>{t('重試')}</button></p>
        ) : !needle ? null : !book ? (
          <p className="search-note" role="status">{t('正在載入全書正文…')}</p>
        ) : !found?.total ? (
          <p className="search-note" role="status">{t(`沒有找到「${needle}」`)}</p>
        ) : (
          <SearchResultList key={needle} hits={found.hits} active={active} toc={toc} book={book!}
            input={input}
            needle={needle} id={id} label={t('搜尋結果')} center={restored.current}
            note={found.total > found.hits.length ? t(`共 ${found.total} 頁命中，列出前 ${found.hits.length} 頁`) : undefined}
            onChoose={choose} />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
