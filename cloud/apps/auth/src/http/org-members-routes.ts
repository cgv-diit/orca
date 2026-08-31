import { Hono } from 'hono'
import { z } from 'zod'
import type { Context } from 'hono'
import type { OrcaCloudConfig } from '../config.js'
import type { SqlClient } from '../db/database.js'
import type { SigningKeys } from '../tokens/signing-keys.js'
import type { OrgDirectory, OrgMemberEntry } from '../accounts/org-directory.js'
import { OrgDirectoryError } from '../accounts/org-directory.js'
import type { OrgRole } from '../accounts/org-roles.js'
import { canActOnRole, canManageMembers } from '../accounts/org-roles.js'
import { verifyAccessToken } from '../tokens/access-tokens.js'
import { recordAuditEvent } from '../audit/audit-log.js'

export type OrgMembersContext = {
  db: SqlClient
  config: OrcaCloudConfig
  keys: SigningKeys
  orgDirectory: OrgDirectory
}

const inviteBodySchema = z.object({
  email: z.string().email(),
  role: z.enum(['owner', 'admin', 'member'])
})
const revokeInviteBodySchema = z.object({ email: z.string().email() })
const changeRoleBodySchema = z.object({
  userId: z.string().min(1),
  role: z.enum(['owner', 'admin', 'member'])
})
const removeMemberBodySchema = z.object({ userId: z.string().min(1) })

type OrgActor = {
  userId: string
  orgId: string
  providerOrgId: string
  role: OrgRole
  // The live provider roster fetched while resolving the actor. Reused by the
  // routes so a single request never queries the directory twice.
  roster: OrgMemberEntry[]
}

function directoryErrorStatus(code: OrgDirectoryError['code']): 400 | 404 | 409 | 502 {
  switch (code) {
    case 'member_not_found':
      return 404
    case 'already_invited':
    case 'already_member':
      return 409
    case 'not_supported':
      return 400
    case 'provider_rejected':
      return 502
  }
}

export function orgMembersRoutes(ctx: OrgMembersContext): Hono {
  const app = new Hono()
  const { db, config, keys, orgDirectory } = ctx

  // Membership and role are resolved from the live provider roster on every
  // request — never from the access token or the local mirror, both of which
  // can predate a provider-side role change or removal (the mirror only
  // rebuilds on interactive login, so it can lag by the whole refresh TTL).
  async function resolveActor(c: Context): Promise<OrgActor | Response> {
    const header = c.req.header('authorization')
    const token = header?.toLowerCase().startsWith('bearer ')
      ? header.slice('bearer '.length).trim()
      : null
    const claims = token ? await verifyAccessToken(keys, config.issuer, token) : null
    if (!claims) {
      return c.json({ error: 'invalid_token' }, 401)
    }
    const orgId = c.req.param('orgId')
    const providerOrg = orgId
      ? (await db.query(`SELECT provider_org_id FROM orgs WHERE id = ?`, [orgId]))[0]
      : undefined
    if (!orgId || !providerOrg) {
      // Non-members learn nothing about the org, including its existence.
      return c.json({ error: 'not_a_member' }, 403)
    }
    const org = { orgId, providerOrgId: String(providerOrg.provider_org_id) }
    let roster: OrgMemberEntry[]
    try {
      roster = await orgDirectory.listMembers(org)
    } catch (error) {
      if (error instanceof OrgDirectoryError) {
        return c.json({ error: error.code }, directoryErrorStatus(error.code))
      }
      throw error
    }
    const self = roster.find((m) => m.userId === claims.userId)
    if (!self) {
      // Not (or no longer) a member of this org, per the authoritative roster.
      return c.json({ error: 'not_a_member' }, 403)
    }
    return { userId: claims.userId, orgId, providerOrgId: org.providerOrgId, role: self.role, roster }
  }

  async function runDirectoryAction(c: Context, action: () => Promise<void>): Promise<Response> {
    try {
      await action()
    } catch (error) {
      if (error instanceof OrgDirectoryError) {
        return c.json({ error: error.code }, directoryErrorStatus(error.code))
      }
      throw error
    }
    return c.json({ ok: true })
  }

  app.get('/:orgId/members', async (c) => {
    const actor = await resolveActor(c)
    if (actor instanceof Response) {
      return actor
    }
    const org = { orgId: actor.orgId, providerOrgId: actor.providerOrgId }
    const manager = canManageMembers(actor.role)
    return c.json({
      members: actor.roster,
      // Invite state is management-facing; plain members only see the roster.
      pendingInvites: manager ? await orgDirectory.listPendingInvites(org) : [],
      viewerRole: actor.role,
      canManageMembers: manager
    })
  })

  app.post('/:orgId/invites', async (c) => {
    const actor = await resolveActor(c)
    if (actor instanceof Response) {
      return actor
    }
    const body = inviteBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return c.json({ error: 'invalid_request' }, 400)
    }
    if (!canActOnRole(actor.role, body.data.role)) {
      return c.json({ error: 'insufficient_role' }, 403)
    }
    return runDirectoryAction(c, async () => {
      await orgDirectory.invite(
        { orgId: actor.orgId, providerOrgId: actor.providerOrgId },
        body.data
      )
      await recordAuditEvent(db, {
        type: 'member-invited',
        userId: actor.userId,
        orgId: actor.orgId,
        detail: { role: body.data.role }
      })
    })
  })

  app.post('/:orgId/invites/revoke', async (c) => {
    const actor = await resolveActor(c)
    if (actor instanceof Response) {
      return actor
    }
    const body = revokeInviteBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return c.json({ error: 'invalid_request' }, 400)
    }
    if (!canManageMembers(actor.role)) {
      return c.json({ error: 'insufficient_role' }, 403)
    }
    return runDirectoryAction(c, async () => {
      await orgDirectory.revokeInvite(
        { orgId: actor.orgId, providerOrgId: actor.providerOrgId },
        body.data.email
      )
      await recordAuditEvent(db, {
        type: 'invite-revoked',
        userId: actor.userId,
        orgId: actor.orgId
      })
    })
  })

  app.post('/:orgId/members/role', async (c) => {
    const actor = await resolveActor(c)
    if (actor instanceof Response) {
      return actor
    }
    const body = changeRoleBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return c.json({ error: 'invalid_request' }, 400)
    }
    if (body.data.userId === actor.userId) {
      // Self role changes are blocked so an org can't lose its last owner by
      // accident; ownership transfer is a deliberate two-account operation.
      return c.json({ error: 'cannot_change_own_role' }, 400)
    }
    const target = actor.roster.find((m) => m.userId === body.data.userId)
    if (!target) {
      return c.json({ error: 'member_not_found' }, 404)
    }
    if (!canActOnRole(actor.role, target.role) || !canActOnRole(actor.role, body.data.role)) {
      return c.json({ error: 'insufficient_role' }, 403)
    }
    return runDirectoryAction(c, async () => {
      await orgDirectory.changeRole(
        { orgId: actor.orgId, providerOrgId: actor.providerOrgId },
        { targetUserId: body.data.userId, role: body.data.role }
      )
      await recordAuditEvent(db, {
        type: 'member-role-changed',
        userId: actor.userId,
        orgId: actor.orgId,
        detail: { targetUserId: body.data.userId, role: body.data.role }
      })
    })
  })

  app.post('/:orgId/members/remove', async (c) => {
    const actor = await resolveActor(c)
    if (actor instanceof Response) {
      return actor
    }
    const body = removeMemberBodySchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return c.json({ error: 'invalid_request' }, 400)
    }
    if (body.data.userId === actor.userId) {
      return c.json({ error: 'cannot_remove_self' }, 400)
    }
    const target = actor.roster.find((m) => m.userId === body.data.userId)
    if (!target) {
      return c.json({ error: 'member_not_found' }, 404)
    }
    if (!canActOnRole(actor.role, target.role)) {
      return c.json({ error: 'insufficient_role' }, 403)
    }
    return runDirectoryAction(c, async () => {
      await orgDirectory.removeMember(
        { orgId: actor.orgId, providerOrgId: actor.providerOrgId },
        body.data.userId
      )
      await recordAuditEvent(db, {
        type: 'member-removed',
        userId: actor.userId,
        orgId: actor.orgId,
        detail: { targetUserId: body.data.userId }
      })
    })
  })

  return app
}
