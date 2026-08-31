import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  admitAuthorizeRequest,
  AUTHORIZE_GLOBAL_RATE_LIMIT,
  AUTHORIZE_RATE_LIMIT_WINDOW_MS,
  AUTHORIZE_SOURCE_RATE_LIMIT,
  cleanupExpiredDesktopAuthRecords
} from './auth/authorize-request-admission.js'
import { openInMemoryDatabase, type SqlClient } from './db/database.js'

describe('authorize request admission', () => {
  let db: SqlClient

  beforeEach(async () => {
    db = await openInMemoryDatabase()
  })

  afterEach(async () => {
    await db.close()
  })

  it('atomically bounds concurrent requests from one hashed source', async () => {
    const now = Date.UTC(2026, 7, 7, 12)
    const source = '198.51.100.42'
    const results = await Promise.all(
      Array.from({ length: AUTHORIZE_SOURCE_RATE_LIMIT + 20 }, () =>
        admitAuthorizeRequest(db, source, now)
      )
    )

    expect(results.filter((result) => result.allowed)).toHaveLength(AUTHORIZE_SOURCE_RATE_LIMIT)
    const rows = await db.query(
      `SELECT scope_hash, request_count FROM authorize_rate_windows ORDER BY request_count DESC`
    )
    expect(rows).toHaveLength(2)
    expect(rows.some((row) => Object.values(row).includes(source))).toBe(false)
    expect(rows.map((row) => Number(row.request_count)).sort((left, right) => left - right)).toEqual([
      AUTHORIZE_SOURCE_RATE_LIMIT,
      AUTHORIZE_SOURCE_RATE_LIMIT
    ])
  })

  it('removes expired buckets while preserving the current window', async () => {
    const now = Date.UTC(2026, 7, 7, 12)
    await db.query(
      `INSERT INTO authorize_rate_windows
       (scope_hash, window_started_at, request_count) VALUES (?, ?, ?)`,
      ['old-hash', now - AUTHORIZE_RATE_LIMIT_WINDOW_MS * 3, 1]
    )

    await admitAuthorizeRequest(db, '203.0.113.8', now)

    const rows = await db.query(
      `SELECT scope_hash FROM authorize_rate_windows WHERE scope_hash = ?`,
      ['old-hash']
    )
    expect(rows).toEqual([])
  })

  it('caps one window of unique sources at the global admission bound', async () => {
    const now = Date.UTC(2026, 7, 7, 12)
    const results = await Promise.all(
      Array.from({ length: 320 }, (_, index) =>
        admitAuthorizeRequest(db, `source-${index}`, now)
      )
    )

    expect(results.filter((result) => result.allowed)).toHaveLength(AUTHORIZE_GLOBAL_RATE_LIMIT)
    const rows = await db.query(`SELECT request_count FROM authorize_rate_windows`)
    expect(rows).toHaveLength(AUTHORIZE_GLOBAL_RATE_LIMIT + 1)
    expect(Math.max(...rows.map((row) => Number(row.request_count)))).toBe(
      AUTHORIZE_GLOBAL_RATE_LIMIT
    )
  })

  it('deletes expired codes before requests and preserves live references', async () => {
    const now = Date.UTC(2026, 7, 7, 12)
    await insertUser(db)
    await insertAuthorizeRequest(db, 'expired', now - 10 * 60_000)
    await insertAuthorizeRequest(db, 'expired-with-live-code', now - 10 * 60_000)
    await insertAuthorizeRequest(db, 'live', now + 60_000)
    await insertAuthCode(db, 'expired-code', 'expired', now - 1)
    await insertAuthCode(db, 'live-code', 'expired-with-live-code', now + 60_000)

    await cleanupExpiredDesktopAuthRecords(db, now)

    expect(await ids(db, 'auth_codes', 'code_hash')).toEqual(['live-code'])
    expect(await ids(db, 'authorize_requests', 'id')).toEqual([
      'expired-with-live-code',
      'live'
    ])
  })
})

async function insertUser(db: SqlClient): Promise<void> {
  await db.query(
    `INSERT INTO users
     (id, provider, provider_user_id, email, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
    ['usr_test', 'dev', 'test', 'test@example.com', 1, 1]
  )
}

async function insertAuthorizeRequest(
  db: SqlClient,
  id: string,
  expiresAt: number
): Promise<void> {
  await db.query(
    `INSERT INTO authorize_requests
     (id, client_id, redirect_uri, state, nonce, scope, code_challenge, local_profile_id,
      upstream_state, upstream_nonce, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id, 'client', 'http://127.0.0.1/auth/callback', id, id, '', id, id, id, id, 1, expiresAt]
  )
}

async function insertAuthCode(
  db: SqlClient,
  codeHash: string,
  authorizeRequestId: string,
  expiresAt: number
): Promise<void> {
  await db.query(
    `INSERT INTO auth_codes
     (code_hash, authorize_request_id, user_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [codeHash, authorizeRequestId, 'usr_test', 1, expiresAt]
  )
}

async function ids(db: SqlClient, table: string, column: string): Promise<string[]> {
  const rows = await db.query(`SELECT ${column} AS id FROM ${table} ORDER BY ${column}`)
  return rows.map((row) => String(row.id))
}
