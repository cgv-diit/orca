import { createHash } from 'node:crypto'
import type { PublicArtifactMetadata } from './artifact-metadata.js'

const IDEMPOTENCY_KEY_MAX_BYTES = 200

export type StoredArtifactCreateResult = {
  readonly artifact: PublicArtifactMetadata
  readonly editToken: string
  readonly shareUrl: string
}

type ArtifactCreateIdempotencyBase = {
  readonly version: 1
  readonly requestDigest: string
  readonly slug: string
  readonly editToken: string
  readonly createdAt: string
  readonly expiresAt: string
}

export type ArtifactCreateIdempotencyRecord = ArtifactCreateIdempotencyBase &
  (
    | { readonly status: 'pending' }
    | {
        readonly status: 'complete'
        readonly result: StoredArtifactCreateResult
      }
  )

export type MutableArtifactCreateIdempotencyRecord = {
  readonly record: ArtifactCreateIdempotencyRecord
  readonly revision: string
}

export type ArtifactCreateDigestInput = {
  readonly content: string
  readonly contentType?: string
  readonly fileName?: string
  readonly title?: string
}

export function normalizeIdempotencyKey(value: string): string {
  const normalized = value.trim()
  if (
    !normalized ||
    Buffer.byteLength(normalized, 'utf8') > IDEMPOTENCY_KEY_MAX_BYTES ||
    /[\u0000-\u001f\u007f]/.test(normalized)
  ) {
    throw new Error('Idempotency-Key must be 1-200 bytes without control characters.')
  }
  return normalized
}

export function artifactCreateRequestDigest(input: ArtifactCreateDigestInput): string {
  return createHash('sha256')
    .update(
      JSON.stringify({
        content: input.content,
        contentType: input.contentType ?? null,
        fileName: input.fileName ?? null,
        title: input.title ?? null
      })
    )
    .digest('hex')
}

export function artifactCreateIdempotencyStorageKey(idempotencyKey: string): string {
  return createHash('sha256').update(idempotencyKey).digest('hex')
}
