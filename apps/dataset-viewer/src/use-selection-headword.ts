import { useEffect, useMemo, useState } from 'react'
import type { PageDirectory } from './catalog'
import { loadAnnotations } from './load-annotations'
import { headwordAt, isDirectoryPage, pageHeadwords } from './proofread-location'
import type { ScanAnnotations } from './scan-annotations'

// 当前页没有选中文字以前的字头时，沿可读页往前找最近的一个字头：续文页的正文接在上一页的词条里。
// 遇到目录页就停：目录之前的字头不属于目录之后的正文。
async function previousPageHeadword(directory: PageDirectory, page: number, signal: AbortSignal) {
  let at = directory.pages.indexOf(page)
  while (--at >= 0) {
    try {
      const entry = await directory.lookup(directory.pages[at])
      if (signal.aborted) return
      const result = await loadAnnotations(entry, path => import.meta.env.BASE_URL + path, signal)
      if (signal.aborted) return
      if (!result.data?.ocr || !result.data.layout) continue
      if (isDirectoryPage(result.data.ocr, result.data.layout)) return
      const headwords = pageHeadwords(result.data.ocr, result.data.layout)
      if (headwords.length) return headwords.at(-1)!.text
    } catch {
      if (signal.aborted) return
    }
  }
}

export function useSelectionHeadword(data: ScanAnnotations | undefined, offset: number, directory?: PageDirectory) {
  const local = useMemo(() => {
    if (!data?.ocr || !data.layout || isDirectoryPage(data.ocr, data.layout)) return null
    return headwordAt(pageHeadwords(data.ocr, data.layout), offset)?.text
  }, [data, offset])
  const page = data?.page
  const [previous, setPrevious] = useState<{ page: number; text?: string }>()
  useEffect(() => {
    if (!directory || local !== undefined || page === undefined) return
    const controller = new AbortController()
    void previousPageHeadword(directory, page, controller.signal).then(text => {
      if (!controller.signal.aborted) setPrevious({ page, text })
    })
    return () => controller.abort()
  }, [directory, local, page])

  if (local !== undefined) return local ?? undefined
  return previous?.page === page ? previous?.text : undefined
}
