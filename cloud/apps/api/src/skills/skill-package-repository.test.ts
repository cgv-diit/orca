import { newDb } from 'pg-mem'
import { describe, expect, it } from 'vitest'
import type pg from 'pg'
import { SKILL_DATABASE_MIGRATIONS } from './skill-database-schema.js'
import {
  SkillPackageRepository,
  type SkillPrincipal
} from './skill-package-repository.js'

const owner: SkillPrincipal = { userId: 'owner', tenantId: 'user:owner' }
const reader: SkillPrincipal = { userId: 'reader', tenantId: 'user:reader' }
const stranger: SkillPrincipal = {
  userId: 'stranger',
  tenantId: 'user:stranger'
}
const archiveSha256 = 'b'.repeat(64)
const packageDigest = 'a'.repeat(64)
const manifest = {
  schemaVersion: 1 as const,
  packageId: 'package_1',
  versionId: 'version_1',
  name: 'reviewer',
  description: 'Reviews changes',
  createdAt: '2026-08-11T00:00:00.000Z',
  files: [
    {
      path: 'SKILL.md',
      size: 1,
      executable: false,
      classification: 'text' as const,
      sha256: 'c'.repeat(64),
      identitySha256: 'c'.repeat(64)
    }
  ],
  packageDigest
}

async function repositoryFixture() {
  const memory = newDb({ autoCreateForeignKeyIndices: true })
  const adapter = memory.adapters.createPg()
  const pool = new adapter.Pool() as unknown as pg.Pool
  for (const migration of SKILL_DATABASE_MIGRATIONS) {
    await pool.query(migration.sql)
  }
  const repository = new SkillPackageRepository(pool)
  const upload = {
    id: 'upload_1',
    ownerTenantId: owner.tenantId,
    ownerUserId: owner.userId,
    quarantineKey: 'uploads/upload_1/package.tar.gz',
    expectedArchiveSha256: archiveSha256,
    expectedCompressedBytes: 100,
    expiresAt: Date.now() + 60_000
  }
  await repository.createUpload(upload)
  await repository.claimUpload(upload.id, owner)
  const publication = {
    upload,
    principal: owner,
    manifest,
    objectKey: `packages/v1/sha256/${archiveSha256}/package.tar.gz`,
    archiveSha256,
    compressedBytes: 100,
    extractedBytes: 1
  }
  await repository.reservePublication(publication)
  await repository.recordPublicationCopy({
    uploadId: upload.id,
    objectKey: publication.objectKey,
    generation: '1'
  })
  await repository.publishVersion({
    ...publication,
    generation: '1',
    releaseNotes: 'Initial'
  })
  return { repository, pool }
}

async function publishRevision(
  repository: SkillPackageRepository,
  versionId: string,
  archiveIdentity: string
) {
  const archiveDigest = archiveIdentity.repeat(64)
  const revisionManifest = {
    ...manifest,
    versionId,
    packageDigest: archiveDigest,
    files: manifest.files.map((file) => ({
      ...file,
      sha256: archiveDigest,
      identitySha256: archiveDigest
    }))
  }
  const upload = {
    id: `upload_${versionId}`,
    ownerTenantId: owner.tenantId,
    ownerUserId: owner.userId,
    quarantineKey: `uploads/upload_${versionId}/package.tar.gz`,
    expectedArchiveSha256: archiveDigest,
    expectedCompressedBytes: 101,
    expiresAt: Date.now() + 60_000
  }
  await repository.createUpload(upload)
  await repository.claimUpload(upload.id, owner)
  const publication = {
    upload,
    principal: owner,
    manifest: revisionManifest,
    objectKey: `packages/v1/sha256/${archiveDigest}/package.tar.gz`,
    archiveSha256: archiveDigest,
    compressedBytes: 101,
    extractedBytes: 1
  }
  await repository.reservePublication(publication)
  await repository.recordPublicationCopy({
    uploadId: upload.id,
    objectKey: publication.objectKey,
    generation: '2'
  })
  return repository.publishVersion({
    ...publication,
    generation: '2',
    releaseNotes: `Revision ${versionId}`
  })
}

describe('SkillPackageRepository', () => {
  it('atomically bounds subject operations per PostgreSQL time window', async () => {
    const { repository, pool } = await repositoryFixture()
    try {
      const input = {
        subjectHash: 'subject',
        operation: 'download',
        maximum: 2,
        windowMs: 60_000,
        now: 120_000
      }
      await expect(repository.consumeRateLimit(input)).resolves.toBe(true)
      await expect(repository.consumeRateLimit(input)).resolves.toBe(true)
      await expect(repository.consumeRateLimit(input)).resolves.toBe(false)
      await expect(
        repository.consumeRateLimit({ ...input, now: 180_000 })
      ).resolves.toBe(true)
      await expect(
        repository.consumeRateLimit({ ...input, now: 300_000 })
      ).resolves.toBe(true)
      const counters = await pool.query(
        'SELECT window_started_at FROM skill_rate_limit_counters'
      )
      expect(counters.rows).toEqual([{ window_started_at: 300_000 }])
    } finally {
      await pool.end()
    }
  })

  it('reuses matching upload and share identities but rejects key reuse with different input', async () => {
    const { repository, pool } = await repositoryFixture()
    try {
      const retryUpload = {
        id: 'upload_retry',
        ownerTenantId: owner.tenantId,
        ownerUserId: owner.userId,
        quarantineKey: 'uploads/upload_retry/package.tar.gz',
        expectedArchiveSha256: 'd'.repeat(64),
        expectedCompressedBytes: 200,
        expiresAt: Date.now() + 60_000
      }
      const firstUpload = await repository.createUpload(retryUpload)
      await expect(repository.createUpload(retryUpload)).resolves.toEqual(
        firstUpload
      )
      await expect(
        repository.createUpload({
          ...retryUpload,
          expectedCompressedBytes: 201
        })
      ).rejects.toThrow('skill_idempotency_key_reused')

      const shareInput = {
        shareId: 'share_retry',
        packageId: manifest.packageId,
        principal: owner
      }
      await expect(repository.createShare(shareInput)).resolves.toBe(
        'share_retry'
      )
      await expect(repository.createShare(shareInput)).resolves.toBe(
        'share_retry'
      )
      await expect(
        repository.createShare({
          ...shareInput,
          expiresAt: Date.now() + 60_000
        })
      ).rejects.toThrow('skill_idempotency_key_reused')
    } finally {
      await pool.end()
    }
  })

  it('lists only active shares managed by the current tenant', async () => {
    const { repository, pool } = await repositoryFixture()
    try {
      await repository.createShare({
        shareId: 'share_owned',
        packageId: manifest.packageId,
        principal: owner
      })
      await expect(repository.listOwnedShares(owner)).resolves.toEqual([
        expect.objectContaining({
          id: 'share_owned',
          packageId: manifest.packageId,
          name: manifest.name
        })
      ])

      await repository.revokeShare('share_owned', owner)
      await expect(repository.listOwnedShares(owner)).resolves.toEqual([])
    } finally {
      await pool.end()
    }
  })

  it('keeps identical archive identities isolated between tenants', async () => {
    const { repository, pool } = await repositoryFixture()
    const other = { userId: 'other-owner', tenantId: 'user:other-owner' }
    const otherUpload = {
      id: 'upload_other_tenant',
      ownerTenantId: other.tenantId,
      ownerUserId: other.userId,
      quarantineKey: 'uploads/upload_other_tenant/package.tar.gz',
      expectedArchiveSha256: archiveSha256,
      expectedCompressedBytes: 100,
      expiresAt: Date.now() + 60_000
    }
    try {
      await repository.createUpload(otherUpload)
      await repository.claimUpload(otherUpload.id, other)
      const publication = {
        upload: otherUpload,
        principal: other,
        manifest: {
          ...manifest,
          packageId: 'package_2',
          versionId: 'version_2'
        },
        objectKey: `packages/other/${archiveSha256}/package.tar.gz`,
        archiveSha256,
        compressedBytes: 100,
        extractedBytes: 1
      }
      await repository.reservePublication(publication)
      await repository.recordPublicationCopy({
        uploadId: otherUpload.id,
        objectKey: publication.objectKey,
        generation: '2'
      })
      await repository.publishVersion({
        ...publication,
        generation: '2',
        releaseNotes: 'Other tenant'
      })

      const result = await pool.query(
        `SELECT owner_tenant_id, gcs_object_key FROM skill_package_objects
         WHERE archive_sha256 = $1 ORDER BY owner_tenant_id`,
        [archiveSha256]
      )
      expect(result.rows).toEqual([
        {
          owner_tenant_id: other.tenantId,
          gcs_object_key: `packages/other/${archiveSha256}/package.tar.gz`
        },
        {
          owner_tenant_id: owner.tenantId,
          gcs_object_key: `packages/v1/sha256/${archiveSha256}/package.tar.gz`
        }
      ])
    } finally {
      await pool.end()
    }
  })

  it('atomically repoints every matching reference after generation recovery', async () => {
    const { repository, pool } = await repositoryFixture()
    try {
      const reference = await repository.readRecoveryReference(
        manifest.packageId,
        manifest.versionId
      )
      expect(reference).toMatchObject({
        generation: '1',
        archiveSha256,
        packageDigest
      })
      if (!reference) throw new Error('missing recovery reference')

      await expect(
        repository.replaceRecoveredGeneration({
          reference,
          restoredGeneration: '9'
        })
      ).resolves.toBe('updated')
      await expect(
        repository.replaceRecoveredGeneration({
          reference,
          restoredGeneration: '9'
        })
      ).resolves.toBe('already-updated')

      const object = await pool.query(
        `SELECT gcs_generation FROM skill_package_objects
         WHERE owner_tenant_id = $1 AND archive_sha256 = $2`,
        [owner.tenantId, archiveSha256]
      )
      const version = await pool.query(
        'SELECT gcs_generation FROM skill_package_versions WHERE id = $1',
        [manifest.versionId]
      )
      const upload = await pool.query(
        'SELECT gcs_generation FROM skill_package_uploads WHERE id = $1',
        ['upload_1']
      )
      expect(object.rows).toEqual([{ gcs_generation: '9' }])
      expect(version.rows).toEqual([{ gcs_generation: '9' }])
      expect(upload.rows).toEqual([{ gcs_generation: '9' }])
      await expect(
        repository.readRecoveryReference(manifest.packageId, manifest.versionId)
      ).resolves.toMatchObject({ generation: '9' })
    } finally {
      await pool.end()
    }
  })

  it('serializes tenant upload admission and enforces pending and stored-byte quotas', async () => {
    const { repository, pool } = await repositoryFixture()
    const quota = {
      maximumPendingUploadsPerUser: 1,
      maximumStoredBytesPerTenant: 1_000
    }
    const pending = {
      id: 'upload_quota_1',
      ownerTenantId: owner.tenantId,
      ownerUserId: owner.userId,
      quarantineKey: 'uploads/upload_quota_1/package.tar.gz',
      expectedArchiveSha256: 'e'.repeat(64),
      expectedCompressedBytes: 10,
      expiresAt: Date.now() + 60_000
    }
    try {
      await repository.createUpload(pending, quota)
      await expect(
        repository.createUpload(
          {
            ...pending,
            id: 'upload_quota_2',
            quarantineKey: 'uploads/upload_quota_2/package.tar.gz',
            expectedArchiveSha256: 'f'.repeat(64)
          },
          quota
        )
      ).rejects.toThrow('skill_upload_concurrency_quota_exceeded')
      await repository.claimUpload(pending.id, owner)
      const publication = {
        upload: pending,
        principal: owner,
        manifest: {
          ...manifest,
          packageId: 'package_quota_intent',
          versionId: 'version_quota_intent',
          packageDigest: 'e'.repeat(64),
          files: manifest.files.map((file) => ({
            ...file,
            sha256: 'e'.repeat(64),
            identitySha256: 'e'.repeat(64)
          }))
        },
        objectKey: `packages/v1/sha256/${'e'.repeat(64)}/package.tar.gz`,
        archiveSha256: 'e'.repeat(64),
        compressedBytes: 10,
        extractedBytes: 1
      }
      await expect(
        repository.reservePublication({
          ...publication,
          maximumStoredBytesPerTenant: 109
        })
      ).rejects.toThrow('skill_package_storage_quota_exceeded')
      await repository.reservePublication({
        ...publication,
        maximumStoredBytesPerTenant: 110
      })
      await expect(
        repository.createUpload(
          {
            ...pending,
            id: 'upload_quota_storage',
            quarantineKey: 'uploads/upload_quota_storage/package.tar.gz',
            expectedArchiveSha256: '1'.repeat(64),
            expectedCompressedBytes: 1
          },
          {
            maximumPendingUploadsPerUser: 10,
            maximumStoredBytesPerTenant: 110
          }
        )
      ).rejects.toThrow('skill_package_storage_quota_exceeded')
    } finally {
      await pool.end()
    }
  })

  it('resolves bearer shares without a principal and enforces revocation', async () => {
    const { repository, pool } = await repositoryFixture()
    try {
      const shareId = await repository.createShare({
        packageId: manifest.packageId,
        pinnedVersionId: manifest.versionId,
        principal: owner
      })
      await expect(repository.resolveShare(shareId)).resolves.toMatchObject({
        versionId: manifest.versionId,
        packageDigest,
        publisherUserId: owner.userId
      })
      await expect(repository.revokeShare(shareId, owner)).resolves.toBe(true)
      await expect(repository.resolveShare(shareId)).resolves.toBeNull()
    } finally {
      await pool.end()
    }
  })

  it('does not apply legacy package access to bearer share resolution', async () => {
    const { repository, pool } = await repositoryFixture()
    const manager = { ...owner, orgId: 'org_1' }
    try {
      const shareId = await repository.createShare({
        packageId: manifest.packageId,
        principal: manager
      })
      await repository.replaceAccess({
        packageId: manifest.packageId,
        userIds: [],
        shareWithOrganization: false,
        principal: manager
      })
      await expect(repository.resolveShare(shareId)).resolves.toMatchObject({
        versionId: manifest.versionId
      })
    } finally {
      await pool.end()
    }
  })

  it('resolves latest updates, pinned rollback versions, and deletion fallback', async () => {
    const { repository, pool } = await repositoryFixture()
    try {
      await publishRevision(repository, 'version_2', 'd')
      await pool.query(
        `UPDATE skill_package_versions
         SET created_at = CASE WHEN id = $1 THEN 1 ELSE 2 END
         WHERE package_id = $2`,
        [manifest.versionId, manifest.packageId]
      )
      const latestShare = await repository.createShare({
        packageId: manifest.packageId,
        principal: owner
      })
      const pinnedShare = await repository.createShare({
        packageId: manifest.packageId,
        pinnedVersionId: manifest.versionId,
        principal: owner
      })

      await expect(repository.resolveShare(latestShare)).resolves.toMatchObject(
        {
          versionId: 'version_2'
        }
      )
      await expect(repository.resolveShare(pinnedShare)).resolves.toMatchObject(
        {
          versionId: manifest.versionId
        }
      )
      await expect(
        repository.resolveShare(latestShare, manifest.versionId)
      ).resolves.toMatchObject({ versionId: manifest.versionId })
      await expect(
        repository.resolveShare(pinnedShare, 'version_2')
      ).resolves.toBeNull()

      await expect(
        repository.deleteVersion({
          packageId: manifest.packageId,
          versionId: 'version_2',
          principal: owner
        })
      ).resolves.toHaveLength(1)
      await expect(repository.resolveShare(latestShare)).resolves.toMatchObject(
        {
          versionId: manifest.versionId
        }
      )
    } finally {
      await pool.end()
    }
  })

  it('blocks referenced version deletion then returns only unreferenced objects', async () => {
    const { repository, pool } = await repositoryFixture()
    try {
      const shareId = await repository.createShare({
        packageId: manifest.packageId,
        pinnedVersionId: manifest.versionId,
        principal: owner
      })
      await expect(
        repository.deleteVersion({
          packageId: manifest.packageId,
          versionId: manifest.versionId,
          principal: owner
        })
      ).rejects.toThrow('skill_package_version_has_active_share')
      await repository.revokeShare(shareId, owner)
      await expect(
        repository.deleteVersion({
          packageId: manifest.packageId,
          versionId: manifest.versionId,
          principal: owner
        })
      ).resolves.toEqual([
        expect.objectContaining({ archiveSha256, generation: '1' })
      ])
      await expect(repository.listPendingObjectDeletions()).resolves.toEqual([
        expect.objectContaining({ archiveSha256, generation: '1' })
      ])
      const deletedObject = {
        ownerTenantId: owner.tenantId,
        archiveSha256,
        objectKey: `packages/v1/sha256/${archiveSha256}/package.tar.gz`,
        generation: '1'
      }
      await expect(repository.claimObjectDeletion(deletedObject)).resolves.toBe(true)
      await repository.markObjectDeleted(deletedObject)
      await expect(repository.listPendingObjectDeletions()).resolves.toEqual([])
    } finally {
      await pool.end()
    }
  })

  it('rejects publication intents beneath a permanently deleted package ID', async () => {
    const { repository, pool } = await repositoryFixture()
    const upload = {
      id: 'upload_deleted_package',
      ownerTenantId: owner.tenantId,
      ownerUserId: owner.userId,
      quarantineKey: 'uploads/upload_deleted_package/package.tar.gz',
      expectedArchiveSha256: 'f'.repeat(64),
      expectedCompressedBytes: 20,
      expiresAt: Date.now() + 60_000
    }
    try {
      await repository.deletePackage({ packageId: manifest.packageId, principal: owner })
      await repository.createUpload(upload)
      await repository.claimUpload(upload.id, owner)

      await expect(
        repository.reservePublication({
          upload,
          principal: owner,
          manifest: { ...manifest, versionId: 'version_after_delete' },
          objectKey: `packages/v1/sha256/${'f'.repeat(64)}/package.tar.gz`,
          archiveSha256: 'f'.repeat(64),
          compressedBytes: 20,
          extractedBytes: 1
        })
      ).rejects.toThrow('skill_package_not_found')
    } finally {
      await pool.end()
    }
  })

  it('takes the tenant quota lock before package and object publication locks', async () => {
    const { repository, pool } = await repositoryFixture()
    const upload = {
      id: 'upload_lock_order',
      ownerTenantId: owner.tenantId,
      ownerUserId: owner.userId,
      quarantineKey: 'uploads/upload_lock_order/package.tar.gz',
      expectedArchiveSha256: '8'.repeat(64),
      expectedCompressedBytes: 20,
      expiresAt: Date.now() + 60_000
    }
    const queries: string[] = []
    try {
      await repository.createUpload(upload)
      await repository.claimUpload(upload.id, owner)
      const client = await pool.connect()
      const recordingPool = {
        connect: async () => ({
          query: async (query: string, values?: unknown[]) => {
            queries.push(query.replaceAll(/\s+/g, ' ').trim())
            return client.query(query, values)
          },
          release: () => client.release()
        })
      } as unknown as pg.Pool
      const recordingRepository = new SkillPackageRepository(recordingPool)
      await recordingRepository.reservePublication({
        upload,
        principal: owner,
        manifest: { ...manifest, versionId: 'version_lock_order' },
        objectKey: `packages/v1/sha256/${'8'.repeat(64)}/package.tar.gz`,
        archiveSha256: '8'.repeat(64),
        compressedBytes: 20,
        extractedBytes: 1,
        maximumStoredBytesPerTenant: 1_000
      })

      const tenantLock = queries.findIndex((query) =>
        query.startsWith('SELECT tenant_id FROM skill_tenant_quota_locks')
      )
      const packageLock = queries.findIndex((query) =>
        query.startsWith('SELECT owner_tenant_id, owner_user_id, deleted_at FROM skill_packages')
      )
      const objectLock = queries.findIndex((query) =>
        query.startsWith('SELECT package_digest, gcs_object_key, gcs_generation')
      )
      expect(tenantLock).toBeGreaterThan(-1)
      expect(packageLock).toBeGreaterThan(tenantLock)
      expect(objectLock).toBeGreaterThan(packageLock)
    } finally {
      await pool.end()
    }
  })

  it('keeps abandoned copies quota-visible and repairs them into deletion work', async () => {
    const { repository, pool } = await repositoryFixture()
    const digest = '9'.repeat(64)
    const upload = {
      id: 'upload_abandoned_copy',
      ownerTenantId: owner.tenantId,
      ownerUserId: owner.userId,
      quarantineKey: 'uploads/upload_abandoned_copy/package.tar.gz',
      expectedArchiveSha256: digest,
      expectedCompressedBytes: 25,
      expiresAt: Date.now() + 60_000
    }
    const objectKey = `packages/v1/sha256/${digest}/package.tar.gz`
    try {
      await repository.createUpload(upload)
      await repository.claimUpload(upload.id, owner)
      await repository.reservePublication({
        upload,
        principal: owner,
        manifest: {
          ...manifest,
          packageId: 'package_abandoned',
          versionId: 'version_abandoned'
        },
        objectKey,
        archiveSha256: digest,
        compressedBytes: 25,
        extractedBytes: 2
      })
      await repository.markUploadFailed(upload.id, 'database_unavailable')

      const repairs = await repository.listPublicationRepairs()
      expect(repairs).toEqual([
        expect.objectContaining({ uploadId: upload.id, compressedBytes: 25 })
      ])
      await repository.finishPublicationRepair({
        intent: repairs[0]!,
        published: { objectKey, generation: '7' }
      })

      const repaired = await pool.query(
        `SELECT gcs_generation, deletion_pending_at FROM skill_package_objects
         WHERE owner_tenant_id = $1 AND archive_sha256 = $2`,
        [owner.tenantId, digest]
      )
      expect(repaired.rows[0]?.gcs_generation).toBe('7')
      expect(repaired.rows[0]?.deletion_pending_at).not.toBeNull()
      await expect(repository.listPublicationRepairs()).resolves.toEqual([])
      await expect(repository.listPendingObjectDeletions()).resolves.toEqual([
        expect.objectContaining({ archiveSha256: digest, generation: '7' })
      ])
    } finally {
      await pool.end()
    }
  })

  it('serializes publication intents against immutable object deletion', async () => {
    const { repository, pool } = await repositoryFixture()
    const upload = {
      id: 'upload_racing_publication',
      ownerTenantId: owner.tenantId,
      ownerUserId: owner.userId,
      quarantineKey: 'uploads/upload_racing_publication/package.tar.gz',
      expectedArchiveSha256: archiveSha256,
      expectedCompressedBytes: 100,
      expiresAt: Date.now() + 60_000
    }
    const publication = {
      upload,
      principal: owner,
      manifest: { ...manifest, versionId: 'version_racing_publication' },
      objectKey: `packages/v1/sha256/${archiveSha256}/package.tar.gz`,
      archiveSha256,
      compressedBytes: 100,
      extractedBytes: 1
    }
    try {
      await repository.createUpload(upload)
      await repository.claimUpload(upload.id, owner)
      await repository.reservePublication(publication)

      await expect(
        repository.deleteVersion({
          packageId: manifest.packageId,
          versionId: manifest.versionId,
          principal: owner
        })
      ).resolves.toEqual([])
      await expect(repository.listPendingObjectDeletions()).resolves.toEqual([])
    } finally {
      await pool.end()
    }
  })

  it('rejects a publication reservation after object deletion is leased', async () => {
    const { repository, pool } = await repositoryFixture()
    const upload = {
      id: 'upload_after_deletion_lease',
      ownerTenantId: owner.tenantId,
      ownerUserId: owner.userId,
      quarantineKey: 'uploads/upload_after_deletion_lease/package.tar.gz',
      expectedArchiveSha256: archiveSha256,
      expectedCompressedBytes: 100,
      expiresAt: Date.now() + 60_000
    }
    try {
      const candidates = await repository.deleteVersion({
        packageId: manifest.packageId,
        versionId: manifest.versionId,
        principal: owner
      })
      expect(candidates).toHaveLength(1)
      await expect(repository.claimObjectDeletion(candidates![0]!)).resolves.toBe(true)
      await repository.createUpload(upload)
      await repository.claimUpload(upload.id, owner)

      await expect(
        repository.reservePublication({
          upload,
          principal: owner,
          manifest: { ...manifest, versionId: 'version_after_deletion_lease' },
          objectKey: `packages/v1/sha256/${archiveSha256}/package.tar.gz`,
          archiveSha256,
          compressedBytes: 100,
          extractedBytes: 1
        })
      ).rejects.toThrow('skill_package_object_deleting')
      await repository.releaseUploadClaim(upload.id)
      await expect(repository.claimUpload(upload.id, owner)).resolves.toMatchObject({
        kind: 'pending'
      })
    } finally {
      await pool.end()
    }
  })

  it('settles timed-out uploads atomically based on publication intent state', async () => {
    const memory = newDb({ autoCreateForeignKeyIndices: true })
    const adapter = memory.adapters.createPg()
    const pool = new adapter.Pool() as unknown as pg.Pool
    for (const migration of SKILL_DATABASE_MIGRATIONS) {
      await pool.query(migration.sql)
    }
    const repository = new SkillPackageRepository(pool)
    const retryable = {
      id: 'upload_timeout_retryable',
      ownerTenantId: owner.tenantId,
      ownerUserId: owner.userId,
      quarantineKey: 'uploads/upload_timeout_retryable/package.tar.gz',
      expectedArchiveSha256: 'd'.repeat(64),
      expectedCompressedBytes: 25,
      expiresAt: Date.now() + 60_000
    }
    const repairable = {
      ...retryable,
      id: 'upload_timeout_repairable',
      quarantineKey: 'uploads/upload_timeout_repairable/package.tar.gz',
      expectedArchiveSha256: 'e'.repeat(64)
    }
    try {
      await repository.createUpload(retryable)
      await repository.claimUpload(retryable.id, owner)
      await repository.settleTimedOutUpload(retryable.id)

      await expect(repository.claimUpload(retryable.id, owner)).resolves.toMatchObject({
        kind: 'pending'
      })

      await repository.createUpload(repairable)
      await repository.claimUpload(repairable.id, owner)
      await repository.reservePublication({
        upload: repairable,
        principal: owner,
        manifest: {
          ...manifest,
          packageId: 'package_timeout_repairable',
          versionId: 'version_timeout_repairable',
          packageDigest: 'f'.repeat(64)
        },
        objectKey: `packages/v1/sha256/${repairable.expectedArchiveSha256}/package.tar.gz`,
        archiveSha256: repairable.expectedArchiveSha256,
        compressedBytes: repairable.expectedCompressedBytes,
        extractedBytes: 1
      })
      await repository.settleTimedOutUpload(repairable.id)

      await expect(repository.claimUpload(repairable.id, owner)).resolves.toBeNull()
      await expect(repository.listPublicationRepairs()).resolves.toEqual([
        expect.objectContaining({ uploadId: repairable.id })
      ])
      const state = await pool.query(
        `SELECT finalization_state, failure_category
         FROM skill_package_uploads WHERE id = $1`,
        [repairable.id]
      )
      expect(state.rows[0]).toEqual({
        finalization_state: 'failed',
        failure_category: 'skill_finalize_timeout'
      })
    } finally {
      await pool.end()
    }
  })

  it('does not start a publication transaction after its aggregate deadline', async () => {
    const memory = newDb({ autoCreateForeignKeyIndices: true })
    const adapter = memory.adapters.createPg()
    const pool = new adapter.Pool() as unknown as pg.Pool
    for (const migration of SKILL_DATABASE_MIGRATIONS) {
      await pool.query(migration.sql)
    }
    const repository = new SkillPackageRepository(pool)
    const upload = {
      id: 'upload_expired_deadline',
      ownerTenantId: owner.tenantId,
      ownerUserId: owner.userId,
      quarantineKey: 'uploads/upload_expired_deadline/package.tar.gz',
      expectedArchiveSha256: '9'.repeat(64),
      expectedCompressedBytes: 25,
      expiresAt: Date.now() + 60_000
    }
    try {
      await repository.createUpload(upload)
      await repository.claimUpload(upload.id, owner)

      await expect(
        repository.reservePublication({
          upload,
          principal: owner,
          manifest: {
            ...manifest,
            packageId: 'package_expired_deadline',
            versionId: 'version_expired_deadline'
          },
          objectKey: `packages/v1/sha256/${upload.expectedArchiveSha256}/package.tar.gz`,
          archiveSha256: upload.expectedArchiveSha256,
          compressedBytes: upload.expectedCompressedBytes,
          extractedBytes: 1,
          deadlineAt: Date.now() - 1
        })
      ).rejects.toThrow('skill_finalize_timeout')
      const intents = await pool.query(
        'SELECT upload_id FROM skill_package_publication_intents WHERE upload_id = $1',
        [upload.id]
      )
      expect(intents.rows).toEqual([])
    } finally {
      await pool.end()
    }
  })

  it('returns package history only to package managers', async () => {
    const { repository, pool } = await repositoryFixture()
    try {
      await expect(
        repository.getPackageDetails(manifest.packageId, stranger)
      ).resolves.toBeNull()
      await expect(
        repository.getPackageDetails(manifest.packageId, owner)
      ).resolves.toMatchObject({
        packageId: manifest.packageId,
        canManage: true,
        versions: [{ releaseNotes: 'Initial' }]
      })
      await expect(
        repository.getPackageDetails(manifest.packageId, reader)
      ).resolves.toBeNull()
    } finally {
      await pool.end()
    }
  })

  it('returns current access and active shares only to package managers', async () => {
    const { repository, pool } = await repositoryFixture()
    const manager = { ...owner, orgId: 'org_1' }
    try {
      await repository.replaceAccess({
        packageId: manifest.packageId,
        userIds: [reader.userId],
        shareWithOrganization: true,
        principal: manager
      })
      const activeShare = await repository.createShare({
        packageId: manifest.packageId,
        pinnedVersionId: manifest.versionId,
        principal: manager
      })
      const revokedShare = await repository.createShare({
        packageId: manifest.packageId,
        principal: manager
      })
      await repository.revokeShare(revokedShare, manager)
      await repository.createShare({
        packageId: manifest.packageId,
        expiresAt: Date.now() - 1,
        principal: manager
      })

      await expect(
        repository.getPackageDetails(manifest.packageId, manager)
      ).resolves.toMatchObject({
        canManage: true,
        management: {
          userIds: [reader.userId],
          shareWithOrganization: true,
          shares: [{ id: activeShare, pinnedVersionId: manifest.versionId }]
        }
      })
      const readerDetails = await repository.getPackageDetails(
        manifest.packageId,
        reader
      )
      expect(readerDetails).toBeNull()
    } finally {
      await pool.end()
    }
  })

  it('returns every active share when a package has more than one hundred links', async () => {
    const { repository, pool } = await repositoryFixture()
    try {
      const shareIds: string[] = []
      for (let index = 0; index < 101; index += 1) {
        shareIds.push(
          await repository.createShare({
            packageId: manifest.packageId,
            principal: owner
          })
        )
      }

      const owned = await repository.listOwnedShares(owner)
      const details = await repository.getPackageDetails(manifest.packageId, owner)

      expect(owned).toHaveLength(101)
      expect(new Set(owned.map((share) => share.id))).toEqual(new Set(shareIds))
      expect(details?.management?.shares).toHaveLength(101)
      expect(new Set(details?.management?.shares.map((share) => share.id))).toEqual(
        new Set(shareIds)
      )
    } finally {
      await pool.end()
    }
  })

  it('caps active tenant shares without blocking an idempotent retry at the cap', async () => {
    const { repository, pool } = await repositoryFixture()
    const shareIds = Array.from({ length: 1_000 }, (_, index) => `share_cap_${index}`)
    const packageParameter = shareIds.length + 1
    const ownerParameter = packageParameter + 1
    const createdParameter = ownerParameter + 1
    try {
      await pool.query(
        `INSERT INTO skill_share_records (
           id, package_id, pinned_version_id, created_by, created_at, expires_at
         ) VALUES ${shareIds
           .map(
             (_, index) =>
               `($${index + 1}, $${packageParameter}, NULL, $${ownerParameter}, $${createdParameter}, NULL)`
           )
           .join(', ')}`,
        [...shareIds, manifest.packageId, owner.userId, Date.now()]
      )

      await expect(
        repository.createShare({
          shareId: shareIds[0],
          packageId: manifest.packageId,
          principal: owner
        })
      ).resolves.toBe(shareIds[0])
      await expect(
        repository.createShare({ packageId: manifest.packageId, principal: owner })
      ).rejects.toThrow('skill_share_count_quota_exceeded')
    } finally {
      await pool.end()
    }
  })

  it('prunes revoked and expired share history in bounded batches', async () => {
    const { repository, pool } = await repositoryFixture()
    const deleteBefore = Date.now() - 1_000
    try {
      await pool.query(
        `INSERT INTO skill_share_records (
           id, package_id, pinned_version_id, created_by, created_at, expires_at, revoked_at
         ) VALUES
           ('share_old_revoked', $1, NULL, $2, $3, NULL, $4),
           ('share_old_expired', $1, NULL, $2, $3, $4, NULL),
           ('share_recent_revoked', $1, NULL, $2, $3, NULL, $5),
           ('share_active', $1, NULL, $2, $3, NULL, NULL)`,
        [manifest.packageId, owner.userId, Date.now(), deleteBefore - 1, Date.now()]
      )

      await expect(
        repository.pruneShareHistory({ deleteBefore, limit: 1 })
      ).resolves.toBe(1)
      await expect(
        repository.pruneShareHistory({ deleteBefore, limit: 1 })
      ).resolves.toBe(1)
      await expect(
        repository.pruneShareHistory({ deleteBefore, limit: 1 })
      ).resolves.toBe(0)
      const remaining = await pool.query(
        'SELECT id FROM skill_share_records ORDER BY id'
      )
      expect(remaining.rows).toEqual([
        { id: 'share_active' },
        { id: 'share_recent_revoked' }
      ])
    } finally {
      await pool.end()
    }
  })

  it('never reactivates a revoked share ID after history pruning', async () => {
    const { repository, pool } = await repositoryFixture()
    const shareId = 'share_permanently_revoked'
    const deleteBefore = Date.now() - 1_000
    try {
      await repository.createShare({
        shareId,
        packageId: manifest.packageId,
        principal: owner
      })
      await repository.revokeShare(shareId, owner)
      await pool.query(
        'UPDATE skill_share_records SET revoked_at = $2 WHERE id = $1',
        [shareId, deleteBefore - 1]
      )
      await pool.query(
        'UPDATE skill_share_tombstones SET revoked_at = $2 WHERE id = $1',
        [shareId, deleteBefore - 1]
      )

      await expect(
        repository.pruneShareHistory({ deleteBefore, limit: 10 })
      ).resolves.toBe(1)
      await expect(
        repository.createShare({
          shareId,
          packageId: manifest.packageId,
          principal: owner
        })
      ).rejects.toThrow('skill_share_revoked')
      const tombstone = await pool.query(
        'SELECT revoked_at FROM skill_share_tombstones WHERE id = $1',
        [shareId]
      )
      expect(Number(tombstone.rows[0]?.revoked_at)).toBe(deleteBefore - 1)
      await expect(repository.resolveShare(shareId)).resolves.toBeNull()
    } finally {
      await pool.end()
    }
  })

  it('never reactivates an expired share ID after history pruning', async () => {
    const { repository, pool } = await repositoryFixture()
    const shareId = 'share_permanently_expired'
    const deleteBefore = Date.now() - 1_000
    try {
      await repository.createShare({
        shareId,
        packageId: manifest.packageId,
        expiresAt: deleteBefore - 1,
        principal: owner
      })

      await expect(
        repository.pruneShareHistory({ deleteBefore, limit: 10 })
      ).resolves.toBe(1)
      await expect(
        repository.createShare({
          shareId,
          packageId: manifest.packageId,
          principal: owner
        })
      ).rejects.toThrow('skill_share_revoked')
      const tombstone = await pool.query(
        'SELECT revoked_at FROM skill_share_tombstones WHERE id = $1',
        [shareId]
      )
      expect(Number(tombstone.rows[0]?.revoked_at)).toBe(deleteBefore - 1)
      await expect(repository.resolveShare(shareId)).resolves.toBeNull()
    } finally {
      await pool.end()
    }
  })

  it('prunes bounded upload history while preserving publication intents', async () => {
    const { repository, pool } = await repositoryFixture()
    const deleteBefore = Date.now() - 1_000
    const expired = {
      id: 'upload_expired_history',
      ownerTenantId: owner.tenantId,
      ownerUserId: owner.userId,
      quarantineKey: 'uploads/upload_expired_history/package.tar.gz',
      expectedArchiveSha256: 'd'.repeat(64),
      expectedCompressedBytes: 10,
      expiresAt: deleteBefore - 1
    }
    const protectedUpload = {
      ...expired,
      id: 'upload_protected_history',
      quarantineKey: 'uploads/upload_protected_history/package.tar.gz',
      expectedArchiveSha256: 'e'.repeat(64),
      expiresAt: Date.now() + 60_000
    }
    try {
      await repository.createUpload(expired)
      await repository.createUpload(protectedUpload)
      await repository.claimUpload(protectedUpload.id, owner)
      const protectedManifest = {
        ...manifest,
        versionId: 'version_protected_history',
        packageDigest: 'f'.repeat(64),
        files: manifest.files.map((file) => ({
          ...file,
          sha256: 'f'.repeat(64),
          identitySha256: 'f'.repeat(64)
        }))
      }
      await repository.reservePublication({
        upload: protectedUpload,
        principal: owner,
        manifest: protectedManifest,
        objectKey: `packages/v1/sha256/${protectedUpload.expectedArchiveSha256}/package.tar.gz`,
        archiveSha256: protectedUpload.expectedArchiveSha256,
        compressedBytes: protectedUpload.expectedCompressedBytes,
        extractedBytes: 1
      })
      await repository.markUploadFailed(protectedUpload.id, 'test_failure')
      await pool.query('UPDATE skill_package_uploads SET expires_at = $1 WHERE id = $2', [
        deleteBefore - 1,
        protectedUpload.id
      ])
      await pool.query(
        `UPDATE skill_package_uploads SET completed_at = $1
         WHERE id = $2`,
        [deleteBefore - 1, 'upload_1']
      )

      await expect(
        repository.pruneUploadHistory({ deleteBefore, limit: 1 })
      ).resolves.toBe(1)
      await expect(
        repository.pruneUploadHistory({ deleteBefore, limit: 1 })
      ).resolves.toBe(1)
      await expect(
        repository.pruneUploadHistory({ deleteBefore, limit: 1 })
      ).resolves.toBe(0)
      const remaining = await pool.query(
        'SELECT id FROM skill_package_uploads ORDER BY id'
      )
      expect(remaining.rows).toEqual([{ id: protectedUpload.id }])
    } finally {
      await pool.end()
    }
  })
})
