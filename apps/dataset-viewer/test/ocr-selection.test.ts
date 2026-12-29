import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { annotations, example } from './examples.ts'
import { parseAnnotations } from '../src/page-document.ts'
import { beginLayoutSelection, cellAt, cellRange, projectSelection, projectSpans, rangeFromCells, rangeFromGlyph, selectionText, spanAtCell, spanAtPoint, type OcrText } from '../src/ocr-selection.ts'
import { compactText, findTextAll } from '../src/search.ts'

// Expectations for hit testing come from the source boxes in the page JSON, not from the polygons under test.
type Box = [number, number, number, number]
function sourceBoxes(page: number) {
  const cells = example(page).cells as { id: string; bbox_xyxy: unknown }[]
  return new Map<string, Box>(cells.filter(cell => Array.isArray(cell.bbox_xyxy)).map(cell => [cell.id, cell.bbox_xyxy as Box]))
}
// Spacer cells are not selection targets, and cells absent from the text are never hit.
function hit(ocr: OcrText, id: string | undefined) {
  const cell = id ? ocr.cells.get(id) : undefined
  return cell && ocr.text[cell.start] !== ' ' ? id : null
}

test('every rendered cell maps to its own text and back, independent of document array order', () => {
  for (const page of [312, 314, 349]) {
    const doc = example(page)
    doc.cells.reverse()
    doc.glyphs.reverse()
    const { ocr, layout } = parseAnnotations(doc, page)
    const cells = layout.bands.flatMap(b => b.items.flatMap(item => item.kind === 'small' ? item.cells : [item]))
    equal(cells.length, doc.cells.length)
    equal(ocr.cells.size, cells.length)
    for (const { cellId, text } of cells) {
      const range = rangeFromCells(ocr, cellId, cellId)
      ok(range)
      equal(ocr.text.slice(range.start, range.end), text)
      const { cellIds, polygons } = projectSelection(ocr, range)
      deepEqual([...cellIds], [cellId])
      equal(polygons.length, 1)
    }
  }
})

test('a mouse press without a selection places the caret and highlights the pressed cell', () => {
  const { ocr } = annotations(312)
  const id = 'cell-p0312-b1-l0-e1-g0'
  const press = beginLayoutSelection(ocr, id, null, { pointerType: 'mouse', shiftKey: false })
  deepEqual(press.range, { start: 8, end: 8 })
  const { cellIds, polygons } = projectSelection(ocr, press.range)
  deepEqual([...cellIds], [id])
  deepEqual(polygons.map(p => p[0]), [[1228.327, 882.035]])
  deepEqual(rangeFromCells(ocr, press.anchor, 'cell-p0312-b0-l0-e3-g0'),
    { start: 3, end: 8, direction: 'backward' })
})

test('a click keeps the exact backward selection inside, clears outside and still anchors a new drag', () => {
  const { ocr } = annotations(312)
  const first = 'cell-p0312-b0-l0-e3-g0'
  const last = 'cell-p0312-b1-l0-e1-g0'
  const outside = 'cell-p0312-b0-l0-e2-g0'
  const selection = rangeFromCells(ocr, last, first)!
  const press = (id: string) => beginLayoutSelection(ocr, id, selection, { pointerType: 'mouse', shiftKey: false })
  equal(press(first).range, selection)
  equal(press(last).range, selection)
  equal(press(outside).range, null)
  deepEqual(rangeFromCells(ocr, press(first).anchor, outside), { start: 2, end: 4, direction: 'backward' })
  deepEqual(beginLayoutSelection(ocr, first, { start: 4, end: 4 }, { pointerType: 'mouse', shiftKey: false }).range,
    { start: 4, end: 4 })
})

test('Shift-click extends from the caret and retains the anchor of a backward selection', () => {
  const { ocr } = annotations(312)
  const shift = { pointerType: 'mouse', shiftKey: true }
  const fromCaret = beginLayoutSelection(ocr, 'cell-p0312-b0-l0-e3-g0', { start: 8, end: 8 }, shift)
  deepEqual(fromCaret.range, { start: 3, end: 8, direction: 'backward' })
  const extended = beginLayoutSelection(ocr, 'cell-p0312-b0-l0-e0-g0', fromCaret.range, shift)
  deepEqual(extended.range, { start: 0, end: 8, direction: 'backward' })
})

test('backward drag across columns preserves the anchor, line breaks and explicit spaces', () => {
  const { ocr } = annotations(312)
  const anchor = 'cell-p0312-b1-l0-e1-g0'
  const head = 'cell-p0312-b0-l0-e3-g0'
  const range = rangeFromCells(ocr, anchor, head)
  deepEqual(range, { start: 3, end: 8, direction: 'backward' })
  equal(ocr.text.slice(range.start, range.end), '典\n\n 子')
  const { cellIds, polygons } = projectSelection(ocr, range)
  deepEqual([...cellIds], [head, 'cell-p0312-b1-l0-e0-g0', anchor])
  deepEqual(polygons.map(p => p[0]), [[1417.062, 1253.917], [1228.327, 695.763], [1228.327, 882.035]])
  deepEqual(rangeFromCells(ocr, head, anchor), { start: 3, end: 8, direction: 'forward' })
  equal(rangeFromCells(ocr, head, 'unknown'), null)
})

test('menu text joins wrapped glosses and keeps only entry breaks for copying', () => {
  const { ocr } = annotations(315)
  const range = rangeFromCells(ocr, 'cell-p0315-b7-l3-run-0-g1', 'cell-p0315-b6-l1-run-0-g12')
  deepEqual(selectionText(ocr, range), {
    copy: '譌作丁\n丂唐韻集韻𠀤苦浩切音考說文氣欲舒出𠃑上礙於一也 又玉篇古文巧字註詳工部二畫\n𠀀玉篇',
    search: '譌作丁丂唐韻集韻𠀤苦浩切音考說文氣欲舒出𠃑上礙於一也 又玉篇古文巧字註詳工部二畫𠀀玉篇',
  })
})

test('a centered 古文 label, its variants and a circled prefix stay with the entry across columns', () => {
  for (const [page, selected, expected] of [
    [313, '其數名一\n丁\n古文\n\n𠆤\n唐韻', '其數名一\n丁古文𠆤唐韻'],
    [339, '丸\n俗𠁽字\n三丹\n古文\n𠁿㣋\n\n𠕑\n唐韻', '丸俗𠁽字\n三丹古文𠁿㣋𠕑唐韻'],
    [316, '㭍桼漆\n增\n\n丄\n集韻', '㭍桼漆\n增丄集韻'],
    [1050, '㘱𡉱\n\n㘩\n正字通', '㘱𡉱\n㘩正字通'],
  ] as const) {
    const { ocr } = annotations(page)
    const start = ocr.text.indexOf(selected)
    ok(start >= 0)
    equal(selectionText(ocr, { start, end: start + selected.length }).copy, expected)
  }
})

test('menu text respects partial glyphs, leading and trailing spaces and the exact selection endpoints', () => {
  const doc = example(315)
  doc.glyphs[0].text = '甲𠀤'
  doc.transcription = doc.transcription.replace('二音古通 ', '甲𠀤音古通  ')
  const { ocr } = parseAnnotations(doc, 315)
  deepEqual(selectionText(ocr, { start: 1, end: 8 }), { copy: '𠀤音古通  ', search: '𠀤音古通  ' })
  deepEqual(selectionText(ocr, { start: 6, end: 9 }), { copy: '  又', search: '  又' })
})

test('missing geometry omits only the polygon, including for a multi-codepoint cell', () => {
  const doc = example(312)
  doc.cells[0].bbox_xyxy = null
  doc.glyphs[0].text = '康𠀤'
  doc.transcription = doc.transcription.replace('康熙', '康𠀤熙')
  const { ocr, shapes } = parseAnnotations(doc, 312)
  const [first, second] = doc.cells
  deepEqual(rangeFromCells(ocr, first.id, first.id), { start: 0, end: 3, direction: 'forward' })
  const range = rangeFromCells(ocr, first.id, second.id)
  const { cellIds, polygons } = projectSelection(ocr, range)
  deepEqual([...cellIds], [first.id, second.id])
  deepEqual(polygons, [shapes.largeGlyph[0]])
  deepEqual([...projectSelection(ocr, { start: 1, end: 3 }).cellIds], [first.id])
  deepEqual([...projectSelection(ocr, { start: 3, end: 3 }).cellIds], [first.id])
})

test('a spacer line and a cleared selection highlight no cells', () => {
  const { ocr } = annotations(312)
  for (const range of [null, { start: 5, end: 5 }, { start: 4, end: 6 }]) {
    const { cellIds, polygons } = projectSelection(ocr, range)
    equal(cellIds.size, 0)
    equal(polygons.length, 0)
  }
})

test('a PUA glyph id selects only its own cell, not the surrounding context', () => {
  const { ocr } = annotations(348)
  const range = rangeFromGlyph(ocr, 'p0348-b5-l1-run-0-g15')
  ok(range)
  deepEqual(range, { start: 285, end: 286, direction: 'forward' })
  equal(ocr.text.slice(range.start, range.end), '\ue706')
  deepEqual([...projectSelection(ocr, range).cellIds], ['cell-p0348-b5-l1-run-0-g15'])

  const cells = new Map(ocr.cells)
  cells.set('duplicate-cell', cells.get('cell-p0348-b5-l1-run-0-g15')!)
  equal(rangeFromGlyph({ ...ocr, cells }, 'p0348-b5-l1-run-0-g15'), null)
  equal(rangeFromGlyph(ocr, 'missing-glyph'), null)
})

test('the other matches of a search on the page project to the union of their cells and polygons', () => {
  // 搜索跳到第 368 页的「數五」：「天數五地數五」里的两处各占两个字格，第一处是选区，第二处另衬高亮。
  const page = annotations(368)
  const both = findTextAll(page.ocr.text, '數五')
  equal(both.length, 2)
  equal(compactText(page.ocr.text.slice(both[0].start, both[1].end)), '數五地數五')
  for (const span of both) equal(projectSelection(page.ocr, span).cellIds.size, 2)
  // 第 312 页七处「韻」里第一处之外的六处合在一起：字格去重，多边形按读序接上，与逐处投影再合并一致。
  const { ocr } = annotations(312)
  const [first, ...others] = findTextAll(ocr.text, '韻')
  equal(others.length, 6)
  const union = projectSpans(ocr, others)
  const each = others.map(span => projectSelection(ocr, span))
  deepEqual([...union.cellIds], [...new Set(each.flatMap(({ cellIds }) => [...cellIds]))])
  deepEqual(union.polygons, each.flatMap(({ polygons }) => polygons))
  // 选区那一处的头一格不在其中。
  equal(union.cellIds.has([...projectSelection(ocr, first).cellIds][0]), false)
})

test('a pressed cell or a point on the scan resolves to the match it falls in', () => {
  const { ocr } = annotations(368)
  const both = findTextAll(ocr.text, '數五')
  const [first, second] = both.map(span => [...projectSelection(ocr, span).cellIds][0])
  // 其余几处只有第二处时：按在它的字格上落在它里面，按在选区那一处的字格上或字格不存在都不算。
  equal(spanAtCell(ocr, [both[1]], second), both[1])
  equal(spanAtCell(ocr, [both[1]], first), undefined)
  equal(spanAtCell(ocr, [both[1]], 'no-such-cell'), undefined)
  // 原图坐标同理：取第二处头一个多边形各顶点的平均位置，必在它里面。
  const [x, y] = projectSelection(ocr, both[1]).polygons[0]
    .reduce(([sx, sy], [px, py], _, { length }) => [sx + px / length, sy + py / length], [0, 0])
  equal(spanAtPoint(ocr, both, x, y), both[1])
  equal(spanAtPoint(ocr, both, -1, -1), undefined)
})

test('hit testing resolves scan points to the cell whose source box contains them', () => {
  for (const page of [312, 314, 349, 1050]) {
    const { ocr } = annotations(page)
    for (const [id, [left, top, right, bottom]] of sourceBoxes(page)) {
      for (const [fx, fy] of [[0.5, 0.5], [0.25, 0.25], [0.75, 0.75], [0.1, 0.9]]) {
        equal(cellAt(ocr, left + (right - left) * fx, top + (bottom - top) * fy), hit(ocr, id), `${id} at ${fx},${fy}`)
      }
    }
  }
})

test('the top and left edges of a box belong to the cell, the bottom and right edges to its neighbour', () => {
  const { ocr } = annotations(312)
  for (const [id, [left, top, right, bottom]] of sourceBoxes(312)) {
    equal(cellAt(ocr, left, top), hit(ocr, id))
    equal(cellAt(ocr, right - 1e-6, bottom - 1e-6), hit(ocr, id))
    ok(cellAt(ocr, right, bottom) !== id)
    ok(cellAt(ocr, left - 1e-6, top - 1e-6) !== id)
  }
})

test('a sweep over the cell area agrees with the source boxes everywhere', () => {
  for (const page of [312, 314, 349, 1050]) {
    const { ocr } = annotations(page)
    const boxes = [...sourceBoxes(page)]
    // Sweep the bounding box of all cells with a margin, so the blank paper around them is sampled too.
    const [left, top] = [Math.min(...boxes.map(([, box]) => box[0])), Math.min(...boxes.map(([, box]) => box[1]))]
    const [right, bottom] = [Math.max(...boxes.map(([, box]) => box[2])), Math.max(...boxes.map(([, box]) => box[3]))]
    let covered = 0
    for (let y = top - 40.37; y < bottom + 40; y += 23.9) {
      for (let x = left - 40.37; x < right + 40; x += 23.9) {
        const owners = boxes.filter(([, [l, t, r, b]]) => x >= l && x < r && y >= t && y < b).map(([id]) => id)
        ok(owners.length <= 1, `boxes overlap at ${x},${y}`)
        if (owners[0]) covered++
        equal(cellAt(ocr, x, y), hit(ocr, owners[0]), `${page} at ${x.toFixed(2)},${y.toFixed(2)}`)
      }
    }
    ok(covered > 1000, `${page}: ${covered}`)
  }
})

test('hit testing accepts tilted polygons regardless of winding', () => {
  const diamond = (cx: number): [number, number][] => [[cx, 0], [cx + 1, 1], [cx, 2], [cx - 1, 1]]
  const ocr: OcrText = { text: '甲乙丙', count: 3, entryStarts: new Set(), cells: new Map([
    ['a', { start: 0, end: 1, points: diamond(1) }],
    ['b', { start: 1, end: 2, points: diamond(5).reverse() }],
    ['c', { start: 2, end: 3, points: null }],
  ]) }
  equal(cellAt(ocr, 1, 1), 'a')
  equal(cellAt(ocr, 1, 0.5), 'a')
  equal(cellAt(ocr, 5, 1.5), 'b')
  // Inside the bounding box but outside the diamond, between the two, and beyond both.
  for (const [x, y] of [[0.2, 0.2], [1.8, 1.8], [4.2, 0.5], [3, 1], [1, 2.5], [-1, -1]]) equal(cellAt(ocr, x, y), null, `${x},${y}`)
})

test('a cell without scan geometry can still be selected but not hit', () => {
  const doc = example(312)
  const first = doc.cells[0]
  const [left, top, right, bottom] = first.bbox_xyxy as Box
  first.bbox_xyxy = null
  const { ocr } = parseAnnotations(doc, 312)
  ok(ocr)
  deepEqual(rangeFromCells(ocr, first.id, first.id), { start: 0, end: 1, direction: 'forward' })
  equal(cellAt(ocr, (left + right) / 2, (top + bottom) / 2), null)
})

test('the range for a double-clicked cell keeps every view on that cell', () => {
  for (const page of [312, 314, 349, 1050]) {
    const { ocr } = annotations(page)
    for (const [id, cell] of ocr.cells) {
      if (ocr.text[cell.start] === ' ') continue
      // Shown as plain text the selection is a caret: the block follows the character before the insertion point.
      const caret = cellRange(ocr, id, true)!
      equal(caret.start, caret.end)
      const { cellIds, polygons } = projectSelection(ocr, caret)
      deepEqual([...cellIds], [id])
      equal(polygons.length, cell.points ? 1 : 0)
      // Double-clicking the scan still selects the whole cell outside plain text mode.
      deepEqual(cellRange(ocr, id), rangeFromCells(ocr, id, id))
      equal(ocr.text.slice(cellRange(ocr, id)!.start, cellRange(ocr, id)!.end), ocr.text.slice(cell.start, cell.end))
    }
    equal(cellRange(ocr, null, true), null)
    equal(cellRange(ocr, 'unknown'), null)
  }
})
