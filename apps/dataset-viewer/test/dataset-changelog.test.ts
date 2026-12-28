import { deepEqual, equal, match, ok } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'

const server = await createServer({
  root: appRoot, configFile: false, cacheDir: join(generatedDataDir(), '.vite-dataset-changelog-test'),
  resolve: { alias: { '@': join(appRoot, 'src') } },
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { DATASET_CHANGELOG_VERSIONS } = await server.ssrLoadModule('/src/dataset-changelog.tsx')
const { ChangelogDialog } = await server.ssrLoadModule('/src/changelog.tsx')

test('the bundled dataset changelog starts at the locked dataset version and entries are complete', () => {
  // 页脚数据集版本来自 dataset.lock.json（见 vite.config.ts），弹窗内容来自仓库根的 DATASET_CHANGELOG.md，两者应同步。
  const releaseVersion = (JSON.parse(
    readFileSync(join(appRoot, '../../dataset.lock.json'), 'utf8'),
  ) as { dataset: { releaseVersion: string } }).dataset.releaseVersion
  ok(DATASET_CHANGELOG_VERSIONS.length > 0, 'DATASET_CHANGELOG.md 里没有正式版本小节')
  equal(DATASET_CHANGELOG_VERSIONS[0].version, releaseVersion)
  for (const entry of DATASET_CHANGELOG_VERSIONS) {
    match(entry.version, /^v\d+\.\d+\.\d+$/)
    match(entry.date, /^\d{4}-\d{2}-\d{2}$/)
    ok(entry.items.length > 0, `${entry.version} 没有更新条目`)
  }
})

test('the dataset changelog dialog renders under its own label', () => {
  const html = renderToStaticMarkup(createElement(ChangelogDialog, {
    label: '數據集更新日誌', versions: DATASET_CHANGELOG_VERSIONS, showLead: false, onClose: () => {},
  }))
  match(html, /<dialog\b[^>]*class="proof-dialog changelog-dialog"[^>]*aria-label="數據集更新日誌"/)
  match(html, /aria-label="關閉數據集更新日誌"/)
  // 每个数据集版本都带标题小节，最新版本在最前。
  const headings = [...html.matchAll(/<h3>(v[\d.]+)<time/g)]
  deepEqual(headings.map(([, version]) => version), DATASET_CHANGELOG_VERSIONS.map(entry => entry.version))
  ok(!html.includes('源仓库提交'))
  ok(!html.includes('首个带标签的正式发布'))
})
