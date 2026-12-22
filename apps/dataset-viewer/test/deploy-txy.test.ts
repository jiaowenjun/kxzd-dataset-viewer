import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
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
