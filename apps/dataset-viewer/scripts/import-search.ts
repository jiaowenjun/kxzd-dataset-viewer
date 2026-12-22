import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { searchLeaves } from '../src/search.ts'
import { readViewerDataset } from './dataset.ts'
import { datasetRoot, generatedDataDir } from './paths.ts'

// 从分集标注生成全书检索 JSON。数据写到生成目录，不提交到查看器源码仓库。
const docs = readViewerDataset(datasetRoot).pages.filter(page => !page.coverageStatus).map(page => {
  const doc = JSON.parse(readFileSync(page.annotationFile, 'utf8'))
  return { page: doc.source.source_page as number, transcription: doc.transcription }
})

const leaves = searchLeaves(docs)
const output = generatedDataDir()
mkdirSync(output, { recursive: true })
writeFileSync(join(output, 'search-data.json'), JSON.stringify({ leaves }) + '\n')
const chars = leaves.reduce((sum, [, text]) => sum + text.length, 0)
console.log(`${leaves.length} 叶，${chars} 字 → ${join(output, 'search-data.json')}`)
