import { deepEqual, equal, match, ok } from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'
import { clearReaderSelection, CORRECTION_ID_PARAM, correctionsHref, matchingReaderRange, readerSelectionHref, readReaderSelection } from '../src/reader-selection.ts'

const server = await createServer({
  root: appRoot, configFile: false, cacheDir: join(generatedDataDir(), '.vite-corrections-test'),
  resolve: { alias: { '@': join(appRoot, 'src'), 'virtual:kxzd/toc-data': join(generatedDataDir(), 'toc-data.json') } },
  define: { 'import.meta.env.VITE_APP_VERSION': '"9.9.9"', 'import.meta.env.VITE_BUILD_DATE': '"2000-01-02"' },
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { CorrectionsPage, formatCorrectionDate, MarkedOriginal } = await server.ssrLoadModule('/src/corrections-page.tsx') as typeof import('../src/corrections-page.tsx')

test('the corrections page starts empty while loading records', () => {
  const html = renderToStaticMarkup(createElement(CorrectionsPage))
  ok(!html.includes('corrections-kicker'))
  match(html, /正在读取勘误记录/)
  match(html, /<strong>0<\/strong>条记录/)
  ok(!html.includes('class="correction-card"'))
  ok(!html.includes('赞同'))
  ok(!html.includes('不赞同'))
})

test('the top bar lists both site links and marks the corrections page as current', () => {
  const html = renderToStaticMarkup(createElement(CorrectionsPage))
  const nav = html.match(/<nav\b[^>]*aria-label="站点导航"[^>]*>(.*?)<\/nav>/s)?.[1]
  ok(nav)
  deepEqual([...nav.matchAll(/<a [^>]*>.*?<\/a>/g)].map(([link]) => link), [
    '<a class="site-nav__link" href="?">首页</a>',
    '<a class="site-nav__link" href="?view=corrections" aria-current="page">勘误</a>',
  ])
})

test('correction dates display UTC calendar dates for both date strings and API timestamps', () => {
  equal(formatCorrectionDate('2026-12-24'), '2026-12-24')
  equal(formatCorrectionDate('Thu, 24 Dec 2026 05:07:48 GMT'), '2026-12-24')
  equal(formatCorrectionDate('invalid'), '未知日期')
})

test('saved marked spans underline the matching UTF-16 range in the original', () => {
  const html = renderToStaticMarkup(createElement(MarkedOriginal, { text: '也物之極也易繫辭', spans: [[3, 4]] }))
  match(html, /也物之<u[^>]*>極<\/u>也易繫辭/)
})

test('a link to the reader preserves the exact occurrence and UTF-16 selection direction', () => {
  const text = '廣𠀀韻 廣𠀀韻'
  const target = { page: 312, range: { start: 5, end: 9, direction: 'backward' as const }, selectedText: '廣𠀀韻' }
  const params = new URLSearchParams(readerSelectionHref(target))
  const selection = readReaderSelection(params)
  deepEqual(selection, target)
  ok(selection)
  deepEqual(matchingReaderRange(text, selection), target.range)
  equal(matchingReaderRange('廣𠀀韻 廣音韻', selection), null)
  params.set('selectionEnd', '8')
  equal(readReaderSelection(params), null)
  clearReaderSelection(params)
  equal(params.toString(), 'page=312')
})

test('a return link preserves the correction ID until the reader selection is cleared', () => {
  const record = {
    id: 'correction-1',
    page: 312,
    range: { start: 18, end: 19, direction: 'forward' as const },
    selectedText: '一',
  }
  const params = new URLSearchParams(readerSelectionHref(record, record.id))
  const returnId = params.get(CORRECTION_ID_PARAM)
  equal(returnId, record.id)
  const detailParams = new URLSearchParams(correctionsHref(returnId ?? undefined))
  equal(detailParams.get('view'), 'corrections')
  equal(detailParams.get(CORRECTION_ID_PARAM), record.id)
  clearReaderSelection(params)
  equal(params.toString(), 'page=312')
})
