import { FIRST_READING_PAGE, pageId } from './catalog.ts'
import type { OcrRange } from './ocr-selection.ts'
import type { PuaOccurrence } from './pua-query.ts'
import type { ScanAnnotations } from './scan-annotations.ts'

export type PuaSlice = {
  range: OcrRange
  expectedText: string
  markedCellIds: string[]
}

/** 按非空白码点取本页七字。靠近页边时整体移动窗口，裁片仍用原文的 UTF-16 偏移。 */
export function pageContext(text: string, targetStart: number) {
  const chars = [...text.matchAll(/\S/gu)]
  const target = chars.findIndex(char => char.index === targetStart)
  if (target < 0) throw new Error('找不到目標字形')
  const radius = 3
  const width = 2 * radius + 1
  const first = Math.max(0, Math.min(target - radius, chars.length - width))
  const last = chars[Math.min(first + width, chars.length) - 1]
  return {
    before: chars.slice(first, target).map(char => char[0]).join(''),
    after: chars.slice(target + 1, first + width).map(char => char[0]).join(''),
    range: { start: chars[first].index, end: last.index + last[0].length },
  }
}

/** 字形 ID 唯一确定本次出现，核对字号和本页上下文后才可绘制裁片。 */
export function resolvePuaContext(item: PuaOccurrence, data: ScanAnnotations): PuaSlice {
  if (!Number.isInteger(item.page) || item.page < FIRST_READING_PAGE) throw new Error('頁碼不在可讀範圍')
  if (data.page !== item.page || pageId(item.page) !== item.page_id) throw new Error('頁面 ID 與頁碼不一致')
  const { ocr } = data
  if (!ocr) throw new Error('目標頁缺少 OCR 標註')
  const matches = [...ocr.cells].filter(([, span]) => span.glyphId === item.glyph_id)
  if (matches.length !== 1) throw new Error(matches.length ? '字形 ID 不唯一' : '找不到字形 ID')
  const [cellId, cell] = matches[0]
  if (!cell.sizeClass || cell.sizeClass !== item.font) throw new Error('字形字號與記錄不一致')
  if (ocr.text.slice(cell.start, cell.end) !== item.character || [...item.character].length !== 1)
    throw new Error('字形文字與記錄不一致')

  const { before, after, range } = pageContext(ocr.text, cell.start)
  if (before !== item.context.before || after !== item.context.after) throw new Error('上下文與 OCR 不一致')
  return { range, expectedText: ocr.text.slice(range.start, range.end), markedCellIds: [cellId] }
}
