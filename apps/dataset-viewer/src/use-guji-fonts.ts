import { useEffect } from 'react'
import { hasListAssets } from './list-assets'

export function useGujiFonts(view: 'corrections' | 'pua') {
  useEffect(() => {
    const sheet = document.createElement('link')
    sheet.rel = 'stylesheet'
    const base = import.meta.env.BASE_URL
    if (hasListAssets()) {
      sheet.href = base + 'list-assets/' + view + '.css'
      sheet.onerror = () => {
        sheet.onerror = null
        sheet.href = base + 'fonts.css'
      }
    } else sheet.href = base + 'fonts.css'
    document.head.append(sheet)
    return () => { sheet.onerror = null; sheet.remove() }
  }, [view])
}
