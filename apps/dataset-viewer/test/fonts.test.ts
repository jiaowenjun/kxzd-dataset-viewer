import { deepEqual, equal } from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { datasetRoot } from '../scripts/paths.ts'
import { fontFiles, traceFonts } from '../src/font-files.ts'

test('a dataset stylesheet uses the same seven files as the local server and deployment', () => {
  const stylesheet = join(datasetRoot, 'fonts.css')
  if (!existsSync(stylesheet)) return
  const css = readFileSync(stylesheet, 'utf8')
  const faces = Array.from(css.matchAll(/url\("\.\/fonts\/([^"]+)"\)/g), match => match[1])
  const requested = [...faces, ...traceFonts.map(([, file]) => file)]
  equal(new Set(requested).size, 7)
  deepEqual(requested.sort(), [...fontFiles].sort())
})
