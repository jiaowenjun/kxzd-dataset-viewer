import { equal, ok } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { datasetRoot } from '../scripts/paths.ts'
import { ocrPaper } from '../src/ocr-paper.ts'
import { registerLayout } from '../src/renderer/register-layout.ts'
import { EMPTY_STROKES_PLACEHOLDER, parseRegisterLine } from '../src/renderer/register-line.ts'
import { framePosition } from '../src/scan-zoom.ts'

const reference = JSON.parse(readFileSync(join(datasetRoot, 'labels/annotations/kwyd-00312.json'), 'utf8'))
const [left, top, right, bottom] = reference.frame_annotation.bbox_xyxy
const grid = { cols: 16, rows: 24 }

function close(actual: number, expected: number) {
  ok(Math.abs(actual - expected) < 1e-6, `${actual} ≠ ${expected}`)
}

test('OCR uses the 312 thin rules at both height- and width-limited scales on every page', () => {
  for (const size of [{ width: 679, height: 878 }, { width: 176.5, height: 687 }]) {
    const scale = Math.min(size.width / reference.image.width, size.height / reference.image.height)
    for (const page of [312, 314, 349]) {
      const { paper, sheet } = ocrPaper(size, page, grid, null)!
      const frame = paper.frame!
      const edge = frame.gap + frame.thickness
      const width = (right - left) * scale
      const height = (bottom - top) * scale
      close(sheet.width, reference.image.width * scale)
      close(sheet.height, reference.image.height * scale)
      close(sheet.paddingLeft, page % 2 ? sheet.width - paper.width : 0)
      close(paper.unit * grid.cols + 2, width)
      close(paper.unitV * grid.rows + 2, height)
      close(sheet.paddingTop + paper.padding.top, top * scale)
      close(paper.width, width + paper.unit + edge)
      close(paper.minHeight, height + 2 * edge)
      equal(frame.register!.width, paper.unit)
      equal(paper.padding[page % 2 ? 'right' : 'left'], paper.unit)
      equal(paper.padding[page % 2 ? 'left' : 'right'], edge)
      ok(paper.width <= sheet.width && sheet.paddingTop + paper.minHeight <= sheet.height)
    }
  }
})

test('OCR scan sheet, frame and register all scale by the same zoom multiplier', () => {
  const size = { width: 679, height: 878 }
  const base = ocrPaper(size, 312, grid, null)!
  const zoomed = ocrPaper(size, 312, grid, null, 1.75)!
  close(zoomed.sheet.width, base.sheet.width * 1.75)
  close(zoomed.sheet.height, base.sheet.height * 1.75)
  close(zoomed.paper.width, base.paper.width * 1.75)
  close(zoomed.paper.minHeight, base.paper.minHeight * 1.75)
  close(zoomed.paper.frame!.thickness, base.paper.frame!.thickness * 1.75)
})

test('pages 336 and 2686 compress the strokes and leave the full leaf number above the bottom rule', () => {
  for (const [page, source, count, leafText, leafSquash] of [
    [336, '{子集上 丨部 五畫至十一畫 十三}', 6, '十三', 0.8],
    [2686, '{辰集中 木部 二十四畫至二十七畫 百二十六}', 9, '百二十六', 0.6],
  ] as const) {
    for (const zoom of [0.5, 1, 3, 'frame'] as const) {
      const { paper } = ocrPaper({ width: 679, height: 878 }, page, grid, parseRegisterLine(source), zoom)!
      const { unitV, frame: { register } } = paper
      const { top, height, ruleTop, rows } = registerLayout(register, unitV)
      const [juan, radical, strokes, leaf] = rows
      close(top, 1 + 6 * unitV)
      close(top + height, ruleTop)
      close(juan.pitch, unitV)
      close(radical.pitch, unitV)
      equal([...strokes.text].length, count)
      ok(strokes.pitch > 0 && strokes.pitch < unitV)
      ok(strokes.squash > 0 && strokes.squash < 1)
      equal(leaf.text, leafText)
      equal(leaf.squash, leafSquash)
      close(leaf.pitch, 0.7 * register.width * leafSquash)
      const strokesEnd = top + 7 * unitV + count * strokes.pitch
      const leafTop = ruleTop - [...leaf.text].length * leaf.pitch
      ok(leafTop - strokesEnd >= 0.5 * unitV, `page ${page}, zoom ${zoom}`)
    }
  }
})

test('short and missing strokes keep full cells and a group separator takes only its gap', () => {
  const layout = (page: number, source: string) => {
    const { paper } = ocrPaper({ width: 420, height: 900 }, page, grid, parseRegisterLine(source))!
    return { ...registerLayout(paper.frame.register, paper.unitV), unitV: paper.unitV, width: paper.frame.register.width }
  }
  for (const [page, text] of [[312, EMPTY_STROKES_PLACEHOLDER], [320, '二畫']] as const) {
    const { rows, unitV } = layout(page, page === 312 ? '{子集上 一部 一}' : '{子集上 一部 二畫 五}')
    equal(rows[2].text, text)
    close(rows[2].pitch, unitV)
    equal(rows[2].squash, 1)
  }
  const { height, rows, groupGap, width, unitV } = layout(326, '{子集上 一部 四畫 五畫 八}')
  const [, , strokes, leaf] = rows
  close(groupGap, 0.35 * width)
  close(leaf.pitch, 0.7 * width)
  close(7 * unitV + 4 * strokes.pitch + groupGap + 2 * strokes.pitch + leaf.pitch, height)
})

test('frame fit uses about 98% of the pane height for the outer rules even in narrow columns', () => {
  for (const size of [{ width: 900, height: 800 }, { width: 420, height: 900 }]) {
    for (const page of [312, 349]) {
      const { paper } = ocrPaper(size, page, grid, null, 'frame')!
      ok(Math.abs(paper.minHeight / size.height - 0.98) < 0.01)
    }
  }
})

test('when the frame fits but the sheet overflows, both the spine and outer rule remain visible', () => {
  const size = { width: 600, height: 820 }
  for (const page of [312, 349]) {
    const { paper, sheet } = ocrPaper(size, page, grid, null, 'frame')!
    ok(paper.width <= size.width && size.width < sheet.width)
    const { x } = framePosition(size, sheet.width, page)
    const left = sheet.paddingLeft - x * (sheet.width - size.width)
    ok(left >= 0 && left + paper.width <= size.width)
  }
})

test('width fit keeps the OCR sheet as wide as a stacked pane with the thin rules aligned', () => {
  const size = { width: 391, height: 410 }
  const scale = size.width / reference.image.width
  for (const page of [312, 314, 349]) {
    const { paper, sheet } = ocrPaper(size, page, grid, null, 1, 'width')!
    close(sheet.width, size.width)
    ok(sheet.height > size.height)
    close(paper.unit * grid.cols + 2, (right - left) * scale)
    close(paper.unitV * grid.rows + 2, (bottom - top) * scale)
    close(sheet.paddingTop + paper.padding.top, top * scale)
    ok(paper.width <= sheet.width)
  }
  close(ocrPaper(size, 312, grid, null, 0.5, 'width')!.sheet.width, size.width / 2)
})
