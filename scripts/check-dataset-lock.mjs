import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve, sep } from 'node:path'

const repositoryRoot = resolve(import.meta.dirname, '..')
const datasetRoot = resolve(repositoryRoot, process.env.DATASET_DIR || '../kxzd-ocr-dataset')
const lock = JSON.parse(readFileSync(resolve(repositoryRoot, 'dataset.lock.json'), 'utf8'))
const catalogPath = resolve(datasetRoot, 'data/catalog.json')

function git(...args) {
  return execFileSync('git', ['-C', datasetRoot, ...args], { encoding: 'utf8' }).trim()
}

function digest(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function checkedManifestPath(value) {
  if (typeof value !== 'string' || !value || value.startsWith('/') || value.includes('\\')) {
    throw new Error('锁文件中的分集清单路径无效')
  }
  const path = resolve(datasetRoot, 'data', value)
  const root = resolve(datasetRoot, 'data') + sep
  if (!path.startsWith(root)) throw new Error('锁文件中的分集清单路径越界')
  return path
}

const commit = git('rev-parse', 'HEAD')
const changes = git('status', '--porcelain', '--untracked-files=all')
const catalogSha256 = digest(catalogPath)
const catalog = JSON.parse(readFileSync(catalogPath, 'utf8'))
const currentCollections = catalog.collections.map(collection => {
  const manifestPath = checkedManifestPath(collection.manifest)
  return {
    id: collection.id,
    name: collection.name,
    manifest: collection.manifest,
    manifestSha256: digest(manifestPath),
  }
})
const expectedCollections = lock.dataset.collections
const collectionDiff = JSON.stringify(currentCollections) !== JSON.stringify(expectedCollections)
const valid = lock.schemaVersion === 2 &&
  commit === lock.dataset.sourceCommit &&
  catalogSha256 === lock.dataset.catalogSha256 &&
  !collectionDiff &&
  changes.length === 0

console.log(JSON.stringify({
  datasetRoot,
  commit,
  catalogSha256,
  collections: currentCollections.map(({ id, name, manifestSha256 }) => ({
    id, name, manifestSha256,
  })),
  clean: changes.length === 0,
  valid,
}, null, 2))
if (!valid) {
  if (lock.schemaVersion !== 2) console.error('dataset.lock.json 需要 schemaVersion 2')
  if (commit !== lock.dataset.sourceCommit) console.error('数据仓库提交与 dataset.lock.json 不符')
  if (catalogSha256 !== lock.dataset.catalogSha256) console.error('分集目录摘要与 dataset.lock.json 不符')
  if (collectionDiff) console.error('分集清单列表或摘要与 dataset.lock.json 不符')
  if (changes.length) console.error('数据仓库包含未提交或未跟踪文件')
  process.exitCode = 1
}
