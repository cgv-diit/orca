import type { SqlClient } from '../db/database.js'
import type { IdentityAssertion } from '../idp/identity-provider.js'
import { newOrgId, newUserId } from '../ids.js'

export type UserRecord = {
  id: string
  email: string
  displayName: string | undefined
}

export type OrgMembership = {
  orgId: string
  name: string
  role: string | undefined
}

// Maps provider identities to stable Orca IDs and mirrors org memberships.
// Membership rows are replaced wholesale on every login/refresh from the IdP,
// which is what clears stale active orgs downstream.
export async function upsertIdentity(
  db: SqlClient,
  assertion: IdentityAssertion
): Promise<{ user: UserRecord; memberships: OrgMembership[] }> {
  const now = Date.now()
  const existing = (
    await db.query(`SELECT id FROM users WHERE provider = ? AND provider_user_id = ?`, [
      assertion.provider,
      assertion.providerUserId
    ])
  )[0]

  let userId: string
  if (existing) {
    userId = String(existing.id)
    await db.query(`UPDATE users SET email = ?, display_name = ?, updated_at = ? WHERE id = ?`, [
      assertion.email,
      assertion.displayName ?? null,
      now,
      userId
    ])
  } else {
    userId = newUserId()
    await db.query(
      `INSERT INTO users (id, provider, provider_user_id, email, display_name, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        userId,
        assertion.provider,
        assertion.providerUserId,
        assertion.email,
        assertion.displayName ?? null,
        now,
        now
      ]
    )
  }

  const memberships: OrgMembership[] = []
  await db.query(`DELETE FROM org_memberships WHERE user_id = ?`, [userId])
  for (const org of assertion.organizations) {
    const existingOrg = (
      await db.query(`SELECT id FROM orgs WHERE provider = ? AND provider_org_id = ?`, [
        assertion.provider,
        org.providerOrgId
      ])
    )[0]
    let orgId: string
    if (existingOrg) {
      orgId = String(existingOrg.id)
      await db.query(`UPDATE orgs SET name = ?, updated_at = ? WHERE id = ?`, [org.name, now, orgId])
    } else {
      orgId = newOrgId()
      await db.query(
        `INSERT INTO orgs (id, provider, provider_org_id, name, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [orgId, assertion.provider, org.providerOrgId, org.name, now, now]
      )
    }
    await db.query(
      `INSERT INTO org_memberships (user_id, org_id, role, updated_at) VALUES (?, ?, ?, ?)`,
      [userId, orgId, org.role ?? null, now]
    )
    memberships.push({ orgId, name: org.name, role: org.role })
  }

  return {
    user: { id: userId, email: assertion.email, displayName: assertion.displayName },
    memberships
  }
}

export async function getUser(db: SqlClient, userId: string): Promise<UserRecord | null> {
  const row = (
    await db.query(`SELECT id, email, display_name FROM users WHERE id = ?`, [userId])
  )[0]
  if (!row) {
    return null
  }
  return {
    id: String(row.id),
    email: String(row.email),
    displayName: row.display_name === null ? undefined : String(row.display_name)
  }
}

export async function getMemberships(db: SqlClient, userId: string): Promise<OrgMembership[]> {
  const rows = await db.query(
    `SELECT m.org_id, o.name, m.role FROM org_memberships m
     JOIN orgs o ON o.id = m.org_id WHERE m.user_id = ? ORDER BY o.name`,
    [userId]
  )
  return rows.map((row) => ({
    orgId: String(row.org_id),
    name: String(row.name),
    role: row.role === null ? undefined : String(row.role)
  }))
}

export async function getOrgName(db: SqlClient, orgId: string): Promise<string | null> {
  const row = (await db.query(`SELECT name FROM orgs WHERE id = ?`, [orgId]))[0]
  return row ? String(row.name) : null
}
