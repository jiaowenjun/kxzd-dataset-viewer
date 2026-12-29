import { deepEqual, equal, match, ok } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'

const server = await createServer({
  root: appRoot, configFile: false, cacheDir: join(generatedDataDir(), '.vite-changelog-test'),
  resolve: { alias: { '@': join(appRoot, 'src') } },
  server: { middlewareMode: true, watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
})
after(() => server.close())
const { CHANGELOG_VERSIONS, ChangelogDialog, parseChangelog } = await server.ssrLoadModule('/src/changelog.tsx')

test('parseChangelog keeps released sections with dates, lead paragraphs and bullets', () => {
  const markdown = [
    '# 更新日志',
    '',
    '面向仓库读者的介绍段落，含 [链接](https://example.org)。',
    '',
    '## 未发布',
    '',
    '- 尚未发布的改动。',
    '',
    '## v0.2.0（2026-12-31）',
    '',
    '数据快照沿用 `v0.0.4`。',
    '',
    '- 第一条带 `代码` 的改动。',
    '- 第二条改动。',
    '',
    '## v0.1.9（2026-12-30）',
    '',
    '首个说明段。',
    '',
    '- 旧改动。',
    '',
  ].join('\n')
  deepEqual(parseChangelog(markdown), [
    {
      version: 'v0.2.0', date: '2026-12-31', lead: '数据快照沿用 `v0.0.4`。',
      items: ['第一条带 `代码` 的改动。', '第二条改动。'],
    },
    { version: 'v0.1.9', date: '2026-12-30', lead: '首个说明段。', items: ['旧改动。'] },
  ])
})

test('the bundled changelog starts at the version being built and every entry is complete', () => {
  // 页脚版本来自 tauri.conf.json（见 vite.config.ts），弹窗内容来自仓库根的 CHANGELOG.md，两者应同步。
  const version = (JSON.parse(
    readFileSync(join(appRoot, '../dataset-desktop/tauri.conf.json'), 'utf8'),
  ) as { version: string }).version
  ok(CHANGELOG_VERSIONS.length > 0, 'CHANGELOG.md 里没有正式版本小节')
  equal(CHANGELOG_VERSIONS[0].version, `v${version}`)
  for (const entry of CHANGELOG_VERSIONS) {
    match(entry.version, /^v\d+\.\d+\.\d+$/)
    match(entry.date, /^\d{4}-\d{2}-\d{2}$/)
    ok(entry.items.length > 0, `${entry.version} 没有更新条目`)
  }
})

test('the changelog dialog renders every version with its update items', () => {
  const html = renderToStaticMarkup(createElement(ChangelogDialog, {
    versions: [
      { version: 'v0.2.0', date: '2026-12-31', lead: '数据快照沿用 `v0.0.4`。', items: ['改动一。'] },
      { version: 'v0.1.9', date: '2026-12-30', lead: '', items: ['改动二。'] },
    ],
    onClose: () => {},
  }))
  match(html, /<dialog\b[^>]*class="proof-dialog changelog-dialog"[^>]*aria-label="客户端更新日志"/)
  match(html, /aria-label="关闭客户端更新日志"/)
  const headings = [...html.matchAll(/<h3>(.*?)<\/h3>/gs)]
  deepEqual(headings.map(([, heading]) => heading.replace(/<[^>]+>/g, '')), ['v0.2.02026-12-31', 'v0.1.92026-12-30'])
  match(headings[0][1], /<time dateTime="2026-12-31">/)
  // 说明段和条目里的行内代码渲染成 code 元素。
  match(html, /<p class="changelog-version__lead">数据快照沿用 <code>v0\.0\.4<\/code>。<\/p>/)
  match(html, /<li>改动一。<\/li>/)
  equal(html.match(/<li>改动[一二]。<\/li>/g)?.length, 2)
  // 没有说明段的版本不输出空段落。
  ok(!html.includes('changelog-version__lead"></p>'))
})

test('the client changelog can hide version snapshot explanations', () => {
  const html = renderToStaticMarkup(createElement(ChangelogDialog, {
    versions: [{ version: 'v0.1.0', date: '2026-12-22', lead: '数据快照为 `cda87d18`。', items: ['改动。'] }],
    showLead: false,
    onClose: () => {},
  }))
  ok(!html.includes('数据快照'))
  match(html, /<li>改动。<\/li>/)
})
