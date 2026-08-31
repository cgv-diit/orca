locals {
  skill_api_log_filter       = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${var.cloud_run_service_name}\" AND jsonPayload.event=\"orca_skill_api_request\""
  skill_api_error_log_filter = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${var.cloud_run_service_name}\" AND jsonPayload.event=\"orca_skill_api_error\""
  skill_storage_job_name     = "${var.name_prefix}-skill-storage-monitor"
  skill_storage_log_filter   = "resource.type=\"cloud_run_job\" AND resource.labels.job_name=\"${local.skill_storage_job_name}\" AND jsonPayload.event=\"orca_skill_storage_inventory\""
  skill_database_log_metrics = {
    ready = {
      description = "Skill database migrations completed and the database became ready."
      event       = "orca_skill_database_ready"
    }
    migration_failed = {
      description = "Skill database migration attempts that failed."
      event       = "orca_skill_database_migration_failed"
    }
  }
  skill_api_metrics = {
    upload_grant_created = {
      description = "Private skill upload grants created."
      suffix      = "jsonPayload.route=\"/v1/skill-packages/uploads\" AND jsonPayload.method=\"POST\" AND jsonPayload.statusCode=201"
    }
    finalize_succeeded = {
      description = "Private skill package finalizations completed."
      suffix      = "jsonPayload.route=\"/v1/skill-packages/uploads/:uploadId/finalize\" AND jsonPayload.statusCode=201"
    }
    share_created = {
      description = "Private skill durable shares created."
      suffix      = "jsonPayload.route=\"/v1/skill-packages/:packageId/shares\" AND jsonPayload.method=\"POST\" AND jsonPayload.statusCode=201"
    }
    download_grant_created = {
      description = "Private skill download grants created."
      suffix      = "jsonPayload.route=~\"download-grants$\" AND jsonPayload.statusCode=200"
    }
    route_5xx = {
      description = "Private skill API requests returning a server error."
      suffix      = "jsonPayload.statusCode>=500"
    }
    rate_limited = {
      description = "Private skill API requests rejected by a rate or finalization limit."
      suffix      = "(jsonPayload.statusCode=429 OR jsonPayload.statusCode=503)"
    }
    authorization_denied = {
      description = "Private skill API requests rejected by authentication or authorization."
      suffix      = "(jsonPayload.statusCode=401 OR jsonPayload.statusCode=403 OR jsonPayload.statusCode=404)"
    }
    finalize_failed = {
      description = "Private skill package finalization requests that failed."
      suffix      = "jsonPayload.route=\"/v1/skill-packages/uploads/:uploadId/finalize\" AND jsonPayload.statusCode>=400"
    }
    download_grant_failed = {
      description = "Private skill download-grant requests that failed."
      suffix      = "jsonPayload.route=~\"download-grants$\" AND jsonPayload.statusCode>=400"
    }
  }
  skill_storage_inventory_metrics = {
    bytes = {
      description = "Aggregate private skill storage bytes by bounded namespace."
      field       = "bytes"
      unit        = "By"
    }
    object_count = {
      description = "Aggregate private skill object count by bounded namespace."
      field       = "objectCount"
      unit        = "1"
    }
  }
}

resource "google_logging_project_exclusion" "skill_share_bearer_request_urls" {
  project     = var.project_id
  name        = "orca-skill-share-bearer-request-urls"
  description = "Prevent unlisted skill share bearer IDs from entering Cloud Run request logs."
  filter      = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${var.cloud_run_service_name}\" AND log_id(\"run.googleapis.com/requests\") AND httpRequest.requestUrl=~\"(?:/v1/skill-shares/|/skills/share/)\""
}

resource "google_logging_metric" "skill_api" {
  for_each = local.skill_api_metrics

  project     = var.project_id
  name        = "orca_skills_${each.key}"
  description = each.value.description
  filter      = "${local.skill_api_log_filter} AND ${each.value.suffix}"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_logging_metric" "skill_digest_mismatch" {
  project     = var.project_id
  name        = "orca_skills_digest_mismatch"
  description = "Private skill operations rejected for a digest, hash, or immutable identity mismatch."
  filter      = "${local.skill_api_error_log_filter} AND jsonPayload.errorCategory=~\"(.*digest.*|.*hash.*|.*identity_mismatch.*)\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_logging_metric" "skill_signing_failure" {
  project     = var.project_id
  name        = "orca_skills_signing_failure"
  description = "Private skill signed upload or download grant failures."
  filter      = "${local.skill_api_error_log_filter} AND jsonPayload.errorCategory=\"skill_package_signing_failed\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_logging_metric" "skill_finalize_saturation" {
  project     = var.project_id
  name        = "orca_skills_finalize_saturation"
  description = "Private skill package finalization attempts rejected by bounded concurrency."
  filter      = "${local.skill_api_error_log_filter} AND jsonPayload.errorCategory=\"skill_finalize_busy\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_logging_metric" "skill_archive_rejection" {
  project     = var.project_id
  name        = "orca_skills_archive_rejection"
  description = "Private skill package archives rejected by bounded structural validation."
  filter      = "${local.skill_api_error_log_filter} AND jsonPayload.errorCategory=~\"skill_(bundle_skill_(collision|order)|package_(archive_invalid|case_collision|compressed_size_limit|expanded_size_limit|file_.*|manifest_.*|path_invalid|plugin_manifest_invalid|skill_.*|tar_.*|total_size_limit))\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "google_logging_metric" "skill_route_latency" {
  project         = var.project_id
  name            = "orca_skills_route_latency_ms"
  description     = "Private skill API route latency without request URLs or bearer identifiers."
  filter          = local.skill_api_log_filter
  value_extractor = "EXTRACT(jsonPayload.durationMs)"
  label_extractors = {
    route = "EXTRACT(jsonPayload.route)"
  }

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "DISTRIBUTION"
    unit        = "ms"

    labels {
      key         = "route"
      value_type  = "STRING"
      description = "Bounded Fastify route template."
    }
  }

  bucket_options {
    exponential_buckets {
      num_finite_buckets = 20
      growth_factor      = 2
      scale              = 1
    }
  }
}

resource "google_logging_metric" "skill_storage_inventory" {
  for_each = local.skill_storage_inventory_metrics

  project         = var.project_id
  name            = "orca_skills_storage_${each.key}"
  description     = each.value.description
  filter          = local.skill_storage_log_filter
  value_extractor = "EXTRACT(jsonPayload.${each.value.field})"
  label_extractors = {
    namespace = "EXTRACT(jsonPayload.namespace)"
  }

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "DISTRIBUTION"
    unit        = each.value.unit

    labels {
      key         = "namespace"
      value_type  = "STRING"
      description = "Bounded quarantine or published namespace."
    }
  }

  bucket_options {
    exponential_buckets {
      num_finite_buckets = 48
      growth_factor      = 2
      scale              = 1
    }
  }
}

resource "google_logging_metric" "skill_storage_overdue_quarantine" {
  project         = var.project_id
  name            = "orca_skills_storage_overdue_quarantine"
  description     = "Live quarantine objects older than the 48-hour lifecycle execution buffer."
  filter          = "${local.skill_storage_log_filter} AND jsonPayload.namespace=\"quarantine\""
  value_extractor = "EXTRACT(jsonPayload.overdueObjectCount)"

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "DISTRIBUTION"
    unit        = "1"
  }

  bucket_options {
    exponential_buckets {
      num_finite_buckets = 32
      growth_factor      = 2
      scale              = 1
    }
  }
}

resource "google_logging_metric" "skill_database" {
  for_each = local.skill_database_log_metrics

  project     = var.project_id
  name        = "orca_skills_database_${each.key}"
  description = each.value.description
  filter      = "resource.type=\"cloud_run_revision\" AND resource.labels.service_name=\"${var.cloud_run_service_name}\" AND jsonPayload.event=\"${each.value.event}\""

  metric_descriptor {
    metric_kind = "DELTA"
    value_type  = "INT64"
    unit        = "1"
  }
}

resource "time_sleep" "skill_metric_descriptor_propagation" {
  create_duration = "60s"
  triggers = {
    metric_names = join(",", sort(concat(
      [for metric in values(google_logging_metric.skill_api) : metric.name],
      [for metric in values(google_logging_metric.skill_database) : metric.name],
      [google_logging_metric.skill_archive_rejection.name],
      [google_logging_metric.skill_digest_mismatch.name],
      [google_logging_metric.skill_finalize_saturation.name],
      [google_logging_metric.skill_route_latency.name],
      [for metric in values(google_logging_metric.skill_storage_inventory) : metric.name],
      [google_logging_metric.skill_storage_overdue_quarantine.name],
      [google_logging_metric.skill_signing_failure.name]
    )))
  }

  depends_on = [
    google_logging_metric.skill_api,
    google_logging_metric.skill_archive_rejection,
    google_logging_metric.skill_database,
    google_logging_metric.skill_digest_mismatch,
    google_logging_metric.skill_finalize_saturation,
    google_logging_metric.skill_route_latency,
    google_logging_metric.skill_storage_inventory,
    google_logging_metric.skill_storage_overdue_quarantine,
    google_logging_metric.skill_signing_failure
  ]
}

resource "google_monitoring_alert_policy" "skill_api_5xx" {
  project               = var.project_id
  display_name          = "Orca Skills: API server errors"
  combiner              = "OR"
  enabled               = true
  notification_channels = var.skill_alert_notification_channels

  conditions {
    display_name = "Skill API 5xx responses"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_api["route_5xx"].name}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 5
      duration        = "60s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }

      trigger { count = 1 }
    }
  }

  documentation {
    content   = "Disable the affected skill-sharing grant flag and follow docs/skill-sharing-runbook.md. Existing installs and ordinary skill discovery remain available."
    mime_type = "text/markdown"
  }

  lifecycle {
    precondition {
      condition     = var.environment != "production" || length(var.skill_alert_notification_channels) > 0
      error_message = "Production skill-sharing alerts require at least one dedicated notification channel; do not reuse a Relay alert channel."
    }
  }

  depends_on = [time_sleep.skill_metric_descriptor_propagation]
}

resource "google_monitoring_alert_policy" "skill_cloud_run_resource_pressure" {
  project               = var.project_id
  display_name          = "Orca Skills: Cloud Run resource pressure"
  combiner              = "OR"
  enabled               = true
  notification_channels = var.skill_alert_notification_channels

  conditions {
    display_name = "Cloud Run p99 CPU utilization above 80%"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND resource.label.\"service_name\"=\"${var.cloud_run_service_name}\" AND metric.type=\"run.googleapis.com/container/cpu/utilizations\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0.8
      duration        = "300s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_PERCENTILE_99"
        cross_series_reducer = "REDUCE_MAX"
      }

      trigger { count = 1 }
    }
  }

  conditions {
    display_name = "Cloud Run p99 memory utilization above 80%"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND resource.label.\"service_name\"=\"${var.cloud_run_service_name}\" AND metric.type=\"run.googleapis.com/container/memory/utilizations\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0.8
      duration        = "300s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_PERCENTILE_99"
        cross_series_reducer = "REDUCE_MAX"
      }

      trigger { count = 1 }
    }
  }

  conditions {
    display_name = "Cloud Run active instances near the configured ceiling"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND resource.label.\"service_name\"=\"${var.cloud_run_service_name}\" AND metric.type=\"run.googleapis.com/container/instance_count\""
      comparison      = "COMPARISON_GT"
      threshold_value = floor(var.max_instances * 0.8)
      duration        = "300s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_MEAN"
        cross_series_reducer = "REDUCE_SUM"
      }

      trigger { count = 1 }
    }
  }

  documentation {
    content   = "Inspect skill request rates and finalization pressure before changing Cloud Run limits. Disable the affected skill grant path if resource pressure causes errors."
    mime_type = "text/markdown"
  }
}

resource "google_monitoring_alert_policy" "skill_route_latency" {
  project               = var.project_id
  display_name          = "Orca Skills: route latency"
  combiner              = "OR"
  enabled               = true
  notification_channels = var.skill_alert_notification_channels

  conditions {
    display_name = "Interactive skill route p99 latency above five seconds"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_route_latency.name}\" AND metric.label.\"route\"!=\"/v1/skill-packages/uploads/:uploadId/finalize\""
      comparison      = "COMPARISON_GT"
      threshold_value = 5000
      duration        = "300s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_PERCENTILE_99"
        cross_series_reducer = "REDUCE_MAX"
      }

      trigger { count = 1 }
    }
  }

  conditions {
    display_name = "Skill finalization p99 latency above 30 seconds"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_route_latency.name}\" AND metric.label.\"route\"=\"/v1/skill-packages/uploads/:uploadId/finalize\""
      comparison      = "COMPARISON_GT"
      threshold_value = 30000
      duration        = "300s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_PERCENTILE_99"
        cross_series_reducer = "REDUCE_MAX"
      }

      trigger { count = 1 }
    }
  }

  documentation {
    content   = "Inspect bounded skill route, database, signing, and finalization metrics. Disable the affected grant path if interactive p99 remains above five seconds or finalization p99 remains above 30 seconds."
    mime_type = "text/markdown"
  }

  depends_on = [time_sleep.skill_metric_descriptor_propagation]
}

resource "google_monitoring_alert_policy" "skill_storage_lifecycle_failure" {
  project               = var.project_id
  display_name          = "Orca Skills: storage lifecycle failure"
  combiner              = "OR"
  enabled               = true
  notification_channels = var.skill_alert_notification_channels

  conditions {
    display_name = "Any live quarantine object older than 48 hours"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_job\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_storage_overdue_quarantine.name}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"

      aggregations {
        alignment_period     = "21600s"
        per_series_aligner   = "ALIGN_PERCENTILE_99"
        cross_series_reducer = "REDUCE_MAX"
      }

      trigger { count = 1 }
    }
  }

  conditions {
    display_name = "Aggregate skill storage inventory job failed"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_job\" AND resource.label.\"job_name\"=\"${local.skill_storage_job_name}\" AND metric.type=\"run.googleapis.com/job/completed_execution_count\" AND metric.label.\"result\"=\"failed\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"

      aggregations {
        alignment_period     = "300s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }

      trigger { count = 1 }
    }
  }

  documentation {
    content   = "Inspect only aggregate inventory results and the Cloud Run job failure category. Do not expose object names. Verify the uploads/ lifecycle rule before manual cleanup."
    mime_type = "text/markdown"
  }

  depends_on = [time_sleep.skill_metric_descriptor_propagation]
}

resource "google_monitoring_alert_policy" "skill_finalize_failures" {
  project               = var.project_id
  display_name          = "Orca Skills: finalization failures"
  combiner              = "OR"
  enabled               = true
  notification_channels = var.skill_alert_notification_channels

  conditions {
    display_name = "Package finalization failures"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_api["finalize_failed"].name}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 2
      duration        = "120s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }

      trigger { count = 1 }
    }
  }

  documentation {
    content   = "Disable upload grants, retain quarantine objects for bounded diagnosis, and follow docs/skill-sharing-runbook.md."
    mime_type = "text/markdown"
  }

  depends_on = [time_sleep.skill_metric_descriptor_propagation]
}

resource "google_monitoring_alert_policy" "skill_digest_mismatch" {
  project               = var.project_id
  display_name          = "Orca Skills: digest mismatch"
  combiner              = "OR"
  enabled               = true
  notification_channels = var.skill_alert_notification_channels

  conditions {
    display_name = "Any private skill digest or immutable identity mismatch"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_digest_mismatch.name}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }

      trigger { count = 1 }
    }
  }

  documentation {
    content   = "Pause skill-sharing rollout, disable the affected grant path, and follow docs/skill-sharing-runbook.md. Do not log or download private package contents during initial triage."
    mime_type = "text/markdown"
  }

  depends_on = [time_sleep.skill_metric_descriptor_propagation]
}

resource "google_monitoring_alert_policy" "skill_signing_failure" {
  project               = var.project_id
  display_name          = "Orca Skills: grant signing failure"
  combiner              = "OR"
  enabled               = true
  notification_channels = var.skill_alert_notification_channels

  conditions {
    display_name = "Any signed skill grant failure"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_signing_failure.name}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }

      trigger { count = 1 }
    }
  }

  documentation {
    content   = "Disable private skill upload and download grants, verify service-account-scoped signBlob IAM, and follow docs/skill-sharing-runbook.md. Existing local installs remain available."
    mime_type = "text/markdown"
  }

  depends_on = [time_sleep.skill_metric_descriptor_propagation]
}

resource "google_monitoring_alert_policy" "skill_database_migration_failure" {
  project               = var.project_id
  display_name          = "Orca Skills: database migration failure"
  combiner              = "OR"
  enabled               = true
  notification_channels = var.skill_alert_notification_channels

  conditions {
    display_name = "Any skill database migration failure"

    condition_threshold {
      filter          = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_database["migration_failed"].name}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 0
      duration        = "0s"

      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_SUM"
        cross_series_reducer = "REDUCE_SUM"
      }

      trigger { count = 1 }
    }
  }

  documentation {
    content   = "Keep skill routes disabled, verify the serialized migration and Cloud SQL state, and follow docs/skill-sharing-runbook.md before retrying deployment."
    mime_type = "text/markdown"
  }

  depends_on = [time_sleep.skill_metric_descriptor_propagation]
}

resource "google_monitoring_dashboard" "skill_sharing" {
  project = var.project_id
  dashboard_json = jsonencode({
    displayName = "Orca private skill sharing"
    mosaicLayout = {
      columns = 12
      tiles = [
        {
          width  = 6
          height = 4
          widget = {
            title = "Skill API failures"
            xyChart = {
              dataSets = [
                for key in ["route_5xx", "rate_limited", "authorization_denied"] : {
                  plotType   = "LINE"
                  targetAxis = "Y1"
                  timeSeriesQuery = {
                    timeSeriesFilter = {
                      filter = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_api[key].name}\""
                      aggregation = {
                        alignmentPeriod    = "60s"
                        perSeriesAligner   = "ALIGN_RATE"
                        crossSeriesReducer = "REDUCE_SUM"
                      }
                    }
                  }
                  minAlignmentPeriod = "60s"
                  legendTemplate     = key
                }
              ]
              yAxis = { label = "requests/s", scale = "LINEAR" }
            }
          }
        },
        {
          xPos   = 6
          width  = 6
          height = 4
          widget = {
            title = "Skill route request latency"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_route_latency.name}\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_PERCENTILE_99"
                      crossSeriesReducer = "REDUCE_MAX"
                    }
                  }
                }
                minAlignmentPeriod = "60s"
                legendTemplate     = "$${metric.labels.route}"
              }]
              yAxis = { label = "latency", scale = "LINEAR" }
            }
          }
        },
        {
          yPos   = 4
          width  = 6
          height = 4
          widget = {
            title = "Skill package bucket bytes"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"gcs_bucket\" AND resource.label.\"bucket_name\"=\"${google_storage_bucket.skill_packages.name}\" AND metric.type=\"storage.googleapis.com/storage/total_bytes\""
                    aggregation = {
                      alignmentPeriod    = "300s"
                      perSeriesAligner   = "ALIGN_MEAN"
                      crossSeriesReducer = "REDUCE_SUM"
                    }
                  }
                }
                minAlignmentPeriod = "300s"
              }]
              yAxis = { label = "bytes", scale = "LINEAR" }
            }
          }
        },
        {
          xPos   = 6
          yPos   = 4
          width  = 6
          height = 4
          widget = {
            title = "Finalize and download-grant failures"
            xyChart = {
              dataSets = [
                for key in ["finalize_failed", "download_grant_failed"] : {
                  plotType   = "LINE"
                  targetAxis = "Y1"
                  timeSeriesQuery = {
                    timeSeriesFilter = {
                      filter = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_api[key].name}\""
                      aggregation = {
                        alignmentPeriod    = "60s"
                        perSeriesAligner   = "ALIGN_RATE"
                        crossSeriesReducer = "REDUCE_SUM"
                      }
                    }
                  }
                  minAlignmentPeriod = "60s"
                  legendTemplate     = key
                }
              ]
              yAxis = { label = "requests/s", scale = "LINEAR" }
            }
          }
        },
        {
          yPos   = 8
          width  = 6
          height = 4
          widget = {
            title = "Cloud Run CPU utilization"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"cloud_run_revision\" AND resource.label.\"service_name\"=\"${var.cloud_run_service_name}\" AND metric.type=\"run.googleapis.com/container/cpu/utilizations\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_PERCENTILE_99"
                      crossSeriesReducer = "REDUCE_MAX"
                    }
                  }
                }
                minAlignmentPeriod = "60s"
              }]
              yAxis = { label = "utilization", scale = "LINEAR" }
            }
          }
        },
        {
          xPos   = 6
          yPos   = 8
          width  = 6
          height = 4
          widget = {
            title = "Cloud Run memory utilization"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"cloud_run_revision\" AND resource.label.\"service_name\"=\"${var.cloud_run_service_name}\" AND metric.type=\"run.googleapis.com/container/memory/utilizations\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_PERCENTILE_99"
                      crossSeriesReducer = "REDUCE_MAX"
                    }
                  }
                }
                minAlignmentPeriod = "60s"
              }]
              yAxis = { label = "utilization", scale = "LINEAR" }
            }
          }
        },
        {
          yPos   = 12
          width  = 6
          height = 4
          widget = {
            title = "Cloud Run active instances"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"cloud_run_revision\" AND resource.label.\"service_name\"=\"${var.cloud_run_service_name}\" AND metric.type=\"run.googleapis.com/container/instance_count\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_MEAN"
                      crossSeriesReducer = "REDUCE_SUM"
                    }
                  }
                }
                minAlignmentPeriod = "60s"
              }]
              yAxis = { label = "instances", scale = "LINEAR" }
            }
          }
        },
        {
          xPos   = 6
          yPos   = 12
          width  = 6
          height = 4
          widget = {
            title = "Skill package object count"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"gcs_bucket\" AND resource.label.\"bucket_name\"=\"${google_storage_bucket.skill_packages.name}\" AND metric.type=\"storage.googleapis.com/storage/object_count\""
                    aggregation = {
                      alignmentPeriod    = "300s"
                      perSeriesAligner   = "ALIGN_MEAN"
                      crossSeriesReducer = "REDUCE_SUM"
                    }
                  }
                }
                minAlignmentPeriod = "300s"
              }]
              yAxis = { label = "objects", scale = "LINEAR" }
            }
          }
        },
        {
          yPos   = 16
          width  = 6
          height = 4
          widget = {
            title = "Cloud SQL PostgreSQL connections"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"cloudsql_database\" AND resource.label.\"database_id\"=\"${var.project_id}:${local.auth_database_instance_name}\" AND metric.type=\"cloudsql.googleapis.com/database/postgresql/num_backends\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_MEAN"
                      crossSeriesReducer = "REDUCE_MAX"
                    }
                  }
                }
                minAlignmentPeriod = "60s"
              }]
              yAxis = { label = "connections", scale = "LINEAR" }
            }
          }
        },
        {
          xPos   = 6
          yPos   = 16
          width  = 6
          height = 4
          widget = {
            title = "Cloud SQL disk bytes used"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"cloudsql_database\" AND resource.label.\"database_id\"=\"${var.project_id}:${local.auth_database_instance_name}\" AND metric.type=\"cloudsql.googleapis.com/database/disk/bytes_used\""
                    aggregation = {
                      alignmentPeriod    = "300s"
                      perSeriesAligner   = "ALIGN_MEAN"
                      crossSeriesReducer = "REDUCE_MAX"
                    }
                  }
                }
                minAlignmentPeriod = "300s"
              }]
              yAxis = { label = "bytes", scale = "LINEAR" }
            }
          }
        },
        {
          yPos   = 20
          width  = 6
          height = 4
          widget = {
            title = "Successful skill operations"
            xyChart = {
              dataSets = [
                for key in ["upload_grant_created", "finalize_succeeded", "share_created", "download_grant_created"] : {
                  plotType   = "LINE"
                  targetAxis = "Y1"
                  timeSeriesQuery = {
                    timeSeriesFilter = {
                      filter = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_api[key].name}\""
                      aggregation = {
                        alignmentPeriod    = "60s"
                        perSeriesAligner   = "ALIGN_RATE"
                        crossSeriesReducer = "REDUCE_SUM"
                      }
                    }
                  }
                  minAlignmentPeriod = "60s"
                  legendTemplate     = key
                }
              ]
              yAxis = { label = "operations/s", scale = "LINEAR" }
            }
          }
        },
        {
          xPos   = 6
          yPos   = 20
          width  = 6
          height = 4
          widget = {
            title = "Digest and grant signing failures"
            xyChart = {
              dataSets = [
                for metric in [google_logging_metric.skill_digest_mismatch, google_logging_metric.skill_signing_failure] : {
                  plotType   = "LINE"
                  targetAxis = "Y1"
                  timeSeriesQuery = {
                    timeSeriesFilter = {
                      filter = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${metric.name}\""
                      aggregation = {
                        alignmentPeriod    = "60s"
                        perSeriesAligner   = "ALIGN_SUM"
                        crossSeriesReducer = "REDUCE_SUM"
                      }
                    }
                  }
                  minAlignmentPeriod = "60s"
                  legendTemplate     = metric.name
                }
              ]
              yAxis = { label = "failures", scale = "LINEAR" }
            }
          }
        },
        {
          yPos   = 24
          width  = 6
          height = 4
          widget = {
            title = "Skill database query latency"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"cloudsql_database\" AND resource.label.\"database_id\"=\"${var.project_id}:${local.auth_database_instance_name}\" AND metric.type=\"cloudsql.googleapis.com/database/postgresql/insights/aggregate/latencies\" AND metric.label.\"user\"=\"${google_sql_user.skills.name}\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_PERCENTILE_99"
                      crossSeriesReducer = "REDUCE_MAX"
                    }
                  }
                }
                minAlignmentPeriod = "60s"
              }]
              yAxis = { label = "microseconds", scale = "LINEAR" }
            }
          }
        },
        {
          xPos   = 6
          yPos   = 24
          width  = 6
          height = 4
          widget = {
            title = "Skill database transactions"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"cloudsql_database\" AND resource.label.\"database_id\"=\"${var.project_id}:${local.auth_database_instance_name}\" AND metric.type=\"cloudsql.googleapis.com/database/postgresql/transaction_count\" AND metric.label.\"database\"=\"${google_sql_database.skills.name}\""
                    aggregation = {
                      alignmentPeriod    = "60s"
                      perSeriesAligner   = "ALIGN_RATE"
                      crossSeriesReducer = "REDUCE_SUM"
                    }
                  }
                }
                minAlignmentPeriod = "60s"
                legendTemplate     = "$${metric.labels.transaction_type}"
              }]
              yAxis = { label = "transactions/s", scale = "LINEAR" }
            }
          }
        },
        {
          yPos   = 28
          width  = 6
          height = 4
          widget = {
            title = "Skill database migration lifecycle"
            xyChart = {
              dataSets = [
                for key in ["ready", "migration_failed"] : {
                  plotType   = "LINE"
                  targetAxis = "Y1"
                  timeSeriesQuery = {
                    timeSeriesFilter = {
                      filter = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_database[key].name}\""
                      aggregation = {
                        alignmentPeriod    = "60s"
                        perSeriesAligner   = "ALIGN_SUM"
                        crossSeriesReducer = "REDUCE_SUM"
                      }
                    }
                  }
                  minAlignmentPeriod = "60s"
                  legendTemplate     = key
                }
              ]
              yAxis = { label = "events", scale = "LINEAR" }
            }
          }
        },
        {
          xPos   = 6
          yPos   = 28
          width  = 6
          height = 4
          widget = {
            title = "Finalization saturation and archive rejection"
            xyChart = {
              dataSets = [
                for metric in [google_logging_metric.skill_finalize_saturation, google_logging_metric.skill_archive_rejection] : {
                  plotType   = "LINE"
                  targetAxis = "Y1"
                  timeSeriesQuery = {
                    timeSeriesFilter = {
                      filter = "resource.type=\"cloud_run_revision\" AND metric.type=\"logging.googleapis.com/user/${metric.name}\""
                      aggregation = {
                        alignmentPeriod    = "60s"
                        perSeriesAligner   = "ALIGN_SUM"
                        crossSeriesReducer = "REDUCE_SUM"
                      }
                    }
                  }
                  minAlignmentPeriod = "60s"
                  legendTemplate     = metric.name
                }
              ]
              yAxis = { label = "rejections", scale = "LINEAR" }
            }
          }
        },
        {
          yPos   = 32
          width  = 6
          height = 4
          widget = {
            title = "Skill storage bytes by namespace"
            xyChart = {
              dataSets = [{
                plotType   = "LINE"
                targetAxis = "Y1"
                timeSeriesQuery = {
                  timeSeriesFilter = {
                    filter = "resource.type=\"cloud_run_job\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_storage_inventory["bytes"].name}\""
                    aggregation = {
                      alignmentPeriod    = "21600s"
                      perSeriesAligner   = "ALIGN_PERCENTILE_99"
                      crossSeriesReducer = "REDUCE_MAX"
                    }
                  }
                }
                minAlignmentPeriod = "21600s"
                legendTemplate     = "$${metric.labels.namespace}"
              }]
              yAxis = { label = "bytes", scale = "LINEAR" }
            }
          }
        },
        {
          xPos   = 6
          yPos   = 32
          width  = 6
          height = 4
          widget = {
            title = "Skill objects and overdue quarantine"
            xyChart = {
              dataSets = [
                {
                  plotType   = "LINE"
                  targetAxis = "Y1"
                  timeSeriesQuery = {
                    timeSeriesFilter = {
                      filter = "resource.type=\"cloud_run_job\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_storage_inventory["object_count"].name}\""
                      aggregation = {
                        alignmentPeriod    = "21600s"
                        perSeriesAligner   = "ALIGN_PERCENTILE_99"
                        crossSeriesReducer = "REDUCE_MAX"
                      }
                    }
                  }
                  minAlignmentPeriod = "21600s"
                  legendTemplate     = "$${metric.labels.namespace}"
                },
                {
                  plotType   = "LINE"
                  targetAxis = "Y1"
                  timeSeriesQuery = {
                    timeSeriesFilter = {
                      filter = "resource.type=\"cloud_run_job\" AND metric.type=\"logging.googleapis.com/user/${google_logging_metric.skill_storage_overdue_quarantine.name}\""
                      aggregation = {
                        alignmentPeriod    = "21600s"
                        perSeriesAligner   = "ALIGN_PERCENTILE_99"
                        crossSeriesReducer = "REDUCE_MAX"
                      }
                    }
                  }
                  minAlignmentPeriod = "21600s"
                  legendTemplate     = "overdue_quarantine"
                }
              ]
              yAxis = { label = "objects", scale = "LINEAR" }
            }
          }
        }
      ]
    }
  })
}
