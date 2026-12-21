// 翻页方向：古籍自右向左读，往左翻是下一页，往右翻是上一页。
// 两侧的翻页键与键盘的方向键同向（dataset-app.tsx：←、PageDown 去下一页，→、PageUp 去上一页），
// 提示里写的就是这个方向对应的按键。direction 与 step 的参数一致：1 下一页，-1 上一页。
export type TurnSide = 'left' | 'right'

export function turnButton(side: TurnSide): { direction: 1 | -1; label: string } {
  return side === 'left'
    ? { direction: 1, label: '下一页（← 或 PageDown）' }
    : { direction: -1, label: '上一页（→ 或 PageUp）' }
}
