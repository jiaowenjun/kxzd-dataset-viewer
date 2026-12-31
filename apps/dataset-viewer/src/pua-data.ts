import rawStatistics from '../../../pua-character-statistics.json' with { type: 'json' }
import { FIRST_READING_PAGE } from './catalog.ts'
import { fontFiles } from './font-files.ts'
import type { PuaOccurrence } from './pua-query.ts'

export type PuaCounts = { distinct: number; occurrences: number }
export type PuaIndex = {
  records: PuaOccurrence[]
  pages: number
  all: PuaCounts
  large: PuaCounts
  small: PuaCounts
  shared: string[]
}

type PuaSource = Omit<PuaOccurrence, 'font' | 'order'>
type PuaStatistics = {
  large_font: { items: PuaSource[] }
  small_wuyingdian_font: { items: PuaSource[] }
}

const statistics = rawStatistics as PuaStatistics
// 统计快照记录的是 v0.0.6 的分平面文件名，检索和字形分组按当前字号映射。
const [largeFile, smallFile] = fontFiles
const sourceRecords: PuaOccurrence[] = [
  ...statistics.large_font.items.map(item => ({ ...item, font: 'large' as const, font_file: largeFile, order: 0 })),
  ...statistics.small_wuyingdian_font.items.map(item => ({ ...item, font: 'small' as const, font_file: smallFile, order: 0 })),
].sort((a, b) => a.page - b.page).map((item, order) => ({ ...item, order }))

export function buildPuaIndex(rows: readonly PuaOccurrence[]): PuaIndex {
  const records = rows.filter(row => row.page >= FIRST_READING_PAGE)
  const codepoints = (font?: PuaOccurrence['font']) => new Set(
    records.filter(row => !font || row.font === font).map(row => row.codepoint),
  )
  const large = codepoints('large')
  const small = codepoints('small')
  return {
    records,
    pages: new Set(records.map(row => row.page)).size,
    all: { distinct: codepoints().size, occurrences: records.length },
    large: { distinct: large.size, occurrences: records.filter(row => row.font === 'large').length },
    small: { distinct: small.size, occurrences: records.filter(row => row.font === 'small').length },
    shared: [...large].filter(codepoint => small.has(codepoint)),
  }
}

export const puaIndex = buildPuaIndex(sourceRecords)
