import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { gunzipSync } from 'node:zlib'
import { pageId } from '../src/catalog.ts'
import type { CorrectionRecord } from '../src/corrections-page.tsx'
import { projectSelection, type CellSpan, type OcrText } from '../src/ocr-selection.ts'
import { parseAnnotations } from '../src/page-document.ts'

type Selection = Pick<CorrectionRecord, 'selectedText' | 'markedCellIds'> & {
  range: { start: number; end: number }
}

function matches(ocr: OcrText, { range: { start, end }, selectedText }: Selection) {
  return Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end
    && end <= ocr.text.length && ocr.text.slice(start, end) === selectedText
}

function cellText(ocr: OcrText, cell: CellSpan) {
  return ocr.text.slice(cell.start, cell.end)
}

export function rebaseCorrection<T extends Selection>(record: T, before: OcrText, after: OcrText): T {
  if (!matches(before, record)) {
    // This also permits records already submitted against the target annotations.
    if (matches(after, record)) {
      const { cellIds } = projectSelection(after, record.range)
      if (record.markedCellIds.every(id => cellIds.has(id))) return record
    }
    throw new Error('保存的选区与旧标注不匹配')
  }

  const { cellIds } = projectSelection(before, record.range)
  if (!cellIds.size || record.markedCellIds.some(id => !cellIds.has(id))) {
    throw new Error('无法核实旧选区的字格')
  }
  const pairs = [...cellIds].map(id => {
    const oldCell = before.cells.get(id)!
    const newCell = after.cells.get(id)
    if (!newCell || !isDeepStrictEqual(oldCell.points, newCell.points)) {
      throw new Error(`新标注无法核实字格 ${id} 的位置`)
    }
    return { oldCell, newCell }
  })
  const first = pairs[0]
  const last = pairs[pairs.length - 1]
  const startOffset = record.range.start - first.oldCell.start
  const endOffset = record.range.end - last.oldCell.end
  if ((startOffset > 0 && cellText(before, first.oldCell) !== cellText(after, first.newCell))
    || (endOffset < 0 && cellText(before, last.oldCell) !== cellText(after, last.newCell))) {
    throw new Error('选区端点落在已修改的字格内部')
  }

  const start = first.newCell.start + startOffset
  const end = last.newCell.end + endOffset
  const range = { ...record.range, start, end }
  const rebased = { ...record, range, selectedText: after.text.slice(start, end) }
  if (!matches(after, rebased)
    || !isDeepStrictEqual([...projectSelection(after, range).cellIds], [...cellIds])) {
    throw new Error('新选区覆盖的字格或顺序发生变化')
  }

  let oldEnd = record.range.start
  let newEnd = start
  for (const { oldCell, newCell } of pairs) {
    if (before.text.slice(oldEnd, Math.max(oldEnd, oldCell.start))
      !== after.text.slice(newEnd, Math.max(newEnd, newCell.start))) {
      throw new Error('选区内字格之间的文本发生变化')
    }
    oldEnd = oldCell.end
    newEnd = newCell.end
  }
  if (before.text.slice(oldEnd, record.range.end) !== after.text.slice(newEnd, end)) {
    throw new Error('选区末尾字格外的文本发生变化')
  }
  return rebased
}

function readPage(dir: string, record: Pick<CorrectionRecord, 'page' | 'pageId'>) {
  const file = join(dir, `${record.pageId}.json.gz`)
  const annotation = parseAnnotations(JSON.parse(gunzipSync(readFileSync(file)).toString('utf8')), record.page)
  if (!annotation.ocr) throw new Error(`没有可用 OCR：${file}`)
  return { ...annotation, ocr: annotation.ocr }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const [input, beforeDir, afterDir, output] = process.argv.slice(2)
  if (!input || !beforeDir || !afterDir || !output) {
    throw new Error('用法：node scripts/rebase-corrections.ts <勘误 JSON> <旧标注目录> <新标注目录> <输出 JSON>')
  }
  const collection = JSON.parse(readFileSync(input, 'utf8'))
  if (collection.schemaVersion !== 'kxzd-correction-record/v7'
    || collection.rangeEncoding !== 'utf-16-half-open' || !Array.isArray(collection.records)) {
    throw new Error('输入必须是有效的勘误记录 v7 JSON')
  }
  const records = collection.records.map((record: CorrectionRecord) => {
    try {
      function migrate<T extends Selection & { page: number; pageId: string }>(part: T) {
        if (pageId(part.page) !== part.pageId) throw new Error('勘误记录的页面 ID 与页码不一致')
        const before = readPage(beforeDir, part)
        const after = readPage(afterDir, part)
        if (before.sha256 !== after.sha256) throw new Error('新旧标注使用不同的扫描图')
        return rebaseCorrection(part, before.ocr, after.ocr)
      }
      if (!record.segments) return migrate(record)
      const segments = record.segments.map(part => ({ ...migrate(part), original: part.original ?? part.selectedText }))
      return { ...record, segments, range: segments[0].range, selectedText: segments.map(s => s.selectedText).join('') }
    } catch (error) {
      throw new Error(`第 ${record.page} 页 ${record.id} 迁移失败`, { cause: error })
    }
  })
  writeFileSync(output, `${JSON.stringify({ ...collection, records }, null, 2)}\n`, { flag: 'wx' })
  console.log(`已校验 ${records.length} 条勘误记录并写入 ${output}`)
}
