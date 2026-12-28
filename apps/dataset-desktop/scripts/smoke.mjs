import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// 启动检查：验证本地资源优先、无本地数据时的 Web 首页与在线查看，以及下载中断后的续传和本地优先读取。
// 下载配置和数据路径都指向临时目录，不碰这台机器上的设置。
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
// 阅读器也会预取首页原图。只在续传测试期间挂起原图，等下载任务恢复后再放行。
const startSource = async () => {
  const files = [
    ['fonts/font.ttf', 'font'],
    ['data/catalog.json', JSON.stringify({ collections: [{name:'子集',manifest:'子集/manifest.json'},{name:'丑集',manifest:'丑集/manifest.json'}] })],
    ['data/子集/manifest.json', JSON.stringify({pages:[{page:312,page_id:'kwyd-00312',image_status:'available',image:{path:'images/1.jpg',width:830,height:1441}}]})],
    ['data/子集/labels/coverage.json', '{"pages":[]}'],
    ['data/子集/images/1.jpg', 'jpg 312'],
    ['data/子集/labels/annotations/kwyd-00312.json', JSON.stringify({
      transcription: '一', layout_detection: {fish_tail_column:{source_register:'{子集上 一部 一}'}}
    })],
    ['data/丑集/manifest.json', JSON.stringify({pages:[{page:400,page_id:'kwyd-00400',image_status:'available',image:{path:'images/2.jpg',width:830,height:1441}}]})],
    ['data/丑集/labels/coverage.json', '{"pages":[]}'],
    ['data/丑集/images/2.jpg', 'online scan'],
    ['data/丑集/labels/annotations/kwyd-00400.json', JSON.stringify({
      transcription: '二', layout_detection: {fish_tail_column:{source_register:'{丑集上 二部 二}'}}
    })],
  ].map(([name, value]) => ({ name, bytes:Buffer.from(value) }))
  const waiting = []
  let holding = false
  const server = http.createServer((request, response) => {
    const name = decodeURIComponent(request.url.slice(1))
    const item = files.find(item => item.name === name)
    if (!item) {
      response.writeHead(404).end()
      return
    }
    const respond = () => {
      const range = /^bytes=(\d+)-$/.exec(request.headers.range ?? '')
      const start = range ? Number(range[1]) : 0
      response.writeHead(range ? 206 : 200, {
        'Content-Type': 'application/octet-stream',
        'Content-Length': item.bytes.length - start,
        ...(range ? { 'Content-Range': `bytes ${start}-${item.bytes.length - 1}/${item.bytes.length}` } : {}),
      })
      response.end(item.bytes.subarray(start))
    }
    if (name === 'data/子集/images/1.jpg' && holding) {
      waiting.push(respond)
      return
    }
    respond()
  })
  await new Promise(done => server.listen(0, '127.0.0.1', done))
  const base = `http://127.0.0.1:${server.address().port}/`
  const manifest = join(scratch, '下载清单.json')
  await writeFile(manifest, JSON.stringify({
    revision: 'a'.repeat(40), base,
    files: files.map(({name,bytes}) => [name, bytes.length, createHash('sha256').update(bytes).digest('hex')]),
  }))
  return {
    manifest,
    hold: () => { holding = true },
    held: () => waiting.length,
    release: () => {
      holding = false
      waiting.splice(0).forEach(respond => respond())
    },
    close: () => new Promise(done => server.close(done)),
  }
}

// 启动一个实例。KXZD_DATASET_DIR 指向不是数据集的目录时 App 回落到在线资源——比不带目录稳，
// 不受这台机器上记住的目录影响。
const launch = async (args, env = {}) => {
  const port = await freePort()
  const instance = { app: spawn(exe, args, { env: { ...process.env, KXZD_CONFIG_DIR: join(scratch,'config'), KXZD_DOWNLOAD_DIR: join(scratch,'下载 目录'), KXZD_PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'] }), origin: `http://127.0.0.1:${port}`, exited: false, output: '' }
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
const hasMarketingHomepage = async (instance, index) => {
  const scriptPath = index.text.match(/<script\b[^>]*\bsrc="([^"]+)"/)?.[1]
  if (!scriptPath) return false
  const bundlePath = new URL(scriptPath, instance.origin + '/').pathname
  const bundle = await get(instance, bundlePath)
  return bundle.status === 200 && bundle.text.includes('古籍數字化，不止於文本') &&
    bundle.text.includes('開始預覽') && bundle.text.includes('下載數據集') &&
    bundle.text.includes('kxzd-download-datasets')
}
const getJson = async (instance, path) => (await fetch(instance.origin + path)).json()
// 下载界面发出的请求：带自定义头
const post = async (instance, path, body) => (await fetch(instance.origin + path, {
  method: 'POST', headers: { 'x-kxzd-app': '1', 'content-type': 'application/json' }, body: JSON.stringify(body)
})).json()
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

const waitingForImage = status => status.state === 'running' && status.finished === 5 &&
  status.active.some(file => file.path === 'data/子集/images/1.jpg')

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
    expect(index.text.includes('class="kxzd-dl"'), '已有本地数据集时也应保留首页下载面板')
    expect(!index.text.includes('kxzd-dl-chip') && index.text.includes("window.addEventListener('kxzd-download-datasets'"), '下载面板应注入首页且不常驻顶栏')
    const escape = await get(local, '/C:/Windows/win.ini')
    expect(escape.status === 404, `带盘符的请求应该被拒绝，实际返回 ${escape.status}`)
    console.log(`本地数据集：通过 ${JSON.stringify(state)}`)
  } finally {
    await stop(local)
  }

  // ---- 2. 没有本地数据时显示 Web 首页并读取线上资源 ----
  source = await startSource()
  const online = await launch([], { KXZD_DATASET_DIR: notADataset, KXZD_DOWNLOAD_MANIFEST: source.manifest })
  current = online
  try {
    const state = await stateOf(online)
    expect(state.problem?.includes('data/catalog.json'), `不是数据集的目录应被拒绝：${JSON.stringify(state)}`)

    const index = await get(online, '/')
    expect(index.status === 200 && index.text.includes('id="root"'), `查看器首页没送出：${index.status}`)
    expect(await hasMarketingHomepage(online, index), '桌面端应使用包含 Web 营销首页的共享前端')
    expect(index.text.includes('class="kxzd-dl"') && !index.text.includes('kxzd-dl-chip') && index.text.includes("window.addEventListener('kxzd-download-datasets'"), '下载面板应注入首页且不常驻顶栏')
    const catalog = await getJson(online, '/data/catalog.json')
    expect(catalog.collections.map(c => c.name).join() === '子集,丑集', '在线目录应包含未下载分集')
    const manifest = await getJson(online, '/data/丑集/manifest.json')
    expect(manifest.pages[0].page === 400, '未下载分集的页目应在线读取')
    expect((await get(online, '/data/丑集/images/2.jpg')).text === 'online scan', '未下载分集的原图应在线读取')
    expect((await get(online, '/data/丑集/labels/annotations/kwyd-00400.json')).status === 200, '未下载分集的标注应在线读取')
    console.log(`线上数据源：通过 ${JSON.stringify(state)}`)
  } finally {
    await stop(online)
  }

  // ---- 3. 下载数据集：关窗之后接着下，本地资源优先，其他分集在线读取 ----
  const config = join(scratch, '配置 目录')
  const downloadEnv = { KXZD_DATASET_DIR: notADataset, KXZD_CONFIG_DIR: config, KXZD_DOWNLOAD_MANIFEST: source.manifest }
  source.hold()
  const downloading = await launch([], downloadEnv)
  current = downloading
  try {
    await stateOf(downloading)
    expect((await getJson(downloading, '/__app/download')).state === 'none', '还没下载时状态应是 none')
    // 别的网页发不出带自定义头的请求
    expect((await fetch(`${downloading.origin}/__app/download/start`, { method: 'POST' })).status === 403, '不带自定义头的请求应该被拒绝')
    expect((await post(downloading, '/__app/download/start', { names: ['子集'] })).state === 'running', '开始下载后状态应是 running')
    await downloadStatus(downloading, status => waitingForImage(status) && source.held() > 0, '下载任务没有等到挂起的原图')
  } finally {
    // 关窗：下载还在进行
    await stop(downloading)
  }

  // 再启动：自己接着下（进度记录写着没暂停）
  const beforeRestart = source.held()
  const resumed = await launch([], downloadEnv)
  current = resumed
  try {
    await stateOf(resumed)
    const status = await downloadStatus(resumed, status => waitingForImage(status) && source.held() > beforeRestart, '重新启动后没有继续请求挂起的原图')
    expect(status.files === 6 && status.names.join() === '子集', `清单不对：${JSON.stringify(status)}`)
    const before = await get(resumed, '/')
    expect(await hasMarketingHomepage(resumed, before) && before.text.includes('class="kxzd-dl"'), '下载期间仍应显示 Web 首页和下载面板')

    source.release()
    const done = await downloadStatus(resumed, status => status.state === 'done', '下载没有完成')
    expect(done.bytes === done.total && done.finished === 6 && done.ready && done.reused >= 2, `下载的结果不对：${JSON.stringify(done)}`)

    // 已下载的分集加入本地资源优先路径
    const after = await get(resumed, '/')
    expect(after.text.includes('class="kxzd-dl"'), '下载后首页仍保留下载面板')
    const catalog = await getJson(resumed, '/data/catalog.json')
    expect(catalog.collections.map(c => c.name).join() === '子集,丑集', '目录应同时保留本地与在线分集')
    expect(catalog.collections[0].registers[0][1] === '{子集上 一部 一}', '目录未使用本地鱼尾栏')
    const rows = await getJson(resumed, '/__app/reader/子集')
    expect(rows[0][0] === 312 && rows[0][1] === '一', '本地检索文本与标注不符')
    const scan = await get(resumed, '/data/子集/images/1.jpg')
    expect(scan.status === 200 && scan.text === 'jpg 312', `下好的原图读不到：${scan.status} ${scan.text}`)
    expect((await get(resumed, '/data/丑集/images/2.jpg')).text === 'online scan', '未下载分集仍应在线读取')
    // 下载完成不会隐式改写数据集配置，目录由下载器页面的“更改…”显式设置
    const state = await getJson(resumed, '/__app/state')
    expect(!existsSync(join(config, 'settings.json')), '下载完成不应写入目录配置')
    expect(resolve(state.datasetDir) === resolve(notADataset) && !state.problem && resolve(done.dir) === resolve(notADataset), `数据集配置被隐式改写：${JSON.stringify(state)}`)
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
