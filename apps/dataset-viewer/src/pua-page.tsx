import { ArrowDown, ArrowUp, ChevronDown, ChevronRight, Search, Type, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import { Button } from '@/components/ui/button'
import { ButtonGroup, ButtonGroupSeparator } from '@/components/ui/button-group'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { useHomeTheme } from './home-page'
import { PuaCrops } from './pua-crops'
import { puaIndex } from './pua-data'
import {
  DEFAULT_PUA_FILTERS, PUA_ID_PARAM, defaultPuaOrder, puaHref, puaReaderHref, readPuaFilters, visiblePuaGroups,
  type PuaFilters, type PuaOccurrence, type PuaSort,
} from './pua-query'
import { SiteHeader } from './site-header'
import { useGujiFonts } from './use-guji-fonts'
import { useUiText } from './ui-locale'
import './pua-page.css'

const SORTS = [['page', '頁碼'], ['codepoint', '碼位']] as const

export function occurrenceKey(item: PuaOccurrence) {
  return `${item.page}:${item.glyph_id}:${item.codepoint}`
}

function groupGlyphs(items: readonly PuaOccurrence[]) {
  return [...new Map(items.map(item => [item.font_file, item])).values()]
}

/** 每个码位用对应字体显示字形；上下文仍按刻本栈排，和勘误页一致。 */
function glyphStyle(item: PuaOccurrence): CSSProperties {
  const family = item.font === 'large'
    ? 'GujiLarge'
    : item.font_file.includes('planef')
      ? 'GujiWuyingdianPlaneF'
      : item.font_file.includes('plane2')
        ? 'GujiWuyingdianPlane2'
        : 'GujiWuyingdianPlane0'
  return { fontFamily: `'${family}', 'GujiLarge', 'GujiWuyingdianPlane0', 'GujiWuyingdianPlane2', 'GujiWuyingdianPlaneF', 'Songti SC', serif` }
}

function PuaRow({ item, onOpen }: { item: PuaOccurrence; onOpen: () => void }) {
  const t = useUiText()
  return (
    <li>
      <button type="button" className="pua-row" data-glyph-id={item.glyph_id} onClick={onOpen}>
        <span className="pua-row__body">
          <span className="pua-row__context">
            {item.context.before}
            <mark className="pua-row__target" style={glyphStyle(item)}>{item.character}</mark>
            {item.context.after}
          </span>
          <span className="pua-row__meta">
            <span>{t(`${item.page} 頁`)}</span>
            <span>{item.collection}</span>
          </span>
        </span>
        <ChevronRight className="pua-row__chevron" aria-hidden="true" size={16} />
      </button>
    </li>
  )
}

function PuaDialog({ item, onClose }: { item: PuaOccurrence; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const t = useUiText()
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  return (
    <dialog ref={dialog} className="proof-dialog pua-detail-dialog" aria-label={t('生僻字詳情')}
      onClose={onClose} onClick={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}>
      <div className="proof-panel pua-detail-panel">
        <header>
          <Type aria-hidden="true" size={17} />
          <h2>{t('生僻字詳情')}</h2>
          <span className="pua-detail-codepoint">{item.codepoint}</span>
          <span className="pua-detail-page">{t(`第 ${item.page} 頁`)}</span>
          <button type="button" aria-label={t('關閉生僻字詳情')} onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <div className="proof-body">
          <PuaCrops key={occurrenceKey(item)} item={item} />
          <div className="proof-controls">
            <Button asChild variant="outline" size="sm"><a href={puaReaderHref(item.page, item.glyph_id)}>{t('查看頁面')}</a></Button>
          </div>
        </div>
      </div>
    </dialog>
  )
}

export function PuaPage({ initialFilters, initialOccurrenceId }: {
  initialFilters?: PuaFilters
  initialOccurrenceId?: string
}) {
  useHomeTheme()
  useGujiFonts()
  const t = useUiText()
  const [filters, setFilters] = useState<PuaFilters>(initialFilters ?? DEFAULT_PUA_FILTERS)
  const [selectedId, setSelectedId] = useState(initialOccurrenceId)
  const groups = useMemo(() => visiblePuaGroups(puaIndex.records, filters), [filters])
  const selected = useMemo(() => puaIndex.records.find(item => item.glyph_id === selectedId), [selectedId])

  // 筛选条件以 URL 为准：点标签留下历史记录，输入只替换当前地址。
  const writeUrl = (next: PuaFilters, replace: boolean) => {
    history[replace ? 'replaceState' : 'pushState'](history.state, '', puaHref(next, selectedId))
  }
  const changeFilters = (patch: Partial<PuaFilters>, replace = false) => {
    const next = { ...filters, ...patch }
    if (next.q === filters.q && next.sort === filters.sort && next.order === filters.order) return
    setFilters(next)
    writeUrl(next, replace)
  }
  const sortLabel = SORTS.find(([sort]) => sort === filters.sort)?.[1] ?? SORTS[0][1]
  const chooseSort = (value: string) => {
    const sort: PuaSort = value === 'codepoint' ? 'codepoint' : 'page'
    changeFilters({ sort, order: defaultPuaOrder(sort) })
  }
  const flipOrder = () => changeFilters({ order: filters.order === 'asc' ? 'desc' : 'asc' })
  const selectOccurrence = (id?: string) => {
    setSelectedId(id)
    history.replaceState(history.state, '', puaHref(filters, id))
  }
  useEffect(() => {
    const restore = () => {
      const params = new URLSearchParams(location.search)
      setFilters(readPuaFilters(params))
      setSelectedId(params.get(PUA_ID_PARAM) ?? undefined)
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])

  return (
    <main className="pua-page">
      <SiteHeader active="pua" />
      <section className="pua-content">
        <div className="pua-toolbar">
          <form className="pua-search" role="search" onSubmit={event => event.preventDefault()}>
            <Search aria-hidden size={15} />
            <input type="text" value={filters.q} placeholder={t('搜尋碼位、頁碼或上下文…')} aria-label={t('搜尋生僻字紀錄')}
              onChange={event => changeFilters({ q: event.target.value }, true)} />
          </form>
          <ButtonGroup className="pua-sort" aria-label={t('排序')}>
            <Button type="button" variant="outline" onClick={flipOrder}
              aria-label={t(`按${sortLabel}${filters.order === 'asc' ? '遞增' : '遞減'}排列，點選改為${filters.order === 'asc' ? '遞減' : '遞增'}`)}>
              {filters.order === 'asc' ? <ArrowUp aria-hidden /> : <ArrowDown aria-hidden />}{t(sortLabel)}
            </Button>
            <ButtonGroupSeparator />
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="icon" aria-label={t('排序欄位選項')} title={t('排序欄位')}>
                  <ChevronDown aria-hidden />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup value={filters.sort} onValueChange={chooseSort}>
                  {SORTS.map(([sort, label]) => <DropdownMenuRadioItem key={sort} value={sort}>{t(label)}</DropdownMenuRadioItem>)}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </ButtonGroup>
        </div>
        {groups.length > 0 ? (
          <ul className="pua-list" aria-label={t('生僻字紀錄清單')}>
            {groups.map(group => (
              <li key={group.codepoint}>
                <section className="pua-group" data-codepoint={group.codepoint}>
                  <header className="pua-group__header">
                    <div className="pua-group__identity">
                      <div className="pua-group__glyphs">
                        {groupGlyphs(group.items).map(item => (
                          <span key={item.font_file} className="pua-row__glyph" style={glyphStyle(item)} aria-hidden="true">{item.character}</span>
                        ))}
                      </div>
                      <h2>{group.codepoint}</h2>
                    </div>
                    <span className="pua-group__count">{t(`${group.items.length} 次出現`)}</span>
                  </header>
                  <ul className="pua-group__list">
                    {group.items.map(item => (
                      <PuaRow key={occurrenceKey(item)} item={item} onOpen={() => selectOccurrence(item.glyph_id)} />
                    ))}
                  </ul>
                </section>
              </li>
            ))}
          </ul>
        ) : (
          <p className="pua-notice" role="status">
            {t('沒有符合條件的紀錄。')}
            <a href={puaHref({ ...filters, q: '' })} onClick={event => {
              event.preventDefault()
              changeFilters({ q: '' })
            }}>{t('清除篩選')}</a>
          </p>
        )}
      </section>
      {selected && <PuaDialog item={selected} onClose={() => selectOccurrence(undefined)} />}
    </main>
  )
}
