export interface PageEntry {
  page: number
  image: string | null
  width: number | null
  height: number | null
  sha256: string | null
  // 预览图与扫描原件分开记录，标注坐标始终相对于原件。
  preview?: { width: number; height: number; sha256: string }
  annotation?: string
  original?: string
  fontCss?: string
}

export type DatasetIndex = {
  pages: PageEntry[]
  version?: string
  fontFormat?: 'woff2'
  /** Pages confirmed to be physically blank and therefore hidden by default. */
  blank?: number[]
  /** Pages without a formal annotation whose paper has not been confirmed blank. */
  unannotated?: number[]
}

export function scanMatchesSize(entry: PageEntry, size: { width: number; height: number }) {
  const expected = entry.preview ?? entry
  return expected.width === size.width && expected.height === size.height
}

export async function readAnnotation(response: Response, path: string) {
  if (!path.endsWith('.gz')) return response.json()
  const bytes = new Uint8Array(await response.arrayBuffer())
  // Some hosts send Content-Encoding: gzip, in which case fetch already decoded it.
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return JSON.parse(new TextDecoder().decode(bytes))
  const decoded = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'))
  return new Response(decoded).json()
}

export const pageId = (page: number) => `kwyd-${String(page).padStart(5, '0')}`

export function scanPath({ image }: PageEntry) { return image ?? '' }

export type PageDirectory = Omit<DatasetIndex, 'pages'> & {
  pages: number[]
  lookup: (page: number) => Promise<PageEntry>
}

export type PageDirectoryOptions = { skipBlankPages?: boolean }

export const DEFAULT_PAGE_DIRECTORY_OPTIONS: Readonly<PageDirectoryOptions> = Object.freeze({ skipBlankPages: true })

export function visiblePageDirectory(info: Omit<PageDirectory, 'lookup'>,
  options: PageDirectoryOptions = DEFAULT_PAGE_DIRECTORY_OPTIONS): Omit<PageDirectory, 'lookup'> {
  if (options.skipBlankPages === false || !info.blank?.length) return info
  const blank = new Set(info.blank)
  return { ...info, pages: info.pages.filter(page => !blank.has(page)) }
}

// Fetch a hundred-page bucket on demand.
export function pageDirectory(info: Omit<PageDirectory, 'lookup'>,
  readBucket: (bucket: number) => Promise<PageEntry[]>): PageDirectory {
  const cache = new Map<number, Promise<PageEntry[]>>()
  const allowed = new Set(info.pages)
  return { ...info, async lookup(page) {
    if (!allowed.has(page)) throw new Error(`第 ${page} 页不在当前页目`)
    const bucket = Math.floor(page / 100)
    let pending = cache.get(bucket)
    if (!pending) {
      pending = readBucket(bucket).catch(error => { cache.delete(bucket); throw error })
      cache.set(bucket, pending)
    }
    const entry = (await pending).find(item => item.page === page)
    if (!entry) throw new Error(`找不到第 ${page} 页`)
    return entry
  } }
}
