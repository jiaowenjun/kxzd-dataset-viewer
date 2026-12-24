import type { OcrRange } from './ocr-selection.ts'

export type ReaderSelection = { page: number; range: OcrRange; selectedText: string }

const selectionKeys = ['selectionStart', 'selectionEnd', 'selectionDirection', 'selectionText'] as const

export function readerSelectionHref({ page, range, selectedText }: ReaderSelection) {
  return '?' + new URLSearchParams({
    page: String(page),
    selectionStart: String(range.start),
    selectionEnd: String(range.end),
    selectionDirection: range.direction ?? 'none',
    selectionText: selectedText,
  })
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
}

export function matchingReaderRange(text: string, { range, selectedText }: ReaderSelection) {
  return range.end <= text.length && text.slice(range.start, range.end) === selectedText ? range : null
}
