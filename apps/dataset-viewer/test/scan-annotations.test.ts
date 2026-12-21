import { deepEqual, equal, throws } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { datasetRoot } from '../scripts/paths.ts'
import { bookTitlePath, matchesScan } from '../src/scan-annotations.ts'
import { parseAnnotations } from '../src/page-document.ts'
import { annotations, example } from './examples.ts'

const doc = example(314)
const { pages } = JSON.parse(readFileSync(join(datasetRoot, 'manifest.json'), 'utf8'))

test('a page is self-contained, including without the offline source digest', () => {
  const data = parseAnnotations({ ...doc, provenance: {} }, 314)
  equal(data.ocr.count, 375)
  equal(data.layout.titles.length, 24)
  equal(data.shapes.smallGlyph.length, 375)
})

test('legacy 1.0 bbox and 2.0 rectangle yield identical layers, OCR, selection and layout', () => {
  const current = example(312)
  const legacy = structuredClone(current)
  legacy.schema_version = 'kangxi-page-annotation/1.0'
  legacy.image.path = 'images/original/003/kwyd-00312.jpg'
  legacy.frame_annotation.geometry = { type: 'bbox', xyxy: legacy.frame_annotation.bbox_xyxy }
  delete legacy.frame_annotation.bbox_xyxy
  deepEqual(parseAnnotations(legacy, 312), parseAnnotations(current, 312))
})

test('a wrong page, view or document version is rejected before displaying annotations', () => {
  throws(() => parseAnnotations(doc, 312), /页码/)
  throws(() => parseAnnotations({ ...doc, view_id: 'other' }, 314), /视图/)
  throws(() => parseAnnotations({ ...doc, schema_version: 'other' }, 314), /版本/)
})

test('314 displays the frame, body columns, local runs and fish tail exactly as recorded', () => {
  const data = annotations(314)
  equal(data.frameSource, 'human')
  deepEqual(data.shapes.frame, [doc.frame_annotation.geometry.points])
  equal(data.shapes.frame[0].length, 8)
  equal(data.shapes.body.length, 8)
  equal(data.shapes.small.length, 16)
  deepEqual(data.shapes.small[0][0], [1514.478, 712.988])
  deepEqual(data.shapes.tail, [doc.columns.at(-1).geometry.points])
  equal(data.shapes.largeGlyph.length, 0)
  equal(data.shapes.circledGlyph.length, 0)
  equal(data.shapes.smallGlyph.length, 375)
  equal(data.shapes.bookTitle.length, 24)
})

test('missing layers stay empty and the source is taken from the page document', () => {
  const frame_annotation = { annotation_source: 'algorithm', geometry: { type: 'bbox', xyxy: [1, 2, 3, 4] } }
  const data = parseAnnotations({ ...doc, frame_annotation, columns: [], regions: [], cells: [], marks: [] }, 314)
  equal(data.frameSource, 'algorithm')
  deepEqual(data.shapes, {
    frame: [[[1, 2], [3, 2], [3, 4], [1, 4]]], body: [], small: [], tail: [],
    largeGlyph: [], circledGlyph: [], smallGlyph: [], bookTitle: [],
  })
  const bodyOnly = parseAnnotations({ ...doc, frame_annotation: null, columns: [doc.columns[0]], regions: [] }, 314)
  deepEqual(bodyOnly.shapes.frame, [])
  deepEqual(bodyOnly.shapes.tail, [])
  deepEqual(bodyOnly.shapes.small, [])
  equal(bodyOnly.shapes.body.length, 1)
})

test('invalid boxes and unannotated regions do not enable a layer', () => {
  const regions = [null, [5, 1, 5, 2], ['0', 1, 2, 3]].map(bbox_xyxy => ({ class: 'small-text-run', bbox_xyxy }))
  const data = parseAnnotations({ ...doc, regions }, 314)
  deepEqual(data.shapes.small, [])
})

test('312 uses original-scan coordinates and keeps the centered short run and fish tail', () => {
  const data = annotations(312)
  equal(data.frameSource, 'algorithm')
  deepEqual(data.shapes.frame, [[[77.544, 693.914], [1607.072, 693.914], [1607.072, 2932.585], [77.544, 2932.585]]])
  equal(data.shapes.body.length, 8)
  equal(data.shapes.small.length, 11)
  equal(data.shapes.tail.length, 1)
  equal(data.shapes.tail[0][0][0], 0)
  equal(data.shapes.largeGlyph.length, 11)
  equal(data.shapes.circledGlyph.length, 0)
  equal(data.shapes.smallGlyph.length, 225)
  deepEqual(data.shapes.largeGlyph[0], [[1417.062, 694.533], [1606.513, 694.533], [1606.513, 880.994], [1417.062, 880.994]])
  equal(data.shapes.bookTitle.length, 21)
  deepEqual(data.shapes.bookTitle.filter(m => m.openEdges.length).map(m => m.openEdges),
    [['bottom'], ['top'], ['bottom'], ['top'], ['bottom'], ['top']])
  const [left, , right] = data.shapes.body[3]
  const [start, , end] = data.shapes.small[0]
  equal(Math.abs(left[0] + right[0] - start[0] - end[0]) < 0.002, true)
  equal(start[1] > left[1] && end[1] < right[1], true)
})

test('glyph layers follow cell references and count flagged or marked circled large glyphs only once', () => {
  const glyphs = ['plain', 'flag', 'mark', 'both', 'small', 'gap', 'missing', 'invalid', 'mismatch'].map(id => ({
    id, cell_id: 'cell-' + id, size_class: id === 'small' ? 'small' : 'large',
    circled: id === 'flag' || id === 'both', ink_bbox_xyxy: [1, 1, 2, 2],
  }))
  const cells = glyphs.map(({ id, cell_id }, i) => ({
    id: cell_id, glyph_id: id === 'mismatch' ? 'plain' : id, empty: id === 'gap',
    bbox_xyxy: id === 'missing' ? null : id === 'invalid' ? [1, 1, 1, 1] : [i, 0, i + 1, 1],
  })).reverse()
  const marks = [{ class: 'circle', target_glyph_ids: ['mark', 'both'], bbox_xyxy: [30, 40, 50, 60] }]
  const { shapes } = parseAnnotations({ ...doc, glyphs, cells, marks }, 314)
  deepEqual(shapes.largeGlyph, [[[0, 0], [1, 0], [1, 1], [0, 1]]])
  deepEqual(shapes.circledGlyph.map(p => p[0]), [[1, 0], [2, 0], [3, 0]])
  deepEqual(shapes.smallGlyph, [[[4, 0], [5, 0], [5, 1], [4, 1]]])
  deepEqual(shapes.bookTitle, [])
})

test('book title outlines round closed corners and respect top, bottom and double openings without adding missing boxes', () => {
  const marks = [[], ['top'], ['bottom'], ['top', 'bottom']].map(open_edges => ({
    class: 'book-title-box', open_edges, bbox_xyxy: [1, 2, 3, 4],
  }))
  marks.push({ class: 'book-title-box', open_edges: [], bbox_xyxy: null })
  const { shapes } = parseAnnotations({ ...doc, marks }, 314)
  deepEqual(shapes.bookTitle.map(bookTitlePath), [
    // 圆角半径取顶边长的 0.3（此处 2 × 0.3 = 0.6），与渲染图 .m-book 一致；Q 的控制点与终点之间留空格。
    'M1.6,2L2.4,2Q3,2 3,2.6L3,3.4Q3,4 2.4,4L1.6,4Q1,4 1,3.4L1,2.6Q1,2 1.6,2Z',
    'M3,2L3,3.4Q3,4 2.4,4L1.6,4Q1,4 1,3.4L1,2',
    'M1,4L1,2.6Q1,2 1.6,2L2.4,2Q3,2 3,2.6L3,4',
    'M1,4L1,2M3,2L3,4',
  ])
})

test('page, size and digest must match the current scans', () => {
  const first = annotations(312)
  const current = annotations(314)
  equal(matchesScan(first, pages.find(entry => entry.page === 312)), true)
  equal(matchesScan(current, pages.find(entry => entry.page === 314)), true)
  equal(matchesScan(current, { ...current, sha256: '0'.repeat(64) }), false)
  equal(matchesScan(current, { ...current, width: 10 }), false)
  equal(matchesScan(current, { ...current, page: 313 }), false)
})
