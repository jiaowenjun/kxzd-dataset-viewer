import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { PageEntry } from '../src/catalog.ts'
import { datasetRoot } from './paths.ts'

// 离线导入，只保留定位扫描图和核对标注所需的字段。
const input = process.argv[2]
if (!input) throw new Error('用法: node scripts/import-manifest.ts <manifest.json>')
const { pages }: { pages: PageEntry[] } = JSON.parse(readFileSync(input, 'utf8'))
const lines = pages.map(({ page, image, width, height, sha256 }) => {
  if (image !== null) {
    if (!image.startsWith('images/')) image = 'images/' + image
    if (!/^images\/\d{2}\.[^/]+\/[^/\\]+\.jpg$/.test(image)) throw new Error('无效的原图路径 ' + image)
  }
  return JSON.stringify({ page, image, width, height, sha256 })
})
writeFileSync(join(datasetRoot, 'manifest.json'), '{"pages":[\n' + lines.join(',\n') + '\n]}\n')
