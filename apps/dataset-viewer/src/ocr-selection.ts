import type { Polygon } from './scan-annotations.ts'

// 页面内用 cell_id 关联各视图。按正文读序插入，即使缺像素框也保留字格。
export type CellSpan = {
  start: number
  end: number
  points: Polygon | null
  glyphId?: string
  sizeClass?: string
}
export interface OcrText {
  text: string
  count: number
  cells: ReadonlyMap<string, CellSpan>
  // 字头所在行的起点（含行首空格），与原生选区共用 UTF-16 偏移。
  entryStarts: ReadonlySet<number>
}

// 和原生 textarea 一致的 UTF-16 半开区间。保留方向，合字中的局部选区也能无损切换。
export type OcrRange = {
  start: number
  end: number
  direction?: 'forward' | 'backward' | 'none'
}

// 选区菜单只合并排版换行。保留选中的空格和合字片段，单行搜索框再去掉条目间的换行。
export function selectionText(ocr: OcrText, { start, end }: OcrRange) {
  const copy = ocr.text.slice(start, end).replace(/\n+/g, (breaks, offset) => {
    const next = start + offset + breaks.length
    return offset > 0 && next < end && ocr.entryStarts.has(next) ? '\n' : ''
  })
  return { copy, search: copy.replaceAll('\n', '') }
}

export const graphemes = new Intl.Segmenter('zh', { granularity: 'grapheme' })

// The block and the scan follow the preceding character, or the first at a line start.
// Measure the entire grapheme even when one glyph takes several UTF-16 code units.
export function caretRange(text: string, head: number): [number, number] {
  const offset = head === 0 || text[head - 1] === '\n' ? head : head - 1
  const part = graphemes.segment(text).containing(offset)
  if (!part || part.segment === '\n') return [head, head]
  return [part.index, part.index + part.segment.length]
}

// 排版和原图都只需上报首尾格 ID。端点两格均包含在内，读序由文本决定。
export function rangeFromCells(ocr: OcrText, anchorId: string, headId: string): OcrRange | null {
  const anchor = ocr.cells.get(anchorId)
  const head = ocr.cells.get(headId)
  return anchor && head ? rangeFromSpans(anchor, head) : null
}

// 生僻字按字形 ID 定位同页唯一字格，只选中这个字，不带前后上下文。
export function rangeFromGlyph(ocr: OcrText, glyphId: string): OcrRange | null {
  let cellId: string | undefined
  for (const [id, cell] of ocr.cells) {
    if (cell.glyphId !== glyphId) continue
    if (cellId) return null
    cellId = id
  }
  return cellId ? rangeFromCells(ocr, cellId, cellId) : null
}

// 触控调整端点和鼠标拖选都包含首尾两个完整的字格或字素。
export function rangeFromSpans(anchor: OcrRange, head: OcrRange): OcrRange {
  return anchor.start <= head.start
    ? { start: anchor.start, end: head.end, direction: 'forward' }
    : { start: head.start, end: anchor.end, direction: 'backward' }
}

// 奇偶规则判断点是否在多边形内。上、左边缘算在本格，下、右边缘归邻格：相邻字格铺满版框时不重不漏。
export function containsPoint(points: Polygon, x: number, y: number) {
  let inside = false
  for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
    const [xi, yi] = points[i]
    const [xj, yj] = points[j]
    if (yi > y !== yj > y && x < (xj - xi) * (y - yi) / (yj - yi) + xi) inside = !inside
  }
  return inside
}

// 原图坐标下的命中测试：返回包含该点的有字字格。显式空格与排版里一样不是选区目标；
// 纸面空白、缺扫描坐标的格子都返回 null。
export function cellAt(ocr: OcrText, x: number, y: number): string | null {
  for (const [id, cell] of ocr.cells) {
    if (cell.points && containsPoint(cell.points, x, y)) return ocr.text[cell.start] === ' ' ? null : id
  }
  return null
}

// 方块跟随插入点前一个字，插入点收在格尾正好盖住本格最后一个字。
export function cellRange(ocr: OcrText, id: string | null, caret = false): OcrRange | null {
  const range = id ? rangeFromCells(ocr, id, id) : null
  return range && caret ? { start: range.end, end: range.end } : range
}

export function beginLayoutSelection(ocr: OcrText, id: string, range: OcrRange | null,
  { pointerType, shiftKey }: Pick<PointerEvent, 'pointerType' | 'shiftKey'>) {
  // 点到高亮格时保留原选区和方向，跨格拖动仍从按下的格子重新选取。
  if (!shiftKey && range && range.start !== range.end) {
    const cell = ocr.cells.get(id)
    const inside = cell && cell.start < range.end && range.start < cell.end
    return { anchor: id, range: inside ? range : null }
  }
  // 鼠标按下先定位光标，跨格拖动时仍从按下的整格开始选取。
  if (pointerType === 'mouse' && !shiftKey) return { anchor: id, range: cellRange(ocr, id, true) }
  // 放大后可先滚到终点，再 Shift 点击。反选时锚点是读序末格。
  const selected = shiftKey ? [...projectSelection(ocr, range).cellIds] : []
  const anchor = selected.at(range?.direction === 'backward' ? -1 : 0) ?? id
  return { anchor, range: rangeFromCells(ocr, anchor, id) }
}

// 单次投影同时得到排版字格与原图多边形。换行无格，缺坐标只影响原图一侧。
export function projectSelection(ocr: OcrText, range: OcrRange | null) {
  const cellIds = new Set<string>()
  const polygons: Polygon[] = []
  if (range) {
    let { start, end } = range
    if (start === end) [start, end] = caretRange(ocr.text, start)
    for (const [id, cell] of ocr.cells) {
      if (cell.start >= end) break
      if (cell.end <= start) continue
      cellIds.add(id)
      if (cell.points) polygons.push(cell.points)
    }
  }
  return { cellIds, polygons }
}

// 几段各自投影后合在一起（搜索在同一页的其余几处命中）：字格去重，多边形按读序接上。
export function projectSpans(ocr: OcrText, spans: readonly OcrRange[]) {
  const cellIds = new Set<string>()
  const polygons: Polygon[] = []
  for (const span of spans) {
    const projected = projectSelection(ocr, span)
    for (const id of projected.cellIds) cellIds.add(id)
    polygons.push(...projected.polygons)
  }
  return { cellIds, polygons }
}

// 按下的字格落在哪一段里（搜索在同一页的其余几处命中）：字格与那一段有重叠就算，没有就不给。
export function spanAtCell(ocr: OcrText, spans: readonly OcrRange[], id: string): OcrRange | undefined {
  const cell = ocr.cells.get(id)
  return cell && spans.find(span => cell.start < span.end && span.start < cell.end)
}

// 原图坐标下的点落在哪一段命中的字格里。
export function spanAtPoint(ocr: OcrText, spans: readonly OcrRange[], x: number, y: number): OcrRange | undefined {
  return spans.find(span => projectSelection(ocr, span).polygons.some(points => containsPoint(points, x, y)))
}
