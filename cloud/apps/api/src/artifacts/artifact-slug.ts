export const ARTIFACT_SLUG_MAX_LENGTH = 128

export function isArtifactSlug(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= ARTIFACT_SLUG_MAX_LENGTH &&
    /^[A-Za-z0-9_-]+$/.test(value)
  )
}

export function assertArtifactSlug(value: string): void {
  if (!isArtifactSlug(value)) {
    throw new Error('Artifact slug is invalid.')
  }
}
