import { Check, ChevronLeft, CircleX, Clock3, FileText, PencilLine, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { pageId, type PageEntry } from './catalog'
import { useHomeTheme } from './home-page'
import { loadAnnotations } from './load-annotations'
import { MatrixPage } from './renderer/MatrixPage'
import type { PageLayout } from './renderer/page-layout'
import { sheetScan } from './ocr-paper'
import { graphemes, projectSelection, type OcrText } from './ocr-selection'
import { correctionsHref, readerSelectionHref } from './reader-selection'
import { makeScanCrop, proofPreviewSize, proofreadRender, type ProofCrop } from './proofread-dialog'
import { loadDirectory, usePageFonts } from './use-page-directory'
import { useRenderSmallFont } from './use-render-small-font'
import type { ScanAnnotations } from './scan-annotations'
import './corrections-page.css'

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
  if (payload.schemaVersion !== 'kxzd-correction-record/v4' || payload.rangeEncoding !== 'utf-16-half-open'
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

const ERROR_LABELS: Record<CorrectionError, string> = {
  glyph: '字错',
  space: '空格错',
  title: '书名框错',
}

type CorrectionPreview =
  | { status: 'loading' }
  | { status: 'error'; message: string }
  | {
    status: 'ready'
    data: ScanAnnotations & { ocr: OcrText }
    entry: PageEntry
    sourceUrl: string
    crop: ProofCrop
    render: NonNullable<ReturnType<typeof proofreadRender>>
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
      if (active) setPreview({ status: 'ready', data: { ...data, ocr: data.ocr }, entry,
        sourceUrl: import.meta.env.BASE_URL + sourcePath, crop, render })
    })().catch(error => {
      if (active && !controller.signal.aborted) setPreview({ status: 'error', message: errorMessage(error) })
    })
    return () => { active = false; controller.abort() }
  }, [record])
  return preview
}

function correctedLayout(layout: PageLayout, ocr: OcrText, range: CorrectionRange, corrected: string) {
  const before = [...graphemes.segment(ocr.text.slice(range.start, range.end))]
  const after = [...graphemes.segment(corrected)].map(part => part.segment)
  let start = 0
  while (start < before.length && before[start].segment === after[start]) start++
  let end = before.length
  let replacementEnd = after.length
  while (end > start && replacementEnd > start && before[end - 1].segment === after[replacementEnd - 1]) {
    end--
    replacementEnd--
  }
  if (start === end && start === replacementEnd) return layout

  // 保留未变动的前后字格。插入文字附在相邻的选中字格内。
  if (start === end && start > 0) start--
  else if (start === end) { end++; replacementEnd++ }
  const changeStart = range.start + (before[start]?.index ?? 0)
  const changeEnd = range.start + (before[end]?.index ?? range.end - range.start)
  const replacement = after.slice(start, replacementEnd)
  const cells = [...ocr.cells].filter(([, span]) => span.start < changeEnd && span.end > changeStart)
  const values = new Map<string, string>()
  cells.forEach(([id, span], index) => {
    const start = Math.max(span.start, changeStart)
    const end = Math.min(span.end, changeEnd)
    const size = [...graphemes.segment(ocr.text.slice(start, end))].length
    const text = replacement.splice(0, index === cells.length - 1 ? replacement.length : size).join('')
    values.set(id, ocr.text.slice(span.start, start) + text + ocr.text.slice(end, span.end))
  })
  const replace = <T extends { cellId: string; text: string; empty: boolean }>(cell: T): T => {
    const text = values.get(cell.cellId)
    return text === undefined ? cell : { ...cell, text, empty: !text.trim() }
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
        <span className="correction-card__change"><span>{record.original}</span><span aria-hidden>→</span><span>{record.status === 'resolved' ? record.corrected : record.status === 'rejected' ? '已否决' : '待处理'}</span></span>
        <span className="correction-card__meta">
          提交于 {formatCorrectionDate(record.submittedAt)}
          {record.resolvedAt && ` · 处理于 ${formatCorrectionDate(record.resolvedAt)}`}
        </span>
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
  const cssFonts = usePageFonts(preview.status === 'ready' ? preview.entry : undefined)
  const font = useRenderSmallFont(cssFonts, true)
  const [size, setSize] = useState<ReturnType<typeof proofPreviewSize>>()
  const resolved = record.status === 'resolved'
  const corrected = useMemo(() => preview.status === 'ready' && record.status === 'resolved' && record.corrected !== undefined
    ? correctedLayout(preview.render.render.layout, preview.data.ocr, record.range, record.corrected)
    : undefined, [preview, record])
  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])
  useLayoutEffect(() => {
    if (preview.status !== 'ready') return
    const resize = () => {
      const viewport = { width: window.innerWidth, height: window.innerHeight }
      setSize(proofPreviewSize(preview.crop.bounds, preview.render.render.bounds, viewport,
        { withCorrection: !!corrected, metadataBelow: viewport.width <= 560 || resolved }))
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [corrected, preview, resolved])

  const height = size?.height ?? 0
  const renderScale = preview.status === 'ready' ? height / preview.render.render.bounds.height : 1

  return (
    <dialog ref={dialog} className="proof-dialog correction-record-dialog" aria-label="勘误详情" data-render-small-font={font.applied} style={{ width: size?.width }}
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
        <div className="proof-body correction-record-body" data-resolved={resolved || undefined}>
          {preview.status === 'loading' && <p className="correction-preview-message">正在加载对比图…</p>}
          {preview.status === 'error' && <p className="correction-preview-message correction-preview-message--error">无法还原选区：{preview.message}</p>}
          {preview.status === 'ready' && size && <div className="proof-pair correction-record-pair">
            <figure style={{ width: height * preview.crop.bounds.width / preview.crop.bounds.height }}>
              <OriginalCorrectionCrop sourceUrl={preview.sourceUrl} page={preview.data} crop={preview.crop} height={height} />
              <figcaption>原图裁片</figcaption>
            </figure>
            <figure style={{ width: renderScale * preview.render.render.bounds.width }}>
              <div className={preview.render.render.focus ? 'proof-crop proof-render-dimmed' : 'proof-crop'}
                style={{ height, width: renderScale * preview.render.render.bounds.width }}>
                <div className="proof-sheet" style={{ transform: `scale(${renderScale}) translate(${-preview.render.render.bounds.x}px, ${-preview.render.render.bounds.y}px)` }}>
                  <MatrixPage page={preview.data.page} layout={preview.render.render.layout} selected={preview.render.proof.cellIds} layers={[]} viewport={sheetScan} zoom="actual" fit="contain" />
                </div>
              </div>
              <figcaption>修复前渲染裁片</figcaption>
            </figure>
            {corrected && <figure style={{ width: renderScale * preview.render.render.bounds.width }}>
              <div className={preview.render.render.focus ? 'proof-crop proof-render-dimmed' : 'proof-crop'}
                style={{ height, width: renderScale * preview.render.render.bounds.width }}>
                <div className="proof-sheet" style={{ transform: `scale(${renderScale}) translate(${-preview.render.render.bounds.x}px, ${-preview.render.render.bounds.y}px)` }}>
                  <MatrixPage page={preview.data.page} layout={corrected} selected={preview.render.proof.cellIds} layers={[]} viewport={sheetScan} zoom="actual" fit="contain" />
                </div>
              </div>
              <figcaption>修复后渲染裁片</figcaption>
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
