import { useEffect, useLayoutEffect, useState } from 'react'
import { prioritizeDetail } from './list-font-priority'
import { readDetailSlice } from './detail-data'
import { detailFontName, hasListAssets } from './list-assets'

type Detail = ReturnType<typeof readDetailSlice>
type ReadyDetail = Detail & { faces: FontFace[] }

// 同一份发布快照里的单页目录项、裁片所需标注和两种字号一次到达。
async function loadDetail(id: string, file: string, signal: AbortSignal): Promise<ReadyDetail> {
  const response = await fetch(import.meta.env.BASE_URL + 'list-assets/' + file, { signal, priority: 'high' })
  if (!response.ok) throw new Error('详情包不可用')
  const bundle = await response.json()
  const detail = readDetailSlice(bundle.slice, id, 'v' + import.meta.env.VITE_DATASET_VERSION, bundle.fontCss)
  const faces: FontFace[] = []
  for (const kind of ['large', 'small'] as const) {
    if (bundle[kind] === undefined) continue
    const bytes = Uint8Array.from(atob(bundle[kind]), c => c.charCodeAt(0))
    faces.push(new FontFace(kind === 'large' ? 'GujiDetailLarge' : 'GujiDetailSmall', bytes))
  }
  if (!faces.length) throw new Error('详情字体格式不符')
  await Promise.all(faces.map(face => face.load()))
  return { ...detail, faces }
}

// undefined 仍在请求，null 表示应走原有目录、整页标注和分组字体的回退路径。
export function useDetailFonts(id: string | undefined, matches: (detail: Detail) => boolean) {
  const file = id && hasListAssets() ? detailFontName(id) : undefined
  const [result, setResult] = useState<{ file: string; detail: ReadyDetail | null }>()
  useEffect(() => {
    if (!file || !id) return
    const controller = new AbortController()
    let current = true
    const timeout = setTimeout(() => controller.abort(), 6000)
    void loadDetail(id, file, controller.signal).then(detail => {
      if (current) setResult({ file, detail })
    }, () => {
      if (current) setResult({ file, detail: null })
    }).finally(() => clearTimeout(timeout))
    return () => { current = false; clearTimeout(timeout); controller.abort() }
  }, [file, id])

  const candidate = !file ? null : result?.file === file ? result.detail : undefined
  const ready = candidate && !matches(candidate) ? null : candidate
  useLayoutEffect(() => ready === undefined ? prioritizeDetail() : undefined, [ready])
  useLayoutEffect(() => {
    if (!ready) return
    for (const face of ready.faces) document.fonts.add(face)
    return () => { for (const face of ready.faces) document.fonts.delete(face) }
  }, [ready])
  return ready
}
