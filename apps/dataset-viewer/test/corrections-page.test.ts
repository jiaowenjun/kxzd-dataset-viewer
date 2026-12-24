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
  resolve: { alias: { '@': join(appRoot, 'src') } },
  define: { 'import.meta.env.VITE_APP_VERSION': '"9.9.9"', 'import.meta.env.VITE_BUILD_DATE': '"2000-01-02"' },
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { CorrectionsPage, DEMO_CORRECTIONS } = await server.ssrLoadModule('/src/corrections-page.tsx') as typeof import('../src/corrections-page.tsx')

test('the corrections page renders demo records and administrator statuses', () => {
  const html = renderToStaticMarkup(createElement(CorrectionsPage))
  equal(DEMO_CORRECTIONS.length, 3)
  match(html, /<h1[^>]*>勘误记录<\/h1>/)
  match(html, /正在读取勘误记录/)
  equal((html.match(/class="correction-card"/g) ?? []).length, DEMO_CORRECTIONS.length)
  match(html, /已解决/)
  match(html, /未解决/)
  match(html, /已否决/)
  ok(!html.includes('赞同'))
  ok(!html.includes('不赞同'))
})

test('the demo records contain the data needed by the proofread-style panel', () => {
  const resolved = DEMO_CORRECTIONS.find(record => record.status === 'resolved')
  ok(resolved)
  ok(resolved.resolvedAt)
  equal(resolved.pageId, 'kwyd-00312')
  deepEqual(resolved.range, { start: 18, end: 19, direction: 'forward' })
  equal(resolved.selectedText, '一')
  equal(resolved.original, resolved.selectedText)
  equal(resolved.corrected, '壹')
  equal(resolved.category, 'glyph')
  ok(DEMO_CORRECTIONS.every(record => !Object.hasOwn(record, 'summary') && !Object.hasOwn(record, 'detail')))
  const html = renderToStaticMarkup(createElement(CorrectionsPage))
  match(html, /href="\?"/) // 首页导航由 home-page.test.ts 覆盖，这里确认详情页提供返回入口。
  match(html, /class="corrections-notice /)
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

test('a return link reopens the same correction and is cleared with the reader selection', () => {
  const record = DEMO_CORRECTIONS.find(record => record.status === 'resolved')
  ok(record)
  const params = new URLSearchParams(readerSelectionHref(record, record.id))
  const returnId = params.get(CORRECTION_ID_PARAM)
  equal(returnId, record.id)
  const detailParams = new URLSearchParams(correctionsHref(returnId ?? undefined))
  equal(detailParams.get('view'), 'corrections')
  equal(detailParams.get(CORRECTION_ID_PARAM), record.id)
  const html = renderToStaticMarkup(createElement(CorrectionsPage, { initialRecordId: returnId ?? undefined }))
  const dialog = html.match(/<dialog\b[\s\S]*?<\/dialog>/)?.[0]
  ok(dialog)
  match(dialog, /已解决/)
  match(dialog, /查看页面/)
  clearReaderSelection(params)
  equal(params.toString(), 'page=312')
})

test('the three screenshot examples are page 312 ranges with distinct categories', () => {
  equal(DEMO_CORRECTIONS.length, 3)
  deepEqual(DEMO_CORRECTIONS.map(record => record.pageId), ['kwyd-00312', 'kwyd-00312', 'kwyd-00312'])
  deepEqual(DEMO_CORRECTIONS.map(record => record.page), [312, 312, 312])
  deepEqual(new Set(DEMO_CORRECTIONS.map(record => record.category)), new Set(['title', 'glyph', 'space']))
  for (const record of DEMO_CORRECTIONS) {
    ok(Number.isInteger(record.range.start))
    ok(Number.isInteger(record.range.end))
    ok(record.range.start < record.range.end)
    ok(record.range.direction)
    ok(record.selectedText.length > 0)
    ok(record.location.volume && record.location.radical && record.location.headword)
  }
})
