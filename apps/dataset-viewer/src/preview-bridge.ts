export type OcrMode = 'text' | 'layout'
export type OcrPanel = { mode: OcrMode; visible: boolean }
export type PreviewOcrState = { selected: OcrMode | null; available: boolean }
export const PREVIEW_OUTLINE_MODES = ['largeGlyph', 'smallGlyph', 'bookTitle'] as const
export type PreviewOutlineMode = typeof PREVIEW_OUTLINE_MODES[number]
export type PreviewOutlineState = { selected: PreviewOutlineMode | null; available: PreviewOutlineMode[] }
export type ViewerMode = 'web' | 'desktop' | 'preview'

export function resolveViewerMode(desktop: boolean, embeddedPreview: boolean): ViewerMode {
  if (embeddedPreview) return 'preview'
  return desktop ? 'desktop' : 'web'
}

export function usesDesktopPageLoading(mode: ViewerMode, desktopHost: boolean): boolean {
  return mode === 'desktop' || (mode === 'preview' && desktopHost)
}

export const SELECT_PREVIEW_OCR = 'kxzd-preview-ocr-select'
export const SELECT_PREVIEW_OUTLINE = 'kxzd-preview-outline-select'
const PREVIEW_OCR_STATE = 'kxzd-preview-ocr-state'
const PREVIEW_OUTLINE_STATE = 'kxzd-preview-outline-state'

const isPreviewOutlineMode = (value: unknown): value is PreviewOutlineMode =>
  PREVIEW_OUTLINE_MODES.includes(value as PreviewOutlineMode)

export function selectOcrMode(current: OcrPanel, mode: OcrMode): OcrPanel {
  return { mode, visible: !current.visible || current.mode !== mode }
}

export function initialOcrPanel(preview: boolean): OcrPanel {
  return { mode: 'layout', visible: !preview }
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

export function readOutlineRequest(value: unknown): PreviewOutlineMode | undefined {
  if (!value || typeof value !== 'object') return
  const { type, mode } = value as { type?: unknown; mode?: unknown }
  if (type === SELECT_PREVIEW_OUTLINE && isPreviewOutlineMode(mode)) return mode
}

export function createOutlineStateMessage(selected: PreviewOutlineMode | null, available: readonly PreviewOutlineMode[]) {
  return { type: PREVIEW_OUTLINE_STATE, selected: available.includes(selected as PreviewOutlineMode) ? selected : null, available }
}

export function readOutlineStateMessage(value: unknown): PreviewOutlineState | undefined {
  if (!value || typeof value !== 'object') return
  const { type, selected, available } = value as { type?: unknown; selected?: unknown; available?: unknown }
  if (type !== PREVIEW_OUTLINE_STATE || !Array.isArray(available) ||
    !available.every(isPreviewOutlineMode) || (selected !== null && !isPreviewOutlineMode(selected))) return
  if (selected === null || available.includes(selected)) return { selected, available }
}
