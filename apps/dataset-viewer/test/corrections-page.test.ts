import { deepEqual, doesNotMatch, equal, match, ok } from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'
import type { CorrectionRecord } from '../src/corrections-page.ts'
import { clearReaderSelection, CORRECTION_ID_PARAM, correctionsHref, defaultCorrectionOrder, matchingReaderRange, readerSelectionHref, readCorrectionFilters, readReaderSelection } from '../src/reader-selection.ts'

const server = await createServer({
  root: appRoot, configFile: false, cacheDir: join(generatedDataDir(), '.vite-corrections-test'),
  resolve: { alias: { '@': join(appRoot, 'src'), 'virtual:kxzd/toc-data': join(generatedDataDir(), 'toc-data.json') } },
  define: { 'import.meta.env.VITE_APP_VERSION': '"9.9.9"', 'import.meta.env.VITE_BUILD_DATE': '"2000-01-02"' },
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { CorrectionsPage, correctionLastModifiedAt, diffCorrectionMarks, formatCorrectionDate, MarkedOriginal, visibleCorrections } = await server.ssrLoadModule('/src/corrections-page.tsx') as typeof import('../src/corrections-page.tsx')

const day = (date: number) => new Date(Date.UTC(2026, 11, date)).toUTCString()
const record = (id: string, patch: Partial<CorrectionRecord> = {}): CorrectionRecord => ({
  id: `correction-${id}`, pageId: 'kwyd-00312', page: 312,
  range: { start: 0, end: 2, direction: 'forward' }, selectedText: '一二', markedCellIds: [], markedSpans: [],
  location: { volume: '子集上', radical: '一部', headword: '一' }, original: '一二', status: 'unresolved',
  submittedAt: day(26), ...patch,
})

test('the corrections page starts empty while loading records', () => {
  const html = renderToStaticMarkup(createElement(CorrectionsPage))
  ok(!html.includes('corrections-kicker'))
  doesNotMatch(html, /<h1>/)
  match(html, /正在读取勘误记录/)
  match(html, /全部<span class="corrections-tab__count">0<\/span>/)
  ok(!html.includes('correction-card'))
  ok(!html.includes('赞同'))
  ok(!html.includes('不赞同'))
})

test('the list leads with the suspect text, pages ascending, and the status tabs carry the counts', () => {
  const older = record('aaaa1111', { original: '也物之極也易繫辭', markedSpans: [[3, 4]], submittedAt: day(24) })
  const newer = record('bbbb2222', { original: '不如識一丁', page: 315, pageId: 'kwyd-00315',
    location: { volume: '子集上', radical: '一部', headword: '丁' } })
  const rejected = record('cccc3333', { original: '三古文', status: 'rejected', page: 317, pageId: 'kwyd-00317' })
  const confirmed = record('dddd4444', { original: '古文个', status: 'resolved', selectedText: '古文𠀃',
    submittedAt: day(25), resolvedAt: day(26) })
  const html = renderToStaticMarkup(createElement(CorrectionsPage, { records: [older, newer, rejected, confirmed] }))
  match(html, /全部<span class="corrections-tab__count">4<\/span>/)
  // 三个状态标签文字前带图标（与行内徽标同款），「全部」不带。
  match(html, /corrections-tab" href="[^"]*status=unresolved"><svg[^>]*>.*?<\/svg>待修<span class="corrections-tab__count">2<\/span>/s)
  match(html, /已修<span class="corrections-tab__count">1<\/span>/)
  match(html, /驳回<span class="corrections-tab__count">1<\/span>/)
  ok(!/corrections-tab" aria-current[^>]*><svg/.test(html))
  // 按页码升序排列；同页同起点的两条再按 ID 稳定排序。
  const at = (text: string) => html.indexOf(text)
  ok(at('也物之') < at('古文<u'))
  ok(at('古文<u') < at('不如識一丁'))
  ok(at('不如識一丁') < at('三古文'))
  match(html, /<u class="correction-marked">極<\/u>/)
  // 已修订的记录换行两行展示：修复前原文在上，修订后的当前页文本在下，行首各带「修订前/修订后」小字；替换的字两行都标主题色。已驳回的没有第二行。
  match(html, /修订前<\/span>古文<u[^>]*correction-diff[^>]*>个<\/u><br\/><span[^>]*correction-row__revised[^>]*><span[^>]*correction-row__side">修订后<\/span>古文<u[^>]*correction-diff[^>]*>𠀃/)
  ok(!/correction-row__revised[^>]*>[^<]*三古文/.test(html))
  match(html, /<span>315 页<\/span>/)
  // 字头定位不在列表行里显示（详情弹窗里仍有）。
  ok(!html.includes('一部'))
  // 列表行的状态标记只留图标，title 兜底说明。
  match(html, /correction-status--resolved"[^>]*title="已修"[^>]*><svg/)
  ok(!/correction-status--open"><svg[^>]*><\/svg>待修/.test(html))
  match(html, />2026-12-26</)
  doesNotMatch(html, /2026-12-25/)
  // 排序：一个按钮组（同阅读页的「线框」分裂按钮）。左段带方向箭头、点一下翻转方向，竖线分隔，右段只有箭头、点开菜单选字段。
  match(html, /<div[^>]*role="group"[^>]*aria-label="排序"/)
  match(html, /data-slot="button-group-separator"/)
  const sortControl = (markup: string) => {
    const group = markup.slice(markup.indexOf('aria-label="排序"'), markup.indexOf('corrections-tabs'))
    const buttons = [...group.matchAll(/<button([^>]*)>(.*?)<\/button>/gs)]
    const text = (inner: string) => inner.replace(/<svg.*?<\/svg>/gs, '').replace(/<!-- -->/g, '')
    return {
      field: text(buttons[0]?.[2] ?? ''),
      direction: buttons[0]?.[1].match(/aria-label="[^"]*"/)?.[0],
      chevronOnly: /aria-haspopup="menu"/.test(buttons[1]?.[1] ?? '') && text(buttons[1]?.[2] ?? '') === '',
    }
  }
  deepEqual(sortControl(html), { field: '页码', direction: 'aria-label="按页码升序排列，点击改为降序"', chevronOnly: true })
  const byTime = renderToStaticMarkup(createElement(CorrectionsPage, { records: [older, newer, rejected, confirmed],
    initialFilters: { status: 'all', q: '', sort: 'time', order: 'desc' } }))
  const atTime = (text: string) => byTime.indexOf(text)
  // 按最后修改时间：最新在前；同一时刻再按页码。
  ok(atTime('古文<u') < atTime('不如識一丁'))
  ok(atTime('不如識一丁') < atTime('三古文'))
  ok(atTime('古文<u') < atTime('也物之'))
  deepEqual(sortControl(byTime), { field: '日期', direction: 'aria-label="按日期降序排列，点击改为升序"', chevronOnly: true })
  // 页码降序是默认方向的整体翻转；同一页的仍按读序。
  const byPageDesc = renderToStaticMarkup(createElement(CorrectionsPage, { records: [older, newer, rejected, confirmed],
    initialFilters: { status: 'all', q: '', sort: 'page', order: 'desc' } }))
  const atDesc = (text: string) => byPageDesc.indexOf(text)
  ok(atDesc('三古文') < atDesc('不如識一丁'))
  ok(atDesc('不如識一丁') < atDesc('也物之'))
  ok(atDesc('也物之') < atDesc('古文<u'))
  deepEqual(sortControl(byPageDesc), { field: '页码', direction: 'aria-label="按页码降序排列，点击改为升序"', chevronOnly: true })
})

test('records are filtered by status and searched by text, page or location', () => {
  const a = record('aaaa1111', { original: '也物之極也易繫辭' })
  const b = record('bbbb2222', { original: '不如識一丁', page: 315, pageId: 'kwyd-00315',
    location: { volume: '子集上', radical: '一部', headword: '丁' } })
  const c = record('cccc3333', { original: '三\n古文\n弎', status: 'rejected', page: 317, pageId: 'kwyd-00317' })
  type Filters = { status?: 'all' | 'unresolved' | 'resolved' | 'rejected'; q?: string; sort?: 'page' | 'time'; order?: 'asc' | 'desc' }
  const ids = (records: readonly CorrectionRecord[], { sort = 'page', ...filters }: Filters = {}) =>
    visibleCorrections(records, { status: 'all', q: '', sort, order: defaultCorrectionOrder(sort), ...filters }).map(item => item.id)
  deepEqual(ids([c, a, b], { status: 'all', q: '' }), [a.id, b.id, c.id])
  deepEqual(ids([a, b, c], { status: 'rejected', q: '' }), [c.id])
  deepEqual(ids([a, b, c], { status: 'unresolved', q: '' }), [a.id, b.id])
  deepEqual(ids([a, b, c], { status: 'all', q: '317' }), [c.id])
  deepEqual(ids([a, b, c], { status: 'all', q: ' 丁 ' }), [b.id])
  // 原文里的换行来自版面，搜索时忽略。
  deepEqual(ids([a, b, c], { status: 'all', q: '文弎' }), [c.id])
  deepEqual(ids([a, b, c], { status: 'all', q: '不存在' }), [])
  // 页码默认升序、提交时间默认降序（最新在前）；降序只翻转主键，同页或同一时刻的仍按读序。
  const late = record('eeee5555', { page: 313, pageId: 'kwyd-00313', submittedAt: day(27) })
  deepEqual(ids([a, b, c, late], { sort: 'time' }), [late.id, a.id, b.id, c.id])
  deepEqual(ids([a, b, c, late], { sort: 'page' }), [a.id, late.id, b.id, c.id])
  deepEqual(ids([a, b, c, late], { sort: 'page', order: 'desc' }), [c.id, b.id, late.id, a.id])
  deepEqual(ids([a, b, c, late], { sort: 'time', order: 'asc' }), [a.id, b.id, c.id, late.id])
})

test('the top bar lists all site links and marks the corrections page as current', () => {
  const html = renderToStaticMarkup(createElement(CorrectionsPage))
  const nav = html.match(/<nav\b[^>]*aria-label="站点导航"[^>]*>(.*?)<\/nav>/s)?.[1]
  ok(nav)
  deepEqual([...nav.matchAll(/<a [^>]*>.*?<\/a>/g)].map(([link]) => link), [
    '<a class="site-nav__link" href="?">首页</a>',
    '<a class="site-nav__link" href="?view=corrections" aria-current="page">勘误</a>',
    '<a class="site-nav__link" href="?view=pua">生僻字</a>',
  ])
})

test('correction dates display UTC calendar dates for both date strings and API timestamps', () => {
  equal(formatCorrectionDate('2026-12-24'), '2026-12-24')
  equal(formatCorrectionDate('Thu, 24 Dec 2026 05:07:48 GMT'), '2026-12-24')
  equal(formatCorrectionDate('invalid'), '未知日期')
})

test('correction rows and date sorting use the last modified date', () => {
  const submitted = day(24)
  const resolved = day(26)
  equal(correctionLastModifiedAt({ submittedAt: submitted }), submitted)
  equal(correctionLastModifiedAt({ submittedAt: submitted, resolvedAt: resolved }), resolved)
  const resolvedRecord = record('resolved-date', { submittedAt: submitted, resolvedAt: resolved, status: 'resolved' })
  const newerSubmission = record('new-submission', { submittedAt: day(25) })
  deepEqual(visibleCorrections([resolvedRecord, newerSubmission], { status: 'all', q: '', sort: 'time', order: 'desc' })
    .map(item => item.id), [resolvedRecord.id, newerSubmission.id])
})

test('saved marked spans underline the matching UTF-16 range in the original', () => {
  const html = renderToStaticMarkup(createElement(MarkedOriginal, { text: '也物之極也易繫辭', spans: [[3, 4]] }))
  match(html, /也物之<u[^>]*>極<\/u>也易繫辭/)
})

test('resolved rows mark real changes in the accent color and keep stale submitter marks upstairs', () => {
  const html = renderToStaticMarkup(createElement(CorrectionsPage, { records: [record('eeee5555', {
    original: '篇韻作𥂇字彙作𥂇', selectedText: '篇韻作字彙作𥂇', status: 'resolved', markedSpans: [[8, 10]],
  })] }))
  // 重复字对齐到最早的出现：第 4 字真改了（上行主题色波浪线），第 8 字提交者标了但没改（上行保留浅红波浪线）。
  match(html, /修订前<\/span>篇韻作<u[^>]*correction-diff[^>]*>𥂇<\/u>字彙作<u[^>]*correction-marked[^>]*>𥂇<\/u><br\/>/)
  // 第二行全部配上，不带任何标记。
  match(html, /<span[^>]*correction-row__revised[^>]*><span[^>]*correction-row__side">修订后<\/span>篇韻作字彙作𥂇<\/span>/)
})

test('diffCorrectionMarks aligns repeated characters to the earliest change', () => {
  deepEqual(diffCorrectionMarks('篇韻作𥂇字彙作𥂇', '篇韻作字彙作𥂇', [[8, 10]]), {
    original: [{ start: 3, end: 5, kind: 'diff' }, { start: 8, end: 10, kind: 'marked' }],
    revised: [],
  })
  // 修订行补出的字只在下行标记，原行不动。
  deepEqual(diffCorrectionMarks('一人', '一个二人', []), {
    original: [],
    revised: [{ start: 1, end: 3, kind: 'diff' }],
  })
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

test('filters live in the URL and survive opening a record', () => {
  equal(correctionsHref('correction-1', { status: 'rejected', q: ' 極 ', sort: 'page', order: 'asc' }),
    '?view=corrections&status=rejected&q=%E6%A5%B5&correction=correction-1')
  // 默认的筛选条件（全部、空搜索、按页码、各排序的默认方向）不写进链接。
  equal(correctionsHref(undefined, { status: 'all', q: '  ', sort: 'page', order: 'asc' }), '?view=corrections')
  equal(correctionsHref(undefined, { status: 'all', q: '  ', sort: 'time', order: 'desc' }), '?view=corrections&sort=time')
  // 非默认方向才写入 order。
  equal(correctionsHref(undefined, { status: 'all', q: '  ', sort: 'page', order: 'desc' }), '?view=corrections&order=desc')
  equal(correctionsHref(undefined, { status: 'all', q: '  ', sort: 'time', order: 'asc' }), '?view=corrections&sort=time&order=asc')
  deepEqual(readCorrectionFilters(new URLSearchParams('status=nonsense&q=%E6%A5%B5&sort=other')),
    { status: 'all', q: '極', sort: 'page', order: 'asc' })
  deepEqual(readCorrectionFilters(new URLSearchParams('status=resolved&sort=time')),
    { status: 'resolved', q: '', sort: 'time', order: 'desc' })
  deepEqual(readCorrectionFilters(new URLSearchParams('sort=time&order=asc')),
    { status: 'all', q: '', sort: 'time', order: 'asc' })
  deepEqual(readCorrectionFilters(new URLSearchParams('order=desc')),
    { status: 'all', q: '', sort: 'page', order: 'desc' })
})
