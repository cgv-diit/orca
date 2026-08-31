import pg from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { applySkillDatabaseMigrations } from './skill-database.js'
import { SKILL_DATABASE_MIGRATIONS } from './skill-database-schema.js'

const postgresUrl = ephemeralPostgresUrl(process.env.ORCA_SKILLS_TEST_POSTGRES_URL)

function ephemeralPostgresUrl(value: string | undefined): string | undefined {
  if (!value) return undefined
  const url = new URL(value)
  if (!['127.0.0.1', 'localhost'].includes(url.hostname) || url.pathname !== '/orca_skills_migration_test') {
    throw new Error('ORCA_SKILLS_TEST_POSTGRES_URL must target the local orca_skills_migration_test database')
  }
  return value
}

describe.skipIf(!postgresUrl)('skill database migrations on PostgreSQL', () => {
  it('rolls back a failed migration and serializes concurrent API startup', async () => {
    const pool = new pg.Pool({ connectionString: postgresUrl, max: 12 })
    try {
      await pool.query('DROP SCHEMA public CASCADE')
      await pool.query('CREATE SCHEMA public')
      await pool.query('CREATE TABLE skill_packages (incompatible TEXT)')

      const failed = vi.fn()
      await expect(applySkillDatabaseMigrations(pool, { failed })).rejects.toThrow()
      expect(failed).toHaveBeenCalledOnce()
      const rolledBack = await pool.query<{ migrations: string | null; partial: string | null }>(
        `SELECT
           to_regclass('public.skill_schema_migrations')::text AS migrations,
           to_regclass('public.skill_tenant_quota_locks')::text AS partial`
      )
      expect(rolledBack.rows).toEqual([{ migrations: null, partial: null }])

      await pool.query('DROP TABLE skill_packages')
      await Promise.all(Array.from({ length: 8 }, () => applySkillDatabaseMigrations(pool)))

      const versions = await pool.query<{ version: string }>(
        'SELECT version FROM skill_schema_migrations ORDER BY version'
      )
      expect(versions.rows).toEqual([
        { version: '1' },
        { version: '2' },
        { version: '3' },
        { version: '4' },
        { version: '5' }
      ])
      const tables = await pool.query<{ table_name: string }>(
        `SELECT table_name
         FROM information_schema.tables
         WHERE table_schema = 'public' AND table_name LIKE 'skill_%'
         ORDER BY table_name`
      )
      expect(tables.rows.map((row) => row.table_name)).toContain('skill_package_versions')
      expect(tables.rows.map((row) => row.table_name)).toContain(
        'skill_package_publication_intents'
      )
      expect(tables.rows.map((row) => row.table_name)).toContain('skill_share_records')
    } finally {
      await pool.end()
    }
  })

  it('backfills only terminal share IDs into tombstones', async () => {
    const pool = new pg.Pool({ connectionString: postgresUrl, max: 2 })
    const now = Date.now()
    try {
      await pool.query('DROP SCHEMA public CASCADE')
      await pool.query('CREATE SCHEMA public')
      for (const migration of SKILL_DATABASE_MIGRATIONS.slice(0, 4)) {
        await pool.query(migration.sql)
      }
      await pool.query(
        `INSERT INTO skill_packages (
           id, owner_tenant_id, owner_user_id, slug, name, description,
           created_by, created_at
         ) VALUES ('package_1', 'tenant_1', 'user_1', 'package-1', 'Package', '', 'user_1', $1)`,
        [now]
      )
      await pool.query(
        `INSERT INTO skill_share_records (
           id, package_id, created_by, created_at, expires_at, revoked_at
         ) VALUES
           ('active_expiring', 'package_1', 'user_1', $1, $2, NULL),
           ('expired', 'package_1', 'user_1', $1, $3, NULL),
           ('revoked', 'package_1', 'user_1', $1, NULL, $4)`,
        [now, now + 60_000, now - 60_000, now - 30_000]
      )

      await pool.query(SKILL_DATABASE_MIGRATIONS[4]!.sql)

      const tombstones = await pool.query<{ id: string; revoked_at: string | null }>(
        'SELECT id, revoked_at FROM skill_share_tombstones ORDER BY id'
      )
      expect(tombstones.rows).toEqual([
        { id: 'active_expiring', revoked_at: null },
        { id: 'expired', revoked_at: String(now - 60_000) },
        { id: 'revoked', revoked_at: String(now - 30_000) }
      ])
    } finally {
      await pool.end()
    }
  })
})
