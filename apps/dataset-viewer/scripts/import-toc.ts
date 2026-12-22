import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tocFromRegisters, type TocNode } from '../src/toc.ts'
import { readViewerDataset } from './dataset.ts'
import { datasetRoot, generatedDataDir } from './paths.ts'

// 从分集标注生成目录树 JSON。数据写到生成目录，不提交到查看器源码仓库。
const leaves = readViewerDataset(datasetRoot).pages.filter(page => !page.coverageStatus).flatMap(page => {
  const doc = JSON.parse(readFileSync(page.annotationFile, 'utf8'))
  const text: string | null | undefined = doc.layout_detection?.fish_tail_column?.source_register
  return text ? [{ page: doc.source.source_page as number, text }] : []
})

const toc = tocFromRegisters(leaves)
const count = (nodes: TocNode[]): number => nodes.reduce((sum, node) => sum + 1 + count(node.children ?? []), 0)
const output = generatedDataDir()
mkdirSync(output, { recursive: true })
writeFileSync(join(output, 'toc-data.json'), JSON.stringify({ toc }) + '\n')
console.log(`${leaves.length} 叶 → ${toc.length} 个一级条目，共 ${count(toc)} 个节点 → ${join(output, 'toc-data.json')}`)
