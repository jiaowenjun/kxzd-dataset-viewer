import { equal, ok } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// 磨砂控件（dataset.css）与桌面端注入的示例提示条（demo-notice.html）里，带前缀的 backdrop-filter 必须写在无前缀的之前。
// 构建时 Lightning CSS 把紧随其后的带前缀声明当成对前一条的覆盖，只留下 -webkit- 那条；Chromium（Edge、WebView2、Chrome）
// 只认无前缀的 backdrop-filter，磨砂就整个消失，而 WebKit 两条都认，macOS 版看不出来。
const sources = [
  ['the viewer stylesheet', new URL('../src/dataset.css', import.meta.url), 4],
  ['the desktop demo notice', new URL('../../dataset-desktop/src/demo-notice.html', import.meta.url), 1],
] as const

for (const [name, url, frosted] of sources) test(`${name} declares the prefixed backdrop filter before the unprefixed one`, () => {
  const css = readFileSync(url, 'utf8').replace(/\/\*.*?\*\//gs, '')
  let seen = 0
  // 最内层的花括号块即规则体（@media 里的规则各自成块）
  for (const rule of css.matchAll(/\{([^{}]*)\}/g)) {
    const properties = rule[1].split(';').map(declaration => declaration.split(':')[0].trim().toLowerCase())
    const glass = properties.filter(property => property === 'backdrop-filter' || property === '-webkit-backdrop-filter')
    if (glass.length === 0) continue
    seen++
    ok(glass.at(-1) === 'backdrop-filter', `${url.pathname}: 带前缀的 backdrop-filter 之后要跟着一条无前缀的，实际顺序是 ${glass.join(', ')}`)
  }
  ok(seen >= frosted, `${url.pathname}: 应有至少 ${frosted} 条磨砂规则，只找到 ${seen} 条`)
})

// 选择器与规则体成对取出。嵌在 @media 里的规则从外层的 { 之后起算。
function viewerRules(...selectors: string[]) {
  const css = readFileSync(new URL('../src/dataset.css', import.meta.url), 'utf8').replace(/\/\*.*?\*\//gs, '')
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, group]) => {
      const names = group.split(',').map(selector => selector.trim())
      return selectors.every(selector => names.includes(selector))
    })
    .map(match => match[2])
}

test('the selection arrow and panel use one masked layer with the same glass as the other menus', () => {
  const shared = viewerRules('.dataset-topbar', '.menu-surface:not(.selection-menu)', '.selection-menu::before').join('\n')
  ok(shared.includes('var(--float-glass)'))
  ok(/backdrop-filter:\s*blur\(/.test(shared))
  ok(viewerRules('.dataset-topbar', '.menu-surface').join('\n').includes('var(--float-line)'))
  const surface = viewerRules('.selection-menu::before').join('\n')
  ok(/mask:\s*var\(--menu-shape\)/.test(surface))
  ok(!surface.includes('color-mix('))
})

test('the disabled page button dims its tint, border and icon, never the frosted layer itself', () => {
  const disabled = viewerRules('.page-float button:disabled')
  equal(disabled.length, 1)
  // 带 backdrop-filter 的按钮整体带 opacity 时，合成器会把模糊后的底图连同这一层按比例混回原画面：
  // 模糊被冲淡、原样内容透出来，不可用的翻页键就成了透明圆圈（Windows 实机所见）。
  // 调暗只落在底色、边框、图标上；IconButton 走 shadcn Button，基类自带 disabled:opacity-50，所以这里要显式写 1。
  const opacity = disabled[0].match(/(?:^|;)\s*opacity\s*:\s*([^;]*)/)?.[1].trim()
  equal(opacity, '1', `不可用的翻页键要保持整层不透明：${disabled[0].trim()}`)
})
