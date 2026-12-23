type Box = { left: number; right: number; top: number; bottom: number }
type Size = { width: number; height: number }
type MenuOrientation = 'horizontal' | 'vertical'

// 逐行、逐格裁到滚动区。先合并再裁剪会把已经滚出面板的行宽也算进去。
export function visibleSelection(rects: Box[], clip: Box): Box | null {
  let bounds: Box | null = null
  for (const rect of rects) {
    const left = Math.max(rect.left, clip.left)
    const right = Math.min(rect.right, clip.right)
    const top = Math.max(rect.top, clip.top)
    const bottom = Math.min(rect.bottom, clip.bottom)
    if (left >= right || top >= bottom) continue
    if (!bounds) bounds = { left, right, top, bottom }
    else {
      bounds.left = Math.min(bounds.left, left)
      bounds.right = Math.max(bounds.right, right)
      bounds.top = Math.min(bounds.top, top)
      bounds.bottom = Math.max(bounds.bottom, bottom)
    }
  }
  return bounds
}

function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(value, max))
}

export function menuPosition(anchor: Box, menu: Size, viewport: Size, orientation: MenuOrientation) {
  // 文本镜像测量的是字面，原生选区底色还包括上下行距。
  const gap = orientation === 'horizontal' ? 19 : 14
  const margin = 8
  const x = (anchor.left + anchor.right) / 2
  const y = (anchor.top + anchor.bottom) / 2
  const maxLeft = viewport.width - menu.width - margin
  const maxTop = viewport.height - menu.height - margin
  // 优先放上方或右边。两侧都放不下就选空间较大的一侧，贴边时让尖角避开圆角。
  if (orientation === 'horizontal') {
    const above = anchor.top >= menu.height + gap + margin || anchor.top >= viewport.height - anchor.bottom
    const left = clamp(x - menu.width / 2, margin, maxLeft)
    const top = clamp(above ? anchor.top - gap - menu.height : anchor.bottom + gap, margin, maxTop)
    return { side: above ? 'top' : 'bottom', left, top, arrow: clamp(x - left, 20, menu.width - 20) }
  }
  const space = viewport.width - anchor.right
  const right = space >= menu.width + gap + margin || space >= anchor.left
  const left = clamp(right ? anchor.right + gap : anchor.left - gap - menu.width, margin, maxLeft)
  const top = clamp(y - menu.height / 2, margin, maxTop)
  return { side: right ? 'right' : 'left', left, top, arrow: clamp(y - top, 20, menu.height - 20) }
}
