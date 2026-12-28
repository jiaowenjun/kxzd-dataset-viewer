import type { ReactElement, ReactNode } from 'react'
import { useUiText } from './ui-locale'

type TopBarProps = {
  // 贴视口的哪一处：start 左上角，center 顶部正中，end 右上角。三种定位各占一行里的一格，互不重叠（见 dataset.css 的 .dataset-toprow）。
  side: 'start' | 'center' | 'end'
  label: string
} & (
  | { variant?: 'group'; status?: string; children: ReactNode }
  | { variant: 'single-button'; status?: never; children: ReactElement }
)

// 多个控件在磨砂胶囊里排布，可以换行并附带状态。单按钮直接作为圆形磨砂控件悬浮。
export function TopBar({ side, label, variant, status, children }: TopBarProps) {
  const t = useUiText()
  return (
    <aside className="dataset-topbar" data-side={side} data-variant={variant} aria-label={t(label)}>
      {variant === 'single-button' ? children : <div className="bar-controls">{children}</div>}
      {status && <span className="bar-status" role="status">{t(status)}</span>}
    </aside>
  )
}
