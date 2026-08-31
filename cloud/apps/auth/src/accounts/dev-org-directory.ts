import { changedRows, type SqlClient } from '../db/database.js'
import type {
  OrgDirectory,
  OrgDirectoryOrg,
  OrgMemberEntry,
  PendingOrgInvite
} from './org-directory.js'
import { OrgDirectoryError } from './org-directory.js'
import { normalizeOrgRole, type OrgRole } from './org-roles.js'

// Local-database directory for the dev identity provider. Note the dev login
// form re-asserts a user's org list on every sign-in, so directory edits are
// best-effort between logins — fine for exercising the pipes, never deployed.
export class DevOrgDirectory implements OrgDirectory {
  constructor(private readonly db: SqlClient) {}

  async listMembers(org: OrgDirectoryOrg): Promise<OrgMemberEntry[]> {
    const rows = await this.db.query(
      `SELECT u.id, u.email, u.display_name, m.role FROM org_memberships m
       JOIN users u ON u.id = m.user_id WHERE m.org_id = ? ORDER BY u.email`,
      [org.orgId]
    )
    return rows.map((row) => ({
      userId: String(row.id),
      email: String(row.email),
      displayName: row.display_name === null ? undefined : String(row.display_name),
      role: normalizeOrgRole(row.role === null ? undefined : String(row.role))
    }))
  }

  async listPendingInvites(org: OrgDirectoryOrg): Promise<PendingOrgInvite[]> {
    const rows = await this.db.query(
      `SELECT email, role, created_at FROM org_invites
       WHERE org_id = ? AND revoked_at IS NULL AND accepted_at IS NULL ORDER BY created_at`,
      [org.orgId]
    )
    return rows.map((row) => ({
      email: String(row.email),
      role: normalizeOrgRole(String(row.role)),
      createdAt: Number(row.created_at)
    }))
  }

  async invite(org: OrgDirectoryOrg, args: { email: string; role: OrgRole }): Promise<void> {
    const email = args.email.trim().toLowerCase()
    const member = (
      await this.db.query(
        `SELECT 1 FROM org_memberships m JOIN users u ON u.id = m.user_id
         WHERE m.org_id = ? AND lower(u.email) = ?`,
        [org.orgId, email]
      )
    )[0]
    if (member) {
      throw new OrgDirectoryError('already_member')
    }
    // Re-inviting refreshes the role and revives a revoked invite.
    await this.db.query(
      `INSERT INTO org_invites (org_id, email, role, created_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(org_id, email) DO UPDATE SET
         role = excluded.role, created_at = excluded.created_at,
         accepted_at = NULL, revoked_at = NULL`,
      [org.orgId, email, args.role, Date.now()]
    )
  }

  async revokeInvite(org: OrgDirectoryOrg, email: string): Promise<void> {
    const result = await this.db.query(
      `UPDATE org_invites SET revoked_at = ? WHERE org_id = ? AND email = ? AND revoked_at IS NULL`,
      [Date.now(), org.orgId, email.trim().toLowerCase()]
    )
    if (changedRows(result) === 0) {
      throw new OrgDirectoryError('member_not_found')
    }
  }

  async changeRole(
    org: OrgDirectoryOrg,
    args: { targetUserId: string; role: OrgRole }
  ): Promise<void> {
    const result = await this.db.query(
      `UPDATE org_memberships SET role = ?, updated_at = ? WHERE org_id = ? AND user_id = ?`,
      [args.role, Date.now(), org.orgId, args.targetUserId]
    )
    if (changedRows(result) === 0) {
      throw new OrgDirectoryError('member_not_found')
    }
  }

  async removeMember(org: OrgDirectoryOrg, targetUserId: string): Promise<void> {
    const result = await this.db.query(
      `DELETE FROM org_memberships WHERE org_id = ? AND user_id = ?`,
      [org.orgId, targetUserId]
    )
    if (changedRows(result) === 0) {
      throw new OrgDirectoryError('member_not_found')
    }
    // Removing also clears any accepted invite so a later re-invite works.
    await this.db.query(
      `DELETE FROM org_invites WHERE org_id = ? AND email IN
       (SELECT lower(email) FROM users WHERE id = ?)`,
      [org.orgId, targetUserId]
    )
  }

  async applyPendingInvitesOnLogin(args: { userId: string; email: string }): Promise<void> {
    const email = args.email.trim().toLowerCase()
    const invites = await this.db.query(
      `SELECT org_id, role FROM org_invites WHERE email = ? AND revoked_at IS NULL`,
      [email]
    )
    const now = Date.now()
    for (const invite of invites) {
      const orgId = String(invite.org_id)
      const role = String(invite.role)
      // Idempotent re-join: the dev IdP wipes and re-asserts memberships on
      // every login, so accepted invites must keep re-applying.
      await this.db.query(
        `INSERT INTO org_memberships (user_id, org_id, role, updated_at) VALUES (?, ?, ?, ?)
         ON CONFLICT(user_id, org_id) DO NOTHING`,
        [args.userId, orgId, role, now]
      )
      await this.db.query(
        `UPDATE org_invites SET accepted_at = ? WHERE org_id = ? AND email = ? AND accepted_at IS NULL`,
        [now, orgId, email]
      )
    }
  }
}
