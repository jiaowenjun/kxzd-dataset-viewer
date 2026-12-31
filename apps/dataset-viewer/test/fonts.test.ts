import { deepEqual, equal, match } from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from 'vite'
import { appRoot, assetDirs, generatedDataDir } from '../scripts/paths.ts'
import { fontFiles, legacyFontFiles } from '../src/font-files.ts'

test('the dev server supplies large and Wuyingdian faces even without a dataset stylesheet', async t => {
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
  const current = existsSync(join(assetDirs('development').fonts, 'kxzd-wyd-small.ttf'))
  const expected = current ? fontFiles : legacyFontFiles
  if (current) {
    deepEqual(Object.fromEntries(faces), {
      GujiLarge: 'kxzd-wyd-large.ttf',
      GujiSmall: 'kxzd-wyd-small.ttf',
    })
  }
  deepEqual(faces.map(([, file]) => file), expected)
  for (const file of expected) {
    const font = await fetch(new URL('./fonts/' + file, response.url), { method: 'HEAD' })
    equal(font.status, 200)
    match(font.headers.get('content-type') ?? '', /^font\/ttf/)
  }
})
