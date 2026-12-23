import type { Cell, PageDocument } from '../page-document.ts'
import { parseRegisterLine, type RegisterLine } from './register-line.ts'

// 武英殿本一版八大列，每列十二大字，每个大字占 2 × 2 个小格。
export const grid = { cols: 16, rows: 24 }
type Box = [number, number, number, number]
export type LayoutCell = { cellId: string; text: string; empty: boolean }
type Large = LayoutCell & { kind: 'large'; box: Box; circled: boolean; ligature: boolean }
type Run = { kind: 'small'; box: Box; cells: LayoutCell[] }
export type Item = Large | Run
type Band = { left: number; items: Item[] }
type Title = { box: Box; openEdges: ('top' | 'bottom')[]; dimmed?: boolean }
export type PageLayout = {
  bands: Band[]
  raised: Large[]
  titles: Title[]
  register: RegisterLine | null
}

function validBox(box: unknown): box is Box {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return false
  const [left, top, right, bottom] = box
  return Number.isInteger(left * 2) && Number.isInteger(right - left) &&
    Number.isInteger(top) && Number.isInteger(bottom) &&
    0 <= left && left < right && right <= grid.cols && top < bottom && bottom <= grid.rows &&
    (top >= 0 || (top === -2 && bottom === 0 && right - left === 2))
}

// 只用逻辑坐标排版。扫描图上的像素框可以倾斜、缺失或被人工修订。
export function pageLayout(doc: PageDocument, circled: Set<string>): PageLayout | null {
  if (doc.page_layout?.grid_profile !== 'kangxi-wuyingdian-v1' || !doc.glyphs?.length) return null
  const columns = new Map<string, Band>()
  const leftEdges = new Set<number>()
  for (const column of doc.columns ?? []) {
    if (column.class !== 'body-column') continue
    const box = column.grid_bbox
    if (!validBox(box) || box[0] % 2 || box[2] - box[0] !== 2) return null
    if (columns.has(column.id) || leftEdges.has(box[0])) return null
    leftEdges.add(box[0])
    columns.set(column.id, { left: box[0], items: [] })
  }

  const raised: Large[] = []
  const glyphs = new Map(doc.glyphs.map(g => [g.id, g]))
  if (glyphs.size !== doc.glyphs.length) return null
  for (const cell of doc.cells ?? []) {
    const band = columns.get(cell.column_id)
    const box = cell.grid_bbox
    if (!band || !validBox(box) || box[0] < band.left || box[2] > band.left + 2) return null
    const size = box[2] - box[0]
    if ((size !== 1 && size !== 2) || box[3] - box[1] !== size) return null
    const glyph = cell.glyph_id ? glyphs.get(cell.glyph_id) : undefined
    if (cell.empty) {
      if (cell.glyph_id !== null) return null
    } else {
      if (!glyph || glyph.cell_id !== cell.id || glyph.column_id !== cell.column_id ||
        glyph.size_class !== (size === 1 ? 'small' : 'large') || typeof glyph.text !== 'string') return null
      glyphs.delete(glyph.id)
    }

    const content = { cellId: cell.id, text: glyph?.text ?? ' ', empty: !glyph }
    if (size === 1) {
      band.items.push({ kind: 'small', box, cells: [content] })
    } else {
      const item: Large = {
        kind: 'large', box, ...content,
        ligature: !!glyph?.ligature,
        circled: !!glyph && (glyph.circled || circled.has(glyph.id)),
      }
      if (box[1] < 0) raised.push(item)
      else band.items.push(item)
    }
  }
  if (glyphs.size) return null

  // 同一小列连续的字格合成一行，保留空格与合字。缺格不导致后续字形上移。
  const bands = [...columns.values()].sort((a, b) => b.left - a.left)
  for (const band of bands) {
    const sorted = band.items.sort((a, b) => b.box[0] - a.box[0] || a.box[1] - b.box[1])
    band.items = []
    for (const item of sorted) {
      const last = band.items.at(-1)
      if (item.kind === 'small' && last?.kind === 'small' && item.box[0] === last.box[0] && item.box[1] === last.box[3]) {
        last.cells.push(item.cells[0])
        last.box[3] = item.box[3]
      } else {
        band.items.push({ ...item, box: [...item.box] })
      }
    }
    // 大字和小字组由上至下，同一高度的两小列先读右列。
    band.items.sort((a, b) => a.box[1] - b.box[1] || b.box[0] - a.box[0])
  }

  const titles: Title[] = []
  for (const mark of doc.marks ?? []) {
    if (mark.class !== 'book-title-box') continue
    const box = mark.grid_bbox
    const edges = mark.open_edges ?? []
    if (validBox(box) && box[1] >= 0 && Array.isArray(edges) && edges.every(e => e === 'top' || e === 'bottom'))
      titles.push({ box, openEdges: edges })
  }
  const register = parseRegisterLine(doc.layout_detection?.fish_tail_column?.source_register)
  return { bands, raised, titles, register }
}

// 空格没有 glyph_id，不能从 reading_order 定位。按所在的排版片段、再按格内行号排序。
export function orderedGaps(cells: Cell[], layout: PageLayout | null): Cell[] {
  if (!layout || cells.length < 2) return cells
  const items = layout.bands.flatMap(b => b.items)
  const positions = cells.map(cell => {
    if (!validBox(cell.grid_bbox)) return null
    const [x, y] = cell.grid_bbox
    const index = items.findIndex(({ box }) => box[0] === x && box[1] <= y && y < box[3])
    return index < 0 ? null : { cell, order: index * grid.rows + y }
  })
  const located = positions.filter(p => p !== null)
  if (located.length !== cells.length) return cells
  return located.sort((a, b) => a.order - b.order).map(p => p.cell)
}
