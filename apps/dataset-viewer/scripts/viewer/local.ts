import { constants, copyFileSync, cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { loadEnv } from 'vite'
import type { DatasetIndex } from '../../src/catalog.ts'
import { datasetRoot, labelsDir } from '../paths.ts'
import { installViewer, readIndex, viewerCatalog } from './prepare.ts'

const root = resolve(import.meta.dirname, '../..')
export function localResources(index: DatasetIndex, mode: string) {
  const env = loadEnv(mode, root, 'DATASET_')
  const base = resolve(root, env.DATASET_RELEASE_DIR || '../../var/dataset/0.0.1')
  const manifest = join(base, 'site/manifest.json')
  const previews = existsSync(manifest) ? readIndex(manifest) : undefined
  const fonts = existsSync(join(base, 'page-fonts')) ? './' : undefined
  const sources = { originals: './', fonts, previews }
  const catalog = viewerCatalog(index, sources)
  const files = new Map<string, string>()
  const fontNames = new Map<string, string[]>()
  for (const entries of catalog.buckets.values()) {
    for (const entry of entries) {
      if (!entry.preview || !entry.image) continue
      files.set(entry.image, join(base, 'site', entry.image))
      if (!entry.fontCss) continue
      const css = entry.fontCss.slice(2)
      const dir = dirname(css)
      if (!fontNames.has(dir)) fontNames.set(dir, readdirSync(join(base, dir)))
      for (const file of fontNames.get(dir)!) {
        if (file === css.slice(dir.length + 1) ||
            (file.endsWith('.woff') && (dir + '/' + file).startsWith(css.slice(0, -4) + '-'))) {
          files.set(dir + '/' + file, join(base, dir, file))
        }
      }
    }
  }
  return { catalog, files, sources }
}

// Static builds include the available previews and subsets, without copying all original scans.
if (import.meta.main) {
  const site = join(root, 'dist')
  for (const name of ['manifest.json', 'fonts.css'])
    copyFileSync(join(datasetRoot, name), join(site, name))
  cpSync(labelsDir, join(site, 'annotations'), { recursive: true, mode: constants.COPYFILE_FICLONE })
  const { files, sources } = localResources(readIndex(join(site, 'manifest.json')), 'production')
  for (const [name, path] of files) {
    const dst = join(site, name)
    mkdirSync(dirname(dst), { recursive: true })
    copyFileSync(path, dst, constants.COPYFILE_FICLONE)
  }
  installViewer(site, site, sources)
}
