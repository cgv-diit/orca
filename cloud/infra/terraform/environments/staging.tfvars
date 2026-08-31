project_id  = "onorca-cloud-staging"
environment = "staging"
name_prefix = "orca-cloud-staging"
region      = "us-central1"

cloud_run_service_name                     = "orca-cloud-api-staging"
artifact_repository_id                     = "orca-cloud"
artifact_bucket_name                       = "onorca-cloud-staging-artifacts"
artifact_max_bytes                         = 10485760
artifact_ttl_hours                         = 720
artifact_retention_days                    = 30
skill_package_bucket_name                  = "onorca-cloud-staging-skill-packages"
skill_sharing_enabled                      = true
skill_package_upload_enabled               = true
skill_package_download_enabled             = true
skill_remote_install_enabled               = true
skill_package_max_pending_uploads_per_user = 4
skill_package_max_packages_per_tenant      = 1000
skill_package_max_stored_bytes_per_tenant  = 2147483648
skill_storage_monitor_enabled              = true
skill_storage_monitor_image                = "us-central1-docker.pkg.dev/onorca-cloud-staging/orca-cloud/api@sha256:a4c6570b1768a0380ac011bac1373237240c51778f8af5ebe35a4c885863cc12"

api_base_url              = "https://cloud-api-staging.onorca.dev"
share_base_url            = "https://share-staging.onorca.dev"
share_host_aliases        = ["staging.share.onorca.dev"]
usercontent_base_url      = "https://content-staging.orcausercontent.dev"
api_cors_origins          = ["https://share-staging.onorca.dev"]
upload_cors_origins       = ["https://share-staging.onorca.dev"]
skill_upload_cors_origins = ["https://share-staging.onorca.dev"]

# Existing staging mappings and records remain managed out of band until imported.
manage_artifact_domain_mappings = false
manage_artifact_dns             = false

min_instances               = 0
max_instances               = 5
cloud_run_cpu               = "1"
cloud_run_memory            = "512Mi"
force_destroy_buckets       = true
auth_cloud_run_service_name = "orca-cloud-auth-staging"
auth_base_url               = "https://auth-staging.onorca.dev"
auth_min_instances          = 0
auth_max_instances          = 2
auth_github_smoke_identity = {
  repository    = "stablyai/orca"
  repository_id = "1183888342"
  owner_id      = "127256420"
  workflow_ref  = "stablyai/orca/.github/workflows/cloud-deploy-staging.yml@refs/heads/main"
  ref           = "refs/heads/main"
  environment   = "staging"
  event_name    = "workflow_dispatch"
}
# These public client values match the live out-of-band staging deployment.
propelauth_auth_url  = "https://327993609.propelauthtest.com"
propelauth_client_id = "95eacdd000a859afe01ba29b7fc12102"

# Relay blue/green overlap exceeds the shared-core connection ceiling; mirror production capacity.
auth_database_tier                = "db-custom-1-3840"
auth_database_deletion_protection = false

# DNS (auth-staging.onorca.dev record + Cloud Run mapping) is managed out of
# band for now; flip to true + import to bring it under Terraform.
manage_auth_dns = false

relay_cloud_run_service_name = "orca-cloud-relay-staging"
relay_base_url               = "https://relay-staging.onorca.dev"
relay_min_instances          = 0
relay_max_instances          = 2
# Staging now exercises the production-shaped GCE data plane exclusively.
relay_cells = {}
# Keep the stable director mapping Terraform-owned while removing cell mappings.
manage_relay_domain_mapping = true
manage_relay_dns            = false

# GCE cells use exact hosts below this wildcard, for example
# c1.relay-staging.onorca.dev. Cloudflare records remain out-of-band.
relay_gce_domain          = "relay-staging.onorca.dev"
relay_gce_subnetwork_cidr = "10.42.0.0/24"
relay_gce_additional_region_subnetwork_cidrs = {
  "asia-east2" = "10.42.1.0/24"
}
relay_gce_fenced_cells = []
relay_gce_cells = {
  "staging-gce-c1" = {
    hostname          = "c1"
    zone              = "us-central1-b"
    machine_type      = "e2-standard-2"
    boot_disk_gb      = 30
    boot_image        = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-7"
    capacity_requests = 4000
    image             = "us-central1-docker.pkg.dev/onorca-cloud-staging/orca-cloud/relay@sha256:2d0f6e6db2b0eb9d6aba188698de8330f8c30b4e76badfcf0fac3f3eb9508a87"
  }
  "staging-gce-c2" = {
    hostname                    = "c2"
    zone                        = "us-central1-c"
    machine_type                = "e2-standard-2"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-7"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud-staging/orca-cloud/relay@sha256:1239830d0946dc92ded3c9edde1c0b827f584a7a2be5c177beed900056d76f69"
    connection_hard_cap         = 600
    connection_unobserved_bound = 60
  }
  "staging-gce-c3" = {
    hostname                    = "c3"
    zone                        = "us-central1-a"
    machine_type                = "e2-standard-2"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-7"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud-staging/orca-cloud/relay@sha256:9fba2a189ab3fa29853800830e77c7551ab3aaa8f43f3cd9adbdea28b876a8b9"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "staging-gce-c4" = {
    hostname                    = "c4"
    region                      = "asia-east2"
    zone                        = "asia-east2-a"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 6000
    database_pool_max           = 10
    image                       = "us-central1-docker.pkg.dev/onorca-cloud-staging/orca-cloud/relay@sha256:5aedbca5c86de24c8b4d4bf7e3b444b76c712f281ede916cb9d90f70cad1e563"
    initially_enabled           = false
    connection_hard_cap         = 3000
    connection_unobserved_bound = 60
  }
}

relay_region_rehome_source_cell_ids = ["staging-gce-c2", "staging-gce-c3"]
