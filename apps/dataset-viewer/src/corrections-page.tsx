import { Check, ChevronLeft, CircleX, Clock3, FileText, PencilLine, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { pageId, type PageEntry } from './catalog'
import { useHomeTheme } from './home-page'
import { loadAnnotations } from './load-annotations'
import { MatrixPage } from './renderer/MatrixPage'
import { sheetScan } from './ocr-paper'
import { projectSelection } from './ocr-selection'
import { makeScanCrop, proofreadRender, type ProofCrop } from './proofread-dialog'
import { loadDirectory } from './use-page-directory'
import type { PageLayout } from './renderer/page-layout'
import type { ScanAnnotations } from './scan-annotations'
import './corrections-page.css'
import correctionDemo from './corrections-demo.json'

export type CorrectionError = 'glyph' | 'space' | 'title'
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
  category: CorrectionError
  location: CorrectionLocation
  original: string
  corrected?: string
  summary: string
  detail: string
  status: CorrectionStatus
  submittedAt: string
  resolvedAt?: string
}

// 前端演示数据。后端接入后，这组数据将由勘误记录接口替换。
export const DEMO_CORRECTIONS: readonly CorrectionRecord[] = correctionDemo.records as readonly CorrectionRecord[]

type CorrectionCollectionResponse = {
  schemaVersion?: string
  rangeEncoding?: string
  records?: CorrectionRecord[]
}

async function readCorrectionRecords(signal: AbortSignal) {
  const response = await fetch(import.meta.env.BASE_URL + '__app/corrections', { signal, cache: 'no-store' })
  if (!response.ok) throw new Error(`勘误记录读取失败（${response.status}）`)
  const payload = await response.json() as CorrectionCollectionResponse
  if (payload.schemaVersion !== 'kxzd-correction-record/v1' || payload.rangeEncoding !== 'utf-16-half-open'
    || !Array.isArray(payload.records)) throw new Error('勘误记录格式或版本无效')
  return payload.records
}

export async function submitCorrectionRecord(input: Omit<CorrectionRecord, 'id' | 'status' | 'submittedAt' | 'resolvedAt'>) {
  const response = await fetch(import.meta.env.BASE_URL + '__app/corrections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  })
  if (!response.ok) throw new Error(`勘误记录提交失败（${response.status}）`)
  return response.json() as Promise<CorrectionRecord>
}

function useCorrectionRecords() {
  const [records, setRecords] = useState<readonly CorrectionRecord[]>(DEMO_CORRECTIONS)
  const [source, setSource] = useState<'loading' | 'backend' | 'demo'>('loading')
  const [loadError, setLoadError] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    void readCorrectionRecords(controller.signal).then(payload => {
      setRecords(payload)
      setSource('backend')
      setLoadError(undefined)
    }).catch(error => {
      if (controller.signal.aborted) return
      setSource('demo')
      setLoadError(errorMessage(error))
    })
    return () => controller.abort()
  }, [])

  return { records, source, loadError }
}

const ERROR_LABELS: Record<CorrectionError, string> = {
  glyph: '字错',
  space: '空格错',
  title: '书名框错',
}

type CorrectionPreview = {
  status: 'loading' | 'ready' | 'error'
  data?: ScanAnnotations
  entry?: PageEntry
  sourceUrl?: string
  crop?: ProofCrop
  render?: NonNullable<ReturnType<typeof proofreadRender>>
  message?: string
}

function errorMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function useCorrectionPreview(record: CorrectionRecord): CorrectionPreview {
  const [preview, setPreview] = useState<CorrectionPreview>({ status: 'loading' })
  useEffect(() => {
    const controller = new AbortController()
    let active = true
    setPreview({ status: 'loading' })
    void (async () => {
      const match = /^kwyd-(\d{5})$/.exec(record.pageId)
      const page = match ? Number(match[1]) : NaN
      if (!Number.isInteger(page) || page !== record.page) throw new Error('勘误记录的页面 ID 与页码不一致')
      const directory = await loadDirectory(controller.signal)
      const entry = await directory.lookup(page)
      if (pageId(entry.page) !== record.pageId) throw new Error('找不到勘误记录对应的页面 ID')
      const annotations = await loadAnnotations(entry, path => import.meta.env.BASE_URL + path, controller.signal)
      const data = annotations.data
      if (!data?.ocr || !data.layout) throw new Error(annotations.status || '页面标注尚未载入')
      const selectedText = data.ocr.text.slice(record.range.start, record.range.end)
      if (selectedText !== record.selectedText) throw new Error('保存的选区文本与当前页面 OCR 不一致')
      const selection = projectSelection(data.ocr, record.range)
      if (!selection.cellIds.size || !selection.polygons.length) throw new Error('保存的选区没有可还原的字格')
      const render = proofreadRender(data, data.layout, selection)
      if (!render) throw new Error('保存的选区没有可生成的排版裁片')
      const crop = makeScanCrop(render.proof.scanPolygons, data, render.render.focus)
      if (!crop) throw new Error('保存的选区没有可生成的原图裁片')
      const sourcePath = entry.original ?? entry.image
      if (!sourcePath) throw new Error('页面没有可用的原图')
      if (active) setPreview({ status: 'ready', data, entry, sourceUrl: import.meta.env.BASE_URL + sourcePath, crop, render })
    })().catch(error => {
      if (active && !controller.signal.aborted) setPreview({ status: 'error', message: errorMessage(error) })
    })
    return () => { active = false; controller.abort() }
  }, [record])
  return preview
}

function correctedLayout(layout: PageLayout, data: ScanAnnotations, selected: ReadonlySet<string>, corrected: string) {
  if (!data.ocr || !corrected) return layout
  const cells = [...selected]
    .map(id => ({ id, span: data.ocr!.cells.get(id) }))
    .filter((item): item is { id: string; span: NonNullable<typeof item.span> } => !!item.span)
    .sort((a, b) => a.span.start - b.span.start)
  const replacement = Array.from(corrected)
  const values = new Map<string, string>()
  cells.forEach((cell, index) => values.set(cell.id, replacement[index] ?? ''))
  const replace = <T extends { cellId: string; text: string }>(cell: T): T => {
    const text = values.get(cell.cellId)
    return text === undefined ? cell : { ...cell, text }
  }
  return {
    ...layout,
    raised: layout.raised.map(replace),
    bands: layout.bands.map(band => ({
      ...band,
      items: band.items.map(item => item.kind === 'large' ? replace(item) : { ...item, cells: item.cells.map(replace) }),
    })),
  }
}

function OriginalCorrectionCrop({ sourceUrl, page, crop, height }: {
  sourceUrl: string
  page: ScanAnnotations
  crop: ProofCrop
  height: number
}) {
  const figure = useRef<HTMLDivElement>(null)
  const scale = height / crop.bounds.height
  useEffect(() => {
    const root = figure.current
    if (!root) return
    const image = new Image()
    let active = true
    const draw = () => {
      if (!active || !image.naturalWidth) return
      const sx = image.naturalWidth / page.width
      const sy = image.naturalHeight / page.height
      const targets = root.querySelectorAll('canvas')
      targets.forEach((target, index) => {
        const targetScale = index ? Math.min(1, 800 / Math.max(crop.bounds.width * sx, crop.bounds.height * sy)) : 1
        target.width = Math.ceil(crop.bounds.width * sx * targetScale)
        target.height = Math.ceil(crop.bounds.height * sy * targetScale)
        target.getContext('2d')?.drawImage(image, crop.bounds.x * sx, crop.bounds.y * sy,
          crop.bounds.width * sx, crop.bounds.height * sy, 0, 0, target.width, target.height)
      })
    }
    image.decoding = 'async'
    image.onload = draw
    image.src = sourceUrl
    if (image.complete) draw()
    return () => { active = false; image.onload = null }
  }, [sourceUrl, page, crop])
  return (
    <div ref={figure} className="proof-crop correction-real-crop" aria-label="原图选区" style={{ height, width: scale * crop.bounds.width }}>
      <canvas />
      {crop.dim && <>
        <div className="proof-mask" style={{ maskImage: crop.dim.image, filter: `blur(${crop.dim.radius * scale}px)` }}><canvas /></div>
        <div className="proof-dim" style={{ maskImage: crop.dim.image }} />
      </>}
    </div>
  )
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
        <strong>{record.summary}</strong>
        <span className="correction-card__change"><span>{record.original}</span><span aria-hidden>→</span><span>{record.status === 'resolved' ? record.corrected : record.status === 'rejected' ? '已否决' : '待处理'}</span></span>
        <span className="correction-card__detail">{record.detail}</span>
        <span className="correction-card__meta">提交于 {record.submittedAt}{record.resolvedAt ? ` · 处理于 ${record.resolvedAt}` : ''}</span>
      </button>
      <div className="correction-card__footer">
        <span className="correction-card__type">{ERROR_LABELS[record.category]}</span>
        <span className="correction-card__action">点击查看详情 <ChevronLeft aria-hidden size={15} /></span>
      </div>
    </article>
  )
}

function CorrectionDialog({ record, onClose }: {
  record: CorrectionRecord
  onClose: () => void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const preview = useCorrectionPreview(record)
  const [height, setHeight] = useState(300)
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])
  useEffect(() => {
    const resize = () => setHeight(Math.min(820, Math.max(240, window.innerHeight * 0.78)))
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])

  const corrected = preview.status === 'ready' && record.status === 'resolved' && record.corrected
    ? correctedLayout(preview.render!.render.layout, preview.data!, preview.render!.proof.cellIds, record.corrected)
    : undefined
  const renderScale = preview.status === 'ready' ? height / preview.render!.render.bounds.height : 1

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
        <div className="proof-body correction-record-body">
          {preview.status === 'loading' && <p className="correction-preview-message">正在根据页面 ID 和选区还原对比图…</p>}
          {preview.status === 'error' && <p className="correction-preview-message correction-preview-message--error">无法还原选区：{preview.message}</p>}
          {preview.status === 'ready' && preview.data && preview.render && preview.crop && preview.sourceUrl && <div className={`proof-pair correction-record-pair ${corrected ? 'correction-record-pair--resolved' : ''}`}>
            <figure>
              <OriginalCorrectionCrop sourceUrl={preview.sourceUrl} page={preview.data} crop={preview.crop} height={height} />
              <figcaption>原图选区</figcaption>
            </figure>
            <figure>
              <div className="proof-crop correction-render-crop" aria-label="提交时渲染图" style={{ height, width: renderScale * preview.render.render.bounds.width }}>
                <div className="proof-sheet" style={{ transform: `scale(${renderScale}) translate(${-preview.render.render.bounds.x}px, ${-preview.render.render.bounds.y}px)` }}>
                  <MatrixPage page={preview.data.page} layout={preview.render.render.layout} selected={preview.render.proof.cellIds} layers={[]} viewport={sheetScan} zoom="actual" fit="contain" />
                </div>
              </div>
              <figcaption>提交时渲染图</figcaption>
            </figure>
            {corrected && <figure>
              <div className="proof-crop correction-render-crop correction-render-crop--corrected" aria-label="修正后渲染图" style={{ height, width: renderScale * preview.render.render.bounds.width }}>
                <div className="proof-sheet" style={{ transform: `scale(${renderScale}) translate(${-preview.render.render.bounds.x}px, ${-preview.render.render.bounds.y}px)` }}>
                  <MatrixPage page={preview.data.page} layout={corrected} selected={preview.render.proof.cellIds} layers={[]} viewport={sheetScan} zoom="actual" fit="contain" />
                </div>
              </div>
              <figcaption>修正后渲染图</figcaption>
            </figure>}
          </div>}
          <aside className="proof-location" aria-label={`勘误所在位置：${record.location.volume}·${record.location.radical}·${record.location.headword}`}>
            <span>{record.location.volume}</span><span className="proof-location-sep" aria-hidden>·</span><span>{record.location.radical}</span><span className="proof-location-sep" aria-hidden>·</span><span>{record.location.headword}</span>
          </aside>
          <div className="proof-errors correction-record-meta">
            <fieldset disabled aria-label="错误类别">
              {Object.entries(ERROR_LABELS).map(([key, label]) => (
                <label key={key} className="proof-error-option"><input type="checkbox" checked={record.category === key} readOnly /><span>{label}</span></label>
              ))}
            </fieldset>
            <div className="correction-record-facts">
              <p><b>原文</b><span>{record.original}</span></p>
              <p><b>{record.status === 'resolved' ? '修正' : '建议'}</b><span>{record.corrected ?? '待核对'}</span></p>
              <p><b>页面 ID</b><span>{record.pageId}</span></p>
              <p><b>选区</b><span>{record.selectedText}（{record.range.start}–{record.range.end}）</span></p>
              <p className="correction-record-explanation">{record.detail}</p>
            </div>
          </div>
        </div>
      </div>
    </dialog>
  )
}

export function CorrectionsPage() {
  useHomeTheme()
  const { records, source, loadError } = useCorrectionRecords()
  const [selectedId, setSelectedId] = useState<string>()
  const selected = useMemo(() => records.find(record => record.id === selectedId), [records, selectedId])

  return (
    <main className="corrections-page">
      <header className="corrections-topbar" aria-label="勘误页导航">
        <a className="corrections-brand" href="?" aria-label="返回康熙字典首页"><FileText aria-hidden size={19} /><span>康熙字典·武英殿刻本</span></a>
        <nav className="corrections-nav" aria-label="站点导航">
          <a href="?">首页</a>
          <a className="corrections-github" href="https://github.com/jiaowenjun/kxzd-dataset-viewer" target="_blank" rel="noreferrer" aria-label="打开查看器 GitHub 仓库"><GitHubMark /></a>
        </nav>
      </header>
      <section className="corrections-content" aria-labelledby="corrections-title">
        <div className="corrections-heading">
          <div><p className="corrections-kicker">COMMUNITY NOTES</p><h1 id="corrections-title">勘误记录</h1><p>记录阅读中发现的问题，帮助我们一起完善康熙字典数据。</p></div>
          <div className="corrections-summary"><span><strong>{records.length}</strong>条记录</span><i aria-hidden /><span><strong>{records.filter(record => record.status === 'resolved').length}</strong>条已解决</span><i aria-hidden /><span><strong>{records.filter(record => record.status === 'rejected').length}</strong>条已否决</span></div>
        </div>
        <div className={`corrections-notice ${source === 'demo' ? 'corrections-notice--warning' : ''}`}>
          <PencilLine aria-hidden size={17} />
          <span>{source === 'loading'
            ? '正在读取勘误记录…'
            : source === 'backend'
              ? '勘误记录已连接服务端，列表状态来自持久化数据。'
              : `当前后端不可用，正在显示演示数据。${loadError ? `（${loadError}）` : ''}`}</span>
        </div>
        <div className="corrections-list" aria-label="勘误记录列表">
          {records.map(record => <CorrectionCard key={record.id} record={record} onOpen={() => setSelectedId(record.id)} />)}
        </div>
      </section>
      <footer className="corrections-footer"><a href="?">返回首页</a><span aria-hidden>·</span><span>{source === 'backend' ? '记录由 Rust 服务保存' : '勘误记录演示页'}</span></footer>
      {selected && <CorrectionDialog record={selected} onClose={() => setSelectedId(undefined)} />}
    </main>
  )
}
