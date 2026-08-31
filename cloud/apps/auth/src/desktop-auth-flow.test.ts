import { createHash, randomBytes } from 'node:crypto'
import { beforeEach, describe, expect, it } from 'vitest'
import type { Hono } from 'hono'
import { createApp } from './http/app.js'
import { openInMemoryDatabase, type SqlClient } from './db/database.js'
import { loadSigningKeys } from './tokens/signing-keys.js'
import { DevIdentityProvider } from './idp/dev-identity-provider.js'
import { DevOrgDirectory } from './accounts/dev-org-directory.js'
import type { OrcaCloudConfig } from './config.js'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AUTHORIZE_SOURCE_RATE_LIMIT } from './auth/authorize-request-admission.js'

const PUBLIC_URL = 'http://127.0.0.1:8787'
const DESKTOP_REDIRECT = 'http://127.0.0.1:52341/auth/callback'
const SHARE_REDIRECT = 'http://localhost:45961/'

function testConfig(): OrcaCloudConfig {
  return {
    port: 8787,
    publicUrl: PUBLIC_URL,
    issuer: PUBLIC_URL,
    dataDir: mkdtempSync(join(tmpdir(), 'orca-cloud-test-')),
    databaseUrl: undefined,
    desktopClientId: 'orca-desktop',
    shareClientId: 'orca-share',
    shareRedirectUris: [SHARE_REDIRECT],
    accessTokenTtlSeconds: 600,
    refreshTokenTtlMs: 30 * 24 * 60 * 60 * 1000,
    signingKeyPem: undefined,
    idp: { kind: 'dev' }
  }
}

type SessionPayload = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  cloud: {
    cloudProfileId: string
    userId: string
    email: string
    displayName?: string
    activeOrgId?: string
    activeOrgName?: string
    linkedAt: number
  }
  organizations?: Array<{ orgId: string; name: string; role?: string }>
  capabilities: { flags: Record<string, boolean>; refreshedAt: number }
}

describe('desktop auth flow', () => {
  let app: Hono
  let db: SqlClient

  beforeEach(async () => {
    const config = testConfig()
    db = await openInMemoryDatabase()
    const keys = loadSigningKeys(config.dataDir, undefined)
    app = createApp({
      db,
      config,
      keys,
      idp: new DevIdentityProvider(PUBLIC_URL),
      orgDirectory: new DevOrgDirectory(db)
    })
  })

  function pkcePair(): { verifier: string; challenge: string } {
    const verifier = randomBytes(48).toString('base64url')
    const challenge = createHash('sha256').update(verifier).digest('base64url')
    return { verifier, challenge }
  }

  async function runAuthorize(args: {
    challenge: string
    state?: string
    nonce?: string
    localProfileId?: string
    devOrgs?: string
    email?: string
    clientId?: string
    redirectUri?: string
  }): Promise<{ code: string; state: string }> {
    const state = args.state ?? randomBytes(8).toString('hex')
    const nonce = args.nonce ?? randomBytes(8).toString('hex')
    const authorizeUrl =
      `/v1/desktop/auth/authorize?client_id=${args.clientId ?? 'orca-desktop'}&response_type=code` +
      `&redirect_uri=${encodeURIComponent(args.redirectUri ?? DESKTOP_REDIRECT)}` +
      `&scope=openid&nonce=${nonce}&state=${state}` +
      `&code_challenge=${args.challenge}&code_challenge_method=S256` +
      `&local_profile_id=${args.localProfileId ?? 'local-default'}`
    const authorizeResponse = await app.request(authorizeUrl)
    expect(authorizeResponse.status).toBe(302)
    const loginUrl = new URL(authorizeResponse.headers.get('location') ?? '')
    expect(loginUrl.pathname).toBe('/dev/idp/login')
    const upstreamState = loginUrl.searchParams.get('state') ?? ''

    const callbackUrl =
      `/v1/desktop/auth/callback?state=${encodeURIComponent(upstreamState)}` +
      `&dev_email=${encodeURIComponent(args.email ?? 'neil@example.com')}` +
      `&dev_name=Neil` +
      `&dev_orgs=${encodeURIComponent(args.devOrgs ?? 'Acme:admin')}`
    const callbackResponse = await app.request(callbackUrl)
    expect(callbackResponse.status).toBe(302)
    const desktopUrl = new URL(callbackResponse.headers.get('location') ?? '')
    expect(`${desktopUrl.origin}${desktopUrl.pathname}`).toBe(
      args.redirectUri ?? DESKTOP_REDIRECT
    )
    expect(desktopUrl.searchParams.get('state')).toBe(state)
    const code = desktopUrl.searchParams.get('code')
    expect(code).toBeTruthy()
    return { code: code ?? '', state }
  }

  async function exchangeSession(args: {
    code: string
    verifier: string
    state: string
    nonce?: string
    localProfileId?: string
    redirectUri?: string
  }): Promise<Response> {
    return app.request('/v1/desktop/auth/session', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        code: args.code,
        codeVerifier: args.verifier,
        nonce: args.nonce ?? 'ignored',
        redirectUri: args.redirectUri ?? DESKTOP_REDIRECT,
        state: args.state,
        localProfileId: args.localProfileId ?? 'local-default'
      })
    })
  }

  async function signIn(devOrgs = 'Acme:admin'): Promise<SessionPayload> {
    const { verifier, challenge } = pkcePair()
    const nonce = randomBytes(8).toString('hex')
    const { code, state } = await runAuthorize({ challenge, nonce, devOrgs })
    const response = await exchangeSession({ code, verifier, state, nonce })
    expect(response.status).toBe(200)
    return (await response.json()) as SessionPayload
  }

  it('completes authorize -> callback -> session with a sole org auto-selected', async () => {
    const session = await signIn('Acme:admin')
    expect(session.accessToken).toBeTruthy()
    expect(session.refreshToken).toMatch(/^ort_/)
    expect(session.expiresAt).toBeGreaterThan(Date.now())
    expect(session.cloud.email).toBe('neil@example.com')
    expect(session.cloud.userId).toMatch(/^usr_/)
    expect(session.cloud.cloudProfileId).toMatch(/^prof_/)
    expect(session.cloud.activeOrgName).toBe('Acme')
    expect(session.organizations).toHaveLength(1)
    expect(session.capabilities.flags['share.create']).toBe(true)
    expect(session.capabilities.flags['team.member']).toBe(true)
  })

  it('rate-limits valid authorize starts before they create persistent requests', async () => {
    const { challenge } = pkcePair()
    const statuses: number[] = []
    for (let attempt = 0; attempt <= AUTHORIZE_SOURCE_RATE_LIMIT; attempt += 1) {
      const response = await app.request(
        `/v1/desktop/auth/authorize?client_id=orca-desktop&response_type=code` +
          `&redirect_uri=${encodeURIComponent(DESKTOP_REDIRECT)}` +
          `&scope=openid&nonce=nonce-${attempt}&state=state-${attempt}` +
          `&code_challenge=${challenge}&code_challenge_method=S256` +
          `&local_profile_id=local-${attempt}`
      )
      statuses.push(response.status)
      if (response.status === 429) {
        expect(response.headers.get('retry-after')).toBeTruthy()
      }
    }

    expect(statuses.slice(0, AUTHORIZE_SOURCE_RATE_LIMIT)).toEqual(
      Array.from({ length: AUTHORIZE_SOURCE_RATE_LIMIT }, () => 302)
    )
    expect(statuses.at(-1)).toBe(429)
    const rows = await db.query(`SELECT COUNT(*) AS count FROM authorize_requests`)
    expect(Number(rows[0]?.count)).toBe(AUTHORIZE_SOURCE_RATE_LIMIT)
  })

  it('completes the same PKCE flow for the configured share client', async () => {
    const { verifier, challenge } = pkcePair()
    const nonce = randomBytes(8).toString('hex')
    const { code, state } = await runAuthorize({
      challenge,
      clientId: 'orca-share',
      nonce,
      redirectUri: SHARE_REDIRECT
    })
    const response = await exchangeSession({
      code,
      verifier,
      state,
      nonce,
      redirectUri: SHARE_REDIRECT
    })
    expect(response.status).toBe(200)
    expect(((await response.json()) as SessionPayload).accessToken).toBeTruthy()
  })

  it('allows CORS only from configured share origins', async () => {
    const allowed = await app.request('/v1/desktop/auth/session', {
      method: 'OPTIONS',
      headers: {
        origin: new URL(SHARE_REDIRECT).origin,
        'access-control-request-method': 'POST'
      }
    })
    expect(allowed.headers.get('access-control-allow-origin')).toBe(
      new URL(SHARE_REDIRECT).origin
    )

    const denied = await app.request('/v1/desktop/auth/session', {
      method: 'OPTIONS',
      headers: {
        origin: 'https://evil.example.com',
        'access-control-request-method': 'POST'
      }
    })
    expect(denied.headers.get('access-control-allow-origin')).toBeNull()
  })

  it('leaves active org unset when the user has multiple orgs', async () => {
    const session = await signIn('Acme:admin,Beta Corp:member')
    expect(session.cloud.activeOrgId).toBeUndefined()
    expect(session.organizations).toHaveLength(2)
    expect(session.capabilities.flags['team.member']).toBe(false)
  })

  it('rejects a wrong PKCE verifier and a replayed code', async () => {
    const { verifier, challenge } = pkcePair()
    const nonce = randomBytes(8).toString('hex')
    const { code, state } = await runAuthorize({ challenge, nonce })
    const wrong = await exchangeSession({
      code,
      verifier: randomBytes(48).toString('base64url'),
      state,
      nonce
    })
    expect(wrong.status).toBe(401)
    // The code was consumed by the failed attempt; replay must also fail.
    const replay = await exchangeSession({ code, verifier, state, nonce })
    expect(replay.status).toBe(401)
  })

  it('rejects mismatched state, nonce, and localProfileId at exchange', async () => {
    const { verifier, challenge } = pkcePair()
    const nonce = randomBytes(8).toString('hex')
    const { code, state } = await runAuthorize({ challenge, nonce })
    const badState = await exchangeSession({ code, verifier, state: 'other', nonce })
    expect(badState.status).toBe(401)
    const again = await runAuthorize({ challenge, nonce })
    const badProfile = await exchangeSession({
      code: again.code,
      verifier,
      state: again.state,
      nonce,
      localProfileId: 'someone-else'
    })
    expect(badProfile.status).toBe(401)
  })

  it('reuses the same cloud profile when the same local profile reconnects', async () => {
    const first = await signIn()
    const second = await signIn()
    expect(second.cloud.cloudProfileId).toBe(first.cloud.cloudProfileId)
    expect(second.cloud.userId).toBe(first.cloud.userId)
  })

  it('rotates refresh tokens and revokes the family on reuse', async () => {
    const session = await signIn()
    const refresh = async (token: string): Promise<Response> =>
      app.request('/v1/desktop/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: token })
      })

    const first = await refresh(session.refreshToken)
    expect(first.status).toBe(200)
    const rotated = (await first.json()) as SessionPayload
    expect(rotated.refreshToken).not.toBe(session.refreshToken)

    // Presenting the old token again is reuse: the whole family dies.
    const reuse = await refresh(session.refreshToken)
    expect(reuse.status).toBe(401)
    const afterReuse = await refresh(rotated.refreshToken)
    expect(afterReuse.status).toBe(401)
  })

  it('resolves two concurrent refreshes of the same token to one winner and one loser', async () => {
    const session = await signIn()
    const refresh = async (token: string): Promise<Response> =>
      app.request('/v1/desktop/auth/refresh', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: token })
      })

    // The atomic conditional rotation means exactly one refresh wins; the
    // other sees the already-rotated token as reuse and revokes the family.
    const [a, b] = await Promise.all([refresh(session.refreshToken), refresh(session.refreshToken)])
    expect([a.status, b.status].sort()).toEqual([200, 401])

    const winner = a.status === 200 ? a : b
    const rotated = (await winner.json()) as SessionPayload
    // Family revocation catches the winner's fresh token too, so it is dead.
    const afterWinner = await refresh(rotated.refreshToken)
    expect(afterWinner.status).toBe(401)
  })

  it('serves capabilities, org selection with membership enforcement, and profile creation', async () => {
    const session = await signIn('Acme:admin,Beta Corp:member')
    const authed = async (path: string, body: unknown): Promise<Response> =>
      await app.request(path, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${session.accessToken}`
        },
        body: JSON.stringify(body)
      })

    const capabilities = await authed('/v1/desktop/auth/capabilities', {})
    expect(capabilities.status).toBe(200)
    const metadata = (await capabilities.json()) as SessionPayload
    expect(metadata.organizations).toHaveLength(2)

    const orgId = metadata.organizations?.[0]?.orgId ?? ''
    const select = await authed('/v1/desktop/auth/org', { orgId })
    expect(select.status).toBe(200)
    const selected = (await select.json()) as SessionPayload
    expect(selected.cloud.activeOrgId).toBe(orgId)
    expect(selected.capabilities.flags['team.member']).toBe(true)

    const forbidden = await authed('/v1/desktop/auth/org', { orgId: 'org_nonexistent' })
    expect(forbidden.status).toBe(403)

    const created = await authed('/v1/desktop/auth/profile', { orgId, name: 'Acme work' })
    expect(created.status).toBe(200)
    const createdPayload = (await created.json()) as SessionPayload
    expect(createdPayload.cloud.cloudProfileId).not.toBe(session.cloud.cloudProfileId)
    expect(createdPayload.cloud.activeOrgId).toBe(orgId)
    expect(createdPayload.refreshToken).toBeTruthy()
  })

  it('revokes the session on logout and rejects the refresh token afterward', async () => {
    const session = await signIn()
    const logout = await app.request('/v1/desktop/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: session.refreshToken })
    })
    expect(logout.status).toBe(200)
    expect(await logout.json()).toEqual({ ok: true })

    const refresh = await app.request('/v1/desktop/auth/refresh', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ refreshToken: session.refreshToken })
    })
    expect(refresh.status).toBe(401)
  })

  it('redirects provider cancellation back to the desktop as access_denied', async () => {
    const { challenge } = pkcePair()
    const state = 'cancel-state'
    const authorizeResponse = await app.request(
      `/v1/desktop/auth/authorize?client_id=orca-desktop&response_type=code` +
        `&redirect_uri=${encodeURIComponent(DESKTOP_REDIRECT)}` +
        `&scope=openid&nonce=n&state=${state}` +
        `&code_challenge=${challenge}&code_challenge_method=S256&local_profile_id=lp`
    )
    const upstreamState = new URL(authorizeResponse.headers.get('location') ?? '').searchParams.get(
      'state'
    )
    const callback = await app.request(
      `/v1/desktop/auth/callback?state=${encodeURIComponent(upstreamState ?? '')}&error=access_denied`
    )
    expect(callback.status).toBe(302)
    const desktopUrl = new URL(callback.headers.get('location') ?? '')
    expect(desktopUrl.searchParams.get('error')).toBe('access_denied')
    expect(desktopUrl.searchParams.get('state')).toBe(state)
  })

  it('rejects non-loopback redirect URIs and unknown clients', async () => {
    const { challenge } = pkcePair()
    const evil = await app.request(
      `/v1/desktop/auth/authorize?client_id=orca-desktop&response_type=code` +
        `&redirect_uri=${encodeURIComponent('https://evil.example.com/auth/callback')}` +
        `&scope=openid&nonce=n&state=s&code_challenge=${challenge}` +
        `&code_challenge_method=S256&local_profile_id=lp`
    )
    expect(evil.status).toBe(400)

    const wrongClient = await app.request(
      `/v1/desktop/auth/authorize?client_id=not-orca&response_type=code` +
        `&redirect_uri=${encodeURIComponent(DESKTOP_REDIRECT)}` +
        `&scope=openid&nonce=n&state=s&code_challenge=${challenge}` +
        `&code_challenge_method=S256&local_profile_id=lp`
    )
    expect(wrongClient.status).toBe(302)
    const redirected = new URL(wrongClient.headers.get('location') ?? '')
    expect(redirected.searchParams.get('error')).toBe('unauthorized_client')

    const wrongPair = await app.request(
      `/v1/desktop/auth/authorize?client_id=orca-desktop&response_type=code` +
        `&redirect_uri=${encodeURIComponent(SHARE_REDIRECT)}` +
        `&scope=openid&nonce=n&state=s&code_challenge=${challenge}` +
        `&code_challenge_method=S256&local_profile_id=lp`
    )
    expect(wrongPair.status).toBe(302)
    expect(new URL(wrongPair.headers.get('location') ?? '').searchParams.get('error')).toBe(
      'unauthorized_client'
    )
  })
})
