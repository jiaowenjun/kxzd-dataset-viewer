// Prepare a locally browsable release without copying scans or changing published ZIPs.
import { existsSync, lstatSync, mkdirSync, readlinkSync, symlinkSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { loadEnv } from 'vite'
import { datasetIndex, readDataset, sourceFile } from '../dataset.ts'
import { datasetRoot } from '../paths.ts'
import { installViewer, originalPath, readIndex } from './prepare.ts'

const app = resolve(import.meta.dirname, '../..')
const env = loadEnv('production', app, 'DATASET_')
const dir = resolve(app, env.DATASET_RELEASE_DIR || '../../var/dataset/0.0.1')
const site = join(dir, 'site')
const target = join(dir, 'local')
const pages = readIndex(join(site, 'manifest.json')).pages
const scans = new Map(datasetIndex(readDataset(datasetRoot)).pages.map(e => [e.page, e]))

function link(source: string, name: string) {
  const file = join(target, name)
  if (!existsSync(source)) throw new Error('缺少资源 ' + source)
  if (lstatSync(file, { throwIfNoEntry: false })) {
    if (readlinkSync(file) !== source) throw new Error('目标已有其他资源 ' + file)
    return
  }
  mkdirSync(dirname(file), { recursive: true })
  symlinkSync(source, file)
}

for (const file of ['annotations', 'fonts', 'fonts.css', 'manifest.json', 'LICENSE-Geist.txt'])
  link(join(site, file), file)
const withFonts = existsSync(join(dir, 'page-fonts'))
if (withFonts) link(join(dir, 'page-fonts'), 'page-fonts')
for (const name of new Set(pages.map(e => dirname(e.image!)))) link(join(site, name), name)
for (const entry of pages) {
  const scan = scans.get(entry.page)
  if (!scan?.image || scan.sha256 !== entry.sha256) throw new Error('原图清单不符 ' + entry.page)
  link(sourceFile(datasetRoot, scan.image), originalPath(entry))
}
installViewer(join(app, 'dist-viewer'), target, { originals: './', fonts: withFonts ? './' : undefined })
console.log(target)
