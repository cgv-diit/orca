import { spawnSync } from 'node:child_process'
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'
import {
  deploymentOrigin,
  smokeArtifactCandidate,
  smokeArtifactDomains
} from './smoke-artifact-deployment.mjs'
import { smokeSkillLifecycle } from './smoke-skill-deployment.mjs'

export const ARTIFACT_CANDIDATE_TAG = 'artifact-candidate'
const LEGACY_ARTIFACT_SECRET = 'ORCA_ARTIFACT_WRITE_TOKEN'

export function parseArguments(argv) {
  const values = {}
  for (let index = 0; index < argv.length; index += 2) {
    const key = argv[index]
    const value = argv[index + 1]
    if (!key?.startsWith('--') || value === undefined) throw new Error(`invalid argument ${key ?? ''}`)
    const name = key.slice(2)
    if (name in values) throw new Error(`duplicate --${name}`)
    values[name] = value
  }

  const required = [
    'project',
    'region',
    'service',
    'image',
    'api-origin',
    'artifact-bucket',
    'artifact-max-bytes',
    'artifact-ttl-hours',
    'auth-origin',
    'cloud-run-cpu',
    'cloud-run-memory',
    'cloudsql-instance',
    'cors-origins',
    'environment',
    'max-instances',
    'min-instances',
    'service-account',
    'share-origin',
    'share-client-id',
    'share-host-aliases',
    'skill-package-bucket',
    'skill-package-download-enabled',
    'skill-package-download-ttl-seconds',
    'skill-package-finalize-concurrency',
    'skill-package-max-compressed-bytes',
    'skill-package-max-packages-per-tenant',
    'skill-package-max-pending-uploads-per-user',
    'skill-package-max-stored-bytes-per-tenant',
    'skill-package-upload-enabled',
    'skill-package-upload-ttl-seconds',
    'skill-remote-install-enabled',
    'skill-sharing-enabled',
    'skills-database-secret',
    'usercontent-origin'
  ]
  const optional = ['allow-skill-shape-bootstrap', 'max-instances-predecessor']
  const allowed = [...required, ...optional]
  for (const key of required) if (!(key in values)) throw new Error(`missing --${key}`)
  for (const key of Object.keys(values)) if (!allowed.includes(key)) throw new Error(`unknown --${key}`)
  values['allow-skill-shape-bootstrap'] ??= 'false'
  for (const key of required.filter((key) => key !== 'share-host-aliases')) {
    if (!values[key]) throw new Error(`empty --${key}`)
  }
  if (!/^[a-z][a-z0-9-]{0,62}$/.test(values.service)) throw new Error('invalid Cloud Run service name')
  if (values.service.length + ARTIFACT_CANDIDATE_TAG.length > 46) {
    throw new Error('Cloud Run service leaves no safe candidate tag space')
  }
  if (!/^\S+@sha256:[0-9a-f]{64}$/.test(values.image)) {
    throw new Error('--image must be an immutable sha256 reference')
  }
  for (const key of ['artifact-bucket', 'skill-package-bucket']) {
    if (!/^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$/.test(values[key])) {
      throw new Error(`invalid --${key}`)
    }
  }
  for (const key of [
    'artifact-max-bytes',
    'artifact-ttl-hours',
    'skill-package-download-ttl-seconds',
    'skill-package-finalize-concurrency',
    'skill-package-max-compressed-bytes',
    'skill-package-max-packages-per-tenant',
    'skill-package-max-pending-uploads-per-user',
    'skill-package-max-stored-bytes-per-tenant',
    'skill-package-upload-ttl-seconds'
  ]) {
    if (!/^[1-9][0-9]*$/.test(values[key])) throw new Error(`--${key} must be a positive integer`)
  }
  for (const key of [
    'allow-skill-shape-bootstrap',
    'skill-sharing-enabled',
    'skill-package-upload-enabled',
    'skill-package-download-enabled',
    'skill-remote-install-enabled'
  ]) {
    if (!['true', 'false'].includes(values[key])) throw new Error(`--${key} must be true or false`)
  }
  for (const key of ['min-instances', 'max-instances']) {
    if (!/^(?:0|[1-9][0-9]*)$/.test(values[key])) throw new Error(`--${key} must be a non-negative integer`)
  }
  if (Number(values['max-instances']) < Number(values['min-instances'])) {
    throw new Error('--max-instances must be at least --min-instances')
  }
  if (
    values['max-instances-predecessor'] !== undefined &&
    (!/^[1-9][0-9]*$/.test(values['max-instances-predecessor']) ||
      Number(values['max-instances-predecessor']) <= Number(values['max-instances']))
  ) {
    throw new Error('--max-instances-predecessor must be greater than --max-instances')
  }
  if (!/^(?:[1-9][0-9]*|0\.[0-9]+)$/.test(values['cloud-run-cpu'])) {
    throw new Error('--cloud-run-cpu must be a positive CPU limit')
  }
  if (!/^[1-9][0-9]*(?:Mi|Gi)$/.test(values['cloud-run-memory'])) {
    throw new Error('--cloud-run-memory must be a binary memory limit')
  }
  if (!/^[a-z0-9-]+@[a-z0-9-]+\.iam\.gserviceaccount\.com$/.test(values['service-account'])) {
    throw new Error('invalid --service-account')
  }
  if (!values['service-account'].endsWith(`@${values.project}.iam.gserviceaccount.com`)) {
    throw new Error('--service-account must belong to the deployment project')
  }
  if (!/^[a-z0-9-]+:[a-z0-9-]+:[a-z0-9-]+$/.test(values['cloudsql-instance'])) {
    throw new Error('invalid --cloudsql-instance')
  }
  if (!values['cloudsql-instance'].startsWith(`${values.project}:${values.region}:`)) {
    throw new Error('--cloudsql-instance must belong to the deployment project and region')
  }
  if (!/^[a-z][a-z0-9_-]{0,254}$/.test(values['skills-database-secret'])) {
    throw new Error('invalid --skills-database-secret')
  }
  if (!['staging', 'production'].includes(values.environment)) {
    throw new Error('--environment must be staging or production')
  }
  for (const key of ['api-origin', 'auth-origin', 'share-origin', 'usercontent-origin']) {
    deploymentOrigin(values[key])
  }
  for (const origin of values['cors-origins'].split(',')) deploymentOrigin(origin.trim())
  for (const alias of csvValues(values['share-host-aliases'])) validateHostAlias(alias)
  return values
}

function csvValues(value) {
  return value.split(',').map((entry) => entry.trim()).filter(Boolean)
}

function validateHostAlias(value) {
  const url = new URL(`https://${value}`)
  if (url.hostname !== value || url.origin !== `https://${value}`) {
    throw new Error(`invalid share host alias: ${value}`)
  }
}

export function activeRevision(service) {
  const active = (service.status?.traffic ?? []).filter((entry) => Number(entry.percent ?? 0) > 0)
  if (active.length !== 1 || Number(active[0].percent) !== 100 || !active[0].revisionName) {
    throw new Error('artifact service must have exactly one revision receiving 100% traffic')
  }
  return active[0].revisionName
}

export function taggedRevision(service, tag = ARTIFACT_CANDIDATE_TAG) {
  const entry = (service.status?.traffic ?? []).find((traffic) => traffic.tag === tag)
  if (!entry) return null
  if (!entry.revisionName || !entry.url) throw new Error(`Cloud Run tag ${tag} is not ready`)
  const origin = deploymentOrigin(entry.url)
  if (!new URL(origin).hostname.endsWith('.run.app')) {
    throw new Error(`Cloud Run tag ${tag} has an invalid origin`)
  }
  return { origin, revision: entry.revisionName }
}

function serviceArguments(config) {
  return ['--project', config.project, '--region', config.region]
}

function commandJson(args) {
  const result = spawnSync('gcloud', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.status !== 0) throw commandError(args, result.stderr)
  return JSON.parse(result.stdout)
}

function commandText(args) {
  const result = spawnSync('gcloud', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (result.status !== 0) throw commandError(args, result.stderr)
  return result.stdout.trim()
}

function commandError(args, stderr) {
  return new Error(`gcloud ${args.slice(0, 4).join(' ')} failed: ${stderr.trim()}`)
}

function describeService(config) {
  return commandJson(['run', 'services', 'describe', config.service, ...serviceArguments(config), '--format=json'])
}

function describeRevision(config, revision) {
  return commandJson(['run', 'revisions', 'describe', revision, ...serviceArguments(config), '--format=json'])
}

export function candidateUpdateArguments(config) {
  const entries = Object.entries(expectedEnvironment(config))
    .map(([name, value]) => `${name}=${value}`)
  if (entries.some((entry) => entry.includes('@'))) {
    throw new Error('candidate environment conflicts with the gcloud delimiter')
  }
  const environment = `^@^${entries.join('@')}`
  return [
    'run',
    'services',
    'update',
    config.service,
    ...serviceArguments(config),
    '--image',
    config.image,
    '--tag',
    ARTIFACT_CANDIDATE_TAG,
    '--no-traffic',
    '--max',
    config['max-instances'],
    '--max-instances',
    config['max-instances'],
    '--set-env-vars',
    environment,
    '--set-secrets',
    `ORCA_SKILLS_DATABASE_URL=${config['skills-database-secret']}:latest`,
    '--set-cloudsql-instances',
    config['cloudsql-instance'],
    '--quiet'
  ]
}

function deployCandidate(config) {
  commandText(candidateUpdateArguments(config))
}

function updateTraffic(config, args) {
  commandText([
    'run',
    'services',
    'update-traffic',
    config.service,
    ...serviceArguments(config),
    ...args,
    '--quiet'
  ])
}

function deleteRevision(config, revision) {
  commandText(['run', 'revisions', 'delete', revision, ...serviceArguments(config), '--quiet'])
}

function revisionImage(revision) {
  const image = revision.spec?.containers?.[0]?.image
  if (typeof image !== 'string' || !image) throw new Error('candidate revision image is missing')
  return image
}

function revisionEnvironments(revision) {
  const containers = revision.spec?.containers
  if (!Array.isArray(containers) || containers.length !== 1 || !Array.isArray(containers[0].env)) {
    throw new Error('candidate revision has malformed container environment state')
  }
  const literals = {}
  const secrets = {}
  const names = new Set()
  for (const entry of containers[0].env) {
    if (!entry || typeof entry.name !== 'string' || !entry.name || names.has(entry.name)) {
      throw new Error('candidate revision has malformed or duplicate environment entries')
    }
    names.add(entry.name)
    const secret = entry.valueFrom?.secretKeyRef ?? entry.valueSource?.secretKeyRef
    if (secret) {
      if (typeof secret.name !== 'string' || typeof secret.key !== 'string') {
        throw new Error('revision has a malformed secret-backed environment entry')
      }
      secrets[entry.name] = { name: secret.name, key: secret.key }
      continue
    }
    if ('valueFrom' in entry || 'valueSource' in entry) {
      throw new Error('revision has an unsupported environment value source')
    }
    if ('value' in entry && typeof entry.value !== 'string') {
      throw new Error('candidate revision has a malformed environment value')
    }
    literals[entry.name] = 'value' in entry ? entry.value : ''
  }
  return { literals, secrets }
}

export function revisionEnvironment(revision) {
  return revisionEnvironments(revision).literals
}

export function revisionSecretEnvironment(revision) {
  return revisionEnvironments(revision).secrets
}

export function hasLegacyWriteToken(service) {
  const containers = service.spec?.template?.spec?.containers ?? service.spec?.template?.containers
  if (!Array.isArray(containers) || containers.length !== 1 || !Array.isArray(containers[0].env)) {
    throw new Error('artifact service has malformed container environment state')
  }
  const names = new Set()
  for (const entry of containers[0].env) {
    if (!entry || typeof entry.name !== 'string' || !entry.name || names.has(entry.name)) {
      throw new Error('artifact service has malformed or duplicate environment entries')
    }
    names.add(entry.name)
  }
  return names.has('ORCA_ARTIFACT_WRITE_TOKEN')
}

export function expectedEnvironment(config) {
  return {
    ORCA_ENV: config.environment,
    ORCA_ARTIFACT_BUCKET: config['artifact-bucket'],
    ORCA_ARTIFACT_MAX_BYTES: config['artifact-max-bytes'],
    ORCA_ARTIFACT_TTL_HOURS: config['artifact-ttl-hours'],
    ORCA_SKILL_SHARING_ENABLED: config['skill-sharing-enabled'],
    ORCA_SKILL_PACKAGE_UPLOAD_ENABLED: config['skill-package-upload-enabled'],
    ORCA_SKILL_PACKAGE_DOWNLOAD_ENABLED: config['skill-package-download-enabled'],
    ORCA_SKILL_REMOTE_INSTALL_ENABLED: config['skill-remote-install-enabled'],
    ORCA_SKILL_PACKAGE_BUCKET: config['skill-package-bucket'],
    ORCA_SKILL_PACKAGE_MAX_COMPRESSED_BYTES: config['skill-package-max-compressed-bytes'],
    ORCA_SKILL_PACKAGE_MAX_PENDING_UPLOADS_PER_USER:
      config['skill-package-max-pending-uploads-per-user'],
    ORCA_SKILL_PACKAGE_MAX_PACKAGES_PER_TENANT:
      config['skill-package-max-packages-per-tenant'],
    ORCA_SKILL_PACKAGE_MAX_STORED_BYTES_PER_TENANT:
      config['skill-package-max-stored-bytes-per-tenant'],
    ORCA_SKILL_PACKAGE_UPLOAD_TTL_SECONDS: config['skill-package-upload-ttl-seconds'],
    ORCA_SKILL_PACKAGE_DOWNLOAD_TTL_SECONDS: config['skill-package-download-ttl-seconds'],
    ORCA_SKILL_PACKAGE_FINALIZE_CONCURRENCY: config['skill-package-finalize-concurrency'],
    ORCA_CLOUD_AUTH_BASE_URL: config['auth-origin'],
    ORCA_CLOUD_SHARE_CLIENT_ID: config['share-client-id'],
    ORCA_CORS_ORIGINS: config['cors-origins'],
    ORCA_SHARE_BASE_URL: config['share-origin'],
    ORCA_SHARE_HOST_ALIASES: config['share-host-aliases'],
    ORCA_USERCONTENT_BASE_URL: config['usercontent-origin']
  }
}

function expectedSecretEnvironment(config) {
  return {
    ORCA_SKILLS_DATABASE_URL: { name: config['skills-database-secret'], key: 'latest' }
  }
}

function expectedPreSkillEnvironment(config) {
  return Object.fromEntries(
    Object.entries(expectedEnvironment(config)).filter(([name]) => !name.startsWith('ORCA_SKILL'))
  )
}

function revisionShape(revision) {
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

function expectedTerraformRevisionShape(config, maxInstances = config['max-instances']) {
  return {
    serviceAccountName: config['service-account'],
    cloudSqlInstance: config['cloudsql-instance'],
    cpuIdle: 'true',
    scaling: { min: config['min-instances'], max: maxInstances },
    container: {
      ports: [{ containerPort: 8080 }],
      limits: { cpu: config['cloud-run-cpu'], memory: config['cloud-run-memory'] }
    }
  }
}

function revisionSecretsWithoutLegacy(revision, allowLegacyWriteToken) {
  const secrets = revisionSecretEnvironment(revision)
  if (allowLegacyWriteToken) delete secrets[LEGACY_ARTIFACT_SECRET]
  return secrets
}

function preSkillTerraformRevisionShape(config) {
  return { ...expectedTerraformRevisionShape(config), cloudSqlInstance: undefined }
}

function isPreSkillRevision(config, revision, allowLegacyWriteToken) {
  return (
    isDeepStrictEqual(revisionSecretsWithoutLegacy(revision, allowLegacyWriteToken), {}) &&
    isDeepStrictEqual(revisionEnvironment(revision), expectedPreSkillEnvironment(config)) &&
    isDeepStrictEqual(terraformRevisionShape(revision), preSkillTerraformRevisionShape(config))
  )
}

function assertTerraformRevision(
  config,
  revision,
  label,
  allowLegacyWriteToken = false,
  maxInstances = config['max-instances']
) {
  const secrets = revisionSecretsWithoutLegacy(revision, allowLegacyWriteToken)
  if (!isDeepStrictEqual(secrets, expectedSecretEnvironment(config))) {
    throw new Error(`${label} secret references differ from the Terraform-owned set`)
  }
  if (!isDeepStrictEqual(
    terraformRevisionShape(revision),
    expectedTerraformRevisionShape(config, maxInstances)
  )) {
    throw new Error(`${label} Cloud Run shape differs from the Terraform-owned shape`)
  }
}

function assertCandidateEnvironment(config, servingRevision, candidateRevision) {
  if (LEGACY_ARTIFACT_SECRET in revisionSecretEnvironment(candidateRevision)) {
    throw new Error('candidate revision retains the legacy artifact write token')
  }
  assertTerraformRevision(config, candidateRevision, 'candidate revision')
  const servingShape = revisionShape(servingRevision)
  servingShape.scaling.max = config['max-instances']
  if (!isDeepStrictEqual(revisionShape(candidateRevision), servingShape)) {
    throw new Error('candidate revision changed Terraform-owned Cloud Run runtime settings')
  }
  const actual = revisionEnvironment(candidateRevision)
  const expectedEnvironmentValues = expectedEnvironment(config)
  if (
    Object.keys(actual).sort().join('\n') !==
    Object.keys(expectedEnvironmentValues).sort().join('\n')
  ) {
    throw new Error('candidate revision environment differs from the Terraform-owned set')
  }
  for (const [name, expected] of Object.entries(expectedEnvironmentValues)) {
    if (actual[name] !== expected) throw new Error(`candidate revision has an invalid ${name}`)
  }
}

function canonicalSmokeConfig(config) {
  return {
    apiOrigin: config['api-origin'],
    authOrigin: config['auth-origin'],
    shareOrigin: config['share-origin'],
    shareClientId: config['share-client-id'],
    usercontentOrigin: config['usercontent-origin']
  }
}

function smokeCredentialsFromEnvironment() {
  return {
    ownerToken: process.env.ORCA_CLOUD_AUTH_TOKEN
  }
}

async function smokeCandidate(origin, config, credentials) {
  await smokeArtifactCandidate(
    { candidateOrigin: origin, usercontentOrigin: config['usercontent-origin'] },
    fetch,
    credentials.ownerToken
  )
  if (config['skill-sharing-enabled'] === 'true') {
    await smokeSkillLifecycle(
      origin,
      fetch,
      credentials,
      'candidate',
      Number(config['skill-package-max-compressed-bytes'])
    )
  }
}

async function smokeCanonical(config, credentials) {
  await smokeArtifactDomains(canonicalSmokeConfig(config), fetch, credentials.ownerToken)
  if (config['skill-sharing-enabled'] === 'true') {
    await smokeSkillLifecycle(
      config['api-origin'],
      fetch,
      credentials,
      'canonical',
      Number(config['skill-package-max-compressed-bytes'])
    )
  }
}

function defaultOperations(credentials) {
  return {
    deleteRevision,
    deployCandidate,
    describeRevision,
    describeService,
    smokeCandidate: (origin, config) => smokeCandidate(origin, config, credentials),
    smokeCanonical: (config) => smokeCanonical(config, credentials),
    updateTraffic
  }
}

async function removeCandidateTag(config, operations) {
  if (!taggedRevision(operations.describeService(config))) return
  try {
    operations.updateTraffic(config, [`--remove-tags=${ARTIFACT_CANDIDATE_TAG}`])
  } catch (error) {
    if (taggedRevision(operations.describeService(config))) throw error
  }
}

function receivesTraffic(service, revision) {
  return (service.status?.traffic ?? []).some(
    (entry) => entry.revisionName === revision && Number(entry.percent ?? 0) > 0
  )
}

async function deleteInactiveRevision(config, revision, retainedRevision, operations) {
  if (!revision || revision === retainedRevision) return
  if (receivesTraffic(operations.describeService(config), revision)) return
  operations.deleteRevision(config, revision)
}

async function cleanupStaleCandidate(config, retainedRevision, operations) {
  const stale = taggedRevision(operations.describeService(config))
  await removeCandidateTag(config, operations)
  await deleteInactiveRevision(config, stale?.revision, retainedRevision, operations)
}

function aggregateFailure(error, recoveryErrors) {
  if (recoveryErrors.length === 0) return error
  const message = error instanceof Error ? error.message : String(error)
  return new AggregateError([error, ...recoveryErrors], `artifact deploy failed: ${message}; recovery also failed`)
}

export async function deployArtifactApi(
  config,
  overrides = {},
  credentials = smokeCredentialsFromEnvironment()
) {
  if (
    config['skill-sharing-enabled'] === 'true' &&
    !credentials.ownerToken
  ) {
    throw new Error('enabled skill sharing requires an owner smoke credential')
  }
  const operations = { ...defaultOperations(credentials), ...overrides }
  const initialService = operations.describeService(config)
  const previousRevision = activeRevision(initialService)
  const removeLegacyWriteToken = hasLegacyWriteToken(initialService)
  const servingRevision = operations.describeRevision(config, previousRevision)
  const servingMaximum = terraformRevisionShape(servingRevision).scaling.max
  const predecessorMaximum = config['max-instances-predecessor']
  if (
    servingMaximum !== config['max-instances'] &&
    servingMaximum !== predecessorMaximum
  ) {
    throw new Error('serving revision maximum is not the desired or reviewed predecessor')
  }
  const bootstrapSkillShape =
    config['allow-skill-shape-bootstrap'] === 'true' &&
    isPreSkillRevision(config, servingRevision, removeLegacyWriteToken)
  if (!bootstrapSkillShape) {
    assertTerraformRevision(
      config,
      servingRevision,
      'serving revision',
      removeLegacyWriteToken,
      servingMaximum
    )
  }
  await cleanupStaleCandidate(config, previousRevision, operations)

  let candidate = null
  let promotionStarted = false
  try {
    operations.deployCandidate(config, { removeLegacyWriteToken })
    candidate = taggedRevision(operations.describeService(config))
    if (!candidate) throw new Error('Cloud Run candidate tag was not created')
    const candidateRevision = operations.describeRevision(config, candidate.revision)
    const deployedImage = revisionImage(candidateRevision)
    if (deployedImage !== config.image) throw new Error('candidate revision does not use the requested image')
    assertCandidateEnvironment(config, servingRevision, candidateRevision)

    await operations.smokeCandidate(candidate.origin, config)
    promotionStarted = true
    operations.updateTraffic(config, [`--to-revisions=${candidate.revision}=100`])
    if (activeRevision(operations.describeService(config)) !== candidate.revision) {
      throw new Error('candidate revision did not receive canonical traffic')
    }
    await operations.smokeCanonical(config)
  } catch (error) {
    const recoveryErrors = []
    if (!candidate) {
      try {
        candidate = taggedRevision(operations.describeService(config))
      } catch (candidateError) {
        recoveryErrors.push(candidateError)
      }
    }
    if (promotionStarted) {
      try {
        operations.updateTraffic(config, [`--to-revisions=${previousRevision}=100`])
        if (activeRevision(operations.describeService(config)) !== previousRevision) {
          throw new Error('previous revision did not regain canonical traffic')
        }
        await operations.smokeCanonical(config)
      } catch (rollbackError) {
        recoveryErrors.push(rollbackError)
      }
    }
    try {
      await removeCandidateTag(config, operations)
      await deleteInactiveRevision(config, candidate?.revision, previousRevision, operations)
    } catch (cleanupError) {
      recoveryErrors.push(cleanupError)
    }
    throw aggregateFailure(error, recoveryErrors)
  }

  await removeCandidateTag(config, operations)
  process.stdout.write(
    `${JSON.stringify({
      event: 'artifact_api_deployed',
      authenticatedSmoke: Boolean(credentials.ownerToken),
      skillSmoke: config['skill-sharing-enabled'] === 'true',
      previousRevision,
      revision: candidate.revision
    })}\n`
  )
  return { previousRevision, revision: candidate.revision }
}

export async function main(argv = process.argv.slice(2)) {
  await deployArtifactApi(parseArguments(argv))
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  })
}
