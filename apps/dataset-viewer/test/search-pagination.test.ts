import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import {
  DEFAULT_SEARCH_LIMIT,
  MAC_DESKTOP_SEARCH_LIMIT,
  nextSearchLimit,
  searchLimitPolicy,
} from '../src/search-pagination.ts'

const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15'
const WINDOWS = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'

test('macOS desktop starts with ten results and reveals ten more at a time up to one hundred', () => {
  const policy = searchLimitPolicy(true, MAC)
  deepEqual(policy, MAC_DESKTOP_SEARCH_LIMIT)
  equal(policy.initialLimit, 10)
  equal(policy.step, 10)
  equal(policy.max, 100)
  equal(nextSearchLimit(10, policy), 20)
  equal(nextSearchLimit(90, policy), 100)
  equal(nextSearchLimit(100, policy), 100)
})

test('Web browsers and Windows desktop keep the full one-hundred-result limit', () => {
  deepEqual(searchLimitPolicy(false, MAC), DEFAULT_SEARCH_LIMIT)
  deepEqual(searchLimitPolicy(true, WINDOWS), DEFAULT_SEARCH_LIMIT)
  deepEqual(searchLimitPolicy(false, WINDOWS), DEFAULT_SEARCH_LIMIT)
  equal(nextSearchLimit(100, DEFAULT_SEARCH_LIMIT), 100)
})
