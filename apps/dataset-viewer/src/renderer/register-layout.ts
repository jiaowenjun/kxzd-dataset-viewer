import type { PageRegister } from './PagePaper'
import { grid } from './page-layout.ts'
import { registerRows, type RegisterLine, type RegisterRow } from './register-line.ts'

export type RegisterRowLayout = RegisterRow & { pitch: number; squash: number }

/** 鱼尾下半栏从第七个小格开始，到页码线为止。所有长度均为显示像素。 */
export function registerLayout(register: PageRegister, unitV: number) {
  const { width, lower, at, lead, tall, tail, lowerHeight } = register
  const top = 1 + 6 * unitV
  const ruleTop = 1 + (at + lowerHeight) * grid.rows * unitV + lead + tall + tail
  const height = ruleTop - top
  const groupGap = 0.35 * width
  const rows = lower ? layoutRows(lower, height, unitV, width, groupGap) : []
  return { top, height, ruleTop, groupGap, rows }
}

function layoutRows(line: RegisterLine, height: number, unitV: number, width: number, groupGap: number): RegisterRowLayout[] {
  // 页码保持原有压缩比例，先预留其完整高度。
  const leafCount = [...line.leaf].length
  const leafSquash = leafCount <= 1 ? 1 : leafCount === 2 ? 0.8 : 0.6
  const compactPitch = 0.7 * width
  const leafPitch = compactPitch * leafSquash
  return registerRows(line).map(row => {
    if (row.kind === 'leaf') return { ...row, pitch: leafPitch, squash: leafSquash }
    if (row.kind !== 'strokes' || !line.strokes || !line.radical) return { ...row, pitch: unitV, squash: 1 }

    // 卷名、部首各自后空一格。余画组间的空格只占组距。
    const groups = row.text.split(' ')
    const count = [...groups.join('')].length
    const fixed = ([...line.juan].length + [...line.radical].length + 2) * unitV
    const available = height - fixed - leafPitch * leafCount - groupGap * (groups.length - 1)
    // 短余画保持正文行高。空间紧张时，页码上方留两个压缩后的字格，
    // 字距收至页码的自然行高后再同步压扁字形，避免相邻笔画重叠。
    const pitch = available >= (count + 1) * unitV ? unitV : available / (count + 2)
    return { ...row, pitch, squash: Math.min(1, pitch / compactPitch) }
  })
}
