import { deepEqual, doesNotMatch, equal, match, ok } from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'
import type { PuaFilters, PuaOccurrence } from '../src/pua-query.ts'
import { annotations } from './examples.ts'

const server = await createServer({
  root: appRoot, configFile: false, cacheDir: join(generatedDataDir(), '.vite-pua-test'),
  resolve: { alias: { '@': join(appRoot, 'src'), 'virtual:kxzd/toc-data': join(generatedDataDir(), 'toc-data.json') } },
  define: { 'import.meta.env.VITE_APP_VERSION': '"9.9.9"', 'import.meta.env.VITE_DATASET_VERSION': '"0.0.4"' },
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { PuaPage } = await server.ssrLoadModule('/src/pua-page.tsx') as typeof import('../src/pua-page.tsx')
const { DEFAULT_PUA_FILTERS, PUA_ID_PARAM, defaultPuaOrder, puaHref, puaReaderHref, readPuaFilters, readPuaReaderLink, visiblePuaOccurrences } =
  await server.ssrLoadModule('/src/pua-query.ts') as typeof import('../src/pua-query.ts')
const { setUiLocale } = await server.ssrLoadModule('/src/ui-locale.ts') as typeof import('../src/ui-locale.ts')
const { puaIndex } = await server.ssrLoadModule('/src/pua-data.ts') as typeof import('../src/pua-data.ts')
const { PuaCropFigures, PuaCrops } = await server.ssrLoadModule('/src/pua-crops.tsx') as typeof import('../src/pua-crops.tsx')

function renderPage(filters: PuaFilters, locale: 'hant' | 'hans' = 'hant') {
  setUiLocale(locale)
  return renderToStaticMarkup(createElement(PuaPage, { initialFilters: filters }))
}
const render = (locale: 'hant' | 'hans' = 'hant') =>
  renderPage({ ...DEFAULT_PUA_FILTERS }, locale)

function figures(id: string, patch: Partial<PuaOccurrence> = {}) {
  const record = puaIndex.records.find(item => item.glyph_id === id)
  if (!record) throw new Error(`missing test occurrence: ${id}`)
  const item = { ...record, ...patch }
  const data = annotations(item.page)
  const entry = { page: item.page, image: 'scan.jpg', width: data.width, height: data.height, sha256: data.sha256 }
  setUiLocale('hant')
  return renderToStaticMarkup(createElement(PuaCropFigures, { item, page: { data, entry } }))
}

const context = {
  before: '文乑\ue706', after: '音義俱', complete: true, crosses_page_boundary: false,
  source_pages: [348], with_target_marker: '文乑\ue706[U+E7B3]音義俱',
}
const record = (id: string, patch: Partial<PuaOccurrence> = {}): PuaOccurrence => ({
  codepoint: 'U+E7B3', codepoint_int: 0xe7b3, character: '\ue7b3', page: 348,
  page_id: 'kwyd-00348', collection: '子集', glyph_id: `p0348-${id}`, font_file: 'guji-wuyingdian-plane0.ttf',
  context, font: 'small', order: 0, ...patch,
})

test('one section per codepoint and one button per occurrence', () => {
  const html = renderPage({ ...DEFAULT_PUA_FILTERS })
  equal(html.match(/class="pua-group"/g)?.length, 191)
  equal(html.match(/class="pua-row"/g)?.length, 237)
  doesNotMatch(html, /p0062-|U\+E815|U\+20086|<dialog\b|<canvas\b/)
  equal(html.match(/class="pua-row__glyph"/g)?.length, 192)
  const shared = html.split('data-codepoint="U+E816"')[1].split('</section>')[0]
  equal(shared.match(/class="pua-row"/g)?.length, 2)
  equal(shared.match(/class="pua-row__glyph"/g)?.length, 2)
  const glyphStyles = [...shared.split('</header>')[0].matchAll(/class="pua-row__glyph" style="([^"]*)"/g)].map(match => match[1])
  equal(glyphStyles.length, 2)
  ok(glyphStyles.some(style => style.includes('GujiLarge') && !style.includes('GujiWuyingdian')))
  ok(glyphStyles.some(style => !style.includes('GujiLarge') && ['Plane0', 'Plane2', 'PlaneF'].every(plane => style.includes(`GujiWuyingdian${plane}`))))
  match(shared, /GujiWuyingdianPlane0.*766 頁.*GujiLarge.*2406 頁/s)
  doesNotMatch(shared, /1692 頁/)
})

test('large and small PUA rows use their own font families', () => {
  const html = renderPage({ ...DEFAULT_PUA_FILTERS })
  const row = (glyphId: string) => {
    const after = html.split(`data-glyph-id="${glyphId}"`)[1]
    if (!after) throw new Error(`missing row: ${glyphId}`)
    return after.split('</button>')[0]
  }
  const small = row('p0348-b5-l1-run-0-g15')
  const large = row('p2406-b6-l4-e0-g0')

  doesNotMatch(small, /GujiLarge/)
  match(small, /GujiWuyingdianPlane0.*GujiWuyingdianPlane2.*GujiWuyingdianPlaneF/s)
  doesNotMatch(large, /GujiWuyingdian/)
  match(large, /GujiLarge/)
})

test('the rare-character page keeps its navigation and locale switch', () => {
  const hant = render('hant')
  doesNotMatch(hant, /<header class="pua-heading"|<h1>|pua-stats|pua-breakdown|pua-note|pua-font-badge|pua-tabs/)

  const hans = render('hans')
  doesNotMatch(hans, /<header class="pua-heading"|<h1>|pua-stats|pua-breakdown|pua-note|pua-font-badge|pua-tabs/)
  match(hans, /766 页/)
  doesNotMatch(hans, /私用區碼位|種碼位|次出現|766 頁|第 766 页/)
  doesNotMatch(hant, /<dialog\b|<canvas\b/)
  const nav = hans.match(/<nav\b[^>]*aria-label="站点导航"[^>]*>(.*?)<\/nav>/s)?.[1]
  ok(nav)
  deepEqual([...nav.matchAll(/<a [^>]*>.*?<\/a>/g)].map(([link]) => link), [
    '<a class="site-nav__link" href="?">首页</a>',
    '<a class="site-nav__link" href="?view=corrections">勘误</a>',
    '<a class="site-nav__link" href="?view=pua" aria-current="page">生僻字</a>',
  ])
})

test('search restricts the list while keeping each occurrence as a row', () => {
  const searched = renderPage({ ...DEFAULT_PUA_FILTERS, q: 'e7b3' })
  equal((searched.match(/class="pua-row"/g) ?? []).length, 1)
  match(searched, /U\+E7B3/)
  match(searched, /音義俱/)

  // 人工确认 U+E815 对应扩展 B 的 𠂆，两个码位都不再列为私用字。
  const none = renderPage({ ...DEFAULT_PUA_FILTERS, q: 'U+E815' }, 'hans')
  equal((none.match(/class="pua-row"/g) ?? []).length, 0)
  equal((none.match(/class="pua-group"/g) ?? []).length, 0)
  match(none, /没有符合条件的记录。/)
  match(none, /清除筛选/)
})

test('sort controls show the active direction and reorder the grouped list', () => {
  const byPageDesc = renderPage({ ...DEFAULT_PUA_FILTERS, order: 'desc' })
  match(byPageDesc, /aria-label="按頁碼遞減排列，點選改為遞增"/)
  equal(byPageDesc.match(/data-codepoint="([^"]+)"/)?.[1], 'U+E7B1')

  const byCodepoint = renderPage({ ...DEFAULT_PUA_FILTERS, sort: 'codepoint' })
  match(byCodepoint, /aria-label="按碼位遞增排列，點選改為遞減"/)
  equal(byCodepoint.match(/data-codepoint="([^"]+)"/)?.[1], 'U+E701')
})

test('show one scan and one rendering per page', () => {
  const html = figures('p0348-b5-l1-run-0-g15')
  match(html, /<figcaption>原圖<\/figcaption>.*<figcaption>渲染圖<\/figcaption>/s)
  match(html, /data-cell-id="cell-p0348-b5-l1-run-0-g15"/)
  equal(html.match(/data-marked="true"/g)?.length, 2)
  doesNotMatch(html, /修訂前|修訂後|修復前|修復後/)
  const last = figures('p6974-b7-l4-run-0-g13')
  equal(last.match(/<figure\b/g)?.length, 2)
  equal(last.match(/data-marked="true"/g)?.length, 2)
  match(last, /data-page="6974"/)
  doesNotMatch(last, /data-page="697[56]"/)
})

test('page-local search and row show the same six neighbours as the crop', () => {
  const html = renderPage({ ...DEFAULT_PUA_FILTERS, q: '○按說文無' })
  match(html, /data-glyph-id="p6974-b7-l4-run-0-g13"/)
  match(html, /\u{F7535}○按說文無<mark[^>]+>\u{F7535}<\/mark><\/span>/u)
  const old = renderPage({ ...DEFAULT_PUA_FILTERS, q: '字鬯部' })
  doesNotMatch(old, /data-glyph-id="p6974-b7-l4-run-0-g13"/)
})

test('stale glyph shows an alert', () => {
  const html = figures('p0348-b5-l1-run-0-g15', { character: '甲' })
  match(html, /role="alert"/)
  doesNotMatch(html, /<canvas/)
})

test('crops start with a loading status before annotations arrive', () => {
  const item = puaIndex.records.find(record => record.glyph_id === 'p0348-b5-l1-run-0-g15')!
  setUiLocale('hant')
  const html = renderToStaticMarkup(createElement(PuaCrops, { item }))
  match(html, /role="status"[^>]*>正在載入對照圖…/)
  doesNotMatch(html, /<canvas/)
})

test('occurrences filter by page, codepoint and context, then sort stably', () => {
  const a = record('a', { order: 1 })
  const b = record('b', { codepoint: 'U+F1F64', codepoint_int: 0xf1f64, character: '\u{F1F64}', page: 2406,
    page_id: 'kwyd-02406', collection: '辰集', font: 'large', font_file: 'guji-large.ttf',
    context: { ...context, before: '有古文', after: '唐韻云', with_target_marker: '有古文[U+F1F64]唐韻云' } })
  const c = record('c', { codepoint: 'U+E7B4', codepoint_int: 0xe7b4, character: '\ue7b4', page: 6385,
    page_id: 'kwyd-06385', collection: '戌集', order: 2,
    context: { ...context, before: '字通按', after: '卽众之', with_target_marker: '字通按[U+E7B4]卽众之' } })
  const ids = (records: readonly PuaOccurrence[], filters: Parameters<typeof visiblePuaOccurrences>[1]) =>
    visiblePuaOccurrences(records, filters).map(item => item.glyph_id)
  const base = { q: '', sort: 'page' as const, order: 'asc' as const }
  deepEqual(ids([c, a, b], base), ['p0348-a', 'p0348-b', 'p0348-c'])
  deepEqual(ids([a, b, c], { ...base, q: 'u+e7b3' }), ['p0348-a'])
  deepEqual(ids([a, b, c], { ...base, q: '0xe7b4' }), ['p0348-c'])
  deepEqual(ids([a, b, c], { ...base, q: '6385' }), ['p0348-c'])
  deepEqual(ids([a, b, c], { ...base, q: '音義' }), ['p0348-a'])
  deepEqual(ids([a, b, c], { ...base, q: '大字' }), ['p0348-b'])
  deepEqual(ids([a, b, c], { ...base, q: '武英殿' }), ['p0348-a', 'p0348-c'])
  deepEqual(ids([a, b, c], { ...base, q: '辰集' }), ['p0348-b'])
  deepEqual(ids([a, b, c], { ...base, q: '不存在' }), [])
  // 页码降序只翻转主键；同一页仍按字格读序。
  deepEqual(ids([c, a, b], { ...base, order: 'desc' }), ['p0348-c', 'p0348-b', 'p0348-a'])
  const samePage = record('d', { order: 3 })
  deepEqual(ids([samePage, a], { ...base, order: 'desc' }), ['p0348-a', 'p0348-d'])
  deepEqual(ids([a, b, c], { ...base, sort: 'codepoint' }), ['p0348-a', 'p0348-c', 'p0348-b'])
  deepEqual(ids([a, b, c], { ...base, sort: 'codepoint', order: 'desc' }), ['p0348-b', 'p0348-c', 'p0348-a'])
})

test('filters live in the URL with defaults omitted', () => {
  equal(puaHref(), '?view=pua')
  equal(puaHref({ q: '  ', sort: 'page', order: 'asc' }), '?view=pua')
  equal(puaHref({ q: ' E7B3 ', sort: 'codepoint', order: 'desc' }),
    '?view=pua&sort=codepoint&order=desc&q=E7B3')
  equal(puaHref({ q: 'E7B3', sort: 'codepoint', order: 'desc' }, 'p0348-b5-l1-run-0-g15'),
    '?view=pua&sort=codepoint&order=desc&q=E7B3&pua=p0348-b5-l1-run-0-g15')
  equal(puaHref({ q: '', sort: 'codepoint', order: 'asc' }), '?view=pua&sort=codepoint')
  deepEqual(readPuaFilters(new URLSearchParams('font=nonsense&q=%E6%A5%B5&sort=other')),
    { q: '極', sort: 'page', order: 'asc' })
  deepEqual(readPuaFilters(new URLSearchParams('font=small&sort=codepoint&order=desc')),
    { q: '', sort: 'codepoint', order: 'desc' })
  deepEqual(readPuaFilters(new URLSearchParams('font=large&order=desc')),
    { q: '', sort: 'page', order: 'desc' })
  equal(defaultPuaOrder('page'), 'asc')
  equal(defaultPuaOrder('codepoint'), 'asc')
})

test('a rare-character detail links to the reader and returns to the same detail', () => {
  const glyphId = 'p0348-b5-l1-run-0-g15'
  const item = puaIndex.records.find(record => record.glyph_id === glyphId)!
  const reader = new URLSearchParams(puaReaderHref(item.page, item.glyph_id))
  equal(reader.get('page'), '348')
  equal(reader.get(PUA_ID_PARAM), glyphId)
  deepEqual(readPuaReaderLink(reader), { page: 348, occurrenceId: glyphId })

  // 只有标识、没有页码的地址不构成阅读页的返回入口。
  reader.delete('page')
  equal(readPuaReaderLink(reader), undefined)

  const detail = renderToStaticMarkup(createElement(PuaPage, {
    initialFilters: DEFAULT_PUA_FILTERS, initialOccurrenceId: glyphId,
  }))
  match(detail, /<dialog[^>]*aria-label="生僻字詳情"/)
  match(detail, /<header>.*第 348 頁.*<\/header>/s)
  match(detail, /href="\?page=348&amp;pua=p0348-b5-l1-run-0-g15"[^>]*>查看頁面/)
  const normal = renderToStaticMarkup(createElement(PuaPage, {
    initialFilters: DEFAULT_PUA_FILTERS,
  }))
  doesNotMatch(normal, /<dialog\b/)
})
