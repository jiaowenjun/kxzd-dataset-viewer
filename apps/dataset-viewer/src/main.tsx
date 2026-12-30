import { lazy, StrictMode, Suspense } from 'react'
import { createRoot } from 'react-dom/client'
import '@/index.css'
import './dataset.css'
import './layer-highlight.css'
import { CorrectionsPage } from './corrections-page'
import { DatasetApp } from './dataset-app'
import { HomePage } from './home-page'
import { PUA_ID_PARAM, PUA_VIEW, readPuaFilters } from './pua-query'
import { CORRECTION_ID_PARAM, readCorrectionFilters } from './reader-selection'
import { resolveViewerMode } from './preview-bridge'
import { FIRST_READING_PAGE } from './catalog'
import { startSearchDiagnostics } from './search-diagnostics'

const PAGE_KEY = 'kangxi-dataset-page'
// 生僻字数据随按需加载的页面单独分包，不拖慢首页和阅读器首屏。
const PuaPage = lazy(() => import('./pua-page').then(module => ({ default: module.PuaPage })))

function hasSavedDesktopPage() {
  try {
    const page = Number(localStorage.getItem(PAGE_KEY))
    return Number.isInteger(page) && page >= FIRST_READING_PAGE
  } catch {
    return false
  }
}

function App() {
  // 主页作为站点入口，保留带 page 参数的旧链接直接打开查看器。
  const params = new URLSearchParams(window.location.search)
  const desktop = (window as Window & { __KXZD_DESKTOP__?: boolean }).__KXZD_DESKTOP__ === true
  if (params.get('view') === 'corrections') {
    return <CorrectionsPage initialRecordId={params.get(CORRECTION_ID_PARAM) ?? undefined}
      initialFilters={readCorrectionFilters(params)} />
  }
  if (params.get('view') === PUA_VIEW) {
    return <Suspense fallback={null}>
      <PuaPage initialFilters={readPuaFilters(params)} initialOccurrenceId={params.get(PUA_ID_PARAM) ?? undefined} />
    </Suspense>
  }
  // 桌面 App 启动地址带 view=reader：凭 localStorage 上次进度进阅读页，首次安装仍展示主页。
  // 裸 URL（返回键 assign('./')、站点导航）不看 localStorage，一律渲染主页，
  // 否则返回键剥掉参数重载后又会凭进度落回阅读页。
  const reader = params.has('page')
    || (params.get('view') === 'reader' && (!desktop || hasSavedDesktopPage()))
  if (!reader) return <HomePage desktop={desktop} />
  const preview = window.self !== window.top && params.get('view') === 'preview'
  return <DatasetApp mode={resolveViewerMode(desktop, preview)} />
}

startSearchDiagnostics()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
