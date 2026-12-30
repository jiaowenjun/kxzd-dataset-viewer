import { generateLists } from './list-assets.ts'

const [mode, site, snapshot] = process.argv.slice(2)
if (!['all', 'corrections'].includes(mode) || !site) throw new Error('需要 all 或 corrections 和发布目录')
await generateLists(site, mode === 'all', snapshot)
