import { ZoomIn, ZoomOut } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { ButtonGroup } from '@/components/ui/button-group'
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { ScanZoom } from './scan-zoom'
import { steppedZoom, type useScanZoom } from './use-scan-view'
import { useToolbarMenu } from './use-toolbar-menu'
import { useUiText } from './ui-locale'

// 适配方式互斥，单选项标明当前是哪一种；「按纸张缩放」即数值倍数 1。手动缩放后没有选中项。
const fitModes = [
  { value: 'frame', label: '按版框縮放' },
  { value: 'page', label: '按紙張縮放' },
  { value: 'actual', label: '實際尺寸' },
]
const toZoom = (value: string): ScanZoom => value === 'page' ? 1 : value as Exclude<ScanZoom, number>

// 缩放按钮组（shadcn 的 ButtonGroup + DropdownMenu）：缩小 / 当前比例 / 放大，比例段展开适配方式。
// 缩小、放大从当前比例跳到相邻档位；适配方式算出的比例落在档位之间时取相邻档。
// 点按比例本身弹出适配方式菜单（不再直接恢复 100%——菜单里「按纸张缩放」即 100%）。
export function ZoomControls({ sizing, open, onMenuOpenChange }: {
  sizing: ReturnType<typeof useScanZoom>
  // 开合归 dataset-app.tsx 的 openMenu：五个菜单互斥，开一个时其余的关掉。
  open: boolean
  onMenuOpenChange: (open: boolean) => void
}) {
  const { zoom, ratio, percent, changeZoom } = sizing
  const smaller = steppedZoom(ratio, -1)
  const larger = steppedZoom(ratio, 1)
  const fitMode = typeof zoom === 'number' ? (zoom === 1 ? 'page' : '') : zoom
  const menu = useToolbarMenu(open, onMenuOpenChange)
  const t = useUiText()
  return (
    <ButtonGroup className="zoom-group" aria-label={t('縮放')}>
      <Button type="button" variant="outline" size="icon-sm" aria-label={t('縮小')} title={t('縮小')} disabled={smaller === ratio}
        onClick={() => changeZoom(smaller)}>
        <ZoomOut className="size-4" />
      </Button>
      <DropdownMenu open={menu.open} onOpenChange={menu.onOpenChange}>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline" size="sm" className="zoom-percent"
            aria-label={t(`當前縮放 ${percent}%，點選選擇縮放方式`)} title={t('縮放方式')}>
            {percent}%
          </Button>
        </DropdownMenuTrigger>
        {/* 按钮组贴在视口底部的页码右侧，菜单向上展开。 */}
        <DropdownMenuContent key={menu.key} className="toolbar-menu" align="center" side="top" sideOffset={12} onCloseAutoFocus={menu.onCloseAutoFocus}>
          <DropdownMenuRadioGroup value={fitMode} onValueChange={value => changeZoom(toZoom(value))}>
            {fitModes.map(({ value, label }) => <DropdownMenuRadioItem key={value} value={value}>{t(label)}</DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button type="button" variant="outline" size="icon-sm" aria-label={t('放大')} title={t('放大')} disabled={larger === ratio}
        onClick={() => changeZoom(larger)}>
        <ZoomIn className="size-4" />
      </Button>
    </ButtonGroup>
  )
}
