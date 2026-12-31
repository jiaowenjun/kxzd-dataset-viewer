import { prioritizeDetail } from './list-font-priority'
import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { drawProgressive, supportsPreview, type JpegCrop } from './progressive-jpeg'
import { selectionDistances, type CropBounds } from './proofread'
import type { Polygon } from './scan-annotations'
import type { Size } from './scan-zoom'
import { useUiText } from './ui-locale'

// 遮罩只栅格化字格，不缩小底图。按小字格的比例生成，随裁片一起缩放。
function scanMask(polygons: Polygon[], bounds: CropBounds, unit: number) {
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
  return `url(${canvas.toDataURL()})`
}

// 阅读器复用已解码的图像，高清图就绪后原位替换。独立裁片从页面清单的 URL 加载。
export function ScanCrop({ source, cropUrl, jpeg, page, bounds, polygons, focus }: {
  source: string | RefObject<HTMLElement | null>
  cropUrl?: string
  jpeg?: JpegCrop
  page: Size
  bounds: CropBounds
  polygons: Polygon[]
  focus: boolean
}) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const blur = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  const t = useUiText()
  const unit = page.width / 20
  const maskImage = useMemo(() => focus && typeof document !== 'undefined'
    ? scanMask(polygons, bounds, unit) : undefined, [polygons, bounds, unit, focus])

  useLayoutEffect(() => {
    function draw(image: HTMLImageElement | ImageBitmap, cropped?: CropBounds, quality: 'preview' | 'full' = 'full') {
      const sx = !cropped && 'naturalWidth' in image ? image.naturalWidth / page.width : 1
      const sy = !cropped && 'naturalHeight' in image ? image.naturalHeight / page.height : 1
      const w = bounds.width * sx
      const h = bounds.height * sy
      for (const target of [canvas.current, blur.current]) {
        if (!target) continue
        // 模糊层无需保留整页分辨率。
        const scale = target === blur.current ? Math.min(1, 800 / Math.max(w, h)) : 1
        target.dataset.quality = quality
        target.width = Math.ceil(w * scale)
        target.height = Math.ceil(h * scale)
        target.getContext('2d')?.drawImage(image, cropped ? bounds.x - cropped.x : bounds.x * sx, cropped ? bounds.y - cropped.y : bounds.y * sy, w, h,
          0, 0, target.width, target.height)
      }
    }
    if (typeof source === 'string') {
      setFailed(false)
      const resume = cropUrl ? prioritizeDetail() : undefined
      let stream: AbortController | undefined
      const image = new Image()
      image.decoding = 'async'
      // 渐进图不可用时仍可依次使用普通 JPEG、WebP 和整页扫描。
      const original = () => {
        resume?.()
        image.onload = () => draw(image)
        image.onerror = () => setFailed(true)
        image.src = source
      }
      function request(url: string, box: CropBounds, fallback: () => void) {
        image.onload = () => {
          if (image.naturalWidth !== box.width || image.naturalHeight !== box.height) return fallback()
          resume?.()
          draw(image, box)
        }
        image.onerror = fallback
        image.src = url
      }
      if (cropUrl) {
        image.fetchPriority = 'high'
        const webp = () => request(cropUrl, bounds, original)
        const standard = () => jpeg ? request(cropUrl.replace(/\.webp$/, '.jpg'), jpeg, webp) : webp()
        if (jpeg && supportsPreview(jpeg)) {
          stream = new AbortController()
          const { signal } = stream
          const url = cropUrl.replace(/\.webp$/, '.progressive.jpg')
          void drawProgressive(url, jpeg, signal, (bitmap, quality) => {
            if (quality === 'full') resume?.()
            draw(bitmap, jpeg, quality)
          }).catch(() => {
            if (signal.aborted) return
            stream?.abort()
            standard()
          })
        } else standard()
      } else original()
      return () => {
        stream?.abort()
        resume?.()
        image.onload = image.onerror = null
      }
    }
    const pane = source.current
    if (!pane) return
    const refresh = () => {
      const image = pane.querySelector<HTMLImageElement>('.scan-original[data-ready="true"]')
        ?? pane.querySelector<HTMLImageElement>('.scan-image')
      if (image?.naturalWidth) draw(image)
    }
    refresh()
    const observer = new MutationObserver(refresh)
    observer.observe(pane, { subtree: true, attributes: true, attributeFilter: ['data-ready'] })
    return () => observer.disconnect()
  }, [source, cropUrl, jpeg, page, bounds])

  return <>
    <canvas ref={canvas} />
    {/* WebKit 的 backdrop-filter 与 mask 一起用时会漏掉模糊，直接模糊扫描图副本。 */}
    {maskImage && <>
      <div className="proof-mask" style={{ maskImage, filter: `blur(calc(${unit * 0.03}px * var(--crop-scale)))` }}>
        <canvas ref={blur} />
      </div>
      <div className="proof-dim" style={{ maskImage }} />
    </>}
    {failed && <span role="alert">{t('原圖載入失敗')}</span>}
  </>
}
