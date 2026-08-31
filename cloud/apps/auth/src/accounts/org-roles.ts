// Role model v1: owner > admin > member, normalized to lowercase from
// whatever the IdP reports ('Owner' from PropelAuth's default role set).
// Unknown roles are preserved for display but get member-level authority.
export type OrgRole = 'owner' | 'admin' | 'member'

export function normalizeOrgRole(raw: string | undefined): OrgRole {
  const value = raw?.trim().toLowerCase()
  if (value === 'owner' || value === 'admin') {
    return value
  }
  return 'member'
}

export function canManageMembers(role: OrgRole): boolean {
  return role === 'owner' || role === 'admin'
}

// Only owners mint or touch other owners; admins manage admins and members.
export function canActOnRole(actor: OrgRole, target: OrgRole): boolean {
  if (!canManageMembers(actor)) {
    return false
  }
  if (target === 'owner') {
    return actor === 'owner'
  }
  return true
}
