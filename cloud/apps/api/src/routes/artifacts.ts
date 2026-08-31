import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import { ArtifactError, type ArtifactService, type ArtifactWriteInput } from '../artifacts/artifact-service.js'
import type {
  ArtifactAccessClaims,
  ArtifactAccessTokenVerifier
} from '../auth/artifact-access-token-verifier.js'
import type { ApiConfig } from '../config.js'
import type { ArtifactDistributedRateLimiter } from '../artifacts/artifact-distributed-rate-limiter.js'
import { isArtifactSlug } from '../artifacts/artifact-slug.js'
import { ARTIFACT_RATE_LIMIT_WINDOW_MS, artifactRateLimitHook } from './artifact-rate-limit-hook.js'
import {
  renderViewerPage,
  renderViewerStatusPage,
  shareFrameAncestors,
  usercontentFrameSource,
  viewerStatusKindFromCode
} from './artifact-view.js'

type ArtifactWriteBody = {
  readonly content?: unknown
  readonly contentType?: unknown
  readonly editToken?: unknown
  readonly fileName?: unknown
  readonly title?: unknown
}

type ArtifactReportBody = {
  readonly details?: unknown
  readonly reason?: unknown
  readonly reporter?: unknown
}

type ArtifactParams = {
  readonly id?: string
  readonly slug?: string
}

type ArtifactViewerQuery = {
  readonly embed?: string
}

type ArtifactListQuery = {
  readonly cursor?: string
}

const ARTIFACT_WRITE_RATE_LIMIT = {
  max: 30,
  timeWindow: ARTIFACT_RATE_LIMIT_WINDOW_MS
}

const ARTIFACT_CREATE_RATE_LIMIT = {
  max: 10,
  timeWindow: ARTIFACT_RATE_LIMIT_WINDOW_MS
}

const ARTIFACT_REPORT_RATE_LIMIT = {
  max: 10,
  timeWindow: ARTIFACT_RATE_LIMIT_WINDOW_MS
}

export async function registerArtifactRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  artifacts: ArtifactService,
  accessTokens: ArtifactAccessTokenVerifier,
  distributedRateLimiter: ArtifactDistributedRateLimiter
): Promise<void> {
  const accessClaims = new WeakMap<FastifyRequest, ArtifactAccessClaims>()
  const writeAuth = artifactWriteAuthHook(accessTokens, accessClaims)
  const ownerRateLimit = (route: string, limit: number) =>
    artifactRateLimitHook(
      distributedRateLimiter,
      { route, limit, windowMs: ARTIFACT_RATE_LIMIT_WINDOW_MS },
      (request) => `user:${requireAccessClaims(request, accessClaims).userId}`
    )

  app.get<{ Querystring: ArtifactListQuery }>(
    '/v1/artifacts',
    { onRequest: writeAuth },
    async (request, reply) => {
      try {
        const page = await artifacts.list(
          requireAccessClaims(request, accessClaims),
          readOptionalCursor(request.query.cursor)
        )
        return reply.send(page)
      } catch (error) {
        return sendArtifactError(reply, error)
      }
    }
  )

  app.post(
    '/v1/artifacts',
    {
      config: { rateLimit: ARTIFACT_CREATE_RATE_LIMIT },
      onRequest: [writeAuth, ownerRateLimit('create', ARTIFACT_CREATE_RATE_LIMIT.max)]
    },
    async (request, reply) => {
      try {
        const result = await artifacts.create(
          parseArtifactWriteBody(request.body),
          requireAccessClaims(request, accessClaims),
          readIdempotencyKey(request.headers)
        )
        return reply.code(201).send(result)
      } catch (error) {
        return sendArtifactError(reply, error)
      }
    }
  )

  app.put<{ Body: ArtifactWriteBody; Params: ArtifactParams }>(
    '/v1/artifacts/:id',
    {
      config: { rateLimit: ARTIFACT_WRITE_RATE_LIMIT },
      onRequest: [writeAuth, ownerRateLimit('update', ARTIFACT_WRITE_RATE_LIMIT.max)]
    },
    async (request, reply) => {
      try {
        const id = requireArtifactParam(request.params.id)
        const result = await artifacts.update(
          id,
          requireAccessClaims(request, accessClaims),
          readEditToken(request.headers, request.body),
          parseArtifactWriteBody(request.body)
        )
        return reply.send(result)
      } catch (error) {
        return sendArtifactError(reply, error)
      }
    }
  )

  app.delete<{ Body: ArtifactWriteBody; Params: ArtifactParams }>(
    '/v1/artifacts/:id',
    {
      config: { rateLimit: ARTIFACT_WRITE_RATE_LIMIT },
      onRequest: [writeAuth, ownerRateLimit('delete', ARTIFACT_WRITE_RATE_LIMIT.max)]
    },
    async (request, reply) => {
      try {
        await artifacts.delete(
          requireArtifactParam(request.params.id),
          requireAccessClaims(request, accessClaims),
          readOptionalEditToken(request.headers, request.body)
        )
        return reply.code(204).send()
      } catch (error) {
        return sendArtifactError(reply, error)
      }
    }
  )

  app.post<{ Body: ArtifactReportBody; Params: ArtifactParams }>(
    '/v1/artifacts/:id/report',
    {
      config: { rateLimit: ARTIFACT_REPORT_RATE_LIMIT },
      onRequest: artifactRateLimitHook(
        distributedRateLimiter,
        {
          route: 'report',
          limit: ARTIFACT_REPORT_RATE_LIMIT.max,
          windowMs: ARTIFACT_RATE_LIMIT_WINDOW_MS
        },
        (request) => `ip:${request.ip}`
      )
    },
    async (request, reply) => {
      try {
        const slug = requireArtifactParam(request.params.id)
        const artifact = await artifacts.readMetadata(slug)
        const report = parseArtifactReportBody(request.body)
        request.log.warn(
          {
            artifactReport: {
              artifact,
              details: report.details,
              reason: report.reason,
              reporter: report.reporter,
              requesterIp: request.ip,
              userAgent: readHeader(request.headers['user-agent'])
            }
          },
          'Artifact reported'
        )
        return reply.code(202).send({ ok: true })
      } catch (error) {
        return sendArtifactError(reply, error)
      }
    }
  )

  app.get<{ Params: ArtifactParams }>('/v1/artifacts/:id', async (request, reply) => {
    try {
      const artifact = await artifacts.readMetadata(requireArtifactParam(request.params.id))
      return reply.send({ artifact, shareUrl: artifacts.shareUrl(artifact.slug) })
    } catch (error) {
      return sendArtifactError(reply, error)
    }
  })

  app.post(
    '/v1/artifacts/upload-grant',
    { onRequest: writeAuth },
    async (_request, reply) =>
      reply.code(501).send({
        code: 'direct_upload_not_implemented',
        message: 'Use POST /v1/artifacts for the first local/staging artifact flow.',
        limits: {
          maxBytes: config.artifactMaxBytes,
          ttlHours: config.artifactTtlHours
        }
      })
  )

  app.post(
    '/v1/artifacts/:id/complete',
    { onRequest: writeAuth },
    async (_request, reply) =>
      reply.code(501).send({
        code: 'not_implemented',
        message: 'Artifact completion is not implemented yet.'
      })
  )

  app.get<{ Params: ArtifactParams; Querystring: ArtifactViewerQuery }>(
    '/a/:slug',
    async (request, reply) => {
      try {
        const artifact = await artifacts.readMetadata(requireArtifactParam(request.params.slug))
        return reply
          .type('text/html; charset=utf-8')
          .header('content-security-policy', viewerPageContentSecurityPolicy(config))
          .send(
            renderViewerPage(artifact, config.usercontentBaseUrl, {
              embedded: request.query.embed === '1'
            })
          )
      } catch (error) {
        return sendViewerError(reply, error, config)
      }
    }
  )

  app.get<{ Params: ArtifactParams }>('/usercontent/:slug/artifact.html', async (request, reply) => {
    try {
      const result = await artifacts.read(requireArtifactParam(request.params.slug))
      return reply
        .type('text/html; charset=utf-8')
        .header('cache-control', 'no-store')
        .header(
          'content-security-policy',
          [
            'sandbox allow-downloads allow-forms allow-modals allow-popups allow-scripts',
            `frame-ancestors ${shareFrameAncestors(config.shareBaseUrl, config.shareHostAliases)}`
          ].join('; ')
        )
        .header('x-content-type-options', 'nosniff')
        .send(result.html)
    } catch (error) {
      return sendArtifactError(reply, error)
    }
  })
}

function artifactWriteAuthHook(
  accessTokens: ArtifactAccessTokenVerifier,
  accessClaims: WeakMap<FastifyRequest, ArtifactAccessClaims>
) {
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const token = readBearerToken(readHeader(request.headers.authorization))
    const verification = token ? await accessTokens.verify(token) : { status: 'invalid' as const }
    if (verification.status === 'valid') {
      accessClaims.set(request, verification.claims)
      return
    }

    if (verification.status === 'unavailable') {
      return reply.code(503).send({
        code: 'artifact_auth_unavailable',
        message: 'Artifact authentication is temporarily unavailable.'
      })
    }

    return reply.code(401).send({
      code: 'invalid_access_token',
      message: 'Sign in with Orca to manage artifacts.'
    })
  }
}

function requireAccessClaims(
  request: FastifyRequest,
  accessClaims: WeakMap<FastifyRequest, ArtifactAccessClaims>
): ArtifactAccessClaims {
  const claims = accessClaims.get(request)
  if (!claims) {
    throw new ArtifactError(401, 'invalid_access_token', 'Sign in with Orca to manage artifacts.')
  }
  return claims
}

function readHeader(value: unknown): string | null {
  if (typeof value === 'string') {
    return value.trim() || null
  }

  if (Array.isArray(value) && typeof value[0] === 'string') {
    return value[0].trim() || null
  }

  return null
}

function readBearerToken(value: string | null): string | null {
  const prefix = 'Bearer '
  if (!value?.startsWith(prefix)) {
    return null
  }

  const token = value.slice(prefix.length).trim()
  return token || null
}

function readIdempotencyKey(headers: Record<string, unknown>): string | undefined {
  const value = headers['idempotency-key']
  if (typeof value === 'string') {
    return value
  }
  if (Array.isArray(value)) {
    if (value.length === 1 && typeof value[0] === 'string') {
      return value[0]
    }
    throw new ArtifactError(400, 'invalid_idempotency_key', 'Provide one Idempotency-Key header.')
  }
  return undefined
}

function readOptionalCursor(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  const normalized = value.trim()
  if (!normalized) {
    throw new ArtifactError(400, 'invalid_cursor', 'Artifact cursor is invalid.')
  }
  return normalized
}

function parseArtifactWriteBody(body: unknown): ArtifactWriteInput {
  if (!body || typeof body !== 'object') {
    throw new ArtifactError(400, 'invalid_body', 'Request body must be a JSON object.')
  }

  const input = body as ArtifactWriteBody
  return {
    content: requireString(input.content, 'content'),
    ...(typeof input.contentType === 'string' ? { contentType: input.contentType } : {}),
    ...(typeof input.fileName === 'string' ? { fileName: input.fileName } : {}),
    ...(typeof input.title === 'string' ? { title: input.title } : {})
  }
}

function parseArtifactReportBody(body: unknown): Required<ArtifactReportBody> {
  if (!body || typeof body !== 'object') {
    return {
      details: null,
      reason: null,
      reporter: null
    }
  }

  const input = body as ArtifactReportBody
  return {
    details: normalizeLimitedString(input.details, 1_000),
    reason: normalizeLimitedString(input.reason, 120),
    reporter: normalizeLimitedString(input.reporter, 240)
  }
}

function normalizeLimitedString(value: unknown, maxLength: number): string | null {
  if (typeof value !== 'string') {
    return null
  }

  const normalized = value.trim()
  return normalized ? normalized.slice(0, maxLength) : null
}

function requireString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') {
    throw new ArtifactError(400, 'invalid_body', `${fieldName} must be a string.`)
  }
  return value
}

function readEditToken(headers: Record<string, unknown>, body: ArtifactWriteBody | undefined): string {
  const token = readOptionalEditToken(headers, body)
  if (token) {
    return token
  }

  throw new ArtifactError(401, 'missing_edit_token', 'Edit token is required.')
}

function readOptionalEditToken(
  headers: Record<string, unknown>,
  body: ArtifactWriteBody | undefined
): string | undefined {
  const headerToken = headers['x-orca-edit-token']
  if (typeof headerToken === 'string') {
    return headerToken
  }

  if (Array.isArray(headerToken) && typeof headerToken[0] === 'string') {
    return headerToken[0]
  }

  if (typeof body?.editToken === 'string') {
    return body.editToken
  }
  return undefined
}

function requireArtifactParam(value: string | undefined): string {
  if (!value) {
    throw new ArtifactError(400, 'missing_param', 'Artifact id is required.')
  }
  if (!isArtifactSlug(value)) {
    throw new ArtifactError(400, 'invalid_artifact_id', 'Artifact id is invalid.')
  }
  return value
}

function sendArtifactError(reply: FastifyReply, error: unknown) {
  if (error instanceof ArtifactError) {
    return reply.code(error.statusCode).send({
      code: error.code,
      message: error.message
    })
  }

  throw error
}

function sendViewerError(reply: FastifyReply, error: unknown, config: ApiConfig) {
  if (error instanceof ArtifactError) {
    const statusKind = viewerStatusKindFromCode(error.code)
    if (statusKind) {
      return reply
        .code(error.statusCode)
        .type('text/html; charset=utf-8')
        .header('content-security-policy', viewerStatusContentSecurityPolicy())
        .send(renderViewerStatusPage(statusKind, { ttlHours: config.artifactTtlHours }))
    }

    return sendArtifactError(reply, error)
  }

  throw error
}

function viewerPageContentSecurityPolicy(config: ApiConfig): string {
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "connect-src 'self'",
    `frame-src 'self' ${usercontentFrameSource(config.usercontentBaseUrl)}`,
    "img-src 'self' data: https://www.onorca.dev",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "font-src 'self'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join('; ')
}

function viewerStatusContentSecurityPolicy(): string {
  return [
    "default-src 'none'",
    "base-uri 'none'",
    "img-src 'self' data: https://www.onorca.dev",
    "script-src 'unsafe-inline'",
    "style-src 'unsafe-inline'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join('; ')
}
