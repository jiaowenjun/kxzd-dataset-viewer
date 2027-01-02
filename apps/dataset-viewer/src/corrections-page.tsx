import { ArrowDown, ArrowUp, Check, ChevronDown, CircleX, Clock3, PencilLine, Search, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { ButtonGroup, ButtonGroupSeparator } from '@/components/ui/button-group'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { CorrectionSegment } from './correction-selection'
import { pageId } from './catalog'
import { useHomeTheme } from './home-page'
import { CORRECTION_ID_PARAM, correctionsHref, defaultCorrectionOrder, readerSelectionHref, readCorrectionFilters, type CorrectionFilters, type CorrectionSort } from './reader-selection'
import { SelectionCrops } from './selection-crops'
import { SiteHeader } from './site-header'
import { useGujiFonts } from './use-guji-fonts'
import { useUiText } from './ui-locale'
import './corrections-page.css'

export type CorrectionStatus = 'unresolved' | 'resolved' | 'rejected'
export type CorrectionRange = {
  start: number
  end: number
  direction: 'forward' | 'backward' | 'none'
}

export type CorrectionLocation = {
  volume: string
  radical: string
  headword: string
}

export type CorrectionRecord = {
  id: string
  pageId: string
  page: number
  range: CorrectionRange
  selectedText: string
  segments?: CorrectionSegment[]
  markedCellIds: string[]
  markedSpans: Array<[number, number]>
  location: CorrectionLocation
  original: string
  status: CorrectionStatus
  submittedAt: string
  resolvedAt?: string
}

function correctionPages(record: CorrectionRecord) {
  return record.segments ? record.page + '–' + record.segments.at(-1)!.page : String(record.page)
}

type CorrectionCollectionResponse = {
  schemaVersion?: string
  rangeEncoding?: string
  records?: CorrectionRecord[]
}

async function readCorrectionRecords(signal: AbortSignal) {
  const response = await fetch(import.meta.env.BASE_URL + '__app/corrections', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`勘誤紀錄讀取失敗（${response.status}）`)
  const payload = await response.json() as CorrectionCollectionResponse
  if (payload.schemaVersion !== 'kxzd-correction-record/v7' || payload.rangeEncoding !== 'utf-16-half-open'
    || !Array.isArray(payload.records)) throw new Error('勘誤紀錄格式或版本無效')
  return payload.records
}

export async function submitCorrectionRecord(input: Omit<CorrectionRecord, 'id' | 'status' | 'submittedAt' | 'resolvedAt' | 'original'>) {
  const response = await fetch(import.meta.env.BASE_URL + '__app/corrections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  if (!response.ok) throw new Error(`勘誤紀錄提交失敗（${response.status}）`)
  return response.json() as Promise<CorrectionRecord>
}

function useCorrectionRecords(given?: readonly CorrectionRecord[]) {
  const [records, setRecords] = useState<readonly CorrectionRecord[]>(() => given ?? [])
  const [source, setSource] = useState<'loading' | 'backend' | 'error'>(() => given ? 'backend' : 'loading')
  const [loadError, setLoadError] = useState<string>()
  useEffect(() => {
    if (given) return
    const controller = new AbortController()
    void readCorrectionRecords(controller.signal).then(payload => {
      setRecords(payload)
      setSource('backend')
      setLoadError(undefined)
    }).catch(error => {
      if (controller.signal.aborted) return
      setSource('error')
      setLoadError(errorMessage(error))
    })
    return () => controller.abort()
  }, [given])

  return { records, source, loadError }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/** 文本里的标记区间（UTF-16 半开区间）：marked=提交者标记的疑误字，diff=与修订后文本对比出的差异字。 */
export type CorrectionMark = { start: number; end: number; kind: 'marked' | 'diff' }

/** 把文本按标记区间切开渲染：marked 浅红波浪线，diff 主题色（第二行里降为横线，见 CSS）。 */
function MarkedText({ text, marks }: { text: string; marks: readonly CorrectionMark[] }) {
  if (!marks?.length) return text
  const nodes: ReactNode[] = []
  let at = 0
  marks.forEach(({ start, end, kind }, index) => {
    if (at < start) nodes.push(text.slice(at, start))
    nodes.push(<u key={index} className={kind === 'diff' ? 'correction-diff' : 'correction-marked'}>{text.slice(start, end)}</u>)
    at = end
  })
  if (at < text.length) nodes.push(text.slice(at))
  return <>{nodes}</>
}

export function MarkedOriginal({ text, spans }: { text: string; spans: readonly (readonly [number, number])[] }) {
  return <MarkedText text={text} marks={spans.map(([start, end]) => ({ start, end, kind: 'marked' }))} />
}

/** 已修订的两行逐字对齐（按码点做 LCS，头尾相等即配对，重复字因此对齐到最早的出现）：
    没配上的字是真正改过的地方 → 两行都标主题色（上行波浪线、下行横线）；
    配上了却落在提交者的标记里 → 提交者标错或标多了，只在原行保留浅红波浪线，不下传到第二行。 */
export function diffCorrectionMarks(original: string, revised: string, markedSpans: readonly (readonly [number, number])[]) {
  const points = (text: string) => {
    const list: { at: number; cp: string }[] = []
    let at = 0
    for (const cp of text) { list.push({ at, cp }); at += cp.length }
    return list
  }
  const a = points(original), b = points(revised)
  const suffix = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1))
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
    suffix[i][j] = a[i].cp === b[j].cp ? suffix[i + 1][j + 1] + 1 : Math.max(suffix[i + 1][j], suffix[i][j + 1])
  const aMatched = new Array<boolean>(a.length).fill(false), bMatched = new Array<boolean>(b.length).fill(false)
  let i = 0, j = 0
  while (i < a.length && j < b.length) {
    if (a[i].cp === b[j].cp) { aMatched[i] = bMatched[j] = true; i++; j++ }
    else if (suffix[i + 1][j] >= suffix[i][j + 1]) i++
    else j++
  }
  const runs = (list: typeof a, kindOf: (index: number) => 'marked' | 'diff' | undefined) => {
    const marks: CorrectionMark[] = []
    list.forEach((point, index) => {
      const kind = kindOf(index)
      if (!kind) return
      const last = marks[marks.length - 1]
      if (last && last.kind === kind && last.end === point.at) last.end = point.at + point.cp.length
      else marks.push({ start: point.at, end: point.at + point.cp.length, kind })
    })
    return marks
  }
  const originalKind = (index: number) => {
    if (!aMatched[index]) return 'diff'
    return markedSpans.some(([start, end]) => a[index].at >= start && a[index].at < end) ? 'marked' : undefined
  }
  return {
    original: runs(a, originalKind),
    revised: runs(b, index => bMatched[index] ? undefined : 'diff'),
  }
}

/** 文案按修订进度表达：待修还没改，已修已完成修订。枚举值存在接口里，改文案不动 schema。 */
const STATUSES = {
  unresolved: { label: '待修', tone: 'open', icon: Clock3 },
  resolved: { label: '已修', tone: 'resolved', icon: Check },
  rejected: { label: '駁回', tone: 'rejected', icon: CircleX },
} as const
const STATUS_FILTERS = [['all', '全部'], ['unresolved', '待修'], ['resolved', '已修'], ['rejected', '駁回']] as const
const SORTS = [['page', '頁碼'], ['time', '日期']] as const

/** 列表行里的状态标记只留图标（title/aria-label 兜底说明），详情弹窗头部仍带文字。 */
function StatusBadge({ status, iconOnly }: { status: CorrectionStatus; iconOnly?: boolean }) {
  const { label, tone, icon: Icon } = STATUSES[status]
  const t = useUiText()
  return <span className={`correction-status correction-status--${tone}`} title={iconOnly ? t(label) : undefined} aria-label={iconOnly ? t(label) : undefined}>
    <Icon aria-hidden size={12} />{iconOnly ? null : t(label)}
  </span>
}

export function formatCorrectionDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '未知日期' : date.toISOString().slice(0, 10)
}

export function correctionLastModifiedAt(record: Pick<CorrectionRecord, 'submittedAt' | 'resolvedAt'>) {
  return record.resolvedAt || record.submittedAt
}

/** 记录一次全部取回，筛选和排序都在浏览器里做。
    升降序只作用于主键（页码或最后修改时间）；同一页、同一时刻的记录始终保持读序（选区起点，再按 ID 稳定兜底）。
    疑误文本里的换行来自版面，搜索时两边都忽略空白。 */
export function visibleCorrections(records: readonly CorrectionRecord[], { status, q, sort, order }: CorrectionFilters) {
  const needle = q.trim().replace(/\s+/g, '').toLowerCase()
  const byPosition = (a: CorrectionRecord, b: CorrectionRecord) =>
    a.page - b.page || a.range.start - b.range.start || a.id.localeCompare(b.id)
  const primary = sort === 'time'
    ? (a: CorrectionRecord, b: CorrectionRecord) => Date.parse(correctionLastModifiedAt(a)) - Date.parse(correctionLastModifiedAt(b))
    : (a: CorrectionRecord, b: CorrectionRecord) => a.page - b.page
  return records.filter(record => {
    if (status !== 'all' && record.status !== status) return false
    if (!needle) return true
    const haystack = [record.original, record.selectedText, String(record.page), record.pageId, ...(record.segments?.map(s => s.pageId) ?? []),
      record.location.volume, record.location.radical, record.location.headword]
      .join('').replace(/\s+/g, '').toLowerCase()
    return haystack.includes(needle)
  }).sort((a, b) => (order === 'desc' ? -primary(a, b) : primary(a, b)) || byPosition(a, b))
}

function CorrectionRow({ record, onOpen }: {
  record: CorrectionRecord
  onOpen: () => void
}) {
  const t = useUiText()
  const revised = record.status === 'resolved' && record.selectedText !== record.original
  const marks = revised
    ? diffCorrectionMarks(record.original, record.selectedText, record.markedSpans)
    : { original: record.markedSpans.map(([start, end]) => ({ start, end, kind: 'marked' as const })), revised: [] as CorrectionMark[] }
  return (
    <li>
      <button type="button" className="correction-row" onClick={onOpen}>
        <span className="correction-row__title">
          <span className="correction-row__text">
            {revised && <span className="correction-row__side">{t('修訂前')}</span>}
            <MarkedText text={record.original} marks={marks.original} />
            {/* 已修订的记录第二行是修订后的当前页文本（selectedText），换行与修复前的 original 上下对比，
                两行行首各带「修订前/修订后」小字提示。
                逐字标记：真正改过的字主题色（上行波浪线、下行横线）；提交者标了但没改的字只在上行保留浅红波浪线。 */}
            {revised && <>
              <br /><span className="correction-row__revised"><span className="correction-row__side">{t('修訂後')}</span><MarkedText text={record.selectedText} marks={marks.revised} /></span>
            </>}
          </span>
          <StatusBadge status={record.status} iconOnly />
        </span>
        <span className="correction-row__meta">
          <span>{t(`${correctionPages(record)} 頁`)}</span>
          <span className="correction-row__date">
            {formatCorrectionDate(correctionLastModifiedAt(record))}
          </span>
        </span>
      </button>
    </li>
  )
}

function CorrectionDialog({ record, onClose }: {
  record: CorrectionRecord
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const t = useUiText()
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  return (
    <dialog ref={dialog} className="proof-dialog correction-record-dialog" aria-label={t('勘誤詳情')}
      onClose={onClose} onClick={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}>
      <div className="proof-panel correction-record-panel">
        <header>
          <PencilLine aria-hidden="true" size={17} />
          <h2>{t('勘誤詳情')}</h2>
          <span>{t(`第 ${correctionPages(record)} 頁`)}</span>
          <StatusBadge status={record.status} />
          <button type="button" aria-label={t('關閉勘誤詳情')} onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <div className="proof-body">
          {pageId(record.page) !== record.pageId
            ? <p role="alert">{t('無法還原選區：勘誤紀錄的頁面 ID 與頁碼不一致')}</p>
            : record.segments ? <>
              <p className="proof-whole">{record.selectedText}</p>
              {record.segments.map(part => <div key={part.page} className="proof-segment">
                <p>{t(`第 ${part.page} 頁`)}</p>
                <SelectionCrops pageId={part.pageId} range={part.range} expectedText={part.selectedText}
                  markedCellIds={part.markedCellIds} showCaptions
                  originalText={record.status === 'resolved' ? part.original ?? part.selectedText : undefined} />
              </div>)}
            </> : <SelectionCrops detailId={record.id} pageId={record.pageId} range={record.range} expectedText={record.selectedText}
                markedCellIds={record.markedCellIds} showCaptions
                originalText={record.status === 'resolved' ? record.original : undefined} />}
          <div className="proof-controls">
            <Button asChild variant="outline" size="sm">
              <a href={readerSelectionHref(record, record.id)}>{t('查看頁面')}</a>
            </Button>
          </div>
        </div>
      </div>
    </dialog>
  )
}

export function CorrectionsPage({ initialRecordId, initialFilters, records: given }: {
  initialRecordId?: string
  initialFilters?: CorrectionFilters
  /** 直接给记录时跳过接口读取，供静态渲染和测试使用。 */
  records?: readonly CorrectionRecord[]
}) {
  useHomeTheme()
  useGujiFonts('corrections')
  const t = useUiText()
  const { records: loaded, source, loadError } = useCorrectionRecords(given)
  const records = given ?? loaded
  const [filters, setFilters] = useState<CorrectionFilters>(initialFilters ?? { status: 'all', q: '', sort: 'page', order: 'asc' })
  const [selectedId, setSelectedId] = useState(initialRecordId)
  const selected = useMemo(() => records.find(record => record.id === selectedId), [records, selectedId])
  const visible = useMemo(() => visibleCorrections(records, filters), [records, filters])

  // 筛选条件以 URL 为准：点标签留下历史记录，输入只替换当前地址。
  const writeUrl = (next: CorrectionFilters, id: string | undefined, replace: boolean) => {
    history[replace ? 'replaceState' : 'pushState'](history.state, '', correctionsHref(id, next))
  }
  const changeFilters = (patch: Partial<CorrectionFilters>, replace = false) => {
    const next = { ...filters, ...patch }
    // 点到当前已选的标签或排序时不重复写状态、不追加历史记录。
    if (next.status === filters.status && next.q === filters.q && next.sort === filters.sort && next.order === filters.order) return
    setFilters(next)
    writeUrl(next, selectedId, replace)
  }
  // 链接照常可分享、可在新标签打开；普通点击只改状态，不整页刷新。
  const follow = (event: MouseEvent<HTMLAnchorElement>, patch: Partial<CorrectionFilters>) => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    changeFilters(patch)
  }
  // 排序：字段用下拉菜单选，换字段时方向回到该字段的默认值；方向按钮点一下翻转。
  const sortLabel = SORTS.find(([sort]) => sort === filters.sort)?.[1] ?? SORTS[0][1]
  const chooseSort = (value: string) => {
    const sort: CorrectionSort = value === 'time' ? 'time' : 'page'
    changeFilters({ sort, order: defaultCorrectionOrder(sort) })
  }
  const flipOrder = () => changeFilters({ order: filters.order === 'asc' ? 'desc' : 'asc' })
  const selectRecord = (id?: string) => {
    setSelectedId(id)
    writeUrl(filters, id, true)
  }
  useEffect(() => {
    const restore = () => {
      const params = new URLSearchParams(location.search)
      setFilters(readCorrectionFilters(params))
      setSelectedId(params.get(CORRECTION_ID_PARAM) ?? undefined)
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])

  return (
    <main className="corrections-page">
      <SiteHeader active="corrections" />
      <section className="corrections-content">
        <div className="corrections-toolbar">
          <form className="corrections-search" role="search" onSubmit={event => event.preventDefault()}>
            <Search aria-hidden size={15} />
            <input type="text" value={filters.q} placeholder={t('搜尋文字或頁碼…')} aria-label={t('搜尋勘誤紀錄')}
              onChange={event => changeFilters({ q: event.target.value }, true)} />
          </form>
          {/* 排序按钮组，同阅读页的「线框」分裂按钮：左段执行主要操作（带方向箭头，点一下翻转升序/降序），
              竖线分隔，右段箭头展开菜单选排序字段。 */}
          <ButtonGroup className="corrections-sort" aria-label={t('排序')}>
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
          <nav className="corrections-tabs" aria-label={t('按狀態篩選')}>
            {STATUS_FILTERS.map(([status, label]) => {
              const Icon = status === 'all' ? null : STATUSES[status].icon
              return (
                <a key={status} className="corrections-tab" aria-current={filters.status === status ? 'true' : undefined}
                  href={correctionsHref(selectedId, { ...filters, status })}
                  onClick={event => follow(event, { status })}>
                  {Icon && <Icon aria-hidden size={13} />}{t(label)}<span className="corrections-tab__count">
                    {status === 'all' ? records.length : records.filter(record => record.status === status).length}
                  </span>
                </a>
              )
            })}
          </nav>
        </div>
        {source !== 'backend' && <div className={`corrections-notice${source === 'error' ? ' corrections-notice--warning' : ''}`} role="status">
          <PencilLine aria-hidden size={17} />
          <span>{source === 'loading'
            ? t('正在讀取勘誤紀錄…')
            : t(`暫時無法讀取勘誤紀錄。${loadError ? `（${loadError}）` : ''}`)}</span>
        </div>}
        {source === 'backend' && records.length === 0 && <p className="corrections-notice" role="status">{t('暫無勘誤紀錄')}</p>}
        {source === 'backend' && records.length > 0 && visible.length === 0 && (
          <p className="corrections-notice" role="status">{t('沒有符合條件的紀錄。')}
            <a href={correctionsHref()} onClick={event => {
              event.preventDefault()
              changeFilters({ status: 'all', q: '' })
            }}>{t('清除篩選')}</a>
          </p>)}
        {visible.length > 0 && (
          <ul className="corrections-list" aria-label={t('勘誤紀錄清單')}>
            {visible.map(record => <CorrectionRow key={record.id} record={record} onOpen={() => selectRecord(record.id)} />)}
          </ul>)}
      </section>
      {selected && <CorrectionDialog record={selected} onClose={() => selectRecord()} />}
    </main>
  )
}
