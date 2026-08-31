import { SignJWT } from 'jose'
import type { SigningKeys } from './signing-keys.js'

export const ORCA_RELAY_AUDIENCE = 'orca-relay'
export const RELAY_TOKEN_PURPOSE = 'host-control'
export const RELAY_TOKEN_TTL_SECONDS = 5 * 60

export type MintedRelayToken = {
  relayToken: string
  // Epoch milliseconds, matching the desktop access-token expiry contract.
  expiresAt: number
}

export async function mintRelayToken(
  keys: SigningKeys,
  issuer: string,
  claims: {
    userId: string
    profileId: string
    orgId: string | undefined
    relayHostId: string
  }
): Promise<MintedRelayToken> {
  const expiresAt = Date.now() + RELAY_TOKEN_TTL_SECONDS * 1000
  const relayToken = await new SignJWT({
    prof: claims.profileId,
    ...(claims.orgId ? { org: claims.orgId } : {}),
    relayHostId: claims.relayHostId,
    purpose: RELAY_TOKEN_PURPOSE
  })
    .setProtectedHeader({ alg: 'ES256', kid: keys.keyId })
    .setIssuer(issuer)
    .setAudience(ORCA_RELAY_AUDIENCE)
    .setSubject(claims.userId)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt / 1000))
    .sign(keys.privateKey)

  return { relayToken, expiresAt }
}
