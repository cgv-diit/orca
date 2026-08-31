import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import pg from 'pg'

// Async SQL boundary with two backends: embedded SQLite (local dev, tests,
// on-prem single-node) and Postgres (Cloud SQL in staging/prod). Queries are
// written once in `?`-placeholder portable SQL; the Postgres client rewrites
// placeholders to $n. Keep the shared DDL and every query inside the portable
// subset both engines support (ON CONFLICT, RETURNING, BIGINT, TEXT).
export type SqlRow = Record<string, unknown>

export interface SqlClient {
  query(sql: string, params?: unknown[]): Promise<SqlRow[]>
  transaction<T>(operation: (transaction: SqlClient) => Promise<T>): Promise<T>
  close(): Promise<void>
}

// BIGINT: epoch-millisecond timestamps overflow PG INTEGER; SQLite treats
// BIGINT as INTEGER affinity, so one DDL serves both engines.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_user_id TEXT NOT NULL,
  email TEXT NOT NULL,
  display_name TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (provider, provider_user_id)
);

CREATE TABLE IF NOT EXISTS orgs (
  id TEXT PRIMARY KEY,
  provider TEXT NOT NULL,
  provider_org_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  UNIQUE (provider, provider_org_id)
);

CREATE TABLE IF NOT EXISTS org_memberships (
  user_id TEXT NOT NULL REFERENCES users(id),
  org_id TEXT NOT NULL REFERENCES orgs(id),
  role TEXT,
  updated_at BIGINT NOT NULL,
  PRIMARY KEY (user_id, org_id)
);

CREATE TABLE IF NOT EXISTS cloud_profiles (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id),
  org_id TEXT REFERENCES orgs(id),
  display_name TEXT NOT NULL,
  local_profile_id TEXT,
  created_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL,
  archived_at BIGINT
);
CREATE INDEX IF NOT EXISTS cloud_profiles_user_local
  ON cloud_profiles(user_id, local_profile_id);

CREATE TABLE IF NOT EXISTS authorize_requests (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  redirect_uri TEXT NOT NULL,
  state TEXT NOT NULL,
  nonce TEXT NOT NULL,
  scope TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  local_profile_id TEXT NOT NULL,
  upstream_state TEXT NOT NULL UNIQUE,
  upstream_nonce TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  completed_at BIGINT
);
CREATE INDEX IF NOT EXISTS authorize_requests_expires_at ON authorize_requests(expires_at);

CREATE TABLE IF NOT EXISTS auth_codes (
  code_hash TEXT PRIMARY KEY,
  authorize_request_id TEXT NOT NULL REFERENCES authorize_requests(id),
  user_id TEXT NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  consumed_at BIGINT
);
CREATE INDEX IF NOT EXISTS auth_codes_expires_at ON auth_codes(expires_at);
CREATE INDEX IF NOT EXISTS auth_codes_authorize_request ON auth_codes(authorize_request_id);

CREATE TABLE IF NOT EXISTS authorize_rate_windows (
  scope_hash TEXT NOT NULL,
  window_started_at BIGINT NOT NULL,
  request_count BIGINT NOT NULL,
  PRIMARY KEY (scope_hash, window_started_at)
);
CREATE INDEX IF NOT EXISTS authorize_rate_windows_started_at
  ON authorize_rate_windows(window_started_at);

CREATE TABLE IF NOT EXISTS refresh_tokens (
  token_hash TEXT PRIMARY KEY,
  family_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id),
  profile_id TEXT NOT NULL REFERENCES cloud_profiles(id),
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  rotated_at BIGINT,
  revoked_at BIGINT
);
CREATE INDEX IF NOT EXISTS refresh_tokens_family ON refresh_tokens(family_id);

CREATE TABLE IF NOT EXISTS org_invites (
  org_id TEXT NOT NULL REFERENCES orgs(id),
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  accepted_at BIGINT,
  revoked_at BIGINT,
  PRIMARY KEY (org_id, email)
);

CREATE TABLE IF NOT EXISTS org_entitlements (
  org_id TEXT PRIMARY KEY REFERENCES orgs(id),
  flags_json TEXT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_events (
  id TEXT PRIMARY KEY,
  at BIGINT NOT NULL,
  type TEXT NOT NULL,
  user_id TEXT,
  org_id TEXT,
  profile_id TEXT,
  detail_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_at ON audit_events(at);
`

class SqliteClient implements SqlClient {
  private pendingTransactions = 0
  private transactionTail: Promise<void> = Promise.resolve()

  constructor(private readonly db: DatabaseSync) {}

  async query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    if (this.pendingTransactions > 0) await this.transactionTail
    return sqliteQuery(this.db, sql, params)
  }

  async transaction<T>(operation: (transaction: SqlClient) => Promise<T>): Promise<T> {
    this.pendingTransactions += 1
    const previous = this.transactionTail
    let release = (): void => undefined
    this.transactionTail = new Promise<void>((resolve) => {
      release = resolve
    })
    let transactionStarted = false
    try {
      await previous
      this.db.exec('BEGIN IMMEDIATE')
      transactionStarted = true
      const result = await operation(new SqliteTransactionClient(this.db))
      this.db.exec('COMMIT')
      transactionStarted = false
      return result
    } catch (error) {
      if (transactionStarted) {
        try {
          this.db.exec('ROLLBACK')
        } catch {
          // Preserve the operation or commit failure.
        }
      }
      throw error
    } finally {
      this.pendingTransactions -= 1
      release()
    }
  }

  async close(): Promise<void> {
    await this.transactionTail
    this.db.close()
  }
}

class SqliteTransactionClient implements SqlClient {
  constructor(private readonly db: DatabaseSync) {}

  async query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    return sqliteQuery(this.db, sql, params)
  }

  transaction<T>(operation: (transaction: SqlClient) => Promise<T>): Promise<T> {
    return operation(this)
  }

  async close(): Promise<void> {}
}

function sqliteQuery(db: DatabaseSync, sql: string, params: unknown[]): SqlRow[] {
  const statement = db.prepare(sql)
  // node:sqlite rejects `undefined` bind values; normalize to NULL.
  const bound = params.map((value) => (value === undefined ? null : value)) as never[]
  if (/^\s*(select|with)/i.test(sql) || /returning/i.test(sql)) {
    return statement.all(...bound) as SqlRow[]
  }
  const result = statement.run(...bound)
  return [{ changes: Number(result.changes) }]
}

class PostgresClient implements SqlClient {
  constructor(private readonly pool: pg.Pool) {}

  async query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    return postgresQuery(this.pool, sql, params)
  }

  async transaction<T>(operation: (transaction: SqlClient) => Promise<T>): Promise<T> {
    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const result = await operation(new PostgresTransactionClient(client))
      await client.query('COMMIT')
      return result
    } catch (error) {
      await client.query('ROLLBACK')
      throw error
    } finally {
      client.release()
    }
  }

  async close(): Promise<void> {
    await this.pool.end()
  }
}

class PostgresTransactionClient implements SqlClient {
  constructor(private readonly client: pg.PoolClient) {}

  query(sql: string, params: unknown[] = []): Promise<SqlRow[]> {
    return postgresQuery(this.client, sql, params)
  }

  transaction<T>(operation: (transaction: SqlClient) => Promise<T>): Promise<T> {
    return operation(this)
  }

  async close(): Promise<void> {}
}

async function postgresQuery(
  client: Pick<pg.Pool, 'query'> | Pick<pg.PoolClient, 'query'>,
  sql: string,
  params: unknown[]
): Promise<SqlRow[]> {
  const result = await client.query(toPostgresPlaceholders(sql), params)
  if (/^\s*(select|with)/i.test(sql) || /returning/i.test(sql)) {
    return result.rows as SqlRow[]
  }
  return [{ changes: result.rowCount ?? 0 }]
}

// Safe because no query in this app embeds a literal '?' inside a string.
export function toPostgresPlaceholders(sql: string): string {
  let index = 0
  return sql.replace(/\?/g, () => `$${(index += 1)}`)
}

// Write-side queries resolve to [{ changes }] so callers can keep
// "did this update anything" checks engine-agnostic.
export function changedRows(rows: SqlRow[]): number {
  const value = rows[0]?.changes
  return typeof value === 'number' ? value : 0
}

async function applySchema(client: SqlClient): Promise<void> {
  for (const statement of SCHEMA.split(';')) {
    const trimmed = statement.trim()
    if (trimmed) {
      await client.query(trimmed)
    }
  }
}

export async function openDatabase(args: {
  databaseUrl?: string | undefined
  dataDir: string
}): Promise<SqlClient> {
  if (args.databaseUrl) {
    const pool = new pg.Pool({ connectionString: args.databaseUrl, max: 10 })
    const client = new PostgresClient(pool)
    await applySchema(client)
    return client
  }
  mkdirSync(args.dataDir, { recursive: true })
  const db = new DatabaseSync(join(args.dataDir, 'orca-cloud.sqlite'))
  db.exec('PRAGMA journal_mode = WAL;')
  db.exec('PRAGMA foreign_keys = ON;')
  const client = new SqliteClient(db)
  await applySchema(client)
  return client
}

export async function openInMemoryDatabase(): Promise<SqlClient> {
  const db = new DatabaseSync(':memory:')
  db.exec('PRAGMA foreign_keys = ON;')
  const client = new SqliteClient(db)
  await applySchema(client)
  return client
}
