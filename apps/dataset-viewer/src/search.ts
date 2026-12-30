// 全书检索：各叶正文转写去掉空白后依次相接，连读的叶直接相接、跨叶的字词也查得到，其余叶间以换行分隔；
// 查找是线性的子串扫描，二百多万字不必建倒排索引。
// 数据由 scripts/import-data.ts 生成到外置目录，再由 Vite 虚拟模块提供；打开搜索菜单时才载入正文。
import type { PageDirectory } from './catalog.ts'
import { tocStarts, type TocNode } from './toc.ts'

// 一叶的页码与去掉空白的正文。
export type Leaf = readonly [page: number, text: string]

// 空白是列间换行与字格空位，去掉后跨列的字词也查得到。
export const compactText = (text: string) => text.replace(/\s+/gu, '')

// 各叶按页码排好：叶界靠起点表换算，页码缺失或重复会让命中落到别的叶上。
export function searchLeaves(docs: Iterable<{ page: number; transcription?: unknown }>): Leaf[] {
  const leaves: Leaf[] = []
  for (const { page, transcription } of [...docs].sort((a, b) => a.page - b.page)) {
    if (typeof transcription !== 'string') continue
    if (!Number.isInteger(page)) throw new Error(`正文转写的页码不是整数：${String(page)}`)
    if (leaves.length && page <= leaves.at(-1)![0]) throw new Error(`正文转写的页码没有递增：第 ${page} 页`)
    leaves.push([page, compactText(transcription)])
  }
  return leaves
}

export interface SearchIndex {
  // 各叶的页码与正文起点，下标一一对应。
  pages: number[]
  starts: number[]
  // 各叶正文依次相接：连读的叶直接相接，跨叶的字词也查得到；断开处以换行分隔，查找词不含空白，不会越过。
  text: string
}

// 页码紧接、又不是卷或部首页的后一叶与前叶连读（正文接着排下去）；其余叶界以换行分隔。
export function searchIndex(leaves: readonly Leaf[], sectionStarts: ReadonlySet<number>): SearchIndex {
  const pages: number[] = []
  const starts: number[] = []
  let text = ''
  let previous: number | undefined
  for (const [page, body] of leaves) {
    if (previous !== undefined && (previous !== page - 1 || sectionStarts.has(page))) text += '\n'
    pages.push(page)
    starts.push(text.length)
    text += body
    previous = page
  }
  // 末叶之后也补一个换行：每一叶都以换行或下一叶的正文收尾。
  return { pages, starts, text: text + '\n' }
}

// 命中所在的叶：起点不晚于 offset 的最后一叶。
function leafAt(index: SearchIndex, offset: number) {
  let low = 0
  let high = index.starts.length - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (index.starts[mid] <= offset) low = mid
    else high = mid - 1
  }
  return low
}

export interface SearchHit {
  page: number
  // 命中在全书正文里的起点；同一叶有多处命中时取第一处。
  start: number
}

export interface SearchResult {
  // 按页码在前，至多 limit 条。
  hits: SearchHit[]
  // 命中的总叶数，含没列出来的。
  total: number
}

// 只在当前页目里有的页中查找；查找词须已去掉空白。
export function searchBook(index: SearchIndex, query: string, available: ReadonlySet<number>, limit: number): SearchResult {
  const hits: SearchHit[] = []
  let total = 0
  let counted = NaN
  for (let at = index.text.indexOf(query); at !== -1; at = index.text.indexOf(query, at + 1)) {
    const page = index.pages[leafAt(index, at)]
    if (!available.has(page) || page === counted) continue
    counted = page
    total++
    if (hits.length < limit) hits.push({ page, start: at })
  }
  return { hits, total }
}

// 当前页前后的命中：页码在此之后的第一条、在此之前的最后一条，没有就不给；这一页自己的命中不算。顶栏的前后按钮据此跳转。
export function neighborHits(hits: readonly SearchHit[], page: number): { previous?: SearchHit; next?: SearchHit } {
  return { previous: hits.findLast(hit => hit.page < page), next: hits.find(hit => hit.page > page) }
}

// 搜索结果列表里高亮的那一条：落在这一页上的命中；这一页没有命中时是上次选中的那一页；都不是是 -1。
export function currentHit(hits: readonly SearchHit[], page: number, picked?: number): number {
  const here = hits.findIndex(hit => hit.page === page)
  return here >= 0 ? here : hits.findIndex(hit => hit.page === picked)
}

// UTF-16 下标落在代理对中间时向外让一格，扩展区汉字（如 𠀤）不被切成两半。
function codepointStart(text: string, at: number) {
  return at > 0 && /[\uDC00-\uDFFF]/.test(text[at]) ? at - 1 : at
}
function codepointEnd(text: string, at: number) {
  return at < text.length && /[\uDC00-\uDFFF]/.test(text[at]) ? at - 1 : at
}

export interface Snippet {
  // 这一段所在的叶；跨叶的命中从起头的那一叶起，每叶一段。
  page: number
  // 命中处前、中、后的正文，按码点裁齐，不出这一叶。
  before: string
  match: string
  after: string
  // 前面／后面还有正文被截去。
  lead: boolean
  tail: boolean
}

// 这一叶正文的终点：连读的下一叶紧接在后，否则是换行分隔符。
function leafEnd(index: SearchIndex, leaf: number) {
  const next = index.starts[leaf + 1]
  return next !== undefined && index.text[next - 1] !== '\n' ? next : index.text.indexOf('\n', index.starts[leaf])
}

// 命中的摘要：命中占到的每一叶各一段，按阅读顺序。命中前的正文只取起头那一叶的，命中后的止于收尾那一叶的叶尾。
export function searchSnippet(index: SearchIndex, hit: SearchHit, length: number, before: number, after: number): Snippet[] {
  const { text } = index
  const end = hit.start + length
  // 命中恰好止于叶尾时不算下一叶，所以看收尾字所在的那一叶。
  const first = leafAt(index, hit.start)
  const last = leafAt(index, end - 1)
  const snippets: Snippet[] = []
  for (let leaf = first, at = Math.max(index.starts[leaf], codepointStart(text, hit.start - before)); ; leaf++) {
    const stop = leafEnd(index, leaf)
    const to = leaf < last ? stop : Math.min(stop, codepointEnd(text, end + after))
    snippets.push({
      page: index.pages[leaf],
      before: text.slice(at, hit.start),
      match: text.slice(Math.max(at, hit.start), Math.min(to, end)),
      after: text.slice(Math.max(at, end), to),
      lead: at > index.starts[leaf],
      tail: leaf === last && to < stop,
    })
    if (leaf === last) return snippets
    at = stop
  }
}

// 选中一条命中时交给目标页的定位（scan-layers.tsx 的 ScanLocation）：落在起始叶上的那一截，不要前后的正文。
// 跨叶的命中在起始叶上只是词头、落在页尾（atEnd），目标页取最后一处。
export function hitLocation(index: SearchIndex, hit: SearchHit, length: number): { page: number; needle: string; atEnd?: boolean } {
  const [part, ...rest] = searchSnippet(index, hit, length, 0, 0)
  return rest.length ? { page: hit.page, needle: part.match, atEnd: true } : { page: hit.page, needle: part.match }
}

// 把一段正文按命中的字词切开，供逐段高亮；首尾相接的重合只算一处。
export function highlight(text: string, query: string): { text: string; hit: boolean }[] {
  const parts: { text: string; hit: boolean }[] = []
  let from = 0
  for (let at = query ? text.indexOf(query) : -1; at !== -1; at = text.indexOf(query, at + query.length)) {
    if (at > from) parts.push({ text: text.slice(from, at), hit: false })
    parts.push({ text: text.slice(at, at + query.length), hit: true })
    from = at + query.length
  }
  if (from < text.length) parts.push({ text: text.slice(from), hit: false })
  return parts
}

const BLANK = /\s/

// 页面正文里命中的位置，给成正文里的选区（UTF-16 半开区间），与搜索结果列出的那一处一致。
// 页面正文带着列间换行和字格空位，定位同样忽略空白：命中可以跨列，起止都落在有字的位置上。
// 同一页有多处时按读序全部给出，首尾相接的重合只算一处。
export function findTextAll(text: string, query: string): { start: number; end: number }[] {
  const want = compactText(query)
  let compact = ''
  // 去掉空白后的第 k 个字符在正文里的下标
  const offsets: number[] = []
  for (let at = 0; at < text.length; at++) {
    if (BLANK.test(text[at])) continue
    compact += text[at]
    offsets.push(at)
  }
  const found: { start: number; end: number }[] = []
  for (let at = want ? compact.indexOf(want) : -1; at !== -1; at = compact.indexOf(want, at + want.length)) {
    found.push({ start: offsets[at], end: offsets[at + want.length - 1] + 1 })
  }
  return found
}

// 默认取第一处；跨叶的命中在起始叶上只是词头、落在页尾，取最后一处（last）。
export function findText(text: string, query: string, last = false) {
  const found = findTextAll(text, query)
  return last ? found.at(-1) ?? null : found[0] ?? null
}

let pending: Promise<SearchIndex> | undefined

// 全书正文单独成块，第一次打开搜索菜单时才载入；载入失败后可以重试。
// 卷、部的首页不与前一叶连读，按目录的条目定。
type SearchDirectory = Pick<PageDirectory, 'pages' | 'readLeaves'>
const localBooks = new WeakMap<SearchDirectory, Promise<SearchIndex>>()

export type SearchIndexSource = 'reader' | 'static'
export interface SearchIndexTiming {
  source: SearchIndexSource
  totalMs: number
  readMs?: number
  buildMs: number
  rows?: number
  docs: number
  pages: number
  textLength: number
}
export interface SearchIndexTrace {
  start(source: SearchIndexSource): void
  ready(timing: SearchIndexTiming): void
  fail(source: SearchIndexSource, error: unknown): void
}

const traced = (report: () => void) => {
  try { report() } catch { /* 诊断失败不影响搜索 */ }
}

export function loadSearchIndex(directory?: SearchDirectory | null, toc: TocNode[] = [], trace?: SearchIndexTrace): Promise<SearchIndex> {
  if (directory?.readLeaves) {
    const cached = localBooks.get(directory)
    if (cached) return cached
    const available = new Set(directory.pages)
    const startedAt = performance.now()
    traced(() => trace?.start('reader'))
    const book = directory.readLeaves().then(rows => {
      const readMs = performance.now() - startedAt
      const docs = rows.filter(([page]) => available.has(page)).map(([page, transcription]) => ({ page, transcription }))
      const buildStartedAt = performance.now()
      const index = searchIndex(searchLeaves(docs), tocStarts(toc))
      const buildMs = performance.now() - buildStartedAt
      traced(() => trace?.ready({
        source: 'reader',
        totalMs: performance.now() - startedAt,
        readMs,
        buildMs,
        rows: rows.length,
        docs: docs.length,
        pages: index.pages.length,
        textLength: index.text.length,
      }))
      return index
    }).catch((error: unknown) => {
      traced(() => trace?.fail('reader', error))
      localBooks.delete(directory)
      throw error
    })
    localBooks.set(directory, book)
    return book
  }
  if (pending) return pending
  const source: SearchIndexSource = 'static'
  const startedAt = performance.now()
  traced(() => trace?.start(source))
  return pending = Promise.all([
    import('virtual:kxzd/search-data'),
    import('virtual:kxzd/toc-data'),
  ]).then(([{ leaves }, { toc }]) => {
    const buildStartedAt = performance.now()
    const index = searchIndex(leaves, tocStarts(toc))
    const buildMs = performance.now() - buildStartedAt
    traced(() => trace?.ready({
      source,
      totalMs: performance.now() - startedAt,
      buildMs,
      docs: leaves.length,
      pages: index.pages.length,
      textLength: index.text.length,
    }))
    return index
  }).catch((error: unknown) => {
    traced(() => trace?.fail(source, error))
    pending = undefined
    throw error
  })
}
