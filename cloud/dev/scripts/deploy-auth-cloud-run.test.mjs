import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  activeRevision,
  assertCandidateRevision,
  assertTerraformRevision,
  authEnvironment,
  candidateUpdateArguments,
  cloudRunTrafficTag,
  deployAuth,
  expectedTerraformRevisionShape,
  literalEnvironment,
  parseArguments,
  revisionImage,
  revisionShape,
  secretEnvironment,
  taggedRevision,
  terraformRevisionShape,
  trafficTags
} from './deploy-auth-cloud-run.mjs'

const CONFIG = {
  project: 'onorca-cloud-staging',
  region: 'us-central1',
  service: 'orca-cloud-auth-staging',
  image: `us-central1-docker.pkg.dev/project/repository/auth@sha256:${'a'.repeat(64)}`,
  'release-id': '123-1-abcdef',
  'public-url': 'https://auth-staging.onorca.dev',
  'desktop-client-id': 'orca-desktop',
  'share-client-id': 'orca-share',
  'share-redirect-uris':
    'https://share-staging.onorca.dev/,https://staging.share.onorca.dev/',
  'propelauth-auth-url': 'https://327993609.propelauthtest.com',
  'propelauth-client-id': '95eacdd000a859afe01ba29b7fc12102',
  'service-account': 'orca-cloud-staging-auth@onorca-cloud-staging.iam.gserviceaccount.com',
  'cloudsql-instance': 'onorca-cloud-staging:us-central1:orca-cloud-staging-auth-db',
  'min-instances': '0',
  'max-instances': '2',
  cpu: '1',
  memory: '512Mi'
}
const GITHUB_SMOKE_CONFIG = {
  'github-smoke-repository': 'stablyai/orca',
  'github-smoke-repository-id': '1183888342',
  'github-smoke-owner-id': '127256420',
  'github-smoke-workflow-ref':
    'stablyai/orca/.github/workflows/cloud-deploy-staging.yml@refs/heads/main',
  'github-smoke-ref': 'refs/heads/main',
  'github-smoke-environment': 'staging',
  'github-smoke-event-name': 'workflow_dispatch'
}

const EXPECTED_ENVIRONMENT = {
  ORCA_CLOUD_PUBLIC_URL: 'https://auth-staging.onorca.dev',
  ORCA_CLOUD_DESKTOP_CLIENT_ID: 'orca-desktop',
  ORCA_CLOUD_SHARE_CLIENT_ID: 'orca-share',
  ORCA_CLOUD_SHARE_REDIRECT_URIS:
    'https://share-staging.onorca.dev/,https://staging.share.onorca.dev/',
  PROPELAUTH_AUTH_URL: 'https://327993609.propelauthtest.com',
  PROPELAUTH_CLIENT_ID: '95eacdd000a859afe01ba29b7fc12102'
}
const SERVING_ENVIRONMENT = {
  ...EXPECTED_ENVIRONMENT,
  ORCA_CLOUD_SHARE_REDIRECT_URIS: 'https://share-staging.onorca.dev/'
}

const SECRET_ENVIRONMENT = {
  DATABASE_URL: { name: 'orca-cloud-auth-database-url', key: 'latest' },
  ORCA_CLOUD_SIGNING_KEY_PEM: { name: 'orca-cloud-auth-signing-key', key: 'latest' },
  PROPELAUTH_API_KEY: { name: 'propelauth-api-key', key: 'latest' },
  PROPELAUTH_CLIENT_SECRET: { name: 'propelauth-client-secret', key: 'latest' }
}

test('parses and validates the complete non-secret auth release stamp', () => {
  const argv = Object.entries(CONFIG).flatMap(([key, value]) => [`--${key}`, value])
  assert.deepEqual(parseArguments(argv), CONFIG)
  assert.deepEqual(authEnvironment(CONFIG), EXPECTED_ENVIRONMENT)
  assert.throws(() => parseArguments(argv.filter((entry) => entry !== '--share-client-id')))
  assert.throws(() => parseArguments([...argv, '--extra']))
  assert.throws(() => parseArguments([...argv, '--unknown', 'value']), /unknown argument/)
  assert.throws(() => parseArguments([...argv, '--project', 'again']), /duplicate argument/)
  assert.throws(() => parseArguments(argv.map((entry) => entry.replace('@sha256:', ':sha-'))), /immutable/)
  assert.throws(() => authEnvironment({ ...CONFIG, 'public-url': 'http://auth.example.com' }))
  assert.throws(() =>
    authEnvironment({ ...CONFIG, 'share-redirect-uris': 'https://share.example.com/#fragment' })
  )
})

test('builds a bounded deterministic candidate tag and a shape-preserving update', () => {
  const tag = cloudRunTrafficTag(CONFIG.service, CONFIG['release-id'])
  assert.match(tag, /^authc-[a-f0-9]{9}$/)
  assert.equal(tag, cloudRunTrafficTag(CONFIG.service, CONFIG['release-id']))
  assert.notEqual(tag, cloudRunTrafficTag(CONFIG.service, 'another-release'))
  assert.throws(() => cloudRunTrafficTag('x'.repeat(40), 'release'))

  const args = candidateUpdateArguments(CONFIG, tag, ['ORCA_CLOUD_ALLOW_DEV_IDP'])
  assert.ok(args.includes('--no-traffic'))
  assert.equal(args[args.indexOf('--max') + 1], CONFIG['max-instances'])
  assert.ok(args.includes('--remove-env-vars=ORCA_CLOUD_ALLOW_DEV_IDP'))
  const environmentArgument = args.find((argument) => argument.startsWith('--update-env-vars='))
  for (const [name, value] of Object.entries(EXPECTED_ENVIRONMENT)) {
    assert.ok(environmentArgument.includes(`${name}=${value}`))
  }
  for (const forbidden of [
    '--set-env-vars',
    '--set-secrets',
    '--service-account',
    '--min-instances',
    '--max-instances',
    '--add-cloudsql-instances'
  ]) {
    assert.ok(!args.some((argument) => argument === forbidden || argument.startsWith(`${forbidden}=`)))
  }
})

test('accepts only a complete exact environment deploy GitHub smoke identity', () => {
  const config = { ...CONFIG, ...GITHUB_SMOKE_CONFIG }
  const argv = Object.entries(config).flatMap(([key, value]) => [`--${key}`, value])
  assert.deepEqual(parseArguments(argv), config)
  assert.deepEqual(authEnvironment(config), {
    ...EXPECTED_ENVIRONMENT,
    ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY: 'stablyai/orca',
    ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY_ID: '1183888342',
    ORCA_CLOUD_GITHUB_SMOKE_OWNER_ID: '127256420',
    ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF:
      'stablyai/orca/.github/workflows/cloud-deploy-staging.yml@refs/heads/main',
    ORCA_CLOUD_GITHUB_SMOKE_REF: 'refs/heads/main',
    ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT: 'staging',
    ORCA_CLOUD_GITHUB_SMOKE_EVENT_NAME: 'workflow_dispatch'
  })
  assert.throws(
    () => authEnvironment({ ...config, 'github-smoke-owner-id': undefined }),
    /must be complete/
  )
  assert.throws(
    () =>
      authEnvironment({
        ...config,
        'github-smoke-workflow-ref':
          'stablyai/orca/.github/workflows/cloud-deploy-production.yml@refs/heads/main'
      }),
    /are unsafe/
  )

  const production = {
    ...config,
    'github-smoke-workflow-ref':
      'stablyai/orca/.github/workflows/cloud-deploy-production.yml@refs/heads/main',
    'github-smoke-environment': 'production'
  }
  assert.equal(
    authEnvironment(production).ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF,
    production['github-smoke-workflow-ref']
  )
  assert.throws(
    () =>
      authEnvironment({
        ...production,
        'github-smoke-workflow-ref':
          'stablyai/orca/.github/workflows/cloud-deploy-staging.yml@refs/heads/main'
      }),
    /are unsafe/
  )
})

test('reads revision state and rejects secret, literal, or service-shape drift', () => {
  const serving = revision({ literals: EXPECTED_ENVIRONMENT })
  const candidate = revision({ literals: EXPECTED_ENVIRONMENT })
  assert.deepEqual(literalEnvironment(candidate), EXPECTED_ENVIRONMENT)
  assert.deepEqual(secretEnvironment(candidate), SECRET_ENVIRONMENT)
  assert.equal(revisionImage(candidate), 'serving-image')
  assert.deepEqual(revisionShape(candidate), revisionShape(serving))
  assert.deepEqual(terraformRevisionShape(candidate), expectedTerraformRevisionShape(CONFIG))
  assert.doesNotThrow(() => assertTerraformRevision(candidate, CONFIG, 'candidate revision'))
  assert.doesNotThrow(() => assertCandidateRevision(serving, candidate, EXPECTED_ENVIRONMENT, CONFIG))
  assert.throws(() =>
    assertCandidateRevision(
      serving,
      revision({ literals: { ...EXPECTED_ENVIRONMENT, ORCA_CLOUD_ALLOW_DEV_IDP: '1' } }),
      EXPECTED_ENVIRONMENT,
      CONFIG
    )
  )
  assert.throws(() =>
    assertCandidateRevision(
      serving,
      revision({ literals: EXPECTED_ENVIRONMENT, cpu: '2' }),
      EXPECTED_ENVIRONMENT,
      CONFIG
    )
  )
  const missingSecret = revision({ literals: EXPECTED_ENVIRONMENT })
  missingSecret.spec.containers[0].env = missingSecret.spec.containers[0].env.filter(
    (entry) => entry.name !== 'PROPELAUTH_CLIENT_SECRET'
  )
  assert.throws(() => assertCandidateRevision(serving, missingSecret, EXPECTED_ENVIRONMENT, CONFIG))
})

test('rejects serving shape drift even when the candidate inherits it', () => {
  const serving = revision({ literals: EXPECTED_ENVIRONMENT, cpu: '2' })
  const candidate = revision({ literals: EXPECTED_ENVIRONMENT, cpu: '2' })

  assert.deepEqual(revisionShape(candidate), revisionShape(serving))
  assert.throws(
    () => assertCandidateRevision(serving, candidate, EXPECTED_ENVIRONMENT, CONFIG),
    /serving revision Cloud Run shape does not match Terraform/
  )
})

test('rejects extra or redirected serving secrets even when the candidate inherits them', () => {
  const extraSecrets = {
    ...SECRET_ENVIRONMENT,
    ORCA_CLOUD_ACCESS_TOKEN_TTL_SECONDS: { name: 'drifted-token-ttl', key: 'latest' }
  }
  const redirectedSecrets = {
    ...SECRET_ENVIRONMENT,
    ORCA_CLOUD_SIGNING_KEY_PEM: { name: 'drifted-signing-key', key: 'latest' }
  }

  for (const secrets of [extraSecrets, redirectedSecrets]) {
    const serving = revision({ literals: EXPECTED_ENVIRONMENT, secrets })
    const candidate = revision({ literals: EXPECTED_ENVIRONMENT, secrets })
    assert.throws(
      () => assertCandidateRevision(serving, candidate, EXPECTED_ENVIRONMENT, CONFIG),
      /serving revision secret references do not match Terraform/
    )
  }
})

test('deploys with no traffic, smokes candidate, promotes, smokes canonical, and cleans tags', async () => {
  const harness = deploymentHarness()

  const result = await deployAuth(CONFIG, harness.operations)

  assert.equal(harness.state.active, result.candidateRevision)
  assert.equal(result.previousRevision, 'auth-00001-old')
  assert.deepEqual([...harness.state.tags], [])
  assert.deepEqual(harness.removed, [['authc-stale'], [harness.candidateTag, 'auth-rollback']])
  assert.deepEqual(harness.smokes, [
    CONFIG['public-url'],
    `https://${harness.candidateTag}---auth-hash-uc.a.run.app`,
    CONFIG['public-url']
  ])
  assert.deepEqual(harness.removeEnvironment, ['ORCA_CLOUD_ALLOW_DEV_IDP'])
  assert.deepEqual(harness.deleted, ['auth-00000-stale'])
  assert.equal(
    harness.smokeEnvironments[0].ORCA_CLOUD_SHARE_REDIRECT_URIS,
    SERVING_ENVIRONMENT.ORCA_CLOUD_SHARE_REDIRECT_URIS
  )
  assert.equal(
    harness.smokeEnvironments.at(-1).ORCA_CLOUD_SHARE_REDIRECT_URIS,
    EXPECTED_ENVIRONMENT.ORCA_CLOUD_SHARE_REDIRECT_URIS
  )
  assert.equal(harness.events[0], `smoke:${CONFIG['public-url']}`)
  assert.equal(harness.events[1], 'remove:authc-stale')
})

test('cleans an ambiguously created candidate without moving traffic', async () => {
  const deploymentFailure = new Error('gcloud response lost')
  const harness = deploymentHarness({ deployFailure: deploymentFailure })

  await assert.rejects(deployAuth(CONFIG, harness.operations), deploymentFailure)

  assert.equal(harness.state.active, 'auth-00001-old')
  assert.deepEqual([...harness.state.tags], [])
  assert.deepEqual(harness.deleted, ['auth-00000-stale', 'auth-00002-new'])
})

test('never deletes a serving revision carrying a stale candidate tag', async () => {
  const harness = deploymentHarness({ staleCandidateRevision: 'auth-00001-old' })

  await deployAuth(CONFIG, harness.operations)

  assert.ok(harness.state.revisions.has('auth-00001-old'))
  assert.ok(!harness.deleted.includes('auth-00001-old'))
})

test('rejects and cleans a candidate that did not resolve to the requested digest', async () => {
  const harness = deploymentHarness({ candidateImage: `image@sha256:${'b'.repeat(64)}` })

  await assert.rejects(deployAuth(CONFIG, harness.operations), /requested immutable image/)

  assert.equal(harness.state.active, 'auth-00001-old')
  assert.deepEqual(harness.deleted, ['auth-00000-stale', 'auth-00002-new'])
})

test('automatically rolls back, smokes the restored revision, and deletes a failed release', async () => {
  const harness = deploymentHarness({ failCanonicalWhileCandidateServes: true })

  await assert.rejects(deployAuth(CONFIG, harness.operations), /canonical smoke failed/)

  assert.equal(harness.state.active, 'auth-00001-old')
  assert.deepEqual([...harness.state.tags], [])
  assert.deepEqual(harness.deleted, ['auth-00000-stale', 'auth-00002-new'])
  assert.equal(harness.smokes.filter((origin) => origin === CONFIG['public-url']).length, 5)
  assert.equal(
    harness.smokeEnvironments.at(-1).ORCA_CLOUD_SHARE_REDIRECT_URIS,
    SERVING_ENVIRONMENT.ORCA_CLOUD_SHARE_REDIRECT_URIS
  )
})

test('retains rollback evidence when the restored canonical service cannot pass smoke', async () => {
  const harness = deploymentHarness({ failRollbackSmoke: true })

  await assert.rejects(
    deployAuth(CONFIG, harness.operations),
    (error) => error instanceof AggregateError && /automatic rollback failed/.test(error.message)
  )

  assert.equal(harness.state.active, 'auth-00001-old')
  assert.ok(harness.state.tags.has('auth-rollback'))
  assert.ok(harness.state.tags.has(harness.candidateTag))
  assert.deepEqual(harness.deleted, ['auth-00000-stale'])
})

test('dedicated workflows serialize auth rollouts and stamp Terraform auth config', () => {
  const staging = workflow('cloud-deploy-auth-staging.yml')
  const production = workflow('cloud-deploy-auth-production.yml')
  for (const [contents, group] of [
    [staging, 'relay-staging-mutation'],
    [production, 'production-cloud-sql-rollout']
  ]) {
    assert.match(contents, new RegExp(`group: ${group}`))
    assert.match(contents, /cancel-in-progress: false/)
    assert.match(contents, /node dev\/scripts\/deploy-auth-cloud-run\.mjs/)
    assert.doesNotMatch(contents, /gcloud run deploy/)
    for (const argument of [
      '--public-url',
      '--desktop-client-id',
      '--share-client-id',
      '--share-redirect-uris',
      '--propelauth-auth-url',
      '--propelauth-client-id',
      '--service-account',
      '--cloudsql-instance',
      '--min-instances',
      '--max-instances',
      '--cpu',
      '--memory'
    ]) {
      assert.ok(contents.includes(argument))
    }
    assert.doesNotMatch(contents, /PROPELAUTH_(?:API_KEY|CLIENT_SECRET)/)
    assert.doesNotMatch(contents, /ORCA_CLOUD_SIGNING_KEY_PEM|DATABASE_URL/)
    assert.match(contents, /gcloud artifacts docker images describe/)
    assert.match(contents, /\^sha256:\[a-f0-9\]\{64\}\$/)
    assert.match(contents, /IMAGE="\$\{IMAGE_TAG%:\*\}@\$\{DIGEST\}"/)
  }
  assert.match(staging, /SHARE_REDIRECT_URIS: https:\/\/share-staging\.onorca\.dev\/,https:\/\/staging\.share\.onorca\.dev\//)
  assert.match(production, /SHARE_REDIRECT_URIS: https:\/\/share\.onorca\.dev\//)
  for (const argument of Object.keys(GITHUB_SMOKE_CONFIG)) {
    assert.match(staging, new RegExp(`--${argument}`))
    assert.match(production, new RegExp(`--${argument}`))
  }
  assert.match(
    production,
    /GITHUB_SMOKE_WORKFLOW_REF: stablyai\/orca\/\.github\/workflows\/cloud-deploy-production\.yml@refs\/heads\/main/
  )
  assert.match(production, /GITHUB_SMOKE_ENVIRONMENT: production/)
  for (const [environment, contents] of [
    ['staging', staging],
    ['production', production]
  ]) {
    const tfvars = terraformVariables(environment)
    const serviceAccount = `${tfvars.name_prefix}-auth@${tfvars.project_id}.iam.gserviceaccount.com`
    const cloudSqlInstance = `${tfvars.project_id}:${tfvars.region}:${tfvars.name_prefix}-auth-db`
    for (const [name, value] of [
      ['GCP_PROJECT_ID', tfvars.project_id],
      ['SERVICE_NAME', tfvars.auth_cloud_run_service_name],
      ['AUTH_SERVICE_ACCOUNT', serviceAccount],
      ['AUTH_CLOUDSQL_INSTANCE', cloudSqlInstance],
      ['AUTH_MIN_INSTANCES', tfvars.auth_min_instances],
      ['AUTH_MAX_INSTANCES', tfvars.auth_max_instances],
      ['AUTH_CPU', tfvars.cloud_run_cpu],
      ['AUTH_MEMORY', tfvars.cloud_run_memory]
    ]) {
      assert.match(contents, new RegExp(`${name}: ${value}`))
    }
  }
})

test('adds the rollback tag without replacing the candidate tag', () => {
  const script = readFileSync(
    fileURLToPath(new URL('./deploy-auth-cloud-run.mjs', import.meta.url)),
    'utf8'
  )
  assert.match(script, /`--update-tags=\$\{tag\}=\$\{revision\}`/)
  assert.doesNotMatch(script, /`--set-tags=/)
})

test('extracts active and tagged traffic only from exact service state', () => {
  const service = {
    status: {
      traffic: [
        { percent: 100, revisionName: 'auth-old' },
        { percent: 0, revisionName: 'auth-new', tag: 'authc-123', url: 'https://candidate' }
      ]
    }
  }
  assert.equal(activeRevision(service), 'auth-old')
  assert.deepEqual(trafficTags(service), ['authc-123'])
  assert.deepEqual(taggedRevision(service, 'authc-123'), {
    origin: 'https://candidate',
    revision: 'auth-new'
  })
  assert.throws(() => activeRevision({ status: { traffic: [{ percent: 50 }, { percent: 50 }] } }))
})

function revision({
  literals,
  cpu = CONFIG.cpu,
  image = 'serving-image',
  secrets = SECRET_ENVIRONMENT,
  serviceAccount = CONFIG['service-account'],
  cloudSqlInstance = CONFIG['cloudsql-instance'],
  minInstances = CONFIG['min-instances'],
  maxInstances = CONFIG['max-instances']
}) {
  const annotations = {
    'autoscaling.knative.dev/maxScale': maxInstances,
    'run.googleapis.com/cloudsql-instances': cloudSqlInstance,
    'run.googleapis.com/cpu-throttling': 'true'
  }
  if (minInstances !== '0') annotations['autoscaling.knative.dev/minScale'] = minInstances
  return {
    metadata: { annotations },
    spec: {
      serviceAccountName: serviceAccount,
      containerConcurrency: 80,
      timeoutSeconds: 300,
      volumes: [{ name: 'cloudsql', cloudSqlInstance: { instances: ['project:region:db'] } }],
      containers: [
        {
          image,
          env: [
            ...Object.entries(literals).map(([name, value]) => ({ name, value })),
            ...Object.entries(secrets).map(([name, secretKeyRef]) => ({
              name,
              valueFrom: { secretKeyRef }
            }))
          ],
          ports: [{ containerPort: 8080, name: 'http1' }],
          volumeMounts: [{ name: 'cloudsql', mountPath: '/cloudsql' }],
          resources: { limits: { cpu, memory: CONFIG.memory } },
          startupProbe: { tcpSocket: { port: 8080 } }
        }
      ]
    }
  }
}

function deploymentHarness({
  deployFailure,
  failCanonicalWhileCandidateServes = false,
  failRollbackSmoke = false,
  staleCandidateRevision = 'auth-00000-stale',
  candidateImage = CONFIG.image
} = {}) {
  const state = {
    active: 'auth-00001-old',
    tags: new Map([['authc-stale', staleCandidateRevision]]),
    revisions: new Map([
      [
        'auth-00001-old',
        revision({ literals: { ...SERVING_ENVIRONMENT, ORCA_CLOUD_ALLOW_DEV_IDP: '1' } })
      ]
    ])
  }
  if (staleCandidateRevision !== 'auth-00001-old') {
    state.revisions.set(staleCandidateRevision, revision({ literals: EXPECTED_ENVIRONMENT }))
  }
  const candidateTag = cloudRunTrafficTag(CONFIG.service, CONFIG['release-id'])
  const removed = []
  const deleted = []
  const smokes = []
  const smokeEnvironments = []
  const events = []
  let removeEnvironment = []
  const operations = {
    describeService: () => ({
      status: {
        traffic: [
          { percent: 100, revisionName: state.active },
          ...[...state.tags].map(([tag, revisionName]) => ({
            percent: 0,
            tag,
            revisionName,
            url: `https://${tag}---auth-hash-uc.a.run.app`
          }))
        ]
      }
    }),
    describeRevision: (_config, name) => state.revisions.get(name),
    deployCandidate: (_config, tag, removedNames) => {
      events.push('deploy')
      removeEnvironment = removedNames
      state.revisions.set(
        'auth-00002-new',
        revision({ literals: EXPECTED_ENVIRONMENT, image: candidateImage })
      )
      state.tags.set(tag, 'auth-00002-new')
      if (deployFailure) throw deployFailure
    },
    setTag: (_config, tag, revisionName) => {
      events.push(`tag:${tag}`)
      state.tags.set(tag, revisionName)
    },
    promoteTag: (_config, tag) => {
      events.push(`promote:${tag}`)
      state.active = state.tags.get(tag)
    },
    rollback: (_config, revisionName) => {
      events.push(`rollback:${revisionName}`)
      state.active = revisionName
    },
    removeTags: (_config, tags) => {
      events.push(`remove:${tags.join(',')}`)
      removed.push(tags)
      for (const tag of tags) state.tags.delete(tag)
    },
    deleteRevision: (_config, revisionName) => {
      events.push(`delete:${revisionName}`)
      assert.notEqual(state.active, revisionName)
      state.revisions.delete(revisionName)
      deleted.push(revisionName)
    },
    smoke: async (origin, smokeConfig) => {
      events.push(`smoke:${origin}`)
      smokes.push(origin)
      smokeEnvironments.push(authEnvironment(smokeConfig))
      if (origin === CONFIG['public-url']) {
        if (failCanonicalWhileCandidateServes && state.active === 'auth-00002-new') {
          throw new Error('canonical smoke failed')
        }
        if (failRollbackSmoke && state.revisions.has('auth-00002-new')) {
          throw new Error('rollback smoke failed')
        }
      }
    },
    wait: async () => {}
  }
  return {
    state,
    candidateTag,
    operations,
    removed,
    deleted,
    smokes,
    smokeEnvironments,
    events,
    get removeEnvironment() {
      return removeEnvironment
    }
  }
}

function workflow(name) {
  return readFileSync(
    fileURLToPath(new URL(`../../../.github/workflows/${name}`, import.meta.url)),
    'utf8'
  )
}

function terraformVariables(environment) {
  const contents = readFileSync(
    fileURLToPath(
      new URL(`../../infra/terraform/environments/${environment}.tfvars`, import.meta.url)
    ),
    'utf8'
  )
  return Object.fromEntries(
    [...contents.matchAll(/^([a-z_]+)\s*=\s*(?:"([^"]+)"|(\d+))$/gm)].map((match) => [
      match[1],
      match[2] ?? match[3]
    ])
  )
}
