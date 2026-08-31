import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLocalJWKSet, exportJWK, generateKeyPair, jwtVerify, SignJWT } from 'jose'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Hono } from 'hono'
import { loadConfig, type OrcaCloudConfig } from './config.js'
import { openInMemoryDatabase, type SqlClient } from './db/database.js'
import { DevIdentityProvider } from './idp/dev-identity-provider.js'
import { DevOrgDirectory } from './accounts/dev-org-directory.js'
import { createApp } from './http/app.js'
import { deriveRelayHostId } from './http/relay-token-route.js'
import {
  createGitHubSmokeIdentityVerifier,
  githubSmokeAudience,
  isRelayAsiaLoadSmokeIdentity,
  type GitHubSmokeIdentityVerifier
} from './auth/github-smoke-identity.js'
import { verifyAccessToken } from './tokens/access-tokens.js'
import { loadSigningKeys, type SigningKeys } from './tokens/signing-keys.js'

const GITHUB_ENV = {
  ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY: 'stablyai/orca',
  ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY_ID: '1183888342',
  ORCA_CLOUD_GITHUB_SMOKE_OWNER_ID: '127256420',
  ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF:
    'stablyai/orca/.github/workflows/cloud-deploy-staging.yml@refs/heads/main',
  ORCA_CLOUD_GITHUB_SMOKE_REF: 'refs/heads/main',
  ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT: 'staging',
  ORCA_CLOUD_GITHUB_SMOKE_EVENT_NAME: 'workflow_dispatch'
}
const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com'

function verifiedClaims(workflowRef = GITHUB_ENV.ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF) {
  return {
    runId: '12345',
    runAttempt: '1',
    sha: 'a'.repeat(40),
    workflowRef
  }
}

function config(): OrcaCloudConfig {
  return loadConfig({ PORT: '8787', ...GITHUB_ENV })
}

async function signedGitHubToken(
  authConfig: OrcaCloudConfig,
  overrides: Record<string, unknown> = {}
) {
  const pair = await generateKeyPair('RS256')
  const publicJwk = await exportJWK(pair.publicKey)
  const key = createLocalJWKSet({ keys: [{ ...publicJwk, kid: 'github-test', alg: 'RS256' }] })
  const claims = {
    repository: 'stablyai/orca',
    repository_id: '1183888342',
    repository_owner_id: '127256420',
    ref: 'refs/heads/main',
    workflow_ref: GITHUB_ENV.ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF,
    environment: 'staging',
    event_name: 'workflow_dispatch',
    run_id: '12345',
    run_attempt: '1',
    sha: 'a'.repeat(40),
    ...overrides
  }
  const token = await new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'github-test' })
    .setIssuer(GITHUB_ISSUER)
    .setAudience(githubSmokeAudience(authConfig))
    .setSubject(`repo:stablyai/orca:environment:${claims.environment}`)
    .setIssuedAt()
    .setExpirationTime('5m')
    .sign(pair.privateKey)
  return { key, token }
}

describe('GitHub smoke identity', () => {
  it('requires GitHub signature and an exact staging smoke workflow', async () => {
    const authConfig = config()
    const valid = await signedGitHubToken(authConfig)
    const verifier = createGitHubSmokeIdentityVerifier(authConfig, valid.key)
    await expect(verifier.verify(valid.token)).resolves.toEqual({
      status: 'valid',
      claims: verifiedClaims()
    })

    const finalizationLoad = await signedGitHubToken(authConfig, {
      workflow_ref:
        'stablyai/orca/.github/workflows/cloud-load-skill-finalization-staging.yml@refs/heads/main'
    })
    await expect(
      createGitHubSmokeIdentityVerifier(authConfig, finalizationLoad.key).verify(
        finalizationLoad.token
      )
    ).resolves.toEqual({
      status: 'valid',
      claims: verifiedClaims(
        'stablyai/orca/.github/workflows/cloud-load-skill-finalization-staging.yml@refs/heads/main'
      )
    })

    const physicalHost = await signedGitHubToken(authConfig, {
      workflow_ref:
        'stablyai/orca/.github/workflows/cloud-skill-physical-host-staging.yml@refs/heads/main'
    })
    await expect(
      createGitHubSmokeIdentityVerifier(authConfig, physicalHost.key).verify(physicalHost.token)
    ).resolves.toEqual({
      status: 'valid',
      claims: verifiedClaims(
        'stablyai/orca/.github/workflows/cloud-skill-physical-host-staging.yml@refs/heads/main'
      )
    })

    const relayAsiaProof = await signedGitHubToken(authConfig, {
      workflow_ref:
        'stablyai/orca/.github/workflows/cloud-prove-relay-asia-staging.yml@refs/heads/main'
    })
    await expect(
      createGitHubSmokeIdentityVerifier(authConfig, relayAsiaProof.key).verify(relayAsiaProof.token)
    ).resolves.toEqual({
      status: 'valid',
      claims: verifiedClaims(
        'stablyai/orca/.github/workflows/cloud-prove-relay-asia-staging.yml@refs/heads/main'
      )
    })
    expect(isRelayAsiaLoadSmokeIdentity(
      authConfig,
      verifiedClaims(
        'stablyai/orca/.github/workflows/cloud-prove-relay-asia-staging.yml@refs/heads/main'
      )
    )).toBe(true)

    const wrongWorkflow = await signedGitHubToken(authConfig, {
      workflow_ref: 'stablyai/orca/.github/workflows/cloud-deploy-production.yml@refs/heads/main'
    })
    await expect(
      createGitHubSmokeIdentityVerifier(authConfig, wrongWorkflow.key).verify(wrongWorkflow.token)
    ).resolves.toEqual({ status: 'invalid' })
  })

  it('accepts only the exact production deploy workflow in production', async () => {
    const productionEnvironment = {
      ...GITHUB_ENV,
      ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF:
        'stablyai/orca/.github/workflows/cloud-deploy-production.yml@refs/heads/main',
      ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT: 'production'
    }
    const authConfig = loadConfig({ PORT: '8787', ...productionEnvironment })
    const valid = await signedGitHubToken(authConfig, {
      workflow_ref: productionEnvironment.ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF,
      environment: 'production'
    })
    await expect(
      createGitHubSmokeIdentityVerifier(authConfig, valid.key).verify(valid.token)
    ).resolves.toEqual({
      status: 'valid',
      claims: verifiedClaims(productionEnvironment.ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF)
    })

    const relayAsiaAdmission = await signedGitHubToken(authConfig, {
      workflow_ref:
        'stablyai/orca/.github/workflows/cloud-operate-relay-asia-admission.yml@refs/heads/main',
      environment: 'production'
    })
    await expect(
      createGitHubSmokeIdentityVerifier(authConfig, relayAsiaAdmission.key).verify(
        relayAsiaAdmission.token
      )
    ).resolves.toEqual({
      status: 'valid',
      claims: verifiedClaims(
        'stablyai/orca/.github/workflows/cloud-operate-relay-asia-admission.yml@refs/heads/main'
      )
    })
    expect(isRelayAsiaLoadSmokeIdentity(
      authConfig,
      verifiedClaims(
        'stablyai/orca/.github/workflows/cloud-operate-relay-asia-admission.yml@refs/heads/main'
      )
    )).toBe(true)
    expect(isRelayAsiaLoadSmokeIdentity(
      authConfig,
      verifiedClaims(productionEnvironment.ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF)
    )).toBe(false)

    const stagingOnly = await signedGitHubToken(authConfig, {
      workflow_ref:
        'stablyai/orca/.github/workflows/cloud-load-skill-finalization-staging.yml@refs/heads/main',
      environment: 'production'
    })
    await expect(
      createGitHubSmokeIdentityVerifier(authConfig, stagingOnly.key).verify(stagingOnly.token)
    ).resolves.toEqual({ status: 'invalid' })

    const relayAsiaProof = await signedGitHubToken(authConfig, {
      workflow_ref:
        'stablyai/orca/.github/workflows/cloud-prove-relay-asia-staging.yml@refs/heads/main',
      environment: 'production'
    })
    await expect(
      createGitHubSmokeIdentityVerifier(authConfig, relayAsiaProof.key).verify(relayAsiaProof.token)
    ).resolves.toEqual({ status: 'invalid' })
  })

  describe('token route', () => {
    let app: Hono
    let db: SqlClient
    let authConfig: OrcaCloudConfig
    let keys: SigningKeys

    beforeEach(async () => {
      authConfig = config()
      db = await openInMemoryDatabase()
      keys = loadSigningKeys(mkdtempSync(join(tmpdir(), 'orca-cloud-github-smoke-')), undefined)
    })

    function create(verifier: GitHubSmokeIdentityVerifier) {
      app = createApp({
        db,
        config: authConfig,
        keys,
        idp: new DevIdentityProvider(authConfig.publicUrl),
        orgDirectory: new DevOrgDirectory(db),
        githubSmokeVerifier: verifier
      })
    }

    it('mints bounded fixed principals without refresh credentials', async () => {
      create({
        async verify() {
          return {
            status: 'valid',
            claims: verifiedClaims()
          }
        }
      })
      const response = await app.request('/v1/internal/github-smoke-token', {
        method: 'POST',
        headers: { authorization: 'Bearer github-oidc' }
      })
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toBe('no-store')
      const result = (await response.json()) as {
        accessTokens: Record<string, { userId: string; accessToken: string; expiresAt: number }>
      }
      expect(Object.keys(result.accessTokens).sort()).toEqual(['outsider', 'owner', 'recipient'])
      expect(JSON.stringify(result)).not.toContain('refreshToken')
      for (const principal of Object.values(result.accessTokens)) {
        const claims = await verifyAccessToken(keys, authConfig.issuer, principal.accessToken)
        expect(claims?.userId).toBe(principal.userId)
        expect(principal.expiresAt).toBeLessThanOrEqual(Date.now() + 600_000)
      }
      const audit = await db.query(
        `SELECT type, detail_json FROM audit_events WHERE type = ?`,
        ['github-smoke-token-issued']
      )
      expect(audit).toHaveLength(1)
      expect(String(audit[0]?.detail_json)).not.toContain('github-oidc')
    })

    it('mints an exact workflow-bound Relay Asia principal batch', async () => {
      create({
        async verify() {
          return {
            status: 'valid',
            claims: verifiedClaims(
              'stablyai/orca/.github/workflows/cloud-prove-relay-asia-staging.yml@refs/heads/main'
            )
          }
        }
      })
      const response = await app.request('/v1/internal/github-smoke-token', {
        method: 'POST',
        headers: {
          authorization: 'Bearer github-oidc',
          'content-type': 'application/json'
        },
        body: JSON.stringify({ relayAsiaLoad: { v: 1, shardIndex: 2, principalCount: 32 } })
      })
      expect(response.status).toBe(200)
      const result = (await response.json()) as {
        relayAsiaLoadPrincipals: Array<{
          principalIndex: number
          userId: string
          profileId: string
          accessToken: string
          expiresAt: number
        }>
      }
      expect(result.relayAsiaLoadPrincipals).toHaveLength(32)
      expect(new Set(result.relayAsiaLoadPrincipals.map(({ userId }) => userId)).size).toBe(32)
      expect(JSON.stringify(result)).not.toContain('refreshToken')
      for (const [index, principal] of result.relayAsiaLoadPrincipals.entries()) {
        expect(principal.principalIndex).toBe(index)
        const claims = await verifyAccessToken(keys, authConfig.issuer, principal.accessToken)
        expect(claims).toBeNull()
        const { payload } = await jwtVerify(principal.accessToken, keys.publicKey, {
          issuer: authConfig.issuer,
          audience: 'orca-relay-asia-load',
          algorithms: ['ES256']
        })
        expect(payload).toMatchObject({
          sub: principal.userId,
          prof: principal.profileId,
          syntheticPurpose: 'relay-asia-load'
        })
      }

      const durableSession = await app.request('/v1/desktop/auth/profile', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${result.relayAsiaLoadPrincipals[0]?.accessToken}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({ name: 'Synthetic load profile' })
      })
      expect(durableSession.status).toBe(401)
      expect(JSON.stringify(await durableSession.json())).not.toContain('refreshToken')

      const hostPublicKey = Buffer.alloc(32, 7)
      const relayToken = await app.request('/v1/desktop/auth/relay-token', {
        method: 'POST',
        headers: {
          authorization: `Bearer ${result.relayAsiaLoadPrincipals[0]?.accessToken}`,
          'content-type': 'application/json'
        },
        body: JSON.stringify({
          relayHostId: deriveRelayHostId(hostPublicKey),
          hostPublicKeyB64: hostPublicKey.toString('base64')
        })
      })
      expect(relayToken.status).toBe(200)
      const relayTokenBody = (await relayToken.json()) as {
        relayToken: string
        expiresAt: number
      }
      const { payload } = await jwtVerify(relayTokenBody.relayToken, keys.publicKey, {
        issuer: authConfig.issuer,
        audience: 'orca-relay',
        algorithms: ['ES256']
      })
      expect(payload).toMatchObject({
        sub: result.relayAsiaLoadPrincipals[0]?.userId,
        prof: result.relayAsiaLoadPrincipals[0]?.profileId,
        relayHostId: deriveRelayHostId(hostPublicKey),
        purpose: 'host-control'
      })
      expect(payload.org).toBeUndefined()
      expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(300)
    })

    it('rejects Relay Asia batches from other workflows and beyond the fixed bound', async () => {
      create({
        async verify() {
          return { status: 'valid', claims: verifiedClaims() }
        }
      })
      const exchange = (principalCount: number) => app.request('/v1/internal/github-smoke-token', {
        method: 'POST',
        headers: {
          authorization: 'Bearer github-oidc',
          'content-type': 'application/json'
        },
        body: JSON.stringify({ relayAsiaLoad: { v: 1, shardIndex: 0, principalCount } })
      })
      expect((await exchange(32)).status).toBe(403)
      expect((await exchange(33)).status).toBe(400)
    })

    it('fails closed without a valid GitHub identity', async () => {
      create({ async verify() { return { status: 'invalid' } } })
      const response = await app.request('/v1/internal/github-smoke-token', {
        method: 'POST',
        headers: { authorization: 'Bearer invalid' }
      })
      expect(response.status).toBe(401)
      expect(await response.json()).toEqual({ error: 'invalid_smoke_identity' })
    })
  })
})
