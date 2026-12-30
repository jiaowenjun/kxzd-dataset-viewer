// 搜索结果窗口：只挂载视口及上下缓冲行。未测过的行按估算高度占位，
// 挂载后回写真实高度，滚动条长度与键盘定位按实际高度计算。
export const SEARCH_ROW_ESTIMATE = 94
export const SEARCH_ROW_OVERSCAN = 2

export interface VirtualLayout {
  offsets: number[]
  total: number
  start: number
  end: number
  top: number
  bottom: number
  viewport: number
}

export function rowOffsets(count: number, heights: ReadonlyMap<number, number>, estimate = SEARCH_ROW_ESTIMATE) {
  const offsets = [0]
  for (let index = 0; index < count; index++) {
    offsets.push(offsets[index] + (heights.get(index) ?? estimate))
  }
  return offsets
}

export function virtualLayout(
  offsets: number[],
  scrollTop: number,
  viewportHeight: number,
  overscan = SEARCH_ROW_OVERSCAN,
  minimumRows = 8,
): VirtualLayout {
  const count = offsets.length - 1
  const total = offsets[count]
  if (!count) return { offsets, total, start: 0, end: 0, top: 0, bottom: 0, viewport: viewportHeight }
  const viewport = viewportHeight > 0 ? viewportHeight : SEARCH_ROW_ESTIMATE * 6
  const top = Math.min(Math.max(0, scrollTop), Math.max(0, total - viewport))
  let low = 0
  let high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if (offsets[middle + 1] <= top) low = middle + 1
    else high = middle
  }
  const first = low
  const bottomEdge = top + viewport
  low = first
  high = count
  while (low < high) {
    const middle = (low + high) >> 1
    if (offsets[middle] < bottomEdge) low = middle + 1
    else high = middle
  }
  let end = Math.min(count, low + overscan)
  let start = Math.max(0, first - overscan)
  if (end - start < Math.min(minimumRows, count)) {
    end = Math.min(count, start + minimumRows)
    start = Math.max(0, end - minimumRows)
  }
  return {
    offsets,
    total,
    start,
    end,
    top: offsets[start],
    bottom: total - offsets[end],
    viewport,
  }
}

export function scrollForRow(layout: VirtualLayout, index: number, scrollTop: number, viewportHeight: number, center = false) {
  const count = layout.offsets.length - 1
  if (index < 0 || index >= count) return scrollTop
  const viewport = viewportHeight > 0 ? viewportHeight : layout.viewport
  const top = layout.offsets[index]
  const height = layout.offsets[index + 1] - top
  const bottom = top + height
  if (top >= scrollTop && bottom <= scrollTop + viewport) return scrollTop
  const target = center
    ? top - (viewport - height) / 2
    : top < scrollTop ? top : bottom - viewport
  return Math.min(Math.max(0, target), Math.max(0, layout.total - viewport))
}
