import { afterEach, describe, expect, it, vi } from 'vitest'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import { PropelAuthIdentityProvider } from './propelauth-identity-provider.js'

const AUTH_URL = 'https://123456789.propelauthtest.com'
const AUTHORIZE_URL = `${AUTH_URL}/propelauth/oauth/authorize`

describe('PropelAuthIdentityProvider', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('forces explicit desktop sign-ins through the account-choice flow', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      Response.json({
        issuer: AUTH_URL,
        authorization_endpoint: AUTHORIZE_URL,
        token_endpoint: `${AUTH_URL}/propelauth/oauth/token`,
        userinfo_endpoint: `${AUTH_URL}/propelauth/oauth/userinfo`,
        jwks_uri: `${AUTH_URL}/propelauth/oauth/jwks`
      })
    )
    vi.stubGlobal('fetch', fetchMock)
    const provider = new PropelAuthIdentityProvider({
      authUrl: AUTH_URL,
      clientId: 'orca-client',
      clientSecret: 'server-secret'
    })

    const authorizeUrl = new URL(
      await provider.buildAuthorizeUrl({
        upstreamState: 'upstream-state',
        upstreamNonce: 'upstream-nonce',
        callbackUrl: 'https://auth-staging.onorca.dev/v1/desktop/auth/callback'
      })
    )

    expect(authorizeUrl.origin + authorizeUrl.pathname).toBe(AUTHORIZE_URL)
    expect(Object.fromEntries(authorizeUrl.searchParams)).toEqual({
      client_id: 'orca-client',
      response_type: 'code',
      redirect_uri: 'https://auth-staging.onorca.dev/v1/desktop/auth/callback',
      scope: 'openid email profile',
      state: 'upstream-state',
      nonce: 'upstream-nonce',
      prompt: 'login'
    })
    expect(fetchMock).toHaveBeenCalledWith(`${AUTH_URL}/.well-known/openid-configuration`)
  })

  it.each([undefined, 42])('rejects an id_token whose nonce is %s', async (nonce) => {
    const provider = new PropelAuthIdentityProvider({
      authUrl: AUTH_URL,
      clientId: 'orca-client',
      clientSecret: 'server-secret'
    })
    vi.stubGlobal('fetch', await oidcFetchMock(nonce))

    await expect(
      provider.completeCallback({
        callbackUrl: 'https://auth-staging.onorca.dev/v1/desktop/auth/callback',
        query: { code: 'authorization-code' },
        upstreamNonce: 'expected-nonce'
      })
    ).rejects.toThrow('propelauth id_token nonce mismatch')
  })

  it('accepts an id_token with the exact expected nonce', async () => {
    const provider = new PropelAuthIdentityProvider({
      authUrl: AUTH_URL,
      clientId: 'orca-client',
      clientSecret: 'server-secret'
    })
    vi.stubGlobal('fetch', await oidcFetchMock('expected-nonce'))

    await expect(
      provider.completeCallback({
        callbackUrl: 'https://auth-staging.onorca.dev/v1/desktop/auth/callback',
        query: { code: 'authorization-code' },
        upstreamNonce: 'expected-nonce'
      })
    ).resolves.toMatchObject({ email: 'test@example.com', providerUserId: 'provider-user' })
  })
})

async function oidcFetchMock(nonce: unknown) {
  const keys = await generateKeyPair('ES256')
  const jwk = await exportJWK(keys.publicKey)
  const idToken = await new SignJWT(nonce === undefined ? {} : { nonce })
    .setProtectedHeader({ alg: 'ES256', kid: 'test-key' })
    .setIssuer(AUTH_URL)
    .setAudience('orca-client')
    .setExpirationTime('5m')
    .sign(keys.privateKey)

  return vi.fn().mockImplementation(async (input: string | URL) => {
    const url = input.toString()
    if (url.endsWith('/.well-known/openid-configuration')) {
      return Response.json({
        issuer: AUTH_URL,
        authorization_endpoint: AUTHORIZE_URL,
        token_endpoint: `${AUTH_URL}/propelauth/oauth/token`,
        userinfo_endpoint: `${AUTH_URL}/propelauth/oauth/userinfo`,
        jwks_uri: `${AUTH_URL}/propelauth/oauth/jwks`
      })
    }
    if (url.endsWith('/propelauth/oauth/token')) {
      return Response.json({ access_token: 'provider-access-token', id_token: idToken })
    }
    if (url.endsWith('/propelauth/oauth/jwks')) {
      return Response.json({ keys: [{ ...jwk, alg: 'ES256', kid: 'test-key', use: 'sig' }] })
    }
    if (url.endsWith('/propelauth/oauth/userinfo')) {
      return Response.json({ email: 'test@example.com', user_id: 'provider-user' })
    }
    return new Response('not found', { status: 404 })
  })
}
