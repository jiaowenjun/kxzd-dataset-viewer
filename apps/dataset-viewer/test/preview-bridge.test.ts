import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import { createOcrStateMessage, readOcrStateMessage, readOcrRequest, selectOcrMode } from '../src/preview-bridge.ts'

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
