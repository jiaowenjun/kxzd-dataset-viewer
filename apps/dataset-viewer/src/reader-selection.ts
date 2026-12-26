import type { OcrRange } from './ocr-selection.ts'

export type ReaderSelection = { page: number; range: OcrRange; selectedText: string }

const selectionKeys = ['selectionStart', 'selectionEnd', 'selectionDirection', 'selectionText'] as const
export const CORRECTION_ID_PARAM = 'correction'

export function readerSelectionHref({ page, range, selectedText }: ReaderSelection, correctionId?: string) {
  const params = new URLSearchParams({
    page: String(page),
    selectionStart: String(range.start),
    selectionEnd: String(range.end),
    selectionDirection: range.direction ?? 'none',
    selectionText: selectedText,
  })
  if (correctionId) params.set(CORRECTION_ID_PARAM, correctionId)
  return '?' + params
}

// 勘误页的筛选条件写在 URL 里：刷新、分享和前进后退都不丢。默认值（全部、空搜索、按页码）不写入。
export type CorrectionStatusFilter = 'all' | 'unresolved' | 'resolved' | 'rejected'
export type CorrectionSort = 'page' | 'time'
export type CorrectionFilters = { status: CorrectionStatusFilter; q: string; sort: CorrectionSort }

export function readCorrectionFilters(params: URLSearchParams): CorrectionFilters {
  const status = params.get('status')
  const sort = params.get('sort')
  return {
    status: status === 'unresolved' || status === 'resolved' || status === 'rejected' ? status : 'all',
    q: params.get('q') ?? '',
    sort: sort === 'time' ? 'time' : 'page',
  }
}

export function correctionsHref(correctionId?: string, filters?: CorrectionFilters) {
  const params = new URLSearchParams({ view: 'corrections' })
  if (filters?.status && filters.status !== 'all') params.set('status', filters.status)
  if (filters?.sort && filters.sort !== 'page') params.set('sort', filters.sort)
  const query = filters?.q.trim()
  if (query) params.set('q', query)
  if (correctionId) params.set(CORRECTION_ID_PARAM, correctionId)
  return '?' + params
}

function readOffset(value: string | null) {
  if (!value || !/^\d+$/.test(value)) return
  const offset = Number(value)
  return Number.isSafeInteger(offset) ? offset : undefined
}

export function readReaderSelection(params: URLSearchParams): ReaderSelection | null {
  const page = readOffset(params.get('page'))
  const start = readOffset(params.get('selectionStart'))
  const end = readOffset(params.get('selectionEnd'))
  const direction = params.get('selectionDirection')
  const selectedText = params.get('selectionText')
  if (page === undefined || page < 1 || start === undefined || end === undefined || start >= end
    || selectedText?.length !== end - start
    || (direction !== 'forward' && direction !== 'backward' && direction !== 'none')) return null
  return { page, range: { start, end, direction }, selectedText }
}

export function clearReaderSelection(params: URLSearchParams) {
  for (const key of selectionKeys) params.delete(key)
  params.delete(CORRECTION_ID_PARAM)
}

export function matchingReaderRange(text: string, { range, selectedText }: ReaderSelection) {
  return range.end <= text.length && text.slice(range.start, range.end) === selectedText ? range : null
}
