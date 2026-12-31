import { deepEqual, equal, rejects } from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { drawProgressive, supportsPreview } from '../src/progressive-jpeg.ts'

const box = { x: 16, y: 32, width: 32, height: 64, progressive: { preview: 3, size: 8 } }
const bytes = new Uint8Array([0xff, 0xd8, 1, 2, 3, 4, 0xff, 0xd9])

function setup(t: TestContext, decode: (blob: Blob) => Promise<unknown> = async () => {}) {
  let stream!: ReadableStreamDefaultController<Uint8Array>
  const response = new Response(new ReadableStream({ start(c) { stream = c } }))
  const request = t.mock.method(globalThis, 'fetch', async () => response)
  const images: number[][] = []
  const paints: string[] = []
  let closed = 0
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'createImageBitmap')
  Object.defineProperty(globalThis, 'createImageBitmap', { configurable: true, value: async (blob: Blob) => {
    images.push([...new Uint8Array(await blob.arrayBuffer())])
    await decode(blob)
    return { width: box.width, height: box.height, close: () => closed++ }
  } })
  t.after(() => {
    if (saved) Object.defineProperty(globalThis, 'createImageBitmap', saved)
    else Reflect.deleteProperty(globalThis, 'createImageBitmap')
  })
  const controller = new AbortController()
  const done = drawProgressive('scan.jpg', box, controller.signal, (_, quality) => paints.push(quality))
  return { images, paints, stream, done, controller, request, closed: () => closed }
}
const tick = () => new Promise(resolve => setImmediate(resolve))

test('a single stream paints a terminated preview, then the unchanged full JPEG', async t => {
  const { images, paints, stream, done, request, closed } = setup(t)
  stream.enqueue(bytes.slice(0, 2))
  stream.enqueue(bytes.slice(2, 5))
  await tick()
  deepEqual(paints, ['preview'])
  stream.enqueue(bytes.slice(5))
  stream.close()
  await done
  deepEqual(images, [[0xff, 0xd8, 1, 0xff, 0xd9], [...bytes]])
  deepEqual(paints, ['preview', 'full'])
  equal(closed(), 2)
  equal(request.mock.callCount(), 1)
})

test('an already complete response skips the preview and invalid offsets are ignored', async t => {
  const { stream, done, paints } = setup(t)
  for (const preview of [-1, 0, 2.5, 8, 9]) equal(supportsPreview({ ...box, progressive: { preview, size: 8 } }), false)
  stream.enqueue(bytes)
  stream.close()
  await done
  deepEqual(paints, ['full'])
})

test('a late preview cannot replace a completed crop', async t => {
  const ready = Promise.withResolvers<void>()
  const { stream, done, paints, closed } = setup(t, async blob => { if (blob.size < 8) await ready.promise })
  stream.enqueue(bytes.slice(0, 4))
  await tick()
  stream.enqueue(bytes.slice(4))
  stream.close()
  await done
  ready.resolve()
  await tick()
  deepEqual(paints, ['full'])
  equal(closed(), 2)
})

test('a decoder that cannot display partial JPEG still displays the full crop', async t => {
  const { stream, done, paints } = setup(t, async blob => { if (blob.size < 8) throw Error('unsupported') })
  stream.enqueue(bytes.slice(0, 4))
  await tick()
  stream.enqueue(bytes.slice(4))
  stream.close()
  await done
  deepEqual(paints, ['full'])
})

test('a truncated stream requests fallback without promoting a preview to full', async t => {
  const { stream, done, paints } = setup(t)
  stream.enqueue(bytes.slice(0, 4))
  await tick()
  stream.close()
  await rejects(done, /不完整/)
  deepEqual(paints, ['preview'])
})

test('closing the panel during decoding prevents a stale draw', async t => {
  const { stream, controller, done, paints, closed } = setup(t)
  stream.enqueue(bytes)
  stream.close()
  controller.abort()
  await done
  deepEqual(paints, [])
  equal(closed(), 1)
})
