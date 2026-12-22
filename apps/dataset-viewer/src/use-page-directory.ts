import { useEffect, useRef, useState } from 'react'
import { nextFontGroup, savingData, scheduleBackground, warmFonts, type FontMode } from './page-fonts'
import {
  pageDirectory, visiblePageDirectory,
  type DatasetIndex, type PageDirectory, type PageDirectoryOptions, type PageEntry,
} from './catalog'

async function readJson(path: string, signal?: AbortSignal) {
  const response = await fetch(import.meta.env.BASE_URL + path, { signal })
  if (!response.ok) throw new Error(`页面清单读取失败（${response.status}）`)
  return response.json()
}

export async function loadDirectory(signal: AbortSignal,
  options: PageDirectoryOptions = {}): Promise<PageDirectory> {
  const embedded = document.getElementById('dataset-directory') as (HTMLElement & {
    initialBucket?: { bucket: number; entries: Promise<PageEntry[] | undefined> }
  }) | null
  if (embedded?.textContent) {
    const info = visiblePageDirectory(JSON.parse(embedded.textContent) as Omit<DatasetIndex, 'pages'> & { pages: number[] }, options)
    return pageDirectory(info, async bucket => {
      const initial = embedded.initialBucket
      if (initial?.bucket === bucket) {
        const entries = await initial.entries
        if (entries) return entries
      }
      return readJson(`catalog/${bucket}.json`)
    })
  }

  const catalog: { collections: { name: string; manifest: string }[] } = await readJson('data/catalog.json', signal)
  const collections = await Promise.all(catalog.collections.map(async collection => {
    const [manifest, coverage]: [
      { pages: {
        page: number
        page_id: string
        image_status: 'available' | 'not_available'
        image: { path: string; width: number; height: number; sha256: string } | null
      }[] },
      { pages: { page: number; status: 'pending' | 'unannotated' | 'blank' }[] },
    ] = await Promise.all([
      readJson(`data/${collection.manifest}`, signal),
      readJson(`data/${collection.name}/labels/coverage.json`, signal),
    ])
    const coverageByPage = new Map(coverage.pages.map(item => [item.page, item.status]))
    return {
      blank: coverage.pages.filter(item => item.status === 'blank').map(item => item.page),
      unannotated: coverage.pages.filter(item => item.status === 'unannotated').map(item => item.page),
      pages: manifest.pages.map(item => {
        const image = item.image_status === 'available' && item.image
          ? `data/${collection.name}/${item.image.path}` : null
        return {
          page: item.page,
          image,
          width: item.image?.width ?? null,
          height: item.image?.height ?? null,
          sha256: item.image?.sha256 ?? null,
          annotation: coverageByPage.has(item.page)
            ? undefined : `data/${collection.name}/labels/annotations/${item.page_id}.json`,
          original: image ?? undefined,
        }
      }),
    }
  }))
  const pages = collections.flatMap(collection => collection.pages).sort((a, b) => a.page - b.page)
  const directoryInfo: Omit<PageDirectory, 'lookup'> = {
    pages: pages.map(item => item.page),
    blank: collections.flatMap(collection => collection.blank),
    unannotated: collections.flatMap(collection => collection.unannotated),
  }
  return pageDirectory(visiblePageDirectory(directoryInfo, options), async bucket =>
    pages.filter(item => Math.floor(item.page / 100) === bucket))
}

export function usePageEntry(index: PageDirectory | null, page: number) {
  const [result, setResult] = useState<{ page: number; entry?: PageEntry; error?: string }>()
  useEffect(() => {
    if (!index) return
    let current = true
    index.lookup(page).then(entry => {
      if (current) setResult({ page, entry })
    }, error => {
      if (current) setResult({ page, error: String(error) })
    })
    return () => { current = false }
  }, [index, page])
  // Keep the resolved stylesheet while a new lookup is pending, even across buckets.
  const current = result?.page === page ? result : undefined
  return { entry: current?.entry, error: current?.error, fontEntry: result?.entry }
}

export function usePageFonts(entry?: PageEntry) {
  const [failed, setFailed] = useState<string>()
  const resolved = !!entry
  const href = entry?.fontCss
  useEffect(() => {
    if (!resolved) return
    setFailed(undefined)
    const sheet = document.createElement('link')
    sheet.rel = 'stylesheet'
    const fallback = import.meta.env.BASE_URL + 'fonts.css'
    sheet.href = href ?? fallback
    if (href) sheet.onerror = () => {
      setFailed(href)
      sheet.onerror = null
      sheet.href = fallback
    }
    document.head.append(sheet)
    return () => { sheet.onerror = null; sheet.remove() }
  }, [resolved, href])
  return !!href && failed !== href
}

// ScanView is keyed by page. Keep this task at app level so a turn within a
// group neither aborts a pending fetch nor repeats a completed one.
export function useWarmFonts(directory: PageDirectory | null, entry: PageEntry | undefined,
  previewReady: boolean, mode?: FontMode) {
  const href = entry?.fontCss
  const task = useRef<AbortController | null>(null)
  useEffect(() => () => {
    task.current?.abort()
    task.current = null
  }, [href, mode])
  useEffect(() => {
    if (!directory || !entry || !href || !previewReady || !mode || savingData() || task.current) return
    let active = true
    const cancel = scheduleBackground(100, async () => {
      if (document.hidden) return
      const next = await nextFontGroup(directory, entry).catch(() => undefined)
      if (!active || !next || document.hidden || savingData()) return
      task.current = new AbortController()
      void warmFonts(next, mode, task.current.signal).catch(() => {})
    })
    return () => { active = false; cancel() }
  }, [directory, entry, href, previewReady, mode])
}
