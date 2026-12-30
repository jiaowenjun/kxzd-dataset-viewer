// 搜索诊断：记录“输入 → 搜索计算 → React 提交 → 下一帧绘制”的时间线。
// 浏览器里以 [kxzd-search] 输出到控制台；桌面端同时 POST 给本机服务，写入应用配置目录。
// 只在桌面端或显式加 ?searchdiag=1 时启用，正常 Web 阅读不产生这些日志。

export type SearchDiagnosticRecord = {
  seq: number
  session: string
  event: string
  at: number
  wallTime: string
  [key: string]: unknown
}

type Details = Record<string, unknown>

export interface SearchIndexSourceTrace {
  readonly source: 'reader' | 'static'
  readonly totalMs: number
  readonly readMs?: number
  readonly buildMs: number
  readonly rows?: number
  readonly docs: number
  readonly pages: number
  readonly textLength: number
}

export interface SearchDiagnosticDeps {
  enabled: () => boolean
  now: () => number
  wallNow: () => number
  session: string
  write?: (record: SearchDiagnosticRecord) => void
  transport?: (batch: SearchDiagnosticRecord[]) => void
  schedule?: (flush: () => void) => void
}

export type LongTaskEntry = { startTime: number; duration: number; name: string }
type LongTaskList = { getEntries(): readonly LongTaskEntry[] }
export interface LongTaskObserverLike {
  observe(options: PerformanceObserverInit): void
  disconnect(): void
}
export interface LongTaskObserverConstructor {
  supportedEntryTypes?: readonly string[]
  new (callback: (list: LongTaskList) => void): LongTaskObserverLike
}

const round = (value: number) => Number(value.toFixed(2))
const compact = (value: string) => value.replace(/\s+/gu, '')
const errorText = (error: unknown) => error instanceof Error ? `${error.name}: ${error.message}` : String(error)
export const SEARCH_SCROLL_SLOW_FRAME_MS = 25
export const SEARCH_SCROLL_DROPPED_FRAME_MS = 33.4
export const SEARCH_SCROLL_GAP_MS = 100

export function createSearchDiagnostics(deps: SearchDiagnosticDeps) {
  const schedule = deps.schedule ?? ((flush: () => void) => { setTimeout(flush, 50) })
  let sequence = 0
  let queue: SearchDiagnosticRecord[] = []
  let scheduled = false
  let querySequence = 0
  let active: { id: number; query: string; needle: string; startedAt: number } | undefined
  let loadSequence = 0
  let activeLoad: { id: number; source: string; startedAt: number } | undefined
  let computeSequence: number | undefined
  let stages = new Set<string>()
  let committedAt: number | undefined
  let scrollSequence = 0
  let activeScroll: {
    id: number
    startedAt: number
    frames: number[]
    slowFrames: number
    windowChanges: number
    slowFrameDetails: Details[]
    gaps: Details[]
  } | undefined

  const emit = (event: string, data: Details = {}) => {
    if (!deps.enabled()) return
    const record: SearchDiagnosticRecord = {
      ...data,
      seq: ++sequence,
      session: deps.session,
      event,
      at: round(deps.now()),
      wallTime: new Date(deps.wallNow()).toISOString(),
    }
    try { deps.write?.(record) } catch { /* 日志不能影响搜索 */ }
    queue.push(record)
    if (scheduled) return
    scheduled = true
    try {
      schedule(() => {
        scheduled = false
        if (!queue.length) return
        const batch = queue
        queue = []
        try { deps.transport?.(batch) } catch { /* 网络或接收端故障不影响阅读 */ }
      })
    } catch {
      scheduled = false
    }
  }

  const currentQuery = (needle: string) => active?.needle === needle ? active : undefined
  const firstStage = (computeId: number, stage: string) => {
    if (computeSequence !== computeId) {
      computeSequence = computeId
      stages = new Set()
      committedAt = undefined
    }
    if (stages.has(stage)) return false
    stages.add(stage)
    return true
  }

  return {
    session(meta: Details = {}) {
      emit('session', meta)
    },
    input(value: string, details: Details = {}) {
      const id = ++querySequence
      active = { id, query: value, needle: compact(value), startedAt: deps.now() }
      emit('query-input', {
        ...details,
        queryId: id,
        query: value,
        needle: active.needle,
        valueLength: value.length,
      })
    },
    key(details: Details = {}) {
      emit('keydown', { queryId: active?.id, query: active?.query, ...details })
    },
    composition(phase: 'start' | 'update' | 'end', details: Details = {}) {
      emit(`composition-${phase}`, { queryId: active?.id, query: active?.query, ...details })
    },
    indexStarted(source: string) {
      activeLoad = { id: ++loadSequence, source, startedAt: deps.now() }
      emit('index-load-start', { loadId: activeLoad.id, source })
    },
    indexReady(timing: SearchIndexSourceTrace, details: Details = {}) {
      const id = activeLoad?.id ?? ++loadSequence
      const startedAt = activeLoad?.startedAt
      emit('index-load-ready', {
        ...timing,
        ...details,
        loadId: id,
        wallMs: startedAt === undefined ? undefined : round(deps.now() - startedAt),
      })
      activeLoad = undefined
    },
    indexFailed(source: string, error: unknown) {
      const id = activeLoad?.id ?? ++loadSequence
      emit('index-load-error', {
        loadId: id,
        source,
        error: errorText(error),
        wallMs: activeLoad ? round(deps.now() - activeLoad.startedAt) : undefined,
      })
      activeLoad = undefined
    },
    searchComputed(needle: string, computeId: number, details: Details = {}) {
      if (!firstStage(computeId, 'compute')) return
      const query = currentQuery(needle)
      emit('search-compute', {
        ...details,
        queryId: query?.id,
        computeId,
        query: needle,
        sinceInputMs: query ? round(deps.now() - query.startedAt) : undefined,
      })
    },
    resultsCommit(needle: string, computeId: number, details: Details = {}) {
      if (!firstStage(computeId, 'commit')) return
      const query = currentQuery(needle)
      const at = deps.now()
      committedAt = at
      emit('results-commit', {
        ...details,
        queryId: query?.id,
        computeId,
        query: needle,
        sinceInputMs: query ? round(at - query.startedAt) : undefined,
      })
    },
    resultsPaint(needle: string, computeId: number, details: Details = {}) {
      if (!firstStage(computeId, 'paint')) return
      const query = currentQuery(needle)
      const at = deps.now()
      emit('results-paint', {
        ...details,
        queryId: query?.id,
        computeId,
        query: needle,
        sinceInputMs: query ? round(at - query.startedAt) : undefined,
        sinceCommitMs: committedAt === undefined ? undefined : round(at - committedAt),
      })
    },
    longTask(entry: LongTaskEntry) {
      emit('long-task', {
        ...entry,
        queryId: active?.id,
        query: active?.query,
      })
    },
    scrollStarted(details: Details = {}) {
      if (!deps.enabled()) return 0
      const id = ++scrollSequence
      activeScroll = {
        id, startedAt: deps.now(), frames: [], slowFrames: 0, windowChanges: 0,
        slowFrameDetails: [], gaps: [],
      }
      emit('scroll-start', { ...details, scrollId: id, queryId: active?.id, query: active?.query })
      return id
    },
    scrollFrame(details: Details = {}) {
      if (!activeScroll) return
      const raw = Number(details.frameMs)
      if (!Number.isFinite(raw)) return
      const frameMs = round(Math.max(0, raw))
      activeScroll.frames.push(frameMs)
      const detail = {
        ...details,
        frameIndex: activeScroll.frames.length - 1,
        frameMs,
        sinceStartMs: round(deps.now() - activeScroll.startedAt),
      }
      if (frameMs >= SEARCH_SCROLL_SLOW_FRAME_MS) {
        activeScroll.slowFrames++
        activeScroll.slowFrameDetails.push(detail)
      }
      if (frameMs >= SEARCH_SCROLL_GAP_MS) {
        activeScroll.gaps.push({ ...detail, gapMs: frameMs, source: 'raf-frame' })
      }
    },
    scrollGap(details: Details = {}) {
      if (!activeScroll) return
      activeScroll.gaps.push({ ...details })
    },
    scrollEnded(details: Details = {}) {
      if (!activeScroll) return
      const scroll = activeScroll
      activeScroll = undefined
      const frames = scroll.frames
      const sorted = [...frames].sort((a, b) => a - b)
      const average = frames.length ? frames.reduce((sum, value) => sum + value, 0) / frames.length : 0
      const percentile = (ratio: number) => sorted.length
        ? sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * ratio) - 1)]
        : 0
      for (const gap of scroll.gaps) {
        emit('scroll-gap', {
          ...gap,
          queryId: active?.id,
          query: active?.query,
          scrollId: scroll.id,
        })
      }
      emit('scroll-end', {
        ...details,
        queryId: active?.id,
        query: active?.query,
        scrollId: scroll.id,
        durationMs: round(deps.now() - scroll.startedAt),
        frames: frames.length,
        frameTimesMs: frames,
        slowFrames: scroll.slowFrames,
        droppedFrames: frames.filter(value => value > SEARCH_SCROLL_DROPPED_FRAME_MS).length,
        averageFrameMs: round(average),
        p95FrameMs: round(percentile(.95)),
        maxFrameMs: round(sorted.at(-1) ?? 0),
        windowChanges: scroll.windowChanges,
        slowThresholdMs: SEARCH_SCROLL_SLOW_FRAME_MS,
        slowFrameDetails: scroll.slowFrameDetails,
        scrollGaps: scroll.gaps.length,
      })
    },
    windowChanged(details: Details = {}) {
      if (activeScroll) activeScroll.windowChanges++
      emit('virtual-window-change', {
        ...details,
        queryId: active?.id,
        query: active?.query,
        scrollId: activeScroll?.id,
      })
    },
    rowsMeasured(details: Details = {}) {
      emit('row-measure', {
        ...details,
        queryId: active?.id,
        query: active?.query,
        scrollId: activeScroll?.id,
      })
    },
  }
}

export function searchDiagnosticsRequested(desktop: boolean, search: string) {
  return desktop || new URLSearchParams(search).has('searchdiag')
}

export function summarizeReaderResources(entries: readonly {
  name: string
  startTime: number
  duration: number
  transferSize?: number
}[]) {
  const marker = '/__app/reader/'
  return entries.flatMap(entry => {
    const at = entry.name.indexOf(marker)
    if (at < 0) return []
    const raw = entry.name.slice(at + marker.length).split('?')[0]
    let name = raw
    try { name = decodeURIComponent(raw) } catch { /* 保留原始路径 */ }
    return [{
      name,
      startMs: round(entry.startTime),
      durationMs: round(entry.duration),
      transferBytes: entry.transferSize,
    }]
  })
}

export function observeLongTasks(
  report: (entry: LongTaskEntry) => void,
  Observer: LongTaskObserverConstructor | undefined =
    globalThis.PerformanceObserver as unknown as LongTaskObserverConstructor | undefined,
) {
  if (!Observer?.supportedEntryTypes?.includes('longtask')) return () => {}
  try {
    const observer = new Observer(list => {
      for (const entry of list.getEntries()) {
        report({ startTime: entry.startTime, duration: entry.duration, name: entry.name })
      }
    })
    observer.observe({ type: 'longtask', buffered: true })
    return () => observer.disconnect()
  } catch {
    return () => {}
  }
}

function newSession() {
  try { return crypto.randomUUID() } catch { return `${Date.now()}-${Math.random().toString(36).slice(2)}` }
}

const diagnosticsRequested = () => {
  if (typeof window === 'undefined') return false
  const desktop = (window as Window & { __KXZD_DESKTOP__?: boolean }).__KXZD_DESKTOP__ === true
  return searchDiagnosticsRequested(desktop, window.location.search)
}

export const searchDiagnostics = createSearchDiagnostics({
  enabled: diagnosticsRequested,
  now: () => performance.now(),
  wallNow: () => Date.now(),
  session: newSession(),
  write: record => {
    if (typeof console !== 'undefined') console.info('[kxzd-search]', record)
  },
  transport: batch => {
    if (typeof window === 'undefined') return
    const desktop = (window as Window & { __KXZD_DESKTOP__?: boolean }).__KXZD_DESKTOP__ === true
    if (!desktop) return
    void fetch('__app/diagnostics', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-kxzd-app': '1' },
      body: JSON.stringify(batch),
      keepalive: true,
    }).catch(() => { /* 本机诊断服务不可用时保留控制台日志即可 */ })
  },
})

export function startSearchDiagnostics() {
  if (typeof window === 'undefined' || !diagnosticsRequested()) return false
  const desktop = (window as Window & { __KXZD_DESKTOP__?: boolean }).__KXZD_DESKTOP__ === true
  const params = new URLSearchParams(window.location.search)
  searchDiagnostics.session({
    desktop,
    debug: params.has('searchdiag'),
    page: params.get('page'),
    viewport: [window.innerWidth, window.innerHeight],
    dpr: window.devicePixelRatio,
    language: navigator.language,
    userAgent: navigator.userAgent,
    fontsStatus: typeof document !== 'undefined' ? document.fonts?.status : undefined,
  })
  observeLongTasks(entry => searchDiagnostics.longTask(entry))
  return true
}
