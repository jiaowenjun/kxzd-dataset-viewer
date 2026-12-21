import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const repositoryRoot = resolve(import.meta.dirname, '..')
const datasetRoot = resolve(repositoryRoot, process.env.DATASET_DIR || '../kxzd-dataset')
const lock = JSON.parse(readFileSync(resolve(repositoryRoot, 'dataset.lock.json'), 'utf8'))

function git(...args) {
  return execFileSync('git', ['-C', datasetRoot, ...args], { encoding: 'utf8' }).trim()
}

const commit = git('rev-parse', 'HEAD')
const changes = git('status', '--porcelain', '--untracked-files=all')
const manifestSha256 = createHash('sha256')
  .update(readFileSync(resolve(datasetRoot, 'manifest.json')))
  .digest('hex')
const valid = commit === lock.dataset.sourceCommit &&
  manifestSha256 === lock.dataset.manifestSha256 &&
  changes.length === 0

console.log(JSON.stringify({ datasetRoot, commit, manifestSha256, clean: changes.length === 0, valid }, null, 2))
if (!valid) {
  if (commit !== lock.dataset.sourceCommit) console.error('数据仓库提交与 dataset.lock.json 不符')
  if (manifestSha256 !== lock.dataset.manifestSha256) console.error('数据清单摘要与 dataset.lock.json 不符')
  if (changes.length) console.error('数据仓库包含未提交或未跟踪文件')
  process.exitCode = 1
}
