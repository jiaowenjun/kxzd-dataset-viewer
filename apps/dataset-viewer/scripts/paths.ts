import { resolve, sep } from 'node:path'
import { loadEnv } from 'vite'

export const appRoot = resolve(import.meta.dirname, '..')
export const viewerRoot = resolve(appRoot, '../..')
export const dataDir = (mode = 'production') => {
  const env = loadEnv(mode, appRoot, 'DATASET_')
  return resolve(viewerRoot, env.DATASET_DIR || process.env.DATASET_DIR || '../kxzd-dataset')
}
export const datasetRoot = dataDir()
export const labelsDir = resolve(datasetRoot, 'labels/annotations')
export const generatedDataDir = () => resolve(
  viewerRoot,
  process.env.DATASET_GENERATED_DIR || 'var/generated',
)

// The manifest is dataset-relative. A local override points at the images directory itself.
export function scanFile(scans: string, image: string) {
  if (!image.startsWith('images/')) throw new Error('原图路径必须以 images/ 开头 ' + image)
  const file = resolve(scans, image.slice('images/'.length))
  if (!file.startsWith(resolve(scans) + sep)) throw new Error('原图路径越界 ' + image)
  return file
}

// Only local development and demo builds may opt in to a different asset source.
export function assetDirs(mode: string) {
  const env = loadEnv(mode, appRoot, 'DATASET_')
  const data = env.DATASET_DIR || process.env.DATASET_DIR || '../kxzd-dataset'
  return {
    scans: resolve(viewerRoot, env.DATASET_SCAN_DIR || `${data}/images`),
    fonts: resolve(viewerRoot, env.DATASET_FONT_DIR || `${data}/fonts`),
  }
}
