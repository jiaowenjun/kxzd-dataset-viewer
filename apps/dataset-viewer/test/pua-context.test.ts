import { deepEqual, equal, throws } from 'node:assert/strict'
import { test } from 'node:test'
import { annotations } from './examples.ts'
import { puaIndex } from '../src/pua-data.ts'
import { resolvePuaContext } from '../src/pua-context.ts'
import type { PuaOccurrence } from '../src/pua-query.ts'
import type { ScanAnnotations } from '../src/scan-annotations.ts'

const cached = new Map<number, ScanAnnotations>()
function annotation(page: number) {
  let value = cached.get(page)
  if (!value) {
    value = annotations(page)
    cached.set(page, value)
  }
  return value
}

const second = puaIndex.records.find(item => item.glyph_id === 'p0342-b5-l0-run-0-g7')!
const one = annotation(342)

function sliceFor(id: string) {
  const item = puaIndex.records.find(record => record.glyph_id === id)
  if (!item) throw new Error(`missing test occurrence: ${id}`)
  return resolvePuaContext(item, annotation(item.page))
}

test('repeated character uses its own cell', () => {
  deepEqual(sliceFor('p0342-b4-l4-run-0-g7').range, { start: 198, end: 205 })
  const s = sliceFor('p0342-b5-l0-run-0-g7')
  deepEqual(s.range, { start: 212, end: 219 })
  deepEqual(s.markedCellIds, ['cell-p0342-b5-l0-run-0-g7'])
  equal(s.expectedText, '通丿乀\uE815乁見說')
})

test('page-local UTF-16 ranges keep whitespace and supplementary characters', () => {
  equal(sliceFor('p1623-b1-l0-e5-g0').expectedText, '部\n\n  彐部 \u{F1F64}彑同\n\n  彡')
})

test('page edges borrow only from the longer side on the same page', () => {
  const samples = [
    ['p0463-b7-l1-run-0-g23', '取之也𠙏當作', ''],
    ['p0464-b0-l0-run-0-g2', '𠊬與', '同𠈻卽𠊬'],
    ['p0762-b0-l1-run-0-g0', '亦作', '五增𠫦字'],
    ['p5646-b0-l0-run-0-g0', '', '𧬑正字通同嗟'],
    ['p5902-b0-l0-run-0-g2', '切音', '跂足也躅'],
    ['p6385-b7-l4-run-0-g8', '正字通按', '卽众'],
    ['p6450-b7-l1-run-0-g21', '云\u{F1E36}薛作', '施云'],
    ['p6974-b7-l4-run-0-g13', '\u{F7535}○按說文無', ''],
  ] as const
  for (const [id, before, after] of samples) {
    const item = puaIndex.records.find(row => row.glyph_id === id)!
    deepEqual(item.context, {
      before, after, complete: true, crosses_page_boundary: false, source_pages: [item.page],
      with_target_marker: before + '[' + item.codepoint + ']' + after,
    }, id)
    const slice = sliceFor(id)
    equal(slice.expectedText.replace(/\s/gu, ''), before + item.character + after)
    deepEqual(slice.markedCellIds, ['cell-' + id])
  }
})

test('page 310 needs no previous page even beside a supplementary character and a line break', () => {
  const item = { ...second, page: 310, page_id: 'kwyd-00310', glyph_id: 'first',
    context: { ...second.context, before: '𠊬', after: '甲乙丙丁戊', source_pages: [310] } }
  const data = annotation(342)
  const cells = new Map([['target', { glyphId: 'first', sizeClass: 'small', start: 4, end: 5, points: null }]])
  const page = { ...data, page: 310, ocr: { ...data.ocr!, text: ' 𠊬\n\uE815甲乙 丙丁戊己', cells } }
  const slice = resolvePuaContext(item, page)
  equal(slice.expectedText, '𠊬\n\uE815甲乙 丙丁戊')
  deepEqual(slice.range, { start: 1, end: 11 })
  const short = { ...page, ocr: { ...page.ocr, text: ' 𠊬\n\uE815甲 ' } }
  const shortItem = { ...item, context: { ...item.context, after: '甲', complete: false } }
  equal(resolvePuaContext(shortItem, short).expectedText, '𠊬\n\uE815甲')
  throws(() => resolvePuaContext(shortItem, page))
})

test('reject an obsolete occurrence', () => {
  const patches: Partial<PuaOccurrence>[] = [{ page_id: 'kwyd-00343' }, { glyph_id: 'missing' }, { character: '甲' },
    { font: 'large' }, { context: { ...second.context, after: '甲乙丙' } }]
  for (const patch of patches) throws(() => resolvePuaContext({ ...second, ...patch }, one))
})

test('every readable occurrence produces a single verified context on its own page', () => {
  equal(puaIndex.records.length, 244)
  for (const item of puaIndex.records) {
    const result = resolvePuaContext(item, annotation(item.page))
    equal(result.markedCellIds.length, 1)
    equal([...result.expectedText.replace(/\s/gu, '')].length, 7)
  }
})

test('reject missing or mismatched OCR, unreadable pages and ambiguous glyph cells', () => {
  const page = annotation(342)
  throws(() => resolvePuaContext(second, { ...page, ocr: null }))
  throws(() => resolvePuaContext(second, { ...page, page: 343 }))
  throws(() => resolvePuaContext({ ...second, page: 309, page_id: 'kwyd-00309' },
    { ...page, page: 309 }))
  const cells = new Map(page.ocr!.cells)
  const cellId = 'cell-p0342-b5-l0-run-0-g7'
  cells.set('duplicate-cell', cells.get(cellId)!)
  const ambiguous = { ...page, ocr: { ...page.ocr!, cells } }
  throws(() => resolvePuaContext(second, ambiguous))
})
