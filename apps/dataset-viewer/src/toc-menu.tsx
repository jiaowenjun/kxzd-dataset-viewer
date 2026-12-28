import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react'
import { ChevronRight, ListTree } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { stageTocRows, tocRows, tocSideStep, tocTrail, TOC_ANIMATION_MS, type StagedRow, type TocNode, type TocRow } from './toc'
import { useToolbarMenu } from './use-toolbar-menu'
import { useUiText } from './ui-locale'

// 顶栏的「目录」：下拉菜单里按 集 → 卷 → 部 列出全书，放不下时在菜单内滚动。
// 每次打开都定位到当前页：当前页所在的集、卷展开，它所在的条目高亮、取得焦点并滚进可视范围。
// 行首箭头展开／收起；点行内文字跳到该页（集、卷进卷首页，部进该部首叶）并收起菜单。
// 上下方向键沿用菜单的逐行移焦，左右方向键展开／收起并回到父行；折叠过渡的编排见 toc.ts 的 stageTocRows。
export function TocMenu({ toc, available, page, open, onOpenChange, onSelect }: {
  toc: TocNode[]
  available: ReadonlySet<number>
  // 当前页。
  page: number
  // 开合归 dataset-app.tsx 的 openMenu：五个菜单互斥，开一个时其余的关掉。
  open: boolean
  onOpenChange: (open: boolean) => void
  onSelect: (page: number) => void
}) {
  // 展开状态跨次打开保留；没展开过的只列第一层。
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const rows = useMemo(() => tocRows(toc, expanded), [toc, expanded])
  const [staged, setStaged] = useState<StagedRow[]>(rows)
  const items = useRef<(HTMLElement | null)[]>([])
  // 当前页在目录里的位置：从根到最深的一项（如 子集 → 子集上 → 一部）。
  const trail = useMemo(() => tocTrail(toc, page), [toc, page])

  // 新出现的行先以「高 0、透明」挂上，隔两帧放开，行高与透明度的过渡由此起步；撤下的行留到过渡结束再卸载。
  useEffect(() => {
    setStaged(current => stageTocRows(rows, current))
    let inner = 0
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setStaged(current => current.some(row => row.state === 'entering')
        ? current.map(row => row.state === 'entering' ? { ...row, state: undefined } : row) : current))
    })
    const removal = setTimeout(() => setStaged(current => current.some(row => row.state === 'removing')
      ? current.filter(row => row.state !== 'removing') : current), TOC_ANIMATION_MS)
    return () => { cancelAnimationFrame(outer); cancelAnimationFrame(inner); clearTimeout(removal) }
  }, [rows])

  const set = (id: string, open: boolean) => setExpanded(current => {
    if (current.has(id) === open) return current
    const next = new Set(current)
    if (open) next.add(id)
    else next.delete(id)
    return next
  })
  const sideKey = (event: KeyboardEvent<HTMLDivElement>, index: number) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    const step = tocSideStep(staged, index, event.key)
    if (step.expand === undefined && step.collapse === undefined && step.focus === undefined) return
    event.preventDefault()
    if (step.expand) set(step.expand, true)
    if (step.collapse) set(step.collapse, false)
    if (step.focus !== undefined) items.current[step.focus]?.focus()
  }
  // 点在行首箭头上只展开／收起：拦下选中，菜单保持打开。
  const twistie = (event: MouseEvent<HTMLDivElement>, row: TocRow) => {
    if (!(event.target as Element).closest('.toc-twistie')) return
    event.preventDefault()
    set(row.id, !row.open)
  }
  // 与顶栏的「搜索」同组（dataset-app.tsx），这里只出自己的菜单。
  // 打开时把当前页所在的集、卷并入展开状态，赶在菜单内容挂上之前：目录一出来就停在当前页这一层。
  // 行直接按展开后的样子列出，不做展开过渡（过渡要从上一帧的行起步，而上一帧还没有菜单）。
  const t = useUiText()
  const menu = useToolbarMenu(open, next => {
    if (next) {
      const merged = new Set(expanded)
      for (const { id } of trail) merged.add(id)
      if (merged.size !== expanded.size) {
        setExpanded(merged)
        setStaged(tocRows(toc, merged))
      }
    }
    onOpenChange(next)
  })
  // 当前页所在的条目：沿途还列在目录里的最深一行——它上面收起时，由收起的那一行顶着。
  const current = trail.filter(({ id }) => staged.some(row => row.id === id)).at(-1)?.id
  // 菜单打开后定位到当前页那一行：焦点落在它上面，并把它滚进可视范围（已在可视范围内不动，否则滚到正中）。
  // 按容器元素本身记（Radix 的 Portal 晚一轮才把内容挂到 body 下，挂在 open 上的副作用那时还读不到它）：挂上就做，卸下就收。
  // 这时 Radix 已经把焦点放进了菜单、按默认落在第一行；目录滚走之后第一行是看不见的，所以把焦点挪到当前行，不跟着滚动。
  // 菜单的高度上限要等定位之后才定下来，所以盯着尺寸，限高落定了再滚，只滚这一次；位置取布局值（offsetTop），不受打开动画缩放的影响。
  const [list, setList] = useState<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!list) return
    list.querySelector<HTMLElement>('[aria-current="page"]')?.focus({ preventScroll: true })
    const observer = new ResizeObserver(() => {
      // 还没限高时整份目录都看得见，不用滚。
      if (list.scrollHeight <= list.clientHeight) return
      const row = list.querySelector<HTMLElement>('[aria-current="page"]')
      const first = list.querySelector<HTMLElement>('.toc-row')
      if (row && first) {
        const top = row.offsetTop - first.offsetTop
        const { scrollTop, clientHeight } = list
        if (top < scrollTop || top + row.offsetHeight > scrollTop + clientHeight)
          list.scrollTop = top - (clientHeight - row.offsetHeight) / 2
      }
      observer.disconnect()
    })
    observer.observe(list)
    return () => observer.disconnect()
  }, [list])

  const select = (row: TocRow) => (event: Event) => {
    if (!available.has(row.node.page)) return event.preventDefault()
    onSelect(row.node.page)
  }

  return (
    <DropdownMenu open={menu.open} onOpenChange={menu.onOpenChange}>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="ghost" size="icon-sm" className="toc-button" aria-label={t('目錄')}
          title={t('目錄：按集、卷、部跳至')}>
          <ListTree />
        </Button>
      </DropdownMenuTrigger>
      {/* 菜单贴按钮左缘向下展开，窄窗口里自动避让；高度至多到视口的七成，其余在菜单内滚动。 */}
      <DropdownMenuContent key={menu.key} ref={setList} className="toolbar-menu toc-menu" aria-label={t('目錄')} align="start" sideOffset={12} collisionPadding={12}
        onCloseAutoFocus={menu.onCloseAutoFocus}>
        {staged.map((row, index) => {
          const branch = !!row.node.children
          const missing = !available.has(row.node.page)
          return (
            <DropdownMenuItem key={row.id} ref={element => { items.current[index] = element }}
              className="toc-row" data-depth={row.depth} data-missing={missing ? 'true' : undefined}
              data-entering={row.state === 'entering' ? 'true' : undefined}
              data-removing={row.state === 'removing' ? 'true' : undefined}
              aria-expanded={branch ? row.open : undefined} aria-current={row.id === current ? 'page' : undefined}
              title={missing ? t('這一頁不在當前的頁目裡') : undefined}
              onClick={event => twistie(event, row)} onKeyDown={event => sideKey(event, index)} onSelect={select(row)}>
              <span className="toc-twistie" aria-hidden="true">{branch && <ChevronRight className="size-4" />}</span>
              <span className="toc-label">{row.node.title}</span>
              <span className="toc-page">{row.node.page}</span>
            </DropdownMenuItem>
          )
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
