import { Hono } from 'hono'
import { z } from 'zod'
import type { Context } from 'hono'
import type { OrcaCloudConfig } from '../config.js'
import type { SqlClient } from '../db/database.js'
import type { SigningKeys } from '../tokens/signing-keys.js'
import type { IdentityProvider } from '../idp/identity-provider.js'
import type { OrgDirectory } from '../accounts/org-directory.js'
import { IdentityProviderError } from '../idp/identity-provider.js'
import {
  consumeDesktopAuthCode,
  createAuthorizeRequest,
  findAuthorizeRequestByUpstreamState,
  isAllowedDesktopRedirectUri,
  issueDesktopAuthCode,
  markAuthorizeRequestCompleted,
  verifyPkce
} from '../auth/authorize-requests.js'
import { buildCloudMetadata, buildSessionExchangePayload } from '../auth/session-payload.js'
import { upsertIdentity, getMemberships, getOrgName } from '../accounts/user-directory.js'
import {
  createCloudProfile,
  getCloudProfile,
  linkOrCreateProfileForLocal,
  setProfileActiveOrg
} from '../accounts/cloud-profiles.js'
import { verifyAccessToken, type AccessTokenClaims } from '../tokens/access-tokens.js'
import {
  findRefreshToken,
  revokeRefreshTokenFamily,
  rotateRefreshToken
} from '../tokens/refresh-tokens.js'
import { recordAuditEvent } from '../audit/audit-log.js'
import {
  admitAuthorizeRequest,
  cleanupExpiredDesktopAuthRecords
} from '../auth/authorize-request-admission.js'
import { authorizeRequestSource } from '../auth/authorize-request-source.js'

export type DesktopAuthContext = {
  db: SqlClient
  config: OrcaCloudConfig
  keys: SigningKeys
  idp: IdentityProvider
  orgDirectory: OrgDirectory
}

const sessionBodySchema = z.object({
  code: z.string().min(1),
  codeVerifier: z.string().min(1),
  nonce: z.string().min(1),
  redirectUri: z.string().min(1),
  state: z.string().min(1),
  localProfileId: z.string().min(1)
})

const refreshBodySchema = z.object({ refreshToken: z.string().min(1) })
const orgBodySchema = z.object({ orgId: z.string().min(1) })
const profileBodySchema = z.object({
  orgId: z.string().min(1).optional(),
  name: z.string().min(1).max(120).optional()
})
const logoutBodySchema = z.object({ refreshToken: z.string().min(1) })

function errorJson(c: Context, status: 400 | 401 | 403 | 404 | 429, error: string): Response {
  return c.json({ error }, status)
}

async function requireAccessClaims(
  c: Context,
  ctx: DesktopAuthContext
): Promise<AccessTokenClaims | null> {
  const header = c.req.header('authorization')
  if (!header?.toLowerCase().startsWith('bearer ')) {
    return null
  }
  return verifyAccessToken(ctx.keys, ctx.config.issuer, header.slice('bearer '.length).trim())
}

export function desktopAuthRoutes(ctx: DesktopAuthContext): Hono {
  const app = new Hono()
  const { db, config, keys, idp } = ctx

  app.get('/authorize', async (c) => {
    const incoming = (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)
      ?.incoming
    const admission = await admitAuthorizeRequest(
      db,
      authorizeRequestSource(c.req.header('x-forwarded-for'), incoming?.socket?.remoteAddress)
    )
    if (!admission.allowed) {
      c.header('retry-after', String(admission.retryAfterSeconds))
      return errorJson(c, 429, 'rate_limited')
    }
    const q = c.req.query()
    const redirectUri = q.redirect_uri ?? ''
    // Redirect-based error reporting is only safe once the redirect target
    // itself is validated; otherwise fail as a plain 400.
    if (!isAllowedAuthRedirectUri(redirectUri, config)) {
      return errorJson(c, 400, 'invalid_redirect_uri')
    }
    const redirectError = (error: string): Response => {
      const url = new URL(redirectUri)
      url.searchParams.set('error', error)
      if (q.state) {
        url.searchParams.set('state', q.state)
      }
      return c.redirect(url.toString(), 302)
    }
    if (!isAllowedClientRedirectPair(q.client_id, redirectUri, config)) {
      return redirectError('unauthorized_client')
    }
    if (
      q.response_type !== 'code' ||
      q.code_challenge_method !== 'S256' ||
      !q.code_challenge ||
      !q.state ||
      !q.nonce ||
      !q.local_profile_id
    ) {
      return redirectError('invalid_request')
    }
    await cleanupExpiredDesktopAuthRecords(db)
    const request = await createAuthorizeRequest(db, {
      clientId: q.client_id ?? '',
      redirectUri,
      state: q.state,
      nonce: q.nonce,
      scope: q.scope ?? '',
      codeChallenge: q.code_challenge,
      localProfileId: q.local_profile_id
    })
    const authorizeUrl = await idp.buildAuthorizeUrl({
      upstreamState: request.upstreamState,
      upstreamNonce: request.upstreamNonce,
      callbackUrl: `${config.publicUrl}/v1/desktop/auth/callback`
    })
    return c.redirect(authorizeUrl, 302)
  })

  app.get('/callback', async (c) => {
    const q = c.req.query()
    const upstreamState = q.state
    const request = upstreamState
      ? await findAuthorizeRequestByUpstreamState(db, upstreamState)
      : null
    if (!request || request.completedAt !== null || request.expiresAt <= Date.now()) {
      return c.text('This sign-in link is no longer valid. Return to Orca and try again.', 400)
    }
    const redirectToDesktop = (params: Record<string, string>): Response => {
      const url = new URL(request.redirectUri)
      for (const [key, value] of Object.entries(params)) {
        url.searchParams.set(key, value)
      }
      // The desktop matches on its own state, never the upstream one.
      url.searchParams.set('state', request.state)
      return c.redirect(url.toString(), 302)
    }

    let assertion
    try {
      assertion = await idp.completeCallback({
        query: q,
        upstreamNonce: request.upstreamNonce,
        callbackUrl: `${config.publicUrl}/v1/desktop/auth/callback`
      })
    } catch (error) {
      await markAuthorizeRequestCompleted(db, request.id)
      const cancelled = error instanceof IdentityProviderError && error.userCancelled
      return redirectToDesktop({ error: cancelled ? 'access_denied' : 'server_error' })
    }

    const { user } = await upsertIdentity(db, assertion)
    // Dev-mode invites join on next sign-in; hosted providers accept invites
    // on their own pages and simply show up in the assertion above.
    await ctx.orgDirectory.applyPendingInvitesOnLogin?.({ userId: user.id, email: user.email })
    await markAuthorizeRequestCompleted(db, request.id)
    const code = await issueDesktopAuthCode(db, { authorizeRequestId: request.id, userId: user.id })
    return redirectToDesktop({ code })
  })

  app.post('/session', async (c) => {
    const body = sessionBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return errorJson(c, 400, 'invalid_request')
    }
    const consumed = await consumeDesktopAuthCode(db, body.data.code)
    if (!consumed) {
      return errorJson(c, 401, 'invalid_code')
    }
    const requestRow = (
      await db.query(`SELECT upstream_state FROM authorize_requests WHERE id = ?`, [
        consumed.authorizeRequestId
      ])
    )[0]
    const authorizeRequest = requestRow
      ? await findAuthorizeRequestByUpstreamState(db, String(requestRow.upstream_state))
      : null
    if (
      !authorizeRequest ||
      authorizeRequest.state !== body.data.state ||
      authorizeRequest.nonce !== body.data.nonce ||
      authorizeRequest.redirectUri !== body.data.redirectUri ||
      authorizeRequest.localProfileId !== body.data.localProfileId ||
      !verifyPkce(body.data.codeVerifier, authorizeRequest.codeChallenge)
    ) {
      return errorJson(c, 401, 'invalid_grant')
    }

    const memberships = await getMemberships(db, consumed.userId)
    const soleOrgId = memberships.length === 1 ? (memberships[0]?.orgId ?? null) : null
    const userRow = (
      await db.query(`SELECT email, display_name FROM users WHERE id = ?`, [consumed.userId])
    )[0]
    if (!userRow) {
      return errorJson(c, 401, 'invalid_grant')
    }
    const displayName =
      userRow.display_name === null ? String(userRow.email) : String(userRow.display_name)
    const profile = await linkOrCreateProfileForLocal(db, {
      userId: consumed.userId,
      localProfileId: authorizeRequest.localProfileId,
      displayName,
      defaultOrgId: soleOrgId
    })
    await recordAuditEvent(db, {
      type: 'login',
      userId: consumed.userId,
      profileId: profile.id,
      orgId: profile.orgId,
      detail: { idp: idp.name }
    })
    return c.json(await buildSessionExchangePayload(db, config, keys, profile))
  })

  app.post('/refresh', async (c) => {
    const body = refreshBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return errorJson(c, 400, 'invalid_request')
    }
    const rotation = await rotateRefreshToken(db, body.data.refreshToken, config.refreshTokenTtlMs)
    if (rotation.status === 'reuse-detected') {
      await recordAuditEvent(db, { type: 'session-refresh-reuse-detected' })
      return errorJson(c, 401, 'invalid_refresh_token')
    }
    if (rotation.status === 'invalid') {
      return errorJson(c, 401, 'invalid_refresh_token')
    }
    const profile = await getCloudProfile(db, rotation.record.profileId)
    if (!profile) {
      await revokeRefreshTokenFamily(db, rotation.record.familyId)
      return errorJson(c, 401, 'invalid_refresh_token')
    }
    return c.json(
      await buildSessionExchangePayload(db, config, keys, profile, {
        preIssuedRefreshToken: rotation.token
      })
    )
  })

  app.post('/capabilities', async (c) => {
    const claims = await requireAccessClaims(c, ctx)
    if (!claims) {
      return errorJson(c, 401, 'invalid_token')
    }
    const profile = await getCloudProfile(db, claims.profileId)
    if (!profile || profile.userId !== claims.userId) {
      return errorJson(c, 401, 'invalid_token')
    }
    return c.json(await buildCloudMetadata(db, profile))
  })

  app.post('/profile', async (c) => {
    const claims = await requireAccessClaims(c, ctx)
    if (!claims) {
      return errorJson(c, 401, 'invalid_token')
    }
    const body = profileBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return errorJson(c, 400, 'invalid_request')
    }
    const memberships = await getMemberships(db, claims.userId)
    if (body.data.orgId && !memberships.some((m) => m.orgId === body.data.orgId)) {
      return errorJson(c, 403, 'not_a_member')
    }
    const orgId = body.data.orgId ?? null
    const displayName =
      body.data.name ?? (orgId ? ((await getOrgName(db, orgId)) ?? 'New profile') : 'New profile')
    const profile = await createCloudProfile(db, { userId: claims.userId, orgId, displayName })
    await recordAuditEvent(db, {
      type: 'profile-created',
      userId: claims.userId,
      profileId: profile.id,
      orgId
    })
    return c.json(await buildSessionExchangePayload(db, config, keys, profile))
  })

  app.post('/org', async (c) => {
    const claims = await requireAccessClaims(c, ctx)
    if (!claims) {
      return errorJson(c, 401, 'invalid_token')
    }
    const body = orgBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return errorJson(c, 400, 'invalid_request')
    }
    const profile = await getCloudProfile(db, claims.profileId)
    if (!profile || profile.userId !== claims.userId) {
      return errorJson(c, 401, 'invalid_token')
    }
    // Membership is revalidated on every switch, not trusted from the token.
    const memberships = await getMemberships(db, claims.userId)
    if (!memberships.some((m) => m.orgId === body.data.orgId)) {
      return errorJson(c, 403, 'not_a_member')
    }
    await setProfileActiveOrg(db, profile.id, body.data.orgId)
    const updated = await getCloudProfile(db, profile.id)
    if (!updated) {
      return errorJson(c, 404, 'profile_not_found')
    }
    await recordAuditEvent(db, {
      type: 'org-selected',
      userId: claims.userId,
      profileId: profile.id,
      orgId: body.data.orgId
    })
    return c.json(await buildCloudMetadata(db, updated))
  })

  app.post('/logout', async (c) => {
    const body = logoutBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return errorJson(c, 400, 'invalid_request')
    }
    // Authenticated by possession of the refresh token itself: the access
    // token may already be expired when the desktop signs out, and sign-out
    // must still succeed. Idempotent for already-revoked tokens.
    const record = await findRefreshToken(db, body.data.refreshToken)
    if (record) {
      await revokeRefreshTokenFamily(db, record.familyId)
      await recordAuditEvent(db, {
        type: 'logout',
        userId: record.userId,
        profileId: record.profileId
      })
    }
    return c.json({ ok: true })
  })

  return app
}

function isAllowedAuthRedirectUri(redirectUri: string, config: OrcaCloudConfig): boolean {
  return (
    isAllowedDesktopRedirectUri(redirectUri) || config.shareRedirectUris.includes(redirectUri)
  )
}

function isAllowedClientRedirectPair(
  clientId: string | undefined,
  redirectUri: string,
  config: OrcaCloudConfig
): boolean {
  return (
    (clientId === config.desktopClientId && isAllowedDesktopRedirectUri(redirectUri)) ||
    (clientId === config.shareClientId && config.shareRedirectUris.includes(redirectUri))
  )
}
