import { createHash, randomUUID } from 'node:crypto'
import type { ApiConfig } from '../config.js'
import type {
  PublishedSkillVersion,
  ResolvedSkillShare,
  SkillPackageDetails,
  SkillPackageRepository,
  SkillPrincipal
} from './skill-package-repository.js'
import {
  SKILL_PACKAGE_CONTENT_TYPE,
  type PublishedSkillObject,
  type SkillPackageObjectStore
} from './skill-package-object-store.js'
import { cloudSkillManifestDigest, validateCloudSkillPackage } from './skill-package-validation.js'

const DEFAULT_FINALIZATION_TIMEOUT_MS = 60_000
const UPLOAD_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60_000
const SHARE_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60_000
const PUBLICATION_SETTLEMENT_GRACE_MS = 15 * 60_000

export class SkillPackageApiError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

function idempotentResourceId(
  prefix: string,
  principal: SkillPrincipal,
  key: string | undefined
): string | undefined {
  if (!key) return undefined
  const digest = createHash('sha256')
    .update(`${prefix}\0${principal.tenantId}\0${principal.userId}\0${key}`)
    .digest('hex')
  return `${prefix}_${digest.slice(0, 48)}`
}

class FinalizationLane {
  private active = 0

  constructor(private readonly maximum: number) {}

  tryAcquire(): (() => void) | null {
    if (this.active >= this.maximum) return null
    this.active += 1
    let released = false
    return () => {
      if (released) return
      released = true
      this.active -= 1
    }
  }
}

function failureCategory(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  return /^[a-z0-9_]{1,80}$/.test(message) ? message : 'skill_package_finalize_failed'
}

class FinalizationDeadline {
  readonly signal: AbortSignal
  readonly expiresAt: number
  private readonly controller = new AbortController()
  private readonly timer: NodeJS.Timeout

  constructor(timeoutMs: number) {
    this.expiresAt = Date.now() + timeoutMs
    this.signal = this.controller.signal
    this.timer = setTimeout(
      () => this.controller.abort(new Error('skill_finalize_timeout')),
      timeoutMs
    )
    this.timer.unref()
  }

  async run<T>(
    operation: () => Promise<T>,
    onStart?: (pending: Promise<T>) => void
  ): Promise<T> {
    if (this.signal.aborted) throw this.signal.reason
    const pending = operation()
    onStart?.(pending)
    return new Promise<T>((resolve, reject) => {
      const onAbort = (): void => reject(this.signal.reason)
      this.signal.addEventListener('abort', onAbort, { once: true })
      pending.then(resolve, reject).finally(() => {
        this.signal.removeEventListener('abort', onAbort)
      })
    })
  }

  close(): void {
    clearTimeout(this.timer)
  }
}

export type SkillPackageServiceOptions = {
  finalizationTimeoutMs?: number
  now?: () => number
  validatePackage?: typeof validateCloudSkillPackage
}

export class SkillPackageService {
  private readonly finalizationLane: FinalizationLane
  private readonly finalizationTimeoutMs: number
  private readonly now: () => number
  private readonly validatePackage: typeof validateCloudSkillPackage
  private reconciliation: Promise<number> | null = null

  constructor(
    private readonly config: ApiConfig,
    private readonly repository: SkillPackageRepository,
    private readonly objects: SkillPackageObjectStore,
    options: SkillPackageServiceOptions = {}
  ) {
    this.finalizationLane = new FinalizationLane(config.skillPackageFinalizeConcurrency)
    this.finalizationTimeoutMs = options.finalizationTimeoutMs ?? DEFAULT_FINALIZATION_TIMEOUT_MS
    this.now = options.now ?? Date.now
    this.validatePackage = options.validatePackage ?? validateCloudSkillPackage
  }

  async consumeRateLimit(
    principal: SkillPrincipal,
    operation: string,
    maximum: number,
    windowMs: number
  ): Promise<boolean> {
    const subjectHash = createHash('sha256')
      .update(`${principal.tenantId}\0${principal.userId}`)
      .digest('hex')
    return this.repository.consumeRateLimit({ subjectHash, operation, maximum, windowMs })
  }

  async consumeAnonymousRateLimit(
    subject: string,
    operation: string,
    maximum: number,
    windowMs: number
  ): Promise<boolean> {
    const subjectHash = createHash('sha256').update(`anonymous\0${subject}`).digest('hex')
    return this.repository.consumeRateLimit({ subjectHash, operation, maximum, windowMs })
  }

  async createUpload(input: {
    principal: SkillPrincipal
    expectedArchiveSha256: string
    expectedCompressedBytes: number
    idempotencyKey?: string
  }) {
    const uploadId =
      idempotentResourceId('upl', input.principal, input.idempotencyKey) ?? randomUUID()
    const expiresAt = new Date(Date.now() + this.config.skillPackageUploadTtlSeconds * 1000)
    const upload = await this.repository.createUpload(
      {
        id: uploadId,
        ownerTenantId: input.principal.tenantId,
        ownerUserId: input.principal.userId,
        quarantineKey: `uploads/${uploadId}/package.tar.gz`,
        expectedArchiveSha256: input.expectedArchiveSha256,
        expectedCompressedBytes: input.expectedCompressedBytes,
        expiresAt: expiresAt.getTime()
      },
      {
        maximumPendingUploadsPerUser: this.config.skillPackageMaxPendingUploadsPerUser,
        maximumStoredBytesPerTenant: this.config.skillPackageMaxStoredBytesPerTenant
      }
    )
    const effectiveExpiry = new Date(upload.expiresAt)
    if (effectiveExpiry.getTime() <= Date.now()) {
      throw new SkillPackageApiError(409, 'skill_upload_expired', 'Upload grant expired.')
    }
    const policy = await this.objects.createUploadPolicy({
      uploadId,
      archiveSha256: input.expectedArchiveSha256,
      compressedBytes: input.expectedCompressedBytes,
      expiresAt: effectiveExpiry
    })
    return { id: uploadId, policy }
  }

  async finalizeUpload(input: {
    uploadId: string
    principal: SkillPrincipal
    releaseNotes: string
  }): Promise<PublishedSkillVersion> {
    const releaseLane = this.finalizationLane.tryAcquire()
    if (!releaseLane) {
      throw new SkillPackageApiError(503, 'skill_finalize_busy', 'Package finalization is busy.')
    }
    const deadline = new FinalizationDeadline(this.finalizationTimeoutMs)
    let claimed = false
    const publication: { pending: Promise<PublishedSkillObject> | null } = {
      pending: null
    }
    try {
      const claim = await deadline.run(() =>
        this.repository.claimUpload(input.uploadId, input.principal)
      )
      if (!claim) {
        throw new SkillPackageApiError(404, 'skill_upload_not_found', 'Upload is unavailable.')
      }
      if (claim.kind === 'complete') return claim.version
      if (claim.kind === 'busy') {
        throw new SkillPackageApiError(503, 'skill_finalize_busy', 'Package finalization is busy.')
      }
      const upload = claim.upload
      claimed = true
      const object = await deadline.run(() => this.objects.readUploadObject(input.uploadId))
      if (
        !object ||
        object.objectKey !== upload.quarantineKey ||
        object.contentType !== SKILL_PACKAGE_CONTENT_TYPE ||
        object.uploadId !== upload.id ||
        object.archiveSha256 !== upload.expectedArchiveSha256 ||
        object.compressedBytes !== upload.expectedCompressedBytes ||
        object.compressedBytes > this.config.skillPackageMaxCompressedBytes
      ) {
        throw new Error('skill_upload_object_mismatch')
      }
      const validated = await this.validatePackage({
        source: this.objects.createUploadReadStream(object),
        maximumCompressedBytes: this.config.skillPackageMaxCompressedBytes,
        signal: deadline.signal
      })
      if (
        validated.archiveSha256 !== upload.expectedArchiveSha256 ||
        validated.compressedBytes !== upload.expectedCompressedBytes
      ) {
        throw new Error('skill_upload_archive_identity_mismatch')
      }
      const packageDigest = cloudSkillManifestDigest(validated.manifest)
      const objectKey = this.objects.publicationObjectKey(
        upload.ownerTenantId,
        validated.archiveSha256
      )
      await deadline.run(() =>
        this.repository.reservePublication({
          upload,
          principal: input.principal,
          manifest: validated.manifest,
          objectKey,
          archiveSha256: validated.archiveSha256,
          compressedBytes: validated.compressedBytes,
          extractedBytes: validated.extractedBytes,
          maximumStoredBytesPerTenant: this.config.skillPackageMaxStoredBytesPerTenant,
          deadlineAt: deadline.expiresAt
        })
      )
      const published = await deadline.run(
        () =>
          this.objects.publishUpload({
            upload: object,
            ownerTenantId: upload.ownerTenantId,
            archiveSha256: validated.archiveSha256,
            packageDigest
          }),
        (pending) => {
          publication.pending = pending
        }
      )
      publication.pending = null
      if (published.objectKey !== objectKey) {
        throw new Error('skill_publication_object_mismatch')
      }
      await deadline.run(() =>
        this.repository.recordPublicationCopy({
          uploadId: upload.id,
          objectKey: published.objectKey,
          generation: published.generation,
          deadlineAt: deadline.expiresAt
        })
      )
      const version = await deadline.run(() =>
        this.repository.publishVersion({
          upload,
          principal: input.principal,
          manifest: validated.manifest,
          objectKey: published.objectKey,
          generation: published.generation,
          archiveSha256: validated.archiveSha256,
          compressedBytes: validated.compressedBytes,
          extractedBytes: validated.extractedBytes,
          releaseNotes: input.releaseNotes,
          maximumPackagesPerTenant: this.config.skillPackageMaxPackagesPerTenant,
          deadlineAt: deadline.expiresAt
        })
      )
      await deadline.run(() => this.objects.deleteUpload(object)).catch(() => undefined)
      return version
    } catch (error) {
      if (claimed) {
        if (deadline.signal.aborted) {
          void publication.pending?.catch(() => undefined)
          publication.pending = null
          await this.repository.settleTimedOutUpload(input.uploadId).catch(() => undefined)
          throw new SkillPackageApiError(
            503,
            'skill_finalize_timeout',
            'Package finalization timed out.'
          )
        }
        if (error instanceof Error && error.message === 'skill_package_object_deleting') {
          await this.repository.releaseUploadClaim(input.uploadId).catch(() => undefined)
          throw new SkillPackageApiError(
            503,
            'skill_finalize_busy',
            'Package finalization is busy.'
          )
        }
        await this.repository
          .markUploadFailed(input.uploadId, failureCategory(error))
          .catch(() => undefined)
      }
      throw error
    } finally {
      deadline.close()
      releaseLane()
    }
  }

  createShare(input: {
    packageId: string
    pinnedVersionId?: string
    expiresAt?: number
    principal: SkillPrincipal
    idempotencyKey?: string
  }): Promise<string> {
    return this.repository.createShare({
      ...input,
      shareId: idempotentResourceId('shr', input.principal, input.idempotencyKey)
    })
  }

  resolveShare(shareId: string, versionId?: string): Promise<ResolvedSkillShare | null> {
    return this.repository.resolveShare(shareId, versionId)
  }

  listOwnedShares(principal: SkillPrincipal) {
    return this.repository.listOwnedShares(principal)
  }

  revokeShare(shareId: string, principal: SkillPrincipal): Promise<boolean> {
    return this.repository.revokeShare(shareId, principal)
  }

  getPackageDetails(
    packageId: string,
    principal: SkillPrincipal
  ): Promise<SkillPackageDetails | null> {
    return this.repository.getPackageDetails(packageId, principal)
  }

  resolvePackageVersion(
    packageId: string,
    versionId: string,
    principal: SkillPrincipal
  ): Promise<PublishedSkillVersion | null> {
    return this.repository.resolvePackageVersion(packageId, versionId, principal)
  }

  async deleteVersion(input: {
    packageId: string
    versionId: string
    principal: SkillPrincipal
  }): Promise<boolean> {
    const objects = await this.repository.deleteVersion(input)
    if (!objects) return false
    await this.deleteUnreferencedObjects(objects)
    return true
  }

  async deletePackage(input: { packageId: string; principal: SkillPrincipal }): Promise<boolean> {
    const objects = await this.repository.deletePackage(input)
    if (!objects) return false
    await this.deleteUnreferencedObjects(objects)
    return true
  }

  async createDownloadGrant(
    share: PublishedSkillVersion | ResolvedSkillShare
  ): Promise<{ url: string; expiresAt: string }> {
    const expiresAt = new Date(Date.now() + this.config.skillPackageDownloadTtlSeconds * 1000)
    const url = await this.objects.createDownloadGrant({
      objectKey: share.objectKey,
      generation: share.generation,
      filename: `${share.name}-${share.versionId}.tar.gz`,
      expiresAt
    })
    return { url, expiresAt: expiresAt.toISOString() }
  }

  reconcilePendingObjectDeletions(limit = 100): Promise<number> {
    if (this.reconciliation) return this.reconciliation
    this.reconciliation = this.runObjectDeletionReconciliation(limit).finally(() => {
      this.reconciliation = null
    })
    return this.reconciliation
  }

  private async runObjectDeletionReconciliation(limit: number): Promise<number> {
    const repairs = await this.repository.listPublicationRepairs(limit)
    let completed = 0
    for (const intent of repairs) {
      try {
        const published = await this.objects.readPublishedObject({
          objectKey: intent.objectKey,
          archiveSha256: intent.archiveSha256,
          packageDigest: intent.packageDigest,
          compressedBytes: intent.compressedBytes
        })
        if (
          !published &&
          this.now() < intent.createdAt + PUBLICATION_SETTLEMENT_GRACE_MS
        ) {
          continue
        }
        await this.repository.finishPublicationRepair({ intent, published })
        completed += 1
      } catch {
        // Identity mismatches stay quota-visible for operator recovery.
      }
    }
    const objects = await this.repository.listPendingObjectDeletions(limit)
    for (const object of objects) {
      if (!(await this.repository.claimObjectDeletion(object))) continue
      try {
        await this.objects.deletePublishedObject(object)
        await this.repository.markObjectDeleted(object)
        completed += 1
      } catch {
        await this.repository.releaseObjectDeletion(object).catch(() => undefined)
      }
    }
    completed += await this.repository.pruneUploadHistory({
      deleteBefore: this.now() - UPLOAD_HISTORY_RETENTION_MS,
      limit
    })
    completed += await this.repository.pruneShareHistory({
      deleteBefore: this.now() - SHARE_HISTORY_RETENTION_MS,
      limit
    })
    return completed
  }

  private async deleteUnreferencedObjects(
    objects: readonly {
      ownerTenantId: string
      archiveSha256: string
      objectKey: string
      generation: string
    }[]
  ): Promise<void> {
    for (const object of objects) {
      if (!(await this.repository.claimObjectDeletion(object))) continue
      try {
        await this.objects.deletePublishedObject(object)
        await this.repository.markObjectDeleted(object)
      } catch (error) {
        await this.repository.releaseObjectDeletion(object).catch(() => undefined)
        throw error
      }
    }
  }
}
