import { ArrowLeft, Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ViewerMode } from './preview-bridge'

export function ReaderNavigation({ mode, pageNo }: { mode: ViewerMode; pageNo: number }) {
  if (mode === 'preview') {
    return (
      <Button asChild variant="ghost" size="icon">
        <a href={`?page=${pageNo}`} target="_top" aria-label="打開當前頁閱讀" title="打開當前頁閱讀">
          <Maximize2 size={22} />
        </a>
      </Button>
    )
  }

  return (
    <Button type="button" variant="ghost" size="icon" onClick={() => window.location.assign('./')}
      aria-label="返回首頁" title="返回首頁">
      <ArrowLeft size={22} />
    </Button>
  )
}
