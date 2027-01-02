import { useEffect, useMemo, useRef, useState } from 'react'
import { blank as blankLeaves } from 'virtual:kxzd/toc-data'
import { desktopPages, type DesktopPage } from './desktop-pages'
import { nextFontGroup, savingData, scheduleBackground, warmFonts } from './page-fonts'
import {
  pageDirectory, viewerCoverageStatus, visiblePageDirectory,
  type CoveragePage, type DatasetIndex, type PageDirectory, type PageDirectoryOptions, type PageEntry,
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
    const index = JSON.parse(embedded.textContent) as Omit<DatasetIndex, 'pages'> & { pages: number[] }
    const info = visiblePageDirectory({ ...index, blank: [...new Set([...(index.blank ?? []), ...blankLeaves])] }, options)
    return pageDirectory(info, async bucket => {
      const initial = embedded.initialBucket
      if (initial?.bucket === bucket) {
        const entries = await initial.entries
        if (entries) return entries
      }
      return readJson(`catalog/${bucket}.json`)
    })
  }

  type Collection = { name: string; manifest: string; registers?: [number, string][] }
  const catalog: { collections: Collection[]; installedVersion?: string } = await readJson('data/catalog.json', signal)
  const collections = await Promise.all(catalog.collections.map(async collection => {
    const [manifest, coverage]: [
      { pages: {
        page: number
        page_id: string
        image_status: 'available' | 'not_available'
        image: { path: string; width: number; height: number; sha256: string } | null
      }[] },
      { pages: CoveragePage[] },
    ] = await Promise.all([
      readJson(`data/${collection.manifest}`, signal),
      readJson(`data/${collection.name}/labels/coverage.json`, signal),
    ])
    const coverageByPage = new Map(coverage.pages.map(item => [item.page, viewerCoverageStatus(item)]))
    return {
      name: collection.name,
      registers: collection.registers,
      blank: coverage.pages.filter(item => coverageByPage.get(item.page) === 'blank').map(item => item.page),
      unannotated: coverage.pages.filter(item => coverageByPage.get(item.page) === 'unannotated').map(item => item.page),
      pages: manifest.pages.filter(item => item.image).map(item => {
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
    blank: [...new Set([...collections.flatMap(collection => collection.blank), ...blankLeaves])],
    unannotated: collections.flatMap(collection => collection.unannotated),
  }
  if (catalog.installedVersion) directoryInfo.version = catalog.installedVersion.replace(/^v/, '')
  const installed = collections.filter(c => c.registers)
  if (installed.length) {
    directoryInfo.registers = installed.flatMap(c => c.registers!.map(([page, text]) => ({ page, text })))
    // 升级前的旧分集可能尚未生成本地索引，仅这些分集读内置快照。
    directoryInfo.readLeaves = async () => {
      const rows = await Promise.all(installed.map(async c => {
        const records: [number, string, string | null][] = await readJson(`__app/reader/${encodeURIComponent(c.name)}`)
        return records.filter(([, text]) => text.trim()).map(([page, text]) => [page, text] as const)
      }))
      const legacy = new Set(collections.filter(c => !c.registers).flatMap(c => c.pages.map(p => p.page)))
      if (legacy.size) {
        const { leaves } = await import('virtual:kxzd/search-data')
        rows.push(leaves.filter(([page]) => legacy.has(page)))
      }
      return rows.flat()
    }
  }
  return pageDirectory(visiblePageDirectory(directoryInfo, options), async bucket =>
    pages.filter(item => Math.floor(item.page / 100) === bucket))
}

type PageResult = { index: PageDirectory; page: number; entry?: PageEntry; prepared?: DesktopPage; error?: string }

export function usePageEntry(index: PageDirectory | null, page: number, desktop: boolean,
  restore: (page: number) => void) {
  const dataset = (window as Window & { __KXZD_DATASET__?: string }).__KXZD_DATASET__
  const queue = useMemo(() => desktop && index ? desktopPages(index, import.meta.env.BASE_URL, dataset) : null,
    [desktop, index, dataset])
  const [result, setResult] = useState<PageResult>()
  const resolved = result?.index === index ? result : undefined
  // Keep the complete desktop page mounted until its replacement (or a lookup error) is ready.
  const shown = resolved?.page === page || (queue && resolved?.entry) ? resolved : undefined
  const ready = !!queue && shown?.page === page && !!shown.entry

  useEffect(() => () => queue?.retain(), [queue])
  useEffect(() => {
    if (!index) return
    if (queue && ready) {
      // Also cancels a pending turn if the user immediately goes back to the displayed page.
      queue.retain()
      const next = index.pages[index.pages.indexOf(page) + 1]
      if (!next || savingData()) return
      return scheduleBackground(100, () => {
        if (!document.hidden && !savingData()) void queue.get(next, true).catch(() => {})
      })
    }
    let current = true
    const load = async () => {
      try {
        const prepared = queue ? await queue.get(page) : undefined
        const entry = prepared?.entry ?? await index.lookup(page)
        if (current) setResult({ index, page, entry, prepared })
      } catch (error) {
        if (!current) return
        const message = error instanceof Error ? error.message : String(error)
        if (queue && shown?.entry) {
          setResult({ ...shown, error: message })
          restore(shown.page)
        } else {
          setResult({ index, page, error: message })
        }
      }
    }
    void load()
    return () => { current = false }
  }, [index, page, queue, ready, restore])
  return { entry: shown?.entry, prepared: shown?.prepared, error: shown?.page === page ? shown.error : undefined,
    fontEntry: resolved?.entry }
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
  previewReady: boolean, enabled?: boolean) {
  const href = entry?.fontCss
  const task = useRef<AbortController | null>(null)
  useEffect(() => () => {
    task.current?.abort()
    task.current = null
  }, [href])
  useEffect(() => {
    if (!directory || !entry || !href || !previewReady || !enabled || savingData() || task.current) return
    let active = true
    const cancel = scheduleBackground(100, async () => {
      if (document.hidden) return
      const next = await nextFontGroup(directory, entry).catch(() => undefined)
      if (!active || !next || document.hidden || savingData()) return
      task.current = new AbortController()
      void warmFonts(next, task.current.signal).catch(() => {})
    })
    return () => { active = false; cancel() }
  }, [directory, entry, href, previewReady, enabled])
}
