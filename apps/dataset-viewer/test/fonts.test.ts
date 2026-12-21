import { deepEqual, equal } from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { datasetRoot } from '../scripts/paths.ts'
import { fontFiles, traceFonts } from '../src/font-files.ts'

test('the static stylesheet and on-demand fonts use the same seven files as the local server and deployment', () => {
  const css = readFileSync(join(datasetRoot, 'fonts.css'), 'utf8')
  const faces = Array.from(css.matchAll(/url\("\.\/fonts\/([^"]+)"\)/g), match => match[1])
  const requested = [...faces, ...traceFonts.map(([, file]) => file)]
  equal(new Set(requested).size, 7)
  deepEqual(requested.sort(), [...fontFiles].sort())
})
