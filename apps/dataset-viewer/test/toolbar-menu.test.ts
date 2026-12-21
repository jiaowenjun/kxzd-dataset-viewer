import { equal } from 'node:assert/strict'
import { test } from 'node:test'
import { nextOpenMenu, type ToolbarMenu } from '../src/use-toolbar-menu.ts'

const menus: readonly ToolbarMenu[] = ['toc', 'search', 'outline', 'ocr', 'zoom']

test('opening a menu makes it the open one, taking over from whichever was open', () => {
  equal(nextOpenMenu(null, 'search', true), 'search')
  equal(nextOpenMenu('search', 'ocr', true), 'ocr')
})

test('a menu closing clears the open one only when it is the one open', () => {
  equal(nextOpenMenu('search', 'search', false), null)
  equal(nextOpenMenu(null, 'search', false), null)
  // 已被「文本」顶掉的「搜索」补报一声关：现在开着的「文本」不动。
  equal(nextOpenMenu('ocr', 'search', false), 'ocr')
})

test('every pair of menus hands over whichever order their reports arrive in', () => {
  for (const first of menus) for (const second of menus) {
    if (first === second) continue
    const opened = nextOpenMenu(nextOpenMenu(null, first, true), second, true)
    equal(opened, second)
    // 先开的那个迟到的关报文关不掉后开的；后开的自己关了才都没有开的。
    equal(nextOpenMenu(opened, first, false), second)
    equal(nextOpenMenu(opened, second, false), null)
  }
})
