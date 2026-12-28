import { deepEqual, equal, match } from 'node:assert/strict'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from 'vite'
import { appRoot, generatedDataDir } from '../scripts/paths.ts'
import { fontFiles } from '../src/font-files.ts'

test('the dev server supplies large, Wuyingdian and Songti faces even without a dataset stylesheet', async t => {
  const server = await createServer({
    root: appRoot, configLoader: 'native', cacheDir: join(generatedDataDir(), '.vite-test'),
    server: { watch: null, ws: false }, optimizeDeps: { noDiscovery: true },
  })
  t.after(() => server.close())
  await server.listen(0)
  const response = await fetch(new URL('fonts.css', server.resolvedUrls!.local[0]))
  equal(response.status, 200)
  match(response.headers.get('content-type') ?? '', /^text\/css/)
  const css = await response.text()
  const faces = Array.from(css.matchAll(/font-family:\s*"(\w+)"[^}]*?url\("\.\/fonts\/([^"]+)"\)/g),
    ([, family, file]) => [family, file])
  deepEqual(Object.fromEntries(faces), {
    GujiLarge: 'guji-large.ttf',
    GujiWuyingdianPlane0: 'guji-wuyingdian-plane0.ttf',
    GujiWuyingdianPlane2: 'guji-wuyingdian-plane2.ttf',
    GujiWuyingdianPlaneF: 'guji-wuyingdian-planef.ttf',
    GujiPlane0: 'guji-plane0.ttf',
    GujiPlane2: 'guji-plane2.ttf',
    GujiPlaneF: 'guji-planef.ttf',
  })
  const requested = faces.map(([, file]) => file)
  equal(new Set(requested).size, 7)
  deepEqual(requested.sort(), [...fontFiles].sort())
  const large = await fetch(new URL('./fonts/guji-large.ttf', response.url), { method: 'HEAD' })
  equal(large.status, 200)
  match(large.headers.get('content-type') ?? '', /^font\/ttf/)
})
