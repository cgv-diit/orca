import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type {
  ArtifactAccessClaims,
  ArtifactAccessTokenVerifier
} from '../auth/artifact-access-token-verifier.js'
import type { ApiConfig } from '../config.js'
import { SkillPackageService } from '../skills/skill-package-service.js'
import type {
  PublishedSkillVersion,
  ResolvedSkillShare,
  SkillPrincipal
} from '../skills/skill-package-repository.js'
import { sendSkillPackageRouteError } from './skill-package-route-error.js'
import { isShareHost } from './artifact-upload-page.js'
import {
  renderSkillShareLandingPage,
  skillShareLandingContentSecurityPolicy
} from './skill-share-landing-page.js'

export type SkillPackageRouteService = Pick<
  SkillPackageService,
  | 'createUpload'
  | 'finalizeUpload'
  | 'createShare'
  | 'resolveShare'
  | 'createDownloadGrant'
  | 'resolvePackageVersion'
  | 'listOwnedShares'
  | 'revokeShare'
  | 'getPackageDetails'
  | 'deleteVersion'
  | 'deletePackage'
  | 'consumeRateLimit'
  | 'consumeAnonymousRateLimit'
>

export type SkillPackageRouteServiceSource =
  | SkillPackageRouteService
  | (() => Promise<SkillPackageRouteService>)

const SHA256_PATTERN = /^[a-f0-9]{64}$/
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/

function idempotencyKey(request: FastifyRequest): string | undefined | null {
  const value = request.headers['idempotency-key']
  if (value === undefined) return undefined
  return typeof value === 'string' && ID_PATTERN.test(value) ? value : null
}

const MINUTE_MS = 60_000
const HOUR_MS = 60 * MINUTE_MS

async function admitMutation(
  service: SkillPackageRouteService,
  principal: SkillPrincipal,
  operation: string,
  maximum: number,
  windowMs: number,
  request: FastifyRequest,
  reply: FastifyReply
): Promise<boolean> {
  try {
    if (await service.consumeRateLimit(principal, operation, maximum, windowMs)) return true
  } catch (error) {
    sendSkillPackageRouteError(request, reply, error)
    return false
  }
  reply.header('retry-after', String(Math.ceil(windowMs / 1000)))
  await reply.code(429).send({ code: 'skill_rate_limit_exceeded' })
  return false
}

async function admitAnonymousRequest(
  service: SkillPackageRouteService,
  request: FastifyRequest,
  operation: string,
  maximum: number,
  windowMs: number,
  reply: FastifyReply
): Promise<boolean> {
  try {
    if (await service.consumeAnonymousRateLimit(request.ip, operation, maximum, windowMs)) return true
  } catch (error) {
    sendSkillPackageRouteError(request, reply, error)
    return false
  }
  reply.header('retry-after', String(Math.ceil(windowMs / 1000)))
  await reply.code(429).send({ code: 'skill_rate_limit_exceeded' })
  return false
}

type UploadBody = {
  expectedArchiveSha256?: unknown
  expectedCompressedBytes?: unknown
}

type FinalizeBody = { releaseNotes?: unknown }
type DownloadGrantBody = { versionId?: unknown; installTarget?: unknown }

type ShareBody = {
  pinnedVersionId?: unknown
  expiresAt?: unknown
  userIds?: unknown
  shareWithOrganization?: unknown
}

function principalFromClaims(claims: ArtifactAccessClaims): SkillPrincipal {
  return {
    userId: claims.userId,
    tenantId: claims.orgId ? `org:${claims.orgId}` : `user:${claims.userId}`,
    ...(claims.orgId ? { orgId: claims.orgId } : {})
  }
}

async function authenticate(
  request: FastifyRequest,
  reply: FastifyReply,
  accessTokens: ArtifactAccessTokenVerifier
): Promise<SkillPrincipal | null> {
  const authorization = request.headers.authorization
  const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : null
  if (!token) {
    await reply.code(401).send({ code: 'invalid_access_token', message: 'Sign in with Orca.' })
    return null
  }
  const verification = await accessTokens.verify(token)
  if (verification.status !== 'valid') {
    await reply.code(verification.status === 'unavailable' ? 503 : 401).send({
      code:
        verification.status === 'unavailable' ? 'skill_auth_unavailable' : 'invalid_access_token',
      message:
        verification.status === 'unavailable'
          ? 'Authentication is unavailable.'
          : 'Sign in with Orca.'
    })
    return null
  }
  return principalFromClaims(verification.claims)
}

function publicVersion(version: PublishedSkillVersion | ResolvedSkillShare | null) {
  if (!version) return null
  return {
    packageId: version.packageId,
    versionId: version.versionId,
    name: version.name,
    description: version.description,
    packageDigest: version.packageDigest,
    archiveSha256: version.archiveSha256,
    compressedBytes: version.compressedBytes,
    createdAt: new Date(version.createdAt).toISOString(),
    releaseNotes: version.releaseNotes,
    manifest: version.manifest
  }
}

function validateDownloadTarget(
  config: ApiConfig,
  body: DownloadGrantBody,
  reply: FastifyReply
): boolean {
  if (
    body.installTarget !== undefined &&
    body.installTarget !== 'local' &&
    body.installTarget !== 'remote'
  ) {
    void reply.code(400).send({ code: 'skill_download_request_invalid' })
    return false
  }
  if (body.installTarget === 'remote' && !config.skillRemoteInstallEnabled) {
    void reply.code(503).send({ code: 'skill_remote_install_disabled' })
    return false
  }
  return true
}

export async function registerSkillPackageRoutes(
  app: FastifyInstance,
  config: ApiConfig,
  serviceSource: SkillPackageRouteServiceSource,
  accessTokens: ArtifactAccessTokenVerifier
): Promise<void> {
  const resolveService =
    typeof serviceSource === 'function' ? serviceSource : async () => serviceSource
  const service = new Proxy({} as SkillPackageRouteService, {
    get(_target, property) {
      return async (...args: unknown[]) => {
        const resolved = await resolveService()
        const method = resolved[property as keyof SkillPackageRouteService] as (
          ...methodArgs: unknown[]
        ) => unknown
        return method.apply(resolved, args)
      }
    }
  })

  app.addHook('preHandler', async (request, reply) => {
    if (!request.url.startsWith('/v1/skill-')) return
    try {
      await resolveService()
    } catch (error) {
      return sendSkillPackageRouteError(request, reply, error)
    }
  })

  app.addHook('onResponse', async (request, reply) => {
    if (!request.url.startsWith('/v1/skill-')) return
    app.log.info({
      event: 'orca_skill_api_request',
      route: request.routeOptions.url,
      method: request.method,
      statusCode: reply.statusCode,
      durationMs: Math.round(reply.elapsedTime)
    })
  })

  app.get<{ Params: { shareId: string } }>(
    '/skills/share/:shareId',
    { logLevel: 'silent' },
    async (request, reply) => {
      reply
        .header('cache-control', 'no-store')
        .header('content-security-policy', skillShareLandingContentSecurityPolicy())
        .header('referrer-policy', 'no-referrer')
        .header('x-content-type-options', 'nosniff')
        .header('x-frame-options', 'DENY')
      if (
        !isShareHost(request.headers.host, config.shareBaseUrl, config.shareHostAliases) ||
        !ID_PATTERN.test(request.params.shareId)
      ) {
        return reply.code(404).send({ code: 'not_found', message: 'Route not found.' })
      }
      return reply
        .type('text/html; charset=utf-8')
        .send(renderSkillShareLandingPage(request.params.shareId))
    }
  )

  app.post<{ Body: UploadBody }>('/v1/skill-packages/uploads', async (request, reply) => {
    const principal = await authenticate(request, reply, accessTokens)
    if (!principal) return
    if (!(await admitMutation(service, principal, 'upload', 20, HOUR_MS, request, reply))) return
    if (!config.skillPackageUploadEnabled) {
      return reply.code(503).send({ code: 'skill_upload_disabled' })
    }
    const body = request.body ?? {}
    if (
      typeof body.expectedArchiveSha256 !== 'string' ||
      !SHA256_PATTERN.test(body.expectedArchiveSha256) ||
      typeof body.expectedCompressedBytes !== 'number' ||
      !Number.isInteger(body.expectedCompressedBytes) ||
      body.expectedCompressedBytes < 1 ||
      body.expectedCompressedBytes > config.skillPackageMaxCompressedBytes
    ) {
      return reply.code(400).send({ code: 'skill_upload_request_invalid' })
    }
    const mutationKey = idempotencyKey(request)
    if (mutationKey === null) {
      return reply.code(400).send({ code: 'skill_idempotency_key_invalid' })
    }
    try {
      const upload = await service.createUpload({
        principal,
        expectedArchiveSha256: body.expectedArchiveSha256,
        expectedCompressedBytes: body.expectedCompressedBytes,
        ...(mutationKey ? { idempotencyKey: mutationKey } : {})
      })
      return reply.code(201).send({ upload })
    } catch (error) {
      return sendSkillPackageRouteError(request, reply, error)
    }
  })

  app.post<{ Params: { uploadId: string }; Body: FinalizeBody }>(
    '/v1/skill-packages/uploads/:uploadId/finalize',
    async (request, reply) => {
      const principal = await authenticate(request, reply, accessTokens)
      if (!principal) return
      if (!(await admitMutation(service, principal, 'finalize', 30, HOUR_MS, request, reply))) return
      if (!config.skillPackageUploadEnabled) {
        return reply.code(503).send({ code: 'skill_upload_disabled' })
      }
      if (!ID_PATTERN.test(request.params.uploadId)) {
        return reply.code(404).send({ code: 'skill_upload_not_found' })
      }
      const releaseNotes = request.body?.releaseNotes
      if (
        releaseNotes !== undefined &&
        (typeof releaseNotes !== 'string' || releaseNotes.length > 4000)
      ) {
        return reply.code(400).send({ code: 'skill_release_notes_invalid' })
      }
      try {
        const version = await service.finalizeUpload({
          uploadId: request.params.uploadId,
          principal,
          releaseNotes: typeof releaseNotes === 'string' ? releaseNotes : ''
        })
        return reply.code(201).send({ version: publicVersion(version) })
      } catch (error) {
        return sendSkillPackageRouteError(request, reply, error)
      }
    }
  )

  app.post<{ Params: { packageId: string }; Body: ShareBody }>(
    '/v1/skill-packages/:packageId/shares',
    async (request, reply) => {
      const principal = await authenticate(request, reply, accessTokens)
      if (!principal) return
      if (!(await admitMutation(service, principal, 'share', 60, HOUR_MS, request, reply))) return
      if (!config.skillPackageUploadEnabled) {
        return reply.code(503).send({ code: 'skill_upload_disabled' })
      }
      const body = request.body ?? {}
      if (
        !ID_PATTERN.test(request.params.packageId) ||
        body.userIds !== undefined ||
        body.shareWithOrganization !== undefined ||
        (body.pinnedVersionId !== undefined &&
          (typeof body.pinnedVersionId !== 'string' || !ID_PATTERN.test(body.pinnedVersionId))) ||
        (body.expiresAt !== undefined &&
          (typeof body.expiresAt !== 'string' || !Number.isFinite(Date.parse(body.expiresAt))))
      ) {
        return reply.code(400).send({ code: 'skill_share_request_invalid' })
      }
      const mutationKey = idempotencyKey(request)
      if (mutationKey === null) {
        return reply.code(400).send({ code: 'skill_idempotency_key_invalid' })
      }
      try {
        const shareId = await service.createShare({
          packageId: request.params.packageId,
          ...(typeof body.pinnedVersionId === 'string'
            ? { pinnedVersionId: body.pinnedVersionId }
            : {}),
          ...(typeof body.expiresAt === 'string' ? { expiresAt: Date.parse(body.expiresAt) } : {}),
          principal,
          ...(mutationKey ? { idempotencyKey: mutationKey } : {})
        })
        return reply.code(201).send({
          share: {
            id: shareId,
            url: `${config.shareBaseUrl.replace(/\/$/, '')}/skills/share/${shareId}`
          }
        })
      } catch (error) {
        return sendSkillPackageRouteError(request, reply, error)
      }
    }
  )

  app.get<{ Params: { shareId: string } }>(
    '/v1/skill-shares/:shareId',
    { logLevel: 'silent' },
    async (request, reply) => {
      reply.header('cache-control', 'no-store')
      if (!(await admitAnonymousRequest(service, request, 'resolve', 120, MINUTE_MS, reply))) return
      if (!ID_PATTERN.test(request.params.shareId)) {
        return reply.code(404).send({ code: 'skill_share_not_found' })
      }
      try {
        const share = await service.resolveShare(request.params.shareId)
        if (!share) return reply.code(404).send({ code: 'skill_share_not_found' })
        return reply.send({ share: { id: share.shareId, version: publicVersion(share) } })
      } catch (error) {
        return sendSkillPackageRouteError(request, reply, error)
      }
    }
  )

  app.get('/v1/skill-shares', async (request, reply) => {
    const principal = await authenticate(request, reply, accessTokens)
    if (!principal) return
    if (!(await admitMutation(service, principal, 'catalog', 120, MINUTE_MS, request, reply))) return
    reply.header('cache-control', 'no-store')
    try {
      const shares = await service.listOwnedShares(principal)
      return reply.send({
        shares: shares.map((share) => ({
          id: share.id,
          url: `${config.shareBaseUrl.replace(/\/$/, '')}/skills/share/${share.id}`,
          packageId: share.packageId,
          name: share.name,
          description: share.description,
          createdAt: new Date(share.createdAt).toISOString(),
          ...(share.expiresAt ? { expiresAt: new Date(share.expiresAt).toISOString() } : {})
        }))
      })
    } catch (error) {
      return sendSkillPackageRouteError(request, reply, error)
    }
  })

  app.post<{ Params: { shareId: string }; Body: DownloadGrantBody }>(
    '/v1/skill-shares/:shareId/download-grants',
    { logLevel: 'silent' },
    async (request, reply) => {
      reply.header('cache-control', 'no-store')
      if (!(await admitAnonymousRequest(service, request, 'download', 60, MINUTE_MS, reply))) return
      if (!config.skillPackageDownloadEnabled) {
        return reply.code(503).send({ code: 'skill_download_disabled' })
      }
      if (!ID_PATTERN.test(request.params.shareId)) {
        return reply.code(404).send({ code: 'skill_share_not_found' })
      }
      const body = request.body ?? {}
      if (!validateDownloadTarget(config, body, reply)) return
      if (
        body.versionId !== undefined &&
        (typeof body.versionId !== 'string' || !ID_PATTERN.test(body.versionId))
      ) {
        return reply.code(400).send({ code: 'skill_download_request_invalid' })
      }
      try {
        const share = await service.resolveShare(
          request.params.shareId,
          typeof body.versionId === 'string' ? body.versionId : undefined
        )
        if (!share) return reply.code(404).send({ code: 'skill_share_not_found' })
        const grant = await service.createDownloadGrant(share)
        return reply.send({ grant, version: publicVersion(share) })
      } catch (error) {
        return sendSkillPackageRouteError(request, reply, error)
      }
    }
  )

  app.post<{ Params: { packageId: string; versionId: string }; Body: DownloadGrantBody }>(
    '/v1/skill-packages/:packageId/versions/:versionId/download-grants',
    async (request, reply) => {
      const principal = await authenticate(request, reply, accessTokens)
      if (!principal) return
      if (!(await admitMutation(service, principal, 'download', 60, MINUTE_MS, request, reply))) return
      if (!config.skillPackageDownloadEnabled) {
        return reply.code(503).send({ code: 'skill_download_disabled' })
      }
      if (
        !ID_PATTERN.test(request.params.packageId) ||
        !ID_PATTERN.test(request.params.versionId)
      ) {
        return reply.code(404).send({ code: 'skill_package_version_not_found' })
      }
      if (!validateDownloadTarget(config, request.body ?? {}, reply)) return
      try {
        const version = await service.resolvePackageVersion(
          request.params.packageId,
          request.params.versionId,
          principal
        )
        if (!version) return reply.code(404).send({ code: 'skill_package_version_not_found' })
        const grant = await service.createDownloadGrant(version)
        return reply.send({ grant, version: publicVersion(version) })
      } catch (error) {
        return sendSkillPackageRouteError(request, reply, error)
      }
    }
  )

  app.delete<{ Params: { shareId: string } }>(
    '/v1/skill-shares/:shareId',
    { logLevel: 'silent' },
    async (request, reply) => {
      const principal = await authenticate(request, reply, accessTokens)
      if (!principal) return
      if (!(await admitMutation(service, principal, 'manage', 60, HOUR_MS, request, reply))) return
      if (!ID_PATTERN.test(request.params.shareId)) {
        return reply.code(404).send({ code: 'skill_share_not_found' })
      }
      try {
        return (await service.revokeShare(request.params.shareId, principal))
          ? reply.code(204).send()
          : reply.code(404).send({ code: 'skill_share_not_found' })
      } catch (error) {
        return sendSkillPackageRouteError(request, reply, error)
      }
    }
  )

  app.get<{ Params: { packageId: string } }>(
    '/v1/skill-packages/:packageId',
    async (request, reply) => {
      const principal = await authenticate(request, reply, accessTokens)
      if (!principal) return
      if (!(await admitMutation(service, principal, 'catalog', 120, MINUTE_MS, request, reply))) return
      if (!ID_PATTERN.test(request.params.packageId)) {
        return reply.code(404).send({ code: 'skill_package_not_found' })
      }
      try {
        const details = await service.getPackageDetails(request.params.packageId, principal)
        if (!details) return reply.code(404).send({ code: 'skill_package_not_found' })
        return reply.send({
          package: {
            id: details.packageId,
            name: details.name,
            description: details.description,
            createdAt: new Date(details.createdAt).toISOString(),
            canManage: details.canManage,
            versions: details.versions.map(publicVersion),
            ...(details.canManage && details.management
              ? {
                  management: {
                    shares: details.management.shares.map((share) => ({
                      id: share.id,
                      url: `${config.shareBaseUrl.replace(/\/$/, '')}/skills/share/${share.id}`,
                      ...(share.pinnedVersionId ? { pinnedVersionId: share.pinnedVersionId } : {}),
                      createdAt: new Date(share.createdAt).toISOString(),
                      ...(share.expiresAt
                        ? { expiresAt: new Date(share.expiresAt).toISOString() }
                        : {})
                    }))
                  }
                }
              : {})
          }
        })
      } catch (error) {
        return sendSkillPackageRouteError(request, reply, error)
      }
    }
  )

  app.delete<{ Params: { packageId: string; versionId: string } }>(
    '/v1/skill-packages/:packageId/versions/:versionId',
    async (request, reply) => {
      const principal = await authenticate(request, reply, accessTokens)
      if (!principal) return
      if (!(await admitMutation(service, principal, 'manage', 60, HOUR_MS, request, reply))) return
      if (
        !ID_PATTERN.test(request.params.packageId) ||
        !ID_PATTERN.test(request.params.versionId)
      ) {
        return reply.code(404).send({ code: 'skill_package_version_not_found' })
      }
      try {
        const deleted = await service.deleteVersion({
          packageId: request.params.packageId,
          versionId: request.params.versionId,
          principal
        })
        return deleted
          ? reply.code(204).send()
          : reply.code(404).send({ code: 'skill_package_version_not_found' })
      } catch (error) {
        return sendSkillPackageRouteError(request, reply, error)
      }
    }
  )

  app.delete<{ Params: { packageId: string } }>(
    '/v1/skill-packages/:packageId',
    async (request, reply) => {
      const principal = await authenticate(request, reply, accessTokens)
      if (!principal) return
      if (!(await admitMutation(service, principal, 'manage', 60, HOUR_MS, request, reply))) return
      if (!ID_PATTERN.test(request.params.packageId)) {
        return reply.code(404).send({ code: 'skill_package_not_found' })
      }
      try {
        const deleted = await service.deletePackage({
          packageId: request.params.packageId,
          principal
        })
        return deleted
          ? reply.code(204).send()
          : reply.code(404).send({ code: 'skill_package_not_found' })
      } catch (error) {
        return sendSkillPackageRouteError(request, reply, error)
      }
    }
  )
}
