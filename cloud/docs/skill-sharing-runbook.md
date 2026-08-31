# Private skill sharing runbook

Private skill sharing uses the existing Orca Cloud API, a dedicated GCS bucket, and the
`orca_skills` database. Published package objects are immutable. Quarantine uploads expire after
15 minutes in PostgreSQL and are deleted from `uploads/` by GCS after one day.

## Rollout controls

Keep all three controls disabled during infrastructure and API deployment:

- `ORCA_SKILL_PACKAGE_UPLOAD_ENABLED`: upload grants, finalization, and share publication.
- `ORCA_SKILL_PACKAGE_DOWNLOAD_ENABLED`: local and remote download grants.
- `ORCA_SKILL_REMOTE_INSTALL_ENABLED`: remote-target grants requested by supported Orca clients.

The route-registration control, `ORCA_SKILL_SHARING_ENABLED`, remains off until the database
migration, bucket IAM, signing, and smoke tests pass. Disable the narrowest affected control first.
Changing these controls does not remove local installs or disable ordinary skill discovery.
When the database secret is configured, API startup applies migrations even while route registration
is off; the skill endpoints remain absent until `ORCA_SKILL_SHARING_ENABLED` is enabled.

## First response

1. Confirm the environment, API revision, flag values, and incident start time without printing
   secret values or signed policies/URLs.
2. Inspect the **Orca private skill sharing** dashboard and Cloud Run request logs filtered to
   `jsonPayload.event="orca_skill_api_request"`.
3. Disable upload grants for finalization, quarantine, database-publication, or archive-validation
   incidents. Disable download grants for bearer-authorization or signing incidents. Disable
   remote install for a remote-runtime-only incident.
4. Preserve affected database rows and GCS generations. Do not overwrite or copy a published key.
5. Record only package/version IDs, bounded error categories, GCS generations, and timestamps.
   Never record manifests, filenames, ACL membership, local paths, share URLs, grants, or package
   contents.

## Finalization saturation or corruption

- A saturated per-instance lane returns `skill_finalize_busy` with `Retry-After`; do not add an
  unbounded queue. Check Cloud Run CPU, memory, request latency, instance count, and PostgreSQL
  pool pressure before changing the fixed concurrency.
- Run **Load Skill Finalization Staging** only after a guarded wake. It submits twelve concurrent
  30-skill bundles across three bounded smoke principals, accepts only successful or explicitly
  saturated first attempts, settles saturation within a bounded retry budget, removes every
  package, and gates Cloud Run plus Cloud SQL aggregate utilization before retaining concurrency 2.
- For an identity or archive rejection, retain the pending upload row and quarantine generation
  only for the bounded diagnostic window. Compare expected size, archive SHA-256, content type,
  upload ID metadata, and validation category without downloading instruction contents into logs.
- Re-enable uploads only after a valid package passes upload, finalize, immutable promotion, and
  quarantine cleanup while existing artifact endpoints remain healthy.

## GCS or IAM signing failure

- Verify the API service account has bucket-scoped `roles/storage.objectUser` and self-scoped
  `roles/iam.serviceAccountTokenCreator`; do not create a service-account key.
- Confirm public access prevention and uniform bucket-level access remain enforced and bucket IAM
  has neither `allUsers` nor `allAuthenticatedUsers`.
- Leave downloads disabled until a five-minute generation-bound GET grant and a 15-minute exact-key
  POST policy can be issued without exposing their values.

## Database outage and migrations

- Keep the existing Cloud SQL instance's backup and point-in-time recovery policy unchanged.
- Migrations are additive and recorded in `skill_schema_migrations`. Deploy code that tolerates the
  current and next schema before applying an additive migration.
- During an outage, disable all skill routes. Do not modify the auth or Relay databases while
  repairing `orca_skills`.

## Object/database reconciliation

- Published rows record the immutable object key and generation. Deletion first revokes shares and
  marks unreferenced objects pending, then deletes the exact generation.
- Retry bounded pending deletions. Never delete an object while a retained version references its
  archive identity.
- Quarantine lifecycle deletion is a backstop; expired pending rows may be reconciled separately
  without touching `packages/v1/`.

## Deletion, organization departure, and audit handling

- Share revocation blocks the next resolution or grant. A grant already issued remains usable only
  until its generation-bound five-minute expiry; revocation never removes an installed local copy.
- Package deletion revokes active shares before versions are dereferenced. Version deletion must
  fail while an active pinned share references it, and GCS deletion must use the recorded generation.
- Before deleting an organization tenant, disable its grants and have an authorized operator revoke
  shares and access records. Preserve metadata and soft-deleted generations while retention, legal,
  or ownership-transfer requirements are unresolved.
- Product deletion is not a legal-hold mechanism. Escalate retention or erasure requests to the
  privacy/security owner; do not bypass database reference checks or the seven-day GCS recovery
  window ad hoc.
- Audit events may retain package/version IDs, actor IDs, event category, outcome, and timestamp
  under the approved audit-retention policy. They must not contain skill contents, filenames,
  manifests, ACL membership lists, paths, share URLs, policies, grants, or credentials.

## Restore

Coordinate PostgreSQL point-in-time recovery with GCS soft delete:

1. Choose a database restore point and identify the exact referenced package generations.
2. Restore metadata into an isolated database and compare references before cutover.
3. Restore only soft-deleted generations referenced by the chosen database state. GCS soft-delete
   restore can assign a new live generation when object versioning is disabled; never assume the
   deleted generation remains addressable.
4. Run **Recover Skill Object Staging** in dry-run mode with the exact package ID, version ID, and
   database generation. Apply requires `RESTORE_STAGING_SKILL_OBJECT`. The job fails if a different
   live object exists, restores only with the no-live-generation precondition, verifies content
   type, compressed size, archive SHA-256, and package digest, then transactionally repoints the
   object, every matching version, and upload history to the restored generation.
5. Verify bearer resolution and a generation-bound download before enabling grants. A retry after
   restore but before database commit resumes from the matching live generation; it never
   overwrites one.
6. Keep upload, download, and remote-install controls disabled until the full staging journey passes.

## Deployment gate

Use reviewed Terraform plans. Reject replacement of the existing artifact bucket, Cloud SQL
instance, Cloud Run services, or unrelated IAM. Staging Cloud SQL must be deliberately awakened by
its supported power workflow before database resources or migrations are applied; a targeted skill
plan must not wake it implicitly. Deploy the API with the environment's intended skill-control
values and run local and staging smoke tests before launch. Make the feature available to all
accounts at once; keep the independent controls only as operational kill switches.

Split finalization into a dedicated service if its p99 latency, memory, or CPU causes sustained
regression to existing API traffic, or if safe concurrency cannot fit within the API service's
current 512 MiB memory budget.

For the first API rollout in each environment, dispatch its deploy workflow with
`bootstrap-skill-shape=true`. The workflow accepts only the exact pre-skill serving environment
with no skill secret or Cloud SQL attachment, stamps both onto a no-traffic candidate, and retains
the normal shape, smoke, promotion, and rollback gates. Leave the input false after that revision
serves successfully.

## Partial release recovery

The API workflow promotes and verifies the API before advancing the aggregate
skill-storage monitor job. A failure in the final monitor step is therefore a
partial release, even though API traffic is healthy. Keep the promoted API
revision serving and keep skill rollout controls disabled until recovery is
complete.

1. Confirm the promoted API digest and exact serving revision, then inspect
   `orca-cloud-skill-storage-monitor` in the same project and region.
2. If the job is absent, stop retrying the deploy workflow. Review and apply
   Terraform to restore the required job, runtime identity, inventory IAM,
   scheduler invoker, and dedicated app-deploy job binding. Do not create an
   ad hoc replacement job.
3. Rerun the same commit's production API workflow. It rebuilds the immutable
   digest, revalidates serving/candidate shape, and must update the existing
   monitor job successfully. A missing job now fails rather than silently
   passing.
4. Verify the job image equals the promoted API digest, run one monitored
   execution, and confirm fresh bounded inventory metrics before enabling any
   skill rollout control.

If API promotion or canonical smoke failed, use the workflow's verified API
rollback result instead; do not apply the monitor image from a failed
candidate. Record both the serving API digest and monitor digest in release
evidence so a partially recovered release cannot be mistaken for complete.
