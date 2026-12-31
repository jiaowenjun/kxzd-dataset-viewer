// 仅用来重建兼容旧版安装的内嵌基线。日常数据更新由 App 在运行时发现。
import { readFile, writeFile } from 'node:fs/promises'
import { gzipSync } from 'node:zlib'

const [revision, version] = process.argv.slice(2)
if (!/^v\d+\.\d+\.\d+$/.test(version ?? '')) throw Error('请在提交号后指定数据集版本（如 v0.0.2）')
if (!/^[0-9a-f]{40}$/.test(revision ?? '')) throw Error('请指定 ModelScope 的完整提交号')
const base = 'https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr/resolve/' + revision
const entries = []
let count
for (let page = 1; count == null || entries.length < count; page++) {
  const query = new URLSearchParams({ Revision: revision, Root: '', Recursive: 'true', PageNumber: String(page), PageSize: '3000' })
  const response = await fetch('https://www.modelscope.cn/api/v1/datasets/248024/repo/tree?' + query, {signal: AbortSignal.timeout(60000)})
  if (!response.ok) throw Error('HTTP ' + response.status)
  const { Data } = await response.json()
  count ??= Data.TotalCount
  if (!Number.isInteger(count) || count !== Data.TotalCount || !Data.Files.length) throw Error('文件树分页异常')
  entries.push(...Data.Files)
}
const files = entries.filter(e => e.Type === 'blob' && /^(data|fonts)\//.test(e.Path) && e.Path !== 'data/README.md')
  .map(e => [e.Path, e.Size, e.Sha256]).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
if (entries.length !== count || !files.length || files.some(([path, size, sha], i) =>
  path === files[i - 1]?.[0] || !(size > 0) || !/^[0-9a-f]{64}$/.test(sha))) throw Error('文件树不完整或校验信息缺失')
const json = JSON.stringify({ version, revision, base, files: [] }, null, 2)
  .replace('[]', '[\n    ' + files.map(row => JSON.stringify(row)).join(',\n    ') + '\n  ]')
const baseline = new URL('../src/modelscope.json', import.meta.url)
const original = await readFile(baseline)
const previous = JSON.parse(original)
// 仅这三版曾由跳过保存内嵌清单的客户端分发。之后的版本由下载器自行固定。
if (previous.revision !== revision && ['v0.0.2', 'v0.0.5', 'v0.0.6'].includes(previous.version)) {
  if (!/^[0-9a-f]{40}$/.test(previous.revision)) throw Error('原有基线提交号无效')
  const archive = new URL(`../src/download/legacy/${previous.revision}.json.gz`, import.meta.url)
  await writeFile(archive, gzipSync(original, { level: 9 }))
}
await writeFile(baseline, json + '\n')
console.log(revision, files.length, files.reduce((sum, [, size]) => sum + size, 0))
