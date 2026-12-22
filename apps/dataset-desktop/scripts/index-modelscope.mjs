// 一次读取一个固定提交的文件树。发布时更新索引，运行时不依赖分页 API。
import { writeFile } from 'node:fs/promises'

const revision = process.argv[2]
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
const json = JSON.stringify({ revision, base, files: [] }, null, 2)
  .replace('[]', '[\n    ' + files.map(row => JSON.stringify(row)).join(',\n    ') + '\n  ]')
await writeFile(new URL('../src/modelscope.json', import.meta.url), json + '\n')
console.log(revision, files.length, files.reduce((sum, [, size]) => sum + size, 0))
