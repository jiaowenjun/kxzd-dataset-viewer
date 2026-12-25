import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import {
  createOcrStateMessage, createOutlineStateMessage, initialOcrPanel, readOcrStateMessage, readOcrRequest,
  readOutlineRequest, readOutlineStateMessage, resolveViewerMode, SELECT_PREVIEW_OUTLINE, selectOcrMode,
  usesDesktopPageLoading,
} from '../src/preview-bridge.ts'

test('the preview starts with the OCR panel hidden so no text segment is selected, the full reader opens the layout panel', () => {
  deepEqual(initialOcrPanel(true), { mode: 'layout', visible: false })
  deepEqual(readOcrStateMessage(createOcrStateMessage(initialOcrPanel(true), true)), { selected: null, available: true })
  deepEqual(initialOcrPanel(false), { mode: 'layout', visible: true })
})

test('an embedded desktop preview keeps preview mode instead of taking the desktop reader mode', () => {
  equal(resolveViewerMode(true, true), 'preview')
  equal(resolveViewerMode(true, false), 'desktop')
  equal(resolveViewerMode(false, true), 'preview')
  equal(resolveViewerMode(false, false), 'web')
})

test('the desktop preview uses the local-first page loader while Web preview stays online', () => {
  equal(usesDesktopPageLoading('preview', true), true)
  equal(usesDesktopPageLoading('preview', false), false)
  equal(usesDesktopPageLoading('desktop', true), true)
  equal(usesDesktopPageLoading('web', false), false)
})

test('selecting a segment switches modes, selecting it again hides the panel without forgetting the mode', () => {
  const text = { mode: 'text', visible: true } as const
  const layout = { mode: 'layout', visible: true } as const
  deepEqual(selectOcrMode(layout, 'text'), text)
  deepEqual(selectOcrMode(text, 'layout'), layout)
  for (const panel of [text, layout]) {
    const hidden = selectOcrMode(panel, panel.mode)
    deepEqual(hidden, { mode: panel.mode, visible: false })
    deepEqual(selectOcrMode(hidden, 'text'), text)
    deepEqual(selectOcrMode(hidden, 'layout'), layout)
  }
})

test('the title bar shows only the active mode and distinguishes hidden from unavailable OCR', () => {
  for (const mode of ['text', 'layout'] as const) {
    const panel = { mode, visible: true }
    deepEqual(readOcrStateMessage(createOcrStateMessage(panel, true)), { selected: mode, available: true })
    deepEqual(readOcrStateMessage(createOcrStateMessage({ mode, visible: false }, true)), { selected: null, available: true })
    deepEqual(readOcrStateMessage(createOcrStateMessage(panel, false)), { selected: null, available: false })
  }
})

test('only valid mode requests can change the reader and reports cannot trigger a request', () => {
  const type = 'kxzd-preview-ocr-select'
  equal(readOcrRequest({ type, mode: 'layout' }), 'layout')
  equal(readOcrRequest({ type, mode: 'text' }), 'text')
  for (const value of [null, { type, mode: null }, { type, mode: 'html' }, { type: 'other', mode: 'text' },
    createOcrStateMessage({ mode: 'text', visible: true }, true)]) {
    equal(readOcrRequest(value), undefined)
  }
})

test('the title bar ignores malformed state and unrelated messages', () => {
  const type = 'kxzd-preview-ocr-state'
  for (const value of [null, { type: 'other', selected: 'text', available: true },
    { type, selected: 'invalid', available: true }, { type, selected: null }, { type, selected: 'text', available: 0 }]) {
    equal(readOcrStateMessage(value), undefined)
  }
})

test('outline segments accept one selected category and allow all three to be hidden', () => {
  const available = ['largeGlyph', 'smallGlyph', 'bookTitle'] as const
  for (const mode of available) {
    deepEqual(readOutlineStateMessage(createOutlineStateMessage(mode, available)), { selected: mode, available })
    equal(readOutlineRequest({ type: SELECT_PREVIEW_OUTLINE, mode }), mode)
  }
  deepEqual(readOutlineStateMessage(createOutlineStateMessage(null, available)), { selected: null, available })
})

test('outline bridge rejects unknown modes and inconsistent selected state', () => {
  const type = 'kxzd-preview-outline-state'
  for (const value of [
    null,
    { type: SELECT_PREVIEW_OUTLINE, mode: 'frame' },
    { type: 'other', mode: 'smallGlyph' },
    { type, selected: 'frame', available: ['smallGlyph'] },
    { type, selected: 'smallGlyph', available: ['bookTitle'] },
    { type, selected: null, available: ['frame'] },
    { type, selected: 'smallGlyph', available: 'smallGlyph' },
  ]) {
    equal(readOutlineRequest(value), undefined)
    equal(readOutlineStateMessage(value), undefined)
  }
})
