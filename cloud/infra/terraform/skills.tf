locals {
  skills_database_name = "orca_skills"
}

resource "google_storage_bucket" "skill_packages" {
  project                     = var.project_id
  name                        = var.skill_package_bucket_name
  location                    = var.storage_location
  uniform_bucket_level_access = true
  public_access_prevention    = "enforced"
  force_destroy               = var.force_destroy_buckets
  labels                      = local.labels

  soft_delete_policy {
    retention_duration_seconds = 604800
  }

  lifecycle_rule {
    condition {
      age            = 1
      matches_prefix = ["uploads/"]
    }

    action {
      type = "Delete"
    }
  }

  dynamic "cors" {
    for_each = length(var.skill_upload_cors_origins) > 0 ? [1] : []

    content {
      origin = var.skill_upload_cors_origins
      method = ["GET", "HEAD", "POST"]
      response_header = [
        "Content-Length",
        "Content-Type",
        "ETag",
        "x-goog-generation",
        "x-goog-hash"
      ]
      max_age_seconds = 3600
    }
  }

  depends_on = [google_project_service.required]
}

resource "google_storage_bucket_iam_member" "runtime_skill_package_object_user" {
  bucket = google_storage_bucket.skill_packages.name
  role   = "roles/storage.objectUser"
  member = google_service_account.runtime.member
}

resource "google_service_account_iam_member" "runtime_skill_package_signer" {
  service_account_id = google_service_account.runtime.name
  role               = "roles/iam.serviceAccountTokenCreator"
  member             = google_service_account.runtime.member
}

resource "google_sql_database" "skills" {
  project  = var.project_id
  name     = local.skills_database_name
  instance = local.auth_database_instance_name
}

resource "random_password" "skills_database" {
  length  = 32
  special = false
}

resource "google_sql_user" "skills" {
  project  = var.project_id
  name     = "orca_skills_app"
  instance = local.auth_database_instance_name
  password = random_password.skills_database.result
}

resource "google_project_iam_member" "runtime_skills_cloudsql_client" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = google_service_account.runtime.member
}

resource "google_secret_manager_secret" "skills_database_url" {
  project   = var.project_id
  secret_id = "orca-cloud-skills-database-url"
  labels    = local.labels

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_version" "skills_database_url" {
  secret = google_secret_manager_secret.skills_database_url.id
  secret_data = format(
    "postgresql://%s:%s@/%s?host=/cloudsql/%s",
    google_sql_user.skills.name,
    random_password.skills_database.result,
    google_sql_database.skills.name,
    local.auth_database_connection_name
  )
}

resource "google_secret_manager_secret_iam_member" "runtime_skills_database_url_accessor" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.skills_database_url.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.runtime.member
}
