import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tocFromRegisters, type TocNode } from '../src/toc.ts'
import { generatedDataDir, labelsDir } from './paths.ts'

// 从单页标注生成目录树 JSON。数据写到外置生成目录，不提交到查看器源码仓库。
const leaves = readdirSync(labelsDir).filter(name => /^kwyd-\d{5}\.json$/.test(name)).sort().flatMap(name => {
  const doc = JSON.parse(readFileSync(join(labelsDir, name), 'utf8'))
  const text: string | null | undefined = doc.layout_detection?.fish_tail_column?.source_register
  return text ? [{ page: doc.source.source_page as number, text }] : []
})

const toc = tocFromRegisters(leaves)
const count = (nodes: TocNode[]): number => nodes.reduce((sum, node) => sum + 1 + count(node.children ?? []), 0)
const output = generatedDataDir()
mkdirSync(output, { recursive: true })
writeFileSync(join(output, 'toc-data.json'), JSON.stringify({ toc }) + '\n')
console.log(`${leaves.length} 叶 → ${toc.length} 个一级条目，共 ${count(toc)} 个节点 → ${join(output, 'toc-data.json')}`)
