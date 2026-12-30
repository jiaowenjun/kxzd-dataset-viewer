import { deepEqual, equal, ok, throws } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { datasetRoot, generatedDataDir } from '../scripts/paths.ts'
import { readDataset } from '../scripts/dataset.ts'
import { compactText, currentHit, findText, findTextAll, highlight, hitLocation, neighborHits, searchBook, searchIndex, searchLeaves, searchSnippet, type SearchIndex } from '../src/search.ts'
import { projectSelection } from '../src/ocr-selection.ts'
import { tocPath, tocStarts } from '../src/toc.ts'
import { annotations } from './examples.ts'

const { leaves } = JSON.parse(readFileSync(join(generatedDataDir(), 'search-data.json'), 'utf8'))
const { toc } = JSON.parse(readFileSync(join(generatedDataDir(), 'toc-data.json'), 'utf8'))
const annotatedPages = readDataset(datasetRoot).pages.filter(page => !page.coverageStatus)
const annotationFile = new Map(annotatedPages.map(page => [page.page, page.annotationFile]))

// 两叶：第二叶的正文跨三列，中间夹着字格空位；𠀤 在扩展区，占两个 UTF-16 码元。
const docs = [
  { page: 312, transcription: '康熙字典\n 子集上\n  一部\n一古文弌唐韻韻會於悉切\n集韻正韻益悉切𠀤漪入聲說文惟初大始\n' },
  { page: 314, transcription: '丁古文𠆑唐韻當經切\n物必以金木爲丁附著之\n 也湯誥嗟爾萬方\n' },
  { page: 100, transcription: '  卷首\n天地之 性最貴者也\n' },
  { page: 500 },
]
const entries = searchLeaves(docs)
const all = new Set([100, 312, 314])
const book = searchIndex(entries, new Set())
const pages = (query: string, available = all, limit = 10) => searchBook(book, query, available, limit)

test('leaves are compacted, ordered by page and joined with separators between pages', () => {
  deepEqual(entries, [
    [100, '卷首天地之性最貴者也'],
    [312, '康熙字典子集上一部一古文弌唐韻韻會於悉切集韻正韻益悉切𠀤漪入聲說文惟初大始'],
    [314, '丁古文𠆑唐韻當經切物必以金木爲丁附著之也湯誥嗟爾萬方'],
  ])
  equal(compactText(' \n\u3000\t一\r\n'), '一')
  equal(book.starts.at(-1), book.text.indexOf('丁古文'))
  equal(book.text.split('\n').length, 4)
  throws(() => searchLeaves([{ page: 3, transcription: '一' }, { page: 3, transcription: '二' }]), /页码没有递增：第 3 页/)
  // 页码缺失的标注（如把整份标注原样传入）不能用，叶界会全错。
  throws(() => searchLeaves([{ transcription: '一' }]), /页码不是整数/)
  // 乱序的输入按页码排好。
  deepEqual(searchLeaves([{ page: 5, transcription: '乙' }, { page: 4, transcription: ' 甲\n' }]), [[4, '甲'], [5, '乙']])
})

test('a phrase spanning columns and empty cells is found once per page, in page order', () => {
  // 「天地之性」中间隔着字格空位；去掉空白后才查得到。
  deepEqual(pages('天地之性').hits.map(hit => hit.page), [100])
  // 同一叶两处「丁」只算一条，取第一处。
  const it = pages('丁')
  deepEqual(it.hits.map(hit => hit.page), [314])
  equal(book.text.slice(it.hits[0].start, it.hits[0].start + 1), '丁')
  // 首叶的起点是 0；叶间的换行不会被跨叶的字词命中。
  equal(pages('卷首').hits[0].start, 0)
  deepEqual(pages('者也丁'), { hits: [], total: 0 })
  deepEqual(pages('丁', new Set([312])), { hits: [], total: 0 })
})

// 连读的三叶：第 312 叶以「中庸」收尾，第 313 叶以「所以行之者一也」起头，字词跨过叶界也连得上。
const run = searchLeaves([
  { page: 312, transcription: '康熙字典\n 子集上\n  一部\n又誠也中庸\n' },
  { page: 313, transcription: '所以行之者一也又正一\n' },
  { page: 314, transcription: '泰一泰一者\n' },
])
const runPages = new Set([312, 313, 314])
const inRun = (starts: number[], query: string) => searchBook(searchIndex(run, new Set(starts)), query, runPages, 10)

test('a phrase that runs over the leaf break is found where it starts', () => {
  // 第 312 叶另起一部，不与前面的叶连读；它后面的两叶与它连读。
  // 命中记在字词起头的那一叶，起点是它在这一叶里的位置：书名与部名之后。
  deepEqual(inRun([312], '中庸所以行之者'), { hits: [{ page: 312, start: 12 }], total: 1 })
  // 第 313 叶以「又正一」收尾，第 314 叶以「泰一」起头。
  deepEqual(inRun([312], '正一泰一'), { hits: [{ page: 313, start: 22 }], total: 1 })
})

test('leaves are joined only where the text runs on', () => {
  // 部首页另起正文：前一部末尾的字与部名接不上。
  deepEqual(inRun([312, 313], '中庸所以行之者'), { hits: [], total: 0 })
  // 连读的叶直接相接，断开处才有换行。
  equal(searchIndex(run, new Set([312, 313])).text, '康熙字典子集上一部又誠也中庸\n所以行之者一也又正一泰一泰一者\n')
})

test('the hit list stops at the limit while the total still counts every page', () => {
  const many = searchBook(searchIndex([[10, '一甲'], [20, '一乙'], [30, '一丙'], [40, '一丁']], new Set()), '一', new Set([10, 20, 30, 40]), 2)
  deepEqual(many, { hits: [{ page: 10, start: 0 }, { page: 20, start: 3 }], total: 4 })
})

// 四叶各有一处「一」：前后按钮在第 10、20、30、40 页的四条命中之间走。
const ones = searchBook(searchIndex([[10, '一甲'], [20, '一乙'], [30, '一丙'], [40, '一丁']], new Set()), '一', new Set([10, 20, 30, 40]), 10).hits
const near = (page: number) => { const { previous, next } = neighborHits(ones, page); return [previous?.page, next?.page] }

test('the previous and next buttons take the nearest hit before and after the page, skipping the one on it', () => {
  // 两页之间：之前是靠前的那一条，之后是靠后的一条。
  deepEqual(near(25), [20, 30])
  // 这一页自己的命中不算：第 30 页的前后仍是 20、40。
  deepEqual(near(30), [20, 40])
  // 列表两头之外没有那一条。
  deepEqual(near(5), [undefined, 10])
  deepEqual(near(50), [40, undefined])
  deepEqual(neighborHits([], 30), { previous: undefined, next: undefined })
})

test('the highlighted result is the hit on the page, or else the one picked last', () => {
  // 落在这一页上的命中优先，不看上次选的是哪一条。
  equal(currentHit(ones, 30, 10), 2)
  // 这一页没有命中：退回上次选中的那一页。
  equal(currentHit(ones, 25, 20), 1)
  // 都不是：没选过，或选中的那一页不在列表里。
  equal(currentHit(ones, 25), -1)
  equal(currentHit(ones, 25, 99), -1)
})

test('choosing a hit hands the page its own part of the match, taken at the end when it runs on', () => {
  const book = searchIndex(run, new Set([312]))
  // 叶内的命中：起始页和完整的字词。
  deepEqual(hitLocation(book, inRun([312], '所以行之者').hits[0], 5), { page: 313, needle: '所以行之者' })
  // 跨叶的命中：起始页上只有词头，落在页尾。
  deepEqual(hitLocation(book, inRun([312], '中庸所以行之者').hits[0], 7), { page: 312, needle: '中庸', atEnd: true })
})

test('snippets keep whole characters at surrogate pairs and never leave the leaf', () => {
  const snippet = (query: string, length: number, before: number, after: number) =>
    searchSnippet(book, pages(query).hits[0], length, before, after)
  // 命中紧跟着扩展区汉字：窗口的起点落在代理对中间，退回一格取整个字。
  deepEqual(snippet('漪', 1, 1, 5), [{ page: 312, before: '𠀤', match: '漪', after: '入聲說文惟', lead: true, tail: true }])
  // 命中后面是扩展区汉字：窗口的终点落在代理对中间，同样退回一格，不取半个字。
  deepEqual(snippet('丁古文', 3, 0, 1), [{ page: 314, before: '', match: '丁古文', after: '', lead: false, tail: true }])
  deepEqual(snippet('丁古文', 3, 0, 2), [{ page: 314, before: '', match: '丁古文', after: '𠆑', lead: false, tail: true }])
  // 窗口越过叶首、叶尾：止于这一叶的两端，这一侧不再加省略号。
  deepEqual(snippet('唐韻韻會', 4, 50, 2), [{ page: 312, before: '康熙字典子集上一部一古文弌', match: '唐韻韻會', after: '於悉', lead: false, tail: true }])
  deepEqual(snippet('惟初大始', 4, 3, 50), [{ page: 312, before: '聲說文', match: '惟初大始', after: '', lead: true, tail: false }])
})

test('a snippet that runs over the leaf break is cut into one part per leaf', () => {
  const book = searchIndex(run, new Set([312]))
  const parts = (query: string, before: number, after: number) =>
    searchSnippet(book, inRun([312], query).hits[0], query.length, before, after)
  // 第 312 叶的一段到叶尾为止，后面不加省略号；第 313 叶的一段从叶首的命中接起，前面没有正文。
  deepEqual(parts('中庸所以行之者', 3, 2), [
    { page: 312, before: '又誠也', match: '中庸', after: '', lead: true, tail: false },
    { page: 313, before: '', match: '所以行之者', after: '一也', lead: false, tail: true },
  ])
  // 命中前的窗口越过叶首：这一侧不再加省略号。
  deepEqual(parts('又誠也中庸所以', 50, 2), [
    { page: 312, before: '康熙字典子集上一部', match: '又誠也中庸', after: '', lead: false, tail: false },
    { page: 313, before: '', match: '所以', after: '行之', lead: false, tail: true },
  ])
  // 叶内的命中只有一段，命中前的正文只取这一叶的。
  deepEqual(parts('所以行之者', 2, 3), [{ page: 313, before: '', match: '所以行之者', after: '一也又', lead: false, tail: true }])
  // 命中恰好止于叶尾：算这一叶的，不另起一段。
  deepEqual(parts('又誠也中庸', 1, 3), [{ page: 312, before: '部', match: '又誠也中庸', after: '', lead: true, tail: false }])
})

test('highlight splits a snippet into the matched terms and the text around them', () => {
  deepEqual(highlight('也物必以金木爲丁附著之', '丁'), [
    { text: '也物必以金木爲', hit: false }, { text: '丁', hit: true }, { text: '附著之', hit: false },
  ])
  // 相邻两处分开计，首尾相接的重合只算一处。
  deepEqual(highlight('丁丁丁', '丁'), [{ text: '丁', hit: true }, { text: '丁', hit: true }, { text: '丁', hit: true }])
  deepEqual(highlight('甲甲甲', '甲甲'), [{ text: '甲甲', hit: true }, { text: '甲', hit: false }])
  deepEqual(highlight('甲乙', '丙'), [{ text: '甲乙', hit: false }])
  deepEqual(highlight('甲乙', ''), [{ text: '甲乙', hit: false }])
})

test('a hit is located in the page text across column breaks and empty cells', () => {
  // 页面正文：列间空一行、行首带着字格空位；𠀤 在扩展区，占两个码元。
  const text = '康熙字典\n\n 子集上\n\n  一部\n\n一古文弌唐韻\n\n集韻正韻益悉切𠀤漪入聲\n'
  // 跨列的字词：选区连中间的换行一起圈进来，起止都落在有字的位置。
  deepEqual(findText(text, '唐韻集韻'), { start: 22, end: 28 })
  equal(text.slice(22, 28), '唐韻\n\n集韻')
  deepEqual(findText(text, '部一古'), { start: 15, end: 20 })
  // 扩展区汉字不会被切成半个。
  deepEqual(text.slice(...Object.values(findText(text, '切𠀤漪')) as [number, number]), '切𠀤漪')
  // 取第一处；字词里的空白不算，找不到或是空的给 null。
  deepEqual(findText(text, '韻'), { start: 23, end: 24 })
  deepEqual(findText(text, '唐 韻\n集韻'), { start: 22, end: 28 })
  equal(findText(text, '集韻唐'), null)
  equal(findText(text, ' \n '), null)
  // 取最后一处：跨叶的命中在起始叶上只是词头，落在页尾。「韻」有三处，最后一处在「正韻」里。
  deepEqual(findText(text, '韻', true), { start: 29, end: 30 })
  deepEqual(findText(text, '正韻', true), { start: 28, end: 30 })
  equal(findText(text, '唐也', true), null)
})

test('every match on the page is located, in reading order, across whitespace and without overlapping', () => {
  const text = '康熙字典\n\n 子集上\n\n  一部\n\n一古文弌唐韻\n\n集韻正韻益悉切𠀤漪入聲\n'
  // 「韻」有三处，都给出来；首尾两处与 findText 取的第一处、最后一处是同一个。
  const every = findTextAll(text, '韻')
  deepEqual(every.map(({ start, end }) => text.slice(start, end)), ['韻', '韻', '韻'])
  deepEqual(every[0], findText(text, '韻'))
  deepEqual(every.at(-1), findText(text, '韻', true))
  // 跨列的一处，起止都落在有字的位置上。
  deepEqual(findTextAll(text, '唐韻集韻'), [{ start: 22, end: 28 }])
  // 首尾相接的重合只算一处：四个「甲」里有两个「甲甲」。
  deepEqual(findTextAll('甲甲甲甲', '甲甲'), [{ start: 0, end: 2 }, { start: 2, end: 4 }])
  // 找不到、或是空的字词给空数组。
  deepEqual(findTextAll(text, '集韻唐'), [])
  deepEqual(findTextAll(text, ' \n '), [])
})

test('the part a cross-leaf hit leaves on its first page is selected at the end of that page', () => {
  // 第 319 叶以「又集韻」收尾，第 320 叶以「其古作丌」起头；「又集韻」在第 319 叶更靠前还有一处。
  const book = searchIndex(leaves, tocStarts(toc))
  const query = '又集韻其古作丌'
  const { hits } = searchBook(book, query, new Set([319]), 5)
  deepEqual(hits.map(hit => hit.page), [319])
  // 列给起始叶的是落在它上面的那一截。
  const [part, ...rest] = searchSnippet(book, hits[0], query.length, 0, 0)
  deepEqual([part.page, part.match], [319, '又集韻'])
  deepEqual(rest.map(snippet => [snippet.page, snippet.match]), [[320, '其古作丌']])
  // 页面上选中的是页尾的那一处，不是更靠前的那一处。
  const { text } = annotations(319).ocr
  const first = findText(text, part.match)
  const last = findText(text, part.match, true)
  ok(first && last)
  equal(compactText(text.slice(last.start, last.end)), '又集韻')
  ok(last.start > first.start, '页尾的那一处在更靠前那一处的后面')
  // 选区落在字格上，原图有可画的范围。
  const { cellIds, polygons } = projectSelection(annotations(319).ocr, { ...last, direction: 'forward' })
  equal(cellIds.size, 3)
  equal(polygons.length, 3)
})

test('the located hit is the one the search lists, and it selects whole cells', () => {
  const book = searchIndex(leaves, tocStarts(toc))
  const { text } = annotations(312).ocr
  for (const query of ['唐韻', '益悉切', '惟初大始', '老子']) {
    const hit = searchBook(book, query, new Set([312]), 1).hits[0]
    const found = findText(text, query)
    ok(hit && found, `第 312 页应有「${query}」`)
    equal(compactText(text.slice(found.start, found.end)), query)
    // 与检索索引里的那一处是同一个位置：命中之前去掉空白的字数相等。
    const leaf = book.pages.indexOf(312)
    equal(compactText(text.slice(0, found.start)).length, hit.start - book.starts[leaf], `「${query}」的位置`)
    // 选区落在字格上，原图有可画的范围。
    const { cellIds, polygons } = projectSelection(annotations(312).ocr, { ...found, direction: 'forward' })
    ok(cellIds.size >= [...query].length && polygons.length === cellIds.size, `「${query}」的字格`)
  }
})

test('a page resolves to its place in the contents, from the volume down to the radical', () => {
  const titles = (page: number) => tocPath(toc, page).map(node => node.title)
  deepEqual(titles(53), [])
  deepEqual(titles(54), [])
  deepEqual(titles(310), ['子集', '子集上'])
  deepEqual(titles(312), ['子集', '子集上', '一部'])
  deepEqual(titles(329), ['子集', '子集上', '一部'])
  deepEqual(titles(330), ['子集', '子集上', '丨部'])
  deepEqual(titles(7424), ['補遺', '丑集補遺'])
  deepEqual(titles(7731), ['備考', '亥集備考'])
})

test('the generated search data is every available annotated page in book order, without whitespace', () => {
  deepEqual(leaves.map(([page]) => page), annotatedPages.filter(entry => entry.page >= 310).map(entry => entry.page))
  const index: SearchIndex = searchIndex(leaves, tocStarts(toc))
  ok(index.pages.every((page, at) => !at || page > index.pages[at - 1]))
  // 连读的叶直接相接，其余（页码不相邻，或后叶是卷、部的首页）以换行分隔；末叶以换行收尾。
  ok(index.pages.every((page, at) => !at || (index.text.charAt(index.starts[at] - 1) === '\n') === (page !== index.pages[at - 1] + 1 || tocStarts(toc).has(page))))
  ok(index.text.endsWith('\n'))
  ok(!/\s/.test(index.text.replaceAll('\n', '')), '正文里除叶间的换行不留空白')
  // 抽查首叶、示例页和末叶：与标注里去掉空白的转写一致。
  for (const page of [310, 312, 314, 349, 7731]) {
    const file = annotationFile.get(page)
    ok(file, `分集清单应登记第 ${page} 页标注`)
    const doc = JSON.parse(readFileSync(file, 'utf8'))
    equal(leaves.find(([at]) => at === page)?.[1], compactText(doc.transcription), `第 ${page} 页`)
  }
  // 一个跨列的字词：第 312 页第一列以「萬物」收尾、第二列以「廣韻」起头，去掉换行后才连得上。
  const { transcription } = JSON.parse(readFileSync(annotationFile.get(312)!, 'utf8'))
  const at = transcription.indexOf('萬物\n廣韻')
  ok(at >= 0, '第 312 页的转写里应有跨列的「萬物／廣韻」')
  const query = compactText(transcription.slice(at, at + 5))
  const hits = searchBook(index, query, new Set(index.pages), 5)
  ok(hits.hits.some(hit => hit.page === 312), `第 312 页应能查到「${query}」`)
})

test('in the book, a phrase that runs over a leaf break is found, but never across the start of a section', () => {
  const book = searchIndex(leaves, tocStarts(toc))
  const every = new Set(book.pages)
  // 第 312 叶以「又誠也中庸」收尾，第 313 叶以「所以行之者一也」起头：命中记在第 312 叶，两叶的字连在一起。
  const { hits, total } = searchBook(book, '誠也中庸所以行之者一也', every, 5)
  deepEqual(hits.map(hit => hit.page), [312])
  equal(total, 1)
  equal(book.text.slice(hits[0].start - 1, hits[0].start + 11), '又誠也中庸所以行之者一也')
  // 第 1329 叶是一部之末，第 1330 叶另起宀部：两部不连读，前一部末尾的字接不上部名。
  deepEqual(searchBook(book, '同或作𤲶宀部', every, 5), { hits: [], total: 0 })
})

test('desktop search uses updated text, visible pages and current section boundaries', async () => {
  const { loadSearchIndex } = await import('../src/search.ts')
  let loads = 0
  const directory = { pages: [310, 311, 313], readLeaves: async () => {
    loads++
    return [[100, '旧'], [310, '新 文'], [311, '字'], [312, '空'], [313, '书']] as const
  } }
  const sections = [{ title: '一部', page: 311 }]
  const index = await loadSearchIndex(directory, sections)
  deepEqual(index.pages, directory.pages)
  equal(index.text, '新文\n字\n书\n')
  equal(await loadSearchIndex(directory, sections), index)
  equal(loads, 1)
})

test('desktop index loading reports read and build phases and is silent on a cache hit', async () => {
  const { loadSearchIndex } = await import('../src/search.ts')
  const events: Array<[string, unknown]> = []
  const directory = {
    pages: [310, 311],
    readLeaves: async () => [[310, '新 文'], [311, '字'], [999, '目录之外']] as const,
  }
  const trace = {
    start: (source: string) => events.push(['start', source]),
    ready: (timing: unknown) => events.push(['ready', timing]),
    fail: (source: string, error: unknown) => events.push(['fail', { source, error }]),
  }
  const index = await loadSearchIndex(directory, [], trace)
  equal(index.text, '新文字\n')
  deepEqual(events.map(event => event[0]), ['start', 'ready'])
  equal(events[0][1], 'reader')
  const timing = events[1][1] as Record<string, number | string>
  equal(timing.source, 'reader')
  equal(timing.rows, 3)
  equal(timing.docs, 2)
  equal(timing.pages, 2)
  equal(timing.textLength, index.text.length)
  ok(Number(timing.readMs) >= 0 && Number(timing.buildMs) >= 0 && Number(timing.totalMs) >= 0)

  equal(await loadSearchIndex(directory, [], trace), index)
  equal(events.length, 2, 'a cached index must not report another load')
})
