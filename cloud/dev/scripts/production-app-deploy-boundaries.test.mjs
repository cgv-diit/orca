import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

async function source(path) {
  return await readFile(new URL(`../../${path}`, import.meta.url), 'utf8')
}

test('production app workflows require only the app deploy identity', async () => {
  for (const name of ['cloud-deploy-production.yml', 'cloud-deploy-auth-production.yml']) {
    const workflow = await source(`../.github/workflows/${name}`)
    assert.match(workflow, /PRODUCTION_GCP_APP_WORKLOAD_IDENTITY_PROVIDER/)
    assert.match(workflow, /PRODUCTION_GCP_APP_DEPLOY_SERVICE_ACCOUNT/)
    assert.match(workflow, /Require production app deploy identity/)
    assert.match(workflow, /test -n "\$\{GCP_WORKLOAD_IDENTITY_PROVIDER\}"/)
    assert.match(workflow, /test -n "\$\{GCP_DEPLOY_SERVICE_ACCOUNT\}"/)
    assert.doesNotMatch(workflow, /PRODUCTION_GCP_WORKLOAD_IDENTITY_PROVIDER/)
    assert.doesNotMatch(workflow, /PRODUCTION_GCP_DEPLOY_SERVICE_ACCOUNT/)
    assert.doesNotMatch(workflow, /if:.*PRODUCTION_GCP_/)
  }
})

test('production app WIF trust is exact and permissions are resource scoped', async () => {
  const terraform = await source('infra/terraform/github-actions.tf')
  const provider = terraform.slice(
    terraform.indexOf('resource "google_iam_workload_identity_pool_provider" "github_production_app_deploy"'),
    terraform.indexOf('resource "google_iam_workload_identity_pool_provider" "github_fence"')
  )

  for (const claim of [
    "assertion.repository == 'stablyai/orca'",
    "assertion.repository_id == '1183888342'",
    "assertion.repository_owner_id == '127256420'",
    "assertion.ref == 'refs/heads/main'",
    "assertion.environment == 'production'"
  ]) {
    assert.match(provider, new RegExp(claim.replaceAll(/[./]/g, '\\$&')))
  }
  assert.match(terraform, /stablyai\/orca\/\.github\/workflows\/cloud-deploy-production\.yml@refs\/heads\/main/)
  assert.match(terraform, /stablyai\/orca\/\.github\/workflows\/cloud-deploy-auth-production\.yml@refs\/heads\/main/)
  assert.doesNotMatch(provider, /deploy-relay|monitor-relay/)

  for (const resource of [
    'google_artifact_registry_repository_iam_member" "github_production_app_deploy_writer',
    'google_cloud_run_v2_service_iam_member" "github_production_app_api_developer',
    'google_cloud_run_v2_service_iam_member" "github_production_app_auth_developer',
    'google_cloud_run_v2_job_iam_member" "github_production_app_skill_monitor_developer'
  ]) {
    assert.match(terraform, new RegExp(`resource "${resource}`))
  }
  assert.doesNotMatch(
    terraform,
    /resource "google_project_iam_member" "github_production_app[\s\S]*?\n}/
  )
  assert.match(terraform, /github_runtime_service_account_user" \{\n\s+count = .*environment != "production"/)
  assert.match(terraform, /github_auth_runtime_service_account_user" \{\n\s+count = .*environment != "production"/)
})

test('legacy production deploy identity is relay-only and resource scoped', async () => {
  const terraform = await source('infra/terraform/github-actions.tf')
  const provider = terraform.slice(
    terraform.indexOf('resource "google_iam_workload_identity_pool_provider" "github"'),
    terraform.indexOf('resource "google_iam_workload_identity_pool_provider" "github_monitor"')
  )

  for (const claim of [
    "assertion.repository == 'stablyai/orca'",
    "assertion.repository_id == '1183888342'",
    "assertion.repository_owner_id == '127256420'",
    "assertion.ref == 'refs/heads/main'",
    "assertion.environment == 'production'"
  ]) {
    assert.match(provider, new RegExp(claim.replaceAll(/[./]/g, '\\$&')))
  }
  for (const workflow of [
    'cloud-deploy-relay-fence-broker.yml',
    'cloud-deploy-relay-production-capacity.yml',
    'cloud-deploy-relay-production-director.yml',
    'cloud-deploy-relay-production-multi-target.yml',
    'cloud-deploy-relay-production.yml',
    'cloud-publish-relay-production.yml'
  ]) {
    assert.match(
      terraform,
      new RegExp(`stablyai/orca/\\.github/workflows/${workflow.replace('.', '\\.')}@refs/heads/main`)
    )
  }
  assert.doesNotMatch(provider, /deploy-production\.yml|deploy-auth-production\.yml/)
  assert.match(terraform, /github_artifact_writer" \{\n\s+count = .*environment != "production"/)
  assert.match(terraform, /github_cloud_run_developer" \{\n\s+count = .*environment != "production"/)
  assert.match(terraform, /github_production_relay_writer/)
  assert.match(terraform, /github_production_relay_director_developer/)
  assert.match(terraform, /github_production_relay_fence_broker_developer/)
})

test('production deploy hardening fails closed on monitor and secret prerequisites', async () => {
  const workflow = await source('../.github/workflows/cloud-deploy-production.yml')
  const monitor = workflow.slice(workflow.indexOf('- name: Update aggregate skill storage monitor image'))
  assert.match(monitor, /gcloud run jobs describe/)
  assert.match(monitor, /gcloud run jobs update/)
  assert.doesNotMatch(monitor, /if gcloud run jobs describe/)

  const main = await source('infra/terraform/main.tf')
  const auth = await source('infra/terraform/auth.tf')
  assert.match(main, /google_secret_manager_secret_version\.skills_database_url/)
  assert.match(auth, /google_secret_manager_secret_version\.auth_database_url/)
})

test('skill bearer request logs and production notification routing fail closed', async () => {
  const observability = await source('infra/terraform/skill-observability.tf')
  const production = await source('infra/terraform/environments/production.tfvars')
  assert.match(observability, /\/v1\/skill-shares\//)
  assert.match(observability, /\/skills\/share\//)
  assert.match(observability, /var\.environment != "production" \|\| length\(var\.skill_alert_notification_channels\) > 0/)
  assert.match(observability, /do not reuse a Relay alert channel/)
  assert.match(production, /projects\/onorca-cloud\/notificationChannels\/3697706536040647944/)
  assert.doesNotMatch(
    production,
    /skill_alert_notification_channels\s*=\s*\["projects\/onorca-cloud\/notificationChannels\/4879431412695417284"\]/
  )
})
