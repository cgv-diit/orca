import { createHash } from 'node:crypto'
import { Hono } from 'hono'
import { z } from 'zod'
import { getCloudProfile } from '../accounts/cloud-profiles.js'
import { buildCloudMetadata } from '../auth/session-payload.js'
import {
  RELAY_ASIA_LOAD_ACCESS_PURPOSE,
  verifyAccessToken,
  verifyRelayAsiaLoadAccessToken
} from '../tokens/access-tokens.js'
import { mintRelayToken } from '../tokens/relay-tokens.js'
import type { DesktopAuthContext } from './desktop-auth-routes.js'

const CANONICAL_CURVE25519_PUBLIC_KEY_LENGTH = 44
const MAX_RELAY_TOKEN_BODY_BYTES = 512

const relayTokenBodySchema = z
  .object({
    relayHostId: z.string().regex(/^[A-Za-z0-9_-]{16}$/),
    hostPublicKeyB64: z.string().length(CANONICAL_CURVE25519_PUBLIC_KEY_LENGTH)
  })
  .strict()

function decodeCanonicalHostPublicKey(value: string): Buffer | null {
  if (!/^[A-Za-z0-9+/]{43}=$/.test(value)) {
    return null
  }
  const decoded = Buffer.from(value, 'base64')
  // Re-encoding rejects non-canonical aliases instead of deriving identity
  // from permissive decoder output that different clients may interpret differently.
  return decoded.length === 32 && decoded.toString('base64') === value ? decoded : null
}

export function deriveRelayHostId(hostPublicKey: Uint8Array): string {
  return createHash('sha256').update(hostPublicKey).digest('base64url').slice(0, 16)
}

export function relayTokenRoute(ctx: DesktopAuthContext): Hono {
  const app = new Hono()

  app.post('/', async (c) => {
    const header = c.req.header('authorization')
    const bearer = header?.toLowerCase().startsWith('bearer ')
      ? header.slice('bearer '.length).trim()
      : ''
    const claims = bearer
      ? (await verifyAccessToken(ctx.keys, ctx.config.issuer, bearer)) ??
        (await verifyRelayAsiaLoadAccessToken(ctx.keys, ctx.config.issuer, bearer))
      : null
    if (!claims) {
      return c.json({ error: 'invalid_token' }, 401)
    }

    const rawBody = await c.req.text()
    const parsedBody =
      Buffer.byteLength(rawBody, 'utf8') <= MAX_RELAY_TOKEN_BODY_BYTES
        ? (() => {
            try {
              return JSON.parse(rawBody) as unknown
            } catch {
              return null
            }
          })()
        : null
    const body = relayTokenBodySchema.safeParse(parsedBody)
    if (!body.success) {
      return c.json({ error: 'invalid_request' }, 400)
    }
    const publicKey = decodeCanonicalHostPublicKey(body.data.hostPublicKeyB64)
    if (!publicKey || deriveRelayHostId(publicKey) !== body.data.relayHostId) {
      return c.json({ error: 'invalid_host_identity' }, 400)
    }

    const syntheticSuffix = /^usr_relay_asia_load_([A-Za-z0-9_-]{32})$/.exec(
      claims.userId
    )?.[1]
    if (claims.syntheticPurpose === RELAY_ASIA_LOAD_ACCESS_PURPOSE) {
      if (!syntheticSuffix || claims.profileId !== `prof_relay_asia_load_${syntheticSuffix}`) {
        return c.json({ error: 'invalid_token' }, 401)
      }
      return c.json(
        await mintRelayToken(ctx.keys, ctx.config.issuer, {
          userId: claims.userId,
          profileId: claims.profileId,
          orgId: undefined,
          relayHostId: body.data.relayHostId
        })
      )
    }

    const profile = await getCloudProfile(ctx.db, claims.profileId)
    if (!profile || profile.userId !== claims.userId) {
      return c.json({ error: 'invalid_token' }, 401)
    }
    // Rebuild metadata from current profile, membership, and entitlement rows;
    // the access token's org/capability view may have changed since it was minted.
    const metadata = await buildCloudMetadata(ctx.db, profile)
    if (metadata.capabilities.flags['relay.use'] !== true) {
      return c.json({ error: 'relay_not_entitled' }, 403)
    }

    return c.json(
      await mintRelayToken(ctx.keys, ctx.config.issuer, {
        userId: profile.userId,
        profileId: profile.id,
        orgId: metadata.cloud.activeOrgId,
        relayHostId: body.data.relayHostId
      })
    )
  })

  return app
}
