import { ArrowRight, Download } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import huggingFaceIcon from './assets/huggingface.png'
import kangIcon from './assets/kang.png'
import modelScopeIcon from './assets/modelscope.png'
import {
  readOcrStateMessage, readOutlineStateMessage, SELECT_PREVIEW_OCR, SELECT_PREVIEW_OUTLINE,
  type PreviewOcrState, type PreviewOutlineState,
} from './preview-bridge'
import './home-page.css'

const VIEWER_REPOSITORY = 'https://github.com/jiaowenjun/kxzd-dataset-viewer'
const SOURCE_EDITION_URL = 'https://www.shuge.org/view/kang_xi_zi_dian/'
// 首页「在线预览」（桌面端为「开始预览」）默认打开第 312 页「一部」。
const READER_URL = '?page=312'
// 桌面 App 的下载面板监听这个事件（见 apps/dataset-desktop/src/download-ui.html）。
const DOWNLOAD_DATASET_EVENT = 'kxzd-download-datasets'
// 第 312 页同时具备大字、小字和书名框，供首页演示各图层。
const PREVIEW_URL = '?page=312&view=preview'
const OCR_MODES = [['layout', '排版'], ['text', '纯文本']] as const
const OUTLINE_MODES = [['largeGlyph', '大字'], ['smallGlyph', '小字'], ['bookTitle', '书名']] as const

type DownloadPlatform = 'mac' | 'windows' | 'other'
type DownloadTarget = { href: string; site?: string; icon?: string }
type ReleaseSource = 'github' | 'gitee'
type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>

const RELEASE_PAGES: Record<ReleaseSource, string> = {
  github: `${VIEWER_REPOSITORY}/releases/latest`,
  gitee: 'https://gitee.com/jiaowenjun/kxzd-dataset-viewer/releases/latest',
}
const RELEASE_APIS: Record<ReleaseSource, string> = {
  github: 'https://api.github.com/repos/jiaowenjun/kxzd-dataset-viewer/releases/latest',
  gitee: 'https://gitee.com/api/v5/repos/jiaowenjun/kxzd-dataset-viewer/releases/latest',
}
const COUNTRY_API = 'https://api.country.is/'

export function detectDownloadPlatform(userAgent = '', maxTouchPoints = 0): DownloadPlatform {
  if (/\bWindows NT\b/i.test(userAgent)) return 'windows'
  // iPad 请求桌面网站时也会自报 Macintosh，用多点触控区分。
  if (/\bMacintosh\b/i.test(userAgent) && maxTouchPoints <= 1) return 'mac'
  return 'other'
}

export function releaseAssetUrl(platform: Exclude<DownloadPlatform, 'other'>, release: { assets?: unknown }): string | undefined {
  // v0.1.0 使用旧前缀 kxzd-dataset，按平台后缀匹配以兼容新旧包名。
  const suffix = platform === 'windows' ? '_x64-setup.exe' : '_macos-aarch64.dmg'
  if (!Array.isArray(release.assets)) return undefined
  for (const asset of release.assets) {
    const { name, browser_download_url: url } = asset ?? {}
    if (typeof name === 'string' && name.endsWith(suffix) && typeof url === 'string' && url.startsWith('https://')) return url
  }
}

async function fetchJson(url: string, fetcher: FetchLike): Promise<unknown> {
  const response = await fetcher(url, {
    headers: { Accept: 'application/json' },
    signal: AbortSignal.timeout?.(4000),
    referrerPolicy: 'no-referrer',
  })
  if (!response.ok) throw new Error(`请求失败：${response.status}`)
  return response.json()
}

export async function resolveDownload(
  platform: DownloadPlatform,
  fetcher: FetchLike = globalThis.fetch,
): Promise<DownloadTarget> {
  const location = await fetchJson(COUNTRY_API, fetcher).catch(() => null) as { country?: unknown } | null
  const country = typeof location?.country === 'string' ? location.country.toUpperCase() : undefined
  // 地区查询失败时，客户端和数据集都优先使用国内站点。
  const mainland = !country || country === 'CN'
  if (platform === 'other') {
    return mainland
      ? { href: 'https://www.modelscope.cn/datasets/jiaowenjun/kxzd-ocr', site: 'ModelScope', icon: modelScopeIcon }
      : { href: 'https://huggingface.co/datasets/jiaowenjun/kxzd-ocr', site: 'Hugging Face', icon: huggingFaceIcon }
  }

  const source = mainland ? 'gitee' : 'github'
  try {
    const release = await fetchJson(RELEASE_APIS[source], fetcher) as { assets?: unknown }
    return { href: releaseAssetUrl(platform, release) ?? RELEASE_PAGES[source] }
  } catch {
    return { href: RELEASE_PAGES[source] }
  }
}

function GitHubMark({ size = 21 }: { size?: number }) {
  return (
    <svg aria-hidden fill="currentColor" height={size} viewBox="0 0 24 24" width={size}>
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  )
}

function DownloadLink() {
  const browser = typeof navigator === 'undefined' ? undefined : navigator
  const platform = detectDownloadPlatform(browser?.userAgent, browser?.maxTouchPoints)
  const [download, setDownload] = useState<DownloadTarget>()
  const [waiting, setWaiting] = useState(false)
  const href = download?.href

  useEffect(() => {
    let cancelled = false
    resolveDownload(platform).then(target => {
      if (!cancelled) setDownload(target)
    })
    return () => { cancelled = true }
  }, [platform])

  // 用户在查询完成前点击时，等下载地址就绪后再跳转。
  useEffect(() => {
    if (waiting && href) window.location.assign(href)
  }, [waiting, href])

  const dataset = platform === 'other'
  const title = {
    other: download?.site && `在 ${download.site} 下载数据集`,
    windows: 'Windows x64 安装包（NSIS）',
    mac: '仅适用于 Apple Silicon，需 macOS 13.3 或更高版本（DMG）',
  }[platform]
  return (
    <a
      className="home-button home-button--secondary"
      href={href ?? '#'}
      target={dataset ? '_blank' : undefined}
      rel={dataset ? 'noreferrer' : undefined}
      aria-busy={!href}
      onClick={event => {
        if (href) return
        event.preventDefault()
        setWaiting(true)
      }}
      title={title}
    >
      {dataset ? (
        <span className="size-[18px]" aria-hidden>
          {download?.icon && <img src={download.icon} width="18" height="18" alt="" />}
        </span>
      ) : platform === 'windows' ? (
        <svg aria-hidden fill="currentColor" width="16" height="16" viewBox="0 0 17 17">
          <path d="M0 0h8v8H0zM9 0h8v8H9zM0 9h8v8H0zM9 9h8v8H9z" />
        </svg>
      ) : (
        <svg aria-hidden fill="currentColor" width="16" height="16" viewBox="0 0 814 1000">
          <path d="M788.1 340.9c-5.8 4.5-108.2 62.2-108.2 190.5 0 148.4 130.3 200.9 134.2 202.2-.6 3.2-20.7 71.9-68.7 141.9-42.8 61.6-87.5 123.1-155.5 123.1s-85.5-39.5-164-39.5c-76.5 0-103.7 40.8-165.9 40.8s-105.6-57-155.5-127C46.7 790.7 0 663 0 541.8c0-194.4 126.4-297.5 250.8-297.5 66.1 0 121.2 43.4 162.7 43.4 39.5 0 101.1-46 176.3-46 28.5 0 130.9 2.6 198.3 99.2zm-234-181.5c31.1-36.9 53.1-88.1 53.1-139.3 0-7.1-.6-14.3-1.9-20.1-50.6 1.9-110.8 33.7-147.1 75.8-28.5 32.4-55.1 83.6-55.1 135.5 0 7.8 1.3 15.6 1.9 18.1 3.2.6 8.4 1.3 13.6 1.3 45.4 0 102.5-30.4 135.5-71.3z" />
        </svg>
      )}
      {waiting && !href ? '正在获取下载链接…' : dataset ? '下载数据集' : '下载客户端'}
    </a>
  )
}

export function useHomeTheme() {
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

function ReaderPreview() {
  const frame = useRef<HTMLIFrameElement>(null)
  const [ocr, setOcr] = useState<PreviewOcrState>({ selected: null, available: false })
  const [outline, setOutline] = useState<PreviewOutlineState>({ selected: null, available: [] })

  useLayoutEffect(() => {
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== frame.current?.contentWindow) return
      const ocrState = readOcrStateMessage(event.data)
      if (ocrState) setOcr(ocrState)
      const outlineState = readOutlineStateMessage(event.data)
      if (outlineState) setOutline(outlineState)
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [])

  return (
    <figure className="home-preview">
      <figcaption className="home-preview__bar">
        <span className="home-preview__lights" aria-hidden>
          <span className="home-preview__light home-preview__light--close" />
          <span className="home-preview__light home-preview__light--minimize" />
          <span className="home-preview__light home-preview__light--zoom" />
        </span>
        <div className="home-preview__controls">
          <div className="home-preview__field">
            <span className="home-preview__label">线框标注</span>
            <ButtonGroup className="home-preview__control-group home-preview__outline" aria-label="线框显示类别">
              {OUTLINE_MODES.map(([mode, label]) => {
                const selected = outline.selected === mode
                const available = outline.available.includes(mode)
                return (
                  <Button key={mode} type="button" size="sm" variant={selected ? 'default' : 'ghost'}
                    disabled={!available} aria-pressed={selected} aria-controls="reader-preview"
                    title={!available ? `${label}框线暂不可用` : selected ? `隐藏${label}框线` : `显示${label}框线`}
                    onClick={() => frame.current?.contentWindow?.postMessage({ type: SELECT_PREVIEW_OUTLINE, mode }, window.location.origin)}>
                    {label}
                  </Button>
                )
              })}
            </ButtonGroup>
          </div>
          <div className="home-preview__field">
            <span className="home-preview__label">文本标注</span>
            <ButtonGroup className="home-preview__control-group home-preview__ocr" aria-label="OCR 显示模式">
              {OCR_MODES.map(([mode, label]) => {
                const selected = ocr.selected === mode
                return (
                  <Button key={mode} type="button" size="sm" variant={selected ? 'default' : 'ghost'}
                    disabled={!ocr.available} aria-pressed={selected} aria-controls="reader-preview"
                    title={!ocr.available ? 'OCR 文本暂不可用' : selected ? '隐藏 OCR 面板' : `显示${label}`}
                    onClick={() => frame.current?.contentWindow?.postMessage({ type: SELECT_PREVIEW_OCR, mode }, window.location.origin)}>
                    {label}
                  </Button>
                )
              })}
            </ButtonGroup>
          </div>
        </div>
      </figcaption>
      <div className="home-preview__stage">
        <iframe ref={frame} id="reader-preview" src={PREVIEW_URL} title="康熙字典阅读器实时预览" loading="lazy" />
      </div>
    </figure>
  )
}

export function openDatasetDownloader() {
  window.dispatchEvent(new Event(DOWNLOAD_DATASET_EVENT))
}

export function HomePage({ desktop = false }: { desktop?: boolean }) {
  useHomeTheme()

  return (
    <main className="home-page">
      <header className="home-topbar" aria-label="首页导航">
        <a className="home-brand" href={SOURCE_EDITION_URL} target="_blank" rel="noreferrer" aria-label="打开书格上的康熙字典·武英殿刻本" title="书格上的康熙字典·武英殿刻本">
          <img className="home-brand__mark" src={kangIcon} width="28" height="28" alt="" />
          <span>康熙字典·武英殿刻本</span>
        </a>
        <nav className="home-nav" aria-label="站点导航">
          <a className="home-nav__link" href="?view=corrections">勘误</a>
          <a className="home-github" href={VIEWER_REPOSITORY} target="_blank" rel="noreferrer" aria-label="打开查看器 GitHub 仓库" title="查看器 GitHub 仓库">
            <GitHubMark />
          </a>
        </nav>
      </header>

      <section className="home-hero" aria-labelledby="home-title">
        <h1 id="home-title">古籍识别，不止于文本</h1>
        <p className="home-subtitle">行款、字格、书名框全方位标注，字体复刻还原古籍之美。</p>
        <div className="home-actions">
          <a className="home-button home-button--primary" href={READER_URL}>
            {desktop ? '开始预览' : '在线预览'}
            <ArrowRight aria-hidden size={17} />
          </a>
          {desktop && (
            <button
              className="home-button home-button--secondary"
              type="button"
              onClick={openDatasetDownloader}
            >
              <Download aria-hidden size={17} />
              下载数据集
            </button>
          )}
          {!desktop && <DownloadLink />}
        </div>
      </section>

      <ReaderPreview />

      <footer className="home-footer">
        <span>v{import.meta.env.VITE_APP_VERSION}</span>
        <span aria-hidden>·</span>
        <span>{`更新于 ${import.meta.env.VITE_BUILD_DATE}`}</span>
      </footer>
    </main>
  )
}
