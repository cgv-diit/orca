import { createHash } from 'node:crypto'
import type { SqlClient, SqlRow } from '../db/database.js'
import { newRefreshTokenFamilyId, randomUrlSafeSecret } from '../ids.js'

export type IssuedRefreshToken = {
  token: string
  familyId: string
}

export type RefreshTokenRecord = {
  tokenHash: string
  familyId: string
  userId: string
  profileId: string
  expiresAt: number
  rotatedAt: number | null
  revokedAt: number | null
}

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function rowToRecord(row: SqlRow): RefreshTokenRecord {
  return {
    tokenHash: String(row.token_hash),
    familyId: String(row.family_id),
    userId: String(row.user_id),
    profileId: String(row.profile_id),
    expiresAt: Number(row.expires_at),
    rotatedAt: row.rotated_at === null ? null : Number(row.rotated_at),
    revokedAt: row.revoked_at === null ? null : Number(row.revoked_at)
  }
}

export async function issueRefreshToken(
  db: SqlClient,
  args: { userId: string; profileId: string; ttlMs: number; familyId?: string }
): Promise<IssuedRefreshToken> {
  const token = `ort_${randomUrlSafeSecret(32)}`
  const familyId = args.familyId ?? newRefreshTokenFamilyId()
  const now = Date.now()
  await db.query(
    `INSERT INTO refresh_tokens (token_hash, family_id, user_id, profile_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [hashToken(token), familyId, args.userId, args.profileId, now, now + args.ttlMs]
  )
  return { token, familyId }
}

export async function findRefreshToken(
  db: SqlClient,
  token: string
): Promise<RefreshTokenRecord | null> {
  const rows = await db.query(
    `SELECT token_hash, family_id, user_id, profile_id, expires_at, rotated_at, revoked_at
     FROM refresh_tokens WHERE token_hash = ?`,
    [hashToken(token)]
  )
  return rows[0] ? rowToRecord(rows[0]) : null
}

export async function revokeRefreshTokenFamily(db: SqlClient, familyId: string): Promise<void> {
  await db.query(
    `UPDATE refresh_tokens SET revoked_at = ? WHERE family_id = ? AND revoked_at IS NULL`,
    [Date.now(), familyId]
  )
}

export type RotationResult =
  | { status: 'rotated'; token: string; record: RefreshTokenRecord }
  | { status: 'reuse-detected' }
  | { status: 'invalid' }

// Rotation is a single conditional UPDATE ... RETURNING so two concurrent
// refreshes with the same token race safely under Postgres: exactly one wins;
// the loser (and any later replay) is treated as reuse and the whole family
// is revoked, because a replayed refresh token means it leaked or a client
// forked its state.
export async function rotateRefreshToken(
  db: SqlClient,
  presentedToken: string,
  ttlMs: number
): Promise<RotationResult> {
  const now = Date.now()
  const won = await db.query(
    `UPDATE refresh_tokens SET rotated_at = ?
     WHERE token_hash = ? AND rotated_at IS NULL AND revoked_at IS NULL AND expires_at > ?
     RETURNING token_hash, family_id, user_id, profile_id, expires_at, rotated_at, revoked_at`,
    [now, hashToken(presentedToken), now]
  )
  const winner = won[0]
  if (winner && winner.token_hash !== undefined) {
    const record = rowToRecord(winner)
    const issued = await issueRefreshToken(db, {
      userId: record.userId,
      profileId: record.profileId,
      ttlMs,
      familyId: record.familyId
    })
    return { status: 'rotated', token: issued.token, record }
  }

  const existing = await findRefreshToken(db, presentedToken)
  if (!existing) {
    return { status: 'invalid' }
  }
  // A merely-expired live token is invalid, not evidence of theft.
  if (existing.expiresAt <= now && existing.rotatedAt === null && existing.revokedAt === null) {
    return { status: 'invalid' }
  }
  await revokeRefreshTokenFamily(db, existing.familyId)
  return { status: 'reuse-detected' }
}
