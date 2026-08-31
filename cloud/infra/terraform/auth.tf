# Auth plane: first-party desktop account API (apps/auth) in front of
# PropelAuth. Secret VALUES are never managed here — Terraform creates the
# Secret Manager containers and IAM; versions are added out-of-band:
#   gcloud secrets versions add <name> --data-file=-

resource "google_service_account" "auth_runtime" {
  project      = var.project_id
  account_id   = "${var.name_prefix}-auth"
  display_name = "Orca Cloud Auth"
  description  = "Runtime identity for the Orca Cloud auth service."

  depends_on = [google_project_service.required]
}

locals {
  auth_secret_ids = toset([
    "propelauth-api-key",
    "propelauth-client-secret",
    "orca-cloud-auth-signing-key"
  ])

  auth_secret_env = {
    PROPELAUTH_API_KEY         = "propelauth-api-key"
    PROPELAUTH_CLIENT_SECRET   = "propelauth-client-secret"
    ORCA_CLOUD_SIGNING_KEY_PEM = "orca-cloud-auth-signing-key"
  }

  auth_github_smoke_env = var.auth_github_smoke_identity == null ? {} : {
    ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY    = var.auth_github_smoke_identity.repository
    ORCA_CLOUD_GITHUB_SMOKE_REPOSITORY_ID = var.auth_github_smoke_identity.repository_id
    ORCA_CLOUD_GITHUB_SMOKE_OWNER_ID      = var.auth_github_smoke_identity.owner_id
    ORCA_CLOUD_GITHUB_SMOKE_WORKFLOW_REF  = var.auth_github_smoke_identity.workflow_ref
    ORCA_CLOUD_GITHUB_SMOKE_REF           = var.auth_github_smoke_identity.ref
    ORCA_CLOUD_GITHUB_SMOKE_ENVIRONMENT   = var.auth_github_smoke_identity.environment
    ORCA_CLOUD_GITHUB_SMOKE_EVENT_NAME    = var.auth_github_smoke_identity.event_name
  }
}

resource "google_secret_manager_secret" "auth" {
  for_each = local.auth_secret_ids

  project   = var.project_id
  secret_id = each.value
  labels    = local.labels

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_iam_member" "auth_runtime_accessor" {
  for_each = google_secret_manager_secret.auth

  project   = var.project_id
  secret_id = each.value.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.auth_runtime.member
}

resource "google_cloud_run_v2_service" "auth" {
  project              = var.project_id
  name                 = var.auth_cloud_run_service_name
  location             = var.region
  ingress              = "INGRESS_TRAFFIC_ALL"
  invoker_iam_disabled = true
  labels               = local.labels

  template {
    service_account = google_service_account.auth_runtime.email

    scaling {
      min_instance_count = var.auth_min_instances
      max_instance_count = var.auth_max_instances
    }

    volumes {
      name = "cloudsql"

      cloud_sql_instance {
        instances = [google_sql_database_instance.auth.connection_name]
      }
    }

    containers {
      image = var.auth_cloud_run_image

      ports {
        container_port = 8080
      }

      volume_mounts {
        name       = "cloudsql"
        mount_path = "/cloudsql"
      }

      env {
        name = "DATABASE_URL"

        value_source {
          secret_key_ref {
            secret  = google_secret_manager_secret.auth_database_url.secret_id
            version = "latest"
          }
        }
      }

      env {
        name  = "ORCA_CLOUD_PUBLIC_URL"
        value = var.auth_base_url
      }

      env {
        name  = "ORCA_CLOUD_DESKTOP_CLIENT_ID"
        value = var.desktop_oauth_client_id
      }

      env {
        name  = "ORCA_CLOUD_SHARE_CLIENT_ID"
        value = var.share_oauth_client_id
      }

      env {
        name = "ORCA_CLOUD_SHARE_REDIRECT_URIS"
        value = join(",", concat(
          ["${trimsuffix(var.share_base_url, "/")}/"],
          [for host in var.share_host_aliases : "https://${host}/"]
        ))
      }

      env {
        name  = "PROPELAUTH_AUTH_URL"
        value = var.propelauth_auth_url
      }

      env {
        name  = "PROPELAUTH_CLIENT_ID"
        value = var.propelauth_client_id
      }

      dynamic "env" {
        for_each = local.auth_github_smoke_env

        content {
          name  = env.key
          value = env.value
        }
      }

      dynamic "env" {
        for_each = local.auth_secret_env

        content {
          name = env.key

          value_source {
            secret_key_ref {
              secret  = google_secret_manager_secret.auth[env.value].secret_id
              version = "latest"
            }
          }
        }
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
    google_project_service.required,
    google_secret_manager_secret_version.auth_database_url,
    google_secret_manager_secret_iam_member.auth_runtime_accessor
  ]
}
