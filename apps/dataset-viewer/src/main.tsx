import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/index.css'
import './dataset.css'
import './layer-highlight.css'
import { CorrectionsPage } from './corrections-page'
import { DatasetApp } from './dataset-app'
import { HomePage } from './home-page'
import { CORRECTION_ID_PARAM } from './reader-selection'
import { resolveViewerMode } from './preview-bridge'

function App() {
  // 主页作为站点入口，保留带 page 参数的旧链接直接打开查看器。
  const params = new URLSearchParams(window.location.search)
  const desktop = (window as Window & { __KXZD_DESKTOP__?: boolean }).__KXZD_DESKTOP__ === true
  if (params.get('view') === 'corrections') {
    return <CorrectionsPage initialRecordId={params.get(CORRECTION_ID_PARAM) ?? undefined} />
  }
  const reader = params.has('page') || params.get('view') === 'reader'
  if (!reader) return <HomePage desktop={desktop} />
  const preview = window.self !== window.top && params.get('view') === 'preview'
  return <DatasetApp mode={resolveViewerMode(desktop, preview)} />
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
