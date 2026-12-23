import type { OcrText } from './ocr-selection.ts'
import type { PageLayout } from './renderer/page-layout.ts'

// 字头在正文里的起点和文字。位置面板只取其中的文字。
export type HeadwordMark = { start: number; text: string }

type Glyph = { start: number; end: number; text: string; large: boolean; circled: boolean }

// 一页的词条字头（按正文读序）。字头是词条开头的大字；卷首页的集名、部名也是大字，
// 但整页全是标题、没有小字释义，不能当字头。其余页里，entryStarts 指向换条目时出现的大字行：
// 一组连续大字里最后一个非圈字就是字头（带圈的是笔画数或「增」）。「古文」一行的异体大字
// 由 entryStarts 的居中判断跳过，不会另起词条。
export function pageHeadwords(ocr: OcrText, layout: PageLayout): HeadwordMark[] {
  const glyphs = readingGlyphs(ocr, layout)
  if (!glyphs.some(glyph => !glyph.large)) return []

  const headwords: HeadwordMark[] = []
  const seen = new Set<number>()
  for (const start of [...new Set([0, ...ocr.entryStarts])].sort((a, b) => a - b)) {
    let headword: Glyph | undefined
    for (const glyph of glyphs) {
      if (glyph.end <= start) continue
      if (!glyph.large) break
      if (!glyph.circled) headword = glyph
    }
    if (!headword || seen.has(headword.start)) continue
    seen.add(headword.start)
    headwords.push({ start: headword.start, text: headword.text })
  }
  return headwords.sort((a, b) => a.start - b.start)
}

// 目录页是卷首的集名、部名和画数清单，整页只有大字标题、没有小字释义。
// 它本来就没有字头，也不能把上一页的词条字头接过来显示。
export function isDirectoryPage(ocr: OcrText, layout: PageLayout): boolean {
  const glyphs = readingGlyphs(ocr, layout)
  return glyphs.length > 0 && !glyphs.some(glyph => !glyph.large)
}

function readingGlyphs(ocr: OcrText, layout: PageLayout): Glyph[] {
  const large = new Set<string>()
  const circled = new Set<string>()
  for (const band of layout.bands) {
    for (const item of band.items) {
      if (item.kind !== 'large') continue
      large.add(item.cellId)
      if (item.circled) circled.add(item.cellId)
    }
  }

  const glyphs: Glyph[] = []
  for (const [cellId, span] of ocr.cells) {
    const text = ocr.text.slice(span.start, span.end)
    if (!text.trim()) continue
    glyphs.push({ start: span.start, end: span.end, text, large: large.has(cellId), circled: circled.has(cellId) })
  }
  return glyphs.sort((a, b) => a.start - b.start)
}

// 选中文字所在的词条：起点不晚于选区的最后一个字头。选区内没有更早的字头时返回 undefined，
// 由调用方沿可读页往前找（续文页没有自己的字头）。
export function headwordAt(headwords: readonly HeadwordMark[], offset: number): HeadwordMark | undefined {
  let found: HeadwordMark | undefined
  for (const headword of headwords) {
    if (headword.start > offset) break
    found = headword
  }
  return found
}
