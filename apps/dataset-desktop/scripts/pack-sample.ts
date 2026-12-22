// 桌面端只内嵌第 312 页的数据。dist-sample/ 由 rust-embed 编进应用，查看器单独构建。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { datasetIndex, readDataset, sourceFile } from '../../dataset-viewer/scripts/dataset.ts'
import { assetDirs, datasetRoot } from '../../dataset-viewer/scripts/paths.ts'
import { readIndex, viewerCatalog } from '../../dataset-viewer/scripts/viewer/prepare.ts'
import { fontFiles } from '../../dataset-viewer/src/font-files.ts'
import { parseAnnotations, type PageDocument } from '../../dataset-viewer/src/page-document.ts'
import { matchesScan } from '../../dataset-viewer/src/scan-annotations.ts'

const viewer = resolve(import.meta.dirname, '../../dataset-viewer')
const out = resolve(import.meta.dirname, '../dist-sample')
const venv = join(viewer, '../../var/venvs/dataset-web/bin/python')
const python = process.env.FONT_PYTHON || (existsSync(venv) ? venv : 'python3')
// Windows 上的 Python 默认按系统代码页读写文本文件，而清单里有「01.子集」这样的中文路径
// （previews.py 不带编码地读它）。打开 UTF-8 模式，各平台一致。
const runPython = (...args: string[]) => execFileSync(python, args, { stdio: 'inherit', env: { ...process.env, PYTHONUTF8: '1' } })
const { fonts } = assetDirs('production')
const page = 312
const fontCss = join(datasetRoot, 'fonts.css')
const hasFonts = existsSync(fontCss) && fontFiles.every(name => existsSync(join(fonts, name)))
const source = readDataset(datasetRoot).pages.find(item => item.page === page)
if (!source?.image || !source.imageUrl || source.coverageStatus) throw new Error(`分集清单缺少第 ${page} 页数据`)

const { pages } = datasetIndex({ pages: [source] })
const [entry] = pages
const json = readFileSync(source.annotationFile, 'utf8')
const doc = JSON.parse(json) as PageDocument & { image: { path: string } }
const data = parseAnnotations(doc, page)
if (!matchesScan(data, entry) || doc.image.path !== source.image.path || !data.ocr || !data.layout)
  throw new Error(`第 ${page} 页标注、OCR 或排版数据不完整或与原图不符`)

// 本机缺少原图时从历史站点取，仍按分集清单核对 SHA-256。
async function fetchScan(id: string) {
  const bucket = String(Math.floor(page / 100)).padStart(3, '0')
  const url = `https://weimo.ink/kxzd-dataset/images/original/${bucket}/${id}.jpg`
  console.log(`本机没有第 ${page} 页原图，从 ${url} 取`)
  const response = await fetch(url)
  if (!response.ok) throw new Error(`取不到第 ${page} 页原图，${url} 返回 ${response.status}`)
  if (!response.headers.get('content-type')?.startsWith('image/')) throw new Error(`未取得有效图片 ${url}`)
  return Buffer.from(await response.arrayBuffer())
}

const file = sourceFile(datasetRoot, source.imageUrl)
const bytes = existsSync(file) ? readFileSync(file) : await fetchScan(source.page_id)
if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
  throw new Error(`第 ${page} 页原图 SHA-256 不符`)

rmSync(out, { recursive: true, force: true })
const image = join(out, source.imageUrl)
const annotation = join(out, source.annotationUrl)
mkdirSync(dirname(image), { recursive: true })
mkdirSync(dirname(annotation), { recursive: true })
writeFileSync(image, bytes)
writeFileSync(annotation, json)
writeFileSync(join(out, 'manifest.json'), JSON.stringify({ pages }, null, 2) + '\n')

if (hasFonts) {
  // 纯文本视图也会使用小字字体显示大字。
  const text = '康熙字典 \u3000' + doc.transcription + Object.values(data.layout.register ?? {}).join('')
  const largeText = ' ' + (doc.glyphs ?? []).filter(g => g.size_class === 'large').map(g => g.text).join('')
  copyFileSync(fontCss, join(out, 'fonts.css'))
  mkdirSync(join(out, 'fonts'))
  // 使用文本文件传入空白和生僻字，避免各平台的命令行转义差异。
  const chars = join(out, '.chars.txt')
  for (const name of fontFiles) {
    writeFileSync(chars, [...new Set(name === 'guji-large.ttf' ? largeText : text)].join(''))
    runPython('-m', 'fontTools.subset', join(fonts, name), `--text-file=${chars}`, `--output-file=${join(out, 'fonts', name)}`)
  }
  rmSync(chars)
} else {
  console.warn('此数据快照没有完整字体资源，内置示例将使用系统字体')
}

runPython(join(viewer, 'scripts/full/previews.py'), out, out, '--demo')
if (hasFonts) runPython(join(viewer, 'scripts/viewer/page_fonts.py'), out, join(out, 'page-fonts'), fonts)

// 与 installViewer 相同的页目（预览、原图、逐页字体样式），只是查看器首页由 App 自己给。
const previews = readIndex(join(out, 'previews.json'))
const { buckets } = viewerCatalog(readIndex(join(out, 'manifest.json')), {
  originals: './',
  fonts: hasFonts ? './' : undefined,
  previews,
})
mkdirSync(join(out, 'catalog'))
for (const [bucket, entries] of buckets) writeFileSync(join(out, 'catalog', `${bucket}.json`), JSON.stringify(entries))
rmSync(join(out, 'previews.json'))

const files = readdirSync(out, { recursive: true, withFileTypes: true }).filter(file => file.isFile())
const size = files.reduce((sum, file) => sum + statSync(join(file.parentPath, file.name)).size, 0)
console.log(`已打包第 ${page} 页示例，共 ${files.length} 个文件，${(size / 1048576).toFixed(1)} MiB → ${out}`)
