import { pageId, type PageEntry } from './catalog.ts'
import { scanCropName } from './list-assets.ts'
import type { CellSpan, OcrRange } from './ocr-selection.ts'
import { selectionGeometry, selectionRendering } from './proofread.ts'
import type { JpegCrop } from './progressive-jpeg.ts'
import type { PageLayout } from './renderer/page-layout.ts'
import { matchesScan, type ScanAnnotations } from './scan-annotations.ts'

// 保留正文的 UTF-16 偏移和完整上下文，只传选中的坐标与裁片范围内的排版。
export type DetailSlice = {
  id: string
  dataset: string
  entry: PageEntry
  range: OcrRange
  text: string
  cells: [string, CellSpan][]
  layout: PageLayout
  crop: string
  original?: string
  location?: { volume?: string; radical?: string; headword?: string }
  jpeg?: JpegCrop
}

export function makeDetailSlice(id: string, dataset: string, entry: PageEntry, data: ScanAnnotations,
  range: OcrRange): DetailSlice {
  const geometry = selectionGeometry(data, range)
  const rendering = geometry && selectionRendering(data.page, geometry)
  if (!data.ocr || !data.layout || !geometry?.scan || !rendering || !matchesScan(data, entry))
    throw new Error('无法生成详情选区')
  const cells = [...data.ocr.cells].filter(([key]) => geometry.proof.cellIds.has(key))
  // 按整栏保留，不预先切断标题框或合并隐式空格。只对实际可见的栏传输排版。
  const visible = new Set(rendering.layout.bands.map(b => b.left))
  const layout = { ...data.layout, bands: data.layout.bands.filter(b => visible.has(b.left)) }
  return { id, dataset, entry, range, cells, text: data.ocr.text, layout, crop: scanCropName(data.sha256, geometry.scan) }
}

export function readDetailSlice(slice: DetailSlice, id: string, dataset: string, fontCss: string) {
  const { entry, layout, range, text, cells } = slice
  const { page, width, height, sha256 } = entry
  const path = String(Math.floor(page / 100)).padStart(3, '0') + '/' + pageId(page)
  if (slice.id !== id || !dataset || slice.dataset !== dataset || !Number.isSafeInteger(page)
    || entry.annotation !== 'annotations/' + pageId(page) + '.json.gz' || !width || !height || !sha256
    || entry.original !== 'images/original/' + path + '.jpg' || !fontCss || entry.fontCss !== fontCss
    || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end)
    || range.start < 0 || range.end <= range.start || range.end > text.length) throw new Error('详情版本或选区不符')
  const data: ScanAnnotations = {
    page, width, height, sha256, layout, frameSource: null,
    shapes: { frame: [], body: [], small: [], tail: [], largeGlyph: [], circledGlyph: [], smallGlyph: [], bookTitle: [], seam: [], accessory: [] },
    ocr: { text, cells: new Map(cells), count: cells.length, entryStarts: new Set() },
  }
  const geometry = selectionGeometry(data, range)
  if (!geometry?.scan || scanCropName(sha256, geometry.scan) !== slice.crop || !selectionRendering(page, geometry))
    throw new Error('详情裁片与标注不符')
  const { jpeg } = slice
  const { x, y, width: w, height: h } = geometry.scan
  if (jpeg && (jpeg.x !== Math.max(0, Math.floor((x - 2) / 16) * 16)
    || jpeg.y !== Math.max(0, Math.floor((y - 2) / 16) * 16)
    || jpeg.width !== Math.min(width, x + w + 2) - jpeg.x
    || jpeg.height !== Math.min(height, y + h + 2) - jpeg.y)) throw new Error('详情 JPEG 边界不符')
  return { data, entry, range, location: slice.location, jpeg, original: slice.original }
}
