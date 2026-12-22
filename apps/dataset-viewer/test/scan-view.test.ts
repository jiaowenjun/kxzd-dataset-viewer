import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { widePaneLimits } from '../src/ocr-paper.ts'
import { framePosition, heightLimitedWidth, pageScale, paneMaxWidth, restingPosition, type ScanZoom } from '../src/scan-zoom.ts'
import { applyPosition, readPosition, revealScroll, steppedZoom, ZOOM_MAX, ZOOM_MIN } from '../src/use-scan-view.ts'

const scan = { scrollWidth: 2000, clientWidth: 500, scrollHeight: 3000, clientHeight: 600, scrollLeft: 750, scrollTop: 600 }
const sheet = { scrollWidth: 1500, clientWidth: 500, scrollHeight: 1800, clientHeight: 300, scrollLeft: 0, scrollTop: 0 }
// 窄屏显示 OCR 时排版面板独占阅读区，整页适配会被高度卡住。
const narrow = { width: 391, height: 410 }
const leaf = { width: 1891, height: 3284 }
// 宽屏上两栏各 681 × 880：整页适配受高度限制，原图（第 1207 页）与渲染纸面都只有五百多像素宽，其余成了两侧留白。
const pane = { width: 681, height: 880 }
const page = { width: 1923, height: 3280 }

function close(actual: number, expected: number) {
  ok(actual === expected || Math.abs(actual - expected) < 1e-9, `${actual} ≠ ${expected}`)
}
// 宽而矮的窗口：整页适配受高度限制，按宽度适配则纵向溢出。
const wide = { width: 940, height: 620 }

test('both axes follow the relative scroll position across different page sizes', () => {
  const target = { ...sheet }
  applyPosition(target, readPosition(scan))
  equal(target.scrollLeft, 500)
  equal(target.scrollTop, 375)
  deepEqual(readPosition(target), readPosition(scan))
})

test('both ends are reachable and overscroll stays within the page', () => {
  const target = { ...scan }
  applyPosition(target, readPosition({ ...sheet, scrollLeft: 1005, scrollTop: -10 }))
  equal(target.scrollLeft, 1500)
  equal(target.scrollTop, 0)
  applyPosition(target, readPosition({ ...sheet, scrollLeft: 0, scrollTop: 1500 }))
  equal(target.scrollLeft, 0)
  equal(target.scrollTop, 2400)
})

test('an axis that fits remains centered on zoom without affecting the other axis', () => {
  const fit = { ...scan, scrollWidth: scan.clientWidth, scrollLeft: 0 }
  const target = { ...sheet }
  applyPosition(target, readPosition(fit))
  equal(target.scrollLeft, 500)
  equal(target.scrollTop, 375)
  applyPosition(fit, { x: 1, y: 0.5 })
  equal(fit.scrollLeft, 0)
  equal(fit.scrollTop, 1200)
})

test('revealing moves a target to the centre only where it is not fully inside the frame', () => {
  const frame = { left: 100, top: 200, right: 500, bottom: 500 }
  // 完整落在可视范围里：两个方向都不动。
  deepEqual(revealScroll({ left: 150, top: 250, right: 200, bottom: 260 }, frame), { x: 0, y: 0 })
  // 左侧探出：中心 (85) 移到面板中心 (300)，纵向不动。
  deepEqual(revealScroll({ left: 50, top: 250, right: 120, bottom: 260 }, frame), { x: -215, y: 0 })
  // 下缘露出一半也要移：中心 (505) 移到 350。
  deepEqual(revealScroll({ left: 150, top: 450, right: 200, bottom: 560 }, frame), { x: 0, y: 155 })
  deepEqual(revealScroll({ left: 520, top: 100, right: 560, bottom: 120 }, frame), { x: 240, y: -240 })
})

test('frame fit centers the two thick rules instead of the full scan, including unannotated pages', () => {
  for (const viewport of [{ width: 950, height: 800 }, { width: 320, height: 900 }]) {
    // Measured outer edges in the scans, independent of annotation availability.
    for (const [page, width, height, top, bottom] of [[312, 1891, 3284, 665, 2965], [313, 1918, 3279, 655, 2945]]) {
      const { scale } = pageScale(viewport, { width, height }, 'frame')
      const area = {
        ...scan, clientWidth: viewport.width, clientHeight: viewport.height,
        scrollWidth: width * scale, scrollHeight: height * scale,
      }
      applyPosition(area, framePosition(viewport, area.scrollWidth, page))
      const above = top * scale - area.scrollTop
      const below = viewport.height - (bottom * scale - area.scrollTop)
      ok(above > 0 && below > 0)
      ok(Math.abs((above + below) / viewport.height - 0.02) < 0.005)
      ok(Math.abs(above - below) < viewport.height * 0.02)
    }
  }
})

test('width fit fills the narrow OCR pane instead of shrinking to its height', () => {
  ok(pageScale(narrow, leaf, 1).scale < narrow.width / leaf.width)
  for (const zoom of [0.5, 1, 2]) {
    const { scale } = pageScale(narrow, leaf, zoom, 'width')
    ok(Math.abs(leaf.width * scale - narrow.width * zoom) < 1e-9)
    equal(leaf.height * scale > narrow.height, zoom >= 1)
  }
})

test('width fit leaves frame mode on the full-page basis', () => {
  deepEqual(pageScale(narrow, leaf, 'frame', 'width'), pageScale(narrow, leaf, 'frame'))
})

test('a page taller than its pane opens from the top while one that fits stays centered', () => {
  const { scale } = pageScale(narrow, leaf, 1, 'width')
  const paper = { width: leaf.width * scale, height: leaf.height * scale }
  const area = { ...scan, clientWidth: narrow.width, clientHeight: narrow.height, scrollWidth: paper.width, scrollHeight: paper.height }
  applyPosition(area, restingPosition(narrow, paper))
  equal(area.scrollLeft, 0)
  equal(area.scrollTop, 0)
  deepEqual(restingPosition(narrow, { width: paper.width, height: narrow.height }), { x: 0.5, y: 0.5 })
})

test('width fit can be chosen explicitly: the page spans the pane and opens from the top', () => {
  const { scale, zoom } = pageScale(wide, leaf, 'width')
  ok(Math.abs(leaf.width * scale - wide.width) < 1e-9)
  ok(leaf.height * scale > wide.height)
  ok(zoom > 2)
  deepEqual(restingPosition(wide, { width: leaf.width * scale, height: leaf.height * scale }), { x: 0.5, y: 0 })
  // 窄屏显示 OCR 时基准本来就是宽度：与 100% 同一个比例，不重复显示一个更大的百分数。
  deepEqual(pageScale(narrow, leaf, 'width', 'width'), pageScale(narrow, leaf, 1, 'width'))
})

test('actual size shows one image pixel per CSS pixel on any pane, on the full-page basis', () => {
  for (const [viewport, fit] of [[wide, 'contain'], [narrow, 'width']] as const) {
    const { scale, zoom } = pageScale(viewport, leaf, 'actual', fit)
    ok(Math.abs(scale - 1) < 1e-12)
    // 百分比仍相对整页适配：面板越小，实际尺寸对应的百分比越大，可能远超手动档位的上限。
    const whole = Math.min(viewport.width / leaf.width, viewport.height / leaf.height)
    ok(Math.abs(zoom * whole - 1) < 1e-9)
  }
  deepEqual(pageScale(narrow, leaf, 'actual', 'width'), pageScale(narrow, leaf, 'actual'))
})

test('zoom buttons move between fixed levels, taking the neighbouring one from any ratio in between', () => {
  equal(steppedZoom(1, 1), 1.1)
  equal(steppedZoom(1.1, -1), 1)
  // 旧滑块留下的任意比例与适配方式算出的比例都落到相邻档：按版框约 140%。
  equal(steppedZoom(1.35, -1), 1.25)
  equal(steppedZoom(1.35, 1), 1.5)
  const frame = pageScale(wide, leaf, 'frame').zoom
  equal(steppedZoom(frame, -1), 1.25)
  equal(steppedZoom(frame, 1), 1.5)
  // 离当前比例不足 5% 的档位跳过：实际尺寸在笔记本窗口下约 456%，不退到 450%。
  equal(steppedZoom(4.56, -1), 4)
  equal(steppedZoom(4.56, 1), 5)
  // 两端原样返回，按钮据此禁用；超出最高档的适配比例不能再放大，但仍能缩回最高档以下。
  equal(steppedZoom(ZOOM_MIN, -1), ZOOM_MIN)
  equal(steppedZoom(8.19, 1), 8.19)
  equal(steppedZoom(8.19, -1), 7)
})

test('a paper is only as wide as the pane height allows, however wide the pane is', () => {
  // 1923 × 880 / 3280：面板高 880 时整页适配受高度限制，纸面宽度与面板宽度无关。
  const fitted = 1923 * 880 / 3280
  close(heightLimitedWidth(880, page, 1), fitted)
  close(heightLimitedWidth(880, page, 1.1), 1.1 * fitted)
  close(heightLimitedWidth(880, page, 'frame'), 1.4 * fitted)
  equal(heightLimitedWidth(880, page, 'actual'), 1923)
  equal(heightLimitedWidth(880, page, 'width'), Infinity)
})

// 按定义正算：面板内容区宽 width 时各纸面两侧留白之和。按高度适配的纸面宽度固定（limit），按宽度适配的与面板等宽再乘缩放倍数；
// 纸面比面板宽时没有留白。
function sideRoom(width: number, papers: readonly number[], mode: ScanZoom) {
  const zoom = typeof mode === 'number' ? mode : 1
  return papers.reduce((sum, limit) => sum + Math.max(0, width - Math.min(zoom * width, limit)) / 2, 0)
}

test('panes stop widening where the papers between them leave exactly the allowed room', () => {
  // 纸面按高度适配时宽 520、500；只有原图留白时只计入一张。留白之和的额度是 54。
  const cases: [papers: number[], mode: ScanZoom, want: number][] = [
    [[520, 500], 1, 564],
    [[520], 1, 628],
    [[780, 750], 1.5, 819],
    [[728, 700], 'frame', 768],
    [[1923, 1891], 'actual', 1961],
    // 缩小到按宽度适配：纸面是面板的一半，留白只来自缩掉的一半，108 / (2 × (1 − 0.5))。
    [[520, 500], 0.5, 108],
    // 原图已按宽度适配、渲染纸面仍按高度适配：(108 + 450) / (1 + (1 − 0.9))。
    [[468, 450], 0.9, 558 / 1.1],
    // 按宽度缩放：纸面与面板等宽，永远不留白。
    [[Infinity, Infinity], 'width', Infinity],
  ]
  for (const [papers, mode, want] of cases) {
    const width = paneMaxWidth(papers, mode, 54)
    close(width, want)
    if (Number.isFinite(width)) {
      close(sideRoom(width, papers, mode), 54)
      ok(sideRoom(width + 1, papers, mode) > 54)
    }
  }
})

test('the pane cap brings a wide-screen gap down to the limit while both papers still fit', () => {
  // 间隙 = 栏间距 14 + 两侧面板内边距 16 × 2 + 留白之和；上限 100，留白之和最多 54。
  const fixed = 14 + 16 * 2
  const scan = heightLimitedWidth(pane.height, page, 1)
  const sheet = heightLimitedWidth(pane.height, leaf, 1)
  close(sideRoom(pane.width, [scan, sheet], 1) + fixed, 681 - (1923 * 880 / 3280 + 1891 * 880 / 3284) / 2 + fixed)
  const width = paneMaxWidth([scan, sheet], 1, 100 - fixed)
  close(width, 54 + (1923 * 880 / 3280 + 1891 * 880 / 3284) / 2)
  // 纸面仍按高度适配：收窄面板不改变纸面大小，两张纸面都还放得下。
  ok(scan <= width && sheet <= width)
  close(sideRoom(width, [scan, sheet], 1) + fixed, 100)
})

test('at 100% plain text matches the rendered sheet without moving the scan', () => {
  // 第 312 页在 1280 × 720 下，及原图与排版纸张宽高比不同的第 1207 页。
  for (const [height, image, sheetWidth, paneWidth] of [
    [640, leaf, 368.5261875761267, 422.5261875761267],
    [820, page, 472.1741778319123, 530.4620889159562],
  ] as const) {
    const text = widePaneLimits(height, image, 1, 54)
    const layout = widePaneLimits(height, image, 1, 54)
    close(text.paneMax, paneWidth)
    close(layout.paneMax, paneWidth)
    close(text.textMax!, sheetWidth)
  }
})

test('both OCR modes reserve the same pane width so switching leaves the scan in place', () => {
  for (const zoom of [0.5, 0.9, 1, 1.1, 'frame', 'width', 'actual'] as const) {
    const text = widePaneLimits(820, page, zoom, 54)
    const layout = widePaneLimits(820, page, zoom, 54)
    equal(text.paneMax, layout.paneMax)
  }
  equal(widePaneLimits(820, page, 0.9, 54).textMax, undefined)
  equal(widePaneLimits(820, page, 'width', 54).textMax, undefined)
})
