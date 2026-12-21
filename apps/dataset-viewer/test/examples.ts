import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pageId } from '../src/catalog.ts'
import { parseAnnotations } from '../src/page-document.ts'
import { datasetRoot } from '../scripts/paths.ts'

export function example(page: number) {
  return JSON.parse(readFileSync(join(datasetRoot, 'labels/annotations', `${pageId(page)}.json`), 'utf8'))
}

export function annotations(page: number) {
  return parseAnnotations(example(page), page)
}
