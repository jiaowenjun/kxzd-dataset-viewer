import { useEffect, useLayoutEffect, useState } from 'react'
import type { PageEntry } from './catalog'
import { detailFontName, hasListAssets } from './list-assets'
import { usePageFonts } from './use-page-directory'

type DetailFonts = { fontCss: string; faces: FontFace[] }

// 两种字号共用一次传输。先在文档外解码，避免切换详情时看到上一个选区的字形。
async function loadDetailFonts(file: string, signal: AbortSignal): Promise<DetailFonts> {
  const response = await fetch(import.meta.env.BASE_URL + 'list-assets/' + file, { signal })
  if (!response.ok) throw new Error('详情字体不可用')
  const bundle = await response.json()
  const faces: FontFace[] = []
  for (const kind of ['large', 'small'] as const) {
    if (bundle[kind] === undefined) continue
    const bytes = Uint8Array.from(atob(bundle[kind]), c => c.charCodeAt(0))
    faces.push(new FontFace(kind === 'large' ? 'GujiDetailLarge' : 'GujiDetailSmall', bytes))
  }
  if (!faces.length || typeof bundle.fontCss !== 'string') throw new Error('详情字体格式不符')
  await Promise.all(faces.map(face => face.load()))
  return { faces, fontCss: bundle.fontCss }
}

export function useDetailFonts(id: string | undefined, entry: PageEntry | undefined) {
  const file = id && hasListAssets() ? detailFontName(id) : undefined
  const [result, setResult] = useState<{ file: string; fonts?: DetailFonts }>()
  useEffect(() => {
    if (!file) return
    const controller = new AbortController()
    let current = true
    const timeout = setTimeout(() => controller.abort(), 6000)
    void loadDetailFonts(file, controller.signal).then(fonts => {
      if (current) setResult({ file, fonts })
    }, () => {
      if (current) setResult({ file })
    }).finally(() => clearTimeout(timeout))
    return () => { current = false; clearTimeout(timeout); controller.abort() }
  }, [file])

  // 详情包和目录同时请求。确认目录指向同一批源字体后才能挂载，否则走已有的逐页回退。
  const ready = result && result.file === file ? result : undefined
  const fonts = ready?.fonts && entry?.fontCss?.replace(/^\.\//, '') === ready.fonts.fontCss ? ready.fonts : undefined
  useLayoutEffect(() => {
    if (!fonts) return
    for (const face of fonts.faces) document.fonts.add(face)
    return () => { for (const face of fonts.faces) document.fonts.delete(face) }
  }, [fonts])
  usePageFonts(!file || (ready && !fonts) ? entry : undefined)
}
