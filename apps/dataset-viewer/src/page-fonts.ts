import type { PageDirectory, PageEntry } from './catalog.ts'

export type FontMode = 'layout' | 'text'
export const savingData = () => (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData

// Start on the penultimate page. A jump to the last page also warms the next group.
export async function nextFontGroup(directory: PageDirectory, entry: PageEntry) {
  if (!entry.fontCss) return
  const at = directory.pages.indexOf(entry.page)
  if (at < 0) return
  for (const page of directory.pages.slice(at + 1, at + 3)) {
    const next = await directory.lookup(page)
    if (next.fontCss !== entry.fontCss) return next.fontCss
  }
}

export function fontUrls(css: string, mode: FontMode) {
  const urls = new Set<string>()
  for (const [, rule] of css.matchAll(/@font-face\s*\{([^}]*)\}/g)) {
    const family = rule.match(/font-family:\s*['"]?(\w+)/)?.[1]
    if (!family) continue
    const wanted = mode === 'layout'
      ? family === 'GujiLarge' || family.startsWith('GujiWuyingdian')
      : family.startsWith('GujiPlane')
    const path = rule.match(/url\((['"]?)(.*?)\1\)/)?.[2]
    if (wanted && path) urls.add(path)
  }
  return [...urls]
}

export async function warmFonts(path: string, mode: FontMode, signal: AbortSignal) {
  const options = { signal, priority: 'low' } as const
  const response = await fetch(path, options)
  // A no-store loopback server would have to read these files again on the turn.
  if (!response.ok || /\bno-store\b/i.test(response.headers.get('cache-control') ?? '')) return
  const css = await response.text()
  if (signal.aborted || document.hidden || savingData()) return
  const base = new URL(path, document.baseURI)
  await Promise.all(fontUrls(css, mode).map(async url => {
    const font = await fetch(new URL(url, base), options)
    if (font.ok) await font.arrayBuffer()
  }))
}

// Give in-flight fonts a head start over speculative downloads and the large
// JPEG. A stalled font must never block the scan or its retry.
export function scheduleBackground(delay: number, run: () => void) {
  let active = true
  const start = () => {
    if (!active) return
    cancel()
    run()
  }
  let timer = setTimeout(() => {
    if (!delay || document.fonts.status !== 'loading') return start()
    timer = setTimeout(start, 1200)
    void document.fonts.ready.then(start, start)
  }, delay)
  function cancel() {
    active = false
    clearTimeout(timer)
  }
  return cancel
}
