import { copyFileSync, mkdirSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { assetDirs, fontAssets } from './paths.ts'

// 仅在发布时调用。普通开发和构建都不复制字体。
const root = resolve(import.meta.dirname, '..')
const input = process.argv[2] || assetDirs('production').fonts
const destination = join(root, 'dist/fonts')
mkdirSync(destination, { recursive: true })
for (const file of fontAssets(input).files) copyFileSync(join(input, file), join(destination, file))
