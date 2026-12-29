import { FIRST_READING_PAGE, pageId } from './catalog.ts'
import type { OcrRange } from './ocr-selection.ts'
import type { PuaOccurrence } from './pua-query.ts'
import type { ScanAnnotations } from './scan-annotations.ts'

export type PuaSlice = {
  page: number
  range: OcrRange
  expectedText: string
  markedCellIds: string[]
}

type Token = { cp: string; page: number; start: number; end: number }

/** 从字形 ID 和逐页标注定位这次出现；任何不一致都拒绝，不回退到按同字搜索。 */
export function resolvePuaContext(item: PuaOccurrence, pages: ReadonlyMap<number, ScanAnnotations>): PuaSlice[] {
  if (!Number.isInteger(item.page) || item.page < FIRST_READING_PAGE) throw new Error('頁碼不在可讀範圍')
  if (pageId(item.page) !== item.page_id) throw new Error('頁面 ID 與頁碼不一致')
  const sourcePages = item.context.source_pages
  if (!Array.isArray(sourcePages) || !sourcePages.length) throw new Error('來源頁範圍無效')
  if (sourcePages.some((page, index) => !Number.isInteger(page) || page < FIRST_READING_PAGE
    || (index > 0 && page !== sourcePages[index - 1] + 1)) || !sourcePages.includes(item.page))
    throw new Error('來源頁範圍無效')

  const expectedSize = item.font === 'large' ? 'large' : item.font === 'small' ? 'small' : undefined
  if (!expectedSize) throw new Error('字體類別無效')
  const targetData = pages.get(item.page)
  if (!targetData) throw new Error('找不到目標頁標註')
  if (targetData.page !== item.page) throw new Error('目標頁標註頁碼不一致')
  if (!targetData.ocr) throw new Error('目標頁缺少 OCR 標註')

  const matches = [...targetData.ocr.cells].filter(([, span]) => span.glyphId === item.glyph_id)
  if (matches.length !== 1) throw new Error(matches.length ? '字形 ID 不唯一' : '找不到字形 ID')
  const [cellId, cell] = matches[0]
  if (!cell.sizeClass) throw new Error('字形缺少字號資訊')
  if (cell.sizeClass !== expectedSize) throw new Error('字形字號與記錄不一致')
  if (targetData.ocr.text.slice(cell.start, cell.end) !== item.character) throw new Error('字形文字與記錄不一致')

  const tokens: Token[] = []
  for (const page of sourcePages) {
    const data = pages.get(page)
    if (!data) throw new Error('找不到來源頁標註')
    if (data.page !== page) throw new Error('來源頁標註頁碼不一致')
    if (!data.ocr) throw new Error('來源頁缺少 OCR 標註')
    let offset = 0
    for (const cp of data.ocr.text) {
      const start = offset
      offset += cp.length
      if (/\s/u.test(cp)) continue
      tokens.push({ cp, page, start, end: offset })
    }
  }

  const target = tokens.findIndex(token => token.page === item.page && token.start === cell.start && token.end === cell.end)
  if (target < 0) throw new Error('找不到目標字形')
  const before = [...item.context.before]
  const after = [...item.context.after]
  const start = target - before.length
  const end = target + 1 + after.length
  if (start < 0 || end > tokens.length) throw new Error('上下文超出可讀範圍')
  const beforeTokens = tokens.slice(start, target)
  const afterTokens = tokens.slice(target + 1, end)
  if (beforeTokens.map(token => token.cp).join('') !== before.join('')
    || afterTokens.map(token => token.cp).join('') !== after.join('')) throw new Error('上下文與 OCR 不一致')

  const used = [...beforeTokens, tokens[target], ...afterTokens]
  const usedPages = [...new Set(used.map(token => token.page))]
  if (usedPages.length !== sourcePages.length || usedPages.some((page, index) => page !== sourcePages[index]))
    throw new Error('來源頁範圍與上下文不一致')

  return sourcePages.map(page => {
    const pageTokens = used.filter(token => token.page === page)
    const data = pages.get(page)!
    const first = pageTokens[0]
    const last = pageTokens[pageTokens.length - 1]
    const range = { start: first.start, end: last.end }
    return {
      page,
      range,
      expectedText: data.ocr!.text.slice(range.start, range.end),
      markedCellIds: page === item.page ? [cellId] : [],
    }
  })
}
