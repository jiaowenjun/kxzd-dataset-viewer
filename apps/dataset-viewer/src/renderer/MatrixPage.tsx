import { memo, type CSSProperties } from 'react'
import { ocrPaper } from '../ocr-paper'
import type { ScanFit, ScanZoom } from '../scan-zoom'
import { PagePaper } from './PagePaper'
import { grid, type Item, type LayoutCell, type PageLayout } from './page-layout'
import './matrix.css'

const radicalForms = new Set([...'尣⺑\u{F1F64}㣺忄扌⺩⺫⺵\u{2F817}⺱罓⺿'])

// 小列可以在大列中居中。CSS 网格只接受整数线号，半格偏移用平移表示。
function position([x, y, right, bottom]: Item['box'], origin = 0): CSSProperties {
  return {
    gridColumn: `${Math.floor(x) - origin + 1} / span ${right - x}`,
    gridRow: `${y + 1} / span ${bottom - y}`,
    transform: x % 1 ? 'translateX(calc(var(--guji-unit) * 0.5))' : undefined,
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

function TextItem({ item, left, ...selection }: { item: Item; left: number } & SelectionProps) {
  const style = position(item.box, left)
  if (item.kind === 'small') {
    return (
      <div className="m-run" style={style}>
        {item.cells.map(cell => (
          <div key={cell.cellId} className="m-cell" {...cellAttributes(cell, selection)}>{cell.text}</div>
        ))}
      </div>
    )
  }
  const attrs = cellAttributes(item, selection)
  const count = [...item.text].length
  const text = item.ligature && count > 1
    ? <span className="stack" style={{ '--guji-stack': 1 / count } as CSSProperties}>{item.text}</span>
    : item.text
  if (item.circled) return <div className="m-circle" style={style} {...attrs}><div className="m-ring">{text}</div></div>
  return <div className={radicalForms.has(item.text) ? 'm-large m-large-radical' : 'm-large'} style={style} {...attrs}>{text}</div>
}

const columns = `repeat(${grid.cols}, var(--guji-unit))`
const rows = `repeat(${grid.rows}, var(--guji-unit-v))`

// 缩放时只改变纸面上的 CSS 变量，字格与书名框共用同一份逻辑网格。
const Matrix = memo(function Matrix({ layout, ...selection }: { layout: PageLayout } & SelectionProps) {
  return <>
    {layout.raised.map(cell => (
      <div key={cell.box[0]} className="m-frame-extension m-frame-extension-thick"
        style={{ left: `calc(1px + var(--guji-unit) * ${cell.box[0]})` }}>
        <div className="m-large m-raised-cell" data-circled={cell.circled ? "" : undefined}
          {...cellAttributes(cell, selection)}>{[...cell.text].map((ch, i) => <span key={i}>{ch}</span>)}</div>
      </div>
    ))}
    <div className="lines m-lines" style={{ gridTemplateColumns: columns, gridTemplateRows: rows }}>
      <div className="m-content" style={{ gridTemplateColumns: columns }}>
        {layout.bands.map(({ left, items }) => (
          <div key={left} className="m-band" style={{ gridColumn: `${left + 1} / span 2`, gridRow: '1 / -1' }}>
            {items.map((item, i) => <TextItem key={i} item={item} left={left} {...selection} />)}
          </div>
        ))}
        {layout.titles.map(({ box, openEdges, dimmed }, i) => (
          <div key={i} style={position(box)} data-dimmed={dimmed || undefined}
            className={['m-book', ...openEdges.map(e => 'open-' + e), box[2] === grid.cols && 'm-flush-r'].filter(Boolean).join(' ')} />
        ))}
      </div>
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
  const paper = ocrPaper(viewport, page, grid, layout.register, zoom, fit)
  return paper && (
    <div className="ocr-sheet" data-layers={layers.length ? layers.join(' ') : undefined} style={paper.sheet}>
      <PagePaper layout={paper.paper}><Matrix layout={layout} {...selection} /></PagePaper>
    </div>
  )
}
