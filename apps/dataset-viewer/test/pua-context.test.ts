import { deepEqual, equal, ok, throws } from 'node:assert/strict'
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
const one = new Map([[342, annotation(342)]])

function slices(id: string) {
  const item = puaIndex.records.find(record => record.glyph_id === id)
  if (!item) throw new Error(`missing test occurrence: ${id}`)
  return resolvePuaContext(item, new Map(item.context.source_pages.map(page => [page, annotation(page)])))
}

test('repeated character uses its own cell', () => {
  deepEqual(slices('p0342-b4-l4-run-0-g7')[0].range, { start: 198, end: 205 })
  const [s] = slices('p0342-b5-l0-run-0-g7')
  deepEqual(s.range, { start: 212, end: 219 })
  deepEqual(s.markedCellIds, ['cell-p0342-b5-l0-run-0-g7'])
  equal(s.expectedText, '通丿乀\uE815乁見說')
})

test('page-local UTF-16 ranges keep whitespace and supplementary characters', () => {
  equal(slices('p1623-b1-l0-e5-g0')[0].expectedText, '部\n\n  彐部 \u{F1F64}彑同\n\n  彡')
  deepEqual(slices('p6974-b7-l4-run-0-g13').map(s => [s.page, s.expectedText, s.markedCellIds.length]),
    [[6974, '說文無\u{F7535}', 1], [6975, '字', 0], [6976, '鬯部', 0]])
  deepEqual(slices('p0464-b0-l0-run-0-g2').map(s => s.markedCellIds.length), [0, 1])
})

test('reject an obsolete occurrence', () => {
  const patches: Partial<PuaOccurrence>[] = [{ page_id: 'kwyd-00343' }, { glyph_id: 'missing' }, { character: '甲' },
    { font: 'large' }, { context: { ...second.context, after: '甲乙丙' } }]
  for (const patch of patches) throws(() => resolvePuaContext({ ...second, ...patch }, one))
})

test('all readable rows resolve', () => {
  const parts = puaIndex.records.map(r => slices(r.glyph_id))
  equal(parts.flat().length, 253)
  equal(parts.filter(p => p.length > 1).length, 8)
  ok(parts.every(p => p.flatMap(s => s.markedCellIds).length === 1))
})

test('reject missing pages or OCR, ambiguous glyph cells and invalid source ranges', () => {
  const crossing = puaIndex.records.find(item => item.glyph_id === 'p6974-b7-l4-run-0-g13')!
  const pages = new Map(crossing.context.source_pages.map(page => [page, annotation(page)]))

  const missingPage = new Map(pages)
  missingPage.delete(6975)
  throws(() => resolvePuaContext(crossing, missingPage))

  const withoutOcr = new Map(pages)
  withoutOcr.set(6974, { ...annotation(6974), ocr: null })
  throws(() => resolvePuaContext(crossing, withoutOcr))

  const page = annotation(342)
  const cells = new Map(page.ocr!.cells)
  const cellId = 'cell-p0342-b5-l0-run-0-g7'
  cells.set('duplicate-cell', cells.get(cellId)!)
  const ambiguous = { ...page, ocr: { ...page.ocr!, cells } }
  throws(() => resolvePuaContext(second, new Map([[342, ambiguous]])))

  for (const source_pages of [[6974, 6976], [6976, 6975, 6974]])
    throws(() => resolvePuaContext({ ...crossing, context: { ...crossing.context, source_pages } }, pages))
})
