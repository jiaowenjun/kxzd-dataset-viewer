import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import { pageId } from '../src/catalog.ts'
import { buildPuaIndex, puaIndex } from '../src/pua-data.ts'
import { DEFAULT_PUA_FILTERS, visiblePuaGroups, type PuaFilters } from '../src/pua-query.ts'

const index = puaIndex
const base = DEFAULT_PUA_FILTERS
const groups = visiblePuaGroups(index.records, base)
const r = index.records[0]

test('310 is inclusive', () => {
  const rows = [309, 310].map(page => ({ ...r, page, page_id: pageId(page), context: { ...r.context, source_pages: [page] } }))
  deepEqual(buildPuaIndex(rows).records.map(x => x.page), [310])
})

test('count only readable occurrences', () => {
  deepEqual([index.pages, index.all, index.large, index.small, index.shared],
    [198, { distinct: 192, occurrences: 244 }, { distinct: 2, occurrences: 2 }, { distinct: 191, occurrences: 242 }, ['U+E816']])
  equal(groups.length, 192)
  deepEqual(groups.find(g => g.codepoint === 'U+F1F64')?.items.map(x => x.page), [1623])
  deepEqual(groups.find(g => g.codepoint === 'U+E816')?.items.map(x => x.page), [766, 1692, 2406])
})

test('group after filtering and sorting', () => {
  const view = (patch: Partial<PuaFilters>) => visiblePuaGroups(index.records, { ...base, ...patch })
  deepEqual(view({ font: 'large' }).map(g => g.codepoint), ['U+F1F64', 'U+E816'])
  deepEqual(view({ font: 'large', sort: 'codepoint' }).map(g => g.codepoint), ['U+E816', 'U+F1F64'])
  equal(view({ sort: 'codepoint', order: 'desc' })[0].codepoint, 'U+FC50E')
  deepEqual(view({ order: 'desc' }).find(g => g.codepoint === 'U+E816')?.items.map(x => x.page), [2406, 1692, 766])
  deepEqual(view({ q: 'kwyd-00062' }), [])
})
