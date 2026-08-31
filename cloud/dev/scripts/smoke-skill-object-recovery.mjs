import { randomUUID } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { requestGitHubSmokeTokens } from './github-smoke-token.mjs'
import {
  createShare,
  publishSkillFixture,
  verifyGrant,
  workflowSkillBundleFixture
} from './smoke-skill-deployment.mjs'

const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

export function parseRecoverySmokeArguments(argv) {
  const [command, ...rest] = argv
  if (!['cleanup', 'prepare', 'verify'].includes(command)) {
    throw new Error('expected recovery smoke command')
  }
  const values = new Map()
  for (let index = 0; index < rest.length; index += 2) {
    const name = rest[index]
    const value = rest[index + 1]
    if (!name?.startsWith('--') || !value || value.startsWith('--')) {
      throw new Error('invalid recovery smoke argument')
    }
    const key = name.slice(2)
    if (values.has(key)) throw new Error('duplicate recovery smoke argument')
    values.set(key, value)
  }
  if (
    values.size !== 3 ||
    !values.has('api-origin') ||
    !values.has('auth-origin') ||
    !values.has('state-file')
  ) {
    throw new Error('expected API origin, Auth origin, and state file')
  }
  return {
    command,
    apiOrigin: canonicalOrigin(values.get('api-origin')),
    authOrigin: canonicalOrigin(values.get('auth-origin')),
    stateFile: values.get('state-file')
  }
}

function canonicalOrigin(value) {
  const url = new URL(value)
  if (
    url.protocol !== 'https:' ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('recovery smoke origin must be canonical HTTPS')
  }
  return url.origin
}

export function readRecoverySmokeState(path, requireShare = false) {
  const state = JSON.parse(readFileSync(path, 'utf8'))
  if (
    !state ||
    typeof state.packageId !== 'string' ||
    !ID_PATTERN.test(state.packageId) ||
    typeof state.versionId !== 'string' ||
    !ID_PATTERN.test(state.versionId) ||
    (requireShare &&
      (typeof state.shareId !== 'string' || !ID_PATTERN.test(state.shareId))) ||
    (!requireShare &&
      state.shareId !== null &&
      (typeof state.shareId !== 'string' || !ID_PATTERN.test(state.shareId))) ||
    typeof state.archiveSha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(state.archiveSha256)
  ) {
    throw new Error('recovery smoke state is invalid')
  }
  return state
}

async function prepare(config, ownerToken, dependencies) {
  const suffix = dependencies.randomUUID().replaceAll('-', '').slice(0, 16)
  const fixture = dependencies.workflowSkillBundleFixture({
    packageId: `recoverypkg_${suffix}`,
    versionId: `recoveryv1_${suffix}`,
    name: `workflow-recovery-${suffix}`,
    revision: 1
  })
  await dependencies.publishSkillFixture(
    config.apiOrigin,
    dependencies.fetch,
    ownerToken,
    fixture,
    `recovery_upload_${suffix}`
  )
  const state = {
    packageId: fixture.manifest.packageId,
    versionId: fixture.manifest.versionId,
    shareId: null,
    archiveSha256: fixture.archiveSha256
  }
  dependencies.writeFileSync(config.stateFile, JSON.stringify(state), {
    mode: 0o600
  })
  const share = await dependencies.createShare(
    config.apiOrigin,
    dependencies.fetch,
    ownerToken,
    fixture.manifest.packageId,
    `recovery_share_${suffix}`,
    { pinnedVersionId: fixture.manifest.versionId }
  )
  dependencies.writeFileSync(
    config.stateFile,
    JSON.stringify({ ...state, shareId: share.id }),
    { mode: 0o600 }
  )
  process.stdout.write(
    `${JSON.stringify({ event: 'skill_recovery_smoke_prepared', packageId: fixture.manifest.packageId, versionId: fixture.manifest.versionId })}\n`
  )
}

async function verify(config, state, dependencies) {
  const fixture = {
    archiveSha256: state.archiveSha256,
    manifest: { versionId: state.versionId }
  }
  await dependencies.verifyGrant(
    config.apiOrigin,
    dependencies.fetch,
    state.shareId,
    fixture,
    'local'
  )
  process.stdout.write(
    `${JSON.stringify({ event: 'skill_recovery_smoke_verified', packageId: state.packageId, versionId: state.versionId })}\n`
  )
}

async function deletePackage(config, state, ownerToken, dependencies) {
  const response = await dependencies.fetch(
    `${config.apiOrigin}/v1/skill-packages/${state.packageId}`,
    {
      method: 'DELETE',
      headers: { authorization: `Bearer ${ownerToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(30_000)
    }
  )
  if (![204, 404].includes(response.status)) {
    throw new Error(`recovery smoke cleanup failed with ${response.status}`)
  }
  await response.body?.cancel()
}

export async function runSkillObjectRecoverySmoke(argv, overrides = {}) {
  const config = parseRecoverySmokeArguments(argv)
  const dependencies = {
    createShare,
    fetch,
    publishSkillFixture,
    randomUUID,
    requestGitHubSmokeTokens,
    verifyGrant,
    workflowSkillBundleFixture,
    writeFileSync,
    ...overrides
  }
  const tokens = await dependencies.requestGitHubSmokeTokens(config.authOrigin)
  if (config.command === 'prepare') {
    await prepare(config, tokens.owner.accessToken, dependencies)
    return
  }
  const state = readRecoverySmokeState(
    config.stateFile,
    config.command === 'verify'
  )
  if (config.command === 'verify') await verify(config, state, dependencies)
  await deletePackage(config, state, tokens.owner.accessToken, dependencies)
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  runSkillObjectRecoverySmoke(process.argv.slice(2)).catch((error) => {
    process.stderr.write(
      `${error instanceof Error ? error.message : String(error)}\n`
    )
    process.exitCode = 1
  })
}
