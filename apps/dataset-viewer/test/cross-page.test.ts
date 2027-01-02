import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { hitLocation, onSelectionPage, partRange, searchBook, searchIndex, searchLeaves, wholeMatch } from '../src/search.ts'
import { clearReaderSelection, readerSelectionHref, readCrossPageSelection } from '../src/reader-selection.ts'
import { correctionSegment, correctionSelection } from '../src/correction-selection.ts'
import { projectSelection } from '../src/ocr-selection.ts'
import { annotations } from './examples.ts'

test('吳越春秋 retains the full action text and exact cells across consecutive turns and correction links', () => {
  const pages = [1180, 1181].map(annotations)
  const index = searchIndex(searchLeaves(pages.map(p => ({ page: p.page, transcription: p.ocr!.text }))), new Set())
  const result = searchBook(index, '吳越春秋', new Set([1180, 1181]))
  equal(result.total, 1)
  const start = hitLocation(index, result.hits[0], 4)
  ok('parts' in start)
  equal(partRange('增' + pages[0].ocr!.text, start.parts, 1180), null)
  const next = onSelectionPage(start, 1181)!
  deepEqual(onSelectionPage(next, 1180), start)
  equal(onSelectionPage(next, 1182), null)
  equal(wholeMatch(next.parts), '吳越春秋')
  const segments = pages.map((data, i) => {
    const span = partRange(data.ocr!.text, next.parts, data.page)!
    const projection = projectSelection(data.ocr!, span)
    equal(projection.polygons.length, i ? 1 : 3)
    return correctionSegment(data, span, new Set([[...projection.cellIds].at(-1)!]))
  })
  const record = correctionSelection(segments)
  deepEqual(segments.map(s => s.selectedText), ['吳越春', '秋'])
  equal(record.selectedText, '吳越春秋')
  deepEqual(record.markedSpans, [[2, 3], [3, 4]])
  deepEqual(record.markedCellIds, ['cell-p1180-b7-l1-run-0-g23', 'cell-p1181-b0-l0-run-0-g0'])
  const params = new URLSearchParams(readerSelectionHref(record, 'test'))
  const restored = readCrossPageSelection(params)!
  for (const [i, data] of pages.entries()) {
    deepEqual(partRange(data.ocr!.text, restored.parts, data.page), segments[i].range)
  }
  equal(partRange(' 秋', restored.parts, 1181), null)
  clearReaderSelection(params)
  equal(params.toString(), 'page=1180')
  deepEqual(correctionSelection([segments[1]]), segments[1])
})

test('anchored parts handle overlaps, whitespace, changed pages, and surrogate pairs without secondary matches', () => {
  const parts = [{ page: 1, match: '甲甲' }, { page: 2, match: '𠀤乙' }, { page: 3, match: '秋' }]
  const range = (start: number, end: number) => ({ start, end, direction: 'forward' })
  deepEqual(partRange('甲甲甲\n', parts, 1), range(1, 3))
  deepEqual(partRange(' 𠀤\n乙 ', parts, 2), range(1, 5))
  deepEqual(partRange(' 秋又秋', parts, 3), range(1, 2))
  equal(wholeMatch(parts), '甲甲𠀤乙秋')
  equal(partRange('甲甲乙', parts, 1), null)
  equal(partRange('𠀤乙增', parts, 2), null)
  equal(partRange('又秋', parts, 3), null)
})

test('reader links accept native search parts and reject missing, reversed or ambiguous correction ranges', () => {
  const parts = [{ page: 1180, match: '吳越春', offset: 1 }, { page: 1181, match: '秋' }]
  const params = new URLSearchParams({ page: '1181', selectionParts: JSON.stringify(parts) })
  deepEqual(readCrossPageSelection(params), { page: 1181, parts })
  params.set('correction', 'id')
  equal(readCrossPageSelection(params), null)
  const saved = parts.map(({ page, match }, i) => ({
    page, match, range: { start: 0, end: i ? 1 : 3, direction: 'forward' },
  }))
  for (const bad of [[], [saved[0]], [...saved].reverse(), [saved[0], saved[0]], [null, saved[1]],
    [saved[0], { ...saved[1], range: { start: 0, end: 2, direction: 'forward' } }]]) {
    params.set('selectionParts', JSON.stringify(bad))
    equal(readCrossPageSelection(params), null)
  }
  params.set('selectionParts', JSON.stringify(saved))
  ok(readCrossPageSelection(params))
  params.set('selectionStart', '0')
  equal(readCrossPageSelection(params), null)
})

test('combining spans advances by raw UTF-16 length, including newlines and a supplementary character', () => {
  const segments = ['𠀤\n春', '秋'].map((selectedText, index) => ({
    page: 312 + index, pageId: 'kwyd-0031' + (2 + index), selectedText,
    range: { start: 0, end: selectedText.length, direction: 'forward' as const },
    markedCellIds: [String(index)],
    markedSpans: [[selectedText.length - 1, selectedText.length] as [number, number]],
  }))
  const record = correctionSelection(segments)
  deepEqual(record.markedSpans, [[3, 4], [4, 5]])
  equal(record.selectedText, '𠀤\n春秋')
  deepEqual(readCrossPageSelection(new URLSearchParams(readerSelectionHref(record)))?.parts.map(p => p.match), ['𠀤\n春', '秋'])
})
