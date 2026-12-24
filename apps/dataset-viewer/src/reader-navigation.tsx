import { ArrowLeft, Maximize2 } from 'lucide-react'
import { Button } from '@/components/ui/button'
import type { ViewerMode } from './preview-bridge'

export function ReaderNavigation({ mode, pageNo }: { mode: ViewerMode; pageNo: number }) {
  if (mode === 'preview') {
    return (
      <Button asChild variant="ghost" size="icon">
        <a href={`?page=${pageNo}`} target="_top" aria-label="打开当前页阅读" title="打开当前页阅读">
          <Maximize2 size={22} />
        </a>
      </Button>
    )
  }

  return (
    <Button type="button" variant="ghost" size="icon" onClick={() => window.location.assign('./')}
      aria-label="返回首页" title="返回首页">
      <ArrowLeft size={22} />
    </Button>
  )
}
