import { createHash } from 'node:crypto'
import { Storage } from '@google-cloud/storage'
import type { Readable } from 'node:stream'

export const SKILL_PACKAGE_CONTENT_TYPE = 'application/vnd.orca.skill+tar+gzip'

export type SkillUploadPolicy = {
  url: string
  fields: Record<string, string>
  objectKey: string
  expiresAt: string
}

export type SkillUploadObject = {
  objectKey: string
  generation: string
  compressedBytes: number
  contentType: string
  uploadId: string | null
  archiveSha256: string | null
}

export type PublishedSkillObject = {
  objectKey: string
  generation: string
}

export type PublishedSkillObjectRecovery = PublishedSkillObject & {
  alreadyLive: boolean
}

export type PublishedSkillObjectIdentity = {
  objectKey: string
  archiveSha256: string
  packageDigest: string
  compressedBytes: number
}

export interface SkillPackageObjectStore {
  createUploadPolicy(input: {
    uploadId: string
    archiveSha256: string
    compressedBytes: number
    expiresAt: Date
  }): Promise<SkillUploadPolicy>
  readUploadObject(uploadId: string): Promise<SkillUploadObject | null>
  createUploadReadStream(upload: SkillUploadObject): Readable
  publishUpload(input: {
    upload: SkillUploadObject
    ownerTenantId: string
    archiveSha256: string
    packageDigest: string
  }): Promise<PublishedSkillObject>
  publicationObjectKey(ownerTenantId: string, archiveSha256: string): string
  readPublishedObject(
    input: PublishedSkillObjectIdentity
  ): Promise<PublishedSkillObject | null>
  deleteUpload(upload: SkillUploadObject): Promise<void>
  createDownloadGrant(input: {
    objectKey: string
    generation: string
    filename: string
    expiresAt: Date
  }): Promise<string>
  deletePublishedObject(input: {
    objectKey: string
    generation: string
  }): Promise<void>
}

function isGcsError(error: unknown, code: number): boolean {
  return (
    error !== null &&
    typeof error === 'object' &&
    'code' in error &&
    Number((error as { code: unknown }).code) === code
  )
}

function metadataValue(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

type RecoverablePublishedObjectIdentity = PublishedSkillObjectIdentity & {
  generation: string
}

function generationNumber(value: string): number {
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error('skill_package_generation_invalid')
  }
  return parsed
}

function assertPublishedObjectIdentity(
  metadata: Record<string, unknown>,
  expected: RecoverablePublishedObjectIdentity
): void {
  const custom = (metadata.metadata ?? {}) as Record<string, unknown>
  if (
    metadata.name !== expected.objectKey ||
    String(metadata.generation ?? '') !== expected.generation ||
    Number(metadata.size) !== expected.compressedBytes ||
    metadata.contentType !== SKILL_PACKAGE_CONTENT_TYPE ||
    metadataValue(custom['archive-sha256']) !== expected.archiveSha256 ||
    metadataValue(custom['package-digest']) !== expected.packageDigest
  ) {
    throw new Error('skill_package_recovery_identity_mismatch')
  }
}

export class GcsSkillPackageObjectStore implements SkillPackageObjectStore {
  constructor(
    private readonly bucketName: string,
    private readonly storage = new Storage({
      retryOptions: { totalTimeout: 60, maxRetryDelay: 10, maxRetries: 3 }
    })
  ) {}

  async createUploadPolicy(input: {
    uploadId: string
    archiveSha256: string
    compressedBytes: number
    expiresAt: Date
  }): Promise<SkillUploadPolicy> {
    const objectKey = this.uploadObjectKey(input.uploadId)
    try {
      const [policy] = await this.storage
        .bucket(this.bucketName)
        .file(objectKey)
        .generateSignedPostPolicyV4({
          expires: input.expiresAt,
          fields: {
            'Content-Type': SKILL_PACKAGE_CONTENT_TYPE,
            'x-goog-meta-upload-id': input.uploadId,
            'x-goog-meta-archive-sha256': input.archiveSha256
          },
          conditions: [
            ['content-length-range', input.compressedBytes, input.compressedBytes]
          ]
        })
      return {
        url: policy.url,
        fields: policy.fields,
        objectKey,
        expiresAt: input.expiresAt.toISOString()
      }
    } catch {
      throw new Error('skill_package_signing_failed')
    }
  }

  async readUploadObject(uploadId: string): Promise<SkillUploadObject | null> {
    const objectKey = this.uploadObjectKey(uploadId)
    try {
      const [metadata] = await this.storage
        .bucket(this.bucketName)
        .file(objectKey)
        .getMetadata()
      if (!metadata.generation)
        throw new Error('skill_upload_generation_missing')
      const custom = metadata.metadata ?? {}
      return {
        objectKey,
        generation: String(metadata.generation),
        compressedBytes: Number(metadata.size),
        contentType: metadata.contentType ?? '',
        uploadId: metadataValue(custom['upload-id']),
        archiveSha256: metadataValue(custom['archive-sha256'])
      }
    } catch (error) {
      if (isGcsError(error, 404)) return null
      throw error
    }
  }

  createUploadReadStream(upload: SkillUploadObject): Readable {
    return this.storage
      .bucket(this.bucketName)
      .file(upload.objectKey, { generation: upload.generation })
      .createReadStream({ validation: 'crc32c' })
  }

  async publishUpload(input: {
    upload: SkillUploadObject
    ownerTenantId: string
    archiveSha256: string
    packageDigest: string
  }): Promise<PublishedSkillObject> {
    const objectKey = this.publicationObjectKey(
      input.ownerTenantId,
      input.archiveSha256
    )
    const bucket = this.storage.bucket(this.bucketName)
    const source = bucket.file(input.upload.objectKey, {
      generation: input.upload.generation
    })
    const destination = bucket.file(objectKey)
    try {
      const [published] = await source.copy(destination, {
        preconditionOpts: { ifGenerationMatch: 0 },
        contentType: SKILL_PACKAGE_CONTENT_TYPE,
        metadata: {
          'archive-sha256': input.archiveSha256,
          'package-digest': input.packageDigest
        }
      })
      const [metadata] = await published.getMetadata()
      if (!metadata.generation)
        throw new Error('skill_package_generation_missing')
      return { objectKey, generation: String(metadata.generation) }
    } catch (error) {
      if (!isGcsError(error, 412)) throw error
      const [metadata] = await destination.getMetadata()
      if (!metadata.generation) {
        throw new Error('skill_package_existing_object_identity_mismatch')
      }
      try {
        assertPublishedObjectIdentity(metadata as Record<string, unknown>, {
          objectKey,
          generation: String(metadata.generation),
          archiveSha256: input.archiveSha256,
          packageDigest: input.packageDigest,
          compressedBytes: input.upload.compressedBytes
        })
      } catch {
        throw new Error('skill_package_existing_object_identity_mismatch')
      }
      return { objectKey, generation: String(metadata.generation) }
    }
  }

  publicationObjectKey(ownerTenantId: string, archiveSha256: string): string {
    if (!ownerTenantId || ownerTenantId.length > 256) {
      throw new Error('skill_package_tenant_invalid')
    }
    if (!/^[a-f0-9]{64}$/.test(archiveSha256)) {
      throw new Error('skill_package_archive_digest_invalid')
    }
    const tenantHash = createHash('sha256').update(ownerTenantId).digest('hex')
    return `packages/v1/tenants/${tenantHash}/sha256/${archiveSha256.slice(0, 2)}/${archiveSha256}/package.tar.gz`
  }

  async readPublishedObject(
    input: PublishedSkillObjectIdentity
  ): Promise<PublishedSkillObject | null> {
    try {
      const [metadata] = await this.storage
        .bucket(this.bucketName)
        .file(input.objectKey)
        .getMetadata()
      if (!metadata.generation) throw new Error('skill_package_generation_missing')
      assertPublishedObjectIdentity(metadata as Record<string, unknown>, {
        ...input,
        generation: String(metadata.generation)
      })
      return { objectKey: input.objectKey, generation: String(metadata.generation) }
    } catch (error) {
      if (isGcsError(error, 404)) return null
      throw error
    }
  }

  async deleteUpload(upload: SkillUploadObject): Promise<void> {
    try {
      await this.storage
        .bucket(this.bucketName)
        .file(upload.objectKey, { generation: upload.generation })
        .delete({ ifGenerationMatch: upload.generation })
    } catch (error) {
      if (!isGcsError(error, 404) && !isGcsError(error, 412)) throw error
    }
  }

  async createDownloadGrant(input: {
    objectKey: string
    generation: string
    filename: string
    expiresAt: Date
  }): Promise<string> {
    try {
      const [url] = await this.storage
        .bucket(this.bucketName)
        .file(input.objectKey, { generation: input.generation })
        .getSignedUrl({
          version: 'v4',
          action: 'read',
          expires: input.expiresAt,
          responseType: SKILL_PACKAGE_CONTENT_TYPE,
          responseDisposition: `attachment; filename="${input.filename.replace(/["\\]/g, '_')}"`
        })
      return url
    } catch {
      throw new Error('skill_package_signing_failed')
    }
  }

  async deletePublishedObject(input: {
    objectKey: string
    generation: string
  }): Promise<void> {
    try {
      await this.storage
        .bucket(this.bucketName)
        .file(input.objectKey, { generation: input.generation })
        .delete({ ifGenerationMatch: input.generation })
    } catch (error) {
      if (!isGcsError(error, 404)) throw error
    }
  }

  async inspectPublishedObjectRecovery(
    input: RecoverablePublishedObjectIdentity
  ): Promise<{ state: 'live' | 'soft-deleted'; generation: string }> {
    const bucket = this.storage.bucket(this.bucketName)
    try {
      const [live] = await bucket.file(input.objectKey).getMetadata()
      assertPublishedObjectIdentity(live as Record<string, unknown>, {
        ...input,
        generation: String(live.generation ?? '')
      })
      return { state: 'live', generation: String(live.generation) }
    } catch (error) {
      if (!isGcsError(error, 404)) throw error
    }
    try {
      const [deletedFiles] = await bucket.getFiles({
        prefix: input.objectKey,
        softDeleted: true
      })
      const deletedFile = deletedFiles.find(
        (file) =>
          file.name === input.objectKey &&
          String(file.metadata.generation ?? '') === input.generation
      )
      if (!deletedFile)
        throw new Error('skill_package_recovery_source_not_found')
      const deleted = deletedFile.metadata
      assertPublishedObjectIdentity(deleted as Record<string, unknown>, input)
      if (!deleted.softDeleteTime)
        throw new Error('skill_package_recovery_source_not_deleted')
      return { state: 'soft-deleted', generation: input.generation }
    } catch (error) {
      if (isGcsError(error, 404))
        throw new Error('skill_package_recovery_source_not_found')
      throw error
    }
  }

  async restorePublishedObject(
    input: RecoverablePublishedObjectIdentity
  ): Promise<PublishedSkillObjectRecovery> {
    const bucket = this.storage.bucket(this.bucketName)
    if ((await this.inspectPublishedObjectRecovery(input)).state === 'live') {
      const [metadata] = await bucket.file(input.objectKey).getMetadata()
      return {
        objectKey: input.objectKey,
        generation: String(metadata.generation),
        alreadyLive: true
      }
    }
    await bucket.file(input.objectKey).restore({
      generation: generationNumber(input.generation),
      ifGenerationMatch: 0,
      projection: 'noAcl'
    })
    const [metadata] = await bucket.file(input.objectKey).getMetadata()
    const generation = String(metadata.generation ?? '')
    try {
      assertPublishedObjectIdentity(metadata as Record<string, unknown>, {
        ...input,
        generation
      })
    } catch (error) {
      await bucket
        .file(input.objectKey, { generation: generationNumber(generation) })
        .delete({ ifGenerationMatch: generation })
        .catch(() => undefined)
      throw error
    }
    return { objectKey: input.objectKey, generation, alreadyLive: false }
  }

  private uploadObjectKey(uploadId: string): string {
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(uploadId))
      throw new Error('skill_upload_id_invalid')
    return `uploads/${uploadId}/package.tar.gz`
  }

}
