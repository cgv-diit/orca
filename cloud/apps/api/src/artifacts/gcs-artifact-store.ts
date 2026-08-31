import { Storage } from '@google-cloud/storage'
import { randomBytes } from 'node:crypto'
import type { ArtifactMetadata } from './artifact-metadata.js'
import type { ArtifactCreateIdempotencyRecord } from './artifact-create-idempotency.js'
import {
  ARTIFACT_OWNER_PAGE_SIZE,
  ARTIFACT_OWNER_SCAN_LIMIT,
  ARTIFACT_OWNER_SNAPSHOT_METADATA_KEY,
  artifactOwnerIndexFileName,
  artifactOwnerStorageKey,
  artifactSlugFromOwnerIndexFileName,
  decodeArtifactOwnerSnapshot,
  decodeArtifactOwnerCursor,
  encodeArtifactOwnerSnapshot,
  encodeArtifactOwnerCursor
} from './artifact-owner-index.js'
import {
  artifactContentFileName,
  ArtifactStoreConflictError,
  ArtifactStoreCursorError,
  isListableArtifactMetadata,
  type ArtifactStore,
  type StoredArtifact
} from './artifact-store.js'
import { assertArtifactSlug } from './artifact-slug.js'

const METADATA_READ_CONCURRENCY = 16
const MUTATION_READ_ATTEMPTS = 3

export class GcsArtifactStore implements ArtifactStore {
  private readonly storage = new Storage()

  constructor(private readonly bucketName: string) {}

  async listMetadata(ownerUserId: string, cursor?: string) {
    const after = cursor ? decodeArtifactOwnerCursor(cursor, ownerUserId) : undefined
    if (cursor && !after) {
      throw new ArtifactStoreCursorError('Artifact cursor is invalid.')
    }
    const prefix = this.ownerIndexPrefix(ownerUserId)
    const bucket = this.storage.bucket(this.bucketName)
    const metadata: ArtifactMetadata[] = []
    const now = Date.now()
    let scannedEntries = 0
    let lastPosition: string | undefined
    const [files, nextQuery] = await bucket.getFiles({
      autoPaginate: false,
      delimiter: '/',
      maxResults: ARTIFACT_OWNER_SCAN_LIMIT + 2,
      prefix,
      ...(after ? { startOffset: `${prefix}${after}` } : {})
    })
    const candidates = files
      .map((file) => ({
        file,
        name: file.name.slice(prefix.length),
        slug: artifactSlugFromOwnerIndexFileName(file.name.slice(prefix.length))
      }))
      .filter((entry) => !after || entry.name > after)
    while (
      scannedEntries < Math.min(candidates.length, ARTIFACT_OWNER_SCAN_LIMIT) &&
      metadata.length < ARTIFACT_OWNER_PAGE_SIZE
    ) {
      const batchSize = Math.min(
        METADATA_READ_CONCURRENCY,
        ARTIFACT_OWNER_PAGE_SIZE - metadata.length,
        ARTIFACT_OWNER_SCAN_LIMIT - scannedEntries
      )
      const batchEntries = candidates.slice(scannedEntries, scannedEntries + batchSize)
      const batch = await Promise.all(
        batchEntries.map((entry) =>
          entry.slug ? this.readOwnerIndexMetadata(entry.file, entry.slug) : Promise.resolve(null)
        )
      )
      for (let index = 0; index < batch.length; index += 1) {
        scannedEntries += 1
        lastPosition = batchEntries[index]!.name
        const artifact = batch[index]
        if (artifact && isListableArtifactMetadata(artifact, ownerUserId, now)) {
          metadata.push(artifact)
        }
      }
    }
    const hasMore = scannedEntries < candidates.length || Boolean(nextQuery?.pageToken)
    return {
      metadata,
      ...(hasMore && lastPosition
        ? { nextCursor: encodeArtifactOwnerCursor(ownerUserId, lastPosition) }
        : {})
    }
  }

  async readCreateIdempotency(ownerUserId: string, keyHash: string) {
    const objectName = this.createIdempotencyObjectName(ownerUserId, keyHash)
    for (let attempt = 0; attempt < MUTATION_READ_ATTEMPTS; attempt += 1) {
      const bucket = this.storage.bucket(this.bucketName)
      const file = bucket.file(objectName)
      let revision: string
      try {
        const [objectMetadata] = await file.getMetadata()
        if (!objectMetadata.generation) {
          throw new Error('Artifact idempotency object has no generation.')
        }
        revision = String(objectMetadata.generation)
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
      try {
        const [buffer] = await bucket.file(objectName, { generation: revision }).download()
        return {
          record: JSON.parse(buffer.toString('utf8')) as ArtifactCreateIdempotencyRecord,
          revision
        }
      } catch (error) {
        if (!isNotFound(error)) throw error
      }
    }
    throw new ArtifactStoreConflictError('Artifact idempotency record changed while it was read.')
  }

  async writeCreateIdempotency(
    ownerUserId: string,
    keyHash: string,
    record: ArtifactCreateIdempotencyRecord,
    expectedRevision: string | null
  ): Promise<boolean> {
    try {
      await this.storage
        .bucket(this.bucketName)
        .file(this.createIdempotencyObjectName(ownerUserId, keyHash))
        .save(`${JSON.stringify(record, null, 2)}\n`, {
          contentType: 'application/json; charset=utf-8',
          resumable: false,
          preconditionOpts: { ifGenerationMatch: expectedRevision ?? 0 }
        })
      return true
    } catch (error) {
      if (isPreconditionFailed(error)) return false
      throw error
    }
  }

  async deleteCreateIdempotency(
    ownerUserId: string,
    keyHash: string,
    expectedRevision: string
  ): Promise<boolean> {
    try {
      await this.storage
        .bucket(this.bucketName)
        .file(this.createIdempotencyObjectName(ownerUserId, keyHash))
        .delete({ ifGenerationMatch: expectedRevision })
      return true
    } catch (error) {
      if (isNotFound(error) || isPreconditionFailed(error)) return false
      throw error
    }
  }

  async read(slug: string): Promise<StoredArtifact | null> {
    try {
      const bucket = this.storage.bucket(this.bucketName)
      const [metadataBuffer] = await bucket.file(this.objectName(slug, 'metadata.json')).download()
      const metadata = JSON.parse(metadataBuffer.toString('utf8')) as ArtifactMetadata
      const [htmlBuffer] = await bucket
        .file(this.objectName(slug, artifactContentFileName(metadata)))
        .download()

      return {
        metadata,
        html: htmlBuffer.toString('utf8')
      }
    } catch (error) {
      if (isNotFound(error)) {
        return null
      }
      throw error
    }
  }

  async readMetadata(slug: string): Promise<ArtifactMetadata | null> {
    try {
      const [buffer] = await this.storage
        .bucket(this.bucketName)
        .file(this.objectName(slug, 'metadata.json'))
        .download()
      return JSON.parse(buffer.toString('utf8')) as ArtifactMetadata
    } catch (error) {
      if (isNotFound(error)) {
        return null
      }
      throw error
    }
  }

  async readForMutation(slug: string) {
    for (let attempt = 0; attempt < MUTATION_READ_ATTEMPTS; attempt += 1) {
      const bucket = this.storage.bucket(this.bucketName)
      const metadataFile = bucket.file(this.objectName(slug, 'metadata.json'))
      let revision: string
      try {
        const [objectMetadata] = await metadataFile.getMetadata()
        if (!objectMetadata.generation) {
          throw new Error('Artifact metadata object has no generation.')
        }
        revision = String(objectMetadata.generation)
      } catch (error) {
        if (isNotFound(error)) {
          return null
        }
        throw error
      }
      try {
        const [buffer] = await bucket
          .file(this.objectName(slug, 'metadata.json'), { generation: revision })
          .download()
        return { metadata: JSON.parse(buffer.toString('utf8')) as ArtifactMetadata, revision }
      } catch (error) {
        if (!isNotFound(error)) {
          throw error
        }
      }
    }
    throw new ArtifactStoreConflictError('Artifact metadata changed while it was read.')
  }

  async write(
    slug: string,
    html: string,
    metadata: ArtifactMetadata,
    expectedRevision: string | null
  ): Promise<boolean> {
    const bucket = this.storage.bucket(this.bucketName)
    const contentRevision = newContentRevision()
    const storedMetadata = { ...metadata, contentRevision }
    const contentFile = bucket.file(
      this.objectName(slug, artifactContentFileName(storedMetadata))
    )
    try {
      await contentFile.save(html, {
        contentType: 'text/html; charset=utf-8',
        resumable: false,
        preconditionOpts: { ifGenerationMatch: 0 }
      })
    } catch (error) {
      await contentFile.delete({ ignoreNotFound: true }).catch(() => undefined)
      throw error
    }
    try {
      const committed = await this.writeMetadataWithRevision(
        slug,
        storedMetadata,
        expectedRevision
      )
      if (!committed) {
        await contentFile.delete({ ignoreNotFound: true }).catch(() => undefined)
      }
      return committed
    } catch (error) {
      const published = await this.readMetadata(slug).catch(() => undefined)
      if (published?.contentRevision === contentRevision) {
        await this.syncOwnerIndex(published)
        return true
      }
      if (published && published.contentRevision !== contentRevision) {
        await contentFile.delete({ ignoreNotFound: true }).catch(() => undefined)
      }
      throw error
    }
  }

  writeMetadata(
    slug: string,
    metadata: ArtifactMetadata,
    expectedRevision: string
  ): Promise<boolean> {
    return this.writeMetadataWithRevision(slug, metadata, expectedRevision)
  }

  private async writeMetadataWithRevision(
    slug: string,
    metadata: ArtifactMetadata,
    expectedRevision: string | null
  ): Promise<boolean> {
    const bucket = this.storage.bucket(this.bucketName)
    try {
      await bucket
        .file(this.objectName(slug, 'metadata.json'))
        .save(`${JSON.stringify(metadata, null, 2)}\n`, {
          contentType: 'application/json; charset=utf-8',
          resumable: false,
          preconditionOpts: { ifGenerationMatch: expectedRevision ?? 0 }
        })
    } catch (error) {
      if (isPreconditionFailed(error)) {
        return false
      }
      throw error
    }
    await this.syncOwnerIndex(metadata)
    return true
  }

  async syncOwnerIndex(metadata: ArtifactMetadata): Promise<void> {
    if (!metadata.ownerUserId) return
    const ownerIndexFile = this.storage
      .bucket(this.bucketName)
      .file(`${this.ownerIndexPrefix(metadata.ownerUserId)}${artifactOwnerIndexFileName(metadata)}`)
    if (metadata.deletedAt) {
      await ownerIndexFile.delete({ ignoreNotFound: true })
      return
    }
    const snapshot = encodeArtifactOwnerSnapshot(metadata)
    await ownerIndexFile.save('', {
      contentType: 'text/plain; charset=utf-8',
      metadata: { metadata: { [ARTIFACT_OWNER_SNAPSHOT_METADATA_KEY]: snapshot } },
      resumable: false
    })
  }

  private objectName(slug: string, fileName: string): string {
    assertArtifactSlug(slug)
    return `artifacts/${slug}/${fileName}`
  }

  private readOwnerIndexMetadata(
    file: { readonly metadata?: { readonly metadata?: Record<string, unknown> } },
    slug: string
  ): Promise<ArtifactMetadata | null> {
    const snapshot = decodeArtifactOwnerSnapshot(
      file.metadata?.metadata?.[ARTIFACT_OWNER_SNAPSHOT_METADATA_KEY]
    )
    return snapshot?.slug === slug ? Promise.resolve(snapshot) : this.readMetadata(slug)
  }

  private ownerIndexPrefix(ownerUserId: string): string {
    return `owners/${artifactOwnerStorageKey(ownerUserId)}/`
  }

  private createIdempotencyObjectName(ownerUserId: string, keyHash: string): string {
    if (!/^[a-f0-9]{64}$/.test(keyHash)) {
      throw new Error('Artifact idempotency key hash is invalid.')
    }
    return `create-idempotency/${artifactOwnerStorageKey(ownerUserId)}/${keyHash}.json`
  }
}

function newContentRevision(): string {
  return randomBytes(16).toString('hex')
}

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 404
}

function isPreconditionFailed(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 412
}
