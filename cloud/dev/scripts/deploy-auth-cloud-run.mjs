import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { fileURLToPath, pathToFileURL } from 'node:url'

const CANDIDATE_PREFIX = 'authc'
const ROLLBACK_TAG = 'auth-rollback'
const TERRAFORM_SECRET_ENVIRONMENT = {
  DATABASE_URL: { name: 'orca-cloud-auth-database-url', key: 'latest' },
  ORCA_CLOUD_SIGNING_KEY_PEM: { name: 'orca-cloud-auth-signing-key', key: 'latest' },
  PROPELAUTH_API_KEY: { name: 'propelauth-api-key', key: 'latest' },
  PROPELAUTH_CLIENT_SECRET: { name: 'propelauth-client-secret', key: 'latest' }
}
const SMOKE_ATTEMPTS = 3
const SMOKE_RETRY_MS = 5_000
const REQUIRED_ARGUMENT_NAMES = [
  'project',
  'region',
  'service',
  'image',
  'release-id',
  'public-url',
  'desktop-client-id',
  'share-client-id',
  'share-redirect-uris',
  'propelauth-auth-url',
  'propelauth-client-id',
  'service-account',
  'cloudsql-instance',
  'min-instances',
  'max-instances',
  'cpu',
  'memory'
]
const GITHUB_SMOKE_ARGUMENT_NAMES = [
  'github-smoke-repository',
  'github-smoke-repository-id',
  'github-smoke-owner-id',
  'github-smoke-workflow-ref',
  'github-smoke-ref',
  'github-smoke-environment',
  'github-smoke-event-name'
]
const ARGUMENT_NAMES = [...REQUIRED_ARGUMENT_NAMES, ...GITHUB_SMOKE_ARGUMENT_NAMES]

export function parseArguments(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]
    const value = argv[index + 1]
    if (!key?.startsWith('--') || value === undefined) throw new Error(`invalid argument ${key ?? ''}`)
    const name = key.slice(2)
    if (!ARGUMENT_NAMES.includes(name)) throw new Error(`unknown argument --${name}`)
    if (name in values) throw new Error(`duplicate argument --${name}`)
    values[name] = value
  }
  for (const key of REQUIRED_ARGUMENT_NAMES) if (!values[key]) throw new Error(`missing --${key}`)
  validateConfig(values)
  return values
}

export function authEnvironment(config) {
  return {
    ORCA_CLOUD_PUBLIC_URL: normalizedOrigin(config['public-url'], 'public URL'),
    ORCA_CLOUD_DESKTOP_CLIENT_ID: config['desktop-client-id'],
    ORCA_CLOUD_SHARE_CLIENT_ID: config['share-client-id'],
    ORCA_CLOUD_SHARE_REDIRECT_URIS: normalizedRedirects(config['share-redirect-uris']).join(','),
    PROPELAUTH_AUTH_URL: normalizedOrigin(config['propelauth-auth-url'], 'PropelAuth URL'),
    PROPELAUTH_CLIENT_ID: config['propelauth-client-id'],
    ...githubSmokeEnvironment(config)
  }
}

function githubSmokeEnvironment(config) {
  const values = GITHUB_SMOKE_ARGUMENT_NAMES.map((name) => config[name])
  if (values.every((value) => value === undefined)) return {}
  if (values.some((value) => value === undefined)) {
    throw new Error('GitHub smoke identity arguments must be complete')
  }
  const environment = config['github-smoke-environment']
  const workflow = `.github/workflows/cloud-deploy-${environment}.yml`
  if (
    !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(config['github-smoke-repository']) ||
    !/^\d+$/.test(config['github-smoke-repository-id']) ||
    !/^\d+$/.test(config['github-smoke-owner-id']) ||
    config['github-smoke-ref'] !== 'refs/heads/main' ||
    config['github-smoke-workflow-ref'] !==
      `${config['github-smoke-repository']}/${workflow}@${config['github-smoke-ref']}` ||
    !['staging', 'production'].includes(environment) ||
    config['github-smoke-event-name'] !== 'workflow_dispatch'
  ) {
    throw new Error('GitHub smoke identity arguments are unsafe')
  }
  return {
    ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY: config['github-smoke-repository'],
    ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY_ID: config['github-smoke-repository-id'],
    ORCA_CLOUD_GITHUB_SMOKE_OWNER_ID: config['github-smoke-owner-id'],
    ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF: config['github-smoke-workflow-ref'],
    ORCA_CLOUD_GITHUB_SMOKE_REF: config['github-smoke-ref'],
    ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT: config['github-smoke-environment'],
    ORCA_CLOUD_GITHUB_SMOKE_EVENT_NAME: config['github-smoke-event-name']
  }
}

export function cloudRunTrafficTag(service, releaseId) {
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(service)) throw new Error('invalid Cloud Run service name')
  const digest = createHash('sha256').update(releaseId).digest('hex').slice(0, 9)
  const tag = `${CANDIDATE_PREFIX}-${digest}`
  if (service.length + tag.length > 46) throw new Error('Cloud Run service leaves no safe tag space')
  return tag
}

export function activeRevision(service) {
  const active = (service.status?.traffic ?? []).filter((entry) => Number(entry.percent ?? 0) > 0)
  if (active.length !== 1 || Number(active[0].percent) !== 100 || !active[0].revisionName) {
    throw new Error('auth service must have exactly one revision receiving 100% traffic')
  }
  return active[0].revisionName
}

export function trafficTags(service) {
  return (service.status?.traffic ?? [])
    .map((entry) => entry.tag)
    .filter((tag) => typeof tag === 'string')
}

export function taggedRevision(service, tag) {
  const entry = (service.status?.traffic ?? []).find((traffic) => traffic.tag === tag)
  if (!entry?.url || !entry.revisionName) throw new Error(`Cloud Run tag ${tag} is not ready`)
  return { origin: entry.url.replace(/\/$/, ''), revision: entry.revisionName }
}

export function literalEnvironment(revision) {
  return Object.fromEntries(
    (revision.spec?.containers?.[0]?.env ?? [])
      .filter((entry) => entry.name && typeof entry.value === 'string')
      .map((entry) => [entry.name, entry.value])
  )
}

export function secretEnvironment(revision) {
  return Object.fromEntries(
    (revision.spec?.containers?.[0]?.env ?? [])
      .filter((entry) => entry.name && entry.valueFrom?.secretKeyRef)
      .map((entry) => [entry.name, entry.valueFrom.secretKeyRef])
  )
}

export function revisionImage(revision) {
  const image = revision.spec?.containers?.[0]?.image
  if (typeof image !== 'string' || !image) throw new Error('candidate revision image is missing')
  return image
}

export function revisionShape(revision) {
  const spec = revision.spec ?? {}
  const container = spec.containers?.[0] ?? {}
  const annotations = revision.metadata?.annotations ?? {}
  return {
    serviceAccountName: spec.serviceAccountName,
    containerConcurrency: spec.containerConcurrency,
    timeoutSeconds: spec.timeoutSeconds,
    volumes: spec.volumes ?? [],
    container: {
      ports: container.ports ?? [],
      volumeMounts: container.volumeMounts ?? [],
      resources: container.resources ?? {},
      startupProbe: container.startupProbe,
      livenessProbe: container.livenessProbe
    },
    scaling: {
      min: annotations['autoscaling.knative.dev/minScale'],
      max: annotations['autoscaling.knative.dev/maxScale']
    }
  }
}

export function terraformRevisionShape(revision) {
  const spec = revision.spec ?? {}
  const container = spec.containers?.[0] ?? {}
  const annotations = revision.metadata?.annotations ?? {}
  return {
    serviceAccountName: spec.serviceAccountName,
    cloudSqlInstance: annotations['run.googleapis.com/cloudsql-instances'],
    cpuIdle: annotations['run.googleapis.com/cpu-throttling'],
    scaling: {
      min: annotations['autoscaling.knative.dev/minScale'] ?? '0',
      max: annotations['autoscaling.knative.dev/maxScale']
    },
    container: {
      ports: (container.ports ?? []).map(({ containerPort }) => ({ containerPort })),
      limits: container.resources?.limits ?? {}
    }
  }
}

export function expectedTerraformRevisionShape(config) {
  return {
    serviceAccountName: config['service-account'],
    cloudSqlInstance: config['cloudsql-instance'],
    cpuIdle: 'true',
    scaling: {
      min: config['min-instances'],
      max: config['max-instances']
    },
    container: {
      ports: [{ containerPort: 8080 }],
      limits: { cpu: config.cpu, memory: config.memory }
    }
  }
}

export function assertTerraformRevision(revision, config, label) {
  if (!isDeepStrictEqual(secretEnvironment(revision), TERRAFORM_SECRET_ENVIRONMENT)) {
    throw new Error(`${label} secret references do not match Terraform`)
  }
  if (!isDeepStrictEqual(terraformRevisionShape(revision), expectedTerraformRevisionShape(config))) {
    throw new Error(`${label} Cloud Run shape does not match Terraform`)
  }
}

export function assertCandidateRevision(serving, candidate, expectedEnvironment, config) {
  assertTerraformRevision(serving, config, 'serving revision')
  assertTerraformRevision(candidate, config, 'candidate revision')
  if (!isDeepStrictEqual(literalEnvironment(candidate), expectedEnvironment)) {
    throw new Error('candidate non-secret auth environment does not match the release stamp')
  }
  if (!isDeepStrictEqual(revisionShape(candidate), revisionShape(serving))) {
    throw new Error('candidate changed Terraform-owned Cloud Run revision shape')
  }
}

export function candidateUpdateArguments(config, tag, removeEnvironment = []) {
  const environment = authEnvironment(config)
  const encodedEnvironment = Object.entries(environment)
    .map(([name, value]) => `${name}=${value}`)
    .join('|')
  const args = [
    'run',
    'services',
    'update',
    config.service,
    '--project',
    config.project,
    '--region',
    config.region,
    '--image',
    config.image,
    '--tag',
    tag,
    '--no-traffic',
    '--max',
    config['max-instances'],
    `--update-env-vars=^|^${encodedEnvironment}`
  ]
  if (removeEnvironment.length > 0) {
    args.push(`--remove-env-vars=${removeEnvironment.join(',')}`)
  }
  args.push('--quiet')
  return args
}

export async function deployAuth(config, operations = defaultOperations) {
  validateConfig(config)
  const expectedEnvironment = authEnvironment(config)
  const candidateTag = cloudRunTrafficTag(config.service, config['release-id'])

  const beforeService = operations.describeService(config)
  const servingRevisionName = activeRevision(beforeService)
  const servingRevision = operations.describeRevision(config, servingRevisionName)
  assertTerraformRevision(servingRevision, config, 'serving revision')
  const servingSmokeConfig = configFromEnvironment(config, literalEnvironment(servingRevision))
  await smokeWithRetries(
    operations,
    authEnvironment(servingSmokeConfig).ORCA_CLOUD_PUBLIC_URL,
    servingSmokeConfig
  )
  cleanupReleaseState(config, operations)

  const removeEnvironment = Object.keys(literalEnvironment(servingRevision)).filter(
    (name) => !(name in expectedEnvironment)
  )

  let candidateRevisionName
  let promotionStarted = false
  try {
    operations.deployCandidate(config, candidateTag, removeEnvironment)
    const candidate = taggedRevision(operations.describeService(config), candidateTag)
    candidateRevisionName = candidate.revision
    if (candidateRevisionName === servingRevisionName) {
      throw new Error('candidate deployment did not create a new revision')
    }
    const candidateRevision = operations.describeRevision(config, candidateRevisionName)
    if (revisionImage(candidateRevision) !== config.image) {
      throw new Error('candidate revision does not use the requested immutable image')
    }
    assertCandidateRevision(servingRevision, candidateRevision, expectedEnvironment, config)
    await smokeWithRetries(operations, candidate.origin, config)

    operations.setTag(config, ROLLBACK_TAG, servingRevisionName)
    promotionStarted = true
    operations.promoteTag(config, candidateTag)
    if (activeRevision(operations.describeService(config)) !== candidateRevisionName) {
      throw new Error('candidate promotion did not move all traffic to the candidate revision')
    }
    await smokeWithRetries(operations, expectedEnvironment.ORCA_CLOUD_PUBLIC_URL, config)
  } catch (error) {
    if (!candidateRevisionName) {
      try {
        candidateRevisionName = revisionForTag(operations.describeService(config), candidateTag)
      } catch {
        // Preserve the deployment failure when state cannot be inspected.
      }
    }
    if (promotionStarted) {
      await rollbackAndSmoke(
        config,
        servingRevisionName,
        candidateRevisionName,
        servingSmokeConfig,
        error,
        operations
      )
    } else {
      try {
        cleanupReleaseState(config, operations, candidateRevisionName ? [candidateRevisionName] : [])
      } catch (cleanupError) {
        throw new AggregateError([error, cleanupError], 'auth candidate deployment and cleanup failed')
      }
    }
    throw error
  }

  cleanupReleaseState(config, operations, candidateRevisionName ? [candidateRevisionName] : [])
  return { candidateRevision: candidateRevisionName, previousRevision: servingRevisionName }
}

function revisionForTag(service, tag) {
  return (service.status?.traffic ?? []).find((traffic) => traffic.tag === tag)?.revisionName
}

async function rollbackAndSmoke(
  config,
  servingRevision,
  candidateRevision,
  servingSmokeConfig,
  deployError,
  operations
) {
  try {
    operations.rollback(config, servingRevision)
    if (activeRevision(operations.describeService(config)) !== servingRevision) {
      throw new Error('rollback did not restore the previous revision')
    }
    await smokeWithRetries(
      operations,
      authEnvironment(servingSmokeConfig).ORCA_CLOUD_PUBLIC_URL,
      servingSmokeConfig
    )
    cleanupReleaseState(config, operations, candidateRevision ? [candidateRevision] : [])
  } catch (rollbackError) {
    throw new AggregateError([deployError, rollbackError], 'auth deployment and automatic rollback failed')
  }
}

async function smokeWithRetries(operations, origin, config) {
  let lastError
  for (let attempt = 1; attempt <= SMOKE_ATTEMPTS; attempt += 1) {
    try {
      await operations.smoke(origin, config)
      return
    } catch (error) {
      lastError = error
      if (attempt < SMOKE_ATTEMPTS) await operations.wait(SMOKE_RETRY_MS)
    }
  }
  throw lastError
}

function cleanupReleaseState(config, operations, additionalCandidates = []) {
  const before = operations.describeService(config)
  const active = activeRevision(before)
  const releaseEntries = (before.status?.traffic ?? []).filter(
    (entry) => entry.tag === ROLLBACK_TAG || entry.tag?.startsWith(`${CANDIDATE_PREFIX}-`)
  )
  const tags = releaseEntries.map((entry) => entry.tag)
  const candidates = new Set([
    ...additionalCandidates,
    ...releaseEntries
      .filter((entry) => entry.tag?.startsWith(`${CANDIDATE_PREFIX}-`))
      .map((entry) => entry.revisionName)
  ])
  if (tags.length > 0) {
    try {
      operations.removeTags(config, tags)
    } catch (error) {
      const remaining = new Set(trafficTags(operations.describeService(config)))
      if (tags.some((tag) => remaining.has(tag))) throw error
    }
  }
  const after = operations.describeService(config)
  const afterActive = activeRevision(after)
  for (const revision of candidates) {
    if (!revision || revision === active || revision === afterActive) continue
    const stillReferenced = (after.status?.traffic ?? []).some(
      (entry) => entry.revisionName === revision && (Number(entry.percent ?? 0) > 0 || entry.tag)
    )
    if (!stillReferenced) operations.deleteRevision(config, revision)
  }
}

function validateConfig(config) {
  for (const key of ['project', 'region', 'service', 'release-id']) {
    if (!config[key] || /[\n\r|]/.test(config[key])) throw new Error(`invalid --${key}`)
  }
  if (
    !/^[a-z0-9-]+-docker\.pkg\.dev(?:\/[a-z0-9._-]+)+@sha256:[a-f0-9]{64}$/.test(
      config.image ?? ''
    )
  ) {
    throw new Error('--image must be an immutable sha256 Artifact Registry reference')
  }
  for (const key of ['desktop-client-id', 'share-client-id', 'propelauth-client-id']) {
    if (!/^[A-Za-z0-9._-]{1,128}$/.test(config[key] ?? '')) throw new Error(`invalid --${key}`)
  }
  if (!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(config['service-account'] ?? '')) {
    throw new Error('invalid --service-account')
  }
  if (!config['service-account'].endsWith(`@${config.project}.iam.gserviceaccount.com`)) {
    throw new Error('--service-account must belong to the deployment project')
  }
  if (!/^[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]+$/.test(config['cloudsql-instance'] ?? '')) {
    throw new Error('invalid --cloudsql-instance')
  }
  if (!config['cloudsql-instance'].startsWith(`${config.project}:${config.region}:`)) {
    throw new Error('--cloudsql-instance must belong to the deployment project and region')
  }
  for (const key of ['min-instances', 'max-instances']) {
    if (!/^(?:0|[1-9]\d*)$/.test(config[key] ?? '')) throw new Error(`invalid --${key}`)
  }
  if (Number(config['max-instances']) < Number(config['min-instances'])) {
    throw new Error('--max-instances must be at least --min-instances')
  }
  if (!/^(?:[1-9]\d*|0\.\d+)$/.test(config.cpu ?? '')) throw new Error('invalid --cpu')
  if (!/^[1-9]\d*(?:Mi|Gi)$/.test(config.memory ?? '')) throw new Error('invalid --memory')
  authEnvironment(config)
}

function configFromEnvironment(config, environment) {
  const result = {
    ...config,
    'public-url': environment.ORCA_CLOUD_PUBLIC_URL,
    'desktop-client-id': environment.ORCA_CLOUD_DESKTOP_CLIENT_ID,
    'share-client-id': environment.ORCA_CLOUD_SHARE_CLIENT_ID,
    'share-redirect-uris': environment.ORCA_CLOUD_SHARE_REDIRECT_URIS,
    'propelauth-auth-url': environment.PROPELAUTH_AUTH_URL,
    'propelauth-client-id': environment.PROPELAUTH_CLIENT_ID
  }
  const names = {
    'github-smoke-repository': 'ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY',
    'github-smoke-repository-id': 'ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY_ID',
    'github-smoke-owner-id': 'ORCA_CLOUD_GITHUB_SMOKE_OWNER_ID',
    'github-smoke-workflow-ref': 'ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF',
    'github-smoke-ref': 'ORCA_CLOUD_GITHUB_SMOKE_REF',
    'github-smoke-environment': 'ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT',
    'github-smoke-event-name': 'ORCA_CLOUD_GITHUB_SMOKE_EVENT_NAME'
  }
  for (const [argument, name] of Object.entries(names)) {
    if (environment[name] !== undefined) result[argument] = environment[name]
    else delete result[argument]
  }
  return result
}

function normalizedOrigin(value, label) {
  const url = new URL(value)
  if (url.protocol !== 'https:' || url.pathname !== '/' || url.search || url.hash) {
    throw new Error(`${label} must be a canonical HTTPS origin`)
  }
  return url.origin
}

function normalizedRedirects(value) {
  const redirects = value.split(',').map((entry) => new URL(entry.trim()).toString())
  if (
    redirects.length === 0 ||
    redirects.some((entry) => {
      const url = new URL(entry)
      return url.protocol !== 'https:' || url.hash || /[\n\r|]/.test(entry)
    })
  ) {
    throw new Error('share redirects must be HTTPS URLs without fragments')
  }
  return redirects
}

function commandJson(args) {
  const result = spawnSync('gcloud', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.status !== 0) throw new Error(`gcloud command failed: ${result.stderr.trim()}`)
  return JSON.parse(result.stdout)
}

function command(args) {
  const result = spawnSync('gcloud', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.status !== 0) throw new Error(`gcloud command failed: ${result.stderr.trim()}`)
}

function serviceArgs(config) {
  return ['--project', config.project, '--region', config.region]
}

const smokeScript = fileURLToPath(new URL('./smoke-auth-api.mjs', import.meta.url))

const defaultOperations = {
  describeService: (config) =>
    commandJson(['run', 'services', 'describe', config.service, ...serviceArgs(config), '--format=json']),
  describeRevision: (config, revision) =>
    commandJson(['run', 'revisions', 'describe', revision, ...serviceArgs(config), '--format=json']),
  deployCandidate: (config, tag, removeEnvironment) =>
    command(candidateUpdateArguments(config, tag, removeEnvironment)),
  setTag: (config, tag, revision) =>
    command([
      'run',
      'services',
      'update-traffic',
      config.service,
      ...serviceArgs(config),
      `--update-tags=${tag}=${revision}`,
      '--quiet'
    ]),
  promoteTag: (config, tag) =>
    command([
      'run',
      'services',
      'update-traffic',
      config.service,
      ...serviceArgs(config),
      `--to-tags=${tag}=100`,
      '--quiet'
    ]),
  rollback: (config, revision) =>
    command([
      'run',
      'services',
      'update-traffic',
      config.service,
      ...serviceArgs(config),
      `--to-revisions=${revision}=100`,
      '--quiet'
    ]),
  removeTags: (config, tags) =>
    command([
      'run',
      'services',
      'update-traffic',
      config.service,
      ...serviceArgs(config),
      `--remove-tags=${tags.join(',')}`,
      '--quiet'
    ]),
  deleteRevision: (config, revision) =>
    command(['run', 'revisions', 'delete', revision, ...serviceArgs(config), '--quiet']),
  smoke: async (origin, config) => {
    const environment = authEnvironment(config)
    const result = spawnSync(process.execPath, [smokeScript, origin], {
      encoding: 'utf8',
      timeout: 90_000,
      env: {
        ...process.env,
        ORCA_EXPECTED_AUTH_PUBLIC_URL: environment.ORCA_CLOUD_PUBLIC_URL,
        ORCA_EXPECTED_SHARE_CLIENT_ID: environment.ORCA_CLOUD_SHARE_CLIENT_ID,
        ORCA_EXPECTED_SHARE_REDIRECT_URI: normalizedRedirects(
          environment.ORCA_CLOUD_SHARE_REDIRECT_URIS
        )[0],
        ORCA_EXPECTED_PROPELAUTH_AUTH_URL: environment.PROPELAUTH_AUTH_URL,
        ORCA_EXPECTED_PROPELAUTH_CLIENT_ID: environment.PROPELAUTH_CLIENT_ID
      }
    })
    if (result.status !== 0) throw new Error(result.stderr.trim() || 'auth smoke failed')
    process.stdout.write(result.stdout)
  },
  wait: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function main() {
  const config = parseArguments(process.argv.slice(2))
  const result = await deployAuth(config)
  console.log(JSON.stringify({ event: 'auth_deployed', ...result }))
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  main().catch((error) => {
    console.error(error)
    process.exitCode = 1
  })
}
