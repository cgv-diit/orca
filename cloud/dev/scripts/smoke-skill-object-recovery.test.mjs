import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  parseRecoverySmokeArguments,
  readRecoverySmokeState,
  runSkillObjectRecoverySmoke
} from './smoke-skill-object-recovery.mjs'

const argumentsFor = (command, stateFile = '/tmp/recovery-state.json') => [
  command,
  '--api-origin',
  'https://cloud-api-staging.onorca.dev',
  '--auth-origin',
  'https://auth-staging.onorca.dev',
  '--state-file',
  stateFile
]

const tokens = async () => ({ owner: { accessToken: 'owner-token' } })

test('accepts only canonical origins and one value for every argument', () => {
  assert.equal(
    parseRecoverySmokeArguments(argumentsFor('prepare')).apiOrigin,
    'https://cloud-api-staging.onorca.dev'
  )
  assert.throws(() =>
    parseRecoverySmokeArguments([
      ...argumentsFor('prepare'),
      '--state-file',
      '/tmp/other.json'
    ])
  )
  assert.throws(() =>
    parseRecoverySmokeArguments([
      'prepare',
      '--api-origin',
      'http://cloud-api-staging.onorca.dev',
      '--auth-origin',
      'https://auth-staging.onorca.dev',
      '--state-file',
      '/tmp/state.json'
    ])
  )
})

test('persists cleanup identity before share creation', async () => {
  const writes = []
  const fixture = {
    archiveSha256: 'a'.repeat(64),
    manifest: {
      packageId: 'recoverypkg_123',
      versionId: 'recoveryv1_123'
    }
  }
  await assert.rejects(() =>
    runSkillObjectRecoverySmoke(argumentsFor('prepare'), {
      createShare: async () => {
        throw new Error('share failed')
      },
      publishSkillFixture: async () => undefined,
      randomUUID: () => '12345678-1234-1234-1234-123456789abc',
      requestGitHubSmokeTokens: tokens,
      workflowSkillBundleFixture: () => fixture,
      writeFileSync: (_path, value, options) => writes.push({ value, options })
    })
  )

  assert.equal(writes.length, 1)
  assert.deepEqual(JSON.parse(writes[0].value), {
    packageId: fixture.manifest.packageId,
    versionId: fixture.manifest.versionId,
    shareId: null,
    archiveSha256: fixture.archiveSha256
  })
  assert.deepEqual(writes[0].options, { mode: 0o600 })
})

test('cleanup accepts a state written before share creation', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'orca-skill-recovery-'))
  const stateFile = join(directory, 'state.json')
  writeFileSync(
    stateFile,
    JSON.stringify({
      packageId: 'recoverypkg_123',
      versionId: 'recoveryv1_123',
      shareId: null,
      archiveSha256: 'a'.repeat(64)
    })
  )
  try {
    assert.equal(readRecoverySmokeState(stateFile).shareId, null)
    let deleted = false
    await runSkillObjectRecoverySmoke(argumentsFor('cleanup', stateFile), {
      fetch: async (_url, init) => {
        assert.equal(init.method, 'DELETE')
        assert.equal(init.headers.authorization, 'Bearer owner-token')
        deleted = true
        return new Response(null, { status: 204 })
      },
      requestGitHubSmokeTokens: tokens
    })
    assert.equal(deleted, true)
    assert.throws(() => readRecoverySmokeState(stateFile, true))
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
