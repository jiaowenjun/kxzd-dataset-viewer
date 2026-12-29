// 生僻字页的筛选条件写在 URL 里：刷新、分享和前进后退都不丢。默认值（全部、空搜索、按页码、升序）不写入。
export const PUA_VIEW = 'pua'
export const PUA_ID_PARAM = 'pua'
export type PuaFont = 'large' | 'small'
export type PuaFontFilter = 'all' | PuaFont
export type PuaSort = 'page' | 'codepoint'
export type PuaOrder = 'asc' | 'desc'
export type PuaFilters = { font: PuaFontFilter; q: string; sort: PuaSort; order: PuaOrder }

export type PuaContext = {
  before: string
  after: string
  complete: boolean
  crosses_page_boundary: boolean
  source_pages: number[]
  with_target_marker: string
}

export type PuaOccurrence = {
  codepoint: string
  codepoint_int: number
  character: string
  page: number
  page_id: string
  collection: string
  glyph_id: string
  font_file: string
  context: PuaContext
  font: PuaFont
  order: number
}

export type PuaGroup = { codepoint: string; items: PuaOccurrence[] }

export const DEFAULT_PUA_FILTERS: PuaFilters = { font: 'all', q: '', sort: 'page', order: 'asc' }

export function defaultPuaOrder(_sort: PuaSort): PuaOrder {
  return 'asc'
}

export function readPuaFilters(params: URLSearchParams): PuaFilters {
  const font = params.get('font')
  const sort: PuaSort = params.get('sort') === 'codepoint' ? 'codepoint' : 'page'
  const order = params.get('order')
  return {
    font: font === 'large' || font === 'small' ? font : 'all',
    q: params.get('q') ?? '',
    sort,
    order: order === 'asc' || order === 'desc' ? order : defaultPuaOrder(sort),
  }
}

export function puaHref(filters?: PuaFilters, occurrenceId?: string) {
  const params = new URLSearchParams({ view: PUA_VIEW })
  if (filters?.font && filters.font !== 'all') params.set('font', filters.font)
  if (filters?.sort && filters.sort !== 'page') params.set('sort', filters.sort)
  if (filters?.order && filters.order !== defaultPuaOrder(filters.sort ?? 'page')) params.set('order', filters.order)
  const query = filters?.q.trim()
  if (query) params.set('q', query)
  if (occurrenceId) params.set(PUA_ID_PARAM, occurrenceId)
  return '?' + params
}

export function puaReaderHref(page: number, occurrenceId: string) {
  return '?' + new URLSearchParams({ page: String(page), [PUA_ID_PARAM]: occurrenceId })
}

/** 阅读页据此高亮对应字格，顶部返回按钮也沿用这个字形标识。 */
export function readPuaReaderLink(params: URLSearchParams) {
  const occurrenceId = params.get(PUA_ID_PARAM)
  const pageValue = params.get('page')
  if (!occurrenceId || !pageValue || !/^\d+$/.test(pageValue)) return
  const page = Number(pageValue)
  if (!Number.isSafeInteger(page) || page < 1) return
  return { page, occurrenceId }
}

/** 搜索码位、页码、分集、字格或上下文；每次出现仍是独立一条。 */
export function visiblePuaOccurrences(records: readonly PuaOccurrence[], { font, q, sort, order }: PuaFilters) {
  const needle = q.trim().replace(/\s+/g, '').toLowerCase()
  const byPosition = (a: PuaOccurrence, b: PuaOccurrence) => a.page - b.page || a.order - b.order
  const primary = sort === 'codepoint'
    ? (a: PuaOccurrence, b: PuaOccurrence) => a.codepoint_int - b.codepoint_int
    : (a: PuaOccurrence, b: PuaOccurrence) => a.page - b.page
  return records.filter(record => {
    if (font !== 'all' && record.font !== font) return false
    if (!needle) return true
    const hex = record.codepoint_int.toString(16)
    const fontLabel = record.font === 'large' ? '大字 大字字體' : '小字 武英殿 小字武英殿體'
    const haystack = [record.codepoint, hex, '0x' + hex, String(record.codepoint_int), record.character,
      String(record.page), record.page_id, record.collection, record.glyph_id, record.font_file, fontLabel,
      record.context.before, record.context.after, record.context.with_target_marker]
      .join('').replace(/\s+/g, '').toLowerCase()
    return haystack.includes(needle)
  }).sort((a, b) => (order === 'desc' ? -primary(a, b) : primary(a, b)) || byPosition(a, b))
}

// 先筛选排序再按码位分组。Map 保留首次出现顺序，所以页码排序时组序跟着最早/最晚页，
// 码位排序时组序跟着数值；组内沿用 rows 的行序（页码降序只影响页码主键）。
export function visiblePuaGroups(records: readonly PuaOccurrence[], filters: PuaFilters): PuaGroup[] {
  const groups = new Map<number, PuaGroup>()
  for (const item of visiblePuaOccurrences(records, filters)) {
    const existing = groups.get(item.codepoint_int)
    if (existing) existing.items.push(item)
    else groups.set(item.codepoint_int, { codepoint: item.codepoint, items: [item] })
  }
  return [...groups.values()]
}
