import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { highlight, searchSnippet, type SearchHit, type SearchIndex } from './search'
import { scrollForRow, virtualLayout } from './search-virtual'
import { tocPath, type TocNode } from './toc'
import type { BookSearch } from './use-book-search'
import { useToolbarMenu } from './use-toolbar-menu'
import { useUiText } from './ui-locale'
import { SEARCH_SCROLL_GAP_MS, searchDiagnostics } from './search-diagnostics'

// 片段取命中前后各这么多字，放不下的在两行里截去。
const BEFORE = 22
const AFTER = 34

// 结果所在的卷与部（如「子集上 · 一部」）；總目、補遺各卷只到卷名，目录最前面的页算卷首。
const heading = (path: TocNode[]) =>
  path.length > 2 ? `${path.at(-2)!.title} · ${path.at(-1)!.title}` : path.at(-1)?.title ?? '卷首'

// 结果列表只挂载视口及上下缓冲行。真实行高由 ResizeObserver 回写；
// 滚动条总高度和方向键定位都按同一份偏移表计算，避免只渲染一部分后跳页。
function SearchResultList({ hits, active, toc, book, needle, id, label, note, center, onChoose, onLoadMore, loadMoreLabel }: {
  hits: readonly SearchHit[]
  active: number
  toc: TocNode[]
  book: SearchIndex
  needle: string
  id: string
  label: string
  note?: string
  center: boolean
  onChoose: (hit: SearchHit) => void
  onLoadMore?: () => void
  loadMoreLabel?: string
}) {
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(0)
  const [heights, setHeights] = useState<ReadonlyMap<number, number>>(() => new Map())
  const layout = useMemo(
    () => virtualLayout(hits.length, heights, scrollTop, viewportHeight),
    [hits.length, heights, scrollTop, viewportHeight],
  )
  const layoutRef = useRef(layout)
  layoutRef.current = layout
  const heightsRef = useRef(heights)
  heightsRef.current = heights
  const scrollTopRef = useRef(0)
  const previousWindow = useRef({ start: layout.start, end: layout.end })
  const scroller = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)

  const partsOf = (hit: SearchHit) => searchSnippet(book, hit, needle.length, BEFORE, AFTER)
  const gloss = (text: string) => highlight(text, needle).map((part, i) => part.hit ? <mark key={i}>{part.text}</mark> : part.text)

  useEffect(() => {
    const element = scroller.current
    if (!element) return
    let frame = 0
    let traceFrame = 0
    let traceId = 0
    let idleTimer = 0
    let lastFrameAt = 0
    let traceStartedAt = 0
    let traceFrames = 0
    let lastFrameWindowStart = layoutRef.current.start
    let lastFrameWindowEnd = layoutRef.current.end
    let lastScrollTop = element.scrollTop
    const fontsStatus = () => typeof document === 'undefined' ? undefined : document.fonts?.status
    const frameState = () => {
      const current = layoutRef.current
      return {
        windowStart: current.start,
        windowEnd: current.end,
        domRows: current.end - current.start,
        scrollTop: lastScrollTop,
      }
    }
    const windowState = () => ({ ...frameState(), fontsStatus: fontsStatus() })
    const stopTrace = (reason: string) => {
      if (!traceId) return
      const now = performance.now()
      if (reason === 'idle' && now - lastFrameAt >= SEARCH_SCROLL_GAP_MS) {
        searchDiagnostics.scrollGap({
          ...windowState(),
          fromWindowStart: lastFrameWindowStart,
          fromWindowEnd: lastFrameWindowEnd,
          gapMs: now - lastFrameAt,
          sinceStartMs: now - traceStartedAt,
          framesObserved: traceFrames,
          reason: 'idle-pending-frame',
        })
      }
      cancelAnimationFrame(traceFrame)
      clearTimeout(idleTimer)
      searchDiagnostics.scrollEnded({ ...windowState(), reason })
      traceId = 0
    }
    const idleStop = () => {
      clearTimeout(idleTimer)
      idleTimer = window.setTimeout(() => stopTrace('idle'), 180)
    }
    const trace = (now: number) => {
      if (!traceId) return
      const frameMs = Math.max(0, now - lastFrameAt)
      lastFrameAt = now
      traceFrames++
      lastFrameWindowStart = layoutRef.current.start
      lastFrameWindowEnd = layoutRef.current.end
      searchDiagnostics.scrollFrame({ ...frameState(), frameMs })
      traceFrame = requestAnimationFrame(trace)
    }
    const read = () => {
      setViewportHeight(element.clientHeight)
      const top = element.scrollTop
      lastScrollTop = top
      scrollTopRef.current = top
      setScrollTop(top)
    }
    const onScroll = () => {
      lastScrollTop = element.scrollTop
      scrollTopRef.current = lastScrollTop
      if (!traceId) {
        traceId = searchDiagnostics.scrollStarted(windowState())
        if (traceId) {
          traceStartedAt = performance.now()
          lastFrameAt = traceStartedAt
          traceFrames = 0
          lastFrameWindowStart = layoutRef.current.start
          lastFrameWindowEnd = layoutRef.current.end
          traceFrame = requestAnimationFrame(trace)
        }
      }
      if (traceId) idleStop()
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        setScrollTop(scrollTopRef.current)
      })
    }
    read()
    element.addEventListener('scroll', onScroll, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(read)
    observer?.observe(element)
    return () => {
      if (frame) cancelAnimationFrame(frame)
      stopTrace('unmount')
      element.removeEventListener('scroll', onScroll)
      observer?.disconnect()
    }
  }, [])

  useEffect(() => {
    const element = list.current
    if (!element) return
    const rows = Array.from(element.querySelectorAll<HTMLElement>('.search-hit'))
    if (!rows.length) return
    const measure = (reason: 'mount' | 'resize') => {
      const startedAt = performance.now()
      const sizes = rows.flatMap(row => {
        const index = Number(row.dataset.index)
        const height = row.getBoundingClientRect().height
        return Number.isInteger(index) && height > 0 ? [[index, height] as const] : []
      })
      const previous = heightsRef.current
      const next = new Map(previous)
      let changed = 0
      for (const [index, height] of sizes) {
        if (next.get(index) === undefined || Math.abs(next.get(index)! - height) > 0.5) {
          next.set(index, height)
          changed++
        }
      }
      if (changed) {
        heightsRef.current = next
        setHeights(next)
      }
      searchDiagnostics.rowsMeasured({
        measureMs: performance.now() - startedAt,
        rows: rows.length,
        changed,
        reason,
        windowStart: layout.start,
        windowEnd: layout.end,
        domRows: layout.end - layout.start,
        scrollTop: scrollTopRef.current,
      })
    }
    measure('mount')
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(() => measure('resize'))
    rows.forEach(row => observer.observe(row))
    return () => observer.disconnect()
  }, [layout.start, layout.end])

  useEffect(() => {
    const previous = previousWindow.current
    if (previous.start === layout.start && previous.end === layout.end) return
    previousWindow.current = { start: layout.start, end: layout.end }
    searchDiagnostics.windowChanged({
      fromStart: previous.start,
      fromEnd: previous.end,
      windowStart: layout.start,
      windowEnd: layout.end,
      domRows: layout.end - layout.start,
      scrollTop: scrollTopRef.current,
      fontsStatus: typeof document === 'undefined' ? undefined : document.fonts?.status,
    })
  }, [layout.start, layout.end])

  useLayoutEffect(() => {
    const element = scroller.current
    if (!element || active < 0) return
    const reveal = () => {
      const target = scrollForRow(layoutRef.current, active, element.scrollTop, element.clientHeight, center)
      if (Math.abs(target - element.scrollTop) > 0.5) element.scrollTop = target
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
        data-window-start={layout.start} data-window-end={layout.end}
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
      {onLoadMore && <div className="search-more">
        <Button type="button" variant="outline" size="sm" onClick={onLoadMore}>{loadMoreLabel}</Button>
      </div>}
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
  const id = useId()
  const { needle, book, failed, retry, found, computation, canLoadMore, loadMore } = search

  const choose = (hit: SearchHit) => {
    chosen.current = true
    onSelect(hit)
    onOpenChange(false)
  }
  const edit = (value: string, details: { inputType?: string; composing?: boolean; data?: string } = {}) => {
    searchDiagnostics.input(value, details)
    onQueryChange(value)
    setActive(-1)
  }
  // Tab 只在搜索框与清除按钮之间来回：交给菜单会被拦下哪儿也去不了，交给浏览器又会逃出菜单。
  const tabBetween = (event: KeyboardEvent<HTMLElement>, to: RefObject<HTMLElement | null>) => {
    event.preventDefault()
    event.stopPropagation()
    to.current?.focus()
  }
  const keyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    // 搜索框里的按键不交给菜单：字符键会触发它给菜单项用的逐字跳转。
    event.stopPropagation()
    searchDiagnostics.key({
      key: event.key,
      code: event.code,
      keyCode: event.keyCode,
      repeat: event.repeat,
      composing: event.nativeEvent.isComposing,
    })
    if (event.key === 'Tab') return tabBetween(event, clear)
    // 输入法组字时的方向键、回车是给候选窗的。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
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
  // 记录新查询从输入到 React 提交、再到 WebKit 完成一帧的整段时间；同一 computation 只记一次。
  useLayoutEffect(() => {
    if (!open || !needle || !found || !computation) return
    const snapshot = () => {
      const results = document.querySelector('.search-menu .search-results') as HTMLElement | null
      const listbox = results?.querySelector('[role="listbox"]') as HTMLElement | null
      return {
        domRows: document.querySelectorAll('.search-menu .search-hit').length,
        windowStart: listbox?.dataset.windowStart === undefined ? undefined : Number(listbox.dataset.windowStart),
        windowEnd: listbox?.dataset.windowEnd === undefined ? undefined : Number(listbox.dataset.windowEnd),
        totalPages: found.total,
        shownPages: found.hits.length,
        fontsStatus: typeof document === 'undefined' ? undefined : document.fonts?.status,
        resultsScrollHeight: results?.scrollHeight,
        resultsClientHeight: results?.clientHeight,
      }
    }
    searchDiagnostics.searchComputed(needle, computation.id, {
      computeMs: computation.computeMs,
      indexedPages: computation.bookPages,
      textLength: computation.textLength,
      availablePages: computation.availablePages,
      totalPages: found.total,
      shownPages: found.hits.length,
    })
    searchDiagnostics.resultsCommit(needle, computation.id, snapshot())
    let first = 0
    let second = 0
    first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => {
        searchDiagnostics.resultsPaint(needle, computation.id, snapshot())
      })
    })
    return () => {
      cancelAnimationFrame(first)
      cancelAnimationFrame(second)
    }
  }, [open, needle, found, computation])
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
  useEffect(() => {
    restored.current = open && current >= 0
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
            aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
            value={query} onKeyDown={keyDown}
            onChange={event => {
              const native = event.nativeEvent as InputEvent
              edit(event.target.value, {
                inputType: native.inputType,
                composing: native.isComposing,
                data: typeof native.data === 'string' ? native.data.slice(0, 32) : undefined,
              })
            }}
            onCompositionStart={event => searchDiagnostics.composition('start', {
              data: event.data?.slice(0, 32), valueLength: event.currentTarget.value.length,
            })}
            onCompositionUpdate={event => searchDiagnostics.composition('update', {
              data: event.data?.slice(0, 32), valueLength: event.currentTarget.value.length,
            })}
            onCompositionEnd={event => searchDiagnostics.composition('end', {
              data: event.data?.slice(0, 32), valueLength: event.currentTarget.value.length,
            })} />
          {query && <button ref={clear} type="button" className="search-clear" aria-label={t('清除')}
            onKeyDown={event => { if (event.key === 'Tab') tabBetween(event, input) }}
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
            needle={needle} id={id} label={t('搜尋結果')} center={restored.current}
            note={found.total > found.hits.length ? t(`共 ${found.total} 頁命中，列出前 ${found.hits.length} 頁`) : undefined}
            onLoadMore={canLoadMore ? () => {
              loadMore()
              input.current?.focus({ preventScroll: true })
            } : undefined}
            loadMoreLabel={t('載入更多')}
            onChoose={choose} />
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
