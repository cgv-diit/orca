import type { SqlClient } from '../db/database.js'
import type { OrcaCloudConfig } from '../config.js'
import type { SigningKeys } from '../tokens/signing-keys.js'
import type { CloudProfileRecord } from '../accounts/cloud-profiles.js'
import { getMemberships, getOrgName, getUser } from '../accounts/user-directory.js'
import { resolveCapabilities } from '../accounts/capabilities.js'
import { normalizeOrgRole } from '../accounts/org-roles.js'
import { mintAccessToken } from '../tokens/access-tokens.js'
import { issueRefreshToken } from '../tokens/refresh-tokens.js'

// Wire shapes consumed by the desktop's profile-cloud-client.ts. Field names
// and expiresAt-as-epoch-milliseconds are contract; do not rename casually.
export type CloudSummaryPayload = {
  cloudProfileId: string
  userId: string
  email: string
  displayName?: string
  activeOrgId?: string
  activeOrgName?: string
  linkedAt: number
}

export type OrgSummaryPayload = { orgId: string; name: string; role?: string }

export type CapabilitiesPayload = { flags: Record<string, boolean>; refreshedAt: number }

export type SessionExchangePayload = {
  accessToken: string
  refreshToken: string
  expiresAt: number
  cloud: CloudSummaryPayload
  organizations?: OrgSummaryPayload[]
  capabilities: CapabilitiesPayload
}

export type CloudMetadataPayload = {
  cloud: CloudSummaryPayload
  organizations?: OrgSummaryPayload[]
  capabilities: CapabilitiesPayload
}

export async function buildCloudMetadata(
  db: SqlClient,
  profile: CloudProfileRecord
): Promise<CloudMetadataPayload> {
  const user = await getUser(db, profile.userId)
  if (!user) {
    throw new Error('profile user missing')
  }
  const memberships = await getMemberships(db, profile.userId)

  // A stale active org (membership revoked, SCIM removal, org deleted) is
  // cleared rather than echoed, so the desktop blocks org-scoped actions
  // until the user picks a valid org again.
  const activeOrgId =
    profile.orgId && memberships.some((m) => m.orgId === profile.orgId) ? profile.orgId : null
  const activeOrgName = activeOrgId ? ((await getOrgName(db, activeOrgId)) ?? undefined) : undefined

  const cloud: CloudSummaryPayload = {
    cloudProfileId: profile.id,
    userId: user.id,
    email: user.email,
    linkedAt: profile.linkedAt
  }
  if (user.displayName) {
    cloud.displayName = user.displayName
  }
  if (activeOrgId) {
    cloud.activeOrgId = activeOrgId
  }
  if (activeOrgName) {
    cloud.activeOrgName = activeOrgName
  }

  const activeMembership = activeOrgId
    ? memberships.find((m) => m.orgId === activeOrgId)
    : undefined
  return {
    cloud,
    organizations: memberships.map((m) => ({
      orgId: m.orgId,
      name: m.name,
      ...(m.role ? { role: m.role } : {})
    })),
    capabilities: await resolveCapabilities(db, {
      activeOrgId,
      activeOrgRole: activeMembership ? normalizeOrgRole(activeMembership.role) : undefined
    })
  }
}

export async function buildSessionExchangePayload(
  db: SqlClient,
  config: OrcaCloudConfig,
  keys: SigningKeys,
  profile: CloudProfileRecord,
  options?: { preIssuedRefreshToken?: string }
): Promise<SessionExchangePayload> {
  const metadata = await buildCloudMetadata(db, profile)
  const access = await mintAccessToken(keys, config.issuer, config.accessTokenTtlSeconds, {
    userId: profile.userId,
    profileId: profile.id,
    orgId: metadata.cloud.activeOrgId,
    email: metadata.cloud.email
  })
  // Refresh rotation already issued the replacement token before calling
  // here; issuing a second one would orphan it and break reuse detection.
  const refreshToken =
    options?.preIssuedRefreshToken ??
    (
      await issueRefreshToken(db, {
        userId: profile.userId,
        profileId: profile.id,
        ttlMs: config.refreshTokenTtlMs
      })
    ).token
  return {
    accessToken: access.token,
    refreshToken,
    expiresAt: access.expiresAt,
    ...metadata
  }
}
