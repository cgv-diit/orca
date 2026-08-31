import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const GENERATION_PATTERN = /^[1-9][0-9]{0,18}$/
const IMAGE_PATTERN =
  /^us-central1-docker\.pkg\.dev\/onorca-cloud-staging\/[a-z0-9-]+\/[a-z0-9-]+@sha256:[a-f0-9]{64}$/
const SERVICE_ACCOUNT =
  'orca-cloud-staging-api@onorca-cloud-staging.iam.gserviceaccount.com'
const PROJECT = 'onorca-cloud-staging'
const REGION = 'us-central1'

function parseArguments(argv) {
  const values = new Map()
  for (let index = 0; index < argv.length; index += 2) {
    const name = argv[index]
    const value = argv[index + 1]
    if (!name?.startsWith('--') || !value || value.startsWith('--')) {
      throw new Error('invalid skill recovery job argument')
    }
    const key = name.slice(2)
    if (values.has(key))
      throw new Error('duplicate skill recovery job argument')
    values.set(key, value)
  }
  const allowed = new Set([
    'bucket',
    'cloudsql-instance',
    'confirmation',
    'database-secret',
    'exercise-staging',
    'expected-generation',
    'image',
    'job',
    'mode',
    'package-id',
    'project',
    'region',
    'service-account',
    'version-id'
  ])
  if ([...values.keys()].some((key) => !allowed.has(key))) {
    throw new Error('unsupported skill recovery job argument')
  }
  const config = Object.fromEntries(values)
  if (
    config.project !== PROJECT ||
    config.region !== REGION ||
    config['service-account'] !== SERVICE_ACCOUNT ||
    !/^orca-skill-recovery-staging-[a-z0-9-]{1,24}$/.test(config.job ?? '') ||
    !IMAGE_PATTERN.test(config.image ?? '') ||
    config.bucket !== 'onorca-cloud-staging-skill-packages' ||
    config['cloudsql-instance'] !==
      'onorca-cloud-staging:us-central1:orca-cloud-staging-auth-db' ||
    config['database-secret'] !== 'orca-cloud-skills-database-url' ||
    !ID_PATTERN.test(config['package-id'] ?? '') ||
    !ID_PATTERN.test(config['version-id'] ?? '') ||
    !['apply', 'dry-run'].includes(config.mode) ||
    !['true', 'false'].includes(config['exercise-staging'] ?? 'false')
  ) {
    throw new Error('unsafe skill recovery job configuration')
  }
  const exerciseStaging = config['exercise-staging'] === 'true'
  if (
    (!exerciseStaging &&
      !GENERATION_PATTERN.test(config['expected-generation'] ?? '')) ||
    (!exerciseStaging &&
      config.mode === 'apply' &&
      config.confirmation !== 'RESTORE_STAGING_SKILL_OBJECT') ||
    (exerciseStaging &&
      (config.mode !== 'apply' ||
        config.confirmation !== 'DELETE_AND_RESTORE_STAGING_SKILL_OBJECT'))
  ) {
    throw new Error('unsafe skill recovery operation')
  }
  return { ...config, exerciseStaging }
}

function defaultCommand(args) {
  const result = spawnSync('gcloud', args, { stdio: 'inherit' })
  if (result.status !== 0)
    throw new Error(`gcloud skill recovery operation failed (${result.status})`)
}

export function runSkillRecoveryJob(argv, overrides = {}) {
  const config = parseArguments(argv)
  const command = overrides.command ?? defaultCommand
  const recoveryArguments = [
    'apps/api/dist/skills/skill-package-recovery.js',
    `--package-id=${config['package-id']}`,
    `--version-id=${config['version-id']}`,
    ...(config['expected-generation']
      ? [`--expected-generation=${config['expected-generation']}`]
      : []),
    ...(config.mode === 'apply' ? ['--apply'] : []),
    ...(!config.exerciseStaging && config.mode === 'apply'
      ? ['--confirmation=RESTORE_STAGING_SKILL_OBJECT']
      : []),
    ...(config.exerciseStaging
      ? [
          '--exercise-staging',
          '--confirmation=DELETE_AND_RESTORE_STAGING_SKILL_OBJECT'
        ]
      : [])
  ]
  let deployed = false
  try {
    command([
      'run',
      'jobs',
      'deploy',
      config.job,
      '--project',
      PROJECT,
      '--region',
      REGION,
      '--image',
      config.image,
      '--service-account',
      SERVICE_ACCOUNT,
      '--set-cloudsql-instances',
      config['cloudsql-instance'],
      '--set-secrets',
      `ORCA_SKILLS_DATABASE_URL=${config['database-secret']}:latest`,
      '--set-env-vars',
      `ORCA_ENV=staging,ORCA_SKILL_PACKAGE_BUCKET=${config.bucket}`,
      '--command',
      'node',
      '--args',
      recoveryArguments.join(','),
      '--tasks=1',
      '--parallelism=1',
      '--max-retries=0',
      '--task-timeout=10m',
      '--cpu=1',
      '--memory=512Mi',
      '--quiet'
    ])
    deployed = true
    const attempts = config.mode === 'apply' ? 2 : 1
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        command([
          'run',
          'jobs',
          'execute',
          config.job,
          '--project',
          PROJECT,
          '--region',
          REGION,
          '--wait'
        ])
        break
      } catch (error) {
        if (attempt === attempts) throw error
      }
    }
  } finally {
    if (deployed) {
      command([
        'run',
        'jobs',
        'delete',
        config.job,
        '--project',
        PROJECT,
        '--region',
        REGION,
        '--quiet'
      ])
    }
  }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  try {
    runSkillRecoveryJob(process.argv.slice(2))
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exitCode = 1
  }
}
