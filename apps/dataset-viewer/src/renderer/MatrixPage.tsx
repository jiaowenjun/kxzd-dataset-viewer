import { lazy, memo, Suspense, type CSSProperties } from 'react'
import { ocrPaper } from '../ocr-paper'
import type { ScanFit, ScanZoom } from '../scan-zoom'
import { PagePaper } from './PagePaper'
import { captionOffset, grid, mixedColumn, type Item, type LayoutCell, type PageLayout } from './page-layout'
import type { Rhyme } from '../page-document'
import { marks, RhymeRules } from './RhymeRules'
import columnRules from './column-rules.json'
import './matrix.css'
import './rhyme.css'

const PrintedForm = lazy(() => import('./PrintedForm'))
const radicalForms = new Set([...'尣⺑\u{F1F64}㣺忄扌⺩⺫⺵\u{2F817}⺱罓⺿'])

// 网格线号取整。署款列保留小数横移，半行夹注在格内按本身行高排。
function position([x, y, right, bottom]: Item['box'], origin = 0): CSSProperties {
  return {
    gridColumn: `${Math.floor(x) - origin + 1} / span ${right - x}`,
    gridRow: `${Math.floor(y) + 1} / span ${Math.ceil(bottom) - Math.floor(y)}`,
    translate: x % 1 || y % 1 ? `calc(var(--guji-unit) * ${x % 1}) calc(var(--guji-unit-v) * ${y % 1})` : undefined,
  }
}

// marked 是搜索在同一页的其余几处命中：与选区同样衬底但浅一层，不进选区。
type SelectionProps = { selected: ReadonlySet<string>; caret?: boolean; marked?: ReadonlySet<string> }

function cellAttributes({ cellId, empty }: LayoutCell, { selected, caret, marked }: SelectionProps) {
  const active = selected.has(cellId)
  return {
    'data-cell-id': cellId,
    'data-empty': empty ? '' : undefined,
    'data-selected': active && !caret || undefined,
    'data-mark': !active && marked?.has(cellId) || undefined,
    'data-caret': active && caret || undefined,
  }
}

function TextItem({ item, left, page, chart, ...selection }: {
  item: Item; left: number; page: number; chart?: Rhyme['chart']
} & SelectionProps) {
  const style = position(item.box, left)
  if (item.kind === 'small') {
    return (
      <div className="m-run" style={style} data-half={item.box[3] - item.box[1] < item.cells.length || undefined}>
        {item.cells.map(cell => (
          <div key={cell.cellId} className="m-cell" {...cellAttributes(cell, selection)}>{cell.text}</div>
        ))}
      </div>
    )
  }
  const attrs = cellAttributes(item, selection)
  const chars = [...item.text]
  const text = item.composition ? chars.map((ch, i) => <span key={i}>{ch}</span>)
    : item.ligature && chars.length > 1
      ? <span className="stack" style={{ '--guji-stack': 1 / chars.length } as CSSProperties}>{item.text}</span>
      : item.text
  if (item.circled) return <div className="m-circle" style={style} {...attrs}><div className="m-ring">{text}</div></div>
  if (page >= 153 && page <= 174 && !item.empty && !item.ligature)
    return <div className="m-large" style={style} {...attrs}>
      <Suspense fallback={text}><PrintedForm page={page} text={item.text} /></Suspense>
    </div>
  const row = item.box[1]
  const classes = ['m-large']
  if (radicalForms.has(item.text)) classes.push('m-large-radical')
  if (chart && marks[item.text]) classes.push('dy-mark', 'dy-' + marks[item.text])
  if (item.composition) classes.push(item.composition === 'two-columns' ? 'dy-note' : 'dy-pair')
  const shift = captionOffset(page, chart, left, row)
  if (shift) {
    classes.push(shift.name)
    style.translate = `${shift.dx * 100}% ${shift.dy * 100}%`
  }
  return <div className={classes.join(' ')} style={style} data-composition={item.composition} {...attrs}>{text}</div>
}

// 区间含首尾两页。目录的空栏没有文字列，按整版大字格绘制，不生成多余的选字区域。
function ColumnRules({ page, layout }: { page: number; layout: PageLayout }) {
  if (columnRules.unruled.some(([start, end]) => page >= start && page <= end)) return null
  const { cols } = layout.grid ?? grid
  const full = columnRules.radicalIndexes.some(([start, end]) => page >= start && page <= end)
  if (!full && !layout.grid) return null
  const boundaries = full
    ? Array.from({ length: cols / 2 - 1 }, (_, i) => 2 * (i + 1))
    : layout.bands.slice(1).map(({ left }) => left + 2)
  if (!boundaries.length) return null
  return <svg className="m-column-rules" viewBox={`0 0 ${cols} 1`} preserveAspectRatio="none" aria-hidden="true">
    <path d={boundaries.map(x => `M${x} 0V1`).join(' ')} />
  </svg>
}

// 缩放时只改变纸面上的 CSS 变量，字格与书名框共用同一份逻辑网格。
const Matrix = memo(function Matrix({ layout, page, ...selection }: { layout: PageLayout; page: number } & SelectionProps) {
  const { cols, rows } = layout.grid ?? grid
  const chart = layout.rhyme?.chart
  const columns = chart === 'mixed'
    ? 'repeat(8, calc(var(--guji-unit) * 11 / 8)) repeat(14, calc(var(--guji-unit) * 11 / 14))'
    : `repeat(${cols}, var(--guji-unit))`
  return <>
    {layout.raised.map(cell => chart && marks[cell.text] ? (
      <div key={cell.cellId} className={'m-large m-frame-extension dy-mark dy-head dy-' + marks[cell.text]}
        style={{ left: `calc(1px + var(--guji-unit) * ${cell.box[0]})` }}
        {...cellAttributes(cell, selection)}>{cell.text}</div>
    ) : (
      <div key={cell.box[0]} className="m-frame-extension m-frame-extension-thick"
        style={{ left: `calc(1px + var(--guji-unit) * ${cell.box[0]})` }}>
        <div className="m-large m-raised-cell" data-circled={cell.circled ? "" : undefined}
          {...cellAttributes(cell, selection)}>{[...cell.text].map((ch, i) => <span key={i}>{ch}</span>)}</div>
      </div>
    ))}
    <div className="lines m-lines" data-rhyme={chart} data-rhyme-small={layout.rhyme?.body_font === 'small' || undefined}
      data-extended={layout.grid && ''} style={{ gridTemplateColumns: columns, gridTemplateRows: `repeat(${rows}, var(--guji-unit-v))`,
        '--large-rows': layout.grid?.largeRows ?? 2 } as CSSProperties}>
      {chart && chart !== 'text'
        ? <RhymeRules page={page} chart={chart} />
        : <ColumnRules page={page} layout={layout} />}
      <div className="m-content" style={{ gridTemplateColumns: columns }}>
        {layout.bands.map(({ left, items }) => (
          <div key={left} className={chart === 'mixed' && left < 8 ? 'm-band dy-verse' : 'm-band'} data-left={left} style={{ gridColumn: `${left + 1} / span 2`, gridRow: '1 / -1' }}>
            {items.map((item, i) => <TextItem key={i} item={item} left={left} page={page} chart={chart} {...selection} />)}
          </div>
        ))}
        {layout.titles.map(({ box, openEdges, dimmed }, i) => (
          <div key={i} style={position(box)} data-dimmed={dimmed || undefined}
            className={['m-book', ...openEdges.map(e => 'open-' + e), box[2] === cols && 'm-flush-r'].filter(Boolean).join(' ')} />
        ))}
      </div>
      {layout.seams?.map(({ id, text, x, y }) => (
        <span key={id} className="m-seam" style={{ left: 100 * (chart === 'mixed' ? mixedColumn(x) : x) / cols + '%', top: 100 * y / rows + '%' }}>
          {text}
        </span>
      ))}
    </div>
  </>
})

export function MatrixPage({ page, layout, viewport, zoom, fit, layers, ...selection }: SelectionProps & {
  page: number
  layout: PageLayout
  viewport: { width: number; height: number }
  zoom: ScanZoom
  fit: ScanFit
  layers: readonly string[]
}) {
  const paper = ocrPaper(viewport, page, layout.grid ?? grid, layout.register, zoom, fit)
  return paper && (
    <div className="ocr-sheet" data-layers={layers.length ? layers.join(' ') : undefined} style={paper.sheet}>
      <PagePaper layout={paper.paper}><Matrix page={page} layout={layout} {...selection} /></PagePaper>
    </div>
  )
}
