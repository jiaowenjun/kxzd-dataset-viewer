import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import { DEFAULT_OUTLINE, drawnLayers, readOutline } from '../src/use-outline-layers.ts'

// 默认只勾「大字」和「行内格式」一组；版框组（内框线、大小字行）与「小字」默认不勾。
const defaults = { largeGlyph: true, bookTitle: true, circledGlyph: true, seam: true, accessory: true }

test('outline checks start with the large glyph and the title boxes and leave the frame group and small glyphs unchecked', () => {
  deepEqual(DEFAULT_OUTLINE, defaults)
})

test('stored outline checks are read back as they were, including none at all', () => {
  const stored = { ...defaults, frame: true, smallGlyph: false }
  deepEqual(readOutline(JSON.stringify(stored)), stored)
  // 全部取消勾选也是一份配置，不能回到默认。
  deepEqual(readOutline('{}'), {})
})

test('missing or corrupt stored checks fall back to the default', () => {
  deepEqual(readOutline(null), defaults)
  // 不是对象或解析不了的，都当没存过。
  for (const stored of ['', 'nonsense', 'null', 'true', '[true]', '"largeGlyph"']) deepEqual(readOutline(stored), defaults, stored)
})

test('stored layers whose value is not a boolean are dropped', () => {
  deepEqual(readOutline('{"largeGlyph":true,"smallGlyph":"yes","bookTitle":1}'), { largeGlyph: true })
})

test('hiding the outlines draws no layer and leaves the checks untouched', () => {
  const enabled = { ...defaults, frame: true }
  deepEqual(drawnLayers(enabled, false), {})
  deepEqual(enabled, { ...defaults, frame: true })
  equal(drawnLayers(enabled, true), enabled)
})

test('hovering a row previews only its layers, checked or not, shown or not', () => {
  const enabled = { ...defaults, frame: true }
  // 勾没勾都预览：没勾的「大字行」照画，勾着的另外几层暂时不画。
  deepEqual(drawnLayers(enabled, true, ['body']), { body: true })
  // 线框隐藏着也能预览。
  deepEqual(drawnLayers(enabled, false, ['body']), { body: true })
  // 组名一行预览整组。
  deepEqual(drawnLayers(enabled, false, ['largeGlyph', 'smallGlyph']), { largeGlyph: true, smallGlyph: true })
  // 预览只管画什么，不动勾选；移开（没有预览）回到原样。
  deepEqual(enabled, { ...defaults, frame: true })
  equal(drawnLayers(enabled, true, null), enabled)
  deepEqual(drawnLayers(enabled, false, null), {})
})
