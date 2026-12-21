import { readFileSync } from 'node:fs'
import { parseAnnotations } from '../src/page-document.ts'
import { readDataset } from '../scripts/dataset.ts'
import { datasetRoot } from '../scripts/paths.ts'

const pages = new Map(readDataset(datasetRoot).pages.map(page => [page.page, page]))

export function example(page: number) {
  const source = pages.get(page)
  if (!source || source.coverageStatus) throw new Error(`第 ${page} 页没有标注`)
  return JSON.parse(readFileSync(source.annotationFile, 'utf8'))
}

export function annotations(page: number) {
  return parseAnnotations(example(page), page)
}
