import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { ChevronDown, Frame } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup, ButtonGroupSeparator } from '@/components/ui/button-group'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuGroup, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { scanMatchesSize, type PageDirectory, type PageEntry } from './catalog'
import { ProgressiveScan, previewUrl } from './progressive-scan'
import type { DesktopPage } from './desktop-pages'
import { loadAnnotations, type AnnotationResult } from './load-annotations'
import { MatrixPage } from './renderer/MatrixPage'
import { cellAt, cellRange, containsPoint, projectSelection, projectSpans, rangeFromGlyph, spanAtPoint, type OcrRange } from './ocr-selection'
import { LayoutSelection, PlainText } from './ocr-selection-views'
import { ProofreadDialog } from './proofread-dialog'
import { matchingReaderRange, type ReaderSelection } from './reader-selection'
import { bookTitlePath, type Polygon, type ScanAnnotations } from './scan-annotations'
import { SelectionOverlay } from './selection-menu'
import { findText, findTextAll, partRange, wholeMatch, type CrossPageSelection } from './search'
import { useScanView, type useScanZoom } from './use-scan-view'
import { type OutlineLayer, type OutlineVisibility } from './use-outline-layers'
import { useToolbarMenu } from './use-toolbar-menu'
import { useUiText } from './ui-locale'
import type { TocPlace } from './toc'

const labels: Record<OutlineLayer, string> = {
  seam: '列縫字', accessory: '題簽與印記', frame: '內框線', body: '大字行', small: '小字行',
  largeGlyph: '大字', circledGlyph: '帶圈大字', smallGlyph: '小字', bookTitle: '書名',
}
// 工具栏用一个「线框」分裂按钮收拢「版框 / 字格 / 行内格式」三组：左段只管线框的显隐，箭头展开的菜单按组陈列勾选
// （显示线框时画哪几层），组名一行是整组勾选，下面缩进的是该组的分项勾选；绘制顺序另见 drawOrder。
const groups: { key: string; name: string; layers: OutlineLayer[] }[] = [
  { key: 'frame', name: '版框', layers: ['frame', 'body', 'small'] },
  { key: 'glyph', name: '字格', layers: ['largeGlyph', 'smallGlyph'] },
  { key: 'inline', name: '行內格式', layers: ['bookTitle', 'circledGlyph', 'seam', 'accessory'] },
]
const layers = groups.flatMap(group => group.layers)
const drawOrder: OutlineLayer[] = ['smallGlyph', 'body', 'small', 'largeGlyph', 'circledGlyph', 'bookTitle', 'seam', 'accessory', 'frame']

type ImageSize = { width: number; height: number; original?: boolean }

export function useScanAnnotations(entry?: PageEntry, prepared?: DesktopPage) {
  const [result, setResult] = useState<AnnotationResult>()
  const [loaded, onImage] = useState<ImageSize | null>()
  // WebKit 可能在普通 effect 前就返回图片缓存或 404，换页时先清掉上一张的状态。
  useLayoutEffect(() => { onImage(undefined) }, [entry])
  useEffect(() => {
    setResult(undefined)
    if (!entry?.image || prepared) return
    const controller = new AbortController()
    void loadAnnotations(entry, path => import.meta.env.BASE_URL + path, controller.signal).then(value => {
      if (!controller.signal.aborted) setResult(value)
    })
    return () => controller.abort()
  }, [entry, prepared])

  const current = prepared?.annotations ?? (entry && result?.page === entry.page ? result : undefined)
  const scan = prepared?.scan
  const image: ImageSize | null | undefined = loaded !== undefined ? loaded : scan
    ? { width: scan.naturalWidth, height: scan.naturalHeight } : scan
  const mismatch = image && (!entry || !scanMatchesSize(image.original ? { ...entry, preview: undefined } : entry, image))
  const status = mismatch ? '標註與原圖不符'
    : !entry?.image ? '暫無原圖' : current?.status ?? '正在載入標註…'
  const loading = !!entry?.image && !current && !mismatch
  // 外置卷暂不可用时，已通过清单校验的正文和排版仍能浏览。
  return { data: status ? null : current?.data, status, loading, image, onImage, scan }
}

type LayerProps = { annotations: ReturnType<typeof useScanAnnotations>; visible: OutlineVisibility }

// 分裂按钮（shadcn 的 ButtonGroup + DropdownMenu）：左段执行主要操作，右段箭头展开菜单，中间一条竖线分隔。
// 两段都是纯图标：左段的名称 label 只给读屏（aria-label）和箭头段的提示，不在按钮上显示。
export function SplitButton({ label, icon, pressed, disabled, menuDisabled, title, onToggle, open, onOpenChange, children }: {
  label: string
  icon: ReactNode
  pressed: boolean
  disabled?: boolean
  menuDisabled?: boolean
  title: string
  onToggle: () => void
  // 开合归 dataset-app.tsx 的 openMenu：五个菜单互斥，开一个时其余的关掉。
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  // 箭头段没有可用菜单时禁用，提示直接说明原因（与左段一致）。
  const t = useUiText()
  const menuLabel = menuDisabled ? title : `${label}選項`
  const menu = useToolbarMenu(open, onOpenChange)
  return (
    <ButtonGroup className="layer-split">
      <Button variant="ghost" size="icon-sm" type="button" aria-pressed={pressed} aria-label={t(label)} disabled={disabled}
        title={t(title)} onClick={onToggle}>
        {icon}
      </Button>
      <ButtonGroupSeparator />
      <DropdownMenu open={menu.open} onOpenChange={menu.onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" type="button" aria-label={t(menuLabel)} title={t(menuLabel)} disabled={menuDisabled}>
            <ChevronDown className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        {/* 菜单贴箭头左缘向下展开；窄窗口里自动避让，与视口边缘保持 12px（同窄屏的 --bar-inset）。 */}
        <DropdownMenuContent key={menu.key} className="toolbar-menu" align="start" sideOffset={12} collisionPadding={12}
          onCloseAutoFocus={menu.onCloseAutoFocus}>
          {children}
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  )
}

// 「线框」分裂按钮，放在标注栏里（dataset-app.tsx 的 TopBar）与「文本」并排：左段只管线框的显隐，箭头展开的菜单按组陈列勾选。
export function OutlineControls({ annotations, enabled, onChange, shown, onToggle, onPreview, open, onMenuOpenChange }: {
  annotations: ReturnType<typeof useScanAnnotations>
  // 勾选是配置（显示线框时画哪几层），显隐归「线框」按钮：菜单只改勾选，按钮只改显隐，互不牵动。
  enabled: OutlineVisibility
  onChange: (value: OutlineVisibility) => void
  shown: boolean
  onToggle: () => void
  // 悬停预览：报来正悬停的那一行要画的层（分项一行是它自己，组名一行是整组），移开报 null。
  onPreview: (layers: readonly OutlineLayer[] | null) => void
  // 「线框」菜单的开合，原样转给 SplitButton。
  open: boolean
  onMenuOpenChange: (open: boolean) => void
}) {
  const { data, status, image } = annotations
  const t = useUiText()
  const available = layers.filter(key => image && data?.shapes[key].length)
  // 整组开关：on 为真时把这些层全部勾选，否则全部取消，其余层保持原状。
  const setLayers = (keys: OutlineLayer[], on: boolean) => {
    const next = { ...enabled }
    for (const key of keys) next[key] = on
    onChange(next)
  }
  // 「线框」只管显隐：点亮即显示勾选的线框，再点全部隐藏，勾选原样保留。
  return (
    <SplitButton label="線框" icon={<Frame />} pressed={shown} disabled={!available.length} menuDisabled={!available.length}
      title={available.length ? (shown ? '隱藏全部線框' : '顯示勾選的線框') : status || '暫無線框標註'}
      onToggle={onToggle}
      open={open}
      // 菜单收起时清掉悬停预览，线框回到 visible 的状态。
      onOpenChange={open => { if (!open) onPreview(null); onMenuOpenChange(open) }}>
      {groups.map((group, index) => {
        const groupAvailable = group.layers.filter(key => available.includes(key))
        const checked = groupAvailable.filter(key => enabled[key]).length
        const all = checked > 0 && checked === groupAvailable.length
        return (
          <Fragment key={group.key}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuGroup aria-label={t(`${group.name}組線框`)}>
              {/* 组名是整组勾选：全勾选时打勾，部分勾选时画横线；点击补齐整组，已全勾选时整组取消。
                  悬停预览整组：只画这一组的线框，其余暂时隐藏（菜单里每一行勾没勾都预览，见下）。 */}
              <DropdownMenuCheckboxItem data-group={group.key} checked={all ? true : checked ? 'indeterminate' : false}
                disabled={!groupAvailable.length}
                title={groupAvailable.length ? t(all ? `取消勾選${group.name}組線框` : `勾選${group.name}組線框`) : t(status || `暫無${group.name}標註`)}
                onCheckedChange={() => setLayers(groupAvailable, !all)}
                onPointerEnter={event => { if (groupAvailable.length && event.pointerType === 'mouse') onPreview(groupAvailable) }}
                onPointerLeave={() => onPreview(null)}>
                {t(group.name)}
              </DropdownMenuCheckboxItem>
              {group.layers.map(key => {
                const disabled = !available.includes(key)
                const active = !disabled && !!enabled[key]
                // 内框线是人工标注时才注明来源；算法画的与其余各行一样只显示数量。
                const source = key === 'frame' ? data?.frameSource : null
                const detail = source === 'human' ? t('人工標註') : data?.shapes[key].length
                return (
                  <DropdownMenuCheckboxItem key={key} data-layer={key} checked={active} disabled={disabled}
                    title={disabled ? t(status || `暫無${labels[key]}標註`) : t(`${active ? '取消勾選' : '勾選'}${labels[key]}標註`)}
                    onCheckedChange={() => { onChange({ ...enabled, [key]: !enabled[key] }) }}
                    // 悬停预览不论勾没勾：只画这一层的线框，其余暂时隐藏。
                    onPointerEnter={event => { if (!disabled && event.pointerType === 'mouse') onPreview([key]) }}
                    onPointerLeave={() => onPreview(null)}>
                    {t(labels[key])}
                    <span className="layer-detail">{disabled ? '—' : detail}</span>
                  </DropdownMenuCheckboxItem>
                )
              })}
            </DropdownMenuGroup>
          </Fragment>
        )
      })}
    </SplitButton>
  )
}

export type ScanLocation = ReaderSelection | CrossPageSelection | { page: number; needle: string } | { page: number; glyphId: string }

type ScanProps = LayerProps & {
  entry: PageEntry
  directory: PageDirectory
  place: TocPlace
  preview: boolean
  next?: number
  sizing: ReturnType<typeof useScanZoom>
  locate?: ScanLocation | null
  onLocated?: () => void
}

// 只在同一页开关面板时过渡。首屏加载、翻页和切换文本模式保持原样。
function useOcrPane(open: boolean) {
  const ref = useRef<HTMLElement>(null)
  const [present, setPresent] = useState(open)
  useLayoutEffect(() => {
    if (open === present) return
    // 打开时先让浏览器应用入场起点。关闭时只等面板自身的淡出，窄屏和减少动态效果时直接卸载。
    const fade = ref.current?.getAnimations().find(a => a instanceof CSSTransition && a.transitionProperty === 'opacity')
    if (open || !fade) {
      setPresent(open)
      return
    }
    let active = true
    const finish = () => { if (active) setPresent(false) }
    void fade.finished.then(finish, finish)
    return () => { active = false }
  }, [open, present])
  return {
    mounted: open || present,
    paneProps: { ref, inert: !open, 'data-entering': !present || undefined },
  }
}

// 两个面板平级，按页共用缩放和选区。切换 OCR 模式或关闭 OCR 面板都保留选区——选区也可以来自原图双击，
// 关闭面板后只画在原图上；翻页随 key 重新挂载，标注换了一份时清除。
export function ScanView({ showOcr, ocrMode, reserveOcr, onSearch, ...props }: ScanProps & {
  showOcr: boolean
  ocrMode: 'layout' | 'text'
  reserveOcr: boolean
  onSearch: (text: string) => void
}) {
  const ocr = props.annotations.data?.ocr
  const { mounted, paneProps } = useOcrPane(showOcr)
  const panel = mounted ? ocr : null
  const [pageRange, setPageRange] = useState<OcrRange | null>(null)
  // 搜索定位时字词在这一页的各处命中：其中一处是选区（点哪一处就换成哪一处），其余几处衬一层较浅的高亮（marks）。
  const [matches, setMatches] = useState<OcrRange[] | null>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  // 对话框归还焦点时，浏览器可能先折叠纯文本选区。保留打开时的范围和方向，关闭后重新同步。
  const [proof, setProof] = useState<OcrRange | null>(null)
  const parts = props.locate && 'parts' in props.locate && props.locate.page === props.entry.page
    ? props.locate.parts : undefined
  const local = useMemo(() => parts && ocr ? partRange(ocr.text, parts, props.entry.page) : null,
    [parts, ocr, props.entry.page])
  // 跨页选区由命中派生，改搜时随命中一起消失，不能在本页留下可操作的残片。
  const range = local ?? pageRange
  const active = proof ?? range
  const whole = local && parts ? wholeMatch(parts) : undefined
  const changeRange = (next: OcrRange | null) => {
    if (proof) return
    if (local) {
      if (next?.start === local.start && next.end === local.end) return
      props.onLocated?.()
    }
    setPageRange(next)
  }
  const selection = useMemo(() => ocr && projectSelection(ocr, active), [ocr, active])
  // 选区是这几处里的哪一处；其余几处原图取多边形、排版取字格、纯文本在测量层里衬底，都比选区浅一层，不进选区。
  const chosen = matches?.find(match => match.start === range?.start && match.end === range?.end) ?? null
  const others = useMemo(() => matches && chosen ? matches.filter(match => match !== chosen) : null, [matches, chosen])
  const marks = useMemo(() => others && ocr ? projectSpans(ocr, others) : undefined, [ocr, others])
  const layout = props.annotations.data?.layout
  const onProofread = layout && props.annotations.image && selection?.polygons.length
    ? () => setProof(range) : undefined
  const { viewport, zoom, fit } = props.sizing
  const view = useScanView(props.sizing, props.entry.page, mounted && ocrMode === 'layout' && !!layout)

  useEffect(() => { setPageRange(null); setProof(null); setMatches(null) }, [ocr])
  useLayoutEffect(() => { setMenuOpen(false) }, [showOcr, ocrMode, ocr])

  // 正文就绪后恢复选区。原图、排版和纯文本共用选区，缩放时同步滚到可见处。
  useEffect(() => {
    const here = props.locate?.page === props.entry.page ? props.locate : undefined
    if (!here || !ocr) return
    const found = 'parts' in here ? local : 'range' in here
      ? matchingReaderRange(ocr.text, here)
      : 'glyphId' in here
        ? rangeFromGlyph(ocr, here.glyphId)
        : findText(ocr.text, here.needle)
    setMenuOpen(false)
    if (parts) setPageRange(null)
    if (found) {
      const located = 'needle' in here ? { ...found, direction: 'forward' as const } : found
      if (!parts) setPageRange(located)
      // 字词在这一页有几处就都记下来，点其中哪一处就换成选区、其余衬高亮；跨页只选中页界对应的片段。
      const everywhere = 'needle' in here ? findTextAll(ocr.text, here.needle) : undefined
      setMatches(everywhere && everywhere.length > 1 ? everywhere : null)
      const first = projectSelection(ocr, located).polygons[0]
      if (first) {
        const { width, height } = props.annotations.data!
        const xs = first.map(([x]) => x / width)
        const ys = first.map(([, y]) => y / height)
        view.reveal({ left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) })
      }
    }
    if (!found || !parts) props.onLocated?.()
  }, [ocr, props.locate, props.entry.page, local, parts])

  // 翻页按钮取得焦点或仅显示原图时，也能用快捷键复制整条命中。
  useEffect(() => {
    if (!whole || proof) return
    const copy = (event: ClipboardEvent) => {
      if (event.defaultPrevented || !event.clipboardData || (event.target instanceof Element &&
        event.target.closest('input, textarea, [contenteditable], [role="dialog"]'))) return
      event.preventDefault()
      event.clipboardData.setData('text/plain', whole)
    }
    document.addEventListener('copy', copy)
    return () => document.removeEventListener('copy', copy)
  }, [whole, proof])

  // 这几处只跟着其中的那一处选区：选区被另选或清空就都收起；只是失焦、换了方向（偏移不变）不算。
  useEffect(() => {
    if (matches && !chosen) setMatches(null)
  }, [matches, chosen])

  // 纸面按标注尺寸等比显示，屏幕坐标按纸面比例换算回原图坐标。
  function pick(event: MouseEvent<HTMLElement>) {
    const single = event.type === 'click'
    if (single) {
      view.scan.onClick(event)
      if (event.isPropagationStopped() || !range || range.start === range.end || event.altKey) return
    }
    const data = props.annotations.data
    const paper = event.currentTarget.querySelector('.scan-paper')
    if (event.button !== 0 || !data?.ocr || !paper) return
    const box = paper.getBoundingClientRect()
    const x = (event.clientX - box.left) * data.width / box.width
    const y = (event.clientY - box.top) * data.height / box.height
    if (single) {
      // 选区内的显式空格也有高亮，单击时按实际高亮的多边形命中。
      if (selection?.polygons.some(points => containsPoint(points, x, y))) setMenuOpen(open => !open)
      else {
        // 点在同页另一处命中上：整处切换成选区，衬底不动。
        const hit = others && spanAtPoint(data.ocr, others, x, y)
        setMenuOpen(false)
        changeRange(hit ? { ...hit, direction: 'forward' } : null)
      }
      return
    }
    const hit = cellAt(data.ocr, x, y)
    setMenuOpen(false)
    // 纯文本正显示时选区是光标，双击空白无从清除，保持不动；其余情况双击空白清除选区，与点击排版纸面留白一致。
    const caret = showOcr && ocrMode === 'text'
    if (hit || !caret) changeRange(cellRange(data.ocr, hit, caret))
  }

  const selectionProps = { paneProps, range, whole, marks: others, onChange: changeRange, menuOpen, setMenuOpen, onSearch, onProofread }
  return (
    <>
      <section className="scan-pane" aria-label="原始掃描圖" {...view.scan} onClick={pick} onDoubleClick={pick}
        onMouseDown={event => { if (event.button === 0 && range && range.start !== range.end) event.preventDefault() }}>
        <ScanPage {...props} proofreading={!!proof} highlight={selection?.polygons} marks={marks?.polygons} />
      </section>
      {!showOcr && menuOpen && ocr && range && range.start !== range.end &&
        <SelectionOverlay menuOpen touch={false} pane={view.scan.ref} ocr={ocr} range={range} whole={whole}
          onClose={() => setMenuOpen(false)} onSearch={onSearch} onProofread={onProofread} />}
      {panel && selection && (ocrMode === 'text'
        ? <PlainText ocr={panel} {...selectionProps} />
        : <LayoutSelection ocr={panel} {...selectionProps}>
          <div className="ocr-render" {...view.render}>
            {layout
              ? <MatrixPage page={props.entry.page} layout={layout} selected={selection.cellIds} marked={marks?.cellIds}
                caret={!!active && active.start === active.end}
                // 画哪几层与原图侧是同一份：勾选的层，或悬停预览的那一行。
                layers={layers.filter(key => props.visible[key])}
                viewport={viewport} zoom={zoom} fit={fit} />
              : <div className="empty-page">此頁暫無可用的排版數據</div>}
          </div>
        </LayoutSelection>
      )}
      {!panel && reserveOcr && (layout && props.annotations.data?.content
        ? <section className="ocr-pane" {...paneProps}>
          {ocrMode === 'layout'
            ? <div className="ocr-render" {...view.render}>
              <MatrixPage page={props.entry.page} layout={layout} selected={new Set()} layers={layers.filter(key => props.visible[key])}
                viewport={viewport} zoom={zoom} fit={fit} />
            </div>
            : <div className="empty-page">{props.annotations.data.content.note}</div>}
        </section>
        : <div className="ocr-pane ocr-pending" aria-hidden="true" />)}
      {proof && selection && layout && props.annotations.data &&
        <ProofreadDialog scan={view.scan.ref} data={props.annotations.data}
          missingCoordinates={selection.cellIds.size > selection.polygons.length}
          range={proof} parts={whole ? parts : undefined} directory={props.directory} place={props.place}
          onClose={() => { if (!local) setPageRange({ ...proof }); setProof(null) }} />}
    </>
  )
}

// Cursor motion changes only the highlight, leaving the hundreds of static cell outlines intact.
// visible 是此刻要画的层：勾选的层，或悬停预览的那一行（dataset-app.tsx 算好）。
const Outlines = memo(function Outlines({ data, visible }: { data: ScanAnnotations; visible: OutlineVisibility }) {
  return drawOrder.map(key => visible[key] && data.shapes[key].length > 0 && (
    <g key={key} data-layer={key}>
      {key === 'bookTitle'
        ? data.shapes.bookTitle.map((box, i) => (
          <Fragment key={i}>
            {/* 双开口书名框的边线是两条断开的竖线，不能靠 SVG path 自身填充。先铺满框内底色，再叠加边线。 */}
            <path className="book-title-fill" d={bookTitlePath({ ...box, openEdges: [] })} />
            <path className="book-title-outline" d={bookTitlePath(box)} />
          </Fragment>
        ))
        : data.shapes[key].map((points, i) => <polygon key={i} points={points.join(' ')} />)}
    </g>
  ))
})

// 桌面回环服务使用 no-store。直接挂载已解码的节点，避免重新设置 src 触发第二次读盘。
function DecodedScan({ scan, alt }: { scan: HTMLImageElement; alt: string }) {
  const host = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    scan.className = 'scan-image'
    scan.alt = alt
    scan.draggable = false
    host.current!.append(scan)
    return () => scan.remove()
  }, [scan, alt])
  return <div ref={host} style={{ display: 'contents' }} />
}

function ScanPage({ entry, directory, preview, next, annotations, visible, highlight, marks, sizing, proofreading }: ScanProps & {
  highlight?: Polygon[]
  // 搜索在同一页的其余几处命中，比选区浅一层。
  marks?: Polygon[]
  proofreading: boolean
}) {
  const { data, image, onImage, scan } = annotations
  const [previewFailed, setPreviewFailed] = useState(scan === null)
  const caption = data?.content?.elements.flatMap(item => item.text ? [item.text] : []).join(' ')
  const alt = [`康熙字典第 ${entry.page} 頁${entry.preview ? '掃描預覽圖' : '原始掃描圖'}`, caption, data?.content?.note].filter(Boolean).join(' ')
  const progressive = scan === undefined || !!entry.preview || previewFailed
  if (!entry.image || (image === null && !entry.original)) {
    return <div className="scan-missing">{entry.image ? '原始掃描圖暫時無法載入' : '這一頁沒有原始掃描圖'}</div>
  }
  return (
    <div className="scan-paper" style={sizing.paper}>
      {scan ? <DecodedScan scan={scan} alt={alt} />
        : scan === null ? !image && <div className="scan-missing">原始掃描圖暫時無法載入</div>
        : <img className="scan-image" src={previewUrl(entry)} fetchPriority="high" alt={alt}
          onLoad={({ currentTarget }) => onImage({ width: currentTarget.naturalWidth, height: currentTarget.naturalHeight })}
          onError={() => { setPreviewFailed(true); onImage(null) }}
          style={previewFailed ? { visibility: 'hidden' } : undefined} draggable={false} />}
      {/* 首页试读只在放大、校对或预览图失败时取高清图，不预取下一页。 */}
      {progressive && (!preview || sizing.percent > 100 || proofreading || previewFailed) && <ProgressiveScan entry={entry} directory={directory}
        next={preview || scan !== undefined ? undefined : next}
        previewReady={!!image && !previewFailed} previewFailed={previewFailed}
        onFallback={(width, height) => onImage({ width, height, original: true })} />}
      {data && image && (
        <svg className="scan-overlay" viewBox={`0 0 ${data.width} ${data.height}`} aria-hidden="true">
          <Outlines data={data} visible={visible} />
          {/* 其余几处命中画在选区下面。 */}
          {marks && marks.length > 0 && (
            <g className="ocr-marks">
              {marks.map((points, i) => <polygon key={i} points={points.join(' ')} />)}
            </g>
          )}
          {highlight && highlight.length > 0 && (
            <g data-layer="ocr" className="ocr-highlight">
              {highlight.map((points, i) => <polygon key={i} points={points.join(' ')} />)}
            </g>
          )}
        </svg>
      )}
    </div>
  )
}
