import { randomBytes, randomUUID } from 'node:crypto'

// Stable Orca-owned IDs. Provider (PropelAuth) IDs are stored as external
// references only, so the identity vendor can change without renaming IDs
// that desktops and feature services have already persisted.
export function newUserId(): string {
  return `usr_${randomUUID()}`
}

export function newOrgId(): string {
  return `org_${randomUUID()}`
}

export function newCloudProfileId(): string {
  return `prof_${randomUUID()}`
}

export function newRefreshTokenFamilyId(): string {
  return `rtf_${randomUUID()}`
}

export function newAuditEventId(): string {
  return `evt_${randomUUID()}`
}

export function randomUrlSafeSecret(bytes = 32): string {
  return randomBytes(bytes).toString('base64url')
}
