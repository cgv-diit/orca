# Durable auth storage: Cloud SQL Postgres, connected from Cloud Run through
# the Cloud SQL unix-socket connector. Unlike the other auth secrets, the
# generated DB password and DATABASE_URL are Terraform-managed (they exist in
# state); the state bucket is private + versioned, which is the standard
# trade-off for machine-generated credentials nobody should ever read.

locals {
  auth_database_instance_name   = "${var.name_prefix}-auth-db"
  auth_database_connection_name = "${var.project_id}:${var.region}:${local.auth_database_instance_name}"
}

resource "google_project_service" "sqladmin" {
  project            = var.project_id
  service            = "sqladmin.googleapis.com"
  disable_on_destroy = false
}

resource "google_sql_database_instance" "auth" {
  project          = var.project_id
  name             = local.auth_database_instance_name
  region           = var.region
  database_version = "POSTGRES_17"

  deletion_protection = var.auth_database_deletion_protection

  settings {
    # Shared-core tiers (db-f1-micro) are only valid on ENTERPRISE; the API
    # now defaults new instances to ENTERPRISE_PLUS, which rejects them.
    # Why: the resource-level deletion_protection above only blocks `terraform destroy`.
    # This is the API-level guard that also refuses a console or gcloud deletion, and it
    # was off. Nothing in this repo deletes the instance; this stops anything else from it.
    deletion_protection_enabled = true

    edition           = "ENTERPRISE"
    tier              = var.auth_database_tier
    availability_type = var.auth_database_availability_type
    user_labels       = local.labels

    # Why: without this Google may restart the instance at an hour of its choosing. A restart
    # fails new relay connections for the duration; live sessions are unaffected because the
    # data path never touches Postgres.
    maintenance_window {
      day          = var.auth_database_maintenance_day
      hour         = var.auth_database_maintenance_hour
      update_track = "stable"
    }

    # Why: CPU sat at 67-76% with no visibility into what was spending it. Needed to tell
    # parallelisable load from the serialized assignment path, which more cores cannot help.
    insights_config {
      query_insights_enabled  = true
      query_string_length     = 1024
      record_application_tags = false
      record_client_address   = false
    }

    backup_configuration {
      enabled                        = true
      point_in_time_recovery_enabled = true
    }

    ip_configuration {
      # No authorized networks: reachable only through the Cloud SQL
      # connector (IAM-gated), not raw TCP.
      ipv4_enabled = true
    }
  }

  depends_on = [google_project_service.sqladmin]
}

resource "google_sql_database" "auth" {
  project  = var.project_id
  name     = "orca_auth"
  instance = google_sql_database_instance.auth.name
}

resource "random_password" "auth_database" {
  length  = 32
  special = false
}

resource "google_sql_user" "auth" {
  project  = var.project_id
  name     = "orca_auth"
  instance = google_sql_database_instance.auth.name
  password = random_password.auth_database.result
}

resource "google_project_iam_member" "auth_runtime_cloudsql_client" {
  project = var.project_id
  role    = "roles/cloudsql.client"
  member  = google_service_account.auth_runtime.member
}

resource "google_secret_manager_secret" "auth_database_url" {
  project   = var.project_id
  secret_id = "orca-cloud-auth-database-url"
  labels    = local.labels

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_version" "auth_database_url" {
  secret = google_secret_manager_secret.auth_database_url.id
  secret_data = format(
    "postgresql://%s:%s@/%s?host=/cloudsql/%s",
    google_sql_user.auth.name,
    random_password.auth_database.result,
    google_sql_database.auth.name,
    google_sql_database_instance.auth.connection_name
  )
}

resource "google_secret_manager_secret_iam_member" "auth_database_url_accessor" {
  project   = var.project_id
  secret_id = google_secret_manager_secret.auth_database_url.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = google_service_account.auth_runtime.member
}
