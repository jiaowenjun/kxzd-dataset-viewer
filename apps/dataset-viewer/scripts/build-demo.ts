import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { installViewer, readIndex } from './viewer/prepare.ts'
import { build } from 'vite'
import { assetDirs, datasetRoot, scanFile } from './paths.ts'
import { pageId, type DatasetIndex } from '../src/catalog.ts'
import { fontFiles } from '../src/font-files.ts'
import { parseAnnotations, type PageDocument } from '../src/page-document.ts'
import { matchesScan } from '../src/scan-annotations.ts'
import { searchLeaves } from '../src/search.ts'

const root = resolve(import.meta.dirname, '..')
const tools = resolve(root, '../../var/venvs/dataset-web/bin/python')
const python = process.env.FONT_PYTHON || (existsSync(tools) ? tools : 'python3')
const outDir = join(root, 'dist-demo/kxzd')
const { scans, fonts } = assetDirs('production')
const FIRST = 312
const LAST = 321

// 只打包这十页的数据和共用浏览器。构建时把检索数据模块换成只有这十叶的正文。
const leaves = searchLeaves(Array.from({ length: LAST - FIRST + 1 }, (_, at) => {
  const doc = JSON.parse(readFileSync(join(datasetRoot, 'labels/annotations', `${pageId(FIRST + at)}.json`), 'utf8'))
  return { page: doc.source.source_page as number, transcription: doc.transcription as string }
}))
await build({
  root, plugins: [{
    name: 'demo-search-leaves', enforce: 'pre',
    load: id => id === '\0kxzd/search-data' ? `export const leaves = ${JSON.stringify(leaves)}` : undefined,
  }],
  build: { outDir, copyPublicDir: false },
})
copyFileSync(join(root, 'node_modules/@fontsource-variable/geist/LICENSE'), join(outDir, 'LICENSE-Geist.txt'))
copyFileSync(join(datasetRoot, 'fonts.css'), join(outDir, 'fonts.css'))
mkdirSync(join(outDir, 'annotations'), { recursive: true })
const catalog: DatasetIndex = JSON.parse(readFileSync(join(datasetRoot, 'manifest.json'), 'utf8'))
const pages = []
let text = '康熙字典 \u3000'
let largeText = ' '
for (let page = FIRST; page <= LAST; page++) {
  const entry = catalog.pages.find(item => item.page === page)
  if (!entry?.image) throw new Error(`清单缺少第 ${page} 页原图`)
  const file = `annotations/${pageId(page)}.json`
  const json = readFileSync(join(datasetRoot, 'labels', file), 'utf8')
  const doc: PageDocument & { image: { path: string } } = JSON.parse(json)
  const data = parseAnnotations(doc, page)
  const image = entry.image
  if (!matchesScan(data, entry) || doc.image.path !== image || !data.ocr || !data.layout)
    throw new Error(`第 ${page} 页标注、OCR 或排版数据不完整或与原图不符`)

  const bytes = readFileSync(scanFile(scans, image))
  if (createHash('sha256').update(bytes).digest('hex') !== entry.sha256)
    throw new Error(`第 ${page} 页原图 SHA-256 不符`)
  mkdirSync(dirname(join(outDir, image)), { recursive: true })
  writeFileSync(join(outDir, image), bytes)
  writeFileSync(join(outDir, file), json)
  pages.push(entry)
  text += doc.transcription + Object.values(data.layout.register ?? {}).join('')
  for (const glyph of doc.glyphs ?? []) {
    if (glyph.size_class === 'large') largeText += glyph.text
  }
}

// 纯文本也会使用小字字体显示大字。按全部正文和鱼尾栏字符裁剪，保留各字体原有回退顺序。
mkdirSync(join(outDir, 'fonts'), { recursive: true })
for (const name of fontFiles) {
  const chars = [...new Set(name === 'guji-large.ttf' ? largeText : text)].join('')
  execFileSync(python, ['-m', 'fontTools.subset',
    join(fonts, name), `--text=${chars}`, `--output-file=${join(outDir, 'fonts', name)}`,
  ], { stdio: 'inherit' })
}
writeFileSync(join(outDir, 'manifest.json'), JSON.stringify({ pages }, null, 2) + '\n')
execFileSync(python, [join(root, 'scripts/full/previews.py'), outDir, outDir, '--demo'], { stdio: 'inherit' })
execFileSync(python, [join(root, 'scripts/viewer/page_fonts.py'), outDir, join(outDir, 'page-fonts'), fonts], { stdio: 'inherit' })
installViewer(outDir, outDir, {
  originals: './', fonts: './', previews: readIndex(join(outDir, 'previews.json')),
})
console.log(`已生成 ${pages.length} 页静态示例：${outDir}`)
