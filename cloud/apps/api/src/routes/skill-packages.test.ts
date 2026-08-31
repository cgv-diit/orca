import Fastify from 'fastify'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FastifyInstance } from 'fastify'
import { loadConfig } from '../config.js'
import type { ArtifactAccessTokenVerifier } from '../auth/artifact-access-token-verifier.js'
import type {
  PublishedSkillVersion,
  ResolvedSkillShare
} from '../skills/skill-package-repository.js'
import { SkillPackageApiError } from '../skills/skill-package-service.js'
import type { SkillPackageRouteService } from './skill-packages.js'
import { registerSkillPackageRoutes } from './skill-packages.js'

const manifest = {
  schemaVersion: 1 as const,
  packageId: 'pkg_1',
  versionId: 'ver_1',
  name: 'reviewer',
  description: 'Reviews changes',
  createdAt: '2026-08-11T00:00:00.000Z',
  files: [],
  packageDigest: 'a'.repeat(64)
}

const version: PublishedSkillVersion = {
  packageId: 'pkg_1',
  versionId: 'ver_1',
  name: 'reviewer',
  description: 'Reviews changes',
  packageDigest: 'a'.repeat(64),
  archiveSha256: 'b'.repeat(64),
  objectKey: 'packages/private/package.tar.gz',
  generation: '42',
  compressedBytes: 123,
  createdAt: 1,
  releaseNotes: 'Initial version',
  manifest,
  publisherUserId: 'user_1'
}

const share: ResolvedSkillShare = {
  ...version,
  shareId: 'share_1',
  ownerTenantId: 'user:user_1'
}

function verifier(): ArtifactAccessTokenVerifier {
  return {
    async verify(token) {
      return token === 'valid'
        ? { status: 'valid', claims: { userId: 'user_1', profileId: 'profile_1' } }
        : { status: 'invalid' }
    }
  }
}

function service(): SkillPackageRouteService {
  return {
    createUpload: vi.fn(async () => ({
      id: '00000000-0000-4000-8000-000000000001' as `${string}-${string}-${string}-${string}-${string}`,
      policy: {
        url: 'https://storage.test',
        fields: { key: 'upload' },
        objectKey: 'uploads/upload_1/package.tar.gz',
        expiresAt: '2026-08-11T00:15:00.000Z'
      }
    })),
    finalizeUpload: vi.fn(async () => version),
    createShare: vi.fn(async () => 'share_1'),
    resolveShare: vi.fn(async () => share),
    listOwnedShares: vi.fn(async () => [
      {
        id: 'share_1',
        packageId: 'pkg_1',
        name: 'reviewer',
        description: 'Reviews changes',
        createdAt: 1
      }
    ]),
    resolvePackageVersion: vi.fn(async () => version),
    createDownloadGrant: vi.fn(async () => ({
      url: 'https://storage.test/download',
      expiresAt: '2026-08-11T00:05:00.000Z'
    })),
    revokeShare: vi.fn(async () => true),
    getPackageDetails: vi.fn(async () => ({
      packageId: 'pkg_1',
      name: 'reviewer',
      description: 'Reviews changes',
      ownerTenantId: 'user:user_1',
      createdAt: 1,
      canManage: true,
      versions: [version]
    })),
    deleteVersion: vi.fn(async () => true),
    deletePackage: vi.fn(async () => true),
    consumeRateLimit: vi.fn(async () => true),
    consumeAnonymousRateLimit: vi.fn(async () => true)
  }
}

let app: FastifyInstance | undefined

afterEach(async () => {
  await app?.close()
  app = undefined
})

async function createTestServer(
  skillService = service(),
  remoteInstallEnabled = false,
  overrides: NodeJS.ProcessEnv = {},
  logs?: string[]
) {
  app = logs
    ? Fastify({
        logger: {
          level: 'info',
          stream: { write: (message) => logs.push(message) }
        }
      })
    : Fastify({ logger: false })
  await registerSkillPackageRoutes(
    app,
    loadConfig({
      ORCA_LOG_LEVEL: 'silent',
      ORCA_SHARE_BASE_URL: 'https://share.test',
      ORCA_SKILL_PACKAGE_MAX_COMPRESSED_BYTES: '1000',
      ORCA_SKILL_PACKAGE_UPLOAD_ENABLED: 'true',
      ORCA_SKILL_PACKAGE_DOWNLOAD_ENABLED: 'true',
      ORCA_SKILL_REMOTE_INSTALL_ENABLED: String(remoteInstallEnabled),
      ...overrides
    }),
    skillService,
    verifier()
  )
  return { app, skillService }
}

describe('skill package routes', () => {
  it('serves an unlisted metadata-free Orca handoff only on the share host', async () => {
    const logs: string[] = []
    const { app, skillService } = await createTestServer(service(), false, {}, logs)
    const response = await app.inject({
      method: 'GET',
      url: '/skills/share/share_1',
      headers: { host: 'share.test' }
    })

    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.headers['referrer-policy']).toBe('no-referrer')
    expect(response.headers['content-security-policy']).toContain("default-src 'none'")
    expect(response.body).toContain('orca://skills/share/share_1')
    expect(response.body).not.toContain(version.name)
    expect(skillService.resolveShare).not.toHaveBeenCalled()
    expect(logs.join('')).not.toContain('share_1')

    const apiHost = await app.inject({
      method: 'GET',
      url: '/skills/share/share_1',
      headers: { host: 'cloud-api.test' }
    })
    expect(apiHost.statusCode).toBe(404)
  })

  it('rejects malformed share landing identifiers without resolving them', async () => {
    const { app, skillService } = await createTestServer()
    const response = await app.inject({
      method: 'GET',
      url: '/skills/share/%3Cscript%3E',
      headers: { host: 'share.test' }
    })

    expect(response.statusCode).toBe(404)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(skillService.resolveShare).not.toHaveBeenCalled()
  })

  it('requires authentication before creating an upload', async () => {
    const { app } = await createTestServer()
    const response = await app.inject({
      method: 'POST',
      url: '/v1/skill-packages/uploads',
      payload: { expectedArchiveSha256: 'b'.repeat(64), expectedCompressedBytes: 123 }
    })
    expect(response.statusCode).toBe(401)
  })

  it('keeps share revocation authenticated', async () => {
    const { app, skillService } = await createTestServer()
    const response = await app.inject({
      method: 'DELETE',
      url: '/v1/skill-shares/share_1'
    })
    expect(response.statusCode).toBe(401)
    expect(skillService.revokeShare).not.toHaveBeenCalled()
  })

  it('keeps the owner link inventory authenticated and private', async () => {
    const { app, skillService } = await createTestServer()
    const anonymous = await app.inject({ method: 'GET', url: '/v1/skill-shares' })
    expect(anonymous.statusCode).toBe(401)
    expect(skillService.listOwnedShares).not.toHaveBeenCalled()

    const response = await app.inject({
      method: 'GET',
      url: '/v1/skill-shares',
      headers: { authorization: 'Bearer valid' }
    })
    expect(response.statusCode).toBe(200)
    expect(response.headers['cache-control']).toBe('no-store')
    expect(response.json()).toEqual({
      shares: [
        {
          id: 'share_1',
          url: 'https://share.test/skills/share/share_1',
          packageId: 'pkg_1',
          name: 'reviewer',
          description: 'Reviews changes',
          createdAt: new Date(1).toISOString()
        }
      ]
    })
  })

  it('returns a bounded retry response when the distributed skill limit is exhausted', async () => {
    const { app, skillService } = await createTestServer()
    vi.mocked(skillService.consumeAnonymousRateLimit).mockResolvedValueOnce(false)
    const response = await app.inject({
      method: 'GET',
      url: '/v1/skill-shares/share_1',
      headers: { 'x-forwarded-for': '203.0.113.8' }
    })
    expect(response.statusCode).toBe(429)
    expect(response.headers['retry-after']).toBe('60')
    expect(response.json()).toEqual({ code: 'skill_rate_limit_exceeded' })
    expect(skillService.resolveShare).not.toHaveBeenCalled()
  })

  it('validates upload identities and returns a bounded direct-upload policy', async () => {
    const { app, skillService } = await createTestServer()
    const invalid = await app.inject({
      method: 'POST',
      url: '/v1/skill-packages/uploads',
      headers: { authorization: 'Bearer valid' },
      payload: { expectedArchiveSha256: 'bad', expectedCompressedBytes: 1001 }
    })
    expect(invalid.statusCode).toBe(400)
    expect(skillService.createUpload).not.toHaveBeenCalled()

    const response = await app.inject({
      method: 'POST',
      url: '/v1/skill-packages/uploads',
      headers: { authorization: 'Bearer valid', 'idempotency-key': 'request_1' },
      payload: { expectedArchiveSha256: 'b'.repeat(64), expectedCompressedBytes: 123 }
    })
    expect(response.statusCode).toBe(201)
    expect(response.json().upload.policy.url).toBe('https://storage.test')
    expect(skillService.createUpload).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'request_1' })
    )
  })

  it('does not expose storage identity when finalizing a version', async () => {
    const { app } = await createTestServer()
    const response = await app.inject({
      method: 'POST',
      url: '/v1/skill-packages/uploads/upload_1/finalize',
      headers: { authorization: 'Bearer valid' },
      payload: { releaseNotes: 'Initial version' }
    })
    expect(response.statusCode).toBe(201)
    expect(response.json().version).not.toHaveProperty('objectKey')
    expect(response.json().version).not.toHaveProperty('generation')
  })

  it('creates durable share URLs and short-lived download grants', async () => {
    const { app, skillService } = await createTestServer()
    const created = await app.inject({
      method: 'POST',
      url: '/v1/skill-packages/pkg_1/shares',
      headers: { authorization: 'Bearer valid', 'idempotency-key': 'request_2' },
      payload: {}
    })
    expect(created.statusCode).toBe(201)
    expect(created.json().share.url).toBe('https://share.test/skills/share/share_1')
    expect(skillService.createShare).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: 'request_2' })
    )

    const resolved = await app.inject({
      method: 'GET',
      url: '/v1/skill-shares/share_1'
    })
    expect(resolved.json().share.version).not.toHaveProperty('publisher')

    const granted = await app.inject({
      method: 'POST',
      url: '/v1/skill-shares/share_1/download-grants'
    })
    expect(granted.statusCode).toBe(200)
    expect(resolved.headers['cache-control']).toBe('no-store')
    expect(granted.headers['cache-control']).toBe('no-store')
    expect(granted.json().grant.url).toBe('https://storage.test/download')
    expect(granted.json().version).not.toHaveProperty('objectKey')

    const rollbackGrant = await app.inject({
      method: 'POST',
      url: '/v1/skill-shares/share_1/download-grants',
      payload: { versionId: 'ver_older' }
    })
    expect(rollbackGrant.statusCode).toBe(200)
    expect(skillService.resolveShare).toHaveBeenLastCalledWith('share_1', 'ver_older')
  })

  it('does not authenticate bearer-link resolution or download', async () => {
    const { app } = await createTestServer()
    const resolved = await app.inject({
      method: 'GET',
      url: '/v1/skill-shares/share_1',
      headers: { authorization: 'Bearer invalid' }
    })
    const downloaded = await app.inject({
      method: 'POST',
      url: '/v1/skill-shares/share_1/download-grants',
      headers: { authorization: 'Bearer invalid' }
    })
    expect(resolved.statusCode).toBe(200)
    expect(downloaded.statusCode).toBe(200)
  })

  it('logs bearer routes without recording the secret share ID', async () => {
    const privateShareId = 'share_private_bearer_7X'
    const failingService = service()
    vi.mocked(failingService.resolveShare).mockRejectedValue(
      new SkillPackageApiError(503, 'skill_share_unavailable', 'Try again soon.')
    )
    const logs: string[] = []
    const { app } = await createTestServer(failingService, false, {}, logs)

    const response = await app.inject({
      method: 'GET',
      url: `/v1/skill-shares/${privateShareId}`
    })

    expect(response.statusCode).toBe(503)
    expect(logs.join('')).not.toContain(privateShareId)
    expect(logs.map((line) => JSON.parse(line))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          event: 'orca_skill_api_error',
          route: '/v1/skill-shares/:shareId',
          method: 'GET',
          statusCode: 503,
          errorCategory: 'skill_share_unavailable'
        }),
        expect.objectContaining({
          event: 'orca_skill_api_request',
          route: '/v1/skill-shares/:shareId',
          method: 'GET',
          statusCode: 503
        })
      ])
    )
  })

  it('returns the same not-found response for unavailable bearer shares', async () => {
    const unavailable = service()
    vi.mocked(unavailable.resolveShare).mockResolvedValue(null)
    const { app } = await createTestServer(unavailable)
    const preview = await app.inject({ method: 'GET', url: '/v1/skill-shares/missing' })
    const download = await app.inject({
      method: 'POST',
      url: '/v1/skill-shares/missing/download-grants'
    })
    expect(preview.statusCode).toBe(404)
    expect(download.statusCode).toBe(404)
    expect(preview.json()).toEqual({ code: 'skill_share_not_found' })
    expect(download.json()).toEqual({ code: 'skill_share_not_found' })
  })

  it('independently disables remote install grants without blocking local grants', async () => {
    const { app, skillService } = await createTestServer()
    const remote = await app.inject({
      method: 'POST',
      url: '/v1/skill-shares/share_1/download-grants',
      payload: { installTarget: 'remote' }
    })

    expect(remote.statusCode).toBe(503)
    expect(remote.json()).toEqual({ code: 'skill_remote_install_disabled' })
    expect(skillService.createDownloadGrant).not.toHaveBeenCalled()

    const local = await app.inject({
      method: 'POST',
      url: '/v1/skill-shares/share_1/download-grants',
      payload: { installTarget: 'local' }
    })
    expect(local.statusCode).toBe(200)
  })

  it('independently disables upload and download grants', async () => {
    const uploadService = service()
    const uploadServer = await createTestServer(uploadService, false, {
      ORCA_SKILL_PACKAGE_UPLOAD_ENABLED: 'false'
    })
    const upload = await uploadServer.app.inject({
      method: 'POST',
      url: '/v1/skill-packages/uploads',
      headers: { authorization: 'Bearer valid' },
      payload: { expectedArchiveSha256: 'b'.repeat(64), expectedCompressedBytes: 123 }
    })
    expect(upload.statusCode).toBe(503)
    expect(upload.json()).toEqual({ code: 'skill_upload_disabled' })
    expect(uploadService.createUpload).not.toHaveBeenCalled()

    await uploadServer.app.close()
    app = undefined
    const downloadService = service()
    const downloadServer = await createTestServer(downloadService, false, {
      ORCA_SKILL_PACKAGE_DOWNLOAD_ENABLED: 'false'
    })
    const download = await downloadServer.app.inject({
      method: 'POST',
      url: '/v1/skill-shares/share_1/download-grants'
    })
    expect(download.statusCode).toBe(503)
    expect(download.json()).toEqual({ code: 'skill_download_disabled' })
    expect(downloadService.resolveShare).not.toHaveBeenCalled()
  })

  it('keeps unlisted-link preview available when operation switches are disabled', async () => {
    const { app, skillService } = await createTestServer(service(), false, {
      ORCA_SKILL_PACKAGE_UPLOAD_ENABLED: 'false',
      ORCA_SKILL_PACKAGE_DOWNLOAD_ENABLED: 'false',
      ORCA_SKILL_REMOTE_INSTALL_ENABLED: 'false'
    })

    const preview = await app.inject({ method: 'GET', url: '/v1/skill-shares/share_1' })

    expect(preview.statusCode).toBe(200)
    expect(preview.headers['cache-control']).toBe('no-store')
    expect(preview.json().share.id).toBe('share_1')
    expect(skillService.resolveShare).toHaveBeenCalledWith('share_1')
    expect(skillService.createDownloadGrant).not.toHaveBeenCalled()
  })

  it('rejects malformed share IDs before repository access', async () => {
    const { app, skillService } = await createTestServer()
    const response = await app.inject({
      method: 'GET',
      url: '/v1/skill-shares/%2e%2e%2fprivate'
    })
    expect(response.statusCode).toBe(404)
    expect(skillService.resolveShare).not.toHaveBeenCalled()
  })

  it('returns version history without storage or tenant internals', async () => {
    const { app } = await createTestServer()
    const response = await app.inject({
      method: 'GET',
      url: '/v1/skill-packages/pkg_1',
      headers: { authorization: 'Bearer valid' }
    })
    expect(response.statusCode).toBe(200)
    expect(response.json().package).toMatchObject({
      id: 'pkg_1',
      canManage: true,
      versions: [{ versionId: 'ver_1', releaseNotes: 'Initial version' }]
    })
    expect(response.body).not.toContain('packages/private')
    expect(response.body).not.toContain('user:user_1')
  })

  it('serializes package management metadata only for managers', async () => {
    const managedDetails = {
      packageId: 'pkg_1',
      name: 'reviewer',
      description: 'Reviews changes',
      ownerTenantId: 'user:user_1',
      createdAt: 1,
      canManage: true,
      versions: [version],
      management: {
        userIds: ['legacy_user'],
        shareWithOrganization: false,
        shares: [
          {
            id: 'share_1',
            pinnedVersionId: 'ver_1',
            createdAt: 2,
            expiresAt: 3
          }
        ]
      }
    }
    const managerService = service()
    vi.mocked(managerService.getPackageDetails).mockResolvedValue(managedDetails)
    const { app } = await createTestServer(managerService)
    const response = await app.inject({
      method: 'GET',
      url: '/v1/skill-packages/pkg_1',
      headers: { authorization: 'Bearer valid' }
    })

    expect(response.json().package.management).toEqual({
      shares: [
        {
          id: 'share_1',
          url: 'https://share.test/skills/share/share_1',
          pinnedVersionId: 'ver_1',
          createdAt: new Date(2).toISOString(),
          expiresAt: new Date(3).toISOString()
        }
      ]
    })

    await app.close()
    const readerService = service()
    vi.mocked(readerService.getPackageDetails).mockResolvedValue({
      ...managedDetails,
      canManage: false
    })
    const readerServer = await createTestServer(readerService)
    const readerResponse = await readerServer.app.inject({
      method: 'GET',
      url: '/v1/skill-packages/pkg_1',
      headers: { authorization: 'Bearer valid' }
    })
    expect(readerResponse.json().package).not.toHaveProperty('management')
  })

  it('grants an authorized immutable package version without requiring a share URL', async () => {
    const { app, skillService } = await createTestServer()
    const response = await app.inject({
      method: 'POST',
      url: '/v1/skill-packages/pkg_1/versions/ver_1/download-grants',
      headers: { authorization: 'Bearer valid' }
    })
    expect(response.statusCode).toBe(200)
    expect(response.json().version.versionId).toBe('ver_1')
    expect(skillService.resolvePackageVersion).toHaveBeenCalledWith(
      'pkg_1',
      'ver_1',
      expect.objectContaining({ userId: 'user_1' })
    )
  })

  it('does not expose legacy audience editing and deletes versions or packages', async () => {
    const { app, skillService } = await createTestServer()
    const access = await app.inject({
      method: 'PUT',
      url: '/v1/skill-packages/pkg_1/access',
      headers: { authorization: 'Bearer valid' },
      payload: { userIds: ['legacy'], shareWithOrganization: false }
    })
    expect(access.statusCode).toBe(404)

    const versionDeletion = await app.inject({
      method: 'DELETE',
      url: '/v1/skill-packages/pkg_1/versions/ver_1',
      headers: { authorization: 'Bearer valid' }
    })
    expect(versionDeletion.statusCode).toBe(204)

    const packageDeletion = await app.inject({
      method: 'DELETE',
      url: '/v1/skill-packages/pkg_1',
      headers: { authorization: 'Bearer valid' }
    })
    expect(packageDeletion.statusCode).toBe(204)
  })

  it('rejects legacy audience fields on bearer shares', async () => {
    const { app, skillService } = await createTestServer()
    for (const userId of ['', 'subject\nforged', 'x'.repeat(256)]) {
      const response = await app.inject({
        method: 'POST',
        url: '/v1/skill-packages/pkg_1/shares',
        headers: { authorization: 'Bearer valid' },
        payload: { userIds: [userId] }
      })
      expect(response.statusCode).toBe(400)
    }
    expect(skillService.createShare).not.toHaveBeenCalled()
  })
})
