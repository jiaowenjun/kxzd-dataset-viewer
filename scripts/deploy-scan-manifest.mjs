import { readFileSync, writeFileSync } from 'node:fs'

// Full deployments may reuse a previous scan directory when the new manifest
// identifies the same original bytes. The caller still verifies those bytes
// on the server before switching the site.
export function deploymentScans(previous, next) {
  const oldPages = new Map(previous.pages.map(entry => [entry.page, entry]))
  const paths = new Set()
  let reusable = true
  const checks = next.pages.map(entry => {
    const page = entry.page
    const relativePath = `${String(Math.floor(page / 100)).padStart(3, '0')}/kwyd-${String(page).padStart(5, '0')}.jpg`
    if (!Number.isInteger(page) || page <= 0 ||
        entry.original !== 'images/original/' + relativePath ||
        paths.has(relativePath) || !/^[a-f0-9]{64}$/.test(entry.sha256))
      throw new Error('无效的原图路径或摘要')
    paths.add(relativePath)
    const old = oldPages.get(page)
    if (!old || old.original !== entry.original || old.sha256 !== entry.sha256 ||
        old.width !== entry.width || old.height !== entry.height) reusable = false
    return entry.sha256 + '  ' + relativePath
  })
  if (!checks.length) throw new Error('发布清单没有扫描图')
  return { reusable, checks: checks.join('\n') + '\n' }
}

if (import.meta.main) {
  const [before, after, output] = process.argv.slice(2)
  const { reusable, checks } = deploymentScans(
    JSON.parse(readFileSync(before, 'utf8')),
    JSON.parse(readFileSync(after, 'utf8')),
  )
  writeFileSync(output, checks)
  console.log(reusable ? '1' : '0')
}
