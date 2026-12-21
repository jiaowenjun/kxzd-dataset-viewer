import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { parseAnnotations } from '../src/page-document.ts'
import { EMPTY_STROKES_PLACEHOLDER, parseRegisterLine, registerRows } from '../src/renderer/register-line.ts'
import { annotations, example } from './examples.ts'

test('all published sample layouts preserve transcription and selection order after shuffling records', () => {
  for (const page of [312, 314, 349]) {
    const doc = example(page)
    const original = parseAnnotations(doc, page)
    const lines = original.layout.bands.map(band => band.items.map(item =>
      item.kind === 'small' ? item.cells.map(c => c.text).join('') : item.text).join(''))
    equal(lines.join('\n') + '\n', doc.transcription)
    for (const key of ['columns', 'cells', 'glyphs', 'regions']) doc[key].reverse()
    const shuffled = parseAnnotations(doc, page)
    deepEqual(shuffled.layout, original.layout)
    deepEqual(shuffled.ocr, original.ocr)
  }
})

test('312 positions the short centered run, indents and split titles on the fixed grid', () => {
  const { layout } = annotations(312)
  deepEqual(layout.bands.map(b => b.left), [14, 12, 10, 8, 6, 4, 2, 0])
  deepEqual(layout.bands[3].items.find(i => i.box[0] === 8.5), {
    kind: 'small', box: [8.5, 2, 9.5, 4], cells: [
      { cellId: 'cell-p0312-b3-l1-run-0-g0', text: '古', empty: false },
      { cellId: 'cell-p0312-b3-l1-run-0-g1', text: '文', empty: false },
    ],
  })
  const items = layout.bands.flatMap(b => b.items)
  deepEqual(items.filter(i => i.kind === 'large' && i.empty).map(i => i.box),
    [[12, 0, 14, 2], [10, 0, 12, 2], [10, 2, 12, 4]])
  equal(items.flatMap(i => i.cells ?? []).filter(c => c.empty).length, 5)
  equal(layout.titles.length, 21)
  deepEqual(layout.titles.flatMap(t => t.openEdges), ['bottom', 'top', 'bottom', 'top', 'bottom', 'top'])
  deepEqual(layout.register, { juan: '子集上', radical: '一部', strokes: null, leaf: '一' })
})

test('314 renders all 384 small cells by logical position, independent of storage order and pixel geometry', () => {
  const doc = example(314)
  const expected = parseAnnotations(doc, 314).layout
  for (const field of ['cells', 'glyphs', 'columns', 'regions']) doc[field].reverse()
  for (const cell of doc.cells) cell.bbox_xyxy = null
  const { layout, shapes } = parseAnnotations(doc, 314)
  deepEqual(layout, expected)
  equal(shapes.smallGlyph.length, 0)
  const runs = layout.bands.flatMap(b => b.items)
  equal(runs.length, 16)
  ok(runs.every(r => r.kind === 'small' && r.cells.length === 24))
  equal(runs.flatMap(r => r.cells).filter(c => c.empty).length, 9)
  equal(layout.titles.length, 24)
  deepEqual(layout.register, { juan: '子集上', radical: '一部', strokes: null, leaf: '二' })
})

test('349 preserves private-use glyphs and draws each circle once, from either source', () => {
  const doc = example(349)
  const circles = doc.glyphs.filter(g => g.circled)
  circles[0].circled = false
  doc.marks = doc.marks.filter(m => m.class !== 'circle' || m.target_glyph_ids.includes(circles[0].id))
  const { layout } = parseAnnotations(doc, 349)
  const items = layout.bands.flatMap(b => b.items)
  deepEqual(items.filter(i => i.circled).map(i => i.text), ['增', '六'])
  ok(items.some(i => i.cells?.some(c => c.text === '\uE701')))
  equal(layout.titles.length, 15)
  equal(layout.register, null)
})

test('a short page keeps its actual column, a raised heading and a multi-codepoint ligature each occupy one cell', () => {
  const doc = example(312)
  doc.columns = [doc.columns[1]]
  doc.cells = doc.cells.filter(c => c.column_id === 'col-02' && !c.empty).slice(0, 2)
  doc.glyphs = doc.cells.map(c => doc.glyphs.find(g => g.id === c.glyph_id))
  doc.cells[0].grid_bbox = [12, -2, 14, 0]
  doc.glyphs[0].text = '御名'
  Object.assign(doc.glyphs[1], { text: '二十一', ligature: true, circled: true })
  doc.marks = [{ class: 'book-title-box', grid_bbox: [12, 4, 14, 6], open_edges: ['top','bottom'] }]
  const { layout } = parseAnnotations(doc, 312)
  equal(layout.bands.length, 1)
  equal(layout.bands[0].left, 12)
  equal(layout.raised[0].text, '御名')
  deepEqual(layout.bands[0].items, [{ kind: 'large', cellId: doc.cells[1].id, box: [12, 4, 14, 6], text: '二十一', circled: true, ligature: true, empty: false }])
  deepEqual(layout.titles, [{ box: [12, 4, 14, 6], openEdges: ['top', 'bottom'] }])
})

test('missing or inconsistent grid data cannot shift text, disable OCR or hide the scan frame', () => {
  for (const change of [{ grid_bbox: undefined }, { grid_bbox: [14, 0, 16, 25] }, { glyph_id: 'bad' }]) {
    const doc = example(312)
    Object.assign(doc.cells[0], change)
    const data = parseAnnotations(doc, 312)
    equal(data.layout, null)
    equal(data.ocr.count, 236)
    equal(data.shapes.frame.length, 1)
  }
  equal(parseAnnotations({ ...example(314), page_layout: {} }, 314).layout, null)
})

test('register handles a contents leaf, multiple stroke groups and absent text', () => {
  const contents = parseRegisterLine('{丑集上 一}')!
  deepEqual(contents, { juan: '丑集上', radical: null, strokes: null, leaf: '一' })
  deepEqual(registerRows(contents), [{ kind: 'juan', text: '丑集上' }, { kind: 'leaf', text: '一' }])
  const noStrokes = parseRegisterLine('{子集上 一部 一}')!
  deepEqual(noStrokes, { juan: '子集上', radical: '一部', strokes: null, leaf: '一' })
  deepEqual(registerRows(noStrokes), [
    { kind: 'juan', text: '子集上' },
    { kind: 'radical', text: '一部' },
    { kind: 'strokes', text: EMPTY_STROKES_PLACEHOLDER },
    { kind: 'leaf', text: '一' },
  ])
  equal([...EMPTY_STROKES_PLACEHOLDER].length, 1)
  deepEqual(parseRegisterLine('{子集上　一部 一畫 二畫 三}'), { juan: '子集上', radical: '一部', strokes: '一畫 二畫', leaf: '三' })
  for (const value of [null, '{}', '{子集上}', 'missing']) equal(parseRegisterLine(value), null)
})
