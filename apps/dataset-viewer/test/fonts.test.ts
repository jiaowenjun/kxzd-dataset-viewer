import { deepEqual, equal, match } from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createServer } from 'vite'
import { appRoot, assetDirs, fontAssets, generatedDataDir } from '../scripts/paths.ts'
import { fontFiles, legacyFontFiles } from '../src/font-files.ts'

test('a manual upgrade switches from split fonts only when both new files are available', t => {
  mkdirSync(generatedDataDir(), { recursive: true })
  const dir = mkdtempSync(join(generatedDataDir(), 'kxzd-fonts-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const file of legacyFontFiles) writeFileSync(join(dir, file), 'legacy')
  deepEqual(fontAssets(dir).files, legacyFontFiles)
  for (const file of fontFiles) {
    writeFileSync(join(dir, file), 'new')
    deepEqual(fontAssets(dir).files, legacyFontFiles)
    rmSync(join(dir, file))
  }
  for (const file of fontFiles) writeFileSync(join(dir, file), 'new')
  deepEqual(fontAssets(dir).files, fontFiles)
})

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
  const { fonts } = assetDirs('development')
  const current = fontFiles.every(file => existsSync(join(fonts, file)))
  const expected = current ? fontFiles : legacyFontFiles
  if (current) {
    deepEqual(Object.fromEntries(faces), {
      KxzdWydLarge: 'kxzd-wyd-large.ttf',
      KxzdWydSmall: 'kxzd-wyd-small.ttf',
    })
  }
  deepEqual(faces.map(([, file]) => file), expected)
  for (const file of expected) {
    const font = await fetch(new URL('./fonts/' + file, response.url), { method: 'HEAD' })
    equal(font.status, 200)
    match(font.headers.get('content-type') ?? '', /^font\/ttf/)
  }
})
