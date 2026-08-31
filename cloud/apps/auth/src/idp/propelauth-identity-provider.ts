import { createRemoteJWKSet, jwtVerify } from 'jose'
import { z } from 'zod'
import type {
  IdentityAssertion,
  IdentityProvider,
  IdpAuthorizeArgs,
  IdpCallbackArgs
} from './identity-provider.js'
import { IdentityProviderError } from './identity-provider.js'

export type PropelAuthSettings = {
  // Tenant Auth URL, e.g. https://123456789.propelauthtest.com
  authUrl: string
  // OAuth client from Frontend Integration -> Advanced Settings -> Edit OAuth
  // Config, with redirect URI <ORCA_CLOUD_PUBLIC_URL>/v1/desktop/auth/callback
  clientId: string
  clientSecret: string
  // Backend Integration API key. Not needed for login (userinfo carries org
  // memberships); reserved for future admin/SCIM/audit surfaces.
  apiKey?: string | undefined
}

// Fallbacks if the discovery document is unreachable; paths per
// https://docs.propelauth.com/reference/api/oauth2
const FALLBACK_AUTHORIZE_PATH = '/propelauth/oauth/authorize'
const FALLBACK_TOKEN_PATH = '/propelauth/oauth/token'
const FALLBACK_USERINFO_PATH = '/propelauth/oauth/userinfo'

const UPSTREAM_SCOPE = 'openid email profile'

const discoverySchema = z.object({
  issuer: z.string().min(1),
  authorization_endpoint: z.string().url(),
  token_endpoint: z.string().url(),
  userinfo_endpoint: z.string().url(),
  jwks_uri: z.string().url()
})

type DiscoveryDocument = z.infer<typeof discoverySchema>

const tokenResponseSchema = z.object({
  access_token: z.string().min(1),
  id_token: z.string().optional()
})

const orgInfoSchema = z.object({
  org_id: z.string().min(1),
  org_name: z.string().min(1),
  user_role: z.string().optional().nullable()
})

const userinfoSchema = z.object({
  user_id: z.string().min(1),
  email: z.string().min(1),
  first_name: z.string().optional().nullable(),
  last_name: z.string().optional().nullable(),
  org_id_to_org_info: z.record(orgInfoSchema).optional().nullable()
})

// Confidential OIDC client against the dedicated Orca PropelAuth project.
// Only orca-cloud talks to PropelAuth; provider user/org IDs never cross the
// desktop boundary — the user directory maps them to stable Orca IDs.
export class PropelAuthIdentityProvider implements IdentityProvider {
  readonly name = 'propelauth'
  private discovery: DiscoveryDocument | null = null
  private jwks: ReturnType<typeof createRemoteJWKSet> | null = null

  constructor(private readonly settings: PropelAuthSettings) {}

  private url(path: string): string {
    return new URL(path, `${this.settings.authUrl}/`).toString()
  }

  private async getDiscovery(): Promise<DiscoveryDocument> {
    if (this.discovery) {
      return this.discovery
    }
    try {
      const response = await fetch(this.url('/.well-known/openid-configuration'))
      if (response.ok) {
        this.discovery = discoverySchema.parse(await response.json())
        return this.discovery
      }
    } catch {
      // fall through to static defaults
    }
    this.discovery = {
      issuer: this.settings.authUrl,
      authorization_endpoint: this.url(FALLBACK_AUTHORIZE_PATH),
      token_endpoint: this.url(FALLBACK_TOKEN_PATH),
      userinfo_endpoint: this.url(FALLBACK_USERINFO_PATH),
      jwks_uri: this.url('/propelauth/oauth/jwks')
    }
    return this.discovery
  }

  async buildAuthorizeUrl(args: IdpAuthorizeArgs): Promise<string> {
    const discovery = await this.getDiscovery()
    const url = new URL(discovery.authorization_endpoint)
    url.searchParams.set('client_id', this.settings.clientId)
    url.searchParams.set('response_type', 'code')
    url.searchParams.set('redirect_uri', args.callbackUrl)
    url.searchParams.set('scope', UPSTREAM_SCOPE)
    url.searchParams.set('state', args.upstreamState)
    url.searchParams.set('nonce', args.upstreamNonce)
    // Why: desktop sign-out cannot clear hosted browser cookies; an explicit
    // sign-in must show login choices instead of silently reusing another user.
    url.searchParams.set('prompt', 'login')
    return url.toString()
  }

  async completeCallback(args: IdpCallbackArgs): Promise<IdentityAssertion> {
    if (args.query.error) {
      throw new IdentityProviderError(
        'propelauth returned an error',
        args.query.error === 'access_denied'
      )
    }
    const code = args.query.code
    if (!code) {
      throw new IdentityProviderError('propelauth callback missing code')
    }
    const discovery = await this.getDiscovery()

    // Confidential-client exchange: HTTP Basic per PropelAuth's docs (PKCE
    // replaces the secret only for public clients, which orca-cloud is not).
    const basic = Buffer.from(`${this.settings.clientId}:${this.settings.clientSecret}`).toString(
      'base64'
    )
    const tokenResponse = await fetch(discovery.token_endpoint, {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        authorization: `Basic ${basic}`
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: args.callbackUrl,
        client_id: this.settings.clientId
      })
    })
    if (!tokenResponse.ok) {
      throw new IdentityProviderError(`propelauth token exchange failed (${tokenResponse.status})`)
    }
    const token = tokenResponseSchema.parse(await tokenResponse.json())

    // The id_token is verified when present (issuer, audience, nonce), but
    // identity claims are taken from the userinfo endpoint over TLS, which is
    // authoritative and carries org memberships.
    if (token.id_token) {
      await this.verifyIdToken(token.id_token, args.upstreamNonce, discovery)
    }

    const userinfoResponse = await fetch(discovery.userinfo_endpoint, {
      headers: { authorization: `Bearer ${token.access_token}` }
    })
    if (!userinfoResponse.ok) {
      throw new IdentityProviderError(`propelauth userinfo failed (${userinfoResponse.status})`)
    }
    const userinfo = userinfoSchema.parse(await userinfoResponse.json())

    const displayName =
      [userinfo.first_name, userinfo.last_name].filter(Boolean).join(' ').trim() || undefined

    return {
      provider: this.name,
      providerUserId: userinfo.user_id,
      email: userinfo.email,
      displayName,
      organizations: Object.values(userinfo.org_id_to_org_info ?? {}).map((org) => ({
        providerOrgId: org.org_id,
        name: org.org_name,
        role: org.user_role ?? undefined
      }))
    }
  }

  private async verifyIdToken(
    idToken: string,
    expectedNonce: string,
    discovery: DiscoveryDocument
  ): Promise<void> {
    this.jwks ??= createRemoteJWKSet(new URL(discovery.jwks_uri))
    let payload: { nonce?: unknown }
    try {
      const verified = await jwtVerify(idToken, this.jwks, {
        issuer: discovery.issuer,
        audience: this.settings.clientId,
        // Why: the IdP's clock is the one clock we do not control; jose's
        // default zero tolerance turns sub-second skew on nbf/exp into a
        // total login outage (same class as the relay host-proof incident).
        clockTolerance: 30
      })
      payload = verified.payload as { nonce?: unknown }
    } catch {
      throw new IdentityProviderError('propelauth id_token verification failed')
    }
    if (payload.nonce !== expectedNonce) {
      throw new IdentityProviderError('propelauth id_token nonce mismatch')
    }
  }
}
