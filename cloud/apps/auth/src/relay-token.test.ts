import { randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SignJWT, decodeProtectedHeader, jwtVerify } from 'jose'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Hono } from 'hono'
import type { OrcaCloudConfig } from './config.js'
import { openInMemoryDatabase, type SqlClient } from './db/database.js'
import { DevIdentityProvider } from './idp/dev-identity-provider.js'
import { DevOrgDirectory } from './accounts/dev-org-directory.js'
import { createApp } from './http/app.js'
import { deriveRelayHostId } from './http/relay-token-route.js'
import {
  mintAccessToken,
  mintRelayAsiaLoadAccessToken
} from './tokens/access-tokens.js'
import { loadSigningKeys, type SigningKeys } from './tokens/signing-keys.js'

const PUBLIC_URL = 'http://127.0.0.1:8787'

function testConfig(): OrcaCloudConfig {
  return {
    port: 8787,
    publicUrl: PUBLIC_URL,
    issuer: PUBLIC_URL,
    dataDir: mkdtempSync(join(tmpdir(), 'orca-cloud-relay-token-test-')),
    databaseUrl: undefined,
    desktopClientId: 'orca-desktop',
    shareClientId: 'orca-share',
    shareRedirectUris: ['http://localhost:45961/'],
    accessTokenTtlSeconds: 600,
    refreshTokenTtlMs: 30 * 24 * 60 * 60 * 1000,
    signingKeyPem: undefined,
    idp: { kind: 'dev' }
  }
}

describe('relay-token exchange', () => {
  let app: Hono
  let db: SqlClient
  let config: OrcaCloudConfig
  let keys: SigningKeys
  let accessToken: string
  const userId = 'usr_relay_test'
  const profileId = 'prof_relay_test'
  const orgId = 'org_relay_test'
  const hostPublicKey = randomBytes(32)
  const hostPublicKeyB64 = hostPublicKey.toString('base64')
  const relayHostId = deriveRelayHostId(hostPublicKey)

  beforeEach(async () => {
    config = testConfig()
    db = await openInMemoryDatabase()
    keys = loadSigningKeys(config.dataDir, undefined)
    app = createApp({
      db,
      config,
      keys,
      idp: new DevIdentityProvider(PUBLIC_URL),
      orgDirectory: new DevOrgDirectory(db)
    })
    const now = Date.now()
    await db.query(
      `INSERT INTO users (id, provider, provider_user_id, email, display_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [userId, 'dev', 'relay-test', 'relay@example.com', 'Relay Test', now, now]
    )
    await db.query(
      `INSERT INTO orgs (id, provider, provider_org_id, name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [orgId, 'dev', 'relay-org', 'Relay Org', now, now]
    )
    await db.query(
      `INSERT INTO org_memberships (user_id, org_id, role, updated_at) VALUES (?, ?, ?, ?)`,
      [userId, orgId, 'member', now]
    )
    await db.query(
      `INSERT INTO cloud_profiles
       (id, user_id, org_id, display_name, local_profile_id, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [profileId, userId, orgId, 'Relay profile', 'local-relay', now, now]
    )
    accessToken = (
      await mintAccessToken(keys, config.issuer, 600, {
        userId,
        profileId,
        // The exchange must ignore this stale claim and resolve the profile.
        orgId: 'org_stale_claim',
        email: 'relay@example.com'
      })
    ).token
  })

  async function exchange(
    body: unknown,
    token: string | null = accessToken
  ): Promise<Response> {
    return await app.request('/v1/desktop/auth/relay-token', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token ? { authorization: `Bearer ${token}` } : {})
      },
      body: JSON.stringify(body)
    })
  }

  it('mints a five-minute host-bound ES256 token from authoritative identity state', async () => {
    const before = Date.now()
    const response = await exchange({ relayHostId, hostPublicKeyB64 })
    const after = Date.now()

    expect(response.status).toBe(200)
    const result = (await response.json()) as { relayToken: string; expiresAt: number }
    expect(result.expiresAt).toBeGreaterThanOrEqual(before + 300_000)
    expect(result.expiresAt).toBeLessThanOrEqual(after + 300_000)
    expect(decodeProtectedHeader(result.relayToken)).toEqual({ alg: 'ES256', kid: keys.keyId })

    const { payload } = await jwtVerify(result.relayToken, keys.publicKey, {
      issuer: config.issuer,
      audience: 'orca-relay',
      algorithms: ['ES256']
    })
    expect(payload).toMatchObject({
      sub: userId,
      prof: profileId,
      org: orgId,
      relayHostId,
      purpose: 'host-control'
    })
    expect((payload.exp ?? 0) - (payload.iat ?? 0)).toBe(300)

    const jwks = (await (await app.request('/.well-known/jwks.json')).json()) as {
      keys: Array<{ kid?: string }>
    }
    expect(jwks.keys.map((key) => key.kid)).toContain(keys.keyId)
  })

  it('rejects malformed synthetic Relay Asia identities without profile fallback', async () => {
    const malformed = (
      await mintRelayAsiaLoadAccessToken(keys, config.issuer, 600, {
        userId: 'usr_relay_asia_load_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        profileId: 'prof_relay_asia_load_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
        orgId: undefined,
        email: 'load@smoke.invalid'
      })
    ).token
    const response = await exchange({ relayHostId, hostPublicKeyB64 }, malformed)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'invalid_token' })
  })

  it('rejects a synthetic marker carried by the ordinary access-token audience', async () => {
    const suffix = 'a'.repeat(32)
    const token = await new SignJWT({
      prof: `prof_relay_asia_load_${suffix}`,
      email: 'load@smoke.invalid',
      syntheticPurpose: 'relay-asia-load'
    })
      .setProtectedHeader({ alg: 'ES256', kid: keys.keyId })
      .setIssuer(config.issuer)
      .setAudience('orca-cloud')
      .setSubject(`usr_relay_asia_load_${suffix}`)
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(keys.privateKey)

    const response = await exchange({ relayHostId, hostPublicKeyB64 }, token)
    expect(response.status).toBe(401)
    expect(await response.json()).toEqual({ error: 'invalid_token' })
  })

  it('rejects missing, invalid, and wrong-audience bearer tokens', async () => {
    expect((await exchange({ relayHostId, hostPublicKeyB64 }, null)).status).toBe(401)
    expect((await exchange({ relayHostId, hostPublicKeyB64 }, 'not-a-jwt')).status).toBe(401)

    const relayAudienceToken = await new SignJWT({ prof: profileId })
      .setProtectedHeader({ alg: 'ES256', kid: keys.keyId })
      .setIssuer(config.issuer)
      .setAudience('orca-relay')
      .setSubject(userId)
      .setExpirationTime('5m')
      .sign(keys.privateKey)
    expect((await exchange({ relayHostId, hostPublicKeyB64 }, relayAudienceToken)).status).toBe(401)

    const expiredToken = await new SignJWT({ prof: profileId })
      .setProtectedHeader({ alg: 'ES256', kid: keys.keyId })
      .setIssuer(config.issuer)
      .setAudience('orca-cloud')
      .setSubject(userId)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 60)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 1)
      .sign(keys.privateKey)
    expect((await exchange({ relayHostId, hostPublicKeyB64 }, expiredToken)).status).toBe(401)
  })

  it('strictly validates the canonical 32-byte key and its derived host id', async () => {
    const cases: unknown[] = [
      null,
      {},
      { relayHostId, hostPublicKeyB64, unexpected: true },
      { relayHostId: `${relayHostId}x`, hostPublicKeyB64 },
      { relayHostId, hostPublicKeyB64: randomBytes(31).toString('base64') },
      { relayHostId, hostPublicKeyB64: hostPublicKeyB64.slice(0, -1) + 'A' },
      { relayHostId, hostPublicKeyB64: 'A'.repeat(10_000) }
    ]
    for (const body of cases) {
      expect((await exchange(body)).status).toBe(400)
    }

    const mismatched = await exchange({
      relayHostId: deriveRelayHostId(randomBytes(32)),
      hostPublicKeyB64
    })
    expect(mismatched.status).toBe(400)
    expect(await mismatched.json()).toEqual({ error: 'invalid_host_identity' })
  })

  it('re-resolves profile ownership, active org membership, and relay.use', async () => {
    await db.query(
      `INSERT INTO org_entitlements (org_id, flags_json, updated_at) VALUES (?, ?, ?)`,
      [orgId, JSON.stringify({ 'relay.use': false }), Date.now()]
    )
    const disabled = await exchange({ relayHostId, hostPublicKeyB64 })
    expect(disabled.status).toBe(403)
    expect(await disabled.json()).toEqual({ error: 'relay_not_entitled' })

    await db.query(`UPDATE org_entitlements SET flags_json = ? WHERE org_id = ?`, [
      JSON.stringify({ 'relay.use': true }),
      orgId
    ])
    await db.query(`DELETE FROM org_memberships WHERE user_id = ? AND org_id = ?`, [userId, orgId])
    const noLongerMember = await exchange({ relayHostId, hostPublicKeyB64 })
    expect(noLongerMember.status).toBe(200)
    const { relayToken } = (await noLongerMember.json()) as { relayToken: string }
    const { payload } = await jwtVerify(relayToken, keys.publicKey, {
      issuer: config.issuer,
      audience: 'orca-relay',
      algorithms: ['ES256']
    })
    expect(payload.org).toBeUndefined()

    await db.query(`UPDATE cloud_profiles SET archived_at = ? WHERE id = ?`, [Date.now(), profileId])
    expect((await exchange({ relayHostId, hostPublicKeyB64 })).status).toBe(401)
  })

  it('does not let the scoped relay token call broad auth-plane routes', async () => {
    const result = (await (
      await exchange({ relayHostId, hostPublicKeyB64 })
    ).json()) as { relayToken: string }
    const broadRoute = await app.request('/v1/desktop/auth/capabilities', {
      method: 'POST',
      headers: { authorization: `Bearer ${result.relayToken}` }
    })
    expect(broadRoute.status).toBe(401)
  })

  it('publishes the active key after a signing-key rotation', async () => {
    const rotatedKeys = loadSigningKeys(mkdtempSync(join(tmpdir(), 'orca-cloud-rotated-key-')), undefined)
    const rotatedApp = createApp({
      db,
      config,
      keys: rotatedKeys,
      idp: new DevIdentityProvider(PUBLIC_URL),
      orgDirectory: new DevOrgDirectory(db)
    })
    const rotatedAccessToken = (
      await mintAccessToken(rotatedKeys, config.issuer, 600, {
        userId,
        profileId,
        orgId,
        email: 'relay@example.com'
      })
    ).token
    const response = await rotatedApp.request('/v1/desktop/auth/relay-token', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${rotatedAccessToken}`,
        'content-type': 'application/json'
      },
      body: JSON.stringify({ relayHostId, hostPublicKeyB64 })
    })
    expect(response.status).toBe(200)
    const { relayToken } = (await response.json()) as { relayToken: string }
    expect(rotatedKeys.keyId).not.toBe(keys.keyId)
    expect(decodeProtectedHeader(relayToken).kid).toBe(rotatedKeys.keyId)
    const jwks = (await (await rotatedApp.request('/.well-known/jwks.json')).json()) as {
      keys: Array<{ kid?: string }>
    }
    expect(jwks.keys.map((key) => key.kid)).toEqual([rotatedKeys.keyId])
  })
})
