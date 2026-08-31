import type { SqlClient } from '../db/database.js'
import { canManageMembers, type OrgRole } from './org-roles.js'

export type CapabilityFlags = Record<string, boolean>

// v1 entitlement policy: every signed-in user gets the individual cloud
// features; team/enterprise flags come from org membership and per-org
// entitlement overrides. This is deliberately simple until billing exists.
const SIGNED_IN_DEFAULTS: CapabilityFlags = {
  'share.create': true,
  'share.manage': true,
  'relay.use': true
}

export async function resolveCapabilities(
  db: SqlClient,
  args: { activeOrgId: string | null; activeOrgRole?: OrgRole | undefined }
): Promise<{ flags: CapabilityFlags; refreshedAt: number }> {
  const flags: CapabilityFlags = {
    ...SIGNED_IN_DEFAULTS,
    'team.member': args.activeOrgId !== null,
    // Desktop gates teammate-management UI on this instead of re-deriving
    // role policy client-side.
    'org.members.manage':
      args.activeOrgId !== null && args.activeOrgRole !== undefined
        ? canManageMembers(args.activeOrgRole)
        : false,
    'enterprise.sso': false
  }
  if (args.activeOrgId) {
    const row = (
      await db.query(`SELECT flags_json FROM org_entitlements WHERE org_id = ?`, [args.activeOrgId])
    )[0]
    if (row) {
      try {
        const overrides = JSON.parse(String(row.flags_json)) as Record<string, unknown>
        for (const [key, value] of Object.entries(overrides)) {
          if (typeof value === 'boolean') {
            flags[key] = value
          }
        }
      } catch {
        // Corrupt entitlement rows must not take sign-in down; defaults win.
      }
    }
  }
  return { flags, refreshedAt: Date.now() }
}
