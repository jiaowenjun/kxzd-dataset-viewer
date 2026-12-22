import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// 启动检查：把构建好的 App 启动三次——
//   1. 带着一个路径含中文和空格的数据集目录：本地数据集优先，确认本地服务应答、中文路径的文件读得到、
//      跑出根目录的请求被拒绝，这时内置示例的文件不出现；
//   2. 指向一个不是数据集的目录：确认打开的是内置示例（第 312、313 页），示例的页目、预览、标注、
//      原图读得到，首页带示例提示条；
//   3. 从本地的假来源下载数据集：示例首页带着下载界面，接口能开始下载；下到一半让 App 退出，再启动时
//      自己接着下；下完之后窗口直接换成下好的数据集，目录也被记住。配置目录用 KXZD_CONFIG_DIR 指到
//      临时目录，不碰这台机器上的设置；下载清单用 KXZD_DOWNLOAD_MANIFEST 换成假来源的。
// 然后让 App 退出。macOS 与 Windows 跑的是同一份脚本（app-windows 工作流在 Windows 上跑它）：
//
//   node apps/dataset-desktop/scripts/smoke.mjs <可执行文件>
//
// macOS 上传 .app 里的 Contents/MacOS/kxzd-dataset-desktop，Windows 上传
// var/dataset-desktop-target/release/kxzd-dataset-desktop.exe。App 只能有一个实例在运行：
// 已经开着时，新进程把手里的参数交给它就退出，检查会失败。
const [exe] = process.argv.slice(2)
if (!exe) {
  console.error('用法：node apps/dataset-desktop/scripts/smoke.mjs <可执行文件>')
  process.exit(2)
}

const expect = (condition, message) => {
  if (!condition) throw new Error(message)
}
const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

// 另起一个空着的端口，设置按源隔离，不与平时用的 39312 混在一起
const freePort = () =>
  new Promise((done, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => done(port))
    })
  })

let current // 正在检查的实例，失败时带上它的输出
const scratch = await mkdtemp(join(tmpdir(), 'kxzd-smoke-'))
const dataset = join(scratch, '康熙字典 dataset')
const notADataset = join(scratch, '空目录')
await mkdir(join(dataset, 'data'), { recursive: true })
await mkdir(join(dataset, 'images', '00.总目'), { recursive: true })
await mkdir(notADataset)
// 桌面端按数据仓库根目录的 data/catalog.json 识别本地数据集。
// 这里的夹具只验证服务层路径处理，因此不需要完整的分集清单。
await writeFile(join(dataset, 'data/catalog.json'), '{"collections":[]}')
await writeFile(join(dataset, 'images', '00.总目', '00_0004_L.jpg'), 'ok')

// ---- 本地的假下载来源 ----
// 几个小包放在内存里，按区间应答。images.zip 的前两次请求拖着不回，等 release() 放行，
// 用来把下载卡在预览这一档的中间。

// 一个只存不压的最小 zip 写入器：假包不必依赖平台上的 zip 命令
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
const crc32 = (bytes) => {
  let c = 0xffffffff
  for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
const zip = (entries) => {
  const parts = []
  const directory = []
  let offset = 0
  for (const [name, content] of entries) {
    const nameBytes = Buffer.from(name)
    const data = Buffer.from(content)
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    // 文件名按 UTF-8 记
    local.writeUInt16LE(0x0800, 6)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBytes.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0x0800, 8)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt32LE(offset, 42)
    parts.push(local, nameBytes, data)
    directory.push(entry, nameBytes)
    offset += local.length + nameBytes.length + data.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...parts, central, end])
}

const startSource = async () => {
  const site = JSON.stringify({
    version: 'smoke',
    pages: [
      { page: 312, image: 'images/003/kwyd-00312.webp', preview: { width: 830, height: 1441 }, annotation: 'annotations/kwyd-00312.json.gz' },
      { page: 313, image: 'images/003/kwyd-00313.webp', preview: { width: 830, height: 1419 }, annotation: 'annotations/kwyd-00313.json.gz' },
    ],
  })
  const packages = [
    ['previews', 'annotations.zip', [['annotations/kwyd-00312.json.gz', 'gzip 312'], ['annotations/kwyd-00313.json.gz', 'gzip 313']]],
    ['previews', 'images.zip', [['images/003/kwyd-00312.webp', 'webp 312'], ['images/003/kwyd-00313.webp', 'webp 313']]],
    ['previews', 'web.zip', [['manifest.json', site], ['fonts.css', '@font-face {}']]],
    ['originals', 'originals.zip', [['images/original/003/kwyd-00312.jpg', 'jpg 312']]],
  ].map(([tier, name, entries]) => {
    const bytes = zip(entries)
    return {
      name,
      source: tier === 'previews' ? 'release' : 'huggingface',
      tier,
      size: bytes.length,
      unpacked: entries.reduce((sum, [, content]) => sum + Buffer.byteLength(content), 0),
      sha256: createHash('sha256').update(bytes).digest('hex'),
      bytes,
    }
  })
  const waiting = []
  let held = 0
  const server = http.createServer((request, response) => {
    const name = request.url.slice(1)
    const item = packages.find(item => item.name === name)
    if (!item) {
      response.writeHead(404).end()
      return
    }
    const respond = () => {
      const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? '')
      const start = range ? Number(range[1]) : 0
      response.writeHead(range ? 206 : 200, {
        'Content-Type': 'application/zip',
        'Content-Length': item.bytes.length - start,
        ...(range ? { 'Content-Range': `bytes ${start}-${item.bytes.length - 1}/${item.bytes.length}` } : {}),
      })
      response.end(item.bytes.subarray(start))
    }
    if (name === 'images.zip' && held < 2) {
      held++
      waiting.push(respond)
      return
    }
    respond()
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}/`
  const manifest = join(scratch, '下载清单.json')
  await writeFile(manifest, JSON.stringify({
    version: 'smoke',
    pages: 2,
    start: 312,
    end: 313,
    sources: { release: base, huggingface: base },
    packages: packages.map(({ bytes, ...item }) => item),
  }))
  return {
    manifest,
    held: () => held,
    release: () => waiting.splice(0).forEach(respond => respond()),
    close: () => new Promise(done => server.close(done)),
  }
}

// 启动一个实例。KXZD_DATASET_DIR 指向不是数据集的目录时 App 打开内置示例——比不带目录稳，
// 不受这台机器上记住的目录影响。
const launch = async (args, env = {}) => {
  const port = await freePort()
  const instance = { app: spawn(exe, args, { env: { ...process.env, KXZD_PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] }), origin: `http://127.0.0.1:${port}`, exited: false, output: '' }
  const note = (chunk) => {
    instance.output = (instance.output + chunk).slice(-8000)
  }
  instance.app.stdout.on('data', note)
  instance.app.stderr.on('data', note)
  instance.app.on('exit', (code, signal) => {
    instance.exited = true
    note(`\n[App 已退出：${signal ?? code}]`)
  })
  return instance
}

const get = async (instance, path) => {
  const response = await fetch(instance.origin + path)
  const bytes = new Uint8Array(await response.arrayBuffer())
  return { status: response.status, bytes, text: new TextDecoder().decode(bytes) }
}
const getJson = async (instance, path) => (await fetch(instance.origin + path)).json()
// 示例提示条、下载界面发出的请求：带自定义头
const post = async (instance, path) => (await fetch(instance.origin + path, { method: 'POST', headers: { 'x-kxzd-app': '1' } })).json()
const startsWith = (bytes, ...codes) => codes.every((code, at) => bytes[at] === code)

// 等本地服务应答，给出当前状态
const stateOf = async (instance) => {
  let state
  const deadline = Date.now() + 60_000
  while (!state && !instance.exited && Date.now() < deadline) {
    try {
      const response = await fetch(`${instance.origin}/__app/state`, {
        signal: AbortSignal.timeout(Math.min(5000, deadline - Date.now())),
      })
      if (response.ok) state = await response.json()
    } catch {
      // 服务还没监听上
    }
    if (!state) await sleep(500)
  }
  expect(!instance.exited, 'App 启动后没有保持运行')
  expect(!!state, '本地服务 60 秒内没有应答')
  return state
}

// 等下载的状态满足条件
const downloadStatus = async (instance, ready, message) => {
  let status
  const deadline = Date.now() + 60_000
  while (!status && !instance.exited && Date.now() < deadline) {
    try {
      const current = await getJson(instance, '/__app/download')
      if (ready(current)) status = current
    } catch {
      // 服务还没监听上
    }
    if (!status) await sleep(100)
  }
  expect(!instance.exited, `App 在下载时退出了：${message}`)
  expect(!!status, message)
  return status
}

// 等到条件成立
const waitUntil = async (ready, message) => {
  const deadline = Date.now() + 30_000
  while (!(await ready()) && Date.now() < deadline) await sleep(100)
  expect(await ready(), message)
}

const stop = async (instance) => {
  if (instance.exited) return
  instance.app.kill()
  await Promise.race([once(instance.app, 'exit'), sleep(5000)])
  if (!instance.exited) instance.app.kill('SIGKILL')
}

let source
try {
  // ---- 1. 本地数据集优先 ----
  const local = await launch([dataset])
  current = local
  try {
    const state = await stateOf(local)
    expect(!state.problem, `数据集目录被拒绝：${state.problem}`)
    expect(resolve(state.datasetDir) === resolve(dataset), `数据集目录不对：${state.datasetDir}`)

    const image = await get(local, '/images/00.%E6%80%BB%E7%9B%AE/00_0004_L.jpg')
    expect(image.status === 200 && image.text === 'ok', `中文路径的文件没读到：${image.status} ${image.text.slice(0, 80)}`)
    const index = await get(local, '/')
    expect(index.status === 200 && index.text.includes('id="root"'), `查看器首页没送出：${index.status}`)
    expect(!index.text.includes('kxzd-demo'), '有本地数据集时不应出现示例提示条')
    expect(!index.text.includes('kxzd-dl'), '有本地数据集、没有下载时不应出现下载界面')
    expect((await get(local, '/catalog/3.json')).status === 404, '有本地数据集时示例的页目不应出现')
    const escape = await get(local, '/C:/Windows/win.ini')
    expect(escape.status === 404, `带盘符的请求应该被拒绝，实际返回 ${escape.status}`)
    console.log(`本地数据集：通过 ${JSON.stringify(state)}`)
  } finally {
    await stop(local)
  }

  // ---- 2. 没有可用的数据集时打开内置示例 ----
  const demo = await launch([], { KXZD_DATASET_DIR: notADataset })
  current = demo
  try {
    const state = await stateOf(demo)
    expect(state.problem?.includes('data/catalog.json'), `不是数据集的目录应被拒绝：${JSON.stringify(state)}`)

    const index = await get(demo, '/')
    expect(index.status === 200 && index.text.includes('id="root"'), `查看器首页没送出：${index.status}`)
    expect(index.text.includes('kxzd-demo'), '示例提示条没有注入首页')
    expect(index.text.includes('class="kxzd-download-entry"') && index.text.includes('class="kxzd-dl"'), '示例首页没带下载界面')
    expect(index.text.includes('"pages":[312,313]'), '页目不是示例的两页')
    const catalog = await get(demo, '/catalog/3.json')
    expect(catalog.status === 200 && catalog.text.startsWith('[{"page":312'), `示例的页目没读到：${catalog.status}`)
    const annotation = await get(demo, '/annotations/kwyd-00312.json')
    expect(annotation.status === 200 && annotation.text.startsWith('{'), `示例的标注没读到：${annotation.status}`)
    const preview = await get(demo, '/images/003/kwyd-00312.webp')
    expect(preview.status === 200 && startsWith(preview.bytes, 0x52, 0x49, 0x46, 0x46), `示例的预览图没读到：${preview.status}`)
    const scan = await get(demo, '/data/%E5%AD%90%E9%9B%86/images/01_0006_L.jpg')
    expect(scan.status === 200 && startsWith(scan.bytes, 0xff, 0xd8, 0xff) && scan.bytes.length > 1_000_000, `示例的原图没读到：${scan.status} ${scan.bytes.length} 字节`)
    console.log(`内置示例：通过 ${JSON.stringify(state)}`)
  } finally {
    await stop(demo)
  }

  // ---- 3. 下载数据集：关窗之后接着下，下完直接打开 ----
  source = await startSource()
  const config = join(scratch, '配置 目录')
  const downloadEnv = { KXZD_DATASET_DIR: notADataset, KXZD_CONFIG_DIR: config, KXZD_DOWNLOAD_MANIFEST: source.manifest }
  const downloading = await launch([], downloadEnv)
  current = downloading
  try {
    await stateOf(downloading)
    expect((await getJson(downloading, '/__app/download')).state === 'none', '还没下载时状态应是 none')
    // 别的网页发不出带自定义头的请求
    expect((await fetch(`${downloading.origin}/__app/download/start`, { method: 'POST' })).status === 403, '不带自定义头的请求应该被拒绝')
    expect((await post(downloading, '/__app/download/start')).state === 'running', '开始下载后状态应是 running')
    await waitUntil(() => source.held() >= 1, '拖住的那个包一直没有被请求')
  } finally {
    // 关窗：下载还在进行
    await stop(downloading)
  }

  // 再启动：自己接着下（进度记录写着没暂停）
  const resumed = await launch([], downloadEnv)
  current = resumed
  try {
    await stateOf(resumed)
    const status = await downloadStatus(resumed, status => status.state === 'running' && status.dir, '重新启动后没有接着下')
    expect(status.previewsTotal === 3 && status.originalsTotal === 1, `清单不对：${JSON.stringify(status)}`)
    await waitUntil(() => source.held() >= 2, '接着下时没有再来要拖住的那个包')
    const before = await get(resumed, '/')
    expect(before.text.includes('kxzd-demo') && before.text.includes('class="kxzd-dl"'), '下载还没完成时首页应是示例加下载界面')

    source.release()
    const done = await downloadStatus(resumed, status => status.state === 'done', '下载没有完成')
    expect(done.bytes === done.total && done.previewsDone === 3 && done.originalsDone === 1, `下载的结果不对：${JSON.stringify(done)}`)

    // 窗口里还没有可用的数据集：下完直接换成它
    const after = await get(resumed, '/')
    expect(after.text.includes('id="dataset-directory"'), '下完之后首页没有换成下好的数据集')
    expect(!after.text.includes('kxzd-demo') && !after.text.includes('class="kxzd-dl"'), '下完之后首页不该再有提示条和下载界面')
    const catalog = await get(resumed, '/catalog/3.json')
    expect(catalog.status === 200 && catalog.text.includes('./images/original/003/kwyd-00312.jpg'), `下好的目录里页目没指向原图：${catalog.status}`)
    const scan = await get(resumed, '/images/original/003/kwyd-00312.jpg')
    expect(scan.status === 200 && scan.text === 'jpg 312', `下好的原图读不到：${scan.status} ${scan.text}`)
    // 目录记住了，下次启动直接进这个数据集
    const settings = JSON.parse(await readFile(join(config, 'settings.json'), 'utf8'))
    expect(resolve(settings.datasetDir) === resolve(done.dir), `没有记住下好的目录：${JSON.stringify(settings)}`)
    const state = await getJson(resumed, '/__app/state')
    expect(!state.problem && resolve(state.datasetDir) === resolve(done.dir), `当前数据集不是下好的那个：${JSON.stringify(state)}`)
    console.log(`下载数据集：通过 ${JSON.stringify(done)}`)
  } finally {
    await stop(resumed)
    await source.close()
  }
} catch (error) {
  console.error(`启动检查失败：${error.message}\n${current?.output ?? ''}`)
  process.exitCode = 1
} finally {
  await source?.close()
  await rm(scratch, { recursive: true, force: true })
}
