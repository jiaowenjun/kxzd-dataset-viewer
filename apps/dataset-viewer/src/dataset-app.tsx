import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react'
import { BookOpen, ChevronLeft, ChevronRight, Type, Undo2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { DropdownMenuRadioGroup, DropdownMenuRadioItem } from '@/components/ui/dropdown-menu'
import { FIRST_READING_PAGE, openingPage, type PageDirectory } from './catalog'
import { loadDirectory, usePageEntry, usePageFonts, useWarmFonts } from './use-page-directory'
import { widePaneLimits } from './ocr-paper'
import { OutlineControls, ScanView, SplitButton, useScanAnnotations, type ScanLocation } from './scan-layers'
import { SearchMenu } from './search-menu'
import { compactText, currentHit, hitLocation, neighborHits, onSelectionPage, wholeMatch, type SearchHit } from './search'
import { useBookSearch } from './use-book-search'
import { toc as bookToc } from 'virtual:kxzd/toc-data'
import { tocForDirectory, tocPlace } from './toc'
import { TocMenu } from './toc-menu'
import { TopBar } from './top-bar'
import { PREVIEW_OUTLINE, useOutlineLayers, type OutlineLayer } from './use-outline-layers'
import { nextOpenMenu, type ToolbarMenu } from './use-toolbar-menu'
import { useScanZoom } from './use-scan-view'
import { turnButton } from './page-turn'
import { watchReadingControls } from './reading-controls'
import { clearReaderSelection, CORRECTION_ID_PARAM, correctionsHref, readCrossPageSelection, readReaderSelection } from './reader-selection'
import {
  createOcrStateMessage, createOutlineStateMessage, initialOcrPanel, PREVIEW_OUTLINE_MODES, readOcrRequest,
  readOutlineRequest, selectOcrMode, usesDesktopPageLoading, type PreviewOutlineMode,
} from './preview-bridge'
import { ZoomControls } from './zoom-controls'
import { uiText, useUiLocale, useUiText } from './ui-locale'
import { ReaderNavigation } from './reader-navigation'
import { PUA_ID_PARAM, puaHref, readPuaReaderLink } from './pua-query'

const contentLabels: Record<string, string> = {
  blank_leaf: '空白頁', ruled_blank: '空欄頁', front_cover: '前書衣', back_cover: '後書衣',
  title_page: '扉頁', seal_leaf: '藏印頁', marked_leaf: '印跡頁',
}

const PAGE_KEY = 'kangxi-dataset-page'
// 与 dataset.css 里窄屏切换单面板的断点保持一致。
const NARROW_QUERY = '(max-width: 720px)'
// 原图与右侧面板内容（渲染纸面、纯文本卡片）之间的水平间隙上限。间隙里不变的部分是栏间距与两侧面板的内边距，
// 数值同 dataset.css 宽屏的 --pane-gap 与面板内边距；其余额度分给纸面两侧的留白。
const PANE_GAP_MAX = 100
const PANE_GAP_FIXED = 14 + 16 * 2
const PANE_PADDING = 16

function selectedPreviewOutline(enabled: Partial<Record<PreviewOutlineMode, boolean>>, shown: boolean,
  available: readonly PreviewOutlineMode[]) {
  if (!shown) return null
  const selected = PREVIEW_OUTLINE_MODES.filter(mode => enabled[mode] && available.includes(mode))
  return selected.length === 1 ? selected[0] : null
}

function initialPage() {
  try {
    const value = Number(localStorage.getItem(PAGE_KEY))
    return Number.isInteger(value) && value >= FIRST_READING_PAGE ? value : FIRST_READING_PAGE
  } catch {
    return FIRST_READING_PAGE
  }
}

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches)
  useEffect(() => {
    const media = window.matchMedia(query)
    const update = () => setMatches(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [query])
  return matches
}

function useSystemTheme() {
  const systemDark = useMediaQuery('(prefers-color-scheme: dark)')

  const resolved = systemDark ? 'dark' : 'light'
  useEffect(() => {
    document.documentElement.classList.toggle('dark', resolved === 'dark')
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#050505' : '#f5f5f4')
  }, [resolved])
}

function IconButton({
  label, onClick, children, disabled,
}: {
  label: string
  onClick: () => void
  children: ReactNode
  disabled: boolean
}) {
  const t = useUiText()
  return (
    <Button type="button" variant="ghost" size="icon" disabled={disabled} onClick={onClick} aria-label={t(label)} title={t(label)}>
      {children}
    </Button>
  )
}

export type DatasetAppOptions = {
  mode: 'web' | 'desktop' | 'preview'
  /** Keep confirmed blank pages out of navigation. Defaults to true. */
  skipBlankPages?: boolean
}

export function DatasetApp({ mode, skipBlankPages = true }: DatasetAppOptions) {
  // 同源 iframe 与完整阅读器共享 localStorage，试读时把进度和偏好留在当前组件内。
  const preview = mode === 'preview'
  const t = useUiText()
  const locale = useUiLocale()
  const [index, setIndex] = useState<PageDirectory | null>(null)
  const [loadError, setLoadError] = useState('')
  const [linkedSelection] = useState(() => {
    if (mode === 'preview') return null
    const params = new URLSearchParams(location.search)
    return params.has('selectionParts') ? readCrossPageSelection(params) : readReaderSelection(params)
  })
  const [linkedPua] = useState(() => mode === 'web' ? readPuaReaderLink(new URLSearchParams(location.search)) : undefined)
  const [correctionId, setCorrectionId] = useState(() => linkedSelection
    ? new URLSearchParams(location.search).get(CORRECTION_ID_PARAM) : null)
  const [puaId, setPuaId] = useState(() => linkedPua?.occurrenceId)
  const [targetPage, setPageNo] = useState(() => linkedSelection?.page ?? linkedPua?.page ?? (preview ? FIRST_READING_PAGE : initialPage()))
  const inCorrection = linkedSelection && ('parts' in linkedSelection
    ? linkedSelection.parts.some(p => p.page === targetPage) : linkedSelection.page === targetPage)
  const returnToCorrection = correctionId && inCorrection ? correctionsHref(correctionId) : undefined
  const returnToPua = puaId && linkedPua?.page === targetPage ? puaHref(undefined, puaId) : undefined
  // 悬停「线框」菜单里某一勾选行时的预览：只画这一行的线框，其余暂时隐藏（分项一行是它自己，组名一行是整组）。
  const [previewLayers, setPreviewLayers] = useState<readonly OutlineLayer[] | null>(null)
  // 线框：菜单里的勾选是配置（浏览器记住），「线框」按钮只管显隐；预览期间只画预览的那几层。
  const outline = useOutlineLayers(previewLayers, !preview, preview ? PREVIEW_OUTLINE : undefined)
  // 试读起初收起 OCR 面板，推广页上的「纯文本 / 排版」起初都不选中；完整阅读器照旧默认打开排版。
  const [ocrPanel, setOcrPanel] = useState(() => initialOcrPanel(preview))
  const { mode: ocrMode, visible: showOcr } = ocrPanel
  const [immersive, setImmersive] = useState(false)
  // 五个下拉菜单（目录、搜索、线框、文本、缩放）互斥：记着当前开着的那一个，开一个时其余的关掉。
  // 菜单挂在 body 下、不在工具栏里，开着期间要单独保持控制态。
  const [openMenu, setOpenMenu] = useState<ToolbarMenu | null>(null)
  const [searchQuery, setSearchQuery] = useState('')
  // 上次选中的搜索结果所在的页连同当时的字词：目标页没有命中时，搜索菜单打开后高亮落在它上面。
  const [searchPicked, setSearchPicked] = useState<{ needle: string; page: number } | null>(null)
  const menuOpen = openMenu !== null
  // 控制态显示顶栏、翻页键和完整页码；阅读态收起它们，页码只留当前页。初始为控制态。
  const [control, setControl] = useState(true)
  // 底部页码坞：平时只显示页码，点击后换成输入框跳页。
  const [jumpOpen, setJumpOpen] = useState(false)
  const jumpInput = useRef<HTMLInputElement>(null)
  const [pageInput, setPageInput] = useState('')
  // 目标页的正文就绪后恢复选区。跨页命中在连续翻页时保留。
  const [locate, setLocate] = useState<ScanLocation | null>(linkedSelection ?? (linkedPua
    ? { page: linkedPua.page, glyphId: linkedPua.occurrenceId } : null))
  const linkedPartsActive = linkedSelection && 'parts' in linkedSelection && locate && 'parts' in locate
    && locate.parts === linkedSelection.parts
  const located = useCallback(() => setLocate(null), [])
  const shell = useRef<HTMLElement>(null)
  useSystemTheme()

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    loadDirectory(signal, { skipBlankPages })
      .then((data) => {
        if (signal.aborted) return
        if (!Array.isArray(data.pages) || !data.pages.length) throw new Error('頁面清單為空')
        const requested = Number(new URLSearchParams(location.search).get('page'))
        setPageNo(current => openingPage(data.pages, requested, current))
        setIndex(data)
      })
      .catch((error: unknown) => {
        if (!signal.aborted) setLoadError(error instanceof Error ? error.message : uiText('無法讀取頁面清單'))
      })
    return () => controller.abort()
  }, [skipBlankPages])

  const { toc, available } = useMemo(() => tocForDirectory(bookToc, index ?? { pages: [] }), [index])
  const desktopHost = window.__KXZD_DESKTOP__ === true
  // 全书检索：搜索菜单与顶栏中间的前后按钮共用同一份命中。
  const search = useBookSearch(openMenu === 'search', index, toc, available, searchQuery)
  // 连续翻页从最新目标继续走，页码、目录和阅读进度只跟随已显示的页面。
  const indexAt = index?.pages.indexOf(targetPage) ?? -1
  const { entry, prepared, fontEntry, error: pageError } = usePageEntry(
    index, targetPage, usesDesktopPageLoading(mode, desktopHost), setPageNo,
  )
  const pageNo = entry?.page ?? targetPage
  const place = useMemo(() => tocPlace(toc, pageNo), [toc, pageNo])
  const [slowTarget, setSlowTarget] = useState<number>()
  useEffect(() => {
    if (pageNo === targetPage) return
    const timer = setTimeout(() => setSlowTarget(targetPage), 500)
    return () => { clearTimeout(timer); setSlowTarget(undefined) }
  }, [pageNo, targetPage])
  usePageFonts(fontEntry)
  const annotations = useScanAnnotations(entry, prepared)
  useWarmFonts(index, fontEntry, !!entry && !!annotations.image, showOcr && !preview)
  const ocr = annotations.data?.ocr
  const content = annotations.data?.content
  const caption = content?.elements.flatMap(item => item.text ? [item.text] : []).join(' ')
  const hasOcr = !!ocr || !!annotations.data?.layout
  const availableOutlineModes = useMemo(() => {
    const shapes = annotations.data?.shapes
    return shapes ? PREVIEW_OUTLINE_MODES.filter(mode => shapes[mode].length > 0) : []
  }, [annotations.data])
  const selectedOutlineMode = selectedPreviewOutline(outline.enabled, outline.shown, availableOutlineModes)
  useEffect(() => {
    if (!preview) return
    window.parent.postMessage(createOcrStateMessage(ocrPanel, hasOcr), window.location.origin)
    window.parent.postMessage(createOutlineStateMessage(selectedOutlineMode, availableOutlineModes), window.location.origin)
  }, [preview, ocrPanel, hasOcr, selectedOutlineMode, availableOutlineModes])

  useEffect(() => {
    if (!preview) return
    const receive = (event: MessageEvent) => {
      if (event.origin !== window.location.origin || event.source !== window.parent) return
      const requested = readOcrRequest(event.data)
      if (requested && hasOcr) setOcrPanel(current => selectOcrMode(current, requested))
      const outlineRequest = readOutlineRequest(event.data)
      if (!outlineRequest || !availableOutlineModes.includes(outlineRequest)) return
      if (selectedOutlineMode === outlineRequest) {
        outline.setShown(false)
      } else {
        outline.setEnabled({ [outlineRequest]: true })
        outline.setShown(true)
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [preview, hasOcr, availableOutlineModes, selectedOutlineMode, outline.setEnabled, outline.setShown])

  const narrow = useMediaQuery(NARROW_QUERY)
  // OCR 开启时预留面板。宽屏占好第二栏，窄屏用单面板占位覆盖扫描图，等正文就绪后替换。
  const reserveOcr = showOcr && (hasOcr || (!!index && !entry && !pageError) || annotations.loading)
  const size = entry?.preview ? null : annotations.image
  const pageSize = size ?? { width: entry?.width ?? 1, height: entry?.height ?? 1 }
  // “按纸张缩放”始终把整张纸放进视口。窄屏打开 OCR 时原图面板虽隐藏，
  // 渲染纸面仍共用这套尺寸，不能因为切换面板而改成按宽度适配。
  const sizing = useScanZoom(pageSize, 'contain', !preview)
  const { zoom, percent } = sizing
  const previous = index && indexAt > 0 ? index.pages[indexAt - 1] : undefined
  const next = index && indexAt >= 0 ? index.pages[indexAt + 1] : undefined
  // 宽屏两栏向中间收窄，让原图与右栏内容的间隙不超过 100px。
  const limits = !narrow && sizing.viewport.height > 0
    ? widePaneLimits(sizing.viewport.height, pageSize, zoom, PANE_GAP_MAX - PANE_GAP_FIXED)
    : undefined

  useEffect(() => {
    if (!index) return
    if (!preview) {
      try { localStorage.setItem(PAGE_KEY, String(pageNo)) } catch { /* 当前浏览仍可继续 */ }
    }
    if (index.version || mode === 'web') {
      const url = new URL(location.href)
      if (mode !== 'preview' && !linkedPartsActive &&
        (url.searchParams.get('page') !== String(pageNo) || url.searchParams.has('selectionParts'))) {
        clearReaderSelection(url.searchParams)
        setCorrectionId(null)
        url.searchParams.delete(PUA_ID_PARAM)
        setPuaId(undefined)
      }
      url.searchParams.set('page', String(pageNo))
      history.replaceState(null, '', url)
    }
    if (index.version) {
      document.title = t(`康熙字典 · 第 ${pageNo} 頁 · 數據集 v${index.version}`)
    }
  }, [pageNo, index, preview, mode, locale, t, linkedPartsActive])

  // 离开目标页后这项就作废：那一页没有可用正文时它一直没被用掉，不该等到日后再翻回来才生效。
  useEffect(() => { if (locate && locate.page !== targetPage) setLocate(null) }, [locate, targetPage])

  const step = useCallback((direction: -1 | 1) => {
    const target = direction < 0 ? previous : next
    if (target) {
      setPageInput('')
      setLocate(current => current && 'parts' in current ? onSelectionPage(current, target) : null)
      setPageNo(target)
    }
  }, [next, previous])

  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      // 焦点在下拉菜单里时按键归菜单处理（方向键移焦点、Esc 关菜单），不触发翻页、沉浸等快捷键。
      // 搜索菜单里是搜索框，按对话框陈列，同样算在内。
      if (event.defaultPrevented || event.target instanceof HTMLInputElement ||
        (event.target instanceof HTMLTextAreaElement && event.key !== 'Escape') ||
        (event.target instanceof Element && event.target.closest('[role="menu"], [role="dialog"]'))) return
      if (event.key === 'ArrowLeft' || event.key === 'PageDown') {
        event.preventDefault()
        step(1)
      } else if (event.key === 'ArrowRight' || event.key === 'PageUp') {
        event.preventDefault()
        step(-1)
      } else if (event.key === 'Escape') {
        // Esc 显示控件：退出沉浸浏览并回到控制态。
        setImmersive(false)
        setControl(true)
      } else if (event.key === 'Tab') {
        // 键盘用户在阅读态按 Tab 时先把控件叫出来，后续的 Tab 才落得到控件上。
        setControl(true)
      } else if (event.key.toLowerCase() === 'i') {
        setPreviewLayers(null)
        setImmersive(current => !current)
        setControl(true)
      }
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [step])

  // 展开菜单或输入页码期间保持控制态，关闭后重新监听。
  useEffect(() => {
    if (!index || jumpOpen || menuOpen || !shell.current) return
    return watchReadingControls(shell.current, setControl)
  }, [index, jumpOpen, menuOpen])

  const pageLabel = String(pageNo).padStart(4, '0')
  // 页码沿用原书编号，跳过空白叶和缺图页后，可读页数会小于末页页码。
  const lastPage = index?.pages.at(-1) ?? 0
  const lastPageLabel = String(lastPage).padStart(4, '0')
  const range = index && index.pages[0] > 1
    ? `${index.pages[0]}–${lastPage}` : ''
  // 页码移到底部坞后，数据集版本与总页数挂到坞的提示上。
  const summary = index && t(`數據集 ${index.version ? `v${index.version} · ` : ''}${range ? `${range} 頁 · ` : ''}共 ${index.pages.length} 頁`)
  useEffect(() => { if (jumpOpen) jumpInput.current?.select() }, [jumpOpen])
  const menuChanged = (menu: ToolbarMenu) => (open: boolean) => {
    setOpenMenu(current => nextOpenMenu(current, menu, open))
    if (open) setControl(true)
  }
  const changeQuery = (text: string) => {
    if (locate && 'parts' in locate && compactText(text) !== wholeMatch(locate.parts)) setLocate(null)
    setSearchQuery(text)
  }
  const searchSelection = (text: string) => {
    setImmersive(false)
    changeQuery(text)
    menuChanged('search')(true)
  }
  // 搜索结果的前后按钮（顶栏中间），按目标页算：连点两下时第一页还没到，也从要去的那一页接着数。
  const searchHits = search.found?.hits
  const searchStep = searchHits && neighborHits(searchHits, targetPage)
  // 搜索菜单里高亮的那一条：落在目标页上的命中；目标页没有命中时是上次选中的那一页（字词没换才算）。
  const searchCurrent = searchHits
    ? currentHit(searchHits, targetPage, searchPicked?.needle === search.needle ? searchPicked.page : undefined) : -1
  // 选中一条搜索结果（点搜索菜单里的那一行，或按前后按钮）：记下它，跳过去，正文就绪后选中命中处。
  const chooseHit = (hit: SearchHit) => {
    setSearchPicked({ needle: search.needle, page: hit.page })
    setPageNo(hit.page)
    setLocate(hitLocation(search.book!, hit, search.needle.length))
  }
  const stepLabel = (way: '上一條' | '下一條', hit?: SearchHit) => t(hit ? `${way}搜尋結果（第 ${hit.page} 頁）` : `${way}搜尋結果`)
  // 来自勘误或生僻字详情时的返回入口，在顶栏中间：有搜索结果时跟在前后按钮后面，没有时单独一颗圆钮。
  const returnButton = (href: string, label: string) => (
    <Button asChild variant="ghost" size="icon">
      <a href={href} aria-label={t(label)} title={t(label)}>
        <Undo2 size={22} />
      </a>
    </Button>
  )
  const correctionReturn = returnToCorrection && returnButton(returnToCorrection, '返回勘誤詳情')
  const puaReturn = returnToPua && returnButton(returnToPua, '返回生僻字詳情')
  const returnControl = correctionReturn ?? puaReturn
  const returnNavigationLabel = correctionReturn ? '勘誤導航' : '生僻字導航'
  const submitPage = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const value = Number(pageInput.trim().replace(/^@/, ''))
    if (Number.isInteger(value) && index?.pages.includes(value)) {
      setPageNo(value)
      setPageInput('')
      setJumpOpen(false)
      shell.current?.focus()
    } else if (range) {
      const input = event.currentTarget.querySelector('input')!
      input.setCustomValidity(Number.isInteger(value) && value > 0 && value < FIRST_READING_PAGE
        ? t(`第 ${value} 頁無獨立原圖，從第 ${FIRST_READING_PAGE} 頁開始閱讀`)
        : index?.blank?.includes(value) ? t(`第 ${value} 頁是空白頁，已跳過`)
        : index && Number.isInteger(value) && value >= index.pages[0] && value <= lastPage
          ? t(`第 ${value} 頁沒有可用的獨立掃描圖`)
          : t(`請輸入 ${range} 之間的原書頁碼`))
      input.reportValidity()
      input.setCustomValidity('')
    }
  }

  if (!index && !loadError) return <main className="dataset-loading"><BookOpen size={24} />{t('正在打開康熙字典數據集…')}</main>
  if (loadError && !index) return <main className="dataset-loading dataset-error">{t('無法打開數據集')}<span>{t(loadError)}</span></main>

  return (
    <main ref={shell} className="dataset-shell" data-preview={preview || undefined} tabIndex={-1} aria-label={t(`康熙字典第 ${pageLabel} 頁`)}
      data-sidebar={immersive ? 'immersive' : 'open'} data-mode={control ? 'control' : 'reading'} data-zoomed={percent > 100} data-fit-frame={zoom === 'frame'}
      style={limits && Number.isFinite(limits.paneMax) ? {
        '--pane-max': `${limits.paneMax + 2 * PANE_PADDING}px`,
        '--ocr-text-max': limits.textMax === undefined ? undefined : `${limits.textMax}px`,
      } as CSSProperties : undefined}
      onClick={event => {
        if (immersive && event.target instanceof Element && !event.target.closest('.ocr-pane')) {
          setImmersive(false)
          setControl(true)
        }
      }}>
      {entry && index
        ? <ScanView key={entry.page} entry={entry} directory={index} place={place} preview={preview} next={next} annotations={annotations} visible={outline.visible}
          sizing={sizing} showOcr={showOcr} ocrMode={ocrMode} reserveOcr={reserveOcr} locate={locate} onLocated={located}
          onSearch={searchSelection} />
        : <>
          <section className="scan-pane"><span className="scan-missing">{t(pageError || '正在讀取頁面資訊…')}</span></section>
          {reserveOcr && <div className="ocr-pane ocr-pending" aria-hidden="true" />}
        </>}

      {/* 顶部悬浮工具栏：左侧是导航，右侧是标注；中间有搜索结果时是上一条／下一条按钮，来自勘误详情时是返回入口。 */}
      {!immersive && (
        <div className="dataset-toprow">
          {/* 顶栏：「目录」「搜索」是集 → 卷 → 部 的跳转入口与全书检索。 */}
          <TopBar side="start" label="頂端工具列">
            <ReaderNavigation mode={mode} pageNo={pageNo} />
            <TocMenu toc={toc} available={available} page={pageNo} open={openMenu === 'toc'} onOpenChange={menuChanged('toc')} onSelect={setPageNo} />
            <SearchMenu search={search} toc={toc} open={openMenu === 'search'} onOpenChange={menuChanged('search')}
              query={searchQuery} onQueryChange={changeQuery} current={searchCurrent} onSelect={chooseHit} />
          </TopBar>
          {/* 中间一栏：有搜索结果时是「上一条／下一条」搜索结果的前后按钮，与两侧翻页键同向（page-turn.ts）——往左是书序靠后的一条，
              往右是靠前的一条；来自勘误或生僻字详情时返回入口跟在后面。没有搜索结果时只剩返回入口，单独一颗圆钮；都没有时这一栏不出现。 */}
          {searchHits?.length ? (
            <TopBar side="center" label={returnControl ? `搜索結果導航與${returnNavigationLabel}` : '搜索結果導航'}>
              <IconButton label={stepLabel('下一條', searchStep?.next)} disabled={!searchStep?.next}
                onClick={() => searchStep?.next && chooseHit(searchStep.next)}><ChevronLeft size={22} /></IconButton>
              <IconButton label={stepLabel('上一條', searchStep?.previous)} disabled={!searchStep?.previous}
                onClick={() => searchStep?.previous && chooseHit(searchStep.previous)}><ChevronRight size={22} /></IconButton>
              {returnControl}
            </TopBar>
          ) : returnControl && (
            <TopBar side="center" label={returnNavigationLabel} variant="single-button">{returnControl}</TopBar>
          )}
          {/* 标注栏：「线框」「文本」两个分裂按钮；标注状态（载入中、此页暂无标注等）是下面的一行小字。 */}
          <TopBar side="end" label="文本與線框標註" status={pageNo !== targetPage && slowTarget === targetPage
            ? `正在打開第 ${targetPage} 頁…` : pageError ?? (annotations.status || (content && contentLabels[content.kind]))}>
            <OutlineControls annotations={annotations} enabled={outline.enabled} onChange={outline.setEnabled} shown={outline.shown}
              open={openMenu === 'outline'}
              onToggle={outline.toggle} onPreview={setPreviewLayers} onMenuOpenChange={menuChanged('outline')} />
            {/* 「文本」（OCR 文本）：左段开关控制面板显隐，右段箭头的单选项切换面板显示纯文本还是排版渲染图。 */}
            <SplitButton label="文本" icon={<Type />} pressed={showOcr} disabled={!hasOcr} open={openMenu === 'ocr'} onOpenChange={menuChanged('ocr')}
              title={caption || t(hasOcr ? (showOcr ? '隱藏 OCR 文本' : '顯示 OCR 文本') : annotations.status || '暫無 OCR 文本')}
              onToggle={() => setOcrPanel(current => ({ ...current, visible: !current.visible }))}>
              <DropdownMenuRadioGroup value={ocrMode}
                onValueChange={value => {
                  if (value === 'text' || value === 'layout') setOcrPanel(current => ({ ...current, mode: value }))
                }}>
                <DropdownMenuRadioItem value="layout">排版</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="text">{t('純文字')}</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
            </SplitButton>
          </TopBar>
        </div>
      )}

      {/* 翻页键悬浮在视口左右两侧正中，绝对定位不占行列；沉浸模式收起工具栏后仍保留，是唯一的鼠标翻页入口。
          古籍自右向左读：左侧的去下一页、右侧的去上一页，与方向键同向（page-turn.ts）。
          阅读态由 data-mode 统一收起（见 dataset.css），这里不卸载以保留顶栏里的展开状态。 */}
      <nav className="page-float" aria-label={t('翻頁')}>
        <IconButton label={turnButton('left').label} disabled={!next} onClick={() => step(turnButton('left').direction)}><ChevronLeft size={22} /></IconButton>
        <IconButton label={turnButton('right').label} disabled={!previous} onClick={() => step(turnButton('right').direction)}><ChevronRight size={22} /></IconButton>
      </nav>

      {/* 底部坞：页码药丸在前、缩放按钮组在后，两者作为一组居中悬浮在视口底部，点击页码换成输入框跳页，Esc 收回。
          沉浸模式整组保留；阅读态由 data-mode 把缩放按钮组横向收起、页码收成当前页，两者各自回到正中（见 dataset.css）。 */}
      <div className="page-bottom">
        <div className="page-dock" title={summary || undefined}>
          {jumpOpen ? (
            <form className="page-dock-form" onSubmit={submitPage}>
              <input ref={jumpInput} aria-label={t('跳至頁碼')} value={pageInput} onChange={event => setPageInput(event.target.value)}
                placeholder={range ? String(pageNo) : pageLabel} inputMode="numeric" enterKeyHint="go"
                onKeyDown={event => { if (event.key === 'Escape') { setPageInput(''); setJumpOpen(false) } }} />
              {pageInput
                ? <button type="submit" aria-label={t('跳至')}>{t('前往')}</button>
                : <span>/ {lastPageLabel}</span>}
            </form>
          ) : (
            <button type="button" className="page-dock-label" aria-label={t(`當前第 ${pageNo} 頁，點選輸入頁碼跳頁`)}
              onClick={() => setJumpOpen(true)}>
              {pageLabel}<span className="page-dock-total"><span>/ {lastPageLabel}</span></span>
            </button>
          )}
        </div>
        <div className="zoom-dock">
          <ZoomControls sizing={sizing} open={openMenu === 'zoom'} onMenuOpenChange={menuChanged('zoom')} />
        </div>
      </div>
    </main>
  )
}
