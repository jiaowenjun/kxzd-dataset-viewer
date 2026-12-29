import { useEffect, useState } from 'react'
import { FIRST_READING_PAGE, pageId, type PageEntry } from './catalog'
import { loadAnnotations } from './load-annotations'
import { resolvePuaContext, type PuaSlice } from './pua-context'
import type { PuaOccurrence } from './pua-query'
import type { ScanAnnotations } from './scan-annotations'
import { SelectionCrops } from './selection-crops'
import { useUiText } from './ui-locale'
import { loadDirectory, usePageFonts } from './use-page-directory'

export type PuaCropPage = {
  data: ScanAnnotations
  entry: PageEntry
}

function PuaCropAlert() {
  const t = useUiText()
  return <p className="pua-crop-message" role="alert">{t('無法還原此處的上下文')}</p>
}

export function PuaCropFigures({ item, pages }: {
  item: PuaOccurrence
  pages: ReadonlyMap<number, PuaCropPage>
}) {
  const t = useUiText()
  let slices: PuaSlice[]
  try {
    slices = resolvePuaContext(item, new Map([...pages].map(([page, crop]) => [page, crop.data])))
  } catch {
    return <PuaCropAlert />
  }
  if (slices.some(slice => {
    const crop = pages.get(slice.page)
    return !crop || !(crop.entry.original ?? crop.entry.image)
  })) return <PuaCropAlert />

  return (
    <div className="pua-crops">
      {slices.map(slice => {
        const page = pages.get(slice.page)!
        const path = page.entry.original ?? page.entry.image
        return (
          <section key={slice.page} className="pua-crop-page" data-page={slice.page}>
            <h3 className="pua-crop-page__title">{t(`第 ${slice.page} 頁`)}</h3>
            <SelectionCrops
              pageId={pageId(slice.page)}
              range={slice.range}
              mode="both"
              showTitle={false}
              showCaptions
              renderedCaption={t('渲染圖')}
              markedCellIds={slice.markedCellIds}
              expectedText={slice.expectedText}
              reader={{ data: page.data, scan: import.meta.env.BASE_URL + path, location: {} }}
            />
          </section>
        )
      })}
    </div>
  )
}

function PuaPageFont({ entry }: { entry: PageEntry }) {
  usePageFonts(entry)
  return null
}

type CropState =
  | { status: 'loading' }
  | { status: 'error' }
  | { status: 'ready'; pages: Map<number, PuaCropPage> }

export function PuaCrops({ item }: { item: PuaOccurrence }) {
  const t = useUiText()
  const [state, setState] = useState<CropState>({ status: 'loading' })

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    setState({ status: 'loading' })
    const load = async () => {
      const directory = await loadDirectory(signal)
      if (signal.aborted) return
      const sourcePages = [...new Set(item.context.source_pages)].filter(page => page >= FIRST_READING_PAGE)
      const loaded = await Promise.all(sourcePages.map(async page => {
        const entry = await directory.lookup(page)
        if (entry.page !== page) throw new Error('找不到對應的頁面 ID')
        const path = entry.original ?? entry.image
        if (!path) throw new Error('頁面沒有可用的原圖')
        const { page: resultPage, data, status } = await loadAnnotations(entry, path => import.meta.env.BASE_URL + path, signal)
        if (resultPage !== page || data?.page !== page) throw new Error(status || '頁面標註無效')
        if (!data) throw new Error(status || '頁面標註尚未載入')
        return [page, { data, entry }] as const
      }))
      if (!signal.aborted) setState({ status: 'ready', pages: new Map(loaded) })
    }
    void load().catch(() => {
      if (!signal.aborted) setState({ status: 'error' })
    })
    return () => controller.abort()
  }, [item])

  if (state.status === 'loading')
    return <p className="pua-crop-message" role="status">{t('正在載入對照圖…')}</p>
  if (state.status === 'error') return <PuaCropAlert />
  return (
    <>
      {[...state.pages.values()].map(({ entry }) => <PuaPageFont key={entry.page} entry={entry} />)}
      <PuaCropFigures item={item} pages={state.pages} />
    </>
  )
}
