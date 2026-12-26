import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import { toc as bookToc } from 'virtual:kxzd/toc-data'
import { pageId, type PageDirectory, type PageEntry } from './catalog'
import { loadAnnotations } from './load-annotations'
import { sheetScan } from './ocr-paper'
import { projectSelection, type OcrRange } from './ocr-selection'
import {
  cropBounds, cropContext, cropLayout, proofreadSelection, renderBounds,
  renderCellPolygons, replacedLayout, singleColumn, type CropBounds,
} from './proofread'
import { MatrixPage } from './renderer/MatrixPage'
import { ScanCrop } from './scan-crop'
import type { Polygon, ScanAnnotations } from './scan-annotations'
import { tocForDirectory, tocPlace, type TocPlace } from './toc'
import { loadDirectory, usePageFonts } from './use-page-directory'
import { useRenderSmallFont } from './use-render-small-font'
import { useSelectionHeadword } from './use-selection-headword'
import './selection-crops.css'

type CropPage = {
  data: ScanAnnotations
  scan: RefObject<HTMLElement | null> | string
  cssFonts?: boolean
  location: TocPlace & { headword?: string }
}

export type SelectionCropsProps = {
  pageId: string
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
}

type LoadedPage = { data: ScanAnnotations; entry: PageEntry; directory: PageDirectory }

async function loadCropPage(page: number, signal: AbortSignal): Promise<LoadedPage> {
  const directory = await loadDirectory(signal)
  const entry = await directory.lookup(page)
  if (entry.page !== page) throw new Error('找不到对应的页面 ID')
  const { data, status } = await loadAnnotations(entry, path => import.meta.env.BASE_URL + path, signal)
  if (!data) throw new Error(status || '页面标注尚未载入')
  return { data, entry, directory }
}

function CropError({ message }: { message: string }) {
  return <p className="proof-crop-message" role="alert">无法还原选区：{message}</p>
}

export function SelectionCrops(props: SelectionCropsProps) {
  const { reader, pageId: id } = props
  if (!/^kwyd-\d{5}$/.test(id) || (reader && pageId(reader.data.page) !== id)) {
    return <CropError message="页面 ID 无效或与页码不一致" />
  }
  return reader
    ? <CropView {...props} page={reader} />
    : <PageSelection key={id} {...props} />
}

function PageSelection(props: SelectionCropsProps) {
  const { pageId, range, showTitle = true, mode } = props
  const [result, setResult] = useState<LoadedPage | string>()
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    void loadCropPage(Number(pageId.slice(5)), signal).then(page => {
      if (!signal.aborted) setResult(page)
    }).catch(error => {
      if (!signal.aborted) setResult(error instanceof Error ? error.message : String(error))
    })
    return () => controller.abort()
  }, [pageId])

  const loaded = typeof result === 'string' ? undefined : result
  const cssFonts = usePageFonts(mode !== 'original' || showTitle ? loaded?.entry : undefined)
  const directory = loaded?.directory
  const place = useMemo(() => directory && showTitle
    ? tocPlace(tocForDirectory(bookToc, directory).toc, loaded.data.page) : {}, [directory, loaded, showTitle])
  const headword = useSelectionHeadword(showTitle ? loaded?.data : undefined, range.start, directory)
  if (typeof result === 'string') return <CropError message={result} />
  if (!loaded) return <p className="proof-crop-message" role="status">正在加载对比图…</p>
  const { data, entry } = loaded
  const path = entry.original ?? entry.image
  if (mode !== 'rendered' && !path) return <CropError message="页面没有可用的原图" />
  return <CropView {...props} page={{
    data, scan: import.meta.env.BASE_URL + path, cssFonts, location: { ...place, headword },
  }} />
}

function prepareCrops(data: ScanAnnotations, range: OcrRange, mode: SelectionCropsProps['mode'],
  expectedText?: string, originalText?: string) {
  const { ocr, layout, page } = data
  const { start, end } = range
  if (!ocr) return '页面没有可用的 OCR 标注'
  if (!layout && mode !== 'original') return '页面没有可用的排版标注'
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start >= end || end > ocr.text.length) {
    return '选区范围无效'
  }
  if (expectedText !== undefined && ocr.text.slice(start, end) !== expectedText) return '保存的选区文本与当前页面 OCR 不一致'
  const selection = projectSelection(ocr, range)
  if (!selection.cellIds.size) return '选区没有可还原的字格'
  const proof = proofreadSelection(ocr, layout, selection)
  const selected = proof.layout && cropLayout(proof.layout, proof.cellIds)
  // 单列紧贴字格裁切。跨列时两侧均保留十分之一格，并压暗选区外的内容。
  const focus = !!selected && !singleColumn(selected)
  const padding = focus ? 0.1 : 0
  const scan = mode === 'rendered' ? null : cropBounds(proof.scanPolygons, data, data.width / 20 * padding)
  if (mode !== 'rendered' && !scan) return '选区没有可生成的原图裁片'
  const bounds = mode === 'original' || !selected ? null : renderBounds(page, selected, padding)
  if (mode !== 'original' && !bounds) return '选区没有可生成的排版裁片'
  const render = bounds && selected && proof.layout && {
    bounds,
    cells: renderCellPolygons(page, selected, proof.cellIds),
    layout: focus ? cropContext(page, proof.layout, bounds, proof.cellIds) : selected,
  }
  const before = render && originalText !== undefined
    ? replacedLayout(render.layout, ocr, range, originalText) : undefined
  return { proof, focus, scan, render, before }
}

function ProofCellMarkers({ bounds, cells, marked, onToggle, label }: {
  bounds: CropBounds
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

function CropFigure({ bounds, height, label, caption, cells, marked, onToggle, dimmed, children }: {
  bounds: CropBounds
  height: number
  label: string
  caption?: string
  cells: ReadonlyMap<string, Polygon>
  marked: ReadonlySet<string>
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
        <ProofCellMarkers bounds={bounds} cells={cells} marked={marked} onToggle={onToggle} label={label} />
      </div>
      {caption && <figcaption>{caption}</figcaption>}
    </figure>
  )
}

function CropView({ page, range, mode = 'both', showTitle = true, markedCellIds, onToggleMark,
  expectedText, originalText, showCaptions }: SelectionCropsProps & { page: CropPage }) {
  const { data, scan: source, cssFonts, location } = page
  const { start, end } = range
  const crops = useMemo(() => prepareCrops(data, { start, end }, mode, expectedText, originalText),
    [data, start, end, mode, expectedText, originalText])
  const font = useRenderSmallFont(cssFonts, mode !== 'original')
  const marked = useMemo(() => new Set(markedCellIds), [markedCellIds])
  if (typeof crops === 'string') return <CropError message={crops} />
  const { scan, render, before, focus, proof } = crops
  const parts = [location.volume, location.radical, location.headword].filter(Boolean)
  const height = (render?.bounds.height ?? scan!.height) * 1.35
  const common = { height, marked, onToggle: onToggleMark }
  return (
    <div className="selection-crops" data-render-small-font={font.applied}>
      {showTitle && parts.length > 0 && <aside className="proof-location" aria-label={`选中文字所在位置：${parts.join('·')}`}>
        {parts.map((part, index) => <Fragment key={index}>
          {index > 0 && <span className="proof-location-sep" aria-hidden="true">·</span>}
          <span>{part}</span>
        </Fragment>)}
      </aside>}
      {scan && <CropFigure {...common} bounds={scan} cells={proof.scanCells} label="原图裁片"
        caption={showCaptions ? '原图裁片' : undefined}>
        <ScanCrop source={source} page={data} bounds={scan} polygons={proof.scanPolygons} focus={focus} />
      </CropFigure>}
      {/* 渲染图对比：给 originalText（修复前文本）时替换进当前排版当修复前、该页当前标注当修复后；
          没给时只有当前页一张，即修复前的样子。 */}
      {render && [before ?? render.layout, before && render.layout].map((layout, index) => layout && (
        <CropFigure key={index} {...common} bounds={render.bounds} cells={render.cells} dimmed={focus}
          label={index ? '修复后渲染图裁片' : before ? '修复前渲染图裁片' : '渲染图裁片'}
          caption={showCaptions ? (index ? '修复后渲染裁片' : '修复前渲染裁片') : undefined}>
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
