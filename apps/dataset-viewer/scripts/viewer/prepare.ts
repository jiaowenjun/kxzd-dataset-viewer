// Also shipped alongside the compiled viewer. No npm dependencies on the deployment host.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { DatasetIndex, PageEntry } from '../../src/catalog.ts'

export function readIndex(file: string): DatasetIndex {
  return JSON.parse(readFileSync(file, 'utf8'))
}

type Sources = { previews?: DatasetIndex; originals?: string; fonts?: string }

export function originalPath(item: PageEntry) {
  const path = item.original
  if (!path || path.startsWith('/') || path.includes('\\') ||
      path.split('/').some(part => !part || part === '.' || part === '..') || !path.endsWith('.jpg'))
    throw new Error('无效原图路径 ' + path)
  return path
}

export function viewerCatalog(index: DatasetIndex, sources: Sources) {
  const { version, fontFormat, blank, unannotated, pages } = index
  const smallFontFamily = sources.previews?.smallFontFamily ?? index.smallFontFamily
  const info = { version, fontFormat, smallFontFamily, blank, unannotated, pages: pages.map(e => e.page) }
  const scans = new Map(sources.previews?.pages.map(e => [e.page, e]))
  const buckets = new Map<number, PageEntry[]>()
  let grouped = false
  for (const item of pages) {
    const bucket = Math.floor(item.page / 100)
    const group = buckets.get(bucket) ?? []
    const entry = { ...item }
    // 仅为换版的标注刷新浏览器缓存，保留清单中的磁盘路径供服务端使用。
    if (entry.annotation && entry.annotationRevision)
      entry.annotation += '?v=' + encodeURIComponent(entry.annotationRevision)
    // The manifest stores relative paths. Only expose them when this
    // installation includes fonts and the preview matches the scan.
    let fontCss = entry.fontCss
    delete entry.fontCss
    const scan = scans.get(item.page)
    if (scan?.preview && scan.sha256 && scan.sha256 === item.sha256 &&
        scan.width === item.width && scan.height === item.height) {
      entry.image = scan.image
      entry.preview = scan.preview
      fontCss = scan.fontCss ?? fontCss
    }
    if (entry.preview && entry.image) {
      const key = entry.image.match(/^images\/(\d{3}\/kwyd-\d{5})\.webp$/)?.[1]
      if (!key || Number(key.slice(-5)) !== item.page) throw new Error('无效预览路径 ' + entry.image)
      if (sources.originals || item.original)
        entry.original = (sources.originals ?? './') + originalPath(item)
      if (sources.fonts) {
        const path = fontCss ?? 'page-fonts/' + key + '.css'
        if (!/^page-fonts\/\d{3}\/kwyd-\d{5}(-g[123]-[a-f0-9]{12})?\.css$/.test(path))
          throw new Error('无效字体路径 ' + path)
        entry.fontCss = sources.fonts + path
        if (path.includes('-g')) grouped = true
      }
    }
    group.push(entry)
    buckets.set(bucket, group)
  }
  const script = '<script type="application/json" ' + (grouped ? 'data-grouped-fonts ' : '') + 'id="dataset-directory">' +
    JSON.stringify(info).replaceAll('<', '\\u003c') + '</script>'
  return { buckets, inject: (html: string) => html.replace('</head>', script + '\n</head>') }
}

export function installViewer(viewer: string, site: string, sources: Sources, index = readIndex(join(site, 'manifest.json'))) {
  const { buckets, inject } = viewerCatalog(index, sources)
  if (resolve(viewer) !== resolve(site)) cpSync(join(viewer, 'assets'), join(site, 'assets'), { recursive: true })
  mkdirSync(join(site, 'catalog'), { recursive: true })
  for (const [bucket, entries] of buckets)
    writeFileSync(join(site, 'catalog', bucket + '.json'), JSON.stringify(entries))
  const html = readFileSync(join(viewer, 'index.html'), 'utf8')
  writeFileSync(join(site, 'index.html'), inject(html))
  console.log('Viewer:', index.pages.length, 'pages,', buckets.size, 'catalogs')
}

if (import.meta.main) {
  const site = resolve(process.argv[2])
  const remote = process.argv[3]
  if (remote && (!remote.endsWith('/') || !remote.startsWith('https://'))) throw new Error('请提供以 / 结尾的 HTTPS 资源地址')
  const previews = join(site, 'previews.json')
  installViewer(import.meta.dirname, site, {
    previews: existsSync(previews) ? readIndex(previews) : undefined,
    originals: remote || (existsSync(join(site, 'images/original')) ? './' : undefined),
    fonts: remote || (existsSync(join(site, 'page-fonts')) ? './' : undefined),
  })
}
