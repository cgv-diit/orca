import { describe, expect, it } from 'vitest'
import { SKILL_DATABASE_MIGRATIONS } from './skill-database-schema.js'

describe('skill database schema', () => {
  it('contains every private sharing lifecycle table and its ownership constraints', () => {
    const schema = SKILL_DATABASE_MIGRATIONS.map((migration) => migration.sql).join('\n')
    for (const table of [
      'skill_packages',
      'skill_package_versions',
      'skill_package_uploads',
      'skill_package_publication_intents',
      'skill_package_acl',
      'skill_share_records',
      'skill_share_tombstones',
      'skill_package_audit_events'
    ]) {
      expect(schema).toContain(`CREATE TABLE ${table}`)
    }
    expect(schema).toContain('UNIQUE (owner_tenant_id, slug)')
    expect(schema).toContain('PRIMARY KEY (owner_tenant_id, archive_sha256)')
    expect(schema).toContain('UNIQUE (owner_tenant_id, gcs_object_key, gcs_generation)')
    expect(schema).toContain(
      'REFERENCES skill_package_objects(owner_tenant_id, archive_sha256)'
    )
    expect(schema).toContain("principal_type IN ('organization', 'user')")
    expect(schema).toContain('deletion_started_at BIGINT')
    expect(schema).toContain('skill_package_uploads_expiry_pruning')
    expect(schema).toContain('skill_package_uploads_completion_pruning')
    expect(schema).toContain('skill_share_records_package_active')
    expect(schema).toContain('skill_share_records_retention')
    expect(schema).toContain('WHEN expires_at <= EXTRACT(EPOCH FROM now()) * 1000')
  })
})
