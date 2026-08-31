import { describe, expect, it } from 'vitest'
import { ARTIFACT_SLUG_MAX_LENGTH, isArtifactSlug } from './artifact-slug.js'

describe('artifact slugs', () => {
  it('accepts generated and legacy-compatible slugs', () => {
    expect(isArtifactSlug('AbC123_-')).toBe(true)
    expect(isArtifactSlug('legacy-artifact_2026')).toBe(true)
    expect(isArtifactSlug('a'.repeat(ARTIFACT_SLUG_MAX_LENGTH))).toBe(true)
  })

  it('rejects separators, traversal components, and oversized values', () => {
    for (const slug of [
      '../outside',
      '..\\outside',
      '.',
      '..',
      'artifact/metadata',
      'artifact%2Fmetadata',
      'a'.repeat(ARTIFACT_SLUG_MAX_LENGTH + 1)
    ]) {
      expect(isArtifactSlug(slug)).toBe(false)
    }
  })
})
