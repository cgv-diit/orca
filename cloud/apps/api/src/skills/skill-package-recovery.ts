import { pathToFileURL } from 'node:url'
import { openSkillDatabase } from './skill-database.js'
import { GcsSkillPackageObjectStore } from './skill-package-object-store.js'
import { SkillPackageRepository } from './skill-package-repository.js'

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const GENERATION_PATTERN = /^[1-9][0-9]{0,18}$/
const APPLY_CONFIRMATION = 'RESTORE_STAGING_SKILL_OBJECT'
const STAGING_CONFIRMATION = 'DELETE_AND_RESTORE_STAGING_SKILL_OBJECT'

export type SkillPackageRecoveryConfig = {
  packageId: string
  versionId: string
  expectedGeneration?: string
  apply: boolean
  exerciseStaging: boolean
  confirmation?: string
}

export function parseSkillPackageRecoveryArguments(
  argv: readonly string[]
): SkillPackageRecoveryConfig {
  const values = new Map<string, string>()
  const flags = new Set<string>()
  for (const argument of argv) {
    const match = /^--([a-z-]+)=(.*)$/.exec(argument)
    if (match) {
      const name = match[1] as string
      const value = match[2] as string
      if (values.has(name) || flags.has(name))
        throw new Error('duplicate recovery argument')
      values.set(name, value)
      continue
    }
    const flag = /^--([a-z-]+)$/.exec(argument)?.[1]
    if (!flag || values.has(flag) || flags.has(flag))
      throw new Error('invalid recovery argument')
    flags.add(flag)
  }
  const allowedValues = new Set([
    'package-id',
    'version-id',
    'expected-generation',
    'confirmation'
  ])
  const allowedFlags = new Set(['apply', 'exercise-staging'])
  if (
    [...values.keys()].some((name) => !allowedValues.has(name)) ||
    [...flags].some((name) => !allowedFlags.has(name))
  ) {
    throw new Error('unsupported recovery argument')
  }
  const packageId = values.get('package-id') ?? ''
  const versionId = values.get('version-id') ?? ''
  const expectedGeneration = values.get('expected-generation')
  if (!ID_PATTERN.test(packageId) || !ID_PATTERN.test(versionId)) {
    throw new Error('invalid recovery identity')
  }
  if (expectedGeneration && !GENERATION_PATTERN.test(expectedGeneration)) {
    throw new Error('invalid recovery generation')
  }
  const exerciseStaging = flags.has('exercise-staging')
  if (!exerciseStaging && !expectedGeneration) {
    throw new Error('expected recovery generation is required')
  }
  if (
    !exerciseStaging &&
    flags.has('apply') &&
    values.get('confirmation') !== APPLY_CONFIRMATION
  ) {
    throw new Error('recovery apply requires explicit confirmation')
  }
  if (
    exerciseStaging &&
    (!flags.has('apply') || values.get('confirmation') !== STAGING_CONFIRMATION)
  ) {
    throw new Error('staging recovery exercise requires explicit confirmation')
  }
  return {
    packageId,
    versionId,
    ...(expectedGeneration ? { expectedGeneration } : {}),
    apply: flags.has('apply'),
    exerciseStaging,
    ...(values.has('confirmation')
      ? { confirmation: values.get('confirmation') }
      : {})
  }
}

export async function runSkillPackageRecovery(
  config: SkillPackageRecoveryConfig,
  environment = process.env
): Promise<Record<string, unknown>> {
  const databaseUrl = environment.ORCA_SKILLS_DATABASE_URL
  const bucketName = environment.ORCA_SKILL_PACKAGE_BUCKET
  if (!databaseUrl || !bucketName)
    throw new Error('skill recovery environment is incomplete')
  if (config.exerciseStaging && environment.ORCA_ENV !== 'staging') {
    throw new Error(
      'staging recovery exercise is unavailable in this environment'
    )
  }
  const database = await openSkillDatabase(databaseUrl)
  try {
    const repository = new SkillPackageRepository(database.pool)
    const objects = new GcsSkillPackageObjectStore(bucketName)
    const reference = await repository.readRecoveryReference(
      config.packageId,
      config.versionId
    )
    if (!reference)
      throw new Error('skill_package_recovery_reference_not_found')
    if (
      config.exerciseStaging &&
      !reference.name.startsWith('workflow-recovery-')
    ) {
      throw new Error('staging recovery exercise package is ineligible')
    }
    const expectedGeneration = config.expectedGeneration ?? reference.generation
    if (reference.generation !== expectedGeneration) {
      const state = await objects.inspectPublishedObjectRecovery(reference)
      if (state.state !== 'live')
        throw new Error('skill_package_recovery_generation_changed')
      return recoveryEvent(config, 'already-recovered')
    }
    if (config.exerciseStaging) {
      const state = await objects.inspectPublishedObjectRecovery(reference)
      if (state.state === 'live' && state.generation === reference.generation) {
        await objects.deletePublishedObject(reference)
        if (
          (await objects.inspectPublishedObjectRecovery(reference)).state !==
          'soft-deleted'
        ) {
          throw new Error(
            'staging recovery exercise did not soft-delete the object'
          )
        }
      }
    }
    const state = await objects.inspectPublishedObjectRecovery(reference)
    if (!config.apply) {
      return recoveryEvent(
        config,
        state.state === 'live' && state.generation === reference.generation
          ? 'not-required'
          : 'ready'
      )
    }
    const restored = await objects.restorePublishedObject(reference)
    if (restored.generation === reference.generation) {
      return recoveryEvent(config, 'not-required')
    }
    await repository.replaceRecoveredGeneration({
      reference,
      restoredGeneration: restored.generation
    })
    const verified = await repository.readRecoveryReference(
      config.packageId,
      config.versionId
    )
    if (!verified || verified.generation !== restored.generation) {
      throw new Error('skill_package_recovery_verification_failed')
    }
    return recoveryEvent(config, restored.alreadyLive ? 'resumed' : 'recovered')
  } finally {
    await database.close()
  }
}

function recoveryEvent(
  config: SkillPackageRecoveryConfig,
  status:
    | 'already-recovered'
    | 'not-required'
    | 'ready'
    | 'recovered'
    | 'resumed'
): Record<string, unknown> {
  return {
    event: 'skill_package_generation_recovery',
    packageId: config.packageId,
    versionId: config.versionId,
    status
  }
}

export async function main(argv = process.argv.slice(2)): Promise<void> {
  const event = await runSkillPackageRecovery(
    parseSkillPackageRecoveryArguments(argv)
  )
  process.stdout.write(`${JSON.stringify(event)}\n`)
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  main().catch((error) => {
    const category =
      error instanceof Error && /^[a-z0-9_ ]{1,128}$/.test(error.message)
        ? error.message
        : 'skill_package_recovery_failed'
    process.stderr.write(`${category}\n`)
    process.exitCode = 1
  })
}
