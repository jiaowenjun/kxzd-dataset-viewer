import { match, doesNotMatch, equal } from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'
import { annotations } from './examples.ts'

const server = await createServer({
  root: appRoot, configFile: false, cacheDir: join(generatedDataDir(), '.vite-proofread-test'),
  resolve: { alias: { '@': join(appRoot, 'src'), 'virtual:kxzd/toc-data': join(generatedDataDir(), 'toc-data.json') } },
  define: { 'import.meta.env.VITE_APP_VERSION': '"9.9.9"', 'import.meta.env.VITE_BUILD_DATE': '"2000-01-02"' },
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { ProofreadDialog } = await server.ssrLoadModule('/src/proofread-dialog.tsx') as typeof import('../src/proofread-dialog.tsx')

test('desktop proofread uses the same selectable-cell submission interface as web', t => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __KXZD_DESKTOP__: true } })
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const data = annotations(312)
  const range = { start: 64, end: 66, direction: 'forward' as const }
  const html = renderToStaticMarkup(createElement(ProofreadDialog, {
    scan: createRef<HTMLElement>(), data, missingCoordinates: false, range,
    directory: { pages: [312], lookup: async () => ({ page: 312, image: null, width: 1, height: 1, sha256: null }) },
    place: { volume: '子集上', radical: '一部' }, cssFonts: true, onClose() {},
  }))
  match(html, /aria-label="原图裁片"/)
  match(html, /aria-label="渲染图裁片"/)
  match(html, /子集上·一部·一/)
  equal(html.match(/aria-pressed="false"/g)?.length, 4)
  match(html, /class="proof-controls"/)
  doesNotMatch(html, /aria-label="错误类别"/)
})

const { SelectionCrops } = await server.ssrLoadModule('/src/selection-crops.tsx') as typeof import('../src/selection-crops.tsx')
const data = annotations(312)
const sample = {
  pageId: 'kwyd-00312',
  range: { start: 64, end: 66, direction: 'backward' as const },
  reader: { data, scan: createRef<HTMLElement>(), cssFonts: true, location: { volume: '子集上', radical: '一部', headword: '一' } },
  markedCellIds: ['cell-p0312-b4-l0-run-0-g1', 'outside-selection'],
}

test('original-only crops omit the rendered page, captions and hidden title column', () => {
  const html = renderToStaticMarkup(createElement(SelectionCrops, { ...sample, mode: 'original', showTitle: false }))
  match(html, /<canvas/)
  doesNotMatch(html, /<aside|<figcaption|data-cell-id=|渲染图裁片/)
  equal(html.match(/data-marked="true"/g)?.length, 1)
})

test('rendered-only crops retain a marked glyph even without scan coordinates', () => {
  const cells = new Map(data.ocr!.cells)
  for (const [key, cell] of cells) cells.set(key, { ...cell, points: null })
  const reader = { ...sample.reader, data: { ...data, ocr: { ...data.ocr!, cells } } }
  const html = renderToStaticMarkup(createElement(SelectionCrops, { ...sample, reader, mode: 'rendered' }))
  doesNotMatch(html, /<canvas|原图裁片/)
  match(html, /子集上·一部·一/)
  match(html, />廣</)
  match(html, />韻</)
  equal(html.match(/data-marked="true"/g)?.length, 1)
})

test('a resolved comparison themes the changed cell on both renderings and keeps the submitter mark on the scan', () => {
  // 修复前渲染用 original 替换当前排版的文本，修复后渲染就是该页当前标注。
  const html = renderToStaticMarkup(createElement(SelectionCrops, {
    ...sample, showCaptions: true, expectedText: '廣韻', originalText: '廣音',
  }))
  match(html, /原图裁片.*修复前渲染裁片.*修复后渲染裁片/)
  match(html, />音<.*>韻</)
  // 变了的字格（g1：音→韻）两张渲染裁片都描主题色；提交者标的也是 g1，浅红只留在原图裁片上。
  equal(html.match(/data-diff="true"/g)?.length, 2)
  equal(html.match(/data-marked="true"/g)?.length, 1)
  doesNotMatch(html, /role="button"/)
})

test('a stale submitter mark stays light red on the before rendering only', () => {
  const html = renderToStaticMarkup(createElement(SelectionCrops, {
    ...sample, markedCellIds: ['cell-p0312-b4-l0-run-0-g0'],
    showCaptions: true, expectedText: '廣韻', originalText: '廣音',
  }))
  // g0（廣）没变：原图与修复前保留浅红、修复后不描；g1（音→韻）两张渲染裁片都描主题色。
  equal(html.match(/data-marked="true"/g)?.length, 2)
  equal(html.match(/data-diff="true"/g)?.length, 2)
})

test('a mismatched page, invalid range or stale text never displays another selection', () => {
  for (const props of [{ pageId: 'kwyd-00313' }, { pageId: '312' }, { range: { start: -1, end: 66 } },
    { range: { start: 64, end: 64 } }, { range: { start: 64, end: 9999 } }, { expectedText: '廣音' }]) {
    const html = renderToStaticMarkup(createElement(SelectionCrops, { ...sample, ...props }))
    match(html, /无法还原选区/)
    doesNotMatch(html, /<canvas|data-cell-id=/)
  }
})

test('original-only crops use the scan coordinates when no typesetting layout is available', () => {
  const reader = { ...sample.reader, data: { ...data, layout: null } }
  const html = renderToStaticMarkup(createElement(SelectionCrops, { ...sample, reader, mode: 'original' }))
  match(html, /<canvas/)
  equal(html.match(/data-marked="true"/g)?.length, 1)
  doesNotMatch(html, /data-cell-id=/)
})
