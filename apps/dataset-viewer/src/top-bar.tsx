import type { ReactNode } from 'react'

// 悬浮工具栏（dataset.css 的 .dataset-topbar）：悬浮在视口顶部一行的磨砂胶囊，只管定位和外壳，里面放什么控件由使用处决定。
// 顶栏（目录、搜索）与标注栏（线框、文本）都是它的实例，布局、尺寸、材质只在 dataset.css 里定义一次。
// 上面一行是控件（children：纯图标的按钮与分裂按钮），放不下时在行内换行；status 有文字时在下面多一行状态小字。
export function TopBar({ side, label, status, children }: {
  // 贴视口的哪一处：start 左上角，center 顶部正中，end 右上角。三种定位各占一行里的一格，互不重叠（见 dataset.css 的 .dataset-toprow）。
  side: 'start' | 'center' | 'end'
  label: string
  status?: string
  children: ReactNode
}) {
  return (
    <aside className="dataset-topbar" data-side={side} aria-label={label}>
      <div className="bar-controls">{children}</div>
      {status && <span className="bar-status" role="status">{status}</span>}
    </aside>
  )
}
