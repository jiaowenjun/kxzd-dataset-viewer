import { useEffect, useMemo, useState } from 'react'
import type { Layer } from './scan-annotations.ts'

// 鱼尾栏不绘制线框。OCR 面板的开关与线框的显隐互相独立。
export type OutlineLayer = Exclude<Layer, 'tail'>
// 「线框」菜单里的勾选：显示线框时画哪几层。
export type OutlineVisibility = Partial<Record<OutlineLayer, boolean>>

const OUTLINE_KEY = 'kangxi-dataset-outline-layers'
// 默认勾选「大字」与行内格式（书名、带圈大字）；版框组的内框线和大小字行太密，默认不勾，「小字」也不勾。
export const DEFAULT_OUTLINE: OutlineVisibility = { largeGlyph: true, bookTitle: true, circledGlyph: true, seam: true, accessory: true }
// 首页 iframe 只突出一类框线，默认选择「小字」。
export const PREVIEW_OUTLINE: OutlineVisibility = { smallGlyph: true }

// 读回存的勾选：只认布尔值的层；没存过或存的不是对象时回到默认。
export function readOutline(stored: string | null): OutlineVisibility {
  const fallback = { ...DEFAULT_OUTLINE }
  if (stored === null) return fallback
  try {
    const parsed: unknown = JSON.parse(stored)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return fallback
    return Object.fromEntries(Object.entries(parsed).filter(([, on]) => typeof on === 'boolean'))
  } catch {
    return fallback
  }
}

function initialOutline(): OutlineVisibility {
  try { return readOutline(localStorage.getItem(OUTLINE_KEY)) } catch { return readOutline(null) }
}

// 隐藏时一层都不画，勾选原样保留。
// 悬停预览（preview）：只画预览的那几层，勾选和显隐都暂时让位；没有预览时照勾选和显隐画。
export function drawnLayers(enabled: OutlineVisibility, shown: boolean, preview?: readonly OutlineLayer[] | null): OutlineVisibility {
  if (preview) {
    const drawn: OutlineVisibility = {}
    for (const key of preview) drawn[key] = true
    return drawn
  }
  return shown ? enabled : {}
}

// 勾选是配置，存在浏览器里，翻页和刷新后沿用；显隐是「线框」按钮的开关，每次打开从隐藏开始。
// preview：菜单里正悬停着的那一行要画的层（分项一行是它自己，组名一行是整组），没有悬停时是 null。
export function useOutlineLayers(preview?: readonly OutlineLayer[] | null, remember = true, defaults: OutlineVisibility = DEFAULT_OUTLINE) {
  const [enabled, setEnabled] = useState(() => remember ? initialOutline() : { ...defaults })
  const [shown, setShown] = useState(!remember)
  useEffect(() => {
    if (!remember) return
    try { localStorage.setItem(OUTLINE_KEY, JSON.stringify(enabled)) } catch { /* 当前会话仍可调整 */ }
  }, [enabled, remember])
  const visible = useMemo(() => drawnLayers(enabled, shown, preview), [enabled, shown, preview])
  return { enabled, setEnabled, shown, setShown, toggle: () => setShown(current => !current), visible }
}
