import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import type { ApiConfig } from '../config.js'
import type { ArtifactMetadata, PublicArtifactMetadata } from './artifact-metadata.js'
import { toPublicMetadata } from './artifact-metadata.js'
import {
  artifactCreateIdempotencyStorageKey,
  artifactCreateRequestDigest,
  normalizeIdempotencyKey,
  type ArtifactCreateIdempotencyRecord,
  type StoredArtifactCreateResult
} from './artifact-create-idempotency.js'
import {
  renderArtifactContent,
  resolveArtifactSource,
  supportedArtifactTypesLabel
} from './artifact-rendering.js'
import {
  ArtifactStoreConflictError,
  ArtifactStoreCursorError,
  type ArtifactStore
} from './artifact-store.js'
import { isArtifactSlug } from './artifact-slug.js'

const ARTIFACT_FILE_NAME_MAX_BYTES = 255
const IDEMPOTENCY_CAS_ATTEMPTS = 6

export type ArtifactWriteInput = {
  readonly content: string
  readonly contentType?: string
  readonly fileName?: string
  readonly title?: string
}

export type ArtifactOwner = {
  readonly userId: string
  readonly profileId: string
  readonly orgId?: string
}

export type OwnedArtifact = {
  readonly artifact: PublicArtifactMetadata
  readonly shareUrl: string
}

export type ArtifactListResult = {
  readonly artifacts: readonly OwnedArtifact[]
  readonly nextCursor?: string
}

export type ArtifactCreateResult = StoredArtifactCreateResult

export type ArtifactUpdateResult = {
  readonly artifact: PublicArtifactMetadata
  readonly shareUrl: string
}

type ResumedArtifactCreate = {
  readonly editToken: string
  readonly keyHash: string
  readonly requestDigest: string
  readonly slug: string
  readonly timestamps: { readonly createdAt: string; readonly expiresAt: string }
}

export class ArtifactError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string
  ) {
    super(message)
  }
}

export class ArtifactService {
  constructor(
    private readonly config: ApiConfig,
    private readonly store: ArtifactStore
  ) {}

  async create(
    input: ArtifactWriteInput,
    owner: ArtifactOwner,
    idempotencyKey?: string
  ): Promise<ArtifactCreateResult> {
    if (!idempotencyKey) {
      return this.commitCreate(input, owner, this.renderAndValidate(input))
    }

    let normalizedKey: string
    try {
      normalizedKey = normalizeIdempotencyKey(idempotencyKey)
    } catch (error) {
      throw new ArtifactError(
        400,
        'invalid_idempotency_key',
        error instanceof Error ? error.message : 'Idempotency-Key is invalid.'
      )
    }
    return this.createIdempotently(
      input,
      owner,
      artifactCreateIdempotencyStorageKey(normalizedKey),
      artifactCreateRequestDigest(input)
    )
  }

  async list(owner: ArtifactOwner, cursor?: string): Promise<ArtifactListResult> {
    let page
    try {
      page = await this.store.listMetadata(owner.userId, cursor)
    } catch (error) {
      if (error instanceof ArtifactStoreCursorError) {
        throw new ArtifactError(400, 'invalid_cursor', 'Artifact cursor is invalid.')
      }
      throw error
    }
    return {
      artifacts: page.metadata.map((artifact) => ({
        artifact: toPublicMetadata(artifact),
        shareUrl: this.shareUrl(artifact.slug)
      })),
      ...(page.nextCursor ? { nextCursor: page.nextCursor } : {})
    }
  }

  private async createIdempotently(
    input: ArtifactWriteInput,
    owner: ArtifactOwner,
    keyHash: string,
    requestDigest: string
  ): Promise<ArtifactCreateResult> {
    let rendered: ReturnType<ArtifactService['renderAndValidate']> | undefined
    for (let attempt = 0; attempt < IDEMPOTENCY_CAS_ATTEMPTS; attempt += 1) {
      let existing = await this.readCreateIdempotency(owner.userId, keyHash)
      if (!existing) {
        rendered ??= this.renderAndValidate(input)
        const now = new Date()
        const pending: ArtifactCreateIdempotencyRecord = {
          version: 1,
          status: 'pending',
          requestDigest,
          slug: newSlug(),
          editToken: newEditToken(),
          createdAt: now.toISOString(),
          expiresAt: expiresAt(now, this.config.artifactTtlHours)
        }
        if (!(await this.store.writeCreateIdempotency(owner.userId, keyHash, pending, null))) {
          continue
        }
        existing = await this.readCreateIdempotency(owner.userId, keyHash)
        if (!existing) continue
      }

      if (Date.parse(existing.record.expiresAt) <= Date.now()) {
        await this.store.deleteCreateIdempotency(owner.userId, keyHash, existing.revision)
        continue
      }
      this.assertIdempotencyRequest(existing.record, requestDigest)
      if (existing.record.status === 'complete') {
        return existing.record.result
      }

      rendered ??= this.renderAndValidate(input)
      const result = await this.commitCreate(input, owner, rendered, {
        editToken: existing.record.editToken,
        keyHash,
        requestDigest,
        slug: existing.record.slug,
        timestamps: {
          createdAt: existing.record.createdAt,
          expiresAt: existing.record.expiresAt
        }
      })
      const complete: ArtifactCreateIdempotencyRecord = {
        ...existing.record,
        status: 'complete',
        result
      }
      if (
        await this.store.writeCreateIdempotency(owner.userId, keyHash, complete, existing.revision)
      ) {
        return result
      }
    }
    throw new ArtifactError(
      409,
      'idempotency_conflict',
      'Artifact creation is already being finalized. Retry the request.'
    )
  }

  private async commitCreate(
    input: ArtifactWriteInput,
    owner: ArtifactOwner,
    rendered: ReturnType<ArtifactService['renderAndValidate']>,
    resume?: ResumedArtifactCreate
  ): Promise<ArtifactCreateResult> {
    const slug = resume?.slug ?? newSlug()
    const editToken = resume?.editToken ?? newEditToken()
    const now = new Date()
    const metadata: ArtifactMetadata = {
      version: 1,
      slug,
      title: normalizeTitle(input.title),
      originalFileName: normalizeFileName(input.fileName),
      sourceContentType: rendered.sourceContentType,
      renderedContentType: 'text/html',
      createdAt: resume?.timestamps.createdAt ?? now.toISOString(),
      updatedAt: now.toISOString(),
      expiresAt: resume?.timestamps.expiresAt ?? expiresAt(now, this.config.artifactTtlHours),
      byteSize: Buffer.byteLength(rendered.html, 'utf8'),
      ownerUserId: owner.userId,
      ownerProfileId: owner.profileId,
      ...(owner.orgId ? { ownerOrgId: owner.orgId } : {}),
      ...(resume
        ? {
            createIdempotencyKeyHash: resume.keyHash,
            createRequestDigest: resume.requestDigest
          }
        : {}),
      editTokenHash: hashEditToken(editToken),
      deletedAt: null
    }

    if (!(await this.store.write(slug, rendered.html, metadata, null))) {
      const committed = resume ? await this.store.readMetadata(slug) : null
      if (!resume || !committed || !matchesResumedCreate(committed, owner, resume)) {
        throw new ArtifactError(409, 'artifact_conflict', 'Artifact changed while it was created.')
      }
      await this.store.syncOwnerIndex(committed)
      return {
        artifact: toPublicMetadata(committed),
        editToken,
        shareUrl: this.shareUrl(slug)
      }
    }

    return {
      artifact: toPublicMetadata(metadata),
      editToken,
      shareUrl: this.shareUrl(slug)
    }
  }

  async update(
    slug: string,
    owner: ArtifactOwner,
    editToken: string,
    input: ArtifactWriteInput
  ): Promise<ArtifactUpdateResult> {
    this.assertSlug(slug)
    const existing = await this.requireMutable(slug)
    this.assertOwner(existing.metadata, owner)
    this.assertCanEdit(existing.metadata, editToken)

    const now = new Date()
    const rendered = this.renderAndValidate(input)
    const metadata: ArtifactMetadata = {
      ...existing.metadata,
      title: normalizeTitle(input.title) ?? existing.metadata.title,
      originalFileName: normalizeFileName(input.fileName) ?? existing.metadata.originalFileName,
      sourceContentType: rendered.sourceContentType,
      updatedAt: now.toISOString(),
      expiresAt: expiresAt(now, this.config.artifactTtlHours),
      byteSize: Buffer.byteLength(rendered.html, 'utf8'),
      deletedAt: null
    }

    if (!(await this.store.write(slug, rendered.html, metadata, existing.revision))) {
      throw new ArtifactError(409, 'artifact_conflict', 'Artifact changed while it was updated.')
    }

    return {
      artifact: toPublicMetadata(metadata),
      shareUrl: this.shareUrl(slug)
    }
  }

  async delete(slug: string, owner: ArtifactOwner, editToken?: string): Promise<void> {
    this.assertSlug(slug)
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const existing = await this.requireMutable(slug)
      if (existing.metadata.ownerUserId) {
        this.assertOwner(existing.metadata, owner)
      } else {
        this.assertCanEdit(existing.metadata, editToken ?? '')
      }
      if (existing.metadata.deletedAt) {
        await this.store.syncOwnerIndex(existing.metadata)
        return
      }

      const deleted = await this.store.writeMetadata(
        slug,
        {
          ...existing.metadata,
          deletedAt: new Date().toISOString()
        },
        existing.revision
      )
      if (deleted) {
        return
      }
    }
    throw new ArtifactError(409, 'artifact_conflict', 'Artifact changed while it was deleted.')
  }

  async read(slug: string): Promise<{ metadata: PublicArtifactMetadata; html: string }> {
    this.assertSlug(slug)
    const existing = await this.requireExisting(slug)
    this.assertViewable(existing.metadata)

    return {
      metadata: toPublicMetadata(existing.metadata),
      html: existing.html
    }
  }

  async readMetadata(slug: string): Promise<PublicArtifactMetadata> {
    this.assertSlug(slug)
    const metadata = await this.store.readMetadata(slug)
    if (!metadata) {
      throw new ArtifactError(404, 'artifact_not_found', 'Artifact was not found.')
    }
    this.assertViewable(metadata)
    return toPublicMetadata(metadata)
  }

  shareUrl(slug: string): string {
    this.assertSlug(slug)
    return `${this.config.shareBaseUrl.replace(/\/$/, '')}/a/${slug}`
  }

  private assertSlug(slug: string): void {
    if (!isArtifactSlug(slug)) {
      throw new ArtifactError(400, 'invalid_artifact_id', 'Artifact id is invalid.')
    }
  }

  private renderAndValidate(input: ArtifactWriteInput) {
    if (typeof input.content !== 'string' || input.content.length === 0) {
      throw new ArtifactError(400, 'invalid_content', 'Artifact content is required.')
    }

    const inputByteSize = Buffer.byteLength(input.content, 'utf8')
    if (inputByteSize > this.config.artifactMaxBytes) {
      throw new ArtifactError(413, 'artifact_too_large', 'Artifact exceeds the maximum size.')
    }

    // Keep uploads to simple self-contained HTML/Markdown until folder assets are designed.
    const source = resolveArtifactSource(input.contentType, normalizeOptionalString(input.fileName))
    if (!source) {
      throw new ArtifactError(
        415,
        'unsupported_artifact_type',
        `Upload ${supportedArtifactTypesLabel()} files only.`
      )
    }

    const rendered = renderArtifactContent(input.content, source)
    const byteSize = Buffer.byteLength(rendered.html, 'utf8')

    if (byteSize > this.config.artifactMaxBytes) {
      throw new ArtifactError(413, 'artifact_too_large', 'Artifact exceeds the maximum size.')
    }

    return rendered
  }

  private async requireExisting(slug: string) {
    const existing = await this.store.read(slug)
    if (!existing) {
      throw new ArtifactError(404, 'artifact_not_found', 'Artifact was not found.')
    }
    return existing
  }

  private async requireMutable(slug: string) {
    let existing
    try {
      existing = await this.store.readForMutation(slug)
    } catch (error) {
      if (error instanceof ArtifactStoreConflictError) {
        throw new ArtifactError(409, 'artifact_conflict', 'Artifact changed while it was read.')
      }
      throw error
    }
    if (!existing) {
      throw new ArtifactError(404, 'artifact_not_found', 'Artifact was not found.')
    }
    return existing
  }

  private assertViewable(metadata: ArtifactMetadata): void {
    if (metadata.deletedAt) {
      throw new ArtifactError(404, 'artifact_deleted', 'Artifact was deleted.')
    }

    if (Date.parse(metadata.expiresAt) <= Date.now()) {
      throw new ArtifactError(410, 'artifact_expired', 'Artifact expired.')
    }
  }

  private assertCanEdit(metadata: ArtifactMetadata, editToken: string): void {
    if (metadata.deletedAt) {
      throw new ArtifactError(404, 'artifact_deleted', 'Artifact was deleted.')
    }

    if (!isMatchingEditToken(editToken, metadata.editTokenHash)) {
      throw new ArtifactError(403, 'invalid_edit_token', 'Edit token is invalid.')
    }
  }

  private assertOwner(metadata: ArtifactMetadata, owner: ArtifactOwner): void {
    if (metadata.ownerUserId && metadata.ownerUserId !== owner.userId) {
      throw new ArtifactError(403, 'artifact_owner_mismatch', 'Artifact belongs to another account.')
    }
  }

  private assertIdempotencyRequest(
    record: ArtifactCreateIdempotencyRecord,
    requestDigest: string
  ): void {
    if (record.requestDigest !== requestDigest) {
      throw new ArtifactError(
        409,
        'idempotency_key_reused',
        'Idempotency-Key was already used with a different artifact request.'
      )
    }
  }

  private async readCreateIdempotency(ownerUserId: string, keyHash: string) {
    try {
      return await this.store.readCreateIdempotency(ownerUserId, keyHash)
    } catch (error) {
      if (error instanceof ArtifactStoreConflictError) {
        throw new ArtifactError(
          409,
          'idempotency_conflict',
          'Artifact creation is already being finalized. Retry the request.'
        )
      }
      throw error
    }
  }
}

function matchesResumedCreate(
  metadata: ArtifactMetadata,
  owner: ArtifactOwner,
  resume: ResumedArtifactCreate
): boolean {
  return (
    metadata.ownerUserId === owner.userId &&
    metadata.createIdempotencyKeyHash === resume.keyHash &&
    metadata.createRequestDigest === resume.requestDigest
  )
}

function newSlug(): string {
  return randomBytes(9).toString('base64url')
}

function newEditToken(): string {
  return `ocet_${randomBytes(24).toString('base64url')}`
}

function hashEditToken(editToken: string): string {
  return createHash('sha256').update(editToken).digest('hex')
}

function isMatchingEditToken(editToken: string, expectedHash: string): boolean {
  const actual = Buffer.from(hashEditToken(editToken), 'hex')
  const expected = Buffer.from(expectedHash, 'hex')
  return actual.length === expected.length && timingSafeEqual(actual, expected)
}

function expiresAt(now: Date, ttlHours: number): string {
  return new Date(now.getTime() + ttlHours * 60 * 60 * 1000).toISOString()
}

function normalizeTitle(title: string | undefined): string | null {
  const normalized = normalizeOptionalString(title)
  return normalized ? normalized.slice(0, 160) : null
}

function normalizeFileName(fileName: string | undefined): string | null {
  const normalized = normalizeOptionalString(fileName)
  if (normalized && Buffer.byteLength(normalized, 'utf8') > ARTIFACT_FILE_NAME_MAX_BYTES) {
    throw new ArtifactError(400, 'invalid_file_name', 'Artifact file name is too long.')
  }
  return normalized
}

function normalizeOptionalString(value: string | undefined): string | null {
  const normalized = value?.trim()
  return normalized ? normalized : null
}
