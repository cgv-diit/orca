import { createHash } from 'node:crypto'
import { Readable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { loadConfig } from '../config.js'
import {
  SKILL_PACKAGE_CONTENT_TYPE,
  type SkillPackageObjectStore
} from './skill-package-object-store.js'
import type {
  PendingSkillUpload,
  PublishedSkillVersion,
  SkillPackageRepository
} from './skill-package-repository.js'
import { SkillPackageService } from './skill-package-service.js'

afterEach(() => vi.useRealTimers())

describe('SkillPackageService object reconciliation', () => {
  it('marks only successfully deleted immutable objects and leaves failures retryable', async () => {
    const objects = [
      {
        ownerTenantId: 'org:one',
        archiveSha256: 'a'.repeat(64),
        objectKey: 'packages/a',
        generation: '1'
      },
      {
        ownerTenantId: 'org:two',
        archiveSha256: 'b'.repeat(64),
        objectKey: 'packages/b',
        generation: '2'
      }
    ]
    const repository = {
      listPublicationRepairs: vi.fn(async () => []),
      listPendingObjectDeletions: vi.fn(async () => objects),
      claimObjectDeletion: vi.fn(async () => true),
      releaseObjectDeletion: vi.fn(async () => undefined),
      markObjectDeleted: vi.fn(async () => undefined),
      pruneUploadHistory: vi.fn(async () => 0),
      pruneShareHistory: vi.fn(async () => 0)
    }
    const store = {
      deletePublishedObject: vi.fn(async (object: (typeof objects)[number]) => {
        if (object.archiveSha256.startsWith('b')) {
          throw new Error('generation changed')
        }
      })
    }
    const service = new SkillPackageService(
      loadConfig(),
      repository as unknown as SkillPackageRepository,
      store as unknown as SkillPackageObjectStore
    )

    await expect(service.reconcilePendingObjectDeletions()).resolves.toBe(1)
    expect(repository.markObjectDeleted).toHaveBeenCalledTimes(1)
    expect(repository.markObjectDeleted).toHaveBeenCalledWith(objects[0])
  })

  it('coalesces concurrent orphan-reconciliation passes', async () => {
    let releaseRead: (() => void) | undefined
    const readStarted = new Promise<void>((resolve) => {
      releaseRead = resolve
    })
    const repository = {
      listPublicationRepairs: vi.fn(async () => []),
      listPendingObjectDeletions: vi.fn(async () => {
        await readStarted
        return []
      }),
      claimObjectDeletion: vi.fn(async () => true),
      releaseObjectDeletion: vi.fn(async () => undefined),
      markObjectDeleted: vi.fn(async () => undefined),
      pruneUploadHistory: vi.fn(async () => 0),
      pruneShareHistory: vi.fn(async () => 0)
    }
    const service = new SkillPackageService(
      loadConfig(),
      repository as unknown as SkillPackageRepository,
      {} as SkillPackageObjectStore
    )

    const first = service.reconcilePendingObjectDeletions()
    const second = service.reconcilePendingObjectDeletions()
    releaseRead?.()

    await expect(Promise.all([first, second])).resolves.toEqual([0, 0])
    expect(repository.listPendingObjectDeletions).toHaveBeenCalledOnce()
  })

  it('adopts an abandoned copied object into durable deletion work', async () => {
    const intent = {
      uploadId: 'upload_1',
      ownerTenantId: 'user:owner',
      ownerUserId: 'owner',
      packageId: 'package_1',
      versionId: 'version_1',
      packageDigest: 'b'.repeat(64),
      archiveSha256: 'a'.repeat(64),
      objectKey: 'packages/v1/package.tar.gz',
      compressedBytes: 100,
      extractedBytes: 200,
      createdAt: Date.now() - 16 * 60_000
    }
    const published = { objectKey: intent.objectKey, generation: '8' }
    const repository = {
      listPublicationRepairs: vi.fn(async () => [intent]),
      finishPublicationRepair: vi.fn(async () => undefined),
      listPendingObjectDeletions: vi.fn(async () => []),
      pruneUploadHistory: vi.fn(async () => 0),
      pruneShareHistory: vi.fn(async () => 0)
    }
    const store = {
      readPublishedObject: vi.fn(async () => published)
    }
    const service = new SkillPackageService(
      loadConfig(),
      repository as unknown as SkillPackageRepository,
      store as unknown as SkillPackageObjectStore
    )

    await expect(service.reconcilePendingObjectDeletions()).resolves.toBe(1)
    expect(store.readPublishedObject).toHaveBeenCalledWith({
      objectKey: intent.objectKey,
      archiveSha256: intent.archiveSha256,
      packageDigest: intent.packageDigest,
      compressedBytes: intent.compressedBytes
    })
    expect(repository.finishPublicationRepair).toHaveBeenCalledWith({
      intent,
      published
    })
  })

  it('retains a recent intent while a timed-out immutable copy may still settle', async () => {
    const intent = {
      uploadId: 'upload_copying',
      ownerTenantId: 'user:owner',
      ownerUserId: 'owner',
      packageId: 'package_copying',
      versionId: 'version_copying',
      packageDigest: 'b'.repeat(64),
      archiveSha256: 'a'.repeat(64),
      objectKey: 'packages/v1/copying.tar.gz',
      compressedBytes: 100,
      extractedBytes: 200,
      createdAt: Date.now()
    }
    const repository = {
      listPublicationRepairs: vi.fn(async () => [intent]),
      finishPublicationRepair: vi.fn(async () => undefined),
      listPendingObjectDeletions: vi.fn(async () => []),
      pruneUploadHistory: vi.fn(async () => 0),
      pruneShareHistory: vi.fn(async () => 0)
    }
    const store = { readPublishedObject: vi.fn(async () => null) }
    const service = new SkillPackageService(
      loadConfig(),
      repository as unknown as SkillPackageRepository,
      store as unknown as SkillPackageObjectStore
    )

    await expect(service.reconcilePendingObjectDeletions()).resolves.toBe(0)
    expect(repository.finishPublicationRepair).not.toHaveBeenCalled()
  })

  it('prunes one bounded batch of retained upload history during reconciliation', async () => {
    const now = Date.UTC(2026, 7, 12)
    const repository = {
      listPublicationRepairs: vi.fn(async () => []),
      listPendingObjectDeletions: vi.fn(async () => []),
      pruneUploadHistory: vi.fn(async () => 2),
      pruneShareHistory: vi.fn(async () => 3)
    }
    const service = new SkillPackageService(
      loadConfig(),
      repository as unknown as SkillPackageRepository,
      {} as SkillPackageObjectStore,
      { now: () => now }
    )

    await expect(service.reconcilePendingObjectDeletions(25)).resolves.toBe(5)
    expect(repository.pruneUploadHistory).toHaveBeenCalledWith({
      deleteBefore: now - 30 * 24 * 60 * 60_000,
      limit: 25
    })
    expect(repository.pruneShareHistory).toHaveBeenCalledWith({
      deleteBefore: now - 30 * 24 * 60 * 60_000,
      limit: 25
    })
  })
})

describe('SkillPackageService grant lifetime', () => {
  it('blocks resolution after revocation while an issued URL keeps its five-minute bound', async () => {
    let revoked = false
    const version = {
      name: 'reviewer',
      versionId: 'version_1',
      objectKey: 'packages/private/package.tar.gz',
      generation: '7'
    } as PublishedSkillVersion
    const repository = {
      resolveShare: vi.fn(async () => (revoked ? null : version)),
      revokeShare: vi.fn(async () => {
        revoked = true
        return true
      })
    }
    let signedExpiry: Date | undefined
    const store = {
      createDownloadGrant: vi.fn(
        async (input: Parameters<SkillPackageObjectStore['createDownloadGrant']>[0]) => {
          signedExpiry = input.expiresAt
          return 'https://storage.test/already-issued'
        }
      )
    }
    const service = new SkillPackageService(
      loadConfig(),
      repository as unknown as SkillPackageRepository,
      store as unknown as SkillPackageObjectStore
    )
    const principal = { userId: 'reader', tenantId: 'user:reader' }
    const issuedAt = Date.now()
    const resolved = await service.resolveShare('share_1')
    if (!resolved) throw new Error('share fixture did not resolve')
    const grant = await service.createDownloadGrant(resolved)

    await service.revokeShare('share_1', principal)

    await expect(service.resolveShare('share_1')).resolves.toBeNull()
    expect(grant.url).toBe('https://storage.test/already-issued')
    expect(signedExpiry?.getTime()).toBeGreaterThanOrEqual(issuedAt + 300_000)
    expect(signedExpiry?.getTime()).toBeLessThanOrEqual(Date.now() + 300_000)
  })
})

describe('SkillPackageService anonymous rate limiting', () => {
  it('hashes requester addresses before persistence', async () => {
    const repository = {
      consumeRateLimit: vi.fn(async (_input: { subjectHash: string }) => true)
    }
    const service = new SkillPackageService(
      loadConfig(),
      repository as unknown as SkillPackageRepository,
      {} as SkillPackageObjectStore
    )

    await service.consumeAnonymousRateLimit('203.0.113.9', 'resolve', 120, 60_000)

    const input = vi.mocked(repository.consumeRateLimit).mock.calls[0]?.[0]
    expect(input?.subjectHash).toMatch(/^[a-f0-9]{64}$/)
    expect(JSON.stringify(input)).not.toContain('203.0.113.9')
  })
})

describe('SkillPackageService finalization validation', () => {
  function pendingUpload(): PendingSkillUpload {
    return {
      id: 'upload_timeout',
      ownerTenantId: 'user:owner',
      ownerUserId: 'owner',
      quarantineKey: 'uploads/upload_timeout/package.tar.gz',
      expectedArchiveSha256: 'a'.repeat(64),
      expectedCompressedBytes: 10,
      expiresAt: Date.now() + 60_000
    }
  }

  it('releases its lane and retryable claim when upload metadata never settles', async () => {
    vi.useFakeTimers()
    const upload = pendingUpload()
    const repository = {
      claimUpload: vi
        .fn()
        .mockResolvedValueOnce({ kind: 'pending' as const, upload })
        .mockResolvedValueOnce(null),
      settleTimedOutUpload: vi.fn(async () => undefined)
    }
    const store = {
      readUploadObject: vi.fn(async () => await new Promise<never>(() => undefined))
    }
    const service = new SkillPackageService(
      loadConfig({ ORCA_SKILL_PACKAGE_FINALIZE_CONCURRENCY: '1' }),
      repository as unknown as SkillPackageRepository,
      store as unknown as SkillPackageObjectStore,
      { finalizationTimeoutMs: 25 }
    )
    const input = {
      uploadId: upload.id,
      principal: { userId: upload.ownerUserId, tenantId: upload.ownerTenantId },
      releaseNotes: ''
    }
    const timedOut = expect(service.finalizeUpload(input)).rejects.toMatchObject({
      code: 'skill_finalize_timeout',
      statusCode: 503
    })

    await vi.advanceTimersByTimeAsync(25)
    await timedOut
    await expect(service.finalizeUpload(input)).rejects.toMatchObject({ statusCode: 404 })
    expect(repository.settleTimedOutUpload).toHaveBeenCalledWith(upload.id)
  })

  it('destroys a never-settling archive stream and releases its lane', async () => {
    vi.useFakeTimers()
    const upload = pendingUpload()
    const source = new Readable({ read() {} })
    const repository = {
      claimUpload: vi
        .fn()
        .mockResolvedValueOnce({ kind: 'pending' as const, upload })
        .mockResolvedValueOnce(null),
      settleTimedOutUpload: vi.fn(async () => undefined)
    }
    const store = {
      readUploadObject: vi.fn(async () => ({
        objectKey: upload.quarantineKey,
        generation: '1',
        compressedBytes: upload.expectedCompressedBytes,
        contentType: SKILL_PACKAGE_CONTENT_TYPE,
        uploadId: upload.id,
        archiveSha256: upload.expectedArchiveSha256
      })),
      createUploadReadStream: vi.fn(() => source)
    }
    const service = new SkillPackageService(
      loadConfig({ ORCA_SKILL_PACKAGE_FINALIZE_CONCURRENCY: '1' }),
      repository as unknown as SkillPackageRepository,
      store as unknown as SkillPackageObjectStore,
      { finalizationTimeoutMs: 25 }
    )
    const input = {
      uploadId: upload.id,
      principal: { userId: upload.ownerUserId, tenantId: upload.ownerTenantId },
      releaseNotes: ''
    }
    const timedOut = expect(service.finalizeUpload(input)).rejects.toMatchObject({
      code: 'skill_finalize_timeout'
    })

    await vi.advanceTimersByTimeAsync(25)
    await timedOut
    expect(source.destroyed).toBe(true)
    await expect(service.finalizeUpload(input)).rejects.toMatchObject({ statusCode: 404 })
  })

  it('releases its lane while retaining the intent for a timed-out copy', async () => {
    vi.useFakeTimers()
    const upload = pendingUpload()
    let finishCopy: ((value: { objectKey: string; generation: string }) => void) | undefined
    const copy = new Promise<{ objectKey: string; generation: string }>((resolve) => {
      finishCopy = resolve
    })
    const repository = {
      claimUpload: vi
        .fn()
        .mockResolvedValueOnce({ kind: 'pending' as const, upload })
        .mockResolvedValueOnce(null),
      reservePublication: vi.fn(async () => undefined),
      settleTimedOutUpload: vi.fn(async () => undefined)
    }
    const objectKey = `packages/v1/sha256/${upload.expectedArchiveSha256}/package.tar.gz`
    const store = {
      readUploadObject: vi.fn(async () => ({
        objectKey: upload.quarantineKey,
        generation: '1',
        compressedBytes: upload.expectedCompressedBytes,
        contentType: SKILL_PACKAGE_CONTENT_TYPE,
        uploadId: upload.id,
        archiveSha256: upload.expectedArchiveSha256
      })),
      createUploadReadStream: vi.fn(() => Readable.from(Buffer.alloc(0))),
      publicationObjectKey: vi.fn(() => objectKey),
      publishUpload: vi.fn(() => copy)
    }
    const service = new SkillPackageService(
      loadConfig({ ORCA_SKILL_PACKAGE_FINALIZE_CONCURRENCY: '1' }),
      repository as unknown as SkillPackageRepository,
      store as unknown as SkillPackageObjectStore,
      {
        finalizationTimeoutMs: 25,
        validatePackage: vi.fn(async () => ({
          manifest: {
            schemaVersion: 1 as const,
            packageId: 'package_timeout',
            versionId: 'version_timeout',
            name: 'timeout-skill',
            description: '',
            createdAt: '2026-08-12T00:00:00.000Z',
            files: [],
            packageDigest: 'b'.repeat(64)
          },
          archiveSha256: upload.expectedArchiveSha256,
          compressedBytes: upload.expectedCompressedBytes,
          extractedBytes: 1
        }))
      }
    )
    const input = {
      uploadId: upload.id,
      principal: { userId: upload.ownerUserId, tenantId: upload.ownerTenantId },
      releaseNotes: ''
    }
    const timedOut = expect(service.finalizeUpload(input)).rejects.toMatchObject({
      code: 'skill_finalize_timeout'
    })

    await vi.advanceTimersByTimeAsync(25)
    await timedOut
    expect(repository.settleTimedOutUpload).toHaveBeenCalledWith(upload.id)
    await expect(service.finalizeUpload(input)).rejects.toMatchObject({
      statusCode: 404
    })

    finishCopy?.({ objectKey, generation: '2' })
  })

  it('marks a claimed upload failed when streamed archive validation rejects it', async () => {
    const archive = Buffer.from('not a gzip archive')
    const archiveSha256 = createHash('sha256').update(archive).digest('hex')
    const upload: PendingSkillUpload = {
      id: 'upload_1',
      ownerTenantId: 'user:owner',
      ownerUserId: 'owner',
      quarantineKey: 'uploads/upload_1/package.tar.gz',
      expectedArchiveSha256: archiveSha256,
      expectedCompressedBytes: archive.length,
      expiresAt: Date.now() + 60_000
    }
    const repository = {
      claimUpload: vi.fn(async () => ({ kind: 'pending' as const, upload })),
      markUploadFailed: vi.fn(async () => undefined)
    }
    const store = {
      readUploadObject: vi.fn(async () => ({
        objectKey: upload.quarantineKey,
        generation: '1',
        compressedBytes: archive.length,
        contentType: SKILL_PACKAGE_CONTENT_TYPE,
        uploadId: upload.id,
        archiveSha256
      })),
      createUploadReadStream: vi.fn(() => Readable.from(archive))
    }
    const service = new SkillPackageService(
      loadConfig(),
      repository as unknown as SkillPackageRepository,
      store as unknown as SkillPackageObjectStore
    )

    await expect(
      service.finalizeUpload({
        uploadId: upload.id,
        principal: { userId: upload.ownerUserId, tenantId: upload.ownerTenantId },
        releaseNotes: ''
      })
    ).rejects.toThrow()
    expect(repository.markUploadFailed).toHaveBeenCalledWith(
      upload.id,
      'skill_package_archive_invalid'
    )
  })
})

describe('SkillPackageService idempotent identities', () => {
  it('derives stable tenant-scoped upload and share IDs from a retry key', async () => {
    const uploadIds: string[] = []
    const shareIds: string[] = []
    const repository = {
      createUpload: vi.fn(async (input: PendingSkillUpload) => {
        uploadIds.push(input.id)
        return input
      }),
      createShare: vi.fn(async (input: Parameters<SkillPackageRepository['createShare']>[0]) => {
        if (!input.shareId) throw new Error('missing deterministic share id')
        shareIds.push(input.shareId)
        return input.shareId
      })
    }
    const store = {
      createUploadPolicy: vi.fn(
        async (input: Parameters<SkillPackageObjectStore['createUploadPolicy']>[0]) => ({
          url: 'https://storage.test',
          fields: {},
          objectKey: `uploads/${input.uploadId}/package.tar.gz`,
          expiresAt: input.expiresAt.toISOString()
        })
      )
    }
    const service = new SkillPackageService(
      loadConfig(),
      repository as unknown as SkillPackageRepository,
      store as unknown as SkillPackageObjectStore
    )
    const principal = { userId: 'user_1', tenantId: 'org:org_1', orgId: 'org_1' }
    const upload = {
      principal,
      expectedArchiveSha256: 'a'.repeat(64),
      expectedCompressedBytes: 10,
      idempotencyKey: 'request_1'
    }
    await service.createUpload(upload)
    await service.createUpload(upload)
    const share = {
      packageId: 'package_1',
      userIds: ['user_2'],
      shareWithOrganization: false,
      principal,
      idempotencyKey: 'request_2'
    }
    await service.createShare(share)
    await service.createShare(share)

    expect(new Set(uploadIds).size).toBe(1)
    expect(new Set(shareIds).size).toBe(1)
    expect(uploadIds[0]).toMatch(/^upl_[a-f0-9]{48}$/)
    expect(shareIds[0]).toMatch(/^shr_[a-f0-9]{48}$/)
    expect(store.createUploadPolicy).toHaveBeenCalledWith(
      expect.objectContaining({ compressedBytes: upload.expectedCompressedBytes })
    )
  })
})
