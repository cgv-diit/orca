import type { SqlClient } from '../db/database.js'
import { newAuditEventId } from '../ids.js'

export type AuditEventType =
  | 'login'
  | 'session-refresh-reuse-detected'
  | 'github-smoke-token-issued'
  | 'org-selected'
  | 'profile-created'
  | 'logout'
  | 'member-invited'
  | 'invite-revoked'
  | 'member-role-changed'
  | 'member-removed'

// Detail must already be redacted by the caller: no tokens, codes, verifiers,
// or callback URLs belong in audit rows.
export async function recordAuditEvent(
  db: SqlClient,
  event: {
    type: AuditEventType
    userId?: string
    orgId?: string | null
    profileId?: string
    detail?: Record<string, string | number | boolean | null>
  }
): Promise<void> {
  await db.query(
    `INSERT INTO audit_events (id, at, type, user_id, org_id, profile_id, detail_json)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [
      newAuditEventId(),
      Date.now(),
      event.type,
      event.userId ?? null,
      event.orgId ?? null,
      event.profileId ?? null,
      JSON.stringify(event.detail ?? {})
    ]
  )
}
