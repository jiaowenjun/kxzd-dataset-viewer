import { ArrowRight, BookMarked, Layers3, Search, Type } from 'lucide-react'
import { useEffect, type ReactNode } from 'react'
import annotationExample from './assets/viewer-annotation-example.png'
import './home-page.css'

const DATASET_REPOSITORY = 'https://github.com/jiaowenjun/kxzd-ocr-dataset'

function GitHubMark({ size = 21 }: { size?: number }) {
  return (
    <svg aria-hidden fill="currentColor" height={size} viewBox="0 0 24 24" width={size}>
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  )
}

function useHomeTheme() {
  useEffect(() => {
    const root = document.documentElement
    const media = window.matchMedia('(prefers-color-scheme: dark)')
    const sync = () => {
      root.classList.toggle('dark', media.matches)
      root.querySelector('meta[name="theme-color"]')?.setAttribute('content', media.matches ? '#050505' : '#f5f5f4')
    }
    sync()
    media.addEventListener('change', sync)
    return () => media.removeEventListener('change', sync)
  }, [])
}

function Feature({ icon, title, children }: { icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <article className="home-feature">
      <div className="home-feature__icon">{icon}</div>
      <div>
        <h2>{title}</h2>
        <p>{children}</p>
      </div>
    </article>
  )
}

export function HomePage() {
  useHomeTheme()

  return (
    <main className="home-page">
      <header className="home-topbar" aria-label="首页导航">
        <a className="home-brand" href="./" aria-label="康熙字典数据集首页">
          <span className="home-brand__mark" aria-hidden><BookMarked size={18} strokeWidth={2.1} /></span>
          <span>康熙字典 · 数据集</span>
        </a>
        <a className="home-github" href={DATASET_REPOSITORY} target="_blank" rel="noreferrer" aria-label="打开数据集 GitHub 仓库" title="数据集 GitHub 仓库">
          <GitHubMark />
        </a>
      </header>

      <section className="home-hero" aria-labelledby="home-title">
        <p className="home-eyebrow">KANGXI DICTIONARY · OCR DATASET</p>
        <h1 id="home-title">让古籍原页，重新可读</h1>
        <p className="home-subtitle">逐页扫描图、OCR 转写和版面标注，一起打开、一起核对。</p>
        <div className="home-actions">
          <a className="home-button home-button--primary" href="?page=312">
            开始浏览
            <ArrowRight aria-hidden size={17} />
          </a>
          <a className="home-button home-button--secondary" href={DATASET_REPOSITORY} target="_blank" rel="noreferrer">
            <GitHubMark size={16} />
            数据集仓库
          </a>
        </div>
      </section>

      <figure className="home-preview">
        <div className="home-preview__bar" aria-hidden>
          <span className="home-preview__dots"><i /><i /><i /></span>
          <span>康熙字典 · 第 312 页</span>
          <span className="home-preview__badge">OCR 预览</span>
        </div>
        <div className="home-preview__image-wrap">
          <img src={annotationExample} alt="康熙字典原图与版面标注层示例" />
          <span className="home-preview__callout home-preview__callout--scan">原图</span>
          <span className="home-preview__callout home-preview__callout--layers">版面标注</span>
        </div>
        <figcaption>原图、版框、列线与字格，在同一页里对照查看。</figcaption>
      </figure>

      <section className="home-features" aria-label="数据集能力">
        <Feature icon={<Layers3 aria-hidden size={19} />} title="原图与标注">版框、列线、字格和书名框，随页切换、按需显示。</Feature>
        <Feature icon={<Type aria-hidden size={19} />} title="OCR 排版">纯文本与古籍排版并列，选字时和扫描图同步高亮。</Feature>
        <Feature icon={<Search aria-hidden size={19} />} title="全书检索">从目录进入卷部，也可以按字词直达命中页。</Feature>
      </section>

      <footer className="home-footer">
        <span>开放数据 · 逐页核验</span>
        <span aria-hidden>·</span>
        <span>康熙字典 OCR 数据集</span>
      </footer>
    </main>
  )
}
