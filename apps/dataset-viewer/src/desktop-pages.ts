import type { PageDirectory, PageEntry } from './catalog.ts'
import { loadAnnotations, type AnnotationResult } from './load-annotations.ts'
import { checkedJpeg, singleRequest } from './originals.ts'

export type DesktopPage = {
  entry: PageEntry
  scan: HTMLImageElement | null
  annotations: AnnotationResult
}

type RecentPage = { blob?: Blob; annotations?: AnnotationResult }

async function decodeScan(entry: PageEntry, path: string, signal: AbortSignal, speculative: boolean, cached?: Blob) {
  if (!entry.image) return null
  let blob = cached
  let reusable = !!cached
  if (!blob) {
    const response = await fetch(path, { signal, priority: speculative ? 'low' : 'high' })
    if (!response.ok) return null
    blob = await response.blob()
    const digest = entry.preview?.sha256 ?? entry.sha256
    await checkedJpeg(blob, digest)
    const policy = response.headers.get('cache-control') ?? ''
    reusable = !!digest && /\bimmutable\b/i.test(policy) && !/\bno-store\b/i.test(policy) && blob.size <= 8 * 1024 * 1024
  }
  signal.throwIfAborted()
  const url = URL.createObjectURL(blob)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    return { img, blob: reusable ? blob : undefined }
  } finally {
    // The decoded element itself is mounted. No second src assignment or HTTP cache hit is needed.
    URL.revokeObjectURL(url)
  }
}

// The current page belongs to React. Only one other page may be in flight or ready to turn to.
export function desktopPages(directory: PageDirectory, base: string, dataset?: string) {
  function resource(path: string, digest?: string | null) {
    if (!dataset) return base + path
    const params = new URLSearchParams({ dataset })
    if (digest) params.set('sha256', digest)
    return base + path + (path.includes('?') ? '&' : '?') + params
  }
  // WKWebView can evict even immutable files. Keep compressed bytes, never three decoded
  // images. Every revisit still validates the annotation with the current dataset.
  const recent = new Map<PageEntry, RecentPage>()
  const queue = singleRequest<number, DesktopPage>(async (page, signal, speculative) => {
    const entry = await directory.lookup(page)
    signal.throwIfAborted()
    // A stalled volume should not keep the other pane waiting indefinitely.
    const io = new AbortController()
    const abort = () => io.abort()
    signal.addEventListener('abort', abort, { once: true })
    const timer = setTimeout(abort, 15_000)
    const path = resource(entry.image ?? '', entry.preview?.sha256 ?? entry.sha256)
    const cached = recent.get(entry)
    const [decoded, annotations] = await Promise.all([
      decodeScan(entry, path, io.signal, speculative, cached?.blob).catch(() => null),
      loadAnnotations(entry, resource, io.signal, cached?.annotations),
    ]).finally(() => {
      clearTimeout(timer)
      signal.removeEventListener('abort', abort)
    })
    signal.throwIfAborted()
    const scan = decoded?.img ?? null
    if (io.signal.aborted && !scan && !annotations.data) throw new Error(`第 ${page} 页读取超时，请重试`)
    recent.delete(entry)
    recent.set(entry, {
      blob: decoded?.blob,
      annotations: annotations.etag && annotations.data ? annotations : undefined,
    })
    if (recent.size > 3) recent.delete(recent.keys().next().value!)
    // A transient disk error during prefetch must not become a cached failure.
    if (speculative && ((!scan && entry.image) || annotations.status === '标注读取失败')) queue.retain()
    return { entry, scan, annotations }
  })
  return queue
}
