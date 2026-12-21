// 数值是相对适配基准的倍数，其余是互斥的适配方式，随面板尺寸动态计算（菜单见 zoom-controls.tsx）。
export type ScanZoom = number | 'frame' | 'width' | 'actual'
// 100% 的基准：contain 整页放进面板；width 只按面板宽度适配，放不下的高度靠滚动。
export type ScanFit = 'contain' | 'width'
export type Size = { width: number; height: number }

// 第 312 页粗框约在原图 665～2965 / 3284 处。整页高取视口的 1.4 倍，
// 粗框就占约 98%，中心在纸高的 55.2% 处。无标注页也用同一比例。
const FRAME_HEIGHT_ZOOM = 1.4
const FRAME_CENTER = 0.552

export function pageScale(viewport: Size, page: Size, mode: ScanZoom, fit: ScanFit = 'contain') {
  const byWidth = viewport.width / page.width
  // 按版框、实际尺寸的比例仍以整页适配为基准，不受窄屏按宽度适配的影响；数值倍数和按宽度适配跟着基准走。
  const fitScale = fit === 'width' && mode !== 'frame' && mode !== 'actual' ? byWidth : Math.min(byWidth, viewport.height / page.height)
  // zoom 是相对基准的倍数，scale 才是原图像素到 CSS 像素的最终比例。
  const zoom = mode === 'frame'
    ? (fitScale > 0 ? viewport.height * FRAME_HEIGHT_ZOOM / (page.height * fitScale) : 1)
    // 书页与面板等宽。
    : mode === 'width' ? (fitScale > 0 ? byWidth / fitScale : 1)
    // 实际尺寸：原图一个像素占一个 CSS 像素。
    : mode === 'actual' ? (fitScale > 0 ? 1 / fitScale : 1)
    : mode
  return { fitScale, zoom, scale: fitScale * zoom }
}

// 纸面按高度适配时的宽度（已含缩放倍数）：面板再宽，纸面也只有这么宽。按宽度缩放时纸面与面板等宽，没有这个上限。
export function heightLimitedWidth(height: number, page: Size, mode: ScanZoom, fit: ScanFit = 'contain') {
  return page.width * pageScale({ width: Infinity, height }, page, mode, fit).scale
}

// 原图与右侧面板内容之间的水平留白之和不超过 room 时，每栏内容区的最大宽度；不用收窄时为 Infinity。
// 间隙里不变的部分（栏间距、两侧面板内边距）由调用方从上限里扣掉，其余就是 papers 各自两侧的留白。
// 纸面放得下时在面板里居中，留白是面板比纸面宽出的一半：按高度适配的纸面宽度固定（heightLimitedWidth），留白随面板等量增长；
// 缩小后按宽度适配的纸面宽度是面板的 zoom 倍，留白只来自缩掉的那部分。各纸面宽窄不一、两种适配的切换点不同，
// 从「都按高度适配」的一段起往下找落在段内的解。
export function paneMaxWidth(papers: readonly number[], mode: ScanZoom, room: number) {
  // 按版框、实际尺寸、按宽度缩放时纸面不随面板收窄，相当于 1 倍。
  const zoom = typeof mode === 'number' ? mode : 1
  const widths = [...papers].sort((a, b) => a - b)
  const { length: count } = widths
  // fitted 张按高度适配，宽度之和 fixed；其余按宽度适配。先按全部适配算，不行再从最宽的一张起改按宽度适配。
  let fixed = widths.reduce((sum, width) => sum + width, 0)
  for (let fitted = count; fitted > 0; fitted--) {
    const width = (2 * room + fixed) / (fitted + (count - fitted) * (1 - zoom))
    if (width >= widths[fitted - 1] / zoom) return width
    fixed -= widths[fitted - 1]
  }
  return 2 * room / (count * (1 - zoom))
}

// 没放大时的落点：放得下就居中；按宽度适配后纵向溢出，从页首开始读。
export function restingPosition(viewport: Size, paper: Size) {
  return { x: 0.5, y: paper.height > viewport.height + 1 ? 0 : 0.5 }
}

export function framePosition(viewport: Size, pageWidth: number, page: number) {
  // 第 312 页粗竖线外约有 12% 的纸边。先让出其中 11%，尽量保留另一侧的鱼尾。
  const overflow = pageWidth - viewport.width
  const trim = overflow > 0 ? Math.min(1, pageWidth * 0.11 / overflow) : 0.5
  return {
    x: page % 2 ? trim : 1 - trim,
    y: (FRAME_HEIGHT_ZOOM * FRAME_CENTER - 0.5) / (FRAME_HEIGHT_ZOOM - 1),
  }
}
