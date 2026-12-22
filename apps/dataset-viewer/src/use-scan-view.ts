import { useLayoutEffect, useRef, useState, type MouseEvent, type PointerEvent, type UIEvent } from 'react'
import { framePosition, pageScale, restingPosition, type ScanFit, type ScanZoom, type Size } from './scan-zoom.ts'

export const ZOOM_MIN = 0.5
// 档位的上下限；适配方式算出的比例（如小窗口上的实际尺寸）不受限。
export const ZOOM_MAX = 8
// 缩小／放大在档位间跳，相邻档位相差一到两成半；适配方式的比例落在档位之间时取相邻档。
const ZOOM_STEPS = [ZOOM_MIN, 0.67, 0.75, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 3.5, 4, 4.5, 5, 6, 7, ZOOM_MAX]
// 离当前比例不足 5% 的档位跳过：按一下几乎看不出变化（如实际尺寸的 456% 不退到 450%，而是 400%）。
const MIN_STEP = 0.05
const ZOOM_KEY = 'kangxi-dataset-scan-zoom'

export function steppedZoom(ratio: number, direction: -1 | 1) {
  const margin = ratio * MIN_STEP
  const next = direction > 0
    ? ZOOM_STEPS.find(step => step > ratio + margin)
    : ZOOM_STEPS.findLast(step => step < ratio - margin)
  // 已在最高档以上或最低档时原样返回，调用方据此禁用按钮。
  return next ?? ratio
}

function isFitMode(value: string | null): value is Exclude<ScanZoom, number> {
  return value === 'frame' || value === 'width' || value === 'actual'
}

function initialZoom(): ScanZoom {
  try {
    const stored = localStorage.getItem(ZOOM_KEY)
    if (isFitMode(stored)) return stored
    const value = Number(stored)
    return value >= ZOOM_MIN && value <= ZOOM_MAX ? value : 1
  } catch {
    return 1
  }
}

export function useScanZoom(image: Size, fit: ScanFit = 'contain', remember = true) {
  const [zoom, setZoom] = useState<ScanZoom>(remember ? initialZoom : 1)
  const [viewport, setViewport] = useState({ width: 0, height: 0 })
  const changeZoom = (value: ScanZoom) => {
    const next = typeof value === 'number' ? Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, value)) : value
    setZoom(next)
    if (!remember) return
    try { localStorage.setItem(ZOOM_KEY, String(next)) } catch { /* 当前会话仍可调整 */ }
  }
  const { scale, zoom: ratio } = pageScale(viewport, image, zoom, fit)
  const paper = { width: image.width * scale, height: image.height * scale }
  return { zoom, changeZoom, ratio, percent: Math.round(ratio * 100), viewport, setViewport, paper, fit }
}

type Position = { x: number; y: number }
type ScrollArea = Pick<HTMLElement, 'scrollWidth' | 'scrollHeight' | 'clientWidth' | 'clientHeight' | 'scrollLeft' | 'scrollTop'>

function progress(value: number, range: number) {
  return range > 0 ? Math.max(0, Math.min(1, value / range)) : 0.5
}

// 原图尺寸逐页略有变化，按各轴的可滚动距离对齐，确保两端都能到达。
export function readPosition(area: ScrollArea): Position {
  return {
    x: progress(area.scrollLeft, area.scrollWidth - area.clientWidth),
    y: progress(area.scrollTop, area.scrollHeight - area.clientHeight),
  }
}

export function applyPosition(area: ScrollArea, position: Position) {
  area.scrollLeft = position.x * Math.max(0, area.scrollWidth - area.clientWidth)
  area.scrollTop = position.y * Math.max(0, area.scrollHeight - area.clientHeight)
}

type Box = { left: number; top: number; right: number; bottom: number }

// 让滚动区域容下目标：目标已经完整落在可视范围里就不动，否则朝正中移动。两个方向各算各的，返回要滚动的距离。
export function revealScroll(target: Box, frame: Box): Position {
  const shift = (from: number, to: number, edge: number, far: number) =>
    from >= edge && to <= far ? 0 : (from + to) / 2 - (edge + far) / 2
  return {
    x: shift(target.left, target.right, frame.left, frame.right),
    y: shift(target.top, target.bottom, frame.top, frame.bottom),
  }
}

export function useScanView({ zoom, viewport, setViewport, paper }: ReturnType<typeof useScanZoom>, page: number, previewReady: boolean) {
  const scan = useRef<HTMLElement>(null)
  const render = useRef<HTMLDivElement>(null)
  const position = useRef({ x: 0.5, y: 0.5 })
  const expected = useRef(new WeakMap<HTMLElement, Position>())

  // 两栏共用扫描图面板的可用尺寸，标注和排版在同一次渲染中跟随缩放。
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([{ contentRect }]) => setViewport(contentRect))
    observer.observe(scan.current!)
    return () => observer.disconnect()
  }, [setViewport])

  function restore(area: HTMLElement | null) {
    if (!area) return
    applyPosition(area, position.current)
    // 记住浏览器实际取整后的值，避免另一栏的 scroll 事件反向改写位置。
    expected.current.set(area, { x: area.scrollLeft, y: area.scrollTop })
  }

  // 待滚进可视范围的一块纸面（占纸面的比例）。标注可能先于面板尺寸就绪到达，那时纸面还没有大小；
  // 记下来，每次布局落定（面板尺寸回报、图片载入、切到排版）再补做，做到一次为止。
  const pending = useRef<Box | null>(null)

  // 把待办的那块纸面滚进扫描图面板的可视范围，排版面板跟着同步，与手动滚动同一条路。
  // 用于放大后从搜索结果跳来时：选中的那一处在面板外的话移到正中，已在面板里就不动。
  function settle() {
    const box = pending.current
    if (!box) return
    const area = scan.current
    const sheet = area?.querySelector('.scan-paper')?.getBoundingClientRect()
    // 纸面还没有尺寸：面板的可用尺寸尚未回报，留到下一次布局再滚。
    if (!area || !sheet || !sheet.width || !sheet.height) return
    pending.current = null
    const frame = area.getBoundingClientRect()
    const edge = { left: frame.left + area.clientLeft, top: frame.top + area.clientTop }
    const size = { x: area.clientWidth, y: area.clientHeight }
    const { x, y } = revealScroll({
      left: sheet.left + box.left * sheet.width, right: sheet.left + box.right * sheet.width,
      top: sheet.top + box.top * sheet.height, bottom: sheet.top + box.bottom * sheet.height,
    }, { left: edge.left, top: edge.top, right: edge.left + size.x, bottom: edge.top + size.y })
    if (!x && !y) return
    area.scrollLeft += x
    area.scrollTop += y
    position.current = readPosition(area)
    restore(render.current)
  }

  // 切换到排版后，把排版图移到原图的当前阅读位置。
  useLayoutEffect(() => {
    if (zoom === 'frame') position.current = framePosition(viewport, paper.width, page)
    else if (zoom === 'width' || (typeof zoom === 'number' && zoom <= 1)) position.current = restingPosition(viewport, paper)
    restore(scan.current)
    restore(render.current)
    settle()
  }, [zoom, viewport, paper.width, page, previewReady])

  function reveal(box: Box) {
    pending.current = box
    settle()
  }

  function onScroll({ currentTarget }: UIEvent<HTMLElement>) {
    const last = expected.current.get(currentTarget)
    expected.current.delete(currentTarget)
    if (last && last.x === currentTarget.scrollLeft && last.y === currentTarget.scrollTop) return
    position.current = readPosition(currentTarget)
    restore(currentTarget === scan.current ? render.current : scan.current)
  }

  const pan = usePanScroll()
  return {
    scan: { ref: scan, onScroll, ...pan },
    render: { ref: render, onScroll, ...pan },
    reveal,
  }
}

function usePanScroll() {
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null)
  const moved = useRef(false)

  function onPointerDown(event: PointerEvent<HTMLElement>) {
    moved.current = false
    if (event.button !== 0 || event.pointerType !== 'mouse') return
    const area = event.currentTarget
    if (area.scrollWidth <= area.clientWidth && area.scrollHeight <= area.clientHeight) return
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, left: area.scrollLeft, top: area.scrollTop }
    area.setPointerCapture(event.pointerId)
  }

  function onPointerMove(event: PointerEvent<HTMLElement>) {
    const start = drag.current
    if (!start || start.id !== event.pointerId || !event.currentTarget.hasPointerCapture(start.id)) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!moved.current && Math.hypot(dx, dy) < 3) return
    moved.current = true
    event.currentTarget.scrollTo(start.left - dx, start.top - dy)
  }

  function onLostPointerCapture() {
    drag.current = null
  }

  function onClick(event: MouseEvent<HTMLElement>) {
    // 拖动松手产生的 click 不应退出沉浸浏览。
    if (moved.current) event.stopPropagation()
  }

  return { onPointerDown, onPointerMove, onLostPointerCapture, onClick }
}
