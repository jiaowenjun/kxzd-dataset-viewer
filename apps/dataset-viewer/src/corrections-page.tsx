import { Check, ChevronLeft, CircleX, Clock3, PencilLine, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import kangIcon from './assets/kang.png'
import { pageId } from './catalog'
import { useHomeTheme } from './home-page'
import { correctionsHref, readerSelectionHref } from './reader-selection'
import { SelectionCrops } from './selection-crops'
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
  if (payload.schemaVersion !== 'kxzd-correction-record/v6' || payload.rangeEncoding !== 'utf-16-half-open'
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

function GitHubMark({ size = 20 }: { size?: number }) {
  return (
    <svg aria-hidden fill="currentColor" height={size} viewBox="0 0 24 24" width={size}>
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 .606-.005 1.16-.01 1.64-.005.39-.01.72-.01.93 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  )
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
        <span className="correction-card__change"><span>{record.original}</span>{record.status !== 'unresolved' && <><span aria-hidden>→</span><span>{record.status === 'resolved' ? record.corrected : '已否决'}</span></>}</span>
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
      <header className="corrections-topbar" aria-label="勘误页导航">
        <a className="corrections-brand" href="?" aria-label="返回康熙字典首页"><img className="corrections-brand__mark" src={kangIcon} width="28" height="28" alt="" /><span>康熙字典·武英殿刻本</span></a>
        <nav className="corrections-nav" aria-label="站点导航">
          <a href="?">首页</a>
          <a className="corrections-github" href="https://github.com/jiaowenjun/kxzd-dataset-viewer" target="_blank" rel="noreferrer" aria-label="打开查看器 GitHub 仓库"><GitHubMark /></a>
        </nav>
      </header>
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
