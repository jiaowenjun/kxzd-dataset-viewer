type Box = { left: number; right: number; top: number; bottom: number }
type Size = { width: number; height: number }
type Point = { x: number; y: number }
type MenuOrientation = 'horizontal' | 'vertical'
const margin = 8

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

// 手柄圆点在选区外侧，细线贴住端点。竖排从右向左读，首格上沿向右伸，末格下沿向左伸。
export function handlePosition(rect: Box, clip: Box, orientation: MenuOrientation, start: boolean) {
  const horizontal = orientation === 'horizontal'
  const x = start ? (horizontal ? rect.left : rect.right) : (horizontal ? rect.right : rect.left)
  const y = start ? rect.top : rect.bottom
  if (x < clip.left || x > clip.right || y < clip.top || y > clip.bottom) return null
  const offset = start ? 9 : -9
  return {
    x: horizontal ? x : x + offset,
    y: horizontal ? y - offset : y,
    length: horizontal ? rect.bottom - rect.top : rect.right - rect.left,
  }
}

export function menuPosition(anchor: Box, menu: Size, viewport: Size, orientation: MenuOrientation, handles: Point[] = []) {
  // 文本镜像测量的是字面，原生选区底色还包括上下行距。
  const gap = handles.length ? 34 : orientation === 'horizontal' ? 19 : 14
  const x = (anchor.left + anchor.right) / 2
  const y = (anchor.top + anchor.bottom) / 2
  const maxLeft = viewport.width - menu.width - margin
  const maxTop = viewport.height - menu.height - margin
  // 长选区可能占满整个面板。菜单贴边还会遮住手柄时，沿纵向让开圆点及其触控范围。
  function avoidHandles(left: number, top: number) {
    const clearance = 22
    const nearby = handles.filter(h => h.x > left - clearance && h.x < left + menu.width + clearance)
    const free = (y: number) => nearby.every(h => h.y <= y - clearance || h.y >= y + menu.height + clearance)
    if (free(top)) return top
    const options = nearby.flatMap(h => [h.y - clearance - menu.height, h.y + clearance])
    return options.filter(y => y >= margin && y <= maxTop && free(y))
      .sort((a, b) => Math.abs(a - top) - Math.abs(b - top))[0] ?? top
  }
  // 优先放上方或右边。两侧都放不下就选空间较大的一侧，贴边时让尖角避开圆角。
  if (orientation === 'horizontal') {
    const above = anchor.top >= menu.height + gap + margin || anchor.top >= viewport.height - anchor.bottom
    const left = clamp(x - menu.width / 2, margin, maxLeft)
    const top = avoidHandles(left, clamp(above ? anchor.top - gap - menu.height : anchor.bottom + gap, margin, maxTop))
    return { side: above ? 'top' : 'bottom', left, top, arrow: clamp(x - left, 20, menu.width - 20) }
  }
  const space = viewport.width - anchor.right
  const right = space >= menu.width + gap + margin || space >= anchor.left
  const left = clamp(right ? anchor.right + gap : anchor.left - gap - menu.width, margin, maxLeft)
  const top = avoidHandles(left, clamp(y - menu.height / 2, margin, maxTop))
  return { side: right ? 'right' : 'left', left, top, arrow: clamp(y - top, 20, menu.height - 20) }
}

// 双指缩放后，可见窗口只占布局视口的一部分。按可见范围定位，再换回 fixed 元素的坐标。
export function visibleMenuPosition(rects: Box[], area: Box, menu: Size,
  viewport: Size & { offsetLeft: number; offsetTop: number }, orientation: MenuOrientation, handles: Point[]) {
  const { offsetLeft: x, offsetTop: y, width, height } = viewport
  const clip = visibleSelection([area], { left: x, right: x + width, top: y, bottom: y + height })
  const anchor = clip && visibleSelection(rects, clip)
  if (!anchor || width <= 2 * margin || height <= 2 * margin) return null
  // 仅当整个菜单已经放不下时缩小，保留用户放大后的字号。
  const scale = Math.min(1, (width - 2 * margin) / menu.width, (height - 2 * margin) / menu.height)
  const targets = handles.map(point => ({ x: point.x - x, y: point.y - y }))
  const position = menuPosition({
    left: anchor.left - x, right: anchor.right - x, top: anchor.top - y, bottom: anchor.bottom - y,
  }, { width: menu.width * scale, height: menu.height * scale }, viewport, orientation, targets)
  return { side: position.side, left: position.left + x, top: position.top + y, arrow: position.arrow / scale, scale }
}
