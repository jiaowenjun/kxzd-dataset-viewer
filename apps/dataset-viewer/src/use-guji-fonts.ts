import { useEffect } from 'react'
import { scheduleListFonts } from './list-font-priority'
import { hasListAssets } from './list-assets'

export function useGujiFonts(view: 'corrections' | 'pua') {
  useEffect(() => {
    const sheet = document.createElement('link')
    sheet.rel = 'stylesheet'
    const base = import.meta.env.BASE_URL
    let cancel: (() => void) | undefined
    if (hasListAssets()) {
      if (view === 'pua') {
        // CSS 先下载，列表绘制后再给第一次交互留出时间。
        sheet.media = 'not all'
        let stop: (() => void) | undefined
        let frame = requestAnimationFrame(() => {
          frame = requestAnimationFrame(() => {
            stop = scheduleListFonts(() => { sheet.media = 'all' })
          })
        })
        cancel = () => { cancelAnimationFrame(frame); stop?.() }
      }
      sheet.href = base + 'list-assets/' + view + '.css'
      sheet.onerror = () => {
        sheet.onerror = null
        sheet.href = base + 'fonts.css'
      }
    } else sheet.href = base + 'fonts.css'
    document.head.append(sheet)
    return () => { cancel?.(); sheet.onerror = null; sheet.remove() }
  }, [view])
}
