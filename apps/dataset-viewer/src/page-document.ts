import { pageId } from './catalog.ts'
import { orderedGaps, pageLayout } from './renderer/page-layout.ts'
import type { CellSpan, OcrText } from './ocr-selection.ts'
import type { Polygon, ScanAnnotations } from './scan-annotations.ts'

type Region = {
  class?: string
  grid_bbox?: unknown
  bbox_xyxy?: unknown
  geometry?: { type: string; points?: unknown; xyxy?: unknown } | null
  geometry_status?: string
}

export type Cell = Region & { id: string; column_id: string; glyph_id: string | null; empty: boolean }
export type Composition = 'diagonal-rl' | 'horizontal-rl' | 'two-columns'
export type Rhyme = {
  chart: 'text' | 'sounds' | 'mixed' | 'palm' | 'chapter' | 'guide' | 'table' | 'end'
  body_font: 'small' | 'large'
}
type Glyph = {
  composition?: Composition
  id: string; cell_id: string; column_id: string; text: string; size_class: string
  ligature?: boolean; circled?: boolean; geometry_status?: { cell?: string }
}

export interface PageDocument {
  schema_version: string
  page_layout?: {
    grid_profile?: string
    schema_version?: string
    grid?: { width: number; height: number; large_cell_width: number; large_cell_height: number }
    rhyme?: Rhyme
  }
  seams?: {
    id: string; text: string; right_column_id: string; left_column_id: string
    items: (Region & { index_cp: number; grid_anchor: [number, number] })[]
  }[]
  page_content?: {
    schema_version: string; kind: string; note: string
    elements: (Region & { role: string; text: string | null })[]
  }
  layout_detection?: { fish_tail_column?: { source_register?: string | null } | null }
  page_id: string
  view_id: string
  source: { source_page: number }
  image: { width: number; height: number; sha256: string }
  frame_annotation?: (Region & { annotation_source: ScanAnnotations['frameSource'] }) | null
  columns?: (Region & { id: string; order: number | null })[]
  regions?: Region[]
  cells?: Cell[]
  glyphs?: Glyph[]
  reading_order?: string[]
  transcription?: string
  marks?: (Region & { target_glyph_ids?: string[]; open_edges?: ('top' | 'bottom')[] })[]
}

// transcription keeps the explicit spaces that are absent from reading_order.
// Match glyphs within each column so a bad reference cannot shift later highlights.
type CellRef = { id: string; points: Polygon | null; centered?: boolean; circled?: boolean }
function ocrText(doc: PageDocument, glyphCells: Map<string, CellRef>, layout: ScanAnnotations['layout']): OcrText | null {
  if (!doc.reading_order?.length || typeof doc.transcription !== 'string') return null
  const columns = (doc.columns ?? []).filter(c => c.class === 'body-column').sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
  const lines = doc.transcription.replace(/\r\n?/g, '\n').replace(/\n$/, '').split('\n')
  if (columns.length !== lines.length || columns.some((c, i) => c.order !== i)) return null
  const glyphs = new Map(doc.glyphs?.map(g => [g.id, g]))
  if (new Set(doc.reading_order).size !== doc.reading_order.length) return null
  const cells = new Map<string, CellSpan>()
  const entryStarts = new Set<number>()
  const ocr: OcrText = { text: '', count: 0, cells, entryStarts }
  function append(text: string, cell?: CellRef, glyph?: Glyph) {
    const start = ocr.text.length
    ocr.text += text
    if (cell) cells.set(cell.id, {
      start, end: ocr.text.length, points: cell.points,
      ...(glyph ? { glyphId: glyph.id, sizeClass: glyph.size_class } : {}),
    })
  }
  let index = 0
  let ancient = false
  let afterCircle = false
  for (const [i, column] of columns.entries()) {
    if (i) append('\n\n')
    const line = lines[i].replace(/\p{P}/gu, '').replace(/\s/gu, ' ')
    const gaps = orderedGaps(doc.cells?.filter(c => c.empty && c.column_id === column.id) ?? [], layout)
    const gapsMatch = gaps.length === (line.match(/ /g)?.length ?? 0)
    let gapIndex = 0
    let offset = 0
    let size: string | undefined
    const spaces = () => {
      while (line[offset] === ' ') {
        const gap = gapsMatch ? gaps[gapIndex++] : undefined
        append(' ', gap && { id: gap.id, points: polygon(gap) })
        offset++
      }
    }
    while (index < doc.reading_order.length) {
      const glyph = glyphs.get(doc.reading_order[index])
      if (!glyph || typeof glyph.text !== 'string' || !glyph.size_class) return null
      if (glyph.column_id !== column.id) break
      index++
      const value = glyph.text.replace(/\p{P}/gu, '')
      if (!value) continue
      if (size && size !== glyph.size_class) append('\n')
      const cell = glyphCells.get(glyph.id)
      // 大字行开始新条目。居中小字「古文」后的异体大字可能连排数列，
      // 带圈的笔画数或「增」也可能在上一列末尾，两者都和字头连读。
      if (glyph.size_class === 'small') ancient = !!cell?.centered
      if (glyph.size_class === 'large' && size !== 'large' && !ancient && !afterCircle && ocr.text.length)
        entryStarts.add(ocr.text.length)
      afterCircle = !!cell?.circled
      size = glyph.size_class
      spaces()
      if (!line.startsWith(value, offset)) return null
      append(value, cell, glyph)
      offset += value.length
      ocr.count++
    }
    spaces()
    if (offset !== line.length) return null
  }
  return index === doc.reading_order.length && ocr.count ? ocr : null
}

// Only change the representation of explicit pixel geometry. No inferred regions.
function polygon(region: Region): Polygon | null {
  if (region.geometry_status === 'unannotated') return null
  const { geometry } = region
  if (geometry?.type === 'polygon') {
    const points = geometry.points
    if (Array.isArray(points) && points.length >= 3 &&
      points.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) return points
    return null
  }
  const box = geometry?.type === 'bbox' ? geometry.xyxy : region.bbox_xyxy
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return null
  const [left, top, right, bottom] = box
  if (left >= right || top >= bottom) return null
  return [[left, top], [right, top], [right, bottom], [left, bottom]]
}

export function parseAnnotations(doc: PageDocument, page: number): ScanAnnotations {
  if (doc.schema_version !== 'kangxi-page-annotation/2.0')
    throw new Error('不支持的单页标注版本')
  if (doc.page_id !== pageId(page) || doc.view_id !== 'original-scan' || doc.source.source_page !== page)
    throw new Error('标注文档与页码或视图不符')
  const { width, height, sha256 } = doc.image
  const frame = doc.frame_annotation && polygon(doc.frame_annotation)
  const shapes: ScanAnnotations['shapes'] = {
    frame: frame ? [frame] : [], body: [], small: [], tail: [],
    largeGlyph: [], circledGlyph: [], smallGlyph: [], bookTitle: [], seam: [], accessory: [],
  }
  for (const column of doc.columns ?? []) {
    const points = polygon(column)
    if (!points) continue
    if (column.class === 'body-column') shapes.body.push(points)
    if (column.class === 'fish-tail-column') shapes.tail.push(points)
  }
  for (const region of doc.regions ?? []) {
    if (region.class !== 'small-text-run') continue
    const points = polygon(region)
    if (points) shapes.small.push(points)
  }

  for (const seam of doc.seams ?? []) for (const item of seam.items) {
    const points = polygon(item)
    if (points) shapes.seam.push(points)
  }
  for (const element of doc.page_content?.elements ?? []) {
    const points = polygon(element)
    if (points) shapes.accessory.push(points)
  }
  const circled = new Set<string>()
  for (const mark of doc.marks ?? []) {
    if (mark.class === 'circle') {
      for (const id of mark.target_glyph_ids ?? []) circled.add(id)
    } else if (mark.class === 'book-title-box') {
      const points = polygon(mark)
      const openEdges = mark.open_edges ?? []
      if (!points || !Array.isArray(openEdges) || (openEdges.length && points.length !== 4)) continue
      if (openEdges.every(edge => edge === 'top' || edge === 'bottom')) shapes.bookTitle.push({ points, openEdges })
    }
  }

  // Glyph boxes are occupied cells, never ink bounds, circle outlines or empty spacers.
  const cells = new Map(doc.cells?.map(cell => [cell.id, cell]))
  const glyphCells = new Map<string, CellRef>()
  for (const glyph of doc.glyphs ?? []) {
    const cell = cells.get(glyph.cell_id)
    if (!cell || cell.empty || cell.glyph_id !== glyph.id || cell.column_id !== glyph.column_id) continue
    const points = glyph.geometry_status?.cell === 'unannotated' ? null : polygon(cell)
    const centered = Array.isArray(cell.grid_bbox) && cell.grid_bbox[0] % 1 === 0.5
    const hasCircle = glyph.circled || circled.has(glyph.id)
    glyphCells.set(glyph.id, { id: cell.id, points, centered, circled: hasCircle })
    if (!points) continue
    if (glyph.size_class === 'small') shapes.smallGlyph.push(points)
    if (glyph.size_class === 'large') {
      const layer = hasCircle ? 'circledGlyph' : 'largeGlyph'
      shapes[layer].push(points)
    }
  }
  const layout = pageLayout(doc, circled)
  return {
    page, width, height, sha256, frameSource: frame ? doc.frame_annotation?.annotation_source ?? null : null,
    shapes, ocr: ocrText(doc, glyphCells, layout), layout,
    ...(doc.page_content ? { content: doc.page_content } : {}),
  }
}
