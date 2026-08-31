locals {
  labels = {
    app         = "orca-cloud"
    environment = var.environment
    managed_by  = "terraform"
  }

  required_services = toset(concat([
    "artifactregistry.googleapis.com",
    "certificatemanager.googleapis.com",
    "cloudresourcemanager.googleapis.com",
    "compute.googleapis.com",
    "iamcredentials.googleapis.com",
    "logging.googleapis.com",
    "monitoring.googleapis.com",
    "run.googleapis.com",
    "secretmanager.googleapis.com",
    "serviceusage.googleapis.com",
    "storage.googleapis.com"
  ], var.skill_storage_monitor_enabled ? ["cloudscheduler.googleapis.com"] : []))
}

resource "google_project_service" "required" {
  for_each = local.required_services

  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "api" {
  project       = var.project_id
  location      = var.region
  repository_id = var.artifact_repository_id
  description   = "Orca Cloud container images"
  format        = "DOCKER"
  labels        = local.labels

  depends_on = [google_project_service.required]
}

resource "google_storage_bucket" "artifacts" {
  project                     = var.project_id
  name                        = var.artifact_bucket_name
  location                    = var.storage_location
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = var.force_destroy_buckets
  labels                      = local.labels

  lifecycle_rule {
    condition {
      age = var.artifact_retention_days
    }

    action {
      type = "Delete"
    }
  }

  lifecycle_rule {
    condition {
      age            = var.artifact_rate_limit_retention_days
      matches_prefix = ["rate-limits/artifacts/"]
    }

    action {
      type = "Delete"
    }
  }

  dynamic "cors" {
    for_each = length(var.upload_cors_origins) > 0 ? [1] : []

    content {
      origin          = var.upload_cors_origins
      method          = ["GET", "HEAD", "POST", "PUT"]
      response_header = ["Content-Length", "Content-Type", "ETag"]
      max_age_seconds = 3600
    }
  }

  depends_on = [google_project_service.required]
}

resource "google_service_account" "runtime" {
  project      = var.project_id
  account_id   = "${var.name_prefix}-api"
  display_name = "Orca Cloud API"
  description  = "Runtime identity for the Orca Cloud API service."

  depends_on = [google_project_service.required]
}

resource "google_storage_bucket_iam_member" "runtime_artifact_object_admin" {
  bucket = google_storage_bucket.artifacts.name
  role   = "roles/storage.objectAdmin"
  member = google_service_account.runtime.member
}

resource "google_cloud_run_v2_service" "api" {
  project              = var.project_id
  name                 = var.cloud_run_service_name
  location             = var.region
  ingress              = "INGRESS_TRAFFIC_ALL"
  invoker_iam_disabled = true
  labels               = local.labels

  template {
    service_account = google_service_account.runtime.email

    scaling {
      min_instance_count = var.min_instances
      max_instance_count = var.max_instances
    }

    volumes {
      name = "cloudsql"

      cloud_sql_instance {
        instances = [google_sql_database_instance.auth.connection_name]
      }
    }

    containers {
      image = var.cloud_run_image

      ports {
        container_port = 8080
      }

      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }

      env {
        name  = "ORCA_ENV"
        value = var.environment
      }

      env {
        name  = "ORCA_ARTIFACT_BUCKET"
        value = google_storage_bucket.artifacts.name
      }

      env {
        name  = "ORCA_ARTIFACT_MAX_BYTES"
        value = tostring(var.artifact_max_bytes)
      }

      env {
        name  = "ORCA_ARTIFACT_TTL_HOURS"
        value = tostring(var.artifact_ttl_hours)
      }

      env {
        name  = "ORCA_SKILL_SHARING_ENABLED"
        value = tostring(var.skill_sharing_enabled)
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_UPLOAD_ENABLED"
        value = tostring(var.skill_package_upload_enabled)
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_DOWNLOAD_ENABLED"
        value = tostring(var.skill_package_download_enabled)
      }

      env {
        name  = "ORCA_SKILL_REMOTE_INSTALL_ENABLED"
        value = tostring(var.skill_remote_install_enabled)
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_BUCKET"
        value = google_storage_bucket.skill_packages.name
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_MAX_COMPRESSED_BYTES"
        value = tostring(var.skill_package_max_compressed_bytes)
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_MAX_PENDING_UPLOADS_PER_USER"
        value = tostring(var.skill_package_max_pending_uploads_per_user)
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_MAX_PACKAGES_PER_TENANT"
        value = tostring(var.skill_package_max_packages_per_tenant)
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_MAX_STORED_BYTES_PER_TENANT"
        value = tostring(var.skill_package_max_stored_bytes_per_tenant)
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_UPLOAD_TTL_SECONDS"
        value = tostring(var.skill_package_upload_ttl_seconds)
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_DOWNLOAD_TTL_SECONDS"
        value = tostring(var.skill_package_download_ttl_seconds)
      }

      env {
        name  = "ORCA_SKILL_PACKAGE_FINALIZE_CONCURRENCY"
        value = tostring(var.skill_package_finalize_concurrency)
      }

      env {
        name = "ORCA_SKILLS_DATABASE_URL"

        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.skills_database_url.secret_id
            version = "latest"
          }
        }
      }

      env {
        name  = "ORCA_CLOUD_AUTH_BASE_URL"
        value = var.auth_base_url
      }

      env {
        name  = "ORCA_CLOUD_SHARE_CLIENT_ID"
        value = var.share_oauth_client_id
      }

      env {
        name  = "ORCA_CORS_ORIGINS"
        value = join(",", var.api_cors_origins)
      }

      env {
        name  = "ORCA_SHARE_BASE_URL"
        value = var.share_base_url
      }

      env {
        name  = "ORCA_SHARE_HOST_ALIASES"
        value = join(",", var.share_host_aliases)
      }

      env {
        name  = "ORCA_USERCONTENT_BASE_URL"
        value = var.usercontent_base_url
      }

      resources {
        limits = {
          cpu    = var.cloud_run_cpu
          memory = var.cloud_run_memory
        }

        cpu_idle = true
      }
    }
  }

  # Deploys own immutable image and release metadata; Terraform owns service shape and IAM.
  lifecycle {
    ignore_changes = [
      client,
      client_version,
      scaling,
      template[0].revision,
      template[0].containers[0].image
    ]
  }

  depends_on = [
    google_artifact_registry_repository.api,
    google_project_service.required,
    google_secret_manager_secret_iam_member.runtime_skills_database_url_accessor,
    google_secret_manager_secret_version.skills_database_url,
    google_storage_bucket_iam_member.runtime_artifact_object_admin,
    google_storage_bucket_iam_member.runtime_skill_package_object_user
  ]
}
