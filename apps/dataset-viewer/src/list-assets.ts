import type { CropBounds } from './proofread.ts'

// 同一原图、同一整数矩形始终是同一张裁片。标注或选区改变时由浏览器重新算坐标。
export function scanCropName(sha256: string, { x, y, width, height }: CropBounds) {
  if (!/^[0-9a-f]{64}$/.test(sha256) || ![x, y, width, height].every(Number.isSafeInteger)
    || x < 0 || y < 0 || width < 1 || height < 1) throw new Error('无效扫描裁片')
  return `${sha256}-${x}-${y}-${width}-${height}.webp`
}

// 只有配齐列表资源的 Web 部署才注入此标记。桌面、开发站、离线版继续用自己的字体和整页扫描。
export function hasListAssets() {
  return typeof document !== 'undefined' && !!document.querySelector('meta[name="kxzd-list-assets"]')
}

// 使用勘误记录或生僻字的稳定 ID，点击时一次读取目录项、选区标注和字体。
export function detailFontName(id: string) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,160}$/.test(id)) return
  return `detail-${id}.json`
}
