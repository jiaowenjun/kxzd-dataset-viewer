import type { CropBounds } from './proofread.ts'

export type JpegCrop = CropBounds & { progressive?: { preview: number; size: number } }
type Quality = 'preview' | 'full'

export function supportsPreview(box: JpegCrop) {
  const info = box.progressive
  return info && Number.isSafeInteger(info.preview) && info.preview > 0 && info.preview <= 64_000
    && Number.isSafeInteger(info.size) && info.preview < info.size && info.size <= 16_000_000
    && typeof createImageBitmap === 'function' && typeof ReadableStream === 'function'
}

// 预览只解码收到的完整扫描段。原始字节继续累积，完整图无需第二个请求。
export async function drawProgressive(url: string, box: JpegCrop, signal: AbortSignal,
  paint: (image: ImageBitmap, quality: Quality) => void) {
  if (!box.progressive || !supportsPreview(box)) throw new Error('无效的渐进裁片')
  const { preview, size } = box.progressive
  const response = await fetch(url, { signal, priority: 'high' })
  if (!response.ok || !response.body) throw new Error('渐进裁片不可用')
  const reader = response.body.getReader()
  const data = new Uint8Array(size)
  let received = 0
  let finished = false

  async function decode(blob: Blob, quality: Quality) {
    const image = await createImageBitmap(blob)
    try {
      if (signal.aborted || (quality === 'preview' && finished)) return
      if (image.width !== box.width || image.height !== box.height) throw new Error('渐进裁片尺寸不符')
      paint(image, quality)
    } finally { image.close() }
  }

  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      const previous = received
      data.set(value, previous)
      received += value.length
      if (previous < preview && received >= preview && received < size) {
        // 临时补 JPEG 结束标记。预览解码失败不影响原图，也不阻塞后续读取。
        const blob = new Blob([data.subarray(0, preview), new Uint8Array([0xff, 0xd9])], { type: 'image/jpeg' })
        void decode(blob, 'preview').catch(() => {})
      }
    }
  } finally {
    finished = true
    reader.releaseLock()
  }
  if (received !== size || data[size - 2] !== 0xff || data[size - 1] !== 0xd9)
    throw new Error('渐进裁片不完整')
  await decode(new Blob([data], { type: 'image/jpeg' }), 'full')
}
