import { useEffect, useState } from 'react'
import { FIRST_READING_PAGE, type PageEntry } from './catalog'
import { loadAnnotations } from './load-annotations'
import { resolvePuaContext, type PuaSlice } from './pua-context'
import type { PuaOccurrence } from './pua-query'
import type { ScanAnnotations } from './scan-annotations'
import { SelectionCrops } from './selection-crops'
import { useUiText } from './ui-locale'
import type { JpegCrop } from './progressive-jpeg'
import { loadDirectory, usePageFonts } from './use-page-directory'
import { useDetailFonts } from './use-detail-fonts'

type PuaCropPage = {
  data: ScanAnnotations
  entry: PageEntry
  jpeg?: JpegCrop
}

function PuaCropAlert() {
  const t = useUiText()
  return <p className="pua-crop-message" role="alert">{t('無法還原此處的上下文')}</p>
}

export function PuaCropFigures({ item, page }: { item: PuaOccurrence; page: PuaCropPage }) {
  const t = useUiText()
  const { entry, data } = page
  const path = entry.original ?? entry.image
  if (!path || entry.page !== item.page) return <PuaCropAlert />

  let slice: PuaSlice
  try {
    slice = resolvePuaContext(item, data)
  } catch {
    return <PuaCropAlert />
  }
  return (
    <section className="pua-crop-page" data-page={item.page}>
      <SelectionCrops
        {...slice}
        pageId={item.page_id}
        mode="both"
        showTitle={false}
        showCaptions
        renderedCaption={t('渲染圖')}
        reader={{ data, jpeg: page.jpeg, scan: import.meta.env.BASE_URL + path, location: {} }}
      />
    </section>
  )
}

export function PuaCrops({ item }: { item: PuaOccurrence }) {
  const t = useUiText()
  const detail = useDetailFonts(item.glyph_id, packet => {
    try {
      const { range } = resolvePuaContext(item, packet.data)
      return range.start === packet.range.start && range.end === packet.range.end
    } catch { return false }
  })
  const fallback = detail === null
  const [result, setResult] = useState<PuaCropPage | 'error'>()

  useEffect(() => {
    if (!fallback) return
    const controller = new AbortController()
    const { signal } = controller
    const load = async () => {
      if (!Number.isInteger(item.page) || item.page < FIRST_READING_PAGE) throw new Error('頁碼不在可讀範圍')
      const directory = await loadDirectory(signal)
      if (signal.aborted) return
      const entry = await directory.lookup(item.page)
      if (signal.aborted) return
      if (entry.page !== item.page) throw new Error('找不到對應的頁面 ID')
      const { data, status } = await loadAnnotations(entry, path => import.meta.env.BASE_URL + path, signal)
      if (!data || data.page !== item.page) throw new Error(status || '頁面標註無效')
      if (!signal.aborted) setResult({ data, entry })
    }
    void load().catch(() => {
      if (!signal.aborted) setResult('error')
    })
    return () => controller.abort()
  }, [item.page, fallback])

  usePageFonts(fallback && result && result !== 'error' ? result.entry : undefined)
  if (detail) return <PuaCropFigures item={item} page={detail} />
  if (!result) return <p className="pua-crop-message" role="status">{t('正在載入對照圖…')}</p>
  if (result === 'error') return <PuaCropAlert />
  return <PuaCropFigures item={item} page={result} />
}
