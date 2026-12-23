import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { annotations } from './examples.ts'
import { headwordAt, isDirectoryPage, pageHeadwords } from '../src/proofread-location.ts'
import type { OcrText } from '../src/ocr-selection.ts'

test('page headwords come from large entry starts, not headings or circled markers', () => {
  const { ocr, layout } = annotations(312)
  deepEqual(pageHeadwords(ocr, layout), [{ start: 18, text: '一' }])
  // 圈字「增」「二」不是字头；「丄」「丅」「万」「丈」各起一条。
  deepEqual(pageHeadwords(annotations(316).ocr, annotations(316).layout).map(word => word.text),
    ['七', '丄', '丅', '万', '丈'])
  // 「古文」后的异体大字不算新条目。
  equal(pageHeadwords(annotations(318).ocr, annotations(318).layout).map(word => word.text).join(''), '上')
  equal(pageHeadwords(annotations(320).ocr, annotations(320).layout).map(word => word.text).join(''), '𠀃不')
})

test('a page with no word entries produces no headwords, so continuation pages borrow the previous one', () => {
  for (const page of [310, 311, 314]) {
    const { ocr, layout } = annotations(page)
    equal(pageHeadwords(ocr, layout).length, 0)
  }
  const previous = pageHeadwords(annotations(313).ocr, annotations(313).layout)
  equal(previous.at(-1)?.text, '丁')
})

test('a directory page is recognised so it never borrows the previous page headword', () => {
  for (const page of [310, 311, 398]) {
    const { ocr, layout } = annotations(page)
    equal(isDirectoryPage(ocr, layout), true)
  }
  for (const page of [312, 314, 316]) {
    const { ocr, layout } = annotations(page)
    equal(isDirectoryPage(ocr, layout), false)
  }
})

test('the selected offset belongs to the last headword at or before it', () => {
  const { ocr, layout } = annotations(316)
  const headwords = pageHeadwords(ocr, layout)
  const seven = headwords.find(word => word.text === '七')!.start
  const wan = headwords.find(word => word.text === '万')!.start
  const zhang = headwords.at(-1)!
  equal(headwordAt(headwords, seven)?.text, '七')
  // 万前面的圈字「二」不是字头，仍属于上一条 丅。
  equal(headwordAt(headwords, wan - 1)?.text, '丅')
  equal(headwordAt(headwords, wan)?.text, '万')
  equal(headwordAt(headwords, zhang.start + 10)?.text, '丈')
  ok(headwordAt(headwords, seven - 1) === undefined)
})

test('a selection inside variant text still points at its entry headword', () => {
  const { ocr, layout } = annotations(312)
  const headwords = pageHeadwords(ocr, layout)
  equal(headwordAt(headwords, ocr.text.indexOf('古文'))?.text, '一')
  equal(headwordAt(headwords, ocr.text.indexOf('弌'))?.text, '一')
  // 卷首的集名、部名在第一个字头之前，没有自己的字头。
  ok(headwordAt(headwords, ocr.text.indexOf('康熙字典')) === undefined)
})

test('circled indicators never become headwords even when they lead an entry start', () => {
  const ocr: OcrText = {
    text: '一甲乙',
    count: 3,
    cells: new Map([
      ['a', { start: 0, end: 1, points: null }],
      ['b', { start: 1, end: 2, points: null }],
      ['c', { start: 2, end: 3, points: null }],
    ]),
    entryStarts: new Set([0]),
  }
  const layout = {
    bands: [{ left: 0, items: [
      { kind: 'large' as const, cellId: 'a', text: '一', empty: false, box: [0, 0, 2, 2] as [number, number, number, number], circled: true, ligature: false },
      { kind: 'large' as const, cellId: 'b', text: '甲', empty: false, box: [0, 2, 2, 4] as [number, number, number, number], circled: false, ligature: false },
      { kind: 'small' as const, box: [0, 4, 1, 5] as [number, number, number, number], cells: [{ cellId: 'c', text: '乙', empty: false }] },
    ] }],
    raised: [], titles: [], register: null,
  }
  deepEqual(pageHeadwords(ocr, layout), [{ start: 1, text: '甲' }])
})
