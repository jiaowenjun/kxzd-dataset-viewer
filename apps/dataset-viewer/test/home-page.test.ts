import { deepEqual, doesNotMatch, equal, match, ok } from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'

const server = await createServer({
  root: appRoot, configFile: false, cacheDir: join(generatedDataDir(), '.vite-home-test'),
  resolve: { alias: { '@': join(appRoot, 'src') } },
  // 查看器与数据集版本号由 vite.config.ts 在构建时注入，这里给哨兵值，确认页脚读的是注入值而非写死的字符串。
  define: { 'import.meta.env.VITE_APP_VERSION': '"9.9.9"', 'import.meta.env.VITE_DATASET_VERSION': '"0.0.4"' },
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { HomePage, openDatasetDownloader, detectDownloadPlatform, resolveDownload, windowsInstallerUrl } = await server.ssrLoadModule('/src/home-page.tsx')

test('the browse link opens page 312 and the embedded preview shows all outline types', () => {
  const html = renderToStaticMarkup(createElement(HomePage))
  const bar = html.match(/<figcaption\b[^>]*>(.*?)<\/figcaption>/s)?.[1]
  ok(bar)
  // 窗口红绿灯只作装饰：按 macOS 的关闭、最小化、缩放排序，且对读屏隐藏。
  match(bar, /^<span class="home-preview__lights" aria-hidden="true">/)
  deepEqual([...bar.matchAll(/<span class="home-preview__light home-preview__light--([\w-]+)"><\/span>/g)].map(([, name]) => name), ['close', 'minimize', 'zoom'])
  const buttons = [...bar.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)]
  deepEqual(buttons.map(([, , label]) => label), ['大字', '小字', '书名', '排版', '纯文本'])
  match(bar, /role="group"[^>]*aria-label="线框显示类别"/)
  match(bar, /role="group"[^>]*aria-label="OCR 显示模式"/)
  for (const [caption, name] of [['线框', '线框显示类别'], ['文本', 'OCR 显示模式']]) {
    const at = bar.indexOf(caption)
    ok(at >= 0, `预览栏缺少「${caption}」说明`)
    ok(at < bar.indexOf(`aria-label="${name}"`), `「${caption}」应排在对应按钮组左边`)
  }
  for (const [, attributes] of buttons) {
    match(attributes, /\bdisabled\b/, '等 iframe 报告对应标注可用后再启用')
    match(attributes, /aria-pressed="false"/)
    match(attributes, /aria-controls="reader-preview"/)
  }
  doesNotMatch(html, /<input\b[^>]*type="range"/)
  const frames = html.match(/<iframe\b[^>]*>/g) ?? []
  equal(frames.length, 1)
  match(frames[0], /title="[^"]+"/)
  const src = frames[0].match(/src="([^"]+)"/)?.[1]
  ok(src)
  const base = 'https://example.org/kxzd-dataset/'
  const preview = new URL(src.replaceAll('&amp;', '&'), base)
  equal(preview.searchParams.get('view'), 'preview')
  preview.searchParams.delete('view')
  const browse = html.match(/<a [^>]*home-button--primary[^>]*href="([^"]+)"/)?.[1]
  equal(browse, '?page=312')
  equal(preview.href, new URL('?page=312', base).href)
})

test('the desktop home page starts preview and opens the downloader beside it', () => {
  const html = renderToStaticMarkup(createElement(HomePage, { desktop: true }))
  const actions = html.match(/<div class="home-actions">(.*?)<\/div>/s)?.[1]
  ok(actions)
  match(actions, /<a [^>]*home-button--primary[^>]*href="\?page=312"[^>]*>开始预览/)
  doesNotMatch(html, />预览</)
  const buttons = [...actions.matchAll(/<button\b([^>]*)>(.*?)<\/button>/gs)]
  equal(buttons.length, 1)
  match(buttons[0][1], /class="home-button home-button--secondary"/)
  match(buttons[0][1], /type="button"/)
  match(buttons[0][2], /class="lucide lucide-download"/)
  match(buttons[0][2], /下载数据集/)
  match(html, /康熙字典阅读器实时预览/)
  match(html, /客户端 v9\.9\.9/)
})

test('the desktop download action opens the injected downloader', t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const window = new EventTarget()
  Object.defineProperty(globalThis, 'window', { configurable: true, value: window })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'window', previous)
    else delete (globalThis as { window?: unknown }).window
  })
  let opened = 0
  window.addEventListener('kxzd-download-datasets', () => { opened += 1 })
  openDatasetDownloader()
  equal(opened, 1)
})

test('the home footer shows both injected versions, each opening its own changelog', () => {
  const html = renderToStaticMarkup(createElement(HomePage))
  // 应用版本与数据集版本各是一个打开对应更新日志的按钮。
  equal(html.match(/<footer\b[^>]*>(.*?)<\/footer>/s)?.[1],
    '<button type="button" class="home-footer__version" aria-label="查看客户端更新日志">客户端 v9.9.9</button>' +
    '<span aria-hidden="true">·</span>' +
    '<button type="button" class="home-footer__version" aria-label="查看数据集更新日志">数据集 v0.0.4</button>')
  doesNotMatch(html, /<dialog\b/)
})

test('the top bar lists all site links and marks the home page as current', () => {
  const html = renderToStaticMarkup(createElement(HomePage))
  const header = html.match(/<header\b[^>]*>(.*?)<\/header>/s)?.[1]
  ok(header)
  match(header, /^<a class="site-brand" href="\?" aria-label="返回首页">/)
  doesNotMatch(html, /shuge\.org/)
  const nav = header.match(/<nav\b[^>]*aria-label="站点导航"[^>]*>(.*?)<\/nav>/s)?.[1]
  ok(nav)
  deepEqual([...nav.matchAll(/<a [^>]*>.*?<\/a>/g)].map(([link]) => link), [
    '<a class="site-nav__link" href="?" aria-current="page">首页</a>',
    '<a class="site-nav__link" href="?view=corrections">勘误</a>',
    '<a class="site-nav__link" href="?view=pua">生僻字</a>',
  ])
  const link = html.match(/<a [^>]*site-github[^>]*>/)?.[0]
  ok(link)
  equal(link.match(/href="([^"]+)"/)?.[1], 'https://github.com/jiaowenjun/kxzd-dataset-viewer')
  match(link, /aria-label="打开查看器 GitHub 仓库"/)
  doesNotMatch(html, /github\.com\/jiaowenjun\/kxzd-ocr-dataset/)
})

const giteePage = 'https://gitee.com/jiaowenjun/kxzd-dataset-viewer/releases/tag/v9.9.9'
const githubPage = 'https://github.com/jiaowenjun/kxzd-dataset-viewer/releases/latest'
const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'

for (const [device, userAgent, maxTouchPoints, label] of [
  ['Windows', 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 10, /客户端/],
  ['macOS', mac, 0, /客户端/],
  ['Linux', 'Mozilla/5.0 (X11; Linux x86_64)', 0, /下载数据集/],
  ['iPad in desktop mode', mac, 5, /下载数据集/],
  ['iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 5, /下载数据集/],
  ['Android', 'Mozilla/5.0 (Linux; Android 15)', 5, /下载数据集/],
  ['unknown platform', '', 0, /下载数据集/],
] as const) {
  test(`the home action offers the appropriate link on ${device}`, t => {
    t.mock.getter(globalThis, 'navigator', () => ({ userAgent, maxTouchPoints }))
    const html = renderToStaticMarkup(createElement(HomePage))
    const action = html.match(/<a [^>]*home-button--secondary[^>]*>.*?<\/a>/s)?.[0]
    ok(action)
    match(action, /href="#"/)
    match(action, /aria-busy="true"/)
    match(action.replace(/<[^>]+>/g, ''), label)
    if (device === 'macOS') match(action, /title="macOS 原生版（DMG），仅适用于 Apple Silicon，需 macOS 27\.2 或更高版本"/)
  })
}

for (const [country, site, href, icon] of [
  ['CN', 'ModelScope', 'https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr', 'modelscope.png'],
  ['US', 'Hugging Face', 'https://huggingface.co/datasets/jiaowenjun/kxzd-ocr', 'huggingface.png'],
] as const) {
  test(`unsupported platforms link directly to ${site} without querying releases`, async () => {
    const requests: string[] = []
    const target = await resolveDownload('other', async (input: RequestInfo | URL) => {
      requests.push(String(input))
      return Response.json({ country })
    })
    deepEqual(requests, ['https://api.country.is/'])
    equal(target.href, href)
    equal(target.site, site)
    ok(target.icon.endsWith('/' + icon))
  })
}

test('unsupported platforms fall back to ModelScope when the country lookup fails', async () => {
  const target = await resolveDownload('other', async () => { throw new Error('offline') })
  equal(target.href, 'https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr')
})

test('platform detection keeps Linux and touch Macintosh devices on the dataset download link', () => {
  equal(detectDownloadPlatform('Mozilla/5.0 (Windows NT 10.0; Win64; x64)', 0), 'windows')
  equal(detectDownloadPlatform(mac, 0), 'mac')
  equal(detectDownloadPlatform(mac, 5), 'other')
  equal(detectDownloadPlatform('Mozilla/5.0 (X11; Linux x86_64)', 0), 'other')
})

test('Windows selects the NSIS installer from the general release', () => {
  const release = {
    assets: [
      { name: 'kxzd-dataset_0.1.0_macos-aarch64.app.zip', browser_download_url: 'https://example.org/app.zip' },
      { name: 'kxzd-dataset_0.1.0_macos-aarch64.dmg', browser_download_url: 'https://example.org/mac.dmg' },
      { name: 'kxzd-dataset-viewer_0.2.0_x64-setup.exe', browser_download_url: 'https://example.org/win.exe' },
    ],
  }
  equal(windowsInstallerUrl(release), 'https://example.org/win.exe')
})

test('latest download URL queries country and the selected release API', async () => {
  const requested: string[] = []
  const fetcher = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input)
    requested.push(url)
    if (url.includes('country.is')) return new Response(JSON.stringify({ country: 'CN' }), { status: 200 })
    return new Response(JSON.stringify({ assets: [{ name: 'kxzd-dataset-viewer_0.2.0_x64-setup.exe', browser_download_url: 'https://gitee.example/latest.exe' }] }), { status: 200 })
  }
  equal((await resolveDownload('windows', fetcher)).href, 'https://gitee.example/latest.exe')
  equal(requested[0], 'https://api.country.is/')
  equal(requested[1], 'https://gitee.com/api/v5/repos/jiaowenjun/kxzd-dataset-viewer/releases/latest')
})

for (const [country, host] of [['CN', 'gitee.com'], ['US', 'github.com'], [undefined, 'gitee.com']] as const) {
  test(`macOS links directly to the native DMG on ${host} for ${country ?? 'unknown location'}`, async () => {
    const requested: string[] = []
    const result = await resolveDownload('mac', async (input: RequestInfo | URL) => {
      requested.push(String(input))
      if (!country) throw new DOMException('Timeout', 'TimeoutError')
      return Response.json({ country })
    })
    deepEqual(requested, ['https://api.country.is/'])
    equal(result.href, `https://${host}/jiaowenjun/kxzd-dataset-viewer/releases/download/macos-v1.1.0/KangxiDictionary-1.1.0-2.dmg`)
  })
}

test('Windows uses the matching desktop release when the latest Gitee release is native Mac', async () => {
  const installer = 'https://gitee.example/windows.exe'
  const result = await resolveDownload('windows', async (input: RequestInfo | URL) => {
    const url = String(input)
    if (url.includes('country.is')) return Response.json({ country: 'CN' })
    if (url.endsWith('/latest')) return Response.json({ tag_name: 'macos-v1.1.0', assets: [] })
    equal(url, 'https://gitee.com/api/v5/repos/jiaowenjun/kxzd-dataset-viewer/releases/tags/v9.9.9')
    return Response.json({ assets: [{ name: 'viewer_x64-setup.exe', browser_download_url: installer }] })
  })
  equal(result.href, installer)
})

test('a country lookup timeout defaults to Gitee and a release failure opens the desktop tag', async () => {
  const requests: { url: string; signal?: AbortSignal | null }[] = []
  const result = await resolveDownload('windows', async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({ url: String(input), signal: init?.signal })
    if (requests.length === 1) throw new DOMException('Timeout', 'TimeoutError')
    return new Response(null, { status: 503 })
  })
  equal(requests[1].url, 'https://gitee.com/api/v5/repos/jiaowenjun/kxzd-dataset-viewer/releases/latest')
  ok(requests.every(request => request.signal instanceof AbortSignal))
  equal(result.href, giteePage)
})

test('a missing installer opens the selected release page instead of downloading a ZIP', async () => {
  const result = await resolveDownload('windows', async (input: RequestInfo | URL) =>
    String(input).includes('country.is')
      ? Response.json({ country: 'JP' })
      : Response.json({ assets: [{ name: 'kxzd-dataset_0.1.0_macos-aarch64.app.zip', browser_download_url: 'https://example.org/app.zip' }] }))
  equal(result.href, githubPage)
})
