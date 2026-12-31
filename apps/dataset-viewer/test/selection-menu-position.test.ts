import { deepEqual, equal, ok } from 'node:assert/strict'
import { test } from 'node:test'
import { handlePosition, menuPosition, visibleMenuPosition, visibleSelection } from '../src/selection-menu-position.ts'

const viewport = { width: 400, height: 600 }
const horizontal = { width: 280, height: 68 }
const vertical = { width: 120, height: 180 }
const center = { left: 170, right: 230, top: 270, bottom: 330 }

test('pinch zoom and panning keep every menu action inside the visible viewport', () => {
  const area = { left: 0, right: 400, top: 0, bottom: 600 }
  const zoomed = { offsetLeft: 100, offsetTop: 180, width: 160, height: 300 }
  const text = visibleMenuPosition([center], area, horizontal, zoomed, 'horizontal', [])!
  equal(text.left, 108)
  equal(text.left + text.scale * horizontal.width, 252)
  equal(text.left + text.scale * text.arrow, 200)
  const layout = visibleMenuPosition([center], area, vertical, zoomed, 'vertical', [])!
  equal(layout.scale, 1)
  ok(layout.left >= 108 && layout.left + vertical.width <= 252)
  ok(layout.top >= 188 && layout.top + vertical.height <= 472)
  equal(visibleMenuPosition([center], area, vertical, { ...zoomed, offsetLeft: 240 }, 'vertical', []), null)
})

test('the text toolbar sits above the selection, the layout toolbar beside it', () => {
  deepEqual(menuPosition(center, horizontal, viewport, 'horizontal'), { side: 'top', left: 60, top: 183, arrow: 140 })
  deepEqual(menuPosition(center, vertical, viewport, 'vertical'), { side: 'right', left: 244, top: 210, arrow: 90 })
})

test('near an edge the toolbar flips and the arrow still points to the selection', () => {
  const corner = { left: 350, right: 370, top: 22, bottom: 42 }
  deepEqual(menuPosition(corner, horizontal, viewport, 'horizontal'), { side: 'bottom', left: 112, top: 61, arrow: 248 })
  deepEqual(menuPosition(corner, vertical, viewport, 'vertical'), { side: 'left', left: 216, top: 8, arrow: 24 })
})

test('only the visible lines or cells anchor the toolbar, including when scrolling a long selection', () => {
  const clip = { left: 50, right: 350, top: 100, bottom: 500 }
  const hidden = { left: 80, right: 260, top: 40, bottom: 75 }
  const partial = { left: 180, right: 370, top: 85, bottom: 130 }
  deepEqual(visibleSelection([hidden, partial, center], clip), { left: 170, right: 350, top: 100, bottom: 330 })
  equal(visibleSelection([hidden], clip), null)
  equal(visibleSelection([], clip), null)
})

test('handles follow the first and last glyph edges in horizontal text and vertical columns', () => {
  const clip = { left: 0, top: 0, right: 400, bottom: 600 }
  const glyph = { left: 80, top: 100, right: 100, bottom: 124 }
  deepEqual(handlePosition(glyph, clip, 'horizontal', true), { x: 80, y: 91, length: 24 })
  deepEqual(handlePosition(glyph, clip, 'horizontal', false), { x: 100, y: 133, length: 24 })
  deepEqual(handlePosition(glyph, clip, 'vertical', true), { x: 109, y: 100, length: 20 })
  deepEqual(handlePosition(glyph, clip, 'vertical', false), { x: 71, y: 124, length: 20 })
  equal(handlePosition(glyph, { ...clip, top: 105 }, 'horizontal', true), null)
  equal(handlePosition(glyph, { ...clip, left: 85 }, 'vertical', false), null)
})

test('the toolbar leaves both touch targets free even when the selection fills the pane', () => {
  const entire = { left: 20, right: 380, top: 20, bottom: 580 }
  const points = [{ x: 215, y: 11 }, { x: 210, y: 589 }]
  const text = menuPosition(entire, horizontal, viewport, 'horizontal', points)
  ok(text.top > points[0].y + 19 && text.top + horizontal.height < points[1].y - 19)
  const sides = [{ x: 389, y: 300 }, { x: 11, y: 300 }]
  const layout = menuPosition(entire, vertical, viewport, 'vertical', sides)
  ok(layout.top + vertical.height < 281 || layout.top > 319)
})
