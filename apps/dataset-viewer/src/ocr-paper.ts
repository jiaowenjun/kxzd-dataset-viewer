import type { RegisterLine } from './renderer/register-line'
import type { PagePaperLayout } from './renderer/PagePaper'
import { thickFrame } from './renderer/thick-frame.ts'
import { heightLimitedWidth, pageScale, paneMaxWidth, type ScanFit, type ScanZoom, type Size } from './scan-zoom.ts'

// 固定取自 data/子集/labels/annotations/kwyd-00312.json 的 image 和 frame_annotation.bbox_xyxy。
// 渲染纸面按它适配，与当页原图的尺寸略有出入。
export const sheetScan = { width: 1891, height: 3284 }
const thin = { top: 693.914, width: 1607.072 - 77.544, height: 2932.585 - 693.914 }

export function widePaneLimits(height: number, page: Size, zoom: ScanZoom, room: number) {
  const scan = heightLimitedWidth(height, page, zoom)
  const sheet = heightLimitedWidth(height, sheetScan, zoom)
  // 两种 OCR 视图始终共用同一组纸面计算，切换时不改变两栏的几何位置。
  const paneMax = paneMaxWidth([scan, sheet], zoom, room)
  // 100% 时纯文本卡片与排版纸张等宽，其余缩放仍让卡片铺满右栏。
  return { paneMax, textMax: zoom === 1 ? sheet : undefined }
}

export function ocrPaper(
  viewport: { width: number; height: number },
  page: number,
  { cols, rows }: { cols: number; rows: number },
  register: RegisterLine | null,
  mode: ScanZoom = 1,
  fit: ScanFit = 'contain',
) {
  const { fitScale, scale, zoom } = pageScale(viewport, sheetScan, mode, fit)
  const width = thin.width * scale
  const height = thin.height * scale
  // 矩阵四边各有 1px 细线，字格只分配框内的空间。
  const unit = (width - 2) / cols
  const frame = thickFrame(page, sheetScan.width * fitScale, (thin.width * fitScale - 2) / 16)
  if (!frame) return null
  // 线宽、间隙和鱼尾几何来自适配尺寸，整体乘缩放比例以保持与扫描图一致。
  frame.thickness *= zoom
  frame.gap *= zoom
  frame.register.width *= zoom
  frame.register.lead *= zoom
  frame.register.tall *= zoom
  frame.register.short *= zoom
  frame.register.tail *= zoom
  if (register) frame.register.lower = register

  // 鱼尾占一小列，只有对侧有竖粗线。上下各留一道粗线及间隙。
  const edge = frame.gap + frame.thickness
  const tail = frame.register.width
  const paper: PagePaperLayout = {
    width: width + tail + edge,
    minHeight: height + 2 * edge,
    padding: frame.side === 'right'
      ? { top: edge, left: tail, right: edge }
      : { top: edge, left: edge, right: tail },
    unit,
    unitV: (height - 2) / rows,
    registerUnit: (height - 2) / 24,
    frame,
  }
  // 纸面留白独立于版框，保持第 312 页的上沿位置，鱼尾贴装订侧。
  const sheet = {
    width: sheetScan.width * scale,
    height: sheetScan.height * scale,
    paddingTop: thin.top * scale - edge,
    paddingLeft: frame.side === 'left' ? sheetScan.width * scale - paper.width : 0,
    '--ocr-frame-height': `${height}px`,
  }
  return { paper, sheet }
}
