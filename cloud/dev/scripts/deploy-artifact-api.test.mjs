import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  activeRevision,
  ARTIFACT_CANDIDATE_TAG,
  candidateUpdateArguments,
  deployArtifactApi,
  expectedEnvironment,
  hasLegacyWriteToken,
  parseArguments,
  revisionEnvironment,
  revisionSecretEnvironment,
  taggedRevision
} from './deploy-artifact-api.mjs'
import {
  deploymentOrigin,
  smokeArtifactCandidate,
  smokeArtifactDomains
} from './smoke-artifact-deployment.mjs'
import { deployGitHubOidcArtifactApi } from './deploy-github-oidc-artifact-api.mjs'

const IMAGE = `us-central1-docker.pkg.dev/project/orca-cloud/api@sha256:${'a'.repeat(64)}`
const CONFIG = {
  'allow-skill-shape-bootstrap': 'false',
  project: 'project',
  region: 'us-central1',
  service: 'orca-cloud-api',
  image: IMAGE,
  'api-origin': 'https://cloud-api.example.com',
  'artifact-bucket': 'example-artifacts',
  'artifact-max-bytes': '10485760',
  'artifact-ttl-hours': '720',
  'auth-origin': 'https://login.example.com',
  'cloud-run-cpu': '1',
  'cloud-run-memory': '512Mi',
  'cloudsql-instance': 'project:us-central1:orca-cloud-auth-db',
  'cors-origins': 'https://share.example.com',
  environment: 'production',
  'max-instances': '20',
  'min-instances': '0',
  'service-account': 'orca-cloud-api@project.iam.gserviceaccount.com',
  'share-origin': 'https://share.example.com',
  'share-client-id': 'orca-share',
  'share-host-aliases': '',
  'skill-package-bucket': 'example-skill-packages',
  'skill-package-download-enabled': 'false',
  'skill-package-download-ttl-seconds': '300',
  'skill-package-finalize-concurrency': '2',
  'skill-package-max-compressed-bytes': '41943040',
  'skill-package-max-packages-per-tenant': '1000',
  'skill-package-max-pending-uploads-per-user': '4',
  'skill-package-max-stored-bytes-per-tenant': '2147483648',
  'skill-package-upload-enabled': 'false',
  'skill-package-upload-ttl-seconds': '900',
  'skill-remote-install-enabled': 'false',
  'skill-sharing-enabled': 'false',
  'skills-database-secret': 'orca-cloud-skills-database-url',
  'usercontent-origin': 'https://content.example.dev'
}

test('validates immutable deploy inputs and canonical origins', () => {
  const argv = Object.entries(CONFIG).flatMap(([key, value]) => [`--${key}`, value])
  assert.deepEqual(parseArguments(argv), CONFIG)
  assert.throws(() => parseArguments(argumentsFor({ image: 'api:latest' })), /immutable sha256/)
  assert.throws(() => parseArguments(argumentsFor({ 'api-origin': 'http://cloud-api.example.com' })), /HTTPS origin/)
  assert.throws(() => parseArguments(argumentsFor({ service: 'Invalid' })), /invalid Cloud Run service name/)
  assert.throws(() => parseArguments([...argv, '--service', 'duplicate']), /duplicate --service/)
  assert.throws(() => parseArguments([...argv, '--unexpected', 'value']), /unknown --unexpected/)
  assert.throws(() => parseArguments(argumentsFor({ service: `api-${'a'.repeat(42)}` })), /candidate tag space/)
  assert.throws(() => parseArguments(argumentsFor({ 'artifact-max-bytes': '0' })), /positive integer/)
  assert.throws(() => parseArguments(argumentsFor({ 'skill-sharing-enabled': 'yes' })), /true or false/)
  assert.throws(() => parseArguments(argumentsFor({ 'allow-skill-shape-bootstrap': 'yes' })), /true or false/)
  assert.throws(() => parseArguments(argumentsFor({ 'max-instances': '0', 'min-instances': '1' })), /at least/)
  assert.throws(() => parseArguments(argumentsFor({ 'service-account': 'other@example.iam.gserviceaccount.com' })), /deployment project/)
  assert.throws(() => parseArguments(argumentsFor({ 'cloudsql-instance': 'other:us-central1:db' })), /project and region/)
  assert.throws(() => parseArguments(argumentsFor({ environment: 'local' })), /staging or production/)
  assert.throws(() => parseArguments(argumentsFor({ 'share-host-aliases': 'https://alias.example.com' })), /invalid share host alias/)
  assert.equal(deploymentOrigin('https://share.example.com/'), 'https://share.example.com')
  assert.throws(() => deploymentOrigin('https://share.example.com/path'))
})

test('injects only the bounded GitHub OIDC owner credential', async () => {
  const argv = Object.entries(CONFIG).flatMap(([key, value]) => [`--${key}`, value])
  let received
  await deployGitHubOidcArtifactApi(argv, {
    requestTokens: async (origin) => {
      assert.equal(origin, CONFIG['auth-origin'])
      return { owner: { accessToken: 'bounded-owner' } }
    },
    deploy: async (config, operations, credentials) => {
      received = { config, operations, credentials }
    }
  })
  assert.deepEqual(received, {
    config: CONFIG,
    operations: {},
    credentials: { ownerToken: 'bounded-owner' }
  })
})

test('reads literal and secret revision environments and detects the retired write secret', () => {
  const revision = revisionState('image', {
    environment: [
      { name: 'ORCA_SHARE_BASE_URL', value: 'https://share.example.com' },
      { name: 'ORCA_SHARE_HOST_ALIASES' },
      skillsDatabaseSecret()
    ]
  })
  assert.deepEqual(revisionEnvironment(revision), {
    ORCA_SHARE_BASE_URL: 'https://share.example.com',
    ORCA_SHARE_HOST_ALIASES: ''
  })
  assert.deepEqual(revisionSecretEnvironment(revision), {
    ORCA_SKILLS_DATABASE_URL: { name: CONFIG['skills-database-secret'], key: 'latest' }
  })
  assert.throws(
    () =>
      revisionEnvironment(revisionState('image', {
        environment: [{ name: 'DATABASE_URL', valueFrom: { secretKeyRef: { name: 'database' } } }]
      })),
    /malformed secret-backed environment entry/
  )
  assert.equal(
    hasLegacyWriteToken({
      spec: { template: { spec: { containers: [{ env: [{ name: 'ORCA_ARTIFACT_WRITE_TOKEN' }] }] } } }
    }),
    true
  )
  assert.equal(hasLegacyWriteToken({ spec: { template: { containers: [{ env: [] }] } } }), false)
  assert.throws(() => hasLegacyWriteToken({}), /malformed container environment state/)
  assert.throws(() =>
    hasLegacyWriteToken({
      spec: { template: { containers: [{ env: [{ name: 'DUPLICATE' }, { name: 'DUPLICATE' }] }] } }
    })
  )
})

test('builds an atomic candidate update for the full Terraform runtime contract', () => {
  const args = candidateUpdateArguments(CONFIG)
  assert.ok(args.includes('--no-traffic'))
  assert.equal(valueAfter(args, '--max'), CONFIG['max-instances'])
  assert.equal(valueAfter(args, '--max-instances'), CONFIG['max-instances'])
  assert.equal(
    valueAfter(args, '--set-secrets'),
    `ORCA_SKILLS_DATABASE_URL=${CONFIG['skills-database-secret']}:latest`
  )
  const environment = valueAfter(args, '--set-env-vars')
  assert.ok(environment.startsWith('^@^'))
  assert.deepEqual(
    Object.fromEntries(environment.slice(3).split('@').map((entry) => entry.split(/=(.*)/s, 2))),
    expectedEnvironment(CONFIG)
  )
  assert.doesNotMatch(environment, /ORCA_ARTIFACT_WRITE_TOKEN/)
  assert.equal(valueAfter(args, '--set-cloudsql-instances'), CONFIG['cloudsql-instance'])
  for (const terraformOwnedFlag of [
    '--service-account',
    '--min-instances',
    '--cpu',
    '--memory',
    '--cpu-throttling'
  ]) {
    assert.ok(!args.includes(terraformOwnedFlag))
  }
})

test('requires one revision with all canonical traffic and validates candidate tags', () => {
  const service = serviceState('api-00001-old', new Map([[ARTIFACT_CANDIDATE_TAG, 'api-00002-new']]))
  assert.equal(activeRevision(service), 'api-00001-old')
  assert.deepEqual(taggedRevision(service), {
    origin: 'https://artifact-candidate---api-hash-uc.a.run.app',
    revision: 'api-00002-new'
  })
  assert.throws(() => activeRevision({ status: { traffic: [{ percent: 50 }, { percent: 50 }] } }))
  assert.throws(() =>
    taggedRevision({
      status: {
        traffic: [
          {
            tag: ARTIFACT_CANDIDATE_TAG,
            revisionName: 'api-00002-new',
            url: 'https://candidate.example.com'
          }
        ]
      }
    })
  )
})

test('smokes candidate and all three canonical domain boundaries', async () => {
  const requests = []
  const fetchImpl = async (url) => {
    requests.push(url)
    const parsed = new URL(url)
    if (parsed.pathname === '/health') {
      if (parsed.hostname === 'content.example.dev') return json(404, { code: 'not_found' })
      return json(200, { ok: true, service: 'orca-cloud-api' })
    }
    if (parsed.pathname === '/v1/artifacts') return json(401, { code: 'invalid_access_token' })
    if (parsed.pathname === '/') {
      if (parsed.hostname === 'share.example.com') {
        return new Response(
          'Sign in with Orca\nconst authBaseUrl = "https://login.example.com"\nconst clientId = "orca-share"'
        )
      }
      return json(200, { ok: true, service: 'orca-cloud-api' })
    }
    if (parsed.pathname.startsWith('/usercontent/')) {
      return json(404, {
        code: parsed.hostname === 'content.example.dev' ? 'artifact_not_found' : 'not_found'
      })
    }
    throw new Error(`unexpected request ${url}`)
  }

  await smokeArtifactCandidate(
    {
      candidateOrigin: 'https://candidate---api-hash-uc.a.run.app',
      usercontentOrigin: 'https://content.example.dev'
    },
    fetchImpl
  )
  await smokeArtifactDomains(
    {
      apiOrigin: 'https://cloud-api.example.com',
      authOrigin: 'https://login.example.com',
      shareOrigin: 'https://share.example.com',
      shareClientId: 'orca-share',
      usercontentOrigin: 'https://content.example.dev'
    },
    fetchImpl
  )
  assert.equal(requests.length, 11)
})

test('authenticated canonical smoke exercises the lifecycle and always cleans up', async () => {
  const successful = authenticatedFetch()
  await smokeArtifactDomains(canonicalSmokeConfig(), successful.fetchImpl, 'short-lived-token')
  assert.equal(successful.state.exists, false)
  assert.ok(successful.state.methods.includes('PUT'))
  assert.ok(successful.state.methods.includes('DELETE'))

  const failing = authenticatedFetch({ failViewer: true })
  await assert.rejects(
    smokeArtifactDomains(canonicalSmokeConfig(), failing.fetchImpl, 'short-lived-token'),
    /viewer status/
  )
  assert.equal(failing.state.exists, false)
  assert.ok(failing.state.methods.includes('DELETE'))
})

test('smokes the candidate before promotion and canonical domains after promotion', async () => {
  const harness = deploymentHarness()
  const result = await deployArtifactApi(CONFIG, harness.operations)

  assert.deepEqual(result, { previousRevision: 'api-00001-old', revision: 'api-00002-new' })
  assert.equal(harness.state.activeRevision, 'api-00002-new')
  assert.deepEqual(harness.state.tags, new Map())
  assert.deepEqual(harness.state.deleted, ['api-00000-stale'])
  assert.deepEqual(harness.state.events, [
    'remove:artifact-candidate',
    'delete:api-00000-stale',
    'deploy',
    'candidate-smoke:api-00001-old',
    'promote:api-00002-new',
    'canonical-smoke:api-00002-new',
    'remove:artifact-candidate'
  ])
})

test('moves only from the reviewed API maximum predecessor', async () => {
  const config = {
    ...CONFIG,
    'max-instances': '10',
    'max-instances-predecessor': '20'
  }
  const harness = deploymentHarness({ servingMaxInstances: '20', candidateMaxInstances: '10' })
  await deployArtifactApi(config, harness.operations)
  assert.equal(harness.state.activeRevision, 'api-00002-new')

  const unreviewed = deploymentHarness({ servingMaxInstances: '30', candidateMaxInstances: '10' })
  await assert.rejects(
    deployArtifactApi(config, unreviewed.operations),
    /not the desired or reviewed predecessor/
  )
  assert.deepEqual(unreviewed.state.events, [])
})

test('cleans a failed candidate without moving canonical traffic', async () => {
  const failure = new Error('candidate smoke failed')
  const harness = deploymentHarness({ candidateFailure: failure })
  await assert.rejects(deployArtifactApi(CONFIG, harness.operations), failure)

  assert.equal(harness.state.activeRevision, 'api-00001-old')
  assert.deepEqual(harness.state.tags, new Map())
  assert.deepEqual(harness.state.deleted, ['api-00000-stale', 'api-00002-new'])
  assert.ok(!harness.state.events.some((event) => event.startsWith('promote:')))
  assert.ok(!harness.state.events.some((event) => event.startsWith('canonical-smoke:')))
})

test('refuses a candidate that retains the retired write secret', async () => {
  const harness = deploymentHarness({ legacyCandidateWriteToken: true })
  await assert.rejects(deployArtifactApi(CONFIG, harness.operations), /retains the legacy artifact write token/)
  assert.equal(harness.state.activeRevision, 'api-00001-old')
  assert.ok(harness.state.deleted.includes('api-00002-new'))
})

test('refuses candidate environment drift outside the Terraform-owned set', async () => {
  const harness = deploymentHarness({ extraCandidateEnvironment: true })
  await assert.rejects(deployArtifactApi(CONFIG, harness.operations), /differs from the Terraform-owned set/)
  assert.equal(harness.state.activeRevision, 'api-00001-old')
})

test('refuses Terraform runtime drift before creating or promoting a candidate', async () => {
  const serving = deploymentHarness({ servingRuntimeDrift: true })
  await assert.rejects(
    deployArtifactApi(CONFIG, serving.operations),
    /serving revision Cloud Run shape differs/
  )
  assert.deepEqual(serving.state.events, [])

  const candidate = deploymentHarness({ candidateRuntimeDrift: true })
  await assert.rejects(
    deployArtifactApi(CONFIG, candidate.operations),
    /candidate revision Cloud Run shape differs/
  )
  assert.equal(candidate.state.activeRevision, 'api-00001-old')
  assert.ok(candidate.state.deleted.includes('api-00002-new'))
})

test('bootstraps only the exact pre-skill serving shape when explicitly allowed', async () => {
  const config = { ...CONFIG, 'allow-skill-shape-bootstrap': 'true' }
  const harness = deploymentHarness({ servingPreSkillShape: true })
  const result = await deployArtifactApi(config, harness.operations)

  assert.deepEqual(result, { previousRevision: 'api-00001-old', revision: 'api-00002-new' })
  assert.equal(harness.state.activeRevision, 'api-00002-new')

  const strict = deploymentHarness({ servingPreSkillShape: true })
  await assert.rejects(
    deployArtifactApi(CONFIG, strict.operations),
    /serving revision secret references differ/
  )
  assert.deepEqual(strict.state.events, [])

  const drifted = deploymentHarness({ servingPreSkillShape: true, servingRuntimeDrift: true })
  await assert.rejects(
    deployArtifactApi(config, drifted.operations),
    /serving revision secret references differ/
  )
  assert.deepEqual(drifted.state.events, [])
})

test('rolls back, re-smokes canonical domains, and deletes a bad promoted revision', async () => {
  const failure = new Error('canonical smoke failed')
  const harness = deploymentHarness({ canonicalFailures: [failure] })
  await assert.rejects(deployArtifactApi(CONFIG, harness.operations), failure)

  assert.equal(harness.state.activeRevision, 'api-00001-old')
  assert.deepEqual(harness.state.tags, new Map())
  assert.deepEqual(harness.state.deleted, ['api-00000-stale', 'api-00002-new'])
  assert.deepEqual(
    harness.state.events.filter((event) => event.startsWith('canonical-smoke:')),
    ['canonical-smoke:api-00002-new', 'canonical-smoke:api-00001-old']
  )
})

test('rolls back when promotion reports failure after moving traffic', async () => {
  const harness = deploymentHarness({ promotionFailure: new Error('gcloud disconnected') })
  await assert.rejects(deployArtifactApi(CONFIG, harness.operations), /gcloud disconnected/)
  assert.equal(harness.state.activeRevision, 'api-00001-old')
  assert.ok(harness.state.events.includes('canonical-smoke:api-00001-old'))
  assert.ok(harness.state.deleted.includes('api-00002-new'))
})

test('reports both deployment and rollback smoke failures', async () => {
  const harness = deploymentHarness({
    canonicalFailures: [new Error('new revision failed'), new Error('rollback target failed')]
  })
  await assert.rejects(
    deployArtifactApi(CONFIG, harness.operations),
    (error) => error instanceof AggregateError && error.errors.length === 2
  )
  assert.equal(harness.state.activeRevision, 'api-00001-old')
})

test('artifact workflows serialize immutable candidate deployments for all canonical domains', () => {
  for (const environment of ['staging', 'production']) {
    const workflow = readFileSync(
      fileURLToPath(
        new URL(`../../../.github/workflows/cloud-deploy-${environment}.yml`, import.meta.url)
      ),
      'utf8'
    )
    const terraform = readFileSync(
      fileURLToPath(new URL(`../../infra/terraform/environments/${environment}.tfvars`, import.meta.url)),
      'utf8'
    )
    const terraformVariables = readFileSync(
      fileURLToPath(new URL('../../infra/terraform/variables.tf', import.meta.url)),
      'utf8'
    )
    assert.match(
      workflow,
      environment === 'staging'
        ? /concurrency:\n\s+group: deploy-artifacts-staging/
        : /concurrency:\n\s+group: production-cloud-sql-rollout/
    )
    assert.match(workflow, /cancel-in-progress: false/)
    assert.match(
      workflow,
      environment === 'staging'
        ? /deploy-staging-artifact-api\.mjs/
        : /deploy-github-oidc-artifact-api\.mjs/
    )
    assert.match(workflow, /@\$\{API_DIGEST\}/)
    assert.match(workflow, /--api-origin "\$\{API_BASE_URL\}"/)
    assert.match(
      workflow,
      /--allow-skill-shape-bootstrap "\$\{ALLOW_SKILL_SHAPE_BOOTSTRAP\}"/
    )
    assert.match(workflow, /--artifact-bucket "\$\{ARTIFACT_BUCKET\}"/)
    assert.match(workflow, /--artifact-max-bytes "\$\{ARTIFACT_MAX_BYTES\}"/)
    assert.match(workflow, /--artifact-ttl-hours "\$\{ARTIFACT_TTL_HOURS\}"/)
    assert.match(workflow, /--cors-origins "\$\{CORS_ORIGINS\}"/)
    assert.match(workflow, /--environment "\$\{ENVIRONMENT\}"/)
    assert.match(workflow, /--service-account "\$\{API_SERVICE_ACCOUNT\}"/)
    assert.match(workflow, /--cloudsql-instance "\$\{CLOUDSQL_INSTANCE\}"/)
    assert.match(workflow, /--skill-package-bucket "\$\{SKILL_PACKAGE_BUCKET\}"/)
    assert.match(workflow, /--skill-package-download-enabled "\$\{SKILL_PACKAGE_DOWNLOAD_ENABLED\}"/)
    assert.match(workflow, /--skill-package-upload-enabled "\$\{SKILL_PACKAGE_UPLOAD_ENABLED\}"/)
    assert.match(workflow, /--skill-remote-install-enabled "\$\{SKILL_REMOTE_INSTALL_ENABLED\}"/)
    assert.match(workflow, /--skill-sharing-enabled "\$\{SKILL_SHARING_ENABLED\}"/)
    assert.match(workflow, /--skills-database-secret "\$\{SKILLS_DATABASE_SECRET\}"/)
    assert.match(workflow, /--share-host-aliases "\$\{SHARE_HOST_ALIASES\}"/)
    assert.doesNotMatch(workflow, /ARTIFACT_SMOKE_ACCESS_TOKEN/)
    assert.match(workflow, /ORCA_CLOUD_SHARE_REDIRECT_URIS/)
    assert.match(workflow, /gcloud run revisions describe "\$\{AUTH_REVISION\}"/)
    assert.match(workflow, /--share-origin "\$\{SHARE_BASE_URL\}"/)
    assert.match(workflow, /--usercontent-origin "\$\{USERCONTENT_BASE_URL\}"/)
    assert.match(
      workflow,
      new RegExp(`${terraformString(terraform, 'name_prefix')}-skill-storage-monitor`)
    )
    assert.match(workflow, /gcloud run jobs describe "\$\{MONITOR_JOB\}"/)
    assert.match(workflow, /gcloud run jobs update "\$\{MONITOR_JOB\}"[\s\S]*--image "\$\{API_IMAGE\}"/)
    assert.doesNotMatch(workflow, /gcloud run deploy/)
    assert.doesNotMatch(workflow, /apps\/auth\/Dockerfile|AUTH_IMAGE/)
    assertWorkflowEnvironment(workflow, {
      API_BASE_URL: terraformString(terraform, 'api_base_url'),
      API_SERVICE_ACCOUNT: `${terraformString(terraform, 'name_prefix')}-api@${terraformString(terraform, 'project_id')}.iam.gserviceaccount.com`,
      ARTIFACT_BUCKET: terraformString(terraform, 'artifact_bucket_name'),
      ARTIFACT_MAX_BYTES: terraformNumber(terraform, 'artifact_max_bytes'),
      ARTIFACT_TTL_HOURS: terraformNumber(terraform, 'artifact_ttl_hours'),
      AUTH_BASE_URL: terraformString(terraform, 'auth_base_url'),
      CLOUDSQL_INSTANCE: `${terraformString(terraform, 'project_id')}:${terraformString(terraform, 'region')}:${terraformString(terraform, 'name_prefix')}-auth-db`,
      CLOUD_RUN_CPU: terraformString(terraform, 'cloud_run_cpu'),
      CLOUD_RUN_MEMORY: terraformString(terraform, 'cloud_run_memory'),
      CORS_ORIGINS: terraformList(terraform, 'api_cors_origins').join(','),
      ENVIRONMENT: terraformString(terraform, 'environment'),
      MAX_INSTANCES: terraformNumber(terraform, 'max_instances'),
      MIN_INSTANCES: terraformNumber(terraform, 'min_instances'),
      SHARE_BASE_URL: terraformString(terraform, 'share_base_url'),
      SHARE_HOST_ALIASES: terraformList(terraform, 'share_host_aliases').join(','),
      SKILLS_DATABASE_SECRET: 'orca-cloud-skills-database-url',
      SKILL_PACKAGE_BUCKET: terraformString(terraform, 'skill_package_bucket_name'),
      SKILL_PACKAGE_DOWNLOAD_ENABLED: terraformBoolean(terraform, 'skill_package_download_enabled'),
      SKILL_PACKAGE_DOWNLOAD_TTL_SECONDS: terraformVariableDefault(
        terraformVariables,
        'skill_package_download_ttl_seconds'
      ),
      SKILL_PACKAGE_FINALIZE_CONCURRENCY: terraformVariableDefault(
        terraformVariables,
        'skill_package_finalize_concurrency'
      ),
      SKILL_PACKAGE_MAX_COMPRESSED_BYTES: terraformVariableDefault(
        terraformVariables,
        'skill_package_max_compressed_bytes'
      ),
      SKILL_PACKAGE_MAX_PACKAGES_PER_TENANT: terraformNumber(
        terraform,
        'skill_package_max_packages_per_tenant'
      ),
      SKILL_PACKAGE_MAX_PENDING_UPLOADS_PER_USER: terraformNumber(
        terraform,
        'skill_package_max_pending_uploads_per_user'
      ),
      SKILL_PACKAGE_MAX_STORED_BYTES_PER_TENANT: terraformNumber(
        terraform,
        'skill_package_max_stored_bytes_per_tenant'
      ),
      SKILL_PACKAGE_UPLOAD_ENABLED: terraformBoolean(terraform, 'skill_package_upload_enabled'),
      SKILL_PACKAGE_UPLOAD_TTL_SECONDS: terraformVariableDefault(
        terraformVariables,
        'skill_package_upload_ttl_seconds'
      ),
      SKILL_REMOTE_INSTALL_ENABLED: terraformBoolean(terraform, 'skill_remote_install_enabled'),
      SKILL_SHARING_ENABLED: terraformBoolean(terraform, 'skill_sharing_enabled'),
      USERCONTENT_BASE_URL: terraformString(terraform, 'usercontent_base_url')
    })
  }

  for (const environment of ['staging', 'production']) {
    const workflow = readFileSync(
      fileURLToPath(
        new URL(`../../../.github/workflows/cloud-deploy-${environment}.yml`, import.meta.url)
      ),
      'utf8'
    )
    assert.match(
      workflow,
      /bootstrap-skill-shape:\n\s+description: [^\n]+\n\s+required: true\n\s+default: false\n\s+type: boolean/
    )
    assert.match(
      workflow,
      /ALLOW_SKILL_SHAPE_BOOTSTRAP: \$\{\{ inputs\.bootstrap-skill-shape && 'true' \|\| 'false' \}\}/
    )
  }

  const productionWorkflow = readFileSync(
    fileURLToPath(new URL('../../../.github/workflows/cloud-deploy-production.yml', import.meta.url)),
    'utf8'
  )
  assert.match(productionWorkflow, /MAX_INSTANCES_PREDECESSOR: 20/)
  assert.match(
    productionWorkflow,
    /--max-instances-predecessor "\$\{MAX_INSTANCES_PREDECESSOR\}"/
  )
  for (const productionFlag of [
    'SKILL_PACKAGE_DOWNLOAD_ENABLED',
    'SKILL_PACKAGE_UPLOAD_ENABLED',
    'SKILL_REMOTE_INSTALL_ENABLED',
    'SKILL_SHARING_ENABLED'
  ]) {
    assert.match(productionWorkflow, new RegExp(`\\n\\s+${productionFlag}: "true"`))
  }
})

function deploymentHarness({
  candidateFailure,
  canonicalFailures = [],
  extraCandidateEnvironment = false,
  legacyCandidateWriteToken = false,
  promotionFailure,
  servingRuntimeDrift = false,
  candidateRuntimeDrift = false,
  servingPreSkillShape = false,
  servingMaxInstances = CONFIG['max-instances'],
  candidateMaxInstances = CONFIG['max-instances']
} = {}) {
  const state = {
    activeRevision: 'api-00001-old',
    tags: new Map([[ARTIFACT_CANDIDATE_TAG, 'api-00000-stale']]),
    revisions: new Map([
      ['api-00000-stale', IMAGE],
      ['api-00001-old', `registry/api@sha256:${'b'.repeat(64)}`]
    ]),
    deleted: [],
    events: []
  }
  const operations = {
    describeService: () => serviceState(state.activeRevision, state.tags),
    describeRevision: (_config, revision) => {
      const isPreSkillServing = revision === 'api-00001-old' && servingPreSkillShape
      return {
        ...revisionState(state.revisions.get(revision), {
          environment: [
            ...(isPreSkillServing ? preSkillEnvironment() : candidateEnvironment()),
            ...(!isPreSkillServing ? [skillsDatabaseSecret()] : []),
          ...(revision === 'api-00002-new' && extraCandidateEnvironment
            ? [{ name: 'ORCA_UNEXPECTED_DRIFT', value: '1' }]
            : []),
          ...(revision === 'api-00002-new' && legacyCandidateWriteToken
            ? [{ name: 'ORCA_ARTIFACT_WRITE_TOKEN', valueFrom: { secretKeyRef: { name: 'legacy', key: 'latest' } } }]
            : [])
        ],
        serviceAccount:
          (revision === 'api-00001-old' && servingRuntimeDrift) ||
          (revision === 'api-00002-new' && candidateRuntimeDrift)
            ? 'drift@project.iam.gserviceaccount.com'
            : CONFIG['service-account'],
          cloudSql: !isPreSkillServing,
          maxInstances: revision === 'api-00001-old'
            ? servingMaxInstances
            : candidateMaxInstances
        })
      }
    },
    deployCandidate: () => {
      state.events.push('deploy')
      state.revisions.set('api-00002-new', IMAGE)
      state.tags.set(ARTIFACT_CANDIDATE_TAG, 'api-00002-new')
    },
    updateTraffic: (_config, args) => {
      const remove = args.find((argument) => argument.startsWith('--remove-tags='))
      if (remove) {
        const tag = remove.slice('--remove-tags='.length)
        state.events.push(`remove:${tag}`)
        state.tags.delete(tag)
        return
      }
      const promote = args.find((argument) => argument.startsWith('--to-revisions='))
      assert.ok(promote)
      const revision = promote.slice('--to-revisions='.length).split('=')[0]
      state.events.push(`promote:${revision}`)
      state.activeRevision = revision
      if (revision === 'api-00002-new' && promotionFailure) throw promotionFailure
    },
    smokeCandidate: async () => {
      state.events.push(`candidate-smoke:${state.activeRevision}`)
      if (candidateFailure) throw candidateFailure
    },
    smokeCanonical: async () => {
      state.events.push(`canonical-smoke:${state.activeRevision}`)
      const failure = canonicalFailures.shift()
      if (failure) throw failure
    },
    deleteRevision: (_config, revision) => {
      state.events.push(`delete:${revision}`)
      state.deleted.push(revision)
      state.revisions.delete(revision)
    }
  }
  return { operations, state }
}

function serviceState(active, tags) {
  return {
    spec: { template: { spec: { containers: [{ env: candidateEnvironment() }] } } },
    status: {
      traffic: [
        { percent: 100, revisionName: active },
        ...[...tags].map(([tag, revisionName]) => ({
          percent: 0,
          revisionName,
          tag,
          url: `https://${tag}---api-hash-uc.a.run.app`
        }))
      ]
    }
  }
}

function candidateEnvironment() {
  return Object.entries(expectedEnvironment(CONFIG)).map(([name, value]) => ({ name, value }))
}

function preSkillEnvironment() {
  return candidateEnvironment().filter(({ name }) => !name.startsWith('ORCA_SKILL'))
}

function skillsDatabaseSecret() {
  return {
    name: 'ORCA_SKILLS_DATABASE_URL',
    valueFrom: { secretKeyRef: { name: CONFIG['skills-database-secret'], key: 'latest' } }
  }
}

function revisionState(
  image,
  {
    environment = [...candidateEnvironment(), skillsDatabaseSecret()],
    serviceAccount = CONFIG['service-account'],
    cloudSql = true,
    maxInstances = CONFIG['max-instances']
  } = {}
) {
  const annotations = {
    'autoscaling.knative.dev/minScale': CONFIG['min-instances'],
    'autoscaling.knative.dev/maxScale': maxInstances,
    'run.googleapis.com/cpu-throttling': 'true'
  }
  if (cloudSql) annotations['run.googleapis.com/cloudsql-instances'] = CONFIG['cloudsql-instance']
  return {
    metadata: {
      annotations
    },
    spec: {
      serviceAccountName: serviceAccount,
      volumes: [],
      containers: [
        {
          image,
          env: environment,
          ports: [{ containerPort: 8080, name: 'http1' }],
          volumeMounts: [],
          resources: {
            limits: { cpu: CONFIG['cloud-run-cpu'], memory: CONFIG['cloud-run-memory'] }
          }
        }
      ]
    }
  }
}

function json(status, body) {
  return Response.json(body, { status })
}

function argumentsFor(overrides) {
  return Object.entries({ ...CONFIG, ...overrides }).flatMap(([key, value]) => [`--${key}`, value])
}

function canonicalSmokeConfig() {
  return {
    apiOrigin: CONFIG['api-origin'],
    authOrigin: CONFIG['auth-origin'],
    shareOrigin: CONFIG['share-origin'],
    shareClientId: CONFIG['share-client-id'],
    usercontentOrigin: CONFIG['usercontent-origin']
  }
}

function authenticatedFetch({ failViewer = false } = {}) {
  const slug = 'authenticated-smoke-slug'
  const state = { content: 'Authenticated deployment smoke', exists: false, methods: [] }
  const fetchImpl = async (url, init = {}) => {
    const parsed = new URL(url)
    const method = init.method ?? 'GET'
    state.methods.push(method)
    const authorized = init.headers?.authorization === 'Bearer short-lived-token'

    if (parsed.pathname === '/health') {
      if (parsed.hostname === 'content.example.dev') return json(404, { code: 'not_found' })
      return json(200, { ok: true, service: 'orca-cloud-api' })
    }
    if (parsed.pathname === '/' && parsed.hostname === 'share.example.com') {
      return new Response(
        'Sign in with Orca\nconst authBaseUrl = "https://login.example.com"\nconst clientId = "orca-share"'
      )
    }
    if (parsed.pathname === '/v1/artifacts' && !authorized) {
      return json(401, { code: 'invalid_access_token' })
    }
    if (parsed.pathname === '/v1/artifacts' && method === 'POST') {
      state.exists = true
      return json(201, { artifact: { slug }, editToken: 'edit-token' })
    }
    if (parsed.pathname === '/v1/artifacts') {
      return json(200, { artifacts: state.exists ? [{ artifact: { slug } }] : [] })
    }
    if (parsed.pathname === `/v1/artifacts/${slug}` && method === 'PUT') {
      state.content = 'Updated authenticated deployment smoke'
      return json(200, { artifact: { slug } })
    }
    if (parsed.pathname === `/v1/artifacts/${slug}` && method === 'DELETE') {
      state.exists = false
      return new Response(null, { status: 204 })
    }
    if (parsed.pathname === `/a/${slug}`) {
      if (failViewer && state.exists) return new Response('failed', { status: 500 })
      return state.exists ? new Response('<iframe></iframe>') : new Response('missing', { status: 404 })
    }
    if (parsed.pathname === `/usercontent/${slug}/artifact.html`) {
      return state.exists ? new Response(state.content) : json(404, { code: 'artifact_not_found' })
    }
    if (parsed.pathname.startsWith('/usercontent/')) {
      return json(404, {
        code: parsed.hostname === 'content.example.dev' ? 'artifact_not_found' : 'not_found'
      })
    }
    throw new Error(`unexpected request ${method} ${url}`)
  }
  return { fetchImpl, state }
}

function assertWorkflowEnvironment(workflow, expected) {
  for (const [name, value] of Object.entries(expected)) {
    const rendered = value === '' ? '""' : `(?:"${escapeRegex(value)}"|${escapeRegex(value)})`
    assert.match(workflow, new RegExp(`\\n\\s+${name}: ${rendered}(?:\\n|$)`))
  }
}

function terraformString(content, name) {
  return new RegExp(`^${name}\\s*=\\s*"([^"]*)"`, 'm').exec(content)?.[1] ?? ''
}

function terraformNumber(content, name) {
  const value = new RegExp(`^${name}\\s*=\\s*([0-9]+)`, 'm').exec(content)?.[1]
  assert.ok(value, `${name} is missing from Terraform`)
  return value
}

function terraformBoolean(content, name) {
  const value = new RegExp(`^${name}\\s*=\\s*(true|false)`, 'm').exec(content)?.[1]
  assert.ok(value, `${name} is missing from Terraform`)
  return value
}

function terraformVariableDefault(content, name) {
  const block = new RegExp(`variable "${name}" \\{([\\s\\S]*?)\\n\\}`, 'm').exec(content)?.[1]
  assert.ok(block, `${name} variable is missing from Terraform`)
  const value = /^\s*default\s*=\s*([0-9]+|true|false|"[^"]*")/m.exec(block)?.[1]
  assert.ok(value, `${name} default is missing from Terraform`)
  return value.replace(/^"|"$/g, '')
}

function terraformList(content, name) {
  const value = new RegExp(`^${name}\\s*=\\s*\\[([^\\]]*)\\]`, 'm').exec(content)?.[1]
  if (value === undefined) return []
  return [...value.matchAll(/"([^"]+)"/g)].map((match) => match[1])
}

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function valueAfter(values, flag) {
  const index = values.indexOf(flag)
  assert.notEqual(index, -1, `${flag} is missing`)
  return values[index + 1]
}
