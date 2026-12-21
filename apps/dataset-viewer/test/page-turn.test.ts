import { deepEqual } from 'node:assert/strict'
import { test } from 'node:test'
import { turnButton } from '../src/page-turn.ts'

// 古籍自右向左读：往左翻是下一页，往右翻是上一页。两侧翻页键的动作要与键盘的 ←／→ 同向，
// 提示里写的按键才是真正对应的那个。
test('the left page-turn button goes to the next page and the right one to the previous', () => {
  deepEqual(turnButton('left'), { direction: 1, label: '下一页（← 或 PageDown）' })
  deepEqual(turnButton('right'), { direction: -1, label: '上一页（→ 或 PageUp）' })
})
