// 目录：各叶鱼尾栏转写里的卷名和部名汇总成 集 → 卷 → 部 三层，最多展开到部。
// 数据由 scripts/import-data.ts 生成到外置目录，再由 Vite 虚拟模块提供。

import { FIRST_READING_PAGE, type PageDirectory } from './catalog.ts'

export interface TocNode {
  title: string
  // 选中这一项时打开的页码：集、卷进卷首页，部进该部的首叶。
  page: number
  children?: TocNode[]
}

export interface Register {
  page: number
  text: string
}

const STEMS = '子丑寅卯辰巳午未申酉戌亥'
const MAIN = new RegExp(`^[${STEMS}]集[上中下]$`)
const SUPPLEMENT = new RegExp(`^(?:[${STEMS}]集)?(補遺|備考)(?:總目)?$`)
// 鱼尾栏转写与总目用字不同的部首按总目写法列出：𡯁 与 尢 字形相同，后者是通行部首的码位。
const RADICAL_LABELS: Record<string, string> = { 𡯁部: '尢部' }

// 鱼尾栏转写形如「{子集上 一部 一畫 二畫 三}」：卷名、部名、畫數、叶码依次以空格分隔，叶码不进目录。
// 同一卷的叶按页码连续排列：正集各卷以卷首页（只写卷名）起头，其后每叶带部名，部名变化处是一部之首；
// 總目、補遺、備考的鱼尾栏不带部名，只到卷一级。
export function tocFromRegisters(leaves: Register[], pages: readonly number[] = []): TocNode[] {
  const top = new Map<string, TocNode>()
  // 卷首有些篇目只在末页印版心，有些仅印叶码。起始页以本版实有的篇首为准。
  const front: [number, string][] = [
    [8, '御製序'], [28, '上諭'], [32, '職名'], [38, '凡例'], [54, '總目'],
    [86, '檢字'], [152, '辨似'], [190, '等韻'],
  ]
  const available = new Set(pages)
  for (const [page, title] of front) if (available.has(page)) top.set(title, { title, page })
  const bucket = (title: string) => {
    let node = top.get(title)
    if (!node) top.set(title, node = { title, page: 0, children: [] })
    return node
  }
  let previous = 0
  let volume: TocNode | undefined
  for (const { page, text } of leaves) {
    if (page <= previous) throw new Error(`鱼尾栏页码没有递增：第 ${page} 页`)
    previous = page
    const [name = '', ...parts] = text.replaceAll(/[{}]/g, '').split(' ')
    if (page < 310 && (front.some(([, title]) => title === name) || /^[一二三]$/.test(name))) {
      if (name === '總目' && !top.has(name)) top.set(name, { title: name, page })
      continue
    }
    if (name !== volume?.title) {
      volume = { title: name, page }
      const supplement = SUPPLEMENT.exec(name)?.[1]
      if (supplement) bucket(supplement).children!.push(volume)
      else if (name === '總目') top.set(name, volume)
      else if (MAIN.test(name)) {
        volume.children = []
        bucket(name.slice(0, 2)).children!.push(volume)
      } else throw new Error(`认不出第 ${page} 页的卷名「${name}」`)
    }
    const radical = parts.find(part => part.endsWith('部'))
    const title = radical ? RADICAL_LABELS[radical] ?? radical : undefined
    if (title && volume.children?.at(-1)?.title !== title) volume.children?.push({ title, page })
  }
  // 集和補遺、備考自身没有叶，进入时打开第一卷。
  for (const node of top.values()) if (node.children?.length) node.page = node.children[0].page
  return [...top.values()]
}

// 保留卷首，剔除跳过的空白页。未下载分集的条目仍置灰。
export function tocForDirectory(nodes: TocNode[], directory: Pick<PageDirectory, 'pages' | 'blank' | 'registers'>) {
  const available = new Set(directory.pages)
  const skipped = new Set(directory.blank?.filter(page => !available.has(page)))

  const prune = (items: TocNode[]): TocNode[] => items.flatMap(({ title, page, children }) => {
    const remaining = children && prune(children)
    // 集、卷的首页被跳过时，仍可通过该分支进入保留下来的子项。
    const target = page < FIRST_READING_PAGE || skipped.has(page) ? remaining?.[0]?.page : page
    if (target === undefined) return []
    return remaining?.length ? [{ title, page: target, children: remaining }] : [{ title, page: target }]
  })
  let toc = prune(nodes)
  if (directory.registers?.length) {
    const registers = directory.registers.filter(r => available.has(r.page) && r.page >= FIRST_READING_PAGE)
    const local = tocFromRegisters(registers.sort((a, b) => a.page - b.page), directory.pages)
    const installed = new Set(local.map(node => node.title))
    toc = [...toc.filter(node => !installed.has(node.title)), ...local].sort((a, b) => a.page - b.page)
  }
  return { toc, available }
}

export interface TocRow {
  // 从根到这一行的下标路径（如 1.0.3），展开状态按它保存，跨次打开菜单保留。
  id: string
  node: TocNode
  depth: number
  parent?: string
  open: boolean
}

export type StagedRow = TocRow & { state?: 'entering' | 'removing' }

export const TOC_ANIMATION_MS = 200

// 行 id：从根到这一行的下标路径（如 1.0.3），展开状态按它保存，跨次打开菜单保留。
const rowId = (parent: string | undefined, index: number) => parent ? `${parent}.${index}` : String(index)

// 把树按展开状态摊平成菜单里可见的行。
export function tocRows(nodes: TocNode[], expanded: ReadonlySet<string>, parent?: string, depth = 0): TocRow[] {
  return nodes.flatMap((node, index) => {
    const id = rowId(parent, index)
    const row: TocRow = { id, node, depth, parent, open: !!node.children && expanded.has(id) }
    return row.open && node.children ? [row, ...tocRows(node.children, expanded, id, depth + 1)] : [row]
  })
}

// 页码所在的目录位置：从根一路向下，每层取起始页不晚于这一页的最后一项（如 子集 → 子集上 → 一部），
// 沿途各项连同它的行 id。目录最前面的页（序、凡例等）不在任何条目里，返回空。
export function tocTrail(nodes: TocNode[], page: number): { node: TocNode; id: string }[] {
  const trail: { node: TocNode; id: string }[] = []
  for (let siblings: TocNode[] = nodes, parent: string = ''; siblings.length;) {
    let index = -1
    for (const [at, child] of siblings.entries()) {
      if (child.page > page) break
      index = at
    }
    if (index < 0) break
    const node = siblings[index]
    const id = rowId(parent, index)
    trail.push({ node, id })
    siblings = node.children ?? []
    parent = id
  }
  return trail
}

export function tocPath(nodes: TocNode[], page: number): TocNode[] {
  return tocTrail(nodes, page).map(entry => entry.node)
}

export type TocPlace = { volume?: string; radical?: string }

// 当前位置的卷、部（如 子集上、一部）。两者都来自鱼尾栏汇总的目录；卷首页和補遺、備考各卷只到卷。
export function tocPlace(nodes: TocNode[], page: number): TocPlace {
  const path = tocPath(nodes, page)
  if (path.length >= 3) return { volume: path.at(-2)!.title, radical: path.at(-1)!.title }
  return path.length ? { volume: path.at(-1)!.title } : {}
}

// 各条目的首页：卷、部从这里另起一段正文，全书记录据此不把它与前一叶连读。
// 集与它的第一卷同页，按页码只算一次。
export function tocStarts(nodes: TocNode[]): Set<number> {
  const pages = new Set<number>()
  const walk = (nodes: TocNode[]) => {
    for (const node of nodes) {
      pages.add(node.page)
      walk(node.children ?? [])
    }
  }
  walk(nodes)
  return pages
}

// 折叠过渡的编排：新出现的行以 entering（高 0、透明）挂上，隔两帧再放开；撤下的行以 removing
// 留在原处，过渡结束后再卸载。撤下的行总是接在它前面最近一个仍在的行之后，同一位置按原顺序排列。
export function stageTocRows(next: TocRow[], previous: StagedRow[]): StagedRow[] {
  const settled = new Set(previous.filter(row => !row.state).map(row => row.id))
  const staged: StagedRow[] = next.map(row => ({ ...row, state: settled.has(row.id) ? undefined : 'entering' }))
  const at = new Map(staged.map((row, index) => [row.id, index]))
  const removing = new Map<number, StagedRow[]>()
  let anchor = -1
  for (const row of previous) {
    if (at.has(row.id)) {
      anchor = at.get(row.id)!
      continue
    }
    const rows = removing.get(anchor + 1) ?? []
    rows.push({ ...row, state: 'removing' })
    removing.set(anchor + 1, rows)
  }
  const out: StagedRow[] = []
  for (let index = 0; index <= staged.length; index++) {
    out.push(...removing.get(index) ?? [])
    if (index < staged.length) out.push(staged[index])
  }
  return out
}

// 左右方向键在树里的落点：向右展开折叠的行，已展开则移到第一个子行；向左收起展开的行，否则回到父行。
export function tocSideStep(rows: TocRow[], current: number, key: 'ArrowLeft' | 'ArrowRight'):
  { focus?: number; expand?: string; collapse?: string } {
  const row = rows[current]
  if (key === 'ArrowRight') {
    if (!row.node.children) return {}
    return row.open ? (current + 1 < rows.length ? { focus: current + 1 } : {}) : { expand: row.id }
  }
  if (row.open) return { collapse: row.id }
  const parent = rows.findIndex(item => item.id === row.parent)
  return parent < 0 ? {} : { focus: parent }
}
