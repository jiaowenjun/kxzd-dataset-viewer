import { createReadStream, readFileSync } from 'node:fs'
import path from 'node:path'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig, type Connect, type Plugin } from 'vite'
import { fontFiles } from './src/font-files.ts'
import { FIRST_READING_PAGE, type DatasetIndex } from './src/catalog.ts'
import { datasetIndex, readViewerDataset, sourceFile } from './scripts/dataset.ts'
import { assetDirs, dataDir, generatedDataDir } from './scripts/paths.ts'
import { localResources } from './scripts/viewer/local.ts'

// 只为开发和预览映射清单里的资源。每次请求重新打开文件，补字后刷新即可。
function localAssets(mode: string): Plugin {
  const { fonts: fontDir } = assetDirs(mode)
  const dataRoot = dataDir(mode)
  let resources: ReturnType<typeof localResources> | undefined
  const attach = (middlewares: Connect.Server) => {
    const files = new Map<string, string>()
    for (const file of fontFiles) files.set('/fonts/' + file, path.resolve(fontDir, file))
    const dataset = readViewerDataset(dataRoot)
    const index: DatasetIndex = datasetIndex(dataset)
    resources = localResources(index, mode)
    for (const [name, path] of resources.files) files.set('/' + name, path)
    for (const { image, annotation } of index.pages) {
      if (image && /\.jpg$/i.test(image)) files.set('/' + encodeURI(image), sourceFile(dataRoot, image))
      if (annotation) files.set('/' + encodeURI(annotation), sourceFile(dataRoot, annotation))
    }
    middlewares.use((req, res, next) => {
      if (req.method !== 'GET' && req.method !== 'HEAD') return next()
      const url = (req.url ?? '').split('?')[0]
      const bucket = url.match(/^\/catalog\/(\d+)\.json$/)
      const entries = bucket && resources?.catalog.buckets.get(Number(bucket[1]))
      if (entries) {
        res.setHeader('Content-Type', 'application/json')
        res.end(JSON.stringify(entries))
        return
      }
      const file = files.get(url)
      if (!file) return next()
      const stream = createReadStream(file)
      stream.on('open', () => {
        const types: Record<string, string> = { '.ttf': 'font/ttf', '.webp': 'image/webp',
          '.css': 'text/css', '.json': 'application/json', '.woff': 'font/woff',
          '.woff2': 'font/woff2', '.jpg': 'image/jpeg' }
        res.setHeader('Content-Type', types[path.extname(file).toLowerCase()])
        res.setHeader('Cache-Control', /\.(ttf|json|css)$/.test(file) ? 'no-cache' : 'private, max-age=300')
        if (req.method === 'HEAD') res.end()
        else stream.pipe(res)
      })
      stream.on('error', () => {
        if (res.headersSent) res.destroy()
        else next()
      })
      res.on('close', () => stream.destroy())
    })
  }
  return {
    name: 'local-dataset-assets',
    transformIndexHtml(html) { return resources?.catalog.inject(html) ?? html },
    configureServer(server) { attach(server.middlewares) },
    configurePreviewServer(server) { attach(server.middlewares) },
  }
}

export default defineConfig(({ mode }) => {
  const generated = generatedDataDir()
  // 查看器版本与桌面安装包同号，推广页页脚在构建时读取，免得再多一处要手动递增的版本号。
  const appVersion = (JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, '../dataset-desktop/tauri.conf.json'), 'utf8'),
  ) as { version: string }).version
  // 数据集版本取自锁定的快照，与部署脚本核对的 manifest.datasetVersion 同源；去掉前导 v 与阅读端展示一致。
  const datasetVersion = ((JSON.parse(
    readFileSync(path.resolve(import.meta.dirname, '../../dataset.lock.json'), 'utf8'),
  ) as { dataset: { releaseVersion: string } }).dataset.releaseVersion).replace(/^v/, '')
  const generatedData: Plugin = {
    name: 'generated-dataset-data',
    resolveId(id) {
      if (id === 'virtual:kxzd/search-data') return '\0kxzd/search-data'
      if (id === 'virtual:kxzd/toc-data') return '\0kxzd/toc-data'
    },
    load(id) {
      if (id === '\0kxzd/search-data') {
        return `export const { leaves } = ${readFileSync(path.join(generated, 'search-data.json'), 'utf8')}`
      }
      if (id === '\0kxzd/toc-data') {
        return `export const { toc } = ${readFileSync(path.join(generated, 'toc-data.json'), 'utf8')}`
      }
    },
  }
  return {
    base: './',
    appType: 'mpa',
    publicDir: false,
    plugins: [generatedData, react(), tailwindcss(), localAssets(mode)],
    resolve: { alias: { '@': path.resolve(import.meta.dirname, 'src') } },
    define: {
      'import.meta.env.VITE_FIRST_READING_PAGE': JSON.stringify(FIRST_READING_PAGE),
      'import.meta.env.VITE_APP_VERSION': JSON.stringify(appVersion),
      'import.meta.env.VITE_DATASET_VERSION': JSON.stringify(datasetVersion),
    },
    server: {
      host: '127.0.0.1', port: 5176, strictPort: true,
      proxy: {
        '/__app/corrections': process.env.KXZD_CORRECTIONS_API ?? 'http://127.0.0.1:39315',
      },
    },
  }
})
