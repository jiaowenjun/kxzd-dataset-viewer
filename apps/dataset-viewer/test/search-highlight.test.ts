import { equal, ok } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const css = readFileSync(new URL('../src/dataset.css', import.meta.url), 'utf8').replace(/\/\*.*?\*\//gs, '')

function rules(selector: string) {
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, group]) => group.split(',').map(item => item.trim()).includes(selector))
    .map(([, , body]) => body)
}

test('selected search rows use the theme color while hover keeps a neutral tint', () => {
  const hover = rules('.search-hit:hover')
  equal(hover.length, 1)
  ok(hover[0].includes('var(--accent)'))
  ok(!hover[0].includes('--float-accent'))

  const selected = rules('.search-hit[aria-selected="true"]')
  equal(selected.length, 1)
  ok(/background:\s*var\(--float-accent\)/.test(selected[0]))
  ok(/color:\s*var\(--search-selected-ink\)/.test(selected[0]))
  ok(rules('.search-hit[aria-selected="true"] .search-hit-page').length > 0)
  ok(rules('.search-hit[aria-selected="true"] mark').length > 0)

  const menu = rules('.search-menu').join('\n')
  ok(/--search-selected-ink:\s*#fff/.test(menu))
  const dark = rules('.dark .search-menu').join('\n')
  ok(/--search-selected-ink:\s*#10241d/.test(dark))
})
