import type { FastifyReply, FastifyRequest } from 'fastify'
import type {
  ArtifactDistributedRateLimiter,
  ArtifactRateLimitRequest
} from '../artifacts/artifact-distributed-rate-limiter.js'

export const ARTIFACT_RATE_LIMIT_WINDOW_MS = 60 * 60 * 1_000

export function artifactRateLimitHook(
  limiter: ArtifactDistributedRateLimiter,
  policy: Pick<ArtifactRateLimitRequest, 'limit' | 'route' | 'windowMs'>,
  principal: (request: FastifyRequest) => string
) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    let result
    try {
      result = await limiter.consume({ ...policy, principal: principal(request) })
    } catch (error) {
      request.log.error({ error, route: policy.route }, 'Artifact distributed rate limit failed')
      return reply.code(503).send({
        code: 'artifact_rate_limit_unavailable',
        message: 'Artifact requests are temporarily unavailable. Try again shortly.'
      })
    }
    if (!result.allowed) {
      return reply
        .header('retry-after', String(result.retryAfterSeconds))
        .code(429)
        .send({
          code: 'artifact_rate_limited',
          message: 'Too many artifact requests. Try again later.'
        })
    }
  }
}
