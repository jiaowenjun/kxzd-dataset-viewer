import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import { rowOffsets, scrollForRow, virtualLayout } from '../src/search-virtual.ts'

test('the virtual window mounts the visible rows plus two rows of overscan', () => {
  const layout = virtualLayout(rowOffsets(100, new Map()), 0, 526)
  equal(layout.offsets.length, 101)
  equal(layout.total, 9400)
  equal(layout.start, 0)
  equal(layout.end, 8)
  equal(layout.offsets[1] - layout.offsets[0], 94)
})

test('scrolling to the middle keeps a small window around the viewport', () => {
  const layout = virtualLayout(rowOffsets(100, new Map()), 3000, 526)
  equal(layout.start, 29)
  equal(layout.end, 40)
  equal(layout.end - layout.start, 11)
  equal(layout.top, 2726)
  equal(layout.bottom, 5640)
})

test('measured row heights change offsets, scroll height, and the visible window', () => {
  const heights = new Map([[1, 50]])
  const layout = virtualLayout(rowOffsets(5, heights, 100), 120, 100, 1, 0)
  deepEqual(layout.offsets, [0, 100, 150, 250, 350, 450])
  equal(layout.total, 450)
  equal(layout.start, 0)
  equal(layout.end, 4)
  equal(layout.top, 0)
  equal(layout.bottom, 100)
})

test('scroll positions outside the list are clamped to its edges', () => {
  const beginning = virtualLayout(rowOffsets(100, new Map()), -500, 526)
  equal(beginning.start, 0)
  equal(beginning.end, 8)
  const end = virtualLayout(rowOffsets(100, new Map()), 999999, 526)
  equal(end.start, 92)
  equal(end.end, 100)
  equal(end.bottom, 0)
})

test('an unmeasured viewport still mounts enough rows for the first render', () => {
  const layout = virtualLayout(rowOffsets(100, new Map()), 0, 0)
  equal(layout.start, 0)
  equal(layout.end, 8)
})

test('a short viewport still mounts at least eight nearby rows', () => {
  const layout = virtualLayout(rowOffsets(100, new Map()), 0, 200, 2, 8)
  equal(layout.start, 0)
  equal(layout.end, 8)
  equal(layout.end - layout.start, 8)
})

test('scrolling reuses measured offsets and only crosses a window boundary when needed', () => {
  const offsets = rowOffsets(100, new Map([[0, 93], [1, 93.5]]))
  const first = virtualLayout(offsets, 0, 526)
  const nearby = virtualLayout(offsets, 5, 526)
  const later = virtualLayout(offsets, 800, 526)
  deepEqual(nearby, first)
  equal(later.offsets, first.offsets)
  equal(later.start, 6)
  equal(later.top, 562.5)
})

test('revealing a row scrolls only when needed and centers only for a restored row', () => {
  const layout = virtualLayout(rowOffsets(100, new Map()), 0, 526)
  equal(scrollForRow(layout, 3, 0, 526), 0)
  equal(scrollForRow(layout, 20, 0, 526), 1448)
  equal(scrollForRow(layout, 20, 0, 526, true), 1664)
  equal(scrollForRow(layout, 10, 1500, 526), 940)
  equal(scrollForRow(layout, 0, 100, 526), 0)
})
