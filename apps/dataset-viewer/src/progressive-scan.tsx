import { useEffect, useState } from 'react'
import { scanPath, type PageEntry, type PageDirectory } from './catalog'
import { checkedJpeg, originalQueue } from './originals'

const originals = originalQueue(async (url, signal) => {
  const response = await fetch(url, { signal, priority: 'low' })
  if (!response.ok) throw new Error('高清原图读取失败')
  return response.blob()
})

const savingData = () => (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData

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
  const original = entry.original

  useEffect(() => {
    originals.retain(original)
  }, [original])

  useEffect(() => {
    if (!original || (!previewReady && !previewFailed)) return
    let active = true
    let url = ''
    const timer = setTimeout(async () => {
      try {
        const blob = await checkedJpeg(await originals.get(original), entry.sha256)
        if (active) {
          url = URL.createObjectURL(blob)
          setSrc(url)
        }
      } catch {
        if (active) setFailed(true)
      }
    }, previewFailed ? 0 : 180)
    return () => {
      active = false
      clearTimeout(timer)
      if (url) URL.revokeObjectURL(url)
    }
  }, [entry, original, previewReady, previewFailed, attempt])

  // Warm only the immediate successor in the manifest, including across blank pages.
  useEffect(() => {
    if (!next || (!previewReady && !ready) || savingData()) return
    const controller = new AbortController()
    const { signal } = controller
    const preview = new Image()
    preview.fetchPriority = 'low'
    const warm = (path: string) => {
      void fetch(path, { signal, priority: 'low' }).then(r => r.arrayBuffer()).catch(() => {})
    }
    const warmFonts = (path: string) => {
      void fetch(path, { signal, priority: 'low' }).then(async response => {
        if (!response.ok) return
        const css = await response.text()
        const base = new URL(path, document.baseURI)
        const urls = [...css.matchAll(/url\((['"]?)(.*?)\1\)/g)].map(match => match[2])
        await Promise.all(urls.map(url =>
          fetch(new URL(url, base), { signal, priority: 'low' })
            .then(font => font.ok ? font.arrayBuffer() : undefined)
            .catch(() => undefined)))
      }).catch(() => {})
    }
    const timer = setTimeout(async () => {
      if (document.hidden) return
      const following = await directory.lookup(next).catch(() => null)
      if (signal.aborted || !following?.image || document.hidden) return
      if (!following.preview) return
      preview.src = previewUrl(following)
      if (following.annotation) warm(import.meta.env.BASE_URL + following.annotation)
      if (following.fontCss) warmFonts(following.fontCss)
    }, 100)
    return () => {
      clearTimeout(timer)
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
      重试高清原图
    </button>}
  </>
}
