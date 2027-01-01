import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { deploymentScans } from '../../../scripts/deploy-scan-manifest.mjs'
import { generatedDataDir } from '../scripts/paths.ts'

const script = fileURLToPath(new URL('../../../scripts/deploy-txy.sh', import.meta.url))
const prune = fileURLToPath(new URL('../../../scripts/prune-txy-releases.sh', import.meta.url))

function run(args: string[]) {
  return spawnSync('bash', [script, ...args], { encoding: 'utf8' })
}

test('txy deployment script parses and documents its default fast mode', () => {
  const syntax = spawnSync('bash', ['-n', script], { encoding: 'utf8' })
  assert.equal(syntax.status, 0, syntax.stderr)

  const help = run(['--help'])
  assert.equal(help.status, 0, help.stderr)
  assert.match(help.stdout, /前端快速部署/)
  assert.match(help.stdout, /完整发布/)
})

test('full deployment requires an explicit semantic version before touching deployment state', () => {
  const result = run(['--full'])
  assert.equal(result.status, 2)
  assert.match(result.stderr, /完整发布需通过 --version/)
})

test('deployment rejects a dataset checkout on the internal disk', () => {
  const result = run(['--fast', '--data-dir', '/tmp'])
  assert.equal(result.status, 2)
  assert.match(result.stderr, /数据 checkout 必须位于外置卷/)
})

test('remote release lookup streams its script over stdin for macOS Bash compatibility', () => {
  const source = readFileSync(script, 'utf8')
  assert.match(source, /ssh "\$remote" bash -s -- "\$remote_root" "\$site_name" <<'REMOTE' > "\$previous_file"/)
  assert.match(source, /previous=\$\(cat "\$previous_file"\)/)
  assert.match(source, /if \[\[ "\$current" == "\$release" \]\]; then/)
})

test('SSH preserves switch paths with or without a separate scan target', () => {
  const source = readFileSync(script, 'utf8')
  const command = source.split('\nswitched=1\n')[1].match(/bash -s -- (.+) <<'REMOTE'\nset -eu\n([^\n]+)/)!
  // SSH joins argv and the remote shell splits it again, dropping empty arguments.
  for (const target of ['', '/root/scans/data']) {
    const result = spawnSync('bash', ['-c', [
      'remote_root=/root remote_tmp=/upload remote_release=/new site_name=viewer previous=/old scan_target="$1"',
      'set -- ' + command[1],
      'bash -s -- $* <<\'REMOTE\'',
      'set -eu', command[2],
      'printf "%s\\n" "$root" "$tmp" "$release" "$site" "$previous" "$scan_target"',
      'REMOTE',
    ].join('\n'), 'test', target], { encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout, ['/root', '/upload', '/new', '/root/viewer', '/old', target, ''].join('\n'))
  }
})

test('default generated data cache follows the reading range and honors an explicit refresh', () => {
  const source = readFileSync(script, 'utf8')
  assert.match(source, /FIRST_READING_PAGE/)
  assert.ok(source.includes('var/generated/$scan_id/from-$first_reading_page'))
  assert.match(source, /generated_override=\$\{DATASET_GENERATED_DIR:-\}/)
  assert.match(source, /if \[\[ -n \$generated_override \|\| ! -s \$generated_dir\/search-data\.json/)
})

test('pruning requires a live target and valid rollback, then removes only completed older releases', t => {
  mkdirSync(generatedDataDir(), { recursive: true })
  const root = realpathSync(mkdtempSync(join(generatedDataDir(), 'txy-prune-')))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const releases = join(root, 'releases')
  const scans = join(root, 'scans')
  mkdirSync(scans)
  function release(day: string) {
    const dir = join(releases, `202601${day}T000000Z-v1.0.0-abc1234`)
    mkdirSync(join(dir, 'images'), { recursive: true })
    symlinkSync(scans, join(dir, 'images/original'))
    writeFileSync(join(dir, 'manifest.json'), '{}')
    writeFileSync(join(dir, 'index.html'), 'ok')
    return dir
  }
  const old = release('01')
  const previous = release('02')
  const current = release('03')
  const newer = release('04')
  const upload = join(releases, '.upload')
  const partial = join(releases, '20251231T000000Z-incomplete')
  const linked = join(releases, '20251230T000000Z-link')
  mkdirSync(upload)
  mkdirSync(partial)
  symlinkSync(scans, linked)
  symlinkSync(current, join(root, 'site'))
  // macOS lacks the Linux flock command. Lock the same inherited descriptor.
  if (process.platform === 'darwin') {
    writeFileSync(join(root, 'flock'), [
      '#!/usr/bin/env python3', 'import fcntl, sys',
      'assert sys.argv[1:] == ["-x", "9"]', 'fcntl.flock(9, fcntl.LOCK_EX)',
    ].join('\n'), { mode: 0o755 })
  }
  const clean = (live: string, rollback: string) => spawnSync('bash', [prune, root, 'site', live, rollback], {
    encoding: 'utf8', env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
  })
  assert.notEqual(clean(newer, previous).status, 0)
  assert.notEqual(clean(current, partial).status, 0)
  assert.ok(existsSync(old))
  const result = clean(current, previous)
  assert.equal(result.status, 0, result.stderr)
  assert.ok(!existsSync(old))
  for (const path of [previous, current, newer, upload, partial, linked, scans]) {
    assert.ok(existsSync(path), path)
  }
})

test('full dataset upgrade can reuse identical scans and verifies their bytes', () => {
  const scan = { page: 342, original: 'images/original/003/kwyd-00342.jpg', width: 1801, height: 3284, sha256: 'a'.repeat(64) }
  const previous = { datasetVersion: 'v0.0.5', pages: [scan] }
  const next = { datasetVersion: 'v0.0.6', pages: [{ ...scan }] }
  assert.deepEqual(deploymentScans(previous, next), { reusable: true, checks: `${scan.sha256}  003/kwyd-00342.jpg\n` })
  assert.equal(deploymentScans(previous, { pages: [{ ...scan, sha256: 'b'.repeat(64) }] }).reusable, false)
  assert.throws(() => deploymentScans(previous, { pages: [{ ...scan, original: '../wrong.jpg' }] }))
  const source = readFileSync(script, 'utf8')
  assert.match(source, /sha256sum --quiet -c -/)
  assert.match(source, /\[\[ \$mode == fast \]\]/)
})
