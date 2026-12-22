import { deepEqual, equal, rejects } from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { pageDirectory, type PageEntry } from '../src/catalog.ts'
import { desktopPages } from '../src/desktop-pages.ts'

const scan = (page: number): PageEntry => ({
  page, image: page + '.jpg', original: page + '.jpg', annotation: page + '.json',
  width: 30, height: 40, sha256: 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
})
const directory = () => pageDirectory({ pages: [328, 330, 331] }, async () => [328, 330, 331].map(scan))

function resources(t: TestContext, decode: () => Promise<void>, annotation: () => Promise<Response>) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'Image')
  class Image {
    naturalWidth = 30
    naturalHeight = 40
    decode = decode
  }
  Object.defineProperty(globalThis, 'Image', { value: Image, configurable: true })
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'Image', previous)
    else Reflect.deleteProperty(globalThis, 'Image')
  })
  const calls: string[] = []
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    calls.push(path)
    return /\.(jpg|webp)(\?|$)/.test(path) ? new Response('abc') : annotation()
  })
  return calls
}

for (const first of ['scan', 'annotation']) {
  test('a turn reuses the prefetch and waits for both resources, first ready: ' + first, async t => {
    const decoding = Promise.withResolvers<void>()
    const decoded = Promise.withResolvers<void>()
    const labels = Promise.withResolvers<Response>()
    const calls = resources(t, () => { decoding.resolve(); return decoded.promise }, () => labels.promise)
    const queue = desktopPages(directory(), '/')
    const warm = queue.get(330, true)
    await decoding.promise
    const foreground = queue.get(330)
    equal(foreground, warm)
    let published = false
    void foreground.then(() => { published = true })
    const missing = new Response(null, { status: 404 })
    if (first === 'scan') decoded.resolve()
    else labels.resolve(missing)
    await new Promise(resolve => setImmediate(resolve))
    equal(published, false)
    decoded.resolve()
    labels.resolve(missing)
    const page = await foreground
    equal(page.entry.page, 330)
    equal(page.scan?.naturalWidth, 30)
    equal(page.annotations.status, '此页暂无标注')
    deepEqual(calls.sort(), ['/330.jpg', '/330.json'])
    equal(await queue.get(330), page)
  })
}

test('a skipped page cannot publish even if its decode finishes after the jump', async t => {
  const decoding = Promise.withResolvers<void>()
  const decoded = Promise.withResolvers<void>()
  resources(t, () => { decoding.resolve(); return decoded.promise }, async () => new Response(null, { status: 404 }))
  const queue = desktopPages(directory(), '/')
  const skipped = queue.get(330, true)
  await decoding.promise
  const jumped = queue.get(331)
  decoded.resolve()
  await rejects(skipped, { name: 'AbortError' })
  equal((await jumped).entry.page, 331)
  await rejects(queue.get(329), /不在当前页目/)
})

test('failed speculative reads can be retried and missing scans do not mask annotation errors', async t => {
  let offline = true
  const calls = resources(t, async () => { if (offline) throw Error('unavailable') }, async () => new Response(null, { status: 500 }))
  const queue = desktopPages(directory(), '/')
  const failed = await queue.get(330, true)
  equal(failed.scan, null)
  equal(failed.annotations.status, '标注读取失败')
  offline = false
  equal((await queue.get(330)).scan?.naturalHeight, 40)
  equal(calls.filter(path => path.endsWith('.jpg')).length, 2)
})

function documentFor(page: number) {
  return {
    schema_version: 'kangxi-page-annotation/2.0', page_id: 'kwyd-' + String(page).padStart(5, '0'),
    view_id: 'original-scan', source: { source_page: page }, image: scan(page),
    columns: [{ class: 'body-column', id: 'a', order: 0 }],
    glyphs: [{ id: 'b', text: '康', column_id: 'a', size_class: 'large' }],
    transcription: '康', reading_order: ['b'],
  }
}

test('a corrupt original leaves the verified OCR available without displaying a wrong image', async t => {
  const entry = { ...scan(330), sha256: 'different' }
  resources(t, async () => {}, async () => Response.json({ ...documentFor(330), image: entry }))
  const page = await desktopPages(pageDirectory({ pages: [330] }, async () => [entry]), '/').get(330)
  equal(page.scan, null)
  equal(page.annotations.data?.ocr?.text, '康')
})

test('a mismatched annotation is not overlaid on a valid scan', async t => {
  resources(t, async () => {}, async () => Response.json({ ...documentFor(330), image: { ...scan(330), width: 31 } }))
  const page = await desktopPages(directory(), '/').get(330)
  equal(page.scan?.naturalWidth, 30)
  equal(page.annotations.data, null)
  equal(page.annotations.status, '标注与原图不符')
})

test('a stalled local scan times out without holding back usable text', { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers<void>()
  t.mock.method(globalThis, 'fetch', async (path: string, { signal }: { signal: AbortSignal }) => {
    if (path.endsWith('.json')) return Response.json(documentFor(330))
    started.resolve()
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  const turn = desktopPages(directory(), '/').get(330)
  await started.promise
  await new Promise(resolve => setImmediate(resolve))
  t.mock.timers.tick(15_000)
  const result = await turn
  equal(result.scan, null)
  equal(result.annotations.data?.ocr?.text, '康')
})

test('desktop cache keys bind each scan to its own bytes and dataset, not annotation bytes', async t => {
  const calls = resources(t, async () => {}, async () => new Response(null, { status: 404 }))
  const entry = { ...scan(330), image: '330.webp', preview: { width: 30, height: 40, sha256: 'f'.repeat(64) } }
  const dir = pageDirectory({ pages: [330, 331] }, async () => [entry, scan(331)])
  const pages = desktopPages(dir, '/', 'ab12')
  await pages.get(330)
  await pages.get(331)
  deepEqual(calls.sort(), [
    '/330.json?dataset=ab12', '/330.webp?dataset=ab12&sha256=' + entry.preview.sha256,
    '/331.jpg?dataset=ab12&sha256=' + scan(331).sha256, '/331.json?dataset=ab12',
  ])
})

test('revisiting a page explicitly validates its labels, scoped to the open directory', async t => {
  resources(t, async () => {}, async () => new Response(null, { status: 404 }))
  const tags: (string | null)[] = []
  t.mock.method(globalThis, 'fetch', async (path: string, options: RequestInit) => {
    if (path.endsWith('.jpg')) return new Response('abc')
    const page = Number(path.slice(1, 4))
    if (page !== 330) return new Response(null, { status: 404 })
    const tag = new Headers(options.headers).get('If-None-Match')
    tags.push(tag)
    if (tag && tags.length === 2) return new Response(null, { status: 304 })
    const doc = documentFor(page)
    if (tags.length > 2) doc.transcription = doc.glyphs[0].text = '熙'
    return Response.json(doc, { headers: { ETag: tags.length > 2 ? '"b"' : '"a"' } })
  })
  const pages = desktopPages(directory(), '/')
  const first = await pages.get(330)
  equal(first.annotations.data?.ocr?.text, '康')
  await pages.get(331)
  equal((await pages.get(330)).annotations.data, first.annotations.data)
  await pages.get(331)
  equal((await pages.get(330)).annotations.data?.ocr?.text, '熙')
  await desktopPages(directory(), '/').get(330)
  deepEqual(tags, [null, '"a"', '"a"', null])
})

test('a turn that times out with neither pane ready cannot replace the visible page', { timeout: 2000 }, async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = Promise.withResolvers<void>()
  t.mock.method(globalThis, 'fetch', async (_: string, { signal }: { signal: AbortSignal }) => {
    started.resolve()
    return new Promise<Response>((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true })
    })
  })
  const turn = desktopPages(directory(), '/').get(330)
  await started.promise
  t.mock.timers.tick(15_000)
  await rejects(turn, /330.*超时/)
})

test('only immutable compressed scans are reused, for three recent entries in one directory', async t => {
  resources(t, async () => {}, async () => new Response(null, { status: 404 }))
  const scans: number[] = []
  t.mock.method(globalThis, 'fetch', async (path: string) => {
    if (path.includes('.json')) return new Response(null, { status: 404 })
    const page = Number(path.slice(1, 4))
    scans.push(page)
    return new Response('abc', { headers: { 'cache-control': page === 331 ? 'no-store' : 'private, max-age=31536000, immutable' } })
  })
  const pages = [328, 330, 331, 332, 333]
  const dir = pageDirectory({ pages }, async () => pages.map(scan))
  const queue = desktopPages(dir, '/', 'first')
  for (const page of [328, 330, 331, 328, 331, 330, 332, 333, 328]) await queue.get(page)
  await desktopPages(dir, '/', 'other').get(328)
  deepEqual(scans, [328, 330, 331, 331, 332, 333, 328, 328])
})
