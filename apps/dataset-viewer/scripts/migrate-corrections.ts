import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { datasetRoot } from './paths.ts'
import { readViewerDataset } from './dataset.ts'
import { parseAnnotations } from '../src/page-document.ts'
import type { OcrText } from '../src/ocr-selection.ts'

type CorrectionRecord = {
  page: number
  pageId: string
  range: { start: number; end: number }
  original: string
  markedCellIds: string[]
  markedSpans?: [number, number][]
}

type CorrectionCollection = {
  schemaVersion: string
  rangeEncoding: string
  records: CorrectionRecord[]
}

const inputPath = process.argv[2]
if (!inputPath) throw new Error('用法：CORRECTIONS_ANNOTATION_DIR=... node scripts/migrate-corrections.ts <勘误 JSON 路径>')

const path = resolve(inputPath)
const annotationDir = process.env.CORRECTIONS_ANNOTATION_DIR
const collection = JSON.parse(readFileSync(path, 'utf8')) as CorrectionCollection
if (collection.schemaVersion !== 'kxzd-correction-record/v6'
  || collection.rangeEncoding !== 'utf-16-half-open' || !Array.isArray(collection.records)) {
  throw new Error('输入必须是有效的勘误记录 v6 JSON')
}

const pages = new Map(readViewerDataset(datasetRoot).pages.map(page => [page.page, page]))
const annotations = new Map<number, OcrText | null>()

function pageOcr(page: number, pageId: string) {
  if (annotations.has(page)) return annotations.get(page)
  const entry = pages.get(page)
  if (!annotationDir && (!entry || entry.page_id !== pageId)) throw new Error(`勘误记录页面不匹配：第 ${page} 页 ${pageId}`)
  const annotationFile = annotationDir
    ? resolve(annotationDir, `${pageId}.json.gz`)
    : entry!.annotationFile
  if (!existsSync(annotationFile)) throw new Error(`找不到第 ${page} 页标注：${annotationFile}`)
  const bytes = readFileSync(annotationFile)
  const document = JSON.parse(annotationFile.endsWith('.gz') ? gunzipSync(bytes).toString('utf8') : bytes.toString('utf8'))
  const ocr = parseAnnotations(document, page).ocr
  annotations.set(page, ocr)
  return ocr
}

function recordSpans(record: CorrectionRecord) {
  const ocr = pageOcr(record.page, record.pageId)
  if (!ocr) throw new Error(`第 ${record.page} 页没有可用 OCR`)
  if (ocr.text.slice(record.range.start, record.range.end) !== record.original) {
    throw new Error(`第 ${record.page} 页勘误 ${record.pageId} 的原文与当前 OCR 不一致`)
  }

  const spans: [number, number][] = []
  for (const id of record.markedCellIds) {
    const cell = ocr.cells.get(id)
    if (!cell) continue
    const start = Math.max(cell.start, record.range.start) - record.range.start
    const end = Math.min(cell.end, record.range.end) - record.range.start
    if (start < end) spans.push([start, end])
  }
  return spans.sort(([left], [right]) => left - right)
}

for (const record of collection.records) record.markedSpans = recordSpans(record)
collection.schemaVersion = 'kxzd-correction-record/v7'

const temporaryPath = `${path}.v7.tmp`
writeFileSync(temporaryPath, `${JSON.stringify(collection, null, 2)}\n`, { flag: 'wx' })
renameSync(temporaryPath, path)
console.log(`已迁移 ${collection.records.length} 条勘误记录至 v7：${path}`)
