export type ArtifactMetadata = {
  readonly version: 1
  readonly slug: string
  readonly contentRevision?: string
  readonly title: string | null
  readonly originalFileName: string | null
  readonly sourceContentType: string
  readonly renderedContentType: 'text/html'
  readonly createdAt: string
  readonly updatedAt: string
  readonly expiresAt: string
  readonly byteSize: number
  readonly ownerUserId?: string
  readonly ownerProfileId?: string
  readonly ownerOrgId?: string
  readonly createIdempotencyKeyHash?: string
  readonly createRequestDigest?: string
  readonly editTokenHash: string
  readonly deletedAt: string | null
}

type PrivateArtifactMetadataField =
  | 'contentRevision'
  | 'editTokenHash'
  | 'ownerUserId'
  | 'ownerProfileId'
  | 'ownerOrgId'
  | 'createIdempotencyKeyHash'
  | 'createRequestDigest'

export type PublicArtifactMetadata = Omit<ArtifactMetadata, PrivateArtifactMetadataField>

export function toPublicMetadata(metadata: ArtifactMetadata): PublicArtifactMetadata {
  const {
    contentRevision: _contentRevision,
    editTokenHash: _editTokenHash,
    ownerUserId: _ownerUserId,
    ownerProfileId: _ownerProfileId,
    ownerOrgId: _ownerOrgId,
    createIdempotencyKeyHash: _createIdempotencyKeyHash,
    createRequestDigest: _createRequestDigest,
    ...publicMetadata
  } = metadata
  return publicMetadata
}
