import { Check, ChevronLeft, CircleX, Clock3, PencilLine, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { pageId } from './catalog'
import { useHomeTheme } from './home-page'
import { correctionsHref, readerSelectionHref } from './reader-selection'
import { SelectionCrops } from './selection-crops'
import { SiteHeader } from './site-header'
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
  markedCellIds: string[]
  markedSpans: Array<[number, number]>
  location: CorrectionLocation
  original: string
  corrected?: string
  status: CorrectionStatus
  submittedAt: string
  resolvedAt?: string
}

type CorrectionCollectionResponse = {
  schemaVersion?: string
  rangeEncoding?: string
  records?: CorrectionRecord[]
}

async function readCorrectionRecords(signal: AbortSignal) {
  const response = await fetch(import.meta.env.BASE_URL + '__app/corrections', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`勘误记录读取失败（${response.status}）`)
  const payload = await response.json() as CorrectionCollectionResponse
  if (payload.schemaVersion !== 'kxzd-correction-record/v7' || payload.rangeEncoding !== 'utf-16-half-open'
    || !Array.isArray(payload.records)) throw new Error('勘误记录格式或版本无效')
  return payload.records
}

export async function submitCorrectionRecord(input: Omit<CorrectionRecord, 'id' | 'status' | 'submittedAt' | 'resolvedAt' | 'original' | 'corrected'>) {
  const response = await fetch(import.meta.env.BASE_URL + '__app/corrections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  if (!response.ok) throw new Error(`勘误记录提交失败（${response.status}）`)
  return response.json() as Promise<CorrectionRecord>
}

function useCorrectionRecords() {
  const [records, setRecords] = useState<readonly CorrectionRecord[]>([])
  const [source, setSource] = useState<'loading' | 'backend' | 'error'>('loading')
  const [loadError, setLoadError] = useState<string>()
  useEffect(() => {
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
  }, [])

  return { records, source, loadError }
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

/** 卡片原文用宋体栈显示生僻字。Guji 字体不在打包的 CSS 里，只有 fonts.css 声明，阅读器由 usePageFonts 挂载，这里要自己挂。 */
function useCorrectionFonts() {
  useEffect(() => {
    const sheet = document.createElement('link')
    sheet.rel = 'stylesheet'
    sheet.href = import.meta.env.BASE_URL + 'fonts.css'
    document.head.append(sheet)
    return () => sheet.remove()
  }, [])
}

export function MarkedOriginal({ text, spans }: { text: string; spans: readonly (readonly [number, number])[] }) {
  if (!spans?.length) return text
  const nodes: ReactNode[] = []
  let at = 0
  spans.forEach(([start, end], index) => {
    if (at < start) nodes.push(text.slice(at, start))
    nodes.push(<u key={index} className="correction-card__marked">{text.slice(start, end)}</u>)
    at = end
  })
  if (at < text.length) nodes.push(text.slice(at))
  return <>{nodes}</>
}

function StatusBadge({ status }: { status: CorrectionStatus }) {
  if (status === 'resolved') return (
    <span className="correction-status correction-status--resolved"><Check aria-hidden size={13} />已解决</span>
  )
  if (status === 'rejected') return <span className="correction-status correction-status--rejected"><CircleX aria-hidden size={13} />已否决</span>
  return <span className="correction-status correction-status--open"><Clock3 aria-hidden size={13} />未解决</span>
}

export function formatCorrectionDate(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '未知日期' : date.toISOString().slice(0, 10)
}

function CorrectionCard({ record, onOpen }: {
  record: CorrectionRecord
  onOpen: () => void
}) {
  return (
    <article className="correction-card">
      <button type="button" className="correction-card__main" onClick={onOpen}>
        <span className="correction-card__heading">
          <span className="correction-card__location">第 {record.page} 页 · {record.location.volume} · {record.location.radical} · {record.location.headword}</span>
          <StatusBadge status={record.status} />
        </span>
        <span className="correction-card__change"><span><MarkedOriginal text={record.original} spans={record.markedSpans} /></span>{record.status !== 'unresolved' && <><span aria-hidden>→</span><span>{record.status === 'resolved' ? record.corrected : '已否决'}</span></>}</span>
        <span className="correction-card__footer">
          <span className="correction-card__meta">
            提交于 {formatCorrectionDate(record.submittedAt)}
            {record.resolvedAt && ` · 处理于 ${formatCorrectionDate(record.resolvedAt)}`}
          </span>
          <span className="correction-card__action">详情 <ChevronLeft aria-hidden size={15} /></span>
        </span>
      </button>
    </article>
  )
}

function CorrectionDialog({ record, onClose }: {
  record: CorrectionRecord
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  return (
    <dialog ref={dialog} className="proof-dialog correction-record-dialog" aria-label="勘误详情"
      onClose={onClose} onClick={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}>
      <div className="proof-panel correction-record-panel">
        <header>
          <PencilLine aria-hidden="true" size={17} />
          <h2>勘误详情</h2>
          <span>第 {record.page} 页</span>
          <StatusBadge status={record.status} />
          <button type="button" aria-label="关闭勘误详情" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <div className="proof-body">
          {pageId(record.page) !== record.pageId
            ? <p role="alert">无法还原选区：勘误记录的页面 ID 与页码不一致</p>
            : <SelectionCrops pageId={record.pageId} range={record.range} expectedText={record.selectedText}
                markedCellIds={record.markedCellIds} showCaptions
                correctedText={record.status === 'resolved' ? record.corrected : undefined} />}
          <div className="proof-controls">
            <Button asChild variant="outline" size="sm">
              <a href={readerSelectionHref(record, record.id)}>查看页面</a>
            </Button>
          </div>
        </div>
      </div>
    </dialog>
  )
}

export function CorrectionsPage({ initialRecordId }: { initialRecordId?: string }) {
  useHomeTheme()
  useCorrectionFonts()
  const { records, source, loadError } = useCorrectionRecords()
  const [selectedId, setSelectedId] = useState(initialRecordId)
  const selected = useMemo(() => records.find(record => record.id === selectedId), [records, selectedId])
  const selectRecord = (id?: string) => {
    setSelectedId(id)
    history.replaceState(history.state, '', correctionsHref(id))
  }

  return (
    <main className="corrections-page">
      <SiteHeader active="corrections" />
      <section className="corrections-content">
        <div className="corrections-heading">
          <div className="corrections-summary"><span><strong>{records.length}</strong>条记录</span><i aria-hidden /><span><strong>{records.filter(record => record.status === 'resolved').length}</strong>条已解决</span><i aria-hidden /><span><strong>{records.filter(record => record.status === 'rejected').length}</strong>条已否决</span></div>
        </div>
        {source !== 'backend' && <div className={`corrections-notice${source === 'error' ? ' corrections-notice--warning' : ''}`} role="status">
          <PencilLine aria-hidden size={17} />
          <span>{source === 'loading'
            ? '正在读取勘误记录…'
            : `暂时无法读取勘误记录。${loadError ? `（${loadError}）` : ''}`}</span>
        </div>}
        {source === 'backend' && records.length === 0 && <p className="corrections-notice" role="status">暂无勘误记录</p>}
        <div className="corrections-list" aria-label="勘误记录列表">
          {records.map(record => <CorrectionCard key={record.id} record={record} onOpen={() => selectRecord(record.id)} />)}
        </div>
      </section>
      <footer className="corrections-footer"><a href="?">返回首页</a></footer>
      {selected && <CorrectionDialog record={selected} onClose={() => selectRecord()} />}
    </main>
  )
}
