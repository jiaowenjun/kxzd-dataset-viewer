import { deepEqual, equal, match, ok } from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'
import { parseAnnotations } from '../src/page-document.ts'
import { annotations, example } from './examples.ts'

const server = await createServer({
  root: appRoot, configFile: false, cacheDir: join(generatedDataDir(), '.vite-front-test'),
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { MatrixPage } = await server.ssrLoadModule('/src/renderer/MatrixPage.tsx') as typeof import('../src/renderer/MatrixPage.tsx')

function render(page: number) {
  const { layout } = annotations(page)
  ok(layout)
  return renderToStaticMarkup(createElement(MatrixPage, {
    layout, page, selected: new Set<string>(), layers: [], viewport: { width: 600, height: 900 }, zoom: 1, fit: 'contain',
  }))
}

test('the front matter uses its own grid, including fractional positions and half-height notes', () => {
  deepEqual(annotations(8).layout?.grid, { cols: 8, rows: 24, largeRows: 3 })
  match(render(26), /--guji-unit\) \* 0\.0[23]/)
  match(render(88), /data-half="true"/)
  equal(annotations(32).layout?.register?.leaf, '一')
  equal(annotations(312).layout?.grid, undefined)
})

test('seam anchors and source polygons are independent of OCR spans', () => {
  let count = 0
  for (const page of [191, 192, 193, 194, 195, 196, 197, 198, 199, 200, 283, 284]) {
    const doc = example(page)
    const { layout, shapes, ocr } = parseAnnotations(doc, page)
    ok(layout?.seams && ocr)
    equal(shapes.seam.length, layout.seams.length)
    count += layout.seams.length
    equal(ocr.count, doc.glyphs.length)
    if (page >= 193 && page <= 200) ok(layout.seams.every(item => item.y === 3.5))
  }
  equal(count, 37)
  deepEqual(annotations(195).layout?.seams?.map(s => [s.text, s.x]), [['開', 20], ['口', 8]])
  match(render(200), /class="m-seam"[^>]*>韻</)
  equal(render(284).match(/class="m-seam"/g)?.length, 6)
})

test('rhyme charts render the palm, raised marks, printed rules and all three compositions', () => {
  const palm = render(202)
  match(palm, /viewBox="0 0 8 16"/)
  for (const glyph of ['上', '去', '平', '入']) match(palm, new RegExp('dy-finger"[^>]*>' + glyph + '<'))
  match(render(195), /data-composition="diagonal-rl"/)
  match(render(244), /data-composition="two-columns"/)
  match(render(245), /dy-head/)
  match(render(293), /data-rhyme="end"/)
  let horizontal = false
  for (let page = 245; page <= 292 && !horizontal; page++) {
    if (example(page).glyphs.some(g => g.composition === 'horizontal-rl')) {
      match(render(page), /data-composition="horizontal-rl"/)
      horizontal = true
    }
  }
  ok(horizontal)
})
