import pg from 'pg'
import { SKILL_DATABASE_MIGRATIONS } from './skill-database-schema.js'

const SKILL_MIGRATION_LOCK_NAMESPACE = 0x4f524341
const SKILL_MIGRATION_LOCK_ID = 0x534b494c
const SKILL_DATABASE_OPERATION_TIMEOUT_MS = 8_000

export type SkillDatabase = {
  pool: pg.Pool
  close(): Promise<void>
}

export type SkillDatabaseMigrationObserver = {
  failed(): void
}

export type SkillDatabaseMigrationRunner = (
  databaseUrl: string,
  observer?: SkillDatabaseMigrationObserver
) => Promise<void>

export async function applySkillDatabaseMigrations(
  pool: pg.Pool,
  observer?: SkillDatabaseMigrationObserver
): Promise<void> {
  let client: pg.PoolClient | undefined
  try {
    client = await pool.connect()
    await client.query('BEGIN')
    await client.query('SELECT pg_advisory_xact_lock($1, $2)', [
      SKILL_MIGRATION_LOCK_NAMESPACE,
      SKILL_MIGRATION_LOCK_ID
    ])
    await client.query(`
      CREATE TABLE IF NOT EXISTS skill_schema_migrations (
        version BIGINT PRIMARY KEY,
        applied_at BIGINT NOT NULL
      )
    `)
    const result = await client.query<{ version: string }>(
      'SELECT version FROM skill_schema_migrations ORDER BY version'
    )
    const applied = new Set(result.rows.map((row) => Number(row.version)))
    for (const migration of SKILL_DATABASE_MIGRATIONS) {
      if (applied.has(migration.version)) continue
      await client.query(migration.sql)
      await client.query(
        'INSERT INTO skill_schema_migrations (version, applied_at) VALUES ($1, $2)',
        [migration.version, Date.now()]
      )
    }
    await client.query('COMMIT')
  } catch (error) {
    observer?.failed()
    if (client) await client.query('ROLLBACK')
    throw error
  } finally {
    client?.release()
  }
}

export async function openSkillDatabase(
  databaseUrl: string,
  observer?: SkillDatabaseMigrationObserver
): Promise<SkillDatabase> {
  const pool = new pg.Pool({
    connectionString: databaseUrl,
    max: 5,
    connectionTimeoutMillis: SKILL_DATABASE_OPERATION_TIMEOUT_MS,
    query_timeout: SKILL_DATABASE_OPERATION_TIMEOUT_MS,
    statement_timeout: SKILL_DATABASE_OPERATION_TIMEOUT_MS
  })
  try {
    await applySkillDatabaseMigrations(pool, observer)
  } catch (error) {
    await pool.end()
    throw error
  }
  return {
    pool,
    close: () => pool.end()
  }
}

export const migrateSkillDatabase: SkillDatabaseMigrationRunner = async (databaseUrl, observer) => {
  const database = await openSkillDatabase(databaseUrl, observer)
  await database.close()
}
