import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

const workflowRoot = new URL('../../../.github/workflows/', import.meta.url)
const fixedProductionWorkflows = [
  'cloud-deploy-production.yml',
  'cloud-deploy-auth-production.yml',
  'cloud-deploy-relay-fence-broker.yml',
  'cloud-deploy-relay-production-capacity.yml',
  'cloud-deploy-relay-production-director.yml',
  'cloud-deploy-relay-production-multi-target.yml',
  'cloud-deploy-relay-production.yml',
  'cloud-monitor-relay-production.yml'
]
const conditionalProductionWorkflows = [
  'cloud-deploy-relay-asia-topology.yml',
  'cloud-operate-relay-asia-admission.yml'
]

const serviceCapScripts = [
  'dev/scripts/deploy-artifact-api.mjs',
  'dev/scripts/deploy-auth-cloud-run.mjs',
  'dev/scripts/deploy-relay-blue-green.mjs'
]

function concurrencyBlock(file) {
  const workflow = readFileSync(new URL(file, workflowRoot), 'utf8')
  const block = workflow.match(/^concurrency:\n(?<body>(?:  .*\n)+)/m)?.groups?.body
  assert.ok(block, `${file} must declare concurrency`)
  return block
}

test('serializes every production Cloud SQL rollout candidate under one lock', () => {
  for (const file of fixedProductionWorkflows) {
    const block = concurrencyBlock(file)
    assert.match(block, /^  group: production-cloud-sql-rollout$/m, file)
    assert.match(block, /^  cancel-in-progress: false$/m, file)
    assert.equal((block.match(/^  group:/gm) ?? []).length, 1, file)
  }
})

test('budgets tagged Cloud Run candidates outside the service-wide instance cap', () => {
  for (const file of serviceCapScripts) {
    const script = readFileSync(new URL(`../../${file}`, import.meta.url), 'utf8')
    assert.match(script, /'--no-traffic'/, file)
    assert.match(script, /'--max'/, file)
  }
  const budget = readFileSync(
    new URL('../../dev/scripts/relay-cloud-sql-connection-budget.mjs', import.meta.url),
    'utf8'
  )
  assert.match(budget, /directly addressable tagged revisions outside service-level caps/)
  assert.match(
    budget,
    /apiCandidate: retainedDirectorRollback \+ inputs\.apiInstances \* inputs\.apiPoolMax/
  )
  const director = readFileSync(new URL('cloud-deploy-relay-production-director.yml', workflowRoot), 'utf8')
  const capacity = readFileSync(new URL('cloud-deploy-relay-production-capacity-job.yml', workflowRoot), 'utf8')
  const asia = readFileSync(new URL('cloud-operate-relay-asia-admission.yml', workflowRoot), 'utf8')
  assert.match(director, /--max-instances "\$\{DIRECTOR_MAX_INSTANCES\}"/)
  assert.match(capacity, /--max-instances 5/)
  assert.match(asia, /--max-instances "\$\{DIRECTOR_MAX_INSTANCES\}"/)
})

test('uses the same production lock for environment-selectable Asia workflows', () => {
  const exactGroup = "${{ inputs.environment == 'production' && 'production-cloud-sql-rollout' || 'relay-staging-mutation' }}"
  for (const file of conditionalProductionWorkflows) {
    const block = concurrencyBlock(file)
    assert.equal(block.match(/^  group: (.+)$/m)?.[1], exactGroup, file)
    assert.match(block, /^  cancel-in-progress: false$/m, file)
    assert.equal((block.match(/^  group:/gm) ?? []).length, 1, file)
  }
})
