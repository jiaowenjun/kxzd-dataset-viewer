import { doesNotMatch, match, ok } from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'

const server = await createServer({
  root: appRoot,
  configFile: false,
  cacheDir: join(generatedDataDir(), '.vite-reader-navigation-test'),
  resolve: { alias: { '@': join(appRoot, 'src') } },
  server: { middlewareMode: true, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true },
})
after(() => server.close())

const { ReaderNavigation } = await server.ssrLoadModule('/src/reader-navigation.tsx')

test('the desktop reader shares the Web return control without a full-screen button', () => {
  ok(ReaderNavigation, 'reader navigation is missing')
  const html = renderToStaticMarkup(createElement(ReaderNavigation, { mode: 'desktop', pageNo: 312 }))
  doesNotMatch(html, /aria-label="全屏"|aria-label="退出全屏"/)
  match(html, /aria-label="返回首页"/)
})

test('the Web reader has the same return control without a full-screen button', () => {
  ok(ReaderNavigation, 'reader navigation is missing')
  const html = renderToStaticMarkup(createElement(ReaderNavigation, { mode: 'web', pageNo: 312 }))
  doesNotMatch(html, /aria-label="全屏"|aria-label="退出全屏"/)
  match(html, /aria-label="返回首页"/)
})

test('the embedded preview keeps its link to open the full reader', () => {
  ok(ReaderNavigation, 'reader navigation is missing')
  const html = renderToStaticMarkup(createElement(ReaderNavigation, { mode: 'preview', pageNo: 312 }))
  match(html, /aria-label="打开当前页阅读"/)
  doesNotMatch(html, /aria-label="全屏"|aria-label="返回首页"/)
})
