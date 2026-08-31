import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Hono } from 'hono'
import { createApp } from './http/app.js'
import { openInMemoryDatabase, type SqlClient } from './db/database.js'
import { loadSigningKeys } from './tokens/signing-keys.js'
import { DevIdentityProvider } from './idp/dev-identity-provider.js'
import { DevOrgDirectory } from './accounts/dev-org-directory.js'
import type { OrgDirectory } from './accounts/org-directory.js'
import type { OrcaCloudConfig } from './config.js'

export const HARNESS_PUBLIC_URL = 'http://127.0.0.1:8787'
export const HARNESS_DESKTOP_REDIRECT = 'http://127.0.0.1:52341/auth/callback'

export type TestHarness = {
  app: Hono
  db: SqlClient
}

export async function createTestHarness(overrides?: {
  orgDirectory?: (db: SqlClient) => OrgDirectory
}): Promise<TestHarness> {
  const config: OrcaCloudConfig = {
    port: 8787,
    publicUrl: HARNESS_PUBLIC_URL,
    issuer: HARNESS_PUBLIC_URL,
    dataDir: mkdtempSync(join(tmpdir(), 'orca-cloud-test-')),
    databaseUrl: undefined,
    desktopClientId: 'orca-desktop',
    shareClientId: 'orca-share',
    shareRedirectUris: ['http://localhost:45961/'],
    accessTokenTtlSeconds: 600,
    refreshTokenTtlMs: 30 * 24 * 60 * 60 * 1000,
    signingKeyPem: undefined,
    idp: { kind: 'dev' }
  }
  const db = await openInMemoryDatabase()
  const keys = loadSigningKeys(config.dataDir, undefined)
  const app = createApp({
    db,
    config,
    keys,
    idp: new DevIdentityProvider(HARNESS_PUBLIC_URL),
    orgDirectory: overrides?.orgDirectory?.(db) ?? new DevOrgDirectory(db)
  })
  return { app, db }
}

export type HarnessSession = {
  accessToken: string
  refreshToken: string
  cloud: { cloudProfileId: string; userId: string; activeOrgId?: string }
  organizations?: Array<{ orgId: string; name: string; role?: string }>
  capabilities: { flags: Record<string, boolean> }
}

// Drives the full dev-IdP pipeline: authorize -> dev callback -> session.
export async function signInThroughDevIdp(
  app: Hono,
  args: { email: string; name?: string; orgs?: string; localProfileId?: string }
): Promise<HarnessSession> {
  const verifier = randomBytes(48).toString('base64url')
  const challenge = createHash('sha256').update(verifier).digest('base64url')
  const state = randomBytes(8).toString('hex')
  const nonce = randomBytes(8).toString('hex')
  const localProfileId = args.localProfileId ?? `local-${args.email}`

  const authorizeResponse = await app.request(
    `/v1/desktop/auth/authorize?client_id=orca-desktop&response_type=code` +
      `&redirect_uri=${encodeURIComponent(HARNESS_DESKTOP_REDIRECT)}` +
      `&scope=openid&nonce=${nonce}&state=${state}` +
      `&code_challenge=${challenge}&code_challenge_method=S256` +
      `&local_profile_id=${encodeURIComponent(localProfileId)}`
  )
  const upstreamState =
    new URL(authorizeResponse.headers.get('location') ?? '').searchParams.get('state') ?? ''

  const callbackResponse = await app.request(
    `/v1/desktop/auth/callback?state=${encodeURIComponent(upstreamState)}` +
      `&dev_email=${encodeURIComponent(args.email)}` +
      `&dev_name=${encodeURIComponent(args.name ?? 'Test User')}` +
      `&dev_orgs=${encodeURIComponent(args.orgs ?? '')}`
  )
  const code =
    new URL(callbackResponse.headers.get('location') ?? '').searchParams.get('code') ?? ''

  const sessionResponse = await app.request('/v1/desktop/auth/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      code,
      codeVerifier: verifier,
      nonce,
      redirectUri: HARNESS_DESKTOP_REDIRECT,
      state,
      localProfileId
    })
  })
  if (sessionResponse.status !== 200) {
    throw new Error(`harness sign-in failed (${sessionResponse.status})`)
  }
  return (await sessionResponse.json()) as HarnessSession
}
