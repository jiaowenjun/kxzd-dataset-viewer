import { PencilLine, X } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { pageId, type PageDirectory, type PageEntry } from './catalog'
import { projectSelection, type OcrRange } from './ocr-selection'
import type { ScanAnnotations } from './scan-annotations'
import { SelectionCrops } from './selection-crops'
import type { TocPlace } from './toc'
import { useSelectionHeadword } from './use-selection-headword'
import { useUiText } from './ui-locale'
import { correctionSegment, correctionSelection } from './correction-selection'
import { loadAnnotations } from './load-annotations'
import { partRange, wholeMatch, type SearchPart } from './search'
import { usePageFonts } from './use-page-directory'

async function saveCorrectionRecord(selection: ReturnType<typeof correctionSelection>, place: TocPlace & { headword?: string }) {
  const response = await fetch(import.meta.env.BASE_URL + '__app/corrections', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      ...selection,
      location: { volume: place.volume ?? '', radical: place.radical ?? '', headword: place.headword ?? '' },
    }),
  })
  if (!response.ok) throw new Error(`勘誤紀錄提交失敗（${response.status}）`)
}

type ProofreadProps = {
  scan: RefObject<HTMLElement | null>
  data: ScanAnnotations
  range: OcrRange
  parts?: SearchPart[]
  missingCoordinates: boolean
  directory: PageDirectory
  place: TocPlace
  onClose: () => void
}

type ProofPage = Pick<ProofreadProps, 'data' | 'range'> & { scan: ProofreadProps['scan'] | string; entry?: PageEntry }

function PageCrops({ page, location, marked, toggle }: {
  page: ProofPage; location: TocPlace; marked?: ReadonlySet<string>; toggle: (id: string) => void
}) {
  usePageFonts(page.entry)
  return <SelectionCrops pageId={pageId(page.data.page)} range={page.range}
    reader={{ data: page.data, scan: page.scan, location }} markedCellIds={marked} onToggleMark={toggle} />
}

export function ProofreadDialog({ scan, data, range, parts, missingCoordinates, directory, place, onClose }: ProofreadProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [loaded, setLoaded] = useState<ProofPage[]>()
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!parts) return
    const controller = new AbortController()
    const { signal } = controller
    void Promise.all(parts.map(async ({ page }): Promise<ProofPage> => {
      if (page === data.page) return { data, range, scan }
      const entry = await directory.lookup(page)
      const source = entry.original ?? entry.image
      const { data: other } = await loadAnnotations(entry, path => import.meta.env.BASE_URL + path, signal)
      const span = other?.ocr && partRange(other.ocr.text, parts, page)
      if (!source || !other?.layout || other.page !== page || !span || !other.ocr ||
        !projectSelection(other.ocr, span).polygons.length) throw new Error(`無法核對第 ${page} 頁選區`)
      return { data: other, range: span, scan: import.meta.env.BASE_URL + source, entry }
    })).then(result => { if (!signal.aborted) setLoaded(result) })
      .catch(reason => { if (!signal.aborted) setError(String(reason)) })
    return () => controller.abort()
  }, [parts, data, range, scan, directory])
  const pages = parts ? loaded : [{ data, range, scan }]
  const headword = useSelectionHeadword(pages?.[0].data, pages?.[0].range.start ?? 0, directory)
  const location = { ...place, headword }
  const [marked, setMarked] = useState(new Map<number, ReadonlySet<string>>())
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submitError, setSubmitError] = useState<string>()
  const t = useUiText()
  const canSubmit = pages?.length && !submitting && !submitted

  const toggleMarked = (page: number, id: string) => setMarked(current => {
    const next = new Set(current.get(page))
    if (next.has(id)) next.delete(id)
    else next.add(id)
    return new Map(current).set(page, next)
  })

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!canSubmit || !pages) return
    setSubmitting(true)
    setSubmitError(undefined)
    const selection = correctionSelection(pages.map(p =>
      correctionSegment(p.data, p.range, marked.get(p.data.page) ?? new Set())))
    void saveCorrectionRecord(selection, location).then(() => {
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
          <span>{t(`第 ${parts ? parts[0].page + "–" + parts.at(-1)!.page : data.page} 頁`)}</span>
          <button type="button" aria-label={t('關閉勘誤')} onClick={() => dialog.current?.close()}><X size={18} /></button>
        </header>
        <div className="proof-body">
          {parts && <p className="proof-whole">{wholeMatch(parts)}</p>}
          {error ? <p role="alert">{t(error)}</p> : !pages ? <p role="status">{t('正在載入對照圖…')}</p> :
            pages.map(page => <div key={page.data.page} className={parts && 'proof-segment'}>
              {parts && <p>{t(`第 ${page.data.page} 頁`)}</p>}
              <PageCrops page={page} location={location} marked={marked.get(page.data.page)}
                toggle={id => toggleMarked(page.data.page, id)} />
            </div>)}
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
