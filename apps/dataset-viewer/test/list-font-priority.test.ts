import { equal } from 'node:assert/strict'
import { test } from 'node:test'
import { prioritizeDetail, scheduleListFonts } from '../src/list-font-priority.ts'

test('the PUA list releases its fonts after a paint without interaction, or cancels on unmount', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let calls = 0
  const cancel = scheduleListFonts(() => calls++)
  cancel()
  scheduleListFonts(() => calls++)
  t.mock.timers.tick(80)
  equal(calls, 1)
})

test('the detail package can hand priority to the scan and release it only once', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let calls = 0
  scheduleListFonts(() => calls++)
  const loaded = prioritizeDetail()
  t.mock.timers.tick(80)
  loaded()
  const drawn = prioritizeDetail()
  loaded()
  t.mock.timers.tick(40)
  equal(calls, 0)
  drawn()
  t.mock.timers.tick(40)
  equal(calls, 1)
})

test('a stalled scan cannot starve the list', t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] })
  let calls = 0
  const release = prioritizeDetail()
  scheduleListFonts(() => calls++)
  t.mock.timers.tick(80)
  t.mock.timers.tick(2520)
  release()
  equal(calls, 1)
})
