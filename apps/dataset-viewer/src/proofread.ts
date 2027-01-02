import { ocrPaper, sheetScan } from './ocr-paper.ts'
import { graphemes, projectSelection, type OcrRange, type OcrText } from './ocr-selection.ts'
import { captionOffset, grid, mixedColumn, type Item, type LayoutCell, type PageLayout } from './renderer/page-layout.ts'
import type { Polygon, ScanAnnotations } from './scan-annotations.ts'
import type { Size } from './scan-zoom.ts'

export type CropBounds = Size & { x: number; y: number }
type Selection = { cellIds: ReadonlySet<string>; polygons: Polygon[] }
type GridBox = [number, number, number, number]

type PositionedCell = {
  cell: LayoutCell
  box: GridBox
  band: number
}

type ImplicitSpace = {
  band: number
  cells: { cellId: string; box: GridBox; points: Polygon | null }[]
  scanPolygon: Polygon | null
}

export function cropBounds(polygons: Polygon[], page: Size, padding: number): CropBounds | null {
  const points = polygons.flat()
  if (!points.length) return null
  const xs = points.map(([x]) => x)
  const ys = points.map(([, y]) => y)
  const x = Math.max(0, Math.floor(Math.min(...xs) - padding))
  const y = Math.max(0, Math.floor(Math.min(...ys) - padding))
  const width = Math.min(page.width, Math.ceil(Math.max(...xs) + padding)) - x
  const height = Math.min(page.height, Math.ceil(Math.max(...ys) + padding)) - y
  return width > 0 && height > 0 ? { x, y, width, height } : null
}

type CellPredicate = (cellId: string, box: [number, number, number, number]) => boolean

function filterLayout(layout: PageLayout, keepCell: CellPredicate, dimOutside?: ReadonlySet<string>): PageLayout {
  const bands = layout.bands.map(({ left, items }) => {
    const kept: Item[] = []
    for (const item of items) {
      if (item.kind === 'large') {
        if (keepCell(item.cellId, item.box)) kept.push(item)
        continue
      }
      const [x, y, right] = item.box
      const cells = item.cells
      const pitch = (item.box[3] - y) / cells.length
      for (let i = 0; i < cells.length;) {
        if (!keepCell(cells[i].cellId, [x, y + i * pitch, right, y + (i + 1) * pitch])) { i++; continue }
        const start = i
        while (i < cells.length && keepCell(cells[i].cellId, [x, y + i * pitch, right, y + (i + 1) * pitch])) i++
        kept.push({ kind: 'small', box: [x, y + start * pitch, right, y + i * pitch], cells: cells.slice(start, i) })
      }
    }
    return { left, items: kept }
  }).filter(band => band.items.length)

  // 书名框独立于字格绘制。裁到一半时沿用跨栏的开口边，不补画原本没有的横线。
  const titles: PageLayout['titles'] = []
  for (const item of bands.flatMap(band => band.items)) {
    if (item.kind !== 'small') continue
    const [x, y, right, bottom] = item.box
    const pitch = (bottom - y) / item.cells.length
    const isDimmed = (row: number) => dimOutside && !dimOutside.has(item.cells[(row - y) / pitch].cellId)
    for (const mark of layout.titles) {
      const [l, t, r, b] = mark.box
      if (l !== x || r !== right || y >= b || bottom <= t) continue
      // 选区穿过书名时只拆分框线，交界两端都留开口。
      const end = Math.min(b, bottom)
      for (let row = Math.max(t, y); row < end;) {
        const start = row
        const dimmed = isDimmed(row)
        do { row += pitch } while (row < end && isDimmed(row) === dimmed)
        const openEdges = new Set(mark.openEdges)
        if (start > t) openEdges.add('top')
        if (row < b) openEdges.add('bottom')
        titles.push({ box: [l, start, r, row], openEdges: [...openEdges], ...(dimmed && { dimmed }) })
      }
    }
  }
  return { ...layout, bands, titles, raised: layout.raised.filter(item => keepCell(item.cellId, item.box)) }
}

// 小字行中只保留选中的连续片段。每段仍用原来的网格起点，不让后面的字填到隐藏的字格里。
export function cropLayout(layout: PageLayout, selected: ReadonlySet<string>): PageLayout {
  return filterLayout(layout, cellId => selected.has(cellId))
}

// 选区只在同一列内：同一大列的大字，或同一小列的小字。大字占满整个大列，小字分属大列里的一个小列，
// 所以按字的种类加横坐标来区分。只有跨列的选区才需要遮罩突出。
export function singleColumn(selected: PageLayout): boolean {
  const columns = new Set<string>()
  for (const item of [...selected.raised, ...selected.bands.flatMap(band => band.items)]) {
    columns.add(`${item.kind}${item.box[0]}`)
  }
  return columns.size <= 1
}

function renderGrid(page: number, layout: PageLayout) {
  const { sheet, paper } = ocrPaper(sheetScan, page, layout.grid ?? grid, layout.register)!
  const left = sheet.paddingLeft + paper.padding.left + 1
  const top = sheet.paddingTop + paper.padding.top + 1
  const chart = layout.rhyme?.chart
  const x = (col: number) => left + (chart === 'mixed' ? mixedColumn(col) : col) * paper.unit
  const box = ([l, t, r, b]: GridBox): GridBox => {
    const row = paper.unitV * (chart === 'mixed' && l < 8 ? 18 / 16 : 1)
    const shift = captionOffset(page, chart, l, t)
    const dx = (x(r) - x(l)) * (shift?.dx ?? 0)
    const dy = (b - t) * row * (shift?.dy ?? 0)
    return [x(l) + dx, top + t * row + dy, x(r) + dx, top + b * row + dy]
  }
  return { box, unit: paper.unit }
}

export function cropContext(page: number, layout: PageLayout, bounds: CropBounds, dimOutside?: ReadonlySet<string>): PageLayout {
  const grid = renderGrid(page, layout)
  const intersects = (box: GridBox) => {
    const [left, top, right, bottom] = grid.box(box)
    return right > bounds.x && left < bounds.x + bounds.width && bottom > bounds.y && top < bounds.y + bounds.height
  }
  return filterLayout(layout, (_cellId, box) => intersects(box), dimOutside)
}

function positionedCells(layout: PageLayout): PositionedCell[] {
  const result: PositionedCell[] = []
  for (const [band, column] of layout.bands.entries()) {
    for (const item of column.items) {
      if (item.kind === 'small') {
        const [left, top, right, bottom] = item.box
        const pitch = (bottom - top) / item.cells.length
        item.cells.forEach((cell, index) => result.push({
          cell,
          box: [left, top + index * pitch, right, top + (index + 1) * pitch],
          band,
        }))
      } else result.push({ cell: item, box: item.box, band })
    }
  }
  return result
}

function pointOnCell(box: GridBox, points: Polygon, x: number, y: number): [number, number] | null {
  if (points.length !== 4) return null
  const [left, top, right, bottom] = box
  if (right <= left || bottom <= top) return null
  const u = (x - left) / (right - left)
  const v = (y - top) / (bottom - top)
  const [a, b, c, d] = points
  const topX = a[0] + (b[0] - a[0]) * u
  const topY = a[1] + (b[1] - a[1]) * u
  const bottomX = d[0] + (c[0] - d[0]) * u
  const bottomY = d[1] + (c[1] - d[1]) * u
  return [topX + (bottomX - topX) * v, topY + (bottomY - topY) * v]
}

function gapBetween(previous: PositionedCell, next: PositionedCell, ocr: OcrText): ImplicitSpace | null {
  if (previous.band !== next.band) return null
  const [left, , right, bottom] = previous.box
  const [nextLeft, nextTop, nextRight] = next.box
  const gapLeft = Math.max(left, nextLeft)
  const gapRight = Math.min(right, nextRight)
  const gapHeight = nextTop - bottom
  // 只补同一小列里相邻内容之间的短空格，段间空白和跨列距离仍保持原样。
  if (gapLeft >= gapRight || gapHeight < 1 || gapHeight > 2) return null
  const before = ocr.cells.get(previous.cell.cellId)?.points
  const after = ocr.cells.get(next.cell.cellId)?.points
  let scanPolygon: Polygon | null = null
  if (before && after) {
    const p0 = pointOnCell(previous.box, before, gapLeft, bottom)
    const p1 = pointOnCell(previous.box, before, gapRight, bottom)
    const p2 = pointOnCell(next.box, after, gapRight, nextTop)
    const p3 = pointOnCell(next.box, after, gapLeft, nextTop)
    if (p0 && p1 && p2 && p3) scanPolygon = [p0, p1, p2, p3]
  }
  const points = scanPolygon
  const gapBox: GridBox = [gapLeft, bottom, gapRight, nextTop]
  return {
    band: previous.band,
    cells: Array.from({ length: gapHeight }, (_, index) => {
      const top = bottom + index
      const box: GridBox = [gapLeft, top, gapRight, top + 1]
      const corners = points ? [
        pointOnCell(gapBox, points, gapLeft, top), pointOnCell(gapBox, points, gapRight, top),
        pointOnCell(gapBox, points, gapRight, top + 1), pointOnCell(gapBox, points, gapLeft, top + 1),
      ].filter(point => point !== null) : []
      return {
        cellId: `proofread-space-${previous.cell.cellId}-${next.cell.cellId}-${index}`,
        box, points: corners.length === 4 ? corners : null,
      }
    }),
    scanPolygon,
  }
}

function withImplicitSpaces(layout: PageLayout, spaces: ImplicitSpace[]): PageLayout {
  if (!spaces.length) return layout
  const bands = layout.bands.map((band, index) => {
    const additions = spaces.filter(space => space.band === index).flatMap(space => space.cells.map(({ cellId, box }) => ({
      kind: 'small' as const,
      box,
      cells: [{ cellId, text: ' ', empty: true }],
    })))
    return additions.length
      ? { ...band, items: [...band.items, ...additions].sort((a, b) => a.box[1] - b.box[1] || b.box[0] - a.box[0]) }
      : band
  })
  return { ...layout, bands }
}

// 勘误预览按版面读序纳入选中内容之间未建档的空格，普通文本选区映射保持不变。
export function proofreadSelection(ocr: OcrText, layout: PageLayout | null, selection: Selection) {
  const positioned = layout ? positionedCells(layout) : []
  const spaces: ImplicitSpace[] = []
  for (let i = 1; i < positioned.length; i++) {
    const previous = positioned[i - 1]
    const next = positioned[i]
    if (!selection.cellIds.has(previous.cell.cellId) || !selection.cellIds.has(next.cell.cellId)) continue
    const gap = gapBetween(previous, next, ocr)
    if (gap) spaces.push(gap)
  }
  const cellIds = new Set(selection.cellIds)
  const scanCells = new Map<string, Polygon>()
  for (const id of cellIds) {
    const points = ocr.cells.get(id)?.points
    if (points) scanCells.set(id, points)
  }
  for (const space of spaces) for (const { cellId, points } of space.cells) {
    cellIds.add(cellId)
    if (points) scanCells.set(cellId, points)
  }
  const proofLayout = layout && withImplicitSpaces(layout, spaces)
  return {
    cellIds,
    layout: proofLayout,
    scanCells,
    scanPolygons: [...selection.polygons, ...spaces.flatMap(space => space.scanPolygon ? [space.scanPolygon] : [])],
  }
}

// 生成 Web 原图裁片和浏览器回放选区共用边界，含隐式空格和跨列留白。
export function selectionGeometry(data: ScanAnnotations, range: OcrRange) {
  const { ocr, layout } = data
  if (!ocr) return null
  const selection = projectSelection(ocr, range)
  if (!selection.cellIds.size) return null
  const proof = proofreadSelection(ocr, layout, selection)
  const selected = proof.layout && cropLayout(proof.layout, proof.cellIds)
  // 单列紧贴字格裁切。跨列时两侧均保留十分之一格，并压暗选区外的内容。
  const focus = !!selected && !singleColumn(selected)
  const padding = focus ? 0.1 : 0
  const scan = cropBounds(proof.scanPolygons, data, data.width / 20 * padding)
  return { proof, selected, focus, padding, scan }
}

// 浏览器和字体生成器必须保留完全相同的上下文，尤其是跨列时被压暗的字格。
export function selectionRendering(page: number, geometry: NonNullable<ReturnType<typeof selectionGeometry>>) {
  const { proof, selected, focus, padding } = geometry
  if (!selected || !proof.layout) return
  const bounds = renderBounds(page, selected, padding)
  if (!bounds) return
  return { bounds, layout: focus ? cropContext(page, proof.layout, bounds, proof.cellIds) : selected }
}

// 以 MatrixPage 同一张原尺寸纸面为基准。细框占 1px，抬头从正文上沿往上数两格。padding 以字格计。
export function renderBounds(page: number, layout: PageLayout, padding = 0.1) {
  const grid = renderGrid(page, layout)
  const items = [...layout.raised, ...layout.bands.flatMap(band => band.items)]
  const corners = items.map<Polygon>(item => {
    const [l, t, r, b] = grid.box(item.box)
    return [[l, t], [r, b]]
  })
  return cropBounds(corners, sheetScan, grid.unit * padding)
}

export function renderCellPolygons(page: number, layout: PageLayout, selected: ReadonlySet<string>) {
  const grid = renderGrid(page, layout)
  const polygons = new Map<string, Polygon>()
  const cells = [...layout.raised.map(cell => ({ cell, box: cell.box })), ...positionedCells(layout)]
  for (const { cell: { cellId }, box } of cells) {
    if (!selected.has(cellId)) continue
    const [l, t, r, b] = grid.box(box)
    polygons.set(cellId, [[l, t], [r, t], [r, b], [l, b]])
  }
  return polygons
}

// 在字格并集的位图上正反各扫一遍，求每个采样点到选区的曼哈顿距离，变暗遮罩的羽化带按它展开。
export function selectionDistances(inside: ArrayLike<number>, width: number) {
  const distances = Float32Array.from(inside, pixel => pixel ? 0 : Infinity)
  for (let i = 0; i < distances.length; i++) {
    if (i >= width) distances[i] = Math.min(distances[i], distances[i - width] + 1)
    if (i % width) distances[i] = Math.min(distances[i], distances[i - 1] + 1)
  }
  for (let i = distances.length - 1; i >= 0; i--) {
    if (i + width < distances.length) distances[i] = Math.min(distances[i], distances[i + width] + 1)
    if ((i + 1) % width) distances[i] = Math.min(distances[i], distances[i + 1] + 1)
  }
  return distances
}

export function replacedLayout(layout: PageLayout, ocr: OcrText, range: OcrRange, replacement: string) {
  const before = [...graphemes.segment(ocr.text.slice(range.start, range.end))]
  const after = [...graphemes.segment(replacement)].map(part => part.segment)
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
  const parts = after.slice(start, replacementEnd)
  const cells = [...ocr.cells].filter(([, span]) => span.start < changeEnd && span.end > changeStart)
  const values = new Map<string, string>()
  cells.forEach(([id, span], index) => {
    const start = Math.max(span.start, changeStart)
    const end = Math.min(span.end, changeEnd)
    const size = [...graphemes.segment(ocr.text.slice(start, end))].length
    const text = parts.splice(0, index === cells.length - 1 ? parts.length : size).join('')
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
