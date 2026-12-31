import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { toc as bookToc } from 'virtual:kxzd/toc-data'
import { pageId, type PageDirectory, type PageEntry } from './catalog'
import { loadAnnotations } from './load-annotations'
import { sheetScan } from './ocr-paper'
import type { OcrRange } from './ocr-selection'
import {
  selectionRendering, selectionGeometry,
  renderCellPolygons, replacedLayout, type CropBounds,
} from './proofread'
import { MatrixPage } from './renderer/MatrixPage'
import type { PageLayout } from './renderer/page-layout'
import { hasListAssets, scanCropName } from './list-assets'
import type { JpegCrop } from './progressive-jpeg'
import { ScanCrop } from './scan-crop'
import type { Polygon, ScanAnnotations } from './scan-annotations'
import { tocForDirectory, tocPlace, type TocPlace } from './toc'
import { useUiText } from './ui-locale'
import { loadDirectory, usePageFonts } from './use-page-directory'
import { useDetailFonts } from './use-detail-fonts'
import { useSelectionHeadword } from './use-selection-headword'
import './selection-crops.css'

type CropPage = {
  data: ScanAnnotations
  jpeg?: JpegCrop
  scan: RefObject<HTMLElement | null> | string
  location: TocPlace & { headword?: string }
}

export type SelectionCropsProps = {
  pageId: string
  detailId?: string
  range: OcrRange
  mode?: 'original' | 'rendered' | 'both'
  showTitle?: boolean
  markedCellIds?: readonly string[] | ReadonlySet<string>
  onToggleMark?: (id: string) => void
  /** 阅读器已有的标注、扫描图与目录位置，可跳过独立加载。 */
  reader?: CropPage
  /** 回放已保存的选区时，核对原文，避免标注更新后展示错位的字格。 */
  expectedText?: string
  /** 勘误详情的修复前选区文本：替换进当前排版还原修复前的样子，修复后即该页当前标注。 */
  originalText?: string
  showCaptions?: boolean
  /** 无修订对比时，渲染图图注使用调用方已本地化的文案；勘误对比仍用修订前/后。 */
  renderedCaption?: string
}

type LoadedPage = { data: ScanAnnotations; entry: PageEntry; directory: PageDirectory }

const noCells: ReadonlySet<string> = new Set()

async function loadCropPage(page: number, signal: AbortSignal): Promise<LoadedPage> {
  const directory = await loadDirectory(signal)
  const entry = await directory.lookup(page)
  if (entry.page !== page) throw new Error('找不到對應的頁面 ID')
  const { data, status } = await loadAnnotations(entry, path => import.meta.env.BASE_URL + path, signal)
  if (!data) throw new Error(status || '頁面標註尚未載入')
  return { data, entry, directory }
}

function CropError({ message }: { message: string }) {
  const t = useUiText()
  return <p className="proof-crop-message" role="alert">{t(`無法還原選區：${message}`)}</p>
}

export function SelectionCrops(props: SelectionCropsProps) {
  const { reader, pageId: id } = props
  if (!/^kwyd-\d{5}$/.test(id) || (reader && pageId(reader.data.page) !== id)) {
    return <CropError message="頁面 ID 無效或與頁碼不一致" />
  }
  return reader
    ? <CropView {...props} page={reader} />
    : <PageSelection key={props.detailId ?? id} {...props} />
}

function PageSelection(props: SelectionCropsProps) {
  const { pageId, range, showTitle = true, mode } = props
  const t = useUiText()
  const detail = useDetailFonts(props.detailId, packet =>
    packet.entry.page === Number(pageId.slice(5)) && packet.range.start === range.start && packet.range.end === range.end
    && packet.data.ocr?.text.slice(range.start, range.end) === props.expectedText
    && (props.originalText === undefined || props.originalText === packet.original))
  const fallback = detail === null
  const [result, setResult] = useState<LoadedPage | string>()
  useEffect(() => {
    if (!fallback) return
    const controller = new AbortController()
    const { signal } = controller
    void loadCropPage(Number(pageId.slice(5)), signal).then(page => {
      if (!signal.aborted) setResult(page)
    }).catch(error => {
      if (!signal.aborted) setResult(error instanceof Error ? error.message : String(error))
    })
    return () => controller.abort()
  }, [pageId, fallback])

  const loaded = typeof result === 'string' ? undefined : result
  usePageFonts(fallback && (mode !== 'original' || showTitle) ? loaded?.entry : undefined)
  const directory = loaded?.directory
  const place = useMemo(() => directory && showTitle
    ? tocPlace(tocForDirectory(bookToc, directory).toc, loaded.data.page) : {}, [directory, loaded, showTitle])
  const headword = useSelectionHeadword(showTitle ? loaded?.data : undefined, range.start, directory)
  if (detail) return <CropView {...props} page={{
    data: detail.data, scan: import.meta.env.BASE_URL + detail.entry.original,
    jpeg: detail.jpeg, location: detail.location ?? {},
  }} />
  if (typeof result === 'string') return <CropError message={result} />
  if (!loaded) return <p className="proof-crop-message" role="status">{t('正在載入對照圖…')}</p>
  const { data, entry } = loaded
  const path = entry.original ?? entry.image
  if (mode !== 'rendered' && !path) return <CropError message="頁面沒有可用的原圖" />
  return <CropView {...props} page={{
    data, scan: import.meta.env.BASE_URL + path, location: { ...place, headword },
  }} />
}

/** 排版里各字格的文本（raised 与各 band 的字格、大字条目），遍历结构与 replacedLayout 的替换一致。 */
function cellTexts(layout: PageLayout) {
  const texts = new Map<string, string>()
  for (const cell of layout.raised) texts.set(cell.cellId, cell.text)
  for (const band of layout.bands) for (const item of band.items) {
    if (item.kind === 'large') texts.set(item.cellId, item.text)
    else for (const cell of item.cells) texts.set(cell.cellId, cell.text)
  }
  return texts
}

function prepareCrops(data: ScanAnnotations, range: OcrRange, mode: SelectionCropsProps['mode'],
  expectedText?: string, originalText?: string) {
  const { ocr, layout, page } = data
  const { start, end } = range
  if (!ocr) return '頁面沒有可用的 OCR 標註'
  if (!layout && mode !== 'original') return '頁面沒有可用的排版標註'
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > ocr.text.length) {
    return '選區範圍無效'
  }
  if (expectedText !== undefined && ocr.text.slice(start, end) !== expectedText) return '保存的選區文本與當前頁面 OCR 不一致'
  const geometry = selectionGeometry(data, range)
  if (!geometry) return '選區沒有可還原的字格'
  const { proof, focus } = geometry
  const scan = mode === 'rendered' ? null : geometry.scan
  if (mode !== 'rendered' && !scan) return '選區沒有可生成的原圖裁片'
  const rendering = mode === 'original' ? undefined : selectionRendering(page, geometry)
  if (mode !== 'original' && !rendering) return '選區沒有可生成的排版裁片'
  const render = rendering && {
    ...rendering,
    cells: renderCellPolygons(page, rendering.layout, proof.cellIds),
  }
  const before = render && originalText !== undefined
    ? replacedLayout(render.layout, ocr, range, originalText) : undefined
  // 修复前后逐字对比（按字格文本）：变了的字格是真正的修订处，两张渲染裁片都用主题色描边（CSS data-diff）；
  // 提交者标了但没变的字格只在修复前保留浅红描边，修复后不描。原图与渲染图都有标记的修订处统一使用主题色。
  const diffCells = new Set<string>()
  if (before) {
    const texts = cellTexts(before)
    for (const id of proof.cellIds) {
      const span = ocr.cells.get(id)
      const text = span && texts.get(id)
      if (span && text !== undefined && text !== ocr.text.slice(span.start, span.end)) diffCells.add(id)
    }
  }
  return { proof, focus, scan, render, before, diffCells }
}

function ProofCellMarkers({ bounds, cells, marked, diff, onToggle, label }: {
  bounds: CropBounds
  cells: ReadonlyMap<string, Polygon>
  marked: ReadonlySet<string>
  diff?: ReadonlySet<string>
  onToggle?: (id: string) => void
  label?: string
}) {
  return (
    <svg className="proof-cell-markers" viewBox={`${bounds.x} ${bounds.y} ${bounds.width} ${bounds.height}`}
      preserveAspectRatio="none" role={onToggle ? 'group' : undefined} aria-label={label}
      aria-hidden={onToggle ? undefined : true}>
      {[...cells].map(([id, points], index) => (onToggle || marked.has(id) || diff?.has(id)) && (
        <polygon key={id} points={points.map(point => point.join(',')).join(' ')}
          vectorEffect="non-scaling-stroke" data-marked={marked.has(id) || undefined} data-diff={diff?.has(id) || undefined}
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

function CropFigure({ bounds, height, label, caption, cells, marked, diff, onToggle, dimmed, children }: {
  bounds: CropBounds
  height: number
  label: string
  caption?: string
  cells: ReadonlyMap<string, Polygon>
  marked: ReadonlySet<string>
  diff?: ReadonlySet<string>
  onToggle?: (id: string) => void
  dimmed?: boolean
  children: ReactNode
}) {
  const crop = useRef<HTMLDivElement>(null)
  // 每张裁片按相同比例收缩。用实际显示宽度同步纸面、遮罩和字格，兼容任意宽度的父容器。
  useLayoutEffect(() => {
    const node = crop.current!
    const observer = new ResizeObserver(([entry]) => {
      node.style.setProperty('--crop-scale', String(entry.contentRect.width / bounds.width))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [bounds.width])
  const ratio = bounds.width / bounds.height
  return (
    <figure style={{ width: `calc(min(${height}px, var(--crop-max-height, 100dvh)) * ${ratio})` }} aria-label={label}>
      <div ref={crop} className={dimmed ? 'proof-crop proof-render-dimmed' : 'proof-crop'} style={{ aspectRatio: ratio }}>
        {children}
        <ProofCellMarkers bounds={bounds} cells={cells} marked={marked} diff={diff} onToggle={onToggle} label={label} />
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  )
}

function CropView({ page, range, mode = 'both', showTitle = true, markedCellIds, onToggleMark,
  expectedText, originalText, showCaptions, renderedCaption }: SelectionCropsProps & { page: CropPage }) {
  const { data, scan: source, location } = page
  const t = useUiText()
  const { start, end } = range
  const crops = useMemo(() => prepareCrops(data, { start, end }, mode, expectedText, originalText),
    [data, start, end, mode, expectedText, originalText])
  const marked = useMemo(() => new Set(markedCellIds), [markedCellIds])
  if (typeof crops === 'string') return <CropError message={crops} />
  const { scan, render, before, focus, proof, diffCells } = crops
  const parts = [location.volume, location.radical, location.headword].filter(Boolean)
  const height = (render?.bounds.height ?? scan!.height) * 1.35
  const common = { height, onToggle: onToggleMark }
  const scanDiff = before ? new Set([...marked].filter(id => diffCells.has(id))) : undefined
  return (
    <div className="selection-crops">
      {showTitle && parts.length > 0 && <aside className="proof-location" aria-label={t(`選取文字所在位置：${parts.join('·')}`)}>
        {parts.map((part, index) => <Fragment key={index}>
          {index > 0 && <span className="proof-location-sep" aria-hidden="true">·</span>}
          <span>{part}</span>
        </Fragment>)}
      </aside>}
      {scan && <CropFigure {...common} marked={marked} diff={scanDiff} bounds={scan} cells={proof.scanCells} label={t('原圖裁片')}
        caption={showCaptions ? t('原圖') : undefined}>
        <ScanCrop source={source} jpeg={page.jpeg}
          cropUrl={typeof source === 'string' && hasListAssets()
            ? import.meta.env.BASE_URL + 'list-assets/' + scanCropName(data.sha256, scan) : undefined}
          page={data} bounds={scan} polygons={proof.scanPolygons} focus={focus} />
      </CropFigure>}
      {/* 渲染图对比：给 originalText（修复前文本）时替换进当前排版当修复前、该页当前标注当修复后；
          没给时只有当前页一张，即修复前的样子。对比出变了的字格（diffCells）两张都描主题色；
          提交者标了但没变的字格只在修复前描浅红（修复后不描），与列表行的两行标记同规则。 */}
      {render && [before ?? render.layout, before && render.layout].map((layout, index) => layout && (
        <CropFigure key={index} {...common} bounds={render.bounds} cells={render.cells} dimmed={focus}
          marked={before
            ? index ? noCells : new Set([...marked].filter(id => !diffCells.has(id)))
            : marked}
          diff={before ? diffCells : undefined}
          label={t(index ? '修復後渲染圖裁片' : before ? '修復前渲染圖裁片' : '渲染圖裁片')}
          caption={showCaptions ? (before ? t(index ? '修訂後' : '修訂前') : renderedCaption ?? t('修訂前')) : undefined}>
          <div className="proof-sheet" style={{
            transform: `scale(var(--crop-scale)) translate(${-render.bounds.x}px, ${-render.bounds.y}px)`,
          }}>
            <MatrixPage page={data.page} layout={layout} selected={proof.cellIds} layers={[]}
              viewport={sheetScan} zoom="actual" fit="contain" />
          </div>
        </CropFigure>
      ))}
    </div>
  )
}
