import { randomUUID } from 'node:crypto'
import type pg from 'pg'
import {
  cloudSkillManifestDigest,
  cloudSkillManifestName,
  type CloudSkillManifest
} from './skill-package-validation.js'

const MAX_ACTIVE_SHARES_PER_TENANT = 1_000

async function queryBeforeDeadline(
  client: pg.PoolClient,
  deadlineAt: number | undefined,
  text: string,
  values?: unknown[]
): Promise<pg.QueryResult> {
  if (deadlineAt !== undefined) {
    const remaining = deadlineAt - Date.now()
    if (remaining <= 0) throw new Error('skill_finalize_timeout')
    await client.query(`SET LOCAL statement_timeout = ${Math.max(1, remaining)}`)
  }
  return client.query(text, values as never[] | undefined)
}

export type SkillPrincipal = {
  userId: string
  tenantId: string
  orgId?: string
}

export type PendingSkillUpload = {
  id: string
  ownerTenantId: string
  ownerUserId: string
  quarantineKey: string
  expectedArchiveSha256: string
  expectedCompressedBytes: number
  expiresAt: number
}

export type SkillUploadClaim =
  | { kind: 'pending'; upload: PendingSkillUpload }
  | { kind: 'complete'; version: PublishedSkillVersion }
  | { kind: 'busy' }

export type PublishedSkillVersion = {
  packageId: string
  versionId: string
  name: string
  description: string
  packageDigest: string
  archiveSha256: string
  objectKey: string
  generation: string
  compressedBytes: number
  createdAt: number
  releaseNotes: string
  manifest: CloudSkillManifest
  publisherUserId: string
  publisherOrganizationId?: string
}

export type ResolvedSkillShare = PublishedSkillVersion & {
  shareId: string
  ownerTenantId: string
}

export type OwnedSkillShare = {
  id: string
  packageId: string
  name: string
  description: string
  createdAt: number
  expiresAt?: number
}

export type SkillPackageDeletionObject = {
  ownerTenantId: string
  archiveSha256: string
  objectKey: string
  generation: string
}

export type SkillPackagePublicationIntent = {
  uploadId: string
  ownerTenantId: string
  ownerUserId: string
  packageId: string
  versionId: string
  packageDigest: string
  archiveSha256: string
  objectKey: string
  generation?: string
  compressedBytes: number
  extractedBytes: number
  createdAt: number
}

export type SkillPackageRecoveryReference = SkillPackageDeletionObject & {
  packageId: string
  versionId: string
  packageDigest: string
  compressedBytes: number
  name: string
}

export type SkillPackageDetails = {
  packageId: string
  name: string
  description: string
  ownerTenantId: string
  createdAt: number
  canManage: boolean
  versions: PublishedSkillVersion[]
  management?: {
    userIds: string[]
    shareWithOrganization: boolean
    shares: {
      id: string
      pinnedVersionId?: string
      createdAt: number
      expiresAt?: number
    }[]
  }
}

function uploadFromRow(row: Record<string, unknown>): PendingSkillUpload {
  return {
    id: String(row.id),
    ownerTenantId: String(row.owner_tenant_id),
    ownerUserId: String(row.owner_user_id),
    quarantineKey: String(row.quarantine_key),
    expectedArchiveSha256: String(row.expected_archive_sha256),
    expectedCompressedBytes: Number(row.expected_compressed_bytes),
    expiresAt: Number(row.expires_at)
  }
}

function versionFromRow(row: Record<string, unknown>): PublishedSkillVersion {
  const ownerTenantId = String(row.owner_tenant_id ?? '')
  return {
    packageId: String(row.package_id),
    versionId: String(row.version_id),
    name: String(row.name),
    description: String(row.description),
    packageDigest: String(row.package_digest),
    archiveSha256: String(row.archive_sha256),
    objectKey: String(row.gcs_object_key),
    generation: String(row.gcs_generation),
    compressedBytes: Number(row.compressed_bytes),
    createdAt: Number(row.created_at),
    releaseNotes: String(row.release_notes ?? ''),
    manifest: row.manifest_json as CloudSkillManifest,
    publisherUserId: String(row.publisher_user_id ?? row.created_by),
    ...(ownerTenantId.startsWith('org:')
      ? { publisherOrganizationId: ownerTenantId.slice('org:'.length) }
      : {})
  }
}

function publicationIntentFromRow(
  row: Record<string, unknown>
): SkillPackagePublicationIntent {
  return {
    uploadId: String(row.upload_id),
    ownerTenantId: String(row.owner_tenant_id),
    ownerUserId: String(row.owner_user_id),
    packageId: String(row.package_id),
    versionId: String(row.version_id),
    packageDigest: String(row.package_digest),
    archiveSha256: String(row.archive_sha256),
    objectKey: String(row.gcs_object_key),
    ...(row.gcs_generation ? { generation: String(row.gcs_generation) } : {}),
    compressedBytes: Number(row.compressed_bytes),
    extractedBytes: Number(row.extracted_bytes),
    createdAt: Number(row.created_at)
  }
}

export class SkillPackageRepository {
  constructor(private readonly pool: pg.Pool) {}

  async consumeRateLimit(input: {
    subjectHash: string
    operation: string
    maximum: number
    windowMs: number
    now?: number
  }): Promise<boolean> {
    const now = input.now ?? Date.now()
    const windowStartedAt = Math.floor(now / input.windowMs) * input.windowMs
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        'DELETE FROM skill_rate_limit_counters WHERE expires_at <= $1',
        [now]
      )
      await client.query(
        `INSERT INTO skill_rate_limit_counters (
           subject_hash, operation, window_started_at, request_count, expires_at
         ) VALUES ($1, $2, $3, 0, $4)
         ON CONFLICT (subject_hash, operation, window_started_at) DO NOTHING`,
        [
          input.subjectHash,
          input.operation,
          windowStartedAt,
          windowStartedAt + input.windowMs * 2
        ]
      )
      const current = await client.query(
        `SELECT request_count FROM skill_rate_limit_counters
         WHERE subject_hash = $1 AND operation = $2 AND window_started_at = $3
         FOR UPDATE`,
        [input.subjectHash, input.operation, windowStartedAt]
      )
      if (Number(current.rows[0]?.request_count) >= input.maximum) {
        await client.query('COMMIT')
        return false
      }
      await client.query(
        `UPDATE skill_rate_limit_counters SET request_count = request_count + 1
         WHERE subject_hash = $1 AND operation = $2 AND window_started_at = $3`,
        [input.subjectHash, input.operation, windowStartedAt]
      )
      await client.query('COMMIT')
      return true
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async createUpload(
    input: PendingSkillUpload,
    quota?: {
      maximumPendingUploadsPerUser: number
      maximumStoredBytesPerTenant: number
    }
  ): Promise<PendingSkillUpload> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      if (quota) {
        await client.query(
          `INSERT INTO skill_tenant_quota_locks (tenant_id, created_at)
           VALUES ($1, $2) ON CONFLICT (tenant_id) DO NOTHING`,
          [input.ownerTenantId, Date.now()]
        )
        await client.query(
          'SELECT tenant_id FROM skill_tenant_quota_locks WHERE tenant_id = $1 FOR UPDATE',
          [input.ownerTenantId]
        )
        const pending = await client.query(
          `SELECT COUNT(*) AS count FROM skill_package_uploads
           WHERE owner_tenant_id = $1 AND owner_user_id = $2
             AND finalization_state IN ('pending', 'finalizing') AND expires_at > $3
             AND id <> $4`,
          [input.ownerTenantId, input.ownerUserId, Date.now(), input.id]
        )
        const usage = await client.query(
          `SELECT
             (SELECT COALESCE(SUM(o.compressed_bytes), 0)
              FROM skill_package_objects o
              WHERE o.owner_tenant_id = $1 AND o.deleted_at IS NULL)
             +
             (SELECT COALESCE(SUM(i.compressed_bytes), 0)
              FROM (
                SELECT archive_sha256, MAX(compressed_bytes) AS compressed_bytes
                FROM skill_package_publication_intents
                WHERE owner_tenant_id = $1
                  AND archive_sha256 NOT IN (
                    SELECT archive_sha256 FROM skill_package_objects
                    WHERE owner_tenant_id = $1 AND deleted_at IS NULL
                  )
                GROUP BY archive_sha256
              ) i) AS stored_bytes`,
          [input.ownerTenantId]
        )
        const archiveReserved = await client.query(
          `SELECT 1 FROM skill_package_objects
           WHERE owner_tenant_id = $1 AND archive_sha256 = $2 AND deleted_at IS NULL
           UNION ALL
           SELECT 1 FROM skill_package_publication_intents
           WHERE owner_tenant_id = $1 AND archive_sha256 = $2
           LIMIT 1`,
          [input.ownerTenantId, input.expectedArchiveSha256]
        )
        if (
          Number(pending.rows[0]?.count) >= quota.maximumPendingUploadsPerUser
        ) {
          throw new Error('skill_upload_concurrency_quota_exceeded')
        }
        if (
          Number(usage.rows[0]?.stored_bytes) +
            (archiveReserved.rows[0] ? 0 : input.expectedCompressedBytes) >
          quota.maximumStoredBytesPerTenant
        ) {
          throw new Error('skill_package_storage_quota_exceeded')
        }
      }
      await client.query(
        `INSERT INTO skill_package_uploads (
          id, owner_tenant_id, owner_user_id, quarantine_key,
          expected_archive_sha256, expected_compressed_bytes, expires_at,
          finalization_state, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending', $8)
        ON CONFLICT (id) DO NOTHING`,
        [
          input.id,
          input.ownerTenantId,
          input.ownerUserId,
          input.quarantineKey,
          input.expectedArchiveSha256,
          input.expectedCompressedBytes,
          input.expiresAt,
          Date.now()
        ]
      )
      const stored = await client.query(
        'SELECT * FROM skill_package_uploads WHERE id = $1',
        [input.id]
      )
      const row = stored.rows[0]
      if (
        !row ||
        row.owner_tenant_id !== input.ownerTenantId ||
        row.owner_user_id !== input.ownerUserId ||
        row.quarantine_key !== input.quarantineKey ||
        row.expected_archive_sha256 !== input.expectedArchiveSha256 ||
        Number(row.expected_compressed_bytes) !== input.expectedCompressedBytes
      ) {
        throw new Error('skill_idempotency_key_reused')
      }
      if (row.finalization_state !== 'pending') {
        throw new Error('skill_upload_not_pending')
      }
      await client.query('COMMIT')
      return uploadFromRow(row)
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async claimUpload(
    uploadId: string,
    principal: SkillPrincipal
  ): Promise<SkillUploadClaim | null> {
    const now = Date.now()
    const result = await this.pool.query(
      `UPDATE skill_package_uploads
       SET finalization_state = 'finalizing', finalization_started_at = $4
       WHERE id = $1 AND owner_tenant_id = $2 AND owner_user_id = $3
         AND (finalization_state = 'pending'
           OR (finalization_state = 'finalizing' AND finalization_started_at < $5))
         AND expires_at > $4
       RETURNING *`,
      [uploadId, principal.tenantId, principal.userId, now, now - 5 * 60_000]
    )
    if (result.rows[0])
      return { kind: 'pending', upload: uploadFromRow(result.rows[0]) }
    const existing = await this.pool.query(
      `SELECT finalization_state, published_version_id
       FROM skill_package_uploads
       WHERE id = $1 AND owner_tenant_id = $2 AND owner_user_id = $3`,
      [uploadId, principal.tenantId, principal.userId]
    )
    if (!existing.rows[0]) return null
    if (existing.rows[0].finalization_state === 'finalizing')
      return { kind: 'busy' }
    if (
      existing.rows[0].finalization_state === 'complete' &&
      existing.rows[0].published_version_id
    ) {
      const version = await this.readVersion(
        String(existing.rows[0].published_version_id)
      )
      return version ? { kind: 'complete', version } : null
    }
    return null
  }

  async markUploadFailed(uploadId: string, category: string): Promise<void> {
    await this.pool.query(
      `UPDATE skill_package_uploads
       SET finalization_state = 'failed', failure_category = $2, completed_at = $3
       WHERE id = $1 AND finalization_state = 'finalizing'`,
      [uploadId, category, Date.now()]
    )
  }

  async releaseUploadClaim(uploadId: string): Promise<void> {
    await this.pool.query(
      `UPDATE skill_package_uploads
       SET finalization_state = 'pending', finalization_started_at = NULL
       WHERE id = $1 AND finalization_state = 'finalizing'
         AND NOT EXISTS (
           SELECT 1 FROM skill_package_publication_intents WHERE upload_id = $1
         )`,
      [uploadId]
    )
  }

  async settleTimedOutUpload(uploadId: string): Promise<void> {
    await this.pool.query(
      `UPDATE skill_package_uploads
       SET finalization_state = CASE
             WHEN EXISTS (
               SELECT 1 FROM skill_package_publication_intents WHERE upload_id = $1
             ) THEN 'failed'
             ELSE 'pending'
           END,
           failure_category = CASE
             WHEN EXISTS (
               SELECT 1 FROM skill_package_publication_intents WHERE upload_id = $1
             ) THEN 'skill_finalize_timeout'
             ELSE NULL
           END,
           completed_at = CASE
             WHEN EXISTS (
               SELECT 1 FROM skill_package_publication_intents WHERE upload_id = $1
             ) THEN $2
             ELSE NULL
           END,
           finalization_started_at = NULL
       WHERE id = $1 AND finalization_state = 'finalizing'`,
      [uploadId, Date.now()]
    )
  }

  async reservePublication(input: {
    upload: PendingSkillUpload
    principal: SkillPrincipal
    manifest: CloudSkillManifest
    objectKey: string
    archiveSha256: string
    compressedBytes: number
    extractedBytes: number
    maximumStoredBytesPerTenant?: number
    deadlineAt?: number
  }): Promise<void> {
    const client = await this.pool.connect()
    const query = (text: string, values?: unknown[]) =>
      queryBeforeDeadline(client, input.deadlineAt, text, values)
    const packageDigest = cloudSkillManifestDigest(input.manifest)
    try {
      await client.query('BEGIN')
      const upload = await query(
        `SELECT finalization_state FROM skill_package_uploads
         WHERE id = $1 AND owner_tenant_id = $2 AND owner_user_id = $3
         FOR UPDATE`,
        [input.upload.id, input.principal.tenantId, input.principal.userId]
      )
      if (upload.rows[0]?.finalization_state !== 'finalizing') {
        throw new Error('skill_upload_not_finalizing')
      }
      if (input.maximumStoredBytesPerTenant) {
        await query(
          `INSERT INTO skill_tenant_quota_locks (tenant_id, created_at)
           VALUES ($1, $2) ON CONFLICT (tenant_id) DO NOTHING`,
          [input.principal.tenantId, Date.now()]
        )
        await query(
          'SELECT tenant_id FROM skill_tenant_quota_locks WHERE tenant_id = $1 FOR UPDATE',
          [input.principal.tenantId]
        )
      }
      const existingPackage = await query(
        `SELECT owner_tenant_id, owner_user_id, deleted_at FROM skill_packages
         WHERE id = $1 FOR UPDATE`,
        [input.manifest.packageId]
      )
      const packageRow = existingPackage.rows[0]
      if (packageRow?.deleted_at !== null && packageRow?.deleted_at !== undefined) {
        throw new Error('skill_package_not_found')
      }
      if (
        packageRow &&
        (packageRow.owner_tenant_id !== input.principal.tenantId ||
          packageRow.owner_user_id !== input.principal.userId)
      ) {
        throw new Error('skill_package_not_owned')
      }
      const existingObject = await query(
        `SELECT package_digest, gcs_object_key, gcs_generation, compressed_bytes,
                deletion_pending_at, deletion_started_at, deleted_at
         FROM skill_package_objects
         WHERE owner_tenant_id = $1 AND archive_sha256 = $2 FOR UPDATE`,
        [input.principal.tenantId, input.archiveSha256]
      )
      const objectRow = existingObject.rows[0]
      if (objectRow?.deletion_started_at) {
        throw new Error('skill_package_object_deleting')
      }
      if (objectRow && objectRow.deleted_at === null) {
        if (
          objectRow.package_digest !== packageDigest ||
          objectRow.gcs_object_key !== input.objectKey ||
          Number(objectRow.compressed_bytes) !== input.compressedBytes
        ) {
          throw new Error('skill_package_object_identity_mismatch')
        }
        if (objectRow.deletion_pending_at) {
          await query(
            `UPDATE skill_package_objects
             SET deletion_pending_at = NULL, deletion_started_at = NULL
             WHERE owner_tenant_id = $1 AND archive_sha256 = $2`,
            [input.principal.tenantId, input.archiveSha256]
          )
        }
      }
      if (input.maximumStoredBytesPerTenant) {
        const existingIntent = await query(
          `SELECT 1 FROM skill_package_publication_intents
           WHERE owner_tenant_id = $1 AND archive_sha256 = $2 LIMIT 1`,
          [input.principal.tenantId, input.archiveSha256]
        )
        const usage = await query(
          `SELECT
             (SELECT COALESCE(SUM(compressed_bytes), 0)
              FROM skill_package_objects
              WHERE owner_tenant_id = $1 AND deleted_at IS NULL)
             +
             (SELECT COALESCE(SUM(i.compressed_bytes), 0)
              FROM (
                SELECT archive_sha256, MAX(compressed_bytes) AS compressed_bytes
                FROM skill_package_publication_intents
                WHERE owner_tenant_id = $1
                  AND archive_sha256 NOT IN (
                    SELECT archive_sha256 FROM skill_package_objects
                    WHERE owner_tenant_id = $1 AND deleted_at IS NULL
                  )
                GROUP BY archive_sha256
              ) i) AS stored_bytes`,
          [input.principal.tenantId]
        )
        const needsReservation = !existingIntent.rows[0] && objectRow?.deleted_at !== null
        if (
          Number(usage.rows[0]?.stored_bytes) +
            (needsReservation ? input.compressedBytes : 0) >
          input.maximumStoredBytesPerTenant
        ) {
          throw new Error('skill_package_storage_quota_exceeded')
        }
      }
      await query(
        `INSERT INTO skill_package_publication_intents (
          upload_id, owner_tenant_id, owner_user_id, package_id, version_id,
          package_digest, archive_sha256, gcs_object_key, compressed_bytes,
          extracted_bytes, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
        ON CONFLICT (upload_id) DO NOTHING`,
        [
          input.upload.id,
          input.principal.tenantId,
          input.principal.userId,
          input.manifest.packageId,
          input.manifest.versionId,
          packageDigest,
          input.archiveSha256,
          input.objectKey,
          input.compressedBytes,
          input.extractedBytes,
          Date.now()
        ]
      )
      const stored = await query(
        'SELECT * FROM skill_package_publication_intents WHERE upload_id = $1',
        [input.upload.id]
      )
      const row = stored.rows[0]
      if (
        !row ||
        row.owner_tenant_id !== input.principal.tenantId ||
        row.owner_user_id !== input.principal.userId ||
        row.package_id !== input.manifest.packageId ||
        row.version_id !== input.manifest.versionId ||
        row.package_digest !== packageDigest ||
        row.archive_sha256 !== input.archiveSha256 ||
        row.gcs_object_key !== input.objectKey ||
        Number(row.compressed_bytes) !== input.compressedBytes ||
        Number(row.extracted_bytes) !== input.extractedBytes
      ) {
        throw new Error('skill_publication_intent_mismatch')
      }
      await query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async recordPublicationCopy(input: {
    uploadId: string
    objectKey: string
    generation: string
    deadlineAt?: number
  }): Promise<void> {
    const client = await this.pool.connect()
    const query = (text: string, values?: unknown[]) =>
      queryBeforeDeadline(client, input.deadlineAt, text, values)
    try {
      await client.query('BEGIN')
      const intentResult = await query(
        `SELECT * FROM skill_package_publication_intents
         WHERE upload_id = $1 AND gcs_object_key = $2 FOR UPDATE`,
        [input.uploadId, input.objectKey]
      )
      const intent = intentResult.rows[0]
      if (!intent) throw new Error('skill_publication_intent_not_found')
      if (intent.gcs_generation && intent.gcs_generation !== input.generation) {
        throw new Error('skill_package_generation_changed')
      }
      const objectResult = await query(
        `SELECT * FROM skill_package_objects
         WHERE owner_tenant_id = $1 AND archive_sha256 = $2 FOR UPDATE`,
        [intent.owner_tenant_id, intent.archive_sha256]
      )
      const object = objectResult.rows[0]
      if (!object) {
        await query(
          `INSERT INTO skill_package_objects (
            owner_tenant_id, archive_sha256, package_digest, gcs_object_key,
            gcs_generation, compressed_bytes, extracted_bytes, created_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            intent.owner_tenant_id,
            intent.archive_sha256,
            intent.package_digest,
            intent.gcs_object_key,
            input.generation,
            intent.compressed_bytes,
            intent.extracted_bytes,
            Date.now()
          ]
        )
      } else if (object.deleted_at !== null) {
        await query(
          `UPDATE skill_package_objects
           SET package_digest = $3, gcs_object_key = $4, gcs_generation = $5,
               compressed_bytes = $6, extracted_bytes = $7, created_at = $8,
               deletion_pending_at = NULL, deletion_started_at = NULL, deleted_at = NULL
           WHERE owner_tenant_id = $1 AND archive_sha256 = $2`,
          [
            intent.owner_tenant_id,
            intent.archive_sha256,
            intent.package_digest,
            intent.gcs_object_key,
            input.generation,
            intent.compressed_bytes,
            intent.extracted_bytes,
            Date.now()
          ]
        )
      } else if (
        object.package_digest !== intent.package_digest ||
        object.gcs_object_key !== intent.gcs_object_key ||
        object.gcs_generation !== input.generation ||
        Number(object.compressed_bytes) !== Number(intent.compressed_bytes) ||
        Number(object.extracted_bytes) !== Number(intent.extracted_bytes)
      ) {
        throw new Error('skill_package_object_identity_mismatch')
      }
      await query(
        `UPDATE skill_package_publication_intents
         SET gcs_generation = $2, copy_completed_at = $3 WHERE upload_id = $1`,
        [input.uploadId, input.generation, Date.now()]
      )
      await query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async publishVersion(input: {
    upload: PendingSkillUpload
    principal: SkillPrincipal
    manifest: CloudSkillManifest
    objectKey: string
    generation: string
    archiveSha256: string
    compressedBytes: number
    extractedBytes: number
    releaseNotes: string
    maximumPackagesPerTenant?: number
    deadlineAt?: number
  }): Promise<PublishedSkillVersion> {
    const client = await this.pool.connect()
    const query = (text: string, values?: unknown[]) =>
      queryBeforeDeadline(client, input.deadlineAt, text, values)
    const publishedAt = Date.now()
    try {
      await client.query('BEGIN')
      if (input.maximumPackagesPerTenant) {
        await query(
          `INSERT INTO skill_tenant_quota_locks (tenant_id, created_at)
           VALUES ($1, $2) ON CONFLICT (tenant_id) DO NOTHING`,
          [input.principal.tenantId, publishedAt]
        )
        await query(
          'SELECT tenant_id FROM skill_tenant_quota_locks WHERE tenant_id = $1 FOR UPDATE',
          [input.principal.tenantId]
        )
        const existingPackage = await query(
          'SELECT 1 FROM skill_packages WHERE id = $1 AND deleted_at IS NULL',
          [input.manifest.packageId]
        )
        if (!existingPackage.rows[0]) {
          const count = await query(
            `SELECT COUNT(*) AS count FROM skill_packages
             WHERE owner_tenant_id = $1 AND deleted_at IS NULL`,
            [input.principal.tenantId]
          )
          if (Number(count.rows[0]?.count) >= input.maximumPackagesPerTenant) {
            throw new Error('skill_package_count_quota_exceeded')
          }
        }
      }
      await query(
        `INSERT INTO skill_packages (
          id, owner_tenant_id, owner_user_id, slug, name, description,
          created_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $3, $7)
        ON CONFLICT (id) DO NOTHING`,
        [
          input.manifest.packageId,
          input.principal.tenantId,
          input.principal.userId,
          cloudSkillManifestName(input.manifest),
          cloudSkillManifestName(input.manifest),
          input.manifest.description,
          publishedAt
        ]
      )
      const ownership = await query(
        `SELECT owner_tenant_id, owner_user_id, deleted_at
         FROM skill_packages WHERE id = $1 FOR UPDATE`,
        [input.manifest.packageId]
      )
      if (ownership.rows[0] && ownership.rows[0].deleted_at !== null) {
        throw new Error('skill_package_not_found')
      }
      if (
        ownership.rows[0]?.owner_tenant_id !== input.principal.tenantId ||
        ownership.rows[0]?.owner_user_id !== input.principal.userId
      ) {
        throw new Error('skill_package_not_owned')
      }
      const publication = await query(
        `SELECT package_id, version_id, package_digest, archive_sha256,
                gcs_object_key, gcs_generation, compressed_bytes, extracted_bytes
         FROM skill_package_publication_intents
         WHERE upload_id = $1 AND owner_tenant_id = $2 AND owner_user_id = $3
         FOR UPDATE`,
        [input.upload.id, input.principal.tenantId, input.principal.userId]
      )
      const intent = publication.rows[0]
      if (
        !intent ||
        intent.package_id !== input.manifest.packageId ||
        intent.version_id !== input.manifest.versionId ||
        intent.package_digest !== cloudSkillManifestDigest(input.manifest) ||
        intent.archive_sha256 !== input.archiveSha256 ||
        intent.gcs_object_key !== input.objectKey ||
        intent.gcs_generation !== input.generation ||
        Number(intent.compressed_bytes) !== input.compressedBytes ||
        Number(intent.extracted_bytes) !== input.extractedBytes
      ) {
        throw new Error('skill_publication_intent_mismatch')
      }
      const object = await query(
        `SELECT package_digest, gcs_object_key, gcs_generation,
                compressed_bytes, extracted_bytes, deletion_pending_at,
                deletion_started_at, deleted_at
         FROM skill_package_objects
         WHERE owner_tenant_id = $1 AND archive_sha256 = $2 FOR UPDATE`,
        [input.principal.tenantId, input.archiveSha256]
      )
      const storedObject = object.rows[0]
      if (
        storedObject?.package_digest !==
          cloudSkillManifestDigest(input.manifest) ||
        storedObject?.gcs_object_key !== input.objectKey ||
        storedObject?.gcs_generation !== input.generation ||
        Number(storedObject?.compressed_bytes) !== input.compressedBytes ||
        Number(storedObject?.extracted_bytes) !== input.extractedBytes ||
        storedObject?.deletion_pending_at !== null ||
        storedObject?.deletion_started_at !== null ||
        storedObject?.deleted_at !== null
      ) {
        throw new Error('skill_package_object_identity_mismatch')
      }
      await query(
        `INSERT INTO skill_package_versions (
          id, package_id, owner_tenant_id, package_digest, archive_sha256, gcs_object_key,
          gcs_generation, compressed_bytes, extracted_bytes, manifest_json,
          release_notes, publication_state, created_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'published', $12, $13)`,
        [
          input.manifest.versionId,
          input.manifest.packageId,
          input.principal.tenantId,
          cloudSkillManifestDigest(input.manifest),
          input.archiveSha256,
          input.objectKey,
          input.generation,
          input.compressedBytes,
          input.extractedBytes,
          input.manifest,
          input.releaseNotes,
          input.principal.userId,
          publishedAt
        ]
      )
      const principalType = input.principal.orgId ? 'organization' : 'user'
      const principalId = input.principal.orgId ?? input.principal.userId
      await query(
        `INSERT INTO skill_package_acl (
          package_id, principal_type, principal_id, permission, created_by, created_at
        ) VALUES ($1, $2, $3, 'manage', $4, $5)
        ON CONFLICT (package_id, principal_type, principal_id)
        DO UPDATE SET permission = 'manage'`,
        [
          input.manifest.packageId,
          principalType,
          principalId,
          input.principal.userId,
          Date.now()
        ]
      )
      await query(
        `UPDATE skill_package_uploads
         SET finalization_state = 'complete', gcs_generation = $2, completed_at = $3,
             published_version_id = $4
         WHERE id = $1 AND finalization_state = 'finalizing'`,
        [
          input.upload.id,
          input.generation,
          Date.now(),
          input.manifest.versionId
        ]
      )
      await query(
        'DELETE FROM skill_package_publication_intents WHERE upload_id = $1',
        [input.upload.id]
      )
      await query(
        `INSERT INTO skill_package_audit_events (
          id, package_id, version_id, actor_user_id, actor_tenant_id,
          event_type, outcome, detail_json, created_at
        ) VALUES ($1, $2, $3, $4, $5, 'version_published', 'success', '{}'::jsonb, $6)`,
        [
          randomUUID(),
          input.manifest.packageId,
          input.manifest.versionId,
          input.principal.userId,
          input.principal.tenantId,
          Date.now()
        ]
      )
      await query('COMMIT')
      return {
        packageId: input.manifest.packageId,
        versionId: input.manifest.versionId,
        name: cloudSkillManifestName(input.manifest),
        description: input.manifest.description,
        packageDigest: cloudSkillManifestDigest(input.manifest),
        archiveSha256: input.archiveSha256,
        objectKey: input.objectKey,
        generation: input.generation,
        compressedBytes: input.compressedBytes,
        createdAt: publishedAt,
        releaseNotes: input.releaseNotes,
        manifest: input.manifest,
        publisherUserId: input.principal.userId,
        ...(input.principal.orgId
          ? { publisherOrganizationId: input.principal.orgId }
          : {})
      }
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async createShare(input: {
    shareId?: string
    packageId: string
    pinnedVersionId?: string
    expiresAt?: number
    principal: SkillPrincipal
  }): Promise<string> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      if (!(await this.canManage(client, input.packageId, input.principal))) {
        throw new Error('skill_package_not_found')
      }
      await client.query(
        `INSERT INTO skill_tenant_quota_locks (tenant_id, created_at)
         VALUES ($1, $2) ON CONFLICT (tenant_id) DO NOTHING`,
        [input.principal.tenantId, Date.now()]
      )
      await client.query(
        'SELECT tenant_id FROM skill_tenant_quota_locks WHERE tenant_id = $1 FOR UPDATE',
        [input.principal.tenantId]
      )
      if (input.pinnedVersionId) {
        const pinned = await client.query(
          `SELECT 1 FROM skill_package_versions
           WHERE id = $1 AND package_id = $2 AND deleted_at IS NULL
             AND publication_state = 'published'`,
          [input.pinnedVersionId, input.packageId]
        )
        if (!pinned.rows[0]) throw new Error('skill_package_version_not_found')
      }
      const shareId = input.shareId ?? randomUUID().replaceAll('-', '')
      await client.query(
        `INSERT INTO skill_share_tombstones (id, revoked_at)
         VALUES ($1, NULL) ON CONFLICT (id) DO NOTHING`,
        [shareId]
      )
      const tombstone = await client.query(
        'SELECT revoked_at FROM skill_share_tombstones WHERE id = $1 FOR UPDATE',
        [shareId]
      )
      if (tombstone.rows[0]?.revoked_at !== null) {
        throw new Error('skill_share_revoked')
      }
      const activeShares = await client.query(
        `SELECT COUNT(*) AS count
         FROM skill_share_records s
         JOIN skill_packages p ON p.id = s.package_id
         WHERE p.owner_tenant_id = $1 AND p.deleted_at IS NULL
           AND s.revoked_at IS NULL AND (s.expires_at IS NULL OR s.expires_at > $2)
           AND s.id <> $3`,
        [input.principal.tenantId, Date.now(), shareId]
      )
      if (Number(activeShares.rows[0]?.count) >= MAX_ACTIVE_SHARES_PER_TENANT) {
        throw new Error('skill_share_count_quota_exceeded')
      }
      await client.query(
        `INSERT INTO skill_share_records (
          id, package_id, pinned_version_id, created_by, created_at, expires_at
        ) VALUES ($1, $2, $3, $4, $5, $6)
        ON CONFLICT (id) DO NOTHING`,
        [
          shareId,
          input.packageId,
          input.pinnedVersionId ?? null,
          input.principal.userId,
          Date.now(),
          input.expiresAt ?? null
        ]
      )
      const stored = await client.query(
        `SELECT package_id, pinned_version_id, created_by, expires_at, revoked_at
         FROM skill_share_records WHERE id = $1`,
        [shareId]
      )
      const row = stored.rows[0]
      if (
        !row ||
        row.revoked_at !== null ||
        row.package_id !== input.packageId ||
        (row.pinned_version_id ?? undefined) !== input.pinnedVersionId ||
        row.created_by !== input.principal.userId ||
        (row.expires_at === null ? undefined : Number(row.expires_at)) !==
          input.expiresAt
      ) {
        throw new Error('skill_idempotency_key_reused')
      }
      await client.query('COMMIT')
      return shareId
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async resolveShare(
    shareId: string,
    versionId?: string
  ): Promise<ResolvedSkillShare | null> {
    const share = await this.pool.query(
      `SELECT s.id, s.package_id, s.pinned_version_id, p.owner_tenant_id
       FROM skill_share_records s
       JOIN skill_packages p ON p.id = s.package_id
       WHERE s.id = $1 AND s.revoked_at IS NULL AND p.deleted_at IS NULL
         AND (s.expires_at IS NULL OR s.expires_at > $2)`,
      [shareId, Date.now()]
    )
    if (!share.rows[0]) return null
    const pinnedVersionId = share.rows[0].pinned_version_id
      ? String(share.rows[0].pinned_version_id)
      : undefined
    if (pinnedVersionId && versionId && pinnedVersionId !== versionId) return null
    const version = await this.pool.query(
      `SELECT v.id AS version_id, v.package_id, p.name, p.description,
              v.package_digest, v.archive_sha256, v.gcs_object_key,
              v.gcs_generation, v.compressed_bytes, v.manifest_json,
              v.release_notes, v.created_at, v.created_by AS publisher_user_id,
              p.owner_tenant_id
       FROM skill_package_versions v
       JOIN skill_packages p ON p.id = v.package_id
       WHERE v.package_id = $1 AND v.deleted_at IS NULL
         AND v.publication_state = 'published'
         AND ($2::text IS NULL OR v.id = $2)
       ORDER BY v.created_at DESC LIMIT 1`,
      [share.rows[0].package_id, pinnedVersionId ?? versionId]
    )
    return version.rows[0]
      ? {
          ...versionFromRow(version.rows[0]),
          shareId,
          ownerTenantId: String(share.rows[0].owner_tenant_id)
        }
      : null
  }

  async listOwnedShares(principal: SkillPrincipal): Promise<OwnedSkillShare[]> {
    const result = await this.pool.query(
      `SELECT s.id, s.package_id, p.name, p.description, s.created_at, s.expires_at
       FROM skill_share_records s
       JOIN skill_packages p ON p.id = s.package_id
       WHERE p.owner_tenant_id = $1 AND p.deleted_at IS NULL AND s.revoked_at IS NULL
         AND (s.expires_at IS NULL OR s.expires_at > $2)
       ORDER BY s.created_at DESC, s.id DESC`,
      [principal.tenantId, Date.now()]
    )
    return result.rows.map((row) => ({
      id: String(row.id),
      packageId: String(row.package_id),
      name: String(row.name),
      description: String(row.description),
      createdAt: Number(row.created_at),
      ...(row.expires_at === null ? {} : { expiresAt: Number(row.expires_at) })
    }))
  }

  async revokeShare(
    shareId: string,
    principal: SkillPrincipal
  ): Promise<boolean> {
    const client = await this.pool.connect()
    const revokedAt = Date.now()
    try {
      await client.query('BEGIN')
      const result = await client.query(
        `UPDATE skill_share_records
         SET revoked_at = $3
         WHERE id = $1 AND revoked_at IS NULL
           AND package_id IN (
             SELECT id FROM skill_packages
             WHERE owner_tenant_id = $2 AND deleted_at IS NULL
           )`,
        [shareId, principal.tenantId, revokedAt]
      )
      if ((result.rowCount ?? 0) > 0) {
        await client.query(
          'UPDATE skill_share_tombstones SET revoked_at = $2 WHERE id = $1',
          [shareId, revokedAt]
        )
      }
      await client.query('COMMIT')
      return (result.rowCount ?? 0) > 0
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  private async readVersion(
    versionId: string
  ): Promise<PublishedSkillVersion | null> {
    const result = await this.pool.query(
      `SELECT v.id AS version_id, v.package_id, p.name, p.description,
              v.package_digest, v.archive_sha256, v.gcs_object_key,
              v.gcs_generation, v.compressed_bytes, v.manifest_json,
              v.release_notes, v.created_at, v.created_by AS publisher_user_id,
              p.owner_tenant_id
       FROM skill_package_versions v
       JOIN skill_packages p ON p.id = v.package_id
       WHERE v.id = $1 AND v.deleted_at IS NULL AND p.deleted_at IS NULL`,
      [versionId]
    )
    return result.rows[0] ? versionFromRow(result.rows[0]) : null
  }

  async resolvePackageVersion(
    packageId: string,
    versionId: string,
    principal: SkillPrincipal
  ): Promise<PublishedSkillVersion | null> {
    if (!(await this.canManage(this.pool, packageId, principal))) return null
    const version = await this.readVersion(versionId)
    return version?.packageId === packageId ? version : null
  }

  async getPackageDetails(
    packageId: string,
    principal: SkillPrincipal
  ): Promise<SkillPackageDetails | null> {
    if (!(await this.canManage(this.pool, packageId, principal))) return null
    const packageResult = await this.pool.query(
      `SELECT id, name, description, owner_tenant_id, created_at
       FROM skill_packages WHERE id = $1 AND deleted_at IS NULL`,
      [packageId]
    )
    if (!packageResult.rows[0]) return null
    const versions = await this.pool.query(
      `SELECT v.id AS version_id, v.package_id, p.name, p.description,
              v.package_digest, v.archive_sha256, v.gcs_object_key,
              v.gcs_generation, v.compressed_bytes, v.manifest_json,
              v.release_notes, v.created_at, v.created_by AS publisher_user_id,
              p.owner_tenant_id
       FROM skill_package_versions v
       JOIN skill_packages p ON p.id = v.package_id
       WHERE v.package_id = $1 AND v.deleted_at IS NULL
         AND v.publication_state = 'published'
       ORDER BY v.created_at DESC, v.id DESC LIMIT 100`,
      [packageId]
    )
    const row = packageResult.rows[0]
    const canManage = await this.canManage(this.pool, packageId, principal)
    const management = canManage
      ? await this.readPackageManagement(packageId)
      : undefined
    return {
      packageId: String(row.id),
      name: String(row.name),
      description: String(row.description),
      ownerTenantId: String(row.owner_tenant_id),
      createdAt: Number(row.created_at),
      canManage,
      versions: versions.rows.map(versionFromRow),
      ...(management ? { management } : {})
    }
  }

  private async readPackageManagement(
    packageId: string
  ): Promise<NonNullable<SkillPackageDetails['management']>> {
    const [access, shares] = await Promise.all([
      this.pool.query(
        `SELECT principal_type, principal_id FROM skill_package_acl
         WHERE package_id = $1 AND permission = 'read'
         ORDER BY principal_type, principal_id`,
        [packageId]
      ),
      this.pool.query(
        `SELECT id, pinned_version_id, created_at, expires_at
         FROM skill_share_records
         WHERE package_id = $1 AND revoked_at IS NULL
           AND (expires_at IS NULL OR expires_at > $2)
         ORDER BY created_at DESC, id DESC`,
        [packageId, Date.now()]
      )
    ])
    return {
      userIds: access.rows
        .filter((row) => row.principal_type === 'user')
        .map((row) => String(row.principal_id)),
      shareWithOrganization: access.rows.some(
        (row) => row.principal_type === 'organization'
      ),
      shares: shares.rows.map((row) => ({
        id: String(row.id),
        ...(row.pinned_version_id
          ? { pinnedVersionId: String(row.pinned_version_id) }
          : {}),
        createdAt: Number(row.created_at),
        ...(row.expires_at === null
          ? {}
          : { expiresAt: Number(row.expires_at) })
      }))
    }
  }

  async replaceAccess(input: {
    packageId: string
    userIds: readonly string[]
    shareWithOrganization: boolean
    principal: SkillPrincipal
  }): Promise<boolean> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      if (!(await this.canManage(client, input.packageId, input.principal))) {
        await client.query('ROLLBACK')
        return false
      }
      await client.query(
        `DELETE FROM skill_package_acl
         WHERE package_id = $1 AND permission = 'read'`,
        [input.packageId]
      )
      for (const userId of new Set(input.userIds)) {
        await this.upsertReadAcl(
          client,
          input.packageId,
          'user',
          userId,
          input.principal.userId
        )
      }
      if (input.shareWithOrganization) {
        if (!input.principal.orgId)
          throw new Error('skill_package_organization_required')
        await this.upsertReadAcl(
          client,
          input.packageId,
          'organization',
          input.principal.orgId,
          input.principal.userId
        )
      }
      await this.writeAudit(client, {
        packageId: input.packageId,
        principal: input.principal,
        eventType: 'access_replaced',
        outcome: 'success'
      })
      await client.query('COMMIT')
      return true
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async deleteVersion(input: {
    packageId: string
    versionId: string
    principal: SkillPrincipal
  }): Promise<SkillPackageDeletionObject[] | null> {
    return this.deleteVersionsTransaction({ ...input, deletePackage: false })
  }

  async deletePackage(input: {
    packageId: string
    principal: SkillPrincipal
  }): Promise<SkillPackageDeletionObject[] | null> {
    return this.deleteVersionsTransaction({ ...input, deletePackage: true })
  }

  async readRecoveryReference(
    packageId: string,
    versionId: string
  ): Promise<SkillPackageRecoveryReference | null> {
    const result = await this.pool.query(
      `SELECT v.id AS version_id, v.package_id, p.name,
              v.owner_tenant_id, v.archive_sha256, v.package_digest,
              v.gcs_object_key, v.gcs_generation, v.compressed_bytes,
              o.package_digest AS object_package_digest,
              o.gcs_object_key AS object_key, o.gcs_generation AS object_generation,
              o.compressed_bytes AS object_compressed_bytes
       FROM skill_package_versions v
       JOIN skill_packages p ON p.id = v.package_id
       JOIN skill_package_objects o
         ON o.owner_tenant_id = v.owner_tenant_id
         AND o.archive_sha256 = v.archive_sha256
       WHERE v.package_id = $1 AND v.id = $2
         AND p.deleted_at IS NULL AND v.deleted_at IS NULL
         AND v.publication_state = 'published' AND o.deleted_at IS NULL`,
      [packageId, versionId]
    )
    const row = result.rows[0]
    if (!row) return null
    if (
      row.package_digest !== row.object_package_digest ||
      row.gcs_object_key !== row.object_key ||
      row.gcs_generation !== row.object_generation ||
      Number(row.compressed_bytes) !== Number(row.object_compressed_bytes)
    ) {
      throw new Error('skill_package_recovery_reference_mismatch')
    }
    return {
      packageId: String(row.package_id),
      versionId: String(row.version_id),
      name: String(row.name),
      ownerTenantId: String(row.owner_tenant_id),
      archiveSha256: String(row.archive_sha256),
      packageDigest: String(row.package_digest),
      objectKey: String(row.gcs_object_key),
      generation: String(row.gcs_generation),
      compressedBytes: Number(row.compressed_bytes)
    }
  }

  async replaceRecoveredGeneration(input: {
    reference: SkillPackageRecoveryReference
    restoredGeneration: string
  }): Promise<'updated' | 'already-updated'> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const locked = await client.query(
        `SELECT v.owner_tenant_id, v.archive_sha256, v.package_digest,
                v.gcs_object_key, v.gcs_generation, v.compressed_bytes,
                o.package_digest AS object_package_digest,
                o.gcs_object_key AS object_key, o.gcs_generation AS object_generation,
                o.compressed_bytes AS object_compressed_bytes
         FROM skill_package_versions v
         JOIN skill_packages p ON p.id = v.package_id
         JOIN skill_package_objects o
           ON o.owner_tenant_id = v.owner_tenant_id
           AND o.archive_sha256 = v.archive_sha256
         WHERE v.package_id = $1 AND v.id = $2
           AND p.deleted_at IS NULL AND v.deleted_at IS NULL
           AND v.publication_state = 'published' AND o.deleted_at IS NULL
         FOR UPDATE`,
        [input.reference.packageId, input.reference.versionId]
      )
      const row = locked.rows[0]
      if (!row) throw new Error('skill_package_recovery_reference_not_found')
      const commonMatches =
        row.owner_tenant_id === input.reference.ownerTenantId &&
        row.archive_sha256 === input.reference.archiveSha256 &&
        row.package_digest === input.reference.packageDigest &&
        row.object_package_digest === input.reference.packageDigest &&
        row.gcs_object_key === input.reference.objectKey &&
        row.object_key === input.reference.objectKey &&
        Number(row.compressed_bytes) === input.reference.compressedBytes &&
        Number(row.object_compressed_bytes) === input.reference.compressedBytes
      if (!commonMatches || row.gcs_generation !== row.object_generation) {
        throw new Error('skill_package_recovery_reference_mismatch')
      }
      if (row.gcs_generation === input.restoredGeneration) {
        await client.query('COMMIT')
        return 'already-updated'
      }
      if (row.gcs_generation !== input.reference.generation) {
        throw new Error('skill_package_recovery_generation_changed')
      }
      const object = await client.query(
        `UPDATE skill_package_objects SET gcs_generation = $6
         WHERE owner_tenant_id = $1 AND archive_sha256 = $2
           AND package_digest = $3 AND gcs_object_key = $4
           AND gcs_generation = $5 AND deleted_at IS NULL`,
        [
          input.reference.ownerTenantId,
          input.reference.archiveSha256,
          input.reference.packageDigest,
          input.reference.objectKey,
          input.reference.generation,
          input.restoredGeneration
        ]
      )
      if (object.rowCount !== 1)
        throw new Error('skill_package_recovery_object_changed')
      const versions = await client.query(
        `UPDATE skill_package_versions SET gcs_generation = $6
         WHERE owner_tenant_id = $1 AND archive_sha256 = $2
           AND package_digest = $3 AND gcs_object_key = $4 AND gcs_generation = $5`,
        [
          input.reference.ownerTenantId,
          input.reference.archiveSha256,
          input.reference.packageDigest,
          input.reference.objectKey,
          input.reference.generation,
          input.restoredGeneration
        ]
      )
      if ((versions.rowCount ?? 0) < 1)
        throw new Error('skill_package_recovery_versions_changed')
      await client.query(
        `UPDATE skill_package_uploads SET gcs_generation = $3
         WHERE gcs_generation = $2 AND published_version_id IN (
           SELECT id FROM skill_package_versions
           WHERE owner_tenant_id = $1 AND archive_sha256 = $4
         )`,
        [
          input.reference.ownerTenantId,
          input.reference.generation,
          input.restoredGeneration,
          input.reference.archiveSha256
        ]
      )
      await this.writeAudit(client, {
        packageId: input.reference.packageId,
        versionId: input.reference.versionId,
        principal: {
          userId: 'orca-skill-recovery',
          tenantId: input.reference.ownerTenantId
        },
        eventType: 'object_generation_recovered',
        outcome: 'success'
      })
      await client.query('COMMIT')
      return 'updated'
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async listPublicationRepairs(
    limit = 100
  ): Promise<SkillPackagePublicationIntent[]> {
    const staleBefore = Date.now() - 5 * 60_000
    await this.pool.query(
      `UPDATE skill_package_uploads
       SET finalization_state = 'failed', failure_category = 'skill_publication_abandoned',
           completed_at = $1
       WHERE finalization_state = 'finalizing' AND finalization_started_at < $2
         AND id IN (SELECT upload_id FROM skill_package_publication_intents)`,
      [Date.now(), staleBefore]
    )
    const result = await this.pool.query(
      `SELECT i.* FROM skill_package_publication_intents i
       JOIN skill_package_uploads u ON u.id = i.upload_id
       WHERE u.finalization_state = 'failed'
       ORDER BY i.created_at ASC
       LIMIT $1`,
      [Math.max(1, Math.min(limit, 500))]
    )
    return result.rows.map(publicationIntentFromRow)
  }

  async finishPublicationRepair(input: {
    intent: SkillPackagePublicationIntent
    published: { objectKey: string; generation: string } | null
  }): Promise<void> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const locked = await client.query(
        `SELECT * FROM skill_package_publication_intents
         WHERE upload_id = $1 FOR UPDATE`,
        [input.intent.uploadId]
      )
      const intent = locked.rows[0]
      if (!intent) {
        await client.query('COMMIT')
        return
      }
      if (
        intent.owner_tenant_id !== input.intent.ownerTenantId ||
        intent.archive_sha256 !== input.intent.archiveSha256 ||
        intent.gcs_object_key !== input.intent.objectKey ||
        intent.package_digest !== input.intent.packageDigest
      ) {
        throw new Error('skill_publication_intent_mismatch')
      }
      if (input.published) {
        if (input.published.objectKey !== intent.gcs_object_key) {
          throw new Error('skill_publication_object_mismatch')
        }
        const object = await client.query(
          `SELECT * FROM skill_package_objects
           WHERE owner_tenant_id = $1 AND archive_sha256 = $2 FOR UPDATE`,
          [intent.owner_tenant_id, intent.archive_sha256]
        )
        const row = object.rows[0]
        if (!row) {
          await client.query(
            `INSERT INTO skill_package_objects (
              owner_tenant_id, archive_sha256, package_digest, gcs_object_key,
              gcs_generation, compressed_bytes, extracted_bytes, created_at,
              deletion_pending_at
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8)`,
            [
              intent.owner_tenant_id,
              intent.archive_sha256,
              intent.package_digest,
              intent.gcs_object_key,
              input.published.generation,
              intent.compressed_bytes,
              intent.extracted_bytes,
              Date.now()
            ]
          )
        } else if (row.deleted_at !== null) {
          await client.query(
            `UPDATE skill_package_objects
             SET package_digest = $3, gcs_object_key = $4, gcs_generation = $5,
                 compressed_bytes = $6, extracted_bytes = $7, created_at = $8,
                 deletion_pending_at = $8, deletion_started_at = NULL, deleted_at = NULL
             WHERE owner_tenant_id = $1 AND archive_sha256 = $2`,
            [
              intent.owner_tenant_id,
              intent.archive_sha256,
              intent.package_digest,
              intent.gcs_object_key,
              input.published.generation,
              intent.compressed_bytes,
              intent.extracted_bytes,
              Date.now()
            ]
          )
        } else if (
          row.package_digest !== intent.package_digest ||
          row.gcs_object_key !== intent.gcs_object_key ||
          row.gcs_generation !== input.published.generation ||
          Number(row.compressed_bytes) !== Number(intent.compressed_bytes)
        ) {
          throw new Error('skill_package_object_identity_mismatch')
        }
      }
      await client.query(
        'DELETE FROM skill_package_publication_intents WHERE upload_id = $1',
        [input.intent.uploadId]
      )
      await client.query(
        `UPDATE skill_package_objects SET deletion_pending_at = $3
         WHERE owner_tenant_id = $1 AND archive_sha256 = $2 AND deleted_at IS NULL
           AND NOT EXISTS (
             SELECT 1 FROM skill_package_versions
             WHERE owner_tenant_id = $1 AND archive_sha256 = $2
               AND deleted_at IS NULL AND publication_state = 'published'
           )
           AND NOT EXISTS (
             SELECT 1 FROM skill_package_publication_intents
             WHERE owner_tenant_id = $1 AND archive_sha256 = $2
           )`,
        [input.intent.ownerTenantId, input.intent.archiveSha256, Date.now()]
      )
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async claimObjectDeletion(object: SkillPackageDeletionObject): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE skill_package_objects SET deletion_started_at = $5
       WHERE owner_tenant_id = $1 AND archive_sha256 = $2
         AND gcs_object_key = $3 AND gcs_generation = $4
         AND deletion_pending_at IS NOT NULL AND deleted_at IS NULL
         AND (deletion_started_at IS NULL OR deletion_started_at < $6)
         AND NOT EXISTS (
           SELECT 1 FROM skill_package_versions
           WHERE owner_tenant_id = $1 AND archive_sha256 = $2
             AND deleted_at IS NULL AND publication_state = 'published'
         )
         AND NOT EXISTS (
           SELECT 1 FROM skill_package_publication_intents
           WHERE owner_tenant_id = $1 AND archive_sha256 = $2
         )`,
      [
        object.ownerTenantId,
        object.archiveSha256,
        object.objectKey,
        object.generation,
        Date.now(),
        Date.now() - 5 * 60_000
      ]
    )
    return (result.rowCount ?? 0) === 1
  }

  async releaseObjectDeletion(object: SkillPackageDeletionObject): Promise<void> {
    await this.pool.query(
      `UPDATE skill_package_objects SET deletion_started_at = NULL
       WHERE owner_tenant_id = $1 AND archive_sha256 = $2
         AND gcs_object_key = $3 AND gcs_generation = $4 AND deleted_at IS NULL`,
      [object.ownerTenantId, object.archiveSha256, object.objectKey, object.generation]
    )
  }

  async markObjectDeleted(object: SkillPackageDeletionObject): Promise<void> {
    await this.pool.query(
      `UPDATE skill_package_objects
       SET deleted_at = $5, deletion_pending_at = NULL, deletion_started_at = NULL
       WHERE owner_tenant_id = $1 AND archive_sha256 = $2
         AND gcs_object_key = $3 AND gcs_generation = $4
         AND deletion_started_at IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM skill_package_versions
           WHERE owner_tenant_id = $1 AND archive_sha256 = $2
             AND deleted_at IS NULL AND publication_state = 'published'
         )
         AND NOT EXISTS (
           SELECT 1 FROM skill_package_publication_intents
           WHERE owner_tenant_id = $1 AND archive_sha256 = $2
         )`,
      [
        object.ownerTenantId,
        object.archiveSha256,
        object.objectKey,
        object.generation,
        Date.now()
      ]
    )
  }

  async listPendingObjectDeletions(
    limit = 100
  ): Promise<SkillPackageDeletionObject[]> {
    const result = await this.pool.query(
      `SELECT o.owner_tenant_id, o.archive_sha256, o.gcs_object_key, o.gcs_generation
       FROM skill_package_objects o
       LEFT JOIN skill_package_versions v
         ON v.owner_tenant_id = o.owner_tenant_id
         AND v.archive_sha256 = o.archive_sha256
         AND v.deleted_at IS NULL AND v.publication_state = 'published'
       LEFT JOIN skill_package_publication_intents i
         ON i.owner_tenant_id = o.owner_tenant_id
         AND i.archive_sha256 = o.archive_sha256
       WHERE o.deletion_pending_at IS NOT NULL AND o.deleted_at IS NULL
         AND v.id IS NULL AND i.upload_id IS NULL
       ORDER BY o.deletion_pending_at ASC
       LIMIT $1`,
      [Math.max(1, Math.min(limit, 500))]
    )
    return result.rows.map((row) => ({
      ownerTenantId: String(row.owner_tenant_id),
      archiveSha256: String(row.archive_sha256),
      objectKey: String(row.gcs_object_key),
      generation: String(row.gcs_generation)
    }))
  }

  async pruneUploadHistory(input: {
    deleteBefore: number
    limit: number
  }): Promise<number> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const candidates = await client.query(
        `SELECT id FROM skill_package_uploads
         WHERE (expires_at < $1 OR (
             finalization_state IN ('complete', 'failed')
             AND completed_at IS NOT NULL AND completed_at < $1
           ))
           AND id NOT IN (SELECT upload_id FROM skill_package_publication_intents)
         ORDER BY LEAST(expires_at, COALESCE(completed_at, expires_at)), id
         LIMIT $2
         FOR UPDATE`,
        [input.deleteBefore, Math.max(1, Math.min(input.limit, 500))]
      )
      const ids = candidates.rows.map((row) => String(row.id))
      if (ids.length === 0) {
        await client.query('COMMIT')
        return 0
      }
      const deleted = await client.query(
        `DELETE FROM skill_package_uploads
         WHERE id IN (${ids.map((_, index) => `$${index + 1}`).join(', ')})
           AND id NOT IN (SELECT upload_id FROM skill_package_publication_intents)`,
        ids
      )
      await client.query('COMMIT')
      return deleted.rowCount ?? 0
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async pruneShareHistory(input: { deleteBefore: number; limit: number }): Promise<number> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const candidates = await client.query(
        `SELECT id, COALESCE(revoked_at, expires_at) AS terminal_at FROM skill_share_records
         WHERE (revoked_at IS NOT NULL AND revoked_at < $1)
            OR (expires_at IS NOT NULL AND expires_at < $1)
         ORDER BY COALESCE(revoked_at, expires_at), id
         LIMIT $2 FOR UPDATE`,
        [input.deleteBefore, Math.max(1, Math.min(input.limit, 500))]
      )
      for (const row of candidates.rows) {
        await client.query(
          `INSERT INTO skill_share_tombstones (id, revoked_at)
           VALUES ($1, $2) ON CONFLICT (id) DO NOTHING`,
          [row.id, row.terminal_at]
        )
        await client.query(
          'SELECT id FROM skill_share_tombstones WHERE id = $1 FOR UPDATE',
          [row.id]
        )
        if (row.terminal_at !== null) {
          await client.query(
            `UPDATE skill_share_tombstones SET revoked_at = $2
             WHERE id = $1 AND revoked_at IS NULL`,
            [row.id, row.terminal_at]
          )
        }
      }
      const ids = candidates.rows.map((row) => String(row.id))
      if (ids.length > 0) {
        await client.query(
          `DELETE FROM skill_share_records
           WHERE id IN (${ids.map((_, index) => `$${index + 1}`).join(', ')})`,
          ids
        )
      }
      await client.query('COMMIT')
      return ids.length
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  private async deleteVersionsTransaction(input: {
    packageId: string
    versionId?: string
    deletePackage: boolean
    principal: SkillPrincipal
  }): Promise<SkillPackageDeletionObject[] | null> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      if (!(await this.canManage(client, input.packageId, input.principal))) {
        await client.query('ROLLBACK')
        return null
      }
      const packageLock = await client.query(
        'SELECT deleted_at FROM skill_packages WHERE id = $1 FOR UPDATE',
        [input.packageId]
      )
      if (!packageLock.rows[0] || packageLock.rows[0].deleted_at !== null) {
        await client.query('ROLLBACK')
        return null
      }
      if (!input.deletePackage && input.versionId) {
        const pinned = await client.query(
          `SELECT 1 FROM skill_share_records
           WHERE package_id = $1 AND pinned_version_id = $2
             AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > $3)`,
          [input.packageId, input.versionId, Date.now()]
        )
        if (pinned.rows[0])
          throw new Error('skill_package_version_has_active_share')
      }
      if (input.deletePackage) {
        const revokedAt = Date.now()
        await client.query(
          'UPDATE skill_share_records SET revoked_at = $2 WHERE package_id = $1 AND revoked_at IS NULL',
          [input.packageId, revokedAt]
        )
        await client.query(
          `UPDATE skill_share_tombstones SET revoked_at = $2
           WHERE id IN (
             SELECT id FROM skill_share_records WHERE package_id = $1
           ) AND revoked_at IS NULL`,
          [input.packageId, revokedAt]
        )
        await client.query(
          'UPDATE skill_packages SET deleted_at = $2 WHERE id = $1',
          [input.packageId, Date.now()]
        )
      }
      const deleted = await client.query(
        `UPDATE skill_package_versions
         SET deleted_at = $3, publication_state = 'deleted'
         WHERE package_id = $1 AND deleted_at IS NULL
           AND ($2::text IS NULL OR id = $2)
         RETURNING archive_sha256`,
        [
          input.packageId,
          input.deletePackage ? null : input.versionId,
          Date.now()
        ]
      )
      if (!input.deletePackage && deleted.rowCount === 0) {
        throw new Error('skill_package_version_not_found')
      }
      const archiveIdentities = [
        ...new Set(deleted.rows.map((row) => String(row.archive_sha256)))
      ]
      const candidates = archiveIdentities.length
        ? await client.query(
            `UPDATE skill_package_objects
             SET deletion_pending_at = $1, deletion_started_at = NULL
             WHERE owner_tenant_id = $2
               AND archive_sha256 IN (${archiveIdentities.map((_, index) => `$${index + 3}`).join(', ')})
               AND archive_sha256 NOT IN (
                 SELECT archive_sha256 FROM skill_package_versions
                 WHERE owner_tenant_id = $2 AND deleted_at IS NULL
                   AND publication_state = 'published'
               )
               AND archive_sha256 NOT IN (
                 SELECT archive_sha256 FROM skill_package_publication_intents
                 WHERE owner_tenant_id = $2
               )
             RETURNING owner_tenant_id, archive_sha256, gcs_object_key, gcs_generation`,
            [Date.now(), input.principal.tenantId, ...archiveIdentities]
          )
        : { rows: [] }
      await this.writeAudit(client, {
        packageId: input.packageId,
        ...(input.versionId ? { versionId: input.versionId } : {}),
        principal: input.principal,
        eventType: input.deletePackage ? 'package_deleted' : 'version_deleted',
        outcome: 'success'
      })
      await client.query('COMMIT')
      return candidates.rows.map((row) => ({
        ownerTenantId: String(row.owner_tenant_id),
        archiveSha256: String(row.archive_sha256),
        objectKey: String(row.gcs_object_key),
        generation: String(row.gcs_generation)
      }))
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  private async canManage(
    client: pg.Pool | pg.PoolClient,
    packageId: string,
    principal: SkillPrincipal
  ): Promise<boolean> {
    const result = await client.query(
      `SELECT 1 FROM skill_packages p
       LEFT JOIN skill_package_acl a ON a.package_id = p.id
       WHERE p.id = $1 AND p.deleted_at IS NULL AND (
         p.owner_tenant_id = $2 OR (a.permission = 'manage' AND (
           (a.principal_type = 'user' AND a.principal_id = $3)
           OR (a.principal_type = 'organization' AND a.principal_id = $4)
         ))
       ) LIMIT 1`,
      [packageId, principal.tenantId, principal.userId, principal.orgId ?? '']
    )
    return Boolean(result.rows[0])
  }

  private async canRead(
    client: pg.Pool | pg.PoolClient,
    packageId: string,
    principal: SkillPrincipal
  ): Promise<boolean> {
    const result = await client.query(
      `SELECT 1 FROM skill_packages p
       LEFT JOIN skill_package_acl a ON a.package_id = p.id
       WHERE p.id = $1 AND p.deleted_at IS NULL AND (
         p.owner_tenant_id = $2
         OR (a.principal_type = 'user' AND a.principal_id = $3)
         OR (a.principal_type = 'organization' AND a.principal_id = $4)
       ) LIMIT 1`,
      [packageId, principal.tenantId, principal.userId, principal.orgId ?? '']
    )
    return Boolean(result.rows[0])
  }

  private async upsertReadAcl(
    client: pg.PoolClient,
    packageId: string,
    principalType: 'organization' | 'user',
    principalId: string,
    createdBy: string
  ): Promise<void> {
    await client.query(
      `INSERT INTO skill_package_acl (
        package_id, principal_type, principal_id, permission, created_by, created_at
      ) VALUES ($1, $2, $3, 'read', $4, $5)
      ON CONFLICT (package_id, principal_type, principal_id) DO NOTHING`,
      [packageId, principalType, principalId, createdBy, Date.now()]
    )
  }

  private async writeAudit(
    client: pg.PoolClient,
    input: {
      packageId: string
      versionId?: string
      principal: SkillPrincipal
      eventType: string
      outcome: string
    }
  ): Promise<void> {
    await client.query(
      `INSERT INTO skill_package_audit_events (
        id, package_id, version_id, actor_user_id, actor_tenant_id,
        event_type, outcome, detail_json, created_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, '{}'::jsonb, $8)`,
      [
        randomUUID(),
        input.packageId,
        input.versionId ?? null,
        input.principal.userId,
        input.principal.tenantId,
        input.eventType,
        input.outcome,
        Date.now()
      ]
    )
  }
}
