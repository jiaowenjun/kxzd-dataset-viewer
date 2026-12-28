import { useEffect, useState } from 'react'
import { useUiText } from './ui-locale'
import { scanPath, type PageEntry, type PageDirectory } from './catalog'
import { savingData, scheduleBackground } from './page-fonts'
import { checkedJpeg, originalQueue } from './originals'

const originals = originalQueue(async (url, signal) => {
  const response = await fetch(url, { signal, priority: 'low' })
  if (!response.ok) throw new Error('高清原圖讀取失敗')
  return response.blob()
})

export function previewUrl(entry: PageEntry) {
  return import.meta.env.BASE_URL + scanPath(entry)
}

type Props = {
  entry: PageEntry
  directory: PageDirectory
  next?: number
  previewReady: boolean
  previewFailed: boolean
  onFallback: (width: number, height: number) => void
}

// The 830px preview remains underneath the original. Both use the same original-coordinate SVG.
export function ProgressiveScan({ entry, directory, next, previewReady, previewFailed, onFallback }: Props) {
  const [src, setSrc] = useState('')
  const [ready, setReady] = useState(false)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const t = useUiText()
  const original = entry.original

  useEffect(() => {
    originals.retain(original)
  }, [original])

  useEffect(() => {
    if (!original || (!previewReady && !previewFailed)) return
    let active = true
    let url = ''
    const cancel = scheduleBackground(previewFailed || attempt ? 0 : 180, async () => {
      try {
        const blob = await checkedJpeg(await originals.get(original), entry.sha256)
        if (active) {
          url = URL.createObjectURL(blob)
          setSrc(url)
        }
      } catch {
        if (active) setFailed(true)
      }
    })
    return () => {
      active = false
      cancel()
      if (url) URL.revokeObjectURL(url)
    }
  }, [entry, original, previewReady, previewFailed, attempt])

  // Warm only the immediate successor in the visible page directory.
  useEffect(() => {
    if (!next || (!previewReady && !ready) || savingData()) return
    const controller = new AbortController()
    const { signal } = controller
    const preview = new Image()
    preview.fetchPriority = 'low'
    const warm = (path: string) => {
      void fetch(path, { signal, priority: 'low' }).then(r => r.arrayBuffer()).catch(() => {})
    }
    const cancel = scheduleBackground(100, async () => {
      if (document.hidden) return
      const following = await directory.lookup(next).catch(() => null)
      if (signal.aborted || !following?.image || document.hidden) return
      if (!following.preview) return
      preview.src = previewUrl(following)
      if (following.annotation) warm(import.meta.env.BASE_URL + following.annotation)
    })
    return () => {
      cancel()
      controller.abort()
      if (!preview.complete) preview.removeAttribute('src')
    }
  }, [directory, next, previewReady || ready])

  useEffect(() => {
    if (!next || !ready || savingData()) return
    let active = true
    const timer = setTimeout(async () => {
      if (document.hidden) return
      const following = await directory.lookup(next).catch(() => null)
      if (!active || !following?.original || document.hidden) return
      void originals.get(following.original, true).catch(() => {})
    }, 400)
    return () => { active = false; clearTimeout(timer) }
  }, [directory, next, ready])

  return <>
    {src && !failed && <img src={src} alt="" className="scan-original" aria-hidden="true"
      data-ready={ready} draggable={false} decoding="async"
      onLoad={async ({ currentTarget: img }) => {
        if (img.naturalWidth !== entry.width || img.naturalHeight !== entry.height) {
          setFailed(true)
          return
        }
        try { await img.decode() } catch { /* onLoad already confirmed usable dimensions */ }
        if (!img.isConnected) return
        setReady(true)
        if (previewFailed) onFallback(img.naturalWidth, img.naturalHeight)
      }} onError={() => setFailed(true)} />}
    {failed && <button className="retry-original" type="button"
      onClick={() => { originals.retain(); setSrc(''); setFailed(false); setAttempt(n => n + 1) }}>
      {t('重試高清原圖')}
    </button>}
  </>
}
