import { createHash } from 'node:crypto'
import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { OrcaCloudConfig } from '../config.js'
import type { SqlClient } from '../db/database.js'
import type { SigningKeys } from '../tokens/signing-keys.js'
import { mintAccessToken, mintRelayAsiaLoadAccessToken } from '../tokens/access-tokens.js'
import { recordAuditEvent } from '../audit/audit-log.js'
import {
  isRelayAsiaLoadSmokeIdentity,
  type GitHubSmokeIdentityVerifier,
  type GitHubSmokeClaims
} from '../auth/github-smoke-identity.js'

const PRINCIPALS = {
  owner: { userId: 'usr_github_smoke_owner', profileId: 'prof_github_smoke_owner' },
  recipient: { userId: 'usr_github_smoke_recipient', profileId: 'prof_github_smoke_recipient' },
  outsider: { userId: 'usr_github_smoke_outsider', profileId: 'prof_github_smoke_outsider' }
} as const

const MAX_BODY_BYTES = 256
const RELAY_ASIA_LOAD_PRINCIPALS_PER_SHARD = 32
const relayAsiaLoadRequestSchema = z.object({
  relayAsiaLoad: z.object({
    v: z.literal(1),
    shardIndex: z.number().int().min(0).max(3),
    principalCount: z.number().int().min(1).max(RELAY_ASIA_LOAD_PRINCIPALS_PER_SHARD)
  }).strict()
}).strict()

function relayAsiaLoadPrincipal(
  claims: GitHubSmokeClaims,
  shardIndex: number,
  principalIndex: number
) {
  const suffix = createHash('sha256')
    .update(
      `relay-asia-load\0${claims.runId}\0${claims.runAttempt}\0${claims.sha}\0${shardIndex}\0${principalIndex}`
    )
    .digest('base64url')
    .slice(0, 32)
  return {
    principalIndex,
    userId: `usr_relay_asia_load_${suffix}`,
    profileId: `prof_relay_asia_load_${suffix}`
  }
}

async function relayAsiaLoadRequest(c: Context) {
  const rawBody = await c.req.text()
  if (rawBody.length === 0) return undefined
  if (Buffer.byteLength(rawBody, 'utf8') > MAX_BODY_BYTES) return null
  try {
    const parsed = relayAsiaLoadRequestSchema.safeParse(JSON.parse(rawBody) as unknown)
    return parsed.success ? parsed.data.relayAsiaLoad : null
  } catch {
    return null
  }
}

export function githubSmokeTokenRoute(ctx: {
  config: OrcaCloudConfig
  db: SqlClient
  keys: SigningKeys
  verifier: GitHubSmokeIdentityVerifier
}): Hono {
  const app = new Hono()
  app.post('/', async (c) => {
    const authorization = c.req.header('authorization')
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : ''
    if (!token || token.length > 8192) return c.json({ error: 'invalid_smoke_identity' }, 401)
    const verification = await ctx.verifier.verify(token)
    if (verification.status !== 'valid') {
      return c.json(
        { error: verification.status === 'unavailable' ? 'smoke_identity_unavailable' : 'invalid_smoke_identity' },
        verification.status === 'unavailable' ? 503 : 401
      )
    }
    const loadRequest = await relayAsiaLoadRequest(c)
    if (loadRequest === null) return c.json({ error: 'invalid_smoke_request' }, 400)
    if (loadRequest && !isRelayAsiaLoadSmokeIdentity(ctx.config, verification.claims)) {
      return c.json({ error: 'invalid_smoke_identity' }, 403)
    }
    const ttlSeconds = Math.min(ctx.config.accessTokenTtlSeconds, 600)
    const accessTokens = Object.fromEntries(
      await Promise.all(
        Object.entries(PRINCIPALS).map(async ([name, principal]) => {
          const minted = await mintAccessToken(ctx.keys, ctx.config.issuer, ttlSeconds, {
            ...principal,
            orgId: undefined,
            email: `${name}@smoke.invalid`
          })
          return [name, { ...principal, accessToken: minted.token, expiresAt: minted.expiresAt }]
        })
      )
    )
    const relayAsiaLoadPrincipals = loadRequest
      ? await Promise.all(
          Array.from({ length: loadRequest.principalCount }, async (_, principalIndex) => {
            const principal = relayAsiaLoadPrincipal(
              verification.claims,
              loadRequest.shardIndex,
              principalIndex
            )
            const minted = await mintRelayAsiaLoadAccessToken(
              ctx.keys,
              ctx.config.issuer,
              ttlSeconds,
              {
                ...principal,
                orgId: undefined,
                email: `${principal.userId}@smoke.invalid`
              }
            )
            return { ...principal, accessToken: minted.token, expiresAt: minted.expiresAt }
          })
        )
      : undefined
    await recordAuditEvent(ctx.db, {
      type: 'github-smoke-token-issued',
      detail: {
        runId: verification.claims.runId,
        runAttempt: verification.claims.runAttempt,
        sha: verification.claims.sha,
        ...(loadRequest
          ? {
              relayAsiaLoadShardIndex: loadRequest.shardIndex,
              relayAsiaLoadPrincipalCount: loadRequest.principalCount
            }
          : {})
      }
    })
    c.header('cache-control', 'no-store')
    return c.json({ accessTokens, ...(relayAsiaLoadPrincipals ? { relayAsiaLoadPrincipals } : {}) })
  })
  return app
}
