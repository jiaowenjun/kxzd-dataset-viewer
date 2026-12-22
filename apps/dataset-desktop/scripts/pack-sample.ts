// 打包桌面端内置的两页示例（第 312、313 页）。照十页示例（dataset-viewer 的 scripts/build-demo.ts）
// 的数据部分，只取这两页，不带查看器——App 另有内嵌的完整查看器。
//
// 产物在 dist-sample/（不进 Git），由 rust-embed 编进二进制；没有可用的数据集目录时由它顶上。
// 需要数据仓库里的两张原图和裁剪字体的 Python 环境
// （FONT_PYTHON，默认 var/venvs/dataset-web）。原图按清单核对 SHA-256。
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { datasetIndex, readDataset, sourceFile } from '../../dataset-viewer/scripts/dataset.ts'
import { assetDirs, datasetRoot } from '../../dataset-viewer/scripts/paths.ts'
import { readIndex, viewerCatalog } from '../../dataset-viewer/scripts/viewer/prepare.ts'
import { pageId, type DatasetIndex, type PageEntry } from '../../dataset-viewer/src/catalog.ts'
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
const PAGES = [312, 313]
const fontCss = join(datasetRoot, 'fonts.css')
const hasFonts = existsSync(fontCss) && fontFiles.every(name => existsSync(join(fonts, name)))
const source = readDataset(datasetRoot)
const sourcePages = new Map(source.pages.map(page => [page.page, page]))

// 线上全量站（weimo.ink/kxzd-dataset）存着同样两张原图；本机没有时从这里取，用前照旧核对
// 清单里的 SHA-256。站点改版时这个地址可能回落成一个网页，所以先看类型再比摘要。
const publicScan = (page: number) =>
  `https://weimo.ink/kxzd-dataset/images/original/${String(Math.floor(page / 100)).padStart(3, '0')}/${pageId(page)}.jpg`

async function scan(entry: PageEntry): Promise<Buffer> {
  const file = sourceFile(datasetRoot, entry.image!)
  if (existsSync(file)) return readFileSync(file)
  const url = publicScan(entry.page)
  console.log(`本机没有第 ${entry.page} 页原图，从 ${url} 取`)
  const response = await fetch(url)
  const type = response.headers.get('content-type') ?? ''
  if (!response.ok) throw new Error(`取不到第 ${entry.page} 页原图：${url} 返回 ${response.status}`)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (!type.startsWith('image/'))
    throw new Error(`取到的不是图片（${type || '没有类型'}，${bytes.length} 字节）：${url}`)
  return bytes
}

rmSync(out, { recursive: true, force: true })
const catalog: DatasetIndex = datasetIndex(source)
const pages: PageEntry[] = []
let text = '康熙字典 \u3000'
let largeText = ' '
for (const page of PAGES) {
  const entry = catalog.pages.find(item => item.page === page)
  if (!entry?.image) throw new Error(`清单缺少第 ${page} 页原图`)
  const sourcePage = sourcePages.get(page)
  if (!sourcePage?.image || sourcePage.coverageStatus) throw new Error(`分集清单缺少第 ${page} 页数据`)
  const file = sourcePage.annotationUrl
  const annotation = `annotations/${pageId(page)}.json`
  const json = readFileSync(sourcePage.annotationFile, 'utf8')
  const doc = JSON.parse(json) as PageDocument & { image: { path: string } }
  const data = parseAnnotations(doc, page)
  if (!matchesScan(data, entry) || doc.image.path !== sourcePage.image.path || !data.ocr || !data.layout)
    throw new Error(`第 ${page} 页标注、OCR 或排版数据不完整或与原图不符`)

  const bytes = await scan(entry)
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
    throw new Error(`第 ${page} 页原图 SHA-256 不符`)
  mkdirSync(dirname(join(out, entry.image)), { recursive: true })
  mkdirSync(dirname(join(out, annotation)), { recursive: true })
  writeFileSync(join(out, entry.image), bytes)
  writeFileSync(join(out, annotation), json)
  pages.push({ ...entry, annotation })
  text += doc.transcription + Object.values(data.layout.register ?? {}).join('')
  for (const glyph of doc.glyphs ?? []) {
    if (glyph.size_class === 'large') largeText += glyph.text
  }
}

if (hasFonts) {
  // 纯文本也会使用小字字体显示大字。按两页示例的字符裁剪，保留字体原有回退顺序。
  copyFileSync(fontCss, join(out, 'fonts.css'))
  mkdirSync(join(out, 'fonts'), { recursive: true })
  const scratch = join(out, '.chars')
  mkdirSync(scratch)
  for (const [index, name] of fontFiles.entries()) {
    // 字符集走文件而不走命令行参数：里面有空白和生僻字，各平台的参数转义不一致
    const chars = join(scratch, `${index}.txt`)
    writeFileSync(chars, [...new Set(name === 'guji-large.ttf' ? largeText : text)].join(''))
    runPython('-m', 'fontTools.subset', join(fonts, name), `--text-file=${chars}`, `--output-file=${join(out, 'fonts', name)}`)
  }
  rmSync(scratch, { recursive: true })
} else {
  console.warn('此数据快照没有完整字体资源，内置示例将使用系统字体')
}

writeFileSync(join(out, 'manifest.json'), JSON.stringify({ pages }, null, 2) + '\n')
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

const sizes = readdirRecursively(out)
console.log(`已打包第 ${PAGES.join('、')} 页示例：${sizes.length} 个文件，${(sizes.reduce((sum, size) => sum + size, 0) / 1048576).toFixed(1)} MB → ${out}`)

function readdirRecursively(dir: string): number[] {
  const sizes: number[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) sizes.push(...readdirRecursively(join(dir, entry.name)))
    else sizes.push(statSync(join(dir, entry.name)).size)
  }
  return sizes
}
