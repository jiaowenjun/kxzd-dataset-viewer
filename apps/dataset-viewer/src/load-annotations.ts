import { readAnnotation, type PageEntry } from './catalog.ts'
import { parseAnnotations } from './page-document.ts'
import { matchesScan, type ScanAnnotations } from './scan-annotations.ts'

export type AnnotationResult = { page: number; data: ScanAnnotations | null; status: string; etag?: string }

export async function loadAnnotations(entry: PageEntry, resource: (path: string) => string,
  signal: AbortSignal, previous?: AnnotationResult): Promise<AnnotationResult> {
  const { annotation, page } = entry
  const empty = (status: string) => ({ page, status, data: null })
  if (!entry.image) return empty('暫無原圖')
  if (!annotation) return empty('此頁暫無標註')
  try {
    const headers = previous?.etag ? { 'If-None-Match': previous.etag } : undefined
    const response = await fetch(resource(annotation), { signal, headers })
    if (response.status === 304 && previous?.etag && previous.data && matchesScan(previous.data, entry)) return previous
    if (response.status === 404 || response.headers.get('content-type')?.includes('text/html'))
      return empty('此頁暫無標註')
    if (!response.ok) return empty('標註讀取失敗')
    const data = parseAnnotations(await readAnnotation(response, annotation), page)
    if (!matchesScan(data, entry)) return empty('標註與原圖不符')
    if (!data.ocr && !data.content && !Object.entries(data.shapes).some(([key, items]) => key !== 'tail' && items.length))
      return empty('此頁暫無標註')
    const etag = /\bno-store\b/i.test(response.headers.get('cache-control') ?? '')
      ? undefined : response.headers.get('etag') ?? undefined
    return { page, status: '', data, etag }
  } catch {
    return empty('標註讀取失敗')
  }
}
