import { deepEqual, equal, ok } from 'node:assert/strict'
import { annotations, example } from './examples.ts'
import { test } from 'node:test'
import { parseAnnotations } from '../src/page-document.ts'
import { caretRange, projectSelection, type OcrText } from '../src/ocr-selection.ts'

function selectedCells(ocr: OcrText, start: number, end: number) {
  return projectSelection(ocr, { start, end }).polygons
}

test('312 keeps spaces and separates columns and size changes, including centered 古文', () => {
  const doc = example(312)
  const { ocr } = annotations(312)
  const lines = doc.transcription.split('\n').slice(0, -1)
  lines[3] = lines[3].replace('一古文弌', '一\n古文\n弌\n')
  equal(ocr.text, lines.join('\n\n'))
  equal(ocr.count, 236)
  equal(ocr.text.match(/ /g).length, 8)
  equal(selectedCells(ocr, 0, ocr.text.length).length, 244)
  const ancient = ocr.text.indexOf('古文')
  deepEqual(selectedCells(ocr, ancient, ancient + 2).map(p => p[0]), [[895.318, 884.124], [895.318, 977.07]])
  deepEqual(selectedCells(ocr, ancient - 1, ancient + 3), selectedCells(ocr, ancient, ancient + 2))
  deepEqual(selectedCells(ocr, 4, 6), [])
  deepEqual(selectedCells(ocr, 6, 7)[0][0], [1228.327, 695.763])
})

test('314 follows reading IDs across small runs, empty cells and columns, regardless of glyph array order', () => {
  const doc = example(314)
  doc.glyphs.reverse()
  doc.columns.reverse()
  const { ocr } = parseAnnotations(doc, 314)
  equal(ocr.text, doc.transcription.trimEnd().replaceAll('\n', '\n\n'))
  equal(ocr.count, 375)
  const start = ocr.text.indexOf('釋\n\n菜')
  ok(start >= 0)
  equal(selectedCells(ocr, start, start + 4).length, 2)
  equal(selectedCells(ocr, 0, ocr.text.length).length, 384)
})

test('a missing empty cell never shifts the highlights of the following characters', () => {
  const doc = example(312)
  doc.cells = doc.cells.filter(c => !(c.empty && c.column_id === 'col-02'))
  const { ocr, shapes } = parseAnnotations(doc, 312)
  equal(ocr.text.slice(6, 10), ' 子集上')
  deepEqual(selectedCells(ocr, 6, 7), [])
  deepEqual(selectedCells(ocr, 7, 8), [shapes.largeGlyph[4]])
})

test('the block covers one whole grapheme at the same position as the scan highlight', () => {
  const text = '康𠀤\n\n 一\u{E0100}'
  deepEqual(caretRange(text, 0), [0, 1])
  deepEqual(caretRange(text, 3), [1, 3])
  deepEqual(caretRange(text, 4), [4, 4])
  deepEqual(caretRange(text, 5), [5, 6])
  deepEqual(caretRange(text, 6), [5, 6])
  deepEqual(caretRange(text, 9), [6, 9])
  deepEqual(caretRange('𠀤\n', 0), [0, 2])
  deepEqual(caretRange('𠀤\n', 3), [3, 3])
})

test('caret maps to the preceding cell or the first cell on a new line, including supplementary characters', () => {
  const { ocr, shapes } = annotations(312)
  deepEqual(selectedCells(ocr, 0, 0), [shapes.largeGlyph[0]])
  deepEqual(selectedCells(ocr, 2, 2), [shapes.largeGlyph[1]])
  deepEqual(selectedCells(ocr, 5, 5), [])
  const start = ocr.text.indexOf('古文')
  deepEqual(selectedCells(ocr, start, start), [shapes.smallGlyph[0]])
  const cp = ocr.text.indexOf('𠀤')
  deepEqual(selectedCells(ocr, cp + 2, cp + 2), selectedCells(ocr, cp, cp + 2))
  equal(selectedCells(ocr, cp, cp + 3).length, 2)
  deepEqual(selectedCells(ocr, ocr.text.length, ocr.text.length), [shapes.smallGlyph.at(-1)])
})

test('punctuation is omitted, whitespace normalized and a multi-codepoint glyph maps to a single cell', () => {
  const doc = example(312)
  doc.glyphs[0].text = '康𠀤'
  doc.transcription = doc.transcription.replace('康熙字典', '【康𠀤】熙，字典。').replace('  一部', '　　一部')
  const { ocr, shapes } = parseAnnotations(doc, 312)
  ok(ocr.text.startsWith('康𠀤熙字典\n\n 子集上\n\n  一部'))
  deepEqual(selectedCells(ocr, 0, 3), [shapes.largeGlyph[0]])
  deepEqual(selectedCells(ocr, 1, 3), [shapes.largeGlyph[0]])
  deepEqual(selectedCells(ocr, 3, 4), [shapes.largeGlyph[1]])
})

test('missing coordinates do not shift the next cell, inconsistent OCR leaves other layers usable', () => {
  const doc = example(312)
  doc.cells[0].bbox_xyxy = null
  const { ocr, shapes } = parseAnnotations(doc, 312)
  deepEqual(selectedCells(ocr, 0, 1), [])
  deepEqual(selectedCells(ocr, 1, 2), [shapes.largeGlyph[0]])
  for (const change of [{ transcription: undefined }, { reading_order: [] }, { reading_order: ['unknown'] }, { transcription: '错页' }]) {
    const page = parseAnnotations({ ...doc, ...change }, 312)
    equal(page.ocr, null)
    equal(page.shapes.body.length, 8)
  }
})
