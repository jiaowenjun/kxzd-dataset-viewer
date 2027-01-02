import { deepEqual, equal, ok, throws } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { readDataset } from '../scripts/dataset.ts'
import { datasetRoot, generatedDataDir } from '../scripts/paths.ts'
import { visiblePageDirectory } from '../src/catalog.ts'
import {
  stageTocRows, tocForDirectory, tocFromRegisters, tocPath, tocPlace, tocRows, tocSideStep, tocStarts, tocTrail,
  type TocNode, type TocRow,
} from '../src/toc.ts'

const { toc } = JSON.parse(readFileSync(join(generatedDataDir(), 'toc-data.json'), 'utf8')) as { toc: TocNode[] }

const leaves = [
  { page: 54, text: '{總目 一}' }, { page: 56, text: '{總目 二}' },
  { page: 310, text: '{子集上 一}' },
  { page: 312, text: '{子集上 一部 一}' }, { page: 314, text: '{子集上 一部 二}' },
  { page: 316, text: '{子集上 一部 一畫 二畫 三}' }, { page: 330, text: '{子集上 𡯁部 一畫 十}' },
  { page: 398, text: '{子集中 一}' }, { page: 400, text: '{子集中 人部 一畫 一}' },
  { page: 7390, text: '{補遺總目 一}' }, { page: 7414, text: '{子集補遺 一}' }, { page: 7424, text: '{丑集補遺 六}' },
  { page: 7536, text: '{備考總目 一}' }, { page: 7564, text: '{子集備考 一}' },
]
const tree = tocFromRegisters(leaves)
const ids = (rows: TocRow[]) => rows.map(row => row.id)
const states = (rows: { state?: string }[]) => rows.map(row => row.state)
const settled = (rows: TocRow[]) => rows.map(row => ({ ...row }))

test('fish tail registers become a three-level tree that opens each volume at its title page', () => {
  deepEqual(tree, [
    { title: '總目', page: 54 },
    { title: '子集', page: 310, children: [
      { title: '子集上', page: 310, children: [{ title: '一部', page: 312 }, { title: '尢部', page: 330 }] },
      { title: '子集中', page: 398, children: [{ title: '人部', page: 400 }] },
    ] },
    { title: '補遺', page: 7390, children: [
      { title: '補遺總目', page: 7390 }, { title: '子集補遺', page: 7414 }, { title: '丑集補遺', page: 7424 },
    ] },
    { title: '備考', page: 7536, children: [{ title: '備考總目', page: 7536 }, { title: '子集備考', page: 7564 }] },
  ])
})

test('skipped pages disappear from the menu and its active trail, while undownloaded volumes stay disabled', () => {
  const info = { pages: [310, 312, 313, 330, 331], blank: [312] }
  const { toc, available } = tocForDirectory(tree, visiblePageDirectory(info))
  const rows = tocRows(toc, new Set(['1', '1.0']))
  deepEqual(rows.map(row => row.node.page), [54, 310, 310, 330, 398, 7390, 7536])
  equal(available.has(398), false)
  deepEqual(tocTrail(toc, 331).map(item => item.id), ['1', '1.0', '1.0.0'])
  deepEqual(tocPath(toc, 313).map(node => node.title), ['子集', '子集上'])
  const restored = tocForDirectory(tree, visiblePageDirectory(info, { skipBlankPages: false }))
  deepEqual(tocPath(restored.toc, 313).map(node => node.title), ['子集', '子集上', '一部'])
  ok(restored.available.has(312))
})

test('front matter stays listed and only installed pages are enabled', () => {
  for (const pages of [[54, 309, 310, 311], [792]]) {
    const { toc, available } = tocForDirectory(tree, visiblePageDirectory({ pages }, { skipBlankPages: false }))
    deepEqual(toc.map(node => [node.title, node.page]), [['總目', 54], ['子集', 310], ['補遺', 7390], ['備考', 7536]])
    equal(available.has(54), pages.includes(54))
    deepEqual(tocPath(toc, 309), [{ title: '總目', page: 54 }])
    deepEqual(tocPath(toc, 310).map(node => node.title), ['子集', '子集上'])
  }
})

test('skipped headings keep reachable descendants without leaving empty branches or blank targets', () => {
  const info = { pages: [54, 310, 312, 330, 398, 400], blank: [54, 310, 312, 400] }
  const { toc } = tocForDirectory(tree, visiblePageDirectory(info))
  deepEqual(toc[0], { title: '子集', page: 330, children: [
    { title: '子集上', page: 330, children: [{ title: '尢部', page: 330 }] },
    { title: '子集中', page: 398 },
  ] })
  deepEqual(tocPath(toc, 330).map(node => node.title), ['子集', '子集上', '尢部'])
})

test('registers out of page order or with an unknown volume name are rejected', () => {
  throws(() => tocFromRegisters([{ page: 56, text: '{總目 二}' }, { page: 54, text: '{總目 一}' }]), /页码没有递增/)
  throws(() => tocFromRegisters([{ page: 54, text: '{卷首 一}' }]), /认不出第 54 页的卷名/)
})

test('rows list the first level until a branch is expanded and never go below radicals', () => {
  deepEqual(ids(tocRows(tree, new Set())), ['0', '1', '2', '3'])
  const rows = tocRows(tree, new Set(['1', '1.0']))
  deepEqual(ids(rows), ['0', '1', '1.0', '1.0.0', '1.0.1', '1.1', '2', '3'])
  deepEqual(rows.map(row => row.depth), [0, 0, 1, 2, 2, 1, 0, 0])
  equal(rows[3].parent, '1.0')
  deepEqual(rows.map(row => row.open), [false, true, true, false, false, false, false, false])
})

test('new rows enter at zero height and removed rows stay in place until the transition ends', () => {
  const closed = tocRows(tree, new Set())
  const opening = stageTocRows(tocRows(tree, new Set(['1'])), settled(closed))
  deepEqual(ids(opening), ['0', '1', '1.0', '1.1', '2', '3'])
  deepEqual(states(opening), [undefined, undefined, 'entering', 'entering', undefined, undefined])
  // 进入途中再展开下一层：仍在进入的行保持 entering。
  const deeper = stageTocRows(tocRows(tree, new Set(['1', '1.0'])), opening)
  deepEqual(states(deeper), [undefined, undefined, 'entering', 'entering', 'entering', 'entering', undefined, undefined])
  // 全部落定后收起「子集」：撤下的行按原顺序跟在它后面。
  const closing = stageTocRows(closed, settled(deeper))
  deepEqual(closing.map(row => [row.id, row.state]), [
    ['0', undefined], ['1', undefined], ['1.0', 'removing'], ['1.0.0', 'removing'], ['1.0.1', 'removing'], ['1.1', 'removing'],
    ['2', undefined], ['3', undefined],
  ])
  // 收起途中重新展开：仍在撤下的行折回 entering，从高 0 长回来；更深一层还没卸载的行继续撤完。
  const reopening = stageTocRows(tocRows(tree, new Set(['1'])), closing)
  deepEqual(reopening.map(row => [row.id, row.state]), [
    ['0', undefined], ['1', undefined], ['1.0', 'entering'], ['1.0.0', 'removing'], ['1.0.1', 'removing'], ['1.1', 'entering'],
    ['2', undefined], ['3', undefined],
  ])
})

test('the trail leads from the root to the entry holding a page, with the row id of every step', () => {
  const trail = (page: number) => tocTrail(tree, page).map(({ id, node }) => [id, node.title])
  // 部当中：集 → 卷 → 部，id 与摊平后的行一致。
  deepEqual(trail(315), [['1', '子集'], ['1.0', '子集上'], ['1.0.0', '一部']])
  ok(tocRows(tree, new Set(['1', '1.0'])).some(row => row.id === '1.0.0'))
  // 部的首叶算这一部，上一部的末叶之后才换。
  deepEqual(trail(312), [['1', '子集'], ['1.0', '子集上'], ['1.0.0', '一部']])
  deepEqual(trail(329), [['1', '子集'], ['1.0', '子集上'], ['1.0.0', '一部']])
  deepEqual(trail(331).at(-1), ['1.0.1', '尢部'])
  // 卷首页与集同页：到卷为止，集、卷两层的 id 都在，展开它们就看得见这一行。
  deepEqual(trail(310), [['1', '子集'], ['1.0', '子集上']])
  deepEqual(trail(398), [['1', '子集'], ['1.1', '子集中']])
  // 只到卷一级的補遺、備考，以及只有一层的總目。
  deepEqual(trail(7415), [['2', '補遺'], ['2.1', '子集補遺']])
  deepEqual(trail(7714), [['3', '備考'], ['3.1', '子集備考']])
  deepEqual(trail(55), [['0', '總目']])
  // 目录最前面的页（序、凡例）不在任何条目里。
  deepEqual(trail(53), [])
  deepEqual(tocPath(tree, 316).map(node => node.title), ['子集', '子集上', '一部'])
})

test('the place gives the volume title and radical name from the fish-tail register trail', () => {
  // 集名是卷题（子集上），部首名到部（一部）；卷首页和補遺各卷的鱼尾栏没有部名，只有集名。
  deepEqual(tocPlace(tree, 315), { volume: '子集上', radical: '一部' })
  deepEqual(tocPlace(tree, 310), { volume: '子集上' })
  deepEqual(tocPlace(tree, 7414), { volume: '子集補遺' })
  deepEqual(tocPlace(tree, 0), {})
})

test('left and right arrows expand, collapse and climb to the parent row', () => {
  const closed = tocRows(tree, new Set())
  deepEqual(tocSideStep(closed, 1, 'ArrowRight'), { expand: '1' })
  deepEqual(tocSideStep(closed, 1, 'ArrowLeft'), {})
  deepEqual(tocSideStep(closed, 0, 'ArrowRight'), {})
  const open = tocRows(tree, new Set(['1', '1.0']))
  deepEqual(tocSideStep(open, 1, 'ArrowRight'), { focus: 2 })
  deepEqual(tocSideStep(open, 1, 'ArrowLeft'), { collapse: '1' })
  deepEqual(tocSideStep(open, 2, 'ArrowLeft'), { collapse: '1.0' })
  deepEqual(tocSideStep(open, 3, 'ArrowLeft'), { focus: 2 })
  deepEqual(tocSideStep(open, 5, 'ArrowLeft'), { focus: 1 })
})

test('the generated contents are three levels of pages from the manifest, in book order', () => {
  const listed = new Set(readDataset(datasetRoot).pages
    .filter(entry => entry.image && entry.coverageStatus !== 'blank').map(entry => entry.page))
  const stems = ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥']
  deepEqual(toc.map(node => node.title), ['御製序', '上諭', '職名', '凡例', '總目', '檢字', '辨似', '等韻', ...stems.map(stem => stem + '集'), '補遺', '備考'])
  for (const stem of stems) {
    const volumes = toc.find(node => node.title === stem + '集')!.children!
    deepEqual(volumes.map(node => node.title), ['上', '中', '下'].map(part => stem + '集' + part))
  }
  let radicals = 0
  let previous = 0
  const walk = (nodes: TocNode[], depth: number) => {
    for (const node of nodes) {
      // 集与它的第一卷同页，其余依次在后；都是左页，且都在清单的页目里。
      ok(node.page >= previous && node.page % 2 === 0 && listed.has(node.page), `${node.title} 的第 ${node.page} 页`)
      previous = node.page
      if (depth < 2) walk(node.children ?? [], depth + 1)
      else {
        ok(!node.children, '部没有下一级')
        radicals++
      }
    }
  }
  walk(toc, 0)
  equal(radicals, 214)
  const volume = toc.find(n => n.title === '子集')!.children![0]
  equal(volume.title, '子集上')
  equal(volume.page, 310)
  deepEqual(volume.children!.slice(0, 2).map(node => [node.title, node.page]), [['一部', 312], ['丨部', 330]])
  equal(toc.at(-1)!.children!.at(-1)!.page, 7714)
})

test('every entry opens a new stretch of text, counted once where a collection shares its volume\'s first page', () => {
  const starts = tocStarts(toc)
  // 卷首页、部首页各是一段正文的起头。
  for (const page of [8, 28, 32, 38, 54, 86, 152, 190, 310, 312, 330, 400, 7390, 7414, 7424, 7536, 7714]) ok(starts.has(page), `第 ${page} 页`)
  // 部当中的叶、卷首页后面的部目叶不是。
  for (const page of [55, 311, 313, 329, 331, 7415, 7731]) ok(!starts.has(page), `第 ${page} 页`)
})

test('updated registers replace the installed collection while keeping other collections disabled', () => {
  const before = [{ title: '子集', page: 310, children: [{ title: '舊部', page: 312 }] }, { title: '丑集', page: 792 }]
  const directory = { pages: [310, 312], registers: [{ page: 310, text: '{子集上 一}' }, { page: 312, text: '{子集上 一部 一}' }] }
  const { toc, available } = tocForDirectory(before, directory)
  deepEqual(tocPath(toc, 312).map(x => x.title), ['子集','子集上','一部'])
  equal(toc[1].title, '丑集')
  equal(available.has(792), false)
})
