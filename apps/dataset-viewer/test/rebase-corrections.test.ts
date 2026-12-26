import { deepEqual, throws } from 'node:assert/strict'
import { test } from 'node:test'
import { type OcrText } from '../src/ocr-selection.ts'

const script = '../scripts/rebase-corrections.ts'

function ocr(text: string, cells: [string, number, number][]): OcrText {
  return { text, count: cells.length, entryStarts: new Set(),
    cells: new Map(cells.map(([id, start, end]) => [id, { start, end, points: null }])) }
}

test('rebases the selected text while preserving the original correction', async () => {
  const record = {
    range: { start: 1, end: 4, direction: 'backward' as const }, selectedText: '有㐺字',
    original: '有㐺字', markedCellIds: ['b'], markedSpans: [[1, 2]],
  }
  const before = ocr('考有㐺字', [['a', 1, 2], ['b', 2, 3], ['c', 3, 4]])
  const after = ocr('考有\uE706字', [['a', 1, 2], ['b', 2, 3], ['c', 3, 4]])
  const { rebaseCorrection } = await import(script)
  const rebased = rebaseCorrection(record, before, after)
  deepEqual(rebased, { ...record, selectedText: '有\uE706字' })
  deepEqual(rebaseCorrection(rebased, before, after), rebased)
})

test('moves the range end when a supplementary character becomes one UTF-16 code unit', async () => {
  const record = {
    range: { start: 1, end: 7, direction: 'forward' as const }, selectedText: '作𥂇作𥂇',
    original: '作𥂇作𥂇', markedCellIds: ['d'], markedSpans: [[4, 6]],
  }
  const before = ocr('韻作𥂇作𥂇\n', [['a', 1, 2], ['b', 2, 4], ['c', 4, 5], ['d', 5, 7]])
  const after = ocr('韻作\uE7B5作𥂇\n', [['a', 1, 2], ['b', 2, 3], ['c', 3, 4], ['d', 4, 6]])
  const { rebaseCorrection } = await import(script)
  deepEqual(rebaseCorrection(record, before, after), {
    ...record, range: { start: 1, end: 6, direction: 'forward' }, selectedText: '作\uE7B5作𥂇',
  })
})

test('rejects a changed selection when the old text or the corresponding cells cannot be verified', async () => {
  const record = { range: { start: 0, end: 2 }, selectedText: '一二', markedCellIds: [] }
  const before = ocr('一二', [['a', 0, 1], ['b', 1, 2]])
  const { rebaseCorrection } = await import(script)
  throws(() => rebaseCorrection({ ...record, selectedText: '三四' }, before, before), /旧标注/)
  const after = ocr('一三二', [['a', 0, 1], ['c', 1, 2], ['b', 2, 3]])
  throws(() => rebaseCorrection(record, before, after), /字格/)
})
