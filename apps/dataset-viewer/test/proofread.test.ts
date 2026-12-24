import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { annotations } from './examples.ts'
import { cropBounds, cropContext, cropLayout, proofreadSelection, renderBounds, renderCellPolygons, selectionDistances, singleColumn } from '../src/proofread.ts'
import { projectSelection, rangeFromCells } from '../src/ocr-selection.ts'

test('the crop contains every corner of the tilted scan cells and stays on the page', () => {
  deepEqual(cropBounds([
    [[82, 21], [98, 20], [99, 39], [80, 42]],
    [[50, 1], [69, 3], [68, 22], [49, 21]],
  ], { width: 100, height: 80 }, 4), { x: 45, y: 0, width: 55, height: 46 })
  equal(cropBounds([], { width: 100, height: 80 }, 4), null)
})

test('a reverse cross-column range crops individual cells inside merged runs on the rendered sheet', () => {
  const { ocr, layout } = annotations(314)
  const [right, left] = layout.bands[0].items
  const selection = projectSelection(ocr, rangeFromCells(ocr, left.cells[1].cellId, right.cells[22].cellId))
  const clipped = cropLayout(layout, selection.cellIds)
  // 右列末两格和左列首两格，矩形仍然横跨整列。四周各留约十分之一格。
  deepEqual(renderBounds(314, clipped), { x: 1423, y: 685, width: 211, height: 2257 })
})

test('centered small cells and raised headings retain their distinct positions and sizes', () => {
  const { layout } = annotations(312)
  const centered = layout.bands[3].items.find(item => item.box[0] === 8.5)
  const large = layout.bands[0].items[0]
  layout.raised = [{ ...large, box: [12, -2, 14, 0], cellId: 'raised' }]
  const small = cropLayout(layout, new Set([centered.cells[1].cellId]))
  const raised = cropLayout(layout, new Set(['raised']))
  deepEqual(renderBounds(312, small), { x: 898, y: 964, width: 115, height: 114 })
  deepEqual(renderBounds(312, raised), { x: 1232, y: 498, width: 211, height: 207 })
})

test('repeated text maps to distinct cell positions in both proof crops', () => {
  const { ocr, layout } = annotations(312)
  const repeated = [...ocr.cells].filter(([, cell]) => cell.points && ocr.text.slice(cell.start, cell.end) === '一')
  const [first, second] = repeated.map(([id]) => id)
  ok(first && second)
  const selection = projectSelection(ocr, rangeFromCells(ocr, first, second))
  const proof = proofreadSelection(ocr, layout, selection)
  const marked = new Set([second])
  const render = renderCellPolygons(312, proof.layout, marked)
  equal(proof.scanCells.get(second), ocr.cells.get(second)?.points)
  ok(proof.scanCells.get(first) !== proof.scanCells.get(second))
  deepEqual([...render.keys()], [second])
})

test('the mask leaves the selection clear and measures outward from it', () => {
  const rows = ['.##', '.##', '.#.', '##.', '##.']
  const alpha = Uint8ClampedArray.from(rows.join('').split(''), c => c === '#' ? 255 : 0)
  const d = selectionDistances(alpha, 3)
  for (const i of [1, 2, 4, 5, 7, 9, 10, 12, 13]) equal(d[i], 0)
  for (const i of [0, 3, 6, 8, 11, 14]) ok(d[i] > 0)
  deepEqual([...selectionDistances(Uint8ClampedArray.of(0, 0, 255, 0, 0), 5)], [2, 1, 0, 1, 2])
})

test('the dim feather spreads the same way across and down', () => {
  // 中心一格四周 3 步离选区一样近，羽化带各方向等宽。
  const inside = new Uint8ClampedArray(49)
  inside[24] = 255
  const d = selectionDistances(inside, 7)
  for (const i of [21, 27, 3, 45]) equal(d[i], 3)
})

test('rendered crop omits unselected cells, even within a small run, without closing the gap', () => {
  const { ocr, layout } = annotations(314)
  const [right, left] = layout.bands[0].items
  const selection = projectSelection(ocr, rangeFromCells(ocr, right.cells[22].cellId, left.cells[1].cellId))
  const clipped = cropLayout(layout, selection.cellIds)
  deepEqual(clipped.bands.map(b => b.left), [14])
  deepEqual(clipped.bands[0].items, [
    { kind: 'small', box: [15, 22, 16, 24], cells: right.cells.slice(22) },
    { kind: 'small', box: [14, 0, 15, 2], cells: left.cells.slice(0, 2) },
  ])
  deepEqual(clipped.titles, [])
  equal(layout.bands.length, 8)
  equal(right.cells.length, 24)
})

test('a partial book title keeps the selected strokes and opens only at cut edges', () => {
  const { layout } = annotations(314)
  const right = layout.bands[0].items[0]
  const clipped = cropLayout(layout, new Set([right.cells[17].cellId, right.cells[19].cellId]))
  deepEqual(clipped.bands[0].items.map(item => item.box), [[15, 17, 16, 18], [15, 19, 16, 20]])
  deepEqual(clipped.titles, [
    { box: [15, 17, 16, 18], openEdges: ['bottom'] },
    { box: [15, 19, 16, 20], openEdges: ['top', 'bottom'] },
  ])
})

test('dimmed context fades only the book frame segments outside the selection', () => {
  const { ocr, layout } = annotations(314)
  const [right, left] = layout.bands[0].items
  const { cellIds } = projectSelection(ocr, rangeFromCells(ocr, right.cells[19].cellId, left.cells[3].cellId))
  const bounds = renderBounds(314, cropLayout(layout, cellIds))
  ok(bounds)
  const context = cropContext(314, layout, bounds, cellIds)
  deepEqual(context.titles.slice(0, 3), [
    { box: [15, 17, 16, 19], openEdges: ['bottom'], dimmed: true },
    { box: [15, 19, 16, 21], openEdges: ['top'] },
    { box: [14, 9, 15, 12], openEdges: [], dimmed: true },
  ])
  deepEqual(cropContext(314, layout, bounds).titles[0], layout.titles[0])
})

test('unselected large cells, circles and raised characters never appear on the rendered crop', () => {
  const { layout } = annotations(349)
  const circled = layout.bands.flatMap(band => band.items).find(item => item.circled)
  layout.raised = [{ ...circled, cellId: 'raised', box: [12, -2, 14, 0] }]
  const clipped = cropLayout(layout, new Set([circled.cellId]))
  deepEqual(clipped.raised, [])
  deepEqual(clipped.bands.flatMap(band => band.items), [circled])
  deepEqual(cropLayout(layout, new Set(['raised'])).bands, [])
})

test('rendered crop keeps nearby unselected cells for context', () => {
  const { ocr, layout } = annotations(314)
  const [right, left] = layout.bands[0].items
  const selection = projectSelection(ocr, rangeFromCells(ocr, right.cells[22].cellId, left.cells[1].cellId))
  const selectedLayout = cropLayout(layout, selection.cellIds)
  const bounds = renderBounds(314, selectedLayout)
  ok(bounds)
  const context = cropContext(314, layout, bounds)
  const contextCells = context.bands.flatMap(band => band.items.flatMap(item =>
    item.kind === 'small' ? item.cells : [item]))
  const selectedCells = contextCells.filter(cell => selection.cellIds.has(cell.cellId))
  ok(contextCells.length > selectedCells.length)
  ok(contextCells.length < 384)
  equal(selectedCells.length, 4)
  ok(contextCells.some(cell => !selection.cellIds.has(cell.cellId)))
})

test('proofreading includes the implicit grid space before the circled 五', () => {
  const { ocr, layout } = annotations(7296)
  const text = '說文作黺𪓋'
  const start = ocr.text.indexOf(text)
  const end = ocr.text.indexOf('五', start)
  ok(start >= 0 && end > start)
  const selection = projectSelection(ocr, { start, end: end + 1 })
  const proof = proofreadSelection(ocr, layout, selection)
  const selectedLayout = cropLayout(proof.layout, proof.cellIds)
  const space = selectedLayout.bands.flatMap(band => band.items).flatMap(item => item.kind === 'small'
    ? item.cells.map((cell, index) => ({ cell, box: [item.box[0], item.box[1] + index, item.box[2], item.box[1] + index + 1] }))
    : [item]).find(({ cell, box }) => cell.empty && box[0] === 6 && box[1] === 15 && box[2] === 7 && box[3] === 16)

  ok(space)
  ok(proof.cellIds.has(space.cell.cellId))
  equal(proof.scanCells.get(space.cell.cellId)?.length, 4)
  ok(renderCellPolygons(7296, selectedLayout, new Set([space.cell.cellId])).has(space.cell.cellId))
  equal(proof.scanPolygons.length, selection.polygons.length + 1)
})

test('only a selection inside one column goes without a mask', () => {
  const one = (layout, cellIds) => singleColumn(cropLayout(layout, new Set(cellIds)))
  // 大列 12 自上而下：右小列、左小列、大字、右小列、左小列。
  const layout = annotations(349).layout
  const [right, left, large, below] = layout.bands[1].items
  ok(one(layout, [large.cellId]))
  ok(one(layout, [right.cells[0].cellId, below.cells[5].cellId]))
  ok(!one(layout, [right.cells[0].cellId, left.cells[0].cellId]))
  ok(!one(layout, [large.cellId, below.cells[0].cellId]))
  ok(!one(layout, [right.cells[0].cellId, large.cellId]))
  const headings = annotations(312).layout
  ok(!one(headings, [headings.bands[0].items[0].cellId, headings.bands[1].items[1].cellId]))
})

test('a single-column crop can drop the padding around the selection', () => {
  const { ocr, layout } = annotations(314)
  const right = layout.bands[0].items[0]
  const { cellIds } = projectSelection(ocr, rangeFromCells(ocr, right.cells[5].cellId, right.cells[22].cellId))
  const selected = cropLayout(layout, cellIds)
  // 默认四周各留约十分之一格；传 0 后裁到选区本身。
  deepEqual(renderBounds(314, selected), { x: 1518, y: 1151, width: 116, height: 1697 })
  deepEqual(renderBounds(314, selected, 0), { x: 1528, y: 1160, width: 96, height: 1679 })
})
