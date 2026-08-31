import { createHash, randomUUID } from 'node:crypto'
import type { SqlClient } from '../db/database.js'
import { randomUrlSafeSecret } from '../ids.js'

const AUTHORIZE_REQUEST_TTL_MS = 10 * 60 * 1000
export const AUTH_CODE_TTL_MS = 5 * 60 * 1000

export type AuthorizeRequestRecord = {
  id: string
  clientId: string
  redirectUri: string
  state: string
  nonce: string
  scope: string
  codeChallenge: string
  localProfileId: string
  upstreamState: string
  upstreamNonce: string
  expiresAt: number
  completedAt: number | null
}

export async function createAuthorizeRequest(
  db: SqlClient,
  args: {
    clientId: string
    redirectUri: string
    state: string
    nonce: string
    scope: string
    codeChallenge: string
    localProfileId: string
  }
): Promise<AuthorizeRequestRecord> {
  const now = Date.now()
  const record: AuthorizeRequestRecord = {
    id: `authreq_${randomUUID()}`,
    ...args,
    // Fresh state/nonce for the upstream IdP leg: the desktop's values are
    // never forwarded, so the two legs can't be correlated or replayed
    // against each other.
    upstreamState: randomUrlSafeSecret(24),
    upstreamNonce: randomUrlSafeSecret(24),
    expiresAt: now + AUTHORIZE_REQUEST_TTL_MS,
    completedAt: null
  }
  await db.query(
    `INSERT INTO authorize_requests
     (id, client_id, redirect_uri, state, nonce, scope, code_challenge, local_profile_id,
      upstream_state, upstream_nonce, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      record.id,
      record.clientId,
      record.redirectUri,
      record.state,
      record.nonce,
      record.scope,
      record.codeChallenge,
      record.localProfileId,
      record.upstreamState,
      record.upstreamNonce,
      now,
      record.expiresAt
    ]
  )
  return record
}

export async function findAuthorizeRequestByUpstreamState(
  db: SqlClient,
  upstreamState: string
): Promise<AuthorizeRequestRecord | null> {
  const row = (
    await db.query(
      `SELECT id, client_id, redirect_uri, state, nonce, scope, code_challenge, local_profile_id,
              upstream_state, upstream_nonce, expires_at, completed_at
       FROM authorize_requests WHERE upstream_state = ?`,
      [upstreamState]
    )
  )[0]
  if (!row) {
    return null
  }
  return {
    id: String(row.id),
    clientId: String(row.client_id),
    redirectUri: String(row.redirect_uri),
    state: String(row.state),
    nonce: String(row.nonce),
    scope: String(row.scope),
    codeChallenge: String(row.code_challenge),
    localProfileId: String(row.local_profile_id),
    upstreamState: String(row.upstream_state),
    upstreamNonce: String(row.upstream_nonce),
    expiresAt: Number(row.expires_at),
    completedAt: row.completed_at === null ? null : Number(row.completed_at)
  }
}

export async function markAuthorizeRequestCompleted(db: SqlClient, id: string): Promise<void> {
  await db.query(`UPDATE authorize_requests SET completed_at = ? WHERE id = ?`, [Date.now(), id])
}

function hashCode(code: string): string {
  return createHash('sha256').update(code).digest('hex')
}

export async function issueDesktopAuthCode(
  db: SqlClient,
  args: { authorizeRequestId: string; userId: string }
): Promise<string> {
  const code = `oac_${randomUrlSafeSecret(32)}`
  const now = Date.now()
  await db.query(
    `INSERT INTO auth_codes (code_hash, authorize_request_id, user_id, created_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    [hashCode(code), args.authorizeRequestId, args.userId, now, now + AUTH_CODE_TTL_MS]
  )
  return code
}

export type ConsumedAuthCode = {
  authorizeRequestId: string
  userId: string
}

// Single use: consumption is one atomic conditional UPDATE ... RETURNING so
// two concurrent presentations race safely under Postgres — exactly one marks
// the row and gets the payload; every later replay finds nothing.
export async function consumeDesktopAuthCode(
  db: SqlClient,
  code: string
): Promise<ConsumedAuthCode | null> {
  const now = Date.now()
  const rows = await db.query(
    `UPDATE auth_codes SET consumed_at = ?
     WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?
     RETURNING authorize_request_id, user_id`,
    [now, hashCode(code), now]
  )
  const row = rows[0]
  if (!row) {
    return null
  }
  return { authorizeRequestId: String(row.authorize_request_id), userId: String(row.user_id) }
}

export function verifyPkce(codeVerifier: string, codeChallenge: string): boolean {
  if (codeVerifier.length < 43 || codeVerifier.length > 128) {
    return false
  }
  const computed = createHash('sha256').update(codeVerifier).digest('base64url')
  return computed === codeChallenge
}

// RFC 8252 loopback redirect: plain HTTP is only acceptable to the loopback
// interface; the port is chosen per-flow by the desktop.
export function isAllowedDesktopRedirectUri(value: string): boolean {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return false
  }
  const loopback =
    parsed.hostname === '127.0.0.1' || parsed.hostname === '[::1]' || parsed.hostname === '::1'
  return parsed.protocol === 'http:' && loopback && parsed.pathname === '/auth/callback'
}
