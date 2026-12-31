import { isLegacyBlank } from './legacy-coverage.ts'

export interface PageEntry {
  page: number
  image: string | null
  width: number | null
  height: number | null
  sha256: string | null
  // 预览图与扫描原件分开记录，标注坐标始终相对于原件。
  preview?: { width: number; height: number; sha256: string }
  annotation?: string
  annotationRevision?: string
  original?: string
  fontCss?: string
  /** Incremental releases can use merged fonts for individual reading groups. */
  smallFontFamily?: 'KxzdWydSmall'
}

export type DatasetIndex = {
  pages: PageEntry[]
  version?: string
  fontFormat?: 'woff2'
  smallFontFamily?: 'KxzdWydSmall' | 'GujiWuyingdianPlane0'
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
  if (!path.split(/[?#]/, 1)[0].endsWith('.gz')) return response.json()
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
  // 桌面端按已安装分集提供目录，正文等打开搜索菜单时再读。
  registers?: { page: number; text: string }[]
  readLeaves?: () => Promise<readonly (readonly [page: number, text: string])[]>
  lookup: (page: number) => Promise<PageEntry>
}

// 前面的卷首材料尚未经过系统人工校对。完成校对后在此放宽阅读范围并重建索引。
export const FIRST_READING_PAGE = 310

export type CoveragePage = { page: number; status: 'pending' | 'unannotated' | 'blank'; reason?: string }

export function viewerCoverageStatus({ page, status, reason }: CoveragePage) {
  return status === 'unannotated' && isLegacyBlank(page, reason) ? 'blank' : status
}

// 卷首的旧链接回到当前可读的第一页。其余链接优先使用有效页码，再尝试已保存的进度。
export function openingPage(pages: readonly number[], requested: number, saved: number) {
  if (requested > 0 && requested < FIRST_READING_PAGE) return pages[0]
  if (pages.includes(requested)) return requested
  return pages.includes(saved) ? saved : pages[0]
}

export type PageDirectoryOptions = { skipBlankPages?: boolean }

export const DEFAULT_PAGE_DIRECTORY_OPTIONS: Readonly<PageDirectoryOptions> = Object.freeze({ skipBlankPages: true })

export function visiblePageDirectory(info: Omit<PageDirectory, 'lookup'>,
  options: PageDirectoryOptions = DEFAULT_PAGE_DIRECTORY_OPTIONS): Omit<PageDirectory, 'lookup'> {
  const blank = options.skipBlankPages === false ? undefined : new Set(info.blank)
  return { ...info, pages: info.pages.filter(page => page >= FIRST_READING_PAGE && !blank?.has(page)) }
}

// Fetch a hundred-page bucket on demand.
export function pageDirectory(info: Omit<PageDirectory, 'lookup'>,
  readBucket: (bucket: number) => Promise<PageEntry[]>): PageDirectory {
  const cache = new Map<number, Promise<PageEntry[]>>()
  const allowed = new Set(info.pages)
  return { ...info, async lookup(page) {
    if (!allowed.has(page)) throw new Error(`第 ${page} 頁不在當前頁目`)
    const bucket = Math.floor(page / 100)
    let pending = cache.get(bucket)
    if (!pending) {
      pending = readBucket(bucket).catch(error => { cache.delete(bucket); throw error })
      cache.set(bucket, pending)
    }
    const entry = (await pending).find(item => item.page === page)
    if (!entry) throw new Error(`找不到第 ${page} 頁`)
    return entry
  } }
}
