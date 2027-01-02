import { existsSync, readFileSync } from 'node:fs'
import { dirname, isAbsolute, posix, resolve, sep } from 'node:path'
import { FIRST_READING_PAGE, viewerCoverageStatus, type CoveragePage, type DatasetIndex } from '../src/catalog.ts'

type CollectionRef = { id: string; name: string; order: number; manifest: string }
type SourceImage = { path: string; width: number; height: number; sha256: string }
type ManifestPage = {
  page: number
  page_id: string
  image_status: 'available' | 'not_available'
  image: SourceImage | null
}

export type DatasetPage = {
  page: number
  page_id: string
  collection: CollectionRef
  image: SourceImage | null
  imageUrl: string | null
  annotationUrl: string
  annotationFile: string
  coverageStatus?: CoveragePage['status']
}

export type DatasetSource = {
  pages: DatasetPage[]
  // 清单、覆盖状态和标注文件用于校验派生数据缓存是否仍然有效。
  sourceFiles: string[]
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, 'utf8')) as T
}

function inside(root: string, relativePath: string, label: string) {
  if (!relativePath || isAbsolute(relativePath) || relativePath.includes('\\'))
    throw new Error(`${label} 必须是相对路径`)
  const path = resolve(root, relativePath)
  if (path !== root && !path.startsWith(root + sep)) throw new Error(`${label} 路径越界：${relativePath}`)
  return path
}

export function readDataset(datasetRoot: string, statusFor = (item: CoveragePage) => item.status): DatasetSource {
  const root = resolve(datasetRoot)
  const dataRoot = resolve(root, 'data')
  const sourceFiles = [resolve(dataRoot, 'catalog.json')]
  const catalog = readJson<{ schema_version: string; collections: CollectionRef[] }>(
    resolve(dataRoot, 'catalog.json'),
  )
  if (catalog.schema_version !== 'kxzd-collection-catalog/1.0' || !catalog.collections?.length)
    throw new Error('data/catalog.json 不是有效的分集目录')

  const pageNumbers = new Set<number>()
  const pages = [...catalog.collections].sort((a, b) => a.order - b.order).flatMap(collection => {
    const manifestPath = inside(dataRoot, collection.manifest, `分集 ${collection.id} 清单`)
    const collectionRoot = dirname(manifestPath)
    sourceFiles.push(manifestPath)
    const manifest = readJson<{
      schema_version: string
      collection_id: string
      collection_name: string
      pages: ManifestPage[]
    }>(manifestPath)
    const coveragePath = resolve(collectionRoot, 'labels/coverage.json')
    sourceFiles.push(coveragePath)
    const coverage = readJson<{ pages: CoveragePage[] }>(coveragePath).pages
    if (manifest.schema_version !== 'kxzd-collection-manifest/1.0' ||
        manifest.collection_id !== collection.id || manifest.collection_name !== collection.name ||
        !Array.isArray(manifest.pages) || !Array.isArray(coverage)) {
      throw new Error(`分集清单不一致：${collection.name}`)
    }

    const coverageByPage = new Map(coverage.map(item => [item.page, statusFor(item)]))
    if (coverageByPage.size !== coverage.length) throw new Error(`分集覆盖记录重复：${collection.name}`)
    const pages = manifest.pages.map(item => {
      if (!Number.isInteger(item.page) || pageNumbers.has(item.page) ||
          item.page_id !== `kwyd-${String(item.page).padStart(5, '0')}`) {
        throw new Error(`分集页目无效：${collection.name} 第 ${item.page} 页`)
      }
      pageNumbers.add(item.page)

      const coverageStatus = coverageByPage.get(item.page)
      const annotationFile = resolve(collectionRoot, 'labels/annotations', `${item.page_id}.json`)
      const hasAnnotation = existsSync(annotationFile)
      if (hasAnnotation) sourceFiles.push(annotationFile)
      if (hasAnnotation === Boolean(coverageStatus))
        throw new Error(`标注与覆盖状态冲突：${collection.name} 第 ${item.page} 页`)
      if (coverageStatus) coverageByPage.delete(item.page)

      let imageUrl: string | null = null
      if (item.image_status === 'available' && item.image) {
        inside(collectionRoot, item.image.path, `第 ${item.page} 页图像`)
        imageUrl = posix.join('data', collection.name, item.image.path)
      } else if (item.image_status !== 'not_available' || item.image !== null) {
        throw new Error(`图像状态无效：${collection.name} 第 ${item.page} 页`)
      }

      return {
        page: item.page,
        page_id: item.page_id,
        collection,
        image: item.image,
        imageUrl,
        annotationUrl: posix.join('data', collection.name, 'labels/annotations', `${item.page_id}.json`),
        annotationFile,
        coverageStatus,
      }
    })
    if (coverageByPage.size) throw new Error(`覆盖记录包含清单之外的页：${collection.name}`)
    return pages
  })

  return { pages, sourceFiles }
}

// 标注校验仍使用完整的 readDataset。查看器的派生数据只包含已开放的页码。
export function readViewerDataset(datasetRoot: string): DatasetSource {
  const dataset = readDataset(datasetRoot, viewerCoverageStatus)
  return { ...dataset, pages: dataset.pages.filter(page => page.image && page.page >= FIRST_READING_PAGE) }
}

export function datasetIndex(dataset: DatasetSource): DatasetIndex {
  return {
    pages: dataset.pages.map(page => ({
      page: page.page,
      image: page.imageUrl,
      width: page.image?.width ?? null,
      height: page.image?.height ?? null,
      sha256: page.image?.sha256 ?? null,
      annotation: page.coverageStatus ? undefined : page.annotationUrl,
      original: page.imageUrl ?? undefined,
    })),
    blank: dataset.pages.filter(page => page.coverageStatus === 'blank').map(page => page.page),
    unannotated: dataset.pages.filter(page => page.coverageStatus === 'unannotated').map(page => page.page),
  }
}

export function sourceFile(datasetRoot: string, datasetPath: string) {
  if (!datasetPath.startsWith('data/')) throw new Error(`数据路径必须以 data/ 开头：${datasetPath}`)
  return inside(resolve(datasetRoot), datasetPath, '数据文件')
}
