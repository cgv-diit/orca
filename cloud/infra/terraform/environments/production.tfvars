project_id  = "onorca-cloud"
environment = "production"
name_prefix = "orca-cloud"
region      = "us-central1"

cloud_run_service_name                     = "orca-cloud-api"
artifact_repository_id                     = "orca-cloud"
artifact_bucket_name                       = "onorca-cloud-artifacts"
artifact_max_bytes                         = 10485760
artifact_ttl_hours                         = 720
artifact_retention_days                    = 30
skill_package_bucket_name                  = "onorca-cloud-skill-packages"
skill_sharing_enabled                      = true
skill_package_upload_enabled               = true
skill_package_download_enabled             = true
skill_remote_install_enabled               = true
skill_package_max_pending_uploads_per_user = 4
skill_package_max_packages_per_tenant      = 1000
skill_package_max_stored_bytes_per_tenant  = 2147483648
skill_storage_monitor_enabled              = true
skill_storage_monitor_image                = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/api@sha256:14f62346ba891239dc8bea50630d5297f359bec2817c816ca5906a7861325a46"
skill_alert_notification_channels = [
  "projects/onorca-cloud/notificationChannels/3697706536040647944"
]

api_base_url              = "https://cloud-api.onorca.dev"
share_base_url            = "https://share.onorca.dev"
usercontent_base_url      = "https://content.orcausercontent.dev"
api_cors_origins          = ["https://share.onorca.dev"]
upload_cors_origins       = ["https://share.onorca.dev"]
skill_upload_cors_origins = ["https://share.onorca.dev"]

manage_artifact_domain_mappings = true
manage_artifact_dns             = true

min_instances = 0
# Keeps five times the observed 30-day peak while bounding tagged rollout pools.
max_instances               = 10
cloud_run_cpu               = "1"
cloud_run_memory            = "512Mi"
force_destroy_buckets       = false
auth_cloud_run_service_name = "orca-cloud-auth"
auth_min_instances          = 1
auth_max_instances          = 2
# Our first-party auth service. auth.onorca.dev is PropelAuth's prod domain, so
# our service lives at login.onorca.dev (desktop points ORCA_CLOUD_API_URL here).
auth_base_url = "https://login.onorca.dev"
auth_github_smoke_identity = {
  repository    = "stablyai/orca"
  repository_id = "1183888342"
  owner_id      = "127256420"
  workflow_ref  = "stablyai/orca/.github/workflows/cloud-deploy-production.yml@refs/heads/main"
  ref           = "refs/heads/main"
  environment   = "production"
  event_name    = "workflow_dispatch"
}
# PropelAuth production environment (its hosted domain is auth.onorca.dev).
propelauth_auth_url  = "https://auth.onorca.dev"
propelauth_client_id = "cd60a7a57a1ee9d843b7b93ed34b3cac"

# Production DB: high-availability. REGIONAL requires a dedicated tier
# (shared-core db-f1-micro cannot do HA).
auth_database_tier                = "db-custom-4-15360"
auth_database_availability_type   = "REGIONAL"
auth_database_deletion_protection = true

# DNS (login.onorca.dev record + Cloud Run mapping) is currently managed out of
# band. Flip to true and import the existing records to bring DNS under
# Terraform (needs 1Password for the Cloudflare token at apply time).
manage_auth_dns = false

relay_cloud_run_service_name = "orca-cloud-relay"
relay_base_url               = "https://relay.onorca.dev"
# Why: public admission is a per-instance semaphore, so fleet assignment capacity is
# concurrency x instances. Scaling to 2 instances took placement failures 35% -> 70%.
relay_min_instances = 5
relay_max_instances = 5
# Production cells run only on fixed-one GCE MIGs; Cloud Run remains the director.
relay_cells                 = {}
manage_relay_domain_mapping = true
manage_relay_dns            = false

# Production GCE cells use exact hosts such as c1.relay.onorca.dev.
# The wildcard only handles DNS/TLS; the load balancer rejects unknown hosts.
relay_gce_domain          = "relay.onorca.dev"
relay_gce_subnetwork_cidr = "10.42.0.0/24"
relay_gce_additional_region_subnetwork_cidrs = {
  "asia-east2" = "10.42.1.0/24"
}
relay_gce_fenced_cells = ["production-gce-c1", "production-gce-c2", "production-gce-c3", "production-gce-c6", "production-gce-c11", "production-gce-c12"]
# Initial cells stay admission-disabled until production preflight and go-live approval.
relay_gce_cells = {
  "production-gce-c1" = {
    hostname          = "c1"
    zone              = "us-central1-a"
    machine_type      = "e2-standard-4"
    boot_disk_gb      = 30
    boot_image        = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-7"
    capacity_requests = 4000
    image             = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:36a56b106c9e6d5897135c6af829085ab8fd53c85466406d9e887a7a5cfe9a02"
    initially_enabled = false
  }
  "production-gce-c2" = {
    hostname          = "c2"
    zone              = "us-central1-b"
    machine_type      = "e2-standard-4"
    boot_disk_gb      = 30
    boot_image        = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-7"
    capacity_requests = 4000
    image             = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:36a56b106c9e6d5897135c6af829085ab8fd53c85466406d9e887a7a5cfe9a02"
    initially_enabled = false
  }
  "production-gce-c3" = {
    hostname          = "c3"
    zone              = "us-central1-c"
    machine_type      = "e2-standard-4"
    boot_disk_gb      = 30
    boot_image        = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-7"
    capacity_requests = 4000
    image             = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:19ef4e6e4a043f63d78011d1c29a395a9002ec077d03ee6931f25479fe66f349"
    initially_enabled = false
  }
  # Distinct origins let each existing cell drain without an in-place image swap.
  "production-gce-c4" = {
    hostname          = "c4"
    zone              = "us-central1-b"
    machine_type      = "e2-standard-4"
    boot_disk_gb      = 30
    boot_image        = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests = 4000
    image             = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:36a56b106c9e6d5897135c6af829085ab8fd53c85466406d9e887a7a5cfe9a02"
    initially_enabled = false
  }
  "production-gce-c5" = {
    hostname          = "c5"
    zone              = "us-central1-c"
    machine_type      = "e2-standard-4"
    boot_disk_gb      = 30
    boot_image        = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests = 4000
    image             = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:0e83408b0dc08531f1e8182019dc151afc38d63ddde4ad5cc01e40247ef3681d"
    initially_enabled = false
  }
  "production-gce-c6" = {
    hostname          = "c6"
    zone              = "us-central1-a"
    machine_type      = "e2-standard-4"
    boot_disk_gb      = 30
    boot_image        = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests = 4000
    image             = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:36a56b106c9e6d5897135c6af829085ab8fd53c85466406d9e887a7a5cfe9a02"
    initially_enabled = false
  }
  "production-gce-c7" = {
    hostname                    = "c7"
    zone                        = "us-central1-a"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c8" = {
    hostname                    = "c8"
    zone                        = "us-central1-b"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c9" = {
    hostname          = "c9"
    zone              = "us-central1-c"
    machine_type      = "e2-standard-4"
    boot_disk_gb      = 30
    boot_image        = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests = 4000
    # Canary for the control-activation fence (PR #207, main b253fcd).
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c10" = {
    hostname                    = "c10"
    zone                        = "us-central1-a"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c11" = {
    hostname                    = "c11"
    zone                        = "us-central1-b"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:e592371013188b8297e395979c70a8b42c39f4bb5f90b01190f0778279cbaef5"
    initially_enabled           = false
    connection_hard_cap         = 600
    connection_unobserved_bound = 60
  }
  "production-gce-c12" = {
    hostname                    = "c12"
    zone                        = "us-central1-c"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:3d8b388dcbf190be20491ce9c14eeafa0dccd0afbb2725712f6f9d9a754838dc"
    initially_enabled           = false
    connection_hard_cap         = 600
    connection_unobserved_bound = 60
  }
  "production-gce-c13" = {
    hostname                    = "c13"
    zone                        = "us-central1-a"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c14" = {
    hostname                    = "c14"
    zone                        = "us-central1-b"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c15" = {
    hostname                    = "c15"
    zone                        = "us-central1-c"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c16" = {
    hostname                    = "c16"
    zone                        = "us-central1-a"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c17" = {
    hostname                    = "c17"
    zone                        = "us-central1-b"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:0e83408b0dc08531f1e8182019dc151afc38d63ddde4ad5cc01e40247ef3681d"
    initially_enabled           = false
    connection_hard_cap         = 600
    connection_unobserved_bound = 60
  }
  # Canary for halved control lease renewal (PR #253, main 11256b5). Chosen as the
  # smallest live cell: ~9 connections, so a replace costs 9 reconnects, not ~400.
  "production-gce-c18" = {
    hostname                    = "c18"
    zone                        = "us-central1-c"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:0e83408b0dc08531f1e8182019dc151afc38d63ddde4ad5cc01e40247ef3681d"
    initially_enabled           = false
    connection_hard_cap         = 600
    connection_unobserved_bound = 60
  }
  "production-gce-c19" = {
    hostname                    = "c19"
    zone                        = "us-central1-b"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c20" = {
    hostname                    = "c20"
    zone                        = "us-central1-b"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  # First full-size cell on the halved lease renewal, after the C18 canary measured
  # 9.15 -> 5.32 queries per connection with zero failures. C21 also carries the
  # control-close churn we still need to attribute to a client build.
  "production-gce-c21" = {
    hostname                    = "c21"
    zone                        = "us-central1-c"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c22" = {
    hostname                    = "c22"
    zone                        = "us-central1-c"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c23" = {
    hostname                    = "c23"
    zone                        = "us-central1-a"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c24" = {
    hostname                    = "c24"
    zone                        = "us-central1-b"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c25" = {
    hostname                    = "c25"
    zone                        = "us-central1-c"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c26" = {
    hostname                    = "c26"
    zone                        = "us-central1-a"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 4000
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:c77ec7aef565009fdb645b0989806859bfa40a7aa14e4a57ab55ac92fee6c34f"
    initially_enabled           = false
    connection_hard_cap         = 1000
    connection_unobserved_bound = 60
  }
  "production-gce-c27" = {
    hostname                    = "c27"
    region                      = "asia-east2"
    zone                        = "asia-east2-a"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 6000
    database_pool_max           = 10
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:5aedbca5c86de24c8b4d4bf7e3b444b76c712f281ede916cb9d90f70cad1e563"
    initially_enabled           = false
    connection_hard_cap         = 3000
    connection_unobserved_bound = 60
  }
  "production-gce-c28" = {
    hostname                    = "c28"
    region                      = "asia-east2"
    zone                        = "asia-east2-b"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 6000
    database_pool_max           = 10
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:5aedbca5c86de24c8b4d4bf7e3b444b76c712f281ede916cb9d90f70cad1e563"
    initially_enabled           = false
    connection_hard_cap         = 3000
    connection_unobserved_bound = 60
  }
  "production-gce-c29" = {
    hostname                    = "c29"
    region                      = "asia-east2"
    zone                        = "asia-east2-c"
    machine_type                = "e2-standard-4"
    boot_disk_gb                = 30
    boot_image                  = "https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-121-18867-528-21"
    capacity_requests           = 6000
    database_pool_max           = 10
    image                       = "us-central1-docker.pkg.dev/onorca-cloud/orca-cloud/relay@sha256:5aedbca5c86de24c8b4d4bf7e3b444b76c712f281ede916cb9d90f70cad1e563"
    initially_enabled           = false
    connection_hard_cap         = 3000
    connection_unobserved_bound = 60
  }
}

relay_region_rehome_source_cell_ids = [
  "production-gce-c7",
  "production-gce-c8",
  "production-gce-c9",
  "production-gce-c10",
  "production-gce-c13",
  "production-gce-c14",
  "production-gce-c15",
  "production-gce-c16",
  "production-gce-c19",
  "production-gce-c20",
  "production-gce-c21",
  "production-gce-c22",
  "production-gce-c23",
  "production-gce-c24",
  "production-gce-c25",
  "production-gce-c26"
]

# Slack #orca-relay-alerts, created out of band on 2026-08-05. Declared here because an apply
# was otherwise going to strip it from every policy, leaving the alerts firing at nobody.
relay_alert_notification_channels = ["projects/onorca-cloud/notificationChannels/4879431412695417284"]
