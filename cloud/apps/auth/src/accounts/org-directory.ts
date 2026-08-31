import type { OrgRole } from './org-roles.js'

// Provider-facing boundary for teammate management. PropelAuth (or a future
// provider) owns the authoritative membership/invite state; the dev directory
// keeps it in the local database. Desktop-facing routes speak Orca IDs only.
export type OrgDirectoryOrg = {
  orgId: string
  providerOrgId: string
}

export type OrgMemberEntry = {
  // Orca user id when this member has signed in to Orca before; members who
  // exist only at the provider are listed but not yet actionable.
  userId: string | null
  email: string
  displayName?: string | undefined
  role: OrgRole
}

export type PendingOrgInvite = {
  email: string
  role: OrgRole
  createdAt: number
}

export class OrgDirectoryError extends Error {
  constructor(
    public readonly code:
      | 'member_not_found'
      | 'already_invited'
      | 'already_member'
      | 'provider_rejected'
      | 'not_supported'
  ) {
    super(code)
    this.name = 'OrgDirectoryError'
  }
}

export interface OrgDirectory {
  listMembers(org: OrgDirectoryOrg): Promise<OrgMemberEntry[]>
  listPendingInvites(org: OrgDirectoryOrg): Promise<PendingOrgInvite[]>
  invite(org: OrgDirectoryOrg, args: { email: string; role: OrgRole }): Promise<void>
  revokeInvite(org: OrgDirectoryOrg, email: string): Promise<void>
  changeRole(org: OrgDirectoryOrg, args: { targetUserId: string; role: OrgRole }): Promise<void>
  removeMember(org: OrgDirectoryOrg, targetUserId: string): Promise<void>
  // Dev-mode hook: invited users join their orgs when they next sign in.
  // Hosted providers handle invite acceptance themselves.
  applyPendingInvitesOnLogin?(args: { userId: string; email: string }): Promise<void>
}
