import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { searchLeaves } from '../src/search.ts'
import { tocFromRegisters, type TocNode } from '../src/toc.ts'
import { readViewerDataset } from './dataset.ts'
import { datasetRoot, generatedDataDir } from './paths.ts'

// 生成搜索和目录索引。输入文件的元数据保存在生成目录，未发生变化时跳过数 GB 的标注读取。
const generator = createHash('sha256')
for (const file of [
  'import-data.ts', 'dataset.ts', '../src/catalog.ts', '../src/legacy-coverage.ts', '../src/search.ts', '../src/toc.ts',
]) {
  generator.update(readFileSync(join(import.meta.dirname, file))).update('\0')
}
const generatorHash = generator.digest('hex')
const root = resolve(datasetRoot)
const output = generatedDataDir()
const searchPath = join(output, 'search-data.json')
const tocPath = join(output, 'toc-data.json')
const cachePath = join(output, '.generated-data-cache.json')

type FileStamp = { path: string; size: string; mtimeNs: string }
type CacheFile = {
  generatorHash: string
  datasetRoot: string
  files: FileStamp[]
  outputs: [string, string]
}

function stamp(file: string): FileStamp {
  const stat = statSync(file, { bigint: true })
  return {
    path: relative(root, file),
    size: stat.size.toString(),
    mtimeNs: stat.mtimeNs.toString(),
  }
}

function readCache(): CacheFile | undefined {
  try {
    return JSON.parse(readFileSync(cachePath, 'utf8')) as CacheFile
  } catch {
    return undefined
  }
}

function outputStamp(file: string) {
  const stat = statSync(file, { bigint: true, throwIfNoEntry: false })
  return stat?.isFile() && stat.size > 0n ? `${stat.ino}:${stat.size}:${stat.mtimeNs}` : undefined
}

function cacheMatches(cache: CacheFile | undefined, files: FileStamp[]) {
  if (!cache || cache.generatorHash !== generatorHash || cache.datasetRoot !== root ||
      !Array.isArray(cache.files) || !Array.isArray(cache.outputs)) return false
  const searchStamp = outputStamp(searchPath)
  const tocStamp = outputStamp(tocPath)
  if (!searchStamp || !tocStamp || searchStamp !== cache.outputs[0] || tocStamp !== cache.outputs[1]) return false
  if (cache.files.length !== files.length) return false
  return cache.files.every((file, index) => {
    const current = files[index]
    return file && current.path === file.path && current.size === file.size && current.mtimeNs === file.mtimeNs
  })
}

function writeAtomic(file: string, contents: string) {
  const temporary = `${file}.${process.pid}.tmp`
  writeFileSync(temporary, contents)
  // 记录本次实际写入的文件，避免并行生成时把其他进程的输出登记到本次缓存。
  const written = outputStamp(temporary)
  if (!written) throw new Error(`无法读取生成文件：${temporary}`)
  renameSync(temporary, file)
  return written
}

mkdirSync(output, { recursive: true })
const dataset = readViewerDataset(root)
const files = dataset.sourceFiles.map(stamp)
if (!process.argv.includes('--force') && cacheMatches(readCache(), files)) {
  console.log(`复用检索与目录缓存：${output}`)
  process.exit(0)
}

const documents = dataset.pages.filter(page => !page.coverageStatus).map(page => {
  const doc = JSON.parse(readFileSync(page.annotationFile, 'utf8')) as {
    source: { source_page: number }
    transcription?: unknown
    page_content?: { kind: string }
    layout_detection?: { fish_tail_column?: { source_register?: string | null } }
  }
  return {
    page: doc.source.source_page,
    transcription: doc.transcription,
    kind: doc.page_content?.kind,
    sourceRegister: doc.layout_detection?.fish_tail_column?.source_register,
  }
})

const blank = documents.filter(doc => doc.kind === 'blank_leaf').map(doc => doc.page)
const leaves = searchLeaves(documents.filter(doc => !doc.kind))
const registers = documents.flatMap(({ page, sourceRegister }) =>
  sourceRegister ? [{ page, text: sourceRegister }] : [])
const toc = tocFromRegisters(registers, leaves.map(([page]) => page))
const count = (nodes: TocNode[]): number => nodes.reduce(
  (sum, node) => sum + 1 + count(node.children ?? []), 0,
)

const searchStamp = writeAtomic(searchPath, JSON.stringify({ leaves }) + '\n')
const tocStamp = writeAtomic(tocPath, JSON.stringify({ toc, blank }) + '\n')
writeAtomic(cachePath, JSON.stringify({
  generatorHash,
  datasetRoot: root,
  files,
  outputs: [searchStamp, tocStamp],
} satisfies CacheFile) + '\n')

const chars = leaves.reduce((sum, [, text]) => sum + text.length, 0)
console.log(`${leaves.length} 叶，${chars} 字 → ${searchPath}`)
console.log(`${registers.length} 叶 → ${toc.length} 个一级条目，共 ${count(toc)} 个节点 → ${tocPath}`)
