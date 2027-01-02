import { pageId } from './catalog.ts'
import type { OcrRange } from './ocr-selection.ts'
import type { ScanAnnotations } from './scan-annotations.ts'

export type CorrectionSegment = {
  page: number
  pageId: string
  range: Required<OcrRange>
  selectedText: string
  markedCellIds: string[]
  markedSpans: Array<[number, number]>
  original?: string
}

// 每页独立计算相对区间，只有列表使用的标记需要换算成整条选文的 UTF-16 偏移。
export function correctionSegment(data: ScanAnnotations, range: OcrRange, marked: ReadonlySet<string>): CorrectionSegment {
  const { start, end, direction = 'none' } = range
  const markedSpans: Array<[number, number]> = []
  for (const id of marked) {
    const cell = data.ocr?.cells.get(id)
    if (!cell) continue // 版面补出的空格有标记，但不占正文偏移。
    const a = Math.max(cell.start, start)
    const b = Math.min(cell.end, end)
    if (a < b) markedSpans.push([a - start, b - start])
  }
  return {
    page: data.page, pageId: pageId(data.page), range: { start, end, direction },
    selectedText: data.ocr?.text.slice(start, end) ?? '', markedCellIds: [...marked],
    markedSpans: markedSpans.sort((a, b) => a[0] - b[0]),
  }
}

export function correctionSelection(segments: CorrectionSegment[]) {
  const first = segments[0]
  if (segments.length === 1) return first
  let offset = 0
  const markedSpans: Array<[number, number]> = []
  for (const part of segments) {
    for (const [a, b] of part.markedSpans) markedSpans.push([offset + a, offset + b])
    offset += part.selectedText.length
  }
  return {
    page: first.page, pageId: first.pageId, range: first.range, segments,
    selectedText: segments.map(s => s.selectedText).join(''),
    markedCellIds: segments.flatMap(s => s.markedCellIds), markedSpans,
  }
}
