// 生成桌面端内置的下载清单 src/downloads.json：完整数据集 v0.0.1 的 85 个包——GitHub Release 的
// 10 个附件（标注、预览、字体、清单）和 Hugging Face jiaowenjun/kxzd 的 75 个高清包（原图）。
// 每个包记下大小、解压后的字节数和 SHA-256，App 下载后逐包核对，所以清单必须与发行的附件一致：
// 发行方改动了附件就重新生成并提交。大小与摘要取自两边的接口，解压后的字节数读 zip 尾部的中央目录。
//
//   node apps/dataset-desktop/scripts/fetch-downloads.ts
//
// GitHub 的附件只有整包取（读进内存，不到 1 GB，顺手把 SHA256SUMS 实测核对一遍）：它的区间请求
// 经过 Fastly 缓存，个别节点会成片回 501、持续一两分钟（2026-12-21 实测）。Hugging Face 没有这个
// 问题，每个包只按区间取末尾约 1 MB。
//
// 清单里的顺序就是下载顺序：预览这一档里清单（web.zip）排在最后——根下有了 manifest.json，App 才
// 把目录当数据集，它最后出现就不会打开一个只有清单的半成品；随后是按页码排的高清包。
import { createHash } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const out = resolve(import.meta.dirname, '../src/downloads.json')
const release = { tag: 'v0.0.1', repo: 'jiaowenjun/kxzd-dataset' }
const dataset = 'jiaowenjun/kxzd'
// GitHub 的接口与附件都要求带 User-Agent
const agent = { 'User-Agent': 'kxzd-dataset-desktop/fetch-downloads' }

// 5xx 与 429 稍等重试；其余直接报错
async function request(url: string, headers: Record<string, string> = {}) {
  for (let attempt = 1; ; attempt++) {
    const response = await fetch(url, { headers: { ...agent, ...headers } })
    if (response.ok || (response.status < 500 && response.status !== 429) || attempt === 5) {
      if (!response.ok) throw new Error(`取不到 ${url}：${response.status}`)
      return response
    }
    await new Promise(done => setTimeout(done, 2000 * attempt))
  }
}

// zip 中央目录里的一个条目
type Entry = { name: string; size: number }

const signature = (bytes: Uint8Array, at: number, codes: number[]) => codes.every((code, index) => bytes[at + index] === code)
const viewOf = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

// 读 zip 的中央目录。`tail` 是文件末尾的一段（从整包的第 `tailStart` 字节起）；EOCD 在最末尾，
// 中央目录紧在它前面，不全在这一段里时用 `fetch` 再取。这些包都不到 4 GB、不到 6.6 万个条目，
// 用不着 ZIP64。
async function directory(tail: Uint8Array, tailStart: number, label: string, fetch: (from: number, to: number) => Promise<Uint8Array>): Promise<Entry[]> {
  let end = -1
  for (let at = tail.length - 22; at >= 0; at--) if (signature(tail, at, [0x50, 0x4b, 0x05, 0x06])) { end = at; break }
  if (end < 0) throw new Error(`${label} 的末尾没有 zip 目录（EOCD）`)
  const view = viewOf(tail)
  const count = view.getUint16(end + 10, true)
  const size = view.getUint32(end + 12, true)
  const offset = view.getUint32(end + 16, true)
  if (count === 0xffff || size === 0xffffffff || offset === 0xffffffff) throw new Error(`${label} 是 ZIP64`)
  const within = offset >= tailStart && offset + size <= tailStart + tail.length
  const list = within ? tail.subarray(offset - tailStart, offset - tailStart + size) : await fetch(offset, offset + size - 1)
  const entries: Entry[] = []
  const data = viewOf(list)
  for (let at = 0; at < list.length; ) {
    if (!signature(list, at, [0x50, 0x4b, 0x01, 0x02])) throw new Error(`${label} 的中央目录读乱了`)
    const length = data.getUint16(at + 28, true)
    const extra = data.getUint16(at + 30, true)
    const comment = data.getUint16(at + 32, true)
    entries.push({ name: new TextDecoder().decode(list.subarray(at + 46, at + 46 + length)), size: data.getUint32(at + 24, true) })
    at += 46 + length + extra + comment
  }
  return entries
}

async function mapConcurrently<T, R>(items: T[], width: number, work: (item: T) => Promise<R>) {
  const results: R[] = new Array(items.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(width, items.length) }, async () => {
    for (let at = next++; at < items.length; at = next++) results[at] = await work(items[at])
  }))
  return results
}

const summary = (entries: Entry[]) => ({
  unpacked: entries.filter(entry => !entry.name.endsWith('/')).reduce((sum, entry) => sum + entry.size, 0),
  previews: entries.flatMap(entry => /^images\/\d{3}\/kwyd-(\d{5})\.webp$/.exec(entry.name)?.slice(1) ?? []),
})

type Remote = { name: string; url: string; size: number; sha256: string; source: string; tier: string }

console.log(`GitHub Release ${release.tag}`)
const releaseBase = `https://github.com/${release.repo}/releases/download/${release.tag}/`
const assets: { name: string; size: number }[] = (await (await request(`https://api.github.com/repos/${release.repo}/releases/tags/${release.tag}`)).json()).assets
const sums = new Map((await (await request(releaseBase + 'SHA256SUMS')).text())
  .split('\n').filter(Boolean).map(line => { const [sha256, name] = line.split(/\s+/); return [name, sha256] }))
const previewsTier: Remote[] = assets.filter(asset => asset.name !== 'SHA256SUMS')
  .sort((a, b) => a.name.localeCompare(b.name))
  // 清单最后下：web.zip 里有 manifest.json
  .sort((a, b) => Number(a.name.endsWith('-web.zip')) - Number(b.name.endsWith('-web.zip')))
  .map(asset => ({ name: asset.name, url: releaseBase + asset.name, size: asset.size, sha256: sums.get(asset.name) ?? '', source: 'release', tier: 'previews' }))
console.log(`整包取 ${previewsTier.length} 个附件，核对 SHA-256`)
const releaseDirectories = await mapConcurrently(previewsTier, 2, async item => {
  const bytes = new Uint8Array(await (await request(item.url)).arrayBuffer())
  const sha256 = createHash('sha256').update(bytes).digest('hex')
  if (bytes.length !== item.size) throw new Error(`${item.name} 的大小与接口不符：${bytes.length} ≠ ${item.size}`)
  if (sha256 !== item.sha256) throw new Error(`${item.name} 的 SHA-256 与 SHA256SUMS 不符`)
  return directory(bytes, 0, item.name, async () => { throw new Error(`${item.name} 的中央目录不全在整包里`) })
})

console.log(`Hugging Face ${dataset}`)
const info = await (await request(`https://huggingface.co/api/datasets/${dataset}?blobs=true`)).json()
const huggingFaceBase = `https://huggingface.co/datasets/${dataset}/resolve/${info.sha}/`
const originalsTier: Remote[] = info.siblings
  .filter((file: { rfilename: string }) => file.rfilename.endsWith('.zip'))
  .sort((a: { rfilename: string }, b: { rfilename: string }) => a.rfilename.localeCompare(b.rfilename))
  .map((file: { rfilename: string; lfs: { size: number; sha256: string } }) => ({ name: file.rfilename, url: huggingFaceBase + file.rfilename, size: file.lfs.size, sha256: file.lfs.sha256, source: 'huggingface', tier: 'originals' }))
console.log(`读 ${originalsTier.length} 个包的中央目录`)
const originalDirectories = await mapConcurrently(originalsTier, 3, async item => {
  const start = Math.max(0, item.size - 1_048_576)
  const response = await request(item.url, { Range: `bytes=${start}-${item.size - 1}` })
  if (response.status !== 206) throw new Error(`${item.url} 没有按区间应答（${response.status}）`)
  return directory(new Uint8Array(await response.arrayBuffer()), start, item.name, async (from, to) =>
    new Uint8Array(await (await request(item.url, { Range: `bytes=${from}-${to}` })).arrayBuffer()))
})

const remote = [...previewsTier, ...originalsTier]
const summaries = [...releaseDirectories, ...originalDirectories].map(summary)
for (const item of remote) if (!/^[0-9a-f]{64}$/.test(item.sha256)) throw new Error(`${item.name} 没有 SHA-256`)
const pages = summaries.flatMap(item => item.previews)
const manifest = {
  version: release.tag.slice(1),
  pages: new Set(pages).size,
  start: Math.min(...pages.map(Number)),
  end: Math.max(...pages.map(Number)),
  sources: { release: releaseBase, huggingface: huggingFaceBase },
  packages: remote.map((item, at) => ({ name: item.name, source: item.source, tier: item.tier, size: item.size, unpacked: summaries[at].unpacked, sha256: item.sha256 })),
}
writeFileSync(out, JSON.stringify({ ...manifest, packages: undefined }, null, 2).slice(0, -2) + `,\n  "packages": [\n` +
  manifest.packages.map(item => '    ' + JSON.stringify(item)).join(',\n') + '\n  ]\n}\n')
console.log(`${out}\n${manifest.packages.length} 个包，下载 ${(manifest.packages.reduce((sum, item) => sum + item.size, 0) / 1e9).toFixed(2)} GB，解压后 ${(manifest.packages.reduce((sum, item) => sum + item.unpacked, 0) / 1e9).toFixed(2)} GB，第 ${manifest.start}–${manifest.end} 页共 ${manifest.pages} 页`)
