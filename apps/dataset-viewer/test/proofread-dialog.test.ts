import { match, doesNotMatch, ok } from 'node:assert/strict'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement, createRef } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'
import { annotations } from './examples.ts'
import { projectSelection } from '../src/ocr-selection.ts'

const server = await createServer({
  root: appRoot, configFile: false, cacheDir: join(generatedDataDir(), '.vite-proofread-test'),
  resolve: { alias: { '@': join(appRoot, 'src') } },
  define: { 'import.meta.env.VITE_APP_VERSION': '"9.9.9"', 'import.meta.env.VITE_BUILD_DATE': '"2000-01-02"' },
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { ProofreadDialog } = await server.ssrLoadModule('/src/proofread-dialog.tsx') as typeof import('../src/proofread-dialog.tsx')

test('desktop proofread uses the same selectable-cell submission interface as web', t => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __KXZD_DESKTOP__: true } })
  t.after(() => {
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  const data = annotations(312)
  const [cell] = [...data.ocr!.cells.values()].filter(item => item.points)
  ok(cell)
  const range = { start: cell.start, end: cell.end, direction: 'forward' as const }
  const selection = projectSelection(data.ocr!, range)
  const html = renderToStaticMarkup(createElement(ProofreadDialog, {
    scan: createRef<HTMLElement>(), data, layout: data.layout!, selection, range,
    directory: { pages: [312], lookup: async () => ({ page: 312, image: null, width: 1, height: 1, sha256: null }) },
    place: { volume: '子集上', radical: '一部', headword: '一' }, cssFonts: true, onClose() {},
  }))
  match(html, /aria-label="原图裁片"/)
  match(html, /aria-label="渲染图裁片"/)
  match(html, /class="proof-controls"/)
  doesNotMatch(html, /aria-label="错误类别"/)
})
