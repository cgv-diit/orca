import { createRemoteJWKSet, errors, jwtVerify, type JWTVerifyGetKey } from 'jose'
import type { OrcaCloudConfig } from '../config.js'

const GITHUB_ISSUER = 'https://token.actions.githubusercontent.com'
const GITHUB_JWKS = new URL('/.well-known/jwks', `${GITHUB_ISSUER}/`)
const SKILL_FINALIZATION_LOAD_WORKFLOW =
  '.github/workflows/cloud-load-skill-finalization-staging.yml'
const SKILL_PHYSICAL_HOST_WORKFLOW =
  '.github/workflows/cloud-skill-physical-host-staging.yml'
const RELAY_ASIA_STAGING_WORKFLOW =
  '.github/workflows/cloud-prove-relay-asia-staging.yml'
const RELAY_ASIA_ADMISSION_WORKFLOW =
  '.github/workflows/cloud-operate-relay-asia-admission.yml'

export type GitHubSmokeClaims = {
  runId: string
  runAttempt: string
  sha: string
  workflowRef: string
}

export type GitHubSmokeIdentityVerifier = {
  verify(token: string): Promise<
    | { status: 'valid'; claims: GitHubSmokeClaims }
    | { status: 'invalid' }
    | { status: 'unavailable' }
  >
}

export function githubSmokeAudience(config: OrcaCloudConfig): string {
  return `${config.publicUrl}/v1/internal/github-smoke-token`
}

export function createGitHubSmokeIdentityVerifier(
  config: OrcaCloudConfig,
  key: JWTVerifyGetKey = createRemoteJWKSet(GITHUB_JWKS)
): GitHubSmokeIdentityVerifier {
  const expected = config.githubSmokeIdentity
  if (!expected) throw new Error('GitHub smoke identity is disabled')
  const workflowRefs = new Set([expected.workflowRef])
  if (expected.environment === 'staging') {
    workflowRefs.add(`${expected.repository}/${SKILL_FINALIZATION_LOAD_WORKFLOW}@${expected.ref}`)
    workflowRefs.add(`${expected.repository}/${SKILL_PHYSICAL_HOST_WORKFLOW}@${expected.ref}`)
    workflowRefs.add(`${expected.repository}/${RELAY_ASIA_STAGING_WORKFLOW}@${expected.ref}`)
  } else if (expected.environment === 'production') {
    workflowRefs.add(`${expected.repository}/${RELAY_ASIA_ADMISSION_WORKFLOW}@${expected.ref}`)
  }
  return {
    async verify(token) {
      try {
        const { payload } = await jwtVerify(token, key, {
          algorithms: ['RS256'],
          audience: githubSmokeAudience(config),
          issuer: GITHUB_ISSUER
        })
        if (
          payload.sub !== `repo:${expected.repository}:environment:${expected.environment}` ||
          payload.repository !== expected.repository ||
          payload.repository_id !== expected.repositoryId ||
          payload.repository_owner_id !== expected.ownerId ||
          payload.ref !== expected.ref ||
          typeof payload.workflow_ref !== 'string' ||
          !workflowRefs.has(payload.workflow_ref) ||
          payload.environment !== expected.environment ||
          payload.event_name !== expected.eventName ||
          typeof payload.run_id !== 'string' ||
          !/^\d+$/.test(payload.run_id) ||
          typeof payload.run_attempt !== 'string' ||
          !/^[1-9]\d*$/.test(payload.run_attempt) ||
          typeof payload.sha !== 'string' ||
          !/^[a-f0-9]{40}$/.test(payload.sha)
        ) {
          return { status: 'invalid' }
        }
        return {
          status: 'valid',
          claims: {
            runId: payload.run_id,
            runAttempt: payload.run_attempt,
            sha: payload.sha,
            workflowRef: payload.workflow_ref
          }
        }
      } catch (error) {
        return { status: isInvalidTokenError(error) ? 'invalid' : 'unavailable' }
      }
    }
  }
}

export function isRelayAsiaLoadSmokeIdentity(
  config: OrcaCloudConfig,
  claims: GitHubSmokeClaims
): boolean {
  const expected = config.githubSmokeIdentity
  return Boolean(
    expected && (
      (expected.environment === 'staging' &&
        claims.workflowRef ===
          `${expected.repository}/${RELAY_ASIA_STAGING_WORKFLOW}@${expected.ref}`) ||
      (expected.environment === 'production' &&
        claims.workflowRef ===
          `${expected.repository}/${RELAY_ASIA_ADMISSION_WORKFLOW}@${expected.ref}`)
    )
  )
}

function isInvalidTokenError(error: unknown): boolean {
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
