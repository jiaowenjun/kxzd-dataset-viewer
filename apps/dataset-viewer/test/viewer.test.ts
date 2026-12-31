import { deepEqual, equal, rejects, throws } from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { readAnnotation } from '../src/catalog.ts'
import { openingPage, pageDirectory, scanPath, viewerCoverageStatus, visiblePageDirectory, type PageEntry } from '../src/catalog.ts'
import { originalQueue, checkedJpeg } from '../src/originals.ts'
import { viewerCatalog } from '../scripts/viewer/prepare.ts'

const scan = { page: 312, width: 1891, height: 3284, sha256: 'abc',
  image: 'data/子集/images/01_0006_L.jpg', original: 'data/子集/images/01_0006_L.jpg' }
const preview = { ...scan, image: 'images/003/kwyd-00312.webp', original: 'images/original/003/kwyd-00312.jpg',
  annotation: 'annotations/kwyd-00312.json.gz', preview: { width: 830, height: 1441, sha256: 'xyz' } }

test('local, offline and hosted viewers use the same catalog and preserve local annotations', () => {
  const sources = { originals: './', fonts: './', previews: { pages: [preview] } }
  const local = viewerCatalog({ pages: [scan] }, sources).buckets.get(3)![0]
  equal(local.image, preview.image)
  equal(local.original, './' + scan.original)
  equal(local.fontCss, './page-fonts/003/kwyd-00312.css')
  equal(local.annotation, undefined)
  const url = 'https://example.org/kxzd-dataset/'
  const hosted = viewerCatalog({ pages: [preview], version: '0.0.1', blank: [329] }, { originals: url, fonts: url })
  equal(hosted.buckets.get(3)![0].original, url + 'images/original/003/kwyd-00312.jpg')
  equal(hosted.buckets.get(3)![0].annotation, preview.annotation)
  const html = hosted.inject('<head></head>')
  deepEqual(JSON.parse(html.split('>')[2].split('<')[0]), { version: '0.0.1', pages: [312], blank: [329] })
  deepEqual(viewerCatalog({ pages: [preview] }, {}).buckets.get(3), [
    { ...preview, original: './' + preview.original },
  ])
  const different = { ...scan, sha256: 'other' }
  deepEqual(viewerCatalog({ pages: [different] }, sources).buckets.get(3), [different])
  throws(() => viewerCatalog({ pages: [{ ...preview, image: 'images/../wrong.webp' }] }, {}))
})

test('an incremental release refreshes only the revised annotation and its font group', async () => {
  const revised = { ...preview, annotationRevision: 'a1b2', smallFontFamily: 'KxzdWydSmall' as const }
  const site = viewerCatalog({ pages: [revised], smallFontFamily: 'GujiWuyingdianPlane0' }, { fonts: './' })
  const entry = site.buckets.get(3)![0]
  equal(entry.smallFontFamily, 'KxzdWydSmall')
  equal(site.inject('<head></head>').includes('"smallFontFamily":"GujiWuyingdianPlane0"'), true)
  equal(revised.annotation, preview.annotation)
  equal(entry.annotation, preview.annotation + '?v=a1b2')
  const doc = { transcription: '蓋關中語' }
  const response = new Response(new Uint8Array(gzipSync(JSON.stringify(doc))))
  deepEqual(await readAnnotation(response, entry.annotation!), doc)
})

test('collection images keep their dataset-relative path when a preview is available', () => {
  const image = 'data/子集/images/01_0006_L.jpg'
  const original = { ...scan, image }
  equal(scanPath(original), image)
  equal(scanPath(scan), 'data/子集/images/01_0006_L.jpg')
  const local = viewerCatalog({ pages: [original] }, { originals: './', previews: { pages: [preview] } })
  const page = local.buckets.get(3)![0]
  equal(scanPath(page), preview.image)
  equal(page.original, './' + image)
  const demo = viewerCatalog({ pages: [original] }, { previews: { pages: [preview] } })
  equal(demo.buckets.get(3)![0].original, './' + image)
  const base = 'https://example.org/subpath/'
  const site = { pages: [{ ...preview, original: image }] }
  equal(viewerCatalog(site, { originals: base }).buckets.get(3)![0].original, base + image)
  equal(site.pages[0].original, image)
  equal(viewerCatalog(site, {}).buckets.get(3)![0].original, './' + image)
  throws(() => viewerCatalog({ pages: [{ ...preview, original: '../scan.jpg' }] }, { originals: base }))
})

test('catalog requests are deduplicated by hundred and a failed request can be retried', async () => {
  const calls: number[] = []
  const dir = pageDirectory({ pages: [312, 313, 400] }, async bucket => {
    calls.push(bucket)
    if (calls.length === 1) throw Error('offline')
    return [scan, { ...scan, page: 313 }, { ...scan, page: 400 }] satisfies PageEntry[]
  })
  await rejects(dir.lookup(312), /offline/)
  const result = await Promise.all([dir.lookup(312), dir.lookup(313), dir.lookup(400)])
  deepEqual(result.map(p => p.page), dir.pages)
  deepEqual(calls, [3, 3, 4])
})

test('blank pages are hidden by default but can be retained through the directory options', async () => {
  const info = { pages: [312, 329, 330], blank: [329], unannotated: [1] }
  deepEqual(visiblePageDirectory(info), { pages: [312, 330], blank: [329], unannotated: [1] })
  deepEqual(visiblePageDirectory(info, { skipBlankPages: false }), info)
  const directory = pageDirectory(visiblePageDirectory(info), async () => [scan])
  await rejects(directory.lookup(329), /不在當前頁目/)
})

test('only the reviewed legacy coverage entries after page 312 are treated as blank', () => {
  const legacy = { status: 'unannotated' as const, reason: '旧覆盖清单将该页列为 blank；没有正式单页 JSON，纸面是否空白未逐页确认。' }
  equal(viewerCoverageStatus({ ...legacy, page: 329 }), 'blank')
  equal(viewerCoverageStatus({ ...legacy, page: 330 }), 'unannotated')
  equal(viewerCoverageStatus({ ...legacy, page: 312 }), 'unannotated')
  equal(viewerCoverageStatus({ ...legacy, page: 309 }), 'unannotated')
  equal(viewerCoverageStatus({ ...legacy, page: 7739 }), 'unannotated')
  equal(viewerCoverageStatus({ ...legacy, page: 329, status: 'pending' }), 'pending')
  equal(viewerCoverageStatus({ page: 329, status: 'unannotated', reason: '待复核' }), 'unannotated')
  equal(viewerCoverageStatus({ page: 329, status: 'blank' }), 'blank')
})

test('reading starts at 310 even with blank skipping off or a legacy directory', async () => {
  const info = { pages: [8, 54, 309, 310, 311, 312, 329, 330], blank: [329] }
  const visible = visiblePageDirectory(info)
  deepEqual(visible.pages, [310, 311, 312, 330])
  deepEqual(visiblePageDirectory(info, { skipBlankPages: false }).pages, [310, 311, 312, 329, 330])
  deepEqual(visiblePageDirectory({ pages: [309, 310] }).pages, [310])
  deepEqual(visiblePageDirectory({ pages: [8, 309] }).pages, [])
  deepEqual(visiblePageDirectory({ pages: [312] }).pages, [312])
  const directory = pageDirectory(visible, async () => info.pages.map(page => ({ ...scan, page })))
  await rejects(directory.lookup(309), /不在當前頁目/)
  equal((await directory.lookup(310)).page, 310)
})

test('old links open the start of the book and only available reading positions are restored', () => {
  const pages = [310, 311, 312, 328, 330]
  equal(openingPage(pages, 0, 0), 310)
  equal(openingPage(pages, 0, 309), 310)
  equal(openingPage(pages, 0, 329), 310)
  equal(openingPage(pages, 0, 330), 330)
  equal(openingPage(pages, 54, 330), 310)
  equal(openingPage(pages, 309, 330), 310)
  equal(openingPage(pages, 311, 330), 311)
  equal(openingPage([792, 793], 310, 0), 792)
  equal(openingPage([312], 0, 310), 312)
})

test('one speculative transfer is reused when turning and cancelled when skipping', async () => {
  const calls: [string, AbortSignal, boolean][] = []
  const queue = originalQueue(async (url, signal, speculative) => {
    calls.push([url, signal, speculative])
    if (url === 'bad') throw Error('no image')
    return new Blob([url])
  })
  const pending = queue.get('313', true)
  equal(queue.get('313'), pending)
  equal(calls.length, 1)
  equal(calls[0][2], true)
  queue.retain('318')
  equal(calls[0][1].aborted, true)
  await rejects(queue.get('bad'))
  await rejects(queue.get('bad'))
  equal(calls.length, 3)
  equal(await (await queue.get('318')).text(), '318')
})

test('an invalid JPEG digest never replaces the valid preview', async () => {
  const blob = new Blob(['abc'])
  equal(await checkedJpeg(blob, 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'), blob)
  await rejects(checkedJpeg(blob, 'invalid'), /摘要不符/)
})
