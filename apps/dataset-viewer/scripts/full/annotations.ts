import { datasetIndex, readViewerDataset } from '../dataset.ts'
import { datasetRoot } from '../paths.ts'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { gzipSync } from 'node:zlib'
import { pageId } from '../../src/catalog.ts'
import { parseAnnotations } from '../../src/page-document.ts'
import { matchesScan } from '../../src/scan-annotations.ts'

const out = resolve(process.argv[2])
const source = readViewerDataset(datasetRoot)
const index = datasetIndex(source)
const entries = new Map(index.pages.map(entry => [entry.page, entry]))
const pages = source.pages
const blank = pages.filter(page => page.coverageStatus === 'blank').map(page => page.page)
const unannotated = pages.filter(page => page.coverageStatus === 'unannotated').map(page => page.page)
const pending = pages.filter(page => page.coverageStatus === 'pending').map(page => page.page)
const covers: number[] = []
const skip = new Set([...blank, ...unannotated, ...pending])
const stats = { start: pages[0].page, end: pages.at(-1)!.page, pages: [] as number[], blank, unannotated, pending,
  sourceImages: {} as Record<number, { path: string; width: number; height: number; sha256: string }>,
  covers, glyphs: 0, cells: 0, missingFrame: [] as number[], missingLayout: [] as number[],
  missingOCR: [] as number[], missingGeometry: [] as number[] }
const large = new Set<string>([' '])
const small = new Set<string>('康熙字典 　')
const dest = join(out, 'site/annotations')
const lock = JSON.parse(readFileSync(new URL('../../../../dataset.lock.json', import.meta.url), 'utf8'))
const version = lock.dataset.releaseVersion ?? lock.dataset.sourceCommit.slice(0, 12)
mkdirSync(dest, { recursive: true })
for (const sourcePage of pages) {
  const page = sourcePage.page
  if (skip.has(page)) continue
  const entry = entries.get(page)!
  if (!sourcePage.image || !sourcePage.imageUrl) throw new Error('已标注页缺少原图 ' + page)
  const name = pageId(page) + '.json'
  const bytes = readFileSync(sourcePage.annotationFile)
  const doc = JSON.parse(bytes.toString())
  const data = parseAnnotations(doc, page)
  if (!matchesScan(data, entry) || doc.image.path !== sourcePage.image.path
    || !/^[0-9a-f]{64}$/.test(doc.provenance.source_text_sha256))
    throw new Error('标注与原图或转写不一致 ' + page)
  if (doc.page_content?.kind === 'blank_leaf') blank.push(page)
  if (doc.page_content?.kind?.endsWith('_cover')) covers.push(page)
  if (!doc.page_content && !data.layout) stats.missingLayout.push(page)
  if (!doc.page_content && !data.ocr) stats.missingOCR.push(page)
  if (!doc.page_content && !data.shapes.frame.length) stats.missingFrame.push(page)
  if (!doc.page_content && !data.shapes.smallGlyph.length && !data.shapes.largeGlyph.length) stats.missingGeometry.push(page)
  stats.pages.push(page)
  stats.sourceImages[page] = {
    path: sourcePage.imageUrl,
    width: sourcePage.image.width,
    height: sourcePage.image.height,
    sha256: sourcePage.image.sha256,
  }
  stats.glyphs += doc.glyphs.length
  stats.cells += doc.cells.length
  for (const ch of doc.transcription.replace(/\s/gu, '') + Object.values(data.layout?.register ?? {}).join('')) small.add(ch)
  for (const seam of doc.seams ?? []) for (const ch of seam.text) small.add(ch)
  for (const g of doc.glyphs) if (g.size_class === 'large') for (const ch of g.text) large.add(ch)
  writeFileSync(join(dest, name + '.gz'), gzipSync(bytes, { level: 7 }))
}
writeFileSync(join(out, 'audit.json'), JSON.stringify({ ...stats, datasetVersion: version }))
for (const [name, chars] of Object.entries({large, small}))
  writeFileSync(join(out, name + '.txt'), [...chars].join(''))
console.log({ ...stats, pages: stats.pages.length, blank: stats.blank.length, covers: stats.covers.length,
  large: large.size, small: small.size })
