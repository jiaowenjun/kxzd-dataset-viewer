import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { loadSearchIndex, searchBook, type SearchIndex, type SearchIndexTrace } from './search'
import type { PageDirectory } from './catalog'
import type { TocNode } from './toc'
import { searchDiagnostics, summarizeReaderResources } from './search-diagnostics'
import { DEFAULT_SEARCH_LIMIT, nextSearchLimit, type SearchLimitPolicy } from './search-pagination'

// 结果至多列出这么多叶，按页码在前；命中的总叶数另行显示。
export const HIT_LIMIT = DEFAULT_SEARCH_LIMIT.max

// 全书正文在第一次打开菜单时才载入；载入失败后可以重试。
function useSearchIndex(enabled: boolean, directory: PageDirectory | null, toc: TocNode[]) {
  const [state, setState] = useState<{ book?: SearchIndex; failed?: boolean }>({})
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let current = true
    const trace: SearchIndexTrace = {
      start: source => searchDiagnostics.indexStarted(source),
      ready: timing => searchDiagnostics.indexReady(timing, {
        resources: typeof performance === 'undefined'
          ? []
          : summarizeReaderResources(performance.getEntriesByType('resource') as PerformanceResourceTiming[]),
      }),
      fail: (source, error) => searchDiagnostics.indexFailed(source, error),
    }
    loadSearchIndex(directory, toc, trace).then(book => { if (current) setState({ book }) }, () => { if (current) setState({ failed: true }) })
    return () => { current = false }
  }, [enabled, attempt, directory, toc])
  return { ...state, retry: () => { setState({}); setAttempt(attempt + 1) } }
}

// 全书检索的状态：搜索菜单（search-menu.tsx）与顶栏中间的前后按钮（dataset-app.tsx）共用同一份命中。
// open 是搜索菜单开着：正文等到第一次打开菜单才载入，载入后一直留着，菜单收起后前后按钮照样用。
export function useBookSearch(
  open: boolean,
  directory: PageDirectory | null,
  toc: TocNode[],
  available: ReadonlySet<number>,
  query: string,
  policy: SearchLimitPolicy = DEFAULT_SEARCH_LIMIT,
) {
  // 只在当前页目里有的页中查找；字词去掉空白，跨列的也能查到。
  const needle = query.replace(/\s+/gu, '')
  const { book, failed, retry } = useSearchIndex(open, directory, toc)
  const sequence = useRef(0)
  // 查询字词变化时，显示上限自动回到策略的首屏数量；加载更多只推进当前查询的状态。
  const [paged, setPaged] = useState<{ needle: string; limit: number }>(() => ({
    needle, limit: policy.initialLimit,
  }))
  // 即使清空查询后重新输入同一个字，也回到首屏数量，不沿用上次“加载更多”的上限。
  useEffect(() => {
    setPaged(previous => previous.needle === needle && previous.limit === policy.initialLimit
      ? previous
      : { needle, limit: policy.initialLimit })
  }, [needle, policy.initialLimit])
  const limit = paged.needle === needle ? paged.limit : policy.initialLimit
  const computation = useMemo(() => {
    if (!book || !needle) return undefined
    const startedAt = performance.now()
    const result = searchBook(book, needle, available, limit)
    return {
      id: ++sequence.current,
      needle,
      result,
      computeMs: performance.now() - startedAt,
      bookPages: book.pages.length,
      textLength: book.text.length,
      availablePages: available.size,
    }
  }, [book, needle, available, limit])
  const loadMore = useCallback(() => {
    setPaged(previous => {
      const current = previous.needle === needle ? previous.limit : policy.initialLimit
      const next = nextSearchLimit(current, policy)
      return next === current && previous.needle === needle ? previous : { needle, limit: next }
    })
  }, [needle, policy])
  const found = computation?.result
  const canLoadMore = !!found && limit < policy.max && found.hits.length < found.total
  return { needle, book, failed, retry, found, computation, limit, canLoadMore, loadMore }
}

export type BookSearch = ReturnType<typeof useBookSearch>
