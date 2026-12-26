import { useEffect, useMemo, useState } from 'react'
import { loadSearchIndex, searchBook, type SearchIndex } from './search'
import type { PageDirectory } from './catalog'
import type { TocNode } from './toc'

// 结果至多列出这么多叶，按页码在前；命中的总叶数另行显示。
export const HIT_LIMIT = 100

// 全书正文在第一次打开菜单时才载入；载入失败后可以重试。
function useSearchIndex(enabled: boolean, directory: PageDirectory | null, toc: TocNode[]) {
  const [state, setState] = useState<{ book?: SearchIndex; failed?: boolean }>({})
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let current = true
    loadSearchIndex(directory, toc).then(book => { if (current) setState({ book }) }, () => { if (current) setState({ failed: true }) })
    return () => { current = false }
  }, [enabled, attempt, directory, toc])
  return { ...state, retry: () => { setState({}); setAttempt(attempt + 1) } }
}

// 全书检索的状态：搜索菜单（search-menu.tsx）与顶栏中间的前后按钮（dataset-app.tsx）共用同一份命中。
// open 是搜索菜单开着：正文等到第一次打开菜单才载入，载入后一直留着，菜单收起后前后按钮照样用。
export function useBookSearch(open: boolean, directory: PageDirectory | null, toc: TocNode[], available: ReadonlySet<number>, query: string) {
  // 只在当前页目里有的页中查找；字词去掉空白，跨列的也能查到。
  const needle = query.replace(/\s+/gu, '')
  const { book, failed, retry } = useSearchIndex(open, directory, toc)
  const found = useMemo(() => book && needle ? searchBook(book, needle, available, HIT_LIMIT) : undefined,
    [book, needle, available])
  return { needle, book, failed, retry, found }
}

export type BookSearch = ReturnType<typeof useBookSearch>
