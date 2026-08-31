export const SKILL_DATABASE_MIGRATIONS = [
  {
    version: 1,
    sql: `
CREATE TABLE skill_packages (
  id TEXT PRIMARY KEY,
  owner_tenant_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  slug TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL,
  created_by TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  deleted_at BIGINT,
  UNIQUE (owner_tenant_id, slug)
);

CREATE TABLE skill_tenant_quota_locks (
  tenant_id TEXT PRIMARY KEY,
  created_at BIGINT NOT NULL
);

CREATE TABLE skill_rate_limit_counters (
  subject_hash TEXT NOT NULL,
  operation TEXT NOT NULL,
  window_started_at BIGINT NOT NULL,
  request_count INTEGER NOT NULL,
  expires_at BIGINT NOT NULL,
  PRIMARY KEY (subject_hash, operation, window_started_at)
);
CREATE INDEX skill_rate_limit_counters_expiry ON skill_rate_limit_counters(expires_at);

CREATE TABLE skill_package_objects (
  owner_tenant_id TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL,
  package_digest TEXT NOT NULL,
  gcs_object_key TEXT NOT NULL,
  gcs_generation TEXT NOT NULL,
  compressed_bytes BIGINT NOT NULL,
  extracted_bytes BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  deletion_pending_at BIGINT,
  deleted_at BIGINT,
  PRIMARY KEY (owner_tenant_id, archive_sha256),
  UNIQUE (owner_tenant_id, gcs_object_key, gcs_generation)
);

CREATE TABLE skill_package_versions (
  id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL REFERENCES skill_packages(id),
  owner_tenant_id TEXT NOT NULL,
  package_digest TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL,
  gcs_object_key TEXT NOT NULL,
  gcs_generation TEXT NOT NULL,
  compressed_bytes BIGINT NOT NULL,
  extracted_bytes BIGINT NOT NULL,
  manifest_json JSONB NOT NULL,
  release_notes TEXT NOT NULL,
  publication_state TEXT NOT NULL CHECK (publication_state IN ('published', 'deleted')),
  created_by TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  deleted_at BIGINT,
  UNIQUE (package_id, package_digest),
  FOREIGN KEY (owner_tenant_id, archive_sha256)
    REFERENCES skill_package_objects(owner_tenant_id, archive_sha256)
);
CREATE INDEX skill_package_versions_package_created
  ON skill_package_versions(package_id, created_at DESC);

CREATE TABLE skill_package_uploads (
  id TEXT PRIMARY KEY,
  owner_tenant_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  quarantine_key TEXT NOT NULL UNIQUE,
  gcs_generation TEXT,
  expected_archive_sha256 TEXT NOT NULL,
  expected_compressed_bytes BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  finalization_state TEXT NOT NULL CHECK (
    finalization_state IN ('pending', 'finalizing', 'complete', 'failed')
  ),
  finalization_started_at BIGINT,
  published_version_id TEXT REFERENCES skill_package_versions(id),
  failure_category TEXT,
  created_at BIGINT NOT NULL,
  completed_at BIGINT
);
CREATE INDEX skill_package_uploads_owner_expiry
  ON skill_package_uploads(owner_tenant_id, owner_user_id, expires_at);

CREATE TABLE skill_package_acl (
  package_id TEXT NOT NULL REFERENCES skill_packages(id),
  principal_type TEXT NOT NULL CHECK (principal_type IN ('organization', 'user')),
  principal_id TEXT NOT NULL,
  permission TEXT NOT NULL CHECK (permission IN ('read', 'manage')),
  created_by TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  PRIMARY KEY (package_id, principal_type, principal_id)
);
CREATE INDEX skill_package_acl_principal
  ON skill_package_acl(principal_type, principal_id, package_id);

CREATE TABLE skill_share_records (
  id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL REFERENCES skill_packages(id),
  pinned_version_id TEXT REFERENCES skill_package_versions(id),
  created_by TEXT NOT NULL,
  created_at BIGINT NOT NULL,
  expires_at BIGINT,
  revoked_at BIGINT
);
CREATE INDEX skill_share_records_active
  ON skill_share_records(id, revoked_at, expires_at);

CREATE TABLE skill_package_audit_events (
  id TEXT PRIMARY KEY,
  package_id TEXT REFERENCES skill_packages(id),
  version_id TEXT REFERENCES skill_package_versions(id),
  actor_user_id TEXT,
  actor_tenant_id TEXT,
  event_type TEXT NOT NULL,
  outcome TEXT NOT NULL,
  detail_json JSONB NOT NULL,
  created_at BIGINT NOT NULL
);
CREATE INDEX skill_package_audit_events_package_created
  ON skill_package_audit_events(package_id, created_at DESC);
`
  },
  {
    version: 2,
    sql: `
ALTER TABLE skill_package_objects ADD COLUMN deletion_started_at BIGINT;

CREATE TABLE skill_package_publication_intents (
  upload_id TEXT PRIMARY KEY REFERENCES skill_package_uploads(id),
  owner_tenant_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  package_id TEXT NOT NULL,
  version_id TEXT NOT NULL,
  package_digest TEXT NOT NULL,
  archive_sha256 TEXT NOT NULL,
  gcs_object_key TEXT NOT NULL,
  gcs_generation TEXT,
  compressed_bytes BIGINT NOT NULL,
  extracted_bytes BIGINT NOT NULL,
  created_at BIGINT NOT NULL,
  copy_completed_at BIGINT,
  UNIQUE (owner_tenant_id, archive_sha256, upload_id)
);
CREATE INDEX skill_package_publication_intents_tenant
  ON skill_package_publication_intents(owner_tenant_id, archive_sha256);
`
  },
  {
    version: 3,
    sql: `
CREATE INDEX skill_package_uploads_expiry_pruning
  ON skill_package_uploads(expires_at, id);
CREATE INDEX skill_package_uploads_completion_pruning
  ON skill_package_uploads(completed_at, id)
  WHERE finalization_state IN ('complete', 'failed');
`
  },
  {
    version: 4,
    sql: `
CREATE INDEX skill_share_records_package_active
  ON skill_share_records(package_id, revoked_at, expires_at, created_at DESC, id DESC);
CREATE INDEX skill_share_records_retention
  ON skill_share_records(COALESCE(revoked_at, expires_at), id)
  WHERE revoked_at IS NOT NULL OR expires_at IS NOT NULL;
`
  },
  {
    version: 5,
    sql: `
CREATE TABLE skill_share_tombstones (
  id TEXT PRIMARY KEY,
  revoked_at BIGINT
);
INSERT INTO skill_share_tombstones (id, revoked_at)
  SELECT id,
    CASE
      WHEN revoked_at IS NOT NULL THEN revoked_at
      WHEN expires_at <= EXTRACT(EPOCH FROM now()) * 1000 THEN expires_at
      ELSE NULL
    END
  FROM skill_share_records;
`
  }
] as const
