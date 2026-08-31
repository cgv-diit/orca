import { createHash } from 'node:crypto'
import type { ArtifactMetadata } from './artifact-metadata.js'
import { isArtifactSlug } from './artifact-slug.js'

export const ARTIFACT_OWNER_PAGE_SIZE = 50
export const ARTIFACT_OWNER_SCAN_LIMIT = ARTIFACT_OWNER_PAGE_SIZE * 5
export const ARTIFACT_OWNER_SNAPSHOT_METADATA_KEY = 'artifact-metadata-v1'

export function artifactOwnerStorageKey(ownerUserId: string): string {
  return createHash('sha256').update(ownerUserId).digest('hex')
}

export function artifactOwnerIndexFileName(metadata: ArtifactMetadata): string {
  if (!isArtifactSlug(metadata.slug)) {
    throw new Error('Artifact slug is invalid.')
  }
  const createdAt = Date.parse(metadata.createdAt)
  const reverseTimestamp = Math.max(0, 9_999_999_999_999 - createdAt)
    .toString()
    .padStart(13, '0')
  return `${reverseTimestamp}-${metadata.slug}.json`
}

export function artifactSlugFromOwnerIndexFileName(fileName: string): string | null {
  if (!/^\d{13}-[A-Za-z0-9_-]+\.json$/.test(fileName)) {
    return null
  }
  const slug = fileName.slice(14, -5)
  return isArtifactSlug(slug) ? slug : null
}

export function encodeArtifactOwnerSnapshot(metadata: ArtifactMetadata): string {
  return Buffer.from(JSON.stringify(metadata), 'utf8').toString('base64url')
}

export function decodeArtifactOwnerSnapshot(value: unknown): ArtifactMetadata | null {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,16384}$/.test(value)) {
    return null
  }
  try {
    const metadata = JSON.parse(Buffer.from(value, 'base64url').toString('utf8')) as Partial<ArtifactMetadata>
    return metadata.version === 1 && typeof metadata.slug === 'string'
      ? (metadata as ArtifactMetadata)
      : null
  } catch {
    return null
  }
}

export function encodeArtifactOwnerCursor(ownerUserId: string, position: string): string {
  return Buffer.from(
    JSON.stringify({ owner: artifactOwnerStorageKey(ownerUserId), position, version: 1 }),
    'utf8'
  ).toString('base64url')
}

export function decodeArtifactOwnerCursor(cursor: string, ownerUserId: string): string | null {
  if (!/^[A-Za-z0-9_-]{1,2048}$/.test(cursor)) {
    return null
  }
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as Record<
      string,
      unknown
    >
    if (
      value.version !== 1 ||
      value.owner !== artifactOwnerStorageKey(ownerUserId) ||
      typeof value.position !== 'string' ||
      value.position.length === 0 ||
      value.position.length > 512 ||
      /[\u0000-\u001f\u007f/\\]/.test(value.position)
    ) {
      return null
    }
    return value.position
  } catch {
    return null
  }
}
