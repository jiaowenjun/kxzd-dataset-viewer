export type OcrMode = 'text' | 'layout'
export type OcrPanel = { mode: OcrMode; visible: boolean }
export type PreviewOcrState = { selected: OcrMode | null; available: boolean }

export const SELECT_PREVIEW_OCR = 'kxzd-preview-ocr-select'
const PREVIEW_OCR_STATE = 'kxzd-preview-ocr-state'

export function selectOcrMode(current: OcrPanel, mode: OcrMode): OcrPanel {
  return { mode, visible: !current.visible || current.mode !== mode }
}

export function readOcrRequest(value: unknown): OcrMode | undefined {
  if (!value || typeof value !== 'object') return
  const { type, mode } = value as { type?: unknown; mode?: unknown }
  if (type === SELECT_PREVIEW_OCR && (mode === 'text' || mode === 'layout')) return mode
}

export function createOcrStateMessage(panel: OcrPanel, available: boolean) {
  return { type: PREVIEW_OCR_STATE, selected: available && panel.visible ? panel.mode : null, available }
}

export function readOcrStateMessage(value: unknown): PreviewOcrState | undefined {
  if (!value || typeof value !== 'object') return
  const { type, selected, available } = value as { type?: unknown; selected?: unknown; available?: unknown }
  if (type !== PREVIEW_OCR_STATE || typeof available !== 'boolean') return
  if (selected === 'text' || selected === 'layout' || selected === null) return { selected, available }
}
