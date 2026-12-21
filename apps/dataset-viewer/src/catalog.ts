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

export type DatasetIndex = { pages: PageEntry[]; version?: string; fontFormat?: 'woff2'; blank?: number[] }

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

// Only legacy manifests without a dataset-relative URL need the old deployment bucket.
export function scanPath({ page, image, preview }: PageEntry) {
  if (image && (preview || image.startsWith('images/'))) return image
  const bucket = String(Math.floor(page / 100)).padStart(3, '0')
  return `images/original/${bucket}/${pageId(page)}.jpg`
}

export type PageDirectory = Omit<DatasetIndex, 'pages'> & {
  pages: number[]
  lookup: (page: number) => Promise<PageEntry>
}

// Only fetch the relevant hundred-page bucket. Keep the original manifest for dataset consumers.
export function pageDirectory(info: Omit<PageDirectory, 'lookup'>,
  readBucket: (bucket: number) => Promise<PageEntry[]>): PageDirectory {
  const cache = new Map<number, Promise<PageEntry[]>>()
  return { ...info, async lookup(page) {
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
