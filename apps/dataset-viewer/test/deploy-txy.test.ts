import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'

const script = fileURLToPath(new URL('../../../scripts/deploy-txy.sh', import.meta.url))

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

test('default generated data cache follows the reading range and honors an explicit refresh', () => {
  const source = readFileSync(script, 'utf8')
  assert.match(source, /FIRST_READING_PAGE/)
  assert.ok(source.includes('var/generated/$scan_id/from-$first_reading_page'))
  assert.match(source, /generated_override=\$\{DATASET_GENERATED_DIR:-\}/)
  assert.match(source, /if \[\[ -n \$generated_override \|\| ! -s \$generated_dir\/search-data\.json/)
})
