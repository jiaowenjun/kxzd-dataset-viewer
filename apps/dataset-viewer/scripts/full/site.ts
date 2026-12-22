import { installViewer } from '../viewer/prepare.ts'
import { build } from 'vite'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { existsSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { pageId, type PageEntry } from '../../src/catalog.ts'

const app = resolve(import.meta.dirname, '../..')
const dir = resolve(process.argv[2])
const outDir = join(dir, 'site')
const phase = process.argv[3] ?? 'all'
if (!['all', '--build-only', '--install-only'].includes(phase))
  throw new Error('未知构建阶段 ' + phase)

function install() {
  installViewer(outDir, outDir, {
    originals: './',
    fonts: existsSync(join(dir, 'page-fonts')) ? './' : undefined,
  })
}

if (phase === '--install-only') {
  install()
} else {
  const audit = JSON.parse(readFileSync(join(dir, 'audit.json'), 'utf8'))
  const lines = readFileSync(join(dir, 'previews.jsonl'), 'utf8').trim().split('\n')
  if (lines.length !== audit.pages.length || audit.missingLayout.length || audit.missingOCR.length)
    throw new Error('页面数据不完整')
  const pages = lines.map((line, index) => {
    const entry: PageEntry = JSON.parse(line)
    const name = pageId(entry.page)
    const annotation = 'annotations/' + name + '.json.gz'
    const scan = readFileSync(join(outDir, entry.image!))
    if (entry.page !== audit.pages[index] || createHash('sha256').update(scan).digest('hex') !== entry.preview?.sha256)
      throw new Error('预览图或顺序不一致 ' + name)
    const doc = JSON.parse(gunzipSync(readFileSync(join(outDir, annotation))).toString())
    if (doc.page_id !== name || entry.sha256 !== doc.image.sha256 ||
        entry.width !== doc.image.width || entry.height !== doc.image.height)
      throw new Error('标注与扫描图不一致 ' + name)
    const sourceImage = audit.sourceImages[String(entry.page)]
    if (!sourceImage?.path) throw new Error('分集清单缺少原图路径 ' + name)
    const bucket = String(Math.floor(entry.page / 100)).padStart(3, '0')
    return { ...entry, original: `images/original/${bucket}/${name}.jpg`, annotation }
  })
  const { start, end, blank, unannotated, pending, covers, glyphs, cells } = audit
  const manifest = { version: process.env.VIEWER_VERSION, datasetVersion: audit.datasetVersion,
    fontFormat: 'woff2', start, end, blank, unannotated, pending, covers, glyphs, cells, pages }
  writeFileSync(join(outDir, 'manifest.json'), JSON.stringify(manifest) + '\n')
  copyFileSync(join(app, 'node_modules/@fontsource-variable/geist/LICENSE'), join(outDir, 'LICENSE-Geist.txt'))
  await build({ root: app, build: { outDir, emptyOutDir: false, copyPublicDir: false } })
  if (phase === 'all') install()
}
