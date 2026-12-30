import { equal, ok, deepEqual } from 'node:assert/strict'
import { test } from 'node:test'
import {
  createSearchDiagnostics,
  observeLongTasks,
  searchDiagnosticsRequested,
  summarizeReaderResources,
  type SearchDiagnosticRecord,
} from '../src/search-diagnostics.ts'

function harness() {
  let time = 100
  const written: SearchDiagnosticRecord[] = []
  const batches: SearchDiagnosticRecord[][] = []
  const tasks: Array<() => void> = []
  const diagnostics = createSearchDiagnostics({
    enabled: () => true,
    now: () => time,
    wallNow: () => 1_700_000_000_000 + time,
    session: 'test-session',
    write: record => written.push(record),
    transport: batch => batches.push(batch),
    schedule: task => tasks.push(task),
  })
  return {
    diagnostics, written, batches, tasks,
    advance(ms: number) { time += ms },
  }
}

test('query diagnostics correlate input, computation, commit and paint into one batch', () => {
  const h = harness()
  h.diagnostics.input(' 韻 ', { inputType: 'insertText', composing: false })
  h.advance(4)
  h.diagnostics.searchComputed('韻', 1, { computeMs: 2, totalPages: 6507, shownPages: 100 })
  h.advance(3)
  h.diagnostics.resultsCommit('韻', 1, { domRows: 100 })
  h.advance(8)
  h.diagnostics.resultsPaint('韻', 1, { domRows: 100 })

  equal(h.written.length, 4)
  deepEqual(h.written.map(item => item.event), ['query-input', 'search-compute', 'results-commit', 'results-paint'])
  equal(h.written[0].queryId, 1)
  equal(h.written[0].needle, '韻')
  equal(h.written[1].queryId, 1)
  equal(h.written[1].computeId, 1)
  equal(h.written[1].computeMs, 2)
  equal(h.written[2].queryId, 1)
  equal(h.written[2].sinceInputMs, 7)
  equal(h.written[3].sinceCommitMs, 8)
  equal(h.written[0].session, 'test-session')
  equal(h.written[0].wallTime, new Date(1_700_000_000_100).toISOString())

  // React may repeat layout effects; the same computation must not be counted twice.
  h.diagnostics.searchComputed('韻', 1, { computeMs: 2 })
  h.diagnostics.resultsCommit('韻', 1, { domRows: 100 })
  h.diagnostics.resultsPaint('韻', 1, { domRows: 100 })
  equal(h.written.length, 4)

  equal(h.tasks.length, 1)
  h.tasks.shift()!()
  deepEqual(h.batches, [h.written])
})

test('a new input gets a new query id and a new computation is reported again', () => {
  const h = harness()
  h.diagnostics.input('韻')
  h.diagnostics.searchComputed('韻', 1, { computeMs: 2 })
  h.diagnostics.resultsCommit('韻', 1, { domRows: 100 })
  h.diagnostics.input('一')
  h.diagnostics.searchComputed('一', 2, { computeMs: 1 })
  h.diagnostics.resultsCommit('一', 2, { domRows: 100 })
  deepEqual(h.written.map(item => [item.event, item.queryId, item.computeId]), [
    ['query-input', 1, undefined],
    ['search-compute', 1, 1],
    ['results-commit', 1, 1],
    ['query-input', 2, undefined],
    ['search-compute', 2, 2],
    ['results-commit', 2, 2],
  ])
})

test('index loading and long tasks are recorded with their own identity', () => {
  const h = harness()
  h.diagnostics.indexStarted('reader')
  h.advance(40)
  h.diagnostics.indexReady({
    source: 'reader', totalMs: 39, readMs: 30, buildMs: 9,
    rows: 6824, docs: 6774, pages: 6774, textLength: 2_326_508,
  }, { resources: [{ name: '子集', durationMs: 12 }] })
  h.diagnostics.indexStarted('static')
  h.diagnostics.indexFailed('static', new Error('boom'))
  h.diagnostics.input('韻')
  h.diagnostics.longTask({ startTime: 200, duration: 180, name: 'self' })
  deepEqual(h.written.map(item => item.event), [
    'index-load-start', 'index-load-ready', 'index-load-start', 'index-load-error', 'query-input', 'long-task',
  ])
  equal(h.written[1].loadId, 1)
  equal(h.written[1].readMs, 30)
  equal(h.written[1].resources[0].name, '子集')
  equal(h.written[3].error, 'Error: boom')
  equal(h.written[5].queryId, 1)
})

test('a scroll gesture buffers slow frames and writes them only in the final summary', () => {
  const h = harness()
  h.diagnostics.input('韻')
  h.diagnostics.scrollStarted({ scrollTop: 0, windowStart: 0, windowEnd: 8, domRows: 8 })
  h.advance(16)
  h.diagnostics.scrollFrame({ frameMs: 12, scrollTop: 10, windowStart: 0, windowEnd: 8, domRows: 8 })
  h.advance(40)
  h.diagnostics.scrollFrame({ frameMs: 40, scrollTop: 200, windowStart: 1, windowEnd: 10, domRows: 9 })
  h.diagnostics.windowChanged({ fromStart: 0, fromEnd: 8, windowStart: 1, windowEnd: 10, domRows: 9 })
  h.advance(18)
  h.diagnostics.scrollFrame({ frameMs: 18, scrollTop: 220, windowStart: 1, windowEnd: 10, domRows: 9 })
  h.advance(20)
  h.diagnostics.scrollEnded({ scrollTop: 220 })

  deepEqual(h.written.map(item => item.event), [
    'query-input', 'scroll-start', 'virtual-window-change', 'scroll-end',
  ])
  equal(h.written[1].scrollId, 1)
  equal(h.written[1].queryId, 1)
  equal(h.written[2].scrollId, 1)
  equal(h.written[2].windowChanges, undefined)
  const summary = h.written[3]
  equal(summary.frames, 3)
  equal(summary.slowFrames, 1)
  equal(summary.droppedFrames, 1)
  equal(summary.maxFrameMs, 40)
  equal(summary.averageFrameMs, 23.33)
  equal(summary.p95FrameMs, 40)
  equal(summary.windowChanges, 1)
  deepEqual(summary.frameTimesMs, [12, 40, 18])
  deepEqual(summary.slowFrameDetails, [{
    frameIndex: 1, frameMs: 40, sinceStartMs: 56, scrollTop: 200,
    windowStart: 1, windowEnd: 10, domRows: 9,
  }])
})

test('an idle gap is reported as scroll-gap and counted in the scroll summary', () => {
  const h = harness()
  h.diagnostics.scrollStarted({ scrollTop: 0 })
  h.advance(20)
  h.diagnostics.scrollGap({
    gapMs: 1454, framesObserved: 1, sinceStartMs: 1454,
    scrollTop: 806, windowStart: 6, windowEnd: 17, domRows: 11,
  })
  h.diagnostics.scrollEnded({ scrollTop: 806 })
  deepEqual(h.written.map(item => item.event), ['scroll-start', 'scroll-gap', 'scroll-end'])
  equal(h.written[1].scrollId, 1)
  equal(h.written[1].gapMs, 1454)
  equal(h.written[1].framesObserved, 1)
  equal(h.written[1].windowStart, 6)
  equal(h.written[2].scrollGaps, 1)
})

test('a second scroll gesture gets a new id and row measurements are recorded separately', () => {
  const h = harness()
  h.diagnostics.scrollStarted({})
  h.advance(10)
  h.diagnostics.scrollFrame({ frameMs: 10 })
  h.diagnostics.scrollEnded({})
  h.diagnostics.scrollStarted({})
  h.diagnostics.scrollEnded({})
  h.diagnostics.rowsMeasured({
    measureMs: 74, rows: 8, changed: 3, windowStart: 8, windowEnd: 16,
  })
  equal(h.written[0].scrollId, 1)
  equal(h.written[2].scrollId, 2)
  const measured = h.written.at(-1)!
  equal(measured.event, 'row-measure')
  equal(measured.measureMs, 74)
  equal(measured.rows, 8)
  equal(measured.changed, 3)
  equal(measured.windowStart, 8)
})

test('reader resource timings keep only reader reads and decoded collection names', () => {
  const entries = [
    { name: 'http://127.0.0.1:39312/__app/reader/%E5%AD%90%E9%9B%86', startTime: 12.345, duration: 4.567, transferSize: 446480 },
    { name: 'http://127.0.0.1:39312/data/%E5%AD%90%E9%9B%86/manifest.json', startTime: 20, duration: 2, transferSize: 100 },
  ]
  deepEqual(summarizeReaderResources(entries), [
    { name: '子集', startMs: 12.35, durationMs: 4.57, transferBytes: 446480 },
  ])
})

test('the long-task observer reports durations when supported and is a no-op otherwise', () => {
  const reports: Array<{ startTime: number; duration: number; name: string }> = []
  let observed: unknown
  class FakeObserver {
    static supportedEntryTypes = ['longtask']
    static last: FakeObserver | undefined
    callback: (list: { getEntries(): Array<{ startTime: number; duration: number; name: string }> }) => void
    constructor(callback: (list: { getEntries(): Array<{ startTime: number; duration: number; name: string }> }) => void) {
      this.callback = callback
    }
    observe(options: unknown) { observed = options; FakeObserver.last = this }
    disconnect() {}
    fire() { this.callback({ getEntries: () => [{ startTime: 120, duration: 75, name: 'self' }] }) }
  }
  const stop = observeLongTasks(entry => reports.push(entry), FakeObserver as never)
  ok(observed)
  FakeObserver.last!.fire()
  deepEqual(reports, [{ startTime: 120, duration: 75, name: 'self' }])
  stop()
  class Unsupported { static supportedEntryTypes: string[] = [] }
  let called = false
  observeLongTasks(() => { called = true }, Unsupported as never)
  equal(called, false)
})

test('diagnostics are enabled for desktop pages and explicit Web debugging', () => {
  equal(searchDiagnosticsRequested(true, ''), true)
  equal(searchDiagnosticsRequested(false, '?page=312'), false)
  equal(searchDiagnosticsRequested(false, '?page=312&searchdiag=1'), true)
})
