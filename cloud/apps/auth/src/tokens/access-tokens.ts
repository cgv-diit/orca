import { SignJWT, jwtVerify } from 'jose'
import type { SigningKeys } from './signing-keys.js'

export const ORCA_CLOUD_AUDIENCE = 'orca-cloud'
export const RELAY_ASIA_LOAD_ACCESS_AUDIENCE = 'orca-relay-asia-load'
export const RELAY_ASIA_LOAD_ACCESS_PURPOSE = 'relay-asia-load'

export type AccessTokenClaims = {
  userId: string
  profileId: string
  orgId: string | undefined
  email: string
}

export type VerifiedAccessTokenClaims = AccessTokenClaims & {
  syntheticPurpose?: typeof RELAY_ASIA_LOAD_ACCESS_PURPOSE
}

export type MintedAccessToken = {
  token: string
  // Epoch milliseconds, matching the desktop client's expiresAt contract.
  expiresAt: number
}

export async function mintAccessToken(
  keys: SigningKeys,
  issuer: string,
  ttlSeconds: number,
  claims: AccessTokenClaims
): Promise<MintedAccessToken> {
  return await mintPurposeAccessToken(keys, issuer, ttlSeconds, claims, ORCA_CLOUD_AUDIENCE)
}

export async function mintRelayAsiaLoadAccessToken(
  keys: SigningKeys,
  issuer: string,
  ttlSeconds: number,
  claims: AccessTokenClaims
): Promise<MintedAccessToken> {
  return await mintPurposeAccessToken(
    keys,
    issuer,
    ttlSeconds,
    claims,
    RELAY_ASIA_LOAD_ACCESS_AUDIENCE,
    RELAY_ASIA_LOAD_ACCESS_PURPOSE
  )
}

async function mintPurposeAccessToken(
  keys: SigningKeys,
  issuer: string,
  ttlSeconds: number,
  claims: AccessTokenClaims,
  audience: string,
  syntheticPurpose?: typeof RELAY_ASIA_LOAD_ACCESS_PURPOSE
): Promise<MintedAccessToken> {
  const expiresAt = Date.now() + ttlSeconds * 1000
  const token = await new SignJWT({
    prof: claims.profileId,
    ...(claims.orgId ? { org: claims.orgId } : {}),
    email: claims.email,
    ...(syntheticPurpose ? { syntheticPurpose } : {})
  })
    .setProtectedHeader({ alg: 'ES256', kid: keys.keyId })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(claims.userId)
    .setIssuedAt()
    .setExpirationTime(Math.floor(expiresAt / 1000))
    .sign(keys.privateKey)
  return { token, expiresAt }
}

export async function verifyAccessToken(
  keys: SigningKeys,
  issuer: string,
  token: string
): Promise<VerifiedAccessTokenClaims | null> {
  return await verifyAccessTokenPurpose(keys, issuer, token, ORCA_CLOUD_AUDIENCE, undefined)
}

export async function verifyRelayAsiaLoadAccessToken(
  keys: SigningKeys,
  issuer: string,
  token: string
): Promise<VerifiedAccessTokenClaims | null> {
  return await verifyAccessTokenPurpose(
    keys,
    issuer,
    token,
    RELAY_ASIA_LOAD_ACCESS_AUDIENCE,
    RELAY_ASIA_LOAD_ACCESS_PURPOSE
  )
}

async function verifyAccessTokenPurpose(
  keys: SigningKeys,
  issuer: string,
  token: string,
  audience: string,
  syntheticPurpose: typeof RELAY_ASIA_LOAD_ACCESS_PURPOSE | undefined
): Promise<VerifiedAccessTokenClaims | null> {
  try {
    const { payload } = await jwtVerify(token, keys.publicKey, {
      issuer,
      audience,
      // Pin the algorithm so a token can't be verified under anything but the
      // ES256 we mint with, closing off algorithm-substitution attacks.
      algorithms: ['ES256']
    })
    if (
      typeof payload.sub !== 'string' || typeof payload.prof !== 'string' ||
      payload.syntheticPurpose !== syntheticPurpose
    ) {
      return null
    }
    return {
      userId: payload.sub,
      profileId: payload.prof,
      orgId: typeof payload.org === 'string' ? payload.org : undefined,
      email: typeof payload.email === 'string' ? payload.email : '',
      ...(syntheticPurpose === RELAY_ASIA_LOAD_ACCESS_PURPOSE
        ? { syntheticPurpose: RELAY_ASIA_LOAD_ACCESS_PURPOSE }
        : {})
    }
  } catch {
    return null
  }
}
