resource "google_service_account" "skill_storage_monitor" {
  count = var.skill_storage_monitor_enabled ? 1 : 0

  project      = var.project_id
  account_id   = "orca-skill-storage-${var.environment}"
  display_name = "Orca skill storage monitor"
  description  = "Read-only inventory identity for aggregate private skill storage monitoring."

  depends_on = [google_project_service.required]
}

resource "google_service_account_iam_member" "github_skill_storage_monitor_user" {
  count = var.skill_storage_monitor_enabled && local.create_github_deploy_identity && var.environment != "production" ? 1 : 0

  service_account_id = google_service_account.skill_storage_monitor[0].name
  role               = "roles/iam.serviceAccountUser"
  member             = google_service_account.github_deploy[0].member
}

resource "google_project_iam_custom_role" "skill_storage_inventory" {
  count = var.skill_storage_monitor_enabled ? 1 : 0

  project     = var.project_id
  role_id     = "orcaSkillStorageInventory"
  title       = "Orca Skill Storage Inventory"
  description = "List object metadata for aggregate private skill storage monitoring."
  permissions = ["storage.objects.list"]

  depends_on = [google_project_service.required]
}

resource "google_storage_bucket_iam_member" "skill_storage_monitor_inventory" {
  count = var.skill_storage_monitor_enabled ? 1 : 0

  bucket = google_storage_bucket.skill_packages.name
  role   = google_project_iam_custom_role.skill_storage_inventory[0].name
  member = google_service_account.skill_storage_monitor[0].member
}

resource "google_cloud_run_v2_job" "skill_storage_monitor" {
  count = var.skill_storage_monitor_enabled ? 1 : 0

  project  = var.project_id
  name     = "${var.name_prefix}-skill-storage-monitor"
  location = var.region
  labels   = local.labels

  lifecycle {
    # Releases advance the immutable monitor image with the API candidate.
    ignore_changes = [
      client,
      client_version,
      template[0].template[0].containers[0].image
    ]

    precondition {
      condition     = can(regex("^[^[:space:]]+@sha256:[a-f0-9]{64}$", var.skill_storage_monitor_image))
      error_message = "skill_storage_monitor_image must be an immutable digest when the monitor is enabled."
    }
  }

  template {
    parallelism = 1
    task_count  = 1

    template {
      service_account = google_service_account.skill_storage_monitor[0].email
      max_retries     = 1
      timeout         = "600s"

      containers {
        image   = var.skill_storage_monitor_image
        command = ["node"]
        args    = ["apps/api/dist/skills/skill-storage-inventory.js"]

        resources {
          limits = {
            cpu    = "1"
            memory = "512Mi"
          }
        }

        env {
          name  = "ORCA_SKILL_PACKAGE_BUCKET"
          value = google_storage_bucket.skill_packages.name
        }

        env {
          name  = "ORCA_SKILL_STORAGE_OVERDUE_HOURS"
          value = "48"
        }
      }
    }
  }

  depends_on = [
    google_project_service.required,
    google_storage_bucket_iam_member.skill_storage_monitor_inventory
  ]
}

resource "google_service_account" "skill_storage_scheduler" {
  count = var.skill_storage_monitor_enabled ? 1 : 0

  project      = var.project_id
  account_id   = "orca-skill-sched-${var.environment}"
  display_name = "Orca skill storage scheduler"
  description  = "Invokes only the aggregate private skill storage monitor job."

  depends_on = [google_project_service.required]
}

resource "google_cloud_run_v2_job_iam_member" "skill_storage_scheduler_invoker" {
  count = var.skill_storage_monitor_enabled ? 1 : 0

  project  = var.project_id
  location = google_cloud_run_v2_job.skill_storage_monitor[0].location
  name     = google_cloud_run_v2_job.skill_storage_monitor[0].name
  role     = "roles/run.invoker"
  member   = google_service_account.skill_storage_scheduler[0].member
}

resource "google_cloud_scheduler_job" "skill_storage_monitor" {
  count = var.skill_storage_monitor_enabled ? 1 : 0

  project          = var.project_id
  region           = var.region
  name             = "${var.name_prefix}-skill-storage-monitor"
  description      = "Emit aggregate private skill storage and lifecycle measurements."
  schedule         = "17 */6 * * *"
  time_zone        = "Etc/UTC"
  attempt_deadline = "60s"

  retry_config {
    retry_count          = 1
    max_retry_duration   = "300s"
    min_backoff_duration = "30s"
    max_backoff_duration = "60s"
  }

  http_target {
    uri         = "https://${var.region}-run.googleapis.com/apis/run.googleapis.com/v1/namespaces/${var.project_id}/jobs/${google_cloud_run_v2_job.skill_storage_monitor[0].name}:run"
    http_method = "POST"
    body        = base64encode("{}")

    headers = {
      "Content-Type" = "application/json"
    }

    oauth_token {
      service_account_email = google_service_account.skill_storage_scheduler[0].email
    }
  }

  depends_on = [google_cloud_run_v2_job_iam_member.skill_storage_scheduler_invoker]
}
