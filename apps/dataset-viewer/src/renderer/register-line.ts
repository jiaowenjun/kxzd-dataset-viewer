// 单页文档中鱼尾下半栏的 source_register，按卷名、部首、余画、叶号分段。
export function parseRegisterLine(line?: string | null) {
  if (typeof line !== 'string' || !/^\{[^{}\n]*\}$/.test(line)) return null
  const fields = line.slice(1, -1).trim().split(/\s+/)
  if (fields.length < 2) return null
  return {
    juan: fields[0],
    radical: fields.length >= 3 ? fields[1] : null,
    strokes: fields.length >= 4 ? fields.slice(2, -1).join(' ') : null,
    leaf: fields.at(-1)!,
  }
}

export type RegisterLine = NonNullable<ReturnType<typeof parseRegisterLine>>

export type RegisterRow = { kind: 'juan' | 'radical' | 'strokes' | 'leaf'; text: string }
export const EMPTY_STROKES_PLACEHOLDER = '\u3000'

/** 鱼尾栏下半格按四个位置分布。普通页无余画时用一个全角空格占一字格；总目页没有部首，不留该行。 */
export function registerRows(line: RegisterLine): RegisterRow[] {
  const rows: RegisterRow[] = [{ kind: 'juan', text: line.juan }]
  if (line.radical !== null) {
    rows.push({ kind: 'radical', text: line.radical })
    rows.push({ kind: 'strokes', text: line.strokes ?? EMPTY_STROKES_PLACEHOLDER })
  }
  if (line.leaf !== null) rows.push({ kind: 'leaf', text: line.leaf })
  return rows
}
