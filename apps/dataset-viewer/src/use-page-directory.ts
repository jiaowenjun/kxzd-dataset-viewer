import { useEffect, useState } from 'react'
import { pageDirectory, type PageDirectory, type PageEntry } from './catalog'

async function readJson(path: string, signal?: AbortSignal) {
  const response = await fetch(import.meta.env.BASE_URL + path, { signal })
  if (!response.ok) throw new Error(`页面清单读取失败（${response.status}）`)
  return response.json()
}

export async function loadDirectory(signal: AbortSignal): Promise<PageDirectory> {
  const embeddedInfo = document.getElementById('dataset-directory')?.textContent
  if (embeddedInfo) return pageDirectory(JSON.parse(embeddedInfo), bucket => readJson(`catalog/${bucket}.json`))

  const catalog: { collections: { name: string; manifest: string }[] } = await readJson('data/catalog.json', signal)
  const collections = await Promise.all(catalog.collections.map(async collection => {
    const [manifest, coverage]: [
      { pages: {
        page: number
        page_id: string
        image_status: 'available' | 'not_available'
        image: { path: string; width: number; height: number; sha256: string } | null
      }[] },
      { pages: { page: number; status: 'pending' | 'unannotated' }[] },
    ] = await Promise.all([
      readJson(`data/${collection.manifest}`, signal),
      readJson(`data/${collection.name}/labels/coverage.json`, signal),
    ])
    const coverageByPage = new Map(coverage.pages.map(item => [item.page, item.status]))
    return {
      blank: coverage.pages.filter(item => item.status === 'unannotated').map(item => item.page),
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
    pages: pages.map(item => item.page), blank: collections.flatMap(collection => collection.blank),
  }
  return pageDirectory(directoryInfo, async bucket => pages.filter(item => Math.floor(item.page / 100) === bucket))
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
  return result?.page === page ? result : { entry: undefined, error: undefined }
}

export function usePageFonts(entry?: PageEntry) {
  const [failed, setFailed] = useState<string>()
  const href = entry?.fontCss
  useEffect(() => {
    if (!entry) return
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
  }, [entry, href])
  return !!href && failed !== href
}
