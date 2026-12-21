import { useEffect, useState } from 'react'
import { pageDirectory, type DatasetIndex, type PageDirectory, type PageEntry } from './catalog'

async function readJson(path: string, signal?: AbortSignal) {
  const response = await fetch(import.meta.env.BASE_URL + path, { signal })
  if (!response.ok) throw new Error(`页面清单读取失败（${response.status}）`)
  return response.json()
}

export async function loadDirectory(signal: AbortSignal): Promise<PageDirectory> {
  const info = document.getElementById('dataset-directory')?.textContent
  if (info) return pageDirectory(JSON.parse(info), bucket => readJson(`catalog/${bucket}.json`))
  const { pages, ...rest }: DatasetIndex = await readJson('manifest.json', signal)
  return pageDirectory({ ...rest, pages: pages.map(e => e.page) }, async () => pages)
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
