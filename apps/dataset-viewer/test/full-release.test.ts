import { deepEqual, equal } from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { readAnnotation, scanMatchesSize } from '../src/catalog.ts'
import { matchesScan } from '../src/scan-annotations.ts'
import { annotations } from './examples.ts'

test('compressed annotations work with or without HTTP decoding', async () => {
  const body = JSON.stringify({ page: 312, text: '康熙字典𠄞' })
  for (const [payload, name] of [[gzipSync(body), 'page.json.gz'], [body, 'page.json.gz'], [body, 'page.json']])
    deepEqual(await readAnnotation(new Response(payload), name), JSON.parse(body))
})

test('preview dimensions are independent of original annotation coordinates and digest', () => {
  const data = annotations(312)
  const scan = { page: 312, image: 'scan.webp', width: data.width, height: data.height, sha256: data.sha256 }
  const preview = { width: 830, height: 1441, sha256: 'preview' }
  const entry = { ...scan, preview }
  equal(matchesScan(data, entry), true)
  equal(matchesScan(data, { ...entry, sha256: preview.sha256 }), false)
  equal(scanMatchesSize(entry, preview), true)
  equal(scanMatchesSize(entry, data), false)
  equal(scanMatchesSize(scan, data), true)
})
