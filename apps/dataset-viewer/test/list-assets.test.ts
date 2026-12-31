import { deepEqual, equal, ok, throws } from 'node:assert/strict'
import { test } from 'node:test'
import { detailCharacters, selectionCrop } from '../scripts/viewer/list-assets.ts'
import { detailFontName, scanCropName, hasListAssets } from '../src/list-assets.ts'
import { resolvePuaContext } from '../src/pua-context.ts'
import { puaIndex } from '../src/pua-data.ts'
import { annotations } from './examples.ts'

test('list assets remain opt-in and rectangles have immutable URLs tied to the exact scan', () => {
  equal(hasListAssets(), false)
  const box = { x: 1, y: 2, width: 3, height: 4 }
  const digest = 'a'.repeat(64)
  equal(scanCropName(digest, box), digest + '-1-2-3-4.webp')
  throws(() => scanCropName('../scan', box))
  for (const width of [-1, 0, 0.2, NaN]) throws(() => scanCropName(digest, { ...box, width }))
})

test('detail files cannot escape the Web asset directory', () => {
  equal(detailFontName('p0348-b5-l1-run-0-g10'), 'detail-p0348-b5-l1-run-0-g10.json')
  for (const id of ['../fonts', 'a?b', '', 'id#fragment', 'a/b', 'a'.repeat(161)]) equal(detailFontName(id), undefined)
})

test('detail fonts include both versions of a correction and keep the old glyph in small type', () => {
  const data = annotations(348)
  const original = '乑係㐺字重文乑㐺衆'
  const current = '乑係\ue706字重文乑\ue706\ue7b3'
  const start = data.ocr!.text.indexOf(current)
  const chars = detailCharacters(data, { start, end: start + current.length }, original)!
  equal(chars.large, '')
  equal(chars.small, current + original)
})

test('the first PUA and correction on page 348 share a scan but require distinct full-size crops', () => {
  const data = annotations(348)
  const item = puaIndex.records.find(r => r.glyph_id === 'p0348-b5-l1-run-0-g10')!
  const { range, expectedText } = resolvePuaContext(item, data)
  const crop = selectionCrop(data, range, expectedText)!
  deepEqual([crop.x, crop.y, crop.width, crop.height], [466, 1331, 96, 645])
  const text = '乑係\ue706字重文乑\ue706\ue7b3'
  const start = data.ocr!.text.indexOf(text)
  const beforeAfter = selectionCrop(data, { start, end: start + text.length }, text)!
  deepEqual([beforeAfter.x, beforeAfter.y, beforeAfter.width, beforeAfter.height], [466, 1423, 96, 829])
  equal(selectionCrop(data, range, '已变更'), undefined)
  equal(selectionCrop(data, { start: -1, end: 0 }, ''), undefined)
})

test('every published PUA selection has valid scan bounds, including multi-column contexts', () => {
  let wide = false
  let background = false
  const files = new Set<string>()
  for (const item of puaIndex.records) {
    const data = annotations(item.page)
    const { range, expectedText } = resolvePuaContext(item, data)
    const crop = selectionCrop(data, range, expectedText)
    ok(crop, item.glyph_id)
    const file = detailFontName(item.glyph_id)
    ok(file && !files.has(file))
    files.add(file)
    const chars = detailCharacters(data, range)!
    ok(chars[item.font].includes(item.character), item.glyph_id)
    for (const ch of expectedText.replace(/\s/g, '')) ok((chars.large + chars.small).includes(ch))
    if ([...(chars.large + chars.small).replace(/\s/g, '')].length > 7) background = true
    ok(crop.x + crop.width <= data.width && crop.y + crop.height <= data.height)
    if (crop.width > data.width / 10) wide = true
  }
  ok(wide && background)
})
