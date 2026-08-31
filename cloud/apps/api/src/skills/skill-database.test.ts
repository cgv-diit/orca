import { DataType, newDb } from 'pg-mem'
import pg from 'pg'
import { describe, expect, it, vi } from 'vitest'
import { applySkillDatabaseMigrations } from './skill-database.js'

function memoryPool(): pg.Pool {
  const memory = newDb({ autoCreateForeignKeyIndices: true, noAstCoverageCheck: true })
  memory.public.registerFunction({
    name: 'pg_advisory_xact_lock',
    args: [DataType.integer, DataType.integer],
    returns: DataType.integer,
    impure: true,
    implementation: () => 0
  })
  const adapter = memory.adapters.createPg()
  return new adapter.Pool() as unknown as pg.Pool
}

describe('skill database migrations', () => {
  it('applies forward atomically and remains idempotent across API restarts', async () => {
    const pool = memoryPool()
    try {
      await applySkillDatabaseMigrations(pool)
      await applySkillDatabaseMigrations(pool)

      const versions = await pool.query(
        'SELECT version FROM skill_schema_migrations ORDER BY version'
      )
      expect(versions.rows).toEqual([
        { version: 1 },
        { version: 2 },
        { version: 3 },
        { version: 4 },
        { version: 5 }
      ])
      await expect(pool.query('SELECT COUNT(*) FROM skill_packages')).resolves.toBeDefined()
    } finally {
      await pool.end()
    }
  })

  it('tolerates a schema version written by a newer additive API revision', async () => {
    const pool = memoryPool()
    try {
      await applySkillDatabaseMigrations(pool)
      await pool.query('ALTER TABLE skill_packages ADD COLUMN future_label TEXT')
      await pool.query(`
        CREATE TABLE skill_future_settings (
          package_id TEXT PRIMARY KEY REFERENCES skill_packages(id),
          value TEXT NOT NULL
        )
      `)
      await pool.query(
        'INSERT INTO skill_schema_migrations (version, applied_at) VALUES ($1, $2)',
        [6, Date.now()]
      )

      await expect(applySkillDatabaseMigrations(pool)).resolves.toBeUndefined()
      await pool.query(
        `INSERT INTO skill_packages (
          id, owner_tenant_id, owner_user_id, slug, name, description,
          created_by, created_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        ['package-1', 'tenant-1', 'user-1', 'alpha', 'Alpha', '', 'user-1', Date.now()]
      )
      await pool.query(
        'INSERT INTO skill_future_settings (package_id, value) VALUES ($1, $2)',
        ['package-1', 'future-value']
      )
      const versions = await pool.query(
        'SELECT version FROM skill_schema_migrations ORDER BY version'
      )
      expect(versions.rows).toEqual([
        { version: 1 },
        { version: 2 },
        { version: 3 },
        { version: 4 },
        { version: 5 },
        { version: 6 }
      ])
      await expect(
        pool.query('SELECT value FROM skill_future_settings WHERE package_id = $1', ['package-1'])
      ).resolves.toMatchObject({ rows: [{ value: 'future-value' }] })
    } finally {
      await pool.end()
    }
  })

  it('does not record a failed migration version', async () => {
    const pool = memoryPool()
    try {
      await pool.query('CREATE TABLE skill_packages (incompatible TEXT)')

      await expect(applySkillDatabaseMigrations(pool)).rejects.toThrow()
      const versions = await pool.query('SELECT version FROM skill_schema_migrations')
      expect(versions.rows).toEqual([])
      await expect(pool.query('SELECT * FROM skill_tenant_quota_locks')).rejects.toThrow()
    } finally {
      await pool.end()
    }
  })

  it('reports connection failures through the bounded observer', async () => {
    const pool = new pg.Pool()
    vi.spyOn(pool, 'connect').mockRejectedValue(new Error('database unavailable'))
    const failed = vi.fn()
    try {
      await expect(applySkillDatabaseMigrations(pool, { failed })).rejects.toThrow(
        'database unavailable'
      )
      expect(failed).toHaveBeenCalledOnce()
    } finally {
      await pool.end()
    }
  })
})
