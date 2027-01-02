// 沿用 guji-ocr 校对页的等韻图形，字形及排法由单页 JSON 决定。
import type { Rhyme } from '../page-document'
import columnRules from './column-rules.json'

export const marks: Record<string, string> = {
  "○": "open", "⊙": "dot", "●": "solid", "◐": "left", "◑": "right", "◒": "bottom", "◓": "top",
};

// 原刻掌图的字由 .gj 排入指节。图形和界栏没有文字副本。
const palm = `M1.5 6.6 Q.6 5.6 .62 2.45 L.68 2 Q.9 2.15 1.05 3.48
 Q1.37 3.7 1.3 4.25 Q1.55 4.35 1.39 5.14 M.62 3.32 Q.9 3.05 .69 2.07
 M1.35 4.15 Q1.43 3.91 1.5 1 Q1.71 -.06 2 .98 Q2.23 -.25 2.5 .91 Q2.77 -.2 2.94 1.45
 Q3.12 .63 3.26 1.71 L3.35 4.45 Q3.4 5.8 2.8 6.6 L1.5 6.6
 M1.5 1.1 Q1.71 .55 2 1.08 M2 .98 Q2.23 .38 2.5 1 M2.5 .91 Q2.77 .37 2.94 1.45
 M2 1 L1.96 4 M2.5 .95 L2.52 4 M2.94 1.4 L2.99 3.94 M2.92 4 Q2.01 4.92 2.76 6
 M1.42 4.1 Q2.44 4.75 1.48 6 M1.5 6.6 Q1.5 6.9 1 7.28 Q.69 7.4 .94 7.8
 Q1.05 7.9 1.29 7.68 q.2 .16 .39 0 q.18 .15 .36 0 q.18 .16 .36 0 q.21 .14 .55 0 Q3.58 8 3.17 7.28 L2.8 6.6
 M1.36 6.95 L2.98 6.9 M.98 7.28 L1.26 7.24 L1.46 6.98 L1.57 7.26 L1.78 7 L1.89 7.31 L2.08 7
 L2.23 7.3 L2.39 7 L2.55 7.31 L2.7 7 L2.86 7.28 L2.95 7 L3.15 7.28`;

// 章图、韵表通常留出一栏给题字。原刻有些横线通至版框，也有中途断开一格的。
function rows(page: number, left: number, right: number) {
  const overrides = columnRules.rhymeRowOverrides.filter(rule => rule.pages.includes(page))
  return [2, 6, 10, 14].flatMap(y => {
    const spans = overrides.find(rule => rule.rows.includes(y))?.spans ?? [[left, right]]
    return spans.map(([start, end]) => `M${start} ${y}H${end}`)
  }).join(' ')
}

export function RhymeRules({ page, chart }: { page: number; chart: Rhyme['chart'] }) {
  if (chart === "end") return (
    <svg className="dy-lines" viewBox="0 0 13 18" preserveAspectRatio="none" aria-hidden="true">
      <path d="M5 0V18 M9 0V18" />
    </svg>
  );
  if (chart === "table") return (
    <svg className="dy-lines" viewBox="0 0 13 18" preserveAspectRatio="none" aria-hidden="true">
      <path d={page % 2
        ? "M12 0V18 M4 0V18 M8 0V18 " + rows(page, 0, 12)
        : "M1 0V18 M2 0V18 M4 0V18 M8 0V18 " + rows(page, 1, 13)} />
      {(page === 283 || page === 284) && (page === 283 ? [[0, 4], [4, 4], [8, 4]] : [[2, 2], [4, 4], [8, 5]])
        .map(([left, width]) => (
          <path key={left} transform={'translate(' + left + ' 11) scale(' + width / 4 + ' 1)'}
            d="M0 0 Q.4 0 .66 .27 Q1.1 .15 1.38 .55 Q1.8 .47 2 .95 Q2.2 .47 2.62 .55 Q2.9 .15 3.34 .27 Q3.6 0 4 0" />
        ))}

    </svg>
  );
  if (chart === "guide") return (
    <svg className="dy-lines" viewBox="0 0 10 17" preserveAspectRatio="none" aria-hidden="true">
      <path d="M9 0V17 M1 1V17 M2 1V17 M3 1V17 M4 1V17 M5 1V17 M6 1V17 M7 1V17 M8 1V17
        M0 1H9 M0 3H9 M0 5H9 M0 7H9 M0 9H9 M0 11H9 M0 13H9 M0 15H9" />
    </svg>
  );
  if (chart === "palm") return (
    <svg className="dy-lines" viewBox="0 0 8 16" preserveAspectRatio="none" aria-hidden="true">
      <path d="M1 0V16 M2 8V16 M3 8V16 M4 8V16 M5 0V16 M6 0V16 M7 0V16 M1 8H5" />
      <g transform="translate(1 0)">
        <path d={palm} />
        {[1.65, 2.55, 3.55].map(y => <path key={y}
          d={`M1.5 ${y}q.25 -.05 .5 0t.5 0t.45 0m-1.45 .06q.25 -.05 .5 0t.5 0t.45 0`} />)}
        {[2.05, 2.74, 3.7].map(y => <path key={y} d={`M2.98 ${y}h.3m-.3 .06h.3`} />)}
      </g>
    </svg>
  );
  if (chart === "mixed") return (
    <svg className="dy-lines" viewBox="0 0 8 16" preserveAspectRatio="none" aria-hidden="true">
      <path d="M1 0V16 M2 0V16 M3 0V16 M4 0V16" />
    </svg>
  );
  if (chart === "chapter") return (
    <svg className="dy-lines" viewBox="0 0 19 18" preserveAspectRatio="none" aria-hidden="true">
      <path d={page % 2
        ? "M18 0V18 M2 2V18 M6 2V18 M10 2V18 M14 2V18 " + rows(page, 0, 18)
        : "M1 0V18 M3 2V18 M7 2V18 M12 2V18 M17 2V18 " + rows(page, 1, 19)} />
    </svg>
  );
  return null;
}
