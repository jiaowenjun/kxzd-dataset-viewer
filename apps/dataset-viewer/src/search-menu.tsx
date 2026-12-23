import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { Search, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { highlight, loadSearchIndex, searchBook, searchSnippet, type SearchHit, type SearchIndex } from './search'
import type { PageDirectory } from './catalog'
import { tocPath, type TocNode } from './toc'
import { useToolbarMenu } from './use-toolbar-menu'

// 结果至多列出这么多叶，按页码在前；命中的总叶数另行显示。
const HIT_LIMIT = 100
// 片段取命中前后各这么多字，放不下的在两行里截去。
const BEFORE = 22
const AFTER = 34

// 全书正文在第一次打开菜单时才载入；载入失败后可以重试。
function useSearchIndex(enabled: boolean, directory: PageDirectory | null, toc: TocNode[]) {
  const [state, setState] = useState<{ book?: SearchIndex; failed?: boolean }>({})
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let current = true
    loadSearchIndex(directory, toc).then(book => { if (current) setState({ book }) }, () => { if (current) setState({ failed: true }) })
    return () => { current = false }
  }, [enabled, attempt, directory, toc])
  return { ...state, retry: () => { setState({}); setAttempt(attempt + 1) } }
}

// 结果所在的卷与部（如「子集上 · 一部」）；總目、補遺各卷只到卷名，目录最前面的页算卷首。
const heading = (path: TocNode[]) =>
  path.length > 2 ? `${path.at(-2)!.title} · ${path.at(-1)!.title}` : path.at(-1)?.title ?? '卷首'

// 顶栏的「搜索」：下拉菜单里是搜索框，命中跟在下面列成一张表。
// 焦点留在搜索框里：上下方向键在结果间移动，回车打开当前结果；点一条同样跳页并收起。
// 结果行不走菜单项——菜单的逐字跳转和悬停都会把焦点挪出搜索框，打断输入。
export function SearchMenu({ directory, toc, available, open, onOpenChange, query, onQueryChange, onSelect }: {
  directory: PageDirectory | null
  toc: TocNode[]
  available: ReadonlySet<number>
  // 开合归 dataset-app.tsx 的 openMenu：五个菜单互斥，开一个时其余的关掉。
  open: boolean
  onOpenChange: (open: boolean) => void
  query: string
  onQueryChange: (value: string) => void
  // 选中一条结果：连同落在目标页上的那一截一起交出去，目标页据此把命中处选中。
  // atEnd：跨叶的命中在目标页上只有词头、落在页尾。
  onSelect: (page: number, needle: string, atEnd: boolean) => void
}) {
  // 当前高亮的结果行，-1 表示没有。
  const [active, setActive] = useState(-1)
  // 刚选了一条结果、菜单正在收起：卸载时焦点不回按钮，见 DropdownMenuContent 的 onCloseAutoFocus。
  const chosen = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const clear = useRef<HTMLButtonElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const id = useId()
  // 只在当前页目里有的页中查找；字词去掉空白，跨列的也能查到。
  const needle = query.replace(/\s+/gu, '')
  const { book, failed, retry } = useSearchIndex(open, directory, toc)
  const found = useMemo(() => book && needle ? searchBook(book, needle, available, HIT_LIMIT) : undefined,
    [book, needle, available])

  // 一条命中在各叶上的摘要：叶内的只有一段；跨叶的从起始叶起每叶一段，记在起始叶的名下。
  const partsOf = (hit: SearchHit) => searchSnippet(book!, hit, needle.length, BEFORE, AFTER)
  // 上下文里别处的同一字词也衬上底色；列出的命中本身（跨叶时是它落在这一叶上的那一截）必定衬上。
  const gloss = (text: string) => highlight(text, needle).map((part, i) => part.hit ? <mark key={i}>{part.text}</mark> : part.text)
  const choose = (hit: SearchHit) => {
    chosen.current = true
    const [part, ...rest] = partsOf(hit)
    onSelect(hit.page, part.match, rest.length > 0)
    onOpenChange(false)
  }
  const edit = (value: string) => {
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
    if (event.key === 'Tab') return tabBetween(event, clear)
    // 输入法组字时的方向键、回车是给候选窗的。
    if (event.nativeEvent.isComposing || event.keyCode === 229) return
    const { hits } = found ?? {}
    if (!hits?.length) return
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setActive(current => (Math.max(current, step < 0 ? 0 : -1) + step + hits.length) % hits.length)
    } else if (event.key === 'Enter') {
      event.preventDefault()
      choose(hits[Math.max(active, 0)])
    }
  }
  // 高亮的结果行滚进可视范围。
  useEffect(() => {
    if (active >= 0) list.current?.children[active]?.scrollIntoView({ block: 'nearest' })
  }, [active])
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
  const menu = useToolbarMenu(open, onOpenChange, closeFocus)
  // 收起时清掉高亮的结果行。盯着 open 而不挂在 onOpenChange 上：被别的菜单顶掉的那一次（见 useToolbarMenu）Radix 不回调。
  useEffect(() => { if (!open) setActive(-1) }, [open])

  return (
    <DropdownMenu open={menu.open} onOpenChange={menu.onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className="search-button" aria-label="搜索" aria-haspopup="dialog"
          title="搜索本书内容">
          <Search />
        </Button>
      </DropdownMenuTrigger>
      {/* 与目录菜单一样贴按钮左缘向下展开，高度至多到视口的七成：搜索框留在上面，结果在下面滚动。 */}
      <DropdownMenuContent key={menu.key} className="toolbar-menu search-menu" role="dialog" aria-label="搜索本书内容"
        align="start" sideOffset={12} collisionPadding={12} onCloseAutoFocus={menu.onCloseAutoFocus}>
        <div className="search-field">
          <Search aria-hidden="true" />
          <input ref={mountInput} type="text" role="combobox" aria-label="搜索本书内容" placeholder="搜索本书内容"
            aria-autocomplete="list" aria-expanded={!!found?.hits.length} aria-controls={found?.hits.length ? `${id}-hits` : undefined}
            aria-activedescendant={active >= 0 ? `${id}-${active}` : undefined}
            value={query} onChange={event => edit(event.target.value)} onKeyDown={keyDown} />
          {query && <button ref={clear} type="button" className="search-clear" aria-label="清除"
            onKeyDown={event => { if (event.key === 'Tab') tabBetween(event, input) }}
            onClick={() => { edit(''); input.current?.focus() }}>
            <X />
          </button>}
        </div>
        {failed ? (
          <p className="search-note" role="status">全书正文载入失败。<button type="button" className="search-retry" onClick={retry}>重试</button></p>
        ) : !needle ? null : !book ? (
          <p className="search-note" role="status">正在载入全书正文…</p>
        ) : !found?.total ? (
          <p className="search-note" role="status">没有找到「{needle}」</p>
        ) : (
          <div className="search-results">
            <div ref={list} role="listbox" id={`${id}-hits`} aria-label="搜索结果">
              {found.hits.map((hit, at) => {
                const parts = partsOf(hit)
                // 跨叶的命中页码写作「312–313」：从起始叶到收尾叶。
                const last = parts.at(-1)!.page
                return (
                  <div key={hit.page} id={`${id}-${at}`} role="option" aria-selected={at === active} className="search-hit"
                    onPointerMove={() => setActive(at)} onClick={() => choose(hit)}>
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
            {found.total > found.hits.length &&
              <p className="search-note">共 {found.total} 页命中，列出前 {found.hits.length} 页</p>}
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
