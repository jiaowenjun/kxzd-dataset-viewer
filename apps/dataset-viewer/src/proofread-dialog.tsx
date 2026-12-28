import { PencilLine, X } from 'lucide-react'
import { useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { pageId, type PageDirectory } from './catalog'
import type { OcrRange } from './ocr-selection'
import type { ScanAnnotations } from './scan-annotations'
import { SelectionCrops } from './selection-crops'
import type { TocPlace } from './toc'
import { useSelectionHeadword } from './use-selection-headword'
import { useUiText } from './ui-locale'

async function saveCorrectionRecord(page: number, range: OcrRange, place: TocPlace & { headword?: string }, selectedText: string,
  markedCellIds: readonly string[], markedSpans: readonly (readonly [number, number])[]) {
  const response = await fetch(import.meta.env.BASE_URL + '__app/corrections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pageId: pageId(page), page,
      range: { start: range.start, end: range.end, direction: range.direction ?? 'none' },
      selectedText, markedCellIds, markedSpans,
      location: { volume: place.volume ?? '', radical: place.radical ?? '', headword: place.headword ?? '' },
    }),
  })
  if (!response.ok) throw new Error(`勘誤紀錄提交失敗（${response.status}）`)
}

type ProofreadProps = {
  scan: RefObject<HTMLElement | null>
  data: ScanAnnotations
  range: OcrRange
  missingCoordinates: boolean
  directory: PageDirectory
  place: TocPlace
  onClose: () => void
}

function markedTextSpans(data: ScanAnnotations, range: OcrRange, markedCellIds: ReadonlySet<string>) {
  if (!data.ocr) return []
  const spans: Array<[number, number]> = []
  for (const id of markedCellIds) {
    const cell = data.ocr.cells.get(id)
    if (!cell) continue
    const start = Math.max(cell.start, range.start) - range.start
    const end = Math.min(cell.end, range.end) - range.start
    if (start < end) spans.push([start, end])
  }
  return spans.sort((a, b) => a[0] - b[0])
}

export function ProofreadDialog({ scan, data, range, missingCoordinates, directory, place, onClose }: ProofreadProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const headword = useSelectionHeadword(data, range.start, directory)
  const location = { ...place, headword }
  const [marked, setMarked] = useState<ReadonlySet<string>>(() => new Set())
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submitError, setSubmitError] = useState<string>()
  const t = useUiText()
  const selectedText = data.ocr?.text.slice(range.start, range.end) ?? ''
  const canSubmit = !!selectedText && !submitting && !submitted

  const toggleMarked = (id: string) => setMarked(current => {
    const next = new Set(current)
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return next
  })

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit) return
    setSubmitting(true)
    setSubmitError(undefined)
    const spans = markedTextSpans(data, range, marked)
    void saveCorrectionRecord(data.page, range, location, selectedText, [...marked], spans).then(() => {
      setSubmitted(true)
    }).catch(error => {
      const message = error instanceof Error ? error.message : String(error)
      setSubmitError(message || '勘誤紀錄提交失敗')
    }).finally(() => {
      setSubmitting(false)
    })
  }

  useLayoutEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal()
  }, [])

  return (
    <dialog ref={dialog} className="proof-dialog" role="dialog" aria-label={t('勘誤')}
      onClose={onClose} onClick={event => {
        event.stopPropagation()
        if (event.target === event.currentTarget) event.currentTarget.close()
      }}>
      <div className="proof-panel">
        <header>
          <PencilLine aria-hidden="true" size={17} />
          <h2>{t('勘誤')}</h2>
          <span>{t(`第 ${data.page} 頁`)}</span>
          <button type="button" aria-label={t('關閉勘誤')} onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <div className="proof-body">
          <SelectionCrops pageId={pageId(data.page)} range={range} reader={{ data, scan, location }}
            markedCellIds={marked} onToggleMark={toggleMarked} />
          <form className="proof-controls" onSubmit={submit}>
            {submitError && <p className="proof-submit-error" role="alert">{t(submitError)}</p>}
            <div className="proof-actions">
              <button type="button" onClick={() => dialog.current?.close()}>{t('取消')}</button>
              <button type="submit" disabled={!canSubmit}>{t(submitting ? '提交中…' : submitted ? '已提交' : '提交')}</button>
            </div>
          </form>
        </div>
        {missingCoordinates && <p>{t('部分字格缺少原圖坐標')}</p>}
      </div>
    </dialog>
  )
}
