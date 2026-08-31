import { beforeEach, describe, expect, it } from 'vitest'
import type { Hono } from 'hono'
import {
  createTestHarness,
  signInThroughDevIdp,
  type HarnessSession
} from './dev-session-harness.js'
import { DevOrgDirectory } from './accounts/dev-org-directory.js'
import type { OrgDirectory } from './accounts/org-directory.js'
import type { OrgRole } from './accounts/org-roles.js'

type MembersPayload = {
  members: Array<{ userId: string | null; email: string; role: string }>
  pendingInvites: Array<{ email: string; role: string; createdAt: number }>
  viewerRole: string
  canManageMembers: boolean
}

describe('org member management', () => {
  let app: Hono
  let owner: HarnessSession
  let orgId: string

  const post = async (session: HarnessSession, path: string, body: unknown): Promise<Response> =>
    await app.request(path, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${session.accessToken}`
      },
      body: JSON.stringify(body)
    })

  const getMembers = async (session: HarnessSession): Promise<MembersPayload> => {
    const response = await app.request(`/v1/desktop/orgs/${orgId}/members`, {
      headers: { authorization: `Bearer ${session.accessToken}` }
    })
    expect(response.status).toBe(200)
    return (await response.json()) as MembersPayload
  }

  beforeEach(async () => {
    app = (await createTestHarness()).app
    owner = await signInThroughDevIdp(app, { email: 'owner@acme.dev', orgs: 'Acme:Owner' })
    orgId = owner.organizations?.[0]?.orgId ?? ''
    expect(orgId).toMatch(/^org_/)
  })

  it('exposes the manager capability flag for owners and admins only', async () => {
    expect(owner.capabilities.flags['org.members.manage']).toBe(true)
    const member = await signInThroughDevIdp(app, { email: 'pleb@acme.dev', orgs: 'Acme:Member' })
    expect(member.capabilities.flags['org.members.manage']).toBe(false)
  })

  it('lets an owner invite, and the invitee joins on next sign-in with the invited role', async () => {
    const invite = await post(owner, `/v1/desktop/orgs/${orgId}/invites`, {
      email: 'new@acme.dev',
      role: 'admin'
    })
    expect(invite.status).toBe(200)

    let roster = await getMembers(owner)
    expect(roster.pendingInvites).toEqual([
      expect.objectContaining({ email: 'new@acme.dev', role: 'admin' })
    ])

    // Invitee signs in with NO orgs asserted — membership comes from the invite.
    const invitee = await signInThroughDevIdp(app, { email: 'new@acme.dev', orgs: '' })
    expect(invitee.organizations).toEqual([
      expect.objectContaining({ orgId, name: 'Acme', role: 'admin' })
    ])

    roster = await getMembers(owner)
    expect(roster.pendingInvites).toHaveLength(0)
    expect(roster.members.map((m) => m.email).sort()).toEqual(['new@acme.dev', 'owner@acme.dev'])
  })

  it('blocks plain members from managing and hides invites from them', async () => {
    await post(owner, `/v1/desktop/orgs/${orgId}/invites`, {
      email: 'secret@acme.dev',
      role: 'member'
    })
    const member = await signInThroughDevIdp(app, { email: 'pleb@acme.dev', orgs: 'Acme:Member' })

    const roster = await getMembers(member)
    expect(roster.canManageMembers).toBe(false)
    expect(roster.pendingInvites).toHaveLength(0)

    const invite = await post(member, `/v1/desktop/orgs/${orgId}/invites`, {
      email: 'friend@acme.dev',
      role: 'member'
    })
    expect(invite.status).toBe(403)
    const removal = await post(member, `/v1/desktop/orgs/${orgId}/members/remove`, {
      userId: owner.cloud.userId
    })
    expect(removal.status).toBe(403)
  })

  it('only owners may grant or touch the owner role', async () => {
    const admin = await signInThroughDevIdp(app, { email: 'admin@acme.dev', orgs: 'Acme:Admin' })

    const adminMintsOwner = await post(admin, `/v1/desktop/orgs/${orgId}/invites`, {
      email: 'coup@acme.dev',
      role: 'owner'
    })
    expect(adminMintsOwner.status).toBe(403)

    const adminDemotesOwner = await post(admin, `/v1/desktop/orgs/${orgId}/members/role`, {
      userId: owner.cloud.userId,
      role: 'member'
    })
    expect(adminDemotesOwner.status).toBe(403)

    const adminRemovesOwner = await post(admin, `/v1/desktop/orgs/${orgId}/members/remove`, {
      userId: owner.cloud.userId
    })
    expect(adminRemovesOwner.status).toBe(403)

    const ownerMintsOwner = await post(owner, `/v1/desktop/orgs/${orgId}/invites`, {
      email: 'cofounder@acme.dev',
      role: 'owner'
    })
    expect(ownerMintsOwner.status).toBe(200)
  })

  it('changes roles, upgrading a member into a manager', async () => {
    const member = await signInThroughDevIdp(app, { email: 'rising@acme.dev', orgs: 'Acme:Member' })
    const denied = await post(member, `/v1/desktop/orgs/${orgId}/invites`, {
      email: 'x@acme.dev',
      role: 'member'
    })
    expect(denied.status).toBe(403)

    const promote = await post(owner, `/v1/desktop/orgs/${orgId}/members/role`, {
      userId: member.cloud.userId,
      role: 'admin'
    })
    expect(promote.status).toBe(200)

    const allowed = await post(member, `/v1/desktop/orgs/${orgId}/invites`, {
      email: 'x@acme.dev',
      role: 'member'
    })
    expect(allowed.status).toBe(200)
  })

  it('revokes invites so they stop applying at sign-in, and removes members', async () => {
    await post(owner, `/v1/desktop/orgs/${orgId}/invites`, {
      email: 'gone@acme.dev',
      role: 'member'
    })
    const revoke = await post(owner, `/v1/desktop/orgs/${orgId}/invites/revoke`, {
      email: 'gone@acme.dev'
    })
    expect(revoke.status).toBe(200)

    const revoked = await signInThroughDevIdp(app, { email: 'gone@acme.dev', orgs: '' })
    expect(revoked.organizations ?? []).toHaveLength(0)

    const member = await signInThroughDevIdp(app, { email: 'temp@acme.dev', orgs: 'Acme:Member' })
    const remove = await post(owner, `/v1/desktop/orgs/${orgId}/members/remove`, {
      userId: member.cloud.userId
    })
    expect(remove.status).toBe(200)
    const roster = await getMembers(owner)
    expect(roster.members.some((m) => m.email === 'temp@acme.dev')).toBe(false)
  })

  it('honors the live provider roster over a token minted before a demotion', async () => {
    // C2 regression: PropelAuth reflects a role change on its live roster
    // immediately, but the access token (and the local mirror, which only
    // rebuilds on interactive login) still says "admin". Authority must follow
    // the live roster, not the stale token — otherwise a demoted admin keeps
    // power for the whole refresh-token lifetime.
    let liveRole: OrgRole = 'admin'
    const { app: liveApp } = await createTestHarness({
      orgDirectory: (db) => {
        const inner = new DevOrgDirectory(db)
        const wrapped: OrgDirectory = {
          listMembers: async (org) =>
            (await inner.listMembers(org)).map((m) =>
              m.email === 'demoted@acme.dev' ? { ...m, role: liveRole } : m
            ),
          listPendingInvites: (org) => inner.listPendingInvites(org),
          invite: (org, a) => inner.invite(org, a),
          revokeInvite: (org, e) => inner.revokeInvite(org, e),
          changeRole: (org, a) => inner.changeRole(org, a),
          removeMember: (org, id) => inner.removeMember(org, id),
          applyPendingInvitesOnLogin: (a) => inner.applyPendingInvitesOnLogin!(a)
        }
        return wrapped
      }
    })
    const boss = await signInThroughDevIdp(liveApp, { email: 'boss@acme.dev', orgs: 'Acme:Owner' })
    const liveOrgId = boss.organizations?.[0]?.orgId ?? ''
    const admin = await signInThroughDevIdp(liveApp, {
      email: 'demoted@acme.dev',
      orgs: 'Acme:Admin'
    })
    const invite = async (email: string): Promise<Response> =>
      await liveApp.request(`/v1/desktop/orgs/${liveOrgId}/invites`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${admin.accessToken}`
        },
        body: JSON.stringify({ email, role: 'member' })
      })

    // While the roster still says "admin", the cached token can manage.
    expect((await invite('x@acme.dev')).status).toBe(200)

    // Provider demotes them; the desktop token is NOT refreshed.
    liveRole = 'member'
    expect((await invite('y@acme.dev')).status).toBe(403)
  })

  it('blocks self role change, self removal, and non-member access', async () => {
    const selfChange = await post(owner, `/v1/desktop/orgs/${orgId}/members/role`, {
      userId: owner.cloud.userId,
      role: 'member'
    })
    expect(selfChange.status).toBe(400)
    const selfRemove = await post(owner, `/v1/desktop/orgs/${orgId}/members/remove`, {
      userId: owner.cloud.userId
    })
    expect(selfRemove.status).toBe(400)

    const outsider = await signInThroughDevIdp(app, { email: 'out@other.dev', orgs: 'Other:Owner' })
    const denied = await app.request(`/v1/desktop/orgs/${orgId}/members`, {
      headers: { authorization: `Bearer ${outsider.accessToken}` }
    })
    expect(denied.status).toBe(403)
  })
})
