import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import { menuPosition, visibleSelection } from '../src/selection-menu-position.ts'

const viewport = { width: 400, height: 600 }
const horizontal = { width: 280, height: 68 }
const vertical = { width: 120, height: 180 }
const center = { left: 170, right: 230, top: 270, bottom: 330 }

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
