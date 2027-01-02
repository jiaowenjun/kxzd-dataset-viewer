import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import statistics from '../../../pua-character-statistics.json' with { type: 'json' }
import { pageId } from '../src/catalog.ts'
import { buildPuaIndex, puaIndex } from '../src/pua-data.ts'
import { DEFAULT_PUA_FILTERS, visiblePuaGroups, type PuaFilters } from '../src/pua-query.ts'

const index = puaIndex
const base = DEFAULT_PUA_FILTERS
const groups = visiblePuaGroups(index.records, base)
const r = index.records[0]

test('whole-book totals and range counts match the private-use records before page filtering', () => {
  const { summary, large_font, small_wuyingdian_font } = statistics
  const all = [...large_font.items, ...small_wuyingdian_font.items]
  for (const row of all) {
    equal(/^\p{Co}$/u.test(row.character), true, row.glyph_id)
    equal(row.character.codePointAt(0), row.codepoint_int, row.glyph_id)
  }
  const counts = (rows: typeof all) => ({
    distinct_codepoints: new Set(rows.map(row => row.codepoint_int)).size,
    occurrences: rows.length,
  })
  equal(summary.annotated_pages_with_pua, new Set(all.map(row => row.page)).size)
  equal(summary.total_distinct_codepoints, counts(all).distinct_codepoints)
  equal(summary.total_occurrences, all.length)
  for (const key of ['large_font', 'small_wuyingdian_font'] as const) {
    const { items, distinct_codepoints, occurrences, pua_range_breakdown } = statistics[key]
    deepEqual(counts(items), { distinct_codepoints, occurrences })
    deepEqual(summary.by_font[key], counts(items))
    for (const [range, expected] of Object.entries(pua_range_breakdown)) {
      const [start, end] = range.split('–').map(value => parseInt(value.slice(2), 16))
      deepEqual(counts(items.filter(row => row.codepoint_int >= start && row.codepoint_int <= end)), expected)
    }
  }
})

test('front matter is included from the first independent scan', () => {
  const rows = [1, 2, 62, 310].map(page => ({ ...r, page, page_id: pageId(page), context: { ...r.context, source_pages: [page] } }))
  deepEqual(buildPuaIndex(rows).records.map(x => x.page), [2, 62, 310])
})

test('count only readable occurrences', () => {
  deepEqual([index.pages, index.all, index.large, index.small, index.shared],
    [194, { distinct: 191, occurrences: 238 }, { distinct: 2, occurrences: 3 }, { distinct: 190, occurrences: 235 }, ['U+E816']])
  equal(groups.length, 191)
  deepEqual(groups.find(g => g.codepoint === 'U+F1F64')?.items.map(x => x.page), [62, 1623])
  deepEqual(groups.find(g => g.codepoint === 'U+E816')?.items.map(x => x.page), [766, 2406])
  deepEqual(groups.some(g => g.items.some(x => x.page === 1692)), false)
})

test('filename searches use the current large and small fonts across all Unicode planes', () => {
  for (const font of ['large', 'small'] as const) {
    const q = `kxzd-wyd-${font}.ttf`
    const matches = visiblePuaGroups(index.records, { ...base, q }).flatMap(group => group.items)
    equal(matches.length, index[font].occurrences)
    equal(matches.every(item => item.font === font && item.font_file === q), true)
  }
})

test('group after filtering and sorting', () => {
  const view = (patch: Partial<PuaFilters>) => visiblePuaGroups(index.records, { ...base, ...patch })
  equal(view({ sort: 'codepoint' }).length, 191)
  equal(view({ sort: 'codepoint' })[0].codepoint, 'U+E701')
  equal(view({ sort: 'codepoint', order: 'desc' })[0].codepoint, 'U+FC50E')
  deepEqual(view({ order: 'desc' }).find(g => g.codepoint === 'U+E816')?.items.map(x => x.page), [2406, 766])
  deepEqual(view({ q: 'kwyd-00062' }).map(g => g.codepoint), ['U+F1F64'])
})
