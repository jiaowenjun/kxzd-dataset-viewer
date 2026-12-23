import { PencilLine, X } from 'lucide-react'
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { sheetScan } from './ocr-paper'
import type { projectSelection } from './ocr-selection'
import { cropBounds, cropContext, cropLayout, renderPolygons, renderBounds, selectionDistances } from './proofread'
import { MatrixPage } from './renderer/MatrixPage'
import type { PageLayout } from './renderer/page-layout'
import type { Polygon, ScanAnnotations } from './scan-annotations'
import type { Size } from './scan-zoom'
import { useRenderSmallFont } from './use-render-small-font'

type ScanRef = RefObject<HTMLElement | null>
type ScanMode = 'blurred' | 'dimmed'
type RenderMode = 'hidden' | ScanMode

const scanModes: { value: ScanMode; label: string }[] = [
  { value: 'blurred', label: '模糊' },
  { value: 'dimmed', label: '变暗' },
]
const renderModes: { value: RenderMode; label: string }[] = [
  { value: 'hidden', label: '隐藏' },
  { value: 'blurred', label: '模糊' },
  { value: 'dimmed', label: '变暗' },
]

// 遮罩只栅格化字格，不缩小底图。按小字格的比例生成三层渐变，随裁片一起缩放。
function makeScanCrop(polygons: Polygon[], page: Size) {
  const unit = page.width / 20
  const bounds = cropBounds(polygons, page, unit * 0.1)
  if (!bounds) return null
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
  const inside = new Uint32Array(pixels.data.buffer)
  const distances = selectionDistances(inside, width)
  // 变暗的羽化带各方向等宽，用等权距离。下面会改写像素，要先算好。
  const feather = selectionDistances(inside, width, 1)
  const masks = [
    { from: 0, to: 0.35, blur: 0.06 },
    { from: 0.3, to: 1.6, blur: 0.11 },
    { from: 1.2, to: 7, blur: 0.24 },
  ].filter(({ from }) => distances.some(d => d > from * samples)).map(({ from, to, blur }) => {
    for (let i = 0; i < distances.length; i++) {
      pixels.data[i * 4 + 3] = 255 * (distances[i] / samples - from) / (to - from)
    }
    ctx.putImageData(pixels, 0, 0)
    return { image: `url(${canvas.toDataURL()})`, radius: unit * blur }
  })
  // 羽化带从选区外沿平滑升起，宽度 band 以采样点计，放不进裁片的部分由裁片边缘截断。
  const band = samples * 0.1
  for (let i = 0; i < feather.length; i++) {
    const t = Math.min(1, feather[i] / band)
    pixels.data[i * 4 + 3] = 255 * t * t * (3 - 2 * t)
  }
  ctx.putImageData(pixels, 0, 0)
  return { bounds, masks, dim: { image: `url(${canvas.toDataURL()})`, radius: unit * 0.03 } }
}

type ProofCrop = NonNullable<ReturnType<typeof makeScanCrop>>

// 直接从阅读器已解码的图像裁切，不包含线框与选区黄底。高清图到达后原位替换预览裁片。
function ScanCrop({ scan, page, crop, height, mode }: { scan: ScanRef; page: Size; crop: ProofCrop; height: number; mode: ScanMode }) {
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
      // 模式切换会销毁并新建模糊层 canvas。每次绘制时重新查询，不能复用旧节点集合。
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
  }, [scan, page, crop, mode])
  return (
      <div ref={figure} className="proof-crop" aria-hidden="true" style={{ height, width: scale * crop.bounds.width }}>
        <canvas />
        {/* WebKit 的 backdrop-filter 与 mask 一起用时会漏掉模糊，直接对扫描图的各层做滤镜。 */}
        {mode === 'blurred' && crop.masks.map(({ image, radius }) => (
          <div key={radius} className="proof-mask" style={{ maskImage: image, filter: `blur(${radius * scale}px)` }}>
            <canvas />
          </div>
        ))}
        {/* 变暗：选区外先垫一层轻微模糊，再压暗。 */}
        {mode === 'dimmed' && <>
          <div className="proof-mask" style={{ maskImage: crop.dim.image, filter: `blur(${crop.dim.radius * scale}px)` }}>
            <canvas />
          </div>
          <div className="proof-dim" style={{ maskImage: crop.dim.image }} />
        </>}
      </div>
  )
}

function ModeSelect<T extends string>({ label, value, options, onChange }: {
  label: string
  value: T
  options: readonly { value: T; label: string }[]
  onChange: (value: T) => void
}) {
  return <label className="proof-mode">
    <span>{label}</span>
    <select aria-label={label} value={value} onChange={event => onChange(event.target.value as T)}>
      {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
    </select>
  </label>
}

type ProofreadProps = {
  scan: ScanRef
  data: ScanAnnotations
  layout: PageLayout
  selection: ReturnType<typeof projectSelection>
  cssFonts: boolean | undefined
  onClose: () => void
}

export function ProofreadDialog({ scan, data, layout, selection, cssFonts, onClose }: ProofreadProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const font = useRenderSmallFont(cssFonts, true)
  const [scanMode, setScanMode] = useState<ScanMode>('blurred')
  const [renderMode, setRenderMode] = useState<RenderMode>('dimmed')
  const source = useMemo(() => makeScanCrop(selection.polygons, data), [selection, data])
  const render = useMemo(() => {
    const selected = cropLayout(layout, selection.cellIds)
    const bounds = renderBounds(data.page, selected)
    if (!bounds) return null
    return {
      bounds,
      layout: renderMode === 'hidden' ? selected : cropContext(data.page, layout, bounds,
        renderMode === 'dimmed' ? selection.cellIds : undefined),
      masks: renderMode === 'blurred' ? makeScanCrop(renderPolygons(data.page, selected), sheetScan)?.masks ?? [] : [],
    }
  }, [data.page, layout, renderMode, selection])
  const [height, setHeight] = useState(0)

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
    if (!source || !render) return
    const a = source.bounds
    const b = render.bounds
    const resize = () => {
      // 对齐两张裁片的上下沿，各自保留宽高比。短选区放大，长选区完整放进视口。
      const width = Math.min(1080, window.innerWidth - 80)
      setHeight(Math.max(1, Math.min(b.height * 1.35, window.innerHeight - 146,
        width / (a.width / a.height + b.width / b.height))))
    }
    resize()
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [source, render])

  const scale = render ? height / render.bounds.height : 1
  return (
    <dialog ref={dialog} className="proof-dialog" role="dialog" aria-label="校对勘误" data-render-small-font={font.applied}
      onClose={onClose} onClick={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}>
      <div className="proof-panel">
        <header>
          <PencilLine aria-hidden="true" size={17} />
          <h2>校对勘误</h2>
          <span>第 {data.page} 页</span>
          <button type="button" aria-label="关闭校对勘误" onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        {source && render ? <div className="proof-pair">
          <figure>
            <figcaption><span>原图</span><ModeSelect label="原图选区外" value={scanMode} options={scanModes} onChange={setScanMode} /></figcaption>
            <ScanCrop scan={scan} page={data} crop={source} height={height} mode={scanMode} />
          </figure>
          <figure>
            <figcaption><span>渲染图</span><ModeSelect label="渲染图选区外" value={renderMode} options={renderModes} onChange={setRenderMode} /></figcaption>
            <div className={`proof-crop proof-render-${renderMode}`} style={{ height, width: scale * render.bounds.width }}>
              <div className="proof-sheet" style={{
                transform: `scale(${scale}) translate(${-render.bounds.x}px, ${-render.bounds.y}px)`,
              }}>
                <MatrixPage page={data.page} layout={render.layout} selected={selection.cellIds} layers={[]}
                  viewport={sheetScan} zoom="actual" fit="contain" />
              </div>
              {renderMode === 'blurred' && render.masks.map(({ image, radius }) => (
                <div key={radius} className="proof-mask" style={{ maskImage: image, filter: `blur(${radius * scale}px)` }}>
                  <div className="proof-sheet" style={{ transform: `scale(${scale}) translate(${-render.bounds.x}px, ${-render.bounds.y}px)` }}>
                    <MatrixPage page={data.page} layout={render.layout} selected={selection.cellIds} layers={[]}
                      viewport={sheetScan} zoom="actual" fit="contain" />
                  </div>
                </div>
              ))}
            </div>
          </figure>
        </div> : <p>此选区没有可对照的字格</p>}
        {selection.cellIds.size > selection.polygons.length && <p>部分字格缺少原图坐标</p>}
      </div>
    </dialog>
  )
}
