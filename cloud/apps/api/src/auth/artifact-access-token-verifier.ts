import { createRemoteJWKSet, errors, jwtVerify } from 'jose'
import type { ApiConfig } from '../config.js'

export type ArtifactAccessClaims = {
  readonly userId: string
  readonly profileId: string
  readonly orgId?: string
  readonly email?: string
}

export type ArtifactAccessTokenVerifier = {
  verify(token: string): Promise<ArtifactAccessTokenVerification>
}

export type ArtifactAccessTokenVerification =
  | { readonly status: 'valid'; readonly claims: ArtifactAccessClaims }
  | { readonly status: 'invalid' }
  | { readonly status: 'unavailable' }

export function createArtifactAccessTokenVerifier(
  config: ApiConfig
): ArtifactAccessTokenVerifier {
  const issuer = config.authBaseUrl
  const jwks = createRemoteJWKSet(new URL('/.well-known/jwks.json', `${issuer}/`))

  return {
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, jwks, {
          algorithms: ['ES256'],
          audience: 'orca-cloud',
          issuer
        })
        if (typeof payload.sub !== 'string' || typeof payload.prof !== 'string') {
          return { status: 'invalid' }
        }
        return {
          status: 'valid',
          claims: {
            userId: payload.sub,
            profileId: payload.prof,
            ...(typeof payload.org === 'string' ? { orgId: payload.org } : {}),
            ...(typeof payload.email === 'string' ? { email: payload.email } : {})
          }
        }
      } catch (error) {
        return { status: isInvalidAccessTokenError(error) ? 'invalid' : 'unavailable' }
      }
    }
  }
}

function isInvalidAccessTokenError(error: unknown): boolean {
  return (
    error instanceof errors.JOSEAlgNotAllowed ||
    error instanceof errors.JOSENotSupported ||
    error instanceof errors.JWKSNoMatchingKey ||
    error instanceof errors.JWKSMultipleMatchingKeys ||
    error instanceof errors.JWSInvalid ||
    error instanceof errors.JWSSignatureVerificationFailed ||
    error instanceof errors.JWTClaimValidationFailed ||
    error instanceof errors.JWTExpired ||
    error instanceof errors.JWTInvalid
  )
}
