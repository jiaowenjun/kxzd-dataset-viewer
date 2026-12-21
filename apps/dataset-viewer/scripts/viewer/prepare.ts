// Also shipped alongside the compiled viewer. No npm dependencies on the deployment host.
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import type { DatasetIndex, PageEntry } from '../../src/catalog.ts'

export function readIndex(file: string): DatasetIndex {
  return JSON.parse(readFileSync(file, 'utf8'))
}

type Sources = { previews?: DatasetIndex; originals?: string; fonts?: string }

// The standalone installer also supports v0.0.1 sites with only a preview path.
export function originalPath(item: PageEntry) {
  const path = item.original ?? (!item.preview && item.image?.startsWith('images/') ? item.image : null)
  if (path) {
    if (!/^images\/(?:\d{2}\.[^/]+|original\/\d{3})\/[^/\\]+\.jpg$/.test(path))
      throw new Error('无效原图路径 ' + path)
    return path
  }
  const bucket = String(Math.floor(item.page / 100)).padStart(3, '0')
  return 'images/original/' + bucket + '/kwyd-' + String(item.page).padStart(5, '0') + '.jpg'
}

export function viewerCatalog(index: DatasetIndex, sources: Sources) {
  const { version, fontFormat, blank, pages } = index
  const info = { version, fontFormat, blank, pages: pages.map(e => e.page) }
  const scans = new Map(sources.previews?.pages.map(e => [e.page, e]))
  const buckets = new Map<number, PageEntry[]>()
  for (const item of pages) {
    const bucket = Math.floor(item.page / 100)
    const group = buckets.get(bucket) ?? []
    const entry = { ...item }
    const scan = scans.get(item.page)
    if (scan?.preview && scan.sha256 && scan.sha256 === item.sha256 &&
        scan.width === item.width && scan.height === item.height) {
      entry.image = scan.image
      entry.preview = scan.preview
    }
    if (entry.preview && entry.image) {
      const key = entry.image.match(/^images\/(\d{3}\/kwyd-\d{5})\.webp$/)?.[1]
      if (!key || Number(key.slice(-5)) !== item.page) throw new Error('无效预览路径 ' + entry.image)
      // A rebuilt demo may get its preview from previews.json and its JPEG from the local manifest.
      if (sources.originals || item.original || (!item.preview && item.image?.startsWith('images/')))
        entry.original = (sources.originals ?? './') + originalPath(item)
      if (sources.fonts) entry.fontCss = sources.fonts + 'page-fonts/' + key + '.css'
    }
    group.push(entry)
    buckets.set(bucket, group)
  }
  const script = '<script type="application/json" id="dataset-directory">' +
    JSON.stringify(info).replaceAll('<', '\\u003c') + '</script>'
  return { buckets, inject: (html: string) => html.replace('</head>', script + '\n</head>') }
}

export function installViewer(viewer: string, site: string, sources: Sources) {
  const index = readIndex(join(site, 'manifest.json'))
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
