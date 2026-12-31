import { deepEqual, equal, throws } from 'node:assert/strict'
import { test } from 'node:test'
import { pageDirectory } from '../src/catalog.ts'
import { nextFontGroup, fontUrls, scheduleBackground, warmFonts } from '../src/page-fonts.ts'
import { viewerCatalog } from '../scripts/viewer/prepare.ts'

const shared = 'page-fonts/003/kwyd-00398-g3-123456789abc.css'
const scan = (page: number) => ({
  page, width: 1900, height: 3200, sha256: 'scan', image: 'source.jpg',
  annotation: 'data/子集/labels/annotations/kwyd-00' + page + '.json',
})
const pages = [398, 400, 401, 404].map(page => ({
  ...scan(page), image: `images/00${Math.floor(page / 100)}/kwyd-00${page}.webp`,
  preview: { width: 830, height: 1398, sha256: 'preview' },
  fontCss: page === 404 ? 'page-fonts/004/kwyd-00404-g1-0123456789ab.css' : shared,
}))

test('groups cross catalog buckets and keep the CSS destination of the first reading page', () => {
  const base = 'https://example.org/viewer/'
  const remote = viewerCatalog({ pages, smallFontFamily: 'KxzdWydSmall' }, { fonts: base })
  equal(remote.buckets.get(3)![0].fontCss, base + shared)
  equal(remote.buckets.get(4)![0].fontCss, base + shared)
  equal(pages[1].fontCss, shared)
  equal(remote.inject('<head></head>').includes('data-grouped-fonts'), true)
  equal(remote.inject('<head></head>').includes('"smallFontFamily":"KxzdWydSmall"'), true)
  const offline = viewerCatalog({ pages }, {})
  equal(offline.buckets.get(4)![0].fontCss, undefined)
  equal(offline.inject('<head></head>').includes('data-grouped-fonts'), false)
  for (const fontCss of ['../fonts.css', 'https://example.org/fonts.css', shared + '?x']) {
    throws(() => viewerCatalog({ pages: [{ ...pages[0], fontCss }] }, { fonts: './' }), /无效字体路径/)
  }
})

test('local preview matching reuses its group and preserves the editable annotation', () => {
  const original = scan(400)
  const preview = { pages, smallFontFamily: 'KxzdWydSmall' as const }
  const local = viewerCatalog({ pages: [original] }, { fonts: './', previews: preview })
  equal(local.inject('<head></head>').includes('"smallFontFamily":"KxzdWydSmall"'), true)
  const entry = local.buckets.get(4)![0]
  equal(entry.fontCss, './' + shared)
  equal(entry.annotation, original.annotation)
  const other = viewerCatalog({ pages: [{ ...original, sha256: 'other' }] }, { fonts: './', previews: preview })
  equal(other.buckets.get(4)![0].fontCss, undefined)
})

test('font lookahead skips gaps and returns one target on both sides of the penultimate turn', async () => {
  const directory = pageDirectory({ pages: pages.map(e => e.page) }, async () => pages)
  equal(await nextFontGroup(directory, pages[0]), undefined)
  equal(await nextFontGroup(directory, pages[1]), pages[3].fontCss)
  equal(await nextFontGroup(directory, pages[2]), pages[3].fontCss)
  equal(await nextFontGroup(directory, pages[3]), undefined)
  equal(await nextFontGroup(directory, scan(400)), undefined)
})

test('warm KxzdWydLarge and KxzdWydSmall, including legacy split fonts, without duplicate URLs', () => {
  const css = ['KxzdWydLarge', 'KxzdWydSmall', 'GujiLarge', 'GujiSmall', 'GujiPlane0', 'GujiPlane2',
    'GujiWuyingdianPlane0', 'GujiWuyingdianPlaneF', 'KxzdWydLarge']
    .map(f => `@font-face{font-family:${f};src:url("${f}.woff2") format("woff2");font-display:swap}`).join('\n')
  deepEqual(fontUrls(css), ['KxzdWydLarge.woff2', 'KxzdWydSmall.woff2', 'GujiLarge.woff2', 'GujiSmall.woff2',
    'GujiWuyingdianPlane0.woff2', 'GujiWuyingdianPlaneF.woff2'])
  deepEqual(fontUrls('<html>missing</html>'), [])
})

test('no-store responses on the App loopback skip speculative WOFF2 reads', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(
    '@font-face{font-family:KxzdWydLarge;src:url("large.woff2")}',
    { headers: { 'Cache-Control': 'private, no-store' } },
  ))
  await warmFonts(shared, new AbortController().signal)
  equal(fetch.mock.callCount(), 1)
})

test('both halves of a leaf warm the same next leaf, including after a gap', async () => {
  const leaves = [312, 313, 314, 315, 328, 330, 331].map(page => ({
    ...scan(page), fontCss: 'leaf-' + Math.floor(page / 2) + '.css',
  }))
  const directory = pageDirectory({ pages: leaves.map(e => e.page) }, async () => leaves)
  equal(await nextFontGroup(directory, leaves[0]), leaves[2].fontCss)
  equal(await nextFontGroup(directory, leaves[1]), leaves[2].fontCss)
  equal(await nextFontGroup(directory, leaves[4]), leaves[5].fontCss)
  equal(await nextFontGroup(directory, leaves[5]), undefined)
})

test('background work waits for loading fonts, honors cancellation and has a bounded timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const pending = Promise.withResolvers<void>()
  Object.defineProperty(globalThis, 'document', {
    configurable: true, value: { fonts: { status: 'loading', ready: pending.promise } },
  })
  t.after(() => { Reflect.deleteProperty(globalThis, 'document') })
  const started: string[] = []
  const cancel = scheduleBackground(100, () => started.push('cancelled'))
  scheduleBackground(180, () => started.push('original'))
  scheduleBackground(0, () => started.push('retry'))
  t.mock.timers.tick(180)
  cancel()
  deepEqual(started, ['retry'])
  t.mock.timers.tick(1199)
  deepEqual(started, ['retry'])
  t.mock.timers.tick(1)
  deepEqual(started, ['retry', 'original'])
  scheduleBackground(100, () => started.push('next'))
  t.mock.timers.tick(100)
  pending.resolve()
  await pending.promise
  t.mock.timers.tick(1200)
  deepEqual(started, ['retry', 'original', 'next'])
})
