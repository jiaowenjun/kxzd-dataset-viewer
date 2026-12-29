import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import kangIcon from './assets/kang.png'
import { puaHref } from './pua-query'
import { correctionsHref } from './reader-selection'
import { setUiLocale, useUiLocale, useUiText } from './ui-locale'
import './site-header.css'

export const VIEWER_REPOSITORY = 'https://github.com/jiaowenjun/kxzd-dataset-viewer'

const SITE_LINKS = [
  { id: 'home', label: '首頁', href: '?' },
  { id: 'corrections', label: '勘誤', href: correctionsHref() },
  { id: 'pua', label: '生僻字', href: puaHref() },
] as const

function GitHubMark() {
  return (
    <svg aria-hidden fill="currentColor" width="20" height="20" viewBox="0 0 24 24">
      <path d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 .606-.005 1.16-.01 1.64-.005.39-.01.72-.01.93 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12" />
    </svg>
  )
}

// 简繁切换：拼合的 ToggleGroup（shadcn），两枚文字项各自保持所在字形，压下的是当前界面语言。
function LocaleSwitch() {
  const locale = useUiLocale()
  const t = useUiText()
  return (
    <ToggleGroup type="single" value={locale} spacing={0} variant="outline" size="sm"
      className="site-locale" aria-label={t('界面語言')}
      onValueChange={value => setUiLocale(value === 'hans' || value === 'hant' ? value : locale)}>
      <ToggleGroupItem value="hans">简</ToggleGroupItem>
      <ToggleGroupItem value="hant">繁</ToggleGroupItem>
    </ToggleGroup>
  )
}

// 首页、勘误页与生僻字页共用的顶栏：品牌靠左、站点导航居中，简繁切换与 GitHub 靠右，当前页由页面自己指明。
export function SiteHeader({ active }: { active: 'home' | 'corrections' | 'pua' }) {
  const t = useUiText()
  return (
    <header className="site-header">
      <a className="site-brand" href="?" aria-label={t('返回首頁')}>
        <img className="site-brand__mark" src={kangIcon} width="28" height="28" alt="" />
        <span>{t('康熙字典版面數據集')}</span>
      </a>
      <nav className="site-nav" aria-label={t('網站導覽')}>
        {SITE_LINKS.map(({ id, label, href }) => (
          <a key={id} className="site-nav__link" href={href} aria-current={id === active ? 'page' : undefined}>{t(label)}</a>
        ))}
      </nav>
      <div className="site-actions">
        <LocaleSwitch />
        <a className="site-github" href={VIEWER_REPOSITORY} target="_blank" rel="noreferrer"
          aria-label={t('打開查看器 GitHub 倉庫')} title={t('查看器 GitHub 倉庫')}>
          <GitHubMark />
        </a>
      </div>
    </header>
  )
}
