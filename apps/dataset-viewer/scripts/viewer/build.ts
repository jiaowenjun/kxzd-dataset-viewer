import { copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite'

const root = resolve(import.meta.dirname, '../..')
const outDir = join(root, 'dist-viewer')
await build({ root, build: { outDir, copyPublicDir: false } })
copyFileSync(join(import.meta.dirname, 'prepare.ts'), join(outDir, 'prepare.ts'))
