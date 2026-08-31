import { createHash } from 'node:crypto'
import type { SqlClient } from '../db/database.js'
import { AUTH_CODE_TTL_MS } from './authorize-requests.js'

export const AUTHORIZE_RATE_LIMIT_WINDOW_MS = 60_000
export const AUTHORIZE_SOURCE_RATE_LIMIT = 20
export const AUTHORIZE_GLOBAL_RATE_LIMIT = 300

const RATE_WINDOW_RETENTION_MS = AUTHORIZE_RATE_LIMIT_WINDOW_MS * 2

export type AuthorizeAdmission =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number }

export async function admitAuthorizeRequest(
  db: SqlClient,
  source: string,
  now = Date.now()
): Promise<AuthorizeAdmission> {
  const windowStartedAt = Math.floor(now / AUTHORIZE_RATE_LIMIT_WINDOW_MS) * AUTHORIZE_RATE_LIMIT_WINDOW_MS
  try {
    return await db.transaction(async (transaction) => {
      await transaction.query(`DELETE FROM authorize_rate_windows WHERE window_started_at < ?`, [
        windowStartedAt - RATE_WINDOW_RETENTION_MS
      ])
      if (
        !(await consumeWindow(
          transaction,
          hashScope(`source:${source}`),
          windowStartedAt,
          AUTHORIZE_SOURCE_RATE_LIMIT
        ))
      ) {
        throw new AuthorizeRateLimitError()
      }
      if (
        !(await consumeWindow(
          transaction,
          hashScope('global'),
          windowStartedAt,
          AUTHORIZE_GLOBAL_RATE_LIMIT
        ))
      ) {
        throw new AuthorizeRateLimitError()
      }
      return { allowed: true }
    })
  } catch (error) {
    if (error instanceof AuthorizeRateLimitError) return rateLimited(windowStartedAt, now)
    throw error
  }
}

export async function cleanupExpiredDesktopAuthRecords(
  db: SqlClient,
  now = Date.now()
): Promise<void> {
  await db.transaction(async (transaction) => {
    await transaction.query(`DELETE FROM auth_codes WHERE expires_at <= ?`, [now])
    await transaction.query(
      `DELETE FROM authorize_requests
       WHERE expires_at <= ?
         AND NOT EXISTS (
           SELECT 1 FROM auth_codes WHERE auth_codes.authorize_request_id = authorize_requests.id
         )`,
      [now - AUTH_CODE_TTL_MS]
    )
  })
}

async function consumeWindow(
  db: SqlClient,
  scopeHash: string,
  windowStartedAt: number,
  limit: number
): Promise<boolean> {
  const rows = await db.query(
    `INSERT INTO authorize_rate_windows
     (scope_hash, window_started_at, request_count) VALUES (?, ?, 1)
     ON CONFLICT (scope_hash, window_started_at) DO UPDATE
     SET request_count = CASE
       WHEN authorize_rate_windows.request_count <= ?
       THEN authorize_rate_windows.request_count + 1
       ELSE authorize_rate_windows.request_count
     END
     RETURNING request_count`,
    [scopeHash, windowStartedAt, limit]
  )
  return Number(rows[0]?.request_count) <= limit
}

function hashScope(scope: string): string {
  return createHash('sha256').update(`orca-authorize-rate-v1\0${scope}`).digest('hex')
}

function rateLimited(windowStartedAt: number, now: number): AuthorizeAdmission {
  return {
    allowed: false,
    retryAfterSeconds: Math.max(
      1,
      Math.ceil((windowStartedAt + AUTHORIZE_RATE_LIMIT_WINDOW_MS - now) / 1000)
    )
  }
}

class AuthorizeRateLimitError extends Error {}
