import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import '@/index.css'
import './dataset.css'
import './layer-highlight.css'
import { DatasetApp } from './dataset-app'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <DatasetApp />
  </StrictMode>,
)
