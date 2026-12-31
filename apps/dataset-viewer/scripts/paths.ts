import { statSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadEnv } from 'vite'
import { fontFiles, legacyFontFiles } from '../src/font-files.ts'

export const appRoot = resolve(import.meta.dirname, '..')
export const viewerRoot = resolve(appRoot, '../..')
export const dataDir = (mode = 'production') => {
  const env = loadEnv(mode, appRoot, 'DATASET_')
  return resolve(viewerRoot, env.DATASET_DIR || process.env.DATASET_DIR || '../kxzd-ocr-dataset')
}
export const generatedDataDir = () => resolve(
  viewerRoot,
  process.env.DATASET_GENERATED_DIR || 'var/generated',
)
export const datasetRoot = dataDir()

export function assetDirs(mode: string) {
  const env = loadEnv(mode, appRoot, 'DATASET_')
  const data = dataDir(mode)
  return {
    fonts: resolve(viewerRoot, env.DATASET_FONT_DIR || resolve(data, 'fonts')),
  }
}

export function fontAssets(directory: string) {
  const present = (file: string) => statSync(resolve(directory, file), { throwIfNoEntry: false })?.isFile()
  const legacy = !fontFiles.every(present) && legacyFontFiles.every(present)
  return {
    files: legacy ? legacyFontFiles : fontFiles,
    stylesheet: resolve(import.meta.dirname, 'viewer', legacy ? 'legacy-fonts.css' : 'fonts.css'),
  }
}
