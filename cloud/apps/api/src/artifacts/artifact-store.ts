import type { ApiConfig } from '../config.js'
import type { ArtifactMetadata } from './artifact-metadata.js'
import type {
  ArtifactCreateIdempotencyRecord,
  MutableArtifactCreateIdempotencyRecord
} from './artifact-create-idempotency.js'
import { FileArtifactStore } from './file-artifact-store.js'
import { GcsArtifactStore } from './gcs-artifact-store.js'

export type StoredArtifact = {
  readonly metadata: ArtifactMetadata
  readonly html: string
}

export type MutableArtifact = {
  readonly metadata: ArtifactMetadata
  readonly revision: string
}

export class ArtifactStoreConflictError extends Error {}
export class ArtifactStoreCursorError extends Error {}

export type ArtifactMetadataPage = {
  readonly metadata: readonly ArtifactMetadata[]
  readonly nextCursor?: string
}

export function artifactContentFileName(metadata: ArtifactMetadata): string {
  if (!metadata.contentRevision) {
    return 'artifact.html'
  }
  if (!/^[a-f0-9]{32}$/.test(metadata.contentRevision)) {
    throw new Error('Artifact metadata has an invalid content revision.')
  }
  return `artifact-${metadata.contentRevision}.html`
}

export function isListableArtifactMetadata(
  metadata: ArtifactMetadata,
  ownerUserId: string,
  now = Date.now()
): boolean {
  return (
    metadata.ownerUserId === ownerUserId &&
    !metadata.deletedAt &&
    Date.parse(metadata.expiresAt) > now
  )
}

export interface ArtifactStore {
  listMetadata(ownerUserId: string, cursor?: string): Promise<ArtifactMetadataPage>
  readCreateIdempotency(
    ownerUserId: string,
    keyHash: string
  ): Promise<MutableArtifactCreateIdempotencyRecord | null>
  writeCreateIdempotency(
    ownerUserId: string,
    keyHash: string,
    record: ArtifactCreateIdempotencyRecord,
    expectedRevision: string | null
  ): Promise<boolean>
  deleteCreateIdempotency(
    ownerUserId: string,
    keyHash: string,
    expectedRevision: string
  ): Promise<boolean>
  read(slug: string): Promise<StoredArtifact | null>
  readMetadata(slug: string): Promise<ArtifactMetadata | null>
  readForMutation(slug: string): Promise<MutableArtifact | null>
  write(
    slug: string,
    html: string,
    metadata: ArtifactMetadata,
    expectedRevision: string | null
  ): Promise<boolean>
  writeMetadata(
    slug: string,
    metadata: ArtifactMetadata,
    expectedRevision: string
  ): Promise<boolean>
  syncOwnerIndex(metadata: ArtifactMetadata): Promise<void>
}

export function createArtifactStore(config: ApiConfig): ArtifactStore {
  if (config.artifactBucket) {
    return new GcsArtifactStore(config.artifactBucket)
  }

  return new FileArtifactStore(config.artifactStorageDir)
}
