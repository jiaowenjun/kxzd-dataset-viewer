// 在未切换的 Web 发布目录生成列表资源。增量更新只读公开勘误，不修改标注和原图。
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { delimiter, dirname, join, resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { pageId, type PageEntry } from '../../src/catalog.ts'
import { makeDetailSlice, readDetailSlice, type DetailSlice } from '../../src/detail-data.ts'
import { detailFontName, scanCropName } from '../../src/list-assets.ts'
import { parseAnnotations } from '../../src/page-document.ts'
import { replacedLayout, selectionGeometry, selectionRendering, type CropBounds } from '../../src/proofread.ts'
import { resolvePuaContext, type PuaSlice } from '../../src/pua-context.ts'
import { puaIndex } from '../../src/pua-data.ts'
import { matchesScan, type ScanAnnotations } from '../../src/scan-annotations.ts'

type Correction = {
  segments?: unknown[]
  id: string
  location?: { volume?: string; radical?: string; headword?: string }
  page: number
  pageId: string
  range: PuaSlice['range']
  selectedText: string
  original: string
}
type Crop = CropBounds & { file: string; source: string; sha256: string }
type Detail = { slice: DetailSlice; file: string; fontCss: string; large: string; small: string }
type Job = { large: string; small: string; crops: Crop[]; details: Detail[] }

export function detailCharacters(data: ScanAnnotations, range: PuaSlice['range'], original?: string) {
  const geometry = selectionGeometry(data, range)
  const render = geometry && selectionRendering(data.page, geometry)
  if (!render || !data.ocr) return
  const layouts = [render.layout]
  if (original !== undefined) layouts.push(replacedLayout(render.layout, data.ocr, range, original))
  let large = ''
  let small = ''
  for (const layout of layouts) {
    for (const cell of layout.raised) large += cell.text
    for (const band of layout.bands) for (const item of band.items) {
      if (item.kind === 'large') large += item.text
      else for (const cell of item.cells) small += cell.text
    }
  }
  return { large, small }
}

export function selectionCrop(data: ScanAnnotations, range: PuaSlice['range'], text: string) {
  if (!data.ocr || !Number.isInteger(range.start) || !Number.isInteger(range.end)
    || range.start < 0 || range.end > data.ocr.text.length || range.end <= range.start
    || data.ocr.text.slice(range.start, range.end) !== text) return
  const bounds = selectionGeometry(data, range)?.scan
  if (bounds) return { ...bounds, file: scanCropName(data.sha256, bounds), sha256: data.sha256 }
}

function buildJobs(site: string, records: Correction[], full: boolean) {
  const index: { datasetVersion: string; pages: PageEntry[] } = JSON.parse(readFileSync(join(site, 'manifest.json'), 'utf8'))
  const pages = new Map(index.pages.map(entry => [entry.page, entry]))
  const jobs: Record<string, Job> = { corrections: { large: '', small: '', crops: [], details: [] } }

  function add(job: Job, page: number, detailId: string,
    select: (data: ScanAnnotations) => Pick<PuaSlice, 'range' | 'expectedText'>, correction?: Correction) {
    const entry = pages.get(page)
    const id = pageId(page)
    const source = `images/original/${String(Math.floor(page / 100)).padStart(3, '0')}/${id}.jpg`
    if (!entry || entry.original !== source || entry.annotation !== `annotations/${id}.json.gz`) return false
    const raw = gunzipSync(readFileSync(join(site, entry.annotation)))
    const data = parseAnnotations(JSON.parse(raw.toString()), page)
    if (!matchesScan(data, entry)) throw new Error('标注与原图不匹配 ' + id)
    const { range, expectedText } = select(data)
    const crop = selectionCrop(data, range, expectedText)
    if (!crop) return false
    job.crops.push({ ...crop, source })
    const file = detailFontName(detailId)
    const chars = detailCharacters(data, range, correction?.original)
    if (!file || !chars || !entry.fontCss) return false
    const place = correction?.location
    const title = [place?.volume, place?.radical, place?.headword].join('')
    const slice = makeDetailSlice(detailId, index.datasetVersion, entry, data, range)
    slice.original = correction?.original
    slice.location = place
    // 发布前按浏览器的还原路径复核字格与上下文，避免隐式空格、跨列和标题裁切发生变化。
    const restored = readDetailSlice(slice, detailId, index.datasetVersion, entry.fontCss)
    const replay = select(restored.data)
    const projection = (source: ScanAnnotations) => {
      const geometry = selectionGeometry(source, range)!
      const { cellIds, scanCells, scanPolygons } = geometry.proof
      return JSON.stringify([selectionRendering(page, geometry), geometry.focus, [...cellIds], [...scanCells], scanPolygons])
    }
    if (replay.expectedText !== expectedText || projection(restored.data) !== projection(data))
      throw new Error('详情排版不一致 ' + detailId)
    job.details.push({ file, slice, fontCss: entry.fontCss, large: chars.large + title, small: chars.small })
    return true
  }

  if (full) {
    const job: Job = jobs.pua = { large: '', small: '', crops: [], details: [] }
    for (const item of puaIndex.records) {
      job[item.font] += item.context.before + item.character + item.context.after
      if (!add(job, item.page, item.glyph_id, data => resolvePuaContext(item, data))) throw new Error('生僻字裁片无效 ' + item.glyph_id)
    }
  }
  for (const record of records) {
    const { page, range, selectedText, original } = record
    if (!Number.isSafeInteger(page) || record.pageId !== pageId(page) || !range
      || typeof selectedText !== 'string' || typeof original !== 'string') continue
    // 旧字即使不在本页新版分组字体中，也要能以小字刻体显示。
    jobs.corrections.large += original + selectedText
    jobs.corrections.small += original + selectedText
    // 跨页详情逐页加载标注，单页详情包不能代表整条记录。
    if (record.segments) continue
    if (!add(jobs.corrections, page, record.id, () => ({ range, expectedText: selectedText }), record)) {
      console.warn('跳过与当前标注不符的勘误选区', page)
    }
  }
  return jobs
}

export async function generateLists(site: string, full: boolean, snapshot?: string) {
  const response = snapshot ? undefined : await fetch('http://127.0.0.1:39315/__app/corrections', {
    signal: AbortSignal.timeout(10000),
  })
  if (response && !response.ok) throw new Error('勘误列表请求失败 ' + response.status)
  const collection = snapshot ? JSON.parse(readFileSync(snapshot, 'utf8')) : await response!.json()
  if (collection.schemaVersion !== 'kxzd-correction-record/v7' || collection.rangeEncoding !== 'utf-16-half-open'
    || !Array.isArray(collection.records)) throw new Error('勘误格式不匹配')
  const jobs = buildJobs(site, collection.records, full)
  execFileSync(process.env.FONT_PYTHON || 'python3', ['-B', join(import.meta.dirname, 'list_assets.py'), resolve(site)], {
    env: { ...process.env, PATH: dirname(process.execPath) + delimiter + process.env.PATH },
    input: JSON.stringify(jobs), stdio: ['pipe', 'inherit', 'inherit'],
  })
}
