import type { SqlClient, SqlRow } from '../db/database.js'
import { newCloudProfileId } from '../ids.js'

export type CloudProfileRecord = {
  id: string
  userId: string
  orgId: string | null
  displayName: string
  localProfileId: string | null
  linkedAt: number
}

function rowToProfile(row: SqlRow): CloudProfileRecord {
  return {
    id: String(row.id),
    userId: String(row.user_id),
    orgId: row.org_id === null ? null : String(row.org_id),
    displayName: String(row.display_name),
    localProfileId: row.local_profile_id === null ? null : String(row.local_profile_id),
    linkedAt: Number(row.created_at)
  }
}

const PROFILE_COLUMNS = `id, user_id, org_id, display_name, local_profile_id, created_at`

export async function getCloudProfile(
  db: SqlClient,
  profileId: string
): Promise<CloudProfileRecord | null> {
  const row = (
    await db.query(
      `SELECT ${PROFILE_COLUMNS} FROM cloud_profiles WHERE id = ? AND archived_at IS NULL`,
      [profileId]
    )
  )[0]
  return row ? rowToProfile(row) : null
}

// Linking is idempotent per (user, desktop-local profile): reconnecting the
// same desktop profile reuses its cloud profile instead of minting a new one.
export async function linkOrCreateProfileForLocal(
  db: SqlClient,
  args: {
    userId: string
    localProfileId: string
    displayName: string
    defaultOrgId: string | null
  }
): Promise<CloudProfileRecord> {
  const existing = (
    await db.query(
      `SELECT ${PROFILE_COLUMNS} FROM cloud_profiles
       WHERE user_id = ? AND local_profile_id = ? AND archived_at IS NULL`,
      [args.userId, args.localProfileId]
    )
  )[0]
  if (existing) {
    return rowToProfile(existing)
  }
  return createCloudProfile(db, {
    userId: args.userId,
    orgId: args.defaultOrgId,
    displayName: args.displayName,
    localProfileId: args.localProfileId
  })
}

export async function createCloudProfile(
  db: SqlClient,
  args: {
    userId: string
    orgId: string | null
    displayName: string
    localProfileId?: string
  }
): Promise<CloudProfileRecord> {
  const now = Date.now()
  const id = newCloudProfileId()
  await db.query(
    `INSERT INTO cloud_profiles (id, user_id, org_id, display_name, local_profile_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [id, args.userId, args.orgId, args.displayName, args.localProfileId ?? null, now, now]
  )
  const created = await getCloudProfile(db, id)
  if (!created) {
    throw new Error('cloud profile insert failed')
  }
  return created
}

export async function setProfileActiveOrg(
  db: SqlClient,
  profileId: string,
  orgId: string | null
): Promise<void> {
  await db.query(`UPDATE cloud_profiles SET org_id = ?, updated_at = ? WHERE id = ?`, [
    orgId,
    Date.now(),
    profileId
  ])
}
