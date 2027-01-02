import type { OcrText } from './ocr-selection.ts'
import type { PageLayout } from './renderer/page-layout.ts'

export type Polygon = [number, number][]
type PolygonLayer = 'seam' | 'accessory' | 'frame' | 'body' | 'small' | 'tail' | 'largeGlyph' | 'circledGlyph' | 'smallGlyph'
export type Layer = PolygonLayer | 'bookTitle'
type BookTitle = { points: Polygon; openEdges: ('top' | 'bottom')[] }

export interface ScanAnnotations {
  page: number
  width: number
  height: number
  sha256: string
  content?: import('./page-document.ts').PageDocument['page_content']
  frameSource: 'human' | 'algorithm' | null
  shapes: Record<PolygonLayer, Polygon[]> & { bookTitle: BookTitle[] }
  ocr: OcrText | null
  layout: PageLayout | null
}

// A title split across columns can be open at either end or at both ends.
// 圆角比例与渲染图 .m-book 的 border-radius（0.3 个小格）一致；开放端不圆角。
const TITLE_CORNER = 0.3
type Point = Polygon[number]

export function bookTitlePath({ points, openEdges }: BookTitle) {
  if (points.length !== 4) return `M${points.join('L')}Z`
  const [tl, tr, br, bl] = points
  const top = Math.hypot(tr[0] - tl[0], tr[1] - tl[1]) || 1
  const r = top * TITLE_CORNER
  // 在 at 处用二次曲线绕过角落：先沿来边缩短 lim，再从 at 曲到去边上的 lim 处。
  // Q 的控制点与终点之间必须留分隔符，否则两个坐标会被解析成一个数。
  const corner = (from: Point, at: Point, to: Point) => {
    const d1 = Math.hypot(at[0] - from[0], at[1] - from[1]) || 1
    const d2 = Math.hypot(to[0] - at[0], to[1] - at[1]) || 1
    const lim = Math.min(r, d1 / 2, d2 / 2)
    return `L${[at[0] + (from[0] - at[0]) / d1 * lim, at[1] + (from[1] - at[1]) / d1 * lim]}` +
      `Q${at} ${[at[0] + (to[0] - at[0]) / d2 * lim, at[1] + (to[1] - at[1]) / d2 * lim]}`
  }
  const start = [tl[0] + (tr[0] - tl[0]) / top * Math.min(r, top / 2),
    tl[1] + (tr[1] - tl[1]) / top * Math.min(r, top / 2)] as Point
  if (!openEdges.length)
    return `M${start}${corner(start, tr, br)}${corner(tr, br, bl)}${corner(br, bl, tl)}${corner(bl, tl, tr)}Z`
  if (!openEdges.includes('top')) return `M${bl}${corner(bl, tl, tr)}${corner(tl, tr, br)}L${br}`
  if (!openEdges.includes('bottom')) return `M${tr}${corner(tr, br, bl)}${corner(br, bl, tl)}L${tl}`
  return `M${bl}L${tl}M${tr}L${br}`
}

export function matchesScan(data: ScanAnnotations, entry: {
  page: number; width: number | null; height: number | null; sha256: string | null
}) {
  return data.page === entry.page && data.width === entry.width && data.height === entry.height &&
    !!entry.sha256 && data.sha256 === entry.sha256
}
