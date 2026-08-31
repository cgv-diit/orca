import { describe, expect, it } from 'vitest'
import type { ArtifactMetadata } from './artifact-metadata.js'
import {
  decodeArtifactOwnerCursor,
  encodeArtifactOwnerCursor,
  artifactOwnerIndexFileName,
  artifactOwnerStorageKey,
  artifactSlugFromOwnerIndexFileName
} from './artifact-owner-index.js'

describe('artifact owner index', () => {
  it('uses an opaque owner key and newest-first file names', () => {
    expect(artifactOwnerStorageKey('usr_test')).toMatch(/^[a-f0-9]{64}$/)
    expect(artifactOwnerStorageKey('usr_test')).not.toContain('usr_test')

    const older = artifactOwnerIndexFileName(metadata('older', '2026-01-01T00:00:00.000Z'))
    const newer = artifactOwnerIndexFileName(metadata('newer', '2026-02-01T00:00:00.000Z'))
    expect(newer.localeCompare(older)).toBeLessThan(0)
    expect(artifactSlugFromOwnerIndexFileName(newer)).toBe('newer')
  })

  it('rejects malformed marker names', () => {
    expect(artifactSlugFromOwnerIndexFileName('../metadata.json')).toBeNull()
    expect(artifactSlugFromOwnerIndexFileName('123-artifact.json')).toBeNull()
  })

  it('binds opaque cursors to their owner', () => {
    const cursor = encodeArtifactOwnerCursor('usr_test', '123-artifact.json')
    expect(cursor).not.toContain('usr_test')
    expect(decodeArtifactOwnerCursor(cursor, 'usr_test')).toBe('123-artifact.json')
    expect(decodeArtifactOwnerCursor(cursor, 'usr_other')).toBeNull()
    expect(decodeArtifactOwnerCursor('../metadata.json', 'usr_test')).toBeNull()
    expect(decodeArtifactOwnerCursor(encodeArtifactOwnerCursor('usr_test', 'flat marker'), 'usr_test'))
      .toBe('flat marker')
    expect(decodeArtifactOwnerCursor(encodeArtifactOwnerCursor('usr_test', 'nested/marker'), 'usr_test'))
      .toBeNull()
  })
})

function metadata(slug: string, createdAt: string): ArtifactMetadata {
  return {
    version: 1,
    slug,
    title: null,
    originalFileName: null,
    sourceContentType: 'text/html',
    renderedContentType: 'text/html',
    createdAt,
    updatedAt: createdAt,
    expiresAt: '2026-03-01T00:00:00.000Z',
    byteSize: 1,
    ownerUserId: 'usr_test',
    ownerProfileId: 'prof_test',
    editTokenHash: 'hash',
    deletedAt: null
  }
}
