import { PencilLine, X } from 'lucide-react'
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { pageId, type PageDirectory } from './catalog'
import { loadAnnotations } from './load-annotations'
import { sheetScan } from './ocr-paper'
import type { OcrRange, projectSelection } from './ocr-selection'
import { cropBounds, cropContext, cropLayout, proofreadSelection, renderBounds, renderCellPolygons, selectionDistances, singleColumn } from './proofread'
import { headwordAt, isDirectoryPage, pageHeadwords } from './proofread-location'
import { MatrixPage } from './renderer/MatrixPage'
import type { PageLayout } from './renderer/page-layout'
import type { Polygon, ScanAnnotations } from './scan-annotations'
import type { Size } from './scan-zoom'
import type { TocPlace } from './toc'
import { useRenderSmallFont } from './use-render-small-font'

type ScanRef = RefObject<HTMLElement | null>

export function proofPreviewSize(source: Size, render: Size, viewport: Size,
  { withCorrection = false, metadataBelow = false } = {}) {
  const gap = viewport.width >= 721 ? 32 : 28
  const cropGap = metadataBelow && viewport.width <= 560 ? 12 : gap
  // 62px 包含面板边框、内边距和位置列。桌面端另留类别栏。
  const sideWidth = metadataBelow ? 62 + cropGap * 2 : 182 + gap * 3
  const sourceRatio = source.width / source.height
  const renderRatio = render.width / render.height
  const heightLimit = Math.min(render.height * 1.35, viewport.height - 146)
  const maxWidth = Math.min(1080, viewport.width - 24)
  const width = Math.min(maxWidth, Math.max(320, Math.ceil(
    sideWidth + heightLimit * (sourceRatio + renderRatio),
  )))
  const widthForCrops = width - sideWidth - (withCorrection ? cropGap : 0)
  const cropHeightLimit = metadataBelow ? Math.min(heightLimit, viewport.height - 220) : heightLimit
  const height = Math.max(1, Math.min(cropHeightLimit,
    widthForCrops / (sourceRatio + renderRatio * (withCorrection ? 2 : 1))))
  return { width, height }
}

const ERROR_TYPES = [
  { key: 'glyph', label: '字错' },
  { key: 'space', label: '空格错' },
  { key: 'title', label: '书名框错' },
] as const

type ProofreadError = typeof ERROR_TYPES[number]['key']

async function saveCorrectionRecord(page: number, range: OcrRange, place: TocPlace, selectedText: string,
  details: { markedCellIds: readonly string[] } | { category: ProofreadError }) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if ('category' in details) headers['x-kxzd-app'] = '1'
  const response = await fetch(import.meta.env.BASE_URL + '__app/corrections', {
    method: 'POST', headers,
    body: JSON.stringify({
      pageId: pageId(page), page,
      range: { start: range.start, end: range.end, direction: range.direction ?? 'none' },
      selectedText, ...details,
      location: { volume: place.volume ?? '', radical: place.radical ?? '', headword: selectedText },
    }),
  })
  if (!response.ok) throw new Error(`勘误记录提交失败（${response.status}）`)
}

// 遮罩只栅格化字格，不缩小底图。按小字格的比例生成，随裁片一起缩放。
export function makeScanCrop(polygons: Polygon[], page: Size, focus: boolean) {
  const unit = page.width / 20
  // 跨列选区四周留十分之一格的边距。单列选区裁到选区本身，免得两侧露出相邻列的窄条。
  const bounds = cropBounds(polygons, page, focus ? unit * 0.1 : 0)
  if (!bounds || !focus) return bounds && { bounds, dim: null }
  const canvas = document.createElement('canvas')
  const samples = 24
  const width = canvas.width = Math.ceil(bounds.width * samples / unit)
  const height = canvas.height = Math.ceil(bounds.height * samples / unit)
  const ctx = canvas.getContext('2d')!
  ctx.scale(width / bounds.width, height / bounds.height)
  ctx.translate(-bounds.x, -bounds.y)
  for (const points of polygons) {
    ctx.beginPath()
    for (const [x, y] of points) ctx.lineTo(x, y)
    ctx.fill()
  }
  const pixels = ctx.getImageData(0, 0, width, height)
  const feather = selectionDistances(new Uint32Array(pixels.data.buffer), width)
  // 羽化带从选区外沿平滑升起，宽度 band 以采样点计，放不进裁片的部分由裁片边缘截断。
  const band = samples * 0.1
  for (let i = 0; i < feather.length; i++) {
    const t = Math.min(1, feather[i] / band)
    pixels.data[i * 4 + 3] = 255 * t * t * (3 - 2 * t)
  }
  ctx.putImageData(pixels, 0, 0)
  return { bounds, dim: { image: `url(${canvas.toDataURL()})`, radius: unit * 0.03 } }
}

export type ProofCrop = NonNullable<ReturnType<typeof makeScanCrop>>

export function proofreadRender(data: ScanAnnotations, layout: PageLayout,
  selection: ReturnType<typeof projectSelection>) {
  const proof = proofreadSelection(data.ocr!, layout, selection)
  const selected = cropLayout(proof.layout, proof.cellIds)
  // 单列选区只显示选区本身：不加遮罩，也不留边距，免得两侧露出相邻列的窄条。
  const focus = !singleColumn(selected)
  const bounds = renderBounds(data.page, selected, focus ? 0.1 : 0)
  if (!bounds) return null
  return {
    proof,
    render: {
      bounds,
      focus,
      layout: focus ? cropContext(data.page, proof.layout, bounds, proof.cellIds) : selected,
      cells: renderCellPolygons(data.page, selected, proof.cellIds),
    },
  }
}

export function ProofCellMarkers({ bounds, cells, marked, onToggle, label }: {
  bounds: ProofCrop['bounds']
  cells: ReadonlyMap<string, Polygon>
  marked: ReadonlySet<string>
  onToggle?: (id: string) => void
  label?: string
}) {
  return (
    <svg className="proof-cell-markers" viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`}
      preserveAspectRatio="none" role={onToggle ? 'group' : undefined} aria-label={label}
      aria-hidden={onToggle ? undefined : true}>
      {[...cells].map(([id, points], index) => (onToggle || marked.has(id)) && (
        <polygon key={id} points={points.map(point => point.join(',')).join(' ')}
          vectorEffect="non-scaling-stroke" data-marked={marked.has(id) || undefined}
          role={onToggle ? 'button' : undefined} tabIndex={onToggle ? 0 : undefined}
          aria-label={onToggle ? `字格 ${index + 1}` : undefined}
          aria-pressed={onToggle ? marked.has(id) : undefined}
          onClick={onToggle && (() => onToggle(id))}
          onKeyDown={onToggle && (event => {
            if (event.key !== 'Enter' && event.key !== ' ') return
            event.preventDefault()
            if (!event.repeat) onToggle(id)
          })} />
      ))}
    </svg>
  )
}

// 直接从阅读器已解码的图像裁切，不包含线框与选区黄底。高清图到达后原位替换预览裁片。
function ScanCrop({ scan, page, crop, height, children }: {
  scan: ScanRef; page: Size; crop: ProofCrop; height: number; children?: ReactNode
}) {
  const figure = useRef<HTMLDivElement>(null)
  const scale = height / crop.bounds.height
  useLayoutEffect(() => {
    const pane = scan.current!
    const root = figure.current!
    const { bounds } = crop
    function draw() {
      const image = pane.querySelector<HTMLImageElement>('.scan-original[data-ready="true"]')
        ?? pane.querySelector<HTMLImageElement>('.scan-image')
      if (!image?.naturalWidth) return
      const sx = image.naturalWidth / page.width
      const sy = image.naturalHeight / page.height
      const targets = root.querySelectorAll('canvas')
      targets.forEach((target, index) => {
        // 模糊层无需保留整页分辨率。
        const scale = index ? Math.min(1, 800 / Math.max(bounds.width * sx, bounds.height * sy)) : 1
        target.width = Math.ceil(bounds.width * sx * scale)
        target.height = Math.ceil(bounds.height * sy * scale)
        target.getContext('2d')!.drawImage(image, bounds.x * sx, bounds.y * sy,
          bounds.width * sx, bounds.height * sy, 0, 0, target.width, target.height)
      })
    }
    draw()
    const observer = new MutationObserver(draw)
    observer.observe(pane, { subtree: true, attributes: true, attributeFilter: ['data-ready'] })
    return () => observer.disconnect()
  }, [scan, page, crop])
  return (
      <div ref={figure} className="proof-crop" aria-hidden={children ? undefined : true} style={{ height, width: scale * crop.bounds.width }}>
        <canvas />
        {/* 变暗：选区外先垫一层轻微模糊，再压暗。WebKit 的 backdrop-filter 与 mask 一起用时会漏掉模糊，
            模糊直接加在扫描图副本上。 */}
        {crop.dim && <>
          <div className="proof-mask" style={{ maskImage: crop.dim.image, filter: `blur(${crop.dim.radius * scale}px)` }}>
            <canvas />
          </div>
          <div className="proof-dim" style={{ maskImage: crop.dim.image }} />
        </>}
        {children}
      </div>
  )
}

type ProofreadProps = {
  scan: ScanRef
  data: ScanAnnotations
  layout: PageLayout
  selection: ReturnType<typeof projectSelection>
  range: OcrRange
  directory: PageDirectory
  place: TocPlace
  cssFonts: boolean | undefined
  onClose: () => void
}

// 当前页没有选中文字以前的字头时，沿可读页往前找最近的一个字头：续文页的正文接在上一页的词条里。
// 遇到目录页就停：目录之前的字头不属于目录之后的正文。
async function previousPageHeadword(directory: PageDirectory, page: number, signal: AbortSignal) {
  let at = directory.pages.indexOf(page)
  while (--at >= 0) {
    try {
      const entry = await directory.lookup(directory.pages[at])
      if (signal.aborted) return
      const result = await loadAnnotations(entry, path => import.meta.env.BASE_URL + path, signal)
      if (signal.aborted) return
      if (!result.data?.ocr || !result.data.layout) continue
      if (isDirectoryPage(result.data.ocr, result.data.layout)) return
      const headwords = pageHeadwords(result.data.ocr, result.data.layout)
      if (headwords.length) return headwords.at(-1)!.text
    } catch {
      if (signal.aborted) return
    }
  }
}

export function ProofreadDialog({ scan, data, layout, selection, range, directory, place, cssFonts, onClose }: ProofreadProps) {
  const desktop = (window as Window & { __KXZD_DESKTOP__?: boolean }).__KXZD_DESKTOP__ === true
  const dialog = useRef<HTMLDialogElement>(null)
  const font = useRenderSmallFont(cssFonts, true)
  const preview = useMemo(() => proofreadRender(data, layout, selection), [data, layout, selection])
  const proof = preview?.proof
  const render = preview?.render
  const source = useMemo(() => makeScanCrop(proof?.scanPolygons ?? [], data, render?.focus ?? false), [proof, data, render])
  const [size, setSize] = useState<ReturnType<typeof proofPreviewSize>>()
  const headwords = useMemo(() => data.ocr ? pageHeadwords(data.ocr, layout) : [], [data.ocr, layout])
  const localHeadword = useMemo(() => headwordAt(headwords, range.start)?.text, [headwords, range.start])
  const directoryPage = useMemo(() => data.ocr ? isDirectoryPage(data.ocr, layout) : false, [data.ocr, layout])
  const [previousHeadword, setPreviousHeadword] = useState<string>()
  const [errors, setErrors] = useState<ReadonlySet<ProofreadError>>(() => new Set())
  const [marked, setMarked] = useState<ReadonlySet<string>>(() => new Set())
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState<string>()
  const selectedText = data.ocr?.text.slice(range.start, range.end) ?? ''
  const canSubmit = !!selectedText && !submitting && (!desktop || errors.size > 0)

  useEffect(() => {
    setPreviousHeadword(undefined)
    if (localHeadword || directoryPage) return
    const controller = new AbortController()
    void previousPageHeadword(directory, data.page, controller.signal).then(word => {
      if (!controller.signal.aborted) setPreviousHeadword(word)
    })
    return () => controller.abort()
  }, [directory, directoryPage, localHeadword, data.page])

  const parts = [place.volume, place.radical, localHeadword ?? previousHeadword].filter((part): part is string => !!part)

  const toggleError = (error: ProofreadError) => setErrors(current => {
    const next = new Set(current)
    if (next.has(error)) next.delete(error)
    else next.add(error)
    return next
  })

  const toggleMarked = (id: string) => setMarked(current => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setSubmitError(undefined)
    const submission = desktop
      ? Promise.all([...errors].map(category => saveCorrectionRecord(data.page, range, place, selectedText, { category })))
      : saveCorrectionRecord(data.page, range, place, selectedText, { markedCellIds: [...marked] })
    void submission.then(() => {
      dialog.current?.close()
    }).catch(error => {
      const message = error instanceof Error ? error.message : String(error)
      setSubmitError(message || '勘误记录提交失败')
    }).finally(() => {
      setSubmitting(false)
    })
  }

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    if (!source || !render) return
    const a = source.bounds
    const b = render.bounds
    const resize = () => {
      // 对齐两张裁片的上下沿，各自保留宽高比。短选区放大，长选区完整放进视口。
      setSize(proofPreviewSize(a, b, { width: window.innerWidth, height: window.innerHeight }, { metadataBelow: !desktop }))
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [source, render, desktop])

  const height = size?.height ?? 0
  const scale = render ? height / render.bounds.height : 1
  return (
    <dialog ref={dialog} className="proof-dialog" role="dialog" aria-label="勘误" data-render-small-font={font.applied} style={{ width: size?.width }}
      onClose={onClose} onClick={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}>
      <div className="proof-panel">
        <header>
          <PencilLine aria-hidden="true" size={17} />
          <h2>勘误</h2>
          <span>第 {data.page} 页</span>
          <button type="button" aria-label="关闭勘误" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <div className={desktop ? 'proof-body' : 'proof-body proof-body--actions-below'}>
          {source && render && proof ? <div className="proof-pair">
            <figure>
              <ScanCrop scan={scan} page={data} crop={source} height={height}>
                {!desktop && <ProofCellMarkers bounds={source.bounds} cells={proof.scanCells} marked={marked}
                  onToggle={toggleMarked} label="原图裁片" />}
              </ScanCrop>
            </figure>
            <figure>
              <div className={render.focus ? 'proof-crop proof-render-dimmed' : 'proof-crop'} style={{ height, width: scale * render.bounds.width }}>
                <div className="proof-sheet" style={{
                  transform: `scale(${scale}) translate(${-render.bounds.x}px, ${-render.bounds.y}px)`,
                }}>
                  <MatrixPage page={data.page} layout={render.layout} selected={proof.cellIds} layers={[]}
                    viewport={sheetScan} zoom="actual" fit="contain" />
                </div>
                {!desktop && <ProofCellMarkers bounds={render.bounds} cells={render.cells} marked={marked}
                  onToggle={toggleMarked} label="渲染图裁片" />}
              </div>
            </figure>
          </div> : <p>此选区没有可对照的字格</p>}
          {parts.length > 0 && <aside className="proof-location" aria-label={`选中文字所在位置：${parts.join('·')}`}>
            {parts.map((part, index) => <Fragment key={index}>
              {index > 0 && <span className="proof-location-sep" aria-hidden="true">·</span>}
              <span>{part}</span>
            </Fragment>)}
          </aside>}
          <form className={desktop ? 'proof-errors' : 'proof-controls'} onSubmit={submit}>
            {desktop && <fieldset aria-label="错误类别">
              {ERROR_TYPES.map(({ key, label }) => (
                <label key={key} className="proof-error-option">
                  <input type="checkbox" name="proofread-error" value={key}
                    checked={errors.has(key)} onChange={() => toggleError(key)} />
                  <span>{label}</span>
                </label>
              ))}
            </fieldset>}
            {submitError && <p className="proof-submit-error" role="alert">{submitError}</p>}
            <div className="proof-actions">
              <button type="button" onClick={() => dialog.current?.close()}>取消</button>
              <button type="submit" disabled={!canSubmit}>{submitting ? '提交中…' : '提交'}</button>
            </div>
          </form>
        </div>
        {!desktop && source && render && <p>点击字格可标记勘误重点，再点一次取消。</p>}
        {selection.cellIds.size > selection.polygons.length && <p>部分字格缺少原图坐标</p>}
      </div>
    </dialog>
  )
}
