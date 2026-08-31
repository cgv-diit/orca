import { z } from 'zod'
import type { SqlClient } from '../db/database.js'
import type {
  OrgDirectory,
  OrgDirectoryOrg,
  OrgMemberEntry,
  PendingOrgInvite
} from './org-directory.js'
import { OrgDirectoryError } from './org-directory.js'
import { normalizeOrgRole, type OrgRole } from './org-roles.js'

// PropelAuth backend API surface for teammate management, per
// https://docs.propelauth.com/reference/api/org and /reference/api/user.
// Roles are sent in PropelAuth's capitalized form ('Owner'), normalized back
// on read.
const usersInOrgSchema = z.object({
  users: z.array(
    z.object({
      user_id: z.string(),
      email: z.string(),
      first_name: z.string().optional().nullable(),
      last_name: z.string().optional().nullable(),
      role_in_org: z.string().optional().nullable(),
      org_id_to_org_info: z
        .record(z.object({ user_role: z.string().optional().nullable() }))
        .optional()
        .nullable()
    })
  ),
  has_more_results: z.boolean().optional()
})

const pendingInvitesSchema = z.object({
  pending_invites: z.array(
    z.object({
      email: z.string().optional(),
      invitee_email: z.string().optional(),
      role: z.string().optional().nullable(),
      // Epoch seconds per PropelAuth docs.
      created_at: z.number().optional()
    })
  ),
  has_more_results: z.boolean().optional()
})

function toProviderRole(role: OrgRole): string {
  return role.charAt(0).toUpperCase() + role.slice(1)
}

export class PropelAuthOrgDirectory implements OrgDirectory {
  constructor(
    private readonly db: SqlClient,
    private readonly settings: { authUrl: string; apiKey: string }
  ) {}

  private async request(
    method: 'GET' | 'POST' | 'PUT' | 'DELETE',
    path: string,
    body?: Record<string, unknown>
  ): Promise<Response> {
    const response = await fetch(new URL(path, `${this.settings.authUrl}/`), {
      method,
      headers: {
        authorization: `Bearer ${this.settings.apiKey}`,
        ...(body ? { 'content-type': 'application/json' } : {})
      },
      ...(body ? { body: JSON.stringify(body) } : {})
    })
    if (!response.ok && response.status !== 404) {
      throw new OrgDirectoryError('provider_rejected')
    }
    return response
  }

  // Members who have signed in to Orca get their stable Orca user id attached
  // so desktop role/remove actions can reference them.
  private async orcaUserIdFor(providerUserId: string): Promise<string | null> {
    const row = (
      await this.db.query(
        `SELECT id FROM users WHERE provider = 'propelauth' AND provider_user_id = ?`,
        [providerUserId]
      )
    )[0]
    return row ? String(row.id) : null
  }

  private async providerUserIdFor(orcaUserId: string): Promise<string> {
    const row = (
      await this.db.query(
        `SELECT provider_user_id FROM users WHERE provider = 'propelauth' AND id = ?`,
        [orcaUserId]
      )
    )[0]
    if (!row) {
      throw new OrgDirectoryError('member_not_found')
    }
    return String(row.provider_user_id)
  }

  async listMembers(org: OrgDirectoryOrg): Promise<OrgMemberEntry[]> {
    const members: OrgMemberEntry[] = []
    for (let page = 0; page < 50; page += 1) {
      const response = await this.request(
        'GET',
        `/api/backend/v1/user/org/${encodeURIComponent(org.providerOrgId)}?page_size=100&page_number=${page}&include_orgs=true`
      )
      if (response.status === 404) {
        break
      }
      const parsed = usersInOrgSchema.parse(await response.json())
      for (const user of parsed.users) {
        const displayName =
          [user.first_name, user.last_name].filter(Boolean).join(' ').trim() || undefined
        const role =
          user.role_in_org ?? user.org_id_to_org_info?.[org.providerOrgId]?.user_role ?? undefined
        members.push({
          userId: await this.orcaUserIdFor(user.user_id),
          email: user.email,
          displayName,
          role: normalizeOrgRole(role ?? undefined)
        })
      }
      if (parsed.has_more_results !== true) {
        break
      }
    }
    return members
  }

  async listPendingInvites(org: OrgDirectoryOrg): Promise<PendingOrgInvite[]> {
    const response = await this.request(
      'GET',
      `/api/backend/v1/pending_org_invites?org_id=${encodeURIComponent(org.providerOrgId)}&page_size=100`
    )
    if (response.status === 404) {
      return []
    }
    const parsed = pendingInvitesSchema.parse(await response.json())
    const invites: PendingOrgInvite[] = []
    for (const invite of parsed.pending_invites) {
      const email = invite.email ?? invite.invitee_email
      if (!email) {
        continue
      }
      invites.push({
        email,
        role: normalizeOrgRole(invite.role ?? undefined),
        // PropelAuth reports epoch seconds; orca-cloud uses milliseconds.
        createdAt: invite.created_at !== undefined ? invite.created_at * 1000 : Date.now()
      })
    }
    return invites
  }

  async invite(org: OrgDirectoryOrg, args: { email: string; role: OrgRole }): Promise<void> {
    await this.request('POST', '/api/backend/v1/invite_user', {
      org_id: org.providerOrgId,
      email: args.email,
      role: toProviderRole(args.role)
    })
  }

  async revokeInvite(org: OrgDirectoryOrg, email: string): Promise<void> {
    const response = await this.request('DELETE', '/api/backend/v1/pending_org_invites', {
      org_id: org.providerOrgId,
      invitee_email: email
    })
    if (response.status === 404) {
      throw new OrgDirectoryError('member_not_found')
    }
  }

  async changeRole(
    org: OrgDirectoryOrg,
    args: { targetUserId: string; role: OrgRole }
  ): Promise<void> {
    const providerUserId = await this.providerUserIdFor(args.targetUserId)
    const response = await this.request('POST', '/api/backend/v1/org/change_role', {
      org_id: org.providerOrgId,
      user_id: providerUserId,
      role: toProviderRole(args.role)
    })
    if (response.status === 404) {
      throw new OrgDirectoryError('member_not_found')
    }
    // Mirror locally so capability flags reflect the change before next login.
    await this.db.query(
      `UPDATE org_memberships SET role = ?, updated_at = ? WHERE org_id = ? AND user_id = ?`,
      [args.role, Date.now(), org.orgId, args.targetUserId]
    )
  }

  async removeMember(org: OrgDirectoryOrg, targetUserId: string): Promise<void> {
    const providerUserId = await this.providerUserIdFor(targetUserId)
    const response = await this.request('POST', '/api/backend/v1/org/remove_user', {
      org_id: org.providerOrgId,
      user_id: providerUserId
    })
    if (response.status === 404) {
      throw new OrgDirectoryError('member_not_found')
    }
    await this.db.query(`DELETE FROM org_memberships WHERE org_id = ? AND user_id = ?`, [
      org.orgId,
      targetUserId
    ])
  }
}
