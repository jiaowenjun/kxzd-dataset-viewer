import { copyFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { build } from 'vite'

const outDir = resolve(process.argv[2])
// 将浏览器同款标注解析、选区逻辑和 PUA 索引打成一个无 npm 运行时依赖的 Node 入口。
await build({
  configFile: false,
  build: {
    ssr: join(import.meta.dirname, 'run-list-worker.ts'),
    target: 'node24', outDir, emptyOutDir: false, copyPublicDir: false,
    rolldownOptions: { output: { entryFileNames: 'worker.mjs' } },
  },
})
copyFileSync(join(import.meta.dirname, 'list_assets.py'), join(outDir, 'list_assets.py'))
