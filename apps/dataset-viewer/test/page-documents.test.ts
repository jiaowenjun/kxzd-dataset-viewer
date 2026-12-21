import { deepEqual, equal, ok } from 'node:assert/strict'
import { pageId } from '../src/catalog.ts'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { datasetRoot } from '../scripts/paths.ts'
import { test } from 'node:test'

const annotations = join(datasetRoot, 'labels/annotations')
const catalog = JSON.parse(readFileSync(join(datasetRoot, 'manifest.json'), 'utf8'))
const pages = new Map(catalog.pages.map(page => [page.page, page]))

test('the local catalog contains ordered page identities and relative scan names only', () => {
  equal(pages.size, catalog.pages.length)
  let previous = 0
  for (const entry of catalog.pages) {
    deepEqual(Object.keys(entry).sort(), ['height', 'image', 'page', 'sha256', 'width'])
    ok(Number.isInteger(entry.page) && entry.page > previous)
    previous = entry.page
    if (entry.image === null) {
      deepEqual([entry.width, entry.height, entry.sha256], [null, null, null])
    } else {
      ok(/^images\/\d{2}\.[^/]+\/[^/\\]+\.jpg$/.test(entry.image))
      ok(entry.width > 0 && entry.height > 0 && /^[0-9a-f]{64}$/.test(entry.sha256))
    }
  }
})

test('every page has a label or an explicit coverage status, even without a scan checkout', () => {
  const { blank, pending, covers } = JSON.parse(readFileSync(join(datasetRoot, 'labels/coverage.json'), 'utf8'))
  const excluded = new Set([...blank, ...pending])
  equal(excluded.size, blank.length + pending.length)
  for (const page of excluded) ok(pages.has(page))
  for (const page of covers) ok(pages.has(page) && !excluded.has(page))
  const required = catalog.pages.filter(({ page }) => !excluded.has(page)).map(({ page }) => pageId(page) + '.json')
  deepEqual(readdirSync(annotations).filter(name => name.endsWith('.json')).sort(), required)
})

function index(items) {
  const byId = new Map(items.map(item => [item.id, item]))
  equal(byId.size, items.length, 'duplicate object ID')
  return byId
}

test('312 preserves indents, explicit spaces, title fragments and the separate register', () => {
  const doc = JSON.parse(readFileSync(join(annotations, 'kwyd-00312.json'), 'utf8'))
  equal(doc.glyphs.length, 236)
  equal(doc.glyphs.filter(g => g.size_class === 'large').length, 11)
  const blanks = doc.cells.filter(c => c.empty).map(c => c.grid_bbox)
  deepEqual(blanks.filter(([x, , r]) => r - x === 2), [[12, 0, 14, 2], [10, 0, 12, 2], [10, 2, 12, 4]])
  equal(blanks.filter(([x, , r]) => r - x === 1).length, 5)
  deepEqual(doc.transcription.split('\n').slice(0, 3), ['康熙字典', ' 子集上', '  一部'])
  const titles = doc.marks.filter(m => m.class === 'book-title-box')
  equal(titles.length, 21)
  equal(new Set(titles.map(m => m.source_overlay_id)).size, 18)
  for (const side of ['top', 'bottom']) equal(titles.filter(m => m.open_edges.includes(side)).length, 3)
  equal(doc.layout_detection.fish_tail_column.source_register, '{子集上 一部 一}')
})

for (const file of readdirSync(annotations).filter(name => name.endsWith('.json'))) {
  test(`${file} — scan identity, transcription source, geometry, links and reading order`, () => {
    const d = JSON.parse(readFileSync(join(annotations, file), 'utf8'))
    const page = pages.get(d.source.source_page)
    ok(page?.image)
    equal(d.schema_version, 'kangxi-page-annotation/2.0')
    equal(d.view_id, 'original-scan')
    equal(d.page_id, pageId(page.page))
    deepEqual(Object.keys(d.source).sort(), ['edition', 'source_page', 'work'])
    for (const key of ['text', 'text_runs', 'text_flows', 'region_reading_order']) ok(!(key in d))
    for (const key of ['proofread_status', 'geometry_status', 'source_split_group', 'source_image_sha256',
      'source_annotation_path']) ok(!(key in d.provenance))
    const frame = d.frame_annotation
    if (frame?.annotation_source === 'human') {
      equal(frame.geometry.type, 'polygon')
      equal(frame.geometry.points.length, 8)
      equal(frame.provenance.source_annotations.length, 4)
      deepEqual(frame.provenance.source_annotations.map(s => s.edge_id), d.frame_edges.map(e => e.id))
      for (const row of frame.provenance.source_annotations) {
        ok(!('path' in row))
        ok(row.dataset_id && row.saved_at && Number.isInteger(row.revision) && /^[a-f0-9]{64}$/.test(row.gold_sha256))
      }
    } else if (frame) {
      equal(frame.annotation_source, 'algorithm')
      ok(!('geometry' in frame) && !('scan_grid_algorithm_sha256' in frame.provenance))
      equal(frame.bbox_xyxy.length, 4)
      ok(/^[a-f0-9]{64}$/.test(d.provenance.scan_grid_algorithm_sha256))
    }
    equal(file, d.page_id + '.json')
    equal(d.image.path, page.image)
    ok(/^[0-9a-f]{64}$/.test(d.provenance.source_text_sha256))
    equal(d.image.sha256, page.sha256)
    equal(d.image.width, page.width)
    equal(d.image.height, page.height)
    const columns = index(d.columns), regions = index(d.regions), cells = index(d.cells), glyphs = index(d.glyphs)
    index(d.marks)
    for (const item of [d.frame_annotation, ...d.frame_edges, ...d.columns, ...d.regions, ...d.cells, ...d.glyphs, ...d.marks]) {
      for (const box of [item?.geometry?.xyxy, item?.bbox_xyxy, item?.ink_bbox_xyxy]) {
        if (box == null) continue
        const [x, y, r, b] = box
        ok(box.length === 4 && box.every(Number.isFinite) &&
          0 <= x && x < r && r <= page.width && 0 <= y && y < b && b <= page.height, item.id)
      }
      for (const [x, y] of item?.geometry?.points ?? [])
        ok(Number.isFinite(x) && Number.isFinite(y) && 0 <= x && x <= page.width && 0 <= y && y <= page.height, item.id)
    }
    const body = d.columns.filter(col => col.class === 'body-column').sort((a, b) => a.order - b.order)
    deepEqual(body.map(c => c.order), body.map((_, i) => i))
    const ordered = [...regions.values()].sort((a, b) => a.order - b.order)
    deepEqual(ordered.map(r => r.order), ordered.map((_, i) => i))
    deepEqual(body.flatMap(col => col.region_ids), ordered.map(r => r.id))
    deepEqual(ordered.flatMap(r => r.glyph_ids), d.reading_order)
    deepEqual(new Set(d.reading_order), new Set(glyphs.keys()))
    equal(d.reading_order.length, glyphs.size)
    let cp = 0
    const text = [...d.transcription.replace(/\s/gu, '')]
    for (const id of d.reading_order) {
      const g = glyphs.get(id), c = cells.get(g.cell_id)
      ok(!('reading_order' in g))
      equal(c.glyph_id, id)
      equal(c.column_id, g.column_id)
      equal(regions.get(g.region_id).column_id, g.column_id)
      equal(g.text_span_cp[0], cp)
      cp += [...g.text].length
      equal(g.text_span_cp[1], cp)
      equal(text.slice(...g.text_span_cp).join(''), g.text)
    }
    equal(cp, text.length)
    for (const cell of cells.values()) {
      ok(columns.has(cell.column_id))
      if (cell.empty) equal(cell.glyph_id, null)
      else equal(glyphs.get(cell.glyph_id).cell_id, cell.id)
    }
    for (const region of regions.values()) {
      ok(columns.get(region.column_id).region_ids.includes(region.id))
      for (const id of region.glyph_ids) equal(glyphs.get(id).region_id, region.id)
      ok(!('text' in region))
      ok(['large-glyph-region', 'small-text-run'].includes(region.class))
      equal(region.size_class, region.class === 'small-text-run' ? 'small' : 'large')
      const run = region.glyph_ids.map(id => glyphs.get(id))
      const from = run[0].text_span_cp[0], to = run.at(-1).text_span_cp[1]
      equal(run.map(g => g.text).join(''), text.slice(from, to).join(''))
    }
    for (const mark of d.marks) {
      ok(mark.target_glyph_ids.length > 0)
      for (const id of mark.target_glyph_ids) equal(glyphs.get(id).column_id, mark.column_id)
    }
  })
}
