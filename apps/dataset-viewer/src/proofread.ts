import { ocrPaper, sheetScan } from './ocr-paper.ts'
import { grid, type Item, type PageLayout } from './renderer/page-layout.ts'
import type { Polygon } from './scan-annotations.ts'
import type { Size } from './scan-zoom.ts'

type Crop = Size & { x: number; y: number }

export function cropBounds(polygons: Polygon[], page: Size, padding: number): Crop | null {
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
      for (let i = 0; i < cells.length;) {
        if (!keepCell(cells[i].cellId, [x, y + i, right, y + i + 1])) { i++; continue }
        const start = i
        while (i < cells.length && keepCell(cells[i].cellId, [x, y + i, right, y + i + 1])) i++
        kept.push({ kind: 'small', box: [x, y + start, right, y + i], cells: cells.slice(start, i) })
      }
    }
    return { left, items: kept }
  }).filter(band => band.items.length)

  // 书名框独立于字格绘制。裁到一半时沿用跨栏的开口边，不补画原本没有的横线。
  const titles: PageLayout['titles'] = []
  for (const item of bands.flatMap(band => band.items)) {
    if (item.kind !== 'small') continue
    const [x, y, right, bottom] = item.box
    const isDimmed = (row: number) => dimOutside && !dimOutside.has(item.cells[row - y].cellId)
    for (const mark of layout.titles) {
      const [l, t, r, b] = mark.box
      if (l !== x || r !== right || y >= b || bottom <= t) continue
      // 选区穿过书名时只拆分框线，交界两端都留开口。
      const end = Math.min(b, bottom)
      for (let row = Math.max(t, y); row < end;) {
        const start = row
        const dimmed = isDimmed(row)
        do { row++ } while (row < end && isDimmed(row) === dimmed)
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

function renderGrid(page: number, layout: PageLayout) {
  const { sheet, paper } = ocrPaper(sheetScan, page, grid, layout.register)!
  const left = sheet.paddingLeft + paper.padding.left + 1
  const top = sheet.paddingTop + paper.padding.top + 1
  return { x: (col: number) => left + col * paper.unit, y: (row: number) => top + row * paper.unitV }
}

export function cropContext(page: number, layout: PageLayout, bounds: Crop, dimOutside?: ReadonlySet<string>): PageLayout {
  const { x, y } = renderGrid(page, layout)
  const intersects = ([left, top, right, bottom]: [number, number, number, number]) =>
    x(right) > bounds.x && x(left) < bounds.x + bounds.width &&
    y(bottom) > bounds.y && y(top) < bounds.y + bounds.height
  return filterLayout(layout, (_cellId, box) => intersects(box), dimOutside)
}

// 以 MatrixPage 同一张原尺寸纸面为基准。细框占 1px，抬头从正文上沿往上数两格。
export function renderBounds(page: number, layout: PageLayout) {
  const { sheet, paper } = ocrPaper(sheetScan, page, grid, layout.register)!
  const left = sheet.paddingLeft + paper.padding.left + 1
  const top = sheet.paddingTop + paper.padding.top + 1
  const items = [...layout.raised, ...layout.bands.flatMap(band => band.items)]
  const corners = items.map<Polygon>(({ box: [x, y, right, bottom] }) => [
    [left + x * paper.unit, top + y * paper.unitV],
    [left + right * paper.unit, top + bottom * paper.unitV],
  ])
  return cropBounds(corners, sheetScan, paper.unit * 0.1)
}

export function renderPolygons(page: number, layout: PageLayout): Polygon[] {
  const { x, y } = renderGrid(page, layout)
  const result: Polygon[] = []
  const add = ([left, top, right, bottom]: [number, number, number, number]) => {
    result.push([[x(left), y(top)], [x(right), y(top)], [x(right), y(bottom)], [x(left), y(bottom)]])
  }
  for (const item of [...layout.raised, ...layout.bands.flatMap(band => band.items)]) {
    if (item.kind === 'small') {
      const [left, top, right] = item.box
      item.cells.forEach((_, index) => add([left, top + index, right, top + index + 1]))
    } else add(item.box)
  }
  return result
}

// 在字格并集的位图上正反各扫一遍，求到选区的加权曼哈顿距离。竖排中跨列比同行上下更远，
// 否则旁边一列全选时，首列上方和末列下方的余字都会离选区一样近。across 是横向一步的权重。
export function selectionDistances(inside: ArrayLike<number>, width: number, across = 12) {
  const distances = Float32Array.from(inside, pixel => pixel ? 0 : Infinity)
  for (let i = 0; i < distances.length; i++) {
    if (i >= width) distances[i] = Math.min(distances[i], distances[i - width] + 1)
    if (i % width) distances[i] = Math.min(distances[i], distances[i - 1] + across)
  }
  for (let i = distances.length - 1; i >= 0; i--) {
    if (i + width < distances.length) distances[i] = Math.min(distances[i], distances[i + width] + 1)
    if ((i + 1) % width) distances[i] = Math.min(distances[i], distances[i + 1] + across)
  }
  return distances
}
