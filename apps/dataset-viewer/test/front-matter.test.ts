import { deepEqual, equal, match, ok } from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'
import columnRules from '../src/renderer/column-rules.json' with { type: 'json' }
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

test('御製序 keeps its text grid without rules, including the signature page', () => {
  for (let page = 8; page <= 26; page++) {
    const html = render(page)
    match(html, /data-extended/)
    equal(html.includes('m-column-rules'), false, String(page))
  }
  for (const page of [28, 38, 86, 152, 191]) match(render(page), /class="m-column-rules"/)
  for (const page of [195, 200, 202]) equal(render(page).includes('m-column-rules'), false)
})

test('front matter rules cover the full grid without adding selectable columns', () => {
  for (const [page, columns] of [[30, 1], [36, 2], [52, 4], [86, 8], [152, 8], [174, 2]]) {
    const html = render(page)
    equal(html.match(/class="m-band"/g)?.length, columns, String(page))
    match(html, /M2 0V1 M4 0V1 M6 0V1 M8 0V1 M10 0V1 M12 0V1 M14 0V1/, String(page))
  }
  for (const [page, count] of [[190, 6], [191, 7], [201, 7], [243, 9]]) {
    equal(render(page).match(/M\d+ 0V1\b/g)?.length, count, String(page))
  }
})

test('rhyme rules follow the printed margins and gaps on individual rows', () => {
  const rows = (page: number) => render(page).match(/M\d+ \d+H\d+/g)
  deepEqual(rows(226), ['M1 2H19', 'M1 6H17', 'M1 10H19', 'M1 14H19'])
  deepEqual(rows(254), ['M0 2H13', 'M0 6H13', 'M0 10H13', 'M0 14H1', 'M2 14H13'])
  deepEqual(rows(258), ['M0 2H13', 'M0 6H13', 'M0 10H13', 'M1 14H13'])
  deepEqual(rows(268), ['M1 2H13', 'M0 6H13', 'M0 10H13', 'M0 14H13'])
  for (const page of [269, 271]) deepEqual(rows(page), ['M0 2H12', 'M0 6H13', 'M0 10H13', 'M0 14H13'])
  for (const page of [248, 260, 284, 292]) deepEqual(rows(page), ['M0 2H13', 'M0 6H13', 'M0 10H13', 'M0 14H13'])
  for (const page of [246, 288, 290]) deepEqual(rows(page), ['M1 2H13', 'M1 6H13', 'M1 10H13', 'M1 14H13'])
})

test('radical indexes rule all eight columns, including unoccupied ones, and stop before entries', () => {
  const expected = 'M2 0V1 M4 0V1 M6 0V1 M8 0V1 M10 0V1 M12 0V1 M14 0V1'
  let pages = 0
  for (const [start, end] of columnRules.radicalIndexes) {
    for (let page = start; page <= end; page++) {
      if (example(page).page_content?.kind === 'ruled_blank') continue
      const html = render(page)
      match(html, /class="m-column-rules" viewBox="0 0 16 1"/, String(page))
      equal(html.includes(expected), true, String(page))
      pages++
    }
    if (end >= 310) equal(render(end + 1).includes('m-column-rules'), false, String(end + 1))
  }
  equal(pages, 137)
  equal(render(311).match(/class="m-band"/g)?.length, 2)
  equal(render(1309).match(/class="m-band"/g)?.length, 1)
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
