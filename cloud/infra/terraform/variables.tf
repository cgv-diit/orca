variable "api_cors_origins" {
  type        = list(string)
  description = "Browser origins allowed to call the API."
  default     = []
}

variable "api_base_url" {
  type        = string
  description = "Public API base URL."
}

variable "artifact_bucket_name" {
  type        = string
  description = "Globally unique GCS bucket name for uploaded artifacts."
}

variable "artifact_max_bytes" {
  type        = number
  description = "Maximum artifact size accepted by the API."
  default     = 10485760
}

variable "artifact_repository_id" {
  type        = string
  description = "Artifact Registry Docker repository ID."
}

variable "artifact_rate_limit_retention_days" {
  type        = number
  description = "Days to retain expired distributed artifact rate-limit windows."
  default     = 2
}

variable "artifact_retention_days" {
  type        = number
  description = "GCS lifecycle age in days before artifacts are deleted."
  default     = 30
}

variable "artifact_ttl_hours" {
  type        = number
  description = "API-visible artifact expiry in hours."
  default     = 720
}

variable "cloud_run_cpu" {
  type        = string
  description = "CPU limit for the API container."
  default     = "1"
}

variable "cloud_run_image" {
  type        = string
  description = "Initial image for Terraform-created Cloud Run service."
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "cloud_run_memory" {
  type        = string
  description = "Memory limit for the API container."
  default     = "512Mi"
}

variable "cloud_run_service_name" {
  type        = string
  description = "Cloud Run service name."
}

variable "environment" {
  type        = string
  description = "Deployment environment."

  validation {
    condition     = contains(["staging", "production"], var.environment)
    error_message = "environment must be staging or production."
  }
}

variable "force_destroy_buckets" {
  type        = bool
  description = "Allow Terraform to delete buckets containing objects."
  default     = false
}

variable "github_owner" {
  type        = string
  description = "GitHub owner allowed to deploy through Workload Identity Federation."
  default     = "stablyai"
}

variable "github_repo" {
  type        = string
  description = "GitHub repo allowed to deploy through Workload Identity Federation."
  default     = "orca"
}

variable "max_instances" {
  type        = number
  description = "Cloud Run maximum instance count."
  default     = 10
}

variable "min_instances" {
  type        = number
  description = "Cloud Run minimum instance count."
  default     = 0
}

variable "name_prefix" {
  type        = string
  description = "Prefix used for named resources."
}

variable "project_id" {
  type        = string
  description = "GCP project ID."
}

variable "region" {
  type        = string
  description = "GCP region for regional resources."
  default     = "us-central1"
}

variable "share_base_url" {
  type        = string
  description = "Public share viewer base URL."
}

variable "share_host_aliases" {
  type        = list(string)
  description = "Additional share hostnames that should serve viewer/upload pages."
  default     = []
}

variable "skill_package_bucket_name" {
  type        = string
  description = "Globally unique private bucket for immutable skill packages."
}

variable "skill_package_download_ttl_seconds" {
  type        = number
  description = "Lifetime of a signed immutable package download grant."
  default     = 300
}

variable "skill_package_download_enabled" {
  description = "Enables issuing skill package download grants."
  type        = bool
  default     = false
}

variable "skill_package_finalize_concurrency" {
  type        = number
  description = "Maximum concurrent package finalizations per API instance."
  default     = 2
}

variable "skill_package_max_compressed_bytes" {
  type        = number
  description = "Maximum compressed skill package size."
  default     = 41943040
}

variable "skill_package_max_pending_uploads_per_user" {
  type        = number
  description = "Maximum active quarantine uploads per authenticated user."
  default     = 4
}

variable "skill_package_max_packages_per_tenant" {
  type        = number
  description = "Maximum retained skill packages per tenant."
  default     = 1000
}

variable "skill_package_max_stored_bytes_per_tenant" {
  type        = number
  description = "Maximum retained compressed skill-version bytes per tenant."
  default     = 2147483648
}

variable "skill_package_upload_ttl_seconds" {
  type        = number
  description = "Lifetime of a signed quarantine upload policy."
  default     = 900
}

variable "skill_package_upload_enabled" {
  description = "Enables creating and finalizing skill package uploads."
  type        = bool
  default     = false
}

variable "skill_remote_install_enabled" {
  description = "Enables issuing package grants for Orca-managed remote installation."
  type        = bool
  default     = false
}

variable "skill_sharing_enabled" {
  type        = bool
  description = "Enable private skill package API routes."
  default     = false
}

variable "skill_upload_cors_origins" {
  type        = list(string)
  description = "Exact browser origins allowed to upload or download private skill packages."
  default     = []
}

variable "skill_alert_notification_channels" {
  type        = list(string)
  description = "Monitoring notification channel resource names for private skill-sharing alerts."
  default     = []

  validation {
    condition = alltrue([
      for channel in var.skill_alert_notification_channels :
      can(regex("^projects/[^/]+/notificationChannels/[0-9]+$", channel))
    ])
    error_message = "skill_alert_notification_channels must contain full Cloud Monitoring notification-channel resource names."
  }
}

variable "skill_storage_monitor_enabled" {
  type        = bool
  description = "Provision the aggregate private skill storage monitor."
  default     = false
}

variable "skill_storage_monitor_image" {
  type        = string
  description = "Immutable API image containing the aggregate skill storage monitor."
  default     = ""

  validation {
    condition = var.skill_storage_monitor_image == "" || can(regex(
      "^[^[:space:]]+@sha256:[a-f0-9]{64}$",
      var.skill_storage_monitor_image
    ))
    error_message = "skill_storage_monitor_image must be empty or an immutable digest."
  }
}

variable "storage_location" {
  type        = string
  description = "GCS bucket location."
  default     = "US"
}

variable "upload_cors_origins" {
  type        = list(string)
  description = "Origins allowed to use direct upload URLs."
  default     = []
}

variable "usercontent_base_url" {
  type        = string
  description = "User-content origin base URL."
}

variable "usercontent_zone_name" {
  type        = string
  description = "Cloudflare zone used for the isolated user-content origin."
  default     = "orcausercontent.dev"
}
variable "auth_base_url" {
  type        = string
  description = "Public base URL of the auth service; OAuth callbacks and JWT issuer derive from it."
}

variable "auth_cloud_run_image" {
  type        = string
  description = "Initial image for the Terraform-created auth Cloud Run service."
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "auth_cloud_run_service_name" {
  type        = string
  description = "Cloud Run service name for the auth plane."
}

variable "auth_database_deletion_protection" {
  type        = bool
  description = "Protect the auth Cloud SQL instance from terraform destroy. Disable in staging only."
  default     = true
}

variable "auth_database_tier" {
  type        = string
  description = "Cloud SQL machine tier for the auth database."
  default     = "db-f1-micro"
}

variable "auth_database_maintenance_day" {
  type        = number
  description = "Day of week (1 = Monday) Google may restart the auth database."
  default     = 2

  validation {
    condition     = var.auth_database_maintenance_day >= 1 && var.auth_database_maintenance_day <= 7
    error_message = "Maintenance day must be 1 (Monday) through 7 (Sunday)."
  }
}

variable "auth_database_maintenance_hour" {
  type        = number
  description = "UTC hour Google may restart the auth database; pick the quietest traffic hour."
  default     = 4

  validation {
    condition     = var.auth_database_maintenance_hour >= 0 && var.auth_database_maintenance_hour <= 23
    error_message = "Maintenance hour must be 0 through 23 UTC."
  }
}

variable "auth_database_availability_type" {
  type        = string
  description = "ZONAL (single zone) or REGIONAL (HA standby + auto-failover). REGIONAL requires a dedicated tier, not shared-core db-f1-micro."
  default     = "ZONAL"
}

variable "auth_max_instances" {
  type        = number
  description = "Auth service max instances; safe to raise now that state lives in Cloud SQL."
  default     = 2
}

variable "auth_min_instances" {
  type        = number
  description = "Minimum auth instances; 1 avoids cold-start latency during desktop sign-in."
  default     = 1
}

variable "auth_github_smoke_identity" {
  description = "Exact environment-specific GitHub Actions identity allowed to mint bounded smoke tokens."
  type = object({
    repository    = string
    repository_id = string
    owner_id      = string
    workflow_ref  = string
    ref           = string
    environment   = string
    event_name    = string
  })
  default = null

  validation {
    condition = var.auth_github_smoke_identity == null || (
      can(regex("^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$", var.auth_github_smoke_identity.repository)) &&
      can(regex("^[0-9]+$", var.auth_github_smoke_identity.repository_id)) &&
      can(regex("^[0-9]+$", var.auth_github_smoke_identity.owner_id)) &&
      var.auth_github_smoke_identity.ref == "refs/heads/main" &&
      contains(["staging", "production"], var.auth_github_smoke_identity.environment) &&
      var.auth_github_smoke_identity.workflow_ref == "${var.auth_github_smoke_identity.repository}/.github/workflows/cloud-deploy-${var.auth_github_smoke_identity.environment}.yml@${var.auth_github_smoke_identity.ref}" &&
      var.auth_github_smoke_identity.event_name == "workflow_dispatch"
    )
    error_message = "auth_github_smoke_identity must describe the exact environment-specific main-branch deploy identity."
  }
}

variable "desktop_oauth_client_id" {
  type        = string
  description = "Public OAuth client id the Orca desktop app presents to the auth service."
  default     = "orca-desktop"
}

variable "share_oauth_client_id" {
  type        = string
  description = "Public OAuth client id the Orca Share browser app presents to the auth service."
  default     = "orca-share"
}

variable "propelauth_auth_url" {
  type        = string
  description = "PropelAuth tenant Auth URL for this environment."
}

variable "propelauth_client_id" {
  type        = string
  description = "PropelAuth OAuth client id for the auth service (secret lives in Secret Manager)."
}

variable "cloudflare_zone_name" {
  type        = string
  description = "Cloudflare zone (root domain) that holds the auth DNS record."
  default     = "onorca.dev"
}

variable "manage_auth_dns" {
  type        = bool
  description = "Manage the auth custom domain (Cloud Run mapping + Cloudflare record). Set false so infra-only applies don't require 1Password/Cloudflare access."
  default     = true
}

variable "manage_artifact_domain_mappings" {
  type        = bool
  description = "Manage API, share, and isolated user-content Cloud Run mappings."
  default     = false
}

variable "manage_artifact_dns" {
  type        = bool
  description = "Manage API, share, and isolated user-content DNS records."
  default     = false
}

variable "onepassword_account" {
  type        = string
  description = "1Password account sign-in address used to fetch the Cloudflare token."
  default     = "my.1password.com"
}

variable "onepassword_vault" {
  type        = string
  description = "1Password vault holding the Cloudflare API token item."
  default     = "Shared"
}

variable "cloudflare_onepassword_item" {
  type        = string
  description = "1Password item title holding the Cloudflare API token (field: credential)."
  default     = "Cloudflare API Token"
}

variable "manage_relay_dns" {
  type        = bool
  description = "Manage the relay custom domain (Cloud Run mapping + DNS-only Cloudflare record)."
  default     = false
}

variable "manage_relay_domain_mapping" {
  type        = bool
  description = "Manage the Google Cloud Run mapping independently of the Cloudflare record."
  default     = false
}

variable "relay_base_url" {
  type        = string
  description = "Public TLS origin of the stable relay director."
}

variable "relay_cloud_run_service_name" {
  type        = string
  description = "Cloud Run service name for Orca Relay."
}

variable "relay_cloud_run_image" {
  type        = string
  description = "Initial image for the Terraform-created relay Cloud Run service."
  default     = "us-docker.pkg.dev/cloudrun/container/hello"
}

variable "relay_cloud_run_cpu" {
  type        = string
  description = "CPU limit for the relay container."
  default     = "1"
}

variable "relay_cloud_run_memory" {
  type        = string
  description = "Memory limit for the relay container."
  default     = "512Mi"
}

variable "relay_fence_broker_service_name" {
  type        = string
  description = "Private Cloud Run service that owns reviewed Relay Terraform fences."
  default     = "orca-cloud-relay-fence"
}

variable "relay_fence_broker_image" {
  type        = string
  description = "Immutable image for the private Relay fence broker."
  default     = "us-docker.pkg.dev/cloudrun/container/hello"

  validation {
    condition = (
      var.relay_fence_broker_image == "us-docker.pkg.dev/cloudrun/container/hello" ||
      can(regex("^[a-z0-9.-]+/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$", var.relay_fence_broker_image))
    )
    error_message = "relay_fence_broker_image must be the bootstrap image or an immutable digest."
  }
}

variable "relay_fence_source_cell_id" {
  type        = string
  description = "Exact incident source cell accepted by the private fence broker."
  default     = "production-gce-c3"
}

variable "relay_fence_failed_target_cell_id" {
  type        = string
  description = "Exact failed registered target accepted by the private fence broker."
  default     = "production-gce-c12"
}

variable "relay_fence_replacement_target_cell_id" {
  type        = string
  description = "Exact replacement target accepted by the private fence broker."
  default     = "production-gce-c13"
}

variable "relay_fence_unobserved_connection_bound" {
  type        = number
  description = "Reviewed unobserved connection bound enforced during supersession."
  default     = 60

  validation {
    condition = (
      var.relay_fence_unobserved_connection_bound >= 0 &&
      var.relay_fence_unobserved_connection_bound < 500
    )
    error_message = "relay_fence_unobserved_connection_bound must be between zero and 499."
  }
}

variable "relay_director_concurrency" {
  type        = number
  description = "Cloud Run concurrency for short-lived director HTTP requests."
  default     = 80
}

variable "relay_director_request_timeout_seconds" {
  type        = number
  description = "Cloud Run timeout for short-lived director HTTP requests."
  default     = 30
}

variable "relay_concurrency" {
  type        = number
  description = "Cloud Run cell concurrency; every WebSocket leg counts."
  default     = 1000
}

variable "relay_request_timeout_seconds" {
  type        = number
  description = "Cloud Run cell request timeout for standing WebSocket legs."
  default     = 3600
}

variable "relay_public_assignments_enabled" {
  type        = bool
  description = "Emergency switch for public assignment and resolve requests."
  default     = true
}

variable "relay_regional_placement_enabled" {
  type        = bool
  description = "Initial preferred-region placement state; audited director deploys own later changes."
  default     = true
}

variable "relay_region_rehome_source_cell_ids" {
  type        = set(string)
  description = "Reviewed US Relay cells allowed to advertise and accept the regional rehome source protocol."
  default     = []
}

variable "relay_public_assignment_concurrency" {
  type        = number
  description = "Per-director public assignment operations allowed to reach shared state."
  default     = 2
}

variable "relay_public_assignment_retry_after_seconds" {
  type        = number
  description = "Minimum retry interval enforced per relay host during assignment recovery."
  default     = 5
}

# Why: these three match the application defaults today. Pinning them keeps a code-side
# default change from silently re-tuning production on the next unrelated apply.
variable "relay_public_assignment_queue_max" {
  type        = number
  description = "Queued public assignment operations allowed per director instance."
  default     = 128
}

variable "relay_public_assignment_wait_ms" {
  type        = number
  description = "Milliseconds a public assignment waits for an admission slot before 503."
  default     = 4000
}

# Why: the sticky (reconnect) lane shared the assignment pool but lived only as a code
# default, so Terraform could not see it. Raising placement concurrency alone then pushed
# placement + sticky past the pool and the director refused to boot.
variable "relay_public_sticky_concurrency" {
  type        = number
  description = "Per-director reconnect-lane operations allowed to reach shared state."
  default     = 1
}

variable "relay_public_sticky_queue_max" {
  type        = number
  description = "Queued reconnect-lane operations allowed per director instance."
  default     = 64
}

variable "relay_public_sticky_wait_ms" {
  type        = number
  description = "Milliseconds a reconnect waits for an admission slot before 503."
  default     = 2000
}

variable "relay_public_sticky_retry_after_seconds" {
  type        = number
  description = "Minimum retry interval enforced per relay host during reconnect recovery."
  default     = 2
}

variable "relay_director_database_pool_max" {
  type        = number
  description = "Director database pool size; must fit placement plus sticky admission slots."
  default     = 3

  validation {
    condition     = var.relay_director_database_pool_max >= 3
    error_message = "The director pool must fit both placement and sticky admission slots."
  }
}

variable "relay_min_instances" {
  type        = number
  description = "Minimum instances for the stable relay director."
  default     = 1
}

variable "relay_max_instances" {
  type        = number
  description = "Maximum instances for the stateless stable relay director."
  default     = 2

  validation {
    condition     = var.relay_max_instances >= 1
    error_message = "The relay director needs at least one instance."
  }
}

variable "relay_cells" {
  type = map(object({
    service_name        = string
    url                 = string
    capacity_requests   = number
    min_instances       = number
    max_instances       = number
    deletion_protection = optional(bool, true)
  }))
  description = "Explicit stamped max-one relay cells keyed by durable cell ID."
  default     = {}

  validation {
    condition = alltrue([
      for cell in values(var.relay_cells) :
      cell.max_instances == 1 &&
      cell.min_instances >= 0 &&
      cell.min_instances <= cell.max_instances &&
      cell.capacity_requests >= 1 &&
      cell.capacity_requests <= 1000 &&
      can(regex("^https://[^/]+$", cell.url))
    ])
    error_message = "Relay cells must use HTTPS origins, capacity 1..1000, and max exactly one."
  }
}

variable "relay_alert_notification_channels" {
  type        = list(string)
  description = "Cloud Monitoring notification-channel resource names for Orca Relay alerts. Empty keeps policies visible without paging."
  default     = []
}

variable "relay_gce_domain" {
  type        = string
  description = "Parent DNS name for GCE relay cells; each cell is one exact host below it."
  default     = ""

  validation {
    condition = var.relay_gce_domain == "" || (
      can(regex("^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$", var.relay_gce_domain)) &&
      !startswith(var.relay_gce_domain, "*.")
    )
    error_message = "relay_gce_domain must be empty or a lowercase DNS name without a wildcard or scheme."
  }
}

variable "relay_gce_subnetwork_cidr" {
  type        = string
  description = "Private IPv4 range dedicated to GCE relay cells."
  default     = "10.42.0.0/24"

  validation {
    condition     = can(cidrhost(var.relay_gce_subnetwork_cidr, 1))
    error_message = "relay_gce_subnetwork_cidr must be a valid IPv4 CIDR."
  }
}

variable "relay_gce_additional_region_subnetwork_cidrs" {
  type        = map(string)
  description = "Private IPv4 ranges for additive Relay regions; the primary region keeps its legacy resources."
  default     = {}

  validation {
    condition = alltrue([
      for region, cidr in var.relay_gce_additional_region_subnetwork_cidrs :
      contains(["asia-east2"], region) &&
      can(cidrhost(cidr, 1))
    ])
    error_message = "Additional Relay regions must be allowlisted and use valid IPv4 CIDRs."
  }
}

variable "relay_gce_cells" {
  type = map(object({
    hostname                    = string
    region                      = optional(string, "us-central1")
    zone                        = string
    machine_type                = string
    boot_disk_gb                = number
    boot_image                  = string
    capacity_requests           = number
    database_pool_max           = optional(number, 10)
    image                       = string
    initially_enabled           = optional(bool, true)
    connection_hard_cap         = optional(number)
    connection_unobserved_bound = optional(number)
  }))
  description = "Private GCE relay cells keyed by durable cell ID; unfenced cells remain fixed-one."
  default     = {}

  validation {
    condition = alltrue([
      for cell_id, cell in var.relay_gce_cells :
      can(regex("^[a-z][a-z0-9-]{0,39}$", cell_id)) &&
      can(regex("^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$", cell.hostname)) &&
      contains(["us-central1", "asia-east2"], cell.region) &&
      startswith(cell.zone, "${cell.region}-") &&
      can(regex("^[a-z0-9-]+$", cell.machine_type)) &&
      can(regex("^https://www.googleapis.com/compute/v1/projects/cos-cloud/global/images/cos-stable-[a-z0-9-]+$", cell.boot_image)) &&
      cell.boot_disk_gb >= 20 &&
      cell.boot_disk_gb <= 100 &&
      cell.capacity_requests >= 1 &&
      cell.capacity_requests <= 100000 &&
      cell.database_pool_max >= 1 &&
      cell.database_pool_max <= 100 &&
      (
        (cell.connection_hard_cap == null &&
        cell.connection_unobserved_bound == null) ||
        try(
          contains([600, 1000, 3000], cell.connection_hard_cap) &&
          cell.connection_unobserved_bound >= 0 &&
          cell.connection_unobserved_bound < cell.connection_hard_cap - 100,
          false
        )
      ) &&
      can(regex("^[a-z0-9.-]+/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$", cell.image))
    ]) && length(distinct([for cell in values(var.relay_gce_cells) : cell.hostname])) == length(var.relay_gce_cells)
    error_message = "GCE cells need an allowlisted region and matching zone, unique DNS labels, a pinned COS boot image, bounded machine/disk/capacity/pool values, paired supported connection limits with rebind headroom, and digest-pinned relay images."
  }
}

variable "relay_gce_cell_log_sample_rate" {
  type        = number
  description = "Fraction of relay cell load-balancer requests written to Cloud Logging; 1 keeps assign-to-connection joins exact."
  default     = 1

  validation {
    condition     = var.relay_gce_cell_log_sample_rate >= 0 && var.relay_gce_cell_log_sample_rate <= 1
    error_message = "relay_gce_cell_log_sample_rate must be between 0 and 1."
  }
}

variable "relay_gce_fenced_cells" {
  type        = set(string)
  description = "Reviewed relay GCE cell IDs whose Terraform-owned MIG target size is zero."
  default     = []
}

variable "relay_gce_cloud_sql_proxy_image" {
  type        = string
  description = "Digest-pinned Cloud SQL Auth Proxy image used by private relay workers."
  default     = "gcr.io/cloud-sql-connectors/cloud-sql-proxy@sha256:fc224915ef435afeb5b2a9421260a0d31986d5c8b7c7f5783c7f5d5885700cd2"

  validation {
    condition     = can(regex("^[a-z0-9.-]+/[a-z0-9._/-]+@sha256:[a-f0-9]{64}$", var.relay_gce_cloud_sql_proxy_image))
    error_message = "relay_gce_cloud_sql_proxy_image must be pinned by sha256 digest."
  }
}
